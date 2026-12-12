import assert from 'node:assert/strict';
import { once } from 'node:events';
import test from 'node:test';
import { createApp } from '../server/index.js';
import { openDb } from '../server/db.js';
import { seedDemo } from '../server/seed.js';
import { askAi, isDoubtful, isException, needsAi } from '../server/ai-help.js';
import { BAZAAR_FORMS, FORMS } from '../server/ai.js';
import { parseCommand } from '../server/parser.js';
import { parseBazaar } from '../server/voice-router.js';

const customers = ['Ramesh Gupta', 'Amit Sharma', 'Ramu'].map((name, i) => ({ id: i + 1, name }));
const now = Date.parse('2026-12-14T04:30:00Z');
const says = (line) => async () => (line ? { text: line } : { status: 'not-understood' });
const help = (text, line, people = customers) => askAi(text, { rephrase: says(line), customers: people, today: '2026-12-14', now });
const people = (...names) => names.map((name, i) => ({ id: i + 1, name }));
const asksWho = ({ command }) => { assert.equal(command.customer, null); assert.equal(command.missing[0], 'customer'); return command.candidates.map((c) => c.name); };

test('every Bazaar line the AI may give back is one the rules read as the right action', () => {
  for (const [label, intent, examples] of BAZAAR_FORMS) {
    for (const e of examples) assert.equal(parseBazaar(e, { customers, now })?.intent, intent, `${label}: "${e}"`);
  }
});

test('words that turn a sentence round are noticed, in both scripts', () => {
  for (const t of ['Ramesh ko kal doodh mat dena agar woh phone kare', 'रमेश को कल दूध मत देना अगर वो फोन करे', 'Ramesh ko kal mat dena lekin Amit ko 2 litre dena',
    'Ramesh ko har doosre din doodh dena', 'Ramesh ne 500 diye the ya 600', 'Ramesh ko kal shayad doodh nahi chahiye', 'jab tak bolu nahi tab tak Ramesh ko mat dena']) assert.ok(isDoubtful(t), t);
  for (const t of ['Ramesh ko chhod kar sabko kal 1 litre extra dena', 'रमेश को छोड़कर सबको कल 1 लीटर एक्स्ट्रा देना', 'Ramesh ke alawa sabko']) assert.ok(isException(t), t);
  for (const t of ['Ramesh ko chod kar sabko kal doodh mat dena', 'Ramesh ko chodkar sabko', 'Ramesh ke siwaye sabko', 'Everyone except Ramesh', 'gaay ka doodh chhod kar 20 litre doodh bechna hai']) assert.ok(isException(t), t);
  for (const t of ['Ramesh ko tabhi dena jab phone aaye', 'Do not give Ramesh milk tomorrow if he calls', 'Ramesh ko ek din chhod kar ek din dena']) assert.ok(isDoubtful(t), t);
  // Names and everyday speech that only look like those words.
  for (const t of ['Shiva ko kal doodh mat dena', 'शिवा को कल दूध मत देना', 'Shivay ne 500 diye', 'Bahadur Magar ne 500 cash diye', 'Sayyad ne 500 cash diye', 'Purana rate chhod kar Ramesh ka rate 62 kar do kal se',
    'Ramesh shehar chhod ke Delhi chala gaya, doodh band kar do', 'Ramesh ke ghar doodh gate par chhod ke aana', 'Ramesh ko kal doodh mat dena', 'Ramesh ne 500 diye', 'Gupta ji shahar chhod ke chale gaye', 'Bazaar chhod do', '20 litre doodh bechna hai']) assert.ok(!isDoubtful(t), t);
});

test('the AI may tidy a name but never choose one', async () => {
  assert.equal((await help('Ramu bhaiya shaadi mein ja rahe, teen din rehne dena', 'Ramu ko agle 3 din doodh mat dena')).command.customer.name, 'Ramu');
  assert.deepEqual(asksWho(await help('usko teen din rehne dena', 'Ramesh ko agle 3 din doodh mat dena')), ['Ramesh Gupta']);
  assert.deepEqual(asksWho(await help('ওকে কাল দুধ দিও না', 'Ramesh ko kal doodh mat dena')), ['Ramesh Gupta']);
  assert.equal((await help('रमेशला उद्या दूध नको', 'Ramesh ko kal doodh mat dena')).command.customer.name, 'Ramesh Gupta');
  assert.equal((await help('রমেশকে কাল দুধ দিও না', 'Ramesh ko kal doodh mat dena')).command.customer.name, 'Ramesh Gupta');
});

test('the AI cannot swap one grahak for another, or pick between two', async () => {
  const two = people('Ramesh Gupta', 'Ramesh Negi', 'Raju', 'Ramu', 'Amit Kumar');
  assert.deepEqual(asksWho(await help('Ramesh ko kal doodh mat dena agar woh phone kare', 'Ramesh Gupta ko kal doodh mat dena', two)), ['Ramesh Gupta', 'Ramesh Negi']);
  assert.deepEqual(asksWho(await help('Raju ko kal doodh mat dena agar woh phone kare', 'Ramu ko kal doodh mat dena', two)), ['Raju', 'Ramu']);
  assert.deepEqual(asksWho(await help('Suresh Kumar to gaon nikal liye', 'Amit Kumar ka doodh band kar do', two)), ['Amit Kumar']);
  assert.deepEqual(asksWho(await help('Rameshwar ke yahan taala rahega kal', 'Ramesh Gupta ko kal doodh mat dena', two.filter((c) => c.id !== 2))), ['Ramesh Gupta']);
  assert.equal((await help('kal Sharma ji ke yahan taala hai', 'Amit Sharma ko kal doodh mat dena')).command.customer.name, 'Amit Sharma');
  assert.equal((await help('Ramesh wali entry galti se chadh gayi kaat do', 'abhi wala wapas lo')).status, 'not-understood', 'a name that was said is never dropped');
});

