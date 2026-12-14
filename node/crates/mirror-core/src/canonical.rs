//! Upstream head poller: tracks upstream chain head via WS newHeads subscription.
//! No replay — mainnet data is served by transparent proxy in mirror-rpc.
//! This module only updates `upstream_head` for mirror_status reporting.

use std::sync::atomic::Ordering;
use std::sync::Arc;
use tokio::time::Duration;
use tracing::{debug, error, info};

use crate::chain::ChainManager;

/// Start the upstream head tracker as a background task.
/// Subscribes to WS newHeads to track upstream chain head in real-time.
pub async fn run_canonical_lane(
    chain: Arc<ChainManager>,
    upstream_ws: String,
    upstream_rpc: String,
) {
    info!("Upstream head tracker starting (WS: {}, RPC: {})", upstream_ws, upstream_rpc);

    // Store upstream RPC in chain so mirror_status can poll it
    *chain.upstream_rpc.write() = upstream_rpc.clone();

    // Spawn background poller (polls every 5s as fallback)
    let poller_chain = chain.clone();
    let poller_rpc = upstream_rpc.clone();
    tokio::spawn(async move {
        run_upstream_poller(poller_chain, poller_rpc).await;
    });

    // WS subscription for real-time head tracking
    let mut backoff = 1u64;
    loop {
        match run_ws_session(&chain, &upstream_ws).await {
            Ok(()) => {
                info!("WS session ended cleanly, reconnecting...");
                backoff = 1;
            }
            Err(e) => {
                error!("WS session error: {} — reconnecting in {}s", e, backoff);
            }
        }
        tokio::time::sleep(Duration::from_secs(backoff)).await;
        backoff = (backoff * 2).min(30);
    }
}

/// Background poller: polls upstream eth_blockNumber every 5s and syncs base fee
async fn run_upstream_poller(chain: Arc<ChainManager>, upstream_rpc: String) {
    let client = reqwest::Client::new();
    loop {
        tokio::time::sleep(Duration::from_secs(5)).await;
        match poll_upstream_head(&client, &upstream_rpc).await {
            Ok(head) => {
                chain.upstream_head.store(head, Ordering::Relaxed);
            }
            Err(e) => {
                debug!("Upstream poll failed: {}", e);
            }
        }
        // Sync local base fee from upstream's latest block so that tools using
        // the upstream baseFeePerGas to compute gas params stay compatible.
        if let Ok(upstream_base_fee) = poll_upstream_base_fee(&client, &upstream_rpc).await {
            if upstream_base_fee > 0 {
                let local = chain.current_base_fee();
                // Only sync if local is 0 (fresh) or within 10x of upstream
                if local == 0 || local > upstream_base_fee * 10 {
                    *chain.base_fee.write() = upstream_base_fee;
                    chain.db.rocks.set_base_fee(upstream_base_fee);
                }
            }
        }
    }
}

/// Poll upstream latest block's baseFeePerGas
async fn poll_upstream_base_fee(client: &reqwest::Client, upstream_rpc: &str) -> eyre::Result<u64> {
    let resp = client
        .post(upstream_rpc)
        .json(&serde_json::json!({
            "jsonrpc": "2.0",
            "method": "eth_getBlockByNumber",
            "params": ["latest", false],
            "id": 1
        }))
        .send()
        .await?;
    let json: serde_json::Value = resp.json().await?;
    let hex = json["result"]["baseFeePerGas"]
        .as_str()
        .ok_or_else(|| eyre::eyre!("No baseFeePerGas in response"))?;
    Ok(u64::from_str_radix(hex.trim_start_matches("0x"), 16)?)
}

/// Poll upstream eth_blockNumber (reusable async helper).
pub async fn poll_upstream_head(client: &reqwest::Client, upstream_rpc: &str) -> eyre::Result<u64> {
    let resp = client
        .post(upstream_rpc)
        .json(&serde_json::json!({
            "jsonrpc": "2.0",
            "method": "eth_blockNumber",
            "params": [],
            "id": 1
        }))
        .send()
        .await?;
    let json: serde_json::Value = resp.json().await?;
    let hex = json["result"]
        .as_str()
        .ok_or_else(|| eyre::eyre!("No block number in response"))?;
    Ok(u64::from_str_radix(hex.trim_start_matches("0x"), 16)?)
}

