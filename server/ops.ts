// Sales, returns, purchases, expenses and money movements.
// Every operation is one atomic batch: the record, its stock movements, its
// balanced journal entry and its audit row are saved together or not at all.

import {
  HttpError, Tx, all, allByIds, assertDayOpen, seesMoney, bad, bizScope, can, cents, entryDate, expiryDate, first, idemKey, newId, nowIso, paymentMethod, placeholders,
  partyIn, qty, rateOf, menuPriceCents, requireBiz, round3, shillings, slshOwed, str, today, type Ctx, type Line,
} from './lib';
import { assertShiftCurrent } from './shifts';

/** Weighted-average cost update, run before stock is added (or removed with negative qty). */
const REPRICE = `UPDATE products SET avg_cost = CASE
    WHEN MAX(stock_qty, 0) + ? > 0.0005 THEN MAX((MAX(stock_qty, 0) * avg_cost + ?) / (MAX(stock_qty, 0) + ?), 0)
    ELSE avg_cost END WHERE id = ?`;

async function customerBalance(db: D1Database, business: string, customer: string) {
  const r = await first<{ b: number }>(db, `SELECT COALESCE(SUM(balance), 0) AS b FROM account_balances WHERE business_id = ? AND account = 'receivable' AND method_id = '' AND customer_id = ?`, business, customer);
  return r?.b ?? 0;
}
async function supplierBalance(db: D1Database, business: string, supplier: string) {
  const r = await first<{ b: number }>(db, `SELECT COALESCE(-SUM(balance), 0) AS b FROM account_balances WHERE business_id = ? AND account = 'payable' AND method_id = '' AND customer_id = '' AND supplier_id = ?`, business, supplier);
  return r?.b ?? 0;
}

function dateRange(ctx: Ctx) {
  const from = ctx.url.searchParams.get('from') || today(-30);
  const to = ctx.url.searchParams.get('to') || today();
  return { from, to };
}

// ── Sales ───────────────────────────────────────────────────────
export async function createSale(ctx: Ctx) {
  const { tx, id } = await prepareSale(ctx, ctx.body);
  return tx.commit(idemKey(ctx), { id });
}

/**
 * Validates a sale and collects all its statements in one Tx (not yet saved),
 * so callers like "pay an open order" can add their own statements to the
 * same atomic batch.
 */
/**
 * A discount given as a percentage (`discountPct`, 0–100) or an amount in cents (`discount`), on `gross` cents.
 * Rounded to the cent; never more than `gross`. The browser works it out the same way.
 */
export function discountOf(src: any, gross: number, name: string): { amount: number; pct: number | null } {
  const rawPct = src?.discountPct;
  if (rawPct !== undefined && rawPct !== null && rawPct !== '' && Number(rawPct) !== 0) {
    const pct = Number(rawPct);
    if (!(pct > 0 && pct <= 100)) throw bad(`${name}: a percentage between 0 and 100`);
    return { amount: Math.round((gross * pct) / 100), pct: Math.round(pct * 100) / 100 };
  }
  const amount = cents(src?.discount ?? 0, name);
  if (amount > gross) throw bad(`${name} is more than the ${name.startsWith('Discount on') ? 'line' : 'sale'}`);
  return { amount, pct: null };
}

/** The price of half a pack or a whole pack, or null when the product is not sold that way. */
export function tierPrice(p: any, tier: 'half' | 'whole'): number | null {
  if (p.wholesale) return null;
  // half = half a sack, or for goods sold as one item the offer (offer_units pieces).
  if (tier === 'half') return p.multi_price && p.half_price > 0 && (p.offer_units > 0 || p.pack_units > 0) ? p.half_price : null;
  if (!(p.pack_units > 0)) return null;
  if (p.pack_price > 0) return p.pack_price;
  // Products set up before the three prices: a whole pack at the retail price (1 haaf = 100 nus-rodol).
  return p.multi_price ? null : Math.round(p.pack_units * p.sale_price);
}

