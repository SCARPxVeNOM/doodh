import { Moon, Sun } from 'lucide-react';
import { qtyLabel } from '../lib/format';
import type { DeliveryDay } from '../lib/types';

// Litres and houses for each round, then everything that differs from the routine.
// Used under the mic for today, and in the answer to "kal kitna doodh jaana hai?".
export function DayGlance({ day, when }: { day: DeliveryDay; when: string }) {
  const changes = [...day.morning, ...day.evening].filter((i) => i.tags.length);
  return (
    <>
      <div className="glance">
        <div>
          <div className="label"><Sun />Subah</div>
          <div className="big num">{day.totals.morning}<small>litre, {day.morning.length} ghar</small></div>
        </div>
        <div>
          <div className="label"><Moon />Shaam</div>
          <div className="big num">{day.totals.evening}<small>litre, {day.evening.length} ghar</small></div>
        </div>
      </div>
      {day.skipped.length + changes.length > 0 ? (
        <ul className="changes">
          {day.skipped.map((s) => <li key={`s${s.id}`}><span className="mark off" />{s.name} ko {when} doodh nahi jayega{s.skipBy ? `, ${s.skipBy} ne bataya` : ''}</li>)}
          {changes.map((c) => <li key={`c${c.id}`}><span className={`mark${c.tags.some((t) => /compensation/.test(t)) ? ' comp' : ''}`} />{c.name}: {c.tags.join(', ')} ({qtyLabel(c.total)} kul)</li>)}
        </ul>
      ) : <p className="muted" style={{ marginTop: 14 }}>{when[0].toUpperCase() + when.slice(1)} sab regular hai. Koi badlaav nahi.</p>}
    </>
  );
}
