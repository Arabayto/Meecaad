import { useState } from 'react';
import { MessageCircle, Plus, Printer, RotateCcw, Trash2, Upload, UserCheck, Users } from 'lucide-react';
import { RemindAllModal, WhatsAppModal, remindedText } from '../components/WhatsAppReminder';
import { CustomerBulkUpload } from '../components/CustomerBulkUpload';
import { get, money, patch, post, slsh, toCents, toShillings } from '../api';
import { useAuth } from '../contexts/AuthContext';
import { Modal } from '../components/Modal';
import { StatusBadge } from '../components/StatusBadge';
import { BizTag, ErrorBox, Field, Money, MoneyInput, PageHeader, ReasonModal, Stat, addDays, useLoad, useSubmit } from '../components/ui';

/** Customers (what they owe us) or suppliers (what we owe them), per business. */
export function PartiesPage({ kind }: { kind: 'customers' | 'suppliers' }) {
  const { business, businessName, can, canIn, today } = useAuth();
  const isCustomers = kind === 'customers';
  // A portal shows only its own business's people; the owner admin sees everyone.
  const admin = !business;
  const scope: 'business' | 'all' = admin ? 'all' : 'business';
  const scopeId = admin ? 'all' : business;
  const list = useLoad(() => get(`/${kind}`, { business: scopeId }), [kind, scopeId]);
  const [search, setSearch] = useState('');
  const [showAll, setShowAll] = useState(true);   // people who have paid stay in the list (with $0)
  const [edit, setEdit] = useState<any>(null);
  const [paying, setPaying] = useState<any>(null);
  const [adding, setAdding] = useState<any>(null);
  const [bulk, setBulk] = useState(false);
  const [wa, setWa] = useState<any>(null);          // WhatsApp reminder to one customer
  const [waAll, setWaAll] = useState(false);       // WhatsApp reminders to everyone who owes
  const [cancelDebt, setCancelDebt] = useState<any>(null);
  const [statement, setStatement] = useState<any>(null);
  const [cancelPay, setCancelPay] = useState<any>(null);
  const [cancelSlsh, setCancelSlsh] = useState<any>(null);
  const [removing, setRemoving] = useState<any>(null);
  const [showDeleted, setShowDeleted] = useState(false);
  const deleted = useLoad(() => (showDeleted ? get(`/${kind}`, { business: scopeId, deleted: '1' }) : Promise.resolve(null)), [kind, scopeId, showDeleted]);
  const { run: runRestore, busy: restoring } = useSubmit();
  const restore = async (c: any) => {
    if (await runRestore(() => post(`/${kind}/${c.id}/restore`, {}), `${c.name} is back`)) { deleted.reload(); list.reload(); }
  };

  // Fuel station Sales get the customers without what they owe (the server sends no balances).
  const hidden = (list.data ?? []).some((c: any) => c.money_hidden);
  const rows = (list.data ?? []).filter((c: any) => (showAll || hidden || c.balance !== 0 || c.balance_slsh || search) && (!search || `${c.name} ${c.phone ?? ''}`.toLowerCase().includes(search.toLowerCase())));
  const total = (list.data ?? []).reduce((s: number, c: any) => s + c.balance, 0);
  // Shillings are their own total: never converted to dollars or added to them.
  const totalSlsh = (list.data ?? []).reduce((s: number, c: any) => s + (c.balance_slsh ?? 0), 0);
  const owingUsd = (list.data ?? []).filter((c: any) => c.balance > 0).length;
  const owingSlsh = (list.data ?? []).filter((c: any) => c.balance_slsh > 0).length;
  const openStatement = async (c: any) => setStatement(await get(`/${kind}/${c.id}/statement`, { business: scopeId }));
  const canPay = !admin && (isCustomers ? can('sell') || can('fuel') : can('purchase'));
  // WhatsApp debt reminders: in a business portal, for whoever gives credit or reads the reports there.
  const canRemind = isCustomers && !admin && !hidden && (can('sell') || can('fuel') || can('reports'));
  const canEdit = isCustomers ? can('sell') || can('fuel') || admin : can('purchase') || can('stock') || admin;

  return (
    <div className="module-page">
      <PageHeader icon={isCustomers ? <UserCheck size={22} /> : <Users size={22} />}
        title={isCustomers ? 'Customers & debts' : 'Suppliers'}
        subtitle={hidden ? 'Customers who buy on credit: add them, sell to them on credit, receive their payments' : `${isCustomers ? `Customers owe ${money(total)} and ${slsh(totalSlsh)}` : `We owe ${money(total)}`} — ${scope === 'all' ? 'all businesses' : businessName(business)}`}
        actions={(canEdit || canRemind) && !admin && <div className="row">
          {canRemind && <button type="button" className="btn btn-wa" onClick={() => setWaAll(true)}><MessageCircle size={16} /> WhatsApp reminders</button>}
          {isCustomers && canPay && <button type="button" className="btn btn-secondary" onClick={() => setBulk(true)}><Upload size={16} /> Bulk upload</button>}
          {canEdit && <button type="button" className="btn btn-primary" onClick={() => setEdit({})}>Add {isCustomers ? 'customer' : 'supplier'}</button>}
        </div>} />
      {isCustomers && !hidden && (
        <section className="stat-grid">
          <Stat label="Owed in dollars (USD)" value={money(total)} sub={`${owingUsd} ${owingUsd === 1 ? 'customer' : 'customers'} owe dollars`} />
          <Stat label="Owed in Shillings (SLSH)" value={slsh(totalSlsh)} sub={`${owingSlsh} ${owingSlsh === 1 ? 'customer' : 'customers'} owe Shillings`} />
        </section>
      )}
      <div className="panel">
        <div className="row row--between" style={{ marginBottom: 12 }}>
          <div className="row">
            <input className="form-input" style={{ maxWidth: 260 }} placeholder="Search name or phone" value={search} onChange={(e) => setSearch(e.target.value)} />
            {!hidden && <label className="row small"><input type="checkbox" checked={showAll} onChange={(e) => setShowAll(e.target.checked)} /> Show everyone (also with zero balance)</label>}
          </div>
          {admin && <span className="small muted">Each person belongs to the businesses shown. Edit to share one with another business.</span>}
        </div>
        <ErrorBox error={list.error} />
        <div className="table-wrap">
          <table className="parties-table">
            <thead><tr><th>Name</th>{admin && <th>Businesses</th>}<th className="hide-sm">Phone</th>{hidden ? null : <>{isCustomers ? <><th className="num">Owes (USD)</th><th className="num">Owes (SLSH)</th></> : <th className="num">We owe</th>}<th>Last {isCustomers ? 'credit' : 'purchase'}</th><th>Last payment</th></>}<th></th></tr></thead>
            <tbody>
              {rows.map((c: any) => {
                const lastActivity = c.last_payment ?? c.last_charge;
                const overdue = isCustomers && c.balance > 0 && lastActivity && lastActivity < addDays(today, -30);
                const owes = c.money_hidden || c.balance > 0 || (isCustomers && c.balance_slsh > 0);
                return (
                  <tr key={c.id} style={{ opacity: c.active ? 1 : 0.5 }}>
                    <td className="pt-name"><strong>{c.name}</strong> {overdue && <StatusBadge label="Overdue" tone="red" />}{c.phone && <div className="small muted show-sm pt-phone2">{c.phone}</div>}{c.notes && <div className="small muted">{c.notes}</div>}</td>
                    {admin && <td className="pt-biz"><div className="row">{(c.businesses ?? []).map((b: string) => <BizTag key={b} id={b} />)}</div></td>}
                    <td className="small hide-sm pt-phone">{c.phone}</td>
                    {!c.money_hidden && <>
                      <td className="num pt-usd" data-label={isCustomers ? 'USD' : 'We owe'}><Money c={c.balance} strong /></td>
                      {isCustomers && <td className="num pt-slsh" data-label="SLSH">{c.balance_slsh ? <strong>{slsh(c.balance_slsh)}</strong> : <span className="muted">—</span>}</td>}
                      <td className="small pt-last" data-label={`Last ${isCustomers ? 'credit' : 'purchase'}`}>{c.last_charge ?? '—'}</td>
                      <td className="small pt-last" data-label="Last payment">{c.last_payment ?? '—'}{isCustomers && c.last_reminded && <div className="wa-reminded">{remindedText(c, today)}</div>}</td>
                    </>}
                    <td className="pt-act">
                      <div className="row pt-btns">
                        {canPay && scope === 'business' && owes && <button type="button" className="btn btn-primary btn-xs" onClick={() => setPaying(c)}>{isCustomers ? 'Receive payment' : 'Pay'}</button>}
                        {canRemind && owes && <button type="button" className="btn btn-wa btn-xs" onClick={() => setWa(c)} aria-label={`WhatsApp reminder to ${c.name}`} title="Remind on WhatsApp"><MessageCircle size={13} /> WhatsApp</button>}
                        {canPay && isCustomers && scope === 'business' && <button type="button" className="btn btn-secondary btn-xs" onClick={() => setAdding(c)}><Plus size={13} /> Add debt</button>}
                        {!c.money_hidden && <button type="button" className="btn btn-ghost btn-xs" onClick={() => openStatement(c)}>{isCustomers ? 'Account' : 'Statement'}</button>}
                        {canEdit && <button type="button" className="btn btn-ghost btn-xs" onClick={() => setEdit(c)}>Edit</button>}
                        {canEdit && <button type="button" className="btn btn-ghost btn-xs btn-danger-text" onClick={() => setRemoving(c)} aria-label={`Delete ${c.name}`}><Trash2 size={13} /> Delete</button>}
                      </div>
                    </td>
                  </tr>
                );
              })}
              {!list.loading && !rows.length && <tr><td colSpan={(admin ? 7 : 6) + (isCustomers ? 1 : 0)} className="muted">{showAll ? 'Nobody added yet.' : `Nobody ${isCustomers ? 'owes money' : 'is owed money'}. Tick "Show everyone" to see all.`}</td></tr>}
            </tbody>
          </table>
        </div>
        {canEdit && (
          <div style={{ marginTop: 12 }}>
            <button type="button" className="btn btn-ghost btn-xs" onClick={() => setShowDeleted((x) => !x)}>{showDeleted ? 'Hide deleted' : `Deleted ${isCustomers ? 'customers' : 'suppliers'}`}</button>
            {showDeleted && (
              <div className="table-wrap" style={{ marginTop: 8 }}>
                <table>
                  <thead><tr><th>Name</th><th>Phone</th><th>Deleted</th><th></th></tr></thead>
                  <tbody>
                    {(deleted.data ?? []).map((c: any) => (
                      <tr key={c.id}>
                        <td><strong>{c.name}</strong></td><td className="small">{c.phone}</td><td className="small">{String(c.deleted_at ?? '').slice(0, 10)}</td>
                        <td style={{ textAlign: 'right' }}><button type="button" className="btn btn-ghost btn-xs" disabled={restoring} onClick={() => restore(c)}><RotateCcw size={13} /> Restore</button></td>
                      </tr>
                    ))}
                    {!deleted.loading && !(deleted.data ?? []).length && <tr><td colSpan={4} className="muted">Nothing deleted. People with no history are removed completely when deleted.</td></tr>}
                  </tbody>
                </table>
              </div>
            )}
          </div>
        )}
      </div>

      {removing && <DeletePartyModal kind={kind} party={removing} onClose={() => setRemoving(null)} onDone={() => { setRemoving(null); list.reload(); deleted.reload(); }} />}
      {edit && <EditModal kind={kind} party={edit} admin={admin} onClose={() => setEdit(null)} onDone={() => { setEdit(null); list.reload(); }} />}
      {wa && <WhatsAppModal customer={wa} onClose={() => setWa(null)} onSent={() => { setWa(null); list.reload(); }} />}
      {waAll && <RemindAllModal customers={list.data ?? []} onClose={() => setWaAll(false)} onSent={() => list.reload()} />}
      {bulk && <CustomerBulkUpload existing={list.data ?? []} onClose={() => setBulk(false)} onSaved={() => list.reload()} />}
      {adding && <AddDebtModal party={adding} onClose={() => setAdding(null)} onDone={() => { setAdding(null); list.reload(); }} />}
      {paying && <PayModal kind={kind} party={paying} onClose={() => setPaying(null)} onDone={() => { setPaying(null); list.reload(); }} />}
      <Modal open={Boolean(statement)} onClose={() => setStatement(null)} title={isCustomers ? 'Customer account' : 'Statement'} width="xl"
        footer={<button type="button" className="btn btn-primary" onClick={() => window.print()}><Printer size={16} /> Print</button>}>
        {statement && (
          <div className="print-area">
            <img className="print-only print-logo" src="/logo-full.svg" alt="Meecaad" />
            <h3 style={{ margin: '0 0 4px' }}>{(statement.customer ?? statement.supplier).name}</h3>
            <p className="muted small" style={{ marginTop: 0 }}>{scope === 'all' ? 'All businesses' : businessName(business)}{isCustomers ? '' : ` · balance ${money(statement.balance)} we owe`}</p>
            {isCustomers && (
              <section className="stat-grid" style={{ marginBottom: 12 }}>
                <Stat label="Owes in dollars (USD)" value={money(statement.balance)} tone={statement.balance > 0 ? 'red' : 'green'} />
                <Stat label="Owes in Shillings (SLSH)" value={slsh(statement.slsh?.balance)} tone={statement.slsh?.balance > 0 ? 'red' : 'green'} />
              </section>
            )}
            {isCustomers && <h4 style={{ margin: '4px 0 6px' }}>Dollars (USD)</h4>}
            <div className="table-wrap">
              <table>
                <thead><tr><th>Date</th><th>Business</th><th>Details</th><th className="num">{isCustomers ? 'Credit given' : 'Bought on credit'}</th><th className="num">Paid / returned</th><th className="num">Balance</th><th></th></tr></thead>
                <tbody>
                  {statement.lines.map((l: any, i: number) => (
                    <tr key={i}>
                      <td className="small">{l.entry_date}</td><td><BizTag id={l.business_id} /></td><td className="small" style={{ whiteSpace: 'normal', minWidth: 160 }}>{l.memo}</td>
                      <td className="num">{l.amount > 0 ? money(l.amount) : ''}</td><td className="num">{l.amount < 0 ? money(-l.amount) : ''}</td>
                      <td className="num"><strong>{money(l.balance)}</strong></td>
                      <td className="no-print">{/* a payment recorded by mistake can be cancelled (reason required) */}
                        {l.ref_type === 'money' && /_payment$/.test(l.type) && canIn('void', l.business_id) && !statement.lines.some((x: any) => x.ref_id === l.ref_id && x.type.endsWith('_void')) && (
                          <button type="button" className="btn btn-ghost btn-xs" onClick={() => setCancelPay(l)}>Cancel payment</button>
                        )}
                        {l.ref_type === 'debt' && l.type === 'manual_debt' && canIn('void', l.business_id) && !statement.lines.some((x: any) => x.ref_id === l.ref_id && x.type === 'manual_debt_void') && (
                          <button type="button" className="btn btn-ghost btn-xs" onClick={() => setCancelDebt(l)}>Cancel debt</button>
                        )}
                      </td>
                    </tr>
                  ))}
                  {!statement.lines.length && <tr><td colSpan={7} className="muted">No dollar transactions.</td></tr>}
                </tbody>
              </table>
            </div>
            {isCustomers && (
              <>
                <h4 style={{ margin: '16px 0 6px' }}>Shillings (SLSH)</h4>
                <div className="table-wrap">
                  <table>
                    <thead><tr><th>Date</th><th>Business</th><th>Details</th><th className="num">Debt</th><th className="num">Paid</th><th className="num">Balance</th><th></th></tr></thead>
                    <tbody>
                      {(statement.slsh?.lines ?? []).map((l: any) => (
                        <tr key={l.id} style={l.status === 'voided' ? { opacity: 0.5, textDecoration: 'line-through' } : undefined}>
                          <td className="small">{l.entry_date}</td><td><BizTag id={l.business_id} /></td>
                          <td className="small" style={{ whiteSpace: 'normal', minWidth: 160 }}>{l.kind === 'debt' ? 'Debt' : `Payment${l.method_name ? ` (${l.method_name})` : ''}`}{l.note ? ` — ${l.note}` : ''}{l.status === 'voided' ? ` · cancelled: ${l.void_reason}` : ''}</td>
                          <td className="num">{l.kind === 'debt' ? slsh(l.amount) : ''}</td><td className="num">{l.kind === 'payment' ? slsh(l.amount) : ''}</td>
                          <td className="num"><strong>{slsh(l.balance)}</strong></td>
                          <td className="no-print">{l.status === 'completed' && canIn('void', l.business_id) && <button type="button" className="btn btn-ghost btn-xs" onClick={() => setCancelSlsh(l)}>Cancel {l.kind}</button>}</td>
                        </tr>
                      ))}
                      {!(statement.slsh?.lines ?? []).length && <tr><td colSpan={7} className="muted">No Shilling transactions.</td></tr>}
                    </tbody>
                  </table>
                </div>
              </>
            )}
          </div>
        )}
      </Modal>
      {cancelSlsh && <ReasonModal open onClose={() => setCancelSlsh(null)} title={`Cancel this Shilling ${cancelSlsh.kind}?`} action={`/slsh/${cancelSlsh.id}/void`} confirmLabel={`Cancel ${cancelSlsh.kind}`}
        message={<>{slsh(cancelSlsh.amount)} on {cancelSlsh.entry_date}. {cancelSlsh.kind === 'debt' ? 'It comes off what the customer owes in Shillings.' : 'The Shilling debt comes back.'}</>}
        onDone={() => { setCancelSlsh(null); setStatement(null); list.reload(); }} />}
      {cancelDebt && <ReasonModal open onClose={() => setCancelDebt(null)} title="Cancel this debt?" action={`/debts/${cancelDebt.ref_id}/void`} confirmLabel="Cancel debt"
        message={<>{money(cancelDebt.amount)} added on {cancelDebt.entry_date}. Use this only for a debt added by mistake: it comes off what the customer owes.</>}
        onDone={() => { setCancelDebt(null); setStatement(null); list.reload(); }} />}
      {cancelPay && <ReasonModal open onClose={() => setCancelPay(null)} title="Cancel this payment?" action={`/money/${cancelPay.ref_id}/void`} confirmLabel="Cancel payment"
        message={<>{money(-cancelPay.amount)} on {cancelPay.entry_date}. The money is taken back out and the debt comes back.</>}
        onDone={() => { setCancelPay(null); setStatement(null); list.reload(); }} />}
    </div>
  );
}

