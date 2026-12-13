// The customer's own login: a household signs in, joins its doodhwala, sees its khata, and asks for
// changes by voice. Nothing a customer says is saved until the doodhwala says haan.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { once } from 'node:events';
import { DatabaseSync } from 'node:sqlite';
import { createIdentityStore } from '../server/identity.js';
import { createBazaarStore } from '../server/bazaar.js';
import { createPrivateApp } from '../server/index.js';
import { createMockVerifier } from '../server/phone-verifier.js';
import { openDb } from '../server/db.js';

async function setup(t) {
  const books = new Map();
  const app = createPrivateApp({
    identityStore: createIdentityStore(new DatabaseSync(':memory:')), bazaar: createBazaarStore(new DatabaseSync(':memory:')), rephrase: null,
    secureCookies: false, phoneVerifier: createMockVerifier({}, { log: () => {} }), agents: null, translator: null, voice: null,
    resolveDairy(id) { if (!books.has(id)) books.set(id, openDb(':memory:')); return books.get(id); },
  });
  const server = app.listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(() => server[Symbol.asyncDispose]());
  const base = `http://127.0.0.1:${server.address().port}/api`;
  const browser = () => {
    let cookies = {};
    const call = async (path, body, method = body ? 'POST' : 'GET') => {
      const r = await fetch(base + path, { method, headers: { 'content-type': 'application/json', cookie: Object.entries(cookies).map(([k, v]) => `${k}=${v}`).join('; ') }, body: body && JSON.stringify(body) });
      for (const c of r.headers.getSetCookie?.() || []) { const [kv] = c.split(';'); const [k, v] = kv.split('='); cookies[k] = v; }
      const data = r.status === 204 ? {} : await r.json();
      return Array.isArray(data) ? data : { status: r.status, ...data };
    };
    return { call };
  };
  return { browser, books };
}

async function dairyOwner(b, phone, name) {
  const { mockCode } = await b.call('/auth/code', { phone });
  const login = await b.call('/auth/login', { phone, code: mockCode });
  await b.call('/auth/register', { ticket: login.ticket, name, locality: 'Dehradun', shopName: `${name} Dairy` });
}
async function customer(b, phone, name) {
  const { mockCode } = await b.call('/customer/auth/code', { phone: phone.replace('+91', '') });
  const login = await b.call('/customer/auth/login', { phone, code: mockCode });
  assert.equal(login.status, 'new');
  return b.call('/customer/auth/register', { ticket: login.ticket, name });
}
async function addCustomer(dairy, sentence) {
  const p = await dairy.call('/parse', { text: sentence });
  return dairy.call('/commit', { command: p.command });
}

test('a customer joins the doodhwala who has their number, sees the khata, and asks by voice; the doodhwala says haan', async (t) => {
  const { browser } = await setup(t);
  const dairy = browser();
  await dairyOwner(dairy, '+919800000001', 'Gopal');
  assert.equal((await addCustomer(dairy, 'Grahak add karo naam Ramesh, 2 litre subah, 60 rupaye litre')).ok, true);
  const ramesh = (await dairy.call('/customers')).find((c) => c.name === 'Ramesh');
  assert.equal((await dairy.call('/parse', { text: 'Ramesh ka phone number 9812345678 hai' }).then((p) => dairy.call('/commit', { command: p.command }))).ok, true);

  const home = browser();
  assert.equal((await home.call('/customer/me')).status, 401);
  assert.equal((await customer(home, '+919812345678', 'Ramesh Kumar')).status, 'signed_in');
  const joined = await home.call('/customer/link', { phone: '98000 00001' });
  assert.equal(joined.link.status, 'joined');
  assert.match(joined.message, /Gopal Dairy mein aapka khata Ramesh ke naam se hai/);
  const businessId = joined.link.businessId;

  const khata = await home.call(`/customer/dairy/${businessId}/khata`);
  assert.equal(khata.summary.name, 'Ramesh');
  assert.equal(khata.bill.waLink, null);
  assert.ok((await home.call(`/customer/dairy/${businessId}/calendar`)).days.length >= 28);
  // The customer's session is not a dairy's: the dairy's own routes refuse it.
  assert.equal((await home.call('/customers')).status, 401);

  // "Kal doodh mat dena": a request, read back, sent on the customer's haan.
  const said = await home.call(`/customer/dairy/${businessId}/say`, { text: 'kal doodh mat dena' });
  assert.equal(said.command.intent, 'skip');
  assert.equal(said.command.customer.id, ramesh.id);
  assert.match(said.readback, /^Doodhwale ko bhejenge: /);
  assert.equal(said.ready, true);
  assert.equal((await home.call(`/customer/dairy/${businessId}/send`, { command: said.command })).ok, true);
  // A rate is the doodhwala's to change, and nothing is saved in the khata yet.
  assert.match((await home.call(`/customer/dairy/${businessId}/say`, { text: 'mera rate 50 kar do' })).readback, /doodhwala hi kar sakte hain/);
  assert.equal((await home.call(`/customer/dairy/${businessId}/khata`)).requests[0].status, 'pending');

  // The doodhwala hears it once and says haan.
  const alert = (await dairy.call('/alerts', {})).alert;
  assert.match(alert.readback, /^Ramesh ne app se kaha: "kal doodh mat dena"\./);
  assert.equal(alert.ready, true);
  assert.equal((await dairy.call('/commit', { command: alert.command })).ok, true);
  assert.equal((await dairy.call('/alerts', {})).alert, null);
  assert.equal((await home.call(`/customer/dairy/${businessId}/khata`)).requests[0].status, 'done');
  // A tampered or foreign command is refused.
  assert.equal((await home.call(`/customer/dairy/${businessId}/send`, { command: { ...said.command, customer: { id: 999 } } })).status, 409);
});

test('a customer the khata does not know waits for the doodhwala; one not on the app is invited on WhatsApp', async (t) => {
  const { browser } = await setup(t);
  const dairy = browser();
  await dairyOwner(dairy, '+919800000002', 'Shyam');
  await addCustomer(dairy, 'Grahak add karo naam Pooja, 1 litre subah, 60 rupaye litre');
  const home = browser();
  await customer(home, '+919811111111', 'Pooja Singh');
  const waiting = await home.call('/customer/link', { phone: '+919800000002' });
  assert.equal(waiting.link.status, 'waiting');
  assert.equal((await home.call(`/customer/dairy/${waiting.link.businessId}/khata`)).status, 403);
  // The doodhwala hears it once, then adds the number by voice; the customer is joined.
  const told = (await dairy.call('/alerts', {})).alert;
  assert.match(told.readback, /Pooja Singh \(9 8 1 1 1 1 1 1 1 1\) app par aapke grahak/);
  const p = await dairy.call('/parse', { text: 'Pooja ka phone number 9811111111 hai' });
  await dairy.call('/commit', { command: p.command });
  assert.equal((await home.call('/customer/me')).links[0].status, 'joined');

  const invited = await home.call('/customer/link', { phone: '9822222222', name: 'Raju' });
  assert.equal(invited.link.status, 'invited');
  assert.match(invited.link.inviteLink, /^https:\/\/wa\.me\/919822222222\?text=Namaste%20Raju%20ji%2C%20main%20Pooja%20Singh/);
  // When Raju signs up with that number, the customer moves on by herself.
  await dairyOwner(browser(), '+919822222222', 'Raju');
  assert.equal((await home.call('/customer/me')).links.find((l) => l.doodhwalaPhone === '+919822222222').status, 'waiting');
  assert.equal((await home.call('/tts', { text: 'Namaste' })).status, 204, 'no Sarvam voice here: the phone speaks itself');
});
