import { useEffect, useState } from 'react';
import { api } from '../api';
import { dt, g3, inr, n, r2, totals } from '../lib/format';
import type { Estimate, EstimateSummary } from '../lib/types';
import { Icon } from '../ui/Icon';
import { Btn, Empty, KV, Loading, Modal, Note, TotalsBox, useApp, useLoad } from '../ui/kit';

type SwitchKey = 'approveNonGstDiscount' | 'approveDiscount' | 'approveTagCharges';

/** Owner's switches: does a discount from a pricing employee, or a charge lowered below the tag, need approval? */
export function ApprovalSwitches({ compact }: { compact?: boolean }) {
  const { meta, toast, refreshMeta } = useApp();
  const [busy, setBusy] = useState(false);
  const s = meta.settings;
  async function set(k: SwitchKey, v: boolean) {
    setBusy(true);
    try {
      await api('/settings/approvals', { method: 'PUT', body: { approveNonGstDiscount: s.approveNonGstDiscount, approveDiscount: s.approveDiscount, approveTagCharges: s.approveTagCharges, [k]: v } });
      await refreshMeta();
      toast(v ? 'Approval switched on' : 'Approval switched off – these go straight to the cashier', 'ok');
    } catch (e: any) { toast(e.message, 'err'); } finally { setBusy(false); }
  }
  const Row = ({ k, title, hint }: { k: SwitchKey; title: string; hint: string }) => (
    <label className="switch-row">
      <span><b>{title}</b>{!compact && <small>{hint}</small>}</span>
      <span className={`switch ${s[k] ? 'on' : ''}`}><input type="checkbox" role="switch" checked={!!s[k]} disabled={busy} onChange={(e) => set(k, e.target.checked)} /><i /></span>
    </label>
  );
  return (
    <div className="switches">
      <Row k="approveNonGstDiscount" title="Non-GST discount needs my approval" hint="On: a Non-GST discount or round-off given by a pricing employee waits here before it reaches the cashier. Off: it goes straight to the cashier." />
      <Row k="approveDiscount" title="Discount on GST bills also needs my approval" hint="On: the normal discount or round-off (for both bills) also waits for you." />
      <Row k="approveTagCharges" title="Lowering VA, making or stone below the tag needs my approval" hint="On: if a pricing employee lowers the VA %, making charge or stone value set on a piece's tag, the estimate waits here. That is a discount too." />
    </div>
  );
}

/** What a pricing employee lowered below the piece's tag: "VA 12% → 8%", "making ₹450 → ₹300". */
export function loweredParts(i: { tagVaPct?: number | null; tagMaking?: number | null; tagStone?: number | null; vaPct: number; making: number; stoneAmount: number }) {
  const out: string[] = [];
  if (i.tagVaPct != null && r2(Number(i.vaPct)) < r2(Number(i.tagVaPct))) out.push(`VA ${Number(i.tagVaPct)}% → ${Number(i.vaPct)}%`);
  if (i.tagMaking != null && r2(Number(i.making)) < r2(Number(i.tagMaking))) out.push(`making ${inr(Number(i.tagMaking))} → ${inr(Number(i.making))}`);
  if (i.tagStone != null && r2(Number(i.stoneAmount)) < r2(Number(i.tagStone))) out.push(`stone ${inr(Number(i.tagStone))} → ${inr(Number(i.stoneAmount))}`);
  return out;
}

