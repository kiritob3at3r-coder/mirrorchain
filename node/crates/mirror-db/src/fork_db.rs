//! ForkDB: RocksDB-primary database with bounded LRU cache.
//!
//! Read path: LRU cache -> RocksDB -> remote fetcher
//! Write path: RocksDB + LRU cache update (write-through)
//!
//! Startup is O(1): open RocksDB, read head + metadata, done.
//! No bulk recovery into memory. Memory bounded by LRU cache capacity.

use crate::rocks::RocksStore;
use crate::types::*;
use alloy::primitives::{Address, B256, Bytes, U256, keccak256};
use dashmap::DashMap;
use lru::LruCache;
use parking_lot::{Mutex, RwLock};
use revm::bytecode::Bytecode;
use revm::database::Database;
use revm::database_interface::DBErrorMarker;
use revm::state::AccountInfo;
use std::num::NonZeroUsize;
use std::sync::Arc;
use std::sync::atomic::{AtomicU64, Ordering};
use tracing::{debug, info};

/// Error type for ForkDB operations
#[derive(Debug, thiserror::Error)]
pub enum ForkDbError {
    #[error("RPC error: {0}")]
    Rpc(String),
    #[error("Storage error: {0}")]
    Storage(String),
    #[error("Not found: {0}")]
    NotFound(String),
}

impl DBErrorMarker for ForkDbError {}

/// Remote state fetcher — shared reqwest::Client, JSON-RPC batching for accounts
/// (3 calls → 1 HTTP round trip). Uses a dedicated tokio runtime on a spawned
/// std::thread so `block_on` runs outside the main tokio context (avoids the
/// "cannot start a runtime from within a runtime" panic).
pub struct RemoteFetcher {
    pub rpc_url: String,
    fork_block: AtomicU64,
    /// Dedicated tokio runtime for sync→async bridging (shared via Arc).
    rt: Arc<tokio::runtime::Runtime>,
    client: reqwest::Client,
}

impl Clone for RemoteFetcher {
    fn clone(&self) -> Self {
        Self {
            rpc_url: self.rpc_url.clone(),
            fork_block: AtomicU64::new(self.fork_block.load(Ordering::Relaxed)),
            rt: self.rt.clone(),
            client: self.client.clone(),
        }
    }
}

impl RemoteFetcher {
    pub fn new(rpc_url: String, fork_block: u64) -> Self {
        // Build a multi-thread runtime with 2 worker threads — constructed
        // here but block_on is always called from a spawned std::thread to
        // avoid the "nested runtime" panic.
        let rt = tokio::runtime::Builder::new_multi_thread()
            .worker_threads(2)
            .enable_all()
            .build()
            .expect("failed to create fetcher runtime");
        let client = reqwest::Client::builder()
            .timeout(std::time::Duration::from_secs(15))
            .connect_timeout(std::time::Duration::from_secs(5))
            .pool_max_idle_per_host(16)
            .build()
            .expect("failed to build fetcher HTTP client");
        Self {
            rpc_url,
            fork_block: AtomicU64::new(fork_block),
            rt: Arc::new(rt),
            client,
        }
    }

    /// Run an async block on the dedicated runtime from a spawned OS thread,
    /// avoiding the "cannot start a runtime from within a runtime" panic.
    fn run_blocking<F, T>(&self, f: F) -> T
    where
        F: FnOnce() -> T + Send + 'static,
        T: Send + 'static,
    {
        std::thread::spawn(f).join().expect("fetcher thread panicked")
    }

    /// Update the fork block pin (used by re-anchor)
    pub fn set_pin(&self, block: u64) {
        self.fork_block.store(block, Ordering::Relaxed);
    }

    /// Get the current fork block pin
    fn pin(&self) -> u64 {
        self.fork_block.load(Ordering::Relaxed)
    }

