import assert from 'node:assert/strict';
import { once } from 'node:events';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import test from 'node:test';
import { createBusinessDbResolver } from '../server/business-db.js';
import { createIdentityStore } from '../server/identity.js';
import { createPrivateApp } from '../server/index.js';

const firstPhone = '+919876543210';
const secondPhone = '+919876543211';

async function startPrivateService(t) {
  const previousDate = process.env.DEMO_TODAY;
  process.env.DEMO_TODAY = '2026-12-09';
  t.after(() => {
    if (previousDate === undefined) delete process.env.DEMO_TODAY;
    else process.env.DEMO_TODAY = previousDate;
  });
  const central = new DatabaseSync(':memory:');
  const directory = await mkdtemp(path.join(tmpdir(), 'doodh-private-http-'));
  const dairies = createBusinessDbResolver(directory);
  let now = 1000;
  const sms = { down: false };
  const identityStore = createIdentityStore(central, { now: () => now, sessionTtlMs: 120_000 });
  const app = createPrivateApp({
    identityStore, rephrase: null, secureCookies: false,
    now: () => now,
    resolveDairy: dairies.resolve,
    phoneVerifier: {
      async start() { if (sms.down) throw Object.assign(new Error('down'), { status: 503 }); },
      async verify(phone, code) { return [firstPhone, secondPhone].includes(phone) && code === '123456'; },
    },
  });
  const server = app.listen(0, '127.0.0.1');
  t.after(async () => {
    await server[Symbol.asyncDispose]();
    dairies.close();
    central.close();
    await rm(directory, { recursive: true, force: true });
  });
  await once(server, 'listening');
  async function request(path, cookie, body) {
    return fetch('http://127.0.0.1:' + server.address().port + '/api' + path, {
      method: body === undefined ? 'GET' : 'POST',
      headers: { ...(cookie && { cookie }), 'content-type': 'application/json' },
      body: JSON.stringify(body),
    });
  }
  async function ok(path, cookie, body) {
    const response = await request(path, cookie, body);
    const data = await response.json();
    assert.equal(response.status, 200, JSON.stringify(data));
    return data;
  }
  async function login(phone, name) {
    await ok('/auth/code', null, { phone });
    let response = await request('/auth/login', null, { phone, code: '123456' });
    const result = await response.json();
    assert.equal(response.status, 200, JSON.stringify(result));
    if (result.status === 'new') response = await request('/auth/register', null, { ticket: result.ticket, name, locality: 'Dehradun' });
    if (result.status === 'invited') response = await request('/auth/join', null, { ticket: result.ticket });
    assert.equal(response.status, 200);
    const cookie = response.headers.get('set-cookie');
    assert.match(cookie, /HttpOnly/i);
    return cookie.split(';')[0];
  }
  return { request, ok, login, sms, advance(ms) { now += ms; } };
}

test('private HTTP routes require a live phone session, even after revocation or expiry', async (t) => {
  const { request, ok, login, advance } = await startPrivateService(t);
  assert.equal((await ok('/health')).ok, true);
  for (const [path, body] of [
    ['/meta'], ['/version'], ['/customers'], ['/customers/1'], ['/customers/1/calendar'],
    ['/bills'], ['/bill/1'], ['/pending'], ['/delivery'], ['/activity'], ['/tasks'], ['/summary'],
    ['/parse', {}], ['/answer', {}], ['/commit', {}], ['/customers', {}], ['/void', {}],
    ['/events/1/void', {}], ['/payments/1/void', {}], ['/bill/1/finalize', {}],
    ['/receipts/sent', {}], ['/tasks', {}], ['/tasks/1/undo', {}],
  ]) {
    assert.equal((await request(path, null, body)).status, 401, path);
  }
  const first = await login(firstPhone, 'Asha');
  assert.equal((await request('/auth/code', null, { phone: firstPhone })).status, 429);
  advance(60_000);
  const otherDevice = await login(firstPhone, 'Asha');
  await ok('/auth/logout', first, {});
  assert.equal((await request('/customers', first)).status, 401);
  assert.deepEqual(await ok('/customers', otherDevice), []);
  advance(120_000);
  assert.equal((await request('/customers', otherDevice)).status, 401);
});

