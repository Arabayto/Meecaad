// Owner dashboard, reports, daily cash closing, alerts and audit log.
// Every figure is calculated from saved journal lines and stock records.

import {
  BUSINESS_FEATURES, HttpError, Tx, addDays, all, assertDayOpen, bad, bizScope, cents, entryDate, first, idemKey, newId, nowIso, placeholders, requireBiz, slshTotals, str, today,
  type Ctx,
} from './lib';
import { shiftAlerts } from './fuelShifts';
import { itemAlerts } from './fuelItems';

const PNL_ACCOUNTS = ['sales', 'cogs', 'expense', 'stock_loss', 'cash_diff'];

export interface Pnl { revenue: number; cogs: number; expenses: number; losses: number; cashDiff: number; grossProfit: number; profit: number }
const emptyPnl = (): Pnl => ({ revenue: 0, cogs: 0, expenses: 0, losses: 0, cashDiff: 0, grossProfit: 0, profit: 0 });

/** P&L amounts per day, business and account, from the daily totals (not the full journal). */
function pnlRows(db: D1Database, scope: string[], from: string, to: string) {
  return all<{ entry_date: string; business_id: string; account: string; total: number }>(db,
    `SELECT entry_date, business_id, account, SUM(debit - credit) AS total FROM daily_totals INDEXED BY idx_daily_totals_account
     WHERE business_id IN (${placeholders(scope)}) AND entry_date BETWEEN ? AND ? AND account IN (${placeholders(PNL_ACCOUNTS)})
     GROUP BY entry_date, business_id, account`, ...scope, from, to, ...PNL_ACCOUNTS);
}

/** Profit and loss per business for a date range (plus 'all'). */
async function pnl(db: D1Database, scope: string[], from: string, to: string) {
  return sumPnl(scope, await pnlRows(db, scope, from, to));
}

function sumPnl(scope: string[], rows: { business_id: string; account: string; total: number }[]) {
  const out: Record<string, Pnl> = { all: emptyPnl() };
  for (const b of scope) out[b] = emptyPnl();
  for (const r of rows) {
    for (const key of [r.business_id, 'all']) {
      const p = out[key];
      if (r.account === 'sales') p.revenue += -r.total;
      if (r.account === 'cogs') p.cogs += r.total;
      if (r.account === 'expense') p.expenses += r.total;
      if (r.account === 'stock_loss') p.losses += r.total;
      if (r.account === 'cash_diff') p.cashDiff += r.total;
    }
  }
  for (const p of Object.values(out)) {
    p.grossProfit = p.revenue - p.cogs;
    p.profit = p.grossProfit - p.expenses - p.losses - p.cashDiff;
  }
  return out;
}

const MONDAY = (d: string) => addDays(d, -((new Date(d + 'T00:00:00Z').getUTCDay() + 6) % 7));

function periods(t: string) {
  const weekStart = MONDAY(t);
  const dayInWeek = Math.round((Date.parse(t) - Date.parse(weekStart)) / 86_400_000);
  const monthStart = t.slice(0, 8) + '01';
  const lastMonthStart = addDays(monthStart, -1).slice(0, 8) + '01';
  const lastMonthEnd = addDays(monthStart, -1);
  const sameDayLastMonth = lastMonthStart.slice(0, 8) + t.slice(8);
  return {
    today: [t, t], yesterday: [addDays(t, -1), addDays(t, -1)],
    week: [weekStart, t], lastWeek: [addDays(weekStart, -7), addDays(weekStart, dayInWeek - 7)],
    month: [monthStart, t], lastMonth: [lastMonthStart, sameDayLastMonth < lastMonthEnd ? sameDayLastMonth : lastMonthEnd],
  } as Record<string, [string, string]>;
}

const CLOSING_GROUPS: Record<string, string> = {
  sale: 'sales_in', sale_void: 'sales_in', sale_return: 'sales_in', fuel_shift: 'sales_in', fuel_shift_void: 'sales_in', fuel_settle: 'sales_in', fuel_sale: 'sales_in', fuel_sale_void: 'sales_in',
  customer_payment: 'collections', customer_payment_void: 'collections',
  expense: 'expenses_out', expense_void: 'expenses_out',
  purchase: 'suppliers_out', purchase_void: 'suppliers_out', supplier_payment: 'suppliers_out', supplier_payment_void: 'suppliers_out',
  transfer: 'transfers', transfer_void: 'transfers', owner_in: 'transfers', owner_in_void: 'transfers', owner_out: 'transfers', owner_out_void: 'transfers',
};

/** Money in and out of every account of a business on one day. */
async function closingLines(db: D1Database, business: string, date: string) {
  const methods = await all<any>(db, 'SELECT id, name, active FROM payment_methods ORDER BY sort');
  // Opening = balance now − everything from this day on (reads only recent days, never the whole history).
  const [current, since, day] = await Promise.all([
    all<any>(db, `SELECT method_id, balance FROM account_balances WHERE business_id = ? AND account = 'cash'`, business),
    all<any>(db, `SELECT method_id, SUM(debit - credit) AS total FROM daily_totals INDEXED BY idx_daily_totals_account WHERE business_id = ? AND entry_date >= ? AND account = 'cash' GROUP BY method_id`, business, date),
    all<any>(db, `SELECT method_id, entry_type, SUM(debit - credit) AS total, SUM(debit + credit) AS n FROM daily_totals INDEXED BY idx_daily_totals_account
                  WHERE business_id = ? AND entry_date = ? AND account = 'cash' AND entry_type NOT IN ('closing_diff', 'closing_reopen') GROUP BY method_id, entry_type`, business, date),
  ]);
  return methods.map((m) => {
    const opening = (current.find((o) => o.method_id === m.id)?.balance ?? 0) - (since.find((o) => o.method_id === m.id)?.total ?? 0);
    const line: any = { method_id: m.id, method_name: m.name, opening,
      sales_in: 0, collections: 0, expenses_out: 0, suppliers_out: 0, transfers: 0, other: 0, activity: 0 };
    for (const d of day.filter((x) => x.method_id === m.id)) {
      line[CLOSING_GROUPS[d.entry_type] ?? 'other'] += d.total;
      line.activity += d.n;
    }
    line.expected = line.opening + line.sales_in + line.collections + line.expenses_out + line.suppliers_out + line.transfers + line.other;
    line.required = m.active === 1 || line.expected !== 0 || line.activity > 0;
    return line;
  }).filter((l) => l.required);
}

