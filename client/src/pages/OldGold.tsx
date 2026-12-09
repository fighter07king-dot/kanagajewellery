import { useEffect, useRef, useState } from 'react';
import { api, openPdf } from '../api';
import { dt, g3, inr, words } from '../lib/format';
import type { QuoteSummary } from '../lib/types';
import { Icon } from '../ui/Icon';
import { Btn, Chip, Empty, Loading, Modal, Note, useApp, useLoad } from '../ui/kit';
import { PadApi, SignaturePad } from '../ui/SignaturePad';
import { QuoteDetail, useQuote } from './OldGoldQuotes';

/** Cashier (or owner): check the photo, ID and seller history, then approve or send back. */
function Review({ id, onClose, onDone }: { id: number; onClose: () => void; onDone: (approved: boolean) => void }) {
  const { toast, user } = useApp();
  const q = useQuote(id, onClose);
  const [rejecting, setRejecting] = useState(false);
  const [reason, setReason] = useState('');
  const [seen, setSeen] = useState(false);
  const [busy, setBusy] = useState(false);
  const mine = !!q && (q.createdById === user.id || q.pricedById === user.id);
  const red = !!q?.checks.flags.some((f) => f.level === 'bad');

  async function decide(approve: boolean) {
    if (!approve && !rejecting) { setRejecting(true); return; }
    if (!approve && reason.trim().length < 3) return toast('Enter a reason for sending it back', 'err');
    if (approve && !seen) return toast('Tick that you checked the seller against the photo and ID', 'err');
    setBusy(true);
    try {
      await api(`/old-gold/quotes/${id}/${approve ? 'approve' : 'reject'}`, { method: 'POST', body: approve ? undefined : { reason } });
      toast(approve ? 'Price approved. Take the seller’s signature and pay.' : 'Sent back to the pricing counter', approve ? 'ok' : '');
      onDone(approve);
    } catch (x: any) { toast(x.message, 'err'); } finally { setBusy(false); }
  }

  return (
    <Modal wide title={q ? `Review ${q.quoteNo}` : 'Loading…'} onClose={onClose} footer={q && q.status === 'pending' && (
      <>
        <Btn className="bad" busy={busy && rejecting} onClick={() => decide(false)}><Icon name="x" />{rejecting ? 'Confirm send back' : 'Send back to pricing'}</Btn>
        <Btn className="ok" busy={busy && !rejecting} disabled={mine || !q.today} onClick={() => decide(true)}><Icon name="check" />Approve price</Btn>
      </>)}>
      {!q ? <Loading /> : <>
        {mine && <Note kind="w">You priced (or re-priced) this old gold. The maker-checker rule needs a different person to approve it.</Note>}
        {red && <Note kind="b"><b>Stop and verify.</b> The seller check found a serious mismatch. Ask for the original ID and call the owner if unsure.</Note>}
        <QuoteDetail q={q} />
        {q.status === 'pending' && !rejecting && (
          <label className="chk mt"><input type="checkbox" checked={seen} onChange={(e) => setSeen(e.target.checked)} /><span>I have seen the seller in person, the photo matches, and I checked the original {q.idType} card.</span></label>
        )}
        {rejecting && <label className="f mt"><span>Reason for sending back *</span><textarea className="in" rows={2} value={reason} onChange={(x) => setReason(x.target.value)} placeholder="e.g. Photo not clear, re-test touch on chain" autoFocus /></label>}
      </>}
    </Modal>
  );
}

