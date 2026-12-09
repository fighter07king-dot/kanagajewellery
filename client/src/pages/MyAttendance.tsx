import { useCallback, useEffect, useRef, useState } from 'react';
import { api } from '../api';
import { dOnly } from '../lib/format';
import type { AttMe, AttRecord, User } from '../lib/types';
import { PhotoCapture } from '../ui/Camera';
import { BrandMark, Icon } from '../ui/Icon';
import { useClock } from '../ui/fields';
import { Btn, Empty, Loading, Note, useApp } from '../ui/kit';

type Toast = (msg: string, kind?: 'ok' | 'err' | '') => void;
export interface Fix { lat: number; lng: number; accuracy: number; ageMs: number }

export const time12 = (v: string | null | undefined) => (v ? new Date(v).toLocaleTimeString('en-IN', { hour: '2-digit', minute: '2-digit', hour12: true }) : '–');
export const hm = (mins: number | null | undefined) => (mins == null ? '–' : `${Math.floor(mins / 60)} h ${String(mins % 60).padStart(2, '0')} m`);
/** '09:30' → '9:30 AM' */
export const t12 = (hhmm: string | null | undefined) => {
  if (!hhmm) return '–';
  const [h, m] = hhmm.split(':').map(Number);
  return `${((h + 11) % 12) + 1}:${String(m).padStart(2, '0')} ${h < 12 ? 'AM' : 'PM'}`;
};
/** 75 → '1 h 15 m', 12 → '12 min' */
export const mins = (n: number) => (n >= 60 ? `${Math.floor(n / 60)} h ${String(n % 60).padStart(2, '0')} m` : `${n} min`);
export const WEEKDAYS = ['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun'];

/** On time / late / early chips for one attendance day. */
export function TimeTags({ r }: { r: Pick<AttRecord, 'lateMin' | 'earlyMin' | 'checkOutAt'> }) {
  return (
    <>
      {r.lateMin != null && (r.lateMin > 0 ? <span className="chip c-pending">Late {mins(r.lateMin)}</span> : <span className="chip c-billed">On time</span>)}
      {r.checkOutAt && r.earlyMin != null && r.earlyMin > 0 && <> <span className="chip c-rejected">Left {mins(r.earlyMin)} early</span></>}
    </>
  );
}

/**
 * For the owner setting the shop point: reads the location for up to `waitMs` and returns the best reading,
 * whatever its accuracy (laptops often give ±100–300 m; the owner decides whether to keep it).
 */
export function bestFix(onProgress: (acc: number) => void, waitMs = 20000): Promise<Fix> {
  return new Promise((resolve, reject) => {
    if (!('geolocation' in navigator)) { reject(new Error('This browser cannot share the location.')); return; }
    if (!window.isSecureContext) { reject(new Error('Location works only on a secure (https://) address.')); return; }
    let best: GeolocationPosition | null = null;
    let done = false;
    const finish = (err?: string) => {
      if (done) return;
      done = true; navigator.geolocation.clearWatch(id); clearTimeout(t);
      if (!err && best) resolve({ lat: best.coords.latitude, lng: best.coords.longitude, accuracy: Math.round(best.coords.accuracy), ageMs: Math.max(0, Date.now() - best.timestamp) });
      else reject(new Error(err || 'Could not get the location. Turn on Location and try again, or paste the shop point from Google Maps.'));
    };
    const id = navigator.geolocation.watchPosition((p) => {
      if (!best || p.coords.accuracy < best.coords.accuracy) best = p;
      onProgress(Math.round(best.coords.accuracy));
      if (best.coords.accuracy <= 15) finish();
    }, (e) => {
      if (e.code === e.PERMISSION_DENIED) finish('Location permission is blocked. Allow location for this site in the browser settings, then try again.');
    }, { enableHighAccuracy: true, maximumAge: 0, timeout: waitMs });
    const t = setTimeout(() => finish(best ? undefined : 'No location reading. Turn on Location and try again, or paste the shop point from Google Maps.'), waitMs);
  });
}

/**
 * Reads the phone's GPS until the reading is accurate enough. Uses high accuracy and never a cached position.
 * Resolves early once the reading is within `good` metres; otherwise uses the best reading within `limit` after `waitMs`.
 */
