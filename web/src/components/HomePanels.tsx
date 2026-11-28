import { useEffect, useState } from 'react';
import { ArrowDown, ArrowUp, ChartLine, IndianRupee, Milk, ReceiptText, Users } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { ToggleGroup, ToggleGroupItem } from '@/components/ui/toggle-group';
import type { View } from '../App';
import { api } from '../lib/api';
import { fmtSpan, rs } from '../lib/format';
import type { Summary } from '../lib/types';
import { DailyChart } from './DailyChart';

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
// On the Hisaab page itself, links back to Hisaab would go nowhere: `here` hides them.
export function Overview({ tick, go, here = false }: { tick: number; go: Go; here?: boolean }) {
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
            {s.pending.customers > 0 && !here && (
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
        {!here && <Button variant="outline" size="sm" className="rounded-full" onClick={() => go('accounts')}>Hisaab kholiye</Button>}
      </section>
    </>
  );
}
