import { useEffect, useRef, useState } from 'react';
import { api } from '../api';
import { g3, inr, n, oldLine, words } from '../lib/format';
import type { Quote, SellerChecks } from '../lib/types';
import { registerDraft } from '../lib/drafts';
import { PhotoCapture } from '../ui/Camera';
import { Icon } from '../ui/Icon';
import { Btn, Confirm, Note, useApp } from '../ui/kit';
import { ChecksPanel } from './OldGoldQuotes';

const ID_TYPES = ['Aadhaar', 'PAN', 'Voter ID', 'Driving Licence', 'Passport'];
interface Row { description: string; purity: string; grossWt: string; lessWt: string; touchPct: string }
interface Form {
  editId: number | null; quoteNo: string; sellerName: string; sellerPhone: string; sellerAddress: string; idType: string; idNumber: string;
  items: Row[]; goldRate: string; silverRate: string; lessCharges: string; priceNote: string;
  photo: string | null; idPhoto: string | null; photoChanged: boolean; idPhotoChanged: boolean;
}
const blankRow = (): Row => ({ description: '', purity: '22K', grossWt: '', lessWt: '', touchPct: '91.6' });
const blank = (): Form => ({ editId: null, quoteNo: '', sellerName: '', sellerPhone: '', sellerAddress: '', idType: 'Aadhaar', idNumber: '', items: [blankRow()],
  goldRate: '', silverRate: '', lessCharges: '', priceNote: '', photo: null, idPhoto: null, photoChanged: false, idPhotoChanged: false });
let saved: Form | null = null;
registerDraft(() => { saved = null; });

/** Opens a sent-back quote in the form. Rates are re-applied at today’s board rate unless changed again. */
export function startQuoteRevision(q: Quote) {
  const gold = q.goldRate !== q.boardGold, silver = q.silverRate !== q.boardSilver;
  saved = {
    editId: q.id, quoteNo: q.quoteNo, sellerName: q.sellerName, sellerPhone: q.sellerPhone, sellerAddress: q.sellerAddress, idType: q.idType, idNumber: q.idNumberFull,
    items: q.items.map((i) => ({ description: i.description, purity: i.purity, grossWt: String(i.grossWt), lessWt: String(i.lessWt), touchPct: String(i.touchPct) })),
    goldRate: gold ? String(q.goldRate) : '', silverRate: silver ? String(q.silverRate) : '', lessCharges: q.lessCharges ? String(q.lessCharges) : '', priceNote: q.priceNote || '',
    photo: `data:image/jpeg;base64,${q.sellerPhoto}`, idPhoto: q.idPhoto ? `data:image/jpeg;base64,${q.idPhoto}` : null, photoChanged: false, idPhotoChanged: false,
  };
}

const idHint: Record<string, string> = { Aadhaar: '12 digits – only the last 4 are shown on screens and prints', PAN: 'e.g. ABCDE1234F', 'Voter ID': 'EPIC number', 'Driving Licence': 'DL number', Passport: 'Passport number' };

