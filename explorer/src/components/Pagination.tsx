'use client';

import Link from 'next/link';

interface PaginationProps {
  currentPage: number;
  totalPages: number;
  baseUrl: string;
}

export function Pagination({ currentPage, totalPages, baseUrl }: PaginationProps) {
  if (totalPages <= 1) return null;

  const sep = baseUrl.includes('?') ? '&' : '?';

  return (
    <div className="flex items-center gap-2 justify-center py-4 text-sm">
      {currentPage > 1 && (
        <Link
          href={`${baseUrl}${sep}page=${currentPage - 1}`}
          className="px-3 py-1 rounded border border-border hover:bg-bg-hover"
        >
          ‹ Prev
        </Link>
      )}
      <span className="text-secondary">
        Page {currentPage} of {totalPages}
      </span>
      {currentPage < totalPages && (
        <Link
          href={`${baseUrl}${sep}page=${currentPage + 1}`}
          className="px-3 py-1 rounded border border-border hover:bg-bg-hover"
        >
          Next ›
        </Link>
      )}
    </div>
  );
}
