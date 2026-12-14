import { fetchApi } from '@/lib/config';
import { AddressLink } from '@/components/AddressLink';
import Link from 'next/link';

export const dynamic = 'force-dynamic';

export default async function SearchPage({ searchParams }: PageProps<'/search'>) {
  const sp = await searchParams;
  const q = (sp?.q as string) || '';

  if (!q) {
    return (
      <div className="card p-8 text-center">
        <h2 className="text-xl font-semibold mb-2">Search</h2>
        <p className="text-secondary">Enter a transaction hash, address, or block number.</p>
      </div>
    );
  }

  let data: any = null;
  try {
    data = await fetchApi(`/search?q=${encodeURIComponent(q)}`);
  } catch {}

  const results = data?.results || [];
  const blocks = results.filter((r: any) => r.type === 'block');
  const transactions = results.filter((r: any) => r.type === 'transaction');
  const addresses = results.filter((r: any) => r.type === 'address');
  const tokens = results.filter((r: any) => r.type === 'token');

  return (
    <div className="space-y-4">
      <h1 className="text-xl font-semibold">
        Search Results for <span className="mono text-accent">{q}</span>
      </h1>

      {results.length === 0 ? (
        <div className="card p-8 text-center text-secondary">
          No results found.
        </div>
      ) : (
        <div className="space-y-4">
          {blocks.length > 0 && (
            <div className="card">
              <div className="card-header">Blocks</div>
              <div className="divide-y divide-border">
                {blocks.map((b: any) => (
                  <div key={b.value} className="px-4 py-2 text-sm">
                    <Link href={`/block/${b.value}`}>Block #{b.value?.toLocaleString()}</Link>
                  </div>
                ))}
              </div>
            </div>
          )}

          {transactions.length > 0 && (
            <div className="card">
              <div className="card-header">Transactions</div>
              <div className="divide-y divide-border">
                {transactions.map((tx: any) => (
                  <div key={tx.value} className="px-4 py-2 text-sm">
                    <Link href={`/tx/${tx.value}`} className="mono">{tx.value}</Link>
                  </div>
                ))}
              </div>
            </div>
          )}

          {addresses.length > 0 && (
            <div className="card">
              <div className="card-header">Addresses</div>
              <div className="divide-y divide-border">
                {addresses.map((a: any) => (
                  <div key={a.value} className="px-4 py-2 text-sm">
                    <AddressLink address={a.value} full />
                  </div>
                ))}
              </div>
            </div>
          )}

          {tokens.length > 0 && (
            <div className="card">
              <div className="card-header">Tokens</div>
              <div className="divide-y divide-border">
                {tokens.map((t: any) => (
                  <div key={t.value} className="px-4 py-2 text-sm">
                    <Link href={`/token/${t.value}`}>
                      {t.name || 'Unknown'} {t.symbol && `(${t.symbol})`}
                    </Link>
                  </div>
                ))}
              </div>
            </div>
          )}
        </div>
      )}
    </div>
  );
}