/// WS session: subscribe to newHeads + logs, relay both to broadcast channels
async fn run_ws_session(
    chain: &Arc<ChainManager>,
    upstream_ws: &str,
) -> eyre::Result<()> {
    use futures::sink::SinkExt;
    use futures::stream::StreamExt;
    use tokio_tungstenite::tungstenite::Message;

    let (ws_stream, _) = tokio_tungstenite::connect_async(upstream_ws)
        .await
        .map_err(|e| eyre::eyre!("WS connect failed: {}", e))?;

    let (mut write, mut read) = ws_stream.split();
    info!("Connected to upstream WS for head + log tracking");

    // Subscribe to newHeads (id=1)
    write
        .send(Message::Text(serde_json::json!({
            "jsonrpc": "2.0",
            "method": "eth_subscribe",
            "params": ["newHeads"],
            "id": 1
        }).to_string().into()))
        .await
        .map_err(|e| eyre::eyre!("WS send failed: {}", e))?;

    // Wait for newHeads confirmation
    let confirm = read.next().await
        .ok_or_else(|| eyre::eyre!("WS closed before subscription confirmation"))?
        .map_err(|e| eyre::eyre!("WS read error: {}", e))?;
    let confirm_json: serde_json::Value = serde_json::from_str(
        confirm.to_text().map_err(|e| eyre::eyre!("Not text: {}", e))?
    )?;
    if confirm_json.get("error").is_some() {
        return Err(eyre::eyre!("newHeads subscription failed: {}", confirm_json["error"]));
    }
    let heads_sub_id = confirm_json.get("result").cloned().unwrap_or_default();
    info!("Subscribed to upstream newHeads");

    // Subscribe to logs (id=2) — unfiltered, relay all to new_logs_tx
    write
        .send(Message::Text(serde_json::json!({
            "jsonrpc": "2.0",
            "method": "eth_subscribe",
            "params": ["logs", {}],
            "id": 2
        }).to_string().into()))
        .await
        .map_err(|e| eyre::eyre!("WS send (logs) failed: {}", e))?;

    let logs_confirm = read.next().await
        .ok_or_else(|| eyre::eyre!("WS closed before logs subscription confirmation"))?
        .map_err(|e| eyre::eyre!("WS read error: {}", e))?;
    let logs_confirm_json: serde_json::Value = serde_json::from_str(
        logs_confirm.to_text().map_err(|e| eyre::eyre!("Not text: {}", e))?
    )?;
    if logs_confirm_json.get("error").is_some() {
        // Log relay is best-effort; don't fail the whole session
        info!("Upstream logs subscription not supported, continuing with heads only");
    } else {
        info!("Subscribed to upstream logs relay");
    }
    let logs_sub_id = logs_confirm_json.get("result").cloned().unwrap_or_default();

    // Process notifications — route by subscription ID
    while let Some(msg_result) = read.next().await {
        let msg = msg_result.map_err(|e| eyre::eyre!("WS read error: {}", e))?;

        let text = match msg {
            Message::Text(t) => t,
            Message::Ping(_) => continue,
            Message::Close(_) => return Err(eyre::eyre!("WS closed by server")),
            _ => continue,
        };

        let json: serde_json::Value = match serde_json::from_str(&text) {
            Ok(v) => v,
            Err(_) => continue,
        };

        let sub_id = json.get("params").and_then(|p| p.get("subscription")).cloned();
        let result = json.get("params").and_then(|p| p.get("result"));

        if let Some(result) = result {
            if sub_id.as_ref() == Some(&heads_sub_id) {
                // newHeads notification
                if let Some(block_num) = result.get("number")
                    .and_then(|n| n.as_str())
                    .and_then(|s| u64::from_str_radix(s.trim_start_matches("0x"), 16).ok())
                {
                    chain.upstream_head.store(block_num, Ordering::Relaxed);
                    let _ = chain.new_heads_tx.send(result.clone());
                }
            } else if sub_id.as_ref() == Some(&logs_sub_id) {
                // Upstream log notification — relay to new_logs_tx
                let _ = chain.new_logs_tx.send(result.clone());
            }
        }
    }

    Err(eyre::eyre!("WS stream ended unexpectedly"))
}
