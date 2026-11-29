import { useState } from 'react';
import { isWeighted, packText, stockText, weightOf } from '../components/weight';
import { Plus, Trash2, Truck } from 'lucide-react';
import { get, money, num, post, toCents } from '../api';
import { useAuth } from '../contexts/AuthContext';
import { StatusBadge } from '../components/StatusBadge';
import { Modal } from '../components/Modal';
import { DateRange, ErrorBox, Field, Money, MoneyInput, PageHeader, PartySelect, ReasonModal, addDays, fmtTime, useFilters, useLoad, useSubmit } from '../components/ui';

interface Line { product: string; tank: string; qty: string; total: string; expiry: string }
const blank = (): Line => ({ product: '', tank: '', qty: '', total: '', expiry: '' });

export function PurchasesPage() {
  const { business, businessName, businesses, today, can } = useAuth();
  const isFuel = businesses.find((b) => b.id === business)?.kind === 'fuel';
  const products = useLoad(() => get('/products', { business }), [business]);
  const [from, setFrom] = useState(addDays(today, -30));
  const [to, setTo] = useState(today);
  const list = useLoad(() => get('/purchases', { business, from, to }), [business, from, to]);
  const [creating, setCreating] = useState(false);
  const [voiding, setVoiding] = useState<any>(null);
  const filter = useFilters<any>(list.data ?? [], [
    { key: 'sup', label: 'Supplier', get: (p) => p.supplier_name ?? 'No supplier' },
    { key: 'status', label: 'Status', get: (p) => (p.status === 'voided' ? 'Cancelled' : p.total - p.paid_amount > 0 ? 'Owed' : 'Paid') },
  ], (p) => `${p.number} ${p.supplier_name ?? ''} ${p.invoice_ref ?? ''} ${p.items_text ?? ''}`, 'Search #, supplier, invoice, item');
  const done = filter.shown.filter((p: any) => p.status === 'completed');
  const spent = done.reduce((t: number, p: any) => t + p.total, 0);
  const owed = done.reduce((t: number, p: any) => t + p.total - p.paid_amount, 0);

  return (
    <div className="module-page">
      <PageHeader icon={<Truck size={22} />} title={`${isFuel ? 'Fuel deliveries' : 'Purchases'} — ${businessName(business)}`}
        subtitle="Stock bought for selling. Rent, salaries and bills go in Expenses."
        actions={can('purchase') && <button type="button" className="btn btn-primary" onClick={() => setCreating(true)}><Plus size={16} /> New {isFuel ? 'delivery' : 'purchase'}</button>} />
      <div className="panel">
        <div className="panel__header"><div><p>{done.length} {done.length === 1 ? 'purchase' : 'purchases'} · {money(spent)}{owed > 0 ? ` · ${money(owed)} still owed` : ''}</p><h2>{isFuel ? 'Delivery history' : 'Purchase history'}</h2></div><DateRange from={from} to={to} onChange={(f, t) => { setFrom(f); setTo(t); }} /></div>
        <ErrorBox error={list.error} />
        {filter.bar}
        <div className="table-wrap">
          <table>
            <thead><tr><th>#</th><th>Date</th><th>Supplier</th><th>Items</th><th className="num">Total</th><th className="num">Paid</th><th className="num">Owed</th><th>Status</th><th></th></tr></thead>
            <tbody>
              {filter.shown.map((p: any) => (
                <tr key={p.id}>
                  <td>{p.number}</td>
                  <td className="small">{p.entry_date}<div className="muted">{p.created_by_name}</div></td>
                  <td>{p.supplier_name ?? '—'}{p.invoice_ref && <div className="small muted">Inv {p.invoice_ref}</div>}</td>
                  <td className="small">{p.items_text}</td>
                  <td className="num"><Money c={p.total} /></td>
                  <td className="num">{money(p.paid_amount)}{p.method_name && <div className="small muted">{p.method_name}</div>}</td>
                  <td className="num">{money(p.total - p.paid_amount)}</td>
                  <td>{p.status === 'voided' ? <StatusBadge label="Cancelled" tone="red" /> : <StatusBadge label="Received" tone="green" />}
                    {p.void_reason && <div className="small muted">{p.void_reason}</div>}</td>
                  <td>{can('void') && p.status === 'completed' && <button type="button" className="btn btn-ghost btn-xs" onClick={() => setVoiding(p)}>Cancel</button>}</td>
                </tr>
              ))}
              {!list.loading && !filter.shown.length && <tr><td colSpan={9} className="muted">{filter.active ? 'Nothing matches.' : <>Nothing in this period. Use “New {isFuel ? 'delivery' : 'purchase'}” at the top to record stock bought.</>}</td></tr>}
            </tbody>
          </table>
        </div>
      </div>
      {creating && (
        <Modal open onClose={() => setCreating(false)} title={isFuel ? 'New fuel delivery' : 'New purchase'} width="xl">
          <PurchaseForm isFuel={isFuel} onDone={() => { setCreating(false); list.reload(); products.reload(); }} />
        </Modal>
      )}
      {voiding && <ReasonModal open onClose={() => setVoiding(null)} title={`Cancel purchase #${voiding.number}?`} action={`/purchases/${voiding.id}/void`} confirmLabel="Cancel purchase"
        message={<>The stock ({voiding.items_text}) is removed and the money/debt ({money(voiding.total)}) reversed. Recorded {fmtTime(voiding.created_at)}.</>}
        onDone={() => { list.reload(); products.reload(); }} />}
    </div>
  );
}

