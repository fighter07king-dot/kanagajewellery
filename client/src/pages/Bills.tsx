import { useEffect, useState } from 'react';
import { api, download, openPdf } from '../api';
import { dOnly, dt, g3, inr, inr0, localDate } from '../lib/format';
import type { Bill } from '../lib/types';
import { Icon } from '../ui/Icon';
import { Empty, KV, LinesTable, Loading, Modal, Note, TotalsBox, useApp, useLoad } from '../ui/kit';

export function Filters({ q, setQ, from, setFrom, to, setTo, placeholder }: { q: string; setQ: (v: string) => void; from: string; setFrom: (v: string) => void; to: string; setTo: (v: string) => void; placeholder: string }) {
  return (
    <div className="filters">
      <input className="in" placeholder={placeholder} value={q} onChange={(e) => setQ(e.target.value)} style={{ width: 260 }} />
      <input className="in" type="date" value={from} onChange={(e) => setFrom(e.target.value)} aria-label="From date" />
      <span className="muted">to</span>
      <input className="in" type="date" value={to} onChange={(e) => setTo(e.target.value)} aria-label="To date" />
    </div>
  );
}

export function useDebounced(v: string, ms = 300) {
  const [d, setD] = useState(v);
  useEffect(() => { const t = setTimeout(() => setD(v), ms); return () => clearTimeout(t); }, [v, ms]);
  return d;
}

