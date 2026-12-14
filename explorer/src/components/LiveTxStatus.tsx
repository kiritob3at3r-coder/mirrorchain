'use client';

import { useState, useEffect, useCallback } from 'react';
import { useWebSocket, sendWS } from '@/lib/ws';

interface Props {
  hash: string;
  initialStatus: boolean | null | undefined;
  initialBlock: number | null | undefined;
}

export function LiveTxStatus({ hash, initialStatus, initialBlock }: Props) {
  const [status, setStatus] = useState(initialStatus);
  const [block, setBlock] = useState(initialBlock);
  const [confirmations, setConfirmations] = useState(0);
  const [headBlock, setHeadBlock] = useState<number | null>(null);

  const isPending = status === undefined || status === null;

  const onMessage = useCallback((msg: any) => {
    if (msg.type === 'txUpdate' && msg.data?.hash?.toLowerCase() === hash.toLowerCase()) {
      setStatus(msg.data.status);
      if (msg.data.blockNumber) setBlock(msg.data.blockNumber);
    }
    if (msg.type === 'block' && msg.data?.number) {
      setHeadBlock(msg.data.number);
    }
    if (msg.type === 'stats' && msg.data?.headBlock) {
      setHeadBlock(msg.data.headBlock);
    }
  }, [hash]);

  useWebSocket(onMessage);

  // Subscribe to tx updates if pending
  useEffect(() => {
    if (isPending) {
      sendWS({ subscribe: 'tx', value: hash });
      return () => { sendWS({ unsubscribe: 'tx', value: hash }); };
    }
  }, [hash, isPending]);

  // Calculate confirmations
  useEffect(() => {
    if (block && headBlock && headBlock >= block) {
      setConfirmations(headBlock - block + 1);
    }
  }, [block, headBlock]);

  const isSuccess = status === true;
  const isFailed = status === false;

  return (
    <div className="flex items-center gap-2">
      {isSuccess && <span className="pill pill-success">Success</span>}
      {isFailed && <span className="pill pill-error">Failed</span>}
      {isPending && <span className="pill pill-pending live-pulse">Pending</span>}
      {confirmations > 0 && (
        <span className="text-xs text-secondary">
          {confirmations.toLocaleString()} confirmation{confirmations !== 1 ? 's' : ''}
        </span>
      )}
    </div>
  );
}
