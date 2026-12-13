// Turns a parsed command into: a read-back the family can hear, the questions
// still needed, and – only after confirmation – dated records in the shared ledger.

import { audit, tx } from './db.js';
import { finalBillDraft, finalizeBill } from './final-bill.js';
import { addDays, dateRange, eachDay, fmtDate, fmtDates, fmtMonth, fmtSpan, monthOf, parseISO, prevMonth, toISO } from './dates.js';
import { tradeQuestions, tradeReadback, tradeDetails, validateTrade } from './trade.js';
import { validateVendor, vendorIn, vendorQuestions, vendorReadback } from './vendors.js';
import { normalise as norm } from './parser.js';
import { loadCustomerContext, dayPlan, deliveredLitres, compensationChargeForRange, compensationEligible, computeLedger, rateOn } from './ledger.js';

export const fmtQty = (q) => {
  if (q == null) return 'regular quantity';
  const named = { 0.25: 'paav (0.25 L)', 0.5: 'aadha litre (0.5 L)', 0.75: 'paune litre (0.75 L)', 1.5: 'dedh litre (1.5 L)', 2.5: 'dhai litre (2.5 L)' };
  return named[q] || `${q} L`;
};
export const fmtRs = (n) => { const v = Number(n); return `₹${v.toLocaleString('en-IN', Number.isInteger(v) ? {} : { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`; };
const slotHi = (s) => (s === 'evening' ? 'shaam' : 'subah');

/* ---------------- Questions for missing details ---------------- */

export function questions(cmd, customers, today) {
  if (cmd.intent === 'add_trade') return tradeQuestions(cmd, today);
  if (cmd.intent === 'add_vendor' || cmd.intent === 'vendor_payment') return vendorQuestions(cmd);
  const qs = [];
  for (const f of cmd.missing) {
    if (f === 'customer') {
      const opts = (cmd.candidates?.length ? cmd.candidates : customers).map((c) => ({ value: c.id, label: c.name }));
      qs.push({ field: 'customer', question: cmd.several ? 'Do grahakon ke naam sune. Abhi kiske liye? Doosre ke liye alag se boliye.' : cmd.candidates?.length ? 'Kaunse customer? Naam milte-julte hain.' : cmd.heardName ? `${cmd.heardName} naam ka koi grahak nahi mila. Kis grahak ki baat hai?` : 'Kis customer ke liye?', options: opts, kind: 'select' });
    }
    if (f === 'purpose') qs.push({ field: 'purpose', question: 'Yeh extra doodh paise wala hai ya compensation (chhoote doodh ke badle)?', options: [{ value: 'paid', label: 'Paid extra' }, { value: 'compensation', label: 'Compensation' }] });
    if (f === 'mode') qs.push({ field: 'mode', question: 'Cash mein diye ya UPI se?', options: [{ value: 'cash', label: 'Cash' }, { value: 'upi', label: 'UPI' }] });
    if (f === 'duration') {
      const days = [{ value: '1', label: 'Sirf 1 din' }, { value: '3', label: '3 din' }, { value: '7', label: '7 din' }];
      if (cmd.intent === 'skip') qs.push({ field: 'duration', question: `${fmtDate(cmd.effective_from)} se kitne din doodh band rakhna hai? Ya jab tak phir na bolein?`, options: [...days, { value: 'ongoing', label: 'Jab tak phir na bolein' }] });
      else if (cmd.intent === 'slot_change') qs.push({ field: 'duration', question: `Kya ${slotHi(cmd.slot)} ki delivery hamesha ke liye hai, ya sirf kuch din?`, options: [{ value: 'ongoing', label: 'Hamesha (ongoing)' }, ...days] });
      else qs.push({ field: 'duration', question: `Kya ${fmtQty(cmd.qty)} hamesha ke liye hai, ya sirf kuch din?`, options: [{ value: 'ongoing', label: 'Hamesha (ongoing)' }, ...days] });
    }
    if (f === 'start_date') qs.push({ field: 'start_date', question: cmd.intent === 'add_customer' ? 'Roz ka doodh kis tareekh se shuru karna hai?' : `${cmd.days} din kab se shuru?`, options: [{ value: today, label: `Aaj (${fmtDate(today)})` }, { value: addDays(today, 1), label: `Kal (${fmtDate(addDays(today, 1))})` }], kind: 'date' });
    if (f === 'dates') qs.push({ field: 'dates', question: 'Kis tareekh ke liye?', options: [{ value: today, label: `Aaj (${fmtDate(today)})` }, { value: addDays(today, 1), label: `Kal (${fmtDate(addDays(today, 1))})` }], kind: 'date' });
    if (f === 'effective_from') qs.push({ field: 'effective_from', question: 'Naya rate kab se lagega?', options: [{ value: addDays(today, 1), label: `Kal se (${fmtDate(addDays(today, 1))})` }, { value: `${monthOf(addDays(`${monthOf(today)}-28`, 5))}-01`, label: 'Agle mahine ki 1 tareekh se' }], kind: 'date' });
    if (f === 'amount') qs.push({ field: 'amount', question: 'Kitne rupaye mile?', options: [], kind: 'number' });
    if (f === 'rate') qs.push({ field: 'rate', question: 'Rate kitna per litre?', options: [], kind: 'number' });
    if (f === 'qty') qs.push({ field: 'qty', question: 'Roz kitna doodh?', options: [0.25, 0.5, 1, 1.5, 2].map((v) => ({ value: v, label: fmtQty(v) })) });
    if (f === 'slot') qs.push({ field: 'slot', question: 'Subah ya shaam?', options: [{ value: 'morning', label: 'Subah' }, { value: 'evening', label: 'Shaam' }] });
    if (f === 'name') qs.push({ field: 'name', question: cmd.intent === 'update_customer' ? 'Naya naam kya likhein?' : 'Customer ka naam?', options: [], kind: 'text' });
    if (f === 'phone') qs.push({ field: 'phone', question: 'Naya phone number boliye (10 ank).', options: [], kind: 'text' });
  }
  if (cmd.confirmPaav && !cmd.missing.includes('qty')) {
    qs.push({ field: 'qty', question: 'Paav matlab 0.25 litre (250 ml) — sahi?', options: [{ value: 0.25, label: 'Haan, 0.25 L' }, { value: 0.5, label: 'Nahi, 0.5 L' }], soft: true });
  }
  return qs;
}

// Apply an answer from the UI back onto the command.
export function applyAnswer(cmd, field, value, customers, today) {
  const c = { ...cmd, missing: cmd.missing.filter((m) => m !== field) };
  if (field === 'customer') { const cu = customers.find((x) => String(x.id) === String(value)); c.customer = cu ? { id: cu.id, name: cu.name } : null; c.candidates = []; }
  else if (field === 'duration') {
    const n = Number(value);
    if (value !== 'ongoing' && !(Number.isInteger(n) && n >= 1 && n <= 62)) return { ...cmd };
    const from = c.effective_from || today;
    if (c.intent === 'skip') {
      // Until told otherwise: a stop with no end, taken back with "phir se shuru karo".
      if (value === 'ongoing') { c.intent = 'stop'; c.from = from; c.leaving = false; delete c.dates; delete c.effective_from; }
      else { c.dates = dateRange(from, n); delete c.effective_from; }
    } else if (c.intent === 'slot_change' || c.intent === 'ongoing_slot') {
      if (value === 'ongoing') c.intent = 'ongoing_slot';
      else { c.intent = 'slot_change'; c.dates = dateRange(from, n); delete c.effective_from; }
    } else if (value === 'ongoing') { c.intent = 'ongoing_qty'; }
    else { c.intent = 'temp_qty'; c.dates = dateRange(from, n); }
  } else if (field === 'phone') {
    const digits = String(value ?? '').replace(/\D/g, '').replace(/^(91|0)(?=\d{10}$)/, '');
    if (!/^\d{10}$/.test(digits)) return { ...cmd };
    c.phone = digits;
  } else if (field === 'start_date') {
    if (!isRealDate(value)) return { ...cmd };
    if (c.intent === 'add_customer') c.start_date = value;
    else c.dates = dateRange(value, c.days || 1);
  }
  else if (field === 'dates') { c.dates = [value]; }
  else if (field === 'qty' || field === 'rate' || field === 'amount') {
    const n = Number(value);
    if (!Number.isFinite(n) || n <= 0) return { ...cmd }; // not a usable number: the question stays open
    c[field] = n;
    if (field === 'qty') c.confirmPaav = false;
  }
  else c[field] = value;
  return c;
}

/* ---------------- Read-back (spoken + shown) ---------------- */

const less = (cmd) => (cmd.baseQty != null && cmd.qty != null ? ` (regular ${fmtQty(cmd.baseQty)} se ${fmtQty(round3(cmd.baseQty - cmd.qty))} kam)` : '');

// Recorded stops that "skip hata do" / "phir se shuru karo" would take back.
function resumeTargets(db, cmd) {
  const rows = db.prepare("SELECT id, date, recorded_by FROM events WHERE customer_id=? AND type='skip' AND status='confirmed' ORDER BY date").all(cmd.customer.id);
  return cmd.dates?.length ? rows.filter((r) => cmd.dates.includes(r.date)) : rows.filter((r) => r.date >= cmd.from);
}

/* ---------------- Records a voice edit touches ---------------- */

// Every save notes what it created ("undo") and what it cancelled ("restore"), so it can be taken back later.
const TABLES = ['events', 'payments', 'schedules', 'rates', 'trades', 'vendor_payments'];
const emptySet = () => ({ events: [], payments: [], schedules: [], rates: [], trades: [], vendor_payments: [], customers: [], vendors: [] });
const setSize = (set) => (set ? Object.values(set).reduce((n, ids) => n + (ids?.length || 0), 0) : 0);
const parseDetail = (row) => { try { return JSON.parse(row.detail || '{}') || {}; } catch { return {}; } };
const ordinal = (n) => `${n} ${n === 1 ? 'entry' : 'entries'}`;

// The other records saved by the same sentence: "agle 3 din aadha litre extra" is three rows, cancelled together.
function sameSave(db, table, id) {
  const rows = db.prepare("SELECT detail FROM audit WHERE detail LIKE '%\"undo\"%' ORDER BY id DESC LIMIT 2000").all();
  for (const r of rows) {
    const ids = parseDetail(r).undo?.[table];
    if (Array.isArray(ids) && ids.includes(id)) return ids;
  }
  return [id];
}

// The first schedule and rate a customer started with: never cancelled, a customer always needs one.
const firstRow = (db, table, cid) => db.prepare(`SELECT id FROM ${table} WHERE customer_id=? AND status='confirmed' ORDER BY effective_from, id LIMIT 1`).get(cid)?.id;
const EV_LABEL = {
  skip: () => 'doodh band',
  extra: (e) => `${fmtQty(e.qty)} extra (${e.purpose === 'compensation' ? 'compensation' : 'paid'})`,
  temp_qty: (e) => `${fmtQty(e.qty)} dena`,
  slot_change: (e) => `${slotHi(e.slot)} ko delivery`,
  not_received: () => 'doodh nahi mila',
};
const payLine = (r) => `${fmtDate(r.date)} ka ${fmtRs(r.amount)} ${r.mode === 'upi' ? 'UPI' : 'cash'} payment`;

// Plain words for a set of records, for the read-back: "29 Nov – 1 Dec 0.5 L extra (paid)", "28 Nov ka ₹300 UPI payment".
export function describeSet(db, set) {
  const lines = [];
  const groups = new Map();
  for (const id of set.events || []) {
    const e = db.prepare('SELECT * FROM events WHERE id=?').get(id);
    if (!e) continue;
    const key = `${e.type}|${e.qty}|${e.slot}|${e.purpose}`;
    if (!groups.has(key)) groups.set(key, { e, dates: [] });
    groups.get(key).dates.push(e.date);
  }
  for (const { e, dates } of groups.values()) lines.push(`${fmtDates([...new Set(dates)].sort())}: ${(EV_LABEL[e.type] || (() => e.type))(e)}`);
  for (const id of set.payments || []) { const r = db.prepare('SELECT * FROM payments WHERE id=?').get(id); if (r) lines.push(payLine(r)); }
  for (const id of set.schedules || []) {
    const r = db.prepare('SELECT * FROM schedules WHERE id=?').get(id);
    if (r) lines.push(r.qty > 0 ? `${fmtDate(r.effective_from)} se roz ${fmtQty(r.qty)} ${slotHi(r.slot)}` : `${fmtDate(r.effective_from)} se doodh band`);
  }
  for (const id of set.rates || []) { const r = db.prepare('SELECT * FROM rates WHERE id=?').get(id); if (r) lines.push(`${fmtDate(r.effective_from)} se rate ${fmtRs(r.rate)}/litre`); }
  for (const id of set.customers || []) { const r = db.prepare('SELECT name FROM customers WHERE id=?').get(id); if (r) lines.push(`naya grahak ${r.name}`); }
  for (const id of set.vendors || []) { const r = db.prepare('SELECT name FROM vendors WHERE id=?').get(id); if (r) lines.push(`naya vendor ${r.name}`); }
  for (const id of set.vendor_payments || []) {
    const r = db.prepare('SELECT p.*, v.name FROM vendor_payments p JOIN vendors v ON v.id = p.vendor_id WHERE p.id=?').get(id);
    if (r) lines.push(`vendor ${r.name} ${r.direction === 'out' ? 'ko' : 'se'} ${fmtRs(r.amount)} ${r.direction === 'out' ? 'diye' : 'aaye'}`);
  }
  for (const id of set.trades || []) {
    const r = db.prepare('SELECT * FROM trades WHERE id=?').get(id);
    if (r) lines.push(`vyapar ki entry: ${r.party} ${r.direction === 'purchase' ? 'se' : 'ko'} ${r.qty} litre, ${fmtRs(r.amount)}`);
  }
  return lines;
}