// ── Dashboard ───────────────────────────────────────────────────
export async function dashboard(ctx: Ctx) {
  const scope = bizScope(ctx, ctx.url.searchParams.get('business'), 'reports');
  const t = today();
  const ps = periods(t);
  const p = placeholders(scope);
  const [figures, cash, receivable, payable, inventory, flow, activity, closings, alerts] = await Promise.all([
    // One read of the daily totals covers all six periods (oldest is last month's start).
    pnlRows(ctx.db, scope, ps.lastMonth[0] < ps.lastWeek[0] ? ps.lastMonth[0] : ps.lastWeek[0], t).then((rows) =>
      Object.fromEntries(Object.entries(ps).map(([k, [f, to]]) => [k, sumPnl(scope, rows.filter((r) => r.entry_date >= f && r.entry_date <= to))]))),
    all(ctx.db, `SELECT b.business_id, b.method_id, pm.name AS method_name, b.balance FROM account_balances b JOIN payment_methods pm ON pm.id = b.method_id
                 WHERE b.account = 'cash' AND b.business_id IN (${p}) ORDER BY pm.sort`, ...scope),
    all(ctx.db, `SELECT business_id, SUM(balance) AS total, COUNT(*) AS parties FROM account_balances
                 WHERE account = 'receivable' AND business_id IN (${p}) AND balance <> 0 GROUP BY business_id`, ...scope),
    all(ctx.db, `SELECT business_id, -SUM(balance) AS total, COUNT(*) AS parties FROM account_balances
                 WHERE account = 'payable' AND business_id IN (${p}) AND balance <> 0 GROUP BY business_id`, ...scope),
    all(ctx.db, `SELECT business_id, ROUND(SUM(stock_qty * avg_cost)) AS value FROM products WHERE business_id IN (${p}) AND track_stock = 1 GROUP BY business_id`, ...scope),
    all(ctx.db, `SELECT business_id, entry_type, SUM(debit) AS money_in, SUM(credit) AS money_out
                 FROM daily_totals INDEXED BY idx_daily_totals_account WHERE business_id IN (${p}) AND entry_date = ? AND account = 'cash' GROUP BY business_id, entry_type`, ...scope, t),
    all(ctx.db, `SELECT e.id, e.business_id, e.entry_date, e.type, e.memo, e.amount, e.ref_type, e.ref_id, e.created_at, u.full_name AS created_by_name
                 FROM journal_entries e INDEXED BY idx_journal_created JOIN users u ON u.id = e.created_by
                 WHERE e.business_id IN (${p}) ORDER BY e.created_at DESC LIMIT 25`, ...scope),
    all(ctx.db, `SELECT business_id, MAX(entry_date) AS last_closed FROM daily_closings WHERE status = 'closed' AND business_id IN (${p}) GROUP BY business_id`, ...scope),
    buildAlerts(ctx.db, scope),
  ]);
  // What customers owe in Shillings: its own figure, never converted or added to the dollars.
  const receivableSlsh = await slshTotals(ctx.db, scope);
  return { business: ctx.url.searchParams.get('business') || 'all', today: t, periods: ps, scope, figures, cash, receivable, receivableSlsh, payable, inventory, flow, activity, closings, alerts };
}

