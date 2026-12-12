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
  const identityStore = createIdentityStore(central, { now: () => now, sessionTtlMs: 120_000 });
  const app = createPrivateApp({
    identityStore, rephrase: null, secureCookies: false,
    now: () => now,
    resolveDairy: dairies.resolve,
    phoneVerifier: {
      async start() {},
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
  return { request, ok, login, advance(ms) { now += ms; } };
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
