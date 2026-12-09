import { useEffect, useState } from 'react';
import { api, openPdf } from '../api';
import { loadSuppliers, SupplierPicker } from './Suppliers';
import { registerDraft } from '../lib/drafts';
import { dOnly, dt, g3, inr, inr0, localDate, n, pieceMaking, r2 } from '../lib/format';
import type { Category, Product, ScanResult, TagSettings } from '../lib/types';
import { Icon } from '../ui/Icon';
import { Btn, Chip, Empty, Loading, Modal, Note, useApp, useLoad } from '../ui/kit';
import { ScanBox } from '../ui/Scan';
import { addScannedToEstimate } from './EstimateForm';

export interface Piece {
  category: string; typeId: string; name: string; purity: string; grossWt: string; stoneWt: string; stoneType: string; stonePcs: string; stoneAmount: string;
  vaPct: string; making: string; makingMode: 'fixed' | 'per_g'; size: string; huid: string; rfid: string; note: string;
}
export const blankPiece = (like?: Piece): Piece => like
  ? { ...like, grossWt: '', stoneWt: '', stonePcs: like.stonePcs, size: '', huid: '', rfid: '', note: '' }
  : { category: 'RG', typeId: '', name: '', purity: '22K', grossWt: '', stoneWt: '', stoneType: '', stonePcs: '', stoneAmount: '', vaPct: '', making: '', makingMode: 'fixed', size: '', huid: '', rfid: '', note: '' };
const pieceFrom = (p: Product): Piece => ({
  category: p.category || '', typeId: p.typeId ? String(p.typeId) : '', name: p.name === (p.typeName || p.categoryName) ? '' : p.name, purity: p.purity, grossWt: String(p.grossWt), stoneWt: Number(p.stoneWt) ? String(p.stoneWt) : '',
  stoneType: p.stoneType || '', stonePcs: p.stonePcs ? String(p.stonePcs) : '', stoneAmount: Number(p.stoneAmount) ? String(p.stoneAmount) : '',
  vaPct: Number(p.vaPct) ? String(p.vaPct) : '', making: Number(p.making) ? String(p.making) : '', makingMode: p.makingMode || 'fixed',
  size: p.size || '', huid: p.huid || '', rfid: p.rfid || '', note: p.note || '',
});
const body = (p: Piece) => ({ ...p, typeId: p.typeId ? Number(p.typeId) : null, grossWt: p.grossWt, stoneWt: p.stoneWt || 0, stonePcs: p.stonePcs || 0, stoneAmount: p.stoneAmount || 0, vaPct: p.vaPct || 0, making: p.making || 0 });
const STONES = ['CZ', 'American diamond', 'Diamond', 'Ruby', 'Emerald', 'Kemp', 'Pearl', 'Polki', 'Navaratna', 'Coral', 'Sapphire'];

// Categories with their types (all of them, switched off ones too – pickers show those only for pieces that have them).
let catCache: Category[] | null = null;
const catListeners = new Set<(c: Category[]) => void>();
export async function reloadCategories() {
  catCache = await api<Category[]>('/product-categories?all=1');
  catListeners.forEach((f) => f(catCache!));
  return catCache;
}
export function useCategories() {
  const [c, setC] = useState<Category[]>(catCache || []);
  useEffect(() => {
    catListeners.add(setC);
    if (!catCache) reloadCategories().catch(() => undefined);
    return () => { catListeners.delete(setC); };
  }, []);
  return c;
}
/** Does this category ask for a type on every new piece? */
export const needsType = (cats: Category[], code: string) => !!cats.find((c) => c.code === code)?.types.some((t) => t.active);

/** Making shown the way it was entered: ₹500 or ₹50/g. */
export const makingText = (p: Pick<Product, 'making' | 'makingMode'>) => (Number(p.making) ? `${inr0(p.making)}${p.makingMode === 'per_g' ? '/g' : ''}` : '–');
export const stoneText = (p: Pick<Product, 'stoneType' | 'stonePcs' | 'stoneWt' | 'stoneAmount'>) =>
  (Number(p.stoneWt) > 0 || p.stoneType ? `${p.stoneType || 'Stone'}${p.stonePcs ? ` · ${p.stonePcs} pc` : ''} · ${g3(p.stoneWt)} g${Number(p.stoneAmount) ? ` · ${inr0(p.stoneAmount)}` : ''}` : '–');

