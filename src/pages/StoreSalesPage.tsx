import { useEffect, useMemo, useRef, useState } from 'react';
import {
  AlertCircle, Calendar, Check, CreditCard, DollarSign, Eye, Filter, Minus, Package, Plus, Printer, RotateCcw, Search, ShoppingCart, Trash2, X,
} from 'lucide-react';
import { get, money, num, post, toCents } from '../api';
import { useAuth } from '../contexts/AuthContext';
import { useToast } from '../contexts/ToastContext';
import { Modal } from '../components/Modal';
import { SaleReceipt } from '../components/Receipt';
import { ReasonModal, useLoad, useSubmit } from '../components/ui';
import { ReturnModal } from './SalesPage';
import '../styles/pharma.css';
import { fmtWeight, isWeighted, qtyText, quickQty, weightOf } from '../components/weight';
import { expiryState, expiryText } from '../components/expiry';

const TZ = 'Africa/Mogadishu';
const when = (iso: string) => new Date(iso).toLocaleString('en-US', { timeZone: TZ, month: '2-digit', day: '2-digit', year: 'numeric', hour: '2-digit', minute: '2-digit' });
const ROLE: Record<string, string> = { owner: 'Owner', manager: 'Manager', cashier: 'Cashier', staff: 'Staff' };
const cap = (s: string) => s.charAt(0).toUpperCase() + s.slice(1);

/**
 * Store sales — the same page as the pharmacy's: four figures, filters & search, the sales
 * records (view items, receipt, return, cancel) and a "New Sale" window to sell.
 */
