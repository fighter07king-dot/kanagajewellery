import { useState } from 'react';
import { api, download, openPdf } from '../api';
import { dt, localDate } from '../lib/format';
import { Icon } from '../ui/Icon';
import { PasswordField } from '../ui/fields';
import { Btn, Loading, Modal, Note, useApp, useLoad } from '../ui/kit';

const monthStart = () => { const d = new Date(); return localDate(new Date(d.getFullYear(), d.getMonth(), 1)); };
const COUNT_LABEL: Record<string, string> = { bills: 'Sales bills', estimates: 'Estimates', vouchers: 'Old gold purchases', quotes: 'Old gold quotes', daybook: 'Day book entries', customers: 'Customers', attendance: 'Attendance days' };
const TABLE_LABEL: Record<string, string> = {
  bills: 'Bills', bill_items: 'Bill items', bill_payments: 'Bill payments', estimates: 'Estimates', estimate_items: 'Estimate items', vouchers: 'Vouchers',
  voucher_items: 'Voucher items', old_gold_quotes: 'Old gold quotes', old_gold_quote_items: 'Quote items', daybook_entries: 'Day book entries',
  cash_openings: 'Day openings', doc_prints: 'Print records', attendance: 'Attendance', attendance_attempts: 'Refused attendance', products: 'Products',
  customers: 'Customers', metal_rates: 'Rates',
};

function Backup() {
  const { toast } = useApp();
  const [busy, setBusy] = useState<string | null>(null);
  async function get(format: 'xlsx' | 'pdf') {
    setBusy(format);
    try { await download(`/data/export?format=${format}`); toast(format === 'xlsx' ? 'Excel backup downloaded' : 'PDF backup downloaded', 'ok'); }
    catch (e: any) { toast(e.message, 'err'); } finally { setBusy(null); }
  }
  return (
    <div className="card"><div className="card-h"><h3>Download all data (backup)</h3></div><div className="card-b">
      <p style={{ marginTop: 0 }}>One file with <b>everything</b> in the software: sales bills and items, payments, estimates, old gold purchases and quotes, customers, stock, rates, day book, attendance, staff logins, sign-in history and the audit log.</p>
      <div className="row">
        <Btn className="pri" busy={busy === 'xlsx'} onClick={() => get('xlsx')}><Icon name="sheet" />Download Excel (.xlsx)</Btn>
        <Btn busy={busy === 'pdf'} onClick={() => get('pdf')}><Icon name="pdf" />Download PDF</Btn>
      </div>
      <p className="small muted">Excel has every column, one sheet per table. The PDF is a printable summary of the same records. Aadhaar numbers are masked; photos, signatures and selfies stay in the database backup (<code>scripts/backup</code>). Every download is written to the audit log.</p>
    </div></div>
  );
}

function Registers() {
  const { toast } = useApp();
  const [from, setFrom] = useState(monthStart());
  const [to, setTo] = useState(localDate());
  const pdf = (kind: 'sales' | 'purchases') => openPdf(`/reports/register-pdf?kind=${kind}&from=${from}&to=${to}`).catch((e) => toast(e.message, 'err'));
  return (
    <div className="card"><div className="card-h"><h3>Sales &amp; old gold purchases as PDF</h3></div><div className="card-b">
      <div className="filters" style={{ marginBottom: 14 }}>
        <input className="in" type="date" value={from} max={to} onChange={(e) => setFrom(e.target.value)} aria-label="From" /><span className="muted">to</span>
        <input className="in" type="date" value={to} min={from} max={localDate()} onChange={(e) => setTo(e.target.value)} aria-label="To" />
      </div>
      <div className="row">
        <button className="btn pri" onClick={() => pdf('sales')}><Icon name="pdf" />Sales register PDF</button>
        <button className="btn" onClick={() => pdf('purchases')}><Icon name="pdf" />Old gold purchase register PDF</button>
      </div>
      <p className="small muted">Every bill (GST and Non-GST) with gold and silver grams, GST and totals – or every old gold voucher with net and fine grams – for any dates.</p>
    </div></div>
  );
}