/** All the details of one piece, as typed by the inventory manager. */
export function PieceFields({ p, set, idx, onRfidEnter }: { p: Piece; set: (k: keyof Piece, v: string) => void; idx: number; onRfidEnter?: () => void }) {
  const { meta } = useApp();
  const cats = useCategories();
  const net = Math.max(0, r2((n(p.grossWt) - n(p.stoneWt)) * 1000) / 1000);
  const cat = cats.find((c) => c.code === p.category);
  const types = (cat?.types || []).filter((t) => t.active || String(t.id) === p.typeId);
  const typeName = types.find((t) => String(t.id) === p.typeId)?.name || '';
  return (
    <div className="piece-grid">
      <label className="f"><span>Category *</span>
        <select className="in" value={p.category} onChange={(e) => { set('category', e.target.value); set('typeId', ''); }}>
          {!p.category && <option value="">Choose…</option>}
          {cats.filter((c) => c.active || c.code === p.category).map((c) => <option key={c.code} value={c.code}>{c.name} ({c.code})</option>)}
        </select></label>
      <label className="f"><span>Type{types.some((t) => t.active) ? ' *' : ''}</span>
        <select className="in" value={p.typeId} disabled={!types.length} onChange={(e) => set('typeId', e.target.value)}>
          <option value="">{types.length ? 'Choose…' : 'No types'}</option>
          {types.map((t) => <option key={t.id} value={t.id}>{t.name}</option>)}
        </select></label>
      <label className="f span2"><span>Name / design</span><input className="in" value={p.name} maxLength={80} placeholder={typeName || cat?.name || ''} onChange={(e) => set('name', e.target.value)} /></label>
      <label className="f"><span>Purity *</span><select className="in" value={p.purity} onChange={(e) => set('purity', e.target.value)}>{meta.purities.map((x) => <option key={x.code} value={x.code}>{x.label}</option>)}</select></label>
      <label className="f"><span>Gross wt (g) *</span><input className="in r" inputMode="decimal" value={p.grossWt} onChange={(e) => set('grossWt', e.target.value)} /></label>
      <label className="f"><span>Stone wt (g)</span><input className="in r" inputMode="decimal" value={p.stoneWt} onChange={(e) => set('stoneWt', e.target.value)} /></label>
      <div className="f"><span>Net wt (g)</span><div className="calc-box num">{g3(net)}</div></div>
      <label className="f"><span>Stone type</span><input className="in" list="kj-stones" value={p.stoneType} maxLength={60} placeholder="CZ, Ruby, Kemp…" onChange={(e) => set('stoneType', e.target.value)} /></label>
      <label className="f"><span>Stone pcs</span><input className="in r" inputMode="numeric" value={p.stonePcs} onChange={(e) => set('stonePcs', e.target.value.replace(/\D/g, ''))} /></label>
      <label className="f"><span>Stone value (₹)</span><input className="in r" inputMode="decimal" value={p.stoneAmount} onChange={(e) => set('stoneAmount', e.target.value)} /></label>
      <label className="f"><span>VA %</span><input className="in r" inputMode="decimal" value={p.vaPct} onChange={(e) => set('vaPct', e.target.value)} /></label>
      <div className="f span2"><span>Making charge (₹)</span>
        <div className="mk"><input className="in r" inputMode="decimal" value={p.making} aria-label="Making charge" onChange={(e) => set('making', e.target.value)} />
          <select className="in" value={p.makingMode} aria-label="Making per" onChange={(e) => set('makingMode', e.target.value)}><option value="fixed">per piece</option><option value="per_g">per gram</option></select></div></div>
      <label className="f"><span>Size</span><input className="in" value={p.size} maxLength={20} placeholder="16, 2.6, 18 in" onChange={(e) => set('size', e.target.value)} /></label>
      <label className="f"><span>HUID</span><input className="in" value={p.huid} maxLength={6} style={{ textTransform: 'uppercase' }} onChange={(e) => set('huid', e.target.value.toUpperCase().replace(/[^A-Z0-9]/g, ''))} /></label>
      <label className="f span2"><span><Icon name="rfid" /> RFID tag ID</span>
        <input className="in" data-rfid={idx} value={p.rfid} placeholder="Hold the RFID tag at the reader (optional)" autoComplete="off" spellCheck={false}
          onChange={(e) => set('rfid', e.target.value)} onKeyDown={(e) => { if (e.key === 'Enter') { e.preventDefault(); onRfidEnter?.(); } }} /></label>
      <label className="f" style={{ gridColumn: '1 / -1' }}><span>Note</span><input className="in" value={p.note} maxLength={200} onChange={(e) => set('note', e.target.value)} /></label>
      <datalist id="kj-stones">{STONES.map((s) => <option key={s} value={s} />)}</datalist>
    </div>
  );
}

// Tag printer settings (cached) – tells the print buttons whether a tag printer is connected to the server.
let tagCache: TagSettings | null = null;
export function setTagCache(t: TagSettings) { tagCache = t; }
export function useTagSettings() {
  const { user } = useApp();
  const [t, setT] = useState<TagSettings | null>(tagCache);
  useEffect(() => {
    if (tagCache || (user.role !== 'admin' && user.role !== 'inventory')) return;
    api<{ settings: TagSettings }>('/tag-printer').then((r) => { tagCache = r.settings; setT(r.settings); }).catch(() => undefined);
  }, [user.role]);
  return t;
}

/**
 * Print tags for the given pieces: straight to the tag printer (when it is connected to the server), or as a PDF –
 * jewellery tags at the size set under Tag printer, 50 × 25 mm labels, or A4 label sheets.
 * VA and making are printed only if ticked (customers see the tag).
 */
