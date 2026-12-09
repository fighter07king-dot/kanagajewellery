import { useState } from 'react';
import { api } from '../api';
import { dt, localDate } from '../lib/format';
import { Icon } from '../ui/Icon';
import { device, ROLE_TITLE } from '../ui/fields';
import { Confirm, Empty, Loading, Note, useApp, useLoad } from '../ui/kit';

const END: Record<string, string> = {
  logout: 'Signed out', idle: 'Timed out (no activity)', expired: 'Session expired', revoked: 'Ended by owner', replaced: 'Signed in on another device',
  password_change: 'Password changed', disabled: 'Account disabled', hours: 'Outside working hours', lock_failed: 'Wrong unlock password',
};
const REASON: Record<string, string> = {
  ok: 'Signed in', bad_password: 'Wrong password', unknown_user: 'Unknown username', wrong_counter: 'Wrong counter chosen', disabled: 'Account disabled',
  locked: 'Login locked', ip_blocked: 'Computer blocked', outside_hours: 'Outside working hours', bad_unlock: 'Wrong unlock password',
  bad_setup_code: 'Wrong setup code', admin_unlock: 'Unlocked by owner',
};
const tm = (v?: string | null) => (v ? new Date(v).toLocaleTimeString('en-IN', { hour: '2-digit', minute: '2-digit', hour12: true }) : '–');
const dur = (m: number) => (m < 60 ? `${m} min` : `${Math.floor(m / 60)} h ${m % 60} min`);

