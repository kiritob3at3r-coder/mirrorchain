const { ok, fail } = require('../envelope');

async function getlogs(params, { db }) {
  const fromBlock = parseInt(params.fromBlock || params.fromblock || '0');
  const toBlock = parseInt(params.toBlock || params.toblock || '99999999');
  const address = (params.address || '').toLowerCase() || undefined;

  const filter = {
    blockNumber: { $gte: fromBlock, $lte: toBlock },
  };

  if (address) filter.address = address;

  // Topic filters with operators
  const topicFilters = buildTopicFilter(params);
  if (topicFilters.length > 0) {
    filter.$and = (filter.$and || []).concat(topicFilters);
  }

  const logs = await db.collection('logs')
    .find(filter)
    .sort({ blockNumber: 1, logIndex: 1 })
    .limit(1000)
    .toArray();

  const results = logs.map(log => ({
    address: log.address,
    topics: log.topics,
    data: log.data,
    blockNumber: '0x' + log.blockNumber.toString(16),
    timeStamp: '0x' + (log.timestamp || 0).toString(16),
    gasPrice: '0x0',
    gasUsed: '0x0',
    logIndex: '0x' + log.logIndex.toString(16),
    transactionHash: log.transactionHash,
    transactionIndex: '0x' + (log.transactionIndex || 0).toString(16),
  }));

  return ok(results);
}

function buildTopicFilter(params) {
  const filters = [];

  for (let i = 0; i <= 3; i++) {
    const topicVal = params[`topic${i}`];
    if (!topicVal) continue;

    // Support comma-separated topics (OR within a position)
    const topics = topicVal.split(',').map(t => t.trim()).filter(Boolean);
    if (topics.length === 1) {
      filters.push({ [`topics.${i}`]: topics[0] });
    } else if (topics.length > 1) {
      filters.push({ [`topics.${i}`]: { $in: topics } });
    }
  }

  // Handle topic operators (topic0_1_opr, topic1_2_opr, etc.)
  // These define AND/OR between topic positions
  // The filter above already handles individual positions
  // topic0_1_opr=and means both topic0 AND topic1 must match (default)
  // topic0_1_opr=or means either topic0 OR topic1 must match

  // Check for OR operators between topics
  for (let i = 0; i < 3; i++) {
    for (let j = i + 1; j <= 3; j++) {
      const opr = (params[`topic${i}_${j}_opr`] || '').toLowerCase();
      if (opr === 'or' && params[`topic${i}`] && params[`topic${j}`]) {
        // Remove the individual AND filters and replace with OR
        const idxI = filters.findIndex(f => f[`topics.${i}`]);
        const idxJ = filters.findIndex(f => f[`topics.${j}`]);
        if (idxI >= 0 && idxJ >= 0) {
          const filterI = filters[idxI];
          const filterJ = filters[idxJ];
          filters.splice(Math.max(idxI, idxJ), 1);
          filters.splice(Math.min(idxI, idxJ), 1);
          filters.push({ $or: [filterI, filterJ] });
        }
      }
    }
  }

  return filters;
}

module.exports = { getlogs };
