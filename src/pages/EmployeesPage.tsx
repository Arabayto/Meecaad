// Employees & salaries (every business; Branch Admin and Super Admin).
//   This month — each employee's salary, what they owe this month (advances, money lost, customer debts they did
//                not record, other charges) and the net salary; open one to see their account.
//   Account    — record an advance / lost money / a forgotten debt, reverse one that is explained after all,
//                mark the month's salary PAID (the next month starts from zero), the full history.
//   Salaries paid — every month's payments, with what was deducted.
import { useMemo, useState } from 'react';
import { useSearchParams } from 'react-router-dom';
import { ArrowLeft, HandCoins, Pencil, Plus, RotateCcw, Wallet } from 'lucide-react';
import { get, money, patch, post, slsh, toCents, toShillings } from '../api';
import { useAuth, PORTALS, type PortalId } from '../contexts/AuthContext';
import { Modal } from '../components/Modal';
import { StatusBadge } from '../components/StatusBadge';
import { PageSkeleton } from '../components/LoadingSpinner';
import { ErrorBox, Field, MoneyInput, PageHeader, PartySelect, Stat, fmtDate, fmtTime, useLoad, useSubmit } from '../components/ui';

type Cur = 'USD' | 'SLSH';
const amt = (n: number | null | undefined, c: Cur) => (c === 'SLSH' ? slsh(n ?? 0) : money(n ?? 0));
const KIND: Record<string, { label: string; short: string; tone: 'red' | 'yellow' | 'green' | 'neutral' }> = {
  advance: { label: 'Advance', short: 'Advance', tone: 'yellow' },
  loss: { label: 'Money lost / not accounted for', short: 'Lost money', tone: 'red' },
  unrecorded_debt: { label: 'Customer debt not recorded', short: 'Debt not recorded', tone: 'red' },
  charge: { label: 'Other charge', short: 'Other charge', tone: 'neutral' },
  credit: { label: 'Given back', short: 'Given back', tone: 'green' },
  carried: { label: 'Carried from last month', short: 'Carried', tone: 'neutral' },
};
const monthName = (m: string) => new Date(`${m}-15T12:00:00Z`).toLocaleDateString('en-GB', { month: 'long', year: 'numeric', timeZone: 'UTC' });

export function EmployeesPage() {
  const { business: portalBiz, businesses } = useAuth();
  const [params, setParams] = useSearchParams();
  // Owner admin: one business at a time (each keeps its own employees and tills).
  const [pick, setPick] = useState(params.get('business') ?? 'restaurant');
  const business = portalBiz || pick;
  const open = params.get('employee');
  const go = (id: string | null) => setParams((p) => { const n = new URLSearchParams(p); if (id) n.set('employee', id); else n.delete('employee'); return n; });
  return (
    <div className="module-page">
      {!portalBiz && !open && (
        <div className="scope-tabs">
          {businesses.map((b) => <button key={b.id} type="button" className={business === b.id ? 'active' : ''} onClick={() => setPick(b.id)}>{PORTALS[b.id as PortalId].short}</button>)}
        </div>
      )}
      {open ? <Account id={open} business={business} onBack={() => go(null)} /> : <List business={business} onOpen={go} />}
    </div>
  );
}

