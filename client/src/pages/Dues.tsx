import { useEffect, useState } from 'react';
import { api, download, openPdf } from '../api';
import { dOnly, dt, inr, inr0, n, r2 } from '../lib/format';
import { Icon } from '../ui/Icon';
import { Btn, Empty, Loading, Modal, Note, useApp, useLoad } from '../ui/kit';
import { DuesWarning } from './Queue';

type Tab = 'approvals' | 'open' | 'overdue' | 'cleared' | 'all';
const MODES = ['Cash', 'UPI', 'Card', 'Bank transfer'] as const;

interface Due {
  billId: number; billNo: string; billDate: string; billType: string; customerName: string; customerPhone: string; grandTotal: number;
  creditAmount: number; received: number; balance: number; dueDate: string; daysOverdue: number; daysLeft: number | null; receipts: number;
  lastPaidAt: string | null; cashier: string; approvedBy: string | null;
}
interface Req {
  id: number; estimateId: number; estNo: string; billType: string; billTotal: number; paidNow: number; pending: number; dueDate: string; days: number;
  note: string; status: string; requestedAt: string; requestedBy: string; requestedById: number; decidedAt: string | null; decidedBy: string | null;
  decisionNote: string | null; closeNote: string | null; billNo: string | null; billId: number | null; customerName: string; customerPhone: string;
  customerDues: { openBalance: number; overdue: number; openBills: number } | null;
}

const REQ_LABEL: Record<string, [string, string]> = {
  pending: ['Waiting for admin', 'c-pending'], approved: ['Approved – to bill', 'c-approved'], rejected: ['Rejected', 'c-rejected'],
  used: ['Billed', 'c-billed'], cancelled: ['Cancelled', 'c-cancelled'],
};

export function DueWhen({ d }: { d: Pick<Due, 'balance' | 'dueDate' | 'daysOverdue' | 'daysLeft'> }) {
  if (d.balance <= 0) return <span className="chip c-billed">Fully paid</span>;
  if (d.daysOverdue > 0) return <span className="chip c-rejected">{d.daysOverdue} day{d.daysOverdue === 1 ? '' : 's'} overdue</span>;
  if (d.daysLeft === 0) return <span className="chip c-pending">Due today</span>;
  return <span className={`chip ${d.daysLeft != null && d.daysLeft <= 7 ? 'c-pending' : 'c-sold'}`}>Due in {d.daysLeft} day{d.daysLeft === 1 ? '' : 's'}</span>;
}

function reminderLink(d: Due, shopName: string) {
  const msg = `Dear ${d.customerName}, a balance of ${inr(d.balance)} is pending on bill ${d.billNo} dated ${dOnly(d.billDate)}${d.daysOverdue > 0 ? `, which was due on ${dOnly(d.dueDate)}` : `, due on ${dOnly(d.dueDate)}`}. Kindly pay at the shop. Thank you – ${shopName}`;
  return `https://wa.me/91${d.customerPhone}?text=${encodeURIComponent(msg)}`;
}

