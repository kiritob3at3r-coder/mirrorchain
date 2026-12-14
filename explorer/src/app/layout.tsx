import { JetBrains_Mono } from 'next/font/google';
import './globals.css';
import { CHAIN_NAME } from '@/lib/config';
import Link from 'next/link';
import { SearchBar } from '@/components/SearchBar';
import { TickerStrip } from '@/components/TickerStrip';
import { NavDropdown } from '@/components/NavDropdown';

const jetbrainsMono = JetBrains_Mono({
  variable: '--font-jetbrains-mono',
  subsets: ['latin'],
});

export const metadata = {
  title: `${CHAIN_NAME} Explorer`,
  description: `Block explorer for ${CHAIN_NAME}`,
};

export default function RootLayout({ children }: LayoutProps<'/'>) {
  return (
    <html lang="en" className={`${jetbrainsMono.variable} h-full`} suppressHydrationWarning>
      <head>
        <script dangerouslySetInnerHTML={{ __html: `
          (function(){
            var t = localStorage.getItem('theme');
            if (!t) t = matchMedia('(prefers-color-scheme:light)').matches ? 'light' : 'dark';
            document.documentElement.dataset.theme = t;
          })();
        `}} />
      </head>
      <body className="min-h-full flex flex-col">
        {/* Ticker Strip */}
        <TickerStrip />

        {/* Navbar */}
        <header className="border-b border-border bg-card sticky top-0 z-50">
          <div className="max-w-[1400px] mx-auto px-4 h-12 flex items-center gap-6">
            <Link href="/" className="flex items-center gap-2 text-foreground font-bold text-lg hover:no-underline">
              <span className="text-accent">&#x25C6;</span>
              <span>{CHAIN_NAME}</span>
            </Link>
            <nav className="hidden md:flex items-center gap-4 text-sm text-secondary">
              <Link href="/" className="hover:text-foreground">Home</Link>
              <NavDropdown
                label="Blockchain"
                items={[
                  { href: '/blocks', label: 'Blocks' },
                  { href: '/txs', label: 'Transactions' },
                ]}
              />
              <Link href="/tokens" className="hover:text-foreground">Tokens</Link>
              <Link href="/faucet" className="hover:text-foreground">Faucet</Link>
            </nav>
            <div className="flex-1" />
          </div>
        </header>

        {/* Hero Band */}
        <div className="hero-band">
          <div className="max-w-[1400px] mx-auto px-4 py-6 relative z-[1]">
            <div className="max-w-2xl mx-auto">
              <SearchBar variant="hero" />
            </div>
          </div>
        </div>

        {/* Content */}
        <main className="flex-1 max-w-[1400px] mx-auto w-full px-4 py-6">
          {children}
        </main>

        {/* Footer */}
        <footer className="border-t border-border py-4 text-center text-sm text-muted">
          <div className="max-w-[1400px] mx-auto px-4">
            {CHAIN_NAME} Explorer &mdash; Shadow chain explorer
          </div>
        </footer>
      </body>
    </html>
  );
}