async function buildAlerts(db: D1Database, scope: string[]) {
  const p = placeholders(scope);
  const t = today();
  const alerts: { level: 'red' | 'yellow'; business: string; title: string; detail: string; link: string }[] = [];
  const money = (c: number) => (c / 100).toLocaleString('en-US', { style: 'currency', currency: 'USD' });

  const low = await all<any>(db, `SELECT business_id, name, stock_qty, reorder_level, unit FROM products
    WHERE business_id IN (${p}) AND active = 1 AND track_stock = 1 AND kind <> 'fuel' AND (stock_qty <= 0 OR stock_qty <= reorder_level) ORDER BY stock_qty LIMIT 30`, ...scope);
  for (const r of low) {
    alerts.push({ level: r.stock_qty <= 0 ? 'red' : 'yellow', business: r.business_id, title: r.stock_qty <= 0 ? `Out of stock: ${r.name}` : `Low stock: ${r.name}`,
      detail: `${r.stock_qty} ${r.unit} left (low level ${r.reorder_level})`, link: '/stock' });
  }
  // Expired stock, and stock that expires within 30 days (only what is still on the shelf).
  for (const r of await all<any>(db, `SELECT business_id, name, stock_qty, unit, expiry_date FROM products
      WHERE business_id IN (${p}) AND active = 1 AND deleted_at IS NULL AND expiry_date IS NOT NULL AND expiry_date <= ? AND stock_qty > 0
      ORDER BY expiry_date LIMIT 30`, ...scope, addDays(t, 30))) {
    const days = Math.round((Date.parse(r.expiry_date) - Date.parse(t)) / 86_400_000);
    alerts.push({ level: days < 0 ? 'red' : 'yellow', business: r.business_id,
      title: days < 0 ? `Expired: ${r.name}` : days === 0 ? `Expires today: ${r.name}` : `Expires in ${days} day${days === 1 ? '' : 's'}: ${r.name}`,
      detail: `${r.stock_qty} ${r.unit} on the shelf · expiry ${r.expiry_date}`, link: '/stock' });
  }
  if (scope.includes('fuel')) {
    // Salesmen's shifts still open after their time (or since an earlier day).
    for (const x of await shiftAlerts(db, t)) alerts.push({ ...x, business: 'fuel', link: '/shifts' });
    for (const x of await itemAlerts(db)) alerts.push({ ...x, business: 'fuel', link: '/inventory' });
  }
  for (const r of await all<any>(db, `SELECT * FROM daily_closings WHERE status = 'closed' AND total_difference <> 0 AND entry_date >= ? AND business_id IN (${p}) ORDER BY entry_date DESC`, addDays(t, -7), ...scope)) {
    alerts.push({ level: r.total_difference < 0 ? 'red' : 'yellow', business: r.business_id, title: `Cash ${r.total_difference < 0 ? 'short' : 'over'} ${money(Math.abs(r.total_difference))} at closing`,
      detail: `${r.entry_date}: ${r.explanation}`, link: '/closing' });
  }
  if (scope.includes('restaurant')) {
    for (const r of await all<any>(db, `SELECT s.*, u.full_name FROM shift_closings s JOIN users u ON u.id = s.user_id
        WHERE s.business_id = 'restaurant' AND s.status = 'closed' AND s.total_difference <> 0 AND s.closed_at >= ? ORDER BY s.closed_at DESC LIMIT 20`, addDays(t, -7))) {
      alerts.push({ level: r.total_difference < 0 ? 'red' : 'yellow', business: 'restaurant',
        title: `${r.full_name}'s shift ${r.total_difference < 0 ? 'short' : 'over'} ${money(Math.abs(r.total_difference))}`,
        detail: `${new Date(Date.parse(r.closed_at) + 3 * 3600_000).toISOString().slice(0, 10)}: ${r.explanation}`, link: '/closings' });
    }
    // Someone still holds money from an earlier day without closing their shift.
    const dayStart = new Date(Date.parse(t + 'T00:00:00Z') - 3 * 3600_000).toISOString();   // start of today, East Africa Time
    for (const r of await all<any>(db, `SELECT u.full_name, MIN(e.created_at) AS since FROM journal_entries e JOIN users u ON u.id = e.created_by
        WHERE e.business_id = 'restaurant' AND u.role <> 'owner' AND e.created_at < ? AND e.created_at > MAX(COALESCE((SELECT value FROM app_settings WHERE key = 'shifts_since'), ''),
          COALESCE((SELECT MAX(x.to_ts) FROM shift_closings x WHERE x.business_id = 'restaurant' AND x.user_id = e.created_by AND x.status = 'closed'), ''))
          AND e.type NOT IN ('shift_diff', 'shift_reopen', 'transfer', 'transfer_void', 'owner_in', 'owner_in_void', 'owner_out', 'owner_out_void', 'opening_stock')
          AND e.created_at > ?
        GROUP BY e.created_by`, dayStart, addDays(t, -60))) {
      const since = new Date(Date.parse(r.since) + 3 * 3600_000).toISOString().slice(0, 10);
      alerts.push({ level: 'yellow', business: 'restaurant', title: `Shift not closed: ${r.full_name}`, detail: `Has money from ${since} that is not counted and closed yet.`, link: '/closings' });
    }
  }
  const yesterday = addDays(t, -1);
  // No "day not closed" alert: the store's daily closing was replaced by Xisaab Xidh.
  for (const b of [] as string[]) {
    const closed = await first<any>(db, `SELECT MAX(entry_date) AS d FROM daily_closings WHERE business_id = ? AND status = 'closed'`, b);
    const activity = await first<any>(db, `SELECT entry_date AS d FROM daily_totals WHERE business_id = ? AND entry_date > ? AND entry_date <= ?
                                           AND entry_type NOT IN ('closing_diff', 'closing_reopen') ORDER BY entry_date LIMIT 1`,
      b, closed?.d ?? '0000-00-00', yesterday);
    if (activity?.d) alerts.push({ level: 'yellow', business: b, title: 'Day not closed', detail: `Cash has not been counted and closed since ${closed?.d ? addDays(closed.d, 1) : activity.d}.`, link: '/closing' });
  }
  for (const r of await all<any>(db, `SELECT b.business_id, c.name, b.balance, b.last_decrease AS last_paid, b.first_increase AS first_charge
      FROM account_balances b JOIN customers c ON c.id = b.customer_id WHERE b.account = 'receivable' AND b.business_id IN (${p})
        AND b.balance > 0 AND COALESCE(b.last_decrease, b.first_increase) < ?
      ORDER BY b.balance DESC LIMIT 20`, ...scope, addDays(t, -30))) {
    alerts.push({ level: 'yellow', business: r.business_id, title: `Overdue debt: ${r.name} owes ${money(r.balance)}`,
      detail: r.last_paid ? `No payment since ${r.last_paid}` : `Owing since ${r.first_charge}, no payment yet`, link: '/customers' });
  }
  for (const r of await all<any>(db, `SELECT b.business_id, pm.name, b.balance FROM account_balances b JOIN payment_methods pm ON pm.id = b.method_id
      WHERE b.account = 'cash' AND b.business_id IN (${p}) AND b.balance < 0`, ...scope)) {
    alerts.push({ level: 'red', business: r.business_id, title: `${r.name} balance is negative (${money(r.balance)})`,
      detail: 'More money was recorded going out than coming in. Check for a missing sale, or an expense recorded under the wrong payment method.', link: '/money' });
  }
  return alerts.sort((a, b) => (a.level === b.level ? 0 : a.level === 'red' ? -1 : 1));
}