function Wipe() {
  const { toast, user } = useApp();
  const { data, reload, setData } = useLoad(() => api<any>('/data/wipe'), []);
  const [form, setForm] = useState({ scope: 'transactions', resetNumbering: false, reason: '', password: '' });
  const [vote, setVote] = useState<null | { approve: boolean; note: string; password: string }>(null);
  const [exec, setExec] = useState<null | { confirm: string; password: string; backed: boolean }>(null);
  const [busy, setBusy] = useState(false);
  if (!data) return <div className="card"><Loading /></div>;
  const open = data.open;
  const myVote = open?.votes.find((v: any) => v.adminId === user.id);
  const approvedIds = new Set((open?.votes || []).filter((v: any) => v.approve).map((v: any) => v.adminId));

  async function run(fn: () => Promise<any>, ok: string) {
    setBusy(true);
    try { const r = await fn(); setData(r.status ?? r); toast(ok, 'ok'); return true; } catch (e: any) { toast(e.message, 'err'); return false; } finally { setBusy(false); }
  }
  const request = () => run(() => api('/data/wipe', { method: 'POST', body: form }), 'Request sent. Every admin must approve it.').then((ok) => ok && setForm({ ...form, reason: '', password: '' }));
  const sendVote = () => vote && run(() => api(`/data/wipe/${open.id}/vote`, { method: 'POST', body: vote }), vote.approve ? 'Your approval is recorded' : 'Request rejected').then((ok) => ok && setVote(null));
  const cancel = () => run(() => api(`/data/wipe/${open.id}/cancel`, { method: 'POST' }), 'Request cancelled');
  const execute = () => exec && run(() => api(`/data/wipe/${open.id}/execute`, { method: 'POST', body: { confirm: exec.confirm, password: exec.password } }), 'All selected data has been deleted').then((ok) => { if (ok) { setExec(null); reload(); } });

  return (
    <div className="card danger-card"><div className="card-h"><h3><Icon name="trash" /> Delete all data</h3><span className="small muted">Needs the approval of every active admin</span></div><div className="card-b">
      <div className="count-grid">{Object.entries(data.counts).map(([k, v]) => <div key={k}><span>{COUNT_LABEL[k] || k}</span><b className="num">{String(v)}</b></div>)}</div>

      {!open ? (
        <>
          <Note kind="b"><b>This cannot be undone.</b> Download the Excel backup above first. Users, settings, the sign-in history and the audit log are always kept, and the delete itself is written to the audit log.</Note>
          <Note kind="i"><b>Stock is never deleted.</b> Pieces, tag numbers, stock entries, suppliers, categories and types always stay, with their history. Pieces that were on a deleted estimate go back to stock.</Note>
          <div className="sec-t">What to delete</div>
          {Object.entries(data.scopes as Record<string, string>).map(([k, l]) => (
            <label key={k} className="chk"><input type="radio" name="scope" checked={form.scope === k} onChange={() => setForm({ ...form, scope: k })} /><span>{l}</span></label>
          ))}
          <label className="chk"><input type="checkbox" checked={form.resetNumbering} onChange={(e) => setForm({ ...form, resetNumbering: e.target.checked })} /><span>Restart bill, voucher and estimate numbers from 0001 (stock entry numbers continue) <span className="muted">(only when clearing test data before go-live – never after real bills were given to customers)</span></span></label>
          <label className="f"><span>Reason *</span><input className="in" value={form.reason} maxLength={300} onChange={(e) => setForm({ ...form, reason: e.target.value })} placeholder="e.g. Clearing test entries before go-live" /></label>
          <PasswordField label="Your password" value={form.password} onChange={(v) => setForm({ ...form, password: v })} />
          <Btn className="bad" busy={busy} disabled={form.reason.trim().length < 5 || !form.password} onClick={request}><Icon name="shield" />Ask all admins to approve</Btn>
        </>
      ) : (
        <>
          <div className={`wipe-req ${open.status}`}>
            <div className="row"><b>Request #{open.id}</b><span className={`chip ${open.status === 'approved' ? 'c-billed' : 'c-pending'}`}>{open.status === 'approved' ? 'Approved by all admins' : 'Waiting for approvals'}</span></div>
            <p className="small" style={{ margin: '6px 0' }}><b>{open.scopeLabel}</b>{open.resetNumbering && ' · numbering restarts at 0001'}</p>
            <p className="small muted" style={{ margin: 0 }}>Asked by {open.requestedBy} · {dt(open.requestedAt)} · expires {dt(open.expiresAt)} · “{open.reason}”</p>
            <ul className="approvals">{data.admins.map((a: any) => {
              const v = open.votes.find((x: any) => x.adminId === a.id);
              return <li key={a.id} className={v ? (v.approve ? 'yes' : 'no') : ''}><Icon name={v ? (v.approve ? 'check' : 'x') : 'clock'} />{a.name}{a.id === user.id && ' (you)'}<span>{v ? `${v.approve ? 'Approved' : 'Rejected'} · ${dt(v.at)}` : 'Waiting'}</span></li>;
            })}</ul>
          </div>
          <div className="row mt">
            {!myVote && <><Btn className="ok" busy={busy} onClick={() => setVote({ approve: true, note: '', password: '' })}><Icon name="check" />Approve</Btn>
              <Btn className="bad" busy={busy} onClick={() => setVote({ approve: false, note: '', password: '' })}><Icon name="x" />Reject</Btn></>}
            {open.status === 'approved' && approvedIds.size >= data.admins.length && <Btn className="bad" busy={busy} onClick={() => setExec({ confirm: '', password: '', backed: false })}><Icon name="trash" />Delete the data now</Btn>}
            {open.requestedById === user.id && <button className="btn" onClick={cancel} disabled={busy}>Cancel request</button>}
          </div>
        </>
      )}

      {!!data.history.length && <>
        <div className="sec-t mt">Earlier requests</div>
        <ul className="log">{data.history.map((h: any) => (
          <li key={h.id}><b>#{h.id} {h.status === 'executed' ? 'Deleted' : h.status === 'rejected' ? 'Rejected' : 'Cancelled'}</b> · {h.scopeLabel} · asked by {h.requestedBy} {dt(h.requestedAt)}
            {h.closedBy && <> · {h.closedBy}</>}{h.closeNote && <span className="muted"> · {h.closeNote}</span>}
            {h.summary && <div className="muted small">{Object.entries(h.summary).filter(([, n]) => Number(n) > 0).map(([t, n]) => `${TABLE_LABEL[t] || t} ${n}`).join(' · ') || 'Nothing to delete'}</div>}</li>))}</ul>
      </>}

      {vote && (
        <Modal title={vote.approve ? 'Approve deleting the data' : 'Reject the request'} onClose={() => setVote(null)}
          footer={<><button className="btn" onClick={() => setVote(null)}>Cancel</button><Btn className={vote.approve ? 'ok' : 'bad'} busy={busy} disabled={!vote.password} onClick={sendVote}>{vote.approve ? 'Approve' : 'Reject'}</Btn></>}>
          <p style={{ marginTop: 0 }}>{vote.approve ? <>You agree to delete: <b>{open.scopeLabel}</b>.</> : 'The request will be closed. Nothing is deleted.'}</p>
          {!vote.approve && <label className="f"><span>Note (optional)</span><input className="in" value={vote.note} onChange={(e) => setVote({ ...vote, note: e.target.value })} /></label>}
          <PasswordField label="Your password" value={vote.password} onChange={(v) => setVote({ ...vote, password: v })} autoFocus />
        </Modal>
      )}
      {exec && (
        <Modal title="Delete the data now" onClose={() => setExec(null)}
          footer={<><button className="btn" onClick={() => setExec(null)}>Cancel</button><Btn className="bad" busy={busy} disabled={!exec.backed || exec.confirm.trim().toUpperCase() !== 'DELETE ALL DATA' || !exec.password} onClick={execute}><Icon name="trash" />Delete permanently</Btn></>}>
          <Note kind="b">Deletes: <b>{open.scopeLabel}</b>. This cannot be undone.</Note>
          <label className="chk"><input type="checkbox" checked={exec.backed} onChange={(e) => setExec({ ...exec, backed: e.target.checked })} /><span>I have downloaded the Excel backup and kept the database backup.</span></label>
          <label className="f"><span>Type <b>DELETE ALL DATA</b> to confirm</span><input className="in" value={exec.confirm} onChange={(e) => setExec({ ...exec, confirm: e.target.value })} autoComplete="off" /></label>
          <PasswordField label="Your password" value={exec.password} onChange={(v) => setExec({ ...exec, password: v })} />
        </Modal>
      )}
    </div></div>
  );
}

export function DataTools() {
  return (
    <div className="grid">
      <div className="grid g2" style={{ alignItems: 'start' }}><Backup /><Registers /></div>
      <Wipe />
    </div>
  );
}
