// Changing and taking back saved records by voice: cancel, undo, correct, stop and restart, customer details.
// Each test speaks, answers any question by voice, says "haan", then checks the database itself.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';

process.env.DEMO_TODAY = '2026-11-28';
const { openDb } = await import('../server/db.js');
const { seedDemo } = await import('../server/seed.js');
const { createApp } = await import('../server/index.js');
const { parseCommand } = await import('../server/parser.js');

let server;
let base;
let db;
const post = async (path, body, who = 'Maa') => {
  const r = await fetch(base + path, { method: 'POST', headers: { 'content-type': 'application/json', 'x-operator': who }, body: JSON.stringify(body) });
  return { status: r.status, ...(await r.json()) };
};
const get = async (path) => (await fetch(base + path)).json();
const one = (sql, ...a) => db.prepare(sql).get(...a);

// Speak, answer each open question with the next reply, then confirm.
async function voice(text, replies = [], { save = true, who = 'Maa' } = {}) {
  let p = await post('/api/parse', { text }, who);
  for (const spoken of replies) {
    const q = p.questions.find((x) => !x.soft) || p.questions[0];
    if (!q) break;
    p = await post('/api/answer', { command: p.command, field: q.field, spoken }, who);
  }
  const out = save && p.ready && !p.readOnly ? await post('/api/commit', { command: p.command }, who) : null;
  return { p, out };
}
const onDay = async (date, name) => {
  const d = await get(`/api/delivery?date=${date}`);
  return [...d.morning, ...d.evening].find((i) => i.name.startsWith(name)) || null;
};
const idOf = (name) => one('SELECT id FROM customers WHERE name LIKE ?', `${name}%`).id;

before(async () => {
  db = openDb(':memory:');
  seedDemo(db, process.env.DEMO_TODAY);
  server = createApp(db, { rephrase: null }).listen(0);
  await new Promise((r) => server.once('listening', r));
  base = `http://127.0.0.1:${server.address().port}`;
});
after(() => server.close());

test('"1 December se 2 litre" and "3 December se shaam ko" ask how long, then save from that date', async () => {
  let r = await voice('Ramesh ko 1 December se 2 litre kar do', ['hamesha']);
  assert.equal(r.p.command.intent, 'ongoing_qty');
  assert.equal(r.p.command.effective_from, '2026-12-01');
  assert.equal(r.out.ok, true);
  assert.equal((await onDay('2026-12-02', 'Ramesh')).total, 2);
  assert.equal((await onDay('2026-11-30', 'Ramesh')).total, 1, 'days before stay as they were');

  r = await voice('Ramesh ko 3 December se shaam ko doodh dena', ['3 din']);
  assert.equal(r.p.command.intent, 'slot_change');
  assert.deepEqual(r.p.command.dates, ['2026-12-03', '2026-12-04', '2026-12-05']);
  assert.equal(r.out.ok, true);
  assert.equal((await onDay('2026-12-04', 'Ramesh')).slot, 'evening');
  assert.equal((await onDay('2026-12-06', 'Ramesh')).slot, 'morning');

  const range = parseCommand('1 December se 5 December tak Ramesh ko doodh mat dena', { customers: [{ id: 1, name: 'Ramesh Kumar' }], today: '2026-11-28' });
  assert.equal(range.dates.length, 5, 'a range with month names is every day in it');
});

test('cancel sentences never create a record, and the cancelled one is kept, marked cancelled', async () => {
  const id = idOf('Amit');
  const paid = await voice('Amit ne 700 rupaye cash diye');
  const payId = paid.out.undo.payments[0];
  const rows = () => one('SELECT COUNT(*) n FROM payments').n;
  const before = rows();
  const r = await voice('Amit ka 700 wala payment cancel karo');
  assert.equal(r.p.command.intent, 'cancel');
  assert.match(r.p.readback, /₹700 cash payment/);
  assert.equal(r.out.ok, true);
  assert.equal(rows(), before, 'no new payment row');
  assert.equal(one('SELECT status FROM payments WHERE id=?', payId).status, 'voided');
  assert.equal(one("SELECT COUNT(*) n FROM payments WHERE customer_id=? AND amount=700 AND status='confirmed'", id).n, 0);

  const rate = await voice('Amit ka naya rate cancel karo', [], { save: false });
  assert.equal(rate.p.command.intent, 'cancel', 'not a new rate');
  assert.equal(rate.p.readOnly, true, 'Amit has only his first rate, so there is nothing to cancel');

  const none = await voice('Amit ka 999 wala payment cancel karo', [], { save: false });
  assert.equal(none.p.readOnly, true);
  assert.match(none.p.readback, /₹999 ka koi payment record nahi mila/);
});

