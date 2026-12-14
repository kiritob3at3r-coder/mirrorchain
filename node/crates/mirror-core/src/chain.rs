//! Chain manager: block production, transaction pool, state management

use alloy::primitives::{Address, B256, Bytes, U256, keccak256, TxKind};
use mirror_db::{DbRef, ForkDB, StoredBlock, StoredLog, StoredReceipt, StoredTransaction};
use revm::context::{BlockEnv, TxEnv};
use revm::context_interface::result::{ExecutionResult, Output};
use revm::state::AccountInfo;
use parking_lot::RwLock;
use std::collections::VecDeque;
use std::sync::Arc;
use std::sync::atomic::{AtomicU64, Ordering};
use tokio::sync::broadcast;
use tracing::{debug, info, warn, error};

use crate::executor::TxExecutor;

/// Pending transaction in the mempool
#[derive(Debug, Clone)]
pub struct PendingTx {
    pub raw: Bytes,
    pub hash: B256,
    pub from: Address,
    pub tx_env: TxEnv,
}

/// Mining mode
#[derive(Debug, Clone, PartialEq)]
pub enum MiningMode {
    Interval(u64),
    Instant,
    /// Blocks are produced by the canonical lane (upstream mirror)
    Canonical,
}

/// New block notification
#[derive(Debug, Clone)]
pub struct NewBlock {
    pub number: u64,
    pub hash: B256,
}

/// New pending tx notification
#[derive(Debug, Clone)]
pub struct NewPendingTx {
    pub hash: B256,
}

/// Chain manager: orchestrates block production and state
pub struct ChainManager {
    pub db: Arc<ForkDB>,
    pub chain_id: u64,
    pub fork_block: AtomicU64,
    pub head_block: RwLock<u64>,
    pub mining_mode: RwLock<MiningMode>,
    pub block_time_ms: RwLock<u64>,
    pub mempool: RwLock<VecDeque<PendingTx>>,
    pub next_block_timestamp: RwLock<Option<u64>>,
    pub time_offset: RwLock<i64>,
    pub base_fee: RwLock<u64>,
    pub gas_limit: RwLock<u64>,
    pub new_block_tx: broadcast::Sender<NewBlock>,
    pub new_pending_tx: broadcast::Sender<NewPendingTx>,
    pub new_heads_tx: broadcast::Sender<serde_json::Value>,
    pub new_logs_tx: broadcast::Sender<serde_json::Value>,
    pub dev_accounts: RwLock<Vec<Address>>,
    /// Latest known upstream block (set by canonical lane + background poller)
    pub upstream_head: AtomicU64,
    /// Total diverged replay transactions
    pub divergence_count: AtomicU64,
    /// Upstream RPC URL (set once by canonical lane, read by mirror_status)
    pub upstream_rpc: RwLock<String>,
}

impl ChainManager {
    pub fn new(
        db: Arc<ForkDB>,
        chain_id: u64,
        fork_block: u64,
        mining_mode: MiningMode,
        block_time_ms: u64,
    ) -> Arc<Self> {
        let (new_block_tx, _) = broadcast::channel(256);
        let (new_pending_tx, _) = broadcast::channel(256);
        let (new_heads_tx, _) = broadcast::channel(256);
        let (new_logs_tx, _) = broadcast::channel(256);

        // Default base fee = 0 so any gas price passes validation on a fresh chain.
        // After mining a local block, EIP-1559 math adjusts and persists the value.
        let initial_base_fee = db.rocks.get_base_fee().unwrap_or(0);

        Arc::new(Self {
            db,
            chain_id,
            fork_block: AtomicU64::new(fork_block),
            head_block: RwLock::new(fork_block),
            mining_mode: RwLock::new(mining_mode),
            block_time_ms: RwLock::new(block_time_ms),
            mempool: RwLock::new(VecDeque::new()),
            next_block_timestamp: RwLock::new(None),
            time_offset: RwLock::new(0),
            base_fee: RwLock::new(initial_base_fee),
            gas_limit: RwLock::new(30_000_000),
            new_block_tx,
            new_pending_tx,
            new_heads_tx,
            new_logs_tx,
            dev_accounts: RwLock::new(Vec::new()),
            upstream_head: AtomicU64::new(0),
            divergence_count: AtomicU64::new(0),
            upstream_rpc: RwLock::new(String::new()),
        })
    }

