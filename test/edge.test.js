// Edge cases found by testing the way people actually talk, and by sending the server bad requests.
// Each one was a real bug: a wrong amount, a wrong date, or a save that should never have happened.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { parseCommand } from '../server/parser.js';
import { yesNo } from '../web/src/lib/yesno.ts';

process.env.DEMO_TODAY = '2026-11-28';
const { openDb } = await import('../server/db.js');
const { seedDemo } = await import('../server/seed.js');
const { createApp } = await import('../server/index.js');

const names = ['Ramesh Kumar', 'Suresh Yadav', 'Amit Sharma', 'Sunita Devi', 'Rakesh Gupta', 'Meena Verma', 'Pooja Singh', 'Deepak Joshi', 'Kavita Mishra', 'Harish Patel'];
const customers = names.map((name, i) => ({ id: i + 1, name }));
const p = (t, today = '2026-11-28') => parseCommand(t, { customers, today });

test('a date is never taken as the amount, and "nahi diye" is not a payment', () => {
  assert.equal(p('Rakesh ne 10 tareekh ko 500 diye cash').amount, 500);
  assert.equal(p('Rakesh ne 15 November ko 500 diye cash').date, '2026-11-15');
  assert.notEqual(p('Ramesh ne 500 nahi diye').intent, 'payment');
  assert.equal(p('kisne paise nahi diye').intent, 'query_pending');
  assert.equal(p('Amit ne dedh hazaar diye cash').amount, 1500);
  assert.equal(p('रमेश ने ढाई सौ रुपये नकद दिए').amount, 250);
  assert.equal(p('Ramesh ne 2 litre ke 120 diye cash').amount, 120);
  assert.equal(p('Deepak ne 3600 diye, 2000 cash aur 1600 UPI').mode, null, 'cash and UPI both said: ask');
  assert.deepEqual(p('Amit ne UPI se paise bheje').missing, ['amount']);
});

test('days that do not exist in a month are not moved into the next one', () => {
  assert.deepEqual(p('Amit ko 31 tareekh ko doodh mat dena').dates, ['2026-12-31']);
  assert.ok(!p('Ramesh ko 30 tareekh ko doodh mat dena', '2027-02-20').dates.includes('2027-03-02'));
  assert.deepEqual(p('Ramesh ko kal doodh mat dena', '2026-12-31').dates, ['2027-01-01']);
});

test('dates said the everyday way', () => {
  assert.deepEqual(p('हरीश को सोमवार को दूध मत देना').dates, ['2026-11-30']);
  assert.deepEqual(p("Don't give milk to Ramesh tomorrow").dates, ['2026-11-29']);
  assert.deepEqual(p('Ramesh ko 2 din pehle doodh nahi mila').dates, ['2026-11-26']);
  assert.deepEqual(p('Ramesh ko kal doodh mat dena, nahi nahi, parso').dates, ['2026-11-30']);
  assert.deepEqual(p('suresh ko teen tarikh ko 2 litre extra dena hai shaadi ke liye paise lagenge').dates, ['2026-12-03'], '"ke liye" is not past tense');
  assert.equal(p('agle mahine se Ramesh ko 2 litre roz').effective_from, '2026-12-01');
  assert.deepEqual(p('Kavita ko har somvar doodh mat dena').missing, ['dates'], 'a routine is asked about, not saved as one day');
});

test('numbers, quantities and slots said in words', () => {
  assert.equal(p('रमेश का रेट साठ रुपये कल से').rate, 60);
  assert.equal(p('Ramesh ka rate pachpan rupaye kal se').rate, 55);
  assert.equal(p('Ramesh ka rate 58 se 60 kar do 1 tareekh se').rate, 60);
  assert.equal(p('Meena ko dhai sau ml extra kal').qty, 0.25);
  assert.equal(p('Amit ko sawa litre extra aaj').qty, 1.25);
  assert.equal(p('Kavita ko ab se shaam ki jagah subah doodh dena').slot, 'morning');
  assert.equal(p('Suresh ko kal aadha litre kam dena').qtyDelta, -0.5);
});

test('names: a new customer in Devanagari, two people at once, a stop taken back', () => {
  assert.equal(p('नया ग्राहक जोड़ो गोपाल शर्मा एक लीटर सुबह 60 रुपए').name, 'Gopal Sharma');
  const g = p('Naya customer naam Mohit, phone 9876543210, aadha litre shaam, rate 58');
  assert.deepEqual([g.name, g.phone, g.rate], ['Mohit', '9876543210', 58]);
  assert.equal(p('Ramesh aur Suresh dono ko kal doodh mat dena').several, true);
  for (const t of ['Ramesh ka kal wala skip cancel karo', 'Ramesh ko kal doodh dena hai, skip hata do']) assert.equal(p(t).intent, 'resume', t);
});

