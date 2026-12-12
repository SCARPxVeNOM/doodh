import assert from 'node:assert/strict';
import { test } from 'node:test';
import { parseCommand } from '../server/parser.js';
import { useTestDairy } from './helpers/test-dairy.js';

const dairy = useTestDairy({ rephrase: null });
const today = '2026-11-28';
const instruction = (when) => `Naya grahak Tara ${when}, 1 litre subah, 60 rupaye litre`;
const post = async (path, body) => {
  const response = await fetch(dairy.base + path, {
    method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body),
  });
  return response.json();
};

test('new household speech separates a start date from the name, litres and rate', () => {
  for (const [phrase, date] of [
    ['', today], ['kal se', '2026-11-29'], ['3 din pehle se', '2026-11-25'],
    ['Monday se', '2026-11-30'], ['agle mahine se', '2026-12-01'],
    ['25 November se', '2026-11-25'], ['1 December 2025 se', '2025-12-01'],
    ['29/11/2026 se', '2026-11-29'], ['2027-01-02 se', '2027-01-02'],
    ['कल से', '2026-11-29'],
  ]) {
    const cmd = parseCommand(instruction(phrase), { today });
    assert.deepEqual([cmd.intent, cmd.name, cmd.qty, cmd.slot, cmd.rate, cmd.start_date, cmd.missing],
      ['add_customer', 'Tara', 1, 'morning', 60, date, []], phrase);
  }
  for (const unclear of ['30 February se', '31/02/2026 se', 'kal ya parso se', '24 November se 26 November tak']) {
    const cmd = parseCommand(instruction(unclear), { today });
    assert.equal(cmd.start_date, null, unclear);
    assert.deepEqual(cmd.missing, ['start_date'], unclear);
  }
});

test('voice clarification and confirmation start automatic household charges on the selected day', async () => {
  const first = await post('/api/parse', { text: instruction('30 February se') });
  assert.equal(first.ready, false);
  assert.match(first.questions.find((q) => q.field === 'start_date').question, /kis tareekh se/);
  const customer = () => dairy.db.prepare('SELECT id FROM customers WHERE name=?').get('Tara');
  assert.equal(customer(), undefined);
  const rejected = await post('/api/commit', { command: first.command });
  assert.equal(rejected.ok, false);
  assert.equal(customer(), undefined);
  const unanswered = await post('/api/answer', { command: first.command, field: 'start_date', spoken: '30 February' });
  assert.equal(unanswered.ready, false);
  const preview = await post('/api/answer', { command: first.command, field: 'start_date', spoken: '25 November se' });
  assert.equal(preview.ready, true);
  assert.match(preview.readback, /25 Nov 2026 se/);
  assert.equal(customer(), undefined);
  assert.equal((await post('/api/commit', { command: preview.command })).ok, true);

  const id = customer().id;
  const calendar = await (await fetch(`${dairy.base}/api/customers/${id}/calendar?month=2026-11`)).json();
  assert.ok(calendar.days.find((d) => d.date === '2026-11-24').none);
  assert.equal(calendar.days.find((d) => d.date === '2026-11-25').litres, 1);
  const bill = await post('/api/parse', { text: 'Tara ka November ka bill' });
  assert.equal(bill.bill.statement.litresDelivered, 4, '25th through 28th without daily entries');
  assert.equal(bill.bill.statement.closing, 240);
});