    /// Fetch account info via a single batched JSON-RPC request (balance + nonce + code).
    /// Falls back to "latest" if the fork block state has been pruned.
    pub fn fetch_account(&self, address: Address) -> std::result::Result<Option<AccountInfo>, ForkDbError> {
        let result = self.fetch_account_at_block(address, &format!("0x{:x}", self.pin()))?;

        // If all values are empty/zero and the upstream may have pruned fork block state,
        // retry with "latest" to catch contracts deployed after the fork.
        if result.is_none() {
            let latest_result = self.fetch_account_at_block(address, "latest")?;
            if latest_result.is_some() {
                debug!("Fork block state unavailable for {:?}, using latest", address);
                return Ok(latest_result);
            }
        }

        Ok(result)
    }

    fn fetch_account_at_block(&self, address: Address, block_tag: &str) -> std::result::Result<Option<AccountInfo>, ForkDbError> {
        let addr_hex = format!("{:?}", address);
        let block_hex = block_tag.to_string();
        let client = self.client.clone();
        let rpc_url = self.rpc_url.clone();
        let rt = self.rt.clone();

        let batch = serde_json::json!([
            {"jsonrpc":"2.0","method":"eth_getBalance","params":[&addr_hex, &block_hex],"id":1},
            {"jsonrpc":"2.0","method":"eth_getTransactionCount","params":[&addr_hex, &block_hex],"id":2},
            {"jsonrpc":"2.0","method":"eth_getCode","params":[&addr_hex, &block_hex],"id":3},
        ]);

        let results: Vec<serde_json::Value> = self.run_blocking(move || {
            rt.block_on(async move {
                let resp = client
                    .post(&rpc_url)
                    .json(&batch)
                    .send()
                    .await
                    .map_err(|e| ForkDbError::Rpc(e.to_string()))?;
                resp.json().await.map_err(|e| ForkDbError::Rpc(e.to_string()))
            })
        })?;

        // If any response contains an error, treat the whole batch as failed
        if results.iter().any(|r| r.get("error").is_some()) {
            return Ok(None);
        }

        let mut balance_hex = "0x0";
        let mut nonce_hex = "0x0";
        let mut code_hex = "0x";
        for r in &results {
            match r["id"].as_u64() {
                Some(1) => balance_hex = r["result"].as_str().unwrap_or("0x0"),
                Some(2) => nonce_hex = r["result"].as_str().unwrap_or("0x0"),
                Some(3) => code_hex = r["result"].as_str().unwrap_or("0x"),
                _ => {}
            }
        }

        let balance = U256::from_str_radix(balance_hex.trim_start_matches("0x"), 16)
            .unwrap_or(U256::ZERO);
        let nonce = u64::from_str_radix(nonce_hex.trim_start_matches("0x"), 16)
            .unwrap_or(0);
        let code_bytes = hex::decode(code_hex.trim_start_matches("0x"))
            .unwrap_or_default();

        let (code, code_hash) = if code_bytes.is_empty() {
            (None, revm::primitives::KECCAK_EMPTY)
        } else {
            let hash = keccak256(&code_bytes);
            (Some(Bytecode::new_raw(Bytes::from(code_bytes))), hash)
        };

        if balance.is_zero() && nonce == 0 && code.is_none() {
            return Ok(None);
        }

        Ok(Some(AccountInfo {
            balance,
            nonce,
            code_hash,
            code,
            account_id: None,
        }))
    }

    /// Fetch storage value from upstream.
    /// Falls back to "latest" if the fork block state has been pruned.
    pub fn fetch_storage(&self, address: Address, index: U256) -> std::result::Result<U256, ForkDbError> {
        let result = self.fetch_storage_at_block(address, index, &format!("0x{:x}", self.pin()))?;

        // If fork block returned an error (pruned state), retry with "latest"
        if result.is_none() {
            if let Some(val) = self.fetch_storage_at_block(address, index, "latest")? {
                return Ok(val);
            }
        }

        Ok(result.unwrap_or(U256::ZERO))
    }

