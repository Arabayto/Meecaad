// Fuel station inventory, like a normal shop's: diesel, petrol, oils, tools … as many
// items as wanted. Each item has a COST PRICE and a SELLING PRICE, both in Somaliland
// Shillings (the cost kept as an average as stock comes in); the books underneath are in
// dollars at the exchange rate. Receiving stock records what it cost and how it was paid.
import { useState } from 'react';
import { History, Package, Plus } from 'lucide-react';
import { get, money, patch, post } from '../api';
import { useAuth } from '../contexts/AuthContext';
import { Modal } from '../components/Modal';
import { StatusBadge } from '../components/StatusBadge';
import { ErrorBox, Field, PageHeader, PartySelect, Stat, fmtTime, useFilters, useLoad, useSubmit } from '../components/ui';

const UNITS = ['L', 'pcs', 'drum', 'kg', 'bottle', 'can', 'set'];
const CATEGORIES = ['Fuel', 'Oil', 'Tools', 'Spare parts', 'Other'];
const n3 = (n: number) => Number(n.toFixed(3)).toLocaleString('en-US');
/** A cost per unit in US cents (may have fractions of a cent): $0.955 */
const unitMoney = (c: number) => (Math.abs(c - Math.round(c)) > 0.0005 ? `$${(c / 100).toFixed(3)}` : money(Math.round(c)));
/** "8,500 SLSH" (up to 2 decimals for costs such as 8,123.5 a litre). */
const sl = (n: number) => `${n.toLocaleString('en-US', { maximumFractionDigits: 2 })} SLSH`;
/** Selling price in Shillings (an older dollar price at the rate), or null when it cannot be worked out. */
const sellSlsh = (i: any, rate: number | null) => (i.currency === 'SLSH' ? i.price : rate ? Math.round((i.price / 100) * rate) : null);
/** Cost price per unit in Shillings (as entered; an older dollar cost at the rate), or null. */
const costSlsh = (i: any, rate: number | null): number | null => (i.cost_slsh != null ? i.cost_slsh : i.cost_price && rate ? Math.round((i.cost_price / 100) * rate * 100) / 100 : null);
const sellText = (i: any, rate: number | null) => { const v = sellSlsh(i, rate); return v === null ? money(i.price) : sl(v); };
const costTextSl = (i: any, rate: number | null) => { const v = costSlsh(i, rate); return v ? sl(v) : i.cost_price ? unitMoney(i.cost_price) : null; };
/** Shillings typed in a box ("8,500.5") → a number. */
const num = (v: string) => Number(String(v).replace(/,/g, '')) || 0;
const slInput = (v: string) => v.replace(/[^0-9.,]/g, '');
/** A fuel / gas type (diesel, petrol, gas …): category Fuel, or a litre item with a fuel name. */
export const isFuelType = (i: any) => /^fuel$/i.test(i.category ?? '') || (!i.category && /diesel|petrol|benzin|gas|kerosene|naafto|batrool|gaas|jet/i.test(i.name ?? ''));
const stockState = (i: any) => (!i.track_stock ? 'Not tracked' : i.stock_qty < 0 ? 'Below zero' : i.stock_qty === 0 ? 'Out' : i.reorder_level > 0 && i.stock_qty <= i.reorder_level ? 'Low' : 'OK');

/** Margin per unit (Shillings) and as % of the selling price. */
function Margin({ i, rate }: { i: any; rate: number | null }) {
  const s = sellSlsh(i, rate), c = costSlsh(i, rate);
  if (s === null || !c) return <span className="muted">—</span>;
  const m = Math.round((s - c) * 100) / 100;
  return <span style={{ color: m < 0 ? '#b91c1c' : '#15803d' }}>{sl(m)}<div className="small muted">{Math.round((m / s) * 100)}%</div></span>;
}

