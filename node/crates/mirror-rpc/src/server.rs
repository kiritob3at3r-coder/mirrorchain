//! JSON-RPC server using jsonrpsee (HTTP + WS)
//! Cheatcode methods (mirror_*/anvil_*/hardhat_*/evm_*) are default-deny:
//! rejected with -32601 unless X-Mirror-Admin header matches ADMIN_SECRET.

use jsonrpsee::server::{RpcModule, Server, ServerHandle};
use jsonrpsee::SubscriptionMessage;
use mirror_core::ChainManager;
use std::sync::Arc;
use tokio::sync::broadcast;
use tracing::{info, debug, warn};

use crate::eth;
use crate::mirror;

// ── Admin auth extension ──────────────────────────────────────────────────

/// Inserted into HTTP request extensions by the tower middleware.
#[derive(Clone, Debug)]
pub struct AdminHeader(pub String);

/// Tower layer that extracts the X-Mirror-Admin header into request extensions.
#[derive(Clone)]
struct ExtractAdminLayer;

impl<S> tower::Layer<S> for ExtractAdminLayer {
    type Service = ExtractAdminService<S>;
    fn layer(&self, inner: S) -> Self::Service {
        ExtractAdminService { inner }
    }
}

#[derive(Clone)]
struct ExtractAdminService<S> {
    inner: S,
}

impl<S, B> tower::Service<http::Request<B>> for ExtractAdminService<S>
where
    S: tower::Service<http::Request<B>>,
{
    type Response = S::Response;
    type Error = S::Error;
    type Future = S::Future;

    fn poll_ready(
        &mut self,
        cx: &mut std::task::Context<'_>,
    ) -> std::task::Poll<Result<(), Self::Error>> {
        self.inner.poll_ready(cx)
    }

    fn call(&mut self, mut req: http::Request<B>) -> Self::Future {
        let admin_val = req
            .headers()
            .get("X-Mirror-Admin")
            .and_then(|v| v.to_str().ok())
            .map(|s| s.to_string());

        if let Some(val) = admin_val {
            req.extensions_mut().insert(AdminHeader(val));
        }
        self.inner.call(req)
    }
}

// ── RPC server ────────────────────────────────────────────────────────────

/// Start the JSON-RPC server on given HTTP and WS ports
pub async fn start_rpc_server(
    chain: Arc<ChainManager>,
    upstream_rpc: String,
    _fork_block: u64,
    http_port: u16,
    ws_port: u16,
) -> eyre::Result<(ServerHandle, ServerHandle)> {
    let admin_secret = std::env::var("ADMIN_SECRET").ok().filter(|s| !s.is_empty());
    if admin_secret.is_some() {
        info!("Cheatcode auth: ADMIN_SECRET set — mirror_*/anvil_*/hardhat_* require X-Mirror-Admin header");
    } else {
        warn!("Cheatcode auth: ADMIN_SECRET not set — cheatcodes are OPEN (set ADMIN_SECRET to lock down)");
    }

    // Build RPC module
    let mut module = RpcModule::new(RpcState {
        chain: chain.clone(),
        upstream_rpc: upstream_rpc.clone(),
        admin_secret,
    });

    register_methods(&mut module)?;

    // Tower middleware to extract X-Mirror-Admin header
    let http_middleware = tower::ServiceBuilder::new().layer(ExtractAdminLayer);

    // Start HTTP server
    let http_addr = format!("0.0.0.0:{}", http_port);
    let http_server = Server::builder()
        .set_http_middleware(http_middleware.clone())
        .build(&http_addr)
        .await
        .map_err(|e| eyre::eyre!("Failed to start HTTP server: {}", e))?;

    info!("JSON-RPC HTTP server listening on {}", http_addr);
    let http_handle = http_server.start(module.clone());

    // Start WS server
    let ws_addr = format!("0.0.0.0:{}", ws_port);
    let ws_server = Server::builder()
        .set_http_middleware(http_middleware)
        .build(&ws_addr)
        .await
        .map_err(|e| eyre::eyre!("Failed to start WS server: {}", e))?;

    info!("JSON-RPC WS server listening on {}", ws_addr);
    let ws_handle = ws_server.start(module);

    Ok((http_handle, ws_handle))
}