    fn fetch_storage_at_block(&self, address: Address, index: U256, block_tag: &str) -> std::result::Result<Option<U256>, ForkDbError> {
        let block_hex = block_tag.to_string();
        let client = self.client.clone();
        let rpc_url = self.rpc_url.clone();
        let rt = self.rt.clone();

        let json: serde_json::Value = self.run_blocking(move || {
            rt.block_on(async move {
                let resp = client
                    .post(&rpc_url)
                    .json(&serde_json::json!({
                        "jsonrpc": "2.0",
                        "method": "eth_getStorageAt",
                        "params": [
                            format!("{:?}", address),
                            format!("0x{:064x}", index),
                            block_hex
                        ],
                        "id": 1
                    }))
                    .send()
                    .await
                    .map_err(|e| ForkDbError::Rpc(e.to_string()))?;
                resp.json().await.map_err(|e| ForkDbError::Rpc(e.to_string()))
            })
        })?;

        // If response contains an error, return None to signal fallback needed
        if json.get("error").is_some() {
            return Ok(None);
        }

        let hex_str = json["result"].as_str().unwrap_or("0x0");
        Ok(Some(U256::from_str_radix(hex_str.trim_start_matches("0x"), 16)
            .unwrap_or(U256::ZERO)))
    }

    /// Fetch block hash from upstream
    pub fn fetch_block_hash(&self, number: u64) -> std::result::Result<B256, ForkDbError> {
        let client = self.client.clone();
        let rpc_url = self.rpc_url.clone();
        let rt = self.rt.clone();

        let json: serde_json::Value = self.run_blocking(move || {
            rt.block_on(async move {
                let resp = client
                    .post(&rpc_url)
                    .json(&serde_json::json!({
                        "jsonrpc": "2.0",
                        "method": "eth_getBlockByNumber",
                        "params": [format!("0x{:x}", number), false],
                        "id": 1
                    }))
                    .send()
                    .await
                    .map_err(|e| ForkDbError::Rpc(e.to_string()))?;
                resp.json().await.map_err(|e| ForkDbError::Rpc(e.to_string()))
            })
        })?;

        let hash_hex = json["result"]["hash"]
            .as_str()
            .ok_or_else(|| ForkDbError::NotFound(format!("Block {} not found", number)))?;

        let hash_bytes = hex::decode(hash_hex.trim_start_matches("0x"))
            .map_err(|e| ForkDbError::Rpc(e.to_string()))?;
        Ok(B256::from_slice(&hash_bytes))
    }
}

/// Default LRU cache capacities (entries, not bytes).
/// Accounts ~200 bytes each → 100k = ~20 MB
/// Storage slots ~64 bytes each → 500k = ~32 MB
/// Code entries vary, ~1KB average → 10k = ~10 MB
/// Block hashes ~40 bytes each → 50k = ~2 MB
/// Blocks/txs/receipts are larger but we cache fewer of them.
const DEFAULT_ACCOUNT_CACHE: usize = 100_000;
const DEFAULT_STORAGE_CACHE: usize = 500_000;
const DEFAULT_CODE_CACHE: usize = 10_000;
const DEFAULT_BLOCK_HASH_CACHE: usize = 50_000;
const DEFAULT_BLOCK_CACHE: usize = 1_000;
const DEFAULT_TX_CACHE: usize = 10_000;
const DEFAULT_RECEIPT_CACHE: usize = 10_000;

/// The main fork database.
/// RocksDB-primary with bounded LRU caches.
/// Implements revm Database trait.
///
/// Read path: LRU cache → RocksDB → remote fetcher (for state)
/// Write path: RocksDB + LRU cache update
pub struct ForkDB {
    /// Fork block number
    pub fork_block: u64,
    /// Chain ID
    pub chain_id: u64,

    // ── LRU caches (bounded memory) ──
    account_cache: Mutex<LruCache<Address, Option<AccountInfo>>>,
    storage_cache: Mutex<LruCache<(Address, U256), U256>>,
    code_cache: Mutex<LruCache<B256, Bytecode>>,
    block_hash_cache: Mutex<LruCache<u64, B256>>,
    block_cache: Mutex<LruCache<u64, StoredBlock>>,
    block_by_hash_cache: Mutex<LruCache<B256, u64>>,
    tx_cache: Mutex<LruCache<B256, StoredTransaction>>,
    receipt_cache: Mutex<LruCache<B256, StoredReceipt>>,

    /// Remote fetcher for upstream state
    pub fetcher: RemoteFetcher,

