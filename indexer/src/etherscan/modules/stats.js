const { ok, fail } = require('../envelope');

async function ethsupply(params, { db }) {
  // MirrorChain doesn't have a fixed supply, return a placeholder
  return ok('1000000000000000000000000000'); // 1 billion ETH in wei
}

async function ethprice(params, { db }) {
  return ok({ ethbtc: '0', ethbtc_timestamp: String(Math.floor(Date.now() / 1000)), ethusd: '0', ethusd_timestamp: String(Math.floor(Date.now() / 1000)) });
}

async function chainsize(params, { db }) {
  return fail('Not supported');
}

async function mirrorstatus(params, { db }) {
  const lastBlock = await db.collection('blocks').findOne({}, { sort: { number: -1 } });
  const txCount = await db.collection('transactions').countDocuments();
  const addressCount = await db.collection('addresses').countDocuments();
  const tokenCount = await db.collection('tokens').countDocuments();
  return ok({
    headBlock: lastBlock?.number || 0,
    totalTransactions: txCount,
    totalAddresses: addressCount,
    totalTokens: tokenCount,
  });
}

module.exports = { ethsupply, ethprice, chainsize, mirrorstatus };
