import { useState } from 'react';
import { PackageSearch, Plus, RotateCcw, Tags, Trash2, Upload } from 'lucide-react';
import { costText, fromCents, get, money, num, patch, post, toCents, toCostCents } from '../api';
import { useAuth } from '../contexts/AuthContext';
import { useToast } from '../contexts/ToastContext';
import { Modal } from '../components/Modal';
import { StatusBadge } from '../components/StatusBadge';
import { Tabs } from '../components/Tabs';
import { CostInput, ErrorBox, Field, Money, MoneyInput, PageHeader, fmtTime, useLoad, useSubmit } from '../components/ui';
import { ItemPicture } from './RestaurantPage';
import { ProductCategories } from '../components/ExpenseCategories';
import { ProductBulkUpload } from '../components/ProductBulkUpload';
import { MenuBulkUpload } from '../components/MenuBulkUpload';
import { fmtWeight, isWeighted, packText, pricePerKg, quickQty, stockText } from '../components/weight';
import { expiryState, expiryText } from '../components/expiry';

/** Crop a photo to a square and shrink it to 320 px in the browser (WebP, or JPEG where WebP is not supported). */
function shrinkPicture(file: File): Promise<string> {
  return new Promise((resolve, reject) => {
    const img = new Image();
    img.onload = () => {
      const side = Math.min(img.width, img.height), size = Math.min(320, side);
      const c = document.createElement('canvas'); c.width = size; c.height = size;
      c.getContext('2d')!.drawImage(img, (img.width - side) / 2, (img.height - side) / 2, side, side, 0, 0, size, size);
      URL.revokeObjectURL(img.src);
      const webp = c.toDataURL('image/webp', 0.8);
      resolve(webp.startsWith('data:image/webp') ? webp : c.toDataURL('image/jpeg', 0.82));
    };
    img.onerror = () => reject(new Error('Could not read this picture'));
    img.src = URL.createObjectURL(file);
  });
}

const cap = (t: string) => t.charAt(0).toUpperCase() + t.slice(1);
const KIND_LABEL: Record<string, string> = { menu: 'Menu item', ingredient: 'Ingredient / kitchen stock', item: 'Product', fuel: 'Fuel type' };
/** Each catalog page shows one kind of item of one business. */
export type CatalogView = 'menu' | 'products' | 'fuels';
const VIEW: Record<CatalogView, { kind: string; title: string; add: string; unit: string; categoryHint: string | null }> = {
  menu: { kind: 'menu', title: 'Menu', add: 'Add dish or drink', unit: 'plate', categoryHint: 'e.g. Breakfast, Main dishes, Hot drinks, Juices' },
  products: { kind: 'item', title: 'Products & stock', add: 'Add product', unit: 'pcs', categoryHint: 'e.g. Rice & flour, Cooking oil, Soft drinks' },
  fuels: { kind: 'fuel', title: 'Fuel types & prices', add: 'Add fuel type', unit: 'L', categoryHint: null },
};
const MOVE_LABEL: Record<string, string> = {
  opening: 'Opening stock', purchase: 'Purchase', purchase_void: 'Purchase cancelled', sale: 'Sale', sale_void: 'Sale cancelled', sale_return: 'Customer return',
  usage: 'Kitchen usage', waste: 'Waste / damage', adjustment: 'Count correction', fuel_sale: 'Pump sales', fuel_sale_void: 'Pump sales cancelled', tank_dip: 'Tank dip variance',
};

