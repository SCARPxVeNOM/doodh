// The Sarvam agents: Sathi leads the conversation, specialists rewrite for one book, a helper reads loose
// answers, a Speaker says it all in the family's language. Sarvam is a stand-in here (no key, no network):
// what matters is that the rules still decide, and that a name or number nobody said is refused.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { mkdtempSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { APP_FORMS, BUSINESS_FORMS, createAgents, leansBack, numbersIn, rulesRead, trustLine } from '../server/agents/team.js';
import { createTranslator, keepsNumbers } from '../server/i18n.js';
import { parseTrade } from '../server/trade.js';
import { parseVendor } from '../server/vendors.js';
import { parseAppCommand } from '../server/app-voice.js';
import { parseDairyWide } from '../server/briefing.js';
import { useTestDairy } from './helpers/test-dairy.js';

const customers = [{ id: 1, name: 'Ramesh Kumar' }, { id: 2, name: 'Suresh Yadav' }, { id: 7, name: 'Pooja Singh' }];
const vendors = [{ id: 1, name: 'Gupta Dairy' }];
const today = '2026-11-28';

test('every business and app example is one the rules read', () => {
  for (const [, intent, examples] of BUSINESS_FORMS) for (const ex of examples) {
    const line = ex.replace('<Vendor>', 'Gupta Dairy');
    const got = parseVendor(line, { customers, vendors, today }) || parseTrade(line, { customers, today });
    assert.equal(got?.intent, intent, line);
  }
  for (const [, intent, examples] of APP_FORMS) for (const ex of examples) {
    const line = ex.replace('<Naam>', 'Ramesh');
    const got = parseDairyWide(line, { today }) || parseAppCommand(line, { customers, today });
    assert.equal(got?.intent, intent, line);
  }
});

test('what leans on earlier turns, and what the rules read alone', () => {
  for (const t of ['aur Suresh ka?', 'usko kal doodh mat dena', 'uska bill dikhao', 'same for Pooja', 'Pooja ko bhi'])
    assert.ok(leansBack(t), t);
  for (const t of ['Ramesh ko kal doodh mat dena', 'Kal kitna doodh jaana hai?']) assert.ok(!leansBack(t), t);
  assert.ok(rulesRead('Ramesh ne 500 cash diye', { customers, vendors, today }));
  assert.ok(rulesRead('Gupta Dairy ko 5000 UPI se diye', { customers, vendors, today }));
  assert.ok(!rulesRead('namaste kaise ho', { customers, vendors, today }));
  assert.ok(rulesRead('kal 2 litre extra dena', { customers, vendors, today }), 'the rules ask whose');
});

test('an agent line may use only names and numbers the family said', () => {
  assert.ok(numbersIn('Ramesh paid five hundred').has(500));
  assert.ok(numbersIn('do sau').has(200));
  assert.ok(trustLine('Suresh ka bill dikhao', 'Ramesh ka bill dikhao \n aur Suresh ka?', { customers }));
  assert.ok(!trustLine('Pooja ne 600 cash diye', 'Pooja ne 500 diye', { customers }), 'a number nobody said');
  assert.ok(!trustLine('Pooja ka bill dikhao', 'uska bill dikhao', { customers }), 'a grahak nobody named');
  assert.ok(trustLine('Ramesh ne 500 cash diye', 'Ramesh paid five hundred in cash', { customers }));
  assert.ok(trustLine('Ramesh ko kal doodh mat dena', 'রমেশকে কাল দুধ দিও না', { customers }), 'a name said in Bengali');
  assert.ok(!trustLine('Suresh ko kal doodh mat dena', 'রমেশকে কাল দুধ দিও না', { customers }));
});

