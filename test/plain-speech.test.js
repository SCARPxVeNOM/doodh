// Everyday sentences read with no AI key at all: the rules do this work themselves.
// 211 sentences in all, the way a dairy family might say them, in Hinglish and some English.
// The demo data is fixed to 28 Nov 2026 (a Saturday), so dates and answers are exact.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';

process.env.DEMO_TODAY = '2026-11-28';
const { openDb } = await import('../server/db.js');
const { seedDemo } = await import('../server/seed.js');
const { createApp } = await import('../server/index.js');

let db;
let server;
let base;
const parse = async (text) => (await fetch(`${base}/api/parse`, { method: 'POST', headers: { 'content-type': 'application/json', 'x-operator': 'Maa' }, body: JSON.stringify({ text }) })).json();

before(async () => {
  db = openDb(':memory:');
  seedDemo(db, process.env.DEMO_TODAY);
  server = createApp(db, { rephrase: null }).listen(0);
  await new Promise((r) => server.once('listening', r));
  base = `http://127.0.0.1:${server.address().port}`;
});
after(() => server.close());

// [what was said, the action (or actions) it may be read as]
const SAID = [
  // Skip
  ["Rakesh ji ke ghar parso koi nahi rahega", 'skip'],
  ["Suresh ke ghar kal koi nahi hoga", 'skip'],
  ["Kal Amit ke yahan mat jaana", 'skip'],
  ["Kal Ramesh ke ghar mat jana", 'skip'],
  ["Ramesh ke yahan kal doodh nahi jayega", 'skip'],
  ["Meena ji ka doodh kal rok dena", 'skip'],
  ["Harish ka kal ka doodh nahi", 'skip'],
  ["Kavita didi 2 din ke liye mayke ja rahi hain, kal se", 'skip'],
  ["Deepak parso se teen din ke liye gaon ja rahe hain", 'skip'],
  ["Pooja ne bola kal mat aana", 'skip'],
  ["Amit kal ghar pe nahi hai", 'skip'],
  ["Sunita ji kal se 4 din bahar hain", 'skip'],
  ["Ramesh ko kal se 3 din tak doodh mat dena", 'skip'],
  ["Kal Suresh ko chhutti", 'skip'],
  ["No milk for Ramesh tomorrow", 'skip'],
  ["Skip Amit's milk on Sunday", 'skip'],
  ["Ramesh is out of town for 3 days from tomorrow", 'skip'],
  ["Kal subah Amit ka doodh mat dena", 'skip'],
  // Extra
  ["Suresh ko kal 1 litre zyada dena", 'extra'],
  ["Amit ke ghar kal mehmaan aa rahe hain, 2 litre extra chahiye", 'extra'],
  ["Kal Pooja ko aadha litre aur dena", 'extra'],
  ["Ramesh ko aaj ek litre extra diya, paise lenge", 'extra'],
  ["Kavita ne aaj 1 litre aur liya", 'extra'],
  ["Give Suresh 1 litre extra tomorrow", 'extra'],
  ["Deepak ke ghar kal function hai, 3 litre zyada bhejna", 'extra'],
  ["Sunita ko kal ek litre extra, bill mein jodna", 'extra'],
  // Quantity change
  ["Amit ko ab se 2 litre dena", 'ongoing_qty'],
  ["Meena ka doodh aadha litre kar do", 'qty_change'],
  ["Deepak ko kal se hamesha 1 litre dena", 'ongoing_qty'],
  ["Sunita ji ko roz 1 litre chahiye ab se", 'ongoing_qty'],
  ["Ramesh ka doodh badha ke 2 litre kar do", 'qty_change|ongoing_qty'],
  ["Harish ka doodh kam karke paav kar do", 'qty_change'],
  ["Agle hafte Kavita ko 2 litre dena", 'temp_qty'],
  ["Pooja ko kal 2 litre dena hai", 'temp_qty|extra'],
  ["Amit ka doodh kal se dedh litre", 'qty_change'],
  ["From tomorrow give Amit 2 litres daily", 'ongoing_qty'],
  // Timing
  ["Pooja ko kal subah de dena", 'slot_change'],
  ["Suresh ko ab se subah dena", 'ongoing_slot'],
  ["Amit ka doodh kal shaam ko bhejna", 'slot_change'],
  ["Kavita ki delivery ab se subah karni hai", 'ongoing_slot'],
  // Payment
  ["Amit ne 500 rupaye diye", 'payment'],
  ["Ramesh se 1000 mile cash mein", 'payment'],
  ["Suresh ne 2000 GPay kiye", 'payment'],
  ["Kavita 450 de gayi", 'payment'],
  ["Deepak ka 1200 aa gaya UPI se", 'payment'],
  ["Pooja ne aaj paanch sau diye nakad", 'payment'],
  ["Received 800 from Sunita by UPI", 'payment'],
  ["Sunita paid 800 cash", 'payment'],
  ["Rakesh ji ne 1500 PhonePe kar diye", 'payment'],
  ["Meena ne 300 jama kiye", 'payment'],
  ["Harish se dedh hazaar mil gaye", 'payment'],
  ["Amit ne advance 1000 diye", 'payment'],
  ["Harish ji ne pichhle mahine ka pura hisaab de diya", 'payment'],
  ["Amit sab paise de gaya", 'payment'],
  ["Kavita ne poora bill chuka diya UPI se", 'payment'],
  ["Suresh ka hisaab barabar ho gaya", 'payment'],
  // Not received
  ["Rakesh bol rahe the kal doodh nahi aaya", 'not_received'],
  ["Sunita ke ghar aaj ka doodh gayab tha", 'not_received'],
  ["Meena ji ko kal doodh nahi mila", 'not_received'],
  ["Amit ke yahan aaj doodh nahi pahuncha", 'not_received'],
  // Rate
  ["Sabka rate 1 tareekh se 62 kar do", 'rate'],
  ["Ramesh ka rate agle mahine se 58", 'rate'],
  ["Doodh ka bhav 1 December se 65 ho jayega sabke liye", 'rate'],
  ["Amit ka rate 1 December se 62 rupaye litre", 'rate'],
  // Bills
  ["Amit ka bill bhejo", 'bill'],
  ["Ramesh ka hisaab batao", 'bill'],
  ["Sabko bill bhej do", 'bill_all'],
  ["Is mahine ka sabka hisaab", 'bill_all'],
  ["Suresh ki parchi bana do", 'bill'],
  ["Kavita ko reminder bhejo", 'bill'],
  // Questions the rules should answer
  ["Kal kitna doodh jayega", 'query_delivery'],
  ["Aaj shaam kitna doodh chahiye", 'query_delivery'],
  ["Kal subah kis kis ko doodh jana hai", 'query_delivery'],
  ["Kaun kaun baaki hai", 'query_pending'],
  ["Total kitna paisa baaki hai", 'query_pending'],
  ["Sabse zyada kiska baaki hai", 'query_pending'],
  ["Is mahine kitni kamai hui", 'query_delivery'],
  ["Amit ka number kya hai", 'query_customer'],
  ["Ramesh kitna doodh leta hai", 'query_customer|query_delivery'],
  ["Total kitne log hain", 'query_customers'],
  ["Shaam wale grahak kaun hain", 'query_customers'],
  ["Kal kiski chhutti hai", 'query_delivery'],
  ["Amit ne last payment kab kiya", 'query_customer'],
  ["Amit ka kitna baaki hai", 'bill'],
  ["Is mahine kitna paisa aaya", 'query_delivery'],
  ["Aaj kisne payment kiya", 'query_delivery|query_list'],
  ["Kis kis ka rate 60 hai", 'query_list'],
  ["Kis kis ka rate 60 se zyada hai", 'query_list'],
  ["Kitne log shaam ko lete hain", 'query_customers|query_list'],
  ["Sabse purana grahak kaun hai", 'query_list'],
  ["Kitne grahak UPI se dete hain", 'query_list'],
  ["Kaun UPI se deta hai", 'query_list'],
  ["Kisne advance diya hai", 'query_list'],
  ["Kisne sabse zyada advance diya hai", 'query_list'],
  ["Sabse zyada doodh kaun leta hai", 'query_list'],
  ["Sabse kam doodh kaun leta hai", 'query_list'],
  ["Kiska rate sabse kam hai", 'query_list'],
  ["Roz kitna doodh jaata hai", 'query_delivery|query_list'],
  ["Ek din mein kitna doodh lagta hai", 'query_delivery|query_list'],
  ["Pichhle mahine kitna doodh gaya", 'query_delivery'],
  ["Kitne logon ka payment baaki hai", 'query_pending'],
  ["Kaun kaun band hai", 'query_customers'],
  // Edits and undo
  ["Abhi wala galat hai, hata do", 'undo_last'],
  ["Ramesh ka 500 wala payment cancel karo", 'cancel'],
  ["Kal wala extra hata do", 'cancel'],
  ["Wapas lo", 'undo_last'],
  // Customers
  ["Gopal bhaiya naye aaye hain gali mein, unko 2 litre subah ka chahiye, 60 wala", 'add_customer'],
  ["Naya grahak Mohan, 1 litre shaam, 58 rupaye", 'add_customer'],
  ["Mohan ji ko bhi doodh dena shuru karo, roz 1 litre subah, 60 ka rate", 'add_customer'],
  ["Harish shahar chhod ke chale gaye", 'stop'],
  ["Ramesh ne doodh lena band kar diya", 'stop'],
  ["Sunita wapas aa gayi, kal se doodh shuru", 'resume|restart'],
  ["Amit ka number 9876543210 kar do", 'update_customer'],
  // Skip / away
  ["Suresh ji parso se ek hafte ke liye bahar ja rahe hain", 'skip'],
  ["Kal aur parso Meena ke yahan doodh mat dalna", 'skip'],
  ["Pooja ki shaadi hai, 3 tareekh se 5 tareekh tak doodh band", 'skip'],
  ["Somvar ko Harish ko doodh nahi chahiye", 'skip'],
  ["Amit ka parivaar kal tour pe ja raha hai", 'skip'],
  ["Kavita ke ghar pe kal tala lagega", 'skip'],
  ["Rakesh agle teen din nahi honge", 'skip'],
  ["Deepak ji ki family 2 din ke liye bahar hai kal se", 'skip'],
  ["Ramesh ka 1 se 3 December tak doodh mat dena", 'skip'],
  ["Sunita ki chhutti hai kal", 'skip'],
  ["Harish says no milk on Monday", 'skip'],
  ["Kal Pooja ke ghar band hai", 'skip'],
  // Extra / qty
  ["Kal Amit ko 2 litre extra bhejna, paise lenge", 'extra'],
  ["Meena ko aaj aadha litre extra diya tha muft mein", 'extra'],
  ["Deepak ko kal teen litre dena hai", 'temp_qty'],
  ["Kavita ko sirf kal ke liye 2 litre", 'temp_qty'],
  ["Ramesh ko ab se roz dedh litre", 'ongoing_qty'],
  ["Suresh ka doodh ab se 1 litre kar do hamesha ke liye", 'ongoing_qty'],
  ["Harish ka doodh kal aur parso aadha litre", 'temp_qty'],
  ["Pooja ka doodh ek litre kam kar do", 'qty_change'],
  ["Amit wants 2 litres from Monday", 'qty_change|ongoing_qty'],
  ["Sunita ke yahan kal sawa litre jayega", 'temp_qty'],
  // Slot
  ["Amit ka doodh ab se shaam ko jayega", 'ongoing_slot'],
  ["Kavita ko kal subah ki jagah shaam ko dena", 'slot_change'],
  ["Deepak ko hamesha shaam ko dena ab se", 'ongoing_slot'],
  // Payment
  ["Suresh ne aaj 2000 diye online", 'payment'],
  ["Amit 700 cash de gaya", 'payment'],
  ["Kavita ne 450 rupaye GPay se bheje", 'payment'],
  ["Ramesh ne kal 1000 diye the cash mein", 'payment'],
  ["Deepak ji se 1500 mil gaye UPI pe", 'payment'],
  ["Pooja ne 500 ka payment kiya PhonePe se", 'payment'],
  ["Harish ke 300 aaye nakad", 'payment'],
  ["Meena aunty ne 200 rupaye diye", 'payment'],
  ["Rakesh ne poora hisaab chukta kar diya cash mein", 'payment'],
  ["Sunita ne apna sab baaki de diya", 'payment'],
  ["Kavita ka payment aa gaya 450", 'payment'],
  ["Got 900 from Pooja via UPI", 'payment'],
  // Not received / complaints
  ["Amit ne bola aaj doodh nahi aaya", 'not_received'],
  ["Kal Meena ko doodh mila hi nahi", 'not_received'],
  ["Ramesh ka kal ka doodh nahi pahuncha", 'not_received'],
  // Rate
  ["Ramesh ka rate 1 December se 60 kar do", 'rate'],
  ["Sabka bhav agle mahine se 62 rupaye", 'rate'],
  ["Harish ka rate kal se 58", 'rate'],
  // Bills / reminders
  ["Ramesh ka November ka bill bhej do", 'bill'],
  ["Pooja ko payment ka reminder bhejo", 'bill'],
  ["Sabko yaad dilao", 'bill_all|query_pending'],
  ["Amit ka khata dikhao", 'bill'],
  ["Pichhle mahine ka sabka hisaab bhejo", 'bill_all'],
  // Questions
  ["Kal subah kitna doodh lagega", 'query_delivery'],
  ["Aaj kitne ghar doodh jaana hai", 'query_delivery'],
  ["Kal kis kis ki chhutti hai", 'query_delivery'],
  ["Amit ka kitna baaki hai", 'bill'],
  ["Kiska kiska paisa baaki hai", 'query_pending'],
  ["Kitne logon ne is mahine payment nahi kiya", 'query_pending'],
  ["Is mahine kitna doodh becha", 'query_delivery'],
  ["Pichhle hafte kitna paisa aaya", 'query_delivery'],
  ["Aaj kisne kisne paise diye", 'query_delivery'],
  ["Kal kisne payment kiya", 'query_delivery'],
  ["Kaun kaun cash deta hai", 'query_list'],
  ["Is mahine UPI se kisne diya", 'query_list'],
  ["Kis kis ka rate 55 hai", 'query_list'],
  ["Kis kis ka rate 58 se kam hai", 'query_list'],
  ["Sabse mehnga rate kiska hai", 'query_list'],
  ["Kitne grahakon ka rate 60 hai", 'query_list'],
  ["Kisko 2 litre jaata hai", 'query_list'],
  ["Kaun kaun 1 litre se zyada leta hai", 'query_list'],
  ["Kisko aadha litre jaata hai", 'query_list'],
  ["Is mahine sabse zyada doodh kisne liya", 'query_list|query_delivery'],
  ["Is mahine sabse kam doodh kisko gaya", 'query_list'],
  ["Kal sabse zyada doodh kisko jayega", 'query_list'],
  ["Kiska number nahi hai", 'query_list'],
  ["Kis kis ka 1000 se zyada baaki hai", 'query_list'],
  ["Sabse kam baaki kiska hai", 'query_list'],
  ["Sabse naya grahak kaun hai", 'query_list'],
  ["Subah wale grahak kitne hain", 'query_customers'],
  ["Kaun kaun shaam ko leta hai", 'query_customers'],
  ["Amit ka rate kitna hai", 'query_customer'],
  ["Suresh ka phone number batao", 'query_customer'],
  ["Deepak kab se doodh le raha hai", 'query_customer'],
  ["Kavita ne last payment kab kiya", 'query_customer'],
  ["Pooja ka kal ka doodh hai kya", 'query_delivery'],
  ["Amit se kitna lena hai", 'bill'],
  ["Who has not paid", 'query_pending'],
  ["How much milk tomorrow", 'query_delivery'],
  ["How many customers", 'query_customers'],
  // Undo / fix
  ["Abhi jo likha wo galat hai", 'undo_last'],
  ["Ramesh ka aaj wala payment hata do", 'cancel'],
  ["Kavita ka 450 nahi 500 tha", 'payment|fix_payment'],
  ["Amit ka kal ka extra cancel karo", 'cancel'],
  ["Pichhli entry mita do", 'undo_last'],
  // Customers
  ["Naya grahak Ramu, 1 litre subah, 60 rupaye, phone 9876512345", 'add_customer'],
  ["Sharma ji ke padosi Mohan naye aaye hain, 1 litre shaam, rate 58", 'add_customer'],
  ["Gopal ko bhi roz 2 litre subah dena shuru karo, 60 rupaye litre", 'add_customer'],
  ["Harish ab doodh nahi lenge, unka naam hata do", 'stop'],
  ["Deepak ji ka transfer ho gaya, shahar chhod diya", 'stop'],
  ["Meena wapas aa gayi hai, phir se doodh dena", 'resume|restart'],
  ["Suresh ka naya number 9876598765 hai", 'update_customer'],
  ["Amit ka naam Amit Kumar Sharma kar do", 'update_customer'],
];

