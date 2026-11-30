import { useEffect, useMemo, useRef, useState } from 'react';
import {
  AlertCircle, Calendar, Check, CreditCard, DollarSign, Eye, Filter, Package, Plus, PlusCircle, Printer, RotateCcw, Search, ShoppingCart, Trash2, X,
} from 'lucide-react';
import { get, money, num, patch, post, toCents } from '../api';
import { useAuth } from '../contexts/AuthContext';
import { useToast } from '../contexts/ToastContext';
import { Modal } from '../components/Modal';
import { SaleReceipt } from '../components/Receipt';
import { ReasonModal, useLoad, useSubmit } from '../components/ui';
import { ReturnModal } from './SalesPage';
import { ProductModal } from './StockPage';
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
/** A cart line. qty is always in the product's selling unit (what leaves stock). tier = which price:
 *  retail (per unit, 1× 2× 3× or kg), half (half sack) or whole (sack); count = how many halves / sacks. */
type Tier = 'retail' | 'half' | 'whole';
interface Line { product: any; qty: number; tier: Tier; count?: number; disc: Disc; kg?: string }
interface Disc { kind: 'pct' | 'amt'; value: string }
const NO_DISC: Disc = { kind: 'amt', value: '' };   // discounts are dollar amounts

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
/** The half-sack / whole-sack price, or null when the product is not sold that way (same rule as the server). */
const tierPrice = (p: any, t: 'half' | 'whole'): number | null => {
  if (!(Number(p.pack_units) > 0) || p.wholesale) return null;
  if (t === 'half') return p.multi_price && p.half_price > 0 ? p.half_price : null;
  if (p.pack_price > 0) return p.pack_price;
  return p.multi_price ? null : Math.round(p.pack_units * p.sale_price);
};
const hasRetail = (p: any) => !(p.multi_price && !(p.sale_price > 0));
const tierUnits = (p: any, t: 'half' | 'whole', n: number) => Math.round(n * p.pack_units * (t === 'half' ? 0.5 : 1) * 1000) / 1000;
const tierName = (p: any, t: Tier) => (t === 'half' ? `half ${p.pack_name ?? 'pack'}` : t === 'whole' ? (p.pack_name ?? 'pack') : p.unit);
/** Line amounts: before the discount, the discount (rounded like the server), after it. */
const gross = (l: Line) => (l.tier === 'retail' ? Math.round(l.qty * l.product.sale_price) : (l.count ?? 0) * (tierPrice(l.product, l.tier) ?? 0));
const discOf = (d: Disc, base: number) => (d.kind === 'pct' ? Math.round((base * (Number(d.value) || 0)) / 100) : toCents(d.value || '0'));
const net = (l: Line) => gross(l) - discOf(l.disc, gross(l));
const discBody = (d: Disc) => (!(Number(d.value) > 0) ? {} : d.kind === 'pct' ? { discountPct: Number(d.value) } : { discount: toCents(d.value) });

