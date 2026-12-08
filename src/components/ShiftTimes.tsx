// Shift times, set by the Admin (Branch Admin or Super Admin) for one business: how many shifts
// there are, each one's name and its working hours (Hargeisa time). The length is shown as the
// hours are typed. A shift may cross midnight (22:00–06:00); shifts must not overlap.
import { useState } from 'react';
import { Plus, Trash2 } from 'lucide-react';
import { get, post } from '../api';
import { ErrorBox, useLoad, useSubmit } from './ui';

interface Row { name: string; start: string; end: string }

const mins = (hhmm: string) => { const [h, m] = (hhmm || '00:00').split(':').map(Number); return h * 60 + m; };
/** Length in minutes (crossing midnight when the end is earlier than the start). */
export const lengthOf = (r: Row) => { const s = mins(r.start), e = mins(r.end); return e > s ? e - s : e + 1440 - s; };
export const lengthText = (m: number) => `${Math.floor(m / 60)} h${m % 60 ? ` ${m % 60} min` : ''}`;
const addMinutes = (hhmm: string, m: number) => { const t = (mins(hhmm) + m) % 1440; return `${String(Math.floor(t / 60)).padStart(2, '0')}:${String(t % 60).padStart(2, '0')}`; };

/** The first overlap between two shifts, as "Morning and Evening", or null. */
function overlap(rows: Row[]) {
  const owner: (string | undefined)[] = [];
  for (const r of rows) {
    if (!r.start || !r.end || r.start === r.end) continue;
    for (let k = 0, m = mins(r.start); k < lengthOf(r); k++, m = (m + 1) % 1440) {
      if (owner[m]) return `${owner[m]} and ${r.name || 'a new shift'}`;
      owner[m] = r.name || 'a new shift';
    }
  }
  return null;
}

export function ShiftTimes({ business }: { business: 'fuel' | 'restaurant' }) {
  const t = useLoad(() => get('/shift-times', { business }), [business]);
  const [rows, setRows] = useState<Row[] | null>(null);
  const list: Row[] = rows ?? t.data?.times ?? [];
  const { run, busy } = useSubmit();
  const set = (i: number, patch: Partial<Row>) => setRows(list.map((r, j) => (j === i ? { ...r, ...patch } : r)));
  const total = list.reduce((s, r) => s + (r.start !== r.end ? lengthOf(r) : 0), 0);
  const clash = overlap(list);
  const names = list.map((r) => r.name.trim().toLowerCase());
  const problem = list.some((r) => !r.name.trim()) ? 'Give every shift a name.'
    : new Set(names).size !== names.length ? 'Two shifts have the same name.'
      : list.some((r) => r.start === r.end) ? 'A shift must end at a different time than it starts.'
        : clash ? `${clash} overlap. Change their times so one ends before the other starts.` : null;
  // A new shift starts when the last one ends and lasts 8 hours (changed as wanted).
  const next = (): Row => { const last = list[list.length - 1]; const start = last ? last.end : '06:00'; return { name: '', start, end: addMinutes(start, 480) }; };
  const save = async () => { if (await run((key) => post('/shift-times', { business, times: list }, key), 'Shift times saved')) { setRows(null); t.reload(); } };

  return (
    <div className="panel form-stack">
      <div className="panel__header"><div><p>Hargeisa time</p><h2>Shifts and working hours</h2></div></div>
      <p className="small muted" style={{ margin: 0 }}>
        You decide how many shifts there are and when each one works.{' '}
        {business === 'fuel'
          ? 'When a salesman opens a shift, the shift whose time it is now is chosen. A shift still open after its end time is shown in red.'
          : 'Close My Shift shows which shift it is, and each closing records its shift. With no shifts, a shift is simply from one closing to the next.'}
        {' '}A night shift can finish the next morning (e.g. 22:00 to 06:00).
      </p>
      <ErrorBox error={t.error} />
      {list.length > 0 && (
        <div className="shift-times">
          <div className="shift-times__head small muted"><span>Shift</span><span>Starts</span><span>Ends</span><span>Length</span><span /></div>
          {list.map((r, i) => (
            <div key={i} className="shift-times__row">
              <input className="form-input" value={r.name} maxLength={20} placeholder="e.g. Morning" onChange={(e) => set(i, { name: e.target.value })} aria-label="Shift name" />
              <input className="form-input" type="time" value={r.start} onChange={(e) => set(i, { start: e.target.value })} aria-label={`${r.name || 'Shift'} starts`} />
              <input className="form-input" type="time" value={r.end} onChange={(e) => set(i, { end: e.target.value })} aria-label={`${r.name || 'Shift'} ends`} />
              <span className="shift-times__len">{r.start !== r.end ? lengthText(lengthOf(r)) : '—'}{mins(r.end) <= mins(r.start) && r.start !== r.end && <span className="small muted"> · next day</span>}</span>
              <button type="button" className="btn btn-ghost btn-xs" onClick={() => setRows(list.filter((_, j) => j !== i))} aria-label={`Remove ${r.name || 'shift'}`}><Trash2 size={14} /></button>
            </div>
          ))}
        </div>
      )}
      {!list.length && !t.loading && <div className="mc-note">No shifts set. {business === 'fuel' ? 'Salesmen open a shift with no set times.' : 'Each person\'s shift runs from one closing to the next.'}</div>}
      <div className="small muted">{list.length} {list.length === 1 ? 'shift' : 'shifts'}{list.length ? ` · ${lengthText(total)} of the day covered` : ''}</div>
      {problem && rows !== null && <div className="mc-error">{problem}</div>}
      <div className="row row--between">
        <button type="button" className="btn btn-secondary btn-sm" disabled={list.length >= 12} onClick={() => setRows([...list, next()])}><Plus size={14} /> Add a shift</button>
        <button type="button" className="btn btn-primary" disabled={busy || rows === null || Boolean(problem)} onClick={save}>Save shifts</button>
      </div>
    </div>
  );
}
