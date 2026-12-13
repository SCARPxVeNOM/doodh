import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { test } from 'node:test';
import { parseTrade } from '../server/trade.js';
import { parseBazaar } from '../server/voice-router.js';
import { useTestDairy } from './helpers/test-dairy.js';

const today = '2026-12-13';
const customers = [{ id: 1, name: 'Ramesh Kumar' }, { id: 2, name: 'Suresh' }];

test('business sales and purchases are heard with the other business, litres, rate and date', () => {
  const sentences = [
    ['Sharma Tea Stall ko 120 litre becha 55 rupaye litre', { direction: 'sale', party: 'Sharma Tea Stall', qty: 120, rate: 55, amount: 6600, date: today }],
    ['is mahine Gupta Dairy se 200 litre doodh kharida, 48 rupaye', { direction: 'purchase', party: 'Gupta Dairy', qty: 200, rate: 48, amount: 9600 }],
    ['vyapar mein likho: Sharma chai wale ko 300 litre bech diya, kul 16500 rupaye', { party: 'Sharma Chai Wale', qty: 300, rate: 55, amount: 16500 }],
    ['पिछले महीने शर्मा चाय वाले को 120 लीटर दूध बेचा 55 रुपये लीटर', { direction: 'sale', qty: 120, rate: 55, date: '2026-11-30' }],
    ['5 tareekh ko Verma Sweets ko 40 litre becha 58 ka', { party: 'Verma Sweets', qty: 40, rate: 58, amount: 2320, date: '2026-12-05' }],
  ];
  for (const [text, expected] of sentences) {
    const got = parseTrade(text, { customers, today });
    assert.equal(got?.intent, 'add_trade', text);
    assert.deepEqual(got.missing, [], text);
    for (const [k, v] of Object.entries(expected)) assert.equal(got[k], v, `${text}: ${k}`);
  }
  // "Vyapar ki entry" alone asks for each detail in turn.
  assert.deepEqual(parseTrade('vyapar ki entry karo', { customers, today }).missing, ['direction', 'party', 'qty', 'rate']);
});

test('khata and Bazaar sentences are never business entries', () => {
  for (const text of [
    'Ramesh ko 2 litre extra diya', 'aath litre bik gaya', 'Gupta ko 8 litre bik gaya', 'Mohit ko kitna doodh becha?',
    '20 litre doodh bechna hai kal subah tak 60 rupaye litre', 'Ramesh ke 500 aaye', 'Suresh ko 10 litre becha 55 rupaye',
    'kaun doodh bech raha hai', 'Sabka hisaab kar do', 'Naya grahak Ramu, ek litre subah, saath rupaye litre',
  ]) assert.equal(parseTrade(text, { customers, today }), null, text);
  // A business that shares a word with a grahak's name is still a business.
  const near = [...customers, { id: 3, name: 'Meena Verma' }, { id: 4, name: 'Amit Sharma' }];
  assert.equal(parseTrade('Verma Sweets ko 40 litre becha 58 ka', { customers: near, today })?.party, 'Verma Sweets');
  assert.equal(parseTrade('Sharma Tea Stall ko 120 litre becha 55 rupaye litre', { customers: near, today })?.party, 'Sharma Tea Stall');
  assert.equal(parseTrade('Amit Sharma ko 10 litre becha 55 rupaye', { customers: near, today }), null);
  // A named grahak is a business only when the person says so.
  assert.equal(parseTrade('vyapar mein Suresh ko 10 litre becha 55 rupaye', { customers, today })?.intent, 'add_trade');
});

test('the business report is a question, for the month said', () => {
  const rep = parseTrade('pichhle mahine vyapar mein kitna becha', { customers, today });
  assert.deepEqual([rep.intent, rep.from, rep.to, rep.direction], ['query_trades', '2026-11-01', '2026-11-30', 'sale']);
  const now = parseTrade('business ka hisaab batao', { customers, today });
  assert.deepEqual([now.intent, now.from, now.to], ['query_trades', '2026-12-01', today]);
});

