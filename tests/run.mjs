// End-to-end test against the real stack: wrangler Pages dev server + local D1
// (fresh database each run). Walks through the daily workflows of all three
// businesses and checks every figure against hand-calculated values.
//
//   npm test            (builds nothing; uses dist/ if present, else a stub page)

import { spawn, execFileSync } from 'node:child_process';
import { mkdtempSync, mkdirSync, existsSync, writeFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import assert from 'node:assert/strict';

const PORT = 8790;
const BASE = `http://127.0.0.1:${PORT}/api`;
const persist = mkdtempSync(join(tmpdir(), 'meecaad-test-'));
if (!existsSync('dist/index.html')) { mkdirSync('dist', { recursive: true }); writeFileSync('dist/index.html', '<!doctype html><title>test</title>'); }

const wrangler = (...args) => execFileSync('npx', ['wrangler', ...args], { stdio: ['ignore', 'pipe', 'pipe'], env: { ...process.env, CI: '1' } }).toString();
// No migration step: the app must create its own schema on the first request.
const sql = (q) => JSON.parse(wrangler('d1', 'execute', 'meecaad', '--local', '--persist-to', persist, '--json', '--command', q))[0].results;

// A server left over from an interrupted run would answer with its old database.
if (await fetch(`${BASE}/auth/me`).then(() => true, () => false)) {
  console.error(`Port ${PORT} is already in use (a leftover test server?). Stop it and run again.`);
  process.exit(1);
}
let log = '';
const startServer = () => {
  const srv = spawn('npx', ['wrangler', 'pages', 'dev', 'dist', '--port', String(PORT), '--ip', '127.0.0.1', '--persist-to', persist], { stdio: ['ignore', 'pipe', 'pipe'], env: { ...process.env, CI: '1' }, detached: true });
  srv.stdout.on('data', (d) => (log += d));
  srv.stderr.on('data', (d) => (log += d));
  return srv;
};
let server = startServer();
/** Stop the test server (its whole process group) and wait until the port is free. */
async function stopServer() {
  try { process.kill(-server.pid, 'SIGTERM'); } catch {}
  for (let i = 0; i < 60; i++) {
    if (!(await fetch(`${BASE}/auth/me`).then(() => true, () => false))) return;
    await new Promise((r) => setTimeout(r, 500));
  }
}

async function waitUp() {
  for (let i = 0; i < 120; i++) {
    try { const r = await fetch(`${BASE}/auth/me`); if (r.ok) return; } catch {}
    await new Promise((r) => setTimeout(r, 500));
  }
  throw new Error('server did not start\n' + log);
}

function client() {
  let cookie = '';
  const call = async (method, path, body, key) => {
    const headers = { 'Content-Type': 'application/json', 'X-Requested-With': 'meecaad', Cookie: cookie };
    if (method === 'POST') headers['Idempotency-Key'] = key ?? crypto.randomUUID();
    const r = await fetch(BASE + path, { method, headers, body: body ? JSON.stringify(body) : undefined });
    const set = r.headers.get('set-cookie');
    if (set) cookie = set.split(';')[0];
    const data = await r.json().catch(() => null);
    return { status: r.status, data };
  };
  const ok = async (method, path, body, key) => {
    const r = await call(method, path, body, key);
    if (r.status !== 200) throw new Error(`${method} ${path} → ${r.status}: ${JSON.stringify(r.data)}`);
    return r.data;
  };
  return { call, ok, get: (p) => ok('GET', p), post: (p, b, k) => ok('POST', p, b, k), patch: (p, b) => ok('PATCH', p, b), cookie: () => cookie };
}

let passed = 0;
async function step(name, fn) {
  try { await fn(); passed++; console.log(`  ✓ ${name}`); }
  catch (e) { console.error(`  ✗ ${name}\n    ${e.stack || e}`); process.exitCode = 1; throw e; }
}

const owner = client();
const store = (p) => p.figures.today.store;

try {
  await waitUp();
  console.log('Meecaad end-to-end tests');
  let customer, supplier, rice, tea, diesel, tank, pump, sale1, sale2, today;

  await step('first run: owner account setup, login, CSRF and auth guards', async () => {
    assert.equal((await owner.get('/auth/me')).setupRequired, true);
    await owner.post('/auth/setup', { fullName: 'Owner', username: 'owner', password: 'Meec-test-41' });
    assert.equal((await owner.call('POST', '/auth/setup', { fullName: 'X', username: 'x', password: 'xxxxxxxx' })).status, 409);
    const anon = client();
    assert.equal((await anon.call('GET', '/dashboard')).status, 401);
    assert.equal((await anon.call('POST', '/auth/login', { username: 'owner', password: 'wrong-pass' })).status, 401);
    const r = await fetch(`${BASE}/auth/login`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '{}' });
    assert.equal(r.status, 403, 'mutation without X-Requested-With is blocked');
    const boot = await owner.get('/bootstrap');
    today = boot.today;
    assert.equal(boot.businesses.length, 3);
    assert.deepEqual(boot.methods.map((m) => m.name), ['Cash', 'Zaad', 'Edahab']);
  });

  await step('setup: customer, supplier, products with opening stock, owner money', async () => {
    customer = (await owner.post('/customers', { business: 'store', name: 'Ahmed Ali', phone: '063' })).id;
    supplier = (await owner.post('/suppliers', { business: 'store', name: 'Berbera Traders' })).id;
    // The same person/company also deals with the fuel station: the owner shares the record (no duplicate).
    await owner.ok('PATCH', `/customers/${customer}`, { businesses: ['store', 'fuel'] });
    await owner.ok('PATCH', `/suppliers/${supplier}`, { businesses: ['store', 'fuel'] });
    rice = (await owner.post('/products', { business: 'store', name: 'Rice 25kg', kind: 'item', salePrice: 2500, openingQty: 10, openingCost: 2000, reorderLevel: 3 })).id;
    tea = (await owner.post('/products', { business: 'restaurant', name: 'Tea', kind: 'menu', salePrice: 50 })).id;
    assert.equal((await owner.call('POST', '/products', { business: 'store', name: 'Bad', kind: 'fuel' })).status, 400);
  });

  await step('store: add product with only name, cost, selling price and quantity', async () => {
    const quick = await owner.post('/products', { business: 'store', name: 'Biscuits', kind: 'item', salePrice: 120, openingCost: 80, openingQty: 24 });
    const row = (await owner.get('/products?business=store')).find((p) => p.id === quick.id);
    assert.deepEqual([row.unit, row.track_stock, row.stock_qty, row.avg_cost, row.stock_value, row.sale_price], ['pcs', 1, 24, 80, 1920, 120]);
    const none = await owner.post('/products', { business: 'store', name: 'Batteries', kind: 'item', salePrice: 100, openingCost: 60 });
    const nrow = (await owner.get('/products?business=store')).find((p) => p.id === none.id);
    assert.deepEqual([nrow.stock_qty, nrow.avg_cost, nrow.stock_value], [0, 60, 0], 'cost kept with nothing in stock; no value');
    await owner.ok('PATCH', `/products/${quick.id}`, { active: false });
    await owner.ok('PATCH', `/products/${none.id}`, { active: false });
  });

  await step('store: normal cash sale (with idempotent retry)', async () => {
    const key = crypto.randomUUID();
    const body = { business: 'store', items: [{ product: rice, qty: 2 }], payments: [{ method: 'cash', amount: 5000 }] };
    sale1 = (await owner.post('/sales', body, key)).id;
    assert.equal((await owner.post('/sales', body, key)).id, sale1, 'double click returns the first sale');
    const sales = await owner.get(`/sales?business=store`);
    assert.equal(sales.length, 1, 'only one sale was saved');
    const s = await owner.get(`/sales/${sale1}`);
    assert.equal(s.total, 5000); assert.equal(s.cost_total, 4000); assert.equal(s.number, 1);
  });

  await step('store: mobile payment sale split across Zaad and Edahab', async () => {
    sale2 = (await owner.post('/sales', { business: 'store', items: [{ product: rice, qty: 1 }], payments: [{ method: 'zaad', amount: 1500 }, { method: 'edahab', amount: 1000 }] })).id;
    const bad = await owner.call('POST', '/sales', { business: 'store', items: [{ product: rice, qty: 1 }], payments: [{ method: 'zaad', amount: 1000 }] });
    assert.equal(bad.status, 400, 'unpaid balance without a customer is rejected');
  });

  await step('store: credit sale, then debt collection reduces the debt (not sales)', async () => {
    await owner.post('/sales', { business: 'store', customer, items: [{ product: rice, qty: 2 }], payments: [] });
    let c = (await owner.get('/customers?business=store')).find((x) => x.id === customer);
    assert.equal(c.balance, 5000);
    await owner.post('/money', { type: 'customer_payment', business: 'store', customer, method: 'cash', amount: 3000 });
    assert.equal((await owner.call('POST', '/money', { type: 'customer_payment', business: 'store', customer, method: 'cash', amount: 3000 })).status, 400, 'cannot collect more than owed');
    c = (await owner.get('/customers?business=store')).find((x) => x.id === customer);
    assert.equal(c.balance, 2000);
    const d = await owner.get('/dashboard?business=store');
    assert.equal(store(d).revenue, 12500, 'collection is not counted as a sale');
  });

  await step('store: purchase on part credit updates stock and average cost; supplier payment', async () => {
    await owner.post('/purchases', { business: 'store', supplier, items: [{ product: rice, qty: 10, total: 22000 }], paid: 10000, method: 'cash' });
    let p = (await owner.get('/products?business=store')).find((x) => x.id === rice);
    assert.equal(p.stock_qty, 15);
    assert.ok(Math.abs(p.avg_cost - 2133.333) < 0.01, `avg ${p.avg_cost}`);
    await owner.post('/money', { type: 'supplier_payment', business: 'store', supplier, method: 'cash', amount: 5000 });
    const s = (await owner.get('/suppliers?business=store')).find((x) => x.id === supplier);
    assert.equal(s.balance, 7000);
  });

  await step('store: expense, product return, cancelled sale', async () => {
    await owner.post('/expenses', { business: 'store', category: 'Rent', amount: 3000, method: 'cash' });
    const s = await owner.get(`/sales/${sale1}`);
    assert.equal((await owner.call('POST', `/sales/${sale1}/return`, { items: [{ saleItem: s.items[0].id, qty: 1 }], refundMethod: 'cash' })).status, 400, 'reason required');
    const ret = await owner.post(`/sales/${sale1}/return`, { items: [{ saleItem: s.items[0].id, qty: 1 }], refundMethod: 'cash', reason: 'Torn bag' });
    assert.equal(ret.amount, 2500);
    assert.equal((await owner.call('POST', `/sales/${sale1}/return`, { items: [{ saleItem: s.items[0].id, qty: 5 }], refundMethod: 'cash', reason: 'x' })).status, 400);
    await owner.post(`/sales/${sale2}/void`, { reason: 'Entered by mistake' });
    assert.equal((await owner.call('POST', `/sales/${sale2}/void`, { reason: 'again' })).status, 409);
    const p = (await owner.get('/products?business=store')).find((x) => x.id === rice);
    assert.equal(p.stock_qty, 17);
    assert.equal(Math.round(p.stock_qty * p.avg_cost), 36000);
    const big = await owner.call('POST', '/sales', { business: 'store', items: [{ product: rice, qty: 100 }], payments: [{ method: 'cash', amount: 250000 }] });
    assert.equal(big.status, 409, 'cannot sell more than the stock');
  });

  await step('restaurant (simple): menu sale, profit = sales − expenses; stock, purchases, suppliers, closing and money are not part of it', async () => {
    await owner.post('/sales', { business: 'restaurant', items: [{ product: tea, qty: 10 }], payments: [{ method: 'cash', amount: 500 }] });
    const r = (await owner.get('/dashboard?business=restaurant')).figures.today.restaurant;
    assert.deepEqual([r.revenue, r.cogs, r.losses, r.profit], [500, 0, 0, 500]);
    // Refused by the server even for the owner.
    for (const [m, path, body] of [
      ['POST', '/products', { business: 'restaurant', name: 'Sugar', kind: 'ingredient', unit: 'kg', openingQty: 10, openingCost: 100 }],
      ['POST', '/stock/adjust', { product: tea, type: 'waste', qty: 1, reason: 'x' }],
      ['POST', '/purchases', { business: 'restaurant', items: [{ product: tea, qty: 1, total: 10 }], paid: 10, method: 'cash' }],
      ['POST', '/suppliers', { business: 'restaurant', name: 'x' }], ['GET', '/suppliers?business=restaurant'],
      ['POST', '/expenses', { business: 'restaurant', category: 'Gas', amount: 100, supplier: supplier }],
      ['GET', '/closing/preview?business=restaurant'], ['POST', '/closing', { business: 'restaurant', counted: { cash: 500 } }],
    ]) {
      const res = await owner.call(m, path, body);
      assert.ok([400, 403].includes(res.status), `${m} ${path} should be refused for the restaurant, got ${res.status}`);
    }
    // The menu shows what sells: quantity, sales amount and last sale of each item (30 days).
    const teaRow = (await owner.get('/products?business=restaurant&stats=1')).find((x) => x.id === tea);
    assert.ok(teaRow.sold_30d > 0 && teaRow.revenue_30d === Math.round(teaRow.sold_30d * 50) && teaRow.last_sold === today, 'menu item figures');
    // Several expenses at once: all saved together, or none (the bad row is named).
    const countExp = async () => (await owner.get('/expenses?business=restaurant')).length;
    const n0 = await countExp();
    const bad = await owner.call('POST', '/expenses/batch', { business: 'restaurant', items: [
      { category: 'Water', amount: 50, method: 'cash' }, { category: 'Bread', amount: 70, method: 'zaad' }, { category: '', amount: 30, method: 'cash' }] });
    assert.equal(bad.status, 400); assert.match(bad.data.message, /^Row 3:/);
    assert.equal(await countExp(), n0, 'nothing saved when one row is wrong');
    const bkey = crypto.randomUUID();
    const batch = { business: 'restaurant', items: [{ category: 'Water', amount: 50, method: 'cash' }, { category: 'Bread', amount: 70, method: 'zaad', description: 'for sambusa' }] };
    const saved = await owner.post('/expenses/batch', batch, bkey);
    assert.equal(saved.ids.length, 2);
    assert.deepEqual((await owner.post('/expenses/batch', batch, bkey)).ids, saved.ids, 'a repeated request saves nothing twice');
    assert.equal(await countExp(), n0 + 2);
    for (const id of saved.ids) await owner.post(`/expenses/${id}/void`, { reason: 'test batch' });
    await owner.post('/expenses', { business: 'restaurant', category: 'Gas', amount: 100, method: 'cash' });
    const r2 = (await owner.get('/dashboard?business=restaurant')).figures.today.restaurant;
    assert.deepEqual([r2.revenue, r2.expenses, r2.profit], [500, 100, 400], 'expenses count');
    assert.ok(!(await owner.get('/dashboard?business=restaurant')).alerts.some((a) => a.title === 'Day not closed'), 'no daily closing in the restaurant');
  });

  await step('fuel: tank, pump, delivery, shift readings with shortage, tank dip', async () => {
    diesel = (await owner.post('/products', { business: 'fuel', name: 'Diesel', kind: 'fuel', unit: 'L', salePrice: 100 })).id;
    tank = (await owner.post('/fuel/tanks', { product: diesel, name: 'Tank 1', capacity: 10000, openingQty: 1000, openingCost: 80 })).id;
    pump = (await owner.post('/fuel/pumps', { tank, name: 'Pump 1', meter: 5000 })).id;
    await owner.post('/purchases', { business: 'fuel', supplier, items: [{ product: diesel, tank, qty: 2000, total: 170000 }], paid: 0 });
    const shift = { readings: [{ pump, closing: 5300 }], payments: [{ method: 'cash', amount: 25000 }, { method: 'zaad', amount: 4000 }], credits: [{ customer, amount: 500 }] };
    const s = await owner.post('/fuel/shifts', shift);   // money still to be accounted for is allowed: it stays outstanding
    assert.deepEqual([s.liters, s.expected, s.difference], [300, 30000, -500]);
    assert.equal((await owner.call('POST', '/fuel/shifts', { readings: [{ pump, closing: 5200 }] })).status, 400, 'meter cannot go backwards');
    const dip = await owner.post('/fuel/dips', { tank, measuredQty: 2690, reason: 'Evaporation / leak check' });
    assert.deepEqual([dip.variance, dip.value], [-10, -833]);
    const rec = await owner.get('/fuel/reconciliation');
    const t = rec.tanks[0];
    assert.deepEqual([t.opened, t.delivered, t.sold, t.dip_variance, t.closing], [1000, 2000, 300, -10, 2690]);
    const f = (await owner.get('/dashboard?business=fuel')).figures.today.fuel;
    assert.deepEqual([f.revenue, f.cogs, f.losses, f.cashDiff, f.profit], [30000, 25000, 833, 500, 3667]);
  });

  await step('money and transfers are gone: only debt payments remain (and can be cancelled)', async () => {
    // Transfers between businesses and owner money in/out can no longer be made, even by the owner.
    for (const body of [
      { type: 'transfer', business: 'store', method: 'cash', toBusiness: 'fuel', toMethod: 'cash', amount: 1000 },
      { type: 'owner_in', business: 'store', method: 'cash', amount: 1000 },
      { type: 'owner_out', business: 'store', method: 'cash', amount: 1000 },
    ]) assert.equal((await owner.call('POST', '/money', body)).status, 400, body.type);
    // The Money page's data endpoints are gone.
    assert.equal((await owner.call('GET', '/money?business=store')).status, 404);
    assert.equal((await owner.call('GET', '/balances?business=store')).status, 404);
    // There is no "money" permission any more.
    const boot = await owner.get('/bootstrap');
    assert.ok(boot.user.owner);
    // A customer paying a debt still works; a wrong payment is cancelled from the customer's statement data.
    const owed = (await owner.get('/customers?business=store')).find((c) => c.id === customer).balance;
    assert.ok(owed > 0);
    const pay = await owner.post('/money', { type: 'customer_payment', business: 'store', customer, method: 'cash', amount: 100 });
    const st = await owner.get(`/customers/${customer}/statement?business=store`);
    const line = st.lines.find((l) => l.ref_id === pay.id);
    assert.deepEqual([line.ref_type, line.type, line.amount], ['money', 'customer_payment', -100]);
    await owner.post(`/money/${pay.id}/void`, { reason: 'Recorded by mistake' });
    assert.equal((await owner.get('/customers?business=store')).find((c) => c.id === customer).balance, owed, 'the debt came back');
  });

  await step('daily cash closing: difference must be explained, day locks, reopen', async () => {
    const pre = await owner.get(`/closing/preview?business=store&date=${today}`);
    const cash = pre.lines.find((l) => l.method_id === 'cash');
    assert.ok(pre.sales.count >= 1 && pre.expenses.some((e) => e.category === 'Rent') && pre.purchases.count >= 1 && Array.isArray(pre.topItems));
    assert.equal(cash.opening, 0);
    assert.equal(cash.expected, -12500);   // no opening money was ever put in, so more went out than came in
    assert.deepEqual([cash.sales_in, cash.collections, cash.expenses_out, cash.suppliers_out, cash.transfers], [2500, 3000, -3000, -15000, 0]);
    const counted = { cash: -12600, zaad: 0, edahab: 0 };
    assert.equal((await owner.call('POST', '/closing', { business: 'store', date: today, counted })).status, 400, 'explanation required');
    const closing = await owner.post('/closing', { business: 'store', date: today, counted, explanation: 'Missing 1 dollar' });
    assert.equal((await owner.call('POST', '/closing', { business: 'store', date: today, counted, explanation: 'again' })).status, 409);
    const locked = await owner.call('POST', '/sales', { business: 'store', items: [{ product: rice, qty: 1 }], payments: [{ method: 'cash', amount: 2500 }] });
    assert.equal(locked.status, 409, 'closed day is locked');
    const d = await owner.get('/dashboard?business=store');
    assert.equal(store(d).profit, -1600);
    assert.equal(d.cash.find((c) => c.method_id === 'cash').balance, -12600);
    assert.ok(d.alerts.some((a) => /Cash short \$1\.00/.test(a.title)));
    await owner.post(`/closing/${closing.id}/reopen`, { reason: 'Recount' });
    const d2 = await owner.get('/dashboard?business=store');
    assert.equal(store(d2).profit, -1500);
    await owner.post('/closing', { business: 'store', date: today, counted, explanation: 'Missing 1 dollar after recount' });
  });

  await step('owner dashboard: combined figures equal the sum of the businesses', async () => {
    const d = await owner.get('/dashboard');
    const t = d.figures.today;
    for (const k of ['revenue', 'cogs', 'expenses', 'losses', 'cashDiff', 'profit']) {
      assert.equal(t.all[k], t.restaurant[k] + t.fuel[k] + t.store[k], k);
    }
    assert.deepEqual([t.all.revenue, t.all.profit], [38000, 2467]);
    const rec = Object.fromEntries(d.receivable.map((r) => [r.business_id, r.total]));
    const pay = Object.fromEntries(d.payable.map((r) => [r.business_id, r.total]));
    assert.deepEqual(rec, { store: 2000, fuel: 500 });
    assert.deepEqual(pay, { store: 7000, fuel: 170000 });
    const cash = Object.fromEntries(d.cash.map((c) => [`${c.business_id}:${c.method_id}`, c.balance]));
    assert.equal(cash['fuel:cash'], 25000); assert.equal(cash['fuel:zaad'], 4000); assert.equal(cash['restaurant:cash'], 400);   // 500 sales − 100 expense
    const summary = await owner.get('/reports/summary');
    assert.equal(summary.profit.all.profit, 2467);
    assert.equal(summary.topProducts.find((p) => p.product_id === rice).qty, 3);
    // The store report agrees with the dashboard and the summary.
    const rep = await owner.get('/reports/business?business=store');
    assert.equal(rep.profit.revenue, summary.profit.store.revenue);
    assert.equal(rep.profit.profit, summary.profit.store.profit);
    assert.equal(rep.products.find((p) => p.product_id === rice).qty, 3);
    assert.equal(rep.debtors.total, 2000);
    assert.equal(rep.suppliers.total, 7000);
    assert.ok(rep.expenses.some((e) => e.category === 'Rent'));
    assert.ok(rep.previous.to < rep.from && rep.sales.count >= 1);
    const rc = client();
    await owner.post('/users', { fullName: 'Store Till', username: 'storetill', password: 'till-word-42', access: { store: 'cashier' } });
    await rc.post('/auth/login', { username: 'storetill', password: 'till-word-42' });
    assert.equal((await rc.call('GET', '/reports/business?business=store')).status, 403, 'a cashier cannot open the reports');
  });

  await step('permissions: cashier limited to own business and actions', async () => {
    await owner.post('/users', { fullName: 'Cashier', username: 'cashier1', password: 'till-pass-7', access: { restaurant: 'cashier' } });
    const c = client();
    await c.post('/auth/login', { username: 'cashier1', password: 'till-pass-7' });
    assert.equal((await c.call('GET', '/dashboard')).status, 403);
    assert.equal((await c.call('POST', '/sales', { business: 'store', items: [{ product: rice, qty: 1 }], payments: [{ method: 'cash', amount: 2500 }] })).status, 403);
    assert.equal((await c.call('POST', '/expenses', { business: 'store', category: 'x', amount: 100, method: 'cash' })).status, 403);
    await c.post('/sales', { business: 'restaurant', items: [{ product: tea, qty: 1 }], payments: [{ method: 'cash', amount: 50 }] });
    const sale = (await owner.get('/sales?business=restaurant'))[0];
    assert.equal((await c.call('POST', `/sales/${sale.id}/void`, { reason: 'x' })).status, 403, 'cashier cannot cancel sales');
  });

  await step('business separation: each business only reaches its own customers, suppliers, data and pages', async () => {
    const restCust = (await owner.post('/customers', { business: 'restaurant', name: 'Restaurant regular' })).id;
    const fuelSup = (await owner.post('/suppliers', { business: 'fuel', name: 'Fuel depot' })).id;
    await owner.post('/sales', { business: 'restaurant', customer: restCust, items: [{ product: tea, qty: 2 }], payments: [] });
    await owner.post('/users', { fullName: 'Store cashier', username: 'storecash', password: 'store-pass-1', access: { store: 'cashier' } });
    const sc = client();
    await sc.post('/auth/login', { username: 'storecash', password: 'store-pass-1' });
    // Lists only show this business's records.
    assert.ok(!(await sc.get('/customers?business=store')).some((c) => c.id === restCust), 'restaurant customer hidden from store');
    assert.ok((await sc.get('/customers?business=store')).some((c) => c.id === customer), 'store customer visible');
    assert.equal((await sc.call('GET', '/suppliers?business=fuel')).status, 403);
    assert.ok(!(await owner.get('/suppliers?business=store')).some((x) => x.id === fuelSup), 'fuel supplier not in store list');
    // Direct API attempts across the boundary are refused by the server.
    const denied = [
      ['PATCH', `/customers/${restCust}`, { name: 'renamed by store' }],
      ['GET', `/customers/${restCust}/statement?business=store`],
      ['POST', '/sales', { business: 'store', customer: restCust, items: [{ product: rice, qty: 1 }], payments: [] }],
      ['GET', '/products?business=restaurant'], ['GET', '/sales?business=fuel'], ['GET', '/fuel/setup'], ['GET', '/fuel/shifts'],
      ['POST', '/sales', { business: 'restaurant', items: [{ product: tea, qty: 1 }], payments: [{ method: 'cash', amount: 50 }] }],
      ['POST', '/sales', { business: 'store', items: [{ product: tea, qty: 1 }], payments: [{ method: 'cash', amount: 50 }] }],
      ['POST', '/customers', { business: 'restaurant', name: 'x' }],
      ['GET', '/dashboard?business=store'], ['GET', '/reports/summary?business=store'], ['GET', '/closing?business=restaurant'],
      ['POST', '/purchases', { business: 'store', items: [{ product: rice, qty: 1, total: 100 }], paid: 100, method: 'cash' }],
    ];
    for (const [m, path, body] of denied) {
      const r = await sc.call(m, path, body);
      assert.ok([400, 403, 404].includes(r.status), `${m} ${path} should be refused, got ${r.status}`);
    }
    assert.equal((await owner.get(`/customers/${restCust}/statement?business=restaurant`)).balance, 100, 'restaurant debt intact');
    // Owner products/purchases cannot cross either.
    assert.equal((await owner.call('POST', '/purchases', { business: 'fuel', supplier: customer, items: [{ product: rice, qty: 1, total: 1 }], paid: 0 })).status, 400);
    assert.equal((await owner.call('POST', '/products', { business: 'fuel', name: 'Cooking oil', kind: 'item' })).status, 400);
    // One person, different roles: manager in the store, cashier in the restaurant.
    await owner.post('/users', { fullName: 'Two roles', username: 'tworoles', password: 'two-roles-1', access: { store: 'manager', restaurant: 'cashier' } });
    const tr = client();
    await tr.post('/auth/login', { username: 'tworoles', password: 'two-roles-1' });
    const me = await tr.get('/bootstrap');
    assert.deepEqual(me.user.roles, { restaurant: 'staff', store: 'manager' });   // cashier is saved as Sales (staff)
    assert.equal((await tr.call('GET', '/dashboard?business=store')).status, 200, 'manager sees the store dashboard');
    assert.equal((await tr.call('GET', '/dashboard?business=restaurant')).status, 403, 'cashier does not see the restaurant dashboard');
    assert.deepEqual((await tr.get('/dashboard?business=all')).scope, ['store'], 'combined view only covers businesses with report access');
    await tr.post('/sales', { business: 'restaurant', items: [{ product: tea, qty: 1 }], payments: [{ method: 'cash', amount: 50 }] });
    assert.equal((await tr.call('POST', '/products', { business: 'restaurant', name: 'Juice', kind: 'menu', salePrice: 100 })).status, 403, 'restaurant cashier cannot change the menu');
    assert.equal((await tr.call('GET', '/fuel/setup')).status, 403);
    // As Branch Admin of the store they see the store's team only.
    assert.ok((await tr.get('/users')).every((u) => !u.owner && Object.keys(u.access).every((b) => b === 'store')));
  });

  await step('restaurant: one-page till — pay now, or send and pay later (items can change); tables optional; cancel; pictures', async () => {
    const t1 = (await owner.post('/restaurant/tables', { name: 'Table 1' })).id;
    // Take an order, then add to it, then pay later.
    const order = (await owner.post('/restaurant/orders', { table: t1, items: [{ product: tea, qty: 3 }] })).id;
    assert.equal((await owner.call('POST', '/restaurant/orders', { table: t1, items: [{ product: tea, qty: 1 }] })).status, 409, 'one open order per table');
    assert.equal((await owner.call('POST', '/restaurant/orders', { table: t1, items: [{ product: rice, qty: 1 }] })).status, 400, 'store items are not on the menu');
    const day0 = (await owner.get('/dashboard?business=restaurant')).figures.today.restaurant.revenue;
    await owner.ok('PATCH', `/restaurant/orders/${order}`, { items: [{ product: tea, qty: 5 }] });
    assert.equal((await owner.get('/dashboard?business=restaurant')).figures.today.restaurant.revenue, day0, 'a pending order is not a sale yet');
    assert.equal((await owner.get('/restaurant/tables')).find((t) => t.id === t1).order_id, order);
    const key = crypto.randomUUID();
    const paid = await owner.post(`/restaurant/orders/${order}/pay`, { payments: [{ method: 'cash', amount: 250 }] }, key);
    assert.equal((await owner.post(`/restaurant/orders/${order}/pay`, { payments: [{ method: 'cash', amount: 250 }] }, key)).id, paid.id, 'double click returns the same sale');
    assert.equal((await owner.call('POST', `/restaurant/orders/${order}/pay`, { payments: [{ method: 'cash', amount: 250 }] })).status, 409, 'cannot pay twice');
    const sale = await owner.get(`/sales/${paid.id}`);
    assert.deepEqual([sale.total, sale.cost_total], [250, 0]);
    assert.ok(!(await owner.get('/restaurant/tables')).find((t) => t.id === t1).order_id, 'table is free again');
    assert.equal((await owner.get('/dashboard?business=restaurant')).figures.today.restaurant.revenue, day0 + 250);
    // Cancel an unpaid order: nothing changes.
    const o2 = (await owner.post('/restaurant/orders', { label: 'Takeaway – Ali', items: [{ product: tea, qty: 1 }] })).id;
    assert.equal((await owner.call('POST', `/restaurant/orders/${o2}/cancel`, {})).status, 400, 'reason required');
    await owner.post(`/restaurant/orders/${o2}/cancel`, { reason: 'Customer left' });
    assert.equal((await owner.get('/restaurant/orders')).length, 0);
    await owner.post(`/sales/${paid.id}/void`, { reason: 'Wrong table' });
    assert.equal((await owner.get('/dashboard?business=restaurant')).figures.today.restaurant.revenue, day0, 'cancelled sale reversed');
    // Simple POS flow: an order needs no table; it gets a number, stays pending, then is paid.
    const quick = await owner.post('/restaurant/orders', { items: [{ product: tea, qty: 4 }] });
    assert.ok(quick.number >= 1, 'order has a number');
    const next = await owner.post('/restaurant/orders', { items: [{ product: tea, qty: 1 }] });
    assert.equal(next.number, quick.number + 1, 'numbers count up');
    const open = await owner.get('/restaurant/orders');
    assert.equal(open.find((o) => o.id === quick.id).total, 200);
    assert.equal((await owner.call('POST', `/restaurant/orders/${quick.id}/status`, { status: 'ready' })).status, 404, 'no kitchen statuses any more');
    const qs = await owner.post(`/restaurant/orders/${quick.id}/pay`, { payments: [{ method: 'zaad', amount: 200 }] });
    assert.equal((await owner.get(`/sales/${qs.id}`)).payments[0].method_id, 'zaad');
    await owner.post(`/restaurant/orders/${next.id}/cancel`, { reason: 'test' });
    // One-page till: Pay now = the order and its sale in one save (a table is not held); retry-safe.
    const before = (await owner.get('/dashboard?business=restaurant')).figures.today.restaurant.revenue;
    const nowKey = crypto.randomUUID();
    const now = await owner.post('/restaurant/orders', { table: t1, items: [{ product: tea, qty: 2 }], pay: { discount: 10, payments: [{ method: 'cash', amount: 90 }] } }, nowKey);
    assert.ok(now.sale && now.number >= 1, 'pay now returns the order number and the sale');
    assert.equal((await owner.post('/restaurant/orders', { table: t1, items: [{ product: tea, qty: 2 }], pay: { discount: 10, payments: [{ method: 'cash', amount: 90 }] } }, nowKey)).sale, now.sale, 'double click: one sale');
    const nowSale = await owner.get(`/sales/${now.sale}`);
    assert.deepEqual([nowSale.subtotal, nowSale.discount, nowSale.total, nowSale.paid_amount], [100, 10, 90, 90]);
    assert.ok(nowSale.note.includes('Table 1'), 'table shown on the sale');
    assert.equal((await owner.get('/restaurant/orders')).length, 0, 'a paid-now order is not left open');
    assert.ok(!(await owner.get('/restaurant/tables')).find((t) => t.id === t1).order_id, 'paying now does not hold the table');
    assert.equal((await owner.get('/dashboard?business=restaurant')).figures.today.restaurant.revenue, before + 90);
    // Unpaid without a customer is refused and saves nothing (no order either).
    assert.equal((await owner.call('POST', '/restaurant/orders', { items: [{ product: tea, qty: 1 }], pay: { payments: [] } })).status, 400);
    assert.equal((await owner.get('/restaurant/orders')).length, 0, 'nothing saved when the payment is refused');
    const restRegular = (await owner.get('/customers?business=restaurant'))[0].id;
    const onCredit = await owner.post('/restaurant/orders', { items: [{ product: tea, qty: 3 }], pay: { customer: restRegular, payments: [] } });
    assert.equal((await owner.get(`/sales/${onCredit.sale}`)).credit_amount, 150, 'pay now on credit goes to the customer');
    // An open order whose items change at the till is paid with the new items in the same step.
    const later = await owner.post('/restaurant/orders', { items: [{ product: tea, qty: 1 }] });
    const laterSale = await owner.post(`/restaurant/orders/${later.id}/pay`, { items: [{ product: tea, qty: 3 }], payments: [{ method: 'cash', amount: 150 }] });
    assert.equal((await owner.get(`/sales/${laterSale.id}`)).total, 150, 'changed items are paid');
    assert.equal((await owner.get('/restaurant/orders')).length, 0);
    assert.equal((await owner.call('POST', `/restaurant/orders/${later.id}/pay`, { items: [{ product: tea, qty: 1 }], payments: [] })).status, 409, 'paid order cannot change');
    // Pictures: small image saved and served to the restaurant only.
    const png = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==';
    await owner.post(`/products/${tea}/image`, { data: png });
    assert.equal((await owner.call('POST', `/products/${tea}/image`, { data: 'data:text/html;base64,PGgxPg==' })).status, 400, 'only pictures');
    const teaRow = (await owner.get('/products?business=restaurant')).find((p) => p.id === tea);
    assert.ok(teaRow.image_v, 'product list says it has a picture');
    const img = await fetch(`${BASE}/products/${tea}/image?v=1`, { headers: { Cookie: owner.cookie() } });
    assert.equal(img.status, 200); assert.equal(img.headers.get('content-type'), 'image/png');
    // Restaurant dashboard/reports for its manager: sales, expenses, profit, payments by method, number of sales, best sellers.
    await owner.post('/users', { fullName: 'Rest manager', username: 'restman', password: 'rest-man-1', access: { restaurant: 'manager' } });
    const rm = client();
    await rm.post('/auth/login', { username: 'restman', password: 'rest-man-1' });
    const rs = await rm.get('/reports/summary?business=restaurant');
    const rp = rs.profit.restaurant;
    assert.equal(rp.profit, rp.revenue - rp.expenses, 'restaurant profit = sales − expenses');
    assert.equal(rs.methods.reduce((t, m) => t + m.total, 0) + rs.credit.reduce((t, c) => t + c.given, 0), rp.revenue, 'payments by method + credit = sales');
    assert.equal(rs.counts.reduce((t, c) => t + c.sales, 0), (await rm.get('/sales?business=restaurant')).filter((x) => x.status === 'completed').length);
    assert.ok(rs.topProducts.some((x) => x.product_id === tea));
    assert.equal((await rm.call('GET', '/dashboard?business=restaurant')).status, 200);
    assert.equal((await rm.call('GET', '/dashboard?business=store')).status, 403, 'only their own business');
    assert.ok((await owner.get('/dashboard?business=all')).scope.includes('restaurant'), 'owner admin still includes the restaurant');
    // Other businesses cannot reach restaurant tables, orders or pictures.
    const sc = client();
    await sc.post('/auth/login', { username: 'storecash', password: 'store-pass-1' });
    for (const [m, path, body] of [['GET', '/restaurant/tables'], ['GET', '/restaurant/orders'], ['POST', '/restaurant/orders', { label: 'x', items: [{ product: tea, qty: 1 }] }],
      ['POST', '/restaurant/tables', { name: 'x' }], ['GET', `/products/${tea}/image`],
      ['POST', `/products/${tea}/image`, { data: null }]]) {
      assert.equal((await sc.call(m, path, body)).status, 403, `${m} ${path}`);
    }
  });

  await step('restaurant shift closing (xisaab xidh): count, explain, hand over, reopen, earlier-day block, month lock', async () => {
    await owner.post('/users', { fullName: 'Shift Cashier', username: 'shiftc', password: 'shift-pass-1', access: { restaurant: 'cashier' } });
    await owner.post('/users', { fullName: 'Rest Manager', username: 'rmgr', password: 'mgr-key-55', access: { restaurant: 'manager' } });
    const c = client(), m = client();
    await c.post('/auth/login', { username: 'shiftc', password: 'shift-pass-1' });
    await m.post('/auth/login', { username: 'rmgr', password: 'mgr-key-55' });
    const mgrId = (await m.get('/bootstrap')).user.id;
    const cashierId = (await c.get('/bootstrap')).user.id;
    assert.equal((await c.get('/shifts/mine?business=restaurant')).activity, 0);
    assert.equal((await c.call('POST', '/shifts/close', { business: 'restaurant', counted: {}, handedTo: mgrId })).status, 400, 'nothing to close');
    assert.equal((await c.call('GET', '/shifts?business=restaurant')).status, 403, 'cashier does not see everyone');
    assert.equal((await c.call('GET', '/shifts/mine?business=store')).status, 400, 'restaurant only');

    // Work: two sales (cash, Zaad) and a small expense paid from the drawer.
    await c.post('/sales', { business: 'restaurant', items: [{ product: tea, qty: 4 }], payments: [{ method: 'cash', amount: 200 }] });
    await c.post('/sales', { business: 'restaurant', items: [{ product: tea, qty: 2 }], payments: [{ method: 'zaad', amount: 100 }] });
    await c.post('/expenses', { business: 'restaurant', category: 'Water', amount: 30, method: 'cash' });
    const mine = await c.get('/shifts/mine?business=restaurant');
    const line = (id) => mine.lines.find((l) => l.method_id === id);
    assert.deepEqual([line('cash').sales_in, line('cash').expenses_out, line('cash').expected, line('zaad').expected], [200, -30, 170, 100]);
    assert.deepEqual([mine.sales.count, mine.sales.total, mine.expenses, mine.mustClose], [2, 300, 30, false]);
    assert.ok(mine.receivers.some((r) => r.id === mgrId) && mine.receivers.some((r) => r.role === 'owner'));
    assert.ok(!mine.receivers.some((r) => r.id === cashierId), 'a cashier cannot receive the money');

    const counted = { cash: 180, zaad: 100, edahab: 0 };   // 20 change money at start → expected cash 190, 10 missing
    const base = { business: 'restaurant', counted, startFloat: 20, handedTo: mgrId };
    assert.equal((await c.call('POST', '/shifts/close', base)).status, 400, 'difference needs an explanation');
    assert.equal((await c.call('POST', '/shifts/close', { ...base, explanation: 'x', handedTo: cashierId })).status, 400, 'must hand to owner/manager');
    assert.equal((await c.call('POST', '/shifts/close', { ...base, explanation: 'x', counted: { cash: 180 } })).status, 400, 'every method counted');
    const d0 = (await owner.get('/dashboard?business=restaurant')).figures.today.restaurant;
    const key = crypto.randomUUID();
    const closed = await c.post('/shifts/close', { ...base, explanation: 'Gave wrong change' }, key);
    assert.equal((await c.post('/shifts/close', { ...base, explanation: 'Gave wrong change' }, key)).id, closed.id, 'double tap closes once');
    const slip = await c.get(`/shifts/${closed.id}`);
    assert.deepEqual([slip.total_expected, slip.total_counted, slip.total_difference, slip.handed_to_name, slip.start_float], [290, 280, -10, 'Rest Manager', 20]);
    assert.equal(slip.lines.find((l) => l.method_id === 'cash').difference, -10);
    const d1 = (await owner.get('/dashboard?business=restaurant')).figures.today.restaurant;
    assert.deepEqual([d1.cashDiff - d0.cashDiff, d0.profit - d1.profit], [10, 10], 'shortage counts as a loss');
    assert.equal((await c.get('/shifts/mine?business=restaurant')).activity, 0, 'new shift starts empty');
    assert.equal((await c.call('POST', '/shifts/close', { ...base, explanation: 'again' })).status, 400, 'cannot close twice');
    const alerts = (await owner.get('/dashboard?business=restaurant')).alerts;
    assert.ok(alerts.some((a) => /Shift Cashier's shift short \$0\.10/.test(a.title)));

    // Manager sees every shift and the per-cashier totals; reopens; the cashier closes again correctly.
    const list = await m.get(`/shifts?business=restaurant&from=${today}&to=${today}`);
    assert.ok(list.find((x) => x.id === closed.id).is_latest);
    const sum1 = await m.get(`/shifts/summary?business=restaurant&from=${today}&to=${today}`);
    assert.equal(sum1.cashiers.find((x) => x.user_id === cashierId).short, -10);
    assert.equal((await c.call('POST', `/shifts/${closed.id}/reopen`, { reason: 'x' })).status, 403, 'cashier cannot reopen');
    assert.equal((await m.call('POST', `/shifts/${closed.id}/reopen`, {})).status, 400, 'reason required');
    await m.post(`/shifts/${closed.id}/reopen`, { reason: 'Found the 10 cents' });
    assert.equal((await owner.get('/dashboard?business=restaurant')).figures.today.restaurant.cashDiff, d0.cashDiff, 'difference reversed');
    const again = await c.get('/shifts/mine?business=restaurant');
    assert.equal(again.lines.find((l) => l.method_id === 'cash').expected, 170, 'reopened shift is open again');
    assert.ok((await m.get('/shifts/open?business=restaurant')).some((o) => o.user_id === cashierId));
    await c.post('/shifts/close', { business: 'restaurant', counted: { cash: 170, zaad: 100, edahab: 0 }, handedTo: mgrId });

    // Recording yesterday's forgotten sale today is fine: the shift is judged by when the work was done.
    const yesterday = new Date(Date.parse(today + 'T00:00:00Z') - 864e5).toISOString().slice(0, 10);
    await c.post('/sales', { business: 'restaurant', date: yesterday, items: [{ product: tea, qty: 1 }], payments: [{ method: 'cash', amount: 50 }] });
    await c.post('/sales', { business: 'restaurant', items: [{ product: tea, qty: 1 }], payments: [{ method: 'cash', amount: 50 }] });
    await c.post('/shifts/close', { business: 'restaurant', counted: { cash: 100, zaad: 0, edahab: 0 }, handedTo: mgrId });
    // A shift left open since yesterday blocks new payments until it is closed.
    await owner.post('/users', { fullName: 'Night Cashier', username: 'nightc', password: 'night-pass-1', access: { restaurant: 'cashier' } });
    const n = client();
    await n.post('/auth/login', { username: 'nightc', password: 'night-pass-1' });
    const ns = await n.post('/sales', { business: 'restaurant', items: [{ product: tea, qty: 1 }], payments: [{ method: 'cash', amount: 50 }] });
    const lastNight = `${yesterday}T18:00:00.000Z`;
    sql(`DROP TRIGGER journal_entries_no_update; UPDATE journal_entries SET created_at = '${lastNight}' WHERE ref_id = '${ns.id}';
         CREATE TRIGGER journal_entries_no_update BEFORE UPDATE ON journal_entries BEGIN SELECT RAISE(ABORT, 'journal is append-only'); END;
         UPDATE app_settings SET value = '${yesterday}T00:00:00.000Z' WHERE key = 'shifts_since';`);
    const blocked = await n.call('POST', '/sales', { business: 'restaurant', items: [{ product: tea, qty: 1 }], payments: [{ method: 'cash', amount: 50 }] });
    assert.equal(blocked.status, 409); assert.match(blocked.data.message, new RegExp(`Close your shift from ${yesterday}`));
    assert.equal((await n.call('POST', '/expenses', { business: 'restaurant', category: 'x', amount: 10, method: 'cash' })).status, 409);
    const order = (await n.post('/restaurant/orders', { items: [{ product: tea, qty: 1 }] })).id;   // taking orders is still fine
    assert.equal((await n.call('POST', `/restaurant/orders/${order}/pay`, { payments: [{ method: 'cash', amount: 50 }] })).status, 409);
    const nm = await n.get('/shifts/mine?business=restaurant');
    assert.deepEqual([nm.mustClose, nm.firstDate, nm.unpaid.count >= 1], [true, yesterday, true]);
    assert.ok((await owner.get('/dashboard?business=restaurant')).alerts.some((a) => a.title === 'Shift not closed: Night Cashier'));
    const nc = await n.post('/shifts/close', { business: 'restaurant', counted: { cash: 50, zaad: 0, edahab: 0 }, handedTo: mgrId });
    assert.ok((await n.get(`/shifts/${nc.id}`)).unpaid_orders >= 1, 'unpaid orders are handed over on the slip');
    await n.post(`/restaurant/orders/${order}/pay`, { payments: [{ method: 'cash', amount: 50 }] });

    // Month / year closing (owner only, finished periods only).
    const month = today.slice(0, 7);
    const [y, mo] = month.split('-').map(Number);
    const lastMonth = mo === 1 ? `${y - 1}-12` : `${y}-${String(mo - 1).padStart(2, '0')}`;
    assert.equal((await owner.call('POST', '/period-locks', { business: 'restaurant', period: month })).status, 400, 'month not finished');
    assert.equal((await m.call('POST', '/period-locks', { business: 'restaurant', period: lastMonth })).status, 403, 'only the owner');
    const lock = await owner.post('/period-locks', { business: 'restaurant', period: lastMonth });
    assert.equal((await owner.call('POST', '/period-locks', { business: 'restaurant', period: lastMonth })).status, 409, 'already closed');
    const old = await owner.call('POST', '/expenses', { business: 'restaurant', category: 'Late bill', amount: 10, method: 'cash', date: `${lastMonth}-15` });
    assert.equal(old.status, 409); assert.match(old.data.message, /is closed/);
    assert.equal((await owner.call('POST', `/period-locks/${lock.id}/unlock`, {})).status, 400, 'reason required');
    await owner.post(`/period-locks/${lock.id}/unlock`, { reason: 'Late bill arrived' });
    assert.equal((await owner.get('/period-locks?business=restaurant'))[0].status, 'unlocked');
    await owner.post('/period-locks', { business: 'restaurant', period: String(y - 1) });
  });

  await step('security: owner may work a shift, passwords, sessions, sign-in limits, users & roles', async () => {
    // The Super Admin can have a shift like anyone who sells (closing it is not forced on them).
    const mine = await owner.get('/shifts/mine?business=restaurant');
    assert.ok(Array.isArray(mine.lines) && mine.owner === undefined, 'the owner gets a shift');
    assert.equal((await owner.call('POST', '/shifts/close', { business: 'restaurant', counted: {} })).status, 400, 'a closing needs the counted money');
    // Passwords.
    for (const [password, why] of [['short1', 'too short'], ['onlyletters', 'no numbers'], ['password123', 'common'], ['weakuser12', 'contains username']]) {
      const r = await owner.call('POST', '/users', { fullName: 'Weak', username: 'weakuser', password, access: { restaurant: 'staff' } });
      assert.equal(r.status, 400, why);
    }
    assert.equal((await owner.call('POST', '/users', { fullName: 'Bad', username: 'has space', password: 'good-pass-12', access: { restaurant: 'staff' } })).status, 400);
    assert.equal((await owner.call('POST', '/users', { fullName: 'Dup', username: 'SHIFTC', password: 'good-pass-12', access: { restaurant: 'staff' } })).status, 409, 'usernames are unique, any case');
    const sec = (await owner.post('/users', { fullName: 'Sec Test', username: 'sectest', password: 'good-pass-12', access: { restaurant: 'cashier' } })).id;
    // Requests from another site are refused even with the header.
    const cross = await fetch(`${BASE}/sales`, { method: 'POST', headers: { 'Content-Type': 'application/json', 'X-Requested-With': 'meecaad', Origin: 'https://evil.example', Cookie: owner.cookie() }, body: '{}' });
    assert.equal(cross.status, 403);
    const del = await fetch(`${BASE}/users/${sec}`, { method: 'DELETE', headers: { 'X-Requested-With': 'meecaad', Cookie: owner.cookie() } });
    assert.equal(del.status, 405);
    const badJson = await fetch(`${BASE}/expenses`, { method: 'POST', headers: { 'Content-Type': 'application/json', 'X-Requested-With': 'meecaad', Cookie: owner.cookie() }, body: '{oops' });
    assert.equal(badJson.status, 400);
    // Two devices; changing the password keeps this one and signs out the other.
    const a = client(), b2 = client();
    await a.post('/auth/login', { username: 'sectest', password: 'good-pass-12' });
    await b2.post('/auth/login', { username: 'sectest', password: 'good-pass-12' });
    assert.equal((await owner.get('/users')).find((u) => u.id === sec).sessions, 2);
    assert.equal((await a.call('POST', '/auth/password', { currentPassword: 'good-pass-12', newPassword: 'good-pass-12' })).status, 400, 'must be new');
    await a.post('/auth/password', { currentPassword: 'good-pass-12', newPassword: 'better-pass-34' });
    assert.equal((await a.call('GET', '/bootstrap')).status, 200);
    assert.equal((await b2.call('GET', '/bootstrap')).status, 401, 'other device signed out');
    // Owner signs a person out everywhere.
    await owner.post(`/users/${sec}/signout`, {});
    assert.equal((await a.call('GET', '/bootstrap')).status, 401);
    // Sessions end after 12 hours without use.
    await a.post('/auth/login', { username: 'sectest', password: 'better-pass-34' });
    sql(`UPDATE sessions SET last_seen_at = '${new Date(Date.now() - 13 * 3600_000).toISOString()}' WHERE user_id = '${sec}'`);
    assert.equal((await a.call('GET', '/bootstrap')).status, 401, 'idle session ended');
    // 5 wrong passwords lock the account; the owner can unlock it.
    for (let i = 0; i < 5; i++) assert.equal((await a.call('POST', '/auth/login', { username: 'sectest', password: 'nope-' + i })).status, 401);
    assert.equal((await a.call('POST', '/auth/login', { username: 'sectest', password: 'better-pass-34' })).status, 429);
    assert.ok((await owner.get('/users')).find((u) => u.id === sec).locked_until);
    assert.equal((await a.call('PATCH', `/users/${sec}`, { unlock: true })).status, 401);
    await owner.ok('PATCH', `/users/${sec}`, { unlock: true });
    await a.post('/auth/login', { username: 'sectest', password: 'better-pass-34' });
    assert.equal((await a.call('GET', '/users')).status, 403, 'only the owner manages users');
    assert.equal((await a.call('GET', '/signins')).status, 403);
    const log = await owner.get('/signins');
    assert.ok(log.some((x) => x.username === 'sectest' && !x.ok) && log.some((x) => x.username === 'sectest' && x.ok));
    assert.ok((await owner.get('/users')).find((u) => u.id === sec).last_login_at);
    // There is always an active owner.
    const me = (await owner.get('/bootstrap')).user.id;
    assert.equal((await owner.call('PATCH', `/users/${me}`, { active: false })).status, 400);
    // One address guessing many passwords (even for different usernames) is slowed down.
    const g = client();
    // Wrong passwords are limited per address and username: many people behind one mobile-data address
    // (carrier NAT) are not all blocked because one of them keeps guessing.
    let limited = 0;
    for (let i = 0; i < 12 && !limited; i++) if ((await g.call('POST', '/auth/login', { username: 'guessme', password: 'x1234567' })).status === 429) limited = i;
    assert.ok(limited >= 10, `one username guessed from one address is limited after 10 (${limited})`);
    const other = client();
    assert.equal((await other.call('POST', '/auth/login', { username: 'guessother', password: 'x1234567' })).status, 401, 'another person on the same address can still try');
    let spray = false;
    for (let i = 0; i < 160 && !spray; i++) spray = (await g.call('POST', '/auth/login', { username: `guess${i}`, password: 'x1234567' })).status === 429;
    assert.ok(spray, 'many usernames from one address are still limited');
    sql(`DELETE FROM login_attempts`);   // let the rest of the run sign in again
  });

  await step('fuel station: rate, each salesman opens their own shift, money collected, live view, close, shift times, no money/closing pages', async () => {
    // Exchange rate: the manager/owner sets it, the day uses the latest rate on or before it.
    assert.equal((await owner.get('/rates')).current, null);
    for (const bad of ['', 'abc', '0', '-5']) assert.equal((await owner.call('POST', '/rates', { rate: bad })).status, 400, `rate "${bad}"`);
    const yesterday = new Date(Date.parse(today + 'T00:00:00Z') - 864e5).toISOString().slice(0, 10);
    await owner.post('/rates', { rate: '11,800', date: yesterday });
    await owner.post('/rates', { rate: 11900 });
    const r = await owner.get('/rates');
    assert.deepEqual([r.current.rate, r.setToday, r.history.length], [11900, true, 2]);
    await owner.post('/rates', { rate: 12000 });   // corrected the same day: the latest one counts
    assert.equal((await owner.get('/rates')).current.rate, 12000);
    await owner.post('/rates', { rate: 11900 });
    const fc = client(), fm = client();
    await owner.post('/users', { fullName: 'Fuel Cashier', username: 'fuelc', password: 'pump-key-321', access: { fuel: 'cashier' } });
    await owner.post('/users', { fullName: 'Fuel Manager', username: 'fuelm', password: 'boss-key-654', access: { fuel: 'manager' } });
    await fc.post('/auth/login', { username: 'fuelc', password: 'pump-key-321' });
    await fm.post('/auth/login', { username: 'fuelm', password: 'boss-key-654' });
    assert.equal((await fc.get('/rates')).current.rate, 11900, 'the cashier can read the rate');
    assert.equal((await fc.call('POST', '/rates', { rate: 1 })).status, 403, 'but only the manager changes it');
    assert.equal((await fm.call('POST', '/rates', { rate: 11900 })).status, 200);
    // No daily closing and no money page at the fuel station.
    assert.equal((await fm.call('GET', '/closing/preview?business=fuel')).status, 403);
    assert.equal((await fc.call('GET', '/closing/preview?business=fuel')).status, 403);
    assert.equal((await fm.call('GET', '/money?business=fuel')).status, 404, 'there is no money page');
    assert.ok(!(await owner.get('/dashboard?business=fuel')).alerts.some((a) => a.title === 'Day not closed'));

    // Every salesman opens their own shift. The owner does not work shifts.
    const fc2 = client();
    await owner.post('/users', { fullName: 'Second Salesman', username: 'fuelc2', password: 'night-key-777', access: { fuel: 'cashier' } });
    await fc2.post('/auth/login', { username: 'fuelc2', password: 'night-key-777' });
    const info = await fc.get('/fuel/current');
    assert.equal(info.mine, null);
    assert.ok(info.suggested && info.times.length === 3, 'the shift whose time it is now (Hargeisa) is suggested');
    assert.equal((await fc.call('POST', '/fuel/sales', { method: 'cash', amount: 100 })).status, 409, 'no sales before the shift is open');
    assert.equal((await fc.call('POST', '/fuel/open', { shiftName: 'Lunch' })).status, 400, 'only the set shifts');
    const sh = await fc.post('/fuel/open', {});
    assert.equal((await fc.call('POST', '/fuel/open', {})).status, 409, 'one open shift per salesman');
    const sh2 = await fc2.post('/fuel/open', { shiftName: info.times.find((t) => t.name !== info.suggested).name });   // two salesmen at the same time, in different shifts
    assert.equal((await fc.get('/fuel/current')).mine.shift_name, sh.name);

    // Money collected (before items exist: a plain amount): cash, Zaad, Edahab, and a customer debt.
    const revBefore = (await owner.get('/dashboard?business=fuel')).figures.today.fuel.revenue;
    await fc.post('/fuel/sales', { method: 'cash', amount: 80000 });
    const z = await fc.post('/fuel/sales', { method: 'zaad', amount: 20000 });
    await fc.post('/fuel/sales', { method: 'edahab', amount: 10000 });
    const sl = await fc.post('/fuel/sales', { method: 'cash', amount: 10000 });   // before items exist, a sale can be a plain amount
    assert.equal(sl.amount, 10000);
    assert.equal((await fc.call('POST', '/fuel/sales', { method: 'cash', amount: 0 })).status, 400);
    assert.equal((await fc.call('POST', '/fuel/sales', { customer: 'not-a-customer', amount: 100 })).status, 400, 'the customer must exist');
    await fc.post('/fuel/sales', { customer, amount: 10000 });
    await fc2.post('/fuel/sales', { method: 'cash', amount: 5000 });
    // The salesman sees how many sales, never the money; the Branch Admin sees the figures.
    let mine = (await fc.get('/fuel/current')).mine;
    assert.deepEqual([mine.count, mine.sold, mine.debts, mine.by_method, mine.money_hidden], [5, null, null, null, true], 'Sales get no money figures');
    assert.ok((await fc.get('/fuel/current')).sales.every((x) => x.amount === null && x.slsh_amount === null), 'nor the amounts of their sales');
    const shiftOf = async (name) => (await fm.get('/fuel/current')).live.find((x) => x.user_name === name);
    mine = await shiftOf('Fuel Cashier');
    assert.deepEqual([mine.sold, mine.count, mine.debts, mine.by_method.cash, mine.by_method.zaad, mine.by_method.edahab], [130000, 5, 10000, 90000, 20000, 10000]);
    assert.equal((await fc.get('/fuel/current')).live.length, 0, 'a salesman does not see the others');
    const live = (await fm.get('/fuel/current')).live;
    assert.deepEqual(live.map((x) => [x.user_name, x.sold]).sort(), [['Fuel Cashier', 130000], ['Second Salesman', 5000]]);
    assert.equal((await owner.get('/dashboard?business=fuel')).figures.today.fuel.revenue - revBefore, 135000, 'every sale is in the books as it happens');

    // Wrong sale: only a manager/owner cancels it, with a reason.
    assert.equal((await fc.call('POST', `/fuel/sales/${z.id}/void`, { reason: 'x' })).status, 403);
    assert.equal((await fm.call('POST', `/fuel/sales/${z.id}/void`, {})).status, 400, 'reason required');
    await fm.post(`/fuel/sales/${z.id}/void`, { reason: 'Typed twice' });
    assert.equal((await fm.call('POST', `/fuel/sales/${z.id}/void`, { reason: 'again' })).status, 409);
    mine = await shiftOf('Fuel Cashier');
    assert.deepEqual([mine.sold, mine.by_method.zaad ?? 0], [110000, 0]);

    // Closing: my own shift; a manager closes someone else's forgotten one; a salesman cannot.
    assert.equal((await fc.call('POST', '/fuel/close', { shiftId: sh2.id })).status, 403);
    await fm.post('/fuel/close', { shiftId: sh2.id, note: 'Forgot to close' });
    await fc.post('/fuel/close', { note: 'Pump 2 was broken' });
    assert.equal((await fc.call('POST', '/fuel/close', {})).status, 409, 'no open shift any more');
    assert.equal((await fc.call('POST', '/fuel/sales', { method: 'cash', amount: 100 })).status, 409, 'closed: open the next shift first');
    const one = await fm.get(`/fuel/sessions/${sh.id}`);
    assert.deepEqual([one.status, one.sold, one.debts, one.sales.length, one.note, one.closed_by_name], ['closed', 110000, 10000, 5, 'Pump 2 was broken', 'Fuel Cashier']);
    assert.equal((await fm.get(`/fuel/sessions/${sh2.id}`)).closed_by_name, 'Fuel Manager');
    // Who sees what.
    assert.equal((await fc.get(`/fuel/sessions?from=${today}&to=${today}`)).shifts.length, 1, 'a salesman sees only their own shifts');
    assert.equal((await fm.get(`/fuel/sessions?from=${today}&to=${today}`)).shifts.length, 2);
    assert.equal((await fc.call('GET', `/fuel/sessions/${sh2.id}`)).status, 403);
    assert.equal((await fc.call('GET', '/fuel/summary')).status, 403);

    // Numbers for decisions.
    const sm = await fm.get(`/fuel/summary?from=${today}&to=${today}`);
    assert.deepEqual([sm.total.sold, sm.total.debts, sm.shifts, sm.days[0].by_method.cash, sm.days[0].by_method.edahab], [115000, 10000, 2, 95000, 10000]);
    assert.deepEqual(sm.people.map((p) => [p.name, p.sold, p.shifts, p.average]), [['Fuel Cashier', 110000, 1, 110000], ['Second Salesman', 5000, 1, 5000]]);
    assert.equal(sm.by_shift.length, 2);
    assert.ok(sm.previous.from < sm.from);

    // Shift times (Hargeisa): only the manager changes them; bad input is refused.
    assert.equal((await fc.call('POST', '/fuel/shift-times', { times: [{ name: 'Day', start: '06:00', end: '18:00' }] })).status, 403);
    for (const times of [[{ name: 'A', start: '06:00', end: '15:00' }, { name: 'B', start: '14:00', end: '22:00' }], [{ name: '', start: '06:00', end: '14:00' }], [{ name: 'A', start: '6am', end: '14:00' }], [{ name: 'A', start: '06:00', end: '06:00' }],
      [{ name: 'A', start: '06:00', end: '14:00' }, { name: 'a', start: '14:00', end: '22:00' }]]) assert.equal((await fm.call('POST', '/fuel/shift-times', { times })).status, 400);
    await fm.post('/fuel/shift-times', { times: [{ name: 'Day', start: '06:00', end: '18:00' }, { name: 'Night', start: '18:00', end: '06:00' }] });
    const t2 = await fc.get('/fuel/shift-times');
    assert.deepEqual([t2.times.length, ['Day', 'Night'].includes(t2.now)], [2, true]);

    // A shift left open from an earlier day is flagged and overdue.
    const old = await fc2.post('/fuel/open', { shiftName: 'Night' });
    const yest = new Date(Date.now() - 30 * 3600_000).toISOString();
    sql(`UPDATE duty_shifts SET opened_at = '${yest}', entry_date = '${new Date(Date.now() - 30 * 3600_000 + 3 * 3600_000).toISOString().slice(0, 10)}' WHERE id = '${old.id}'`);
    const liveNow = (await fm.get('/fuel/current')).live.find((x) => x.id === old.id);
    assert.equal(liveNow.overdue, true);
    assert.ok((await owner.get('/dashboard?business=fuel')).alerts.some((a) => /Second Salesman's Night shift is still open since/.test(a.title)));
    await fm.post('/fuel/close', { shiftId: old.id });
    await fm.post('/fuel/shift-times', { times: [{ name: 'Morning', start: '06:00', end: '14:00' }, { name: 'Evening', start: '14:00', end: '22:00' }, { name: 'Night', start: '22:00', end: '06:00' }] });
    // The Super Admin can work a shift too, and sell in it (last, so the figures above are the salesmen's).
    const own = await owner.post('/fuel/open', {});
    assert.ok(own.id, 'the owner can open a shift');
    assert.ok((await owner.post('/fuel/sales', { method: 'cash', amount: 100 })).id, 'and sell in it');
    await owner.post('/fuel/close', {});
  });

  await step('fuel inventory: cost and selling price set by the Admin (Sales only sell), stock received is paid or owed, sales count their cost', async () => {
    const fc = client(), fm = client(), other = client();
    await fc.post('/auth/login', { username: 'fuelc', password: 'pump-key-321' });
    await fm.post('/auth/login', { username: 'fuelm', password: 'boss-key-654' });
    await other.post('/auth/login', { username: 'shiftc', password: 'shift-pass-1' });   // a restaurant cashier
    // Only the Branch Admin and the Super Admin manage the inventory: Sales cannot add items, change a price,
    // receive stock or correct the litres (also not by calling the server directly); other businesses cannot either.
    assert.equal((await other.call('POST', '/fuel/items', { name: 'Hack', price: 100, currency: 'USD' })).status, 403);
    for (const bad of [{ name: '', price: 100 }, { name: 'X', price: 0 }, { name: 'X', price: 100, currency: 'EUR' }, { name: 'X', price: 'abc', currency: 'SLSH' }, { name: 'X', price: 100, costPrice: -5 }]) assert.equal((await fm.call('POST', '/fuel/items', bad)).status, 400);
    // Cost price (USD, per unit) and selling price ($ or SLSH). Stock on hand at the start goes into the books at cost.
    const fuelBefore = (await owner.get('/dashboard?business=fuel')).figures.today.fuel;
    const diesel = (await fm.post('/fuel/items', { name: 'Diesel', category: 'Fuel', unit: 'L', currency: 'USD', price: 120, costPrice: 95, openingQty: 1000, reorderLevel: 100 })).id;   // costs $0.95, sells $1.20
    const petrol = (await fm.post('/fuel/items', { name: 'Petrol', category: 'Fuel', unit: 'L', currency: 'SLSH', price: 15000, costPrice: 110 })).id;                  // costs $1.10, sells 15,000 SLSH
    const oil = (await fm.post('/fuel/items', { name: 'Engine oil', category: 'Oil', unit: 'pcs', currency: 'USD', price: 800, costPrice: 500, openingQty: 10 })).id;
    assert.equal((await fm.call('POST', '/fuel/items', { name: 'DIESEL', price: 1, currency: 'USD' })).status, 409, 'names are unique');
    const items = await fm.get('/fuel/items');
    assert.equal((await fc.call('POST', '/fuel/items', { name: 'Staff item', price: 100, currency: 'USD' })).status, 403, 'Sales cannot add items');
    assert.equal((await fc.call('PATCH', `/fuel/items/${diesel}`, { price: 1 })).status, 403, 'Sales cannot change a price');
    assert.equal((await fc.call('POST', `/fuel/items/${diesel}/stock`, { type: 'count', counted: 1, reason: 'x' })).status, 403, 'Sales cannot change the litres');
    assert.equal((await fc.call('POST', `/fuel/items/${diesel}/stock`, { type: 'received', qty: 9, unitCost: 1, method: 'cash' })).status, 403, 'nor receive stock');
    assert.equal((await fc.call('GET', `/fuel/items/${diesel}/log`)).status, 403);
    assert.ok((await fc.get('/fuel/items')).every((i) => i.cost_price === null && i.stock_value === null && i.price > 0), 'Sales see the selling price, not cost or value');
    assert.deepEqual(items.map((i) => [i.name, i.cost_price, i.stock_value]).sort(), [['Diesel', 95, 95000], ['Engine oil', 500, 5000], ['Petrol', 110, 0]]);
    await fc.post('/fuel/open', {});
    assert.equal((await fc.call('POST', '/fuel/sales', { method: 'cash', amount: 100 })).status, 400, 'once items exist a sale must say what was sold');
    assert.equal((await fc.call('POST', '/fuel/sales', { item: 'nope', qty: 1, method: 'cash' })).status, 400);
    assert.equal((await fc.call('POST', '/fuel/sales', { item: diesel, qty: 0, method: 'cash' })).status, 400);
    // Sales at the selling price; each one counts what the goods cost.
    const s1 = await fc.post('/fuel/sales', { item: diesel, qty: 10, method: 'cash' });
    assert.deepEqual([s1.amount, s1.qty, s1.slsh], [1200, 10, 142800]);
    const s2 = await fc.post('/fuel/sales', { item: diesel, amount: 2400, method: 'zaad' });
    assert.deepEqual([s2.amount, s2.qty], [2400, 20]);
    const s3 = await fc.post('/fuel/sales', { item: petrol, qty: 2, method: 'edahab' });
    assert.deepEqual([s3.amount, s3.slsh], [252, 30000]);                       // 30,000 SLSH ÷ 11,900 = $2.52
    const s4 = await fc.post('/fuel/sales', { item: petrol, amount: 14280, method: 'cash' });
    assert.deepEqual([s4.amount, s4.qty], [120, 0.952]);
    await fc.post('/fuel/sales', { item: oil, qty: 1, customer });
    const f1 = (await owner.get('/dashboard?business=fuel')).figures.today.fuel;
    // cost of goods: 30 L diesel × 95 + 2.952 L petrol × 110 (rounded per sale: 220 + 105) + 1 oil × 500
    assert.equal(f1.cogs - fuelBefore.cogs, 2850 + 220 + 105 + 500);
    assert.equal(f1.revenue - fuelBefore.revenue, 1200 + 2400 + 252 + 120 + 800);
    const stock = async () => Object.fromEntries((await fm.get('/fuel/items')).map((i) => [i.name, i.stock_qty]));
    assert.deepEqual(await stock(), { Diesel: 970, 'Engine oil': 9, Petrol: -2.952 }, 'stock follows each sale (selling is never blocked)');
    assert.ok((await owner.get('/dashboard?business=fuel')).alerts.some((a) => /Petrol stock is below zero/.test(a.title)));
    // The selling price is set on the item. A change applies to new sales only.
    await fm.ok('PATCH', `/fuel/items/${diesel}`, { price: 140 });
    const s5 = await fc.post('/fuel/sales', { item: diesel, qty: 1, method: 'cash' });
    assert.equal(s5.amount, 140);
    // Cancelling a sale puts the stock (and its cost) back.
    await fm.post(`/fuel/sales/${s1.id}/void`, { reason: 'Wrong item' });
    assert.equal((await stock()).Diesel, 979);
    // Stock received: what it cost, paid now or owed to a supplier (staff can add the supplier).
    assert.equal((await fm.call('POST', `/fuel/items/${diesel}/stock`, { type: 'received', qty: 500, unitCost: 100 })).status, 400, 'say how it was paid');
    assert.equal((await fm.call('POST', `/fuel/items/${diesel}/stock`, { type: 'received', qty: 500, unitCost: 100, supplier: 'nobody' })).status, 400);
    const depot = (await fm.post('/suppliers', { business: 'fuel', name: 'Berbera Fuel Depot' })).id;
    const owedBefore = (await fm.get('/suppliers?business=fuel')).find((x) => x.id === depot)?.balance ?? 0;
    const rec = await fm.post(`/fuel/items/${diesel}/stock`, { type: 'received', qty: 500, unitCost: 100, supplier: depot, reason: 'Delivery note 77' });
    assert.equal(rec.total, 50000);
    assert.equal((await fm.get('/suppliers?business=fuel')).find((x) => x.id === depot).balance - owedBefore, 50000, 'owed to the supplier');
    const d1 = (await fm.get('/fuel/items')).find((i) => i.id === diesel);
    assert.deepEqual([d1.stock_qty, d1.cost_price], [1479, Math.round(((979 * 95 + 50000) / 1479) * 1e9) / 1e9], 'average cost');
    await fm.post(`/fuel/items/${oil}/stock`, { type: 'received', qty: 5, unitCost: 500, method: 'cash' });   // paid in cash
    // Counts: a difference needs a reason; the loss is recorded at cost.
    assert.equal((await fm.call('POST', `/fuel/items/${diesel}/stock`, { type: 'count', counted: 1400 })).status, 400);
    const lossBefore = (await owner.get('/dashboard?business=fuel')).figures.today.fuel.losses;
    await fm.post(`/fuel/items/${diesel}/stock`, { type: 'count', counted: 1400, reason: 'Evaporation' });
    assert.equal((await stock()).Diesel, 1400);
    assert.equal((await owner.get('/dashboard?business=fuel')).figures.today.fuel.losses - lossBefore, Math.round(79 * d1.cost_price));
    assert.equal((await fm.call('POST', `/fuel/items/${diesel}/stock`, { type: 'count', counted: 1400, reason: 'again' })).status, 400, 'nothing to change');
    const hist = await fm.get(`/fuel/items/${diesel}/log`);
    assert.deepEqual(hist.map((h) => h.type).reverse(), ['received', 'sale', 'sale', 'sale', 'sale_void', 'received', 'count']);
    assert.equal(hist[1].supplier_name, 'Berbera Fuel Depot');
    // Numbers per item: sales, cost of goods, profit on goods.
    const sm = await fm.get(`/fuel/summary?from=${today}&to=${today}`);
    const dsl = sm.by_item.find((x) => x.name === 'Diesel');
    assert.deepEqual([dsl.qty, dsl.amount, dsl.cost], [21, 2540, 1995]);
    const shiftId = (await fc.get('/fuel/current')).mine.id;
    const sold = (await fm.get(`/fuel/sessions/${shiftId}`)).sales.find((x) => x.id === s2.id);
    assert.deepEqual([sold.unit_price, sold.unit_cost], [120, 95], 'the prices at the time of the sale are kept');
    // A hidden item cannot be sold; it is still listed for the inventory keepers.
    await fm.ok('PATCH', `/fuel/items/${oil}`, { active: false });
    assert.equal((await fc.call('POST', '/fuel/sales', { item: oil, qty: 1, method: 'cash' })).status, 400);
    assert.equal((await fm.get('/fuel/items')).length, 3);
    // An item added without a cost: giving it a cost later puts its stock in the books as opening stock (not as profit).
    const nocost = (await fm.post('/fuel/items', { name: 'Brake fluid', unit: 'pcs', currency: 'USD', price: 300, openingQty: 4 })).id;
    const pBefore = (await owner.get('/dashboard?business=fuel')).figures.today.fuel.profit;
    await fm.ok('PATCH', `/fuel/items/${nocost}`, { costPrice: 150 });
    assert.equal((await fm.get('/fuel/items')).find((i) => i.id === nocost).stock_value, 600);
    assert.equal((await owner.get('/dashboard?business=fuel')).figures.today.fuel.profit, pBefore, 'no profit from valuing old stock');
    await fc.post('/fuel/close', {});
  });

  await step('expense categories: registered in advance in every business, chosen from the list; fuel staff record expenses', async () => {
    const fc = client(), fm = client();
    await fc.post('/auth/login', { username: 'fuelc', password: 'pump-key-321' });
    await fm.post('/auth/login', { username: 'fuelm', password: 'boss-key-654' });
    const cats = await fc.get('/expense-categories?business=fuel');
    assert.ok(cats.some((c) => c.name === 'Salaries') && cats.length >= 10, 'the fuel station starts with a list');
    // Staff record expenses, choosing from the list (any capitals); anything else is refused.
    const e = await fc.post('/expenses', { business: 'fuel', category: 'salaries', amount: 1500, method: 'cash' });
    assert.equal((await fm.get('/expenses?business=fuel')).find((x) => x.id === e.id).category, 'Salaries');
    assert.equal((await fc.call('POST', '/expenses', { business: 'fuel', category: 'Random thing', amount: 100, method: 'cash' })).status, 400);
    // Only the manager / owner manages the list.
    assert.equal((await fc.call('POST', '/expense-categories', { business: 'fuel', name: 'Security guard' })).status, 403);
    const sec = (await fm.post('/expense-categories', { business: 'fuel', name: 'Security guard' })).id;
    assert.equal((await fm.call('POST', '/expense-categories', { business: 'fuel', name: 'security GUARD' })).status, 409);
    await fc.post('/expenses', { business: 'fuel', category: 'Security guard', amount: 900, method: 'zaad' });
    await fm.ok('PATCH', `/expense-categories/${sec}`, { active: false });
    assert.equal((await fc.call('POST', '/expenses', { business: 'fuel', category: 'Security guard', amount: 900, method: 'zaad' })).status, 400, 'hidden: no longer offered');
    assert.ok(!(await fc.get('/expense-categories?business=fuel')).some((c) => c.id === sec));
    assert.ok((await fm.get('/expense-categories?business=fuel')).some((c) => c.id === sec && !c.active), 'the manager still sees it');
    // Every business uses its own list now (restaurant and store too).
    assert.equal((await owner.call('POST', '/expenses', { business: 'restaurant', category: 'Anything we like', amount: 100, method: 'cash' })).status, 400);
    for (const b of ['restaurant', 'store']) assert.ok((await owner.get(`/expense-categories?business=${b}`)).some((c) => c.name === 'Rent'), `${b} has a list`);
    assert.equal((await fm.call('POST', '/expense-categories', { business: 'store', name: 'Hack' })).status, 403, 'a fuel manager does not manage the store list');
  });

  await step('profit tracking and xisaab xidh: each business separate, matching the books; sales tracking in the store', async () => {
    const summary = await owner.get(`/reports/summary?business=all&from=${today}&to=${today}`);
    for (const b of ['store', 'restaurant', 'fuel']) {
      const pt = await owner.get(`/tracking/profit?business=${b}&from=${today}&to=${today}`);
      const ref = summary.profit[b];
      assert.deepEqual([pt.totals.revenue, pt.totals.cogs, pt.totals.expenses, pt.totals.losses, pt.totals.cashDiff, pt.totals.profit],
        [ref.revenue, ref.cogs, ref.expenses, ref.losses, ref.cashDiff, ref.profit], `${b}: profit tracking = the books, this business only`);
      assert.equal(pt.daily.reduce((t, d) => t + d.profit, 0), pt.totals.profit, `${b}: days add up`);
      for (const i of pt.top) assert.equal(i.profit, i.revenue - i.cost, `${b}: item profit`);
      assert.equal(pt.hasCost, b !== 'restaurant');
      assert.equal(pt.trend.length, 7, `${b}: a one-day period still shows a 7-day trend`);
      assert.equal(pt.trend[6].date, today);
      assert.equal(pt.trend[6].profit, pt.totals.profit, `${b}: today in the trend = today's profit`);
      const x = await owner.get(`/tracking/xisaab?business=${b}&date=${today}`);
      const cash = sql(`SELECT method_id, SUM(debit - credit) AS net FROM daily_totals WHERE business_id = '${b}' AND entry_date = '${today}' AND account = 'cash' GROUP BY method_id`);
      for (const m of x.methods) assert.equal(m.net, cash.find((c) => c.method_id === m.id)?.net ?? 0, `${b} ${m.id}: xisaab = money in the books`);
      assert.equal(x.totals.received - x.totals.paidOut, x.totals.net);
      assert.equal(x.methods.reduce((t, m) => t + m.in, 0), x.totals.received);
      assert.equal(x.transactions.reduce((t, r) => t + r.in - r.out, 0), x.totals.net, `${b}: transactions add up`);
      assert.equal(x.transactions.filter((r) => r.kind === 'Sale').length - x.transactions.filter((r) => r.kind === 'Sale cancelled').length, x.totals.salesCount, `${b}: cancelled sales not counted`);
      const payIn = sql(`SELECT COALESCE(-SUM(debit - credit), 0) AS v FROM daily_totals WHERE business_id = '${b}' AND entry_date = '${today}' AND account = 'receivable' AND entry_type IN ('customer_payment', 'customer_payment_void')`)[0].v;
      assert.equal(x.totals.collected, payIn, `${b}: debts collected = customer payments only (a cancelled credit sale is not "collected")`);
      const creditNet = sql(`SELECT COALESCE(SUM(debit - credit), 0) AS v FROM daily_totals WHERE business_id = '${b}' AND entry_date = '${today}' AND account = 'receivable' AND entry_type IN ('sale', 'fuel_sale', 'sale_void', 'fuel_sale_void', 'sale_return')`)[0].v;
      assert.equal(x.totals.salesCredit, creditNet, `${b}: credit given net of cancellations and returns`);
      const sales = sql(`SELECT -COALESCE(SUM(debit - credit), 0) AS v FROM daily_totals WHERE business_id = '${b}' AND entry_date = '${today}' AND account = 'sales'`)[0].v;
      assert.equal(x.totals.sales, sales, `${b}: xisaab sales = the books`);
    }
    const storeCount = (await owner.get(`/sales?business=store&from=${today}&to=${today}`)).filter((r) => r.status === 'completed').length;
    assert.equal((await owner.get(`/tracking/profit?business=store&from=${today}&to=${today}`)).totals.sales, storeCount);
    // A period with nothing in it.
    const empty = await owner.get('/tracking/profit?business=store&from=2020-01-01&to=2020-01-31');
    assert.deepEqual([empty.totals.revenue, empty.totals.profit, empty.top.length, empty.previous.from], [0, 0, 0, '2019-12-01']);
    assert.equal((await owner.call('GET', '/tracking/profit?business=store&from=2026-02-10&to=2026-01-01')).status, 400, 'bad range');
    assert.equal((await owner.call('GET', '/tracking/profit?business=store&from=2026-02-30&to=2026-03-01')).status, 400, 'no such day');
    // Sales tracking (store): profit per sale = sold for after returns − cost of the goods kept.
    const rows = await owner.get(`/sales?business=store&from=${today}&to=${today}`);
    assert.ok(rows.length > 0);
    for (const r of rows) assert.equal(r.profit, r.status === 'completed' ? r.total - r.returned_amount - r.cost_net : 0);
    // Store sales page (pharmacy layout): figures, records with items, filters, search, pages.
    const st = await owner.get('/sales/stats?business=store');
    const allStore = await owner.get(`/sales?business=store&from=2000-01-01&to=${today}`);
    const completedToday = allStore.filter((r) => r.status === 'completed' && r.entry_date === today);
    assert.equal(st.total, allStore.filter((r) => r.status === 'completed').length, 'total sales = completed sales');
    assert.equal(st.today, completedToday.length);
    assert.equal(st.todayRevenue, completedToday.reduce((t, r) => t + r.total - r.returned_amount, 0));
    assert.equal(st.products, (await owner.get('/products?business=store')).filter((p) => p.active && (!p.track_stock || p.stock_qty > 0)).length);
    const rec = await owner.get('/sales/records?business=store');
    assert.equal(rec.total, allStore.length, 'every sale listed, cancelled ones too');
    assert.equal(rec.rows.length, Math.min(20, allStore.length));
    assert.ok(rec.rows.every((r) => Array.isArray(r.items) && r.items.length > 0 && Array.isArray(r.methods)), 'rows carry their items and methods');
    assert.ok(rec.rows.every((r, i) => i === 0 || `${rec.rows[i - 1].entry_date}${rec.rows[i - 1].created_at}` >= `${r.entry_date}${r.created_at}`), 'newest first');
    const debts = await owner.get('/sales/records?business=store&debt=debt');
    assert.ok(debts.rows.length > 0 && debts.rows.every((r) => r.credit_amount > 0 && r.status === 'completed'));
    const cancelledRows = await owner.get('/sales/records?business=store&debt=cancelled');
    assert.ok(cancelledRows.rows.every((r) => r.status === 'voided') && cancelledRows.rows.length === allStore.filter((r) => r.status === 'voided').length);
    const zaadRows = await owner.get('/sales/records?business=store&method=zaad');
    assert.ok(zaadRows.rows.length > 0 && zaadRows.rows.every((r) => r.methods.includes('zaad')));
    const byItem = await owner.get('/sales/records?business=store&q=rice');
    assert.ok(byItem.rows.length > 0 && byItem.rows.every((r) => r.items.some((i) => /rice/i.test(i.name)) || /rice/i.test(r.customer_name ?? '')));
    const byNumber = await owner.get(`/sales/records?business=store&q=%23${allStore[0].number}`);
    assert.ok(byNumber.rows.some((r) => r.number === allStore[0].number));
    const dated = await owner.get(`/sales/records?business=store&from=${today}&to=${today}`);
    assert.ok(dated.rows.every((r) => r.entry_date === today));
    assert.equal((await owner.call('GET', '/sales/records?business=store&from=2026-13-40')).status, 400);
    assert.equal((await owner.call('GET', '/sales/records?business=all')).status, 400, 'one business at a time');
    assert.equal((await owner.get('/sales/records?business=restaurant')).rows.every((r) => r.items.length >= 0), true);
    // Who may see what.
    await owner.post('/users', { fullName: 'Track Till', username: 'tracktill', password: 'track-till-61', access: { store: 'cashier', restaurant: 'staff' } });
    const tt = client(); await tt.post('/auth/login', { username: 'tracktill', password: 'track-till-61' });
    assert.equal((await tt.call('GET', `/tracking/xisaab?business=store&date=${today}`)).status, 200, 'store cashier closes the day, so sees its xisaab');
    assert.equal((await tt.call('GET', `/tracking/profit?business=store&from=${today}&to=${today}`)).status, 403, 'but not the profit');
    assert.equal((await tt.call('GET', `/tracking/xisaab?business=restaurant&date=${today}`)).status, 403, 'restaurant staff: no xisaab');
    assert.equal((await tt.call('GET', `/tracking/xisaab?business=fuel&date=${today}`)).status, 403, 'no access to the fuel station');
    assert.equal((await tt.call('GET', '/sales/records?business=fuel')).status, 403, 'store cashier: not the fuel station sales');
    assert.equal((await tt.call('GET', '/sales/records?business=store')).status, 200, 'store cashier sees the store sales');
    const tillRows = await tt.get(`/sales?business=store&from=${today}&to=${today}`);
    assert.ok(tillRows.length && tillRows.every((r) => r.profit === undefined && r.cost_net === undefined && r.cost_total === undefined), 'cashiers do not see cost or profit');
  });

  await step('store CRUD: delete and restore products, customers and suppliers safely; bulk upload products', async () => {
    const storePnl = async () => (await owner.get(`/reports/summary?business=store&from=${today}&to=${today}`)).profit.store;
    const stockValue = async () => (await owner.get('/products?business=store')).reduce((t, p) => t + (p.track_stock ? p.stock_value : 0), 0);
    // Today was closed by the closing test: reopen it for this work, close it again at the end.
    const todayClosing = (await owner.get('/closing?business=store')).find((c) => c.entry_date === today && !c.reopened_at);
    await owner.post(`/closing/${todayClosing.id}/reopen`, { reason: 'Product clean-up' });
    const loss0 = (await storePnl()).losses, value0 = await stockValue();
    // Same name twice is refused.
    assert.equal((await owner.call('POST', '/products', { business: 'store', name: 'Rice 25KG ', kind: 'item', salePrice: 1 })).status, 409, 'duplicate name');
    // Never used → removed completely.
    const unused = (await owner.post('/products', { business: 'store', name: 'Typo product', kind: 'item', salePrice: 100, openingCost: 50 })).id;
    const r1 = await owner.post(`/products/${unused}/delete`, {});
    assert.equal(r1.removed, true);
    assert.equal(sql(`SELECT COUNT(*) n FROM products WHERE id = '${unused}'`)[0].n, 0, 'row removed');
    assert.ok(!(await owner.get('/products?business=store&deleted=1')).some((p) => p.id === unused));
    // Only opening stock, added by mistake → undone with no loss; kept as deleted (its stock history stays).
    const mistake = (await owner.post('/products', { business: 'store', name: 'Wrong item', kind: 'item', salePrice: 300, openingCost: 200, openingQty: 10 })).id;
    assert.equal(await stockValue(), value0 + 2000);
    const chk = await owner.get(`/products/${mistake}/delete-check`);
    assert.deepEqual([chk.stock, chk.value, chk.used, chk.onlyOpening], [10, 2000, true, true]);
    assert.equal((await owner.call('POST', `/products/${mistake}/delete`, {})).status, 400, 'must say what happened to the stock');
    await owner.post(`/products/${mistake}/delete`, { stock: 'mistake' });
    assert.equal(await stockValue(), value0, 'stock value back');
    assert.equal((await storePnl()).losses, loss0, 'a mistake is not a loss');
    assert.ok(!(await owner.get('/products?business=store')).some((p) => p.id === mistake), 'gone from the list');
    assert.ok((await owner.get('/products?business=store&deleted=1')).some((p) => p.id === mistake), 'listed as deleted');
    assert.equal((await owner.call('PATCH', `/products/${mistake}`, { salePrice: 1 })).status, 409, 'deleted cannot be edited');
    await owner.post(`/products/${mistake}/restore`, {});
    const back = (await owner.get('/products?business=store')).find((p) => p.id === mistake);
    assert.deepEqual([back.active, back.stock_qty], [1, 0], 'restored, with no stock');
    await owner.post(`/products/${mistake}/delete`, {});
    // Sold → cannot be "undone as a mistake"; written off as a loss (reason required). History keeps its name.
    const sold = (await owner.post('/products', { business: 'store', name: 'Old stock', kind: 'item', salePrice: 500, openingCost: 300, openingQty: 4 })).id;
    const sale = await owner.post('/sales', { business: 'store', customer, items: [{ product: sold, qty: 1 }], payments: [] });
    assert.equal((await owner.call('POST', `/products/${sold}/delete`, { stock: 'mistake' })).status, 400);
    assert.equal((await owner.call('POST', `/products/${sold}/delete`, { stock: 'loss' })).status, 400, 'reason required');
    await owner.post(`/products/${sold}/delete`, { stock: 'loss', reason: 'Expired' });
    assert.equal((await storePnl()).losses, loss0 + 900, '3 left × 3.00 written off');
    assert.equal((await owner.get(`/sales/${sale.id}`)).items[0].name, 'Old stock', 'past sale keeps the name');
    assert.equal((await owner.call('POST', '/sales', { business: 'store', items: [{ product: sold, qty: 1 }], payments: [] , customer })).status, 400, 'cannot be sold');
    assert.equal((await owner.call('POST', '/purchases', { business: 'store', items: [{ product: sold, qty: 1, total: 100 }], paid: 100, method: 'cash' })).status, 400, 'cannot be bought');
    assert.equal(await stockValue(), value0, 'no stock value left behind');
    // A deleted product with history keeps its name in the books, but the name can be used again:
    // by hand, by bulk upload, or by renaming; the deleted one becomes "… (deleted xxxxxx)".
    const again = (await owner.post('/products', { business: 'store', name: 'Old stock', kind: 'item', salePrice: 600, openingCost: 400, openingQty: 2 })).id;
    const deletedNow = await owner.get('/products?business=store&deleted=1');
    const oldOne = deletedNow.find((p) => p.id === sold);
    assert.match(oldOne.name, /^Old stock \(deleted [0-9a-f]{6}\)$/, 'the deleted one gives the name up');
    assert.equal((await owner.get(`/sales/${sale.id}`)).items[0].name, 'Old stock', 'its past sale still reads "Old stock"');
    const bulkAgain = await owner.post('/products/bulk', { business: 'store', rows: [{ name: 'Wrong item', cost: 100, price: 150, qty: 0 }, { name: 'Brand new', cost: 1, price: 2, qty: 0 }] });
    assert.equal(bulkAgain.count, 2, 'bulk upload reuses a deleted name');
    await owner.post(`/products/${sold}/restore`, {});
    assert.match((await owner.get('/products?business=store')).find((p) => p.id === sold).name, /\(deleted [0-9a-f]{6}\)$/, 'restored while its name is taken: keeps the mark');
    await owner.post(`/products/${again}/delete`, { stock: 'mistake' });
    await owner.post(`/products/${sold}/delete`, {});
    await owner.post(`/products/${sold}/restore`, {});
    const backAgain = (await owner.get('/products?business=store')).find((p) => p.id === sold);
    assert.equal(backAgain.name, 'Old stock', 'restored when the name is free again: its own name back');
    await owner.post(`/products/${sold}/delete`, {});
    for (const n of ['Wrong item', 'Brand new']) { const x = (await owner.get('/products?business=store')).find((p) => p.name === n); await owner.post(`/products/${x.id}/delete`, {}); }
    // A cashier cannot delete or upload.
    await owner.post('/users', { fullName: 'Crud Till', username: 'crudtill', password: 'crud-till-55', access: { store: 'cashier' } });
    const ct = client(); await ct.post('/auth/login', { username: 'crudtill', password: 'crud-till-55' });
    assert.equal((await ct.call('POST', `/products/${mistake}/restore`, {})).status, 403);
    assert.equal((await ct.call('POST', '/products/bulk', { business: 'store', rows: [{ name: 'X', cost: 1, price: 2, qty: 1 }] })).status, 403);
    // Bulk upload: all rows of a part together, retry-safe, duplicates refuse the whole part.
    await owner.post('/product-categories', { business: 'store', name: 'Drinks' });   // categories are registered first
    const rows = [{ row: 1, name: 'Bulk soap', cost: 50, price: 80, qty: 10 }, { row: 2, name: 'Bulk tea', cost: 200, price: 300, qty: 5, category: 'Drinks' }, { row: 3, name: 'Bulk matches', cost: 5, price: 10, qty: 0 }];
    const key = crypto.randomUUID();
    const up = await owner.post('/products/bulk', { business: 'store', rows }, key);
    assert.deepEqual([up.count, up.value], [3, 1500]);
    assert.equal((await owner.post('/products/bulk', { business: 'store', rows }, key)).count, 3, 'retry returns the same result');
    const list = await owner.get('/products?business=store');
    const bt = list.find((p) => p.name === 'Bulk tea');
    assert.deepEqual([bt.avg_cost, bt.sale_price, bt.stock_qty, bt.category, bt.unit], [200, 300, 5, 'Drinks', 'pcs']);
    assert.equal(list.filter((p) => p.name.startsWith('Bulk ')).length, 3, 'nothing doubled');
    assert.equal(await stockValue(), value0 + 1500);
    const dup = await owner.call('POST', '/products/bulk', { business: 'store', rows: [{ name: 'Bulk new', cost: 1, price: 2, qty: 1 }, { row: 2, name: 'bulk soap', cost: 1, price: 2, qty: 1 }] });
    assert.equal(dup.status, 409);
    assert.ok(!(await owner.get('/products?business=store')).some((p) => p.name === 'Bulk new'), 'nothing from a refused part is saved');
    assert.equal((await owner.call('POST', '/products/bulk', { business: 'store', rows: [{ name: 'A', cost: 1, price: 2, qty: 1 }, { name: 'a', cost: 1, price: 2, qty: 1 }] })).status, 400, 'twice in the file');
    assert.equal((await owner.call('POST', '/products/bulk', { business: 'store', rows: Array.from({ length: 26 }, (_, i) => ({ name: `R${i}`, cost: 1, price: 1, qty: 1 })) })).status, 400, 'parts of 25 at most');
    assert.equal((await owner.call('POST', '/products/bulk', { business: 'store', rows: [{ name: 'Neg', cost: 1, price: 2, qty: -3 }] })).status, 400, 'negative quantity');
    // Customers: not while they owe; no history → removed; with history → deleted and restorable.
    const owing = (await owner.get('/customers?business=store')).find((c) => c.balance > 0);
    assert.equal((await owner.call('POST', `/customers/${owing.id}/delete`, {})).status, 409, 'still owes');
    const fresh = (await owner.post('/customers', { business: 'store', name: 'Walk-by' })).id;
    assert.equal((await owner.post(`/customers/${fresh}/delete`, {})).removed, true);
    assert.equal(sql(`SELECT COUNT(*) n FROM customers WHERE id = '${fresh}'`)[0].n, 0);
    const paidUp = (await owner.post('/customers', { business: 'store', name: 'Paid up' })).id;
    const cs = await owner.post('/sales', { business: 'store', customer: paidUp, items: [{ product: bt.id, qty: 1 }], payments: [] });
    await owner.post('/money', { business: 'store', type: 'customer_payment', customer: paidUp, amount: 300, method: 'zaad' });
    assert.equal((await owner.post(`/customers/${paidUp}/delete`, {})).removed, false, 'kept as deleted (has history)');
    assert.ok(!(await owner.get('/customers?business=store')).some((c) => c.id === paidUp), 'gone from the list and pickers');
    assert.equal((await owner.get(`/sales/${cs.id}`)).customer_name, 'Paid up', 'past sale keeps the customer');
    assert.equal((await owner.call('POST', '/sales', { business: 'store', customer: paidUp, items: [{ product: bt.id, qty: 1 }], payments: [] })).status === 200, false, 'no new credit to a deleted customer');
    await owner.post(`/customers/${paidUp}/restore`, {});
    assert.ok((await owner.get('/customers?business=store')).some((c) => c.id === paidUp), 'restored');
    // Suppliers: not while we owe them.
    const owed = (await owner.get('/suppliers?business=store')).find((x) => x.balance > 0);
    if (owed) assert.equal((await owner.call('POST', `/suppliers/${owed.id}/delete`, {})).status, 409, 'still owed');
    const sup2 = (await owner.post('/suppliers', { business: 'store', name: 'Never used supplier' })).id;
    assert.equal((await owner.post(`/suppliers/${sup2}/delete`, {})).removed, true);
    const pre = await owner.get(`/closing/preview?business=store&date=${today}`);
    await owner.post('/closing', { business: 'store', date: today, counted: Object.fromEntries(pre.lines.map((l) => [l.method_id, l.expected])), explanation: 'Recount after clean-up' });
  });

  await step('sold by weight: any product, bought by the bag, sold in small units with quick quantities', async () => {
    const todayClosing = (await owner.get('/closing?business=store')).find((c) => c.entry_date === today && !c.reopened_at);
    if (todayClosing) await owner.post(`/closing/${todayClosing.id}/reopen`, { reason: 'Weight products' });
    const pnl0 = (await owner.get(`/reports/summary?business=store&from=${today}&to=${today}`)).profit.store;
    // Rice: 1 nus-rodol = 250 g; a 25 kg bag = 100 nus-rodol at $33 → $0.33 each. 2 bags in stock.
    const weight = { unit: 'nus-rodol', grams: 250, packName: 'bag', packKg: 25, quick: [1, 2, 3, 4] };
    assert.equal((await owner.call('POST', '/products', { business: 'store', name: 'W rice', kind: 'item', salePrice: 40, weight: { ...weight, grams: 0 } })).status, 400, 'weight needed');
    assert.equal((await owner.call('POST', '/products', { business: 'store', name: 'W rice', kind: 'item', salePrice: 40, weight: { ...weight, quick: [1, -2] } })).status, 400, 'quick quantities positive');
    const rice = (await owner.post('/products', { business: 'store', name: 'W rice', kind: 'item', salePrice: 40, weight, openingPacks: 2, packCost: 3300 })).id;
    let r = (await owner.get('/products?business=store')).find((p) => p.id === rice);
    assert.deepEqual([r.unit, r.unit_grams, r.pack_name, r.pack_units, r.quick_qty, r.stock_qty, r.avg_cost, r.stock_value], ['nus-rodol', 250, 'bag', 100, '1,2,3,4', 200, 33, 6600]);
    // The same settings for any other product: sugar by the kilo in 50 kg sacks, dates in 500 g units.
    const sugar = (await owner.post('/products', { business: 'store', name: 'W sugar', kind: 'item', salePrice: 120, weight: { unit: 'kg', grams: 1000, packName: 'sack', packKg: 50, quick: '1 2 5' }, openingPacks: 1, packCost: 5000 })).id;
    const s1 = (await owner.get('/products?business=store')).find((p) => p.id === sugar);
    assert.deepEqual([s1.pack_units, s1.stock_qty, s1.avg_cost, s1.quick_qty], [50, 50, 100, '1,2,5']);
    // Sell 3 nus-rodol (750 g) of rice and 2.5 kg of sugar: price, cost and stock follow the units.
    const sale = await owner.post('/sales', { business: 'store', items: [{ product: rice, qty: 3 }, { product: sugar, qty: 2.5 }], payments: [{ method: 'cash', amount: 3 * 40 + 300 }] });
    const sd = await owner.get(`/sales/${sale.id}`);
    assert.deepEqual([sd.total, sd.cost_total], [420, 3 * 33 + 250]);
    assert.deepEqual(sd.items.map((i) => [i.name, i.qty, i.unit, i.unit_grams, i.line_total]), [['W rice', 3, 'nus-rodol', 250, 120], ['W sugar', 2.5, 'kg', 1000, 300]]);
    r = (await owner.get('/products?business=store')).find((p) => p.id === rice);
    assert.equal(r.stock_qty, 197, '200 − 3 nus-rodol');
    const rec = (await owner.get('/sales/records?business=store')).rows.find((x) => x.id === sale.id);
    assert.ok(rec.items.every((i) => i.unit_grams > 0), 'sales list knows the weight');
    // Buy 3 bags for $105 ($35 a bag): +300 nus-rodol, average cost (197 × 33 + 10500) / 497.
    const pu = await owner.post('/purchases', { business: 'store', items: [{ product: rice, packs: 3, total: 10500 }], paid: 10500, method: 'cash' });
    r = (await owner.get('/products?business=store')).find((p) => p.id === rice);
    assert.equal(r.stock_qty, 497);
    assert.ok(Math.abs(r.avg_cost - (197 * 33 + 10500) / 497) < 1e-6, 'weighted average cost per nus-rodol');
    const pl = (await owner.get(`/purchases?business=store&from=${today}&to=${today}`)).find((x) => x.id === pu.id);
    assert.equal(pl.items_text, '3 bag W rice (300 nus-rodol)');
    assert.equal((await owner.call('POST', '/purchases', { business: 'store', items: [{ product: rice, packs: 0, total: 100 }], paid: 100, method: 'cash' })).status, 400, 'packs must be positive');
    const plain = (await owner.post('/products', { business: 'store', name: 'W plain', kind: 'item', salePrice: 100 })).id;
    assert.equal((await owner.call('POST', '/purchases', { business: 'store', items: [{ product: plain, packs: 2, total: 100 }], paid: 100, method: 'cash' })).status, 400, 'no pack size set');
    // Returns: 1 nus-rodol back into stock at its cost.
    const ri = sd.items.find((i) => i.product_id === rice);
    await owner.post(`/sales/${sale.id}/return`, { items: [{ saleItem: ri.id, qty: 1 }], refundMethod: 'cash', restock: true, reason: 'too much' });
    assert.equal((await owner.get('/products?business=store')).find((p) => p.id === rice).stock_qty, 498);
    // Settings can change (or be removed) without touching stock or anything already sold.
    await owner.ok('PATCH', `/products/${rice}`, { weight: { unit: 'nus-rodol', grams: 250, packName: 'sack', packUnits: 200, quick: [1, 2, 4, 8] } });
    r = (await owner.get('/products?business=store')).find((p) => p.id === rice);
    assert.deepEqual([r.pack_name, r.pack_units, r.quick_qty, r.stock_qty], ['sack', 200, '1,2,4,8', 498]);
    await owner.ok('PATCH', `/products/${plain}`, { weight: null });
    // An existing product with stock switched to "sold by weight": its 4 bags become 400 nus-rodol, same value.
    const bags = (await owner.post('/products', { business: 'store', name: 'W bags', kind: 'item', salePrice: 4000, openingQty: 4, openingCost: 3300 })).id;
    const sw = { unit: 'nus-rodol', grams: 250, packName: 'bag', packKg: 25 };
    assert.equal((await owner.call('PATCH', `/products/${bags}`, { weight: sw })).status, 400, 'must say what the stock is');
    const v0 = (await owner.get('/products?business=store')).find((p) => p.id === bags).stock_value;
    await owner.ok('PATCH', `/products/${bags}`, { weight: sw, stockIs: 'packs', salePrice: 40 });
    const bg = (await owner.get('/products?business=store')).find((p) => p.id === bags);
    assert.deepEqual([bg.stock_qty, bg.avg_cost, bg.stock_value, bg.unit, bg.sale_price], [400, 33, v0, 'nus-rodol', 40], '4 bags → 400 nus-rodol at $0.33, same value');
    const mv = (await owner.get('/stock/movements?business=store')).find((m) => m.product_id === bags && m.type === 'adjustment');
    assert.ok(mv && mv.qty === 396 && mv.value === 0 && /same goods/.test(mv.reason), 'recorded in the stock history, no money');
    // Undo from the sale: back to whole bags, same value.
    await owner.ok('PATCH', `/products/${bags}`, { weight: null, stockBack: 'packs', unit: 'bag', salePrice: 4000 });
    const ub = (await owner.get('/products?business=store')).find((p) => p.id === bags);
    assert.deepEqual([ub.stock_qty, ub.avg_cost, ub.stock_value, ub.unit, ub.unit_grams, ub.sale_price], [4, 3300, v0, 'bag', null, 4000], 'undo: 400 nus-rodol → 4 bags');
    await owner.ok('PATCH', `/products/${bags}`, { weight: sw, stockIs: 'packs', salePrice: 40 });
    assert.equal((await owner.get('/products?business=store')).find((p) => p.id === bags).stock_qty, 400, 'and again');
    const asIs = (await owner.post('/products', { business: 'store', name: 'W units', kind: 'item', salePrice: 40, openingQty: 300, openingCost: 33 })).id;
    await owner.ok('PATCH', `/products/${asIs}`, { weight: sw, stockIs: 'units' });
    const au = (await owner.get('/products?business=store')).find((p) => p.id === asIs);
    assert.deepEqual([au.stock_qty, au.avg_cost], [300, 33], 'already in units: nothing changes');
    for (const id of [bags, asIs]) await owner.post(`/products/${id}/delete`, { stock: 'loss', reason: 'test clean-up' });
    const pnl1 = (await owner.get(`/reports/summary?business=store&from=${today}&to=${today}`)).profit.store;
    assert.equal(pnl1.revenue - pnl0.revenue, 420 - 40, 'sales after the return');
    // Expiry dates: set, refused when not a date, kept to the nearest by purchases, replaced when the shelf was empty, alerts.
    const dayN = (n) => new Date(Date.parse(today + 'T00:00:00Z') + n * 86400000).toISOString().slice(0, 10);
    assert.equal((await owner.call('POST', '/products', { business: 'store', name: 'E bad', kind: 'item', salePrice: 100, expiryDate: '2026-02-30' })).status, 400, 'not a date');
    const milk = (await owner.post('/products', { business: 'store', name: 'E milk', kind: 'item', salePrice: 120, openingQty: 10, openingCost: 80, expiryDate: dayN(10) })).id;
    const getP = async (id) => (await owner.get('/products?business=store')).find((x) => x.id === id);
    assert.equal((await getP(milk)).expiry_date, dayN(10));
    await owner.post('/purchases', { business: 'store', items: [{ product: milk, qty: 10, total: 800, expiry: dayN(40) }], paid: 800, method: 'cash' });
    assert.equal((await getP(milk)).expiry_date, dayN(10), 'stock on the shelf still expires first: the nearest date is kept');
    await owner.post('/purchases', { business: 'store', items: [{ product: milk, qty: 5, total: 400, expiry: dayN(5) }], paid: 400, method: 'cash' });
    assert.equal((await getP(milk)).expiry_date, dayN(5), 'an earlier date replaces it');
    await owner.post('/stock/adjust', { product: milk, type: 'adjustment', countedQty: 0, reason: 'sold out' });
    await owner.post('/purchases', { business: 'store', items: [{ product: milk, qty: 6, total: 480, expiry: dayN(60) }], paid: 480, method: 'cash' });
    assert.equal((await getP(milk)).expiry_date, dayN(60), 'empty shelf: the new delivery\'s date');
    const pi = sql(`SELECT expiry_date FROM purchase_items WHERE product_id = '${milk}' ORDER BY rowid`).map((r) => r.expiry_date);
    assert.deepEqual(pi, [dayN(40), dayN(5), dayN(60)], 'each delivery keeps its own date');
    const old = (await owner.post('/products', { business: 'store', name: 'E old yogurt', kind: 'item', salePrice: 100, openingQty: 3, openingCost: 50, expiryDate: dayN(-2) })).id;
    await owner.ok('PATCH', `/products/${milk}`, { expiryDate: dayN(7) });
    let al = (await owner.get('/dashboard?business=store')).alerts.map((a) => a.title);
    assert.ok(al.includes('Expired: E old yogurt') && al.includes('Expires in 7 days: E milk'), 'expiry alerts');
    const ex = (await owner.get(`/reports/business?business=store&from=${today}&to=${today}`)).expiry;
    const yog = ex.items.find((x) => x.name === 'E old yogurt'), mk = ex.items.find((x) => x.name === 'E milk');
    assert.deepEqual([yog.days, yog.value, mk.days, mk.value], [-2, 150, 7, Math.round(6 * (await getP(milk)).avg_cost)], 'expiry report: days left and value at cost');
    assert.ok(ex.expired.count >= 1 && ex.expired.value >= 150 && ex.within30.count >= 1, 'expired / within 30 days buckets');
    assert.ok(ex.items.every((x, i) => i === 0 || ex.items[i - 1].expiry_date <= x.expiry_date), 'soonest first');
    await owner.ok('PATCH', `/products/${milk}`, { expiryDate: null });
    assert.equal((await getP(milk)).expiry_date, null, 'date cleared');
    const bulkE = await owner.post('/products/bulk', { business: 'store', rows: [{ name: 'E dates box', cost: 300, price: 450, qty: 4, expiry: dayN(20) }] });
    assert.equal((await getP(bulkE.ids[0])).expiry_date, dayN(20), 'bulk upload with expiry');
    assert.equal((await owner.call('POST', '/products/bulk', { business: 'store', rows: [{ name: 'E bad bulk', cost: 1, price: 2, qty: 1, expiry: '31/13/2027' }] })).status, 400);
    for (const id of [milk, old, bulkE.ids[0]]) await owner.post(`/products/${id}/delete`, { stock: 'loss', reason: 'test clean-up' });
    al = (await owner.get('/dashboard?business=store')).alerts.map((a) => a.title);
    assert.ok(!al.some((t) => t.includes('E old yogurt')), 'deleted products give no expiry alert');
    for (const id of [rice, sugar, plain]) {
      const p = (await owner.get('/products?business=store')).find((x) => x.id === id);
      await owner.post(`/products/${id}/delete`, p.stock_qty > 0 ? { stock: 'loss', reason: 'test clean-up' } : {});
    }
    const pre = await owner.get(`/closing/preview?business=store&date=${today}`);
    await owner.post('/closing', { business: 'store', date: today, counted: Object.fromEntries(pre.lines.map((l) => [l.method_id, l.expected])), explanation: 'Recount after weight products' });
  });

  await step('manual debts in every business: added by hand (or with a new customer), paid in parts or in full, cancelled; never a sale or profit', async () => {
    await owner.post('/users', { fullName: 'Pump staff', username: 'pumpstaff', password: 'pump-pass-1', access: { fuel: 'staff' } });
    const staff = { store: client(), restaurant: client(), fuel: client() };
    await staff.store.post('/auth/login', { username: 'storecash', password: 'store-pass-1' });
    await staff.restaurant.post('/auth/login', { username: 'cashier1', password: 'till-pass-7' });
    await staff.fuel.post('/auth/login', { username: 'pumpstaff', password: 'pump-pass-1' });
    const balance = async (b, id) => (await owner.get(`/customers?business=${b}`)).find((x) => x.id === id).balance;
    const todayClosing = (await owner.get('/closing?business=store')).find((c) => c.entry_date === today && !c.reopened_at);
    if (todayClosing) await owner.post(`/closing/${todayClosing.id}/reopen`, { reason: 'Old debts' });
    for (const b of ['store', 'restaurant', 'fuel']) {
      const before = (await owner.get(`/tracking/profit?business=${b}&from=${today}&to=${today}`)).totals;
      // A new customer who already owes money from the notebook.
      const id = (await owner.post('/customers', { business: b, name: `Old debtor ${b}`, openingDebt: 2000, debtNote: 'Notebook' })).id;
      assert.equal(await balance(b, id), 2000, `${b}: added with the old debt`);
      // The people who sell there add a debt by hand.
      const shift0 = b === 'restaurant' && await staff.restaurant.get('/shifts/mine?business=restaurant');
      await staff[b].post(`/customers/${id}/debt`, { business: b, amount: 500, note: 'Goods taken on Friday' });
      // Adding a debt is not drawer work: the cashier's shift (money to hand over) does not change.
      if (shift0) assert.equal((await staff.restaurant.get('/shifts/mine?business=restaurant')).activity, shift0.activity, 'not shift activity');
      assert.equal(await balance(b, id), 2500, `${b}: debt added by staff`);
      for (const amount of ['', 0, -5, 'abc']) assert.equal((await owner.call('POST', `/customers/${id}/debt`, { business: b, amount })).status, 400, `${b}: amount "${amount}"`);
      const other = b === 'store' ? 'restaurant' : 'store';
      assert.equal((await staff[b].call('POST', `/customers/${id}/debt`, { business: other, amount: 100 })).status, 403, `${b}: not in another business`);
      // Paid in parts, then in full; never more than owed.
      await owner.post('/money', { type: 'customer_payment', business: b, customer: id, method: 'cash', amount: 1000 });
      assert.equal(await balance(b, id), 1500, `${b}: part payment`);
      assert.equal((await owner.call('POST', '/money', { type: 'customer_payment', business: b, customer: id, method: 'zaad', amount: 1501 })).status, 400, `${b}: not more than owed`);
      await owner.post('/money', { type: 'customer_payment', business: b, customer: id, method: 'zaad', amount: 1500 });
      assert.equal(await balance(b, id), 0, `${b}: paid in full`);
      // A debt added by mistake is cancelled (managers/owner, with a reason) — not once it has been paid.
      const extra = (await staff[b].post(`/customers/${id}/debt`, { business: b, amount: 300 })).id;
      assert.equal((await staff[b].call('POST', `/debts/${extra}/void`, { reason: 'mistake' })).status, 403, `${b}: staff cannot cancel`);
      assert.equal((await owner.call('POST', `/debts/${extra}/void`, {})).status, 400, `${b}: reason needed`);
      await owner.post(`/debts/${extra}/void`, { reason: 'Typed twice' });
      assert.equal(await balance(b, id), 0, `${b}: cancelled debt is gone`);
      assert.equal((await owner.call('POST', `/debts/${extra}/void`, { reason: 'again' })).status, 409);
      const paid = (await owner.post(`/customers/${id}/debt`, { business: b, amount: 400 })).id;
      await owner.post('/money', { type: 'customer_payment', business: b, customer: id, method: 'cash', amount: 400 });
      assert.equal((await owner.call('POST', `/debts/${paid}/void`, { reason: 'x' })).status, 400, `${b}: paid debt cannot be cancelled`);
      // The statement shows each step with the running balance.
      const st = await owner.get(`/customers/${id}/statement?business=${b}`);
      assert.deepEqual(st.lines.map((l) => [l.type, l.amount, l.balance]), [
        ['manual_debt', 2000, 2000], ['manual_debt', 500, 2500], ['customer_payment', -1000, 1500], ['customer_payment', -1500, 0],
        ['manual_debt', 300, 300], ['manual_debt_void', -300, 0], ['manual_debt', 400, 400], ['customer_payment', -400, 0]], `${b}: statement`);
      // Not a sale, not profit; the money collected is in Xisaab xidh as debts collected.
      const after = (await owner.get(`/tracking/profit?business=${b}&from=${today}&to=${today}`)).totals;
      assert.deepEqual([after.revenue, after.profit], [before.revenue, before.profit], `${b}: no revenue or profit from debts`);
      const xs = await owner.get(`/tracking/xisaab?business=${b}&date=${today}`);
      assert.ok(xs.transactions.some((t) => t.type === 'manual_debt' && t.kind === 'Debt added' && t.source === 'debts'), `${b}: shown in xisaab`);
      // A customer who still owes cannot be deleted.
      await owner.post(`/customers/${id}/debt`, { business: b, amount: 100 });
      assert.equal((await owner.call('POST', `/customers/${id}/delete`, {})).status, 409, `${b}: owes, cannot delete`);
    }
  });

  await step('bulk upload customers in every business: names, phones, old debts; duplicates refused; all or nothing; retry safe', async () => {
    for (const b of ['store', 'restaurant', 'fuel']) {
      const before = (await owner.get(`/tracking/profit?business=${b}&from=${today}&to=${today}`)).totals;
      const key = crypto.randomUUID();
      const body = { business: b, rows: [{ row: 1, name: `Bulk A ${b}`, phone: '063 111', owes: 4500 }, { row: 2, name: `Bulk B ${b}` }, { row: 3, name: `Bulk A ${b}`, phone: '065 999', owes: '', notes: 'Same name, other phone' }] };
      const r = await owner.post('/customers/bulk', body, key);
      assert.deepEqual([r.count, r.owed], [3, 4500], `${b}: saved`);
      assert.equal((await owner.post('/customers/bulk', body, key)).ids[0], r.ids[0], `${b}: a retried part is not saved twice`);
      const list = await owner.get(`/customers?business=${b}`);
      assert.equal(list.filter((c) => c.name.startsWith(`Bulk `) && c.name.endsWith(b)).length, 3, `${b}: three customers`);
      assert.equal(list.find((c) => c.id === r.ids[0]).balance, 4500, `${b}: old debt`);
      assert.equal(list.find((c) => c.id === r.ids[1]).balance, 0);
      // Same name and phone again, twice in the file, bad numbers: the whole part is refused.
      assert.equal((await owner.call('POST', '/customers/bulk', { business: b, rows: [{ row: 1, name: `Bulk C ${b}` }, { row: 2, name: `bulk a ${b} `, phone: '063-111' }] })).status, 409, `${b}: already there`);
      assert.equal((await owner.call('POST', '/customers/bulk', { business: b, rows: [{ row: 1, name: 'Twice' }, { row: 2, name: 'twice' }] })).status, 400);
      assert.equal((await owner.call('POST', '/customers/bulk', { business: b, rows: [{ row: 1, name: 'Bad owes', owes: 'abc' }] })).status, 400);
      assert.equal((await owner.call('POST', '/customers/bulk', { business: b, rows: [] })).status, 400);
      assert.equal((await owner.call('POST', '/customers/bulk', { business: b, rows: Array.from({ length: 26 }, (_, i) => ({ name: `X${i}` })) })).status, 400);
      assert.ok(!(await owner.get(`/customers?business=${b}`)).some((c) => c.name === `Bulk C ${b}`), `${b}: nothing saved from a refused part`);
      const after = (await owner.get(`/tracking/profit?business=${b}&from=${today}&to=${today}`)).totals;
      assert.deepEqual([after.revenue, after.profit], [before.revenue, before.profit], `${b}: old debts are not sales`);
    }
    // Staff of a business upload there only; the store cashier can, in the store.
    const sc = client();
    await sc.post('/auth/login', { username: 'storecash', password: 'store-pass-1' });
    await sc.post('/customers/bulk', { business: 'store', rows: [{ name: 'From the cashier', owes: 100 }] });
    assert.equal((await sc.call('POST', '/customers/bulk', { business: 'fuel', rows: [{ name: 'Not mine' }] })).status, 403);
  });

  await step('two currencies: a customer owes dollars and Shillings at once, kept apart (never converted or added); each business has its own rate', async () => {
    // Each business keeps its own exchange rate (the fuel station's was set above).
    assert.equal((await owner.get('/rates?business=store')).current, null, 'the store has its own rate');
    await owner.post('/rates', { business: 'store', rate: 11500 });
    await owner.post('/rates', { business: 'restaurant', rate: '11,700' });
    assert.deepEqual([(await owner.get('/rates?business=store')).current.rate, (await owner.get('/rates?business=restaurant')).current.rate, (await owner.get('/rates')).current.rate], [11500, 11700, 11900]);
    assert.equal((await owner.get('/sales/stats?business=store')).rate, 11500, 'the store sale shows its own rate');
    const sc = client();
    await sc.post('/auth/login', { username: 'storecash', password: 'store-pass-1' });
    assert.equal((await sc.call('POST', '/rates', { business: 'store', rate: 1 })).status, 403, 'a cashier cannot change it');
    assert.equal((await sc.call('POST', '/rates', { business: 'fuel', rate: 12000 })).status, 403, 'nor another business rate');

    for (const b of ['store', 'restaurant', 'fuel']) {
      const before = (await owner.get(`/tracking/profit?business=${b}&from=${today}&to=${today}`)).totals;
      const dashBefore = await owner.get(`/dashboard?business=${b}`);
      const usdBefore = dashBefore.receivable.find((r) => r.business_id === b)?.total ?? 0;
      // New customer owing $103 and 15,000 SLSH.
      const id = (await owner.post('/customers', { business: b, name: `Two currencies ${b}`, openingDebt: 10300, openingDebtSlsh: '15,000' })).id;
      const me = async () => (await owner.get(`/customers?business=${b}`)).find((x) => x.id === id);
      let c = await me();
      assert.deepEqual([c.balance, c.balance_slsh], [10300, 15000], `${b}: both, separately`);
      // A Shilling debt by hand; bad amounts refused.
      await owner.post(`/customers/${id}/debt`, { business: b, currency: 'SLSH', amount: 5000, note: 'Sugar' });
      for (const amount of ['', 0, -5, 'abc', 10.5]) assert.equal((await owner.call('POST', `/customers/${id}/debt`, { business: b, currency: 'SLSH', amount })).status, 400, `${b}: SLSH "${amount}"`);
      c = await me();
      assert.deepEqual([c.balance, c.balance_slsh], [10300, 20000], `${b}: the dollar debt does not move`);
      // Paid in parts, each currency on its own: never more than owed in that currency.
      await owner.post('/money', { type: 'customer_payment', business: b, customer: id, method: 'cash', amount: 8000, currency: 'SLSH' });
      assert.equal((await owner.call('POST', '/money', { type: 'customer_payment', business: b, customer: id, method: 'cash', amount: 12001, currency: 'SLSH' })).status, 400, `${b}: not more than the Shillings owed`);
      await owner.post('/money', { type: 'customer_payment', business: b, customer: id, method: 'zaad', amount: 3000 });
      c = await me();
      assert.deepEqual([c.balance, c.balance_slsh], [7300, 12000], `${b}: each paid in its own currency`);
      // The customer's account: both balances and both lists.
      const acc = await owner.get(`/customers/${id}/statement?business=${b}`);
      assert.deepEqual([acc.balance, acc.slsh.balance], [7300, 12000], `${b}: account shows both`);
      assert.deepEqual(acc.slsh.lines.map((l) => [l.kind, l.amount, l.balance]), [['debt', 15000, 15000], ['debt', 5000, 20000], ['payment', 8000, 12000]]);
      // Cancel: a Shilling payment (the debt comes back), a debt (only while still owed), staff cannot.
      const pay = acc.slsh.lines[2].id, debt = acc.slsh.lines[1].id;
      const st = { store: sc }[b];
      if (st) assert.equal((await st.call('POST', `/slsh/${pay}/void`, { reason: 'x' })).status, 403);
      await owner.post(`/slsh/${pay}/void`, { reason: 'Typed in dollars by mistake' });
      assert.equal((await me()).balance_slsh, 20000, `${b}: payment cancelled`);
      assert.equal((await owner.call('POST', `/slsh/${pay}/void`, { reason: 'again' })).status, 409);
      await owner.post(`/slsh/${debt}/void`, { reason: 'Double' });
      assert.equal((await me()).balance_slsh, 15000, `${b}: debt cancelled`);
      await owner.post('/money', { type: 'customer_payment', business: b, customer: id, method: 'cash', amount: 15000, currency: 'SLSH' });
      const first = (await owner.get(`/customers/${id}/statement?business=${b}`)).slsh.lines[0].id;
      assert.equal((await owner.call('POST', `/slsh/${first}/void`, { reason: 'x' })).status, 400, `${b}: paid debt cannot be cancelled`);
      // Totals: each currency on its own; the books and profit only have dollars.
      const dash = await owner.get(`/dashboard?business=${b}`);
      assert.equal(dash.receivable.find((r) => r.business_id === b).total, usdBefore + 7300, `${b}: dollar total unchanged by Shillings`);
      await owner.post(`/customers/${id}/debt`, { business: b, currency: 'SLSH', amount: 2500 });
      const slshNow = (await owner.get(`/dashboard?business=${b}`)).receivableSlsh.find((r) => r.business_id === b);
      assert.ok(slshNow.total >= 2500 && Number.isInteger(slshNow.total), `${b}: Shilling total is its own`);
      const after = (await owner.get(`/tracking/profit?business=${b}&from=${today}&to=${today}`)).totals;
      assert.deepEqual([after.revenue, after.profit], [before.revenue, before.profit], `${b}: no sales or profit from debts`);
      const xs = await owner.get(`/tracking/xisaab?business=${b}&date=${today}`);
      assert.ok(xs.slsh.collected >= 15000 && xs.slsh.added >= 2500, `${b}: xisaab shows Shillings separately`);
      // Owes Shillings: cannot be deleted.
      await owner.post('/money', { type: 'customer_payment', business: b, customer: id, method: 'cash', amount: 7300 });
      assert.equal((await owner.call('POST', `/customers/${id}/delete`, {})).status, 409, `${b}: still owes Shillings`);
    }
    // Store report: both totals, apart.
    const rep = await owner.get(`/reports/business?business=store&from=${today}&to=${today}`);
    assert.ok(rep.debtors.slsh.total >= 2500 && rep.debtors.slsh.top.length >= 1, 'store report: Shilling debtors');
    // Bulk upload: owes USD and owes SLSH, apart.
    const r = await owner.post('/customers/bulk', { business: 'store', rows: [{ row: 1, name: 'Bulk two', owes: 10300, owesSlsh: '15,000' }, { row: 2, name: 'Bulk slsh only', owesSlsh: 500 }] });
    assert.equal(r.owedSlsh, 15500);
    const list = await owner.get('/customers?business=store');
    assert.deepEqual([list.find((c) => c.id === r.ids[0]).balance, list.find((c) => c.id === r.ids[0]).balance_slsh, list.find((c) => c.id === r.ids[1]).balance_slsh], [10300, 15000, 500]);
    assert.equal((await owner.call('POST', '/customers/bulk', { business: 'store', rows: [{ name: 'Bad slsh', owesSlsh: '12.5' }] })).status, 400);
  });

  await step('wholesale (whole units only) and discounts on lines and on the sale, shown on the receipt', async () => {
    const todayClosing = (await owner.get('/closing?business=store')).find((c) => c.entry_date === today && !c.reopened_at);
    if (todayClosing) await owner.post(`/closing/${todayClosing.id}/reopen`, { reason: 'Wholesale' });
    // A wholesale product: whole haaf only.
    const ws = (await owner.post('/products', { business: 'store', name: 'Bariis haaf (wholesale)', kind: 'item', unit: 'haaf', wholesale: true, salePrice: 3000, openingQty: 10, openingCost: 2500 })).id;
    assert.equal((await owner.get('/products?business=store')).find((x) => x.id === ws).wholesale, 1);
    assert.equal((await owner.call('POST', '/products', { business: 'store', name: 'WS weighted', kind: 'item', wholesale: true, weight: { unit: 'nus-rodol', grams: 250, packKg: 25 } })).status, 400, 'not wholesale and by weight');
    assert.equal((await owner.call('POST', '/products', { business: 'store', name: 'WS half', kind: 'item', unit: 'sack', wholesale: true, salePrice: 100, openingQty: 2.5 })).status, 400, 'whole stock');
    for (const q of [1.5, 0.5, 2.25]) assert.equal((await owner.call('POST', '/sales', { business: 'store', items: [{ product: ws, qty: q }], payments: [{ method: 'cash', amount: Math.round(q * 3000) }] })).status, 400, `wholesale ${q} refused`);
    const s1 = (await owner.post('/sales', { business: 'store', items: [{ product: ws, qty: 2 }], payments: [{ method: 'cash', amount: 6000 }] })).id;
    const r1 = await owner.get(`/sales/${s1}`);
    assert.deepEqual([r1.total, r1.items[0].mode, r1.items[0].qty], [6000, 'wholesale', 2]);
    assert.equal((await owner.call('POST', `/sales/${s1}/return`, { items: [{ saleItem: r1.items[0].id, qty: 0.5 }], refundMethod: 'cash', reason: 'x' })).status, 400, 'wholesale returns whole too');
    assert.equal((await owner.call('PATCH', `/products/${ws}`, { weight: { unit: 'nus-rodol', grams: 250, packKg: 25 } })).status, 400, 'untick wholesale before selling by weight');
    // A product sold by weight becomes wholesale: back to whole haaf (stock and price per haaf), same value.
    const rw = (await owner.post('/products', { business: 'store', name: 'Rice to wholesale', kind: 'item', weight: { unit: 'nus-rodol', grams: 250, packName: 'haaf', packKg: 25, quick: [1, 2, 3, 4] }, openingPacks: 3, packCost: 2500, salePrice: 30 })).id;
    let p = (await owner.get('/products?business=store')).find((x) => x.id === rw);
    assert.deepEqual([p.stock_qty, p.unit, p.pack_units], [300, 'nus-rodol', 100]);
    // Retail: 1 haaf (= 100 nus-rodol, the default at the till), 1 nus-rodol, 4x4 = 16.
    const sr = (await owner.post('/sales', { business: 'store', items: [{ product: rw, qty: 100 }, { product: rw, qty: 1 }, { product: rw, qty: 16 }], payments: [{ method: 'cash', amount: 3000 + 30 + 480 }] })).id;
    assert.deepEqual((await owner.get(`/sales/${sr}`)).items.map((i) => [i.qty, i.mode, i.line_total]), [[100, 'retail', 3000], [1, 'retail', 30], [16, 'retail', 480]]);
    await owner.call('PATCH', `/products/${rw}`, { wholesale: true, weight: null, stockBack: 'packs', unit: 'haaf', salePrice: 3000 }).then((r) => assert.equal(r.status, 200, JSON.stringify(r.data)));
    p = (await owner.get('/products?business=store')).find((x) => x.id === rw);
    assert.deepEqual([p.wholesale, p.unit, p.unit_grams, Math.round(p.stock_qty * 1000) / 1000, p.sale_price], [1, 'haaf', null, 1.83, 3000]);
    // Discounts: 10% on a line, $2.50 off another, 5% off the sale; the books, profit and returns use what was paid.
    const before = (await owner.get(`/tracking/profit?business=store&from=${today}&to=${today}`)).totals;
    const body = { business: 'store', items: [{ product: ws, qty: 1, discountPct: 10 }, { product: rice, qty: 1, discount: 250 }], discountPct: 5 };
    // ws: 3000 − 300 = 2700; rice 2500 − 250 = 2250; subtotal 4950; 5% = 248 (rounded); total 4702.
    const s2 = (await owner.post('/sales', { ...body, payments: [{ method: 'cash', amount: 4702 }] })).id;
    const r2 = await owner.get(`/sales/${s2}`);
    assert.deepEqual([r2.subtotal, r2.discount, r2.discount_pct, r2.total, r2.credit_amount], [4950, 248, 5, 4702, 0]);
    assert.deepEqual(r2.items.map((i) => [i.line_total, i.discount, i.discount_pct, i.mode]), [[2700, 300, 10, 'wholesale'], [2250, 250, null, 'retail']]);
    const after = (await owner.get(`/tracking/profit?business=store&from=${today}&to=${today}`)).totals;
    assert.equal(after.revenue - before.revenue, 4702, 'revenue = what was paid after discounts');
    const ret = await owner.post(`/sales/${s2}/return`, { items: [{ saleItem: r2.items[1].id, qty: 1 }], refundMethod: 'cash', reason: 'Wrong rice' });
    assert.equal((await owner.get(`/sales/${s2}`)).returned_amount, Math.round(2250 * 4702 / 4950), 'refund at the discounted price');
    assert.ok(ret.id);
    // Bad discounts are refused.
    for (const [d, why] of [[{ items: [{ product: ws, qty: 1, discountPct: 150 }] }, 'over 100%'], [{ items: [{ product: ws, qty: 1, discount: 3001 }] }, 'more than the line'],
      [{ items: [{ product: ws, qty: 1 }], discount: 3001 }, 'more than the sale'], [{ items: [{ product: ws, qty: 1 }], discountPct: -5 }, 'negative']]) {
      const r = await owner.call('POST', '/sales', { business: 'store', payments: [], ...d });
      assert.equal(r.status, 400, why);
      assert.match(r.data.message, /iscount/, `${why}: ${r.data.message}`);
    }
  });

  await step('three independent prices per product: retail (per 250 g, kg), half sack and whole sack; only those filled in are sold', async () => {
    const todayClosing = (await owner.get('/closing?business=store')).find((c) => c.entry_date === today && !c.reopened_at);
    if (todayClosing) await owner.post(`/closing/${todayClosing.id}/reopen`, { reason: 'Prices' });
    const weight = { unit: 'nus-rodol', grams: 250, packName: 'sack', packKg: 50, quick: [1, 2, 3, 4] };
    // Sonkor: retail $0.30 a nus-rodol, half sack $16 and sack $30 — each set on its own.
    const id = (await owner.post('/products', { business: 'store', name: 'Sonkor 3 prices', kind: 'item', weight, multiPrice: true, salePrice: 30, halfPrice: 1600, packPrice: 3000, openingPacks: 4, packCost: 2600 })).id;
    let p = (await owner.get('/products?business=store')).find((x) => x.id === id);
    assert.deepEqual([p.multi_price, p.sale_price, p.half_price, p.pack_price, p.stock_qty], [1, 30, 1600, 3000, 800]);
    // 3× (750 g) + 2 kg (8 nus-rodol at the 1 kg price) + 1 half sack + 2 sacks.
    const sid = (await owner.post('/sales', { business: 'store', items: [{ product: id, qty: 3 }, { product: id, qty: 8 }, { product: id, tier: 'half', count: 1 }, { product: id, tier: 'whole', count: 2 }],
      payments: [{ method: 'cash', amount: 90 + 240 + 1600 + 6000 }] })).id;
    const sale = await owner.get(`/sales/${sid}`);
    assert.deepEqual(sale.items.map((i) => [i.tier, i.tier_qty, i.qty, i.line_total, i.mode]), [['retail', null, 3, 90, 'retail'], ['retail', null, 8, 240, 'retail'], ['half', 1, 100, 1600, 'wholesale'], ['whole', 2, 400, 6000, 'wholesale']]);
    p = (await owner.get('/products?business=store')).find((x) => x.id === id);
    assert.equal(p.stock_qty, 800 - 3 - 8 - 100 - 400, 'stock goes down by the weight sold');
    assert.equal(sale.total, 7930);
    // Bad: half a half sack, a price that is not set, more than the stock is fine (as before).
    assert.equal((await owner.call('POST', '/sales', { business: 'store', items: [{ product: id, tier: 'half', count: 1.5 }], payments: [{ method: 'cash', amount: 2400 }] })).status, 400, 'whole numbers of half sacks');
    // Only two prices: retail and sack (no half) — half is not sold; then retail removed: only sacks.
    await owner.call('PATCH', `/products/${id}`, { multiPrice: true, salePrice: 30, halfPrice: 0, packPrice: 3000 }).then((r) => assert.equal(r.status, 200, JSON.stringify(r.data)));
    assert.equal((await owner.call('POST', '/sales', { business: 'store', items: [{ product: id, tier: 'half', count: 1 }], payments: [{ method: 'cash', amount: 1600 }] })).status, 400, 'no half price, no half sales');
    await owner.call('PATCH', `/products/${id}`, { multiPrice: true, salePrice: 0, packPrice: 3000 }).then((r) => assert.equal(r.status, 200, JSON.stringify(r.data)));
    assert.equal((await owner.call('POST', '/sales', { business: 'store', items: [{ product: id, qty: 1 }], payments: [{ method: 'cash', amount: 30 }] })).status, 400, 'no retail price, no small amounts');
    await owner.post('/sales', { business: 'store', items: [{ product: id, tier: 'whole', count: 1 }], payments: [{ method: 'cash', amount: 3000 }] });
    // At least one price; half / whole need the sack size; needs the small unit's weight.
    assert.equal((await owner.call('PATCH', `/products/${id}`, { multiPrice: true, salePrice: 0, halfPrice: 0, packPrice: 0 })).status, 400, 'one price at least');
    assert.equal((await owner.call('POST', '/products', { business: 'store', name: 'No pack', kind: 'item', weight: { unit: 'kg', grams: 1000 }, multiPrice: true, salePrice: 100, packPrice: 3000 })).status, 400, 'sack size needed');
    assert.equal((await owner.call('POST', '/products', { business: 'store', name: 'No weight', kind: 'item', multiPrice: true, salePrice: 100 })).status, 400, 'weight needed');
    // Unticked (no longer sold by weight): back to one price.
    await owner.patch(`/products/${id}`, { weight: null, stockBack: 'packs', unit: 'sack', salePrice: 3000 });
    p = (await owner.get('/products?business=store')).find((x) => x.id === id);
    assert.deepEqual([p.multi_price, p.half_price, p.pack_price, p.unit], [0, null, null, 'sack']);
    // Products set up before: a whole pack still sells at the retail price × pack size.
    const old = (await owner.post('/products', { business: 'store', name: 'Old rice', kind: 'item', weight: { unit: 'nus-rodol', grams: 250, packName: 'haaf', packKg: 25 }, salePrice: 30, openingPacks: 2, packCost: 2500 })).id;
    const os = (await owner.post('/sales', { business: 'store', items: [{ product: old, tier: 'whole', count: 1 }], payments: [{ method: 'cash', amount: 3000 }] })).id;
    assert.equal((await owner.get(`/sales/${os}`)).items[0].qty, 100);
    // Saving an older product from the form (sack price filled with what it sold for) keeps stock and the sack price.
    const before = (await owner.get('/products?business=store')).find((x) => x.id === old);
    await owner.patch(`/products/${old}`, { name: 'Old rice', unit: 'nus-rodol', salePrice: 30, multiPrice: true, halfPrice: 0, packPrice: 3000,
      weight: { unit: 'nus-rodol', grams: 250, packName: 'haaf', packKg: 25, quick: [1, 2, 3, 4] }, expiryDate: null, wholesale: false, openingQty: 0, openingCost: 0 });
    const after = (await owner.get('/products?business=store')).find((x) => x.id === old);
    assert.deepEqual([after.stock_qty, after.sale_price, after.pack_price, after.pack_units], [before.stock_qty, 30, 3000, 100], 'edit keeps stock and prices');
    // Quantity changed from the edit window: a stock count correction to the new number.
    await owner.post('/stock/adjust', { product: old, type: 'adjustment', countedQty: 300, reason: 'Quantity corrected in Edit product' });
    assert.equal((await owner.get('/products?business=store')).find((x) => x.id === old).stock_qty, 300);
    // Cost price corrected in the edit window (per haaf): average cost per unit and the stock value follow.
    const inv0 = (await owner.get('/dashboard?business=store')).inventory.find((r) => r.business_id === 'store').value;
    await owner.patch(`/products/${old}`, { costPrice: 2800, costPer: 'pack' });
    const c = (await owner.get('/products?business=store')).find((x) => x.id === old);
    assert.equal(c.avg_cost, 28, 'cost per nus-rodol = 2800 / 100');
    const inv1 = (await owner.get('/dashboard?business=store')).inventory.find((r) => r.business_id === 'store').value;
    assert.equal(inv1 - inv0, 300 * 28 - 300 * 25, 'stock value follows the new cost');
  });

  await step('sold as one item: 1 piece, an offer (6 for $5) and a carton (24 for $20), each its own price; stock by the piece', async () => {
    const cola = (await owner.post('/products', { business: 'store', name: 'Coca-cola', kind: 'item', multiPrice: true, pieces: true, unit: 'pcs', salePrice: 100,
      offerQty: 6, offerPrice: 500, packName: 'carton', packQty: 24, packPrice: 2000, openingQty: 100, openingCost: 60 })).id;
    let p = (await owner.get('/products?business=store')).find((x) => x.id === cola);
    assert.deepEqual([p.multi_price, p.sale_price, p.half_price, p.offer_units, p.pack_price, p.pack_units, p.pack_name, p.unit_grams], [1, 100, 500, 6, 2000, 24, 'carton', null]);
    // 4 single (4 × $1), 2 offers (12 pcs for $10), 1 carton (24 pcs for $20).
    const sid = (await owner.post('/sales', { business: 'store', items: [{ product: cola, qty: 4 }, { product: cola, tier: 'half', count: 2 }, { product: cola, tier: 'whole', count: 1 }],
      payments: [{ method: 'cash', amount: 400 + 1000 + 2000 }] })).id;
    const sale = await owner.get(`/sales/${sid}`);
    assert.deepEqual(sale.items.map((i) => [i.tier, i.tier_qty, i.qty, i.line_total, i.discount]), [['retail', null, 4, 400, 0], ['half', 2, 12, 1000, 0], ['whole', 1, 24, 2000, 0]]);
    assert.equal(sale.discount, 0, 'an offer is not a discount');
    assert.equal((await owner.get('/products?business=store')).find((x) => x.id === cola).stock_qty, 100 - 4 - 12 - 24);
    // Offer or carton without its quantity is refused; at least one price.
    assert.equal((await owner.call('POST', '/products', { business: 'store', name: 'Bad offer', kind: 'item', multiPrice: true, pieces: true, salePrice: 100, offerPrice: 500 })).status, 400);
    assert.equal((await owner.call('POST', '/products', { business: 'store', name: 'No price', kind: 'item', multiPrice: true, pieces: true })).status, 400);
    // Only retail and carton: no offer sales. Untick: one price again.
    await owner.patch(`/products/${cola}`, { multiPrice: true, pieces: true, salePrice: 100, offerPrice: 0, packName: 'carton', packQty: 24, packPrice: 2000 });
    assert.equal((await owner.call('POST', '/sales', { business: 'store', items: [{ product: cola, tier: 'half', count: 1 }], payments: [{ method: 'cash', amount: 500 }] })).status, 400, 'no offer');
    await owner.patch(`/products/${cola}`, { multiPrice: false, salePrice: 100 });
    p = (await owner.get('/products?business=store')).find((x) => x.id === cola);
    assert.deepEqual([p.multi_price, p.half_price, p.offer_units, p.pack_price, p.pack_units, p.stock_qty], [0, null, null, null, null, 60]);
  });

  await step('product categories: registered first, then chosen; renaming moves products; unknown categories refused', async () => {
    assert.equal((await owner.call('POST', '/products', { business: 'store', name: 'Cat test 1', kind: 'item', category: 'Never registered', salePrice: 100 })).status, 400, 'unregistered category refused');
    const cat = (await owner.post('/product-categories', { business: 'store', name: 'Cleaning' })).id;
    assert.equal((await owner.call('POST', '/product-categories', { business: 'store', name: 'cleaning' })).status, 409, 'no duplicates');
    const id = (await owner.post('/products', { business: 'store', name: 'Cat test 1', kind: 'item', category: 'cleaning', salePrice: 100 })).id;
    assert.equal((await owner.get('/products?business=store')).find((p) => p.id === id).category, 'Cleaning', 'registered spelling kept');
    await owner.patch(`/product-categories/${cat}`, { name: 'Cleaning & soap' });
    assert.equal((await owner.get('/products?business=store')).find((p) => p.id === id).category, 'Cleaning & soap', 'rename moves products');
    const list = await owner.get('/product-categories?business=store');
    assert.equal(list.find((c) => c.id === cat).products, 1);
    // Restaurant menu categories are separate.
    assert.ok(!(await owner.get('/product-categories?business=restaurant')).some((c) => c.id === cat));
    // A cashier cannot add categories.
    const sc = client(); await sc.post('/auth/login', { username: 'storecash', password: 'store-pass-1' });
    assert.equal((await sc.call('POST', '/product-categories', { business: 'store', name: 'X' })).status, 403);
  });

  await step('restaurant bulk menu import: name, category, price; all or nothing; categories registered first', async () => {
    const rows = [{ row: 1, name: 'Shaah caano (milk tea)', category: 'Tea & coffee', price: 50 }, { row: 2, name: 'Bariis hilib ari (Nafar)', category: 'Rice & pasta', price: 400 }, { row: 3, name: 'Bariis hilib ari (Haaf)', category: 'Rice & pasta', price: 250 }];
    assert.equal((await owner.call('POST', '/products/bulk', { business: 'restaurant', rows })).status, 400, 'categories must be registered');
    for (const name of ['Tea & coffee', 'Rice & pasta']) await owner.post('/product-categories', { business: 'restaurant', name });
    const r = await owner.post('/products/bulk', { business: 'restaurant', rows });
    assert.equal(r.count, 3);
    const menu = (await owner.get('/products?business=restaurant')).filter((p) => r.ids.includes(p.id));
    assert.deepEqual(menu.map((p) => [p.kind, p.track_stock, p.sale_price]).sort(), [['menu', 0, 250], ['menu', 0, 400], ['menu', 0, 50]]);
    assert.equal((await owner.call('POST', '/products/bulk', { business: 'restaurant', rows: [{ row: 1, name: 'shaah caano (milk tea)', price: 50 }] })).status, 409, 'already on the menu');
    assert.equal((await owner.call('POST', '/products/bulk', { business: 'restaurant', rows: [{ row: 1, name: 'No price', price: 0 }] })).status, 400);
    // It sells like any menu item.
    const sale = await owner.post('/sales', { business: 'restaurant', items: [{ product: r.ids[1], qty: 1 }], payments: [{ method: 'cash', amount: 400 }] });
    assert.ok(sale.id);
  });

  await step('roles: Super Admin (owner), a Branch Admin per business who manages its Sales team only, and one Sales role', async () => {
    await owner.post('/users', { fullName: 'Store admin', username: 'storeadmin', password: 'store-adm-12', access: { store: 'manager' } });
    const ba = client(); await ba.post('/auth/login', { username: 'storeadmin', password: 'store-adm-12' });
    // Sees only the store's people (no owners, nobody from other businesses).
    const seen = await ba.get('/users');
    assert.ok(seen.every((u) => !u.owner && Object.keys(u.access).every((b) => b === 'store')), 'only store people');
    assert.ok(seen.some((u) => u.username === 'storecash'), 'the store sales person is there');
    // Adds a Sales person to the store; not an admin, not another business, not an owner.
    const id = (await ba.post('/users', { fullName: 'New seller', username: 'newseller', password: 'seller-pass-9', access: { store: 'staff' } })).id;
    assert.equal((await ba.call('POST', '/users', { fullName: 'X', username: 'xadmin', password: 'x-pass-1234', access: { store: 'manager' } })).status, 403);
    assert.equal((await ba.call('POST', '/users', { fullName: 'X', username: 'xfuel', password: 'x-pass-1234', access: { fuel: 'staff' } })).status, 403);
    assert.equal((await ba.call('POST', '/users', { fullName: 'X', username: 'xowner', password: 'x-pass-1234', owner: true })).status, 403);
    // Edits and signs out only Sales people of the store.
    await ba.patch(`/users/${id}`, { fullName: 'New seller 2', password: 'seller-pass-10' });
    const ownerId = (await owner.get('/users')).find((u) => u.owner).id;
    assert.equal((await ba.call('PATCH', `/users/${ownerId}`, { fullName: 'Hacked' })).status, 403, 'cannot touch the owner');
    const restCashier = (await owner.get('/users')).find((u) => u.username === 'cashier1').id;
    assert.equal((await ba.call('PATCH', `/users/${restCashier}`, { fullName: 'X' })).status, 403, 'cannot touch another business');
    assert.equal((await ba.call('POST', '/admin/clean-start', { password: 'store-adm-12', confirm: 'DELETE' })).status, 403, 'owner-only actions stay owner-only');
    assert.equal((await ba.call('POST', '/payment-methods', { name: 'X' })).status, 403);
    // Old cashier accounts are Sales now; a restaurant Sales person cannot manage users.
    const users = await owner.get('/users');
    assert.ok(users.every((u) => Object.values(u.access).every((r) => r !== 'cashier')), 'cashier became Sales');
    const rc = client(); await rc.post('/auth/login', { username: 'cashier1', password: 'till-pass-7' });
    assert.equal((await rc.call('GET', '/users')).status, 403);
    const ns = client(); await ns.post('/auth/login', { username: 'newseller', password: 'seller-pass-10' });
    assert.ok((await ns.get('/bootstrap')).user.roles.store === 'staff');
  });

  await step('restaurant in Shillings: prices, takeaway (Safari) charges, cancelling orders and sales', async () => {
    await owner.post('/rates', { business: 'restaurant', rate: 10000 });
    const cat = (await owner.get('/product-categories?business=restaurant')).find((c) => c.name === 'Tea & coffee') ? 'Tea & coffee' : null;
    // A dish priced in Shillings: the dollar price follows at the rate.
    const plate = (await owner.post('/products', { business: 'restaurant', name: 'Bariis SLSH (Nafar)', kind: 'menu', salePrice: 0, priceSlsh: 45000 })).id;
    const tea = (await owner.post('/products', { business: 'restaurant', name: 'Shaah SLSH', kind: 'menu', category: cat ?? '', salePrice: 0, priceSlsh: 5000 })).id;
    let m = (await owner.get('/products?business=restaurant')).find((x) => x.id === plate);
    assert.deepEqual([m.price_slsh, m.sale_price], [45000, 450]);
    // Takeaway charges: made on first use, 2,000 and 1,000 SLSH, hidden from the menu, changeable.
    const sf = await owner.get('/restaurant/safari');
    assert.deepEqual([sf.food.price_slsh, sf.tea.price_slsh, sf.food.sale_price, sf.tea.sale_price], [2000, 1000, 20, 10]);
    // 2 plates + 1 tea, takeaway: 2 food boxes + 1 tea cup. Total 45,000×2 + 5,000 + 2,000×2 + 1,000 = 100,000 SLSH = $10.
    const order = await owner.post('/restaurant/orders', { items: [{ product: plate, qty: 2 }, { product: tea, qty: 1 }, { product: sf.food.id, qty: 2 }, { product: sf.tea.id, qty: 1 }], label: 'Takeaway' });
    const open = (await owner.get('/restaurant/orders')).find((o) => o.id === order.id);
    assert.deepEqual([open.total, open.total_slsh], [1000, 100000]);
    const paid = await owner.post(`/restaurant/orders/${order.id}/pay`, { date: today, payments: [{ method: 'cash', amount: 1000 }] });
    const sale = await owner.get(`/sales/${paid.id}`);
    assert.deepEqual(sale.items.map((i) => [i.name, i.qty, i.line_total]), [['Bariis SLSH (Nafar)', 2, 900], ['Shaah SLSH', 1, 50], ['Safari — food takeaway', 2, 40], ['Safari — tea takeaway', 1, 10]]);
    assert.equal(sale.total, 1000, 'takeaway charges are on the bill');
    // Charges changed in Settings apply to the next order.
    await owner.patch('/restaurant/safari', { food: 2500, tea: 1000 });
    assert.equal((await owner.get('/restaurant/safari')).food.price_slsh, 2500);
    assert.equal((await owner.call('PATCH', '/restaurant/safari', { food: 'abc' })).status, 400);
    // Cancelling an open order: nothing is sold; cancelling a paid sale: it leaves the sales and the money.
    const before = (await owner.get(`/tracking/profit?business=restaurant&from=${today}&to=${today}`)).totals.revenue;
    const o2 = await owner.post('/restaurant/orders', { items: [{ product: tea, qty: 3 }] });
    await owner.post(`/restaurant/orders/${o2.id}/cancel`, { reason: 'Customer left' });
    assert.ok(!(await owner.get('/restaurant/orders')).some((o) => o.id === o2.id));
    assert.equal((await owner.call('POST', `/restaurant/orders/${o2.id}/pay`, { date: today, payments: [{ method: 'cash', amount: 150 }] })).status, 409, 'a cancelled order cannot be paid');
    await owner.post(`/sales/${paid.id}/void`, { reason: 'Wrong order' });
    const after = (await owner.get(`/tracking/profit?business=restaurant&from=${today}&to=${today}`)).totals.revenue;
    assert.equal(after, before - 1000, 'the cancelled sale no longer counts');
    assert.equal((await owner.get(`/sales/${paid.id}`)).status, 'voided');
    // No rate: takeaway in Shillings cannot be charged.
    const rc = client(); await rc.post('/auth/login', { username: 'cashier1', password: 'till-pass-7' });
    assert.ok((await rc.get('/restaurant/safari')).food.id, 'sales staff see the charges');
  });

  await step('cost prices keep every digit typed (no cutting to 2 decimals)', async () => {
    const id = (await owner.post('/products', { business: 'store', name: 'Precise cost', kind: 'item', salePrice: 50, openingQty: 1000, openingCost: 31.676836383 })).id;
    let p = (await owner.get('/products?business=store')).find((x) => x.id === id);
    assert.equal(p.avg_cost, 31.676836383, 'kept exactly');
    assert.equal(p.stock_value, Math.round(1000 * 31.676836383), 'stock value from the precise cost');
    await owner.patch(`/products/${id}`, { costPrice: 29.123456789 });
    p = (await owner.get('/products?business=store')).find((x) => x.id === id);
    assert.equal(p.avg_cost, 29.123456789);
    const s = await owner.post('/sales', { business: 'store', items: [{ product: id, qty: 3 }], payments: [{ method: 'cash', amount: 150 }] });
    assert.equal((await owner.get(`/sales/${s.id}`)).items[0].unit_cost, 29.123456789, 'the sale counts the precise cost');
    const bulk = await owner.post('/products/bulk', { business: 'store', rows: [{ row: 1, name: 'Bulk precise', cost: 0.5432109876 * 100, price: 100, qty: 10 }] });
    assert.equal((await owner.get('/products?business=store')).find((x) => x.id === bulk.ids[0]).avg_cost, 54.32109876);
  });

  await step('WhatsApp debt reminders in every business: message, recorded reminders, permissions', async () => {
    const staff = { store: client(), restaurant: client(), fuel: client() };
    await staff.store.post('/auth/login', { username: 'storecash', password: 'store-pass-1' });
    await staff.restaurant.post('/auth/login', { username: 'cashier1', password: 'till-pass-7' });
    await staff.fuel.post('/auth/login', { username: 'pumpstaff', password: 'pump-pass-1' });
    for (const b of ['store', 'restaurant', 'fuel']) {
      const id = (await owner.post('/customers', { business: b, name: `Reminder ${b}`, phone: '063 4123456', openingDebt: 1250, openingDebtSlsh: 45000, debtNote: 'Notebook' })).id;
      const free = (await owner.post('/customers', { business: b, name: `Paid up ${b}`, phone: '0634000000' })).id;
      // Fuel station Sales do not see what customers owe, so they cannot send (or read) reminders; the Admin does.
      const seller = b === 'fuel' ? owner : staff[b];
      if (b === 'fuel') {
        assert.equal((await staff.fuel.call('GET', '/reminders/settings?business=fuel')).status, 403, 'fuel Sales: no reminder settings');
        assert.equal((await staff.fuel.call('POST', `/customers/${id}/remind`, { business: 'fuel', phone: '252634123456' })).status, 403, 'fuel Sales: no reminders');
      }
      // The usual message (Somali and English) until a manager changes it.
      const st = await seller.get(`/reminders/settings?business=${b}`);
      assert.ok(st.template.includes('{name}') && st.template.includes('{amount}') && st.isDefault, `${b}: default message`);
      assert.equal(st.country, '252');
      // The people who sell there send a reminder: recorded with what was owed then (both currencies).
      const r = await seller.post(`/customers/${id}/remind`, { business: b, phone: '252634123456' });
      assert.deepEqual([r.usd, r.slsh], [1250, 45000], `${b}: owed at the time`);
      await seller.post(`/customers/${id}/remind`, { business: b, phone: '252634123456' });
      const row = (await owner.get(`/customers?business=${b}`)).find((c) => c.id === id);
      assert.ok(row.last_reminded && row.reminders === 2, `${b}: last reminder shown on the list`);
      assert.equal((await owner.get(`/customers/${id}/reminders?business=${b}`)).length, 2);
      // A reminder changes no balance.
      assert.deepEqual([row.balance, row.balance_slsh], [1250, 45000], `${b}: balances unchanged`);
      // Nobody is reminded of nothing; a phone must look like a phone; not from another business.
      assert.equal((await owner.call('POST', `/customers/${free}/remind`, { business: b, phone: '252634000000' })).status, 400, `${b}: owes nothing`);
      assert.equal((await owner.call('POST', `/customers/${id}/remind`, { business: b, phone: '12' })).status, 400, `${b}: bad phone`);
      const other = b === 'store' ? 'restaurant' : 'store';
      assert.equal((await staff[b].call('POST', `/customers/${id}/remind`, { business: other, phone: '252634123456' })).status, 403, `${b}: not in another business`);
      // Sales staff cannot change the message; the owner can, and can go back to the usual wording.
      assert.equal((await staff[b].call('PATCH', '/reminders/settings', { business: b, template: 'Pay now {name}' })).status, 403, `${b}: staff cannot change the message`);
      await owner.patch('/reminders/settings', { business: b, template: 'Salaan {name}, {amount} — {business}' });
      assert.equal((await seller.get(`/reminders/settings?business=${b}`)).template, 'Salaan {name}, {amount} — {business}');
      await owner.patch('/reminders/settings', { business: b, template: '' });
      assert.ok((await owner.get(`/reminders/settings?business=${b}`)).isDefault, `${b}: back to the usual wording`);
    }
    assert.equal((await owner.call('PATCH', '/reminders/settings', { business: 'store', template: 'x', country: 'abcde' })).status, 400);
  });

  await step('restaurant Shillings are price × quantity (side by side with dollars, never converted back)', async () => {
    const day = '2026-01-02';
    await owner.post('/rates', { business: 'restaurant', rate: 8500, date: day });
    const p = (await owner.post('/products', { business: 'restaurant', name: 'Sambuuse SL', kind: 'menu', salePrice: 0, priceSlsh: 1500 })).id;
    const s = await owner.post('/sales', { business: 'restaurant', date: day, items: [{ product: p, qty: 3 }], payments: [{ method: 'cash', amount: 54 }] });
    const sale = await owner.get(`/sales/${s.id}`);
    assert.deepEqual([sale.items[0].unit_slsh, sale.items[0].line_slsh, sale.total_slsh], [1500, 4500, 4500], '3 × 1,500 = 4,500 SLSH (not 4,590 from $0.54)');
    assert.equal(sale.total, 54, 'dollars on their own: 3 × $0.18');
    // A discount typed in Shillings comes off the Shilling total as typed.
    const d = await owner.post('/sales', { business: 'restaurant', date: day, items: [{ product: p, qty: 2 }], discount: 6, discountSlsh: 500, payments: [{ method: 'cash', amount: 30 }] });
    assert.equal((await owner.get(`/sales/${d.id}`)).total_slsh, 2500);
    assert.ok((await owner.get(`/sales?business=restaurant&from=${day}&to=${day}`)).some((x) => x.id === s.id && x.total_slsh === 4500), 'listed with its Shilling total');
    // Store sales have no Shilling total.
    const st = (await owner.get('/sales?business=store')).find(Boolean);
    assert.ok(!st || st.total_slsh === null);
    // Cancelling with no reason typed still works (the screen sends "No reason given").
    await owner.post(`/sales/${s.id}/void`, { reason: 'No reason given' });
    assert.equal((await owner.get(`/sales/${s.id}`)).void_reason, 'No reason given');
  });

  await step('fuel station: cost and selling price both in Shillings (books in dollars at the rate)', async () => {
    await owner.post('/rates', { business: 'fuel', rate: 10000 });
    const it = (await owner.post('/fuel/items', { name: 'Gas SL', category: 'Fuel', unit: 'L', currency: 'SLSH', price: 12000, costSlsh: 9500, openingQty: 100 })).id;
    const get1 = async () => (await owner.get('/fuel/items')).find((i) => i.id === it);
    let x = await get1();
    assert.deepEqual([x.price, x.currency, x.cost_slsh, x.cost_price], [12000, 'SLSH', 9500, 95], '9,500 SLSH at 10,000 = 95 cents');
    // A new rate alone does not change the cost in the books: saving the same Shillings keeps it.
    await owner.post('/rates', { business: 'fuel', rate: 12000 });
    await owner.ok('PATCH', `/fuel/items/${it}`, { name: 'Gas SL', costSlsh: 9500, price: 13000, currency: 'SLSH' });
    x = await get1();
    assert.deepEqual([x.price, x.cost_slsh, x.cost_price], [13000, 9500, 95]);
    // Receiving 100 L at 10,500 SLSH: Shilling cost averages to 10,000; dollars at today's rate (87.5 cents).
    const methods = await owner.get('/payment-methods').catch(() => null);
    const method = (methods ?? []).find?.((m) => m.active)?.id ?? 'cash';
    await owner.post(`/fuel/items/${it}/stock`, { type: 'received', qty: 100, unitCostSlsh: 10500, method });
    x = await get1();
    assert.equal(x.cost_slsh, 10000);
    assert.ok(Math.abs(x.cost_price - (95 + 87.5) / 2) < 1e-6, `average cost in cents: ${x.cost_price}`);
    const log = await owner.get(`/fuel/items/${it}/log`);
    assert.equal(log.find((l) => l.type === 'received' && l.unit_cost_slsh === 10500)?.value, 8750, '100 × 87.5 cents');
    assert.equal((await owner.call('POST', '/fuel/items', { name: 'Bad SL', price: 100, currency: 'SLSH', costSlsh: -1 })).status, 400);
  });

  await step('Admin-set shifts in the restaurant, typed customer names at the till, fuel Sales see no customer money', async () => {
    const cash = client(), pump = client();
    await cash.post('/auth/login', { username: 'cashier1', password: 'till-pass-7' });
    await pump.post('/auth/login', { username: 'pumpstaff', password: 'pump-pass-1' });
    // Shifts: none until the Admin sets them; any number, any hours; Sales cannot change them.
    assert.deepEqual((await owner.get('/shift-times?business=restaurant')).times, [], 'restaurant starts with no set shifts');
    assert.equal((await cash.call('POST', '/shift-times', { business: 'restaurant', times: [] })).status, 403, 'Sales cannot set shifts');
    assert.equal((await pump.call('POST', '/shift-times', { business: 'fuel', times: [] })).status, 403);
    assert.equal((await owner.call('POST', '/shift-times', { business: 'store', times: [] })).status, 400, 'no shifts in the store');
    const two = [{ name: 'Day', start: '06:00', end: '18:00' }, { name: 'Night', start: '18:00', end: '06:00' }];
    await owner.post('/shift-times', { business: 'restaurant', times: two });
    assert.deepEqual((await cash.get('/shift-times?business=restaurant')).times, two);
    const sched = (await cash.get('/shifts/mine?business=restaurant')).schedule;
    assert.ok(['Day', 'Night'].includes(sched.now), 'the shift now is known');
    // A typed name at the till: unpaid → a debt under that name (found again next time, any letter case).
    const o = await cash.post('/restaurant/orders', { items: [{ product: tea, qty: 2 }], pay: { customerName: 'Hodan Till', payments: [] } });
    assert.ok(o.sale);
    await cash.post('/restaurant/orders', { items: [{ product: tea, qty: 1 }], pay: { customerName: '  hodan till ', payments: [] } });
    const hodan = (await owner.get('/customers?business=restaurant')).filter((c) => c.name === 'Hodan Till');
    assert.equal(hodan.length, 1, 'one customer, not two');
    assert.equal(hodan[0].balance, 150, 'both debts on the same name');
    assert.equal((await cash.call('POST', '/restaurant/orders', { items: [{ product: tea, qty: 1 }], pay: { payments: [] } })).status, 400, 'a debt needs a name');
    const paidNoName = await cash.post('/restaurant/orders', { items: [{ product: tea, qty: 1 }], pay: { payments: [{ method: 'cash', amount: 50 }] } });
    assert.ok(paidNoName.sale, 'paid at once: no name needed');
    // Closing records which shift it was.
    const mine = await cash.get('/shifts/mine?business=restaurant');
    const counted = Object.fromEntries(mine.lines.map((l) => [l.method_id, l.expected]));
    const closed = await cash.post('/shifts/close', { business: 'restaurant', counted, handedTo: (await owner.get('/bootstrap')).user.id });
    assert.ok(['Day', 'Night'].includes((await cash.get(`/shifts/${closed.id}`)).shift_name), 'the slip names the shift');
    await owner.post('/shift-times', { business: 'restaurant', times: [] });
    // Fuel Sales: customers listed by name to take payments, but no balances or statements.
    const fid = (await owner.post('/customers', { business: 'fuel', name: 'Fuel Debtor', openingDebt: 900 })).id;
    const row = (await pump.get('/customers?business=fuel')).find((c) => c.id === fid);
    assert.ok(row && row.money_hidden && row.balance === null && row.balance_slsh === null, 'no balance shown');
    assert.equal((await pump.call('GET', `/customers/${fid}/statement?business=fuel`)).status, 404, 'no statement (not shown at all)');
    assert.equal((await pump.call('GET', '/fuel/items')).status, 200);
    assert.equal((await owner.get('/customers?business=fuel')).find((c) => c.id === fid).balance, 900, 'the Admin still sees it');
  });

  await step('restaurant expenses keep the Shillings as typed (not converted back from rounded dollars)', async () => {
    const day = '2026-01-03';
    await owner.post('/rates', { business: 'restaurant', rate: 8500, date: day });
    const cash = client();
    await cash.post('/auth/login', { username: 'cashier1', password: 'till-pass-7' });
    const typed = [20000, 500, 40];
    const r = await owner.post('/expenses/batch', { business: 'restaurant', date: day, items: typed.map((n) => ({ category: 'Water', amountSlsh: n, method: 'cash' })) });
    const list = await owner.get(`/expenses?business=restaurant&from=${day}&to=${day}`);
    const mine = r.ids.map((id) => list.find((e) => e.id === id));
    assert.deepEqual(mine.map((e) => e.amount_slsh), typed, 'Shillings exactly as typed');
    assert.deepEqual(mine.map((e) => e.amount), [235, 6, 1], 'the books: dollars at that day\'s rate, a small bill at least 1 cent');
    // A later rate does not change what was spent in Shillings.
    await owner.post('/rates', { business: 'restaurant', rate: 9000, date: '2026-01-04' });
    const later = await owner.get(`/expenses?business=restaurant&from=${day}&to=${day}`);
    assert.deepEqual(r.ids.map((id) => later.find((e) => e.id === id).amount_slsh), typed);
    assert.equal((await owner.call('POST', '/expenses', { business: 'restaurant', date: day, category: 'Water', amountSlsh: '12.5', method: 'cash' })).status, 400, 'whole Shillings');
    // Dollars still work, and the other businesses are unchanged.
    const usd = await owner.post('/expenses', { business: 'store', category: 'Rent', amount: 1500, method: 'cash' });
    assert.equal((await owner.get('/expenses?business=store')).find((e) => e.id === usd.id).amount_slsh, null);
    for (const id of r.ids) await owner.post(`/expenses/${id}/void`, { reason: 'test' });
  });

  await step('Super Admin: own name and username, one admin login per department', async () => {
    const boss = client();
    await owner.post('/users', { fullName: 'Temp Owner', username: 'tempowner', password: 'Temp-owner-77', owner: true });
    await boss.post('/auth/login', { username: 'tempowner', password: 'Temp-owner-77' });
    const me = (await boss.get('/bootstrap')).user;
    // Own name and username: signs in with the new one, the old one no longer works.
    await boss.patch(`/users/${me.id}`, { fullName: 'Cabdi Owner', username: 'cabdi.owner' });
    assert.deepEqual([(await boss.get('/bootstrap')).user.full_name, (await boss.get('/bootstrap')).user.username], ['Cabdi Owner', 'cabdi.owner'], 'still signed in, new name');
    assert.equal((await client().call('POST', '/auth/login', { username: 'tempowner', password: 'Temp-owner-77' })).status, 401);
    const again = client();
    await again.post('/auth/login', { username: 'cabdi.owner', password: 'Temp-owner-77' });
    assert.equal((await boss.call('PATCH', `/users/${me.id}`, { username: 'owner' })).status, 409, 'a taken username');
    assert.equal((await boss.call('PATCH', `/users/${me.id}`, { username: 'OWNER' })).status, 409, 'any letter case');
    assert.equal((await boss.call('PATCH', `/users/${me.id}`, { username: 'a b' })).status, 400);
    // One admin per department, each opening only its department.
    const ids = {};
    for (const b of ['restaurant', 'fuel', 'store']) {
      ids[b] = (await boss.post('/users', { fullName: `${b} admin`, username: `${b}.admin`, password: `${b}-Admin-91`, access: { [b]: 'manager' } })).id;
      const a = client();
      await a.post('/auth/login', { username: `${b}.admin`, password: `${b}-Admin-91` });
      const u = (await a.get('/bootstrap')).user;
      assert.deepEqual(u.businesses, [b], `${b}: only its own department`);
      assert.equal((await a.call('GET', '/users')).status, 200, `${b}: manages its sales team`);
    }
    // The Super Admin renames a department admin's login; the department admin cannot rename anyone.
    await boss.patch(`/users/${ids.fuel}`, { username: 'kaalinta.admin', fullName: 'Kaalinta Admin', password: 'Kaalinta-Admin-5' });
    const k = client();
    await k.post('/auth/login', { username: 'kaalinta.admin', password: 'Kaalinta-Admin-5' });
    const pumpId = (await owner.get('/users')).find((u) => u.username === 'pumpstaff').id;
    assert.equal((await k.call('PATCH', `/users/${pumpId}`, { username: 'renamed' })).status, 403, 'only the Super Admin changes usernames');
    assert.equal((await k.call('PATCH', `/users/${me.id}`, { fullName: 'x' })).status, 403, 'nor touches the owner');
    for (const id of Object.values(ids)) await boss.patch(`/users/${id}`, { active: false });
    await owner.patch(`/users/${me.id}`, { owner: false, access: { store: 'staff' }, active: false });
  });

  await step('employee accounts: advances, lost money, forgotten debts, reversal, monthly salary paid and a fresh month', async () => {
    const users = await owner.get('/users');
    const cashierId = users.find((u) => u.username === 'cashier1').id;
    const rmgrId = users.find((u) => u.username === 'rmgr').id;
    const mgr = client(), cash = client();
    await mgr.post('/auth/login', { username: 'rmgr', password: 'mgr-key-55' });
    await cash.post('/auth/login', { username: 'cashier1', password: 'till-pass-7' });
    const month = today.slice(0, 7);
    const rate = (await owner.get('/rates?business=restaurant')).current.rate;
    const acct = async (id) => (await owner.get(`/employees/${id}`)).month;

    // Employees: a salary in dollars or Shillings, optionally linked to their login.
    const hodan = (await mgr.post('/employees', { business: 'restaurant', name: 'Hodan', job: 'Cashier', salary: 15000, currency: 'USD', user: cashierId })).id;
    const cali = (await owner.post('/employees', { business: 'restaurant', name: 'Cali', job: 'Cook', salary: 3000000, currency: 'SLSH' })).id;
    const boss = (await owner.post('/employees', { business: 'restaurant', name: 'Rest Manager', salary: 40000, user: rmgrId })).id;
    assert.equal((await owner.call('POST', '/employees', { business: 'restaurant', name: 'Twice', user: cashierId })).status, 409, 'one account per login');
    assert.equal((await cash.call('GET', '/employees?business=restaurant')).status, 403, 'Sales do not see employee accounts');
    assert.equal((await cash.call('POST', `/employees/${hodan}/entries`, { kind: 'loss', amount: 100, currency: 'USD', note: 'x' })).status, 403);

    // Lost money (needs a note), an advance from the till (an expense in the books), a loss typed in Shillings.
    assert.equal((await mgr.call('POST', `/employees/${hodan}/entries`, { kind: 'loss', amount: 2000, currency: 'USD' })).status, 400, 'say what happened');
    const lost20 = (await mgr.post(`/employees/${hodan}/entries`, { kind: 'loss', amount: 2000, currency: 'USD', note: 'Short at closing' })).id;
    const adv = await mgr.post(`/employees/${hodan}/entries`, { kind: 'advance', amount: 3000, currency: 'USD', method: 'cash', note: 'School fees' });
    const exp = (await owner.get('/expenses?business=restaurant')).find((x) => x.category === 'Salary advance' && x.amount === 3000);
    assert.ok(exp && exp.employee_id === hodan, 'the advance is an expense, linked to the employee');
    assert.equal((await owner.call('POST', `/expenses/${exp.id}/void`, { reason: 'x' })).status, 400, 'cancelled from the employee account only');
    const big = await mgr.post(`/employees/${hodan}/entries`, { kind: 'loss', amount: 300000, currency: 'SLSH', note: 'Cannot say where it went' });
    assert.equal(big.amount, Math.round(300000 / rate * 100), '300,000 SLSH kept in her salary currency at the day\'s rate');
    let m = await acct(hodan);
    assert.deepEqual([m.advances, m.losses, m.deductions, m.net], [3000, 2000 + big.amount, 5000 + big.amount, 15000 - 5000 - big.amount]);

    // She remembers: the 300,000 went to a customer on credit → reversed, and it becomes that customer's debt.
    const ahmed = (await owner.post('/customers', { business: 'restaurant', name: 'Ahmed Credit' })).id;
    assert.equal((await mgr.call('POST', `/employee-entries/${big.id}/reverse`, {})).status, 400, 'a reason is needed');
    const rv = await mgr.post(`/employee-entries/${big.id}/reverse`, { reason: 'Given to Ahmed on credit', customer: ahmed });
    assert.ok(rv.debt && !rv.credit);
    assert.equal((await owner.get('/customers?business=restaurant')).find((c) => c.id === ahmed).balance_slsh, 300000, 'now Ahmed owes it');
    assert.equal((await mgr.call('POST', `/employee-entries/${big.id}/reverse`, { reason: 'again' })).status, 409);
    m = await acct(hodan);
    assert.deepEqual([m.deductions, m.net], [5000, 10000], 'Net = $150 − $20 lost − $30 advance');
    const h = await owner.get(`/employees/${hodan}`);
    assert.equal(h.entries.find((x) => x.id === big.id).status, 'reversed', 'kept in the history, marked reversed');

    // A Branch Admin does not handle their own account.
    assert.equal((await mgr.call('POST', `/employees/${boss}/entries`, { kind: 'charge', amount: 100, currency: 'USD' })).status, 403);
    assert.equal((await mgr.call('POST', `/employees/${boss}/pay`, { month, method: 'cash' })).status, 403);

    // Salary PAID: $100 paid (a Salaries expense), the deductions final, a fresh month at zero.
    const paid = await mgr.post(`/employees/${hodan}/pay`, { month, method: 'cash' });
    assert.deepEqual([paid.salary, paid.deducted, paid.net, paid.carried], [15000, 5000, 10000, 0]);
    assert.ok((await owner.get('/expenses?business=restaurant')).some((x) => x.category === 'Salaries' && x.amount === 10000 && x.employee_id === hodan));
    assert.equal((await mgr.call('POST', `/employees/${hodan}/pay`, { month, method: 'cash' })).status, 409, 'once per month');
    m = await acct(hodan);
    assert.deepEqual([m.deductions, m.net], [0, 15000], 'the new month starts from zero');
    const listed = (await owner.get('/employees?business=restaurant')).find((x) => x.id === hodan);
    assert.equal(listed.last_paid_month, month);
    assert.equal((await owner.get(`/employees/${hodan}`)).entries.filter((x) => x.paid_month === month).length, 2, 'the month\'s records (lost $20, advance) stay, under the month they were paid');
    assert.equal((await mgr.call('POST', `/employee-entries/${adv.id}/reverse`, { reason: 'x' })).status, 400, 'an advance already deducted cannot be reversed');

    // The $20 turns out to be accounted for after the salary was paid: given back in the next salary.
    const back = await mgr.post(`/employee-entries/${lost20}/reverse`, { reason: 'Found in the drawer' });
    assert.ok(back.credit);
    m = await acct(hodan);
    assert.deepEqual([m.credits, m.net], [-2000, 17000], 'next salary: $150 + $20 given back');

    // Cancelled by mistake: the payment stays as cancelled, the month is open again, nothing is counted twice.
    const pays = (await owner.get(`/employees/${hodan}`)).payments;
    await mgr.post(`/salary-payments/${pays[0].id}/cancel`, { reason: 'Paid the wrong person' });
    m = await acct(hodan);
    assert.deepEqual([m.advances, m.losses, m.credits, m.net], [3000, 0, 0, 12000], 'advance still owed; the $20 not deducted and not given back');
    assert.ok(!(await owner.get('/expenses?business=restaurant')).some((x) => x.category === 'Salaries' && x.status === 'completed' && x.employee_id === hodan), 'the salary expense is cancelled');
    assert.equal((await owner.get(`/employees/${hodan}`)).payments[0].status, 'cancelled');
    await mgr.post(`/employees/${hodan}/pay`, { month, method: 'cash' });

    // Owed more than the salary: the rest moves to next month. Nothing to pay: no money moves.
    await owner.post(`/employees/${cali}/entries`, { kind: 'unrecorded_debt', amount: 3500000, currency: 'SLSH', customerName: 'Unknown table 4' });
    const c = await owner.post(`/employees/${cali}/pay`, { month });
    assert.deepEqual([c.net, c.deducted, c.carried], [0, 3000000, 500000]);
    m = await acct(cali);
    assert.deepEqual([m.carried_in, m.net], [500000, 2500000], 'next month starts with the 500,000 carried');
    const all = await owner.get(`/salary-payments?business=restaurant&from=${month}&to=${month}`);
    assert.ok(all.some((p) => p.employee_name === 'Cali' && p.carried === 500000) && all.some((p) => p.employee_name === 'Hodan' && p.status === 'paid'));
    // A restaurant shift that closed short: charged to the person in one step, once.
    const teaId = (await owner.get('/products?business=restaurant')).find((x) => x.name === 'Tea').id;
    await cash.post('/sales', { business: 'restaurant', items: [{ product: teaId, qty: 2 }], payments: [{ method: 'cash', amount: 100 }] });
    const mine = await cash.get('/shifts/mine?business=restaurant');
    const counted = Object.fromEntries(mine.lines.map((l) => [l.method_id, l.method_id === 'cash' ? l.expected - 40 : l.expected]));
    await cash.post('/shifts/close', { business: 'restaurant', counted, explanation: 'Do not know', handedTo: rmgrId });
    const sc = hodan;
    const short = (await owner.get(`/employees/${sc}`)).shortages;
    assert.ok(short.length && short[0].total_difference < 0, 'her short closing is offered');
    await owner.post(`/employees/${sc}/entries`, { kind: 'loss', amount: -short[0].total_difference, currency: 'USD', shiftClosing: short[0].id });
    assert.ok(!(await owner.get(`/employees/${sc}`)).shortages.some((x) => x.id === short[0].id), 'not offered again');
    assert.equal((await owner.call('POST', `/employees/${sc}/entries`, { kind: 'loss', amount: 10, currency: 'USD', shiftClosing: short[0].id })).status, 409, 'charged once');
    assert.equal((await owner.call('POST', `/employees/${cali}/entries`, { kind: 'loss', amount: 10, currency: 'USD', shiftClosing: short[0].id })).status, 400, 'only to the person who closed it');
    // Store and fuel station: the same accounts.
    const st = (await owner.post('/employees', { business: 'store', name: 'Store helper', salary: 12000 })).id;
    await owner.post(`/employees/${st}/entries`, { kind: 'loss', amount: 1500, currency: 'USD', note: 'Till short' });
    assert.equal((await owner.post(`/employees/${st}/pay`, { month, method: 'cash' })).net, 10500);
    const sCash = client();
    await sCash.post('/auth/login', { username: 'storecash', password: 'store-pass-1' });
    assert.equal((await sCash.call('GET', `/employees/${st}`)).status, 403);
    assert.equal((await mgr.call('GET', `/employees/${st}`)).status, 403, 'a restaurant admin does not see store employees');
    // History is never deleted.
    await stopServer();
    assert.throws(() => sql('DELETE FROM employee_entries'));
    assert.throws(() => sql('DELETE FROM salary_payments'));
    server = startServer();
    await waitUp();
  });

  await step('shift reports: products sold per shift only, kept after closing, Products report, fuel shifts, printing data', async () => {
    const ownerId = (await owner.get('/bootstrap')).user.id;
    const shaah = (await owner.post('/products', { business: 'restaurant', name: 'Shaah', kind: 'menu', salePrice: 50 })).id;
    const beer = (await owner.post('/products', { business: 'restaurant', name: 'Beer adhi', kind: 'menu', salePrice: 100 })).id;
    await owner.post('/users', { fullName: 'Prod Cashier', username: 'prodcash', password: 'prod-pass-11', access: { restaurant: 'cashier' } });
    await owner.post('/users', { fullName: 'Other Cashier', username: 'prodcash2', password: 'prod-pass-22', access: { restaurant: 'cashier' } });
    const a = client(), b = client();
    await a.post('/auth/login', { username: 'prodcash', password: 'prod-pass-11' });
    await b.post('/auth/login', { username: 'prodcash2', password: 'prod-pass-22' });
    const aId = (await a.get('/bootstrap')).user.id;
    const closeAll = async (c) => {
      const m = await c.get('/shifts/mine?business=restaurant');
      return c.post('/shifts/close', { business: 'restaurant', counted: Object.fromEntries(m.lines.map((l) => [l.method_id, l.expected])), handedTo: ownerId });
    };
    const view = (items) => items.map((i) => [i.name, i.qty, i.total]);

    // Shift 1: Shaah ×3 (one sale of 2, one of 1) and Beer ×2. Another cashier sells at the same time: not in this shift.
    const s1 = await a.post('/sales', { business: 'restaurant', items: [{ product: shaah, qty: 2 }, { product: beer, qty: 2 }], payments: [{ method: 'cash', amount: 300 }] });
    await a.post('/sales', { business: 'restaurant', items: [{ product: shaah, qty: 1 }], payments: [{ method: 'zaad', amount: 50 }] });
    await b.post('/sales', { business: 'restaurant', items: [{ product: shaah, qty: 7 }], payments: [{ method: 'cash', amount: 350 }] });
    const live = await a.get('/shifts/mine?business=restaurant');
    assert.deepEqual(view(live.items), [['Shaah', 3, 150], ['Beer adhi', 2, 200]], 'the open shift lists only its own sales');
    assert.equal(live.items.find((i) => i.name === 'Shaah').sales, 2, 'in two sales');
    const c1 = await closeAll(a);
    const r1 = await a.get(`/shifts/${c1.id}`);
    assert.deepEqual(view(r1.items), [['Shaah', 3, 150], ['Beer adhi', 2, 200]], 'the closing keeps the products');
    assert.equal(r1.items.reduce((t, i) => t + i.total, 0), r1.sales_total, 'products add up to the shift sales');
    assert.deepEqual((await a.get('/shifts/mine?business=restaurant')).items, [], 'the next shift starts with nothing sold');

    // Shift 2: Beer ×4, Shaah ×1. A return on shift 1's sale afterwards does not change shift 1's report.
    await a.post('/sales', { business: 'restaurant', items: [{ product: beer, qty: 4 }, { product: shaah, qty: 1 }], payments: [{ method: 'cash', amount: 450 }] });
    await owner.post(`/sales/${s1.id}/return`, { items: [{ saleItem: (await owner.get(`/sales/${s1.id}`)).items.find((i) => i.product_id === shaah).id, qty: 1 }], refundMethod: 'cash', reason: 'Spilled' });
    const c2 = await closeAll(a);
    assert.deepEqual(view((await a.get(`/shifts/${c2.id}`)).items), [['Beer adhi', 4, 400], ['Shaah', 1, 50]], 'shift 2 only');
    assert.deepEqual(view((await owner.get(`/shifts/${c1.id}`)).items), [['Shaah', 3, 150], ['Beer adhi', 2, 200]], 'shift 1 kept as it was closed');

    // Products report over closed shifts (Admin only): one cashier, all shift names; a reopened closing drops out.
    const rep = async () => (await owner.get(`/shifts/products?business=restaurant&from=${today}&to=${today}&user=${aId}`));
    let p = await rep();
    assert.deepEqual([p.shifts, p.items.map((i) => [i.name, i.qty, i.total, i.shifts])], [2, [['Beer adhi', 6, 600, 2], ['Shaah', 4, 200, 2]]]);
    assert.deepEqual((await owner.get(`/shifts/products?business=restaurant&from=${today}&to=${today}&user=${aId}&shift=-`)).items.length, 2, 'shifts without a name');
    assert.equal((await owner.get(`/shifts/products?business=restaurant&from=${today}&to=${today}&user=${aId}&shift=Nope`)).items.length, 0);
    assert.ok(p.people.some((x) => x.id === aId));
    assert.equal((await a.call('GET', '/shifts/products?business=restaurant')).status, 403, 'Sales do not see the report');
    assert.equal((await b.call('GET', `/shifts/${c1.id}`)).status, 403, 'nor another cashier\'s shift');
    await owner.post(`/shifts/${c2.id}/reopen`, { reason: 'Recount' });
    p = await rep();
    assert.deepEqual(p.items.map((i) => [i.name, i.qty]), [['Shaah', 3], ['Beer adhi', 2]], 'the reopened shift is left out');
    assert.equal((await owner.get(`/shifts/${c2.id}`)).items.length, 2, 'its report is still kept');
    assert.deepEqual(view((await a.get('/shifts/mine?business=restaurant')).items), [['Beer adhi', 4, 400], ['Shaah', 1, 50]], 'back in the open shift');
    await closeAll(a);
    p = await rep();
    assert.deepEqual(p.items.map((i) => [i.name, i.qty]), [['Beer adhi', 6], ['Shaah', 4]]);
    await closeAll(b);

    // Fuel: each shift's products from its own sales; a cancelled sale is left out; Sales see quantities, not money.
    await owner.post('/users', { fullName: 'Prod Pump', username: 'prodpump', password: 'pump-prod-33', access: { fuel: 'cashier' } });
    const f = client();
    await f.post('/auth/login', { username: 'prodpump', password: 'pump-prod-33' });
    const petrol = (await owner.post('/fuel/items', { name: 'Petrol P', category: 'Fuel', unit: 'L', currency: 'USD', price: 110, openingQty: 500 })).id;
    const gas = (await owner.get('/fuel/items')).find((i) => i.name === 'Gas SL');
    const sh = await f.post('/fuel/open', {});
    await f.post('/fuel/sales', { item: petrol, qty: 10, method: 'cash' });
    await f.post('/fuel/sales', { item: petrol, qty: 5, method: 'cash' });
    const wrong = await f.post('/fuel/sales', { item: petrol, qty: 3, method: 'cash' });
    await f.post('/fuel/sales', { item: gas.id, qty: 2, method: 'cash' });
    await owner.post(`/fuel/sales/${wrong.id}/void`, { reason: 'Typed twice' });
    const cur = await f.get('/fuel/current');
    assert.deepEqual(cur.items.map((i) => [i.name, i.qty, i.unit, i.total, i.total_slsh]), [['Petrol P', 15, 'L', null, null], ['Gas SL', 2, 'L', null, null]], 'Sales: quantities only');
    await f.post('/fuel/close', {});
    const fs = await owner.get(`/fuel/sessions/${sh.id}`);
    const fi = Object.fromEntries(fs.items.map((i) => [i.name, i]));
    assert.deepEqual([fi['Petrol P'].qty, fi['Petrol P'].total, fi['Petrol P'].sales, fi['Petrol P'].total_slsh], [15, 1650, 2, null]);
    assert.deepEqual([fi['Gas SL'].qty, fi['Gas SL'].total_slsh], [2, gas.price * 2], 'Shilling items keep their Shillings');
    assert.equal(fs.items.reduce((t, i) => t + i.total, 0), fs.sold, 'products add up to what the shift collected');
    const mineF = await f.get(`/fuel/sessions/${sh.id}`);
    assert.ok(mineF.items.length === 2 && mineF.items.every((i) => i.total === null && i.total_slsh === null), 'the salesman\'s own report has no money');
  });

  await step('more than 100 open orders, a big cart and a broad search still work (the database allows 100 values per query)', async () => {
    const p = (await owner.post('/products', { business: 'restaurant', name: 'Shaah 101', kind: 'menu', salePrice: 50 })).id;
    const before = (await owner.get('/restaurant/orders')).length;
    for (let i = 0; i < 105; i++) await owner.post('/restaurant/orders', { items: [{ product: p, qty: 1 }], label: `Q${i}` });
    const open = await owner.get('/restaurant/orders');
    assert.equal(open.length, before + 105, 'all open orders listed');
    assert.ok(open.every((o) => o.items.length > 0), 'each with its items');
    // A cart with 120 different menu items is looked up in parts.
    const many = [];
    for (let i = 0; i < 120; i++) many.push((await owner.post('/products', { business: 'restaurant', name: `Big cart ${i}`, kind: 'menu', salePrice: 10 })).id);
    const big = await owner.post('/restaurant/orders', { items: many.map((id) => ({ product: id, qty: 1 })), label: 'Big' });
    assert.ok(big.id);
    for (const o of await owner.get('/restaurant/orders')) await owner.post(`/restaurant/orders/${o.id}/cancel`, { reason: 'test' });
    assert.equal((await owner.get('/restaurant/orders')).length, 0);
  });

  await step('database integrity: every journal entry balances, nothing deleted, audit kept', async () => {
    assert.deepEqual(sql('SELECT entry_id, SUM(amount) s FROM journal_lines GROUP BY entry_id HAVING s <> 0'), []);
    // Profit-tracking summaries (kept by triggers) agree with the sale records they summarise.
    assert.deepEqual(sql(`SELECT d.business_id, d.entry_date, d.product_id FROM item_daily d LEFT JOIN (
        SELECT s.business_id b, s.entry_date e, si.product_id p, SUM(si.qty - si.returned_qty) q,
               SUM(si.line_total * (1.0 - si.returned_qty / si.qty) * (CASE WHEN s.subtotal > 0 THEN s.total * 1.0 / s.subtotal ELSE 0 END)) r,
               SUM((si.qty - si.returned_qty) * si.unit_cost) c, COUNT(*) n
        FROM sale_items si JOIN sales s ON s.id = si.sale_id WHERE s.status = 'completed' GROUP BY 1, 2, 3) x
        ON x.b = d.business_id AND x.e = d.entry_date AND x.p = d.product_id
      WHERE ABS(d.qty - COALESCE(x.q, 0)) > 0.0005 OR ABS(d.revenue - COALESCE(x.r, 0)) > 0.01 OR ABS(d.cost - COALESCE(x.c, 0)) > 0.01 OR d.lines <> COALESCE(x.n, 0)`), [], 'item_daily = sale lines');
    assert.deepEqual(sql(`SELECT s.business_id, s.entry_date FROM sales s WHERE s.status = 'completed' GROUP BY 1, 2
      HAVING COUNT(*) <> COALESCE((SELECT count FROM sales_daily d WHERE d.business_id = s.business_id AND d.entry_date = s.entry_date), 0)`), [], 'sales_daily = sales');
    assert.deepEqual(sql(`SELECT * FROM sales_daily d WHERE count <> (SELECT COUNT(*) FROM sales s WHERE s.business_id = d.business_id AND s.entry_date = d.entry_date AND s.status = 'completed')`), []);
    assert.deepEqual(sql(`SELECT p.id FROM products p WHERE p.kind <> 'fuel' AND ABS(p.stock_qty - (SELECT COALESCE(SUM(qty),0) FROM stock_movements m WHERE m.product_id = p.id)) > 0.001`), []);
    assert.deepEqual(sql(`SELECT t.id FROM fuel_tanks t WHERE ABS(t.stock_qty - (SELECT COALESCE(SUM(qty),0) FROM stock_movements m WHERE m.tank_id = t.id)) > 0.001`), []);
    const inv = sql(`SELECT business_id, SUM(amount) v FROM journal_lines WHERE account = 'inventory' GROUP BY business_id`);
    const stock = sql(`SELECT business_id, ROUND(SUM(v)) v FROM (SELECT business_id, stock_qty * avg_cost AS v FROM products
      UNION ALL SELECT business_id, stock_qty * cost_price FROM fuel_items) GROUP BY business_id`);
    for (const r of inv) assert.ok(Math.abs(r.v - stock.find((s) => s.business_id === r.business_id).v) <= 2, `inventory ledger matches stock for ${r.business_id}: ${r.v} vs ${stock.find((s) => s.business_id === r.business_id).v}`);
    assert.equal(sql(`SELECT SUM(amount) s FROM journal_lines WHERE account = 'transfer'`)[0].s ?? 0, 0);
    // The summary tables the screens read must match the full journal exactly.
    assert.deepEqual(sql(`SELECT * FROM (SELECT business_id, account, COALESCE(method_id,'') m, COALESCE(customer_id,'') c, COALESCE(supplier_id,'') s, SUM(amount) v
        FROM journal_lines GROUP BY 1,2,3,4,5) j FULL OUTER JOIN account_balances b USING (business_id, account)
        WHERE b.method_id = j.m AND b.customer_id = j.c AND b.supplier_id = j.s AND b.balance <> j.v`), [], 'account_balances = journal');
    assert.equal(sql(`SELECT COUNT(*) n FROM account_balances`)[0].n,
      sql(`SELECT COUNT(*) n FROM (SELECT 1 FROM journal_lines GROUP BY business_id, account, COALESCE(method_id,''), COALESCE(customer_id,''), COALESCE(supplier_id,''))`)[0].n);
    assert.deepEqual(sql(`SELECT j.* FROM (SELECT business_id, entry_date, account, entry_type, COALESCE(method_id,'') m, COALESCE(category,'') c,
        SUM(CASE WHEN amount > 0 THEN amount ELSE 0 END) d, SUM(CASE WHEN amount < 0 THEN -amount ELSE 0 END) k FROM journal_lines GROUP BY 1,2,3,4,5,6) j
        LEFT JOIN daily_totals t ON t.business_id = j.business_id AND t.entry_date = j.entry_date AND t.account = j.account AND t.entry_type = j.entry_type
          AND t.method_id = j.m AND t.category = j.c
        WHERE t.debit IS NOT j.d OR t.credit IS NOT j.k`), [], 'daily_totals = journal');
    assert.equal(sql(`SELECT COUNT(*) n FROM daily_totals`)[0].n,
      sql(`SELECT COUNT(*) n FROM (SELECT 1 FROM journal_lines GROUP BY business_id, entry_date, account, entry_type, COALESCE(method_id,''), COALESCE(category,''))`)[0].n);
    let blocked = false;
    try { sql('DELETE FROM journal_lines'); } catch { blocked = true; }
    assert.ok(blocked, 'journal is append-only');
    assert.deepEqual(sql(`SELECT i.id FROM fuel_items i WHERE ABS(i.stock_qty - (SELECT COALESCE(SUM(qty), 0) FROM fuel_stock_log l WHERE l.item_id = i.id)) > 0.001`), [], 'fuel stock = its log');
    assert.ok(sql('SELECT COUNT(*) n FROM audit_log')[0].n > 20);
    assert.match(wrangler('d1', 'migrations', 'list', 'meecaad', '--local', '--persist-to', persist), /No migrations to apply/, 'auto-setup is recorded for wrangler');
  });

  await step('clean start: scripts/wipe-test-data.sql clears all activity, keeps the setup, the books start empty and stay append-only', async () => {
    const count = (t) => sql(`SELECT COUNT(*) AS n FROM ${t}`)[0].n;
    const kept = ['users', 'user_businesses', 'businesses', 'payment_methods', 'app_settings', 'expense_categories', 'restaurant_tables', 'exchange_rates'];
    const before = Object.fromEntries(kept.map((t) => [t, count(t)]));
    const wiped = ['journal_lines', 'journal_entries', 'account_balances', 'daily_totals', 'item_daily', 'sales_daily', 'sale_return_items', 'sale_returns', 'sale_payments',
      'order_sales', 'sale_items', 'open_order_items', 'open_orders', 'sales', 'purchase_items', 'purchases', 'expenses', 'money_movements', 'customer_debts', 'slsh_entries', 'daily_closing_lines',
      'daily_closings', 'shift_closing_items', 'shift_closing_lines', 'shift_closings', 'period_locks', 'duty_sales', 'duty_shifts', 'fuel_sales', 'fuel_sessions', 'fuel_shift_payments',
      'fuel_shift_readings', 'fuel_shifts', 'tank_dips', 'fuel_stock_log', 'fuel_items', 'fuel_pumps', 'fuel_tanks', 'stock_movements', 'price_changes',
      'product_images', 'products', 'customer_businesses', 'customers', 'supplier_businesses', 'suppliers', 'idempotency_keys', 'login_attempts'];
    assert.ok(count('sales') > 0 && count('journal_entries') > 0 && count('duty_sales') > 0, 'there is test data to clear');
    // Exactly what the owner runs once (on the live database with --remote): here on the test database, app stopped.
    await stopServer();
    wrangler('d1', 'execute', 'meecaad', '--local', '--persist-to', persist, '--file', 'scripts/wipe-test-data.sql');
    server = startServer();
    await waitUp();
    for (const t of wiped) assert.equal(count(t), 0, `${t} cleared`);
    for (const t of kept) assert.equal(count(t), before[t], `${t} kept`);
    assert.deepEqual(sql('SELECT action FROM audit_log').map((r) => r.action), ['clean_start'], 'the audit log starts with the clean start');
    const triggers = sql("SELECT name FROM sqlite_master WHERE type = 'trigger'").map((r) => r.name);
    for (const t of ['journal_entries_no_update', 'journal_entries_no_delete', 'journal_lines_no_update', 'journal_lines_no_delete', 'audit_no_update', 'audit_no_delete',
      'item_daily_add', 'item_daily_return', 'item_daily_void', 'sales_daily_add', 'sales_daily_void']) assert.ok(triggers.includes(t), `trigger ${t} in place`);
    // The system works from zero: the owner is still signed in, a product and a sale start the books again.
    const tea2 = (await owner.post('/products', { business: 'store', name: 'First real product', kind: 'item', salePrice: 250, openingQty: 10, openingCost: 150 })).id;
    const first = await owner.post('/sales', { business: 'store', items: [{ product: tea2, qty: 2 }], payments: [{ method: 'cash', amount: 500 }] });
    assert.equal((await owner.get(`/sales/${first.id}`)).number, 1, 'numbers start again at 1');
    const pt = await owner.get(`/tracking/profit?business=store&from=${today}&to=${today}`);
    assert.deepEqual([pt.totals.revenue, pt.totals.cogs, pt.totals.losses, pt.totals.cashDiff, pt.totals.profit], [500, 300, 0, 0, 200], 'profit starts clean');
    const all = await owner.get(`/reports/summary?business=all&from=2000-01-01&to=${today}`);
    assert.deepEqual([all.profit.all.revenue, all.profit.all.losses, all.profit.all.expenses], [500, 0, 0], 'no old losses, sales or expenses anywhere');
    assert.deepEqual(sql('SELECT entry_id, SUM(amount) s FROM journal_lines GROUP BY entry_id HAVING s <> 0'), [], 'books balance');
    assert.throws(() => sql('DELETE FROM journal_entries'), 'the journal is append-only again');
    assert.equal((await owner.get('/customers?business=store')).length, 0);
    assert.equal((await owner.get('/expense-categories?business=store')).length > 0, true, 'expense categories kept');
    // The same clean start from the app (Owner Admin → Settings), for an owner without the Cloudflare dashboard. Once only.
    const usersBefore = count('users');
    assert.equal((await owner.get('/admin/clean-start')).available, true);
    const mgr = client(); await mgr.post('/auth/login', { username: 'restman', password: 'rest-man-1' });
    assert.equal((await mgr.call('POST', '/admin/clean-start', { password: 'rest-man-1', confirm: 'DELETE' })).status, 403, 'owner only');
    assert.equal((await owner.call('POST', '/admin/clean-start', { password: 'Meec-test-41', confirm: 'delet' })).status, 400, 'must type DELETE');
    assert.equal((await owner.call('POST', '/admin/clean-start', { password: 'wrong-pass-1', confirm: 'DELETE' })).status, 400, 'password checked');
    assert.equal(count('sales'), 1, 'nothing cleared by a refused try');
    await owner.post('/admin/clean-start', { password: 'Meec-test-41', confirm: 'DELETE' });
    // The app keeps working right after it (checked through the app first; the database is read directly last).
    assert.equal((await owner.get('/products?business=store')).length, 0, 'no products left');
    assert.equal((await owner.get('/sales/records?business=store')).rows.length, 0, 'no sales left');
    assert.equal((await owner.get('/admin/clean-start')).available, false, 'the button is gone');
    assert.equal((await owner.call('POST', '/admin/clean-start', { password: 'Meec-test-41', confirm: 'DELETE' })).status, 409, 'never a second time');
    const again = (await owner.post('/products', { business: 'store', name: 'Real product', kind: 'item', salePrice: 100, openingQty: 1, openingCost: 50 })).id;
    const realSale = await owner.post('/sales', { business: 'store', items: [{ product: again, qty: 1 }], payments: [{ method: 'cash', amount: 100 }] });
    assert.equal((await owner.get(`/sales/${realSale.id}`)).number, 1, 'real sales start at #1');
    assert.equal((await owner.get(`/tracking/profit?business=store&from=${today}&to=${today}`)).totals.profit, 50, 'profit: only the real sale');
    await stopServer();
    for (const t of ['employee_entries', 'salary_payments', 'sale_return_items', 'sale_returns', 'open_orders', 'purchases', 'expenses', 'money_movements', 'daily_closings', 'shift_closings', 'duty_sales', 'fuel_items', 'customers', 'suppliers'])
      assert.equal(count(t), 0, `${t} cleared from the app`);
    assert.equal(count('users'), usersBefore, 'users kept');
    assert.deepEqual(sql("SELECT action FROM audit_log WHERE action = 'clean_start'").length, 1, 'the activity log starts with the clean start');
    assert.ok(sql("SELECT name FROM sqlite_master WHERE type = 'trigger'").map((r) => r.name).includes('journal_lines_no_delete'), 'append-only again');
    assert.throws(() => sql('DELETE FROM journal_entries'), 'the journal refuses deletes again');
  });

  console.log(`\n${passed} test groups passed`);
} catch (e) {
  process.exitCode = 1;
  if (!String(e?.message).includes('→')) console.error(e);
  console.error('\nServer log (tail):\n' + log.split('\n').slice(-30).join('\n'));
} finally {
  try { process.kill(-server.pid, 'SIGTERM'); } catch {}
  rmSync(persist, { recursive: true, force: true });
  process.exit(process.exitCode ?? 0);
}
