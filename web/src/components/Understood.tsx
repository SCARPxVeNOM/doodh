import { useEffect, useState } from 'react';
import { Button } from '@/components/ui/button';
import {
  Ban, Bell, CalendarOff, MapPin, Phone, Store, CalendarCheck, Check, CircleAlert, Contact, PenLine, Send, Sparkles, Truck, IndianRupee, LogOut, Mic, MilkOff, PackagePlus, ReceiptText, Repeat, Sunrise, Tag, TriangleAlert, Undo2, UserCheck, UserMinus, UserPlus, Users, Wallet, HelpCircle,
} from 'lucide-react';
import { addDays, fmtDate, fmtDateList, fmtSpan, qtyLabel, qtyShort, rs, slotLabel } from '../lib/format';
import type { Command, Intent, Preview, Question } from '../lib/types';
import { Khata } from './Khata';
import { DayGlance } from './DayGlance';
import { MonthBillsList, ReceiptButtons, SendAll } from './Receipts';
import { canListen } from '../lib/speech';

export const KIND: Record<Intent, { label: string; icon: typeof Mic }> = {
  skip: { label: 'Doodh band', icon: CalendarOff },
  extra: { label: 'Extra doodh', icon: PackagePlus },
  temp_qty: { label: 'Kuch din ke liye quantity', icon: Repeat },
  ongoing_qty: { label: 'Nayi regular quantity', icon: Repeat },
  qty_change: { label: 'Quantity badalna', icon: Repeat },
  slot_change: { label: 'Delivery ka samay', icon: Sunrise },
  ongoing_slot: { label: 'Regular samay badalna', icon: Sunrise },
  rate: { label: 'Rate badalna', icon: Tag },
  not_received: { label: 'Doodh nahi mila', icon: MilkOff },
  payment: { label: 'Payment mila', icon: Wallet },
  add_customer: { label: 'Naya grahak', icon: UserPlus },
  bill: { label: 'Bill', icon: ReceiptText },
  finalize_bill: { label: 'Bill final karna', icon: ReceiptText },
  bill_all: { label: 'Sabka hisaab', icon: ReceiptText },
  query_pending: { label: 'Kiska paisa baaki hai', icon: IndianRupee },
  query_delivery: { label: 'Delivery', icon: Truck },
  resume: { label: 'Doodh phir se shuru', icon: CalendarCheck },
  cancel: { label: 'Entry cancel', icon: Ban },
  undo_last: { label: 'Aakhri entry wapas', icon: Undo2 },
  fix_payment: { label: 'Payment theek karna', icon: Wallet },
  stop: { label: 'Doodh band (aage ke liye)', icon: UserMinus },
  restart: { label: 'Doodh phir shuru', icon: UserCheck },
  update_customer: { label: 'Grahak ki jaankari badalna', icon: PenLine },
  query_customer: { label: 'Grahak ki jaankari', icon: Contact },
  query_customers: { label: 'Grahakon ki list', icon: Users },
  query_list: { label: 'Grahakon mein se', icon: Users },
  ask_ai: { label: 'AI ka jawab', icon: Sparkles },
  add_trade: { label: 'Vyapar ki entry', icon: Store },
  query_trades: { label: 'Vyapar ka hisaab', icon: Store },
  query_briefing: { label: 'Aaj ka haal', icon: Sunrise },
  query_help: { label: 'Aap kya bol sakte hain', icon: HelpCircle },
  close_month: { label: 'Mahina band', icon: ReceiptText },
  app_nav: { label: 'App', icon: Mic },
  family_add: { label: 'Parivaar mein jodna', icon: UserPlus },
  family_remove: { label: 'App se hatana', icon: UserMinus },
  family_logout: { label: 'Sab phone se logout', icon: LogOut },
  bazaar_info: { label: 'Bazaar', icon: Store },
  bazaar_which: { label: 'Khata ya Bazaar?', icon: HelpCircle },
  bazaar_post: { label: 'Bazaar mein post', icon: Store },
  bazaar_find: { label: 'Bazaar mein paas ke log', icon: Store },
  bazaar_pickup: { label: 'Bazaar ka doodh', icon: Store },
  bazaar_undo: { label: 'Bazaar ki entry wapas', icon: Undo2 },
  bazaar_balance: { label: 'Aapki Bazaar posts', icon: Store },
  bazaar_hold: { label: 'Aapki Bazaar post', icon: Store },
  bazaar_edit: { label: 'Bazaar post badalna', icon: PenLine },
  bazaar_place: { label: 'Aapki jagah', icon: MapPin },
  bazaar_block: { label: 'Block karna', icon: Ban },
  bazaar_unblock: { label: 'Block hatana', icon: Undo2 },
  bazaar_report: { label: 'Shikayat', icon: TriangleAlert },
  bazaar_alert: { label: 'Bazaar ke alert', icon: Bell },
  bazaar_leave: { label: 'Bazaar chhodna', icon: LogOut },
  unknown: { label: 'Samajh nahi aaya', icon: HelpCircle },
};

