import { useState } from 'react';
import { get, money, post } from '../api';
import { useAuth } from '../contexts/AuthContext';
import { ErrorBox, Field, fmtTime, useLoad, useSubmit } from './ui';

const rateText = (rate: number) => `$1 = ${rate.toLocaleString('en-US')} SLSH`;

/** The business's exchange rate: how many Somaliland Shillings equal $1 (history kept). Each business has its own. */
export function RateSettings({ business }: { business: string }) {
  const { today, businessName } = useAuth();
  const rates = useLoad(() => get('/rates', { business }), [business]);
  const [rate, setRate] = useState('');
  const [date, setDate] = useState(today);
  const { run, busy } = useSubmit();
  const cur = rates.data?.current;
  const value = Number(rate.replace(/,/g, ''));
  const save = async () => {
    if (await run((key) => post('/rates', { business, rate: value, date }, key), 'Exchange rate saved')) { setRate(''); rates.reload(); }
  };
  return (
    <div className="form-stack">
      <div className="panel form-stack">
        <div className="panel__header"><div><p>Somaliland Shillings per US dollar</p><h2>{cur ? rateText(cur.rate) : 'Not set yet'}</h2></div></div>
        {cur && <p className="small muted" style={{ margin: 0 }}>In force since {cur.rate_date} · set by {cur.set_by_name}</p>}
        {rates.data && !rates.data.setToday && <div className="mc-warn">Today's rate is not set. Enter it below.</div>}
        <div className="form-row-3">
          <Field label="$1 equals (SLSH)"><input className="form-input" inputMode="decimal" value={rate} placeholder="e.g. 11,900" onChange={(e) => setRate(e.target.value.replace(/[^0-9.,]/g, ''))} /></Field>
          <Field label="From date"><input type="date" className="form-input" value={date} max={today} onChange={(e) => setDate(e.target.value)} /></Field>
          <Field label=" "><button type="button" className="btn btn-primary" disabled={busy || !(value >= 1)} onClick={save}>Save rate</button></Field>
        </div>
        {value >= 1 && <p className="small muted" style={{ margin: 0 }}>Example: $100 = {Math.round(value * 100).toLocaleString('en-US')} SLSH · 1,000,000 SLSH = {money(Math.round((1_000_000 / value) * 100))}</p>}
        <p className="small muted" style={{ margin: 0 }}>For prices and cash taken in Shillings in {businessName(business)}. Customer debts in Shillings are kept apart and are never converted with this rate. Old rates are kept.</p>
      </div>
      <div className="panel">
        <div className="panel__header"><div><p>History</p><h2>Rates</h2></div></div>
        <ErrorBox error={rates.error} />
        <div className="table-wrap">
          <table>
            <thead><tr><th>From</th><th className="num">SLSH per $1</th><th>Set by</th><th>When</th></tr></thead>
            <tbody>
              {(rates.data?.history ?? []).map((h: any) => <tr key={h.id}><td>{h.rate_date}</td><td className="num"><strong>{h.rate.toLocaleString('en-US')}</strong></td><td>{h.set_by_name}</td><td className="small">{fmtTime(h.set_at)}</td></tr>)}
              {!rates.loading && !rates.data?.history?.length && <tr><td colSpan={4} className="muted">No rate has been set yet.</td></tr>}
            </tbody>
          </table>
        </div>
      </div>
    </div>
  );
}