/** Take money paid later against a credit bill; prints a receipt. */
function Receive({ billId, onClose, onDone }: { billId: number; onClose: () => void; onDone: () => void }) {
  const { toast } = useApp();
  const [d, setD] = useState<any>(null);
  const [amt, setAmt] = useState<string[]>(['', '', '', '']);
  const [ref, setRef] = useState<string[]>(['', '', '', '']);
  const [note, setNote] = useState('');
  const [busy, setBusy] = useState(false);
  useEffect(() => { api<any>(`/dues/${billId}`).then(setD).catch((x) => { toast(x.message, 'err'); onClose(); }); }, [billId]); // eslint-disable-line react-hooks/exhaustive-deps
  if (!d) return <Modal title="Receive payment" onClose={onClose}><Loading /></Modal>;
  const vals = amt.map(n), paid = r2(vals.reduce((s, x) => s + x, 0)), left = r2(d.balance - paid);
  const cashLeft = r2(200000 - d.cashTaken - 0.01);
  const cashBlocked = d.cashTaken + vals[0] >= 200000;
  const ok = paid > 0 && left >= 0 && !cashBlocked && vals.every((x) => x >= 0);
  function fill(i: number) { const rest = r2(d.balance - vals.reduce((s, x, j) => (j === i ? s : s + x), 0)); setAmt((a) => a.map((x, j) => (j === i ? String(Math.max(0, rest)) : x))); }
  async function save() {
    const payments = MODES.map((m, i) => ({ mode: m, amount: vals[i], reference: ref[i].trim() })).filter((p) => p.amount > 0);
    const miss = payments.find((p) => p.mode !== 'Cash' && !p.reference);
    if (miss) return toast(`Enter the reference number for ${miss.mode}`, 'err');
    setBusy(true);
    try {
      const r = await api<{ receiptNo: string; receiptId: number; balance: number }>(`/dues/${billId}/receive`, { method: 'POST', body: { payments, note: note.trim() || undefined } });
      toast(`Receipt ${r.receiptNo} · ${r.balance > 0 ? `${inr(r.balance)} still pending` : 'bill fully paid'}`, 'ok');
      onDone();
      openPdf(`/dues/receipts/${r.receiptId}/pdf`).catch((x) => toast(x.message, 'err'));
    } catch (x: any) { toast(x.message, 'err'); } finally { setBusy(false); }
  }
  return (
    <Modal title={`Receive payment · ${d.billNo}`} onClose={onClose}
      footer={<><button className="btn" onClick={onClose}>Cancel</button><Btn className="pri" busy={busy} disabled={!ok} onClick={save}><Icon name="print" />Save &amp; print receipt</Btn></>}>
      <div className="due-head">
        <div><b>{d.customerName}</b><span className="num">{d.customerPhone} · bill {dOnly(d.billDate)}</span></div>
        <DueWhen d={d} />
      </div>
      <dl className="due-figs">
        <div><dt>Bill total</dt><dd className="num">{inr(d.grandTotal)}</dd></div>
        <div><dt>Pending at billing</dt><dd className="num">{inr(d.creditAmount)}</dd></div>
        <div><dt>Received later</dt><dd className="num">{inr(d.received)}</dd></div>
        <div className="hl"><dt>Balance now</dt><dd className="num">{inr(d.balance)}</dd></div>
      </dl>
      {MODES.map((m, i) => (
        <div className="pay-row" key={m}>
          <b>{m}</b>
          <input className="in r" inputMode="decimal" placeholder="0.00" value={amt[i]} onChange={(e) => setAmt((a) => a.map((x, j) => (j === i ? e.target.value : x)))} />
          {m === 'Cash' ? <span /> : <input className="in ref" placeholder={m === 'Card' ? 'Last 4 digits / approval no.' : 'Ref / UTR no.'} value={ref[i]} onChange={(e) => setRef((a) => a.map((x, j) => (j === i ? e.target.value : x)))} />}
          <button className="btn sm" onClick={() => fill(i)}>Balance</button>
        </div>
      ))}
      <div className={`balance ${left === 0 ? 'bal-ok' : left > 0 ? 'bal-no' : 'bal-no'}`}><span>{left === 0 && paid > 0 ? 'Bill will be fully paid' : left < 0 ? 'More than the balance' : 'Still pending after this'}</span><span className="num">{inr(Math.abs(left))}</span></div>
      {cashBlocked ? <Note kind="b">Cash for this sale would reach ₹2 lakh ({inr(d.cashTaken)} already taken in cash). Take the rest by UPI, card or bank transfer (Sec 269ST).</Note>
        : d.cashTaken > 0 && cashLeft < d.balance && <p className="small muted">Cash already taken for this sale: {inr(d.cashTaken)}. At most {inr(Math.max(0, cashLeft))} more can be taken in cash.</p>}
      <label className="f mt"><span>Note (optional)</span><input className="in" value={note} maxLength={200} onChange={(e) => setNote(e.target.value)} placeholder="e.g. Second instalment" /></label>
    </Modal>
  );
}

