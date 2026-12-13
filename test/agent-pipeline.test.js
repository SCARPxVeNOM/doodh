// AGENT_PIPELINE=agents: every sentence is preprocessed by Sathi, the rules read it from the database, and the
// Narrator says the answer in its own words. The model is a stand-in here (no Hermes, no Sarvam, no network):
// what matters is that the rules still decide, and that the Narrator can only say what the records hold.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createAgents } from '../server/agents/team.js';
import { factsOf, pipelineOf } from '../server/conductor.js';
import { useTestDairy } from './helpers/test-dairy.js';

const seen = { lead: [], narrate: [] };
let narrator = (facts) => `Ji, ${/App's own answer: (.*)/.exec(facts)[1]}`;
const LEAD = {
  'Ramesh ne 500 cash diye': { kind: 'instruction', book: 'khata', line: 'Ramesh ne 500 cash diye' },
  'ramesh ka hisaab kitna hua': { kind: 'instruction', book: 'khata', line: 'Ramesh ka bill dikhao' },
  'Kal kitna doodh jaana hai?': { kind: 'chat', reply: 'Kal 999 litre jaayega.' }, // small talk with a made-up figure
  'namaste': { kind: 'chat', reply: 'Namaste! Boliye, aaj kya likhna hai?' },
  'kal kitna doodh jaana hai': { kind: 'instruction', book: 'khata', line: 'Kal kitna doodh jaana hai?' },
  'Ramesh ka khata kholo': { kind: 'instruction', book: 'khata', line: 'Ramesh ka bill dikhao' }, // Sathi reads it another way than the keywords
};
const client = { chat: { async completions({ messages }) {
  const last = messages.at(-1).content;
  const said = /New words: (.*)$/m.exec(last)?.[1];
  let content = 'UNKNOWN';
  if (said) { seen.lead.push(said); content = LEAD[said] ? JSON.stringify(LEAD[said]) : 'UNKNOWN'; }
  else if (/^Asked: /m.test(last) && /^Records:/.test(last)) {
    const facts = last.slice('Records:\n'.length).split(/\n\n(?:Earlier:[\s\S]*?\n)?Asked: /)[0];
    seen.narrate.push({ asked: /Asked: (.*)$/m.exec(last)[1], facts });
    content = narrator(facts);
  }
  return { choices: [{ message: { content } }], usage: {} };
} } };
const dairy = useTestDairy({ rephrase: null, voice: null, agents: createAgents({ client }), translator: null, agentPipeline: 'agents' });
const post = async (url, body) => (await fetch(dairy.base + url, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) })).json();

test('AGENT_PIPELINE picks the pipeline; anything else is the rules', () => {
  assert.equal(pipelineOf('agents'), 'agents');
  assert.equal(pipelineOf('AGENTS'), 'agents');
  assert.equal(pipelineOf(''), 'rules');
  assert.equal(pipelineOf('hermes'), 'rules');
});

test('a sentence the rules read alone still goes through Sathi first, and a save still waits for "haan"', async () => {
  const before = seen.lead.length;
  const out = await post('/api/parse', { text: 'Ramesh ne 500 cash diye' });
  assert.equal(seen.lead.length, before + 1);
  assert.equal(out.command.intent, 'payment');
  assert.equal(out.readOnly, false);
  assert.ok(!out.narrated, 'a draft is read back by the rules, word for word');
});

test('a question: Sathi rewrites it, the rules read the database, the Narrator says the answer', async () => {
  const out = await post('/api/parse', { text: 'ramesh ka hisaab kitna hua' });
  assert.equal(out.command.intent, 'bill');
  assert.equal(out.agentLine, 'Ramesh ka bill dikhao');
  assert.ok(out.narrated);
  assert.match(out.readback, /^Ji, /);
  assert.equal(out.readback, `Ji, ${out.rulesReadback}`);
  const { facts, asked } = seen.narrate.at(-1);
  assert.equal(asked, 'ramesh ka hisaab kitna hua', 'the Narrator hears what the person said');
  assert.match(facts, /Ramesh/);
  assert.doesNotMatch(facts, /token|https?:|wa\.me/i, 'no links or tokens leave the server');
});