export function Bills() {
  const { user, toast } = useApp();
  const [q, setQ] = useState(''); const [from, setFrom] = useState(''); const [to, setTo] = useState(''); const [type, setType] = useState('');
  const dq = useDebounced(q);
  const qs = new URLSearchParams({ ...(dq ? { q: dq } : {}), ...(from ? { from } : {}), ...(to ? { to } : {}), ...(type ? { type } : {}) }).toString();
  const { data, loading } = useLoad(() => api<any[]>(`/bills${qs ? `?${qs}` : ''}`), [qs]);
  const [open, setOpen] = useState<Bill | null>(null);
  const total = (data || []).reduce((s, b) => s + b.grandTotal, 0);

  async function view(id: number) { try { setOpen(await api<Bill>(`/bills/${id}`)); } catch (e: any) { toast(e.message, 'err'); } }
  const print = (id: number) => openPdf(`/bills/${id}/pdf`).catch((e) => toast(e.message, 'err'));
  async function exportCsv() {
    const f = from || localDate(new Date(Date.now() - 30 * 864e5)), t = to || localDate();
    try { await download(`/reports/export?kind=bills&from=${f}&to=${t}`, `sales-bills-${f}-to-${t}.csv`); } catch (e: any) { toast(e.message, 'err'); }
  }

  return (
    <>
      <div className="card">
        <div className="card-h">
          <Filters {...{ q, setQ, from, setFrom, to, setTo }} placeholder="Search bill no., name or mobile" />
          <select className="in" style={{ height: 40, width: 'auto' }} value={type} onChange={(e) => setType(e.target.value)} aria-label="Bill type"><option value="">GST + Non-GST</option><option value="gst">GST bills</option><option value="non_gst">Non-GST bills</option></select>
          <div className="sp"><span className="muted small" style={{ alignSelf: 'center' }}>{data?.length ?? 0} bills · <b className="num" style={{ color: 'var(--ink)' }}>{inr0(total)}</b></span>
            {user.role === 'admin' && <button className="btn sm" onClick={exportCsv}><Icon name="dl" />Export CSV</button>}</div>
        </div>
        {loading && !data ? <Loading /> : !data?.length ? <Empty text="No bills match" /> : (
          <div className="scroll"><table className="t">
            <thead><tr><th>Bill no.</th><th>Date</th><th>Customer</th><th className="r">Net wt</th><th>Paid by</th><th className="r">Amount</th><th /></tr></thead>
            <tbody>{data.map((b) => (
              <tr key={b.id}>
                <td className="num"><b>{b.billNo}</b><div><span className={`chip ${b.billType === 'non_gst' ? 'c-nongst' : 'c-gst'}`}>{b.billType === 'non_gst' ? 'Non-GST' : 'GST'}</span> <span className="lock"><Icon name="lock" />Locked</span></div></td>
                <td className="num">{dt(b.createdAt)}</td>
                <td>{b.customerName}<div className="small muted">{b.customerPhone}</div></td>
                <td className="r num">{g3(b.netWt)} g</td>
                <td className="small">{b.paidBy}</td>
                <td className="r num"><b>{inr(b.grandTotal)}</b>{b.creditAmount > 0 && (b.balance > 0 ? <div><span className="chip c-pending">{inr(b.balance)} pending</span></div> : <div><span className="chip c-billed">Credit cleared</span></div>)}</td>
                <td className="r" style={{ whiteSpace: 'nowrap' }}><button className="btn sm" onClick={() => view(b.id)}><Icon name="eye" />View</button> <button className="btn sm" onClick={() => print(b.id)}><Icon name="print" />Print</button></td>
              </tr>))}</tbody>
          </table></div>
        )}
      </div>
      {open && (
        <Modal wide title={`${open.billType === 'non_gst' ? 'Non-GST bill' : 'GST bill'} ${open.billNo}`} onClose={() => setOpen(null)} footer={<><button className="btn" onClick={() => setOpen(null)}>Close</button><button className="btn pri" onClick={() => print(open.id)}><Icon name="print" />{open.printCount ? 'Print duplicate' : 'Print original'}</button></>}>
          {open.sealOk ? <Note kind="o"><b>Locked bill.</b> Seal {open.seal.slice(0, 12)} verified – amounts are exactly as billed. Printed {open.printCount} time{open.printCount === 1 ? '' : 's'}.</Note>
            : <Note kind="b"><b>Warning:</b> this bill’s stored data does not match its seal. It may have been altered outside the software.</Note>}
          <div className="grid g2" style={{ marginBottom: 16 }}>
            <KV rows={[['Customer', <b>{open.customerName}</b>], ['Mobile', open.customerPhone], ['Address', open.customerAddress || '–'], ['PAN', open.customerPan || '–']]} />
            <KV rows={[['Date', dt(open.createdAt)], ['Estimate', open.estNo], ['Priced by', open.pricedBy], ['Approved by', open.approvedBy], ['Cashier', open.cashier]]} />
          </div>
          <LinesTable items={open.items} />
          <div className="grid g2" style={{ marginTop: 16, alignItems: 'start' }}>
            <div><div className="sec-t">{open.creditAmount > 0 ? 'Paid at billing' : 'Payment received'}</div>{!open.payments.length && <div className="tot-row"><span>Nothing paid at billing</span><b>–</b></div>}{open.payments.map((p, i) => <div className="tot-row" key={i}><span>{p.mode}{p.reference ? ` · ${p.reference}` : ''}</span><b className="num">{inr(p.amount)}</b></div>)}
              {open.creditAmount > 0 && <>
                <div className="tot-row"><span>Pending at billing{open.creditApprovedBy ? ` (approved by ${open.creditApprovedBy})` : ''}</span><b className="num">{inr(open.creditAmount)}</b></div>
                {open.receipts.map((r) => <div className="tot-row" key={r.id}><span>{r.receiptNo} · {dt(r.at)}</span><b className="num">{inr(r.amount)}</b></div>)}
                <div className={`balance ${open.balance > 0 ? 'bal-no' : 'bal-ok'}`}><span>{open.balance > 0 ? `Balance due by ${dOnly(open.dueDate!)}` : 'Credit fully paid'}</span><span className="num">{inr(open.balance)}</span></div>
              </>}</div>
            <TotalsBox t={open} nonGst={open.billType === 'non_gst'} />
          </div>
        </Modal>
      )}
    </>
  );
}
