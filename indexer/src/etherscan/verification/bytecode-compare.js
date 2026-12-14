/**
 * Bytecode comparison with CBOR metadata stripping and immutable masking.
 *
 * Solc appends CBOR-encoded metadata + 2-byte length at the end of bytecode.
 * Solidity immutable variables are embedded at construction time; the compiler
 * output has placeholder zeros at those positions. maskImmutables() zeroes out
 * those regions in both bytecodes so they can be compared.
 */

function stripCborMetadata(bytecode) {
  if (!bytecode || bytecode.length < 4) return bytecode;

  // Remove 0x prefix for processing
  const hex = bytecode.startsWith('0x') ? bytecode.slice(2) : bytecode;
  if (hex.length < 4) return hex;

  // Last 2 bytes (4 hex chars) = metadata length in bytes
  const metadataLenHex = hex.slice(-4);
  const metadataLen = parseInt(metadataLenHex, 16);

  // Total bytes to strip = metadataLen + 2 (for the length field itself)
  const totalStripBytes = metadataLen + 2;
  const totalStripChars = totalStripBytes * 2;

  if (totalStripChars >= hex.length || metadataLen === 0 || metadataLen > 1000) {
    // Metadata length looks unreasonable, don't strip
    return hex;
  }

  return hex.slice(0, -totalStripChars);
}

/**
 * Zero out immutable variable regions in a hex string.
 * @param {string} hex - Hex bytecode (no 0x prefix)
 * @param {object} immutableReferences - solc immutableReferences map
 *   Keys are AST node IDs, values are arrays of {start, length} (byte offsets)
 */
function maskImmutables(hex, immutableReferences) {
  if (!immutableReferences || typeof immutableReferences !== 'object') return hex;
  let masked = hex;
  for (const refs of Object.values(immutableReferences)) {
    for (const { start, length } of refs) {
      const hexStart = start * 2;
      const hexLen = length * 2;
      if (hexStart + hexLen <= masked.length) {
        masked = masked.slice(0, hexStart) + '0'.repeat(hexLen) + masked.slice(hexStart + hexLen);
      }
    }
  }
  return masked;
}

/**
 * Compare on-chain vs compiled bytecodes.
 * @param {string} onChain - On-chain bytecode (with 0x prefix)
 * @param {string} compiled - Compiled bytecode (with 0x prefix)
 * @param {object|null} immutableReferences - solc immutableReferences map (optional)
 * @returns {{ match: boolean, note?: string, details?: string }}
 */
function compareBytecodes(onChain, compiled, immutableReferences) {
  let a = stripCborMetadata(onChain);
  let b = stripCborMetadata(compiled);

  const normalizations = ['cbor-metadata-stripped'];

  // Apply immutable masking if references provided
  if (immutableReferences && Object.keys(immutableReferences).length > 0) {
    a = maskImmutables(a, immutableReferences);
    b = maskImmutables(b, immutableReferences);
    normalizations.push('immutables-masked');
  }

  if (a === b) return { match: true, normalizations };

  // If runtime bytecodes don't match exactly, check if one is a prefix of the other
  // (constructor arguments appended to creation bytecode)
  if (a.startsWith(b) || b.startsWith(a)) {
    return { match: true, note: 'prefix match', normalizations };
  }

  // Find first divergence for informative error
  const minLen = Math.min(a.length, b.length);
  let divergeAt = -1;
  for (let i = 0; i < minLen; i++) {
    if (a[i] !== b[i]) {
      divergeAt = i;
      break;
    }
  }
  if (divergeAt === -1) divergeAt = minLen; // lengths differ

  const byteOffset = Math.floor(divergeAt / 2);
  const excerptStart = Math.max(0, divergeAt - 8);
  const excerptEnd = Math.min(minLen, divergeAt + 8);
  const onChainExcerpt = a.slice(excerptStart, excerptEnd);
  const compiledExcerpt = b.slice(excerptStart, excerptEnd);

  return {
    match: false,
    onChainLen: a.length,
    compiledLen: b.length,
    details: `First divergence at byte ${byteOffset} (onchain: ...${onChainExcerpt}... vs compiled: ...${compiledExcerpt}...)`,
    normalizations,
  };
}

module.exports = { stripCborMetadata, maskImmutables, compareBytecodes };
