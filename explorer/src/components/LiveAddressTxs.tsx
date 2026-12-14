'use client';

import { useState, useEffect, useCallback } from 'react';
import { useWebSocket, sendWS } from '@/lib/ws';
import Link from 'next/link';
import { AddressLink } from '@/components/AddressLink';
import { shortenHash, formatEth, timeAgo } from '@/lib/utils';

interface Props {
  address: string;
  initialTxs: any[];
}

export function LiveAddressTxs({ address, initialTxs }: Props) {
  const [txs, setTxs] = useState(initialTxs);
  const [newIds, setNewIds] = useState<Set<string>>(new Set());

  const onMessage = useCallback((msg: any) => {
    if (msg.type === 'addressTx' && msg.data) {
      const tx = msg.data;
      setTxs(prev => {
        if (prev.some((t: any) => t.hash === tx.hash)) return prev;
        return [tx, ...prev];
      });
      setNewIds(prev => new Set(prev).add(tx.hash));
      setTimeout(() => {
        setNewIds(prev => {
          const next = new Set(prev);
          next.delete(tx.hash);
          return next;
        });
      }, 1500);
    }
  }, []);

  useWebSocket(onMessage);

  // Subscribe for this address
  useEffect(() => {
    sendWS({ subscribe: 'address', value: address });
    return () => { sendWS({ unsubscribe: 'address', value: address }); };
  }, [address]);

  const addr = address.toLowerCase();

  return (
    <div className="overflow-x-auto">
      <table>
        <thead>
          <tr>
            <th>Tx Hash</th>
            <th>Block</th>
            <th>Age</th>
            <th>Direction</th>
            <th>From</th>
            <th>To</th>
            <th className="text-right">Value</th>
          </tr>
        </thead>
        <tbody>
          {txs.length === 0 && (
            <tr><td colSpan={7} className="text-center text-secondary py-4">No transactions</td></tr>
          )}
          {txs.map((tx: any) => {
            const fromAddr = tx.from?.toLowerCase();
            const toAddr = (tx.to || tx.contractAddress)?.toLowerCase();
            const isSelf = fromAddr === addr && toAddr === addr;
            const isOut = !isSelf && fromAddr === addr;
            const dir = isSelf ? 'SELF' : isOut ? 'OUT' : 'IN';
            const pillClass = isSelf ? 'pill-info' : isOut ? 'pill-warning' : 'pill-success';
            return (
              <tr key={tx.hash} className={newIds.has(tx.hash) ? 'live-slide-in' : ''}>
                <td><Link href={`/tx/${tx.hash}`} className="mono">{shortenHash(tx.hash)}</Link></td>
                <td><Link href={`/block/${tx.blockNumber}`}>{tx.blockNumber}</Link></td>
                <td className="text-xs text-secondary">{timeAgo(tx.timestamp)}</td>
                <td>
                  <span className={`pill ${pillClass} text-xs`}>
                    {dir}
                  </span>
                </td>
                <td><AddressLink address={tx.from} /></td>
                <td><AddressLink address={tx.to || tx.contractAddress} isContract={!tx.to} /></td>
                <td className="text-right mono text-xs">{formatEth(tx.value)} ETH</td>
              </tr>
            );
          })}
        </tbody>
      </table>
    </div>
  );
}
