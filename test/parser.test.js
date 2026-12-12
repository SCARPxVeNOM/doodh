// The PRD §14 voice examples, in Hinglish and Devanagari.
import test from 'node:test';
import assert from 'node:assert/strict';
import { parseCommand, transliterate, resolveSpoken } from '../server/parser.js';

const customers = [{ id: 1, name: 'Ramesh Kumar' }, { id: 2, name: 'Suresh Yadav' }, { id: 3, name: 'Amit Sharma' }, { id: 4, name: 'Sunita Devi' }];
const today = '2026-11-28';
const p = (t) => parseCommand(t, { customers, today });

test('explicit statement periods agree across spoken household lookups, batch reviews and finalization', () => {
  const context = { customers, today: '2027-01-04' };
  for (const [period, month] of [
    ['December 2025', '2025-12'], ['is mahine', '2027-01'],
    ['isi mahine', '2027-01'], ['yeh mahina', '2027-01'],
    ['pichhle mahine', '2026-12'], ['agle mahine', '2027-02'],
  ]) {
    for (const [text, intent] of [
      [`Ramesh ka ${period} ka bill`, 'bill'],
      [`Sabka ${period} ka hisaab`, 'bill_all'],
      [`Ramesh ka ${period} ka bill final karo`, 'finalize_bill'],
    ]) {
      const cmd = parseCommand(text, context);
      assert.deepEqual([cmd.intent, cmd.month], [intent, month], text);
    }
  }
  assert.equal(parseCommand('Ramesh ka bill', context).month, '2026-12');
  assert.equal(p('Ramesh ka beete mahine ka bill').month, '2026-10');
});

test('transliterates Devanagari with schwa deletion', () => {
  assert.equal(transliterate('रमेश'), 'ramesh');
  assert.equal(transliterate('दूध'), 'doodh');
});

test('"Ramesh ko agle teen din doodh nahi dena" → 3 skips from tomorrow', () => {
  for (const t of ['Ramesh ko agle teen din doodh nahi dena', 'रमेश को अगले तीन दिन दूध मत देना']) {
    const c = p(t);
    assert.equal(c.intent, 'skip');
    assert.equal(c.customer.id, 1);
    assert.deepEqual(c.dates, ['2026-11-29', '2026-11-30', '2026-12-01']);
    assert.deepEqual(c.missing, []);
  }
});

test('"Suresh ko 13 tareekh ko do litre extra diya" → asks paid or compensation', () => {
  const c = p('Suresh ko 13 tareekh ko do litre extra diya');
  assert.equal(c.intent, 'extra');
  assert.equal(c.qty, 2);
  assert.deepEqual(c.dates, ['2026-11-13']);
  assert.deepEqual(c.missing, ['purpose']);
});

test('"1 December se Ramesh ka rate 60 karna" → rate from 1 Dec', () => {
  const c = p('1 December se Ramesh ka rate 60 karna');
  assert.equal(c.intent, 'rate');
  assert.equal(c.rate, 60);
  assert.equal(c.effective_from, '2026-12-01');
});

test('"Amit ne 1000 cash diye" → cash payment today', () => {
  for (const t of ['Amit ne 1000 cash diye', 'अमित ने 1000 रुपये कैश दिए']) {
    const c = p(t);
    assert.equal(c.intent, 'payment');
    assert.equal(c.amount, 1000);
    assert.equal(c.mode, 'cash');
    assert.equal(c.date, today);
  }
});

test('payment without mode asks cash or UPI', () => {
  assert.deepEqual(p('Amit ne 500 rupaye diye').missing, ['mode']);
});

test('"Kiska payment pending hai?" and "Ramesh ki parchi bhejo"', () => {
  assert.equal(p('Kiska payment pending hai?').intent, 'query_pending');
  const b = p('Ramesh ki parchi bhejo');
  assert.equal(b.intent, 'bill');
  assert.equal(b.customer.id, 1);
});

test('"Aaj se 1 litre kar do" asks whether it is ongoing', () => {
  const c = p('Sunita ko aaj se 1 litre kar do');
  assert.equal(c.intent, 'qty_change');
  assert.deepEqual(c.missing, ['duration']);
});

test('"Kal shaam ko dena" → one-day timing change', () => {
  const c = p('Sunita ko kal shaam ko dena');
  assert.equal(c.intent, 'slot_change');
  assert.equal(c.slot, 'evening');
  assert.deepEqual(c.dates, ['2026-11-29']);
});