export async function prepareSale(ctx: Ctx, b: any) {
  const business = requireBiz(ctx, b.business, 'sell');
  if (business === 'fuel') throw bad('Fuel sales are recorded from pump meter readings');
  const date = entryDate(b.date);
  const items = Array.isArray(b.items) ? b.items : [];
  if (!items.length) throw bad('Add at least one item');
  // Everything to look up is read at the same time (one wait instead of one after another);
  // the checks below still run in their usual order.
  const payIn = (Array.isArray(b.payments) ? b.payments : []).map((pay: any) => ({ method: pay.method, amount: cents(pay.amount, 'Payment amount') }));
  const [productsR, rateR, methodsR, customerR, dayR, shiftR] = await Promise.allSettled([
    allByIds<any>(ctx.db, (ph) => `SELECT * FROM products WHERE business_id = ? AND active = 1 AND kind IN ('menu', 'item') AND id IN (${ph})`,
      items.map((i: any) => String(i.product)), [business]),
    business === 'restaurant' ? rateOf(ctx.db, business, date) : Promise.resolve(null),
    all<{ id: string }>(ctx.db, 'SELECT id FROM payment_methods WHERE active = 1'),
    partyIn(ctx.db, 'customer', b.customer, business),
    assertDayOpen(ctx.db, business, date),
    assertShiftCurrent(ctx, business),
  ]);
  const got = <T,>(r: PromiseSettledResult<T>): T => { if (r.status === 'rejected') throw r.reason; return r.value; };
  const products = got(productsR);
  // Restaurant: Shilling prices are turned into dollars at that day's rate.
  const rate = business === 'restaurant' && products.some((p) => p.price_slsh > 0) ? got(rateR) : null;
  if (products.some((p) => String(p.sku ?? '').startsWith('SAFARI_')) && !rate) throw bad('Set the restaurant exchange rate (Settings) to charge takeaway (Safari) in Shillings');
  // Restaurant: the Shilling price of each item, kept beside the dollar price (a dollar-only item at the
  // rate, rounded to 50 like the till shows it). Shilling totals are price × quantity, never from dollars.
  const rateAny = business === 'restaurant' ? got(rateR) : null;
  for (const p of products) {
    if (business !== 'restaurant') continue;
    p.unit_slsh = p.price_slsh > 0 ? p.price_slsh : rateAny ? Math.round((p.sale_price * rateAny) / 100 / 50) * 50 : null;
    p.sale_price = menuPriceCents(p, rate);
  }
  const lines = items.map((i: any) => {
    const p = products.find((x) => x.id === String(i.product));
    if (!p) throw bad('One of the items is not available for sale');
    const unitCost = p.track_stock ? p.avg_cost : 0;
    // Half a pack or a whole pack, at its own price: stock goes down by that many selling units.
    const tier = i.tier === 'half' || i.tier === 'whole' ? i.tier : 'retail';
    let q: number, gross: number, price: number, tierQty: number | null = null;
    if (tier !== 'retail') {
      const what = tier === 'half' && p.offer_units > 0 ? `offer of ${p.offer_units}` : `${tier === 'half' ? 'half ' : ''}${p.pack_name ?? 'pack'}`;
      const each = tierPrice(p, tier);
      if (each === null) throw bad(`${p.name} is not sold by the ${what}`);
      const n = qty(i.count, `How many ${what} of ${p.name}`, { positive: true });
      if (!Number.isInteger(n)) throw bad(`${p.name}: whole numbers of ${what} only (1, 2, 3 …)`);
      q = round3(n * (tier === 'half' ? (p.offer_units > 0 ? p.offer_units : p.pack_units / 2) : p.pack_units));
      gross = n * each; price = Math.round(gross / q); tierQty = n;
    } else {
      if (p.multi_price && !(p.sale_price > 0)) throw bad(`${p.name} is not sold in small amounts (it has no retail price)`);
      q = qty(i.qty, `Quantity of ${p.name}`, { positive: true });
      // Wholesale: whole units only (a full haaf, sack, kartoon) — never split, never a decimal.
      if (p.wholesale && !Number.isInteger(q)) throw bad(`${p.name} is sold wholesale: whole ${p.unit} only (1, 2, 3 …), not ${q}`);
      gross = Math.round(q * p.sale_price); price = p.sale_price;
    }
    const d = discountOf(i, gross, `Discount on ${p.name}`);
    const unitSlsh = p.unit_slsh ?? null;
    const lineSlsh = unitSlsh === null ? null : Math.round(q * unitSlsh) - (d.amount && rateAny ? Math.round((d.amount * rateAny) / 100) : 0);
    return { id: newId(), p, qty: q, price, total: gross - d.amount, discount: d.amount, discountPct: d.pct, tier, tierQty, unitSlsh, lineSlsh,
      mode: p.wholesale || tier !== 'retail' ? 'wholesale' : 'retail', unitCost, cost: Math.round(q * unitCost) };
  });
  const subtotal = lines.reduce((s: number, l: any) => s + l.total, 0);
  const { amount: discount, pct: discountPct } = discountOf(b, subtotal, 'Discount');
  const total = subtotal - discount;
  // The Shilling total: the lines' Shilling totals less the discount typed in Shillings (or the dollar discount at the rate).
  const discountSlsh = Number.isInteger(Number(b.discountSlsh)) && Number(b.discountSlsh) >= 0 ? Number(b.discountSlsh) : rateAny ? Math.round((discount * rateAny) / 100) : 0;
  const totalSlsh = business === 'restaurant' && lines.every((l: any) => l.lineSlsh !== null) ? Math.max(0, lines.reduce((t: number, l: any) => t + l.lineSlsh, 0) - discountSlsh) : null;
  const payments: { method: string; amount: number }[] = [];
  const methods = new Set(got(methodsR).map((m) => m.id));
  for (const pay of payIn) {
    if (!(pay.amount > 0)) continue;
    if (!methods.has(String(pay.method ?? ''))) throw bad('Payment method is not valid');
    payments.push({ method: String(pay.method), amount: pay.amount });
  }
  const paid = payments.reduce((s, p) => s + p.amount, 0);
  if (paid > total) throw bad('Payments are more than the sale total. Enter only the amount kept (give the change back).');
  const credit = total - paid;
  const customer = got(customerR);
  if (credit > 0 && !customer) throw bad(`Choose the customer who owes the unpaid ${(credit / 100).toFixed(2)}`);
  got(dayR);
  got(shiftR);
  // Cost of goods = exactly what leaves stock (stock-counted items; the restaurant counts none), so inventory and the journal agree.
  const stockOut = lines.reduce((s: number, l: any) => s + l.cost, 0);

  const id = newId();
  const tx = new Tx(ctx.db, ctx.user);
  tx.run(`INSERT INTO sales (id, business_id, number, entry_date, customer_id, subtotal, discount, discount_pct, total, paid_amount, credit_amount, cost_total, note, created_by, created_at, total_slsh)
          VALUES (?, ?, (SELECT COALESCE(MAX(number), 0) + 1 FROM sales WHERE business_id = ?), ?,?,?,?,?,?,?,?,?,?,?,?,?)`,
    id, business, business, date, customer?.id, subtotal, discount, discountPct, total, paid, credit, stockOut, str(b.note, 'Note', { max: 300 }), ctx.user.id, nowIso(), totalSlsh);
  for (const l of lines) {
    tx.run('INSERT INTO sale_items (id, sale_id, product_id, name, qty, unit_price, unit_cost, line_total, discount, discount_pct, mode, tier, tier_qty, unit_slsh, line_slsh) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)',
      l.id, id, l.p.id, l.p.name, l.qty, l.price, l.unitCost, l.total, l.discount, l.discountPct, l.mode, l.tier, l.tierQty, l.unitSlsh, l.lineSlsh);
    if (l.p.track_stock) tx.stock({ business, product: l.p.id, date, type: 'sale', qty: -l.qty, unitCost: l.p.avg_cost, value: -l.cost, refType: 'sale', refId: id });
  }
  for (const p of payments) tx.run('INSERT INTO sale_payments (id, sale_id, method_id, amount) VALUES (?,?,?,?)', newId(), id, p.method, p.amount);
  const memo = `Sale${customer ? ` to ${customer.name}` : ''}: ${lines.map((l: any) => `${l.qty} × ${l.p.name}`).join(', ')}`.slice(0, 300);
  tx.journal({ business, date, type: 'sale', refType: 'sale', refId: id, memo, amount: total }, [
    { account: 'sales', amount: -total },
    ...payments.map((p): Line => ({ account: 'cash', amount: p.amount, method: p.method })),
    { account: 'receivable', amount: credit, customer: customer?.id },
    { account: 'cogs', amount: stockOut },
    { account: 'inventory', amount: -stockOut },
  ]);
  tx.audit('create', 'sale', id, business, { total, paid, credit, items: lines.length });
  return { tx, id, business, total };
}