export function TagPrint({ ids, label }: { ids: number[]; label?: string }) {
  const { toast } = useApp();
  const ts = useTagSettings();
  const direct = !!ts && ts.connection !== 'pdf';
  const [mode, setMode] = useState(() => { try { return localStorage.getItem('kj_tag_mode') || ''; } catch { return ''; } });
  const [charges, setCharges] = useState<boolean | null>(null);
  const [busy, setBusy] = useState(false);
  const opts: [string, string][] = [
    ...(direct ? [['printer', `Tag printer${ts!.connection === 'network' ? ` (${ts!.host})` : ts!.printerName ? ` – ${ts!.printerName}` : ''}`] as [string, string]] : []),
    ['jewel', `Jewellery tag PDF${ts ? ` · ${ts.widthMm} × ${ts.heightMm} mm` : ''}`],
    ['label', 'Label 50 × 25 mm PDF'],
    ['a4', 'A4 sheet · 21 labels PDF'],
  ];
  const m = opts.some((o) => o[0] === mode) ? mode : opts[0][0];
  const showCharges = charges ?? (ts ? ts.fields.va || ts.fields.making : false);
  const n = ids.length;
  async function print() {
    try { localStorage.setItem('kj_tag_mode', m); } catch { /* ignore */ }
    setBusy(true);
    try {
      if (m === 'printer') {
        const r = await api<{ printed: number; copies: number; printer: string }>('/tags/print', { method: 'POST', body: { ids, charges: showCharges } });
        toast(`${r.printed} tag${r.printed === 1 ? '' : 's'} sent to the printer${r.copies > 1 ? ` (${r.copies} copies each)` : ''}`, 'ok');
      } else {
        await openPdf(`/tags/pdf?ids=${ids.join(',')}&size=${m}&charges=${showCharges ? 1 : 0}`);
      }
    } catch (e: any) { toast(e.message, 'err'); } finally { setBusy(false); }
  }
  return (
    <div className="tagprint">
      <select className="in" value={m} onChange={(e) => setMode(e.target.value)} aria-label="Print on">
        {opts.map(([k, l]) => <option key={k} value={k}>{l}</option>)}
      </select>
      <label className="chk" title="Customers see the tag"><input type="checkbox" checked={showCharges} onChange={(e) => setCharges(e.target.checked)} /><span>Show VA &amp; making</span></label>
      <Btn className="pri" busy={busy} disabled={!n} onClick={print}><Icon name="print" />{label || `Print ${n} tag${n === 1 ? '' : 's'}`}</Btn>
    </div>
  );
}

// ---------- Stock inward ----------
interface Draft { supplier: string; supplierId: number | null; supplierRef: string; note: string; date: string; pieces: Piece[] }
let draft: Draft | null = null;
registerDraft(() => { draft = null; });
const blankDraft = (): Draft => ({ supplier: '', supplierId: null, supplierRef: '', note: '', date: localDate(), pieces: [blankPiece()] });

