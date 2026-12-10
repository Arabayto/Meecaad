import { BrowserRouter, Navigate, Outlet, Route, Routes, useParams } from 'react-router-dom';
import { AppShell, visibleNav } from './layouts/AppShell';
import { PortalProvider, useAuth, type Perm, type PortalId } from './contexts/AuthContext';
import { LoginPage } from './pages/LoginPage';
import { PortalChooser } from './pages/PortalChooser';
import { DashboardPage } from './pages/DashboardPage';
import { RestaurantPOS } from './pages/RestaurantPage';
import { ProfitTrackingPage } from './pages/ProfitTracking';
import { XisaabPage } from './pages/XisaabPage';
import { FinancePage } from './pages/FinancePage';
import { StoreSalesPage } from './pages/StoreSalesPage';
import { RestaurantDashboard, RestaurantReports } from './pages/RestaurantReports';
import { EmployeesPage } from './pages/EmployeesPage';
import { ClosingsPage, RestaurantShiftsPage, ShiftPage } from './pages/ShiftPage';
import { OwnerOverview, OwnerReports } from './pages/OwnerPages';
import { StoreReports } from './pages/StoreReports';
import { SalesPage } from './pages/SalesPage';
import { StockPage } from './pages/StockPage';
import { PurchasesPage } from './pages/PurchasesPage';
import { ExpensesPage } from './pages/ExpensesPage';
import { PartiesPage } from './pages/PartiesPage';
import { BusinessSettings } from './pages/BusinessSettings';
import { FuelInventory } from './pages/FuelInventory';
import { FuelDashboard, FuelReports, FuelSalesPage, FuelSettings, FuelShiftsPage } from './pages/FuelStation';
import { UsersPage } from './pages/UsersPage';
import { SettingsPage } from './pages/SettingsPage';
import { AuditPage } from './pages/AuditPage';

const PORTAL_IDS: PortalId[] = ['restaurant', 'store', 'fuel', 'admin'];

/** Start-up could not reach the server: say so (with a retry) instead of showing the login page. */
function CannotConnect() {
  const { connectionError, retry } = useAuth();
  return (
    <div style={{ display: 'flex', minHeight: '100vh', justifyContent: 'center', alignItems: 'center', background: '#f4fbf4', padding: 16, textAlign: 'center' }}>
      <div style={{ maxWidth: 380 }}>
        <h2 style={{ color: '#0B8F08', margin: '0 0 8px' }}>Cannot reach Meecaad</h2>
        <p style={{ margin: '0 0 6px' }}>{connectionError}</p>
        <p className="small muted" style={{ margin: '0 0 16px' }}>You are still signed in. It tries again by itself; if mobile data stays weak, switch to Wi-Fi or another network.</p>
        <button type="button" className="btn btn-primary" onClick={retry}>Try again</button>
      </div>
    </div>
  );
}

function Loading() {
  return (
    <div style={{ display: 'flex', height: '100vh', justifyContent: 'center', alignItems: 'center', background: '#f4fbf4' }}>
      <p style={{ color: '#066006', fontWeight: 500 }}>Loading Meecaad…</p>
    </div>
  );
}

/**
 * One portal: signed in AND allowed into this business (or, for admin, the
 * owner). Everything below sees this portal's business only.
 */
function Portal() {
  const { portal } = useParams();
  const { user, loading, portals } = useAuth();
  const id = portal as PortalId;
  if (!PORTAL_IDS.includes(id)) return <Navigate to="/" replace />;
  if (loading) return <Loading />;
  if (!user) return <Navigate to={`/${id}/login`} replace />;
  if (!portals.includes(id)) return <Navigate to="/" replace state={{ denied: id }} />;
  return (
    <PortalProvider id={id}>
      {/* key: a different portal starts fresh (no cart or form carries over between businesses) */}
      <AppShell key={id}><Outlet /></AppShell>
    </PortalProvider>
  );
}

function PortalLogin() {
  const { portal } = useParams();
  return PORTAL_IDS.includes(portal as PortalId) ? <LoginPage portal={portal as PortalId} /> : <Navigate to="/" replace />;
}

/** The page only for users holding one of the permissions in this portal; otherwise the portal's home. */
function Need({ perms, children }: { perms: Perm[]; children: JSX.Element }) {
  const { can } = useAuth();
  return perms.some(can) ? children : <PortalHome />;
}

/** A portal's landing page: its dashboard, or the first page this user can use there. */
function PortalHome() {
  const { can, portal, path, user } = useAuth();
  if (portal === 'restaurant' && can('reports')) return <RestaurantDashboard />;
  if (portal === 'fuel' && can('reports')) return <FuelDashboard />;
  if (portal === 'admin') return <OwnerOverview />;
  if (can('reports')) return <DashboardPage />;
  const first = visibleNav(portal!, can, Boolean(user?.owner)).find((n) => n.path !== '/');
  return first ? <Navigate to={path(first.path)} replace /> : <div className="mc-note">Your account has no pages in this portal. Ask the owner.</div>;
}

