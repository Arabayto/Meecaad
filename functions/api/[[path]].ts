// The whole API: one Cloudflare Pages Function in the same project as the SPA.
// The D1 database is reached only through the `DB` binding here; no database
// credentials or API tokens ever reach the browser.

import * as auth from '../../server/auth';
import * as cat from '../../server/catalog';
import * as fuel from '../../server/fuel';
import * as ops from '../../server/ops';
import * as rep from '../../server/reports';
import * as rest from '../../server/restaurant';
import * as track from '../../server/tracking';
import * as storeSales from '../../server/storeSales';
import * as cleanStart from '../../server/cleanStart';
import * as shifts from '../../server/shifts';
import * as fuelShifts from '../../server/fuelShifts';
import * as fuelItems from '../../server/fuelItems';
import * as reminders from '../../server/reminders';
import * as emp from '../../server/employees';
import { ensureSchema } from '../../server/migrate';
import { metered } from '../../server/metered';
import { BUSINESSES, HttpError, all, can, today, type Ctx, type Env, type Perm } from '../../server/lib';

type Handler = (ctx: Ctx) => Promise<unknown>;
// [method, path, handler, permission required for any business ('' = signed in)]
const routes: [string, string, Handler, Perm | ''][] = [
  ['GET', '/bootstrap', bootstrap, ''],
  ['POST', '/auth/password', auth.changeOwnPassword, ''],
  ['GET', '/users', auth.listUsers, 'team'],
  ['GET', '/admin/clean-start', cleanStart.status, 'users'],
  ['POST', '/admin/clean-start', cleanStart.run, 'users'],
  ['POST', '/users', auth.createUser, 'team'],
  ['PATCH', '/users/:id', auth.updateUser, 'team'],
  ['POST', '/users/:id/signout', auth.signOutUser, 'team'],
  ['GET', '/signins', auth.signInLog, 'team'],

  // Employee accounts: advances, lost money, forgotten debts, monthly salary (Branch Admin, Super Admin).
  ['GET', '/employees', emp.listEmployees, 'team'],
  ['POST', '/employees', emp.createEmployee, 'team'],
  ['GET', '/employees/:id', emp.getEmployee, 'team'],
  ['PATCH', '/employees/:id', emp.updateEmployee, 'team'],
  ['POST', '/employees/:id/entries', emp.addEntry, 'team'],
  ['POST', '/employees/:id/pay', emp.paySalary, 'team'],
  ['POST', '/employee-entries/:id/reverse', emp.reverseEntry, 'team'],
  ['GET', '/salary-payments', emp.listSalaryPayments, 'team'],
  ['POST', '/salary-payments/:id/cancel', emp.cancelSalary, 'team'],

  ['GET', '/payment-methods', cat.listMethods, ''],
  ['POST', '/payment-methods', cat.createMethod, 'users'],
  ['PATCH', '/payment-methods/:id', cat.updateMethod, 'users'],

  ['GET', '/products', cat.listProducts, ''],
  ['POST', '/products', cat.createProduct, 'catalog'],
  ['PATCH', '/products/:id', cat.updateProduct, 'catalog'],
  ['POST', '/products/bulk', cat.bulkCreateProducts, 'catalog'],
  ['GET', '/product-categories', cat.listProductCategories, ''],
  ['POST', '/product-categories', cat.createProductCategory, ''],
  ['PATCH', '/product-categories/:id', cat.updateProductCategory, ''],
  ['GET', '/products/:id/delete-check', cat.deleteCheck, 'catalog'],
  ['POST', '/products/:id/delete', cat.deleteProduct, 'catalog'],
  ['POST', '/products/:id/restore', cat.restoreProduct, 'catalog'],
  ['GET', '/products/:id/prices', cat.priceHistory, ''],
  ['GET', '/products/:id/image', cat.getImage, ''],
  ['POST', '/products/:id/image', cat.saveImage, ''],
  ['POST', '/stock/adjust', cat.adjustStock, ''],
  ['GET', '/stock/movements', cat.stockMovements, ''],

  ['GET', '/customers', cat.customers.list, ''],
  ['POST', '/customers', cat.customers.create, ''],
  ['POST', '/customers/bulk', cat.customers.bulk, ''],
  ['PATCH', '/customers/:id', cat.customers.update, ''],
  ['POST', '/customers/:id/delete', cat.customers.remove, ''],
  ['POST', '/customers/:id/restore', cat.customers.restore, ''],
  ['GET', '/customers/:id/statement', cat.customers.statement, ''],
  // WhatsApp debt reminders: the message wording per business, and a record of each reminder sent.
  ['GET', '/reminders/settings', reminders.settings, ''],
  ['PATCH', '/reminders/settings', reminders.setSettings, ''],
  ['POST', '/customers/:id/remind', reminders.remind, ''],
  ['GET', '/customers/:id/reminders', reminders.history, ''],
  ['POST', '/customers/:id/debt', ops.createDebt, ''],
  ['POST', '/debts/:id/void', ops.voidDebt, ''],
  ['POST', '/slsh/:id/void', ops.voidSlsh, ''],
  ['GET', '/suppliers', cat.suppliers.list, ''],
  ['POST', '/suppliers', cat.suppliers.create, ''],
  ['PATCH', '/suppliers/:id', cat.suppliers.update, ''],
  ['POST', '/suppliers/:id/delete', cat.suppliers.remove, ''],
  ['POST', '/suppliers/:id/restore', cat.suppliers.restore, ''],
  ['GET', '/suppliers/:id/statement', cat.suppliers.statement, ''],

  ['GET', '/sales', ops.listSales, ''],
  ['POST', '/sales', ops.createSale, ''],
  ['GET', '/sales/stats', storeSales.stats, ''],
  ['GET', '/sales/records', storeSales.records, ''],
  ['GET', '/sales/:id', ops.getSale, ''],
  ['POST', '/sales/:id/void', ops.voidSale, ''],
  ['POST', '/sales/:id/return', ops.returnSale, ''],
  ['GET', '/purchases', ops.listPurchases, ''],
  ['POST', '/purchases', ops.createPurchase, ''],
  ['POST', '/purchases/:id/void', ops.voidPurchase, ''],
  ['GET', '/expenses', ops.listExpenses, ''],
  ['POST', '/expenses', ops.createExpense, ''],
  ['POST', '/expenses/batch', ops.createExpenses, ''],
  ['POST', '/expenses/:id/void', ops.voidExpense, ''],
  ['POST', '/money', ops.createMovement, ''],
  ['POST', '/money/:id/void', ops.voidMovement, ''],

  ['GET', '/fuel/setup', cat.fuelSetup, ''],
  ['POST', '/fuel/tanks', cat.createTank, ''],
  ['PATCH', '/fuel/tanks/:id', cat.updateTank, ''],
  ['POST', '/fuel/pumps', cat.createPump, ''],
  ['PATCH', '/fuel/pumps/:id', cat.updatePump, ''],
  ['GET', '/fuel/shifts', fuel.listShifts, ''],
  ['GET', '/fuel/current', fuelShifts.current, ''],
  ['POST', '/fuel/open', fuelShifts.openShift, ''],
  ['POST', '/fuel/close', fuelShifts.closeShift, ''],
  ['POST', '/fuel/sales', fuelShifts.createSale, ''],
  ['POST', '/fuel/sales/:id/void', fuelShifts.voidSale, ''],
  ['GET', '/fuel/sessions', fuelShifts.listShifts, ''],
  ['GET', '/fuel/sessions/:id', fuelShifts.getShift, ''],
  ['GET', '/fuel/summary', fuelShifts.summary, ''],
  ['GET', '/fuel/items', fuelItems.listItems, ''],
  ['POST', '/fuel/items', fuelItems.createItem, ''],
  ['PATCH', '/fuel/items/:id', fuelItems.updateItem, ''],
  ['POST', '/fuel/items/:id/stock', fuelItems.changeStock, ''],
  ['GET', '/fuel/items/:id/log', fuelItems.stockLog, ''],
  ['GET', '/expense-categories', fuelItems.listCategories, ''],
  ['POST', '/expense-categories', fuelItems.createCategory, ''],
  ['PATCH', '/expense-categories/:id', fuelItems.updateCategory, ''],
  ['GET', '/fuel/shift-times', fuelShifts.getShiftTimes, ''],
  ['POST', '/fuel/shift-times', fuelShifts.setShiftTimes, ''],
  ['GET', '/shift-times', fuelShifts.getShiftTimes, ''],     // ?business=restaurant (or fuel)
  ['POST', '/shift-times', fuelShifts.setShiftTimes, ''],
  ['GET', '/rates', fuel.getRates, ''],
  ['POST', '/rates', fuel.setRate, ''],
  ['POST', '/fuel/shifts', fuel.createShift, ''],
  ['GET', '/fuel/shifts/:id', fuel.getShift, ''],
  ['POST', '/fuel/shifts/:id/void', fuel.voidShift, ''],
  ['GET', '/fuel/dips', fuel.listDips, ''],
  ['POST', '/fuel/dips', fuel.createDip, ''],
  ['GET', '/fuel/reconciliation', fuel.reconciliation, ''],

  ['GET', '/restaurant/tables', rest.listTables, ''],
  ['POST', '/restaurant/tables', rest.createTable, ''],
  ['PATCH', '/restaurant/tables/:id', rest.updateTable, ''],
  ['GET', '/restaurant/orders', rest.listOrders, ''],
  ['POST', '/restaurant/orders', rest.createOrder, ''],
  ['PATCH', '/restaurant/orders/:id', rest.updateOrder, ''],
  ['POST', '/restaurant/orders/:id/pay', rest.payOrder, ''],
  ['POST', '/restaurant/orders/:id/cancel', rest.cancelOrder, ''],
  ['GET', '/restaurant/safari', rest.safari, ''],
  ['PATCH', '/restaurant/safari', rest.setSafari, ''],

  ['GET', '/dashboard', rep.dashboard, 'reports'],
  ['GET', '/reports/summary', rep.summary, 'reports'],
  ['GET', '/reports/ledger', rep.ledger, 'reports'],
  ['GET', '/reports/entries/:id', rep.entryLines, 'reports'],
  ['GET', '/shifts/mine', shifts.myShift, ''],
  ['POST', '/shifts/close', shifts.closeShift, ''],
  ['GET', '/shifts/open', shifts.openShifts, ''],
  ['GET', '/shifts/summary', shifts.shiftSummary, ''],
  ['GET', '/shifts/products', shifts.shiftProducts, ''],
  ['GET', '/shifts', shifts.listShifts, ''],
  ['GET', '/shifts/:id', shifts.getShift, ''],
  ['POST', '/shifts/:id/reopen', shifts.reopenShift, ''],
  ['GET', '/period-locks', shifts.listLocks, ''],
  ['POST', '/period-locks', shifts.lockPeriod, ''],
  ['POST', '/period-locks/:id/unlock', shifts.unlockPeriod, ''],
  ['GET', '/reports/business', rep.businessReport, ''],
  ['GET', '/tracking/profit', track.profit, ''],
  ['GET', '/tracking/xisaab', track.xisaab, ''],
  ['GET', '/closing/preview', rep.closingPreview, 'close'],
  ['GET', '/closing', rep.listClosings, ''],
  ['POST', '/closing', rep.createClosing, 'close'],
  ['GET', '/closing/:id', rep.getClosing, ''],
  ['POST', '/closing/:id/reopen', rep.reopenClosing, 'void'],
  ['GET', '/audit', rep.auditLog, 'users'],
];