export function getFix(limit: number, onProgress: (acc: number) => void, waitMs = 20000): Promise<Fix> {
  return new Promise((resolve, reject) => {
    if (!('geolocation' in navigator)) { reject(new Error('This browser cannot share the location. Use Chrome on the phone.')); return; }
    if (!window.isSecureContext) { reject(new Error('Location works only on a secure (https://) address. Ask the owner to open the app through https.')); return; }
    const good = Math.min(limit, 30);
    let best: GeolocationPosition | null = null;
    let done = false;
    const finish = (ok: boolean, err?: string) => {
      if (done) return;
      done = true; navigator.geolocation.clearWatch(id); clearTimeout(t);
      if (ok && best) resolve({ lat: best.coords.latitude, lng: best.coords.longitude, accuracy: Math.round(best.coords.accuracy * 10) / 10, ageMs: Math.max(0, Date.now() - best.timestamp) });
      else reject(new Error(err || 'Could not get your location.'));
    };
    const id = navigator.geolocation.watchPosition((p) => {
      if (!best || p.coords.accuracy < best.coords.accuracy) best = p;
      onProgress(Math.round(best.coords.accuracy));
      if (best.coords.accuracy <= good) finish(true);
    }, (e) => {
      if (e.code === e.PERMISSION_DENIED) finish(false, 'Location permission is blocked. Allow location for this site in the browser settings, then try again.');
      else if (e.code === e.POSITION_UNAVAILABLE) finish(false, 'Location is off or not available. Turn on Location (GPS) on the phone and try again.');
    }, { enableHighAccuracy: true, maximumAge: 0, timeout: waitMs });
    const t = setTimeout(() => {
      if (best && best.coords.accuracy <= limit) finish(true);
      else finish(false, best ? `GPS is not accurate enough (±${Math.round(best.coords.accuracy)} m, needs ±${limit} m). Step near a window or outside and try again.` : 'No GPS reading. Turn on Location (GPS) and try again.');
    }, waitMs);
  });
}

function statusOf(t: AttRecord | null, me: AttMe) {
  const tm = me.timing;
  if (!t) {
    if (me.clock < tm.opensAt) return { key: 'early', title: 'Not checked in yet', sub: `Check-in opens at ${t12(tm.opensAt)}.` };
    if (me.clock >= tm.end) return { key: 'closed', title: 'Not checked in today', sub: `Check-in closed at ${t12(tm.end)}.` };
    return { key: 'none', title: 'Not checked in yet', sub: me.clock > tm.start ? `Your timing started at ${t12(tm.start)}.` : `Your timing starts at ${t12(tm.start)}.` };
  }
  const late = t.lateMin ? ` · ${mins(t.lateMin)} late` : t.lateMin === 0 ? ' · on time' : '';
  if (!t.checkOutAt) return { key: 'in', title: `Checked in at ${time12(t.checkInAt)}${late}`, sub: `At work for ${hm(t.minutes)}. Check out after ${t12(t.schedEnd || tm.end)}.` };
  const early = t.earlyMin ? ` · left ${mins(t.earlyMin)} early` : '';
  return { key: 'done', title: `Day complete · ${hm(t.minutes)}`, sub: `${time12(t.checkInAt)} – ${time12(t.checkOutAt)}${late}${early}${t.outManual ? ' · check-out entered by the owner' : ''}` };
}

