const { MongoClient } = require('mongodb');
const express = require('express');
const cors = require('cors');
const http = require('http');
const { WebSocketServer } = require('ws');
const { ethers } = require('ethers');
const { createEtherscanRouter } = require('./etherscan');

// ── Config ───────────────────────────────────────────────────────────────
const MONGO_URI = process.env.MONGO_URI || 'mongodb://127.0.0.1:27017/mirrorchain';
const MIRROR_RPC_URL = process.env.MIRROR_RPC_URL || 'http://127.0.0.1:9045';
const UPSTREAM_RPC_URL = process.env.UPSTREAM_RPC_URL || 'http://127.0.0.1:8547';
const INDEXER_API_PORT = parseInt(process.env.INDEXER_API_PORT || '9050');
const ADMIN_SECRET = process.env.ADMIN_SECRET || '';
const FORK_BLOCK = parseInt(process.env.FORK_BLOCK || '0');

// ERC-20 Transfer event signature
const TRANSFER_TOPIC = '0xddf252ad1be2c89b69c2b068fc378daa952ba7f163c4a11628f55a4df523b3ef';

// Shared-counter collision detection (best-effort)
const COLLISION_REVERT_STRINGS = ['ALREADY_MINTED', 'ERC721: token already minted'];
const COLLISION_CUSTOM_SELECTORS = ['0xddefae28']; // AlreadyMinted()

let db;
let provider;          // Node RPC (9045) — local block fetches + address queries
let upstreamProvider;  // Upstream RPC (8547) — header tracking + passthrough

// ── State ────────────────────────────────────────────────────────────────
let upstreamHead = 0;
let lastKnownLocalHead = 0;
let localTxCount = 0;
let startTime = Date.now();
let lastBroadcastBlock = 0;       // Freshness tracking for healthcheck

// WS header batching — accumulate, flush every 1s (latest-wins)
let pendingHeaders = [];
const MAX_PENDING_HEADERS = 5;    // Drop oldest if more than this per tick

// ── Main ─────────────────────────────────────────────────────────────────

async function main() {
  console.log('MirrorChain Indexer — local-only with mainnet passthrough');

  // Connect MongoDB
  const client = new MongoClient(MONGO_URI);
  await client.connect();
  db = client.db();
  console.log('MongoDB connected');

  // Report BEFORE sizes
  await reportSizes('BEFORE PURGE');

  // One-time purge of mainnet data
  await purgeMainnetData();

  // Report AFTER sizes
  await reportSizes('AFTER PURGE');

  // Create indexes + capped collection
  await createIndexes();
  await ensureBlockHeadersCollection();

  // Connect to RPC nodes
  provider = new ethers.JsonRpcProvider(MIRROR_RPC_URL);
  upstreamProvider = new ethers.JsonRpcProvider(UPSTREAM_RPC_URL);
  console.log(`Node RPC: ${MIRROR_RPC_URL}`);
  console.log(`Upstream RPC: ${UPSTREAM_RPC_URL}`);

  // Count existing local txs (only genuinely local, not relabeled upstream)
  localTxCount = await db.collection('transactions').countDocuments({ isLocal: true });

  // Start API + WebSocket
  const app = createApiServer();
  const server = http.createServer(app);
  setupWebSocket(server);
  server.listen(INDEXER_API_PORT, '0.0.0.0', () => {
    console.log(`API + WebSocket on port ${INDEXER_API_PORT}`);
  });

  // Start background loops
  startUpstreamHeaderTracker();
  startLocalBlockMonitor();

  // Backfill internal transactions in the background (one-time, non-blocking)
  backfillInternalTxs().catch(e => console.error('Backfill error:', e.message));

  // Periodic header WS broadcast (1s tick, latest-wins)
  setInterval(() => {
    if (pendingHeaders.length > 0) {
      // Drop oldest if backlogged — only send the most recent headers
      const toSend = pendingHeaders.length > MAX_PENDING_HEADERS
        ? pendingHeaders.slice(-MAX_PENDING_HEADERS)
        : pendingHeaders;
      broadcast({ type: 'headers', data: toSend });
      if (toSend.length > 0) {
        lastBroadcastBlock = toSend[toSend.length - 1].number;
      }
      pendingHeaders = [];
    }
    // Always broadcast stats so clients get the unified head
    const unifiedHead = Math.max(upstreamHead, lastKnownLocalHead);
    broadcast({ type: 'stats', data: { headBlock: unifiedHead, localTxCount } });
  }, 1000);
}

// ── Purge ─────────────────────────────────────────────────────────────────

async function reportSizes(label) {
  console.log(`\n=== Collection sizes: ${label} ===`);
  const collections = await db.listCollections().toArray();
  for (const col of collections) {
    try {
      const stats = await db.command({ collStats: col.name });
      const docs = stats.count || 0;
      const sizeMB = ((stats.size || 0) / 1048576).toFixed(2);
      const storageMB = ((stats.storageSize || 0) / 1048576).toFixed(2);
      console.log(`  ${col.name}: ${docs} docs, ${sizeMB} MB data, ${storageMB} MB storage`);
    } catch {}
  }
  console.log('');
}

async function purgeMainnetData() {
  const meta = await db.collection('meta').findOne({ _id: 'purge_v2' });
  if (meta?.value === true) {
    console.log('Purge already completed, skipping');
    return;
  }

  console.log('Purging mainnet data...');
  const toPurge = [
    'transactions', 'receipts', 'logs', 'token_transfers',
    'token_balances_current', 'token_balances_history',
    'addresses', 'blocks',
    'tokens',
  ];

  for (const name of toPurge) {
    try {
      const result = await db.collection(name).deleteMany({});
      console.log(`  ${name}: deleted ${result.deletedCount} docs`);
    } catch (e) {
      console.log(`  ${name}: ${e.message}`);
    }
  }

  await db.collection('meta').updateOne(
    { _id: 'purge_v2' },
    { $set: { value: true, purgedAt: new Date() } },
    { upsert: true }
  );
  console.log('Purge complete');
}

// ── Index setup ──────────────────────────────────────────────────────────

async function createIndexes() {
  const needed = [
    'blocks', 'transactions', 'receipts', 'logs',
    'token_transfers', 'tokens', 'contracts', 'meta',
    'internal_txs', 'faucet_drips',
  ];
  for (const name of needed) {
    try { await db.createCollection(name); } catch {}
  }

  // Blocks (local only)
  await db.collection('blocks').createIndex({ number: 1 }, { unique: true });
  await db.collection('blocks').createIndex({ hash: 1 }, { unique: true });
  await db.collection('blocks').createIndex({ timestamp: -1 });

  // Transactions (local only)
  await db.collection('transactions').createIndex({ hash: 1 }, { unique: true });
  await db.collection('transactions').createIndex({ blockNumber: -1, transactionIndex: -1 });
  await db.collection('transactions').createIndex({ from: 1, blockNumber: -1 });
  await db.collection('transactions').createIndex({ to: 1, blockNumber: -1 });

  // Receipts
  await db.collection('receipts').createIndex({ transactionHash: 1 }, { unique: true });

  // Logs
  await db.collection('logs').createIndex({ transactionHash: 1 });
  await db.collection('logs').createIndex({ address: 1, blockNumber: -1 });
  await db.collection('logs').createIndex({ 'topics.0': 1, address: 1 });

  // Token transfers
  await db.collection('token_transfers').createIndex({ transactionHash: 1 });
  await db.collection('token_transfers').createIndex({ from: 1, blockNumber: -1 });
  await db.collection('token_transfers').createIndex({ to: 1, blockNumber: -1 });

  // Tokens (kept from before)
  await db.collection('tokens').createIndex({ address: 1 }, { unique: true });
  await db.collection('tokens').createIndex({ symbol: 1 });

  // Contracts (kept for verification)
  await db.collection('contracts').createIndex({ address: 1 }, { unique: true });

  // Internal transactions (from debug_traceTransaction)
  await db.collection('internal_txs').createIndex({ transactionHash: 1 });
  await db.collection('internal_txs').createIndex({ from: 1, blockNumber: -1 });
  await db.collection('internal_txs').createIndex({ to: 1, blockNumber: -1 });

  // Faucet drip ledger (rolling 24h budget)
  await db.collection('faucet_drips').createIndex({ address: 1, timestamp: 1 });
  await db.collection('faucet_drips').createIndex(
    { timestamp: 1 },
    { expireAfterSeconds: 86400 }
  );

  // Token balances current
  await db.collection('token_balances_current').createIndex(
    { address: 1, token: 1 }, { unique: true }
  );
  await db.collection('token_balances_current').createIndex({ token: 1 });

  console.log('Database indexes created');
}

