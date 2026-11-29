// One-time clean start from the app (Owner Admin → Settings): the same statements as
// scripts/wipe-test-data.sql, for an owner who cannot use the Cloudflare dashboard.
// It works once only: afterwards the data is real, so the server refuses to run it again.

import { HttpError, bad, first, nowIso, type Ctx } from './lib';
import { verifyPassword } from './auth';
import { WIPE_SQL } from './wipe.generated';

const DONE_KEY = 'clean_start_done';

/** The script's statements (comment lines dropped; each statement ends with ";" at the end of a line). */
const statements = () => WIPE_SQL.split('\n').filter((l) => !l.trim().startsWith('--')).join('\n')
  .split(/;\s*\n/).map((s) => s.trim().replace(/;$/, '')).filter(Boolean);

function ownerOnly(ctx: Ctx) {
  if (!ctx.user.owner) throw new HttpError(403, 'Only the owner can do a clean start');
}

/** GET /admin/clean-start — whether the one-time clean start can still be used. */
export async function status(ctx: Ctx) {
  ownerOnly(ctx);
  const done = await first<{ value: string }>(ctx.db, 'SELECT value FROM app_settings WHERE key = ?', DONE_KEY);
  return { available: !done, doneAt: done?.value ?? null };
}

/** POST /admin/clean-start { password, confirm: 'DELETE' } — clears all test data, once. */
export async function run(ctx: Ctx) {
  ownerOnly(ctx);
  if (String(ctx.body.confirm ?? '').trim().toUpperCase() !== 'DELETE') throw bad('Type DELETE to confirm');
  const done = await first<{ value: string }>(ctx.db, 'SELECT value FROM app_settings WHERE key = ?', DONE_KEY);
  if (done) throw new HttpError(409, `The clean start was already done (${done.value.slice(0, 10)}). Real data is never wiped.`);
  const me = await first<{ password_hash: string }>(ctx.db, 'SELECT password_hash FROM users WHERE id = ?', ctx.user.id);
  if (!me || !(await verifyPassword(String(ctx.body.password ?? '').slice(0, 200), me.password_hash))) throw bad('Your password is wrong');
  const now = nowIso();
  // One batch = one transaction: everything is cleared, or nothing is.
  await ctx.db.batch([
    ...statements().map((s) => ctx.db.prepare(s)),
    ctx.db.prepare(`INSERT INTO app_settings (key, value) VALUES ('shifts_since', ?) ON CONFLICT (key) DO UPDATE SET value = excluded.value`).bind(now),
    ctx.db.prepare(`INSERT INTO app_settings (key, value) VALUES (?, ?)`).bind(DONE_KEY, now),
  ]);
  return { ok: true, doneAt: now };
}
