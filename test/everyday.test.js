// Everyday ways of saying things, read by the rules alone: "Amit Sharma ka clear kardo",
// "total kitne log h", "Amit ne last payment kab kiya". Questions are answered, never saved.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';

process.env.DEMO_TODAY = '2026-11-28';
const { openDb } = await import('../server/db.js');
const { seedDemo } = await import('../server/seed.js');
const { createApp } = await import('../server/index.js');
const { parseCommand } = await import('../server/parser.js');
const { customerSummary } = await import('../server/actions.js');

let db;
let server;
let base;
const post = async (path, body, who = 'Maa') => {
  const r = await fetch(base + path, { method: 'POST', headers: { 'content-type': 'application/json', 'x-operator': who }, body: JSON.stringify(body) });
  return { status: r.status, ...(await r.json()) };
};
const customers = () => db.prepare('SELECT id, name FROM customers WHERE active=1').all();
const parse = (t) => parseCommand(t, { customers: customers(), today: '2026-11-28' });
const idOf = (first) => db.prepare('SELECT id FROM customers WHERE name LIKE ?').get(`${first}%`).id;

before(async () => {
  db = openDb(':memory:');
  seedDemo(db, process.env.DEMO_TODAY);
  server = createApp(db, { rephrase: null }).listen(0);
  await new Promise((r) => server.once('listening', r));
  base = `http://127.0.0.1:${server.address().port}`;
});
after(() => server.close());

test('"clear kar do" and "poora payment kar diya": a payment of everything due, after cash or UPI and "haan"', async () => {
  for (const t of ['amit sharma ka clear kardo', 'Amit ka hisaab clear kar do', 'Amit ne poora payment kar diya', 'Amit ne sab baaki chuka diya',
    'Amit ka pura paisa aa gaya', 'Amit ka account settle kar do', 'Amit ne saara bill bhar diya', 'Amit ne pura hisaab de diya']) {
    const c = parse(t);
    assert.equal(c.intent, 'payment', t);
    assert.equal(c.full, true, t);
    assert.equal(c.customer?.name, 'Amit Sharma', t);
  }
  // A question about it, or an amount said, is not "everything due".
  assert.equal(parse('Amit ka hisaab clear hai kya').intent, 'bill');
  assert.equal(parse('Amit ne 500 de diye, poora nahi').amount, 500);
  assert.equal(parse('Sabka hisaab kar do').intent, 'bill_all');

  const amit = idOf('Amit');
  const due = customerSummary(db, amit, '2026-11-28').balance;
  assert.ok(due > 0);
  let p = await post('/api/parse', { text: 'amit sharma ka clear kardo' });
  assert.equal(p.command.amount, due, 'the amount is what Amit owes today');
  assert.match(p.readback, /Amit Sharma se ₹[\d,.]+ mila, 28 Nov ko\. Poora baaki chuk gaya/);
  assert.deepEqual(p.questions.map((q) => q.field), ['mode']);
  p = await post('/api/answer', { command: p.command, field: 'mode', value: 'cash' });
  assert.equal(p.ready, true);
  const out = await post('/api/commit', { command: p.command });
  assert.equal(out.ok, true);
  assert.equal(customerSummary(db, amit, '2026-11-28').balance, 0);

  // Said again: nothing owed, nothing to save.
  p = await post('/api/parse', { text: 'Amit ka hisaab clear kar do' });
  assert.equal(p.readOnly, true);
  assert.match(p.readback, /Amit Sharma ka hisaab pehle se clear hai/);
});