async function ensureBlockHeadersCollection() {
  try {
    const existing = await db.listCollections({ name: 'block_headers' }).toArray();
    if (existing.length > 0) {
      const stats = await db.command({ collStats: 'block_headers' });
      if (stats.capped) {
        console.log('block_headers capped collection exists');
        return;
      }
      await db.collection('block_headers').drop();
    }
  } catch {}

  await db.createCollection('block_headers', {
    capped: true,
    size: 1048576,  // 1 MB
    max: 1000,
  });
  await db.collection('block_headers').createIndex({ number: 1 });
  console.log('Created capped collection block_headers (1 MB, max 1000 docs)');
}

// ── Upstream Header Tracker ──────────────────────────────────────────────

async function startUpstreamHeaderTracker() {
  console.log('Upstream header tracker started');

  // Resume from last tracked header
  const latestHeader = await db.collection('block_headers').findOne({}, { sort: { number: -1 } });
  let lastTracked = latestHeader?.number || 0;

  while (true) {
    try {
      const headHex = await upstreamProvider.send('eth_blockNumber', []);
      const head = parseInt(headHex, 16);
      upstreamHead = head;

      if (head > lastTracked) {
        // Never replay more than 5 headers — skip to near head on any gap
        const start = Math.max(lastTracked + 1, head - 4);
        if (start > lastTracked + 1) {
          console.log(`[headers] Skipping ${start - lastTracked - 1} headers (${lastTracked + 1}..${start - 1})`);
        }
        for (let bn = start; bn <= head; bn++) {
          try {
            const block = await upstreamProvider.send('eth_getBlockByNumber', [
              '0x' + bn.toString(16), false
            ]);
            if (!block) continue;

            const header = {
              number: parseInt(block.number, 16),
              hash: block.hash,
              parentHash: block.parentHash,
              timestamp: parseInt(block.timestamp, 16),
              transactionCount: block.transactions?.length || 0,
              gasUsed: parseInt(block.gasUsed, 16),
              gasLimit: parseInt(block.gasLimit, 16),
              baseFeePerGas: block.baseFeePerGas ? parseInt(block.baseFeePerGas, 16) : 0,
              miner: block.miner,
              size: parseInt(block.size || '0x0', 16),
              isLocal: false,
            };

            await db.collection('block_headers').insertOne(header).catch(() => {});
            pendingHeaders.push(header);
          } catch {}
        }
        lastTracked = head;
      }
    } catch (e) {
      console.error('Header tracker error:', e.message);
    }

    await new Promise(r => setTimeout(r, 100));
  }
}

// ── Local Block Monitor ──────────────────────────────────────────────────

async function getMirrorStatus() {
  const resp = await fetch(MIRROR_RPC_URL, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      ...(ADMIN_SECRET ? { 'X-Mirror-Admin': ADMIN_SECRET } : {}),
    },
    body: JSON.stringify({ jsonrpc: '2.0', method: 'mirror_status', params: [], id: 1 }),
  });
  const json = await resp.json();
  return json.result;
}

async function startLocalBlockMonitor() {
  console.log('Local block monitor started');

  // Initialize lastKnownLocalHead:
  // 1. From DB (highest indexed local block), or
  // 2. From FORK_BLOCK env, or
  // 3. From node's current localHead
  const highestLocal = await db.collection('blocks').findOne(
    { isLocal: true }, { sort: { number: -1 }, projection: { number: 1 } }
  );
  if (highestLocal) {
    lastKnownLocalHead = highestLocal.number;
    console.log(`Resuming local monitor from DB: lastKnownLocalHead=${lastKnownLocalHead}`);
  } else if (FORK_BLOCK > 0) {
    lastKnownLocalHead = FORK_BLOCK;
    console.log(`Seeded local monitor from FORK_BLOCK: lastKnownLocalHead=${lastKnownLocalHead}`);
  } else {
    try {
      const initStatus = await getMirrorStatus();
      if (initStatus?.localHead) {
        lastKnownLocalHead = initStatus.localHead;
        console.log(`Seeded local monitor from node: lastKnownLocalHead=${lastKnownLocalHead}`);
      }
    } catch {}
  }

  while (true) {
    try {
      const status = await getMirrorStatus();
      if (!status) { await new Promise(r => setTimeout(r, 500)); continue; }

      const nodeLocalHead = status.localHead || 0;
      const nodeUpstreamHead = status.upstreamHead || 0;
      upstreamHead = nodeUpstreamHead;

      if (nodeLocalHead > lastKnownLocalHead) {
        // Ask the node which blocks in the gap are actually local.
        // No range-walk — only blocks the node confirms as locally produced.
        let localBlockNumbers;
        try {
          const resp = await fetch(MIRROR_RPC_URL, {
            method: 'POST',
            headers: {
              'Content-Type': 'application/json',
              ...(ADMIN_SECRET ? { 'X-Mirror-Admin': ADMIN_SECRET } : {}),
            },
            body: JSON.stringify({
              jsonrpc: '2.0',
              method: 'mirror_localBlocks',
              params: [lastKnownLocalHead + 1, nodeLocalHead],
              id: 1,
            }),
          });
          const json = await resp.json();
          localBlockNumbers = json.result || [nodeLocalHead];
        } catch {
          // Fallback: if RPC unavailable, index just the head block
          localBlockNumbers = [nodeLocalHead];
        }

        for (const bn of localBlockNumbers) {
          await indexLocalBlock(bn);
        }
        lastKnownLocalHead = nodeLocalHead;
      }
    } catch (e) {
      if (!e.message?.includes('fetch failed')) {
        console.error('Local monitor error:', e.message);
      }
    }

    await new Promise(r => setTimeout(r, 500));
  }
}

