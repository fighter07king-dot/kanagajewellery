import { useState } from 'react';
import { api, download, openPdf } from '../api';
import { dOnly, g3, inr, inr0, localDate } from '../lib/format';
import { Icon } from '../ui/Icon';
import { Empty, Loading, useApp, useLoad } from '../ui/kit';

const monthStart = () => { const d = new Date(); return localDate(new Date(d.getFullYear(), d.getMonth(), 1)); };

export function Reports() {
  const { toast } = useApp();
  const [from, setFrom] = useState(monthStart());
  const [to, setTo] = useState(localDate());
  const { data, loading } = useLoad(() => api<any>(`/reports/gst?from=${from}&to=${to}`), [from, to]);
  const dl = (kind: string) => download(`/reports/export?kind=${kind}&from=${from}&to=${to}`, `${kind}-${from}-to-${to}.csv`).catch((e) => toast(e.message, 'err'));
  const t = data?.totals;

  return (
    <>
      <div className="row" style={{ marginBottom: 16 }}>
        <div className="filters"><input className="in" type="date" value={from} onChange={(e) => setFrom(e.target.value)} aria-label="From" /><span className="muted">to</span><input className="in" type="date" value={to} onChange={(e) => setTo(e.target.value)} aria-label="To" /></div>
        <div className="row right">
          <button className="btn sm" onClick={() => dl('gst')}><Icon name="dl" />GST summary CSV</button>
          <button className="btn sm" onClick={() => dl('bills')}><Icon name="dl" />Sales register CSV</button>
          <button className="btn sm" onClick={() => dl('vouchers')}><Icon name="dl" />Old gold register CSV</button>
          <button className="btn sm" onClick={() => dl('estimates')}><Icon name="dl" />Estimates CSV</button>
          <button className="btn sm" onClick={() => openPdf(`/reports/register-pdf?kind=sales&from=${from}&to=${to}`).catch((e) => toast(e.message, 'err'))}><Icon name="pdf" />Sales PDF</button>
          <button className="btn sm" onClick={() => openPdf(`/reports/register-pdf?kind=purchases&from=${from}&to=${to}`).catch((e) => toast(e.message, 'err'))}><Icon name="pdf" />Old gold PDF</button>
        </div>
      </div>
      {loading && !data ? <Loading /> : data && (
        <>
          <div className="grid g4">
            <div className="card kpi hl"><span>GST sales in period</span><b className="num">{inr0(t.total)}</b><small>{t.bills} GST bills{data.nonGst?.bills ? ` · plus ${data.nonGst.bills} Non-GST ${inr0(data.nonGst.total)}` : ''}</small></div>
            <div className="card kpi"><span>Taxable value</span><b className="num">{inr0(t.taxable)}</b><small>After discounts of {inr0(t.discount)}</small></div>
            <div className="card kpi"><span>GST collected</span><b className="num">{inr0(t.cgst + t.sgst)}</b><small>CGST {inr0(t.cgst)} · SGST {inr0(t.sgst)}</small></div>
            <div className="card kpi"><span>Old gold bought</span><b className="num">{inr0(data.bought.paid)}</b><small>{data.bought.vouchers} vouchers · {g3(data.bought.fineGold)} g fine gold</small></div>
          </div>
          <div className="split mt">
            <div className="card"><div className="card-h"><h3>GST by day</h3><span className="small muted">GST bills only · for GSTR-1 / GSTR-3B – confirm with your auditor</span></div>
              {!data.days.length ? <Empty text="No bills in this period" icon="reports" /> : (
                <div className="scroll"><table className="t"><thead><tr><th>Date</th><th className="r">Bills</th><th className="r">Taxable</th><th className="r">CGST</th><th className="r">SGST</th><th className="r">Total</th></tr></thead>
                  <tbody>{data.days.map((d: any) => <tr key={d.date}><td className="num">{dOnly(d.date)}</td><td className="r">{d.bills}</td><td className="r num">{inr(d.taxable)}</td><td className="r num">{inr(d.cgst)}</td><td className="r num">{inr(d.sgst)}</td><td className="r num"><b>{inr(d.total)}</b></td></tr>)}
                    <tr><td><b>Total</b></td><td className="r"><b>{t.bills}</b></td><td className="r num"><b>{inr(t.taxable)}</b></td><td className="r num"><b>{inr(t.cgst)}</b></td><td className="r num"><b>{inr(t.sgst)}</b></td><td className="r num"><b>{inr(t.total)}</b></td></tr></tbody></table></div>)}
            </div>
            <div className="card"><div className="card-h"><h3>Sold by purity</h3></div>
              {!data.purities.length ? <Empty text="Nothing sold" icon="stock" /> : (
                <div className="scroll"><table className="t"><thead><tr><th>Purity</th><th className="r">Pieces</th><th className="r">Net g</th><th className="r">Value</th></tr></thead>
                  <tbody>{data.purities.map((p: any) => <tr key={p.label}><td>{p.label}</td><td className="r">{p.pieces}</td><td className="r num">{g3(p.netWt)}</td><td className="r num">{inr0(p.amount)}</td></tr>)}</tbody></table></div>)}
            </div>
          </div>
        </>
      )}
    </>
  );
}
