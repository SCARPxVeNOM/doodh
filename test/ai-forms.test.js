// The Sarvam AI backup covers every database action: add, read, change, cancel and take back.
// Sarvam is a stand-in here (no key, no network, no cost); what it returns is a line the rules read.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';

process.env.DEMO_TODAY = '2026-11-28';
const { openDb } = await import('../server/db.js');
const { seedDemo } = await import('../server/seed.js');
const { createApp } = await import('../server/index.js');
const { parseCommand } = await import('../server/parser.js');
const { createRephraser, FORMS } = await import('../server/ai.js');

let db;
let server;
let base;
const calls = [];
// What a person might say that the rules do not follow (another language, or no clear customer),
// and the plain line Sarvam would give back.
const SARVAM = {
  // A new customer said in Gujarati, and Hinglish the rules do not follow
  'ગોપાલભાઈ નવા આવ્યા છે, સવારે 2 લિટર, 60 રૂપિયા લિટર': 'Grahak add karo naam Gopal, 2 litre subah, 60 rupaye litre',
  'Har ghar ki parchi WhatsApp kar do': 'Sabko receipt bhej do',
  // Other Indian languages
  'কবিতা আজ 450 টাকা নগদ দিয়েছে': 'Kavita ne 450 cash diye',
  'દીપકને પરમદિવસે 1 લિટર વધારે આપજો': 'Deepak ko parso 1 litre extra dena',
  'కవిత 450 కాదు, 500 ఇచ్చింది': 'Kavita ka 450 wala payment 500 tha',
  'সুনীতার নতুন মোবাইল নম্বর 9876501234': 'Sunita ka phone number 9876501234 hai',
  'சுனிதாவின் பெயரை சுனிதா ராணி என்று மாற்றுங்கள்': 'Sunita ka naam badal ke Sunita Rani kar do',
  'কবিতার 500 টাকার পেমেন্ট বাতিল করো': 'Kavita ka 500 wala payment cancel karo',
  'હરીશભાઈ શહેર છોડી ગયા, હવે દૂધ નહીં લે': 'Harish ne doodh lena band kar diya',
  'હરીશભાઈ પાછા આવ્યા, ફરી દૂધ ચાલુ કરો': 'Harish ko wapas jodo',
  'நான் இப்போது சொன்னது தவறு, அதை நீக்குங்கள்': 'abhi wala wapas lo',
  'రమేష్ ఖాతా చూపించు': 'Ramesh ka bill dikhao',
  'রমেশের মোবাইল নম্বর কত?': 'Ramesh ka number kya hai?',
  'எல்லோருடைய கணக்கையும் காட்டு': 'Sabka hisaab kar do',
  'পূজা সব টাকা মিটিয়ে দিয়েছে': 'Pooja ka poora hisaab clear ho gaya',
  'ਕੁੱਲ ਕਿੰਨੇ ਗਾਹਕ ਹਨ?': 'Kitne grahak hain?',
  // Questions no form covers: Sarvam says QUESTION, then answers from the records.
  'Is mahine pichhle mahine se zyada paisa aaya kya?': 'QUESTION',
  'Kaunsa grahak sabse bharosemand hai?': 'QUESTION',
};
// The second call: an answer from the facts the app sends. The first uses a number from the facts;
// the second makes one up, and must be refused.
const ANSWERS = {
  'Is mahine pichhle mahine se zyada paisa aaya kya?': (facts) => {
    const now = facts.match(/^Is mahine .*payment aaye (₹[\d,.]+)\.$/m)[1];
    const before = facts.match(/^Pichhla mahina .*payment aaye (₹[\d,.]+)\.$/m)[1];
    const n = (s) => Number(s.replace(/[₹,]/g, ''));
    return `${n(now) > n(before) ? 'Haan' : 'Nahi'}. Is mahine ${now} aaye, pichhle mahine ${before}.`;
  },
  'Kaunsa grahak sabse bharosemand hai?': () => 'Amit Sharma, unhone 12 baar ₹12,345 diye.',
};
const facts = [];
const client = {
  chat: { completions: async (req) => {
    const said = req.messages.at(-1).content;
    calls.push(said);
    const sys = req.messages[0].content;
    if (sys.startsWith('You answer a question')) {
      const f = sys.split('Facts:\n')[1];
      facts.push(f);
      return { choices: [{ message: { content: ANSWERS[said]?.(f) ?? 'UNKNOWN' } }], usage: { prompt_tokens: 900, completion_tokens: 30 } };
    }
    return { choices: [{ message: { content: SARVAM[said] ?? 'UNKNOWN' } }], usage: { prompt_tokens: 1200, completion_tokens: 12 } };
  } },
};

