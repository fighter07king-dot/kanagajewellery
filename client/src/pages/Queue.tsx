import { useEffect, useState } from 'react';
import { api, openPdf } from '../api';
import { dOnly, dt, g3, inr, localDate, n, r2, words } from '../lib/format';
import type { BillType, CustomerDues, Estimate, EstimateSummary } from '../lib/types';
import { Icon } from '../ui/Icon';
import { Btn, Chip, Empty, Loading, Modal, Note, useApp, useLoad } from '../ui/kit';
import { EstimateDetail } from './EstimateList';

const MODES = ['Cash', 'UPI', 'Card', 'Bank transfer'] as const;

function Review({ id, onClose, onDone }: { id: number; onClose: () => void; onDone: (approved: boolean) => void }) {
  const { toast, user } = useApp();
  const [e, setE] = useState<Estimate | null>(null);
  const [rejecting, setRejecting] = useState(false);
  const [reason, setReason] = useState('');
  const [busy, setBusy] = useState(false);
  useEffect(() => { api<Estimate>(`/estimates/${id}`).then(setE).catch((x) => { toast(x.message, 'err'); onClose(); }); }, [id]); // eslint-disable-line react-hooks/exhaustive-deps

  async function decide(approve: boolean) {
    if (!approve && !rejecting) { setRejecting(true); return; }
    if (!approve && reason.trim().length < 3) return toast('Enter a reason for sending it back', 'err');
    setBusy(true);
    try {
      await api(`/estimates/${id}/${approve ? 'approve' : 'reject'}`, { method: 'POST', body: approve ? undefined : { reason } });
      toast(approve ? 'Approved. Collect payment to print the bill.' : 'Sent back to the pricing counter', approve ? 'ok' : '');
      onDone(approve);
    } catch (x: any) { toast(x.message, 'err'); } finally { setBusy(false); }
  }

  return (
    <Modal wide title={e ? `Review ${e.estNo}` : 'Loading…'} onClose={onClose} footer={e && (
      <>
        <Btn className="bad" busy={busy && rejecting} onClick={() => decide(false)}><Icon name="x" />{rejecting ? 'Confirm send back' : 'Send back to pricing'}</Btn>
        <Btn className="ok" busy={busy && !rejecting} onClick={() => decide(true)}><Icon name="check" />Approve price</Btn>
      </>)}>
      {!e ? <Loading /> : <>
        {e.createdBy === user.name && <Note kind="w">You priced this estimate. The maker-checker rule needs a different person to approve it.</Note>}
        <EstimateDetail e={e} />
        {rejecting && <label className="f mt"><span>Reason for sending back *</span><textarea className="in" rows={2} value={reason} onChange={(x) => setReason(x.target.value)} placeholder="e.g. VA too high, check stone weight" autoFocus /></label>}
      </>}
    </Modal>
  );
}

/** Today + n days or months, as YYYY-MM-DD (local). */
export function addPeriod(n: number, unit: 'days' | 'months'): string {
  const d = new Date();
  if (unit === 'days') d.setDate(d.getDate() + n);
  else { const day = d.getDate(); d.setMonth(d.getMonth() + n); if (d.getDate() < day) d.setDate(0); }
  return localDate(d);
}
const PRESETS: [string, number, 'days' | 'months'][] = [['15 days', 15, 'days'], ['1 month', 1, 'months'], ['2 months', 2, 'months'], ['3 months', 3, 'months'], ['6 months', 6, 'months']];

/** Customer already owes on other bills: shown to the cashier and the admin before giving more credit. */
export function DuesWarning({ d }: { d: CustomerDues | null | undefined }) {
  if (!d || !(d.openBalance > 0)) return null;
  return <Note kind={d.overdue > 0 ? 'b' : 'w'}><b>This customer already owes {inr(d.openBalance)}</b> on {d.openBills} bill{d.openBills === 1 ? '' : 's'}{d.overdue > 0 ? <>, of which <b>{inr(d.overdue)} is overdue</b></> : null}.</Note>;
}

