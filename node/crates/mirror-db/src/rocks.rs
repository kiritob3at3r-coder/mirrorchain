//! RocksDB primary persistence layer.
//!
//! This IS the database. LRU caches sit in front for hot-path reads.
//! All state mutations go through here.

use crate::types::*;
use alloy::primitives::{Address, B256, U256};
use revm::state::AccountInfo;
use rocksdb::{ColumnFamilyDescriptor, Options, WriteBatch, DB};
use std::path::Path;
use tracing::{error, info};

const CF_ACCOUNTS: &str = "accounts";
const CF_STORAGE: &str = "storage";
const CF_CODE: &str = "code";
const CF_BLOCKS: &str = "blocks";
const CF_BLOCKS_BY_HASH: &str = "blocks_by_hash";
const CF_TRANSACTIONS: &str = "transactions";
const CF_RECEIPTS: &str = "receipts";
const CF_META: &str = "meta";
const CF_LOCAL_ACCOUNTS: &str = "local_accounts";
const CF_TRACES: &str = "traces";

const ALL_CFS: &[&str] = &[
    CF_ACCOUNTS,
    CF_STORAGE,
    CF_CODE,
    CF_BLOCKS,
    CF_BLOCKS_BY_HASH,
    CF_TRANSACTIONS,
    CF_RECEIPTS,
    CF_META,
    CF_LOCAL_ACCOUNTS,
    CF_TRACES,
];

/// RocksDB persistence store with column families for each data type.
pub struct RocksStore {
    db: DB,
}

impl RocksStore {
    /// Open or create the database at the given path with optimized settings.
    pub fn open(path: &Path) -> eyre::Result<Self> {
        let mut opts = Options::default();
        opts.create_if_missing(true);
        opts.create_missing_column_families(true);

        // Optimize for our workload: mostly random reads with some sequential scans
        opts.set_max_background_jobs(4);
        opts.set_max_write_buffer_number(3);
        opts.set_write_buffer_size(64 * 1024 * 1024); // 64 MB

        // Block cache: 512 MB shared across all CFs
        let block_cache = rocksdb::Cache::new_lru_cache(512 * 1024 * 1024);
        let mut block_opts = rocksdb::BlockBasedOptions::default();
        block_opts.set_block_cache(&block_cache);
        block_opts.set_bloom_filter(10.0, false);

        let cfs: Vec<ColumnFamilyDescriptor> = ALL_CFS
            .iter()
            .map(|name| {
                let mut cf_opts = Options::default();
                cf_opts.set_block_based_table_factory(&block_opts);
                ColumnFamilyDescriptor::new(*name, cf_opts)
            })
            .collect();

        let db = DB::open_cf_descriptors(&opts, path, cfs)?;
        info!("RocksDB opened at {}", path.display());
        Ok(Self { db })
    }

    // ── Meta ──────────────────────────────────────────────────────────

    pub fn get_head_block(&self) -> Option<u64> {
        let cf = self.db.cf_handle(CF_META)?;
        let bytes = self.db.get_cf(&cf, b"head_block").ok()??;
        Some(u64::from_be_bytes(bytes.as_slice().try_into().ok()?))
    }

    pub fn set_head_block(&self, block: u64) {
        if let Some(cf) = self.db.cf_handle(CF_META) {
            let _ = self.db.put_cf(&cf, b"head_block", block.to_be_bytes());
        }
    }

    pub fn get_fork_block(&self) -> Option<u64> {
        let cf = self.db.cf_handle(CF_META)?;
        let bytes = self.db.get_cf(&cf, b"fork_block").ok()??;
        Some(u64::from_be_bytes(bytes.as_slice().try_into().ok()?))
    }

    pub fn set_fork_block(&self, block: u64) {
        if let Some(cf) = self.db.cf_handle(CF_META) {
            let _ = self.db.put_cf(&cf, b"fork_block", block.to_be_bytes());
        }
    }

    pub fn get_base_fee(&self) -> Option<u64> {
        let cf = self.db.cf_handle(CF_META)?;
        let bytes = self.db.get_cf(&cf, b"base_fee").ok()??;
        Some(u64::from_be_bytes(bytes.as_slice().try_into().ok()?))
    }

    pub fn set_base_fee(&self, base_fee: u64) {
        if let Some(cf) = self.db.cf_handle(CF_META) {
            let _ = self.db.put_cf(&cf, b"base_fee", base_fee.to_be_bytes());
        }
    }

    // ── Accounts ──────────────────────────────────────────────────────