export async function listSales(ctx: Ctx) {
  const scope = bizScope(ctx, ctx.url.searchParams.get('business'));
  const { from, to } = dateRange(ctx);
  const q = ctx.url.searchParams.get('q');
  const number = Number(q);
  const rows = await all<any>(ctx.db,
    `SELECT s.*, c.name AS customer_name, u.full_name AS created_by_name,
            (SELECT COALESCE(SUM(ROUND((si.qty - si.returned_qty) * si.unit_cost)), 0) FROM sale_items si WHERE si.sale_id = s.id) AS cost_net,
            (SELECT GROUP_CONCAT(pm.name || ' ' || printf('%.2f', sp.amount / 100.0), ', ') FROM sale_payments sp JOIN payment_methods pm ON pm.id = sp.method_id WHERE sp.sale_id = s.id) AS payments_text
     FROM sales s LEFT JOIN customers c ON c.id = s.customer_id JOIN users u ON u.id = s.created_by
     WHERE s.business_id IN (${placeholders(scope)}) AND s.entry_date BETWEEN ? AND ?
       ${q ? `AND (c.name LIKE ? OR s.number = ? OR EXISTS (SELECT 1 FROM sale_items si WHERE si.sale_id = s.id AND si.name LIKE ?))` : ''}
     ORDER BY s.created_at DESC LIMIT 500`,
    ...scope, from, to, ...(q ? [`%${q}%`, Number.isInteger(number) ? number : -1, `%${q}%`] : []));
  // Profit per sale (what it sold for after returns, minus what the goods cost) — only for those who see reports.
  for (const r of rows) {
    if (can(ctx.user, 'reports', r.business_id)) r.profit = r.status === 'completed' ? r.total - r.returned_amount - r.cost_net : 0;
    else { delete r.cost_net; delete r.cost_total; }
  }
  return rows;
}

export async function getSale(ctx: Ctx) {
  const s = await first<any>(ctx.db,
    `SELECT s.*, c.name AS customer_name, c.phone AS customer_phone, b.name AS business_name, u.full_name AS created_by_name, v.full_name AS voided_by_name
     FROM sales s JOIN businesses b ON b.id = s.business_id LEFT JOIN customers c ON c.id = s.customer_id
     JOIN users u ON u.id = s.created_by LEFT JOIN users v ON v.id = s.voided_by WHERE s.id = ?`, ctx.params.id);
  if (!s) throw new HttpError(404, 'Sale not found');
  bizScope(ctx, s.business_id);
  const [items, payments, returns] = await Promise.all([
    all(ctx.db, 'SELECT si.*, p.unit, p.unit_grams, p.pack_name, p.pack_units, p.offer_units FROM sale_items si LEFT JOIN products p ON p.id = si.product_id WHERE si.sale_id = ? ORDER BY si.rowid', s.id),
    all(ctx.db, 'SELECT sp.*, pm.name AS method_name FROM sale_payments sp JOIN payment_methods pm ON pm.id = sp.method_id WHERE sale_id = ?', s.id),
    all(ctx.db, `SELECT r.*, pm.name AS refund_method_name, u.full_name AS created_by_name FROM sale_returns r LEFT JOIN payment_methods pm ON pm.id = r.refund_method_id
                 JOIN users u ON u.id = r.created_by WHERE sale_id = ? ORDER BY r.created_at`, s.id),
  ]);
  return { ...s, items, payments, returns };
}

export async function voidSale(ctx: Ctx) {
  const s = await first<any>(ctx.db, 'SELECT * FROM sales WHERE id = ?', ctx.params.id);
  if (!s) throw new HttpError(404, 'Sale not found');
  const business = requireBiz(ctx, s.business_id, 'void');
  if (s.status !== 'completed') throw new HttpError(409, 'This sale is already cancelled');
  if (s.returned_amount > 0) throw new HttpError(409, 'This sale has returns. Return the remaining items instead of cancelling.');
  const reason = str(ctx.body.reason, 'Reason', { required: true, max: 300 });
  const date = today();
  const tx = new Tx(ctx.db, ctx.user);
  // The checks and the reads at the same time (one wait), then used in their usual order.
  const [dayR, shiftR, itemsR, revR] = await Promise.allSettled([
    assertDayOpen(ctx.db, business, date),
    assertShiftCurrent(ctx, business),
    all<any>(ctx.db, `SELECT si.*, p.track_stock FROM sale_items si JOIN products p ON p.id = si.product_id WHERE sale_id = ?`, s.id),
    tx.reversal('sale', s.id),
  ]);
  const got = <T,>(r: PromiseSettledResult<T>): T => { if (r.status === 'rejected') throw r.reason; return r.value; };
  got(dayR); got(shiftR);
  tx.run(`UPDATE sales SET status = 'voided', void_reason = ?, voided_by = ?, voided_at = ? WHERE id = ? AND status = 'completed'`, reason, ctx.user.id, nowIso(), s.id);
  for (const i of got(itemsR)) {
    if (!i.track_stock) continue;
    const value = Math.round(i.qty * i.unit_cost);
    tx.run(REPRICE, i.qty, value, i.qty, i.product_id);
    tx.stock({ business, product: i.product_id, date, type: 'sale_void', qty: i.qty, unitCost: i.unit_cost, value, refType: 'sale', refId: s.id, reason });
  }
  tx.applyReversal(got(revR), date, 'sale_void', `Cancelled sale #${s.number}: ${reason}`);
  tx.audit('void', 'sale', s.id, business, { reason, total: s.total });
  return tx.commit(idemKey(ctx), { id: s.id });
}

