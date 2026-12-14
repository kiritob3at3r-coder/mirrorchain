/**
 * Etherscan-compatible API router.
 * Dispatches on ?module=X&action=Y (GET and POST).
 * Falls through to existing path-based routes if no module param.
 */

const { Router } = require('express');
const { ok, fail } = require('./envelope');

// Module handlers
const account = require('./modules/account');
const contract = require('./modules/contract');
const transaction = require('./modules/transaction');
const block = require('./modules/block');
const logs = require('./modules/logs');
const token = require('./modules/token');
const stats = require('./modules/stats');
const proxy = require('./modules/proxy');
const faucet = require('./modules/faucet');

const modules = {
  account,
  contract,
  transaction,
  block,
  logs,
  token,
  stats,
  proxy,
  faucet,
};

function createEtherscanRouter(db, provider) {
  const router = Router();

  async function handleRequest(req, res, next) {
    // Merge query + body params (forge uses query, hardhat uses body)
    const params = { ...req.body, ...req.query };
    const moduleName = (params.module || '').toLowerCase();
    const action = (params.action || '').toLowerCase();

    // No module param -> fall through to existing path-based routes
    if (!moduleName) return next();

    const handler = modules[moduleName];
    if (!handler) {
      return res.json(fail('Error! Missing Or invalid Module name'));
    }

    const actionFn = handler[action];
    if (!actionFn) {
      return res.json(fail(`Error! Missing Or invalid Action name`));
    }

    try {
      const result = await actionFn(params, { db, provider });
      res.json(result);
    } catch (e) {
      console.error(`Etherscan API error [${moduleName}.${action}]:`, e.message);
      res.json(fail('Error! ' + e.message));
    }
  }

  router.get('/api', handleRequest);
  router.post('/api', handleRequest);

  return router;
}

module.exports = { createEtherscanRouter };
