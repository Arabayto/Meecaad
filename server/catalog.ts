// Products, stock adjustments, customers, suppliers, payment methods, fuel tanks and pumps.

import {
  HttpError, Tx, all, bad, bizScope, bool, can, seesMoney, cents, entryDate, expiryDate, first, idemKey, newId, nowIso, placeholders, qty, requireBiz, round3, str,
  assertDayOpen, today, shillings, slshOwed, rateOf, costCents, BUSINESSES, type Ctx, type Perm,
} from './lib';
import { addManualDebt, addSlshDebt } from './ops';

// The restaurant sells menu items only (no ingredient stock).
const KINDS: Record<string, string[]> = { restaurant: ['menu'], store: ['item'], fuel: ['fuel'] };

// ── Sold by weight (any product: rice, sugar, flour, dates, lentils, xalwad, …) ──
export interface WeightConfig { unit: string; unit_grams: number; pack_name: string | null; pack_units: number | null; quick_qty: string }
/**
 * { unit: 'nus-rodol', grams: 250, packName: 'bag', packKg: 25 (or packUnits: 100), quick: [1, 2, 3, 4] }
 * → the product columns. undefined = leave as it is, null = not sold by weight.
 */
export function weightConfig(w: any): WeightConfig | null | undefined {
  if (w === undefined) return undefined;
  if (w === null || w === false) return null;
  const unit = str(w.unit, 'Selling unit (e.g. nus-rodol)', { required: true, max: 20 })!;
  const grams = Number(w.grams);
  if (!(grams >= 1 && grams <= 100_000)) throw bad('Weight of one selling unit: between 1 g and 100 kg');
  let packUnits: number | null = null;
  if (w.packUnits !== undefined && w.packUnits !== null && w.packUnits !== '') packUnits = Number(w.packUnits);
  else if (w.packKg !== undefined && w.packKg !== null && w.packKg !== '') packUnits = (Number(w.packKg) * 1000) / grams;
  if (packUnits !== null) {
    if (!(packUnits > 0 && packUnits <= 1_000_000)) throw bad('Pack size: how many selling units are in one pack');
    packUnits = Math.round(packUnits * 1e6) / 1e6;
  }
  const packName = packUnits ? (str(w.packName, 'Pack name', { max: 20 }) ?? 'bag') : null;
  const raw = Array.isArray(w.quick) ? w.quick : String(w.quick ?? '1,2,3,4').split(/[\s,;]+/).filter(Boolean);
  const quick = raw.map(Number);
  if (!quick.length || quick.length > 8 || quick.some((q: number) => !(q > 0 && q <= 1000))) throw bad('Quick quantities: up to 8 numbers, e.g. 1, 2, 3, 4');
  return { unit, unit_grams: grams, pack_name: packName, pack_units: packUnits, quick_qty: quick.map((q: number) => String(Math.round(q * 1000) / 1000)).join(',') };
}

/**
 * The half-pack and whole-pack prices (cents, or null when not sold that way). Each is set on its own —
 * never worked out from another. Needs the product sold by weight, and a pack size for half / whole.
 */
/** A menu price in whole Shillings (0 = none). */
function slshPrice(v: unknown): number {
  const n = Number(String(v).replace(/[,\s]/g, ''));
  if (!(Number.isInteger(n) && n >= 0 && n <= 1e10)) throw bad('Price in Shillings: whole Shillings, e.g. 5,000');
  return n;
}

/**
 * Sold as one item: retail (salePrice, one piece), an offer (offerPrice for offerQty pieces, e.g. 6 for $5) and
 * wholesale (packPrice for packQty pieces, e.g. a carton of 24). Each price set on its own; at least one.
 */
function piecePrices(b: any, retail: number) {
  const opt = (v: unknown, name: string) => (v === undefined || v === null || v === '' || Number(v) === 0 ? null : cents(v, name, { min: 1 }));
  const count = (v: unknown, name: string) => {
    const n = Number(v);
    if (!(Number.isInteger(n) && n >= 1 && n <= 100000)) throw bad(`${name}: how many pieces (a whole number)`);
    return n;
  };
  const offer = opt(b.offerPrice, 'Offer price');
  const whole = opt(b.packPrice, 'Wholesale price');
  const offerQty = offer ? count(b.offerQty, 'Offer quantity') : null;
  const packQty = whole ? count(b.packQty, 'Wholesale quantity') : null;
  if (!retail && !offer && !whole) throw bad('Fill at least one price: retail, offer or wholesale');
  return { offer, offerQty, whole, packQty, packName: whole ? (str(b.packName, 'Wholesale pack', { max: 20 }) ?? 'carton') : null };
}

function threePrices(b: any, w: { pack_units: number | null } | null, retail: number) {
  if (!w) throw bad('Give the weight of one unit (e.g. nus-rodol = 250 g) for a product with several prices');
  const opt = (v: unknown, name: string) => (v === undefined || v === null || v === '' || Number(v) === 0 ? null : cents(v, name, { min: 1 }));
  const half = opt(b.halfPrice, 'Half price');
  const whole = opt(b.packPrice, 'Wholesale price');
  if ((half || whole) && !(w.pack_units && w.pack_units > 0)) throw bad('Give the size of the whole pack (sack / haaf, in kg) for the half and wholesale prices');
  if (!retail && !half && !whole) throw bad('Fill at least one price: retail, half or wholesale');
  return { half, whole };
}

// ── Product categories (registered first, then chosen) ──────────
export async function listProductCategories(ctx: Ctx) {
  const business = String(ctx.url.searchParams.get('business') ?? '');
  bizScope(ctx, business);
  return all(ctx.db, `SELECT c.*, (SELECT COUNT(*) FROM products p WHERE p.business_id = c.business_id AND p.category = c.name AND p.deleted_at IS NULL) AS products
    FROM product_categories c WHERE c.business_id = ? ${can(ctx.user, 'catalog', business) ? '' : 'AND c.active = 1'} ORDER BY c.active DESC, c.sort, c.name`, business);
}
export async function createProductCategory(ctx: Ctx) {
  const business = requireBiz(ctx, ctx.body.business, 'catalog');
  const name = str(ctx.body.name, 'Category name', { required: true, max: 60 })!;
  if (await first(ctx.db, 'SELECT id FROM product_categories WHERE business_id = ? AND name = ?', business, name)) throw new HttpError(409, 'This category already exists');
  const id = newId();
  const tx = new Tx(ctx.db, ctx.user);
  tx.run('INSERT INTO product_categories (id, business_id, name, created_by, created_at) VALUES (?,?,?,?,?)', id, business, name, ctx.user.id, nowIso());
  tx.audit('create', 'product_category', id, business, { name });
  return tx.commit(idemKey(ctx), { id });
}
export async function updateProductCategory(ctx: Ctx) {
  const c = await first<any>(ctx.db, 'SELECT * FROM product_categories WHERE id = ?', ctx.params.id);
  if (!c) throw new HttpError(404, 'Not found');
  requireBiz(ctx, c.business_id, 'catalog');
  const name = str(ctx.body.name ?? c.name, 'Category name', { required: true, max: 60 })!;
  if (name.toLowerCase() !== c.name.toLowerCase() && await first(ctx.db, 'SELECT id FROM product_categories WHERE business_id = ? AND name = ?', c.business_id, name)) throw new HttpError(409, 'This category already exists');
  const active = ctx.body.active === undefined ? c.active : bool(ctx.body.active) ? 1 : 0;
  const tx = new Tx(ctx.db, ctx.user);
  tx.run('UPDATE product_categories SET name = ?, active = ? WHERE id = ?', name, active, c.id);
  // Renamed: the products in it follow.
  if (name !== c.name) tx.run('UPDATE products SET category = ? WHERE business_id = ? AND category = ?', name, c.business_id, c.name);
  tx.audit('update', 'product_category', c.id, c.business_id, { name, active });
  return tx.commit(idemKey(ctx), { id: c.id });
}
/** A product's category must be one registered for the business (or none). Returns the registered spelling. */
async function registeredCategory(ctx: Ctx, business: string, raw: unknown, field = 'Category'): Promise<string> {
  const name = str(raw, field, { max: 60 }) ?? '';
  if (!name) return '';
  const c = await first<{ name: string }>(ctx.db, 'SELECT name FROM product_categories WHERE business_id = ? AND name = ? AND active = 1', business, name);
  if (!c) throw bad(`${field} "${name}" is not registered. Add it with the Categories button first.`);
  return c.name;
}