export async function returnSale(ctx: Ctx) {
  const s = await first<any>(ctx.db, 'SELECT * FROM sales WHERE id = ?', ctx.params.id);
  if (!s) throw new HttpError(404, 'Sale not found');
  const business = requireBiz(ctx, s.business_id, 'void');
  if (s.status !== 'completed') throw new HttpError(409, 'This sale is cancelled');
  const b = ctx.body;
  const reason = str(b.reason, 'Reason', { required: true, max: 300 });
  const date = today();
  await assertDayOpen(ctx.db, business, date);
  await assertShiftCurrent(ctx, business);
  const saleItems = await all<any>(ctx.db, `SELECT si.*, p.track_stock, p.unit FROM sale_items si JOIN products p ON p.id = si.product_id WHERE sale_id = ?`, s.id);
  const factor = s.subtotal > 0 ? s.total / s.subtotal : 0;   // share of each line after the sale discount
  const chosen = (Array.isArray(b.items) ? b.items : []).map((r: any) => {
    const si = saleItems.find((x) => x.id === String(r.saleItem));
    if (!si) throw bad('Item is not on this sale');
    const q = qty(r.qty, `Quantity of ${si.name}`, { positive: true });
    if (si.mode === 'wholesale' && !Number.isInteger(q)) throw bad(`${si.name} was sold wholesale: return whole ${si.unit} only`);
    if (q > round3(si.qty - si.returned_qty)) throw bad(`Only ${round3(si.qty - si.returned_qty)} of ${si.name} can be returned`);
    const full = round3(si.returned_qty + q) >= si.qty;
    // The last unit returned takes whatever is left of the line, so rounding never leaves cents behind.
    const already = Math.round(si.line_total * factor * (si.returned_qty / si.qty));
    const amount = full ? Math.round(si.line_total * factor) - already : Math.round(si.line_total * factor * (q / si.qty));
    // Only stock-counted items can go back on the shelf.
    return { si, qty: q, amount, cost: si.track_stock ? Math.round(q * si.unit_cost) : 0 };
  });
  if (!chosen.length) throw bad('Choose the items being returned');
  const amount = chosen.reduce((t: number, c: any) => t + c.amount, 0);
  if (amount <= 0) throw bad('Nothing to refund');
  if (amount > s.total - s.returned_amount) throw bad('Refund is more than what is left on the sale');
  const toDebt = !b.refundMethod;
  const method = toDebt ? null : await paymentMethod(ctx.db, b.refundMethod, 'Refund method');
  if (toDebt) {
    if (!s.customer_id) throw bad('Choose how the money is refunded');
    if (amount > await customerBalance(ctx.db, business, s.customer_id)) throw bad('The refund is more than the customer owes. Refund it in cash or mobile money.');
  }
  const restock = b.restock !== false;
  const cost = restock ? chosen.reduce((t: number, c: any) => t + c.cost, 0) : 0;

  const id = newId();
  const tx = new Tx(ctx.db, ctx.user);
  tx.run('INSERT INTO sale_returns (id, sale_id, business_id, entry_date, amount, refund_method_id, restock, reason, created_by, created_at) VALUES (?,?,?,?,?,?,?,?,?,?)',
    id, s.id, business, date, amount, method, restock ? 1 : 0, reason, ctx.user.id, nowIso());
  for (const c of chosen) {
    tx.run('INSERT INTO sale_return_items (id, return_id, sale_item_id, qty, amount) VALUES (?,?,?,?,?)', newId(), id, c.si.id, c.qty, c.amount);
    tx.run('UPDATE sale_items SET returned_qty = ROUND(returned_qty + ?, 3) WHERE id = ?', c.qty, c.si.id);
    if (restock && c.si.track_stock) {
      tx.run(REPRICE, c.qty, c.cost, c.qty, c.si.product_id);
      tx.stock({ business, product: c.si.product_id, date, type: 'sale_return', qty: c.qty, unitCost: c.si.unit_cost, value: c.cost, refType: 'sale_return', refId: id, reason });
    }
  }
  tx.run('UPDATE sales SET returned_amount = returned_amount + ? WHERE id = ?', amount, s.id);
  tx.journal({ business, date, type: 'sale_return', refType: 'sale_return', refId: id, memo: `Return on sale #${s.number}: ${reason}`, amount: -amount }, [
    { account: 'sales', amount },
    toDebt ? { account: 'receivable', amount: -amount, customer: s.customer_id } : { account: 'cash', amount: -amount, method },
    { account: 'inventory', amount: cost },
    { account: 'cogs', amount: -cost },
  ]);
  tx.audit('return', 'sale', s.id, business, { returnId: id, amount, reason, restock });
  return tx.commit(idemKey(ctx), { id, amount });
}