/** Owner reviews special rates and discounts asked for by pricing staff: approve, change them, or send back. */
function RateReview({ id, onClose, onDone }: { id: number; onClose: () => void; onDone: () => void }) {
  const { toast } = useApp();
  const [e, setE] = useState<Estimate | null>(null);
  const [rates, setRates] = useState<Record<number, string>>({});
  const [disc, setDisc] = useState('');
  const [ng, setNg] = useState('');
  const [rejecting, setRejecting] = useState(false);
  const [reason, setReason] = useState('');
  const [busy, setBusy] = useState(false);
  useEffect(() => {
    api<Estimate>(`/estimates/${id}`).then((x) => {
      setE(x); setRates(Object.fromEntries(x.items.map((i) => [i.lineNo, String(i.rate)])));
      setDisc(Number(x.discount) ? String(Number(x.discount)) : ''); setNg(Number(x.nonGstDiscount) ? String(Number(x.nonGstDiscount)) : '');
    })
      .catch((x) => { toast(x.message, 'err'); onClose(); });
  }, [id]); // eslint-disable-line react-hooks/exhaustive-deps

  if (!e) return <Modal wide title="Loading…" onClose={onClose}><Loading /></Modal>;

  // Live preview with the owner's rates (the server recalculates the same way).
  const lines = e.items.map((i) => {
    const rate = n(rates[i.lineNo]);
    const metal = r2(i.netWt * rate), va = r2(metal * i.vaPct / 100);
    return { ...i, newRate: rate, amount: r2(metal + va + i.making + i.stoneAmount), atBoard: r2(r2(i.netWt * (i.boardRate ?? i.rate)) * (1 + i.vaPct / 100)) };
  });
  const t = totals(lines.map((l) => l.amount), n(disc), e.gstPct, lines.map((l) => l.netWt));
  const changed = e.items.filter((i) => r2(n(rates[i.lineNo])) !== r2(i.rate));
  const discChanged = r2(n(disc)) !== r2(Number(e.discount)), ngChanged = r2(n(ng)) !== r2(Number(e.nonGstDiscount));
  const nonGst = Math.round(Math.max(t.taxable - n(ng), 0));
  const ngBad = n(ng) < 0 || (n(ng) > 0 && n(ng) >= t.taxable);
  const special = e.items.some((i) => r2(i.rate) !== r2(i.boardRate ?? i.rate));
  const lowered = e.items.map((i) => ({ i, parts: loweredParts(i) })).filter((x) => x.parts.length);
  const lostVsBoard = lines.reduce((s, l) => s + (r2(l.netWt * (l.boardRate ?? l.newRate)) - r2(l.netWt * l.newRate)), 0);

  async function decide(approve: boolean) {
    if (!approve && !rejecting) { setRejecting(true); return; }
    if (!approve && reason.trim().length < 3) return toast('Enter a reason for sending it back', 'err');
    const bad = lines.find((l) => !l.newRate || l.newRate <= 0);
    if (approve && bad) return toast(`Item ${bad.lineNo}: enter a valid rate`, 'err');
    if (approve && ngBad) return toast('Non-GST discount must be less than the amount after discount', 'err');
    setBusy(true);
    try {
      await api(`/estimates/${id}/rate-decision`, {
        method: 'POST',
        body: approve ? {
          approve: true, rates: changed.map((i) => ({ lineNo: i.lineNo, rate: n(rates[i.lineNo]) })),
          ...(discChanged ? { discount: n(disc) } : {}), ...(ngChanged ? { nonGstDiscount: n(ng) } : {}),
        } : { approve: false, reason },
      });
      toast(approve ? `Approved – ${e!.estNo} sent to the cashier` : 'Sent back to the pricing employee', approve ? 'ok' : '');
      onDone();
    } catch (x: any) { toast(x.message, 'err'); } finally { setBusy(false); }
  }

  return (
    <Modal wide title={`Owner approval · ${e.estNo}`} onClose={onClose} footer={<>
      <Btn className="bad" busy={busy && rejecting} onClick={() => decide(false)}><Icon name="x" />{rejecting ? 'Confirm send back' : 'Send back'}</Btn>
      <Btn className="ok" busy={busy && !rejecting} onClick={() => decide(true)}><Icon name="check" />{changed.length || discChanged || ngChanged ? 'Approve with my changes' : 'Approve'}</Btn>
    </>}>
      <div className="grid g2" style={{ marginBottom: 14 }}>
        <KV rows={[['Customer', <b>{e.customerName}</b>], ['Mobile', e.customerPhone], ['Priced by', `${e.createdBy} · ${dt(e.createdAt)}`]]} />
        <KV rows={[['Estimate', <b>{e.estNo}</b>], ['Board rates from', dt(e.ratesSetAt)], ['Revision', String(e.revision)]]} />
      </div>
      {e.rateNote && <Note kind="i"><b>Reason given:</b> {e.rateNote}</Note>}
      {lowered.length > 0 && <Note kind="w"><b>Below the tag:</b> {lowered.map(({ i, parts }) => `${i.tag || `Item ${i.lineNo}`} – ${parts.join(', ')}`).join('; ')}. Send it back if the tag charges must stay.</Note>}
      <div className="scroll"><table className="t edit no-x">
        <thead><tr><th>Item</th><th>Purity</th><th className="r">Net g</th><th className="r">Board rate</th><th className="r">Asked</th><th className="r" style={{ minWidth: 120 }}>Your rate</th><th className="r">Line amount</th></tr></thead>
        <tbody>{lines.map((l) => {
          const diff = r2(l.newRate - (l.boardRate ?? l.newRate));
          return (
            <tr key={l.lineNo} className={diff !== 0 ? 'is-special' : ''}>
              <td><b>{l.description}</b>{l.tag && <div className="small muted">{l.tag}</div>}</td>
              <td className="calc">{l.purityLabel}</td>
              <td className="calc r num">{g3(l.netWt)}</td>
              <td className="calc r num">{inr(l.boardRate ?? l.rate)}</td>
              <td className="calc r num">{inr(l.rate)}</td>
              <td><input className={`in r ${diff !== 0 ? 'rate-in' : ''}`} inputMode="decimal" value={rates[l.lineNo] ?? ''} aria-label={`Your rate for item ${l.lineNo}`} onChange={(x) => setRates((rs) => ({ ...rs, [l.lineNo]: x.target.value }))} />
                <div className={diff < 0 ? 'diff-down small' : diff > 0 ? 'diff-up small' : 'small muted'} style={{ textAlign: 'right' }}>{diff === 0 ? 'Board rate' : `${diff > 0 ? '+' : '–'}${inr(Math.abs(diff))}/g vs board`}</div></td>
              <td className="calc r num"><b>{inr(l.amount)}</b></td>
            </tr>);
        })}</tbody>
      </table></div>
      <div className="grid g2" style={{ marginTop: 14, alignItems: 'start' }}>
        <div>
          {special && (lostVsBoard > 0 ? <Note kind="w">Metal value is <b>{inr(lostVsBoard)}</b> below the board rate with these rates.</Note>
            : lostVsBoard < 0 ? <Note kind="o">Metal value is {inr(-lostVsBoard)} above the board rate.</Note> : <Note kind="o">All items are at the board rate.</Note>)}
          <div className="ng-box" style={{ marginTop: 0 }}>
            <div className="ng-h"><b>Discounts asked</b><span className="small muted">Change them before approving if needed</span></div>
            <div className="grid g2" style={{ gap: '0 12px' }}>
              <label className="f"><span>Discount – both bills (₹)</span><input className={`in r ${discChanged ? 'rate-in' : ''}`} inputMode="decimal" value={disc} placeholder="0" onChange={(x) => setDisc(x.target.value)} />
                {Number(e.discount) > 0 && <span className="small muted">Asked {inr(e.discount)}</span>}</label>
              <label className="f"><span>Non-GST extra discount (₹)</span><input className={`in r ${ngChanged ? 'rate-in' : ''} ${ngBad ? 'bad' : ''}`} inputMode="decimal" value={ng} placeholder="0" onChange={(x) => setNg(x.target.value)} />
                {Number(e.nonGstDiscount) > 0 && <span className="small muted">Asked {inr(e.nonGstDiscount)}</span>}</label>
            </div>
            <div className="tot-row tot-grand"><span>Non-GST bill total</span><span className="num">{inr(nonGst)}</span></div>
          </div>
          {(changed.length > 0 || discChanged || ngChanged) && <p className="small muted">Totals already include your changes.</p>}
          {rejecting && <label className="f mt"><span>Reason for sending back *</span><textarea className="in" rows={2} value={reason} onChange={(x) => setReason(x.target.value)} placeholder="e.g. Maximum discount is ₹50/g" autoFocus /></label>}
        </div>
        <TotalsBox t={t} />
      </div>
    </Modal>
  );
}