#[derive(Clone)]
struct RpcState {
    chain: Arc<ChainManager>,
    upstream_rpc: String,
    admin_secret: Option<String>,
}

/// Check if the request is authorized for cheatcode access.
/// Returns true if:
///   - ADMIN_SECRET is not set (open mode), OR
///   - X-Mirror-Admin header matches ADMIN_SECRET
fn is_admin_authorized(state: &RpcState, extensions: &jsonrpsee::Extensions) -> bool {
    let secret = match &state.admin_secret {
        Some(s) => s,
        None => return true, // No secret configured = open mode
    };

    // Check X-Mirror-Admin header (injected by tower middleware)
    if let Some(header) = extensions.get::<AdminHeader>() {
        return header.0 == *secret;
    }

    false
}

fn register_methods(module: &mut RpcModule<RpcState>) -> eyre::Result<()> {
    // ---- eth namespace ----
    let eth_methods = vec![
        "eth_chainId", "eth_blockNumber", "eth_gasPrice", "eth_maxPriorityFeePerGas",
        "eth_getBalance", "eth_getTransactionCount", "eth_getCode", "eth_getStorageAt",
        "eth_sendRawTransaction", "eth_call", "eth_estimateGas",
        "eth_getBlockByNumber", "eth_getBlockByHash",
        "eth_getTransactionByHash", "eth_getTransactionReceipt",
        "eth_getLogs", "eth_feeHistory", "eth_accounts",
        "eth_getBlockTransactionCountByNumber", "eth_getBlockTransactionCountByHash",
        "eth_getUncleCountByBlockHash", "eth_getUncleCountByBlockNumber",
        "eth_getUncleByBlockHashAndIndex", "eth_getUncleByBlockNumberAndIndex",
        "eth_syncing", "eth_coinbase", "eth_mining", "eth_hashrate",
        "eth_getTransactionByBlockHashAndIndex", "eth_getTransactionByBlockNumberAndIndex",
        "eth_newFilter", "eth_newBlockFilter", "eth_newPendingTransactionFilter",
        "eth_getFilterChanges", "eth_getFilterLogs", "eth_uninstallFilter",
    ];

    for method_name in eth_methods {
        let name = method_name.to_string();
        module.register_async_method(method_name, move |params, ctx, _| {
            let name = name.clone();
            async move {
                let raw_params: serde_json::Value = params.parse()
                    .unwrap_or(serde_json::Value::Array(vec![]));

                debug!("RPC call: {} params: {}", name, raw_params);

                eth::handle_eth_method(
                    &name,
                    raw_params,
                    &ctx.chain,
                    &ctx.upstream_rpc,
                    ctx.chain.effective_fork_block(),
                )
                .await
                .map_err(|e| jsonrpsee::types::ErrorObject::owned(
                    -32000,
                    e,
                    None::<()>,
                ))
            }
        })?;
    }

    // ---- net namespace ----
    module.register_method("net_version", |_params, ctx, _| {
        Ok::<_, jsonrpsee::types::ErrorObject<'static>>(
            serde_json::Value::String(ctx.chain.chain_id.to_string())
        )
    })?;

    module.register_method("net_listening", |_params, _ctx, _| {
        Ok::<_, jsonrpsee::types::ErrorObject<'static>>(serde_json::Value::Bool(true))
    })?;

    module.register_method("net_peerCount", |_params, _ctx, _| {
        Ok::<_, jsonrpsee::types::ErrorObject<'static>>(
            serde_json::Value::String("0x0".to_string())
        )
    })?;

    // ---- web3 namespace ----
    module.register_method("web3_clientVersion", |_params, _ctx, _| {
        Ok::<_, jsonrpsee::types::ErrorObject<'static>>(
            serde_json::Value::String("MirrorChain/0.1.0".to_string())
        )
    })?;

    module.register_method("web3_sha3", |params, _ctx, _| {
        let raw: serde_json::Value = params.parse()
            .unwrap_or(serde_json::Value::Array(vec![]));
        let data_hex = raw.as_array()
            .and_then(|a| a.get(0))
            .and_then(|v| v.as_str())
            .unwrap_or("0x");
        let data = hex::decode(data_hex.trim_start_matches("0x")).unwrap_or_default();
        let hash = alloy::primitives::keccak256(&data);
        Ok::<_, jsonrpsee::types::ErrorObject<'static>>(
            serde_json::Value::String(format!("0x{}", hex::encode(hash)))
        )
    })?;

    // ---- txpool namespace ----
    module.register_method("txpool_status", |_params, ctx, _| {
        let pending = ctx.chain.mempool.read().len();
        Ok::<_, jsonrpsee::types::ErrorObject<'static>>(serde_json::json!({
            "pending": format!("0x{:x}", pending),
            "queued": "0x0",
        }))
    })?;

    module.register_method("txpool_content", |_params, _ctx, _| {
        Ok::<_, jsonrpsee::types::ErrorObject<'static>>(serde_json::json!({
            "pending": {},
            "queued": {},
        }))
    })?;

    module.register_method("txpool_inspect", |_params, _ctx, _| {
        Ok::<_, jsonrpsee::types::ErrorObject<'static>>(serde_json::json!({
            "pending": {},
            "queued": {},
        }))
    })?;

    // ---- mirror_* / anvil_* / hardhat_* / evm_* namespace ----
    // DEFAULT-DENY: requires X-Mirror-Admin header matching ADMIN_SECRET
    let mirror_methods = vec![
        "mirror_setBalance", "mirror_setCode", "mirror_setStorageAt", "mirror_setNonce",
        "mirror_impersonateAccount", "mirror_stopImpersonating", "mirror_stopImpersonatingAccount",
        "mirror_mine", "mirror_mine_block",
        "mirror_snapshot", "mirror_snapshot_create", "mirror_revert",
        "mirror_setIntervalMining", "mirror_setAutomine",
        "mirror_setNextBlockTimestamp", "mirror_increaseTime",
        "mirror_status", "mirror_localBlocks", "mirror_resetFork",
        // Anvil aliases
        "anvil_setBalance", "anvil_setCode", "anvil_setStorageAt", "anvil_setNonce",
        "anvil_impersonateAccount", "anvil_stopImpersonatingAccount",
        "anvil_mine", "anvil_snapshot", "anvil_revert",
        "anvil_setAutomine", "anvil_setIntervalMining",
        "anvil_setNextBlockTimestamp", "anvil_increaseTime",
        // Hardhat aliases
        "hardhat_setBalance", "hardhat_setCode", "hardhat_setStorageAt", "hardhat_setNonce",
        "hardhat_impersonateAccount", "hardhat_stopImpersonatingAccount",
        "hardhat_mine", "hardhat_snapshot", "hardhat_revert",
        "hardhat_setNextBlockTimestamp", "hardhat_increaseTime",
        // EVM aliases
        "evm_mine", "evm_snapshot", "evm_revert",
        "evm_setAutomine", "evm_setIntervalMining",
        "evm_setNextBlockTimestamp", "evm_increaseTime",
    ];

    for method_name in mirror_methods {
        let name = method_name.to_string();
        module.register_async_method(method_name, move |params, ctx, extensions| {
            let name = name.clone();
            async move {
                // ── Default-deny auth check ──
                if !is_admin_authorized(&ctx, &extensions) {
                    warn!("Cheatcode {} rejected: missing or invalid X-Mirror-Admin header", name);
                    return Err(jsonrpsee::types::ErrorObject::owned(
                        -32601,
                        "Method not found",
                        None::<()>,
                    ));
                }

                let raw_params: serde_json::Value = params.parse()
                    .unwrap_or(serde_json::Value::Array(vec![]));

                debug!("RPC call (admin): {} params: {}", name, raw_params);

                mirror::handle_mirror_method(
                    &name,
                    raw_params,
                    &ctx.chain,
                )
                .await
                .map_err(|e| jsonrpsee::types::ErrorObject::owned(
                    -32000,
                    e,
                    None::<()>,
                ))
            }
        })?;
    }

    // ---- debug namespace ----
    module.register_method("debug_traceTransaction", |params, ctx, _| {
        let raw_params: serde_json::Value = params.parse()
            .unwrap_or(serde_json::Value::Array(vec![]));

        let hash_hex = raw_params.as_array()
            .and_then(|a| a.get(0))
            .and_then(|v| v.as_str())
            .unwrap_or("");

        // Parse tracer option from second param
        let tracer = raw_params.as_array()
            .and_then(|a| a.get(1))
            .and_then(|v| v.get("tracer"))
            .and_then(|v| v.as_str())
            .unwrap_or("");

        // Parse tx hash
        let hash_bytes = hex::decode(hash_hex.strip_prefix("0x").unwrap_or(hash_hex))
            .unwrap_or_default();
        if hash_bytes.len() != 32 {
            return Err(jsonrpsee::types::ErrorObject::owned(
                -32602,
                "Invalid transaction hash",
                None::<()>,
            ));
        }
        let tx_hash = alloy::primitives::B256::from_slice(&hash_bytes);

        // Look up the stored transaction
        let stored_tx = match ctx.chain.db.get_transaction(tx_hash) {
            Some(tx) => tx,
            None => {
                return Err(jsonrpsee::types::ErrorObject::owned(
                    -32000,
                    "transaction not found",
                    None::<()>,
                ));
            }
        };

        // Check cached traces first, otherwise replay with inspector
        let traces_data = ctx.chain.db.get_traces(&tx_hash);
        let calls: Vec<mirror_core::InternalCall> = if let Some(data) = traces_data {
            serde_json::from_slice(&data).unwrap_or_default()
        } else {
            // Rebuild TxEnv from stored transaction for replay
            use revm::context::{BlockEnv, TxEnv};
            use alloy::primitives::TxKind;

            let kind = match stored_tx.to {
                Some(addr) => TxKind::Call(addr),
                None => TxKind::Create,
            };
            let tx_env = TxEnv {
                caller: stored_tx.from,
                gas_limit: stored_tx.gas_limit,
                gas_price: stored_tx.gas_price,
                kind,
                value: stored_tx.value,
                data: stored_tx.input.clone().into(),
                nonce: stored_tx.nonce,
                chain_id: stored_tx.chain_id,
                gas_priority_fee: stored_tx.max_priority_fee_per_gas,
                tx_type: stored_tx.tx_type,
                ..Default::default()
            };

            // Get block env
            let block_env = BlockEnv {
                number: alloy::primitives::U256::from(stored_tx.block_number),
                beneficiary: alloy::primitives::Address::ZERO,
                timestamp: alloy::primitives::U256::from(
                    ctx.chain.db.get_block(stored_tx.block_number)
                        .map(|b| b.timestamp)
                        .unwrap_or(0)
                ),
                gas_limit: ctx.chain.current_gas_limit(),
                basefee: stored_tx.gas_price as u64,
                ..Default::default()
            };

            // Replay with inspector
            let replay_result = {
                let mut db_ref = mirror_db::DbRef(&*ctx.chain.db);
                mirror_core::executor::TxExecutor::trace_tx(
                    &mut db_ref, &tx_env, &block_env, ctx.chain.chain_id,
                )
            };

            match replay_result {
                Ok(traces) => {
                    // Cache for future calls
                    if !traces.is_empty() {
                        if let Ok(json) = serde_json::to_vec(&traces) {
                            ctx.chain.db.store_traces(tx_hash, &json);
                        }
                    }
                    traces
                }
                Err(e) => {
                    warn!("debug_traceTransaction replay failed for {:?}: {:?}", tx_hash, e);
                    vec![]
                }
            }
        };

        if tracer == "callTracer" {
            let call_tree = build_call_tree(&calls);
            Ok(call_tree)
        } else {
            let total_gas: u64 = calls.iter().map(|c| c.gas_used).sum();
            let failed = calls.iter().any(|c| c.error.is_some());
            Ok(serde_json::json!({
                "gas": format!("0x{:x}", total_gas),
                "failed": failed,
                "returnValue": "0x",
                "structLogs": []
            }))
        }
    })?;

    // ---- eth_subscribe / eth_unsubscribe (WS only) ----
    module.register_subscription(
        "eth_subscribe",
        "eth_subscription",
        "eth_unsubscribe",
        |params, pending, ctx, _extensions| async move {
            let raw_params: serde_json::Value = params.parse()
                .unwrap_or(serde_json::Value::Array(vec![]));
            let params_arr = raw_params.as_array().cloned().unwrap_or_default();
            let sub_type = params_arr.get(0).and_then(|v| v.as_str()).unwrap_or("");

            match sub_type {
                "newHeads" => {
                    let sink = match pending.accept().await {
                        Ok(sink) => sink,
                        Err(_) => return Ok(()),
                    };
                    let mut rx = ctx.chain.new_heads_tx.subscribe();
                    tokio::spawn(async move {
                        loop {
                            match rx.recv().await {
                                Ok(header) => {
                                    let msg = SubscriptionMessage::from(
                                        serde_json::value::to_raw_value(&header).expect("valid json")
                                    );
                                    if sink.send(msg).await.is_err() {
                                        break;
                                    }
                                }
                                Err(broadcast::error::RecvError::Lagged(_)) => continue,
                                Err(broadcast::error::RecvError::Closed) => break,
                            }
                        }
                    });
                    Ok(())
                }
                "logs" => {
                    let filter = params_arr.get(1).cloned();
                    let sink = match pending.accept().await {
                        Ok(sink) => sink,
                        Err(_) => return Ok(()),
                    };
                    let mut rx = ctx.chain.new_logs_tx.subscribe();
                    tokio::spawn(async move {
                        loop {
                            match rx.recv().await {
                                Ok(log) => {
                                    if !matches_log_filter(&log, &filter) {
                                        continue;
                                    }
                                    let msg = SubscriptionMessage::from(
                                        serde_json::value::to_raw_value(&log).expect("valid json")
                                    );
                                    if sink.send(msg).await.is_err() {
                                        break;
                                    }
                                }
                                Err(broadcast::error::RecvError::Lagged(_)) => continue,
                                Err(broadcast::error::RecvError::Closed) => break,
                            }
                        }
                    });
                    Ok(())
                }
                "newPendingTransactions" => {
                    let sink = match pending.accept().await {
                        Ok(sink) => sink,
                        Err(_) => return Ok(()),
                    };
                    let mut rx = ctx.chain.new_pending_tx.subscribe();
                    tokio::spawn(async move {
                        loop {
                            match rx.recv().await {
                                Ok(pending_tx) => {
                                    let hash_json = serde_json::Value::String(
                                        format!("0x{}", hex::encode(pending_tx.hash))
                                    );
                                    let msg = SubscriptionMessage::from(
                                        serde_json::value::to_raw_value(&hash_json).expect("valid json")
                                    );
                                    if sink.send(msg).await.is_err() {
                                        break;
                                    }
                                }
                                Err(broadcast::error::RecvError::Lagged(_)) => continue,
                                Err(broadcast::error::RecvError::Closed) => break,
                            }
                        }
                    });
                    Ok(())
                }
                _ => {
                    pending.reject(jsonrpsee::types::ErrorObject::owned(
                        -32602,
                        format!("Unsupported subscription type: {}", sub_type),
                        None::<()>,
                    )).await;
                    Ok(())
                }
            }
        },
    )?;

    module.register_async_method("debug_traceCall", |_params, _ctx, _| async move {
        Ok::<_, jsonrpsee::types::ErrorObject<'static>>(serde_json::json!({
            "gas": "0x0",
            "failed": false,
            "returnValue": "0x",
            "structLogs": [],
        }))
    })?;

    // ---- exp_ namespace (explorer) ----
    module.register_async_method("exp_getBlockDetail", |params, ctx, _| async move {
        let raw_params: serde_json::Value = params.parse()
            .unwrap_or(serde_json::Value::Array(vec![]));
        let block_num = raw_params.as_array()
            .and_then(|a| a.get(0))
            .and_then(|v| v.as_str())
            .and_then(|s| u64::from_str_radix(s.trim_start_matches("0x"), 16).ok());

        if let Some(num) = block_num {
            if let Some(block) = ctx.chain.db.get_block(num) {
                return Ok::<_, jsonrpsee::types::ErrorObject<'static>>(
                    crate::types::block_to_rpc(&block, true)
                );
            }
        }
        Ok(serde_json::Value::Null)
    })?;

    module.register_async_method("exp_getTransactionDetail", |params, ctx, _| async move {
        let raw_params: serde_json::Value = params.parse()
            .unwrap_or(serde_json::Value::Array(vec![]));
        let hash_hex = raw_params.as_array()
            .and_then(|a| a.get(0))
            .and_then(|v| v.as_str())
            .unwrap_or("");

        let hash_bytes = hex::decode(hash_hex.trim_start_matches("0x")).unwrap_or_default();
        if hash_bytes.len() != 32 {
            return Ok::<_, jsonrpsee::types::ErrorObject<'static>>(serde_json::Value::Null);
        }
        let hash = alloy::primitives::B256::from_slice(&hash_bytes);

        let tx = ctx.chain.db.get_transaction(hash);
        let receipt = ctx.chain.db.get_receipt(hash);

        if let (Some(tx), Some(receipt)) = (tx, receipt) {
            return Ok(serde_json::json!({
                "transaction": crate::types::tx_to_rpc(&tx),
                "receipt": crate::types::receipt_to_rpc(&receipt),
            }));
        }
        Ok(serde_json::Value::Null)
    })?;

    module.register_async_method("exp_search", |params, _ctx, _| async move {
        let raw_params: serde_json::Value = params.parse()
            .unwrap_or(serde_json::Value::Array(vec![]));
        let query = raw_params.as_array()
            .and_then(|a| a.get(0))
            .and_then(|v| v.as_str())
            .unwrap_or("");

        // Try to parse as block number, tx hash, or address
        let q = query.trim_start_matches("0x");
        if q.len() == 64 {
            Ok::<_, jsonrpsee::types::ErrorObject<'static>>(serde_json::json!({
                "type": "hash",
                "value": query,
            }))
        } else if q.len() == 40 {
            Ok(serde_json::json!({
                "type": "address",
                "value": query,
            }))
        } else if let Ok(num) = u64::from_str_radix(q, 16) {
            Ok(serde_json::json!({
                "type": "block",
                "value": num,
            }))
        } else if let Ok(num) = q.parse::<u64>() {
            Ok(serde_json::json!({
                "type": "block",
                "value": num,
            }))
        } else {
            Ok(serde_json::Value::Null)
        }
    })?;

    Ok(())
}