// Why the AI backup could not help with a sentence the rules missed.
const AI_NOTE: Record<NonNullable<Preview['aiStatus']>, string> = {
  off: 'AI chalu nahi hai, isliye sirf apne rules se samjhne ki koshish ki. Dusre shabdon mein boliye.',
  unavailable: 'AI abhi nahi mila. Dobara boliye ya likhiye.',
  'not-understood': 'AI bhi nahi samajh paaya. Dusre shabdon mein boliye.',
};

// The confirm button says what will happen. On a cancel card a plain "Cancel" next to it would be ambiguous.
const SAVE_LABEL: Partial<Record<Intent, string>> = {
  finalize_bill: 'Haan, bill final kariye',
  family_add: 'Haan, jodiye', family_remove: 'Haan, hataiye', family_logout: 'Haan, logout kariye',
  cancel: 'Haan, cancel kariye', undo_last: 'Haan, wapas lo', stop: 'Haan, doodh band kariye', restart: 'Haan, phir shuru kariye', fix_payment: 'Haan, theek kariye', update_customer: 'Haan, badal dijiye',
};

// Answers to a question: outline buttons that warm to turmeric, the colour for "differs from routine".
const CHOICE = 'h-auto min-h-11 py-2 text-left whitespace-normal hover:border-[var(--haldi)] hover:bg-muted';

function facts(c: Command): [string, string][] {
  const f: [string, string][] = [];
  // Cancelling or correcting: the records themselves say the dates and amounts.
  if (c.intent === 'cancel' || c.intent === 'undo_last' || c.intent === 'fix_payment') {
    if (c.customer) f.push(['Grahak', c.customer.name]);
    if (c.intent === 'undo_last' && c.lastBy) f.push(['Kisne likha tha', c.lastBy]);
    for (const l of c.lines || []) f.push([c.intent === 'fix_payment' ? 'Purana' : 'Hatega', l]);
    if (c.intent === 'fix_payment' && c.amount != null) f.push(['Nayi rakam', rs(c.amount)]);
    if (c.intent === 'fix_payment' && c.mode) f.push(['Naya tareeka', c.mode === 'upi' ? 'UPI' : 'Cash']);
    return f;
  }
  if (c.customer) f.push(['Grahak', c.customer.name]);
  if (c.intent === 'update_customer' && c.oldValue) f.push(['Pehle', c.oldValue]);
  if (c.all) f.push(['Grahak', 'Common rate wale sab']);
  if (c.name) f.push(['Naam', c.name]);
  if (c.dates?.length) f.push([c.dates.length > 1 ? 'Tareekhein' : 'Tareekh', fmtDateList(c.dates)]);
  if (c.date) f.push(['Tareekh', fmtDate(c.date)]);
  if (c.from && c.to) {
    const span = fmtSpan(c.from, c.to).replace(/ /g, '\u00a0').replace('–', '\u2060–\u2060'); // keep "1–31 Oct" on one line
    f.push(['Kab', c.period ? `${c.period.replace(/ mein$/, '')}, ${span}` : span]);
  }
  if (c.effective_from) f.push(['Kab se', fmtDate(c.effective_from)]);
  if ((c.intent === 'resume' || c.intent === 'stop' || c.intent === 'restart') && c.from && !c.dates?.length) f.push(['Kab se', fmtDate(c.from)]);
  if (c.qty != null) f.push(['Doodh', qtyLabel(c.qty)]);
  if (c.slot) f.push(['Samay', slotLabel(c.slot)]);
  if (c.purpose) f.push(['Kis liye', c.purpose === 'compensation' ? 'Compensation' : 'Paid extra']);
  if (c.amount != null) f.push(['Rakam', rs(c.amount)]);
  if (c.mode) f.push(['Kaise diya', c.mode === 'upi' ? 'UPI' : 'Cash']);
  if (c.rate != null) f.push(['Rate', `${rs(c.rate)} / litre`]);
  if (c.phone) f.push(['Phone', c.phone]);
  return f;
}

