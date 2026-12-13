import { useEffect, useRef, useState } from 'react';
import { Button } from '@/components/ui/button';
import { ToggleGroup, ToggleGroupItem } from '@/components/ui/toggle-group';
import { ArrowLeft, BadgeCheck, CalendarClock, MessageCircle, Mic, Phone, Printer, Search, Truck, Users, X } from 'lucide-react';
import type { Shared } from '../App';
import { api } from '../lib/api';
import { fmtDate, fmtDateSpan, fmtMonth, qtyLabel, rs, slotLabel, shiftMonth } from '../lib/format';
import type { Bill, CustomerDetail, CustomerSummary, LedgerEvent } from '../lib/types';
import { MilkCalendar } from '../components/MilkCalendar';
import { Khata } from '../components/Khata';
import { ReceiptButtons } from '../components/Receipts';
import Delivery from './Delivery';
import { t } from '../lib/i18n';

// A record's cancel stays quiet until hovered; the first tap arms it, the second cancels.
const CANCEL = 'text-muted-foreground hover:bg-[var(--khata-wash)] hover:text-destructive';

// Grahak has two parts: the customers, and today's delivery round for those same customers.
const PART = 'h-11 gap-2 text-[0.98rem] font-semibold [&_svg:not([class*=size-])]:size-[18px]';

export default function Customers(props: Shared & { tab: 'list' | 'delivery' }) {
  const { tick, focusCustomer, tab, go } = props;
  const [list, setList] = useState<CustomerSummary[]>([]);
  const [q, setQ] = useState('');
  const [open, setOpen] = useState<number | null>(focusCustomer);
  const [adding, setAdding] = useState(false);

  useEffect(() => { api<CustomerSummary[]>('/api/customers').then(setList); }, [tick]);

  if (open) return <Profile id={open} onBack={() => setOpen(null)} {...props} />;

  const shown = list.filter((c) => c.name.toLowerCase().includes(q.trim().toLowerCase()));
  const parts = (
    <ToggleGroup type="single" variant="outline" className="mb-4 grid w-full grid-cols-2" value={tab} onValueChange={(v) => v && go(v === 'delivery' ? 'delivery' : 'customers')} aria-label={t('Customers or delivery')}>
      <ToggleGroupItem value="list" className={PART}><Users />{t('All customers')}</ToggleGroupItem>
      <ToggleGroupItem value="delivery" className={PART}><Truck />{t('Delivery')}</ToggleGroupItem>
    </ToggleGroup>
  );
  if (tab === 'delivery') {
    return (
      <>
        <div className="page-head">
          <div>
            <h1 className="page-title">{t('Customers')}</h1>
            <p className="page-sub">{t('How much milk goes to whom, with every change. Tap a name for that customer\'s full account.')}</p>
          </div>
        </div>
        {parts}
        <Delivery {...props} onOpenCustomer={(id) => setOpen(id)} />
      </>
    );
  }
  return (
    <>
      <div className="page-head">
        <div>
          <h1 className="page-title">{t('Customers')}</h1>
          <p className="page-sub">{t('{n} homes, daily milk and the account to date.', { n: list.length })}</p>
        </div>
        {/* Voice first: the button asks for the new grahak aloud; the form is there for those who would rather type. */}
        <div className="head-actions">
          <Button onClick={() => window.dispatchEvent(new CustomEvent('voice-ask', { detail: { prompt: t('Say the new customer\'s name, how much milk a day, morning or evening, and the rate. For example: Ramu, one litre morning, sixty rupees.'), prefix: 'Naya grahak' } }))}><Mic />{t('New customer')}</Button>
          <Button variant="ghost" size="sm" onClick={() => setAdding(true)}>{t('By typing')}</Button>
        </div>
      </div>
      {parts}
      <div className="search">
        <Search />
        <input className="field" placeholder={t('Search by name')} value={q} onChange={(e) => setQ(e.target.value)} aria-label={t('Find a customer')} />
        <button type="button" className="mic-fill" aria-label={t('Say the name')} onClick={() => window.dispatchEvent(new CustomEvent('voice-ask', { detail: { prompt: t('Whose page should I open? Say the name.'), suffix: 'ka page kholo' } }))}><Mic /></button>
      </div>
      <ul className="people">
        {shown.map((c) => (
          <li key={c.id}>
            <button onClick={() => setOpen(c.id)}>
              <span className="initial">{c.name.charAt(0)}</span>
              <span>
                <strong>{c.name}</strong>
                <div className="meta">{c.stoppedFrom ? t('Milk stopped since {date}', { date: fmtDate(c.stoppedFrom) }) : `${qtyLabel(c.qty)} ${slotLabel(c.slot).toLowerCase()}, ${rs(c.rate)}/L`}</div>
                {c.upcoming.length > 0 && <div className="soon">{t('From {date}: {what}', { date: fmtDate(c.upcoming[0].date), what: c.upcoming[0].text })}</div>}
              </span>
              <span className={`owed${c.balance > 0 ? ' due' : ''}`}><span className="num">{rs(c.balance)}</span><small>{t('due to date')}</small></span>
            </button>
          </li>
        ))}
        {shown.length === 0 && <li className="empty-state">{t('No customer called “{name}”.', { name: q })}</li>}
      </ul>
      <AddCustomer open={adding} onClose={() => setAdding(false)} {...props} onAdded={() => api<CustomerSummary[]>('/api/customers').then(setList)} />
    </>
  );
}

