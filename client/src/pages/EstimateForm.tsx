import { registerDraft } from '../lib/drafts';
import { useEffect, useMemo, useState } from 'react';
import { api } from '../api';
import { g3, inr, n, PAN_RE, pieceMaking, priceLine, r2, totals } from '../lib/format';
import type { Estimate, Product, ScanResult } from '../lib/types';
import { Icon } from '../ui/Icon';
import { Btn, Confirm, Note, TotalsBox, useApp } from '../ui/kit';
import { ScanBox } from '../ui/Scan';

interface Row {
  productId?: number | null; tag?: string | null; description: string; purity: string; grossWt: string; stoneWt: string; vaPct: string; making: string; stoneAmount: string; huid: string; rate: string;
  /** Tagged piece: VA %, making (amount) and stone value set on the tag – lowering them needs the owner's approval. */
  tagVa?: number | null; tagMaking?: number | null; tagStone?: number | null;
}
interface Draft { editId: number | null; estNo?: string; customer: { name: string; phone: string; address: string; pan: string }; discount: string; nonGstDiscount: string; rateNote: string; items: Row[] }

const blankRow = (): Row => ({ description: '', purity: '22K', grossWt: '', stoneWt: '', vaPct: '', making: '', stoneAmount: '', huid: '', rate: '' });
const blankDraft = (): Draft => ({ editId: null, customer: { name: '', phone: '', address: '', pan: '' }, discount: '', nonGstDiscount: '', rateNote: '', items: [blankRow()] });
const num = (v: unknown) => (Number(v) ? String(Number(v)) : '');
/** A tagged piece as an estimate line: weights are fixed; VA, making (per gram × net) and stone value come from the tag. */
const rowFrom = (p: Product): Row => ({ productId: p.id, tag: p.tag, description: p.name, purity: p.purity, grossWt: String(p.grossWt), stoneWt: num(p.stoneWt), vaPct: num(p.vaPct), making: num(pieceMaking(p)), stoneAmount: num(p.stoneAmount), huid: p.huid || '', rate: '',
  tagVa: Number(p.vaPct), tagMaking: pieceMaking(p), tagStone: Number(p.stoneAmount) });
/** Which of VA / making / stone is below the tag on this line. */
const lowered = (it: Row) => ({
  va: !!it.productId && it.tagVa != null && r2(n(it.vaPct)) < r2(Number(it.tagVa)),
  making: !!it.productId && it.tagMaking != null && r2(n(it.making)) < r2(Number(it.tagMaking)),
  stone: !!it.productId && it.tagStone != null && r2(n(it.stoneAmount)) < r2(Number(it.tagStone)),
});
const isBlank = (r: Row) => !r.productId && !r.description && !n(r.grossWt);
function withRow(x: Draft, row: Row): Draft {
  const blank = x.items.findIndex(isBlank);
  const items = [...x.items]; if (blank >= 0) items[blank] = row; else items.push(row);
  return { ...x, items };
}

// Kept in memory so switching screens does not lose a half-typed estimate.
let saved: Draft | null = null;
registerDraft(() => { saved = null; });
/** Called from "My estimates" to open a sent-back estimate for revision. */
export function startRevision(e: Estimate) {
  saved = {
    editId: e.id, estNo: e.estNo,
    customer: { name: e.customerName, phone: e.customerPhone, address: e.customerAddress || '', pan: e.customerPan || '' },
    discount: e.discount ? String(e.discount) : '',
    nonGstDiscount: num(e.nonGstDiscount),
    rateNote: e.rateNote || '',
    items: e.items.map((i) => ({ productId: i.productId ?? null, tag: i.tag, description: i.description, purity: i.purity, grossWt: String(i.grossWt), stoneWt: String(i.stoneWt || ''), vaPct: String(i.vaPct || ''), making: String(i.making || ''), stoneAmount: String(i.stoneAmount || ''), huid: i.huid || '', rate: i.boardRate != null && Number(i.boardRate) !== Number(i.rate) ? String(i.rate) : '',
      tagVa: i.tagVaPct ?? null, tagMaking: i.tagMaking ?? null, tagStone: i.tagStone ?? null })),
  };
}

