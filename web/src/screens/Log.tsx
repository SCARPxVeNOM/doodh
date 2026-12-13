import { useEffect, useState } from 'react';
import { Button } from '@/components/ui/button';
import { KeyRound, Sparkles } from 'lucide-react';
import type { Shared } from '../App';
import { api } from '../lib/api';
import { addDays, fmtDate, timeAgo, utcToDate, weekday } from '../lib/format';
import type { Activity } from '../lib/types';
import { Avatar } from '../components/Operator';
import { TestStats } from '../components/TestStats';
import { AgentsPanel } from '../components/AgentsPanel';
import { t } from '../lib/i18n';

// The log is read by day ("what changed yesterday?"), so entries are grouped that way.
const istDay = (at: string) => new Date(utcToDate(at).getTime() + 5.5 * 3600e3).toISOString().slice(0, 10);

export default function Log({ meta, tick, notify, refresh }: Shared) {
  const [rows, setRows] = useState<Activity[]>([]);
  const [armed, setArmed] = useState(false);
  useEffect(() => {
    let live = true;
    api<Activity[]>('/api/activity?limit=120').then((r) => { if (live) setRows(r); });
    return () => { live = false; };
  }, [tick]);

  async function reset() {
    if (!armed) { setArmed(true); setTimeout(() => setArmed(false), 3500); return; }
    setArmed(false);
    try {
      await api('/api/demo/reset', { method: 'POST' });
      notify(t('Demo data loaded again'));
      refresh();
    } catch (e) { notify((e as Error).message, 'error'); }
  }

  const days: { day: string; items: Activity[] }[] = [];
  for (const r of rows) {
    const d = istDay(r.at);
    if (days.at(-1)?.day !== d) days.push({ day: d, items: [] });
    days.at(-1)!.items.push(r);
  }
  const label = (d: string) => (d === meta.today ? t('Today') : d === addDays(meta.today, -1) ? t('Yesterday') : `${weekday(d)}, ${fmtDate(d)}`);

  return (
    <>
      <div className="page-head">
        <div>
          <h1 className="page-title">{t('Family log')}</h1>
          <p className="page-sub">{t('Every confirmed entry: who, when, what. Nothing is erased.')}</p>
        </div>
        {meta.demoTools && <Button variant={armed ? 'destructive' : 'outline'} size="sm" onClick={reset}>{armed ? t('Sure? All data will be reset') : t('Reset demo data')}</Button>}
      </div>
      <TestStats tick={tick} notify={notify} demoTools={meta.demoTools} />
      <AgentsPanel tick={tick} notify={notify} />
      {days.map(({ day, items }) => (
        <section key={day} className="log-day">
          <h2 className="log-date">{label(day)}<span>{items.length === 1 ? t('1 entry') : t('{n} entries', { n: items.length })}</span></h2>
          <ul className="log">
            {items.map((r) => {
              const who = r.actor === 'Seed' ? 'Demo' : r.actor;
              // Taken back later, or itself a take-back: shown muted. Nothing is removed from the log.
              const undone = Boolean(r.undone) || r.action === 'undo' || r.action === 'void' || r.action.startsWith('void_');
              return (
                <li key={r.id} className={undone ? 'undone' : ''}>
                  <Avatar name={who} />
                  <div>
                    <div className="t"><strong>{who}</strong> {r.detail?.text || r.action}</div>
                    <div className="w">{timeAgo(r.at)}{r.detail?.forced ? `, ${t('saved despite the warning')}` : ''}</div>
                  </div>
                </li>
              );
            })}
          </ul>
        </section>
      ))}
      {rows.length === 0 && <p className="empty-state">{t('No entries yet. Make the first one from the Speak tab.')}</p>}

      {/* Whether the optional AI backup is on: kept here, off the Bolo screen. */}
      {meta.ai && (
        meta.ai.enabled ? (
          <p className="ai-status on section-gap" role="status">
            <Sparkles aria-hidden="true" />
            <span><strong>{t('AI help is on ({provider}).', { provider: meta.ai.provider || '' })}</strong> {t('What the rules miss, the AI works out, in other languages too. Nothing saves without your “yes”.')}</span>
          </p>
        ) : (
          <div className="ai-status ai-card section-gap" role="status">
            <KeyRound aria-hidden="true" />
            <div>
              <p><strong>{t('AI help is off.')}</strong> {t('The app understands Hindi and Hinglish by its own rules for now. With a key it also understands things said another way and other Indian languages.')}</p>
              <p className="ai-how">For better results, set <code>GEMINI_API_KEY</code> or <code>SARVAM_API_KEY</code> in <code>.env</code> (Docker) or in the host's environment variables.</p>
            </div>
          </div>
        )
      )}
    </>
  );
}