// ── The list: this month for everyone ──────────────────────────
function List({ business, onOpen }: { business: string; onOpen: (id: string) => void }) {
  const [tab, setTab] = useState<'month' | 'paid'>('month');
  const list = useLoad(() => get('/employees', { business }), [business]);
  const [adding, setAdding] = useState(false);
  const [showOff, setShowOff] = useState(false);
  const rows: any[] = (list.data ?? []).filter((e: any) => showOff || e.active);
  const totals = (c: Cur) => rows.filter((e) => e.currency === c && e.active).reduce((t, e) => ({ salary: t.salary + e.salary, owed: t.owed + e.month.deductions, net: t.net + e.month.net, n: t.n + 1 }), { salary: 0, owed: 0, net: 0, n: 0 });
  const curs = (['USD', 'SLSH'] as Cur[]).filter((c) => totals(c).n);
  return (
    <>
      <PageHeader icon={<HandCoins size={22} />} title={`Employees & salaries — ${PORTALS[business as PortalId].short}`}
        subtitle="Each employee's monthly salary, advances, money lost and debts they did not record; the net salary, and paying it"
        actions={<button type="button" className="btn btn-primary" onClick={() => setAdding(true)}><Plus size={16} /> Add employee</button>} />
      <div className="scope-tabs">
        <button type="button" className={tab === 'month' ? 'active' : ''} onClick={() => setTab('month')}>This month</button>
        <button type="button" className={tab === 'paid' ? 'active' : ''} onClick={() => setTab('paid')}>Salaries paid</button>
      </div>
      {tab === 'month' && (
        <>
          {curs.length > 0 && (
            <section className="stat-grid stat-grid--3">
              {curs.map((c) => { const t = totals(c); return [
                <Stat key={`s${c}`} label={`Monthly salaries${curs.length > 1 ? ` (${c})` : ''}`} value={amt(t.salary, c)} sub={`${t.n} ${t.n === 1 ? 'employee' : 'employees'}`} />,
                <Stat key={`o${c}`} label="Owed by employees this month" value={amt(t.owed, c)} tone={t.owed > 0 ? 'red' : undefined} sub="advances, money lost, debts not recorded" />,
                <Stat key={`n${c}`} label="Net salaries to pay" value={amt(t.net, c)} tone="green" sub="salary − what they owe" />,
              ]; })}
            </section>
          )}
          <div className="panel">
            <ErrorBox error={list.error} />
            {list.loading && !list.data ? <PageSkeleton /> : (
              <div className="emp-list">
                {rows.map((e) => (
                  <button key={e.id} type="button" className="emp-card" onClick={() => onOpen(e.id)} style={{ opacity: e.active ? 1 : 0.55 }}>
                    <div className="emp-card__who">
                      <strong>{e.name}</strong>
                      <span className="small muted">{[e.job, e.user_name ? `login: ${e.username}` : null, !e.active ? 'turned off' : null].filter(Boolean).join(' · ') || 'Employee'}</span>
                    </div>
                    <div className="emp-card__nums">
                      <span><small>Salary</small>{amt(e.salary, e.currency)}</span>
                      <span><small>Owes this month</small><b className={e.month.deductions > 0 ? 'emp-neg' : ''}>{amt(e.month.deductions, e.currency)}</b></span>
                      <span><small>Net salary</small><b className="emp-pos">{amt(e.month.net, e.currency)}</b></span>
                      <span><small>Last paid</small>{e.last_paid_month ? monthName(e.last_paid_month) : '—'}</span>
                    </div>
                    {(e.month.advances || e.month.losses || e.month.unrecorded_debts || e.month.charges || e.month.credits || e.month.carried_in) ? (
                      <div className="emp-card__tags small">
                        {e.month.advances > 0 && <span>Advances {amt(e.month.advances, e.currency)}</span>}
                        {e.month.losses > 0 && <span>Lost {amt(e.month.losses, e.currency)}</span>}
                        {e.month.unrecorded_debts > 0 && <span>Debts not recorded {amt(e.month.unrecorded_debts, e.currency)}</span>}
                        {e.month.charges > 0 && <span>Other {amt(e.month.charges, e.currency)}</span>}
                        {e.month.carried_in > 0 && <span>Carried {amt(e.month.carried_in, e.currency)}</span>}
                        {e.month.credits < 0 && <span className="emp-pos">Given back {amt(-e.month.credits, e.currency)}</span>}
                      </div>
                    ) : null}
                  </button>
                ))}
                {!list.loading && !rows.length && <p className="muted">No employees yet. Add the people paid a salary here, with their monthly salary.</p>}
              </div>
            )}
            {(list.data ?? []).some((e: any) => !e.active) && <label className="row small" style={{ marginTop: 10 }}><input type="checkbox" checked={showOff} onChange={(e) => setShowOff(e.target.checked)} /> Show employees who are turned off</label>}
          </div>
        </>
      )}
      {tab === 'paid' && <SalariesPaid business={business} />}
      {adding && <EmployeeModal business={business} onClose={() => setAdding(false)} onDone={(id) => { setAdding(false); list.reload(); if (id) onOpen(id); }} />}
    </>
  );
}

