// Employee financial accounts, in every business (restaurant, fuel station, store).
//
// Each employee has a monthly salary (US dollars or Somaliland Shillings) and an account of what they are
// responsible for this month:
//   advance          money given to them ahead of the salary (it leaves a till: an expense in the books)
//   loss             money lost or not accounted for during their shift
//   unrecorded_debt  a customer took goods on credit and the employee did not record the debt
//   charge           anything else the employee must pay back
//   credit           (made by the system) a loss given back after the salary it was deducted from
//   carried          (made by the system) owed beyond last month's salary, moved to this month
//
// Net salary = monthly salary − what is owed this month. Marking the month PAID makes those deductions final,
// books the salary paid as an expense, and starts the next month from zero. Nothing is deleted: a loss that
// turns out to be explained is reversed (and can become the customer's debt), a payment made by mistake is
// cancelled; both are kept with who did it, when and why.
//
// Who: the Branch Admin of the business and the Super Admin ('team'). Nobody handles their own account
// except the Super Admin.

import {
  HttpError, Tx, all, assertDayOpen, bad, bizScope, entryDate, first, idemKey, newId, nowIso, partyIn, paymentMethod,
  rateOf, requireBiz, str, today, type Ctx,
} from './lib';
import { assertShiftCurrent } from './shifts';
import { addManualDebt, addSlshDebt } from './ops';

type Currency = 'USD' | 'SLSH';
const KINDS = ['advance', 'loss', 'unrecorded_debt', 'charge'] as const;
type Kind = (typeof KINDS)[number];
const KIND_LABEL: Record<string, string> = {
  advance: 'Advance', loss: 'Money lost / not accounted for', unrecorded_debt: 'Customer debt not recorded', charge: 'Other charge',
  credit: 'Given back', carried: 'Carried from last month',
};

const currencyOf = (v: unknown): Currency => (v === 'SLSH' ? 'SLSH' : 'USD');
const fmt = (n: number, c: Currency) => (c === 'SLSH' ? `${Math.round(n).toLocaleString('en-US')} SLSH` : `$${(n / 100).toFixed(2)}`);

/** An amount as typed: whole US cents or whole Shillings, more than 0. */
function amountOf(v: unknown, c: Currency, name = 'Amount') {
  const n = Number(String(v ?? '').replace(/[,\s]/g, ''));
  if (!Number.isFinite(n) || n <= 0 || n > 1e13 || Math.round(n) !== n) throw bad(c === 'SLSH' ? `${name}: enter whole Shillings (for example 300,000)` : `${name}: enter the amount`);
  return n;
}

/** Converts between the two currencies at the business's rate on `date` (only when they differ). */
async function convert(ctx: Ctx, business: string, date: string, amount: number, from: Currency, to: Currency) {
  if (from === to) return { amount, rate: null as number | null };
  const rate = await rateOf(ctx.db, business, date);
  if (!rate) throw bad('Set the exchange rate first (Settings): this needs dollars and Shillings converted');
  return { amount: to === 'SLSH' ? Math.round((amount / 100) * rate) : Math.max(1, Math.round((amount / rate) * 100)), rate };
}

async function employeeById(ctx: Ctx, id: unknown, opts: { write?: boolean } = {}) {
  const e = await first<any>(ctx.db, 'SELECT * FROM employees WHERE id = ?', String(id ?? ''));
  if (!e) throw new HttpError(404, 'Employee not found');
  requireBiz(ctx, e.business_id, 'team');
  // A Branch Admin does not charge, pay or change their own account: the Super Admin does.
  if (opts.write && !ctx.user.owner && e.user_id && e.user_id === ctx.user.id) throw new HttpError(403, 'Only the Super Admin manages your own salary account');
  return e;
}