test('a Narrator line with a figure or a name that is not in the records is not said', async () => {
  narrator = () => 'Ramesh Kumar ka ₹98765 baaki hai.';
  const money = await post('/api/parse', { text: 'Kiska payment pending hai?' });
  assert.equal(money.command.intent, 'query_pending');
  assert.ok(!money.narrated);
  assert.doesNotMatch(money.readback, /98765/);
  narrator = () => 'Sab theek hai, Pooja Singh ka kuch baaki nahi.';
  const who = await post('/api/parse', { text: 'Ramesh ka bill dikhao' });
  if (!/Pooja/.test(seen.narrate.at(-1).facts)) assert.ok(!who.narrated, 'a name the records do not hold');
  narrator = (facts) => `Ji, ${/App's own answer: (.*)/.exec(facts)[1]}`;
});

test('small talk never answers a question the records can answer, and a made-up figure is never chatted', async () => {
  const out = await post('/api/parse', { text: 'Kal kitna doodh jaana hai?' });
  assert.equal(out.command.intent, 'query_delivery');
  assert.doesNotMatch(out.readback, /999/);
  const hi = await post('/api/parse', { text: 'namaste' });
  assert.equal(hi.command.intent, 'agent_chat');
});

test('when Sathi has nothing to say, the rules answer as before', async () => {
  const out = await post('/api/parse', { text: 'Kitne grahak hain?' });
  assert.equal(out.command.intent, 'query_customers');
  assert.ok(out.readback);
});

test('the facts keep the figures and drop phones, ids and links', () => {
  const facts = factsOf({ readback: 'Ramesh ka ₹1,540 baaki.', bill: { customer: { id: 4, name: 'Ramesh Kumar', phone: '9876543210' }, waLink: 'https://wa.me/x', billToken: 'abc', statement: { closing: 1540, paid: 500 } } });
  assert.match(facts, /1540/);
  assert.match(facts, /"paid":500/);
  assert.doesNotMatch(facts, /9876543210|wa\.me|abc|"id"/);
});

test('Sathi decides what was meant, even where the keywords say otherwise', async () => {
  const out = await post('/api/parse', { text: 'kal kitna doodh jaana hai' });
  assert.equal(out.command.intent, 'query_delivery');
  const other = await post('/api/parse', { text: 'Ramesh ka khata kholo' }); // the keywords alone: open his page
  assert.equal(other.command.intent, 'bill');
  assert.equal(other.agentLine, 'Ramesh ka bill dikhao');
});

test('every form the app can carry out is shown to Sathi', async () => {
  const { FORMS, BAZAAR_FORMS } = await import('../server/ai.js');
  const { BUSINESS_FORMS, APP_FORMS } = await import('../server/agents/team.js');
  let system = '';
  const peek = { chat: { async completions({ messages }) { system = messages[0].content; return { choices: [{ message: { content: 'UNKNOWN' } }] }; } } };
  await createAgents({ client: peek }).lead('kuch bhi', { turns: [] }, { customers: [] });
  for (const [, , examples] of [...FORMS, ...BUSINESS_FORMS, ...BAZAAR_FORMS, ...APP_FORMS]) assert.ok(system.includes(examples[0]), examples[0]);
});

test('a customer listed last in long records still counts as in the records', async () => {
  const { CHECKS } = await import('../server/agents/checks.js');
  const people = Array.from({ length: 12 }, (_, i) => ({ id: i + 1, name: ['Deepak Joshi', 'Amit Sharma', 'Sunita Devi', 'Harish Patel', 'Kavita Mishra', 'Pooja Singh', 'Rakesh Gupta', 'Meena Verma', 'Ramesh Kumar', 'Nisha Rao', 'Vikram Das', 'Suresh Yadav'][i] }));
  const facts = `App's own answer: 12 grahakon ka baaki.\n${JSON.stringify({ pending: people.map((p) => ({ name: p.name, due: 660, running: 1560, balance: 2220, lastMonth: '2026-11' })) })}`;
  assert.ok(facts.length > 600);
  assert.ok(CHECKS['names-in-records']('Sabse aakhir mein Suresh Yadav.', { facts, customers: people }));
  assert.ok(!CHECKS['names-in-records']('Lata Iyer ka baaki hai.', { facts, customers: [...people, { id: 99, name: 'Lata Iyer' }] }));
});