// ── Products ────────────────────────────────────────────────────
export async function listProducts(ctx: Ctx) {
  const scope = bizScope(ctx, ctx.url.searchParams.get('business'));
  // "Sold in 30 days" is only worked out when a screen asks for it (Stock page),
  // reading just the last 30 days of sales — not on every till load.
  const stats = ctx.url.searchParams.get('stats') === '1';
  const deleted = ctx.url.searchParams.get('deleted') === '1';   // the "Deleted" list, to restore from
  return all<any>(ctx.db,
    `${stats ? `WITH sold AS (SELECT si.product_id, SUM(si.qty - si.returned_qty) AS qty, MAX(s.entry_date) AS last_sold,
                         CAST(ROUND(SUM(si.line_total * (si.qty - si.returned_qty) / si.qty)) AS INTEGER) AS revenue FROM sales s JOIN sale_items si ON si.sale_id = s.id
                  WHERE s.business_id IN (${placeholders(scope)}) AND s.entry_date >= ? AND s.status = 'completed' GROUP BY si.product_id) ` : ''}
     SELECT p.*, ROUND(p.stock_qty * p.avg_cost) AS stock_value${stats ? ', COALESCE(sold.qty, 0) AS sold_30d, COALESCE(sold.revenue, 0) AS revenue_30d, sold.last_sold' : ''},
       img.updated_at AS image_v
     FROM products p ${stats ? 'LEFT JOIN sold ON sold.product_id = p.id' : ''} LEFT JOIN product_images img ON img.product_id = p.id
     WHERE p.business_id IN (${placeholders(scope)}) AND p.deleted_at IS ${deleted ? 'NOT NULL' : 'NULL'}
     ORDER BY p.active DESC, p.kind, p.category, p.name`, ...(stats ? [...scope, today(-30)] : []), ...scope);
}

export async function createProduct(ctx: Ctx) {
  const b = ctx.body;
  const business = requireBiz(ctx, b.business, 'catalog');
  const kind = String(b.kind ?? KINDS[business][0]);
  if (!KINDS[business].includes(kind)) throw bad('This product type does not belong to this business');
  const id = newId();
  const track = kind === 'menu' ? 0 : 1;   // restaurant menu items are not stock-counted
  const w = kind === 'item' ? weightConfig(b.weight) : undefined;
  // Sold by weight: stock in may be given in packs (2 bags) and cost per pack ($33 a bag) — turned into
  // selling units (200 nus-rodol) and cost per unit ($0.33).
  const byPack = Boolean(w?.pack_units) && (b.openingPacks !== undefined || b.packCost !== undefined);
  const openingQty = kind === 'fuel' || !track ? 0 : byPack
    ? Math.round(qty(b.openingPacks ?? 0, 'Packs in stock', { min: 0 }) * w!.pack_units! * 1000) / 1000
    : qty(b.openingQty ?? 0, 'Opening quantity', { min: 0 });
  // The cost price is kept even with nothing in stock yet (purchases then average from it).
  const openingCost = kind === 'fuel' || !track ? 0 : byPack
    ? costCents(b.packCost ?? 0, 'Cost of one pack') / w!.pack_units!
    : costCents(b.openingCost ?? 0, 'Cost price');
  const name = str(b.name, 'Name', { required: true, max: 120 })!;
  const category = kind === 'fuel' ? '' : await registeredCategory(ctx, business, b.category);
  // Wholesale: sold in whole units only (haaf, sack, kartoon) — so never by weight.
  const wholesale = kind === 'item' && bool(b.wholesale);
  if (wholesale && w) throw bad('A wholesale product is sold in whole units: untick "Sold by weight"');
  if (wholesale && openingQty !== Math.round(openingQty)) throw bad('A wholesale product is counted in whole units');
  await assertNameFree(ctx, business, name);
  const date = entryDate(b.date);
  const tx = new Tx(ctx.db, ctx.user);
  await freeDeletedNames(ctx, tx, business, [name]);
  tx.run(`INSERT INTO products (id, business_id, name, category, kind, unit, sku, sale_price, avg_cost, track_stock, reorder_level, unit_grams, pack_name, pack_units, quick_qty, created_at, created_by)
          VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`,
    id, business, name, category, kind, w ? w.unit : str(b.unit, 'Unit', { max: 20 }) ?? (kind === 'fuel' ? 'L' : 'pcs'),
    str(b.sku, 'Barcode/SKU', { max: 60 }), kind === 'ingredient' ? 0 : cents(b.salePrice, 'Selling price', { required: false }),
    openingCost, track, track ? qty(b.reorderLevel ?? 0, 'Low-stock level', { min: 0 }) : 0,
    w?.unit_grams ?? null, w?.pack_name ?? null, w?.pack_units ?? null, w?.quick_qty ?? null, nowIso(), ctx.user.id);
  const expiry = kind === 'item' ? expiryDate(b.expiryDate) : null;
  if (expiry) tx.run('UPDATE products SET expiry_date = ? WHERE id = ?', expiry, id);
  if (wholesale) tx.run('UPDATE products SET wholesale = 1 WHERE id = ?', id);
  // Restaurant: the price in Shillings (primary); the dollar price follows it at today's rate.
  if (kind === 'menu' && b.priceSlsh !== undefined && b.priceSlsh !== null && b.priceSlsh !== '') {
    const ps = slshPrice(b.priceSlsh);
    const rate = await rateOf(ctx.db, business, today());
    tx.run('UPDATE products SET price_slsh = ?, sale_price = CASE WHEN ? > 0 THEN ? ELSE sale_price END WHERE id = ?', ps || null, rate && ps ? 1 : 0, rate && ps ? Math.round((ps / rate) * 100) : 0, id);
  }
  if (kind === 'item' && bool(b.multiPrice) && bool(b.pieces) && !w) {
    // Sold as one item (soap, oil…): a retail price and a wholesale price, each per piece.
    const pr = piecePrices(b, Number(cents(b.salePrice ?? 0, 'Retail price')));
    tx.run('UPDATE products SET multi_price = 1, half_price = ?, offer_units = ?, pack_price = ?, pack_units = ?, pack_name = ? WHERE id = ?', pr.offer, pr.offerQty, pr.whole, pr.packQty, pr.packName, id);
  } else if (kind === 'item' && bool(b.multiPrice)) {
    const pr = threePrices(b, w ?? null, Number(cents(b.salePrice ?? 0, 'Retail price')));
    tx.run('UPDATE products SET multi_price = 1, half_price = ?, pack_price = ?, offer_units = NULL WHERE id = ?', pr.half, pr.whole, id);
  }
  if (openingQty > 0) {
    const value = Math.round(openingQty * openingCost);
    tx.stock({ business, product: id, date, type: 'opening', qty: openingQty, unitCost: openingCost, value, refType: 'product', refId: id, reason: 'Opening stock' });
    tx.journal({ business, date, type: 'opening_stock', refType: 'product', refId: id, memo: `Opening stock: ${name}`, amount: value },
      [{ account: 'inventory', amount: value }, { account: 'owner', amount: -value }]);
  }
  tx.audit('create', 'product', id, business, { name, kind, openingQty, weight: w ?? undefined });
  return tx.commit(idemKey(ctx), { id });
}

/** Two products with the same name in one business would be confused at the till. */
/**
 * The database keeps one product per name (deleted ones too: they stay in the history under their
 * name). A new or renamed product may reuse the name of a deleted one: in the same save the deleted
 * one becomes "Name (deleted 1a2b3c)", which is how it then shows in its history and in Deleted.
 */
const DELETED_SUFFIX = / \(deleted [0-9a-f]{6}\)$/;
async function freeDeletedNames(ctx: Ctx, tx: Tx, business: string, names: string[]) {
  const wanted = [...new Set(names.map((n) => n.trim().toLowerCase()))];
  for (let i = 0; i < wanted.length; i += 90) {
    const part = wanted.slice(i, i + 90);
    const rows = await all<{ id: string; name: string }>(ctx.db, `SELECT id, name FROM products WHERE business_id = ? AND deleted_at IS NOT NULL
      AND LOWER(TRIM(name)) IN (${placeholders(part)})`, business, ...part);
    for (const r of rows) tx.run('UPDATE products SET name = ? WHERE id = ?', `${r.name.slice(0, 100)} (deleted ${r.id.replace(/-/g, '').slice(0, 6).toLowerCase()})`, r.id);
  }
}

async function assertNameFree(ctx: Ctx, business: string, name: string, except = '') {
  const same = await first<any>(ctx.db, `SELECT id FROM products WHERE business_id = ? AND deleted_at IS NULL AND LOWER(TRIM(name)) = LOWER(TRIM(?)) AND id <> ?`, business, name, except);
  if (same) throw new HttpError(409, `“${name}” already exists`);
}

/**
 * Bulk upload: up to 25 products per request (the screen sends a large file in parts),
 * each with name, cost price, selling price and quantity in stock (category optional).
 * All rows of a request are saved together or not at all; opening stock is one journal entry.
 */