export function FuelInventory() {
  const items = useLoad(() => get('/fuel/items'), []);
  const rates = useLoad(() => get('/rates'), []);
  const rate: number | null = rates.data?.current?.rate ?? null;
  const [edit, setEdit] = useState<any>(null);
  const [stock, setStock] = useState<{ item: any; type: 'received' | 'count' } | null>(null);
  const [log, setLog] = useState<any>(null);
  const allRows: any[] = items.data ?? [];
  // Ordinary products (a bottle of oil, a box, a packet, a piece): the fuel types are managed in their own section.
  const rows = allRows.filter((i) => !isFuelType(i));
  const filter = useFilters<any>(rows, [
    { key: 'cat', label: 'Category', get: (i) => i.category || 'No category' },
    { key: 'stock', label: 'Stock', get: (i) => stockState(i) },
    { key: 'active', label: 'Shown to sales', get: (i) => (i.active ? 'Yes' : 'Hidden') },
  ], (i) => `${i.name} ${i.category}`, 'Search item or category');
  const attention = allRows.filter((i) => i.active && ['Below zero', 'Out', 'Low'].includes(stockState(i))).length;
  const needRate = allRows.some((i) => i.active) && !rate;
  const value = allRows.reduce((t, i) => t + (i.track_stock ? i.stock_value : 0), 0);
  const reload = () => { items.reload(); rates.reload(); };

  return (
    <div className="module-page">
      <PageHeader icon={<Package size={22} />} title="Inventory" subtitle="Items with their cost price, selling price and stock. The sales team sells at the selling price."
        actions={<button type="button" className="btn btn-primary" onClick={() => setEdit({})}><Plus size={16} /> Add product</button>} />
      {needRate && <div className="mc-warn">Prices are in Shillings, but no exchange rate is set. Sales and price changes are blocked until the manager sets it (Settings).</div>}
      <section className="stat-grid">
        <Stat label="Products" value={String(rows.filter((i) => i.active).length)} sub={rows.some((i) => !i.active) ? `${rows.filter((i) => !i.active).length} hidden` : 'all shown to sales'} />
        <Stat label="Stock value (at cost)" value={rate ? sl(Math.round((value / 100) * rate)) : money(value)} sub={rate ? money(value) : undefined} />
        <Stat label="Need attention" value={String(attention)} tone={attention ? 'red' : 'green'} sub={attention ? 'low, out or below zero' : 'stock is fine'} />
        <Stat label="Exchange rate" value={rate ? `${rate.toLocaleString('en-US')} SLSH` : 'Not set'} sub={rate ? 'for $1' : 'the manager sets it in Settings'} />
      </section>
      {/* Fuel / gas types, each managed on its own: price, stock, receive, count, history. */}
      <div className="panel">
        <div className="panel__header"><div><p>Gas inventory</p><h2>Fuel types</h2></div>
          <button type="button" className="btn btn-secondary btn-sm" onClick={() => setEdit({ category: 'Fuel', unit: 'L' })}><Plus size={14} /> Add fuel type</button></div>
        <div className="fuel-types">
          {allRows.filter((i) => isFuelType(i)).map((i) => {
            const st = stockState(i);
            return (
              <div key={i.id} className={`fuel-type ${st === 'Out' || st === 'Below zero' ? 'fuel-type--bad' : st === 'Low' ? 'fuel-type--low' : ''}`} style={{ opacity: i.active ? 1 : 0.55 }}>
                <div className="fuel-type__head"><strong>{i.name}</strong>{st !== 'OK' && st !== 'Not tracked' && <StatusBadge label={st} tone={st === 'Low' ? 'yellow' : 'red'} />}{!i.active && <span className="small muted">hidden</span>}</div>
                <div className="fuel-type__figs">
                  <div><span>Price</span><strong>{sellText(i, rate)}</strong><small>per {i.unit}</small></div>
                  <div><span>In stock</span><strong>{i.track_stock ? `${n3(i.stock_qty)} ${i.unit}` : '—'}</strong><small>{i.track_stock ? `worth ${rate ? sl(Math.round((i.stock_value / 100) * rate)) : money(i.stock_value)} at cost` : 'not tracked'}</small></div>
                  <div><span>Sold (30 days)</span><strong>{n3(i.sold_30d)} {i.unit}</strong><small>cost {costTextSl(i, rate) ?? 'not set'} / {i.unit}</small></div>
                </div>
                <div className="fuel-type__actions">
                  <button type="button" className="btn btn-primary btn-sm" onClick={() => setEdit(i)}>Change price</button>
                  {i.track_stock ? <>
                    <button type="button" className="btn btn-secondary btn-sm" onClick={() => setStock({ item: i, type: 'received' })}>Receive</button>
                    <button type="button" className="btn btn-secondary btn-sm" onClick={() => setStock({ item: i, type: 'count' })}>Count</button>
                    <button type="button" className="btn btn-ghost btn-sm" onClick={async () => setLog({ item: i, rows: await get(`/fuel/items/${i.id}/log`) })} aria-label={`${i.name} stock history`}><History size={14} /></button>
                  </> : null}
                </div>
              </div>
            );
          })}
          {!items.loading && !allRows.some((i) => isFuelType(i)) && <p className="muted" style={{ margin: 0 }}>No fuel types yet. Add diesel, petrol, gas … with their price and the litres in stock.</p>}
        </div>
      </div>
      <div className="panel">
        <div className="panel__header"><div><p>Shop items</p><h2>Products</h2></div>
          <button type="button" className="btn btn-secondary btn-sm" onClick={() => setEdit({})}><Plus size={14} /> Add product</button></div>
        <ErrorBox error={items.error} />
        {filter.bar}
        <div className="table-wrap">
          <table>
            <thead><tr><th>Item</th><th className="num">Cost price</th><th className="num">Selling price</th><th className="num">Margin</th><th className="num">In stock</th><th className="num">Stock value</th><th className="num">Sold 30 days</th><th></th></tr></thead>
            <tbody>
              {filter.shown.map((i) => {
                const st = stockState(i);
                return (
                  <tr key={i.id} style={{ opacity: i.active ? 1 : 0.55 }}>
                    <td><strong>{i.name}</strong>{!i.active && <span className="small muted"> (hidden)</span>}<div className="small muted">{i.category || '—'} · per {i.unit}</div></td>
                    <td className="num">{costTextSl(i, rate) ?? <span className="muted">not set</span>}</td>
                    <td className="num"><strong>{sellText(i, rate)}</strong></td>
                    <td className="num"><Margin i={i} rate={rate} /></td>
                    <td className="num">{i.track_stock ? <>{n3(i.stock_qty)} {i.unit}{' '}{st === 'Below zero' ? <StatusBadge label="Below zero" tone="red" /> : st === 'Out' ? <StatusBadge label="Out" tone="red" /> : st === 'Low' ? <StatusBadge label="Low" tone="yellow" /> : null}</> : <span className="muted">not tracked</span>}</td>
                    <td className="num">{i.track_stock ? (rate ? sl(Math.round((i.stock_value / 100) * rate)) : money(i.stock_value)) : "—"}</td>
                    <td className="num">{n3(i.sold_30d)} {i.unit}</td>
                    <td>
                      <div className="row" style={{ justifyContent: 'flex-end', gap: 2, flexWrap: 'wrap' }}>
                        {i.track_stock ? <><button type="button" className="btn btn-ghost btn-xs" onClick={() => setStock({ item: i, type: 'received' })}>Receive stock</button>
                          <button type="button" className="btn btn-ghost btn-xs" onClick={() => setStock({ item: i, type: 'count' })}>Count</button>
                          <button type="button" className="btn btn-ghost btn-xs" onClick={async () => setLog({ item: i, rows: await get(`/fuel/items/${i.id}/log`) })} aria-label="Stock history"><History size={13} /></button></> : null}
                        <button type="button" className="btn btn-ghost btn-xs" onClick={() => setEdit(i)}>Edit</button>
                      </div>
                    </td>
                  </tr>
                );
              })}
              {!items.loading && !filter.shown.length && <tr><td colSpan={8} className="muted">{filter.active ? 'No item matches.' : 'No items yet. Add diesel, petrol, oils and the other things you sell, with their cost and selling prices.'}</td></tr>}
            </tbody>
          </table>
        </div>
        <p className="small muted" style={{ marginTop: 8 }}>Receiving stock records what it cost and how it was paid (now, or owed to a supplier) — do not also record it as an expense. Each sale counts its cost, so profit is sales − cost of goods − expenses. Changing a price never changes sales already made.</p>
      </div>
      {edit && <ItemModal item={edit} rate={rate} existing={rows} onClose={() => setEdit(null)} onDone={() => { setEdit(null); reload(); }} />}
      {stock && <StockModal item={stock.item} type={stock.type} rate={rate} onClose={() => setStock(null)} onDone={() => { setStock(null); reload(); }} />}
      {log && (
        <Modal open onClose={() => setLog(null)} title={`${log.item.name} — stock history`} width="lg">
          <div className="table-wrap">
            <table>
              <thead><tr><th>When</th><th>What</th><th className="num">Change</th><th className="num">Value</th><th>Note</th><th>By</th></tr></thead>
              <tbody>
                {log.rows.map((r: any) => (
                  <tr key={r.id}><td className="small">{fmtTime(r.created_at)}</td>
                    <td>{{ received: 'Received', sale: 'Sold', sale_void: 'Sale cancelled', count: 'Count correction' }[r.type as string]}
                      {r.type === 'received' && (r.supplier_name || r.method_name) && <div className="small muted">{r.method_name ? `paid ${r.method_name}` : 'owed'}{r.supplier_name ? ` · ${r.supplier_name}` : ''}</div>}</td>
                    <td className="num" style={{ color: r.qty < 0 ? '#b91c1c' : '#15803d' }}>{r.qty > 0 ? '+' : ''}{n3(r.qty)} {log.item.unit}</td>
                    <td className="num">{r.value !== null && r.value !== undefined ? money(r.value) : '—'}{r.unit_cost_slsh ? <div className="small muted">{sl(r.unit_cost_slsh)} / {log.item.unit}</div> : null}</td>
                    <td className="small">{r.reason}</td><td className="small">{r.created_by_name}</td></tr>
                ))}
                {!log.rows.length && <tr><td colSpan={6} className="muted">Nothing yet.</td></tr>}
              </tbody>
            </table>
          </div>
        </Modal>
      )}
    </div>
  );
}

