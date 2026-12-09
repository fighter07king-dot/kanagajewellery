import { useState } from 'react';
import { api, download } from '../api';
import { dt, inr, localDate } from '../lib/format';
import type { Estimate, EstimateSummary } from '../lib/types';
import { Icon } from '../ui/Icon';
import { Chip, Empty, KV, LinesTable, Loading, Modal, Note, TotalsBox, useApp, useLoad } from '../ui/kit';
import { startRevision } from './EstimateForm';

const ACTION: Record<string, string> = {
  'estimate.create': 'Priced and sent to cashier', 'estimate.revise': 'Revised and resent', 'estimate.approve': 'Approved – price locked',
  'estimate.reject': 'Sent back by cashier', 'bill.create': 'Billed', 'estimate.rate_approve': 'Owner approved special rate',
  'estimate.rate_changed': 'Owner changed and approved the rate', 'estimate.rate_reject': 'Owner sent back the rate',
};

export function EstimateDetail({ e }: { e: Estimate }) {
  const sp = e.items.some((i) => i.boardRate != null && Number(i.rate) !== Number(i.boardRate));
  return (
    <>
      <div className="grid g2" style={{ marginBottom: 16 }}>
        <KV rows={[['Customer', <b>{e.customerName}</b>], ['Mobile', e.customerPhone], ...(e.customerAddress ? [['Address', e.customerAddress] as [string, string]] : []), ...(e.customerPan ? [['PAN', e.customerPan] as [string, string]] : [])]} />
        <KV rows={[['Estimate', <b>{e.estNo}</b>], ['Status', <Chip s={e.status} />], ['Priced by', `${e.createdBy} · ${dt(e.createdAt)}`], ['Rates from', dt(e.ratesSetAt)], ...(e.billNo ? [['Bill no.', <b>{e.billNo}</b>] as [string, any]] : [])]} />
      </div>
      {e.status === 'rejected' && <Note kind="b"><b>Sent back by {e.decidedBy}:</b> {e.rejectReason}</Note>}
      {e.status === 'rate_review' && <Note kind="w"><b>Waiting for the owner</b> to approve the {[sp ? 'special rate' : '', e.nonGstDiscount > 0 ? 'Non-GST discount' : '', !sp && !(e.nonGstDiscount > 0) && e.discount > 0 ? 'discount' : ''].filter(Boolean).join(' and ') || 'price'}{e.rateNote ? `: “${e.rateNote}”` : ''}.</Note>}
      {e.rateApprovedBy && <Note kind="o"><b>{sp ? 'Special rate' : 'Price'} approved</b> by {e.rateApprovedBy}{e.rateApprovedAt ? ` · ${dt(e.rateApprovedAt)}` : ''}{e.rateNote ? ` · reason: “${e.rateNote}”` : ''}</Note>}
      <LinesTable items={e.items} />
      <div className="grid g2" style={{ marginTop: 16, alignItems: 'start' }}>
        <div><div className="sec-t">History</div>
          <ul className="log">{e.history.map((h, i) => <li key={i}><b>{ACTION[h.action] || h.action}</b> · {h.user} <span className="muted">· {dt(h.at)}</span>{h.detail?.reason && <div className="muted">“{h.detail.reason}”</div>}</li>)}</ul>
        </div>
        <TotalsBox t={e} />
      </div>
    </>
  );
}