test('"kal" means yesterday for things that already happened', () => {
  const c = p('Ramesh ke yahan kal doodh nahi mila');
  assert.equal(c.intent, 'not_received');
  assert.deepEqual(c.dates, ['2026-11-27']);
});

test('paav is 0.25 L and asks to confirm', () => {
  const c = p('Ramesh ko paav extra dena');
  assert.equal(c.qty, 0.25);
  assert.ok(c.confirmPaav);
});

test('unknown customer is asked, never guessed', () => {
  const c = p('Mohan ko kal doodh mat dena');
  assert.ok(c.missing.includes('customer'));
  assert.equal(c.customer, null);
});

test('spoken answers resolve to field values', () => {
  assert.equal(resolveSpoken('purpose', 'compensation', { today }), 'compensation');
  assert.equal(resolveSpoken('mode', 'यूपीआई', { today }), 'upi');
  assert.equal(resolveSpoken('customer', 'सुनीता', { customers, today }), 4);
  assert.equal(resolveSpoken('duration', 'hamesha ke liye', { today }), 'ongoing');
});

test('delivery questions are answered, and need a question word so changes stay changes', () => {
  const kal = p('Kal kitna doodh jaana hai?');
  assert.equal(kal.intent, 'query_delivery');
  assert.equal(kal.date, '2026-11-29');
  assert.equal(p('आज किसके यहां दूध नहीं जाएगा').date, '2026-11-28');
  assert.equal(p('kal subah kitne ghar').slot, 'morning');
  assert.equal(p('रमेश को कल कितना दूध जाएगा').customer.name, 'Ramesh Kumar');
  assert.equal(p('Kal kitna doodh gaya tha?').date, '2026-11-27');
  assert.notEqual(p('Ramesh ki delivery kal se shaam ko kar do').intent, 'query_delivery');
  assert.equal(p('Ramesh ka kitna baaki hai').intent, 'bill', 'his own dues: not a delivery question, not the whole list');
});

test('spoken Devanagari forms: नहीं चाहिए is a skip, रेट is a rate, अगले महीने means the 1st', () => {
  const skip = p('रमेश को कल से तीन दिन दूध नहीं चाहिए');
  assert.equal(skip.intent, 'skip');
  assert.deepEqual(skip.dates, ['2026-11-29', '2026-11-30', '2026-12-01']);
  const rate = p('अगले महीने से रमेश का रेट 58 रुपए');
  assert.equal(rate.intent, 'rate');
  assert.equal(rate.rate, 58);
  assert.equal(rate.effective_from, '2026-12-01');
});

test('a name that is not a customer is named back, not answered for everyone', () => {
  for (const t of ['mohit ko kitna dudh becha?', 'मोहित को कितना दूध बेचा']) {
    const c = p(t);
    assert.equal(c.intent, 'query_delivery');
    assert.equal(c.heardName, 'Mohit');
    assert.deepEqual(c.missing, ['customer']);
  }
  assert.equal(p('Mohit ko kal doodh mat dena').heardName, 'Mohit');
  // Words before "ko / se / ka" that are not people.
  for (const t of ['13 tareekh ko do litre extra diya', 'kal se 3 din doodh mat dena', 'UPI se 500 mile', 'is mahine ka bill bhejo', 'arre suno kal ko doodh mat dena']) {
    assert.equal(p(t).heardName, undefined, t);
  }
});

test('"kitna doodh becha / gaya" over a stretch of days is added up', () => {
  const span = (t) => { const c = p(t); return [c.intent, c.customer?.name ?? null, c.from, c.to]; };
  assert.deepEqual(span('Ramesh ko kitna doodh becha?'), ['query_delivery', 'Ramesh Kumar', '2026-11-01', '2026-11-28']);
  assert.deepEqual(span('ramesh ko is mahine kitna doodh diya?'), ['query_delivery', 'Ramesh Kumar', '2026-11-01', '2026-11-28']);
  assert.deepEqual(span('pichle mahine kitna doodh becha'), ['query_delivery', null, '2026-10-01', '2026-10-31']);
  assert.deepEqual(span('October mein Ramesh ko kitna doodh gaya'), ['query_delivery', 'Ramesh Kumar', '2026-10-01', '2026-10-31']);
  assert.deepEqual(span('pichhle 7 din mein kitna doodh gaya'), ['query_delivery', null, '2026-11-22', '2026-11-28']);
  assert.deepEqual(span('agle 3 din kitna doodh jayega'), ['query_delivery', null, '2026-11-29', '2026-12-01']);
  // One day stays a day.
  const one = p('kal kitna doodh gaya');
  assert.equal(one.date, '2026-11-27');
  assert.equal(one.from, undefined);
});
