import { createContext, useCallback, useContext, useEffect, useState, type ReactNode } from 'react';
import { ApiError, clearPageCache, get, post, setUnauthorizedHandler } from '../api';

export type Perm = 'sell' | 'stock' | 'fuel' | 'purchase' | 'expense' | 'close' | 'void' | 'catalog' | 'reports' | 'users' | 'team';
export type BizRole = 'manager' | 'cashier' | 'staff';
export type PortalId = 'restaurant' | 'store' | 'fuel' | 'admin';
export interface User { id: string; username: string; full_name: string; role: string; owner: boolean; businesses: string[]; roles: Record<string, BizRole | 'owner'> }
export interface Business { id: string; name: string; kind: 'restaurant' | 'fuel' | 'store' }
export interface Method { id: string; name: string; active: number }

// Mirrors server/lib.ts BUSINESS_FEATURES and BIZ_ROLE_PERMS (the server enforces; this only hides what cannot be used).
export const BUSINESS_FEATURES: Record<string, Perm[]> = {
  restaurant: ['sell', 'expense', 'void', 'catalog', 'reports', 'users', 'team'],
  store: ['sell', 'stock', 'purchase', 'expense', 'close', 'void', 'catalog', 'reports', 'users', 'team'],
  fuel: ['fuel', 'stock', 'purchase', 'expense', 'void', 'catalog', 'reports', 'users', 'team'],
};
export const BIZ_ROLE_PERMS: Record<BizRole, Record<string, Perm[]>> = {
  // Branch Admin: runs this business and its sales team (not other admins, owners or businesses).
  manager: {
    restaurant: ['sell', 'expense', 'void', 'catalog', 'reports', 'team'],
    store: ['sell', 'stock', 'purchase', 'expense', 'close', 'void', 'catalog', 'reports', 'team'],
    fuel: ['fuel', 'stock', 'purchase', 'expense', 'void', 'catalog', 'reports', 'team'],
  },
  // Sales: sells, records small expenses, keeps the shelf / fuel stock, checks the day's money (Xisaab Xidh in the store).
  staff: { restaurant: ['sell', 'expense'], store: ['sell', 'stock', 'close'], fuel: ['fuel', 'expense'] },
  cashier: { restaurant: ['sell', 'expense'], store: ['sell', 'stock', 'close'], fuel: ['fuel', 'expense'] },   // old name of Sales
};
export const ROLE_LABELS: Record<string, string> = { owner: 'Super Admin', manager: 'Branch Admin', cashier: 'Sales', staff: 'Sales' };
export const PORTALS: Record<PortalId, { name: string; short: string }> = {
  restaurant: { name: 'Meecaad Restaurant & Cafe', short: 'Restaurant & Cafe' },
  store: { name: 'Meecaad Store', short: 'Store' },
  fuel: { name: 'Meecaad Fuel Station', short: 'Fuel Station' },
  admin: { name: 'Meecaad Owner Admin', short: 'Owner Admin' },
};

interface AuthValue {
  user: User | null;
  loading: boolean;
  setupRequired: boolean;
  businesses: Business[];
  methods: Method[];
  activeMethods: Method[];
  today: string;
  /** Inside a business portal: that business. In the owner admin: '' (pages show all businesses). */
  business: string;
  portal: PortalId | null;
  businessName: (id: string) => string;
  /** Permission in the current portal's business (owner admin: owner only). */
  can: (perm: Perm) => boolean;
  canIn: (perm: Perm, business: string) => boolean;
  /** Portals this user may open. */
  portals: PortalId[];
  /** Path inside the current portal, e.g. path('/sell') → '/store/sell'. */
  path: (p: string) => string;
  login: (username: string, password: string) => Promise<void>;
  setup: (fullName: string, username: string, password: string) => Promise<void>;
  logout: () => Promise<void>;
  reload: () => Promise<void>;
  /** The server could not be reached at start-up (no connection, too slow): not the same as being signed out. */
  connectionError: string | null;
  /** Try to reach the server again (start-up). */
  retry: () => void;
}

const Ctx = createContext<AuthValue | null>(null);
const PortalCtx = createContext<PortalId | null>(null);

