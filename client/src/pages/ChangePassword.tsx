import { FormEvent, useState } from 'react';
import { api } from '../api';
import type { User } from '../lib/types';
import { Icon } from '../ui/Icon';
import { PasswordField, ROLE_DESK, Strength } from '../ui/fields';
import { BrandPanel } from './Login';

export function ChangePassword({ user, shopName, onDone, onLogout }: { user: User; shopName: string; onDone: (u: User) => void; onLogout: () => void }) {
  const [current, setCurrent] = useState('');
  const [next, setNext] = useState('');
  const [again, setAgain] = useState('');
  const [err, setErr] = useState('');
  const [busy, setBusy] = useState(false);

  async function submit(e: FormEvent) {
    e.preventDefault();
    if (next !== again) return setErr('The two new passwords do not match.');
    setBusy(true); setErr('');
    try { onDone(await api<User>('/auth/change-password', { method: 'POST', body: { current, next } })); }
    catch (e: any) { setErr(e.message); } finally { setBusy(false); }
  }

  return (
    <div className="auth">
      <BrandPanel shopName={shopName}>
        <ul className="auth-points"><li><Icon name="key" /><span><b>Your own password</b>The owner gave you a temporary password. Choose one only you know. It signs out any other device using your login.</span></li></ul>
      </BrandPanel>
      <main className="auth-main">
        <form className="auth-card" onSubmit={submit} noValidate>
          <h1>Set your password</h1>
          <p className="auth-sub">{user.name} · {ROLE_DESK[user.role]}</p>
          <PasswordField label="Temporary (current) password" value={current} onChange={setCurrent} autoFocus />
          <PasswordField label="New password" value={next} onChange={setNext} autoComplete="new-password" />
          <Strength value={next} />
          <PasswordField label="Repeat new password" value={again} onChange={setAgain} autoComplete="new-password" />
          {err && <div className="auth-err" role="alert"><Icon name="warn" /><span>{err}</span></div>}
          <button className="btn pri blk auth-go" disabled={busy}>{busy ? <><span className="spin" />Saving…</> : <>Save and continue<Icon name="arrow" /></>}</button>
          <button type="button" className="btn blk" style={{ marginTop: 10 }} onClick={onLogout}>Sign out</button>
        </form>
      </main>
    </div>
  );
}