/** From "Scan & price": put a scanned piece on the estimate being prepared. Returns false if it is already on it. */
export function addScannedToEstimate(p: Product) {
  const d = saved || blankDraft();
  saved = d;
  if (d.items.some((i) => i.productId === p.id)) return false;
  saved = withRow(d, rowFrom(p));
  return true;
}

export function EstimateForm() {
  const { meta, toast, go, refreshBadges, user } = useApp();
  const owner = user.role === 'admin';
  const [d, setD] = useState<Draft>(() => saved || blankDraft());
  const [stock, setStock] = useState<Product[]>([]);
  const [cust, setCust] = useState<any>(null);
  const [busy, setBusy] = useState(false);
  const [confirmClear, setConfirmClear] = useState(false);
  const [scanBusy, setScanBusy] = useState(false);
  useEffect(() => { saved = d; }, [d]);
  useEffect(() => { api<Product[]>('/products?status=stock').then(setStock).catch((e) => toast(e.message, 'err')); }, [toast]);

  const rates = meta.rates;
  const priced = d.items.map((i) => priceLine(i, rates));
  const t = totals(priced.map((p) => p.amount), d.discount, meta.settings.gstPct, priced.map((p) => p.net));
  const needPan = t.grandTotal >= 200000 && !PAN_RE.test(d.customer.pan);
  const anySpecial = priced.some((p) => p.special);
  const available = stock.filter((p) => !d.items.some((i) => i.productId === p.id));
  // Non-GST bill: optional extra discount or round-off, used only if the cashier bills it without GST.
  const ngd = n(d.nonGstDiscount);
  const ngBad = ngd < 0 || (ngd > 0 && ngd >= t.taxable);
  const nonGstTotal = Math.round(Math.max(t.taxable - (ngBad ? 0 : ngd), 0));
  // The owner may want to approve discounts given by pricing staff (switches under Settings / Approvals).
  const discOk = !owner && ((meta.settings.approveNonGstDiscount && ngd > 0) || (meta.settings.approveDiscount && n(d.discount) > 0));
  // Lowering the VA %, making or stone value set on a tag is a discount too.
  const lowOk = !owner && meta.settings.approveTagCharges && d.items.some((it) => { const l = lowered(it); return l.va || l.making || l.stone; });
  const needOwner = !owner && (anySpecial || discOk || lowOk);
  const ownerWhy = [anySpecial ? 'special rate' : '', meta.settings.approveNonGstDiscount && ngd > 0 ? 'Non-GST discount' : '', meta.settings.approveDiscount && n(d.discount) > 0 ? 'discount' : '',
    lowOk ? 'lower charges than the tag' : ''].filter(Boolean).join(' and ');
  const roundDown = (step: number) => { const v = r2(t.taxable - Math.floor(t.taxable / step) * step); setD((x) => ({ ...x, nonGstDiscount: v ? String(v) : '' })); };

  const byPurity = useMemo(() => {
    const m: Record<string, { n: number; g: number; net: number }> = {};
    d.items.forEach((i, k) => { if (!n(i.grossWt)) return; const b = (m[i.purity] ||= { n: 0, g: 0, net: 0 }); b.n++; b.g += n(i.grossWt); b.net += priced[k].net; });
    return m;
  }, [d.items, priced]);

  const setCustF = (k: keyof Draft['customer'], v: string) => setD((x) => ({ ...x, customer: { ...x.customer, [k]: v } }));
  const setRow = (i: number, k: keyof Row, v: string) => setD((x) => ({ ...x, items: x.items.map((r, j) => (j === i ? { ...r, [k]: v } : r)) }));
  const delRow = (i: number) => setD((x) => { const items = x.items.filter((_, j) => j !== i); return { ...x, items: items.length ? items : [blankRow()] }; });

  function addFromStock(id: number) {
    const p = stock.find((s) => s.id === id); if (!p) return;
    setD((x) => withRow(x, rowFrom(p)));
  }
  /** Barcode gun, RFID reader, camera or a typed tag number. */
  async function scan(code: string) {
    setScanBusy(true);
    try {
      const r = await api<ScanResult>(`/products/scan/${encodeURIComponent(code)}`);
      const p = r.product;
      if (!r.available) return toast(`${p.tag} · ${p.name} is ${p.status === 'sold' ? 'already sold' : 'on another estimate'}`, 'err');
      if (d.items.some((i) => i.productId === p.id)) return toast(`${p.tag} is already on this estimate`);
      setD((x) => (x.items.some((i) => i.productId === p.id) ? x : withRow(x, rowFrom(p))));
      toast(`${p.tag} · ${p.name} · ${g3(p.netWt)} g added`, 'ok');
    } catch (e: any) { toast(e.message, 'err'); } finally { setScanBusy(false); }
  }

  async function lookup(phone: string) {
    if (!/^\d{10}$/.test(phone)) { setCust(null); return; }
    try {
      const c = await api<any>(`/customers/${phone}`);
      const found = c && c.id ? c : null;
      setCust(found);
      if (found) setD((x) => ({ ...x, customer: { name: x.customer.name || c.name, phone, address: x.customer.address || c.address || '', pan: x.customer.pan || c.pan || '' } }));
    } catch { setCust(null); }
  }

  async function submit() {
    const items = d.items.filter((i) => i.productId || i.description || n(i.grossWt));
    if (!d.customer.name.trim()) return toast('Enter the customer name', 'err');
    if (!/^\d{10}$/.test(d.customer.phone)) return toast('Enter a 10-digit mobile number', 'err');
    if (!items.length) return toast('Add at least one item', 'err');
    if (needPan) return toast('Bill is ₹2 lakh or more – enter a valid PAN', 'err');
    if (anySpecial && !owner && d.rateNote.trim().length < 3) return toast('Enter the reason for the special rate', 'err');
    if (ngBad) return toast('Non-GST discount must be less than the amount after discount', 'err');
    const body = {
      customer: { ...d.customer, pan: d.customer.pan || null },
      discount: d.discount,
      nonGstDiscount: d.nonGstDiscount,
      rateNote: anySpecial || discOk || lowOk ? d.rateNote : null,
      items: items.map((i) => ({ ...(i.productId
        ? { productId: i.productId, description: i.description, vaPct: i.vaPct, making: i.making, stoneAmount: i.stoneAmount, huid: i.huid || null }
        : { description: i.description, purity: i.purity, grossWt: i.grossWt, stoneWt: i.stoneWt, vaPct: i.vaPct, making: i.making, stoneAmount: i.stoneAmount, huid: i.huid || null }),
        rate: i.rate.trim() ? i.rate : null })),
    };
    setBusy(true);
    try {
      const e = d.editId
        ? await api<Estimate>(`/estimates/${d.editId}`, { method: 'PUT', body })
        : await api<Estimate>('/estimates', { method: 'POST', body });
      toast(e.status === 'rate_review' ? `${e.estNo} sent to the owner for approval · ${inr(e.grandTotal)}` : `${e.estNo} sent to cashier · ${inr(e.grandTotal)}`, 'ok');
      saved = null; setD(blankDraft()); setCust(null); refreshBadges(); go('mine');
    } catch (e: any) { toast(e.message, 'err'); } finally { setBusy(false); }
  }

  return (
    <div className="grid has-mbar">
      {d.editId && <Note kind="w">Revising <b>{d.estNo}</b>. Today’s board rate will be applied when you resend it to the cashier.</Note>}
      {!rates && <Note kind="b">Today’s rates are not set. Ask the admin to set rates before preparing estimates.</Note>}
      <div className="card"><div className="card-h"><h3>Customer</h3><span className="small muted">Enter the mobile number first – returning customers fill in automatically</span></div>
        <div className="card-b"><div className="grid g4" style={{ gap: '0 16px' }}>
          <label className="f" style={{ margin: 0 }}><span>Mobile number *</span>
            <input className="in" inputMode="numeric" maxLength={10} value={d.customer.phone} onChange={(e) => { const v = e.target.value.replace(/\D/g, ''); setCustF('phone', v); if (v.length === 10) lookup(v); }} /></label>
          <label className="f" style={{ margin: 0 }}><span>Customer name *</span><input className="in" value={d.customer.name} onChange={(e) => setCustF('name', e.target.value)} /></label>
          <label className="f" style={{ margin: 0 }}><span>Address</span><input className="in" value={d.customer.address} onChange={(e) => setCustF('address', e.target.value)} /></label>
          <label className="f" style={{ margin: 0 }}><span>PAN <span className="muted" style={{ fontWeight: 500 }}>(₹2 lakh and above)</span></span>
            <input className="in" maxLength={10} style={{ textTransform: 'uppercase' }} value={d.customer.pan} onChange={(e) => setCustF('pan', e.target.value.toUpperCase())} /></label>
        </div>
          {cust && <div className="cust-hit" style={{ marginTop: 10, marginBottom: 0 }}>Returning customer · {cust.billCount} bill{cust.billCount === 1 ? '' : 's'} · {inr(cust.totalSpent)} spent{cust.lastBillDate ? ` · last visit ${cust.lastBillDate.split('-').reverse().join('-')}` : ''}</div>}
        </div></div>

      <div className="card"><div className="card-h"><h3>Items</h3><div className="sp">
        <select className="in" style={{ height: 38, width: 'auto', fontSize: 14 }} value="" onChange={(e) => e.target.value && addFromStock(Number(e.target.value))}>
          <option value="">+ Add tagged item from stock ({available.length})</option>
          {available.map((p) => <option key={p.id} value={p.id}>{p.tag} · {p.name} · {g3(p.grossWt)} g</option>)}
        </select>
        <button className="btn sm" onClick={() => setD((x) => ({ ...x, items: [...x.items, blankRow()] }))}><Icon name="plus" />Add item</button>
      </div></div>
        <div className="card-b scan-row"><ScanBox onCode={scan} busy={scanBusy} autoFocus={false} placeholder="Scan tag or RFID to add a piece" /></div>
        <div className="scroll"><table className="t edit">
          <thead><tr><th style={{ minWidth: 160 }}>Item description</th><th style={{ minWidth: 110 }}>Purity</th><th className="r" style={{ minWidth: 86 }}>Gross g</th><th className="r" style={{ minWidth: 80 }}>Stone g</th><th className="r">Net g</th><th className="r" style={{ minWidth: 104 }}>Rate/g</th><th className="r" style={{ minWidth: 66 }}>VA %</th><th className="r" style={{ minWidth: 90 }}>Making ₹</th><th className="r" style={{ minWidth: 90 }}>Stone ₹</th><th className="r">Amount</th><th /></tr></thead>
          <tbody>{d.items.map((it, i) => {
            const tagged = !!it.productId, p = priced[i], low = lowered(it);
            return (
              <tr key={i} className={p.special ? 'is-special' : ''}>
                <td><input className="in" value={it.description} placeholder="e.g. Bangle" onChange={(e) => setRow(i, 'description', e.target.value)} />{it.tag && <div className="tag-ro">{it.tag}{it.huid ? ` · HUID ${it.huid}` : ''}</div>}</td>
                <td><select className="in" value={it.purity} disabled={tagged} onChange={(e) => setRow(i, 'purity', e.target.value)}>{meta.purities.map((pu) => <option key={pu.code} value={pu.code}>{pu.label}</option>)}</select></td>
                <td><input className="in r" inputMode="decimal" value={it.grossWt} readOnly={tagged} onChange={(e) => setRow(i, 'grossWt', e.target.value)} /></td>
                <td><input className="in r" inputMode="decimal" value={it.stoneWt} readOnly={tagged} onChange={(e) => setRow(i, 'stoneWt', e.target.value)} /></td>
                <td className="calc r num">{g3(p.net)}</td>
                <td className="rate-td"><input className={`in r ${p.special ? 'rate-in' : ''}`} inputMode="decimal" value={it.rate} placeholder={String(p.board)} aria-label="Rate per gram" onChange={(e) => setRow(i, 'rate', e.target.value)} />
                  {p.special ? <div className="special">Special · board {inr(p.board)} <button type="button" className="linkbtn" onClick={() => setRow(i, 'rate', '')}>Reset</button></div> : <div className="tag-ro">Board rate</div>}</td>
                <td><input className={`in r ${low.va ? 'rate-in' : ''}`} inputMode="decimal" value={it.vaPct} aria-label="VA %" onChange={(e) => setRow(i, 'vaPct', e.target.value)} />
                  {low.va && <div className="diff-down small">Tag {Number(it.tagVa)}%</div>}</td>
                <td><input className={`in r ${low.making ? 'rate-in' : ''}`} inputMode="decimal" value={it.making} aria-label="Making" onChange={(e) => setRow(i, 'making', e.target.value)} />
                  {low.making && <div className="diff-down small">Tag {inr(Number(it.tagMaking))}</div>}</td>
                <td><input className={`in r ${low.stone ? 'rate-in' : ''}`} inputMode="decimal" value={it.stoneAmount} aria-label="Stone value" onChange={(e) => setRow(i, 'stoneAmount', e.target.value)} />
                  {low.stone && <div className="diff-down small">Tag {inr(Number(it.tagStone))}</div>}</td>
                <td className="calc r num"><b>{inr(p.amount)}</b></td>
                <td><button className="x" onClick={() => delRow(i)} aria-label="Remove item"><Icon name="x" /></button></td>
              </tr>);
          })}</tbody>
        </table></div>
        <div className="card-b small muted" style={{ borderTop: '1px solid var(--line2)' }}>Rate per gram starts at the owner’s board rate for today. {owner ? 'As owner, a rate you type applies directly.' : 'To give a special rate, type it in Rate/g – the estimate then goes to the owner for approval before the cashier.'} VA = value addition (wastage) on metal value.</div>
        {(anySpecial || discOk || lowOk) && (
          <div className="card-b" style={{ borderTop: '1px solid var(--line2)', background: 'var(--goldsoft)' }}>
            {!owner && <Note kind="w">{ownerWhy[0].toUpperCase() + ownerWhy.slice(1)} entered. This estimate will go to the <b>owner for approval</b> first, then to the cashier.</Note>}
            <label className="f" style={{ margin: 0 }}><span>{anySpecial ? `Reason for special rate ${owner ? '(optional)' : '*'}` : 'Note for the owner (optional)'}</span>
              <input className="in" maxLength={300} value={d.rateNote} placeholder="e.g. Regular customer, festival offer, bulk purchase" onChange={(e) => setD((x) => ({ ...x, rateNote: e.target.value }))} /></label>
          </div>
        )}
      </div>

      <div className="split">
        <div className="card"><div className="card-h"><h3>Weight check</h3></div>
          <div className="card-b">{Object.keys(byPurity).length ? (
            <table className="t"><thead><tr><th>Purity</th><th className="r">Pieces</th><th className="r">Gross g</th><th className="r">Net g</th></tr></thead>
              <tbody>{Object.entries(byPurity).map(([k, b]) => <tr key={k}><td>{meta.purities.find((p) => p.code === k)?.label}</td><td className="r">{b.n}</td><td className="r num">{g3(b.g)}</td><td className="r num"><b>{g3(b.net)}</b></td></tr>)}</tbody></table>
          ) : <span className="muted">Weights appear here as you enter items.</span>}</div>
          <div className="card-b" style={{ borderTop: '1px solid var(--line2)' }}><div className="sec-t">How this estimate moves</div>
            <div className="meta" style={{ fontSize: 14, gap: '8px 20px' }}>{(needOwner ? ['You price it', `Owner approves the ${ownerWhy}`, 'Cashier approves', 'Payment collected', 'Bill printed and locked'] : ['You price it', 'Cashier approves', 'Payment collected', 'Bill printed and locked']).map((t, k) => <span key={t}><b style={{ color: 'var(--ink)' }}>{k + 1}</b> {t}</span>)}</div>
          </div>
        </div>
        <div className="card"><div className="card-h"><h3>Summary</h3></div><div className="card-b">
          <label className="f"><span>Discount (₹) <span className="muted" style={{ fontWeight: 500 }}>– GST and Non-GST bill</span></span><input className="in r" inputMode="decimal" value={d.discount} onChange={(e) => setD((x) => ({ ...x, discount: e.target.value }))} /></label>
          <TotalsBox t={t} />
          <div className="ng-box">
            <div className="ng-h"><b>If billed as Non-GST</b><span className="small muted">The cashier picks GST or Non-GST when billing</span></div>
            <label className="f"><span>Extra discount / round off (₹)</span>
              <input className={`in r ${ngBad ? 'bad' : ''}`} inputMode="decimal" value={d.nonGstDiscount} placeholder="0" aria-invalid={ngBad} onChange={(e) => setD((x) => ({ ...x, nonGstDiscount: e.target.value }))} /></label>
            <div className="ng-steps"><span className="small muted">Round down to{ngd !== 0 && <button type="button" className="linkbtn" onClick={() => setD((x) => ({ ...x, nonGstDiscount: '' }))}>Clear</button>}</span>
              <div className="ng-btns">{[10, 100, 500, 1000].map((s) => <button key={s} type="button" className="btn sm" disabled={t.taxable < s} onClick={() => roundDown(s)}>₹{s.toLocaleString('en-IN')}</button>)}</div></div>
            {ngBad && <div className="small bad-t">Must be less than {inr(t.taxable)}.</div>}
            {!owner && meta.settings.approveNonGstDiscount && ngd > 0 && !ngBad && <div className="small warn-t">Needs the owner’s approval before it reaches the cashier.</div>}
            <div className="tot-row tot-grand"><span>Non-GST total</span><span className="num">{inr(nonGstTotal)}</span></div>
          </div>
          {needPan && <Note kind="w">Bill is ₹2 lakh or more – enter the customer’s PAN.</Note>}
          <Btn className="pri blk" style={{ marginTop: 14 }} busy={busy} onClick={submit}><Icon name="check" />{needOwner ? (d.editId ? 'Resend to owner for approval' : 'Send to owner for approval') : d.editId ? 'Resend to cashier' : 'Send to cashier for approval'}</Btn>
          <button className="btn blk" style={{ marginTop: 8 }} onClick={() => setConfirmClear(true)}>{d.editId ? 'Cancel revision' : 'Clear'}</button>
          <p className="small muted" style={{ margin: '12px 0 0' }}>After sending, the price can’t be changed here. Special rates{meta.settings.approveNonGstDiscount ? ' and Non-GST discounts' : ''}{meta.settings.approveDiscount ? ' and discounts' : ''} need the owner’s approval; then the cashier approves before a bill can be printed. The server re-checks every amount.</p>
        </div></div>
      </div>
      <div className="mbar" role="region" aria-label="Estimate total">
        <div><span>Grand total</span><b className="num">{inr(t.grandTotal)}</b></div>
        <Btn className="pri" busy={busy} onClick={submit}><Icon name="check" />{needOwner ? 'Send to owner' : d.editId ? 'Resend' : 'Send to cashier'}</Btn>
      </div>
      {confirmClear && <Confirm title="Clear this estimate?" message="All entered items and customer details will be removed." okLabel="Clear" onClose={() => setConfirmClear(false)} onOk={() => { saved = null; setD(blankDraft()); setCust(null); }} />}
    </div>
  );
}