/// Build a Geth-compatible nested call tree from a flat list of InternalCalls.
fn build_call_tree(calls: &[mirror_core::InternalCall]) -> serde_json::Value {
    if calls.is_empty() {
        return serde_json::json!({
            "type": "CALL",
            "from": "0x0000000000000000000000000000000000000000",
            "to": "0x0000000000000000000000000000000000000000",
            "value": "0x0",
            "gas": "0x0",
            "gasUsed": "0x0",
            "input": "0x",
            "output": "0x",
            "calls": []
        });
    }

    fn call_to_json(call: &mirror_core::InternalCall) -> serde_json::Value {
        let mut obj = serde_json::json!({
            "type": call.call_type,
            "from": format!("0x{}", hex::encode(call.from)),
            "to": format!("0x{}", hex::encode(call.to)),
            "value": format!("0x{:x}", call.value),
            "gas": format!("0x{:x}", call.gas),
            "gasUsed": format!("0x{:x}", call.gas_used),
            "input": format!("0x{}", hex::encode(&call.input)),
            "output": format!("0x{}", hex::encode(&call.output)),
        });
        if let Some(ref err) = call.error {
            obj["error"] = serde_json::Value::String(err.clone());
        }
        obj
    }

    // Sort by trace_index, then group by depth to build nesting.
    // Simple approach: the first call (depth 0) is the root.
    // Subsequent calls are children of the most recent call at depth-1.
    let mut sorted: Vec<&mirror_core::InternalCall> = calls.iter().collect();
    sorted.sort_by_key(|c| c.trace_index);

    // Build flat JSON objects first
    let mut nodes: Vec<serde_json::Value> = sorted.iter().map(|c| call_to_json(c)).collect();
    let depths: Vec<usize> = sorted.iter().map(|c| c.depth).collect();

    // Build tree bottom-up: attach children to parents
    // Walk backwards and attach each node to its parent (last node with depth-1)
    let mut i = nodes.len();
    while i > 1 {
        i -= 1;
        let child_depth = depths[i];
        if child_depth > 0 {
            // Find parent: walk backwards from i-1 looking for depth == child_depth - 1
            let mut j = i;
            while j > 0 {
                j -= 1;
                if depths[j] == child_depth - 1 {
                    let child = nodes[i].clone();
                    let parent = &mut nodes[j];
                    if parent.get("calls").is_none() {
                        parent["calls"] = serde_json::json!([]);
                    }
                    // Insert at front since we're walking backwards
                    if let Some(arr) = parent["calls"].as_array_mut() {
                        arr.insert(0, child);
                    }
                    break;
                }
            }
        }
    }

    // Return the root node (depth 0)
    if !nodes.is_empty() {
        nodes.into_iter().next().unwrap()
    } else {
        serde_json::json!({})
    }
}

