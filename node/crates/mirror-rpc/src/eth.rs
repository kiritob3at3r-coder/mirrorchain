//! eth_* RPC namespace implementation — proxy-view architecture.
//!
//! Routing rules:
//! - State queries (getBalance, getCode, etc.) for locally-modified addresses → local DB
//! - State queries for non-local addresses → proxy to upstream
//! - eth_sendRawTransaction → local executor only, NEVER upstream
//! - Block/tx/receipt queries → local DB first, then upstream proxy
//! - eth_blockNumber → unified head: max(upstream, local)
//! - eth_getLogs → merged: local receipt logs + upstream proxy, deduped, sorted
//! - Everything else → upstream proxy

use alloy::primitives::{Address, B256, Bytes, U256};
use mirror_core::ChainManager;
use mirror_db::DbRef;
use revm::context::{BlockEnv, TxEnv};
use std::sync::Arc;
use tracing::{debug, warn};

use crate::types::*;
use crate::upstream;

/// Handle eth_* RPC methods
pub async fn handle_eth_method(
    method: &str,
    params: serde_json::Value,
    chain: &Arc<ChainManager>,
    upstream_rpc: &str,
    fork_block: u64,
) -> Result<serde_json::Value, String> {
    match method {
        "eth_chainId" => {
            Ok(serde_json::Value::String(format!("0x{:x}", chain.chain_id)))
        }

        // Return unified head: max(upstream, local) — single chain-tip truth
        "eth_blockNumber" => {
            let head = chain.unified_head();
            if head > 0 {
                Ok(serde_json::Value::String(format!("0x{:x}", head)))
            } else {
                // Fallback to proxy if we haven't polled yet
                upstream::proxy_to_upstream(upstream_rpc, "eth_blockNumber", serde_json::json!([]))
                    .await
                    .map_err(|e| e.to_string())
            }
        }

        "eth_gasPrice" => {
            // Return max(upstream_price, local_base_fee) so that tools like
            // forge/cast always get a gas price compatible with the local chain.
            let local_base_fee = chain.current_base_fee() as u128;
            let upstream_price = upstream::proxy_to_upstream(upstream_rpc, "eth_gasPrice", serde_json::json!([]))
                .await
                .ok()
                .and_then(|v| v.as_str().and_then(|s| u128::from_str_radix(s.trim_start_matches("0x"), 16).ok()))
                .unwrap_or(0);
            let price = std::cmp::max(upstream_price, local_base_fee);
            Ok(serde_json::Value::String(format!("0x{:x}", price)))
        }

        "eth_maxPriorityFeePerGas" => {
            upstream::proxy_to_upstream(upstream_rpc, "eth_maxPriorityFeePerGas", serde_json::json!([]))
                .await
                .unwrap_or_else(|_| serde_json::Value::String("0x3b9aca00".to_string()));
            Ok(serde_json::Value::String("0x3b9aca00".to_string()))
        }

        // State queries: check if locally modified → local DB, otherwise → upstream
        "eth_getBalance" => {
            let params = params.as_array().ok_or("Invalid params")?;
            let addr_hex = params.get(0).and_then(|v| v.as_str()).ok_or("Missing address")?;
            let address: Address = addr_hex.parse().map_err(|e| format!("Invalid address: {}", e))?;

            if chain.db.is_locally_modified(&address) {
                let info = chain.db.resolve_account(address)
                    .map_err(|e| format!("DB error: {}", e))?;
                let balance = info.map(|i| i.balance).unwrap_or(U256::ZERO);
                return Ok(serde_json::Value::String(format!("0x{:x}", balance)));
            }

            // Otherwise proxy to upstream
            upstream::proxy_to_upstream(upstream_rpc, "eth_getBalance", params.clone().into())
                .await
                .map_err(|e| e.to_string())
        }

        "eth_getTransactionCount" => {
            let params = params.as_array().ok_or("Invalid params")?;
            let addr_hex = params.get(0).and_then(|v| v.as_str()).ok_or("Missing address")?;
            let address: Address = addr_hex.parse().map_err(|e| format!("Invalid address: {}", e))?;

            if chain.db.is_locally_modified(&address) {
                let info = chain.db.resolve_account(address)
                    .map_err(|e| format!("DB error: {}", e))?;
                let nonce = info.map(|i| i.nonce).unwrap_or(0);
                return Ok(serde_json::Value::String(format!("0x{:x}", nonce)));
            }

            upstream::proxy_to_upstream(upstream_rpc, "eth_getTransactionCount", params.clone().into())
                .await
                .map_err(|e| e.to_string())
        }

        "eth_getCode" => {
            let params = params.as_array().ok_or("Invalid params")?;
            let addr_hex = params.get(0).and_then(|v| v.as_str()).ok_or("Missing address")?;
            let address: Address = addr_hex.parse().map_err(|e| format!("Invalid address: {}", e))?;

            if chain.db.is_locally_modified(&address) {
                let mut db_ref = DbRef(&*chain.db);
                let info = revm::database::Database::basic(&mut db_ref, address)
                    .map_err(|e| format!("DB error: {}", e))?;

                if let Some(info) = info {
                    if let Some(code) = &info.code {
                        let bytes = code.original_bytes();
                        return Ok(serde_json::Value::String(format!("0x{}", hex::encode(bytes))));
                    }
                    let code = revm::database::Database::code_by_hash(&mut db_ref, info.code_hash)
                        .map_err(|e| format!("DB error: {}", e))?;
                    let bytes = code.original_bytes();
                    return Ok(serde_json::Value::String(format!("0x{}", hex::encode(bytes))));
                }
                return Ok(serde_json::Value::String("0x".to_string()));
            }

            upstream::proxy_to_upstream(upstream_rpc, "eth_getCode", params.clone().into())
                .await
                .map_err(|e| e.to_string())
        }

        "eth_getStorageAt" => {
            let params = params.as_array().ok_or("Invalid params")?;
            let addr_hex = params.get(0).and_then(|v| v.as_str()).ok_or("Missing address")?;
            let address: Address = addr_hex.parse().map_err(|e| format!("Invalid address: {}", e))?;

            if chain.db.is_locally_modified(&address) {
                let slot_hex = params.get(1).and_then(|v| v.as_str()).ok_or("Missing slot")?;
                let index = U256::from_str_radix(slot_hex.trim_start_matches("0x"), 16)
                    .map_err(|e| format!("Invalid slot: {}", e))?;

                let mut db_ref = DbRef(&*chain.db);
                let value = revm::database::Database::storage(&mut db_ref, address, index)
                    .map_err(|e| format!("DB error: {}", e))?;
                return Ok(serde_json::Value::String(format!("0x{:064x}", value)));
            }

            upstream::proxy_to_upstream(upstream_rpc, "eth_getStorageAt", params.clone().into())
                .await
                .map_err(|e| e.to_string())
        }

        // Local-only: never forward to upstream
        "eth_sendRawTransaction" => {
            let params = params.as_array().ok_or("Invalid params")?;
            let raw_hex = params.get(0).and_then(|v| v.as_str()).ok_or("Missing raw tx")?;
            let raw_bytes = hex::decode(raw_hex.trim_start_matches("0x"))
                .map_err(|e| format!("Invalid hex: {}", e))?;

            let hash = chain.submit_raw_tx(Bytes::from(raw_bytes))
                .map_err(|e| format!("Submit failed: {}", e))?;

            Ok(serde_json::Value::String(format!("0x{}", hex::encode(hash))))
        }

        // eth_call and eth_estimateGas: use our DB (handles both local and upstream state via fetcher)
        "eth_call" => {
            let params = params.as_array().ok_or("Invalid params")?;
            let call_obj = params.get(0).ok_or("Missing call object")?;

            let mut tx_env = parse_call_request(call_obj)?;
            tx_env.chain_id = Some(chain.chain_id);
            let block_env = chain.next_block_env();

            let mut db_ref = DbRef(&*chain.db);
            let result = mirror_core::TxExecutor::execute_call(&mut db_ref, &tx_env, &block_env, chain.chain_id)
                .map_err(|e| format!("Call failed: {}", e))?;

            Ok(serde_json::Value::String(format!("0x{}", hex::encode(&result))))
        }

        "eth_estimateGas" => {
            let params = params.as_array().ok_or("Invalid params")?;
            let call_obj = params.get(0).ok_or("Missing call object")?;

            let mut tx_env = parse_call_request(call_obj)?;
            tx_env.chain_id = Some(chain.chain_id);
            let block_env = chain.next_block_env();

            let mut db_ref = DbRef(&*chain.db);
            let gas = mirror_core::TxExecutor::estimate_gas(&mut db_ref, &tx_env, &block_env, chain.chain_id)
                .map_err(|e| format!("Estimate failed: {}", e))?;

            Ok(serde_json::Value::String(format!("0x{:x}", gas)))
        }

        // Block queries: local DB first, then upstream
        "eth_getBlockByNumber" => {
            let params = params.as_array().ok_or("Invalid params")?;
            let block_tag = params.get(0).and_then(|v| v.as_str()).ok_or("Missing block tag")?;
            let full_txs = params.get(1).and_then(|v| v.as_bool()).unwrap_or(false);

            let block_num = upstream::parse_block_number(block_tag, chain.unified_head());

            if let Some(num) = block_num {
                if let Some(block) = chain.db.get_block(num) {
                    if block.is_local {
                        return Ok(block_to_rpc(&block, full_txs));
                    }
                }
            }

            // Proxy to upstream
            upstream::proxy_to_upstream(upstream_rpc, "eth_getBlockByNumber", params.clone().into())
                .await
                .map_err(|e| e.to_string())
        }

        "eth_getBlockByHash" => {
            let params = params.as_array().ok_or("Invalid params")?;
            let hash_hex = params.get(0).and_then(|v| v.as_str()).ok_or("Missing hash")?;
            let full_txs = params.get(1).and_then(|v| v.as_bool()).unwrap_or(false);

            let hash_bytes = hex::decode(hash_hex.trim_start_matches("0x"))
                .map_err(|e| format!("Invalid hash: {}", e))?;
            let hash = B256::from_slice(&hash_bytes);

            if let Some(block) = chain.db.get_block_by_hash(hash) {
                if block.is_local {
                    return Ok(block_to_rpc(&block, full_txs));
                }
            }

            // Proxy to upstream
            upstream::proxy_to_upstream(upstream_rpc, "eth_getBlockByHash", params.clone().into())
                .await
                .map_err(|e| e.to_string())
        }

        // Transaction/receipt queries: local DB first (for local txs), then upstream
        "eth_getTransactionByHash" => {
            let params = params.as_array().ok_or("Invalid params")?;
            let hash_hex = params.get(0).and_then(|v| v.as_str()).ok_or("Missing hash")?;

            let hash_bytes = hex::decode(hash_hex.trim_start_matches("0x"))
                .map_err(|e| format!("Invalid hash: {}", e))?;
            let hash = B256::from_slice(&hash_bytes);

            if let Some(tx) = chain.db.get_transaction(hash) {
                return Ok(tx_to_rpc(&tx));
            }

            // Proxy to upstream
            upstream::proxy_to_upstream(upstream_rpc, "eth_getTransactionByHash", params.clone().into())
                .await
                .map_err(|e| e.to_string())
        }

        "eth_getTransactionReceipt" => {
            let params = params.as_array().ok_or("Invalid params")?;
            let hash_hex = params.get(0).and_then(|v| v.as_str()).ok_or("Missing hash")?;

            let hash_bytes = hex::decode(hash_hex.trim_start_matches("0x"))
                .map_err(|e| format!("Invalid hash: {}", e))?;
            let hash = B256::from_slice(&hash_bytes);

            if let Some(receipt) = chain.db.get_receipt(hash) {
                return Ok(receipt_to_rpc(&receipt));
            }

            // Proxy to upstream
            upstream::proxy_to_upstream(upstream_rpc, "eth_getTransactionReceipt", params.clone().into())
                .await
                .map_err(|e| e.to_string())
        }

        // Logs: merge local receipt logs with upstream proxy
        "eth_getLogs" => {
            let filter = params.as_array().and_then(|a| a.first()).cloned()
                .unwrap_or(serde_json::json!({}));

            let head = chain.unified_head();
            let from_block = filter.get("fromBlock").and_then(|v| v.as_str())
                .and_then(|s| upstream::parse_block_number(s, head))
                .unwrap_or(head);
            let to_block = filter.get("toBlock").and_then(|v| v.as_str())
                .and_then(|s| upstream::parse_block_number(s, head))
                .unwrap_or(head);

            // Collect local logs from local blocks in range
            let local_blocks = chain.db.get_local_blocks_in_range(from_block, to_block);
            let local_block_numbers: std::collections::HashSet<u64> =
                local_blocks.iter().map(|b| b.number).collect();

            let mut all_logs: Vec<serde_json::Value> = Vec::new();

            for block in &local_blocks {
                for tx_hash in &block.transactions {
                    if let Some(receipt) = chain.db.get_receipt(*tx_hash) {
                        for log in &receipt.logs {
                            let log_json = serde_json::json!({
                                "address": format!("0x{}", hex::encode(log.address)),
                                "topics": log.topics.iter()
                                    .map(|t| format!("0x{}", hex::encode(t)))
                                    .collect::<Vec<_>>(),
                                "data": format!("0x{}", hex::encode(&log.data)),
                                "blockNumber": format!("0x{:x}", receipt.block_number),
                                "blockHash": format!("0x{}", hex::encode(receipt.block_hash)),
                                "transactionHash": format!("0x{}", hex::encode(receipt.tx_hash)),
                                "transactionIndex": format!("0x{:x}", receipt.transaction_index),
                                "logIndex": format!("0x{:x}", log.log_index),
                                "removed": false,
                            });
                            if matches_log_filter(&log_json, &filter) {
                                all_logs.push(log_json);
                            }
                        }
                    }
                }
            }

            // Get upstream logs and merge (exclude blocks that have local data)
            if let Ok(upstream_logs) = upstream::proxy_to_upstream(
                upstream_rpc, "eth_getLogs", params.clone()
            ).await {
                if let serde_json::Value::Array(arr) = upstream_logs {
                    for log in arr {
                        let bn = log.get("blockNumber").and_then(|v| v.as_str())
                            .and_then(|s| u64::from_str_radix(
                                s.trim_start_matches("0x"), 16
                            ).ok());
                        if bn.map_or(true, |n| !local_block_numbers.contains(&n)) {
                            all_logs.push(log);
                        }
                    }
                }
            }

            // Sort by (blockNumber, logIndex)
            all_logs.sort_by(|a, b| {
                let a_bn = a.get("blockNumber").and_then(|v| v.as_str())
                    .and_then(|s| u64::from_str_radix(s.trim_start_matches("0x"), 16).ok())
                    .unwrap_or(0);
                let b_bn = b.get("blockNumber").and_then(|v| v.as_str())
                    .and_then(|s| u64::from_str_radix(s.trim_start_matches("0x"), 16).ok())
                    .unwrap_or(0);
                let a_li = a.get("logIndex").and_then(|v| v.as_str())
                    .and_then(|s| u64::from_str_radix(s.trim_start_matches("0x"), 16).ok())
                    .unwrap_or(0);
                let b_li = b.get("logIndex").and_then(|v| v.as_str())
                    .and_then(|s| u64::from_str_radix(s.trim_start_matches("0x"), 16).ok())
                    .unwrap_or(0);
                (a_bn, a_li).cmp(&(b_bn, b_li))
            });

            Ok(serde_json::Value::Array(all_logs))
        }

        // Fee history: proxy to upstream
        "eth_feeHistory" => {
            upstream::proxy_to_upstream(upstream_rpc, "eth_feeHistory", params.clone())
                .await
                .map_err(|e| e.to_string())
        }

        "eth_accounts" => {
            let accounts = chain.dev_accounts.read();
            let addrs: Vec<String> = accounts.iter()
                .map(|a| format!("0x{}", hex::encode(a)))
                .collect();
            Ok(serde_json::Value::Array(
                addrs.into_iter().map(serde_json::Value::String).collect()
            ))
        }

        // Block transaction counts: proxy to upstream
        "eth_getBlockTransactionCountByNumber" |
        "eth_getBlockTransactionCountByHash" |
        "eth_getUncleCountByBlockHash" |
        "eth_getUncleCountByBlockNumber" |
        "eth_getUncleByBlockHashAndIndex" |
        "eth_getUncleByBlockNumberAndIndex" |
        "eth_getTransactionByBlockHashAndIndex" |
        "eth_getTransactionByBlockNumberAndIndex" => {
            upstream::proxy_to_upstream(upstream_rpc, method, params.clone())
                .await
                .map_err(|e| e.to_string())
        }

        "eth_syncing" => Ok(serde_json::Value::Bool(false)),

        "eth_coinbase" => {
            Ok(serde_json::Value::String(format!("0x{}", hex::encode(Address::ZERO))))
        }

        "eth_mining" => Ok(serde_json::Value::Bool(true)),

        "eth_hashrate" => {
            Ok(serde_json::Value::String("0x0".to_string()))
        }

        "eth_subscribe" | "eth_unsubscribe" => {
            Err("Subscriptions not supported over HTTP".to_string())
        }

        "eth_newFilter" | "eth_newBlockFilter" | "eth_newPendingTransactionFilter" |
        "eth_getFilterChanges" | "eth_getFilterLogs" | "eth_uninstallFilter" => {
            Ok(serde_json::Value::String("0x1".to_string()))
        }

        _ => Err(format!("Unknown method: {}", method)),
    }
}

