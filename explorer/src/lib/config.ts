// Server-side API URL (used in SSR server components — reads from runtime env)
export const API_URL = process.env.API_URL || 'http://127.0.0.1:9050';

// Chain display name
export const CHAIN_NAME = process.env.NEXT_PUBLIC_CHAIN_NAME || 'MirrorChain DevNet';

// ── Client-side URL helpers (derive from page origin at runtime) ────────

/** WebSocket URL for the indexer live feed: wss://<host>/live or ws://<host>/live */
export function getIndexerWsUrl(): string {
  if (typeof window === 'undefined') return 'ws://127.0.0.1:9050';
  const proto = window.location.protocol === 'https:' ? 'wss:' : 'ws:';
  return `${proto}//${window.location.host}/live`;
}

/** RPC URL for client-side eth_call: same-origin /rpc */
export function getRpcUrl(): string {
  if (typeof window === 'undefined') return 'http://127.0.0.1:9045';
  return `${window.location.origin}/rpc`;
}

/** API base URL for client-side fetches: same-origin /api */
export function getApiUrl(): string {
  if (typeof window === 'undefined') return API_URL;
  return `${window.location.origin}/api`;
}

// Legacy exports for server-side SSR usage (these still go to localhost from the container)
export const RPC_URL = process.env.MIRROR_RPC_URL || 'http://127.0.0.1:9045';

export async function fetchApi(path: string) {
  const res = await fetch(`${API_URL}/api${path}`, { cache: 'no-store' });
  if (!res.ok) throw new Error(`API error: ${res.status}`);
  return res.json();
}
