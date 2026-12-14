'use client';

import { useState } from 'react';
import { useRouter } from 'next/navigation';

interface SearchBarProps {
  variant?: 'default' | 'hero';
}

export function SearchBar({ variant = 'default' }: SearchBarProps) {
  const [query, setQuery] = useState('');
  const router = useRouter();

  function handleSearch(e: React.FormEvent) {
    e.preventDefault();
    const q = query.trim();
    if (!q) return;

    if (/^0x[a-fA-F0-9]{64}$/.test(q)) {
      router.push(`/tx/${q}`);
    } else if (/^0x[a-fA-F0-9]{40}$/.test(q)) {
      router.push(`/address/${q}`);
    } else if (/^\d+$/.test(q)) {
      router.push(`/block/${q}`);
    } else {
      router.push(`/search?q=${encodeURIComponent(q)}`);
    }
    setQuery('');
  }

  return (
    <form onSubmit={handleSearch}>
      <input
        type="text"
        className={variant === 'hero' ? 'hero-search-input' : 'search-input'}
        placeholder="Search by address / tx hash / block number / token name"
        value={query}
        onChange={(e) => setQuery(e.target.value)}
      />
    </form>
  );
}
