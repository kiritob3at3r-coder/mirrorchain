/**
 * Etherscan-compatible JSON envelope helpers.
 */

function ok(result) {
  return { status: '1', message: 'OK', result };
}

function fail(message, result) {
  return { status: '0', message: message || 'NOTOK', result: result || '' };
}

module.exports = { ok, fail };
