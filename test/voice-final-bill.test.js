import { test } from 'node:test';
import assert from 'node:assert/strict';
import { useTestDairy } from './helpers/test-dairy.js';

const dairy = useTestDairy({ rephrase: null });
const post = async (route, body) => {
  const response = await fetch(dairy.base + route, {
    method: 'POST', headers: { 'content-type': 'application/json', 'x-operator': 'Maa' }, body: JSON.stringify(body),
  });
  return { status: response.status, data: await response.json() };
};
const say = async (text) => (await post('/api/parse', { text })).data;
const rows = (id) => dairy.db.prepare('SELECT version, snapshot FROM bills WHERE customer_id=? ORDER BY version').all(id);

test('a spoken closed-month bill needs confirmation and unchanged versions survive retries across both entry points', async () => {
  const draft = await say('रमेश का पिछले महीने का बिल फाइनल करो');
  assert.equal(draft.command.intent, 'finalize_bill');
  assert.equal(draft.command.month, '2026-10');
  assert.equal(draft.ready, true);
  assert.equal(draft.readOnly, false);
  assert.match(draft.readback, /Ramesh Kumar ka October 2026 ka bill final hoga/);
  assert.match(draft.readback, /28\.5 litre/);
  const id = draft.command.customer.id;
  assert.equal(rows(id).length, 0);
  const request = { command: draft.command };
  const first = await post('/api/commit', request);
  assert.equal(first.status, 200);
  assert.equal(first.data.version, 1);
  assert.match(first.data.message, /Ramesh Kumar ka October 2026 ka bill final ho gaya/);
  const repeated = await Promise.all([post('/api/commit', request), post(`/api/bill/${id}/finalize`, { month: '2026-10' })]);
  assert.ok(repeated.every(({ data }) => data.version === 1));
  const [saved] = rows(id);
  assert.equal(JSON.parse(saved.snapshot).litresDelivered, 28.5);
  assert.equal(rows(id).length, 1);
  assert.equal(dairy.db.prepare("SELECT count(*) n FROM audit WHERE customer_id=? AND action='bill_final'").get(id).n, 1);
});

test('a changed statement with the same closing balance requires a new readback and confirmation', async () => {
  const draft = await say('Amit ka pichhle mahine ka bill final karo');
  const id = draft.command.customer.id;
  assert.equal((await post('/api/commit', { command: draft.command })).data.version, 1);
  const old = JSON.parse(rows(id)[0].snapshot);
  // Milk worth Rs 60 and a matching payment leave the balance untouched.
  dairy.db.prepare("INSERT INTO events(customer_id, type, date, qty, purpose) VALUES (?, 'extra', '2026-10-28', 1, 'paid')").run(id);
  dairy.db.prepare("INSERT INTO payments(customer_id, date, amount, mode) VALUES (?, '2026-10-28', 60, 'cash')").run(id);
  const changed = await (await fetch(dairy.base + '/api/bill/' + id + '?month=2026-10')).json();
  assert.equal(changed.statement.closing, old.closing);
  assert.equal(changed.changedSinceFinal, true);
  const stale = await post('/api/commit', { command: draft.command, force: true });
  assert.equal(stale.status, 409);
  assert.equal(stale.data.preview.ready, true);
  assert.match(stale.data.preview.readback, /Hisaab badal gaya/);
  assert.notEqual(stale.data.preview.command.billToken, draft.command.billToken);
  assert.equal(rows(id).length, 1);
  assert.equal((await post('/api/commit', { command: stale.data.preview.command })).data.version, 2);
  const [original, revised] = rows(id).map((row) => JSON.parse(row.snapshot));
  assert.equal(revised.litresDelivered, original.litresDelivered + 1);
  assert.equal(revised.closing, original.closing);
});

test('a bill lookup stays read only and a missing customer is clarified before a closed-month bill can be confirmed', async () => {
  const view = await say('Meena ka pichhle mahine ka final bill dikhao');
  assert.equal(view.command.intent, 'bill');
  assert.equal(view.readOnly, true);
  const draft = await say('Pichhle mahine ka bill final karo');
  assert.equal(draft.ready, false);
  assert.equal(draft.questions[0].field, 'customer');
  const { data: clarified } = await post('/api/answer', { command: draft.command, field: 'customer', spoken: 'Meena' });
  assert.match(clarified.readback, /Meena Verma ka October 2026 ka bill final hoga/);
  assert.equal(clarified.ready, true);
  const id = clarified.command.customer.id;
  const unfinished = await say('Meena ka is mahine ka bill final karo');
  assert.equal(unfinished.ready, false);
  assert.match(unfinished.readback, /abhi poora nahi hua/);
  for (const month of ['2026-11', '2026-12', '2026-13', '2019-01']) {
    assert.equal((await post(`/api/bill/${id}/finalize`, { month })).status, 400);
    assert.equal((await post('/api/commit', { command: { ...clarified.command, month } })).status, 400);
  }
  assert.equal((await post('/api/commit', { command: { ...clarified.command, billToken: null } })).status, 400);
  assert.equal(rows(id).length, 0);
});
