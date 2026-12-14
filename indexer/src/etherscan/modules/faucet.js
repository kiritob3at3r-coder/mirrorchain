const { ethers } = require('ethers');
const { ok, fail } = require('../envelope');
const { isValidKey, isFaucetUnlimited } = require('../apikey');

const ADMIN_SECRET = process.env.ADMIN_SECRET || '';
const MIRROR_RPC_URL = process.env.MIRROR_RPC_URL || 'http://127.0.0.1:9045';
const FAUCET_WALLET_KEY = process.env.FAUCET_WALLET_KEY || '';
const FAUCET_AMOUNT_ETH = parseFloat(process.env.FAUCET_AMOUNT_ETH || '1');
const MIN_AMOUNT_ETH = 0.1;
const MAX_AMOUNT_ETH = 10;
const DAILY_BUDGET_ETH = 100;
const BUDGET_WINDOW_MS = 24 * 60 * 60 * 1000;
const FAUCET_REFILL_THRESHOLD_ETH = parseFloat(process.env.FAUCET_REFILL_THRESHOLD_ETH || '1000');
const FAUCET_REFILL_AMOUNT_ETH = parseFloat(process.env.FAUCET_REFILL_AMOUNT_ETH || '100000');
const RECEIPT_TIMEOUT_MS = 15000;
const RECEIPT_POLL_MS = 500;

// EIP-7702 delegation designator: 0xef0100 + 20-byte delegate address
const EIP7702_PREFIX = '0xef0100';

// Faucet wallet setup
let faucetWallet = null;
let faucetAddress = null;
let chainId = null;
let nonce = null;

if (FAUCET_WALLET_KEY) {
  const provider = new ethers.JsonRpcProvider(MIRROR_RPC_URL);
  faucetWallet = new ethers.Wallet(FAUCET_WALLET_KEY, provider);
  faucetAddress = faucetWallet.address.toLowerCase();
  console.log(`[faucet] Wallet: ${faucetWallet.address}`);

  // Fetch chain ID and initial nonce on startup
  (async () => {
    try {
      const network = await provider.getNetwork();
      chainId = Number(network.chainId);
      nonce = await provider.getTransactionCount(faucetWallet.address);
      console.log(`[faucet] Chain ID: ${chainId}, initial nonce: ${nonce}`);
    } catch (e) {
      console.error(`[faucet] Failed to init:`, e.message);
    }
  })();
}

// Mutex for nonce serialization
let txLock = Promise.resolve();

function withTxLock(fn) {
  const prev = txLock;
  let resolve;
  txLock = new Promise(r => { resolve = r; });
  return prev.then(fn).finally(resolve);
}

async function autoRefill() {
  if (!faucetWallet || !ADMIN_SECRET) return;
  try {
    const balance = await faucetWallet.provider.getBalance(faucetWallet.address);
    const balanceEth = parseFloat(ethers.formatEther(balance));
    if (balanceEth < FAUCET_REFILL_THRESHOLD_ETH) {
      console.log(`[faucet] Balance ${balanceEth.toFixed(1)} ETH below threshold ${FAUCET_REFILL_THRESHOLD_ETH}, refilling...`);
      const refillWei = '0x' + (BigInt(Math.round(FAUCET_REFILL_AMOUNT_ETH)) * BigInt(10 ** 18)).toString(16);
      const res = await fetch(MIRROR_RPC_URL, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'X-Mirror-Admin': ADMIN_SECRET },
        body: JSON.stringify({
          jsonrpc: '2.0', id: 1,
          method: 'anvil_setBalance',
          params: [faucetWallet.address, refillWei],
        }),
      });
      const json = await res.json();
      if (json.error) {
        console.error(`[faucet] Refill failed:`, json.error.message);
      } else {
        nonce = await faucetWallet.provider.getTransactionCount(faucetWallet.address);
        console.log(`[faucet] Refilled to ${FAUCET_REFILL_AMOUNT_ETH} ETH, nonce reset to ${nonce}`);
      }
    }
  } catch (e) {
    console.error(`[faucet] Auto-refill error:`, e.message);
  }
}

// Check if address has EIP-7702 delegation code
function isEip7702Delegated(code) {
  return code && code.toLowerCase().startsWith(EIP7702_PREFIX);
}

function parseDelegateAddress(code) {
  // 0xef0100 (6 chars) + 40 hex chars (20 bytes address)
  return '0x' + code.slice(8, 48).toLowerCase();
}

// Wait for receipt with timeout
async function waitForReceipt(txHash) {
  const deadline = Date.now() + RECEIPT_TIMEOUT_MS;
  while (Date.now() < deadline) {
    try {
      const res = await fetch(MIRROR_RPC_URL, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          jsonrpc: '2.0', id: 1,
          method: 'eth_getTransactionReceipt',
          params: [txHash],
        }),
      });
      const json = await res.json();
      if (json.result) return json.result;
    } catch {}
    await new Promise(r => setTimeout(r, RECEIPT_POLL_MS));
  }
  return null;
}

