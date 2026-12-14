/**
 * API key validation and rate limiting.
 * Read endpoints accept any key (or none). Faucet requires a valid key.
 */

const API_KEYS = (process.env.API_KEYS || '').split(',').map(k => k.trim()).filter(Boolean);
const FAUCET_UNLIMITED_KEYS = (process.env.FAUCET_UNLIMITED_KEYS || '').split(',').map(k => k.trim()).filter(Boolean);

function isValidKey(key) {
  if (API_KEYS.length === 0) return true; // no keys configured -> open
  return API_KEYS.includes(key);
}

function isFaucetUnlimited(key) {
  return FAUCET_UNLIMITED_KEYS.includes(key);
}

module.exports = { isValidKey, isFaucetUnlimited, API_KEYS };
