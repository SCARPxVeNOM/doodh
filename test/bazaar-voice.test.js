import assert from 'node:assert/strict';
import { once } from 'node:events';
import { DatabaseSync } from 'node:sqlite';
import test from 'node:test';
import { createBazaarStore } from '../server/bazaar.js';
import { openDb } from '../server/db.js';
import { createIdentityStore } from '../server/identity.js';
import { createApp, createPrivateApp } from '../server/index.js';

const HOUR = 3600_000;
const start = Date.parse('2026-12-14T04:30:00Z'); // Monday, 10 in the morning in India
const phones = { asha: '+919876543210', bina: '+919876543211', chetan: '+919876543212', suresh: '+919876543213', dev: '+919876543214', esha: '+919876543215' };

async function setup(t, { joined = true, rephrase = null, push: makePush = null } = {}) {
  const previous = process.env.DEMO_TODAY;
  process.env.DEMO_TODAY = '2026-12-14';
  let time = start;
  const now = () => time;
  const central = new DatabaseSync(':memory:');
  const market = new DatabaseSync(':memory:');
  const books = new Map();
  const identityStore = createIdentityStore(central, { now });
  const bazaar = createBazaarStore(market, { now });
  const push = makePush && makePush(market, now);
  const app = createPrivateApp({
    identityStore, bazaar, push, now, rephrase, secureCookies: false, phoneVerifier: {},
    resolveDairy(id) { if (!books.has(id)) books.set(id, openDb(':memory:')); return books.get(id); },
  });
  const server = app.listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(async () => {
    await server[Symbol.asyncDispose]();
    for (const db of [central, market, ...books.values()]) db.close();
    if (previous === undefined) delete process.env.DEMO_TODAY; else process.env.DEMO_TODAY = previous;
  });
  async function send(who, path, body) {
    const response = await fetch(`http://127.0.0.1:${server.address().port}/api${path}`, {
      method: body ? 'POST' : 'GET', headers: { cookie: `doodh_session=${who.token}`, 'content-type': 'application/json' }, body: body && JSON.stringify(body),
    });
    return { status: response.status, ...await response.json() };
  }
  // One person talking to the app: each sentence answers the open question, like the mic does.
  function person(session, place) {
    const who = { token: session.token, member: session.member, card: null };
    if (joined && place) { bazaar.setPlace(who.member, place); bazaar.consent(who.member); }
    who.say = async (text) => {
      const q = who.card?.questions?.[0];
      who.card = q ? await send(who, '/answer', { command: who.card.command, field: q.field, spoken: text }) : await send(who, '/parse', { text });
      return who.card;
    };
    who.fresh = (text) => { who.card = null; return who.say(text); };
    who.tap = async (value) => { who.card = await send(who, '/answer', { command: who.card.command, field: who.card.questions[0].field, value }); return who.card; };
    who.yes = async () => { const { command } = who.card; const out = await send(who, '/commit', { command }); who.card = out.next || out.preview || null; return out; };
    who.get = (path) => send(who, path);
    who.post = (path, body) => send(who, path, body);
    return who;
  }
  const owner = (key, name, shopName, place) => person(identityStore.signInVerifiedOwner(phones[key], { name, locality: 'Dehradun', shopName }), place);
  const asha = owner('asha', 'Asha', 'Asha Dairy', { lat: 30.28, lng: 78 });
  const bina = owner('bina', 'Bina', 'Bina Chai', { lat: 30.298, lng: 78 });
  return { app, push, asha, bina, owner, person, identityStore, bazaar, book: (who) => books.get(who.member.businessId), wait(ms) { time += ms; }, now };
}

test('first use: location, consent, then the original instruction goes on', async (t) => {
  const { asha, bazaar } = await setup(t, { joined: false });
  let card = await asha.say('20 litre gaay ka doodh bechna hai kal subah aath baje tak');
  assert.equal(card.questions[0].kind, 'place');
  card = await asha.tap('30.2801234,78.0001234,2500'); // not accurate enough
  assert.equal(card.questions[0].field, 'place');
  assert.notEqual(card.questions[0].kind, 'place');
  card = await asha.say('Clement Town');
  assert.match(card.questions[0].question, /Aapka number Bazaar ke members/);
  card = await asha.say('haan');
  assert.equal(card.ready, true);
  assert.equal(card.readback, 'Bazaar mein: 20 litre gaay ka doodh bechna hai, Mangalvar 15 Dec, subah 8 baje tak.');
  assert.equal(bazaar.ownPosts(asha.member).length, 0); // nothing is saved before "haan"
  assert.equal((await asha.yes()).message, 'Bazaar mein post lag gayi.');
  assert.equal(bazaar.ownPosts(asha.member)[0].leftMl, 20_000);
  assert.equal(bazaar.place(asha.member).locality, 'Clement Town');
});

test('without consent a person can search but not post', async (t) => {
  const { asha, bina } = await setup(t, { joined: false });
  await asha.say('20 litre doodh bechna hai kal tak'); await asha.say('Clement Town'); await asha.say('haan'); await asha.yes();
  await bina.say('15 litre doodh chahiye kal tak');
  await bina.tap('30.27,78.01,30');
  let card = await bina.say('nahi');
  assert.equal(card.readOnly, true);
  assert.match(card.readback, /Ijazat ke bina/);
  card = await bina.fresh('kaun doodh bech raha hai');
  assert.match(card.readback, /^Asha Dairy/);
});

test('post, find, call: the buyer hears the offer and gets the number only when asked', async (t) => {
  const { asha, bina } = await setup(t);
  await asha.say('20 litre gaay ka doodh bechna hai kal subah aath baje tak 60 rupaye litre chhe fat');
  await asha.say('nahi'); // Sathi need not bargain: she talks to buyers herself
  await asha.yes();
  await bina.say('कल सुबह आठ बजे तक 15 लीटर दूध चाहिए');
  const posted = await bina.yes();
  const card = posted.next; // straight after posting, the nearest offers are read out
  assert.equal(card.readback, 'Asha Dairy, lagbhag 2 km, 20 litre gaay ka doodh, ₹60 litre, 6 fat, seller ne bataya.');
  assert.doesNotMatch(JSON.stringify(card), /9876543210|"lat"|"lng"|30\.28/);
  const called = await bina.say('haan');
  assert.deepEqual(called.call, { name: 'Asha Dairy', phone: phones.asha, label: '9876543210' });
  assert.equal(called.questions[0].soft, undefined); // the screen sends a typed reply to a soft question somewhere else
  assert.match((await bina.say('baat ho gayi')).readback, /^Badhiya/);
});