const post = async (path, body, who = 'Maa') => {
  const r = await fetch(base + path, { method: 'POST', headers: { 'content-type': 'application/json', 'x-operator': who }, body: JSON.stringify(body) });
  return { status: r.status, ...(await r.json()) };
};
const one = (sql, ...a) => db.prepare(sql).get(...a);
const idOf = (first) => one('SELECT id FROM customers WHERE name LIKE ?', `${first}%`).id;

// Say it, check Sarvam was asked, answer any question, then save.
async function say(text, answers = {}, { save = true, who = 'Maa' } = {}) {
  const asked = calls.length;
  let p = await post('/api/parse', { text }, who);
  assert.equal(calls.length, asked + 1, `"${text}" went to Sarvam`);
  assert.equal(p.command.aiText, SARVAM[text], `"${text}" was read from Sarvam's line`);
  assert.equal(p.command.text, text, 'the record keeps what was said');
  for (const q of p.questions || []) {
    assert.ok(q.field in answers, `"${text}" asked about ${q.field}: ${q.prompt}`);
    p = await post('/api/answer', { command: p.command, field: q.field, value: answers[q.field] }, who);
  }
  if (!save || p.readOnly) return { p };
  return { p, out: await post('/api/commit', { command: p.command }, who) };
}

before(async () => {
  db = openDb(':memory:');
  seedDemo(db, process.env.DEMO_TODAY);
  server = createApp(db, { rephrase: createRephraser({ client }) }).listen(0);
  await new Promise((r) => server.once('listening', r));
  base = `http://127.0.0.1:${server.address().port}`;
});
after(() => server.close());

test('every form Sarvam may answer with is one the rules read as the right action', () => {
  const customers = db.prepare('SELECT id, name FROM customers WHERE active=1').all();
  let n = 0;
  for (const [label, intent, examples] of FORMS) {
    for (const e of examples) {
      const text = e.replaceAll('<Naya naam>', 'Ramesh Yadav').replaceAll('<Naam>', 'Ramesh');
      assert.equal(parseCommand(text, { customers, today: '2026-11-28' }).intent, intent, `${label}: "${text}"`);
      n++;
    }
  }
  assert.ok(n >= 35);
  const actions = new Set(FORMS.map(([, intent]) => intent));
  for (const i of ['add_customer', 'payment', 'extra', 'skip', 'rate', 'update_customer', 'fix_payment', 'cancel', 'undo_last', 'stop', 'restart', 'bill', 'bill_all', 'query_customer', 'query_customers', 'query_list', 'query_pending', 'query_delivery']) {
    assert.ok(actions.has(i), `Sarvam is shown a form for ${i}`);
  }
});

test('create through Sarvam: a new customer and a payment, saved after "haan"', async () => {
  let r = await say('ગોપાલભાઈ નવા આવ્યા છે, સવારે 2 લિટર, 60 રૂપિયા લિટર');
  assert.equal(r.p.command.intent, 'add_customer');
  assert.equal(r.out.ok, true);
  const gopal = one("SELECT * FROM customers WHERE name='Gopal' AND active=1");
  assert.ok(gopal);

  r = await say('কবিতা আজ 450 টাকা নগদ দিয়েছে');
  assert.equal(r.p.command.intent, 'payment');
  assert.equal(r.out.ok, true);
  assert.equal(one("SELECT amount, mode FROM payments WHERE customer_id=? AND status='confirmed' ORDER BY id DESC", idOf('Kavita')).amount, 450);

  r = await say('દીપકને પરમદિવસે 1 લિટર વધારે આપજો', { purpose: 'paid' });
  assert.equal(r.p.command.intent, 'extra');
  assert.equal(r.out.ok, true);
});

