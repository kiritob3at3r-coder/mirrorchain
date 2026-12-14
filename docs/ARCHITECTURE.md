# MirrorChain DevNet — Architecture

## System Diagram

```
                  ┌──────────────────────────────────────────────────────┐
                  │                  Host Machine                        │
                  │                                                      │
  Upstream        │  ┌─────────────────────┐    ┌─────────────────────┐  │
  Robinhood       │  │  mirror-node (Rust) │    │  MongoDB 7          │  │
  Chain ─────────────│  :9045 HTTP RPC     │    │  :9055              │  │
  :8547 HTTP      │  │  :9046 WebSocket    │    │                     │  │
  :8548 WS        │  │                     │    │  local blocks/txs   │  │
                  │  │  revm v43 EVM       │    │  capped headers     │  │
                  │  │  RocksDB persist    │    │   (rolling 1000)    │  │
                  │  │  Canonical lane     │    │  tokens, contracts  │  │
                  │  └────────┬────────────┘    └─────────┬───────────┘  │
                  │           │                           │              │
                  │  ┌────────┴───────────────────────────┴───────────┐  │
                  │  │           Indexer (Node.js)                     │  │
                  │  │           :9050 REST API + WebSocket            │  │
                  │  └────────────────────┬───────────────────────────┘  │
                  │                       │                              │
                  │  ┌────────────────────┴───────────────────────────┐  │
                  │  │           Explorer (Next.js 16)                 │  │
                  │  │           :9060 SSR + Client                    │  │
                  │  └────────────────────────────────────────────────┘  │
                  │                                                      │
                  │  ┌────────────────────────────────────────────────┐  │
                  │  │           Nginx Reverse Proxy                   │  │
                  │  │           mirror.nexus-aio.com → :9060/:9050    │  │
                  │  │           rpc-mirror.nexus-aio.com → :9045/:9046│  │
                  │  └────────────────────────────────────────────────┘  │
                  └──────────────────────────────────────────────────────┘
```

## Crates

### mirror-node (`crates/mirror-node`)
Binary entrypoint. Parses environment variables, initializes ForkDB with RocksDB persistence, creates the ChainManager, starts the RPC server, and spawns either the canonical lane (live upstream mirroring) or interval mining depending on `CANONICAL_LANE` env var.

### mirror-core (`crates/mirror-core`)
Chain logic. Contains:
- **ChainManager** — block production, mempool, mining modes (Instant/Interval/Canonical), EIP-1559 base fee math, dev account generation via BIP-39
- **TxExecutor** — executes transactions through revm against ForkDB
- **canonical** — WebSocket subscription to upstream newHeads, block-by-block replay, divergence tracking, reorg handling, local mempool inclusion

### mirror-db (`crates/mirror-db`)
State database. Contains:
- **ForkDB** — 3-layer state resolution (local overlay → fork cache → remote fetcher), snapshot/revert, impersonation
- **RocksDB** — write-through persistence with 8 column families
- **types** — StoredBlock, StoredTransaction, StoredReceipt, StoredLog, AccountInfo

### mirror-rpc (`crates/mirror-rpc`)
JSON-RPC server built on jsonrpsee v0.26. Contains:
- **server** — HTTP + WS server setup, method registration, admin auth middleware
- **eth** — Standard eth_*/net_*/web3_* methods with upstream proxying for pre-fork data
- **mirror** — Cheatcode methods (mirror_*/anvil_*/hardhat_*/evm_*), default-deny behind ADMIN_SECRET
- **types** — RPC response serialization (block_to_rpc, tx_to_rpc, receipt_to_rpc)

## Dependencies

