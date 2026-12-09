import { useState } from 'react';
import { api } from '../api';
import { dt } from '../lib/format';
import { Empty, Loading, useLoad } from '../ui/kit';
import { useDebounced } from './Bills';

const LABEL: Record<string, string> = {
  'auth.login': 'Signed in', 'auth.password_change': 'Changed password', 'estimate.create': 'Created estimate', 'estimate.revise': 'Revised estimate',
  'estimate.approve': 'Approved estimate', 'estimate.reject': 'Sent back estimate', 'bill.create': 'Generated bill', 'voucher.create': 'Bought old gold', 'oldgold.quote': 'Priced old gold', 'oldgold.reprice': 'Re-priced old gold', 'oldgold.approve': 'Approved old gold price', 'oldgold.reject': 'Sent back old gold', 'oldgold.cancel': 'Cancelled old gold quote', 'oldgold.pay': 'Paid old gold seller', 'auth.new_device': 'Signed in from a new device',
  'rates.set': 'Updated rates', 'settings.update': 'Changed shop settings', 'user.create': 'Added user', 'user.update': 'Changed user',
  'product.create': 'Added stock item', 'estimate.rate_approve': 'Approved special rate', 'estimate.rate_changed': 'Changed and approved rate', 'estimate.rate_reject': 'Sent back special rate', 'setup.owner': 'Created owner login', 'security.end_session': 'Signed out a session', 'security.unlock': 'Unlocked a login', 'security.settings': 'Changed security settings', 'product.update': 'Edited stock item', 'product.delete': 'Removed stock item', 'cash.opening': 'Set opening cash',
};

export function Audit() {
  const [q, setQ] = useState('');
  const [page, setPage] = useState(0);
  const dq = useDebounced(q);
  const { data, loading } = useLoad(() => api<any[]>(`/audit?limit=100&offset=${page * 100}${dq ? `&q=${encodeURIComponent(dq)}` : ''}`), [dq, page]);
  return (
    <div className="card">
      <div className="card-h"><input className="in" placeholder="Search by number, action or staff name" value={q} onChange={(e) => { setQ(e.target.value); setPage(0); }} style={{ width: 300, height: 38 }} />
        <span className="small muted right">Every action is recorded here and cannot be edited or deleted.</span></div>
      {loading && !data ? <Loading /> : !data?.length ? <Empty text="No matching entries" icon="audit" /> : (
        <>
          <div className="scroll"><table className="t">
            <thead><tr><th>When</th><th>Staff</th><th>Action</th><th>Reference</th><th>Details</th></tr></thead>
            <tbody>{data.map((a) => (
              <tr key={a.id}><td className="num small">{dt(a.at)}</td><td>{a.user || 'System'}<div className="small muted" style={{ textTransform: 'capitalize' }}>{a.role}</div></td>
                <td>{LABEL[a.action] || a.action}</td><td className="num">{a.ref}</td><td><div className="audit-detail" title={a.detail ? JSON.stringify(a.detail) : ''}>{a.detail ? JSON.stringify(a.detail) : ''}</div></td></tr>))}</tbody>
          </table></div>
          <div className="pager"><button className="btn sm" disabled={page === 0} onClick={() => setPage(page - 1)}>Newer</button><button className="btn sm" disabled={data.length < 100} onClick={() => setPage(page + 1)}>Older</button></div>
        </>
      )}
    </div>
  );
}