function NewInward({ onSaved }: { onSaved: (r: any) => void }) {
  const { toast, meta } = useApp();
  const cats = useCategories();
  const [d, setD] = useState<Draft>(() => draft || blankDraft());
  const [busy, setBusy] = useState(false);
  useEffect(() => { draft = d; }, [d]);
  const setP = (i: number) => (k: keyof Piece, v: string) => setD((x) => ({ ...x, pieces: x.pieces.map((p, j) => (j === i ? { ...p, [k]: v } : p)) }));
  const add = (copyOf?: number) => setD((x) => ({ ...x, pieces: [...x.pieces, blankPiece(x.pieces[copyOf ?? x.pieces.length - 1])] }));
  const del = (i: number) => setD((x) => ({ ...x, pieces: x.pieces.length > 1 ? x.pieces.filter((_, j) => j !== i) : [blankPiece()] }));
  const metal = (code: string) => meta.purities.find((p) => p.code === code)?.metal;
  const filled = d.pieces.filter((p) => n(p.grossWt) > 0);
  const sum = (f: (p: Piece) => number) => filled.reduce((s, p) => s + f(p), 0);
  const gross = sum((p) => n(p.grossWt));
  const goldNet = sum((p) => (metal(p.purity) === 'Gold' ? n(p.grossWt) - n(p.stoneWt) : 0));
  const silverNet = sum((p) => (metal(p.purity) === 'Silver' ? n(p.grossWt) - n(p.stoneWt) : 0));
  function nextRfid(i: number) {
    const el = document.querySelector<HTMLInputElement>(`[data-rfid="${i + 1}"]`);
    if (el) el.focus(); else toast('RFID read. Add the next piece or save.', 'ok');
  }
  async function save() {
    if (!d.supplier.trim()) return toast('Choose who brought the stock (supplier / karigar)', 'err');
    // Drop empty cards first, so "Piece 3" in a message is the third card on screen.
    const pieces = d.pieces.filter((p) => p.grossWt.trim() || p.name.trim());
    if (!pieces.length) return toast('Enter the gross weight of at least one piece', 'err');
    if (pieces.length !== d.pieces.length) setD((x) => ({ ...x, pieces }));
    const bad = pieces.findIndex((p) => !(n(p.grossWt) > 0) || !p.category);
    if (bad >= 0) return toast(`Piece ${bad + 1}: choose the category and enter the gross weight`, 'err');
    const noType = pieces.findIndex((p) => !p.typeId && needsType(cats, p.category));
    if (noType >= 0) return toast(`Piece ${noType + 1}: choose the type`, 'err');
    setBusy(true);
    try {
      const r = await api<any>('/inwards', { method: 'POST', body: { supplierId: d.supplierId, supplier: d.supplier, supplierRef: d.supplierRef, note: d.note, date: d.date, items: pieces.map(body) } });
      if (!d.supplierId) loadSuppliers(true).catch(() => undefined);
      toast(`${r.inwardNo}: ${r.items.length} piece${r.items.length === 1 ? '' : 's'} added to stock`, 'ok');
      draft = null; setD(blankDraft()); onSaved(r);
    } catch (e: any) { toast(e.message, 'err'); } finally { setBusy(false); }
  }
  return (
    <div className="grid has-mbar">
      <div className="card"><div className="card-h"><h3>Stock coming in</h3><span className="small muted">Each piece gets its own tag number when saved</span></div>
        <div className="card-b"><div className="grid g4 tight">
          <SupplierPicker label="Brought by (supplier / karigar) *" value={d.supplier} onChange={(name, sp) => setD((x) => ({ ...x, supplier: name, supplierId: sp?.id ?? null }))} />
          <label className="f"><span>Supplier bill / challan no.</span><input className="in" value={d.supplierRef} maxLength={40} onChange={(e) => setD({ ...d, supplierRef: e.target.value })} /></label>
          <label className="f"><span>Date</span><input className="in" type="date" value={d.date} max={localDate()} onChange={(e) => setD({ ...d, date: e.target.value })} /></label>
          <label className="f"><span>Note</span><input className="in" value={d.note} maxLength={200} onChange={(e) => setD({ ...d, note: e.target.value })} /></label>
        </div></div></div>

      {d.pieces.map((p, i) => (
        <div className="card piece" key={i}>
          <div className="card-h"><h3>Piece {i + 1}</h3><span className="small muted">{n(p.grossWt) > 0 ? `${g3(n(p.grossWt))} g · ${p.purity}` : 'Tag number is given when saved'}</span>
            <div className="sp"><button className="btn sm" onClick={() => add(i)} title="New piece with the same category, type, purity, VA and making"><Icon name="plus" />Copy as next piece</button>
              <button className="x" onClick={() => del(i)} aria-label={`Remove piece ${i + 1}`}><Icon name="x" /></button></div></div>
          <div className="card-b"><PieceFields p={p} set={setP(i)} idx={i} onRfidEnter={() => nextRfid(i)} /></div>
        </div>
      ))}
      <div className="row"><button className="btn" onClick={() => add()}><Icon name="plus" />Add piece</button>
        <span className="small muted">“Copy as next piece” keeps the category, type, purity, stone, VA and making – just enter the new weight.</span></div>

      <div className="card"><div className="card-b inward-sum">
        <div><span>Pieces</span><b className="num">{filled.length}</b></div>
        <div><span>Gross weight</span><b className="num">{g3(gross)} g</b></div>
        <div><span>Gold net</span><b className="num">{g3(goldNet)} g</b></div>
        <div><span>Silver net</span><b className="num">{g3(silverNet)} g</b></div>
        <Btn className="pri" busy={busy} onClick={save}><Icon name="check" />Save &amp; give tag numbers</Btn>
      </div></div>
      <div className="mbar" role="region" aria-label="Stock entry total">
        <div><span>{filled.length} piece{filled.length === 1 ? '' : 's'}</span><b className="num">{g3(gross)} g</b></div>
        <Btn className="pri" busy={busy} onClick={save}><Icon name="check" />Save</Btn>
      </div>
    </div>
  );
}

