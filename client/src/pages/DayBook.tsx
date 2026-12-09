import { useEffect, useState } from 'react';
import { api, openPdf } from '../api';
import { dOnly, dt, g3, inr, inr0, localDate, n } from '../lib/format';
import { Icon } from '../ui/Icon';
import { Btn, Empty, Loading, Modal, Note, useApp, useLoad } from '../ui/kit';

const CATEGORIES = ['Goldsmith – issued', 'Goldsmith – received', 'Repair', 'Melting / refining', 'Bank deposit', 'Owner withdrawal', 'Owner deposit', 'Expense', 'Salary', 'Other'];
const MODES = ['Cash', 'UPI', 'Card', 'Bank transfer', 'Cheque'];
const PURITIES = ['24K', '22K', '20K', '18K', '14K', 'Silver 999', 'Silver 925', 'Mixed'];

type EntryForm = { date: string; direction: 'in' | 'out'; category: string; description: string; metal: '' | 'Gold' | 'Silver'; purity: string; grams: string; amount: string; payMode: string; reference: string };
const blank = (date: string): EntryForm => ({ date, direction: 'out', category: '', description: '', metal: '', purity: '', grams: '', amount: '', payMode: 'Cash', reference: '' });

function EntryModal({ date, onClose, onSaved }: { date: string; onClose: () => void; onSaved: (d: any) => void }) {
  const { toast, user } = useApp();
  const [f, setF] = useState<EntryForm>(blank(date));
  const [busy, setBusy] = useState(false);
  const set = <K extends keyof EntryForm>(k: K, v: EntryForm[K]) => setF((x) => ({ ...x, [k]: v }));
  const grams = n(f.grams), amount = n(f.amount);

  async function save() {
    if (grams <= 0 && amount <= 0) return toast('Enter the grams, the amount, or both', 'err');
    if (grams > 0 && !f.metal) return toast('Choose gold or silver for the grams', 'err');
    setBusy(true);
    try {
      const body = {
        date: f.date, direction: f.direction, category: f.category, description: f.description,
        metal: grams > 0 ? f.metal : null, purity: grams > 0 ? f.purity : null, grams: grams > 0 ? grams : 0,
        amount: amount > 0 ? amount : 0, payMode: amount > 0 ? f.payMode : null, reference: amount > 0 ? f.reference : null,
      };
      onSaved(await api('/reports/daybook/entries', { method: 'POST', body }));
      toast('Entry added to the day book', 'ok');
    } catch (e: any) { toast(e.message, 'err'); } finally { setBusy(false); }
  }

  return (
    <Modal title="Add day book entry" onClose={onClose} footer={<><button className="btn" onClick={onClose}>Cancel</button><Btn className="pri" busy={busy} onClick={save}><Icon name="check" />Save entry</Btn></>}>
      <div className="seg" role="radiogroup" aria-label="In or out">
        <button type="button" className={f.direction === 'in' ? 'on in' : ''} onClick={() => set('direction', 'in')} aria-pressed={f.direction === 'in'}>＋ Received (in)</button>
        <button type="button" className={f.direction === 'out' ? 'on out' : ''} onClick={() => set('direction', 'out')} aria-pressed={f.direction === 'out'}>− Given / paid (out)</button>
      </div>
      <div className="grid g2" style={{ gap: '0 16px' }}>
        <label className="f"><span>Type *</span><input className="in" list="db-cats" value={f.category} maxLength={40} onChange={(e) => set('category', e.target.value)} placeholder="Choose or type" />
          <datalist id="db-cats">{CATEGORIES.map((c) => <option key={c} value={c} />)}</datalist></label>
        {user.role === 'admin'
          ? <label className="f"><span>Date</span><input className="in" type="date" value={f.date} max={localDate()} onChange={(e) => set('date', e.target.value || date)} /></label>
          : <label className="f"><span>Date</span><input className="in" value={f.date.split('-').reverse().join('-')} readOnly /></label>}
      </div>
      <label className="f"><span>Details * (who / what)</span><input className="in" value={f.description} maxLength={200} onChange={(e) => set('description', e.target.value)} placeholder="e.g. Issued to goldsmith Mani for 4 chains" /></label>

      <div className="sec-t">Metal in grams</div>
      <div className="grid g3" style={{ gap: '0 12px' }}>
        <label className="f"><span>Metal</span><select className="in" value={f.metal} onChange={(e) => set('metal', e.target.value as EntryForm['metal'])}><option value="">None</option><option>Gold</option><option>Silver</option></select></label>
        <label className="f"><span>Purity</span><input className="in" list="db-pur" value={f.purity} maxLength={20} disabled={!f.metal} onChange={(e) => set('purity', e.target.value)} /><datalist id="db-pur">{PURITIES.map((c) => <option key={c} value={c} />)}</datalist></label>
        <label className="f"><span>Grams</span><input className="in r" inputMode="decimal" value={f.grams} disabled={!f.metal} placeholder="0.000" onChange={(e) => set('grams', e.target.value)} /></label>
      </div>

      <div className="sec-t">Money</div>
      <div className="grid g3" style={{ gap: '0 12px' }}>
        <label className="f"><span>Amount (₹)</span><input className="in r" inputMode="decimal" value={f.amount} placeholder="0.00" onChange={(e) => set('amount', e.target.value)} /></label>
        <label className="f"><span>Mode</span><select className="in" value={f.payMode} disabled={amount <= 0} onChange={(e) => set('payMode', e.target.value)}>{MODES.map((m) => <option key={m}>{m}</option>)}</select></label>
        <label className="f"><span>Reference</span><input className="in" value={f.reference} disabled={amount <= 0 || f.payMode === 'Cash'} maxLength={60} onChange={(e) => set('reference', e.target.value)} placeholder="UTR / cheque no." /></label>
      </div>
      <p className="hint-row" style={{ marginTop: -4 }}>Enter grams, money or both. Cash entries change the cash expected in the drawer; grams change the gold / silver in hand. Entries cannot be edited – a wrong entry is cancelled with a reason.</p>
    </Modal>
  );
}

