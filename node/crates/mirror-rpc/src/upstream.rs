//! Upstream proxy for transparent pass-through queries

use eyre::Result;
use serde_json::Value;
use std::sync::LazyLock;
use std::time::Duration;

/// Shared reqwest client with connection pooling and timeouts.
/// One client for the entire process — reuses TCP connections.
static UPSTREAM_CLIENT: LazyLock<reqwest::Client> = LazyLock::new(|| {
    reqwest::Client::builder()
        .timeout(Duration::from_secs(15))
        .connect_timeout(Duration::from_secs(5))
        .pool_max_idle_per_host(32)
        .build()
        .expect("failed to build upstream HTTP client")
});

/// Proxy a JSON-RPC request to the upstream node
pub async fn proxy_to_upstream(
    rpc_url: &str,
    method: &str,
    params: Value,
) -> Result<Value> {
    let body = serde_json::json!({
        "jsonrpc": "2.0",
        "method": method,
        "params": params,
        "id": 1
    });

    let resp = UPSTREAM_CLIENT
        .post(rpc_url)
        .json(&body)
        .send()
        .await
        .map_err(|e| eyre::eyre!("Upstream request failed: {}", e))?;

    let json: Value = resp
        .json()
        .await
        .map_err(|e| eyre::eyre!("Failed to parse upstream response: {}", e))?;

    if let Some(error) = json.get("error") {
        return Err(eyre::eyre!("Upstream error: {}", error));
    }

    Ok(json.get("result").cloned().unwrap_or(Value::Null))
}

/// Check if a block tag refers to a block before the fork
pub fn is_pre_fork_block(block_tag: &str, fork_block: u64) -> bool {
    match block_tag {
        "latest" | "pending" | "safe" | "finalized" => false,
        "earliest" => true,
        s => {
            if let Some(hex) = s.strip_prefix("0x") {
                if let Ok(n) = u64::from_str_radix(hex, 16) {
                    return n < fork_block;
                }
            }
            false
        }
    }
}

/// Parse a block number from a hex string or tag
pub fn parse_block_number(tag: &str, head: u64) -> Option<u64> {
    match tag {
        "latest" | "pending" | "safe" | "finalized" => Some(head),
        "earliest" => Some(0),
        s => {
            let hex = s.strip_prefix("0x")?;
            u64::from_str_radix(hex, 16).ok()
        }
    }
}