/** Everything about one credit bill: the approval, what was paid at billing, every receipt. */
function History({ billId, onClose }: { billId: number; onClose: () => void }) {
  const { toast } = useApp();
  const { data: d } = useLoad(() => api<any>(`/dues/${billId}`), [billId]);
  const pdf = (u: string) => openPdf(u).catch((x) => toast(x.message, 'err'));
  return (
    <Modal wide title={d ? `${d.billNo} · ${d.customerName}` : 'Loading…'} onClose={onClose}
      footer={<><button className="btn" onClick={() => pdf(`/bills/${billId}/pdf`)}><Icon name="print" />Bill PDF</button><button className="btn pri" onClick={onClose}>Close</button></>}>
      {!d ? <Loading /> : <>
        <dl className="due-figs">
          <div><dt>Bill total</dt><dd className="num">{inr(d.grandTotal)}</dd></div>
          <div><dt>Pending at billing</dt><dd className="num">{inr(d.creditAmount)}</dd></div>
          <div><dt>Received later</dt><dd className="num">{inr(d.received)}</dd></div>
          <div className="hl"><dt>Balance now</dt><dd className="num">{inr(d.balance)}</dd></div>
        </dl>
        <p className="row small"><DueWhen d={d} /><span className="muted">Due date {dOnly(d.dueDate)}</span></p>
        {d.request && (
          <div className="kv mt">
            <span>Asked by</span><span>{d.request.requestedBy} · {dt(d.request.requestedAt)} – “{d.request.note}”</span>
            <span>Approved by</span><span>{d.request.decidedBy || '–'}{d.request.decidedAt ? ` · ${dt(d.request.decidedAt)}` : ''}{d.request.decisionNote ? ` – “${d.request.decisionNote}”` : ''}</span>
            <span>Paid at billing</span><span>{d.paidAtBilling.length ? d.paidAtBilling.map((p: any) => `${p.mode} ${inr(p.amount)}`).join(' + ') : 'Nothing'}</span>
          </div>
        )}
        <div className="sec-t mt">Receipts</div>
        {!d.receipts.length ? <Empty icon="due" text="Nothing received after billing yet" /> : (
          <div className="scroll"><table className="t">
            <thead><tr><th>Receipt</th><th>Date</th><th>Paid by</th><th className="r">Received</th><th className="r">Balance after</th><th /></tr></thead>
            <tbody>{d.receipts.map((r: any) => (
              <tr key={r.id}><td className="num"><b>{r.receiptNo}</b>{r.note && <div className="small muted">{r.note}</div>}</td><td className="num">{dt(r.at)}<div className="small muted">{r.receivedBy}</div></td>
                <td className="small">{r.paidBy}</td><td className="r num"><b>{inr(r.amount)}</b></td><td className="r num">{inr(r.balanceAfter)}</td>
                <td className="r"><button className="btn sm" onClick={() => pdf(`/dues/receipts/${r.id}/pdf`)}><Icon name="print" />Receipt</button></td></tr>))}</tbody>
          </table></div>)}
      </>}
    </Modal>
  );
}

