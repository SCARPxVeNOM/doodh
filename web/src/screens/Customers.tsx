import { useEffect, useRef, useState } from 'react';
import { ArrowLeft, Plus, ReceiptText, Search } from 'lucide-react';
import type { Shared } from '../App';
import { api } from '../lib/api';
import { fmtDate, qtyLabel, rs, slotLabel } from '../lib/format';
import type { CustomerDetail, CustomerSummary, LedgerEvent } from '../lib/types';

export default function Customers(props: Shared) {
  const { tick, focusCustomer } = props;
  const [list, setList] = useState<CustomerSummary[]>([]);
  const [q, setQ] = useState('');
  const [open, setOpen] = useState<number | null>(focusCustomer);
  const [adding, setAdding] = useState(false);

  useEffect(() => { api<CustomerSummary[]>('/api/customers').then(setList); }, [tick]);

  if (open) return <Profile id={open} onBack={() => setOpen(null)} {...props} />;

  const shown = list.filter((c) => c.name.toLowerCase().includes(q.trim().toLowerCase()));
  return (
    <>
      <div className="page-head">
        <div>
          <h1 className="page-title">Grahak</h1>
          <p className="page-sub">{list.length} ghar, roz ka doodh aur aaj tak ka hisaab.</p>
        </div>
        <button className="btn" onClick={() => setAdding(true)}><Plus />Naya grahak</button>
      </div>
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
                <div className="meta">{qtyLabel(c.qty)} {slotLabel(c.slot).toLowerCase()}, {rs(c.rate)}/L</div>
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

const EVENT: Record<string, string> = { skip: 'Doodh band', extra: 'Extra', temp_qty: 'Quantity badli', slot_change: 'Samay badla', not_received: 'Doodh nahi mila' };
const describe = (e: LedgerEvent) => [
  EVENT[e.type] || e.type,
  e.qty ? qtyLabel(e.qty) : '',
  e.purpose ? (e.purpose === 'compensation' ? 'compensation' : 'paid') : '',
  e.slot ? slotLabel(e.slot).toLowerCase() : '',
].filter(Boolean).join(', ');

function Profile({ id, onBack, tick, notify, go }: Shared & { id: number; onBack: () => void }) {
  const [d, setD] = useState<CustomerDetail | null>(null);
  const [armed, setArmed] = useState<string | null>(null);
  const load = () => api<CustomerDetail>(`/api/customers/${id}`).then(setD);
  useEffect(() => { load(); /* eslint-disable-next-line react-hooks/exhaustive-deps */ }, [id, tick]);

  // Two taps to cancel a record. It is marked void, never deleted.
  async function voidIt(kind: 'events' | 'payments', rid: number) {
    const key = `${kind}${rid}`;
    if (armed !== key) { setArmed(key); setTimeout(() => setArmed((a) => (a === key ? null : a)), 3000); return; }
    await api(`/api/${kind}/${rid}/void`, { method: 'POST' });
    notify('Cancel ho gaya. Purani entry log mein rahegi.');
    setArmed(null);
    load();
  }

  if (!d) return null;
  const s = d.summary;
  return (
    <>
      <button className="btn quiet sm" onClick={onBack}><ArrowLeft />Sab grahak</button>
      <div className="profile-head">
        <span className="initial">{s.name.charAt(0)}</span>
        <div>
          <h1 className="page-title" style={{ fontSize: '2rem' }}>{s.name}</h1>
          <div className="muted">{s.phone || 'Phone number nahi hai'}, {fmtDate(s.start_date)} se grahak</div>
        </div>
      </div>
      <dl className="stats">
        <div><dt>Roz ka doodh</dt><dd className="num">{qtyLabel(s.qty)} {slotLabel(s.slot).toLowerCase()}</dd></div>
        <div><dt>Rate</dt><dd className="num">{rs(s.rate)} / L</dd></div>
        <div><dt>Pichhle mahine ka baaki</dt><dd className="num" style={{ color: s.lastMonthDue > 0 ? 'var(--khata)' : undefined }}>{rs(s.lastMonthDue)}</dd></div>
        <div><dt>Is mahine ab tak</dt><dd className="num">{rs(s.runningThisMonth)}</dd></div>
      </dl>
      {s.upcoming.length > 0 && (
        <div className="upcoming">Aage ke badlaav: {s.upcoming.map((u) => `${fmtDate(u.date)} se ${u.text}`).join('; ')}</div>
      )}
      <div className="bill-actions" style={{ marginTop: 0, marginBottom: 24 }}>
        <button className="btn quiet" onClick={() => go('accounts', { customerId: id })}><ReceiptText />Bill dekhiye</button>
      </div>

      <h2 className="h2" style={{ marginBottom: 6 }}>Badlaav</h2>
      <ul className="timeline">
        {d.events.length === 0 && <li className="muted">Koi badlaav nahi. Roz regular doodh ja raha hai.</li>}
        {d.events.map((e) => (
          <li key={e.id} className={e.status === 'voided' ? 'void' : ''}>
            <span className="d">{fmtDate(e.date)}</span>
            <div>
              <div className="what">{describe(e)}</div>
              <div className="src">{e.source_text ? `“${e.source_text}”` : ''} {e.recorded_by}{e.status === 'voided' ? `, ${e.voided_by} ne cancel kiya` : ''}</div>
            </div>
            {e.status === 'confirmed' ? <button className="link-danger" onClick={() => voidIt('events', e.id)}>{armed === `events${e.id}` ? 'Pakka?' : 'Cancel'}</button> : <span />}
          </li>
        ))}
      </ul>

      <h2 className="h2" style={{ marginBottom: 6 }}>Payment</h2>
      <ul className="timeline">
        {d.payments.length === 0 && <li className="muted">Abhi tak koi payment nahi aaya.</li>}
        {d.payments.map((p) => (
          <li key={p.id} className={p.status === 'voided' ? 'void' : ''}>
            <span className="d">{fmtDate(p.date)}</span>
            <div><div className="what num" style={{ fontSize: '1.15rem' }}>{rs(p.amount)}</div><div className="src">{p.mode === 'upi' ? 'UPI' : 'Cash'}, {p.recorded_by} ne darj kiya</div></div>
            {p.status === 'confirmed' ? <button className="link-danger" onClick={() => voidIt('payments', p.id)}>{armed === `payments${p.id}` ? 'Pakka?' : 'Cancel'}</button> : <span />}
          </li>
        ))}
      </ul>

      <h2 className="h2" style={{ marginBottom: 6 }}>Rate ka itihaas</h2>
      <ul className="timeline">
        {d.rates.map((r, i) => <li key={i}><span className="d">{fmtDate(r.effective_from)}</span><div className="num">{rs(r.rate)} / litre</div><span /></li>)}
      </ul>
    </>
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
          <p className="muted small" style={{ margin: '6px 0 0' }}>Bolkar bhi jod sakte hain: “Naya customer naam Gopal, 1 litre subah, rate 58”.</p>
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
          <button type="button" className="btn quiet" onClick={onClose}>Cancel</button>
          <button className="btn">Grahak jodiye</button>
        </div>
      </form>
    </dialog>
  );
}