// What "Ramesh ka 500 wala payment cancel karo" / "kal wala extra hata do" points at. With a day said:
// everything of that kind on that day ("kal" is tried as tomorrow, then as yesterday). Without: the latest save.
function cancelTargets(db, cmd) {
  const cid = cmd.customer.id;
  const set = emptySet();
  const anyDate = Boolean(cmd.dates?.length || cmd.pastDates?.length);
  const onDays = (rows, key) => {
    for (const ds of [cmd.dates, cmd.pastDates]) if (ds?.length) { const hit = rows.filter((r) => ds.includes(r[key])); if (hit.length) return hit; }
    return [];
  };
  const events = (types) => db.prepare(`SELECT * FROM events WHERE customer_id=? AND status='confirmed' AND type IN (${types.map(() => '?').join(',')}) ORDER BY id DESC`).all(cid, ...types);
  // Latest event of these kinds, with the rows saved alongside it.
  const latestEvents = (rows) => {
    if (!rows.length) return [];
    const group = new Set(sameSave(db, 'events', rows[0].id));
    return rows.filter((r) => group.has(r.id) && r.type === rows[0].type);
  };
  const laterRows = (table) => {
    const first = firstRow(db, table, cid);
    return db.prepare(`SELECT * FROM ${table} WHERE customer_id=? AND status='confirmed' AND id != ? ORDER BY id DESC`).all(cid, first ?? -1);
  };
  const newest = (a, b) => (!a ? 'b' : !b ? 'a' : String(a.created_at) > String(b.created_at) || (a.created_at === b.created_at && a.id > b.id) ? 'a' : 'b');

  switch (cmd.target) {
    case 'payment': {
      let rows = db.prepare("SELECT * FROM payments WHERE customer_id=? AND status='confirmed' ORDER BY id DESC").all(cid);
      if (cmd.amount != null) rows = rows.filter((r) => r.amount === cmd.amount);
      if (cmd.mode) rows = rows.filter((r) => r.mode === cmd.mode);
      const hit = anyDate ? onDays(rows, 'date').slice(0, 1) : rows.slice(0, 1);
      set.payments = hit.map((r) => r.id);
      break;
    }
    case 'extra': case 'not_received': {
      let rows = events([cmd.target]);
      if (cmd.qty != null) rows = rows.filter((r) => r.qty === cmd.qty);
      set.events = (anyDate ? onDays(rows, 'date') : latestEvents(rows)).map((r) => r.id);
      break;
    }
    case 'qty': case 'slot': {
      const type = cmd.target === 'qty' ? 'temp_qty' : 'slot_change';
      let rows = events([type]);
      let sch = laterRows('schedules').filter((r) => r.qty > 0);
      if (cmd.target === 'qty' && cmd.qty != null) { rows = rows.filter((r) => r.qty === cmd.qty); sch = sch.filter((r) => r.qty === cmd.qty); }
      if (cmd.target === 'slot') {
        // A schedule row is a timing change only if the timing differs from the row before it.
        const all = db.prepare("SELECT * FROM schedules WHERE customer_id=? AND status='confirmed' ORDER BY effective_from, id").all(cid);
        sch = sch.filter((r) => { const prev = all.filter((x) => x.effective_from < r.effective_from || (x.effective_from === r.effective_from && x.id < r.id)).at(-1); return prev && prev.slot !== r.slot; });
        if (cmd.slot) { rows = rows.filter((r) => r.slot === cmd.slot); sch = sch.filter((r) => r.slot === cmd.slot); }
      }
      if (anyDate) {
        set.events = onDays(rows, 'date').map((r) => r.id);
        set.schedules = onDays(sch, 'effective_from').map((r) => r.id);
      } else if (newest(rows[0], sch[0]) === 'a') set.events = latestEvents(rows).map((r) => r.id);
      else if (sch[0]) set.schedules = [sch[0].id];
      break;
    }
    case 'rate': {
      let rows = laterRows('rates');
      if (cmd.amount != null) rows = rows.filter((r) => r.rate === cmd.amount);
      set.rates = (anyDate ? onDays(rows, 'effective_from') : rows).slice(0, 1).map((r) => r.id);
      break;
    }
    case 'any': {
      set.events = onDays(db.prepare("SELECT * FROM events WHERE customer_id=? AND status='confirmed' ORDER BY id DESC").all(cid), 'date').map((r) => r.id);
      const pays = db.prepare("SELECT * FROM payments WHERE customer_id=? AND status='confirmed' ORDER BY id DESC").all(cid);
      set.payments = (cmd.pastDates || []).length ? pays.filter((r) => cmd.pastDates.includes(r.date)).map((r) => r.id) : [];
      break;
    }
    default:
  }
  return set;
}

// The latest save that can still be taken back: by this person, or for this customer if one was named.
export function lastSave(db, { actor, customerId }) {
  const rows = customerId
    ? db.prepare("SELECT * FROM audit WHERE undone=0 AND customer_id=? AND action != 'undo' ORDER BY id DESC LIMIT 60").all(customerId)
    : db.prepare("SELECT * FROM audit WHERE undone=0 AND actor IS ? AND action != 'undo' ORDER BY id DESC LIMIT 60").all(actor ?? null);
  for (const row of rows) {
    const d = parseDetail(row);
    const live = { ...emptySet(), ...(d.undo || {}) };
    const dead = { ...emptySet(), ...(d.restore || {}) };
    const stillOn = TABLES.some((t) => live[t].some((id) => db.prepare(`SELECT 1 FROM ${t} WHERE id=? AND status='confirmed'`).get(id)))
      || live.customers.some((id) => db.prepare('SELECT 1 FROM customers WHERE id=? AND active=1').get(id))
      || live.vendors.some((id) => db.prepare('SELECT 1 FROM vendors WHERE id=? AND active=1').get(id));
    const stillOff = TABLES.some((t) => dead[t].some((id) => db.prepare(`SELECT 1 FROM ${t} WHERE id=? AND status='voided'`).get(id)));
    const fieldsLive = d.fields && row.customer_id && Object.entries(d.fields).some(([k, [, now]]) => db.prepare(`SELECT ${k === 'name' ? 'name' : 'phone'} v FROM customers WHERE id=?`).get(row.customer_id)?.v === now);
    if (stillOn || stillOff || fieldsLive) return { row, detail: d };
  }
  return null;
}

// What taking back a save does, in plain words: records that go, records that come back, a name or phone set back.
function undoSummary(db, row, d) {
  const cut = describeSet(db, { ...emptySet(), ...(d.undo || {}) });
  const back = describeSet(db, { ...emptySet(), ...(d.restore || {}) });
  const fields = Object.entries(d.fields || {}).map(([k, [before]]) => `${k === 'phone' ? 'phone' : 'naam'} phir se ${before || '(khaali)'}`);
  const who = row.customer_id ? db.prepare('SELECT name FROM customers WHERE id=?').get(row.customer_id)?.name : null;
  const parts = [...cut.map((l) => `${l} hatega`), ...back.map((l) => `${l} wapas aayega`), ...fields];
  return { who, cut, back, fields, sentence: `${who ? `${who}: ` : ''}${parts.join('; ') || d.text || row.action}` };
}

// The customer's schedule on a day: qty 0 means they have stopped taking milk from that row's date.
function scheduleOn(db, cid, date) {
  return db.prepare("SELECT * FROM schedules WHERE customer_id=? AND status='confirmed' AND effective_from<=? ORDER BY effective_from DESC, id DESC LIMIT 1").get(cid, date) || null;
}
export function stoppedOn(db, cid, date) {
  const s = scheduleOn(db, cid, date);
  return s && s.qty === 0 ? s : null;
}
// A stop recorded for a later day: "1 December se band".
const stopAhead = (db, cid, date) => db.prepare("SELECT * FROM schedules WHERE customer_id=? AND status='confirmed' AND qty=0 AND effective_from>? ORDER BY effective_from LIMIT 1").get(cid, date) || null;

export function readback(cmd) {
  const who = cmd.customer?.name || '—';
  const d = cmd.dates?.length ? fmtDates(cmd.dates) : '';
  switch (cmd.intent) {
    case 'skip':
      if (!cmd.dates?.length && cmd.effective_from) return `${who}: ${fmtDate(cmd.effective_from)} se doodh band.`;
      return `${who}: ${d} ko doodh band (${cmd.dates?.length || 0} din). Bill mein in dinon ka credit milega.`;
    case 'extra': {
      const p = cmd.purpose === 'compensation' ? 'compensation (pichhle chhoote doodh ke badle, alag charge nahi)' : cmd.purpose === 'paid' ? 'paid extra (bill mein judega)' : 'purpose abhi pata nahi';
      return `${who}: ${d} ko ${fmtQty(cmd.qty)} extra ${cmd.delivered ? 'diya gaya' : 'dena hai'} — ${p}.`;
    }
    case 'temp_qty': return `${who}: ${d} ko ${cmd.dates?.length > 1 ? 'roz ' : ''}${fmtQty(cmd.qty)}${less(cmd)} dena hai. Uske baad regular quantity.`;
    case 'ongoing_qty': return `${who}: ${fmtDate(cmd.effective_from)} se roz ${fmtQty(cmd.qty)}${less(cmd)} (naya regular). Pichhla hisaab nahi badlega.`;
    case 'resume': return `${who}: ${cmd.dates?.length ? `${fmtDates(cmd.dates)} ka` : `${fmtDate(cmd.from)} se aage ke`} skip hatenge, doodh phir se jayega.`;
    case 'qty_change': return `${who}: ${fmtDate(cmd.effective_from)} se ${fmtQty(cmd.qty)}. Kitne din ke liye?`;
    case 'slot_change':
      if (!cmd.dates?.length && cmd.effective_from) return `${who}: ${fmtDate(cmd.effective_from)} se doodh ${slotHi(cmd.slot)} ko.`;
      return `${who}: ${d} ko doodh ${slotHi(cmd.slot)} ko dena hai (sirf in dinon ke liye).`;
    case 'ongoing_slot': return `${who}: ${fmtDate(cmd.effective_from)} se roz ${slotHi(cmd.slot)} ko delivery.`;
    case 'rate': return `${cmd.all ? 'Common rate wale sab customers' : who}: ${fmtDate(cmd.effective_from || '')} se rate ${fmtRs(cmd.rate)}/litre. Pehle ki tareekhon par purana rate hi lagega.`;
    case 'not_received': return `${who}: ${d} ka doodh nahi mila — ${cmd.qty ? fmtQty(cmd.qty) : 'us din ki quantity'} ka charge nahi lagega (family approval ke baad).`;
    case 'payment': return `${who} se ${cmd.amount != null ? fmtRs(cmd.amount) : 'payment'}${cmd.mode === 'upi' ? ' UPI' : cmd.mode === 'cash' ? ' cash' : ''} mila, ${fmtDate(cmd.date)} ko.${cmd.full && cmd.amount != null ? ' Poora baaki chuk gaya, hisaab clear.' : ''}`;
    case 'query_customers': return 'Grahakon ki list dekh rahe hain.';
    case 'query_list': return 'Grahakon ki list mein dekh rahe hain.';
    case 'add_trade': return tradeReadback(cmd) + (cmd.newVendor ? ` ${cmd.party} vendor list mein bhi jud jayega.` : '');
    case 'add_vendor': case 'vendor_payment': return vendorReadback(cmd);
    case 'query_vendor': case 'query_vendors': return 'Vendors ka hisaab dekh rahe hain.';
    case 'query_trades': return 'Vyapar ka hisaab dekh rahe hain.';
    case 'ask_ai': return cmd.answer || '';
    case 'add_customer': {
      const parts = [cmd.qty ? `roz ${fmtQty(cmd.qty)}${cmd.slot ? ` ${slotHi(cmd.slot)}` : ''}` : cmd.slot ? slotHi(cmd.slot) : null,
        cmd.rate ? `rate ${fmtRs(cmd.rate)}/litre` : null, cmd.phone ? `phone ${cmd.phone}` : null, cmd.start_date ? `${fmtDate(cmd.start_date)} ${cmd.start_date.slice(0, 4)} se` : null].filter(Boolean);
      return `Naya grahak ${cmd.name || ''}: ${parts.join(', ')}.`.replace(/ {2,}/g, ' ');
    }
    case 'bill': return `${who} ka ${fmtMonth(cmd.month)} ka bill (parchi) bana rahe hain.`;
    case 'finalize_bill': return 'Ek grahak ka mahine ka bill final karna hai.';
    case 'bill_all': return `Sab grahakon ka ${fmtMonth(cmd.month)} ka hisaab bana rahe hain.`;
    case 'query_pending': return 'Kiska payment baaki hai, dekh rahe hain.';
    case 'query_delivery': return cmd.from ? `${fmtSpan(cmd.from, cmd.to)} ka doodh jod rahe hain.` : `${fmtDate(cmd.date)} ki delivery dekh rahe hain.`;
    case 'cancel': return `${who}: yeh cancel hoga — ${(cmd.lines || []).join('; ') || '—'}. Record mitega nahi, "cancelled" likha rahega.`;
    case 'undo_last': return cmd.saveId ? `${cmd.lastBy ? `${cmd.lastBy} ki ` : ''}aakhri entry wapas hogi. ${cmd.lastText}.` : 'Aakhri entry dekh rahe hain.';
    case 'stop': return `${who}: ${fmtDate(cmd.from)} se doodh band, jab tak phir shuru na karein.${cmd.leaving ? ' Grahak list mein "band" dikhega, hisaab aur purana record rahega.' : ''}`;
    case 'restart': return `${who}: ${fmtDate(cmd.from)} se phir roz ${fmtQty(cmd.qty)} ${cmd.slot ? slotHi(cmd.slot) : ''}. Band wale dinon ka paisa nahi lagega.`;
    case 'update_customer': return cmd.field === 'phone' ? `${who} ka phone number ${cmd.phone || '—'} likh dein?${cmd.oldValue ? ` (Pehle ${cmd.oldValue} tha.)` : ''}` : `${who} ka naam badal kar ${cmd.name || '—'} kar dein?`;
    case 'fix_payment': return `${who}: ${(cmd.lines || []).join('; ') || 'payment'} — ${cmd.amount != null ? `${fmtRs(cmd.amount)} ` : ''}${cmd.mode ? `${cmd.mode === 'upi' ? 'UPI' : 'cash'} ` : ''}kar dein. Purana record "cancelled" likha rahega.`;
    case 'query_customer': return cmd.answer || `${who} ki jaankari dekh rahe hain.`;
    default: return 'Samajh nahi aaya. Customer ka naam, tareekh aur kya karna hai — dobara boliye.';
  }
}

