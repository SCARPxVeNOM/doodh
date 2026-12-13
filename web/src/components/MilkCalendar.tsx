import { useEffect, useState } from 'react';
import { Button } from '@/components/ui/button';
import { ChevronLeft, ChevronRight } from 'lucide-react';
import { api } from '../lib/api';
import { fmtDate, fmtMonth, qtyLabel, qtyShort, rs, slotLabel, weekday, shiftMonth } from '../lib/format';
import type { CalendarDay, MonthCalendar } from '../lib/types';
import { t } from '../lib/i18n';

const HEAD = ['Su', 'Mo', 'Tu', 'We', 'Th', 'Fr', 'Sa'];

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
  if (d.none) return t('Not a customer on this day.');
  if (d.skip && !d.extras?.length) return `${t('Milk stopped')}${d.skipBy ? `, ${t('recorded by {name}', { name: d.skipBy })}` : ''}. ${t('Credited on the bill.')}`;
  if (stopped(d)) return t('Milk was stopped until restarted. No charge.');
  const parts = [d.skip ? t('Regular milk stopped') : `${qtyLabel(d.qty)} ${slotLabel(d.slot).toLowerCase()}`];
  if (d.qty !== d.regularQty) parts.push(t('regular {qty}', { qty: qtyLabel(d.regularQty) }));
  for (const e of d.extras || []) parts.push(`+${qtyLabel(e.qty)} ${e.purpose === 'compensation' ? t('compensation') : t('paid extra')}${e.by ? ` (${e.by})` : ''}`);
  if (d.notReceived && !d.skip) parts.push(t('credit for milk not delivered, {qty} received in all', { qty: qtyLabel(d.litres) }));
  if (d.rate) parts.push(`${rs(d.rate)}/L`);
  return parts.join(', ');
}

// A month of one customer's milk at a glance. Answers "did milk go on the 13th?"
// without opening the bill, and uses the same day rules the bill is built from.
// src: where the month comes from; a customer's own app passes its portal address.
export function MilkCalendar({ id, today, tick, src }: { id: number; today: string; tick: number; src?: (month: string) => string }) {
  const [month, setMonth] = useState(today.slice(0, 7));
  const [cal, setCal] = useState<MonthCalendar | null>(null);
  const [picked, setPicked] = useState<string | null>(today);

  useEffect(() => {
    let live = true;
    api<MonthCalendar>(src ? src(month) : `/api/customers/${id}/calendar?month=${month}`).then((c) => { if (live) setCal(c); });
    return () => { live = false; };
  }, [id, month, tick]);

  if (!cal) return <div className="cal-wrap" aria-busy="true" />;
  const lead = new Date(`${cal.days[0].date}T00:00:00Z`).getUTCDay();
  const upTo = cal.days.filter((d) => d.date <= today && !d.none);
  const litres = upTo.reduce((s, d) => s + (d.litres || 0), 0);
  const changes = upTo.filter((d) => kind(d) !== 'regular').length;
  const sel = cal.days.find((d) => d.date === picked);
  const canBack = month > cal.start.slice(0, 7);
  const canFwd = month < shiftMonth(today.slice(0, 7), 1);

  return (
    <section className="cal-wrap" aria-label={t('Milk calendar')}>
      <div className="cal-head">
        <div>
          <h2 className="h2">{fmtMonth(month)}</h2>
          <div className="muted small">
            {upTo.length ? `${month === today.slice(0, 7) ? t('So far') : t('In all')} ${Math.round(litres * 100) / 100} ${t('litres')}, ${changes ? t('{n} days with changes', { n: changes }) : t('every day regular')}` : t('Not started yet')}
          </div>
        </div>
        <div className="cal-nav">
          <Button variant="outline" size="icon-sm" className="text-muted-foreground disabled:opacity-35" onClick={() => setMonth(shiftMonth(month, -1))} disabled={!canBack} aria-label={t('Previous month')}><ChevronLeft /></Button>
          <Button variant="outline" size="icon-sm" className="text-muted-foreground disabled:opacity-35" onClick={() => setMonth(shiftMonth(month, 1))} disabled={!canFwd} aria-label={t('Next month')}><ChevronRight /></Button>
        </div>
      </div>

      <div className="cal" role="grid">
        {HEAD.map((h) => <div key={h} className="cal-dow" aria-hidden="true">{t(h)}</div>)}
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
              {!d.none && <span className="cal-q num">{!d.litres && (d.skip || stopped(d)) ? '-' : qtyShort(d.litres || 0)}</span>}
            </button>
          );
        })}
      </div>

      <p className="cal-detail" aria-live="polite">
        {sel && !sel.none
          ? <><strong>{weekday(sel.date)}, {fmtDate(sel.date)}{sel.date > today ? ` (${t('ahead')})` : ''}:</strong> {describe(sel)}</>
          : <span className="faint">{t('Tap a day to see its full account.')}</span>}
      </p>
      <ul className="cal-key" aria-label={t('What the colours mean')}>
        <li><i className="regular" />{t('Regular')}</li>
        <li><i className="changed" />{t('Changed')}</li>
        <li><i className="off" />{t('Stopped')}</li>
        <li><i className="comp" />{t('Compensation')}</li>
        <li><i className="missing" />{t('Not delivered')}</li>
      </ul>
    </section>
  );
}
