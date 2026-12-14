'use client';

import { useState, useEffect } from 'react';
import Link from 'next/link';
import { AddressLink } from '@/components/AddressLink';
import { timeAgo, shortenHash } from '@/lib/utils';
import { getApiUrl } from '@/lib/config';

interface TokenTransfer {
  transactionHash: string;
  blockNumber: number;
  timestamp: number;
  from: string;
  to: string;
  value: string;
  token: string;
  tokenType: string;
  logIndex: number;
}

export function TokenTransfersTab({ address, tokenType }: { address: string; tokenType?: 'ERC-20' | 'ERC-721' }) {
  const [transfers, setTransfers] = useState<TokenTransfer[]>([]);
  const [total, setTotal] = useState(0);
  const [page, setPage] = useState(1);
  const [loading, setLoading] = useState(true);
  const [tokenNames, setTokenNames] = useState<Record<string, { name: string; symbol: string; decimals: number }>>({});

  useEffect(() => {
    setLoading(true);
    fetch(`${getApiUrl()}/address/${address}/token-transfers?page=${page}&limit=25`)
      .then(r => r.json())
      .then(data => {
        let items = data.transfers || [];
        if (tokenType) {
          items = items.filter((t: TokenTransfer) => t.tokenType === tokenType);
        }
        setTransfers(items);
        setTotal(tokenType ? items.length : (data.total || 0));

        // Fetch token metadata for unique tokens
        const uniqueTokens: string[] = [...new Set(items.map((t: TokenTransfer) => t.token))] as string[];
        Promise.all(
          uniqueTokens.map((addr) =>
            fetch(`${getApiUrl()}/token/${addr}`).then(r => r.json()).catch(() => null)
          )
        ).then(results => {
          const names: Record<string, any> = {};
          results.forEach((r: any, i: number) => {
            if (r) names[uniqueTokens[i]] = { name: r.name || 'Unknown', symbol: r.symbol || '???', decimals: r.decimals || 18 };
          });
          setTokenNames(names);
        });
      })
      .catch(() => {})
      .finally(() => setLoading(false));
  }, [address, page, tokenType]);

  if (loading) {
    return <div className="p-4 text-sm text-secondary">Loading transfers...</div>;
  }

  if (transfers.length === 0) {
    return <div className="p-4 text-sm text-secondary">No {tokenType || 'token'} transfers found.</div>;
  }

  const totalPages = Math.ceil(total / 25);
  const isNFT = tokenType === 'ERC-721';

  return (
    <div>
      <div className="text-xs text-secondary px-4 py-2">
        {total.toLocaleString()} transfer{total !== 1 ? 's' : ''} found
      </div>
      <div className="overflow-x-auto">
        <table className="w-full text-sm">
          <thead>
            <tr className="border-b border-border text-secondary text-xs">
              <th className="px-4 py-2 text-left">Tx Hash</th>
              <th className="px-4 py-2 text-left">Age</th>
              <th className="px-4 py-2 text-left">From</th>
              <th className="px-4 py-2 text-left">To</th>
              <th className="px-4 py-2 text-right">{isNFT ? 'Token ID' : 'Value'}</th>
              <th className="px-4 py-2 text-left">Token</th>
            </tr>
          </thead>
          <tbody>
            {transfers.map((t, i) => {
              const meta = tokenNames[t.token];
              const decimals = meta?.decimals || 18;
              let displayVal = '0';
              if (isNFT) {
                displayVal = t.value?.startsWith('0x') ? parseInt(t.value, 16).toString() : t.value;
              } else if (t.value && t.value !== '0x0') {
                try {
                  const raw = BigInt(t.value);
                  const whole = raw / BigInt(10 ** decimals);
                  const frac = raw % BigInt(10 ** decimals);
                  displayVal = whole.toString() + (frac > 0 ? '.' + frac.toString().padStart(decimals, '0').slice(0, 4) : '');
                } catch {
                  displayVal = t.value;
                }
              }

              return (
                <tr key={`${t.transactionHash}-${t.logIndex}`} className="border-b border-border hover:bg-accent/5">
                  <td className="px-4 py-2 mono text-xs">
                    <Link href={`/tx/${t.transactionHash}`} className="text-accent hover:underline">
                      {shortenHash(t.transactionHash)}
                    </Link>
                  </td>
                  <td className="px-4 py-2 text-secondary text-xs">
                    {t.timestamp ? timeAgo(t.timestamp) : '—'}
                  </td>
                  <td className="px-4 py-2">
                    <AddressLink address={t.from} />
                  </td>
                  <td className="px-4 py-2">
                    <AddressLink address={t.to} />
                  </td>
                  <td className="px-4 py-2 text-right mono text-xs">{displayVal}</td>
                  <td className="px-4 py-2 text-xs">
                    <Link href={`/token/${t.token}`} className="text-accent hover:underline">
                      {meta?.symbol || shortenHash(t.token)}
                    </Link>
                  </td>
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>
      {totalPages > 1 && (
        <div className="flex justify-center gap-2 p-3">
          <button disabled={page <= 1} onClick={() => setPage(p => p - 1)} className="btn-sm">Prev</button>
          <span className="text-xs text-secondary py-1">Page {page} of {totalPages}</span>
          <button disabled={page >= totalPages} onClick={() => setPage(p => p + 1)} className="btn-sm">Next</button>
        </div>
      )}
    </div>
  );
}
