// Billing rules from the PRD, as executable checks. Run: npm test
import test from 'node:test';
import assert from 'node:assert/strict';
import { buildContext, computeLedger, statementFor, compensationEligible, dayPlan } from '../server/ledger.js';
import { openDb } from '../server/db.js';
import { commit, deliveryList } from '../server/actions.js';

const cust = (over = {}) => ({ id: 1, name: 'Ramesh', start_date: '2026-11-01', ...over });
const sched = (qty, slot = 'morning', from = '2026-11-01') => ({ qty, slot, effective_from: from });
const rate = (r, from = '2026-11-01') => ({ rate: r, effective_from: from });
let nextId = 1;
const ev = (type, date, extra = {}) => ({ id: nextId++, type, date, status: 'confirmed', ...extra });
const ctxOf = ({ schedules = [sched(1)], rates = [rate(55)], events = [], payments = [], customer = cust() } = {}) =>
  buildContext({ customer, schedules, rates, events, payments });

test('regular month with no exceptions', () => {
  const st = statementFor(ctxOf(), '2026-11', '2026-11-30');
  assert.equal(st.totals.regular, 30 * 55);
  assert.equal(st.closing, 1650);
});

test('PRD §8: skip 13–15 Nov at 1 L/day credits 3 L', () => {
  const events = ['2026-11-13', '2026-11-14', '2026-11-15'].map((d) => ev('skip', d));
  const st = statementFor(ctxOf({ events }), '2026-11', '2026-11-30');
  assert.equal(st.totals.skipCredits, 165);
  assert.equal(st.closing, 1650 - 165);
});

test('PRD §8: partial compensation (0.5 L) reverses only that part of the skip credit', () => {
  const events = [...['2026-11-13', '2026-11-14', '2026-11-15'].map((d) => ev('skip', d)), ev('extra', '2026-11-20', { qty: 0.5, purpose: 'compensation' })];
  const ctx = ctxOf({ events });
  const st = statementFor(ctx, '2026-11', '2026-11-30');
  assert.equal(st.totals.compensationReversals, 27.5);
  assert.equal(st.closing, 1650 - 165 + 27.5);
  assert.equal(compensationEligible(ctx, '2026-11-25'), 2.5);
});

test('refused compensation keeps the full skip deduction', () => {
  const events = ['2026-11-13', '2026-11-14', '2026-11-15'].map((d) => ev('skip', d));
  const st = statementFor(ctxOf({ events }), '2026-11', '2026-11-30');
  assert.equal(st.totals.compensationReversals, 0);
  assert.equal(st.totals.skipCredits, 165);
});

test('paid extra is charged; compensation is not charged as a new order', () => {
  const paid = statementFor(ctxOf({ events: [ev('extra', '2026-11-10', { qty: 1, purpose: 'paid' })] }), '2026-11', '2026-11-30');
  assert.equal(paid.totals.paidExtras, 55);
  const comp = statementFor(ctxOf({ events: [ev('skip', '2026-11-05'), ev('extra', '2026-11-10', { qty: 1, purpose: 'compensation' })] }), '2026-11', '2026-11-30');
  assert.equal(comp.totals.paidExtras, 0);
  assert.equal(comp.closing, 1650); // skip −55, compensation +55: milk ultimately delivered
});

test('compensation cannot exceed skipped milk (no double benefit)', () => {
  const st = statementFor(ctxOf({ events: [ev('skip', '2026-11-05'), ev('extra', '2026-11-10', { qty: 2, purpose: 'compensation' })] }), '2026-11', '2026-11-30');
  assert.equal(st.totals.compensationReversals, 55);
  assert.equal(st.warnings.length, 1);
});

test('PRD §10: future rate change never recalculates past days', () => {
  const ctx = ctxOf({ customer: cust({ start_date: '2026-11-01' }), rates: [rate(55), rate(60, '2026-12-01')] });
  const nov = statementFor(ctx, '2026-11', '2026-12-31');
  const dec = statementFor(ctx, '2026-12', '2026-12-31');
  assert.equal(nov.totals.regular, 30 * 55);
  assert.equal(dec.totals.regular, 31 * 60);
});

test('rate change mid-month is grouped by rate period', () => {
  const st = statementFor(ctxOf({ rates: [rate(55), rate(60, '2026-11-16')] }), '2026-11', '2026-11-30');
  assert.equal(st.regular.length, 2);
  assert.equal(st.totals.regular, 15 * 55 + 15 * 60);
});

test('PRD §11: ₹1,800 bill − ₹1,000 paid = ₹800 carried forward as next opening', () => {
  // 30 days × 1 L × ₹60 = 1800
  const ctx = ctxOf({ rates: [rate(60)], payments: [{ id: 1, date: '2026-11-30', amount: 1000, mode: 'cash' }] });
  const { months } = computeLedger(ctx, '2026-12-01');
  assert.equal(months[0].payable, 1800);
  assert.equal(months[0].closing, 800);
  assert.equal(months[1].opening, 800);
});

