import Link from 'next/link';

interface NavDropdownProps {
  label: string;
  items: { href: string; label: string }[];
}

export function NavDropdown({ label, items }: NavDropdownProps) {
  return (
    <div className="nav-dropdown">
      <button className="nav-dropdown-trigger" tabIndex={0}>
        {label}
        <svg width="10" height="10" viewBox="0 0 10 10" fill="none" stroke="currentColor" strokeWidth="1.5">
          <path d="M2.5 4L5 6.5L7.5 4" />
        </svg>
      </button>
      <div className="nav-dropdown-menu">
        {items.map(item => (
          <Link key={item.href} href={item.href}>
            {item.label}
          </Link>
        ))}
      </div>
    </div>
  );
}