async function request(params, { db }) {
  const address = (params.address || '').toLowerCase();
  const apikey = params.apikey || '';

  if (!/^0x[0-9a-fA-F]{40}$/.test(address)) {
    return fail('Error! Invalid Ethereum address');
  }

  if (!apikey || !isValidKey(apikey)) {
    return fail('Error! Valid API key required for faucet');
  }

  if (!faucetWallet) {
    return fail('Error! Faucet wallet not configured');
  }

  if (nonce === null) {
    return fail('Error! Faucet not initialized yet, try again in a moment');
  }

  // Parse amount
  const amountEth = params.amount !== undefined ? parseFloat(params.amount) : FAUCET_AMOUNT_ETH;
  const unlimited = isFaucetUnlimited(apikey);

  // Validate amount
  if (isNaN(amountEth)) {
    return fail('Error! Invalid amount: must be a number');
  }

  // Check decimal places (max 18)
  const amountStr = String(params.amount !== undefined ? params.amount : FAUCET_AMOUNT_ETH);
  const decimalPart = amountStr.split('.')[1];
  if (decimalPart && decimalPart.length > 18) {
    return fail('Error! Invalid amount: too many decimal places');
  }

  if (!unlimited) {
    // Range check for standard keys only
    if (amountEth < MIN_AMOUNT_ETH || amountEth > MAX_AMOUNT_ETH) {
      return fail(`Error! Invalid amount: must be between ${MIN_AMOUNT_ETH} and ${MAX_AMOUNT_ETH} ETH`);
    }

    // Budget check via MongoDB
    const cutoff = new Date(Date.now() - BUDGET_WINDOW_MS);
    const drips = await db.collection('faucet_drips').find({
      address,
      timestamp: { $gte: cutoff },
    }).toArray();

    const cumulative = drips.reduce((sum, d) => sum + d.amount, 0);

    if (cumulative + amountEth > DAILY_BUDGET_ETH) {
      const remaining = Math.max(0, DAILY_BUDGET_ETH - cumulative);
      let nextFreeAt = null;
      if (drips.length > 0) {
        const oldest = drips.reduce((a, b) => a.timestamp < b.timestamp ? a : b);
        nextFreeAt = new Date(oldest.timestamp.getTime() + BUDGET_WINDOW_MS).toISOString();
      }
      return fail(`Error! Daily budget exceeded for this address. Remaining allowance: ${remaining} ETH. Budget frees up at ${nextFreeAt}.`);
    }
  } else {
    console.log(`[faucet] Unlimited key drip: key=${apikey} amount=${amountEth} address=${address}`);

    // Log over-budget for unlimited keys (but don't block)
    const cutoff = new Date(Date.now() - BUDGET_WINDOW_MS);
    const drips = await db.collection('faucet_drips').find({
      address,
      timestamp: { $gte: cutoff },
    }).toArray();
    const cumulative = drips.reduce((sum, d) => sum + d.amount, 0);
    if (cumulative + amountEth > DAILY_BUDGET_ETH) {
      console.log(`[faucet] Over-budget drip: key=${apikey} amount=${amountEth} address=${address} cumulative=${cumulative}`);
    }
  }

  // EIP-7702 delegation check — reject before sending
  try {
    const codeRes = await fetch(MIRROR_RPC_URL, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        jsonrpc: '2.0', id: 1,
        method: 'eth_getCode',
        params: [address, 'latest'],
      }),
    });
    const codeJson = await codeRes.json();
    const code = codeJson.result;
    if (isEip7702Delegated(code)) {
      const delegate = parseDelegateAddress(code);
      console.log(`[faucet] Rejected 7702-delegated address: ${address} delegate=${delegate}`);
      return fail(`Error! Address ${address} has inherited EIP-7702 delegation code from mainnet (delegate: ${delegate}). Plain ETH transfers to delegated addresses execute the delegate contract and may revert. Use a fresh address instead.`);
    }
  } catch (e) {
    console.error(`[faucet] eth_getCode check failed (proceeding):`, e.message);
  }

  // Send real transaction with serialized nonce
  try {
    const txHash = await withTxLock(async () => {
      const currentNonce = nonce;
      const tx = {
        to: address,
        value: ethers.parseEther(String(amountEth)),
        gasLimit: 21000,
        gasPrice: ethers.parseUnits('1', 'gwei'),
        nonce: currentNonce,
        chainId: chainId,
        type: 0,
      };

      const signedTx = await faucetWallet.signTransaction(tx);

      const res = await fetch(MIRROR_RPC_URL, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          jsonrpc: '2.0', id: 1,
          method: 'eth_sendRawTransaction',
          params: [signedTx],
        }),
      });

      const json = await res.json();
      if (json.error) {
        // Nonce might be stale — resync and retry once
        if (json.error.message && json.error.message.includes('nonce')) {
          nonce = await faucetWallet.provider.getTransactionCount(faucetWallet.address);
          const retryTx = { ...tx, nonce: nonce };
          const retrySigned = await faucetWallet.signTransaction(retryTx);
          const retryRes = await fetch(MIRROR_RPC_URL, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({
              jsonrpc: '2.0', id: 1,
              method: 'eth_sendRawTransaction',
              params: [retrySigned],
            }),
          });
          const retryJson = await retryRes.json();
          if (retryJson.error) {
            throw new Error(retryJson.error.message);
          }
          nonce = nonce + 1;
          return retryJson.result;
        }
        throw new Error(json.error.message);
      }

      nonce = currentNonce + 1;
      return json.result;
    });

    // Await receipt confirmation
    const receipt = await waitForReceipt(txHash);

    if (!receipt) {
      // Submitted but unconfirmed within timeout
      console.log(`[faucet] Unconfirmed after ${RECEIPT_TIMEOUT_MS}ms: txHash=${txHash}`);
      await db.collection('faucet_drips').insertOne({
        address, amount: amountEth, apikey, txHash,
        timestamp: new Date(), confirmed: false,
      });
      autoRefill().catch(() => {});
      return ok({ message: `Submitted ${amountEth} ETH to ${address} — transaction unconfirmed after ${RECEIPT_TIMEOUT_MS / 1000}s`, txHash, status: 'unconfirmed' });
    }

    if (receipt.status === '0x0') {
      // Transaction reverted on-chain
      console.log(`[faucet] Reverted: txHash=${txHash} address=${address}`);
      return fail(
        `Error! Transfer to ${address} reverted on-chain. The target address may have code that rejects plain transfers.`,
        { txHash, reason: 'transaction reverted on-chain' }
      );
    }

    // Confirmed success (status 0x1)
    await db.collection('faucet_drips').insertOne({
      address, amount: amountEth, apikey, txHash,
      timestamp: new Date(), confirmed: true,
    });

    // Auto-refill check (fire and forget)
    autoRefill().catch(() => {});

    return ok({ message: `Sent ${amountEth} ETH to ${address}`, txHash });
  } catch (e) {
    return fail(`Faucet transfer failed: ${e.message}`);
  }
}

