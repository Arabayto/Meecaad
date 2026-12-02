import { useMemo, useState } from 'react';
import { Download, ListPlus, Upload } from 'lucide-react';
import { get, money, post, toCents } from '../api';
import { useToast } from '../contexts/ToastContext';
import { Modal } from './Modal';
import { fileText, parseTable } from './ProductBulkUpload';
import { COMMON_MENU } from './commonMenu';
import { useLoad } from './ui';

/**
 * Restaurant menu, many items at once: name, category, price — from an Excel (.xlsx) or CSV file,
 * rows pasted from Excel / Google Sheets, or the ready common menu (prices to be checked first).
 * Checked on screen; good rows saved in parts of 25 (each all-or-nothing, safe to retry).
 */
interface Row { row: number; name: string; category: string; price: string; problem?: string }
const CHUNK = 25;
const TEMPLATE = 'name,category,price\nShaah caano (milk tea),Tea & coffee,0.50\nBariis hilib ari (Nafar),Rice & pasta,4.00\nBariis hilib ari (Haaf),Rice & pasta,2.50\n';
const priceText = (v: string) => {
  const t = v.replace(/[$\s]/g, '').replace(/,(?=\d{3}(\D|$))/g, '').replace(',', '.');
  return /^\d+(\.\d{1,2})?$/.test(t) ? t : null;
};

function readRows(text: string, onMenu: string[], categories: string[]): Row[] {
  const table = parseTable(text);
  if (!table.length) return [];
  const head = table[0].map((c) => c.toLowerCase());
  const hasHeader = head.some((h) => /name|item|magac|categ|price|qiimo/.test(h)) && !head.some((h) => priceText(h));
  const col = { name: 0, category: 1, price: 2 };
  if (hasHeader) {
    const find = (re: RegExp, d: number) => { const i = head.findIndex((h) => re.test(h)); return i === -1 ? d : i; };
    col.name = find(/name|item|magac/, 0); col.category = find(/categ|group|nooc/, -1); col.price = find(/price|qiimo|sell/, -1);
  }
  const have = new Set(onMenu.map((n) => n.trim().toLowerCase()));
  const cats = new Set(categories.map((c) => c.toLowerCase()));
  const seen = new Set<string>();
  return table.slice(hasHeader ? 1 : 0).map((cells, i) => {
    const get_ = (k: number) => (k >= 0 ? (cells[k] ?? '').trim() : '');
    const r: Row = { row: i + 1, name: get_(col.name), category: get_(col.category), price: get_(col.price) };
    const key = r.name.toLowerCase();
    const price = priceText(r.price);
    if (!r.name) r.problem = 'No name';
    else if (have.has(key)) r.problem = 'Already on the menu';
    else if (seen.has(key)) r.problem = 'In the list twice';
    else if (price === null || !(Number(price) > 0)) r.problem = `Price “${r.price}” is not a number`;
    else if (r.category && !cats.has(r.category.toLowerCase())) r.problem = 'NEW_CATEGORY';
    if (!r.problem || r.problem === 'NEW_CATEGORY') { seen.add(key); r.price = price ?? r.price; }
    return r;
  });
}