function ItemModal(props: { item: any; rate: number | null; existing: any[]; onClose: () => void; onDone: () => void }) {
  return isFuelType(props.item) ? <FuelTypeModal {...props} /> : <ProductItemModal {...props} />;
}

/**
 * An ordinary product (a bottle of cooking oil, a box, a packet, a piece): name, cost price, selling price,
 * quantity available and category — nothing else. Sold by the piece, priced in dollars, stock always kept.
 */
function ProductItemModal({ item, rate, existing, onClose, onDone }: { item: any; rate: number | null; existing: any[]; onClose: () => void; onDone: () => void }) {
  const isNew = !item.id;
  const [f, setF] = useState({
    name: item.name ?? '', category: item.category ?? '', cost: String(costSlsh(item, rate) || ''),
    price: String((item.price && sellSlsh(item, rate)) || ''), qty: isNew ? '' : String(Number(item.stock_qty ?? 0)), active: Boolean(item.active ?? 1),
  });
  const { run, busy } = useSubmit();
  const costS = num(f.cost);
  const priceS = Math.round(num(f.price));
  const qtyN = Number(f.qty) || 0;
  const qtyChanged = !isNew && f.qty !== '' && Math.abs(qtyN - Number(item.stock_qty ?? 0)) > 0.0005;
  const categories = [...new Set([...CATEGORIES.filter((c) => c !== 'Fuel'), ...existing.map((i) => i.category).filter((c: string) => c && !/^fuel$/i.test(c))])];
  const save = async () => {
    const body = { name: f.name, category: f.category, unit: isNew ? 'pcs' : item.unit, currency: 'SLSH', price: priceS, costSlsh: costS, trackStock: true, reorderLevel: item.reorder_level ?? 0, active: f.active, ...(isNew ? { openingQty: qtyN } : {}) };
    const ok = await run(async (key) => {
      const r = await (isNew ? post('/fuel/items', body, key) : patch(`/fuel/items/${item.id}`, body));
      if (qtyChanged) await post(`/fuel/items/${item.id}/stock`, { type: 'count', counted: qtyN, reason: 'Quantity corrected in Edit product' }, `${key}-count`);
      return r;
    }, isNew ? 'Product added' : 'Saved');
    if (ok) onDone();
  };
  return (
    <Modal open onClose={onClose} title={isNew ? 'Add product' : `Edit ${item.name}`} width="md"
      footer={<><button type="button" className="btn btn-secondary" onClick={onClose}>Cancel</button>
        <button type="button" className="btn btn-primary" disabled={busy || !rate || !f.name.trim() || !(priceS > 0)} onClick={save}>Save</button></>}>
      <div className="form-stack">
        {!rate && <div className="mc-warn">Set the exchange rate first (Settings): prices are in Shillings and the books are kept in dollars.</div>}
        <Field label="Product name"><input className="form-input" value={f.name} onChange={(e) => setF({ ...f, name: e.target.value })} placeholder="e.g. Cooking oil 3L bottle, Engine oil 1L" autoFocus /></Field>
        <div className="form-row">
          <Field label="Cost price (each, SLSH)"><input className="form-input" inputMode="decimal" value={f.cost} placeholder="0" onChange={(e) => setF({ ...f, cost: slInput(e.target.value) })} /></Field>
          <Field label="Selling price (each, SLSH)"><input className="form-input" inputMode="numeric" value={f.price} placeholder="15000" onChange={(e) => setF({ ...f, price: slInput(e.target.value) })} /></Field>
        </div>
        <div className="form-row">
          <Field label="Quantity available" hint={!isNew ? `Now ${n3(item.stock_qty)}${qtyChanged ? ' — saved as a stock count' : ''}` : undefined}>
            <input className="form-input" inputMode="decimal" value={f.qty} placeholder="0" onChange={(e) => setF({ ...f, qty: e.target.value.replace(/[^0-9.]/g, '') })} />
          </Field>
          <Field label="Category"><select className="form-select" value={f.category} onChange={(e) => setF({ ...f, category: e.target.value })}>
            <option value="">— No category —</option>
            {categories.map((c) => <option key={c} value={c}>{c}</option>)}
          </select></Field>
        </div>
        {priceS > 0 && costS > 0 && <div className={priceS < costS ? 'mc-error' : 'mc-note'}>Profit {sl(Math.round((priceS - costS) * 100) / 100)} each{priceS < costS ? ' — selling below cost' : ''}</div>}
        {!isNew && <label className="row"><input type="checkbox" checked={f.active} onChange={(e) => setF({ ...f, active: e.target.checked })} /> Shown to the sales team</label>}
      </div>
    </Modal>
  );
}