// ── Purchases ───────────────────────────────────────────────────
export async function createPurchase(ctx: Ctx) {
  const b = ctx.body;
  const business = requireBiz(ctx, b.business, 'purchase');
  const date = entryDate(b.date);
  await assertDayOpen(ctx.db, business, date);
  await assertShiftCurrent(ctx, business);
  const items = Array.isArray(b.items) ? b.items : [];
  if (!items.length) throw bad('Add at least one item');
  const products = await allByIds<any>(ctx.db, (ph) => `SELECT * FROM products WHERE business_id = ? AND track_stock = 1 AND deleted_at IS NULL AND id IN (${ph})`,
    items.map((i: any) => String(i.product)), [business]);
  const tanks = business === 'fuel' ? await all<any>(ctx.db, 'SELECT * FROM fuel_tanks WHERE active = 1') : [];
  const lines = items.map((i: any) => {
    const p = products.find((x) => x.id === String(i.product));
    if (!p) throw bad('One of the items is not a stocked product of this business');
    let tank = null;
    if (p.kind === 'fuel') {
      tank = tanks.find((t) => t.id === String(i.tank) && t.product_id === p.id);
      if (!tank) throw bad(`Choose the ${p.name} tank receiving the delivery`);
    }
    // Bought by the pack (2 bags of 25 kg): stock goes in as selling units (2 × 100 nus-rodol).
    if (i.packs !== undefined && i.packs !== null && i.packs !== '') {
      if (!(p.pack_units > 0)) throw bad(`${p.name} has no pack size. Set it in Products & Stock (sold by weight), or enter the quantity.`);
      const packs = qty(i.packs, `Packs of ${p.name}`, { positive: true });
      return { p, tank, packs, qty: Math.round(packs * p.pack_units * 1000) / 1000, total: cents(i.total, `Cost of ${p.name}`), expiry: expiryDate(i.expiry, `Expiry of ${p.name}`) };
    }
    return { p, tank, packs: null, qty: qty(i.qty, `Quantity of ${p.name}`, { positive: true }), total: cents(i.total, `Cost of ${p.name}`), expiry: expiryDate(i.expiry, `Expiry of ${p.name}`) };
  });
  const total = lines.reduce((s: number, l: any) => s + l.total, 0);
  const paid = cents(b.paid ?? 0, 'Amount paid');
  if (paid > total) throw bad('Amount paid is more than the purchase total');
  const method = paid > 0 ? await paymentMethod(ctx.db, b.method) : null;
  const supplier = await partyIn(ctx.db, 'supplier', b.supplier, business);
  if (paid < total && !supplier) throw bad('Choose the supplier for the unpaid amount');

  const id = newId();
  const tx = new Tx(ctx.db, ctx.user);
  tx.run(`INSERT INTO purchases (id, business_id, number, entry_date, supplier_id, invoice_ref, total, paid_amount, method_id, note, created_by, created_at)
          VALUES (?, ?, (SELECT COALESCE(MAX(number), 0) + 1 FROM purchases WHERE business_id = ?), ?,?,?,?,?,?,?,?,?)`,
    id, business, business, date, supplier?.id, str(b.invoiceRef, 'Invoice number', { max: 60 }), total, paid, method, str(b.note, 'Note', { max: 300 }), ctx.user.id, nowIso());
  for (const l of lines) {
    tx.run('INSERT INTO purchase_items (id, purchase_id, product_id, tank_id, qty, line_total, pack_qty, expiry_date) VALUES (?,?,?,?,?,?,?,?)', newId(), id, l.p.id, l.tank?.id, l.qty, l.total, l.packs, l.expiry);
    // The product's expiry is that of the stock on hand: the nearest one, or the new delivery's when the shelf was empty.
    if (l.expiry) tx.run(`UPDATE products SET expiry_date = CASE WHEN stock_qty <= 0 OR expiry_date IS NULL OR ? < expiry_date THEN ? ELSE expiry_date END WHERE id = ?`, l.expiry, l.expiry, l.p.id);
    tx.run(REPRICE, l.qty, l.total, l.qty, l.p.id);
    tx.stock({ business, product: l.p.id, tank: l.tank?.id, date, type: 'purchase', qty: l.qty, unitCost: l.total / l.qty, value: l.total, refType: 'purchase', refId: id });
  }
  const memo = `${business === 'fuel' ? 'Fuel delivery' : 'Purchase'}${supplier ? ` from ${supplier.name}` : ''}: ${lines.map((l: any) => `${l.packs ? `${l.packs} ${l.p.pack_name} (${l.qty} ${l.p.unit})` : `${l.qty} ${l.p.unit}`} ${l.p.name}`).join(', ')}`.slice(0, 300);
  tx.journal({ business, date, type: 'purchase', refType: 'purchase', refId: id, memo, amount: total }, [
    { account: 'inventory', amount: total },
    { account: 'cash', amount: -paid, method },
    { account: 'payable', amount: -(total - paid), supplier: supplier?.id },
  ]);
  tx.audit('create', 'purchase', id, business, { total, paid, supplier: supplier?.name });
  return tx.commit(idemKey(ctx), { id });
}

export async function listPurchases(ctx: Ctx) {
  const scope = bizScope(ctx, ctx.url.searchParams.get('business'), 'purchase');
  const { from, to } = dateRange(ctx);
  return all(ctx.db,
    `SELECT pu.*, s.name AS supplier_name, pm.name AS method_name, u.full_name AS created_by_name,
            (SELECT GROUP_CONCAT(CASE WHEN pi.pack_qty > 0 THEN (CASE WHEN pi.pack_qty = CAST(pi.pack_qty AS INTEGER) THEN CAST(pi.pack_qty AS INTEGER) ELSE pi.pack_qty END) || ' ' || COALESCE(p.pack_name, 'pack') || ' ' || p.name || ' (' || (CASE WHEN pi.qty = CAST(pi.qty AS INTEGER) THEN CAST(pi.qty AS INTEGER) ELSE pi.qty END) || ' ' || p.unit || ')'
              ELSE (CASE WHEN pi.qty = CAST(pi.qty AS INTEGER) THEN CAST(pi.qty AS INTEGER) ELSE pi.qty END) || ' ' || p.unit || ' ' || p.name END, ', ') FROM purchase_items pi JOIN products p ON p.id = pi.product_id WHERE pi.purchase_id = pu.id) AS items_text
     FROM purchases pu LEFT JOIN suppliers s ON s.id = pu.supplier_id LEFT JOIN payment_methods pm ON pm.id = pu.method_id JOIN users u ON u.id = pu.created_by
     WHERE pu.business_id IN (${placeholders(scope)}) AND pu.entry_date BETWEEN ? AND ? ORDER BY pu.created_at DESC LIMIT 500`, ...scope, from, to);
}

export async function voidPurchase(ctx: Ctx) {
  const pu = await first<any>(ctx.db, 'SELECT * FROM purchases WHERE id = ?', ctx.params.id);
  if (!pu) throw new HttpError(404, 'Purchase not found');
  const business = requireBiz(ctx, pu.business_id, 'void');
  if (pu.status !== 'completed') throw new HttpError(409, 'This purchase is already cancelled');
  const reason = str(ctx.body.reason, 'Reason', { required: true, max: 300 });
  const date = today();
  await assertDayOpen(ctx.db, business, date);
  await assertShiftCurrent(ctx, business);
  const tx = new Tx(ctx.db, ctx.user);
  tx.run(`UPDATE purchases SET status = 'voided', void_reason = ?, voided_by = ?, voided_at = ? WHERE id = ? AND status = 'completed'`, reason, ctx.user.id, nowIso(), pu.id);
  for (const i of await all<any>(ctx.db, 'SELECT * FROM purchase_items WHERE purchase_id = ?', pu.id)) {
    tx.run(REPRICE, -i.qty, -i.line_total, -i.qty, i.product_id);
    tx.stock({ business, product: i.product_id, tank: i.tank_id, date, type: 'purchase_void', qty: -i.qty, unitCost: i.line_total / i.qty, value: -i.line_total, refType: 'purchase', refId: pu.id, reason });
  }
  await tx.reverse('purchase', pu.id, date, 'purchase_void', `Cancelled purchase #${pu.number}: ${reason}`);
  tx.audit('void', 'purchase', pu.id, business, { reason, total: pu.total });
  return tx.commit(idemKey(ctx), { id: pu.id });
}