async function bootstrap(ctx: Ctx) {
  const [businesses, methods] = await Promise.all([
    all(ctx.db, `SELECT * FROM businesses WHERE id IN (${ctx.user.businesses.map(() => '?').join(',') || "''"}) ORDER BY sort`, ...ctx.user.businesses),
    all(ctx.db, 'SELECT * FROM payment_methods ORDER BY sort, name'),
  ]);
  return { user: ctx.user, businesses, methods, today: today() };
}

const json = (data: unknown, status = 200) =>
  new Response(JSON.stringify(data), { status, headers: { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' } });

function match(pattern: string, path: string): Record<string, string> | null {
  const a = pattern.split('/'), b = path.split('/');
  if (a.length !== b.length) return null;
  const params: Record<string, string> = {};
  for (let i = 0; i < a.length; i++) {
    if (a[i].startsWith(':')) params[a[i].slice(1)] = decodeURIComponent(b[i]);
    else if (a[i] !== b[i]) return null;
  }
  return params;
}

export async function onRequest({ request, env }: { request: Request; env: Env }): Promise<Response> {
  const meter = env.DB ? metered(env.DB) : null;
  const res = await handle(request, meter?.db as D1Database);
  const rows = meter?.rows() ?? 0;
  res.headers.set('X-Rows-Read', String(rows));
  res.headers.set('X-DB-Calls', String(meter?.calls() ?? 0));
  if (rows > 50_000) console.warn(`Heavy request: ${request.method} ${new URL(request.url).pathname} read ${rows} rows`);
  return res;
}

async function handle(request: Request, db: D1Database): Promise<Response> {
  const url = new URL(request.url);
  const path = url.pathname.replace(/^\/api/, '').replace(/\/$/, '') || '/';
  const method = request.method.toUpperCase();
  try {
    // Mutations must come from our own page: a cross-site form or script cannot set this header.
    if (method !== 'GET' && request.headers.get('X-Requested-With') !== 'meecaad') throw new HttpError(403, 'Request blocked');
    // …and from our own address (a browser always sends Origin on these requests).
    const origin = request.headers.get('Origin');
    if (method !== 'GET' && origin && origin !== url.origin) throw new HttpError(403, 'Request blocked');
    if (!['GET', 'POST', 'PATCH'].includes(method)) throw new HttpError(405, 'Not allowed');
    // Pictures are the largest thing ever sent (resized in the browser first).
    if (Number(request.headers.get('Content-Length') ?? 0) > 3_000_000) throw new HttpError(413, 'This is too large to send');
    const raw = method === 'GET' ? '' : await request.text();
    if (raw.length > 3_000_000) throw new HttpError(413, 'This is too large to send');
    let body: any = {};
    if (raw) { try { body = JSON.parse(raw); } catch { throw new HttpError(400, 'Invalid request'); } }
    if (body === null || typeof body !== 'object' || Array.isArray(body)) throw new HttpError(400, 'Invalid request');
    if (!db) throw new HttpError(503, 'The database is not connected yet. Put your D1 database ID in wrangler.toml (see docs/SETUP_FROM_PHONE.md) and redeploy.');
    await ensureSchema(db);

    if (path === '/auth/me' && method === 'GET') return await auth.me(db, request);
    if (path === '/auth/login' && method === 'POST') return await auth.login(db, request, body);
    if (path === '/auth/setup' && method === 'POST') return await auth.setup(db, request, body);
    if (path === '/auth/logout' && method === 'POST') return await auth.logout(db, request);

    // The user and the double-tap guard in one trip to the database.
    const idem = method === 'POST' ? request.headers.get('Idempotency-Key') : null;
    const { user, prior } = await auth.sessionUser(db, request, idem);
    if (!user) throw new HttpError(401, 'Please sign in');
    for (const [m, pattern, handler, perm] of routes) {
      if (m !== method) continue;
      const params = match(pattern, path);
      if (!params) continue;
      if (perm && !can(user, perm)) throw new HttpError(403, 'You do not have permission for this action');
      if (!user.businesses.length && BUSINESSES.length) throw new HttpError(403, 'Your account has no business assigned');
      // A repeated request (double tap, retry after a lost connection) gets the first result back,
      // before any check that the first request has already changed (e.g. "already paid").
      if (prior) return json(JSON.parse(prior));
      const result = await handler({ db, req: request, url, params, body, user });
      return result instanceof Response ? result : json(result);
    }
    throw new HttpError(404, 'Not found');
  } catch (err: any) {
    if (err instanceof HttpError) return json({ message: err.message }, err.status);
    console.error(err);
    return json({ message: 'Something went wrong. Nothing was saved. Please try again.' }, 500);
  }
}