    pub fn block_number(&self) -> u64 {
        *self.head_block.read()
    }

    /// Unified head: max(upstream_head, latest_local_block) — the single chain-tip truth.
    pub fn unified_head(&self) -> u64 {
        let local = *self.head_block.read();
        let upstream = self.upstream_head.load(Ordering::Relaxed);
        std::cmp::max(local, upstream)
    }

    /// Get the current effective fork block (may change after re-anchor)
    pub fn effective_fork_block(&self) -> u64 {
        self.fork_block.load(Ordering::Relaxed)
    }

    /// Update the fork block (used by re-anchor)
    pub fn set_fork_block(&self, block: u64) {
        self.fork_block.store(block, Ordering::Relaxed);
    }

    pub fn current_base_fee(&self) -> u64 {
        *self.base_fee.read()
    }

    pub fn current_gas_limit(&self) -> u64 {
        *self.gas_limit.read()
    }

    pub fn current_timestamp(&self) -> u64 {
        let now = chrono::Utc::now().timestamp() as u64;
        let offset = *self.time_offset.read();
        (now as i64 + offset) as u64
    }

    pub fn next_block_env(&self) -> BlockEnv {
        let last_local = self.block_number();
        let upstream = self.upstream_head.load(Ordering::Relaxed);
        let number = std::cmp::max(upstream + 1, last_local + 1);
        let timestamp = self.next_block_timestamp.read()
            .unwrap_or_else(|| self.current_timestamp());

        BlockEnv {
            number: U256::from(number),
            beneficiary: Address::ZERO,
            timestamp: U256::from(timestamp),
            gas_limit: self.current_gas_limit(),
            basefee: self.current_base_fee(),
            difficulty: U256::ZERO,
            prevrandao: Some(keccak256(number.to_be_bytes())),
            blob_excess_gas_and_price: Some(revm::context_interface::block::BlobExcessGasAndPrice::new_with_spec(0, revm::primitives::hardfork::SpecId::PRAGUE)),
            ..Default::default()
        }
    }

    /// Submit a raw transaction to the mempool
    pub fn submit_raw_tx(&self, raw: Bytes) -> eyre::Result<B256> {
        let hash = keccak256(&raw);

        // Decode the raw transaction to extract fields
        let (tx_env, from) = self.decode_raw_tx(&raw)?;

        let pending = PendingTx {
            raw: raw.clone(),
            hash,
            from,
            tx_env,
        };

        let _ = self.new_pending_tx.send(NewPendingTx { hash });
        self.mempool.write().push_back(pending);

        // If instant mining, mine immediately (not in canonical mode — txs wait for next upstream block)
        if *self.mining_mode.read() == MiningMode::Instant {
            self.mine_block()?;
        }

        Ok(hash)
    }