// ── Expenses ────────────────────────────────────────────────────
export async function createExpense(ctx: Ctx) {
  const { business, date } = await expenseHead(ctx);
  const tx = new Tx(ctx.db, ctx.user);
  const id = await addExpense(ctx, tx, business, date, ctx.body);
  return tx.commit(idemKey(ctx), { id });
}

/** Several expenses in one go (e.g. the day's bills): all saved together, or none. */
export async function createExpenses(ctx: Ctx) {
  const { business, date } = await expenseHead(ctx);
  const items = Array.isArray(ctx.body.items) ? ctx.body.items : [];
  if (!items.length) throw bad('Add at least one expense');
  if (items.length > 50) throw bad('Save at most 50 expenses at a time');
  const tx = new Tx(ctx.db, ctx.user);
  const ids: string[] = [];
  for (const [i, item] of items.entries()) {
    try { ids.push(await addExpense(ctx, tx, business, date, item)); }
    catch (e: any) { if (e instanceof HttpError) throw new HttpError(e.status, `Row ${i + 1}: ${e.message}`); throw e; }
  }
  return tx.commit(idemKey(ctx), { ids });
}

async function expenseHead(ctx: Ctx) {
  const business = requireBiz(ctx, ctx.body.business, 'expense');
  const date = entryDate(ctx.body.date);
  await assertDayOpen(ctx.db, business, date);
  await assertShiftCurrent(ctx, business);
  return { business, date };
}

/** Validates one expense and adds it (record, journal entry, audit) to the batch. */
async function addExpense(ctx: Ctx, tx: Tx, business: string, date: string, b: any) {
  // The restaurant types expenses in Shillings: kept exactly as typed; the books get the dollars at that day's rate
  // (at least 1 cent, so a small bill such as 40 SLSH is not refused).
  let amountSlsh: number | null = null;
  let amount: number;
  if (business === 'restaurant' && b.amountSlsh !== undefined && b.amountSlsh !== null && b.amountSlsh !== '') {
    amountSlsh = shillings(b.amountSlsh, 'Amount');
    const rate = await rateOf(ctx.db, business, date);
    if (!rate) throw bad('Set the exchange rate first (Settings), then record the expense in Shillings');
    amount = Math.max(1, Math.round((amountSlsh / rate) * 100));
  } else amount = cents(b.amount, 'Amount', { min: 1 });
  let category = str(b.category, 'Category', { required: true, max: 60 })!;
  // A business with a list of expense categories must use one of them.
  const listed = await all<{ name: string }>(ctx.db, 'SELECT name FROM expense_categories WHERE business_id = ? AND active = 1', business);
  if (listed.length) {
    const match = listed.find((c) => c.name.toLowerCase() === category.toLowerCase());
    if (!match) throw bad(`Choose the category from the list ("${category}" is not one of them)`);
    category = match.name;
  }
  const method = b.method ? await paymentMethod(ctx.db, b.method) : null;
  if (!method && business === 'restaurant') throw bad('Restaurant expenses are recorded when they are paid: choose how it was paid');
  const supplier = await partyIn(ctx.db, 'supplier', b.supplier, business);
  if (!method && !supplier) throw bad('Choose how it was paid, or the supplier it is owed to');
  const description = str(b.description, 'Description', { max: 300 });
  const id = newId();
  tx.run(`INSERT INTO expenses (id, business_id, entry_date, category, description, amount, method_id, supplier_id, created_by, created_at, amount_slsh) VALUES (?,?,?,?,?,?,?,?,?,?,?)`,
    id, business, date, category, description, amount, method, supplier?.id, ctx.user.id, nowIso(), amountSlsh);
  tx.journal({ business, date, type: 'expense', refType: 'expense', refId: id, memo: `Expense: ${category}${description ? ` — ${description}` : ''}${method ? '' : ` (owed to ${supplier!.name})`}`, amount }, [
    { account: 'expense', amount, category },
    method ? { account: 'cash', amount: -amount, method } : { account: 'payable', amount: -amount, supplier: supplier!.id },
  ]);
  tx.audit('create', 'expense', id, business, { amount, category, ...(amountSlsh ? { slsh: amountSlsh } : {}) });
  return id;
}

export async function listExpenses(ctx: Ctx) {
  const scope = bizScope(ctx, ctx.url.searchParams.get('business'), 'expense');
  const { from, to } = dateRange(ctx);
  // Fuel station Sales see only the expenses they recorded themselves (not the station's spending).
  const own = scope.filter((b) => !seesMoney(ctx.user, b));
  const mine = own.length ? `AND (e.business_id NOT IN (${placeholders(own)}) OR e.created_by = ?)` : '';
  return all(ctx.db,
    `SELECT e.*, pm.name AS method_name, s.name AS supplier_name, u.full_name AS created_by_name
     FROM expenses e LEFT JOIN payment_methods pm ON pm.id = e.method_id LEFT JOIN suppliers s ON s.id = e.supplier_id JOIN users u ON u.id = e.created_by
     WHERE e.business_id IN (${placeholders(scope)}) AND e.entry_date BETWEEN ? AND ? ${mine} ORDER BY e.entry_date DESC, e.created_at DESC LIMIT 500`,
    ...scope, from, to, ...(own.length ? [...own, ctx.user.id] : []));
}

export async function voidExpense(ctx: Ctx) {
  const e = await first<any>(ctx.db, 'SELECT * FROM expenses WHERE id = ?', ctx.params.id);
  if (!e) throw new HttpError(404, 'Expense not found');
  const business = requireBiz(ctx, e.business_id, 'void');
  if (e.status !== 'completed') throw new HttpError(409, 'This expense is already cancelled');
  // An advance or a salary paid belongs to the employee's account: cancelled there, so both stay in step.
  if (e.employee_id) throw bad('This is an employee advance or salary: cancel it in Employees (the employee\'s account)');
  const reason = str(ctx.body.reason, 'Reason', { required: true, max: 300 });
  const date = today();
  await assertDayOpen(ctx.db, business, date);
  await assertShiftCurrent(ctx, business);
  const tx = new Tx(ctx.db, ctx.user);
  tx.run(`UPDATE expenses SET status = 'voided', void_reason = ?, voided_by = ?, voided_at = ? WHERE id = ? AND status = 'completed'`, reason, ctx.user.id, nowIso(), e.id);
  await tx.reverse('expense', e.id, date, 'expense_void', `Cancelled expense (${e.category}): ${reason}`);
  tx.audit('void', 'expense', e.id, business, { reason, amount: e.amount });
  return tx.commit(idemKey(ctx), { id: e.id });
}