/* ---------------- Safety checks before saving ---------------- */

function excessMissingMilk(db, cmd) {
  if (cmd.qty == null) return null;
  const ctx = loadCustomerContext(db, cmd.customer.id);
  if (!ctx) return null;
  for (const date of cmd.dates) {
    const qty = dayPlan(ctx, date)?.qty ?? 0;
    if (cmd.qty > qty) {
      const message = `${fmtDate(date)} ko ${cmd.customer.name} ki regular delivery ${fmtQty(qty)} thi.`;
      return { qty, message };
    }
  }
  return null;
}

function checks(db, cmd, today) {
  const warnings = [];
  const conflicts = [];
  if (cmd.intent === 'add_customer' && cmd.name) {
    // Two customers with one name make every later "Ramu ko ..." ambiguous: say so before adding.
    const first = String(cmd.name).trim().split(/\s+/)[0].toLowerCase();
    const same = db.prepare('SELECT name FROM customers WHERE active = 1').all()
      .filter((c) => c.name.toLowerCase() === String(cmd.name).trim().toLowerCase() || c.name.toLowerCase().split(/\s+/)[0] === first);
    if (same.length) conflicts.push({ message: `${same.map((c) => c.name).join(', ')} naam ka grahak pehle se hai. Kya yeh koi naya grahak hai? Pehchaan ke liye poora naam boliye, jaise "${cmd.name} Yadav".` });
  }
  if (!cmd.customer?.id) return { warnings, conflicts };
  const ctx = loadCustomerContext(db, cmd.customer.id);
  const evs = (date) => ctx.byDate.get(date) || [];

  if (cmd.intent === 'skip') {
    for (const d of cmd.dates) {
      const p = dayPlan(ctx, d);
      if (!p || p.qty <= 0) warnings.push(`${fmtDate(d)} ko waise bhi delivery nahi thi.`);
      if (evs(d).some((e) => e.type === 'skip')) warnings.push(`${fmtDate(d)} pehle se skip hai.`);
      const ex = evs(d).find((e) => e.type === 'extra' || e.type === 'temp_qty');
      if (ex) conflicts.push({ date: d, existing: ex, message: `${fmtDate(d)} ke liye pehle se ${ex.type === 'extra' ? 'extra' : 'quantity change'} (${fmtQty(ex.qty)}) record hai — "${ex.source_text || ''}" (${ex.recorded_by || '?'}). Dono mein se kaunsa sahi hai?` });
    }
  }
  if (cmd.intent === 'extra' || cmd.intent === 'temp_qty') {
    for (const d of cmd.dates || []) {
      const sk = evs(d).find((e) => e.type === 'skip');
      if (sk) conflicts.push({ date: d, existing: sk, message: `${fmtDate(d)} ko skip record hai ("${sk.source_text || ''}", ${sk.recorded_by || '?'}). Phir bhi doodh dena hai?` });
    }
  }
  if (cmd.intent === 'extra' && cmd.purpose === 'compensation') {
    const d = cmd.dates[0];
    const eligible = compensationEligible(ctx, d);
    if (eligible <= 0) conflicts.push({ date: d, message: `${cmd.customer.name} ka koi chhoota (skip) doodh baaki nahi hai jiske badle compensation ho. Isko paid extra maanein?`, suggest: { purpose: 'paid' } });
    else if (cmd.qty > eligible) conflicts.push({ date: d, message: `Sirf ${eligible} L compensation baaki hai, aap ${cmd.qty} L likh rahe hain. Baaki ${(cmd.qty - eligible).toFixed(2)} L ka kya?` });
    else warnings.push(`Compensation ke baad ${(eligible - cmd.qty).toFixed(2)} L chhoota doodh aur bacha rahega.`);
  }
  if (cmd.intent === 'payment') {
    const dup = db.prepare("SELECT * FROM payments WHERE customer_id=? AND amount=? AND status='confirmed' AND date BETWEEN ? AND ?")
      .get(cmd.customer.id, cmd.amount, addDays(cmd.date, -3), addDays(cmd.date, 3));
    if (dup) conflicts.push({ message: `${fmtRs(dup.amount)} ka payment ${fmtDate(dup.date)} ko pehle se record hai (${dup.mode}, ${dup.recorded_by || '?'}). Kya yeh doosra payment hai?`, existing: dup });
  }
  if (cmd.intent === 'resume') {
    const rows = resumeTargets(db, cmd);
    if (rows.length) warnings.push(`${fmtDates(rows.map((r) => r.date))} ke ${rows.length} skip hatenge (${[...new Set(rows.map((r) => r.recorded_by || '?'))].join(', ')} ne darj kiye the).`);
  }
  if (cmd.intent === 'rate' && cmd.effective_from && cmd.effective_from < today) {
    warnings.push('Yeh rate pichhli tareekh se lag raha hai — us din ke baad ke bill badal jayenge.');
  }
  if (cmd.intent === 'stop') {
    const { closing } = computeLedger(ctx, today);
    if (closing > 0.5) warnings.push(`${cmd.customer.name} ka ${fmtRs(closing)} abhi baaki hai. Wo bill mein rahega, payment aate rahenge.`);
    const n = setSize(stopPlan(db, cmd));
    if (n) warnings.push(`${fmtDate(cmd.from)} se aage ki ${ordinal(n)} (extra, skip, badlav) bhi cancel ${n === 1 ? 'hogi' : 'hongi'}.`);
  }
  if (cmd.intent === 'cancel' && cmd.target === 'payment' && setSize(cmd.targets)) warnings.push('Yeh rakam bill mein phir se baaki dikhegi.');
  if (cmd.intent === 'not_received') {
    for (const d of cmd.dates) {
      const p = dayPlan(ctx, d);
      if (!p || p.qty <= 0 || p.skip) warnings.push(`${fmtDate(d)} ko delivery thi hi nahi.`);
    }
  }
  return { warnings, conflicts };
}

// Answers to questions: shown and spoken straight away, nothing to save.
export const READ_ONLY = new Set(['bill', 'bill_all', 'query_pending', 'query_delivery', 'query_customer', 'query_customers', 'query_list', 'query_trades', 'query_vendor', 'query_vendors', 'ask_ai']);

export const CAUTION = 'Dhyan dijiye, poori baat samajh nahi aayi. Sirf itna likha jayega: ';

// Spoken, not only shown: the person may not be looking at the screen.
export function preview(...args) {
  const p = previewOf(...args);
  return p.command.unsure && p.ready && !p.readOnly ? { ...p, readback: CAUTION + p.readback } : p;
}

function previewOf(db, cmd, customers, today, opts = {}) {
  cmd = resolve(db, cmd, today, opts);
  const qs = questions(cmd, customers, today);
  const ready = cmd.intent !== 'unknown' && cmd.missing.length === 0;
  // Nothing to change: say so, and there is nothing to confirm.
  const info = (say) => ({ command: cmd, readback: say, questions: [], ready: false, warnings: [], conflicts: [], readOnly: true });
  const name = cmd.customer?.name;
  if (ready && cmd.intent === 'not_received') {
    const limit = excessMissingMilk(db, cmd);
    if (limit) {
      if (!limit.qty) return info(limit.message);
      const question = `${limit.message} Ismein se kitna doodh nahi mila?`;
      return { command: { ...cmd, qty: null, missing: ['qty'] }, readback: question, ready: false, readOnly: false,
        questions: [{ field: 'qty', question, kind: 'number', options: [{ value: limit.qty, label: fmtQty(limit.qty) }] }], warnings: [], conflicts: [] };
    }
  }
  if (ready && cmd.intent === 'finalize_bill') {
    const draft = finalBillDraft(db, cmd.customer?.id, cmd.month, today);
    if (draft.error) return info(draft.error);
    const st = draft.statement;
    const balance = st.closing < 0 ? `${fmtRs(-st.closing)} advance` : `${fmtRs(st.closing)} baaki`;
    const say = `${draft.name} ka ${fmtMonth(st.month)} ka bill final hoga. ${st.litresDelivered} litre, ${fmtRs(st.monthCharges)} ka doodh, ${fmtRs(st.totals.payments)} payment aur ${balance}.`;
    return { command: { ...cmd, billToken: draft.token }, readback: say, questions: [], ready: true, warnings: [], conflicts: [], readOnly: false };
  }
  if (ready && cmd.intent === 'resume' && !resumeTargets(db, cmd).length) {
    const when = cmd.dates?.length ? `${fmtDates(cmd.dates)} ka` : `${fmtDate(cmd.from)} se aage ka`;
    return info(`${name} ka ${when} koi skip record nahi hai. Doodh waise bhi jayega.`);
  }
  if (ready && (cmd.intent === 'cancel' || cmd.intent === 'fix_payment') && !setSize(cmd.targets)) return info(notFound(cmd));
  if (ready && cmd.intent === 'undo_last' && !cmd.saveId) return info(cmd.customer ? `${name} ki koi entry nahi mili jo wapas li ja sake.` : 'Aapki koi entry nahi mili jo wapas li ja sake. Kiski entry hai, naam ke saath boliye.');
  if (ready && cmd.intent === 'stop' && cmd.alreadyFrom) return info(`${name} ka doodh ${fmtDate(cmd.alreadyFrom)} se pehle se band hai. Phir shuru karne ke liye "${name.split(' ')[0]} ko wapas jodo" boliye.`);
  if (ready && cmd.intent === 'restart' && !cmd.stopFrom) return info(`${name} ka doodh band nahi hai, roz jaata hai.`);
  if (ready && cmd.intent === 'update_customer' && cmd.oldValue != null && cmd.oldValue === (cmd.field === 'phone' ? cmd.phone : cmd.name)) return info(`${name} ka ${cmd.field === 'phone' ? 'phone number' : 'naam'} pehle se yahi hai.`);
  // "Clear kar do" for someone who owes nothing: there is no payment to write.
  if (cmd.intent === 'payment' && cmd.full && cmd.customer && cmd.amount == null && cmd.due != null) {
    return info(cmd.due < -0.5 ? `${name} ka hisaab pehle se clear hai, ${fmtRs(-cmd.due)} advance jama hai.` : `${name} ka hisaab pehle se clear hai, kuch baaki nahi.`);
  }
  const { warnings, conflicts } = ready ? checks(db, cmd, today) : { warnings: [], conflicts: [] };
  if (cmd.intent === 'add_trade' && cmd.party) {
    // Linked to the vendor of that name; a new name becomes a new vendor when it is saved.
    const vendors = db.prepare('SELECT id, name FROM vendors WHERE active=1').all();
    const v = vendorIn(norm(cmd.party).sk, vendors);
    cmd = { ...cmd, vendorId: v?.id ?? null, party: v?.name ?? cmd.party, newVendor: !v };
  }
  if (cmd.intent === 'add_trade') {
    const same = ready && db.prepare("SELECT 1 FROM trades WHERE status='confirmed' AND date=? AND direction=? AND lower(party)=lower(?) AND qty=? AND amount=?").get(cmd.date, cmd.direction, cmd.party, cmd.qty, cmd.amount);
    if (same) warnings.push('Aisi hi entry is tareekh ko pehle se likhi hai.');
    return { command: cmd, readback: ready ? readback(cmd) : qs[0]?.question || readback(cmd), questions: qs, ready, warnings, conflicts, readOnly: false, details: tradeDetails(cmd) };
  }
  return { command: cmd, readback: readback(cmd), questions: qs, ready, warnings, conflicts, readOnly: READ_ONLY.has(cmd.intent) };
}