export async function bulkCreateProducts(ctx: Ctx) {
  const b = ctx.body;
  const business = requireBiz(ctx, b.business, 'catalog');
  if (business === 'restaurant') return bulkCreateMenu(ctx, b);
  if (business !== 'store') throw bad('Bulk upload is for store products and the restaurant menu');
  const rows = Array.isArray(b.rows) ? b.rows : [];
  if (!rows.length) throw bad('No rows to upload');
  if (rows.length > 25) throw bad('At most 25 rows per request');
  const date = entryDate(b.date);
  const existing = new Set((await all<any>(ctx.db, `SELECT LOWER(TRIM(name)) AS n FROM products WHERE business_id = ? AND deleted_at IS NULL`, business)).map((r) => r.n));
  const seen = new Set<string>();
  const items: { id: string; name: string; category: string; cost: number; price: number; qty: number; expiry: string | null }[] = rows.map((r: any, i: number) => {
    const at = `Row ${Number(r.row) || i + 1}`;
    const name = str(r.name, `${at}: name`, { required: true, max: 120 })!;
    const key = name.trim().toLowerCase();
    if (existing.has(key)) throw new HttpError(409, `${at}: “${name}” already exists`);
    if (seen.has(key)) throw bad(`${at}: “${name}” is in the file twice`);
    seen.add(key);
    return {
      id: newId(), name, category: str(r.category, `${at}: category`, { max: 60 }) ?? '',   // checked against the registered list below
      cost: costCents(r.cost ?? 0, `${at}: cost price`), price: cents(r.price ?? 0, `${at}: selling price`),
      qty: qty(r.qty ?? 0, `${at}: quantity`, { min: 0 }), expiry: expiryDate(r.expiry, `${at}: expiry date`),
    };
  });
  for (const [i, it] of items.entries()) if (it.category) it.category = await registeredCategory(ctx, business, it.category, `Row ${Number(rows[i].row) || i + 1}: category`);
  const tx = new Tx(ctx.db, ctx.user);
  await freeDeletedNames(ctx, tx, business, items.map((i) => i.name));
  const batch = newId();
  let total = 0;
  for (const it of items) {
    tx.run(`INSERT INTO products (id, business_id, name, category, kind, unit, sku, sale_price, avg_cost, track_stock, reorder_level, expiry_date, created_at, created_by)
            VALUES (?,?,?,?,'item','pcs',NULL,?,?,1,0,?,?,?)`, it.id, business, it.name, it.category, it.price, it.cost, it.expiry, nowIso(), ctx.user.id);
    if (it.qty > 0) {
      const value = Math.round(it.qty * it.cost);
      total += value;
      tx.stock({ business, product: it.id, date, type: 'opening', qty: it.qty, unitCost: it.cost, value, refType: 'product_bulk', refId: batch, reason: 'Opening stock (bulk upload)' });
    }
  }
  if (total > 0) {
    tx.journal({ business, date, type: 'opening_stock', refType: 'product_bulk', refId: batch, memo: `Opening stock: ${items.length} products (bulk upload)`, amount: total },
      [{ account: 'inventory', amount: total }, { account: 'owner', amount: -total }]);
  }
  tx.audit('bulk_create', 'product', batch, business, { count: items.length, names: items.map((i) => i.name), value: total });
  return tx.commit(idemKey(ctx), { count: items.length, value: total, ids: items.map((i) => i.id) });
}

/**
 * Restaurant menu, many items at once: [{ row, name, category?, price }], up to 25 per request, all or nothing.
 * Menu items are not stock-counted. Names already on the menu (or twice in the file) are refused;
 * the category must be registered (Categories).
 */
async function bulkCreateMenu(ctx: Ctx, b: any) {
  const business = 'restaurant';
  const rows = Array.isArray(b.rows) ? b.rows : [];
  if (!rows.length) throw bad('No rows to upload');
  if (rows.length > 25) throw bad('At most 25 rows per request');
  const existing = new Set((await all<any>(ctx.db, `SELECT LOWER(TRIM(name)) AS n FROM products WHERE business_id = ? AND deleted_at IS NULL`, business)).map((r) => r.n));
  const seen = new Set<string>();
  const items: { id: string; name: string; category: string; price: number }[] = [];
  for (const [i, r] of rows.entries()) {
    const at = `Row ${Number(r.row) || i + 1}`;
    const name = str(r.name, `${at}: name`, { required: true, max: 120 })!;
    const key = name.trim().toLowerCase();
    if (existing.has(key)) throw new HttpError(409, `${at}: “${name}” is already on the menu`);
    if (seen.has(key)) throw bad(`${at}: “${name}” is in the list twice`);
    seen.add(key);
    items.push({ id: newId(), name, category: await registeredCategory(ctx, business, r.category, `${at}: category`), price: cents(r.price, `${at}: price`, { min: 1 }) });
  }
  const tx = new Tx(ctx.db, ctx.user);
  await freeDeletedNames(ctx, tx, business, items.map((i) => i.name));
  for (const it of items) {
    tx.run(`INSERT INTO products (id, business_id, name, category, kind, unit, sku, sale_price, avg_cost, track_stock, reorder_level, created_at, created_by)
            VALUES (?,?,?,?,'menu','plate',NULL,?,0,0,0,?,?)`, it.id, business, it.name, it.category, it.price, nowIso(), ctx.user.id);
  }
  tx.audit('bulk_create', 'menu', items[0].id, business, { count: items.length, names: items.map((i) => i.name) });
  return tx.commit(idemKey(ctx), { count: items.length, ids: items.map((i) => i.id) });
}

/** What deleting a product would do (the Delete window explains it before anything changes). */
async function productUsage(ctx: Ctx, id: string) {
  const r = await first<any>(ctx.db, `SELECT
      (SELECT COUNT(*) FROM stock_movements WHERE product_id = ?) AS moves,
      (SELECT COUNT(*) FROM stock_movements WHERE product_id = ? AND type <> 'opening') AS real_moves,
      (SELECT COUNT(*) FROM sale_items WHERE product_id = ?) AS sales,
      (SELECT COUNT(*) FROM purchase_items WHERE product_id = ?) AS purchases,
      (SELECT COUNT(*) FROM open_order_items i JOIN open_orders o ON o.id = i.order_id WHERE i.product_id = ?) AS orders,
      (SELECT COUNT(*) FROM open_order_items i JOIN open_orders o ON o.id = i.order_id WHERE i.product_id = ? AND o.status = 'open') AS open_orders,
      (SELECT COUNT(*) FROM fuel_tanks WHERE product_id = ?) AS tanks,
      (SELECT COUNT(*) FROM fuel_shift_readings WHERE product_id = ?) AS readings`, id, id, id, id, id, id, id, id);
  const used = r.moves + r.sales + r.purchases + r.orders + r.tanks + r.readings > 0;
  // Only opening stock and nothing else: it can be undone as "added by mistake" (no loss).
  const onlyOpening = r.moves > 0 && !r.real_moves && !r.sales && !r.purchases && !r.orders && !r.tanks && !r.readings;
  return { ...r, used, onlyOpening };
}

async function productFor(ctx: Ctx) {
  const p = await first<any>(ctx.db, 'SELECT * FROM products WHERE id = ?', ctx.params.id);
  if (!p) throw new HttpError(404, 'Product not found');
  requireBiz(ctx, p.business_id, 'catalog');
  return p;
}

export async function deleteCheck(ctx: Ctx) {
  const p = await productFor(ctx);
  const u = await productUsage(ctx, p.id);
  return { stock: p.stock_qty, value: Math.round(p.stock_qty * p.avg_cost), used: u.used, onlyOpening: u.onlyOpening, sales: u.sales, purchases: u.purchases, openOrders: u.open_orders };
}

/**
 * Delete a product. Never used → removed for good. Used → marked deleted (gone from lists, the
 * till and pickers; past sales, purchases and stock history keep its name). Stock still on hand is
 * taken out first: `stock: 'mistake'` undoes opening stock that was entered by mistake (no loss —
 * only when nothing else ever happened to the product), `stock: 'loss'` records it as a stock loss.
 */
export async function deleteProduct(ctx: Ctx) {
  const p = await productFor(ctx);
  if (p.deleted_at) throw new HttpError(409, 'Already deleted');
  if (p.kind === 'fuel') throw bad('Fuel types are changed in the fuel station');
  const u = await productUsage(ctx, p.id);
  if (u.open_orders) throw new HttpError(409, `${p.name} is in an open order. Pay or change that order first.`);
  const reason = str(ctx.body.reason, 'Reason', { max: 300 });
  const tx = new Tx(ctx.db, ctx.user);
  const date = today();
  if (p.track_stock && p.stock_qty !== 0) {
    const mode = String(ctx.body.stock ?? '');
    if (p.stock_qty < 0) throw bad(`${p.name} shows ${p.stock_qty} in stock. Correct the count first (Waste / count).`);
    if (mode !== 'mistake' && mode !== 'loss') throw bad(`${p.name} still has ${p.stock_qty} ${p.unit} in stock. Choose what happened to it.`);
    if (mode === 'mistake' && !u.onlyOpening) throw bad(`${p.name} has been sold or bought, so its stock cannot be undone as a mistake. Record it as a loss, or count it to 0 first.`);
    if (mode === 'loss' && !reason) throw bad('Write why the stock is gone (it is recorded as a loss)');
    await assertDayOpen(ctx.db, p.business_id, date);
    const value = Math.round(p.stock_qty * p.avg_cost);
    const ref = newId();
    if (mode === 'mistake') {
      tx.stock({ business: p.business_id, product: p.id, date, type: 'opening', qty: -p.stock_qty, unitCost: p.avg_cost, value: -value, refType: 'product', refId: p.id, reason: 'Opening stock undone: product deleted (entered by mistake)' });
      tx.journal({ business: p.business_id, date, type: 'opening_stock', refType: 'product', refId: p.id, memo: `Opening stock undone (product deleted, entered by mistake): ${p.name}`, amount: value },
        [{ account: 'inventory', amount: -value }, { account: 'owner', amount: value }]);
    } else {
      tx.stock({ business: p.business_id, product: p.id, date, type: 'waste', qty: -p.stock_qty, unitCost: p.avg_cost, value: -value, refType: 'stock', refId: ref, reason: `Product deleted — ${reason}` });
      tx.journal({ business: p.business_id, date, type: 'stock_waste', refType: 'stock', refId: ref, memo: `Product deleted, stock written off: ${p.stock_qty} ${p.unit} ${p.name} — ${reason}`, amount: value },
        [{ account: 'inventory', amount: -value }, { account: 'stock_loss', amount: value, category: 'Waste/damage' }]);
    }
  }
  if (!u.used) {
    tx.run('DELETE FROM price_changes WHERE product_id = ?', p.id);
    tx.run('DELETE FROM product_images WHERE product_id = ?', p.id);
    tx.run('DELETE FROM products WHERE id = ?', p.id);
  } else {
    tx.run('UPDATE products SET deleted_at = ?, deleted_by = ?, active = 0 WHERE id = ?', nowIso(), ctx.user.id, p.id);
  }
  tx.audit('delete', 'product', p.id, p.business_id, { name: p.name, removed: !u.used, stock: p.stock_qty, mode: ctx.body.stock ?? null, reason });
  return tx.commit(idemKey(ctx), { id: p.id, removed: !u.used });
}

