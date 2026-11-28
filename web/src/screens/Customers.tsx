import { useEffect, useRef, useState } from 'react';
import { Button } from '@/components/ui/button';
import { ToggleGroup, ToggleGroupItem } from '@/components/ui/toggle-group';
import { ArrowLeft, BadgeCheck, CalendarClock, MessageCircle, Phone, Plus, Printer, Search, Truck, Users, X } from 'lucide-react';
import type { Shared } from '../App';
import { api } from '../lib/api';
import { fmtDate, fmtDateSpan, fmtMonth, qtyLabel, rs, slotLabel } from '../lib/format';
import type { Bill, CustomerDetail, CustomerSummary, LedgerEvent } from '../lib/types';
import { MilkCalendar } from '../components/MilkCalendar';
import { Khata } from '../components/Khata';
import { ReceiptButtons } from '../components/Receipts';
import Delivery from './Delivery';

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
    <ToggleGroup type="single" variant="outline" className="mb-4 grid w-full grid-cols-2" value={tab} onValueChange={(v) => v && go(v === 'delivery' ? 'delivery' : 'customers')} aria-label="Grahak ya delivery">
      <ToggleGroupItem value="list" className={PART}><Users />Sab grahak</ToggleGroupItem>
      <ToggleGroupItem value="delivery" className={PART}><Truck />Delivery</ToggleGroupItem>
    </ToggleGroup>
  );
  if (tab === 'delivery') {
    return (
      <>
        <div className="page-head">
          <div>
            <h1 className="page-title">Grahak</h1>
            <p className="page-sub">Kisko kitna doodh dena hai, sab badlaav ke saath. Naam dabakar us grahak ka poora hisaab.</p>
          </div>
        </div>
        {parts}
        <Delivery {...props} embedded onOpenCustomer={(id) => setOpen(id)} />
      </>
    );
  }
  return (
    <>
      <div className="page-head">
        <div>
          <h1 className="page-title">Grahak</h1>
          <p className="page-sub">{list.length} ghar, roz ka doodh aur aaj tak ka hisaab.</p>
        </div>
        <Button onClick={() => setAdding(true)}><Plus />Naya grahak</Button>
      </div>
      {parts}
      <div className="search">
        <Search />
        <input className="field" placeholder="Naam se dhoondhiye" value={q} onChange={(e) => setQ(e.target.value)} aria-label="Grahak dhoondhiye" />
      </div>
      <ul className="people">
        {shown.map((c) => (
          <li key={c.id}>
            <button onClick={() => setOpen(c.id)}>
              <span className="initial">{c.name.charAt(0)}</span>
              <span>
                <strong>{c.name}</strong>
                <div className="meta">{c.stoppedFrom ? `Doodh band, ${fmtDate(c.stoppedFrom)} se` : `${qtyLabel(c.qty)} ${slotLabel(c.slot).toLowerCase()}, ${rs(c.rate)}/L`}</div>
                {c.upcoming.length > 0 && <div className="soon">{fmtDate(c.upcoming[0].date)} se {c.upcoming[0].text}</div>}
              </span>
              <span className={`owed${c.balance > 0 ? ' due' : ''}`}><span className="num">{rs(c.balance)}</span><small>aaj tak baaki</small></span>
            </button>
          </li>
        ))}
        {shown.length === 0 && <li className="empty-state">“{q}” naam ka koi grahak nahi mila.</li>}
      </ul>
      <AddCustomer open={adding} onClose={() => setAdding(false)} {...props} onAdded={() => api<CustomerSummary[]>('/api/customers').then(setList)} />
    </>
  );
}

