// A new customer in one sentence, everyone's hisaab by voice, and receipt PDFs to send on WhatsApp.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';

process.env.DEMO_TODAY = '2026-11-28';
const { openDb } = await import('../server/db.js');
const { seedDemo } = await import('../server/seed.js');
const { createApp } = await import('../server/index.js');
const { parseCommand } = await import('../server/parser.js');
const { decodeReceipt, encodeReceipt } = await import('../server/receipt.js');

let server;
let base;
let db;
const post = async (path, body, who = 'Maa') => {
  const r = await fetch(base + path, { method: 'POST', headers: { 'content-type': 'application/json', 'x-operator': who }, body: JSON.stringify(body) });
  return { status: r.status, ...(await r.json()) };
};
const get = async (path) => (await fetch(base + path)).json();
const customers = () => db.prepare('SELECT id, name FROM customers WHERE active=1').all();
const parse = (t) => parseCommand(t, { customers: customers(), today: '2026-11-28' });

before(async () => {
  db = openDb(':memory:');
  seedDemo(db, process.env.DEMO_TODAY);
  server = createApp(db, { rephrase: null }).listen(0);
  await new Promise((r) => server.once('listening', r));
  base = `http://127.0.0.1:${server.address().port}`;
});
after(() => server.close());

test('a new customer in one sentence: name, litres, time and rate, any order and spelling', () => {
  const cases = [
    ['Grahak add karo naam Ramu 2 ltr subh 60 rupee ltr', { name: 'Ramu', qty: 2, slot: 'morning', rate: 60 }],
    ['grahak add karo naam Geeta, dedh litre, shyam, 62 rupaye litre, phone 98765 43210', { name: 'Geeta', qty: 1.5, slot: 'evening', rate: 62, phone: '9876543210' }],
    ['Ramu naam ka naya grahak jodo, roz dedh litre shaam ko, 62 rupaye litre', { name: 'Ramu', qty: 1.5, slot: 'evening', rate: 62 }],
    ['Kamla ko naya grahak bana do, 1 litre subah 60 rupaye', { name: 'Kamla', qty: 1, slot: 'morning', rate: 60 }],
    ['customer add karo Mohan 1 litre morning 55 per litre', { name: 'Mohan', qty: 1, slot: 'morning', rate: 55 }],
    ['ग्राहक जोड़ो नाम रामू दो लीटर सुबह साठ रुपये लीटर', { name: 'Ramu', qty: 2, slot: 'morning', rate: 60 }],
  ];
  for (const [text, want] of cases) {
    const c = parse(text);
    assert.equal(c.intent, 'add_customer', text);
    assert.deepEqual(c.missing, [], `${text}: nothing left to ask`);
    for (const [k, v] of Object.entries(want)) assert.equal(c[k], v, `${text}: ${k}`);
  }
  // Not new customers: restart and remove keep their meaning.
  assert.equal(parse('Ramesh ko wapas jodo').intent, 'restart');
  assert.equal(parse('Ramesh ko grahak list se hata do').intent, 'stop');
});

test('one sentence adds the customer after "haan"; a second customer with the same name is flagged first', async () => {
  let p = await post('/api/parse', { text: 'Grahak add karo naam Ramu 2 ltr subh 60 rupee ltr' });
  assert.equal(p.ready, true);
  assert.deepEqual(p.questions, []);
  assert.match(p.readback, /Naya grahak Ramu: roz 2 L subah, rate ₹60\/litre/);
  const out = await post('/api/commit', { command: p.command });
  assert.equal(out.ok, true);
  assert.ok(db.prepare("SELECT 1 FROM customers WHERE name='Ramu' AND active=1").get());

  p = await post('/api/parse', { text: 'Naya grahak Ramu 1 litre subah 58 rupaye litre' });
  assert.match(p.conflicts[0]?.message || '', /Ramu naam ka grahak pehle se hai/);
  const again = await post('/api/commit', { command: p.command });
  assert.equal(again.ok, false, 'not saved without "phir bhi save kariye"');
  assert.equal(db.prepare("SELECT count(*) n FROM customers WHERE name='Ramu'").get().n, 1);
});

