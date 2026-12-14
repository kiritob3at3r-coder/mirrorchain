import Link from 'next/link';
import { shortenAddress } from '@/lib/utils';
import { Identicon } from './Identicon';

const NAME_TAGS: Record<string, string> = {
  '0x9472f1451147e5c66474c639f960e8a8760686ee': 'Mirror Faucet',
};

interface AddressLinkProps {
  address: string;
  isContract?: boolean;
  full?: boolean;
}

export function AddressLink({ address, isContract, full }: AddressLinkProps) {
  if (!address) return <span className="text-muted">—</span>;
  const nameTag = NAME_TAGS[address.toLowerCase()];
  return (
    <span className="inline-flex items-center gap-1">
      <Identicon address={address} />
      <Link href={`/address/${address}`} className="mono">
        {nameTag || (full ? address : shortenAddress(address))}
      </Link>
      {nameTag && (
        <span className="text-[0.625rem] px-1 py-px rounded bg-accent/10 text-accent border border-accent/30">
          {nameTag}
        </span>
      )}
      {isContract && !nameTag && (
        <span className="text-[0.625rem] px-1 py-px rounded bg-bg-hover text-secondary border border-border">
          Contract
        </span>
      )}
    </span>
  );
}
