/**
 * Solidity compiler version manager.
 * Loads solc versions on-demand via solc.loadRemoteVersion(), caches in-memory.
 */

const solc = require('solc');

const cache = new Map();

function loadSolcVersion(version) {
  // Normalize version: strip leading 'v' if present
  let ver = version.replace(/^v/i, '');
  // Handle "0.8.28+commit.7893614a" format -> just "v0.8.28+commit.7893614a"
  const fullVer = 'v' + ver;

  if (cache.has(fullVer)) return cache.get(fullVer);

  return new Promise((resolve, reject) => {
    solc.loadRemoteVersion(fullVer, (err, solcSnapshot) => {
      if (err) {
        // Try without the 'v' prefix
        solc.loadRemoteVersion(ver, (err2, solcSnapshot2) => {
          if (err2) {
            // Try just the version number without commit hash
            const shortVer = 'v' + ver.split('+')[0];
            solc.loadRemoteVersion(shortVer, (err3, solcSnapshot3) => {
              if (err3) return reject(new Error(`Failed to load solc ${version}: ${err3.message}`));
              cache.set(fullVer, solcSnapshot3);
              resolve(solcSnapshot3);
            });
          } else {
            cache.set(fullVer, solcSnapshot2);
            resolve(solcSnapshot2);
          }
        });
      } else {
        cache.set(fullVer, solcSnapshot);
        resolve(solcSnapshot);
      }
    });
  });
}

module.exports = { loadSolcVersion };
