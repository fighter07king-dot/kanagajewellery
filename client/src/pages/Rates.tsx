import { useState } from 'react';
import { api } from '../api';
import { dt, inr0 } from '../lib/format';
import { Icon } from '../ui/Icon';
import { Btn, Empty, Loading, Note, useApp, useLoad } from '../ui/kit';

const FIELDS: [string, string][] = [['g24', 'Gold 24K (999)'], ['g22', 'Gold 22K (916)'], ['g18', 'Gold 18K (750)'], ['s999', 'Silver 999'], ['s925', 'Silver 925'], ['oldG24', 'Old gold buying – per g fine'], ['oldSilver', 'Old silver buying – per g fine']];

export function RatesPage() {
  const { user, toast, refreshMeta } = useApp();
  const admin = user.role === 'admin';
  const { data, loading, reload } = useLoad(() => api<any>('/rates'), []);
  const [form, setForm] = useState<Record<string, string> | null>(null);
  const [busy, setBusy] = useState(false);
  const cur = data?.current;
  const vals = form || Object.fromEntries(FIELDS.map(([k]) => [k, cur ? String(cur[k]) : '']));

  async function save() {
    setBusy(true);
    try { await api('/rates', { method: 'POST', body: vals }); toast('Today’s rates updated', 'ok'); setForm(null); reload(); refreshMeta(); }
    catch (e: any) { toast(e.message, 'err'); } finally { setBusy(false); }
  }
  function derive() {
    const g = parseFloat(vals.g24); if (!g) return toast('Enter the 24K rate first', 'err');
    setForm({ ...vals, g22: String(Math.round(g * 0.916)), g18: String(Math.round(g * 0.75)) });
    toast('22K = 91.6% and 18K = 75% of 24K. Adjust if needed, then update.');
  }

  if (loading && !data) return <Loading />;
  return (
    <div className="split">
      <div className="card"><div className="card-h"><h3>Board rate per gram</h3>{cur && <span className="small muted">Last updated {dt(cur.setAt)} by {cur.setBy || 'system'}</span>}</div>
        <div className="card-b">
          {!admin && <Note kind="i">Only the admin can change rates. Every new estimate and purchase uses these rates – staff cannot type a different rate.</Note>}
          <div className="grid g2" style={{ gap: '0 16px' }}>
            {FIELDS.map(([k, l]) => <label className="f" key={k}><span>{l}</span><input className="in r num" inputMode="decimal" readOnly={!admin} value={vals[k]} onChange={(e) => setForm({ ...vals, [k]: e.target.value })} /></label>)}
          </div>
          {admin && <div className="row"><button className="btn" onClick={derive}>Work out 22K &amp; 18K from 24K</button><Btn className="pri" busy={busy} onClick={save}><Icon name="check" />Update today’s rates</Btn></div>}
        </div></div>
      <div className="card"><div className="card-h"><h3>Rate history</h3></div>
        {!data?.history?.length ? <Empty text="No rates yet" icon="rates" /> : (
          <div className="scroll"><table className="t"><thead><tr><th>When</th><th className="r">24K</th><th className="r">22K</th><th className="r">Silver</th></tr></thead>
            <tbody>{data.history.slice(0, 20).map((h: any) => <tr key={h.id}><td className="num small">{dt(h.setAt)}<div className="muted">{h.setBy}</div></td><td className="r num">{inr0(h.g24)}</td><td className="r num">{inr0(h.g22)}</td><td className="r num">{inr0(h.s999)}</td></tr>)}</tbody></table></div>)}
      </div>
    </div>
  );
}
