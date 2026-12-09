import { useState } from 'react';
import { api } from '../api';
import { dt } from '../lib/format';
import type { Role } from '../lib/types';
import { Icon } from '../ui/Icon';
import { Btn, Loading, Modal, useApp, useLoad } from '../ui/kit';

type Edit = { id?: number; username: string; name: string; role: Role; password: string; active: boolean; mobile: string; designation: string; shiftStart: string; shiftEnd: string };
type Made = { name: string; username: string; password: string; mobile: string; designation: string };
const ROLE_NAME: Record<string, string> = { admin: 'Admin', pricing: 'Pricing', cashier: 'Cashier', staff: 'Attendance only', inventory: 'Inventory' };

/** Owner adds several salespeople at once; the server makes usernames and temporary passwords, shown once as login slips. */
function BulkAdd({ onClose, onDone }: { onClose: () => void; onDone: () => void }) {
  const { toast, meta } = useApp();
  const [rows, setRows] = useState([{ name: '', mobile: '', designation: 'Salesperson' }, { name: '', mobile: '', designation: 'Salesperson' }, { name: '', mobile: '', designation: 'Salesperson' }]);
  const [made, setMade] = useState<Made[] | null>(null);
  const [busy, setBusy] = useState(false);
  const set = (i: number, k: 'name' | 'mobile' | 'designation', v: string) => setRows(rows.map((r, j) => (j === i ? { ...r, [k]: v } : r)));
  const filled = rows.filter((r) => r.name.trim());
  async function save() {
    setBusy(true);
    try {
      const r = await api<Made[]>('/users/bulk', { method: 'POST', body: { role: 'staff', employees: filled.map((x) => ({ name: x.name.trim(), mobile: x.mobile.replace(/\D/g, ''), designation: x.designation.trim() })) } });
      setMade(r); onDone(); toast(`${r.length} employee login${r.length === 1 ? '' : 's'} created`, 'ok');
    } catch (e: any) { toast(e.message, 'err'); } finally { setBusy(false); }
  }
  if (made) return (
    <Modal wide title="Login slips – give each person their own" onClose={onClose} footer={<><button className="btn" onClick={() => window.print()}><Icon name="print" />Print slips</button><button className="btn pri" onClick={onClose}>Done</button></>}>
      <p className="small muted" style={{ marginTop: 0 }}>These temporary passwords are shown <b>only now</b>. Each person signs in on their phone with <b>Attendance</b>, then sets their own password.</p>
      <div className="slips">{made.map((m) => (
        <div className="slip" key={m.username}>
          <b className="slip-shop">{meta.settings.shopName}</b>
          <div className="slip-name">{m.name}<small>{m.designation}</small></div>
          <div className="slip-row"><span>Counter</span><b>Attendance</b></div>
          <div className="slip-row"><span>Username</span><b className="num">{m.username}</b></div>
          <div className="slip-row"><span>Temporary password</span><b className="num">{m.password}</b></div>
          <small className="muted">Open {location.origin} on your phone</small>
        </div>))}</div>
    </Modal>
  );
  return (
    <Modal wide title="Add salespeople / staff" onClose={onClose} footer={<><button className="btn" onClick={onClose}>Cancel</button><Btn className="pri" busy={busy} disabled={!filled.length} onClick={save}><Icon name="check" />Create {filled.length || ''} login{filled.length === 1 ? '' : 's'}</Btn></>}>
      <p className="small muted" style={{ marginTop: 0 }}>Each person gets their <b>own login</b> for attendance (check in / check out with location). Usernames and temporary passwords are made for you.</p>
      <div className="scroll"><table className="t bulk-t">
        <thead><tr><th>#</th><th>Full name *</th><th>Mobile</th><th>Designation</th><th /></tr></thead>
        <tbody>{rows.map((r, i) => (
          <tr key={i}><td className="muted">{i + 1}</td>
            <td><input className="in" value={r.name} maxLength={60} onChange={(e) => set(i, 'name', e.target.value)} placeholder="e.g. Ravi Kumar" /></td>
            <td><input className="in" value={r.mobile} inputMode="numeric" maxLength={10} onChange={(e) => set(i, 'mobile', e.target.value)} placeholder="10 digits" /></td>
            <td><input className="in" list="desig" value={r.designation} maxLength={40} onChange={(e) => set(i, 'designation', e.target.value)} /></td>
            <td>{rows.length > 1 && <button className="btn sm" aria-label="Remove row" onClick={() => setRows(rows.filter((_, j) => j !== i))}><Icon name="x" /></button>}</td></tr>))}</tbody>
      </table></div>
      <datalist id="desig"><option value="Salesperson" /><option value="Senior salesperson" /><option value="Floor manager" /><option value="Helper" /><option value="Security" /><option value="Accountant" /></datalist>
      <button className="btn sm mt" onClick={() => setRows([...rows, { name: '', mobile: '', designation: 'Salesperson' }])}><Icon name="plus" />Add row</button>
    </Modal>
  );
}