export function StoreSalesPage() {
  const { business, can, activeMethods } = useAuth();
  const [filters, setFilters] = useState({ q: '', method: '', debt: '', from: '', to: '' });
  const [q, setQ] = useState('');   // search, applied a moment after typing stops
  useEffect(() => { const t = setTimeout(() => setQ(filters.q.trim()), 300); return () => clearTimeout(t); }, [filters.q]);
  const [page, setPage] = useState(1);
  useEffect(() => setPage(1), [q, filters.method, filters.debt, filters.from, filters.to]);
  const [saved, setSaved] = useState(0);
  const stats = useLoad(() => get('/sales/stats', { business }), [business, saved]);
  const list = useLoad(() => get('/sales/records', { business, page: String(page), q, method: filters.method, debt: filters.debt, from: filters.from, to: filters.to }),
    [business, page, q, filters.method, filters.debt, filters.from, filters.to, saved]);
  const [last, setLast] = useState<{ id: string; number: number; total: number } | null>(null);   // the sale just made (to print)
  const [expanded, setExpanded] = useState<string | null>(null);
  const [receipt, setReceipt] = useState<any>(null);
  const [returning, setReturning] = useState<any>(null);
  const [cancelling, setCancelling] = useState<any>(null);
  const active = Boolean(filters.q || filters.method || filters.debt || filters.from || filters.to);
  const set = (k: keyof typeof filters, v: string) => setFilters((f) => ({ ...f, [k]: v }));
  const s = stats.data;
  const d = list.data;
  const rows = d?.rows ?? [];
  const refresh = () => setSaved((n) => n + 1);
  const openFull = async (id: string) => get(`/sales/${id}`);

  return (
    <div className="module-page ph ph-sales">
      {/* Selling is always open at the top: no window to open for each customer. */}
      {can('sell') && <SaleForm rate={s?.rate ?? null} last={last} onPrint={async () => last && setReceipt(await openFull(last.id))}
        onSaved={(sale) => { setLast(sale); refresh(); }} />}

      <div className="ph-cards ph-cards--3">
        <Stat tone="blue" icon={<ShoppingCart />} value={s ? num(s.total) : '—'} label="Total Sales" />
        <Stat tone="indigo" icon={<Calendar />} value={s ? num(s.today) : '—'} label="Today's Sales" />
        <Stat tone="green" icon={<DollarSign />} value={s ? money(s.todayRevenue) : '—'} label="Today's Revenue" />
      </div>

      <div className="ph-card">
        <div className="ph-card__head">
          <h6><Filter /> Filters &amp; Search</h6>
          {active && <button type="button" className="ph-btn ph-btn--outline-secondary" onClick={() => setFilters({ q: '', method: '', debt: '', from: '', to: '' })}><X size={14} /> Clear</button>}
        </div>
        <div className="ph-card__body">
          <div className="ph-filters">
            <div>
              <label className="ph-label" htmlFor="ph-q"><Search /> Search</label>
              <input id="ph-q" className="ph-input" placeholder="Sale number, customer name, phone, item…" value={filters.q} onChange={(e) => set('q', e.target.value)} />
            </div>
            <div>
              <label className="ph-label" htmlFor="ph-m"><CreditCard /> Payment Method</label>
              <select id="ph-m" className="ph-select" value={filters.method} onChange={(e) => set('method', e.target.value)}>
                <option value="">All Payment Methods</option>
                {activeMethods.map((m) => <option key={m.id} value={m.id}>{m.name}</option>)}
              </select>
            </div>
            <div>
              <label className="ph-label" htmlFor="ph-d"><AlertCircle /> Debt Status</label>
              <select id="ph-d" className="ph-select" value={filters.debt} onChange={(e) => set('debt', e.target.value)}>
                <option value="">All</option><option value="paid">Paid</option><option value="debt">Debt</option><option value="cancelled">Cancelled</option>
              </select>
            </div>
            <div>
              <label className="ph-label" htmlFor="ph-f"><Calendar /> From Date</label>
              <input id="ph-f" type="date" className="ph-input" value={filters.from} max={filters.to || undefined} onChange={(e) => set('from', e.target.value)} />
            </div>
            <div>
              <label className="ph-label" htmlFor="ph-t"><Calendar /> To Date</label>
              <input id="ph-t" type="date" className="ph-input" value={filters.to} min={filters.from || undefined} onChange={(e) => set('to', e.target.value)} />
            </div>
          </div>
        </div>
      </div>

      <div className="ph-card">
        <div className="ph-card__head">
          <h5><ShoppingCart /> Sales Records</h5>
          <span className="ph-badge ph-badge--primary">{d ? `${num(d.total)}${d.more ? '+' : ''} sales` : '…'}</span>
        </div>
        <div className="ph-card__body">
          {list.error && <div className="ph-alert ph-alert--danger">{String(list.error)}</div>}
          {!d && list.loading && <div className="ph-empty">Loading…</div>}
          {d && !rows.length && (
            <div className="ph-empty"><ShoppingCart /><h5 style={{ margin: '12px 0 4px' }}>No sales found</h5><p style={{ margin: 0 }}>{active ? 'Try different filters.' : 'Sales appear here. Press New Sale to make one.'}</p></div>
          )}
          {rows.length > 0 && (
            <div className="ph-table-wrap">
              <table className="ph-table ph-table--striped">
                <thead><tr><th>Sale #</th><th>Customer</th><th>Items Sold</th><th>Sold By</th><th>Date</th><th>Total</th><th>Payment</th><th>Actions</th></tr></thead>
                <tbody>
                  {rows.map((r: any, i: number) => {
                    const cancelled = r.status === 'voided';
                    const open = expanded === r.id;
                    return (
                      <SaleRows key={r.id} r={r} shade={i % 2 === 0} open={open}>
                        <td><strong>#{r.number}</strong></td>
                        <td>{r.customer_name ?? 'Walk-in Customer'}{r.customer_phone && <><br /><small className="ph-muted">{r.customer_phone}</small></>}</td>
                        <td><div className="ph-items">{r.items.map((it: any) => (
                          <div key={it.id} className="item"><strong>{it.name}</strong><span className="x"> × {isWeighted(it) ? qtyText(it, it.qty) : num(it.qty)}</span>
                            {it.returned_qty > 0 && <small className="t-danger"> ({num(it.returned_qty)} returned)</small>}</div>
                        ))}</div></td>
                        <td><div className="ph-seller"><strong>{r.created_by_name}</strong><br /><small>{ROLE[r.created_by_role] ?? 'Staff'}</small></div></td>
                        <td>{when(r.created_at)}</td>
                        <td><strong>{money(r.total)}</strong>{r.returned_amount > 0 && <div className="small ph-muted">−{money(r.returned_amount)} returned</div>}</td>
                        <td>
                          {cancelled ? <span className="ph-badge ph-badge--secondary">Cancelled</span> : (
                            <div style={{ display: 'grid', gap: 4, justifyItems: 'start' }}>
                              {r.methods.map((m: string) => <span key={m} className="ph-badge ph-badge--method">{cap(m)}</span>)}
                              {r.credit_amount > 0 && <><span className="ph-badge ph-badge--danger">DEBT</span><small className="t-danger">Owes {money(r.credit_amount)}</small></>}
                            </div>
                          )}
                        </td>
                        <td style={{ whiteSpace: 'nowrap' }}>
                          <button type="button" className="ph-icon-btn ph-icon-btn--primary" title="Receipt" aria-label={`Receipt of sale ${r.number}`} onClick={async () => setReceipt(await openFull(r.id))}><Printer /></button>
                          <button type="button" className={`ph-icon-btn ph-icon-btn--info ${open ? 'on' : ''}`} title="View Items" aria-label={`Items of sale ${r.number}`} onClick={() => setExpanded(open ? null : r.id)}><Eye /></button>
                          {can('void') && <button type="button" className="ph-icon-btn ph-icon-btn--warning" title="Return items" aria-label={`Return items of sale ${r.number}`} disabled={cancelled || r.returned_amount >= r.total}
                            onClick={async () => setReturning(await openFull(r.id))}><RotateCcw /></button>}
                          {can('void') && <button type="button" className="ph-icon-btn ph-icon-btn--danger" title="Cancel sale" aria-label={`Cancel sale ${r.number}`} disabled={cancelled || r.returned_amount > 0}
                            onClick={() => setCancelling(r)}><Trash2 /></button>}
                        </td>
                      </SaleRows>
                    );
                  })}
                </tbody>
              </table>
            </div>
          )}
          {d && d.pages > 1 && <Pages page={page} pages={d.pages} more={d.more} onPage={setPage} />}
        </div>
      </div>

      <Modal open={Boolean(receipt)} onClose={() => setReceipt(null)} title={receipt ? `Sale #${receipt.number}` : ''} width="sm"
        footer={<><button type="button" className="btn btn-secondary" onClick={() => setReceipt(null)}>Close</button>
          <button type="button" className="btn btn-primary" onClick={() => window.print()}><Printer size={16} /> Print receipt</button></>}>
        {receipt && <SaleReceipt sale={receipt} />}
      </Modal>
      {returning && <ReturnModal sale={returning} onClose={() => setReturning(null)} onDone={() => { setReturning(null); refresh(); }} />}
      {cancelling && <ReasonModal open onClose={() => setCancelling(null)} title={`Cancel sale #${cancelling.number}?`} action={`/sales/${cancelling.id}/void`} confirmLabel="Cancel sale"
        message={<>The money ({money(cancelling.total)}) is reversed{cancelling.credit_amount ? ' and the customer debt removed' : ''}, and stock goes back. The sale stays in the records marked as cancelled.</>}
        onDone={refresh} />}
    </div>
  );
}

