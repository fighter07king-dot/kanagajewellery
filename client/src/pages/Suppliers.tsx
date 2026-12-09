import { useEffect, useMemo, useState } from 'react';
import { api } from '../api';
import { dOnly, g3 } from '../lib/format';
import type { Product, Supplier } from '../lib/types';
import { Icon } from '../ui/Icon';
import { Btn, Chip, Empty, Loading, Modal, Note, useApp, useLoad } from '../ui/kit';

/** Short shop name as printed on the tags (first word of the shop name): KANAGA. */
export function useShopShort() {
  const { meta } = useApp();
  return (meta.settings.shopName || '').toUpperCase().replace(/[^A-Z0-9 &.-]/g, '').split(/\s+/).filter(Boolean)[0] || '';
}

// ---------- shared list of suppliers (for pickers) ----------
let cache: Supplier[] | null = null;
const listeners = new Set<(s: Supplier[]) => void>();
export async function loadSuppliers(force = false) {
  if (cache && !force) return cache;
  cache = await api<Supplier[]>('/suppliers');
  listeners.forEach((f) => f(cache!));
  return cache;
}
export function useSuppliers() {
  const [list, setList] = useState<Supplier[]>(cache || []);
  useEffect(() => {
    listeners.add(setList);
    loadSuppliers().then(setList).catch(() => undefined);
    return () => { listeners.delete(setList); };
  }, []);
  return list;
}

/**
 * Supplier box: pick from the list as you type, or type a new name – a new supplier is added to the list when saved.
 * value = the typed name; onChange gives the name and the matching supplier (if any).
 */
export function SupplierPicker({ value, onChange, label = 'Supplier / karigar *', autoFocus }: { value: string; onChange: (name: string, s: Supplier | null) => void; label?: string; autoFocus?: boolean }) {
  const list = useSuppliers();
  const match = useMemo(() => list.find((s) => s.name.toLowerCase() === value.trim().toLowerCase()) || null, [list, value]);
  const id = useMemo(() => `sup-${Math.random().toString(36).slice(2, 8)}`, []);
  return (
    <label className="f"><span>{label}</span>
      <input className="in" list={id} value={value} maxLength={80} autoFocus={autoFocus} autoComplete="off" placeholder="Choose or type a new name"
        onChange={(e) => { const v = e.target.value; onChange(v, list.find((s) => s.name.toLowerCase() === v.trim().toLowerCase()) || null); }} />
      <datalist id={id}>{list.map((s) => <option key={s.id} value={s.name}>{[`Tag code ${s.code}`, s.city].filter(Boolean).join(' · ')}</option>)}</datalist>
      {value.trim() && <span className={`small ${match ? 'muted' : 'warn-t'}`}>{match ? [`Tag code ${match.code}`, match.city, match.phone].filter(Boolean).join(' · ') : 'New supplier – added to the list with its tag code when you save'}</span>}
    </label>
  );
}