test('"Sahi hai?" — only a real yes saves', () => {
  for (const t of ['haan', 'हाँ जी', 'theek hai', 'save kar do']) assert.equal(yesNo(t), 'yes', t);
  for (const t of ['nahi', 'galat hai', 'rehne do']) assert.equal(yesNo(t), 'no', t);
  // These used to count as "yes" ("hai" contains "ha") or "no" ("November" contains "no").
  for (const t of ['Ramesh ko parso se band karna hai', 'shaam ko dena hai', 'haan lekin parso se', 'November']) assert.equal(yesNo(t), null, t);
});

let server; let base; let db;
const post = async (path, body) => { const r = await fetch(base + path, { method: 'POST', headers: { 'content-type': 'application/json', 'x-operator': 'Maa' }, body: JSON.stringify(body) }); return { status: r.status, ...(await r.json()) }; };
before(async () => {
  db = openDb(':memory:');
  seedDemo(db, process.env.DEMO_TODAY);
  server = createApp(db).listen(0);
  await new Promise((r) => server.once('listening', r));
  base = `http://127.0.0.1:${server.address().port}`;
});
after(() => server.close());

test('the server re-checks every command before saving it', async () => {
  const R = { id: 1, name: 'Ramesh Kumar' };
  const bad = [
    { intent: 'payment', customer: R, amount: -500, mode: 'cash', date: '2026-11-28' },
    { intent: 'payment', customer: R, amount: 'abc', mode: 'cash', date: '2026-11-28' },
    { intent: 'payment', customer: { id: 9999 }, amount: 500, mode: 'cash', date: '2026-11-28' },
    { intent: 'skip', customer: R, dates: ['2026-13-45'] },
    { intent: 'skip', customer: R, dates: Array.from({ length: 100 }, (_, i) => `2027-0${1 + Math.floor(i / 28)}-${String(1 + (i % 28)).padStart(2, '0')}`) },
    { intent: 'extra', customer: R, qty: 999, purpose: 'paid', dates: ['2026-11-29'] },
    { intent: 'extra', customer: R, qty: 1, purpose: null, dates: ['2026-11-29'] },
    { intent: 'rate', customer: R, rate: 0, effective_from: '2026-12-01' },
    { intent: 'add_customer', name: '  ', qty: 1, slot: 'morning', rate: 60, start_date: '2026-11-28' },
    { intent: 'query_delivery', date: '2026-11-28' },
  ];
  const count = () => db.prepare("SELECT (SELECT count(*) FROM events WHERE status='confirmed') + (SELECT count(*) FROM payments WHERE status='confirmed') + (SELECT count(*) FROM rates) + (SELECT count(*) FROM customers) n").get().n;
  const before = count();
  for (const command of bad) {
    const out = await post('/api/commit', { command: { text: 't', missing: [], ...command } });
    assert.equal(out.status, 400, JSON.stringify(command).slice(0, 80));
  }
  assert.equal((await post('/api/commit', {})).status, 400);
  assert.equal(count(), before, 'nothing was saved');
});

test('"skip hata do" takes the stop back; "aadha litre kam" works from the usual quantity', async () => {
  let p1 = await post('/api/parse', { text: 'Ramesh ko kal doodh mat dena' });
  assert.equal((await post('/api/commit', { command: p1.command })).ok, true);
  p1 = await post('/api/parse', { text: 'Ramesh ka kal wala skip cancel karo' });
  assert.equal((await post('/api/commit', { command: p1.command })).ok, true);
  const list = await (await fetch(`${base}/api/delivery?date=2026-11-29`)).json();
  assert.ok(list.morning.some((i) => i.name === 'Ramesh Kumar'), 'Ramesh is back on the list');

  const less = await post('/api/parse', { text: 'Suresh ko parso aadha litre kam dena' });
  assert.equal(less.command.qty, 1.5, 'Suresh usually takes 2 L');
  assert.equal(less.ready, true);
});

test('"is mahine kitna paisa aaya" adds up the payments', async () => {
  const p1 = await post('/api/parse', { text: 'is mahine kitna paisa aaya' });
  const paid = db.prepare("SELECT sum(amount) s FROM payments WHERE status='confirmed' AND date BETWEEN '2026-11-01' AND '2026-11-28'").get().s;
  assert.equal(p1.sales.received, paid);
  assert.match(p1.readback, /^Is mahine \(1–28 Nov\) ₹/);
});