const EVENT: Record<string, string> = { skip: 'Milk stopped', extra: 'Extra milk', temp_qty: 'Amount changed', slot_change: 'Time changed', not_received: 'Milk not delivered' };

interface EventGroup { key: string; e: LedgerEvent; dates: string[]; ids: number[] }

// One spoken instruction ("13 se 15 tak band") is stored as one record per day.
// Show it as one line again, with one cancel for all of its days.
function groupEvents(events: LedgerEvent[]): EventGroup[] {
  const groups = new Map<string, EventGroup>();
  for (const e of events) {
    const key = [e.type, e.created_at, e.recorded_by, e.source_text, e.qty, e.purpose, e.slot, e.status].join('|');
    const g = groups.get(key) || { key, e, dates: [], ids: [] };
    g.dates.push(e.date);
    g.ids.push(e.id);
    groups.set(key, g);
  }
  return [...groups.values()];
}

const describe = (g: EventGroup) => {
  const e = g.e;
  const bits = [EVENT[e.type] ? t(EVENT[e.type]) : e.type];
  if (e.qty) bits.push(qtyLabel(e.qty));
  if (e.purpose) bits.push(e.purpose === 'compensation' ? t('compensation') : t('paid'));
  if (e.slot) bits.push(slotLabel(e.slot).toLowerCase());
  if (g.dates.length > 1) bits.push(t('{n} days', { n: g.dates.length }));
  return bits.join(', ');
};

