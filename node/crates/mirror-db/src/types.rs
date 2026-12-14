use alloy::primitives::{Address, B256, U256};
use revm::state::AccountInfo;
use serde::{Deserialize, Serialize};
use std::collections::HashMap;

/// Stored account data
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct StoredAccount {
    pub balance: U256,
    pub nonce: u64,
    pub code_hash: B256,
    pub code: Option<Vec<u8>>,
}

impl From<AccountInfo> for StoredAccount {
    fn from(info: AccountInfo) -> Self {
        Self {
            balance: info.balance,
            nonce: info.nonce,
            code_hash: info.code_hash,
            code: info.code.map(|c| c.original_bytes().to_vec()),
        }
    }
}

impl StoredAccount {
    pub fn to_account_info(&self) -> Option<AccountInfo> {
        use alloy::primitives::Bytes;
        use revm::bytecode::Bytecode;

        let code = self.code.as_ref().map(|c| Bytecode::new_raw(Bytes::from(c.clone())));
        Some(AccountInfo {
            balance: self.balance,
            nonce: self.nonce,
            code_hash: self.code_hash,
            code,
            account_id: None,
        })
    }
}

/// Block stored in our chain
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct StoredBlock {
    pub number: u64,
    pub hash: B256,
    pub parent_hash: B256,
    pub timestamp: u64,
    pub gas_limit: u64,
    pub gas_used: u64,
    pub base_fee: u64,
    pub miner: Address,
    pub transactions: Vec<B256>,
    pub state_root: B256,
    pub receipts_root: B256,
    pub logs_bloom: Vec<u8>,
    pub extra_data: Vec<u8>,
    pub difficulty: U256,
    pub size: u64,
    pub nonce: u64,
    pub mix_hash: B256,
    pub is_local: bool,
}

/// Transaction stored in our chain
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct StoredTransaction {
    pub hash: B256,
    pub block_number: u64,
    pub block_hash: B256,
    pub transaction_index: u64,
    pub from: Address,
    pub to: Option<Address>,
    pub value: U256,
    pub gas_limit: u64,
    pub gas_price: u128,
    pub max_fee_per_gas: Option<u128>,
    pub max_priority_fee_per_gas: Option<u128>,
    pub nonce: u64,
    pub input: Vec<u8>,
    pub tx_type: u8,
    pub chain_id: Option<u64>,
    pub v: u64,
    pub r: U256,
    pub s: U256,
    /// Replay status for canonical lane: None = local tx, "replayed" = ok, "diverged" = failed
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub replay_status: Option<String>,
}

/// Receipt stored in our chain
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct StoredReceipt {
    pub tx_hash: B256,
    pub block_number: u64,
    pub block_hash: B256,
    pub transaction_index: u64,
    pub from: Address,
    pub to: Option<Address>,
    pub contract_address: Option<Address>,
    pub gas_used: u64,
    pub cumulative_gas_used: u64,
    pub effective_gas_price: u128,
    pub status: bool,
    pub logs: Vec<StoredLog>,
    pub logs_bloom: Vec<u8>,
    pub tx_type: u8,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct StoredLog {
    pub address: Address,
    pub topics: Vec<B256>,
    pub data: Vec<u8>,
    pub log_index: u64,
    pub tx_index: u64,
}

/// Snapshot of the entire state at a point in time
#[derive(Debug, Clone)]
pub struct Snapshot {
    pub id: U256,
    pub block_number: u64,
    pub accounts: HashMap<Address, AccountInfo>,
    pub storage: HashMap<(Address, U256), U256>,
}