function notFound(cmd) {
  const n = cmd.customer?.name || '';
  const days = cmd.dates?.length ? `${fmtDates(cmd.dates)} ka ` : '';
  switch (cmd.intent === 'fix_payment' ? 'payment' : cmd.target) {
    case 'payment': {
      const amt = cmd.intent === 'fix_payment' ? cmd.fromAmount : cmd.amount;
      const mode = cmd.intent === 'fix_payment' ? cmd.fromMode : cmd.mode;
      return `${n} ka ${cmd.pastDates?.length ? `${fmtDates(cmd.pastDates)} ka ` : ''}${amt != null ? `${fmtRs(amt)} ka ` : ''}${mode ? `${mode === 'upi' ? 'UPI' : 'cash'} ` : ''}koi payment record nahi mila.`;
    }
    case 'extra': return `${n} ka ${days}koi extra doodh record nahi hai${cmd.qty ? ` (${fmtQty(cmd.qty)})` : ''}.`;
    case 'not_received': return `${n} ka ${days}koi "doodh nahi mila" record nahi hai.`;
    case 'qty': return `${n} ki ${days}koi badli hui quantity nahi mili${cmd.qty ? ` (${fmtQty(cmd.qty)})` : ''}. Regular quantity waise hi hai.`;
    case 'slot': return `${n} ka ${days}koi badla hua samay nahi mila${cmd.slot ? ` (${slotHi(cmd.slot)})` : ''}.`;
    case 'rate': return `${n} ka koi naya rate nahi mila${cmd.amount ? ` (${fmtRs(cmd.amount)})` : ''}. Shuru ka rate cancel nahi hota, naya rate boliye.`;
    default: return `${n} ki ${days}koi entry nahi mili.`;
  }
}

// Work out what the server knows and the sentence did not say, before the read-back.
function resolve(db, cmd, today, { actor } = {}) {
  // "aadha litre kam": the customer's usual quantity on that day, less the amount said.
  if (cmd.qtyDelta && cmd.qty == null && cmd.customer?.id) {
    const ctx = loadCustomerContext(db, cmd.customer.id);
    const base = ctx && dayPlan(ctx, cmd.dates?.[0] || cmd.effective_from || today)?.regularQty;
    const q = base != null ? round3(base + cmd.qtyDelta) : 0;
    if (q > 0) return { ...cmd, qty: q, baseQty: base, missing: cmd.missing.filter((m) => m !== 'qty') };
  }
  const cid = cmd.customer?.id;
  if (cmd.intent === 'undo_last') {
    // A name narrows it to that customer's last entry; otherwise it is the speaker's own last save.
    const last = lastSave(db, { actor, customerId: cid });
    if (!last) return { ...cmd, saveId: null, lines: [] };
    const u = undoSummary(db, last.row, last.detail);
    return { ...cmd, saveId: last.row.id, lastBy: last.row.actor, lastText: u.sentence, lines: [...u.cut.map((l) => `${l} (hatega)`), ...u.back.map((l) => `${l} (wapas aayega)`), ...u.fields] };
  }
  if (!cid || cmd.missing.includes('customer')) return cmd;
  switch (cmd.intent) {
    case 'cancel': {
      const set = cancelTargets(db, cmd);
      return { ...cmd, targets: set, lines: describeSet(db, set) };
    }
    case 'fix_payment': {
      let rows = db.prepare("SELECT * FROM payments WHERE customer_id=? AND status='confirmed' ORDER BY id DESC").all(cid);
      if (cmd.fromAmount != null) rows = rows.filter((r) => r.amount === cmd.fromAmount);
      if (cmd.fromMode) rows = rows.filter((r) => r.mode === cmd.fromMode);
      if (cmd.pastDates?.length && rows.some((r) => cmd.pastDates.includes(r.date))) rows = rows.filter((r) => cmd.pastDates.includes(r.date));
      const old = rows[0];
      // "300 nahi 350 diye" with no ₹300 saved: it is simply a new payment of ₹350.
      if (!old && cmd.fromAmount != null && cmd.amount != null) {
        const pay = { ...cmd, intent: 'payment', date: cmd.pastDates?.[0] || today, mode: null, missing: ['mode'] };
        delete pay.fromAmount; delete pay.fromMode; delete pay.pastDates;
        return pay;
      }
      if (!old) return { ...cmd, targets: emptySet(), lines: [] };
      return { ...cmd, targets: { ...emptySet(), payments: [old.id] }, lines: [payLine(old)], oldAmount: old.amount, oldMode: old.mode, missing: cmd.amount == null && !cmd.mode ? [...cmd.missing.filter((m) => m !== 'amount'), 'amount'] : cmd.missing };
    }
    case 'resume': {
      // "Phir se shuru karo" for a customer who had stopped altogether: their milk restarts.
      const from = cmd.from || cmd.dates?.[0] || today;
      if (resumeTargets(db, cmd).length || !(stoppedOn(db, cid, from) || stopAhead(db, cid, from))) return cmd;
      return resolve(db, { ...cmd, intent: 'restart', from, dates: undefined }, today, { actor });
    }
    case 'restart': {
      const plan = restartPlan(db, cmd);
      if (!plan) return { ...cmd, stopFrom: null };
      const out = { ...cmd, stopFrom: plan.stop.effective_from, qty: plan.qty, slot: plan.slot };
      if (plan.qty == null && !out.missing.includes('qty')) out.missing = [...out.missing, 'qty'];
      return out;
    }
    case 'stop': {
      const already = stoppedOn(db, cid, cmd.from);
      return { ...cmd, alreadyFrom: already ? already.effective_from : null };
    }
    case 'update_customer': {
      const row = db.prepare('SELECT name, phone FROM customers WHERE id=?').get(cid);
      return { ...cmd, oldValue: row ? (cmd.field === 'phone' ? row.phone : row.name) : null };
    }
    case 'query_customer': {
      const c = customerSummary(db, cid, today);
      const money = c.balance > 0.5 ? `${fmtRs(c.balance)} baaki hai` : c.balance < -0.5 ? `${fmtRs(-c.balance)} advance jama hai` : 'hisaab clear hai';
      const milk = c.stoppedFrom ? `${fmtDate(c.stoppedFrom)} se doodh band hai` : `roz ${fmtQty(c.qty)} ${slotHi(c.slot)}, rate ${fmtRs(c.rate)}/litre`;
      // "Amit ne last payment kab kiya", "is mahine kitna diya": the payments too.
      const pays = db.prepare("SELECT date, amount, mode FROM payments WHERE customer_id=? AND status='confirmed' ORDER BY date DESC, id DESC").all(cid);
      const month = round2(pays.filter((x) => monthOf(x.date) === monthOf(today)).reduce((t, x) => t + x.amount, 0));
      const last = pays[0];
      const paid = last ? ` Is mahine ${month > 0 ? `${fmtRs(month)} diye` : 'abhi tak kuch nahi diya'}. Aakhri payment ${fmtRs(last.amount)} ${last.mode === 'upi' ? 'UPI' : 'cash'}, ${fmtDate(last.date)} ko.` : ' Abhi tak koi payment nahi aaya.';
      return { ...cmd, answer: `${c.name}: phone ${c.phone || 'likha nahi hai'}. ${milk[0].toUpperCase()}${milk.slice(1)}. ${money[0].toUpperCase()}${money.slice(1)}.${paid} Grahak ${fmtDate(c.start_date)} se.` };
    }
    case 'payment': {
      if (!cmd.full) return cmd;
      // "Clear kar do": the amount is everything due today.
      const due = round2(customerSummary(db, cid, today).balance);
      return due > 0.5 ? { ...cmd, amount: due, due } : { ...cmd, amount: null, due };
    }
    default:
      return cmd;
  }
}

// Coming back after a stop: the quantity and timing they had before it, unless a new one was said.
function restartPlan(db, cmd) {
  const cid = cmd.customer.id;
  const stop = stoppedOn(db, cid, cmd.from) || stopAhead(db, cid, cmd.from);
  if (!stop) return null;
  const before = db.prepare("SELECT * FROM schedules WHERE customer_id=? AND status='confirmed' AND qty>0 AND (effective_from<? OR (effective_from=? AND id<?)) ORDER BY effective_from DESC, id DESC LIMIT 1")
    .get(cid, stop.effective_from, stop.effective_from, stop.id);
  return { stop, qty: cmd.qty ?? before?.qty ?? null, slot: before?.slot ?? stop.slot, cancelStop: stop.effective_from >= cmd.from };
}

// What a stop also cancels: entries already made for the days after it.
function stopPlan(db, cmd) {
  const cid = cmd.customer.id;
  const first = firstRow(db, 'schedules', cid);
  return {
    ...emptySet(),
    events: db.prepare("SELECT id FROM events WHERE customer_id=? AND status='confirmed' AND date>=? AND type != 'not_received'").all(cid, cmd.from).map((r) => r.id),
    schedules: db.prepare("SELECT id FROM schedules WHERE customer_id=? AND status='confirmed' AND effective_from>=? AND id != ?").all(cid, cmd.from, first ?? -1).map((r) => r.id),
  };
}

/* ---------------- Commit ---------------- */

/* ---------------- Validation ---------------- */

export const isRealDate = (s) => typeof s === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(s) && toISO(parseISO(s)) === s;
const SAVEABLE = new Set(['skip', 'extra', 'temp_qty', 'ongoing_qty', 'slot_change', 'ongoing_slot', 'rate', 'not_received', 'payment', 'add_customer', 'resume',
  'cancel', 'undo_last', 'fix_payment', 'stop', 'restart', 'update_customer', 'add_trade', 'add_vendor', 'vendor_payment']);
const PER_DAY = new Set(['skip', 'extra', 'temp_qty', 'slot_change', 'not_received']);
// Saves that change earlier records: the family log says what was done, in the past tense.
const EDITS = new Set(['cancel', 'fix_payment', 'stop', 'restart', 'update_customer']);

