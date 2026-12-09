import { useEffect, useState } from 'react';
import { api, openPdf } from '../api';
import { dOnly, dt, g3, inr0, localDate } from '../lib/format';
import { Icon } from '../ui/Icon';
import { Count, Empty, Loading, useApp, useLoad } from '../ui/kit';

type Period = 'today' | 'week' | 'month' | 'year' | 'custom';
function rangeOf(p: Period): [string, string] {
  const d = new Date(), today = localDate(d);
  if (p === 'today') return [today, today];
  if (p === 'week') return [localDate(new Date(d.getFullYear(), d.getMonth(), d.getDate() - 6)), today];
  if (p === 'month') return [localDate(new Date(d.getFullYear(), d.getMonth(), 1)), today];
  // Indian financial year: 1 April
  const fyStart = d.getMonth() >= 3 ? d.getFullYear() : d.getFullYear() - 1;
  return [localDate(new Date(fyStart, 3, 1)), today];
}

/** Sales amount and gold / silver grams sold for a chosen period. */
function SalesSummary() {
  const { toast } = useApp();
  const [period, setPeriod] = useState<Period>('today');
  const [custom, setCustom] = useState<[string, string]>(rangeOf('month'));
  const [from, to] = period === 'custom' ? custom : rangeOf(period);
  const { data, loading } = useLoad(() => api<any>(`/reports/sales-summary?from=${from}&to=${to}`), [from, to]);
  const t = data?.totals;
  return (
    <div className="card mt">
      <div className="card-h">
        <h3>Sales summary</h3>
        <div className="tabs">{([['today', 'Today'], ['week', '7 days'], ['month', 'This month'], ['year', 'This year'], ['custom', 'Dates']] as const).map(([k, l]) =>
          <button key={k} className={`tab ${period === k ? 'on' : ''}`} onClick={() => setPeriod(k)}>{l}</button>)}</div>
        <div className="sp">
          {period === 'custom' && <div className="filters"><input className="in" type="date" value={custom[0]} max={custom[1]} onChange={(e) => setCustom([e.target.value || custom[0], custom[1]])} aria-label="From" />
            <span className="muted">to</span><input className="in" type="date" value={custom[1]} min={custom[0]} max={localDate()} onChange={(e) => setCustom([custom[0], e.target.value || custom[1]])} aria-label="To" /></div>}
          <button className="btn sm" onClick={() => openPdf(`/reports/register-pdf?kind=sales&from=${from}&to=${to}`).catch((e) => toast(e.message, 'err'))}><Icon name="pdf" />Sales PDF</button>
        </div>
      </div>
      <div className="card-b">
        {loading && !data ? <Loading /> : t && (
          <>
            <div className="sum-grid">
              <div className="sum hl"><span>Total sales</span><b className="num"><Count value={t.total} format={inr0} /></b><small>{t.bills} bill{t.bills === 1 ? '' : 's'} · GST {inr0(t.gst)}</small></div>
              <div className="sum gold"><span>Gold sold</span><b className="num"><Count value={t.goldWt} format={g3} /> g</b><small>{inr0(t.goldAmt)} · {t.goldPcs} pcs</small></div>
              <div className="sum silver"><span>Silver sold</span><b className="num"><Count value={t.silverWt} format={g3} /> g</b><small>{inr0(t.silverAmt)} · {t.silverPcs} pcs</small></div>
              <div className="sum"><span>GST / Non-GST bills</span><b className="num">{t.gstBills} / {t.nonGstBills}</b><small>{inr0(t.gstTotal)} / {inr0(t.nonGstTotal)}</small></div>
              <div className="sum"><span>Old gold bought</span><b className="num">{inr0(t.bought)}</b><small>{g3(t.boughtFine)} g fine gold</small></div>
            </div>
            <p className="small muted" style={{ margin: '10px 0 0' }}>{from === to ? dOnly(from) : `${dOnly(from)} to ${dOnly(to)}`} · weights are net (gross minus stone). Gold / silver values are item values before discount and GST.</p>
            {!!data.purities.length && (
              <div className="scroll mt"><table className="t">
                <thead><tr><th>Purity</th><th className="r">Pieces</th><th className="r">Gross g</th><th className="r">Net g</th><th className="r">Value</th></tr></thead>
                <tbody>{data.purities.map((p: any) => <tr key={p.label}><td><span className={`metal-dot ${p.metal === 'Gold' ? 'g' : 's'}`} />{p.label}</td><td className="r">{p.pieces}</td><td className="r num">{g3(p.grossWt)}</td><td className="r num"><b>{g3(p.netWt)}</b></td><td className="r num">{inr0(p.amount)}</td></tr>)}</tbody>
              </table></div>
            )}
            {data.days.length > 1 && (
              <div className="scroll mt"><table className="t">
                <thead><tr><th>Date</th><th className="r">Bills</th><th className="r">Gold g</th><th className="r">Silver g</th><th className="r">Sales</th></tr></thead>
                <tbody>{data.days.map((d: any) => <tr key={d.date}><td className="num">{dOnly(d.date)}</td><td className="r">{d.bills}</td><td className="r num">{g3(d.goldWt)}</td><td className="r num">{g3(d.silverWt)}</td><td className="r num"><b>{inr0(d.total)}</b></td></tr>)}</tbody>
              </table></div>
            )}
          </>
        )}
      </div>
    </div>
  );
}