test('nearest three first, then more, and the next one after a failed call', async (t) => {
  const { bina, owner, bazaar, now } = await setup(t);
  const sellers = [1, 2, 3, 4].map((km) => {
    const s = owner(['chetan', 'suresh', 'dev', 'esha'][km - 1], `S${km}`, `Dairy ${km}`, { lat: 30.298 + km / 111.2, lng: 78 });
    return { ...s, post: bazaar.create(s.member, { direction: 'sell', quantityMl: 10_000, expiresAt: now() + 5 * HOUR }) };
  });
  let card = await bina.say('doodh dhoondo');
  assert.deepEqual(card.matches.map((m) => m.name), ['Dairy 1', 'Dairy 2', 'Dairy 3']);
  assert.match(card.readback, /^Pehla: Dairy 1.*Doosra: Dairy 2.*Teesra: Dairy 3/);
  assert.equal((await bina.say('pehle wale ko phone lagao')).call.name, 'Dairy 1');
  card = await bina.say('nahi bani agla batao');
  assert.match(card.readback, /^Dairy 2/);
  bazaar.hold(sellers[1].member, { postId: sellers[1].post.id, version: 1, kind: 'close' });
  card = await bina.say('haan'); // it closed after being read out
  assert.equal(card.call, undefined);
  assert.match(card.readback, /^Yeh post ab nahi hai\. Dairy 3/);
  card = await bina.say('aur batao');
  assert.deepEqual(card.matches.map((m) => m.name), ['Dairy 4']);
  card = await bina.say('aur batao');
  assert.match(card.questions[0].question, /10 km tak dekhun/);
  card = await bina.say('haan');
  assert.match(card.questions[0].question, /Aapki post Bazaar mein daal dun/);
  card = await bina.say('haan');
  assert.equal(card.command.intent, 'bazaar_post');
  assert.equal(card.command.direction, 'buy');
});

test('a person removed from the app can no longer be called, and their post is not shown', async (t) => {
  const { asha, bina, identityStore, bazaar, person, now } = await setup(t);
  identityStore.invite(asha.member, { phone: phones.suresh, name: 'Suresh' });
  const suresh = person(identityStore.joinInvitedDairy(identityStore.signInVerifiedPhone(phones.suresh).ticket), { lat: 30.28, lng: 78 });
  bazaar.create(suresh.member, { direction: 'sell', quantityMl: 10_000, expiresAt: now() + 5 * HOUR });
  const card = await bina.say('doodh dhoondo');
  assert.equal(card.matches.length, 1);
  identityStore.removePerson(asha.member, suresh.member.accountId);
  const after = await bina.say('haan');
  assert.equal(after.call, undefined);
  assert.doesNotMatch(JSON.stringify(after), /9876543213/);
});

test('eight litres: seller 12 left, buyer 7 left, "wapas lo" restores it, and Ramu\'s bill never moves', async (t) => {
  const { asha, bina, bazaar } = await setup(t);
  await asha.post('/customers', { name: 'Ramu', qty: 1, slot: 'morning', start_date: '2026-12-01', rate: 60 });
  const bill = async () => JSON.stringify((await asha.get('/bill/1?month=2026-12')).lines);
  const before = await bill();
  await asha.say('20 litre doodh bechna hai kal subah 8 baje tak'); await asha.yes();
  await bina.say('15 litre doodh chahiye kal subah 8 baje tak'); await bina.yes();
  let card = await asha.fresh('aath litre bik gaya');
  assert.match(card.readback, /^Bazaar mein: 8 litre bik gaya\. 12 litre baaki rahega/);
  const { command } = card;
  assert.match((await asha.yes()).message, /12 litre baaki/);
  assert.match((await asha.post('/commit', { command })).message, /12 litre baaki/); // a lost reply, sent again
  assert.equal(bazaar.ownPosts(asha.member)[0].leftMl, 12_000);
  await bina.fresh('aath litre mil gaya'); // no Bazaar word: khata or Bazaar?
  assert.match(bina.card.questions[0].question, /khate ka hai ya Bazaar/);
  await bina.say('bazaar ka');
  assert.match((await bina.yes()).message, /7 litre baaki/);
  card = await asha.fresh('wapas lo');
  assert.match(card.readback, /8 litre wali entry wapas hogi/);
  assert.match((await asha.yes()).message, /20 litre baaki/);
  assert.equal(await bill(), before);
});

test('more than is left records only what is left and closes the post', async (t) => {
  const { asha, bazaar } = await setup(t);
  await asha.say('5 litre doodh bechna hai kal tak'); await asha.yes();
  assert.match((await asha.fresh('aath litre bik gaya')).readback, /sirf 5 litre baaki tha, utna hi likhenge\. Post band ho jayegi/);
  await asha.yes();
  assert.equal(bazaar.ownPosts(asha.member).length, 0);
});

test('"doodh bik gaya" asks how much, and "sab bik gaya" means all that is left', async (t) => {
  const { asha } = await setup(t);
  await asha.say('20 litre doodh bechna hai kal tak'); await asha.yes();
  assert.equal((await asha.fresh('doodh bik gaya')).questions[0].question, 'Kitne litre bika?');
  assert.match((await asha.say('paanch')).readback, /5 litre bik gaya\. 15 litre baaki/);
  await asha.yes();
  assert.match((await asha.fresh('sab doodh bik gaya')).readback, /15 litre bik gaya\. Post band ho jayegi/);
});

test('someone else in the family saved first: the new balance is read out and nothing is lost', async (t) => {
  const { asha, identityStore, person } = await setup(t);
  identityStore.invite(asha.member, { phone: phones.suresh, name: 'Suresh' });
  const suresh = person(identityStore.joinInvitedDairy(identityStore.signInVerifiedPhone(phones.suresh).ticket));
  await asha.say('20 litre doodh bechna hai kal tak'); await asha.yes();
  await asha.fresh('8 litre bik gaya');
  await suresh.say('5 litre bik gaya'); await suresh.yes();
  const out = await asha.yes();
  assert.equal(out.status, 409);
  assert.match(out.preview.readback, /abhi badlav hua hai.*8 litre bik gaya\. 7 litre baaki/);
  assert.match((await asha.yes()).message, /7 litre baaki/);
});