export async function restoreProduct(ctx: Ctx) {
  const p = await productFor(ctx);
  if (!p.deleted_at) throw new HttpError(409, 'This product is not deleted');
  // Back under its own name when that name is free again; otherwise it keeps "(deleted …)" (rename it after).
  let name = p.name;
  const base = p.name.replace(DELETED_SUFFIX, '');
  const tx = new Tx(ctx.db, ctx.user);
  if (base !== p.name) {
    // Only a product still in use keeps the name; a deleted one holding it gives it up.
    const live = await first<any>(ctx.db, `SELECT id FROM products WHERE business_id = ? AND id <> ? AND deleted_at IS NULL AND LOWER(TRIM(name)) = LOWER(TRIM(?))`, p.business_id, p.id, base);
    if (!live) { await freeDeletedNames(ctx, tx, p.business_id, [base]); name = base; }
  } else await assertNameFree(ctx, p.business_id, p.name, p.id);
  tx.run('UPDATE products SET name = ?, deleted_at = NULL, deleted_by = NULL, active = 1 WHERE id = ?', name, p.id);
  tx.audit('restore', 'product', p.id, p.business_id, { name });
  return tx.commit(null, { id: p.id, name });
}

export async function updateProduct(ctx: Ctx) {
  const p = await first<any>(ctx.db, 'SELECT * FROM products WHERE id = ?', ctx.params.id);
  if (!p) throw new HttpError(404, 'Product not found');
  requireBiz(ctx, p.business_id, 'catalog');
  const b = ctx.body;
  if (p.deleted_at) throw new HttpError(409, 'This product is deleted. Restore it first.');
  if (b.name !== undefined && String(b.name).trim().toLowerCase() !== String(p.name).trim().toLowerCase()) await assertNameFree(ctx, p.business_id, String(b.name), p.id);
  const price = b.salePrice === undefined ? p.sale_price : cents(b.salePrice, 'Selling price');
  const tx = new Tx(ctx.db, ctx.user);
  if (b.name !== undefined && String(b.name).trim() !== p.name) await freeDeletedNames(ctx, tx, p.business_id, [String(b.name)]);
  const category = b.category === undefined || String(b.category ?? '').trim().toLowerCase() === String(p.category ?? '').toLowerCase() ? p.category : await registeredCategory(ctx, p.business_id, b.category);
  tx.run(`UPDATE products SET name = ?, category = ?, unit = ?, sku = ?, sale_price = ?, reorder_level = ?, active = ? WHERE id = ?`,
    str(b.name ?? p.name, 'Name', { required: true, max: 120 }), category ?? '',
    str(b.unit ?? p.unit, 'Unit', { max: 20 }) ?? p.unit, str(b.sku ?? p.sku, 'Barcode/SKU', { max: 60 }), price,
    b.reorderLevel === undefined ? p.reorder_level : qty(b.reorderLevel, 'Low-stock level', { min: 0 }),
    b.active === undefined ? p.active : bool(b.active) ? 1 : 0, p.id);
  if (b.expiryDate !== undefined && p.kind === 'item') tx.run('UPDATE products SET expiry_date = ? WHERE id = ?', expiryDate(b.expiryDate), p.id);
  // Sold-by-weight settings: stock stays in selling units, so changing them changes no figure already saved.
  const w = p.kind === 'item' ? weightConfig(b.weight) : undefined;
  if (w === null) {
    // Back to selling whole packs: stock in selling units (4,300 nus-rodol) becomes packs again (43 bags), same value.
    if (b.stockBack === 'packs' && p.unit_grams > 0 && p.pack_units > 0 && p.track_stock && p.stock_qty !== 0) {
      const factor = p.pack_units;
      tx.run('UPDATE products SET avg_cost = avg_cost * ?, unit = ? WHERE id = ?', factor, str(b.unit, 'Unit', { max: 20 }) ?? p.pack_name ?? 'pcs', p.id);
      tx.stock({ business: p.business_id, product: p.id, date: today(), type: 'adjustment', qty: round3(p.stock_qty / factor - p.stock_qty), unitCost: p.avg_cost * factor, value: 0, refType: 'product', refId: p.id,
        reason: `No longer sold by weight: ${round3(p.stock_qty)} ${p.unit} = ${round3(p.stock_qty / factor)} ${p.pack_name ?? 'packs'} (same goods, same value)` });
    } else if (b.stockBack === 'packs' && p.unit_grams > 0 && p.pack_units > 0) {
      tx.run('UPDATE products SET unit = ? WHERE id = ?', str(b.unit, 'Unit', { max: 20 }) ?? p.pack_name ?? 'pcs', p.id);
    }
    tx.run('UPDATE products SET unit_grams = NULL, pack_name = NULL, pack_units = NULL, quick_qty = NULL WHERE id = ?', p.id);
  }
  else if (w) {
    if (p.wholesale && b.wholesale === undefined) throw bad('This product is sold wholesale (whole units only): untick "Wholesale price" to sell it by weight');
    // Switching a product with stock to "sold by weight": say what that stock is counted in. Stock kept in
    // packs (49 bags) becomes selling units (4,900 nus-rodol) at a cost per unit divided the same way —
    // the same goods and the same value, recorded in the stock history (no money moves).
    const newlyWeighted = !(p.unit_grams > 0);
    if (newlyWeighted && p.track_stock && p.stock_qty !== 0) {
      const stockIs = String(b.stockIs ?? '');
      if (stockIs !== 'packs' && stockIs !== 'units') throw bad(`${p.name} has ${round3(p.stock_qty)} ${p.unit} in stock. Say whether that is ${w.pack_name ?? 'packs'} or ${w.unit}.`);
      if (stockIs === 'packs') {
        if (!w.pack_units) throw bad('Give the pack size to turn the stock into selling units');
        const factor = w.pack_units;
        const delta = round3(p.stock_qty * factor - p.stock_qty);
        tx.run('UPDATE products SET avg_cost = avg_cost / ? WHERE id = ?', factor, p.id);
        tx.stock({ business: p.business_id, product: p.id, date: today(), type: 'adjustment', qty: delta, unitCost: p.avg_cost / factor, value: 0, refType: 'product', refId: p.id,
          reason: `Now sold by weight: ${round3(p.stock_qty)} ${w.pack_name} = ${round3(p.stock_qty * factor)} ${w.unit} (same goods, same value)` });
      }
    }
    tx.run('UPDATE products SET unit = ?, unit_grams = ?, pack_name = ?, pack_units = ?, quick_qty = ? WHERE id = ?', w.unit, w.unit_grams, w.pack_name, w.pack_units, w.quick_qty, p.id);
  }
  if (p.kind === 'menu' && b.priceSlsh !== undefined) {
    const ps = b.priceSlsh === null || b.priceSlsh === '' ? null : slshPrice(b.priceSlsh);
    const rate = ps ? await rateOf(ctx.db, p.business_id, today()) : null;
    tx.run('UPDATE products SET price_slsh = ? WHERE id = ?', ps || null, p.id);
    if (ps && rate) tx.run('UPDATE products SET sale_price = ? WHERE id = ?', Math.round((ps / rate) * 100), p.id);
  }
  // Several prices (retail, half pack, whole pack): only those filled in are sold.
  if (p.kind === 'item' && (b.multiPrice !== undefined || w === null)) {
    if (bool(b.multiPrice) && bool(b.pieces)) {
      if (w || (w === undefined && p.unit_grams > 0)) throw bad('Untick "Has retail (several prices)" to sell it as one item');
      const pr = piecePrices(b, price);
      tx.run('UPDATE products SET multi_price = 1, half_price = ?, offer_units = ?, pack_price = ?, pack_units = ?, pack_name = ? WHERE id = ?', pr.offer, pr.offerQty, pr.whole, pr.packQty, pr.packName, p.id);
    } else if (w !== null && bool(b.multiPrice)) {
      const cfg = w ?? (p.unit_grams > 0 ? { pack_units: p.pack_units } : null);
      const pr = threePrices(b, cfg as any, price);
      tx.run('UPDATE products SET multi_price = 1, half_price = ?, pack_price = ?, offer_units = NULL WHERE id = ?', pr.half, pr.whole, p.id);
    } else {
      tx.run('UPDATE products SET multi_price = 0, half_price = NULL, pack_price = NULL, offer_units = NULL WHERE id = ?', p.id);
      // No longer sold as one item with two prices: drop its piece "pack".
      tx.run('UPDATE products SET pack_units = NULL, pack_name = NULL, offer_units = NULL WHERE id = ? AND unit_grams IS NULL', p.id);
    }
  }
  // Wholesale (whole units only) and sold by weight do not go together.
  if (b.wholesale !== undefined && p.kind === 'item') {
    const wholesale = bool(b.wholesale);
    const weighted = w === null ? false : w ? true : p.unit_grams > 0;
    if (wholesale && weighted) throw bad('A wholesale product is sold in whole units: untick "Sold by weight" first');
    tx.run('UPDATE products SET wholesale = ? WHERE id = ?', wholesale ? 1 : 0, p.id);
  }
  // Cost price corrected (per selling unit): the stock on hand is worth that much in the books.
  if (b.costPrice !== undefined && b.costPrice !== null && b.costPrice !== '' && p.track_stock && p.kind === 'item') {
    if (b.stockIs !== undefined || b.stockBack !== undefined) throw bad('Change the cost price on its own (not while changing how it is sold)');
    // Given per pack (cost of one sack) for products with a pack, else per selling unit.
    const perPack = b.costPer === 'pack' && p.unit_grams > 0 && p.pack_units > 0;
    const cost = costCents(b.costPrice, 'Cost price') / (perPack ? p.pack_units : 1);
    if (Math.abs(cost - p.avg_cost) > 0.0001) {
      const date = today();
      const revalue = Math.round(Math.max(p.stock_qty, 0) * cost) - Math.round(Math.max(p.stock_qty, 0) * p.avg_cost);
      tx.run('UPDATE products SET avg_cost = ? WHERE id = ?', cost, p.id);
      if (revalue !== 0) {
        await assertDayOpen(ctx.db, p.business_id, date);
        // Stock that had no cost goes into the books as opening stock; a wrong cost corrected is a stock adjustment.
        tx.journal(p.avg_cost > 0
          ? { business: p.business_id, date, type: 'stock_adjustment', refType: 'product', refId: p.id, amount: Math.abs(revalue),
              memo: `Cost price of ${p.name} corrected: ${(p.avg_cost / 100).toFixed(3)} → ${(cost / 100).toFixed(3)} per ${p.unit} (${round3(p.stock_qty)} ${p.unit} in stock)` }
          : { business: p.business_id, date, type: 'opening_stock', refType: 'product', refId: p.id, amount: Math.abs(revalue), memo: `Opening stock value: ${round3(p.stock_qty)} ${p.unit} ${p.name}` },
          p.avg_cost > 0 ? [{ account: 'inventory', amount: revalue }, { account: 'stock_loss', amount: -revalue, category: 'Cost price correction' }]
            : [{ account: 'inventory', amount: revalue }, { account: 'owner', amount: -revalue }]);
      }
    }
  }
  if (price !== p.sale_price) {
    tx.run('INSERT INTO price_changes (id, product_id, old_price, new_price, reason, changed_by, changed_at) VALUES (?,?,?,?,?,?,?)',
      newId(), p.id, p.sale_price, price, str(b.priceReason, 'Reason', { max: 200 }), ctx.user.id, nowIso());
  }
  tx.audit('update', 'product', p.id, p.business_id, { before: { name: p.name, sale_price: p.sale_price, active: p.active }, after: b });
  return tx.commit(null, { id: p.id });
}

