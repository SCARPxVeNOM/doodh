import { Languages } from 'lucide-react';
import { LANGUAGES, setLang, t, useLang, type Lang } from '../lib/i18n';

// One switch for the whole app: screens, the voice that answers, and the language the mic listens for.
// English and Hinglish are built in; the others are translated by the Sarvam agents, so they need its key.
export function LanguagePicker({ agentsOn, className = 'lang-pick' }: { agentsOn: boolean; className?: string }) {
  const lang = useLang();
  return (
    <label className={className}>
      <Languages aria-hidden="true" />
      <span className="sr-only">{t('Language')}</span>
      <select value={lang} onChange={(e) => setLang(e.target.value as Lang)}>
        {LANGUAGES.map((l) => {
          const needsKey = l.code !== 'en' && l.code !== 'hinglish' && !agentsOn;
          return <option key={l.code} value={l.code} disabled={needsKey}>{l.label}{needsKey ? ` (${t('needs Sarvam key')})` : ''}</option>;
        })}
      </select>
    </label>
  );
}