test('milk given with no name: khata without a post, a question with one, and the answer is followed', async (t) => {
  const { asha } = await setup(t);
  await asha.post('/customers', { name: 'Ramu', qty: 1, slot: 'morning', start_date: '2026-12-01', rate: 60 });
  assert.equal((await asha.say('das litre diya')).command.intent.startsWith('bazaar'), false);
  await asha.fresh('20 litre doodh bechna hai kal tak'); await asha.yes();
  assert.equal((await asha.fresh('das litre diya')).questions[0].question, 'Grahak ko diya ya Bazaar mein?');
  assert.equal((await asha.say('grahak ko')).command.intent.startsWith('bazaar'), false);
  await asha.fresh('das litre diya');
  assert.match((await asha.say('bazaar mein')).readback, /10 litre bik gaya/);
  // A name the khata does not know may be a business, so the business book is offered too.
  assert.equal((await asha.fresh('Ramesh ko 8 litre bik gaya')).questions[0].question, 'Grahak ko diya, Bazaar mein, ya vyapar ki entry?');
  assert.equal((await asha.fresh('Ramu ko 8 litre diya')).command.customer.name, 'Ramu');
});

test('manage a post by voice: balance, pause, resume, change and close', async (t) => {
  const { asha, bina } = await setup(t);
  await asha.say('20 litre doodh bechna hai kal tak'); await asha.yes();
  assert.match((await asha.fresh('meri post mein kitna bacha')).readback, /0 litre bika, 20 litre baaki/);
  await asha.fresh('meri post rok do');
  assert.equal((await asha.yes()).message, 'Post rok di.');
  assert.match((await bina.say('doodh dhoondo')).questions[0].question, /nahi mila/);
  await asha.fresh('meri post phir se chalu karo'); await asha.yes();
  assert.match((await asha.fresh('meri post mein rate 55 kar do')).readback, /20 litre doodh bechne ki post.*₹55 litre/);
  await asha.yes();
  await asha.fresh('meri post 25 litre kar do'); await asha.yes();
  await asha.fresh('meri post band karo');
  assert.match((await asha.yes()).message, /band kar di/);
  assert.match((await asha.fresh('meri post mein kitna bacha')).readback, /koi post khuli nahi/);
});

test('two posts: the app asks which, and understands "pehli wali" or the milk', async (t) => {
  const { asha, bazaar } = await setup(t);
  await asha.say('20 litre gaay ka doodh bechna hai kal subah 8 baje tak'); await asha.yes();
  await asha.fresh('20 litre gaay ka doodh bechna hai kal tak');
  assert.match(asha.card.warnings[0], /aisi ek post pehle se hai/);
  await asha.fresh('10 litre bhains ka doodh bechna hai kal tak'); await asha.yes();
  await asha.fresh('5 litre bik gaya');
  assert.equal(asha.card.questions[0].question, 'Kaunsi post?');
  assert.match((await asha.say('bhains wali')).readback, /5 litre baaki/);
  await asha.fresh('5 litre bik gaya');
  assert.match((await asha.say('pehli wali')).readback, /15 litre baaki/);
  await asha.yes();
  assert.deepEqual(bazaar.ownPosts(asha.member).map((p) => p.leftMl), [15_000, 10_000]);
});

test('block works by voice in both directions and "block hatao" reverses it; a report is kept', async (t) => {
  const { asha, bina, bazaar } = await setup(t);
  await asha.say('20 litre doodh bechna hai kal tak'); await asha.yes();
  await bina.say('doodh dhoondo');
  await bina.say('iski report karo paani mila hua hai');
  assert.match((await bina.yes()).message, /Shikayat/);
  assert.match(bazaar.reports()[0].text, /paani/);
  await bina.fresh('doodh dhoondo');
  await bina.say('isko block karo'); await bina.yes();
  assert.match((await bina.fresh('doodh dhoondo')).questions[0].question, /nahi mila/);
  assert.match((await bina.fresh('block hatao')).readback, /Asha Dairy ka block hatega/);
  await bina.yes();
  assert.equal((await bina.fresh('doodh dhoondo')).matches.length, 1);
});

test('missing details are asked one at a time, and bad ones are asked again', async (t) => {
  const { asha } = await setup(t);
  assert.equal((await asha.say('doodh bechna hai')).questions[0].question, 'Kitne litre?');
  assert.match((await asha.say('teen hazaar')).questions[0].question, /Kab tak|2,000/);
  await asha.fresh('doodh bechna hai');
  assert.match((await asha.say('paanch')).questions[0].question, /Kab tak/);
  assert.match((await asha.say('aaj subah 8 baje')).questions[0].question, /48 ghante/); // already past
  const card = await asha.say('aath baje');
  assert.match(card.readback, /5 litre doodh bechna hai, Somvar 14 Dec, raat 8 baje tak/);
});

test('a new instruction during the match list is followed, in the Bazaar or the khata', async (t) => {
  const { asha, bina } = await setup(t);
  await bina.post('/customers', { name: 'Ramu', qty: 1, slot: 'morning', start_date: '2026-12-01', rate: 60 });
  await asha.say('20 litre doodh bechna hai kal tak'); await asha.yes();
  await bina.say('doodh dhoondo');
  const card = await bina.say('Ramu ne 500 rupaye cash diye');
  assert.equal(card.command.intent, 'payment');
  assert.equal(card.command.customer.name, 'Ramu');
});

test('leaving closes posts and forgets the place; a suspended business is refused; only milk is sold', async (t) => {
  const { asha, bina, bazaar } = await setup(t);
  assert.equal((await asha.say('10 kilo paneer chahiye')).readback, 'Bazaar mein abhi sirf doodh hai.');
  await asha.fresh('20 litre doodh bechna hai kal tak'); await asha.yes();
  await asha.fresh('bazaar chhodo');
  assert.match((await asha.yes()).message, /Khata waisa hi/);
  assert.equal(bazaar.place(asha.member), null);
  assert.match((await bina.say('doodh dhoondo')).questions[0].question, /nahi mila/);
  bazaar.suspend(bina.member.businessId, true);
  assert.match((await bina.fresh('20 litre doodh bechna hai')).readback, /Bazaar abhi band hai/);
});

test('a changed or borrowed draft is refused', async (t) => {
  const { asha, bina } = await setup(t);
  const { command } = await asha.say('20 litre doodh bechna hai kal tak');
  assert.equal((await asha.post('/commit', { command: { ...command, ml: 1000 } })).status, 409);
  assert.equal((await bina.post('/commit', { command })).status, 409);
});

test('the open demo has no Bazaar, and says so', async (t) => {
  const db = openDb(':memory:');
  const server = createApp(db, { rephrase: null }).listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(async () => { await server[Symbol.asyncDispose](); db.close(); });
  const response = await fetch(`http://127.0.0.1:${server.address().port}/api/parse`, {
    method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ text: '20 litre doodh bechna hai' }),
  });
  assert.equal((await response.json()).readback, 'Bazaar ke liye login kijiye.');
});