// ── Product pictures (shown on the till) ────────────────────────
const MAX_IMAGE = 400_000;   // base64 characters (~300 KB); the browser resizes before upload

export async function saveImage(ctx: Ctx) {
  const p = await first<any>(ctx.db, 'SELECT id, business_id FROM products WHERE id = ?', ctx.params.id);
  if (!p) throw new HttpError(404, 'Product not found');
  requireBiz(ctx, p.business_id, 'catalog');
  const tx = new Tx(ctx.db, ctx.user);
  if (ctx.body.data === null) {
    tx.run('DELETE FROM product_images WHERE product_id = ?', p.id);
  } else {
    const m = /^data:(image\/(?:webp|jpeg|png));base64,([A-Za-z0-9+/=]+)$/.exec(String(ctx.body.data ?? ''));
    if (!m) throw bad('Choose a picture (JPG, PNG or WebP)');
    if (m[2].length > MAX_IMAGE) throw bad('The picture is too large');
    tx.run(`INSERT INTO product_images (product_id, mime, data, updated_at) VALUES (?,?,?,?)
            ON CONFLICT (product_id) DO UPDATE SET mime = excluded.mime, data = excluded.data, updated_at = excluded.updated_at`, p.id, m[1], m[2], nowIso());
  }
  tx.audit(ctx.body.data === null ? 'remove_image' : 'image', 'product', p.id, p.business_id);
  return tx.commit(null, { id: p.id });
}

export async function getImage(ctx: Ctx) {
  const row = await first<any>(ctx.db, `SELECT i.mime, i.data, p.business_id FROM product_images i JOIN products p ON p.id = i.product_id WHERE i.product_id = ?`, ctx.params.id);
  if (!row) throw new HttpError(404, 'No picture');
  bizScope(ctx, row.business_id);
  const bytes = Uint8Array.from(atob(row.data), (c) => c.charCodeAt(0));
  // The URL carries ?v=<updated_at>, so a picture never changes under the same URL.
  return new Response(bytes, { headers: { 'Content-Type': row.mime, 'Cache-Control': 'private, max-age=31536000, immutable' } });
}

export async function priceHistory(ctx: Ctx) {
  const p = await first<any>(ctx.db, 'SELECT business_id FROM products WHERE id = ?', ctx.params.id);
  if (!p) throw new HttpError(404, 'Product not found');
  bizScope(ctx, p.business_id);
  return all(ctx.db, `SELECT pc.*, u.full_name AS changed_by_name FROM price_changes pc JOIN users u ON u.id = pc.changed_by
                      WHERE product_id = ? ORDER BY changed_at DESC`, ctx.params.id);
}

/** Kitchen usage, waste/damage, or a stock count correction. */
export async function adjustStock(ctx: Ctx) {
  const b = ctx.body;
  const p = await first<any>(ctx.db, 'SELECT * FROM products WHERE id = ?', String(b.product ?? ''));
  if (!p || !p.track_stock || p.kind === 'fuel') throw bad('Choose a stocked product (fuel is corrected with tank dips)');
  const type = String(b.type);
  if (!['usage', 'waste', 'adjustment'].includes(type)) throw bad('Choose usage, waste or count');
  if (p.business_id === 'restaurant') throw bad('The restaurant does not keep stock');
  const business = requireBiz(ctx, p.business_id, type === 'adjustment' ? 'catalog' : 'stock');
  const date = entryDate(b.date);
  await assertDayOpen(ctx.db, business, date);
  const reason = str(b.reason, 'Reason', { required: type !== 'usage', max: 300 });
  const change = type === 'adjustment'
    ? round3(qty(b.countedQty, 'Counted quantity', { min: 0 }) - p.stock_qty)
    : -qty(b.qty, 'Quantity', { positive: true });
  if (change === 0) throw bad('The counted quantity is the same as the system quantity');
  const value = Math.round(change * p.avg_cost);
  const id = newId();
  const labels: Record<string, string> = { usage: 'Kitchen usage', waste: 'Waste/damage', adjustment: 'Stock count correction' };
  const tx = new Tx(ctx.db, ctx.user);
  tx.stock({ business, product: p.id, date, type, qty: change, unitCost: p.avg_cost, value, refType: 'stock', refId: id, reason });
  tx.journal({ business, date, type: `stock_${type}`, refType: 'stock', refId: id, memo: `${labels[type]}: ${Math.abs(change)} ${p.unit} ${p.name}${reason ? ` — ${reason}` : ''}`, amount: Math.abs(value) },
    [{ account: 'inventory', amount: value }, { account: type === 'usage' ? 'cogs' : 'stock_loss', amount: -value, category: labels[type] }]);
  tx.audit(type, 'stock', p.id, business, { product: p.name, change, value, reason });
  return tx.commit(idemKey(ctx), { id, change, value });
}

