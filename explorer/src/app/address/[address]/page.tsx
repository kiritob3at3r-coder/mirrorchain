import { fetchApi } from '@/lib/config';
import { formatEth, timeAgo, shortenHash, formatTokenSupply } from '@/lib/utils';
import { AddressLink } from '@/components/AddressLink';
import { CopyButton } from '@/components/CopyButton';
import { Identicon } from '@/components/Identicon';
import Link from 'next/link';
import { AddressTabs } from './AddressTabs';

export const dynamic = 'force-dynamic';

async function getAddress(addr: string) {
  try {
    return await fetchApi(`/address/${addr}`);
  } catch {
    return null;
  }
}

async function getAddressTxs(addr: string) {
  try {
    const data = await fetchApi(`/address/${addr}/txs?limit=25`);
    return data.transactions || [];
  } catch {
    return [];
  }
}

export default async function AddressPage({ params }: PageProps<'/address/[address]'>) {
  const { address } = await params;
  const [info, txs] = await Promise.all([
    getAddress(address),
    getAddressTxs(address),
  ]);
  const tokens = info?.holdings || [];

  const isContract = info?.isContract || false;
  const isDelegated = info?.isDelegated || false;
  const delegateAddress = info?.delegateAddress || null;
  const token = info?.token;
  const codeLength = info?.code && info.code.length > 2 ? (info.code.length - 2) / 2 : 0;

  return (
    <div className="space-y-4">
      <div className="flex items-center gap-3 flex-wrap">
        <Identicon address={address} />
        <h1 className="text-xl font-semibold">
          {token ? `Token: ${token.name} (${token.symbol})` : isContract ? 'Contract' : 'Address'}
        </h1>
        {isDelegated && (
          <span className="px-2 py-0.5 text-xs font-semibold rounded bg-warning/20 text-warning border border-warning/30">
            Delegated (EIP-7702)
          </span>
        )}
        <span className="mono text-sm text-secondary break-all">{address}</span>
        <CopyButton text={address} />
      </div>

      {/* Overview cards */}
      <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
        <div className="card p-4 space-y-3">
          <h3 className="text-sm font-semibold text-secondary">Overview</h3>
          <div className="flex justify-between text-sm">
            <span className="text-secondary">ETH Balance:</span>
            <span className="font-medium">{formatEth(info?.balance || '0x0')} ETH</span>
          </div>
          <div className="flex justify-between text-sm">
            <span className="text-secondary">Transactions:</span>
            <span>{(info?.txCount ?? info?.transactionCount)?.toLocaleString() ?? '—'}</span>
          </div>
        </div>

        <div className="card p-4 space-y-3">
          <h3 className="text-sm font-semibold text-secondary">
            {isContract ? 'Contract Info' : 'More Info'}
          </h3>
          {isDelegated && delegateAddress && (
            <div className="space-y-2">
              <div className="flex justify-between text-sm">
                <span className="text-secondary">Delegate:</span>
                <AddressLink address={delegateAddress} />
              </div>
              <p className="text-xs text-warning">
                This address carries EIP-7702 delegation code inherited from mainnet. Plain ETH transfers execute the delegate contract and may revert or forward funds.
              </p>
            </div>
          )}
          {isContract && info?.creator && (
            <div className="flex justify-between text-sm">
              <span className="text-secondary">Creator:</span>
              <AddressLink address={info.creator} />
            </div>
          )}
          {isContract && info?.creationTx && (
            <div className="flex justify-between text-sm">
              <span className="text-secondary">Creation Tx:</span>
              <Link href={`/tx/${info.creationTx}`} className="mono text-xs">
                {shortenHash(info.creationTx)}
              </Link>
            </div>
          )}
          {isContract && codeLength > 0 && (
            <div className="flex justify-between text-sm">
              <span className="text-secondary">Bytecode:</span>
              <span>{codeLength.toLocaleString()} bytes</span>
            </div>
          )}
          {info?.firstSeen && (
            <div className="flex justify-between text-sm">
              <span className="text-secondary">First Seen:</span>
              <span>{timeAgo(info.firstSeen)}</span>
            </div>
          )}
          {info?.lastSeen && (
            <div className="flex justify-between text-sm">
              <span className="text-secondary">Last Seen:</span>
              <span>{timeAgo(info.lastSeen)}</span>
            </div>
          )}
          {!isContract && info?.fundedBy && (
            <div className="flex justify-between text-sm">
              <span className="text-secondary">Funded By:</span>
              <AddressLink address={info.fundedBy} />
            </div>
          )}
        </div>
      </div>

      {/* Token Info Panel */}
      {token && (
        <div className="card p-4 space-y-3">
          <div className="flex items-center justify-between">
            <h3 className="text-sm font-semibold text-secondary">Token Info</h3>
            <Link href={`/token/${address}`} className="text-xs text-accent hover:underline">
              View token page
            </Link>
          </div>
          <div className="grid grid-cols-2 md:grid-cols-4 gap-4 text-sm">
            <div>
              <span className="text-secondary block">Symbol</span>
              <span className="font-medium">{token.symbol}</span>
            </div>
            <div>
              <span className="text-secondary block">Decimals</span>
              <span className="font-medium">{token.decimals}</span>
            </div>
            <div>
              <span className="text-secondary block">Type</span>
              <span className="font-medium">{token.type}</span>
            </div>
            <div>
              <span className="text-secondary block">Total Supply</span>
              <span className="font-medium">{formatTokenSupply(token.totalSupply, token.decimals)}</span>
            </div>
          </div>
          {token.transferCount > 0 && (
            <div className="flex justify-between text-sm">
              <span className="text-secondary">Transfers:</span>
              <span>{token.transferCount.toLocaleString()}</span>
            </div>
          )}
        </div>
      )}

      {/* Token Holdings — collapsible dropdown */}
      {tokens.length > 0 && (
        <details className="card">
          <summary className="card-header cursor-pointer select-none flex items-center justify-between">
            <span>Token Holdings</span>
            <span className="text-xs text-secondary">{tokens.length} token{tokens.length !== 1 ? 's' : ''}</span>
          </summary>
          <div className="divide-y divide-border">
            {tokens.map((t: any, i: number) => {
              const tokenAddr = t.token || t.contractAddress;
              const name = t.tokenName || t.name;
              const symbol = t.tokenSymbol || t.symbol;
              return (
                <div key={i} className="flex items-center justify-between px-4 py-2 text-sm">
                  <Link href={`/token/${tokenAddr}`} className="flex items-center gap-2">
                    <span>{name || symbol || shortenHash(tokenAddr)}</span>
                    {symbol && <span className="text-secondary">({symbol})</span>}
                  </Link>
                </div>
              );
            })}
          </div>
        </details>
      )}

      {/* Tabs */}
      <AddressTabs
        address={address}
        transactions={txs}
        isContract={isContract}
        contractCode={info?.code}
        verified={info?.verified}
        abi={info?.abi}
        source={info?.source}
        compilerVersion={info?.compilerVersion}
        optimizationRuns={info?.optimizationRuns}
        contractName={info?.contractName}
      />
    </div>
  );
}