function InwardView({ id, onClose }: { id: number; onClose: () => void }) {
  const { data } = useLoad(() => api<any>(`/inwards/${id}`), [id]);
  const [sel, setSel] = useState<number[] | null>(null);
  const items: Product[] = data?.items || [];
  const live = items.filter((p) => p.status === 'stock' || p.status === 'reserved').map((p) => p.id);
  const ids = sel ?? live;
  const toggle = (pid: number) => setSel((s) => { const cur = s ?? live; return cur.includes(pid) ? cur.filter((x) => x !== pid) : [...cur, pid]; });
  return (
    <Modal wide title={data ? `${data.inwardNo} · ${data.supplier}` : 'Loading…'} onClose={onClose} footer={data ? <TagPrint ids={ids} /> : undefined}>
      {!data ? <Loading /> : <>
        <div className="meta" style={{ marginTop: 0 }}><span>{dOnly(data.date)}</span>{data.supplierRef && <span>Bill {data.supplierRef}</span>}<span>Entered by {data.createdBy} · {dt(data.createdAt)}</span>{data.note && <span>{data.note}</span>}</div>
        <div className="scroll mt"><table className="t">
          <thead><tr><th /><th>Tag</th><th>Item</th><th className="r">Gross g</th><th className="r">Net g</th><th>Stone</th><th className="r">VA %</th><th className="r">Making</th><th>Status</th></tr></thead>
          <tbody>{items.map((p) => (
            <tr key={p.id}>
              <td data-l=""><input type="checkbox" checked={ids.includes(p.id)} onChange={() => toggle(p.id)} aria-label={`Select ${p.tag}`} /></td>
              <td className="num"><b>{p.tag}</b>{p.rfid && <div className="small muted"><Icon name="rfid" /> RFID</div>}</td>
              <td>{p.name}<div className="small muted">{p.purity}{p.size ? ` · size ${p.size}` : ''}{p.huid ? ` · HUID ${p.huid}` : ''}</div></td>
              <td className="r num">{g3(p.grossWt)}</td><td className="r num">{g3(p.netWt)}</td><td className="small">{stoneText(p)}</td>
              <td className="r num">{Number(p.vaPct)}</td><td className="r num">{makingText(p)}</td><td><Chip s={p.status} /></td>
            </tr>))}</tbody>
        </table></div>
      </>}
    </Modal>
  );
}

function InwardHistory() {
  const [from, setFrom] = useState(() => localDate(new Date(Date.now() - 30 * 86400000)));
  const [to, setTo] = useState(localDate());
  const { data, loading } = useLoad(() => api<any[]>(`/inwards?from=${from}&to=${to}`), [from, to]);
  const [view, setView] = useState<number | null>(null);
  return (
    <div className="card">
      <div className="card-h"><h3>Stock inward history</h3><div className="filters sp">
        <input className="in" type="date" value={from} max={to} onChange={(e) => setFrom(e.target.value)} aria-label="From" />
        <input className="in" type="date" value={to} min={from} max={localDate()} onChange={(e) => setTo(e.target.value)} aria-label="To" />
      </div></div>
      {loading && !data ? <Loading /> : !data?.length ? <Empty icon="inward" text="No stock came in on these dates" /> : (
        <div className="scroll"><table className="t">
          <thead><tr><th>Inward</th><th>Brought by</th><th className="r">Pieces</th><th className="r">Gross g</th><th className="r">Gold net g</th><th className="r">Silver net g</th><th>Entered by</th><th /></tr></thead>
          <tbody>{data.map((i) => (
            <tr key={i.id}>
              <td className="num"><b>{i.inwardNo}</b><div className="small muted">{dOnly(i.date)}</div></td>
              <td>{i.supplier}{i.supplierRef && <div className="small muted">Bill {i.supplierRef}</div>}</td>
              <td className="r num">{i.pieces}{i.sold > 0 && <div className="small muted">{i.sold} sold</div>}</td>
              <td className="r num">{g3(i.grossWt)}</td><td className="r num">{g3(i.goldNet)}</td><td className="r num">{g3(i.silverNet)}</td>
              <td className="small">{i.createdBy}<div className="muted">{dt(i.createdAt)}</div></td>
              <td className="r"><button className="btn sm" onClick={() => setView(i.id)}><Icon name="tag" />Tags</button></td>
            </tr>))}</tbody>
        </table></div>)}
      {view && <InwardView id={view} onClose={() => setView(null)} />}
    </div>
  );
}

export function Inward() {
  const [tab, setTab] = useState<'new' | 'history'>('new');
  const [saved, setSaved] = useState<any>(null);
  return (
    <>
      <div className="tabs" style={{ marginBottom: 14 }}>
        <button className={`tab ${tab === 'new' ? 'on' : ''}`} onClick={() => setTab('new')}>New stock entry</button>
        <button className={`tab ${tab === 'history' ? 'on' : ''}`} onClick={() => setTab('history')}>Stock inward history</button>
      </div>
      {tab === 'new' ? <NewInward onSaved={setSaved} /> : <InwardHistory />}
      {saved && (
        <Modal wide title={`Saved · ${saved.inwardNo}`} onClose={() => setSaved(null)} footer={<><button className="btn" onClick={() => setSaved(null)}>Done</button><TagPrint ids={saved.items.map((p: Product) => p.id)} /></>}>
          <Note kind="o">{saved.items.length} piece{saved.items.length === 1 ? '' : 's'} from {saved.supplier}{saved.items[0]?.supplierCode ? <> (tag code <b>{saved.items[0].supplierCode}</b>)</> : null} are in stock. Print the tags and tie them on before the pieces go to the counter.</Note>
          <div className="scroll"><table className="t">
            <thead><tr><th>Tag</th><th>Item</th><th className="r">Gross g</th><th className="r">Net g</th><th>Stone</th><th>RFID</th></tr></thead>
            <tbody>{saved.items.map((p: Product) => (
              <tr key={p.id}><td className="num"><b>{p.tag}</b></td><td>{p.name}<div className="small muted">{p.purity}{p.huid ? ` · HUID ${p.huid}` : ''}</div></td>
                <td className="r num">{g3(p.grossWt)}</td><td className="r num">{g3(p.netWt)}</td><td className="small">{stoneText(p)}</td><td className="small num">{p.rfid || '–'}</td></tr>))}</tbody>
          </table></div>
        </Modal>
      )}
    </>
  );
}