const dairy = useTestDairy({ rephrase: null });
async function post(path, body, status = 200) {
  const response = await fetch(dairy.base + path, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) });
  const data = await response.json();
  assert.equal(response.status, status, JSON.stringify(data));
  return data;
}
const bills = async () => {
  const ids = dairy.db.prepare('SELECT id FROM customers WHERE active=1').all().map((r) => r.id);
  return Promise.all(ids.map(async (id) => (await (await fetch(`${dairy.base}/api/bill/${id}?month=2026-11`)).json()).statement?.closing ?? null));
};

test('a business entry is read back, asked for, saved once, reported and taken back, and no household bill moves', async () => {
  const before = await bills();
  // Missing details are asked one at a time, spoken answers included.
  let p = await post('/api/parse', { text: 'vyapar ki entry: Gupta Dairy se doodh kharida' });
  assert.equal(p.command.intent, 'add_trade');
  assert.equal(p.ready, false);
  assert.equal(p.questions[0].field, 'qty');
  p = await post('/api/answer', { command: p.command, field: 'qty', spoken: 'do sau litre' });
  assert.equal(p.command.qty, 200);
  p = await post('/api/answer', { command: p.command, field: 'rate', spoken: 'kul 9600 rupaye' });
  assert.equal(p.command.rate, 48);
  assert.equal(p.ready, true);
  assert.match(p.readback, /Gupta Dairy se 200 litre doodh kharida, ₹48 litre, kul ₹9,600/);
  assert.match(p.readback, /Grahakon ke khate mein nahi judega/);

  const saved = await post('/api/commit', { command: p.command });
  assert.equal(saved.ok, true);
  const again = await post('/api/commit', { command: p.command }); // the reply was lost: sent again
  assert.equal(again.ok, true);
  assert.equal(dairy.db.prepare("SELECT COUNT(*) n FROM trades WHERE status='confirmed'").get().n, 1);

  const sale = await post('/api/parse', { text: 'Sharma Tea Stall ko 120 litre becha 55 rupaye litre' });
  assert.equal(sale.ready, true);
  await post('/api/commit', { command: sale.command });

  const report = await post('/api/parse', { text: 'is mahine vyapar ka hisaab batao' });
  assert.equal(report.readOnly, true);
  assert.equal(report.trades.sale.amount, 6600);
  assert.equal(report.trades.purchase.qty, 200);
  assert.match(report.readback, /120 litre becha, ₹6,600 \(Sharma Tea Stall 120 litre\)/);
  assert.equal(report.found.length, 2);

  assert.deepEqual(await bills(), before, 'household bills are unchanged');

  // "Wapas lo" takes the last business entry back.
  const undo = await post('/api/parse', { text: 'abhi wala wapas lo' });
  assert.equal(undo.command.intent, 'undo_last');
  assert.match(undo.readback, /Sharma Tea Stall/);
  await post('/api/commit', { command: undo.command });
  assert.equal(dairy.db.prepare("SELECT COUNT(*) n FROM trades WHERE status='confirmed'").get().n, 1);
  assert.deepEqual(await bills(), before);
});

test('a business entry the browser altered is refused', async () => {
  const p = await post('/api/parse', { text: 'Verma Sweets ko 40 litre becha 58 ka' });
  await post('/api/commit', { command: { ...p.command, rate: 0, operationId: randomUUID() } }, 400);
  await post('/api/commit', { command: { ...p.command, date: '2027-01-01', operationId: randomUUID() } }, 400);
  // The total is always worked out again from litres and rate.
  const out = await post('/api/commit', { command: { ...p.command, amount: 1, operationId: randomUUID() } });
  assert.equal(out.ok, true);
  assert.equal(dairy.db.prepare("SELECT amount FROM trades WHERE party='Verma Sweets'").get().amount, 2320);
});

test('the Bazaar router still sees its own sentences', () => {
  const now = Date.parse('2026-12-14T04:30:00Z');
  assert.equal(parseBazaar('aath litre bik gaya', { customers, openPosts: [{ direction: 'sell' }], now })?.intent, 'bazaar_pickup');
  assert.equal(parseBazaar('Gupta ko 8 litre bik gaya', { customers, openPosts: [], now })?.intent, 'bazaar_which');
});