// ---------- add / edit ----------
function SupplierModal({ s, onClose, onSaved }: { s: Supplier | null; onClose: () => void; onSaved: (x: Supplier) => void }) {
  const { toast } = useApp();
  const shop = useShopShort();
  const codeFixed = !!s && s.pieces > 0;
  const [f, setF] = useState({ name: s?.name || '', code: s?.code || '', phone: s?.phone || '', gstin: s?.gstin || '', city: s?.city || '', note: s?.note || '', active: s?.active ?? true });
  const [busy, setBusy] = useState(false);
  const set = (k: keyof typeof f, v: string | boolean) => setF((x) => ({ ...x, [k]: v }));
  async function save() {
    if (!f.name.trim()) return toast('Enter the supplier name', 'err');
    setBusy(true);
    try {
      const r = await api<Supplier>(s ? `/suppliers/${s.id}` : '/suppliers', { method: s ? 'PUT' : 'POST', body: f });
      toast(s ? `${r.name} saved` : `${r.name} added`, 'ok');
      loadSuppliers(true).catch(() => undefined);
      onSaved(r);
    } catch (e: any) { toast(e.message, 'err'); } finally { setBusy(false); }
  }
  return (
    <Modal title={s ? `Edit ${s.name}` : 'Add supplier'} onClose={onClose} footer={<><button className="btn" onClick={onClose}>Cancel</button><Btn className="pri" busy={busy} onClick={save}><Icon name="check" />Save</Btn></>}>
      <label className="f"><span>Supplier / karigar name *</span><input className="in" autoFocus value={f.name} maxLength={80} onChange={(e) => set('name', e.target.value)} /></label>
      <div className="grid g2" style={{ gap: '0 14px' }}>
        {codeFixed ? (
          <div className="f"><span>Tag code</span><div className="calc-box num"><b>{s!.code}</b> <span className="small muted">· on tags as {shop ? `${shop}-` : ''}{s!.code} · fixed</span></div></div>
        ) : (
          <label className="f"><span>Tag code</span><input className="in" value={f.code} maxLength={4} placeholder="Automatic" style={{ textTransform: 'uppercase' }} onChange={(e) => set('code', e.target.value.toUpperCase().replace(/[^A-Z0-9]/g, ''))} />
            <span className="small muted">{s ? 'Can change until the first piece comes in.' : 'Leave blank: first letter of the name – A, then A1, A2 …'}</span></label>
        )}
        <label className="f"><span>Phone</span><input className="in" inputMode="numeric" value={f.phone} maxLength={12} onChange={(e) => set('phone', e.target.value.replace(/\D/g, ''))} /></label>
        <label className="f"><span>GSTIN</span><input className="in" value={f.gstin} maxLength={15} style={{ textTransform: 'uppercase' }} onChange={(e) => set('gstin', e.target.value.toUpperCase())} /></label>
        <label className="f"><span>Town / city</span><input className="in" value={f.city} maxLength={60} onChange={(e) => set('city', e.target.value)} /></label>
      </div>
      <label className="f"><span>Note</span><input className="in" value={f.note} maxLength={200} onChange={(e) => set('note', e.target.value)} /></label>
      {s && <label className="chk"><input type="checkbox" checked={f.active} onChange={(e) => set('active', e.target.checked)} /><span>Active – shows in the list when stock comes in</span></label>}
    </Modal>
  );
}

// ---------- one supplier: pieces and stock entries ----------
function SupplierView({ s, onClose, onEdit }: { s: Supplier; onClose: () => void; onEdit: () => void }) {
  const shop = useShopShort();
  const [tab, setTab] = useState<'stock' | 'sold' | 'withdrawn' | 'inwards'>('stock');
  const pieces = useLoad(() => (tab === 'inwards' ? Promise.resolve([] as Product[]) : api<Product[]>(`/products?supplier=${s.id}&status=${tab}`)), [tab, s.id]);
  const inwards = useLoad(() => (tab === 'inwards' ? api<any[]>(`/inwards?supplier=${s.id}&from=2000-01-01`) : Promise.resolve([])), [tab, s.id]);
  return (
    <Modal wide title={s.name} onClose={onClose} footer={<button className="btn" onClick={onEdit}>Edit details</button>}>
      <div className="meta" style={{ marginTop: 0 }}><span>Tag code <b>{s.code}</b> · tags print {shop ? `${shop}-` : ''}{s.code}</span>{s.city && <span>{s.city}</span>}{s.phone && <span>{s.phone}</span>}{s.gstin && <span>GSTIN {s.gstin}</span>}{!s.active && <span className="warn-t">Inactive</span>}</div>
      <div className="tabs mt">
        <button className={`tab ${tab === 'stock' ? 'on' : ''}`} onClick={() => setTab('stock')}>In stock ({s.inStock})</button>
        <button className={`tab ${tab === 'sold' ? 'on' : ''}`} onClick={() => setTab('sold')}>Sold ({s.sold})</button>
        {s.withdrawn > 0 && <button className={`tab ${tab === 'withdrawn' ? 'on' : ''}`} onClick={() => setTab('withdrawn')}>Withdrawn ({s.withdrawn})</button>}
        <button className={`tab ${tab === 'inwards' ? 'on' : ''}`} onClick={() => setTab('inwards')}>Stock entries ({s.inwards})</button>
      </div>
      <div className="scroll mt">
        {tab !== 'inwards' ? (pieces.loading && !pieces.data ? <Loading /> : !pieces.data?.length ? <Empty icon="tag" text="No pieces" /> : (
          <table className="t"><thead><tr><th>Tag</th><th>Item</th><th>Purity</th><th className="r">Gross g</th><th className="r">Net g</th><th>Came in</th><th>Status</th></tr></thead>
            <tbody>{pieces.data.map((p) => <tr key={p.id}><td className="num"><b>{p.tag}</b></td><td>{p.name}</td><td>{p.purity}</td><td className="r num">{g3(p.grossWt)}</td><td className="r num">{g3(p.netWt)}</td><td className="small">{p.inwardNo || '–'}</td><td><Chip s={p.status} /></td></tr>)}</tbody></table>
        )) : (inwards.loading && !inwards.data ? <Loading /> : !inwards.data?.length ? <Empty icon="inward" text="No stock entries" /> : (
          <table className="t"><thead><tr><th>Inward</th><th>Date</th><th>Bill no.</th><th className="r">Pieces</th><th className="r">Gross g</th><th>Entered by</th></tr></thead>
            <tbody>{inwards.data.map((i) => <tr key={i.id}><td className="num"><b>{i.inwardNo}</b></td><td>{dOnly(i.date)}</td><td>{i.supplierRef || '–'}</td><td className="r num">{i.pieces}</td><td className="r num">{g3(i.grossWt)}</td><td className="small">{i.createdBy}</td></tr>)}</tbody></table>
        ))}
      </div>
    </Modal>
  );
}

