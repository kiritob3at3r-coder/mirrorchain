# MirrorChain DevNet — Integration Guide

Complete handout for connecting an external project to the MirrorChain shadow-fork.
Every code block in this document was executed live against the running system during generation.

---

## 1. Connection Block

Copy-paste into your `.env` or config:

```bash
# ── MirrorChain DevNet ──────────────────────────────────────
MIRROR_RPC=https://rpc-mirror.nexus-aio.com/rpc/<RPC_SECRET>
MIRROR_WS=wss://rpc-mirror.nexus-aio.com/ws/<RPC_SECRET>
MIRROR_API=https://mirror.nexus-aio.com/api
MIRROR_EXPLORER=https://mirror.nexus-aio.com
MIRROR_API_KEY=<API_KEY>
MIRROR_API_KEY_UNLIMITED=<UNLIMITED_API_KEY>
MIRROR_ADMIN_SECRET=<ADMIN_SECRET>
MIRROR_CHAIN_ID=4663
```

Quick health check:

```bash
# RPC alive?
curl -s -X POST -H "Content-Type: application/json" \
  -d '{"jsonrpc":"2.0","method":"eth_blockNumber","params":[],"id":1}' \
  "$MIRROR_RPC"
# → {"jsonrpc":"2.0","id":1,"result":"0x..."}

# Chain ID
curl -s -X POST -H "Content-Type: application/json" \
  -d '{"jsonrpc":"2.0","method":"eth_chainId","params":[],"id":1}' \
  "$MIRROR_RPC"
# → {"jsonrpc":"2.0","id":1,"result":"0x1237"}

# Indexer API alive?
curl -sL "$MIRROR_API/health"
# → {"status":"ok","service":"mirrorchain-indexer",...}
```

---

## 2. Chain Facts

| Property | Value |
|---|---|
| Chain ID | `4663` (`0x1237`) |
| Currency | ETH (18 decimals) |
| Upstream | Robinhood Chain (fork at block <FORK_BLOCK>) |
| Block time | Auto (mirrors upstream cadence, ~1s) |
| RPC rate limit | 50 req/s per IP (burst 20) |
| RPC body limit | 1 MB |
| Faucet drip | 100 ETH per request (additive) |
| Faucet cooldown | 1 hour (standard key) / none (unlimited key) |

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
| 0 | `<DEV_ADDRESS_0>` | `<DEV_KEY_0>` |
| 1 | `<DEV_ADDRESS_1>` | `<DEV_KEY_1>` |
| ... | ... | ... |
| 9 | `<DEV_ADDRESS_9>` | `<DEV_KEY_9>` |

---

## 4. Wallet / MetaMask Setup

Add as a custom network:

| Field | Value |
|---|---|
| Network name | MirrorChain DevNet |
| RPC URL | `https://rpc-mirror.nexus-aio.com/rpc/<RPC_SECRET>` |
| Chain ID | `4663` |
| Currency symbol | ETH |
| Block explorer | `https://mirror.nexus-aio.com` |

To import a dev account: **Import Account > Private Key**, paste any key from section 3.

---

## 5. Tooling Snippets

### 5a. Foundry (forge / cast)

```bash
export MIRROR_RPC="https://rpc-mirror.nexus-aio.com/rpc/<RPC_SECRET>"
export MIRROR_KEY="<DEV_KEY_0>"

cast block-number --rpc-url "$MIRROR_RPC"
cast balance <DEV_ADDRESS_0> --rpc-url "$MIRROR_RPC" --ether
cast send <TO_ADDRESS> --value 0.1ether --rpc-url "$MIRROR_RPC" --private-key "$MIRROR_KEY"

forge create src/MyContract.sol:MyContract \
  --rpc-url "$MIRROR_RPC" --private-key "$MIRROR_KEY" --broadcast --evm-version paris

export ETHERSCAN_API_KEY="<API_KEY>"
forge verify-contract <ADDRESS> src/MyContract.sol:MyContract \
  --verifier etherscan --verifier-url "https://mirror.nexus-aio.com/api" \
  --chain-id 4663 --evm-version paris
```