interface Props {
  preview: Preview;
  onAnswer: (field: string, value: string | number) => void;
  onSave: (force: boolean) => void;
  onCancel: () => void;
  onOpenDelivery: (date: string) => void;
  today: string;
  saving: boolean;
}

export function Understood({ preview: p, onAnswer, onSave, onCancel, onOpenDelivery, today, saving }: Props) {
  const c = p.command;
  const kind = KIND[c.intent] || KIND.unknown;
  const { icon: Icon } = kind;
  const label = c.measure === 'collected' ? 'Kitna paisa aaya' : c.intent === 'query_delivery' && c.from ? 'Kitna doodh gaya' : kind.label;
  const q = p.questions.find((x) => !x.soft) || p.questions[0];
  const canSave = p.ready && !p.readOnly && p.conflicts.length === 0;
  const list = p.details || facts(c);
  // "Sabko receipt bhej do" opens the one-by-one sending straight away; "haan" to the question does too.
  const [sending, setSending] = useState(Boolean(c.send));
  useEffect(() => { if (c.send) setSending(true); }, [c.send]);
  const mb = c.intent === 'bill_all' && p.bills && p.bills.list.length ? p.bills : null;

  return (
    <section className="sheet" aria-live="polite" aria-label="Maine yeh samjha">
      <div className="sheet-kind"><Icon />{label}</div>
      <p className="readback">{p.readback}</p>
      {c.text && <p className="heard">Aapne kaha: “{c.text}”</p>}
      {c.aiText && <p className="heard-ai"><Sparkles aria-hidden="true" /><span>AI ne aise samjha: “{c.aiText}”. Read-back dhyan se suniye.</span></p>}

      {list.length > 0 && (
        <dl className="facts">
          {list.map(([k, v], i) => <div key={`${k}-${i}`}><dt>{k}</dt><dd>{v}</dd></div>)}
        </dl>
      )}

      {p.unresolved && <div className="note warn"><CircleAlert />“{p.unresolved}” se jawab nahi mila. Neeche se chuniye ya dobara boliye.</div>}
      {p.matches && (
        <ul className="dues matches" aria-label="Bazaar mein mile log">
          {p.matches.map((m) => (
            <li key={m.id}>
              <div>
                <strong>{m.name}</strong>
                <div className="faint small">{m.locality}, {m.distance}</div>
                <div className="faint small">{m.until} tak{m.fat ? `. ${m.fat}` : ''}</div>
              </div>
              <div className="num">{m.litres}<div className="faint small">{[m.milk, m.price].filter(Boolean).join(', ')}</div></div>
            </li>
          ))}
        </ul>
      )}
      {p.call && <Button asChild variant="success" size="lg" className="call-btn"><a href={`tel:${p.call.phone}`}><Phone />{p.call.name} ko phone lagaiye, {p.call.label}</a></Button>}
      {q && <Ask q={q} onAnswer={onAnswer} />}
      {p.warnings.map((w) => <div className="note warn" key={w}><TriangleAlert />{w}</div>)}
      {p.conflicts.map((x) => (
        <div className="note stop" key={x.message}>
          <CircleAlert />
          <div>
            {x.message}
            {x.suggest?.purpose && (
              <div className="choices" style={{ marginTop: 10 }}>
                <Button variant="outline" className={CHOICE} onClick={() => onAnswer('purpose', x.suggest!.purpose!)}>Paid extra maan lo</Button>
              </div>
            )}
          </div>
        </div>
      ))}

      {c.intent === 'unknown' && (
        <p className="muted">Grahak ka naam, tareekh aur kya karna hai, teeno boliye. Jaise: “Ramesh ko agle 3 din doodh mat dena”.</p>
      )}
      {c.intent === 'unknown' && p.aiStatus && <p className="muted ai-note">{AI_NOTE[p.aiStatus]}</p>}
      {c.intent === 'bill' && p.bill && <div style={{ marginTop: 8 }}><Khata bill={p.bill} /></div>}
      {mb && (
        <>
          <dl className="facts">
            <div><dt>Grahak</dt><dd>{mb.totals.customers}</dd></div>
            <div><dt>Doodh ka</dt><dd>{rs(mb.totals.charges)}</dd></div>
            <div><dt>Payment aaye</dt><dd>{rs(mb.totals.paid)}</dd></div>
            <div><dt>Kul baaki</dt><dd>{rs(mb.totals.due)}</dd></div>
          </dl>
          {sending ? <SendAll bills={mb} onClose={onCancel} /> : <MonthBillsList bills={mb} />}
        </>
      )}
      {c.intent === 'query_pending' && p.pending && (
        p.pending.length ? (
          <ul className="dues">
            {p.pending.map((r) => (
              <li key={r.id}>
                <div><strong>{r.name}</strong><div className="faint small">Is mahine ab tak {rs(r.running)}</div></div>
                <span className="num">{rs(r.due)}</span>
                {r.waLink ? <Button asChild variant="whatsapp" size="sm"><a href={r.waLink} target="_blank" rel="noopener">Yaad dilaiye</a></Button> : <span />}
              </li>
            ))}
          </ul>
        ) : <p className="muted">Pichhle mahine tak sabka paisa aa gaya hai.</p>
      )}

      {c.intent === 'query_customers' && p.customers && p.customers.list.length > 0 && (
        <ul className="dues sales" aria-label="Grahak">
          {p.customers.list
            .filter((r) => (c.filter === 'stopped' ? r.stoppedFrom : !c.slot || (r.slot === c.slot && !r.stoppedFrom)))
            .map((r) => (
              <li key={r.id}>
                <div><strong>{r.name}</strong><div className="faint small">{r.stoppedFrom ? `${fmtDate(r.stoppedFrom)} se band` : `${fmtDate(r.since)} se grahak`}</div></div>
                <span className="num">{r.stoppedFrom || r.qty == null ? '—' : `${qtyShort(r.qty)} L`}</span>
                <span className="num">{r.stoppedFrom ? 'Band' : r.slot ? slotLabel(r.slot) : '—'}</span>
              </li>
            ))}
        </ul>
      )}
      {c.intent === 'query_trades' && p.trades && (p.trades.sale.entries > 0 || p.trades.purchase.entries > 0) && (
        <ul className="dues sales" aria-label="Vyapar">
          <li><strong>Becha</strong><span className="num">{p.trades.sale.qty} L</span><span className="num">{rs(p.trades.sale.amount)}</span></li>
          <li><strong>Kharida</strong><span className="num">{p.trades.purchase.qty} L</span><span className="num">{rs(p.trades.purchase.amount)}</span></li>
        </ul>
      )}
      {['query_list', 'query_trades', 'query_briefing', 'query_help'].includes(c.intent) && p.found && p.found.length > 0 && (
        <ul className="dues sales" aria-label={c.intent === 'query_trades' ? 'Vyapar ki entries' : 'Grahak'}>
          {p.found.map((r) => (
            <li key={r.id}>
              <strong>{r.name}</strong>
              <span />
              <span className="num">{r.value}</span>
            </li>
          ))}
        </ul>
      )}
      {c.intent === 'ask_ai' && (
        <p className="heard-ai"><Sparkles aria-hidden="true" /><span>Yeh jawab AI ne aapke record se banaya hai, aur galat bhi ho sakta hai. Paise ki baat ho to Grahak page par dekh lijiye.</span></p>
      )}

      {c.heardName && !c.customer && (
        <p className="muted">“{c.heardName}” naya grahak hai? Boliye: “Naya grahak {c.heardName}, 1 litre subah, rate 60”.</p>
      )}

      {c.measure === 'collected' && p.sales && !c.customer && p.sales.rows.some((r) => r.received > 0) && (
        <ul className="dues sales" aria-label="Kis grahak se kitna aaya">
          {p.sales.rows.filter((r) => r.received > 0).sort((a, b) => b.received - a.received).map((r) => (
            <li key={r.id}>
              <strong>{r.name}</strong>
              <span />
              <span className="num">{rs(r.received)}</span>
            </li>
          ))}
        </ul>
      )}

      {c.intent === 'query_delivery' && c.measure !== 'collected' && p.sales && !c.customer && p.sales.rows.some((r) => r.litres > 0) && (
        <ul className="dues sales" aria-label="Grahak ke hisaab se">
          {p.sales.rows.filter((r) => r.litres > 0).map((r) => (
            <li key={r.id}>
              <div><strong>{r.name}</strong><div className="faint small">{r.days} din{r.offDays ? `, ${r.offDays} din band` : ''}</div></div>
              <span className="num">{qtyShort(r.litres)} L</span>
              <span className="num">{rs(r.amount)}</span>
            </li>
          ))}
        </ul>
      )}

      {c.intent === 'query_delivery' && p.delivery && !c.customer && (
        <div style={{ marginTop: 4 }}>
          <DayGlance day={p.delivery} when={p.delivery.date === today ? 'aaj' : p.delivery.date === addDays(today, 1) ? 'kal' : `${fmtDate(p.delivery.date)} ko`} />
        </div>
      )}

      <div className="sheet-actions">
        {c.intent === 'query_delivery' && p.delivery && (
          <Button variant="outline" onClick={() => onOpenDelivery(p.delivery!.date)}><Truck />Poori list kholiye</Button>
        )}
        {c.intent === 'bill' && p.bill && !p.bill.empty && (
          <ReceiptButtons versions={p.bill.versions} customerId={p.bill.customer.id} month={p.bill.month} name={p.bill.customer.name}
            waLink={p.bill.customer.phone ? p.bill.waLink : null} receiptUrl={p.bill.receiptUrl} receiptFile={p.bill.receiptFile} />
        )}
        {mb && !sending && mb.list.some((r) => r.waLink) && (
          <Button variant="whatsapp" onClick={() => setSending(true)}><Send />Sabko receipt bhejiye</Button>
        )}
        <Button variant="outline" onClick={onCancel}>{p.readOnly ? 'Band kariye' : SAVE_LABEL[c.intent] ? 'Nahi, rehne do' : 'Cancel'}</Button>
        {p.ready && p.conflicts.length > 0 && <Button variant="destructive" onClick={() => onSave(true)} disabled={saving}>Phir bhi save kariye</Button>}
        {canSave && <Button variant="success" onClick={() => onSave(false)} disabled={saving}><Check />{SAVE_LABEL[c.intent] || 'Haan, save kariye'}</Button>}
      </div>
      {canListen && !p.readOnly && (q || canSave) && (
        <div className="voice-hint"><Mic />{q ? 'Jawab bol bhi sakte hain' : '“Haan” bolkar save, “Nahi” bolkar cancel'}</div>
      )}
    </section>
  );
}