// ── Reports ─────────────────────────────────────────────────────
export async function summary(ctx: Ctx) {
  const scope = bizScope(ctx, ctx.url.searchParams.get('business'), 'reports');
  const from = ctx.url.searchParams.get('from') || today().slice(0, 8) + '01';
  const to = ctx.url.searchParams.get('to') || today();
  const p = placeholders(scope);
  const [profit, expenses, losses, cashFlow, topProducts, fuel, daily, credit] = await Promise.all([
    pnl(ctx.db, scope, from, to),
    all(ctx.db, `SELECT business_id, category, SUM(debit - credit) AS total FROM daily_totals INDEXED BY idx_daily_totals_account WHERE business_id IN (${p}) AND entry_date BETWEEN ? AND ? AND account = 'expense'
                 GROUP BY business_id, category HAVING SUM(debit - credit) <> 0 ORDER BY total DESC`, ...scope, from, to),
    all(ctx.db, `SELECT business_id, account, CASE WHEN category = '' THEN account ELSE category END AS category, SUM(debit - credit) AS total FROM daily_totals INDEXED BY idx_daily_totals_account
                 WHERE business_id IN (${p}) AND entry_date BETWEEN ? AND ? AND account IN ('stock_loss', 'cash_diff') GROUP BY business_id, account, 3 HAVING SUM(debit - credit) <> 0`, ...scope, from, to),
    all(ctx.db, `SELECT business_id, entry_type, SUM(debit) AS money_in, SUM(credit) AS money_out
                 FROM daily_totals INDEXED BY idx_daily_totals_account WHERE business_id IN (${p}) AND entry_date BETWEEN ? AND ? AND account = 'cash' GROUP BY business_id, entry_type ORDER BY business_id, entry_type`, ...scope, from, to),
    all(ctx.db, `SELECT s.business_id, si.product_id, si.name, ROUND(SUM(si.qty - si.returned_qty), 3) AS qty,
                   SUM(ROUND(si.line_total * (1.0 - si.returned_qty / si.qty) * (CASE WHEN s.subtotal > 0 THEN s.total * 1.0 / s.subtotal ELSE 0 END))) AS revenue,
                   SUM(ROUND((si.qty - si.returned_qty) * si.unit_cost)) AS cost,
                   (SELECT updated_at FROM product_images img WHERE img.product_id = si.product_id) AS image_v
                 FROM sale_items si JOIN sales s ON s.id = si.sale_id WHERE s.status = 'completed' AND s.business_id IN (${p}) AND s.entry_date BETWEEN ? AND ?
                 GROUP BY s.business_id, si.product_id ORDER BY revenue DESC LIMIT 30`, ...scope, from, to),
    scope.includes('fuel')
      ? all(ctx.db, `SELECT p.name, ROUND(SUM(r.liters), 3) AS qty, SUM(r.amount) AS revenue, SUM(ROUND(r.liters * r.unit_cost)) AS cost
                     FROM fuel_shift_readings r JOIN fuel_shifts s ON s.id = r.shift_id JOIN products p ON p.id = r.product_id
                     WHERE s.business_id = 'fuel' AND s.status = 'completed' AND s.entry_date BETWEEN ? AND ? GROUP BY p.id`, from, to)
      : Promise.resolve([]),
    all(ctx.db, `SELECT entry_date, business_id, -SUM(CASE WHEN account = 'sales' THEN debit - credit ELSE 0 END) AS revenue, -SUM(debit - credit) AS profit
                 FROM daily_totals INDEXED BY idx_daily_totals_account WHERE business_id IN (${p}) AND entry_date BETWEEN ? AND ? AND account IN (${placeholders(PNL_ACCOUNTS)})
                 GROUP BY entry_date, business_id ORDER BY entry_date DESC`, ...scope, from, to, ...PNL_ACCOUNTS),
    all(ctx.db, `SELECT business_id, SUM(debit) AS given, SUM(credit) AS collected
                 FROM daily_totals INDEXED BY idx_daily_totals_account WHERE business_id IN (${p}) AND entry_date BETWEEN ? AND ? AND account = 'receivable' GROUP BY business_id`, ...scope, from, to),
  ]);
  const [methods, counts] = await Promise.all([
    // Money taken for sales (net of refunds/cancellations), per payment method.
    all(ctx.db, `SELECT t.business_id, t.method_id, pm.name AS method_name, SUM(t.debit - t.credit) AS total FROM daily_totals t INDEXED BY idx_daily_totals_account JOIN payment_methods pm ON pm.id = t.method_id
                 WHERE t.business_id IN (${p}) AND t.entry_date BETWEEN ? AND ? AND t.account = 'cash' AND t.entry_type IN ('sale', 'sale_void', 'sale_return', 'fuel_shift', 'fuel_shift_void', 'fuel_settle', 'fuel_sale', 'fuel_sale_void')
                 GROUP BY t.business_id, t.method_id HAVING SUM(t.debit - t.credit) <> 0 ORDER BY pm.sort`, ...scope, from, to),
    all(ctx.db, `SELECT business_id, entry_date, COUNT(*) AS sales FROM sales WHERE business_id IN (${p}) AND entry_date BETWEEN ? AND ? AND status = 'completed'
                 GROUP BY business_id, entry_date`, ...scope, from, to),
  ]);
  return { business: ctx.url.searchParams.get('business') || 'all', from, to, scope, profit, expenses, losses, cashFlow, topProducts, fuel, daily, credit, methods, counts };
}


