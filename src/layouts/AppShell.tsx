import { useEffect, useState, type ReactNode } from 'react';
import { InstallAppButton } from '../components/AddToHome';
import { Link, NavLink, useLocation, useNavigate } from 'react-router-dom';
import {
  BarChart3, BookOpen, HandCoins, ClipboardCheck, Coffee, FileClock, Fuel, Gauge, Home, LogOut, Menu, PackageSearch, Receipt,
  Settings, ShoppingBag, ShoppingCart, Store, TrendingUp, Truck, UserCheck, Users, Wallet, X, Calculator, Landmark,
} from 'lucide-react';
import { useAuth, PORTALS, ROLE_LABELS, type Perm, type PortalId } from '../contexts/AuthContext';
import { ErrorBoundary } from '../components/ErrorBoundary';
import { useRefreshing } from '../components/ui';

export interface NavItem { label: string; path: string; icon: typeof Home; perms: Perm[]; notOwner?: boolean }

/** Each portal has its own navigation. Items show when the user holds any of `perms` in that business. */
export const PORTAL_NAV: Record<PortalId, NavItem[]> = {
  // A simple restaurant: take orders, get paid, keep the menu, expenses and debts.
  restaurant: [
    { label: 'Dashboard', path: '/', icon: Home, perms: ['reports'] },
    { label: 'Point of Sale', path: '/pos', icon: ShoppingCart, perms: ['sell'] },   // orders, payment and sales history on one page
    { label: 'Close My Shift', path: '/shift', icon: Wallet, perms: ['sell'] },   // everyone who sells, the Super Admin too
    { label: 'Shifts', path: '/shifts', icon: ClipboardCheck, perms: ['reports'] },   // shift hours and every closing (Admins)
    { label: 'Menu', path: '/menu', icon: Coffee, perms: ['catalog'] },
    { label: 'Expenses', path: '/expenses', icon: ShoppingBag, perms: ['expense'] },
    { label: 'Customers & Debts', path: '/customers', icon: UserCheck, perms: ['sell', 'reports'] },
    // Finance: today's money (Xisaab Xidh), profit, shift closings and all transactions, one tab each.
    { label: 'Finance', path: '/finance', icon: Landmark, perms: ['reports'] },
    { label: 'Reports', path: '/reports', icon: BarChart3, perms: ['reports'] },
    { label: 'Employees', path: '/employees', icon: HandCoins, perms: ['team'] },   // salaries, advances, money lost (Admins)
    { label: 'Users & Roles', path: '/users', icon: BookOpen, perms: ['team'] },   // Super Admin; Branch Admin: its sales team
    { label: 'Settings', path: '/settings', icon: Settings, perms: ['catalog'] },   // exchange rate, takeaway charges
  ],
  store: [
    { label: 'Dashboard', path: '/', icon: Home, perms: ['reports'] },
    { label: 'Sales', path: '/sales', icon: ShoppingCart, perms: ['sell', 'reports'] },   // records + New Sale window (like the pharmacy)
    { label: 'Products & Stock', path: '/stock', icon: PackageSearch, perms: ['stock', 'catalog'] },
    { label: 'Purchases', path: '/purchases', icon: Truck, perms: ['purchase'] },
    { label: 'Expenses', path: '/expenses', icon: ShoppingBag, perms: ['expense'] },
    { label: 'Customers & Debts', path: '/customers', icon: UserCheck, perms: ['sell', 'reports'] },
    { label: 'Suppliers', path: '/suppliers', icon: Users, perms: ['purchase'] },
    { label: 'Xisaab Xidh', path: '/xisaab', icon: Calculator, perms: ['reports', 'close'] },
    { label: 'Profit Tracking', path: '/profit', icon: TrendingUp, perms: ['reports'] },
    { label: 'Reports', path: '/reports', icon: BarChart3, perms: ['reports'] },
    { label: 'Employees', path: '/employees', icon: HandCoins, perms: ['team'] },   // salaries, advances, money lost (Admins)
    { label: 'Users & Roles', path: '/users', icon: BookOpen, perms: ['team'] },   // Super Admin; Branch Admin: its sales team
    { label: 'Settings', path: '/settings', icon: Settings, perms: ['catalog'] },   // exchange rate
  ],
  // The fuel station: open a shift, record sales, xisaab xidh; shifts, debts, reports, rate.
  fuel: [
    { label: 'Dashboard', path: '/', icon: Home, perms: ['reports'] },
    { label: 'Sales', path: '/sales', icon: Fuel, perms: ['fuel', 'reports'] },
    { label: 'Shifts', path: '/shifts', icon: ClipboardCheck, perms: ['fuel', 'reports'] },
    { label: 'Inventory', path: '/inventory', icon: PackageSearch, perms: ['stock'] },
    { label: 'Expenses', path: '/expenses', icon: ShoppingBag, perms: ['expense'] },
    { label: 'Credit Customers', path: '/customers', icon: UserCheck, perms: ['fuel', 'reports'] },
    { label: 'Suppliers', path: '/suppliers', icon: Truck, perms: ['purchase', 'stock'] },
    { label: 'Finance', path: '/finance', icon: Landmark, perms: ['reports'] },
    { label: 'Reports', path: '/reports', icon: BarChart3, perms: ['reports'] },
    { label: 'Employees', path: '/employees', icon: HandCoins, perms: ['team'] },   // salaries, advances, money lost (Admins)
    { label: 'Users & Roles', path: '/users', icon: BookOpen, perms: ['team'] },   // Super Admin; Branch Admin: its sales team
    { label: 'Settings', path: '/settings', icon: Settings, perms: ['catalog'] },
  ],
  admin: [
    { label: 'Overview', path: '/', icon: Home, perms: ['users'] },
    { label: 'Reports', path: '/reports', icon: BarChart3, perms: ['users'] },
    { label: 'Customers', path: '/customers', icon: UserCheck, perms: ['users'] },
    { label: 'Suppliers', path: '/suppliers', icon: Users, perms: ['users'] },
    { label: 'Employees', path: '/employees', icon: HandCoins, perms: ['users'] },
    { label: 'Users & Roles', path: '/users', icon: BookOpen, perms: ['users'] },
    { label: 'Settings', path: '/settings', icon: Settings, perms: ['users'] },
    { label: 'Audit Log', path: '/audit', icon: FileClock, perms: ['users'] },
  ],
};

