import { useEffect, useState } from 'react';
import { api, download } from '../api';
import { dOnly, dt, localDate } from '../lib/format';
import { Icon } from '../ui/Icon';
import { Btn, Empty, Layer, Loading, Modal, Note, useApp, useLoad } from '../ui/kit';
import { bestFix, hm, mins, t12, time12, TimeTags, WEEKDAYS } from './MyAttendance';

const ROLE: Record<string, string> = { staff: 'Salesperson', pricing: 'Pricing', cashier: 'Cashier', inventory: 'Inventory' };
const mapUrl = (lat: number, lng: number) => `https://www.google.com/maps?q=${lat},${lng}`;
const thisMonth = () => localDate().slice(0, 7);

/** Reads "8.180123, 77.260456" or a Google Maps link (…@8.18,77.26,… / ?q=8.18,77.26 / !3d8.18!4d77.26). */
export function parsePoint(text: string): { lat: number; lng: number } | null {
  const t = text.trim();
  const pats = [/!3d(-?\d+(?:\.\d+)?)!4d(-?\d+(?:\.\d+)?)/, /@(-?\d+(?:\.\d+)?),(-?\d+(?:\.\d+)?)/, /[?&](?:q|query|ll|destination)=(-?\d+(?:\.\d+)?)(?:,|%2C)\s*(-?\d+(?:\.\d+)?)/i, /^(-?\d+(?:\.\d+)?)\s*[, ]\s*(-?\d+(?:\.\d+)?)$/];
  for (const re of pats) {
    const m = re.exec(t);
    if (m) {
      const lat = Number(m[1]), lng = Number(m[2]);
      if (Math.abs(lat) <= 90 && Math.abs(lng) <= 180 && !(lat === 0 && lng === 0)) return { lat: Math.round(lat * 1e6) / 1e6, lng: Math.round(lng * 1e6) / 1e6 };
    }
  }
  return null;
}

function Where({ lat, lng, dist, acc }: { lat: number | null; lng: number | null; dist: number | null; acc: number | null }) {
  if (lat == null || lng == null) return null;
  return (
    <div className="small muted">
      {dist != null && <span>{Math.round(dist)} m from shop · </span>}GPS ±{Math.round(Number(acc))} m ·{' '}
      <a href={mapUrl(lat, lng)} target="_blank" rel="noopener noreferrer">map</a>
    </div>
  );
}

const addMin = (hhmm: string, n: number) => { const [h, m] = hhmm.split(':').map(Number); const t = Math.min(1439, Math.max(0, h * 60 + m + n)); return `${String(Math.floor(t / 60)).padStart(2, '0')}:${String(t % 60).padStart(2, '0')}`; };

