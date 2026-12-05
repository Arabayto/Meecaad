import { money, num } from '../api';
import { fmtTime } from './ui';

// Restaurant sales keep their Shilling amounts (price × quantity): shown beside the dollars.
const slText = (n: number) => `${Math.round(n).toLocaleString('en-US')} SLSH`;
import { isWeighted, qtyText } from './weight';

const pctText = (p: number | null | undefined) => (p ? ` (${num(p, 2)}%)` : '');

/** Printable sale receipt: lines with their discount, the sale discount, and how it was sold (wholesale / retail). */
export function SaleReceipt({ sale }: { sale: any }) {
  const modes = [...new Set((sale.items ?? []).map((i: any) => i.mode).filter(Boolean))] as string[];
  const mode = modes.length === 2 ? 'Wholesale + Retail' : modes[0] === 'wholesale' ? 'Wholesale' : modes[0] === 'retail' ? 'Retail' : null;
  const lineDiscounts = (sale.items ?? []).reduce((t: number, i: any) => t + (i.discount ?? 0), 0);
  return (
    <div className="receipt print-area">
      <img className="receipt-logo" src="/logo.svg" alt="" />
      <h3>{sale.business_name}</h3>
      <p className="center small">Receipt #{sale.number} · {fmtTime(sale.created_at)}</p>
      {sale.customer_name && <p className="center small">Customer: {sale.customer_name}</p>}
      {mode && sale.business_id === 'store' && <p className="center small"><strong>Sale: {mode}</strong></p>}
      {sale.status === 'voided' && <p className="center" style={{ color: '#b91c1c', fontWeight: 800 }}>CANCELLED — {sale.void_reason}</p>}
      <hr />
      <table>
        <tbody>
          {sale.items.map((i: any) => (
            <tr key={i.id}>
              <td>{i.name}{i.mode && sale.business_id === 'store' ? <span className="muted"> · {i.mode === 'wholesale' ? 'Wholesale' : 'Retail'}</span> : null}
                <div className="muted">{(i.tier === 'half' || i.tier === 'whole') && !i.unit_grams
                  ? `${num(i.tier_qty)} × ${i.tier === 'half' ? 'offer' : i.pack_name ?? 'pack'} (${num(i.qty)} ${i.unit}) × ${money(Math.round((i.line_total + (i.discount ?? 0)) / i.tier_qty))}`
                  : i.tier === 'half' || i.tier === 'whole'
                  ? `${num(i.tier_qty)} ${i.tier === 'half' ? 'half ' : ''}${i.pack_name ?? 'pack'} (${qtyText(i, i.qty)}) × ${money(Math.round((i.line_total + (i.discount ?? 0)) / i.tier_qty))}`
                  : i.unit_slsh != null ? `${num(i.qty)} × ${slText(i.unit_slsh)} (${money(i.unit_price)})`
                  : `${isWeighted(i) ? qtyText(i, i.qty) : `${num(i.qty)}${i.mode === 'wholesale' && i.unit ? ` ${i.unit}` : ''}`} × ${money(i.unit_price)}`}{i.returned_qty > 0 ? ` · returned ${num(i.returned_qty)}` : ''}</div>
                {i.discount > 0 && <div className="muted">Discount{pctText(i.discount_pct)} −{money(i.discount)} (was {money(i.line_total + i.discount)})</div>}</td>
              <td className="num">{i.line_slsh != null ? <>{slText(i.line_slsh)}<div className="muted">{money(i.line_total)}</div></> : money(i.line_total)}</td>
            </tr>
          ))}
        </tbody>
      </table>
      <hr />
      <table>
        <tbody>
          {(sale.discount > 0 || lineDiscounts > 0) && <tr><td>Subtotal</td><td className="num">{money(sale.subtotal)}</td></tr>}
          {sale.discount > 0 && <tr><td>Discount on the sale{pctText(sale.discount_pct)}</td><td className="num">−{money(sale.discount)}</td></tr>}
          {sale.discount + lineDiscounts > 0 && <tr><td>You saved</td><td className="num">{money(sale.discount + lineDiscounts)}</td></tr>}
          {sale.total_slsh != null && <tr><td><strong>Total (SLSH)</strong></td><td className="num"><strong>{slText(sale.total_slsh)}</strong></td></tr>}
          <tr><td><strong>{sale.total_slsh != null ? 'Total (USD)' : 'Total'}</strong></td><td className="num"><strong>{money(sale.total)}</strong></td></tr>
          {sale.payments.map((p: any) => <tr key={p.id}><td>Paid {p.method_name}</td><td className="num">{money(p.amount)}</td></tr>)}
          {sale.credit_amount > 0 && <tr><td><strong>On credit (owed)</strong></td><td className="num"><strong>{money(sale.credit_amount)}</strong></td></tr>}
          {sale.returns?.map((r: any) => <tr key={r.id}><td>Returned ({r.refund_method_name ?? 'off debt'})</td><td className="num">−{money(r.amount)}</td></tr>)}
        </tbody>
      </table>
      <hr />
      <p className="center small">Served by {sale.created_by_name}. Thank you!</p>
    </div>
  );
}
