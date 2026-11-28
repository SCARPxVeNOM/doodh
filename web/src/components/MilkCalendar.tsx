import { useEffect, useState } from 'react';
import { Button } from '@/components/ui/button';
import { ChevronLeft, ChevronRight } from 'lucide-react';
import { api } from '../lib/api';
import { fmtDate, fmtMonth, qtyLabel, qtyShort, rs, slotLabel, weekday } from '../lib/format';
import type { CalendarDay, MonthCalendar } from '../lib/types';

const HEAD = ['Ra', 'So', 'Ma', 'Bu', 'Gu', 'Shu', 'Sha'];

const shiftMonth = (m: string, n: number) => {
  const [y, mo] = m.split('-').map(Number);
  const d = new Date(Date.UTC(y, mo - 1 + n, 1));
  return d.toISOString().slice(0, 7);
};

// A customer who stopped taking milk ("doodh lena band kar diya"): no milk and no charge until restarted.
const stopped = (d: CalendarDay) => !d.none && d.regularQty === 0 && !d.extras?.length;

function kind(d: CalendarDay) {
  if (d.none) return 'none';
  if (d.skip || stopped(d)) return 'off';
  if (d.notReceived) return 'missing';
  if (d.extras?.some((e) => e.purpose === 'compensation')) return 'comp';
  if (d.extras?.length || d.qty !== d.regularQty || d.slot !== d.regularSlot) return 'changed';
  return 'regular';
}

function describe(d: CalendarDay) {
  if (d.none) return 'Is din grahak nahi the.';
  if (d.skip) return `Doodh band${d.skipBy ? `, ${d.skipBy} ne darj kiya` : ''}. Bill mein credit.`;
  if (stopped(d)) return 'Doodh band tha, jab tak phir shuru na ho. Koi charge nahi.';
  const parts = [`${qtyLabel(d.qty)} ${slotLabel(d.slot).toLowerCase()}`];
  if (d.qty !== d.regularQty) parts.push(`regular ${qtyLabel(d.regularQty)}`);
  for (const e of d.extras || []) parts.push(`+${qtyLabel(e.qty)} ${e.purpose === 'compensation' ? 'compensation' : 'paid extra'}${e.by ? ` (${e.by})` : ''}`);
  if (d.notReceived) parts.push('doodh nahi mila, charge hata');
  if (d.rate) parts.push(`${rs(d.rate)}/L`);
  return parts.join(', ');
}

// A month of one customer's milk at a glance. Answers "did milk go on the 13th?"
// without opening the bill, and uses the same day rules the bill is built from.
export function MilkCalendar({ id, today, tick }: { id: number; today: string; tick: number }) {
  const [month, setMonth] = useState(today.slice(0, 7));
  const [cal, setCal] = useState<MonthCalendar | null>(null);
  const [picked, setPicked] = useState<string | null>(today);

  useEffect(() => {
    let live = true;
    api<MonthCalendar>(`/api/customers/${id}/calendar?month=${month}`).then((c) => { if (live) setCal(c); });
    return () => { live = false; };
  }, [id, month, tick]);

  if (!cal) return <div className="cal-wrap" aria-busy="true" />;
  const lead = new Date(`${cal.days[0].date}T00:00:00Z`).getUTCDay();
  const upTo = cal.days.filter((d) => d.date <= today && !d.none);
  const litres = upTo.reduce((s, d) => s + (d.notReceived ? 0 : d.litres || 0), 0);
  const changes = upTo.filter((d) => kind(d) !== 'regular').length;
  const sel = cal.days.find((d) => d.date === picked);
  const canBack = month > cal.start.slice(0, 7);
  const canFwd = month < shiftMonth(today.slice(0, 7), 1);

  return (
    <section className="cal-wrap" aria-label="Doodh calendar">
      <div className="cal-head">
        <div>
          <h2 className="h2">{fmtMonth(month)}</h2>
          <div className="muted small">
            {upTo.length ? `${month === today.slice(0, 7) ? 'Ab tak' : 'Kul'} ${Math.round(litres * 100) / 100} litre, ${changes ? `${changes} din badlaav` : 'sab din regular'}` : 'Abhi shuru nahi hua'}
          </div>
        </div>
        <div className="cal-nav">
          <Button variant="outline" size="icon-sm" className="text-muted-foreground disabled:opacity-35" onClick={() => setMonth(shiftMonth(month, -1))} disabled={!canBack} aria-label="Pichhla mahina"><ChevronLeft /></Button>
          <Button variant="outline" size="icon-sm" className="text-muted-foreground disabled:opacity-35" onClick={() => setMonth(shiftMonth(month, 1))} disabled={!canFwd} aria-label="Agla mahina"><ChevronRight /></Button>
        </div>
      </div>

      <div className="cal" role="grid">
        {HEAD.map((h) => <div key={h} className="cal-dow" aria-hidden="true">{h}</div>)}
        {Array.from({ length: lead }, (_, i) => <div key={`b${i}`} aria-hidden="true" />)}
        {cal.days.map((d) => {
          const k = kind(d);
          const future = d.date > today;
          return (
            <button
              key={d.date}
              className={`cal-day ${k}${future ? ' future' : ''}${d.date === today ? ' today' : ''}`}
              aria-pressed={picked === d.date}
              aria-label={`${fmtDate(d.date)}: ${describe(d)}`}
              onClick={() => setPicked(d.date)}
              disabled={d.none}
            >
              <span className="cal-n">{Number(d.date.slice(8))}</span>
              {!d.none && <span className="cal-q num">{d.skip || stopped(d) ? '–' : qtyShort(d.litres || 0)}</span>}
            </button>
          );
        })}
      </div>

      <p className="cal-detail" aria-live="polite">
        {sel && !sel.none
          ? <><strong>{weekday(sel.date)}, {fmtDate(sel.date)}{sel.date > today ? ' (aage)' : ''}:</strong> {describe(sel)}</>
          : <span className="faint">Kisi din par dabaiye, us din ka poora hisaab dikhega.</span>}
      </p>
      <ul className="cal-key" aria-label="Rang ka matlab">
        <li><i className="regular" />Regular</li>
        <li><i className="changed" />Badlaav</li>
        <li><i className="off" />Band</li>
        <li><i className="comp" />Compensation</li>
        <li><i className="missing" />Nahi mila</li>
      </ul>
    </section>
  );
}