export async function stockMovements(ctx: Ctx) {
  const scope = bizScope(ctx, ctx.url.searchParams.get('business')).filter((b) => seesMoney(ctx.user, b));   // values: not for fuel Sales
  if (!scope.length) throw new HttpError(403, 'You do not have permission for this');
  const product = ctx.url.searchParams.get('product');
  return all(ctx.db,
    `SELECT m.*, p.name AS product_name, p.unit, t.name AS tank_name, u.full_name AS created_by_name
     FROM stock_movements m JOIN products p ON p.id = m.product_id LEFT JOIN fuel_tanks t ON t.id = m.tank_id JOIN users u ON u.id = m.created_by
     WHERE m.business_id IN (${placeholders(scope)}) ${product ? 'AND m.product_id = ?' : ''}
     ORDER BY m.created_at DESC LIMIT 300`, ...scope, ...(product ? [product] : []));
  // (indexes: business_id + created_at, product_id + created_at — reads only the 300 rows shown)
}

// ── Customers & suppliers ───────────────────────────────────────
// Each customer/supplier belongs to the business(es) it is linked to
// (customer_businesses / supplier_businesses). Lists, edits and statements
// only reach the businesses the user works in AND the record is linked to.
function party(kind: 'customer' | 'supplier') {
  const table = kind === 'customer' ? 'customers' : 'suppliers';
  const links = `${kind}_businesses`;
  const account = kind === 'customer' ? 'receivable' : 'payable';
  const col = `${kind}_id`;
  const sign = kind === 'customer' ? 1 : -1;
  // Fuel attendants add the customers they give fuel on credit to.
  // Suppliers exist only where stock is bought (store and fuel station), not in the restaurant:
  // whoever buys stock or keeps the inventory can see and add them.
  const perms: Perm[] = kind === 'customer' ? ['sell', 'fuel', 'reports'] : ['purchase', 'stock'];
  const mayManage = (ctx: Ctx, business: string) => perms.some((p) => can(ctx.user, p, business));
  const linkedTo = async (ctx: Ctx, id: string) =>
    (await all<{ business_id: string }>(ctx.db, `SELECT business_id FROM ${links} WHERE ${col} = ?`, id)).map((r) => r.business_id);

  return {
    async list(ctx: Ctx) {
      // Suppliers: only in businesses where this person buys stock or keeps the inventory.
      const scope = bizScope(ctx, ctx.url.searchParams.get('business')).filter((b) => kind === 'customer' || mayManage(ctx, b));
      if (!scope.length) throw new HttpError(403, 'You do not have permission for this action');
      // Fuel station Sales see the customers (to sell on credit and collect), not what they owe.
      const hidden = scope.every((b) => !seesMoney(ctx.user, b));
      // Balances only from the businesses whose money this person may see.
      const bal = hidden ? scope : scope.filter((b) => seesMoney(ctx.user, b));
      // Balances come from the running totals (account_balances), not the full history.
      // A charge raises a customer's balance but lowers a supplier's (amounts are + debit / − credit).
      const [charge, payment] = kind === 'customer' ? ['last_increase', 'last_decrease'] : ['last_decrease', 'last_increase'];
      const rows = await all<any>(ctx.db,
        `SELECT c.*, COALESCE(b.balance, 0) AS balance, b.last_charge, b.last_payment,
                (SELECT GROUP_CONCAT(x.business_id) FROM ${links} x WHERE x.${col} = c.id) AS business_list
         FROM ${table} c
         LEFT JOIN (
           SELECT ${col} AS id, ${sign} * SUM(balance) AS balance, MAX(${charge}) AS last_charge, MAX(${payment}) AS last_payment
           FROM account_balances WHERE account = '${account}' AND business_id IN (${placeholders(bal)}) GROUP BY ${col}
         ) b ON b.id = c.id
         WHERE c.id IN (SELECT ${col} FROM ${links} WHERE business_id IN (${placeholders(scope)}))
           AND c.deleted_at IS ${ctx.url.searchParams.get('deleted') === '1' ? 'NOT NULL' : 'NULL'}
         ORDER BY c.active DESC, c.name`, ...bal, ...scope);
      for (const r of rows) r.businesses = String(r.business_list ?? '').split(',').filter(Boolean);
      // Customers: what they owe in Shillings too, kept apart (never converted or added to the dollars).
      if (kind === 'customer' && rows.length) {
        const slsh = await all<any>(ctx.db, `SELECT customer_id, SUM(CASE kind WHEN 'debt' THEN amount ELSE -amount END) AS owed, MAX(entry_date) AS last
          FROM slsh_entries WHERE status = 'completed' AND business_id IN (${placeholders(bal)}) GROUP BY customer_id`, ...bal);
        const by = new Map(slsh.map((x) => [x.customer_id, x]));
        for (const r of rows) { r.balance_slsh = by.get(r.id)?.owed ?? 0; r.last_slsh = by.get(r.id)?.last ?? null; }
        // When each was last reminded on WhatsApp (and how many times).
        const rem = await all<any>(ctx.db, `SELECT customer_id, MAX(sent_at) AS last, COUNT(*) AS n FROM debt_reminders
          WHERE business_id IN (${placeholders(scope)}) GROUP BY customer_id`, ...scope);
        const rby = new Map(rem.map((x) => [x.customer_id, x]));
        for (const r of rows) { r.last_reminded = rby.get(r.id)?.last ?? null; r.reminders = rby.get(r.id)?.n ?? 0; }
      }
      if (hidden) for (const r of rows) { r.balance = null; r.balance_slsh = null; r.last_charge = null; r.last_payment = null; r.last_slsh = null; r.money_hidden = true; }
      return rows;
    },
    async create(ctx: Ctx) {
      const business = String(ctx.body.business ?? '');
      requireBiz(ctx, business, perms.find((p) => can(ctx.user, p, business)) ?? perms[0]);
      const id = newId();
      const tx = new Tx(ctx.db, ctx.user);
      tx.run(`INSERT INTO ${table} (id, name, phone, notes, created_at, created_by) VALUES (?,?,?,?,?,?)`,
        id, str(ctx.body.name, 'Name', { required: true, max: 120 }), str(ctx.body.phone, 'Phone', { max: 40 }), str(ctx.body.notes, 'Notes', { max: 500 }), nowIso(), ctx.user.id);
      tx.run(`INSERT INTO ${links} (${col}, business_id) VALUES (?,?)`, id, business);
      tx.audit('create', kind, id, business, { name: ctx.body.name });
      // A new customer who already owes money (an old debt): added with them, in the same save.
      if (kind === 'customer' && Number(String(ctx.body.openingDebtSlsh ?? '').replace(/,/g, '')) > 0) {
        requireBiz(ctx, business, business === 'fuel' ? 'fuel' : 'sell');
        const date = entryDate(ctx.body.date);
        await assertDayOpen(ctx.db, business, date);
        addSlshDebt(tx, { id: newId(), business, customer: { id, name: String(ctx.body.name).trim() }, date,
          amount: shillings(ctx.body.openingDebtSlsh, 'Already owes (SLSH)'), note: str(ctx.body.debtNote, 'What is it for', { max: 300 }) ?? 'Old debt', userId: ctx.user.id });
      }
      if (kind === 'customer' && Number(ctx.body.openingDebt) > 0) {
        requireBiz(ctx, business, business === 'fuel' ? 'fuel' : 'sell');
        const date = entryDate(ctx.body.date);
        await assertDayOpen(ctx.db, business, date);
        addManualDebt(tx, { id: newId(), business, customer: { id, name: String(ctx.body.name).trim() }, date,
          amount: cents(ctx.body.openingDebt, 'Already owes', { min: 1 }), note: str(ctx.body.debtNote, 'What is it for', { max: 300 }) ?? 'Old debt', userId: ctx.user.id });
      }
      return tx.commit(idemKey(ctx), { id });
    },
    async update(ctx: Ctx) {
      const c = await first<any>(ctx.db, `SELECT * FROM ${table} WHERE id = ?`, ctx.params.id);
      if (!c) throw new HttpError(404, 'Not found');
      const linked = await linkedTo(ctx, c.id);
      // Only someone working in a business this record belongs to may change it.
      if (!linked.some((b) => ctx.user.businesses.includes(b) && mayManage(ctx, b))) throw new HttpError(404, 'Not found');
      if (c.deleted_at) throw new HttpError(409, 'This record is deleted. Restore it first.');
      const b = ctx.body;
      const tx = new Tx(ctx.db, ctx.user);
      tx.run(`UPDATE ${table} SET name = ?, phone = ?, notes = ?, active = ? WHERE id = ?`,
        str(b.name ?? c.name, 'Name', { required: true, max: 120 }), str(b.phone ?? c.phone, 'Phone', { max: 40 }),
        str(b.notes ?? c.notes, 'Notes', { max: 500 }), b.active === undefined ? c.active : bool(b.active) ? 1 : 0, c.id);
      // The owner can share a record with another business, or remove it from one where nothing is owed.
      if (Array.isArray(b.businesses)) {
        if (!ctx.user.owner) throw new HttpError(403, 'Only the owner can change which businesses this belongs to');
        const next = [...new Set<string>(b.businesses.map(String))].filter((x) => BUSINESSES.includes(x));
        if (!next.length) throw bad('Choose at least one business');
        for (const gone of linked.filter((x) => !next.includes(x))) {
          const owed = await first<{ v: number }>(ctx.db, `SELECT COALESCE(SUM(balance), 0) AS v FROM account_balances WHERE business_id = ? AND account = '${account}' AND ${col} = ?`, gone, c.id);
          if (owed?.v || (kind === 'customer' && await slshOwed(ctx.db, gone, c.id))) throw bad(`Cannot remove it from ${gone}: there is still a balance there`);
          tx.run(`DELETE FROM ${links} WHERE ${col} = ? AND business_id = ?`, c.id, gone);
        }
        for (const add of next.filter((x) => !linked.includes(x))) tx.run(`INSERT INTO ${links} (${col}, business_id) VALUES (?,?)`, c.id, add);
      }
      tx.audit('update', kind, c.id, null, { before: { ...c, businesses: linked }, after: b });
      return tx.commit(null, { id: c.id });
    },
    /**
     * Delete: only when nothing is owed in any business. Never used → removed for good; used in sales,
     * purchases, payments or the books → marked deleted (gone from lists and pickers, statements stay).
     */
    async remove(ctx: Ctx) {
      const c = await first<any>(ctx.db, `SELECT * FROM ${table} WHERE id = ?`, ctx.params.id);
      if (!c) throw new HttpError(404, 'Not found');
      const linked = await linkedTo(ctx, c.id);
      if (!linked.some((b) => ctx.user.businesses.includes(b) && mayManage(ctx, b))) throw new HttpError(404, 'Not found');
      if (c.deleted_at) throw new HttpError(409, 'Already deleted');
      const shows = linked.every((b) => seesMoney(ctx.user, b));   // fuel Sales are not told the amount
      const owed = await first<{ v: number }>(ctx.db, `SELECT COALESCE(SUM(balance), 0) AS v FROM account_balances WHERE account = '${account}' AND ${col} = ?`, c.id);
      if (kind === 'customer') {
        const s = await first<{ v: number }>(ctx.db, `SELECT COALESCE(SUM(CASE kind WHEN 'debt' THEN amount ELSE -amount END), 0) AS v FROM slsh_entries WHERE customer_id = ? AND status = 'completed'`, c.id);
        if (s?.v) throw new HttpError(409, shows ? `${c.name} still owes ${s.v.toLocaleString('en-US')} SLSH. Collect it (or record the payment) before deleting.` : `${c.name} still owes money. Collect it before deleting.`);
      }
      if (owed?.v) {
        const amount = (Math.abs(owed.v) / 100).toFixed(2);
        if (!shows) throw new HttpError(409, `${c.name} still owes money. Collect it before deleting.`);
        throw new HttpError(409, kind === 'customer' ? `${c.name} still owes ${amount}. Collect it (or record the payment) before deleting.` : `We still owe ${c.name} ${amount}. Pay it before deleting.`);
      }
      const refs = kind === 'customer'
        ? ['sales', 'money_movements', 'customer_debts', 'slsh_entries', 'debt_reminders', 'fuel_shift_payments', 'journal_lines', 'fuel_sales', 'duty_sales']
        : ['purchases', 'expenses', 'money_movements', 'journal_lines', 'fuel_stock_log'];
      const used = await first<{ n: number }>(ctx.db, `SELECT ${refs.map((t) => `(SELECT COUNT(*) FROM ${t} WHERE ${col} = ?1)`).join(' + ')} AS n`, c.id);
      const tx = new Tx(ctx.db, ctx.user);
      if (!used?.n) {
        tx.run(`DELETE FROM ${links} WHERE ${col} = ?`, c.id);
        tx.run(`DELETE FROM ${table} WHERE id = ?`, c.id);
      } else {
        tx.run(`UPDATE ${table} SET deleted_at = ?, deleted_by = ?, active = 0 WHERE id = ?`, nowIso(), ctx.user.id, c.id);
      }
      tx.audit('delete', kind, c.id, null, { name: c.name, removed: !used?.n });
      return tx.commit(idemKey(ctx), { id: c.id, removed: !used?.n });
    },
    async restore(ctx: Ctx) {
      const c = await first<any>(ctx.db, `SELECT * FROM ${table} WHERE id = ?`, ctx.params.id);
      if (!c) throw new HttpError(404, 'Not found');
      const linked = await linkedTo(ctx, c.id);
      if (!linked.some((b) => ctx.user.businesses.includes(b) && mayManage(ctx, b))) throw new HttpError(404, 'Not found');
      if (!c.deleted_at) throw new HttpError(409, 'Not deleted');
      const tx = new Tx(ctx.db, ctx.user);
      tx.run(`UPDATE ${table} SET deleted_at = NULL, deleted_by = NULL, active = 1 WHERE id = ?`, c.id);
      tx.audit('restore', kind, c.id, null, { name: c.name });
      return tx.commit(null, { id: c.id });
    },
    /** Every charge and payment with a running balance, in the businesses asked for. */
    async statement(ctx: Ctx) {
      const c = await first<any>(ctx.db, `SELECT * FROM ${table} WHERE id = ?`, ctx.params.id);
      if (!c) throw new HttpError(404, 'Not found');
      const linked = await linkedTo(ctx, c.id);
      const scope = bizScope(ctx, ctx.url.searchParams.get('business')).filter((b) => linked.includes(b) && seesMoney(ctx.user, b));
      if (!scope.length) throw new HttpError(404, 'Not found');
      const lines = await all<any>(ctx.db,
        `SELECT l.entry_date, l.business_id, ${sign} * l.amount AS amount, e.memo, e.type, e.ref_type, e.ref_id, e.created_at
         FROM journal_lines l JOIN journal_entries e ON e.id = l.entry_id
         WHERE l.${col} = ? AND l.account = '${account}' AND l.business_id IN (${placeholders(scope)})
         ORDER BY l.entry_date, e.created_at, l.id`, c.id, ...scope);
      let running = 0;
      for (const l of lines) l.balance = running += l.amount;
      if (kind !== 'customer') return { [kind]: c, lines, balance: running };
      // The Shilling account: its own lines and running balance (cancelled entries shown, not counted).
      const sl = await all<any>(ctx.db, `SELECT e.id, e.entry_date, e.business_id, e.kind, e.amount, e.note, e.status, e.void_reason, e.created_at, pm.name AS method_name
        FROM slsh_entries e LEFT JOIN payment_methods pm ON pm.id = e.method_id
        WHERE e.customer_id = ? AND e.business_id IN (${placeholders(scope)}) ORDER BY e.entry_date, e.created_at`, c.id, ...scope);
      let s = 0;
      for (const l of sl) { if (l.status === 'completed') s += l.kind === 'debt' ? l.amount : -l.amount; l.balance = s; }
      return { [kind]: c, lines, balance: running, slsh: { lines: sl, balance: s } };
    },
  };
}
/**
 * POST /customers/bulk { business, date?, rows: [{ row, name, phone?, owes?, notes? }] } — up to 25 per request,
 * all or nothing. The same name with the same phone (or both without a phone) already in this business is refused.
 * "owes" is an old debt, added as a debt by hand (not a sale).
 */