/** An expense in the books for money given to an employee (advance or salary), cancelled from here only. */
function bookExpense(tx: Tx, x: { business: string; date: string; category: string; description: string; cents: number; slsh: number | null; method: string; employee: string }) {
  const id = newId();
  tx.run(`INSERT INTO expenses (id, business_id, entry_date, category, description, amount, method_id, created_by, created_at, amount_slsh, employee_id) VALUES (?,?,?,?,?,?,?,?,?,?,?)`,
    id, x.business, x.date, x.category, x.description, x.cents, x.method, tx.user.id, nowIso(), x.slsh, x.employee);
  tx.journal({ business: x.business, date: x.date, type: 'expense', refType: 'expense', refId: id, memo: `Expense: ${x.category} — ${x.description}`, amount: x.cents }, [
    { account: 'expense', amount: x.cents, category: x.category },
    { account: 'cash', amount: -x.cents, method: x.method },
  ]);
  return id;
}
async function cancelExpense(tx: Tx, expenseId: string | null, reason: string) {
  if (!expenseId) return;
  const e = await first<any>(tx.db, 'SELECT * FROM expenses WHERE id = ?', expenseId);
  if (!e || e.status !== 'completed') return;
  const date = today();
  await assertDayOpen(tx.db, e.business_id, date);
  tx.run(`UPDATE expenses SET status = 'voided', void_reason = ?, voided_by = ?, voided_at = ? WHERE id = ? AND status = 'completed'`, reason, tx.user.id, nowIso(), e.id);
  await tx.reverse('expense', e.id, date, 'expense_void', `Cancelled expense (${e.category}): ${reason}`);
}

/** Net salary this month: the salary less what is owed; owed beyond the salary is carried to the next month. */
function salaryFigures(salary: number, owed: number) {
  const deducted = Math.min(owed, salary);
  return { salary, deductions: owed, deducted, carried: owed - deducted, net: salary - deducted };
}

function summary(e: any, t: Record<string, number> = {}) {
  const owed = Object.values(t).reduce((s, n) => s + n, 0);
  return {
    ...e,
    month: {
      advances: t.advance ?? 0, losses: t.loss ?? 0, unrecorded_debts: t.unrecorded_debt ?? 0, charges: t.charge ?? 0,
      credits: t.credit ?? 0, carried_in: t.carried ?? 0, ...salaryFigures(e.salary, owed),
    },
  };
}

// ── Employees ───────────────────────────────────────────────────

/** GET /employees?business= — everyone paid a salary, with this month's figures and the last salary paid. */
export async function listEmployees(ctx: Ctx) {
  const scope = bizScope(ctx, ctx.url.searchParams.get('business'), 'team');
  const ph = scope.map(() => '?').join(',');
  const list = await all<any>(ctx.db, `SELECT e.*, u.username, u.full_name AS user_name,
      (SELECT MAX(p.month) FROM salary_payments p WHERE p.employee_id = e.id AND p.status = 'paid') AS last_paid_month
    FROM employees e LEFT JOIN users u ON u.id = e.user_id WHERE e.business_id IN (${ph}) ORDER BY e.active DESC, e.name`, ...scope);
  const totals = await employeeTotals(ctx, scope);
  return list.map((e) => summary(e, totals.get(e.id)));
}

async function employeeTotals(ctx: Ctx, scope: string[]) {
  const rows = await all<any>(ctx.db, `SELECT employee_id, kind, SUM(amount) AS total FROM employee_entries
    WHERE status = 'active' AND payment_id IS NULL AND business_id IN (${scope.map(() => '?').join(',')}) GROUP BY employee_id, kind`, ...scope);
  const map = new Map<string, Record<string, number>>();
  for (const r of rows) map.set(r.employee_id, { ...(map.get(r.employee_id) ?? {}), [r.kind]: r.total });
  return map;
}

async function validUser(ctx: Ctx, business: string, v: unknown, except?: string) {
  if (v === undefined || v === null || v === '') return null;
  const u = await first<any>(ctx.db, `SELECT u.id FROM users u WHERE u.id = ? AND (u.role = 'owner' OR EXISTS (SELECT 1 FROM user_businesses ub WHERE ub.user_id = u.id AND ub.business_id = ?))`, String(v), business);
  if (!u) throw bad('Choose a login of someone who works in this business');
  const taken = await first<any>(ctx.db, 'SELECT name FROM employees WHERE business_id = ? AND user_id = ? AND id <> ?', business, u.id, except ?? '');
  if (taken) throw new HttpError(409, `This login is already linked to ${taken.name}`);
  return u.id as string;
}