test('everyday sentences are read by the rules alone, with no AI key', async () => {
  const wrong = [];
  for (const [text, want] of SAID) {
    const p = await parse(text);
    if (!want.split('|').includes(p.command.intent)) wrong.push(`${text} → ${p.command.intent} (want ${want})`);
  }
  assert.deepEqual(wrong, []);
  assert.ok(SAID.length >= 200);
});

test('the details are right too: dates, amounts, names and paid or free', async () => {
  const c = async (text) => (await parse(text)).command;
  assert.deepEqual((await c('Rakesh ji ke ghar parso koi nahi rahega')).dates, ['2026-11-30']);
  assert.deepEqual((await c('Ramesh is out of town for 3 days from tomorrow')).dates, ['2026-11-29', '2026-11-30', '2026-12-01']);
  assert.deepEqual((await c('Kavita didi 2 din ke liye mayke ja rahi hain, kal se')).dates, ['2026-11-29', '2026-11-30']);
  assert.deepEqual((await c('Deepak parso se teen din ke liye gaon ja rahe hain')).dates, ['2026-11-30', '2026-12-01', '2026-12-02']);
  assert.deepEqual((await c('Kavita ke ghar pe kal tala lagega')).dates, ['2026-11-29']);

  let x = await c('Harish ka doodh kal aur parso aadha litre');
  assert.deepEqual([x.intent, x.qty, x.dates], ['temp_qty', 0.5, ['2026-11-29', '2026-11-30']], '"aur" between two days is not "more"');
  assert.equal((await c('Sunita ko kal ek litre extra, bill mein jodna')).purpose, 'paid');
  assert.equal((await c('Ramesh ko aaj ek litre extra diya, paise lenge')).purpose, 'paid');

  x = await c('Kavita 450 de gayi');
  assert.deepEqual([x.intent, x.amount, x.customer.name], ['payment', 450, 'Kavita Mishra']);
  assert.equal((await c('Harish se dedh hazaar mil gaye')).amount, 1500);
  x = await c('Suresh ka hisaab barabar ho gaya');
  assert.deepEqual([x.intent, x.full], ['payment', true]);

  x = await c('Sharma ji ke padosi Mohan naye aaye hain, 1 litre shaam, rate 58');
  assert.deepEqual([x.intent, x.name, x.qty, x.slot, x.rate], ['add_customer', 'Mohan', 1, 'evening', 58], 'the new neighbour, not Amit Sharma');
  assert.equal((await c('Kavita ko reminder bhejo')).send, true);
});

