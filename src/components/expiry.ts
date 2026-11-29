// Expiry dates (store products): how many days are left and how to show it.
import { addDays } from './ui';

export const SOON_DAYS = 30;

/** Days from today to the expiry date (negative = already expired); null when there is no date. */
export function daysLeft(expiry: string | null | undefined, today: string): number | null {
  if (!expiry) return null;
  return Math.round((Date.parse(`${expiry}T00:00:00Z`) - Date.parse(`${today}T00:00:00Z`)) / 86_400_000);
}

/** 'expired' | 'soon' (within 30 days) | 'ok' | null (no date). */
export function expiryState(expiry: string | null | undefined, today: string): 'expired' | 'soon' | 'ok' | null {
  const d = daysLeft(expiry, today);
  if (d === null) return null;
  return d < 0 ? 'expired' : d <= SOON_DAYS ? 'soon' : 'ok';
}

/** "Expired 3 days ago", "Expires today", "Expires in 12 days", "Expires 2027-03-31". */
export function expiryText(expiry: string | null | undefined, today: string): string {
  const d = daysLeft(expiry, today);
  if (d === null) return '';
  if (d < 0) return `Expired ${-d} day${d === -1 ? '' : 's'} ago`;
  if (d === 0) return 'Expires today';
  if (d <= SOON_DAYS) return `Expires in ${d} day${d === 1 ? '' : 's'}`;
  return `Expires ${expiry}`;
}

/** A date written in a sheet: 2027-03-31, 31/03/2027, 31-03-2027, 31.03.2027, or an Excel day number (46000). */
export function parseExpiry(v: string): string | null | undefined {
  const t = String(v ?? '').trim();
  if (!t) return null;
  let y: number, m: number, d: number;
  let r = t.match(/^(\d{4})[-/.](\d{1,2})[-/.](\d{1,2})$/);
  if (r) { y = +r[1]; m = +r[2]; d = +r[3]; }
  else if ((r = t.match(/^(\d{1,2})[-/.](\d{1,2})[-/.](\d{4})$/))) { d = +r[1]; m = +r[2]; y = +r[3]; }
  else if (/^\d{5}(\.\d+)?$/.test(t)) {
    // Excel stores dates as days since 1899-12-30.
    const iso = addDays('1899-12-30', Math.floor(Number(t)));
    return iso >= '1990-01-01' && iso <= '2200-12-31' ? iso : undefined;
  } else return undefined;
  const iso = `${y}-${String(m).padStart(2, '0')}-${String(d).padStart(2, '0')}`;
  return !Number.isNaN(Date.parse(`${iso}T00:00:00Z`)) && new Date(`${iso}T00:00:00Z`).toISOString().slice(0, 10) === iso ? iso : undefined;
}