// ── Business report (store): everything a shopkeeper looks at ────
/**
 * For one business and a period, with the same figures for the period just before:
 * profit and loss, sales and receipts, best sellers with profit, slow movers, low
 * stock, sales per cashier, payment methods, expenses, customers, debts, purchases.
 */
export async function businessReport(ctx: Ctx) {
  const business = requireBiz(ctx, ctx.url.searchParams.get('business'), 'reports');
  const from = ctx.url.searchParams.get('from') || today().slice(0, 8) + '01';
  const to = ctx.url.searchParams.get('to') || today();
  const span = Math.round((Date.parse(to) - Date.parse(from)) / 86_400_000) + 1;
  const pFrom = addDays(from, -span), pTo = addDays(from, -1);
  const salesStats = (f: string, t: string) => first<any>(ctx.db, `SELECT COUNT(CASE WHEN status = 'completed' THEN 1 END) AS count,
      COALESCE(SUM(CASE WHEN status = 'completed' THEN total - returned_amount END), 0) AS net, COALESCE(SUM(CASE WHEN status = 'completed' THEN discount END), 0) AS discount,
      COALESCE(SUM(CASE WHEN status = 'completed' THEN returned_amount END), 0) AS returned, COUNT(CASE WHEN status = 'completed' AND returned_amount > 0 THEN 1 END) AS returns,
      COUNT(CASE WHEN status = 'voided' THEN 1 END) AS cancelled, COALESCE(SUM(CASE WHEN status = 'voided' THEN total END), 0) AS cancelled_total
    FROM sales WHERE business_id = ? AND entry_date BETWEEN ? AND ?`, business, f, t);
  const [profit, prevProfit, stats, prevStats, products, slow, low, stock, cashiers, methods, expenses, daily, customers, debtors, owed, purchases, credit, itemsSold] = await Promise.all([
    pnl(ctx.db, [business], from, to), pnl(ctx.db, [business], pFrom, pTo),
    salesStats(from, to), salesStats(pFrom, pTo),
    all(ctx.db, `SELECT si.product_id, si.name, ROUND(SUM(si.qty - si.returned_qty), 3) AS qty,
        SUM(ROUND(si.line_total * (1.0 - si.returned_qty / si.qty) * (CASE WHEN s.subtotal > 0 THEN s.total * 1.0 / s.subtotal ELSE 0 END))) AS revenue,
        SUM(ROUND((si.qty - si.returned_qty) * si.unit_cost)) AS cost, COUNT(DISTINCT s.id) AS sales
      FROM sale_items si JOIN sales s ON s.id = si.sale_id WHERE s.status = 'completed' AND s.business_id = ? AND s.entry_date BETWEEN ? AND ?
      GROUP BY si.product_id ORDER BY revenue DESC LIMIT 50`, business, from, to),
    all(ctx.db, `SELECT p.id, p.name, p.unit, p.stock_qty, ROUND(p.stock_qty * p.avg_cost) AS value,
        (SELECT MAX(s.entry_date) FROM sale_items si JOIN sales s ON s.id = si.sale_id WHERE si.product_id = p.id AND s.status = 'completed') AS last_sold
      FROM products p WHERE p.business_id = ? AND p.active = 1 AND p.track_stock = 1 AND p.stock_qty > 0
        AND NOT EXISTS (SELECT 1 FROM sale_items si JOIN sales s ON s.id = si.sale_id WHERE si.product_id = p.id AND s.status = 'completed' AND s.entry_date BETWEEN ? AND ?)
      ORDER BY value DESC LIMIT 15`, business, from, to),
    all(ctx.db, `SELECT id, name, unit, stock_qty, reorder_level FROM products WHERE business_id = ? AND active = 1 AND track_stock = 1 AND (stock_qty <= 0 OR stock_qty <= reorder_level)
      ORDER BY stock_qty LIMIT 20`, business),
    first<any>(ctx.db, `SELECT COUNT(*) AS items, COALESCE(ROUND(SUM(CASE WHEN stock_qty > 0 THEN stock_qty * avg_cost END)), 0) AS value FROM products WHERE business_id = ? AND active = 1 AND track_stock = 1`, business),
    all(ctx.db, `SELECT u.full_name AS name, COUNT(*) AS count, SUM(s.total - s.returned_amount) AS total FROM sales s JOIN users u ON u.id = s.created_by
      WHERE s.business_id = ? AND s.entry_date BETWEEN ? AND ? AND s.status = 'completed' GROUP BY s.created_by ORDER BY total DESC`, business, from, to),
    all(ctx.db, `SELECT pm.name AS method, SUM(t.debit - t.credit) AS total FROM daily_totals t INDEXED BY idx_daily_totals_account JOIN payment_methods pm ON pm.id = t.method_id
      WHERE t.business_id = ? AND t.entry_date BETWEEN ? AND ? AND t.account = 'cash' AND t.entry_type IN ('sale', 'sale_void', 'sale_return', 'fuel_sale', 'fuel_sale_void')
      GROUP BY t.method_id HAVING SUM(t.debit - t.credit) <> 0 ORDER BY pm.sort`, business, from, to),
    all(ctx.db, `SELECT category, SUM(debit - credit) AS total FROM daily_totals INDEXED BY idx_daily_totals_account WHERE business_id = ? AND entry_date BETWEEN ? AND ? AND account = 'expense'
      GROUP BY category HAVING SUM(debit - credit) <> 0 ORDER BY total DESC`, business, from, to),
    all(ctx.db, `SELECT entry_date, -SUM(CASE WHEN account = 'sales' THEN debit - credit ELSE 0 END) AS revenue, -SUM(debit - credit) AS profit
      FROM daily_totals INDEXED BY idx_daily_totals_account WHERE business_id = ? AND entry_date BETWEEN ? AND ? AND account IN (${placeholders(PNL_ACCOUNTS)}) GROUP BY entry_date ORDER BY entry_date`, business, from, to, ...PNL_ACCOUNTS),
    all(ctx.db, `SELECT c.id, c.name, COUNT(*) AS count, SUM(s.total - s.returned_amount) AS total FROM sales s JOIN customers c ON c.id = s.customer_id
      WHERE s.business_id = ? AND s.entry_date BETWEEN ? AND ? AND s.status = 'completed' GROUP BY c.id ORDER BY total DESC LIMIT 10`, business, from, to),
    all(ctx.db, `SELECT c.name, b.balance, b.last_decrease AS last_paid FROM account_balances b JOIN customers c ON c.id = b.customer_id
      WHERE b.business_id = ? AND b.account = 'receivable' AND b.balance > 0 ORDER BY b.balance DESC LIMIT 10`, business),
    all(ctx.db, `SELECT s.name, -b.balance AS balance FROM account_balances b JOIN suppliers s ON s.id = b.supplier_id
      WHERE b.business_id = ? AND b.account = 'payable' AND b.balance < 0 ORDER BY b.balance LIMIT 10`, business),
    first<any>(ctx.db, `SELECT COUNT(*) AS count, COALESCE(SUM(total), 0) AS total, COALESCE(SUM(paid_amount), 0) AS paid FROM purchases
      WHERE business_id = ? AND entry_date BETWEEN ? AND ? AND status = 'completed'`, business, from, to),
    first<any>(ctx.db, `SELECT COALESCE(SUM(debit), 0) AS given, COALESCE(SUM(credit), 0) AS collected FROM daily_totals INDEXED BY idx_daily_totals_account
      WHERE business_id = ? AND entry_date BETWEEN ? AND ? AND account = 'receivable'`, business, from, to),
    first<any>(ctx.db, `SELECT COALESCE(ROUND(SUM(si.qty - si.returned_qty), 3), 0) AS qty FROM sale_items si JOIN sales s ON s.id = si.sale_id
      WHERE s.business_id = ? AND s.entry_date BETWEEN ? AND ? AND s.status = 'completed'`, business, from, to),
  ]);
  // Expiry (as of today, whatever the period): stock on the shelf that is expired or expires within 90 days.
  const t0 = today();
  const [expiringRows, undated] = await Promise.all([
    all<any>(ctx.db, `SELECT id, name, unit, stock_qty, expiry_date, ROUND(stock_qty * avg_cost) AS value, ROUND(stock_qty * sale_price) AS retail FROM products
      WHERE business_id = ? AND active = 1 AND deleted_at IS NULL AND track_stock = 1 AND stock_qty > 0 AND expiry_date IS NOT NULL AND expiry_date <= ?
      ORDER BY expiry_date, name LIMIT 100`, business, addDays(t0, 90)),
    first<any>(ctx.db, `SELECT COUNT(*) AS n FROM products WHERE business_id = ? AND active = 1 AND deleted_at IS NULL AND track_stock = 1 AND stock_qty > 0 AND expiry_date IS NULL`, business),
  ]);
  const bucket = (from: number, to: number) => {
    const list = expiringRows.filter((x) => { const dd = Math.round((Date.parse(x.expiry_date) - Date.parse(t0)) / 86_400_000); return dd >= from && dd <= to; });
    return { count: list.length, value: list.reduce((v, x) => v + x.value, 0) };
  };
  const expiry = {
    today: t0, items: expiringRows.map((x) => ({ ...x, days: Math.round((Date.parse(x.expiry_date) - Date.parse(t0)) / 86_400_000) })),
    expired: bucket(-100000, -1), within30: bucket(0, 30), within60: bucket(31, 60), within90: bucket(61, 90), undated: undated?.n ?? 0,
  };
  const [owedTotal, debtTotal, slshTop] = await Promise.all([
    first<any>(ctx.db, `SELECT COALESCE(SUM(balance), 0) AS total, COUNT(*) AS count FROM account_balances WHERE business_id = ? AND account = 'receivable' AND balance > 0`, business),
    first<any>(ctx.db, `SELECT COALESCE(-SUM(balance), 0) AS total, COUNT(*) AS count FROM account_balances WHERE business_id = ? AND account = 'payable' AND balance < 0`, business),
    all<any>(ctx.db, `SELECT c.name, x.owed AS balance FROM (SELECT customer_id, SUM(CASE kind WHEN 'debt' THEN amount ELSE -amount END) AS owed FROM slsh_entries
      WHERE business_id = ? AND status = 'completed' GROUP BY customer_id) x JOIN customers c ON c.id = x.customer_id WHERE x.owed > 0 ORDER BY x.owed DESC`, business),
  ]);
  return {
    business, from, to, previous: { from: pFrom, to: pTo, profit: prevProfit[business], sales: prevStats },
    profit: profit[business], sales: { ...stats, items: itemsSold?.qty ?? 0 }, products, slow, low, stock, cashiers, methods, expenses, daily,
    customers, debtors: { total: owedTotal?.total ?? 0, count: owedTotal?.count ?? 0, top: debtors,
      slsh: { total: slshTop.reduce((t: number, x: any) => t + x.balance, 0), count: slshTop.length, top: slshTop.slice(0, 10) } },
    suppliers: { total: debtTotal?.total ?? 0, count: debtTotal?.count ?? 0, top: owed }, purchases, credit, expiry,
  };
}