test('two businesses with a Ramu at the same ID keep cards, voice drafts and mutations isolated', async (t) => {
  const { request, ok, login } = await startPrivateService(t);
  const a = await login(firstPhone, 'Asha');
  const b = await login(secondPhone, 'Bina');
  const household = { name: 'Ramu', qty: 1, slot: 'morning', start_date: '2026-01-01' };
  const aId = (await ok('/customers', a, { ...household, rate: 60 })).customerId;
  const bId = (await ok('/customers', b, { ...household, rate: 85 })).customerId;
  assert.equal(aId, bId);
  const cardPath = '/customers/' + aId;
  assert.equal((await ok(cardPath, a)).rates[0].rate, 60);
  assert.equal((await ok(cardPath, b)).rates[0].rate, 85);
  const billText = { text: 'Ramu ka January 2026 ka bill batao' };
  const aBill = await ok('/parse', a, billText);
  const bBill = await ok('/parse', b, billText);
  assert.equal(aBill.bill.statement.closing, 31 * 60);
  assert.equal(bBill.bill.statement.closing, 31 * 85);
  const version = await ok('/version', b);
  const activity = await ok('/activity', b);
  const draft = await ok('/parse', a, { text: 'Ramu ne 500 rupaye cash diye' });
  assert.equal(draft.ready, true);
  const confirmation = { command: draft.command };
  assert.equal((await request('/answer', b, { ...confirmation, field: 'mode', value: 'upi' })).status, 409);
  assert.equal((await request('/commit', b, confirmation)).status, 409);
  await ok('/commit', a, confirmation);
  assert.equal((await ok(cardPath, a)).payments[0].amount, 500);
  assert.deepEqual((await ok(cardPath, b)).payments, []);
  assert.deepEqual(await ok('/activity', b), activity);
  assert.deepEqual(await ok('/version', b), version);
  const task = await ok('/tasks', a, { intent: 'payment', outcome: 'saved' });
  assert.equal((await request('/tasks/' + task.id + '/undo', b, {})).status, 404);
  assert.equal((await ok('/tasks', a)).undone, 0);
  assert.equal((await ok('/tasks', b)).total, 0);
});

test('a first sign-in needs one SMS code, and the sixth code in a day is refused', async (t) => {
  const { request, ok, advance } = await startPrivateService(t);
  await ok('/auth/code', null, { phone: firstPhone });
  const { status, ticket } = await ok('/auth/login', null, { phone: firstPhone, code: '123456' });
  assert.equal(status, 'new');
  assert.equal((await request('/auth/register', null, { ticket, name: 'Asha' })).status, 400);
  assert.equal((await ok('/auth/register', null, { ticket, name: 'Asha', locality: 'Dehradun' })).member.name, 'Asha');
  assert.equal((await request('/auth/register', null, { ticket, name: 'Asha', locality: 'Dehradun' })).status, 401);
  for (let i = 0; i < 4; i++) { advance(60_000); await ok('/auth/code', null, { phone: firstPhone }); }
  advance(60_000);
  assert.equal((await request('/auth/code', null, { phone: firstPhone })).status, 429);
});

test('family access works by voice: add, share one khata, remove', async (t) => {
  const { request, ok, login } = await startPrivateService(t);
  const owner = await login(firstPhone, 'Asha');
  await ok('/customers', owner, { name: 'Ramu', qty: 1, slot: 'morning', start_date: '2026-01-01', rate: 60 });

  let draft = await ok('/parse', owner, { text: 'Parivaar mein Suresh ko jodo' });
  assert.equal(draft.questions[0].field, 'phone');
  assert.equal((await request('/commit', owner, { command: draft.command })).status, 400);
  draft = await ok('/answer', owner, { command: draft.command, field: 'phone', spoken: 'pata nahi' });
  assert.equal(draft.unresolved, 'pata nahi');
  draft = await ok('/answer', owner, { command: draft.command, field: 'phone', spoken: secondPhone.slice(3) });
  assert.match(draft.readback, /Suresh.*9 8 7 6 5 4 3 2 1 1/);
  await ok('/commit', owner, { command: draft.command });
  await ok('/commit', owner, { command: draft.command });

  const son = await login(secondPhone);
  const payment = await ok('/parse', son, { text: 'Ramu ne 500 rupaye cash diye' });
  await ok('/commit', son, { command: payment.command });
  assert.deepEqual(await ok('/customers/1', owner), await ok('/customers/1', son));
  const activity = await ok('/activity', owner);
  assert.deepEqual(activity.filter((a) => a.action === 'family_add').length, 1);
  assert.equal(activity[0].actor, 'Suresh');

  const refused = await ok('/parse', son, { text: 'Asha ko app se hatao' });
  assert.equal(refused.ready, false);
  assert.match(refused.readback, /maalik/);
  assert.equal((await ok('/parse', owner, { text: 'Asha ko app se hatao' })).ready, false);

  const removal = await ok('/parse', owner, { text: 'Suresh ko app se hatao' });
  assert.equal(removal.ready, true);
  await ok('/commit', owner, { command: removal.command });
  assert.equal((await request('/customers', son)).status, 401);
  assert.equal((await ok('/customers/1', owner)).payments.length, 1);
  // "Aakhri entry wapas lo" must still find milk and money, not a family change.
  assert.notEqual((await ok('/parse', owner, { text: 'abhi wala wapas lo' })).command.intent, 'family_remove');
});