function EditModal({ kind, party, admin, onClose, onDone }: { kind: string; party: any; admin: boolean; onClose: () => void; onDone: () => void }) {
  const { business, businesses, businessName } = useAuth();
  const [f, setF] = useState({ name: party.name ?? '', phone: party.phone ?? '', notes: party.notes ?? '', active: party.active ?? 1, businesses: (party.businesses ?? []) as string[] });
  const [owes, setOwes] = useState('');
  const [owesSlsh, setOwesSlsh] = useState('');
  const [debtNote, setDebtNote] = useState('');
  const newCustomer = kind === 'customers' && !party.id && !admin;
  const { run, busy } = useSubmit();
  const save = async () => {
    // New records belong to this portal's business; only the owner (admin) shares a record with other businesses.
    const { businesses: links, ...rest } = f;
    const debt = newCustomer ? { ...(toCents(owes) > 0 ? { openingDebt: toCents(owes) } : {}), ...(toShillings(owesSlsh) > 0 ? { openingDebtSlsh: toShillings(owesSlsh) } : {}), debtNote } : {};
    const r = await run((key) => (party.id ? patch(`/${kind}/${party.id}`, admin ? f : rest) : post(`/${kind}`, { ...rest, ...debt, business }, key)), 'Saved');
    if (r) onDone();
  };
  return (
    <Modal open onClose={onClose} title={party.id ? `Edit ${party.name}` : 'Add'} width="sm"
      footer={<><button type="button" className="btn btn-secondary" onClick={onClose}>Cancel</button><button type="button" className="btn btn-primary" disabled={busy || !f.name.trim()} onClick={save}>Save</button></>}>
      <div className="form-stack">
        <Field label="Name"><input className="form-input" value={f.name} onChange={(e) => setF({ ...f, name: e.target.value })} autoFocus /></Field>
        <Field label="Phone"><input className="form-input" value={f.phone} onChange={(e) => setF({ ...f, phone: e.target.value })} /></Field>
        <Field label="Notes"><input className="form-input" value={f.notes} onChange={(e) => setF({ ...f, notes: e.target.value })} /></Field>
        {newCustomer && (
          <div className="form-row">
            <Field label="Already owes in USD (optional)" hint="An old debt, e.g. from the notebook. Not a sale."><MoneyInput value={owes} onChange={setOwes} /></Field>
            <Field label="Already owes in SLSH (optional)" hint="Kept apart from the dollars."><SlshInput value={owesSlsh} onChange={setOwesSlsh} /></Field>
          </div>
        )}
        {newCustomer && (toCents(owes) > 0 || toShillings(owesSlsh) > 0) && (
          <Field label="What for"><input className="form-input" placeholder="Old debt" value={debtNote} onChange={(e) => setDebtNote(e.target.value)} /></Field>
        )}
        {party.id && <label className="row"><input type="checkbox" checked={Boolean(f.active)} onChange={(e) => setF({ ...f, active: e.target.checked ? 1 : 0 })} /> Active</label>}
        {admin && party.id && (
          <Field label="Belongs to" hint="Only these businesses see this person. It can be removed from a business only when nothing is owed there.">
            <div className="row">{businesses.map((b) => (
              <label key={b.id} className="row small"><input type="checkbox" checked={f.businesses.includes(b.id)}
                onChange={(e) => setF({ ...f, businesses: e.target.checked ? [...f.businesses, b.id] : f.businesses.filter((x) => x !== b.id) })} /> {businessName(b.id)}</label>
            ))}</div>
          </Field>
        )}
      </div>
    </Modal>
  );
}