/** Every financial transaction, newest first. */
export async function ledger(ctx: Ctx) {
  const scope = bizScope(ctx, ctx.url.searchParams.get('business'), 'reports');
  const from = ctx.url.searchParams.get('from') || today(-7);
  const to = ctx.url.searchParams.get('to') || today();
  const type = ctx.url.searchParams.get('type');
  const q = ctx.url.searchParams.get('q');
  return all(ctx.db,
    `SELECT e.*, u.full_name AS created_by_name,
            (SELECT SUM(amount) FROM journal_lines l WHERE l.entry_id = e.id AND l.account = 'cash') AS cash_effect
     FROM journal_entries e JOIN users u ON u.id = e.created_by
     WHERE e.business_id IN (${placeholders(scope)}) AND e.entry_date BETWEEN ? AND ? ${type ? 'AND e.type = ?' : ''} ${q ? 'AND e.memo LIKE ?' : ''}
     ORDER BY e.entry_date DESC, e.created_at DESC LIMIT 1000`, ...scope, from, to, ...(type ? [type] : []), ...(q ? [`%${q}%`] : []));
}

export async function entryLines(ctx: Ctx) {
  const e = await first<any>(ctx.db, 'SELECT * FROM journal_entries WHERE id = ?', ctx.params.id);
  if (!e) throw new HttpError(404, 'Not found');
  bizScope(ctx, e.business_id, 'reports');
  const lines = await all(ctx.db, `SELECT l.*, pm.name AS method_name, c.name AS customer_name, s.name AS supplier_name FROM journal_lines l
    LEFT JOIN payment_methods pm ON pm.id = l.method_id LEFT JOIN customers c ON c.id = l.customer_id LEFT JOIN suppliers s ON s.id = l.supplier_id WHERE entry_id = ? ORDER BY l.id`, e.id);
  return { ...e, lines };
}