/// Parse a call request JSON into TxEnv
fn parse_call_request(obj: &serde_json::Value) -> Result<TxEnv, String> {
    let mut tx = TxEnv::default();

    if let Some(from) = obj.get("from").and_then(|v| v.as_str()) {
        tx.caller = from.parse().map_err(|e| format!("Invalid from: {}", e))?;
    }

    if let Some(to) = obj.get("to").and_then(|v| v.as_str()) {
        if to.is_empty() || to == "0x" {
            tx.kind = alloy::primitives::TxKind::Create;
        } else {
            let addr: Address = to.parse().map_err(|e| format!("Invalid to: {}", e))?;
            tx.kind = alloy::primitives::TxKind::Call(addr);
        }
    } else if obj.get("to").map_or(true, |v| v.is_null()) {
        // No `to` field or null → contract creation
        tx.kind = alloy::primitives::TxKind::Create;
    }

    if let Some(gas) = obj.get("gas").and_then(|v| v.as_str()) {
        tx.gas_limit = u64::from_str_radix(gas.trim_start_matches("0x"), 16)
            .unwrap_or(30_000_000);
    } else {
        tx.gas_limit = 30_000_000;
    }

    if let Some(gas_price) = obj.get("gasPrice").and_then(|v| v.as_str()) {
        tx.gas_price = u128::from_str_radix(gas_price.trim_start_matches("0x"), 16)
            .unwrap_or(0);
    }

    if let Some(value) = obj.get("value").and_then(|v| v.as_str()) {
        tx.value = U256::from_str_radix(value.trim_start_matches("0x"), 16)
            .unwrap_or(U256::ZERO);
    }

    if let Some(data) = obj.get("data").and_then(|v| v.as_str())
        .or_else(|| obj.get("input").and_then(|v| v.as_str()))
    {
        let bytes = hex::decode(data.trim_start_matches("0x"))
            .map_err(|e| format!("Invalid data: {}", e))?;
        tx.data = Bytes::from(bytes);
    }

    if let Some(nonce) = obj.get("nonce").and_then(|v| v.as_str()) {
        tx.nonce = u64::from_str_radix(nonce.trim_start_matches("0x"), 16)
            .unwrap_or(0);
    }

    Ok(tx)
}