    pub fn put_account(&self, address: &Address, info: &AccountInfo) {
        let cf = match self.db.cf_handle(CF_ACCOUNTS) {
            Some(cf) => cf,
            None => return,
        };
        let stored = StoredAccount::from(info.clone());
        match serde_json::to_vec(&stored) {
            Ok(data) => {
                if let Err(e) = self.db.put_cf(&cf, address.as_slice(), &data) {
                    error!("rocks: put_account {:?}: {}", address, e);
                }
            }
            Err(e) => error!("rocks: serialize account {:?}: {}", address, e),
        }
    }

    pub fn get_account(&self, address: &Address) -> Option<AccountInfo> {
        let cf = self.db.cf_handle(CF_ACCOUNTS)?;
        let data = self.db.get_cf(&cf, address.as_slice()).ok()??;
        let stored: StoredAccount = serde_json::from_slice(&data).ok()?;
        stored.to_account_info()
    }

    // ── Storage ───────────────────────────────────────────────────────

    fn storage_key(address: &Address, index: &U256) -> [u8; 52] {
        let mut key = [0u8; 52];
        key[..20].copy_from_slice(address.as_slice());
        key[20..].copy_from_slice(&index.to_be_bytes::<32>());
        key
    }

    pub fn put_storage(&self, address: &Address, index: &U256, value: &U256) {
        let cf = match self.db.cf_handle(CF_STORAGE) {
            Some(cf) => cf,
            None => return,
        };
        if let Err(e) = self.db.put_cf(&cf, Self::storage_key(address, index), value.to_be_bytes::<32>()) {
            error!("rocks: put_storage {:?}[{:?}]: {}", address, index, e);
        }
    }

    pub fn get_storage(&self, address: &Address, index: &U256) -> Option<U256> {
        let cf = self.db.cf_handle(CF_STORAGE)?;
        let data = self.db.get_cf(&cf, Self::storage_key(address, index)).ok()??;
        (data.len() == 32).then(|| U256::from_be_slice(&data))
    }

    // ── Code ──────────────────────────────────────────────────────────

    pub fn put_code(&self, hash: &B256, code: &[u8]) {
        let cf = match self.db.cf_handle(CF_CODE) {
            Some(cf) => cf,
            None => return,
        };
        if let Err(e) = self.db.put_cf(&cf, hash.as_slice(), code) {
            error!("rocks: put_code {:?}: {}", hash, e);
        }
    }

    pub fn get_code(&self, hash: &B256) -> Option<Vec<u8>> {
        let cf = self.db.cf_handle(CF_CODE)?;
        let data = self.db.get_cf(&cf, hash.as_slice()).ok()??;
        Some(data.to_vec())
    }

    // ── Blocks ────────────────────────────────────────────────────────

    pub fn put_block(&self, block: &StoredBlock) {
        let cf_blocks = match self.db.cf_handle(CF_BLOCKS) {
            Some(cf) => cf,
            None => return,
        };
        let cf_by_hash = match self.db.cf_handle(CF_BLOCKS_BY_HASH) {
            Some(cf) => cf,
            None => return,
        };

        match serde_json::to_vec(block) {
            Ok(data) => {
                let num_key = block.number.to_be_bytes();
                let mut batch = WriteBatch::default();
                batch.put_cf(&cf_blocks, num_key, &data);
                batch.put_cf(&cf_by_hash, block.hash.as_slice(), num_key);
                if let Err(e) = self.db.write(batch) {
                    error!("rocks: put_block {}: {}", block.number, e);
                }
            }
            Err(e) => error!("rocks: serialize block {}: {}", block.number, e),
        }
    }

    pub fn get_block(&self, number: u64) -> Option<StoredBlock> {
        let cf = self.db.cf_handle(CF_BLOCKS)?;
        let data = self.db.get_cf(&cf, number.to_be_bytes()).ok()??;
        serde_json::from_slice(&data).ok()
    }

    pub fn get_block_number_by_hash(&self, hash: &B256) -> Option<u64> {
        let cf = self.db.cf_handle(CF_BLOCKS_BY_HASH)?;
        let data = self.db.get_cf(&cf, hash.as_slice()).ok()??;
        Some(u64::from_be_bytes(data.as_slice().try_into().ok()?))
    }

    /// Remove a block and its associated data
    pub fn remove_block(&self, number: u64, hash: &B256, tx_hashes: &[B256]) {
        let mut batch = WriteBatch::default();

        if let Some(cf) = self.db.cf_handle(CF_BLOCKS) {
            batch.delete_cf(&cf, number.to_be_bytes());
        }
        if let Some(cf) = self.db.cf_handle(CF_BLOCKS_BY_HASH) {
            batch.delete_cf(&cf, hash.as_slice());
        }
        if let Some(cf_tx) = self.db.cf_handle(CF_TRANSACTIONS) {
            if let Some(cf_rcpt) = self.db.cf_handle(CF_RECEIPTS) {
                for tx_hash in tx_hashes {
                    batch.delete_cf(&cf_tx, tx_hash.as_slice());
                    batch.delete_cf(&cf_rcpt, tx_hash.as_slice());
                }
            }
        }

        if let Err(e) = self.db.write(batch) {
            error!("rocks: remove_block {}: {}", number, e);
        }
    }