| Crate | Version | Purpose |
|-------|---------|---------|
| revm | 43 | EVM execution engine |
| alloy | 2 | Ethereum types, RLP, signing, ABI |
| jsonrpsee | 0.26 | JSON-RPC server (HTTP + WS) |
| tokio | 1 | Async runtime |
| tokio-tungstenite | 0.26 | WebSocket client for canonical lane |
| reqwest | 0.12 | HTTP client for upstream RPC |
| rocksdb | 0.22 | Persistent key-value storage |
| parking_lot | 0.12 | Fast mutexes and RwLocks |
| dashmap | 6 | Concurrent hash maps |
| coins-bip39 | 0.8 | BIP-39 mnemonic → dev accounts |
| k256 | 0.13 | secp256k1 key derivation |
| sha3 | 0.10 | Keccak-256 hashing |
| tower | 0.5 | HTTP middleware (admin auth) |
| tower-http | 0.6 | CORS middleware |
| serde / serde_json | 1 | Serialization |
| tracing | 0.1 | Structured logging |
| eyre / thiserror | 0.6 / 2 | Error handling |

## Three-Layer MirrorDB Design

```
Read Path:

  eth_getBalance("0xABC")
         │
         ▼
  ┌─────────────────┐
  │  Local Overlay   │ ◄── DashMap (in-memory, mutable)
  │  (post-fork      │     Written by: mine_block, setBalance,
  │   state changes) │     canonical replay, state diffs
  └────────┬────────┘
           │ miss
           ▼
  ┌─────────────────┐
  │  Fork Cache      │ ◄── DashMap (in-memory, read-only after fetch)
  │  (upstream state │     Populated on first access
  │   at fork point) │     Never refetched
  └────────┬────────┘
           │ miss
           ▼
  ┌─────────────────┐
  │  Remote Fetcher  │ ◄── reqwest HTTP to upstream RPC
  │  (live upstream  │     Async, tokio::task::block_in_place
  │   RPC calls)     │     Result cached in Fork Cache
  └─────────────────┘
```

**Write Path**: All mutations (setBalance, state diffs from tx execution) write to both the Local Overlay (DashMap) and RocksDB simultaneously (write-through). On restart, `recover_from_rocks()` rebuilds all in-memory maps from RocksDB.

**RocksDB Column Families** (8):
| CF | Key | Value |
|----|-----|-------|
| accounts | Address (20 bytes) | JSON AccountInfo |
| storage | Address+Slot (52 bytes) | U256 |
| code | CodeHash (32 bytes) | Raw bytecode |
| blocks | Block number (8 bytes BE) | JSON StoredBlock |
| blocks_by_hash | Block hash (32 bytes) | Block number (8 bytes) |
| transactions | Tx hash (32 bytes) | JSON StoredTransaction |
| receipts | Tx hash (32 bytes) | JSON StoredReceipt |
| meta | String key | Various (head_block, fork_block as u64) |

## Unified Block Timeline

MirrorChain maintains a **single block number timeline** that unifies local and upstream numbering:

- **Invariant**: `head = max(upstream_head, latest_local_block)`
- `eth_blockNumber` returns this unified head
- New local block number = `max(upstream_head + 1, last_local + 1)`
- Local blocks are always at or ahead of upstream, ensuring `head - blockNumber + 1` gives honest confirmation counts
- The `upstream_head` AtomicU64 still tracks mainnet independently for internal use
- **Number collision**: If local block N and upstream block N both exist, local wins for number-based queries; upstream remains reachable by hash
- **Parent hash**: Links to previous local block by hash (numbers may not be consecutive)
- **Migration note**: Pre-unification local blocks (≤ block 48,612,127) retain their historical numbers; the unified rule applies from the next mined block onward

## Canonical Lane Design

> Note: The canonical lane tracks the upstream head independently (`upstream_head` AtomicU64). This value feeds into `unified_head()` but is not directly exposed via `eth_blockNumber`.

The canonical lane subscribes to upstream Robinhood Chain via WebSocket (`newHeads`) and replays each block's transactions through revm against our local state.