    /// Decode a raw RLP-encoded transaction into a TxEnv + sender
    fn decode_raw_tx(&self, raw: &[u8]) -> eyre::Result<(TxEnv, Address)> {
        use alloy::consensus::TxEnvelope;
        use alloy::consensus::transaction::SignerRecoverable;
        use alloy::eips::eip2718::Decodable2718;

        let envelope = TxEnvelope::decode_2718(&mut &raw[..])
            .map_err(|e| eyre::eyre!("Failed to decode transaction: {:?}", e))?;

        let signer = envelope.recover_signer()
            .map_err(|e| eyre::eyre!("Failed to recover signer: {:?}", e))?;

        let mut tx_env = TxEnv::default();
        tx_env.caller = signer;
        tx_env.chain_id = Some(self.chain_id);

        match &envelope {
            TxEnvelope::Legacy(signed) => {
                let tx = signed.tx();
                tx_env.gas_limit = tx.gas_limit;
                tx_env.gas_price = tx.gas_price;
                tx_env.value = tx.value;
                tx_env.data = tx.input.clone();
                tx_env.nonce = tx.nonce;
                tx_env.kind = tx.to;
                tx_env.tx_type = 0;
            }
            TxEnvelope::Eip1559(signed) => {
                let tx = signed.tx();
                tx_env.gas_limit = tx.gas_limit;
                tx_env.gas_price = tx.max_fee_per_gas;
                tx_env.gas_priority_fee = Some(tx.max_priority_fee_per_gas);
                tx_env.value = tx.value;
                tx_env.data = tx.input.clone();
                tx_env.nonce = tx.nonce;
                tx_env.kind = tx.to;
                tx_env.tx_type = 2;
            }
            TxEnvelope::Eip2930(signed) => {
                let tx = signed.tx();
                tx_env.gas_limit = tx.gas_limit;
                tx_env.gas_price = tx.gas_price;
                tx_env.value = tx.value;
                tx_env.data = tx.input.clone();
                tx_env.nonce = tx.nonce;
                tx_env.kind = tx.to;
                tx_env.tx_type = 1;
            }
            _ => {
                return Err(eyre::eyre!("Unsupported transaction type"));
            }
        }

        Ok((tx_env, signer))
    }

