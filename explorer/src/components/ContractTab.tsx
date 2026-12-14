'use client';

import { useState } from 'react';
import { getRpcUrl } from '@/lib/config';
import Link from 'next/link';

interface ContractTabProps {
  address: string;
  code?: string;
  verified?: boolean;
  abi?: any[];
  source?: any;
  compilerVersion?: string;
  optimizationRuns?: number;
  contractName?: string;
}

export function ContractTab({ address, code, verified, abi, source, compilerVersion, optimizationRuns, contractName }: ContractTabProps) {
  const [subTab, setSubTab] = useState<'code' | 'abi' | 'read' | 'write'>(verified ? 'code' : 'code');

  if (!verified) {
    return (
      <div className="p-4 space-y-4">
        <div className="text-sm text-secondary mb-2">Contract Bytecode</div>
        <pre className="mono text-xs bg-bg-input rounded p-3 overflow-x-auto max-h-64 overflow-y-auto break-all">
          {code || '—'}
        </pre>
        <div className="border-t border-border pt-4 flex items-center gap-2">
          <span className="text-secondary text-sm">Contract source code not verified.</span>
          <Link
            href={`/address/${address}/verify`}
            className="text-accent text-sm font-medium hover:underline"
          >
            Verify &amp; Publish
          </Link>
        </div>
      </div>
    );
  }

  return (
    <div>
      {/* Verification banner */}
      <div className="px-4 pt-4 pb-2 space-y-2">
        <div className="flex items-center gap-2 text-sm">
          <span className="text-success font-medium">&#10003; Contract Source Code Verified</span>
        </div>
        <div className="grid grid-cols-2 md:grid-cols-4 gap-3 text-xs">
          {contractName && (
            <div>
              <span className="text-secondary block">Contract Name</span>
              <span className="font-medium">{contractName}</span>
            </div>
          )}
          {compilerVersion && (
            <div>
              <span className="text-secondary block">Compiler Version</span>
              <span className="font-medium">v{compilerVersion}</span>
            </div>
          )}
          <div>
            <span className="text-secondary block">Optimization</span>
            <span className="font-medium">
              {optimizationRuns != null && optimizationRuns > 0
                ? `Yes (${optimizationRuns} runs)`
                : 'No'}
            </span>
          </div>
        </div>
      </div>

      {/* Sub-tabs */}
      <div className="flex border-b border-border px-4">
        <button
          className={`tab-btn text-xs ${subTab === 'code' ? 'active' : ''}`}
          onClick={() => setSubTab('code')}
        >
          Source Code
        </button>
        <button
          className={`tab-btn text-xs ${subTab === 'abi' ? 'active' : ''}`}
          onClick={() => setSubTab('abi')}
        >
          ABI
        </button>
        {abi && abi.length > 0 && (
          <>
            <button
              className={`tab-btn text-xs ${subTab === 'read' ? 'active' : ''}`}
              onClick={() => setSubTab('read')}
            >
              Read Contract
            </button>
            <button
              className={`tab-btn text-xs ${subTab === 'write' ? 'active' : ''}`}
              onClick={() => setSubTab('write')}
            >
              Write Contract
            </button>
          </>
        )}
      </div>

      <div className="p-4">
        {subTab === 'code' && <SourceView source={source} />}
        {subTab === 'abi' && <AbiView abi={abi} />}
        {subTab === 'read' && abi && <ReadContract address={address} abi={abi} />}
        {subTab === 'write' && abi && <WriteContract address={address} abi={abi} />}
      </div>
    </div>
  );
}

function SourceView({ source }: { source?: any }) {
  if (!source) {
    return <div className="text-secondary text-sm">No source code available</div>;
  }

  const sources: Record<string, string> =
    typeof source === 'string' ? { 'Contract.sol': source } : source;

  return (
    <div className="space-y-4">
      {Object.entries(sources).map(([name, src]) => (
        <div key={name}>
          <div className="text-sm font-medium text-secondary mb-2">{name}</div>
          <pre className="mono text-xs bg-bg-input rounded p-3 overflow-x-auto max-h-96 overflow-y-auto whitespace-pre-wrap">
            {src as string}
          </pre>
        </div>
      ))}
    </div>
  );
}

function AbiView({ abi }: { abi?: any[] }) {
  const [copied, setCopied] = useState(false);

  if (!abi) {
    return <div className="text-secondary text-sm">No ABI available</div>;
  }

  const abiStr = JSON.stringify(abi, null, 2);

  function copyAbi() {
    navigator.clipboard.writeText(abiStr);
    setCopied(true);
    setTimeout(() => setCopied(false), 2000);
  }

  return (
    <div>
      <div className="flex items-center justify-between mb-2">
        <span className="text-sm text-secondary">Contract ABI ({abi.length} entries)</span>
        <button onClick={copyAbi} className="text-xs text-accent hover:underline">
          {copied ? 'Copied!' : 'Copy ABI'}
        </button>
      </div>
      <pre className="mono text-xs bg-bg-input rounded p-3 overflow-x-auto max-h-96 overflow-y-auto whitespace-pre-wrap">
        {abiStr}
      </pre>
    </div>
  );
}

function ReadContract({ address, abi }: { address: string; abi: any[] }) {
  const readFns = abi.filter(
    (item) => item.type === 'function' && (item.stateMutability === 'view' || item.stateMutability === 'pure')
  );

  if (readFns.length === 0) {
    return <div className="text-secondary text-sm">No read functions available</div>;
  }

  return (
    <div className="space-y-3">
      {readFns.map((fn, i) => (
        <ReadFunction key={i} address={address} fn={fn} index={i} />
      ))}
    </div>
  );
}