/** POST /employees { business, name, phone?, job?, salary, currency, user? } — salary: US cents or whole Shillings. */
export async function createEmployee(ctx: Ctx) {
  const b = ctx.body;
  const business = requireBiz(ctx, b.business, 'team');
  const currency = currencyOf(b.currency);
  const salary = b.salary === '' || b.salary === undefined || b.salary === null ? 0 : Number(b.salary);
  if (!Number.isFinite(salary) || salary < 0 || Math.round(salary) !== salary) throw bad('Monthly salary: enter the amount');
  const user = await validUser(ctx, business, b.user);
  const id = newId();
  const tx = new Tx(ctx.db, ctx.user);
  tx.run(`INSERT INTO employees (id, business_id, name, user_id, phone, job, salary, currency, created_by, created_at) VALUES (?,?,?,?,?,?,?,?,?,?)`,
    id, business, str(b.name, 'Name', { required: true, max: 120 }), user, str(b.phone, 'Phone', { max: 40 }), str(b.job, 'Job', { max: 60 }), salary, currency, ctx.user.id, nowIso());
  tx.audit('create', 'employee', id, business, { name: b.name, salary, currency, user });
  return tx.commit(idemKey(ctx), { id });
}

/** PATCH /employees/:id { name?, phone?, job?, salary?, currency?, user?, active? } */
export async function updateEmployee(ctx: Ctx) {
  const e = await employeeById(ctx, ctx.params.id, { write: true });
  const b = ctx.body;
  const currency = b.currency === undefined ? e.currency : currencyOf(b.currency);
  if (currency !== e.currency && await first(ctx.db, 'SELECT 1 FROM employee_entries WHERE employee_id = ? UNION ALL SELECT 1 FROM salary_payments WHERE employee_id = ? LIMIT 1', e.id, e.id)) {
    throw bad('The salary currency cannot change once the account has records. Add the person again with the other currency if needed.');
  }
  const salary = b.salary === undefined ? e.salary : Number(b.salary);
  if (!Number.isFinite(salary) || salary < 0 || Math.round(salary) !== salary) throw bad('Monthly salary: enter the amount');
  const user = b.user === undefined ? e.user_id : await validUser(ctx, e.business_id, b.user, e.id);
  const active = b.active === undefined ? e.active : b.active ? 1 : 0;
  const tx = new Tx(ctx.db, ctx.user);
  tx.run('UPDATE employees SET name = ?, phone = ?, job = ?, salary = ?, currency = ?, user_id = ?, active = ? WHERE id = ?',
    str(b.name ?? e.name, 'Name', { required: true, max: 120 }), str(b.phone ?? e.phone, 'Phone', { max: 40 }), str(b.job ?? e.job, 'Job', { max: 60 }),
    salary, currency, user, active, e.id);
  tx.audit('update', 'employee', e.id, e.business_id, {
    ...(salary !== e.salary ? { salary: { from: e.salary, to: salary }, currency } : {}), ...(active !== e.active ? { active } : {}), ...(user !== e.user_id ? { user } : {}),
  });
  return tx.commit(null, { id: e.id });
}

/**
 * GET /employees/:id — the account: this month (open entries and the net salary), every salary paid with
 * what was deducted, reversed entries, and (restaurant) shift shortages not charged yet.
 */