function DayView() {
  const { toast } = useApp();
  const [date, setDate] = useState(localDate());
  const { data, loading, reload } = useLoad(() => api<any>(`/attendance/day?date=${date}`), [date]);
  const [selfie, setSelfie] = useState<{ name: string; img: string } | null>(null);
  const [closing, setClosing] = useState<any | null>(null);
  const [closeTime, setCloseTime] = useState('');
  const [closeNote, setCloseNote] = useState('');
  const [busy, setBusy] = useState(false);
  useEffect(() => { if (date !== localDate()) return; const t = setInterval(reload, 30000); return () => clearInterval(t); }, [date, reload]);

  async function showSelfie(p: any) {
    try { const r = await api<{ image: string }>(`/attendance/selfie/${p.id}`); setSelfie({ name: `${p.name} · ${dOnly(p.day)} ${time12(p.checkInAt)}`, img: r.image }); }
    catch (e: any) { toast(e.message, 'err'); }
  }
  function openClose(p: any) {
    const d = new Date(p.checkInAt); const base = p.day === localDate() ? new Date() : new Date(`${p.day}T18:00`);
    if (base < d) base.setTime(d.getTime() + 60000);
    setCloseTime(`${String(base.getHours()).padStart(2, '0')}:${String(base.getMinutes()).padStart(2, '0')}`);
    setCloseNote(''); setClosing(p);
  }
  async function saveClose() {
    if (!closing) return;
    setBusy(true);
    try {
      const t = new Date(`${closing.day}T${closeTime}`);
      await api(`/attendance/${closing.id}/close`, { method: 'POST', body: { time: t.toISOString(), note: closeNote } });
      toast('Check-out entered', 'ok'); setClosing(null); reload();
    } catch (e: any) { toast(e.message, 'err'); } finally { setBusy(false); }
  }
  const exportMonth = () => {
    const m = date.slice(0, 7), from = `${m}-01`, last = new Date(Number(m.slice(0, 4)), Number(m.slice(5, 7)), 0).getDate();
    download(`/attendance/export?from=${from}&to=${m}-${String(last).padStart(2, '0')}`).catch((e) => toast(e.message, 'err'));
  };

  return (
    <>
      <div className="filters" style={{ marginBottom: 16 }}>
        <label className="small muted" htmlFor="attd">Date</label>
        <input id="attd" className="in" type="date" value={date} max={localDate()} onChange={(e) => setDate(e.target.value || localDate())} />
        <button className="btn sm" onClick={reload}><Icon name="refresh" />Refresh</button>
        <button className="btn sm" onClick={exportMonth}><Icon name="dl" />Month CSV</button>
      </div>
      {loading && !data ? <Loading /> : data && (
        <>
          {!data.settings.lat && <Note kind="w"><b>Shop location is not set.</b> Open the <b>Settings</b> tab and set it while standing inside the shop, or staff cannot check in.</Note>}
          {data.weekOff && <Note kind="i">{dOnly(date)} is the weekly holiday. Nobody is marked absent.</Note>}
          <div className="grid g4">
            <div className="card kpi hl"><span>Present</span><b className="num">{data.counts.present} / {data.counts.staff}</b><small>{data.counts.inShop} in the shop now</small></div>
            <div className="card kpi"><span>Late</span><b className="num" style={{ color: data.counts.late ? 'var(--warn)' : undefined }}>{data.counts.late}</b><small>after timing + {data.settings.graceMin} min grace</small></div>
            <div className="card kpi"><span>Absent</span><b className="num">{data.counts.absent}</b><small>{data.counts.waiting ? `${data.counts.waiting} not in yet` : 'no check-in'}</small></div>
            <div className="card kpi"><span>Refused attempts</span><b className="num" style={{ color: data.counts.refused ? 'var(--bad)' : undefined }}>{data.counts.refused}</b><small>outside shop, weak GPS, timing</small></div>
          </div>
          <div className="card mt"><div className="card-h"><h3>Staff on {dOnly(date)}</h3></div>
            {!data.people.length ? <Empty icon="users" text="No employees yet. Add salespeople under Staff logins → Add salespeople." /> : (
              <div className="scroll"><table className="t">
                <thead><tr><th>Name</th><th>Status</th><th>Check in</th><th>Check out</th><th className="r">Hours</th><th /></tr></thead>
                <tbody>{data.people.map((p: any) => (
                  <tr key={p.userId}>
                    <td><b>{p.name}</b><div className="small muted">{p.designation || ROLE[p.role] || p.role}{!p.active && ' · disabled'}</div></td>
                    <td>{!p.id
                      ? (data.weekOff ? <span className="chip c-sold">Weekly off</span>
                        : date === data.today && data.clock < addMin(p.shiftStart, data.settings.graceMin) ? <span className="chip c-sold">Not in yet</span>
                        : <span className="chip c-rejected">Absent</span>)
                      : <>{!p.checkOutAt ? <span className="chip c-approved">In shop</span> : p.outManual ? <span className="chip c-pending">Closed by owner</span> : <span className="chip c-billed">Present</span>} <TimeTags r={p} /></>}
                      <div className="small muted num">Timing {t12(p.schedStart || p.shiftStart)} – {t12(p.schedEnd || p.shiftEnd)}</div></td>
                    <td className="num">{p.id ? <><b>{time12(p.checkInAt)}</b><Where lat={p.inLat} lng={p.inLng} dist={p.inDistance} acc={p.inAccuracy} /></> : '–'}</td>
                    <td className="num">{p.checkOutAt ? <><b>{time12(p.checkOutAt)}</b>{p.outManual ? <div className="small muted">By {p.outBy}: {p.outNote}</div> : <Where lat={p.outLat} lng={p.outLng} dist={p.outDistance} acc={p.outAccuracy} />}</> : '–'}</td>
                    <td className="r num">{p.id ? hm(p.minutes) : '–'}</td>
                    <td className="r" style={{ whiteSpace: 'nowrap' }}>
                      {p.hasSelfie && <button className="btn sm" onClick={() => showSelfie(p)}><Icon name="camera" />Selfie</button>}
                      {p.id && !p.checkOutAt && <> <button className="btn sm" onClick={() => openClose(p)}><Icon name="edit" />Enter check-out</button></>}
                    </td>
                  </tr>))}</tbody>
              </table></div>)}
          </div>
          <div className="card mt"><div className="card-h"><h3>Refused attempts</h3><span className="small muted">Every check-in / check-out that was not accepted, with the reason</span></div>
            {!data.attempts.length ? <Empty icon="shield" text="No refused attempts on this day" /> : (
              <div className="scroll"><table className="t">
                <thead><tr><th>Time</th><th>Name</th><th>Action</th><th>Reason</th><th>Where</th></tr></thead>
                <tbody>{data.attempts.map((a: any) => (
                  <tr key={a.id}><td className="num">{dt(a.at).slice(11)}</td><td>{a.name}</td><td>{a.action === 'in' ? 'Check in' : 'Check out'}</td><td className="small">{a.reason}</td>
                    <td><Where lat={a.lat} lng={a.lng} dist={a.distance} acc={a.accuracy} /></td></tr>))}</tbody>
              </table></div>)}
          </div>
        </>
      )}
      {selfie && <Layer><div className="zoom" onClick={() => setSelfie(null)} role="dialog" aria-label="Selfie"><img src={selfie.img} alt={selfie.name} /><b style={{ color: '#fff' }}>{selfie.name}</b></div></Layer>}
      {closing && (
        <Modal title={`Enter check-out · ${closing.name}`} onClose={() => setClosing(null)} footer={<><button className="btn" onClick={() => setClosing(null)}>Cancel</button><Btn className="pri" busy={busy} onClick={saveClose}>Save check-out</Btn></>}>
          <p className="small muted" style={{ marginTop: 0 }}>Use this when someone forgot to check out. It is marked “entered by owner” and written to the audit log.</p>
          <label className="f"><span>Check-out time on {dOnly(closing.day)} (checked in {time12(closing.checkInAt)})</span><input className="in" type="time" value={closeTime} onChange={(e) => setCloseTime(e.target.value)} /></label>
          <label className="f"><span>Reason *</span><input className="in" value={closeNote} onChange={(e) => setCloseNote(e.target.value)} placeholder="e.g. Forgot to check out, left at 7 pm" /></label>
        </Modal>
      )}
    </>
  );
}