test('"abhi wala wapas lo" takes back the speaker\'s own last save, not someone else\'s', async () => {
  const a = await voice('Deepak ko 12 December ko 1 litre extra dena', ['paise wala'], { who: 'Papa' });
  const b = await voice('Sunita ko 12 December ko doodh mat dena', [], { who: 'Maa' });
  const r = await voice('Galti ho gayi, abhi wala wapas lo', [], { who: 'Papa' });
  assert.equal(r.p.command.intent, 'undo_last');
  assert.match(r.p.readback, /Papa ki aakhri entry/);
  assert.equal(r.out.ok, true);
  assert.equal(one('SELECT status FROM events WHERE id=?', a.out.undo.events[0]).status, 'voided');
  assert.equal(one('SELECT status FROM events WHERE id=?', b.out.undo.events[0]).status, 'confirmed', "Maa's entry stays");
  // Undoing a cancel brings the record back.
  const c = await voice('Sunita ka 12 December wala skip hata do');
  assert.equal(c.out.ok, true);
  await voice('abhi wala wapas lo');
  assert.equal(one('SELECT status FROM events WHERE id=?', b.out.undo.events[0]).status, 'confirmed');
});

test('a payment is corrected by voice: amount, then cash or UPI', async () => {
  const id = idOf('Kavita');
  await voice('Kavita ne 400 rupaye UPI se diye');
  let r = await voice('Kavita ka 400 wala payment 450 tha');
  assert.equal(r.p.command.intent, 'fix_payment');
  assert.equal(r.out.ok, true);
  let p = one("SELECT * FROM payments WHERE customer_id=? AND status='confirmed' ORDER BY id DESC", id);
  assert.deepEqual([p.amount, p.mode], [450, 'upi']);
  r = await voice('Kavita ka payment UPI nahi cash tha');
  assert.equal(r.out.ok, true);
  p = one("SELECT * FROM payments WHERE customer_id=? AND status='confirmed' ORDER BY id DESC", id);
  assert.deepEqual([p.amount, p.mode], [450, 'cash']);
  assert.equal(one("SELECT COUNT(*) n FROM payments WHERE customer_id=? AND status='voided'", id).n, 2, 'both earlier versions kept');
});

test('extra, not-received, one-day changes and ongoing changes can each be cancelled by voice', async () => {
  await voice('Rakesh ko 14 December ko aadha litre extra dena', ['paise wala']);
  assert.equal((await onDay('2026-12-14', 'Rakesh')).total, 1.5);
  let r = await voice('Rakesh ko 14 December ko extra mat dena');
  assert.equal(r.p.command.intent, 'cancel', 'only the extra goes, not the day\'s milk');
  assert.equal(r.out.ok, true);
  assert.equal((await onDay('2026-12-14', 'Rakesh')).total, 1);

  const pooja = idOf('Pooja');
  const bill = async () => (await get(`/api/bill/${pooja}?month=2026-11`)).statement.closing;
  const was = await bill();
  await voice('Pooja ke yahan kal doodh nahi mila');
  assert.ok((await bill()) < was);
  r = await voice('Pooja ka kal ka nahi mila wala hata do');
  assert.equal(r.out.ok, true);
  assert.equal(await bill(), was, 'the bill is back to what it was');

  await voice('Rakesh ko 15 December ko 2 litre dena');
  r = await voice('Rakesh ka 15 December wala badlav hata do');
  assert.equal(r.out.ok, true);
  assert.equal((await onDay('2026-12-15', 'Rakesh')).total, 1);

  await voice('Rakesh ka rate 1 January se 64 karna');
  r = await voice('Rakesh ka 64 wala rate hata do');
  assert.equal(r.out.ok, true);
  assert.equal(one("SELECT COUNT(*) n FROM rates WHERE customer_id=? AND rate=64 AND status='confirmed'", idOf('Rakesh')).n, 0);
});

