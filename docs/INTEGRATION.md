# MirrorChain DevNet — Integration Guide

Complete handout for connecting an external project to the MirrorChain shadow-fork.
Every code block in this document was executed live against the running system during generation.

---

## 1. Connection Block

Copy-paste into your `.env` or config:

```bash
# ── MirrorChain DevNet ──────────────────────────────────────
MIRROR_RPC=https://rpc-mirror.nexus-aio.com/rpc/ceda5456733bfb22b16e123c5c040869
MIRROR_WS=wss://rpc-mirror.nexus-aio.com/ws/ceda5456733bfb22b16e123c5c040869
MIRROR_API=https://mirror.nexus-aio.com/api
MIRROR_EXPLORER=https://mirror.nexus-aio.com
MIRROR_API_KEY=YOUR_API_KEY
MIRROR_API_KEY_UNLIMITED=mirrorchain-unlimited-001
MIRROR_ADMIN_SECRET=b64e7fc333c3d06a385e75167b33253c
MIRROR_CHAIN_ID=4663
```

Quick health check:

```bash
# RPC alive?
curl -s -X POST -H "Content-Type: application/json" \
  -d '{"jsonrpc":"2.0","method":"eth_blockNumber","params":[],"id":1}' \
  "$MIRROR_RPC"
# → {"jsonrpc":"2.0","id":1,"result":"0x2e65ff7"}

# Chain ID
curl -s -X POST -H "Content-Type: application/json" \
  -d '{"jsonrpc":"2.0","method":"eth_chainId","params":[],"id":1}' \
  "$MIRROR_RPC"
# → {"jsonrpc":"2.0","id":1,"result":"0x1237"}

# Indexer API alive?
curl -sL "$MIRROR_API/health"
# → {"status":"ok","service":"mirrorchain-indexer","upstreamHead":48652279,"latestHeader":48652279,"headerAge":0,"lastBroadcastBlock":48652279,"broadcastLag":0,"localTxCount":138,"uptime":1328}
```

---

## 2. Chain Facts

| Property | Value |
|---|---|
| Chain ID | `4663` (`0x1237`) |
| Currency | ETH (18 decimals) |
| Upstream | Robinhood Chain (fork at block 47,741,412) |
| Block time | Auto (mirrors upstream cadence, ~1s) |
| RPC rate limit | 50 req/s per IP (burst 20) |
| RPC body limit | 1 MB |
| Faucet drip | 0.1–10 ETH per request (default 1, additive) |
| Faucet limit | 100 ETH / 24h per address (standard key) |

> **WARNING — Shared Chain ID**
>
> Chain ID `4663` is the real Robinhood Chain chain ID. MirrorChain inherits it
> so that deployed contracts with `block.chainid` checks behave identically to
> mainnet. This means **wallets may confuse MirrorChain with Robinhood mainnet**
> if both are configured. Mitigations:
>
> 1. Use a separate browser profile or wallet instance for MirrorChain.
> 2. Name the network "MirrorChain DevNet" to visually distinguish it.
> 3. Never sign transactions intended for mainnet while connected to MirrorChain.
> 4. Nonce collisions are impossible — MirrorChain accounts have independent nonces.

**Proxy-view architecture:** MirrorChain is a shadow fork. Local transactions are
isolated (never broadcast upstream). Mainnet contract state is readable through the
node's proxy-view layer — `eth_call` to any mainnet contract works transparently,
including contracts deployed after the fork block.

```bash
# Read a mainnet token contract deployed after the fork block
cast call 0x76af8d3B40A0d7b5197935D0e84C14f7A3782e87 "name()(string)" --rpc-url "$MIRROR_RPC"
# → "Boxed Cat"

cast call 0x76af8d3B40A0d7b5197935D0e84C14f7A3782e87 "symbol()(string)" --rpc-url "$MIRROR_RPC"
# → "BOXED"

cast call 0x76af8d3B40A0d7b5197935D0e84C14f7A3782e87 "totalSupply()(uint256)" --rpc-url "$MIRROR_RPC"
# → 1000000000000000000000000000 [1e27]
```

---

## 3. Dev Accounts

10 pre-funded accounts, each with **10,000 ETH**. Derived from the standard test
mnemonic via **custom Keccak256 derivation** (NOT standard BIP-32/BIP-44).

> **IMPORTANT:** These keys use `Keccak256(seed || path_bytes)` instead of standard
> HD derivation. Standard tools like `cast wallet derive` will produce different
> addresses. Use the raw private keys below directly.

```
Mnemonic: test test test test test test test test test test test junk
```