async function status(params, { db }) {
  const address = (params.address || '').toLowerCase();
  const apikey = params.apikey || '';

  const result = {
    address: address || undefined,
    apikey: apikey || undefined,
    defaultAmountEth: FAUCET_AMOUNT_ETH,
    minAmountEth: MIN_AMOUNT_ETH,
    maxAmountEth: MAX_AMOUNT_ETH,
    dailyBudgetEth: DAILY_BUDGET_ETH,
    faucetAddress: faucetAddress,
  };

  // Get faucet reserve balance
  if (faucetWallet) {
    try {
      const balance = await faucetWallet.provider.getBalance(faucetWallet.address);
      result.faucetReserve = ethers.formatEther(balance);
    } catch {
      result.faucetReserve = 'unknown';
    }
  }

  if (address) {
    const cutoff = new Date(Date.now() - BUDGET_WINDOW_MS);
    const drips = await db.collection('faucet_drips').find({
      address,
      timestamp: { $gte: cutoff },
    }).toArray();

    const cumulative = drips.reduce((sum, d) => sum + d.amount, 0);
    result.received24h = cumulative;
    result.remaining24h = Math.max(0, DAILY_BUDGET_ETH - cumulative);

    if (drips.length > 0) {
      const oldest = drips.reduce((a, b) => a.timestamp < b.timestamp ? a : b);
      result.nextFreeAt = new Date(oldest.timestamp.getTime() + BUDGET_WINDOW_MS).toISOString();
    } else {
      result.nextFreeAt = null;
    }

    // EIP-7702 delegation check
    try {
      const codeRes = await fetch(MIRROR_RPC_URL, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          jsonrpc: '2.0', id: 1,
          method: 'eth_getCode',
          params: [address, 'latest'],
        }),
      });
      const codeJson = await codeRes.json();
      if (isEip7702Delegated(codeJson.result)) {
        result.isDelegated = true;
        result.delegateAddress = parseDelegateAddress(codeJson.result);
      }
    } catch {}
  }

  if (apikey) {
    result.isUnlimited = isFaucetUnlimited(apikey);
  }

  return ok(result);
}

module.exports = { request, status, faucetAddress };
