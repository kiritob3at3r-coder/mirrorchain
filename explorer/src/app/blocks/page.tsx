import { fetchApi } from '@/lib/config';
import { timeAgo, gasPercent } from '@/lib/utils';
import { AddressLink } from '@/components/AddressLink';
import { Pagination } from '@/components/Pagination';
import Link from 'next/link';

export const dynamic = 'force-dynamic';

export default async function BlocksPage({ searchParams }: PageProps<'/blocks'>) {
  const sp = await searchParams;
  const page = parseInt((sp?.page as string) || '1');
  const limit = 25;

  let data: any = { blocks: [], total: 0 };
  try {
    data = await fetchApi(`/blocks?page=${page}&limit=${limit}`);
  } catch {}

  const blocks = data.blocks || [];
  const totalPages = Math.ceil((data.total || 0) / limit);

  return (
    <div className="space-y-4">
      <h1 className="text-xl font-semibold">Blocks</h1>

      <div className="card overflow-x-auto">
        <table>
          <thead>
            <tr>
              <th>Block</th>
              <th>Age</th>
              <th>Txns</th>
              <th>Fee Recipient</th>
              <th>Gas Used</th>
              <th className="text-right">Gas %</th>
            </tr>
          </thead>
          <tbody>
            {blocks.length === 0 && (
              <tr><td colSpan={6} className="text-center text-secondary py-8">No blocks found</td></tr>
            )}
            {blocks.map((b: any) => (
              <tr key={b.number}>
                <td><Link href={`/block/${b.number}`} className="font-medium">{b.number?.toLocaleString()}</Link></td>
                <td className="text-xs text-secondary">{timeAgo(b.timestamp)}</td>
                <td>{b.transactionCount ?? 0}</td>
                <td><AddressLink address={b.miner} /></td>
                <td>{(b.gasUsed || 0).toLocaleString()}</td>
                <td className="text-right">
                  <div className="flex items-center justify-end gap-2">
                    <span className="text-xs">{gasPercent(b.gasUsed || 0, b.gasLimit || 1)}%</span>
                    <div className="gas-bar w-16">
                      <div className="gas-bar-fill" style={{ width: `${gasPercent(b.gasUsed || 0, b.gasLimit || 1)}%` }} />
                    </div>
                  </div>
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>

      <Pagination currentPage={page} totalPages={totalPages} baseUrl="/blocks" />
    </div>
  );
}