// ---------- One piece: edit, RFID, details ----------
export function ProductModal({ product, onClose, onSaved }: { product?: Product; onClose: () => void; onSaved: (p: Product) => void }) {
  const { toast } = useApp();
  const [p, setP] = useState<Piece>(() => (product ? pieceFrom(product) : blankPiece()));
  const [tag, setTag] = useState('');
  const [sup, setSup] = useState<{ name: string; id: number | null }>({ name: product?.supplier || '', id: product?.supplierId ?? null });
  const [busy, setBusy] = useState(false);
  const cats = useCategories();
  async function save() {
    if (!(n(p.grossWt) > 0)) return toast('Enter the gross weight', 'err');
    if (p.category && !p.typeId && needsType(cats, p.category) && (!product || product.category !== p.category)) return toast('Choose the type', 'err');
    if (!product && !sup.name.trim()) return toast('Choose the supplier who brought this piece', 'err');
    setBusy(true);
    try {
      const supBody = sup.id ? { supplierId: sup.id } : sup.name.trim() && sup.name.trim() !== (product?.supplier || '') ? { supplier: sup.name.trim() } : {};
      const r = await api<Product>(product ? `/products/${product.id}` : '/products', { method: product ? 'PUT' : 'POST', body: { ...body(p), ...supBody, tag: product ? undefined : tag } });
      toast(product ? `${r.tag} updated` : `${r.tag} added to stock`, 'ok'); onSaved(r);
    } catch (e: any) { toast(e.message, 'err'); } finally { setBusy(false); }
  }
  return (
    <Modal wide title={product ? `Edit ${product.tag}` : 'Add one piece'} onClose={onClose} footer={<><button className="btn" onClick={onClose}>Cancel</button><Btn className="pri" busy={busy} onClick={save}><Icon name="check" />Save</Btn></>}>
      <div className="grid g2" style={{ gap: '0 14px' }}>
        <SupplierPicker value={sup.name} label={product ? 'Supplier / karigar' : 'Supplier / karigar *'} onChange={(name, sp) => setSup({ name, id: sp?.id ?? null })} />
        {!product && <label className="f"><span>Tag number (leave blank for the next automatic number)</span><input className="in" value={tag} maxLength={30} style={{ textTransform: 'uppercase' }} onChange={(e) => setTag(e.target.value.toUpperCase().replace(/[^A-Z0-9]/g, ''))} /></label>}
      </div>
      {product && <p className="small muted" style={{ marginTop: 0 }}>The tag number stays the same. A piece can be corrected only while it is in stock.</p>}
      <PieceFields p={p} set={(k, v) => setP((x) => ({ ...x, [k]: v }))} idx={0} />
    </Modal>
  );
}

export function RfidModal({ product, onClose, onSaved }: { product: Product; onClose: () => void; onSaved: (p: Product) => void }) {
  const { toast } = useApp();
  const [v, setV] = useState('');
  const [busy, setBusy] = useState(false);
  async function save(value: string) {
    setBusy(true);
    try { const r = await api<Product>(`/products/${product.id}/rfid`, { method: 'POST', body: { rfid: value } }); toast(value ? `RFID linked to ${r.tag}` : `RFID removed from ${r.tag}`, 'ok'); onSaved(r); }
    catch (e: any) { toast(e.message, 'err'); setV(''); } finally { setBusy(false); }
  }
  return (
    <Modal title={`RFID tag · ${product.tag}`} onClose={onClose}
      footer={<>{product.rfid && <button className="btn bad" disabled={busy} onClick={() => save('')}>Remove link</button>}<button className="btn" onClick={onClose}>Cancel</button><Btn className="pri" busy={busy} disabled={!v.trim()} onClick={() => save(v)}>Link</Btn></>}>
      <p style={{ marginTop: 0 }}>{product.name} · {g3(product.grossWt)} g {product.rfid ? <>· now linked to <b className="num">{product.rfid}</b></> : null}</p>
      <div className="rfid-wait"><Icon name="rfid" /><span>Hold the RFID tag at the reader. The ID fills in by itself – or type it.</span></div>
      <input className="in" autoFocus value={v} placeholder="RFID tag ID" autoComplete="off" spellCheck={false} onChange={(e) => setV(e.target.value)}
        onKeyDown={(e) => { if (e.key === 'Enter' && v.trim()) { e.preventDefault(); save(v); } }} />
    </Modal>
  );
}

/**
 * Withdraw a piece from stock (wrong entry, sent back to the supplier …). Nothing is deleted: the piece keeps its tag
 * number and history and can be brought back.
 */