/// Check if a log matches an eth_subscribe("logs") filter
fn matches_log_filter(log: &serde_json::Value, filter: &Option<serde_json::Value>) -> bool {
    let filter = match filter {
        Some(f) if f.is_object() => f,
        _ => return true, // No filter = match all
    };

    // Address filter
    if let Some(addr_filter) = filter.get("address") {
        let log_addr = log.get("address").and_then(|a| a.as_str()).unwrap_or("");
        let log_addr_lower = log_addr.to_lowercase();

        let matches = match addr_filter {
            serde_json::Value::String(s) => log_addr_lower == s.to_lowercase(),
            serde_json::Value::Array(addrs) => addrs.iter().any(|a| {
                a.as_str().map(|s| s.to_lowercase()) == Some(log_addr_lower.clone())
            }),
            _ => true,
        };
        if !matches {
            return false;
        }
    }

    // Topics filter: array of (null | string | string[])
    if let Some(serde_json::Value::Array(topic_filters)) = filter.get("topics") {
        let log_topics = log.get("topics").and_then(|t| t.as_array());
        let log_topics = match log_topics {
            Some(t) => t,
            None => return topic_filters.is_empty(),
        };

        for (i, tf) in topic_filters.iter().enumerate() {
            match tf {
                serde_json::Value::Null => continue, // null = wildcard
                serde_json::Value::String(expected) => {
                    let log_topic = log_topics.get(i).and_then(|t| t.as_str()).unwrap_or("");
                    if log_topic.to_lowercase() != expected.to_lowercase() {
                        return false;
                    }
                }
                serde_json::Value::Array(options) => {
                    let log_topic = log_topics.get(i).and_then(|t| t.as_str()).unwrap_or("");
                    let log_lower = log_topic.to_lowercase();
                    if !options.iter().any(|o| {
                        o.as_str().map(|s| s.to_lowercase()) == Some(log_lower.clone())
                    }) {
                        return false;
                    }
                }
                _ => continue,
            }
        }
    }

    true
}