function Payment({ est, onClose, onDone, onChanged }: { est: EstimateSummary; onClose: () => void; onDone: () => void; onChanged: () => void }) {
  const { toast } = useApp();
  const cr = est.credit;
  const approved = cr?.status === 'approved' ? cr : null;
  const waiting = cr?.status === 'pending' ? cr : null;
  const [type, setType] = useState<BillType>(approved ? approved.billType : 'gst');
  const G = type === 'gst' ? est.grandTotal : est.nonGstTotal;
  const startAmt = (due: number) => {
    const first = approved && approved.billType === type ? approved.paidNow : due;
    return [first > 0 && first < 200000 ? String(first) : '', '', '', ''];
  };
  const [amt, setAmt] = useState<string[]>(startAmt(G));
  const [ref, setRef] = useState<string[]>(['', '', '', '']);
  const [busy, setBusy] = useState(false);
  // Asking for a pending amount
  const [asking, setAsking] = useState(false);
  const [paidNow, setPaidNow] = useState('');
  const [period, setPeriod] = useState<{ n: string; unit: 'days' | 'months' }>({ n: '1', unit: 'months' });
  const [note, setNote] = useState('');

  function pick(t: BillType) {
    if (t === type) return;
    const due = t === 'gst' ? est.grandTotal : est.nonGstTotal;
    setType(t); setRef(['', '', '', '']);
    const first = approved && approved.billType === t ? approved.paidNow : due;
    setAmt([first > 0 && first < 200000 ? String(first) : '', '', '', '']);
  }
  const vals = amt.map(n);
  const paid = r2(vals.reduce((s, x) => s + x, 0)), bal = r2(G - paid);
  const cashBlocked = vals[0] >= 200000;
  const creditUsable = !!approved && approved.billType === type && approved.billTotal === G;
  const keepPending = creditUsable && bal > 0;
  const ok = !cashBlocked && vals.every((x) => x >= 0) && (bal === 0 || (keepPending && paid >= approved!.paidNow));

  function fill(i: number) {
    const target = keepPending || (creditUsable && paid < approved!.paidNow) ? approved!.paidNow : G;
    const rest = r2(target - vals.reduce((s, x, j) => (j === i ? s : s + x), 0));
    setAmt((a) => a.map((x, j) => (j === i ? String(Math.max(0, rest)) : x)));
  }

  async function generate() {
    const payments = MODES.map((m, i) => ({ mode: m, amount: vals[i], reference: ref[i].trim() })).filter((p) => p.amount > 0);
    const miss = payments.find((p) => p.mode !== 'Cash' && !p.reference);
    if (miss) return toast(`Enter the reference number for ${miss.mode}`, 'err');
    setBusy(true);
    try {
      const r = await api<{ billNo: string; billId: number }>(`/estimates/${est.id}/bill`, { method: 'POST', body: { payments, billType: type } });
      toast(`${type === 'gst' ? 'GST bill' : 'Non-GST bill'} ${r.billNo} generated and locked${keepPending ? ` · ${inr(bal)} pending` : ''}`, 'ok');
      onDone();
      openPdf(`/bills/${r.billId}/pdf`).catch((x) => toast(x.message, 'err'));
    } catch (x: any) { toast(x.message, 'err'); } finally { setBusy(false); }
  }

  const pn = n(paidNow), pendingAsk = r2(G - pn), dueDate = addPeriod(Math.max(1, Math.floor(n(period.n))), period.unit);
  const askOk = paidNow.trim() !== '' && pn >= 0 && pn < G && n(period.n) >= 1 && note.trim().length >= 3;
  async function ask() {
    setBusy(true);
    try {
      await api(`/estimates/${est.id}/credit`, { method: 'POST', body: { billType: type, paidNow: pn, dueDate, note: note.trim() } });
      toast('Sent to the admin for approval', 'ok');
      setAsking(false); onChanged();
    } catch (x: any) { toast(x.message, 'err'); } finally { setBusy(false); }
  }
  async function cancelAsk() {
    if (!cr) return;
    setBusy(true);
    try { await api(`/credit-requests/${cr.id}/cancel`, { method: 'POST', body: {} }); toast('Pending-amount request cancelled', 'ok'); onChanged(); }
    catch (x: any) { toast(x.message, 'err'); } finally { setBusy(false); }
  }

  const footer = asking
    ? <><button className="btn" onClick={() => setAsking(false)}>Back</button><Btn className="pri" busy={busy} disabled={!askOk} onClick={ask}><Icon name="shield" />Ask admin to approve</Btn></>
    : <><button className="btn" onClick={onClose}>Cancel</button><Btn className="pri" busy={busy} disabled={!ok} onClick={generate}><Icon name="print" />{keepPending ? `Generate bill · ${inr(bal)} pending` : `Generate ${type === 'gst' ? 'GST' : 'Non-GST'} bill & print`}</Btn></>;

  return (
    <Modal title={`Collect payment · ${est.estNo}`} onClose={onClose} footer={footer}>
      <div className="bill-type" role="radiogroup" aria-label="Bill type">
        <button type="button" role="radio" aria-checked={type === 'gst'} className={type === 'gst' ? 'on' : ''} onClick={() => pick('gst')}>
          <b>GST bill</b><span>Tax invoice · GST {inr(est.gstAmount)}</span><em className="num">{inr(est.grandTotal)}</em></button>
        <button type="button" role="radio" aria-checked={type === 'non_gst'} className={type === 'non_gst' ? 'on' : ''} onClick={() => pick('non_gst')}>
          <b>Non-GST bill</b><span>Sales bill · no GST{est.nonGstDiscount > 0 ? ` · ${inr(est.nonGstDiscount)} off` : ''}</span><em className="num">{inr(est.nonGstTotal)}</em></button>
      </div>

      {asking ? (
        <div className="credit-ask">
          <div className="sec-t">Keep part of {inr(G)} pending</div>
          <DuesWarning d={est.customerDues} />
          <div className="grid g2 tight">
            <label className="f"><span>Paid now (₹)</span><input className="in r" inputMode="decimal" value={paidNow} onChange={(e) => setPaidNow(e.target.value)} placeholder="0 if nothing now" autoFocus /></label>
            <div className="f"><span>Pending</span><div className="credit-pending num">{pn >= 0 && pn < G ? inr(pendingAsk) : '–'}</div></div>
          </div>
          <div className="f"><span>Pay the balance within</span>
            <div className="row">
              <input className="in r" style={{ width: 90 }} inputMode="numeric" value={period.n} onChange={(e) => setPeriod({ ...period, n: e.target.value.replace(/\D/g, '') })} aria-label="Number" />
              <select className="in" style={{ width: 120 }} value={period.unit} onChange={(e) => setPeriod({ ...period, unit: e.target.value as 'days' | 'months' })} aria-label="Days or months"><option value="days">days</option><option value="months">months</option></select>
              <span className="small">Due on <b className="num">{dOnly(dueDate)}</b></span>
            </div>
            <div className="presets">{PRESETS.map(([l, k, u]) => <button key={l} type="button" className={`btn sm ${period.n === String(k) && period.unit === u ? 'gold' : ''}`} onClick={() => setPeriod({ n: String(k), unit: u })}>{l}</button>)}</div>
          </div>
          <label className="f"><span>Reason for the admin *</span><textarea className="in" rows={2} value={note} maxLength={300} onChange={(e) => setNote(e.target.value)} placeholder="e.g. Regular customer, will pay at month end" /></label>
          <p className="small muted">The admin approves or rejects it under <b>Pending dues</b>. After approval, come back here to collect {pn > 0 ? inr(pn) : 'the amount'} and print the bill.</p>
        </div>
      ) : (
        <>
          {waiting && (
            <Note kind="i"><span><b>Waiting for admin approval:</b> {inr(waiting.pending)} pending till {dOnly(waiting.dueDate)} ({waiting.billType === 'gst' ? 'GST' : 'Non-GST'} bill, {inr(waiting.paidNow)} now). Asked by {waiting.requestedBy}.{' '}
              <button className="linkbtn" onClick={cancelAsk} disabled={busy}>Cancel request</button></span></Note>
          )}
          {approved && (
            <Note kind="o"><span><b>Pending amount approved by {approved.decidedBy}:</b> collect at least {inr(approved.paidNow)} now; up to {inr(approved.pending)} can stay pending till <b>{dOnly(approved.dueDate)}</b> ({approved.billType === 'gst' ? 'GST' : 'Non-GST'} bill).{approved.decisionNote ? ` “${approved.decisionNote}”` : ''}{' '}
              <button className="linkbtn" onClick={cancelAsk} disabled={busy}>Cancel approval</button></span></Note>
          )}
          {approved && !creditUsable && <Note kind="w">The approval is for the {approved.billType === 'gst' ? 'GST' : 'Non-GST'} bill. With this bill type the full amount must be paid.</Note>}
          {cr?.status === 'rejected' && <Note kind="b"><span><b>Pending amount rejected by {cr.decidedBy}:</b> {cr.decisionNote}. Collect the full amount, or ask again.</span></Note>}

          <div className="big-due"><span>Amount to collect from {est.customerName} · {type === 'gst' ? 'GST bill' : 'Non-GST bill'}</span><b className="num">{inr(G)}</b><span className="small">{words(G)}</span></div>
          {MODES.map((m, i) => (
            <div className="pay-row" key={m}>
              <b>{m}</b>
              <input className="in r" inputMode="decimal" placeholder="0.00" value={amt[i]} onChange={(e) => setAmt((a) => a.map((x, j) => (j === i ? e.target.value : x)))} />
              {m === 'Cash' ? <span /> : <input className="in ref" placeholder={m === 'Card' ? 'Last 4 digits / approval no.' : 'Ref / UTR no.'} value={ref[i]} onChange={(e) => setRef((a) => a.map((x, j) => (j === i ? e.target.value : x)))} />}
              <button className="btn sm" onClick={() => fill(i)}>{keepPending || (creditUsable && paid < approved!.paidNow) ? 'Fill' : 'Balance'}</button>
            </div>
          ))}
          <div className={`balance ${bal === 0 || (keepPending && paid >= approved!.paidNow) ? 'bal-ok' : 'bal-no'}`}>
            <span>{bal === 0 ? 'Fully paid' : bal < 0 ? 'Excess entered' : keepPending ? (paid >= approved!.paidNow ? `Pending till ${dOnly(approved!.dueDate)}` : `Pay at least ${inr(approved!.paidNow)} now`) : 'Balance to collect'}</span>
            <span className="num">{inr(Math.abs(bal))}</span></div>
          {cashBlocked && <Note kind="b">Cash of ₹2 lakh or more for one bill is not allowed (Income Tax Sec 269ST). Take the rest by UPI, card or bank transfer.</Note>}
          {!approved && !waiting && (
            <button type="button" className="credit-toggle" onClick={() => { setAsking(true); setPaidNow(paid > 0 && paid < G ? String(paid) : ''); }}>
              <Icon name="due" /><span><b>Customer will pay part later?</b> Ask the admin to keep a pending amount with a due date.</span><Icon name="arrow" />
            </button>
          )}
          <p className="small muted">Once the bill is generated it is sealed and locked – the price and payment can’t be changed.</p>
        </>
      )}
    </Modal>
  );
}

