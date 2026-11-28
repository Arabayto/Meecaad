// Products sold by weight — one set of helpers for any product (rice, sugar, flour, dates, lentils,
// xalwad, …). Stock, prices and cost are in the product's selling unit (e.g. 1 nus-rodol = 250 g);
// unit_grams, pack_name / pack_units and quick_qty describe it (see migrations/0019).
import { num } from '../api';

export interface Weighted { unit: string; unit_grams?: number | null; pack_name?: string | null; pack_units?: number | null; quick_qty?: string | null }

export const isWeighted = (p: Weighted | null | undefined): boolean => Boolean(p && Number(p.unit_grams) > 0);
/** The unit already says its weight ("kg" = 1 kg, "100 g" = 100 g): no need to repeat it. */
const unitIsWeight = (p: Weighted) => [`1 ${p.unit}`, String(p.unit)].includes(fmtWeight(Number(p.unit_grams)));

/** 750 → "750 g", 1000 → "1 kg", 1250 → "1.25 kg". */
export function fmtWeight(grams: number): string {
  const g = Math.round(grams * 1000) / 1000;
  return Math.abs(g) >= 1000 ? `${num(g / 1000, 3)} kg` : `${num(g, 1)} g`;
}

/** The weight of `qty` selling units. */
export const weightOf = (p: Weighted, qty: number) => fmtWeight(qty * Number(p.unit_grams));

/** "3 nus-rodol (750 g)", or "3 pcs" for a product not sold by weight. */
export const qtyText = (p: Weighted, qty: number) => `${num(qty)} ${p.unit}${isWeighted(p) && !unitIsWeight(p) ? ` (${weightOf(p, qty)})` : ''}`;

/** The till's quick buttons: 1×, 2×, 3×, 4× by default. */
export function quickQty(p: Weighted): number[] {
  const list = String(p.quick_qty ?? '').split(',').map(Number).filter((n) => n > 0);
  return list.length ? list : [1, 2, 3, 4];
}

/** "1 bag = 100 nus-rodol (25 kg)". */
export function packText(p: Weighted): string | null {
  if (!isWeighted(p) || !(Number(p.pack_units) > 0)) return null;
  return `1 ${p.pack_name ?? 'pack'} = ${num(Number(p.pack_units))} ${p.unit} (${fmtWeight(Number(p.pack_units) * Number(p.unit_grams))})`;
}

/** Stock as units, weight and packs: "197 nus-rodol · 49.25 kg · 1.97 bag". */
export function stockText(p: Weighted & { stock_qty: number }): string {
  if (!isWeighted(p)) return `${num(p.stock_qty)} ${p.unit}`;
  const packs = Number(p.pack_units) > 0 ? ` · ${num(p.stock_qty / Number(p.pack_units), 2)} ${p.pack_name ?? 'pack'}` : '';
  return `${num(p.stock_qty)} ${p.unit}${unitIsWeight(p) ? '' : ` · ${weightOf(p, p.stock_qty)}`}${packs}`;
}

/** Price of one kilogram at the selling-unit price (for showing "$1.60 / kg"). */
export const pricePerKg = (p: Weighted, unitPrice: number) => (isWeighted(p) ? Math.round((unitPrice * 1000) / Number(p.unit_grams)) : null);
