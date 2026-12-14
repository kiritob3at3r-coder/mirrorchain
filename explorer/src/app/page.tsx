import { fetchApi } from '@/lib/config';
import { LiveHomepage } from '@/components/LiveHomepage';

export const dynamic = 'force-dynamic';

async function getStats() {
  try {
    return await fetchApi('/stats');
  } catch {
    return null;
  }
}

async function getLatestBlocks() {
  try {
    const data = await fetchApi('/blocks?limit=8');
    return data.blocks || [];
  } catch {
    return [];
  }
}

async function getLatestTxs() {
  try {
    const data = await fetchApi('/transactions?limit=10');
    return data.transactions || [];
  } catch {
    return [];
  }
}

export default async function Home() {
  const [stats, blocks, txs] = await Promise.all([
    getStats(),
    getLatestBlocks(),
    getLatestTxs(),
  ]);

  return <LiveHomepage initialStats={stats} initialBlocks={blocks} initialTxs={txs} />;
}