/** The purchase form (shown in a window from the New purchase button). */
/** Bought by the pack (bag, sack): a product sold by weight with a pack size. */
const byPack = (p: any) => Boolean(p && isWeighted(p) && Number(p.pack_units) > 0);

function PurchaseForm({ isFuel, onDone }: { isFuel: boolean; onDone: () => void }) {
  const { business, today, activeMethods } = useAuth();
  const products = useLoad(() => get('/products', { business }), [business]);
  const suppliers = useLoad(() => get('/suppliers', { business }), [business]);
  const tanks = useLoad(() => (isFuel ? get('/fuel/setup').then((r) => r.tanks) : Promise.resolve([])), [isFuel]);
  const [supplier, setSupplier] = useState('');
  const [invoiceRef, setInvoiceRef] = useState('');
  const [date, setDate] = useState(today);
  const [lines, setLines] = useState<Line[]>([blank()]);
  const [paid, setPaid] = useState('');
  const [method, setMethod] = useState('cash');
  const [note, setNote] = useState('');
  const { run, busy } = useSubmit();

  const stocked = (products.data ?? []).filter((p: any) => p.track_stock && p.active);
  const total = lines.reduce((s, l) => s + toCents(l.total), 0);
  const paidC = toCents(paid);
  const owed = total - paidC;
  const setLine = (i: number, patch: Partial<Line>) => setLines(lines.map((l, j) => (j === i ? { ...l, ...patch } : l)));
  const ready = lines.every((l) => l.product && Number(l.qty) > 0 && l.total !== '' && (!isFuel || l.tank)) && total >= 0 && paidC <= total && (owed === 0 || supplier);

  const save = async () => {
    const r = await run((key) => post('/purchases', {
      business, date, supplier: supplier || undefined, invoiceRef, note, paid: paidC, method: paidC > 0 ? method : undefined,
      // Products sold by weight are bought by the pack: the server turns bags into selling units.
      items: lines.map((l) => {
        const p = stocked.find((x: any) => x.id === l.product);
        const expiry = l.expiry || undefined;
        return byPack(p) ? { product: l.product, packs: Number(l.qty), total: toCents(l.total), expiry } : { product: l.product, tank: l.tank || undefined, qty: Number(l.qty), total: toCents(l.total), expiry };
      }),
    }, key), isFuel ? 'Delivery saved' : 'Purchase saved');
    if (r) onDone();
  };

  return (
      <div className="form-stack">
          <div className="form-row-3">
            <Field label="Supplier"><PartySelect kind="suppliers" value={supplier} onChange={setSupplier} items={suppliers.data ?? []} onCreated={suppliers.reload} /></Field>
            <Field label="Invoice / delivery note no."><input className="form-input" value={invoiceRef} onChange={(e) => setInvoiceRef(e.target.value)} /></Field>
            <Field label="Date"><input type="date" className="form-input" value={date} max={today} onChange={(e) => setDate(e.target.value)} /></Field>
          </div>
          <div className="table-wrap lines-table">
            <table>
              <thead><tr><th>Item</th>{isFuel && <th>Into tank</th>}<th>Quantity</th><th>Total cost</th><th className="num">Cost each</th>{!isFuel && <th>Expiry (optional)</th>}<th></th></tr></thead>
              <tbody>
                {lines.map((l, i) => {
                  const p = stocked.find((x: any) => x.id === l.product);
                  return (
                    <tr key={i}>
                      <td><select className="form-select" value={l.product} onChange={(e) => setLine(i, { product: e.target.value, tank: '' })}>
                        <option value="">Choose…</option>
                        {stocked.map((x: any) => <option key={x.id} value={x.id}>{x.name} ({stockText(x)} now)</option>)}
                      </select></td>
                      {isFuel && <td><select className="form-select" value={l.tank} onChange={(e) => setLine(i, { tank: e.target.value })}>
                        <option value="">Choose…</option>
                        {(tanks.data ?? []).filter((t: any) => t.product_id === l.product && t.active).map((t: any) => <option key={t.id} value={t.id}>{t.name} ({num(t.stock_qty)} / {num(t.capacity)} L)</option>)}
                      </select></td>}
                      <td>
                        <input className="form-input" inputMode="decimal" value={l.qty} onChange={(e) => setLine(i, { qty: e.target.value })} placeholder={byPack(p) ? `${p.pack_name}s` : p?.unit ?? ''} aria-label={byPack(p) ? `${p.pack_name}s` : 'Quantity'} />
                        {byPack(p) && <div className="small muted" style={{ marginTop: 4 }}>{p.pack_name}s{Number(l.qty) > 0 ? ` = ${num(Number(l.qty) * p.pack_units)} ${p.unit} (${weightOf(p, Number(l.qty) * p.pack_units)})` : ` · ${packText(p)}`}</div>}
                      </td>
                      <td><MoneyInput value={l.total} onChange={(v) => setLine(i, { total: v })} /></td>
                      <td className="num small">{Number(l.qty) > 0 && l.total ? (byPack(p)
                        ? <>{money(Math.round(toCents(l.total) / Number(l.qty)))} / {p.pack_name}<div className="muted">{money(Math.round(toCents(l.total) / (Number(l.qty) * p.pack_units)))} / {p.unit}</div></>
                        : money(Math.round(toCents(l.total) / Number(l.qty)))) : '—'}</td>
                      {!isFuel && <td><input type="date" className="form-input" value={l.expiry} onChange={(e) => setLine(i, { expiry: e.target.value })} aria-label="Expiry date" />
                        {p?.expiry_date && <div className="small muted" style={{ marginTop: 4 }}>now {p.expiry_date}</div>}</td>}
                      <td>{lines.length > 1 && <button type="button" className="btn btn-ghost btn-xs" onClick={() => setLines(lines.filter((_, j) => j !== i))}><Trash2 size={14} /></button>}</td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
          <div><button type="button" className="btn btn-ghost btn-sm" onClick={() => setLines([...lines, blank()])}><Plus size={14} /> Add line</button></div>
          <div className="form-row-3">
            <Field label="Total"><div className="cart-total">{money(total)}</div></Field>
            <Field label="Paid now"><div className="pay-line">
              <MoneyInput value={paid} onChange={setPaid} />
              <select className="form-select" value={method} onChange={(e) => setMethod(e.target.value)}>{activeMethods.map((m) => <option key={m.id} value={m.id}>{m.name}</option>)}</select>
            </div>
              <div className="pay-actions" style={{ marginTop: 6 }}>
                <button type="button" className="btn btn-ghost btn-xs" onClick={() => setPaid((total / 100).toFixed(2))}>Paid in full</button>
                <button type="button" className="btn btn-ghost btn-xs" onClick={() => setPaid('')}>Nothing paid</button>
              </div>
            </Field>
            <Field label="Note"><input className="form-input" value={note} onChange={(e) => setNote(e.target.value)} /></Field>
          </div>
          {owed > 0 && <div className={supplier ? 'mc-warn' : 'mc-error'}>{money(owed)} {supplier ? 'will be owed to the supplier.' : 'unpaid — choose the supplier it is owed to.'}</div>}
          {paidC > total && <div className="mc-error">Paid is more than the total.</div>}
          <div className="form-actions"><button type="button" className="btn btn-primary" disabled={busy || !ready} onClick={save}>Save {isFuel ? 'delivery' : 'purchase'}</button></div>
        </div>
  );
}