async function indexLocalBlock(blockNumber) {
  const block = await provider.send('eth_getBlockByNumber', [
    '0x' + blockNumber.toString(16), true
  ]);
  if (!block) return;

  // Only index blocks actually produced by this node.
  // The node's block_to_rpc includes isLocal:true for locally-mined blocks;
  // upstream proxy responses lack this field entirely.
  if (!block.isLocal) return;

  const timestamp = parseInt(block.timestamp, 16);

  const blockDoc = {
    number: blockNumber,
    hash: block.hash,
    parentHash: block.parentHash,
    timestamp,
    gasUsed: parseInt(block.gasUsed, 16),
    gasLimit: parseInt(block.gasLimit, 16),
    baseFeePerGas: block.baseFeePerGas ? parseInt(block.baseFeePerGas, 16) : 0,
    miner: block.miner,
    transactionCount: block.transactions ? block.transactions.length : 0,
    size: parseInt(block.size || '0x0', 16),
    stateRoot: block.stateRoot,
    extraData: block.extraData,
    nonce: block.nonce,
    isLocal: true,
  };

  await db.collection('blocks').updateOne(
    { number: blockNumber }, { $set: blockDoc }, { upsert: true }
  );

  // Only broadcast if this block is near the current head (not catch-up replay)
  const unifiedHead = Math.max(upstreamHead, lastKnownLocalHead);
  const isNearHead = unifiedHead === 0 || (unifiedHead - blockNumber) < 50;
  if (isNearHead) {
    broadcast({ type: 'block', data: blockDoc });
    lastBroadcastBlock = blockNumber;
  }

  // Process transactions
  const txDocs = [];
  const receiptStatuses = [];
  const tokenAddresses = new Set();

  if (block.transactions?.length > 0) {
    // Node may return tx hashes (strings) or full objects — handle both
    let txList = block.transactions.filter(t => typeof t !== 'string');
    const txHashes = block.transactions.filter(t => typeof t === 'string');

    // Fetch full tx objects for any hash-only entries
    if (txHashes.length > 0) {
      const fetched = await Promise.all(
        txHashes.map(h => provider.send('eth_getTransactionByHash', [h]).catch(() => null))
      );
      txList = [...txList, ...fetched.filter(Boolean)];
    }

    // Fetch all receipts in parallel
    const receipts = await Promise.all(
      txList.map(tx => provider.send('eth_getTransactionReceipt', [tx.hash]).catch(() => null))
    );

    for (let j = 0; j < txList.length; j++) {
      const tx = txList[j];
      const receipt = receipts[j];

      const txDoc = {
        hash: tx.hash,
        blockNumber,
        blockHash: block.hash,
        transactionIndex: parseInt(tx.transactionIndex, 16),
        from: tx.from?.toLowerCase(),
        to: tx.to?.toLowerCase() || null,
        value: tx.value,
        gas: parseInt(tx.gas, 16),
        gasPrice: tx.gasPrice,
        maxFeePerGas: tx.maxFeePerGas || null,
        maxPriorityFeePerGas: tx.maxPriorityFeePerGas || null,
        nonce: parseInt(tx.nonce, 16),
        input: tx.input,
        type: parseInt(tx.type || '0x0', 16),
        chainId: tx.chainId,
        timestamp,
        isLocal: true,
      };

      await db.collection('transactions').updateOne(
        { hash: tx.hash }, { $set: txDoc }, { upsert: true }
      );
      txDocs.push(txDoc);
      receiptStatuses.push(receipt && receipt.status !== '0x1');

      if (receipt) {
        const receiptDoc = {
          transactionHash: tx.hash,
          blockNumber,
          blockHash: block.hash,
          transactionIndex: parseInt(receipt.transactionIndex, 16),
          from: receipt.from?.toLowerCase(),
          to: receipt.to?.toLowerCase() || null,
          contractAddress: receipt.contractAddress?.toLowerCase() || null,
          gasUsed: parseInt(receipt.gasUsed, 16),
          cumulativeGasUsed: parseInt(receipt.cumulativeGasUsed, 16),
          effectiveGasPrice: receipt.effectiveGasPrice,
          status: receipt.status === '0x1',
          type: parseInt(receipt.type || '0x0', 16),
          logsBloom: receipt.logsBloom,
        };

        await db.collection('receipts').updateOne(
          { transactionHash: tx.hash }, { $set: receiptDoc }, { upsert: true }
        );

        // Logs + token transfer detection
        if (receipt.logs) {
          for (const log of receipt.logs) {
            const logIndex = parseInt(log.logIndex, 16);
            const logDoc = {
              address: log.address?.toLowerCase(),
              topics: log.topics,
              data: log.data,
              blockNumber,
              transactionHash: tx.hash,
              transactionIndex: parseInt(log.transactionIndex, 16),
              logIndex,
              removed: false,
              timestamp,
            };

            await db.collection('logs').updateOne(
              { transactionHash: tx.hash, logIndex },
              { $set: logDoc },
              { upsert: true }
            );

            // ERC-20/721 Transfer detection
            if (log.topics?.length >= 3 && log.topics[0] === TRANSFER_TOPIC) {
              const from = '0x' + log.topics[1].slice(26);
              const to = '0x' + log.topics[2].slice(26);
              const tokenAddress = log.address.toLowerCase();

              let value, tokenType;
              if (log.topics.length === 3 && log.data && log.data !== '0x') {
                value = log.data;
                tokenType = 'ERC-20';
              } else if (log.topics.length === 4) {
                value = log.topics[3];
                tokenType = 'ERC-721';
              } else {
                value = '0x0';
                tokenType = 'ERC-20';
              }

              await db.collection('token_transfers').updateOne(
                { transactionHash: tx.hash, logIndex },
                {
                  $set: {
                    token: tokenAddress,
                    from: from.toLowerCase(),
                    to: to.toLowerCase(),
                    value, tokenType, blockNumber,
                    transactionHash: tx.hash, logIndex, timestamp,
                  }
                },
                { upsert: true }
              );

              // Update token_balances_current for ERC-20
              if (tokenType === 'ERC-20' && value && value !== '0x0') {
                const ZERO_ADDR = '0x0000000000000000000000000000000000000000';
                // Store raw hex value as string (avoids BigInt precision loss)
                if (from !== ZERO_ADDR) {
                  await db.collection('token_balances_current').updateOne(
                    { address: from.toLowerCase(), token: tokenAddress },
                    { $set: { lastUpdated: timestamp, lastBlock: blockNumber, valueSubtracted: value } },
                    { upsert: true }
                  );
                }
                if (to !== ZERO_ADDR) {
                  await db.collection('token_balances_current').updateOne(
                    { address: to.toLowerCase(), token: tokenAddress },
                    { $set: { lastUpdated: timestamp, lastBlock: blockNumber, valueAdded: value } },
                    { upsert: true }
                  );
                }
              }

              // Increment transfer count for this token
              await db.collection('tokens').updateOne(
                { address: tokenAddress },
                { $inc: { transferCount: 1 } }
              );

              tokenAddresses.add(tokenAddress);
            }
          }
        }
      }
    }

    // Index internal transactions from call traces
    for (let k = 0; k < txDocs.length; k++) {
      await indexInternalTxs(txDocs[k].hash, blockNumber, timestamp, receiptStatuses[k]);
    }

    if (txDocs.length > 0) {
      if (isNearHead) {
        broadcast({ type: 'txs', data: txDocs });
      }
      localTxCount += txDocs.length;
    }
  }

  // Ensure token metadata for any tokens encountered
  if (tokenAddresses.size > 0) {
    await Promise.all([...tokenAddresses].map(addr => ensureToken(addr)));
  }

  if (isNearHead) {
    broadcast({ type: 'stats', data: { headBlock: Math.max(upstreamHead, lastKnownLocalHead), localTxCount } });
  }
  console.log(`Local block ${blockNumber} indexed: ${txDocs.length} txs`);
}

// ── Internal transaction indexing ─────────────────────────────────────────

function decodeRevertString(hexData) {
  if (!hexData || !hexData.startsWith('0x08c379a0') || hexData.length < 138) return null;
  try {
    const data = hexData.slice(10);
    const length = parseInt(data.slice(64, 128), 16);
    if (length === 0 || length > 1000) return null;
    return Buffer.from(data.slice(128, 128 + length * 2), 'hex').toString('utf8');
  } catch { return null; }
}

