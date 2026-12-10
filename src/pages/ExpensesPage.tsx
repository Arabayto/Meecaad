import { Fragment, useState } from 'react';
import { Check, ListChecks, ShoppingBag } from 'lucide-react';
import { Modal } from '../components/Modal';
import { ExpenseCategories } from '../components/ExpenseCategories';
import { get, money, post, toCents } from '../api';
import { useAuth } from '../contexts/AuthContext';
import { StatusBadge } from '../components/StatusBadge';
import { DateRange, ErrorBox, Field, Money, MoneyInput, PageHeader, PartySelect, ReasonModal, fmtTime, useLoad, useSubmit } from '../components/ui';

const sl = (n: number) => `${Math.round(n).toLocaleString('en-US')} SLSH`;

/**
 * Expenses, kept simple (every business): tap the category, type the amount, tap how it was paid, Save.
 * The restaurant types amounts in Shillings (its main currency; dollars underneath). Below: what was spent
 * in the period by category, and the list (an admin can cancel a wrong one).
 */
export function ExpensesPage() {
  const { business, businessName, today, can, activeMethods } = useAuth();
  const [from, setFrom] = useState(today.slice(0, 8) + '01');
  const [to, setTo] = useState(today);
  const list = useLoad(() => get('/expenses', { business, from, to }), [business, from, to]);
  const cats = useLoad(() => get('/expense-categories', { business }), [business]);
  const listed: string[] = (cats.data ?? []).filter((c: any) => c.active).map((c: any) => c.name);
  // Restaurant: Shillings first (when its exchange rate is set).
  const rates = useLoad(() => (business === 'restaurant' ? get('/rates', { business }) : Promise.resolve(null)), [business]);
  const rate: number | null = business === 'restaurant' ? rates.data?.current?.rate ?? null : null;
  const owedAllowed = business !== 'restaurant';   // store / fuel: a bill not paid yet can be owed to a supplier
  const suppliers = useLoad(() => (owedAllowed ? get('/suppliers', { business }) : Promise.resolve([])), [business]);

  const [category, setCategory] = useState('');
  const [amount, setAmount] = useState('');
  const [method, setMethod] = useState(activeMethods[0]?.id ?? 'cash');
  const [note, setNote] = useState('');
  const [date, setDate] = useState(today);
  const [changeDate, setChangeDate] = useState(false);
  const [owed, setOwed] = useState(false);
  const [supplier, setSupplier] = useState('');
  const [voiding, setVoiding] = useState<any>(null);
  const [managing, setManaging] = useState(false);
  const [search, setSearch] = useState('');
  const { run, busy } = useSubmit();

  const slshTyped = Number(amount.replace(/,/g, '')) || 0;
  const cents = rate ? Math.max(slshTyped > 0 ? 1 : 0, Math.round((slshTyped / rate) * 100)) : toCents(amount);
  const missing = !category ? 'Choose the category' : !(cents > 0) ? 'Type the amount' : owed && !supplier ? 'Choose who it is owed to' : '';
  const save = async () => {
    const r = await run((key) => post('/expenses/batch', {
      business, date,
      // Restaurant: the Shillings as typed (the server keeps them and works out the dollars at that day's rate).
      items: [{ category, description: note, ...(rate ? { amountSlsh: slshTyped } : { amount: cents }), method: owed ? undefined : method, supplier: owed ? supplier : undefined }],
    }, key), 'Expense saved');
    if (r) { setAmount(''); setNote(''); setCategory(''); setOwed(false); setSupplier(''); list.reload(); }
  };

  const all = list.data ?? [];
  const recorded = all.filter((e: any) => e.status === 'completed');
  const total = recorded.reduce((s: number, e: any) => s + e.amount, 0);
  // Restaurant: Shillings as they were typed (older records without them: at today's rate).
  const slOf = (e: any) => e.amount_slsh ?? (rate ? Math.round((e.amount / 100) * rate) : 0);
  const totalSl = recorded.reduce((s: number, e: any) => s + slOf(e), 0);
  const byCat = Object.entries<[number, number]>(recorded.reduce((acc: Record<string, [number, number]>, e: any) => {
    const [c, sh] = acc[e.category] ?? [0, 0];
    return { ...acc, [e.category]: [c + e.amount, sh + slOf(e)] as [number, number] };
  }, {})).sort((a, b) => b[1][0] - a[1][0]);
  const shown = all.filter((e: any) => !search || `${e.category} ${e.description ?? ''} ${e.created_by_name}`.toLowerCase().includes(search.toLowerCase()));
  const show = (e: any) => (rate || e.amount_slsh != null ? <>{sl(slOf(e))}<div className="small muted">{money(e.amount)}</div></> : <Money c={e.amount} />);

  return (
    <div className="module-page">
      <PageHeader icon={<ShoppingBag size={22} />} title={`Expenses — ${businessName(business)}`} subtitle="Running costs: rent, salaries, bills … (stock for sale goes in Purchases)"
        actions={can('catalog') && <button type="button" className="btn btn-secondary" onClick={() => setManaging(true)}><ListChecks size={16} /> Categories</button>} />

      {/* Add an expense */}
      <div className="panel form-stack exp-new">
        <div className="panel__header"><div><p>{date === today ? 'Today' : date}</p><h2>Add an expense</h2></div>
          {!changeDate ? <button type="button" className="btn btn-ghost btn-sm" onClick={() => setChangeDate(true)}>Another day?</button>
            : <input type="date" className="form-input date-input" value={date} max={today} onChange={(e) => setDate(e.target.value || today)} aria-label="Date" />}
        </div>
        <div>
          <span className="form-field__label">Category</span>
          <div className="exp-chips" role="radiogroup" aria-label="Category">
            {listed.map((c) => <button key={c} type="button" role="radio" aria-checked={category === c} className={category === c ? 'on' : ''} onClick={() => setCategory(c)}>{c}</button>)}
            {!listed.length && !cats.loading && <input className="form-input" style={{ maxWidth: 320 }} value={category} onChange={(e) => setCategory(e.target.value)} placeholder="e.g. Rent, Salaries (or add categories with the Categories button)" aria-label="Category" />}
          </div>
        </div>
        <div className="form-row">
          <Field label={rate ? 'Amount (SLSH)' : 'Amount'} hint={rate && cents > 0 ? `= ${money(cents)}` : undefined}>
            {rate
              ? <input className="form-input" inputMode="numeric" value={amount} placeholder="0" onChange={(e) => { const d = e.target.value.replace(/[^0-9]/g, ''); setAmount(d ? Number(d).toLocaleString('en-US') : ''); }} />
              : <MoneyInput value={amount} onChange={setAmount} />}
          </Field>
          <Field label="Note (optional)"><input className="form-input" value={note} onChange={(e) => setNote(e.target.value)} placeholder="e.g. salary – Ali" /></Field>
        </div>
        {!owed && (
          <div>
            <span className="form-field__label">Paid with</span>
            <div className="exp-chips" role="radiogroup" aria-label="Paid with">
              {activeMethods.map((m) => <button key={m.id} type="button" role="radio" aria-checked={method === m.id} className={method === m.id ? 'on' : ''} onClick={() => setMethod(m.id)}>{m.name}</button>)}
            </div>
          </div>
        )}
        {owedAllowed && (
          <label className="row small"><input type="checkbox" checked={owed} onChange={(e) => setOwed(e.target.checked)} /> Not paid yet (owed to a supplier)</label>
        )}
        {owed && <PartySelect kind="suppliers" value={supplier} onChange={setSupplier} items={suppliers.data ?? []} onCreated={suppliers.reload} placeholder="Owed to…" />}
        <div className="row row--between">
          <span className="small muted">{missing}</span>
          <button type="button" className="btn btn-primary" disabled={busy || Boolean(missing)} onClick={save}><Check size={16} /> Save expense</button>
        </div>
      </div>

      {/* What was spent */}
      <div className="panel">
        <div className="panel__header"><div><p>{from} to {to}</p><h2>{rate ? sl(totalSl) : money(total)} spent{rate ? ` · ${money(total)}` : ''}</h2></div>
          <DateRange from={from} to={to} onChange={(a, b) => { setFrom(a); setTo(b); }} /></div>
        <div className="kv" style={{ maxWidth: 520 }}>
          {byCat.map(([c, [v, vs]]) => <Fragment key={c}><span>{c}</span><span>{rate ? `${sl(vs)} · ${money(v)}` : money(v)}</span></Fragment>)}
          {!byCat.length && <span className="muted">No expenses in this period.</span>}
        </div>
      </div>

      {/* The list */}
      <div className="panel">
        <div className="panel__header"><div><p>List</p><h2>Expenses</h2></div>
          <input className="form-input" style={{ maxWidth: 260 }} placeholder="Search" value={search} onChange={(e) => setSearch(e.target.value)} /></div>
        <ErrorBox error={list.error} />
        <div className="table-wrap">
          <table>
            <thead><tr><th>Date</th><th>Category</th><th className="num">Amount</th><th>Paid with</th><th className="hide-tab">By</th><th></th></tr></thead>
            <tbody>
              {shown.map((e: any) => (
                <tr key={e.id} style={{ opacity: e.status === 'voided' ? 0.55 : 1 }}>
                  <td className="small">{e.entry_date}<div className="muted">{fmtTime(e.created_at)}</div></td>
                  <td><strong>{e.category}</strong>{e.description && <div className="small muted">{e.description}</div>}
                    {e.status === 'voided' && <div><StatusBadge label="Cancelled" tone="red" /> <span className="small muted">{e.void_reason}</span></div>}</td>
                  <td className="num">{show(e)}</td>
                  <td className="small">{e.method_name ?? `Owed to ${e.supplier_name}`}<div className="muted show-tab">{e.created_by_name}</div></td>
                  <td className="small hide-tab">{e.created_by_name}</td>
                  <td>{e.employee_id ? <span className="small muted">In Employees</span>
                    : can('void') && e.status === 'completed' && <button type="button" className="btn btn-ghost btn-xs btn-danger-text" onClick={() => setVoiding(e)}>Cancel</button>}</td>
                </tr>
              ))}
              {!list.loading && !shown.length && <tr><td colSpan={6} className="muted">{search ? 'Nothing matches.' : 'Nothing in this period.'}</td></tr>}
            </tbody>
          </table>
        </div>
      </div>
      {managing && (
        <Modal open onClose={() => { setManaging(false); cats.reload(); }} title={`Expense categories — ${businessName(business)}`} width="md">
          <ExpenseCategories business={business} embedded />
        </Modal>
      )}
      {voiding && <ReasonModal open onClose={() => setVoiding(null)} title="Cancel expense?" action={`/expenses/${voiding.id}/void`} confirmLabel="Cancel expense"
        message={<>{voiding.category}: {voiding.amount_slsh != null ? `${sl(voiding.amount_slsh)} (${money(voiding.amount)})` : money(voiding.amount)} on {voiding.entry_date}. The money is put back and the expense reversed.</>} onDone={list.reload} />}
    </div>
  );
}
