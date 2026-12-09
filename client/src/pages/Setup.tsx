import { FormEvent, useState } from 'react';
import { api } from '../api';
import type { LoginResult } from '../lib/types';
import { Icon } from '../ui/Icon';
import { PasswordField, Strength, TextField } from '../ui/fields';
import { BrandPanel } from './Login';

/** First start only: create the owner login using the code printed in the server window. */
export function Setup({ onDone }: { onDone: (r: LoginResult) => void }) {
  const [f, setF] = useState({ code: '', shopName: 'Kanaga Jewellers', name: '', username: '', password: '', again: '' });
  const [err, setErr] = useState('');
  const [busy, setBusy] = useState(false);
  const set = (k: keyof typeof f) => (v: string) => setF((x) => ({ ...x, [k]: v }));

  async function submit(e: FormEvent) {
    e.preventDefault();
    if (f.password !== f.again) return setErr('The two passwords do not match.');
    setBusy(true); setErr('');
    try {
      const { again, ...body } = f;
      onDone(await api<LoginResult>('/auth/setup', { method: 'POST', body: { ...body, username: body.username.trim().toLowerCase() } }));
    } catch (e: any) { setErr(e.message); } finally { setBusy(false); }
  }

  return (
    <div className="auth">
      <BrandPanel shopName={f.shopName || 'Kanaga Jewellers'}>
        <ol className="auth-steps">
          <li><b>1</b><span>Create the owner login on this screen.</span></li>
          <li><b>2</b><span>Set today’s gold and silver rates.</span></li>
          <li><b>3</b><span>Add a login for each cashier and pricing staff member.</span></li>
        </ol>
      </BrandPanel>
      <main className="auth-main">
        <form className="auth-card" onSubmit={submit} noValidate>
          <h1>Set up billing</h1>
          <p className="auth-sub">This screen appears only once. Enter the <b>setup code</b> shown in the server window, then create the owner login.</p>
          <TextField label="Setup code" icon="key" value={f.code} onChange={(v) => set('code')(v.toUpperCase())} autoComplete="off" spellCheck={false} maxLength={12} autoFocus placeholder="8 characters" />
          <TextField label="Shop name" value={f.shopName} onChange={set('shopName')} maxLength={80} />
          <div className="grid g2" style={{ gap: '0 14px' }}>
            <TextField label="Your full name" value={f.name} onChange={set('name')} autoComplete="name" maxLength={60} />
            <TextField label="Owner username" icon="user" value={f.username} onChange={set('username')} autoComplete="username" autoCapitalize="none" spellCheck={false} maxLength={32} placeholder="e.g. kanagaraj" />
          </div>
          <PasswordField label="Password" value={f.password} onChange={set('password')} autoComplete="new-password" />
          <Strength value={f.password} />
          <PasswordField label="Repeat password" value={f.again} onChange={set('again')} autoComplete="new-password" />
          {err && <div className="auth-err" role="alert"><Icon name="warn" /><span>{err}</span></div>}
          <button className="btn pri blk auth-go" disabled={busy}>{busy ? <><span className="spin" />Creating…</> : <>Create owner login<Icon name="arrow" /></>}</button>
        </form>
      </main>
    </div>
  );
}
