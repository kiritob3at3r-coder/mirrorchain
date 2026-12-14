export function shortenHash(hash: string, chars = 6): string {
  if (!hash) return '';
  return `${hash.slice(0, chars + 2)}...${hash.slice(-chars)}`;
}

export function shortenAddress(addr: string): string {
  if (!addr) return '';
  return `${addr.slice(0, 6)}...${addr.slice(-4)}`;
}

export function formatEth(weiHex: string): string {
  try {
    const wei = BigInt(weiHex || '0');
    const eth = Number(wei) / 1e18;
    if (eth === 0) return '0';
    if (eth < 0.0001) return '< 0.0001';
    return eth.toLocaleString(undefined, { maximumFractionDigits: 6 });
  } catch {
    return '0';
  }
}

export function formatGwei(weiHex: string | number): string {
  try {
    const wei = typeof weiHex === 'number' ? weiHex : parseInt(String(weiHex), 16);
    const gwei = wei / 1e9;
    return gwei.toFixed(2);
  } catch {
    return '0';
  }
}

export function formatNumber(n: number | string): string {
  const num = typeof n === 'string' ? parseInt(n) : n;
  return num.toLocaleString();
}

export function hexToNumber(hex: string): number {
  if (!hex) return 0;
  return parseInt(hex, 16);
}

export function timeAgo(timestamp: number): string {
  const now = Date.now() / 1000;
  const diff = Math.floor(now - timestamp);
  if (diff < 5) return 'just now';
  if (diff < 60) return `${diff}s ago`;
  if (diff < 3600) return `${Math.floor(diff / 60)}m ago`;
  if (diff < 86400) return `${Math.floor(diff / 3600)}h ago`;
  return `${Math.floor(diff / 86400)}d ago`;
}

export function formatTimestamp(ts: number): string {
  return new Date(ts * 1000).toUTCString();
}

export function gasPercent(used: number, limit: number): string {
  if (!limit) return '0';
  return ((used / limit) * 100).toFixed(1);
}

export function formatTokenSupply(rawSupply: string, decimals: number): string {
  try {
    if (!rawSupply || rawSupply === '0x' || rawSupply === '0x0') return '0';
    const raw = BigInt(rawSupply);
    const ZERO = BigInt(0);
    if (raw === ZERO) return '0';
    if (decimals === 0) return raw.toLocaleString();
    const divisor = BigInt(10) ** BigInt(decimals);
    const whole = raw / divisor;
    const frac = raw % divisor;
    if (frac === ZERO) return whole.toLocaleString();
    const fracStr = frac.toString().padStart(decimals, '0').replace(/0+$/, '');
    return `${whole.toLocaleString()}.${fracStr.slice(0, 4)}`;
  } catch {
    return '0';
  }
}

export function identicon(address: string): string {
  // Simple hash-based color for identicon
  if (!address) return '#666';
  let hash = 0;
  for (let i = 0; i < address.length; i++) {
    hash = address.charCodeAt(i) + ((hash << 5) - hash);
  }
  const h = hash % 360;
  return `hsl(${h}, 70%, 50%)`;
}