export function StockPage({ view }: { view: CatalogView }) {
  const { business, can, today } = useAuth();
  const [expiringOnly, setExpiringOnly] = useState(false);
  const v = VIEW[view];
  const kind = v.kind;
  const menu = view === 'menu';   // the restaurant menu: no stock, just pictures and prices
  const [tab, setTab] = useState('products');
  const [search, setSearch] = useState('');
  const [showHidden, setShowHidden] = useState(false);
  const products = useLoad(() => get('/products', { business, stats: '1' }), [business]);
  const moves = useLoad(() => (tab === 'history' ? get('/stock/movements', { business }) : Promise.resolve(null)), [business, tab]);
  const [edit, setEdit] = useState<any>(null);
  const [adjust, setAdjust] = useState<any>(null);
  const [removing, setRemoving] = useState<any>(null);
  const [bulk, setBulk] = useState(false);
  const [showDeleted, setShowDeleted] = useState(false);
  // Deleted items (to restore) are only read when that list is open.
  const deleted = useLoad(() => (tab === 'deleted' || showDeleted ? get('/products', { business, deleted: '1' }) : Promise.resolve(null)), [business, tab, showDeleted]);
  const deletedRows = (deleted.data ?? []).filter((p: any) => p.kind === kind);
  const { run: runRestore, busy: restoring } = useSubmit();
  const restore = async (p: any) => {
    if (await runRestore(() => post(`/products/${p.id}/restore`, {}), `${p.name.replace(/ \(deleted [0-9a-f]{6}\)$/, "")} is back`)) { deleted.reload(); products.reload(); }
  };
  const deletedList = (
    <div className="table-wrap">
      <table>
        <thead><tr><th>Item</th><th className="num">Selling price</th><th>Deleted</th><th></th></tr></thead>
        <tbody>
          {deletedRows.map((p: any) => (
            <tr key={p.id}>
              <td><strong>{p.name.replace(/ \(deleted [0-9a-f]{6}\)$/, '')}</strong>{p.category && <div className="small muted">{p.category}</div>}</td>
              <td className="num">{money(p.sale_price)}</td>
              <td className="small">{fmtTime(p.deleted_at)}</td>
              <td style={{ textAlign: 'right' }}>{can('catalog') && <button type="button" className="btn btn-ghost btn-xs" disabled={restoring} onClick={() => restore(p)}><RotateCcw size={13} /> Restore</button>}</td>
            </tr>
          ))}
          {!deleted.loading && !deletedRows.length && <tr><td colSpan={4} className="muted">Nothing deleted. Items that were never sold or bought are removed completely when deleted, so they are not listed here.</td></tr>}
        </tbody>
      </table>
    </div>
  );

  const [cats, setCats] = useState(false);
  // Takeaway (Safari) charges are set in Settings, not listed with the menu.
  const all = (products.data ?? []).filter((p: any) => p.kind === kind && !String(p.sku ?? '').startsWith('SAFARI_'));
  // Category suggestions come only from this business's own items of this kind.
  const categories = [...new Set(all.map((p: any) => p.category).filter(Boolean))] as string[];
  const rows = all.filter((p: any) => (!menu || showHidden || p.active || search) && (!search || `${p.name} ${p.category} ${p.sku ?? ''}`.toLowerCase().includes(search.toLowerCase()))
    && (!expiringOnly || (p.stock_qty > 0 && ['expired', 'soon'].includes(expiryState(p.expiry_date, today) ?? ''))))
    .sort((a: any, b: any) => (expiringOnly ? String(a.expiry_date).localeCompare(String(b.expiry_date)) : 0));
  // Menu summary (last 30 days): what sells and what does not.
  const live = all.filter((p: any) => p.active);
  const best = [...live].sort((a: any, b: any) => b.sold_30d - a.sold_30d)[0];
  const unsold = live.filter((p: any) => !p.sold_30d).length;
  const hiddenCount = all.length - live.length;
  const revenue30 = live.reduce((s: number, p: any) => s + (p.revenue_30d ?? 0), 0);
  const value = rows.reduce((s: number, p: any) => s + (p.track_stock ? p.stock_value : 0), 0);
  const low = rows.filter((p: any) => p.active && p.track_stock && p.kind !== 'fuel' && (p.stock_qty <= 0 || p.stock_qty <= p.reorder_level)).length;
  // Expiry (store): expired or expiring within 30 days, still on the shelf.
  const expiring = all.filter((p: any) => p.active && p.stock_qty > 0 && ['expired', 'soon'].includes(expiryState(p.expiry_date, today) ?? ''));
  const expired = expiring.filter((p: any) => expiryState(p.expiry_date, today) === 'expired').length;

  return (
    <div className="module-page">
      <PageHeader icon={<PackageSearch size={22} />} title={v.title}
        subtitle={menu ? `${live.length} items on the menu${best?.sold_30d ? ` · best seller: ${best.name} (${num(best.sold_30d)} sold in 30 days)` : ''} · ${money(revenue30)} sold in 30 days${unsold ? ` · ${unsold} not sold at all` : ''}` : `Stock value ${money(value)} at cost · ${low} items low or out of stock${expiring.length ? ` · ${expired ? `${expired} expired · ` : ''}${expiring.length - expired} expiring within 30 days` : ''}`}
        actions={can('catalog') && <div className="row">
          {(view === 'products' || view === 'menu') && <button type="button" className="btn btn-secondary" onClick={() => setCats(true)}><Tags size={16} /> Categories</button>}
          {(view === 'products' || view === 'menu') && <button type="button" className="btn btn-secondary" onClick={() => setBulk(true)}><Upload size={16} /> {menu ? 'Bulk menu import' : 'Bulk upload'}</button>}
          <button type="button" className="btn btn-primary" onClick={() => setEdit({})}><Plus size={16} /> {v.add}</button>
        </div>} />
      <div className="panel">
        {!menu && <Tabs tabs={[{ key: 'products', label: 'Items' }, { key: 'history', label: 'Stock history' }, ...(can('catalog') ? [{ key: 'deleted', label: 'Deleted' }] : [])]} activeTab={tab} onTabChange={setTab} />}
        <ErrorBox error={products.error} />
        {tab === 'deleted' ? deletedList : tab === 'products' ? (
          <>
            <div className="row" style={{ marginBottom: 12 }}>
              <input className="form-input" style={{ maxWidth: menu ? 260 : 300 }} placeholder={menu ? 'Search name or category' : 'Search'} value={search} onChange={(e) => setSearch(e.target.value)} />
              {menu && hiddenCount > 0 && <label className="row small"><input type="checkbox" checked={showHidden} onChange={(e) => setShowHidden(e.target.checked)} /> Show hidden items ({hiddenCount})</label>}
              {menu && can('catalog') && <button type="button" className="btn btn-ghost btn-xs" onClick={() => setShowDeleted((x) => !x)}>{showDeleted ? 'Hide deleted' : 'Deleted items'}</button>}
              {!menu && (expiring.length > 0 || expiringOnly) && <button type="button" className={`btn btn-xs ${expiringOnly ? 'btn-primary' : 'btn-ghost btn-danger-text'}`} onClick={() => setExpiringOnly((x) => !x)}>
                {expiringOnly ? 'Show all products' : `Expired / expiring soon (${expiring.length})`}</button>}
            </div>
            {kind === 'fuel' && <div className="mc-note" style={{ marginBottom: 12 }}>Fuel stock is kept per tank: record deliveries in Deliveries and tank dips in Pumps &amp; Shifts. Change the price per litre here.</div>}
            <div className="table-wrap">
              <table>
                {menu ? (
                  <>
                    <thead><tr><th>Item</th><th>Category</th><th className="num">Price</th><th className="num">Sold 30 days</th><th className="num">Sales 30 days</th><th>Last sold</th><th>Status</th><th></th></tr></thead>
                    <tbody>
                      {rows.map((p: any) => (
                        <tr key={p.id} style={{ opacity: p.active ? 1 : 0.5 }}>
                          <td><div className="row" style={{ flexWrap: 'nowrap', gap: 10 }}><ItemPicture item={p} size={40} />
                            <div><strong>{p.name}</strong></div></div></td>
                          <td className="small">{p.category || <span className="muted">—</span>}</td>
                          <td className="num">{p.price_slsh ? <><strong>{Number(p.price_slsh).toLocaleString('en-US')} SLSH</strong><div className="small muted">{money(p.sale_price)}</div></> : money(p.sale_price)}</td>
                          <td className="num">{num(p.sold_30d)}</td>
                          <td className="num">{p.revenue_30d ? money(p.revenue_30d) : <span className="muted">—</span>}</td>
                          <td className="small">{p.last_sold ?? <span className="muted">not in 30 days</span>}</td>
                          <td>{!p.active ? <StatusBadge label="Hidden" /> : p.sold_30d ? <StatusBadge label="On menu" tone="green" /> : <StatusBadge label="Not selling" tone="yellow" />}</td>
                          <td style={{ textAlign: 'right' }}>{can('catalog') && <div className="row" style={{ justifyContent: 'flex-end', flexWrap: 'nowrap' }}>
                            <button type="button" className="btn btn-ghost btn-xs" onClick={() => setEdit(p)}>Edit</button>
                            <button type="button" className="btn btn-ghost btn-xs btn-danger-text" onClick={() => setRemoving(p)} aria-label={`Delete ${p.name}`}><Trash2 size={13} /> Delete</button>
                          </div>}</td>
                        </tr>
                      ))}
                      {!products.loading && !rows.length && <tr><td colSpan={8} className="muted">{search ? 'Nothing matches.' : 'No items yet. Add your dishes and drinks with a picture and price.'}</td></tr>}
                    </tbody>
                  </>
                ) : (<>
                <thead><tr><th>Item</th>{view !== 'products' && <th>Type</th>}<th className="num">Selling price</th><th className="num">In stock</th><th className="num">Avg cost</th><th className="num">Stock value</th><th className="num">Sold 30 days</th><th></th></tr></thead>
                <tbody>
                  {rows.map((p: any) => {
                    const isLow = p.track_stock && p.kind !== 'fuel' && (p.stock_qty <= 0 || p.stock_qty <= p.reorder_level);
                    return (
                      <tr key={p.id} style={{ opacity: p.active ? 1 : 0.5 }}>
                        <td><strong>{p.name}</strong>{!p.active && <span className="small muted"> (hidden)</span>}{p.category && <div className="small muted">{p.category}</div>}
                          {p.wholesale ? <div className="small muted">Whole {p.unit} only</div> : null}
                          {p.multi_price && !isWeighted(p) ? <div className="small muted">{[p.sale_price > 0 && `${money(p.sale_price)} each`, p.half_price && p.offer_units && `${num(p.offer_units)} for ${money(p.half_price)}`, p.pack_price && `${p.pack_name} of ${num(p.pack_units)} ${money(p.pack_price)}`].filter(Boolean).join(' · ')}</div> : null}
                          {p.multi_price && isWeighted(p) ? <div className="small muted">{[p.sale_price > 0 && `${money(p.sale_price)} / ${p.unit}`, p.half_price && `half ${p.pack_name} ${money(p.half_price)}`, p.pack_price && `${p.pack_name} ${money(p.pack_price)}`].filter(Boolean).join(' · ')}</div> : null}
                          {isWeighted(p) && <div className="small muted">Sold by weight · 1 {p.unit} = {fmtWeight(p.unit_grams)}{packText(p) ? ` · ${packText(p)}` : ''}</div>}
                          {p.expiry_date && <div className="small" style={{ marginTop: 2 }}>{(() => {
                            const st = expiryState(p.expiry_date, today);
                            return st === 'expired' || st === 'soon'
                              ? <StatusBadge label={expiryText(p.expiry_date, today)} tone={st === 'expired' ? 'red' : 'yellow'} />
                              : <span className="muted">{expiryText(p.expiry_date, today)}</span>;
                          })()}</div>}</td>
                        {view !== 'products' && <td className="small">{KIND_LABEL[p.kind]}</td>}
                        <td className="num">{p.kind === 'ingredient' ? '—' : money(p.sale_price)}{p.kind === 'fuel' && ' /L'}{isWeighted(p) && <div className="small muted">per {p.unit} · {money(pricePerKg(p, p.sale_price) ?? 0)}/kg</div>}</td>
                        <td className="num">{p.track_stock ? <>{num(p.stock_qty)} {p.unit} {isLow && <StatusBadge label={p.stock_qty <= 0 ? 'Out' : 'Low'} tone={p.stock_qty <= 0 ? 'red' : 'yellow'} />}{isWeighted(p) && <div className="small muted">{stockText(p).split(' · ').slice(1).join(' · ')}</div>}</>
                          : <span className="muted">not tracked</span>}</td>
                        <td className="num">{p.track_stock ? <>{money(Math.round(p.avg_cost))}{isWeighted(p) && <div className="small muted">per {p.unit}</div>}</> : '—'}</td>
                        <td className="num">{p.track_stock ? <Money c={p.stock_value} /> : '—'}</td>
                        <td className="num">{p.kind === 'ingredient' || p.kind === 'fuel' ? '—' : num(p.sold_30d)}</td>
                        <td>
                          <div className="row" style={{ justifyContent: 'flex-end', flexWrap: 'nowrap' }}>
                            {p.track_stock && p.kind !== 'fuel' && (can('stock') || can('catalog')) && p.active ? (
                              <button type="button" className="btn btn-ghost btn-xs" onClick={() => setAdjust(p)}>{p.kind === 'ingredient' ? 'Use / waste' : 'Waste / count'}</button>
                            ) : null}
                            {can('catalog') && <button type="button" className="btn btn-ghost btn-xs" onClick={() => setEdit(p)}>Edit</button>}
                            {can('catalog') && p.kind !== 'fuel' && <button type="button" className="btn btn-ghost btn-xs btn-danger-text" onClick={() => setRemoving(p)} aria-label={`Delete ${p.name}`}><Trash2 size={13} /> Delete</button>}
                          </div>
                        </td>
                      </tr>
                    );
                  })}
                  {!products.loading && !rows.length && <tr><td colSpan={8} className="muted">No items yet.</td></tr>}
                </tbody>
                </>)}
              </table>
            </div>
            {menu && showDeleted && <div style={{ marginTop: 16 }}><h3 style={{ fontSize: 15, margin: '0 0 8px' }}>Deleted items</h3>{deletedList}</div>}
          </>
        ) : (
          <div className="table-wrap">
            <table>
              <thead><tr><th>When</th><th>Item</th><th>What</th><th className="num">Qty</th><th className="num">Value</th><th>Reason</th><th>By</th></tr></thead>
              <tbody>
                {(moves.data ?? []).map((m: any) => (
                  <tr key={m.id}>
                    <td className="small">{m.entry_date}<div className="muted">{fmtTime(m.created_at)}</div></td>
                    <td>{m.product_name}{m.tank_name && <div className="small muted">{m.tank_name}</div>}</td>
                    <td>{MOVE_LABEL[m.type] ?? m.type}</td>
                    <td className="num" style={{ color: m.qty < 0 ? '#b91c1c' : '#15803d' }}>{m.qty > 0 ? '+' : ''}{num(m.qty)} {m.unit}</td>
                    <td className="num"><Money c={m.value} /></td>
                    <td className="small">{m.reason}</td>
                    <td className="small muted">{m.created_by_name}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </div>

      {cats && <Modal open onClose={() => setCats(false)} title={menu ? 'Menu categories' : 'Product categories'} width="md"
        footer={<button type="button" className="btn btn-primary" onClick={() => setCats(false)}>Done</button>}>
        <ProductCategories business={business!} menu={menu} />
      </Modal>}
      {edit && <ProductModal product={edit} view={view} categories={categories} onClose={() => setEdit(null)} onDone={() => { setEdit(null); products.reload(); }} />}
      {removing && <DeleteProductModal product={removing} onClose={() => setRemoving(null)} onDone={() => { setRemoving(null); products.reload(); deleted.reload(); moves.reload(); }} />}
      {bulk && (menu
        ? <MenuBulkUpload onMenu={all.map((p: any) => p.name)} onClose={() => setBulk(false)} onSaved={() => products.reload()} />
        : <ProductBulkUpload existing={all.map((p: any) => p.name)} onClose={() => setBulk(false)} onSaved={() => { products.reload(); moves.reload(); }} />)}
      {adjust && <AdjustModal product={adjust} onClose={() => setAdjust(null)} onDone={() => { setAdjust(null); products.reload(); moves.reload(); }} />}
    </div>
  );
}

export function ProductModal({ product, view, categories, onClose, onDone }: { product: any; view: CatalogView; categories: string[]; onClose: () => void; onDone: () => void }) {
  const { business, today } = useAuth();
  const { addToast } = useToast();
  const v = VIEW[view];
  const isNew = !product.id;
  // Categories are registered first (Categories button) and chosen here — never typed.
  const menuRates = useLoad(() => (view === 'menu' ? get('/rates', { business: 'restaurant' }) : Promise.resolve(null)), [view]);
  const menuRate: number | null = menuRates.data?.current?.rate ?? null;
  const registered = useLoad(() => (view === 'fuels' ? Promise.resolve([]) : get('/product-categories', { business })), [business, view]);
  const catOptions = [...new Set([...(registered.data ?? []).filter((c: any) => c.active).map((c: any) => c.name), ...(product.category ? [product.category] : [])])] as string[];
  const [f, setF] = useState({
    name: product.name ?? '', category: product.category ?? '', kind: product.kind ?? v.kind, unit: product.unit ?? v.unit,
    sku: product.sku ?? '', salePrice: product.sale_price !== undefined ? fromCents(product.sale_price) : '', trackStock: product.track_stock ?? (v.kind === 'menu' ? 0 : 1),
    reorderLevel: String(product.reorder_level ?? ''), openingQty: '', openingCost: '', priceReason: '', active: product.active ?? 1,
    expiryDate: product.expiry_date ?? '',
    priceSlsh: product.price_slsh ? Number(product.price_slsh).toLocaleString('en-US') : '',
    wholesale: Boolean(product.wholesale),
    // Several prices (only those filled in are sold): retail = salePrice (per unit), half pack, whole pack.
    // Stock shown (and changeable) when editing: in whole packs for products with a pack (sacks), else in its unit.
    stockQty: product.id && product.track_stock ? String(Math.round((isWeighted(product) && product.pack_units > 0 ? product.stock_qty / product.pack_units : product.stock_qty) * 1000) / 1000) : '',
    stockReason: '',
    // Sold as one item (soap…): retail and wholesale price, each per piece.
    pieces: Boolean(product.multi_price) && !isWeighted(product),
    // Offer (e.g. 6 for $5) and wholesale pack (e.g. carton of 24) for goods sold as one item.
    offerQty: product.offer_units ? String(product.offer_units) : '6', offerPrice: !isWeighted(product) && product.half_price ? fromCents(product.half_price) : '',
    pieceUnit: !isWeighted(product) && product.unit && !['nus-rodol', 'kg'].includes(product.unit) ? product.unit : 'pcs',
    piecePack: !isWeighted(product) && product.pack_name && product.pack_name !== product.unit ? product.pack_name : 'carton',
    piecePackQty: !isWeighted(product) && product.pack_units > 1 ? String(product.pack_units) : '24',
    // Cost price: per sack for products with a sack, else per unit (what was paid, on average).
    costPrice: product.id ? costText((product.avg_cost ?? 0) * (isWeighted(product) && product.pack_units > 0 ? product.pack_units : 1)) : '',
    halfPrice: product.half_price ? fromCents(product.half_price) : '', packPrice: product.pack_price ? fromCents(product.pack_price)
      // A product set up before the three prices sold its whole pack at retail × pack size: keep that price, not lose it.
      : isWeighted(product) && !product.multi_price && product.pack_units > 0 ? fromCents(Math.round(product.pack_units * product.sale_price)) : '',
  });
  const set = (k: string, v: unknown) => setF((x) => ({ ...x, [k]: v }));
  // Sold by weight (any product): the selling unit, the supplier's pack and the till's quick buttons.
  const [w, setW] = useState({
    on: isWeighted(product), unit: isWeighted(product) ? product.unit : 'nus-rodol', grams: String(product.unit_grams ?? 250),
    packName: product.pack_name ?? 'haaf', packKg: product.pack_units && product.unit_grams ? String(Math.round(product.pack_units * product.unit_grams) / 1000) : '25',
    quick: product.quick_qty ? String(product.quick_qty).split(',').join(', ') : '1, 2, 3, 4', packs: '', packCost: '', stockIs: '',
  });
  const setWv = (k: string, v: unknown) => setW((x) => ({ ...x, [k]: v }));
  const grams = Number(w.grams) || 0;
  const packUnits = grams > 0 && Number(w.packKg) > 0 ? (Number(w.packKg) * 1000) / grams : 0;
  const quickList = w.quick.split(/[\s,;]+/).map(Number).filter((n) => n > 0);
  const wUnitCost = packUnits ? toCostCents(w.packCost) / packUnits : toCostCents(f.openingCost);
  const wUnits = packUnits ? (Number(w.packs) || 0) * packUnits : Number(f.openingQty) || 0;
  // An existing product with stock being switched to "sold by weight": what is that stock counted in?
  const switching = !isNew && w.on && !f.wholesale && !isWeighted(product) && Boolean(product.track_stock) && Number(product.stock_qty) !== 0;
  const prices = useLoad(() => (isNew ? Promise.resolve([]) : get(`/products/${product.id}/prices`)), [product.id]);
  const { run, busy } = useSubmit();
  const priceChanged = !isNew && toCents(f.salePrice) !== product.sale_price;
  const byPackStock = isWeighted(product) && product.pack_units > 0;
  const newStock = Math.round((Number(f.stockQty) || 0) * (byPackStock ? product.pack_units : 1) * 1000) / 1000;
  const newCost = toCostCents(f.costPrice) / (byPackStock ? product.pack_units : 1);
  // Changed only when the typed cost differs from what is kept (compared with all its digits).
  const costChanged = !isNew && Boolean(product.track_stock) && f.costPrice.trim() !== '' && f.costPrice !== costText((product.avg_cost ?? 0) * (byPackStock ? product.pack_units : 1))
    && Math.abs(toCostCents(f.costPrice) - (product.avg_cost ?? 0) * (byPackStock ? product.pack_units : 1)) > 1e-9;
  const stockChanged = !isNew && Boolean(product.track_stock) && f.stockQty.trim() !== '' && Math.abs(newStock - Number(product.stock_qty)) > 0.0005;
  const tracked = f.kind !== 'menu';   // restaurant menu items are not stock-counted

  const save = async () => {
    const body = {
      business, name: f.name, category: f.category, kind: f.kind, unit: f.unit, sku: f.sku, salePrice: toCents(f.salePrice),
      ...(f.kind === 'menu' ? { priceSlsh: f.priceSlsh.replace(/,/g, '') || null } : {}),
      ...(costChanged ? { costPrice: toCostCents(f.costPrice), costPer: byPackStock ? 'pack' : 'unit' } : {}),
      trackStock: f.kind !== 'menu', reorderLevel: Number(f.reorderLevel) || 0, active: Boolean(f.active),
      openingQty: Number(f.openingQty) || 0, openingCost: toCostCents(f.openingCost), priceReason: f.priceReason,
      ...(view === 'products' ? {
        expiryDate: f.expiryDate || null,
        wholesale: f.wholesale,
        multiPrice: (w.on || f.pieces) && !f.wholesale,
        ...(w.on && !f.wholesale ? { halfPrice: toCents(f.halfPrice), packPrice: toCents(f.packPrice) } : {}),
        ...(f.pieces && !w.on && !f.wholesale ? { pieces: true, unit: f.pieceUnit.trim() || 'pcs', offerQty: Number(f.offerQty) || 0, offerPrice: toCents(f.offerPrice),
          packName: f.piecePack.trim() || 'carton', packQty: Number(f.piecePackQty) || 0, packPrice: toCents(f.packPrice) } : {}),
        // Wholesale on a product sold by weight: back to whole packs (its stock too, same value).
        ...(f.wholesale && isWeighted(product) ? { stockBack: 'packs' } : {}),
        weight: w.on && !f.wholesale ? { unit: w.unit.trim(), grams, packName: w.packName.trim(), packKg: Number(w.packKg) > 0 ? Number(w.packKg) : null, quick: quickList } : (isWeighted(product) ? null : undefined),
        ...(isNew && w.on && !f.wholesale && packUnits ? { openingPacks: Number(w.packs) || 0, packCost: toCostCents(w.packCost) } : {}),
        ...(switching ? { stockIs: w.stockIs } : {}),
      } : {}),
    };
    const r = await run(async (key) => {
      const saved = await (isNew ? post('/products', body, key) : patch(`/products/${product.id}`, body));
      // Quantity changed in the edit window: recorded as a stock count correction (with the reason), like Waste / count.
      if (stockChanged) {
        await post('/stock/adjust', { product: product.id, type: 'adjustment', countedQty: newStock, reason: f.stockReason.trim() || 'Quantity corrected in Edit product', date: today }, `${key}-stock`);
      }
      if (picture !== undefined) await post(`/products/${saved.id}/image`, { data: picture });
      return saved;
    }, 'Saved');
    if (r) onDone();
  };
  // undefined = unchanged, null = remove, string = new picture (data URL)
  const [picture, setPicture] = useState<string | null | undefined>(undefined);
  const showPictures = v.kind === 'menu';
  // Store products are kept short: name, cost, selling price, quantity (unit, code, category and the
  // low-stock level keep their defaults / existing values).
  const simple = view === 'products';

  return (
    <Modal open onClose={onClose} title={isNew ? v.add : `Edit ${product.name}`} width="md"
      footer={<><button type="button" className="btn btn-secondary" onClick={onClose}>Cancel</button>
        <button type="button" className="btn btn-primary" disabled={busy || !f.name.trim() || (w.on && !f.wholesale && (!w.unit.trim() || !(grams > 0) || !quickList.length || !(toCents(f.salePrice) > 0 || toCents(f.halfPrice) > 0 || toCents(f.packPrice) > 0))) || (switching && !w.stockIs) || (f.wholesale && !f.unit.trim()) || (f.pieces && !w.on && (!(toCents(f.salePrice) > 0 || toCents(f.offerPrice) > 0 || toCents(f.packPrice) > 0)
          || (toCents(f.offerPrice) > 0 && !(Number(f.offerQty) >= 1)) || (toCents(f.packPrice) > 0 && !(Number(f.piecePackQty) >= 1))))} onClick={save}>Save</button></>}>
      {simple ? (
      <div className="form-stack">
        <div className="form-row">
          <Field label="Product name"><input className="form-input" value={f.name} onChange={(e) => set('name', e.target.value)} autoFocus placeholder="e.g. Rice 25kg" /></Field>
          <Field label="Category" hint={!catOptions.length ? 'Add categories with the Categories button first.' : undefined}>
            <select className="form-select" value={f.category} onChange={(e) => set('category', e.target.value)}>
              <option value="">— No category —</option>
              {catOptions.map((c) => <option key={c} value={c}>{c}</option>)}
            </select>
          </Field>
        </div>
        {!isNew && Boolean(product.track_stock) && (
          <div className="form-row">
            <Field label={byPackStock ? `${cap(product.pack_name || 'pack')}s in stock` : `Quantity in stock (${product.unit})`}>
              <input className="form-input" inputMode="decimal" value={f.stockQty} onChange={(e) => set('stockQty', e.target.value.replace(/[^0-9.]/g, ''))} />
              <span className="small muted">Now: {stockText(product)}{stockChanged ? ` → ${num(newStock)} ${product.unit}` : ''}</span>
            </Field>
            <Field label={byPackStock ? `Cost price per ${product.pack_name || 'pack'}` : 'Cost price (each)'}>
              <CostInput value={f.costPrice} onChange={(v) => set('costPrice', v)} />
              {toCents(f.salePrice) > 0 && !byPackStock && <span className="small muted">Profit {money(Math.round(toCents(f.salePrice) - toCostCents(f.costPrice)))} each</span>}
            </Field>
          </div>
        )}
        {!isNew && Boolean(product.track_stock) && stockChanged && (
          <div className="form-row">
            {stockChanged && <Field label="Why is it changing?"><input className="form-input" value={f.stockReason} onChange={(e) => set('stockReason', e.target.value)} placeholder="e.g. counted the shelf" /></Field>}
          </div>
        )}
        {stockChanged && <div className="mc-note">Saved as a stock count correction ({newStock > Number(product.stock_qty) ? 'more' : 'less'} by {num(Math.abs(newStock - Number(product.stock_qty)))} {product.unit}, at cost). New goods bought from a supplier go in Purchases.</div>}
        <label className="choice"><input type="checkbox" checked={w.on && !f.wholesale} onChange={(e) => { setWv('on', e.target.checked); if (e.target.checked) setF((x) => ({ ...x, wholesale: false, pieces: false })); }} />
          <span><strong>Has retail (several prices)</strong><span className="small muted"> — rice, sugar, flour… sold in small amounts (250 g, 500 g, 750 g, 1 kg), by the half sack and by the whole sack, each at its own price</span></span></label>
        <label className="choice"><input type="checkbox" checked={f.pieces && !w.on} onChange={(e) => { const on = e.target.checked; setF((x) => ({ ...x, pieces: on, wholesale: on ? false : x.wholesale })); if (on) setWv('on', false); }} />
          <span><strong>Sold as one item (several prices)</strong><span className="small muted"> — coca-cola, soap, oil… sold by the piece, as an offer (6 for $5) and by the carton, each at its own price</span></span></label>
        {f.pieces && !w.on && (
          <div className="weight-box form-stack">
            <div className="form-row">
              <Field label="One item is"><input className="form-input" value={f.pieceUnit} onChange={(e) => set('pieceUnit', e.target.value)} placeholder="pcs" /></Field>
              <Field label={`Offer: how many ${f.pieceUnit || 'pcs'}`}><input className="form-input" inputMode="numeric" value={f.offerQty} onChange={(e) => set('offerQty', e.target.value.replace(/[^0-9]/g, ''))} placeholder="6" /></Field>
            </div>
            <div className="form-row">
              <Field label="Wholesale pack"><input className="form-input" value={f.piecePack} onChange={(e) => set('piecePack', e.target.value)} placeholder="carton" /></Field>
              <Field label={`${f.piecePack || 'Pack'}: how many ${f.pieceUnit || 'pcs'}`}><input className="form-input" inputMode="numeric" value={f.piecePackQty} onChange={(e) => set('piecePackQty', e.target.value.replace(/[^0-9]/g, ''))} placeholder="24" /></Field>
            </div>
            <div className="small muted">Prices — fill only the ones you sell. Each is its own price (an offer is not a discount; stock goes down by the pieces sold).</div>
            <div className="price-3">
              <Field label={`Retail · 1 ${f.pieceUnit || 'pcs'}`}><MoneyInput value={f.salePrice} onChange={(v) => set('salePrice', v)} /></Field>
              <Field label={`Offer · ${f.offerQty || '?'} ${f.pieceUnit || 'pcs'}`}><MoneyInput value={f.offerPrice} onChange={(v) => set('offerPrice', v)} /></Field>
              <Field label={`Wholesale · 1 ${f.piecePack || 'pack'} (${f.piecePackQty || '?'} ${f.pieceUnit || 'pcs'})`}><MoneyInput value={f.packPrice} onChange={(v) => set('packPrice', v)} /></Field>
            </div>
            {toCents(f.salePrice) > 0 && <div className="small muted">At the till: 1 = {money(toCents(f.salePrice))} · 2 = {money(2 * toCents(f.salePrice))} · 4 = {money(4 * toCents(f.salePrice))}{toCents(f.offerPrice) > 0 ? ` · offer ${f.offerQty} for ${money(toCents(f.offerPrice))}` : ''}{toCents(f.packPrice) > 0 ? ` · ${f.piecePack} of ${f.piecePackQty} for ${money(toCents(f.packPrice))}` : ''}</div>}
          </div>
        )}
        {Boolean(product.wholesale) && (
          // Older setting kept for products that had it: whole units only.
          <label className="choice"><input type="checkbox" checked={f.wholesale} onChange={(e) => set('wholesale', e.target.checked)} />
            <span><strong>Whole {f.unit || 'units'} only</strong><span className="small muted"> — untick to use the prices above instead</span></span></label>
        )}
        {w.on && !f.wholesale && (
          <div className="weight-box form-stack">
            <div className="form-row">
              <Field label="Small unit"><input className="form-input" value={w.unit} onChange={(e) => setWv('unit', e.target.value)} placeholder="nus-rodol" /></Field>
              <Field label="Its weight (grams)"><input className="form-input" inputMode="decimal" value={w.grams} onChange={(e) => setWv('grams', e.target.value.replace(/[^0-9.]/g, ''))} placeholder="250" /></Field>
            </div>
            <div className="form-row">
              <Field label="Whole pack"><input className="form-input" value={w.packName} onChange={(e) => setWv('packName', e.target.value)} placeholder="sack" /></Field>
              <Field label="Whole pack size (kg)"><input className="form-input" inputMode="decimal" value={w.packKg} onChange={(e) => setWv('packKg', e.target.value.replace(/[^0-9.]/g, ''))} placeholder="50" /></Field>
            </div>
            <div className="small muted">Prices — fill only the ones you sell. Each is its own price (none is worked out from another).</div>
            <div className="price-3">
              <Field label={`Retail · 1 ${w.unit || 'unit'} (${fmtWeight(grams || 0)})`}><MoneyInput value={f.salePrice} onChange={(v) => set('salePrice', v)} /></Field>
              <Field label={`Half ${w.packName || 'pack'}${Number(w.packKg) > 0 ? ` (${num(Number(w.packKg) / 2)} kg)` : ''}`}><MoneyInput value={f.halfPrice} onChange={(v) => set('halfPrice', v)} /></Field>
              <Field label={`Wholesale · whole ${w.packName || 'pack'}${Number(w.packKg) > 0 ? ` (${num(Number(w.packKg))} kg)` : ''}`}><MoneyInput value={f.packPrice} onChange={(v) => set('packPrice', v)} /></Field>
            </div>
            {toCents(f.salePrice) > 0 && grams > 0 && <div className="small muted">Retail at the till: 1× {money(toCents(f.salePrice))} · 2× {money(2 * toCents(f.salePrice))} · 3× {money(3 * toCents(f.salePrice))} · 1 kg {money(Math.round((toCents(f.salePrice) * 1000) / grams))}</div>}
            {(toCents(f.halfPrice) > 0 || toCents(f.packPrice) > 0) && !(packUnits > 0) && <div className="mc-warn">Give the whole pack size (kg) for the half and wholesale prices.</div>}
          </div>
        )}
        {switching && (
          <div className="form-stack">
            <div className="mc-warn">{product.name} has <strong>{num(product.stock_qty)} {product.unit}</strong> in stock. What are they?</div>
            {packUnits > 0 && (
              <label className="choice"><input type="radio" name="stockIs" checked={w.stockIs === 'packs'} onChange={() => setWv('stockIs', 'packs')} />
                <span><strong>{num(product.stock_qty)} {w.packName || 'pack'}s</strong><span className="small muted"> — becomes {num(Number(product.stock_qty) * packUnits)} {w.unit} ({fmtWeight(Number(product.stock_qty) * packUnits * grams)}); cost {money(Math.round(product.avg_cost))} per {w.packName || 'pack'} becomes {money(Math.round(product.avg_cost / packUnits))} per {w.unit}. Same value.</span></span></label>
            )}
            <label className="choice"><input type="radio" name="stockIs" checked={w.stockIs === 'units'} onChange={() => setWv('stockIs', 'units')} />
              <span><strong>{num(product.stock_qty)} {w.unit || 'units'}</strong><span className="small muted"> — already counted in {w.unit || 'selling units'}; nothing changes.</span></span></label>
            <div className="mc-note">The retail price above is now <strong>per {w.unit || 'unit'}</strong>{toCents(f.salePrice) ? ` (it was ${money(product.sale_price)} per ${product.unit})` : ''} — change it if needed.</div>
          </div>
        )}
        {isNew && w.on && !f.wholesale && packUnits > 0 ? (
          <>
            <div className="form-row">
              <Field label={`Cost of one ${w.packName || 'pack'} (what you paid)`}><CostInput value={w.packCost} onChange={(v) => setWv('packCost', v)} /></Field>
              <Field label={`${cap(w.packName || 'pack')}s in stock now`}><input className="form-input" inputMode="decimal" value={w.packs} onChange={(e) => setWv('packs', e.target.value.replace(/[^0-9.]/g, ''))} placeholder="0" /></Field>
            </div>
          </>
        ) : isNew ? (
          <>
            <div className="form-row">
              <Field label={f.wholesale ? `Cost price per ${f.unit || 'unit'}` : w.on ? `Cost price per ${w.unit || 'unit'}` : 'Cost price (what you paid, each)'}><CostInput value={f.openingCost} onChange={(v) => set('openingCost', v)} /></Field>
              {!(w.on && !f.wholesale) && !f.pieces && <Field label={f.wholesale ? `Wholesale price per ${f.unit || 'unit'}` : 'Selling price (each)'}><MoneyInput value={f.salePrice} onChange={(v) => set('salePrice', v)} /></Field>}
            </div>
            <Field label={f.wholesale ? `${cap(f.unit || 'unit')}s in stock now (whole)` : w.on ? `${cap(w.unit || 'unit')}s in stock now` : 'Quantity in stock now'}><input className="form-input" inputMode={f.wholesale ? 'numeric' : 'decimal'} value={f.openingQty} onChange={(e) => set('openingQty', f.wholesale ? e.target.value.replace(/[^0-9]/g, '') : e.target.value)} placeholder="0" /></Field>
          </>
        ) : !(w.on && !f.wholesale) && !f.pieces ? (
          <Field label={f.wholesale ? `Price per ${f.unit || 'unit'}` : 'Selling price (each)'}><MoneyInput value={f.salePrice} onChange={(v) => set('salePrice', v)} /></Field>
        ) : null}
        {isNew && w.on && !f.wholesale && grams > 0 && (wUnitCost > 0 || toCents(f.salePrice) > 0) && (
          <div className={toCents(f.salePrice) && toCents(f.salePrice) < wUnitCost ? 'mc-warn' : 'mc-note'}>
            {wUnitCost > 0 && <>Cost per {w.unit}: <strong>{money(Math.round(wUnitCost))}</strong>{packUnits ? <> ({money(Math.round(toCostCents(w.packCost)))} ÷ {num(packUnits)})</> : null}. </>}
            {toCents(f.salePrice) > 0 && <>Selling {money(toCents(f.salePrice))} per {w.unit} = {money(Math.round((toCents(f.salePrice) * 1000) / grams))} per kg. </>}
            {wUnitCost > 0 && toCents(f.salePrice) > 0 && <>Profit {money(Math.round(toCents(f.salePrice) - wUnitCost))} per {w.unit}{toCents(f.salePrice) < wUnitCost ? ' — selling below cost' : ''}. </>}
            {wUnits > 0 && <>In stock: {num(wUnits)} {w.unit} ({fmtWeight(wUnits * grams)}).</>}
          </div>
        )}
        {isNew && (!w.on || f.wholesale) && toCents(f.salePrice) > 0 && toCostCents(f.openingCost) > 0 && (
          <div className={toCents(f.salePrice) < toCostCents(f.openingCost) ? 'mc-warn' : 'mc-note'}>Profit per item {money(Math.round(toCents(f.salePrice) - toCostCents(f.openingCost)))}{toCents(f.salePrice) < toCostCents(f.openingCost) ? ' — selling below cost' : ''}</div>
        )}
        <Field label="Expiry date (optional)">
          <input type="date" className="form-input" value={f.expiryDate} onChange={(e) => set('expiryDate', e.target.value)} />
          <span className="small muted">{f.expiryDate ? expiryText(f.expiryDate, today) : 'For food, medicine, drinks… — warned 30 days before. Purchases can update it.'}</span>
        </Field>
        {costChanged && Number(product.stock_qty) > 0 && <div className="mc-note">The {num(Number(product.stock_qty))} {product.unit} in stock will be worth {money(Math.round(Number(product.stock_qty) * newCost))} at the new cost.</div>}
        {priceChanged && <Field label="Why is the price changing? (optional)"><input className="form-input" value={f.priceReason} onChange={(e) => set('priceReason', e.target.value)} /></Field>}
        {!isNew && <label className="row"><input type="checkbox" checked={Boolean(f.active)} onChange={(e) => set('active', e.target.checked ? 1 : 0)} /> Active (uncheck to hide from selling)</label>}
      </div>
      ) : (
      <div className="form-stack">
        <div className={v.categoryHint ? 'form-row' : ''}>
          <Field label={view === 'fuels' ? 'Fuel name (e.g. Diesel, Petrol)' : 'Name'}><input className="form-input" value={f.name} onChange={(e) => set('name', e.target.value)} autoFocus /></Field>
          {v.categoryHint && (
            <Field label="Category" hint={!catOptions.length ? 'No categories yet — add them with the Categories button.' : undefined}>
              <select className="form-select" value={f.category} onChange={(e) => set('category', e.target.value)}>
                <option value="">— No category —</option>
                {catOptions.map((c) => <option key={c} value={c}>{c}</option>)}
              </select>
            </Field>
          )}
        </div>
        {f.kind === 'menu' && (
          // Restaurant: the price in Shillings first; the dollar price follows it at the restaurant's rate.
          <div className="form-row">
            <Field label="Price (SLSH)" hint={menuRate ? `≈ ${money(Math.round(((Number(f.priceSlsh.replace(/,/g, '')) || 0) / menuRate) * 100))} at ${menuRate.toLocaleString('en-US')} per $1` : 'Set the restaurant exchange rate in Settings to sell in Shillings'}>
              <input className="form-input" inputMode="numeric" value={f.priceSlsh} placeholder="e.g. 5,000"
                onChange={(e) => { const d = e.target.value.replace(/[^0-9]/g, ''); const v = d ? Number(d).toLocaleString('en-US') : ''; setF((x) => ({ ...x, priceSlsh: v, salePrice: menuRate && d ? fromCents(Math.round((Number(d) / menuRate) * 100)) : x.salePrice })); }} />
            </Field>
            <Field label="Price (USD)" hint="Worked out from the Shilling price; only needed without one"><MoneyInput value={f.salePrice} onChange={(v) => set('salePrice', v)} /></Field>
          </div>
        )}
        <div className="form-row-3">
          {f.kind !== 'ingredient' && f.kind !== 'menu' && <Field label={f.kind === 'fuel' ? 'Price per litre' : 'Selling price'}><MoneyInput value={f.salePrice} onChange={(v) => set('salePrice', v)} /></Field>}
          <Field label="Unit"><input className="form-input" value={f.unit} onChange={(e) => set('unit', e.target.value)} placeholder="pcs, kg, L" /></Field>
          {f.kind !== 'fuel' && <Field label="Barcode / code"><input className="form-input" value={f.sku} onChange={(e) => set('sku', e.target.value)} /></Field>}
        </div>
        {showPictures && (
          <Field label="Picture (shown on the till)">
            <div className="row">
              {picture ? <img className="item-pic" src={picture} alt="" style={{ width: 64, height: 64 }} />
                : picture === undefined && product.image_v ? <ItemPicture item={product} size={64} />
                : <ItemPicture item={{ name: f.name || product.name || '' }} size={64} />}
              <label className="btn btn-secondary btn-sm" style={{ cursor: 'pointer' }}>
                {product.image_v || picture ? 'Change photo' : 'Add photo'}
                <input type="file" accept="image/*" hidden onChange={async (e) => {
                  const file = e.target.files?.[0]; e.target.value = '';
                  if (file) { try { setPicture(await shrinkPicture(file)); } catch { addToast('error', 'Could not read this picture. Try a JPG or PNG photo.', 4000); } }
                }} />
              </label>
              {(picture || (picture === undefined && product.image_v)) && <button type="button" className="btn btn-ghost btn-sm" onClick={() => setPicture(null)}>Remove</button>}
              {!picture && !product.image_v && <span className="small muted">No photo yet: an icon is shown instead.</span>}
            </div>
          </Field>
        )}
        {priceChanged && <Field label="Why is the price changing? (saved in price history)"><input className="form-input" value={f.priceReason} onChange={(e) => set('priceReason', e.target.value)} /></Field>}
        {tracked && f.kind !== 'fuel' && <Field label="Warn me when stock falls to"><input className="form-input" inputMode="decimal" value={f.reorderLevel} onChange={(e) => set('reorderLevel', e.target.value)} /></Field>}
        {isNew && tracked && f.kind !== 'fuel' && (
          <div className="form-row">
            <Field label="Quantity in stock now"><input className="form-input" inputMode="decimal" value={f.openingQty} onChange={(e) => set('openingQty', e.target.value)} /></Field>
            <Field label="Cost per unit"><CostInput value={f.openingCost} onChange={(v) => set('openingCost', v)} /></Field>
          </div>
        )}
        {!isNew && <label className="row"><input type="checkbox" checked={Boolean(f.active)} onChange={(e) => set('active', e.target.checked ? 1 : 0)} /> Active (uncheck to hide from selling)</label>}
        {!isNew && (prices.data?.length ?? 0) > 0 && (
          <div>
            <strong className="small">Price history</strong>
            <table><tbody>{prices.data!.map((p: any) => (
              <tr key={p.id}><td className="small">{fmtTime(p.changed_at)}</td><td className="small">{money(p.old_price)} → {money(p.new_price)}</td><td className="small muted">{p.changed_by_name}{p.reason ? ` · ${p.reason}` : ''}</td></tr>
            ))}</tbody></table>
          </div>
        )}
      </div>
      )}
    </Modal>
  );
}

function AdjustModal({ product, onClose, onDone }: { product: any; onClose: () => void; onDone: () => void }) {
  const { can, today } = useAuth();
  const types = [
    ...(product.kind === 'ingredient' ? [['usage', 'Used in the kitchen']] : []),
    ['waste', 'Wasted, damaged or missing'],
    ...(can('catalog') ? [['adjustment', 'Correct the count (stock taking)']] : []),
  ];
  const [type, setType] = useState(types[0][0]);
  const [qty, setQty] = useState('');
  const [reason, setReason] = useState('');
  const [date, setDate] = useState(today);
  const { run, busy } = useSubmit();
  const change = type === 'adjustment' ? (Number(qty) || 0) - product.stock_qty : -(Number(qty) || 0);

  const save = async () => {
    const r = await run((key) => post('/stock/adjust', { product: product.id, type, qty: Number(qty), countedQty: Number(qty), reason, date }, key), 'Stock updated');
    if (r) onDone();
  };
  return (
    <Modal open onClose={onClose} title={product.name} width="sm"
      footer={<><button type="button" className="btn btn-secondary" onClick={onClose}>Cancel</button>
        <button type="button" className="btn btn-primary" disabled={busy || qty === '' || (type !== 'usage' && !reason.trim())} onClick={save}>Save</button></>}>
      <div className="form-stack">
        <p className="muted">In stock now: <strong>{num(product.stock_qty)} {product.unit}</strong> (cost {money(Math.round(product.avg_cost))} each)</p>
        <Field label="What happened">
          <select className="form-select" value={type} onChange={(e) => setType(e.target.value)}>
            {types.map(([k, l]) => <option key={k} value={k}>{l}</option>)}
          </select>
        </Field>
        <div className="form-row">
          <Field label={type === 'adjustment' ? `Counted quantity (${product.unit})` : `Quantity (${product.unit})`}>
            <input className="form-input" inputMode="decimal" value={qty} onChange={(e) => setQty(e.target.value)} autoFocus />
          </Field>
          <Field label="Date"><input type="date" className="form-input" value={date} max={today} onChange={(e) => setDate(e.target.value)} /></Field>
        </div>
        {qty !== '' && <div className={change < 0 ? 'mc-warn' : 'mc-note'}>Stock change {change > 0 ? '+' : ''}{num(change)} {product.unit} · value {money(Math.round(change * product.avg_cost))}
          {type === 'usage' ? ' (counted as cost of food sold)' : ' (counted as a loss)'}</div>}
        <Field label={type === 'usage' ? 'Note (optional)' : 'Reason (required)'}><input className="form-input" value={reason} onChange={(e) => setReason(e.target.value)} /></Field>
      </div>
    </Modal>
  );
}

/** Delete a product — explains first what happens to its stock and its history. */
function DeleteProductModal({ product, onClose, onDone }: { product: any; onClose: () => void; onDone: () => void }) {
  const check = useLoad(() => get(`/products/${product.id}/delete-check`), [product.id]);
  const c = check.data;
  const [stock, setStock] = useState<'' | 'mistake' | 'loss'>('');
  const [reason, setReason] = useState('');
  const { run, busy } = useSubmit();
  const hasStock = Boolean(c && product.track_stock && c.stock > 0);
  const mode = stock || (c?.onlyOpening ? 'mistake' : 'loss');
  const blocked = !c || c.openOrders > 0 || c.stock < 0 || (hasStock && mode === 'loss' && !reason.trim());
  const remove = async () => {
    const r = await run((key) => post(`/products/${product.id}/delete`, { stock: hasStock ? mode : undefined, reason }, key), `${product.name} deleted`);
    if (r) onDone();
  };
  return (
    <Modal open onClose={onClose} title={`Delete ${product.name}?`} width="sm"
      footer={<><button type="button" className="btn btn-secondary" onClick={onClose}>Cancel</button>
        <button type="button" className="btn btn-danger" disabled={busy || blocked} onClick={remove}><Trash2 size={15} /> {busy ? 'Deleting…' : 'Delete'}</button></>}>
      <div className="form-stack">
        <ErrorBox error={check.error} />
        {!c ? <p className="muted">Checking…</p> : c.openOrders > 0 ? (
          <div className="mc-error">It is in an open order. Pay or change that order first.</div>
        ) : c.stock < 0 ? (
          <div className="mc-error">Stock shows {num(c.stock)}. Correct the count first (Waste / count).</div>
        ) : (
          <>
            <p style={{ margin: 0 }}>
              {c.used
                ? <>It disappears from this list, the till and purchases. Past sales, purchases and reports keep it{c.sales ? ` (sold ${num(c.sales)} time${c.sales === 1 ? '' : 's'})` : ''}. You can bring it back from <strong>Deleted</strong>.</>
                : <>It was never sold or bought, so it is removed completely.</>}
            </p>
            {hasStock && (
              <div className="form-stack">
                <div className="mc-warn">It still has <strong>{num(c.stock)} {product.unit}</strong> in stock, worth <strong>{money(c.value)}</strong> at cost. What happened to it?</div>
                {c.onlyOpening && (
                  <label className="choice"><input type="radio" name="stock" checked={mode === 'mistake'} onChange={() => setStock('mistake')} />
                    <span><strong>Added by mistake</strong><span className="small muted"> — undo this stock. No loss, profit does not change.</span></span></label>
                )}
                <label className="choice"><input type="radio" name="stock" checked={mode === 'loss'} onChange={() => setStock('loss')} />
                  <span><strong>It is gone</strong><span className="small muted"> — thrown away, damaged or lost. {money(c.value)} is recorded as a stock loss.</span></span></label>
                {!c.onlyOpening && <p className="small muted" style={{ margin: 0 }}>Still on the shelf? Keep the product and sell it, or count it to 0 with Waste / count first.</p>}
                {mode === 'loss' && <Field label="Why is the stock gone? (required)"><input className="form-input" value={reason} onChange={(e) => setReason(e.target.value)} autoFocus /></Field>}
              </div>
            )}
          </>
        )}
      </div>
    </Modal>
  );
}