    /// Mine a block with pending transactions
    pub fn mine_block(&self) -> eyre::Result<StoredBlock> {
        let block_env = self.next_block_env();
        let block_number = block_env.number.to::<u64>();
        let timestamp = block_env.timestamp.to::<u64>();

        let pending: Vec<PendingTx> = {
            let mut mempool = self.mempool.write();
            mempool.drain(..).collect()
        };

        let mut tx_hashes = Vec::new();
        let mut total_gas_used: u64 = 0;
        let logs_bloom = vec![0u8; 256];
        let mut tx_index: u64 = 0;
        let mut all_log_jsons: Vec<serde_json::Value> = Vec::new();

        let block_hash = keccak256(
            &[
                &block_number.to_be_bytes()[..],
                &timestamp.to_be_bytes()[..],
                &self.chain_id.to_be_bytes()[..],
            ]
            .concat(),
        );

        // Parent is the previous local block (numbers may not be consecutive after the jump)
        let parent_hash = self.db.get_block(self.block_number())
            .map(|b| b.hash)
            .unwrap_or(B256::ZERO);

        for pending_tx in &pending {
            let result = {
                let mut db_ref = DbRef(&*self.db);
                TxExecutor::execute_tx(
                    &mut db_ref,
                    &pending_tx.tx_env,
                    &block_env,
                    self.chain_id,
                )
            };

            match result {
                Ok((exec_result, state)) => {
                    let gas_used = exec_result.tx_gas_used();
                    let success = matches!(&exec_result, ExecutionResult::Success { .. });
                    let contract_address = match &exec_result {
                        ExecutionResult::Success { output: Output::Create(_, addr), .. } => *addr,
                        _ => None,
                    };

                    // Collect logs
                    let logs: Vec<StoredLog> = match &exec_result {
                        ExecutionResult::Success { logs, .. } => {
                            logs.iter().enumerate().map(|(i, log)| {
                                StoredLog {
                                    address: log.address,
                                    topics: log.topics().to_vec(),
                                    data: log.data.data.to_vec(),
                                    log_index: i as u64,
                                    tx_index,
                                }
                            }).collect()
                        }
                        _ => vec![],
                    };

                    // Collect log JSONs for subscription broadcast
                    for log in &logs {
                        all_log_jsons.push(serde_json::json!({
                            "address": format!("0x{}", hex::encode(log.address)),
                            "topics": log.topics.iter().map(|t| format!("0x{}", hex::encode(t))).collect::<Vec<_>>(),
                            "data": format!("0x{}", hex::encode(&log.data)),
                            "blockNumber": format!("0x{:x}", block_number),
                            "blockHash": format!("0x{}", hex::encode(block_hash)),
                            "transactionHash": format!("0x{}", hex::encode(pending_tx.hash)),
                            "transactionIndex": format!("0x{:x}", tx_index),
                            "logIndex": format!("0x{:x}", log.log_index),
                            "removed": false,
                        }));
                    }

                    total_gas_used += gas_used;

                    // Apply state changes to the overlay + mark as locally modified
                    for (addr, account) in &state {
                        if account.status.is_touched() {
                            let info = AccountInfo {
                                balance: account.info.balance,
                                nonce: account.info.nonce,
                                code_hash: account.info.code_hash,
                                code: account.info.code.clone(),
                                account_id: None,
                            };
                            self.db.set_account(*addr, info);
                            self.db.mark_locally_modified(*addr);

                            for (slot, storage_slot) in &account.storage {
                                self.db.set_storage(*addr, *slot, storage_slot.present_value);
                            }
                        }
                    }

                    let to = match pending_tx.tx_env.kind {
                        TxKind::Call(addr) => Some(addr),
                        TxKind::Create => None,
                    };

                    let receipt = StoredReceipt {
                        tx_hash: pending_tx.hash,
                        block_number,
                        block_hash,
                        transaction_index: tx_index,
                        from: pending_tx.from,
                        to,
                        contract_address,
                        gas_used,
                        cumulative_gas_used: total_gas_used,
                        effective_gas_price: pending_tx.tx_env.gas_price,
                        status: success,
                        logs,
                        logs_bloom: logs_bloom.clone(),
                        tx_type: pending_tx.tx_env.tx_type,
                    };

                    let stored_tx = StoredTransaction {
                        hash: pending_tx.hash,
                        block_number,
                        block_hash,
                        transaction_index: tx_index,
                        from: pending_tx.from,
                        to,
                        value: pending_tx.tx_env.value,
                        gas_limit: pending_tx.tx_env.gas_limit,
                        gas_price: pending_tx.tx_env.gas_price,
                        max_fee_per_gas: Some(pending_tx.tx_env.gas_price),
                        max_priority_fee_per_gas: pending_tx.tx_env.gas_priority_fee,
                        nonce: pending_tx.tx_env.nonce,
                        input: pending_tx.tx_env.data.to_vec(),
                        tx_type: pending_tx.tx_env.tx_type,
                        chain_id: pending_tx.tx_env.chain_id,
                        v: 0,
                        r: U256::ZERO,
                        s: U256::ZERO,
                        replay_status: None,
                    };

                    self.db.store_transaction(stored_tx);
                    self.db.store_receipt(receipt);

                    tx_hashes.push(pending_tx.hash);
                    tx_index += 1;
                }
                Err(e) => {
                    // Pre-validation failure (gas price, nonce, balance, gas limit etc.)
                    // The EVM never ran. Skip the tx — it should have been rejected
                    // at submit time. Warn so the user sees why their tx vanished.
                    warn!("Transaction {:?} dropped (pre-validation failure): {:?}", pending_tx.hash, e);
                }
            }
        }

        // Update base fee using EIP-1559 math
        let new_base_fee = self.calc_next_base_fee(
            self.current_base_fee(),
            total_gas_used,
            self.current_gas_limit(),
        );
        *self.base_fee.write() = new_base_fee;
        self.db.rocks.set_base_fee(new_base_fee);

        let block = StoredBlock {
            number: block_number,
            hash: block_hash,
            parent_hash,
            timestamp,
            gas_limit: self.current_gas_limit(),
            gas_used: total_gas_used,
            base_fee: block_env.basefee,
            miner: Address::ZERO,
            transactions: tx_hashes,
            state_root: B256::ZERO,
            receipts_root: B256::ZERO,
            logs_bloom: logs_bloom,
            extra_data: b"mirror-chain".to_vec(),
            difficulty: U256::ZERO,
            size: 0,
            nonce: 0,
            mix_hash: B256::ZERO,
            is_local: true,
        };

        self.db.store_block(block.clone());

        *self.head_block.write() = block_number;
        *self.next_block_timestamp.write() = None;

        let _ = self.new_block_tx.send(NewBlock {
            number: block_number,
            hash: block_hash,
        });

        // Broadcast newHeads-format JSON for eth_subscribe subscribers
        let head_json = serde_json::json!({
            "number": format!("0x{:x}", block_number),
            "hash": format!("0x{}", hex::encode(block_hash)),
            "parentHash": format!("0x{}", hex::encode(parent_hash)),
            "timestamp": format!("0x{:x}", timestamp),
            "gasLimit": format!("0x{:x}", block.gas_limit),
            "gasUsed": format!("0x{:x}", total_gas_used),
            "baseFeePerGas": format!("0x{:x}", block.base_fee),
            "miner": format!("0x{}", hex::encode(Address::ZERO)),
            "stateRoot": format!("0x{}", hex::encode(B256::ZERO)),
            "receiptsRoot": format!("0x{}", hex::encode(B256::ZERO)),
            "logsBloom": format!("0x{}", hex::encode(&block.logs_bloom)),
            "difficulty": "0x0",
            "extraData": format!("0x{}", hex::encode(&block.extra_data)),
            "nonce": "0x0000000000000000",
            "mixHash": format!("0x{}", hex::encode(B256::ZERO)),
            "sha3Uncles": format!("0x{}", hex::encode(B256::ZERO)),
            "transactionsRoot": format!("0x{}", hex::encode(B256::ZERO)),
        });
        let _ = self.new_heads_tx.send(head_json);

        // Broadcast logs for eth_subscribe("logs") subscribers
        for log_json in all_log_jsons {
            let _ = self.new_logs_tx.send(log_json);
        }

        info!(
            "Mined block #{} ({}) with {} txs, gas used: {}",
            block_number,
            hex::encode(&block_hash[..4]),
            tx_index,
            total_gas_used
        );

        Ok(block)
    }

