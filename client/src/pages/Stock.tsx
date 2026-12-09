import { useMemo, useState } from 'react';
import { api, download } from '../api';
import { g3, inr0, rateFor } from '../lib/format';
import type { Product } from '../lib/types';
import { Icon } from '../ui/Icon';
import { Chip, Empty, Loading, Modal, useApp, useLoad } from '../ui/kit';
import { useDebounced } from './Bills';
import { makingText, pieceValue, ProductModal, restorePiece, RfidModal, ScanCard, TagPrint, useCategories, WithdrawModal } from './Inventory';
import { useSuppliers } from './Suppliers';
import type { ScanResult } from '../lib/types';

/** Stone in two short lines for the list: type and weight, then pieces and value. */
const stoneCell = (p: Product) => (Number(p.stoneWt) > 0 || p.stoneType ? <>
  <span className="nw">{p.stoneType || 'Stone'} · {g3(p.stoneWt)} g</span>
  {(p.stonePcs > 0 || Number(p.stoneAmount) > 0) && <div className="small muted">{[p.stonePcs ? `${p.stonePcs} pc` : '', Number(p.stoneAmount) ? inr0(p.stoneAmount) : ''].filter(Boolean).join(' · ')}</div>}
</> : '–');

/** Products & tags: every tagged piece. Inventory and owner add, correct, link RFID and print tags; pricing and cashier look up. */
export function Stock() {
  const { user, meta, toast } = useApp();
  const canEdit = user.role === 'admin' || user.role === 'inventory';
  const cats = useCategories();
  const [q, setQ] = useState('');
  const [status, setStatus] = useState('stock');
  const [cat, setCat] = useState('');
  const [type, setType] = useState('');
  const [sup, setSup] = useState('');
  const suppliers = useSuppliers();
  const dq = useDebounced(q);
  const { data, loading, reload } = useLoad(
    () => api<Product[]>(`/products?${new URLSearchParams({ ...(dq ? { q: dq } : {}), ...(status ? { status } : {}), ...(cat ? { category: cat } : {}), ...(type ? { type } : {}), ...(sup ? { supplier: sup } : {}) })}`),
    [dq, status, cat, type, sup]);
  const catTypes = cats.find((c) => c.code === cat)?.types || [];
  const [detail, setDetail] = useState<ScanResult | null>(null);
  const openDetail = async (p: Product) => { try { setDetail(await api<ScanResult>(`/products/scan/${encodeURIComponent(p.tag)}`)); } catch (e: any) { toast(e.message, 'err'); } };
  const [sel, setSel] = useState<number[]>([]);
  const [edit, setEdit] = useState<Product | 'new' | null>(null);
  const [rfid, setRfid] = useState<Product | null>(null);
  const [wd, setWd] = useState<Product | null>(null);

  const rows = data || [];
  const value = (p: Product) => pieceValue(p, rateFor(meta.rates, p.purity));
  const sums = useMemo(() => {
    const live = rows.filter((p) => p.status === 'stock' || p.status === 'reserved');
    return {
      pieces: rows.length, gross: rows.reduce((s, p) => s + Number(p.grossWt), 0),
      value: live.reduce((s, p) => s + value(p), 0), unprinted: live.filter((p) => !p.tagPrints).map((p) => p.id),
    };
  }, [rows, meta.rates]); // eslint-disable-line react-hooks/exhaustive-deps
  const shown = new Set(rows.map((p) => p.id));
  const picked = sel.filter((id) => shown.has(id));
  const toggle = (id: number) => setSel((s) => (s.includes(id) ? s.filter((x) => x !== id) : [...s, id]));
  const allOn = rows.length > 0 && rows.every((p) => sel.includes(p.id));
  const showStatus = status === ''; // only the All tab mixes statuses; the chip then sits under the tag

  async function restore(p: Product) {
    try { await restorePiece(p); toast(`${p.tag} is back in stock`, 'ok'); reload(); } catch (e: any) { toast(e.message, 'err'); }
  }
  async function exportCsv() {
    try { await download('/products/export', 'stock-in-hand.csv'); } catch (e: any) { toast(e.message, 'err'); }
  }

  return (
    <>
      <div className="card">
        <div className="card-h">
          <div className="filters">
            <input className="in" placeholder="Search or scan tag, name, HUID, RFID" value={q} onChange={(e) => setQ(e.target.value)} style={{ width: 260 }} aria-label="Search" />
            <select className="in" value={cat} onChange={(e) => { setCat(e.target.value); setType(''); }} aria-label="Category">
              <option value="">All categories</option>{cats.map((c) => <option key={c.code} value={c.code}>{c.name}</option>)}
            </select>
            {catTypes.length > 0 && <select className="in" value={type} onChange={(e) => setType(e.target.value)} aria-label="Type">
              <option value="">All types</option>{catTypes.map((t) => <option key={t.id} value={t.id}>{t.name}</option>)}
            </select>}
            {canEdit && suppliers.length > 0 && <select className="in" value={sup} onChange={(e) => setSup(e.target.value)} aria-label="Supplier" style={{ maxWidth: 200 }}>
              <option value="">All suppliers</option>{suppliers.map((x) => <option key={x.id} value={x.id}>{x.name}</option>)}
            </select>}
            <div className="tabs">{[['stock', 'In stock'], ['reserved', 'Reserved'], ['sold', 'Sold'], ['withdrawn', 'Withdrawn'], ['', 'All']].map(([k, l]) => <button key={k} className={`tab ${status === k ? 'on' : ''}`} onClick={() => setStatus(k)}>{l}</button>)}</div>
          </div>
          {canEdit && <div className="sp">
            <button className="btn sm" onClick={exportCsv} title="Stock in hand as a spreadsheet (CSV)"><Icon name="dl" />Export</button>
            <button className="btn sm pri" onClick={() => setEdit('new')}><Icon name="plus" />Add one piece</button></div>}
        </div>
        <div className="card-b stock-sum">
          <span><b className="num">{sums.pieces}</b> piece{sums.pieces === 1 ? '' : 's'}</span>
          <span><b className="num">{g3(sums.gross)}</b> g gross</span>
          {status !== 'sold' && <span>Value today ≈ <b className="num">{inr0(sums.value)}</b> <small className="muted">before GST</small></span>}
          {canEdit && sums.unprinted.length > 0 && <button className="linkbtn" onClick={() => setSel(sums.unprinted)}>Select {sums.unprinted.length} with tag not printed</button>}
        </div>
        {canEdit && picked.length > 0 && (
          <div className="card-b sel-bar">
            <span><b>{picked.length}</b> selected</span><button className="linkbtn" onClick={() => setSel([])}>Clear</button>
            <div className="sp"><TagPrint ids={picked} /></div>
          </div>
        )}
        {loading && !data ? <Loading /> : !rows.length ? <Empty text={q ? 'Nothing matches this search' : 'No pieces here'} icon="tag" /> : (
          <div className="scroll"><table className={`t stock-t ${canEdit ? 'selectable' : ''}`}>
            <thead><tr>
              {canEdit && <th className="ck"><input type="checkbox" checked={allOn} aria-label="Select all" onChange={() => setSel(allOn ? [] : rows.map((p) => p.id))} /></th>}
              <th>Tag</th><th>Item</th><th>Purity</th><th className="r">Gross g</th><th className="r">Net g</th><th>Stone</th><th className="r">VA %</th><th className="r">Making</th><th className="r">Value today</th>{canEdit && <th />}
            </tr></thead>
            <tbody>{rows.map((p) => (
              <tr key={p.id} className={sel.includes(p.id) ? 'sel' : ''}>
                {canEdit && <td className="ck" data-l=""><input type="checkbox" checked={sel.includes(p.id)} onChange={() => toggle(p.id)} aria-label={`Select ${p.tag}`} /></td>}
                <td className="num tagc"><button className="linkbtn tag-link" onClick={() => openDetail(p)} title="Details and price">{p.tag}</button>
                  <div className="tag-marks">{showStatus && <Chip s={p.status} />}{p.rfid ? <span title={`RFID ${p.rfid}`}><Icon name="rfid" />RFID</span> : null}{canEdit && !p.tagPrints && (p.status === 'stock' || p.status === 'reserved') ? <span className="warn-t">tag not printed</span> : null}</div></td>
                <td className="item-c">{p.name}<div className="small muted">{[...[p.typeName, p.categoryName].filter((x, i, a) => x && x !== p.name && a.indexOf(x) === i), p.size ? `size ${p.size}` : '', p.huid ? `HUID ${p.huid}` : ''].filter(Boolean).join(' · ')}</div>
                  {p.supplier && <div className="small muted">From {p.supplier}{p.supplierCode ? ` · ${p.supplierCode}` : ''}</div>}
                  {p.status === 'withdrawn' && p.withdrawnReason && <div className="small warn-t">Withdrawn: {p.withdrawnReason}</div>}</td>
                <td className="nw">{p.purityLabel}</td>
                <td className="r num">{g3(p.grossWt)}</td><td className="r num"><b>{g3(p.netWt)}</b></td>
                <td className="small stone-c">{stoneCell(p)}</td>
                <td className="r num">{Number(p.vaPct)}</td><td className="r num">{makingText(p)}</td>
                <td className="r num">{p.status === 'stock' || p.status === 'reserved' ? inr0(value(p)) : '–'}</td>
                {canEdit && <td className="r acts">{p.status === 'stock' && <>
                  <button className="btn sm" onClick={() => setEdit(p)}>Edit</button>
                  <button className="btn sm" onClick={() => setRfid(p)} title={p.rfid ? 'Change RFID tag' : 'Link an RFID tag'}><Icon name="rfid" />RFID</button>
                  <button className="btn sm bad ico" onClick={() => setWd(p)} title="Withdraw from stock (wrong entry, sent back …)" aria-label={`Withdraw ${p.tag}`}><Icon name="x" /></button></>}
                  {p.status === 'withdrawn' && <button className="btn sm" onClick={() => restore(p)}>Bring back</button>}</td>}
              </tr>))}</tbody>
          </table></div>
        )}
      </div>
      {edit && <ProductModal product={edit === 'new' ? undefined : edit} onClose={() => setEdit(null)} onSaved={(p) => { setEdit(null); reload(); if (edit === 'new') setSel([p.id]); }} />}
      {detail && <Modal wide title={`${detail.product.tag} · ${detail.product.name}`} onClose={() => setDetail(null)}>
        <ScanCard r={detail} onChanged={async (p) => { reload(); try { setDetail(await api<ScanResult>(`/products/scan/${encodeURIComponent(p.tag)}`)); } catch { setDetail(null); } }} />
      </Modal>}
      {rfid && <RfidModal product={rfid} onClose={() => setRfid(null)} onSaved={() => { setRfid(null); reload(); }} />}
      {wd && <WithdrawModal product={wd} onClose={() => setWd(null)} onDone={() => { setWd(null); reload(); }} />}
    </>
  );
}
