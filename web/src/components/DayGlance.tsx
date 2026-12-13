import { Moon, Sun } from 'lucide-react';
import { qtyLabel } from '../lib/format';
import type { DeliveryDay } from '../lib/types';
import { t } from '../lib/i18n';

// Litres and houses for each round, then everything that differs from the routine.
// Used under the mic for today, and in the answer to "kal kitna doodh jaana hai?".
export function DayGlance({ day, when }: { day: DeliveryDay; when: string }) {
  const changes = [...day.morning, ...day.evening].filter((i) => i.tags.length);
  return (
    <>
      <div className="glance">
        <div>
          <div className="label"><Sun />{t('Morning')}</div>
          <div className="big num">{day.totals.morning}<small>{t('litres, {n} homes', { n: day.morning.length })}</small></div>
        </div>
        <div>
          <div className="label"><Moon />{t('Evening')}</div>
          <div className="big num">{day.totals.evening}<small>{t('litres, {n} homes', { n: day.evening.length })}</small></div>
        </div>
      </div>
      {day.skipped.length + changes.length > 0 ? (
        <ul className="changes">
          {day.skipped.map((s) => <li key={`s${s.id}`}><span className="mark off" />{t('No milk for {name} {when}', { name: s.name, when })}{s.skipBy ? `, ${t('told by {name}', { name: s.skipBy })}` : ''}</li>)}
          {changes.map((c) => <li key={`c${c.id}`}><span className={`mark${c.tags.some((tag) => /compensation/.test(tag)) ? ' comp' : ''}`} />{c.name}: {c.tags.join(', ')} ({t('{qty} in all', { qty: qtyLabel(c.total) })})</li>)}
        </ul>
      ) : <p className="muted" style={{ marginTop: 14 }}>{t('All regular {when}. No changes.', { when })}</p>}
    </>
  );
}