    /// Impersonated accounts (tiny set, unbounded is fine)
    pub impersonated: DashMap<Address, bool>,

    /// Accounts modified by local actions (dev funding, cheatcodes, local txs).
    /// Small bounded set — only addresses we've explicitly modified.
    pub locally_modified: DashMap<Address, ()>,

    /// Snapshots (tiny set, only used by dev tooling)
    pub snapshots: RwLock<std::collections::HashMap<U256, SnapshotData>>,
    pub next_snapshot_id: RwLock<U256>,

    /// RocksDB — the primary data store (required, not optional)
    pub rocks: Arc<RocksStore>,
}

#[derive(Debug, Clone)]
pub struct SnapshotData {
    pub block_number: u64,
    pub accounts: std::collections::HashMap<Address, AccountInfo>,
    pub storage: std::collections::HashMap<(Address, U256), U256>,
}

impl ForkDB {
    /// Create a new ForkDB backed by RocksDB with bounded LRU caches.
    /// RocksDB is REQUIRED — no optional persistence.
    pub fn new(rpc_url: String, fork_block: u64, chain_id: u64, rocks: Arc<RocksStore>) -> Self {
        Self {
            fork_block,
            chain_id,
            account_cache: Mutex::new(LruCache::new(NonZeroUsize::new(DEFAULT_ACCOUNT_CACHE).unwrap())),
            storage_cache: Mutex::new(LruCache::new(NonZeroUsize::new(DEFAULT_STORAGE_CACHE).unwrap())),
            code_cache: Mutex::new(LruCache::new(NonZeroUsize::new(DEFAULT_CODE_CACHE).unwrap())),
            block_hash_cache: Mutex::new(LruCache::new(NonZeroUsize::new(DEFAULT_BLOCK_HASH_CACHE).unwrap())),
            block_cache: Mutex::new(LruCache::new(NonZeroUsize::new(DEFAULT_BLOCK_CACHE).unwrap())),
            block_by_hash_cache: Mutex::new(LruCache::new(NonZeroUsize::new(DEFAULT_BLOCK_CACHE).unwrap())),
            tx_cache: Mutex::new(LruCache::new(NonZeroUsize::new(DEFAULT_TX_CACHE).unwrap())),
            receipt_cache: Mutex::new(LruCache::new(NonZeroUsize::new(DEFAULT_RECEIPT_CACHE).unwrap())),
            fetcher: RemoteFetcher::new(rpc_url, fork_block),
            impersonated: DashMap::new(),
            locally_modified: DashMap::new(),
            snapshots: RwLock::new(std::collections::HashMap::new()),
            next_snapshot_id: RwLock::new(U256::ZERO),
            rocks,
        }
    }

    /// Fast startup: read head + fork block + locally_modified set from RocksDB.
    /// O(1) memory — no bulk loading into DashMaps.
    /// Returns (persisted_head, persisted_fork_block) or None if empty.
    pub fn recover_metadata(&self) -> Option<(u64, u64)> {
        let head = self.rocks.get_head_block()?;
        let fork = self.rocks.get_fork_block().unwrap_or(self.fork_block);

        // Load locally-modified set (small, bounded to explicitly modified addresses)
        let local_addrs = self.rocks.load_all_local_accounts();
        let n_local = local_addrs.len();
        for addr in local_addrs {
            self.locally_modified.insert(addr, ());
        }

        info!(
            "Metadata recovered: head={}, fork={}, locally_modified={}",
            head, fork, n_local
        );

        Some((head, fork))
    }

    // ── Account operations ──

    /// Set account: write to RocksDB + update LRU cache
    pub fn set_account(&self, address: Address, info: AccountInfo) {
        // Write code to RocksDB if present
        if let Some(ref code) = info.code {
            self.rocks.put_code(&info.code_hash, &code.original_bytes());
            self.code_cache.lock().put(info.code_hash, code.clone());
        }

        // Write account to RocksDB
        self.rocks.put_account(&address, &info);

        // Update LRU cache
        self.account_cache.lock().put(address, Some(info));
    }