test('signing out of every phone by voice ends this session too', async (t) => {
  const { request, ok, login, advance } = await startPrivateService(t);
  const phone = await login(firstPhone, 'Asha');
  advance(60_000);
  const tablet = await login(firstPhone);
  const draft = await ok('/parse', phone, { text: 'sab phone se logout karo' });
  await ok('/commit', phone, { command: draft.command });
  assert.equal((await request('/customers', phone)).status, 401);
  assert.equal((await request('/customers', tablet)).status, 401);
});

test('with two people of the same name, removal asks which one', async (t) => {
  const { ok, login } = await startPrivateService(t);
  const owner = await login(firstPhone, 'Asha');
  for (const number of ['9876543212', '9876543213']) {
    const { command } = await ok('/parse', owner, { text: 'Parivaar mein Suresh ko jodo number ' + number });
    await ok('/commit', owner, { command });
  }
  const asked = await ok('/parse', owner, { text: 'Suresh ko app se hatao' });
  assert.equal(asked.ready, false);
  assert.deepEqual(asked.questions[0].options.map((o) => o.label.slice(-4)).sort(), ['3212', '3213']);
  const chosen = await ok('/answer', owner, { command: asked.command, field: 'person', spoken: '3213' });
  assert.equal(chosen.ready, true);
  await ok('/commit', owner, { command: chosen.command });
  const left = await ok('/parse', owner, { text: 'Suresh ko app se hatao' });
  assert.equal(left.ready, true);
  const stranger = await ok('/parse', owner, { text: 'Mohan ko app se hatao' });
  assert.equal(stranger.ready, false);
  assert.match(stranger.readback, /Mohan ka doodh band karo/);
});

test('removal finds people by any part or spelling of their name and never guesses', async (t) => {
  const { ok, login } = await startPrivateService(t);
  const owner = await login(firstPhone, 'Asha');
  for (const [name, number] of [['Suresh Kumar', '9876541234'], ['Suresh Sharma', '9776541234'], ['Suresh Verma', '9876549999'], ['Pooja', '9876540000']]) {
    const { command } = await ok('/parse', owner, { text: `Parivaar mein ${name} ko jodo number ${number}` });
    await ok('/commit', owner, { command });
  }
  const ask = (text) => ok('/parse', owner, { text });
  const reply = (draft, body) => ok('/answer', owner, { command: draft.command, field: 'person', ...body });
  assert.match((await ask('पूजा को ऐप से हटाओ')).readback, /^Pooja.*0 0 0 0/);
  assert.match((await ask('Suresh Verma ko app se hatao')).readback, /^Suresh Verma.*9 9 9 9/);
  const asked = await ask('Suresh ko app se hatao');
  assert.equal(asked.questions[0].options.length, 3);
  assert.match(asked.questions[0].question, /aakhri chaar ank/);
  assert.equal((await reply(asked, { spoken: '1234' })).ready, false); // two numbers end like this
  assert.equal((await reply(asked, { spoken: '0000' })).ready, false); // Pooja was not one of the choices
  for (const body of [{ spoken: 'Verma' }, { spoken: 'नौ नौ नौ नौ' }, { spoken: 'nau nau nau nau' }, { value: '9999' }]) {
    const chosen = await reply(asked, body);
    assert.equal(chosen.command.name, 'Suresh Verma', JSON.stringify(body));
    assert.equal(chosen.ready, true);
  }
  const typo = await ask('Suresh Gupta ko app se hatao');
  assert.equal(typo.ready, false);
  assert.equal(typo.questions[0].options.length, 3);
  assert.match((await ask('Mohan ko app se hatao')).readback, /Pooja/);
});

test('bill and reminder messages carry the dairy\'s own name, never the server\'s UPI ID', async (t) => {
  const previous = process.env.UPI_ID;
  process.env.UPI_ID = 'server@upi';
  t.after(() => { if (previous === undefined) delete process.env.UPI_ID; else process.env.UPI_ID = previous; });
  const { ok, login } = await startPrivateService(t);
  const owner = await login(firstPhone, 'Asha');
  await ok('/customers', owner, { name: 'Ramu', phone: '9876500000', qty: 1, slot: 'morning', start_date: '2026-11-01', rate: 60 });
  const texts = JSON.stringify([await ok('/bill/1?month=2026-11', owner), await ok('/pending', owner), await ok('/bills?month=2026-11', owner)]).replaceAll('%20', ' ');
  assert.match(texts, /Dehradun Dairy/);
  assert.doesNotMatch(texts, /DairySathi Doodh Seva|server(@|%40)upi/);
});

test('a code the SMS service refused does not use up the day', async (t) => {
  const { request, advance, sms } = await startPrivateService(t);
  sms.down = true;
  for (let i = 0; i < 5; i++) {
    assert.equal((await request('/auth/code', null, { phone: firstPhone })).status, 503);
    advance(60_000);
  }
  sms.down = false;
  assert.equal((await request('/auth/code', null, { phone: firstPhone })).status, 200);
});