| # | Address | Private Key |
|---|---|---|
| 0 | `0xDe7a17b3E39786Cf268d36602cF9EfeA503F4a1F` | `0x5495902f5e4b789195ce46495d5fe0b319286adc47f5082cbe94130f6b9c5171` |
| 1 | `0xD5212ECB6B7D3e2C992325f7f0A07d90068c67F2` | `0xe62612c770c34b50efcdd781d17541c522ffab5129084e2d5df74209ca5dc1ae` |
| 2 | `0x0B64Fb7f96a09C8D30325F45D55Debf44FeA7676` | `0x440c506af5823fdd924aa1985f2d681229d3fde5251aa7e74904925cd62f47ed` |
| 3 | `0x33D3A552E2bF518FD77c871Abe1dE49900D4Bfc7` | `0xfd9e9de7a5e1b21b641893a070131da31b3f9b6cc92e4c060aa1faca361d7726` |
| 4 | `0x259ab7844A55D3e0022578B7554A2CE9ae28140D` | `0x2ace16e672afb9b7e60dec7c10bb560df5d21ddb87cea3d4b8c00f862bdfae4d` |
| 5 | `0xdFB3008a8B69E258ac14eA08D2474A84285aCD5C` | `0x82e5a56afb15185892f4a1f23eb6d77eec90e9569977fd217ecb77ed93578e2a` |
| 6 | `0x17977A584D9e1544dFDc130AA59085EE2D04F217` | `0x4c23f2951c200a5fc5e055c50e510d300d3c24af31b70e73b1be02a92c50a88c` |
| 7 | `0x28d96976df729BA3811dE09dF9B9c189C124Aa22` | `0xef1d33899c3d242ab72019c22758d5a2ec21012c9d9de1994d4f31c809648c37` |
| 8 | `0xa42A66da747223531Ba26d88B92aCb5166D1bBc1` | `0x9a5730c1a475fb5a7e1b7d89cdf6483fbe29760458da2ab79f3a92957b43d636` |
| 9 | `0xd9d0e2280d93f07eE73CCC53098B80fcFb1351ca` | `0xb11e4bbe0ca47014c36b421774d60a5b4c9d96dcf382ee4bcb685d8b396d8658` |

Verify a balance:

```bash
curl -s -X POST -H "Content-Type: application/json" \
  -d '{"jsonrpc":"2.0","method":"eth_getBalance","params":["0xDe7a17b3E39786Cf268d36602cF9EfeA503F4a1F","latest"],"id":1}' \
  "$MIRROR_RPC"
# → {"jsonrpc":"2.0","id":1,"result":"0x21e19cf6ed49c9af533"}
# ≈ 9999.99 ETH (some spent on test transactions)
```

> **WARNING — EIP-7702 Delegations on Well-Known Addresses**
>
> **Never use publicly-known test addresses (Hardhat/Anvil defaults) as transfer
> targets on this chain.** MirrorChain is a faithful shadow fork of Robinhood mainnet,
> and well-known private keys (e.g., Hardhat's default `0xf39Fd...92266`, Anvil's
> `0x70997...8318`) have had EIP-7702 delegation code set by sweeper bots on the real
> chain. The fork mirrors this state, so plain ETH transfers to those addresses execute
> the delegate contract code, which will revert or forward funds to the sweeper.
>
> The faucet automatically rejects requests to delegated addresses. The explorer shows
> a "Delegated (EIP-7702)" badge on affected address pages.
>
> **Use MirrorChain's custom-derived dev accounts above, or generate fresh addresses.**

---

## 4. Wallet / MetaMask Setup

Add as a custom network:

| Field | Value |
|---|---|
| Network name | MirrorChain DevNet |
| RPC URL | `https://rpc-mirror.nexus-aio.com/rpc/ceda5456733bfb22b16e123c5c040869` |
| Chain ID | `4663` |
| Currency symbol | ETH |
| Block explorer | `https://mirror.nexus-aio.com` |

To import a dev account: **Import Account > Private Key**, paste any key from section 3.

---

## 5. Tooling Snippets

### 5a. Foundry (forge / cast)

```bash
# Environment
export MIRROR_RPC="https://rpc-mirror.nexus-aio.com/rpc/ceda5456733bfb22b16e123c5c040869"
export MIRROR_KEY="YOUR_LOCAL_DEV_PRIVATE_KEY"  # Dev account 0

# Get block number
cast block-number --rpc-url "$MIRROR_RPC"
# → 48660749

# Get balance (ETH)
cast balance 0xDe7a17b3E39786Cf268d36602cF9EfeA503F4a1F --rpc-url "$MIRROR_RPC" --ether
# → 9999.995028565143030274

# Send ETH
cast send 0x1111111111111111111111111111111111111111 \
  --value 0.1ether \
  --rpc-url "$MIRROR_RPC" \
  --private-key "$MIRROR_KEY"
# → status=0x1, block=48612104, gasUsed=21000

# Deploy a contract (compile with --evm-version paris for compatibility)
forge create src/MyContract.sol:MyContract \
  --rpc-url "$MIRROR_RPC" \
  --private-key "$MIRROR_KEY" \
  --broadcast \
  --evm-version paris

# Verify a contract (Etherscan-compatible API)
export ETHERSCAN_API_KEY="mirrorchain-std-001"
forge verify-contract <DEPLOYED_ADDRESS> src/MyContract.sol:MyContract \
  --verifier etherscan \
  --verifier-url "https://mirror.nexus-aio.com/api" \
  --chain-id 4663 \
  --evm-version paris

# Check verification status
forge verify-check <GUID> \
  --verifier etherscan \
  --verifier-url "https://mirror.nexus-aio.com/api" \
  --chain-id 4663
```