test('update through Sarvam: a payment amount, a phone number and a name', async () => {
  let r = await say('కవిత 450 కాదు, 500 ఇచ్చింది');
  assert.equal(r.p.command.intent, 'fix_payment');
  assert.equal(r.out.ok, true);
  assert.equal(one("SELECT amount FROM payments WHERE customer_id=? AND status='confirmed' ORDER BY id DESC", idOf('Kavita')).amount, 500);

  const sunita = idOf('Sunita');
  r = await say('সুনীতার নতুন মোবাইল নম্বর 9876501234');
  assert.equal(r.p.command.intent, 'update_customer');
  assert.equal(r.out.ok, true);
  assert.equal(one('SELECT phone FROM customers WHERE id=?', sunita).phone, '9876501234');

  r = await say('சுனிதாவின் பெயரை சுனிதா ராணி என்று மாற்றுங்கள்');
  assert.equal(r.p.command.intent, 'update_customer');
  assert.equal(r.out.ok, true);
  assert.equal(one('SELECT name FROM customers WHERE id=?', sunita).name, 'Sunita Rani');
});

test('delete through Sarvam: cancel a payment, a customer leaves and comes back, take back the last save', async () => {
  const kavita = idOf('Kavita');
  let r = await say('কবিতার 500 টাকার পেমেন্ট বাতিল করো');
  assert.equal(r.p.command.intent, 'cancel');
  assert.equal(r.out.ok, true);
  assert.equal(one("SELECT COUNT(*) n FROM payments WHERE customer_id=? AND amount=500 AND status='confirmed'", kavita).n, 0);

  const harish = idOf('Harish');
  r = await say('હરીશભાઈ શહેર છોડી ગયા, હવે દૂધ નહીં લે');
  assert.equal(r.p.command.intent, 'stop');
  assert.equal(r.out.ok, true);
  r = await say('હરીશભાઈ પાછા આવ્યા, ફરી દૂધ ચાલુ કરો');
  assert.equal(r.p.command.intent, 'restart');
  assert.equal(r.out.ok, true);
  assert.equal(one('SELECT active FROM customers WHERE id=?', harish).active, 1);

  await post('/api/commit', { command: parseCommand('Meena ko 5 December ko doodh mat dena', { customers: db.prepare('SELECT id, name FROM customers WHERE active=1').all(), today: '2026-11-28' }) }, 'Papa');
  r = await say('நான் இப்போது சொன்னது தவறு, அதை நீக்குங்கள்', {}, { who: 'Papa' });
  assert.equal(r.p.command.intent, 'undo_last');
  assert.equal(r.out.ok, true);
  assert.equal(one("SELECT COUNT(*) n FROM events e JOIN customers c ON c.id=e.customer_id WHERE c.name LIKE 'Meena%' AND e.date='2026-12-05' AND e.status='confirmed'").n, 0);
});

test('the rules read these themselves, without asking Sarvam', async () => {
  const asked = calls.length;
  const customers = db.prepare('SELECT id, name FROM customers WHERE active=1').all();
  const fix = parseCommand('Ramesh ka 450 galat likha gaya, asal mein 500 the', { customers, today: '2026-11-28' });
  assert.equal(fix.intent, 'fix_payment');
  assert.deepEqual([fix.fromAmount, fix.amount], [450, 500]);
  await post('/api/parse', { text: 'Ramesh ka 450 galat likha gaya, asal mein 500 the' });
  const del = await post('/api/parse', { text: 'Ramesh ke 500 galti se chadh gaye, wo hata do' });
  assert.equal(del.command.intent, 'cancel');
  // A new neighbour, said the way people say it: the name, milk, time and rate are all there.
  const mohan = await post('/api/parse', { text: 'Mohan bhaiya naye aaye hain gali mein, unko 2 litre subah ka chahiye, 60 wala' });
  assert.equal(mohan.command.intent, 'add_customer');
  assert.deepEqual([mohan.command.name, mohan.command.qty, mohan.command.slot, mohan.command.rate], ['Mohan', 2, 'morning', 60]);
  assert.equal(calls.length, asked, 'no Sarvam call when the rules know who and what');
});

test('read through Sarvam: a bill, a phone number, everyone\'s hisaab and receipts', async () => {
  let r = await say('రమేష్ ఖాతా చూపించు');
  assert.equal(r.p.command.intent, 'bill');
  assert.ok(r.p.bill && r.p.bill.receiptUrl);

  r = await say('রমেশের মোবাইল নম্বর কত?');
  assert.equal(r.p.command.intent, 'query_customer');
  assert.match(r.p.readback, /9876500001/);

  r = await say('எல்லோருடைய கணக்கையும் காட்டு');
  assert.equal(r.p.command.intent, 'bill_all');
  assert.ok(r.p.bills.list.length >= 10);

  r = await say('Har ghar ki parchi WhatsApp kar do');
  assert.equal(r.p.command.intent, 'bill_all');
  assert.equal(r.p.command.send, true);
});