function Profile({ id, onBack, tick, notify, meta, refresh }: Shared & { id: number; onBack: () => void }) {
  const [d, setD] = useState<CustomerDetail | null>(null);
  const [armed, setArmed] = useState<string | null>(null);

  useEffect(() => {
    let live = true;
    api<CustomerDetail>(`/api/customers/${id}`).then((x) => { if (live) setD(x); });
    return () => { live = false; };
  }, [id, tick]);

  // Two taps to cancel. Records are marked void, never deleted, and the log keeps both.
  async function cancel(key: string, body: { events?: number[]; payments?: number[] }) {
    if (armed !== key) {
      setArmed(key);
      setTimeout(() => setArmed((a) => (a === key ? null : a)), 3500);
      return;
    }
    setArmed(null);
    try {
      await api('/api/void', { method: 'POST', body });
      notify(t('Cancelled. The old entry stays in the log.'));
      refresh();
    } catch (err) { notify((err as Error).message, 'error'); }
  }

  if (!d) return null;
  const s = d.summary;
  const groups = groupEvents(d.events);
  const tel = s.phone?.replace(/\D/g, '');
  return (
    <>
      <Button variant="ghost" size="sm" className="-ml-3 text-muted-foreground" onClick={onBack}><ArrowLeft />{t('All customers')}</Button>
      <div className="profile-head">
        <span className="initial">{s.name.charAt(0)}</span>
        <div>
          <h1 className="page-title" style={{ fontSize: 'clamp(1.7rem, 5vw, 2.2rem)' }}>{s.name}</h1>
          <div className="muted">{s.phone || t('No phone number')}, {t('Customer since {date}', { date: fmtDate(s.start_date) })}</div>
        </div>
      </div>
      <div className="profile-actions">
        {tel && <Button asChild variant="outline"><a href={`tel:${tel}`}><Phone />{t('Call')}</a></Button>}
        {tel && <Button asChild variant="outline"><a href={`https://wa.me/${tel.length === 10 ? `91${tel}` : tel}`} target="_blank" rel="noopener"><MessageCircle />WhatsApp</a></Button>}
      </div>
      <dl className="stats">
        <div><dt>{t('Daily milk')}</dt><dd className="num">{s.stoppedFrom ? t('Stopped since {date}', { date: fmtDate(s.stoppedFrom) }) : `${qtyLabel(s.qty)} ${slotLabel(s.slot).toLowerCase()}`}</dd></div>
        <div><dt>{t('Rate')}</dt><dd className="num">{rs(s.rate)} / L</dd></div>
        <div><dt>{t('Due from last month')}</dt><dd className={`num${s.lastMonthDue > 0 ? ' due' : ''}`}>{rs(s.lastMonthDue)}</dd></div>
        <div><dt>{t('This month so far')}</dt><dd className="num">{rs(s.runningThisMonth)}</dd></div>
      </dl>
      {s.upcoming.length > 0 && (
        <div className="upcoming"><CalendarClock />{t('Coming up:')} {s.upcoming.map((u) => t('From {date}: {what}', { date: fmtDate(u.date), what: u.text })).join('; ')}</div>
      )}

      <h2 className="h2 section-gap">{t('Delivery')}</h2>
      <p className="muted small" style={{ margin: '-6px 0 10px' }}>{t('How much milk went each day. Tap a day for the details.')}</p>
      <MilkCalendar id={id} today={meta.today} tick={tick} />

      <CustomerBill id={id} start={s.start_date} {...{ meta, tick, notify, refresh }} />

      <h2 className="h2 section-gap">{t('Changes')}</h2>
      <ul className="timeline">
        {groups.length === 0 && <li className="muted">{t('No changes. The regular milk goes every day.')}</li>}
        {groups.map((g) => {
          const voided = g.e.status === 'voided';
          const key = `e${g.key}`;
          return (
            <li key={g.key} className={voided ? 'void' : ''}>
              <span className="d">{fmtDateSpan(g.dates)}</span>
              <div>
                <div className="what">{describe(g)}</div>
                <div className="src">
                  {g.e.source_text && g.e.source_text !== '(form)' ? `“${g.e.source_text}”, ` : ''}{t('recorded by {name}', { name: g.e.recorded_by })}
                  {voided ? `; ${t('cancelled by {name}', { name: g.e.voided_by || '' })}` : ''}
                </div>
              </div>
              {!voided ? (
                <Button variant={armed === key ? 'destructive' : 'ghost'} size="xs" className={armed === key ? '' : CANCEL} onClick={() => cancel(key, { events: g.ids })} aria-label={t('Cancel {what}', { what: describe(g) })}>
                  {armed === key ? (g.ids.length > 1 ? t('Sure? {n} days', { n: g.ids.length }) : t('Sure?')) : <><X />{t('Cancel')}</>}
                </Button>
              ) : <span />}
            </li>
          );
        })}
      </ul>

      <h2 className="h2 section-gap">{t('Payments')}</h2>
      <ul className="timeline">
        {d.payments.length === 0 && <li className="muted">{t('No payments yet.')}</li>}
        {d.payments.map((p) => {
          const voided = p.status === 'voided';
          const key = `p${p.id}`;
          return (
            <li key={p.id} className={voided ? 'void' : ''}>
              <span className="d">{fmtDate(p.date)}</span>
              <div><div className="what num" style={{ fontSize: '1.15rem' }}>{rs(p.amount)}</div><div className="src">{p.mode === 'upi' ? 'UPI' : t('Cash')}, {t('recorded by {name}', { name: p.recorded_by })}{voided ? `; ${t('cancelled by {name}', { name: p.voided_by || '' })}` : ''}</div></div>
              {!voided ? (
                <Button variant={armed === key ? 'destructive' : 'ghost'} size="xs" className={armed === key ? '' : CANCEL} onClick={() => cancel(key, { payments: [p.id] })} aria-label={t('Cancel the {amount} payment', { amount: rs(p.amount) })}>
                  {armed === key ? t('Sure?') : <><X />{t('Cancel')}</>}
                </Button>
              ) : <span />}
            </li>
          );
        })}
      </ul>

      <h2 className="h2 section-gap">{t('Rate history')}</h2>
      <ul className="timeline">
        {d.rates.map((r, i) => <li key={i}><span className="d">{fmtDate(r.effective_from)}</span><div className="num">{rs(r.rate)} / {t('litre')}</div><span /></li>)}
      </ul>
    </>
  );
}