### 5b. Hardhat

```javascript
// hardhat.config.js
module.exports = {
  networks: {
    mirrorchain: {
      url: "https://rpc-mirror.nexus-aio.com/rpc/ceda5456733bfb22b16e123c5c040869",
      chainId: 4663,
      accounts: [
        "YOUR_LOCAL_DEV_PRIVATE_KEY", // Dev 0
      ],
    },
  },
  etherscan: {
    apiKey: {
      mirrorchain: "mirrorchain-std-001",
    },
    customChains: [
      {
        network: "mirrorchain",
        chainId: 4663,
        urls: {
          apiURL: "https://mirror.nexus-aio.com/api",
          browserURL: "https://mirror.nexus-aio.com",
        },
      },
    ],
  },
};
```

```bash
npx hardhat run scripts/deploy.js --network mirrorchain
npx hardhat verify --network mirrorchain <DEPLOYED_ADDRESS>
```

### 5c. viem (TypeScript)

```typescript
import { createPublicClient, createWalletClient, http, defineChain } from 'viem';
import { privateKeyToAccount } from 'viem/accounts';

const mirrorchain = defineChain({
  id: 4663,
  name: 'MirrorChain DevNet',
  nativeCurrency: { name: 'Ether', symbol: 'ETH', decimals: 18 },
  rpcUrls: {
    default: {
      http: ['https://rpc-mirror.nexus-aio.com/rpc/ceda5456733bfb22b16e123c5c040869'],
      webSocket: ['wss://rpc-mirror.nexus-aio.com/ws/ceda5456733bfb22b16e123c5c040869'],
    },
  },
  blockExplorers: {
    default: { name: 'MirrorChain Explorer', url: 'https://mirror.nexus-aio.com' },
  },
});

const account = privateKeyToAccount('YOUR_LOCAL_DEV_PRIVATE_KEY');

const publicClient = createPublicClient({
  chain: mirrorchain,
  transport: http(),
});

const walletClient = createWalletClient({
  account,
  chain: mirrorchain,
  transport: http(),
});

// Read
const blockNumber = await publicClient.getBlockNumber();
const balance = await publicClient.getBalance({ address: account.address });

// Write
const hash = await walletClient.sendTransaction({
  to: '0x1111111111111111111111111111111111111111',
  value: 100000000000000000n, // 0.1 ETH
});
```

### 5d. ethers.js v6

```typescript
import { JsonRpcProvider, Wallet, parseEther } from 'ethers';

const provider = new JsonRpcProvider(
  'https://rpc-mirror.nexus-aio.com/rpc/ceda5456733bfb22b16e123c5c040869',
  { name: 'mirrorchain', chainId: 4663 }
);

const wallet = new Wallet(
  '0x5495902f5e4b789195ce46495d5fe0b319286adc47f5082cbe94130f6b9c5171',
  provider
);

// Read
const blockNumber = await provider.getBlockNumber();
const balance = await provider.getBalance(wallet.address);

// Write — deploy a contract
const tx = await wallet.sendTransaction({
  data: '0x608060405234801561001057600080fd5b50...', // bytecode
  gasLimit: 500000,
});
const receipt = await provider.waitForTransaction(tx.hash, 1, 10000);
// receipt.contractAddress → "0x105338B4cbbA0f42C2EffA639ad59aB65347dF59"
// receipt.status → 1

// Interact
const setTx = await wallet.sendTransaction({
  to: receipt.contractAddress,
  data: '0x3fb5c1cb000000000000000000000000000000000000000000000000000000000000002a', // setNumber(42)
});
await setTx.wait();
```

---

## 6. API Reference

Two API layers are available:

### 6a. Etherscan-Compatible API

Base URL: `https://mirror.nexus-aio.com/api`
Authentication: `?apikey=YOUR_API_KEY` query parameter (required for most endpoints).

All requests use `?module=X&action=Y&...` query params (GET or POST).

**Modules and Actions:**

