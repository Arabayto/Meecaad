import { useState } from 'react';
import { Plus, Printer, RotateCcw, Trash2, Upload, UserCheck, Users } from 'lucide-react';
import { CustomerBulkUpload } from '../components/CustomerBulkUpload';
import { get, money, patch, post, toCents } from '../api';
import { useAuth } from '../contexts/AuthContext';
import { Modal } from '../components/Modal';
import { StatusBadge } from '../components/StatusBadge';
import { BizTag, ErrorBox, Field, Money, MoneyInput, PageHeader, ReasonModal, addDays, useLoad, useSubmit } from '../components/ui';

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
  const [cancelDebt, setCancelDebt] = useState<any>(null);
  const [statement, setStatement] = useState<any>(null);
  const [cancelPay, setCancelPay] = useState<any>(null);
  const [removing, setRemoving] = useState<any>(null);
  const [showDeleted, setShowDeleted] = useState(false);
  const deleted = useLoad(() => (showDeleted ? get(`/${kind}`, { business: scopeId, deleted: '1' }) : Promise.resolve(null)), [kind, scopeId, showDeleted]);
  const { run: runRestore, busy: restoring } = useSubmit();
  const restore = async (c: any) => {
    if (await runRestore(() => post(`/${kind}/${c.id}/restore`, {}), `${c.name} is back`)) { deleted.reload(); list.reload(); }
  };

  const rows = (list.data ?? []).filter((c: any) => (showAll || c.balance !== 0 || search) && (!search || `${c.name} ${c.phone ?? ''}`.toLowerCase().includes(search.toLowerCase())));
  const total = (list.data ?? []).reduce((s: number, c: any) => s + c.balance, 0);
  const canPay = !admin && (isCustomers ? can('sell') || can('fuel') : can('purchase'));
  const canEdit = isCustomers ? can('sell') || can('fuel') || admin : can('purchase') || can('stock') || admin;

  return (
    <div className="module-page">
      <PageHeader icon={isCustomers ? <UserCheck size={22} /> : <Users size={22} />}
        title={isCustomers ? 'Customers & debts' : 'Suppliers'}
        subtitle={`${isCustomers ? 'Customers owe' : 'We owe'} ${money(total)} — ${scope === 'all' ? 'all businesses' : businessName(business)}`}
        actions={canEdit && !admin && <div className="row">
          {isCustomers && canPay && <button type="button" className="btn btn-secondary" onClick={() => setBulk(true)}><Upload size={16} /> Bulk upload</button>}
          <button type="button" className="btn btn-primary" onClick={() => setEdit({})}>Add {isCustomers ? 'customer' : 'supplier'}</button>
        </div>} />
      <div className="panel">
        <div className="row row--between" style={{ marginBottom: 12 }}>
          <div className="row">
            <input className="form-input" style={{ maxWidth: 260 }} placeholder="Search name or phone" value={search} onChange={(e) => setSearch(e.target.value)} />
            <label className="row small"><input type="checkbox" checked={showAll} onChange={(e) => setShowAll(e.target.checked)} /> Show everyone (also with zero balance)</label>
          </div>
          {admin && <span className="small muted">Each person belongs to the businesses shown. Edit to share one with another business.</span>}
        </div>
        <ErrorBox error={list.error} />
        <div className="table-wrap">
          <table>
            <thead><tr><th>Name</th>{admin && <th>Businesses</th>}<th>Phone</th><th className="num">{isCustomers ? 'Owes us' : 'We owe'}</th><th>Last {isCustomers ? 'credit' : 'purchase'}</th><th>Last payment</th><th></th></tr></thead>
            <tbody>
              {rows.map((c: any) => {
                const lastActivity = c.last_payment ?? c.last_charge;
                const overdue = isCustomers && c.balance > 0 && lastActivity && lastActivity < addDays(today, -30);
                return (
                  <tr key={c.id} style={{ opacity: c.active ? 1 : 0.5 }}>
                    <td><strong>{c.name}</strong> {overdue && <StatusBadge label="Overdue" tone="red" />}{c.notes && <div className="small muted">{c.notes}</div>}</td>
                    {admin && <td><div className="row">{(c.businesses ?? []).map((b: string) => <BizTag key={b} id={b} />)}</div></td>}
                    <td className="small">{c.phone}</td>
                    <td className="num"><Money c={c.balance} strong /></td>
                    <td className="small">{c.last_charge ?? '—'}</td>
                    <td className="small">{c.last_payment ?? '—'}</td>
                    <td>
                      <div className="row" style={{ justifyContent: 'flex-end', flexWrap: 'nowrap' }}>
                        {canPay && scope === 'business' && c.balance > 0 && <button type="button" className="btn btn-primary btn-xs" onClick={() => setPaying(c)}>{isCustomers ? 'Receive payment' : 'Pay'}</button>}
                        {canPay && isCustomers && scope === 'business' && <button type="button" className="btn btn-secondary btn-xs" onClick={() => setAdding(c)}><Plus size={13} /> Add debt</button>}
                        <button type="button" className="btn btn-ghost btn-xs" onClick={async () => setStatement(await get(`/${kind}/${c.id}/statement`, { business: scopeId }))}>Statement</button>
                        {canEdit && <button type="button" className="btn btn-ghost btn-xs" onClick={() => setEdit(c)}>Edit</button>}
                        {canEdit && <button type="button" className="btn btn-ghost btn-xs btn-danger-text" onClick={() => setRemoving(c)} aria-label={`Delete ${c.name}`}><Trash2 size={13} /> Delete</button>}
                      </div>
                    </td>
                  </tr>
                );
              })}
              {!list.loading && !rows.length && <tr><td colSpan={admin ? 7 : 6} className="muted">{showAll ? 'Nobody added yet.' : `Nobody ${isCustomers ? 'owes money' : 'is owed money'}. Tick "Show everyone" to see all.`}</td></tr>}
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
      {bulk && <CustomerBulkUpload existing={list.data ?? []} onClose={() => setBulk(false)} onSaved={() => list.reload()} />}
      {adding && <AddDebtModal party={adding} onClose={() => setAdding(null)} onDone={() => { setAdding(null); list.reload(); }} />}
      {paying && <PayModal kind={kind} party={paying} onClose={() => setPaying(null)} onDone={() => { setPaying(null); list.reload(); }} />}
      <Modal open={Boolean(statement)} onClose={() => setStatement(null)} title="Statement" width="lg"
        footer={<button type="button" className="btn btn-primary" onClick={() => window.print()}><Printer size={16} /> Print</button>}>
        {statement && (
          <div className="print-area">
            <img className="print-only print-logo" src="/logo-full.svg" alt="Meecaad" />
            <h3 style={{ margin: '0 0 4px' }}>{(statement.customer ?? statement.supplier).name}</h3>
            <p className="muted small">{scope === 'all' ? 'All businesses' : businessName(business)} · balance {money(statement.balance)} {isCustomers ? 'owed to us' : 'we owe'}</p>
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
                  {!statement.lines.length && <tr><td colSpan={7} className="muted">No transactions.</td></tr>}
                </tbody>
              </table>
            </div>
          </div>
        )}
      </Modal>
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
  const [debtNote, setDebtNote] = useState('');
  const newCustomer = kind === 'customers' && !party.id && !admin;
  const { run, busy } = useSubmit();
  const save = async () => {
    // New records belong to this portal's business; only the owner (admin) shares a record with other businesses.
    const { businesses: links, ...rest } = f;
    const debt = newCustomer && toCents(owes) > 0 ? { openingDebt: toCents(owes), debtNote } : {};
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
            <Field label="Already owes (optional)" hint="An old debt, e.g. from the notebook. Not a sale."><MoneyInput value={owes} onChange={setOwes} /></Field>
            <Field label="What for"><input className="form-input" placeholder="Old debt" value={debtNote} onChange={(e) => setDebtNote(e.target.value)} /></Field>
          </div>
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

function PayModal({ kind, party, onClose, onDone }: { kind: string; party: any; onClose: () => void; onDone: () => void }) {
  const { business, businessName, activeMethods, today } = useAuth();
  const isCustomers = kind === 'customers';
  const [amount, setAmount] = useState((party.balance / 100).toFixed(2));
  const [method, setMethod] = useState('cash');
  const [note, setNote] = useState('');
  const [date, setDate] = useState(today);
  const { run, busy } = useSubmit();
  const save = async () => {
    const r = await run((key) => post('/money', {
      type: isCustomers ? 'customer_payment' : 'supplier_payment', business, date, method, amount: toCents(amount), note,
      [isCustomers ? 'customer' : 'supplier']: party.id,
    }, key), 'Payment saved');
    if (r) onDone();
  };
  return (
    <Modal open onClose={onClose} title={isCustomers ? `Receive payment from ${party.name}` : `Pay ${party.name}`} width="sm"
      footer={<><button type="button" className="btn btn-secondary" onClick={onClose}>Cancel</button>
        <button type="button" className="btn btn-primary" disabled={busy || toCents(amount) <= 0 || toCents(amount) > party.balance} onClick={save}>Save payment</button></>}>
      <div className="form-stack">
        <div className="mc-note">{isCustomers ? `${party.name} owes ${businessName(business)}` : `${businessName(business)} owes ${party.name}`} <strong>{money(party.balance)}</strong>. This payment reduces the debt — it is not a new sale{isCustomers ? '' : ' or expense'}.</div>
        <div className="form-row">
          <Field label="Amount"><MoneyInput value={amount} onChange={setAmount} autoFocus /></Field>
          <Field label={isCustomers ? 'Received in' : 'Paid from'}><select className="form-select" value={method} onChange={(e) => setMethod(e.target.value)}>{activeMethods.map((m) => <option key={m.id} value={m.id}>{m.name}</option>)}</select></Field>
        </div>
        <div className="form-row">
          <Field label="Date"><input type="date" className="form-input" value={date} max={today} onChange={(e) => setDate(e.target.value)} /></Field>
          <Field label="Note"><input className="form-input" value={note} onChange={(e) => setNote(e.target.value)} /></Field>
        </div>
        <div className="row">
          <button type="button" className="btn btn-ghost btn-xs" onClick={() => setAmount((party.balance / 100).toFixed(2))}>All {money(party.balance)}</button>
          <button type="button" className="btn btn-ghost btn-xs" onClick={() => setAmount((Math.round(party.balance / 2) / 100).toFixed(2))}>Half</button>
          <span className="small muted">Paying part of it is fine: the rest stays owed.</span>
        </div>
        {toCents(amount) > party.balance
          ? <div className="mc-error">More than the balance.</div>
          : toCents(amount) > 0 && <div className={toCents(amount) === party.balance ? 'mc-note' : 'mc-warn'}>{toCents(amount) === party.balance ? <>Paid in full — {party.name} will owe nothing.</> : <>Part payment — {party.name} will still owe <strong>{money(party.balance - toCents(amount))}</strong>.</>}</div>}
      </div>
    </Modal>
  );
}

function DeletePartyModal({ kind, party, onClose, onDone }: { kind: 'customers' | 'suppliers'; party: any; onClose: () => void; onDone: () => void }) {
  const { run, busy } = useSubmit();
  const isCustomers = kind === 'customers';
  const owes = party.balance !== 0;
  const remove = async () => {
    if (await run((key) => post(`/${kind}/${party.id}/delete`, {}, key), `${party.name} deleted`)) onDone();
  };
  return (
    <Modal open onClose={onClose} title={`Delete ${party.name}?`} width="sm"
      footer={<><button type="button" className="btn btn-secondary" onClick={onClose}>Cancel</button>
        <button type="button" className="btn btn-danger" disabled={busy || owes} onClick={remove}><Trash2 size={15} /> Delete</button></>}>
      {owes
        ? <div className="mc-error">{isCustomers ? `${party.name} still owes ${money(Math.abs(party.balance))}. Receive the payment first.` : `We still owe ${party.name} ${money(Math.abs(party.balance))}. Pay it first.`}</div>
        : <p style={{ margin: 0 }}>{party.name} disappears from this list and from the {isCustomers ? 'customer' : 'supplier'} pickers. If they appear in past {isCustomers ? 'sales or payments' : 'purchases or payments'}, those stay as they are and you can bring them back from <strong>Deleted</strong>; otherwise they are removed completely.</p>}
    </Modal>
  );
}

/** A debt that did not come from a sale: an old debt from the notebook, goods given outside the till. */
function AddDebtModal({ party, onClose, onDone }: { party: any; onClose: () => void; onDone: () => void }) {
  const { business, businessName, today } = useAuth();
  const [amount, setAmount] = useState('');
  const [note, setNote] = useState('');
  const [date, setDate] = useState(today);
  const { run, busy } = useSubmit();
  const cents = toCents(amount);
  const save = async () => {
    if (await run((key) => post(`/customers/${party.id}/debt`, { business, amount: cents, date, note }, key), 'Debt added')) onDone();
  };
  return (
    <Modal open onClose={onClose} title={`Add debt — ${party.name}`} width="sm"
      footer={<><button type="button" className="btn btn-secondary" onClick={onClose}>Cancel</button>
        <button type="button" className="btn btn-primary" disabled={busy || cents <= 0} onClick={save}>Add debt</button></>}>
      <div className="form-stack">
        <div className="mc-note">{party.name} owes {businessName(business)} <strong>{money(party.balance)}</strong> now. Use this for a debt that is not a sale here, e.g. an old debt from the notebook. It is not counted as a sale or profit, and no money leaves the till.</div>
        <div className="form-row">
          <Field label="Amount owed"><MoneyInput value={amount} onChange={setAmount} autoFocus /></Field>
          <Field label="Date"><input type="date" className="form-input" value={date} max={today} onChange={(e) => setDate(e.target.value)} /></Field>
        </div>
        <Field label="What for"><input className="form-input" placeholder="Old debt" value={note} onChange={(e) => setNote(e.target.value)} /></Field>
        {cents > 0 && <div className="mc-warn">After this, {party.name} owes <strong>{money(party.balance + cents)}</strong>.</div>}
      </div>
    </Modal>
  );
}
