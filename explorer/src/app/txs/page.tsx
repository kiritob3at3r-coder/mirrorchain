import { fetchApi } from '@/lib/config';
import { shortenHash, formatEth, timeAgo } from '@/lib/utils';
import { AddressLink } from '@/components/AddressLink';
import { Pagination } from '@/components/Pagination';
import Link from 'next/link';

export const dynamic = 'force-dynamic';

export default async function TxsPage({ searchParams }: PageProps<'/txs'>) {
  const sp = await searchParams;
  const page = parseInt((sp?.page as string) || '1');
  const block = sp?.block as string | undefined;
  const limit = 25;

  let data: any = { transactions: [], total: 0 };
  try {
    const blockParam = block ? `&block=${block}` : '';
    data = await fetchApi(`/transactions?page=${page}&limit=${limit}${blockParam}`);
  } catch {}

  const txs = data.transactions || [];
  const totalPages = Math.ceil((data.total || 0) / limit);
  const baseUrl = block ? `/txs?block=${block}` : '/txs';

  return (
    <div className="space-y-4">
      <h1 className="text-xl font-semibold">
        Transactions
        {block && <span className="text-secondary text-base ml-2">in Block #{block}</span>}
      </h1>

      <div className="card overflow-x-auto">
        <table>
          <thead>
            <tr>
              <th>Tx Hash</th>
              <th>Block</th>
              <th>Age</th>
              <th>From</th>
              <th>To</th>
              <th className="text-right">Value</th>
              <th className="text-right">Status</th>
            </tr>
          </thead>
          <tbody>
            {txs.length === 0 && (
              <tr><td colSpan={7} className="text-center text-secondary py-8">No transactions found</td></tr>
            )}
            {txs.map((tx: any) => (
              <tr key={tx.hash}>
                <td><Link href={`/tx/${tx.hash}`} className="mono">{shortenHash(tx.hash)}</Link></td>
                <td><Link href={`/block/${tx.blockNumber}`}>{tx.blockNumber}</Link></td>
                <td className="text-xs text-secondary">{timeAgo(tx.timestamp)}</td>
                <td><AddressLink address={tx.from} /></td>
                <td><AddressLink address={tx.to || tx.contractAddress} isContract={!tx.to} /></td>
                <td className="text-right mono text-xs">{formatEth(tx.value)} ETH</td>
                <td className="text-right">
                  {tx.status === '0x1' || tx.status === 1 ? (
                    <span className="pill pill-success">✓</span>
                  ) : (
                    <span className="pill pill-error">✗</span>
                  )}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>

      <Pagination currentPage={page} totalPages={totalPages} baseUrl={baseUrl} />
    </div>
  );
}