function Approvals({ onChange }: { onChange: () => void }) {
  const { toast, user } = useApp();
  const admin = user.role === 'admin';
  const { data, loading, reload } = useLoad(() => api<Req[]>('/credit-requests'), []);
  const [deciding, setDeciding] = useState<{ r: Req; approve: boolean } | null>(null);
  const [note, setNote] = useState('');
  const [busy, setBusy] = useState(false);
  useEffect(() => { const t = setInterval(reload, 20000); return () => clearInterval(t); }, [reload]);
  async function decide() {
    if (!deciding) return;
    if (!deciding.approve && note.trim().length < 3) return toast('Enter a reason for rejecting', 'err');
    setBusy(true);
    try {
      await api(`/credit-requests/${deciding.r.id}/${deciding.approve ? 'approve' : 'reject'}`, { method: 'POST', body: { note: note.trim() || undefined } });
      toast(deciding.approve ? 'Approved. The cashier can now bill it.' : 'Rejected', deciding.approve ? 'ok' : '');
      setDeciding(null); reload(); onChange();
    } catch (x: any) { toast(x.message, 'err'); } finally { setBusy(false); }
  }
  async function cancel(r: Req) {
    try { await api(`/credit-requests/${r.id}/cancel`, { method: 'POST', body: {} }); toast('Request cancelled', 'ok'); reload(); onChange(); } catch (x: any) { toast(x.message, 'err'); }
  }
  if (loading && !data) return <Loading />;
  const waiting = (data || []).filter((r) => r.status === 'pending');
  const others = (data || []).filter((r) => r.status !== 'pending');
  return (
    <>
      <div className="card">
        <div className="card-h"><h3>Waiting for approval</h3><span className="small muted">{admin ? 'Cashier asked to keep part of a bill pending' : 'Sent to the admin'}</span></div>
        {!waiting.length ? <Empty icon="shield" text="No pending-amount requests waiting" /> : waiting.map((r) => (
          <div className="qcard" key={r.id}>
            <div>
              <div className="row"><b style={{ fontSize: 15 }}>{r.customerName}</b><span className="num small muted">{r.customerPhone}</span><span className={`chip ${r.billType === 'non_gst' ? 'c-nongst' : 'c-gst'}`}>{r.billType === 'non_gst' ? 'Non-GST' : 'GST'}</span></div>
              <dl className="due-figs compact">
                <div><dt>Bill</dt><dd className="num">{inr(r.billTotal)}</dd></div>
                <div><dt>Paid now</dt><dd className="num">{inr(r.paidNow)}</dd></div>
                <div className="hl"><dt>Pending</dt><dd className="num">{inr(r.pending)}</dd></div>
                <div><dt>Due</dt><dd className="num">{dOnly(r.dueDate)}<small> ({r.days} days)</small></dd></div>
              </dl>
              <div className="meta"><span className="num">{r.estNo}</span><span>Asked by {r.requestedBy} · {dt(r.requestedAt)}</span></div>
              <div className="small" style={{ marginTop: 4 }}>“{r.note}”</div>
              <DuesWarning d={r.customerDues} />
            </div>
            <div className="row" style={{ justifyContent: 'flex-end' }}>
              {admin && r.requestedById !== user.id ? <>
                <button className="btn bad" onClick={() => { setDeciding({ r, approve: false }); setNote(''); }}><Icon name="x" />Reject</button>
                <button className="btn ok" onClick={() => { setDeciding({ r, approve: true }); setNote(''); }}><Icon name="check" />Approve</button>
              </> : <>{admin && <span className="small muted">Another admin must approve</span>}{(r.requestedById === user.id || admin) && <button className="btn sm" onClick={() => cancel(r)}>Cancel request</button>}</>}
            </div>
          </div>
        ))}
      </div>
      <div className="card mt"><div className="card-h"><h3>Recent requests</h3></div>
        {!others.length ? <Empty icon="list" text="No earlier requests" /> : (
          <div className="scroll"><table className="t">
            <thead><tr><th>Customer</th><th>Status</th><th className="r">Pending</th><th>Due</th><th>Asked</th><th>Decided</th></tr></thead>
            <tbody>{others.slice(0, 50).map((r) => (
              <tr key={r.id}>
                <td><b>{r.customerName}</b><div className="small muted num">{r.estNo}{r.billNo ? ` → ${r.billNo}` : ''}</div></td>
                <td><span className={`chip ${REQ_LABEL[r.status][1]}`}>{REQ_LABEL[r.status][0]}</span>{r.closeNote && r.status === 'cancelled' && <div className="small muted">{r.closeNote}</div>}</td>
                <td className="r num">{inr(r.pending)}<div className="small muted">of {inr(r.billTotal)}</div></td>
                <td className="num">{dOnly(r.dueDate)}</td>
                <td className="small">{r.requestedBy}<div className="muted">“{r.note}”</div></td>
                <td className="small">{r.decidedBy ? <>{r.decidedBy}{r.decisionNote && <div className="muted">“{r.decisionNote}”</div>}</> : '–'}
                  {r.status === 'approved' && (r.requestedById === user.id || admin) && <div><button className="linkbtn" onClick={() => cancel(r)}>Cancel approval</button></div>}</td>
              </tr>))}</tbody>
          </table></div>)}
      </div>
      {deciding && (
        <Modal title={`${deciding.approve ? 'Approve' : 'Reject'} pending amount · ${deciding.r.customerName}`} onClose={() => setDeciding(null)}
          footer={<><button className="btn" onClick={() => setDeciding(null)}>Back</button><Btn className={deciding.approve ? 'ok' : 'bad'} busy={busy} onClick={decide}>{deciding.approve ? `Approve ${inr(deciding.r.pending)} pending` : 'Reject'}</Btn></>}>
          <p style={{ marginTop: 0 }}>{inr(deciding.r.paidNow)} now, <b>{inr(deciding.r.pending)}</b> to be paid by <b>{dOnly(deciding.r.dueDate)}</b> on a {deciding.r.billType === 'gst' ? 'GST' : 'Non-GST'} bill of {inr(deciding.r.billTotal)}.</p>
          <DuesWarning d={deciding.r.customerDues} />
          <label className="f"><span>{deciding.approve ? 'Note for the cashier (optional)' : 'Reason *'}</span><input className="in" value={note} maxLength={300} onChange={(e) => setNote(e.target.value)} autoFocus /></label>
        </Modal>
      )}
    </>
  );
}