function ReadFunction({ address, fn, index }: { address: string; fn: any; index: number }) {
  const [inputs, setInputs] = useState<string[]>(new Array(fn.inputs?.length || 0).fill(''));
  const [result, setResult] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function query() {
    setLoading(true);
    setError(null);
    setResult(null);
    try {
      const { encodeFunctionData, decodeFunctionResult } = await import('viem');
      const data = encodeFunctionData({
        abi: [fn],
        functionName: fn.name,
        args: inputs.map((v, i) => {
          const type = fn.inputs[i]?.type || '';
          if (type.startsWith('uint') || type.startsWith('int')) return BigInt(v);
          if (type === 'bool') return v === 'true';
          return v;
        }),
      });

      const res = await fetch(getRpcUrl(), {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          jsonrpc: '2.0',
          method: 'eth_call',
          params: [{ to: address, data }, 'latest'],
          id: 1,
        }),
      });
      const json = await res.json();

      if (json.error) {
        setError(json.error.message);
      } else {
        const decoded = decodeFunctionResult({
          abi: [fn],
          functionName: fn.name,
          data: json.result,
        });
        setResult(String(decoded));
      }
    } catch (e: any) {
      setError(e.message);
    } finally {
      setLoading(false);
    }
  }

  return (
    <div className="bg-bg-input rounded p-3">
      <div className="flex items-center gap-2 mb-2">
        <span className="text-accent text-xs font-mono">{index + 1}.</span>
        <span className="text-sm font-medium">{fn.name}</span>
        <span className="text-xs text-secondary">
          ({fn.outputs?.map((o: any) => o.type).join(', ') || 'void'})
        </span>
      </div>
      {fn.inputs?.map((inp: any, i: number) => (
        <div key={i} className="mb-2">
          <label className="text-xs text-secondary block mb-1">
            {inp.name || `arg${i}`} ({inp.type})
          </label>
          <input
            className="search-input text-xs"
            value={inputs[i]}
            onChange={(e) => {
              const newInputs = [...inputs];
              newInputs[i] = e.target.value;
              setInputs(newInputs);
            }}
            placeholder={inp.type}
          />
        </div>
      ))}
      <button
        onClick={query}
        disabled={loading}
        className="px-3 py-1 text-xs rounded bg-accent text-background font-medium hover:opacity-90 disabled:opacity-50"
      >
        {loading ? 'Querying...' : 'Query'}
      </button>
      {result !== null && (
        <div className="mt-2 text-sm mono bg-background rounded p-2 break-all">{result}</div>
      )}
      {error && (
        <div className="mt-2 text-sm text-error">{error}</div>
      )}
    </div>
  );
}

function WriteContract({ address, abi }: { address: string; abi: any[] }) {
  const writeFns = abi.filter(
    (item) =>
      item.type === 'function' &&
      item.stateMutability !== 'view' &&
      item.stateMutability !== 'pure'
  );

  if (writeFns.length === 0) {
    return <div className="text-secondary text-sm">No write functions available</div>;
  }

  return (
    <div className="space-y-3">
      <div className="text-sm text-warning mb-2">
        Connect your wallet to write to this contract. Transactions are signed client-side.
      </div>
      {writeFns.map((fn, i) => (
        <WriteFunction key={i} address={address} fn={fn} index={i} />
      ))}
    </div>
  );
}

function WriteFunction({ address, fn, index }: { address: string; fn: any; index: number }) {
  const [inputs, setInputs] = useState<string[]>(new Array(fn.inputs?.length || 0).fill(''));
  const [status, setStatus] = useState<string>('');

  async function execute() {
    try {
      const { encodeFunctionData } = await import('viem');
      const data = encodeFunctionData({
        abi: [fn],
        functionName: fn.name,
        args: inputs.map((v, i) => {
          const type = fn.inputs[i]?.type || '';
          if (type.startsWith('uint') || type.startsWith('int')) return BigInt(v);
          if (type === 'bool') return v === 'true';
          return v;
        }),
      });

      if (typeof window === 'undefined' || !(window as any).ethereum) {
        setStatus('No wallet detected. Install MetaMask or similar.');
        return;
      }

      const ethereum = (window as any).ethereum;
      const accounts = await ethereum.request({ method: 'eth_requestAccounts' });
      const txHash = await ethereum.request({
        method: 'eth_sendTransaction',
        params: [{ from: accounts[0], to: address, data }],
      });
      setStatus(`Tx sent: ${txHash}`);
    } catch (e: any) {
      setStatus(`Error: ${e.message}`);
    }
  }

  return (
    <div className="bg-bg-input rounded p-3">
      <div className="flex items-center gap-2 mb-2">
        <span className="text-warning text-xs font-mono">{index + 1}.</span>
        <span className="text-sm font-medium">{fn.name}</span>
        {fn.stateMutability === 'payable' && (
          <span className="pill pill-warning text-[0.625rem]">payable</span>
        )}
      </div>
      {fn.inputs?.map((inp: any, i: number) => (
        <div key={i} className="mb-2">
          <label className="text-xs text-secondary block mb-1">
            {inp.name || `arg${i}`} ({inp.type})
          </label>
          <input
            className="search-input text-xs"
            value={inputs[i]}
            onChange={(e) => {
              const newInputs = [...inputs];
              newInputs[i] = e.target.value;
              setInputs(newInputs);
            }}
            placeholder={inp.type}
          />
        </div>
      ))}
      <button
        onClick={execute}
        className="px-3 py-1 text-xs rounded bg-warning text-background font-medium hover:opacity-90"
      >
        Write
      </button>
      {status && <div className="mt-2 text-xs mono break-all">{status}</div>}
    </div>
  );
}