const RAMESH = { name: 'Ramesh', qty: 1, slot: 'morning', start_date: '2026-12-01', rate: 60 };

test('a khata instruction during any Bazaar question is followed, never answered "Theek hai"', async (t) => {
  const { asha, bina } = await setup(t);
  for (const who of [asha, bina]) await who.post('/customers', RAMESH);
  await asha.say('20 litre doodh bechna hai kal tak'); await asha.yes();
  const toKhata = async (who, opening, text) => {
    await who.fresh(opening);
    assert.ok(who.card.questions.length, opening);
    const card = await who.say(text);
    assert.doesNotMatch(card.command.intent, /^bazaar/, `${opening} / ${text} -> ${card.command.intent}: ${card.readback}`);
    assert.equal(card.call, undefined);
  };
  await toKhata(asha, 'doodh dhoondo', 'Ramesh ko kal doodh mat dena'); // "10 km tak dekhun?"
  await toKhata(asha, 'doodh bechna hai', 'Ramesh ko kal 3 litre doodh dena'); // "Kitne litre?"
  await toKhata(asha, '10 litre doodh chahiye', 'Ramesh ko kal doodh mat dena'); // "Kab tak?"
  await toKhata(asha, 'doodh bechna hai', 'sabka hisaab batao');
  for (const text of ['Ramesh ko agle 3 din doodh mat dena', 'Pehle Ramesh ka hisaab batao', 'Ramesh ka phone number kya hai', 'Ramesh ne pehle wale mahine ke 500 diye', 'Suresh ne pehle wale mahine ke 500 diye', 'pehle sabka hisaab batao']) {
    await toKhata(bina, 'doodh dhoondo', text);
  }
});

test('a khata instruction is not taken as refusing consent', async (t) => {
  const { asha } = await setup(t, { joined: false });
  await asha.post('/customers', RAMESH);
  await asha.say('20 litre doodh bechna hai kal tak'); await asha.say('राजपुर रोड');
  assert.equal(asha.card.questions[0].field, 'consent');
  assert.doesNotMatch((await asha.say('Ramesh ko kal doodh mat dena')).command.intent, /^bazaar/);
});

test('another Bazaar instruction during a question is followed too', async (t) => {
  const { asha } = await setup(t);
  await asha.say('20 litre doodh bechna hai kal tak'); await asha.yes();
  await asha.fresh('doodh bechna hai');
  assert.equal((await asha.say('meri post rok do')).command.intent, 'bazaar_hold');
});

test('places are understood in Hindi script', async (t) => {
  const { asha, bazaar } = await setup(t, { joined: false });
  for (const [said, name] of [['राजपुर रोड', 'Rajpur Road'], ['रायपुर', 'Raipur'], ['क्लॉक टावर', 'Clock Tower'], ['क्लेमेंट टाउन', 'Clement Town'], ['आईएसबीटी', 'ISBT'], ['विकास नगर', 'Vikasnagar'], ['Vikas Nagar', 'Vikasnagar'], ['प्रेम नगर', 'Prem Nagar'], ['डोईवाला', 'Doiwala'], ['बल्लूपुर', 'Ballupur'], ['सहस्त्रधारा रोड', 'Sahastradhara Road']]) {
    await asha.fresh('meri jagah badlo');
    await asha.say(said);
    assert.equal(bazaar.place(asha.member)?.locality, name, said);
  }
});

test('"do sau" is two hundred litres, for a post and for a sale', async (t) => {
  const { asha } = await setup(t);
  for (const [said, ml] of [['do sau', 200_000], ['paanch sau', 500_000], ['ek sau pachas', 150_000], ['ek hazaar', 1_000_000], ['sau', 100_000], ['साढ़े सात', 7500], ['paanch', 5000]]) {
    await asha.fresh('doodh bechna hai kal tak');
    assert.equal((await asha.say(said)).command.ml, ml, said);
  }
  await asha.fresh('ek hazaar litre doodh bechna hai kal tak'); await asha.yes();
  await asha.fresh('doodh bik gaya');
  assert.match((await asha.say('paanch sau')).readback, /500 litre bik gaya/);
  await asha.fresh('doodh bik gaya');
  assert.match((await asha.say('sab')).readback, /1,000 litre bik gaya/);
});

test('"badha do" and "kam karo" change the post by that much, and the rate stays a rate', async (t) => {
  const { asha } = await setup(t);
  await asha.say('30 litre doodh bechna hai kal tak 60 rupaye'); await asha.say('nahi'); await asha.yes();
  assert.match((await asha.fresh('meri post mein 5 litre badha do')).readback, /ab 35 litre/);
  assert.match((await asha.fresh('meri post mein 5 litre kam karo')).readback, /ab 25 litre/);
  assert.match((await asha.fresh('meri post ka rate 5 rupaye kam karo')).readback, /ab 30 litre.*₹55/);
  assert.match((await asha.fresh('meri post ka rate hata do')).questions[0].question, /Kya badalna hai/);
  await asha.fresh('20 litre bik gaya'); await asha.yes();
  assert.match((await asha.fresh('meri post 10 litre kar do')).questions[0].question, /20 litre.*ja chuka/);
});

test('"wapas lo" follows the newest save that can still be taken back', async (t) => {
  const { asha, book } = await setup(t);
  await asha.post('/customers', RAMESH);
  const stamp = (at) => book(asha).prepare('UPDATE audit SET at = ? WHERE id = (SELECT max(id) FROM audit)').run(at);
  await asha.say('Ramesh ne 1000 rupaye cash diye'); await asha.yes(); stamp('2026-12-14 04:00:00');
  await asha.fresh('20 litre doodh bechna hai kal tak'); await asha.yes();
  await asha.fresh('8 litre bik gaya'); await asha.yes(); // 04:30
  book(asha).prepare("INSERT INTO audit(actor, action, detail, at) VALUES ('Asha', 'family', '{}', '2026-12-14 04:40:00')").run();
  assert.match((await asha.fresh('wapas lo')).readback, /8 litre wali entry/);
  await asha.fresh('Ramesh ne 500 rupaye cash diye'); await asha.yes(); stamp('2026-12-14 05:00:00');
  assert.equal((await asha.fresh('wapas lo')).command.intent, 'undo_last');
  await asha.yes();
  assert.match((await asha.fresh('wapas lo')).readback, /8 litre wali entry/);
});