async function indexInternalTxs(txHash, blockNumber, timestamp, receiptFailed = false) {
  try {
    const traceResult = await provider.send('debug_traceTransaction', [
      txHash, { tracer: 'callTracer' }
    ]);
    if (!traceResult) return;

    // Shared-counter collision detection (best-effort)
    if (receiptFailed && traceResult.output) {
      const output = traceResult.output;
      const target = traceResult.to?.toLowerCase() || 'unknown';
      if (COLLISION_CUSTOM_SELECTORS.some(s => output.startsWith(s))) {
        console.warn(`[collision-warn] Tx ${txHash} to ${target} reverted with AlreadyMinted() — suspected shared-counter collision. See docs/ARCHITECTURE.md#shared-counter-collision`);
      } else if (output.startsWith('0x08c379a0')) {
        const msg = decodeRevertString(output);
        if (msg && COLLISION_REVERT_STRINGS.some(p => msg.includes(p))) {
          console.warn(`[collision-warn] Tx ${txHash} to ${target} reverted with "${msg}" — suspected shared-counter collision. See docs/ARCHITECTURE.md#shared-counter-collision`);
        }
      }
    }

    const internals = flattenCalls(traceResult, txHash, blockNumber, timestamp);
    for (const itx of internals) {
      await db.collection('internal_txs').updateOne(
        { transactionHash: txHash, traceIndex: itx.traceIndex },
        { $set: itx },
        { upsert: true }
      );
    }
  } catch (e) {
    // Tracing may fail for some txs — that's ok
    if (!e.message?.includes('not found')) {
      console.warn(`Trace failed for ${txHash}: ${e.message?.substring(0, 100)}`);
    }
  }
}

function flattenCalls(call, txHash, blockNumber, timestamp, depth = 0, indexRef = { i: 0 }) {
  const results = [];
  const doc = {
    transactionHash: txHash,
    blockNumber,
    timestamp,
    traceIndex: indexRef.i++,
    depth,
    type: (call.type || 'CALL').toUpperCase(),
    from: call.from?.toLowerCase() || null,
    to: call.to?.toLowerCase() || null,
    value: call.value || '0x0',
    gas: call.gas || '0x0',
    gasUsed: call.gasUsed || '0x0',
    input: call.input || '0x',
    output: call.output || '0x',
    error: call.error || null,
  };
  results.push(doc);

  if (call.calls) {
    for (const subcall of call.calls) {
      results.push(...flattenCalls(subcall, txHash, blockNumber, timestamp, depth + 1, indexRef));
    }
  }
  return results;
}

async function backfillInternalTxs() {
  const count = await db.collection('internal_txs').countDocuments();
  if (count > 0) {
    console.log(`internal_txs already has ${count} docs, skipping backfill`);
    return;
  }

  const txs = await db.collection('transactions')
    .find({ isLocal: true })
    .sort({ blockNumber: 1 })
    .toArray();

  if (txs.length === 0) return;

  console.log(`Backfilling internal transactions for ${txs.length} local txs...`);
  let indexed = 0;
  for (const tx of txs) {
    await indexInternalTxs(tx.hash, tx.blockNumber, tx.timestamp);
    indexed++;
    if (indexed % 50 === 0) {
      console.log(`  Backfill progress: ${indexed}/${txs.length}`);
    }
  }
  console.log(`Backfill complete: processed ${indexed} transactions`);
}

// ── Token helpers ────────────────────────────────────────────────────────

async function ensureToken(tokenAddress) {
  const existing = await db.collection('tokens').findOne({ address: tokenAddress });
  // Only skip re-fetch if name is a non-null truthy string (retry if null/Unknown)
  if (existing && existing.name && existing.name !== 'Unknown') return;

  try {
    const [nameData, symbolData, decimalsData, totalSupplyData] = await Promise.all([
      provider.send('eth_call', [{ to: tokenAddress, data: '0x06fdde03' }, 'latest']),
      provider.send('eth_call', [{ to: tokenAddress, data: '0x95d89b41' }, 'latest']),
      provider.send('eth_call', [{ to: tokenAddress, data: '0x313ce567' }, 'latest']),
      provider.send('eth_call', [{ to: tokenAddress, data: '0x18160ddd' }, 'latest']),
    ]);

    const name = decodeString(nameData);
    const symbol = decodeString(symbolData);
    const decimals = decimalsData && decimalsData !== '0x'
      ? parseInt(decimalsData, 16) : 18;

    // Determine token type via ERC-165 supportsInterface
    let tokenType = 'ERC-20';
    const decimalsReverted = !decimalsData || decimalsData === '0x' || decimalsData === '0x0';
    try {
      // ERC-165 supportsInterface(bytes4) selector: 0x01ffc9a7
      // ERC-721 interfaceId: 0x80ac58cd
      const erc721Check = await provider.send('eth_call', [{
        to: tokenAddress,
        data: '0x01ffc9a780ac58cd00000000000000000000000000000000000000000000000000000000'
      }, 'latest']);
      if (erc721Check && erc721Check !== '0x' && BigInt(erc721Check) === 1n) {
        tokenType = 'ERC-721';
      } else {
        // ERC-1155 interfaceId: 0xd9b67a26
        const erc1155Check = await provider.send('eth_call', [{
          to: tokenAddress,
          data: '0x01ffc9a7d9b67a2600000000000000000000000000000000000000000000000000000000'
        }, 'latest']);
        if (erc1155Check && erc1155Check !== '0x' && BigInt(erc1155Check) === 1n) {
          tokenType = 'ERC-1155';
        }
      }
    } catch { /* Non-ERC-165 contract — default to ERC-20 */ }

    const update = {
      address: tokenAddress,
      name: name || null,
      symbol: symbol || '???',
      decimals: decimalsReverted && tokenType !== 'ERC-20' ? 0 : decimals,
      totalSupply: totalSupplyData,
      type: tokenType,
    };
    // Only set transferCount on initial insert, not on re-fetch
    if (!existing) update.transferCount = 0;

    await db.collection('tokens').updateOne(
      { address: tokenAddress },
      { $set: update },
      { upsert: true }
    );
  } catch {
    // On failure, store with name: null to signal retry later
    if (!existing) {
      await db.collection('tokens').updateOne(
        { address: tokenAddress },
        {
          $set: {
            address: tokenAddress,
            name: null, symbol: '???', decimals: 18,
            type: 'ERC-20', transferCount: 0,
          }
        },
        { upsert: true }
      );
    }
  }
}

function decodeString(hex) {
  if (!hex || hex === '0x' || hex.length < 66) return '';
  try {
    // Try standard ABI-encoded string first (offset, length, data)
    const offset = parseInt(hex.slice(2, 66), 16) * 2;
    const length = parseInt(hex.slice(2 + offset, 2 + offset + 64), 16);
    if (length > 0 && length < 256) {
      const data = hex.slice(2 + offset + 64, 2 + offset + 64 + length * 2);
      const result = Buffer.from(data, 'hex').toString('utf8').replace(/\0/g, '');
      // Validate printable ASCII
      if (result && /^[\x20-\x7E]+$/.test(result)) return result;
    }
  } catch {}

  try {
    // Fallback: bytes32 (exactly 66 chars = 0x + 64 hex = 32 bytes)
    if (hex.length === 66) {
      const result = Buffer.from(hex.slice(2), 'hex').toString('utf8').replace(/\0/g, '').trim();
      if (result && /^[\x20-\x7E]+$/.test(result)) return result;
    }
  } catch {}

  return '';
}

// ── WebSocket Server ─────────────────────────────────────────────────────

const wsClients = new Set();

function setupWebSocket(server) {
  const wss = new WebSocketServer({ server });

  wss.on('connection', (ws) => {
    const client = { ws, subs: { addresses: new Set(), txHashes: new Set() } };
    wsClients.add(client);

    ws.on('message', (raw) => {
      try {
        const msg = JSON.parse(raw);
        if (msg.subscribe === 'address' && msg.value) {
          client.subs.addresses.add(msg.value.toLowerCase());
        }
        if (msg.subscribe === 'tx' && msg.value) {
          client.subs.txHashes.add(msg.value.toLowerCase());
        }
        if (msg.unsubscribe === 'address' && msg.value) {
          client.subs.addresses.delete(msg.value.toLowerCase());
        }
        if (msg.unsubscribe === 'tx' && msg.value) {
          client.subs.txHashes.delete(msg.value.toLowerCase());
        }
      } catch {}
    });

    ws.on('close', () => wsClients.delete(client));
    ws.on('error', () => wsClients.delete(client));
  });

  console.log('WebSocket server attached');
}

