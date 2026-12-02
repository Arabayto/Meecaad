import { Fragment, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { AlertTriangle, Coffee, Fuel, LayoutDashboard, RefreshCw, Store } from 'lucide-react';
import { get, money, slsh } from '../api';
import { useAuth } from '../contexts/AuthContext';
import { PageSkeleton } from '../components/LoadingSpinner';
import { BizTag, ErrorBox, Money, PageHeader, Stat, fmtTime, useLoad } from '../components/ui';

type Pnl = { revenue: number; cogs: number; expenses: number; losses: number; cashDiff: number; grossProfit: number; profit: number };
const PERIODS = [
  { key: 'today', label: 'Today', vs: 'yesterday', vsLabel: 'yesterday' },
  { key: 'week', label: 'This week', vs: 'lastWeek', vsLabel: 'same days last week' },
  { key: 'month', label: 'This month', vs: 'lastMonth', vsLabel: 'same days last month' },
] as const;
const ICONS: Record<string, typeof Store> = { restaurant: Coffee, fuel: Fuel, store: Store };
// Cash lines of these entry types move money between accounts; they are neither income nor spending.
const INTERNAL = ['transfer', 'transfer_void', 'closing_diff', 'closing_reopen'];

function Trend({ now, before, label }: { now: number; before: number; label: string }) {
  if (!before && !now) return <span className="trend muted">No activity {label} either</span>;
  const diff = now - before;
  const pct = before ? Math.round((diff / Math.abs(before)) * 100) : null;
  return (
    <span className={`trend ${diff >= 0 ? 'trend--up' : 'trend--down'}`}>
      {diff >= 0 ? '▲' : '▼'} {money(Math.abs(diff))}{pct !== null ? ` (${pct > 0 ? '+' : ''}${pct}%)` : ''} vs {label}
    </span>
  );
}

// Alert links are business-relative; the fuel station's page is /pumps.
const ALERT_PAGE: Record<string, string> = { '/fuel': '/pumps' };

export function DashboardPage() {
  const { businesses, businessName, business, path } = useAuth();
  const navigate = useNavigate();
  // In a business portal the dashboard is that business only; the owner admin can switch.
  const [picked, setScope] = useState('all');
  const scope = business || picked;
  const [period, setPeriod] = useState<(typeof PERIODS)[number]>(PERIODS[0]);
  const { data: d, loading, error, reload } = useLoad(() => get('/dashboard', { business: scope }), [scope]);

  if (loading && !d) return <PageSkeleton />;
  if (!d) return <ErrorBox error={error} />;

  // Draw from the selection the data was loaded for (the tabs above already show the new choice).
  const view: string = d.business;
  const key = view;
  const now: Pnl = d.figures[period.key][key];
  const before: Pnl = d.figures[period.vs][key];
  const sumBy = (rows: any[], field = 'total') => rows.reduce((s, r) => s + (r[field] ?? 0), 0);
  const cashTotal = sumBy(d.cash, 'balance');
  const owedToUs = sumBy(d.receivable);
  const owedSlsh = sumBy(d.receivableSlsh ?? []);   // Shillings: a separate total, never converted
  const weOwe = sumBy(d.payable);
  const stockValue = sumBy(d.inventory, 'value');
  const flow = d.flow.filter((f: any) => !INTERNAL.includes(f.entry_type));
  const moneyIn = sumBy(flow, 'money_in');
  const moneyOut = sumBy(flow, 'money_out');
  const outBy = (types: string[]) => flow.filter((f: any) => types.some((t) => f.entry_type.startsWith(t))).reduce((s: number, f: any) => s + f.money_out - f.money_in, 0);
  // From the owner admin, an alert opens the page in that business's own portal.
  const alertLink = (a: any) => (business ? path(ALERT_PAGE[a.link] ?? a.link) : `/${a.business}${ALERT_PAGE[a.link] ?? a.link}`);
  const redAlerts = d.alerts.filter((a: any) => a.level === 'red').length;

  const costs = now.cogs + now.expenses + now.losses + now.cashDiff;
  const methods = [...new Set(d.cash.filter((c: any) => d.scope.includes(c.business_id)).map((c: any) => c.method_name))] as string[];
  const heldBy = (m: string) => d.cash.filter((c: any) => c.method_name === m).reduce((t: number, c: any) => t + c.balance, 0);

  return (
    <div className="dashboard">
      <PageHeader icon={<LayoutDashboard size={22} />} title={view === 'all' ? 'All businesses' : businessName(view)}
        subtitle={`Dashboard · ${d.today}`}
        actions={<button type="button" className="btn btn-secondary btn-sm" onClick={() => reload()}><RefreshCw size={14} /> Refresh</button>} />

      <div className="row row--between">
        {!business && <div className="scope-tabs" role="tablist">
          <button type="button" className={scope === 'all' ? 'active' : ''} onClick={() => setScope('all')}>All Businesses</button>
          {businesses.map((b) => <button key={b.id} type="button" className={scope === b.id ? 'active' : ''} onClick={() => setScope(b.id)}>{businessName(b.id)}</button>)}
        </div>}
        <div className="scope-tabs">
          {PERIODS.map((p) => <button key={p.key} type="button" className={period.key === p.key ? 'active' : ''} onClick={() => setPeriod(p)}>{p.label}</button>)}
        </div>
      </div>

      {/* 1 — How the business is doing (the period chosen above) */}
      <h3 className="dash-title">How the business is doing · {period.label}</h3>
      <section className="stat-grid stat-grid--4">
        <Stat label="Sales" value={money(now.revenue)} sub={<Trend now={now.revenue} before={before.revenue} label={period.vsLabel} />} />
        <Stat label="Cost of goods sold" value={money(now.cogs)} sub={`Gross profit ${money(now.grossProfit)}`} />
        <Stat label="Expenses" value={money(now.expenses)} sub={now.losses + now.cashDiff ? `+ losses & shortages ${money(now.losses + now.cashDiff)}` : 'Rent, salaries, bills…'} />
        <Stat label="Profit" value={money(now.profit)} tone={now.profit < 0 ? 'red' : 'green'} sub={<>Sales − costs {money(costs)} · <Trend now={now.profit} before={before.profit} label={period.vsLabel} /></>} />
      </section>

      {/* 2 — Money now */}
      <h3 className="dash-title">Money now</h3>
      <section className="stat-grid stat-grid--4">
        <Stat label="Money held" value={money(cashTotal)} tone={cashTotal < 0 ? 'red' : undefined} sub={methods.map((m) => `${m} ${money(heldBy(m))}`).join(' · ') || 'Cash + mobile money'} />
        <Stat label="Received today" value={money(moneyIn)} sub={`Paid out ${money(moneyOut)} (expenses ${money(outBy(['expense']))}, suppliers ${money(outBy(['purchase', 'supplier_payment']))})`} />
        <Stat label="Customers owe us" value={money(owedToUs)} sub={`${slsh(owedSlsh)} · ${sumBy(d.receivable, 'parties')} customers`} />
        {stockValue > 0 || weOwe > 0
          ? <Stat label={stockValue > 0 ? 'Stock value (at cost)' : 'We owe suppliers'} value={money(stockValue > 0 ? stockValue : weOwe)} sub={stockValue > 0 ? `We owe suppliers ${money(weOwe)}` : `${sumBy(d.payable, 'parties')} suppliers`} />
          : <Stat label="We owe suppliers" value={money(weOwe)} sub="nothing owed" />}
      </section>

      {view === 'all' && (
        <section className="biz-cards">
          {businesses.map((b) => {
            const Icon = ICONS[b.kind];
            const t: Pnl = d.figures[period.key][b.id];
            const y: Pnl = d.figures[period.vs][b.id];
            return (
              <div className="biz-card" key={b.id}>
                <div className="biz-card__head">
                  <h3 className="row" style={{ flexWrap: 'nowrap' }}><Icon size={18} /> {businessName(b.id)}</h3>
                  <button type="button" className="btn btn-ghost btn-xs" onClick={() => setScope(b.id)}>Details</button>
                </div>
                <div className="kv">
                  <span>Sales ({period.label.toLowerCase()})</span><span>{money(t.revenue)}</span>
                  <span>Costs & expenses</span><span>{money(t.revenue - t.profit)}</span>
                  <span className="kv-total">Profit</span><span className="kv-total" style={{ color: t.profit < 0 ? '#b91c1c' : '#15803d' }}>{money(t.profit)}</span>
                </div>
                <Trend now={t.revenue} before={y.revenue} label={period.vsLabel} />
              </div>
            );
          })}
        </section>
      )}

      {/* 3 — Needs attention · 4 — Compared with before */}
      <section className="work-grid">
        <div className="panel">
          <div className="panel__header">
            <div><p>Needs attention</p><h2>{d.alerts.length ? `${d.alerts.length} to check` : 'All in order'}</h2></div>
            <AlertTriangle size={18} style={{ color: redAlerts ? '#dc2626' : '#0b8f08' }} />
          </div>
          {d.alerts.length === 0 ? <div className="mc-note">Nothing to check: stock, debts and cash are in order.</div> : (
            <ul className="alert-list">
              {d.alerts.slice(0, 12).map((a: any, i: number) => (
                <li key={i} className={`alert--${a.level}`} onClick={() => navigate(alertLink(a))}>
                  <strong>{a.title}{view === 'all' && <> <BizTag id={a.business} /></>}</strong>
                  <span>{a.detail}</span>
                </li>
              ))}
            </ul>
          )}
          {d.alerts.length > 12 && <p className="small muted">…and {d.alerts.length - 12} more.</p>}
        </div>
        <div className="panel">
          <div className="panel__header"><div><p>Compared with before</p><h2>Sales and profit</h2></div></div>
          <div className="table-wrap">
            <table>
              <thead><tr><th>Period</th><th className="num">Sales</th><th className="num">Profit</th></tr></thead>
              <tbody>
                {PERIODS.map((p) => {
                  const a: Pnl = d.figures[p.key][key], b: Pnl = d.figures[p.vs][key];
                  return (
                    <tr key={p.key}>
                      <td><strong>{p.label}</strong><div className="small muted">{p.vsLabel}</div></td>
                      <td className="num">{money(a.revenue)}<div className="small muted">{money(b.revenue)}</div></td>
                      <td className="num"><Money c={a.profit} strong /><div className="small muted">{money(b.profit)}</div></td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
          <button type="button" className="btn btn-ghost btn-sm" style={{ marginTop: 8 }} onClick={() => navigate(path('/reports'))}>Open the reports →</button>
        </div>
      </section>
    </div>
  );
}
