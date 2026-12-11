// What one shift sold, product by product, and the printable shift report.
//   ProductsSold — the on-screen table (restaurant and fuel shifts).
//   ShiftReportSheet + printShiftReport — a clean A4 page with only the chosen shift on it.
import { createPortal } from 'react-dom';
import { money, num, slsh } from '../api';
import { fmtTime } from './ui';

export type ShiftItem = { product_id?: string | null; name: string; qty: number; unit?: string | null; total: number | null; total_slsh?: number | null; sales?: number };

const sumOf = (items: ShiftItem[], k: 'qty' | 'total' | 'total_slsh') => items.reduce((t, i) => t + (Number(i[k]) || 0), 0);

/** Product | Quantity sold (| Sales $ | Shillings): one row per product, the biggest first, with a total line. */
export function ProductsSold({ items, showMoney = true, empty = 'Nothing sold in this shift.' }: { items: ShiftItem[] | undefined; showMoney?: boolean; empty?: string }) {
  const rows = items ?? [];
  const withSlsh = showMoney && rows.some((i) => i.total_slsh != null);
  const units = rows.some((i) => i.unit);
  return (
    <div className="table-wrap">
      <table className="shift-products">
        <thead><tr><th>Product</th><th className="num">Quantity sold</th>{showMoney && <th className="num">Sales</th>}{withSlsh && <th className="num">Shillings</th>}</tr></thead>
        <tbody>
          {rows.map((i) => (
            <tr key={`${i.product_id ?? ''}|${i.name}`}>
              <td>{i.name}</td>
              <td className="num"><strong>{num(i.qty)}</strong>{units && i.unit ? <span className="muted"> {i.unit}</span> : null}</td>
              {showMoney && <td className="num">{money(i.total)}</td>}
              {withSlsh && <td className="num">{i.total_slsh != null ? slsh(i.total_slsh) : '—'}</td>}
            </tr>
          ))}
          {!rows.length && <tr><td colSpan={4} className="muted">{empty}</td></tr>}
        </tbody>
        {rows.length > 1 && (
          <tfoot><tr>
            <td><strong>{rows.length} products</strong></td>
            <td className="num">{units ? '' : <strong>{num(sumOf(rows, 'qty'))}</strong>}</td>
            {showMoney && <td className="num"><strong>{money(sumOf(rows, 'total'))}</strong></td>}
            {withSlsh && <td className="num"><strong>{slsh(sumOf(rows, 'total_slsh'))}</strong></td>}
          </tr></tfoot>
        )}
      </table>
    </div>
  );
}

export type ShiftReportData = {
  business: string;
  title: string;                                   // e.g. "Shift report — Morning shift"
  meta: [string, string][];                        // Person, Shift, From, To, Status …
  items: ShiftItem[];
  showMoney: boolean;
  summary?: [string, string][];                    // Sales, expenses, expected, handed over …
  methods?: { head: string[]; rows: string[][]; foot?: string[] };
  notes?: string[];
  signatures: string[];
};

/**
 * The printed shift report. It sits outside the app (straight under <body>) and is shown only while
 * printing, so the paper carries this one shift and nothing else on the screen.
 */
export function ShiftReportSheet({ r }: { r: ShiftReportData | null }) {
  if (!r) return null;
  return createPortal(
    <div className="print-sheet" aria-hidden="true">
      <header className="ps-head">
        <img src="/logo-full.svg" alt="Meecaad" className="ps-logo" />
        <div className="ps-head__text"><div className="ps-biz">{r.business}</div><h1>{r.title}</h1></div>
      </header>
      <dl className="ps-meta">{r.meta.map(([k, v]) => <div key={k}><dt>{k}</dt><dd>{v}</dd></div>)}</dl>

      <h2>Products sold</h2>
      <ProductsSold items={r.items} showMoney={r.showMoney} />

      {r.summary && r.summary.length > 0 && (<>
        <h2>{r.showMoney ? 'Shift money' : 'Shift summary'}</h2>
        <dl className="ps-meta ps-meta--sum">{r.summary.map(([k, v]) => <div key={k}><dt>{k}</dt><dd>{v}</dd></div>)}</dl>
      </>)}
      {r.methods && (<>
        <h2>By payment method</h2>
        <table>
          <thead><tr>{r.methods.head.map((h, i) => <th key={h} className={i ? 'num' : ''}>{h}</th>)}</tr></thead>
          <tbody>{r.methods.rows.map((row) => <tr key={row[0]}>{row.map((c, i) => <td key={i} className={i ? 'num' : ''}>{c}</td>)}</tr>)}</tbody>
          {r.methods.foot && <tfoot><tr>{r.methods.foot.map((c, i) => <td key={i} className={i ? 'num' : ''}><strong>{c}</strong></td>)}</tr></tfoot>}
        </table>
      </>)}
      {r.notes?.map((n) => <p key={n} className="ps-note">{n}</p>)}

      <div className="ps-sign">{r.signatures.map((s) => <div key={s}><span />{s}</div>)}</div>
      <footer className="ps-foot">Printed {fmtTime(new Date().toISOString())} · Meecaad</footer>
    </div>,
    document.body,
  );
}

/** Print only the shift report sheet (not the page or the window behind it). */
export function printShiftReport() {
  const b = document.body;
  b.classList.add('printing-sheet');
  const done = () => { b.classList.remove('printing-sheet'); window.removeEventListener('afterprint', done); };
  window.addEventListener('afterprint', done);
  // The class only matters while printing, so it can safely wait for 'afterprint' (phones print after print() returns).
  requestAnimationFrame(() => window.print());
}