test('"sabka hisaab kar do" and "sabko receipt bhej do" answer for every customer', async () => {
  for (const t of ['Sabka hisaab kar do', 'grahak ka hisaab kar do', 'सबका हिसाब कर दो', 'hisaab kar do']) assert.equal(parse(t).intent, 'bill_all', t);
  assert.equal(parse('sabko receipt bhej do').send, true);
  assert.equal(parse('सबको रसीद भेज दो').intent, 'bill_all');
  const one = parse('Ramesh ko receipt bhej do');
  assert.equal(one.intent, 'bill');
  assert.equal(one.customer.name, 'Ramesh Kumar');
  assert.equal(one.send, true);
  assert.equal(parse('pichhle mahine ka sabka hisaab').month, '2026-10');
  assert.deepEqual(parse('Mohit ko receipt bhejo').missing, ['customer'], 'a name not on the list is asked about');

  const p = await post('/api/parse', { text: 'Sabka hisaab kar do' });
  assert.equal(p.readOnly, true);
  assert.equal(p.bills.month, '2026-11');
  assert.ok(p.bills.list.length >= 10);
  const ramesh = p.bills.list.find((r) => r.name === 'Ramesh Kumar');
  const bill = await get(`/api/bill/${ramesh.id}?month=2026-11`);
  assert.equal(ramesh.closing, bill.statement.closing, 'same money as the customer\'s own bill');
  const due = p.bills.list.reduce((s, r) => s + Math.max(0, r.closing), 0);
  assert.equal(p.bills.totals.due, Math.round(due * 100) / 100);
  assert.match(p.readback, /November 2026 \(28 Nov tak\) ka hisaab taiyaar: \d+ grahak/);
});

test('receipt link: a PDF of the bill as sent, on WhatsApp with the bill text', async () => {
  const b = await get('/api/bills?month=2026-11');
  const row = b.list.find((r) => r.name === 'Amit Sharma');
  assert.match(row.waLink, /^https:\/\/wa\.me\/91\d{10}\?text=/);
  const text = decodeURIComponent(row.waLink.split('text=')[1]);
  assert.match(text, /Receipt \(PDF\): http:\/\/127\.0\.0\.1:\d+\/api\/r\//);
  assert.match(text, /Baaki \(balance due\)/);

  const r = await fetch(row.receiptUrl);
  assert.equal(r.status, 200);
  assert.equal(r.headers.get('content-type'), 'application/pdf');
  assert.match(r.headers.get('content-disposition'), /filename="Receipt-Amit-Sharma-November-2026\.pdf"/);
  const pdf = Buffer.from(await r.arrayBuffer()).toString('latin1');
  assert.ok(pdf.startsWith('%PDF-1.4') && pdf.trimEnd().endsWith('%%EOF'));
  assert.match(pdf, /\(Amit Sharma\) Tj/);
  assert.match(pdf, new RegExp(`\\(Rs ${row.closing.toLocaleString('en-IN')}\\) Tj`), 'the amount due is printed');

  // The link carries its own content: later entries do not change a receipt already sent.
  const token = row.receiptUrl.split('/api/r/')[1];
  const sent = decodeReceipt(token);
  assert.equal(sent.c, row.closing);
  assert.deepEqual(decodeReceipt(encodeReceipt({ ...sent, v: 1 })).l, sent.l);

  for (const bad of ['garbage', 'x'.repeat(7000), '%2e%2e%2fetc']) assert.equal((await fetch(`${base}/api/r/${bad}`)).status, 404, bad);
});

test('a sent receipt is written in the family log and marked on the month list', async () => {
  const id = db.prepare("SELECT id FROM customers WHERE name='Suresh Yadav'").get().id;
  const out = await post('/api/receipts/sent', { customerId: id, month: '2026-11' }, 'Bhai');
  assert.equal(out.ok, true);
  const [last] = await get('/api/activity?limit=1');
  assert.equal(last.actor, 'Bhai');
  assert.match(last.detail.text, /^Suresh Yadav: November 2026 ki receipt WhatsApp par bheji/);
  const b = await get('/api/bills?month=2026-11');
  assert.ok(b.list.find((r) => r.id === id).sentAt);
  assert.equal(b.totals.sent, 1);
  assert.equal((await post('/api/receipts/sent', { customerId: id, month: 'nope' })).status, 400);

  // "Abhi wala wapas lo" skips it: there is nothing in a sent receipt to take back.
  const undo = await post('/api/parse', { text: 'abhi wala wapas lo' }, 'Bhai');
  assert.equal(undo.readOnly, true);
});

test('money words: "500 aaye", "bill ka 500 diya" are payments; "rate kitna hai" is a question', () => {
  assert.equal(parse('Ramesh ke 500 aaye').intent, 'payment');
  assert.equal(parse('Ramesh ne bill ka 500 diya').intent, 'payment');
  assert.equal(parse('Ramesh se 700 rupaye mile').amount, 700);
  assert.equal(parse('Ramesh ka rate kitna hai').intent, 'query_customer');
  assert.equal(parse('Ramesh ka rate 60 kar do').intent, 'rate');
  const extra = parse('Deepak ke yahan mehmaan aaye hain kal 2 litre zyada dena');
  assert.equal(extra.intent, 'extra');
  assert.deepEqual(extra.dates, ['2026-11-29'], '"aaye hain" is not past tense');
});