export function Approvals() {
  const { refreshBadges } = useApp();
  const { data, loading, reload } = useLoad(() => api<EstimateSummary[]>('/estimates?status=rate_review'), []);
  const [open, setOpen] = useState<number | null>(null);
  useEffect(() => { const t = setInterval(reload, 15000); return () => clearInterval(t); }, [reload]);

  return (
    <>
      <div className="card"><div className="card-b"><ApprovalSwitches /></div></div>
      <Note kind="i">When a pricing employee gives a rate different from your morning board rate, a discount or round-off, or lowers the VA, making or stone value set on a tag, the estimate waits here (as set by the switches above). Approve it, change it, or send it back. Approved estimates go to the cashier.</Note>
      <div className="card">
        {loading && !data ? <Loading /> : !data?.length ? <Empty icon="rates" text="Nothing waiting for your approval." /> : data.map((e) => (
          <div className="qcard" key={e.id}>
            <div>
              <div className="row"><b style={{ fontSize: 16 }}>{e.customerName}</b>
                {e.specialRate && <span className="chip c-rate_review">Special rate</span>}
                {e.tagLowered && <span className="chip c-rate_review">Below tag charges</span>}
                {e.nonGstDiscount > 0 && <span className="chip c-rate_review">Non-GST discount {inr(e.nonGstDiscount)}</span>}
                {e.discount > 0 && <span className="chip c-rate_review">Discount {inr(e.discount)}</span>}</div>
              <div className="meta"><span className="num">{e.estNo}</span><span>{e.itemCount} item{e.itemCount > 1 ? 's' : ''} · {g3(e.netWt)} g</span><span>Priced by {e.createdBy} · {dt(e.createdAt)}</span></div>
              {e.rateNote && <div className="small" style={{ marginTop: 4 }}>“{e.rateNote}”</div>}
            </div>
            <div className="row" style={{ justifyContent: 'flex-end', gap: 12 }}>
              <b className="amt num">{inr(e.grandTotal)}</b>
              <button className="btn pri" onClick={() => setOpen(e.id)}>Review</button>
            </div>
          </div>
        ))}
      </div>
      {open && <RateReview id={open} onClose={() => setOpen(null)} onDone={() => { setOpen(null); reload(); refreshBadges(); }} />}
    </>
  );
}