export function Users() {
  const { user: me, toast } = useApp();
  const { data, loading, reload } = useLoad(() => api<any[]>('/users'), []);
  const [edit, setEdit] = useState<Edit | null>(null);
  const [bulk, setBulk] = useState(false);
  const [busy, setBusy] = useState(false);

  async function save() {
    if (!edit) return;
    setBusy(true);
    try {
      if (edit.id) await api(`/users/${edit.id}`, { method: 'PATCH', body: { name: edit.name, role: edit.id === me.id ? undefined : edit.role, active: edit.id === me.id ? undefined : edit.active, password: edit.password || undefined, mobile: edit.mobile, designation: edit.designation, shiftStart: edit.shiftStart, shiftEnd: edit.shiftEnd } });
      else await api('/users', { method: 'POST', body: { username: edit.username, name: edit.name, role: edit.role, password: edit.password, mobile: edit.mobile, designation: edit.designation } });
      toast('User saved', 'ok'); setEdit(null); reload();
    } catch (e: any) { toast(e.message, 'err'); } finally { setBusy(false); }
  }
  const self = edit?.id === me.id;

  return (
    <>
      <div className="card">
        <div className="card-h"><h3>Staff logins</h3><span className="small muted">New and reset passwords must be changed by the person at first sign-in</span>
          <div className="sp"><button className="btn sm gold" onClick={() => setBulk(true)}><Icon name="users" />Add salespeople</button><button className="btn sm pri" onClick={() => setEdit({ username: '', name: '', role: 'staff', password: '', active: true, mobile: '', designation: 'Salesperson', shiftStart: '', shiftEnd: '' })}><Icon name="plus" />Add user</button></div></div>
        {loading && !data ? <Loading /> : (
          <div className="scroll"><table className="t">
            <thead><tr><th>Name</th><th>Username</th><th>Login</th><th>Last sign-in</th><th>Status</th><th /></tr></thead>
            <tbody>{(data || []).map((u) => (
              <tr key={u.id}>
                <td><b>{u.name}</b>{u.id === me.id && <span className="small muted"> (you)</span>}<div className="small muted">{[u.designation, u.mobile, u.shiftStart ? `Shift ${u.shiftStart}–${u.shiftEnd}` : ''].filter(Boolean).join(' · ')}</div></td>
                <td className="num">{u.username}</td>
                <td>{ROLE_NAME[u.role] || u.role}</td>
                <td className="small">{u.lastLoginAt ? dt(u.lastLoginAt) : 'Never'}</td>
                <td>{!u.active ? <span className="chip c-sold">Disabled</span> : u.mustChangePassword ? <span className="chip c-pending">Must set password</span> : u.online ? <span className="chip c-billed">Signed in now</span> : <span className="chip c-approved">Active</span>}</td>
                <td className="r"><button className="btn sm" onClick={() => setEdit({ id: u.id, username: u.username, name: u.name, role: u.role, password: '', active: u.active, mobile: u.mobile || '', designation: u.designation || '', shiftStart: u.shiftStart || '', shiftEnd: u.shiftEnd || '' })}>Edit</button></td>
              </tr>))}</tbody>
          </table></div>
        )}
      </div>
      {edit && (
        <Modal title={edit.id ? `Edit ${edit.name}` : 'Add user'} onClose={() => setEdit(null)} footer={<><button className="btn" onClick={() => setEdit(null)}>Cancel</button><Btn className="pri" busy={busy} onClick={save}>Save</Btn></>}>
          <label className="f"><span>Full name *</span><input className="in" value={edit.name} onChange={(e) => setEdit({ ...edit, name: e.target.value })} /></label>
          <div className="grid g2" style={{ gap: '0 16px' }}>
            <label className="f"><span>Username *</span><input className="in" value={edit.username} readOnly={!!edit.id} onChange={(e) => setEdit({ ...edit, username: e.target.value.toLowerCase() })} /></label>
            <label className="f"><span>Counter</span><select className="in" value={edit.role} disabled={self} onChange={(e) => { const role = e.target.value as Role; setEdit({ ...edit, role, designation: role === 'inventory' && (!edit.designation || edit.designation === 'Salesperson') ? 'Inventory manager' : edit.designation }); }}><option value="admin">Admin</option><option value="pricing">Pricing</option><option value="cashier">Cashier</option><option value="inventory">Inventory manager – stock in &amp; tags</option><option value="staff">Salesperson / staff – attendance only</option></select></label>
          </div>
          <div className="grid g2" style={{ gap: '0 16px' }}>
            <label className="f"><span>Mobile</span><input className="in" inputMode="numeric" maxLength={10} value={edit.mobile} onChange={(e) => setEdit({ ...edit, mobile: e.target.value.replace(/\D/g, '') })} /></label>
            <label className="f"><span>Designation</span><input className="in" list="desig1" maxLength={40} value={edit.designation} onChange={(e) => setEdit({ ...edit, designation: e.target.value })} /><datalist id="desig1"><option value="Salesperson" /><option value="Senior salesperson" /><option value="Floor manager" /><option value="Helper" /><option value="Cashier" /><option value="Accountant" /><option value="Inventory manager" /></datalist></label>
          </div>
          {edit.id && edit.role !== 'admin' && (
            <div className="shift-box">
              <div className="grid g2 tight">
                <label className="f"><span>Shift start</span><input className="in" type="time" value={edit.shiftStart} onChange={(e) => setEdit({ ...edit, shiftStart: e.target.value })} /></label>
                <label className="f"><span>Shift end</span><input className="in" type="time" value={edit.shiftEnd} onChange={(e) => setEdit({ ...edit, shiftEnd: e.target.value })} /></label>
              </div>
              <p className="hint-row">Leave both blank to use the shop timings from Attendance → Settings.{(edit.shiftStart || edit.shiftEnd) && <> <button type="button" className="linkbtn" onClick={() => setEdit({ ...edit, shiftStart: '', shiftEnd: '' })}>Use shop timings</button></>}</p>
            </div>
          )}
          <label className="f"><span>{edit.id ? 'Reset password (leave blank to keep)' : 'Temporary password *'}</span><input className="in" type="password" autoComplete="new-password" value={edit.password} onChange={(e) => setEdit({ ...edit, password: e.target.value })} /></label>
          {edit.role === 'inventory' && <p className="hint-row" style={{ marginTop: -6 }}>An inventory login records stock coming in, prints tags and links RFID tags. It cannot see bills, customers or reports.</p>}
          {edit.role === 'staff' && <p className="hint-row" style={{ marginTop: -6 }}>An attendance login (salesperson / staff) can only check in and check out with location. It cannot see bills, prices or reports.</p>}
          <p className="hint-row" style={{ marginTop: -6 }}>At least 8 characters with letters and numbers. The person must choose their own password at first sign-in. A reset signs them out everywhere.</p>
          {!self && edit.id && <label className="chk"><input type="checkbox" checked={edit.active} onChange={(e) => setEdit({ ...edit, active: e.target.checked })} /><span>Account active (disabling signs the person out immediately)</span></label>}
        </Modal>
      )}
      {bulk && <BulkAdd onClose={() => setBulk(false)} onDone={reload} />}
    </>
  );
}