// The app's only use of the phone's location: "lat,lng,accuracy in metres", or "denied".
function locate(done: (value: string) => void) {
  if (!navigator.geolocation) { done('denied'); return; }
  navigator.geolocation.getCurrentPosition(
    ({ coords }) => done(`${coords.latitude},${coords.longitude},${Math.round(coords.accuracy)}`),
    () => done('denied'),
    { enableHighAccuracy: true, timeout: 15_000, maximumAge: 300_000 },
  );
}

function Ask({ q, onAnswer }: { q: Question; onAnswer: Props['onAnswer'] }) {
  const [v, setV] = useState('');
  const typed = q.kind === 'number' || q.kind === 'text' || q.kind === 'date';
  return (
    <div className="ask-block">
      <p>{q.question}</p>
      {q.kind === 'place' && <Button onClick={() => locate((v) => onAnswer('place', v))}><MapPin />Phone ki location dijiye</Button>}
      {q.kind === 'select' ? (
        <select className="field" defaultValue="" onChange={(e) => e.target.value && onAnswer(q.field, e.target.value)} aria-label={q.question}>
          <option value="" disabled>Grahak chuniye</option>
          {q.options.map((o) => <option key={o.value} value={o.value}>{o.label}</option>)}
        </select>
      ) : (
        <div className="choices">
          {q.options.map((o) => <Button variant="outline" className={CHOICE} key={String(o.value)} onClick={() => onAnswer(q.field, o.value)}>{o.label}</Button>)}
        </div>
      )}
      {typed && (
        <form className="inline-answer" onSubmit={(e) => { e.preventDefault(); if (v) onAnswer(q.field, v); }}>
          <input className="field" type={q.kind === 'number' ? 'number' : q.kind === 'date' ? 'date' : 'text'} step="any" value={v} onChange={(e) => setV(e.target.value)} aria-label={q.question} />
          <Button>Theek hai</Button>
        </form>
      )}
    </div>
  );
}