function SalariesPaid({ business }: { business: string }) {
  const { today } = useAuth();
  const [from, setFrom] = useState(`${Number(today.slice(0, 4)) - 1}${today.slice(4, 7)}`);
  const [to, setTo] = useState(today.slice(0, 7));
  const list = useLoad(() => get('/salary-payments', { business, from, to }), [business, from, to]);
  return (
    <div className="panel">
      <div className="row" style={{ marginBottom: 10 }}>
        <Field label="From month"><input type="month" className="form-input" value={from} max={to} onChange={(e) => setFrom(e.target.value || from)} /></Field>
        <Field label="To month"><input type="month" className="form-input" value={to} min={from} onChange={(e) => setTo(e.target.value || to)} /></Field>
      </div>
      <ErrorBox error={list.error} />
      <div className="table-wrap">
        <table>
          <thead><tr><th>Month</th><th>Employee</th><th className="num">Salary</th><th className="num">Deducted</th><th className="num">Paid</th><th>Paid with</th><th>Paid by</th><th>Status</th></tr></thead>
          <tbody>
            {(list.data ?? []).map((p: any) => (
              <tr key={p.id} style={{ opacity: p.status === 'paid' ? 1 : 0.55 }}>
                <td>{monthName(p.month)}</td><td><strong>{p.employee_name}</strong></td>
                <td className="num">{amt(p.salary, p.currency)}</td>
                <td className="num">{amt(p.deducted, p.currency)}{p.carried > 0 && <div className="small muted">+ {amt(p.carried, p.currency)} carried</div>}</td>
                <td className="num"><strong>{amt(p.net, p.currency)}</strong></td>
                <td className="small">{p.method_name ?? '—'}</td>
                <td className="small">{p.paid_by_name}<div className="muted">{fmtTime(p.paid_at)}</div></td>
                <td>{p.status === 'paid' ? <StatusBadge label="Paid" tone="green" /> : <StatusBadge label="Cancelled" tone="red" />}</td>
              </tr>
            ))}
            {!list.loading && !(list.data ?? []).length && <tr><td colSpan={8} className="muted">No salaries paid in these months.</td></tr>}
          </tbody>
        </table>
      </div>
    </div>
  );
}