export function Dashboard() {
  const { go } = useApp();
  const { data, loading, reload } = useLoad(() => api<any>('/reports/dashboard'), []);
  useEffect(() => { const t = setInterval(reload, 30000); return () => clearInterval(t); }, [reload]);
  if (loading && !data) return <Loading />;
  if (!data) return null;
  const t = data.today;
  const mx = Math.max(1, ...data.series.map((d: any) => Math.max(d.sales, d.bought)));
  return (
    <>
      <div className="grid g4">
        <div className="card kpi hl"><span>Sales today</span><b className="num"><Count value={t.sales} format={inr0} /></b><small>{t.bills} bill{t.bills === 1 ? '' : 's'}{t.nonGstBills ? ` · ${t.nonGstBills} Non-GST` : ''} · month {inr0(data.month.sales)}</small></div>
        <div className="card kpi kpi-gold"><span>Gold sold today</span><b className="num"><Count value={t.goldWt} format={g3} /> g</b><small>{inr0(t.goldAmt)} · {t.goldPcs} pcs · month {g3(data.month.goldWt)} g</small></div>
        <div className="card kpi kpi-silver"><span>Silver sold today</span><b className="num"><Count value={t.silverWt} format={g3} /> g</b><small>{inr0(t.silverAmt)} · {t.silverPcs} pcs · month {g3(data.month.silverWt)} g</small></div>
        <div className="card kpi"><span>Old gold bought today</span><b className="num"><Count value={t.bought} format={inr0} /></b><small>{t.vouchers} voucher{t.vouchers === 1 ? '' : 's'} · {g3(t.fineWt)} g fine</small></div>
      </div>
      <SalesSummary />
      <div className="split mt">
        <div className="card"><div className="card-h"><h3>Last 7 days</h3><div className="sp legend"><span><i style={{ background: 'var(--brand)' }} />Sales</span><span><i style={{ background: '#e3d3a8' }} />Old gold bought</span></div></div>
          <div className="card-b"><div className="bars">{data.series.map((d: any) => (
            <div className="bar-row" key={d.date}>
              <span className="muted">{new Date(d.date + 'T00:00').toLocaleDateString('en-IN', { weekday: 'short', day: 'numeric' })}</span>
              <div className="bar-track"><div className="bar s" style={{ width: `${d.sales / mx * 100}%` }} /><div className="bar p" style={{ width: `${d.bought / mx * 100}%` }} /></div>
              <span className="r num"><b>{inr0(d.sales)}</b><br /><span className="muted small">{g3(d.goldWt)} g · {inr0(d.bought)}</span></span>
            </div>))}</div></div></div>
        <div className="grid">
          <div className="card"><div className="card-h"><h3>Waiting for approval</h3><div className="sp"><button className="btn sm" onClick={() => go('estimates')}>Open</button></div></div>
            <div className="card-b"><div className="grid g3" style={{ gap: 10 }}>
              <button className="kpi-link" onClick={() => go('approvals')}><div className="muted small">Your rate approval</div><b style={{ fontSize: 24, color: data.queue.rateReview ? 'var(--goldink)' : undefined }}>{data.queue.rateReview}</b></button>
              <div><div className="muted small">Cashier approval</div><b style={{ fontSize: 24 }}>{data.queue.pending}</b></div>
              <div><div className="muted small">Ready to bill</div><b style={{ fontSize: 24 }}>{data.queue.approved}</b></div></div>
              <button className="kpi-link og-link" onClick={() => go('dues')}><Icon name="shield" /><span>Pending amounts waiting for your approval</span><b>{t.creditWaiting ?? 0}</b></button>
              <button className="kpi-link og-link" onClick={() => go('dues')}><Icon name="due" /><span>Pending dues{t.duesOverdue > 0 ? ` · ${inr0(t.duesOverdue)} overdue` : ''}</span><b className="num" style={{ color: t.duesOverdue > 0 ? 'var(--bad)' : undefined }}>{inr0(t.duesOutstanding ?? 0)}</b></button>
              <button className="kpi-link og-link" onClick={() => go('oldgold')}><Icon name="oldgold" /><span>Old gold waiting for cashier</span><b>{data.queue.oldGold ?? 0}</b></button>
              <button className="kpi-link og-link" onClick={() => go('attendance')}><Icon name="pin" /><span>Staff present today ({data.attendance.inShop} in shop now)</span><b>{data.attendance.present} / {data.attendance.staff}</b></button></div></div>
          <div className="card"><div className="card-h"><h3>Stock in hand</h3><div className="sp"><button className="btn sm" onClick={() => go('stock')}>Open</button></div></div>
            <div className="card-b">{data.stock.length ? data.stock.map((s: any) => <div className="tot-row" key={s.purity}><span>{s.label} · {s.pieces} pcs</span><b className="num">{g3(s.netWt)} g</b></div>) : <span className="muted">No tagged items in stock</span>}</div></div>
        </div>
      </div>
      <div className="split mt">
        <div className="card"><div className="card-h"><h3>Recent activity</h3><div className="sp"><button className="btn sm" onClick={() => go('bills')}>All bills</button></div></div>
          {!data.recent.length ? <Empty text="No activity yet" /> : (
            <div className="scroll"><table className="t"><thead><tr><th>Time</th><th>Type</th><th>Number</th><th>Customer / seller</th><th className="r">Amount</th></tr></thead>
              <tbody>{data.recent.map((r: any) => <tr key={r.kind + r.id}><td className="num">{dt(r.at)}</td><td>{r.kind === 'sale' ? <span className="chip c-billed">{r.billType === 'non_gst' ? 'Sale · Non-GST' : 'Sale'}</span> : <span className="chip c-pending">Old gold</span>}</td><td className="num">{r.no}</td><td>{r.name}</td>
                <td className="r num" style={{ color: r.kind === 'sale' ? 'inherit' : 'var(--warn)' }}><b>{r.kind === 'sale' ? '' : '– '}{inr0(r.amount)}</b></td></tr>)}</tbody></table></div>)}
        </div>
        <div className="card"><div className="card-h"><h3>Staff today</h3></div><div className="card-b">
          {data.staff.length ? data.staff.map((s: any) => <div className="tot-row" key={s.name}><span>{s.name} · {s.bills} bill{s.bills > 1 ? 's' : ''}</span><b className="num">{inr0(s.amount)}</b></div>) : <span className="muted">No bills yet today</span>}
          <div className="tot-row" style={{ borderTop: '1px solid var(--line)', marginTop: 8, paddingTop: 10 }}><span>Cash position today</span><b className="num">{inr0(t.cashIn - t.cashOut)}</b></div>
          <div className="tot-row"><span>GST collected this month</span><b className="num">{inr0(data.month.gst)}</b></div>
        </div></div>
      </div>
    </>
  );
}
