import { fetchApi } from '@/lib/config';
import { formatTimestamp, timeAgo, formatEth, formatGwei, gasPercent, shortenHash } from '@/lib/utils';
import { AddressLink } from '@/components/AddressLink';
import { CopyButton } from '@/components/CopyButton';
import { LiveBlockConfirmations } from '@/components/LiveBlockConfirmations';
import Link from 'next/link';

export const dynamic = 'force-dynamic';

async function getBlock(number: string) {
  try {
    return await fetchApi(`/block/${number}`);
  } catch {
    return null;
  }
}

async function getBlockTxs(number: string) {
  try {
    const data = await fetchApi(`/block/${number}/transactions`);
    return data.transactions || [];
  } catch {
    return [];
  }
}

export default async function BlockPage({ params }: PageProps<'/block/[number]'>) {
  const { number } = await params;
  const blockNum = parseInt(number);
  const [block, txs] = await Promise.all([
    getBlock(number),
    getBlockTxs(number),
  ]);

  if (!block) {
    return (
      <div className="card p-8 text-center">
        <h2 className="text-xl font-semibold mb-2">Block Not Found</h2>
        <p className="text-secondary">Block #{number}</p>
      </div>
    );
  }

  const gasUsed = block.gasUsed || 0;
  const gasLimit = block.gasLimit || 1;
  const baseFee = block.baseFeePerGas || 0;
  const burntFees = (gasUsed * baseFee) / 1e18;

  return (
    <div className="space-y-4">
      <div className="flex items-center gap-3">
        <h1 className="text-xl font-semibold">Block #{block.number?.toLocaleString()}</h1>
        <div className="flex items-center gap-1 text-sm">
          {blockNum > 0 && (
            <Link href={`/block/${blockNum - 1}`} className="px-2 py-1 rounded border border-border hover:bg-bg-hover">‹</Link>
          )}
          <Link href={`/block/${blockNum + 1}`} className="px-2 py-1 rounded border border-border hover:bg-bg-hover">›</Link>
        </div>
        {block.isLocal === true ? (
          <span className="pill pill-local">Local</span>
        ) : block.isLocal === false ? (
          <span className="pill pill-mainnet">Mainnet (live)</span>
        ) : null}
        <LiveBlockConfirmations blockNumber={blockNum} />
      </div>

      <div className="card">
        <div className="divide-y divide-border text-sm">
          <Row label="Block Height">{block.number?.toLocaleString()}</Row>
          <Row label="Timestamp">
            {block.timestamp ? (
              <>{timeAgo(block.timestamp)} ({formatTimestamp(block.timestamp)})</>
            ) : '—'}
          </Row>
          <Row label="Transactions">
            <Link href={`/txs?block=${block.number}`}>
              {block.transactionCount ?? txs.length} transactions
            </Link>
          </Row>
          <Row label="Fee Recipient">
            <AddressLink address={block.miner} full />
            <CopyButton text={block.miner || ''} />
          </Row>
          <Row label="Size">
            {(block.size || 0).toLocaleString()} bytes
          </Row>
          <Row label="Gas Used">
            {gasUsed.toLocaleString()} ({gasPercent(gasUsed, gasLimit)}%)
            <div className="gas-bar w-32 ml-2 inline-block align-middle">
              <div className="gas-bar-fill" style={{ width: `${gasPercent(gasUsed, gasLimit)}%` }} />
            </div>
          </Row>
          <Row label="Gas Limit">{gasLimit.toLocaleString()}</Row>
          {baseFee > 0 && (
            <>
              <Row label="Base Fee Per Gas">{formatGwei(baseFee)} Gwei</Row>
              <Row label="Burnt Fees">🔥 {burntFees.toFixed(8)} ETH</Row>
            </>
          )}
          <Row label="Extra Data">
            <span className="mono text-xs">{block.extraData || '—'}</span>
          </Row>
          <Row label="Hash">
            <span className="mono text-xs break-all">{block.hash}</span>
            <CopyButton text={block.hash || ''} />
          </Row>
          <Row label="Parent Hash">
            {block.parentHash ? (
              <>
                <Link href={`/block/${blockNum - 1}`} className="mono text-xs break-all">
                  {block.parentHash}
                </Link>
                <CopyButton text={block.parentHash} />
              </>
            ) : '—'}
          </Row>
          <Row label="State Root">
            <span className="mono text-xs break-all">{block.stateRoot || '—'}</span>
          </Row>
          <Row label="Nonce">
            <span className="mono text-xs">{block.nonce || '—'}</span>
          </Row>
        </div>
      </div>

      {/* Block Transactions */}
      {txs.length > 0 && (
        <div className="card">
          <div className="card-header">Transactions ({txs.length})</div>
          <div className="overflow-x-auto">
            <table>
              <thead>
                <tr>
                  <th>Tx Hash</th>
                  <th>From</th>
                  <th>To</th>
                  <th className="text-right">Value</th>
                  <th className="text-right">Status</th>
                </tr>
              </thead>
              <tbody>
                {txs.map((tx: any) => (
                  <tr key={tx.hash}>
                    <td>
                      <Link href={`/tx/${tx.hash}`} className="mono">{shortenHash(tx.hash)}</Link>
                    </td>
                    <td><AddressLink address={tx.from} /></td>
                    <td><AddressLink address={tx.to || tx.contractAddress} isContract={!tx.to} /></td>
                    <td className="text-right mono text-xs">{formatEth(tx.value)} ETH</td>
                    <td className="text-right flex items-center justify-end gap-1">
                      {tx.replayStatus === 'diverged' && (
                        <span className="pill pill-warning text-xs">diverged</span>
                      )}
                      {tx.replayStatus === 'replayed' && (
                        <span className="pill pill-info text-xs">replayed</span>
                      )}
                      {tx.status === '0x1' || tx.status === 1 || tx.status === true ? (
                        <span className="pill pill-success">✓</span>
                      ) : (
                        <span className="pill pill-error">✗</span>
                      )}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </div>
      )}
    </div>
  );
}

function Row({ label, children }: { label: string; children: React.ReactNode }) {
  return (
    <div className="flex flex-col sm:flex-row gap-1 sm:gap-4 px-4 py-3">
      <div className="text-secondary w-48 flex-shrink-0 font-medium">{label}:</div>
      <div className="flex-1 min-w-0 flex items-center gap-1 flex-wrap break-all">{children}</div>
    </div>
  );
}