export function Dues() {
  const { user, meta, toast, refreshBadges } = useApp();
  const [tab, setTab] = useState<Tab>(user.role === 'admin' ? 'approvals' : 'open');
  const [q, setQ] = useState('');
  const { data: sum, reload: reloadSum } = useLoad(() => api<any>('/dues/summary'), []);
  const filter = tab === 'approvals' ? 'open' : tab;
  const { data, loading, reload } = useLoad(() => (tab === 'approvals' ? Promise.resolve([] as Due[]) : api<Due[]>(`/dues?filter=${filter}${q.trim() ? `&q=${encodeURIComponent(q.trim())}` : ''}`)), [tab, q]);
  const [receive, setReceive] = useState<number | null>(null);
  const [history, setHistory] = useState<number | null>(null);
  const changed = () => { reload(); reloadSum(); refreshBadges(); };
  useEffect(() => { if (sum && user.role === 'admin' && tab === 'approvals' && sum.waitingApproval === 0 && sum.openBills > 0) setTab('open'); }, [sum?.waitingApproval]); // eslint-disable-line react-hooks/exhaustive-deps
  const tabs: [Tab, string][] = [['approvals', `Approvals${sum?.waitingApproval ? ` (${sum.waitingApproval})` : ''}`], ['open', `Pending${sum ? ` (${sum.openBills})` : ''}`], ['overdue', `Overdue${sum?.overdueBills ? ` (${sum.overdueBills})` : ''}`], ['cleared', 'Fully paid'], ['all', 'All']];
  return (
    <>
      {sum && (
        <div className="grid g4">
          <div className="card kpi hl"><span>Pending dues</span><b className="num">{inr0(sum.outstanding)}</b><small>{sum.openBills} bill{sum.openBills === 1 ? '' : 's'}</small></div>
          <div className="card kpi"><span>Overdue</span><b className="num" style={{ color: sum.overdue > 0 ? 'var(--bad)' : undefined }}>{inr0(sum.overdue)}</b><small>{sum.overdueBills} bill{sum.overdueBills === 1 ? '' : 's'} past the due date</small></div>
          <div className="card kpi"><span>Due in 7 days</span><b className="num">{inr0(sum.dueThisWeek)}</b><small>remind these customers</small></div>
          <div className="card kpi"><span>Received today</span><b className="num">{inr0(sum.receivedToday)}</b><small>against earlier bills</small></div>
        </div>
      )}
      <div className="row mt" style={{ marginBottom: 12 }}>
        <div className="tabs">{tabs.map(([k, l]) => <button key={k} className={`tab ${tab === k ? 'on' : ''}`} onClick={() => setTab(k)}>{l}</button>)}</div>
      </div>
      {tab === 'approvals' ? <Approvals onChange={changed} /> : (
        <>
          <div className="filters" style={{ marginBottom: 12 }}>
            <input className="in" style={{ minWidth: 240 }} value={q} onChange={(e) => setQ(e.target.value)} placeholder="Search bill no., name or mobile" />
            <button className="btn sm" onClick={() => download(`/dues/export?filter=${filter}`).catch((x) => toast(x.message, 'err'))}><Icon name="dl" />CSV</button>
          </div>
          <div className="card">
            {loading && !data ? <Loading /> : !data?.length ? <Empty icon="due" text={tab === 'overdue' ? 'Nothing overdue' : tab === 'cleared' ? 'No fully paid credit bills yet' : 'No pending dues. Credit bills appear here after the admin approves a pending amount.'} /> : (
              <div className="scroll"><table className="t">
                <thead><tr><th>Bill</th><th>Customer</th><th className="r">Bill total</th><th className="r">Received</th><th className="r">Balance</th><th>Due</th><th /></tr></thead>
                <tbody>{data.map((d) => (
                  <tr key={d.billId}>
                    <td className="num"><b>{d.billNo}</b><div className="small muted">{dOnly(d.billDate)}</div></td>
                    <td><b>{d.customerName}</b><div className="small muted num">{d.customerPhone}</div></td>
                    <td className="r num">{inr(d.grandTotal)}<div className="small muted">{inr(d.creditAmount)} on credit</div></td>
                    <td className="r num">{inr(r2(d.grandTotal - d.balance))}{d.receipts > 0 && <div className="small muted">{d.receipts} receipt{d.receipts === 1 ? '' : 's'}</div>}</td>
                    <td className="r num"><b style={{ color: d.daysOverdue > 0 ? 'var(--bad)' : d.balance > 0 ? 'var(--gold-d)' : 'var(--ok)' }}>{inr(d.balance)}</b></td>
                    <td><DueWhen d={d} /><div className="small muted num">{dOnly(d.dueDate)}</div></td>
                    <td className="r" style={{ whiteSpace: 'nowrap' }}>
                      {d.balance > 0 && <a className="btn sm" href={reminderLink(d, meta.settings?.shopName || 'Kanaga Jewellers')} target="_blank" rel="noopener noreferrer" title="Send a WhatsApp reminder"><Icon name="wa" />Remind</a>}{' '}
                      <button className="btn sm" onClick={() => setHistory(d.billId)}><Icon name="eye" />History</button>{' '}
                      {d.balance > 0 && <button className="btn sm pri" onClick={() => setReceive(d.billId)}><Icon name="cashier" />Receive</button>}
                    </td>
                  </tr>))}</tbody>
              </table></div>)}
          </div>
        </>
      )}
      {receive && <Receive billId={receive} onClose={() => setReceive(null)} onDone={() => { setReceive(null); changed(); }} />}
      {history && <History billId={history} onClose={() => setHistory(null)} />}
    </>
  );
}