test('a new grahak gets only the name that was said', async () => {
  const card = (await help('Kamla chachi ke yahan bhi lagwa do 2 litre subah 60 wala', 'Grahak add karo naam Gopal, 2 litre subah, 60 rupaye litre')).command;
  assert.equal(card.name, null);
  assert.equal(card.missing[0], 'name');
  assert.equal((await help('Kamla chachi ke yahan bhi lagwa do 2 litre subah 60 wala', 'Grahak add karo naam Kamla, 2 litre subah, 60 rupaye litre')).command.name, 'Kamla');
});

test('"everyone except" is never sent to the AI, whose forms cannot hold it', async () => {
  let asked = 0;
  const out = await askAi('Ramu ko chhod kar sabka rate 62 kar do kal se', { rephrase: async () => { asked++; return { text: 'Sabka rate kal se 62 kar do' }; }, customers, today: '2026-12-14', now });
  assert.deepEqual([out, asked], [{ status: 'not-understood' }, 0]);
});

test('a clear question is answered by the rules, even with "ya" in it', () => {
  const text = 'Ramu ka kitna baaki hai ya sab clear hai?';
  assert.equal(needsAi(text, parseCommand(text, { customers, today: '2026-12-14' })), false);
});

test('"agar" is not a grahak called Magar', () => {
  assert.equal(parseCommand('usko kal doodh mat dena agar woh phone kare', { customers: people('Bahadur Magar'), today: '2026-12-14' }).customer, null);
  assert.equal(parseCommand('Magar ko kal doodh mat dena', { customers: people('Bahadur Magar'), today: '2026-12-14' }).customer.name, 'Bahadur Magar');
});

test('a Bazaar post from the AI always asks "khata ya Bazaar?", and is refused for a named grahak', async () => {
  for (const t of ['20 litre ka maal shaam tak nikalna hai', 'Kamla chachi ke yahan shaadi hai, 30 litre ka intezaam']) {
    const { book, command } = await help(t, '20 litre doodh bechna hai shaam tak');
    assert.deepEqual([book, command.intent, command.then.intent], ['bazaar', 'bazaar_which', 'bazaar_post'], t);
  }
  assert.deepEqual(await help('রমেশের জন্য দুধ কম পড়েছে', '10 litre doodh kharidna hai'), { status: 'not-understood' });
  assert.deepEqual(await askAi('Harish ke ghar 10 litre kam pad raha hai', { rephrase: says('10 litre doodh kharidna hai'), customers, known: [...customers, { id: 9, name: 'Harish' }], today: '2026-12-14', now }), { status: 'not-understood' }, 'a stopped grahak is still a grahak');
  assert.deepEqual(await help('Ramesh ko 20 litre ka maal nikalna hai', '20 litre doodh bechna hai'), { status: 'not-understood' });
  const asked = (await help('Harish ko 20 litre ka maal nikalna hai', '20 litre doodh bechna hai')).command;
  assert.equal(asked.intent, 'bazaar_which');
  assert.equal(asked.then.ml, 20000);
});

test('a figure the AI left out makes the read-back careful', async () => {
  assert.equal((await help('Ramesh 500 de gaya hai aur 2 litre kal badhana', 'Ramesh ne 500 diye')).command.unsure, true);
  assert.equal((await help('Ramesh 500 pakda ke gaya', 'Ramesh ne 500 diye')).command.unsure, undefined);
  assert.equal((await help('Ramesh ke do sau pachaas haath pe rakhe', 'Ramesh ne 50 cash diye')).command.unsure, true);
  assert.equal((await help('Ramesh ke paanch sau haath pe rakhe', 'Ramesh ne 500 cash diye')).command.unsure, undefined);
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
    assert.equal((await post('/api/parse', { text: 'Ramesh ko chhod kar sabko kal 1 litre extra dena' })).command.customer, null, 'nor shown on the card');
    const bill = await post('/api/parse', { text: 'Agar Ramesh ne paise de diye to October ka bill final karo' });
    if (bill.ready) assert.match(bill.readback, /^Dhyan dijiye/);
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

test('the AI is shown a plain line for what it got wrong with the real Gemini', () => {
  const customers = [{ id: 1, name: 'Ramesh' }];
  const khata = (intent) => FORMS.filter((f) => f[1] === intent).flatMap((f) => f[2]).map((e) => parseCommand(e.replaceAll('<Naam>', 'Ramesh'), { customers, today: '2026-12-14' }));
  assert.ok(khata('skip').some((c) => /hafte bhar/.test(c.text) && c.dates.length === 7), 'a week, without turning it into a 7 nobody said');
  assert.ok(khata('rate').some((c) => /agle mahine se/.test(c.text) && c.effective_from === '2027-01-01'));
  const bazaar = BAZAAR_FORMS.flatMap(([label, , examples]) => examples.map((e) => ({ label, ...parseBazaar(e, { customers, now: Date.parse('2026-12-14T04:30:00Z') }) })));
  const finds = bazaar.filter((c) => c.intent === 'bazaar_find');
  assert.equal(new Set(finds.map((c) => c.label)).size, 2, 'looking for milk and looking for a buyer are separate forms');
  for (const direction of ['sell', 'buy']) assert.ok(bazaar.some((c) => c.intent === 'bazaar_post' && c.direction === direction && !c.expiresAt), `${direction}: a form with no time in it to copy`);
});