export function Queue() {
  const { refreshBadges } = useApp();
  const [tab, setTab] = useState<'pending' | 'approved'>('pending');
  const { data, loading, reload } = useLoad(() => api<EstimateSummary[]>('/estimates'), []);
  const [review, setReview] = useState<number | null>(null);
  const [payId, setPayId] = useState<number | null>(null);
  const pay = payId ? (data || []).find((x) => x.id === payId) || null : null;
  useEffect(() => { const t = setInterval(reload, 15000); return () => clearInterval(t); }, [reload]);

  const pending = (data || []).filter((e) => e.status === 'pending'), ready = (data || []).filter((e) => e.status === 'approved');
  const list = tab === 'pending' ? pending : ready;
  const after = () => { reload(); refreshBadges(); };

  return (
    <>
      <div className="row" style={{ marginBottom: 16 }}>
        <div className="tabs">
          <button className={`tab ${tab === 'pending' ? 'on' : ''}`} onClick={() => setTab('pending')}>Awaiting approval ({pending.length})</button>
          <button className={`tab ${tab === 'approved' ? 'on' : ''}`} onClick={() => setTab('approved')}>Approved – to pay ({ready.length})</button>
        </div>
        <button className="btn sm right" onClick={reload}><Icon name="refresh" />Refresh</button>
      </div>
      <div className="card">
        {loading && !data ? <Loading /> : !list.length ? <Empty icon="queue" text={tab === 'pending' ? 'No estimates waiting. New ones from the pricing counter appear here automatically.' : 'Nothing to bill. Approve an estimate first.'} /> : list.map((e) => (
          <div className="qcard" key={e.id}>
            <div>
              <div className="row"><b style={{ fontSize: 16 }}>{e.customerName}</b><Chip s={e.status} /></div>
              <div className="meta"><span className="num">{e.estNo}</span><span className="num">{e.customerPhone}</span><span>{e.itemCount} item{e.itemCount > 1 ? 's' : ''} · {g3(e.netWt)} g</span><span>Priced by {e.createdBy} · {dt(e.createdAt)}</span>{e.decidedBy && <span>Approved by {e.decidedBy}</span>}{e.specialRate && <span className="special">Special rate approved by owner</span>}</div>
              {e.credit && e.status === 'approved' && <div className="meta">{e.credit.status === 'pending' ? <span className="chip c-pending">Pending amount: waiting for admin</span> : e.credit.status === 'approved' ? <span className="chip c-approved">{inr(e.credit.pending)} pending approved · due {dOnly(e.credit.dueDate)}</span> : <span className="chip c-rejected">Pending amount rejected</span>}</div>}
            </div>
            <div className="row" style={{ justifyContent: 'flex-end', gap: 12 }}>
              <b className="amt num">{inr(e.grandTotal)}</b>
              {e.status === 'pending'
                ? <button className="btn pri" onClick={() => setReview(e.id)}>Review &amp; approve</button>
                : <button className="btn gold" onClick={() => setPayId(e.id)}><Icon name="cashier" />Collect payment</button>}
            </div>
          </div>
        ))}
      </div>
      {review && <Review id={review} onClose={() => setReview(null)} onDone={(ap) => { setReview(null); after(); if (ap) setTab('approved'); }} />}
      {pay && <Payment key={`${pay.id}-${pay.credit?.id ?? 0}-${pay.credit?.status ?? ''}`} est={pay} onClose={() => setPayId(null)} onDone={() => { setPayId(null); after(); }} onChanged={after} />}
    </>
  );
}