test('a customer who stops is kept with their dues; changes are refused until they are added back', async () => {
  const id = idOf('Harish');
  await voice('Harish ko 10 December ko 1 litre extra dena', ['paise wala']);
  let r = await voice('Harish ne doodh lena band kar diya');
  assert.equal(r.p.command.intent, 'stop');
  assert.ok(r.p.warnings.some((w) => /1 entry .*cancel hogi/.test(w)), 'says the later extra goes too');
  assert.equal(r.out.ok, true);
  assert.equal(await onDay('2026-11-29', 'Harish'), null);
  assert.equal(await onDay('2026-12-10', 'Harish'), null, 'the extra recorded for later is cancelled');
  const summary = (await get('/api/customers')).find((c) => c.id === id);
  assert.equal(summary.stoppedFrom, '2026-11-28');

  r = await voice('Harish ko kal aadha litre extra dena', ['paise wala']);
  assert.equal(r.out.ok, false);
  assert.match(r.out.error, /band hai/);
  r = await voice('Harish ne 300 rupaye cash diye');
  assert.equal(r.out.ok, true, 'dues can still be paid');

  r = await voice('Harish ko wapas jodo');
  assert.equal(r.p.command.intent, 'restart');
  assert.equal(r.out.ok, true);
  assert.ok(await onDay('2026-11-29', 'Harish'), 'back on the list with the same milk');

  r = await voice('Harish ko 1 December se doodh mat dena', ['jab tak phir na bolein']);
  assert.equal(r.p.command.intent, 'stop');
  assert.equal(r.out.ok, true);
  assert.ok(await onDay('2026-11-30', 'Harish'));
  assert.equal(await onDay('2026-12-01', 'Harish'), null);
  r = await voice('Harish ka doodh phir se shuru karo');
  assert.equal(r.p.command.intent, 'restart', '"phir se shuru" restarts a stopped customer');
  assert.equal(r.out.ok, true);
  assert.ok(await onDay('2026-12-01', 'Harish'));
});

test('phone and name are changed by voice, read back, and can be taken back', async () => {
  const id = idOf('Sunita');
  let r = await voice('Sunita ka phone number 9876501234 hai');
  assert.equal(r.p.command.intent, 'update_customer');
  assert.equal(r.out.ok, true);
  assert.equal(one('SELECT phone FROM customers WHERE id=?', id).phone, '9876501234');
  r = await voice('Sunita ka number kya hai?');
  assert.equal(r.p.readOnly, true);
  assert.match(r.p.readback, /9876501234/);

  r = await voice('Sunita ka naam badal ke Sunita Rani kar do');
  assert.equal(r.p.command.name, 'Sunita Rani');
  assert.equal(r.out.ok, true);
  const old = r.p.command.oldValue;
  // The one-tap "Wapas lo" on the saved card.
  const back = await post('/api/void', { ...r.out.undo, undo: true });
  assert.equal(back.ok, true);
  assert.equal(one('SELECT name FROM customers WHERE id=?', id).name, old);
});

test('a customer added by mistake is taken back with "abhi wala wapas lo"', async () => {
  await voice('Naya customer naam Galat Singh, 1 litre subah, rate 60');
  assert.ok((await get('/api/customers')).some((c) => c.name === 'Galat Singh'));
  const r = await voice('abhi wala wapas lo');
  assert.equal(r.out.ok, true);
  assert.ok(!(await get('/api/customers')).some((c) => c.name === 'Galat Singh'));
});

test('ordinary sentences stay what they were', () => {
  const customers = [{ id: 1, name: 'Ramesh Kumar' }, { id: 2, name: 'Meena Sharma' }];
  const p = (t) => parseCommand(t, { customers, today: '2026-11-28' });
  assert.equal(p('Ramesh ka kal ka doodh cancel karo').intent, 'skip');
  assert.equal(p('Ramesh ne 500 rupaye diye').intent, 'payment');
  assert.equal(p('Ramesh ka 500 jama karo').intent, 'payment', '"karo" alone does not correct a payment');
  assert.equal(p('Ramesh ne 500 nahi diye').intent, 'bill');
  // "wo" (she) is not the English "who": this is a 7-day stop, not a question.
  const meena = p('Meena aunty ka doodh kal se band, wo gaon ja rahi hain ek hafte ke liye');
  assert.equal(meena.intent, 'skip');
  assert.equal(meena.dates.length, 7);
  assert.equal(p('रमेश का पेमेंट कैंसल करो').intent, 'cancel');
  assert.equal(p('Ramesh ko kal se doodh mat dena').missing.includes('duration'), true, 'asks how long');
});
