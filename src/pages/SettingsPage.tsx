import { useState } from 'react';
import { Settings, Trash2 } from 'lucide-react';
import { get, patch, post } from '../api';
import { useAuth } from '../contexts/AuthContext';
import { Field, PageHeader, useLoad, useSubmit } from '../components/ui';
import { Modal } from '../components/Modal';
import { clearPageCache } from '../api';

/** Owner settings shared by all businesses: the payment methods (each business keeps its own balance per method). */
export function SettingsPage() {
  const { reload } = useAuth();
  const methods = useLoad(() => get('/payment-methods'), []);
  const [newMethod, setNewMethod] = useState('');
  const { run, busy } = useSubmit();

  const addMethod = async () => {
    const r = await run(() => post('/payment-methods', { name: newMethod }), 'Payment method added');
    if (r) { setNewMethod(''); methods.reload(); reload(); }
  };
  const toggleMethod = async (m: any) => {
    const r = await run(() => patch(`/payment-methods/${m.id}`, { active: !m.active }), 'Saved');
    if (r) { methods.reload(); reload(); }
  };

  return (
    <div className="module-page">
      <PageHeader icon={<Settings size={22} />} title="Settings" subtitle="Shared by all three businesses" />
      <div className="panel">
        <div className="panel__header"><div><p>Payment methods</p><h2>How customers can pay</h2></div></div>
        <div className="row" style={{ marginBottom: 12 }}>
          {(methods.data ?? []).map((m: any) => (
            <span key={m.id} className="row" style={{ border: '1px solid var(--border)', borderRadius: 20, padding: '4px 6px 4px 12px' }}>
              <strong style={{ opacity: m.active ? 1 : 0.5 }}>{m.name}</strong>
              {m.id !== 'cash' && <button type="button" className="btn btn-ghost btn-xs" disabled={busy} onClick={() => toggleMethod(m)}>{m.active ? 'Turn off' : 'Turn on'}</button>}
            </span>
          ))}
        </div>
        <div className="row">
          <input className="form-input" style={{ maxWidth: 240 }} placeholder="e.g. Bank, Sahal, Premier Wallet" value={newMethod} onChange={(e) => setNewMethod(e.target.value)} />
          <button type="button" className="btn btn-primary btn-sm" disabled={busy || !newMethod.trim()} onClick={addMethod}>Add method</button>
        </div>
        <p className="small muted" style={{ marginTop: 8 }}>Each method is a separate money account in each business (e.g. Store Zaad and Fuel Station Zaad are different balances). Methods are never deleted, only turned off.</p>
      </div>
      <CleanStart />
    </div>
  );
}

/**
 * One-time clean start (owner): removes all test activity in every business before real use —
 * the same statements as scripts/wipe-test-data.sql. Once done it is gone for good.
 */
function CleanStart() {
  const status = useLoad(() => get('/admin/clean-start'), []);
  const [open, setOpen] = useState(false);
  const [password, setPassword] = useState('');
  const [word, setWord] = useState('');
  const { run, busy } = useSubmit();
  if (!status.data?.available) return null;
  const go = async () => {
    const r = await run(() => post('/admin/clean-start', { password, confirm: word }), 'Clean start done');
    if (r) { clearPageCache(); window.location.reload(); }
  };
  return (
    <div className="panel" style={{ borderColor: '#fecaca' }}>
      <div className="panel__header"><div><p>Before real use — one time only</p><h2>Clean start</h2></div>
        <button type="button" className="btn btn-danger" onClick={() => setOpen(true)}><Trash2 size={16} /> Delete all test data</button></div>
      <p className="small muted" style={{ margin: 0 }}>Clears every test sale, product, stock movement, purchase, expense, customer, supplier, closing and loss in all three businesses, so Reports and Profit Tracking start from zero. Users, roles, payment methods, settings and expense categories stay. After it is used this button disappears for good.</p>
      <Modal open={open} onClose={() => !busy && setOpen(false)} title="Delete all test data?" width="sm"
        footer={<><button type="button" className="btn btn-secondary" disabled={busy} onClick={() => setOpen(false)}>Cancel</button>
          <button type="button" className="btn btn-danger" disabled={busy || !password || word.trim().toUpperCase() !== 'DELETE'} onClick={go}><Trash2 size={15} /> {busy ? 'Deleting…' : 'Delete everything'}</button></>}>
        <div className="form-stack">
          <div className="mc-warn"><strong>This cannot be undone.</strong> In the store, restaurant and fuel station it removes: products and stock (with the test losses and damage), sales, returns, orders, purchases, expenses, debt payments, customers, suppliers, the books and every report figure, daily and shift closings, month locks, fuel shifts, sales, inventory and tanks, and the activity log.</div>
          <div className="mc-note">Kept: users and their roles, payment methods, settings (shift times, rate), expense categories, restaurant tables. Nobody is signed out. Sale numbers start again at #1.</div>
          <Field label="Your password"><input className="form-input" type="password" autoComplete="current-password" value={password} onChange={(e) => setPassword(e.target.value)} autoFocus /></Field>
          <Field label="Type DELETE to confirm"><input className="form-input" value={word} onChange={(e) => setWord(e.target.value)} /></Field>
        </div>
      </Modal>
    </div>
  );
}
