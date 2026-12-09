import { FormEvent, useEffect, useRef, useState } from 'react';
import { api } from '../api';
import type { User } from '../lib/types';
import { PasswordField, ROLE_DESK } from './fields';
import { BrandMark, Icon } from './Icon';

/** Animated padlock: the shackle drops shut when the screen locks and lifts open on unlock. */
function Padlock({ open }: { open: boolean }) {
  return (
    <svg className={`padlock ${open ? 'open' : ''}`} viewBox="0 0 64 64" aria-hidden="true">
      <path className="pl-shackle" d="M20 30V20a12 12 0 0 1 24 0v10" />
      <rect className="pl-body" x="12" y="28" width="40" height="30" rx="7" />
      <circle className="pl-hole" cx="32" cy="41" r="4" /><path className="pl-hole" d="M32 44v6" />
    </svg>
  );
}

/** Shown after the idle time or when "Lock" is pressed. The server refuses all work until unlocked. */
export function LockScreen({ user, onUnlock, onLogout }: { user: User; onUnlock: () => void; onLogout: () => void }) {
  const [pw, setPw] = useState('');
  const [err, setErr] = useState('');
  const [busy, setBusy] = useState(false);
  const [shake, setShake] = useState(0);
  const [opening, setOpening] = useState(false);
  const reduce = typeof matchMedia !== 'undefined' && matchMedia('(prefers-reduced-motion: reduce)').matches;
  const card = useRef<HTMLFormElement>(null);
  useEffect(() => {
    if (!shake || !card.current) return;
    if (!reduce) card.current.animate([{ transform: 'translateX(0)' }, { transform: 'translateX(-8px)' }, { transform: 'translateX(8px)' }, { transform: 'translateX(-6px)' }, { transform: 'translateX(6px)' }, { transform: 'translateX(0)' }], { duration: 450, easing: 'ease-in-out' });
    card.current.querySelector<HTMLInputElement>('input[type=password]')?.focus();
  }, [shake]); // eslint-disable-line react-hooks/exhaustive-deps

  async function submit(e: FormEvent) {
    e.preventDefault();
    if (!pw) return;
    setBusy(true); setErr('');
    try {
      await api('/auth/unlock', { method: 'POST', body: { password: pw } });
      setPw(''); setOpening(true);
      setTimeout(onUnlock, reduce ? 0 : 650);
    } catch (e: any) { setPw(''); setShake((n) => n + 1); if (e.status === 401) onLogout(); else setErr(e.message); }
    finally { setBusy(false); }
  }

  return (
    <div className={`lockscr ${opening ? 'opening' : ''}`} role="dialog" aria-modal="true" aria-labelledby="lock-t">
      <div className="lock-wrap">
        <BrandMark className="lock-crest" />
        <form ref={card} className="lock-card" onSubmit={submit}>
          <Padlock open={opening} />
          <h2 id="lock-t">{user.name}</h2>
          <p className="muted small" style={{ marginTop: 2 }}>{ROLE_DESK[user.role]}</p>
          <p className="lock-msg"><Icon name="lock" />{opening ? 'Unlocked' : 'Screen locked. Enter your password to continue.'}</p>
          <PasswordField label="Password" value={pw} onChange={setPw} autoFocus />
          {err && <div className="auth-err" role="alert"><Icon name="warn" /><span>{err}</span></div>}
          <button className="btn pri blk" disabled={busy || !pw || opening}>{busy ? <span className="spin" /> : null}Unlock</button>
          <button type="button" className="btn blk" style={{ marginTop: 8 }} onClick={onLogout}>Sign out instead</button>
        </form>
      </div>
    </div>
  );
}