// ── Daily closing ───────────────────────────────────────────────
export async function closingPreview(ctx: Ctx) {
  const business = requireBiz(ctx, ctx.url.searchParams.get('business'), 'close');
  const date = entryDate(ctx.url.searchParams.get('date'));
  const [lines, existing, last, dayPnl, credit] = await Promise.all([
    closingLines(ctx.db, business, date),
    first(ctx.db, `SELECT d.*, u.full_name AS closed_by_name FROM daily_closings d JOIN users u ON u.id = d.closed_by
                   WHERE d.business_id = ? AND d.entry_date = ? AND d.status = 'closed'`, business, date),
    first<any>(ctx.db, `SELECT MAX(entry_date) AS d FROM daily_closings WHERE business_id = ? AND status = 'closed'`, business),
    pnl(ctx.db, [business], date, date),
    first<any>(ctx.db, `SELECT COALESCE(SUM(debit), 0) AS given, COALESCE(SUM(credit), 0) AS collected
                        FROM daily_totals INDEXED BY idx_daily_totals_account WHERE business_id = ? AND entry_date = ? AND account = 'receivable'`, business, date),
  ]);
  // The day in plain numbers: sales, returns and cancellations, purchases, and what was spent on what.
  const [sales, items, purchases, expenses] = await Promise.all([
    first<any>(ctx.db, `SELECT COUNT(CASE WHEN status = 'completed' THEN 1 END) AS count, COALESCE(SUM(CASE WHEN status = 'completed' THEN total - returned_amount END), 0) AS total,
        COALESCE(SUM(CASE WHEN status = 'completed' THEN returned_amount END), 0) AS returned, COUNT(CASE WHEN status = 'voided' THEN 1 END) AS cancelled
      FROM sales WHERE business_id = ? AND entry_date = ?`, business, date),
    all(ctx.db, `SELECT si.name, ROUND(SUM(si.qty - si.returned_qty), 3) AS qty, SUM(si.line_total) AS amount FROM sale_items si JOIN sales s ON s.id = si.sale_id
      WHERE s.business_id = ? AND s.entry_date = ? AND s.status = 'completed' GROUP BY si.product_id ORDER BY amount DESC LIMIT 5`, business, date),
    first<any>(ctx.db, `SELECT COUNT(*) AS count, COALESCE(SUM(total), 0) AS total, COALESCE(SUM(total - paid_amount), 0) AS owed FROM purchases
      WHERE business_id = ? AND entry_date = ? AND status = 'completed'`, business, date),
    all(ctx.db, `SELECT category, COUNT(*) AS count, SUM(amount) AS total FROM expenses WHERE business_id = ? AND entry_date = ? AND status = 'completed' GROUP BY category ORDER BY total DESC`, business, date),
  ]);
  return { business, date, lines, closing: existing, lastClosed: last?.d ?? null, locked: Boolean(last?.d && date <= last.d), day: dayPnl[business], credit,
    sales, topItems: items, purchases, expenses };
}

