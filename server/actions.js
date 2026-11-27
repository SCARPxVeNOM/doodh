// Turns a parsed command into: a read-back the family can hear, the questions
// still needed, and – only after confirmation – dated records in the shared ledger.

import { audit, tx } from './db.js';
import { addDays, dateRange, fmtDate, fmtDates, fmtMonth, monthOf, prevMonth } from './dates.js';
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
      qs.push({ field: 'customer', question: cmd.candidates?.length ? 'Kaunse customer? Naam milte-julte hain.' : 'Kis customer ke liye?', options: opts, kind: 'select' });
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
  else if (field === 'qty' || field === 'rate' || field === 'amount') { c[field] = Number(value); if (field === 'qty') c.confirmPaav = false; }
  else c[field] = value;
  return c;
}

/* ---------------- Read-back (spoken + shown) ---------------- */

export function readback(cmd) {
  const who = cmd.customer?.name || '—';
  const d = cmd.dates?.length ? fmtDates(cmd.dates) : '';
  switch (cmd.intent) {
    case 'skip': return `${who}: ${d} ko doodh band (${cmd.dates?.length || 0} din). Bill mein in dinon ka credit milega.`;
    case 'extra': {
      const p = cmd.purpose === 'compensation' ? 'compensation (pichhle chhoote doodh ke badle, alag charge nahi)' : cmd.purpose === 'paid' ? 'paid extra (bill mein judega)' : 'purpose abhi pata nahi';
      return `${who}: ${d} ko ${fmtQty(cmd.qty)} extra ${cmd.delivered ? 'diya gaya' : 'dena hai'} — ${p}.`;
    }
    case 'temp_qty': return `${who}: ${d} ko roz ${fmtQty(cmd.qty)} dena hai. Uske baad regular quantity.`;
    case 'ongoing_qty': return `${who}: ${fmtDate(cmd.effective_from)} se roz ${fmtQty(cmd.qty)} (naya regular). Pichhla hisaab nahi badlega.`;
    case 'qty_change': return `${who}: ${fmtDate(cmd.effective_from)} se ${fmtQty(cmd.qty)}. Kitne din ke liye?`;
    case 'slot_change': return `${who}: ${d} ko doodh ${slotHi(cmd.slot)} ko dena hai (sirf in dinon ke liye).`;
    case 'ongoing_slot': return `${who}: ${fmtDate(cmd.effective_from)} se roz ${slotHi(cmd.slot)} ko delivery.`;
    case 'rate': return `${cmd.all ? 'Common rate wale sab customers' : who}: ${fmtDate(cmd.effective_from || '')} se rate ${fmtRs(cmd.rate)}/litre. Pehle ki tareekhon par purana rate hi lagega.`;
    case 'not_received': return `${who}: ${d} ka doodh nahi mila — ${cmd.qty ? fmtQty(cmd.qty) : 'us din ki quantity'} ka charge nahi lagega (family approval ke baad).`;
    case 'payment': return `${who} se ${fmtRs(cmd.amount)} ${cmd.mode === 'upi' ? 'UPI' : cmd.mode === 'cash' ? 'cash' : ''} mila, ${fmtDate(cmd.date)} ko.`;
    case 'add_customer': return `Naya customer ${cmd.name || '—'}: roz ${fmtQty(cmd.qty)} ${cmd.slot ? slotHi(cmd.slot) : ''}, rate ${cmd.rate ? fmtRs(cmd.rate) : '—'}/litre, ${fmtDate(cmd.start_date)} se.`;
    case 'bill': return `${who} ka ${fmtMonth(cmd.month)} ka bill (parchi) bana rahe hain.`;
    case 'query_pending': return 'Kiska payment baaki hai, dekh rahe hain.';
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
  const qs = questions(cmd, customers, today);
  const ready = cmd.intent !== 'unknown' && cmd.missing.length === 0;
  const { warnings, conflicts } = ready ? checks(db, cmd, today) : { warnings: [], conflicts: [] };
  return { command: cmd, readback: readback(cmd), questions: qs, ready, warnings, conflicts, readOnly: ['bill', 'query_pending'].includes(cmd.intent) };
}

/* ---------------- Commit ---------------- */

export function commit(db, cmd, actor, { force = false, today }) {
  if (cmd.missing?.length) return { ok: false, error: 'Kuch details baaki hain.', missing: cmd.missing };
  const { conflicts } = checks(db, cmd, today);
  if (conflicts.length && !force) return { ok: false, conflicts };

  const insEvent = db.prepare('INSERT INTO events (customer_id, type, date, qty, slot, purpose, note, source_text, recorded_by) VALUES (?,?,?,?,?,?,?,?,?)');
  const cid = cmd.customer?.id;
  const src = cmd.text || null;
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
    if (p.qty !== p.regularQty) item.tags.push(`Aaj ${fmtQty(p.qty)} (regular ${fmtQty(p.regularQty)})`);
    if (p.slot !== p.regularSlot) item.tags.push(`Aaj ${slotHi(p.slot)} ko`);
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