// ── One employee's account ─────────────────────────────────────
function Account({ id, business, onBack }: { id: string; business: string; onBack: () => void }) {
  const a = useLoad(() => get(`/employees/${id}`), [id]);
  const [entry, setEntry] = useState<{ kind: string; amount?: number; shift?: string; note?: string } | null>(null);
  const [reversing, setReversing] = useState<any>(null);
  const [paying, setPaying] = useState(false);
  const [editing, setEditing] = useState(false);
  const [cancelling, setCancelling] = useState<any>(null);
  if (!a.data) return a.error ? <><button type="button" className="btn btn-ghost" onClick={onBack}><ArrowLeft size={16} /> All employees</button><ErrorBox error={a.error} /></> : <PageSkeleton />;
  const e = a.data;
  const c: Cur = e.currency;
  const m = e.month;
  const open = e.entries.filter((x: any) => !x.payment_id && x.status === 'active');
  const reversedOpen = e.entries.filter((x: any) => !x.payment_id && x.status === 'reversed');
  const write = e.canWrite && e.active;
  const latestPaid = e.payments.find((p: any) => p.status === 'paid');
  const lines: [string, number][] = [
    ['Advances', m.advances], ['Money lost / not accounted for', m.losses], ['Customer debts not recorded', m.unrecorded_debts],
    ['Other charges', m.charges], ['Carried from last month', m.carried_in], ['Given back', m.credits],
  ];
  return (
    <>
      <div style={{ display: "flex", justifyContent: "flex-start" }}><button type="button" className="btn btn-ghost btn-sm emp-back" onClick={onBack}><ArrowLeft size={16} /> All employees</button></div>
      <PageHeader icon={<Wallet size={22} />} title={e.name}
        subtitle={[e.job, `${PORTALS[business as PortalId].short}`, e.user_name ? `login: ${e.username}` : 'no login', `salary ${amt(e.salary, c)} a month`, !e.active ? 'turned off' : null].filter(Boolean).join(' · ')}
        actions={e.canWrite && <button type="button" className="btn btn-secondary" onClick={() => setEditing(true)}><Pencil size={16} /> Details & salary</button>} />
      {!e.canWrite && <div className="mc-note">This is your own account: only the Super Admin records anything here or pays it.</div>}

      {/* This month's salary, worked out */}
      <div className="panel emp-calc">
        <div className="panel__header"><div><p>This month (since the last salary paid{latestPaid ? `: ${monthName(latestPaid.month)}` : ''})</p><h2>Net salary {amt(m.net, c)}</h2></div>
          {write && <button type="button" className="btn btn-primary" onClick={() => setPaying(true)}><HandCoins size={16} /> Pay salary</button>}</div>
        <div className="emp-calc__rows">
          <div><span>Monthly salary</span><strong>{amt(m.salary, c)}</strong></div>
          {lines.filter(([, v]) => v).map(([l, v]) => <div key={l} className={v < 0 ? 'emp-pos' : 'emp-neg'}><span>{v < 0 ? '+ ' : '− '}{l}</span><strong>{amt(Math.abs(v), c)}</strong></div>)}
          <div className="emp-calc__total"><span>Net salary = salary − what is owed</span><strong>{amt(m.net, c)}</strong></div>
          {m.carried > 0 && <div className="mc-error">Owes {amt(m.deductions, c)}, more than the salary: {amt(m.carried, c)} will move to next month.</div>}
        </div>
        {write && (
          <div className="emp-actions">
            <button type="button" className="btn btn-secondary" onClick={() => setEntry({ kind: 'advance' })}>+ Advance</button>
            <button type="button" className="btn btn-secondary" onClick={() => setEntry({ kind: 'loss' })}>+ Money lost</button>
            <button type="button" className="btn btn-secondary" onClick={() => setEntry({ kind: 'unrecorded_debt' })}>+ Customer debt not recorded</button>
            <button type="button" className="btn btn-ghost" onClick={() => setEntry({ kind: 'charge' })}>+ Other charge</button>
          </div>
        )}
      </div>

      {write && e.shortages.length > 0 && (
        <div className="panel">
          <div className="panel__header"><div><p>From Close My Shift</p><h2>Shift shortages not charged yet</h2></div></div>
          <div className="emp-short">
            {e.shortages.map((s: any) => (
              <div key={s.id}>
                <span>{fmtTime(s.closed_at)}{s.shift_name ? ` · ${s.shift_name} shift` : ''} — short <strong>{money(-s.total_difference)}</strong>{s.explanation && <span className="small muted"> · “{s.explanation}”</span>}</span>
                <button type="button" className="btn btn-secondary btn-sm" onClick={() => setEntry({ kind: 'loss', amount: -s.total_difference, shift: s.id, note: `Shift short ${fmtTime(s.closed_at)}${s.explanation ? `: ${s.explanation}` : ''}` })}>Charge to {e.name}</button>
              </div>
            ))}
          </div>
        </div>
      )}

      <div className="panel">
        <div className="panel__header"><div><p>This month</p><h2>What {e.name} is responsible for</h2></div></div>
        <EntryTable rows={[...open, ...reversedOpen]} c={c} onReverse={write ? setReversing : undefined} empty="Nothing this month." />
      </div>

      <div className="panel">
        <div className="panel__header"><div><p>History</p><h2>Salaries paid</h2></div></div>
        {!e.payments.length && <p className="muted">No salary paid yet.</p>}
        <div className="emp-history">
          {e.payments.map((p: any) => {
            const settled = e.entries.filter((x: any) => x.payment_id === p.id);
            const later = e.entries.filter((x: any) => x.status === 'reversed' && x.payment_id === p.id);
            return (
              <details key={p.id} className="emp-pay">
                <summary>
                  <span><strong>{monthName(p.month)}</strong> {p.status === 'paid' ? <StatusBadge label="Paid" tone="green" /> : <StatusBadge label="Cancelled" tone="red" />}</span>
                  <span className="small">{amt(p.salary, c)} − {amt(p.deducted, c)} = <strong>{amt(p.net, c)}</strong>{p.carried > 0 ? ` · ${amt(p.carried, c)} carried` : ''}</span>
                </summary>
                <div className="small muted">Paid {fmtDate(p.entry_date)}{p.method_name ? ` with ${p.method_name}` : ''} by {p.paid_by_name} · {fmtTime(p.paid_at)}{p.note ? ` · ${p.note}` : ''}
                  {p.status === 'cancelled' && <> · cancelled by {p.cancelled_by_name}: {p.cancel_reason}</>}</div>
                <EntryTable rows={settled} c={c} onReverse={write && p.status === 'paid' ? setReversing : undefined} empty="Nothing was deducted." />
                {later.length > 0 && <p className="small muted">Reversed after this salary was paid: given back in a later salary.</p>}
                {write && p.status === 'paid' && p.id === latestPaid?.id && <button type="button" className="btn btn-ghost btn-xs btn-danger-text" onClick={() => setCancelling(p)}>Cancel this payment (paid by mistake)</button>}
              </details>
            );
          })}
        </div>
      </div>

      {entry && <EntryModal e={e} business={business} preset={entry} onClose={() => setEntry(null)} onDone={() => { setEntry(null); a.reload(); }} />}
      {reversing && <ReverseModal x={reversing} e={e} business={business} onClose={() => setReversing(null)} onDone={() => { setReversing(null); a.reload(); }} />}
      {paying && <PayModal e={e} business={business} onClose={() => setPaying(false)} onDone={() => { setPaying(false); a.reload(); }} />}
      {editing && <EmployeeModal business={business} e={e} onClose={() => setEditing(false)} onDone={() => { setEditing(false); a.reload(); }} />}
      {cancelling && <CancelPayModal p={cancelling} e={e} onClose={() => setCancelling(null)} onDone={() => { setCancelling(null); a.reload(); }} />}
    </>
  );
}

