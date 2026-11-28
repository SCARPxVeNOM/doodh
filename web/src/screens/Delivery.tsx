import { useEffect, useRef, useState } from 'react';
import { Button } from '@/components/ui/button';
import { ToggleGroup, ToggleGroupItem } from '@/components/ui/toggle-group';
import { CalendarDays, ChevronLeft, ChevronRight, Moon, Phone, Printer, Send, Sun } from 'lucide-react';
import type { Shared } from '../App';
import { api } from '../lib/api';
import { addDays, fmtDate, qtyLabel, slotLabel, weekday } from '../lib/format';
import type { DeliveryDay, DeliveryItem, Slot } from '../lib/types';

const shift = addDays;

// Plain text for whoever does the round: quantities first, names after, changes spelled out.
function shareText(day: DeliveryDay, slot: Slot, rel: string) {
  const list = day[slot];
  const off = day.skipped.filter((s) => s.slot === slot);
  const lines = [
    `*${slotLabel(slot)} ki delivery, ${rel} ${fmtDate(day.date)}*`,
    `${list.length} ghar, ${day.totals[slot]} litre`,
    '',
    ...list.map((i) => `${qtyLabel(i.total)}  ${i.name}${i.tags.length ? `  (${i.tags.join(', ')})` : ''}`),
  ];
  if (off.length) lines.push('', `Doodh band: ${off.map((o) => o.name).join(', ')}`);
  return lines.join('\n');
}

// Morning/evening: two large halves, the chosen one filled with ink.
const SLOT = 'h-auto flex-col items-start gap-0 px-4 py-3 text-left font-normal [&_svg:not([class*=size-])]:size-4';

export default function Delivery({ meta, tick, focusDate, embedded = false, onOpenCustomer }: Shared & { embedded?: boolean; onOpenCustomer?: (id: number) => void }) {
  const [date, setDate] = useState(focusDate || meta.today);
  const [slot, setSlot] = useState<Slot>('morning');
  const [day, setDay] = useState<DeliveryDay | null>(null);
  const picker = useRef<HTMLInputElement>(null);

  useEffect(() => { api<DeliveryDay>(`/api/delivery?date=${date}`).then(setDay); }, [date, tick]);

  const rel = date === meta.today ? 'Aaj' : date === shift(meta.today, 1) ? 'Kal' : date === shift(meta.today, -1) ? 'Kal (beeta)' : weekday(date);
  const list = day?.[slot] || [];
  const off = day?.skipped.filter((s) => s.slot === slot) || [];

  return (
    <>
      <div className={embedded ? 'page-head day-row' : 'page-head'}>
        {!embedded && (
          <div>
            <h1 className="page-title">Delivery list</h1>
            <p className="page-sub">Kisko kitna doodh dena hai, sab badlaav ke saath.</p>
          </div>
        )}
        <div className="day-picker">
          <Button variant="outline" size="icon" className="text-muted-foreground" onClick={() => setDate(shift(date, -1))} aria-label="Pichhla din"><ChevronLeft /></Button>
          <Button
            variant="ghost"
            className="h-auto min-w-[150px] flex-col gap-0 px-3 py-1.5 leading-tight hover:bg-card"
            onClick={() => { try { picker.current?.showPicker(); } catch { picker.current?.focus(); } }}
            aria-label={`${rel}, ${fmtDate(date)}. Tareekh badalne ke liye dabaiye`}
          >
            <span className="inline-flex items-center gap-1.5 text-base font-bold"><CalendarDays className="size-4 text-muted-foreground" />{rel}</span>
            <small className="text-[0.85rem] font-medium text-muted-foreground">{fmtDate(date)}</small>
          </Button>
          <input ref={picker} className="sr-only" type="date" tabIndex={-1} aria-hidden="true" value={date} onChange={(e) => e.target.value && setDate(e.target.value)} />
          <Button variant="outline" size="icon" className="text-muted-foreground" onClick={() => setDate(shift(date, 1))} aria-label="Agla din"><ChevronRight /></Button>
        </div>
      </div>

      <ToggleGroup type="single" variant="outline" className="mb-4 grid w-full grid-cols-2" value={slot} onValueChange={(v) => v && setSlot(v as Slot)} aria-label="Samay">
        {(['morning', 'evening'] as const).map((s) => (
          <ToggleGroupItem key={s} value={s} className={SLOT}>
            <strong className="inline-flex items-center gap-1.5 text-[1.05rem]">{s === 'morning' ? <Sun /> : <Moon />}{s === 'morning' ? 'Subah' : 'Shaam'}</strong>
            <span className="opacity-80">{day ? `${day[s].length} ghar, ${day.totals[s]} litre` : ''}</span>
          </ToggleGroupItem>
        ))}
      </ToggleGroup>

      {day && (list.length ? (
        <ul className="route">{list.map((i) => <Row key={i.id} i={i} onOpen={onOpenCustomer} />)}</ul>
      ) : <div className="route empty-state">Is samay koi delivery nahi hai.</div>)}

      {day && list.length > 0 && (
        <div className="bill-actions no-print">
          <Button asChild variant="whatsapp"><a href={`https://wa.me/?text=${encodeURIComponent(shareText(day, slot, rel))}`} target="_blank" rel="noopener"><Send />List WhatsApp par bhejiye</a></Button>
          <Button variant="outline" onClick={() => window.print()}><Printer />Print</Button>
        </div>
      )}

      {off.length > 0 && (
        <>
          <h2 className="h2 section-gap">Is din doodh nahi jayega</h2>
          <ul className="route off">{off.map((i) => <Row key={i.id} i={i} off onOpen={onOpenCustomer} />)}</ul>
        </>
      )}
    </>
  );
}

function Row({ i, off = false, onOpen }: { i: DeliveryItem; off?: boolean; onOpen?: (id: number) => void }) {
  const changed = !off && (i.qty !== i.regularQty || i.extras.length > 0 || i.slot !== i.regularSlot);
  return (
    <li>
      <span className={`q num${changed ? ' changed' : ''}`}>{off ? '0' : qtyLabel(i.total)}</span>
      <div>
        {onOpen
          ? <button type="button" className="who-name who-link" onClick={() => onOpen(i.id)}>{i.name}</button>
          : <div className="who-name">{i.name}</div>}
        {off && <div className="faint small">Skip{i.skipBy ? `, ${i.skipBy} ne darj kiya` : ''}</div>}
        {!off && i.tags.map((t) => <div key={t} className={`why${/compensation/.test(t) ? ' comp' : ''}`}>{t}</div>)}
        {!off && i.notReceived && <div className="why missing">Shikayat: doodh nahi mila</div>}
      </div>
      {i.phone ? <Button asChild variant="ghost" size="icon-sm" className="rounded-full text-muted-foreground"><a href={`tel:${i.phone}`} aria-label={`${i.name} ko call kariye`}><Phone /></a></Button> : <span />}
    </li>
  );
}