// The browser sends the command back to be saved, so every field is checked again here: the ledger
// only ever holds real customers, real dates and sensible amounts. Returns a message, or null if fine.
export function validate(db, cmd, today, actor = null) {
  if (!cmd || typeof cmd !== 'object' || Array.isArray(cmd)) return 'Command nahi mila.';
  if (!SAVEABLE.has(cmd.intent)) return 'Is command ko save nahi kar sakte.';
  if (cmd.intent === 'undo_last') {
    const id = Number(cmd.saveId);
    const row = Number.isInteger(id) ? db.prepare('SELECT * FROM audit WHERE id=?').get(id) : null;
    if (!row) return 'Wapas lene ke liye koi entry nahi mili.';
    if (row.undone) return 'Yeh entry pehle hi wapas li ja chuki hai.';
    if (row.action === 'undo') return 'Yeh entry wapas nahi li ja sakti.';
    const cid = Number(cmd.customer?.id);
    if (row.actor !== actor && !(Number.isInteger(cid) && row.customer_id === cid)) return 'Yeh entry kisi aur ki hai. Grahak ka naam lekar boliye.';
    cmd.saveId = id;
    return null;
  }
  const near = (d) => isRealDate(d) && d >= addDays(today, -400) && d <= addDays(today, 400);
  const num = (v, lo, hi) => typeof v === 'number' && Number.isFinite(v) && v >= lo && v <= hi;
  const slotOk = (v) => v === 'morning' || v === 'evening';
  const QTY = 'Doodh ki matra sahi nahi hai (0.05 se 100 litre).';

  if (cmd.intent === 'add_vendor' || cmd.intent === 'vendor_payment') {
    const wrong = validateVendor(db, cmd, today);
    if (wrong) return wrong;
    cmd.text = typeof cmd.text === 'string' ? cmd.text.slice(0, 600) : null;
    return null;
  }
  if (cmd.intent === 'add_trade') {
    const wrong = validateTrade(cmd, today);
    if (wrong) return wrong;
    cmd.text = typeof cmd.text === 'string' ? cmd.text.slice(0, 600) : null;
    cmd.aiText = typeof cmd.aiText === 'string' ? cmd.aiText.slice(0, 200) : undefined;
    return null;
  }
  if (cmd.intent !== 'add_customer' && !(cmd.intent === 'rate' && cmd.all)) {
    const id = Number(cmd.customer?.id);
    const row = Number.isInteger(id) ? db.prepare('SELECT id, name FROM customers WHERE id=? AND active=1').get(id) : null;
    if (!row) return 'Grahak nahi mila. Naam dobara boliye.';
    cmd.customer = { id: row.id, name: row.name };
  }
  if (PER_DAY.has(cmd.intent)) {
    if (!Array.isArray(cmd.dates) || !cmd.dates.length) return 'Kis tareekh ke liye, yeh batana zaroori hai.';
    if (cmd.dates.length > 62) return 'Ek baar mein 62 din se zyada nahi. Lambe samay ke liye "ab se roz" boliye.';
    if (!cmd.dates.every(near)) return 'Tareekh sahi nahi hai.';
    cmd.dates = [...new Set(cmd.dates)].sort();
    // A customer who has stopped gets no milk: changes for those days would never be delivered.
    const off = cmd.intent !== 'not_received' && cmd.dates.map((d) => stoppedOn(db, cmd.customer.id, d)).find(Boolean);
    if (off) return `${cmd.customer.name} ka doodh ${fmtDate(off.effective_from)} se band hai. Pehle "${cmd.customer.name.split(' ')[0]} ko wapas jodo" boliye.`;
  }
  // Record IDs read back to the family are the ones changed: they must be this customer's, and still in force.
  const ownIds = (set, tables) => {
    const out = emptySet();
    for (const t of tables) {
      const ids = Array.isArray(set?.[t]) ? set[t].map(Number).filter(Number.isInteger).slice(0, 400) : [];
      for (const id of ids) if (db.prepare(`SELECT 1 FROM ${t} WHERE id=? AND customer_id=? AND status='confirmed'`).get(id, cmd.customer.id)) out[t].push(id);
    }
    return out;
  };
  switch (cmd.intent) {
    case 'extra':
      if (!num(cmd.qty, 0.05, 100)) return QTY;
      if (cmd.purpose !== 'paid' && cmd.purpose !== 'compensation') return 'Yeh extra doodh paise wala hai ya compensation, batana zaroori hai.';
      break;
    case 'temp_qty':
      if (!num(cmd.qty, 0.05, 100)) return QTY;
      break;
    case 'ongoing_qty':
      if (!num(cmd.qty, 0.05, 100)) return QTY;
      if (!near(cmd.effective_from)) return 'Kab se, yeh tareekh sahi nahi hai.';
      break;
    case 'slot_change':
      if (!slotOk(cmd.slot)) return 'Subah ya shaam?';
      break;
    case 'ongoing_slot':
      if (!slotOk(cmd.slot)) return 'Subah ya shaam?';
      if (!near(cmd.effective_from)) return 'Kab se, yeh tareekh sahi nahi hai.';
      if (stoppedOn(db, cmd.customer.id, cmd.effective_from)) return `${cmd.customer.name} ka doodh band hai. Pehle "${cmd.customer.name.split(' ')[0]} ko wapas jodo" boliye.`;
      break;
    case 'not_received': {
      if (cmd.qty != null && !num(cmd.qty, 0.05, 100)) return QTY;
      if (cmd.dates.some((d) => d > today)) return 'Jo din abhi aaya hi nahi, uska doodh "nahi mila" nahi ho sakta.';
      const limit = excessMissingMilk(db, cmd);
      if (limit) return limit.message;
      break;
    }
    case 'rate':
      if (!num(cmd.rate, 1, 1000)) return 'Rate sahi nahi hai (₹1 se ₹1000 per litre).';
      if (!near(cmd.effective_from)) return 'Naya rate kab se lagega, yeh tareekh sahi nahi hai.';
      break;
    case 'payment':
      if (!num(cmd.amount, 1, 1000000)) return 'Rakam sahi nahi hai (₹1 se ₹10 lakh).';
      cmd.amount = Math.round(cmd.amount * 100) / 100;
      if (cmd.mode !== 'cash' && cmd.mode !== 'upi') return 'Cash mein diye ya UPI se?';
      if (!near(cmd.date) || cmd.date > today) return 'Payment ki tareekh sahi nahi hai.';
      break;
    case 'resume':
      if (cmd.dates != null && (!Array.isArray(cmd.dates) || cmd.dates.length > 62 || !cmd.dates.every(near))) return 'Tareekh sahi nahi hai.';
      if (!cmd.dates?.length && !near(cmd.from)) return 'Kab se, yeh tareekh sahi nahi hai.';
      break;
    case 'cancel':
      cmd.targets = ownIds(cmd.targets, TABLES);
      if (!setSize(cmd.targets)) return 'Yeh entry pehle hi cancel ho chuki hai, ya mili nahi.';
      break;
    case 'fix_payment': {
      cmd.targets = ownIds(cmd.targets, ['payments']);
      if (cmd.targets.payments.length !== 1) return 'Purana payment nahi mila, ya pehle hi cancel ho chuka hai.';
      const old = db.prepare('SELECT * FROM payments WHERE id=?').get(cmd.targets.payments[0]);
      if (cmd.amount != null && !num(cmd.amount, 1, 1000000)) return 'Rakam sahi nahi hai (₹1 se ₹10 lakh).';
      if (cmd.mode != null && cmd.mode !== 'cash' && cmd.mode !== 'upi') return 'Cash ya UPI?';
      if ((cmd.amount ?? old.amount) === old.amount && (cmd.mode ?? old.mode) === old.mode) return 'Naya payment purane jaisa hi hai, kuch badla nahi.';
      break;
    }
    case 'stop':
      if (!near(cmd.from)) return 'Kab se band, yeh tareekh sahi nahi hai.';
      if (stoppedOn(db, cmd.customer.id, cmd.from)) return `${cmd.customer.name} ka doodh pehle se band hai.`;
      if (cmd.from < db.prepare('SELECT start_date FROM customers WHERE id=?').get(cmd.customer.id).start_date) return 'Grahak us din se pehle juda hi nahi tha.';
      break;
    case 'restart': {
      if (!near(cmd.from)) return 'Kab se, yeh tareekh sahi nahi hai.';
      const plan = restartPlan(db, cmd);
      if (!plan) return `${cmd.customer.name} ka doodh band nahi hai.`;
      if (!num(cmd.qty ?? plan.qty, 0.05, 100)) return QTY;
      break;
    }
    case 'update_customer':
      if (cmd.field === 'phone') {
        const phone = String(cmd.phone ?? '').replace(/[\s-]/g, '').replace(/^(\+91|0)/, '');
        if (!/^\d{10}$/.test(phone)) return 'Phone number 10 ankon ka hona chahiye.';
        cmd.phone = phone;
      } else if (cmd.field === 'name') {
        const name = typeof cmd.name === 'string' ? cmd.name.replace(/\s+/g, ' ').trim() : '';
        if (!name || name.length > 60) return 'Naya naam sahi nahi hai.';
        if (db.prepare('SELECT 1 FROM customers WHERE active=1 AND lower(name)=lower(?) AND id != ?').get(name, cmd.customer.id)) return `${name} naam ka grahak pehle se hai. Thoda alag naam boliye.`;
        cmd.name = name;
      } else return 'Kya badalna hai, naam ya phone?';
      break;
    case 'add_customer': {
      const name = typeof cmd.name === 'string' ? cmd.name.replace(/\s+/g, ' ').trim() : '';
      if (!name || name.length > 60) return 'Grahak ka naam sahi nahi hai.';
      cmd.name = name;
      const phone = cmd.phone == null || cmd.phone === '' ? null : String(cmd.phone).replace(/[\s-]/g, '').replace(/^(\+91|0)/, '');
      if (phone != null && !/^\d{10}$/.test(phone)) return 'Phone number 10 ankon ka hona chahiye.';
      cmd.phone = phone;
      if (!num(cmd.qty, 0.05, 100)) return QTY;
      if (!slotOk(cmd.slot)) return 'Subah ya shaam?';
      if (!num(cmd.rate, 1, 1000)) return 'Rate sahi nahi hai (₹1 se ₹1000 per litre).';
      if (cmd.start_date === undefined && !cmd.missing?.includes('start_date')) cmd.start_date = today;
      if (!near(cmd.start_date)) return 'Roz ka doodh shuru karne ki tareekh sahi nahi hai.';
      break;
    }
    default:
  }
  cmd.text = typeof cmd.text === 'string' ? cmd.text.slice(0, 600) : null;
  cmd.aiText = typeof cmd.aiText === 'string' ? cmd.aiText.slice(0, 200) : undefined;
  return null;
}

