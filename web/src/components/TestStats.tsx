import { useEffect, useState } from 'react';
import { Button } from '@/components/ui/button';
import { api } from '../lib/api';
import type { TaskRow, TaskSummary } from '../lib/types';
import { KIND } from './Understood';

// User-testing counts: did people finish by voice alone, and how long did it take?
// Filled automatically from the Bolo tab; kept when demo data is reset.
export function TestStats({ tick, notify, demoTools }: { tick: number; notify: (t: string, tone?: 'ok' | 'error') => void; demoTools: boolean }) {
  const [s, setS] = useState<TaskSummary | null>(null);
  const [armed, setArmed] = useState(false);
  const [again, setAgain] = useState(0);
  useEffect(() => { api<TaskSummary>('/api/tasks').then(setS).catch(() => {}); }, [tick, again]);

  async function clearAll() {
    if (!armed) { setArmed(true); setTimeout(() => setArmed(false), 3500); return; }
    setArmed(false);
    try { await api('/api/tasks/reset', { method: 'POST' }); notify('Testing ki ginti saaf ho gayi'); setAgain((x) => x + 1); }
    catch (e) { notify((e as Error).message, 'error'); }
  }

  if (!s) return null;
  const share = s.done ? Math.round((s.voiceOnly / s.done) * 100) : null;

  return (
    <section className="trial" aria-labelledby="trial-title">
      <div className="trial-head">
        <div>
          <h2 id="trial-title" className="h2">Bolkar kitna kaam hua</h2>
          <p className="muted small">
            Bolo tab ka har kaam yahan ginta hai, user testing ke liye.{s.total > 0 && ` ${s.testers} ${s.testers === 1 ? 'vyakti' : 'log'}, ${s.total} kaam.`}{demoTools && ' Demo reset se yeh nahi mitta.'}
          </p>
        </div>
        {demoTools && s.total > 0 && (
          <Button variant={armed ? 'destructive' : 'ghost'} size="sm" className={armed ? '' : 'text-muted-foreground'} onClick={clearAll}>
            {armed ? 'Pakka? Ginti saaf hogi' : 'Ginti saaf kariye'}
          </Button>
        )}
      </div>

      {s.total === 0 ? (
        <p className="muted" style={{ margin: 0 }}>Abhi koi kaam nahi gina gaya. Bolo tab par mic dabakar ek kaam poora kariye, yahan dikhega.</p>
      ) : (
        <>
          <dl className="kpis">
            <div>
              <dt>Kaam poore hue</dt>
              <dd className="num">{s.done}</dd>
              <p>{s.total} mein se; {s.cancelled} cancel</p>
            </div>
            <div>
              <dt>Sirf awaaz se</dt>
              <dd className="num">{share == null ? '–' : `${share}%`}</dd>
              {share != null && <div className="meter" aria-hidden="true"><i style={{ width: `${share}%` }} /></div>}
              <p>{s.voiceOnly} kaam bina type ya tap kiye</p>
            </div>
            <div>
              <dt>Aam samay</dt>
              <dd className="num">{s.medianSeconds == null ? '–' : `${Math.round(s.medianSeconds)} sec`}</dd>
              <p>Pehle shabd se save tak (median)</p>
            </div>
            <div>
              <dt>Wapas liye</dt>
              <dd className="num">{s.undone}</dd>
              <p>Galat suna, ek tap mein theek</p>
            </div>
          </dl>

          <table className="trial-table">
            <caption className="sr-only">Pichhle {s.recent.length} kaam</caption>
            <thead>
              <tr><th className="who-col">Kaun</th><th>Kaam</th><th>Kaise</th><th className="r">Samay</th><th>Nateeja</th></tr>
            </thead>
            <tbody>
              {s.recent.map((r) => (
                <tr key={r.id}>
                  <td className="who-col">{r.actor}</td>
                  <td>{KIND[r.intent]?.label || r.intent}</td>
                  <td>{how(r)}</td>
                  <td className="r num-cell">{Math.round(r.ms / 1000)} sec</td>
                  <td><Outcome r={r} /></td>
                </tr>
              ))}
            </tbody>
          </table>
        </>
      )}
    </section>
  );
}

function how(r: TaskRow) {
  const parts = [
    r.spoken && `${r.spoken} bola`,
    r.typed && `${r.typed} likha`,
    r.tapped && `${r.tapped} tap`,
    r.questions && `${r.questions} sawaal`,
  ].filter(Boolean);
  return parts.join(', ');
}

function Outcome({ r }: { r: TaskRow }) {
  if (r.undone) return <span className="outcome undone">Save, phir wapas</span>;
  if (r.outcome === 'saved') return <span className="outcome saved">{!r.typed && !r.tapped ? 'Save, sirf awaaz' : 'Save'}</span>;
  if (r.outcome === 'answered') return <span className="outcome saved">Jawab mila</span>;
  return <span className="outcome cancelled">Cancel</span>;
}
