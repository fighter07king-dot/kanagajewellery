import { useEffect, useState } from 'react';
import { api } from '../api';
import type { Settings } from '../lib/types';
import { Icon } from '../ui/Icon';
import { Btn, Loading, Note, useApp, useLoad } from '../ui/kit';
import { ApprovalSwitches } from './Approvals';

export function SettingsPage() {
  const { toast, refreshMeta } = useApp();
  const { data, loading } = useLoad(() => api<Settings>('/settings'), []);
  const [f, setF] = useState<Settings | null>(null);
  const [busy, setBusy] = useState(false);
  useEffect(() => { if (data) setF(data); }, [data]);

  async function save() {
    if (!f) return;
    setBusy(true);
    try { setF(await api<Settings>('/settings', { method: 'PUT', body: f })); toast('Shop details saved', 'ok'); refreshMeta(); }
    catch (e: any) { toast(e.message, 'err'); } finally { setBusy(false); }
  }
  if (loading || !f) return <Loading />;
  const set = (k: keyof Settings, v: string) => setF({ ...f, [k]: v } as Settings);
  return (
    <div className="split">
      <div className="card"><div className="card-h"><h3>Shop details printed on bills</h3></div><div className="card-b">
        <label className="f"><span>Shop name</span><input className="in" value={f.shopName} onChange={(e) => set('shopName', e.target.value)} /></label>
        <label className="f"><span>Address</span><input className="in" value={f.address} onChange={(e) => set('address', e.target.value)} /></label>
        <div className="grid g2" style={{ gap: '0 16px' }}>
          <label className="f"><span>Phone</span><input className="in" value={f.phone} onChange={(e) => set('phone', e.target.value)} /></label>
          <label className="f"><span>GSTIN</span><input className="in" value={f.gstin} maxLength={15} style={{ textTransform: 'uppercase' }} onChange={(e) => set('gstin', e.target.value.toUpperCase())} /></label>
        </div>
        <label className="f"><span>GST on jewellery (%)</span><input className="in r" inputMode="decimal" style={{ maxWidth: 160 }} value={String(f.gstPct)} onChange={(e) => set('gstPct', e.target.value)} /></label>
        <label className="f"><span>Terms printed on bills</span><textarea className="in" rows={3} value={f.terms} onChange={(e) => set('terms', e.target.value)} /></label>
        <Btn className="pri" busy={busy} onClick={save}><Icon name="check" />Save details</Btn>
      </div></div>
      <div className="grid">
      <div className="card"><div className="card-h"><h3>Owner approvals</h3></div><div className="card-b"><ApprovalSwitches /></div></div>
      <SecurityCard />
      <div className="card"><div className="card-h"><h3>Data safety</h3></div><div className="card-b">
        <Note kind="i">All bills, vouchers and records are stored in the PostgreSQL database on the shop server – not in the browser. Any counter computer can be replaced without losing data.</Note>
        <p className="small muted">Daily backups are taken by the server’s backup script (see the install guide). Keep one copy outside the shop, such as a pen drive or cloud folder.</p>
        <p className="small muted">Bills and vouchers cannot be edited or deleted one by one, by anyone. To download everything as Excel or PDF, or to delete all data with the approval of every admin, open <b>Backup &amp; data</b>. Every action is recorded in the Audit log.</p>
      </div></div>
      </div>
    </div>
  );
}

function SecurityCard() {
  const { toast, refreshMeta } = useApp();
  const { data, setData } = useLoad(() => api<any>('/security/settings'), []);
  const [busy, setBusy] = useState(false);
  if (!data) return <div className="card"><Loading /></div>;
  const set = (k: string, v: any) => setData({ ...data, [k]: v });
  async function save() {
    setBusy(true);
    try { setData(await api('/security/settings', { method: 'PUT', body: data })); toast('Security settings saved', 'ok'); refreshMeta(); }
    catch (e: any) { toast(e.message, 'err'); } finally { setBusy(false); }
  }
  return (
    <div className="card"><div className="card-h"><h3>Sign-in security</h3></div><div className="card-b">
      <div className="grid g2" style={{ gap: '0 16px' }}>
        <label className="f"><span>Lock screen after (minutes idle)</span><input className="in r" inputMode="numeric" value={data.lockMinutes} onChange={(e) => set('lockMinutes', e.target.value)} /></label>
        <label className="f"><span>Sign out after (minutes idle)</span><input className="in r" inputMode="numeric" value={data.sessionIdleMinutes} onChange={(e) => set('sessionIdleMinutes', e.target.value)} /></label>
        <label className="f"><span>Staff may sign in from</span><input className="in" type="time" value={data.staffHoursFrom || ''} onChange={(e) => set('staffHoursFrom', e.target.value)} /></label>
        <label className="f"><span>until</span><input className="in" type="time" value={data.staffHoursTo || ''} onChange={(e) => set('staffHoursTo', e.target.value)} /></label>
      </div>
      <p className="hint-row" style={{ marginTop: -6 }}>Leave both times empty to allow sign-in at any time. The owner can always sign in.</p>
      <label className="chk"><input type="checkbox" checked={data.singleSession} onChange={(e) => set('singleSession', e.target.checked)} /><span>One device per login – signing in elsewhere signs out the old device</span></label>
      <Btn className="pri" busy={busy} onClick={save}><Icon name="shield" />Save security settings</Btn>
    </div></div>
  );
}