// ── Payments of debts ───────────────────────────────────────────
// Money moves in two ways only: a customer pays what they owe, or we pay a supplier.
// (Transfers between businesses and owner money in/out no longer exist; old ones stay in
// the books and can still be seen and cancelled.)
const MOVEMENT_PERM = { customer_payment: 'sell', supplier_payment: 'purchase' } as const;

export async function createMovement(ctx: Ctx) {
  const b = ctx.body;
  const type = String(b.type) as keyof typeof MOVEMENT_PERM;
  if (!MOVEMENT_PERM[type]) throw bad('Only debt payments can be recorded here: a customer paying, or a supplier being paid');
  // At the fuel station, debts are collected by the fuel staff (there is no till there).
  const business = requireBiz(ctx, b.business, type === 'customer_payment' && b.business === 'fuel' ? 'fuel' : MOVEMENT_PERM[type]);
  if (b.currency === 'SLSH') {
    if (type !== 'customer_payment') throw bad('Only customers pay in Shillings here');
    return slshPayment(ctx, business);
  }
  const date = entryDate(b.date);
  await assertDayOpen(ctx.db, business, date);
  await assertShiftCurrent(ctx, business);
  const amount = cents(b.amount, 'Amount', { min: 1 });
  const method = await paymentMethod(ctx.db, b.method);
  const note = str(b.note, 'Note', { max: 300 });
  const id = newId();
  const tx = new Tx(ctx.db, ctx.user);
  const head = { business, date, type, refType: 'money', refId: id, amount };
  let customer = null, supplier = null;

  if (type === 'customer_payment') {
    customer = await partyIn(ctx.db, 'customer', b.customer, business);
    if (!customer) throw bad('Choose the customer');
    const owed = await customerBalance(ctx.db, business, customer.id);
    if (amount > owed) throw bad(seesMoney(ctx.user, business) ? `${customer.name} owes only ${(owed / 100).toFixed(2)} to this business` : `This is more than ${customer.name} owes. Check the amount with the manager.`);
    tx.journal({ ...head, memo: `Debt payment from ${customer.name}${note ? ` — ${note}` : ''}` },
      [{ account: 'cash', amount, method }, { account: 'receivable', amount: -amount, customer: customer.id }]);
  } else {
    supplier = await partyIn(ctx.db, 'supplier', b.supplier, business);
    if (!supplier) throw bad('Choose the supplier');
    const owed = await supplierBalance(ctx.db, business, supplier.id);
    if (amount > owed) throw bad(`This business owes ${supplier.name} only ${(owed / 100).toFixed(2)}`);
    tx.journal({ ...head, memo: `Payment to supplier ${supplier.name}${note ? ` — ${note}` : ''}` },
      [{ account: 'payable', amount, supplier: supplier.id }, { account: 'cash', amount: -amount, method }]);
  }
  tx.run(`INSERT INTO money_movements (id, type, entry_date, business_id, method_id, customer_id, supplier_id, amount, note, created_by, created_at)
          VALUES (?,?,?,?,?,?,?,?,?,?,?)`,
    id, type, date, business, method, customer?.id, supplier?.id, amount, note, ctx.user.id, nowIso());
  tx.audit('create', type, id, business, { amount, method });
  return tx.commit(idemKey(ctx), { id });
}

// ── Manual debts ────────────────────────────────────────────────
/** Who may add a debt by hand or collect one: the people who sell there (the fuel staff at the fuel station). */
const debtPerm = (business: unknown) => (business === 'fuel' ? 'fuel' : 'sell') as 'fuel' | 'sell';

/**
 * Adds a debt that did not come from a sale (an old debt, goods given outside the till) to `tx`.
 * Receivable (the customer) against owner (opening balance): no cash moves, it is not a sale or profit.
 */
export function addManualDebt(tx: Tx, d: { id: string; business: string; customer: { id: string; name: string }; date: string; amount: number; note: string | null; userId: string }) {
  tx.journal({ business: d.business, date: d.date, type: 'manual_debt', refType: 'debt', refId: d.id, amount: d.amount,
    memo: `Debt added by hand: ${d.customer.name}${d.note ? ` — ${d.note}` : ''}` },
    [{ account: 'receivable', amount: d.amount, customer: d.customer.id }, { account: 'owner', amount: -d.amount }]);
  tx.run(`INSERT INTO customer_debts (id, business_id, customer_id, entry_date, amount, note, created_by, created_at) VALUES (?,?,?,?,?,?,?,?)`,
    d.id, d.business, d.customer.id, d.date, d.amount, d.note, d.userId, nowIso());
  tx.audit('create', 'manual_debt', d.id, d.business, { customer: d.customer.name, amount: d.amount, note: d.note });
}

/**
 * A debt in Somaliland Shillings, kept in its own ledger (slsh_entries): never converted to dollars,
 * never added to the dollar debt, not in the dollar books.
 */
export function addSlshDebt(tx: Tx, d: { id: string; business: string; customer: { id: string; name: string }; date: string; amount: number; note: string | null; userId: string }) {
  tx.run(`INSERT INTO slsh_entries (id, business_id, customer_id, entry_date, kind, amount, note, created_by, created_at) VALUES (?,?,?,?,'debt',?,?,?,?)`,
    d.id, d.business, d.customer.id, d.date, d.amount, d.note, d.userId, nowIso());
  tx.audit('create', 'slsh_debt', d.id, d.business, { customer: d.customer.name, slsh: d.amount, note: d.note });
}