/* This customer's hisaab: the month's bill on a khata page, and the receipt to send. */
function CustomerBill({ id, start, meta, tick, notify, refresh }: Pick<Shared, 'meta' | 'tick' | 'notify' | 'refresh'> & { id: number; start: string }) {
  const [month, setMonth] = useState(meta.today.slice(0, 7));
  const [bill, setBill] = useState<Bill | null>(null);
  useEffect(() => {
    let live = true;
    api<Bill>(`/api/bill/${id}?month=${month}`).then((b) => { if (live) setBill(b); });
    return () => { live = false; };
  }, [id, month, tick]);

  const months: string[] = [];
  for (let m = meta.today.slice(0, 7); m >= start.slice(0, 7) && months.length < 24; m = shiftMonth(m, -1)) months.push(m);

  async function finalize() {
    try {
      const r = await api<{ version: number }>(`/api/bill/${id}/finalize`, { method: 'POST', body: { month } });
      notify(t('Bill finalised (version {n})', { n: r.version }));
      refresh();
    } catch (e) { notify((e as Error).message, 'error'); }
  }

  return (
    <section aria-labelledby="hisaab-title">
      <div className="section-gap bill-title">
        <h2 className="h2" id="hisaab-title">{t('Account')}</h2>
        <select className="field" value={month} onChange={(e) => setMonth(e.target.value)} aria-label={t('Month')}>
          {months.map((m) => <option key={m} value={m}>{fmtMonth(m)}</option>)}
        </select>
      </div>
      {bill && <Khata bill={bill} />}
      {bill && !bill.empty && (
        <div className="bill-actions no-print">
          <ReceiptButtons versions={bill.versions} customerId={id} month={month} name={bill.customer.name} waLink={bill.customer.phone ? bill.waLink : null}
            receiptUrl={bill.receiptUrl} receiptFile={bill.receiptFile} onSent={() => notify(t('Opening WhatsApp to send the receipt'))} />
          <Button variant="outline" onClick={() => window.print()}><Printer />{t('Print')}</Button>
          {month < meta.today.slice(0, 7) && <Button variant="outline" onClick={finalize}><BadgeCheck />{t('Finalise')}</Button>}
        </div>
      )}
      {bill?.sentAt && <p className="muted small no-print">{t('This month\'s receipt has been sent.')}</p>}
    </section>
  );
}

function AddCustomer({ open, onClose, onAdded, notify, meta }: Shared & { open: boolean; onClose: () => void; onAdded: () => void }) {
  const ref = useRef<HTMLDialogElement>(null);
  const [error, setError] = useState('');
  useEffect(() => {
    const d = ref.current;
    if (!d) return;
    if (open && !d.open) { setError(''); d.showModal(); }
    if (!open && d.open) d.close();
  }, [open]);

  async function submit(e: React.FormEvent<HTMLFormElement>) {
    e.preventDefault();
    const f = Object.fromEntries(new FormData(e.currentTarget)) as Record<string, string>;
    try {
      const r = await api<{ ok: boolean; message?: string; error?: string }>('/api/customers', { method: 'POST', body: { ...f, qty: Number(f.qty), rate: Number(f.rate) } });
      if (r.ok) { notify(r.message || t('Customer added')); onAdded(); onClose(); } else setError(r.error || t('Not saved.'));
    } catch (err) { setError((err as Error).message); }
  }

  return (
    <dialog ref={ref} onClose={onClose} aria-labelledby="add-title">
      <form className="dialog-body" onSubmit={submit}>
        <div>
          <h2 id="add-title">{t('New customer')}</h2>
          <p className="muted small" style={{ margin: '6px 0 0' }}>{t('You can also add by voice: “Grahak add karo naam Gopal, 1 litre subah, 58 rupaye litre”.')}</p>
        </div>
        <label className="stack">{t('Name')}<input className="field" name="name" required autoFocus /></label>
        <label className="stack">{t('Phone')}<input className="field" name="phone" inputMode="numeric" pattern="[0-9]{10}" placeholder={t('10 digits')} /></label>
        <div className="grid-2">
          <label className="stack">{t('Per day (litres)')}<input className="field" name="qty" type="number" step="0.25" min="0.25" defaultValue="1" required /></label>
          <label className="stack">{t('Rate (₹ / litre)')}<input className="field" name="rate" type="number" step="0.5" min="1" defaultValue="60" required /></label>
        </div>
        <div className="grid-2">
          <label className="stack">{t('Time')}<select className="field" name="slot"><option value="morning">{t('Morning')}</option><option value="evening">{t('Evening')}</option></select></label>
          <label className="stack">{t('From')}<input className="field" name="start_date" type="date" defaultValue={meta.today} /></label>
        </div>
        {error && <div className="note stop">{error}</div>}
        <div className="dialog-actions">
          <Button type="button" variant="outline" onClick={onClose}>{t('Cancel')}</Button>
          <Button>{t('Add customer')}</Button>
        </div>
      </form>
    </dialog>
  );
}