export async function getEmployee(ctx: Ctx) {
  const e = await employeeById(ctx, ctx.params.id);
  const [entries, payments, user] = await Promise.all([
    all<any>(ctx.db, `SELECT x.*, u.full_name AS created_by_name, r.full_name AS reversed_by_name, m.name AS method_name, p.month AS paid_month
      FROM employee_entries x JOIN users u ON u.id = x.created_by LEFT JOIN users r ON r.id = x.reversed_by
      LEFT JOIN payment_methods m ON m.id = x.method_id LEFT JOIN salary_payments p ON p.id = x.payment_id
      WHERE x.employee_id = ? ORDER BY x.entry_date DESC, x.created_at DESC`, e.id),
    all<any>(ctx.db, `SELECT p.*, u.full_name AS paid_by_name, c.full_name AS cancelled_by_name, m.name AS method_name
      FROM salary_payments p JOIN users u ON u.id = p.paid_by LEFT JOIN users c ON c.id = p.cancelled_by LEFT JOIN payment_methods m ON m.id = p.method_id
      WHERE p.employee_id = ? ORDER BY p.paid_at DESC`, e.id),
    e.user_id ? first<any>(ctx.db, 'SELECT username, full_name FROM users WHERE id = ?', e.user_id) : Promise.resolve(null),
  ]);
  const open = entries.filter((x) => x.status === 'active' && !x.payment_id);
  const totals: Record<string, number> = {};
  for (const x of open) totals[x.kind] = (totals[x.kind] ?? 0) + x.amount;
  // Restaurant shift closings of this person that came out short and are not charged yet.
  const shortages = e.user_id && e.business_id === 'restaurant'
    ? await all<any>(ctx.db, `SELECT c.id, c.closed_at, c.total_difference, c.explanation, c.shift_name FROM shift_closings c
        WHERE c.business_id = 'restaurant' AND c.user_id = ? AND c.status = 'closed' AND c.total_difference < 0
          AND NOT EXISTS (SELECT 1 FROM employee_entries x WHERE x.shift_closing_id = c.id AND x.status = 'active')
        ORDER BY c.closed_at DESC LIMIT 20`, e.user_id)
    : [];
  return {
    ...summary({ ...e, username: user?.username ?? null, user_name: user?.full_name ?? null }, totals),
    entries, payments, shortages, canWrite: ctx.user.owner || e.user_id !== ctx.user.id,
  };
}

// ── What the employee is responsible for ────────────────────────

/**
 * POST /employees/:id/entries { kind, amount, currency, date?, note?, method? (advance), customerName? (debt), shiftClosing? }
 * The amount is typed in either currency and kept in the employee's salary currency at that day's rate.
 */
export async function addEntry(ctx: Ctx) {
  const e = await employeeById(ctx, ctx.params.id, { write: true });
  if (!e.active) throw bad('This employee is turned off. Turn them on again to record anything.');
  const b = ctx.body;
  const kind = String(b.kind) as Kind;
  if (!KINDS.includes(kind)) throw bad('Choose what this is: advance, money lost, a customer debt not recorded, or another charge');
  const business = e.business_id;
  const date = entryDate(b.date);
  const typedCurrency = currencyOf(b.currency);
  const typed = amountOf(b.amount, typedCurrency);
  const { amount, rate } = await convert(ctx, business, date, typed, typedCurrency, e.currency);
  const note = str(b.note, 'Note', { max: 300 });
  const customerName = kind === 'unrecorded_debt' ? str(b.customerName, 'Customer', { max: 120 }) : null;
  if (kind !== 'advance' && kind !== 'charge' && !note && !customerName && !b.shiftClosing) throw bad('Write what happened (a short note), so the employee and the Admin can see why');
  let shift: any = null;
  if (b.shiftClosing) {
    shift = await first<any>(ctx.db, `SELECT * FROM shift_closings WHERE id = ? AND business_id = ? AND status = 'closed'`, String(b.shiftClosing), business);
    if (!shift || shift.user_id !== e.user_id) throw bad('That shift closing is not one of this employee\'s');
    if (await first(ctx.db, `SELECT 1 FROM employee_entries WHERE shift_closing_id = ? AND status = 'active'`, shift.id)) throw new HttpError(409, 'This shift shortage is already charged');
  }
  const id = newId();
  const tx = new Tx(ctx.db, ctx.user);
  let method: string | null = null;
  let expense: string | null = null;
  if (kind === 'advance') {
    // The money leaves a till: an expense ("Salary advance") from that payment method, in the books today.
    method = await paymentMethod(ctx.db, b.method, 'Paid from');
    await assertDayOpen(ctx.db, business, date);
    await assertShiftCurrent(ctx, business);
    const cents = typedCurrency === 'USD' ? typed : (await convert(ctx, business, date, typed, 'SLSH', 'USD')).amount;
    expense = bookExpense(tx, {
      business, date, category: 'Salary advance', description: `${e.name}${note ? ` — ${note}` : ''}`, cents,
      slsh: typedCurrency === 'SLSH' ? typed : null, method, employee: e.id,
    });
  }
  tx.run(`INSERT INTO employee_entries (id, business_id, employee_id, entry_date, kind, amount, typed_amount, typed_currency, rate, method_id, expense_id,
      shift_closing_id, customer_name, note, created_by, created_at) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`,
    id, business, e.id, date, kind, amount, typed, typedCurrency, rate, method, expense, shift?.id ?? null, customerName, note, ctx.user.id, nowIso());
  tx.audit('create', `employee_${kind}`, id, business, { employee: e.name, amount: fmt(typed, typedCurrency), ...(rate ? { as: fmt(amount, e.currency), rate } : {}), note });
  return tx.commit(idemKey(ctx), { id, amount, currency: e.currency });
}