export function EstimateList({ scope }: { scope: 'mine' | 'all' }) {
  const { toast, go } = useApp();
  const [status, setStatus] = useState('');
  const { data, loading } = useLoad(() => api<EstimateSummary[]>(`/estimates${status ? `?status=${status}` : ''}`), [status]);
  const [open, setOpen] = useState<Estimate | null>(null);

  async function view(id: number) { try { setOpen(await api<Estimate>(`/estimates/${id}`)); } catch (e: any) { toast(e.message, 'err'); } }
  async function revise(id: number) {
    try { const e = await api<Estimate>(`/estimates/${id}`); startRevision(e); go('new'); toast('Opened for revision – rates refresh to today’s board rate'); } catch (e: any) { toast(e.message, 'err'); }
  }
  const rejected = (data || []).filter((e) => e.status === 'rejected').length;
  const [from, setFrom] = useState(() => { const d = new Date(); return localDate(new Date(d.getFullYear(), d.getMonth(), 1)); });
  const [to, setTo] = useState(localDate());
  const exportCsv = () => download(`/reports/export?kind=estimates&from=${from}&to=${to}${status ? `&status=${status}` : ''}`).catch((x) => toast(x.message, 'err'));

  return (
    <>
      {scope === 'mine' && rejected > 0 && <Note kind="b">{rejected} estimate{rejected > 1 ? 's were' : ' was'} sent back by the cashier. Open and revise {rejected > 1 ? 'them' : 'it'}.</Note>}
      <div className="card">
        <div className="card-h">
          <div className="tabs">{[['', 'All'], ['rate_review', 'Owner approval'], ['pending', 'Awaiting cashier'], ['approved', 'Approved'], ['rejected', 'Sent back'], ['billed', 'Billed']].map(([k, l]) => <button key={k} className={`tab ${status === k ? 'on' : ''}`} onClick={() => setStatus(k)}>{l}</button>)}</div>
          {scope === 'mine' && <div className="sp"><button className="btn sm pri" onClick={() => go('new')}><Icon name="plus" />New estimate</button></div>}
          {scope === 'all' && <div className="sp filters">
            <input className="in" type="date" value={from} max={to} onChange={(x) => setFrom(x.target.value || from)} aria-label="Export from" />
            <span className="muted">to</span>
            <input className="in" type="date" value={to} min={from} max={localDate()} onChange={(x) => setTo(x.target.value || to)} aria-label="Export to" />
            <button className="btn sm" onClick={exportCsv} title="Estimates created in these dates, with the status tab chosen"><Icon name="dl" />Estimates CSV</button>
          </div>}
        </div>
        {loading ? <Loading /> : !data?.length ? <Empty text="No estimates here yet" icon="est" /> : (
          <div className="scroll"><table className="t">
            <thead><tr><th>Estimate</th><th>Created</th><th>Customer</th>{scope === 'all' && <th>Priced by</th>}<th className="r">Items</th><th className="r">Amount</th><th>Status</th><th /></tr></thead>
            <tbody>{data.map((e) => (
              <tr key={e.id}>
                <td className="num"><b>{e.estNo}</b>{e.revision > 0 && <div className="small muted">Revision {e.revision}</div>}</td>
                <td className="num">{dt(e.createdAt)}</td>
                <td>{e.customerName}<div className="small muted">{e.customerPhone}</div></td>
                {scope === 'all' && <td>{e.createdBy}</td>}
                <td className="r">{e.itemCount}</td>
                <td className="r num"><b>{inr(e.grandTotal)}</b></td>
                <td><Chip s={e.status} />{e.specialRate && e.status !== 'rate_review' && <div className="special">Special rate</div>}{e.billNo && <div className="small muted num">{e.billNo}</div>}</td>
                <td className="r" style={{ whiteSpace: 'nowrap' }}>
                  <button className="btn sm" onClick={() => view(e.id)}><Icon name="eye" />View</button>
                  {scope === 'mine' && e.status === 'rejected' && <> <button className="btn sm gold" onClick={() => revise(e.id)}><Icon name="edit" />Revise</button></>}
                </td>
              </tr>))}</tbody>
          </table></div>
        )}
      </div>
      {open && <Modal wide title={`Estimate ${open.estNo}`} onClose={() => setOpen(null)} footer={<button className="btn" onClick={() => setOpen(null)}>Close</button>}><EstimateDetail e={open} /></Modal>}
    </>
  );
}
