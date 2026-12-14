# MirrorChain DevNet — Indexer API Reference

Base URL: `http://127.0.0.1:9050` (local) or `https://mirror.nexus-aio.com` (public via nginx)

All endpoints return JSON. The indexer uses a **local-only indexing model** with **mainnet passthrough**: only transactions submitted through the mirror RPC are stored in MongoDB. Mainnet data is fetched on-demand from the upstream RPC.

---

## Health & Stats

### `GET /api/health`

Health check used by Docker Compose and monitoring.

**Response** (200 = healthy, 503 = unhealthy):
```json
{
  "status": "ok",
  "service": "mirrorchain-indexer",
  "upstreamHead": 47872500,
  "latestHeader": 47872500,
  "headerAge": 3,
  "localTxCount": 1,
  "uptime": 3600
}
```

Healthy when `headerAge` < 60 seconds.

### `GET /api/stats`

Dashboard statistics for the explorer homepage.

```json
{
  "headBlock": 47872500,
  "headBlockHash": "0xabc...",
  "gasPrice": 1000000000,
  "blockTime": 1000,
  "totalTransactions": 1,
  "localTxCount": 1,
  "totalAddresses": 0,
  "totalTokens": 5000,
  "nodeHead": 47872500,
  "upstreamHead": 47872500
}
```

`totalTransactions` / `localTxCount` only count locally-indexed transactions.

---

## Blocks

### `GET /api/blocks?page=1&limit=25`

Returns rolling block headers (capped at ~1000) merged with local blocks.

| Param | Default | Max | Description |
|-------|---------|-----|-------------|
| page | 1 | — | Page number |
| limit | 25 | 100 | Results per page |

```json
{
  "blocks": [
    {
      "number": 47872500,
      "hash": "0x...",
      "parentHash": "0x...",
      "timestamp": 1724800000,
      "transactionCount": 42,
      "gasUsed": 15000000,
      "gasLimit": 30000000,
      "baseFeePerGas": 1000000000,
      "miner": "0x...",
      "size": 45000,
      "isLocal": false
    }
  ],
  "total": 500,
  "page": 1,
  "limit": 25
}
```

Local blocks (`isLocal: true`) are interleaved with mainnet headers, sorted desc by number.

### `GET /api/block/:numberOrHash`

Single block details. **Passthrough**: checks local DB first, falls back to upstream RPC.

- By number: `/api/block/47872500`
- By hash: `/api/block/0xabc...` (66-char hex)

```json
{
  "number": 47872500,
  "hash": "0x...",
  "parentHash": "0x...",
  "timestamp": 1724800000,
  "gasUsed": 15000000,
  "gasLimit": 30000000,
  "baseFeePerGas": 1000000000,
  "miner": "0x...",
  "transactionCount": 42,
  "size": 45000,
  "stateRoot": "0x...",
  "extraData": "0x...",
  "nonce": "0x...",
  "isLocal": false
}
```

`isLocal: true` for blocks produced by `mine_block()`, `false` for passthrough.

### `GET /api/block/:numberOrHash/transactions`

Transactions in a block. Local blocks return full indexed data; mainnet blocks passthrough from upstream.

```json
{
  "transactions": [
    {
      "hash": "0x...",
      "blockNumber": 47872500,
      "from": "0x...",
      "to": "0x...",
      "value": "0xde0b6b3a7640000",
      "gas": 21000,
      "gasPrice": "0x3b9aca00",
      "nonce": 0,
      "input": "0x",
      "type": 2,
      "isLocal": false
    }
  ]
}
```

---

## Transactions

### `GET /api/transactions?page=1&limit=25&block=N`

**Local transactions only.** Returns transactions submitted through the mirror RPC.

| Param | Default | Description |
|-------|---------|-------------|
| page | 1 | Page number |
| limit | 25 | Results per page (max 100) |
| block | — | Filter by block number |

```json
{
  "transactions": [...],
  "total": 1,
  "page": 1,
  "limit": 25
}
```

### `GET /api/tx/:hash`

Single transaction details. **Passthrough**: checks local DB first, falls back to upstream RPC.

**Local response** (full data):
```json
{
  "transaction": { "hash": "0x...", "isLocal": true, ... },
  "receipt": { "status": true, "gasUsed": 21000, ... },
  "logs": [...],
  "tokenTransfers": [...]
}
```

**Passthrough response** (mainnet tx, no token transfer decoding):
```json
{
  "transaction": { "hash": "0x...", "isLocal": false, ... },
  "receipt": { "status": true, "gasUsed": 21000, ... },
  "logs": [...],
  "tokenTransfers": []
}
```

---

## Addresses

### `GET /api/address/:address`

Address overview. Balance and code fetched live from the mirror node RPC; transaction count from local DB only.

```json
{
  "address": "0x...",
  "balance": "0x21e19e0c9bab2400000",
  "isContract": true,
  "code": "0x608060...",
  "txCount": 0,
  "holdings": [],
  "contract": null
}
```

`contract` is populated only if the contract has been verified via `/api/verify`.

### `GET /api/address/:address/txs?page=1&limit=25`

**Local transactions only** involving this address (as sender or receiver).

### `GET /api/address/:address/token-transfers?page=1&limit=25`

**Local token transfers only** involving this address.

### `GET /api/address/:address/internal-txs?page=1&limit=25`

**Local internal transactions only** (from `debug_traceTransaction`) involving this address.

---

## Tokens

### `GET /api/tokens?page=1&limit=25`

List all known tokens. Tokens are discovered from Transfer events in locally-indexed blocks.

### `GET /api/token/:address`

Token metadata (name, symbol, decimals, totalSupply) + transfer list.