test('"total kitne log h", "subah wale kitne hain", "kaun kaun band hai": the customer list, counted', async () => {
  for (const t of ['total kitne log h', 'kitne grahak hain', 'kul kitne customer hai', 'sab grahak ke naam batao', 'customer list dikhao', 'kitne active grahak hain']) {
    assert.equal(parse(t).intent, 'query_customers', t);
  }
  let p = await post('/api/parse', { text: 'total kitne log h' });
  assert.equal(p.readOnly, true);
  assert.match(p.readback, /^Kul 10 grahak hain: 6 subah, 4 shaam\. Roz 10\.75 litre\.$/);
  assert.equal(p.customers.total, 10);

  p = await post('/api/parse', { text: 'sab grahak ke naam batao' });
  assert.match(p.readback, /Naam: Amit, Deepak, Harish/);

  p = await post('/api/parse', { text: 'subah wale kitne hain' });
  assert.match(p.readback, /^Subah ke 6 grahak: .*Roz [\d.]+ litre\.$/);

  // Harish stops; "kaun kaun band hai" names him, with the day.
  const stop = await post('/api/parse', { text: 'Harish ne doodh lena band kar diya' });
  assert.equal((await post('/api/commit', { command: stop.command })).ok, true);
  for (const t of ['kaun kaun band hai', 'kitne logon ne doodh band kiya']) {
    p = await post('/api/parse', { text: t });
    assert.equal(p.command.intent, 'query_customers', t);
    assert.match(p.readback, /^1 grahak ka doodh band hai: Harish Patel \(28 Nov se\)\./, t);
  }
  p = await post('/api/parse', { text: 'total kitne log h' });
  assert.match(p.readback, /, 1 ka doodh band\./);
  await post('/api/commit', { command: (await post('/api/parse', { text: 'Harish ko wapas jodo' })).command });
});

test('questions about one customer are answered, never saved', async () => {
  const asked = {
    'Amit ne last payment kab kiya': 'query_customer',
    'Amit ne kitne paise diye': 'query_customer',
    'Amit ne is mahine kitna diya': 'query_customer',
    'Amit subah leta hai ya shaam': 'query_customer',
    'Amit ki details': 'query_customer',
    'Amit ka sab kuch batao': 'query_customer',
    'Amit ka roz ka kitna hai': 'query_customer',
    'Amit se kitna lena hai': 'bill',
    'Amit ka kitna hua': 'bill',
    'Sunita ka kal skip hai kya': 'query_delivery',
  };
  for (const [t, intent] of Object.entries(asked)) {
    const p = await post('/api/parse', { text: t });
    assert.equal(p.command.intent, intent, t);
    assert.equal(p.readOnly, true, `${t}: nothing to save`);
  }
  const p = await post('/api/parse', { text: 'Amit ne last payment kab kiya' });
  assert.match(p.readback, /Aakhri payment ₹[\d,]+ (cash|UPI), \d+ \w+ ko\./);
  assert.match(p.readback, /Is mahine ₹[\d,]+ diye\./);
  const sunita = await post('/api/parse', { text: 'Sunita ka kal skip hai kya' });
  assert.match(sunita.readback, /^Kal Sunita Devi ko doodh nahi jayega/);
});

test('questions about the day: "kal kiski chhutti hai", "is mahine kitna kamaya", "sabse zyada doodh kaun leta hai"', async () => {
  let p = await post('/api/parse', { text: 'kal kiski chhutti hai' });
  assert.equal(p.command.intent, 'query_delivery');
  assert.match(p.readback, /1 ghar band: Sunita/);
  p = await post('/api/parse', { text: 'is mahine kitna kamaya' });
  assert.equal(p.command.intent, 'query_delivery');
  assert.match(p.readback, /^Is mahine \(1–28 Nov\) kul [\d.]+ litre doodh gaya, ₹[\d,]+ ka/);
  // Who takes the most every day; who took the most this month. A tie names everyone in it.
  p = await post('/api/parse', { text: 'sabse zyada doodh kaun leta hai' });
  assert.equal(p.command.intent, 'query_list');
  assert.equal(p.readback, 'Roz sabse zyada doodh Deepak Joshi aur Suresh Yadav ko, 2 L.');
  p = await post('/api/parse', { text: 'is mahine sabse kam doodh kisko gaya' });
  assert.equal(p.readback, 'Is mahine (1–28 Nov) sabse kam doodh Meena Verma ko gaya, 7.5 litre.');
});

test('orders with a question word stay orders', () => {
  assert.equal(parse('Ramesh ko kal doodh mat dena').intent, 'skip');
  assert.equal(parse('Ramesh ko kal 1 litre extra dena').intent, 'extra');
  assert.equal(parse('Ramesh ne 500 cash diye').intent, 'payment');
  assert.equal(parse('Ramesh ko kal shaam ko dena').intent, 'slot_change');
  assert.equal(parse('Grahak add karo naam Gopal 1 litre subah 60 rupaye litre').intent, 'add_customer');
});