export function AuthProvider({ children }: { children: ReactNode }) {
  const [user, setUser] = useState<User | null>(null);
  const [loading, setLoading] = useState(true);
  const [setupRequired, setSetupRequired] = useState(false);
  const [businesses, setBusinesses] = useState<Business[]>([]);
  const [methods, setMethods] = useState<Method[]>([]);
  const [today, setToday] = useState('');
  const [connectionError, setConnectionError] = useState<string | null>(null);

  const reload = useCallback(async () => {
    const boot = await get('/bootstrap');
    setUser(boot.user);
    setBusinesses(boot.businesses);
    setMethods(boot.methods);
    setToday(boot.today);
  }, []);

  // Start-up: who is signed in. A failed connection (mobile data dropping, too slow) is NOT taken as
  // "signed out" — that sent people to the login page while their session was fine, and they then
  // struggled to sign in on the same bad connection. They get "Cannot reach Meecaad" and a retry instead.
  const start = useCallback(() => {
    setLoading(true);
    setConnectionError(null);
    get('/auth/me')
      .then(async (r) => { setSetupRequired(r.setupRequired); if (r.user) await reload(); else setUser(null); })
      .catch((e) => {
        if (e instanceof ApiError && (e.status === 0 || e.status >= 500)) setConnectionError(e.message);
        else setUser(null);
      })
      .finally(() => setLoading(false));
  }, [reload]);

  useEffect(() => {
    setUnauthorizedHandler(() => { clearPageCache(); setUser(null); });
    start();
  }, [start]);

  // Back online after failing to connect: try again by itself.
  useEffect(() => {
    if (!connectionError) return;
    const again = () => start();
    window.addEventListener('online', again);
    const t = window.setTimeout(again, 10_000);
    return () => { window.removeEventListener('online', again); window.clearTimeout(t); };
  }, [connectionError, start]);

  const canIn = useCallback((perm: Perm, business: string) => {
    if (!user) return false;
    if (user.owner) return Boolean(BUSINESS_FEATURES[business]?.includes(perm));
    const r = user.roles[business];
    return Boolean(r && r !== 'owner' && BIZ_ROLE_PERMS[r][business]?.includes(perm));
  }, [user]);

  const value: AuthValue = {
    user, loading, setupRequired, businesses, methods, today, business: '', portal: null,
    activeMethods: methods.filter((m) => m.active),
    businessName: (id) => businesses.find((b) => b.id === id)?.name.replace('Meecaad ', '') ?? id,
    can: (perm) => Boolean(user?.owner) || (perm !== 'users' && Boolean(user?.businesses.some((b) => canIn(perm, b)))),
    canIn,
    portals: user ? [...(['restaurant', 'store', 'fuel'] as PortalId[]).filter((p) => user.businesses.includes(p)), ...(user.owner ? ['admin' as PortalId] : [])] : [],
    path: (p) => p,
    login: async (username, password) => { clearPageCache(); await post('/auth/login', { username, password }); await reload(); },
    setup: async (fullName, username, password) => { await post('/auth/setup', { fullName, username, password }); setSetupRequired(false); await reload(); },
    logout: async () => { await post('/auth/logout').catch(() => null); clearPageCache(); setUser(null); },
    reload,
    connectionError,
    retry: start,
  };
  return <Ctx.Provider value={value}>{children}</Ctx.Provider>;
}

/** Everything inside renders for one portal: one business (or the owner admin). */
export function PortalProvider({ id, children }: { id: PortalId; children: ReactNode }) {
  return <PortalCtx.Provider value={id}>{children}</PortalCtx.Provider>;
}

export function useAuth(): AuthValue {
  const v = useContext(Ctx);
  const portal = useContext(PortalCtx);
  if (!v) throw new Error('useAuth outside AuthProvider');
  if (!portal) return v;
  const business = portal === 'admin' ? '' : portal;
  return {
    ...v,
    portal,
    business,
    can: (perm) => (business ? v.canIn(perm, business) : Boolean(v.user?.owner)),
    path: (p) => `/${portal}${p === '/' ? '' : p}`,
  };
}