test('approved not-received delivery is not charged', () => {
  const st = statementFor(ctxOf({ events: [ev('not_received', '2026-11-18')] }), '2026-11', '2026-11-30');
  assert.equal(st.totals.notReceivedCredits, 55);
  assert.equal(st.litresDelivered, 29);
});

test('physical litres respect partial misses, skips and separately delivered extras', () => {
  const date = '2026-11-01';
  const partial = ev('not_received', date, { qty: 0.5 });
  const paid = ev('extra', date, { qty: 0.25, purpose: 'paid' });
  const scenarios = [
    { events: [partial], litres: 0.5, due: 27.5 },
    { events: [partial, paid], litres: 0.75, due: 41.25 },
    { events: [ev('skip', date), partial, paid], litres: 0.25, due: 13.75 },
  ];
  for (const { events, litres, due } of scenarios) {
    const st = statementFor(ctxOf({ events }), '2026-11', date);
    assert.equal(st.litresDelivered, litres);
    assert.equal(st.closing, due);
  }
  const noRate = statementFor(ctxOf({ rates: [], events: [partial] }), '2026-11', date);
  assert.equal(noRate.litresDelivered, 0.5);
  assert.equal(noRate.closing, 0);
});

test('temporary quantity applies only to its dates; new schedule does not rewrite the past', () => {
  const ctx = ctxOf({ schedules: [sched(1), sched(2, 'morning', '2026-11-21')], events: [ev('temp_qty', '2026-11-05', { qty: 3 })] });
  assert.equal(dayPlan(ctx, '2026-11-05').qty, 3);
  assert.equal(dayPlan(ctx, '2026-11-06').qty, 1);
  assert.equal(dayPlan(ctx, '2026-11-21').qty, 2);
  const st = statementFor(ctx, '2026-11', '2026-11-30');
  assert.equal(st.regular[0].litres, 19 * 1 + 3 + 10 * 2); // 1–20 Nov at 1 L except 5 Nov at 3 L, then 21–30 Nov at 2 L
});

test('one-day timing change moves the customer to the evening list only that day', () => {
  const db = openDb(':memory:');
  db.prepare("INSERT INTO customers (name, start_date) VALUES ('Sunita', '2026-11-01')").run();
  db.prepare("INSERT INTO schedules (customer_id, qty, slot, effective_from) VALUES (1, 0.5, 'morning', '2026-11-01')").run();
  db.prepare("INSERT INTO rates (customer_id, rate, effective_from) VALUES (1, 60, '2026-11-01')").run();
  const r = commit(db, { intent: 'slot_change', missing: [], customer: { id: 1, name: 'Sunita' }, dates: ['2026-11-29'], slot: 'evening' }, 'Maa', { today: '2026-11-28' });
  assert.ok(r.ok);
  assert.equal(deliveryList(db, '2026-11-29').evening.length, 1);
  assert.equal(deliveryList(db, '2026-11-30').morning.length, 1);
});

test('duplicate payment is flagged, not silently saved', () => {
  const db = openDb(':memory:');
  db.prepare("INSERT INTO customers (name, start_date) VALUES ('Amit', '2026-11-01')").run();
  db.prepare("INSERT INTO schedules (customer_id, qty, slot, effective_from) VALUES (1, 1, 'morning', '2026-11-01')").run();
  db.prepare("INSERT INTO rates (customer_id, rate, effective_from) VALUES (1, 60, '2026-11-01')").run();
  const cmd = { intent: 'payment', missing: [], customer: { id: 1, name: 'Amit' }, amount: 1000, mode: 'cash', date: '2026-11-28' };
  assert.ok(commit(db, cmd, 'Bhai', { today: '2026-11-28' }).ok);
  const again = commit(db, cmd, 'Maa', { today: '2026-11-28' });
  assert.equal(again.ok, false);
  assert.equal(again.conflicts.length, 1);
  assert.ok(commit(db, cmd, 'Maa', { today: '2026-11-28', force: true }).ok);
});

test('compensation with no skipped milk is blocked until the family decides', () => {
  const db = openDb(':memory:');
  db.prepare("INSERT INTO customers (name, start_date) VALUES ('Suresh', '2026-11-01')").run();
  db.prepare("INSERT INTO schedules (customer_id, qty, slot, effective_from) VALUES (1, 2, 'evening', '2026-11-01')").run();
  db.prepare("INSERT INTO rates (customer_id, rate, effective_from) VALUES (1, 60, '2026-11-01')").run();
  const r = commit(db, { intent: 'extra', missing: [], customer: { id: 1, name: 'Suresh' }, dates: ['2026-11-13'], qty: 2, purpose: 'compensation' }, 'Maa', { today: '2026-11-28' });
  assert.equal(r.ok, false);
});