async function bulkCreateCustomers(ctx: Ctx) {
  const b = ctx.body;
  const business = requireBiz(ctx, b.business, b.business === 'fuel' ? 'fuel' : 'sell');
  const rows = Array.isArray(b.rows) ? b.rows : [];
  if (!rows.length) throw bad('No rows to upload');
  if (rows.length > 25) throw bad('At most 25 rows per request');
  const date = entryDate(b.date);
  const keyOf = (name: string, phone: string | null) => `${name.trim().toLowerCase()}|${String(phone ?? '').replace(/\D/g, '')}`;
  const existing = new Set((await all<any>(ctx.db, `SELECT c.name, c.phone FROM customers c JOIN customer_businesses l ON l.customer_id = c.id AND l.business_id = ?
    WHERE c.deleted_at IS NULL`, business)).map((r) => keyOf(r.name, r.phone)));
  const seen = new Set<string>();
  const items = rows.map((r: any, i: number) => {
    const at = `Row ${Number(r.row) || i + 1}`;
    const name = str(r.name, `${at}: name`, { required: true, max: 120 })!;
    const phone = str(r.phone, `${at}: phone`, { max: 40 });
    const key = keyOf(name, phone);
    if (existing.has(key)) throw new HttpError(409, `${at}: “${name}” is already in your customers`);
    if (seen.has(key)) throw bad(`${at}: “${name}” is in the file twice`);
    seen.add(key);
    const owes = r.owes === undefined || r.owes === null || r.owes === '' || Number(r.owes) === 0 ? 0 : cents(r.owes, `${at}: already owes (USD)`, { min: 1 });
    const blank = (v: unknown) => v === undefined || v === null || String(v).trim() === '' || Number(String(v).replace(/,/g, '')) === 0;
    const owesSlsh = blank(r.owesSlsh) ? 0 : shillings(r.owesSlsh, `${at}: already owes (SLSH)`);
    return { id: newId(), name, phone, notes: str(r.notes, `${at}: notes`, { max: 500 }), owes, owesSlsh };
  });
  if (items.some((i: any) => i.owes > 0 || i.owesSlsh > 0)) await assertDayOpen(ctx.db, business, date);
  const tx = new Tx(ctx.db, ctx.user);
  for (const it of items) {
    tx.run('INSERT INTO customers (id, name, phone, notes, created_at, created_by) VALUES (?,?,?,?,?,?)', it.id, it.name, it.phone, it.notes, nowIso(), ctx.user.id);
    tx.run('INSERT INTO customer_businesses (customer_id, business_id) VALUES (?,?)', it.id, business);
    if (it.owes > 0) addManualDebt(tx, { id: newId(), business, customer: { id: it.id, name: it.name }, date, amount: it.owes, note: 'Old debt (bulk upload)', userId: ctx.user.id });
    if (it.owesSlsh > 0) addSlshDebt(tx, { id: newId(), business, customer: { id: it.id, name: it.name }, date, amount: it.owesSlsh, note: 'Old debt (bulk upload)', userId: ctx.user.id });
  }
  const owed = items.reduce((t: number, i: any) => t + i.owes, 0);
  const owedSlsh = items.reduce((t: number, i: any) => t + i.owesSlsh, 0);
  tx.audit('bulk_create', 'customer', items[0].id, business, { count: items.length, names: items.map((i: any) => i.name), owed });
  return tx.commit(idemKey(ctx), { count: items.length, owed, owedSlsh, ids: items.map((i: any) => i.id) });
}
export const customers = { ...party('customer'), bulk: bulkCreateCustomers };
export const suppliers = party('supplier');

