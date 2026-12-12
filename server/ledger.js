// Deterministic billing. Money is never guessed: every rupee shown to the
// family comes from these functions, which read only dated records.
//
// Closing = Opening + Regular charges + Paid extras − Skip credits
//           + Compensation reversals − Not-received credits − Payments

import { eachDay, monthOf, monthStart, monthEnd, nextMonth } from './dates.js';

const round2 = (n) => Math.round(n * 100) / 100;
const litres = (n) => Math.round(n * 1000) / 1000;

// Everything the ledger needs about one customer, loaded once.
export function loadCustomerContext(db, customerId) {
  const customer = db.prepare('SELECT * FROM customers WHERE id = ?').get(customerId);
  if (!customer) return null;
  const schedules = db.prepare("SELECT * FROM schedules WHERE customer_id = ? AND status = 'confirmed' ORDER BY effective_from, id").all(customerId);
  const rates = db.prepare("SELECT * FROM rates WHERE customer_id = ? AND status = 'confirmed' ORDER BY effective_from, id").all(customerId);
  const events = db.prepare("SELECT * FROM events WHERE customer_id = ? AND status = 'confirmed' ORDER BY date, id").all(customerId);
  const payments = db.prepare("SELECT * FROM payments WHERE customer_id = ? AND status = 'confirmed' ORDER BY date, id").all(customerId);
  return buildContext({ customer, schedules, rates, events, payments });
}

// Index events by date so each day is O(1). Exported for unit tests.
export function buildContext({ customer, schedules, rates, events, payments }) {
  const byDate = new Map();
  for (const e of events) {
    if (!byDate.has(e.date)) byDate.set(e.date, []);
    byDate.get(e.date).push(e);
  }
  return { customer, schedules, rates, events, payments, byDate };
}

// Latest row whose effective_from is on or before the date.
function effective(rows, date) {
  let found = null;
  for (const r of rows) {
    if (r.effective_from <= date) found = r;
    else break;
  }
  return found;
}

export const rateOn = (ctx, date) => effective(ctx.rates, date)?.rate ?? null;

// What should happen for this customer on this date, after applying exceptions.
export function dayPlan(ctx, date) {
  if (date < ctx.customer.start_date) return null;
  const sched = effective(ctx.schedules, date);
  if (!sched) return null;
  const evs = ctx.byDate.get(date) || [];
  let qty = sched.qty;
  let slot = sched.slot;
  const notes = [];
  // Last confirmed override wins if the family recorded more than one.
  for (const e of evs) {
    if (e.type === 'temp_qty') { qty = e.qty; notes.push(e.note); }
    if (e.type === 'slot_change') { slot = e.slot; notes.push(e.note); }
  }
  const skip = evs.find((e) => e.type === 'skip') || null;
  const notReceived = evs.find((e) => e.type === 'not_received') || null;
  const extras = evs.filter((e) => e.type === 'extra');
  return {
    date,
    regularQty: sched.qty,
    regularSlot: sched.slot,
    qty,
    slot,
    skip,
    notReceived,
    extras,
    rate: rateOn(ctx, date),
    notes: notes.filter(Boolean),
  };
}

function missingRegularLitres(plan) {
  return plan.notReceived ? Math.min(plan.qty, plan.notReceived.qty ?? plan.qty) : 0;
}

// Regular deliveries are assumed unless the owner records an exception. A skip
// cancels the scheduled milk; a separately recorded extra is still delivered.
export function deliveredLitres(plan) {
  const regular = plan.skip ? 0 : plan.qty - missingRegularLitres(plan);
  return litres(regular + plan.extras.reduce((total, extra) => total + extra.qty, 0));
}

// A replacement litre reverses the original skip credit, even after a rate change.
function settleSkippedMilk(plan, skipLots) {
  const { date, qty, rate } = plan;
  if (plan.skip && qty > 0) skipLots.push({ date, rate, remaining: qty });
  const entries = [];
  const warnings = [];
  for (const extra of plan.extras) {
    if (extra.purpose !== 'compensation') continue;
    let need = extra.qty;
    const matched = [];
    for (const lot of skipLots) {
      if (need <= 0) break;
      if (lot.remaining <= 0 || lot.date >= date) continue;
      const take = Math.min(lot.remaining, need);
      lot.remaining = litres(lot.remaining - take);
      need = litres(need - take);
      matched.push({ skipDate: lot.date, qty: take, rate: lot.rate, amount: round2(take * lot.rate) });
    }
    if (need > 0) warnings.push(`Compensation on ${date} is ${need} L more than the skipped milk available; that part is not billed.`);
    entries.push({ date, qty: extra.qty, matched, reversal: round2(matched.reduce((s, x) => s + x.amount, 0)) });
  }
  return { entries, warnings };
}

