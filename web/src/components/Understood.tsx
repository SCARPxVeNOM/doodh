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
import { t } from '../lib/i18n';

export const KIND: Record<Intent, { label: string; icon: typeof Mic }> = {
  skip: { label: 'Milk stopped', icon: CalendarOff },
  extra: { label: 'Extra milk', icon: PackagePlus },
  temp_qty: { label: 'Amount for a few days', icon: Repeat },
  ongoing_qty: { label: 'New daily amount', icon: Repeat },
  qty_change: { label: 'Change amount', icon: Repeat },
  slot_change: { label: 'Delivery time', icon: Sunrise },
  ongoing_slot: { label: 'Change regular time', icon: Sunrise },
  rate: { label: 'Change rate', icon: Tag },
  not_received: { label: 'Milk not delivered', icon: MilkOff },
  payment: { label: 'Payment received', icon: Wallet },
  add_customer: { label: 'New customer', icon: UserPlus },
  bill: { label: 'Bill', icon: ReceiptText },
  finalize_bill: { label: 'Finalise bill', icon: ReceiptText },
  bill_all: { label: 'Everyone\'s bills', icon: ReceiptText },
  query_pending: { label: 'Who owes money', icon: IndianRupee },
  query_delivery: { label: 'Delivery', icon: Truck },
  resume: { label: 'Milk restarted', icon: CalendarCheck },
  cancel: { label: 'Cancel entry', icon: Ban },
  undo_last: { label: 'Take back last entry', icon: Undo2 },
  fix_payment: { label: 'Correct payment', icon: Wallet },
  stop: { label: 'Milk stopped (for good)', icon: UserMinus },
  restart: { label: 'Milk restarts', icon: UserCheck },
  update_customer: { label: 'Change customer details', icon: PenLine },
  query_customer: { label: 'Customer details', icon: Contact },
  query_customers: { label: 'Customer list', icon: Users },
  query_list: { label: 'Picked customers', icon: Users },
  ask_ai: { label: 'AI answer', icon: Sparkles },
  add_trade: { label: 'Business entry', icon: Store },
  query_trades: { label: 'Business accounts', icon: Store },
  query_briefing: { label: 'Today\'s summary', icon: Sunrise },
  query_help: { label: 'What you can say', icon: HelpCircle },
  close_month: { label: 'Close the month', icon: ReceiptText },
  app_nav: { label: 'App', icon: Mic },
  add_vendor: { label: 'New vendor', icon: Store },
  vendor_payment: { label: 'Vendor payment', icon: Wallet },
  query_vendor: { label: 'Vendor balance', icon: Store },
  query_vendors: { label: 'Vendor balances', icon: Store },
  family_add: { label: 'Add to family', icon: UserPlus },
  family_remove: { label: 'Remove from app', icon: UserMinus },
  family_logout: { label: 'Log out every phone', icon: LogOut },
  bazaar_info: { label: 'Bazaar', icon: Store },
  bazaar_which: { label: 'Customer book or Bazaar?', icon: HelpCircle },
  bazaar_post: { label: 'Bazaar post', icon: Store },
  bazaar_find: { label: 'Nearby in the Bazaar', icon: Store },
  bazaar_pickup: { label: 'Bazaar milk', icon: Store },
  bazaar_undo: { label: 'Take back Bazaar entry', icon: Undo2 },
  bazaar_balance: { label: 'Your Bazaar posts', icon: Store },
  bazaar_hold: { label: 'Your Bazaar post', icon: Store },
  bazaar_edit: { label: 'Change Bazaar post', icon: PenLine },
  bazaar_place: { label: 'Your location', icon: MapPin },
  bazaar_block: { label: 'Block', icon: Ban },
  bazaar_unblock: { label: 'Unblock', icon: Undo2 },
  bazaar_report: { label: 'Report', icon: TriangleAlert },
  bazaar_alert: { label: 'Bazaar alerts', icon: Bell },
  bazaar_leave: { label: 'Leave the Bazaar', icon: LogOut },
  bazaar_deal: { label: 'Bazaar deal by Sathi', icon: Store },
  unknown: { label: 'Not understood', icon: HelpCircle },
  agent_ask: { label: 'Sathi asks', icon: HelpCircle },
  agent_chat: { label: 'Sathi', icon: Sparkles },
};

// Why the AI backup could not help with a sentence the rules missed.
const AI_NOTE: Record<NonNullable<Preview['aiStatus']>, string> = {
  off: 'AI is off, so only the app\'s own rules tried. Please say it another way.',
  unavailable: 'AI could not be reached. Say it again or type it.',
  'not-understood': 'The AI did not understand either. Please say it another way.',
};

