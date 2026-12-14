'use client';

import { useState, useCallback } from 'react';
import { useWebSocket } from '@/lib/ws';

interface Props {
  blockNumber: number;
}

export function LiveBlockConfirmations({ blockNumber }: Props) {
  const [headBlock, setHeadBlock] = useState<number | null>(null);

  const onMessage = useCallback((msg: any) => {
    if (msg.type === 'block' && msg.data?.number) {
      setHeadBlock(msg.data.number);
    }
    if (msg.type === 'stats' && msg.data?.headBlock) {
      setHeadBlock(msg.data.headBlock);
    }
  }, []);

  useWebSocket(onMessage);

  if (headBlock == null || headBlock < blockNumber) return null;

  const confirmations = headBlock - blockNumber + 1;

  return (
    <span className="pill pill-success text-xs">
      {confirmations.toLocaleString()} confirmation{confirmations !== 1 ? 's' : ''}
    </span>
  );
}
