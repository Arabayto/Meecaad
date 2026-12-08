import { useEffect, useState } from 'react';
import { Settings } from 'lucide-react';
import { get, patch } from '../api';
import { useAuth } from '../contexts/AuthContext';
import { RateSettings } from '../components/RateSettings';
import { ReminderSettings } from '../components/WhatsAppReminder';
import { ShiftTimes } from '../components/ShiftTimes';
import { Field, PageHeader, useLoad, useSubmit } from '../components/ui';

/** Store / restaurant settings: this business's exchange rate (1 USD = ? SLSH); restaurant: takeaway charges. */
export function BusinessSettings() {
  const { business, businessName } = useAuth();
  return (
    <div className="module-page">
      <PageHeader icon={<Settings size={22} />} title="Settings" subtitle={`Exchange rate${business === 'restaurant' ? ', takeaway charges, shifts' : ''} and the WhatsApp reminder message for ${businessName(business)}`} />
      <RateSettings business={business!} />
      {business === 'restaurant' && <TakeawayCharges />}
      {business === 'restaurant' && <ShiftTimes business="restaurant" />}
      <ReminderSettings business={business!} />
    </div>
  );
}

/** Takeaway (Safari): a food box and a tea cup, each its own charge in Shillings. */
function TakeawayCharges() {
  const s = useLoad(() => get('/restaurant/safari'), []);
  const [food, setFood] = useState('');
  const [tea, setTea] = useState('');
  useEffect(() => { if (s.data) { setFood(String(s.data.food?.price_slsh ?? '')); setTea(String(s.data.tea?.price_slsh ?? '')); } }, [s.data]);
  const { run, busy } = useSubmit();
  const digits = (v: string) => v.replace(/[^0-9]/g, '');
  const save = async () => { if (await run(() => patch('/restaurant/safari', { food: Number(food) || 0, tea: Number(tea) || 0 }), 'Takeaway charges saved')) s.reload(); };
  return (
    <div className="panel form-stack">
      <div className="panel__header"><div><p>Takeaway (Safari)</p><h2>Takeaway charges</h2></div></div>
      <p className="small muted" style={{ margin: 0 }}>When an order is ticked as takeaway at the till, each food plate adds a food box and each tea a tea cup (the numbers can be changed on the order). They are on the bill and in the sales.</p>
      <div className="form-row">
        <Field label="Food takeaway (SLSH each)"><input className="form-input" inputMode="numeric" value={food} onChange={(e) => setFood(digits(e.target.value))} placeholder="2000" /></Field>
        <Field label="Tea takeaway (SLSH each)"><input className="form-input" inputMode="numeric" value={tea} onChange={(e) => setTea(digits(e.target.value))} placeholder="1000" /></Field>
      </div>
      <div><button type="button" className="btn btn-primary" disabled={busy || !s.data} onClick={save}>Save charges</button></div>
    </div>
  );
}
