'use client';

import { useState } from 'react';
import { AddressLink } from '@/components/AddressLink';
import { formatEth } from '@/lib/utils';

interface TxTabsProps {
  hash: string;
  logs: any[];
  tokenTransfers: any[];
  internalTxs: any[];
}

export function TxTabs({ hash, logs, tokenTransfers, internalTxs }: TxTabsProps) {
  const [tab, setTab] = useState<'logs' | 'transfers' | 'internal'>('logs');

  return (
    <div className="card">
      <div className="flex border-b border-border">
        <button
          className={`tab-btn ${tab === 'logs' ? 'active' : ''}`}
          onClick={() => setTab('logs')}
        >
          Logs ({logs.length})
        </button>
        <button
          className={`tab-btn ${tab === 'transfers' ? 'active' : ''}`}
          onClick={() => setTab('transfers')}
        >
          Token Transfers ({tokenTransfers.length})
        </button>
        <button
          className={`tab-btn ${tab === 'internal' ? 'active' : ''}`}
          onClick={() => setTab('internal')}
        >
          Internal Txns ({internalTxs.length})
        </button>
      </div>

      <div className="p-4">
        {tab === 'logs' && <LogsView logs={logs} />}
        {tab === 'transfers' && <TransfersView transfers={tokenTransfers} />}
        {tab === 'internal' && <InternalTxsView internalTxs={internalTxs} />}
      </div>
    </div>
  );
}

function LogsView({ logs }: { logs: any[] }) {
  const [rawVisible, setRawVisible] = useState<Record<number, boolean>>({});

  if (logs.length === 0) {
    return <div className="text-center text-secondary text-sm py-4">No logs emitted</div>;
  }

  const toggleRaw = (i: number) => {
    setRawVisible(prev => ({ ...prev, [i]: !prev[i] }));
  };

  return (
    <div className="space-y-4">
      {logs.map((log: any, i: number) => (
        <div key={i} className="bg-bg-input rounded p-3 text-sm space-y-2">
          <div className="flex items-center gap-2">
            <span className="text-secondary font-medium">Log #{log.logIndex ?? i}</span>
            <AddressLink address={log.address} />
          </div>

          {log.decoded ? (
            <div className="space-y-2">
              <div className="flex items-center gap-2 flex-wrap">
                <span className="text-xs px-2 py-0.5 rounded bg-accent/15 text-accent font-medium">
                  {log.decoded.eventName}
                </span>
                <span className="mono text-xs text-secondary break-all">{log.decoded.signature}</span>
              </div>
              <div className="space-y-1">
                {Object.entries(log.decoded.params).map(([name, value]: [string, any]) => (
                  <div key={name} className="flex gap-2 text-xs">
                    <span className="text-accent font-medium min-w-[80px]">{name}:</span>
                    <span className="mono break-all">{String(value)}</span>
                  </div>
                ))}
              </div>
              <button
                onClick={() => toggleRaw(i)}
                className="text-xs text-secondary hover:text-primary underline"
              >
                {rawVisible[i] ? 'Hide Raw' : 'Show Raw'}
              </button>
              {rawVisible[i] && <RawLogData log={log} />}
            </div>
          ) : (
            <RawLogData log={log} />
          )}
        </div>
      ))}
    </div>
  );
}

function RawLogData({ log }: { log: any }) {
  return (
    <>
      <div>
        <div className="text-xs text-secondary mb-1">Topics:</div>
        {(log.topics || []).map((t: string, j: number) => (
          <div key={j} className="mono text-xs break-all">
            <span className="text-muted">[{j}]</span> {t}
          </div>
        ))}
      </div>
      {log.data && log.data !== '0x' && (
        <div>
          <div className="text-xs text-secondary mb-1">Data:</div>
          <div className="mono text-xs break-all bg-background rounded p-2 max-h-24 overflow-y-auto">
            {log.data}
          </div>
        </div>
      )}
    </>
  );
}

function TransfersView({ transfers }: { transfers: any[] }) {
  if (transfers.length === 0) {
    return <div className="text-center text-secondary text-sm py-4">No token transfers</div>;
  }

  return (
    <table>
      <thead>
        <tr>
          <th>Token</th>
          <th>From</th>
          <th>To</th>
          <th className="text-right">Value / ID</th>
        </tr>
      </thead>
      <tbody>
        {transfers.map((t: any, i: number) => (
          <tr key={i}>
            <td>
              <AddressLink address={t.contractAddress || t.token} />
            </td>
            <td><AddressLink address={t.from} /></td>
            <td><AddressLink address={t.to} /></td>
            <td className="text-right mono text-xs">
              {t.tokenId ? `#${t.tokenId}` : t.value || '—'}
            </td>
          </tr>
        ))}
      </tbody>
    </table>
  );
}

function InternalTxsView({ internalTxs }: { internalTxs: any[] }) {
  if (internalTxs.length === 0) {
    return <div className="text-center text-secondary text-sm py-4">No internal transactions</div>;
  }

  const typeBadgeClass = (type: string, error: string | null) => {
    if (error) return 'bg-red-500/10 text-red-500';
    return 'bg-accent/10 text-accent';
  };

  return (
    <div className="overflow-x-auto">
      <table className="w-full text-sm">
        <thead>
          <tr className="border-b border-border text-secondary text-xs">
            <th className="px-4 py-2 text-left">Type</th>
            <th className="px-4 py-2 text-left">From</th>
            <th className="px-4 py-2 text-left">To</th>
            <th className="px-4 py-2 text-right">Value</th>
            <th className="px-4 py-2 text-right">Gas</th>
          </tr>
        </thead>
        <tbody>
          {internalTxs.map((itx: any, i: number) => (
            <tr key={i} className={`border-b border-border ${itx.error ? 'bg-red-500/5' : ''}`}>
              <td className="px-4 py-2">
                <span style={{ marginLeft: `${(itx.depth || 0) * 12}px` }}
                  className={`text-xs px-1.5 py-0.5 rounded inline-block ${typeBadgeClass(itx.type, itx.error)}`}>
                  {(itx.depth || 0) > 0 && <span className="text-secondary mr-1">{'\u2514'}</span>}
                  {itx.type || 'CALL'}
                </span>
              </td>
              <td className="px-4 py-2">
                {itx.from ? <AddressLink address={itx.from} /> : '—'}
              </td>
              <td className="px-4 py-2">
                {itx.to ? <AddressLink address={itx.to} /> : '—'}
              </td>
              <td className="px-4 py-2 text-right mono text-xs">
                {itx.value && itx.value !== '0x0' && itx.value !== '0' ? formatEth(itx.value) : '0'}
              </td>
              <td className="px-4 py-2 text-right mono text-xs text-secondary">
                {itx.gas ? (typeof itx.gas === 'string' && itx.gas.startsWith('0x')
                  ? parseInt(itx.gas, 16).toLocaleString()
                  : Number(itx.gas).toLocaleString()) : '—'}
              </td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}
