// WhatsApp debt reminders (store, restaurant, fuel station): opens WhatsApp (wa.me) with the message
// ready for the customer who owes; staff press Send in WhatsApp. Each reminder is recorded.
import { useState } from 'react';
import { Check, MessageCircle, RotateCcw, Send } from 'lucide-react';
import { get, money, patch, post, slsh } from '../api';
import { useAuth } from '../contexts/AuthContext';
import { Modal } from './Modal';
import { ErrorBox, Field, useLoad, useSubmit } from './ui';

/**
 * A phone number as WhatsApp wants it: country code + number, digits only.
 * "063 4123456" → 252634123456 · "+252 63 412 3456" → 252634123456 · "00252…" → 252…
 * Returns '' when it is too short to be a phone number.
 */
export function waNumber(phone: string | null | undefined, country = '252') {
  let d = String(phone ?? '').replace(/\D/g, '');
  if (d.startsWith('00')) d = d.slice(2);
  else if (d.startsWith(country)) { /* already international */ }
  else if (d.startsWith('0')) d = country + d.replace(/^0+/, '');
  else if (d.length <= 9) d = country + d;
  return d.length >= 7 && d.length <= 15 ? d : '';
}

/** "$12.50 + 45,000 SLSH": what the customer owes, both currencies, never added together. */
export function owedText(usdCents: number, sl: number) {
  return [usdCents > 0 ? money(usdCents) : '', sl > 0 ? slsh(sl) : ''].filter(Boolean).join(' + ') || money(0);
}

export function fillTemplate(t: string, v: { name: string; usd: number; sl: number; business: string }) {
  return t.replace(/\{name\}/g, v.name).replace(/\{amount\}/g, owedText(v.usd, v.sl))
    .replace(/\{usd\}/g, money(Math.max(v.usd, 0))).replace(/\{slsh\}/g, slsh(Math.max(v.sl, 0))).replace(/\{business\}/g, v.business);
}

export const waUrl = (number: string, text: string) => `https://wa.me/${number}?text=${encodeURIComponent(text)}`;

/** Open WhatsApp in a new tab (on a phone the WhatsApp app opens); if the browser blocks it, go there in this tab. */
function openWhatsApp(url: string) {
  const win = window.open(url, '_blank');
  if (win) win.opener = null;
  else window.location.href = url;
}

const ago = (iso: string | null | undefined, today: string) => {
  if (!iso) return '';
  const d = Math.round((Date.parse(today) - Date.parse(iso.slice(0, 10))) / 864e5);
  return d <= 0 ? 'today' : d === 1 ? 'yesterday' : `${d} days ago`;
};
export const remindedText = (c: any, today: string) => (c.last_reminded ? `Reminded ${ago(c.last_reminded, today)}${c.reminders > 1 ? ` (${c.reminders}×)` : ''}` : '');

function useReminderSettings(business: string) {
  return useLoad(() => get('/reminders/settings', { business }), [business]);
}

/** One customer: check the phone and the message, then open WhatsApp. The phone can be saved to the customer. */
export function WhatsAppModal({ customer, onClose, onSent }: { customer: any; onClose: () => void; onSent: () => void }) {
  const { business, businessName } = useAuth();
  const s = useReminderSettings(business!);
  const [phone, setPhone] = useState<string>(customer.phone ?? '');
  const [text, setText] = useState<string | null>(null);
  const { run, busy } = useSubmit();
  const country = s.data?.country ?? '252';
  const number = waNumber(phone, country);
  const message = text ?? (s.data ? fillTemplate(s.data.template, { name: customer.name, usd: customer.balance, sl: customer.balance_slsh ?? 0, business: businessName(business!) }) : '');
  const send = async () => {
    // Open WhatsApp straight away (in the same tap, so the browser allows it), then record the reminder.
    openWhatsApp(waUrl(number, message));
    const ok = await run(async (key) => {
      if (phone.trim() !== String(customer.phone ?? '').trim()) await patch(`/customers/${customer.id}`, { phone: phone.trim() });
      return post(`/customers/${customer.id}/remind`, { business, phone: number }, key);
    }, 'Reminder recorded');
    if (ok) onSent();
  };
  return (
    <Modal open onClose={onClose} title={`WhatsApp reminder — ${customer.name}`} width="md"
      footer={<><button type="button" className="btn btn-secondary" onClick={onClose}>Close</button>
        <button type="button" className="btn btn-wa" disabled={busy || !number || !message.trim()} onClick={send}><MessageCircle size={16} /> Open WhatsApp</button></>}>
      <div className="form-stack">
        <ErrorBox error={s.error} />
        <div className="mc-note">{customer.name} owes <strong>{owedText(customer.balance, customer.balance_slsh ?? 0)}</strong>.{customer.last_reminded ? ` ${remindedText(customer, new Date().toISOString().slice(0, 10))}.` : ' Not reminded yet.'}</div>
        <Field label="WhatsApp number" hint={number ? `Opens wa.me/${number}${phone.trim() !== String(customer.phone ?? '').trim() ? ' — the number is saved to the customer' : ''}` : 'Type the phone number, e.g. 063 4123456'}>
          <input className="form-input" inputMode="tel" value={phone} onChange={(e) => setPhone(e.target.value)} placeholder="063 4123456" autoFocus={!customer.phone} />
        </Field>
        <Field label="Message" hint="You can change it here for this customer. The usual wording is in Settings.">
          <textarea className="form-input" rows={7} value={message} onChange={(e) => setText(e.target.value)} />
        </Field>
      </div>
    </Modal>
  );
}

