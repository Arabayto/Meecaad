// API client. The session lives in an HttpOnly cookie set by /api/auth/*;
// the page never sees a token. Every POST carries an Idempotency-Key so a
// double click or a retried request can never save the same thing twice.

export class ApiError extends Error {
  constructor(public status: number, message: string) { super(message); }
}

let onUnauthorized: (() => void) | null = null;
export const setUnauthorizedHandler = (fn: () => void) => { onUnauthorized = fn; };

async function request<T>(method: string, path: string, body?: unknown, key?: string): Promise<T> {
  const headers: Record<string, string> = { 'Content-Type': 'application/json', 'X-Requested-With': 'meecaad' };
  if (method === 'POST') headers['Idempotency-Key'] = key ?? crypto.randomUUID();
  let res: Response;
  try {
    res = await fetch('/api' + path, { method, headers, credentials: 'same-origin', body: body === undefined ? undefined : JSON.stringify(body) });
  } catch {
    throw new ApiError(0, 'No connection. Check the internet and try again — nothing is saved twice.');
  }
  const data = await res.json().catch(() => null);
  if (res.status === 401 && !path.startsWith('/auth/')) onUnauthorized?.();
  if (!res.ok) throw new ApiError(res.status, data?.message ?? `Error ${res.status}`);
  return data as T;
}

export const get = <T = any>(path: string, params?: Record<string, string | undefined>) => {
  const qs = params ? new URLSearchParams(Object.entries(params).filter(([, v]) => v) as [string, string][]).toString() : '';
  return request<T>('GET', path + (qs ? `?${qs}` : ''));
};
export const post = <T = any>(path: string, body?: unknown, key?: string) => request<T>('POST', path, body ?? {}, key);
export const patch = <T = any>(path: string, body?: unknown) => request<T>('PATCH', path, body ?? {});

// ── Money ── amounts travel as integer cents.
const usd = new Intl.NumberFormat('en-US', { style: 'currency', currency: 'USD' });
export const money = (c: number | null | undefined) => usd.format((c ?? 0) / 100 || 0);
export const toCents = (v: string | number) => Math.round(Number(String(v).replace(/,/g, '')) * 100) || 0;
export const fromCents = (c: number) => (c / 100).toFixed(2);
// Cost prices keep every digit typed ($0.31676836383 -> 31.676836383 cents); selling prices stay in whole cents.
export const toCostCents = (v: string | number) => { const n = Number(String(v).replace(/,/g, '')); return Number.isFinite(n) && n > 0 ? Math.round(n * 100 * 1e9) / 1e9 : 0; };
/** A cost in cents back to dollars for a box, with all its digits (at least 2): 31.676836383 -> "0.31676836383". */
export const costText = (c: number) => { const t = Number(((c ?? 0) / 100).toFixed(11)).toString(); return /\.\d\d/.test(t) ? t : Number(t).toFixed(2); };
// Somaliland Shillings: whole numbers, their own currency (never converted to or added with dollars).
export const slsh = (n: number | null | undefined) => `${Math.round(n ?? 0).toLocaleString('en-US')} SLSH`;
export const toShillings = (v: string | number) => Math.round(Number(String(v).replace(/[,\s]/g, ''))) || 0;
export const num = (n: number | null | undefined, digits = 3) => Number((n ?? 0).toFixed(digits)).toLocaleString('en-US');

// Last answer of every screen request this session (see useLoad). Opening a screen again
// shows it at once — no empty or 0 values — while the fresh numbers load in the background.
export const pageCache = new Map<string, unknown>();
export const CACHE_MAX = 150;
/** Forget everything (sign-in / sign-out: another person must never see the last one's data). */
export function clearPageCache() { pageCache.clear(); }
