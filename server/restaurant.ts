// Restaurant & Cafe only: tables and open orders (send now, pay later).
// Every endpoint here is fixed to the restaurant business.

import { prepareSale } from './ops';
import { HttpError, Tx, all, allByIds, bad, bool, first, idemKey, menuPriceCents, newId, nowIso, qty, rateOf, requireBiz, str, today, type Ctx } from './lib';

const R = 'restaurant';

// ── Tables ──────────────────────────────────────────────────────
export async function listTables(ctx: Ctx) {
  requireBiz(ctx, R, 'sell');
  return all(ctx.db, `SELECT t.*, o.id AS order_id, o.created_at AS order_since FROM restaurant_tables t
                      LEFT JOIN open_orders o ON o.table_id = t.id AND o.status = 'open'
                      WHERE t.business_id = 'restaurant' ORDER BY t.active DESC, t.sort, t.name`);
}

export async function createTable(ctx: Ctx) {
  requireBiz(ctx, R, 'catalog');
  const id = newId();
  const tx = new Tx(ctx.db, ctx.user);
  tx.run(`INSERT INTO restaurant_tables (id, name, seats, sort, created_at) VALUES (?,?,?, (SELECT COALESCE(MAX(sort), 0) + 1 FROM restaurant_tables), ?)`,
    id, str(ctx.body.name, 'Table name', { required: true, max: 40 }), Math.max(0, Math.round(Number(ctx.body.seats ?? 4)) || 0), nowIso());
  tx.audit('create', 'table', id, R, ctx.body);
  return tx.commit(idemKey(ctx), { id });
}

export async function updateTable(ctx: Ctx) {
  requireBiz(ctx, R, 'catalog');
  const t = await first<any>(ctx.db, `SELECT * FROM restaurant_tables WHERE id = ? AND business_id = 'restaurant'`, ctx.params.id);
  if (!t) throw new HttpError(404, 'Table not found');
  const tx = new Tx(ctx.db, ctx.user);
  tx.run('UPDATE restaurant_tables SET name = ?, seats = ?, active = ? WHERE id = ?', str(ctx.body.name ?? t.name, 'Table name', { required: true, max: 40 }),
    Math.max(0, Math.round(Number(ctx.body.seats ?? t.seats)) || 0), ctx.body.active === undefined ? t.active : bool(ctx.body.active) ? 1 : 0, t.id);
  tx.audit('update', 'table', t.id, R, ctx.body);
  return tx.commit(null, { id: t.id });
}

// ── Customer name typed at the till ─────────────────────────────
/**
 * The till has no list of customers to choose from: staff type any name, or none. Only a
 * debt (part of the bill not paid) needs a customer, so then the typed name is looked up
 * in the restaurant's customers (same name, any capitals) and added when it is new.
 */
async function customerFromName(ctx: Ctx, pay: any) {
  if (!pay || pay.customer || !pay.customerName) return pay;
  const name = str(pay.customerName, 'Customer name', { max: 120 });
  if (!name) return pay;
  const found = await first<{ id: string }>(ctx.db, `SELECT c.id FROM customers c JOIN customer_businesses l ON l.customer_id = c.id AND l.business_id = ?
    WHERE c.active = 1 AND c.deleted_at IS NULL AND LOWER(TRIM(c.name)) = LOWER(?) ORDER BY c.created_at LIMIT 1`, R, name);
  if (found) return { ...pay, customer: found.id };
  const id = newId();
  const tx = new Tx(ctx.db, ctx.user);
  tx.run('INSERT INTO customers (id, name, created_at, created_by) VALUES (?,?,?,?)', id, name, nowIso(), ctx.user.id);
  tx.run('INSERT INTO customer_businesses (customer_id, business_id) VALUES (?,?)', id, R);
  tx.audit('create', 'customer', id, R, { name, from: 'till' });
  await tx.commit(null, { id });
  return { ...pay, customer: id };
}