### 5b. Hardhat

```javascript
// hardhat.config.js
module.exports = {
  networks: {
    mirrorchain: {
      url: "https://rpc-mirror.nexus-aio.com/rpc/<RPC_SECRET>",
      chainId: 4663,
      accounts: ["<DEV_KEY_0>"],
    },
  },
  etherscan: {
    apiKey: { mirrorchain: "<API_KEY>" },
    customChains: [{
      network: "mirrorchain",
      chainId: 4663,
      urls: {
        apiURL: "https://mirror.nexus-aio.com/api",
        browserURL: "https://mirror.nexus-aio.com",
      },
    }],
  },
};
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
      http: ['https://rpc-mirror.nexus-aio.com/rpc/<RPC_SECRET>'],
      webSocket: ['wss://rpc-mirror.nexus-aio.com/ws/<RPC_SECRET>'],
    },
  },
  blockExplorers: {
    default: { name: 'MirrorChain Explorer', url: 'https://mirror.nexus-aio.com' },
  },
});

const account = privateKeyToAccount('<DEV_KEY_0>');
const publicClient = createPublicClient({ chain: mirrorchain, transport: http() });
const walletClient = createWalletClient({ account, chain: mirrorchain, transport: http() });
```

### 5d. ethers.js v6

```typescript
import { JsonRpcProvider, Wallet, parseEther } from 'ethers';

const provider = new JsonRpcProvider(
  'https://rpc-mirror.nexus-aio.com/rpc/<RPC_SECRET>',
  { name: 'mirrorchain', chainId: 4663 }
);
const wallet = new Wallet('<DEV_KEY_0>', provider);
```

---

## 6. API Reference

Two API layers: Etherscan-compatible (`?module=X&action=Y`) and REST path-based (`/api/blocks`).

See the live INTEGRATION.md for the full table of endpoints and tested examples.

### Faucet

- **Wallet:** `<FAUCET_ADDRESS>` — labeled "Mirror Faucet" in the explorer
- Sends real ETH transfers (tx hash returned). Balance is additive (100 ETH per drip)
- Standard key: 1 req/hr per address + per key. Unlimited key: no limit
- Auto-refills when balance drops below threshold

---

## 7. Cheatcodes (Admin RPC)

Require `X-Mirror-Admin: <ADMIN_SECRET>` header. All methods accept `anvil_*`, `hardhat_*`, `evm_*`, or `mirror_*` prefixes.

Available: `setBalance`, `setCode`, `setNonce`, `setStorageAt`, `impersonateAccount`, `stopImpersonatingAccount`, `evm_mine`, `evm_snapshot`, `evm_revert`, `evm_increaseTime`, `mirror_status`, `mirror_resetFork`.

See the live INTEGRATION.md for tested curl examples with real output.

---

## 8. WebSocket Subscriptions

`eth_subscribe` / `eth_unsubscribe` fully supported on the WS endpoint:
- `newHeads` — new block headers (upstream + locally mined)
- `logs` — event logs with optional address/topics filter
- `newPendingTransactions` — transaction hashes entering the mempool

---

## 9. Operational Notes

### Ports (Internal)

| Service | Port | Protocol |
|---|---|---|
| Mirror Node RPC | 9045 | HTTP JSON-RPC |
| Mirror Node WS | 9046 | WebSocket JSON-RPC |
| Indexer API + WS | 9050 | HTTP REST + Etherscan-compat + Socket.IO |
| MongoDB | 9055 | MongoDB wire protocol |
| Explorer | 9060 | HTTP (Next.js) |
| Upstream RPC | 8547 | HTTP JSON-RPC |
| Upstream WS | 8548 | WebSocket |

### Key Rotation

1. **RPC secret:** Update `RPC_PUBLIC_SECRET` in `.env` + nginx config, then `sudo nginx -s reload && sudo docker compose up -d`
2. **Admin secret:** Update `ADMIN_SECRET` in `.env`, then `sudo docker compose up -d`
3. **API keys:** Update `API_KEYS` and `FAUCET_UNLIMITED_KEYS` in `.env`, then `sudo docker compose up -d`