/// Check if a log matches an eth_getLogs filter (address + topics).
fn matches_log_filter(log: &serde_json::Value, filter: &serde_json::Value) -> bool {
    // Address filter
    if let Some(addr_filter) = filter.get("address") {
        let log_addr = log.get("address").and_then(|a| a.as_str()).unwrap_or("");
        let log_lower = log_addr.to_lowercase();
        let matches = match addr_filter {
            serde_json::Value::String(s) => log_lower == s.to_lowercase(),
            serde_json::Value::Array(addrs) => addrs.iter().any(|a| {
                a.as_str().map(|s| s.to_lowercase()) == Some(log_lower.clone())
            }),
            _ => true,
        };
        if !matches { return false; }
    }
    // Topics filter
    if let Some(serde_json::Value::Array(topic_filters)) = filter.get("topics") {
        let log_topics = match log.get("topics").and_then(|t| t.as_array()) {
            Some(t) => t,
            None => return topic_filters.is_empty(),
        };
        for (i, tf) in topic_filters.iter().enumerate() {
            match tf {
                serde_json::Value::Null => continue,
                serde_json::Value::String(expected) => {
                    let lt = log_topics.get(i).and_then(|t| t.as_str()).unwrap_or("");
                    if lt.to_lowercase() != expected.to_lowercase() { return false; }
                }
                serde_json::Value::Array(options) => {
                    let lt = log_topics.get(i).and_then(|t| t.as_str()).unwrap_or("");
                    let ll = lt.to_lowercase();
                    if !options.iter().any(|o| o.as_str().map(|s| s.to_lowercase()) == Some(ll.clone())) {
                        return false;
                    }
                }
                _ => continue,
            }
        }
    }
    true
}