function Stat({ tone, icon, value, label }: { tone: string; icon: JSX.Element; value: string; label: string }) {
  return (
    <div className={`ph-stat ph-stat--${tone}`}>
      <div className="ph-stat__icon">{icon}</div>
      <div style={{ minWidth: 0 }}><span className="ph-stat__value">{value}</span><span className="ph-stat__label">{label}</span></div>
    </div>
  );
}

/** A sale row, and under it (when opened) the list of its items. */
function SaleRows({ r, shade, open, children }: { r: any; shade: boolean; open: boolean; children: React.ReactNode }) {
  return (
    <>
      <tr className={`ph-row ${shade ? 'ph-row--shade' : ''}`}>{children}</tr>
      {open && (
        <tr className="ph-detail"><td colSpan={8}>
          <div className="ph-detail__box">
            <h6>Sale Items:</h6>
            <div className="ph-table-wrap">
              <table className="ph-table ph-table--sm">
                <thead><tr><th>Product</th><th>Quantity</th><th>Unit Price</th><th>Total</th></tr></thead>
                <tbody>
                  {r.items.map((it: any) => (
                    <tr key={it.id}><td>{it.name}</td><td>{isWeighted(it) ? qtyText(it, it.qty) : num(it.qty)}{it.returned_qty > 0 && <small className="t-danger"> ({num(it.returned_qty)} returned)</small>}</td><td>{money(it.unit_price)}</td><td>{money(it.line_total)}</td></tr>
                  ))}
                  {r.discount > 0 && <tr><td colSpan={3} style={{ textAlign: 'right' }}>Discount</td><td>−{money(r.discount)}</td></tr>}
                </tbody>
              </table>
            </div>
            {r.payments_text && <p className="small ph-muted" style={{ margin: '8px 0 0' }}>Paid: {r.payments_text}{r.note ? ` · ${r.note}` : ''}</p>}
          </div>
        </td></tr>
      )}
    </>
  );
}

