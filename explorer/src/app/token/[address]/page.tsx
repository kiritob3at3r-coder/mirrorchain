import { fetchApi } from '@/lib/config';
import { shortenHash, formatEth, timeAgo } from '@/lib/utils';
import { AddressLink } from '@/components/AddressLink';
import { CopyButton } from '@/components/CopyButton';
import Link from 'next/link';
import { TokenTabs } from './TokenTabs';

export const dynamic = 'force-dynamic';

async function getToken(addr: string) {
  try {
    return await fetchApi(`/token/${addr}`);
  } catch {
    return null;
  }
}

async function getHolders(addr: string) {
  try {
    const data = await fetchApi(`/token/${addr}/holders?limit=50`);
    return data.holders || [];
  } catch {
    return [];
  }
}

async function getTransfers(addr: string) {
  try {
    const data = await fetchApi(`/token/${addr}/transfers?limit=25`);
    return data.transfers || [];
  } catch {
    return [];
  }
}

export default async function TokenPage({ params }: PageProps<'/token/[address]'>) {
  const { address } = await params;
  const [token, holders, transfers] = await Promise.all([
    getToken(address),
    getHolders(address),
    getTransfers(address),
  ]);

  const totalSupply = token?.totalSupply || '0';
  const decimals = token?.decimals || 18;
  const displaySupply = decimals > 0
    ? (parseFloat(totalSupply) / Math.pow(10, decimals)).toLocaleString(undefined, { maximumFractionDigits: 4 })
    : totalSupply;

  return (
    <div className="space-y-4">
      <div className="flex items-center gap-3">
        <h1 className="text-xl font-semibold">
          Token: {token?.name || 'Unknown Token'}
          {token?.symbol && <span className="text-secondary ml-2">({token.symbol})</span>}
        </h1>
      </div>

      {/* Overview */}
      <div className="grid grid-cols-1 md:grid-cols-3 gap-4">
        <div className="card p-4">
          <div className="text-xs text-secondary mb-1">Total Supply</div>
          <div className="text-lg font-semibold">{displaySupply}</div>
        </div>
        <div className="card p-4">
          <div className="text-xs text-secondary mb-1">Holders</div>
          <div className="text-lg font-semibold">{token?.holderCount?.toLocaleString() ?? holders.length}</div>
        </div>
        <div className="card p-4">
          <div className="text-xs text-secondary mb-1">Transfers</div>
          <div className="text-lg font-semibold">{token?.transferCount?.toLocaleString() ?? '—'}</div>
        </div>
      </div>

      <div className="card p-4">
        <div className="flex flex-wrap gap-x-8 gap-y-2 text-sm">
          <div>
            <span className="text-secondary">Contract: </span>
            <AddressLink address={address} full />
            <CopyButton text={address} />
          </div>
          <div>
            <span className="text-secondary">Decimals: </span>
            <span>{decimals}</span>
          </div>
          <div>
            <span className="text-secondary">Type: </span>
            <span>{token?.type || 'ERC-20'}</span>
          </div>
        </div>
      </div>

      <TokenTabs
        address={address}
        transfers={transfers}
        holders={holders}
        decimals={decimals}
        totalSupply={totalSupply}
      />
    </div>
  );
}