    // ── Transactions ──────────────────────────────────────────────────

    pub fn put_transaction(&self, tx: &StoredTransaction) {
        let cf = match self.db.cf_handle(CF_TRANSACTIONS) {
            Some(cf) => cf,
            None => return,
        };
        match serde_json::to_vec(tx) {
            Ok(data) => {
                if let Err(e) = self.db.put_cf(&cf, tx.hash.as_slice(), &data) {
                    error!("rocks: put_tx {:?}: {}", tx.hash, e);
                }
            }
            Err(e) => error!("rocks: serialize tx {:?}: {}", tx.hash, e),
        }
    }

    pub fn get_transaction(&self, hash: &B256) -> Option<StoredTransaction> {
        let cf = self.db.cf_handle(CF_TRANSACTIONS)?;
        let data = self.db.get_cf(&cf, hash.as_slice()).ok()??;
        serde_json::from_slice(&data).ok()
    }

    // ── Receipts ──────────────────────────────────────────────────────

    pub fn put_receipt(&self, receipt: &StoredReceipt) {
        let cf = match self.db.cf_handle(CF_RECEIPTS) {
            Some(cf) => cf,
            None => return,
        };
        match serde_json::to_vec(receipt) {
            Ok(data) => {
                if let Err(e) = self.db.put_cf(&cf, receipt.tx_hash.as_slice(), &data) {
                    error!("rocks: put_receipt {:?}: {}", receipt.tx_hash, e);
                }
            }
            Err(e) => error!("rocks: serialize receipt {:?}: {}", receipt.tx_hash, e),
        }
    }

    pub fn get_receipt(&self, hash: &B256) -> Option<StoredReceipt> {
        let cf = self.db.cf_handle(CF_RECEIPTS)?;
        let data = self.db.get_cf(&cf, hash.as_slice()).ok()??;
        serde_json::from_slice(&data).ok()
    }

    // ── Local Accounts (locally-modified tracking) ──────────────────────

    pub fn put_local_account(&self, address: &Address) {
        let cf = match self.db.cf_handle(CF_LOCAL_ACCOUNTS) {
            Some(cf) => cf,
            None => return,
        };
        if let Err(e) = self.db.put_cf(&cf, address.as_slice(), &[]) {
            error!("rocks: put_local_account {:?}: {}", address, e);
        }
    }

    // ── Traces ─────────────────────────────────────────────────────

    pub fn put_traces(&self, tx_hash: &B256, traces_json: &[u8]) {
        let cf = match self.db.cf_handle(CF_TRACES) {
            Some(cf) => cf,
            None => return,
        };
        if let Err(e) = self.db.put_cf(&cf, tx_hash.as_slice(), traces_json) {
            error!("rocks: put_traces {:?}: {}", tx_hash, e);
        }
    }

    pub fn get_traces(&self, tx_hash: &B256) -> Option<Vec<u8>> {
        let cf = self.db.cf_handle(CF_TRACES)?;
        let data = self.db.get_cf(&cf, tx_hash.as_slice()).ok()??;
        Some(data.to_vec())
    }

    /// Scan blocks CF for local blocks in [from, to] range.
    pub fn get_local_blocks_in_range(&self, from: u64, to: u64) -> Vec<StoredBlock> {
        let cf = match self.db.cf_handle(CF_BLOCKS) {
            Some(cf) => cf,
            None => return vec![],
        };
        let mut blocks = Vec::new();
        let iter = self.db.iterator_cf(
            &cf,
            rocksdb::IteratorMode::From(&from.to_be_bytes(), rocksdb::Direction::Forward),
        );
        for item in iter {
            if let Ok((key, value)) = item {
                if key.len() != 8 { continue; }
                let num = u64::from_be_bytes(key[..8].try_into().unwrap());
                if num > to { break; }
                if let Ok(block) = serde_json::from_slice::<StoredBlock>(&value) {
                    if block.is_local {
                        blocks.push(block);
                    }
                }
            }
        }
        blocks
    }

    pub fn load_all_local_accounts(&self) -> Vec<Address> {
        let cf = match self.db.cf_handle(CF_LOCAL_ACCOUNTS) {
            Some(cf) => cf,
            None => return vec![],
        };
        self.db
            .iterator_cf(&cf, rocksdb::IteratorMode::Start)
            .filter_map(|item| {
                let (key, _value) = item.ok()?;
                if key.len() != 20 {
                    return None;
                }
                Some(Address::from_slice(&key))
            })
            .collect()
    }
}
