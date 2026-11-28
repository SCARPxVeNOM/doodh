// Turns a parsed command into: a read-back the family can hear, the questions
// still needed, and – only after confirmation – dated records in the shared ledger.

import { audit, tx } from './db.js';
import { addDays, dateRange, eachDay, fmtDate, fmtDates, fmtMonth, fmtSpan, monthOf, parseISO, prevMonth, toISO } from './dates.js';
import { loadCustomerContext, dayPlan, compensationEligible, computeLedger, rateOn } from './ledger.js';

export const fmtQty = (q) => {
  if (q == null) return 'regular quantity';
  const named = { 0.25: 'paav (0.25 L)', 0.5: 'aadha litre (0.5 L)', 0.75: 'paune litre (0.75 L)', 1.5: 'dedh litre (1.5 L)', 2.5: 'dhai litre (2.5 L)' };
  return named[q] || `${q} L`;
};
export const fmtRs = (n) => { const v = Number(n); return `₹${v.toLocaleString('en-IN', Number.isInteger(v) ? {} : { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`; };
const slotHi = (s) => (s === 'evening' ? 'shaam' : 'subah');

/* ---------------- Questions for missing details ---------------- */

export function questions(cmd, customers, today) {
  const qs = [];
  for (const f of cmd.missing) {
    if (f === 'customer') {
      const opts = (cmd.candidates?.length ? cmd.candidates : customers).map((c) => ({ value: c.id, label: c.name }));
      qs.push({ field: 'customer', question: cmd.several ? 'Do grahakon ke naam sune. Abhi kiske liye? Doosre ke liye alag se boliye.' : cmd.candidates?.length ? 'Kaunse customer? Naam milte-julte hain.' : cmd.heardName ? `${cmd.heardName} naam ka koi grahak nahi mila. Kis grahak ki baat hai?` : 'Kis customer ke liye?', options: opts, kind: 'select' });
    }
    if (f === 'purpose') qs.push({ field: 'purpose', question: 'Yeh extra doodh paise wala hai ya compensation (chhoote doodh ke badle)?', options: [{ value: 'paid', label: 'Paid extra' }, { value: 'compensation', label: 'Compensation' }] });
    if (f === 'mode') qs.push({ field: 'mode', question: 'Cash mein diye ya UPI se?', options: [{ value: 'cash', label: 'Cash' }, { value: 'upi', label: 'UPI' }] });
    if (f === 'duration') qs.push({ field: 'duration', question: `Kya ${fmtQty(cmd.qty)} hamesha ke liye hai, ya sirf kuch din?`, options: [{ value: 'ongoing', label: 'Hamesha (ongoing)' }, { value: '1', label: 'Sirf 1 din' }, { value: '3', label: '3 din' }, { value: '7', label: '7 din' }] });
    if (f === 'start_date') qs.push({ field: 'start_date', question: `${cmd.days} din kab se shuru?`, options: [{ value: today, label: `Aaj (${fmtDate(today)})` }, { value: addDays(today, 1), label: `Kal (${fmtDate(addDays(today, 1))})` }], kind: 'date' });
    if (f === 'dates') qs.push({ field: 'dates', question: 'Kis tareekh ke liye?', options: [{ value: today, label: `Aaj (${fmtDate(today)})` }, { value: addDays(today, 1), label: `Kal (${fmtDate(addDays(today, 1))})` }], kind: 'date' });
    if (f === 'effective_from') qs.push({ field: 'effective_from', question: 'Naya rate kab se lagega?', options: [{ value: addDays(today, 1), label: `Kal se (${fmtDate(addDays(today, 1))})` }, { value: `${monthOf(addDays(`${monthOf(today)}-28`, 5))}-01`, label: 'Agle mahine ki 1 tareekh se' }], kind: 'date' });
    if (f === 'amount') qs.push({ field: 'amount', question: 'Kitne rupaye mile?', options: [], kind: 'number' });
    if (f === 'rate') qs.push({ field: 'rate', question: 'Rate kitna per litre?', options: [], kind: 'number' });
    if (f === 'qty') qs.push({ field: 'qty', question: 'Roz kitna doodh?', options: [0.25, 0.5, 1, 1.5, 2].map((v) => ({ value: v, label: fmtQty(v) })) });
    if (f === 'slot') qs.push({ field: 'slot', question: 'Subah ya shaam?', options: [{ value: 'morning', label: 'Subah' }, { value: 'evening', label: 'Shaam' }] });
    if (f === 'name') qs.push({ field: 'name', question: 'Customer ka naam?', options: [], kind: 'text' });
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
    if (value === 'ongoing') { c.intent = 'ongoing_qty'; }
    else { c.intent = 'temp_qty'; c.dates = dateRange(c.effective_from || today, Number(value)); }
  } else if (field === 'start_date') { c.dates = dateRange(value, c.days || 1); }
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

export function readback(cmd) {
  const who = cmd.customer?.name || '—';
  const d = cmd.dates?.length ? fmtDates(cmd.dates) : '';
  switch (cmd.intent) {
    case 'skip': return `${who}: ${d} ko doodh band (${cmd.dates?.length || 0} din). Bill mein in dinon ka credit milega.`;
    case 'extra': {
      const p = cmd.purpose === 'compensation' ? 'compensation (pichhle chhoote doodh ke badle, alag charge nahi)' : cmd.purpose === 'paid' ? 'paid extra (bill mein judega)' : 'purpose abhi pata nahi';
      return `${who}: ${d} ko ${fmtQty(cmd.qty)} extra ${cmd.delivered ? 'diya gaya' : 'dena hai'} — ${p}.`;
    }
    case 'temp_qty': return `${who}: ${d} ko ${cmd.dates?.length > 1 ? 'roz ' : ''}${fmtQty(cmd.qty)}${less(cmd)} dena hai. Uske baad regular quantity.`;
    case 'ongoing_qty': return `${who}: ${fmtDate(cmd.effective_from)} se roz ${fmtQty(cmd.qty)}${less(cmd)} (naya regular). Pichhla hisaab nahi badlega.`;
    case 'resume': return `${who}: ${cmd.dates?.length ? `${fmtDates(cmd.dates)} ka` : `${fmtDate(cmd.from)} se aage ke`} skip hatenge, doodh phir se jayega.`;
    case 'qty_change': return `${who}: ${fmtDate(cmd.effective_from)} se ${fmtQty(cmd.qty)}. Kitne din ke liye?`;
    case 'slot_change': return `${who}: ${d} ko doodh ${slotHi(cmd.slot)} ko dena hai (sirf in dinon ke liye).`;
    case 'ongoing_slot': return `${who}: ${fmtDate(cmd.effective_from)} se roz ${slotHi(cmd.slot)} ko delivery.`;
    case 'rate': return `${cmd.all ? 'Common rate wale sab customers' : who}: ${fmtDate(cmd.effective_from || '')} se rate ${fmtRs(cmd.rate)}/litre. Pehle ki tareekhon par purana rate hi lagega.`;
    case 'not_received': return `${who}: ${d} ka doodh nahi mila — ${cmd.qty ? fmtQty(cmd.qty) : 'us din ki quantity'} ka charge nahi lagega (family approval ke baad).`;
    case 'payment': return `${who} se ${fmtRs(cmd.amount)} ${cmd.mode === 'upi' ? 'UPI' : cmd.mode === 'cash' ? 'cash' : ''} mila, ${fmtDate(cmd.date)} ko.`;
    case 'add_customer': return `Naya customer ${cmd.name || '—'}: roz ${fmtQty(cmd.qty)} ${cmd.slot ? slotHi(cmd.slot) : ''}, rate ${cmd.rate ? fmtRs(cmd.rate) : '—'}/litre, ${fmtDate(cmd.start_date)} se.`;
    case 'bill': return `${who} ka ${fmtMonth(cmd.month)} ka bill (parchi) bana rahe hain.`;
    case 'query_pending': return 'Kiska payment baaki hai, dekh rahe hain.';
    case 'query_delivery': return cmd.from ? `${fmtSpan(cmd.from, cmd.to)} ka doodh jod rahe hain.` : `${fmtDate(cmd.date)} ki delivery dekh rahe hain.`;
    default: return 'Samajh nahi aaya. Customer ka naam, tareekh aur kya karna hai — dobara boliye.';
  }
}

/* ---------------- Safety checks before saving ---------------- */

function checks(db, cmd, today) {
  const warnings = [];
  const conflicts = [];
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
  if (cmd.intent === 'not_received') {
    for (const d of cmd.dates) {
      const p = dayPlan(ctx, d);
      if (!p || p.qty <= 0 || p.skip) warnings.push(`${fmtDate(d)} ko delivery thi hi nahi.`);
    }
  }
  return { warnings, conflicts };
}

export function preview(db, cmd, customers, today) {
  cmd = resolve(db, cmd, today);
  const qs = questions(cmd, customers, today);
  const ready = cmd.intent !== 'unknown' && cmd.missing.length === 0;
  if (ready && cmd.intent === 'resume' && !resumeTargets(db, cmd).length) {
    const when = cmd.dates?.length ? `${fmtDates(cmd.dates)} ka` : `${fmtDate(cmd.from)} se aage ka`;
    return { command: cmd, readback: `${cmd.customer.name} ka ${when} koi skip record nahi hai. Doodh waise bhi jayega.`, questions: [], ready: false, warnings: [], conflicts: [], readOnly: true };
  }
  const { warnings, conflicts } = ready ? checks(db, cmd, today) : { warnings: [], conflicts: [] };
  return { command: cmd, readback: readback(cmd), questions: qs, ready, warnings, conflicts, readOnly: ['bill', 'query_pending', 'query_delivery'].includes(cmd.intent) };
}

// Work out what the server knows and the sentence did not say, before the read-back.
function resolve(db, cmd, today) {
  // "aadha litre kam": the customer's usual quantity on that day, less the amount said.
  if (cmd.qtyDelta && cmd.qty == null && cmd.customer?.id) {
    const ctx = loadCustomerContext(db, cmd.customer.id);
    const base = ctx && dayPlan(ctx, cmd.dates?.[0] || cmd.effective_from || today)?.regularQty;
    const q = base != null ? round3(base + cmd.qtyDelta) : 0;
    if (q > 0) return { ...cmd, qty: q, baseQty: base, missing: cmd.missing.filter((m) => m !== 'qty') };
  }
  return cmd;
}

/* ---------------- Commit ---------------- */

/* ---------------- Validation ---------------- */

export const isRealDate = (s) => typeof s === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(s) && toISO(parseISO(s)) === s;
const SAVEABLE = new Set(['skip', 'extra', 'temp_qty', 'ongoing_qty', 'slot_change', 'ongoing_slot', 'rate', 'not_received', 'payment', 'add_customer', 'resume']);
const PER_DAY = new Set(['skip', 'extra', 'temp_qty', 'slot_change', 'not_received']);

// The browser sends the command back to be saved, so every field is checked again here: the ledger
// only ever holds real customers, real dates and sensible amounts. Returns a message, or null if fine.
export function validate(db, cmd, today) {
  if (!cmd || typeof cmd !== 'object' || Array.isArray(cmd)) return 'Command nahi mila.';
  if (!SAVEABLE.has(cmd.intent)) return 'Is command ko save nahi kar sakte.';
  const near = (d) => isRealDate(d) && d >= addDays(today, -400) && d <= addDays(today, 400);
  const num = (v, lo, hi) => typeof v === 'number' && Number.isFinite(v) && v >= lo && v <= hi;
  const slotOk = (v) => v === 'morning' || v === 'evening';
  const QTY = 'Doodh ki matra sahi nahi hai (0.05 se 100 litre).';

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
  }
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
      break;
    case 'not_received':
      if (cmd.qty != null && !num(cmd.qty, 0.05, 100)) return QTY;
      if (cmd.dates.some((d) => d > today)) return 'Jo din abhi aaya hi nahi, uska doodh "nahi mila" nahi ho sakta.';
      break;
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
      if (!near(cmd.start_date)) cmd.start_date = today;
      break;
    }
    default:
  }
  cmd.text = typeof cmd.text === 'string' ? cmd.text.slice(0, 600) : null;
  cmd.aiText = typeof cmd.aiText === 'string' ? cmd.aiText.slice(0, 200) : undefined;
  return null;
}