/**
 * POST /employee-entries/:id/reverse { reason, customer? }
 * The money is accounted for after all. This month: the entry no longer counts. Already deducted from a paid
 * salary: it is given back in the next one (a "Given back" credit). With a customer: the amount becomes
 * that customer's debt (lost money / forgotten debt only). An advance not yet deducted: it was returned to the
 * till, and its expense is cancelled.
 */
export async function reverseEntry(ctx: Ctx) {
  const x = await first<any>(ctx.db, 'SELECT * FROM employee_entries WHERE id = ?', ctx.params.id);
  if (!x) throw new HttpError(404, 'Not found');
  const e = await employeeById(ctx, x.employee_id, { write: true });
  if (x.status !== 'active') throw new HttpError(409, 'This is already reversed');
  if (x.kind === 'credit' || x.kind === 'carried') throw bad('This was made by the system and cannot be reversed by itself');
  if (x.kind === 'advance' && x.payment_id) throw bad('This advance was already taken from a paid salary. Record a correction instead (or cancel that salary payment).');
  const reason = str(ctx.body.reason, 'Reason', { required: true, max: 300 })!;
  const business = e.business_id;
  const tx = new Tx(ctx.db, ctx.user);
  let debt: string | null = null;
  if (ctx.body.customer) {
    if (x.kind !== 'loss' && x.kind !== 'unrecorded_debt') throw bad('Only lost money or a forgotten debt can become a customer\'s debt');
    const customer = await partyIn(ctx.db, 'customer', ctx.body.customer, business);
    if (!customer) throw bad('Choose the customer');
    const date = today();
    await assertDayOpen(ctx.db, business, date);
    debt = newId();
    const d = { id: debt, business, customer, date, amount: x.typed_amount, note: `Was charged to ${e.name}: ${reason}`, userId: ctx.user.id };
    if (x.typed_currency === 'SLSH') addSlshDebt(tx, d); else addManualDebt(tx, d);
  }
  if (x.kind === 'advance') await cancelExpense(tx, x.expense_id, `Advance returned: ${reason}`);
  tx.run(`UPDATE employee_entries SET status = 'reversed', reverse_reason = ?, reversed_by = ?, reversed_at = ?, debt_id = ? WHERE id = ? AND status = 'active'`,
    reason, ctx.user.id, nowIso(), debt, x.id);
  let credit: string | null = null;
  if (x.payment_id) {
    // Deducted from a salary already paid: given back in this month's salary.
    credit = newId();
    tx.run(`INSERT INTO employee_entries (id, business_id, employee_id, entry_date, kind, amount, typed_amount, typed_currency, rate, note, reverses_id, created_by, created_at)
      VALUES (?,?,?,?,'credit',?,?,?,?,?,?,?,?)`,
      credit, business, e.id, today(), -x.amount, x.typed_amount, x.typed_currency, x.rate, `${KIND_LABEL[x.kind]} of ${x.entry_date} given back: ${reason}`, x.id, ctx.user.id, nowIso());
  }
  tx.audit('reverse', `employee_${x.kind}`, x.id, business, { employee: e.name, amount: fmt(x.amount, e.currency), reason, givenBack: Boolean(credit), customerDebt: Boolean(debt) });
  return tx.commit(idemKey(ctx), { id: x.id, credit, debt });
}

