const { ok, fail } = require('../envelope');

// Proxy module: forward eth_* calls to the provider
// Action names are the RPC method names (e.g. eth_blockNumber, eth_getBlockByNumber)

async function handleProxy(params, { provider }) {
  const action = params.action || '';

  // Map Etherscan proxy actions to RPC methods
  const rpcParams = buildRpcParams(action, params);
  if (!rpcParams) {
    return fail(`Error! Missing or unsupported action: ${action}`);
  }

  const result = await provider.send(rpcParams.method, rpcParams.params);
  return { jsonrpc: '2.0', id: 1, result };
}

function buildRpcParams(action, params) {
  switch (action) {
    case 'eth_blocknumber':
      return { method: 'eth_blockNumber', params: [] };
    case 'eth_getblockbynumber':
      return { method: 'eth_getBlockByNumber', params: [params.tag || 'latest', params.boolean === 'true'] };
    case 'eth_getblockbyhash':
      return { method: 'eth_getBlockByHash', params: [params.hash, params.boolean === 'true'] };
    case 'eth_gettransactioncount':
      return { method: 'eth_getTransactionCount', params: [params.address, params.tag || 'latest'] };
    case 'eth_gettransactionbyhash':
      return { method: 'eth_getTransactionByHash', params: [params.txhash] };
    case 'eth_gettransactionbyblockhashandindex':
      return { method: 'eth_getTransactionByBlockHashAndIndex', params: [params.hash, params.index] };
    case 'eth_gettransactionbyblocknumberandindex':
      return { method: 'eth_getTransactionByBlockNumberAndIndex', params: [params.tag, params.index] };
    case 'eth_gettransactionreceipt':
      return { method: 'eth_getTransactionReceipt', params: [params.txhash] };
    case 'eth_getcode':
      return { method: 'eth_getCode', params: [params.address, params.tag || 'latest'] };
    case 'eth_getstorageat':
      return { method: 'eth_getStorageAt', params: [params.address, params.position, params.tag || 'latest'] };
    case 'eth_getbalance':
      return { method: 'eth_getBalance', params: [params.address, params.tag || 'latest'] };
    case 'eth_call':
      return { method: 'eth_call', params: [{ to: params.to, data: params.data }, params.tag || 'latest'] };
    case 'eth_gasPrice':
    case 'eth_gasprice':
      return { method: 'eth_gasPrice', params: [] };
    case 'eth_estimategas':
      return { method: 'eth_estimateGas', params: [{ to: params.to, value: params.value, data: params.data, from: params.from }] };
    case 'eth_sendrawtransaction':
      return { method: 'eth_sendRawTransaction', params: [params.hex] };
    case 'eth_chainid':
      return { method: 'eth_chainId', params: [] };
    default:
      // Try passing action as-is (handles eth_blockNumber etc.)
      if (action.startsWith('eth_')) {
        return { method: action, params: [] };
      }
      return null;
  }
}

// Export each known proxy action, plus a catch-all via Proxy
const knownActions = [
  'eth_blocknumber', 'eth_getblockbynumber', 'eth_getblockbyhash',
  'eth_gettransactioncount', 'eth_gettransactionbyhash',
  'eth_gettransactionbyblockhashandindex', 'eth_gettransactionbyblocknumberandindex',
  'eth_gettransactionreceipt', 'eth_getcode', 'eth_getstorageat',
  'eth_getbalance', 'eth_call', 'eth_gasprice', 'eth_estimategas',
  'eth_sendrawtransaction', 'eth_chainid',
];

const exports_ = {};
for (const a of knownActions) {
  exports_[a] = handleProxy;
}

// Use a Proxy to handle any eth_* action dynamically
module.exports = new Proxy(exports_, {
  get(target, prop) {
    if (prop in target) return target[prop];
    if (typeof prop === 'string' && prop.startsWith('eth_')) return handleProxy;
    return undefined;
  }
});
