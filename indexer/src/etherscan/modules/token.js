const { ok, fail } = require('../envelope');

function hexToDec(hex) {
  if (!hex || hex === '0x' || hex === '0x0') return '0';
  try { return BigInt(hex).toString(10); } catch { return '0'; }
}

async function tokenholderlist(params, { db }) {
  const contractaddress = (params.contractaddress || '').toLowerCase();
  if (!contractaddress) return fail('Error! Missing contractaddress');

  const page = Math.max(1, parseInt(params.page || '1'));
  const offset = Math.min(10000, Math.max(1, parseInt(params.offset || '10')));
  const skip = (page - 1) * offset;

  const holders = await db.collection('token_balances_current')
    .find({ token: contractaddress, value: { $ne: '0x0' } })
    .sort({ value: -1 })
    .skip(skip)
    .limit(offset)
    .toArray();

  const results = holders.map(h => ({
    TokenHolderAddress: h.address,
    TokenHolderQuantity: hexToDec(h.value),
  }));

  return ok(results);
}

async function tokeninfo(params, { db }) {
  const contractaddress = (params.contractaddress || '').toLowerCase();
  if (!contractaddress) return fail('Error! Missing contractaddress');

  const token = await db.collection('tokens').findOne({ address: contractaddress });
  if (!token) return fail('Token not found');

  const holderCount = await db.collection('token_balances_current')
    .countDocuments({ token: contractaddress, value: { $ne: '0x0' } });

  return ok([{
    contractAddress: token.address,
    tokenName: token.name,
    symbol: token.symbol,
    divisor: String(Math.pow(10, token.decimals || 18)),
    tokenType: token.type || 'ERC-20',
    totalSupply: hexToDec(token.totalSupply),
    blueCheckmark: 'false',
    description: '',
    website: '',
    email: '',
    blog: '',
    reddit: '',
    slack: '',
    facebook: '',
    twitter: '',
    bitcointalk: '',
    github: '',
    telegram: '',
    wechat: '',
    linkedin: '',
    discord: '',
    whitepaper: '',
    tokenPriceUSD: '0',
    holderCount: String(holderCount),
  }]);
}

async function tokensupply(params, { db, provider }) {
  const contractaddress = (params.contractaddress || '').toLowerCase();
  if (!contractaddress) return fail('Error! Missing contractaddress');

  // Try RPC first for live data
  try {
    const result = await provider.send('eth_call', [
      { to: contractaddress, data: '0x18160ddd' }, 'latest'
    ]);
    return ok(hexToDec(result));
  } catch {
    // Fall back to stored data
    const token = await db.collection('tokens').findOne({ address: contractaddress });
    if (!token) return fail('Token not found');
    return ok(hexToDec(token.totalSupply));
  }
}

async function tokenbalance(params, { db, provider }) {
  const contractaddress = (params.contractaddress || '').toLowerCase();
  const address = (params.address || '').toLowerCase();
  if (!contractaddress || !address) return fail('Error! Missing contractaddress or address');

  // Call balanceOf on-chain
  try {
    const paddedAddr = address.slice(2).padStart(64, '0');
    const data = '0x70a08231' + paddedAddr;
    const result = await provider.send('eth_call', [
      { to: contractaddress, data }, params.tag || 'latest'
    ]);
    return ok(hexToDec(result));
  } catch {
    // Fall back to stored data
    const bal = await db.collection('token_balances_current').findOne({
      address, token: contractaddress
    });
    return ok(bal ? hexToDec(bal.value) : '0');
  }
}

module.exports = { tokenholderlist, tokeninfo, tokensupply, tokenbalance };
