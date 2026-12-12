import assert from 'node:assert/strict';
import { test } from 'node:test';
import { useTestDairy } from './helpers/test-dairy.js';

const dairy = useTestDairy({ rephrase: null });

async function post(path, body) {
  const response = await fetch(dairy.base + path, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(body),
  });
  const data = await response.json();
  assert.equal(response.status, 200, JSON.stringify(data));
  return data;
}

test('named September close matches the Wave 3 paper khata example, including the August carry', async () => {
  const added = await post('/api/customers', {
    name: 'Tara', qty: 1, slot: 'morning', rate: 60, start_date: '2026-08-30',
  });
  assert.equal(added.ok, true);
  const id = added.customerId;
  // The paper record has two missed rounds, one paid extra litre and one cash payment.
  const skip = dairy.db.prepare("INSERT INTO events (customer_id, type, date) VALUES (?, 'skip', ?)");
  skip.run(id, '2026-09-03');
  skip.run(id, '2026-09-18');
  dairy.db.prepare("INSERT INTO events (customer_id, type, date, qty, purpose) VALUES (?, 'extra', '2026-09-07', 1, 'paid')").run(id);
  dairy.db.prepare("INSERT INTO payments (customer_id, date, amount, mode) VALUES (?, '2026-09-20', 500, 'cash')").run(id);

  const preview = await post('/api/parse', { text: 'Tara ka September ka bill final karo' });
  assert.equal(preview.ready, true);
  assert.equal(preview.command.customer.id, id);
  assert.equal(preview.command.month, '2026-09');
  const result = await post('/api/commit', { command: preview.command });
  assert.equal(result.version, 1);
  const bill = await (await fetch(dairy.base + '/api/bill/' + id + '?month=2026-09')).json();
  const { opening, litresDelivered, totals, closing } = bill.statement;
  assert.deepEqual({ opening, litresDelivered, closing }, { opening: 120, litresDelivered: 29, closing: 1360 });
  assert.deepEqual(totals, {
    regular: 1800, paidExtras: 60, skipCredits: 120, compensationReversals: 0,
    notReceivedCredits: 0, payments: 500,
  });
  assert.equal(bill.changedSinceFinal, false);
  const snapshot = dairy.db.prepare('SELECT snapshot FROM bills WHERE customer_id=? AND month=? AND version=1').get(id, '2026-09');
  assert.deepEqual(JSON.parse(snapshot.snapshot), bill.statement);
});