test('a sale never moves to another post when the chosen one closes', async (t) => {
  const { asha, bazaar } = await setup(t);
  await asha.say('20 litre gaay ka doodh bechna hai kal tak'); await asha.yes();
  await asha.fresh('30 litre bhains ka doodh bechna hai kal tak'); await asha.yes();
  await asha.fresh('8 litre bik gaya');
  assert.match((await asha.say('gaay wali')).readback, /gaay/); // the spoken words name the post
  const cow = bazaar.ownPosts(asha.member).find((p) => p.milk === 'cow');
  bazaar.hold(asha.member, { postId: cow.id, version: cow.version, kind: 'close' });
  const out = await asha.yes();
  assert.equal(out.ok, false);
  assert.ok(!out.preview?.ready);
  assert.equal(bazaar.ownPosts(asha.member)[0].leftMl, 30_000);
});

test('after a call: Hindi replies, "busy hai", and a shop said by name', async (t) => {
  const { bina, owner, bazaar, now } = await setup(t);
  for (const [key, shop, km] of [['chetan', 'Chetan Dairy', 1], ['dev', 'Dev Dairy', 2], ['esha', 'Esha Dairy', 3]]) {
    const s = owner(key, key, shop, { lat: 30.298 + km / 111.2, lng: 78 });
    bazaar.create(s.member, { direction: 'sell', quantityMl: 10_000, expiresAt: now() + 5 * HOUR });
  }
  for (const reply of ['अगला बताओ', 'नहीं बनी', 'busy hai', 'दूध खत्म हो गया']) {
    await bina.fresh('doodh dhoondo');
    assert.equal((await bina.say('पहले वाले को फोन लगाओ')).call.name, 'Chetan Dairy');
    assert.match((await bina.say(reply)).readback, /^Dev Dairy/, reply);
  }
  await bina.fresh('doodh dhoondo');
  await bina.say('pehle wale ko phone lagao');
  assert.equal((await bina.say('Dev Dairy ko phone lagao')).call.name, 'Dev Dairy');
  await bina.fresh('doodh dhoondo');
  assert.equal((await bina.say('देव डेयरी को फोन लगाओ')).call.name, 'Dev Dairy');
  assert.match((await bina.say('Esha Dairy ko block karo')).readback, /^Esha Dairy ko block/);
  await bina.fresh('doodh dhoondo');
  await bina.say('pehle wale ko phone lagao');
  const stranger = await bina.say('Mohit ko phone lagao');
  assert.equal(stranger.call, undefined);
  assert.match(stranger.readback, /list mein nahi/);
  await bina.fresh('20 litre doodh chahiye kal tak'); await bina.yes();
  await bina.say('pehle wale ko phone lagao');
  assert.equal((await bina.say('baat ho gayi das litre mil gaya')).command.ml ?? bina.card.command.then.ml, 10_000);
});

test('leaving withdraws the number even if an old post comes back', async (t) => {
  const { asha, bina, bazaar } = await setup(t);
  await asha.say('20 litre doodh bechna hai kal tak'); await asha.yes();
  await asha.fresh('sab doodh bik gaya'); await asha.yes();
  await asha.fresh('bazaar chhodo'); await asha.yes();
  await asha.fresh('bazaar wali entry wapas lo'); await asha.yes();
  bazaar.setPlace(asha.member, { lat: 30.28, lng: 78 });
  assert.match((await bina.say('doodh dhoondo')).questions[0].question, /nahi mila/);
});

/* ---- Sentences the rules do not know, with a stand-in for the AI ---- */

const lines = (table, asked = []) => async (text) => { asked.push(text); return table[text] ? { text: table[text] } : { status: 'not-understood' }; };

test('an unusual Bazaar sentence is restated, read back, and saved only after "haan"', async (t) => {
  const asked = [];
  const { asha, bazaar } = await setup(t, { rephrase: lines({ '20 litre ka maal nikalna hai shaam 6 baje tak': '20 litre doodh bechna hai shaam 6 baje tak' }, asked) });
  assert.equal((await asha.say('20 litre ka maal nikalna hai shaam 6 baje tak')).questions[0].field, 'book');
  const card = await asha.say('Bazaar ka');
  assert.equal(card.command.aiText, '20 litre doodh bechna hai shaam 6 baje tak');
  assert.match(card.readback, /^Bazaar mein: 20 litre doodh bechna hai/);
  assert.equal(bazaar.ownPosts(asha.member).length, 0);
  assert.equal((await asha.yes()).ok, true);
  assert.equal(bazaar.ownPosts(asha.member).length, 1);
  await asha.fresh('10 litre doodh bechna hai shaam 6 baje tak');
  assert.equal(asked.length, 1, 'a sentence the rules know costs nothing');
});

test('the AI is asked once for a sentence, even when it ends up with the khata', async (t) => {
  const asked = [];
  const { asha } = await setup(t, { rephrase: lines({}, asked) });
  const card = await asha.say('aaj mausam accha hai');
  assert.equal(card.command.intent, 'unknown');
  assert.equal(card.aiStatus, 'not-understood');
  assert.equal(asked.length, 1);
});

test('a new, unusual sentence in the middle of a question also reaches the AI', async (t) => {
  const { asha } = await setup(t, { rephrase: lines({ 'aaj mere yahan doodh kam pad gaya hai': 'doodh kharidna hai' }) });
  assert.equal((await asha.say('doodh bechna hai')).questions[0].field, 'ml');
  await asha.say('aaj mere yahan doodh kam pad gaya hai');
  const card = await asha.say('Bazaar ka');
  assert.equal(card.command.direction, 'buy');
});

test('a Bazaar sentence with "agar" warns aloud that the condition is not kept', async (t) => {
  const { asha } = await setup(t);
  const card = await asha.say('agar baarish ho to 20 litre doodh bechna hai kal subah 8 baje tak');
  assert.match(card.readback, /^Dhyan dijiye, .*Sirf itna likha jayega: Bazaar mein: 20 litre/);
});

test('the caution lasts through "khata ya Bazaar?" and a search that becomes a post', async (t) => {
  const { asha } = await setup(t);
  await asha.say('Kamla ko 20 litre doodh bechna hai shaam 6 baje tak lekin paise pehle');
  assert.match((await asha.say('Bazaar ka')).readback, /^Dhyan dijiye/);
  await asha.fresh('kaun doodh bech raha hai shayad 10 litre');
  await asha.say('haan');
  await asha.say('haan');
  assert.match((await asha.say('shaam 6 baje')).readback, /^Dhyan dijiye/);
});

