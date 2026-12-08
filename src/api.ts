// API client. The session lives in an HttpOnly cookie set by /api/auth/*;
// the page never sees a token. Every POST carries an Idempotency-Key so a
// double click or a retried request can never save the same thing twice.

export class ApiError extends Error {
  constructor(public status: number, message: string) { super(message); }
}

let onUnauthorized: (() => void) | null = null;
export const setUnauthorizedHandler = (fn: () => void) => { onUnauthorized = fn; };

// On mobile data a request can hang for minutes with no answer. It is stopped after a while with a
// clear message instead (reading is tried once more by itself; saving is not repeated blindly, and a
// repeated save is harmless anyway thanks to the Idempotency-Key).
const READ_TIMEOUT = 20_000;
const SAVE_TIMEOUT = 30_000;
const SLOW = 'The connection is too slow or was lost. Check the internet (mobile data or Wi-Fi) and try again — nothing is saved twice.';
const OFFLINE = 'No connection. Check the internet and try again — nothing is saved twice.';

async function send(method: string, path: string, headers: Record<string, string>, body: string | undefined): Promise<Response> {
  const ctl = typeof AbortController !== 'undefined' ? new AbortController() : null;
  const timer = ctl ? setTimeout(() => ctl.abort(), method === 'GET' ? READ_TIMEOUT : SAVE_TIMEOUT) : null;
  try {
    return await fetch('/api' + path, { method, headers, credentials: 'same-origin', body, signal: ctl?.signal, cache: 'no-store' });
  } catch (e: any) {
    throw new ApiError(0, e?.name === 'AbortError' ? SLOW : OFFLINE);
  } finally {
    if (timer) clearTimeout(timer);
  }
}

async function request<T>(method: string, path: string, body?: unknown, key?: string): Promise<T> {
  const headers: Record<string, string> = { 'Content-Type': 'application/json', 'X-Requested-With': 'meecaad' };
  if (method === 'POST') headers['Idempotency-Key'] = key ?? crypto.randomUUID();
  const payload = body === undefined ? undefined : JSON.stringify(body);
  let res: Response;
  try {
    res = await send(method, path, headers, payload);
  } catch (e) {
    // Reading again is always safe; a save is retried with the same key (the server answers it once).
    if (method !== 'GET' && !path.startsWith('/auth/login')) throw e;
    await new Promise((r) => setTimeout(r, 1200));
    res = await send(method, path, headers, payload);
  }
  const data = await res.json().catch(() => null);
  if (res.status === 401 && !path.startsWith('/auth/')) onUnauthorized?.();
  // A gateway error page (5xx without our JSON) means the server could not be reached properly.
  if (!res.ok) throw new ApiError(res.status, data?.message ?? (res.status >= 500 ? 'The server could not be reached. Try again in a moment.' : `Error ${res.status}`));
  return data as T;
}

/** True when an error means "no connection / too slow" rather than an answer from the server. */
export const isConnectionError = (e: unknown) => e instanceof ApiError && e.status === 0;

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
