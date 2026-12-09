import { useState } from 'react';
import { api, download, openPdf } from '../api';
import { dt, g3, inr, inr0, localDate } from '../lib/format';
import { Icon } from '../ui/Icon';
import { Empty, KV, Loading, Modal, Note, useApp, useLoad } from '../ui/kit';
import { Filters, useDebounced } from './Bills';
import { Photos } from './OldGoldQuotes';

export function Vouchers() {
  const { user, toast, go } = useApp();
  const [q, setQ] = useState(''); const [from, setFrom] = useState(''); const [to, setTo] = useState('');
  const dq = useDebounced(q);
  const qs = new URLSearchParams({ ...(dq ? { q: dq } : {}), ...(from ? { from } : {}), ...(to ? { to } : {}) }).toString();
  const { data, loading } = useLoad(() => api<any[]>(`/vouchers${qs ? `?${qs}` : ''}`), [qs]);
  const [open, setOpen] = useState<any>(null);
  const total = (data || []).reduce((s, v) => s + v.payable, 0);

  async function view(id: number) { try { setOpen(await api(`/vouchers/${id}`)); } catch (e: any) { toast(e.message, 'err'); } }
  const print = (id: number) => openPdf(`/vouchers/${id}/pdf`).catch((e) => toast(e.message, 'err'));
  async function exportCsv() {
    const f = from || localDate(new Date(Date.now() - 30 * 864e5)), t = to || localDate();
    try { await download(`/reports/export?kind=vouchers&from=${f}&to=${t}`, `old-gold-${f}-to-${t}.csv`); } catch (e: any) { toast(e.message, 'err'); }
  }

  return (
    <>
      <div className="card">
        <div className="card-h">
          <Filters {...{ q, setQ, from, setFrom, to, setTo }} placeholder="Search voucher, name, mobile or ID" />
          <div className="sp"><span className="muted small" style={{ alignSelf: 'center' }}>{data?.length ?? 0} vouchers · <b className="num" style={{ color: 'var(--ink)' }}>{inr0(total)}</b></span>
            {user.role === 'admin' && <button className="btn sm" onClick={exportCsv}><Icon name="dl" />Export CSV</button>}
            {user.role !== 'pricing' && <button className="btn sm pri" onClick={() => go('oldgold')}><Icon name="oldgold" />Old gold to pay</button>}</div>
        </div>
        {loading && !data ? <Loading /> : !data?.length ? <Empty text="No old gold purchases match" icon="vouchers" /> : (
          <div className="scroll"><table className="t">
            <thead><tr><th>Voucher no.</th><th>Date</th><th>Seller</th><th>ID proof</th><th className="r">Fine wt</th><th>Paid by</th><th className="r">Paid</th><th /></tr></thead>
            <tbody>{data.map((v) => (
              <tr key={v.id}>
                <td className="num"><b>{v.voucherNo}</b><div><span className="lock"><Icon name="lock" />Signed &amp; locked</span></div></td>
                <td className="num">{dt(v.createdAt)}</td>
                <td>{v.sellerName}<div className="small muted">{v.sellerPhone}</div></td>
                <td className="small">{v.idType}<div className="muted">{v.idNumber}</div></td>
                <td className="r num">{g3(v.fineWt)} g</td>
                <td className="small">{v.payMode}</td>
                <td className="r num"><b>{inr(v.payable)}</b></td>
                <td className="r" style={{ whiteSpace: 'nowrap' }}><button className="btn sm" onClick={() => view(v.id)}><Icon name="eye" />View</button> <button className="btn sm" onClick={() => print(v.id)}><Icon name="print" />Print</button></td>
              </tr>))}</tbody>
          </table></div>
        )}
      </div>
      {open && (
        <Modal wide title={`Voucher ${open.voucherNo}`} onClose={() => setOpen(null)} footer={<><button className="btn" onClick={() => setOpen(null)}>Close</button><button className="btn pri" onClick={() => print(open.id)}><Icon name="print" />{open.printCount ? 'Print duplicate' : 'Print original'}</button></>}>
          {open.sealOk ? <Note kind="o"><b>Signed and locked.</b> Seal {open.seal.slice(0, 12)} verified.</Note> : <Note kind="b"><b>Warning:</b> stored data does not match the seal.</Note>}
          <div className={open.sellerPhoto ? 'q-top' : ''} style={{ marginBottom: 16 }}>
            {open.sellerPhoto && <Photos q={open} />}
            <div className="grid g2">
              <KV rows={[['Seller', <b>{open.sellerName}</b>], ['Mobile', open.sellerPhone], [open.idType, open.idNumber], ['Address', open.sellerAddress || '–']]} />
              <KV rows={[['Date', dt(open.createdAt)], ['Paid by', `${open.payMode}${open.reference ? ' · ' + open.reference : ''}`], ['Cashier', open.cashier], ...(open.quoteNo ? [['Quote', open.quoteNo], ['Priced by', open.pricedBy], ['Approved by', open.approvedBy]] as [string, string][] : [])]} />
            </div>
          </div>
          <div className="scroll"><table className="t">
            <thead><tr><th>Item</th><th>Purity</th><th className="r">Gross</th><th className="r">Less</th><th className="r">Net</th><th className="r">Touch</th><th className="r">Fine</th><th className="r">Rate</th><th className="r">Value</th></tr></thead>
            <tbody>{open.items.map((i: any) => <tr key={i.lineNo}><td>{i.description}</td><td>{i.purityLabel}</td><td className="r num">{g3(i.grossWt)}</td><td className="r num">{g3(i.lessWt)}</td><td className="r num">{g3(i.netWt)}</td><td className="r">{Number(i.touchPct).toFixed(2)}%</td><td className="r num">{g3(i.fineWt)}</td><td className="r num">{inr(i.rate)}</td><td className="r num"><b>{inr(i.value)}</b></td></tr>)}</tbody>
          </table></div>
          <div className="grid g2" style={{ marginTop: 16, alignItems: 'start' }}>
            <div><div className="sec-t">Seller signature</div><img src={`data:image/jpeg;base64,${open.signature}`} alt="Seller signature" style={{ width: '100%', maxWidth: 320, border: '1px solid var(--line)', borderRadius: 8 }} />
              <div className="sec-t mt">Declaration agreed</div><div className="decl">{open.declaration}</div></div>
            <div className="tot-box"><div className="tot-row"><span>Gross value</span><span className="num">{inr(open.grossValue)}</span></div><div className="tot-row"><span>Less charges</span><span className="num">– {inr(open.lessCharges)}</span></div><div className="tot-row tot-grand"><span>Paid</span><span className="num">{inr(open.payable)}</span></div></div>
          </div>
        </Modal>
      )}
    </>
  );
}