/* ---- Sarvam AI backup, with a stand-in for Sarvam (no key, no network) ---- */
import { createRephraser } from '../server/ai.js';

const fakeSarvam = (answers) => {
  const calls = [];
  return {
    calls,
    chat: { completions: async (req) => {
      const said = req.messages.at(-1).content;
      calls.push(said);
      if (answers[said] instanceof Error) throw answers[said];
      return { choices: [{ message: { content: answers[said] ?? 'UNKNOWN' } }], usage: { prompt_tokens: 900, completion_tokens: 10 } };
    } },
  };
};

test('without a key the backup is off and the app says so', async () => {
  assert.equal(createRephraser({ apiKey: '' }), null);
  const app = createApp(db, { rephrase: null }).listen(0);
  await new Promise((r) => app.once('listening', r));
  const at = `http://127.0.0.1:${app.address().port}`;
  const meta = await (await fetch(`${at}/api/meta`)).json();
  assert.equal(meta.ai.enabled, false);
  const p1 = await (await fetch(`${at}/api/parse`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ text: 'aaj mausam accha hai' }) })).json();
  assert.equal(p1.command.intent, 'unknown');
  assert.equal(p1.aiStatus, 'off');
  app.close();
});

test('Sarvam restates, the rules decide, and an added number is refused', async () => {
  const client = fakeSarvam({
    'Rakesh ji ke yahan parso sab log shaadi mein honge': 'Rakesh ko parso doodh mat dena',
    'सुरेशने पाचशे रुपये रोख दिले': 'Suresh ne 500 cash diye', // "पाचशे" is not a number the rules can check
    'Amit ko kal se dugna doodh dena': 'Amit ko kal se roz 3 litre dena', // made-up quantity
    'Pooja ke ghar kuch gadbad hai': new Error('timeout'),
  });
  const app = createApp(db, { rephrase: createRephraser({ client }) }).listen(0);
  await new Promise((r) => app.once('listening', r));
  const parse = async (text) => (await fetch(`http://127.0.0.1:${app.address().port}/api/parse`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ text }) })).json();

  const ok = await parse('Rakesh ji ke yahan parso sab log shaadi mein honge');
  assert.equal(ok.command.intent, 'skip');
  assert.deepEqual(ok.command.dates, ['2026-11-30']);
  assert.equal(ok.command.text, 'Rakesh ji ke yahan parso sab log shaadi mein honge', 'the record keeps what was said');
  assert.equal(ok.command.aiText, 'Rakesh ko parso doodh mat dena');

  for (const t of ['सुरेशने पाचशे रुपये रोख दिले', 'Amit ko kal se dugna doodh dena']) {
    const p1 = await parse(t);
    assert.equal(p1.command.intent, 'unknown', t);
    assert.equal(p1.aiStatus, 'not-understood', t);
  }
  assert.equal((await parse('Pooja ke ghar kuch gadbad hai')).aiStatus, 'unavailable');

  // The rules come first: a sentence they understand never reaches Sarvam, said plainly or casually.
  const before = client.calls.length;
  await parse('Ramesh ko kal doodh mat dena');
  await parse('Rakesh ji ke ghar parso koi nahi rahega');
  assert.equal(client.calls.length, before);
  app.close();
});

test('the daily limit stops calls to Sarvam', async () => {
  const client = fakeSarvam({});
  const rephrase = createRephraser({ client, dailyLimit: 2 });
  for (const t of ['a', 'b', 'c']) await rephrase(t, { today: '2026-11-28' });
  assert.equal(client.calls.length, 2);
  assert.equal((await rephrase('d', { today: '2026-11-28' })).status, 'unavailable');
  await rephrase('e', { today: '2026-11-29' });
  assert.equal(client.calls.length, 3, 'a new day resets the count');
});

test('"Sahi hai?" in other Indian languages', () => {
  for (const t of ['बरोबर', 'होय', 'হ্যাঁ', 'ஆமா', 'అవును', 'હા', 'ಹೌದು', 'അതെ', 'ਹਾਂ ਜੀ']) assert.equal(yesNo(t), 'yes', t);
  for (const t of ['नाही', 'না', 'வேண்டாம்', 'వద్దు', 'ના', 'ಬೇಡ', 'വേണ്ട', 'ਨਹੀਂ']) assert.equal(yesNo(t), 'no', t);
  // A "but" or a longer reply is a correction, never a yes.
  for (const t of ['हो पण उद्या', 'ஆமா ஆனால் நாளை', 'అవును కానీ రేపు', 'Ramesh ko parso se band karna ho']) assert.equal(yesNo(t), null, t);
});