// ── Salary ──────────────────────────────────────────────────────

/**
 * POST /employees/:id/pay { month: 'YYYY-MM', method, date?, note? } — the month's salary is PAID:
 * net = salary − what is owed (at most the salary; the rest moves to next month). The deductions become final
 * (settled in this payment), the money paid is a "Salaries" expense, and the next month starts from zero.
 */
export async function paySalary(ctx: Ctx) {
  const e = await employeeById(ctx, ctx.params.id, { write: true });
  const b = ctx.body;
  const month = String(b.month ?? today().slice(0, 7));
  if (!/^\d{4}-(0[1-9]|1[0-2])$/.test(month)) throw bad('Choose the month');
  if (month > today().slice(0, 7)) throw bad('A salary cannot be paid for a month that has not started');
  const business = e.business_id;
  const date = entryDate(b.date);
  if (await first(ctx.db, `SELECT 1 FROM salary_payments WHERE employee_id = ? AND month = ? AND status = 'paid'`, e.id, month)) {
    throw new HttpError(409, `${e.name}'s salary for ${month} is already paid`);
  }
  const open = await all<any>(ctx.db, `SELECT id, amount FROM employee_entries WHERE employee_id = ? AND status = 'active' AND payment_id IS NULL`, e.id);
  const owed = open.reduce((s, x) => s + x.amount, 0);
  const f = salaryFigures(e.salary, owed);
  const note = str(b.note, 'Note', { max: 300 });
  const id = newId();
  const tx = new Tx(ctx.db, ctx.user);
  let method: string | null = null;
  let cents = 0;
  let rate: number | null = null;
  let expense: string | null = null;
  if (f.net > 0) {
    method = await paymentMethod(ctx.db, b.method, 'Paid with');
    await assertDayOpen(ctx.db, business, date);
    await assertShiftCurrent(ctx, business);
    const c = await convert(ctx, business, date, f.net, e.currency, 'USD');
    cents = c.amount;
    rate = c.rate;
    expense = bookExpense(tx, {
      business, date, category: 'Salaries', description: `${e.name} — salary ${month}${f.deducted ? ` (${fmt(f.salary, e.currency)} less ${fmt(f.deducted, e.currency)})` : ''}`,
      cents, slsh: e.currency === 'SLSH' ? f.net : null, method, employee: e.id,
    });
  }
  tx.run(`INSERT INTO salary_payments (id, business_id, employee_id, month, entry_date, currency, salary, deductions, deducted, carried, net, paid_cents, rate, method_id, expense_id, note, paid_by, paid_at)
    VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`,
    id, business, e.id, month, date, e.currency, f.salary, f.deductions, f.deducted, f.carried, f.net, cents, rate, method, expense, note, ctx.user.id, nowIso());
  // This month's records are now settled by this payment (kept, shown under that month).
  tx.run(`UPDATE employee_entries SET payment_id = ? WHERE employee_id = ? AND status = 'active' AND payment_id IS NULL`, id, e.id);
  if (f.carried > 0) {
    tx.run(`INSERT INTO employee_entries (id, business_id, employee_id, entry_date, kind, amount, typed_amount, typed_currency, note, from_payment_id, created_by, created_at)
      VALUES (?,?,?,?,'carried',?,?,?,?,?,?,?)`,
      newId(), business, e.id, date, f.carried, f.carried, e.currency, `Owed beyond the ${month} salary`, id, ctx.user.id, nowIso());
  }
  tx.audit('pay', 'salary', id, business, { employee: e.name, month, salary: fmt(f.salary, e.currency), deducted: fmt(f.deducted, e.currency), net: fmt(f.net, e.currency), carried: f.carried ? fmt(f.carried, e.currency) : undefined });
  return tx.commit(idemKey(ctx), { id, ...f, currency: e.currency });
}