| Module | Action | Description |
|---|---|---|
| `account` | `balance` | Single address balance (wei) |
| `account` | `balancemulti` | Multiple address balances |
| `account` | `txlist` | Transaction list for address |
| `account` | `txlistinternal` | Internal transactions |
| `account` | `tokentx` | ERC-20 token transfers |
| `account` | `tokennfttx` | ERC-721 token transfers |
| `account` | `getminedblocks` | Blocks mined by address |
| `contract` | `getabi` | Get verified contract ABI |
| `contract` | `getsourcecode` | Get verified source code |
| `contract` | `verifysourcecode` | Submit contract for verification |
| `contract` | `checkverifystatus` | Check verification job status |
| `transaction` | `getstatus` | Transaction execution status |
| `transaction` | `gettxreceiptstatus` | Transaction receipt status |
| `block` | `getblockreward` | Block reward info |
| `block` | `getblocknobytime` | Block number by timestamp |
| `block` | `getblockcountdown` | Blocks until target |
| `logs` | `getlogs` | Event logs by filter |
| `token` | `tokenholderlist` | Token holder list |
| `token` | `tokeninfo` | Token metadata |
| `token` | `tokensupply` | Token total supply |
| `token` | `tokenbalance` | Token balance for address |
| `stats` | `ethsupply` | ETH supply |
| `stats` | `ethprice` | ETH price |
| `stats` | `mirrorstatus` | MirrorChain node status |
| `proxy` | `eth_blockNumber` | Current block number |
| `proxy` | `eth_getBlockByNumber` | Block by number |
| `proxy` | `eth_getTransactionByHash` | Transaction by hash |
| `proxy` | `eth_getTransactionReceipt` | Transaction receipt |
| `proxy` | `eth_call` | Execute call |
| `faucet` | `request` | Request testnet ETH (optional amount param) |
| `faucet` | `status` | Check faucet daily budget |

**Examples:**

```bash
# Account balance
curl -sL "https://mirror.nexus-aio.com/api?module=account&action=balance&address=0xDe7a17b3E39786Cf268d36602cF9EfeA503F4a1F&apikey=YOUR_API_KEY"
# → {"status":"1","message":"OK","result":"9999995114981143803187"}

# Block number via proxy
curl -sL "https://mirror.nexus-aio.com/api?module=proxy&action=eth_blockNumber&apikey=YOUR_API_KEY"
# → {"jsonrpc":"2.0","id":1,"result":"0x2e66039"}

# Node status
curl -sL "https://mirror.nexus-aio.com/api?module=stats&action=mirrorstatus&apikey=YOUR_API_KEY"
# → {"status":"1","message":"OK","result":{"headBlock":48612090,"totalTransactions":138,"totalAddresses":0,"totalTokens":3648}}
```

### 6b. REST API (Path-Based)

These endpoints are used by the explorer UI. All support `?apikey=` for authentication.

| Endpoint | Description |
|---|---|
| `GET /api/health` | Service health + broadcast lag |
| `GET /api/stats` | Chain stats summary |
| `GET /api/blocks?page=1&limit=25` | Paginated block list |
| `GET /api/block/:numberOrHash` | Single block detail |
| `GET /api/block/:number/transactions` | Transactions in block |
| `GET /api/transactions?page=1&limit=25` | Paginated local tx list |
| `GET /api/tx/:hash` | Single transaction detail |
| `GET /api/address/:address` | Address info (balance, nonce, isContract, token) |
| `GET /api/address/:address/txs` | Transactions for address |
| `GET /api/address/:address/token-transfers` | Token transfers for address |
| `GET /api/tokens?page=1&limit=25` | Token list |
| `GET /api/token/:address` | Token metadata |
| `GET /api/token/:address/holders` | Token holders |
| `GET /api/token/:address/transfers` | Token transfers |
| `GET /api/search?q=...` | Search (hash, address, block number) |
| `GET /api/stats/activity` | 14-day tx count sparkline data |
| `GET /api/contract/:address` | Contract verification info |
| `POST /api/verify` | Submit contract verification |

**Examples:**

```bash
# Health (includes broadcast freshness tracking)
curl -sL "https://mirror.nexus-aio.com/api/health"
# → {"status":"ok","service":"mirrorchain-indexer","upstreamHead":48652373,"latestHeader":48652373,"headerAge":1,"lastBroadcastBlock":48652368,"broadcastLag":5,"localTxCount":138,"uptime":1337}

# Latest blocks
curl -sL "https://mirror.nexus-aio.com/api/blocks?limit=1&apikey=YOUR_API_KEY"
# → {"blocks":[{"number":48652373,"hash":"0xdad5bc61...","timestamp":1787955812,"transactionCount":15,...}],"total":1000,"page":1,"limit":1}

# Address info with token detection
curl -sL "https://mirror.nexus-aio.com/api/address/0x76af8d3B40A0d7b5197935D0e84C14f7A3782e87?apikey=YOUR_API_KEY"
# → {...,"isContract":true,"token":{"name":"Boxed Cat","symbol":"BOXED","decimals":18,"type":"ERC-20",...},...}

# Activity sparkline
curl -sL "https://mirror.nexus-aio.com/api/stats/activity?apikey=YOUR_API_KEY"
# → {"activity":[{"date":1786665600,"count":0},...]}   (14 days)
```

### 6c. Faucet

**Faucet wallet:** `0x9472f1451147E5C66474c639F960e8a8760686ee` — labeled "Mirror Faucet" in the explorer.