test('questions that pick customers out are answered from the records, never saved', async () => {
  const ask = async (text) => {
    const p = await parse(text);
    assert.equal(p.readOnly, true, text);
    assert.equal(p.aiStatus, undefined, text);
    return p.readback;
  };
  assert.equal(await ask('Kis kis ka rate 60 se zyada hai?'), 'Kisi grahak ka rate ₹60 se zyada nahi hai. Rate ₹55 se ₹60/litre tak hai.');
  assert.equal(await ask('Kis kis ka rate 58 se kam hai'), '₹58 se kam rate wale 2 grahak: Harish Patel aur Ramesh Kumar.');
  assert.equal(await ask('Kiska rate sabse kam hai'), 'Sabse kam rate ₹55/litre: Harish Patel aur Ramesh Kumar.');
  assert.equal(await ask('Sabse purana grahak kaun hai?'), 'Sab 10 grahak 1 Oct se jude hain, ek hi din se.');
  assert.match(await ask('Kitne grahak UPI se dete hain?'), /^3 grahakon ne UPI se payment kiya hai: Rakesh Gupta, Ramesh Kumar aur Kavita Mishra\. Kul ₹[\d,.]+\.$/);
  assert.equal(await ask('Kisne advance diya hai?'), 'Kisi ka advance jama nahi hai.');
  assert.equal(await ask('Sabse kam doodh kaun leta hai'), 'Roz sabse kam doodh Meena Verma ko, paav (0.25 L).');
  assert.equal(await ask('Kisko aadha litre jaata hai'), 'Roz aadha litre (0.5 L) doodh 2 grahakon ko: Harish Patel aur Sunita Devi.');
  assert.equal(await ask('Kal sabse zyada doodh kisko jayega'), 'Kal sabse zyada doodh Deepak Joshi ko, 3 L.');
  assert.equal(await ask('Kiska number nahi hai'), 'Sab 10 grahakon ka phone number likha hai.');
  assert.equal(await ask('Sabse kam baaki kiska hai'), 'Sabse kam baaki Meena Verma ka, ₹450.');

  const p = await parse('Kis kis ka rate 55 hai');
  assert.deepEqual(p.found.map((r) => [r.name, r.value]), [['Harish Patel', '₹55'], ['Ramesh Kumar', '₹55']]);
  const out = await (await fetch(`${base}/api/commit`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ command: p.command }) })).json();
  assert.equal(out.ok, false, 'an answer cannot be saved');
});
