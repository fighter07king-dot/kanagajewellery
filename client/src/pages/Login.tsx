import { FormEvent, useEffect, useRef, useState } from 'react';
import { api, ApiError } from '../api';
import type { LoginResult, Role } from '../lib/types';
import { CREST_SRC, Icon } from '../ui/Icon';
import { PasswordField, TextField, useClock } from '../ui/fields';

/** Plain http from another computer: nothing is encrypted on the way. (The server PC itself on localhost is fine.) */
const plainHttp = typeof location !== 'undefined' && location.protocol === 'http:' && !/^(localhost|127\.0\.0\.1|\[::1\])$/.test(location.hostname);

const COUNTERS: { key: Role; label: string; icon: string; desc: string }[] = [
  { key: 'cashier', label: 'Cashier', icon: 'cashier', desc: 'Approve estimates and old gold, take payment' },
  { key: 'pricing', label: 'Pricing', icon: 'pricing', desc: 'Weigh and price jewellery and old gold' },
  { key: 'admin', label: 'Owner', icon: 'admin', desc: 'Reports, rates, staff and settings' },
  { key: 'inventory', label: 'Inventory', icon: 'tag', desc: 'Stock coming in: tag, print and link RFID' },
  { key: 'staff', label: 'Attendance', icon: 'pin', desc: 'Salespeople & staff: check in and check out at the shop' },
];

/** The crest, printed plainly in deep gold like the letterhead on the bills. */
export function Crest() {
  return (
    <div className="crest" aria-hidden="true">
      <span className="logo-halo" />
      <img src={CREST_SRC} alt="" draggable={false} />
      <span className="logo-shine" style={{ WebkitMaskImage: `url(${CREST_SRC})`, maskImage: `url(${CREST_SRC})` }} />
    </div>
  );
}

/** Left panel: a letterhead, not an advert – crest, name, place, date. */
export function BrandPanel({ shopName, children }: { shopName: string; children?: React.ReactNode }) {
  const now = useClock(60000);
  return (
    <section className="auth-art" aria-label={shopName}>
      <div className="auth-brand">
        <Crest />
        <div><b>{shopName}</b><small>Karungal</small></div>
        <div className="auth-rule" aria-hidden="true" />
        <span className="auth-date">{now.toLocaleDateString('en-IN', { weekday: 'long', day: 'numeric', month: 'long', year: 'numeric' })}</span>
      </div>
      {children}
      <div className="auth-foot">For shop staff only. Every sign-in is recorded.</div>
    </section>
  );
}

/** Shown for a moment after a correct password, before the welcome screen. */
function Granted({ name }: { name: string }) {
  return (
    <div className="granted" role="status" aria-live="assertive">
      <svg viewBox="0 0 120 120" className="granted-mark" aria-hidden="true">
        <circle className="g-ring" cx="60" cy="60" r="52" />
        <path className="g-shield" d="M60 22 88 33v22c0 20-12.5 34-28 41-15.5-7-28-21-28-41V33z" />
        <path className="g-tick" d="m46 58 10 10 19-21" />
      </svg>
      <b>Access granted</b>
      <span>Welcome, {name.split(' ')[0]}</span>
    </div>
  );
}

const mmss = (s: number) => `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`;