```
Upstream WS ──newHeads──► catch_up() ──► replay_upstream_block()
                                              │
                                    ┌─────────┴──────────┐
                                    │  For each upstream  │
                                    │  transaction:       │
                                    │                     │
                                    │  1. Decode RLP      │
                                    │  2. Build TxEnv     │
                                    │  3. Execute in revm │
                                    │  4. If success:     │
                                    │     apply state     │
                                    │     replay_status:  │
                                    │     "replayed"      │
                                    │  5. If error:       │
                                    │     store stub      │
                                    │     replay_status:  │
                                    │     "diverged"      │
                                    └─────────┬──────────┘
                                              │
                                    ┌─────────┴──────────┐
                                    │  Drain local        │
                                    │  mempool → execute  │
                                    │  user txs alongside │
                                    │  replay_status:     │
                                    │  null (local tx)    │
                                    └─────────┬──────────┘
                                              │
                                    Store block (is_local: false)
                                    Update base fee (EIP-1559)
                                    Broadcast NewBlock
```

**Divergence Policy**: When an upstream tx fails replay (nonce mismatch, insufficient balance, gas issues), it is recorded with its original hash and `replay_status: "diverged"` rather than halting. This is expected for a shadow fork where local state diverges from mainnet.

**Reorg Handling**: If an incoming block's parent hash doesn't match our stored block, the canonical lane walks back to find the common ancestor, removes diverged blocks via `ForkDB::remove_block()`, and replays from the fork point.

**Reconnect**: On WS disconnect, exponential backoff (2s → 4s → 8s → ... → 60s max) with automatic catch-up of missed blocks via HTTP RPC.

## Block Producer & EIP-1559 Math

**Block hash**: `keccak256(block_number || timestamp || chain_id)` (simplified, deterministic).

**Base fee adjustment** (per EIP-1559):
- Gas target = gas_limit / 2
- If gas_used > target: `base_fee += max(base_fee * (used - target) / target / 8, 1)`
- If gas_used < target: `base_fee -= base_fee * (target - used) / target / 8`
- If gas_used == target: no change
- Maximum 12.5% change per block, minimum 1 wei increase when above target

**Default gas limit**: 1,125,899,906,842,624 (0x4000000000000) — intentionally large for dev.

## RPC Namespaces

### eth_* (Standard Ethereum)
| Method | Description |
|--------|-------------|
| eth_chainId | Chain ID (4663 for Robinhood) |
| eth_blockNumber | Unified head: max(upstream, local) |
| eth_getBalance | Account balance |
| eth_getTransactionCount | Account nonce |
| eth_getCode | Contract bytecode |
| eth_getStorageAt | Storage slot value |
| eth_sendRawTransaction | Submit signed transaction |
| eth_call | Simulate call |
| eth_estimateGas | Estimate gas |
| eth_gasPrice | Current gas price |
| eth_maxPriorityFeePerGas | Priority fee (1 gwei) |
| eth_getBlockByNumber | Block by number |
| eth_getBlockByHash | Block by hash |
| eth_getTransactionByHash | Transaction details |
| eth_getTransactionReceipt | Transaction receipt |
| eth_getLogs | Event logs |
| eth_feeHistory | Fee history |
| eth_accounts | Dev accounts |
| eth_syncing | Always false |

### mirror_*/anvil_*/hardhat_*/evm_* (Cheatcodes, admin-only)
| Method | Aliases | Description |
|--------|---------|-------------|
| mirror_setBalance | anvil_setBalance, hardhat_setBalance | Set account ETH balance |
| mirror_setCode | anvil_setCode, hardhat_setCode | Deploy bytecode |
| mirror_setStorageAt | anvil_setStorageAt, hardhat_setStorageAt | Set storage slot |
| mirror_setNonce | anvil_setNonce, hardhat_setNonce | Set nonce |
| mirror_impersonateAccount | anvil_impersonateAccount, hardhat_impersonateAccount | Impersonate address |
| mirror_stopImpersonating | anvil_stopImpersonatingAccount, hardhat_stopImpersonatingAccount | Stop impersonation |
| mirror_mine | anvil_mine, evm_mine | Mine N blocks |
| mirror_setAutomine | anvil_setAutomine, evm_setAutomine | Toggle instant mining |
| mirror_setIntervalMining | anvil_setIntervalMining, evm_setIntervalMining | Set block interval |
| mirror_setNextBlockTimestamp | anvil_setNextBlockTimestamp, evm_setNextBlockTimestamp | Set next timestamp |
| mirror_increaseTime | anvil_increaseTime, evm_increaseTime | Advance time |
| mirror_snapshot | anvil_snapshot, evm_snapshot | Create state snapshot |
| mirror_revert | anvil_revert, evm_revert | Revert to snapshot |
| mirror_status | — | Chain status with upstream lag |

