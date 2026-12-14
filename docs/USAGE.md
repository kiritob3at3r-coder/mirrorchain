# MirrorChain DevNet — Usage Guide

## Connection Details

### Local URLs (from host machine)

| Service | URL |
|---------|-----|
| HTTP JSON-RPC | `http://127.0.0.1:9045` |
| WebSocket RPC | `ws://127.0.0.1:9046` |
| Indexer API | `http://127.0.0.1:9050/api/` |
| Explorer UI | `http://127.0.0.1:9060` |
| MongoDB | `mongodb://127.0.0.1:9055` (localhost only) |

### Public URLs (via nginx reverse proxy)

| Service | URL |
|---------|-----|
| Explorer | `https://mirror.nexus-aio.com` |
| Indexer API | `https://mirror.nexus-aio.com/api/` |
| HTTP RPC | `https://rpc-mirror.nexus-aio.com/rpc/<RPC_PUBLIC_SECRET>` |
| WebSocket RPC | `wss://rpc-mirror.nexus-aio.com/ws/<RPC_PUBLIC_SECRET>` |

The public RPC endpoints require a path secret (`RPC_PUBLIC_SECRET` from `.env`). Requests without the correct path receive 403. Rate limited to 50 req/s per IP.

### Chain Parameters

| Parameter | Value |
|-----------|-------|
| Chain ID | `946630` (configurable via `CHAIN_ID_OVERRIDE` in `.env`) |
| Currency Symbol | ETH |
| Block Gas Limit | 1,125,899,906,842,624 (intentionally large for dev) |
| Fork Source | Robinhood Chain at block `46844368` |

---

## MetaMask Setup

1. Open MetaMask → **Settings → Networks → Add Network**
2. Fill in:
   - **Network Name**: MirrorChain DevNet
   - **RPC URL**: `https://rpc-mirror.nexus-aio.com/rpc/<RPC_PUBLIC_SECRET>` (or `http://127.0.0.1:9045` for local)
   - **Chain ID**: `946630`
   - **Currency Symbol**: `ETH`
   - **Block Explorer URL**: `https://mirror.nexus-aio.com` (or `http://127.0.0.1:9060`)
