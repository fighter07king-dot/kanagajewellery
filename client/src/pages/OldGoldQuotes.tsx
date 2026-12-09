import { useEffect, useState } from 'react';
import { api } from '../api';
import { dt, g3, inr } from '../lib/format';
import type { Quote, QuoteSummary, SellerChecks } from '../lib/types';
import { Icon } from '../ui/Icon';
import { Btn, Chip, Empty, KV, Layer, Loading, Modal, Note, useApp, useLoad } from '../ui/kit';
import { startQuoteRevision } from './OldGoldPrice';

const ACTIONS: Record<string, string> = {
  'oldgold.quote': 'Priced and sent to cashier', 'oldgold.reprice': 'Re-priced and resent', 'oldgold.approve': 'Price approved by cashier',
  'oldgold.reject': 'Sent back', 'oldgold.cancel': 'Cancelled', 'oldgold.pay': 'Seller paid – voucher sealed',
};

/** Seller history check: red = stop and verify, amber = be careful, blue = information. */
export function ChecksPanel({ checks, loading, compact }: { checks: SellerChecks | null; loading?: boolean; compact?: boolean }) {
  const flags = checks?.flags ?? [];
  const worst = flags.some((f) => f.level === 'bad') ? 'bad' : flags.some((f) => f.level === 'warn') ? 'warn' : 'ok';
  return (
    <div className={`checks ${worst} ${compact ? 'compact' : ''}`} aria-live="polite">
      <div className="checks-h">
        <span className={`checks-ic ${loading ? 'busy' : ''}`}><Icon name={worst === 'ok' ? 'usercheck' : 'shield'} /></span>
        <div><b>Seller check</b><span>{loading ? 'Checking past sales, ID and mobile…' : !flags.length ? 'Enter the mobile number and ID to check this seller' : worst === 'bad' ? 'Stop and verify the seller in person' : worst === 'warn' ? 'Check carefully before buying' : 'No problems found'}</span></div>
      </div>
      {!!flags.length && <ul>{flags.map((f, i) => <li key={i} className={f.level}><Icon name={f.level === 'info' ? 'info' : 'warn'} />{f.text}</li>)}</ul>}
    </div>
  );
}

export function Photos({ q }: { q: Pick<Quote, 'sellerPhoto' | 'idPhoto' | 'sellerName'> }) {
  const [zoom, setZoom] = useState<string | null>(null);
  return (
    <div className="q-photos">
      <button type="button" className="q-photo" onClick={() => setZoom(`data:image/jpeg;base64,${q.sellerPhoto}`)}>
        <img src={`data:image/jpeg;base64,${q.sellerPhoto}`} alt={`Photo of ${q.sellerName}`} /><span>Seller photo</span>
      </button>
      {q.idPhoto ? (
        <button type="button" className="q-photo card" onClick={() => setZoom(`data:image/jpeg;base64,${q.idPhoto}`)}>
          <img src={`data:image/jpeg;base64,${q.idPhoto}`} alt="ID card" /><span>ID card</span>
        </button>
      ) : <div className="q-photo none"><Icon name="idcard" /><span>No ID card photo</span></div>}
      {zoom && <Layer><div className="zoom" onClick={() => setZoom(null)} role="dialog" aria-label="Photo"><img src={zoom} alt="" /><button className="btn sm">Close</button></div></Layer>}
    </div>
  );
}