/** Whole Shillings: "15,000". */
function SlshInput({ value, onChange, autoFocus }: { value: string; onChange: (v: string) => void; autoFocus?: boolean }) {
  return (
    <div className="input-addon">
      <input className="form-input" inputMode="numeric" placeholder="0" value={value} autoFocus={autoFocus}
        onChange={(e) => { const d = e.target.value.replace(/[^0-9]/g, ''); onChange(d ? Number(d).toLocaleString('en-US') : ''); }} />
      <span className="input-addon__suffix">SLSH</span>
    </div>
  );
}

/** Dollars or Shillings: the two debts are separate, each paid in its own currency. */
function CurrencyPick({ value, onChange, usd, sl }: { value: 'USD' | 'SLSH'; onChange: (c: 'USD' | 'SLSH') => void; usd?: string; sl?: string }) {
  return (
    <div className="seg" role="radiogroup" aria-label="Currency">
      {(['USD', 'SLSH'] as const).map((c) => (
        <button key={c} type="button" role="radio" aria-checked={value === c} className={`seg__btn ${value === c ? 'seg__btn--on' : ''}`} onClick={() => onChange(c)}>
          {c === 'USD' ? 'Dollars (USD)' : 'Shillings (SLSH)'}{(c === 'USD' ? usd : sl) && <span className="seg__sub">{c === 'USD' ? usd : sl}</span>}
        </button>
      ))}
    </div>
  );
}

