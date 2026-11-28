// End-to-end checks through the HTTP API, on an in-memory database with demo data.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';

process.env.DEMO_TODAY = '2026-11-28';
const { openDb } = await import('../server/db.js');
const { seedDemo } = await import('../server/seed.js');
const { createApp } = await import('../server/index.js');

let server;
let base;
const call = async (path, body) => {
  const res = await fetch(base + path, body === undefined ? {} : {
    method: 'POST', headers: { 'content-type': 'application/json', 'x-operator': 'Maa' }, body: JSON.stringify(body),
  });
  return { status: res.status, data: await res.json() };
};
const say = async (text) => (await call('/api/parse', { text })).data;
const idOf = async (name) => (await call('/api/customers')).data.find((c) => c.name.startsWith(name)).id;

before(async () => {
  const db = openDb(':memory:');
  seedDemo(db, process.env.DEMO_TODAY);
  server = createApp(db).listen(0);
  await new Promise((r) => server.once('listening', r));
  base = `http://127.0.0.1:${server.address().port}`;
});
after(() => server.close());

test('a saved skip can be undone in one call, and the bill returns to what it was', async () => {
  const id = await idOf('Amit');
  const before = (await call(`/api/bill/${id}?month=2026-11&full=1`)).data.statement.closing;
  const p = await say('Amit ko agle 2 din doodh mat dena');
  const saved = (await call('/api/commit', { command: p.command })).data;
  assert.equal(saved.ok, true);
  assert.equal(saved.undo.events.length, 2);
  const during = (await call(`/api/bill/${id}?month=2026-11&full=1`)).data.statement.closing;
  assert.ok(during < before, 'skip credit lowers the bill');

  const undone = await call('/api/void', { ...saved.undo, undo: true });
  assert.deepEqual(undone.data, { ok: true, count: 2 });
  const after = (await call(`/api/bill/${id}?month=2026-11&full=1`)).data.statement.closing;
  assert.equal(after, before);

  const again = await call('/api/void', saved.undo);
  assert.equal(again.status, 404, 'already-cancelled records are not cancelled twice');
  const [log] = (await call('/api/activity?limit=1')).data;
  assert.match(log.detail.text, /^Wapas liya: Amit Sharma/);
});

test('a payment save returns its id for undo', async () => {
  const p = await say('Kavita ne 500 cash diye');
  const saved = (await call('/api/commit', { command: p.command })).data;
  assert.equal(saved.undo.payments.length, 1);
  assert.equal((await call('/api/void', { payments: saved.undo.payments })).data.count, 1);
});

test('calendar shows each day the way the bill counts it', async () => {
  const id = await idOf('Ramesh');
  const { data } = await call(`/api/customers/${id}/calendar?month=2026-10`);
  assert.equal(data.days.length, 31);
  const day = (n) => data.days[n - 1];
  assert.equal(day(12).litres, 1);
  assert.equal(day(13).skip, true);
  assert.equal(day(13).litres, 0);
  assert.equal(day(20).litres, 1.5);
  assert.equal(day(20).extras[0].purpose, 'compensation');
  const total = data.days.reduce((s, d) => s + (d.litres || 0), 0);
  assert.equal(total, 28.5); // 31 days, 3 skipped, +0.5 L compensation
});

test('read-only questions are answered in the read-back itself', async () => {
  const pending = await say('Kiska payment pending hai?');
  assert.match(pending.readback, /grahakon ka kul ₹[\d,.]+ baaki hai/);
  assert.ok(pending.pending.every((r) => 'waLink' in r));
  const bill = await say('Ramesh ki parchi bhejo');
  assert.match(bill.readback, /^Ramesh Kumar ka November 2026 tak ₹1,540 baaki hai\.$/);
});

test('finalizing a month with no bill is refused instead of crashing', async () => {
  const id = await idOf('Ramesh');
  const r = await call(`/api/bill/${id}/finalize`, { month: '2019-01' });
  assert.equal(r.status, 400);
  const bad = await call(`/api/bill/${id}/finalize`, { month: 'garbage' });
  assert.equal(bad.status, 400);
});

test('"kal kitna doodh jaana hai" is answered aloud from the same list the delivery tab shows', async () => {
  const day = await say('Kal kitna doodh jaana hai?');
  assert.equal(day.readOnly, true);
  assert.equal(day.delivery.date, '2026-11-29');
  const { morning, evening } = day.delivery.totals;
  assert.ok(day.readback.startsWith(`Kal subah ${morning} litre, ${day.delivery.morning.length} ghar. Shaam ${evening} litre, ${day.delivery.evening.length} ghar.`), day.readback);

  const skip = await say('Ramesh ko kal doodh mat dena');
  const saved = (await call('/api/commit', { command: skip.command })).data;
  const ramesh = await say('Ramesh ko kal kitna doodh jaayega?');
  assert.match(ramesh.readback, /^Kal Ramesh Kumar ko doodh nahi jayega, Maa ne darj kiya tha\.$/);
  const after = await say('Kal kitna doodh jaana hai?');
  assert.match(after.readback, /ghar band: Ramesh/);
  await call('/api/void', { ...saved.undo, undo: true });
});

test('task counts for user testing: voice-only share, median time, undo, and they survive a demo reset', async () => {
  await call('/api/tasks/reset', {});
  const a = (await call('/api/tasks', { intent: 'skip', outcome: 'saved', spoken: 2, ms: 9000 })).data;
  await call('/api/tasks', { intent: 'extra', outcome: 'saved', spoken: 1, tapped: 2, questions: 1, ms: 21000 });
  await call('/api/tasks', { intent: 'query_delivery', outcome: 'answered', spoken: 1, ms: 5000 });
  await call('/api/tasks', { intent: 'payment', outcome: 'cancelled', typed: 1, ms: 4000 });
  assert.equal((await call(`/api/tasks/${a.id}/undo`, {})).status, 200);
  assert.equal((await call('/api/tasks', { outcome: 'maybe' })).status, 400);
  assert.equal((await call('/api/demo/reset', {})).status, 200);
  const s = (await call('/api/tasks')).data;
  assert.deepEqual({ total: s.total, done: s.done, cancelled: s.cancelled, voiceOnly: s.voiceOnly, median: s.medianSeconds, undone: s.undone },
    { total: 4, done: 3, cancelled: 1, voiceOnly: 2, median: 9, undone: 1 });
});

test('"how much milk went" adds up to the same money as the bill, and an unknown name is asked about', async () => {
  const id = await idOf('Ramesh');
  const oct = await say('pichle mahine Ramesh ko kitna doodh gaya');
  const bill = (await call(`/api/bill/${id}?month=2026-10`)).data.statement;
  assert.equal(oct.sales.rows[0].amount, bill.monthCharges);
  assert.match(oct.readback, /28\.5 litre/);

  const stranger = await say('mohit ko kitna dudh becha?');
  assert.equal(stranger.sales, undefined, 'nothing is answered for a name nobody knows');
  assert.equal(stranger.questions[0].field, 'customer');
  assert.match(stranger.questions[0].question, /^Mohit naam ka koi grahak nahi mila/);
  const picked = (await call('/api/answer', { command: stranger.command, field: 'customer', value: id })).data;
  assert.match(picked.readback, /^Is mahine \(1–28 Nov\) Ramesh Kumar ko \d+(\.\d+)? litre doodh gaya/);
});
