import { useMemo, useState } from 'react';
import { Download, Upload } from 'lucide-react';
import { money, post, slsh, toCents, toShillings } from '../api';
import { useAuth } from '../contexts/AuthContext';
import { useToast } from '../contexts/ToastContext';
import { Modal } from './Modal';
import { fileText, parseTable } from './ProductBulkUpload';

/**
 * Customers from an Excel (.xlsx) or CSV file, or rows copied from Excel / Google Sheets:
 * name, phone, already owes in USD, already owes in SLSH (old debts, kept apart), notes — only the name is needed.
 * Checked on screen first; the good rows are saved in parts of 20 (each all-or-nothing, safe to retry).
 */
interface Row { row: number; name: string; phone: string; owes: string; owesSlsh: string; notes: string; problem?: string }

const TEMPLATE = 'name,phone,owes usd,owes slsh,notes\nCali Xasan,063 444 1122,103.00,15000,Old notebook\nHodan Axmed,065 222 3344,,,\nFaarax Cumar,,12.50,,Pays on Fridays\n';
const CHUNK = 20;
const keyOf = (name: string, phone: string | null | undefined) => `${name.trim().toLowerCase()}|${String(phone ?? '').replace(/\D/g, '')}`;
const amountText = (v: string) => {
  const t = v.replace(/[$\s]/g, '').replace(/,(?=\d{3}(\D|$))/g, '').replace(',', '.');
  if (t === '' || t === '-') return '';
  return /^\d+(\.\d+)?$/.test(t) ? t : null;
};
const HEADERS: [keyof Row, RegExp][] = [
  ['name', /^(name|customer|client|magac)/i], ['phone', /(phone|mobile|tel|number|lambar)/i],
  ['owesSlsh', /(slsh|shilling|sh\.?so|shl)/i], ['owes', /(owe|debt|balance|amount|deyn|lacag|usd|dollar|\$)/i], ['notes', /(note|comment|faahfaahin)/i],
];

function readRows(text: string, existing: { name: string; phone?: string | null }[]): Row[] {
  const table = parseTable(text);
  if (!table.length) return [];
  const head = table[0].map((c) => c.toLowerCase());
  const hasHeader = head.some((h) => /name|customer|phone|owe|debt|magac/.test(h)) && !head.some((h) => amountText(h));
  const col: Record<string, number> = { name: 0, phone: 1, owes: 2, owesSlsh: 3, notes: 4 };
  if (hasHeader) {
    for (const k of Object.keys(col)) col[k] = -1;
    head.forEach((h, i) => {
      for (const [k, re] of HEADERS) if (col[k] === -1 && re.test(h) && !Object.values(col).includes(i)) { col[k] = i; break; }
    });
  }
  const have = new Set(existing.map((c) => keyOf(c.name, c.phone)));
  const seen = new Set<string>();
  return table.slice(hasHeader ? 1 : 0).map((cells, i) => {
    const get = (k: string) => (col[k] >= 0 ? cells[col[k]] ?? '' : '');
    const r: Row = { row: i + 1, name: get('name').trim(), phone: get('phone').trim(), owes: get('owes'), owesSlsh: get('owesSlsh'), notes: get('notes').trim() };
    const owes = amountText(r.owes);
    const owesSlsh = amountText(r.owesSlsh);
    const key = keyOf(r.name, r.phone);
    if (!r.name) r.problem = 'No name';
    else if (r.name.length > 120) r.problem = 'Name is too long';
    else if (r.phone.length > 40) r.problem = 'Phone is too long';
    else if (have.has(key)) r.problem = 'Already in your customers';
    else if (seen.has(key)) r.problem = 'In the file twice';
    else if (owes === null) r.problem = `Owes USD “${r.owes}” is not a number`;
    else if (owesSlsh === null || (owesSlsh && !/^\d+$/.test(owesSlsh))) r.problem = `Owes SLSH “${r.owesSlsh}” is not a whole number`;
    if (!r.problem) { seen.add(key); r.owes = owes ?? ''; r.owesSlsh = owesSlsh ?? ''; }
    return r;
  });
}