export function commit(db, cmd, actor, { force = false, today }) {
  const invalid = validate(db, cmd, today);
  if (invalid) return { ok: false, error: invalid, invalid: true };
  if (cmd.missing?.length) return { ok: false, error: 'Kuch details baaki hain.', missing: cmd.missing };
  const { conflicts } = checks(db, cmd, today);
  if (conflicts.length && !force) return { ok: false, conflicts };

  const insEvent = db.prepare('INSERT INTO events (customer_id, type, date, qty, slot, purpose, note, source_text, recorded_by) VALUES (?,?,?,?,?,?,?,?,?)');
  const cid = cmd.customer?.id;
  // The family log shows what was said and, when Sarvam AI restated it, what it was read as.
  const src = cmd.text ? (cmd.aiText ? `${cmd.text} (Sarvam AI: ${cmd.aiText})` : cmd.text) : null;
  const note = readback(cmd);
  // IDs of what this save created, so the family can undo a misheard command straight away.
  const undo = { events: [], payments: [] };
  const addEvent = (type, date, qty, slot, purpose) => {
    undo.events.push(Number(insEvent.run(cid, type, date, qty, slot, purpose, note, src, actor).lastInsertRowid));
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
        const cur = db.prepare('SELECT * FROM schedules WHERE customer_id=? AND effective_from<=? ORDER BY effective_from DESC, id DESC LIMIT 1').get(cid, cmd.effective_from)
          || db.prepare('SELECT * FROM schedules WHERE customer_id=? ORDER BY effective_from, id LIMIT 1').get(cid);
        db.prepare('INSERT INTO schedules (customer_id, qty, slot, effective_from, created_by) VALUES (?,?,?,?,?)')
          .run(cid, cmd.intent === 'ongoing_qty' ? cmd.qty : cur.qty, cmd.intent === 'ongoing_slot' ? cmd.slot : (cmd.slot || cur.slot), cmd.effective_from, actor);
        break;
      }
      case 'rate': {
        const targets = cmd.all ? commonRateCustomers(db, cmd.effective_from) : [cid];
        const ins = db.prepare('INSERT INTO rates (customer_id, rate, effective_from, created_by) VALUES (?,?,?,?)');
        for (const t of targets) ins.run(t, cmd.rate, cmd.effective_from, actor);
        audit(db, actor, 'rate', cmd.all ? null : cid, { text: note, customers: targets.length });
        return { ok: true, message: cmd.all ? `${targets.length} customers ka rate update hua.` : 'Rate save ho gaya.' };
      }
      case 'payment':
        undo.payments.push(Number(db.prepare('INSERT INTO payments (customer_id, date, amount, mode, reference, source_text, recorded_by) VALUES (?,?,?,?,?,?,?)')
          .run(cid, cmd.date, cmd.amount, cmd.mode, cmd.reference || null, src, actor).lastInsertRowid));
        break;
      case 'resume': {
        const rows = resumeTargets(db, cmd);
        if (!rows.length) return { ok: false, error: 'Koi skip nahi mila, doodh waise bhi jayega.' };
        const voidIt = db.prepare("UPDATE events SET status='voided', voided_by=?, voided_at=datetime('now') WHERE id=?");
        for (const r of rows) voidIt.run(actor, r.id);
        audit(db, actor, 'resume', cid, { text: note, source: src });
        return { ok: true, message: `${cmd.customer.name}: ${fmtDates(rows.map((r) => r.date))} ka skip hata diya. Doodh jayega.` };
      }
      case 'add_customer': {
        const r = db.prepare('INSERT INTO customers (name, phone, start_date, created_by) VALUES (?,?,?,?)').run(cmd.name, cmd.phone || null, cmd.start_date, actor);
        const id = Number(r.lastInsertRowid);
        db.prepare('INSERT INTO schedules (customer_id, qty, slot, effective_from, created_by) VALUES (?,?,?,?,?)').run(id, cmd.qty, cmd.slot, cmd.start_date, actor);
        db.prepare('INSERT INTO rates (customer_id, rate, effective_from, created_by) VALUES (?,?,?,?)').run(id, cmd.rate, cmd.start_date, actor);
        audit(db, actor, 'add_customer', id, { text: note, source: src });
        return { ok: true, message: `${cmd.name} add ho gaye.`, customerId: id };
      }
      default:
        return { ok: false, error: 'Is command ko save nahi kar sakte.' };
    }
    audit(db, actor, cmd.intent, cid, { text: note, source: src, forced: force && conflicts.length > 0 });
    return { ok: true, message: 'Save ho gaya. Dono phone par dikhega.', undo };
  });
}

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
    ...ctx.schedules.filter((s) => s.effective_from > today).map((s) => ({ kind: 'schedule', date: s.effective_from, text: `${fmtQty(s.qty)} ${slotHi(s.slot)}` })),
    ...ctx.rates.filter((r) => r.effective_from > today).map((r) => ({ kind: 'rate', date: r.effective_from, text: `Rate ${fmtRs(r.rate)}/L` })),
  ];
  const { months, closing } = computeLedger(ctx, today);
  const cur = months.at(-1);
  const prevClosing = months.length > 1 ? months.at(-2).closing : 0;
  return {
    ...ctx.customer,
    qty: sched?.qty ?? null,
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

// Milk that went out over a stretch of days and what it is worth at each day's rate. Same rules as
// the bill: a skipped or not-received day counts zero, extras and compensation count, so a whole
// month here equals that month's charges on the bill.
export function salesReport(db, { from, to, customerId = null, today }) {
  const ids = customerId ? db.prepare('SELECT id, active FROM customers WHERE id=?').all(customerId)
    : db.prepare('SELECT id, active FROM customers ORDER BY name').all();
  const rows = [];
  for (const { id, active } of ids) {
    const ctx = loadCustomerContext(db, id);
    let litres = 0; let amount = 0; let days = 0; let offDays = 0;
    const received = round2(ctx.payments.filter((x) => x.date >= from && x.date <= to).reduce((t, x) => t + x.amount, 0));
    for (const date of eachDay(from, to)) {
      if (!active && date > today) continue;
      const p = dayPlan(ctx, date);
      if (!p) continue;
      if (p.skip && p.qty > 0) offDays += 1;
      let q = p.skip ? 0 : p.qty;
      if (!p.skip && p.notReceived) q -= p.notReceived.qty ?? p.qty;
      q = Math.max(0, q) + p.extras.reduce((t, e) => t + e.qty, 0);
      if (q > 0) days += 1;
      litres += q;
      amount += q * (p.rate ?? 0);
    }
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