export function Security() {
  const { toast, user } = useApp();
  const [date, setDate] = useState(localDate());
  const [tab, setTab] = useState<'sessions' | 'attempts'>('sessions');
  const [failedOnly, setFailedOnly] = useState(false);
  const ov = useLoad(() => api<any>(`/security/overview?date=${date}`), [date]);
  const list = useLoad(() => api<any[]>(tab === 'sessions' ? `/security/sessions?date=${date}` : `/security/attempts?date=${date}&failed=${failedOnly ? 1 : 0}`), [date, tab, failedOnly]);
  const [ending, setEnding] = useState<any>(null);
  const reload = () => { ov.reload(); list.reload(); };

  async function end(s: any) { try { await api(`/security/sessions/${s.id}/end`, { method: 'POST' }); toast(`${s.name} has been signed out`, 'ok'); reload(); } catch (e: any) { toast(e.message, 'err'); } }
  async function unlock(username: string) { try { await api('/security/unlock', { method: 'POST', body: { username } }); toast(`${username} can sign in again`, 'ok'); reload(); } catch (e: any) { toast(e.message, 'err'); } }
  const o = ov.data;

  return (
    <>
      <div className="row" style={{ marginBottom: 16 }}>
        <label className="small muted" htmlFor="sd">Date</label>
        <input id="sd" className="in" type="date" value={date} max={localDate()} onChange={(e) => setDate(e.target.value || localDate())} style={{ width: 'auto', height: 40 }} />
        <button className="btn sm right" onClick={reload}><Icon name="refresh" />Refresh</button>
      </div>
      {!o ? <Loading /> : (
        <>
          <div className="grid g4">
            <div className="card kpi hl"><span>Signed in now</span><b className="num">{o.activeNow}</b><small>Open sessions across all counters</small></div>
            <div className="card kpi"><span>Sign-ins on this day</span><b className="num">{o.signIns}</b><small>Successful</small></div>
            <div className="card kpi"><span>Failed attempts</span><b className="num" style={{ color: o.failed ? 'var(--bad)' : undefined }}>{o.failed}</b><small>Wrong password, wrong counter, blocked</small></div>
            <div className="card kpi"><span>Locked logins</span><b className="num" style={{ color: o.locked.length ? 'var(--bad)' : undefined }}>{o.locked.length}</b><small>Unlock below if it was a genuine mistake</small></div>
          </div>
          {o.encryption && (
            o.encryption.thisConnection && o.encryption.forceHttps && !o.plainSignIns ? (
              <div className="mt"><Note kind="o"><b>Connection encrypted.</b> This screen is using HTTPS and the server refuses unencrypted connections from other computers. Passwords, bills, seller photos and ID details are encrypted on the way.</Note></div>
            ) : (
              <div className="mt"><Note kind="w">
                <b>Encryption needs attention.</b>{' '}
                {!o.encryption.thisConnection && 'This screen is open over plain http, so it is not encrypted. '}
                {!o.encryption.forceHttps && 'The server still accepts unencrypted connections (FORCE_HTTPS is off). '}
                {o.plainSignIns > 0 && `${o.plainSignIns} sign-in${o.plainSignIns > 1 ? 's' : ''} on this day came over plain http from another computer. `}
                Follow <b>docs/HTTPS.md</b> to switch every counter and phone to the secure https:// address.
              </Note></div>
            )
          )}
          {o.locked.length > 0 && (
            <div className="card mt"><div className="card-h"><h3>Locked logins</h3><span className="small muted">Locked for 15 minutes after 5 wrong passwords</span></div>
              {o.locked.map((l: any) => (
                <div className="qcard" key={l.username}><div><b>{l.username}</b><div className="meta"><span>{l.fails} wrong attempts</span><span>Last at {tm(l.lastAt)}</span></div></div>
                  <button className="btn sm gold" onClick={() => unlock(l.username)}><Icon name="key" />Unlock</button></div>
              ))}
            </div>
          )}
          <div className="card mt"><div className="card-h"><h3>Staff timing</h3><span className="small muted">First sign-in, last sign-out and total time signed in</span></div>
            {!o.staff.length ? <Empty text="Nobody signed in on this day" icon="clock" /> : (
              <div className="scroll"><table className="t">
                <thead><tr><th>Staff</th><th>Counter</th><th>First sign-in</th><th>Last sign-out</th><th className="r">Sessions</th><th className="r">Time signed in</th></tr></thead>
                <tbody>{o.staff.map((s: any) => (
                  <tr key={s.id}><td><b>{s.name}</b></td><td>{ROLE_TITLE[s.role]}</td><td className="num">{tm(s.firstIn)}</td>
                    <td>{s.activeNow ? <span className="chip c-billed">Signed in now</span> : <span className="num">{tm(s.lastOut)}</span>}</td>
                    <td className="r">{s.sessions}</td><td className="r num">{dur(s.minutes)}</td></tr>))}</tbody>
              </table></div>)}
          </div>
        </>
      )}
      <div className="card mt">
        <div className="card-h">
          <div className="tabs"><button className={`tab ${tab === 'sessions' ? 'on' : ''}`} onClick={() => setTab('sessions')}>Sessions</button><button className={`tab ${tab === 'attempts' ? 'on' : ''}`} onClick={() => setTab('attempts')}>All sign-in attempts</button></div>
          {tab === 'attempts' && <label className="chk right" style={{ margin: 0 }}><input type="checkbox" checked={failedOnly} onChange={(e) => setFailedOnly(e.target.checked)} /><span>Failed only</span></label>}
        </div>
        {list.loading && !list.data ? <Loading /> : !list.data?.length ? <Empty text="Nothing recorded for this day" icon="activity" /> : tab === 'sessions' ? (
          <div className="scroll"><table className="t">
            <thead><tr><th>Staff</th><th>Signed in</th><th>Signed out</th><th>Duration</th><th>How it ended</th><th>Computer</th><th /></tr></thead>
            <tbody>{list.data.map((s) => (
              <tr key={s.id}>
                <td><b>{s.name}</b><div className="small muted">{ROLE_TITLE[s.role]} · {s.username}</div></td>
                <td className="num">{tm(s.signedIn)}</td>
                <td>{s.signedOut ? <span className="num">{tm(s.signedOut)}</span> : <span className="chip c-billed">Active</span>}</td>
                <td className="num">{dur(s.minutes)}</td>
                <td className="small">{s.endReason ? END[s.endReason] : `Last activity ${tm(s.lastSeen)}`}{s.endedBy ? ` (${s.endedBy})` : ''}</td>
                <td className="small">{device(s.userAgent)}<div className="muted num">{s.ip || '–'}</div></td>
                <td className="r">{!s.signedOut && s.id !== user.sessionId && <button className="btn sm bad" onClick={() => setEnding(s)}>Sign out</button>}{s.id === user.sessionId && <span className="small muted">This device</span>}</td>
              </tr>))}</tbody>
          </table></div>
        ) : (
          <div className="scroll"><table className="t">
            <thead><tr><th>Time</th><th>Username</th><th>Counter</th><th>Result</th><th>Computer</th></tr></thead>
            <tbody>{list.data.map((a) => (
              <tr key={a.id}>
                <td className="num">{dt(a.at)}</td>
                <td><b>{a.username}</b>{a.name && <div className="small muted">{a.name}</div>}</td>
                <td>{a.counter ? ROLE_TITLE[a.counter] : '–'}</td>
                <td>{a.success ? <span className="chip c-billed">{REASON[a.reason] || a.reason}</span> : <span className="chip c-rejected">{REASON[a.reason] || a.reason}</span>}{a.byUser && <div className="small muted">by {a.byUser}</div>}</td>
                <td className="small">{a.userAgent ? device(a.userAgent) : '–'}<div className="muted num">{a.ip || '–'}</div></td>
              </tr>))}</tbody>
          </table></div>
        )}
      </div>
      {ending && <Confirm title={`Sign out ${ending.name}?`} message="Their screen will return to the sign-in page immediately. Unsaved work on that screen will be lost." okLabel="Sign out" danger onClose={() => setEnding(null)} onOk={() => end(ending)} />}
    </>
  );
}
