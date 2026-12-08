// WhatsApp debt reminders (store, restaurant, fuel station). The app opens WhatsApp (wa.me) with the
// message ready; staff press Send there. Each reminder is recorded (who, when, what was owed), so the
// customer list shows when someone was last reminded. A reminder changes no balance.
import { BUSINESSES, HttpError, Tx, all, bad, can, first, idemKey, newId, nowIso, partyIn, seesMoney, slshOwed, str, type Ctx } from './lib';

// The default message, in Somali then English. {name} {amount} {usd} {slsh} {business} are filled in.
export const DEFAULT_TEMPLATE = [
  'Salaan {name},',
  'Waxaa lagugu leeyahay deyn dhan {amount}.',
  'Fadlan nala soo xidhiidh si aad u bixiso. Mahadsanid.',
  '',
  'Hello {name}, a friendly reminder that you owe {amount} to {business}. Thank you.',
].join('\n');
export const DEFAULT_COUNTRY = '252';

/** Who may send debt reminders in a business: whoever sells (gives credit) there, or reads its reports. */
function mayRemind(ctx: Ctx, business: string) {
  // A reminder states what the customer owes, so fuel station Sales (who do not see the money) do not send them.
  return ctx.user.businesses.includes(business) && seesMoney(ctx.user, business)
    && (can(ctx.user, 'sell', business) || can(ctx.user, 'fuel', business) || can(ctx.user, 'reports', business));
}
function business(ctx: Ctx, v: unknown) {
  const b = String(v ?? '');
  if (!BUSINESSES.includes(b)) throw bad('Choose a business');
  if (!mayRemind(ctx, b)) throw new HttpError(403, 'You do not have permission for this action');
  return b;
}
async function setting(ctx: Ctx, key: string) {
  return (await first<{ value: string }>(ctx.db, 'SELECT value FROM app_settings WHERE key = ?', key))?.value ?? null;
}

/** GET /reminders/settings?business= → { template, country } (the default when not changed). */
export async function settings(ctx: Ctx) {
  const b = business(ctx, ctx.url.searchParams.get('business'));
  return {
    template: (await setting(ctx, `wa_template_${b}`)) ?? DEFAULT_TEMPLATE,
    country: (await setting(ctx, 'wa_country')) ?? DEFAULT_COUNTRY,
    isDefault: !(await setting(ctx, `wa_template_${b}`)),
  };
}

/** PATCH /reminders/settings { business, template, country } — a manager changes the wording. Empty template = back to the default. */
export async function setSettings(ctx: Ctx) {
  const b = business(ctx, ctx.body.business);
  if (!can(ctx.user, 'catalog', b)) throw new HttpError(403, 'Only a Branch Admin or the owner can change the reminder message');
  const template = str(ctx.body.template, 'Message', { max: 1000 });
  const country = ctx.body.country === undefined ? undefined : String(ctx.body.country ?? '').replace(/\D/g, '');
  if (country !== undefined && (country.length < 1 || country.length > 4)) throw bad('Country code: 1 to 4 digits, e.g. 252');
  const tx = new Tx(ctx.db, ctx.user);
  if (template) tx.run(`INSERT INTO app_settings (key, value) VALUES (?, ?) ON CONFLICT (key) DO UPDATE SET value = excluded.value`, `wa_template_${b}`, template);
  else tx.run('DELETE FROM app_settings WHERE key = ?', `wa_template_${b}`);
  if (country) {
    if (!ctx.user.owner) throw new HttpError(403, 'Only the owner can change the country code');
    tx.run(`INSERT INTO app_settings (key, value) VALUES ('wa_country', ?) ON CONFLICT (key) DO UPDATE SET value = excluded.value`, country);
  }
  tx.audit('update', 'reminder_settings', b, b, { template: template ?? '(default)', country });
  return tx.commit(null, { ok: true });
}

/**
 * POST /customers/:id/remind { business, phone } — record that a WhatsApp reminder was sent.
 * Stores what the customer owed at that moment (dollars and Shillings, kept apart).
 */
export async function remind(ctx: Ctx) {
  const b = business(ctx, ctx.body.business);
  const customer = await partyIn(ctx.db, 'customer', ctx.params.id, b);
  if (!customer) throw bad('Choose the customer');
  const phone = String(ctx.body.phone ?? '').replace(/\D/g, '');
  if (phone.length < 7 || phone.length > 15) throw bad('Phone number: 7 to 15 digits');
  const usd = (await first<{ v: number }>(ctx.db, `SELECT COALESCE(SUM(balance), 0) AS v FROM account_balances WHERE business_id = ? AND account = 'receivable' AND customer_id = ?`, b, customer.id))?.v ?? 0;
  const sl = await slshOwed(ctx.db, b, customer.id);
  if (usd <= 0 && sl <= 0) throw bad(`${customer.name} owes nothing here`);
  const id = newId();
  const tx = new Tx(ctx.db, ctx.user);
  tx.run('INSERT INTO debt_reminders (id, business_id, customer_id, owed_usd, owed_slsh, phone, sent_by, sent_at) VALUES (?,?,?,?,?,?,?,?)',
    id, b, customer.id, Math.max(usd, 0), Math.max(sl, 0), phone, ctx.user.id, nowIso());
  tx.audit('create', 'debt_reminder', id, b, { customer: customer.name, usd, slsh: sl });
  return tx.commit(idemKey(ctx), { id, usd, slsh: sl });
}

/** GET /customers/:id/reminders?business= → the reminders sent to this customer, newest first. */
export async function history(ctx: Ctx) {
  const b = business(ctx, ctx.url.searchParams.get('business'));
  await partyIn(ctx.db, 'customer', ctx.params.id, b);
  return all(ctx.db, `SELECT r.*, u.full_name AS sent_by_name FROM debt_reminders r JOIN users u ON u.id = r.sent_by
    WHERE r.business_id = ? AND r.customer_id = ? ORDER BY r.sent_at DESC LIMIT 50`, b, ctx.params.id);
}