// The lot pool depends only on exception dates. A short report can recover an
// older credit without rebuilding every monthly bill since the customer joined.
export function compensationChargeForRange(ctx, from, to) {
  const skipLots = [];
  let amount = 0;
  for (const date of [...ctx.byDate.keys()].sort()) {
    if (date > to) break;
    const events = ctx.byDate.get(date);
    if (!events.some((e) => e.type === 'skip' || (e.type === 'extra' && e.purpose === 'compensation'))) continue;
    const plan = dayPlan(ctx, date);
    if (plan?.rate == null) continue;
    const { entries } = settleSkippedMilk(plan, skipLots);
    if (date >= from) amount += entries.reduce((s, x) => s + x.reversal, 0);
  }
  return round2(amount);
}

// Compute statements month by month from the customer's start up to `throughDate`.
// Opening balances chain from the previous month, so carry-forward is automatic.
export function computeLedger(ctx, throughDate) {
  const months = [];
  const skipLots = []; // FIFO pool of skipped litres still eligible for compensation
  let opening = 0;
  if (throughDate < ctx.customer.start_date) return { months, skipLots, closing: 0 };

  for (let m = monthOf(ctx.customer.start_date); m <= monthOf(throughDate); m = nextMonth(m)) {
    const from = m === monthOf(ctx.customer.start_date) ? ctx.customer.start_date : monthStart(m);
    const to = m === monthOf(throughDate) ? throughDate : monthEnd(m);
    const st = statementForRange(ctx, m, from, to, opening, skipLots);
    months.push(st);
    opening = st.closing;
  }
  return { months, skipLots, closing: opening };
}

function statementForRange(ctx, month, from, to, opening, skipLots) {
  const regularByRate = new Map();
  const paidExtras = [];
  const skips = [];
  const compensations = [];
  const notReceived = [];
  const warnings = [];
  let totalDelivered = 0;

  for (const date of eachDay(from, to)) {
    const p = dayPlan(ctx, date);
    if (!p) continue;
    totalDelivered += deliveredLitres(p);
    const rate = p.rate;
    if (rate == null) {
      warnings.push(`No rate set on ${date}; that day is not billed.`);
      continue;
    }

    if (p.qty > 0) {
      const key = String(rate);
      const g = regularByRate.get(key) || { rate, litres: 0, days: 0, from: date, to: date };
      g.litres = litres(g.litres + p.qty);
      g.days += 1;
      g.to = date;
      regularByRate.set(key, g);
    }

    if (p.skip && p.qty > 0) {
      skips.push({ date, qty: p.qty, rate, amount: round2(p.qty * rate) });
    } else if (p.notReceived && p.qty > 0) {
      const q = missingRegularLitres(p);
      notReceived.push({ date, qty: q, rate, amount: round2(q * rate) });
    }

    for (const e of p.extras) {
      if (e.purpose === 'paid') {
        paidExtras.push({ date, qty: e.qty, rate, amount: round2(e.qty * rate) });
      }
    }
    if (p.skip || p.extras.length) {
      const settled = settleSkippedMilk(p, skipLots);
      compensations.push(...settled.entries);
      warnings.push(...settled.warnings);
    }
  }

  const payments = ctx.payments
    .filter((x) => x.date >= from && x.date <= to)
    .map((x) => ({ id: x.id, date: x.date, amount: x.amount, mode: x.mode, reference: x.reference }));

  const regular = [...regularByRate.values()].map((g) => ({ ...g, amount: round2(g.litres * g.rate) }));
  const sum = (arr, k) => round2(arr.reduce((s, x) => s + x[k], 0));
  const totals = {
    regular: sum(regular, 'amount'),
    paidExtras: sum(paidExtras, 'amount'),
    skipCredits: sum(skips, 'amount'),
    compensationReversals: sum(compensations, 'reversal'),
    notReceivedCredits: sum(notReceived, 'amount'),
    payments: sum(payments, 'amount'),
  };
  const monthCharges = round2(totals.regular + totals.paidExtras - totals.skipCredits
    + totals.compensationReversals - totals.notReceivedCredits);
  const payable = round2(opening + monthCharges);
  const closing = round2(payable - totals.payments);

  return {
    month, from, to, opening: round2(opening),
    regular, paidExtras, skips, compensations, notReceived, payments,
    totals, monthCharges, payable, closing, warnings,
    litresDelivered: litres(totalDelivered),
  };
}

// Litres skipped but not yet compensated, up to a date. Used to validate a
// compensation entry before it is saved.
export function compensationEligible(ctx, date) {
  const { skipLots } = computeLedger(ctx, date);
  return litres(skipLots.filter((l) => l.date < date).reduce((s, l) => s + l.remaining, 0));
}

export function statementFor(ctx, month, throughDate) {
  const end = monthEnd(month) < throughDate ? monthEnd(month) : throughDate;
  const { months } = computeLedger(ctx, end);
  return months.find((s) => s.month === month) || null;
}