function Pages({ page, pages, more, onPage }: { page: number; pages: number; more: boolean; onPage: (p: number) => void }) {
  const list: (number | '…')[] = [];
  for (let p = 1; p <= pages; p++) {
    if (p === 1 || p === pages || Math.abs(p - page) <= 2) list.push(p);
    else if (list[list.length - 1] !== '…') list.push('…');
  }
  return (
    <nav aria-label="Sales pages">
      <div className="ph-pages">
        <button type="button" disabled={page === 1} onClick={() => onPage(page - 1)}>‹</button>
        {list.map((p, i) => (p === '…' ? <button key={`e${i}`} type="button" disabled>…</button>
          : <button key={p} type="button" className={p === page ? 'on' : ''} onClick={() => onPage(p)}>{p}</button>))}
        <button type="button" disabled={page === pages} onClick={() => onPage(page + 1)}>›</button>
      </div>
      <div className="ph-pages-note">Page {page} of {pages}{more ? ' — use the dates to see older sales' : ''}</div>
    </nav>
  );
}

// ── New Sale (always open at the top of the page) ──────────────
/** A cart line. qty is always in the product's selling unit; `by` says how it was entered for a product
 *  sold by weight with a pack (1 haaf = 100 nus-rodol); disc is the line discount (% or $). */
interface Line { product: any; qty: number; by?: 'pack' | 'unit'; disc: Disc }
interface Disc { kind: 'pct' | 'amt'; value: string }
const NO_DISC: Disc = { kind: 'pct', value: '' };

/**
 * "rice 2" → 2 (for rice sold by weight: 2 haaf); "rice 2x" → 2 nus-rodol; "rice 4x4" → 16 nus-rodol; "rice" → 1.
 * `retail` is true when the cashier asked for small units (the × form).
 */
export const parseQuick = (text: string) => {
  const m = text.trim().match(/^(.*?)(?:\s+(\d+(?:\.\d+)?)\s*(?:([x×*])\s*(\d+(?:\.\d+)?)?)?)?$/i);
  const term = (m?.[1] ?? '').trim();
  const a = m?.[2] ? Number(m[2]) : 1;
  const qty = m?.[4] ? a * Number(m[4]) : a;
  return { term, qty: qty > 0 ? Math.round(qty * 1000) / 1000 : 1, retail: Boolean(m?.[3]) };
};
/** Has a pack to sell whole (1 haaf = 100 nus-rodol) — "1" then means one full pack. */
const hasPack = (p: any) => isWeighted(p) && Number(p.pack_units) > 0 && !p.wholesale;
/** Line amounts: before the discount, the discount (rounded like the server), after it. */
const gross = (l: Line) => Math.round(l.qty * l.product.sale_price);
const discOf = (d: Disc, base: number) => (d.kind === 'pct' ? Math.round((base * (Number(d.value) || 0)) / 100) : toCents(d.value || '0'));
const net = (l: Line) => gross(l) - discOf(l.disc, gross(l));
const discBody = (d: Disc) => (!(Number(d.value) > 0) ? {} : d.kind === 'pct' ? { discountPct: Number(d.value) } : { discount: toCents(d.value) });