/**
 * POST /salary-payments/:id/cancel { reason } — a salary marked paid by mistake (only the employee's latest):
 * its deductions count in this month again, the money comes back to the till (the expense is cancelled), and
 * the payment stays in the history as cancelled.
 */
export async function cancelSalary(ctx: Ctx) {
  const p = await first<any>(ctx.db, 'SELECT * FROM salary_payments WHERE id = ?', ctx.params.id);
  if (!p) throw new HttpError(404, 'Not found');
  const e = await employeeById(ctx, p.employee_id, { write: true });
  if (p.status !== 'paid') throw new HttpError(409, 'This payment is already cancelled');
  const latest = await first<any>(ctx.db, `SELECT id FROM salary_payments WHERE employee_id = ? AND status = 'paid' ORDER BY paid_at DESC LIMIT 1`, e.id);
  if (latest?.id !== p.id) throw bad('Only the latest salary payment can be cancelled');
  const carried = await first<any>(ctx.db, `SELECT * FROM employee_entries WHERE from_payment_id = ? AND status = 'active'`, p.id);
  if (carried?.payment_id) throw bad('What was carried from this payment is already settled');
  const reason = str(ctx.body.reason, 'Reason', { required: true, max: 300 })!;
  const tx = new Tx(ctx.db, ctx.user);
  await cancelExpense(tx, p.expense_id, `Salary payment cancelled: ${reason}`);
  if (carried) tx.run(`UPDATE employee_entries SET status = 'reversed', reverse_reason = ?, reversed_by = ?, reversed_at = ? WHERE id = ?`, `Salary payment ${p.month} cancelled`, ctx.user.id, nowIso(), carried.id);
  // A loss of this payment given back afterwards: with the payment cancelled it is simply not deducted any more,
  // so the "given back" credit is cancelled too (otherwise it would be returned twice).
  tx.run(`UPDATE employee_entries SET status = 'reversed', reverse_reason = ?, reversed_by = ?, reversed_at = ?
    WHERE kind = 'credit' AND status = 'active' AND payment_id IS NULL AND reverses_id IN (SELECT id FROM employee_entries WHERE payment_id = ?)`,
    `Salary payment ${p.month} cancelled`, ctx.user.id, nowIso(), p.id);
  tx.run('UPDATE employee_entries SET payment_id = NULL WHERE payment_id = ?', p.id);
  tx.run(`UPDATE salary_payments SET status = 'cancelled', cancel_reason = ?, cancelled_by = ?, cancelled_at = ? WHERE id = ? AND status = 'paid'`, reason, ctx.user.id, nowIso(), p.id);
  tx.audit('cancel', 'salary', p.id, e.business_id, { employee: e.name, month: p.month, reason });
  return tx.commit(idemKey(ctx), { id: p.id });
}

/** GET /salary-payments?business=&from=YYYY-MM&to=YYYY-MM — every salary paid (history across employees). */
export async function listSalaryPayments(ctx: Ctx) {
  const scope = bizScope(ctx, ctx.url.searchParams.get('business'), 'team');
  const from = ctx.url.searchParams.get('from') ?? '0000-00';
  const to = ctx.url.searchParams.get('to') ?? '9999-99';
  return all<any>(ctx.db, `SELECT p.*, e.name AS employee_name, u.full_name AS paid_by_name, m.name AS method_name
    FROM salary_payments p JOIN employees e ON e.id = p.employee_id JOIN users u ON u.id = p.paid_by LEFT JOIN payment_methods m ON m.id = p.method_id
    WHERE p.business_id IN (${scope.map(() => '?').join(',')}) AND p.month BETWEEN ? AND ? ORDER BY p.month DESC, e.name LIMIT 1000`, ...scope, from, to);
}
