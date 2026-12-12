import assert from 'node:assert/strict';
import test from 'node:test';
import { createRephraser } from '../server/ai.js';
import { createGemini } from '../server/gemini.js';

const reply = (text, more = {}) => ({
  status: 'completed', usage: { total_input_tokens: 2100, total_output_tokens: 12 },
  steps: [{ type: 'user_input', content: [{ type: 'text', text: 'ignored' }] }, { type: 'thought' }, { type: 'model_output', content: [{ type: 'text', text }] }], ...more,
});
const gemini = (answer, sent = []) => createGemini({
  apiKey: 'test-key',
  fetch: async (url, init) => { sent.push({ url, init, body: JSON.parse(init.body) }); return answer instanceof Response ? answer : Response.json(answer); },
});
const ask = (client) => createRephraser({ provider: 'gemini', client })('Ramu bhaiya shaadi mein ja rahe', { customers: [{ id: 1, name: 'Ramu' }], today: '2026-12-14' });

test('Gemini gets the sentence, the names and the examples, keeps nothing, and the key stays in a header', async () => {
  const sent = [];
  assert.deepEqual(await ask(gemini(reply('Ramu ko kal doodh mat dena'), sent)), { text: 'Ramu ko kal doodh mat dena' });
  const [{ url, init, body }] = sent;
  assert.equal(body.store, false);
  assert.equal(body.model, 'gemini-3.5-flash-lite');
  assert.equal(body.input, 'Ramu bhaiya shaadi mein ja rahe');
  assert.match(body.system_instruction, /Known customers: Ramu\./);
  assert.match(body.system_instruction, /Said: Ramesh ji ke ghar kal koi nahi hoga\nReply: Ramesh ko kal doodh mat dena/);
  assert.equal(init.headers['x-goog-api-key'], 'test-key');
  assert.ok(!url.includes('test-key') && !init.body.includes('test-key'));
});

test('a refusal, a reply cut short or an empty reply is never read as an instruction', async (t) => {
  t.mock.method(console, 'warn', () => {});
  assert.deepEqual(await ask(gemini(Response.json({ error: {} }, { status: 429 }))), { status: 'unavailable' });
  assert.deepEqual(await ask(gemini(reply('Ramu ko 5', { status: 'incomplete' }))), { status: 'unavailable' });
  assert.deepEqual(await ask(gemini(reply('', { steps: [] }))), { status: 'not-understood' });
  assert.ok(console.warn.mock.calls.every((c) => !String(c.arguments).includes('test-key')));
});

test('a badly pasted key never reaches the log', async (t) => {
  const warn = t.mock.method(console, 'warn', () => {});
  const apiKey = 'secret\nkey';
  assert.deepEqual(await createRephraser({ provider: 'gemini', apiKey })('kuch bhi', { customers: [], today: '2026-12-14' }), { status: 'unavailable' });
  assert.doesNotMatch(String(warn.mock.calls[0].arguments), /secret/);
});

test('Gemini is used when its key is set, else Sarvam AI, else neither', (t) => {
  const { GEMINI_API_KEY: g, SARVAM_API_KEY: s } = process.env;
  t.after(() => { for (const [k, v] of Object.entries({ GEMINI_API_KEY: g, SARVAM_API_KEY: s })) if (v === undefined) delete process.env[k]; else process.env[k] = v; });
  process.env.GEMINI_API_KEY = 'a'; process.env.SARVAM_API_KEY = 'b';
  assert.equal(createRephraser().provider, 'Gemini');
  delete process.env.GEMINI_API_KEY;
  assert.equal(createRephraser().provider, 'Sarvam AI');
  delete process.env.SARVAM_API_KEY;
  assert.equal(createRephraser(), null);
});

test('one dairy never gets a line shaped by another dairy’s names', async () => {
  const sent = [];
  const rephrase = createRephraser({ provider: 'gemini', client: gemini(reply('Ramesh ko kal doodh mat dena'), sent) });
  for (const name of ['Ramesh Gupta', 'Ramesh Negi', 'Ramesh Negi']) await rephrase('Ramesh ke ghar taala hai', { customers: [{ id: 1, name }], today: '2026-12-14' });
  assert.equal(sent.length, 2);
});
