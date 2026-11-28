import { useEffect, useState } from 'react';
import { ArrowDown, ArrowUp, ChartLine, Check, History, IndianRupee, Milk, ReceiptText, Users } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { ToggleGroup, ToggleGroupItem } from '@/components/ui/toggle-group';
import type { View } from '../App';
import { api } from '../lib/api';
import { fmtSpan, qtyLabel, rs, slotLabel, timeAgo } from '../lib/format';
import type { Activity, CustomerSummary, Summary } from '../lib/types';
import { DailyChart } from './DailyChart';
import { Avatar } from './Operator';

type Go = (v: View, opts?: { customerId?: number; date?: string }) => void;

const litres = (n: number) => `${Number.isInteger(n) ? n : Number(n.toFixed(2))} L`;

// Today against yesterday, in words. An arrow only when the two actually differ.
function Versus({ today, yesterday, unit }: { today: number; yesterday: number; unit: (n: number) => string }) {
  const diff = Math.round((today - yesterday) * 100) / 100;
  return (
    <p className="tile-sub">
      Kal: {unit(yesterday)}
      {diff !== 0 && (
        <span className="delta">
          {diff > 0 ? <ArrowUp aria-hidden="true" /> : <ArrowDown aria-hidden="true" />}
          {unit(Math.abs(diff))} {diff > 0 ? 'zyada' : 'kam'}
        </span>
      )}
    </p>
  );
}

/* Numbers, the 7/30-day chart and this month's totals, all from /api/summary. */
export function Overview({ tick, go }: { tick: number; go: Go }) {
  const [range, setRange] = useState<'7' | '30'>('7');
  const [s, setS] = useState<Summary | null>(null);
  const [loading, setLoading] = useState(false);

  useEffect(() => {
    let live = true;
    setLoading(true);
    api<Summary>(`/api/summary?days=${range}`)
      .then((r) => { if (live) setS(r); })
      .catch(() => {})
      .finally(() => { if (live) setLoading(false); });
    return () => { live = false; };
  }, [range, tick]);

  if (!s) return null;
  const off = s.customers.total - s.customers.active;

  return (
    <>
      <ul className="tiles" aria-label="Aaj ke aankde">
        <li className="tile">
          <span className="tile-icon t-milk"><Milk /></span>
          <div>
            <h3>Aaj ka doodh</h3>
            <p className="tile-value">{litres(s.milk.today)}</p>
            <Versus today={s.milk.today} yesterday={s.milk.yesterday} unit={litres} />
          </div>
        </li>
        <li className="tile">
          <span className="tile-icon t-money"><IndianRupee /></span>
          <div>
            <h3>Aaj ki kamai</h3>
            <p className="tile-value">{rs(s.money.today)}</p>
            <Versus today={s.money.today} yesterday={s.money.yesterday} unit={rs} />
          </div>
        </li>
        <li className="tile">
          <span className="tile-icon t-people"><Users /></span>
          <div>
            <h3>Grahak</h3>
            <p className="tile-value">{s.customers.active}</p>
            <p className="tile-sub">{off ? `${off} band, kul ${s.customers.total}` : 'Sab ka doodh chalu'}</p>
          </div>
        </li>
        <li className="tile">
          <span className="tile-icon t-dues"><ReceiptText /></span>
          <div>
            <h3>Baaki paise</h3>
            <p className="tile-value">{rs(s.pending.total)}</p>
            <p className="tile-sub">
              {s.pending.customers ? `${s.pending.customers} grahak se lena hai` : 'Kisi ka baaki nahi'}
            </p>
            {s.pending.customers > 0 && (
              <Button variant="outline" size="sm" className="mt-2 rounded-full" onClick={() => go('accounts')}>Kiska baaki, dekhiye</Button>
            )}
          </div>
        </li>
      </ul>

      <section className="panel chart-panel" aria-labelledby="chart-title">
        <div className="panel-head">
          <h2 className="h2" id="chart-title"><ChartLine aria-hidden="true" />Roz ka doodh</h2>
          <ToggleGroup type="single" variant="outline" size="sm" value={range} onValueChange={(v) => v && setRange(v as '7' | '30')} aria-label="Kitne din">
            <ToggleGroupItem value="7" className="px-3">7 din</ToggleGroupItem>
            <ToggleGroupItem value="30" className="px-3">30 din</ToggleGroupItem>
          </ToggleGroup>
        </div>
        <p className="panel-sub">Har din kitne litre gaye, delivery list ke hisaab se.</p>
        <DailyChart days={s.days} today={s.today} loading={loading} />
      </section>

      <section className="panel month-panel" aria-labelledby="month-title">
        <div className="panel-head">
          <h2 className="h2" id="month-title"><IndianRupee aria-hidden="true" />Is mahine</h2>
          <span className="faint small">{fmtSpan(s.month.from, s.month.to)}</span>
        </div>
        <dl className="month-figs">
          <div><dt>Doodh gaya</dt><dd className="num">{litres(s.month.litres)}</dd></div>
          <div><dt>Doodh ka mol</dt><dd className="num">{rs(s.month.amount)}</dd></div>
          <div><dt>Paise aaye</dt><dd className="num">{rs(s.month.received)}</dd></div>
        </dl>
        <p className="faint small month-note">Aaye hue paise mein pichhle mahine ke bill ki payment bhi hai.</p>
        <Button variant="outline" size="sm" className="rounded-full" onClick={() => go('accounts')}>Hisaab kholiye</Button>
      </section>
    </>
  );
}