/** Approved quote: read the declaration, seller signs on screen, pay, print the sealed voucher. */
function Pay({ id, onClose, onDone }: { id: number; onClose: () => void; onDone: () => void }) {
  const { toast, meta } = useApp();
  const q = useQuote(id, onClose);
  const pad = useRef<PadApi | null>(null);
  const [mode, setMode] = useState('UPI');
  const [ref, setRef] = useState('');
  const [agreed, setAgreed] = useState(false);
  const [busy, setBusy] = useState(false);

  if (!q) return <Modal title="Loading…" onClose={onClose}><Loading /></Modal>;
  const shop = meta.settings.shopName;
  const decl = `I, ${q.sellerName}, ${q.sellerAddress ? `residing at ${q.sellerAddress}, ` : ''}holding ${q.idType} no. ${q.idNumber}, declare that the old gold/silver ornaments listed in this voucher are my own lawful property, acquired through legitimate means and free from any loan, pledge or dispute. I am selling them to ${shop} of my own free will after the weight and purity were tested in my presence. I have received ${inr(q.payable)} (${words(q.payable)}) by ${mode} as full and final settlement. If any claim arises over the ownership of these items, I alone shall be responsible and ${shop} shall not be held liable.`;

  async function pay() {
    if (mode !== 'Cash' && !ref.trim()) return toast('Enter the payment reference number', 'err');
    if (!agreed) return toast('Tick that the seller agrees to the declaration', 'err');
    if (!pad.current?.has()) return toast('The seller must sign before payment', 'err');
    setBusy(true);
    try {
      const r = await api<{ voucherNo: string; voucherId: number }>(`/old-gold/quotes/${id}/pay`, { method: 'POST', body: { payMode: mode, reference: ref, declarationAccepted: true, signature: pad.current.data() } });
      toast(`Voucher ${r.voucherNo} sealed – pay ${inr(q!.payable)} by ${mode}`, 'ok');
      onDone();
      openPdf(`/vouchers/${r.voucherId}/pdf`).catch((e) => toast(e.message, 'err'));
    } catch (e: any) { toast(e.message, 'err'); } finally { setBusy(false); }
  }

  return (
    <Modal wide title={`Pay seller · ${q.quoteNo}`} onClose={onClose} footer={<><button className="btn" onClick={onClose}>Cancel</button><Btn className="pri" busy={busy} onClick={pay}><Icon name="print" />Pay &amp; print voucher</Btn></>}>
      <div className="pay-head">
        <img src={`data:image/jpeg;base64,${q.sellerPhoto}`} alt={`Photo of ${q.sellerName}`} />
        <div><span className="muted small">Pay to</span><b>{q.sellerName}</b><span className="small muted">{q.sellerPhone} · {q.idType} {q.idNumber}</span><span className="small muted">Approved by {q.decidedBy}</span></div>
        <div className="big-due"><span>Amount to pay</span><b className="num">{inr(q.payable)}</b><span className="small">{g3(q.fineWt)} g fine</span></div>
      </div>
      <div className="grid g2" style={{ alignItems: 'start' }}>
        <div>
          <div className="sec-t">Declaration – read it out to the seller</div>
          <div className="decl">{decl}</div>
          <label className="chk"><input type="checkbox" checked={agreed} onChange={(e) => setAgreed(e.target.checked)} /><span>The declaration was read out and the seller agrees.</span></label>
        </div>
        <div>
          <label className="f"><span>Pay by</span><select className="in" value={mode} onChange={(e) => setMode(e.target.value)}>{['UPI', 'Bank transfer', 'Cheque', 'Cash'].map((m) => <option key={m}>{m}</option>)}</select></label>
          {mode !== 'Cash' && <label className="f"><span>Reference / UTR no. *</span><input className="in" value={ref} onChange={(e) => setRef(e.target.value)} /></label>}
          {mode === 'Cash' && q.payable > 10000 && <Note kind="w">Cash payouts above ₹10,000 to one person in a day may not be allowed as a business expense (Income Tax Sec 40A(3)). Prefer UPI or bank transfer – check with your auditor.</Note>}
        </div>
      </div>
      <div className="sec-t mt">Seller’s signature</div>
      <SignaturePad padRef={pad} />
      <div className="row" style={{ justifyContent: 'space-between', marginTop: 8 }}><span className="small muted">The voucher is sealed with the photo, signature and amount. It cannot be changed afterwards.</span><button className="btn sm" onClick={() => pad.current?.clear()}>Clear signature</button></div>
    </Modal>
  );
}

