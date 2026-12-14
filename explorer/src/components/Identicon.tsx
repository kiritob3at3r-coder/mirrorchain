import { identicon } from '@/lib/utils';

export function Identicon({ address }: { address: string }) {
  return (
    <span
      className="identicon"
      style={{ backgroundColor: identicon(address) }}
    />
  );
}
