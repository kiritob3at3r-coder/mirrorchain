'use client';

import { useState } from 'react';
import Link from 'next/link';
import { AddressLink } from '@/components/AddressLink';
import { shortenHash, timeAgo } from '@/lib/utils';

interface TokenTabsProps {
  address: string;
  transfers: any[];
  holders: any[];
  decimals: number;
  totalSupply: string;
}

export function TokenTabs({ address, transfers, holders, decimals, totalSupply }: TokenTabsProps) {
  const [tab, setTab] = useState<'transfers' | 'holders'>('transfers');

  return (
    <div className="card">
      <div className="flex border-b border-border">
        <button
          className={`tab-btn ${tab === 'transfers' ? 'active' : ''}`}
          onClick={() => setTab('transfers')}
        >
          Transfers
        </button>
        <button
          className={`tab-btn ${tab === 'holders' ? 'active' : ''}`}
          onClick={() => setTab('holders')}
        >
          Holders ({holders.length})
        </button>
      </div>

      <div>
        {tab === 'transfers' && <TransfersTable transfers={transfers} decimals={decimals} />}
        {tab === 'holders' && <HoldersTable holders={holders} decimals={decimals} totalSupply={totalSupply} />}
      </div>
    </div>
  );
}

function TransfersTable({ transfers, decimals }: { transfers: any[]; decimals: number }) {
  if (transfers.length === 0) {
    return <div className="p-4 text-center text-secondary text-sm">No transfers found</div>;
  }

  return (
    <div className="overflow-x-auto">
      <table>
        <thead>
          <tr>
            <th>Tx Hash</th>
            <th>Age</th>
            <th>From</th>
            <th>To</th>
            <th className="text-right">Value</th>
          </tr>
        </thead>
        <tbody>
          {transfers.map((t: any, i: number) => (
            <tr key={i}>
              <td>
                <Link href={`/tx/${t.transactionHash}`} className="mono">
                  {shortenHash(t.transactionHash)}
                </Link>
              </td>
              <td className="text-xs text-secondary">{timeAgo(t.timestamp)}</td>
              <td><AddressLink address={t.from} /></td>
              <td><AddressLink address={t.to} /></td>
              <td className="text-right mono text-xs">
                {t.tokenId
                  ? `#${t.tokenId}`
                  : decimals > 0
                    ? (parseFloat(t.value || '0') / Math.pow(10, decimals)).toLocaleString(undefined, { maximumFractionDigits: 4 })
                    : t.value || '0'}
              </td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

function HoldersTable({ holders, decimals, totalSupply }: { holders: any[]; decimals: number; totalSupply: string }) {
  if (holders.length === 0) {
    return <div className="p-4 text-center text-secondary text-sm">No holders found</div>;
  }

  const total = parseFloat(totalSupply) || 1;

  return (
    <div className="overflow-x-auto">
      <table>
        <thead>
          <tr>
            <th>#</th>
            <th>Address</th>
            <th className="text-right">Balance</th>
            <th className="text-right">% of Supply</th>
          </tr>
        </thead>
        <tbody>
          {holders.map((h: any, i: number) => {
            const bal = parseFloat(h.balance || '0');
            const pct = (bal / total) * 100;
            const displayBal = decimals > 0
              ? (bal / Math.pow(10, decimals)).toLocaleString(undefined, { maximumFractionDigits: 4 })
              : bal.toLocaleString();

            return (
              <tr key={i}>
                <td className="text-secondary">{i + 1}</td>
                <td><AddressLink address={h.address} /></td>
                <td className="text-right mono text-xs">{displayBal}</td>
                <td className="text-right">
                  <div className="flex items-center justify-end gap-2">
                    <span className="text-xs">{pct.toFixed(2)}%</span>
                    <div className="gas-bar w-20">
                      <div className="gas-bar-fill" style={{ width: `${Math.min(pct, 100)}%` }} />
                    </div>
                  </div>
                </td>
              </tr>
            );
          })}
        </tbody>
      </table>
    </div>
  );
}