/** Everything the cashier (or owner) needs to judge a quote. */
export function QuoteDetail({ q }: { q: Quote }) {
  const changedGold = q.goldRate !== q.boardGold && q.items.some((i) => i.metal === 'Gold');
  const changedSilver = q.silverRate !== q.boardSilver && q.items.some((i) => i.metal === 'Silver');
  return (
    <>
      {q.status === 'rejected' && q.rejectReason && <Note kind="b"><b>Sent back:</b> {q.rejectReason}</Note>}
      {q.status === 'cancelled' && <Note kind="w"><b>Cancelled:</b> {q.cancelReason}</Note>}
      {!q.today && ['pending', 'approved'].includes(q.status) && <Note kind="w">This quote was priced on an earlier day. Send it back so it is priced at today’s rate.</Note>}
      <div className="q-top">
        <Photos q={q} />
        <div className="q-info">
          <KV rows={[['Seller', <b>{q.sellerName}</b>], ['Mobile', q.sellerPhone], [q.idType, q.idNumber], ['Address', q.sellerAddress || '–'], ['Priced by', `${q.createdBy} · ${dt(q.pricedAt)}`]]} />
          <ChecksPanel checks={q.checks} compact />
        </div>
      </div>
      <div className="scroll mt"><table className="t">
        <thead><tr><th>Item</th><th>Purity</th><th className="r">Gross g</th><th className="r">Less g</th><th className="r">Net g</th><th className="r">Touch</th><th className="r">Fine g</th><th className="r">Rate / g fine</th><th className="r">Value</th></tr></thead>
        <tbody>{q.items.map((i) => (
          <tr key={i.lineNo}><td><b>{i.description}</b></td><td>{i.purityLabel}</td><td className="r num">{g3(i.grossWt)}</td><td className="r num">{g3(i.lessWt)}</td><td className="r num">{g3(i.netWt)}</td>
            <td className="r num">{Number(i.touchPct).toFixed(2)}%</td><td className="r num">{g3(i.fineWt)}</td><td className="r num">{inr(i.rate)}</td><td className="r num"><b>{inr(i.value)}</b></td></tr>))}</tbody>
      </table></div>
      <div className="grid g2 mt" style={{ alignItems: 'start' }}>
        <div>
          {(changedGold || changedSilver) ? (
            <Note kind="w"><b>Buying rate changed by pricing.</b>{changedGold && <> Gold {inr(q.goldRate)} (board {inr(q.boardGold)}).</>}{changedSilver && <> Silver {inr(q.silverRate)} (board {inr(q.boardSilver)}).</>}<br />Reason: {q.priceNote}</Note>
          ) : <Note kind="o">Priced at the owner’s board buying rate.</Note>}
          {q.history.length > 0 && <><div className="sec-t mt">History</div><ul className="log">{q.history.map((h, i) => <li key={i}><b>{ACTIONS[h.action] || h.action}</b> · {h.user} · {dt(h.at)}{h.detail?.reason ? ` – ${h.detail.reason}` : ''}</li>)}</ul></>}
        </div>
        <div className="tot-box">
          <div className="tot-row"><span>Fine weight</span><span className="num">{g3(q.fineWt)} g</span></div>
          <div className="tot-row"><span>Gross value</span><span className="num">{inr(q.grossValue)}</span></div>
          <div className="tot-row"><span>Less charges</span><span className="num">– {inr(q.lessCharges)}</span></div>
          <div className="tot-row tot-grand"><span>Pay seller</span><span className="num">{inr(q.payable)}</span></div>
        </div>
      </div>
    </>
  );
}

export function useQuote(id: number | null, onFail: () => void) {
  const { toast } = useApp();
  const [q, setQ] = useState<Quote | null>(null);
  useEffect(() => {
    if (!id) return;
    setQ(null);
    api<Quote>(`/old-gold/quotes/${id}`).then(setQ).catch((e) => { toast(e.message, 'err'); onFail(); });
  }, [id]); // eslint-disable-line react-hooks/exhaustive-deps
  return q;
}