### `GET /api/token/:address/transfers?page=1&limit=25`

Token transfer history (**local only**).

---

## Search

### `GET /api/search?q=<query>`

Searches blocks, transactions, and addresses. Accepts:
- Block number → redirects to block
- Transaction hash (0x + 64 hex) → redirects to tx
- Address (0x + 40 hex) → redirects to address
- Other strings → searches tokens by name/symbol

---

## Contract Verification

### `POST /api/verify`

Verify contract source code against deployed bytecode.

**Request body:**
```json
{
  "address": "0xDeployedContractAddress",
  "source": "// SPDX-License-Identifier: MIT\npragma solidity ^0.8.19;\n...",
  "compilerVersion": "0.8.19",
  "optimizationRuns": 200,
  "contractName": "MyToken"
}
```

Compiles with solc, strips constructor args and metadata hash, compares against deployed bytecode. On match, stores verified ABI + source.

---

## WebSocket

Connect to `ws://127.0.0.1:9050/live` (or `wss://mirror.nexus-aio.com/live` via nginx).

### Broadcast Messages (all clients)

| Type | Frequency | Payload |
|------|-----------|---------|
| `headers` | Every 1 second | `{ type: 'headers', data: [header, ...] }` — batched upstream block headers |
| `block` | Immediate | `{ type: 'block', data: blockDoc }` — local block with `isLocal: true` |
| `txs` | Immediate | `{ type: 'txs', data: [txDoc, ...] }` — local transactions |
| `stats` | On local block | `{ type: 'stats', data: { headBlock, localTxCount } }` |

### Subscriptions (per client)

Send JSON to subscribe:
```json
{ "subscribe": "address", "value": "0xabc..." }
{ "subscribe": "tx", "value": "0xdef..." }
```

Unsubscribe:
```json
{ "unsubscribe": "address", "value": "0xabc..." }
{ "unsubscribe": "tx", "value": "0xdef..." }
```

Subscribed clients receive targeted `addressTx` or `txUpdate` messages when relevant local activity occurs.

---

## Faucet

The faucet awaits transaction receipt confirmation (up to 15s). Only confirmed receipts return success. Addresses with EIP-7702 delegation code are rejected before any transaction is submitted.

### `GET /api?module=faucet&action=request`

Request testnet ETH from the faucet wallet.

| Param | Required | Default | Description |
|-------|----------|---------|-------------|
| `address` | Yes | — | Recipient `0x` address |
| `amount` | No | 1 | ETH to send (0.1–10 for standard keys) |
| `apikey` | Yes | — | Valid API key |

**Confirmed success:**
```json
{
  "status": "1",
  "message": "OK",
  "result": {
    "message": "Sent 0.5 ETH to 0xdead00000000000000000000000014dc76aa7f0b",
    "txHash": "0x..."
  }
}
```

**Unconfirmed** (receipt not available within 15s timeout — rare):
```json
{
  "status": "1",
  "message": "OK",
  "result": {
    "message": "Submitted 1 ETH to 0x... — transaction unconfirmed after 15s",
    "txHash": "0x...",
    "status": "unconfirmed"
  }
}
```

**Reverted on-chain** (txHash included for debugging):
```json
{
  "status": "0",
  "message": "Error! Transfer to 0x... reverted on-chain. The target address may have code that rejects plain transfers.",
  "result": {
    "txHash": "0x...",
    "reason": "transaction reverted on-chain"
  }
}
```

**EIP-7702 delegation rejected** (no transaction submitted):
```json
{
  "status": "0",
  "message": "Error! Address 0x... has inherited EIP-7702 delegation code from mainnet (delegate: 0x...). Plain ETH transfers to delegated addresses execute the delegate contract and may revert. Use a fresh address instead.",
  "result": ""
}
```

**Over-budget:**
```json
{
  "status": "0",
  "message": "Error! Daily budget exceeded for this address. Remaining allowance: 0 ETH. Budget frees up at 2026-09-01T12:00:00.000Z.",
  "result": ""
}
```

**Out of range:**
```json
{
  "status": "0",
  "message": "Error! Invalid amount: must be between 0.1 and 10 ETH",
  "result": ""
}
```

### `GET /api?module=faucet&action=status`

Check faucet configuration and per-address daily budget usage.

| Param | Required | Default | Description |
|-------|----------|---------|-------------|
| `address` | No | — | Address to check budget for |
| `apikey` | No | — | API key to check unlimited status |

**Response:**
```json
{
  "status": "1",
  "message": "OK",
  "result": {
    "address": "0xdead00000000000000000000000014dc76aa7f0b",
    "apikey": "replace_me",
    "defaultAmountEth": 1,
    "minAmountEth": 0.1,
    "maxAmountEth": 10,
    "dailyBudgetEth": 100,
    "received24h": 5.5,
    "remaining24h": 94.5,
    "nextFreeAt": "2026-09-01T12:00:00.000Z",
    "faucetAddress": "0x9472f1451147e5c66474c639f960e8a8760686ee",
    "faucetReserve": "99899.999979",
    "isUnlimited": false
  }
}
```

Fields when `address` is provided: `received24h` (sum of drips in last 24h), `remaining24h` (100 - received24h), `nextFreeAt` (ISO timestamp when oldest drip expires from budget window, `null` if no drips).

When the address carries EIP-7702 delegation code, the response includes `isDelegated: true` and `delegateAddress`.

---

## Etherscan-Compatible API

The indexer also exposes an Etherscan-compatible API at `/api?module=...&action=...` for tool compatibility (e.g., Hardhat verification). See `indexer/src/etherscan.js` for supported methods.
