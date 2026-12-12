import assert from 'node:assert/strict';
import { once } from 'node:events';
import test from 'node:test';
import { createApp } from '../server/index.js';
import { openDb } from '../server/db.js';
import { seedDemo } from '../server/seed.js';
import { askAi, isDoubtful, isException } from '../server/ai-help.js';
import { BAZAAR_FORMS } from '../server/ai.js';
import { parseBazaar } from '../server/voice-router.js';

const customers = ['Ramesh Gupta', 'Amit Sharma', 'Ramu'].map((name, i) => ({ id: i + 1, name }));
const now = Date.parse('2026-12-14T04:30:00Z');
const says = (line) => async () => (line ? { text: line } : { status: 'not-understood' });
const help = (text, line) => askAi(text, { rephrase: says(line), customers, today: '2026-12-14', now });

test('every Bazaar line the AI may give back is one the rules read as the right action', () => {
  for (const [label, intent, examples] of BAZAAR_FORMS) {
    for (const e of examples) assert.equal(parseBazaar(e, { customers, now })?.intent, intent, `${label}: "${e}"`);
  }
});

test('words that turn a sentence round are noticed, in both scripts', () => {
  for (const t of ['Ramesh ko kal doodh mat dena agar woh phone kare', 'रमेश को कल दूध मत देना अगर वो फोन करे', 'Ramesh ko kal mat dena lekin Amit ko 2 litre dena',
    'Ramesh ko har doosre din doodh dena', 'Ramesh ne 500 diye the ya 600', 'Ramesh ko kal shayad doodh nahi chahiye', 'jab tak bolu nahi tab tak Ramesh ko mat dena']) assert.ok(isDoubtful(t), t);
  for (const t of ['Ramesh ko chhod kar sabko kal 1 litre extra dena', 'रमेश को छोड़कर सबको कल 1 लीटर एक्स्ट्रा देना', 'Ramesh ke alawa sabko']) assert.ok(isException(t), t);
  for (const t of ['Ramesh ko kal doodh mat dena', 'Ramesh ne 500 diye', 'Gupta ji shahar chhod ke chale gaye', 'Bazaar chhod do', '20 litre doodh bechna hai']) assert.ok(!isDoubtful(t), t);
});

test('the AI may tidy a name but never choose one', async () => {
  assert.equal((await help('Ramu bhaiya shaadi mein ja rahe, teen din rehne dena', 'Ramu ko agle 3 din doodh mat dena')).command.customer.name, 'Ramu');
  assert.deepEqual(await help('usko teen din rehne dena', 'Ramesh ko agle 3 din doodh mat dena'), { status: 'not-understood' });
  assert.equal((await help('रमेशला उद्या दूध नको', 'Ramesh ko kal doodh mat dena')).command.customer.name, 'Ramesh Gupta');
  assert.equal((await help('রমেশকে কাল দুধ দিও না', 'Ramesh ko kal doodh mat dena')).command.customer.name, 'Ramesh Gupta');
});

test('a Bazaar line is refused for a named grahak, and asked about for a stranger', async () => {
  assert.equal((await help('20 litre ka maal shaam tak nikalna hai', '20 litre doodh bechna hai shaam tak')).book, 'bazaar');
  assert.deepEqual(await help('Ramesh ko 20 litre ka maal nikalna hai', '20 litre doodh bechna hai'), { status: 'not-understood' });
  const asked = (await help('Harish ko 20 litre ka maal nikalna hai', '20 litre doodh bechna hai')).command;
  assert.equal(asked.intent, 'bazaar_which');
  assert.equal(asked.then.ml, 20000);
});

test('a figure the AI left out makes the read-back careful', async () => {
  assert.equal((await help('Ramesh 500 de gaya hai aur 2 litre kal badhana', 'Ramesh ne 500 diye')).command.unsure, true);
  assert.equal((await help('Ramesh 500 pakda ke gaya', 'Ramesh ne 500 diye')).command.unsure, undefined);
});

async function dairy(t, rephrase) {
  const db = openDb(':memory:');
  const before = process.env.DEMO_TODAY;
  process.env.DEMO_TODAY = '2026-11-28';
  seedDemo(db, '2026-11-28');
  const server = createApp(db, { rephrase }).listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(async () => { await server[Symbol.asyncDispose](); db.close(); if (before === undefined) delete process.env.DEMO_TODAY; else process.env.DEMO_TODAY = before; });
  return async (path, body) => (await fetch(`http://127.0.0.1:${server.address().port}${path}`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) })).json();
}

test('a half-understood sentence says so aloud before "haan", with or without the AI', async (t) => {
  for (const rephrase of [null, says(null)]) {
    const post = await dairy(t, rephrase);
    const card = await post('/api/parse', { text: 'Ramesh ko kal doodh mat dena agar woh phone kare' });
    assert.equal(card.ready, true);
    assert.match(card.readback, /^Dhyan dijiye, poori baat samajh nahi aayi\. Sirf itna likha jayega: .*Ramesh/);
    assert.equal((await post('/api/parse', { text: 'Ramesh ko chhod kar sabko kal 1 litre extra dena' })).command.intent, 'unknown', 'never Ramesh, the one person left out');
    const plain = await post('/api/parse', { text: 'Ramesh ko kal doodh mat dena' });
    assert.doesNotMatch(plain.readback, /Dhyan dijiye/);
  }
});

test('a doubtful sentence is read from the AI’s line, and still saved only once and with the caution', async (t) => {
  const post = await dairy(t, says('Ramesh ko kal doodh mat dena'));
  const card = await post('/api/parse', { text: 'Ramesh ko kal doodh mat dena lekin Pooja ko 2 litre extra dena' });
  assert.equal(card.command.intent, 'skip');
  assert.match(card.readback, /Sirf itna likha jayega/);
  assert.equal((await post('/api/commit', { command: card.command })).ok, true);
});

test('the open demo sends a Bazaar line to the login, not to the khata', async (t) => {
  const post = await dairy(t, says('20 litre doodh bechna hai shaam tak'));
  assert.equal((await post('/api/parse', { text: '20 litre ka maal nikalna hai shaam tak' })).readback, 'Bazaar ke liye login kijiye.');
});