function MonthView() {
  const { toast } = useApp();
  const [month, setMonth] = useState(thisMonth());
  const { data, loading } = useLoad(() => api<any>(`/attendance/month?month=${month}`), [month]);
  const last = new Date(Number(month.slice(0, 4)), Number(month.slice(5, 7)), 0).getDate();
  return (
    <>
      <div className="filters" style={{ marginBottom: 16 }}>
        <label className="small muted" htmlFor="attm">Month</label>
        <input id="attm" className="in" type="month" value={month} max={thisMonth()} onChange={(e) => setMonth(e.target.value || thisMonth())} />
        <button className="btn sm" onClick={() => download(`/attendance/export?from=${month}-01&to=${month}-${String(last).padStart(2, '0')}`).catch((e) => toast(e.message, 'err'))}><Icon name="dl" />Download CSV</button>
      </div>
      {loading && !data ? <Loading /> : data && (
        <div className="card">
          <div className="card-h"><h3>Attendance for {new Date(`${month}-01T12:00`).toLocaleDateString('en-IN', { month: 'long', year: 'numeric' })}</h3>
            <div className="legend sp"><span><i style={{ background: 'var(--ok)' }} />On time</span><span><i style={{ background: '#d39a2c' }} />Late</span><span><i style={{ background: '#b9b2a2' }} />No check-out</span><span><i style={{ background: '#ece6d8' }} />Weekly off</span></div></div>
          {!data.rows.length ? <Empty icon="users" text="No staff" /> : (
            <div className="scroll"><table className="t">
              <thead><tr><th>Name</th><th className="r">Present</th><th className="r">Absent</th><th className="r">Late</th><th className="r">Left early</th><th className="r">Half days</th><th className="r">Hours</th><th className="r">No check-out</th><th>Days</th></tr></thead>
              <tbody>{data.rows.map((r: any) => (
                <tr key={r.id}>
                  <td><b>{r.name}</b><div className="small muted">{r.designation || ROLE[r.role] || r.role} · {t12(r.shiftStart)} – {t12(r.shiftEnd)}</div></td>
                  <td className="r num"><b>{r.days}</b> / {r.workingDays}</td>
                  <td className="r num" style={{ color: r.absent ? 'var(--bad)' : undefined }}>{r.absent || '–'}</td>
                  <td className="r num">{r.lateDays ? <>{r.lateDays}<div className="small muted">{mins(r.lateMinutes)} in all</div></> : '–'}</td>
                  <td className="r num">{r.earlyDays || '–'}</td>
                  <td className="r num">{r.halfDays || '–'}</td>
                  <td className="r num">{r.hours}</td>
                  <td className="r num">{r.noCheckout || '–'}{r.closedByOwner ? <div className="small muted">{r.closedByOwner} by owner</div> : null}{r.refused ? <div className="small" style={{ color: 'var(--bad)' }}>{r.refused} refused</div> : null}</td>
                  <td><div className="att-days">{Array.from({ length: data.daysInMonth }, (_, i) => {
                    const d = `${month}-${String(i + 1).padStart(2, '0')}`; const hit = r.list.find((x: any) => x.day === d);
                    const off = data.weekOff.includes(((new Date(`${d}T12:00`).getDay() + 6) % 7) + 1);
                    return <i key={d} className={hit ? (!hit.out ? 'h' : hit.late > 0 ? 'l' : 'p') : off ? 'o' : ''} title={hit ? `${dOnly(d)}: ${hit.in} – ${hit.out || '?'}${hit.late > 0 ? ` (late ${hit.late} min)` : ''}` : `${dOnly(d)}${off ? ' · weekly off' : ''}`} />;
                  })}</div></td>
                </tr>))}</tbody>
            </table></div>)}
        </div>
      )}
    </>
  );
}

