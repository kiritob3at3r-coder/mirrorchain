const { ok, fail } = require('../envelope');

// Helper: convert hex string to decimal string
function hexToDec(hex) {
  if (!hex || hex === '0x' || hex === '0x0') return '0';
  try { return BigInt(hex).toString(10); } catch { return '0'; }
}

// Helper: pagination params
function getPagination(params) {
  const page = Math.max(1, parseInt(params.page || '1'));
  const offset = Math.min(10000, Math.max(1, parseInt(params.offset || '10')));
  const sort = (params.sort || 'desc').toLowerCase() === 'asc' ? 1 : -1;
  const startblock = parseInt(params.startblock || '0') || 0;
  const endblock = parseInt(params.endblock || '99999999') || 99999999;
  return { page, offset, sort, startblock, endblock };
}

async function balance(params, { provider }) {
  const address = params.address;
  if (!address) return fail('Error! Missing address');

  const tag = params.tag || 'latest';
  const bal = await provider.send('eth_getBalance', [address.toLowerCase(), tag]);
  return ok(hexToDec(bal));
}

async function balancemulti(params, { provider }) {
  const addresses = (params.address || '').split(',').map(a => a.trim()).filter(Boolean);
  if (addresses.length === 0) return fail('Error! Missing address');
  if (addresses.length > 20) return fail('Error! Max 20 addresses');

  const tag = params.tag || 'latest';
  const results = await Promise.all(
    addresses.map(async (addr) => {
      const bal = await provider.send('eth_getBalance', [addr.toLowerCase(), tag]);
      return { account: addr.toLowerCase(), balance: hexToDec(bal) };
    })
  );
  return ok(results);
}

async function txlist(params, { db }) {
  const address = (params.address || '').toLowerCase();
  if (!address) return fail('Error! Missing address');

  const { page, offset, sort, startblock, endblock } = getPagination(params);
  const skip = (page - 1) * offset;

  const filter = {
    $or: [{ from: address }, { to: address }],
    blockNumber: { $gte: startblock, $lte: endblock },
  };

  const txs = await db.collection('transactions')
    .find(filter)
    .sort({ blockNumber: sort, transactionIndex: sort })
    .skip(skip)
    .limit(offset)
    .toArray();

  // Join with receipts for gasUsed and status
  const results = [];
  for (const tx of txs) {
    const receipt = await db.collection('receipts').findOne({ transactionHash: tx.hash });
    results.push({
      blockNumber: String(tx.blockNumber),
      timeStamp: String(tx.timestamp),
      hash: tx.hash,
      nonce: String(tx.nonce),
      blockHash: tx.blockHash,
      transactionIndex: String(tx.transactionIndex),
      from: tx.from,
      to: tx.to || '',
      value: hexToDec(tx.value),
      gas: String(tx.gas),
      gasPrice: hexToDec(tx.gasPrice),
      isError: receipt ? (receipt.status ? '0' : '1') : '0',
      txreceipt_status: receipt ? (receipt.status ? '1' : '0') : '',
      input: tx.input || '0x',
      contractAddress: receipt?.contractAddress || '',
      cumulativeGasUsed: receipt ? String(receipt.cumulativeGasUsed) : '0',
      gasUsed: receipt ? String(receipt.gasUsed) : '0',
      confirmations: '1',
      methodId: (tx.input && tx.input.length >= 10) ? tx.input.slice(0, 10) : '0x',
      functionName: '',
    });
  }

  return ok(results);
}

async function txlistinternal(params, { db }) {
  const address = (params.address || '').toLowerCase();
  const txhash = (params.txhash || '').toLowerCase();

  if (!address && !txhash) return fail('Error! Missing address or txhash');

  const { page, offset, sort, startblock, endblock } = getPagination(params);
  const skip = (page - 1) * offset;

  let filter = {};
  if (txhash) {
    filter = { txHash: txhash };
  } else {
    filter = {
      $or: [{ from: address }, { to: address }],
      blockNumber: { $gte: startblock, $lte: endblock },
    };
  }

  const traces = await db.collection('internal_txs')
    .find(filter)
    .sort({ blockNumber: sort })
    .skip(skip)
    .limit(offset)
    .toArray();

  const results = traces.map(t => ({
    blockNumber: String(t.blockNumber || 0),
    timeStamp: String(t.timestamp || 0),
    hash: t.txHash,
    from: t.from,
    to: t.to || '',
    value: hexToDec(t.value),
    contractAddress: t.contractAddress || '',
    input: t.input || '0x',
    type: t.type || 'call',
    gas: String(t.gas || 0),
    gasUsed: String(t.gasUsed || 0),
    traceId: String(t.traceIndex || 0),
    isError: t.error ? '1' : '0',
    errCode: t.error || '',
  }));

  return ok(results);
}