export async function createClosing(ctx: Ctx) {
  const b = ctx.body;
  const business = requireBiz(ctx, b.business, 'close');
  const date = entryDate(b.date);
  await assertDayOpen(ctx.db, business, date);
  const lines = await closingLines(ctx.db, business, date);
  const counted = b.counted ?? {};
  for (const l of lines) {
    if (counted[l.method_id] === undefined || counted[l.method_id] === '') throw bad(`Enter the counted amount for ${l.method_name}`);
    l.counted = cents(counted[l.method_id], `${l.method_name} counted`, { min: -1e12 });
    l.difference = l.counted - l.expected;
  }
  const totalExpected = lines.reduce((s, l) => s + l.expected, 0);
  const totalCounted = lines.reduce((s, l) => s + l.counted, 0);
  const totalDiff = totalCounted - totalExpected;
  const anyDiff = lines.some((l) => l.difference !== 0);
  const explanation = str(b.explanation, 'Explanation', { max: 500 });
  if (anyDiff && !explanation) throw bad('The counted money does not match the expected money. Explain the difference before closing.');

  const id = newId();
  const tx = new Tx(ctx.db, ctx.user);
  tx.run(`INSERT INTO daily_closings (id, business_id, entry_date, total_expected, total_counted, total_difference, explanation, closed_by, closed_at)
          VALUES (?,?,?,?,?,?,?,?,?)`, id, business, date, totalExpected, totalCounted, totalDiff, explanation, ctx.user.id, nowIso());
  for (const l of lines) {
    tx.run(`INSERT INTO daily_closing_lines (id, closing_id, method_id, opening, sales_in, collections, expenses_out, suppliers_out, transfers, other, expected, counted, difference)
            VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?)`, newId(), id, l.method_id, l.opening, l.sales_in, l.collections, l.expenses_out, l.suppliers_out, l.transfers, l.other, l.expected, l.counted, l.difference);
  }
  // Book the differences so the system balance equals the money really counted; the gap stays visible as a cash difference.
  tx.journal({ business, date, type: 'closing_diff', refType: 'closing', refId: id, amount: lines.reduce((s, l) => s + Math.abs(l.difference), 0), memo: `Daily closing ${date}: counted ${(totalCounted / 100).toFixed(2)}, expected ${(totalExpected / 100).toFixed(2)}${anyDiff ? ` — ${explanation}` : ''}` },
    lines.flatMap((l) => [{ account: 'cash' as const, amount: l.difference, method: l.method_id }, { account: 'cash_diff' as const, amount: -l.difference, category: 'Daily closing' }]));
  tx.audit('close_day', 'daily_closing', id, business, { date, totalExpected, totalCounted, differences: lines.map((l) => [l.method_id, l.difference]) });
  return tx.commit(idemKey(ctx), { id });
}

export async function listClosings(ctx: Ctx) {
  const scope = bizScope(ctx, ctx.url.searchParams.get('business'));
  return all(ctx.db, `SELECT d.*, u.full_name AS closed_by_name, r.full_name AS reopened_by_name FROM daily_closings d JOIN users u ON u.id = d.closed_by
                      LEFT JOIN users r ON r.id = d.reopened_by WHERE d.business_id IN (${placeholders(scope)}) ORDER BY d.entry_date DESC, d.closed_at DESC LIMIT 200`, ...scope);
}

export async function getClosing(ctx: Ctx) {
  const d = await first<any>(ctx.db, `SELECT d.*, b.name AS business_name, u.full_name AS closed_by_name, r.full_name AS reopened_by_name FROM daily_closings d
    JOIN businesses b ON b.id = d.business_id JOIN users u ON u.id = d.closed_by LEFT JOIN users r ON r.id = d.reopened_by WHERE d.id = ?`, ctx.params.id);
  if (!d) throw new HttpError(404, 'Not found');
  bizScope(ctx, d.business_id);
  const lines = await all(ctx.db, 'SELECT l.*, pm.name AS method_name FROM daily_closing_lines l JOIN payment_methods pm ON pm.id = l.method_id WHERE closing_id = ? ORDER BY pm.sort', d.id);
  return { ...d, lines };
}

export async function reopenClosing(ctx: Ctx) {
  const d = await first<any>(ctx.db, 'SELECT * FROM daily_closings WHERE id = ?', ctx.params.id);
  if (!d) throw new HttpError(404, 'Not found');
  const business = requireBiz(ctx, d.business_id, 'void');
  if (d.status !== 'closed') throw new HttpError(409, 'This closing was already reopened');
  const later = await first(ctx.db, `SELECT id FROM daily_closings WHERE business_id = ? AND status = 'closed' AND entry_date > ?`, business, d.entry_date);
  if (later) throw new HttpError(409, 'A later day is closed. Reopen the latest day first.');
  const reason = str(ctx.body.reason, 'Reason', { required: true, max: 300 });
  const tx = new Tx(ctx.db, ctx.user);
  tx.run(`UPDATE daily_closings SET status = 'reopened', reopened_by = ?, reopened_at = ?, reopen_reason = ? WHERE id = ? AND status = 'closed'`, ctx.user.id, nowIso(), reason, d.id);
  await tx.reverse('closing', d.id, d.entry_date, 'closing_reopen', `Reopened day ${d.entry_date}: ${reason}`);
  tx.audit('reopen_day', 'daily_closing', d.id, business, { date: d.entry_date, reason });
  return tx.commit(idemKey(ctx), { id: d.id });
}

// ── Audit ───────────────────────────────────────────────────────
export async function auditLog(ctx: Ctx) {
  const from = ctx.url.searchParams.get('from') || today(-7);
  const to = ctx.url.searchParams.get('to') || today();
  return all(ctx.db, `SELECT a.*, u.full_name AS user_name FROM audit_log a LEFT JOIN users u ON u.id = a.user_id
                      WHERE a.created_at >= ? AND a.created_at < ? ORDER BY a.created_at DESC LIMIT 1000`, from, addDays(to, 1));
}