const EVENT: Record<string, string> = { skip: 'Doodh band', extra: 'Extra doodh', temp_qty: 'Quantity badli', slot_change: 'Samay badla', not_received: 'Doodh nahi mila' };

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
  const bits = [EVENT[e.type] || e.type];
  if (e.qty) bits.push(qtyLabel(e.qty));
  if (e.purpose) bits.push(e.purpose === 'compensation' ? 'compensation' : 'paid');
  if (e.slot) bits.push(slotLabel(e.slot).toLowerCase());
  if (g.dates.length > 1) bits.push(`${g.dates.length} din`);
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
      notify('Cancel ho gaya. Purani entry log mein rahegi.');
      refresh();
    } catch (err) { notify((err as Error).message, 'error'); }
  }

  if (!d) return null;
  const s = d.summary;
  const groups = groupEvents(d.events);
  const tel = s.phone?.replace(/\D/g, '');
  return (
    <>
      <Button variant="ghost" size="sm" className="-ml-3 text-muted-foreground" onClick={onBack}><ArrowLeft />Sab grahak</Button>
      <div className="profile-head">
        <span className="initial">{s.name.charAt(0)}</span>
        <div>
          <h1 className="page-title" style={{ fontSize: 'clamp(1.7rem, 5vw, 2.2rem)' }}>{s.name}</h1>
          <div className="muted">{s.phone || 'Phone number nahi hai'}, {fmtDate(s.start_date)} se grahak</div>
        </div>
      </div>
      <div className="profile-actions">
        {tel && <Button asChild variant="outline"><a href={`tel:${tel}`}><Phone />Call</a></Button>}
        {tel && <Button asChild variant="outline"><a href={`https://wa.me/${tel.length === 10 ? `91${tel}` : tel}`} target="_blank" rel="noopener"><MessageCircle />WhatsApp</a></Button>}
      </div>
      <dl className="stats">
        <div><dt>Roz ka doodh</dt><dd className="num">{s.stoppedFrom ? `Band, ${fmtDate(s.stoppedFrom)} se` : `${qtyLabel(s.qty)} ${slotLabel(s.slot).toLowerCase()}`}</dd></div>
        <div><dt>Rate</dt><dd className="num">{rs(s.rate)} / L</dd></div>
        <div><dt>Pichhle mahine ka baaki</dt><dd className={`num${s.lastMonthDue > 0 ? ' due' : ''}`}>{rs(s.lastMonthDue)}</dd></div>
        <div><dt>Is mahine ab tak</dt><dd className="num">{rs(s.runningThisMonth)}</dd></div>
      </dl>
      {s.upcoming.length > 0 && (
        <div className="upcoming"><CalendarClock />Aage: {s.upcoming.map((u) => `${fmtDate(u.date)} se ${u.text}`).join('; ')}</div>
      )}

      <h2 className="h2 section-gap">Delivery</h2>
      <p className="muted small" style={{ margin: '-6px 0 10px' }}>Har din kitna doodh gaya. Din dabakar poori baat dekhiye.</p>
      <MilkCalendar id={id} today={meta.today} tick={tick} />

      <CustomerBill id={id} start={s.start_date} {...{ meta, tick, notify, refresh }} />

      <h2 className="h2 section-gap">Badlaav</h2>
      <ul className="timeline">
        {groups.length === 0 && <li className="muted">Koi badlaav nahi. Roz regular doodh ja raha hai.</li>}
        {groups.map((g) => {
          const voided = g.e.status === 'voided';
          const key = `e${g.key}`;
          return (
            <li key={g.key} className={voided ? 'void' : ''}>
              <span className="d">{fmtDateSpan(g.dates)}</span>
              <div>
                <div className="what">{describe(g)}</div>
                <div className="src">
                  {g.e.source_text && g.e.source_text !== '(form)' ? `“${g.e.source_text}”, ` : ''}{g.e.recorded_by} ne darj kiya
                  {voided ? `; ${g.e.voided_by} ne cancel kiya` : ''}
                </div>
              </div>
              {!voided ? (
                <Button variant={armed === key ? 'destructive' : 'ghost'} size="xs" className={armed === key ? '' : CANCEL} onClick={() => cancel(key, { events: g.ids })} aria-label={`${describe(g)} cancel kariye`}>
                  {armed === key ? (g.ids.length > 1 ? `Pakka? ${g.ids.length} din` : 'Pakka?') : <><X />Cancel</>}
                </Button>
              ) : <span />}
            </li>
          );
        })}
      </ul>

      <h2 className="h2 section-gap">Payment</h2>
      <ul className="timeline">
        {d.payments.length === 0 && <li className="muted">Abhi tak koi payment nahi aaya.</li>}
        {d.payments.map((p) => {
          const voided = p.status === 'voided';
          const key = `p${p.id}`;
          return (
            <li key={p.id} className={voided ? 'void' : ''}>
              <span className="d">{fmtDate(p.date)}</span>
              <div><div className="what num" style={{ fontSize: '1.15rem' }}>{rs(p.amount)}</div><div className="src">{p.mode === 'upi' ? 'UPI' : 'Cash'}, {p.recorded_by} ne darj kiya{voided ? `; ${p.voided_by} ne cancel kiya` : ''}</div></div>
              {!voided ? (
                <Button variant={armed === key ? 'destructive' : 'ghost'} size="xs" className={armed === key ? '' : CANCEL} onClick={() => cancel(key, { payments: [p.id] })} aria-label={`${rs(p.amount)} payment cancel kariye`}>
                  {armed === key ? 'Pakka?' : <><X />Cancel</>}
                </Button>
              ) : <span />}
            </li>
          );
        })}
      </ul>

      <h2 className="h2 section-gap">Rate ka itihaas</h2>
      <ul className="timeline">
        {d.rates.map((r, i) => <li key={i}><span className="d">{fmtDate(r.effective_from)}</span><div className="num">{rs(r.rate)} / litre</div><span /></li>)}
      </ul>
    </>
  );
}

