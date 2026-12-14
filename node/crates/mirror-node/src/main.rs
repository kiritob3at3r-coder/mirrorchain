//! Mirror Chain DevNet — main entry point

use alloy::primitives::U256;
use eyre::Result;
use mirror_core::{chain::MiningMode, ChainManager};
use mirror_db::{ForkDB, RocksStore};
use std::sync::Arc;
use tracing::{info, warn, error};

#[tokio::main]
async fn main() -> Result<()> {
    // Load .env
    dotenv::from_path("/home/arisedev/mirrorChainDevNet/.env").ok();
    dotenv::dotenv().ok();

    // Initialize logging
    tracing_subscriber::fmt()
        .with_env_filter(
            tracing_subscriber::EnvFilter::try_from_default_env()
                .unwrap_or_else(|_| "info,mirror_node=debug,mirror_rpc=debug,mirror_core=debug,mirror_db=info".parse().unwrap())
        )
        .init();

    info!("Starting Mirror Chain DevNet...");

    // Read config from env
    let upstream_rpc = std::env::var("UPSTREAM_RPC")
        .unwrap_or_else(|_| "http://127.0.0.1:8547".to_string());
    let upstream_ws = std::env::var("UPSTREAM_WS")
        .unwrap_or_else(|_| "ws://127.0.0.1:8548".to_string());
    let chain_id_mode = std::env::var("CHAIN_ID_MODE")
        .unwrap_or_else(|_| "inherit".to_string());
    let chain_id_override: u64 = std::env::var("CHAIN_ID_OVERRIDE")
        .unwrap_or_else(|_| "946630".to_string())
        .parse()
        .unwrap_or(946630);
    let block_time_str = std::env::var("BLOCK_TIME_MS")
        .unwrap_or_else(|_| "auto".to_string());
    let mining_mode_str = std::env::var("MINING_MODE")
        .unwrap_or_else(|_| "interval".to_string());
    let rpc_port: u16 = std::env::var("MIRROR_RPC_PORT")
        .unwrap_or_else(|_| "9045".to_string())
        .parse()
        .unwrap_or(9045);
    let ws_port: u16 = std::env::var("MIRROR_WS_PORT")
        .unwrap_or_else(|_| "9046".to_string())
        .parse()
        .unwrap_or(9046);
    let persist_dir = std::env::var("PERSIST_DIR")
        .unwrap_or_else(|_| "/data/mirror".to_string());
    let dev_mnemonic = std::env::var("DEV_MNEMONIC")
        .unwrap_or_else(|_| "test test test test test test test test test test test junk".to_string());
    let dev_accounts: usize = std::env::var("DEV_ACCOUNTS")
        .unwrap_or_else(|_| "10".to_string())
        .parse()
        .unwrap_or(10);
    let dev_balance: u64 = std::env::var("DEV_BALANCE_ETH")
        .unwrap_or_else(|_| "10000".to_string())
        .parse()
        .unwrap_or(10000);

    // Resolve chain ID from upstream
    let chain_id = if chain_id_mode == "inherit" {
        info!("Fetching chain ID from upstream...");
        fetch_chain_id(&upstream_rpc).await?
    } else {
        chain_id_override
    };
    info!("Chain ID: {}", chain_id);

    // Resolve fork block
    let fork_block_str = std::env::var("FORK_BLOCK")
        .unwrap_or_else(|_| "latest".to_string());
    let fork_block = if fork_block_str == "latest" {
        info!("Fetching latest block number from upstream...");
        let bn = fetch_block_number(&upstream_rpc).await?;
        info!("Fork block: {} (latest)", bn);
        write_back_fork_block(bn);
        bn
    } else {
        fork_block_str.parse::<u64>()
            .map_err(|e| eyre::eyre!("Invalid FORK_BLOCK: {}", e))?
    };

    // Auto-detect block time if needed
    let block_time_ms = if block_time_str == "auto" {
        info!("Auto-detecting block time from upstream...");
        let bt = detect_block_time(&upstream_rpc, fork_block).await.unwrap_or(2000);
        info!("Detected block time: {}ms", bt);
        bt
    } else {
        block_time_str.parse::<u64>().unwrap_or(2000)
    };

    // Open RocksDB (REQUIRED — no optional persistence anymore)
    let rocks_path = std::path::Path::new(&persist_dir).join("rocksdb");
    std::fs::create_dir_all(&rocks_path)?;
    let rocks = Arc::new(
        RocksStore::open(&rocks_path)
            .map_err(|e| eyre::eyre!("Failed to open RocksDB at {}: {}", rocks_path.display(), e))?
    );
    info!("RocksDB opened at {}", rocks_path.display());

    // Create ForkDB — RocksDB-primary, bounded LRU caches, O(1) startup
    let db = ForkDB::new(upstream_rpc.clone(), fork_block, chain_id, Arc::clone(&rocks));

    // Fast metadata recovery: read head + fork + locally_modified (O(1) memory)
    let effective_head = if let Some((head, persisted_fork)) = db.recover_metadata() {
        if head >= fork_block {
            info!("Resuming from persisted head block {}", head);
            head
        } else {
            info!("Persisted head {} < fork_block {} — fresh start", head, fork_block);
            rocks.set_fork_block(fork_block);
            fork_block
        }
    } else {
        info!("No persisted state found — fresh start from fork block {}", fork_block);
        rocks.set_fork_block(fork_block);
        fork_block
    };

    // Fund dev accounts (idempotent — overwrites balances)
    let dev_addrs = mirror_core::fund_dev_accounts(&db, &dev_mnemonic, dev_accounts, dev_balance);

    info!("Dev accounts funded:");
    for (i, addr) in dev_addrs.iter().enumerate() {
        info!("  [{}] {:?}", i, addr);
    }

    // Parse mining mode
    let mining_mode = match mining_mode_str.as_str() {
        "instant" => MiningMode::Instant,
        _ => MiningMode::Interval(block_time_ms),
    };

    // Create chain manager with effective head block
    let db = Arc::new(db);
    let chain = ChainManager::new(db, chain_id, fork_block, mining_mode, block_time_ms);

    // Set head block to recovered value
    *chain.head_block.write() = effective_head;

    // Store dev accounts
    *chain.dev_accounts.write() = dev_addrs;

    // Start RPC server
    let (http_handle, ws_handle) = mirror_rpc::start_rpc_server(
        chain.clone(),
        upstream_rpc.clone(),
        fork_block,
        rpc_port,
        ws_port,
    )
    .await?;

    info!("Mirror Chain DevNet is ready!");
    info!("  HTTP RPC: http://0.0.0.0:{}", rpc_port);
    info!("  WS RPC:   ws://0.0.0.0:{}", ws_port);
    info!("  Chain ID: {}", chain_id);
    info!("  Fork block: {}", fork_block);
    info!("  Head block: {}", effective_head);
    info!("  Persistence: RocksDB ({})", rocks_path.display());
    info!("  Mining mode: {:?}", *chain.mining_mode.read());

    // Start upstream head tracker (tracks mainnet head for proxy-view)
    {
        let chain_clone = chain.clone();
        let ws = upstream_ws.clone();
        let rpc = upstream_rpc.clone();
        tokio::spawn(async move {
            mirror_core::run_canonical_lane(chain_clone, ws, rpc).await;
        });
    }

    // Use instant mining for local transactions (mine immediately on submit)
    chain.set_mining_mode(MiningMode::Instant);
    info!("Mining mode: instant (local txs mined immediately)");

    // Wait for shutdown
    tokio::signal::ctrl_c().await?;
    info!("Shutting down...");

    Ok(())
}