test('a reply in the person\'s own script is asked again once, in Roman letters', async () => {
  const seen = [];
  const replies = ['Deepak ને પરમદિવસે 1 લિટર વધારે આપજો', 'Deepak ko parso 1 litre extra dena'];
  const twice = { chat: { completions: async (req) => { seen.push(req.messages.length); return { choices: [{ message: { content: replies[seen.length - 1] } }] }; } } };
  const rephrase = createRephraser({ client: twice });
  assert.deepEqual(await rephrase('દીપકને પરમદિવસે 1 લિટર વધારે આપજો', { customers: [], today: '2026-11-28' }), { text: 'Deepak ko parso 1 litre extra dena' });
  assert.equal(seen.length, 2);
  assert.equal(seen[1], seen[0] + 2, 'the second ask carries the first reply and the request for Roman letters');
  assert.equal(rephrase.today().used, 2, 'both calls count toward the daily limit');

  const stuck = createRephraser({ client: { chat: { completions: async () => ({ choices: [{ message: { content: 'దీపక్ కు పాలు' } }] }) } } });
  assert.equal((await stuck('దీపక్ కు పాలు', { customers: [], today: '2026-11-28' })).text, undefined, 'still not Roman: not used');
});

test('"paid everything" and "how many customers" in other languages go through Sarvam to the same answers', async () => {
  const pooja = idOf('Pooja');
  let r = await say('পূজা সব টাকা মিটিয়ে দিয়েছে', { mode: 'upi' });
  assert.equal(r.p.command.intent, 'payment');
  assert.equal(r.p.command.full, true);
  assert.equal(r.out.ok, true);
  const left = db.prepare("SELECT 1 FROM payments WHERE customer_id=? AND mode='upi' AND status='confirmed'").get(pooja);
  assert.ok(left, 'saved as a UPI payment');

  r = await say('ਕੁੱਲ ਕਿੰਨੇ ਗਾਹਕ ਹਨ?');
  assert.equal(r.p.command.intent, 'query_customers');
  assert.match(r.p.readback, /^Kul \d+ grahak hain/);
});

test('a question no form covers is answered from the records; an answer with a made-up number is refused', async () => {
  const asked = calls.length;
  let p = await post('/api/parse', { text: 'Is mahine pichhle mahine se zyada paisa aaya kya?' });
  assert.equal(calls.length, asked + 2, 'one call to restate, one to answer');
  assert.equal(p.command.intent, 'ask_ai');
  assert.equal(p.readOnly, true);
  assert.match(p.readback, /^(Haan|Nahi)\. Is mahine ₹[\d,.]+ aaye, pichhle mahine ₹[\d,.]+\.$/);
  const f = facts.at(-1);
  assert.match(f, /^Grahak: \d+ \(subah \d+, shaam \d+, doodh band \d+\)\.$/m);
  assert.doesNotMatch(f, /98765\d{5}/, 'phone numbers are not sent to Sarvam');
  assert.equal((await post('/api/commit', { command: p.command })).ok, false, 'an answer cannot be saved');

  p = await post('/api/parse', { text: 'Kaunsa grahak sabse bharosemand hai?' });
  assert.equal(p.command.intent, 'unknown', '12 and 12,345 are not in the records');
  assert.equal(p.aiStatus, 'not-understood');
});

test('questions that pick customers out of the list are answered by the rules, with no call to Sarvam', async () => {
  const asked = calls.length;
  for (const text of ['Kisne sabse zyada advance diya hai?', 'Kitne grahak UPI se dete hain?', 'Sabse purana grahak kaun hai?', 'Kis kis ka rate 60 se zyada hai?']) {
    const p = await post('/api/parse', { text });
    assert.equal(p.command.intent, 'query_list', text);
    assert.equal(p.readOnly, true, text);
    assert.ok(p.readback.length > 10, text);
  }
  assert.equal(calls.length, asked, 'answered from the records here, not by Sarvam');
});