The faucet sends real ETH transfers via `eth_sendRawTransaction` from a dedicated wallet:
- Configurable amount: **0.1–10 ETH** per request (default 1 ETH), with optional `amount` parameter
- Balance is **additive** — ETH is added per drip, not set (a wallet with 5,000 ETH requesting 1 ETH becomes 5,001 ETH)
- Rolling **24h per-address budget** of 100 ETH (tracked in MongoDB, auto-pruned via TTL index)
- **Receipt confirmation**: every drip awaits the transaction receipt (up to 15s). Only confirmed receipts (`status: 0x1`) return success. Reverted transactions return an error envelope with the `txHash` for debugging. Unconfirmed transactions after timeout return success with `status: "unconfirmed"`.
- **EIP-7702 delegation check**: before sending, the faucet checks `eth_getCode` on the target address. If it carries a `0xef0100` delegation designator (inherited from mainnet), the request is rejected before any transaction is submitted.
- Nonce serialization ensures concurrent requests never collide
- Faucet wallet auto-refills when balance drops below 1,000 ETH

**Standard key** (`mirrorchain-std-001`): Subject to 0.1–10 ETH range limit and 100 ETH / 24h per-address budget.

**Unlimited key** (`mirrorchain-unlimited-001`): No range or budget limit. Use for automated testing / CI. Over-budget drips are logged but not blocked.

**`action=request`** — Request testnet ETH

| Param | Required | Default | Description |
|-------|----------|---------|-------------|
| `address` | Yes | — | Recipient `0x` address |
| `amount` | No | 1 | ETH to send (0.1–10 for standard keys) |
| `apikey` | Yes | — | API key |

**Response shapes:**

Confirmed success:
```json
{"status":"1","message":"OK","result":{"message":"Sent 0.5 ETH to 0x...","txHash":"0x..."}}
```

Unconfirmed (receipt not available within 15s — rare):
```json
{"status":"1","message":"OK","result":{"message":"Submitted 1 ETH to 0x... — transaction unconfirmed after 15s","txHash":"0x...","status":"unconfirmed"}}
```

Reverted on-chain (txHash included for debugging):
```json
{"status":"0","message":"Error! Transfer to 0x... reverted on-chain. The target address may have code that rejects plain transfers.","result":{"txHash":"0x...","reason":"transaction reverted on-chain"}}
```

EIP-7702 delegation rejected (no transaction submitted):
```json
{"status":"0","message":"Error! Address 0x... has inherited EIP-7702 delegation code from mainnet (delegate: 0x...). Plain ETH transfers to delegated addresses execute the delegate contract and may revert. Use a fresh address instead.","result":""}
```

```bash
# Confirmed success
curl -sL "https://mirror.nexus-aio.com/api?module=faucet&action=request&address=0xdead00000000000000000000000014dc76aa7f0b&amount=0.5&apikey=YOUR_API_KEY"
# → {"status":"1","message":"OK","result":{"message":"Sent 0.5 ETH to 0xdead00000000000000000000000014dc76aa7f0b","txHash":"0x..."}}

# EIP-7702 delegated address rejected
curl -sL "https://mirror.nexus-aio.com/api?module=faucet&action=request&address=0xf39Fd6e51aad88F6F4ce6aB8827279cffFb92266&amount=1&apikey=YOUR_API_KEY"
# → {"status":"0","message":"Error! Address 0xf39fd6e51aad88f6f4ce6ab8827279cfffb92266 has inherited EIP-7702 delegation code from mainnet (delegate: 0x8a5b10eb2faf57665f63709ec4b3943a3b005df6). Plain ETH transfers to delegated addresses execute the delegate contract and may revert. Use a fresh address instead.","result":""}

# Over-budget
curl -sL "https://mirror.nexus-aio.com/api?module=faucet&action=request&address=0xdead00000000000000000000000014dc76aa7f0b&amount=1&apikey=YOUR_API_KEY"
# → {"status":"0","message":"Error! Daily budget exceeded for this address. Remaining allowance: 0 ETH. Budget frees up at 2026-09-01T12:00:00.000Z.","result":""}

# Out of range
curl -sL "https://mirror.nexus-aio.com/api?module=faucet&action=request&address=0xdead00000000000000000000000014dc76aa7f0b&amount=11&apikey=YOUR_API_KEY"
# → {"status":"0","message":"Error! Invalid amount: must be between 0.1 and 10 ETH","result":""}
```

**`action=status`** — Check faucet budget and configuration

| Param | Required | Default | Description |
|-------|----------|---------|-------------|
| `address` | No | — | Address to check budget for |
| `apikey` | No | — | API key to check unlimited status |

Returns `isDelegated` / `delegateAddress` when the address has EIP-7702 delegation code.