export function MenuBulkUpload({ onMenu, onClose, onSaved }: { onMenu: string[]; onClose: () => void; onSaved: () => void }) {
  const { addToast } = useToast();
  const cats = useLoad(() => get('/product-categories', { business: 'restaurant' }), []);
  const [text, setText] = useState('');
  const [fileName, setFileName] = useState('');
  const [saving, setSaving] = useState(false);
  const [savedRows, setSavedRows] = useState<Set<number>>(new Set());
  const [failed, setFailed] = useState('');
  const [uploadId] = useState(() => crypto.randomUUID());
  const catNames = useMemo(() => (cats.data ?? []).filter((c: any) => c.active).map((c: any) => c.name as string), [cats.data]);
  const rows = useMemo(() => readRows(text, onMenu, catNames), [text, onMenu, catNames]);
  const good = rows.filter((r) => !r.problem && !savedRows.has(r.row));
  const bad = rows.filter((r) => r.problem && r.problem !== 'NEW_CATEGORY' && !savedRows.has(r.row));
  const newCats = [...new Set(rows.filter((r) => r.problem === 'NEW_CATEGORY').map((r) => r.category))];

  const loadCommon = () => {
    const list = COMMON_MENU.filter(([, name]) => !onMenu.some((n) => n.toLowerCase() === name.toLowerCase()));
    setText(`name,category,price\n${list.map(([c, n, p]) => `"${n}","${c}",${p.toFixed(2)}`).join('\n')}`);
    setFileName(''); setSavedRows(new Set()); setFailed('');
  };
  const registerCats = async () => {
    try {
      for (const name of newCats) await post('/product-categories', { business: 'restaurant', name });
      addToast('success', `${newCats.length} categor${newCats.length === 1 ? 'y' : 'ies'} registered`, 3000);
      cats.reload();
    } catch (e: any) { addToast('error', e.message, 5000); }
  };
  const download = () => {
    const a = document.createElement('a');
    a.href = URL.createObjectURL(new Blob([TEMPLATE], { type: 'text/csv' }));
    a.download = 'menu-template.csv'; a.click();
    setTimeout(() => URL.revokeObjectURL(a.href), 1000);
  };
  const pick = async (file?: File) => {
    const content = await fileText(file, (m) => addToast('error', m, 7000));
    if (content === null) return;
    setFileName(file!.name); setSavedRows(new Set()); setFailed(''); setText(content);
  };
  const upload = async () => {
    setSaving(true); setFailed('');
    const done = new Set(savedRows);
    try {
      for (let i = 0; i < good.length; i += CHUNK) {
        const part = good.slice(i, i + CHUNK);
        const key = `${uploadId}-${part[0].row}-${part[part.length - 1].row}-${part.length}`;
        await post('/products/bulk', { business: 'restaurant', rows: part.map((r) => ({ row: r.row, name: r.name, category: r.category, price: toCents(r.price) })) }, key);
        part.forEach((r) => done.add(r.row));
        setSavedRows(new Set(done));
      }
      addToast('success', `${done.size} menu items added`, 3000);
      onSaved(); onClose();
    } catch (e: any) {
      setFailed(`${done.size - savedRows.size} saved, then stopped: ${e.message}`);
      if (done.size > savedRows.size) onSaved();
    } finally { setSaving(false); }
  };

  return (
    <Modal open onClose={onClose} title="Bulk menu import" width="lg"
      footer={<>
        <button type="button" className="btn btn-secondary" onClick={onClose}>Close</button>
        <button type="button" className="btn btn-primary" disabled={saving || !good.length} onClick={upload}>
          <Upload size={16} /> {saving ? `Saving… ${savedRows.size}/${good.length + savedRows.size}` : good.length ? `Add ${good.length} item${good.length === 1 ? '' : 's'}` : 'Add items'}
        </button>
      </>}>
      <div className="form-stack">
        <div className="bulk-steps">
          <div><strong>1.</strong> Columns: <strong>name, category, price</strong>. <button type="button" className="btn btn-ghost btn-xs" onClick={download}><Download size={13} /> Download template</button></div>
          <div><strong>2.</strong> Choose the Excel (.xlsx) or CSV file, paste rows from Excel / Google Sheets — or start from the common menu and change the prices.</div>
        </div>
        <div className="row">
          <button type="button" className="btn btn-secondary btn-sm" onClick={loadCommon}><ListPlus size={14} /> Load the common menu ({COMMON_MENU.length} items)</button>
          <label className="btn btn-secondary btn-sm" style={{ cursor: 'pointer' }}>
            <Upload size={14} /> Choose file
            <input type="file" accept=".xlsx,.xlsm,.csv,.txt,.tsv,text/csv,text/plain,application/vnd.openxmlformats-officedocument.spreadsheetml.sheet" hidden onChange={(e) => { pick(e.target.files?.[0]); e.target.value = ''; }} />
          </label>
          {fileName && <span className="small muted">{fileName}</span>}
        </div>
        <textarea className="form-textarea bulk-paste" rows={5} value={text} placeholder={'name, category, price\nShaah caano, Tea & coffee, 0.50'} aria-label="Rows"
          onChange={(e) => { setText(e.target.value); setFileName(''); setSavedRows(new Set()); setFailed(''); }} />
        {newCats.length > 0 && (
          <div className="mc-warn">
            These categories are not registered yet: <strong>{newCats.join(', ')}</strong>.{' '}
            <button type="button" className="btn btn-primary btn-xs" onClick={registerCats}>Register {newCats.length === 1 ? 'it' : `these ${newCats.length}`}</button>
          </div>
        )}
        {rows.length > 0 && (
          <>
            <div className="row" style={{ gap: 14 }}>
              <span className="pill pill--ok">{good.length} ready</span>
              {bad.length > 0 && <span className="pill pill--bad">{bad.length} with a problem (not added)</span>}
              {savedRows.size > 0 && <span className="pill">{savedRows.size} saved</span>}
            </div>
            {failed && <div className="mc-error">{failed}. Fix the row and press Add again — rows already saved are not sent twice.</div>}
            <div className="table-wrap bulk-preview">
              <table>
                <thead><tr><th>#</th><th>Name</th><th>Category</th><th className="num">Price</th><th></th></tr></thead>
                <tbody>
                  {rows.map((r) => (
                    <tr key={r.row} className={savedRows.has(r.row) ? 'bulk-row--saved' : r.problem ? 'bulk-row--bad' : ''}>
                      <td className="small muted">{r.row}</td><td><strong>{r.name || '—'}</strong></td><td className="small">{r.category || '—'}</td>
                      <td className="num">{priceText(r.price) ? money(toCents(r.price)) : r.price}</td>
                      <td className="small">{savedRows.has(r.row) ? 'Saved' : r.problem === 'NEW_CATEGORY' ? <span className="pos-out">Category not registered</span> : r.problem ? <span className="pos-out">{r.problem}</span> : 'OK'}</td>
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
