'use client';

import { useState, useCallback } from 'react';
import { useWebSocket, type ConnectionState } from '@/lib/ws';

export function HeaderLive() {
  const [headBlock, setHeadBlock] = useState<number | null>(null);
  const [gasPrice, setGasPrice] = useState<number | null>(null);

  const onMessage = useCallback((msg: any) => {
    if (msg.type === 'stats') {
      if (msg.data.headBlock != null) setHeadBlock(msg.data.headBlock);
      if (msg.data.gasPrice != null) setGasPrice(msg.data.gasPrice);
    }
    if (msg.type === 'block' && msg.data.number != null) {
      setHeadBlock(msg.data.number);
      if (msg.data.baseFeePerGas != null) setGasPrice(msg.data.baseFeePerGas);
    }
  }, []);

  const { state } = useWebSocket(onMessage);

  return (
    <div className="flex items-center gap-3 text-xs">
      {headBlock != null && (
        <span className="text-secondary hidden sm:inline">
          #{headBlock.toLocaleString()}
        </span>
      )}
      {gasPrice != null && (
        <span className="text-secondary hidden sm:inline">
          {(gasPrice / 1e9).toFixed(2)} Gwei
        </span>
      )}
      <LiveDot state={state} />
    </div>
  );
}

function LiveDot({ state }: { state: ConnectionState }) {
  if (state === 'connected') {
    return (
      <span className="flex items-center gap-1 text-success" title="Live">
        <span className="live-dot live-dot-connected" />
        <span className="hidden sm:inline">Live</span>
      </span>
    );
  }
  if (state === 'connecting') {
    return (
      <span className="flex items-center gap-1 text-warning" title="Reconnecting">
        <span className="live-dot live-dot-reconnecting" />
        <span className="hidden sm:inline">Reconnecting</span>
      </span>
    );
  }
  return (
    <span className="flex items-center gap-1 text-muted" title="Disconnected">
      <span className="live-dot live-dot-disconnected" />
    </span>
  );
}
