import { useEffect, useState } from 'react';
import { Button } from '@/components/ui/button';
import { api } from '../lib/api';
import type { TaskRow, TaskSummary } from '../lib/types';
import { KIND } from './Understood';
import { t } from '../lib/i18n';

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
    try { await api('/api/tasks/reset', { method: 'POST' }); notify(t('Testing counts cleared')); setAgain((x) => x + 1); }
    catch (e) { notify((e as Error).message, 'error'); }
  }

  if (!s) return null;
  const share = s.done ? Math.round((s.voiceOnly / s.done) * 100) : null;

  return (
    <section className="trial" aria-labelledby="trial-title">
      <div className="trial-head">
        <div>
          <h2 id="trial-title" className="h2">{t('Work done by voice')}</h2>
          <p className="muted small">
            {t('Every job on the Speak tab is counted here, for user testing.')}{s.total > 0 && ` ${t('{people} people, {jobs} jobs.', { people: s.testers, jobs: s.total })}`}{demoTools && ` ${t('A demo reset does not clear this.')}`}
          </p>
        </div>
        {demoTools && s.total > 0 && (
          <Button variant={armed ? 'destructive' : 'ghost'} size="sm" className={armed ? '' : 'text-muted-foreground'} onClick={clearAll}>
            {armed ? t('Sure? The counts will be cleared') : t('Clear counts')}
          </Button>
        )}
      </div>

      {s.total === 0 ? (
        <p className="muted" style={{ margin: 0 }}>{t('Nothing counted yet. Finish one job with the mic on the Speak tab and it shows here.')}</p>
      ) : (
        <>
          <dl className="kpis">
            <div>
              <dt>{t('Jobs finished')}</dt>
              <dd className="num">{s.done}</dd>
              <p>{t('of {total}; {cancelled} cancelled', { total: s.total, cancelled: s.cancelled })}</p>
            </div>
            <div>
              <dt>{t('By voice alone')}</dt>
              <dd className="num">{share == null ? '–' : `${share}%`}</dd>
              {share != null && <div className="meter" aria-hidden="true"><i style={{ width: `${share}%` }} /></div>}
              <p>{t('{n} jobs without typing or tapping', { n: s.voiceOnly })}</p>
            </div>
            <div>
              <dt>{t('Usual time')}</dt>
              <dd className="num">{s.medianSeconds == null ? '–' : `${Math.round(s.medianSeconds)} sec`}</dd>
              <p>{t('First word to save (median)')}</p>
            </div>
            <div>
              <dt>{t('Taken back')}</dt>
              <dd className="num">{s.undone}</dd>
              <p>{t('Misheard, fixed in one tap')}</p>
            </div>
          </dl>

          <table className="trial-table">
            <caption className="sr-only">{t('Last {n} jobs', { n: s.recent.length })}</caption>
            <thead>
              <tr><th className="who-col">{t('Who')}</th><th>{t('Job')}</th><th>{t('How')}</th><th className="r">{t('Time')}</th><th>{t('Result')}</th></tr>
            </thead>
            <tbody>
              {s.recent.map((r) => (
                <tr key={r.id}>
                  <td className="who-col">{r.actor}</td>
                  <td>{KIND[r.intent] ? t(KIND[r.intent].label) : r.intent}</td>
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
    r.spoken && t('{n} spoken', { n: r.spoken }),
    r.typed && t('{n} typed', { n: r.typed }),
    r.tapped && t('{n} taps', { n: r.tapped }),
    r.questions && t('{n} questions', { n: r.questions }),
  ].filter(Boolean);
  return parts.join(', ');
}

function Outcome({ r }: { r: TaskRow }) {
  if (r.undone) return <span className="outcome undone">{t('Saved, then taken back')}</span>;
  if (r.outcome === 'saved') return <span className="outcome saved">{!r.typed && !r.tapped ? t('Saved, voice only') : t('Saved')}</span>;
  if (r.outcome === 'answered') return <span className="outcome saved">{t('Answered')}</span>;
  return <span className="outcome cancelled">{t('Cancel')}</span>;
}
