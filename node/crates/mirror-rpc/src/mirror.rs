//! mirror_* and anvil_*/hardhat_* cheatcode RPC methods

use alloy::primitives::{Address, Bytes, U256};
use mirror_core::ChainManager;
use mirror_db::DbRef;
use revm::bytecode::Bytecode;
use std::sync::Arc;

/// Handle mirror_*/anvil_*/hardhat_* methods
pub async fn handle_mirror_method(
    method: &str,
    params: serde_json::Value,
    chain: &Arc<ChainManager>,
) -> Result<serde_json::Value, String> {
    // Normalize method name: anvil_* and hardhat_* map to mirror_*
    let normalized = method
        .replace("anvil_", "mirror_")
        .replace("hardhat_", "mirror_")
        .replace("evm_", "mirror_");

    match normalized.as_str() {
        "mirror_setBalance" => {
            let params = params.as_array().ok_or("Invalid params")?;
            let addr: Address = params.get(0).and_then(|v| v.as_str())
                .ok_or("Missing address")?
                .parse().map_err(|e| format!("Invalid address: {}", e))?;
            let balance_hex = params.get(1).and_then(|v| v.as_str())
                .ok_or("Missing balance")?;
            let balance = U256::from_str_radix(balance_hex.trim_start_matches("0x"), 16)
                .map_err(|e| format!("Invalid balance: {}", e))?;

            let mut existing = {
                let mut db_ref = DbRef(&*chain.db);
                revm::database::Database::basic(&mut db_ref, addr)
                    .map_err(|e| format!("DB error: {}", e))?
                    .unwrap_or_default()
            };
            existing.balance = balance;
            chain.db.set_account(addr, existing);
            chain.db.mark_locally_modified(addr);

            Ok(serde_json::Value::Bool(true))
        }

        "mirror_setCode" => {
            let params = params.as_array().ok_or("Invalid params")?;
            let addr: Address = params.get(0).and_then(|v| v.as_str())
                .ok_or("Missing address")?
                .parse().map_err(|e| format!("Invalid address: {}", e))?;
            let code_hex = params.get(1).and_then(|v| v.as_str())
                .ok_or("Missing code")?;
            let code_bytes = hex::decode(code_hex.trim_start_matches("0x"))
                .map_err(|e| format!("Invalid code hex: {}", e))?;

            let code_hash = alloy::primitives::keccak256(&code_bytes);
            let bytecode = Bytecode::new_raw(Bytes::from(code_bytes));

            let mut existing = {
                let mut db_ref = DbRef(&*chain.db);
                revm::database::Database::basic(&mut db_ref, addr)
                    .map_err(|e| format!("DB error: {}", e))?
                    .unwrap_or_default()
            };
            existing.code_hash = code_hash;
            existing.code = Some(bytecode);
            chain.db.set_account(addr, existing);
            chain.db.mark_locally_modified(addr);

            Ok(serde_json::Value::Bool(true))
        }

        "mirror_setStorageAt" => {
            let params = params.as_array().ok_or("Invalid params")?;
            let addr: Address = params.get(0).and_then(|v| v.as_str())
                .ok_or("Missing address")?
                .parse().map_err(|e| format!("Invalid address: {}", e))?;
            let slot_hex = params.get(1).and_then(|v| v.as_str())
                .ok_or("Missing slot")?;
            let value_hex = params.get(2).and_then(|v| v.as_str())
                .ok_or("Missing value")?;

            let slot = U256::from_str_radix(slot_hex.trim_start_matches("0x"), 16)
                .map_err(|e| format!("Invalid slot: {}", e))?;
            let value = U256::from_str_radix(value_hex.trim_start_matches("0x"), 16)
                .map_err(|e| format!("Invalid value: {}", e))?;

            chain.db.set_storage(addr, slot, value);
            chain.db.mark_locally_modified(addr);

            Ok(serde_json::Value::Bool(true))
        }

        "mirror_setNonce" => {
            let params = params.as_array().ok_or("Invalid params")?;
            let addr: Address = params.get(0).and_then(|v| v.as_str())
                .ok_or("Missing address")?
                .parse().map_err(|e| format!("Invalid address: {}", e))?;
            let nonce_hex = params.get(1).and_then(|v| v.as_str())
                .ok_or("Missing nonce")?;
            let nonce = u64::from_str_radix(nonce_hex.trim_start_matches("0x"), 16)
                .map_err(|e| format!("Invalid nonce: {}", e))?;

            let mut existing = {
                let mut db_ref = DbRef(&*chain.db);
                revm::database::Database::basic(&mut db_ref, addr)
                    .map_err(|e| format!("DB error: {}", e))?
                    .unwrap_or_default()
            };
            existing.nonce = nonce;
            chain.db.set_account(addr, existing);
            chain.db.mark_locally_modified(addr);

            Ok(serde_json::Value::Bool(true))
        }

        "mirror_impersonateAccount" => {
            let params = params.as_array().ok_or("Invalid params")?;
            let addr: Address = params.get(0).and_then(|v| v.as_str())
                .ok_or("Missing address")?
                .parse().map_err(|e| format!("Invalid address: {}", e))?;

            chain.db.impersonated.insert(addr, true);
            chain.db.mark_locally_modified(addr);

            Ok(serde_json::Value::Bool(true))
        }

        "mirror_stopImpersonating" | "mirror_stopImpersonatingAccount" => {
            let params = params.as_array().ok_or("Invalid params")?;
            let addr: Address = params.get(0).and_then(|v| v.as_str())
                .ok_or("Missing address")?
                .parse().map_err(|e| format!("Invalid address: {}", e))?;

            chain.db.impersonated.remove(&addr);

            Ok(serde_json::Value::Bool(true))
        }

        "mirror_mine" | "mirror_mine_block" => {
            let blocks = params.as_array()
                .and_then(|p| p.get(0))
                .and_then(|v| v.as_str())
                .and_then(|s| u64::from_str_radix(s.trim_start_matches("0x"), 16).ok())
                .unwrap_or(1);

            for _ in 0..blocks {
                chain.mine_block().map_err(|e| format!("Mine failed: {}", e))?;
            }

            Ok(serde_json::Value::String(format!("0x{:x}", chain.block_number())))
        }

        "mirror_snapshot" | "mirror_snapshot_create" => {
            let id = chain.snapshot();
            Ok(serde_json::Value::String(format!("0x{:x}", id)))
        }

        "mirror_revert" => {
            let params = params.as_array().ok_or("Invalid params")?;
            let id_hex = params.get(0).and_then(|v| v.as_str())
                .ok_or("Missing snapshot id")?;
            let id = U256::from_str_radix(id_hex.trim_start_matches("0x"), 16)
                .map_err(|e| format!("Invalid id: {}", e))?;

            let success = chain.revert(id);
            Ok(serde_json::Value::Bool(success))
        }

        "mirror_setIntervalMining" | "mirror_setAutomine" => {
            let params = params.as_array().ok_or("Invalid params")?;

            if normalized.contains("Automine") {
                let enabled = params.get(0).and_then(|v| v.as_bool()).unwrap_or(true);
                if enabled {
                    chain.set_mining_mode(mirror_core::chain::MiningMode::Instant);
                } else {
                    let block_time = *chain.block_time_ms.read();
                    chain.set_mining_mode(mirror_core::chain::MiningMode::Interval(block_time));
                }
            } else {
                let interval_ms = params.get(0).and_then(|v| v.as_u64()).unwrap_or(0);
                if interval_ms == 0 {
                    chain.set_mining_mode(mirror_core::chain::MiningMode::Instant);
                } else {
                    chain.set_mining_mode(mirror_core::chain::MiningMode::Interval(interval_ms));
                    *chain.block_time_ms.write() = interval_ms;
                }
            }

            Ok(serde_json::Value::Bool(true))
        }

        "mirror_setNextBlockTimestamp" => {
            let params = params.as_array().ok_or("Invalid params")?;
            let ts_hex = params.get(0).and_then(|v| v.as_str())
                .ok_or("Missing timestamp")?;
            let ts = u64::from_str_radix(ts_hex.trim_start_matches("0x"), 16)
                .map_err(|e| format!("Invalid timestamp: {}", e))?;

            chain.set_next_block_timestamp(ts);
            Ok(serde_json::Value::Bool(true))
        }

        "mirror_increaseTime" => {
            let params = params.as_array().ok_or("Invalid params")?;
            let seconds = params.get(0).and_then(|v| v.as_str())
                .and_then(|s| i64::from_str_radix(s.trim_start_matches("0x"), 16).ok())
                .or_else(|| params.get(0).and_then(|v| v.as_i64()))
                .ok_or("Missing seconds")?;

            let new_time = chain.increase_time(seconds);
            Ok(serde_json::Value::String(format!("0x{:x}", new_time)))
        }

        "mirror_status" => {
            let local_head = chain.block_number();
            let mode = format!("{:?}", *chain.mining_mode.read());
            let base_fee = chain.current_base_fee();
            let upstream_head = chain.upstream_head.load(std::sync::atomic::Ordering::Relaxed);
            let cache = chain.db.cache_stats();

            Ok(serde_json::json!({
                "mode": "proxy-view",
                "localHead": local_head,
                "upstreamHead": upstream_head,
                "unifiedHead": std::cmp::max(local_head, upstream_head),
                "chainId": chain.chain_id,
                "miningMode": mode,
                "baseFee": format!("0x{:x}", base_fee),
                "accountCacheUsage": format!("{}/{}", cache.account_cache_len, cache.account_cache_cap),
                "storageCacheUsage": format!("{}/{}", cache.storage_cache_len, cache.storage_cache_cap),
                "codeCacheEntries": cache.code_cache_len,
                "locallyModifiedCount": cache.locally_modified_count,
            }))
        }

        "mirror_localBlocks" => {
            let params = params.as_array().ok_or("Invalid params")?;
            let from = params.get(0)
                .and_then(|v| v.as_u64())
                .ok_or("Missing fromBlock")?;
            let to = params.get(1)
                .and_then(|v| v.as_u64())
                .ok_or("Missing toBlock")?;
            let blocks = chain.db.get_local_blocks_in_range(from, to);
            let numbers: Vec<u64> = blocks.iter().map(|b| b.number).collect();
            Ok(serde_json::json!(numbers))
        }

        "mirror_resetFork" => {
            // For MVP, just acknowledge - full implementation would re-fork
            Ok(serde_json::Value::Bool(true))
        }

        _ => Err(format!("Unknown mirror method: {}", method)),
    }
}