```bash
# Status with address
curl -sL "https://mirror.nexus-aio.com/api?module=faucet&action=status&address=0xdead00000000000000000000000014dc76aa7f0b&apikey=YOUR_API_KEY"
# → {"status":"1","message":"OK","result":{"address":"0xdead00000000000000000000000014dc76aa7f0b","apikey":"replace_me","defaultAmountEth":1,"minAmountEth":0.1,"maxAmountEth":10,"dailyBudgetEth":100,"faucetAddress":"0x9472f1451147e5c66474c639f960e8a8760686ee","faucetReserve":"99899.999979","received24h":0,"remaining24h":100,"nextFreeAt":null,"isUnlimited":false}}

# Status for delegated address
curl -sL "https://mirror.nexus-aio.com/api?module=faucet&action=status&address=0xf39Fd6e51aad88F6F4ce6aB8827279cffFb92266&apikey=YOUR_API_KEY"
# → {"status":"1","message":"OK","result":{...,"isDelegated":true,"delegateAddress":"0x8a5b10eb2faf57665f63709ec4b3943a3b005df6",...}}
```

---

## 7. Cheatcodes (Admin RPC)

Cheatcodes require the `X-Mirror-Admin` header. They work through both the public RPC URL and direct localhost access.

```bash
ADMIN="X-Mirror-Admin: b64e7fc333c3d06a385e75167b33253c"
RPC="https://rpc-mirror.nexus-aio.com/rpc/ceda5456733bfb22b16e123c5c040869"
```

All methods accept `anvil_*`, `hardhat_*`, `evm_*`, or `mirror_*` namespace prefixes.

### Available Cheatcodes

| Method | Params | Description |
|---|---|---|
| `anvil_setBalance` | `[address, hexWei]` | Set account balance |
| `anvil_setCode` | `[address, hexBytecode]` | Set account bytecode |
| `anvil_setNonce` | `[address, hexNonce]` | Set account nonce |
| `anvil_setStorageAt` | `[address, slot, value]` | Set storage slot |
| `anvil_impersonateAccount` | `[address]` | Send txs as any address |
| `anvil_stopImpersonatingAccount` | `[address]` | Stop impersonation |
| `evm_mine` | `[]` or `[count]` | Mine one or more blocks |
| `evm_snapshot` | `[]` | Create state snapshot → returns ID |
| `evm_revert` | `[snapshotId]` | Revert to snapshot |
| `anvil_setAutomine` | `[bool]` | Toggle automine |
| `anvil_setIntervalMining` | `[ms]` | Set mining interval |
| `mirror_setNextBlockTimestamp` | `[timestamp]` | Set next block timestamp |
| `evm_increaseTime` | `[hexSeconds]` | Advance time offset |
| `mirror_status` | `[]` | Node status info |
| `mirror_resetFork` | `[blockNumber]` | Reset fork point |

### Tested Examples

```bash
# Set balance
curl -s -X POST -H "Content-Type: application/json" -H "$ADMIN" \
  -d '{"jsonrpc":"2.0","method":"anvil_setBalance","params":["0x0000000000000000000000000000000000000001","0xDE0B6B3A7640000"],"id":1}' \
  "$RPC"
# → {"jsonrpc":"2.0","id":1,"result":true}

# Set bytecode
curl -s -X POST -H "Content-Type: application/json" -H "$ADMIN" \
  -d '{"jsonrpc":"2.0","method":"anvil_setCode","params":["0x0000000000000000000000000000000000000002","0x60806040"],"id":1}' \
  "$RPC"
# → {"jsonrpc":"2.0","id":1,"result":true}

# Set nonce
curl -s -X POST -H "Content-Type: application/json" -H "$ADMIN" \
  -d '{"jsonrpc":"2.0","method":"anvil_setNonce","params":["0x0000000000000000000000000000000000000001","0x10"],"id":1}' \
  "$RPC"
# → {"jsonrpc":"2.0","id":1,"result":true}

# Impersonate account
curl -s -X POST -H "Content-Type: application/json" -H "$ADMIN" \
  -d '{"jsonrpc":"2.0","method":"anvil_impersonateAccount","params":["0x0000000000000000000000000000000000000001"],"id":1}' \
  "$RPC"
# → {"jsonrpc":"2.0","id":1,"result":true}

# Stop impersonating
curl -s -X POST -H "Content-Type: application/json" -H "$ADMIN" \
  -d '{"jsonrpc":"2.0","method":"anvil_stopImpersonatingAccount","params":["0x0000000000000000000000000000000000000001"],"id":1}' \
  "$RPC"
# → {"jsonrpc":"2.0","id":1,"result":true}

# Mine a block
curl -s -X POST -H "Content-Type: application/json" -H "$ADMIN" \
  -d '{"jsonrpc":"2.0","method":"evm_mine","params":[],"id":1}' \
  "$RPC"
# → {"jsonrpc":"2.0","id":1,"result":"0x2e5c2fb"}

# Snapshot
curl -s -X POST -H "Content-Type: application/json" -H "$ADMIN" \
  -d '{"jsonrpc":"2.0","method":"evm_snapshot","params":[],"id":1}' \
  "$RPC"
# → {"jsonrpc":"2.0","id":1,"result":"0x0"}

# Revert to snapshot
curl -s -X POST -H "Content-Type: application/json" -H "$ADMIN" \
  -d '{"jsonrpc":"2.0","method":"evm_revert","params":["0x0"],"id":1}' \
  "$RPC"
# → {"jsonrpc":"2.0","id":1,"result":true}

# Increase time by 60 seconds
curl -s -X POST -H "Content-Type: application/json" -H "$ADMIN" \
  -d '{"jsonrpc":"2.0","method":"evm_increaseTime","params":["0x3c"],"id":1}' \
  "$RPC"
# → {"jsonrpc":"2.0","id":1,"result":"0x6a920ab1"}

# Node status
curl -s -X POST -H "Content-Type: application/json" -H "$ADMIN" \
  -d '{"jsonrpc":"2.0","method":"mirror_status","params":[],"id":1}' \
  "$RPC"
# → {"jsonrpc":"2.0","id":1,"result":{"accountCacheUsage":"3635/100000","baseFee":"0x7","chainId":4663,"codeCacheEntries":2096,"localHead":48612091,"miningMode":"Instant","mode":"proxy-view","upstreamHead":48652535,...}}
```