/* ---- A stand-in Sarvam: replies keyed by the new words ---- */
function standIn(script) {
  const seen = [];
  const client = { chat: { async completions({ messages }) {
    const last = messages.at(-1).content;
    seen.push(last);
    const said = /New words: (.*)$/m.exec(last)?.[1];
    let content = 'UNKNOWN';
    if (said && script.lead[said]) content = JSON.stringify(script.lead[said]);
    else if (/^Question/.test(last)) content = script.answer?.(last) ?? 'UNKNOWN';
    else if (/^\[/.test(last)) { const lang = /into (\w+)/.exec(messages[0].content)?.[1]; content = JSON.stringify(JSON.parse(last).map((x) => (script.translate || ((y) => y))(x, lang))); }
    return { choices: [{ message: { content } }], usage: {} };
  } } };
  return { agents: createAgents({ client }), seen };
}

const LEAD = {
  'aur Suresh ka?': { kind: 'instruction', book: 'khata', line: 'Suresh ka bill dikhao' },
  'nahi 600 the, cash mein': { kind: 'correction', book: 'khata', line: 'Pooja ne 600 cash diye' },
  'namaste kaise ho': { kind: 'chat', reply: 'Namaste! Boliye, aaj kya likhna hai?' },
  'woh wala kar do': { kind: 'ask', reply: 'Kaunsa kaam karna hai?' },
  'usko 900 de do': { kind: 'instruction', book: 'khata', line: 'Pooja ne 950 cash diye' }, // changes the number
  'uska payment le lo': { kind: 'instruction', book: 'khata', line: 'Meena ne 500 cash diye' }, // a name nobody said
};
const { agents, seen } = standIn({
  lead: LEAD,
  answer: (q) => (/Reply: సురేష్ గారు/.test(q) ? 'Suresh' : /Reply: woh doosre wale/.test(q) ? 'Pooja' : 'UNKNOWN'),
  // Suresh's read-back loses its numbers in translation; everything else is kept whole.
  translate: (s, lang) => (s.includes('Suresh') ? 'Suresh owes some money.' : `${lang === 'Tamil' ? 'த' : 'EN'} ${s}`),
});
const dairy = useTestDairy({ rephrase: null, voice: null, agents, translator: createTranslator({ agents, cacheDir: mkdtempSync(path.join(tmpdir(), 'i18n-')) }) });
async function post(url, body, headers = {}) {
  const res = await fetch(dairy.base + url, { method: 'POST', headers: { 'content-type': 'application/json', ...headers }, body: JSON.stringify(body) });
  return res.json();
}

test('a sentence the rules read alone never waits for an agent', async () => {
  const before = seen.length;
  const out = await post('/api/parse', { text: 'Ramesh ne 500 cash diye' });
  assert.equal(out.command.intent, 'payment');
  assert.equal(seen.length, before);
});

test('"aur Suresh ka?" carries on from the last turn', async () => {
  const out = await post('/api/parse', { text: 'aur Suresh ka?', context: { turns: [{ u: 'Ramesh ka bill dikhao', a: 'Ramesh ka bill ₹1,540.' }] } });
  assert.equal(out.command.intent, 'bill');
  assert.equal(out.command.customer.name, 'Suresh Yadav');
  assert.equal(out.agentLine, 'Suresh ka bill dikhao');
  assert.equal(out.heard, 'aur Suresh ka?');
});

test('a change to the waiting draft comes back as the whole instruction, still waiting for "haan"', async () => {
  const out = await post('/api/parse', { text: 'nahi 600 the, cash mein', context: { draft: 'Pooja ne 500 UPI se diye', turns: [{ u: 'Pooja ne 500 UPI se diye', a: 'Sahi hai?' }] } });
  assert.equal(out.command.intent, 'payment');
  assert.equal(out.command.amount, 600);
  assert.equal(out.command.mode, 'cash');
  assert.equal(out.readOnly, false);
});

test('chat and a follow-up question come straight back, saving nothing', async () => {
  const hi = await post('/api/parse', { text: 'namaste kaise ho' });
  assert.equal(hi.command.intent, 'agent_chat');
  assert.match(hi.readback, /Namaste/);
  const ask = await post('/api/parse', { text: 'woh wala kar do' });
  assert.deepEqual([ask.command.intent, ask.readOnly, ask.readback], ['agent_ask', true, 'Kaunsa kaam karna hai?']);
});

test('a line with a number or a name nobody said is refused', async () => {
  const turns = [{ u: 'Pooja ki details batao', a: 'Pooja roz 1 litre.' }];
  const changed = await post('/api/parse', { text: 'usko 900 de do', context: { turns } });
  assert.notEqual(changed.command.amount, 950);
  const named = await post('/api/parse', { text: 'uska payment le lo', context: { turns } });
  assert.notEqual(named.command.customer?.name, 'Meena Verma');
});

test('a loose answer to "kis grahak ka?" is read by the helper, then by the rules', async () => {
  const first = await post('/api/parse', { text: 'kal 2 litre extra dena' });
  assert.ok(first.command.missing.includes('customer'));
  const asked = seen.filter((m) => m.startsWith('Question')).length;
  const out = await post('/api/answer', { command: first.command, field: 'customer', spoken: 'సురేష్ గారు' }); // Telugu
  assert.equal(out.command.customer?.name, 'Suresh Yadav');
  assert.equal(seen.filter((m) => m.startsWith('Question')).length, asked + 1, 'the helper was asked');
  // In English letters, a name the person never said is not taken from the helper.
  const guess = await post('/api/answer', { command: first.command, field: 'customer', spoken: 'woh doosre wale' });
  assert.ok(guess.unresolved);
  assert.ok(!out.unresolved);
});

test('replies come in the language the phone asked for; a lost number keeps the Hinglish', async () => {
  const en = await post('/api/parse', { text: 'Ramesh ka bill dikhao' }, { 'x-lang': 'en' });
  const hinglish = await post('/api/parse', { text: 'Ramesh ka bill dikhao' });
  assert.equal(en.lang, 'en');
  assert.equal(en.readback, `EN ${hinglish.readback}`);
  assert.equal(hinglish.lang, undefined);
  const lost = await post('/api/parse', { text: 'Suresh ka bill dikhao' }, { 'x-lang': 'en' });
  assert.match(lost.readback, /₹/); // "Suresh owes some money." dropped the amount: the rules' own words instead
  assert.ok(keepsNumbers('₹1,540 aur 2 litre', '₹1540 and 2 litres'));
  assert.ok(!keepsNumbers('₹1,540', '₹1,450'));
});

test('the screens are translated once and kept', async () => {
  const out = await post('/api/i18n', { lang: 'ta', strings: ['Spend the key on this'] });
  assert.equal(out.strings.Customers, 'த Customers');
  assert.equal(out.strings['{n} days'], 'த {n} days');
  assert.equal(out.strings['Spend the key on this'], undefined, 'only the app\'s own words');
  const calls = seen.length;
  await post('/api/i18n', { lang: 'ta' });
  assert.equal(seen.length, calls, 'kept, not translated again');
  assert.deepEqual((await post('/api/i18n', { lang: 'en' })).strings, {});
});

test('on a signed-in dairy, the agents hear first and the Bazaar and khata routes still decide', async (t) => {
  const { DatabaseSync } = await import('node:sqlite');
  const { once } = await import('node:events');
  const { createPrivateApp } = await import('../server/index.js');
  const { openDb } = await import('../server/db.js');
  const { createIdentityStore } = await import('../server/identity.js');
  const { createBazaarStore } = await import('../server/bazaar.js');
  const { createMockVerifier } = await import('../server/phone-verifier.js');
  const books = new Map();
  const app = createPrivateApp({
    identityStore: createIdentityStore(new DatabaseSync(':memory:')), bazaar: createBazaarStore(new DatabaseSync(':memory:')), rephrase: null, secureCookies: false,
    phoneVerifier: createMockVerifier({}, { log: () => {} }), agents, translator: null,
    resolveDairy(id) { if (!books.has(id)) books.set(id, openDb(':memory:')); return books.get(id); },
  });
  const server = app.listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(() => server[Symbol.asyncDispose]());
  let cookie = '';
  const call = async (p, body) => {
    const r = await fetch(`http://127.0.0.1:${server.address().port}/api${p}`, { method: 'POST', headers: { 'content-type': 'application/json', cookie }, body: JSON.stringify(body) });
    cookie = r.headers.get('set-cookie')?.split(';')[0] || cookie;
    return r.json();
  };
  const phone = '+919812345670';
  const { mockCode } = await call('/auth/code', { phone });
  const login = await call('/auth/login', { phone, code: mockCode });
  await call('/auth/register', { ticket: login.ticket, name: 'Asha', locality: 'Dehradun' });
  for (const name of ['Ramesh', 'Suresh']) {
    const add = await call('/parse', { text: `Grahak add karo naam ${name}, 1 litre subah, 60 rupaye litre` });
    assert.equal((await call('/commit', { command: add.command })).ok, true, name);
  }
  const hi = await call('/parse', { text: 'namaste kaise ho' });
  assert.equal(hi.command.intent, 'agent_chat');
  const next = await call('/parse', { text: 'aur Suresh ka?', context: { turns: [{ u: 'Ramesh ka bill dikhao', a: 'Ramesh ka bill.' }] } });
  assert.deepEqual([next.command.intent, next.command.customer?.name, next.agentLine], ['bill', 'Suresh', 'Suresh ka bill dikhao']);
  // The signed draft goes round again with the helper's value.
  const extra = await call('/parse', { text: 'kal 2 litre extra dena' });
  const got = await call('/answer', { command: extra.command, field: 'customer', spoken: 'సురేష్ గారు' });
  assert.equal(got.command.customer?.name, 'Suresh');
  const paid = await call('/answer', { command: got.command, field: 'purpose', value: 'paid' });
  const saved = await call('/commit', { command: paid.command });
  assert.equal(saved.ok, true, JSON.stringify({ saved, got: got.readback, q: got.questions }));
});

test('every agent is a folder with its role, instructions, prompts and checks', async () => {
  const { listAgents, render } = await import('../server/agents/loader.js');
  const { CHECKS } = await import('../server/agents/checks.js');
  const team = listAgents();
  assert.deepEqual(team.map((a) => a.name).sort(), ['answer', 'app', 'business', 'khata', 'narrator', 'negotiator', 'records', 'sathi', 'speaker']);
  for (const a of team) {
    assert.ok(a.title && a.role && a.when && a.model, a.name);
    assert.ok(a.systemTemplate.length > 100, `${a.name}: system.md`);
    for (const c of a.checks) assert.ok(CHECKS[c], `${a.name}: unknown check ${c}`);
    for (const h of a.handsTo) assert.ok(team.some((b) => b.name === h), `${a.name}: hands to ${h}`);
  }
  // A line that is only an empty slot disappears; other slots are filled.
  assert.equal(render('A {{x}}\n{{gone}}\nB', { x: 1 }), 'A 1\nB');
  assert.ok(!CHECKS['in-language']('Kis grahak ka?', { lang: 'ta', source: 'Kis grahak ka?' }), 'Tamil left in Hinglish');
  assert.ok(CHECKS['in-language']('எந்த கஸ்டமரோட?', { lang: 'ta', source: 'Kis grahak ka?' }));
});

test('a nickname is remembered only after "haan", then used without asking the helper', async () => {
  const first = await post('/api/parse', { text: 'kal 2 litre extra dena' });
  const got = await post('/api/answer', { command: first.command, field: 'customer', spoken: 'సురేష్ గారు' });
  assert.equal(got.command.customer?.name, 'Suresh Yadav');
  let mem = await (await fetch(`${dairy.base}/api/agents`)).json();
  assert.equal(mem.nicknames.length, 0, 'not before "haan"');
  const paid = await post('/api/answer', { command: got.command, field: 'purpose', value: 'paid' });
  assert.equal((await post('/api/commit', { command: paid.command })).ok, true);
  mem = await (await fetch(`${dairy.base}/api/agents`)).json();
  assert.deepEqual(mem.nicknames.map((n) => [n.phrase, n.name]), [['సురేష్ గారు', 'Suresh Yadav']]);
  assert.ok(mem.agents.find((a) => a.name === 'sathi').memory.includes('nicknames'));
  // Next time the same words settle it from memory: no helper call.
  const asked = seen.filter((m) => m.startsWith('Question')).length;
  const again = await post('/api/parse', { text: 'kal 1 litre extra dena' });
  const known = await post('/api/answer', { command: again.command, field: 'customer', spoken: 'సురేష్ గారు' });
  assert.equal(known.command.customer?.name, 'Suresh Yadav');
  assert.equal(seen.filter((m) => m.startsWith('Question')).length, asked);
  // And it can be forgotten.
  assert.equal((await post('/api/agents/forget', { id: mem.nicknames[0].id })).ok, true);
  assert.equal((await (await fetch(`${dairy.base}/api/agents`)).json()).nicknames.length, 0);
});

test('Hermes is used only when its API has no tools switched on; otherwise Sarvam answers', async () => {
  const { createHermes, toolsIn } = await import('../server/agents/llm.js');
  assert.deepEqual(toolsIn({ toolsets: [{ name: 'hermes-api-server', tools: ['terminal', { name: 'read_file' }] }] }), ['terminal', 'read_file']);
  assert.deepEqual(toolsIn({ platform: 'api_server', toolsets: [] }), []);
  // Hermes v1 lists every toolset with "enabled": only the ones switched on count.
  const listed = { object: 'list', platform: 'api_server', data: [
    { name: 'terminal', enabled: false, configured: true, tools: ['process_manage', 'terminal'] },
    { name: 'file', enabled: false, configured: true, tools: ['read_file', 'write_file'] },
  ] };
  assert.deepEqual(toolsIn(listed), []);
  assert.deepEqual(toolsIn({ ...listed, data: [...listed.data, { name: 'web', enabled: true, tools: ['web_search'] }] }), ['web_search']);
  const hermesWith = (toolsets) => {
    const calls = [];
    const fetch = async (url, init) => {
      calls.push(new URL(url).pathname);
      const body = url.endsWith('/toolsets') ? { toolsets } : { choices: [{ message: { content: 'from hermes' } }], usage: { prompt_tokens: 3, completion_tokens: 2 } };
      return { ok: true, status: 200, json: async () => body, init };
    };
    return { calls, hermes: createHermes({ key: 'local', fetch }) };
  };
  const sarvam = { name: 'Sarvam AI', model: 's', status: () => ({ safe: true }), chat: async () => ({ text: 'from sarvam' }) };

  const open = hermesWith([{ name: 'hermes-api-server', tools: ['terminal', 'write_file'] }]);
  const risky = createAgents({ providers: [open.hermes, sarvam] });
  assert.equal(await risky.chat([{ role: 'user', content: 'hi' }]), 'from sarvam');
  assert.ok(!open.calls.includes('/v1/chat/completions'), 'nothing sent to a Hermes with tools');
  assert.match(open.hermes.status().reason, /terminal/);

  const locked = hermesWith([{ name: 'dairysathi', tools: [] }]);
  const team = createAgents({ providers: [locked.hermes, sarvam] });
  assert.equal(await team.chat([{ role: 'user', content: 'hi' }]), 'from hermes');
  assert.equal(team.lastProvider(), 'Hermes');
  assert.equal(await team.client.chat.completions({ messages: [{ role: 'user', content: 'hi' }], max_tokens: 10 }).then((r) => r.choices[0].message.content), 'from hermes');
});
