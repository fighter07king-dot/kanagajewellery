import { useEffect, useId, useState } from 'react';
import { Icon } from './Icon';

/** Password input with show/hide and a Caps Lock warning. */
export function PasswordField({ label, value, onChange, autoComplete = 'current-password', autoFocus, hint }: {
  label: string; value: string; onChange: (v: string) => void; autoComplete?: string; autoFocus?: boolean; hint?: string;
}) {
  const id = useId();
  const [show, setShow] = useState(false);
  const [caps, setCaps] = useState(false);
  const key = (e: React.KeyboardEvent<HTMLInputElement>) => setCaps(e.getModifierState?.('CapsLock') ?? false);
  return (
    <div className="f">
      <label htmlFor={id}><span>{label}</span></label>
      <div className="in-wrap">
        <Icon name="lock" className="in-ic" />
        <input id={id} className="in with-ic with-btn" type={show ? 'text' : 'password'} value={value} autoComplete={autoComplete} autoFocus={autoFocus}
          spellCheck={false} autoCapitalize="none" onChange={(e) => onChange(e.target.value)} onKeyDown={key} onKeyUp={key} aria-describedby={caps ? `${id}-caps` : undefined} />
        <button type="button" className="in-btn" onClick={() => setShow((s) => !s)} aria-pressed={show} aria-label={show ? 'Hide password' : 'Show password'}>
          <Icon name={show ? 'eyeoff' : 'eye'} />
        </button>
      </div>
      {caps && <div className="caps" id={`${id}-caps`} role="status"><Icon name="warn" />Caps Lock is on</div>}
      {hint && <div className="hint-row">{hint}</div>}
    </div>
  );
}

export function TextField({ label, value, onChange, icon, ...rest }: { label: string; value: string; onChange: (v: string) => void; icon?: string } & Omit<React.InputHTMLAttributes<HTMLInputElement>, 'onChange' | 'value'>) {
  const id = useId();
  return (
    <div className="f">
      <label htmlFor={id}><span>{label}</span></label>
      <div className="in-wrap">
        {icon && <Icon name={icon} className="in-ic" />}
        <input id={id} className={`in ${icon ? 'with-ic' : ''}`} value={value} onChange={(e) => onChange(e.target.value)} {...rest} />
      </div>
    </div>
  );
}

/** Simple strength guide matching the server rule (8+ chars, letters and numbers). */
export function Strength({ value }: { value: string }) {
  const checks = [value.length >= 8, /[A-Za-z]/.test(value), /\d/.test(value), value.length >= 12 || /[^A-Za-z0-9]/.test(value)];
  const score = checks.filter(Boolean).length;
  const label = !value ? 'At least 8 characters with letters and numbers' : score <= 2 ? 'Weak' : score === 3 ? 'Good' : 'Strong';
  return (
    <div className="strength" aria-live="polite">
      <div className="strength-bar">{[0, 1, 2, 3].map((i) => <i key={i} className={i < score ? `on s${score}` : ''} />)}</div>
      <span>{label}</span>
    </div>
  );
}

export function useClock(ms = 1000) {
  const [now, setNow] = useState(() => new Date());
  useEffect(() => { const t = setInterval(() => setNow(new Date()), ms); return () => clearInterval(t); }, [ms]);
  return now;
}

export function greeting(d = new Date()) {
  const h = d.getHours();
  return h < 12 ? 'Good morning' : h < 17 ? 'Good afternoon' : 'Good evening';
}

export const ROLE_TITLE: Record<string, string> = { admin: 'Owner', pricing: 'Pricing employee', cashier: 'Cashier', staff: 'Salesperson', inventory: 'Inventory manager' };
export const ROLE_WORK: Record<string, string> = { admin: 'Full shop overview', pricing: 'Estimates & pricing', cashier: 'Billing & payments', staff: 'Attendance', inventory: 'Stock in, tags & RFID' };
export const ROLE_DESK: Record<string, string> = { admin: 'Admin console', pricing: 'Pricing counter', cashier: 'Cashier counter', staff: 'Staff attendance', inventory: 'Inventory desk' };

export function device(ua: string) {
  const b = /Edg\//.test(ua) ? 'Edge' : /OPR\//.test(ua) ? 'Opera' : /Chrome\//.test(ua) ? 'Chrome' : /Firefox\//.test(ua) ? 'Firefox' : /Safari\//.test(ua) ? 'Safari' : 'Browser';
  const o = /Android/.test(ua) ? 'Android' : /iPhone|iPad/.test(ua) ? 'iPhone/iPad' : /Windows/.test(ua) ? 'Windows' : /Mac OS X/.test(ua) ? 'Mac' : /Linux/.test(ua) ? 'Linux' : '';
  return o ? `${b} on ${o}` : b;
}