// ── Open orders ─────────────────────────────────────────────────
async function orderItems(ctx: Ctx, list: unknown) {
  const items = Array.isArray(list) ? list : [];
  if (!items.length) throw bad('Add at least one item');
  const menu = await allByIds<any>(ctx.db, (ph) => `SELECT id, name FROM products WHERE business_id = 'restaurant' AND kind = 'menu' AND active = 1 AND id IN (${ph})`,
    items.map((i: any) => String(i.product)));
  return items.map((i: any) => {
    const p = menu.find((m) => m.id === String(i.product));
    if (!p) throw bad('One of the items is not on the menu');
    return { product: p.id, qty: qty(i.qty, `Quantity of ${p.name}`, { positive: true }), note: str(i.note, 'Note', { max: 120 }) };
  });
}

async function openOrder(ctx: Ctx, id: string) {
  const o = await first<any>(ctx.db, `SELECT * FROM open_orders WHERE id = ? AND business_id = 'restaurant'`, id);
  if (!o) throw new HttpError(404, 'Order not found');
  if (o.status !== 'open') throw new HttpError(409, o.status === 'paid' ? 'This order is already paid' : 'This order was cancelled');
  return o;
}

async function tableById(ctx: Ctx, tableId: unknown) {
  if (!tableId) return null;
  const t = await first<any>(ctx.db, `SELECT * FROM restaurant_tables WHERE id = ? AND business_id = 'restaurant' AND active = 1`, String(tableId));
  if (!t) throw bad('Table not found');
  return t;
}

async function tableFree(ctx: Ctx, tableId: unknown, exceptOrder?: string) {
  const t = await tableById(ctx, tableId);
  if (!t) return null;
  const busy = await first<any>(ctx.db, `SELECT id FROM open_orders WHERE table_id = ? AND status = 'open' AND id <> ?`, t.id, exceptOrder ?? '');
  if (busy) throw new HttpError(409, `${t.name} already has an open order. Add to that order instead.`);
  return t;
}

export async function listOrders(ctx: Ctx) {
  requireBiz(ctx, R, 'sell');
  const orders = await all<any>(ctx.db, `SELECT o.*, t.name AS table_name, u.full_name AS created_by_name FROM open_orders o
    LEFT JOIN restaurant_tables t ON t.id = o.table_id JOIN users u ON u.id = o.created_by
    WHERE o.business_id = 'restaurant' AND o.status = 'open' ORDER BY o.created_at`);
  // All the open orders' items in one query, however many orders are open (no list of ids: the
  // database refuses more than 100 values in one query, which broke this past 100 open orders).
  const items = orders.length ? await all<any>(ctx.db, `SELECT i.*, p.name, p.sale_price, p.price_slsh, p.sku FROM open_order_items i JOIN products p ON p.id = i.product_id
    WHERE i.order_id IN (SELECT id FROM open_orders WHERE business_id = 'restaurant' AND status = 'open') ORDER BY i.rowid`) : [];
  const rate = await rateOf(ctx.db, R, today());
  for (const i of items) i.sale_price = menuPriceCents(i, rate);
  for (const o of orders) {
    o.items = items.filter((i) => i.order_id === o.id);
    o.total = o.items.reduce((s: number, i: any) => s + Math.round(i.qty * i.sale_price), 0);
    o.total_slsh = o.items.every((i: any) => i.price_slsh > 0) ? o.items.reduce((s: number, i: any) => s + Math.round(i.qty * i.price_slsh), 0) : null;
  }
  return orders;
}

/**
 * A new order. Sent to the kitchen and paid later, or — with `pay` (payments,
 * discount, customer) — paid at once: the order and its sale in one atomic save.
 */
