import { useEffect, useState } from 'react';
import type { Shared } from '../App';
import { api } from '../lib/api';
import { timeAgo } from '../lib/format';
import type { Activity } from '../lib/types';
import { Avatar } from '../components/Operator';

export default function Log({ tick, notify }: Shared) {
  const [rows, setRows] = useState<Activity[]>([]);
  const [armed, setArmed] = useState(false);
  useEffect(() => { api<Activity[]>('/api/activity?limit=80').then(setRows); }, [tick]);

  async function reset() {
    if (!armed) { setArmed(true); setTimeout(() => setArmed(false), 3000); return; }
    await api('/api/demo/reset', { method: 'POST' });
    setArmed(false);
    notify('Demo data dobara load ho gaya');
    setRows(await api<Activity[]>('/api/activity?limit=80'));
  }

  return (
    <>
      <div className="page-head">
        <div>
          <h1 className="page-title">Family log</h1>
          <p className="page-sub">Har confirm ki hui entry: kisne, kab, kya. Kuch mitaya nahi jaata.</p>
        </div>
        <button className="btn quiet sm" onClick={reset}>{armed ? 'Pakka? Sab data reset hoga' : 'Demo data reset'}</button>
      </div>
      <ul className="log">
        {rows.map((r) => (
          <li key={r.id}>
            <Avatar name={r.actor} />
            <div>
              <div className="t"><strong>{r.actor}</strong> {r.detail?.text || r.action}</div>
              <div className="w">{timeAgo(r.at)}{r.detail?.forced ? ', conflict dekhkar bhi save kiya' : ''}</div>
            </div>
          </li>
        ))}
      </ul>
    </>
  );
}