export function WithdrawModal({ product, onClose, onDone }: { product: Product; onClose: () => void; onDone: (p: Product) => void }) {
  const { toast } = useApp();
  const [reason, setReason] = useState('');
  const [busy, setBusy] = useState(false);
  async function save() {
    setBusy(true);
    try {
      const r = await api<Product>(`/products/${product.id}/withdraw`, { method: 'POST', body: { reason } });
      toast(`${r.tag} withdrawn from stock`, 'ok'); onDone(r);
    } catch (e: any) { toast(e.message, 'err'); } finally { setBusy(false); }
  }
  return (
    <Modal title={`Withdraw ${product.tag}`} onClose={onClose}
      footer={<><button className="btn" onClick={onClose}>Cancel</button><Btn className="bad" busy={busy} disabled={reason.trim().length < 3} onClick={save}>Withdraw from stock</Btn></>}>
      <p style={{ marginTop: 0 }}>{product.name} · {g3(product.grossWt)} g. The piece leaves the stock list, but its record, tag number and history are kept. It can be brought back later.</p>
      <div className="quick-reasons">{['Wrong entry', 'Entered twice', 'Sent back to supplier'].map((x) => <button key={x} type="button" className="btn sm" onClick={() => setReason(x)}>{x}</button>)}</div>
      <label className="f mt"><span>Reason *</span><input className="in" autoFocus value={reason} maxLength={200} onChange={(e) => setReason(e.target.value)} /></label>
      {product.rfid && <p className="small muted" style={{ margin: 0 }}>Its RFID tag is freed, so it can go on another piece.</p>}
    </Modal>
  );
}

/** Bring a withdrawn piece back to stock. */
export async function restorePiece(p: Product) {
  return api<Product>(`/products/${p.id}/restore`, { method: 'POST' });
}

/** Scan result: the piece, its price at today's rate, and what this login can do with it. */
export function ScanCard({ r, onChanged }: { r: ScanResult; onChanged?: (p: Product) => void }) {
  const { user, go, toast } = useApp();
  const p = r.product, pr = r.price;
  const canEdit = user.role === 'admin' || user.role === 'inventory';
  const canPrice = user.role === 'admin' || user.role === 'pricing';
  const [edit, setEdit] = useState(false);
  const [rfid, setRfid] = useState(false);
  const [wd, setWd] = useState(false);
  const [busy, setBusy] = useState(false);
  async function restore() {
    setBusy(true);
    try { const x = await restorePiece(p); toast(`${x.tag} is back in stock`, 'ok'); onChanged?.(x); } catch (e: any) { toast(e.message, 'err'); } finally { setBusy(false); }
  }
  const kinds = [p.typeName, p.categoryName].filter((x, i, a) => x && x !== p.name && a.indexOf(x) === i);
  return (
    <div className="card scan-card">
      <div className="card-h"><h3 className="num">{p.tag}</h3><Chip s={p.status} />
        <span className="small muted">{r.matchedBy === 'rfid' ? 'Found by RFID' : r.matchedBy === 'huid' ? 'Found by HUID' : 'Found by tag number'}</span>
        <div className="sp">
          <button className="btn sm" onClick={() => openPdf(`/products/${p.id}/slip`).catch((e) => toast(e.message, 'err'))} title="Price slip for a receipt printer"><Icon name="print" />Print slip</button>
          {canPrice && r.available && <button className="btn sm pri" onClick={() => { if (addScannedToEstimate(p)) toast(`${p.tag} added to the estimate`, 'ok'); else toast(`${p.tag} is already on the estimate`); go('new'); }}><Icon name="plus" />Add to estimate</button>}
          {canEdit && p.status === 'stock' && <><button className="btn sm" onClick={() => setEdit(true)}>Edit</button><button className="btn sm" onClick={() => setRfid(true)}><Icon name="rfid" />RFID</button>
            <button className="btn sm bad" onClick={() => setWd(true)}>Withdraw</button></>}
          {canEdit && p.status === 'withdrawn' && <Btn className="sm" busy={busy} onClick={restore}>Bring back to stock</Btn>}
        </div></div>
      <div className="card-b scan-body">
        <dl className="scan-kv">
          <div><dt>Item</dt><dd>{p.name}{kinds.length ? <small> · {kinds.join(' · ')}</small> : null}</dd></div>
          <div><dt>Supplier</dt><dd>{p.supplier || '–'}{p.supplierCode ? <small> · tag code {p.supplierCode}</small> : null}</dd></div>
          <div><dt>Purity</dt><dd>{p.purityLabel}</dd></div>
          <div><dt>Gross / net</dt><dd className="num">{g3(p.grossWt)} g / <b>{g3(p.netWt)} g</b></dd></div>
          <div><dt>Stone</dt><dd>{stoneText(p)}</dd></div>
          <div><dt>VA</dt><dd className="num">{Number(p.vaPct)} %</dd></div>
          <div><dt>Making</dt><dd className="num">{makingText(p)}</dd></div>
          {p.size && <div><dt>Size</dt><dd>{p.size}</dd></div>}
          {p.huid && <div><dt>HUID</dt><dd className="num">{p.huid}</dd></div>}
          {p.rfid && <div><dt>RFID</dt><dd className="num small">{p.rfid}</dd></div>}
          {p.inwardNo && <div><dt>Came in</dt><dd className="small">{p.inwardNo}</dd></div>}
        </dl>
        {pr ? (
          <div className="scan-price">
            <div className="tot-row"><span>Rate today ({p.purity})</span><b className="num">{inr(pr.rate)}/g</b></div>
            <div className="tot-row"><span>Metal value</span><b className="num">{inr(pr.metal)}</b></div>
            <div className="tot-row"><span>VA {Number(p.vaPct)} %</span><b className="num">{inr(pr.va)}</b></div>
            <div className="tot-row"><span>Making</span><b className="num">{inr(pr.making)}</b></div>
            <div className="tot-row"><span>Stone</span><b className="num">{inr(pr.stone)}</b></div>
            <div className="tot-row"><span>Amount before GST</span><b className="num">{inr(pr.amount)}</b></div>
            <div className="tot-row tot-grand"><span>GST bill (GST {pr.gstPct}%)</span><span className="num">{inr(pr.total)}</span></div>
            <div className="tot-row"><span>Non-GST bill</span><b className="num">{inr(pr.nonGstTotal)}</b></div>
            <p className="small muted" style={{ margin: '6px 0 0' }}>Before any discount. Pricing can give a discount on the estimate.</p>
          </div>
        ) : <Note kind="w">Today’s rates are not set, so the price cannot be worked out.</Note>}
        {!r.available && (p.status === 'withdrawn'
          ? <Note kind="b">Withdrawn from stock{p.withdrawnAt ? ` on ${dt(p.withdrawnAt)}` : ''}{p.withdrawnBy ? ` by ${p.withdrawnBy}` : ''}{p.withdrawnReason ? <>: “{p.withdrawnReason}”</> : null}.</Note>
          : <Note kind="b">This piece is {p.status === 'sold' ? 'already sold' : 'on another estimate'}.</Note>)}
        {canEdit && (p.status === 'stock' || p.status === 'reserved') && <div className="mt"><TagPrint ids={[p.id]} label="Print tag" /></div>}
      </div>
      {edit && <ProductModal product={p} onClose={() => setEdit(false)} onSaved={(x) => { setEdit(false); onChanged?.(x); }} />}
      {rfid && <RfidModal product={p} onClose={() => setRfid(false)} onSaved={(x) => { setRfid(false); onChanged?.(x); }} />}
      {wd && <WithdrawModal product={p} onClose={() => setWd(false)} onDone={(x) => { setWd(false); onChanged?.(x); }} />}
    </div>
  );
}