export function DayBook() {
  const { toast, user } = useApp();
  const [date, setDate] = useState(localDate());
  const { data, loading, setData } = useLoad(() => api<any>(`/reports/daybook?date=${date}`), [date]);
  const [open, setOpen] = useState({ amount: '', goldG: '', silverG: '' });
  const [busy, setBusy] = useState(false);
  const [adding, setAdding] = useState(false);
  const [cancel, setCancel] = useState<any | null>(null);
  const [reason, setReason] = useState('');
  useEffect(() => {
    if (data) setOpen({ amount: data.opening ? String(data.opening) : '', goldG: data.openingGoldG ? String(data.openingGoldG) : '', silverG: data.openingSilverG ? String(data.openingSilverG) : '' });
  }, [data]);

  async function saveOpening() {
    setBusy(true);
    try { setData(await api(`/reports/daybook/opening`, { method: 'PUT', body: { date, amount: open.amount || 0, goldG: open.goldG || 0, silverG: open.silverG || 0 } })); toast('Opening cash and metal saved', 'ok'); }
    catch (e: any) { toast(e.message, 'err'); } finally { setBusy(false); }
  }
  async function doCancel() {
    if (reason.trim().length < 3) return toast('Enter the reason for cancelling', 'err');
    setBusy(true);
    try { setData(await api(`/reports/daybook/entries/${cancel.id}/cancel`, { method: 'POST', body: { reason } })); toast('Entry cancelled', 'ok'); setCancel(null); setReason(''); }
    catch (e: any) { toast(e.message, 'err'); } finally { setBusy(false); }
  }
  const canAdd = user.role === 'admin' || date === localDate();
  const m = data?.metal;
  const metalRows: [string, number, number][] = m ? [
    ['Opening in hand', m.opening.gold, m.opening.silver], ['+ Old gold / silver bought (net)', m.bought.gold, m.bought.silver],
    ['+ Other metal received', m.otherIn.gold, m.otherIn.silver], ['− Jewellery sold (net)', -m.sold.gold, -m.sold.silver], ['− Other metal given out', -m.otherOut.gold, -m.otherOut.silver],
  ] : [];

  return (
    <>
      <div className="filters" style={{ marginBottom: 16 }}>
        <label className="small muted" htmlFor="dbd">Date</label>
        <input id="dbd" className="in" type="date" value={date} max={localDate()} onChange={(e) => setDate(e.target.value || localDate())} />
        <button className="btn sm" onClick={() => openPdf(`/reports/daybook/pdf?date=${date}`).catch((e) => toast(e.message, 'err'))}><Icon name="print" />Print day book</button>
        {canAdd && <button className="btn sm pri" onClick={() => setAdding(true)}><Icon name="plus" />Add entry (grams / cash)</button>}
      </div>
      {loading && !data ? <Loading /> : data && (
        <>
          <div className="card"><div className="card-h"><h3>Opening for {date.split('-').reverse().join('-')}</h3><span className="small muted">Cash in the drawer and metal in hand at the start of the day</span></div>
            <div className="card-b"><div className="open-row">
              <label className="f"><span>Opening cash (₹)</span><input className="in r" inputMode="decimal" value={open.amount} placeholder="0.00" onChange={(e) => setOpen({ ...open, amount: e.target.value })} /></label>
              <label className="f"><span>Gold in hand (g)</span><input className="in r" inputMode="decimal" value={open.goldG} placeholder="0.000" onChange={(e) => setOpen({ ...open, goldG: e.target.value })} /></label>
              <label className="f"><span>Silver in hand (g)</span><input className="in r" inputMode="decimal" value={open.silverG} placeholder="0.000" onChange={(e) => setOpen({ ...open, silverG: e.target.value })} /></label>
              <Btn className="pri" busy={busy} onClick={saveOpening}><Icon name="check" />Save opening</Btn>
            </div></div></div>

          <div className="sum-grid mt">
            <div className="card kpi"><span>Sales billed</span><b className="num">{inr0(data.salesTotal)}</b><small>{data.entries.filter((e: any) => e.kind === 'sale').length} bills · received {inr0(data.receivedAtBilling)}{data.creditGiven > 0 ? ` · ${inr0(data.creditGiven)} on credit` : ''}</small></div>
            <div className="card kpi"><span>Dues received</span><b className="num">{inr0(data.duesTotal)}</b><small>{data.duesCount} receipt{data.duesCount === 1 ? '' : 's'} for earlier bills</small></div>
            <div className="card kpi"><span>Paid for old gold</span><b className="num">{inr0(data.boughtTotal)}</b><small>{data.entries.filter((e: any) => e.kind === 'oldgold').length} vouchers</small></div>
            <div className="card kpi"><span>Other in / out</span><b className="num">{inr0(data.otherInTotal)} / {inr0(data.otherOutTotal)}</b><small>Manual entries</small></div>
            <div className="card kpi hl"><span>Cash expected in drawer</span><b className="num">{inr0(data.drawer)}</b><small>Opening + cash in − cash out</small></div>
          </div>

          <div className="grid g2 mt" style={{ alignItems: 'start' }}>
            <div className="card"><div className="card-h"><h3>Gold &amp; silver in grams</h3></div>
              <div className="scroll"><table className="t">
                <thead><tr><th /><th className="r">Gold</th><th className="r">Silver</th></tr></thead>
                <tbody>{metalRows.map(([k, gv, sv]) => <tr key={k}><td>{k}</td><td className="r num">{g3(gv)} g</td><td className="r num">{g3(sv)} g</td></tr>)}
                  <tr className="tr-total"><td><b>Closing in hand</b></td><td className="r num"><b>{g3(m.closing.gold)} g</b></td><td className="r num"><b>{g3(m.closing.silver)} g</b></td></tr></tbody>
              </table></div>
              {m.bought.fineGold > 0 && <p className="small muted" style={{ padding: '0 18px' }}>Old gold fine weight bought today: {g3(m.bought.fineGold)} g</p>}
            </div>
            <div className="card"><div className="card-h"><h3>By payment mode</h3></div>
              <div className="scroll"><table className="t"><thead><tr><th>Mode</th><th className="r">Received</th><th className="r">Paid out</th><th className="r">Net</th></tr></thead>
                <tbody>{data.modes.map((x: any) => <tr key={x.mode}><td>{x.mode}</td><td className="r num">{inr(x.received)}</td><td className="r num">{inr(x.paid)}</td><td className="r num"><b>{inr(x.received - x.paid)}</b></td></tr>)}</tbody></table></div></div>
          </div>

          <div className="card mt"><div className="card-h"><h3>Entries</h3><span className="small muted">Sales (amount received at billing), dues received, old gold purchases and manual entries</span></div>
            {!data.entries.length ? <Empty text="No entries on this day" icon="daybook" /> : (
              <div className="scroll"><table className="t"><thead><tr><th>Time</th><th>Number</th><th>Details</th><th className="r">Gold g</th><th className="r">Silver g</th><th className="r">In / out</th><th /></tr></thead>
                <tbody>{data.entries.map((e: any) => {
                  const ms = e.metalDir === 'out' ? '− ' : '+ ';
                  return (
                    <tr key={e.kind + e.id} className={e.cancelled ? 'is-cancelled' : ''}>
                      <td className="num">{dt(e.at).slice(11)}</td>
                      <td className="num">{e.no}<div className="small muted">{e.kind === 'sale' ? (e.billType === 'non_gst' ? 'Sale · Non-GST' : 'Sale · GST') : e.kind === 'oldgold' ? 'Old gold bought' : e.kind === 'due' ? 'Dues received' : e.category}</div></td>
                      <td>{e.name}{e.kind === 'sale' && Number(e.credit) > 0 && <div className="small muted">Bill {inr0(e.billTotal)} · {inr0(e.credit)} pending till {dOnly(e.dueDate)}</div>}
                        {e.kind === 'due' && <div className="small muted">Bill {e.billNo} · {e.mode} · balance {inr0(e.balanceAfter)}</div>}{e.kind === 'manual' && <div className="small muted">{[e.purity, e.mode && `${e.mode}${e.reference ? ` · ${e.reference}` : ''}`, `by ${e.createdBy}`].filter(Boolean).join(' · ')}</div>}
                        {e.cancelled && <div className="small" style={{ color: 'var(--bad)' }}>Cancelled by {e.cancelledBy}: {e.cancelReason}</div>}</td>
                      <td className="r num">{Number(e.goldG) ? `${ms}${g3(e.goldG)}` : ''}</td>
                      <td className="r num">{Number(e.silverG) ? `${ms}${g3(e.silverG)}` : ''}</td>
                      <td className="r num" style={{ color: e.dir === 'in' ? 'var(--ok)' : 'var(--warn)' }}>{Number(e.amount) ? <b>{e.dir === 'in' ? '+ ' : '− '}{inr0(e.amount)}</b> : ''}</td>
                      <td className="r">{e.kind === 'manual' && !e.cancelled && (user.role === 'admin' || (e.createdById === user.id && date === localDate())) && <button className="btn sm bad" onClick={() => { setCancel(e); setReason(''); }}>Cancel</button>}</td>
                    </tr>);
                })}</tbody></table></div>)}</div>
        </>
      )}
      {adding && <EntryModal date={date} onClose={() => setAdding(false)} onSaved={(d) => { setData(d); setAdding(false); }} />}
      {cancel && (
        <Modal title={`Cancel ${cancel.no}`} onClose={() => setCancel(null)} footer={<><button className="btn" onClick={() => setCancel(null)}>Keep entry</button><Btn className="bad" busy={busy} onClick={doCancel}>Cancel entry</Btn></>}>
          <Note kind="w">The entry stays in the day book marked as cancelled and is no longer counted.</Note>
          <label className="f"><span>Reason *</span><input className="in" value={reason} onChange={(e) => setReason(e.target.value)} autoFocus /></label>
        </Modal>
      )}
    </>
  );
}
