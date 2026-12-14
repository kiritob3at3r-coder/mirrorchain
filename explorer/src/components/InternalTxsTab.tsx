'use client';

import { useState, useEffect } from 'react';
import Link from 'next/link';
import { AddressLink } from '@/components/AddressLink';
import { formatEth, timeAgo, shortenHash } from '@/lib/utils';
import { getApiUrl } from '@/lib/config';

interface InternalTx {
  transactionHash: string;
  blockNumber: number;
  timestamp: number;
  traceIndex: number;
  depth: number;
  type: string;
  from: string | null;
  to: string | null;
  value: string;
  gas: string;
  gasUsed: string;
  error: string | null;
}

export function InternalTxsTab({ address }: { address: string }) {
  const [txs, setTxs] = useState<InternalTx[]>([]);
  const [total, setTotal] = useState(0);
  const [page, setPage] = useState(1);
  const [loading, setLoading] = useState(true);
  const [valueOnly, setValueOnly] = useState(true);

  const addr = address.toLowerCase();

  useEffect(() => {
    setLoading(true);
    const params = new URLSearchParams({
      page: String(page),
      limit: '25',
    });
    if (valueOnly) params.set('valueOnly', '1');

    fetch(`${getApiUrl()}/address/${address}/internal-txs?${params}`)
      .then(r => r.json())
      .then(data => {
        setTxs(data.internalTxs || []);
        setTotal(data.total || 0);
      })
      .catch(() => {})
      .finally(() => setLoading(false));
  }, [address, page, valueOnly]);

  // Reset to page 1 when toggling filter
  function handleToggle() {
    setPage(1);
    setValueOnly(v => !v);
  }

  if (loading) {
    return <div className="p-4 text-sm text-secondary">Loading internal transactions...</div>;
  }

  const totalPages = Math.ceil(total / 25);

  function getDirection(itx: InternalTx): 'IN' | 'OUT' | 'SELF' {
    const from = itx.from?.toLowerCase();
    const to = itx.to?.toLowerCase();
    if (from === addr && to === addr) return 'SELF';
    if (from === addr) return 'OUT';
    return 'IN';
  }

  function directionPill(dir: 'IN' | 'OUT' | 'SELF') {
    if (dir === 'IN') return <span className="pill pill-success text-xs">IN</span>;
    if (dir === 'OUT') return <span className="pill pill-warning text-xs">OUT</span>;
    return <span className="pill pill-info text-xs">SELF</span>;
  }

  return (
    <div>
      <div className="flex items-center justify-between px-4 py-2">
        <span className="text-xs text-secondary">
          {total.toLocaleString()} internal transaction{total !== 1 ? 's' : ''} found
        </span>
        <label className="flex items-center gap-2 text-xs text-secondary cursor-pointer select-none">
          <input
            type="checkbox"
            checked={valueOnly}
            onChange={handleToggle}
            className="accent-accent"
          />
          Value transfers only
        </label>
      </div>

      {txs.length === 0 ? (
        <div className="p-4 text-sm text-secondary">
          {valueOnly
            ? 'No value-bearing internal transactions found. Try turning off the filter.'
            : 'No internal transactions found.'}
        </div>
      ) : (
        <>
          <div className="overflow-x-auto">
            <table className="w-full text-sm">
              <thead>
                <tr className="border-b border-border text-secondary text-xs">
                  <th className="px-4 py-2 text-left">Parent Tx Hash</th>
                  <th className="px-4 py-2 text-left">Age</th>
                  <th className="px-4 py-2 text-left">Direction</th>
                  <th className="px-4 py-2 text-left">From</th>
                  <th className="px-4 py-2 text-left">To</th>
                  <th className="px-4 py-2 text-right">Value</th>
                  <th className="px-4 py-2 text-center">Status</th>
                </tr>
              </thead>
              <tbody>
                {txs.map((itx) => {
                  const dir = getDirection(itx);
                  const hasValue = itx.value && itx.value !== '0x0';
                  return (
                    <tr key={`${itx.transactionHash}-${itx.traceIndex}`} className="border-b border-border hover:bg-accent/5">
                      <td className="px-4 py-2 mono text-xs">
                        <Link href={`/tx/${itx.transactionHash}`} className="text-accent hover:underline">
                          {shortenHash(itx.transactionHash)}
                        </Link>
                      </td>
                      <td className="px-4 py-2 text-secondary text-xs whitespace-nowrap">
                        {itx.timestamp ? timeAgo(itx.timestamp) : '—'}
                      </td>
                      <td className="px-4 py-2">
                        {directionPill(dir)}
                      </td>
                      <td className="px-4 py-2">
                        {itx.from ? <AddressLink address={itx.from} /> : '—'}
                      </td>
                      <td className="px-4 py-2">
                        {itx.to ? <AddressLink address={itx.to} /> : <span className="text-xs text-secondary italic">Contract Creation</span>}
                      </td>
                      <td className="px-4 py-2 text-right mono text-xs">
                        {hasValue ? `${formatEth(itx.value)} ETH` : '0'}
                      </td>
                      <td className="px-4 py-2 text-center">
                        {itx.error
                          ? <span className="text-xs text-error" title={itx.error}>fail</span>
                          : <span className="text-xs text-success">ok</span>}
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
        </>
      )}
    </div>
  );
}