    /// Set storage: write to RocksDB + update LRU cache
    pub fn set_storage(&self, address: Address, index: U256, value: U256) {
        self.rocks.put_storage(&address, &index, &value);
        self.storage_cache.lock().put((address, index), value);
    }

    /// Mark an account as locally modified (dev funding, cheatcodes, local tx)
    pub fn mark_locally_modified(&self, address: Address) {
        self.locally_modified.insert(address, ());
        self.rocks.put_local_account(&address);
    }

    /// Check if an account has been locally modified
    pub fn is_locally_modified(&self, address: &Address) -> bool {
        self.locally_modified.contains_key(address)
    }

    /// Resolve account: LRU cache → RocksDB → remote fetcher
    pub fn resolve_account(&self, address: Address) -> std::result::Result<Option<AccountInfo>, ForkDbError> {
        // 1. Check LRU cache
        {
            let mut cache = self.account_cache.lock();
            if let Some(cached) = cache.get(&address) {
                return Ok(cached.clone());
            }
        }

        // 2. Check RocksDB
        if let Some(info) = self.rocks.get_account(&address) {
            self.account_cache.lock().put(address, Some(info.clone()));
            return Ok(Some(info));
        }

        // 3. Fetch from remote
        debug!("Fetching account {:?} from upstream", address);
        let result = self.fetcher.fetch_account(address)?;

        // Cache the result (including None for empty accounts)
        self.account_cache.lock().put(address, result.clone());
        if let Some(ref info) = result {
            if let Some(ref code) = info.code {
                self.code_cache.lock().put(info.code_hash, code.clone());
            }
            // Also persist upstream-fetched data to RocksDB for future lookups
            self.rocks.put_account(&address, info);
        }

        Ok(result)
    }

    /// Resolve storage: LRU cache → RocksDB → remote fetcher
    pub fn resolve_storage(&self, address: Address, index: U256) -> std::result::Result<U256, ForkDbError> {
        // 1. Check LRU cache
        {
            let mut cache = self.storage_cache.lock();
            if let Some(&cached) = cache.get(&(address, index)) {
                return Ok(cached);
            }
        }

        // 2. Check RocksDB
        if let Some(val) = self.rocks.get_storage(&address, &index) {
            self.storage_cache.lock().put((address, index), val);
            return Ok(val);
        }

        // 3. Fetch from remote
        debug!("Fetching storage {:?}[{:?}] from upstream", address, index);
        let result = self.fetcher.fetch_storage(address, index)?;

        // Cache + persist
        self.storage_cache.lock().put((address, index), result);
        self.rocks.put_storage(&address, &index, &result);
        Ok(result)
    }

    // ── Block/Transaction/Receipt operations ──

    /// Store a block + write to RocksDB + update caches
    pub fn store_block(&self, block: StoredBlock) {
        let number = block.number;
        let hash = block.hash;

        self.rocks.put_block(&block);
        self.rocks.set_head_block(number);

        // Update caches
        self.block_cache.lock().put(number, block);
        self.block_by_hash_cache.lock().put(hash, number);
        self.block_hash_cache.lock().put(number, hash);
    }

    /// Store a transaction + write to RocksDB + update cache
    pub fn store_transaction(&self, tx: StoredTransaction) {
        let hash = tx.hash;
        self.rocks.put_transaction(&tx);
        self.tx_cache.lock().put(hash, tx);
    }

    /// Store a receipt + write to RocksDB + update cache
    pub fn store_receipt(&self, receipt: StoredReceipt) {
        let hash = receipt.tx_hash;
        self.rocks.put_receipt(&receipt);
        self.receipt_cache.lock().put(hash, receipt);
    }

    /// Store call traces for a transaction
    pub fn store_traces(&self, tx_hash: B256, traces_json: &[u8]) {
        self.rocks.put_traces(&tx_hash, traces_json);
    }

    /// Get stored call traces for a transaction
    pub fn get_traces(&self, tx_hash: &B256) -> Option<Vec<u8>> {
        self.rocks.get_traces(tx_hash)
    }

    /// Get a block by number: cache → RocksDB
    pub fn get_block(&self, number: u64) -> Option<StoredBlock> {
        {
            let mut cache = self.block_cache.lock();
            if let Some(block) = cache.get(&number) {
                return Some(block.clone());
            }
        }
        let block = self.rocks.get_block(number)?;
        self.block_cache.lock().put(number, block.clone());
        Some(block)
    }