function PayModal({ kind, party, onClose, onDone }: { kind: string; party: any; onClose: () => void; onDone: () => void }) {
  const { business, businessName, activeMethods, today } = useAuth();
  const isCustomers = kind === 'customers';
  const hidden = Boolean(party.money_hidden);   // fuel Sales: type what the customer hands over; the server checks it
  const owedSlsh = isCustomers ? party.balance_slsh ?? 0 : 0;
  const [currency, setCurrency] = useState<'USD' | 'SLSH'>(hidden || party.balance > 0 || !owedSlsh ? 'USD' : 'SLSH');
  const usd = currency === 'USD';
  const owed = usd ? party.balance : owedSlsh;
  const fmt = usd ? money : slsh;
  const full = (c: 'USD' | 'SLSH') => (c === 'USD' ? (party.balance / 100).toFixed(2) : owedSlsh.toLocaleString('en-US'));
  const [amount, setAmount] = useState(hidden ? '' : full(currency));
  const [method, setMethod] = useState('cash');
  const [note, setNote] = useState('');
  const [date, setDate] = useState(today);
  const { run, busy } = useSubmit();
  const value = usd ? toCents(amount) : toShillings(amount);
  const pick = (c: 'USD' | 'SLSH') => { setCurrency(c); setAmount(hidden ? '' : full(c)); };
  const save = async () => {
    const r = await run((key) => post('/money', {
      type: isCustomers ? 'customer_payment' : 'supplier_payment', business, date, method, amount: value, note, currency,
      [isCustomers ? 'customer' : 'supplier']: party.id,
    }, key), 'Payment saved');
    if (r) onDone();
  };
  return (
    <Modal open onClose={onClose} title={isCustomers ? `Receive payment from ${party.name}` : `Pay ${party.name}`} width="sm"
      footer={<><button type="button" className="btn btn-secondary" onClick={onClose}>Cancel</button>
        <button type="button" className="btn btn-primary" disabled={busy || value <= 0 || (!hidden && value > owed)} onClick={save}>Save payment</button></>}>
      <div className="form-stack">
        {isCustomers && <CurrencyPick value={currency} onChange={pick} usd={hidden ? 'Dollars' : `owes ${money(party.balance)}`} sl={hidden ? 'Shillings' : `owes ${slsh(owedSlsh)}`} />}
        {hidden ? <div className="mc-note">Type what {party.name} pays you now. It reduces their debt.</div> : <div className="mc-note">{isCustomers ? `${party.name} owes ${businessName(business)}` : `${businessName(business)} owes ${party.name}`} <strong>{fmt(owed)}</strong>{isCustomers ? (usd ? ' (dollars)' : ' (Shillings)') : ''}. This payment reduces the debt — it is not a new sale{isCustomers ? '' : ' or expense'}.{isCustomers ? ' Dollars and Shillings are paid separately.' : ''}</div>}
        <div className="form-row">
          <Field label={usd ? 'Amount (USD)' : 'Amount (SLSH)'}>{usd ? <MoneyInput value={amount} onChange={setAmount} autoFocus /> : <SlshInput value={amount} onChange={setAmount} autoFocus />}</Field>
          <Field label={isCustomers ? 'Received in' : 'Paid from'}><select className="form-select" value={method} onChange={(e) => setMethod(e.target.value)}>{activeMethods.map((m) => <option key={m.id} value={m.id}>{m.name}</option>)}</select></Field>
        </div>
        <div className="form-row">
          <Field label="Date"><input type="date" className="form-input" value={date} max={today} onChange={(e) => setDate(e.target.value)} /></Field>
          <Field label="Note"><input className="form-input" value={note} onChange={(e) => setNote(e.target.value)} /></Field>
        </div>
        {!hidden && <div className="row">
          <button type="button" className="btn btn-ghost btn-xs" onClick={() => setAmount(full(currency))}>All {fmt(owed)}</button>
          <button type="button" className="btn btn-ghost btn-xs" onClick={() => setAmount(usd ? (Math.round(owed / 2) / 100).toFixed(2) : Math.round(owed / 2).toLocaleString('en-US'))}>Half</button>
          <span className="small muted">Paying part of it is fine: the rest stays owed.</span>
        </div>}
        {hidden ? null : value > owed
          ? <div className="mc-error">More than the balance.</div>
          : value > 0 && <div className={value === owed ? 'mc-note' : 'mc-warn'}>{value === owed ? <>Paid in full — {party.name} will owe nothing in {usd ? 'dollars' : 'Shillings'}.</> : <>Part payment — {party.name} will still owe <strong>{fmt(owed - value)}</strong>.</>}</div>}
      </div>
    </Modal>
  );
}

