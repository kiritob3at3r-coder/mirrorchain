'use client';

import { useState, useCallback, useEffect } from 'react';
import { useWebSocket } from '@/lib/ws';
import { getApiUrl } from '@/lib/config';

interface Props {
  initialStats: any;
}

export function StatsCard({ initialStats }: Props) {
  const [stats, setStats] = useState(initialStats);
  const [activity, setActivity] = useState<number[]>([]);

  const onMessage = useCallback((msg: any) => {
    if (msg.type === 'stats' && msg.data) {
      setStats((prev: any) => ({ ...prev, ...msg.data }));
    }
    if (msg.type === 'block' && msg.data) {
      if (msg.data.number) setStats((prev: any) => ({ ...prev, headBlock: msg.data.number }));
      if (msg.data.baseFeePerGas != null) setStats((prev: any) => ({ ...prev, gasPrice: msg.data.baseFeePerGas }));
    }
  }, []);

  useWebSocket(onMessage);

  // Fetch sparkline data
  useEffect(() => {
    fetch(`${getApiUrl()}/stats/activity`)
      .then(r => r.json())
      .then(data => {
        if (data.activity) {
          setActivity(data.activity.map((d: any) => d.count));
        }
      })
      .catch(() => {});
  }, []);

  const gasPrice = stats?.gasPrice;
  const gasDisplay = gasPrice != null ? `${(gasPrice / 1e9).toFixed(2)} Gwei` : '--';
  const blockTime = stats?.blockTime ? `~${(stats.blockTime / 1000).toFixed(0)}s` : '~12s';
  const upstreamHead = stats?.upstreamHead || stats?.headBlock || '--';
  const localTxCount = stats?.totalTransactions || stats?.localTxCount || 0;

  return (
    <div className="stats-card">
      <div className="grid grid-cols-1 md:grid-cols-3 divide-y md:divide-y-0 md:divide-x divide-border">
        <div className="p-4 space-y-2">
          <StatRow label="Gas Price" value={gasDisplay} />
          <StatRow label="Block Time" value={blockTime} />
        </div>
        <div className="p-4 space-y-2">
          <StatRow label="Upstream Head" value={typeof upstreamHead === 'number' ? `#${upstreamHead.toLocaleString()}` : String(upstreamHead)} />
          <StatRow label="Local Transactions" value={localTxCount.toLocaleString()} />
        </div>
        <div className="p-4 flex items-center">
          <div className="w-full">
            <div className="text-xs text-secondary mb-1">14-Day Activity</div>
            <Sparkline data={activity} />
          </div>
        </div>
      </div>
    </div>
  );
}

function StatRow({ label, value }: { label: string; value: string }) {
  return (
    <div className="flex items-center justify-between text-sm">
      <span className="text-secondary">{label}</span>
      <span className="font-semibold">{value}</span>
    </div>
  );
}

function Sparkline({ data }: { data: number[] }) {
  if (data.length < 2) {
    return <div className="h-12 flex items-center justify-center text-xs text-muted">No data yet</div>;
  }

  const max = Math.max(...data, 1);
  const w = 200;
  const h = 48;
  const px = w / (data.length - 1);

  const points = data.map((v, i) => `${i * px},${h - (v / max) * (h - 4) - 2}`).join(' ');
  const areaPoints = `0,${h} ${points} ${(data.length - 1) * px},${h}`;

  return (
    <svg className="sparkline-svg" viewBox={`0 0 ${w} ${h}`} preserveAspectRatio="none">
      <polygon className="sparkline-area" points={areaPoints} />
      <polyline className="sparkline-line" points={points} />
    </svg>
  );
}
