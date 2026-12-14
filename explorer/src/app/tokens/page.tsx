import { fetchApi } from '@/lib/config';
import { AddressLink } from '@/components/AddressLink';
import { Pagination } from '@/components/Pagination';
import Link from 'next/link';

export const dynamic = 'force-dynamic';

export default async function TokensPage({ searchParams }: PageProps<'/tokens'>) {
  const sp = await searchParams;
  const page = parseInt((sp?.page as string) || '1');
  const limit = 25;

  let data: any = { tokens: [], total: 0 };
  try {
    data = await fetchApi(`/tokens?page=${page}&limit=${limit}`);
  } catch {}

  const tokens = data.tokens || [];
  const totalPages = Math.ceil((data.total || 0) / limit);

  return (
    <div className="space-y-4">
      <h1 className="text-xl font-semibold">Tokens</h1>

      <div className="card overflow-x-auto">
        <table>
          <thead>
            <tr>
              <th>#</th>
              <th>Token</th>
              <th>Contract</th>
              <th className="text-right">Holders</th>
              <th className="text-right">Transfers</th>
            </tr>
          </thead>
          <tbody>
            {tokens.length === 0 && (
              <tr><td colSpan={5} className="text-center text-secondary py-8">No tokens found</td></tr>
            )}
            {tokens.map((t: any, i: number) => (
              <tr key={t.contractAddress || i}>
                <td className="text-secondary">{(page - 1) * limit + i + 1}</td>
                <td>
                  <Link href={`/token/${t.contractAddress}`} className="font-medium">
                    {t.name || 'Unknown'}
                    {t.symbol && <span className="text-secondary ml-1">({t.symbol})</span>}
                  </Link>
                </td>
                <td><AddressLink address={t.contractAddress} /></td>
                <td className="text-right">{t.holderCount?.toLocaleString() ?? '—'}</td>
                <td className="text-right">{t.transferCount?.toLocaleString() ?? '—'}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>

      <Pagination currentPage={page} totalPages={totalPages} baseUrl="/tokens" />
    </div>
  );
}