async function tokentx(params, { db }) {
  const address = (params.address || '').toLowerCase();
  const contractaddress = (params.contractaddress || '').toLowerCase();
  if (!address && !contractaddress) return fail('Error! Missing address or contractaddress');

  const { page, offset, sort, startblock, endblock } = getPagination(params);
  const skip = (page - 1) * offset;

  const filter = { tokenType: 'ERC-20', blockNumber: { $gte: startblock, $lte: endblock } };
  if (address) filter.$or = [{ from: address }, { to: address }];
  if (contractaddress) filter.token = contractaddress;

  const transfers = await db.collection('token_transfers')
    .find(filter)
    .sort({ blockNumber: sort })
    .skip(skip)
    .limit(offset)
    .toArray();

  // Enrich with token metadata
  const tokenCache = {};
  const results = [];
  for (const t of transfers) {
    if (!tokenCache[t.token]) {
      tokenCache[t.token] = await db.collection('tokens').findOne({ address: t.token }) || {};
    }
    const meta = tokenCache[t.token];
    results.push({
      blockNumber: String(t.blockNumber),
      timeStamp: String(t.timestamp),
      hash: t.transactionHash,
      nonce: '0',
      blockHash: '',
      from: t.from,
      contractAddress: t.token,
      to: t.to,
      value: hexToDec(t.value),
      tokenName: meta.name || 'Unknown',
      tokenSymbol: meta.symbol || '???',
      tokenDecimal: String(meta.decimals ?? 18),
      transactionIndex: String(t.logIndex || 0),
      gas: '0',
      gasPrice: '0',
      gasUsed: '0',
      cumulativeGasUsed: '0',
      input: 'deprecated',
      confirmations: '1',
    });
  }

  return ok(results);
}

async function tokennfttx(params, { db }) {
  const address = (params.address || '').toLowerCase();
  const contractaddress = (params.contractaddress || '').toLowerCase();
  if (!address && !contractaddress) return fail('Error! Missing address or contractaddress');

  const { page, offset, sort, startblock, endblock } = getPagination(params);
  const skip = (page - 1) * offset;

  const filter = { tokenType: 'ERC-721', blockNumber: { $gte: startblock, $lte: endblock } };
  if (address) filter.$or = [{ from: address }, { to: address }];
  if (contractaddress) filter.token = contractaddress;

  const transfers = await db.collection('token_transfers')
    .find(filter)
    .sort({ blockNumber: sort })
    .skip(skip)
    .limit(offset)
    .toArray();

  const tokenCache = {};
  const results = [];
  for (const t of transfers) {
    if (!tokenCache[t.token]) {
      tokenCache[t.token] = await db.collection('tokens').findOne({ address: t.token }) || {};
    }
    const meta = tokenCache[t.token];
    results.push({
      blockNumber: String(t.blockNumber),
      timeStamp: String(t.timestamp),
      hash: t.transactionHash,
      nonce: '0',
      blockHash: '',
      from: t.from,
      contractAddress: t.token,
      to: t.to,
      tokenID: hexToDec(t.value),
      tokenName: meta.name || 'Unknown',
      tokenSymbol: meta.symbol || '???',
      tokenDecimal: '0',
      transactionIndex: String(t.logIndex || 0),
      gas: '0',
      gasPrice: '0',
      gasUsed: '0',
      cumulativeGasUsed: '0',
      input: 'deprecated',
      confirmations: '1',
    });
  }

  return ok(results);
}

async function getminedblocks(params, { db }) {
  const address = (params.address || '').toLowerCase();
  if (!address) return fail('Error! Missing address');

  const { page, offset } = getPagination(params);
  const skip = (page - 1) * offset;

  const blocks = await db.collection('blocks')
    .find({ miner: address })
    .sort({ number: -1 })
    .skip(skip)
    .limit(offset)
    .toArray();

  const results = blocks.map(b => ({
    blockNumber: String(b.number),
    timeStamp: String(b.timestamp),
    blockReward: '0',
  }));

  return ok(results);
}

module.exports = { balance, balancemulti, txlist, txlistinternal, tokentx, tokennfttx, getminedblocks };
