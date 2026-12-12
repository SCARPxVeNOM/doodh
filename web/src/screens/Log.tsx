import { useEffect, useState } from 'react';
import { Button } from '@/components/ui/button';
import { KeyRound, Sparkles } from 'lucide-react';
import type { Shared } from '../App';
import { api } from '../lib/api';
import { addDays, fmtDate, timeAgo, utcToDate, weekday } from '../lib/format';
import type { Activity } from '../lib/types';
import { Avatar } from '../components/Operator';
import { TestStats } from '../components/TestStats';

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
      notify('Demo data dobara load ho gaya');
      refresh();
    } catch (e) { notify((e as Error).message, 'error'); }
  }

  const days: { day: string; items: Activity[] }[] = [];
  for (const r of rows) {
    const d = istDay(r.at);
    if (days.at(-1)?.day !== d) days.push({ day: d, items: [] });
    days.at(-1)!.items.push(r);
  }
  const label = (d: string) => (d === meta.today ? 'Aaj' : d === addDays(meta.today, -1) ? 'Kal' : `${weekday(d)}, ${fmtDate(d)}`);

  return (
    <>
      <div className="page-head">
        <div>
          <h1 className="page-title">Family log</h1>
          <p className="page-sub">Har confirm ki hui entry: kisne, kab, kya. Kuch mitaya nahi jaata.</p>
        </div>
        {meta.demoTools && <Button variant={armed ? 'destructive' : 'outline'} size="sm" onClick={reset}>{armed ? 'Pakka? Sab data reset hoga' : 'Demo data reset'}</Button>}
      </div>
      <TestStats tick={tick} notify={notify} demoTools={meta.demoTools} />
      {days.map(({ day, items }) => (
        <section key={day} className="log-day">
          <h2 className="log-date">{label(day)}<span>{items.length} {items.length === 1 ? 'entry' : 'entries'}</span></h2>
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
                    <div className="w">{timeAgo(r.at)}{r.detail?.forced ? ', chetavni dekhkar bhi save kiya' : ''}</div>
                  </div>
                </li>
              );
            })}
          </ul>
        </section>
      ))}
      {rows.length === 0 && <p className="empty-state">Abhi koi entry nahi hai. Bolo tab se pehli entry kariye.</p>}

      {/* Whether the optional Sarvam AI backup is on: kept here, off the Bolo screen. */}
      {meta.ai && (
        meta.ai.enabled ? (
          <p className="ai-status on section-gap" role="status">
            <Sparkles aria-hidden="true" />
            <span><strong>Sarvam AI backup chalu.</strong> Jo baat rules na samjhein, Sarvam AI samjhata hai. Doosri bhashayein bhi. Save aap hi ki “haan” se hota hai.</span>
          </p>
        ) : (
          <div className="ai-status ai-card section-gap" role="status">
            <KeyRound aria-hidden="true" />
            <div>
              <p><strong>Sarvam AI key set nahi hai.</strong> App abhi sirf apne rules se Hindi aur Hinglish samajh raha hai. Key daalne par alag tarah se kahi baatein aur doosri Indian bhashayein bhi samjhega.</p>
              <p className="ai-how">For better results, add a Sarvam AI API key: <code>SARVAM_API_KEY</code> in <code>.env</code> (Docker) or in the host's environment variables.</p>
            </div>
          </div>
        )
      )}
    </>
  );
}
