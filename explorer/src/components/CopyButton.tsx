'use client';

import { useState } from 'react';

export function CopyButton({ text }: { text: string }) {
  const [copied, setCopied] = useState(false);

  async function handleCopy() {
    await navigator.clipboard.writeText(text);
    setCopied(true);
    setTimeout(() => setCopied(false), 1500);
  }

  return (
    <button className="copy-btn ml-1" onClick={handleCopy} title="Copy">
      {copied ? '✓' : '⧉'}
    </button>
  );
}
