const { ok, fail } = require('../envelope');

async function getstatus(params, { db }) {
  const txhash = (params.txhash || '').toLowerCase();
  if (!txhash) return fail('Error! Missing txhash');

  const receipt = await db.collection('receipts').findOne({ transactionHash: txhash });
  if (!receipt) return fail('Transaction not found');

  return ok({
    isError: receipt.status ? '0' : '1',
    errDescription: receipt.status ? '' : 'execution reverted',
  });
}

async function gettxreceiptstatus(params, { db }) {
  const txhash = (params.txhash || '').toLowerCase();
  if (!txhash) return fail('Error! Missing txhash');

  const receipt = await db.collection('receipts').findOne({ transactionHash: txhash });
  if (!receipt) return fail('Transaction not found');

  return ok({ status: receipt.status ? '1' : '0' });
}

module.exports = { getstatus, gettxreceiptstatus };
