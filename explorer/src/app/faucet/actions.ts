'use server';

const INDEXER_URL = process.env.NEXT_PUBLIC_INDEXER_URL || process.env.INDEXER_URL || 'http://127.0.0.1:9050';
const FAUCET_API_KEY = process.env.FAUCET_API_KEY || 'mirrorchain-std-001';

export type FaucetResult = {
  ok: boolean;
  message: string;
  txHash?: string;
  status?: 'confirmed' | 'unconfirmed' | 'reverted' | 'error';
};

export async function faucetDrip(address: string, amount: number): Promise<FaucetResult> {
  // Validate address
  if (!/^0x[0-9a-fA-F]{40}$/.test(address)) {
    return { ok: false, message: 'Invalid Ethereum address', status: 'error' };
  }

  try {
    const url = `${INDEXER_URL}/api?module=faucet&action=request&address=${encodeURIComponent(address)}&amount=${encodeURIComponent(amount)}&apikey=${encodeURIComponent(FAUCET_API_KEY)}`;
    const res = await fetch(url);
    const json = await res.json();

    if (json.status === '1') {
      const result = typeof json.result === 'string' ? { message: json.result } : json.result;
      const isUnconfirmed = result.status === 'unconfirmed';
      return {
        ok: true,
        message: result.message || `Sent ETH to ${address}`,
        txHash: result.txHash,
        status: isUnconfirmed ? 'unconfirmed' : 'confirmed',
      };
    } else {
      // Error — check if result contains txHash (reverted tx)
      const result = typeof json.result === 'object' && json.result ? json.result : null;
      return {
        ok: false,
        message: json.message || 'Faucet request failed',
        txHash: result?.txHash,
        status: result?.txHash ? 'reverted' : 'error',
      };
    }
  } catch (e: any) {
    return { ok: false, message: `Failed to connect to indexer: ${e.message}`, status: 'error' };
  }
}

export async function faucetStatus(address: string): Promise<{
  received24h: number;
  remaining24h: number;
  nextFreeAt: string | null;
  dailyBudgetEth: number;
  defaultAmountEth: number;
  minAmountEth: number;
  maxAmountEth: number;
  isDelegated?: boolean;
  delegateAddress?: string;
} | null> {
  try {
    const url = `${INDEXER_URL}/api?module=faucet&action=status&address=${encodeURIComponent(address)}&apikey=${encodeURIComponent(FAUCET_API_KEY)}`;
    const res = await fetch(url);
    const json = await res.json();

    if (json.status === '1' && json.result) {
      return json.result;
    }
    return null;
  } catch {
    return null;
  }
}