test('"gaay ka doodh chhod kar" is not posted as gaay ka doodh', async (t) => {
  const { asha } = await setup(t);
  assert.equal((await asha.say('gaay ka doodh chhod kar 20 litre doodh bechna hai shaam 6 baje tak')).command.intent, 'unknown');
});

const alertFor = async (who) => (await who.post('/alerts', {})).alert;
const sells = (bazaar, who, litres, at, more = {}) => bazaar.create(who.member, { direction: 'sell', quantityMl: litres * 1000, expiresAt: at + 12 * HOUR, ...more });

test('a shop that asked hears about a new post nearby once, and can call from it', async (t) => {
  const { asha, bina, bazaar, now } = await setup(t);
  assert.equal(await alertFor(bina), null);
  sells(bazaar, asha, 5, now());
  assert.equal(await alertFor(bina), null, 'off until asked for');
  const card = await bina.say('Paas mein doodh aaye to batana');
  assert.deepEqual([card.command.intent, card.ready], ['bazaar_alert', true]);
  assert.equal(await alertFor(bina), null, 'nothing is saved before "haan"');
  const saved = await bina.yes();
  assert.equal(saved.next.matches[0].litres, '5 litre', 'milk that is already there is read out at once');
  assert.equal(await alertFor(bina), null, 'and is not an alert again');

  const post = sells(bazaar, asha, 20, now());
  assert.equal(await alertFor(asha), null, 'never your own post');
  const alert = await alertFor(bina);
  assert.equal(alert.readback, 'Paas mein 20 litre doodh bik raha hai, lagbhag 2 km door. Asha Dairy.');
  assert.deepEqual(alert.matches.map((m) => m.id), [post.id]);
  assert.equal(alert.quiet, false);
  assert.equal(JSON.stringify(alert).includes(phones.asha), false, 'no number before the call');
  assert.equal(await alertFor(bina), null, 'once only');
  bina.card = alert;
  assert.equal((await bina.say('haan phone lagao')).call.phone, phones.asha);
});

test('alerts follow the side, the milk, the distance, blocks, pauses and "alert band karo"', async (t) => {
  const { asha, bina, owner, bazaar, now } = await setup(t);
  const far = owner('chetan', 'Chetan', 'Chetan Chai', { lat: 30.28 + 7 / 111.2, lng: 78 });
  for (const [who, text] of [[bina, 'bhains ka doodh aaye to batana'], [far, 'paas mein doodh mile to bata dena'], [asha, 'koi kharidne wala aaye to batana']]) { await who.say(text); await who.yes(); who.card = null; }
  sells(bazaar, asha, 10, now(), { milk: 'cow' });
  assert.equal(await alertFor(bina), null, 'wrong milk');
  assert.equal(await alertFor(far), null, 'too far');
  const held = sells(bazaar, asha, 10, now(), { milk: 'buffalo' });
  bazaar.hold(asha.member, { postId: held.id, version: 1, kind: 'pause' });
  assert.equal(await alertFor(bina), null, 'paused');
  bazaar.hold(asha.member, { postId: held.id, version: 2, kind: 'resume' });
  assert.ok(await alertFor(bina));
  bazaar.create(bina.member, { direction: 'buy', quantityMl: 7000, expiresAt: now() + HOUR });
  assert.equal((await alertFor(asha)).readback, 'Paas mein 7 litre doodh chahiye, lagbhag 2 km door. Bina Chai.');

  assert.equal((await bina.say('alert band karo')).command.intent, 'bazaar_alert');
  await bina.yes();
  sells(bazaar, asha, 11, now(), { milk: 'buffalo' });
  assert.equal(await alertFor(bina), null, 'switched off');
  await bina.fresh('alert chalu karo');
  assert.equal(bina.card.questions[0].field, 'direction');
  await bina.say('kharidna hai');
  bazaar.block(bina.member, asha.member.businessId);
  await bina.yes();
  assert.equal(await alertFor(bina), null, 'blocked');
});

test('a post that runs out of time is told to its owner once, with what was left', async (t) => {
  const { asha, bazaar, now, wait } = await setup(t);
  const post = sells(bazaar, asha, 20, now());
  bazaar.pickup(asha.member, { postId: post.id, version: 1, ml: 8000 });
  const sold = sells(bazaar, asha, 5, now());
  bazaar.pickup(asha.member, { postId: sold.id, version: 1, ml: 5000 });
  assert.equal(await alertFor(asha), null);
  wait(12 * HOUR); // ten at night
  const alert = await alertFor(asha);
  assert.equal(alert.readback, 'Aapki 20 litre wali post ka time khatam. 12 litre bacha tha.');
  assert.equal(alert.quiet, true, 'shown, not spoken, between 9 at night and 5 in the morning');
  assert.equal(await alertFor(asha), null);
});

test('alert sentences are told apart from the khata, a search and a post', async (t) => {
  const { asha } = await setup(t);
  await asha.say('Grahak add karo naam Ramesh, 1 litre subah, 60 rupaye litre');
  await asha.yes();
  const is = async (text) => (await asha.fresh(text)).command;
  for (const text of ['पास में दूध आए तो बताना', 'agar paas mein doodh mile to batana', 'koi doodh beche to bata dena', 'mujhe doodh chahiye, aaye to batana']) {
    const cmd = await is(text);
    assert.deepEqual([cmd.intent, cmd.direction, cmd.on, cmd.unsure], ['bazaar_alert', 'buy', true, undefined], text);
  }
  for (const text of ['kisi ko doodh chahiye ho to batana', 'koi lene wala aaye to khabar karna doodh ke liye', 'koi kharidar aaye to mujhe batana']) {
    const cmd = await is(text);
    assert.deepEqual([cmd.intent, cmd.direction], ['bazaar_alert', 'sell'], text);
  }
  assert.equal((await is('doodh ka alert chahiye')).direction, 'buy');
  assert.deepEqual([(await is('koi nayi post aaye to batana')).intent, asha.card.questions[0].field], ['bazaar_alert', 'direction']);
  for (const text of ['अलर्ट बंद करो', 'mujhe alert mat bhejo', 'alert ko band karo']) { const cmd = await is(text); assert.deepEqual([cmd.intent, cmd.on], ['bazaar_alert', false], text); }
  for (const text of ['Ramesh ka doodh aaye to batana', 'paisa aaye to batana', 'aaj doodh nahi aaye to batana', 'koi doodh bech raha ho to batao', 'Sharma ji doodh lene aaye to batana', 'kal doodh kam aaye to batana', 'subah doodh mila to bata dena']) assert.notEqual((await is(text)).intent, 'bazaar_alert', text);
});