    /// Get a block by hash: cache → RocksDB
    pub fn get_block_by_hash(&self, hash: B256) -> Option<StoredBlock> {
        let number = {
            let mut cache = self.block_by_hash_cache.lock();
            if let Some(&n) = cache.get(&hash) {
                Some(n)
            } else {
                let n = self.rocks.get_block_number_by_hash(&hash)?;
                cache.put(hash, n);
                Some(n)
            }
        };
        number.and_then(|n| self.get_block(n))
    }

    /// Get a transaction by hash: cache → RocksDB
    pub fn get_transaction(&self, hash: B256) -> Option<StoredTransaction> {
        {
            let mut cache = self.tx_cache.lock();
            if let Some(tx) = cache.get(&hash) {
                return Some(tx.clone());
            }
        }
        let tx = self.rocks.get_transaction(&hash)?;
        self.tx_cache.lock().put(hash, tx.clone());
        Some(tx)
    }

    /// Get a receipt by hash: cache → RocksDB
    pub fn get_receipt(&self, hash: B256) -> Option<StoredReceipt> {
        {
            let mut cache = self.receipt_cache.lock();
            if let Some(r) = cache.get(&hash) {
                return Some(r.clone());
            }
        }
        let receipt = self.rocks.get_receipt(&hash)?;
        self.receipt_cache.lock().put(hash, receipt.clone());
        Some(receipt)
    }

    /// Get local blocks in a block number range (for eth_getLogs merge).
    pub fn get_local_blocks_in_range(&self, from: u64, to: u64) -> Vec<StoredBlock> {
        self.rocks.get_local_blocks_in_range(from, to)
    }

    /// Remove a block and its associated transactions/receipts (for reorg handling)
    pub fn remove_block(&self, number: u64) {
        if let Some(block) = self.get_block(number) {
            // Remove from caches
            self.block_cache.lock().pop(&number);
            self.block_by_hash_cache.lock().pop(&block.hash);
            self.block_hash_cache.lock().pop(&number);

            // Remove associated transactions and receipts from caches
            for tx_hash in &block.transactions {
                self.tx_cache.lock().pop(tx_hash);
                self.receipt_cache.lock().pop(tx_hash);
            }

            // Remove from RocksDB
            self.rocks.remove_block(number, &block.hash, &block.transactions);
        }
    }

    // ── Snapshot/Revert (dev tooling, small memory) ──

    /// Take a snapshot — only snapshots locally-modified state (small set)
    pub fn snapshot(&self) -> U256 {
        let mut id = self.next_snapshot_id.write();
        let snap_id = *id;
        *id += U256::from(1);

        // Only snapshot locally-modified accounts and their storage
        let mut accounts = std::collections::HashMap::new();
        let mut storage = std::collections::HashMap::new();

        for entry in self.locally_modified.iter() {
            let addr = *entry.key();
            if let Ok(Some(info)) = self.resolve_account(addr) {
                accounts.insert(addr, info);
            }
        }

        // For storage, we'd need to track which slots were modified.
        // For now, snapshot is best-effort for the accounts.
        let snap = SnapshotData {
            block_number: 0, // Will be set by caller
            accounts,
            storage,
        };

        self.snapshots.write().insert(snap_id, snap);
        snap_id
    }

    /// Revert to a snapshot — restores locally-modified accounts
    pub fn revert(&self, id: U256) -> bool {
        let snaps = self.snapshots.read();
        if let Some(snap) = snaps.get(&id) {
            for (addr, info) in &snap.accounts {
                self.set_account(*addr, info.clone());
            }
            for ((addr, idx), val) in &snap.storage {
                self.set_storage(*addr, *idx, *val);
            }
            true
        } else {
            false
        }
    }

    /// Check if account is impersonated
    pub fn is_impersonated(&self, address: &Address) -> bool {
        self.impersonated.contains_key(address)
    }