/** Check-in / check-out panel. Used by attendance-only staff and by pricing / cashier staff. */
export function AttendancePanel({ toast }: { toast: Toast }) {
  const [me, setMe] = useState<AttMe | null>(null);
  const [selfie, setSelfie] = useState<string | null>(null);
  const [busy, setBusy] = useState<'in' | 'out' | null>(null);
  const [gps, setGps] = useState<number | null>(null);
  const [err, setErr] = useState('');
  const now = useClock(1000);
  const alive = useRef(true);
  useEffect(() => () => { alive.current = false; }, []);

  const load = useCallback(async () => {
    try { setMe(await api<AttMe>('/attendance/me')); } catch (e: any) { toast(e.message, 'err'); }
  }, [toast]);
  useEffect(() => { load(); const t = setInterval(load, 60000); return () => clearInterval(t); }, [load]);

  async function punch(action: 'in' | 'out') {
    if (!me) return;
    setErr('');
    if (action === 'in' && me.rules.selfieRequired && !selfie) { setErr('Take your selfie first.'); return; }
    setBusy(action); setGps(null);
    try {
      const fix = await getFix(me.rules.maxAccuracyM, (a) => alive.current && setGps(a));
      const r = await api<AttMe>('/attendance/punch', { method: 'POST', body: { action, ...fix, selfie: action === 'in' ? selfie : null } });
      if (!alive.current) return;
      setMe(r); setSelfie(null);
      const where = r.distance != null ? ` · ${Math.round(r.distance)} m from the shop` : '';
      toast(action === 'in' ? `Checked in${where}` : `Checked out${where}`, 'ok');
    } catch (e: any) {
      if (alive.current) { setErr(e.message); toast(e.message, 'err'); load(); }
    } finally { if (alive.current) { setBusy(null); setGps(null); } }
  }

  if (!me) return <Loading />;
  const st = statusOf(me.today, me);
  const r = me.rules;
  const tm = me.timing;
  const blocked = r.geofence && !r.locationSet;
  return (
    <div className="att">
      <div className={`att-card st-${st.key}`}>
        <div className="att-clock">
          <b className="num">{now.toLocaleTimeString('en-IN', { hour: '2-digit', minute: '2-digit', second: '2-digit', hour12: true })}</b>
          <span>{now.toLocaleDateString('en-IN', { weekday: 'long', day: 'numeric', month: 'long', year: 'numeric' })}</span>
        </div>
        <dl className="att-timing">
          <div><dt>Your timing</dt><dd className="num">{t12(tm.start)} – {t12(tm.end)}</dd></div>
          <div><dt>Grace</dt><dd className="num">{tm.graceMin} min</dd></div>
          <div><dt>Check-in from</dt><dd className="num">{t12(tm.opensAt)}</dd></div>
        </dl>
        {tm.todayOff && !me.today && <Note kind="i">Today is the weekly holiday. Check in only if you are working today.</Note>}
        <div className="att-status"><span className="att-dot" /><div><b>{st.title}</b><small>{st.sub}</small></div></div>

        {blocked ? <Note kind="w">The owner has not set the shop location yet. Attendance cannot be marked until it is set.</Note> : st.key === 'done' ? (
          <div className="att-done"><Icon name="check" />Attendance complete for today</div>
        ) : st.key === 'early' || st.key === 'closed' ? null : (
          <>
            {st.key === 'none' && r.selfieRequired && (
              <PhotoCapture label="Selfie" hint="Required to check in" value={selfie} onChange={setSelfie} facing="user" guide="face" required allowUpload={false} prompt="Take your selfie" />
            )}
            <Btn className={`att-go ${st.key === 'none' ? 'pri' : 'gold'}`} busy={!!busy} onClick={() => punch(st.key === 'none' ? 'in' : 'out')}>
              <Icon name={st.key === 'none' ? 'login' : 'logout'} />
              {busy ? (gps != null ? `Checking location · GPS ±${gps} m` : 'Getting your location…') : st.key === 'none' ? 'Check in' : 'Check out'}
            </Btn>
          </>
        )}
        {err && <div className="auth-err" role="alert" style={{ marginTop: 12 }}><Icon name="warn" /><span>{err}</span></div>}
        <p className="att-rule"><Icon name="pin" />
          {r.geofence
            ? <>The time and your location are saved when you press the button. Accepted only inside {r.label || 'the shop'} (within {r.radiusM} m).</>
            : <>The time and your location are saved when you press the button.</>}
        </p>
      </div>

      <div className="card mt"><div className="card-h"><h3>My last 31 days</h3><span className="small muted">{me.history.length} day{me.history.length === 1 ? '' : 's'} present</span></div>
        {!me.history.length ? <Empty icon="pin" text="No attendance yet" /> : (
          <div className="scroll"><table className="t">
            <thead><tr><th>Date</th><th>Check in</th><th>Check out</th><th>Status</th><th className="r">Hours</th></tr></thead>
            <tbody>{me.history.map((h) => (
              <tr key={h.id}><td className="num" data-l="Date">{dOnly(h.day)}</td><td className="num" data-l="Check in">{time12(h.checkInAt)}</td>
                <td className="num" data-l="Check out">{h.checkOutAt ? time12(h.checkOutAt) : h.day === me.date ? <span className="chip c-approved">At work</span> : <span className="chip c-rejected">Not checked out</span>}{h.outManual && <div className="small muted">Entered by owner</div>}</td>
                <td data-l="Status"><TimeTags r={h} /></td>
                <td className="r num" data-l="Hours">{hm(h.minutes)}</td></tr>))}</tbody>
          </table></div>)}
      </div>
    </div>
  );
}

/** Menu page for pricing / cashier staff. */
export function MyAttendance() {
  const { toast } = useApp();
  return <AttendancePanel toast={toast} />;
}

/** The whole app for an attendance-only login: one screen, phone-first. */
export function StaffApp({ user, shopName, toast, onLock, onLogout }: { user: User; shopName: string; toast: Toast; onLock: () => void; onLogout: () => void }) {
  return (
    <div className="staff-app">
      <header className="staff-top">
        <BrandMark />
        <div className="staff-who"><b>{shopName}</b><small>{user.name} · Attendance</small></div>
        <button onClick={onLock} aria-label="Lock screen" title="Lock screen"><Icon name="lock" /></button>
        <button onClick={onLogout} aria-label="Sign out" title="Sign out"><Icon name="logout" /></button>
      </header>
      <main className="staff-main" id="main"><AttendancePanel toast={toast} /></main>
    </div>
  );
}