### net_*, web3_*, txpool_*, debug_*, exp_*
Standard stubs for compatibility. `exp_getBlockDetail`, `exp_getTransactionDetail`, and `exp_search` provide enriched data for the explorer.

## Indexer — Local-Only with Mainnet Passthrough

> **Superseded design (pre-Aug 2026):** The indexer previously ingested ALL mainnet transactions (~130 tx/sec), accumulating 5+ GB in MongoDB with unbounded growth. This was replaced with the local-only model described below.

Node.js service with two independent loops:

### Upstream Header Tracker (100ms poll)
Polls `eth_blockNumber` on the upstream RPC (`:8547`), fetches each new block header via `eth_getBlockByNumber(N, false)`, and inserts into a **capped collection** (`block_headers`, 1 MB, max 1000 docs). Headers auto-evict oldest entries. Accumulated headers are broadcast to WebSocket clients every 1 second as `{ type: 'headers', data: [...] }`.

### Local Block Monitor (500ms poll)
Polls `mirror_status` on the mirror node (`:9045`) with the admin secret. When `localHead > lastKnownLocalHead`, the new blocks (at `forkBlock+1`, `forkBlock+2`, etc.) are fully indexed:
1. Fetches block with full transactions via `eth_getBlockByNumber`
2. Stores block in `blocks` collection with `isLocal: true`
3. For each transaction: stores tx doc, fetches receipt, indexes logs
4. Detects ERC-20/721 Transfer events from logs
5. Ensures token metadata for encountered tokens
6. Broadcasts immediately: `{ type: 'block', data: blockDoc }` and `{ type: 'txs', data: [...] }`

### Passthrough API
For any block or transaction not found in local storage, the indexer proxies the request to the upstream RPC, formats the response identically, and returns it with `isLocal: false`. This means **every mainnet block and transaction is accessible** without storing them. Token transfers and decoded logs are not available for passthrough data.

### Data Model (Three Tiers)

| Tier | What | Storage | Source |
|------|------|---------|--------|
| **Local txs** | Full records: blocks, txs, receipts, logs, token transfers | Regular Mongo collections | Node RPC (local blocks only) |
| **Mainnet headers** | Rolling ~1000 block headers (number, hash, timestamp, txCount, gas) | Capped collection `block_headers` (1 MB) | Upstream RPC (8547) |
| **Mainnet detail** | Block content, tx details, address data | Never stored — passthrough on-demand | Upstream RPC (8547) via indexer API |

### Purge on First Run
On startup, if `meta.purged` is not set, the indexer drops all documents from legacy collections (`transactions`, `receipts`, `logs`, `token_transfers`, `token_balances_current`, `token_balances_history`, `addresses`, `blocks`) and sets the flag. This is a one-time migration from the old full-indexing model.

### Contract Verification

`POST /api/verify` accepts Solidity source, compiler version, and optimization settings. The indexer compiles via the bundled `solc`, strips the metadata hash (last 43 bytes) from both the on-chain deployed bytecode and the compiled output, and compares. On match, the contract's ABI, source, and metadata are upserted into the `contracts` collection.

The decoded ABI is consumed by two features:
- **Log decoding** — `/api/tx/:hash` matches each log's topic[0] against the verified ABI via `ethers.Interface.parseLog()`, attaching `log.decoded` with eventName, signature, and named params.
- **Contract page** — `/address/:addr` shows source code, ABI, and interactive Read/Write tabs (calls `eth_call` / constructs calldata for state-mutating functions).