export async function createOrder(ctx: Ctx) {
  requireBiz(ctx, R, 'sell');
  const items = await orderItems(ctx, ctx.body.items);
  const pay = ctx.body.pay && typeof ctx.body.pay === 'object' ? await customerFromName(ctx, ctx.body.pay) : null;
  // Paid at once, the order never holds the table; otherwise the table must be free.
  const table = pay ? await tableById(ctx, ctx.body.table) : await tableFree(ctx, ctx.body.table);
  const label = str(ctx.body.label, 'Name', { max: 60 });   // optional: table or name; every order has a number
  const note = str(ctx.body.note, 'Note', { max: 300 });
  const id = newId();
  const date = today();
  let tx: Tx;
  let sale: string | undefined;
  if (pay) {
    const s = await prepareSale(ctx, {
      ...pay, business: R, items: items.map((i) => ({ product: i.product, qty: i.qty })),
      note: [table?.name, label, note].filter(Boolean).join(' · ') || null,
    });
    tx = s.tx; sale = s.id;
  } else tx = new Tx(ctx.db, ctx.user);
  // Order numbers restart every day (#1, #2, …) so they are easy to call out.
  tx.run(`INSERT INTO open_orders (id, table_id, label, note, order_date, number, status, created_by, created_at, updated_at, closed_by, closed_at)
          VALUES (?,?,?,?,?, (SELECT COALESCE(MAX(number), 0) + 1 FROM open_orders WHERE business_id = 'restaurant' AND order_date = ?), ?,?,?,?,?,?)`,
    id, table?.id, label, note, date, date, pay ? 'paid' : 'open', ctx.user.id, nowIso(), nowIso(), pay ? ctx.user.id : null, pay ? nowIso() : null);
  for (const i of items) tx.run('INSERT INTO open_order_items (id, order_id, product_id, qty, note) VALUES (?,?,?,?,?)', newId(), id, i.product, i.qty, i.note);
  if (sale) tx.run('INSERT INTO order_sales (order_id, sale_id) VALUES (?,?)', id, sale);
  tx.audit('create', 'order', id, R, { table: table?.name, label, items: items.length, paid: Boolean(pay) });
  try {
    const r: any = await tx.commit(idemKey(ctx), { id, sale });
    const row = await first<any>(ctx.db, 'SELECT id, number FROM open_orders WHERE id = ?', r.id);
    return { ...row, sale: r.sale };
  } catch (e: any) {
    if (String(e?.message).includes('already exists')) throw new HttpError(409, 'That table already has an open order');
    throw e;
  }
}

/** Replace the items (and table/name/note) of an open order. */
export async function updateOrder(ctx: Ctx) {
  requireBiz(ctx, R, 'sell');
  const o = await openOrder(ctx, ctx.params.id);
  const items = await orderItems(ctx, ctx.body.items);
  const table = ctx.body.table === undefined ? (o.table_id ? { id: o.table_id } : null) : await tableFree(ctx, ctx.body.table, o.id);
  const label = ctx.body.label === undefined ? o.label : str(ctx.body.label, 'Name', { max: 60 });
  const tx = new Tx(ctx.db, ctx.user);
  tx.run(`UPDATE open_orders SET table_id = ?, label = ?, note = ?, updated_at = ? WHERE id = ? AND status = 'open'`,
    table?.id ?? null, label, ctx.body.note === undefined ? o.note : str(ctx.body.note, 'Note', { max: 300 }), nowIso(), o.id);
  tx.run('DELETE FROM open_order_items WHERE order_id = ?', o.id);
  for (const i of items) tx.run('INSERT INTO open_order_items (id, order_id, product_id, qty, note) VALUES (?,?,?,?,?)', newId(), o.id, i.product, i.qty, i.note);
  tx.audit('update', 'order', o.id, R, { items: items.map((i) => [i.product, i.qty]) });
  return tx.commit(null, { id: o.id });
}

export async function cancelOrder(ctx: Ctx) {
  requireBiz(ctx, R, 'sell');
  const o = await openOrder(ctx, ctx.params.id);
  const reason = str(ctx.body.reason, 'Reason', { required: true, max: 300 });
  const tx = new Tx(ctx.db, ctx.user);
  tx.run(`UPDATE open_orders SET status = 'cancelled', cancel_reason = ?, closed_by = ?, closed_at = ? WHERE id = ? AND status = 'open'`, reason, ctx.user.id, nowIso(), o.id);
  tx.audit('cancel', 'order', o.id, R, { reason });
  return tx.commit(idemKey(ctx), { id: o.id });
}

