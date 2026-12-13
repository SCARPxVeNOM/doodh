import assert from 'node:assert/strict';
import { test } from 'node:test';
import { parseAppCommand } from '../server/app-voice.js';
import { createMockVerifier } from '../server/phone-verifier.js';
import { useTestDairy } from './helpers/test-dairy.js';

const customers = [{ id: 1, name: 'Ramesh Kumar' }, { id: 2, name: 'Pooja Singh' }, { id: 3, name: 'Amit Sharma' }];
const today = '2026-12-13';
const hear = (text, more = {}) => parseAppCommand(text, { customers, today, demoTools: true, privateMode: true, ...more });

test('every page, every setting and the housekeeping buttons have a spoken form', () => {
  const table = [
    ['Grahak page kholo', { action: 'open', view: 'customers' }], ['ग्राहक पेज खोलो', { action: 'open', view: 'customers' }],
    ['Ramesh ka khata kholo', { action: 'open', view: 'customers', customerId: 1 }], ['रमेश का पेज खोलो', { action: 'open', view: 'customers', customerId: 1 }],
    ['kal ki delivery list dikhao', { action: 'open', view: 'delivery', date: '2026-12-14' }], ['delivery list kholo', { action: 'open', view: 'delivery', date: today }],
    ['Hisaab kholo', { action: 'open', view: 'accounts' }], ['Log kholo', { action: 'open', view: 'log' }], ['family log dikhao', { action: 'open', view: 'log' }],
    ['Bolo par chalo', { action: 'open', view: 'speak' }], ['wapas jao', { action: 'back' }], ['वापस जाओ', { action: 'back' }],
    ['dark mode karo', { action: 'theme', theme: 'dark' }], ['light mode karo', { action: 'theme', theme: 'light' }], ['डार्क मोड करो', { action: 'theme', theme: 'dark' }],
    ['English mein sunna hai', { action: 'language', lang: 'en-IN' }], ['Hindi mein bolunga', { action: 'language', lang: 'hi-IN' }],
    ['print karo', { action: 'print' }], ['likhna hai', { action: 'typing' }], ['chup', { action: 'stop' }],
    ['logout karo', { action: 'logout' }], ['notification chalu karo', { action: 'notifications' }],
    ['ginti saaf karo', { action: 'reset_counts', save: true }], ['demo data reset karo', { action: 'demo_reset', save: true }],
  ];
  for (const [text, expected] of table) {
    const got = hear(text);
    assert.equal(got?.intent, 'app_nav', text);
    for (const [k, v] of Object.entries(expected)) assert.equal(got[k], v, `${text}: ${k}`);
  }
  assert.equal(hear('main Bhai hoon', { privateMode: false }).name, 'Bhai');
  // Signed-in phones have no operator to pick; an asli khata cannot be reset.
  assert.equal(hear('main Bhai hoon'), null);
  assert.equal(hear('demo data reset karo', { demoTools: false }).action, 'none');
});

test('khata questions and family commands are left to their own handlers', () => {
  for (const text of ['Amit ka khata dikhao', 'Ramesh ka bill dikhao', 'customer list dikhao', 'Kal kitna doodh jaana hai?', 'Sabka hisaab kar do',
    'sab phone se logout karo', 'सभी फोन से लॉग आउट करो', 'abhi wala wapas lo', 'Ramesh ko wapas jodo', 'Ramesh ko kal doodh mat dena', 'aaj ka haal batao', 'Meena ka pichhle mahine ka final bill dikhao'])
    assert.equal(hear(text), null, text);
});

const dairy = useTestDairy({ rephrase: null, voice: null, demoTools: true });
async function post(path, body, status = 200) {
  const response = await fetch(dairy.base + path, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) });
  const data = await response.json();
  assert.equal(response.status, status, JSON.stringify(data));
  return data;
}

test('a page command is answered for the phone to carry out; a reset waits for "haan"', async () => {
  const nav = await post('/api/parse', { text: 'Ramesh ka page kholo' });
  assert.deepEqual([nav.command.intent, nav.command.action, nav.command.view, nav.readOnly], ['app_nav', 'open', 'customers', true]);
  assert.match(nav.readback, /Ramesh Kumar ka page/);
  await post('/api/tasks', { intent: 'skip', outcome: 'saved', spoken: 1, ms: 1000 });
  const reset = await post('/api/parse', { text: 'testing ki ginti saaf karo' });
  assert.equal(reset.ready, true);
  assert.ok(dairy.db.prepare('SELECT COUNT(*) n FROM tasks').get().n > 0);
  assert.equal((await post('/api/commit', { command: reset.command })).ok, true);
  assert.equal(dairy.db.prepare('SELECT COUNT(*) n FROM tasks').get().n, 0);
});