test('leaving the Bazaar also ends alerts', async (t) => {
  const { asha, bina, bazaar, now } = await setup(t);
  await bina.say('doodh aaye to batana');
  await bina.yes();
  sells(bazaar, asha, 20, now());
  assert.ok(await alertFor(bina));
  bina.card = null;
  await bina.say('Bazaar chhod do');
  await bina.yes();
  bazaar.setPlace(bina.member, { lat: 30.298, lng: 78 });
  sells(bazaar, asha, 9, now());
  assert.equal(await alertFor(bina), null);
});

test('a business purchase or sale goes to the dairy\'s own business book, never the Bazaar or a grahak', async (t) => {
  const { asha, bazaar, book } = await setup(t);
  let card = await asha.fresh('Gupta Dairy se 200 litre doodh kharida, 48 rupaye');
  assert.equal(card.command.intent, 'add_trade');
  assert.match(card.readback, /Gupta Dairy se 200 litre doodh kharida, ₹48 litre, kul ₹9,600/);
  assert.equal((await asha.yes()).ok, true);
  // A sale with a name and no price: the app asks which book, and the business book is one choice.
  card = await asha.fresh('Bina Chai ko 8 litre bik gaya');
  assert.equal(card.command.intent, 'bazaar_which');
  assert.ok(card.questions[0].options.some((o) => o.value === 'trade'));
  card = await asha.say('vyapar ki entry');
  assert.equal(card.command.intent, 'add_trade');
  assert.equal(card.questions[0].field, 'rate');
  card = await asha.say('55 rupaye litre');
  assert.equal(card.ready, true);
  assert.equal((await asha.yes()).ok, true);
  const rows = book(asha).prepare("SELECT party, direction, amount FROM trades WHERE status='confirmed' ORDER BY id").all().map((r) => ({ ...r }));
  assert.deepEqual(rows, [{ party: 'Gupta Dairy', direction: 'purchase', amount: 9600 }, { party: 'Bina Chai', direction: 'sale', amount: 440 }]);
  assert.equal(bazaar.ownPosts(asha.member).length, 0);
  card = await asha.fresh('is mahine vyapar ka hisaab batao');
  assert.equal(card.command.intent, 'query_trades');
  assert.match(card.readback, /8 litre becha, ₹440/);
});

test('closed app: a matching post is pushed once, to phones still in the business, and the open app does not repeat it', async (t) => {
  const { createECDH, hkdfSync, createDecipheriv, randomBytes } = await import('node:crypto');
  const { createPush, sweep } = await import('../server/push.js');
  const sent = [];
  let reply = 201;
  const fakeFetch = async (url, init) => { sent.push({ url, init }); return { status: reply }; };
  const { app, push, asha, bina, identityStore, wait } = await setup(t, { push: (db, now) => createPush(db, { fetch: fakeFetch, now }) });
  // Bina's phone: its own keys, as a browser would make them.
  const phone = createECDH('prime256v1'); phone.generateKeys();
  const auth = randomBytes(16);
  const subscription = { endpoint: 'https://fcm.googleapis.com/fcm/send/bina-1', keys: { p256dh: phone.getPublicKey().toString('base64url'), auth: auth.toString('base64url') } };
  const read = (body) => {
    const salt = body.subarray(0, 16); const idlen = body[20]; const serverKey = body.subarray(21, 21 + idlen); const sealed = body.subarray(21 + idlen);
    const info = Buffer.concat([Buffer.from('WebPush: info\0'), phone.getPublicKey(), serverKey]);
    const ikm = Buffer.from(hkdfSync('sha256', phone.computeSecret(serverKey), auth, info, 32));
    const cek = Buffer.from(hkdfSync('sha256', ikm, salt, Buffer.from('Content-Encoding: aes128gcm\0'), 16));
    const nonce = Buffer.from(hkdfSync('sha256', ikm, salt, Buffer.from('Content-Encoding: nonce\0'), 12));
    const d = createDecipheriv('aes-128-gcm', cek, nonce); d.setAuthTag(sealed.subarray(-16));
    const plain = Buffer.concat([d.update(sealed.subarray(0, -16)), d.final()]);
    assert.equal(plain.at(-1), 2);
    return JSON.parse(plain.subarray(0, -1).toString());
  };

  // Turning alerts on offers notifications; a LAN address is never accepted as a phone.
  await bina.say('paas mein doodh aaye to batana');
  assert.equal((await bina.yes()).offerPush, true);
  assert.equal((await bina.post('/push/subscribe', { subscription: { ...subscription, endpoint: 'https://192.168.1.5/x' } })).status, 400);
  assert.equal((await bina.post('/push/subscribe', { subscription })).ok, true);
  assert.equal((await bina.get('/push/key')).on, true);

  const still = (a, b) => Boolean(identityStore.phoneOf(a, b));
  const run = () => sweep({ push, nextAlert: app.locals.nextAlert, still, now: () => Date.parse('2026-12-14T04:30:00Z') });
  assert.equal(await run(), 0); // nothing posted yet
  await asha.say('20 litre doodh bechna hai kal subah 8 baje tak'); await asha.yes();
  assert.equal(await run(), 1);
  const [{ url, init }] = sent;
  assert.equal(url, subscription.endpoint);
  assert.match(init.headers.Authorization, /^vapid t=[\w-]+\.[\w-]+\.[\w-]+, k=[\w-]{87}$/);
  assert.equal(init.headers['Content-Encoding'], 'aes128gcm');
  const message = read(init.body);
  assert.match(message.body, /^Paas mein 20 litre doodh bik raha hai/);
  assert.equal(message.silent, false);
  assert.equal(await run(), 0); // told once
  assert.equal((await bina.post('/alerts', {})).alert, null); // and the open app does not repeat it

  // A phone the push service has forgotten is dropped.
  reply = 410;
  wait(HOUR);
  await asha.fresh('10 litre doodh bechna hai kal subah 9 baje tak'); await asha.yes();
  await run();
  assert.equal(push.has(bina.member), false);
});

