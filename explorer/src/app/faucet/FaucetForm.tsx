'use client';

import { useState, useTransition, useEffect, useCallback } from 'react';
import Link from 'next/link';
import { faucetDrip, faucetStatus } from './actions';
import type { FaucetResult } from './actions';

export function FaucetForm() {
  const [address, setAddress] = useState('');
  const [amount, setAmount] = useState('1');
  const [result, setResult] = useState<FaucetResult | null>(null);
  const [allowance, setAllowance] = useState<{
    received24h: number;
    remaining24h: number;
    nextFreeAt: string | null;
    isDelegated?: boolean;
    delegateAddress?: string;
  } | null>(null);
  const [isPending, startTransition] = useTransition();

  const isValidAddress = /^0x[0-9a-fA-F]{40}$/.test(address);
  const amountNum = parseFloat(amount);
  const isValidAmount = !isNaN(amountNum) && amountNum >= 0.1 && amountNum <= 10;

  const fetchAllowance = useCallback((addr: string) => {
    if (/^0x[0-9a-fA-F]{40}$/.test(addr)) {
      faucetStatus(addr).then((status) => {
        if (status) {
          setAllowance({
            received24h: status.received24h,
            remaining24h: status.remaining24h,
            nextFreeAt: status.nextFreeAt,
            isDelegated: status.isDelegated,
            delegateAddress: status.delegateAddress,
          });
        }
      });
    } else {
      setAllowance(null);
    }
  }, []);

  useEffect(() => {
    fetchAllowance(address);
  }, [address, fetchAllowance]);

  function handleSubmit(e: React.FormEvent) {
    e.preventDefault();
    startTransition(async () => {
      const res = await faucetDrip(address, amountNum);
      setResult(res);
      // Refresh allowance after successful drip
      if (res.ok) {
        fetchAllowance(address);
      }
    });
  }

  function resultBorderClass() {
    if (!result) return '';
    if (result.status === 'unconfirmed') return 'border-warning bg-warning/10 text-warning';
    if (result.ok) return 'border-success bg-success/10 text-success';
    return 'border-error bg-error/10 text-error';
  }

  return (
    <div className="space-y-4">
      <form onSubmit={handleSubmit} className="flex gap-3">
        <input
          type="text"
          value={address}
          onChange={(e) => setAddress(e.target.value)}
          placeholder="0x... Enter your address"
          className="search-input flex-1"
          disabled={isPending}
        />
        <input
          type="number"
          value={amount}
          onChange={(e) => setAmount(e.target.value)}
          min={0.1}
          max={10}
          step={0.1}
          className="search-input w-28 text-center"
          disabled={isPending}
        />
        <button
          type="submit"
          disabled={isPending || !isValidAddress || !isValidAmount || allowance?.isDelegated}
          className="px-6 py-2 bg-accent text-white rounded-lg font-medium hover:opacity-90 disabled:opacity-50 transition-opacity"
        >
          {isPending ? 'Sending...' : `Request ${isValidAmount ? amountNum : '?'} ETH`}
        </button>
      </form>

      {isValidAddress && allowance?.isDelegated && (
        <div className="p-3 rounded-lg border border-warning/30 bg-warning/5 text-warning text-sm">
          This address has inherited EIP-7702 delegation code from mainnet (delegate:{' '}
          <Link href={`/address/${allowance.delegateAddress}`} className="mono text-xs text-accent hover:underline">
            {allowance.delegateAddress?.slice(0, 10)}...{allowance.delegateAddress?.slice(-6)}
          </Link>
          ). Transfers may revert. Use a fresh address instead.
        </div>
      )}

      {isValidAddress && allowance && !allowance.isDelegated && (
        <div className={`p-3 rounded-lg border text-sm ${
          allowance.remaining24h > 0
            ? 'border-success/30 bg-success/5 text-success'
            : 'border-error/30 bg-error/5 text-error'
        }`}>
          Daily allowance: {allowance.remaining24h.toFixed(2)} / 100 ETH remaining
          {allowance.remaining24h === 0 && allowance.nextFreeAt && (
            <span className="ml-2 text-secondary">
              (frees up at {new Date(allowance.nextFreeAt).toLocaleTimeString()})
            </span>
          )}
        </div>
      )}

      {result && (
        <div className={`p-4 rounded-lg border ${resultBorderClass()}`}>
          <p>{result.message}</p>
          {result.txHash && (
            <p className="mt-2 text-sm">
              Transaction:{' '}
              <Link href={`/tx/${result.txHash}`} className="mono text-accent hover:underline">
                {result.txHash.slice(0, 18)}...{result.txHash.slice(-8)}
              </Link>
            </p>
          )}
        </div>
      )}

      <div className="text-sm text-secondary space-y-2">
        <p>0.1–10 ETH per request, 100 ETH daily budget per address.</p>
        <p>Funds are sent from a dedicated faucet wallet as real on-chain transactions.</p>
        <p>These tokens have no real value. They are for testing and development only.</p>
      </div>
    </div>
  );
}