test('mock SMS: a new random code each time, one use, five tries, ten minutes, never on a public server', async () => {
  let t = 0;
  const logged = [];
  const sms = createMockVerifier({}, { now: () => t, log: (l) => logged.push(l) });
  const { mockCode } = await sms.start('+919876543210');
  assert.match(mockCode, /^\d{6}$/);
  assert.match(logged[0], new RegExp(mockCode));
  assert.equal(await sms.verify('+919876543210', '000000' === mockCode ? '111111' : '000000'), false);
  assert.equal(await sms.verify('+919876543210', mockCode), true);
  assert.equal(await sms.verify('+919876543210', mockCode), false); // used
  const again = (await sms.start('+919876543210')).mockCode;
  t += 11 * 60_000;
  assert.equal(await sms.verify('+919876543210', again), false); // expired
  const last = (await sms.start('+919876543210')).mockCode;
  for (let i = 0; i < 5; i++) await sms.verify('+919876543210', last === '123456' ? '654321' : '123456');
  assert.equal(await sms.verify('+919876543210', last), false); // too many tries
  assert.throws(() => createMockVerifier({ PUBLIC_URL: 'https://doodh.example.com' }));
  assert.throws(() => createMockVerifier({ NODE_ENV: 'production' }));
});

test('private mode: the mock SMS code comes back to the app, signs in, and page commands pass the Bazaar by', async (t) => {
  const { once } = await import('node:events');
  const { DatabaseSync } = await import('node:sqlite');
  const { createIdentityStore } = await import('../server/identity.js');
  const { createBazaarStore } = await import('../server/bazaar.js');
  const { createPrivateApp } = await import('../server/index.js');
  const { openDb } = await import('../server/db.js');
  const central = new DatabaseSync(':memory:');
  const books = new Map();
  const app = createPrivateApp({
    identityStore: createIdentityStore(central), bazaar: createBazaarStore(new DatabaseSync(':memory:')), rephrase: null, secureCookies: false,
    phoneVerifier: createMockVerifier({}, { log: () => {} }),
    resolveDairy(id) { if (!books.has(id)) books.set(id, openDb(':memory:')); return books.get(id); },
  });
  const server = app.listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(() => server[Symbol.asyncDispose]());
  let cookie = '';
  const call = async (path, body) => {
    const r = await fetch(`http://127.0.0.1:${server.address().port}/api${path}`, { method: 'POST', headers: { 'content-type': 'application/json', cookie }, body: JSON.stringify(body) });
    cookie = r.headers.get('set-cookie')?.split(';')[0] || cookie;
    return r.json();
  };
  const phone = '+919812345678';
  const { mockCode } = await call('/auth/code', { phone });
  assert.match(mockCode, /^\d{6}$/);
  const login = await call('/auth/login', { phone, code: mockCode });
  assert.equal(login.status, 'new');
  assert.equal((await call('/auth/register', { ticket: login.ticket, name: 'Asha', locality: 'Dehradun' })).status, 'signed_in');
  const nav = await call('/parse', { text: 'Hisaab kholo' });
  assert.deepEqual([nav.command.intent, nav.command.view], ['app_nav', 'accounts']);
  const out = await call('/parse', { text: 'logout karo' });
  assert.equal(out.command.action, 'logout');
});

test('the recogniser\'s other guesses are tried before giving up', async () => {
  const p = await post('/api/parse', { text: 'ramesh kook kal dud mat den', alts: ['Ramesh ko kal doodh mat dena'] });
  assert.equal(p.command.intent, 'skip');
  assert.equal(p.command.customer.name, 'Ramesh Kumar');
  const same = await post('/api/parse', { text: 'Ramesh ko kal doodh mat dena', alts: ['रमेश को कल'] });
  assert.equal(same.command.intent, 'skip'); // the first guess, understood, wins
});