export function commit(db, cmd, actor, { force = false, today }) {
  if (cmd?.intent === 'finalize_bill') {
    if (cmd.missing?.length || typeof cmd.billToken !== 'string') return { ok: false, invalid: true, error: 'Pehle bill sunkar confirm kariye.' };
    return finalizeBill(db, { id: cmd.customer?.id, month: cmd.month, today, actor, expectedToken: cmd.billToken });
  }
  const invalid = validate(db, cmd, today, actor);
  if (invalid) return { ok: false, error: invalid, invalid: true };
  if (cmd.missing?.length) return { ok: false, error: 'Kuch details baaki hain.', missing: cmd.missing };
  if (cmd.intent === 'undo_last') return undoSave(db, actor, cmd.saveId);
  const { conflicts } = checks(db, cmd, today);
  if (conflicts.length && !force) return { ok: false, conflicts };

  const insEvent = db.prepare('INSERT INTO events (customer_id, type, date, qty, slot, purpose, note, source_text, recorded_by) VALUES (?,?,?,?,?,?,?,?,?)');
  const insSchedule = db.prepare('INSERT INTO schedules (customer_id, qty, slot, effective_from, created_by) VALUES (?,?,?,?,?)');
  const insRate = db.prepare('INSERT INTO rates (customer_id, rate, effective_from, created_by) VALUES (?,?,?,?)');
  const insPayment = db.prepare('INSERT INTO payments (customer_id, date, amount, mode, reference, source_text, recorded_by) VALUES (?,?,?,?,?,?,?)');
  const cid = cmd.customer?.id;
  // The family log shows what was said and, when the AI restated it, what it was read as.
  const src = cmd.text ? (cmd.aiText ? `${cmd.text} (AI: ${cmd.aiText})` : cmd.text) : null;
  const note = readback(cmd);
  // What this save created (an undo cancels them) and what it cancelled (an undo brings them back).
  const made = emptySet();
  const voided = emptySet();
  let fields = null;
  let message = 'Save ho gaya. Dono phone par dikhega.';
  let logCustomer = cid ?? null;
  let extra = {};
  const id = (r) => Number(r.lastInsertRowid);
  const addEvent = (type, date, qty, slot, purpose) => made.events.push(id(insEvent.run(cid, type, date, qty, slot, purpose, note, src, actor)));
  const addSchedule = (cust, qty, slot, from) => made.schedules.push(id(insSchedule.run(cust, qty, slot, from, actor)));
  const voidRow = (table, rowId) => {
    if (db.prepare(`UPDATE ${table} SET status='voided', voided_by=?, voided_at=datetime('now') WHERE id=? AND status='confirmed'`).run(actor, rowId).changes) voided[table].push(rowId);
  };

  return tx(db, () => {
    switch (cmd.intent) {
      case 'skip':
        for (const d of cmd.dates) addEvent('skip', d, null, null, null);
        break;
      case 'extra':
        for (const d of cmd.dates) addEvent('extra', d, cmd.qty, null, cmd.purpose);
        break;
      case 'temp_qty':
        for (const d of cmd.dates) addEvent('temp_qty', d, cmd.qty, null, null);
        break;
      case 'slot_change':
        for (const d of cmd.dates) addEvent('slot_change', d, null, cmd.slot, null);
        break;
      case 'not_received':
        for (const d of cmd.dates) addEvent('not_received', d, cmd.qty ?? null, null, null);
        break;
      case 'ongoing_qty':
      case 'ongoing_slot': {
        const cur = scheduleOn(db, cid, cmd.effective_from)
          || db.prepare("SELECT * FROM schedules WHERE customer_id=? AND status='confirmed' ORDER BY effective_from, id LIMIT 1").get(cid);
        addSchedule(cid, cmd.intent === 'ongoing_qty' ? cmd.qty : cur.qty, cmd.intent === 'ongoing_slot' ? cmd.slot : (cmd.slot || cur.slot), cmd.effective_from);
        break;
      }
      case 'rate': {
        const targets = cmd.all ? commonRateCustomers(db, cmd.effective_from) : [cid];
        for (const t of targets) made.rates.push(id(insRate.run(t, cmd.rate, cmd.effective_from, actor)));
        message = cmd.all ? `${targets.length} customers ka rate update hua.` : 'Rate save ho gaya.';
        logCustomer = cmd.all ? null : cid;
        break;
      }
      case 'payment':
        made.payments.push(id(insPayment.run(cid, cmd.date, cmd.amount, cmd.mode, cmd.reference || null, src, actor)));
        break;
      case 'resume': {
        const rows = resumeTargets(db, cmd);
        if (!rows.length) return { ok: false, error: 'Koi skip nahi mila, doodh waise bhi jayega.' };
        for (const r of rows) voidRow('events', r.id);
        message = `${cmd.customer.name}: ${fmtDates(rows.map((r) => r.date))} ka skip hata diya. Doodh jayega.`;
        break;
      }
      case 'add_customer': {
        const cust = id(db.prepare('INSERT INTO customers (name, phone, start_date, created_by) VALUES (?,?,?,?)').run(cmd.name, cmd.phone || null, cmd.start_date, actor));
        made.customers.push(cust);
        addSchedule(cust, cmd.qty, cmd.slot, cmd.start_date);
        made.rates.push(id(insRate.run(cust, cmd.rate, cmd.start_date, actor)));
        logCustomer = cust;
        message = `${cmd.name} add ho gaye.`;
        extra = { customerId: cust };
        break;
      }
      case 'cancel': {
        const lines = describeSet(db, cmd.targets);
        for (const t of TABLES) for (const rowId of cmd.targets[t] || []) voidRow(t, rowId);
        if (!setSize(voided)) return { ok: false, error: 'Yeh entry pehle hi cancel ho chuki hai.' };
        message = `${cmd.customer.name}: cancel kiya — ${lines.join('; ')}.`;
        break;
      }
      case 'fix_payment': {
        const old = db.prepare('SELECT * FROM payments WHERE id=?').get(cmd.targets.payments[0]);
        voidRow('payments', old.id);
        const amount = cmd.amount ?? old.amount;
        const mode = cmd.mode ?? old.mode;
        made.payments.push(id(insPayment.run(cid, old.date, amount, mode, old.reference, src, actor)));
        message = `${cmd.customer.name} ka ${fmtDate(old.date)} ka payment ab ${fmtRs(amount)} ${mode === 'upi' ? 'UPI' : 'cash'} hai.`;
        break;
      }
      case 'stop': {
        const plan = stopPlan(db, cmd);
        for (const t of TABLES) for (const rowId of plan[t] || []) voidRow(t, rowId);
        const cur = scheduleOn(db, cid, cmd.from) || db.prepare("SELECT * FROM schedules WHERE customer_id=? AND status='confirmed' ORDER BY effective_from, id LIMIT 1").get(cid);
        addSchedule(cid, 0, cur?.slot || 'morning', cmd.from);
        message = `${cmd.customer.name}: ${fmtDate(cmd.from)} se doodh band.`;
        break;
      }
      case 'restart': {
        const plan = restartPlan(db, cmd);
        const qty = cmd.qty ?? plan.qty;
        // A stop that has not begun yet is simply cancelled; an earlier one ends on the day said.
        if (plan.cancelStop) {
          voidRow('schedules', plan.stop.id);
          const prev = scheduleOn(db, cid, plan.stop.effective_from);
          if (prev && (prev.qty !== qty)) addSchedule(cid, qty, plan.slot, cmd.from);
        } else addSchedule(cid, qty, plan.slot, cmd.from);
        message = `${cmd.customer.name}: ${fmtDate(cmd.from)} se phir roz ${fmtQty(qty)} ${slotHi(plan.slot)}.`;
        break;
      }
      case 'add_vendor': {
        made.vendors.push(id(db.prepare('INSERT INTO vendors (name, phone, created_by) VALUES (?,?,?)').run(cmd.name, cmd.phone || null, actor)));
        message = `${cmd.name} vendor list mein jud gaye.`;
        logCustomer = null;
        break;
      }
      case 'vendor_payment': {
        made.vendor_payments.push(id(db.prepare('INSERT INTO vendor_payments (vendor_id, date, amount, direction, mode, source_text, recorded_by) VALUES (?,?,?,?,?,?,?)')
          .run(cmd.vendor.id, cmd.date, cmd.amount, cmd.direction, cmd.mode, src, actor)));
        message = `Vendor ${cmd.vendor.name} ${cmd.direction === 'out' ? 'ko' : 'se'} ${fmtRs(cmd.amount)} likh diya.`;
        logCustomer = null;
        break;
      }
      case 'add_trade': {
        // The vendor of that name, or a new one: the business book always knows whom.
        const vendors = db.prepare('SELECT id, name FROM vendors WHERE active=1').all();
        let vendorId = vendorIn(norm(cmd.party).sk, vendors)?.id;
        if (!vendorId) { vendorId = id(db.prepare('INSERT INTO vendors (name, created_by) VALUES (?,?)').run(cmd.party, actor)); made.vendors.push(vendorId); }
        made.trades.push(id(db.prepare('INSERT INTO trades (date, direction, party, qty, rate, amount, source_text, recorded_by, vendor_id) VALUES (?,?,?,?,?,?,?,?,?)')
          .run(cmd.date, cmd.direction, cmd.party, cmd.qty, cmd.rate, cmd.amount, src, actor, vendorId)));
        message = `Vyapar ki entry likh di: ${cmd.party}, ${cmd.qty} litre, ${fmtRs(cmd.amount)}.`;
        logCustomer = null;
        break;
      }
      case 'update_customer': {
        const col = cmd.field === 'phone' ? 'phone' : 'name';
        const before = db.prepare(`SELECT ${col} v FROM customers WHERE id=?`).get(cid).v;
        const after = col === 'phone' ? cmd.phone : cmd.name;
        db.prepare(`UPDATE customers SET ${col}=? WHERE id=?`).run(after, cid);
        fields = { [col]: [before, after] };
        message = col === 'phone' ? `${cmd.customer.name} ka phone number ${after} ho gaya.` : `Naam badal gaya: ${before} ab ${after}.`;
        break;
      }
      default:
        return { ok: false, error: 'Is command ko save nahi kar sakte.' };
    }
    const saveId = audit(db, actor, cmd.intent, logCustomer, {
      text: EDITS.has(cmd.intent) ? message : note, source: src, forced: force && conflicts.length > 0 || undefined,
      undo: setSize(made) ? made : undefined, restore: setSize(voided) ? voided : undefined, fields: fields || undefined,
      ...(cmd.intent === 'rate' && cmd.all ? { customers: made.rates.length } : {}),
    });
    // The id of this save, so a misheard command can be taken back in one tap ("Wapas lo").
    return { ok: true, message, undo: { audit: saveId, events: made.events, payments: made.payments }, ...extra };
  });
}

// Take back one save: what it created is cancelled, what it cancelled comes back, a renamed customer gets the old name.
function undoInner(db, actor, saveId) {
  const row = db.prepare('SELECT * FROM audit WHERE id=?').get(saveId);
  if (!row || row.undone || row.action === 'undo') return { ok: false, error: 'Yeh entry pehle hi wapas li ja chuki hai.', count: 0 };
  const d = parseDetail(row);
  const said = undoSummary(db, row, d).sentence;
  const live = { ...emptySet(), ...(d.undo || {}) };
  const dead = { ...emptySet(), ...(d.restore || {}) };
  let count = 0;
  for (const t of TABLES) {
    for (const rowId of live[t]) count += db.prepare(`UPDATE ${t} SET status='voided', voided_by=?, voided_at=datetime('now') WHERE id=? AND status='confirmed'`).run(actor, rowId).changes;
    for (const rowId of dead[t]) count += db.prepare(`UPDATE ${t} SET status='confirmed', voided_by=NULL, voided_at=NULL WHERE id=? AND status='voided'`).run(rowId).changes;
  }
  for (const c of live.customers) count += db.prepare('UPDATE customers SET active=0 WHERE id=? AND active=1').run(c).changes;
  for (const v of live.vendors) count += db.prepare('UPDATE vendors SET active=0 WHERE id=? AND active=1').run(v).changes;
  if (d.fields && row.customer_id) {
    for (const [k, [before, after]] of Object.entries(d.fields)) {
      if (k === 'name' || k === 'phone') count += db.prepare(`UPDATE customers SET ${k}=? WHERE id=? AND ${k} IS ?`).run(before, row.customer_id, after).changes;
    }
  }
  db.prepare('UPDATE audit SET undone=1 WHERE id=?').run(saveId);
  if (!count) return { ok: false, error: 'Is entry mein wapas lene ko kuch nahi bacha.', count: 0 };
  // The log and the spoken reply say what happened: "hataya", "wapas aaya".
  const done = said.replace(/ hatega/g, ' hataya').replace(/ wapas aayega/g, ' wapas aaya');
  audit(db, actor, 'undo', row.customer_id, { text: `Wapas liya: ${done}.`, of: saveId });
  return { ok: true, count, message: `Wapas le liya: ${done}.` };
}
export const undoSave = (db, actor, saveId) => tx(db, () => undoInner(db, actor, saveId));

// Customers on the most common current rate ("sabka rate" = the common rate, not the discounted ones).
function commonRateCustomers(db, date) {
  const rows = db.prepare('SELECT id FROM customers WHERE active=1').all();
  const byRate = new Map();
  for (const { id } of rows) {
    const ctx = loadCustomerContext(db, id);
    const r = rateOn(ctx, addDays(date, -1)) ?? rateOn(ctx, date);
    if (!byRate.has(r)) byRate.set(r, []);
    byRate.get(r).push(id);
  }
  let best = [];
  for (const ids of byRate.values()) if (ids.length > best.length) best = ids;
  return best;
}

/* ---------------- Read models ---------------- */

export function customerSummary(db, id, today) {
  const ctx = loadCustomerContext(db, id);
  const p = dayPlan(ctx, today) || dayPlan(ctx, ctx.customer.start_date);
  const sched = ctx.schedules.filter((s) => s.effective_from <= today).at(-1) || ctx.schedules[0];
  const upcoming = [
    ...ctx.schedules.filter((s) => s.effective_from > today).map((s) => ({ kind: 'schedule', date: s.effective_from, text: s.qty > 0 ? `${fmtQty(s.qty)} ${slotHi(s.slot)}` : 'Doodh band' })),
    ...ctx.rates.filter((r) => r.effective_from > today).map((r) => ({ kind: 'rate', date: r.effective_from, text: `Rate ${fmtRs(r.rate)}/L` })),
  ];
  const { months, closing } = computeLedger(ctx, today);
  const cur = months.at(-1);
  const prevClosing = months.length > 1 ? months.at(-2).closing : 0;
  // Stopped: today's schedule is "no milk". The quantity shown is the one they had before.
  const stopped = sched && sched.qty === 0 ? sched : null;
  const lastQty = stopped ? ctx.schedules.filter((s) => s.qty > 0 && s.effective_from <= stopped.effective_from).at(-1) : null;
  return {
    ...ctx.customer,
    stoppedFrom: stopped?.effective_from ?? null,
    stopsOn: ctx.schedules.find((s) => s.qty === 0 && s.effective_from > today)?.effective_from ?? null,
    qty: stopped ? (lastQty?.qty ?? null) : sched?.qty ?? null,
    slot: sched?.slot ?? null,
    rate: rateOn(ctx, today) ?? ctx.rates[0]?.rate ?? null,
    today: p,
    upcoming,
    balance: closing,
    lastMonthDue: round2(prevClosing - (cur?.totals.payments || 0)),
    runningThisMonth: cur?.monthCharges ?? 0,
  };
}
const round2 = (n) => Math.round(n * 100) / 100;
const round3 = (n) => Math.round(n * 1000) / 1000;

export function deliveryList(db, date) {
  const rows = db.prepare('SELECT id FROM customers WHERE active=1 ORDER BY name').all();
  const out = { date, morning: [], evening: [], skipped: [], totals: { morning: 0, evening: 0 } };
  for (const { id } of rows) {
    const ctx = loadCustomerContext(db, id);
    const p = dayPlan(ctx, date);
    if (!p) continue;
    const item = {
      id, name: ctx.customer.name, phone: ctx.customer.phone,
      qty: p.qty, regularQty: p.regularQty, slot: p.slot, regularSlot: p.regularSlot,
      extras: p.extras.map((e) => ({ qty: e.qty, purpose: e.purpose, by: e.recorded_by })),
      notReceived: !!p.notReceived,
      tags: [],
    };
    if (p.qty !== p.regularQty) item.tags.push(`${fmtQty(p.qty)} (regular ${fmtQty(p.regularQty)})`);
    if (p.slot !== p.regularSlot) item.tags.push(`${slotHi(p.slot)} ko (regular ${slotHi(p.regularSlot)})`);
    for (const e of p.extras) item.tags.push(`+${fmtQty(e.qty)} ${e.purpose === 'compensation' ? 'compensation' : 'paid extra'}`);
    if (p.skip) { item.skipBy = p.skip.recorded_by; out.skipped.push(item); continue; }
    if (p.qty <= 0 && !p.extras.length) continue;
    item.total = round2(p.qty + p.extras.reduce((s, e) => s + e.qty, 0));
    out[p.slot].push(item);
    out.totals[p.slot] = round2(out.totals[p.slot] + item.total);
  }
  return out;
}