function EntryTable({ rows, c, onReverse, empty }: { rows: any[]; c: Cur; onReverse?: (x: any) => void; empty: string }) {
  if (!rows.length) return <p className="muted small">{empty}</p>;
  return (
    <div className="table-wrap">
      <table className="emp-entries">
        <thead><tr><th>Date</th><th>What</th><th className="num">Amount</th><th>Note</th><th>Recorded by</th><th></th></tr></thead>
        <tbody>
          {rows.map((x) => (
            <tr key={x.id} style={{ opacity: x.status === 'reversed' ? 0.6 : 1 }}>
              <td className="small">{fmtDate(x.entry_date)}</td>
              <td><StatusBadge label={KIND[x.kind]?.short ?? x.kind} tone={KIND[x.kind]?.tone ?? 'neutral'} />
                {x.status === 'reversed' && <div className="small"><StatusBadge label="Reversed" tone="green" /> <span className="muted">{x.reversed_by_name}: {x.reverse_reason}{x.debt_id ? ' (now the customer\'s debt)' : ''}</span></div>}</td>
              <td className="num"><strong style={{ textDecoration: x.status === 'reversed' ? 'line-through' : undefined }}>{x.amount < 0 ? '+' : ''}{amt(Math.abs(x.amount), c)}</strong>
                {x.typed_currency !== c && <div className="small muted">{amt(x.typed_amount, x.typed_currency)}{x.rate ? ` at ${Number(x.rate).toLocaleString('en-US')}` : ''}</div>}</td>
              <td className="small">{[x.customer_name ? `Customer: ${x.customer_name}` : null, x.method_name ? `from ${x.method_name}` : null, x.note].filter(Boolean).join(' · ')}</td>
              <td className="small">{x.created_by_name}<div className="muted">{fmtTime(x.created_at)}</div></td>
              <td>{onReverse && x.status === 'active' && !['credit', 'carried'].includes(x.kind) && !(x.kind === 'advance' && x.payment_id) &&
                <button type="button" className="btn btn-ghost btn-xs" onClick={() => onReverse(x)}><RotateCcw size={12} /> Reverse</button>}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

/** Amount in dollars or Shillings (Shillings only when the business has an exchange rate). */
function useRate(business: string) {
  const r = useLoad(() => get('/rates', { business }).catch(() => null), [business]);
  return (r.data?.current?.rate ?? null) as number | null;
}
function AmountField({ cur, setCur, value, setValue, rate, label = 'Amount', choose = Boolean(rate) }: { cur: Cur; setCur: (c: Cur) => void; value: string; setValue: (v: string) => void; rate: number | null; label?: string; choose?: boolean }) {
  return (
    <Field label={label}>
      <div className="emp-amount">
        {cur === 'SLSH'
          ? <input className="form-input" inputMode="numeric" value={value} placeholder="0" autoFocus onChange={(e) => { const d = e.target.value.replace(/[^0-9]/g, ''); setValue(d ? Number(d).toLocaleString('en-US') : ''); }} />
          : <MoneyInput value={value} onChange={setValue} autoFocus />}
        {choose && (
          <div className="scope-tabs emp-cur">
            {(['SLSH', 'USD'] as Cur[]).map((x) => <button key={x} type="button" className={cur === x ? 'active' : ''} onClick={() => { setCur(x); setValue(''); }}>{x === 'USD' ? '$' : 'SLSH'}</button>)}
          </div>
        )}
      </div>
    </Field>
  );
}
const typedValue = (v: string, c: Cur) => (c === 'SLSH' ? toShillings(v) : toCents(v));
const convertPreview = (n: number, from: Cur, to: Cur, rate: number | null) => (from === to || !rate || !n ? null : to === 'SLSH' ? Math.round((n / 100) * rate) : Math.max(1, Math.round((n / rate) * 100)));

function EntryModal({ e, business, preset, onClose, onDone }: { e: any; business: string; preset: { kind: string; amount?: number; shift?: string; note?: string }; onClose: () => void; onDone: () => void }) {
  const { today, activeMethods } = useAuth();
  const rate = useRate(business);
  const [kind, setKind] = useState(preset.kind);
  const [cur, setCur] = useState<Cur>(preset.amount ? 'USD' : e.currency);
  const [value, setValue] = useState(preset.amount ? (preset.amount / 100).toFixed(2) : '');
  const [date, setDate] = useState(today);
  const [note, setNote] = useState(preset.note ?? '');
  const [customerName, setCustomerName] = useState('');
  const [method, setMethod] = useState(activeMethods[0]?.id ?? 'cash');
  const { run, busy } = useSubmit();
  const n = typedValue(value, cur);
  const as = convertPreview(n, cur, e.currency, rate);
  const needsNote = (kind === 'loss' || kind === 'unrecorded_debt') && !note.trim() && !customerName.trim() && !preset.shift;
  const save = async () => {
    const r = await run((key) => post(`/employees/${e.id}/entries`, { kind, amount: n, currency: cur, date, note, customerName, method: kind === 'advance' ? method : undefined, shiftClosing: preset.shift }, key), 'Saved in the account');
    if (r) onDone();
  };
  return (
    <Modal open onClose={onClose} title={`${e.name}: ${KIND[kind].label.toLowerCase()}`} width="md"
      footer={<><button type="button" className="btn btn-secondary" onClick={onClose}>Cancel</button>
        <button type="button" className="btn btn-primary" disabled={busy || !(n > 0) || needsNote} onClick={save}>Save</button></>}>
      <div className="form-stack">
        {!preset.shift && (
          <div className="exp-chips" role="radiogroup" aria-label="What is it">
            {['advance', 'loss', 'unrecorded_debt', 'charge'].map((k) => <button key={k} type="button" role="radio" aria-checked={kind === k} className={kind === k ? 'on' : ''} onClick={() => setKind(k)}>{KIND[k].short}</button>)}
          </div>
        )}
        <div className="mc-note">{{
          advance: `Money given to ${e.name} now, before the salary. It leaves the till (an expense, "Salary advance") and is taken from this month's salary.`,
          loss: `Money ${e.name} cannot account for (e.g. short at the end of the shift). It is taken from the salary. If it is explained later, reverse it.`,
          unrecorded_debt: `A customer took goods on credit and ${e.name} did not record the debt. ${e.name} pays it from the salary — or, once you know the customer, reverse it and it becomes the customer's debt.`,
          charge: `Anything else ${e.name} must pay back from the salary.`,
        }[kind]}</div>
        <AmountField cur={cur} setCur={setCur} value={value} setValue={setValue} rate={rate} />
        {as !== null && <div className="small muted">= {amt(as, e.currency)} in {e.name}'s salary currency, at {rate?.toLocaleString('en-US')} SLSH per $1</div>}
        {kind === 'advance' && (
          <div><span className="form-field__label">Paid from</span>
            <div className="exp-chips" role="radiogroup" aria-label="Paid from">
              {activeMethods.map((x) => <button key={x.id} type="button" role="radio" aria-checked={method === x.id} className={method === x.id ? 'on' : ''} onClick={() => setMethod(x.id)}>{x.name}</button>)}
            </div></div>
        )}
        {kind === 'unrecorded_debt' && <Field label="Customer (if known)"><input className="form-input" value={customerName} onChange={(ev) => setCustomerName(ev.target.value)} placeholder="Who took it" /></Field>}
        <div className="form-row">
          <Field label={kind === 'loss' || kind === 'unrecorded_debt' ? 'What happened' : 'Note (optional)'}><input className="form-input" value={note} onChange={(ev) => setNote(ev.target.value)} placeholder={kind === 'advance' ? 'e.g. school fees' : 'e.g. 300,000 short at closing, cannot say where it went'} /></Field>
          <Field label="Date"><input type="date" className="form-input" value={date} max={today} onChange={(ev) => setDate(ev.target.value || today)} /></Field>
        </div>
      </div>
    </Modal>
  );
}

function ReverseModal({ x, e, business, onClose, onDone }: { x: any; e: any; business: string; onClose: () => void; onDone: () => void }) {
  const [reason, setReason] = useState('');
  const [toCustomer, setToCustomer] = useState(false);
  const [customer, setCustomer] = useState('');
  const customers = useLoad(() => (toCustomer ? get('/customers', { business }) : Promise.resolve([])), [toCustomer, business]);
  const { run, busy } = useSubmit();
  const canCustomer = x.kind === 'loss' || x.kind === 'unrecorded_debt';
  const save = async () => {
    const r = await run((key) => post(`/employee-entries/${x.id}/reverse`, { reason, customer: toCustomer ? customer : undefined }, key), 'Reversed');
    if (r) onDone();
  };
  return (
    <Modal open onClose={onClose} title={`Reverse: ${KIND[x.kind].short} ${amt(x.amount, e.currency)}`} width="md"
      footer={<><button type="button" className="btn btn-secondary" onClick={onClose}>Back</button>
        <button type="button" className="btn btn-primary" disabled={busy || !reason.trim() || (toCustomer && !customer)} onClick={save}>Reverse</button></>}>
      <div className="form-stack">
        <div className="mc-note">{x.payment_id
          ? `This was already taken from the ${monthName(x.paid_month)} salary. Reversing it gives ${amt(x.amount, e.currency)} back to ${e.name} in the next salary.`
          : x.kind === 'advance'
            ? `The advance is no longer taken from the salary, and its expense is cancelled (the money is back in the till).`
            : `${e.name} is no longer charged ${amt(x.amount, e.currency)} this month.`} The record stays in the history, marked reversed.</div>
        <Field label="Why (required)"><input className="form-input" value={reason} onChange={(ev) => setReason(ev.target.value)} placeholder="e.g. it was given to a customer on credit" autoFocus /></Field>
        {canCustomer && <label className="row"><input type="checkbox" checked={toCustomer} onChange={(ev) => setToCustomer(ev.target.checked)} /> The money went to a customer on credit: add it to that customer's debt ({amt(x.typed_amount, x.typed_currency)})</label>}
        {toCustomer && <PartySelect kind="customers" value={customer} onChange={setCustomer} items={customers.data ?? []} placeholder="Choose the customer" />}
      </div>
    </Modal>
  );
}

function PayModal({ e, business, onClose, onDone }: { e: any; business: string; onClose: () => void; onDone: () => void }) {
  const { today, activeMethods } = useAuth();
  const rate = useRate(business);
  const paidMonths = useMemo(() => new Set(e.payments.filter((p: any) => p.status === 'paid').map((p: any) => p.month)), [e.payments]);
  const [month, setMonth] = useState(paidMonths.has(today.slice(0, 7)) ? '' : today.slice(0, 7));
  const [method, setMethod] = useState(activeMethods[0]?.id ?? 'cash');
  const [note, setNote] = useState('');
  const { run, busy } = useSubmit();
  const m = e.month;
  const c: Cur = e.currency;
  const already = month && paidMonths.has(month);
  const save = async () => {
    const r = await run((key) => post(`/employees/${e.id}/pay`, { month, method: m.net > 0 ? method : undefined, note }, key), `${e.name}'s salary is marked paid`);
    if (r) onDone();
  };
  return (
    <Modal open onClose={onClose} title={`Pay ${e.name}'s salary`} width="md"
      footer={<><button type="button" className="btn btn-secondary" onClick={onClose}>Cancel</button>
        <button type="button" className="btn btn-primary" disabled={busy || !month || Boolean(already)} onClick={save}>Mark {amt(m.net, c)} as PAID</button></>}>
      <div className="form-stack">
        <Field label="Salary for the month"><input type="month" className="form-input" value={month} max={today.slice(0, 7)} onChange={(ev) => setMonth(ev.target.value)} /></Field>
        {already && <div className="mc-error">{monthName(month)} is already paid. Choose another month.</div>}
        <div className="kv">
          <span>Monthly salary</span><span>{amt(m.salary, c)}</span>
          <span>Owed this month (deducted)</span><span className="emp-neg">− {amt(m.deducted, c)}</span>
          <span><strong>Paid now</strong></span><span><strong>{amt(m.net, c)}</strong>{c === 'SLSH' && rate && m.net > 0 ? <span className="small muted"> ≈ {money(Math.round((m.net / rate) * 100))}</span> : null}</span>
          {m.carried > 0 && <><span>Moves to next month</span><span>{amt(m.carried, c)}</span></>}
        </div>
        {m.net > 0 && (
          <div><span className="form-field__label">Paid with</span>
            <div className="exp-chips" role="radiogroup" aria-label="Paid with">
              {activeMethods.map((x) => <button key={x.id} type="button" role="radio" aria-checked={method === x.id} className={method === x.id ? 'on' : ''} onClick={() => setMethod(x.id)}>{x.name}</button>)}
            </div></div>
        )}
        <Field label="Note (optional)"><input className="form-input" value={note} onChange={(ev) => setNote(ev.target.value)} /></Field>
        <p className="small muted" style={{ margin: 0 }}>Marking it paid makes this month's deductions final, records {amt(m.net, c)} as a Salaries expense, and starts {e.name}'s next month from zero. Everything stays in the history.</p>
      </div>
    </Modal>
  );
}

function CancelPayModal({ p, e, onClose, onDone }: { p: any; e: any; onClose: () => void; onDone: () => void }) {
  const [reason, setReason] = useState('');
  const { run, busy } = useSubmit();
  return (
    <Modal open onClose={onClose} title={`Cancel the ${monthName(p.month)} salary payment?`} width="sm"
      footer={<><button type="button" className="btn btn-secondary" onClick={onClose}>Back</button>
        <button type="button" className="btn btn-danger" disabled={busy || !reason.trim()} onClick={async () => { if (await run((key) => post(`/salary-payments/${p.id}/cancel`, { reason }, key), 'Payment cancelled')) onDone(); }}>Cancel payment</button></>}>
      <div className="form-stack">
        <p style={{ margin: 0 }}>Only if it was marked paid by mistake: the {amt(p.net, p.currency)} comes back to the till, and what was deducted counts in {e.name}'s month again. The payment stays in the history as cancelled.</p>
        <Field label="Why (required)"><input className="form-input" value={reason} onChange={(ev) => setReason(ev.target.value)} autoFocus /></Field>
      </div>
    </Modal>
  );
}

function EmployeeModal({ business, e, onClose, onDone }: { business: string; e?: any; onClose: () => void; onDone: (id?: string) => void }) {
  const users = useLoad(() => get('/users'), []);
  const rate = useRate(business);
  const [f, setF] = useState({
    name: e?.name ?? '', job: e?.job ?? '', phone: e?.phone ?? '', currency: (e?.currency ?? (business === 'store' ? 'USD' : 'SLSH')) as Cur,
    salary: e ? (e.currency === 'SLSH' ? Number(e.salary).toLocaleString('en-US') : (e.salary / 100).toFixed(2)) : '', user: e?.user_id ?? '', active: e ? Boolean(e.active) : true,
  });
  const { run, busy } = useSubmit();
  const people = (users.data ?? []).filter((u: any) => u.active && (u.owner || u.access?.[business]));
  const hasRecords = Boolean(e && (e.entries?.length || e.payments?.length));
  const save = async () => {
    const body = { business, name: f.name, job: f.job, phone: f.phone, currency: f.currency, salary: typedValue(f.salary, f.currency), user: f.user || null, active: f.active };
    const r: any = await run((key) => (e ? patch(`/employees/${e.id}`, body) : post('/employees', body, key)), 'Saved');
    if (r) onDone(e ? undefined : r.id);
  };
  return (
    <Modal open onClose={onClose} title={e ? `${e.name}: details & salary` : 'Add employee'} width="md"
      footer={<><button type="button" className="btn btn-secondary" onClick={onClose}>Cancel</button>
        <button type="button" className="btn btn-primary" disabled={busy || !f.name.trim()} onClick={save}>Save</button></>}>
      <div className="form-stack">
        <div className="form-row">
          <Field label="Name"><input className="form-input" value={f.name} onChange={(ev) => setF({ ...f, name: ev.target.value })} autoFocus /></Field>
          <Field label="Job (optional)"><input className="form-input" value={f.job} onChange={(ev) => setF({ ...f, job: ev.target.value })} placeholder="e.g. Cashier, Cook" /></Field>
        </div>
        <div className="form-row">
          <AmountField label="Monthly salary" cur={f.currency} setCur={(c) => setF({ ...f, currency: c, salary: '' })} value={f.salary} setValue={(v) => setF({ ...f, salary: v })} rate={rate} choose={!hasRecords} />
          <Field label="Phone (optional)"><input className="form-input" value={f.phone} onChange={(ev) => setF({ ...f, phone: ev.target.value })} inputMode="tel" /></Field>
        </div>
        {hasRecords && <p className="small muted" style={{ margin: 0 }}>The salary is paid in {f.currency === 'SLSH' ? 'Shillings' : 'dollars'} (fixed once the account has records). A new salary counts from the next payment.</p>}
        <Field label="Their login (optional)" hint="Links their shift closings: shortages can be charged to them in one tap.">
          <select className="form-select" value={f.user} onChange={(ev) => setF({ ...f, user: ev.target.value })}>
            <option value="">No login</option>
            {people.map((u: any) => <option key={u.id} value={u.id}>{u.full_name} ({u.username})</option>)}
          </select>
        </Field>
        {e && <label className="row"><input type="checkbox" checked={f.active} onChange={(ev) => setF({ ...f, active: ev.target.checked })} /> Active (turn off when they leave: their history stays)</label>}
      </div>
    </Modal>
  );
}