/** Pricing counter: my old gold quotes (sent back ones can be re-priced). Owner: all quotes. */
export function OldGoldQuotes() {
  const { user, toast, go, refreshBadges } = useApp();
  const [tab, setTab] = useState<'open' | 'rejected' | 'done'>('open');
  const { data, loading, reload } = useLoad(() => api<QuoteSummary[]>('/old-gold/quotes'), []);
  const [open, setOpen] = useState<number | null>(null);
  const [cancel, setCancel] = useState<QuoteSummary | null>(null);
  const [reason, setReason] = useState('');
  const [busy, setBusy] = useState(false);
  useEffect(() => { const t = setInterval(reload, 20000); return () => clearInterval(t); }, [reload]);
  const q = useQuote(open, () => setOpen(null));

  const all = data || [];
  const lists = { open: all.filter((x) => x.status === 'pending' || x.status === 'approved'), rejected: all.filter((x) => x.status === 'rejected'), done: all.filter((x) => x.status === 'paid' || x.status === 'cancelled') };
  const list = lists[tab];

  async function reprice(id: number) {
    try { startQuoteRevision(await api<Quote>(`/old-gold/quotes/${id}`)); go('ogbuy'); toast('Opened for re-pricing at today’s rate'); } catch (e: any) { toast(e.message, 'err'); }
  }
  async function doCancel() {
    if (!cancel) return;
    if (reason.trim().length < 3) return toast('Enter a reason', 'err');
    setBusy(true);
    try { await api(`/old-gold/quotes/${cancel.id}/cancel`, { method: 'POST', body: { reason } }); toast('Quote cancelled'); setCancel(null); setReason(''); reload(); refreshBadges(); }
    catch (e: any) { toast(e.message, 'err'); } finally { setBusy(false); }
  }

  return (
    <>
      {lists.rejected.length > 0 && <Note kind="b">{lists.rejected.length} old gold quote{lists.rejected.length > 1 ? 's were' : ' was'} sent back by the cashier. Open the “Sent back” tab to re-price.</Note>}
      <div className="row" style={{ marginBottom: 16 }}>
        <div className="tabs">
          <button className={`tab ${tab === 'open' ? 'on' : ''}`} onClick={() => setTab('open')}>With cashier ({lists.open.length})</button>
          <button className={`tab ${tab === 'rejected' ? 'on' : ''}`} onClick={() => setTab('rejected')}>Sent back ({lists.rejected.length})</button>
          <button className={`tab ${tab === 'done' ? 'on' : ''}`} onClick={() => setTab('done')}>Paid / cancelled</button>
        </div>
        <button className="btn sm pri right" onClick={() => go('ogbuy')}><Icon name="plus" />Buy old gold</button>
      </div>
      <div className="card">
        {loading && !data ? <Loading /> : !list.length ? <Empty icon="vouchers" text={tab === 'rejected' ? 'Nothing sent back.' : tab === 'open' ? 'No quotes waiting at the cashier.' : 'No paid or cancelled quotes yet.'} /> : list.map((x) => (
          <div className="qcard" key={x.id}>
            <div>
              <div className="row"><b style={{ fontSize: 16 }}>{x.sellerName}</b><Chip s={x.status} />{x.alerts > 0 && <span className="chip c-rejected"><Icon name="warn" />{x.alerts} alert{x.alerts > 1 ? 's' : ''}</span>}</div>
              <div className="meta"><span className="num">{x.quoteNo}</span><span className="num">{x.sellerPhone}</span><span>{x.itemCount} item{x.itemCount > 1 ? 's' : ''} · {g3(x.fineWt)} g fine</span>{user.role === 'admin' && <span>Priced by {x.createdBy}</span>}<span>{dt(x.pricedAt)}</span>{x.voucherNo && <span>Voucher {x.voucherNo}</span>}</div>
              {x.status === 'rejected' && x.rejectReason && <div className="small" style={{ color: 'var(--bad)', marginTop: 4 }}>Reason: {x.rejectReason}</div>}
            </div>
            <div className="row" style={{ justifyContent: 'flex-end', gap: 8 }}>
              <b className="amt num">{inr(x.payable)}</b>
              <button className="btn sm" onClick={() => setOpen(x.id)}><Icon name="eye" />View</button>
              {x.status === 'rejected' && (user.role === 'admin' || x.createdById === user.id) && <button className="btn sm gold" onClick={() => reprice(x.id)}><Icon name="edit" />Re-price</button>}
              {['pending', 'rejected'].includes(x.status) && (user.role === 'admin' || x.createdById === user.id) && <button className="btn sm bad" onClick={() => setCancel(x)}>Cancel</button>}
            </div>
          </div>
        ))}
      </div>
      {open && (
        <Modal wide title={q ? `${q.quoteNo} · ${q.sellerName}` : 'Loading…'} onClose={() => setOpen(null)} footer={<button className="btn" onClick={() => setOpen(null)}>Close</button>}>
          {!q ? <Loading /> : <QuoteDetail q={q} />}
        </Modal>
      )}
      {cancel && (
        <Modal title={`Cancel ${cancel.quoteNo}?`} onClose={() => setCancel(null)} footer={<><button className="btn" onClick={() => setCancel(null)}>Keep</button><Btn className="bad" busy={busy} onClick={doCancel}>Cancel quote</Btn></>}>
          <p style={{ marginTop: 0 }}>Use this when the seller leaves without selling. The quote stays in the records as cancelled.</p>
          <label className="f"><span>Reason *</span><input className="in" value={reason} onChange={(e) => setReason(e.target.value)} placeholder="e.g. Seller did not accept the price" autoFocus /></label>
        </Modal>
      )}
    </>
  );
}