function DeletePartyModal({ kind, party, onClose, onDone }: { kind: 'customers' | 'suppliers'; party: any; onClose: () => void; onDone: () => void }) {
  const { run, busy } = useSubmit();
  const isCustomers = kind === 'customers';
  const owes = !party.money_hidden && (party.balance !== 0 || Boolean(party.balance_slsh));   // hidden: the server checks it
  const remove = async () => {
    if (await run((key) => post(`/${kind}/${party.id}/delete`, {}, key), `${party.name} deleted`)) onDone();
  };
  return (
    <Modal open onClose={onClose} title={`Delete ${party.name}?`} width="sm"
      footer={<><button type="button" className="btn btn-secondary" onClick={onClose}>Cancel</button>
        <button type="button" className="btn btn-danger" disabled={busy || owes} onClick={remove}><Trash2 size={15} /> Delete</button></>}>
      {owes
        ? <div className="mc-error">{isCustomers ? `${party.name} still owes ${[party.balance ? money(party.balance) : '', party.balance_slsh ? slsh(party.balance_slsh) : ''].filter(Boolean).join(' and ')}. Receive the payment first.` : `We still owe ${party.name} ${money(Math.abs(party.balance))}. Pay it first.`}</div>
        : <p style={{ margin: 0 }}>{party.name} disappears from this list and from the {isCustomers ? 'customer' : 'supplier'} pickers. If they appear in past {isCustomers ? 'sales or payments' : 'purchases or payments'}, those stay as they are and you can bring them back from <strong>Deleted</strong>; otherwise they are removed completely.</p>}
    </Modal>
  );
}