export function Login({ shopName, onLogin }: { shopName: string; onLogin: (r: LoginResult) => void }) {
  const [counter, setCounter] = useState<Role>(() => { try { return (localStorage.getItem('kj_counter') as Role) || 'cashier'; } catch { return 'cashier'; } });
  const [username, setUsername] = useState('');
  const [password, setPassword] = useState('');
  const [err, setErr] = useState('');
  const [busy, setBusy] = useState(false);
  const [shake, setShake] = useState(0);
  const [granted, setGranted] = useState<LoginResult | null>(null);
  const [lockUntil, setLockUntil] = useState<{ until: number; total: number } | null>(null);
  const [left, setLeft] = useState(0);
  const card = useRef<HTMLFormElement>(null);
  const c = COUNTERS.find((x) => x.key === counter)!;
  const reduce = typeof matchMedia !== 'undefined' && matchMedia('(prefers-reduced-motion: reduce)').matches;

  // Lockout countdown
  useEffect(() => {
    if (!lockUntil) return;
    const tick = () => {
      const s = Math.max(0, Math.ceil((lockUntil.until - Date.now()) / 1000));
      setLeft(s);
      if (s === 0) { setLockUntil(null); setErr(''); }
    };
    tick();
    const t = setInterval(tick, 1000);
    return () => clearInterval(t);
  }, [lockUntil]);

  async function submit(e: FormEvent) {
    e.preventDefault();
    if (lockUntil) return;
    if (!username.trim() || !password) { setErr('Enter your username and password.'); setShake((n) => n + 1); return; }
    setErr(''); setBusy(true);
    const started = Date.now();
    try {
      const r = await api<LoginResult>('/auth/login', { method: 'POST', body: { username: username.trim(), password, counter } });
      try { localStorage.setItem('kj_counter', counter); } catch { /* ignore */ }
      setPassword('');
      // let the verifying animation be seen briefly, then show "Access granted"
      await new Promise((res) => setTimeout(res, Math.max(0, (reduce ? 0 : 450) - (Date.now() - started))));
      setGranted(r);
      setTimeout(() => onLogin(r), reduce ? 300 : 1250);
    } catch (e: any) {
      setPassword('');
      setErr(e.message);
      setShake((n) => n + 1);
      if (e instanceof ApiError && e.status === 429 && e.retryAfter) setLockUntil({ until: Date.now() + e.retryAfter * 1000, total: e.retryAfter });
    } finally { setBusy(false); }
  }

  // Shake the card on an error without re-mounting it, then put the cursor back in the password box.
  useEffect(() => {
    if (!shake || !card.current) return;
    if (!reduce) card.current.animate([{ transform: 'translateX(0)' }, { transform: 'translateX(-8px)' }, { transform: 'translateX(8px)' }, { transform: 'translateX(-6px)' }, { transform: 'translateX(6px)' }, { transform: 'translateX(0)' }], { duration: 450, easing: 'ease-in-out' });
    const empty = !username.trim() ? 'input[autocomplete=username]' : 'input[type=password]';
    card.current.querySelector<HTMLInputElement>(empty)?.focus();
  }, [shake]); // eslint-disable-line react-hooks/exhaustive-deps

  const pct = lockUntil ? left / lockUntil.total : 0;
  return (
    <div className="auth">
      <BrandPanel shopName={shopName} />
      <main className="auth-main">
        <form ref={card} className={`auth-card ${busy ? 'verifying' : ''}`} onSubmit={submit} noValidate>
          <h1>Staff sign in</h1>
          <p className="auth-sub">Choose your counter, then enter your username and password.</p>
          {plainHttp && (
            <div className="note w" role="alert" style={{ marginBottom: 14 }}>
              <Icon name="warn" />
              <div><b>This connection is not encrypted.</b> Your password and bill details can be read by others on the network. Open the secure <b>https://</b> address of the billing server instead.</div>
            </div>
          )}

          <fieldset className="counters" disabled={busy}>
            <legend className="sr">Counter</legend>
            {COUNTERS.map((x) => (
              <label key={x.key} className={`counter ${counter === x.key ? 'on' : ''}`}>
                <input type="radio" name="counter" value={x.key} checked={counter === x.key} onChange={() => { setCounter(x.key); setErr(''); }} />
                <Icon name={x.icon} /><b>{x.label}</b>
              </label>
            ))}
          </fieldset>
          <p className="counter-desc">{c.desc}</p>

          <TextField label="Username" icon="user" value={username} onChange={setUsername} autoComplete="username" autoCapitalize="none" spellCheck={false} autoFocus maxLength={60} placeholder="Your staff username" disabled={busy || !!lockUntil} />
          <PasswordField label="Password" value={password} onChange={setPassword} />

          {lockUntil ? (
            <div className="lockout" role="alert">
              <svg viewBox="0 0 44 44" aria-hidden="true"><circle cx="22" cy="22" r="19" className="lo-track" /><circle cx="22" cy="22" r="19" className="lo-bar" style={{ strokeDashoffset: 119.4 * (1 - pct) }} /></svg>
              <Icon name="lock" />
              <div><b>Sign-in locked · {mmss(left)}</b><span>{err}</span></div>
            </div>
          ) : err && <div className="auth-err" role="alert"><Icon name="warn" /><span>{err}</span></div>}

          <button className="btn pri blk auth-go" type="submit" disabled={busy || !!lockUntil}>
            {busy ? <><span className="verify-ic"><Icon name="shield" /><i /></span>Verifying credentials…</> : lockUntil ? <>Try again in {mmss(left)}</> : <>{c.key === 'staff' ? 'Sign in for attendance' : `Sign in to ${c.label === 'Owner' ? 'Admin' : c.label} counter`}<Icon name="arrow" /></>}
          </button>
          <p className="auth-help">Forgot your password? Ask the owner to reset it from <b>Staff logins</b>.</p>
          <div className="auth-safe"><Icon name="shield" /><span>Passwords stored hashed · locks when idle · 5 wrong tries lock the login</span></div>
        </form>
        {granted && <Granted name={granted.user.name} />}
      </main>
    </div>
  );
}