    pub fn calc_next_base_fee(&self, current_base_fee: u64, gas_used: u64, gas_limit: u64) -> u64 {
        let gas_target = gas_limit / 2;
        if gas_used == gas_target {
            current_base_fee
        } else if gas_used > gas_target {
            let delta = gas_used - gas_target;
            let base_fee_delta = std::cmp::max(
                current_base_fee * delta / gas_target / 8,
                1,
            );
            current_base_fee + base_fee_delta
        } else {
            let delta = gas_target - gas_used;
            let base_fee_delta = current_base_fee * delta / gas_target / 8;
            current_base_fee.saturating_sub(base_fee_delta)
        }
    }

    pub async fn start_interval_mining(self: Arc<Self>) {
        let block_time = *self.block_time_ms.read();
        if block_time == 0 {
            return;
        }

        info!("Starting interval mining every {}ms", block_time);

        loop {
            tokio::time::sleep(tokio::time::Duration::from_millis(block_time)).await;

            if let MiningMode::Interval(_) = *self.mining_mode.read() {
                if let Err(e) = self.mine_block() {
                    error!("Failed to mine block: {:?}", e);
                }
            }
        }
    }

    pub fn set_mining_mode(&self, mode: MiningMode) {
        *self.mining_mode.write() = mode;
    }

    pub fn set_next_block_timestamp(&self, timestamp: u64) {
        *self.next_block_timestamp.write() = Some(timestamp);
    }

    pub fn increase_time(&self, seconds: i64) -> u64 {
        {
            let mut offset = self.time_offset.write();
            *offset += seconds;
        }
        self.current_timestamp()
    }

    pub fn snapshot(&self) -> U256 {
        let id_val = self.db.snapshot();
        // Set block number on the snapshot
        if let Some(snap) = self.db.snapshots.write().get_mut(&id_val) {
            snap.block_number = self.block_number();
        }
        id_val
    }

    pub fn revert(&self, id: U256) -> bool {
        let block_number = self.db.snapshots.read().get(&id).map(|s| s.block_number);
        if let Some(bn) = block_number {
            if self.db.revert(id) {
                *self.head_block.write() = bn;
                return true;
            }
        }
        false
    }
}