const prevMonth = (m: string) => {
  const [y, mo] = m.split('-').map(Number);
  return new Date(Date.UTC(y, mo - 2, 1)).toISOString().slice(0, 7);
};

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
  for (let m = meta.today.slice(0, 7); m >= start.slice(0, 7) && months.length < 24; m = prevMonth(m)) months.push(m);

  async function finalize() {
    try {
      const r = await api<{ version: number }>(`/api/bill/${id}/finalize`, { method: 'POST', body: { month } });
      notify(`Bill final ho gaya (version ${r.version})`);
      refresh();
    } catch (e) { notify((e as Error).message, 'error'); }
  }

  return (
    <section aria-labelledby="hisaab-title">
      <div className="section-gap bill-title">
        <h2 className="h2" id="hisaab-title">Hisaab</h2>
        <select className="field" value={month} onChange={(e) => setMonth(e.target.value)} aria-label="Mahina">
          {months.map((m) => <option key={m} value={m}>{fmtMonth(m)}</option>)}
        </select>
      </div>
      {bill && <Khata bill={bill} />}
      {bill && !bill.empty && (
        <div className="bill-actions no-print">
          <ReceiptButtons customerId={id} month={month} name={bill.customer.name} waLink={bill.customer.phone ? bill.waLink : null}
            receiptUrl={bill.receiptUrl} receiptFile={bill.receiptFile} onSent={() => notify('Receipt bhejne ke liye WhatsApp khul raha hai')} />
          <Button variant="outline" onClick={() => window.print()}><Printer />Print</Button>
          <Button variant="outline" onClick={finalize}><BadgeCheck />Final kariye</Button>
        </div>
      )}
      {bill?.sentAt && <p className="muted small no-print">Is mahine ki receipt bheji ja chuki hai.</p>}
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
      if (r.ok) { notify(r.message || 'Grahak jud gaye'); onAdded(); onClose(); } else setError(r.error || 'Save nahi hua');
    } catch (err) { setError((err as Error).message); }
  }

  return (
    <dialog ref={ref} onClose={onClose} aria-labelledby="add-title">
      <form className="dialog-body" onSubmit={submit}>
        <div>
          <h2 id="add-title">Naya grahak</h2>
          <p className="muted small" style={{ margin: '6px 0 0' }}>Bolkar bhi jod sakte hain: “Grahak add karo naam Gopal, 1 litre subah, 58 rupaye litre”.</p>
        </div>
        <label className="stack">Naam<input className="field" name="name" required autoFocus /></label>
        <label className="stack">Phone<input className="field" name="phone" inputMode="numeric" pattern="[0-9]{10}" placeholder="10 ank" /></label>
        <div className="grid-2">
          <label className="stack">Roz kitna (litre)<input className="field" name="qty" type="number" step="0.25" min="0.25" defaultValue="1" required /></label>
          <label className="stack">Rate (₹ / litre)<input className="field" name="rate" type="number" step="0.5" min="1" defaultValue="60" required /></label>
        </div>
        <div className="grid-2">
          <label className="stack">Samay<select className="field" name="slot"><option value="morning">Subah</option><option value="evening">Shaam</option></select></label>
          <label className="stack">Kab se<input className="field" name="start_date" type="date" defaultValue={meta.today} /></label>
        </div>
        {error && <div className="note stop">{error}</div>}
        <div className="dialog-actions">
          <Button type="button" variant="outline" onClick={onClose}>Cancel</Button>
          <Button>Grahak jodiye</Button>
        </div>
      </form>
    </dialog>
  );
}