/** Suppliers / karigars who bring stock. Every piece remembers its supplier. */
export function Suppliers() {
  const [all, setAll] = useState(false);
  const [q, setQ] = useState('');
  const { data, loading, reload } = useLoad(() => api<Supplier[]>(`/suppliers${all ? '?all=1' : ''}`), [all]);
  const [edit, setEdit] = useState<Supplier | 'new' | null>(null);
  const [view, setView] = useState<Supplier | null>(null);
  const rows = (data || []).filter((s) => !q.trim() || `${s.name} ${s.code || ''} ${s.city} ${s.phone}`.toLowerCase().includes(q.trim().toLowerCase()));
  return (
    <>
      <div className="card">
        <div className="card-h">
          <div className="filters">
            <input className="in" placeholder="Search name, code, town, phone" value={q} onChange={(e) => setQ(e.target.value)} style={{ width: 260 }} aria-label="Search suppliers" />
            <label className="chk" style={{ margin: 0 }}><input type="checkbox" checked={all} onChange={(e) => setAll(e.target.checked)} /><span>Show inactive</span></label>
          </div>
          <div className="sp"><button className="btn sm pri" onClick={() => setEdit('new')}><Icon name="plus" />Add supplier</button></div>
        </div>
        {loading && !data ? <Loading /> : !rows.length ? <Empty icon="users" text={q ? 'No supplier matches' : 'No suppliers yet. They are added when stock comes in, or here.'} /> : (
          <div className="scroll"><table className="t">
            <thead><tr><th>Supplier / karigar</th><th>Tag code</th><th>Phone</th><th className="r">In stock</th><th className="r">Stock gross g</th><th className="r">Sold</th><th>Last stock in</th><th /></tr></thead>
            <tbody>{rows.map((s) => (
              <tr key={s.id} className={s.active ? '' : 'muted'}>
                <td><button className="linkbtn" style={{ fontWeight: 600 }} onClick={() => setView(s)}>{s.name}</button>{(s.city || s.gstin) && <div className="small muted">{[s.city, s.gstin && `GSTIN ${s.gstin}`].filter(Boolean).join(' · ')}</div>}{!s.active && <div className="small warn-t">Inactive</div>}</td>
                <td className="num"><b>{s.code}</b></td>
                <td className="num">{s.phone || '–'}</td>
                <td className="r num">{s.inStock}{s.reserved > 0 && <div className="small muted">+{s.reserved} reserved</div>}</td>
                <td className="r num">{g3(s.stockGrossWt)}</td>
                <td className="r num">{s.sold}</td>
                <td className="small">{s.lastInward ? dOnly(s.lastInward) : '–'}</td>
                <td className="r acts"><button className="btn sm" onClick={() => setView(s)}>Pieces</button><button className="btn sm" onClick={() => setEdit(s)}>Edit</button></td>
              </tr>))}</tbody>
          </table></div>
        )}
      </div>
      <Note kind="i">A supplier is added automatically the first time their name is used in a stock entry. Each supplier gets a tag code from the first letter of the name – the first “A” supplier is A, the next A1, then A2 – and every tag prints it after the shop name (KANAGA-A1). The code is fixed once their first piece comes in. Every tag number keeps its supplier – it shows when the tag is scanned or looked up.</Note>
      {edit && <SupplierModal s={edit === 'new' ? null : edit} onClose={() => setEdit(null)} onSaved={() => { setEdit(null); reload(); }} />}
      {view && <SupplierView s={view} onClose={() => setView(null)} onEdit={() => { setEdit(view); setView(null); }} />}
    </>
  );
}