test('closed app: nobody signed up means nothing is used up, and signing out stops it', async (t) => {
  const { createPush, sweep } = await import('../server/push.js');
  const sent = [];
  const { app, push, asha, bina, identityStore } = await setup(t, { push: (db, now) => createPush(db, { fetch: async (u) => { sent.push(u); return { status: 201 }; }, now }) });
  await bina.say('paas mein doodh aaye to batana'); await bina.yes();
  await asha.say('20 litre doodh bechna hai kal subah 8 baje tak'); await asha.yes();
  const keys = { p256dh: Buffer.concat([Buffer.from([4]), Buffer.alloc(64, 7)]).toString('base64url'), auth: Buffer.alloc(16, 1).toString('base64url') };
  // Still in the business? Not any more: the push is not sent and the alert waits for the open app.
  push.subscribe({ businessId: bina.member.businessId, accountId: 'someone-removed' }, { endpoint: 'https://push.example.com/a', keys });
  const still = (a, b) => Boolean(identityStore.phoneOf(a, b));
  assert.equal(await sweep({ push, nextAlert: app.locals.nextAlert, still }), 0);
  assert.equal(sent.length, 0);
  assert.match((await bina.post('/alerts', {})).alert.readback, /^Paas mein 20 litre/);
  assert.equal((await bina.post('/push/unsubscribe', { endpoint: 'https://push.example.com/a' })).ok, false); // not this person's phone
});

test('compare prices by voice, cheapest first; a meeting place is said, shown and changed; the platform only connects', async (t) => {
  const { asha, bina, owner } = await setup(t, { joined: false });
  // First use: the consent says the Bazaar only connects vendors.
  let card = await asha.say('20 litre doodh bechna hai kal subah 8 baje tak, 58 rupaye litre, Mandi chowk par milenge');
  card = await asha.say('Clement Town');
  assert.match(card.questions[0].question, /sirf vendors ko milwata hai.*hum na kharidte hain na bechte/);
  card = await asha.say('haan');
  assert.match(card.questions[0].question, /Sathi paas ke kharidaron se/);
  card = await asha.say('nahi');
  assert.match(card.readback, /58 litre, milna Mandi Chowk par\.$|₹58 litre, milna Mandi Chowk par\.$/);
  await asha.yes();
  const chetan = owner('chetan', 'Chetan', 'Chetan Dairy', { lat: 30.283, lng: 78 });
  const dev = owner('dev', 'Dev', 'Dev Dairy', { lat: 30.29, lng: 78 });
  for (const [who, said] of [[chetan, '15 litre doodh bechna hai kal subah 8 baje tak, 52 rupaye litre'], [dev, '10 litre doodh bechna hai kal subah 8 baje tak']]) {
    // Each seller joins (place, consent) and posts.
    await who.say(said); await who.say('Clement Town');
    const asked = await who.say('haan');
    if (asked.questions[0]?.field === 'agent') await who.say('nahi'); // a rate was said: Sathi offers to bargain
    assert.equal((await who.yes()).message, 'Bazaar mein post lag gayi.');
  }
  await bina.say('Clement Town'); // a buyer's first Bazaar sentence asks for the place
  card = await bina.fresh('sabse sasta doodh kaun de raha hai');
  if (card.questions[0]?.field === 'place') card = await bina.say('Clement Town');
  assert.match(card.readback, /^Sabse sasta: ₹52 litre, Chetan Dairy.*Doosra: ₹58 litre, Asha Dairy.*milna Mandi Chowk par.*Teesra: rate nahi bataya, Dev Dairy/);
  // The seller moves the meeting place by voice.
  card = await asha.fresh('milne ki jagah badlo, ab Ganesh mandir par milenge');
  assert.match(card.readback, /milna Ganesh Mandir par\.$/);
  assert.equal((await asha.yes()).message, 'Post badal di.');
  card = await bina.fresh('sabse sasta doodh kaun de raha hai');
  assert.match(card.readback, /milna Ganesh Mandir par/);
});

test('Sathi bargains between a seller and a buyer within their limits; both say haan, then the numbers are shared', async (t) => {
  const { asha, bina, bazaar } = await setup(t);
  // The seller allows bargaining down to ₹55; the buyer up to ₹58.
  let card = await asha.say('10 litre doodh bechna hai kal subah 8 baje tak 60 rupaye litre');
  assert.equal(card.questions[0].field, 'agent');
  card = await asha.say('kam se kam 55');
  assert.ok(card.details.some(([k, v]) => k === 'Sathi' && /₹55 litre/.test(v)));
  assert.equal((await asha.yes()).message, 'Bazaar mein post lag gayi.'); // nobody to bargain with yet
  card = await bina.say('12 litre doodh chahiye kal subah 8 baje tak 52 rupaye litre');
  card = await bina.say('58 tak');
  const posted = await bina.yes();
  assert.match(posted.message, /Sathi ne paas ke 1 bechne walon se baat shuru ki/);
  // A limit on the wrong side of one's own rate is asked again.
  const odd = await asha.fresh('5 litre doodh bechna hai kal tak 60 rupaye');
  assert.equal((await asha.say('70')).questions[0].field, 'agent');

  // Each owner is told once, with how the bargaining went; the arithmetic is the rules'.
  const forAsha = alertFor(asha);
  const toAsha = await forAsha;
  assert.equal(toAsha.command.intent, 'bazaar_deal');
  assert.equal(toAsha.ready, true);
  assert.match(toAsha.readback, /Bina Chai ke saath 10 litre bechne ki baat bani: ₹56\.50 litre, kul ₹565/);
  assert.match(toAsha.readback, /aap: ₹60, Bina Chai: ₹52/);
  assert.doesNotMatch(JSON.stringify(toAsha), /9876543211/, 'no number before both say haan');
  asha.card = toAsha;
  assert.match((await asha.yes()).message, /Aapki haan likh li\. Bina Chai ki haan/);
  assert.equal(bazaar.ownPosts(asha.member)[0].leftMl, 10_000, 'nothing counted off before both say haan');

  const toBina = await alertFor(bina);
  assert.match(toBina.readback, /Asha Dairy ke saath 10 litre kharidne ki baat bani: ₹56\.50 litre/);
  bina.card = toBina;
  const agreed = await bina.yes();
  assert.equal(agreed.message, 'Deal pakki.');
  assert.match(agreed.next.readback, /Deal pakki: Asha Dairy, 10 litre, ₹56\.50 litre, kul ₹565\. Unka number 9 8 7 6 5 4 3 2 1 0/);
  assert.equal(agreed.next.call.phone, phones.asha);
  // The milk is counted off both posts; the seller hears the deal is done, with the buyer's number.
  assert.equal(bazaar.ownPosts(bina.member)[0].leftMl, 2_000);
  const done = await alertFor(asha);
  assert.match(done.readback, /Deal pakki: Bina Chai.*Unka number 9 8 7 6 5 4 3 2 1 1/);
  assert.equal(await alertFor(asha), null, 'told once');
  void odd;
});