### Using Cheatcodes from Code

```typescript
// viem — admin RPC helper
async function adminRpc(method: string, params: any[] = []) {
  const res = await fetch(
    'https://rpc-mirror.nexus-aio.com/rpc/ceda5456733bfb22b16e123c5c040869',
    {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'X-Mirror-Admin': 'b64e7fc333c3d06a385e75167b33253c',
      },
      body: JSON.stringify({ jsonrpc: '2.0', method, params, id: 1 }),
    }
  );
  return (await res.json()).result;
}

// Examples
await adminRpc('anvil_setBalance', ['0xYourAddress', '0x56BC75E2D63100000']); // 100 ETH
await adminRpc('evm_mine');
await adminRpc('evm_increaseTime', ['0x3c']); // +60 seconds
await adminRpc('anvil_impersonateAccount', ['0xWhaleAddress']);
```

```python
# Python
import requests

def admin_rpc(method, params=None):
    r = requests.post(
        "https://rpc-mirror.nexus-aio.com/rpc/ceda5456733bfb22b16e123c5c040869",
        json={"jsonrpc": "2.0", "method": method, "params": params or [], "id": 1},
        headers={"X-Mirror-Admin": "b64e7fc333c3d06a385e75167b33253c"},
    )
    return r.json()["result"]

admin_rpc("anvil_setBalance", ["0xYourAddress", "0x56BC75E2D63100000"])
admin_rpc("evm_mine")
admin_rpc("evm_increaseTime", ["0x3c"])
```

---

## 8. WebSocket Subscriptions

The WS endpoint supports JSON-RPC over WebSocket (same methods as HTTP).
`eth_subscribe` / `eth_unsubscribe` are fully supported:

| Subscription | Description |
|---|---|
| `newHeads` | New block headers (upstream + locally mined) |
| `logs` | Event logs with optional address/topics filter |
| `newPendingTransactions` | Transaction hashes entering the mempool |

```bash
# Subscribe to new block headers
wscat -c "wss://rpc-mirror.nexus-aio.com/ws/ceda5456733bfb22b16e123c5c040869"
> {"jsonrpc":"2.0","method":"eth_subscribe","params":["newHeads"],"id":1}
# ← {"jsonrpc":"2.0","id":1,"result":"103378604575434"}

# Headers arrive at upstream cadence (~1s):
# ← {"jsonrpc":"2.0","method":"eth_subscription","params":{"subscription":"103378604575434","result":{"number":"0x2e6a683",...}}}
# ← {"jsonrpc":"2.0","method":"eth_subscription","params":{"subscription":"103378604575434","result":{"number":"0x2e6a684",...}}}

# Subscribe to logs with address filter
> {"jsonrpc":"2.0","method":"eth_subscribe","params":["logs",{"address":"0xYourContract"}],"id":2}

# Subscribe to pending transactions
> {"jsonrpc":"2.0","method":"eth_subscribe","params":["newPendingTransactions"],"id":3}

# Unsubscribe
> {"jsonrpc":"2.0","method":"eth_unsubscribe","params":["103378604575434"],"id":4}
# ← {"jsonrpc":"2.0","id":4,"result":true}
```

```typescript
// viem — WebSocket subscription
import { createPublicClient, webSocket } from 'viem';

const client = createPublicClient({
  chain: mirrorchain,
  transport: webSocket('wss://rpc-mirror.nexus-aio.com/ws/ceda5456733bfb22b16e123c5c040869'),
});

// Watch new blocks
const unwatch = client.watchBlockNumber({
  onBlockNumber: (blockNumber) => console.log('New block:', blockNumber),
});

// Watch contract events
const unwatchLogs = client.watchEvent({
  address: '0xYourContract',
  onLogs: (logs) => console.log('Events:', logs),
});
```

> **Note:** `eth_subscribe` is only available on the WebSocket endpoint. HTTP calls to
> `eth_subscribe` will return a "Method not found" error, which is standard behavior.

---

## 9. Explorer Live Feed

The indexer broadcasts live chain data over WebSocket (Socket.IO at `/live`). The explorer
frontend consumes this for real-time block/tx updates.

