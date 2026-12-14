//! RPC type conversions

use alloy::primitives::{Address, B256, Bytes, U256};
use mirror_db::{StoredBlock, StoredLog, StoredReceipt, StoredTransaction};
use serde::{Deserialize, Serialize};
use serde_json::Value;

/// Convert a StoredBlock to RPC block response
pub fn block_to_rpc(block: &StoredBlock, full_txs: bool) -> Value {
    let txs: Value = if full_txs {
        // Would need to look up transactions - for now return hashes
        serde_json::to_value(
            block.transactions.iter().map(|h| format!("0x{}", hex::encode(h))).collect::<Vec<_>>()
        ).unwrap_or(Value::Array(vec![]))
    } else {
        serde_json::to_value(
            block.transactions.iter().map(|h| format!("0x{}", hex::encode(h))).collect::<Vec<_>>()
        ).unwrap_or(Value::Array(vec![]))
    };

    serde_json::json!({
        "number": format!("0x{:x}", block.number),
        "hash": format!("0x{}", hex::encode(block.hash)),
        "parentHash": format!("0x{}", hex::encode(block.parent_hash)),
        "nonce": format!("0x{:016x}", block.nonce),
        "sha3Uncles": "0x1dcc4de8dec75d7aab85b567b6ccd41ad312451b948a7413f0a142fd40d49347",
        "logsBloom": format!("0x{}", hex::encode(&block.logs_bloom)),
        "transactionsRoot": format!("0x{}", hex::encode(block.state_root)),
        "stateRoot": format!("0x{}", hex::encode(block.state_root)),
        "receiptsRoot": format!("0x{}", hex::encode(block.receipts_root)),
        "miner": format!("0x{}", hex::encode(block.miner)),
        "difficulty": format!("0x{:x}", block.difficulty),
        "totalDifficulty": "0x0",
        "extraData": format!("0x{}", hex::encode(&block.extra_data)),
        "size": format!("0x{:x}", block.size),
        "gasLimit": format!("0x{:x}", block.gas_limit),
        "gasUsed": format!("0x{:x}", block.gas_used),
        "timestamp": format!("0x{:x}", block.timestamp),
        "transactions": txs,
        "uncles": [],
        "baseFeePerGas": format!("0x{:x}", block.base_fee),
        "mixHash": format!("0x{}", hex::encode(block.mix_hash)),
        "isLocal": block.is_local,
    })
}

/// Convert a StoredTransaction to RPC response
pub fn tx_to_rpc(tx: &StoredTransaction) -> Value {
    let to = tx.to.map(|a| format!("0x{}", hex::encode(a)));

    serde_json::json!({
        "hash": format!("0x{}", hex::encode(tx.hash)),
        "nonce": format!("0x{:x}", tx.nonce),
        "blockHash": format!("0x{}", hex::encode(tx.block_hash)),
        "blockNumber": format!("0x{:x}", tx.block_number),
        "transactionIndex": format!("0x{:x}", tx.transaction_index),
        "from": format!("0x{}", hex::encode(tx.from)),
        "to": to,
        "value": format!("0x{:x}", tx.value),
        "gasPrice": format!("0x{:x}", tx.gas_price),
        "gas": format!("0x{:x}", tx.gas_limit),
        "input": format!("0x{}", hex::encode(&tx.input)),
        "v": format!("0x{:x}", tx.v),
        "r": format!("0x{:x}", tx.r),
        "s": format!("0x{:x}", tx.s),
        "type": format!("0x{:x}", tx.tx_type),
        "chainId": tx.chain_id.map(|id| format!("0x{:x}", id)),
        "maxFeePerGas": tx.max_fee_per_gas.map(|f| format!("0x{:x}", f)),
        "maxPriorityFeePerGas": tx.max_priority_fee_per_gas.map(|f| format!("0x{:x}", f)),
        "replayStatus": tx.replay_status,
    })
}

/// Convert a StoredReceipt to RPC response
pub fn receipt_to_rpc(receipt: &StoredReceipt) -> Value {
    let to = receipt.to.map(|a| format!("0x{}", hex::encode(a)));
    let contract = receipt.contract_address.map(|a| format!("0x{}", hex::encode(a)));

    let logs: Vec<Value> = receipt.logs.iter().map(|log| {
        serde_json::json!({
            "address": format!("0x{}", hex::encode(log.address)),
            "topics": log.topics.iter().map(|t| format!("0x{}", hex::encode(t))).collect::<Vec<_>>(),
            "data": format!("0x{}", hex::encode(&log.data)),
            "blockNumber": format!("0x{:x}", receipt.block_number),
            "blockHash": format!("0x{}", hex::encode(receipt.block_hash)),
            "transactionHash": format!("0x{}", hex::encode(receipt.tx_hash)),
            "transactionIndex": format!("0x{:x}", receipt.transaction_index),
            "logIndex": format!("0x{:x}", log.log_index),
            "removed": false,
        })
    }).collect();

    serde_json::json!({
        "transactionHash": format!("0x{}", hex::encode(receipt.tx_hash)),
        "transactionIndex": format!("0x{:x}", receipt.transaction_index),
        "blockHash": format!("0x{}", hex::encode(receipt.block_hash)),
        "blockNumber": format!("0x{:x}", receipt.block_number),
        "from": format!("0x{}", hex::encode(receipt.from)),
        "to": to,
        "cumulativeGasUsed": format!("0x{:x}", receipt.cumulative_gas_used),
        "gasUsed": format!("0x{:x}", receipt.gas_used),
        "contractAddress": contract,
        "logs": logs,
        "logsBloom": format!("0x{}", hex::encode(&receipt.logs_bloom)),
        "status": if receipt.status { "0x1" } else { "0x0" },
        "effectiveGasPrice": format!("0x{:x}", receipt.effective_gas_price),
        "type": format!("0x{:x}", receipt.tx_type),
    })
}
