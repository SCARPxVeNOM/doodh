import { useEffect, useState } from 'react';
import { ArrowDown, ArrowUp, ChartLine, IndianRupee, Milk, ReceiptText, Users } from 'lucide-react';
import { ToggleGroup, ToggleGroupItem } from '@/components/ui/toggle-group';
import { api } from '../lib/api';
import { fmtSpan, rs } from '../lib/format';
import type { Summary } from '../lib/types';
import { DailyChart } from './DailyChart';
import { t } from '../lib/i18n';

const litres = (n: number) => `${Number.isInteger(n) ? n : Number(n.toFixed(2))} L`;

// Today against yesterday, in words. An arrow only when the two actually differ.
function Versus({ today, yesterday, unit }: { today: number; yesterday: number; unit: (n: number) => string }) {
  const diff = Math.round((today - yesterday) * 100) / 100;
  return (
    <p className="tile-sub">
      {t('Yesterday')}: {unit(yesterday)}
      {diff !== 0 && (
        <span className="delta">
          {diff > 0 ? <ArrowUp aria-hidden="true" /> : <ArrowDown aria-hidden="true" />}
          {unit(Math.abs(diff))} {diff > 0 ? t('more') : t('less')}
        </span>
      )}
    </p>
  );
}

/* Numbers, the 7/30-day chart and this month's totals, all from /api/summary. */
export function Overview({ tick }: { tick: number }) {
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
      <ul className="tiles" aria-label={t('Today\'s figures')}>
        <li className="tile">
          <span className="tile-icon t-milk"><Milk /></span>
          <div>
            <h3>{t('Milk today')}</h3>
            <p className="tile-value">{litres(s.milk.today)}</p>
            <Versus today={s.milk.today} yesterday={s.milk.yesterday} unit={litres} />
          </div>
        </li>
        <li className="tile">
          <span className="tile-icon t-money"><IndianRupee /></span>
          <div>
            <h3>{t('Earned today')}</h3>
            <p className="tile-value">{rs(s.money.today)}</p>
            <Versus today={s.money.today} yesterday={s.money.yesterday} unit={rs} />
          </div>
        </li>
        <li className="tile">
          <span className="tile-icon t-people"><Users /></span>
          <div>
            <h3>{t('Customers')}</h3>
            <p className="tile-value">{s.customers.active}</p>
            <p className="tile-sub">{off ? t('{off} stopped, {total} in all', { off, total: s.customers.total }) : t('Milk on for everyone')}</p>
          </div>
        </li>
        <li className="tile">
          <span className="tile-icon t-dues"><ReceiptText /></span>
          <div>
            <h3>{t('Money due')}</h3>
            <p className="tile-value">{rs(s.pending.total)}</p>
            <p className="tile-sub">
              {s.pending.customers ? t('To collect from {n} customers', { n: s.pending.customers }) : t('Nobody owes anything')}
            </p>
          </div>
        </li>
      </ul>

      <section className="panel chart-panel" aria-labelledby="chart-title">
        <div className="panel-head">
          <h2 className="h2" id="chart-title"><ChartLine aria-hidden="true" />{t('Daily milk')}</h2>
          <ToggleGroup type="single" variant="outline" size="sm" value={range} onValueChange={(v) => v && setRange(v as '7' | '30')} aria-label={t('How many days')}>
            <ToggleGroupItem value="7" className="px-3">{t('{n} days', { n: 7 })}</ToggleGroupItem>
            <ToggleGroupItem value="30" className="px-3">{t('{n} days', { n: 30 })}</ToggleGroupItem>
          </ToggleGroup>
        </div>
        <p className="panel-sub">{t('Litres each day, from the delivery list.')}</p>
        <DailyChart days={s.days} today={s.today} loading={loading} />
      </section>

      <section className="panel month-panel" aria-labelledby="month-title">
        <div className="panel-head">
          <h2 className="h2" id="month-title"><IndianRupee aria-hidden="true" />{t('This month')}</h2>
          <span className="faint small">{fmtSpan(s.month.from, s.month.to)}</span>
        </div>
        <dl className="month-figs">
          <div><dt>{t('Milk delivered')}</dt><dd className="num">{litres(s.month.litres)}</dd></div>
          <div><dt>{t('Value of milk')}</dt><dd className="num">{rs(s.month.amount)}</dd></div>
          <div><dt>{t('Money received')}</dt><dd className="num">{rs(s.month.received)}</dd></div>
        </dl>
        <p className="faint small month-note">{t('Money received includes payments for last month\'s bill.')}</p>
      </section>
    </>
  );
}