**Acceptance definition**: A contract is "verified" only when its address page in the explorer shows the source, the ABI, and working Read/Write tabs. A database entry in the `contracts` collection alone is necessary but not sufficient — the user-visible experience is the acceptance criterion. Any future verification-related acceptance test must include a browser-observed Read call (or equivalent `curl` of the Read tab's underlying `eth_call`) on the verified contract to confirm end-to-end function.

**REST API** on port 9050: blocks, transactions, addresses, tokens, search, contract verification (solc compilation). See `docs/API.md` for full endpoint reference.

**WebSocket** on same port: broadcasts `headers` (batched 1s), `block` (local, immediate), `txs` (local, immediate), `stats`. Supports per-client `address` and `tx` subscriptions for targeted updates.

**MongoDB Collections** (active):
block_headers (capped), blocks (local only), transactions (local only), receipts, logs, token_transfers, tokens, contracts, meta

## Explorer

Next.js 16 with React 19. Server components for SSR, client components for live updates.

**Pages**: Home, Blocks, Block detail, Transactions, Tx detail, Address detail, Token detail, Tokens list, Search, Faucet

**Live UI**: Shared WebSocket singleton (`lib/ws.ts`) connects to indexer WS. Components:
- `HeaderLive` — connection indicator + live head block / gas price
- `LiveHomepage` — blocks and txs prepend with slide-in animation; handles batched `headers` messages (1/sec) for mainnet blocks and individual `block`/`txs` messages for local activity
- `LiveTxStatus` — pending→confirmed flip with confirmation counter
- `LiveAddressTxs` — appends new txs for watched address
- `LiveBlockConfirmations` — incrementing confirmation count

**Badges**: Blocks and transactions display provenance badges:
- **"local"** (accent green) — produced by the mirror node via `mine_block()`
- **"mainnet"** (muted gray on homepage, blue pill on detail pages) — passthrough from upstream

**Faucet** (`/faucet`): Server action calls `anvil_setBalance` via node RPC with ADMIN_SECRET. Rate limited to 1 drip per address per hour. Secret never exposed to browser.

## Docker / Networking

All 4 services use `network_mode: host` — no Docker bridge. Every container binds directly to the host network stack. This eliminates NAT overhead and simplifies inter-service communication (all services reach each other at `127.0.0.1`).

**Firewall implications**: Ports 9045, 9046, 9050, 9060 are exposed on all interfaces. Use `ufw` or iptables to restrict access. MongoDB binds to 127.0.0.1 only.

### `/rpc` — Client-side JSON-RPC proxy

The explorer frontend needs to call `eth_call` (and other read-only JSON-RPC methods) from the browser. To avoid CORS issues and keep the node port unexposed, all client-side RPC calls go through a same-origin `/rpc` endpoint.

**Two layers handle `/rpc`, depending on how the request reaches the explorer:**

| Path | When | Handler |
|------|------|---------|
| **Production** (`mirror.nexus-aio.com`) | nginx `location /` catches `/rpc` first and proxies to Next.js `:9060`, which forwards to node `:9045` | nginx → Next.js route handler → node |
| **Direct** (`localhost:9060`) | No nginx in front; Next.js route handler at `app/rpc/route.ts` proxies directly to node `:9045` | Next.js route handler → node |

There is no conflict or double-proxying: nginx has no dedicated `location /rpc` block, so `/rpc` falls through to the catch-all `location /` which proxies to Next.js. Next.js then handles it via the route handler.

**End-to-end request path (production):**
```
Browser POST https://mirror.nexus-aio.com/rpc
  → nginx (location /) → proxy_pass http://127.0.0.1:9060/rpc
    → Next.js route handler (app/rpc/route.ts) → fetch http://127.0.0.1:9045
      → mirror-node Rust RPC server
        → JSON-RPC response back up the chain
```

**Security**: The route handler forwards only `Content-Type: application/json` — all other client headers (including `X-Mirror-Admin`) are stripped. The node's Tower middleware checks `X-Mirror-Admin` on every cheatcode call (`anvil_*`, `mirror_*`, `hardhat_*`, `evm_*`); without the header, cheatcodes return `-32601 Method not found`. Standard read methods (`eth_call`, `eth_getCode`, etc.) pass through unprotected, which matches public client capabilities. Verified: sending `X-Mirror-Admin` through the proxy has no effect — the header is not forwarded.

**Volumes**: `mirrorchain_data` (RocksDB) and `mirrorchain_mongo` (MongoDB) persist across container restarts.

## Persistence & Crash Recovery

- **RocksDB**: Write-through from ForkDB. Every state mutation (account balance, storage, block, tx, receipt) is written to both in-memory DashMap and RocksDB simultaneously. On node restart, `recover_from_rocks()` iterates all column families and rebuilds the in-memory state.
- **MongoDB**: Indexer initializes `lastKnownLocalHead` from: (1) highest local block in DB, (2) `FORK_BLOCK` env var, or (3) `mirror_status.localHead` from the node. Capped `block_headers` collection auto-evicts oldest entries (max 1000 docs / 1 MB). Local blocks are idempotently upserted.
- **Verified**: Node survives `kill -9` without data loss. State is fully recoverable from RocksDB.

## Shared-Counter Collision

### Mechanism

When a mirrored singleton contract (e.g. Uniswap V4 PositionManager) is first mutated locally, its incrementing counter slot enters the local overlay and freezes at the value it had at that moment. Upstream keeps incrementing its own copy. Subsequent local reads of individual item mappings (NFT ownership, pool existence) pass through to upstream — so the counter claims "next ID = N" but upstream already owns ID N → permanent revert.

### Symptom

- Permanent revert with `"ALREADY_MINTED"`, `"ERC721: token already minted"`, or custom error selector `0xddefae28` (`AlreadyMinted()`)
- Every retry hits the same stale counter — the collision never self-resolves
- Downstream callers (e.g. Indexify bonding curve `migrate()`) spin forever in retry loops

### Remedy

Relocate the counter to `2^100` (`0x10000000000000000000000000`) via `mirror_setStorageAt`. Upstream will never organically reach this range. Local mints get IDs 2^100, 2^100+1, ... — structurally collision-free.

**Recipe** (for any contract + slot):
```bash
curl -s -X POST http://127.0.0.1:9045 \
  -H "Content-Type: application/json" \
  -H "X-Mirror-Admin: <ADMIN_SECRET>" \
  -d '{"jsonrpc":"2.0","method":"mirror_setStorageAt","params":["<CONTRACT>","<SLOT_HEX>","0x10000000000000000000000000"],"id":1}'
```

See also: `scripts/fix-counter-collision.sh` for an interactive diagnostic + fix helper.

### Known Instances

| Contract | Address | Slot | Counter | Status |
|----------|---------|------|---------|--------|
| V4 PositionManager | `0x58daec3116aae6D93017bAAea7749052E8a04fA7` | 8 | `nextTokenId` | Fixed → 2^100 |

### Robinhood V4 Address Table (Chain 4663)

| Contract | Address |
|----------|---------|
| PoolManager | `0x8366a39CC670B4001A1121B8F6A443A643e40951` |
| PositionManager | `0x58daec3116aae6D93017bAAea7749052E8a04fA7` |
| UniversalRouter | `0x8876789976dEcBfCbBbe364623C63652db8C0904` |
| Quoter | `0x8Dc178eFB8111BB0973Dd9d722ebeFF267c98F94` |
| StateView | `0xF3334192D15450CdD385c8B70e03f9A6bD9E673b` |
| Permit2 | `0x000000000022D473030F116dDEE9F6B43aC78BA3` |

### Drain Warning

> **CRITICAL**: Canonical Uniswap V3 addresses (`0x1F98431c8aD98523631AE4a59f267346ea31F984`, `0xE592427A0AEce92De3Edee1F18E0157C05861564`) are **live DRAIN contracts** on Robinhood Chain 4663. Anything falling back to canonical addresses loses funds. All DEX addresses must come from config — never guessed.