/** A debt that did not come from a sale: an old debt from the notebook, goods given outside the till — in dollars or in Shillings. */
function AddDebtModal({ party, onClose, onDone }: { party: any; onClose: () => void; onDone: () => void }) {
  const { business, businessName, today } = useAuth();
  const [currency, setCurrency] = useState<'USD' | 'SLSH'>('USD');
  const [amount, setAmount] = useState('');
  const [note, setNote] = useState('');
  const [date, setDate] = useState(today);
  const { run, busy } = useSubmit();
  const usd = currency === 'USD';
  const value = usd ? toCents(amount) : toShillings(amount);
  const now = usd ? party.balance : party.balance_slsh ?? 0;
  const fmt = usd ? money : slsh;
  const save = async () => {
    if (await run((key) => post(`/customers/${party.id}/debt`, { business, amount: value, currency, date, note }, key), 'Debt added')) onDone();
  };
  return (
    <Modal open onClose={onClose} title={`Add debt — ${party.name}`} width="sm"
      footer={<><button type="button" className="btn btn-secondary" onClick={onClose}>Cancel</button>
        <button type="button" className="btn btn-primary" disabled={busy || value <= 0} onClick={save}>Add debt</button></>}>
      <div className="form-stack">
        <CurrencyPick value={currency} onChange={(c) => { setCurrency(c); setAmount(''); }} usd={party.money_hidden ? 'Dollars' : `owes ${money(party.balance)}`} sl={party.money_hidden ? 'Shillings' : `owes ${slsh(party.balance_slsh)}`} />
        {!party.money_hidden && <div className="mc-note">{party.name} owes {businessName(business)} <strong>{money(party.balance)}</strong> and <strong>{slsh(party.balance_slsh)}</strong> now — two separate debts. Use this for a debt that is not a sale here, e.g. an old debt from the notebook. It is not counted as a sale or profit, and no money leaves the till.</div>}
        <div className="form-row">
          <Field label={usd ? 'Amount owed (USD)' : 'Amount owed (SLSH)'}>{usd ? <MoneyInput value={amount} onChange={setAmount} autoFocus /> : <SlshInput value={amount} onChange={setAmount} autoFocus />}</Field>
          <Field label="Date"><input type="date" className="form-input" value={date} max={today} onChange={(e) => setDate(e.target.value)} /></Field>
        </div>
        <Field label="What for"><input className="form-input" placeholder="Old debt" value={note} onChange={(e) => setNote(e.target.value)} /></Field>
        {value > 0 && !party.money_hidden && <div className="mc-warn">After this, {party.name} owes <strong>{fmt(now + value)}</strong> in {usd ? 'dollars' : 'Shillings'}.</div>}
      </div>
    </Modal>
  );
}