/** POST /customers/:id/debt { business, amount, currency: 'USD' (cents) | 'SLSH' (whole Shillings), date?, note? } */
export async function createDebt(ctx: Ctx) {
  const b = ctx.body;
  const business = requireBiz(ctx, b.business, debtPerm(b.business));
  const customer = await partyIn(ctx.db, 'customer', ctx.params.id, business);
  if (!customer) throw bad('Choose the customer');
  const date = entryDate(b.date);
  await assertDayOpen(ctx.db, business, date);
  const slsh = b.currency === 'SLSH';
  const amount = slsh ? shillings(b.amount, 'Amount') : cents(b.amount, 'Amount', { min: 1 });
  const note = str(b.note, 'What is it for', { max: 300 });
  const id = newId();
  const tx = new Tx(ctx.db, ctx.user);
  (slsh ? addSlshDebt : addManualDebt)(tx, { id, business, customer, date, amount, note, userId: ctx.user.id });
  return tx.commit(idemKey(ctx), { id, currency: slsh ? 'SLSH' : 'USD' });
}

/** A customer paying a Shilling debt (part or all of it): Shillings in, the Shilling debt goes down. */
async function slshPayment(ctx: Ctx, business: string) {
  const b = ctx.body;
  const date = entryDate(b.date);
  await assertDayOpen(ctx.db, business, date);
  await assertShiftCurrent(ctx, business);
  const customer = await partyIn(ctx.db, 'customer', b.customer, business);
  if (!customer) throw bad('Choose the customer');
  const amount = shillings(b.amount, 'Amount');
  const owed = await slshOwed(ctx.db, business, customer.id);
  if (amount > owed) throw bad(seesMoney(ctx.user, business) ? `${customer.name} owes only ${owed.toLocaleString('en-US')} SLSH to this business` : `This is more than ${customer.name} owes. Check the amount with the manager.`);
  const method = await paymentMethod(ctx.db, b.method);
  const id = newId();
  const tx = new Tx(ctx.db, ctx.user);
  tx.run(`INSERT INTO slsh_entries (id, business_id, customer_id, entry_date, kind, amount, method_id, note, created_by, created_at) VALUES (?,?,?,?,'payment',?,?,?,?,?)`,
    id, business, customer.id, date, amount, method, str(b.note, 'Note', { max: 300 }), ctx.user.id, nowIso());
  tx.audit('create', 'slsh_payment', id, business, { customer: customer.name, slsh: amount, method });
  return tx.commit(idemKey(ctx), { id, currency: 'SLSH' });
}

/** POST /slsh/:id/void { reason } — cancel a Shilling debt or payment entered by mistake. */
export async function voidSlsh(ctx: Ctx) {
  const e = await first<any>(ctx.db, 'SELECT e.*, c.name AS customer_name FROM slsh_entries e JOIN customers c ON c.id = e.customer_id WHERE e.id = ?', ctx.params.id);
  if (!e) throw new HttpError(404, 'Not found');
  const business = requireBiz(ctx, e.business_id, 'void');
  if (e.status !== 'completed') throw new HttpError(409, 'Already cancelled');
  const reason = str(ctx.body.reason, 'Reason', { required: true, max: 300 });
  await assertDayOpen(ctx.db, business, today());
  if (e.kind === 'debt') {
    const owed = await slshOwed(ctx.db, business, e.customer_id);
    if (owed < e.amount) throw bad(`${e.customer_name} owes only ${owed.toLocaleString('en-US')} SLSH now: cancel the payment first, then this debt`);
  }
  const tx = new Tx(ctx.db, ctx.user);
  tx.run(`UPDATE slsh_entries SET status = 'voided', void_reason = ?, voided_by = ?, voided_at = ? WHERE id = ? AND status = 'completed'`, reason, ctx.user.id, nowIso(), e.id);
  tx.audit('void', `slsh_${e.kind}`, e.id, business, { reason, slsh: e.amount });
  return tx.commit(idemKey(ctx), { id: e.id });
}

/** POST /debts/:id/void { reason } — a debt added by mistake. Only what is still owed can be cancelled. */
export async function voidDebt(ctx: Ctx) {
  const d = await first<any>(ctx.db, `SELECT d.*, c.name AS customer_name FROM customer_debts d JOIN customers c ON c.id = d.customer_id WHERE d.id = ?`, ctx.params.id);
  if (!d) throw new HttpError(404, 'Not found');
  const business = requireBiz(ctx, d.business_id, 'void');
  if (d.status !== 'completed') throw new HttpError(409, 'Already cancelled');
  const reason = str(ctx.body.reason, 'Reason', { required: true, max: 300 });
  const owed = await customerBalance(ctx.db, business, d.customer_id);
  if (owed < d.amount) throw bad(`${d.customer_name} owes only ${(owed / 100).toFixed(2)} now: cancel the payment first, then this debt`);
  const date = today();
  await assertDayOpen(ctx.db, business, date);
  const tx = new Tx(ctx.db, ctx.user);
  tx.run(`UPDATE customer_debts SET status = 'voided', void_reason = ?, voided_by = ?, voided_at = ? WHERE id = ? AND status = 'completed'`, reason, ctx.user.id, nowIso(), d.id);
  await tx.reverse('debt', d.id, date, 'manual_debt_void', `Cancelled debt of ${d.customer_name}: ${reason}`);
  tx.audit('void', 'manual_debt', d.id, business, { reason, amount: d.amount });
  return tx.commit(idemKey(ctx), { id: d.id });
}

export async function voidMovement(ctx: Ctx) {
  const m = await first<any>(ctx.db, 'SELECT * FROM money_movements WHERE id = ?', ctx.params.id);
  if (!m) throw new HttpError(404, 'Not found');
  const business = requireBiz(ctx, m.business_id, 'void');
  if (m.status !== 'completed') throw new HttpError(409, 'Already cancelled');
  const reason = str(ctx.body.reason, 'Reason', { required: true, max: 300 });
  const date = today();
  await assertDayOpen(ctx.db, business, date);
  await assertShiftCurrent(ctx, business);
  if (m.to_business_id && m.to_business_id !== business) await assertDayOpen(ctx.db, m.to_business_id, date);
  const tx = new Tx(ctx.db, ctx.user);
  tx.run(`UPDATE money_movements SET status = 'voided', void_reason = ?, voided_by = ?, voided_at = ? WHERE id = ? AND status = 'completed'`, reason, ctx.user.id, nowIso(), m.id);
  await tx.reverse('money', m.id, date, `${m.type}_void`, `Cancelled ${m.type.replace('_', ' ')}: ${reason}`);
  tx.audit('void', m.type, m.id, business, { reason, amount: m.amount });
  return tx.commit(idemKey(ctx), { id: m.id });
}