/** Pay an open order: it becomes a normal sale, in the same atomic save. */
export async function payOrder(ctx: Ctx) {
  requireBiz(ctx, R, 'sell');
  const o = await openOrder(ctx, ctx.params.id);
  // Items changed at the till just before paying are saved with the payment (one step).
  const changed = ctx.body.items === undefined ? null : await orderItems(ctx, ctx.body.items);
  const items = changed ? changed.map((i) => ({ product: i.product, qty: i.qty }))
    : await all<any>(ctx.db, 'SELECT product_id AS product, qty FROM open_order_items WHERE order_id = ?', o.id);
  const { tx, id } = await prepareSale(ctx, {
    ...(await customerFromName(ctx, ctx.body)), business: R, items,
    note: [o.label, o.note, ctx.body.note].filter(Boolean).join(' · ') || null,
  });
  if (changed) {
    tx.run('DELETE FROM open_order_items WHERE order_id = ?', o.id);
    for (const i of changed) tx.run('INSERT INTO open_order_items (id, order_id, product_id, qty, note) VALUES (?,?,?,?,?)', newId(), o.id, i.product, i.qty, i.note);
  }
  tx.run('INSERT INTO order_sales (order_id, sale_id) VALUES (?,?)', o.id, id);   // primary key: one payment per order
  tx.run(`UPDATE open_orders SET status = 'paid', closed_by = ?, closed_at = ? WHERE id = ? AND status = 'open'`, ctx.user.id, nowIso(), o.id);
  try {
    return await tx.commit(idemKey(ctx), { id, order: o.id });
  } catch (e: any) {
    if (String(e?.message).includes('already exists')) throw new HttpError(409, 'This order is already paid');
    throw e;
  }
}

// ── Takeaway (Safari) ─────────────────────────────────────────────
// Two charges in Shillings: a food box and a tea cup, each its own line on the sale (so the
// bill, the books and the reports show them). Kept as menu products hidden from the menu.
const SAFARI = [
  { sku: 'SAFARI_FOOD', name: 'Safari — food takeaway', slsh: 2000 },
  { sku: 'SAFARI_TEA', name: 'Safari — tea takeaway', slsh: 1000 },
] as const;

/** GET /restaurant/safari — the two takeaway charges (made on first use). */
export async function safari(ctx: Ctx) {
  requireBiz(ctx, R, 'sell');
  let rows = await all<any>(ctx.db, `SELECT id, sku, name, price_slsh, sale_price FROM products WHERE business_id = ? AND sku IN ('SAFARI_FOOD', 'SAFARI_TEA') AND deleted_at IS NULL`, R);
  const missing = SAFARI.filter((x) => !rows.some((r) => r.sku === x.sku));
  if (missing.length) {
    const rate = await rateOf(ctx.db, R, today());
    const tx = new Tx(ctx.db, ctx.user);
    for (const x of missing) {
      tx.run(`INSERT INTO products (id, business_id, name, category, kind, unit, sku, sale_price, avg_cost, track_stock, reorder_level, price_slsh, created_at, created_by)
              VALUES (?,?,?,'','menu','each',?,?,0,0,0,?,?,?)`, newId(), R, x.name, x.sku, rate ? Math.round((x.slsh / rate) * 100) : 0, x.slsh, nowIso(), ctx.user.id);
    }
    await tx.commit(null, {});
    rows = await all<any>(ctx.db, `SELECT id, sku, name, price_slsh, sale_price FROM products WHERE business_id = ? AND sku IN ('SAFARI_FOOD', 'SAFARI_TEA') AND deleted_at IS NULL`, R);
  }
  const rate = await rateOf(ctx.db, R, today());
  const pick = (sku: string) => { const r = rows.find((x) => x.sku === sku); return r ? { ...r, sale_price: menuPriceCents(r, rate) } : null; };
  return { food: pick('SAFARI_FOOD'), tea: pick('SAFARI_TEA'), rate };
}

/** PATCH /restaurant/safari { food, tea } — the takeaway charges in whole Shillings. */
export async function setSafari(ctx: Ctx) {
  requireBiz(ctx, R, 'catalog');
  await safari(ctx);
  const tx = new Tx(ctx.db, ctx.user);
  for (const [k, sku] of [['food', 'SAFARI_FOOD'], ['tea', 'SAFARI_TEA']] as const) {
    if (ctx.body[k] === undefined) continue;
    const v = Number(String(ctx.body[k]).replace(/,/g, ''));
    if (!(Number.isInteger(v) && v >= 0 && v <= 1e9)) throw bad('Takeaway charge: whole Shillings, e.g. 2,000');
    tx.run('UPDATE products SET price_slsh = ? WHERE business_id = ? AND sku = ?', v, R, sku);
  }
  tx.audit('update', 'safari', 'safari', R, ctx.body);
  return tx.commit(null, { ok: true });
}