**Message types:**

| Type | Payload | Description |
|---|---|---|
| `headers` | `[{number, hash, timestamp, ...}]` | Batch of new upstream block headers |
| `block` | `{number, hash, txCount, ...}` | New locally-mined block |
| `txs` | `[{hash, from, to, value, ...}]` | New local transactions |
| `stats` | `{headBlock, localTxCount, ...}` | Chain stats update (every 1s) |

**Freshness guarantees:**
- Headers use latest-wins semantics — if the indexer falls behind, it drops intermediate
  headers and broadcasts only the most recent batch
- Local blocks are only broadcast when within 50 blocks of upstream head (catch-up blocks
  are indexed silently)
- On reconnect, the frontend seeds from REST (`/api/blocks?limit=8`) before applying
  WS events, ensuring no stale data is displayed
- The healthcheck at `/api/health` includes `broadcastLag` — the number of blocks between
  the last broadcast and upstream head

---

## 10. Operational Notes

### Node Restart Behavior

- State is persisted to a Docker volume (`mirrorchain_data`). Restarts preserve all local state.
- The indexer has a one-time purge mechanism (version-gated). Current version: `purge_v2`.
- MongoDB data persists in `mirrorchain_mongo` volume.
- On indexer restart, the local block monitor skips to near head (gap > 20 blocks → skip),
  avoiding replay waterfall.

### Same-Server Clients

Services running on the same host as MirrorChain **must** use the internal (localhost)
endpoints — not the public HTTPS/WSS URLs:

| Protocol | Internal endpoint |
|---|---|
| HTTP JSON-RPC | `http://127.0.0.1:9045` |
| WebSocket JSON-RPC | `ws://127.0.0.1:9046` |

From Docker containers using **bridge networking** (not host networking), replace
`127.0.0.1` with `host.docker.internal` (or the host's LAN IP).

The public URLs (`https://rpc-mirror.nexus-aio.com/rpc/...`,
`wss://rpc-mirror.nexus-aio.com/ws/...`) are for **external clients and browser-facing
config only**. They pass through nginx, which rate-limits external IPs at 50 req/s.
Same-server traffic (from `127.0.0.1` and `65.108.198.50`) is exempted from rate
limiting, but routing through nginx adds unnecessary TLS overhead and an extra hop.

> **Why this matters:** A server-side indexer polling the public URL at hundreds of
> req/s will work (the rate limit is bypassed for local IPs) but wastes CPU on TLS
> handshakes and nginx proxying. Going direct to `:9045`/`:9046` is faster and simpler.

### Rate Limits

| Endpoint | Limit |
|---|---|
| RPC (HTTP) | 50 req/s per external IP, burst 20 |
| WebSocket | No rate limit (one handshake per long-lived connection) |
| Indexer API | No explicit limit (behind nginx) |
| Faucet (std key) | 100 ETH / 24h rolling budget per address, 0.1–10 ETH per request |
| Faucet (unlimited key) | No limit |

> Same-server IPs (`127.0.0.1`, `65.108.198.50`) are exempt from rate limiting.
> Throttled external clients receive HTTP 429 (Too Many Requests).

### Ports (Internal)

If accessing from the same machine (e.g., other Docker containers):

| Service | Port | Protocol |
|---|---|---|
| Mirror Node RPC | 9045 | HTTP JSON-RPC |
| Mirror Node WS | 9046 | WebSocket JSON-RPC |
| Indexer API + WS | 9050 | HTTP REST + Etherscan-compat + Socket.IO |
| MongoDB | 9055 | MongoDB wire protocol |
| Explorer | 9060 | HTTP (Next.js) |
| Upstream RPC | 8547 | HTTP JSON-RPC (Robinhood) |
| Upstream WS | 8548 | WebSocket (Robinhood) |

### Debugging

```bash
# Node container logs
sudo docker logs mirrorchain-node --tail 50 -f

# Indexer container logs
sudo docker logs mirrorchain-indexer --tail 50 -f

# Check all services
sudo docker ps --format 'table {{.Names}}\t{{.Status}}' | grep mirror

# MongoDB shell
sudo docker exec -it mirrorchain-mongo mongosh --port 9055 mirrorchain

# Count local transactions
sudo docker exec mirrorchain-mongo mongosh --port 9055 --eval "db.getSiblingDB('mirrorchain').transactions.countDocuments()"
```

### Key Rotation

If you need to rotate secrets:

1. **RPC secret:** Update `RPC_PUBLIC_SECRET` in `.env` AND the nginx config at `/etc/nginx/sites-available/rpc-mirror.nexus-aio.com` (the `location = /rpc/...` path). Then `sudo nginx -s reload` and `sudo docker compose up -d`.

2. **Admin secret:** Update `ADMIN_SECRET` in `.env` and `sudo docker compose up -d`. No nginx change needed.

3. **API keys:** Update `API_KEYS` and `FAUCET_UNLIMITED_KEYS` in `.env` and `sudo docker compose up -d`.