export function OldGold() {
  const { user, refreshBadges, toast, go } = useApp();
  const [tab, setTab] = useState<'pending' | 'approved'>('pending');
  const { data, loading, reload } = useLoad(() => api<QuoteSummary[]>('/old-gold/quotes?status=pending,approved'), []);
  const [review, setReview] = useState<number | null>(null);
  const [pay, setPay] = useState<number | null>(null);
  const [cancel, setCancel] = useState<QuoteSummary | null>(null);
  const [reason, setReason] = useState('');
  const [busy, setBusy] = useState(false);
  useEffect(() => { const t = setInterval(reload, 15000); return () => clearInterval(t); }, [reload]);

  const pending = (data || []).filter((x) => x.status === 'pending'), ready = (data || []).filter((x) => x.status === 'approved');
  const list = tab === 'pending' ? pending : ready;
  const after = () => { reload(); refreshBadges(); };

  async function doCancel() {
    if (!cancel) return;
    if (reason.trim().length < 3) return toast('Enter a reason', 'err');
    setBusy(true);
    try { await api(`/old-gold/quotes/${cancel.id}/cancel`, { method: 'POST', body: { reason } }); toast('Quote cancelled'); setCancel(null); setReason(''); after(); }
    catch (e: any) { toast(e.message, 'err'); } finally { setBusy(false); }
  }

  return (
    <>
      <div className="flow" aria-label="Steps">
        <span className="done"><b><Icon name="check" /></b>Pricing: photo, ID &amp; price</span><i /><span className={tab === 'pending' ? 'on' : 'done'}><b>2</b>Cashier approves</span><i /><span className={tab === 'approved' ? 'on' : ''}><b>3</b>Seller signs &amp; is paid</span>
      </div>
      <div className="row" style={{ margin: '16px 0' }}>
        <div className="tabs">
          <button className={`tab ${tab === 'pending' ? 'on' : ''}`} onClick={() => setTab('pending')}>To approve ({pending.length})</button>
          <button className={`tab ${tab === 'approved' ? 'on' : ''}`} onClick={() => setTab('approved')}>Approved – to pay ({ready.length})</button>
        </div>
        <div className="row right">
          {user.role === 'admin' && <button className="btn sm" onClick={() => go('ogbuy')}><Icon name="plus" />Price old gold</button>}
          <button className="btn sm" onClick={() => go('vouchers')}>Past purchases</button>
          <button className="btn sm" onClick={reload}><Icon name="refresh" />Refresh</button>
        </div>
      </div>
      <div className="card">
        {loading && !data ? <Loading /> : !list.length ? <Empty icon="vouchers" text={tab === 'pending' ? 'No old gold waiting. Quotes from the pricing counter appear here automatically.' : 'Nothing to pay. Approve a quote first.'} /> : list.map((x) => (
          <div className="qcard" key={x.id}>
            <div>
              <div className="row"><b style={{ fontSize: 16 }}>{x.sellerName}</b><Chip s={x.status} />{x.alerts > 0 && <span className="chip c-rejected"><Icon name="warn" />{x.alerts} alert{x.alerts > 1 ? 's' : ''}</span>}{!x.today && <span className="chip c-pending">Earlier day</span>}</div>
              <div className="meta"><span className="num">{x.quoteNo}</span><span className="num">{x.sellerPhone}</span><span>{x.idType} {x.idNumber}</span><span>{x.itemCount} item{x.itemCount > 1 ? 's' : ''} · {g3(x.fineWt)} g fine</span><span>Priced by {x.createdBy} · {dt(x.pricedAt)}</span>{x.decidedBy && x.status === 'approved' && <span>Approved by {x.decidedBy}</span>}{x.goldRate !== x.boardGold && <span className="special">Changed rate</span>}</div>
            </div>
            <div className="row" style={{ justifyContent: 'flex-end', gap: 8 }}>
              <b className="amt num">{inr(x.payable)}</b>
              {x.status === 'pending'
                ? <button className="btn pri" onClick={() => setReview(x.id)}><Icon name="eye" />Review &amp; approve</button>
                : <><button className="btn sm" onClick={() => setReview(x.id)}>View</button><button className="btn gold" onClick={() => setPay(x.id)}><Icon name="cashier" />Pay seller</button></>}
              <button className="btn sm bad" onClick={() => setCancel(x)} title="Seller left without selling">Cancel</button>
            </div>
          </div>
        ))}
      </div>
      {review && <Review id={review} onClose={() => setReview(null)} onDone={(ap) => { setReview(null); after(); if (ap) setTab('approved'); }} />}
      {pay && <Pay id={pay} onClose={() => setPay(null)} onDone={() => { setPay(null); after(); }} />}
      {cancel && (
        <Modal title={`Cancel ${cancel.quoteNo}?`} onClose={() => setCancel(null)} footer={<><button className="btn" onClick={() => setCancel(null)}>Keep</button><Btn className="bad" busy={busy} onClick={doCancel}>Cancel quote</Btn></>}>
          <p style={{ marginTop: 0 }}>Use this when the seller leaves without selling. Nothing is paid and the quote stays in the records.</p>
          <label className="f"><span>Reason *</span><input className="in" value={reason} onChange={(e) => setReason(e.target.value)} placeholder="e.g. Seller did not accept the price" autoFocus /></label>
        </Modal>
      )}
    </>
  );
}