export const PORTAL_ICON: Record<PortalId, typeof Home> = { restaurant: Coffee, store: Store, fuel: Fuel, admin: Settings };

export function visibleNav(portal: PortalId, can: (p: Perm) => boolean, owner = false) {
  return PORTAL_NAV[portal].filter((n) => n.perms.some(can) && !(owner && n.notOwner));
}

export function AppShell({ children }: { children: ReactNode }) {
  const { user, logout, can, portal, portals, path, business } = useAuth();
  const navigate = useNavigate();
  const location = useLocation();
  const [mobileOpen, setMobileOpen] = useState(false);
  // The height of the top bar, for panels that stay in place under it (the restaurant order).
  useEffect(() => {
    const bar = document.querySelector<HTMLElement>('.topbar');
    if (!bar || typeof ResizeObserver === 'undefined') return;
    const set = () => document.documentElement.style.setProperty('--topbar-h', `${bar.offsetHeight}px`);
    const ro = new ResizeObserver(set); ro.observe(bar); set();
    return () => ro.disconnect();
  }, []);
  const refreshing = useRefreshing();
  const id = portal!;
  const items = visibleNav(id, can, Boolean(user?.owner));
  const rel = location.pathname.slice(id.length + 1) || '/';
  const current = PORTAL_NAV[id].find((n) => (n.path === '/' ? rel === '/' : rel === n.path || rel.startsWith(n.path + '/')));
  const Icon = PORTAL_ICON[id];
  const role = user?.owner ? 'owner' : user?.roles[business];

  return (
    <div className={`app-shell portal-${id}`}>
      {mobileOpen && <div className="sidebar-backdrop" onClick={() => setMobileOpen(false)} aria-hidden="true" />}
      <aside className={`sidebar ${mobileOpen ? 'mobile-open' : ''}`}>
        <div className="brand">
          <div className="brand__logo"><img src="/logo.svg" alt="Meecaad" /></div>
          <div className="brand__text"><strong>Meecaad</strong><span className="brand__portal">{PORTALS[id].short}</span></div>
          <button type="button" className="sidebar-close-btn" onClick={() => setMobileOpen(false)} aria-label="Close menu"><X size={20} /></button>
        </div>

        <nav className="sidebar-nav">
          <div className="sidebar-nav-main">
            {items.map((item) => {
              const ItemIcon = item.icon;
              return (
                <NavLink key={item.path} to={path(item.path)} end={item.path === '/'} onClick={() => setMobileOpen(false)}
                  className={({ isActive }) => `sidebar-link ${isActive ? 'active' : ''}`}>
                  <ItemIcon size={18} />
                  <span>{item.label}</span>
                </NavLink>
              );
            })}
          </div>
          <div className="sidebar-divider" />
          {portals.length > 1 && (
            <Link to="/" className="sidebar-link" onClick={() => setMobileOpen(false)}>
              <Icon size={18} /><span>Other portals</span>
            </Link>
          )}
          <button type="button" className="sidebar-logout" onClick={async () => { await logout(); navigate(`/${id}/login`); }}>
            <LogOut size={18} />
            <span>Log Out</span>
          </button>
        </nav>
      </aside>

      <main className="main">
        <header className="topbar no-print">
          <div className="topbar__left">
            <button type="button" className="mobile-menu-btn" onClick={() => setMobileOpen(true)} aria-label="Open menu"><Menu size={22} /></button>
            <div>
              <p>{PORTALS[id].name}</p>
              <h1>{current?.label ?? PORTALS[id].short}</h1>
            </div>
          </div>
          <div className="topbar__actions">
            <InstallAppButton />
            <div className="user-chip" title={role ? ROLE_LABELS[role] : ''}>
              {user?.full_name} <span className="muted small">· {role ? ROLE_LABELS[role] : ''}</span>
            </div>
          </div>
        </header>
        <div className={`main-content${refreshing ? ' is-refreshing' : ''}`}>
          <ErrorBoundary resetKey={location.pathname}>{children}</ErrorBoundary>
        </div>
      </main>
    </div>
  );
}