function SettingsView() {
  const { toast } = useApp();
  const { data, setData } = useLoad(() => api<any>('/attendance/settings'), []);
  const [busy, setBusy] = useState(false);
  const [locating, setLocating] = useState<number | null | 'wait'>(null);
  const [captured, setCaptured] = useState<number | null>(null);
  const [paste, setPaste] = useState('');
  if (!data) return <Loading />;
  const set = (k: string, v: any) => setData({ ...data, [k]: v });
  const hasPoint = data.lat != null && data.lat !== '' && data.lng != null && data.lng !== '';

  async function here() {
    setLocating('wait'); setCaptured(null);
    try {
      const f = await bestFix((a) => setLocating(a), 20000);
      setData({ ...data, lat: Math.round(f.lat * 1e6) / 1e6, lng: Math.round(f.lng * 1e6) / 1e6 });
      setCaptured(f.accuracy);
      toast(f.accuracy <= 50 ? `Location captured (±${f.accuracy} m). Press Save.` : `Rough location captured (±${f.accuracy} m). Check it on the map before saving.`, f.accuracy <= 50 ? 'ok' : '');
    } catch (e: any) { toast(e.message, 'err'); } finally { setLocating(null); }
  }
  function usePaste() {
    const p = parsePoint(paste);
    if (!p) { toast('Paste a Google Maps link or two numbers like 8.180123, 77.260456', 'err'); return; }
    setData({ ...data, lat: p.lat, lng: p.lng }); setCaptured(null); setPaste('');
    toast('Shop point filled in. Press Save.', 'ok');
  }
  function toggleDay(d: number) {
    const cur: number[] = data.weekOff || [];
    set('weekOff', cur.includes(d) ? cur.filter((x) => x !== d) : [...cur, d].sort());
  }
  async function save() {
    setBusy(true);
    try { setData(await api('/attendance/settings', { method: 'PUT', body: { ...data, lat: data.lat ?? '', lng: data.lng ?? '' } })); toast('Attendance settings saved', 'ok'); }
    catch (e: any) { toast(e.message, 'err'); } finally { setBusy(false); }
  }
  return (
    <div className="att-set">
      <div className="card"><div className="card-h"><h3>Shop timings</h3><span className="small muted">Employees can have their own shift under Staff logins → Edit</span></div><div className="card-b">
        <div className="grid g4 tight">
          <label className="f"><span>Opening time</span><input className="in" type="time" value={data.start} onChange={(e) => set('start', e.target.value)} /></label>
          <label className="f"><span>Closing time</span><input className="in" type="time" value={data.end} onChange={(e) => set('end', e.target.value)} /></label>
          <label className="f"><span>Grace (minutes)</span><input className="in r" inputMode="numeric" value={data.graceMin} onChange={(e) => set('graceMin', e.target.value)} /></label>
          <label className="f"><span>Opens early (min)</span><input className="in r" inputMode="numeric" value={data.openBeforeMin} onChange={(e) => set('openBeforeMin', e.target.value)} /></label>
        </div>
        <div className="grid g2 tight">
          <div className="f"><span>Weekly holiday</span>
            <div className="days" role="group" aria-label="Weekly holiday">{WEEKDAYS.map((w, i) => (
              <button key={w} type="button" className={(data.weekOff || []).includes(i + 1) ? 'on' : ''} aria-pressed={(data.weekOff || []).includes(i + 1)} onClick={() => toggleDay(i + 1)}>{w}</button>))}
            </div>
          </div>
          <label className="f"><span>Half day if worked less than (hours)</span><input className="in r" inputMode="decimal" value={data.halfDayHours} onChange={(e) => set('halfDayHours', e.target.value)} /></label>
        </div>
        <p className="hint-row">With {t12(data.start)} and {Number(data.graceMin) || 0} min grace, a check-in after {t12(addMin(data.start || '10:00', Number(data.graceMin) || 0))} is marked late. Check-in is accepted from {t12(addMin(data.start || '10:00', -(Number(data.openBeforeMin) || 0)))} until {t12(data.end)}.</p>
      </div></div>

      <div className="split mt">
        <div className="card"><div className="card-h"><h3>Shop location</h3></div><div className="card-b">
          <div className="row">
            <Btn className="gold" busy={locating !== null} onClick={here}><Icon name="gps" />{locating === null ? 'Use my current location' : locating === 'wait' ? 'Getting location…' : `Reading… ±${locating} m`}</Btn>
            <span className="small muted">Best done on a phone standing inside the shop.</span>
          </div>
          {captured != null && captured > 50 && (
            <Note kind="w">This reading is only accurate to ±{captured} m (computers often are). Open the map to check the point, or paste the exact shop point from Google Maps below.</Note>
          )}
          <div className="paste">
            <input className="in" value={paste} onChange={(e) => setPaste(e.target.value)} onKeyDown={(e) => { if (e.key === 'Enter') usePaste(); }} placeholder="Or paste a Google Maps link / 8.180123, 77.260456" aria-label="Paste shop point" />
            <button className="btn" onClick={usePaste} disabled={!paste.trim()}>Use</button>
          </div>
          <div className="grid g2 tight mt">
            <label className="f"><span>Latitude</span><input className="in" inputMode="decimal" value={data.lat ?? ''} onChange={(e) => set('lat', e.target.value)} /></label>
            <label className="f"><span>Longitude</span><input className="in" inputMode="decimal" value={data.lng ?? ''} onChange={(e) => set('lng', e.target.value)} /></label>
          </div>
          {hasPoint && <p className="small" style={{ marginTop: -4 }}><a href={mapUrl(Number(data.lat), Number(data.lng))} target="_blank" rel="noopener noreferrer">Check this point on Google Maps ↗</a></p>}
          <label className="f"><span>Place name shown to staff</span><input className="in" value={data.label} maxLength={60} onChange={(e) => set('label', e.target.value)} placeholder="Kanaga Jewellers, Karungal" /></label>
          <div className="grid g2 tight">
            <label className="f"><span>Allowed radius (metres)</span><input className="in r" inputMode="numeric" value={data.radiusM} onChange={(e) => set('radiusM', e.target.value)} /></label>
            <label className="f"><span>Staff GPS must be within (± metres)</span><input className="in r" inputMode="numeric" value={data.maxAccuracyM} onChange={(e) => set('maxAccuracyM', e.target.value)} /></label>
          </div>
          <p className="hint-row">Suggested: radius 50–100 m, GPS ±100 m. Phones indoors usually read ±10–60 m.</p>
        </div></div>
        <div className="card"><div className="card-h"><h3>Rules</h3></div><div className="card-b">
          <label className="chk"><input type="checkbox" checked={data.geofence} onChange={(e) => set('geofence', e.target.checked)} /><span><b>Only inside the shop.</b> Refuse check-in and check-out outside the radius.</span></label>
          <label className="chk"><input type="checkbox" checked={data.selfieRequired} onChange={(e) => set('selfieRequired', e.target.checked)} /><span><b>Selfie at check-in.</b> A live camera photo is taken with each check-in.</span></label>
          <p className="small muted">Phones share GPS and the camera only on an https:// address (see docs/HTTPS.md).</p>
          <Btn className="pri blk" busy={busy} onClick={save}><Icon name="check" />Save attendance settings</Btn>
        </div></div>
      </div>
    </div>
  );
}

export function AttendanceAdmin() {
  const [tab, setTab] = useState<'day' | 'month' | 'settings'>('day');
  return (
    <>
      <div className="tabs" style={{ marginBottom: 16 }}>
        {([['day', 'Daily'], ['month', 'Monthly'], ['settings', 'Settings']] as const).map(([k, l]) => <button key={k} className={`tab ${tab === k ? 'on' : ''}`} onClick={() => setTab(k)}>{l}</button>)}
      </div>
      {tab === 'day' ? <DayView /> : tab === 'month' ? <MonthView /> : <SettingsView />}
    </>
  );
}