/* Who owes what, biggest first. */
export function CustomersPanel({ tick, go }: { tick: number; go: Go }) {
  const [list, setList] = useState<CustomerSummary[]>([]);
  useEffect(() => { api<CustomerSummary[]>('/api/customers').then(setList).catch(() => {}); }, [tick]);
  const shown = [...list].sort((a, b) => b.balance - a.balance).slice(0, 5);

  return (
    <section className="panel people-panel" aria-labelledby="people-title">
      <div className="panel-head">
        <h2 className="h2" id="people-title"><Users aria-hidden="true" />Grahak ka hisaab</h2>
        <Button variant="outline" size="sm" className="rounded-full" onClick={() => go('customers')}>Sab grahak</Button>
      </div>
      <ul className="mini-people">
        {shown.map((c) => (
          <li key={c.id}>
            <button onClick={() => go('customers', { customerId: c.id })}>
              <span className="initial" aria-hidden="true">{c.name.charAt(0)}</span>
              <span className="who">
                <strong>{c.name}</strong>
                <small>{qtyLabel(c.qty)} {slotLabel(c.slot).toLowerCase()}, {rs(c.rate)}/L</small>
              </span>
              {c.balance > 0.5
                ? <span className="state due">{rs(c.balance)} baaki</span>
                : <span className="state paid"><Check aria-hidden="true" />Chukta</span>}
            </button>
          </li>
        ))}
        {!shown.length && <li className="empty-state">Abhi koi grahak nahi. Boliye: “Naya grahak Mohit, 1 litre subah, rate 60”.</li>}
      </ul>
    </section>
  );
}

/* The last few things the family changed. */
export function LogPanel({ tick, go }: { tick: number; go: Go }) {
  const [rows, setRows] = useState<Activity[]>([]);
  useEffect(() => { api<Activity[]>('/api/activity?limit=5').then(setRows).catch(() => {}); }, [tick]);

  return (
    <section className="panel log-panel" aria-labelledby="log-title">
      <div className="panel-head">
        <h2 className="h2" id="log-title"><History aria-hidden="true" />Family log</h2>
        <Button variant="outline" size="sm" className="rounded-full" onClick={() => go('log')}>Poora log</Button>
      </div>
      <ul className="mini-log">
        {rows.map((r) => {
          const who = r.actor === 'Seed' ? 'Demo' : r.actor;
          return (
            <li key={r.id}>
              <Avatar name={who} />
              <div>
                <p><strong>{who}</strong> {r.detail?.text || r.action}</p>
                <small>{timeAgo(r.at)}</small>
              </div>
            </li>
          );
        })}
        {!rows.length && <li className="empty-state">Abhi koi entry nahi. Mic dabakar pehli baat boliye.</li>}
      </ul>
    </section>
  );
}