/** Scan & price: scan a tag (gun, RFID reader or camera) and see the piece and its price at today's rate. */
export function ScanCheck() {
  const { toast } = useApp();
  const [res, setRes] = useState<ScanResult | null>(null);
  const [recent, setRecent] = useState<ScanResult[]>([]);
  const [busy, setBusy] = useState(false);
  async function find(code: string) {
    setBusy(true);
    try {
      const r = await api<ScanResult>(`/products/scan/${encodeURIComponent(code)}`);
      setRes(r); setRecent((x) => [r, ...x.filter((y) => y.product.id !== r.product.id)].slice(0, 8));
    } catch (e: any) { toast(e.message, 'err'); } finally { setBusy(false); }
  }
  const refresh = async (p: Product) => { try { setRes(await api<ScanResult>(`/products/scan/${encodeURIComponent(p.tag)}`)); } catch { /* ignore */ } };
  return (
    <div className="grid">
      <div className="card"><div className="card-b"><ScanBox onCode={find} busy={busy} />
        <p className="small muted" style={{ margin: '8px 0 0' }}>A barcode scanner or RFID reader works like a keyboard: click in the box and scan. On a phone, use Camera.</p></div></div>
      {res ? <ScanCard r={res} onChanged={refresh} /> : <div className="card"><Empty icon="scan" text="Scan a tag to see the piece and its price at today’s rate" /></div>}
      {recent.length > 1 && (
        <div className="card"><div className="card-h"><h3>Scanned just now</h3></div>
          <div className="scroll"><table className="t">
            <thead><tr><th>Tag</th><th>Item</th><th className="r">Net g</th><th className="r">GST bill</th><th>Status</th></tr></thead>
            <tbody>{recent.map((x) => (
              <tr key={x.product.id} style={{ cursor: 'pointer' }} onClick={() => setRes(x)}>
                <td className="num"><b>{x.product.tag}</b></td><td>{x.product.name}</td><td className="r num">{g3(x.product.netWt)}</td>
                <td className="r num">{x.price ? inr(x.price.total) : '–'}</td><td><Chip s={x.product.status} /></td></tr>))}</tbody>
          </table></div></div>
      )}
    </div>
  );
}

/** Value of a piece at today's board rate, before GST (for the stock list). */
export function pieceValue(p: Product, rate: number) {
  const metal = r2(Number(p.netWt) * rate);
  return r2(metal + r2(metal * Number(p.vaPct) / 100) + pieceMaking(p) + r2(Number(p.stoneAmount || 0)));
}
