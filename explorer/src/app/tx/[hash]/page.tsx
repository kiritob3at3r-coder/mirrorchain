import { fetchApi } from '@/lib/config';
import { formatEth, formatGwei, formatTimestamp, timeAgo, gasPercent, shortenHash } from '@/lib/utils';
import { AddressLink } from '@/components/AddressLink';
import { CopyButton } from '@/components/CopyButton';
import { LiveTxStatus } from '@/components/LiveTxStatus';
import Link from 'next/link';
import { TxTabs } from './TxTabs';

export const dynamic = 'force-dynamic';

async function getTx(hash: string) {
  try {
    const data = await fetchApi(`/tx/${hash}`);
    // Merge transaction + receipt fields
    const tx = data.transaction || {};
    const receipt = data.receipt || {};
    return {
      ...tx,
      status: receipt.status,
      gasUsed: receipt.gasUsed,
      effectiveGasPrice: receipt.effectiveGasPrice,
      contractAddress: receipt.contractAddress,
      logs: data.logs || [],
      tokenTransfers: data.tokenTransfers || [],
      internalTxs: data.internalTxs || [],
    };
  } catch {
    return null;
  }
}

export default async function TxPage({ params }: PageProps<'/tx/[hash]'>) {
  const { hash } = await params;
  const tx = await getTx(hash);

  if (!tx) {
    return (
      <div className="card p-8 text-center">
        <h2 className="text-xl font-semibold mb-2">Transaction Not Found</h2>
        <p className="text-secondary">Hash: <span className="mono">{hash}</span></p>
      </div>
    );
  }

  const isSuccess = tx.status === true || tx.status === '0x1' || tx.status === 1;
  const isFailed = tx.status === false || tx.status === '0x0' || tx.status === 0;
  const gasUsed = typeof tx.gasUsed === 'string' ? parseInt(tx.gasUsed, 16) : (tx.gasUsed || 0);
  const gasLimit = typeof tx.gas === 'string' ? parseInt(tx.gas, 16) : (tx.gas || tx.gasLimit || 0);
  const gasPrice = typeof tx.gasPrice === 'string' ? parseInt(tx.gasPrice, 16) : (tx.gasPrice || 0);
  const effectiveGasPrice = typeof tx.effectiveGasPrice === 'string' ? parseInt(tx.effectiveGasPrice, 16) : (tx.effectiveGasPrice || gasPrice);
  const txFee = (gasUsed * effectiveGasPrice) / 1e18;
  const baseFee = typeof tx.baseFeePerGas === 'string' ? parseInt(tx.baseFeePerGas, 16) : (tx.baseFeePerGas || 0);
  const burntFees = (gasUsed * baseFee) / 1e18;
  const blockNumber = typeof tx.blockNumber === 'string' ? parseInt(tx.blockNumber, 16) : tx.blockNumber;
  const nonce = typeof tx.nonce === 'string' ? parseInt(tx.nonce, 16) : tx.nonce;
  const txIndex = typeof tx.transactionIndex === 'string' ? parseInt(tx.transactionIndex, 16) : tx.transactionIndex;
  const txType = typeof tx.type === 'string' ? parseInt(tx.type, 16) : (tx.type || 0);
  const txTypeLabel = txType === 0 ? 'Legacy' : txType === 2 ? 'EIP-1559' : txType === 3 ? 'EIP-4844' : `Type ${txType}`;

  return (
    <div className="space-y-4">
      <h1 className="text-xl font-semibold flex items-center gap-2">
        Transaction Details
        {tx.isLocal === true ? (
          <span className="pill pill-local text-xs">Local</span>
        ) : tx.isLocal === false ? (
          <span className="pill pill-mainnet text-xs">Mainnet (live)</span>
        ) : null}
        <LiveTxStatus
          hash={hash}
          initialStatus={isSuccess ? true : isFailed ? false : null}
          initialBlock={blockNumber}
        />
      </h1>

      <div className="card">
        <div className="divide-y divide-border text-sm">
          <Row label="Transaction Hash">
            <span className="mono">{tx.hash}</span>
            <CopyButton text={tx.hash} />
          </Row>
          <Row label="Block">
            <Link href={`/block/${blockNumber}`}>{blockNumber?.toLocaleString()}</Link>
          </Row>
          <Row label="Timestamp">
            {tx.timestamp ? (
              <>{timeAgo(tx.timestamp)} ({formatTimestamp(tx.timestamp)})</>
            ) : '—'}
          </Row>
          <Row label="From">
            <AddressLink address={tx.from} full />
            <CopyButton text={tx.from} />
          </Row>
          <Row label={tx.to ? 'To' : 'Contract Created'}>
            {tx.to ? (
              <>
                <AddressLink address={tx.to} full />
                <CopyButton text={tx.to} />
              </>
            ) : tx.contractAddress ? (
              <>
                <AddressLink address={tx.contractAddress} isContract full />
                <CopyButton text={tx.contractAddress} />
              </>
            ) : '—'}
          </Row>
          <Row label="Value">
            <span className="font-medium">{formatEth(tx.value || '0x0')} ETH</span>
          </Row>
          <Row label="Transaction Fee">
            {txFee.toFixed(8)} ETH
          </Row>
          <Row label="Gas Price">
            {formatGwei(effectiveGasPrice)} Gwei
          </Row>

          {/* More Details */}
          <Row label="Gas Limit & Usage">
            {gasLimit.toLocaleString()} | {gasUsed.toLocaleString()} ({gasPercent(gasUsed, gasLimit)}%)
            <div className="gas-bar w-32 ml-2 inline-block align-middle">
              <div className="gas-bar-fill" style={{ width: `${gasPercent(gasUsed, gasLimit)}%` }} />
            </div>
          </Row>
          {baseFee > 0 && (
            <>
              <Row label="Base Fee">
                {formatGwei(baseFee)} Gwei
              </Row>
              <Row label="Burnt Fees">
                🔥 {burntFees.toFixed(8)} ETH
                {txFee > 0 && ` (${((burntFees / txFee) * 100).toFixed(1)}% of fee)`}
              </Row>
            </>
          )}
          {tx.maxFeePerGas && (
            <Row label="Max Fee">
              {formatGwei(tx.maxFeePerGas)} Gwei
            </Row>
          )}
          {tx.maxPriorityFeePerGas && (
            <Row label="Max Priority Fee">
              {formatGwei(tx.maxPriorityFeePerGas)} Gwei
            </Row>
          )}
          <Row label="Nonce">{nonce}</Row>
          <Row label="Position In Block">{txIndex}</Row>
          <Row label="Transaction Type">{txTypeLabel}</Row>
          <Row label="Input Data">
            <InputData input={tx.input} />
          </Row>
        </div>
      </div>

      {/* Tabs: Logs, Token Transfers */}
      <TxTabs hash={hash} logs={tx.logs || []} tokenTransfers={tx.tokenTransfers || []} internalTxs={tx.internalTxs || []} />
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

function InputData({ input }: { input: string }) {
  if (!input || input === '0x') {
    return <span className="text-muted">—</span>;
  }

  const methodId = input.slice(0, 10);

  return (
    <div className="w-full">
      <div className="text-xs text-secondary mb-1">Method ID: {methodId}</div>
      <div className="mono text-xs bg-bg-input rounded p-2 overflow-x-auto max-h-32 overflow-y-auto break-all">
        {input}
      </div>
    </div>
  );
}