// "Kitne grahak hain", "subah wale kaun hain", "kaun kaun band hai": the customer list, counted.
export function customersReport(db, today) {
  const list = db.prepare('SELECT id FROM customers WHERE active=1 ORDER BY name').all().map(({ id }) => customerSummary(db, id, today))
    .map((c) => ({ id: c.id, name: c.name, phone: c.phone, qty: c.qty, slot: c.slot, rate: c.rate, stoppedFrom: c.stoppedFrom, balance: round2(c.balance), since: c.start_date }));
  const on = list.filter((c) => !c.stoppedFrom);
  const litres = (s) => round3(on.filter((c) => !s || c.slot === s).reduce((t, c) => t + (c.qty || 0), 0));
  const off = deliveryList(db, today).skipped.map((i) => i.name);
  return {
    list, total: list.length, active: on.length,
    morning: on.filter((c) => c.slot === 'morning').length, evening: on.filter((c) => c.slot === 'evening').length,
    litres: { all: litres(null), morning: litres('morning'), evening: litres('evening') },
    stopped: list.filter((c) => c.stoppedFrom), offToday: off,
  };
}

// "Kis kis ka rate 60 se zyada hai", "sabse purana grahak kaun hai", "kaun UPI se deta hai", "kisne advance
// diya hai", "sabse kam doodh kisko jaata hai": some customers picked out of the list, worked out from the
// records here (no AI). Returns the rows to show and the sentence to speak.
export function listReport(db, spec, today) {
  const rep = customersReport(db, today);
  const active = rep.list.filter((c) => !c.stoppedFrom && (!spec.slot || c.slot === spec.slot));
  const first = (n) => n.split(' ')[0];
  const and = (arr) => (arr.length <= 1 ? arr.join('') : `${arr.slice(0, -1).join(', ')} aur ${arr.at(-1)}`);
  // Full names for a few, first names for many, and no more than 10 read out.
  const say = (rows, val = null) => {
    const shown = rows.slice(0, 10).map((r) => `${rows.length > 4 ? first(r.name) : r.name}${val ? ` ${val(r)}` : ''}`);
    return rows.length > 10 ? `${shown.join(', ')} aur ${rows.length - 10} aur` : and(shown);
  };
  // "7 grahak" on its own, "7 grahakon ka / ne" before ka, ne, ko.
  const log = (n) => `${n} grahak`;
  const grahak = (n) => `${n} ${n === 1 ? 'grahak' : 'grahakon'}`;
  const test = (v) => ({ eq: v === spec.value, gt: v > spec.value, gte: v >= spec.value, lt: v < spec.value, lte: v <= spec.value }[spec.op || 'eq']);
  const opHi = { eq: '', gt: ' se zyada', gte: ' ya usse zyada', lt: ' se kam', lte: ' ya usse kam' }[spec.op || 'eq'];
  const pickRows = (rows, key) => {
    if (!rows.length) return { rows, v: null };
    const v = spec.pick === 'min' ? Math.min(...rows.map(key)) : Math.max(...rows.map(key));
    return { rows: rows.filter((r) => key(r) === v), v };
  };
  const slotSaid = spec.slot ? `${slotHi(spec.slot)} wale ` : '';
  const done = (rows, value, readback) => ({ rows: rows.map((r) => ({ id: r.id, name: r.name, value: value(r) })), readback });

  switch (spec.metric) {
    case 'rate': {
      const rate = (r) => fmtRs(r.rate);
      if (!active.length) return done([], rate, 'Abhi kisi grahak ko doodh nahi jaata.');
      const lo = Math.min(...active.map((r) => r.rate));
      const hi = Math.max(...active.map((r) => r.rate));
      const sorted = [...active].sort((a, b) => b.rate - a.rate || a.name.localeCompare(b.name));
      if (spec.value != null) {
        const rows = sorted.filter((r) => test(r.rate));
        const label = `${fmtRs(spec.value)}${opHi}`;
        if (!rows.length) return done(rows, rate, `Kisi ${slotSaid}grahak ka rate ${label} nahi hai. ${lo === hi ? `Sabka rate ${fmtRs(lo)}/litre hai.` : `Rate ${fmtRs(lo)} se ${fmtRs(hi)}/litre tak hai.`}`);
        return done(rows, rate, `${spec.op === 'eq' ? `${fmtRs(spec.value)}/litre` : `${label} rate`} wale ${log(rows.length)}: ${say(rows)}.`);
      }
      if (lo === hi) return done(sorted, rate, `Sab ${slotSaid}grahakon ka rate ${fmtRs(lo)}/litre hai.`);
      if (spec.pick) {
        const { rows, v } = pickRows(sorted, (r) => r.rate);
        return done(rows, rate, `Sabse ${spec.pick === 'min' ? 'kam' : 'zyada'} rate ${fmtRs(v)}/litre: ${say(rows)}.`);
      }
      const groups = [...new Set(sorted.map((r) => r.rate))].map((v) => {
        const g = sorted.filter((r) => r.rate === v);
        return `${fmtRs(v)}/litre: ${g.length > 3 ? log(g.length) : say(g)}`;
      });
      return done(sorted, rate, `${groups.join('. ')}.`);
    }
    case 'since': {
      const since = (r) => `${fmtDate(r.since)} se`;
      if (!rep.list.length) return done([], since, 'Abhi koi grahak nahi hai.');
      const all = [...rep.list].sort((a, b) => (spec.pick === 'min' ? a.since.localeCompare(b.since) : b.since.localeCompare(a.since)) || a.name.localeCompare(b.name));
      const v = all[0].since;
      const rows = all.filter((r) => r.since === v);
      if (rows.length === all.length) return done(all, since, `Sab ${log(all.length)} ${fmtDate(v)} se jude hain, ek hi din se.`);
      const joined = all.filter((r) => r.since >= `${monthOf(today)}-01`);
      if (spec.pick === 'max' && joined.length > 1) return done(joined, since, `Is mahine ${log(joined.length)} jude: ${say(joined, (r) => `(${fmtDate(r.since)})`)}.`);
      return done(rows, since, `Sabse ${spec.pick === 'min' ? 'purane' : 'naye'} grahak ${say(rows)}, ${fmtDate(v)} se.`);
    }
    case 'mode': {
      const name = spec.mode === 'upi' ? 'UPI' : 'cash';
      const pays = db.prepare("SELECT customer_id, date, amount, mode FROM payments WHERE status='confirmed' AND mode=? AND date>=? AND date<=? ORDER BY date DESC, id DESC")
        .all(spec.mode, spec.from || '0000-01-01', spec.to || today);
      const byId = new Map();
      for (const p of pays) {
        const t = byId.get(p.customer_id) || { total: 0, times: 0 };
        byId.set(p.customer_id, { total: round2(t.total + p.amount), times: t.times + 1 });
      }
      const rows = rep.list.filter((c) => byId.has(c.id)).map((c) => ({ ...c, ...byId.get(c.id) })).sort((a, b) => b.total - a.total || a.name.localeCompare(b.name));
      const when = spec.from ? `${spec.period || fmtSpan(spec.from, spec.to)} ` : '';
      const value = (r) => `${fmtRs(r.total)}${r.times > 1 ? ` (${r.times} baar)` : ''}`;
      if (!rows.length) return done(rows, value, `${when ? `${when}` : ''}kisi ne ${name} se payment nahi kiya${when ? '' : ' hai'}.`.replace(/^./, (c) => c.toUpperCase()));
      const total = round2(rows.reduce((t, r) => t + r.total, 0));
      return done(rows, value, `${when}${grahak(rows.length)} ne ${name} se payment kiya${when ? '' : ' hai'}: ${say(rows)}. Kul ${fmtRs(total)}.`.replace(/^./, (c) => c.toUpperCase()));
    }
    case 'advance': {
      const adv = (r) => fmtRs(-r.balance);
      const rows = rep.list.filter((c) => c.balance < -0.5).sort((a, b) => a.balance - b.balance);
      if (!rows.length) return done(rows, adv, 'Kisi ka advance jama nahi hai.');
      if (spec.pick === 'max') return done(rows.slice(0, 1), adv, `Sabse zyada advance ${rows[0].name} ka jama hai, ${adv(rows[0])}.`);
      return done(rows, adv, `${grahak(rows.length)} ka advance jama hai: ${say(rows, adv)}.`);
    }
    case 'nophone': {
      const rows = rep.list.filter((c) => !c.phone);
      if (!rows.length) return done(rows, () => '—', `Sab ${grahak(rep.list.length)} ka phone number likha hai.`);
      return done(rows, () => 'Number nahi', `${grahak(rows.length)} ka phone number likha nahi hai: ${say(rows)}.`);
    }
    case 'balance': {
      const due = (r) => fmtRs(r.balance);
      const owing = rep.list.filter((c) => c.balance > 0.5).sort((a, b) => b.balance - a.balance);
      if (spec.value != null) {
        const rows = owing.filter((r) => test(r.balance));
        if (!rows.length) return done(rows, due, `Kisi ka ${fmtRs(spec.value)}${opHi} baaki nahi hai.`);
        return done(rows, due, `${fmtRs(spec.value)}${opHi} baaki: ${log(rows.length)}. ${say(rows, due)}.`);
      }
      if (!owing.length) return done(owing, due, 'Kisi ka kuch baaki nahi hai.');
      const { rows, v } = pickRows(owing, (r) => r.balance);
      return done(rows, due, `Sabse ${spec.pick === 'min' ? 'kam' : 'zyada'} baaki ${say(rows)} ka, ${fmtRs(v)}.`);
    }
    case 'qty': {
      // Over a stretch of days: the milk that went. On one day: that day's list. Otherwise: the daily regular.
      let rows;
      let when;
      let unit;
      if (spec.from) {
        rows = salesReport(db, { from: spec.from, to: spec.to, today }).rows.filter((r) => r.litres > 0).map((r) => ({ ...r, q: r.litres }));
        if (spec.slot) rows = rows.filter((r) => rep.list.find((c) => c.id === r.id)?.slot === spec.slot);
        when = `${spec.period ? `${spec.period} (${fmtSpan(spec.from, spec.to)})` : fmtSpan(spec.from, spec.to)}`;
        unit = (v) => `${v} litre`;
      } else if (spec.date) {
        const d = deliveryList(db, spec.date);
        rows = [...d.morning, ...d.evening].filter((r) => !spec.slot || r.slot === spec.slot).map((r) => ({ ...r, q: r.total }));
        when = spec.date === today ? 'Aaj' : spec.date === addDays(today, 1) ? 'Kal' : fmtDate(spec.date);
        unit = (v) => fmtQty(v);
      } else {
        rows = active.map((r) => ({ ...r, q: r.qty || 0 })).filter((r) => r.q > 0);
        when = 'Roz';
        unit = (v) => fmtQty(v);
      }
      rows.sort((a, b) => b.q - a.q || a.name.localeCompare(b.name));
      const value = (r) => unit(r.q);
      if (!rows.length) return done(rows, value, `${when} kisi ${slotSaid}grahak ko doodh nahi${spec.from ? ' gaya' : ' jaata'}.`);
      if (spec.value != null) {
        const hit = rows.filter((r) => test(r.q));
        if (!hit.length) return done(hit, value, `${when} kisi ko ${fmtQty(spec.value)}${opHi} doodh nahi ${spec.from ? 'gaya' : 'jaata'}.`);
        return done(hit, value, `${when} ${fmtQty(spec.value)}${opHi} doodh ${grahak(hit.length)} ko: ${say(hit, spec.op === 'eq' ? null : value)}.`);
      }
      const { rows: top, v } = pickRows(rows, (r) => r.q);
      return done(top, value, `${when} sabse ${spec.pick === 'min' ? 'kam' : 'zyada'} doodh ${say(top)} ko${spec.from ? ' gaya' : ''}, ${unit(v)}.`);
    }
    default:
      return done([], () => '', 'Samajh nahi aaya.');
  }
}

export function customersReadback(rep, { slot = null, filter = null, names = false } = {}) {
  const first = (n) => n.split(' ')[0];
  const some = (arr, k = 12) => `${arr.slice(0, k).join(', ')}${arr.length > k ? ` aur ${arr.length - k} aur` : ''}`;
  const g = (n) => `${n} grahak`;
  if (!rep.total) return 'Abhi koi grahak nahi hai. "Naya grahak ..." bolkar jodiye.';
  if (filter === 'stopped') {
    const say = rep.stopped.length
      ? `${rep.stopped.length} ${rep.stopped.length === 1 ? 'grahak ka' : 'grahakon ka'} doodh band hai: ${some(rep.stopped.map((c) => `${c.name} (${fmtDate(c.stoppedFrom)} se)`), 8)}.`
      : 'Kisi grahak ka doodh band nahi hai, sabko roz jaata hai.';
    return rep.offToday.length ? `${say} Aaj ki chhutti: ${some(rep.offToday.map(first), 8)}.` : say;
  }
  if (slot) {
    const these = rep.list.filter((c) => !c.stoppedFrom && c.slot === slot);
    if (!these.length) return `${slotHi(slot)[0].toUpperCase()}${slotHi(slot).slice(1)} ka koi grahak nahi hai.`;
    return `${slotHi(slot)[0].toUpperCase()}${slotHi(slot).slice(1)} ke ${g(these.length)}: ${some(these.map((c) => first(c.name)))}. Roz ${rep.litres[slot]} litre.`;
  }
  let say = `Kul ${g(rep.total)} hain: ${rep.morning} subah, ${rep.evening} shaam${rep.stopped.length ? `, ${rep.stopped.length} ka doodh band` : ''}. Roz ${rep.litres.all} litre.`;
  if (names) say += ` Naam: ${some(rep.list.map((c) => first(c.name)))}.`;
  return say;
}