// The confirm button says what will happen. On a cancel card a plain "Cancel" next to it would be ambiguous.
const SAVE_LABEL: Partial<Record<Intent, string>> = {
  finalize_bill: 'Yes, finalise the bill',
  family_add: 'Yes, add', family_remove: 'Yes, remove', family_logout: 'Yes, log out',
  bazaar_deal: 'Yes, make the deal',
  cancel: 'Yes, cancel it', undo_last: 'Yes, take it back', stop: 'Yes, stop the milk', restart: 'Yes, restart', fix_payment: 'Yes, correct it', update_customer: 'Yes, change it',
};

// Answers to a question: outline buttons that warm to turmeric, the colour for "differs from routine".
const CHOICE = 'h-auto min-h-11 py-2 text-left whitespace-normal hover:border-[var(--haldi)] hover:bg-muted';

function facts(c: Command): [string, string][] {
  const f: [string, string][] = [];
  // Cancelling or correcting: the records themselves say the dates and amounts.
  if (c.intent === 'cancel' || c.intent === 'undo_last' || c.intent === 'fix_payment') {
    if (c.customer) f.push([t('Customer'), c.customer.name]);
    if (c.intent === 'undo_last' && c.lastBy) f.push([t('Written by'), c.lastBy]);
    for (const l of c.lines || []) f.push([c.intent === 'fix_payment' ? t('Old') : t('Will be removed'), l]);
    if (c.intent === 'fix_payment' && c.amount != null) f.push([t('New amount'), rs(c.amount)]);
    if (c.intent === 'fix_payment' && c.mode) f.push([t('New mode'), c.mode === 'upi' ? 'UPI' : t('Cash')]);
    return f;
  }
  if (c.customer) f.push([t('Customer'), c.customer.name]);
  if (c.intent === 'update_customer' && c.oldValue) f.push([t('Before'), c.oldValue]);
  if (c.all) f.push([t('Customer'), t('Everyone on the common rate')]);
  if (c.name) f.push([t('Name'), c.name]);
  if (c.dates?.length) f.push([c.dates.length > 1 ? t('Dates') : t('Date'), fmtDateList(c.dates)]);
  if (c.date) f.push([t('Date'), fmtDate(c.date)]);
  if (c.from && c.to) {
    const span = fmtSpan(c.from, c.to).replace(/ /g, '\u00a0').replace('–', '\u2060–\u2060'); // keep "1–31 Oct" on one line
    f.push([t('When'), c.period ? `${c.period.replace(/ mein$/, '')}, ${span}` : span]);
  }
  if (c.effective_from) f.push([t('From'), fmtDate(c.effective_from)]);
  if ((c.intent === 'resume' || c.intent === 'stop' || c.intent === 'restart') && c.from && !c.dates?.length) f.push([t('From'), fmtDate(c.from)]);
  if (c.qty != null) f.push([t('Milk'), qtyLabel(c.qty)]);
  if (c.slot) f.push([t('Time'), slotLabel(c.slot)]);
  if (c.purpose) f.push([t('Why'), c.purpose === 'compensation' ? t('Compensation') : t('Paid extra')]);
  if (c.amount != null) f.push([t('Amount'), rs(c.amount)]);
  if (c.mode) f.push([t('Paid by'), c.mode === 'upi' ? 'UPI' : t('Cash')]);
  if (c.rate != null) f.push([t('Rate'), `${rs(c.rate)} / ${t('litre')}`]);
  if (c.phone) f.push([t('Phone'), c.phone]);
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
  const label = c.measure === 'collected' ? t('Money received') : c.intent === 'query_delivery' && c.from ? t('Milk delivered') : t(kind.label);
  const q = p.questions.find((x) => !x.soft) || p.questions[0];
  const canSave = p.ready && !p.readOnly && p.conflicts.length === 0;
  const list = p.details || facts(c);
  // "Sabko receipt bhej do" opens the one-by-one sending straight away; "haan" to the question does too.
  const [sending, setSending] = useState(Boolean(c.send));
  useEffect(() => { if (c.send) setSending(true); }, [c.send]);
  const mb = c.intent === 'bill_all' && p.bills && p.bills.list.length ? p.bills : null;

  return (
    <section className="sheet" aria-live="polite" aria-label={t('What I understood')}>
      <div className="sheet-kind"><Icon />{label}</div>
      <p className="readback">{p.readback}</p>
      {c.text && <p className="heard">{t('You said: “{text}”', { text: p.heard || c.text })}</p>}
      {p.agentLine && <p className="heard-ai"><Sparkles aria-hidden="true" /><span>{t('Sathi understood: “{line}”. Listen to the read-back.', { line: p.agentLine })}</span></p>}
      {c.aiText && <p className="heard-ai"><Sparkles aria-hidden="true" /><span>{t('The AI understood: “{line}”. Listen to the read-back.', { line: c.aiText })}</span></p>}

      {list.length > 0 && (
        <dl className="facts">
          {list.map(([k, v], i) => <div key={`${k}-${i}`}><dt>{k}</dt><dd>{v}</dd></div>)}
        </dl>
      )}

      {p.unresolved && <div className="note warn"><CircleAlert />{t('“{reply}” did not answer it. Pick below or say it again.', { reply: p.unresolved })}</div>}
      {p.matches && (
        <ul className="dues matches" aria-label={t('People found in the Bazaar')}>
          {p.matches.map((m) => (
            <li key={m.id}>
              <div>
                <strong>{m.name}</strong>
                <div className="faint small">{m.locality}, {m.distance}</div>
                <div className="faint small">{t('until {time}', { time: m.until })}{m.fat ? `. ${m.fat}` : ''}</div>
              </div>
              <div className="num">{m.litres}<div className="faint small">{[m.milk, m.price].filter(Boolean).join(', ')}</div></div>
            </li>
          ))}
        </ul>
      )}
      {p.call && <Button asChild variant="success" size="lg" className="call-btn"><a href={`tel:${p.call.phone}`}><Phone />{t('Call {name}, {label}', { name: p.call.name, label: p.call.label })}</a></Button>}
      {q && <Ask q={q} onAnswer={onAnswer} />}
      {p.warnings.map((w) => <div className="note warn" key={w}><TriangleAlert />{w}</div>)}
      {p.conflicts.map((x) => (
        <div className="note stop" key={x.message}>
          <CircleAlert />
          <div>
            {x.message}
            {x.suggest?.purpose && (
              <div className="choices" style={{ marginTop: 10 }}>
                <Button variant="outline" className={CHOICE} onClick={() => onAnswer('purpose', x.suggest!.purpose!)}>{t('Treat it as paid extra')}</Button>
              </div>
            )}
          </div>
        </div>
      ))}

      {c.intent === 'unknown' && (
        <p className="muted">{t('Say the customer\'s name, the date and what to do. For example: “Ramesh ko agle 3 din doodh mat dena”.')}</p>
      )}
      {c.intent === 'unknown' && p.aiStatus && <p className="muted ai-note">{t(AI_NOTE[p.aiStatus])}</p>}
      {c.intent === 'bill' && p.bill && <div style={{ marginTop: 8 }}><Khata bill={p.bill} /></div>}
      {mb && (
        <>
          <dl className="facts">
            <div><dt>{t('Customers')}</dt><dd>{mb.totals.customers}</dd></div>
            <div><dt>{t('For milk')}</dt><dd>{rs(mb.totals.charges)}</dd></div>
            <div><dt>{t('Payments in')}</dt><dd>{rs(mb.totals.paid)}</dd></div>
            <div><dt>{t('Total due')}</dt><dd>{rs(mb.totals.due)}</dd></div>
          </dl>
          {sending ? <SendAll bills={mb} onClose={onCancel} /> : <MonthBillsList bills={mb} />}
        </>
      )}
      {c.intent === 'query_pending' && p.pending && (
        p.pending.length ? (
          <ul className="dues">
            {p.pending.map((r) => (
              <li key={r.id}>
                <div><strong>{r.name}</strong><div className="faint small">{t('This month so far {amount}', { amount: rs(r.running) })}</div></div>
                <span className="num">{rs(r.due)}</span>
                {r.waLink ? <Button asChild variant="whatsapp" size="sm"><a href={r.waLink} target="_blank" rel="noopener">{t('Remind')}</a></Button> : <span />}
              </li>
            ))}
          </ul>
        ) : <p className="muted">{t('Everyone has paid up to last month.')}</p>
      )}

      {c.intent === 'query_customers' && p.customers && p.customers.list.length > 0 && (
        <ul className="dues sales" aria-label={t('Customers')}>
          {p.customers.list
            .filter((r) => (c.filter === 'stopped' ? r.stoppedFrom : !c.slot || (r.slot === c.slot && !r.stoppedFrom)))
            .map((r) => (
              <li key={r.id}>
                <div><strong>{r.name}</strong><div className="faint small">{r.stoppedFrom ? t('Stopped since {date}', { date: fmtDate(r.stoppedFrom) }) : t('Customer since {date}', { date: fmtDate(r.since) })}</div></div>
                <span className="num">{r.stoppedFrom || r.qty == null ? '—' : `${qtyShort(r.qty)} L`}</span>
                <span className="num">{r.stoppedFrom ? t('Stopped') : r.slot ? slotLabel(r.slot) : '—'}</span>
              </li>
            ))}
        </ul>
      )}
      {c.intent === 'query_trades' && p.trades && (p.trades.sale.entries > 0 || p.trades.purchase.entries > 0) && (
        <ul className="dues sales" aria-label={t('Business')}>
          <li><strong>{t('Sold')}</strong><span className="num">{p.trades.sale.qty} L</span><span className="num">{rs(p.trades.sale.amount)}</span></li>
          <li><strong>{t('Bought')}</strong><span className="num">{p.trades.purchase.qty} L</span><span className="num">{rs(p.trades.purchase.amount)}</span></li>
        </ul>
      )}
      {['query_list', 'query_trades', 'query_briefing', 'query_help', 'query_vendor', 'query_vendors'].includes(c.intent) && p.found && p.found.length > 0 && (
        <ul className="dues sales" aria-label={c.intent === 'query_trades' ? t('Business entries') : t('Customers')}>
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
        <p className="heard-ai"><Sparkles aria-hidden="true" /><span>{t('This answer was made by the AI from your records and can be wrong. For money, check the Customers page.')}</span></p>
      )}

      {c.heardName && !c.customer && (
        <p className="muted">{t('Is “{name}” a new customer? Say: “Naya grahak {name}, 1 litre subah, rate 60”.', { name: c.heardName })}</p>
      )}

      {c.measure === 'collected' && p.sales && !c.customer && p.sales.rows.some((r) => r.received > 0) && (
        <ul className="dues sales" aria-label={t('Received from each customer')}>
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
        <ul className="dues sales" aria-label={t('By customer')}>
          {p.sales.rows.filter((r) => r.litres > 0).map((r) => (
            <li key={r.id}>
              <div><strong>{r.name}</strong><div className="faint small">{t('{n} days', { n: r.days })}{r.offDays ? `, ${t('{n} days off', { n: r.offDays })}` : ''}</div></div>
              <span className="num">{qtyShort(r.litres)} L</span>
              <span className="num">{rs(r.amount)}</span>
            </li>
          ))}
        </ul>
      )}

      {c.intent === 'query_delivery' && p.delivery && !c.customer && (
        <div style={{ marginTop: 4 }}>
          <DayGlance day={p.delivery} when={p.delivery.date === today ? t('today') : p.delivery.date === addDays(today, 1) ? t('tomorrow') : t('on {date}', { date: fmtDate(p.delivery.date) })} />
        </div>
      )}

      <div className="sheet-actions">
        {c.intent === 'query_delivery' && p.delivery && (
          <Button variant="outline" onClick={() => onOpenDelivery(p.delivery!.date)}><Truck />{t('Open the full list')}</Button>
        )}
        {c.intent === 'bill' && p.bill && !p.bill.empty && (
          <ReceiptButtons versions={p.bill.versions} customerId={p.bill.customer.id} month={p.bill.month} name={p.bill.customer.name}
            waLink={p.bill.customer.phone ? p.bill.waLink : null} receiptUrl={p.bill.receiptUrl} receiptFile={p.bill.receiptFile} />
        )}
        {mb && !sending && mb.list.some((r) => r.waLink) && (
          <Button variant="whatsapp" onClick={() => setSending(true)}><Send />{t('Send everyone their receipt')}</Button>
        )}
        <Button variant="outline" onClick={onCancel}>{p.readOnly ? t('Close') : SAVE_LABEL[c.intent] ? t('No, leave it') : t('Cancel')}</Button>
        {p.ready && p.conflicts.length > 0 && <Button variant="destructive" onClick={() => onSave(true)} disabled={saving}>{t('Save anyway')}</Button>}
        {canSave && <Button variant="success" onClick={() => onSave(false)} disabled={saving}><Check />{t(SAVE_LABEL[c.intent] || 'Yes, save it')}</Button>}
      </div>
      {canListen && !p.readOnly && (q || canSave) && (
        <div className="voice-hint"><Mic />{q ? t('You can also say the answer') : t('Say “yes” to save, “no” to cancel')}</div>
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
      {q.kind === 'place' && <Button onClick={() => locate((v) => onAnswer('place', v))}><MapPin />{t('Share the phone\'s location')}</Button>}
      {q.kind === 'select' ? (
        <select className="field" defaultValue="" onChange={(e) => e.target.value && onAnswer(q.field, e.target.value)} aria-label={q.question}>
          <option value="" disabled>{t('Pick a customer')}</option>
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
          <Button>{t('OK')}</Button>
        </form>
      )}
    </div>
  );
}