function SaleForm({ onSaved, onPrint, rate, last }: {
  onSaved: (sale: { id: string; number: number; total: number }) => void; onPrint: () => void; rate: number | null; last: { id: string; number: number; total: number } | null;
}) {
  const { business, today, activeMethods } = useAuth();
  const { addToast } = useToast();
  const products = useLoad(() => get('/products', { business }), [business]);
  const customers = useLoad(() => get('/customers', { business }), [business]);
  const [custText, setCustText] = useState('');
  const [customer, setCustomer] = useState<any>(null);
  const [custOpen, setCustOpen] = useState(false);
  const [quick, setQuick] = useState('');
  const [hi, setHi] = useState(0);
  const [cart, setCart] = useState<Line[]>([]);
  const [method, setMethod] = useState(activeMethods[0]?.id ?? 'cash');
  const [debt, setDebt] = useState(false);
  const quickRef = useRef<HTMLInputElement>(null);
  const [setup, setSetup] = useState<any>(null);   // a product opened from the sale to change its weight settings
  const [converted, setConverted] = useState<Record<string, { kg: number; units: number; price: number; packPrice: number; unit: string }>>({});
  const [converting, setConverting] = useState('');
  const { can } = useAuth();
  const { run, busy } = useSubmit();
  const { run: runCust, busy: addingCust } = useSubmit();

  const sellable = (products.data ?? []).filter((p: any) => p.active && p.kind === 'item');
  const { term, qty, retail } = parseQuick(quick);
  const [saleDisc, setSaleDisc] = useState<Disc>(NO_DISC);
  // The unfinished sale is kept (on this device) while you go to another page, and comes back.
  const draftKey = `meecaad-sale-draft-${business}`;
  const [restored, setRestored] = useState(false);
  useEffect(() => {
    try {
      const d = JSON.parse(localStorage.getItem(draftKey) ?? 'null');
      if (d && Array.isArray(d.cart) && d.cart.length) {
        setCart(d.cart.map((l: any) => ({ ...l, kg: undefined, disc: { kind: 'amt', value: l.disc?.kind === 'amt' ? l.disc.value : '' } })));
        if (d.customer) setCustomer(d.customer);
        if (d.method) setMethod(d.method);
        setDebt(Boolean(d.debt));
        if (d.saleDisc?.kind === 'amt') setSaleDisc(d.saleDisc);
      }
    } catch { /* no saved draft */ }
    setRestored(true);
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [draftKey]);
  useEffect(() => {
    if (!restored) return;
    try {
      if (cart.length) localStorage.setItem(draftKey, JSON.stringify({ cart, customer, method, debt, saleDisc }));
      else localStorage.removeItem(draftKey);
    } catch { /* storage not available */ }
  }, [restored, draftKey, cart, customer, method, debt, saleDisc]);
  // Fresh prices and stock for a restored sale.
  useEffect(() => {
    if (!products.data) return;
    setCart((c) => (c.some((l) => !products.data.find((p: any) => p.id === l.product.id)) || c.some((l) => products.data.find((p: any) => p.id === l.product.id) !== l.product)
      ? c.filter((l) => products.data.find((p: any) => p.id === l.product.id && p.active)).map((l) => ({ ...l, product: products.data.find((p: any) => p.id === l.product.id) }))
      : c));
  }, [products.data]);
  const needle = term.toLowerCase();
  const matches = useMemo(() => {
    if (!needle) return [];
    const exact = sellable.filter((p: any) => (p.sku ?? '').toLowerCase() === needle);
    if (exact.length) return exact;
    const starts = sellable.filter((p: any) => p.name.toLowerCase().startsWith(needle));
    const has = sellable.filter((p: any) => !p.name.toLowerCase().startsWith(needle) && `${p.name} ${p.category ?? ''}`.toLowerCase().includes(needle));
    return [...starts, ...has].slice(0, 8);
  }, [needle, sellable]);
  useEffect(() => setHi(0), [needle]);
  const custMatches = custText.trim() && custOpen
    ? (customers.data ?? []).filter((c: any) => c.active !== 0 && `${c.name} ${c.phone ?? ''}`.toLowerCase().includes(custText.trim().toLowerCase())).slice(0, 8) : [];

  // Subtotal = the lines after their own discounts; the sale discount comes off that.
  const subtotal = cart.reduce((s, l) => s + net(l), 0);
  const saleDiscount = discOf(saleDisc, subtotal);
  const total = subtotal - saleDiscount;
  const badDisc = cart.some((l) => discOf(l.disc, gross(l)) > gross(l) || (l.disc.kind === 'pct' && Number(l.disc.value) > 100)) || saleDiscount > subtotal || (saleDisc.kind === 'pct' && Number(saleDisc.value) > 100);
  const notWhole = cart.find((l) => l.product.wholesale && !Number.isInteger(l.qty));
  const slsh = rate ? Math.round((total / 100) * rate) : null;
  const short = cart.find((l) => l.product.track_stock && l.qty > l.product.stock_qty);
  const badQty = cart.some((l) => !(l.qty > 0)) || Boolean(notWhole) || badDisc;
  const needCustomer = debt && !customer;

  /** What adding a product gives: a whole sack when it has a wholesale price ("rice 2" = 2 sacks), else retail ("rice 2x" = 2 nus-rodol). */
  const entry = (p: any): { tier: Tier; units: number; count?: number } => {
    const n = Math.max(1, Math.round(qty));
    if (!retail && tierPrice(p, 'whole') !== null && isWeighted(p)) return { tier: 'whole', units: tierUnits(p, 'whole', n), count: n };
    if (hasRetail(p)) return { tier: 'retail', units: qty };
    if (tierPrice(p, 'half') !== null) return { tier: 'half', units: tierUnits(p, 'half', n), count: n };
    return { tier: 'whole', units: tierUnits(p, 'whole', n), count: n };
  };
  const entryPrice = (p: any) => { const e = entry(p); return e.tier === 'retail' ? Math.round(e.units * p.sale_price) : (e.count ?? 1) * (tierPrice(p, e.tier) ?? 0); };
  const add = (p: any) => {
    if (p.wholesale && !Number.isInteger(qty)) { addToast('error', `${p.name} is sold wholesale: whole ${p.unit} only (1, 2, 3 …).`, 4000); return; }
    const e = entry(p);
    setCart((c) => {
      const i = c.findIndex((l) => l.product.id === p.id && l.tier === e.tier);
      if (i === -1) return [...c, { product: p, qty: e.units, tier: e.tier, count: e.count, disc: NO_DISC }];
      return c.map((l, j) => (j === i ? { ...l, qty: Math.round((l.qty + e.units) * 1000) / 1000, count: e.count ? (l.count ?? 0) + e.count : undefined } : l));
    });
    setQuick(''); quickRef.current?.focus();
  };
  /** Switch a line to another price (retail / half / whole) with an amount. */
  const setTier = (idx: number, t: Tier, n = 1) => setCart((c) => c.map((x, j) => (j !== idx ? x
    : t === 'retail' ? { ...x, tier: t, qty: n, count: undefined, kg: undefined } : { ...x, tier: t, count: n, qty: tierUnits(x.product, t, n), kg: undefined })));
  const setLine = (idx: number, patch: Partial<Line>) => setCart((c) => c.map((x, j) => (j === idx ? { ...x, ...patch } : x)));
  const complete = async () => {
    if (!cart.length || busy || badQty || short || needCustomer) {
      if (needCustomer) addToast('error', 'Choose the customer who owes this sale (Customer, at the top).', 4000);
      return;
    }
    const r = await run((key) => post('/sales', {
      business, date: today, customer: customer?.id,
      items: cart.map((l) => (l.tier === 'retail' ? { product: l.product.id, qty: l.qty, ...discBody(l.disc) } : { product: l.product.id, tier: l.tier, count: l.count, ...discBody(l.disc) })),
      ...discBody(saleDisc),
      payments: debt ? [] : [{ method, amount: total }],
    }, key), 'Sale completed');
    if (r) {
      // Ready for the next customer at once: the form empties, the cursor goes back to the product box.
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

  // Keyboard: Ctrl+Enter or F9 completes; Ctrl+Delete removes the last item.
  /** Fresh product data into the list and the open sale (after its settings changed). */
  const refreshProducts = async (qtyFor?: Record<string, number>) => {
    const fresh = await get('/products', { business });
    products.setData(fresh);
    setCart((c) => c.map((l) => ({ ...l, product: fresh.find((p: any) => p.id === l.product.id) ?? l.product, qty: qtyFor?.[l.product.id] ?? l.qty })));
  };
  /**
   * One tap: sell this product by weight — 1 nus-rodol = 250 g, the bag from the name ("Rice 50kg") or 25 kg,
   * stock turned from bags into nus-rodol and the price per nus-rodol from the bag price. Undo or Change after.
   */
  const sellByWeight = async (p: any) => {
    const kg = Number(String(p.name).match(/(\d+(?:[.,]\d+)?)\s*(?:kg|kilo)/i)?.[1]?.replace(',', '.')) || 25;
    const units = (kg * 1000) / 250;
    const price = Math.max(1, Math.round(p.sale_price / units));
    setConverting(p.id);
    try {
      await patch(`/products/${p.id}`, {
        weight: { unit: 'nus-rodol', grams: 250, packName: 'bag', packKg: kg, quick: [1, 2, 3, 4] },
        ...(p.track_stock && p.stock_qty !== 0 ? { stockIs: 'packs' } : {}), salePrice: price, priceReason: 'Now sold by weight (price per nus-rodol)',
      });
      setConverted((c) => ({ ...c, [p.id]: { kg, units, price, packPrice: p.sale_price, unit: p.unit } }));
      await refreshProducts({ [p.id]: 1 });
    } catch (e: any) { addToast('error', e.message, 5000); }
    setConverting(''); quickRef.current?.focus();
  };
  const undoWeight = async (p: any) => {
    const c = converted[p.id];
    setConverting(p.id);
    try {
      await patch(`/products/${p.id}`, { weight: null, stockBack: 'packs', unit: c?.unit, salePrice: c?.packPrice ?? Math.round(p.sale_price * (p.pack_units || 1)), priceReason: 'Back to selling by the bag' });
      setConverted((x) => { const n = { ...x }; delete n[p.id]; return n; });
      await refreshProducts({ [p.id]: 1 });
    } catch (e: any) { addToast('error', e.message, 5000); }
    setConverting('');
  };
  const clear = () => {
    setCart([]); setCustomer(null); setCustText(''); setDebt(false); setQuick(''); setMethod(activeMethods[0]?.id ?? 'cash'); setSaleDisc(NO_DISC);
    quickRef.current?.focus();
  };
  const completeRef = useRef(complete); completeRef.current = complete;
  const cartRef = useRef(cart); cartRef.current = cart;
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if ((e.ctrlKey && e.key === 'Enter') || e.key === 'F9') { e.preventDefault(); completeRef.current(); }
      if (e.ctrlKey && e.key === 'Delete') { e.preventDefault(); setCart((c) => c.slice(0, -1)); }

    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, []);
  useEffect(() => { quickRef.current?.focus(); }, []);

  return (
    <div className="ph-card ph-sale-form">
        <div className="ph-card__head">
          <h5><ShoppingCart /> New Sale</h5>
          <div style={{ display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
            {last && <span className="ph-last">✓ Sale #{last.number} · {money(last.total)} <button type="button" className="ph-btn ph-btn--outline-secondary" onClick={onPrint}><Printer size={14} /> Receipt</button></span>}
            {cart.length > 0 && <button type="button" className="ph-btn ph-btn--outline-secondary" onClick={clear}><X size={14} /> Clear</button>}
          </div>
        </div>
        <div className="ph-modal__body">
          <div>
            <label className="ph-label" htmlFor="ph-cust" style={{ color: '#212529' }}>Customer <small>(Optional - defaults to Walk-in)</small></label>
            <div style={{ position: 'relative' }}>
              <input id="ph-cust" className="ph-input" placeholder="Search customer..." value={customer ? customer.name : custText} autoComplete="off"
                onChange={(e) => { setCustomer(null); setCustText(e.target.value); setCustOpen(true); }} onFocus={() => setCustOpen(true)} onBlur={() => setTimeout(() => setCustOpen(false), 150)} />
              {custOpen && !customer && custText.trim() && (
                <div className="ph-suggest">
                  {custMatches.map((c: any) => (
                    <button key={c.id} type="button" onMouseDown={(e) => e.preventDefault()} onClick={() => { setCustomer(c); setCustOpen(false); }}>
                      {c.name} {c.phone && <small className="ph-muted">- {c.phone}</small>}{c.balance > 0 && <small className="t-danger"> · owes {money(c.balance)}</small>}
                    </button>
                  ))}
                  <button type="button" disabled={addingCust} onMouseDown={(e) => e.preventDefault()} onClick={addCustomer}><Plus size={14} /> Add “{custText.trim()}” as a new customer</button>
                </div>
              )}
            </div>
            {customer && <small className="ph-muted">Selected: {customer.name} <button type="button" className="ph-remove" onClick={() => { setCustomer(null); setCustText(''); }} aria-label="Remove customer">✕</button></small>}
          </div>

          <div className="ph-card">
            <div className="ph-card__head"><h6><PlusCircle /> Add Product</h6></div>
            <div className="ph-card__body">
              <div className="ph-group">
                <span className="ph-group-text"><Search size={16} /></span>
                <input ref={quickRef} className="ph-input ph-input--lg" placeholder='Type product, qty (e.g., "rice 2")' autoComplete="off" value={quick} aria-label="Product"
                  onChange={(e) => setQuick(e.target.value)}
                  onKeyDown={(e) => {
                    if (e.key === 'ArrowDown') { e.preventDefault(); setHi((h) => Math.min(h + 1, matches.length - 1)); }
                    if (e.key === 'ArrowUp') { e.preventDefault(); setHi((h) => Math.max(h - 1, 0)); }
                    if (e.key === 'Enter' && !e.ctrlKey && matches[hi]) { e.preventDefault(); add(matches[hi]); }
                    if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); setQuick(''); }
                  }} />
                <button type="button" className="ph-btn ph-btn--success" disabled={!matches[hi]} onClick={() => matches[hi] && add(matches[hi])}>Add</button>
              </div>
              {matches.length > 0 && (
                <div className="ph-suggest ph-suggest--inline">
                  {matches.map((p: any, i: number) => (
                    <button key={p.id} type="button" className={i === hi ? 'on' : ''} onMouseEnter={() => setHi(i)} onClick={() => add(p)}>
                      <strong>{p.name}</strong> - {entry(p).tier === 'retail' ? qtyText(p, entry(p).units) : `${num(entry(p).count ?? 1)} ${tierName(p, entry(p).tier)}`} = {money(entryPrice(p))}
                      {isWeighted(p) && <span className="ph-muted" style={{ fontSize: 13 }}> · {[hasRetail(p) && `${money(p.sale_price)}/${p.unit}`, tierPrice(p, 'half') !== null && `half ${p.pack_name} ${money(tierPrice(p, 'half'))}`, tierPrice(p, 'whole') !== null && `${p.pack_name} ${money(tierPrice(p, 'whole'))}`].filter(Boolean).join(' · ')}</span>}
                      {p.wholesale ? <span className="ph-badge ph-badge--purple" style={{ marginLeft: 6 }}>Wholesale</span> : null}
                      {p.track_stock ? <span className={p.stock_qty <= 0 ? 'out' : 'ph-muted'} style={{ fontSize: 13 }}> · {p.stock_qty <= 0 ? 'out of stock' : `${num(p.stock_qty)} in stock`}</span> : null}
                      {['expired', 'soon'].includes(expiryState(p.expiry_date, today) ?? '') && <span className="out" style={{ fontSize: 13 }}> · {expiryText(p.expiry_date, today)}</span>}
                    </button>
                  ))}
                </div>
              )}
              {needle && !matches.length && !products.loading && <div className="ph-hint">No product matches “{term}”.</div>}
              <div className="ph-hint"><kbd>Enter</kbd> Add to cart<span className="sep">|</span><kbd>↑</kbd><kbd>↓</kbd> Navigate<span className="sep">|</span><kbd>Esc</kbd> Clear</div>
            </div>
          </div>

          {cart.length > 0 && (
            <div className="ph-card">
              <div className="ph-card__head"><h6>Sale Items</h6><span className="ph-badge ph-badge--primary">{cart.length} item{cart.length !== 1 ? 's' : ''}</span></div>
              <div className="ph-card__body">
                <div className="ph-table-wrap">
                  <table className="ph-table ph-cart-table">
                    <thead><tr><th>Product</th><th>Unit Type</th><th>Quantity</th><th>Unit Price</th><th>Discount</th><th>Subtotal</th><th></th></tr></thead>
                    <tbody>
                      {cart.map((l, idx) => (
                        <tr key={`${l.product.id}-${l.tier}`}>
                          <td>{l.product.name}{l.product.track_stock ? <div className="small ph-muted">{isWeighted(l.product) ? qtyText(l.product, l.product.stock_qty) : num(l.product.stock_qty)} in stock</div> : null}
                            {['expired', 'soon'].includes(expiryState(l.product.expiry_date, today) ?? '') && <span className={`ph-badge ${expiryState(l.product.expiry_date, today) === 'expired' ? 'ph-badge--danger' : 'ph-badge--warning'}`} style={{ marginTop: 4 }}>{expiryText(l.product.expiry_date, today)}</span>}
                            {!isWeighted(l.product) && !l.product.wholesale && can('catalog') && l.product.track_stock ? (
                              <button type="button" className="ph-weight-btn" disabled={converting === l.product.id} onClick={() => sellByWeight(l.product)}>⚖ {converting === l.product.id ? 'Changing…' : 'Sell by weight'}</button>
                            ) : null}
                            {converted[l.product.id] && isWeighted(l.product) && (
                              <div className="ph-weight-done">
                                Sold by weight now: 1 bag ({num(converted[l.product.id].kg)} kg) = {num(converted[l.product.id].units)} nus-rodol, {money(converted[l.product.id].price)} each.{' '}
                                <button type="button" className="ph-weight-link" style={{ display: 'inline' }} onClick={() => setSetup(l.product)}>Change</button>{' · '}
                                <button type="button" className="ph-weight-link" style={{ display: 'inline' }} disabled={converting === l.product.id} onClick={() => undoWeight(l.product)}>Undo</button>
                              </div>
                            )}</td>
                          <td className="ph-cart-unit">
                            <span className="ph-badge ph-badge--unit">{l.tier !== 'retail' ? tierName(l.product, l.tier) : isWeighted(l.product) ? qtyText(l.product, 1).replace(/^1 /, '') : l.product.unit}</span>
                            <span className={`ph-badge ${l.product.wholesale || l.tier !== 'retail' ? 'ph-badge--purple' : 'ph-badge--secondary'}`} style={{ marginLeft: 4 }}>{l.product.wholesale || l.tier !== 'retail' ? 'Wholesale' : 'Retail'}</span>
                          </td>
                          <td>
                            {l.product.wholesale ? (
                              // Wholesale: whole units only — no splitting, no decimals.
                              <div className="ph-quick">
                                <input className="ph-qty" inputMode="numeric" value={l.qty || ''} aria-label={`${l.product.name} quantity (whole ${l.product.unit})`}
                                  onChange={(e) => setLine(idx, { qty: Number(e.target.value.replace(/[^0-9]/g, '')) || 0 })} />
                                <small className="ph-muted">whole {l.product.unit}</small>
                              </div>
                            ) : isWeighted(l.product) ? (
                              // Everything on one row: 1× 2× 3× (retail) · kg (any number, at the 1 kg price) · half sack · sack.
                              <div className="ph-quick ph-tiers">
                                {hasRetail(l.product) && quickQty(l.product).filter((q) => q * l.product.unit_grams < 1000).slice(0, 3).map((q) => (
                                  <button key={q} type="button" className={l.tier === 'retail' && l.qty === q ? 'on' : ''} onClick={() => { setTier(idx, 'retail', q); quickRef.current?.focus(); }}
                                    aria-label={`${l.product.name}: ${qtyText(l.product, q)}`}>{q}×<small>{weightOf(l.product, q)}</small></button>
                                ))}
                                {hasRetail(l.product) && (
                                  <label className={`ph-kg ${l.tier === 'retail' && !quickQty(l.product).slice(0, 3).includes(l.qty) ? 'on' : ''}`} title="Kilograms (1 kg price × kg)">
                                    <input inputMode="decimal" placeholder="?" aria-label={`${l.product.name}: kilograms`}
                                      value={l.kg ?? (l.tier === 'retail' && !quickQty(l.product).slice(0, 3).includes(l.qty) ? num((l.qty * l.product.unit_grams) / 1000) : '')}
                                      onChange={(e) => {
                                        // Worked out while typing: kg × the 1 kg price.
                                        const text = e.target.value.replace(/[^0-9.]/g, '');
                                        const kg = Number(text);
                                        setCart((c) => c.map((x, j) => (j !== idx ? x : kg > 0
                                          ? { ...x, kg: text, tier: 'retail', count: undefined, qty: Math.round((kg * 1000 / x.product.unit_grams) * 1000) / 1000 }
                                          : { ...x, kg: text })));
                                      }}
                                      onBlur={() => setLine(idx, { kg: undefined })} />kg
                                  </label>
                                )}
                                {(['half', 'whole'] as const).filter((t) => tierPrice(l.product, t) !== null).map((t) => (
                                  <button key={t} type="button" className={l.tier === t ? 'on' : ''} onClick={() => setTier(idx, t, l.tier === t ? l.count ?? 1 : 1)}
                                    aria-label={`${l.product.name}: ${tierName(l.product, t)}`}>{t === 'half' ? '½' : '1'} {l.product.pack_name}<small>{money(tierPrice(l.product, t))}</small></button>
                                ))}
                                {l.tier !== 'retail' && (
                                  <span className="ph-count">
                                    <button type="button" onClick={() => setTier(idx, l.tier, Math.max(1, (l.count ?? 1) - 1))} aria-label={`One less ${tierName(l.product, l.tier)}`}>−</button>
                                    <strong>{l.count ?? 1}</strong>
                                    <button type="button" onClick={() => setTier(idx, l.tier, (l.count ?? 1) + 1)} aria-label={`One more ${tierName(l.product, l.tier)}`}>+</button>
                                  </span>
                                )}
                              </div>
                            ) : (
                              <input className="ph-qty" inputMode="decimal" value={l.qty || ''} aria-label={`${l.product.name} quantity`}
                                onChange={(e) => setLine(idx, { qty: Number(e.target.value.replace(/[^0-9.]/g, '')) || 0 })} />
                            )}
                          </td>
                          <td>{l.tier === 'retail' ? money(l.product.sale_price) : money(tierPrice(l.product, l.tier))}{isWeighted(l.product) && <small className="ph-muted" style={{ display: 'block' }}>per {tierName(l.product, l.tier)}</small>}</td>
                          <td><DiscInput value={l.disc} onChange={(d) => setLine(idx, { disc: d })} label={`Discount on ${l.product.name}`} />
                            {discOf(l.disc, gross(l)) > 0 && <small className={discOf(l.disc, gross(l)) > gross(l) ? 't-danger' : 'ph-muted'} style={{ display: 'block' }}>−{money(discOf(l.disc, gross(l)))}</small>}</td>
                          <td>{discOf(l.disc, gross(l)) > 0 && <s className="ph-muted" style={{ display: 'block', fontSize: 12 }}>{money(gross(l))}</s>}<strong>{money(net(l))}</strong>{isWeighted(l.product) && l.qty > 0 && <span className="ph-weight">{weightOf(l.product, l.qty)}</span>}</td>
                          <td className="ph-cart-remove"><button type="button" className="ph-remove" onClick={() => setCart((c) => c.filter((_, j) => j !== idx))} title="Remove" aria-label={`Remove ${l.product.name}`}>✕</button></td>
                        </tr>
                      ))}
                      {(saleDiscount > 0 || cart.some((l) => discOf(l.disc, gross(l)) > 0)) && <tr className="ph-slsh-row"><th colSpan={5} style={{ textAlign: 'right' }}>Subtotal:</th><th colSpan={2}>{money(subtotal)}</th></tr>}
                      <tr className="ph-slsh-row"><th colSpan={5} style={{ textAlign: 'right' }}>Discount on the sale:</th>
                        <th colSpan={2}><DiscInput value={saleDisc} onChange={setSaleDisc} label="Discount on the sale" />{saleDiscount > 0 && <small className={saleDiscount > subtotal ? 't-danger' : 'ph-muted'} style={{ display: 'block' }}>−{money(saleDiscount)}</small>}</th></tr>
                      <tr className="ph-total-row"><th colSpan={5} style={{ textAlign: 'right' }}>Total:</th><th colSpan={2}>{money(total)}</th></tr>
                      {cart.some((l) => isWeighted(l.product)) && (
                        <tr className="ph-slsh-row"><th colSpan={5} style={{ textAlign: 'right' }}>Total weight (items sold by weight):</th>
                          <th colSpan={2}>{fmtWeight(cart.reduce((g, l) => g + (isWeighted(l.product) ? l.qty * l.product.unit_grams : 0), 0))}</th></tr>
                      )}
                      {slsh !== null && <tr className="ph-slsh-row"><th colSpan={5} style={{ textAlign: 'right' }}>SLSH Equivalent:</th><th colSpan={2}>{slsh.toLocaleString('en-US')} SLSH</th></tr>}
                    </tbody>
                  </table>
                </div>
                <div className="ph-hint" style={{ justifyContent: 'center' }}><kbd>Ctrl</kbd>+<kbd>Delete</kbd> to remove last item</div>
                {notWhole && <div className="ph-alert ph-alert--danger" style={{ marginTop: 10 }}>{notWhole.product.name} is sold wholesale: whole {notWhole.product.unit} only (1, 2, 3 …).</div>}
                {badDisc && <div className="ph-alert ph-alert--danger" style={{ marginTop: 10 }}>A discount is more than the amount (or over 100%).</div>}
                {short && <div className="ph-alert ph-alert--danger" style={{ marginTop: 10 }}>Only {num(short.product.stock_qty)} {short.product.unit} of {short.product.name} in stock.</div>}
                {cart.some((l) => expiryState(l.product.expiry_date, today) === 'expired') && <div className="ph-alert ph-alert--warning" style={{ marginTop: 10 }}>
                  Expired: {cart.filter((l) => expiryState(l.product.expiry_date, today) === 'expired').map((l) => l.product.name).join(', ')} — check the date on the item before selling.</div>}
              </div>
            </div>
          )}

          <div className="ph-row-2">
            <div>
              <label className="ph-label" htmlFor="ph-pay" style={{ color: '#212529' }}>Payment Method</label>
              <select id="ph-pay" className="ph-select" value={method} disabled={debt} onChange={(e) => setMethod(e.target.value)}>
                {activeMethods.map((m) => <option key={m.id} value={m.id}>{m.name}</option>)}
              </select>
            </div>
            <div>
              <label className="ph-label" style={{ color: '#212529' }}>Expected SLSH (Auto-calculated)</label>
              <div className="ph-group">
                <span className="ph-group-text">SLSH</span>
                <input className="ph-input" readOnly value={slsh === null ? '—' : slsh.toLocaleString('en-US')} aria-label="Expected SLSH" />
                <span className="ph-group-text"><small className="ph-muted">{rate ? `@ ${rate.toLocaleString('en-US')} rate` : 'no rate set'}</small></span>
              </div>
              <small className="ph-muted">System automatically calculates from admin's daily rate</small>
            </div>
          </div>
          <label className="ph-check"><input type="checkbox" checked={debt} onChange={(e) => setDebt(e.target.checked)} /><AlertCircle /> Customer did not pay (Mark as DEBT)</label>
          {needCustomer && <div className="ph-alert ph-alert--warning">Choose the customer who owes it in <strong>Customer</strong> above (or add a new one).</div>}
        </div>
        {setup && (
          <ProductModal product={setup} view="products" categories={[]} onClose={() => setSetup(null)} onDone={async () => {
            // The product's new settings apply to this sale at once (quick buttons, price per unit).
            const fresh = await get('/products', { business });
            products.setData(fresh);
            setCart((c) => c.map((l) => ({ ...l, product: fresh.find((p: any) => p.id === l.product.id) ?? l.product })));
            setSetup(null); quickRef.current?.focus();
          }} />
        )}
        <div className="ph-modal__foot">
          <div className="ph-hint"><kbd>Ctrl</kbd>+<kbd>Enter</kbd> or <kbd>F9</kbd> to complete sale</div>
          <button type="button" className="ph-btn ph-btn--primary" disabled={busy || !cart.length || badQty || Boolean(short) || needCustomer} onClick={complete}>
            <Check size={18} /> {busy ? 'Saving…' : `Complete Sale ${cart.length ? money(total) : ''} (Ctrl+Enter)`}
          </button>
        </div>
    </div>
  );
}

/** A discount box: an amount in dollars ($2 off). */
function DiscInput({ value, onChange, label }: { value: Disc; onChange: (d: Disc) => void; label: string }) {
  return (
    <span className="ph-disc">
      <span className="ph-disc__kind" aria-hidden="true">$</span>
      <input className="ph-qty" inputMode="decimal" value={value.value} placeholder="0.00" aria-label={`${label} (dollars)`}
        onChange={(e) => onChange({ kind: 'amt', value: e.target.value.replace(/[^0-9.]/g, '') })} />
    </span>
  );
}
