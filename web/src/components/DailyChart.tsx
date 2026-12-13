import { useEffect, useRef, useState } from 'react';
import type { SummaryDay } from '../lib/types';
import { fmtDate, rs, weekday } from '../lib/format';
import { t } from '../lib/i18n';

// Litres per day, one series: a 2px line over a light wash, y from zero, a crosshair that
// snaps to the nearest day, the same readout on arrow keys, and a table for everything.
const PAD = { top: 16, right: 58, bottom: 28, left: 34 };

const litres = (n: number) => `${Number.isInteger(n) ? n : n.toFixed(2).replace(/0$/, '')} L`;

function ticksFor(max: number) {
  const raw = Math.max(max, 1) / 4;
  const p = 10 ** Math.floor(Math.log10(raw));
  const step = [1, 2, 2.5, 5, 10].map((m) => m * p).find((s) => s >= raw) ?? 10 * p;
  const top = Math.ceil(Math.max(max, 1) / step) * step;
  const out: number[] = [];
  for (let v = 0; v <= top + step / 2; v += step) out.push(Math.round(v * 100) / 100);
  return out;
}

export function DailyChart({ days, today, loading }: { days: SummaryDay[]; today: string; loading?: boolean }) {
  const wrap = useRef<HTMLDivElement>(null);
  const [width, setWidth] = useState(600);
  const [active, setActive] = useState<number | null>(null);

  useEffect(() => {
    const el = wrap.current;
    if (!el) return;
    const ro = new ResizeObserver(([e]) => setWidth(Math.max(260, Math.round(e.contentRect.width))));
    ro.observe(el);
    return () => ro.disconnect();
  }, []);
  useEffect(() => { setActive(null); }, [days.length]);

  const height = width < 480 ? 190 : 230;
  const plotW = width - PAD.left - PAD.right;
  const plotH = height - PAD.top - PAD.bottom;
  const ticks = ticksFor(Math.max(0, ...days.map((d) => d.litres)));
  const top = ticks.at(-1)!;
  const n = days.length;
  const x = (i: number) => PAD.left + (n <= 1 ? plotW / 2 : (i * plotW) / (n - 1));
  const y = (v: number) => PAD.top + plotH - (v / top) * plotH;

  const line = days.map((d, i) => `${i ? 'L' : 'M'}${x(i).toFixed(1)},${y(d.litres).toFixed(1)}`).join('');
  const area = n ? `${line}L${x(n - 1).toFixed(1)},${y(0)}L${x(0).toFixed(1)},${y(0)}Z` : '';
  // Date labels at least ~58px apart; the last one (today) always shows.
  const every = Math.max(1, Math.ceil((58 * (n - 1)) / Math.max(plotW, 1)));
  const label = (d: string) => (d === today ? t('Today') : fmtDate(d));

  function pick(clientX: number) {
    const r = wrap.current?.getBoundingClientRect();
    if (!r || !n) return;
    const i = Math.round(((clientX - r.left - PAD.left) / plotW) * (n - 1));
    setActive(Math.min(n - 1, Math.max(0, i)));
  }
  function onKey(e: React.KeyboardEvent) {
    if (!n) return;
    const cur = active ?? n - 1;
    const next = { ArrowLeft: cur - 1, ArrowRight: cur + 1, Home: 0, End: n - 1 }[e.key];
    if (e.key === 'Escape') { setActive(null); return; }
    if (next === undefined) return;
    e.preventDefault();
    setActive(Math.min(n - 1, Math.max(0, next)));
  }

  const a = active !== null ? days[active] : null;
  const say = (d: SummaryDay) => `${weekday(d.date)}, ${fmtDate(d.date)}: ${litres(d.litres)} doodh, ${rs(d.amount)} ka${d.received ? `, ${rs(d.received)} aaye` : ''}`;
  const last = days.at(-1);
  const tipLeft = a ? Math.min(width - 84, Math.max(84, x(active!))) : 0;

  return (
    <figure className="chart">
      <div
        ref={wrap}
        className={`chart-plot${loading ? ' loading' : ''}`}
        tabIndex={0}
        role="group"
        aria-label={`Roz ka doodh, pichhle ${n} din. Teer ke button se din badliye.`}
        onPointerMove={(e) => pick(e.clientX)}
        onPointerDown={(e) => pick(e.clientX)}
        onPointerLeave={(e) => { if (e.pointerType === 'mouse') setActive(null); }}
        onFocus={() => setActive((v) => v ?? n - 1)}
        onBlur={() => setActive(null)}
        onKeyDown={onKey}
      >
        <svg width={width} height={height} aria-hidden="true">
          {ticks.map((t) => (
            <g key={t}>
              <line x1={PAD.left} x2={width - PAD.right} y1={y(t)} y2={y(t)} className="grid" />
              <text x={PAD.left - 8} y={y(t)} className="tick" textAnchor="end" dominantBaseline="middle">{t}</text>
            </g>
          ))}
          {days.map((d, i) => (n - 1 - i) % every === 0 && (
            <text key={d.date} x={x(i)} y={height - 8} className="tick" textAnchor={i === n - 1 ? 'end' : 'middle'}>{label(d.date)}</text>
          ))}
          <path d={area} className="area" />
          <path d={line} className="line" />
          {a && <line x1={x(active!)} x2={x(active!)} y1={PAD.top} y2={y(0)} className="cross" />}
          {last && (
            <>
              <circle cx={x(n - 1)} cy={y(last.litres)} r={4.5} className="dot" />
              <text x={x(n - 1) + 10} y={y(last.litres)} className="end-label" dominantBaseline="middle">{litres(last.litres)}</text>
            </>
          )}
          {a && active !== n - 1 && <circle cx={x(active!)} cy={y(a.litres)} r={4.5} className="dot" />}
        </svg>
        {a && (
          <div className="chart-tip" style={{ left: tipLeft }}>
            <strong>{litres(a.litres)}</strong>
            <span>{a.date === today ? t('Today') : weekday(a.date)}, {fmtDate(a.date)}</span>
            <span>{rs(a.amount)} ka doodh{a.received ? `, ${rs(a.received)} aaye` : ''}</span>
          </div>
        )}
      </div>
      <p className="sr-only" aria-live="polite">{a ? say(a) : ''}</p>
      <details className="chart-table">
        <summary>{t('See it as a table')}</summary>
        <table>
          <thead><tr><th scope="col">Din</th><th scope="col" className="r">Doodh</th><th scope="col" className="r">Mol</th><th scope="col" className="r">Aaye</th></tr></thead>
          <tbody>
            {[...days].reverse().map((d) => (
              <tr key={d.date}>
                <td>{d.date === today ? t('Today') : weekday(d.date)}, {fmtDate(d.date)}</td>
                <td className="r">{litres(d.litres)}</td>
                <td className="r">{rs(d.amount)}</td>
                <td className="r">{d.received ? rs(d.received) : '–'}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </details>
    </figure>
  );
}