// ── Payment methods ─────────────────────────────────────────────
export const listMethods = (ctx: Ctx) => all(ctx.db, 'SELECT * FROM payment_methods ORDER BY active DESC, sort, name');

export async function createMethod(ctx: Ctx) {
  const name = str(ctx.body.name, 'Name', { required: true, max: 40 })!;
  const id = name.toLowerCase().replace(/[^a-z0-9]+/g, '_').replace(/^_|_$/g, '') || newId();
  const tx = new Tx(ctx.db, ctx.user);
  tx.run('INSERT INTO payment_methods (id, name, sort) VALUES (?, ?, (SELECT COALESCE(MAX(sort), 0) + 1 FROM payment_methods))', id, name);
  tx.audit('create', 'payment_method', id, null, { name });
  return tx.commit(null, { id });
}

export async function updateMethod(ctx: Ctx) {
  const m = await first<any>(ctx.db, 'SELECT * FROM payment_methods WHERE id = ?', ctx.params.id);
  if (!m) throw new HttpError(404, 'Not found');
  if (m.id === 'cash' && !bool(ctx.body.active ?? 1)) throw bad('Cash cannot be turned off');
  const tx = new Tx(ctx.db, ctx.user);
  tx.run('UPDATE payment_methods SET name = ?, active = ? WHERE id = ?', str(ctx.body.name ?? m.name, 'Name', { required: true, max: 40 }),
    ctx.body.active === undefined ? m.active : bool(ctx.body.active) ? 1 : 0, m.id);
  tx.audit('update', 'payment_method', m.id, null, ctx.body);
  return tx.commit(null, { id: m.id });
}

// ── Fuel tanks & pumps ──────────────────────────────────────────
export async function fuelSetup(ctx: Ctx) {
  bizScope(ctx, 'fuel');
  // Tanks with their litres and cost: for those who buy fuel or keep the stock (not Sales).
  if (!can(ctx.user, 'purchase', 'fuel') && !can(ctx.user, 'stock', 'fuel')) throw new HttpError(403, 'You do not have permission for this');
  const [tanks, pumps] = await Promise.all([
    all(ctx.db, `SELECT t.*, p.name AS fuel_name, p.sale_price, p.avg_cost, p.unit FROM fuel_tanks t JOIN products p ON p.id = t.product_id ORDER BY t.active DESC, t.name`),
    all(ctx.db, `SELECT pu.*, t.name AS tank_name, t.product_id, p.name AS fuel_name, p.sale_price FROM fuel_pumps pu JOIN fuel_tanks t ON t.id = pu.tank_id
                 JOIN products p ON p.id = t.product_id ORDER BY pu.active DESC, pu.name`),
  ]);
  return { tanks, pumps };
}

export async function createTank(ctx: Ctx) {
  requireBiz(ctx, 'fuel', 'catalog');
  const b = ctx.body;
  const p = await first<any>(ctx.db, `SELECT * FROM products WHERE id = ? AND kind = 'fuel'`, String(b.product ?? ''));
  if (!p) throw bad('Choose the fuel type');
  const id = newId();
  const name = str(b.name, 'Tank name', { required: true, max: 60 })!;
  const opening = qty(b.openingQty ?? 0, 'Litres in the tank now', { min: 0 });
  const date = entryDate(b.date);
  const tx = new Tx(ctx.db, ctx.user);
  tx.run('INSERT INTO fuel_tanks (id, business_id, product_id, name, capacity, created_at) VALUES (?,?,?,?,?,?)',
    id, 'fuel', p.id, name, qty(b.capacity ?? 0, 'Capacity', { min: 0 }), nowIso());
  if (opening > 0) {
    const unitCost = costCents(b.openingCost, 'Cost per litre');
    // New average cost across all tanks of this fuel.
    const avg = p.stock_qty > 0 ? (p.stock_qty * p.avg_cost + opening * unitCost) / (p.stock_qty + opening) : unitCost;
    const value = Math.round(opening * unitCost);
    tx.run('UPDATE products SET avg_cost = ? WHERE id = ?', avg, p.id);
    tx.stock({ business: 'fuel', product: p.id, tank: id, date, type: 'opening', qty: opening, unitCost, value, refType: 'tank', refId: id, reason: 'Opening stock' });
    tx.journal({ business: 'fuel', date, type: 'opening_stock', refType: 'tank', refId: id, memo: `Opening fuel stock: ${name} (${opening} L ${p.name})`, amount: value },
      [{ account: 'inventory', amount: value }, { account: 'owner', amount: -value }]);
  }
  tx.audit('create', 'fuel_tank', id, 'fuel', { name, product: p.name, opening });
  return tx.commit(idemKey(ctx), { id });
}

export async function updateTank(ctx: Ctx) {
  requireBiz(ctx, 'fuel', 'catalog');
  const t = await first<any>(ctx.db, 'SELECT * FROM fuel_tanks WHERE id = ?', ctx.params.id);
  if (!t) throw new HttpError(404, 'Tank not found');
  const tx = new Tx(ctx.db, ctx.user);
  tx.run('UPDATE fuel_tanks SET name = ?, capacity = ?, active = ? WHERE id = ?', str(ctx.body.name ?? t.name, 'Tank name', { required: true, max: 60 }),
    qty(ctx.body.capacity ?? t.capacity, 'Capacity', { min: 0 }), ctx.body.active === undefined ? t.active : bool(ctx.body.active) ? 1 : 0, t.id);
  tx.audit('update', 'fuel_tank', t.id, 'fuel', ctx.body);
  return tx.commit(null, { id: t.id });
}

export async function createPump(ctx: Ctx) {
  requireBiz(ctx, 'fuel', 'catalog');
  const b = ctx.body;
  const t = await first<any>(ctx.db, 'SELECT * FROM fuel_tanks WHERE id = ? AND active = 1', String(b.tank ?? ''));
  if (!t) throw bad('Choose the tank this pump draws from');
  const id = newId();
  const tx = new Tx(ctx.db, ctx.user);
  tx.run('INSERT INTO fuel_pumps (id, business_id, tank_id, name, last_meter, created_at) VALUES (?,?,?,?,?,?)',
    id, 'fuel', t.id, str(b.name, 'Pump name', { required: true, max: 60 }), qty(b.meter ?? 0, 'Current meter reading', { min: 0 }), nowIso());
  tx.audit('create', 'fuel_pump', id, 'fuel', b);
  return tx.commit(idemKey(ctx), { id });
}

/** Rename / deactivate a pump, or reset its meter (e.g. meter replaced) with a reason. */
export async function updatePump(ctx: Ctx) {
  requireBiz(ctx, 'fuel', 'catalog');
  const p = await first<any>(ctx.db, 'SELECT * FROM fuel_pumps WHERE id = ?', ctx.params.id);
  if (!p) throw new HttpError(404, 'Pump not found');
  const b = ctx.body;
  const meter = b.meter === undefined ? p.last_meter : qty(b.meter, 'Meter reading', { min: 0 });
  if (meter !== p.last_meter && !str(b.reason, 'Reason')) throw bad('Give a reason for changing the meter reading');
  const tx = new Tx(ctx.db, ctx.user);
  tx.run('UPDATE fuel_pumps SET name = ?, active = ?, last_meter = ? WHERE id = ?', str(b.name ?? p.name, 'Pump name', { required: true, max: 60 }),
    b.active === undefined ? p.active : bool(b.active) ? 1 : 0, meter, p.id);
  tx.audit(meter !== p.last_meter ? 'meter_reset' : 'update', 'fuel_pump', p.id, 'fuel', { oldMeter: p.last_meter, meter, reason: b.reason });
  return tx.commit(null, { id: p.id });
}
