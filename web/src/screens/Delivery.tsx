import { useEffect, useState } from 'react';
import { ChevronLeft, ChevronRight, Moon, Phone, Sun } from 'lucide-react';
import type { Shared } from '../App';
import { api } from '../lib/api';
import { fmtDate, qtyLabel, weekday } from '../lib/format';
import type { DeliveryDay, DeliveryItem, Slot } from '../lib/types';

const shift = (d: string, n: number) => {
  const t = new Date(`${d}T00:00:00Z`);
  t.setUTCDate(t.getUTCDate() + n);
  return t.toISOString().slice(0, 10);
};

export default function Delivery({ meta, tick }: Shared) {
  const [date, setDate] = useState(meta.today);
  const [slot, setSlot] = useState<Slot>('morning');
  const [day, setDay] = useState<DeliveryDay | null>(null);

  useEffect(() => { api<DeliveryDay>(`/api/delivery?date=${date}`).then(setDay); }, [date, tick]);

  const rel = date === meta.today ? 'Aaj' : date === shift(meta.today, 1) ? 'Kal' : date === shift(meta.today, -1) ? 'Kal (beeta)' : weekday(date);
  const list = day?.[slot] || [];
  const off = day?.skipped.filter((s) => s.slot === slot) || [];

  return (
    <>
      <div className="page-head">
        <div>
          <h1 className="page-title">Delivery list</h1>
          <p className="page-sub">Kisko kitna doodh dena hai, sab badlaav ke saath.</p>
        </div>
        <div className="day-picker">
          <button className="icon-btn" onClick={() => setDate(shift(date, -1))} aria-label="Pichhla din"><ChevronLeft /></button>
          <label className="day">
            {rel}<small>{fmtDate(date)}</small>
            <input type="date" value={date} onChange={(e) => e.target.value && setDate(e.target.value)} style={{ position: 'absolute', opacity: 0, width: 1, height: 1 }} />
          </label>
          <button className="icon-btn" onClick={() => setDate(shift(date, 1))} aria-label="Agla din"><ChevronRight /></button>
        </div>
      </div>

      <div className="slot-switch" role="group" aria-label="Samay">
        <button aria-pressed={slot === 'morning'} onClick={() => setSlot('morning')}>
          <strong><Sun />Subah</strong>{day ? `${day.morning.length} ghar, ${day.totals.morning} litre` : ''}
        </button>
        <button aria-pressed={slot === 'evening'} onClick={() => setSlot('evening')}>
          <strong><Moon />Shaam</strong>{day ? `${day.evening.length} ghar, ${day.totals.evening} litre` : ''}
        </button>
      </div>

      {day && (list.length ? (
        <ul className="route">{list.map((i) => <Row key={i.id} i={i} />)}</ul>
      ) : <div className="route empty-state">Is samay koi delivery nahi hai.</div>)}

      {off.length > 0 && (
        <>
          <h2 className="h2 section-gap">Is din doodh nahi jayega</h2>
          <ul className="route off">{off.map((i) => <Row key={i.id} i={i} off />)}</ul>
        </>
      )}
    </>
  );
}

function Row({ i, off = false }: { i: DeliveryItem; off?: boolean }) {
  const changed = !off && (i.qty !== i.regularQty || i.extras.length > 0 || i.slot !== i.regularSlot);
  return (
    <li>
      <span className={`q num${changed ? ' changed' : ''}`}>{off ? '0' : qtyLabel(i.total)}</span>
      <div>
        <div className="who-name">{i.name}</div>
        {off && <div className="faint small">Skip{i.skipBy ? `, ${i.skipBy} ne darj kiya` : ''}</div>}
        {!off && i.tags.map((t) => <div key={t} className={`why${/compensation/.test(t) ? ' comp' : ''}`}>{t}</div>)}
      </div>
      {i.phone ? <a className="call" href={`tel:${i.phone}`} aria-label={`${i.name} ko call kariye`}><Phone /></a> : <span />}
    </li>
  );
}