3. Click **Save**
4. Visit the [Faucet](https://mirror.nexus-aio.com/faucet) to get 100 test ETH

### Import a Dev Account

The node generates 10 deterministic dev accounts from the standard test mnemonic:

```
test test test test test test test test test test test junk
```

Each is funded with 10,000 ETH at startup. **Important**: The node uses a custom key derivation (`Keccak256(BIP39_seed || path_string)`) rather than standard BIP-32, so MetaMask's built-in mnemonic import will produce different addresses. To import:

1. **Import Account → Enter private key** (not "Import from mnemonic")
2. Use the private key for account #0 — retrieve via RPC or derive using the node's algorithm

List all dev accounts via RPC:
```bash
curl -s http://127.0.0.1:9045 \
  -H 'Content-Type: application/json' \
  -d '{"jsonrpc":"2.0","id":1,"method":"eth_accounts","params":[]}' | jq .result
```

---

## Code Snippets

### Foundry (forge/cast)

```bash
# Set RPC
export ETH_RPC_URL=http://127.0.0.1:9045

# Get block number
cast block-number

# Get balance
cast balance 0xYourAddress

# Send ETH (from dev account)
cast send --private-key $DEV_PRIVATE_KEY \
  0xRecipient \
  --value 1ether

# Deploy a contract
forge create src/MyContract.sol:MyContract \
  --rpc-url $ETH_RPC_URL \
  --private-key $DEV_PRIVATE_KEY

# Call a contract
cast call 0xContractAddress "balanceOf(address)" 0xYourAddress

# Use cheatcodes (requires admin header — cast doesn't support custom headers,
# use curl for cheatcodes or connect from localhost which bypasses auth)
```

### Hardhat

```javascript
// hardhat.config.js
module.exports = {
  networks: {
    mirror: {
      url: "http://127.0.0.1:9045",
      chainId: 946630,
      accounts: {
        mnemonic: "replace_me",
      },
    },
  },
};
```

```bash
npx hardhat run scripts/deploy.js --network mirror
```

### viem

```typescript
import { createPublicClient, createWalletClient, http } from 'viem';
import { defineChain } from 'viem/chains';
import { mnemonicToAccount } from 'viem/accounts';

const mirrorChain = defineChain({
  id: 946630,
  name: 'MirrorChain DevNet',
  nativeCurrency: { name: 'Ether', symbol: 'ETH', decimals: 18 },
  rpcUrls: {
    default: { http: ['http://127.0.0.1:9045'], webSocket: ['ws://127.0.0.1:9046'] },
  },
  blockExplorers: {
    default: { name: 'Mirror Explorer', url: 'http://127.0.0.1:9060' },
  },
});

const publicClient = createPublicClient({ chain: mirrorChain, transport: http() });
const account = mnemonicToAccount('test test test test test test test test test test test junk');
const walletClient = createWalletClient({ chain: mirrorChain, transport: http(), account });

// Get block number
const blockNumber = await publicClient.getBlockNumber();

// Send transaction
const hash = await walletClient.sendTransaction({
  to: '0xRecipient',
  value: 1000000000000000000n, // 1 ETH
});
```

### ethers.js v6

```typescript
import { JsonRpcProvider, Wallet } from 'ethers';

const provider = new JsonRpcProvider('http://127.0.0.1:9045', 946630);
const wallet = Wallet.fromPhrase(
  'test test test test test test test test test test test junk',
  provider
);

// Get block number
const blockNumber = await provider.getBlockNumber();

// Send ETH
const tx = await wallet.sendTransaction({
  to: '0xRecipient',
  value: 1000000000000000000n,
});
await tx.wait();
```

---

## Faucet

### Web UI

Visit `/faucet` in the explorer ([mirror.nexus-aio.com/faucet](https://mirror.nexus-aio.com/faucet)):
1. Enter an Ethereum address
2. Click **Request 100 ETH**
3. Rate limited to 1 request per address per hour

The faucet calls `anvil_setBalance` server-side — the admin secret is never exposed to the browser.

### CLI Equivalent

```bash
curl -s http://127.0.0.1:9045 \
  -H 'Content-Type: application/json' \
  -H 'X-Mirror-Admin: <ADMIN_SECRET>' \
  -d '{
    "jsonrpc": "2.0",
    "id": 1,
    "method": "anvil_setBalance",
    "params": ["0xYourAddress", "0x56BC75E2D63100000"]
  }' | jq .
```

`0x56BC75E2D63100000` = 100 ETH in wei. You can set any balance — use `0x21E19E0C9BAB2400000` for 10,000 ETH.

---

## Cheatcodes

All cheatcode methods require the `X-Mirror-Admin` header (or localhost access):

```
X-Mirror-Admin: <ADMIN_SECRET>
```

### Set Balance

```bash
curl -s http://127.0.0.1:9045 \
  -H 'Content-Type: application/json' \
  -H 'X-Mirror-Admin: <ADMIN_SECRET>' \
  -d '{
    "jsonrpc": "2.0", "id": 1,
    "method": "anvil_setBalance",
    "params": ["0xAddress", "0xDE0B6B3A7640000"]
  }'
```

### Impersonate Account

Execute transactions as any address without its private key:

```bash
# Start impersonating
curl -s http://127.0.0.1:9045 \
  -H 'Content-Type: application/json' \
  -H 'X-Mirror-Admin: <ADMIN_SECRET>' \
  -d '{
    "jsonrpc": "2.0", "id": 1,
    "method": "anvil_impersonateAccount",
    "params": ["0xWhaleAddress"]
  }'

# Send tx as the impersonated account (eth_sendTransaction, not sendRawTransaction)
curl -s http://127.0.0.1:9045 \
  -H 'Content-Type: application/json' \
  -d '{
    "jsonrpc": "2.0", "id": 1,
    "method": "eth_sendTransaction",
    "params": [{"from": "0xWhaleAddress", "to": "0xRecipient", "value": "0xDE0B6B3A7640000"}]
  }'

# Stop impersonating
curl -s http://127.0.0.1:9045 \
  -H 'Content-Type: application/json' \
  -H 'X-Mirror-Admin: <ADMIN_SECRET>' \
  -d '{
    "jsonrpc": "2.0", "id": 1,
    "method": "anvil_stopImpersonatingAccount",
    "params": ["0xWhaleAddress"]
  }'
```

### Snapshot & Revert

```bash
# Create snapshot — returns snapshot ID
curl -s http://127.0.0.1:9045 \
  -H 'Content-Type: application/json' \
  -H 'X-Mirror-Admin: <ADMIN_SECRET>' \
  -d '{"jsonrpc":"2.0","id":1,"method":"evm_snapshot","params":[]}' | jq .result

# Revert to snapshot — restores all state to that point
curl -s http://127.0.0.1:9045 \
  -H 'Content-Type: application/json' \
  -H 'X-Mirror-Admin: <ADMIN_SECRET>' \
  -d '{"jsonrpc":"2.0","id":1,"method":"evm_revert","params":["0x1"]}'
```

Snapshot captures full account state, storage, and block height. Revert rolls back everything including the mempool.

### Time Travel

```bash
# Set next block timestamp to a specific Unix time
curl -s http://127.0.0.1:9045 \
  -H 'Content-Type: application/json' \
  -H 'X-Mirror-Admin: <ADMIN_SECRET>' \
  -d '{
    "jsonrpc": "2.0", "id": 1,
    "method": "evm_setNextBlockTimestamp",
    "params": ["0x66000000"]
  }'

# Advance time by N seconds
curl -s http://127.0.0.1:9045 \
  -H 'Content-Type: application/json' \
  -H 'X-Mirror-Admin: <ADMIN_SECRET>' \
  -d '{
    "jsonrpc": "2.0", "id": 1,
    "method": "evm_increaseTime",
    "params": ["0xe10"]
  }'
```

### Mine Blocks

```bash
# Mine 5 blocks instantly
curl -s http://127.0.0.1:9045 \
  -H 'Content-Type: application/json' \
  -H 'X-Mirror-Admin: <ADMIN_SECRET>' \
  -d '{"jsonrpc":"2.0","id":1,"method":"anvil_mine","params":["0x5"]}'

# Toggle automine (instant mining on tx submission)
curl -s http://127.0.0.1:9045 \
  -H 'Content-Type: application/json' \
  -H 'X-Mirror-Admin: <ADMIN_SECRET>' \
  -d '{"jsonrpc":"2.0","id":1,"method":"evm_setAutomine","params":[true]}'

# Set interval mining (one block every N seconds)
curl -s http://127.0.0.1:9045 \
  -H 'Content-Type: application/json' \
  -H 'X-Mirror-Admin: <ADMIN_SECRET>' \
  -d '{"jsonrpc":"2.0","id":1,"method":"evm_setIntervalMining","params":[5]}'
```

### Set Code / Storage / Nonce

```bash
# Deploy bytecode at an address
curl -s http://127.0.0.1:9045 \
  -H 'Content-Type: application/json' \
  -H 'X-Mirror-Admin: <ADMIN_SECRET>' \
  -d '{
    "jsonrpc": "2.0", "id": 1,
    "method": "anvil_setCode",
    "params": ["0xAddress", "0x608060405234..."]
  }'

# Set a storage slot
curl -s http://127.0.0.1:9045 \
  -H 'Content-Type: application/json' \
  -H 'X-Mirror-Admin: <ADMIN_SECRET>' \
  -d '{
    "jsonrpc": "2.0", "id": 1,
    "method": "anvil_setStorageAt",
    "params": ["0xContract", "0x0", "0x0000...0001"]
  }'

# Set nonce
curl -s http://127.0.0.1:9045 \
  -H 'Content-Type: application/json' \
  -H 'X-Mirror-Admin: <ADMIN_SECRET>' \
  -d '{
    "jsonrpc": "2.0", "id": 1,
    "method": "anvil_setNonce",
    "params": ["0xAddress", "0x5"]
  }'
```

### Chain Status

```bash
curl -s http://127.0.0.1:9045 \
  -H 'Content-Type: application/json' \
  -H 'X-Mirror-Admin: <ADMIN_SECRET>' \
  -d '{"jsonrpc":"2.0","id":1,"method":"mirror_status","params":[]}' | jq .result
```

Returns: `headBlock`, `upstreamHead`, `lagBlocks`, `lagSeconds`, `miningMode`, `chainId`, `forkBlock`, `divergenceCount`.

---

## Deploying & Verifying Contracts

### Deploy with Foundry

```bash
forge create src/MyToken.sol:MyToken \
  --rpc-url http://127.0.0.1:9045 \
  --private-key $DEV_PRIVATE_KEY \
  --constructor-args "MyToken" "MTK" 18
```

### Deploy with Hardhat

```bash
npx hardhat run scripts/deploy.js --network mirror
```

### Verify in Explorer

After deployment, verify source code via the indexer API:

```bash
curl -s http://127.0.0.1:9050/api/verify \
  -H 'Content-Type: application/json' \
  -d '{
    "address": "0xDeployedContractAddress",
    "source": "// SPDX-License-Identifier: MIT\npragma solidity ^0.8.19;\n...",
    "compilerVersion": "0.8.19",
    "optimizationRuns": 200,
    "contractName": "MyToken"
  }'
```

The verifier compiles the source with solc, compares bytecode against the deployed contract (stripping constructor args and metadata hash), and stores the verified ABI + source in the explorer.

Once verified, the contract's address page in the explorer shows a **Contract** tab with the source code and ABI.

---

## Runbook

### Start All Services

```bash
cd /home/arisedev/mirrorChainDevNet
sudo docker compose -p mirrorchain up -d
```

Services start in dependency order: `mongo` → `node` → `indexer` → `explorer`.

### Stop All Services

```bash
sudo docker compose -p mirrorchain down
```

State is preserved in Docker volumes (`mirrorchain_data`, `mirrorchain_mongo`). Services resume from where they left off on restart.

### Restart a Single Service

```bash
sudo docker compose -p mirrorchain restart node    # or indexer, explorer, mongo
```

### Rebuild After Code Changes

```bash
# Rebuild specific service(s)
sudo docker compose -p mirrorchain build node
sudo docker compose -p mirrorchain up -d node

# Force rebuild (no cache)
sudo docker compose -p mirrorchain build --no-cache explorer
sudo docker compose -p mirrorchain up -d explorer
```

### View Logs

```bash
# All services
sudo docker compose -p mirrorchain logs -f

# Specific service, last 100 lines
sudo docker compose -p mirrorchain logs -f --tail 100 node
sudo docker compose -p mirrorchain logs -f --tail 100 indexer
sudo docker compose -p mirrorchain logs -f --tail 100 explorer
```

### Re-Fork to Current Head

To re-fork from a new upstream block number:

1. Stop the node: `sudo docker compose -p mirrorchain stop node`
2. Edit `.env` — update `FORK_BLOCK` to the new block number
3. Clear state: `sudo docker volume rm mirrorchain_data`
4. Clear indexer data: connect to mongo and drop the `mirrorchain` database, or remove the mongo volume too
5. Restart: `sudo docker compose -p mirrorchain up -d`

### Backup

```bash
# Backup RocksDB + MongoDB volumes
sudo docker run --rm -v mirrorchain_data:/data -v $(pwd)/backup:/backup \
  alpine tar czf /backup/mirrorchain_data_$(date +%Y%m%d).tar.gz -C /data .

sudo docker run --rm -v mirrorchain_mongo:/data -v $(pwd)/backup:/backup \
  alpine tar czf /backup/mirrorchain_mongo_$(date +%Y%m%d).tar.gz -C /data .
```

### Restore from Backup

```bash
sudo docker compose -p mirrorchain down
sudo docker volume rm mirrorchain_data mirrorchain_mongo

sudo docker volume create mirrorchain_data
sudo docker volume create mirrorchain_mongo

sudo docker run --rm -v mirrorchain_data:/data -v $(pwd)/backup:/backup \
  alpine tar xzf /backup/mirrorchain_data_YYYYMMDD.tar.gz -C /data

sudo docker run --rm -v mirrorchain_mongo:/data -v $(pwd)/backup:/backup \
  alpine tar xzf /backup/mirrorchain_mongo_YYYYMMDD.tar.gz -C /data

sudo docker compose -p mirrorchain up -d
```

---

## Troubleshooting

| Symptom | Cause | Fix |
|---------|-------|-----|
| Explorer shows "Mainnet (live)" on all blocks | Normal — only locally-submitted txs produce "Local" blocks | Send a tx via the mirror RPC to see it badged "local" |
| Mongo stays small despite chain activity | Expected — indexer only stores local txs; mainnet data is passthrough | This is the correct behavior since Aug 2026 |
| `ExcessBlobGasNotSet` panic | revm PRAGUE spec requires blob gas fields | Already fixed — `BlobExcessGasAndPrice::new_with_spec()` is set in block env |
| `eth_blockNumber` returns 0 | Node hasn't synced from upstream yet | Wait for canonical lane to catch up; check logs for WS connection |
| Cheatcode returns "Method not found" | Missing admin auth header | Add `-H 'X-Mirror-Admin: <ADMIN_SECRET>'` to request |
| Cheatcode returns 403 | Wrong admin secret | Check `ADMIN_SECRET` in `.env` matches header value |
| Explorer shows stale data | Indexer not polling | Check indexer logs; verify node health at `http://127.0.0.1:9045` |
| Explorer WS not connecting | Indexer WS not running | Verify indexer is up; check `NEXT_PUBLIC_INDEXER_WS` env var |
| Transactions show "diverged" | Normal for shadow fork | Expected — upstream txs may fail replay due to state divergence |
| `LackOfFundForMaxFee` on send | Account has 0 balance | Fund via faucet or `anvil_setBalance` cheatcode |
| High `lagBlocks` in status | Canonical lane catching up | Normal after restart; node replays blocks sequentially |
| MongoDB connection refused | Mongo not running or wrong port | `sudo docker compose -p mirrorchain up -d mongo`; check port 9055 |
| Port already in use | Another service on same port | `sudo lsof -i :PORT` to find and stop conflicting process |
| Node OOM | RocksDB + DashMap memory | Increase container memory limit in docker-compose.yml |
| WS disconnect / reconnect loop | Upstream node unstable | Check upstream Robinhood node at `:8548`; exponential backoff handles this |
| Faucet says "not configured" | `ADMIN_SECRET` not set in explorer env | Add `ADMIN_SECRET` env var to explorer service in docker-compose.yml |
| Faucet rate limited | 1 drip per address per hour | Wait for the cooldown or use CLI `anvil_setBalance` directly |
| Build fails with stale cache | Docker layer caching | `sudo docker compose -p mirrorchain build --no-cache <service>` |