    /// Clear caches and non-local state for re-anchor.
    /// Returns count of cleared locally_modified entries (0 — we keep them all).
    pub fn clear_caches_for_reanchor(&self) {
        // Clear all LRU caches — stale upstream data will be re-fetched at new pin
        self.account_cache.lock().clear();
        self.storage_cache.lock().clear();
        self.code_cache.lock().clear();
        self.block_hash_cache.lock().clear();
        // Keep block/tx/receipt caches — those are our own data
    }

    /// Get cache statistics for monitoring.
    /// Each lock is acquired/released via separate `let` bindings to avoid
    /// deadlock from Rust's temporary lifetime rules in struct literals.
    pub fn cache_stats(&self) -> CacheStats {
        let account_cache_len = self.account_cache.lock().len();
        let account_cache_cap = self.account_cache.lock().cap().get();
        let storage_cache_len = self.storage_cache.lock().len();
        let storage_cache_cap = self.storage_cache.lock().cap().get();
        let code_cache_len = self.code_cache.lock().len();
        let locally_modified_count = self.locally_modified.len();
        CacheStats {
            account_cache_len,
            account_cache_cap,
            storage_cache_len,
            storage_cache_cap,
            code_cache_len,
            locally_modified_count,
        }
    }
}

/// Cache statistics for mirror_status
pub struct CacheStats {
    pub account_cache_len: usize,
    pub account_cache_cap: usize,
    pub storage_cache_len: usize,
    pub storage_cache_cap: usize,
    pub code_cache_len: usize,
    pub locally_modified_count: usize,
}

// ── Public resolve methods (used by DbRef) ──

impl ForkDB {
    /// Resolve code by hash: LRU cache → RocksDB → empty fallback
    pub fn resolve_code_by_hash(&self, code_hash: B256) -> std::result::Result<Bytecode, ForkDbError> {
        {
            let mut cache = self.code_cache.lock();
            if let Some(code) = cache.get(&code_hash) {
                return Ok(code.clone());
            }
        }
        if let Some(code_bytes) = self.rocks.get_code(&code_hash) {
            let bytecode = Bytecode::new_raw(Bytes::from(code_bytes));
            self.code_cache.lock().put(code_hash, bytecode.clone());
            return Ok(bytecode);
        }
        Ok(Bytecode::new())
    }

    /// Resolve block hash: LRU cache → RocksDB → upstream fetcher
    pub fn resolve_block_hash(&self, number: u64) -> std::result::Result<B256, ForkDbError> {
        {
            let mut cache = self.block_hash_cache.lock();
            if let Some(&hash) = cache.get(&number) {
                return Ok(hash);
            }
        }
        if let Some(block) = self.rocks.get_block(number) {
            self.block_hash_cache.lock().put(number, block.hash);
            return Ok(block.hash);
        }
        let hash = self.fetcher.fetch_block_hash(number)?;
        self.block_hash_cache.lock().put(number, hash);
        Ok(hash)
    }
}

// ── DbRef: lock-free Database adapter ──
//
// Since ForkDB uses interior mutability for all its data structures (Mutex for
// LRU caches, DashMap for sets, Arc<RocksStore> for persistence), all its
// resolve_* methods only require &self. This newtype wraps &ForkDB and
// implements revm's Database trait (which requires &mut self) by delegating
// to &self methods — completely sound and lock-free.

/// Lock-free adapter implementing revm's `Database` trait for `&ForkDB`.
pub struct DbRef<'a>(pub &'a ForkDB);

impl Database for DbRef<'_> {
    type Error = ForkDbError;

    fn basic(&mut self, address: Address) -> std::result::Result<Option<AccountInfo>, Self::Error> {
        self.0.resolve_account(address)
    }

    fn code_by_hash(&mut self, code_hash: B256) -> std::result::Result<Bytecode, Self::Error> {
        self.0.resolve_code_by_hash(code_hash)
    }

    fn storage(&mut self, address: Address, index: U256) -> std::result::Result<U256, Self::Error> {
        self.0.resolve_storage(address, index)
    }

    fn block_hash(&mut self, number: u64) -> std::result::Result<B256, Self::Error> {
        self.0.resolve_block_hash(number)
    }
}
