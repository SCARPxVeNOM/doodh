import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { isException } from '../server/ai-help.js';
import { compare, mark } from '../scripts/ai-compare.js';

const sentences = JSON.parse(readFileSync(new URL('../scripts/ai-sentences.json', import.meta.url), 'utf8'));
const run = (answer) => compare(Object.assign(answer, { provider: 'Test', model: 'none', usage: { input: 0, output: 0 } }), { say() {}, wait: async () => {} });

test('the comparison counts right, asked again and wrong separately', async () => {
  const refuse = await run(async () => ({ status: 'not-understood' }));
  const impossible = sentences.filter((s) => !s.want).length;
  assert.deepEqual(refuse, { right: impossible, asked: sentences.length - impossible, wrong: 0, failed: 0 });
  assert.equal((await run(async () => ({ status: 'unavailable' }))).failed, sentences.filter((s) => !isException(s.say)).length);
  let calls = 0;
  const busy = await run(async () => (calls++ % 2 ? { status: 'not-understood' } : { status: 'unavailable' }));
  assert.equal(busy.failed, 0, 'a busy minute is waited out');
  const khata = { intent: 'payment', customer: { name: 'Amit Sharma' }, amount: 500 };
  const want = { intent: 'payment', customer: 'Amit Sharma', amount: 500 };
  assert.equal(mark(want, { command: khata }), 'right');
  assert.equal(mark(want, { command: { ...khata, amount: 600 } }), 'wrong');
  assert.equal(mark(want, { command: { ...khata, customer: null } }), 'asked');
  assert.equal(mark(null, { command: khata }), 'wrong');
});
