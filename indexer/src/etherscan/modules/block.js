const { ok, fail } = require('../envelope');

async function getblockreward(params, { db }) {
  const blockno = parseInt(params.blockno);
  if (isNaN(blockno)) return fail('Error! Missing or invalid blockno');

  const block = await db.collection('blocks').findOne({ number: blockno });
  if (!block) return fail('Block not found');

  return ok({
    blockNumber: String(blockno),
    timeStamp: String(block.timestamp),
    blockMiner: block.miner,
    blockReward: '0', // MirrorChain has no block rewards
    uncles: [],
    uncleInclusionReward: '0',
  });
}

async function getblocknobytime(params, { db }) {
  const timestamp = parseInt(params.timestamp);
  const closest = (params.closest || 'before').toLowerCase();
  if (isNaN(timestamp)) return fail('Error! Missing or invalid timestamp');

  let block;
  if (closest === 'before') {
    block = await db.collection('blocks')
      .findOne({ timestamp: { $lte: timestamp } }, { sort: { timestamp: -1 } });
  } else {
    block = await db.collection('blocks')
      .findOne({ timestamp: { $gte: timestamp } }, { sort: { timestamp: 1 } });
  }

  if (!block) return fail('No block found');

  return ok(String(block.number));
}

async function getblockcountdown(params, { db }) {
  return fail('Not supported');
}

module.exports = { getblockreward, getblocknobytime, getblockcountdown };
