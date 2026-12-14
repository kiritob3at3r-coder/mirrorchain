'use client';

import { useState, useCallback } from 'react';
import { useWebSocket, type ConnectionState } from '@/lib/ws';
import { ThemeToggle } from './ThemeToggle';

export function TickerStrip() {
  const [headBlock, setHeadBlock] = useState<number | null>(null);
  const [gasPrice, setGasPrice] = useState<number | null>(null);
  const [localTxCount, setLocalTxCount] = useState<number | null>(null);
  const [blockTime, setBlockTime] = useState<number | null>(null);

  const onMessage = useCallback((msg: any) => {
    if (msg.type === 'stats') {
      if (msg.data.headBlock != null) setHeadBlock(msg.data.headBlock);
      if (msg.data.gasPrice != null) setGasPrice(msg.data.gasPrice);
      if (msg.data.localTxCount != null) setLocalTxCount(msg.data.localTxCount);
      if (msg.data.blockTime != null) setBlockTime(msg.data.blockTime);
    }
    if (msg.type === 'block' && msg.data) {
      if (msg.data.number != null) setHeadBlock(msg.data.number);
      if (msg.data.baseFeePerGas != null) setGasPrice(msg.data.baseFeePerGas);
    }
    // Also update head from upstream headers (highest in batch)
    if (msg.type === 'headers' && Array.isArray(msg.data) && msg.data.length > 0) {
      const maxNum = Math.max(...msg.data.map((b: any) => b.number));
      setHeadBlock(prev => prev != null && prev > maxNum ? prev : maxNum);
    }
  }, []);

  const { state } = useWebSocket(onMessage);

  return (
    <div className="ticker-strip">
      <div className="max-w-[1400px] mx-auto w-full px-4 flex items-center justify-between">
        <div className="flex items-center gap-4">
          <TickerItem label="Gas" value={gasPrice != null ? `${(gasPrice / 1e9).toFixed(1)} Gwei` : '--'} />
          <Sep />
          <TickerItem label="Block Time" value={blockTime != null ? `~${(blockTime / 1000).toFixed(0)}s` : '~12s'} />
          <Sep />
          <TickerItem label="Head" value={headBlock != null ? `#${headBlock.toLocaleString()}` : '--'} />
          <Sep />
          <TickerItem label="Local Txs" value={localTxCount != null ? localTxCount.toLocaleString() : '0'} />
          <Sep />
          <LiveDot state={state} />
        </div>
        <ThemeToggle />
      </div>
    </div>
  );
}

function TickerItem({ label, value }: { label: string; value: string }) {
  return (
    <span className="flex items-center gap-1">
      <span className="text-muted">{label}:</span>
      <span className="font-medium text-foreground">{value}</span>
    </span>
  );
}

function Sep() {
  return <span className="text-muted opacity-30">|</span>;
}

function LiveDot({ state }: { state: ConnectionState }) {
  if (state === 'connected') {
    return (
      <span className="flex items-center gap-1 text-success">
        <span className="live-dot live-dot-connected" />
      </span>
    );
  }
  if (state === 'connecting') {
    return (
      <span className="flex items-center gap-1 text-warning">
        <span className="live-dot live-dot-reconnecting" />
      </span>
    );
  }
  return (
    <span className="flex items-center gap-1 text-muted">
      <span className="live-dot live-dot-disconnected" />
    </span>
  );
}