/** A fuel type (diesel, petrol, gas …), sold by the litre: its own form. */
function FuelTypeModal({ item, rate, existing, onClose, onDone }: { item: any; rate: number | null; existing: any[]; onClose: () => void; onDone: () => void }) {
  const isNew = !item.id;
  const [f, setF] = useState({
    name: item.name ?? '', category: item.category ?? '', unit: item.unit ?? 'L',
    cost: String(costSlsh(item, rate) || ''),
    price: String((item.price && sellSlsh(item, rate)) || ''),
    track: Boolean(item.track_stock ?? 1), openingQty: '', reorder: item.reorder_level ? String(item.reorder_level) : '', active: Boolean(item.active ?? 1),
  });
  const { run, busy } = useSubmit();
  const costS = num(f.cost);   // Shillings per unit, as typed
  const priceVal = Math.round(num(f.price));
  const margin = priceVal > 0 && costS > 0 ? Math.round((priceVal - costS) * 100) / 100 : null;
  const oldCostS = costSlsh(item, rate) ?? 0;
  const categories = [...new Set([...CATEGORIES, ...existing.map((i) => i.category).filter(Boolean)])];
  const save = async () => {
    const body = { name: f.name, category: f.category, unit: f.unit, currency: 'SLSH', price: priceVal, costSlsh: costS, trackStock: f.track, reorderLevel: f.reorder || 0, active: f.active, ...(isNew ? { openingQty: f.openingQty || 0 } : {}) };
    if (await run((key) => (isNew ? post('/fuel/items', body, key) : patch(`/fuel/items/${item.id}`, body)), isNew ? 'Item added' : 'Saved')) onDone();
  };
  return (
    <Modal open onClose={onClose} title={isNew ? 'Add item' : `Edit ${item.name}`} width="lg"
      footer={<><button type="button" className="btn btn-secondary" onClick={onClose}>Cancel</button>
        <button type="button" className="btn btn-primary" disabled={busy || !rate || !f.name.trim() || !(priceVal > 0)} onClick={save}>Save</button></>}>
      <div className="form-stack">
        {!rate && <div className="mc-warn">Set the exchange rate first (Settings): prices are in Shillings and the books are kept in dollars.</div>}
        <div className="form-row">
          <Field label="Name"><input className="form-input" value={f.name} onChange={(e) => setF({ ...f, name: e.target.value })} placeholder="e.g. Diesel, Engine oil 20W-50" autoFocus /></Field>
          <Field label="Category"><select className="form-select" value={f.category} onChange={(e) => setF({ ...f, category: e.target.value })}>
            <option value="">— No category —</option>
            {categories.map((c) => <option key={c} value={c}>{c}</option>)}
          </select></Field>
        </div>
        <div className="form-row">
          <Field label="Unit"><input className="form-input" list="fuel-units" value={f.unit} onChange={(e) => setF({ ...f, unit: e.target.value })} />
            <datalist id="fuel-units">{UNITS.map((u) => <option key={u} value={u} />)}</datalist></Field>
          <Field label="Cost price (SLSH)" hint={`What one ${f.unit || 'unit'} costs you. Becomes an average when stock comes in at a different cost.`}>
            <input className="form-input" inputMode="decimal" value={f.cost} placeholder="0" onChange={(e) => setF({ ...f, cost: slInput(e.target.value) })} />
          </Field>
        </div>
        <Field label="Selling price (SLSH)" hint={margin !== null ? `Margin ${sl(margin)} per ${f.unit || 'unit'} (${Math.round((margin / priceVal) * 100)}%)` : undefined}>
          <input className="form-input" inputMode="numeric" value={f.price} placeholder="15000" onChange={(e) => setF({ ...f, price: slInput(e.target.value) })} />
        </Field>
        {margin !== null && margin < 0 && <div className="mc-error">The selling price is lower than the cost price: every sale loses money.</div>}
        {!isNew && Math.abs(costS - oldCostS) >= 0.005 && item.stock_qty !== 0 && <div className="mc-warn">Changing the cost price changes what the {n3(item.stock_qty)} {item.unit} in stock are worth. The difference is recorded.</div>}
        <label className="row"><input type="checkbox" checked={f.track} onChange={(e) => setF({ ...f, track: e.target.checked })} /> Keep track of the stock of this item</label>
        {f.track && (
          <div className="form-row">
            {isNew && <Field label={`In stock now (${f.unit || 'units'})`}><input className="form-input" inputMode="decimal" value={f.openingQty} onChange={(e) => setF({ ...f, openingQty: e.target.value.replace(/[^0-9.]/g, '') })} placeholder="0" /></Field>}
            <Field label="Warn me when stock is at or below" hint="Leave empty for no warning"><input className="form-input" inputMode="decimal" value={f.reorder} onChange={(e) => setF({ ...f, reorder: e.target.value.replace(/[^0-9.]/g, '') })} /></Field>
          </div>
        )}
        {!isNew && <label className="row"><input type="checkbox" checked={f.active} onChange={(e) => setF({ ...f, active: e.target.checked })} /> Shown to the sales team (untick to hide it; its history stays)</label>}
      </div>
    </Modal>
  );
}