/** Pages that exist in a portal; anything else goes to that portal's home. */
function PortalPage() {
  const { page } = useParams();
  const { portal } = useAuth();
  const p = portal!;
  const pages: Record<string, [Perm[], JSX.Element]> = p === 'admin' ? {
    reports: [['users'], <OwnerReports />],
    customers: [['users'], <PartiesPage kind="customers" />],
    suppliers: [['users'], <PartiesPage kind="suppliers" />],
    users: [['users'], <UsersPage />],
    employees: [['users'], <EmployeesPage />],
    settings: [['users'], <SettingsPage />],
    audit: [['users'], <AuditPage />],
  } : p === 'restaurant' ? {
    // A simple restaurant: orders, sales, menu, expenses, customers, reports.
    // One page for the whole sale: menu, order, payment, open orders and today's sales.
    pos: [['sell'], <RestaurantPOS />],
    orders: [['sell'], <Navigate to="/restaurant/pos" replace />],
    'order-list': [['sell'], <Navigate to="/restaurant/pos" replace />],
    sales: [['sell', 'reports'], <Navigate to="/restaurant/pos" replace />],
    menu: [['catalog'], <StockPage view="menu" />],
    expenses: [['expense'], <ExpensesPage />],
    customers: [['sell', 'reports'], <PartiesPage kind="customers" />],
    reports: [['reports'], <RestaurantReports />],
    profit: [['reports'], <ProfitTrackingPage />],
    xisaab: [['reports'], <XisaabPage />],
    finance: [['reports'], <FinancePage />],
    shift: [['sell'], <ShiftPage />],
    users: [['team'], <UsersPage />],
    employees: [['team'], <EmployeesPage />],
    closings: [['reports'], <ClosingsPage />],
    shifts: [['reports'], <RestaurantShiftsPage />],
    settings: [['catalog'], <BusinessSettings />],
  } : p === 'fuel' ? {
    // The fuel station: sales (open shift → sales → xisaab xidh), shifts, credit customers, reports, settings.
    sales: [['fuel', 'reports'], <FuelSalesPage />],
    shifts: [['fuel', 'reports'], <FuelShiftsPage />],
    inventory: [['stock'], <FuelInventory />],
    suppliers: [['purchase', 'stock'], <PartiesPage kind="suppliers" />],
    users: [['team'], <UsersPage />],
    employees: [['team'], <EmployeesPage />],
    expenses: [['expense'], <ExpensesPage />],
    customers: [['fuel', 'reports'], <PartiesPage kind="customers" />],
    reports: [['reports'], <FuelReports />],
    profit: [['reports'], <ProfitTrackingPage />],
    xisaab: [['reports'], <XisaabPage />],
    finance: [['reports'], <FinancePage />],
    settings: [['catalog'], <FuelSettings />],
  } : {
    // Sales — the pharmacy's page: figures, filters, records and a New Sale window.
    sales: [['sell', 'reports'], <StoreSalesPage />],
    sell: [['sell'], <Navigate to="/store/sales" replace />],
    stock: [['stock', 'catalog'], <StockPage view="products" />],
    purchases: [['purchase'], <PurchasesPage />],
    expenses: [['expense'], <ExpensesPage />],
    customers: [['sell', 'reports'], <PartiesPage kind="customers" />],
    suppliers: [['purchase'], <PartiesPage kind="suppliers" />],
    closing: [['close'], <Navigate to="/store/xisaab" replace />],   // daily closing removed: Xisaab Xidh
    reports: [['reports'], <StoreReports />],
    settings: [['catalog'], <BusinessSettings />],
    users: [['team'], <UsersPage />],
    employees: [['team'], <EmployeesPage />],
    profit: [['reports'], <ProfitTrackingPage />],
    xisaab: [['reports', 'close'], <XisaabPage />],
  } as Record<string, [Perm[], JSX.Element]>;
  const entry = pages[page ?? ''];
  if (!entry) return <Navigate to={`/${p}`} replace />;
  return <Need perms={entry[0]}>{entry[1]}</Need>;
}

export function App() {
  const { connectionError, user, loading } = useAuth();
  // Could not reach the server at start-up: not signed out, just no connection.
  if (connectionError && !user && !loading) return <CannotConnect />;
  return (
    <BrowserRouter future={{ v7_startTransition: true, v7_relativeSplatPath: true }}>
      <Routes>
        <Route path="/" element={<PortalChooser />} />
        <Route path="/login" element={<PortalChooser />} />
        <Route path="/:portal/login" element={<PortalLogin />} />
        <Route path="/:portal" element={<Portal />}>
          <Route index element={<PortalHome />} />
          <Route path=":page" element={<PortalPage />} />
        </Route>
        <Route path="*" element={<Navigate to="/" replace />} />
      </Routes>
    </BrowserRouter>
  );
}