export function OldGoldPrice() {
  const { meta, toast, go, refreshBadges } = useApp();
  const [f, setF] = useState<Form>(() => saved || blank());
  const [busy, setBusy] = useState(false);
  const [confirmClear, setConfirmClear] = useState(false);
  const [checks, setChecks] = useState<SellerChecks | null>(null);
  const [checking, setChecking] = useState(false);
  const seq = useRef(0);
  useEffect(() => { saved = f; }, [f]);

  // Live seller check while typing (mobile + ID number).
  useEffect(() => {
    const ready = /^\d{10}$/.test(f.sellerPhone) || f.idNumber.trim().length >= 4;
    if (!ready) { setChecks(null); return; }
    const my = ++seq.current;
    setChecking(true);
    const t = setTimeout(async () => {
      try {
        const qs = new URLSearchParams({ name: f.sellerName, phone: f.sellerPhone, idType: f.idType, idNumber: f.idNumber, ...(f.editId ? { exclude: String(f.editId) } : {}) }).toString();
        const c = await api<SellerChecks>(`/old-gold/checks?${qs}`);
        if (my === seq.current) setChecks(c);
      } catch { /* the cashier sees the check again on review */ } finally { if (my === seq.current) setChecking(false); }
    }, 600);
    return () => clearTimeout(t);
  }, [f.sellerName, f.sellerPhone, f.idType, f.idNumber, f.editId]);

  const r = meta.rates;
  const boardGold = r?.oldG24 ?? 0, boardSilver = r?.oldSilver ?? 0;
  const gold = f.goldRate.trim() ? n(f.goldRate) : boardGold, silver = f.silverRate.trim() ? n(f.silverRate) : boardSilver;
  const metalOf = (purity: string) => meta.oldPurities.find((p) => p.code === purity)?.metal ?? 'Gold';
  const rateOf = (purity: string) => (metalOf(purity) === 'Silver' ? silver : gold);
  const lines = f.items.map((i) => oldLine(i, rateOf(i.purity)));
  const gross = lines.reduce((s, l) => s + l.value, 0);
  const pay = Math.max(0, Math.round(gross - n(f.lessCharges)));
  const usesGold = f.items.some((i) => metalOf(i.purity) === 'Gold'), usesSilver = f.items.some((i) => metalOf(i.purity) === 'Silver');
  const changed = (usesGold && gold !== boardGold) || (usesSilver && silver !== boardSilver);
  const inRange = (v: number, b: number) => v >= Math.round(b * 70) / 100 && v <= Math.round(b * 105) / 100;

  const set = <K extends keyof Form>(k: K, v: Form[K]) => setF((x) => ({ ...x, [k]: v }));
  const setRow = (i: number, k: keyof Row, v: string) => setF((x) => ({
    ...x, items: x.items.map((row, j) => {
      if (j !== i) return row;
      const nr = { ...row, [k]: v };
      if (k === 'purity') nr.touchPct = String(meta.oldPurities.find((p) => p.code === v)?.touch ?? '');
      return nr;
    }),
  }));

  async function send() {
    if (f.sellerName.trim().length < 2) return toast('Enter the seller name', 'err');
    if (!/^\d{10}$/.test(f.sellerPhone)) return toast('Enter the seller’s 10-digit mobile number', 'err');
    if (f.idType === 'Aadhaar' && !/^\d{12}$/.test(f.idNumber.replace(/\D/g, ''))) return toast('Enter the 12-digit Aadhaar number', 'err');
    if (f.idNumber.trim().length < 4) return toast('Enter the ID proof number', 'err');
    if (!f.photo) return toast('Take the seller’s photo first', 'err');
    const items = f.items.filter((i) => i.description || n(i.grossWt));
    if (!items.length) return toast('Add at least one item', 'err');
    if (usesGold && !inRange(gold, boardGold)) return toast(`Gold rate must be between ${inr(boardGold * 0.7)} and ${inr(boardGold * 1.05)}`, 'err');
    if (usesSilver && !inRange(silver, boardSilver)) return toast(`Silver rate must be between ${inr(boardSilver * 0.7)} and ${inr(boardSilver * 1.05)}`, 'err');
    if (changed && f.priceNote.trim().length < 3) return toast('Enter the reason for the changed buying rate', 'err');
    setBusy(true);
    try {
      const body = {
        sellerName: f.sellerName, sellerPhone: f.sellerPhone, sellerAddress: f.sellerAddress, idType: f.idType, idNumber: f.idNumber,
        goldRate: f.goldRate || null, silverRate: f.silverRate || null, lessCharges: f.lessCharges || null, priceNote: f.priceNote, items,
        photo: !f.editId || f.photoChanged ? f.photo : null, idPhoto: !f.editId || f.idPhotoChanged ? f.idPhoto : null,
      };
      const q = await api<Quote>(f.editId ? `/old-gold/quotes/${f.editId}` : '/old-gold/quotes', { method: f.editId ? 'PUT' : 'POST', body });
      toast(`${q.quoteNo} sent to the cashier for approval – ${inr(q.payable)}`, 'ok');
      saved = null; setF(blank()); refreshBadges(); go('ogmine');
    } catch (e: any) { toast(e.message, 'err'); } finally { setBusy(false); }
  }

  return (
    <div className="grid has-mbar">
      {!r && <Note kind="b">Today’s rates are not set. Ask the owner to set rates before buying old gold.</Note>}
      {f.editId && <Note kind="i">Re-pricing <b>{f.quoteNo}</b>. It goes back to the cashier when you send it.</Note>}
      <div className="flow" aria-label="Steps">
        <span className="on"><b>1</b>Pricing: photo, ID &amp; price</span><i /><span><b>2</b>Cashier approves</span><i /><span><b>3</b>Seller signs &amp; is paid</span>
      </div>

      <div className="split">
        <div className="card"><div className="card-h"><h3>Seller &amp; ID proof</h3><span className="small muted">Check the original ID card in hand</span></div>
          <div className="card-b"><div className="grid g2" style={{ gap: '0 16px' }}>
            <label className="f"><span>Seller name *</span><input className="in" value={f.sellerName} autoComplete="off" onChange={(e) => set('sellerName', e.target.value)} /></label>
            <label className="f"><span>Mobile number *</span><input className="in" inputMode="numeric" maxLength={10} value={f.sellerPhone} onChange={(e) => set('sellerPhone', e.target.value.replace(/\D/g, ''))} /></label>
            <label className="f"><span>ID proof *</span><select className="in" value={f.idType} onChange={(e) => set('idType', e.target.value)}>{ID_TYPES.map((t) => <option key={t}>{t}</option>)}</select></label>
            <label className="f"><span>ID number *</span><input className="in" value={f.idNumber} autoComplete="off" inputMode={f.idType === 'Aadhaar' ? 'numeric' : 'text'} onChange={(e) => set('idNumber', f.idType === 'PAN' ? e.target.value.toUpperCase() : e.target.value)} /><small className="hint-row">{idHint[f.idType]}</small></label>
            <label className="f" style={{ gridColumn: '1/-1', margin: 0 }}><span>Address</span><input className="in" value={f.sellerAddress} onChange={(e) => set('sellerAddress', e.target.value)} /></label>
          </div></div>
        </div>
        <ChecksPanel checks={checks} loading={checking} />
      </div>

      <div className="card"><div className="card-h"><h3>Photos</h3><span className="small muted">The cashier compares the photo with the person before paying</span></div>
        <div className="card-b"><div className="grid g2">
          <PhotoCapture label="Seller’s photo" hint="Face clearly visible, no cap or dark glasses" required value={f.photo} onChange={(v) => setF((x) => ({ ...x, photo: v, photoChanged: true }))} />
          <PhotoCapture label="ID card photo" hint="Optional – front side of the ID" guide="card" facing="environment" value={f.idPhoto} onChange={(v) => setF((x) => ({ ...x, idPhoto: v, idPhotoChanged: true }))} />
        </div></div>
      </div>

      <div className="card"><div className="card-h"><h3>Items &amp; testing</h3><div className="sp"><button className="btn sm" onClick={() => set('items', [...f.items, blankRow()])}><Icon name="plus" />Add item</button></div></div>
        <div className="scroll"><table className="t edit">
          <thead><tr><th style={{ minWidth: 160 }}>Description</th><th style={{ minWidth: 110 }}>Purity</th><th className="r" style={{ minWidth: 86 }}>Gross g</th><th className="r" style={{ minWidth: 86 }}>Less g</th><th className="r">Net g</th><th className="r" style={{ minWidth: 80 }}>Touch %</th><th className="r">Fine g</th><th className="r">Value</th><th /></tr></thead>
          <tbody>{f.items.map((it, i) => (
            <tr key={i}>
              <td><input className="in" value={it.description} placeholder="e.g. Old chain" onChange={(e) => setRow(i, 'description', e.target.value)} /></td>
              <td><select className="in" value={it.purity} onChange={(e) => setRow(i, 'purity', e.target.value)}>{meta.oldPurities.map((p) => <option key={p.code} value={p.code}>{p.label}</option>)}</select></td>
              <td><input className="in r" inputMode="decimal" value={it.grossWt} onChange={(e) => setRow(i, 'grossWt', e.target.value)} /></td>
              <td><input className="in r" inputMode="decimal" value={it.lessWt} title="Stones, wax, hooks or dirt" onChange={(e) => setRow(i, 'lessWt', e.target.value)} /></td>
              <td className="calc r num">{g3(lines[i].net)}</td>
              <td><input className="in r" inputMode="decimal" value={it.touchPct} onChange={(e) => setRow(i, 'touchPct', e.target.value)} /></td>
              <td className="calc r num">{g3(lines[i].fine)}</td>
              <td className="calc r num"><b>{inr(lines[i].value)}</b></td>
              <td><button className="x" aria-label="Remove item" onClick={() => set('items', f.items.length > 1 ? f.items.filter((_, j) => j !== i) : [blankRow()])}><Icon name="x" /></button></td>
            </tr>))}</tbody>
        </table></div>
        <div className="card-b small muted" style={{ borderTop: '1px solid var(--line2)' }}>Less = stones, wax, hooks or dirt removed. Touch % = purity found on testing. Value = fine weight × buying rate.</div>
      </div>

      <div className="split">
        <div className="card"><div className="card-h"><h3>Buying price</h3><span className="small muted">Board rate set by the owner today</span></div><div className="card-b">
          <div className="grid g2" style={{ gap: '0 16px' }}>
            <label className="f"><span>Gold rate per g fine</span><input className={`in r ${usesGold && gold !== boardGold ? 'rate-in' : ''}`} inputMode="decimal" placeholder={inr(boardGold)} value={f.goldRate} onChange={(e) => set('goldRate', e.target.value)} /><small className="hint-row">Board {inr(boardGold)} · allowed {inr(boardGold * 0.7)} – {inr(boardGold * 1.05)}</small></label>
            <label className="f"><span>Silver rate per g fine</span><input className={`in r ${usesSilver && silver !== boardSilver ? 'rate-in' : ''}`} inputMode="decimal" placeholder={inr(boardSilver)} value={f.silverRate} onChange={(e) => set('silverRate', e.target.value)} /><small className="hint-row">Board {inr(boardSilver)}</small></label>
            <label className="f"><span>Less: testing / melting (₹)</span><input className="in r" inputMode="decimal" value={f.lessCharges} onChange={(e) => set('lessCharges', e.target.value)} /></label>
            {changed && <label className="f"><span>Reason for changed rate *</span><input className="in" value={f.priceNote} onChange={(e) => set('priceNote', e.target.value)} placeholder="e.g. Low touch on testing" /></label>}
          </div>
          {changed && <Note kind="w">The buying rate differs from the board rate. The cashier sees the board rate, your rate and your reason before approving.</Note>}
        </div></div>
        <div className="card"><div className="card-h"><h3>Amount for the seller</h3></div><div className="card-b">
          <div className="tot-box">
            <div className="tot-row"><span>Fine weight</span><span className="num">{g3(lines.reduce((s, l) => s + l.fine, 0))} g</span></div>
            <div className="tot-row"><span>Gross value</span><span className="num">{inr(gross)}</span></div>
            <div className="tot-row"><span>Less charges</span><span className="num">– {inr(n(f.lessCharges))}</span></div>
            <div className="tot-row tot-grand"><span>Pay seller</span><span className="num">{inr(pay)}</span></div>
            <div className="small muted" style={{ marginTop: 6 }}>{words(pay)}</div>
          </div>
          <p className="small muted">The cashier checks the photo and ID, approves this price, takes the seller’s signature and pays. The server recalculates every amount.</p>
          <Btn className="pri blk" busy={busy} onClick={send}><Icon name="arrow" />{f.editId ? 'Re-send to cashier' : 'Send to cashier for approval'}</Btn>
          <button className="btn blk" style={{ marginTop: 8 }} onClick={() => setConfirmClear(true)}>Clear form</button>
        </div></div>
      </div>
      <div className="mbar" role="region" aria-label="Amount for the seller">
        <div><span>Pay seller</span><b className="num">{inr(pay)}</b></div>
        <Btn className="pri" busy={busy} onClick={send}><Icon name="arrow" />Send to cashier</Btn>
      </div>
      {confirmClear && <Confirm title="Clear this form?" message="Seller details, photos and items will be removed." okLabel="Clear" onClose={() => setConfirmClear(false)} onOk={() => { saved = null; setF(blank()); }} />}
    </div>
  );
}