function StockModal({ item, type, rate, onClose, onDone }: { item: any; type: 'received' | 'count'; rate: number | null; onClose: () => void; onDone: () => void }) {
  const { activeMethods } = useAuth();
  const suppliers = useLoad(() => (type === 'received' ? get('/suppliers', { business: 'fuel' }) : Promise.resolve([])), [type]);
  const [v, setV] = useState('');
  const [cost, setCost] = useState(String(costSlsh(item, rate) || ''));   // Shillings per unit
  const [paid, setPaid] = useState('cash');   // a payment method, or 'owed'
  const [supplier, setSupplier] = useState('');
  const [reason, setReason] = useState('');
  const { run, busy } = useSubmit();
  const n = Number(v);
  const costS = num(cost);
  const total = Math.round(n * costS);   // Shillings
  const diff = type === 'count' && v !== '' ? Math.round((n - item.stock_qty) * 1000) / 1000 : 0;
  const ok = v !== '' && n >= 0 && (type === 'received' ? n > 0 && (Boolean(rate) || !costS) && (paid !== 'owed' || supplier) : diff !== 0 && reason.trim() !== '');
  const save = async () => {
    const body = type === 'received'
      ? { type, qty: n, unitCostSlsh: costS, reason, ...(paid === 'owed' ? { supplier } : { method: paid, supplier: supplier || undefined }) }
      : { type, counted: n, reason };
    if (await run((key) => post(`/fuel/items/${item.id}/stock`, body, key), type === 'received' ? 'Stock received' : 'Stock corrected')) onDone();
  };
  return (
    <Modal open onClose={onClose} title={`${type === 'received' ? 'Receive stock' : 'Count the stock'} — ${item.name}`} width="md"
      footer={<><button type="button" className="btn btn-secondary" onClick={onClose}>Cancel</button><button type="button" className="btn btn-primary" disabled={busy || !ok} onClick={save}>Save</button></>}>
      <div className="form-stack">
        <p className="small muted" style={{ margin: 0 }}>The system has {n3(item.stock_qty)} {item.unit}{costTextSl(item, rate) ? ` at ${costTextSl(item, rate)} each` : ''}.</p>
        {type === 'received' && !rate && <div className="mc-warn">Set the exchange rate first (Settings): costs are in Shillings and the books are kept in dollars.</div>}
        {type === 'received' ? (
          <>
            <div className="form-row">
              <Field label={`Quantity received (${item.unit})`}><input className="form-input" inputMode="decimal" value={v} autoFocus onChange={(e) => setV(e.target.value.replace(/[^0-9.]/g, ''))} /></Field>
              <Field label={`Cost per ${item.unit} (SLSH)`}><input className="form-input" inputMode="decimal" value={cost} onChange={(e) => setCost(slInput(e.target.value))} /></Field>
            </div>
            {n > 0 && <div className="cart-total"><span>Total cost</span><span>{sl(total)}{rate ? <span className="small muted"> · {money(Math.round((total / rate) * 100))}</span> : null}</span></div>}
            <Field label="Paid with">
              <select className="form-select" value={paid} onChange={(e) => setPaid(e.target.value)}>
                {activeMethods.map((m) => <option key={m.id} value={m.id}>{m.name}</option>)}
                <option value="owed">Not paid yet (owed to the supplier)</option>
              </select>
            </Field>
            <Field label={paid === 'owed' ? 'Supplier (required)' : 'Supplier (optional)'}>
              <PartySelect kind="suppliers" value={supplier} onChange={setSupplier} items={suppliers.data ?? []} onCreated={suppliers.reload} placeholder="Choose the supplier…" />
            </Field>
            <Field label="Note (optional)"><input className="form-input" value={reason} onChange={(e) => setReason(e.target.value)} placeholder="e.g. delivery note number" /></Field>
            {n > 0 && <p className="small" style={{ margin: 0 }}>New stock: <strong>{n3(item.stock_qty + n)} {item.unit}</strong>. Do not also record this as an expense.</p>}
          </>
        ) : (
          <>
            <Field label={`Quantity you counted (${item.unit})`}><input className="form-input" inputMode="decimal" value={v} autoFocus onChange={(e) => setV(e.target.value.replace(/[^0-9.]/g, ''))} /></Field>
            {v !== '' && <div className={diff === 0 ? 'mc-note' : diff < 0 ? 'mc-error' : 'mc-warn'}>{diff === 0 ? 'Matches the system.' : `${diff < 0 ? 'Missing' : 'Extra'} ${n3(Math.abs(diff))} ${item.unit}${costSlsh(item, rate) ? ` (worth ${sl(Math.round(Math.abs(diff) * (costSlsh(item, rate) as number)))})` : ''}.`}</div>}
            <Field label="Reason (required)"><input className="form-input" value={reason} onChange={(e) => setReason(e.target.value)} placeholder="e.g. evaporation, leak, counted wrong" /></Field>
          </>
        )}
      </div>
    </Modal>
  );
}
