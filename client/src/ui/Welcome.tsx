import { useEffect, useRef } from 'react';
import type { LoginResult } from '../lib/types';
import { greeting, ROLE_TITLE, ROLE_WORK } from './fields';
import { BrandMark, Icon } from './Icon';

/** Full-screen greeting after sign-in: "Good morning, <name>" with role and last sign-in. */
export function Welcome({ info, onDone }: { info: LoginResult; onDone: () => void }) {
  const { user, lastLogin, failedSince, newDevice } = info;
  const reduce = typeof matchMedia !== 'undefined' && matchMedia('(prefers-reduced-motion: reduce)').matches;
  const ms = failedSince > 0 || newDevice ? 6000 : reduce ? 1600 : 3000;
  const btn = useRef<HTMLButtonElement>(null);
  useEffect(() => {
    const t = setTimeout(onDone, ms);
    btn.current?.focus();
    const k = (e: KeyboardEvent) => { if (e.key === 'Enter' || e.key === 'Escape' || e.key === ' ') { e.preventDefault(); onDone(); } };
    document.addEventListener('keydown', k);
    return () => { clearTimeout(t); document.removeEventListener('keydown', k); };
  }, [ms, onDone]);
  const first = user.name.split(' ')[0];

  return (
    <div className="welcome" role="dialog" aria-modal="true" aria-label="Welcome" onClick={onDone} style={{ ['--dur' as any]: `${ms}ms` }}>
      <div className="wl-inner">
        <BrandMark className="wl-mark" />
        <p className="wl-greet">{greeting()},</p>
        <h1 className="wl-name">{first}</h1>
        <p className="wl-role"><span>{ROLE_TITLE[user.role]}</span><i aria-hidden="true">·</i>{ROLE_WORK[user.role]}</p>
        {lastLogin && <p className="wl-last"><Icon name="clock" />Last sign-in {new Date(lastLogin.at).toLocaleString('en-IN', { weekday: 'short', day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit', hour12: true })}{lastLogin.ip ? ` from ${lastLogin.ip}` : ''}</p>}
        {newDevice && <p className="wl-warn" role="alert"><Icon name="shield" />First sign-in from this computer or browser. If this wasn’t you, sign out and tell the owner.</p>}
        {failedSince > 0 && <p className="wl-warn" role="alert"><Icon name="warn" />{failedSince} failed sign-in attempt{failedSince > 1 ? 's' : ''} on your account since your last visit. Tell the owner if this wasn’t you.</p>}
        <button ref={btn} className="wl-go" onClick={(e) => { e.stopPropagation(); onDone(); }}>Continue<Icon name="arrow" /></button>
        <div className="wl-bar" aria-hidden="true"><i /></div>
      </div>
    </div>
  );
}
