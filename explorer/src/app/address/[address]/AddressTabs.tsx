'use client';

import { useState } from 'react';
import { ContractTab } from '@/components/ContractTab';
import { LiveAddressTxs } from '@/components/LiveAddressTxs';
import { InternalTxsTab } from '@/components/InternalTxsTab';
import { TokenTransfersTab } from '@/components/TokenTransfersTab';

type TabKey = 'txns' | 'internal' | 'erc20' | 'nft' | 'contract';

interface AddressTabsProps {
  address: string;
  transactions: any[];
  isContract: boolean;
  contractCode?: string;
  verified?: boolean;
  abi?: any;
  source?: any;
  compilerVersion?: string;
  optimizationRuns?: number;
  contractName?: string;
}

export function AddressTabs({ address, transactions, isContract, contractCode, verified, abi, source, compilerVersion, optimizationRuns, contractName }: AddressTabsProps) {
  const [tab, setTab] = useState<TabKey>('txns');

  return (
    <div className="card">
      <div className="flex border-b border-border overflow-x-auto">
        <button className={`tab-btn ${tab === 'txns' ? 'active' : ''}`} onClick={() => setTab('txns')}>
          Transactions
        </button>
        <button className={`tab-btn ${tab === 'internal' ? 'active' : ''}`} onClick={() => setTab('internal')}>
          Internal Txns
        </button>
        <button className={`tab-btn ${tab === 'erc20' ? 'active' : ''}`} onClick={() => setTab('erc20')}>
          Token Transfers (ERC-20)
        </button>
        <button className={`tab-btn ${tab === 'nft' ? 'active' : ''}`} onClick={() => setTab('nft')}>
          NFT Transfers
        </button>
        {isContract && (
          <button className={`tab-btn ${tab === 'contract' ? 'active' : ''}`} onClick={() => setTab('contract')}>
            Contract {verified && <span className="ml-1 text-success">&#10003;</span>}
          </button>
        )}
      </div>

      <div>
        {tab === 'txns' && <LiveAddressTxs address={address} initialTxs={transactions} />}
        {tab === 'internal' && <InternalTxsTab address={address} />}
        {tab === 'erc20' && <TokenTransfersTab address={address} tokenType="ERC-20" />}
        {tab === 'nft' && <TokenTransfersTab address={address} tokenType="ERC-721" />}
        {tab === 'contract' && (
          <ContractTab
            address={address}
            code={contractCode}
            verified={verified}
            abi={abi}
            source={source}
            compilerVersion={compilerVersion}
            optimizationRuns={optimizationRuns}
            contractName={contractName}
          />
        )}
      </div>
    </div>
  );
}
