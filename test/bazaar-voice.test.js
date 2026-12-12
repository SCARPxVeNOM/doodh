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

async function setup(t, { joined = true } = {}) {
  const previous = process.env.DEMO_TODAY;
  process.env.DEMO_TODAY = '2026-12-14';
  let time = start;
  const now = () => time;
  const central = new DatabaseSync(':memory:');
  const market = new DatabaseSync(':memory:');
  const books = new Map();
  const identityStore = createIdentityStore(central, { now });
  const bazaar = createBazaarStore(market, { now });
  const app = createPrivateApp({
    identityStore, bazaar, now, rephrase: null, secureCookies: false, phoneVerifier: {},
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
  return { asha, bina, owner, person, identityStore, bazaar, wait(ms) { time += ms; }, now };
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
  assert.equal((await asha.fresh('Ramesh ko 8 litre bik gaya')).questions[0].question, 'Grahak ko diya ya Bazaar mein?');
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