// Everything the AI may use to answer a question no form covers, as plain labelled lines. Its answer
// may only use numbers from here (or from the question): it looks things up, it never works out a figure.
// Phone numbers are left out: they are not needed to answer, and stay on this server.
export function businessFacts(db, today, { maxCustomers = 200 } = {}) {
  const rep = customersReport(db, today);
  const month = { from: `${monthOf(today)}-01`, to: today };
  const prev = prevMonth(monthOf(today));
  const cur = salesReport(db, { ...month, today });
  const old = salesReport(db, { from: `${prev}-01`, to: addDays(month.from, -1), today });
  const byId = new Map(cur.rows.map((r) => [r.id, r]));
  const owing = rep.list.filter((c) => c.balance > 0.5);
  const ahead = rep.list.filter((c) => c.balance < -0.5);
  const overdue = pendingList(db, today);
  const rates = new Map();
  for (const c of rep.list.filter((x) => !x.stoppedFrom)) rates.set(c.rate, (rates.get(c.rate) || 0) + 1);
  const day = (d) => {
    const x = deliveryList(db, d);
    return `subah ${x.totals.morning} litre ${x.morning.length} ghar, shaam ${x.totals.evening} litre ${x.evening.length} ghar, chhutti: ${x.skipped.map((i) => i.name).join(', ') || 'koi nahi'}`;
  };
  const pays = db.prepare("SELECT customer_id, date, amount, mode FROM payments WHERE status='confirmed' ORDER BY date DESC, id DESC").all();
  const lastPay = new Map();
  for (const p of pays) if (!lastPay.has(p.customer_id)) lastPay.set(p.customer_id, p);
  const names = (arr) => arr.map((c) => c.name).join(', ') || 'koi nahi';
  const monthPays = pays.filter((p) => p.date >= month.from && p.date <= today);
  const by = (mode) => names(rep.list.filter((c) => monthPays.some((p) => p.customer_id === c.id && p.mode === mode)));
  const lines = [
    `Aaj: ${fmtDate(today)} ${today.slice(0, 4)}.`,
    `Grahak: ${rep.total} (subah ${rep.morning}, shaam ${rep.evening}, doodh band ${rep.stopped.length}).`,
    `Doodh band wale grahak: ${rep.stopped.map((c) => `${c.name} (${fmtDate(c.stoppedFrom)} se)`).join(', ') || 'koi nahi'}.`,
    `Roz ka regular doodh: ${rep.litres.all} litre (subah ${rep.litres.morning}, shaam ${rep.litres.evening}).`,
    `Rate: ${[...rates].sort((a, b) => b[1] - a[1]).map(([r, n]) => `${fmtRs(r)}/litre ${n} grahak`).join('; ') || 'koi nahi'}.`,
    `Aaj ki delivery: ${day(today)}.`,
    `Kal ki delivery: ${day(addDays(today, 1))}.`,
    `Is mahine (${fmtSpan(month.from, month.to)}): doodh ${cur.litres} litre, ${fmtRs(cur.amount)} ka; payment aaye ${fmtRs(cur.received)}.`,
    `Is mahine UPI se diya: ${by('upi')}. Cash se diya: ${by('cash')}.`,
    `Pichhla mahina (${fmtMonth(prev)}): doodh ${old.litres} litre, ${fmtRs(old.amount)} ka; payment aaye ${fmtRs(old.received)}.`,
    `Pichhle mahine tak ka baaki (jo ab mil jaana chahiye tha): ${fmtRs(round2(overdue.reduce((t, c) => t + c.due, 0)))}, ${overdue.length} grahakon ka.`,
    `Kul baaki aaj tak (is mahine ka chalu doodh milakar): ${fmtRs(round2(owing.reduce((t, c) => t + c.balance, 0)))}, ${owing.length} grahakon ka.`,
    `Advance jama (doodh se zyada paisa diya): ${ahead.map((c) => `${c.name} ${fmtRs(-c.balance)}`).join(', ') || 'kisi ka nahi'}.`,
    'Har grahak:',
    ...rep.list.slice(0, maxCustomers).map((c) => {
      const m = byId.get(c.id);
      const p = lastPay.get(c.id);
      const due = overdue.find((o) => o.id === c.id);
      return [`${c.name}: ${c.stoppedFrom ? `doodh band ${fmtDate(c.stoppedFrom)} se` : `roz ${c.qty} litre ${slotHi(c.slot)}`}`, `rate ${fmtRs(c.rate)}`, `grahak ${fmtDate(c.since)} se`,
        c.balance > 0.5 ? `kul baaki ${fmtRs(c.balance)}` : c.balance < -0.5 ? `advance ${fmtRs(-c.balance)}` : 'hisaab clear',
        `pichhle mahine tak ka baaki ${due ? fmtRs(due.due) : 'kuch nahi'}`,
        `is mahine doodh ${m?.litres || 0} litre`, `is mahine diye ${fmtRs(m?.received || 0)}`,
        `aakhri payment ${p ? `${fmtRs(p.amount)} ${p.mode === 'upi' ? 'UPI' : 'cash'} ${fmtDate(p.date)}` : 'koi nahi'}`].join(', ') + '.';
    }),
  ];
  if (rep.list.length > maxCustomers) lines.push(`(Aur ${rep.list.length - maxCustomers} grahak, yahan nahi likhe.)`);
  return lines.join('\n');
}

// What the app says back for read-only questions: the answer itself.
export function pendingReadback(list) {
  if (!list.length) return 'Pichhle mahine tak sabka paisa aa gaya hai. Kisi ka baaki nahi.';
  const total = round2(list.reduce((s, p) => s + p.due, 0));
  return `${list.length} ${list.length === 1 ? 'grahak' : 'grahakon'} ka kul ${fmtRs(total)} baaki hai. Sabse zyada ${list[0].name} ka, ${fmtRs(list[0].due)}.`;
}

// "Kal subah 31 litre, 24 ghar. Shaam 9 litre, 7 ghar. 2 ghar band: Ramesh, Pooja. Badlaav: Suresh +2 L paid extra."
export function deliveryReadback(day, { today, slot = null, customer = null }) {
  const when = day.date === today ? 'Aaj' : day.date === addDays(today, 1) ? 'Kal' : day.date === addDays(today, -1) ? 'Beete kal' : `${fmtDate(day.date)} ko`;
  const first = (n) => n.split(' ')[0];
  if (customer) {
    const off = day.skipped.find((i) => i.id === customer.id);
    if (off) return `${when} ${customer.name} ko doodh nahi jayega${off.skipBy ? `, ${off.skipBy} ne darj kiya tha` : ''}.`;
    const it = [...day.morning, ...day.evening].find((i) => i.id === customer.id);
    if (!it) return `${when} ${customer.name} ki koi delivery nahi hai.`;
    return `${when} ${customer.name} ko ${slotHi(it.slot)} ${fmtQty(it.total)} jayega${it.tags.length ? `: ${it.tags.join(', ')}` : ', regular'}.`;
  }
  const slots = slot ? [slot] : ['morning', 'evening'];
  if (slots.every((s) => !day[s].length)) return `${when} ${slot ? `${slotHi(slot)} ` : ''}koi delivery nahi hai.`;
  const parts = slots.map((s, k) => `${k ? slotHi(s)[0].toUpperCase() + slotHi(s).slice(1) : slotHi(s)} ${day.totals[s]} litre, ${day[s].length} ghar.`);
  let say = `${when} ${parts.join(' ')}`;
  const off = day.skipped.filter((i) => slots.includes(i.slot));
  if (off.length) say += ` ${off.length} ghar band: ${off.slice(0, 3).map((i) => first(i.name)).join(', ')}${off.length > 3 ? ` aur ${off.length - 3} aur` : ''}.`;
  const changed = slots.flatMap((s) => day[s]).filter((i) => i.tags.length);
  if (changed.length) say += ` Badlaav: ${changed.slice(0, 2).map((i) => `${first(i.name)} ${i.tags[0]}`).join('; ')}${changed.length > 2 ? `, aur ${changed.length - 2} aur` : ''}.`;
  return say;
}

// Count the milk that went out and value replacement litres at their original skip rates.
export function salesReport(db, { from, to, customerId = null, today }) {
  const ids = customerId ? db.prepare('SELECT id, active FROM customers WHERE id=?').all(customerId)
    : db.prepare('SELECT id, active FROM customers ORDER BY name').all();
  const rows = [];
  for (const { id, active } of ids) {
    const ctx = loadCustomerContext(db, id);
    let litres = 0; let amount = 0; let days = 0; let offDays = 0;
    let hasCompensation = false;
    const received = round2(ctx.payments.filter((x) => x.date >= from && x.date <= to).reduce((t, x) => t + x.amount, 0));
    for (const date of eachDay(from, to)) {
      if (!active && date > today) continue;
      const p = dayPlan(ctx, date);
      if (!p) continue;
      if (p.skip && p.qty > 0) offDays += 1;
      const q = deliveredLitres(p);
      if (q > 0) days += 1;
      litres += q;
      const replacementLitres = p.extras.reduce((sum, extra) => sum + (extra.purpose === 'compensation' ? extra.qty : 0), 0);
      if (replacementLitres > 0) hasCompensation = true;
      amount += (q - replacementLitres) * (p.rate ?? 0);
    }
    if (hasCompensation) amount += compensationChargeForRange(ctx, from, !active && today < to ? today : to);
    if (litres > 0 || offDays > 0 || received > 0) rows.push({ id, name: ctx.customer.name, litres: round3(litres), amount: round2(amount), days, offDays, received });
  }
  rows.sort((a, b) => b.litres - a.litres || a.name.localeCompare(b.name));
  return {
    from, to, rows,
    litres: round3(rows.reduce((t, r) => t + r.litres, 0)),
    amount: round2(rows.reduce((t, r) => t + r.amount, 0)),
    received: round2(rows.reduce((t, r) => t + r.received, 0)),
  };
}

export function salesReadback(rep, { today, customer = null, label = null, measure = null }) {
  const span = fmtSpan(rep.from, rep.to);
  const when = label ? `${label} (${span})` : span;
  if (measure === 'collected') {
    if (customer) {
      const got = rep.rows[0]?.received || 0;
      return got > 0 ? `${when} ${customer.name} se ${fmtRs(got)} aaye.` : `${when} ${customer.name} se koi payment nahi aaya.`;
    }
    const payers = rep.rows.filter((r) => r.received > 0).sort((a, b) => b.received - a.received);
    if (!payers.length) return `${when} koi payment nahi aaya.`;
    return `${when} ${fmtRs(rep.received)} aaye, ${payers.length} ${payers.length === 1 ? 'grahak' : 'grahakon'} se. Sabse zyada ${payers[0].name} se, ${fmtRs(payers[0].received)}.`;
  }
  const future = rep.from > today;
  const verb = future ? 'jayega' : 'gaya';
  if (customer) {
    const r = rep.rows[0];
    if (!r || r.litres <= 0) return `${when} ${customer.name} ko koi doodh nahi ${verb}.`;
    return `${when} ${customer.name} ko ${r.litres} litre doodh ${verb}, ${fmtRs(r.amount)} ka.${r.offDays ? ` ${r.offDays} din band ${future ? 'rahega' : 'raha'}.` : ''}`;
  }
  const buyers = rep.rows.filter((r) => r.litres > 0);
  if (!buyers.length) return `${when} koi doodh nahi ${verb}.`;
  return `${when} kul ${rep.litres} litre doodh ${verb}, ${fmtRs(rep.amount)} ka, ${buyers.length} ${buyers.length === 1 ? 'grahak' : 'grahakon'} ko. Sabse zyada ${buyers[0].name} ko, ${buyers[0].litres} litre.`;
}

export function billReadback(name, st) {
  if (st.closing > 0) return `${name} ka ${fmtMonth(st.month)} tak ${fmtRs(st.closing)} baaki hai.`;
  if (st.closing < 0) return `${name} ka ${fmtRs(-st.closing)} advance jama hai.`;
  return `${name} ka ${fmtMonth(st.month)} ka poora hisaab clear hai.`;
}

export function pendingList(db, today) {
  const rows = db.prepare('SELECT id FROM customers WHERE active=1').all();
  const lastMonth = prevMonth(monthOf(today));
  return rows.map(({ id }) => customerSummary(db, id, today))
    .map((c) => ({ id: c.id, name: c.name, phone: c.phone, due: c.lastMonthDue, running: c.runningThisMonth, balance: c.balance, lastMonth }))
    .filter((c) => c.due > 0.5)
    .sort((a, b) => b.due - a.due);
}
