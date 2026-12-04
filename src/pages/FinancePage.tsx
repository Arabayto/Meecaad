// Finance (restaurant and fuel station): all the money of the business in one place, one tab each —
// an overview of today / this week / this month, today's money (Xisaab Xidh), profit, shift closings
// (restaurant) and every transaction. The restaurant shows Shillings first, dollars underneath.
import { useState } from 'react';
import { useNavigate, useSearchParams } from 'react-router-dom';
import { Landmark } from 'lucide-react';
import { get, money } from '../api';
import { useAuth } from '../contexts/AuthContext';
import { Tabs } from '../components/Tabs';
import { ErrorBox, PageHeader, Stat, useLoad } from '../components/ui';
import { PageSkeleton } from '../components/LoadingSpinner';
import { XisaabPage } from './XisaabPage';
import { ProfitTrackingPage } from './ProfitTracking';
import { ClosingsPage } from './ShiftPage';
import { Ledger } from './ReportsPage';

const PERIODS = [
  { key: 'today', label: 'Today', vs: 'yesterday' },
  { key: 'week', label: 'This week', vs: 'lastWeek' },
  { key: 'month', label: 'This month', vs: 'lastMonth' },
] as const;

export function FinancePage() {
  const { business, businessName } = useAuth();
  const [params, setParams] = useSearchParams();
  const tab = params.get('tab') ?? 'overview';
  const tabs = [
    { key: 'overview', label: 'Overview' },
    { key: 'today', label: "Today's money (Xisaab Xidh)" },
    { key: 'profit', label: 'Profit' },
    ...(business === 'restaurant' ? [{ key: 'closings', label: 'Shift closings' }] : []),
    { key: 'transactions', label: 'All transactions' },
  ];
  return (
    <div className="module-page">
      <PageHeader icon={<Landmark size={22} />} title={`Finance — ${businessName(business)}`} subtitle="All the money of the business: what came in, what went out, the profit, the closings" />
      <div className="panel no-print" style={{ paddingBottom: 0 }}><Tabs tabs={tabs} activeTab={tab} onTabChange={(t) => setParams({ tab: t }, { replace: true })} /></div>
      {tab === 'overview' && <Overview />}
      {tab === 'today' && <XisaabPage />}
      {tab === 'profit' && <ProfitTrackingPage />}
      {tab === 'closings' && business === 'restaurant' && <ClosingsPage />}
      {tab === 'transactions' && <div className="panel"><Ledger scope={business!} /></div>}
    </div>
  );
}

/** The money at a glance: sales, costs, profit, money in by method, debts. */
function Overview() {
  const { business, path } = useAuth();
  const navigate = useNavigate();
  const [period, setPeriod] = useState<(typeof PERIODS)[number]>(PERIODS[0]);
  const d = useLoad(() => get('/dashboard', { business }), [business]);
  const rates = useLoad(() => (business === 'restaurant' ? get('/rates', { business }) : Promise.resolve(null)), [business]);
  const rate: number | null = business === 'restaurant' ? rates.data?.current?.rate ?? null : null;
  if (!d.data) return d.error ? <ErrorBox error={d.error} /> : <PageSkeleton />;
  const x = d.data;
  const now = x.figures[period.key][business!];
  const before = x.figures[period.vs][business!];
  const sum = (rows: any[], f = 'total') => rows.filter((r) => r.business_id === business).reduce((t, r) => t + (r[f] ?? 0), 0);
  // Shillings first in the restaurant (when its rate is set), dollars underneath.
  const amt = (c: number) => (rate ? `${Math.round((c / 100) * rate).toLocaleString('en-US')} SLSH` : money(c));
  const sub = (c: number, extra?: string) => [rate ? money(c) : '', extra].filter(Boolean).join(' · ');
  const flowIn = x.flow.filter((f: any) => f.business_id === business).reduce((t: number, f: any) => t + f.money_in, 0);
  const flowOut = x.flow.filter((f: any) => f.business_id === business).reduce((t: number, f: any) => t + f.money_out, 0);
  const methods = x.cash.filter((c: any) => c.business_id === business);
  const change = (a: number, b: number) => (b ? `${a >= b ? '▲' : '▼'} ${Math.abs(Math.round(((a - b) / Math.abs(b)) * 100))}% vs before` : '');
  return (
    <div className="form-stack">
      <div className="scope-tabs">
        {PERIODS.map((p) => <button key={p.key} type="button" className={period.key === p.key ? 'active' : ''} onClick={() => setPeriod(p)}>{p.label}</button>)}
      </div>
      <h3 className="dash-title">The business · {period.label}</h3>
      <section className="stat-grid stat-grid--4">
        <Stat label="Sales" value={amt(now.revenue)} sub={sub(now.revenue, change(now.revenue, before.revenue))} />
        <Stat label="Expenses" value={amt(now.expenses)} sub={sub(now.expenses)} />
        <Stat label="Cost of goods & losses" value={amt(now.cogs + now.losses + now.cashDiff)} sub={sub(now.cogs + now.losses + now.cashDiff)} />
        <Stat label="Profit" value={amt(now.profit)} tone={now.profit < 0 ? 'red' : 'green'} sub={sub(now.profit, change(now.profit, before.profit))} />
      </section>
      <h3 className="dash-title">Money today</h3>
      <section className="stat-grid stat-grid--4">
        <Stat label="Came in today" value={amt(flowIn)} sub={sub(flowIn)} />
        <Stat label="Went out today" value={amt(flowOut)} sub={sub(flowOut, 'expenses, suppliers, refunds')} tone={flowOut ? 'red' : undefined} />
        <Stat label="Money held now" value={amt(methods.reduce((t: number, c: any) => t + c.balance, 0))} sub={methods.map((c: any) => `${c.method_name} ${amt(c.balance)}`).join(' · ')} />
        <Stat label="Customers owe" value={money(sum(x.receivable))} sub={`${Math.round(sum(x.receivableSlsh ?? [])).toLocaleString('en-US')} SLSH · ${sum(x.receivable, 'parties')} customers`} />
      </section>
      <div className="row">
        <button type="button" className="btn btn-secondary" onClick={() => navigate(path('/finance?tab=today'))}>Today's money in detail</button>
        <button type="button" className="btn btn-secondary" onClick={() => navigate(path('/expenses'))}>Expenses</button>
        <button type="button" className="btn btn-secondary" onClick={() => navigate(path('/finance?tab=transactions'))}>All transactions</button>
      </div>
    </div>
  );
}
