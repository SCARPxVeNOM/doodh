import assert from 'node:assert/strict';
import { test } from 'node:test';
import { parseVendor } from '../server/vendors.js';
import { useTestDairy } from './helpers/test-dairy.js';

const today = '2026-12-13';
const customers = [{ id: 1, name: 'Ramesh Kumar' }, { id: 2, name: 'Rakesh Gupta' }, { id: 3, name: 'Amit Sharma' }];
const vendors = [{ id: 1, name: 'Gupta Dairy' }, { id: 2, name: 'Sharma Tea Stall' }, { id: 3, name: 'Verma Sweets' }];
const hear = (text) => parseVendor(text, { customers, vendors, today });

test('vendors are added, paid and asked about by voice, in Hinglish and Hindi script', () => {
  const table = [
    ['Naya vendor Gupta Dairy, number 98765 43210', { intent: 'add_vendor', name: 'Gupta Dairy', phone: '9876543210' }],
    ['vendor add karo naam Shiv Dairy', { intent: 'add_vendor', name: 'Shiv Dairy' }],
    ['Ganesh Sweets ko vendor mein jodo', { intent: 'add_vendor', name: 'Ganesh Sweets' }],
    ['नया वेंडर शिव डेयरी', { intent: 'add_vendor', name: 'Shiv Dairy' }],
    ['Gupta Dairy ko 5000 UPI se diye', { intent: 'vendor_payment', direction: 'out', amount: 5000, mode: 'upi' }],
    ['गुप्ता डेयरी को पांच हजार दिए', { intent: 'vendor_payment', direction: 'out', amount: 5000 }],
    ['Sharma Tea Stall ne 3000 cash diye', { intent: 'vendor_payment', direction: 'in', amount: 3000, mode: 'cash' }],
    ['Sharma Tea Stall se 3000 aaye', { intent: 'vendor_payment', direction: 'in', amount: 3000 }],
    ['Verma Sweets ko do hazaar diye', { intent: 'vendor_payment', direction: 'out', amount: 2000 }],
    ['Gupta Dairy ka kitna dena hai', { intent: 'query_vendor' }], ['vendors ka hisaab batao', { intent: 'query_vendors' }],
    ['kis vendor ka kitna baaki hai', { intent: 'query_vendors' }],
  ];
  for (const [text, want] of table) {
    const got = hear(text);
    assert.ok(got, text);
    for (const [k, v] of Object.entries(want)) assert.equal(got[k], v, `${text}: ${k}`);
  }
  assert.deepEqual(hear('Gupta Dairy ko 5000 diye').missing, ['mode']);
});

test('household sentences stay with the khata, even when a grahak shares a vendor\'s surname', () => {
  for (const text of ['Rakesh ne 500 diye', 'Gupta ne 500 diye', 'Amit Sharma ne 500 cash diye', 'Ramesh ka hisaab', 'Gupta Dairy se 200 litre kharida 48 rupaye',
    'Ramesh ko kal doodh mat dena', 'Sabka hisaab kar do', 'Kiska payment pending hai?'])
    assert.equal(hear(text), null, text);
});

const dairy = useTestDairy({ rephrase: null, voice: null });
async function post(path, body, status = 200) {
  const response = await fetch(dairy.base + path, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) });
  const data = await response.json();
  assert.equal(response.status, status, JSON.stringify(data));
  return data;
}
const say = async (text, answers = []) => {
  let p = await post('/api/parse', { text });
  for (const a of answers) p = await post('/api/answer', { command: p.command, field: p.questions[0].field, spoken: a });
  return p;
};

test('the vendor book: a purchase adds the vendor, payments settle it, the balance is read out, households never move', async () => {
  const bill = async () => (await (await fetch(`${dairy.base}/api/bill/1?month=2026-11`)).json()).statement.closing;
  const before = await bill();
  let p = await say('Gupta Dairy se 200 litre doodh kharida, 48 rupaye');
  assert.match(p.readback, /Gupta Dairy vendor list mein bhi jud jayega/);
  await post('/api/commit', { command: p.command });
  p = await say('Gupta Dairy ko 5000 diye', ['UPI se']);
  assert.equal(p.ready, true);
  assert.match(p.readback, /Vendor Gupta Dairy ko ₹5,000 UPI diye/);
  await post('/api/commit', { command: p.command });
  // A second purchase from the same vendor joins the same account.
  p = await say('gupta dairy se 50 litre kharida 50 rupaye litre');
  assert.doesNotMatch(p.readback, /jud jayega/);
  await post('/api/commit', { command: p.command });
  p = await say('Gupta Dairy ka kitna dena hai');
  assert.match(p.readback, /Abhi aapko ₹7,100 dena hai/); // 9,600 + 2,500 − 5,000
  const list = await (await fetch(`${dairy.base}/api/vendors`)).json();
  assert.deepEqual(list.map((v) => [v.name, v.net]), [['Gupta Dairy', -7100]]);
  assert.equal(await bill(), before);

  // A new vendor by voice, and "wapas lo" takes it back.
  p = await say('naya vendor Sharma Tea Stall');
  const saved = await post('/api/commit', { command: p.command });
  assert.match(saved.message, /Sharma Tea Stall vendor list mein jud gaye/);
  p = await say('abhi wala wapas lo');
  assert.match(p.readback, /naya vendor Sharma Tea Stall/);
  await post('/api/commit', { command: p.command });
  assert.equal((await (await fetch(`${dairy.base}/api/vendors`)).json()).length, 1);
  // Typing the same name twice is refused.
  p = await say('naya vendor Gupta Dairy');
  assert.match((await post('/api/commit', { command: p.command }, 400)).error, /pehle se vendor list mein/);
});