async fn fetch_chain_id(rpc_url: &str) -> Result<u64> {
    let client = reqwest::Client::new();
    let resp = client
        .post(rpc_url)
        .json(&serde_json::json!({
            "jsonrpc": "2.0",
            "method": "eth_chainId",
            "params": [],
            "id": 1
        }))
        .send()
        .await?;

    let json: serde_json::Value = resp.json().await?;
    let hex = json["result"]
        .as_str()
        .ok_or_else(|| eyre::eyre!("No chain id in response"))?;
    let id = u64::from_str_radix(hex.trim_start_matches("0x"), 16)?;
    Ok(id)
}

async fn fetch_block_number(rpc_url: &str) -> Result<u64> {
    let client = reqwest::Client::new();
    let resp = client
        .post(rpc_url)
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
    let num = u64::from_str_radix(hex.trim_start_matches("0x"), 16)?;
    Ok(num)
}

async fn detect_block_time(rpc_url: &str, head: u64) -> Result<u64> {
    let client = reqwest::Client::new();
    // Sample 50 blocks to reliably detect sub-second chains
    let samples = 50u64;
    let mut timestamps = Vec::new();

    for i in 0..samples {
        let block_num = head.saturating_sub(i);
        let resp = client
            .post(rpc_url)
            .json(&serde_json::json!({
                "jsonrpc": "2.0",
                "method": "eth_getBlockByNumber",
                "params": [format!("0x{:x}", block_num), false],
                "id": 1
            }))
            .send()
            .await?;

        let json: serde_json::Value = resp.json().await?;
        if let Some(ts_hex) = json["result"]["timestamp"].as_str() {
            let ts = u64::from_str_radix(ts_hex.trim_start_matches("0x"), 16).unwrap_or(0);
            timestamps.push(ts);
        }
    }

    if timestamps.len() < 2 {
        return Ok(2000); // default
    }

    let newest = timestamps[0];
    let oldest = *timestamps.last().unwrap();
    let span_secs = newest.saturating_sub(oldest);
    let num_intervals = (timestamps.len() - 1) as u64;

    if span_secs == 0 {
        info!("All {} sampled blocks share the same timestamp — sub-second chain, using 100ms", timestamps.len());
        return Ok(100);
    }

    let avg_ms = (span_secs * 1000) / num_intervals;
    Ok(avg_ms.max(10))
}

fn write_back_fork_block(block: u64) {
    let env_path = std::path::Path::new("/home/arisedev/mirrorChainDevNet/.env");
    if let Ok(content) = std::fs::read_to_string(env_path) {
        let new_content = content
            .lines()
            .map(|line| {
                if line.starts_with("FORK_BLOCK=") {
                    format!("FORK_BLOCK={}", block)
                } else {
                    line.to_string()
                }
            })
            .collect::<Vec<_>>()
            .join("\n");
        let _ = std::fs::write(env_path, new_content);
    }
}