function SaleForm({ onSaved, onPrint, rate, last }: {
  onSaved: (sale: { id: string; number: number; total: number }) => void; onPrint: () => void; rate: number | null; last: { id: string; number: number; total: number } | null;
}) {
  // Three plain steps, the same for everyone: 1 find the product, 2 check the items, 3 how they paid.
  // Big buttons, nothing to remember (no keyboard shortcuts), every choice visible.
  const { business, today, activeMethods } = useAuth();
  const { addToast } = useToast();
  const products = useLoad(() => get('/products', { business }), [business]);
  const customers = useLoad(() => get('/customers', { business }), [business]);
  const [find, setFind] = useState('');
  const [hi, setHi] = useState(0);
  const [cart, setCart] = useState<Line[]>([]);
  const [pay, setPay] = useState<string>(activeMethods[0]?.id ?? 'cash');   // a payment method, or 'debt'
  const [customer, setCustomer] = useState<any>(null);
  const [custText, setCustText] = useState('');
  const [custOpen, setCustOpen] = useState(false);
  const [askCustomer, setAskCustomer] = useState(false);
  const [saleDisc, setSaleDisc] = useState<Disc>(NO_DISC);
  const [saleDiscOpen, setSaleDiscOpen] = useState(false);
  const [discOpen, setDiscOpen] = useState<Record<string, boolean>>({});
  const findRef = useRef<HTMLInputElement>(null);
  const { run, busy } = useSubmit();
  const { run: runCust, busy: addingCust } = useSubmit();
  const debt = pay === 'debt';

  const sellable = (products.data ?? []).filter((p: any) => p.active && p.kind === 'item');
  // "rice 2" still works quietly, but nobody has to know it: + and − do the same.
  const { term, qty, retail } = parseQuick(find);
  const needle = term.toLowerCase();
  const matches = useMemo(() => {
    if (!needle) return [];
    const exact = sellable.filter((p: any) => (p.sku ?? '').toLowerCase() === needle);
    if (exact.length) return exact;
    const starts = sellable.filter((p: any) => p.name.toLowerCase().startsWith(needle));
    const has = sellable.filter((p: any) => !p.name.toLowerCase().startsWith(needle) && `${p.name} ${p.category ?? ''}`.toLowerCase().includes(needle));
    return [...starts, ...has].slice(0, 6);
  }, [needle, sellable]);
  useEffect(() => setHi(0), [needle]);
  const custMatches = custText.trim() && custOpen
    ? (customers.data ?? []).filter((c: any) => c.active !== 0 && `${c.name} ${c.phone ?? ''}`.toLowerCase().includes(custText.trim().toLowerCase())).slice(0, 6) : [];

  // Subtotal = the lines after their own discounts; the sale discount comes off that.
  const subtotal = cart.reduce((t, l) => t + net(l), 0);
  const saleDiscount = discOf(saleDisc, subtotal);
  const total = subtotal - saleDiscount;
  const slsh = rate ? Math.round((total / 100) * rate) : null;
  const anyDiscount = saleDiscount > 0 || cart.some((l) => discOf(l.disc, gross(l)) > 0);
  const badDisc = cart.some((l) => discOf(l.disc, gross(l)) > gross(l) || (l.disc.kind === 'pct' && Number(l.disc.value) > 100)) || saleDiscount > subtotal || (saleDisc.kind === 'pct' && Number(saleDisc.value) > 100);
  const notWhole = cart.find((l) => l.product.wholesale && !Number.isInteger(l.qty));
  const short = cart.find((l) => l.product.track_stock && l.qty > l.product.stock_qty);
  const badQty = cart.some((l) => !(l.qty > 0)) || Boolean(notWhole) || badDisc;
  const needCustomer = debt && !customer;
  const problem = !cart.length ? 'Add a product first'
    : badQty ? 'Check the items marked in red'
    : short ? `Only ${num(short.product.stock_qty)} ${short.product.unit} of ${short.product.name} in stock`
    : needCustomer ? 'Choose who owes this sale' : '';

  /** What tapping a product adds: rice sold by weight → one whole haaf; anything else → 1. */
  const entry = (p: any) => {
    if (hasPack(p) && !retail) return { units: Math.round(qty * p.pack_units * 1000) / 1000, by: 'pack' as const };
    return { units: qty, by: isWeighted(p) ? ('unit' as const) : undefined };
  };
  const add = (p: any) => {
    if (p.wholesale && !Number.isInteger(qty)) { addToast('error', `${p.name} is sold wholesale: whole ${p.unit} only (1, 2, 3 …).`, 4000); return; }
    const { units, by } = entry(p);
    setCart((c) => {
      const i = c.findIndex((l) => l.product.id === p.id);
      if (i === -1) return [...c, { product: p, qty: units, by, disc: NO_DISC }];
      return c.map((l, j) => (j === i ? { ...l, qty: Math.round((l.qty + units) * 1000) / 1000 } : l));
    });
    setFind(''); findRef.current?.focus();
  };
  const setLine = (idx: number, patchLine: Partial<Line>) => setCart((c) => c.map((x, j) => (j === idx ? { ...x, ...patchLine } : x)));
  const remove = (idx: number) => setCart((c) => c.filter((_, j) => j !== idx));
  /** + / −: one whole haaf, one unit, one piece. Going below one removes nothing: use ✕ for that. */
  const step = (idx: number, dir: 1 | -1) => {
    const l = cart[idx];
    const size = hasPack(l.product) && l.by === 'pack' ? l.product.pack_units : 1;
    const next = Math.round((l.qty + dir * size) * 1000) / 1000;
    if (next > 0) setLine(idx, { qty: next });
  };
  const clear = () => {
    setCart([]); setCustomer(null); setCustText(''); setAskCustomer(false); setFind(''); setPay(activeMethods[0]?.id ?? 'cash');
    setSaleDisc(NO_DISC); setSaleDiscOpen(false); setDiscOpen({});
    findRef.current?.focus();
  };
  const complete = async () => {
    if (problem || busy) return;
    const r = await run((key) => post('/sales', {
      business, date: today, customer: customer?.id,
      items: cart.map((l) => ({ product: l.product.id, qty: l.qty, ...discBody(l.disc) })),
      ...discBody(saleDisc),
      payments: debt ? [] : [{ method: pay, amount: total }],
    }, key), 'Sale completed');
    if (r) {
      const saleTotal = total;
      clear(); products.reload(); customers.reload();
      const full = await get(`/sales/${r.id}`).catch(() => null);
      onSaved({ id: r.id, number: full?.number ?? 0, total: full?.total ?? saleTotal });
    }
  };
  const addCustomer = async () => {
    const name = custText.trim();
    const r = await runCust((key) => post('/customers', { business, name }, key), `${name} added`);
    if (r) { setCustomer({ id: r.id, name }); setCustOpen(false); customers.reload(); }
  };
  useEffect(() => { findRef.current?.focus(); }, []);

  const unitLabel = (l: Line) => (l.product.wholesale ? l.product.unit : hasPack(l.product) && l.by === 'pack' ? l.product.pack_name : l.product.unit);
  const shown = (l: Line) => (hasPack(l.product) && l.by === 'pack' ? Math.round((l.qty / l.product.pack_units) * 1000) / 1000 : l.qty);

  return (
    <div className="ph-card sf">
      <div className="ph-card__head">
        <h5><ShoppingCart /> New Sale</h5>
        {cart.length > 0 && <button type="button" className="ph-btn ph-btn--outline-secondary" onClick={clear}><X size={14} /> Start again</button>}
      </div>
      {last && (
        <div className="sf-done">
          <span><Check size={18} /> Sale #{last.number} saved · <strong>{money(last.total)}</strong></span>
          <button type="button" className="sf-print" onClick={onPrint}><Printer size={16} /> Print receipt</button>
        </div>
      )}
      <div className="sf-body">
        {/* 1 — Find the product */}
        <div className="sf-step"><span className="sf-num">1</span> Find the product</div>
        <div className="sf-find">
          <Search size={20} />
          <input ref={findRef} placeholder="Type the product name…" autoComplete="off" value={find} aria-label="Product"
            onChange={(e) => setFind(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === 'ArrowDown') { e.preventDefault(); setHi((h) => Math.min(h + 1, matches.length - 1)); }
              if (e.key === 'ArrowUp') { e.preventDefault(); setHi((h) => Math.max(h - 1, 0)); }
              if (e.key === 'Enter' && matches[hi]) { e.preventDefault(); add(matches[hi]); }
            }} />
          {find && <button type="button" className="sf-find__clear" onClick={() => { setFind(''); findRef.current?.focus(); }} aria-label="Clear the search"><X size={18} /></button>}
        </div>
        {matches.length > 0 && (
          <div className="sf-results">
            {matches.map((p: any, i: number) => {
              const e = entry(p);
              const out = p.track_stock && p.stock_qty <= 0;
              return (
                <button key={p.id} type="button" className={`sf-result ${i === hi ? 'on' : ''}`} onMouseEnter={() => setHi(i)} onClick={() => add(p)}>
                  <span className="sf-result__name">{p.name}{p.wholesale ? <span className="sf-tag sf-tag--ws">Wholesale</span> : null}</span>
                  <span className="sf-result__meta">
                    {e.by === 'pack' ? `${money(Math.round(p.pack_units * p.sale_price))} a ${p.pack_name} · ${money(p.sale_price)} a ${p.unit}` : `${money(p.sale_price)} a ${p.unit}`}
                    {p.track_stock ? <span className={out ? 't-danger' : ''}> · {out ? 'out of stock' : `${isWeighted(p) ? stockShort(p) : num(p.stock_qty)} in stock`}</span> : null}
                    {['expired', 'soon'].includes(expiryState(p.expiry_date, today) ?? '') && <span className="t-danger"> · {expiryText(p.expiry_date, today)}</span>}
                  </span>
                  <span className="sf-result__add"><Plus size={16} /> Add</span>
                </button>
              );
            })}
          </div>
        )}
        {needle && !matches.length && !products.loading && <div className="sf-empty">No product called “{term}”. Check the spelling.</div>}

        {/* 2 — Check the items */}
        {cart.length > 0 && (
          <>
            <div className="sf-step"><span className="sf-num">2</span> Check the items</div>
            <div className="sf-lines">
              {cart.map((l, idx) => {
                const d = discOf(l.disc, gross(l));
                const lineBad = !(l.qty > 0) || (Boolean(l.product.wholesale) && !Number.isInteger(l.qty)) || d > gross(l);
                const lineShort = Boolean(l.product.track_stock) && l.qty > l.product.stock_qty;
                const exp = expiryState(l.product.expiry_date, today);
                return (
                  <div key={l.product.id} className={`sf-line ${lineBad || lineShort ? 'sf-line--bad' : ''}`}>
                    <div className="sf-line__top">
                      <div style={{ minWidth: 0 }}>
                        <strong className="sf-line__name">{l.product.name}</strong>
                        <span className={`sf-tag ${l.product.wholesale ? 'sf-tag--ws' : ''}`}>{l.product.wholesale ? 'Wholesale' : 'Retail'}</span>
                        <div className="sf-line__price">{money(l.product.sale_price)} a {l.product.unit}{isWeighted(l.product) ? ` (${fmtWeight(l.product.unit_grams)})` : ''}</div>
                      </div>
                      <button type="button" className="sf-x" onClick={() => remove(idx)} aria-label={`Remove ${l.product.name}`}><X size={20} /></button>
                    </div>
                    {hasPack(l.product) && (
                      // Rice: a whole haaf, or small amounts.
                      <div className="sf-seg" role="radiogroup" aria-label={`${l.product.name}: sell by`}>
                        <button type="button" role="radio" aria-checked={l.by === 'pack'} className={l.by === 'pack' ? 'on' : ''}
                          onClick={() => setLine(idx, { by: 'pack', qty: l.product.pack_units })}>Whole {l.product.pack_name}<small>{fmtWeight(l.product.pack_units * l.product.unit_grams)}</small></button>
                        <button type="button" role="radio" aria-checked={l.by !== 'pack'} className={l.by !== 'pack' ? 'on' : ''}
                          onClick={() => setLine(idx, { by: 'unit', qty: 1 })}>By {l.product.unit}<small>{fmtWeight(l.product.unit_grams)}</small></button>
                      </div>
                    )}
                    <div className="sf-line__row">
                      <div className="sf-stepper">
                        <button type="button" onClick={() => step(idx, -1)} aria-label={`One less ${unitLabel(l)}`}><Minus size={20} /></button>
                        <input inputMode={l.product.wholesale || (hasPack(l.product) && l.by === 'pack') ? 'numeric' : 'decimal'} value={shown(l) || ''} aria-label={`${l.product.name}: how many ${unitLabel(l)}`}
                          onChange={(e) => {
                            const whole = l.product.wholesale || (hasPack(l.product) && l.by === 'pack');
                            const v = Number(e.target.value.replace(whole ? /[^0-9]/g : /[^0-9.]/g, '')) || 0;
                            setLine(idx, { qty: hasPack(l.product) && l.by === 'pack' ? v * l.product.pack_units : v });
                          }} />
                        <button type="button" onClick={() => step(idx, 1)} aria-label={`One more ${unitLabel(l)}`}><Plus size={20} /></button>
                      </div>
                      <span className="sf-line__unit">{unitLabel(l)}{isWeighted(l.product) && l.qty > 0 ? ` · ${weightOf(l.product, l.qty)}` : ''}</span>
                      <span className="sf-line__total">{d > 0 && <s>{money(gross(l))}</s>}<strong>{money(net(l))}</strong></span>
                    </div>
                    {isWeighted(l.product) && l.by !== 'pack' && !l.product.wholesale && (
                      <div className="sf-chips">
                        {quickQty(l.product).map((q) => (
                          <button key={q} type="button" className={l.qty === q ? 'on' : ''} onClick={() => setLine(idx, { qty: q })}>{num(q)} {l.product.unit}<small>{weightOf(l.product, q)}</small></button>
                        ))}
                      </div>
                    )}
                    {discOpen[l.product.id] || Number(l.disc.value) > 0 ? (
                      <div className="sf-disc"><span>Discount</span><DiscInput value={l.disc} onChange={(v) => setLine(idx, { disc: v })} label={`Discount on ${l.product.name}`} />
                        {d > 0 && <span className={d > gross(l) ? 't-danger' : 'ph-muted'}>−{money(d)}</span>}</div>
                    ) : (
                      <button type="button" className="sf-link" onClick={() => setDiscOpen((o) => ({ ...o, [l.product.id]: true }))}>+ Discount</button>
                    )}
                    {Boolean(l.product.wholesale) && !Number.isInteger(l.qty) && <div className="sf-warn">Wholesale: whole {l.product.unit} only (1, 2, 3 …).</div>}
                    {lineShort && <div className="sf-warn">Only {isWeighted(l.product) ? stockShort(l.product) : num(l.product.stock_qty)} in stock.</div>}
                    {exp === 'expired' && <div className="sf-warn">{expiryText(l.product.expiry_date, today)} — check the date before selling.</div>}
                  </div>
                );
              })}
            </div>
            <div className="sf-total">
              {anyDiscount && <div className="sf-total__row"><span>Before discount on the sale</span><span>{money(subtotal)}</span></div>}
              {saleDiscOpen || Number(saleDisc.value) > 0 ? (
                <div className="sf-total__row"><span>Discount on the whole sale</span>
                  <span className="sf-disc"><DiscInput value={saleDisc} onChange={setSaleDisc} label="Discount on the sale" />{saleDiscount > 0 && <span className={saleDiscount > subtotal ? 't-danger' : 'ph-muted'}>−{money(saleDiscount)}</span>}</span></div>
              ) : (
                <button type="button" className="sf-link" onClick={() => setSaleDiscOpen(true)}>+ Discount on the whole sale</button>
              )}
              <div className="sf-total__big"><span>Total</span><strong>{money(total)}</strong></div>
              {slsh !== null && <div className="sf-total__slsh">= {slsh.toLocaleString('en-US')} SLSH <small>(at {rate!.toLocaleString('en-US')})</small></div>}
            </div>
          </>
        )}

        {/* 3 — How did the customer pay? */}
        {cart.length > 0 && (
          <>
            <div className="sf-step"><span className="sf-num">3</span> How did the customer pay?</div>
            <div className="sf-pay" role="radiogroup" aria-label="How the customer paid">
              {activeMethods.map((m) => (
                <button key={m.id} type="button" role="radio" aria-checked={pay === m.id} className={pay === m.id ? 'on' : ''} onClick={() => setPay(m.id)}>{m.name}</button>
              ))}
              <button type="button" role="radio" aria-checked={debt} className={`sf-pay__debt ${debt ? 'on' : ''}`} onClick={() => setPay('debt')}><AlertCircle size={16} /> Not paid (debt)</button>
            </div>
            {debt || askCustomer || customer ? (
              <div className="sf-cust">
                <label htmlFor="sf-cust">{debt ? 'Who owes it? (needed)' : 'Customer'}</label>
                {customer ? (
                  <div className="sf-cust__chosen"><strong>{customer.name}</strong>{customer.balance > 0 && <span className="ph-muted"> · owes {money(customer.balance)}</span>}
                    <button type="button" className="sf-link" onClick={() => { setCustomer(null); setCustText(''); }}>Change</button></div>
                ) : (
                  <div style={{ position: 'relative' }}>
                    <input id="sf-cust" className="ph-input" placeholder="Type the customer's name or phone" value={custText} autoComplete="off" autoFocus={debt}
                      onChange={(e) => { setCustText(e.target.value); setCustOpen(true); }} onFocus={() => setCustOpen(true)} onBlur={() => setTimeout(() => setCustOpen(false), 150)} />
                    {custOpen && custText.trim() && (
                      <div className="ph-suggest">
                        {custMatches.map((c: any) => (
                          <button key={c.id} type="button" onMouseDown={(e) => e.preventDefault()} onClick={() => { setCustomer(c); setCustOpen(false); }}>
                            {c.name} {c.phone && <small className="ph-muted">- {c.phone}</small>}{c.balance > 0 && <small className="t-danger"> · owes {money(c.balance)}</small>}
                          </button>
                        ))}
                        <button type="button" disabled={addingCust} onMouseDown={(e) => e.preventDefault()} onClick={addCustomer}><Plus size={14} /> New customer: “{custText.trim()}”</button>
                      </div>
                    )}
                  </div>
                )}
              </div>
            ) : (
              <button type="button" className="sf-link" onClick={() => setAskCustomer(true)}>+ Customer name (optional)</button>
            )}
            <button type="button" className="sf-complete" disabled={busy || Boolean(problem)} onClick={complete}>
              <Check size={22} /> {busy ? 'Saving…' : problem || (debt ? `Save sale on debt — ${money(total)}` : `Complete sale — ${money(total)}`)}
            </button>
          </>
        )}
      </div>
    </div>
  );
}

/** "300 nus-rodol (3 haaf)". */
const stockShort = (p: any) => `${num(p.stock_qty)} ${p.unit}${hasPack(p) ? ` (${num(p.stock_qty / p.pack_units, 2)} ${p.pack_name})` : ''}`;

/** A discount box: a number and % or $ (tap to switch). */
function DiscInput({ value, onChange, label }: { value: Disc; onChange: (d: Disc) => void; label: string }) {
  return (
    <span className="ph-disc">
      <input className="ph-qty" inputMode="decimal" value={value.value} placeholder="0" aria-label={label}
        onChange={(e) => onChange({ ...value, value: e.target.value.replace(/[^0-9.]/g, '') })} />
      <button type="button" className="ph-disc__kind" aria-label={`${label}: ${value.kind === 'pct' ? 'percent' : 'dollars'} (tap to switch)`}
        onClick={() => onChange({ ...value, kind: value.kind === 'pct' ? 'amt' : 'pct' })}>{value.kind === 'pct' ? '%' : '$'}</button>
    </span>
  );
}