/** Everyone who owes, one tap each: WhatsApp opens for one customer at a time; sent ones are ticked. */
export function RemindAllModal({ customers, onClose, onSent }: { customers: any[]; onClose: () => void; onSent: () => void }) {
  const { business, businessName, today } = useAuth();
  const s = useReminderSettings(business!);
  const [sent, setSent] = useState<Record<string, boolean>>({});
  const [one, setOne] = useState<any>(null);
  const { run } = useSubmit();
  const country = s.data?.country ?? '252';
  const owing = customers.filter((c) => c.balance > 0 || c.balance_slsh > 0)
    .sort((a, b) => String(a.last_reminded ?? '').localeCompare(String(b.last_reminded ?? '')) || b.balance - a.balance);
  const withPhone = owing.filter((c) => waNumber(c.phone, country));
  const send = async (c: any) => {
    const number = waNumber(c.phone, country);
    const text = fillTemplate(s.data.template, { name: c.name, usd: c.balance, sl: c.balance_slsh ?? 0, business: businessName(business!) });
    openWhatsApp(waUrl(number, text));
    if (await run((key) => post(`/customers/${c.id}/remind`, { business, phone: number }, key))) { setSent((x) => ({ ...x, [c.id]: true })); onSent(); }
  };
  return (
    <Modal open onClose={onClose} title="WhatsApp reminders — customers who owe" width="lg"
      footer={<button type="button" className="btn btn-secondary" onClick={onClose}>Done</button>}>
      <div className="form-stack">
        <ErrorBox error={s.error} />
        <div className="mc-note">{owing.length} {owing.length === 1 ? 'customer owes' : 'customers owe'}, {withPhone.length} with a phone number. Tap <strong>Send</strong>: WhatsApp opens with the message ready — press send there, come back and tap the next one. Those not reminded for the longest are at the top.</div>
        <div className="table-wrap">
          <table>
            <thead><tr><th>Customer</th><th className="num">Owes</th><th className="hide-sm">Last reminder</th><th></th></tr></thead>
            <tbody>
              {owing.map((c) => {
                const number = waNumber(c.phone, country);
                return (
                  <tr key={c.id}>
                    <td><strong>{c.name}</strong><div className="small muted">{c.phone || 'No phone'}</div><div className="small muted show-sm">{remindedText(c, today) || 'Not reminded yet'}</div></td>
                    <td className="num">{owedText(c.balance, c.balance_slsh ?? 0)}</td>
                    <td className="small hide-sm">{remindedText(c, today) || <span className="muted">Not yet</span>}</td>
                    <td className="num">
                      {sent[c.id]
                        ? <span className="row small" style={{ justifyContent: 'flex-end', color: 'var(--success, #16a34a)' }}><Check size={14} /> Sent <button type="button" className="btn btn-ghost btn-xs" onClick={() => send(c)} aria-label={`Send again to ${c.name}`}><RotateCcw size={12} /></button></span>
                        : number
                          ? <button type="button" className="btn btn-wa btn-xs" disabled={!s.data} onClick={() => send(c)}><Send size={13} /> Send</button>
                          : <button type="button" className="btn btn-ghost btn-xs" onClick={() => setOne(c)}>Add phone</button>}
                    </td>
                  </tr>
                );
              })}
              {!owing.length && <tr><td colSpan={4} className="muted">Nobody owes money.</td></tr>}
            </tbody>
          </table>
        </div>
      </div>
      {one && <WhatsAppModal customer={one} onClose={() => setOne(null)} onSent={() => { setSent((x) => ({ ...x, [one.id]: true })); setOne(null); onSent(); }} />}
    </Modal>
  );
}

/** Settings: the usual reminder message of this business (and, for the owner, the country code). */
export function ReminderSettings({ business }: { business: string }) {
  const { businessName, user } = useAuth();
  const s = useReminderSettings(business);
  const [text, setText] = useState<string | null>(null);
  const [country, setCountry] = useState<string | null>(null);
  const { run, busy } = useSubmit();
  const t = text ?? s.data?.template ?? '';
  const cc = country ?? s.data?.country ?? '252';
  const save = async (template: string) => {
    if (await run(() => patch('/reminders/settings', { business, template, ...(user?.owner ? { country: cc } : {}) }), 'Saved')) { setText(null); setCountry(null); s.reload(); }
  };
  const example = fillTemplate(t, { name: 'Axmed', usd: 1250, sl: 45000, business: businessName(business) });
  return (
    <div className="panel form-stack">
      <div className="panel__header"><div><p>Customers who owe</p><h2>WhatsApp reminder message</h2></div></div>
      <ErrorBox error={s.error} />
      <p className="small muted" style={{ margin: 0 }}>Used by the WhatsApp button on Customers &amp; Debts. These words are filled in: <code>{'{name}'}</code> the customer, <code>{'{amount}'}</code> what they owe (dollars and Shillings), <code>{'{usd}'}</code>, <code>{'{slsh}'}</code>, <code>{'{business}'}</code>.</p>
      <Field label="Message"><textarea className="form-input" rows={7} value={t} onChange={(e) => setText(e.target.value)} /></Field>
      {user?.owner && <Field label="Country code" hint="Added in front of numbers typed without it (063 4123456 → 252 63 4123456)."><input className="form-input" style={{ maxWidth: 120 }} inputMode="numeric" value={cc} onChange={(e) => setCountry(e.target.value.replace(/\D/g, ''))} /></Field>}
      <div className="wa-preview"><span className="small muted">Example</span><div>{example}</div></div>
      <div className="row row--between">
        {!s.data?.isDefault ? <button type="button" className="btn btn-ghost btn-sm" disabled={busy} onClick={() => save('')}><RotateCcw size={14} /> Back to the usual wording</button> : <span />}
        <button type="button" className="btn btn-primary" disabled={busy || !t.trim()} onClick={() => save(t)}>Save message</button>
      </div>
    </div>
  );
}