function broadcast(msg) {
  if (wsClients.size === 0) return;
  const data = JSON.stringify(msg);
  for (const client of wsClients) {
    if (client.ws.readyState === 1) {
      try { client.ws.send(data); } catch {}
    }
  }
}

function broadcastToSubscribers(type, value, msg) {
  if (wsClients.size === 0) return;
  const key = type === 'address' ? 'addresses' : 'txHashes';
  const data = JSON.stringify(msg);
  for (const client of wsClients) {
    if (client.subs[key].has(value) && client.ws.readyState === 1) {
      try { client.ws.send(data); } catch {}
    }
  }
}

// ── API Server ───────────────────────────────────────────────────────────

function createApiServer() {
  const app = express();
  app.use(cors());
  app.use(express.json({ limit: '10mb' }));
  app.use(express.urlencoded({ extended: true, limit: '10mb' }));

  // Etherscan-compatible API
  app.use(createEtherscanRouter(db, provider));

  // ── Health ──
  app.get('/api/health', async (req, res) => {
    try {
      const latestHeader = await db.collection('block_headers').findOne({}, { sort: { number: -1 } });
      const headerAge = latestHeader ? Math.floor(Date.now() / 1000) - latestHeader.timestamp : Infinity;
      const uptime = Math.floor((Date.now() - startTime) / 1000);

      // Freshness check: last broadcast block vs upstream head
      const broadcastLag = upstreamHead > 0 ? Math.max(upstreamHead, lastKnownLocalHead) - lastBroadcastBlock : 0;
      // Allow 5 min grace period on startup (uptime < 300)
      const broadcastStale = uptime > 300 && broadcastLag > 100;

      let status = 'ok';
      const problems = [];
      if (headerAge >= 60) {
        status = 'unhealthy';
        problems.push(`header age ${Math.floor(headerAge)}s`);
      }
      if (broadcastStale) {
        status = 'unhealthy';
        problems.push(`broadcast ${broadcastLag} blocks behind upstream`);
        console.error(`[health] STALE: last broadcast block ${lastBroadcastBlock}, upstream ${upstreamHead}, lag ${broadcastLag}`);
      }

      // Contamination alarm: local blocks must have zero-address miner
      const LOCAL_MINER = '0x' + '0'.repeat(40);
      const contaminatedBlocks = await db.collection('blocks').countDocuments({
        isLocal: true,
        miner: { $ne: LOCAL_MINER },
      });
      if (contaminatedBlocks > 0) {
        status = 'unhealthy';
        problems.push(`${contaminatedBlocks} blocks marked local with non-local miner`);
        console.error(`[health] CONTAMINATION: ${contaminatedBlocks} blocks marked isLocal=true have non-local miner`);
      }

      res.status(status === 'ok' ? 200 : 503).json({
        status,
        service: 'mirrorchain-indexer',
        upstreamHead,
        latestHeader: latestHeader?.number || 0,
        headerAge: Math.floor(headerAge),
        lastBroadcastBlock,
        broadcastLag,
        localTxCount,
        uptime,
        ...(problems.length > 0 ? { problems } : {}),
      });
    } catch (e) {
      res.status(503).json({ status: 'error', error: e.message });
    }
  });

  // ── Stats ──
  app.get('/api/stats', async (req, res) => {
    try {
      const latestHeader = await db.collection('block_headers').findOne({}, { sort: { number: -1 } });
      const txCount = await db.collection('transactions').countDocuments({ isLocal: true });

      res.json({
        headBlock: Math.max(latestHeader?.number || 0, upstreamHead, lastKnownLocalHead),
        headBlockHash: latestHeader?.hash || null,
        gasPrice: latestHeader?.baseFeePerGas || 0,
        blockTime: 1000,
        totalTransactions: txCount,
        localTxCount: txCount,
        totalAddresses: 0,
        totalTokens: await db.collection('tokens').countDocuments(),
        nodeHead: upstreamHead,
        upstreamHead,
      });
    } catch (e) {
      res.status(500).json({ error: e.message });
    }
  });

  // ── Blocks — from block_headers (rolling 1000) merged with local blocks ──
  app.get('/api/blocks', async (req, res) => {
    try {
      const limit = Math.min(parseInt(req.query.limit || '25'), 100);
      const page = parseInt(req.query.page || '1');
      const skip = (page - 1) * limit;

      // Fetch headers and local blocks, merge
      const [headers, localBlocks] = await Promise.all([
        db.collection('block_headers').find({}).sort({ number: -1 }).limit(limit + skip).toArray(),
        db.collection('blocks').find({}).sort({ number: -1 }).limit(limit).toArray(),
      ]);

      const seen = new Set();
      const merged = [];
      // Local blocks first (higher priority)
      for (const b of localBlocks) {
        if (!seen.has(b.number)) { seen.add(b.number); merged.push(b); }
      }
      for (const b of headers) {
        if (!seen.has(b.number)) { seen.add(b.number); merged.push(b); }
      }
      merged.sort((a, b) => b.number - a.number);

      const total = await db.collection('block_headers').countDocuments();

      res.json({ blocks: merged.slice(skip, skip + limit), total, page, limit });
    } catch (e) {
      res.status(500).json({ error: e.message });
    }
  });

  // ── Block by number/hash — local first, then passthrough ──
  app.get('/api/block/:numberOrHash', async (req, res) => {
    try {
      const param = req.params.numberOrHash;
      let block;

      // Check local blocks first
      if (param.startsWith('0x') && param.length === 66) {
        block = await db.collection('blocks').findOne({ hash: param });
      } else {
        block = await db.collection('blocks').findOne({ number: parseInt(param) });
      }

      if (block) {
        block.isLocal = true;
        return res.json(block);
      }

      // Passthrough to upstream
      let rawBlock;
      if (param.startsWith('0x') && param.length === 66) {
        rawBlock = await upstreamProvider.send('eth_getBlockByHash', [param, true]);
      } else {
        rawBlock = await upstreamProvider.send('eth_getBlockByNumber', [
          '0x' + parseInt(param).toString(16), true
        ]);
      }

      if (!rawBlock) return res.status(404).json({ error: 'Block not found' });

      res.json({
        number: parseInt(rawBlock.number, 16),
        hash: rawBlock.hash,
        parentHash: rawBlock.parentHash,
        timestamp: parseInt(rawBlock.timestamp, 16),
        gasUsed: parseInt(rawBlock.gasUsed, 16),
        gasLimit: parseInt(rawBlock.gasLimit, 16),
        baseFeePerGas: rawBlock.baseFeePerGas ? parseInt(rawBlock.baseFeePerGas, 16) : 0,
        miner: rawBlock.miner,
        transactionCount: rawBlock.transactions?.length || 0,
        size: parseInt(rawBlock.size || '0x0', 16),
        stateRoot: rawBlock.stateRoot,
        extraData: rawBlock.extraData,
        nonce: rawBlock.nonce,
        isLocal: false,
      });
    } catch (e) {
      res.status(500).json({ error: e.message });
    }
  });

  // ── Block transactions — local first, then passthrough ──
  app.get('/api/block/:numberOrHash/transactions', async (req, res) => {
    try {
      const param = req.params.numberOrHash;
      let blockNumber;

      if (param.startsWith('0x') && param.length === 66) {
        const block = await db.collection('blocks').findOne({ hash: param });
        blockNumber = block?.number;
        if (blockNumber === undefined) {
          // Try upstream
          const raw = await upstreamProvider.send('eth_getBlockByHash', [param, false]);
          blockNumber = raw ? parseInt(raw.number, 16) : undefined;
        }
      } else {
        blockNumber = parseInt(param);
      }

      if (blockNumber === undefined) return res.json({ transactions: [] });

      // Check local
      const localTxs = await db.collection('transactions')
        .find({ blockNumber })
        .sort({ transactionIndex: 1 })
        .toArray();

      if (localTxs.length > 0) {
        return res.json({ transactions: localTxs });
      }

      // Passthrough: fetch full block from upstream
      const rawBlock = await upstreamProvider.send('eth_getBlockByNumber', [
        '0x' + blockNumber.toString(16), true
      ]);
      if (!rawBlock?.transactions) return res.json({ transactions: [] });

      const txs = rawBlock.transactions
        .filter(t => typeof t !== 'string')
        .map(tx => ({
          hash: tx.hash,
          blockNumber,
          transactionIndex: parseInt(tx.transactionIndex, 16),
          from: tx.from?.toLowerCase(),
          to: tx.to?.toLowerCase() || null,
          value: tx.value,
          gas: parseInt(tx.gas, 16),
          gasPrice: tx.gasPrice,
          nonce: parseInt(tx.nonce, 16),
          input: tx.input,
          type: parseInt(tx.type || '0x0', 16),
          isLocal: false,
        }));

      res.json({ transactions: txs });
    } catch (e) {
      res.status(500).json({ error: e.message });
    }
  });

  // ── Transactions — local only ──
  app.get('/api/transactions', async (req, res) => {
    try {
      const page = parseInt(req.query.page || '1');
      const limit = Math.min(parseInt(req.query.limit || '25'), 100);
      const skip = (page - 1) * limit;
      const block = req.query.block ? parseInt(req.query.block) : undefined;

      const filter = block !== undefined
        ? { blockNumber: block, isLocal: true }
        : { isLocal: true };

      const txs = await db.collection('transactions')
        .find(filter)
        .sort({ blockNumber: -1, transactionIndex: -1 })
        .skip(skip)
        .limit(limit)
        .toArray();

      const total = await db.collection('transactions').countDocuments(filter);

      res.json({ transactions: txs, total, page, limit });
    } catch (e) {
      res.status(500).json({ error: e.message });
    }
  });

  // ── Transaction by hash — local first, then passthrough ──
  app.get('/api/tx/:hash', async (req, res) => {
    try {
      const hash = req.params.hash;

      // Check local
      const tx = await db.collection('transactions').findOne({ hash });
      if (tx) {
        const receipt = await db.collection('receipts').findOne({ transactionHash: hash });
        const logs = await db.collection('logs')
          .find({ transactionHash: hash })
          .sort({ logIndex: 1 })
          .toArray();
        const tokenTransfers = await db.collection('token_transfers')
          .find({ transactionHash: hash })
          .toArray();
        const internalTxs = await db.collection('internal_txs')
          .find({ transactionHash: hash })
          .sort({ traceIndex: 1 })
          .toArray();

        // Decode logs against verified ABIs
        const abiCache = {};
        for (const log of logs) {
          if (!log.topics?.length) continue;
          const addr = log.address;
          if (!(addr in abiCache)) {
            const contract = await db.collection('contracts').findOne({ address: addr });
            abiCache[addr] = contract?.abi ? new ethers.Interface(contract.abi) : null;
          }
          const iface = abiCache[addr];
          if (iface) {
            try {
              const parsed = iface.parseLog({ topics: log.topics, data: log.data });
              if (parsed) {
                log.decoded = {
                  eventName: parsed.name,
                  signature: parsed.signature,
                  params: Object.fromEntries(
                    parsed.fragment.inputs.map((input, i) => [input.name || `arg${i}`, String(parsed.args[i])])
                  ),
                };
              }
            } catch {}
          }
        }

        return res.json({
          transaction: tx,
          receipt,
          logs,
          tokenTransfers,
          internalTxs,
        });
      }

      // Passthrough to upstream
      const [rawTx, rawReceipt] = await Promise.all([
        upstreamProvider.send('eth_getTransactionByHash', [hash]),
        upstreamProvider.send('eth_getTransactionReceipt', [hash]),
      ]);

      if (!rawTx) return res.status(404).json({ error: 'Transaction not found' });

      const transaction = {
        hash: rawTx.hash,
        blockNumber: rawTx.blockNumber ? parseInt(rawTx.blockNumber, 16) : null,
        blockHash: rawTx.blockHash,
        transactionIndex: rawTx.transactionIndex ? parseInt(rawTx.transactionIndex, 16) : null,
        from: rawTx.from?.toLowerCase(),
        to: rawTx.to?.toLowerCase() || null,
        value: rawTx.value,
        gas: parseInt(rawTx.gas, 16),
        gasPrice: rawTx.gasPrice,
        maxFeePerGas: rawTx.maxFeePerGas || null,
        maxPriorityFeePerGas: rawTx.maxPriorityFeePerGas || null,
        nonce: parseInt(rawTx.nonce, 16),
        input: rawTx.input,
        type: parseInt(rawTx.type || '0x0', 16),
        chainId: rawTx.chainId,
        isLocal: false,
      };

      let receipt = null;
      if (rawReceipt) {
        receipt = {
          transactionHash: rawReceipt.transactionHash,
          blockNumber: parseInt(rawReceipt.blockNumber, 16),
          transactionIndex: parseInt(rawReceipt.transactionIndex, 16),
          from: rawReceipt.from?.toLowerCase(),
          to: rawReceipt.to?.toLowerCase() || null,
          contractAddress: rawReceipt.contractAddress?.toLowerCase() || null,
          gasUsed: parseInt(rawReceipt.gasUsed, 16),
          cumulativeGasUsed: parseInt(rawReceipt.cumulativeGasUsed, 16),
          effectiveGasPrice: rawReceipt.effectiveGasPrice,
          status: rawReceipt.status === '0x1',
          type: parseInt(rawReceipt.type || '0x0', 16),
        };
      }

      const logs = rawReceipt?.logs?.map(log => ({
        address: log.address?.toLowerCase(),
        topics: log.topics,
        data: log.data,
        blockNumber: parseInt(log.blockNumber, 16),
        transactionHash: log.transactionHash,
        transactionIndex: parseInt(log.transactionIndex, 16),
        logIndex: parseInt(log.logIndex, 16),
        removed: log.removed || false,
      })) || [];

      res.json({
        transaction,
        receipt,
        logs,
        tokenTransfers: [], // Not indexed for mainnet txs
        internalTxs: [],
      });
    } catch (e) {
      res.status(500).json({ error: e.message });
    }
  });

  // ── Address info — live RPC + local txs ──
  app.get('/api/address/:address', async (req, res) => {
    try {
      const addr = req.params.address.toLowerCase();

      let balance = '0x0';
      try { balance = await provider.send('eth_getBalance', [addr, 'latest']); } catch {}

      let code = '0x';
      try { code = await provider.send('eth_getCode', [addr, 'latest']); } catch {}

      // EIP-7702 delegation detection (0xef0100 + 20-byte delegate address)
      const isDelegated = code && code.toLowerCase().startsWith('0xef0100');
      const delegateAddress = isDelegated
        ? '0x' + code.slice(8, 48).toLowerCase()
        : null;

      // A 7702-delegated EOA is NOT a "contract" in the traditional sense
      const isContract = !isDelegated && code && code !== '0x' && code.length > 2;

      // Transaction count: local DB first, fall back to RPC for passthrough addresses
      let txCount = await db.collection('transactions')
        .countDocuments({ $or: [{ from: addr }, { to: addr }] });
      if (txCount === 0) {
        try {
          const rpcCount = await provider.send('eth_getTransactionCount', [addr, 'latest']);
          txCount = parseInt(rpcCount, 16);
        } catch {}
      }

      // First/last seen: from local transaction timestamps
      let firstSeen = null;
      let lastSeen = null;
      const firstTx = await db.collection('transactions')
        .findOne(
          { $or: [{ from: addr }, { to: addr }] },
          { sort: { blockNumber: 1 }, projection: { timestamp: 1 } }
        );
      const lastTx = await db.collection('transactions')
        .findOne(
          { $or: [{ from: addr }, { to: addr }] },
          { sort: { blockNumber: -1 }, projection: { timestamp: 1 } }
        );
      if (firstTx) firstSeen = firstTx.timestamp;
      if (lastTx) lastSeen = lastTx.timestamp;

      // Funded-by: sender of the first incoming value transfer
      let fundedBy = null;
      const fundingTx = await db.collection('transactions')
        .findOne(
          { to: addr, value: { $ne: '0x0', $ne: null } },
          { sort: { blockNumber: 1 }, projection: { from: 1 } }
        );
      if (fundingTx) fundedBy = fundingTx.from;

      // Token holdings from token_balances_current
      const holdingDocs = await db.collection('token_balances_current')
        .find({ address: addr })
        .toArray();
      const holdings = [];
      for (const h of holdingDocs) {
        const tokenDoc = await db.collection('tokens').findOne({ address: h.token });
        holdings.push({
          token: h.token,
          name: tokenDoc?.name || 'Unknown',
          symbol: tokenDoc?.symbol || '???',
          decimals: tokenDoc?.decimals || 18,
        });
      }

      const contract = isContract
        ? await db.collection('contracts').findOne({ address: addr })
        : null;

      // Token detection for contracts
      let token = null;
      if (isContract) {
        try {
          await ensureToken(addr);
          const tokenDoc = await db.collection('tokens').findOne({ address: addr });
          if (tokenDoc && tokenDoc.name) {
            token = {
              name: tokenDoc.name,
              symbol: tokenDoc.symbol,
              decimals: tokenDoc.decimals,
              totalSupply: tokenDoc.totalSupply,
              type: tokenDoc.type || 'ERC-20',
              transferCount: tokenDoc.transferCount || 0,
            };
          }
        } catch { /* silently skip — not a token */ }
      }

      // Creator + creation tx from local receipts
      let creator = null;
      let creationTx = null;
      if (isContract) {
        const createReceipt = await db.collection('receipts').findOne({
          contractAddress: addr,
        });
        if (createReceipt) {
          creator = createReceipt.from;
          creationTx = createReceipt.transactionHash || createReceipt.hash;
        }
      }

      res.json({
        address: addr,
        balance,
        isContract,
        isDelegated,
        delegateAddress,
        code: isContract ? code : undefined,
        txCount,
        firstSeen,
        lastSeen,
        fundedBy,
        holdings,
        contract,
        token,
        creator,
        creationTx,
        // Surface verification fields at top level for the explorer
        verified: contract?.verified || false,
        abi: contract?.abi || null,
        source: contract?.source || null,
        compilerVersion: contract?.compilerVersion || null,
        optimizationRuns: contract?.optimizationRuns ?? null,
        contractName: contract?.name || null,
        verifiedAt: contract?.verifiedAt || null,
      });
    } catch (e) {
      res.status(500).json({ error: e.message });
    }
  });

  // ── Address transactions — local only ──
  app.get('/api/address/:address/txs', async (req, res) => {
    try {
      const addr = req.params.address.toLowerCase();
      const page = parseInt(req.query.page || '1');
      const limit = Math.min(parseInt(req.query.limit || '25'), 100);
      const skip = (page - 1) * limit;

      const txs = await db.collection('transactions')
        .find({ $or: [{ from: addr }, { to: addr }] })
        .sort({ blockNumber: -1 })
        .skip(skip)
        .limit(limit)
        .toArray();

      const total = await db.collection('transactions')
        .countDocuments({ $or: [{ from: addr }, { to: addr }] });

      res.json({ transactions: txs, total, page, limit });
    } catch (e) {
      res.status(500).json({ error: e.message });
    }
  });

  // ── Address token transfers — local only ──
  app.get('/api/address/:address/token-transfers', async (req, res) => {
    try {
      const addr = req.params.address.toLowerCase();
      const page = parseInt(req.query.page || '1');
      const limit = Math.min(parseInt(req.query.limit || '25'), 100);
      const skip = (page - 1) * limit;

      const transfers = await db.collection('token_transfers')
        .find({ $or: [{ from: addr }, { to: addr }] })
        .sort({ blockNumber: -1 })
        .skip(skip)
        .limit(limit)
        .toArray();

      const total = await db.collection('token_transfers')
        .countDocuments({ $or: [{ from: addr }, { to: addr }] });

      res.json({ transfers, total, page, limit });
    } catch (e) {
      res.status(500).json({ error: e.message });
    }
  });

  // ── Address internal transactions ──
  app.get('/api/address/:address/internal-txs', async (req, res) => {
    try {
      const addr = req.params.address.toLowerCase();
      const page = parseInt(req.query.page || '1');
      const limit = Math.min(parseInt(req.query.limit || '25'), 100);
      const skip = (page - 1) * limit;
      const valueOnly = req.query.valueOnly === '1';

      const addrMatch = { $or: [{ from: addr }, { to: addr }] };
      const filter = valueOnly
        ? { $and: [addrMatch, { value: { $exists: true, $nin: [null, '0x0', '0x00', '0x', '0'] } }] }
        : addrMatch;

      const txs = await db.collection('internal_txs')
        .find(filter)
        .sort({ blockNumber: -1, traceIndex: 1 })
        .skip(skip)
        .limit(limit)
        .toArray();

      const total = await db.collection('internal_txs')
        .countDocuments(filter);

      res.json({ internalTxs: txs, total, page, limit });
    } catch (e) {
      res.status(500).json({ error: e.message });
    }
  });

  // ── Token list ──
  app.get('/api/tokens', async (req, res) => {
    try {
      const page = parseInt(req.query.page || '1');
      const limit = Math.min(parseInt(req.query.limit || '25'), 100);
      const skip = (page - 1) * limit;

      const tokens = await db.collection('tokens')
        .find({})
        .sort({ transferCount: -1 })
        .skip(skip)
        .limit(limit)
        .toArray();

      // Map address -> contractAddress for frontend compatibility
      const mapped = tokens.map(t => ({ ...t, contractAddress: t.address }));

      const total = await db.collection('tokens').countDocuments();
      res.json({ tokens: mapped, total, page, limit });
    } catch (e) {
      res.status(500).json({ error: e.message });
    }
  });

  // ── Token info (on-demand resolution) ──
  app.get('/api/token/:address', async (req, res) => {
    try {
      const addr = req.params.address.toLowerCase();
      let token = await db.collection('tokens').findOne({ address: addr });
      if (!token) {
        // On-demand: try resolving metadata via RPC
        await ensureToken(addr);
        token = await db.collection('tokens').findOne({ address: addr });
      }
      if (!token) return res.status(404).json({ error: 'Token not found' });
      res.json({ ...token, contractAddress: token.address });
    } catch (e) {
      res.status(500).json({ error: e.message });
    }
  });

  // ── Activity sparkline (14-day local tx counts) ──
  app.get('/api/stats/activity', async (req, res) => {
    try {
      const days = 14;
      const now = Math.floor(Date.now() / 1000);
      const start = now - days * 86400;
      const pipeline = [
        { $match: { timestamp: { $gte: start } } },
        { $group: {
          _id: { $subtract: ['$timestamp', { $mod: ['$timestamp', 86400] }] },
          count: { $sum: 1 }
        }},
        { $sort: { _id: 1 } }
      ];
      const result = await db.collection('transactions').aggregate(pipeline).toArray();
      const dayStart0 = start - (start % 86400);
      const activity = [];
      for (let d = 0; d < days; d++) {
        const dayStart = dayStart0 + d * 86400;
        const found = result.find(r => r._id === dayStart);
        activity.push({ date: dayStart, count: found?.count || 0 });
      }
      res.json({ activity });
    } catch (e) {
      res.status(500).json({ error: e.message });
    }
  });

  // ── Token holders ──
  app.get('/api/token/:address/holders', async (req, res) => {
    try {
      const addr = req.params.address.toLowerCase();
      const page = parseInt(req.query.page || '1');
      const limit = Math.min(parseInt(req.query.limit || '25'), 100);
      const skip = (page - 1) * limit;

      const holders = await db.collection('token_balances_current')
        .find({ token: addr, value: { $ne: '0x0' } })
        .sort({ value: -1 })
        .skip(skip)
        .limit(limit)
        .toArray();

      const total = await db.collection('token_balances_current')
        .countDocuments({ token: addr, value: { $ne: '0x0' } });

      res.json({ holders, total, page, limit });
    } catch (e) {
      res.status(500).json({ error: e.message });
    }
  });

  // ── Token transfers ──
  app.get('/api/token/:address/transfers', async (req, res) => {
    try {
      const addr = req.params.address.toLowerCase();
      const page = parseInt(req.query.page || '1');
      const limit = Math.min(parseInt(req.query.limit || '25'), 100);
      const skip = (page - 1) * limit;
      const holderFilter = req.query.a ? req.query.a.toLowerCase() : null;

      const filter = { token: addr };
      if (holderFilter) {
        filter.$or = [{ from: holderFilter }, { to: holderFilter }];
      }

      const transfers = await db.collection('token_transfers')
        .find(filter)
        .sort({ blockNumber: -1 })
        .skip(skip)
        .limit(limit)
        .toArray();

      const total = await db.collection('token_transfers').countDocuments(filter);
      res.json({ transfers, total, page, limit });
    } catch (e) {
      res.status(500).json({ error: e.message });
    }
  });

  // ── Search — local DB + passthrough hints ──
  app.get('/api/search', async (req, res) => {
    try {
      const q = (req.query.q || '').trim();
      if (!q) return res.json({ results: [] });

      const results = [];

      // Block number
      if (/^\d+$/.test(q)) {
        const num = parseInt(q);
        const local = await db.collection('blocks').findOne({ number: num });
        if (local) {
          results.push({ type: 'block', value: num, hash: local.hash });
        } else {
          // Check if it's within upstream range
          if (num <= upstreamHead) {
            results.push({ type: 'block', value: num });
          }
        }
      }

      // Tx hash or block hash
      if (/^0x[0-9a-fA-F]{64}$/.test(q)) {
        const lower = q.toLowerCase();
        const tx = await db.collection('transactions').findOne({ hash: lower });
        if (tx) {
          results.push({ type: 'transaction', value: tx.hash });
        } else {
          // Assume it could be a mainnet tx — suggest it (passthrough will resolve)
          results.push({ type: 'transaction', value: lower });
        }

        const block = await db.collection('blocks').findOne({ hash: lower });
        if (block) results.push({ type: 'block', value: block.number, hash: block.hash });
      }

      // Address
      if (/^0x[0-9a-fA-F]{40}$/.test(q)) {
        results.push({ type: 'address', value: q.toLowerCase() });

        const token = await db.collection('tokens').findOne({ address: q.toLowerCase() });
        if (token) results.push({ type: 'token', value: token.address, name: token.name, symbol: token.symbol });
      }

      // Token name/symbol search
      if (q.length >= 2 && !/^0x/.test(q)) {
        const tokens = await db.collection('tokens')
          .find({
            $or: [
              { name: { $regex: q, $options: 'i' } },
              { symbol: { $regex: q, $options: 'i' } },
            ]
          })
          .limit(5)
          .toArray();

        for (const t of tokens) {
          results.push({ type: 'token', value: t.address, name: t.name, symbol: t.symbol });
        }
      }

      res.json({ results });
    } catch (e) {
      res.status(500).json({ error: e.message });
    }
  });

  // ── Contract verification ──
  const { compareBytecodes } = require('./etherscan/verification/bytecode-compare');

  app.post('/api/verify', async (req, res) => {
    try {
      const { address, source, compilerVersion, optimizationRuns, contractName } = req.body;
      if (!address || !source || !compilerVersion) {
        return res.status(400).json({ error: 'Missing required fields' });
      }

      const addr = address.toLowerCase();

      const deployedCode = await provider.send('eth_getCode', [addr, 'latest']);
      if (!deployedCode || deployedCode === '0x') {
        return res.status(400).json({ error: 'No contract at address' });
      }

      const solc = require('solc');
      const input = {
        language: 'Solidity',
        sources: { 'Contract.sol': { content: source } },
        settings: {
          optimizer: {
            enabled: optimizationRuns ? true : false,
            runs: optimizationRuns || 200,
          },
          outputSelection: {
            '*': { '*': ['abi', 'evm.bytecode', 'evm.deployedBytecode', 'evm.deployedBytecode.immutableReferences'] }
          }
        }
      };

      const output = JSON.parse(solc.compile(JSON.stringify(input)));

      if (output.errors?.some(e => e.severity === 'error')) {
        return res.status(400).json({
          error: 'Compilation failed',
          errors: output.errors.filter(e => e.severity === 'error'),
        });
      }

      const name = contractName || Object.keys(output.contracts['Contract.sol'])[0];
      const compiled = output.contracts['Contract.sol'][name];
      if (!compiled) {
        return res.status(400).json({ error: 'Contract not found in compilation output' });
      }

      const compiledBytecode = '0x' + compiled.evm.deployedBytecode.object;
      const immutableRefs = compiled.evm?.deployedBytecode?.immutableReferences || null;
      const result = compareBytecodes(deployedCode, compiledBytecode, immutableRefs);

      if (!result.match) {
        const detail = result.details || `onChainLen=${result.onChainLen}, compiledLen=${result.compiledLen}`;
        const norms = result.normalizations ? ` [${result.normalizations.join(', ')}]` : '';
        return res.status(400).json({ error: `Bytecode mismatch: ${detail}${norms}` });
      }

      await db.collection('contracts').updateOne(
        { address: addr },
        {
          $set: {
            address: addr, verified: true, name, source,
            abi: compiled.abi, compilerVersion,
            optimizationRuns: optimizationRuns || 200,
            verifiedAt: new Date(),
          }
        },
        { upsert: true }
      );

      res.json({ success: true, address: addr, name });
    } catch (e) {
      res.status(500).json({ error: e.message });
    }
  });

  // ── Get verified contract ──
  app.get('/api/contract/:address', async (req, res) => {
    try {
      const addr = req.params.address.toLowerCase();
      const contract = await db.collection('contracts').findOne({ address: addr });
      if (!contract) return res.status(404).json({ error: 'Contract not verified' });
      res.json(contract);
    } catch (e) {
      res.status(500).json({ error: e.message });
    }
  });

  // Catch-all: unhandled /api routes return Etherscan-style error envelope
  app.use('/api', (req, res) => {
    res.status(404).json({ status: '0', message: 'Error! Unknown API endpoint', result: '' });
  });

  return app;
}

main().catch(e => {
  console.error('Fatal error:', e);
  process.exit(1);
});