export function CustomerBulkUpload({ existing, onClose, onSaved }: { existing: { name: string; phone?: string | null }[]; onClose: () => void; onSaved: () => void }) {
  const { business, today } = useAuth();
  const { addToast } = useToast();
  const [text, setText] = useState('');
  const [fileName, setFileName] = useState('');
  const [saving, setSaving] = useState(false);
  const [savedRows, setSavedRows] = useState<Set<number>>(new Set());
  const [failed, setFailed] = useState('');
  const [uploadId] = useState(() => crypto.randomUUID());
  const rows = useMemo(() => readRows(text, existing), [text, existing]);
  const good = rows.filter((r) => !r.problem && !savedRows.has(r.row));
  const bad = rows.filter((r) => r.problem && !savedRows.has(r.row));
  const owed = good.reduce((s, r) => s + toCents(r.owes || '0'), 0);
  const owedSlsh = good.reduce((s, r) => s + toShillings(r.owesSlsh || '0'), 0);

  const download = () => {
    const a = document.createElement('a');
    a.href = URL.createObjectURL(new Blob([TEMPLATE], { type: 'text/csv' }));
    a.download = 'customers-template.csv';
    a.click();
    setTimeout(() => URL.revokeObjectURL(a.href), 1000);
  };
  const pick = async (file?: File) => {
    const content = await fileText(file, (m) => addToast('error', m, 7000));
    if (content === null) return;
    setFileName(file!.name); setSavedRows(new Set()); setFailed('');
    setText(content);
  };
  const upload = async () => {
    setSaving(true); setFailed('');
    const done = new Set(savedRows);
    try {
      for (let i = 0; i < good.length; i += CHUNK) {
        const part = good.slice(i, i + CHUNK);
        const key = `${uploadId}-${part[0].row}-${part[part.length - 1].row}-${part.length}`;
        await post('/customers/bulk', {
          business, date: today,
          rows: part.map((r) => ({ row: r.row, name: r.name, phone: r.phone, notes: r.notes, owes: r.owes ? toCents(r.owes) : 0, owesSlsh: r.owesSlsh ? toShillings(r.owesSlsh) : 0 })),
        }, key);
        part.forEach((r) => done.add(r.row));
        setSavedRows(new Set(done));
      }
      addToast('success', `${done.size} customers added`, 3000);
      onSaved(); onClose();
    } catch (e: any) {
      setFailed(`${done.size - savedRows.size} saved, then stopped: ${e.message}`);
      if (done.size > savedRows.size) onSaved();
    } finally {
      setSaving(false);
    }
  };

  return (
    <Modal open onClose={onClose} title="Bulk upload customers" width="lg"
      footer={<>
        <button type="button" className="btn btn-secondary" onClick={onClose}>Close</button>
        <button type="button" className="btn btn-primary" disabled={saving || !good.length} onClick={upload}>
          <Upload size={16} /> {saving ? `Saving… ${savedRows.size}/${good.length + savedRows.size}` : good.length ? `Add ${good.length} customer${good.length === 1 ? '' : 's'}` : 'Add customers'}
        </button>
      </>}>
      <div className="form-stack">
        <div className="bulk-steps">
          <div><strong>1.</strong> Columns: <strong>name</strong>, phone, owes USD, owes SLSH, notes (only the name is needed). <button type="button" className="btn btn-ghost btn-xs" onClick={download}><Download size={13} /> Download template</button></div>
          <div><strong>2.</strong> Choose the Excel (.xlsx) or CSV file — or copy the rows from Excel / Google Sheets and paste them below.</div>
          <div className="small muted">Owes USD and owes SLSH are old debts, kept as two separate debts (never converted). They are not counted as sales.</div>
        </div>
        <div className="row">
          <label className="btn btn-secondary btn-sm" style={{ cursor: 'pointer' }}>
            <Upload size={14} /> Choose file
            <input type="file" accept=".xlsx,.xlsm,.csv,.txt,.tsv,text/csv,text/plain,application/vnd.openxmlformats-officedocument.spreadsheetml.sheet" hidden onChange={(e) => { pick(e.target.files?.[0]); e.target.value = ''; }} />
          </label>
          {fileName && <span className="small muted">{fileName}</span>}
        </div>
        <textarea className="form-textarea bulk-paste" rows={5} value={text} placeholder={'name, phone, owes usd, owes slsh, notes\nCali Xasan, 063 444 1122, 103, 15000'}
          onChange={(e) => { setText(e.target.value); setFileName(''); setSavedRows(new Set()); setFailed(''); }} aria-label="Rows" />
        {rows.length > 0 && (
          <>
            <div className="row" style={{ gap: 14 }}>
              <span className="pill pill--ok">{good.length} ready</span>
              {bad.length > 0 && <span className="pill pill--bad">{bad.length} with a problem (not added)</span>}
              {savedRows.size > 0 && <span className="pill">{savedRows.size} saved</span>}
              {(owed > 0 || owedSlsh > 0) && <span className="small muted">Old debts {money(owed)} · {slsh(owedSlsh)}</span>}
            </div>
            {failed && <div className="mc-error">{failed}. Fix the row and press Add again — rows already saved are not sent twice.</div>}
            <div className="table-wrap bulk-preview">
              <table>
                <thead><tr><th>#</th><th>Name</th><th>Phone</th><th className="num">Owes USD</th><th className="num">Owes SLSH</th><th>Notes</th><th></th></tr></thead>
                <tbody>
                  {rows.map((r) => (
                    <tr key={r.row} className={savedRows.has(r.row) ? 'bulk-row--saved' : r.problem ? 'bulk-row--bad' : ''}>
                      <td className="small muted">{r.row}</td>
                      <td><strong>{r.name || '—'}</strong></td>
                      <td className="small">{r.phone}</td>
                      <td className="num">{r.problem ? r.owes : r.owes ? money(toCents(r.owes)) : '—'}</td>
                      <td className="num">{r.problem ? r.owesSlsh : r.owesSlsh ? slsh(toShillings(r.owesSlsh)) : '—'}</td>
                      <td className="small">{r.notes}</td>
                      <td className="small">{savedRows.has(r.row) ? 'Saved' : r.problem ? <span className="pos-out">{r.problem}</span> : 'OK'}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </>
        )}
      </div>
    </Modal>
  );
}
