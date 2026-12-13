import { useEffect, useRef, useState } from 'react';
import { Button } from '@/components/ui/button';
import { ToggleGroup, ToggleGroupItem } from '@/components/ui/toggle-group';
import { CalendarDays, ChevronLeft, ChevronRight, Moon, Phone, Printer, Send, Sun } from 'lucide-react';
import type { Shared } from '../App';
import { api } from '../lib/api';
import { addDays, fmtDate, qtyLabel, slotLabel, weekday } from '../lib/format';
import type { DeliveryDay, DeliveryItem, Slot } from '../lib/types';
import { t } from '../lib/i18n';

// Plain text for whoever does the round: quantities first, names after, changes spelled out.
function shareText(day: DeliveryDay, slot: Slot, rel: string) {
  const list = day[slot];
  const off = day.skipped.filter((s) => s.slot === slot);
  const lines = [
    `*${t('{slot} delivery, {day} {date}', { slot: slotLabel(slot), day: rel, date: fmtDate(day.date) })}*`,
    t('{homes} homes, {litres} litres', { homes: list.length, litres: day.totals[slot] }),
    '',
    ...list.map((i) => `${qtyLabel(i.total)}  ${i.name}${i.tags.length ? `  (${i.tags.join(', ')})` : ''}`),
  ];
  if (off.length) lines.push('', `${t('Milk stopped')}: ${off.map((o) => o.name).join(', ')}`);
  return lines.join('\n');
}

// Morning/evening: two large halves, the chosen one filled with ink.
const SLOT = 'h-auto flex-col items-start gap-0 px-4 py-3 text-left font-normal [&_svg:not([class*=size-])]:size-4';

export default function Delivery({ meta, tick, focusDate, onOpenCustomer }: Shared & { onOpenCustomer: (id: number) => void }) {
  const [date, setDate] = useState(focusDate || meta.today);
  const [slot, setSlot] = useState<Slot>('morning');
  const [day, setDay] = useState<DeliveryDay | null>(null);
  const picker = useRef<HTMLInputElement>(null);

  useEffect(() => { api<DeliveryDay>(`/api/delivery?date=${date}`).then(setDay); }, [date, tick]);

  const rel = date === meta.today ? t('Today') : date === addDays(meta.today, 1) ? t('Tomorrow') : date === addDays(meta.today, -1) ? t('Yesterday') : weekday(date);
  const list = day?.[slot] || [];
  const off = day?.skipped.filter((s) => s.slot === slot) || [];

  return (
    <>
      <div className="page-head day-row">
        <div className="day-picker">
          <Button variant="outline" size="icon" className="text-muted-foreground" onClick={() => setDate(addDays(date, -1))} aria-label={t('Previous day')}><ChevronLeft /></Button>
          <Button
            variant="ghost"
            className="h-auto min-w-[150px] flex-col gap-0 px-3 py-1.5 leading-tight hover:bg-card"
            onClick={() => { try { picker.current?.showPicker(); } catch { picker.current?.focus(); } }}
            aria-label={t('{day}, {date}. Tap to change the date', { day: rel, date: fmtDate(date) })}
          >
            <span className="inline-flex items-center gap-1.5 text-base font-bold"><CalendarDays className="size-4 text-muted-foreground" />{rel}</span>
            <small className="text-[0.85rem] font-medium text-muted-foreground">{fmtDate(date)}</small>
          </Button>
          <input ref={picker} className="sr-only" type="date" tabIndex={-1} aria-hidden="true" value={date} onChange={(e) => e.target.value && setDate(e.target.value)} />
          <Button variant="outline" size="icon" className="text-muted-foreground" onClick={() => setDate(addDays(date, 1))} aria-label={t('Next day')}><ChevronRight /></Button>
        </div>
      </div>

      <ToggleGroup type="single" variant="outline" className="mb-4 grid w-full grid-cols-2" value={slot} onValueChange={(v) => v && setSlot(v as Slot)} aria-label={t('Time')}>
        {(['morning', 'evening'] as const).map((s) => (
          <ToggleGroupItem key={s} value={s} className={SLOT}>
            <strong className="inline-flex items-center gap-1.5 text-[1.05rem]">{s === 'morning' ? <Sun /> : <Moon />}{slotLabel(s)}</strong>
            <span>{day ? t('{homes} homes, {litres} litres', { homes: day[s].length, litres: day.totals[s] }) : ''}</span>
          </ToggleGroupItem>
        ))}
      </ToggleGroup>

      {day && (list.length ? (
        <ul className="route">{list.map((i) => <Row key={i.id} i={i} onOpen={onOpenCustomer} />)}</ul>
      ) : <div className="route empty-state">{t('No deliveries at this time.')}</div>)}

      {day && list.length > 0 && (
        <div className="bill-actions no-print">
          <Button asChild variant="whatsapp"><a href={`https://wa.me/?text=${encodeURIComponent(shareText(day, slot, rel))}`} target="_blank" rel="noopener"><Send />{t('Send the list on WhatsApp')}</a></Button>
          <Button variant="outline" onClick={() => window.print()}><Printer />{t('Print')}</Button>
        </div>
      )}

      {off.length > 0 && (
        <>
          <h2 className="h2 section-gap">{t('No milk goes that day to')}</h2>
          <ul className="route off">{off.map((i) => <Row key={i.id} i={i} off onOpen={onOpenCustomer} />)}</ul>
        </>
      )}
    </>
  );
}

function Row({ i, off = false, onOpen }: { i: DeliveryItem; off?: boolean; onOpen: (id: number) => void }) {
  const changed = !off && (i.qty !== i.regularQty || i.extras.length > 0 || i.slot !== i.regularSlot);
  return (
    <li>
      <span className={`q num${changed ? ' changed' : ''}`}>{off ? '0' : qtyLabel(i.total)}</span>
      <div>
        <button type="button" className="who-name who-link" onClick={() => onOpen(i.id)}>{i.name}</button>
        {off && <div className="faint small">{t('Skip')}{i.skipBy ? `, ${t('recorded by {name}', { name: i.skipBy })}` : ''}</div>}
        {!off && i.tags.map((tag) => <div key={tag} className={`why${/compensation/.test(tag) ? ' comp' : ''}`}>{tag}</div>)}
        {!off && i.notReceived && <div className="why missing">{t('Complaint: milk not delivered')}</div>}
      </div>
      {i.phone ? <Button asChild variant="ghost" size="icon-sm" className="rounded-full text-muted-foreground"><a href={`tel:${i.phone}`} aria-label={t('Call {name}', { name: i.name })}><Phone /></a></Button> : <span />}
    </li>
  );
}
