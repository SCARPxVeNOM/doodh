import { useEffect, useState } from 'react';
import { Bot, X } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { api } from '../lib/api';
import { t } from '../lib/i18n';

interface AgentInfo { name: string; title: string; role: string; model: string; checks: string[]; memory: string[]; handsTo: string[] }
interface Nickname { id: number; phrase: string; name: string; uses: number }
interface Team { enabled: boolean; model: string | null; today: { used: number; dailyLimit: number } | null; agents: AgentInfo[]; nicknames: Nickname[] }

// Who runs the conversation, and what they remember about this dairy. A nickname can be forgotten here.
export function AgentsPanel({ tick, notify }: { tick: number; notify: (text: string, tone?: 'ok' | 'error') => void }) {
  const [team, setTeam] = useState<Team | null>(null);
  const [again, setAgain] = useState(0);
  useEffect(() => { api<Team>('/api/agents').then(setTeam).catch(() => {}); }, [tick, again]);
  if (!team) return null;

  async function forget(n: Nickname) {
    try {
      await api('/api/agents/forget', { method: 'POST', body: { id: n.id } });
      notify(t('Forgotten: “{phrase}”', { phrase: n.phrase }));
      setAgain((x) => x + 1);
    } catch (e) { notify((e as Error).message, 'error'); }
  }

  return (
    <section className="panel section-gap agents-panel" aria-labelledby="agents-title">
      <div className="panel-head">
        <h2 className="h2" id="agents-title"><Bot aria-hidden="true" />{t('Sathi\'s team')}</h2>
        <span className="faint small">{team.enabled ? `${team.model}${team.today ? ` · ${t('{used} of {limit} calls today', { used: team.today.used, limit: team.today.dailyLimit })}` : ''}` : t('Off: needs SARVAM_API_KEY')}</span>
      </div>
      <p className="panel-sub">{t('The agents talk; your rules check every name and rupee, and nothing saves without your “yes”.')}</p>
      <ul className="agents-list">
        {team.agents.map((a) => (
          <li key={a.name}>
            <strong>{a.title}</strong>
            <span className="faint small">{a.role}</span>
          </li>
        ))}
      </ul>
      <h3 className="h3">{t('What Sathi remembers')}</h3>
      {team.nicknames.length ? (
        <ul className="dues sales">
          {team.nicknames.map((n) => (
            <li key={n.id}>
              <div><strong>“{n.phrase}”</strong><div className="faint small">{t('means {name} · used {n}×', { name: n.name, n: n.uses })}</div></div>
              <span />
              <Button variant="ghost" size="xs" onClick={() => forget(n)} aria-label={t('Forget “{phrase}”', { phrase: n.phrase })}><X />{t('Forget')}</Button>
            </li>
          ))}
        </ul>
      ) : <p className="muted small">{t('No nicknames yet. When you answer “which customer?” in your own words and say “yes”, Sathi remembers them.')}</p>}
    </section>
  );
}
