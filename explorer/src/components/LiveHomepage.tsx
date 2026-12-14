'use client';

import { useState, useCallback, useRef, useEffect } from 'react';
import { useWebSocket } from '@/lib/ws';
import { getApiUrl } from '@/lib/config';
import Link from 'next/link';
import { AddressLink } from '@/components/AddressLink';
import { StatsCard } from '@/components/StatsCard';
import { shortenHash, formatEth, timeAgo, gasPercent } from '@/lib/utils';

interface Props {
  initialStats: any;
  initialBlocks: any[];
  initialTxs: any[];
}

export function LiveHomepage({ initialStats, initialBlocks, initialTxs }: Props) {
  const [stats, setStats] = useState(initialStats);
  const [blocks, setBlocks] = useState(initialBlocks);
  const [txs, setTxs] = useState(initialTxs);
  const [newBlockIds, setNewBlockIds] = useState<Set<number>>(new Set());
  const [newTxIds, setNewTxIds] = useState<Set<string>>(new Set());

  // Track the highest block number we've rendered — monotonicity guard
  const highWaterMark = useRef(
    initialBlocks.length > 0 ? Math.max(...initialBlocks.map((b: any) => b.number)) : 0
  );

  // Re-seed from REST on (re)connect so stale WS can never override fresh REST data
  const onStateChange = useCallback((state: string) => {
    if (state === 'connected') {
      fetch(`${getApiUrl()}/blocks?limit=8`)
        .then(r => r.json())
        .then(data => {
          const fresh = data.blocks || [];
          if (fresh.length > 0) {
            const freshMax = Math.max(...fresh.map((b: any) => b.number));
            if (freshMax > highWaterMark.current) {
              highWaterMark.current = freshMax;
              setBlocks(fresh);
            }
          }
        })
        .catch(() => {});
    }
  }, []);

  const onMessage = useCallback((msg: any) => {
    if (msg.type === 'headers' && Array.isArray(msg.data)) {
      // Monotonicity: only accept headers newer than our high water mark
      const fresh = msg.data.filter((b: any) => b.number > highWaterMark.current);
      if (fresh.length === 0) return;

      // Update high water mark
      const maxNum = Math.max(...fresh.map((b: any) => b.number));
      highWaterMark.current = maxNum;

      setBlocks(prev => {
        const merged = [...fresh, ...prev];
        const unique = merged.filter((b: any, i: number, arr: any[]) =>
          arr.findIndex(x => x.number === b.number) === i
        );
        return unique.sort((a: any, b: any) => b.number - a.number).slice(0, 8);
      });
      const nums = fresh.map((b: any) => b.number);
      setNewBlockIds(prev => {
        const next = new Set(prev);
        nums.forEach((n: number) => next.add(n));
        return next;
      });
      setTimeout(() => {
        setNewBlockIds(prev => {
          const next = new Set(prev);
          nums.forEach((n: number) => next.delete(n));
          return next;
        });
      }, 1500);
    }

    if (msg.type === 'block' && msg.data) {
      // Monotonicity: ignore blocks older than what we've seen
      if (msg.data.number <= highWaterMark.current) return;
      highWaterMark.current = msg.data.number;

      setBlocks(prev => {
        if (prev.some((b: any) => b.number === msg.data.number)) return prev;
        return [msg.data, ...prev].slice(0, 8);
      });
      setNewBlockIds(prev => new Set(prev).add(msg.data.number));
      setTimeout(() => {
        setNewBlockIds(prev => {
          const next = new Set(prev);
          next.delete(msg.data.number);
          return next;
        });
      }, 1500);
    }

    if (msg.type === 'txs' && Array.isArray(msg.data)) {
      setTxs(prev => {
        const existing = new Set(prev.map((t: any) => t.hash));
        const newTxs = msg.data.filter((t: any) => !existing.has(t.hash));
        if (newTxs.length === 0) return prev;
        return [...newTxs, ...prev].slice(0, 10);
      });
      const ids = msg.data.map((t: any) => t.hash);
      setNewTxIds(prev => {
        const next = new Set(prev);
        ids.forEach((id: string) => next.add(id));
        return next;
      });
      setTimeout(() => {
        setNewTxIds(prev => {
          const next = new Set(prev);
          ids.forEach((id: string) => next.delete(id));
          return next;
        });
      }, 1500);
    }

    if (msg.type === 'stats' && msg.data) {
      setStats((prev: any) => ({ ...prev, ...msg.data }));
    }
  }, []);

  useWebSocket(onMessage, onStateChange);

  return (
    <div className="space-y-6">
      {/* Stats card overlaps hero */}
      <StatsCard initialStats={stats} />

      {/* Blocks + Txs two-column */}
      <div className="grid grid-cols-1 lg:grid-cols-2 gap-6">
        {/* Latest Blocks */}
        <div className="card">
          <div className="card-header flex items-center justify-between">
            <span>Latest Blocks</span>
            <Link href="/blocks" className="text-xs text-accent hover:underline">View all Blocks &rarr;</Link>
          </div>
          <div className="divide-y divide-border">
            {blocks.length === 0 && (
              <div className="p-4 text-center text-secondary text-sm">No blocks indexed yet</div>
            )}
            {blocks.map((b: any) => (
              <div
                key={b.number}
                className={`flex items-center gap-3 px-4 py-3 text-sm ${newBlockIds.has(b.number) ? 'live-slide-in' : ''}`}
              >
                <div className="icon-tile icon-tile-block">Bk</div>
                <div className="flex-1 min-w-0">
                  <div className="flex items-center gap-2 flex-wrap">
                    <Link href={`/block/${b.number}`} className="font-medium">{b.number?.toLocaleString()}</Link>
                    {b.isLocal ? (
                      <span className="pill pill-local text-[10px]">local</span>
                    ) : (
                      <span className="pill pill-mainnet text-[10px]">mainnet</span>
                    )}
                    <span className="text-muted text-xs">{timeAgo(b.timestamp)}</span>
                  </div>
                  <div className="text-xs text-secondary truncate mt-0.5">
                    {b.transactionCount ?? 0} txns &middot; Gas {gasPercent(b.gasUsed || 0, b.gasLimit || 1)}%
                  </div>
                </div>
                <div className="text-right text-xs text-secondary hidden sm:block">
                  <div className="text-muted text-[10px]">Fee Recipient</div>
                  <AddressLink address={b.miner} />
                </div>
              </div>
            ))}
          </div>
        </div>

        {/* Latest Transactions */}
        <div className="card">
          <div className="card-header flex items-center justify-between">
            <span>Latest Transactions</span>
            <Link href="/txs" className="text-xs text-accent hover:underline">View all Transactions &rarr;</Link>
          </div>
          <div className="divide-y divide-border">
            {txs.length === 0 && (
              <div className="p-4 text-center text-secondary text-sm">No local transactions yet</div>
            )}
            {txs.map((tx: any) => (
              <div
                key={tx.hash}
                className={`flex items-center gap-3 px-4 py-3 text-sm ${newTxIds.has(tx.hash) ? 'live-slide-in' : ''}`}
              >
                <div className="icon-tile icon-tile-tx">Tx</div>
                <div className="flex-1 min-w-0">
                  <div className="flex items-center gap-2 flex-wrap">
                    <Link href={`/tx/${tx.hash}`} className="mono">{shortenHash(tx.hash)}</Link>
                    <span className="pill pill-local text-[10px]">local</span>
                    <span className="text-muted text-xs">{timeAgo(tx.timestamp)}</span>
                  </div>
                  <div className="text-xs text-secondary truncate mt-0.5">
                    From <AddressLink address={tx.from} /> To <AddressLink address={tx.to || tx.contractAddress} isContract={!tx.to} />
                  </div>
                </div>
                <div className="text-right">
                  <span className="text-xs mono">{formatEth(tx.value)} ETH</span>
                </div>
              </div>
            ))}
          </div>
        </div>
      </div>
    </div>
  );
}
