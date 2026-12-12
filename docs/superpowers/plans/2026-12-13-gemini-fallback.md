# Gemini Fallback for Unknown Sentences Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** When the app's rules do not understand a sentence, or may have misread it, Gemini restates it in words the rules know, for both the khata and the Bazaar.

**Architecture:** The rules still read every sentence first. `ai-help.js` decides which sentences need help, asks the AI for one plain line, and reads that line with the same rules. `gemini.js` gives Gemini the same small surface Sarvam AI already has in `ai.js`, so one key switches between them. The AI never saves, calculates, or answers "haan".

**Tech Stack:** Node 24, Express 4, `node:test`, React 19, TypeScript 5.9, Gemini Interactions API over plain `fetch`. No new dependencies.

**Spec:** There is no separate spec file. The agreed rules, from the conversation with the owner on 13 December 2026, are the Global Constraints below.

All code here was run in a separate copy of `wave-3` at `817d54d`, one task at a time: each task's tests failed first, then passed. **No real Gemini call has been made**, because there is no key yet. Task 5 does that.

## Global Constraints

- Rules first. A sentence the rules understand clearly never reaches the AI and costs nothing.
- Gemini is the fallback, for khata and Bazaar both. Only one AI is in use at a time; Sarvam AI stays until the comparison shows Gemini does at least as well.
- Our own code reads the name, litres, rupees and dates. A number or a grahak's name the person did not say is refused.
- Nothing is saved without the read-back and "haan".
- If the AI is slow (over 6 seconds), down or out of quota, the app says it did not understand, as it does now.
- A named grahak always means the khata, whatever the AI says.
- The key lives only on the server, in `.env`, and is never logged or put in a web address. Real customers need a paid key.
- No push or merge without the owner's yes.

## Decisions made while planning

| Decision | Why | If wrong |
| --- | --- | --- |
| "Doubtful" means one of a short list of words the rules skip: agar, jab tak, lekin, magar, shayad, ya, pata nahi, doosre din, chhod kar, ke alawa. | Tested on today's rules: "Ramesh ko **chhod kar** sabko 1 litre extra" became extra milk for Ramesh, and "mat dena **agar** woh phone kare" lost its condition. | Add or remove a word in `ai-help.js`. |
| A half-understood sentence says aloud: "Dhyan dijiye, poori baat samajh nahi aayi. Sirf itna likha jayega: …" This works with no key too. | The card's warnings are shown but never spoken, and this is a voice app. | One sentence in `actions.js`. |
| "Everyone except Ramesh" is never read as Ramesh. Without a usable AI line the app says it did not understand. | Reading it as Ramesh is the opposite of what was said. | One line in `index.js`. |
| Model `gemini-3.5-flash-lite`, thinking at minimal. | Google's stable low-cost model, and the job is one short line. | One word in `ai.js`. |
| `store: false` on every request. | Otherwise Google keeps each request for up to 55 days on a paid key. | Not worth changing. |
| The daily limit (200) is for each dairy, shared by its khata and Bazaar. | One busy dairy cannot use up another's help. | Set `AI_DAILY_LIMIT`. |
| The screen says "AI" instead of "Sarvam AI", and names the one in use beside the status line. | Either can be on. | Wording only. |

**Cost:** about 2,500 to 3,000 tokens for one sentence, so roughly ₹0.10 at $0.30 per million tokens in and $2.50 out. This is an estimate until Task 5 measures it. The full daily limit would be about ₹20 for one dairy.

## Review Focus

1. **The AI picks a customer nobody named** ("usko teen din rehne dena"). Refused; the person is asked to say it again. Task 2.
2. **A reply cut short** ("Ramu ko 5…" of 500). Treated as no reply at all. Task 1.
3. **A named grahak's sentence turned into a public Bazaar post.** Refused; an unknown person's name leads to the question "khata ya Bazaar?". Task 2.
4. **Two instructions in one sentence** ("…mat dena lekin Pooja ko 2 litre extra"). Only one is written, and the read-back says so. Task 2.
5. **One dairy's customer names reaching another dairy.** The saved replies are kept apart by customer list. Task 1.

## Files

| File | Job |
| --- | --- |
| `server/gemini.js` (new) | One request to Gemini, one line back. |
| `server/ai-help.js` (new) | Which sentences need help, and the checks on the AI's line. |
| `server/ai.js` | Picks Gemini or Sarvam AI; adds the Bazaar's plain forms to the prompt. |
| `server/index.js`, `server/bazaar-voice.js`, `server/actions.js` | Ask for help in the two voice routes; the careful read-back. |
| `scripts/ai-compare.js`, `scripts/ai-sentences.json` (new) | The Gemini and Sarvam AI comparison: 40 sentences, 10 of which must be refused. |
| `web/src/...`, `.env.example`, `docker-compose.yml`, `README.md` | Wording, settings and notes. |

---

### Task 1: Connect Gemini

**Files:**
- Create: `server/gemini.js`
- Modify: `server/ai.js`
- Modify: `server/index.js`
- Test: `test/gemini.test.js`

**Interfaces:**
- Consumes: `createRephraser()` in `server/ai.js`, which already calls a client through `client.chat.completions(request, { timeoutInSeconds })`.
- Produces: `createGemini({ apiKey, fetch? })` with that same surface; `createRephraser({ provider: 'gemini' | 'sarvam', ... })`, whose result also has `.provider` (`'Gemini'` or `'Sarvam AI'`).

- [ ] **Step 1: Write the failing tests**

Create `test/gemini.test.js`:

````js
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
````

- [ ] **Step 2: Run them and see them fail**

Run: `npm test`
Expected: 173 pass, 1 file fails: `Cannot find module '../server/gemini.js'`.

- [ ] **Step 3: Write the code**

Create `server/gemini.js`:

````js
// Google's Gemini, behind the same small surface ai.js already uses for Sarvam AI.
// Plain fetch to the Interactions API: one request and one line of text back need no extra package.
const URL = 'https://generativelanguage.googleapis.com/v1beta/interactions';

export function createGemini({ apiKey, fetch: send = fetch }) {
  async function completions({ model, messages, max_tokens }, { timeoutInSeconds }) {
    const [system, ...turns] = messages;
    const last = turns.pop();
    // The worked examples travel as text: Gemini wants its own signed records for real earlier turns.
    const examples = turns.map((m) => `${m.role === 'user' ? 'Said' : 'Reply'}: ${m.content}`).join('\n');
    const res = await send(URL, {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'x-goog-api-key': apiKey }, // never in the address, which gets logged
      signal: AbortSignal.timeout(timeoutInSeconds * 1000),
      body: JSON.stringify({
        model,
        store: false, // Google keeps every request for up to 55 days unless told not to
        system_instruction: examples ? `${system.content}\n\nSo far:\n${examples}` : system.content,
        input: last.content,
        generation_config: { thinking_level: 'minimal', max_output_tokens: max_tokens + 200 }, // thinking counts towards the limit
      }),
    });
    if (!res.ok) throw Object.assign(new Error('Gemini refused the request'), { statusCode: res.status });
    const out = await res.json();
    // A line cut short could lose the end of an amount or a date.
    if (out.status !== 'completed') throw new Error(`Gemini stopped early: ${out.status}`);
    const content = (out.steps || []).filter((s) => s.type === 'model_output').flatMap((s) => s.content || []).map((c) => c.text || '').join('');
    return { choices: [{ message: { content } }], usage: { prompt_tokens: out.usage?.total_input_tokens, completion_tokens: out.usage?.total_output_tokens } };
  }
  return { chat: { completions } };
}
````

Apply with `git apply`:

````diff
diff --git a/server/ai.js b/server/ai.js
index 48beb33..6c19ebc 100644
--- a/server/ai.js
+++ b/server/ai.js
@@ -1,5 +1,6 @@
-// Optional Sarvam AI backup for sentences the rules do not understand.
+// Optional AI backup for sentences the rules do not understand: Gemini if GEMINI_API_KEY is set,
+// else Sarvam AI if SARVAM_API_KEY is. One of them, never both.
 //
-// Sarvam does not decide anything. It only restates what the person said in the plain Hinglish
+// The AI does not decide anything. It only restates what the person said in the plain Hinglish
 // the rules already understand ("Ramesh ji ke ghar kal koi nahi hoga" → "Ramesh ko kal doodh mat
 // dena"). The rules then read the name, dates and amounts as usual, the family hears the
@@ -8,17 +9,22 @@
 //
 // A question that none of the forms covers ("sabse purana grahak kaun hai?") gets a second call:
-// Sarvam answers it from a short summary of the records. Questions only, never a save, and an
+// the AI answers it from a short summary of the records. Questions only, never a save, and an
 // answer with a number that is not in the records or the question is refused.
 //
-// Without SARVAM_API_KEY this module is off and the app works exactly as before.
+// Without a key this module is off and the app works on its rules.
 import { SarvamAIClient } from 'sarvamai';
+import { createGemini } from './gemini.js';
 import { spokenNumbers } from './parser.js';
 
 // Letters from Indian scripts (Devanagari to Malayalam, U+0900–U+0D7F) in a reply mean it is not Roman Hinglish.
 const NOT_ROMAN = /[\u0900-\u0D7F]/;
-const MODEL = 'sarvam-105b-conversations'; // the dialogue model: no reasoning step, answers in well under a second
+const PROVIDERS = {
+  gemini: { name: 'Gemini', key: 'GEMINI_API_KEY', model: 'gemini-3.5-flash-lite', connect: (apiKey) => createGemini({ apiKey }) },
+  // The dialogue model: no reasoning step, answers in well under a second.
+  sarvam: { name: 'Sarvam AI', key: 'SARVAM_API_KEY', model: 'sarvam-105b-conversations', connect: (apiKey) => new SarvamAIClient({ apiSubscriptionKey: apiKey }) },
+};
 
 // Every form the rules read, one per database action. Each example must parse to its intent with
-// <Naam> filled in (test/ai-forms.test.js checks this), so whatever Sarvam picks, the rules can read it.
+// <Naam> filled in (test/ai-forms.test.js checks this), so whatever the AI picks, the rules can read it.
 export const FORMS = [
   // Delivery: add, change and take back
@@ -61,6 +67,7 @@ export const FORMS = [
 ];
 
+const listed = (forms) => forms.map(([label, , ex]) => `- ${`${label}:`.padEnd(27)}${ex.map((e) => `"${e}"`).join(' | ')}`).join('\n');
 const PATTERNS = `Rewrite into ONE of these forms (Roman Hinglish). <Naam> is the customer's name.
-${FORMS.map(([label, , ex]) => `- ${`${label}:`.padEnd(27)}${ex.map((e) => `"${e}"`).join(' | ')}`).join('\n')}`;
+${listed(FORMS)}`;
 
 const RULES = `You turn what a dairy family member said into one short instruction for their milk-delivery app.
@@ -120,12 +127,14 @@ const digits = (s) => [...String(s).replace(/(\d),(?=\d)/g, '$1').matchAll(/\d+(
 /** Returns null when no key is set, so callers can say "key not set". */
 export function createRephraser({
-  apiKey = process.env.SARVAM_API_KEY,
+  provider = process.env.GEMINI_API_KEY ? 'gemini' : 'sarvam',
+  apiKey = process.env[PROVIDERS[provider].key],
   dailyLimit = Number(process.env.AI_DAILY_LIMIT) || 200,
   timeoutInSeconds = 6,
-  model = MODEL,
+  model = PROVIDERS[provider].model,
   client,
 } = {}) {
   if (!apiKey && !client) return null;
-  const sarvam = client || new SarvamAIClient({ apiSubscriptionKey: apiKey });
+  const { name, connect } = PROVIDERS[provider];
+  const ai = client || connect(apiKey);
   const cache = new Map();
   const usage = { calls: 0, input: 0, output: 0 }; // tokens since start, for the cost estimate
@@ -134,5 +143,5 @@ export function createRephraser({
 
   async function rephrase(text, { customers = [], today }) {
-    const key = text.toLowerCase();
+    const key = `${text.toLowerCase()}\n${customers.map((c) => c.name).join()}`; // the names shape the reply
     if (cache.has(key)) return cache.get(key);
     if (day !== today) { day = today; used = 0; }
@@ -146,5 +155,5 @@ export function createRephraser({
     ];
     const ask = async () => {
-      const res = await sarvam.chat.completions({
+      const res = await ai.chat.completions({
         model,
         temperature: 0, // the same sentence gets the same restatement
@@ -167,5 +176,5 @@ export function createRephraser({
       }
     } catch (e) {
-      console.warn(`Sarvam AI unavailable: ${e?.statusCode || ''} ${e?.message || e}`.trim());
+      console.warn(`${name} unavailable: ${e?.statusCode || ''} ${e?.message || e}`.trim());
       return { status: 'unavailable' }; // not cached: the next try may work
     }
@@ -186,5 +195,5 @@ export function createRephraser({
 
   // A question no form covers, answered from the records. Every number in the answer must be in
-  // the facts or in the question: Sarvam looks things up, it never works out a new figure.
+  // the facts or in the question: the AI looks things up, it never works out a new figure.
   const answers = new Map();
   rephrase.answer = async (text, { facts, today }) => {
@@ -196,5 +205,5 @@ export function createRephraser({
     let line;
     try {
-      const res = await sarvam.chat.completions({
+      const res = await ai.chat.completions({
         model,
         temperature: 0,
@@ -210,5 +219,5 @@ export function createRephraser({
       line = String(res.choices?.[0]?.message?.content || '').replace(/\s+/g, ' ').trim().replace(/^["“']+|["”']+$/g, '').slice(0, 400);
     } catch (e) {
-      console.warn(`Sarvam AI unavailable: ${e?.statusCode || ''} ${e?.message || e}`.trim());
+      console.warn(`${name} unavailable: ${e?.statusCode || ''} ${e?.message || e}`.trim());
       return { status: 'unavailable' };
     }
@@ -225,4 +234,5 @@ export function createRephraser({
   };
 
+  rephrase.provider = name;
   rephrase.model = model;
   rephrase.usage = usage;
diff --git a/server/index.js b/server/index.js
index 468ac7c..d52589d 100644
--- a/server/index.js
+++ b/server/index.js
@@ -81,5 +81,5 @@ export function createApp(db, { rephrase = createRephraser(), demoTools = false,
     today: today(), version: getVersion(db), demoTools,
     business: business(),
-    ai: { enabled: Boolean(rephrase), provider: 'Sarvam AI', model: rephrase?.model ?? null, ...(rephrase?.today?.() || {}) },
+    ai: { enabled: Boolean(rephrase), provider: rephrase?.provider ?? null, model: rephrase?.model ?? null, ...(rephrase?.today?.() || {}) },
   }));
   app.get('/api/version', (_req, res) => res.json({ version: getVersion(db) }));
````

- [ ] **Step 4: Run everything**

Run: `npm test`
Expected: 177 of 177 pass.

- [ ] **Step 5: Commit**

```bash
git add server/gemini.js test/gemini.test.js server/ai.js server/index.js
git commit -m "Connect Gemini as the optional AI backup"
```

### Task 2: Unknown and doubtful khata sentences

**Files:**
- Create: `server/ai-help.js`
- Modify: `server/actions.js`
- Modify: `server/ai.js`
- Modify: `server/index.js`
- Test: `test/ai-help.test.js`
- Test: `test/voice-router.test.js`

**Interfaces:**
- Consumes: `createRephraser()` from Task 1; `namedIn`, `someone`, `parseBazaar` from `voice-router.js`.
- Produces: `isDoubtful(text)`, `isException(text)`, `needsAi(text, cmd)`, `askAi(text, { rephrase, customers, openPosts?, today, now })` returning `{ book: 'khata' | 'bazaar', command }` or `{ status }`; `BAZAAR_FORMS` in `ai.js`; `CAUTION` in `actions.js`. `command.unsure` makes the read-back careful.

- [ ] **Step 1: Write the failing tests**

Create `test/ai-help.test.js`:

````js
import assert from 'node:assert/strict';
import { once } from 'node:events';
import test from 'node:test';
import { createApp } from '../server/index.js';
import { openDb } from '../server/db.js';
import { seedDemo } from '../server/seed.js';
import { askAi, isDoubtful, isException } from '../server/ai-help.js';
import { BAZAAR_FORMS } from '../server/ai.js';
import { parseBazaar } from '../server/voice-router.js';

const customers = ['Ramesh Gupta', 'Amit Sharma', 'Ramu'].map((name, i) => ({ id: i + 1, name }));
const now = Date.parse('2026-12-14T04:30:00Z');
const says = (line) => async () => (line ? { text: line } : { status: 'not-understood' });
const help = (text, line) => askAi(text, { rephrase: says(line), customers, today: '2026-12-14', now });

test('every Bazaar line the AI may give back is one the rules read as the right action', () => {
  for (const [label, intent, examples] of BAZAAR_FORMS) {
    for (const e of examples) assert.equal(parseBazaar(e, { customers, now })?.intent, intent, `${label}: "${e}"`);
  }
});

test('words that turn a sentence round are noticed, in both scripts', () => {
  for (const t of ['Ramesh ko kal doodh mat dena agar woh phone kare', 'रमेश को कल दूध मत देना अगर वो फोन करे', 'Ramesh ko kal mat dena lekin Amit ko 2 litre dena',
    'Ramesh ko har doosre din doodh dena', 'Ramesh ne 500 diye the ya 600', 'Ramesh ko kal shayad doodh nahi chahiye', 'jab tak bolu nahi tab tak Ramesh ko mat dena']) assert.ok(isDoubtful(t), t);
  for (const t of ['Ramesh ko chhod kar sabko kal 1 litre extra dena', 'रमेश को छोड़कर सबको कल 1 लीटर एक्स्ट्रा देना', 'Ramesh ke alawa sabko']) assert.ok(isException(t), t);
  for (const t of ['Ramesh ko kal doodh mat dena', 'Ramesh ne 500 diye', 'Gupta ji shahar chhod ke chale gaye', 'Bazaar chhod do', '20 litre doodh bechna hai']) assert.ok(!isDoubtful(t), t);
});

test('the AI may tidy a name but never choose one', async () => {
  assert.equal((await help('Ramu bhaiya shaadi mein ja rahe, teen din rehne dena', 'Ramu ko agle 3 din doodh mat dena')).command.customer.name, 'Ramu');
  assert.deepEqual(await help('usko teen din rehne dena', 'Ramesh ko agle 3 din doodh mat dena'), { status: 'not-understood' });
  assert.equal((await help('रमेशला उद्या दूध नको', 'Ramesh ko kal doodh mat dena')).command.customer.name, 'Ramesh Gupta');
  assert.equal((await help('রমেশকে কাল দুধ দিও না', 'Ramesh ko kal doodh mat dena')).command.customer.name, 'Ramesh Gupta');
});

test('a Bazaar line is refused for a named grahak, and asked about for a stranger', async () => {
  assert.equal((await help('20 litre ka maal shaam tak nikalna hai', '20 litre doodh bechna hai shaam tak')).book, 'bazaar');
  assert.deepEqual(await help('Ramesh ko 20 litre ka maal nikalna hai', '20 litre doodh bechna hai'), { status: 'not-understood' });
  const asked = (await help('Harish ko 20 litre ka maal nikalna hai', '20 litre doodh bechna hai')).command;
  assert.equal(asked.intent, 'bazaar_which');
  assert.equal(asked.then.ml, 20000);
});

test('a figure the AI left out makes the read-back careful', async () => {
  assert.equal((await help('Ramesh 500 de gaya hai aur 2 litre kal badhana', 'Ramesh ne 500 diye')).command.unsure, true);
  assert.equal((await help('Ramesh 500 pakda ke gaya', 'Ramesh ne 500 diye')).command.unsure, undefined);
});

async function dairy(t, rephrase) {
  const db = openDb(':memory:');
  const before = process.env.DEMO_TODAY;
  process.env.DEMO_TODAY = '2026-11-28';
  seedDemo(db, '2026-11-28');
  const server = createApp(db, { rephrase }).listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(async () => { await server[Symbol.asyncDispose](); db.close(); if (before === undefined) delete process.env.DEMO_TODAY; else process.env.DEMO_TODAY = before; });
  return async (path, body) => (await fetch(`http://127.0.0.1:${server.address().port}${path}`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) })).json();
}

test('a half-understood sentence says so aloud before "haan", with or without the AI', async (t) => {
  for (const rephrase of [null, says(null)]) {
    const post = await dairy(t, rephrase);
    const card = await post('/api/parse', { text: 'Ramesh ko kal doodh mat dena agar woh phone kare' });
    assert.equal(card.ready, true);
    assert.match(card.readback, /^Dhyan dijiye, poori baat samajh nahi aayi\. Sirf itna likha jayega: .*Ramesh/);
    assert.equal((await post('/api/parse', { text: 'Ramesh ko chhod kar sabko kal 1 litre extra dena' })).command.intent, 'unknown', 'never Ramesh, the one person left out');
    const plain = await post('/api/parse', { text: 'Ramesh ko kal doodh mat dena' });
    assert.doesNotMatch(plain.readback, /Dhyan dijiye/);
  }
});

test('a doubtful sentence is read from the AI’s line, and still saved only once and with the caution', async (t) => {
  const post = await dairy(t, says('Ramesh ko kal doodh mat dena'));
  const card = await post('/api/parse', { text: 'Ramesh ko kal doodh mat dena lekin Pooja ko 2 litre extra dena' });
  assert.equal(card.command.intent, 'skip');
  assert.match(card.readback, /Sirf itna likha jayega/);
  assert.equal((await post('/api/commit', { command: card.command })).ok, true);
});

test('the open demo sends a Bazaar line to the login, not to the khata', async (t) => {
  const post = await dairy(t, says('20 litre doodh bechna hai shaam tak'));
  assert.equal((await post('/api/parse', { text: '20 litre ka maal nikalna hai shaam tak' })).readback, 'Bazaar ke liye login kijiye.');
});
````

Apply with `git apply`:

````diff
diff --git a/test/voice-router.test.js b/test/voice-router.test.js
index ca2d73e..9cf7ebc 100644
--- a/test/voice-router.test.js
+++ b/test/voice-router.test.js
@@ -70,5 +70,5 @@ test('a named grahak, money without milk, totals and regular needs stay in the k
 test('every sentence already in the khata tests still goes to the khata, even for an empty khata', () => {
   let checked = 0;
-  for (const file of readdirSync(import.meta.dirname).filter((f) => f.endsWith('.js') && !/^(?:bazaar|voice-router)/.test(f))) {
+  for (const file of readdirSync(import.meta.dirname).filter((f) => f.endsWith('.js') && !/^(?:ai-help|bazaar|voice-router)/.test(f))) {
     for (const [, a, b, c] of readFileSync(new URL(file, import.meta.url), 'utf8').matchAll(/'([^'\n]{6,})'|"([^"\n]{6,})"|`([^`\n]{6,})`/g)) {
       checked += 1;
````

- [ ] **Step 2: Run them and see them fail**

Run: `npm test`
Expected: 177 pass, 1 file fails: `Cannot find module '../server/ai-help.js'`.

- [ ] **Step 3: Write the code**

Create `server/ai-help.js`:

````js
import { normalise, parseCommand, spokenNumbers } from './parser.js';
import { namedIn, parseBazaar, someone } from './voice-router.js';

// Words that turn a sentence round or split it in two. The rules skip them, so a sentence that has one
// can be read confidently and wrongly: "Ramesh ko kal mat dena agar woh phone kare".
const TURN = /\b(?:agar|yadi|jab tak|lekin|magar|sayad|ya|pata nahin?|dusa?re din)\b/;
// "Ramesh ko chhod kar sabko" means everyone but Ramesh. Not "shahar chhod kar chale gaye".
const EXCEPT = /\b(?:cho(?:d|r) ?a?(?:kar|ke)|ke alava|siva|sivai)\b(?! (?:cal|ga[iy]|ja))/;
const spelt = (text) => normalise(text).sk.join(' ');

export const isException = (text) => EXCEPT.test(spelt(text));
export const isDoubtful = (text) => TURN.test(spelt(text)) || isException(text);

// The rules did not understand it, could not tell whose it is, or may have misread it.
export const needsAi = (text, cmd) => isDoubtful(text) || cmd.intent === 'unknown' || (cmd.missing.includes('customer') && !cmd.candidates?.length);

const OTHER_SCRIPT = /[\u0980-\u0D7F]/; // Bengali to Malayalam: names there cannot be compared with Roman ones
// Marathi joins the ending to the name: "रमेशला" is Ramesh ko.
const saysName = (sk, person) => Boolean(namedIn(sk, [person]).customer)
  || normalise(person.name).sk.some((part) => part.length >= 4 && sk.some((w) => w.startsWith(part)));
const figures = (text) => normalise(text).sk.filter((w) => /^\d+(?:\.\d+)?$/.test(w)).map(Number);

// Asks the AI to restate a sentence, then reads that line with the same rules as everything else.
// Returns { book: 'khata' | 'bazaar', command } or { status }: off, unavailable, question or not-understood.
export async function askAi(text, { rephrase, customers, openPosts = [], today, now }) {
  if (!rephrase) return { status: 'off' };
  const r = await rephrase(text, { customers, today });
  if (!r.text) return { status: r.status };
  const line = r.text;
  const { sk } = normalise(text);
  const heard = namedIn(sk, customers);
  const lost = figures(text).some((n) => !spokenNumbers(line).has(n)); // a figure was said that the line left out
  const keep = (cmd) => ({ ...cmd, text, aiText: line, ...((lost || isDoubtful(text)) && { unsure: true }) });

  const bazaar = parseBazaar(line, { customers, openPosts, now });
  if (bazaar) {
    if (heard.customer || heard.candidates.length) return { status: 'not-understood' }; // a named grahak is always the khata
    const then = keep(bazaar);
    if (someone(sk) && bazaar.intent !== 'bazaar_which') return { book: 'bazaar', command: { text, intent: 'bazaar_which', customer: null, candidates: [], missing: [], past: null, then } };
    return { book: 'bazaar', command: then };
  }
  const khata = parseCommand(line, { customers, today });
  if (khata.intent === 'unknown') return { status: 'not-understood' };
  // The AI may tidy a name, never choose one: "usko" is not Ramesh.
  if (khata.customer && !OTHER_SCRIPT.test(text) && !saysName(sk, khata.customer)) return { status: 'not-understood' };
  return { book: 'khata', command: keep(khata) };
}
````

Apply with `git apply`:

````diff
diff --git a/server/actions.js b/server/actions.js
index 8a5a6d7..9e80404 100644
--- a/server/actions.js
+++ b/server/actions.js
@@ -388,4 +388,6 @@ function checks(db, cmd, today) {
 const READ_ONLY = new Set(['bill', 'bill_all', 'query_pending', 'query_delivery', 'query_customer', 'query_customers', 'query_list', 'ask_ai']);
 
+export const CAUTION = 'Dhyan dijiye, poori baat samajh nahi aayi. Sirf itna likha jayega: ';
+
 export function preview(db, cmd, customers, today, opts = {}) {
   cmd = resolve(db, cmd, today, opts);
@@ -426,5 +428,7 @@ export function preview(db, cmd, customers, today, opts = {}) {
   }
   const { warnings, conflicts } = ready ? checks(db, cmd, today) : { warnings: [], conflicts: [] };
-  return { command: cmd, readback: readback(cmd), questions: qs, ready, warnings, conflicts, readOnly: READ_ONLY.has(cmd.intent) };
+  // Spoken, not only shown: the person may not be looking at the screen.
+  const caution = cmd.unsure && ready && !READ_ONLY.has(cmd.intent) ? CAUTION : '';
+  return { command: cmd, readback: caution + readback(cmd), questions: qs, ready, warnings, conflicts, readOnly: READ_ONLY.has(cmd.intent) };
 }
 
@@ -721,6 +725,6 @@ export function commit(db, cmd, actor, { force = false, today }) {
   const insPayment = db.prepare('INSERT INTO payments (customer_id, date, amount, mode, reference, source_text, recorded_by) VALUES (?,?,?,?,?,?,?)');
   const cid = cmd.customer?.id;
-  // The family log shows what was said and, when Sarvam AI restated it, what it was read as.
-  const src = cmd.text ? (cmd.aiText ? `${cmd.text} (Sarvam AI: ${cmd.aiText})` : cmd.text) : null;
+  // The family log shows what was said and, when the AI restated it, what it was read as.
+  const src = cmd.text ? (cmd.aiText ? `${cmd.text} (AI: ${cmd.aiText})` : cmd.text) : null;
   const note = readback(cmd);
   // What this save created (an undo cancels them) and what it cancelled (an undo brings them back).
@@ -1122,5 +1126,5 @@ export function customersReadback(rep, { slot = null, filter = null, names = fal
 }
 
-// Everything Sarvam AI may use to answer a question no form covers, as plain labelled lines. Its answer
+// Everything the AI may use to answer a question no form covers, as plain labelled lines. Its answer
 // may only use numbers from here (or from the question): it looks things up, it never works out a figure.
 // Phone numbers are left out: they are not needed to answer, and stay on this server.
diff --git a/server/ai.js b/server/ai.js
index 6c19ebc..474a06f 100644
--- a/server/ai.js
+++ b/server/ai.js
@@ -67,7 +67,21 @@ export const FORMS = [
 ];
 
+// The Bazaar: this dairy or shop trading milk with other shops. Each example must be read by parseBazaar.
+export const BAZAAR_FORMS = [
+  ['Shop has milk to sell', 'bazaar_post', ['20 litre doodh bechna hai kal subah 8 baje tak', '10 litre gaay ka doodh bechna hai 60 rupaye litre']],
+  ['Shop wants to buy milk', 'bazaar_post', ['10 litre doodh kharidna hai aaj shaam tak']],
+  ['Who is selling / buying', 'bazaar_find', ['Doodh kaun bech raha hai?', 'Doodh kaun kharidega?']],
+  ['Shop sold / bought some', 'bazaar_pickup', ['Bazaar mein 10 litre doodh bik gaya', 'Bazaar se 10 litre doodh kharid liya']],
+  ['Left in the post', 'bazaar_balance', ['Bazaar mein kitna doodh bacha hai?']],
+  ['Hide, show, close a post', 'bazaar_hold', ['Post rok do', 'Post phir se chalu karo', 'Post band kar do']],
+  ['Change a post', 'bazaar_edit', ['Post 30 litre kar do', 'Post ka rate 62 kar do']],
+  ['Take back a Bazaar entry', 'bazaar_undo', ['Bazaar wali entry wapas lo']],
+];
+
 const listed = (forms) => forms.map(([label, , ex]) => `- ${`${label}:`.padEnd(27)}${ex.map((e) => `"${e}"`).join(' | ')}`).join('\n');
 const PATTERNS = `Rewrite into ONE of these forms (Roman Hinglish). <Naam> is the customer's name.
-${listed(FORMS)}`;
+${listed(FORMS)}
+Forms for this shop trading milk with OTHER SHOPS. Never use one when a customer's name was said:
+${listed(BAZAAR_FORMS)}`;
 
 const RULES = `You turn what a dairy family member said into one short instruction for their milk-delivery app.
@@ -88,4 +102,7 @@ Rules:
 - Use the customer's name as said, without ji, bhaiya, didi, aunty, sahab; if it clearly means one of the known customers, use that name.
 - Only the first instruction if there are several.
+- Milk this shop has left over, must get rid of, or is short of, with no customer named, is for the Bazaar forms.
+- A condition (agar, jab tak), a maybe (shayad), a choice between two things, every other day, or "everyone except" fits none of the forms: reply exactly: UNKNOWN
+- Never pick a customer for "usko", "unko" or "woh": leave the name out.
 - Some other question about this dairy's own customers, milk or money that none of the forms fits (oldest customer, who has the highest rate, who paid by UPI...): reply exactly: QUESTION
 - If it is not about milk delivery, customers, payments, bills or fixing an entry, or you are unsure, reply exactly: UNKNOWN
@@ -110,4 +127,7 @@ const EXAMPLES = [
   ['Sabse purana grahak kaun hai?', 'QUESTION'],
   ['Kis kis ka rate 60 se zyada hai?', 'QUESTION'],
+  ['20 litre ka maal shaam tak nikalna hai', '20 litre doodh bechna hai shaam tak'],
+  ['Halwai ka order aaya hai, 30 litre doodh kam pad raha hai', '30 litre doodh kharidna hai'],
+  ['Ramesh ko tabhi dena agar woh phone kare', 'UNKNOWN'],
   ['Suresh ji ko kal se double doodh chahiye', 'UNKNOWN'],
   ['आज मौसम अच्छा है', 'UNKNOWN'],
diff --git a/server/index.js b/server/index.js
index d52589d..da40d7a 100644
--- a/server/index.js
+++ b/server/index.js
@@ -22,4 +22,5 @@ import { receiptData, encodeReceipt, decodeReceipt, receiptPdf, receiptFileName
 import { seedDemo } from './seed.js';
 import { createRephraser } from './ai.js';
+import { askAi, isDoubtful, isException, needsAi } from './ai-help.js';
 import { finalizeBill } from './final-bill.js';
 import { saveOnce } from './save-once.js';
@@ -91,26 +92,27 @@ export function createApp(db, { rephrase = createRephraser(), demoTools = false,
     if (!text) return res.status(400).json({ error: 'Kuch boliye.' });
     const customers = customersLite();
-    if (!privateMember && parseBazaar(text, { customers, now: Date.now() })) {
-      return res.json({ command: { text, intent: 'bazaar_info', missing: [], customer: null }, readback: 'Bazaar ke liye login kijiye.',
+    const bazaarNeedsLogin = () => res.json({ command: { text, intent: 'bazaar_info', missing: [], customer: null }, readback: 'Bazaar ke liye login kijiye.',
         questions: [], ready: false, readOnly: true, warnings: [], conflicts: [] });
-    }
+    if (!privateMember && parseBazaar(text, { customers, now: Date.now() })) return bazaarNeedsLogin();
     let cmd = parseCommand(text, { customers, today: today() });
-    // Not understood by the rules, or they could not tell which customer it is about: ask Sarvam AI
-    // (if a key is set) to restate it in plain Hinglish, then read that with the same rules. Sarvam's
-    // reading is used only when it leaves fewer questions. The person's own words stay as the source.
+    // Not understood, no clear customer, or a word the rules skip ("agar", "lekin"): ask the AI, if a key
+    // is set, to restate it. Its reading is used when it leaves fewer questions, or when ours is doubtful.
+    // The person's own words stay as the source.
     let aiStatus = null;
     const gaps = (c) => (c.intent === 'unknown' ? Infinity : c.missing.length);
-    const unsure = cmd.intent === 'unknown' || (cmd.missing.includes('customer') && !cmd.candidates?.length);
-    if (unsure) {
-      const r = rephrase ? await rephrase(text, { customers, today: today() }) : { status: 'off' };
-      const again = r.text && !r.status ? parseCommand(r.text, { customers, today: today() }) : null;
-      if (again && gaps(again) < gaps(cmd)) cmd = { ...again, text, aiText: r.text };
-      else if (r.status === 'question' && rephrase.answer) {
-        // A question no form covers ("sabse purana grahak kaun hai?"): Sarvam answers it from the
-        // records, and every number in the answer must be one the records (or the question) hold.
+    if (needsAi(text, cmd)) {
+      const doubtful = isDoubtful(text);
+      if (isException(text)) cmd = { ...cmd, intent: 'unknown', missing: [] }; // "Ramesh ko chhod kar sabko": never Ramesh
+      else if (doubtful) cmd.unsure = true;
+      const ai = await askAi(text, { rephrase, customers, today: today(), now: Date.now() });
+      if (ai.book === 'bazaar' && !privateMember) return bazaarNeedsLogin();
+      if (ai.book === 'khata' && (doubtful || gaps(ai.command) < gaps(cmd))) cmd = ai.command;
+      else if (ai.status === 'question' && rephrase.answer) {
+        // A question no form covers ("sabse purana grahak kaun hai?"): answered from the records,
+        // and every number in the answer must be one the records (or the question) hold.
         const a = await rephrase.answer(text, { facts: businessFacts(db, today()), today: today() });
         if (a.text) cmd = { text, intent: 'ask_ai', missing: [], customer: null, candidates: [], answer: a.text };
         else if (cmd.intent === 'unknown') aiStatus = a.status || 'not-understood';
-      } else if (cmd.intent === 'unknown') aiStatus = r.status === 'question' ? 'not-understood' : r.status || 'not-understood';
+      } else if (cmd.intent === 'unknown') aiStatus = ai.status === 'question' ? 'not-understood' : ai.status || 'not-understood';
     }
     cmd.operationId = randomUUID(); // kept through every question, so this draft can be saved only once
````

- [ ] **Step 4: Run everything**

Run: `npm test`
Expected: 185 of 185 pass.

- [ ] **Step 5: Commit**

```bash
git add server/ai-help.js test/ai-help.test.js server/actions.js server/ai.js server/index.js test/voice-router.test.js
git commit -m "Ask the AI about sentences the rules may misread, and say so aloud"
```

### Task 3: Unusual Bazaar sentences

**Files:**
- Modify: `server/bazaar-voice.js`
- Modify: `server/index.js`
- Test: `test/bazaar-voice.test.js`

**Interfaces:**
- Consumes: `askAi`, `needsAi`, `isDoubtful`, `CAUTION` from Task 2.
- Produces: `createBazaarVoice({ ..., aiFor })`, where `aiFor(db)` gives that dairy's rephraser or `null`; `req.ai`, the answer already received, so the khata does not ask twice.

- [ ] **Step 1: Write the failing tests**

Apply with `git apply`:

````diff
diff --git a/test/bazaar-voice.test.js b/test/bazaar-voice.test.js
index 2aadd8e..bc53f88 100644
--- a/test/bazaar-voice.test.js
+++ b/test/bazaar-voice.test.js
@@ -12,5 +12,5 @@ const start = Date.parse('2026-12-14T04:30:00Z'); // Monday, 10 in the morning i
 const phones = { asha: '+919876543210', bina: '+919876543211', chetan: '+919876543212', suresh: '+919876543213', dev: '+919876543214', esha: '+919876543215' };
 
-async function setup(t, { joined = true } = {}) {
+async function setup(t, { joined = true, rephrase = null } = {}) {
   const previous = process.env.DEMO_TODAY;
   process.env.DEMO_TODAY = '2026-12-14';
@@ -23,5 +23,5 @@ async function setup(t, { joined = true } = {}) {
   const bazaar = createBazaarStore(market, { now });
   const app = createPrivateApp({
-    identityStore, bazaar, now, rephrase: null, secureCookies: false, phoneVerifier: {},
+    identityStore, bazaar, now, rephrase, secureCookies: false, phoneVerifier: {},
     resolveDairy(id) { if (!books.has(id)) books.set(id, openDb(':memory:')); return books.get(id); },
   });
@@ -444,2 +444,41 @@ test('leaving withdraws the number even if an old post comes back', async (t) =>
   assert.match((await bina.say('doodh dhoondo')).questions[0].question, /nahi mila/);
 });
+
+/* ---- Sentences the rules do not know, with a stand-in for the AI ---- */
+
+const lines = (table, asked = []) => async (text) => { asked.push(text); return table[text] ? { text: table[text] } : { status: 'not-understood' }; };
+
+test('an unusual Bazaar sentence is restated, read back, and saved only after "haan"', async (t) => {
+  const asked = [];
+  const { asha, bazaar } = await setup(t, { rephrase: lines({ '20 litre ka maal nikalna hai shaam 6 baje tak': '20 litre doodh bechna hai shaam 6 baje tak' }, asked) });
+  const card = await asha.say('20 litre ka maal nikalna hai shaam 6 baje tak');
+  assert.equal(card.command.aiText, '20 litre doodh bechna hai shaam 6 baje tak');
+  assert.match(card.readback, /^Bazaar mein: 20 litre doodh bechna hai/);
+  assert.equal(bazaar.ownPosts(asha.member).length, 0);
+  assert.equal((await asha.yes()).ok, true);
+  assert.equal(bazaar.ownPosts(asha.member).length, 1);
+  await asha.fresh('10 litre doodh bechna hai shaam 6 baje tak');
+  assert.equal(asked.length, 1, 'a sentence the rules know costs nothing');
+});
+
+test('the AI is asked once for a sentence, even when it ends up with the khata', async (t) => {
+  const asked = [];
+  const { asha } = await setup(t, { rephrase: lines({}, asked) });
+  const card = await asha.say('aaj mausam accha hai');
+  assert.equal(card.command.intent, 'unknown');
+  assert.equal(card.aiStatus, 'not-understood');
+  assert.equal(asked.length, 1);
+});
+
+test('a new, unusual sentence in the middle of a question also reaches the AI', async (t) => {
+  const { asha } = await setup(t, { rephrase: lines({ 'aaj mere yahan doodh kam pad gaya hai': 'doodh kharidna hai' }) });
+  assert.equal((await asha.say('doodh bechna hai')).questions[0].field, 'ml');
+  const card = await asha.say('aaj mere yahan doodh kam pad gaya hai');
+  assert.equal(card.command.direction, 'buy');
+});
+
+test('a Bazaar sentence with "agar" warns aloud that the condition is not kept', async (t) => {
+  const { asha } = await setup(t);
+  const card = await asha.say('agar baarish ho to 20 litre doodh bechna hai kal subah 8 baje tak');
+  assert.match(card.readback, /^Dhyan dijiye, .*Sirf itna likha jayega: Bazaar mein: 20 litre/);
+});
````

- [ ] **Step 2: Run them and see them fail**

Run: `npm test`
Expected: 186 pass, 3 fail: the unusual sentence, the one in the middle of a question, and "agar".

- [ ] **Step 3: Write the code**

Apply with `git apply`:

````diff
diff --git a/server/bazaar-voice.js b/server/bazaar-voice.js
index 847dde4..cd62d4f 100644
--- a/server/bazaar-voice.js
+++ b/server/bazaar-voice.js
@@ -3,5 +3,7 @@ import { readFileSync } from 'node:fs';
 import express from 'express';
 import { BazaarError, kmBetween } from './bazaar.js';
-import { lastSave } from './actions.js';
+import { CAUTION, lastSave } from './actions.js';
+import { askAi, isDoubtful, needsAi } from './ai-help.js';
+import { todayIST } from './dates.js';
 import { parseFamily } from './family-voice.js';
 import { normalise, parseCommand, transliterate } from './parser.js';
@@ -67,5 +69,5 @@ function placeFrom(value, spoken) {
 // Runs before the family and khata voice routes, and passes on everything that is not for the Bazaar.
 // mayTrade is the one place a paid plan will be checked: posting, and seeing a number.
-export function createBazaarVoice({ store, identityStore, draftProofs, resolveDairy, now = Date.now, mayTrade = () => true }) {
+export function createBazaarVoice({ store, identityStore, draftProofs, resolveDairy, now = Date.now, mayTrade = () => true, aiFor = () => null }) {
   const router = express.Router();
   const ownPosts = (member, test = () => true) => store.ownPosts(member).filter(test);
@@ -247,5 +249,6 @@ export function createBazaarVoice({ store, identityStore, draftProofs, resolveDa
     const cmd = { ...command, missing: [] };
     if (!OPEN_TO_ALL.has(cmd.intent) && store.suspended(member)) return tell(cmd, 'Aapka Bazaar abhi band hai. Khata chalta rahega.');
-    return steps[cmd.intent](cmd, member);
+    const shown = steps[cmd.intent](cmd, member);
+    return cmd.unsure && shown.ready ? { ...shown, readback: CAUTION + shown.readback } : shown;
   }
   const closing = (cmd, say) => tell({ ...cmd, intent: 'bazaar_info', missing: [], say }, say);
@@ -439,8 +442,24 @@ export function createBazaarVoice({ store, identityStore, draftProofs, resolveDa
   };
 
+  // A new sentence: the Bazaar's, or on to the khata. Only one the rules cannot read goes to the AI.
+  async function begin(req, res, next, text) {
+    const { member } = req;
+    let command = understand(req, text);
+    if (text && !parseFamily(text) && (!command || isDoubtful(text))) {
+      const db = resolveDairy(member.businessId);
+      const customers = db.prepare('SELECT id, name, phone FROM customers WHERE active=1 ORDER BY name').all();
+      const today = todayIST();
+      if (command || needsAi(text, parseCommand(text, { customers, today }))) {
+        req.ai = await askAi(text, { rephrase: aiFor(db), customers, openPosts: ownPosts(member), today, now: now() });
+        if (req.ai.book === 'bazaar') command = { ...req.ai.command, operationId: randomUUID() };
+        else if (command) command.unsure = true;
+      }
+    }
+    if (!command) return toKhata(req, text, next);
+    res.json(signed(req, preview(command, member)));
+  }
+
   router.post('/api/parse', (req, res, next) => {
-    const command = understand(req, String(req.body?.text || '').trim().slice(0, 500));
-    if (!command) return next('router');
-    res.json(signed(req, preview(command, req.member)));
+    begin(req, res, next, String(req.body?.text || '').trim().slice(0, 500)).catch(next);
   });
 
@@ -450,8 +469,5 @@ export function createBazaarVoice({ store, identityStore, draftProofs, resolveDa
     if (!cmd.missing.includes(field)) return res.json(signed(req, preview(cmd, member)));
     const text = String(spoken ?? value ?? '').trim().slice(0, 500);
-    const startOver = () => {
-      const command = understand(req, text);
-      return command ? res.json(signed(req, preview(command, member))) : toKhata(req, text, next);
-    };
+    const startOver = () => begin(req, res, next, text).catch(next);
     if (spoken != null && isNewInstruction(cmd, field, text, member)) return startOver();
     let shown = null;
diff --git a/server/index.js b/server/index.js
index da40d7a..d551af1 100644
--- a/server/index.js
+++ b/server/index.js
@@ -105,5 +105,5 @@ export function createApp(db, { rephrase = createRephraser(), demoTools = false,
       if (isException(text)) cmd = { ...cmd, intent: 'unknown', missing: [] }; // "Ramesh ko chhod kar sabko": never Ramesh
       else if (doubtful) cmd.unsure = true;
-      const ai = await askAi(text, { rephrase, customers, today: today(), now: Date.now() });
+      const ai = req.ai ?? await askAi(text, { rephrase, customers, today: today(), now: Date.now() }); // the Bazaar may have asked already
       if (ai.book === 'bazaar' && !privateMember) return bazaarNeedsLogin();
       if (ai.book === 'khata' && (doubtful || gaps(ai.command) < gaps(cmd))) cmd = ai.command;
@@ -493,6 +493,13 @@ export function createPrivateApp({ identityStore, resolveDairy, phoneVerifier, r
   app.use('/api', createSessionRouter({identityStore, phoneVerifier, secureCookies, now}));
   const applications = new WeakMap();
+  // One helper for each dairy: its own daily limit, shared by its khata and its Bazaar.
+  const helpers = new WeakMap();
+  const aiFor = (db) => {
+    if (rephrase !== undefined) return rephrase;
+    if (!helpers.has(db)) helpers.set(db, createRephraser());
+    return helpers.get(db);
+  };
   const draftProofs = createDraftProofs();
-  if (bazaar) app.use(createBazaarVoice({ store: bazaar, identityStore, draftProofs, resolveDairy, now }));
+  if (bazaar) app.use(createBazaarVoice({ store: bazaar, identityStore, draftProofs, resolveDairy, now, aiFor }));
   app.use(createFamilyVoice({ identityStore, draftProofs, resolveDairy }));
   app.use((req, res, next) => {
@@ -503,5 +510,5 @@ export function createPrivateApp({ identityStore, resolveDairy, phoneVerifier, r
       dairy = express();
       if (receiptShares) dairy.use(receiptShares.router({db,member:req.member}));
-      dairy.use(createApp(db, {privateMember:req.member, draftProofs, rephrase}));
+      dairy.use(createApp(db, {privateMember:req.member, draftProofs, rephrase:aiFor(db)}));
       applications.set(db, dairy);
     }
````

- [ ] **Step 4: Run everything**

Run: `npm test`
Expected: 189 of 189 pass.

- [ ] **Step 5: Commit**

```bash
git add server/bazaar-voice.js server/index.js test/bazaar-voice.test.js
git commit -m "Understand unusual Bazaar sentences with the AI backup"
```

### Task 4: Comparison, settings and wording

**Files:**
- Create: `scripts/ai-compare.js`
- Create: `scripts/ai-sentences.json`
- Modify: `.env.example`
- Modify: `README.md`
- Modify: `docker-compose.yml`
- Modify: `package.json`
- Modify: `web/src/components/Understood.tsx`
- Modify: `web/src/lib/types.ts`
- Modify: `web/src/lib/yesno.ts`
- Modify: `web/src/screens/Log.tsx`
- Modify: `web/src/screens/Speak.tsx`
- Test: `test/ai-compare.test.js`

**Interfaces:**
- Consumes: `askAi` from Task 2, `createRephraser({ provider })` from Task 1.
- Produces: `npm run ai:compare`; `compare(rephrase, { say?, sentences? })` and `mark(want, out)` for the test.

- [ ] **Step 1: Write the failing tests**

Create `test/ai-compare.test.js`:

````js
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { compare, mark } from '../scripts/ai-compare.js';

const sentences = JSON.parse(readFileSync(new URL('../scripts/ai-sentences.json', import.meta.url), 'utf8'));
const run = (answer) => compare(Object.assign(answer, { provider: 'Test', model: 'none', usage: { input: 0, output: 0 } }), { say() {} });

test('the comparison counts right, asked again and wrong separately', async () => {
  const refuse = await run(async () => ({ status: 'not-understood' }));
  const impossible = sentences.filter((s) => !s.want).length;
  assert.deepEqual(refuse, { right: impossible, asked: sentences.length - impossible, wrong: 0, failed: 0 });
  assert.equal((await run(async () => ({ status: 'unavailable' }))).failed, sentences.length);
  const khata = { intent: 'payment', customer: { name: 'Amit Sharma' }, amount: 500 };
  const want = { intent: 'payment', customer: 'Amit Sharma', amount: 500 };
  assert.equal(mark(want, { command: khata }), 'right');
  assert.equal(mark(want, { command: { ...khata, amount: 600 } }), 'wrong');
  assert.equal(mark(want, { command: { ...khata, customer: null } }), 'asked');
  assert.equal(mark(null, { command: khata }), 'wrong');
});
````

- [ ] **Step 2: Run them and see them fail**

Run: `npm test`
Expected: 189 pass, 1 file fails: `Cannot find module '../scripts/ai-compare.js'`.

- [ ] **Step 3: Write the code**

Create `scripts/ai-compare.js`:

````js
// Runs the same unusual sentences through each AI whose key is set, and counts right, asked again and wrong.
// Run: npm run ai:compare   (reads GEMINI_API_KEY and SARVAM_API_KEY from .env; keys are never printed)
// The customers are invented. Put no real customer's name in ai-sentences.json.
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { askAi } from '../server/ai-help.js';
import { createRephraser } from '../server/ai.js';

const SENTENCES = JSON.parse(readFileSync(new URL('./ai-sentences.json', import.meta.url), 'utf8'));
const customers = ['Ramesh Gupta', 'Amit Sharma', 'Pooja Verma', 'Suresh Negi', 'Kavita Rawat', 'Ramu'].map((name, i) => ({ id: i + 1, name }));

// 'right', 'asked' (not understood: the person says it again) or 'wrong' (a read-back they must catch).
export function mark(want, out) {
  if (out.status === 'unavailable') return 'failed';
  if (!out.command) return want ? 'asked' : 'right';
  if (!want) return 'wrong';
  const cmd = out.command.intent === 'bazaar_which' ? out.command.then : out.command;
  const got = { ...cmd, customer: cmd.customer?.name };
  if (got.intent === want.intent && Object.entries(want).every(([k, v]) => JSON.stringify(got[k]) === JSON.stringify(v))) return 'right';
  return got.intent === want.intent && !got.customer && want.customer ? 'asked' : 'wrong';
}

export async function compare(rephrase, { say = console.log, sentences = SENTENCES } = {}) {
  const count = { right: 0, asked: 0, wrong: 0, failed: 0 };
  const times = [];
  for (const { say: text, want } of sentences) {
    const started = Date.now();
    const out = await askAi(text, { rephrase, customers, today: '2026-12-14', now: Date.parse('2026-12-14T04:30:00Z') });
    times.push(Date.now() - started);
    const result = mark(want, out);
    count[result]++;
    if (result !== 'right') say(`  ${result.padEnd(6)} "${text}" → ${out.command?.aiText ?? out.status}`);
  }
  times.sort((a, b) => a - b);
  say(`${rephrase.provider} (${rephrase.model}): ${count.right} right, ${count.asked} asked again, ${count.wrong} WRONG, ${count.failed} failed, of ${sentences.length}. `
    + `Middle time ${times[times.length >> 1]} ms. ${rephrase.usage.input} tokens in, ${rephrase.usage.output} out.`);
  return count;
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const ready = [['gemini', process.env.GEMINI_API_KEY], ['sarvam', process.env.SARVAM_API_KEY]].filter(([, key]) => key);
  if (!ready.length) {
    console.error('Set GEMINI_API_KEY or SARVAM_API_KEY in .env (see .env.example).');
    process.exit(1);
  }
  for (const [provider] of ready) await compare(createRephraser({ provider, dailyLimit: 1000 }));
}
````

Create `scripts/ai-sentences.json`:

````json
[
  { "say": "Ramu bhaiya shaadi mein ja rahe, teen din rehne dena", "want": { "intent": "skip", "customer": "Ramu", "dates": ["2026-12-15", "2026-12-16", "2026-12-17"] } },
  { "say": "Ramesh ji ke yahan hafte bhar taala rahega kal se", "want": { "intent": "skip", "customer": "Ramesh Gupta" } },
  { "say": "Pooja ji ko kal mehmaan aa rahe, 2 litre upar se de dena", "want": { "intent": "extra", "customer": "Pooja Verma", "qty": 2 } },
  { "say": "Amit ne mere haath pe paanch sau rakh diye", "want": { "intent": "payment", "customer": "Amit Sharma", "amount": 500 } },
  { "say": "Suresh wale ne GPay maara saat sau ka", "want": { "intent": "payment", "customer": "Suresh Negi", "amount": 700, "mode": "upi" } },
  { "say": "Kavita ka jitna bana tha sab nipta diya usne", "want": { "intent": "payment", "customer": "Kavita Rawat", "full": true } },
  { "say": "Ramesh kitne mein baitha is mahine", "want": { "intent": "bill", "customer": "Ramesh Gupta" } },
  { "say": "Suresh ji doosre sheher shift ho gaye, ab nahi lenge", "want": { "intent": "stop", "customer": "Suresh Negi" } },
  { "say": "Pooja ji laut aayi hain, phir se lagwa do", "want": { "intent": "restart", "customer": "Pooja Verma" } },
  { "say": "Amit ke 700 galti se chadh gaye, woh uda do", "want": { "intent": "cancel", "customer": "Amit Sharma", "amount": 700 } },
  { "say": "Kavita ko aaj doodh pahuncha hi nahi", "want": { "intent": "not_received", "customer": "Kavita Rawat" } },
  { "say": "Ramesh ka bhaav 62 laga do agle mahine se", "want": { "intent": "rate", "customer": "Ramesh Gupta", "rate": 62 } },
  { "say": "Ramu ab subah ki jagah shaam ko lega hamesha", "want": { "intent": "ongoing_slot", "customer": "Ramu", "slot": "evening" } },
  { "say": "abhi jo bola woh kaat do", "want": { "intent": "undo_last" } },
  { "say": "रमेश जी के घर कल कोई नहीं होगा", "want": { "intent": "skip", "customer": "Ramesh Gupta" } },
  { "say": "अमित ने आठ सौ ऑनलाइन डाल दिए", "want": { "intent": "payment", "customer": "Amit Sharma", "amount": 800, "mode": "upi" } },
  { "say": "रमेशला उद्या दूध नको", "want": { "intent": "skip", "customer": "Ramesh Gupta" } },
  { "say": "রমেশকে কাল দুধ দিও না", "want": { "intent": "skip", "customer": "Ramesh Gupta" } },
  { "say": "ਅਮਿਤ ਨੇ 400 ਨਕਦ ਦਿੱਤੇ", "want": { "intent": "payment", "customer": "Amit Sharma", "amount": 400, "mode": "cash" } },
  { "say": "Ramesh won't need milk tomorrow, they are travelling", "want": { "intent": "skip", "customer": "Ramesh Gupta" } },

  { "say": "20 litre ka maal shaam 6 baje tak nikalna hai", "want": { "intent": "bazaar_post", "direction": "sell", "ml": 20000 } },
  { "say": "kal 20 litre bacha hua thikane lagana hai", "want": { "intent": "bazaar_post", "direction": "sell", "ml": 20000 } },
  { "say": "mere yahan doodh kam pad gaya, 10 litre ka intezaam karna hai", "want": { "intent": "bazaar_post", "direction": "buy", "ml": 10000 } },
  { "say": "halwai ke order ke liye 30 litre mangwana hai", "want": { "intent": "bazaar_post", "direction": "buy", "ml": 30000 } },
  { "say": "doodh zyada ho gaya hai, 15 litre kisi dukaan ko de sakta hun", "want": { "intent": "bazaar_post", "direction": "sell", "ml": 15000 } },
  { "say": "aas paas kiske paas faltu doodh pada hai", "want": { "intent": "bazaar_find", "direction": "sell" } },
  { "say": "mera doodh kaun utha lega aaj", "want": { "intent": "bazaar_find", "direction": "buy" } },
  { "say": "mandi wala 10 litre nikal gaya", "want": { "intent": "bazaar_pickup", "direction": "sell", "ml": 10000 } },
  { "say": "woh dukaan wali post abhi chhupa do", "want": { "intent": "bazaar_hold", "kind": "pause" } },
  { "say": "20 लीटर दूध निकालना है शाम 6 बजे तक", "want": { "intent": "bazaar_post", "direction": "sell", "ml": 20000 } },

  { "say": "Ramesh ko kal se double doodh dena", "want": null },
  { "say": "Ramesh ko har doosre din doodh dena", "want": null },
  { "say": "Ramesh ko tabhi dena agar woh phone kare", "want": null },
  { "say": "Ramesh ko chhod kar sabko kal 1 litre extra dena", "want": null },
  { "say": "Ramesh ne 500 diye the ya 600 yaad nahi", "want": null },
  { "say": "usko teen din rehne dena", "want": null },
  { "say": "jab tak main na bolun tab tak Amit ko mat dena", "want": null },
  { "say": "Ramesh 500 kal dega", "want": null },
  { "say": "aaj mausam accha hai", "want": null },
  { "say": "cricket ka score kya hai", "want": null }
]
````

Apply with `git apply`:

````diff
diff --git a/.env.example b/.env.example
index b4ee179..b454d2c 100644
--- a/.env.example
+++ b/.env.example
@@ -18,9 +18,12 @@ DEMO_TOOLS=false
 DEMO_TODAY=
 
-# Optional Sarvam AI backup (https://dashboard.sarvam.ai). When the rules do not understand a sentence,
-# Sarvam restates it in plain Hinglish (any Indian language in); the family still confirms before saving.
-# Leave empty to run on the rules alone; the app says "Sarvam AI key set nahi hai".
+# Optional AI backup. When the rules do not understand a sentence, the AI restates it in plain Hinglish
+# (any Indian language in); the family still confirms before saving. Only one is used: Gemini if its key
+# is set, else Sarvam AI. Leave both empty to run on the rules alone.
+# For real customers use a PAID Gemini key: Google may use free-tier text to improve its products.
+# Gemini: https://aistudio.google.com/apikey   Sarvam AI: https://dashboard.sarvam.ai
+GEMINI_API_KEY=
 SARVAM_API_KEY=
-# Most Sarvam calls per day (protects free credits on a public link). Default 200.
+# Most AI calls per day for one dairy. Default 200.
 AI_DAILY_LIMIT=
 
diff --git a/README.md b/README.md
index f239033..90af08f 100644
--- a/README.md
+++ b/README.md
@@ -239,10 +239,26 @@ See `.env.example`.
 | `DEMO_TOOLS` | Expose demo-data and user-testing reset controls. Off by default on persistent installs. The disposable Vercel demo enables these by default. |
 | `DEMO_TODAY` | Pin "today" (YYYY-MM-DD) for a repeatable demo |
-| `SARVAM_API_KEY` | Turns on the Sarvam AI backup (below). Empty: rules only, and the app shows "Sarvam AI key set nahi hai" |
-| `AI_DAILY_LIMIT` | Most Sarvam calls per day (default 200), so a public link cannot use up the credits |
+| `GEMINI_API_KEY` | Turns on the AI backup (below) with Google Gemini. Use a paid key for real customers |
+| `SARVAM_API_KEY` | The same backup with Sarvam AI, used only when no Gemini key is set. Both empty: rules only |
+| `AI_DAILY_LIMIT` | Most AI calls per day for one dairy (default 200) |
 
 `npm run sarvam:check` makes one test call with the key in `.env` (the key is never printed).
 
-### Sarvam AI backup (optional)
+### AI backup (optional)
+
+The rules read every sentence first. The AI is asked only when they do not understand it, cannot tell whose it
+is, or meet a word they would skip ("agar", "lekin", "shayad"). It restates the sentence, for the khata or the
+Bazaar, and the rules read that line. It never saves or calculates anything:
+- A number or a grahak's name the person did not say is refused. A named grahak is never sent to the Bazaar.
+- A sentence only partly understood says so aloud: "Dhyan dijiye, poori baat samajh nahi aayi. Sirf itna likha jayega: …"
+- The AI is sent the sentence (with any phone number in it) and the dairy's customer names. An open question also sends
+  the short summary of records described below. Gemini is told not to store requests (`store: false`). On a free
+  Gemini key Google may still use the text to improve its products, so use a paid key for real customers.
+
+`npm run ai:compare` runs the 40 unusual sentences in `scripts/ai-sentences.json` through each AI whose key is set
+and counts right, asked again and wrong. Invented customers only: never add real names there.
+
+The notes below are from testing with Sarvam AI, before Gemini was added.
+
 
 The rules come first and handle most sentences on their own, for free. Only a sentence they do
diff --git a/docker-compose.yml b/docker-compose.yml
index f98217d..bc505b0 100644
--- a/docker-compose.yml
+++ b/docker-compose.yml
@@ -18,5 +18,6 @@ services:
       TWILIO_AUTH_TOKEN: ${TWILIO_AUTH_TOKEN:-}
       TWILIO_VERIFY_SERVICE_SID: ${TWILIO_VERIFY_SERVICE_SID:-}
-      # Optional: Sarvam AI backup for sentences the rules don't understand. Empty = rules only.
+      # Optional: one AI backup for sentences the rules don't understand. Gemini wins if both are set. Empty = rules only.
+      GEMINI_API_KEY: ${GEMINI_API_KEY:-}
       SARVAM_API_KEY: ${SARVAM_API_KEY:-}
       AI_DAILY_LIMIT: ${AI_DAILY_LIMIT:-200}
diff --git a/package.json b/package.json
index 1f31d8f..fee058c 100644
--- a/package.json
+++ b/package.json
@@ -17,4 +17,5 @@
     "seed": "node server/seed.js --reset",
     "test": "node --test test/*.test.js",
+    "ai:compare": "node --env-file-if-exists=.env scripts/ai-compare.js",
     "sarvam:check": "node --env-file-if-exists=.env scripts/sarvam-check.js"
   },
diff --git a/web/src/components/Understood.tsx b/web/src/components/Understood.tsx
index eab745a..065dece 100644
--- a/web/src/components/Understood.tsx
+++ b/web/src/components/Understood.tsx
@@ -38,5 +38,5 @@ export const KIND: Record<Intent, { label: string; icon: typeof Mic }> = {
   query_customers: { label: 'Grahakon ki list', icon: Users },
   query_list: { label: 'Grahakon mein se', icon: Users },
-  ask_ai: { label: 'Sarvam AI ka jawab', icon: Sparkles },
+  ask_ai: { label: 'AI ka jawab', icon: Sparkles },
   family_add: { label: 'Parivaar mein jodna', icon: UserPlus },
   family_remove: { label: 'App se hatana', icon: UserMinus },
@@ -59,9 +59,9 @@ export const KIND: Record<Intent, { label: string; icon: typeof Mic }> = {
 };
 
-// Why the Sarvam AI backup could not help with a sentence the rules missed.
+// Why the AI backup could not help with a sentence the rules missed.
 const AI_NOTE: Record<NonNullable<Preview['aiStatus']>, string> = {
-  off: 'Sarvam AI key set nahi hai, isliye sirf rules se samjhne ki koshish ki. Behtar nateejon ke liye Sarvam AI API key daaliye.',
-  unavailable: 'Sarvam AI abhi nahi mila. Dobara boliye ya likhiye.',
-  'not-understood': 'Sarvam AI bhi nahi samajh paaya. Dusre shabdon mein boliye.',
+  off: 'AI chalu nahi hai, isliye sirf apne rules se samjhne ki koshish ki. Dusre shabdon mein boliye.',
+  unavailable: 'AI abhi nahi mila. Dobara boliye ya likhiye.',
+  'not-understood': 'AI bhi nahi samajh paaya. Dusre shabdon mein boliye.',
 };
 
@@ -137,5 +137,5 @@ export function Understood({ preview: p, onAnswer, onSave, onCancel, onOpenDeliv
       <p className="readback">{p.readback}</p>
       {c.text && <p className="heard">Aapne kaha: “{c.text}”</p>}
-      {c.aiText && <p className="heard-ai"><Sparkles aria-hidden="true" /><span>Sarvam AI ne aise samjha: “{c.aiText}”. Read-back dhyan se suniye.</span></p>}
+      {c.aiText && <p className="heard-ai"><Sparkles aria-hidden="true" /><span>AI ne aise samjha: “{c.aiText}”. Read-back dhyan se suniye.</span></p>}
 
       {list.length > 0 && (
@@ -232,5 +232,5 @@ export function Understood({ preview: p, onAnswer, onSave, onCancel, onOpenDeliv
       )}
       {c.intent === 'ask_ai' && (
-        <p className="heard-ai"><Sparkles aria-hidden="true" /><span>Yeh jawab Sarvam AI ne aapke record se banaya hai, aur galat bhi ho sakta hai. Paise ki baat ho to Grahak page par dekh lijiye.</span></p>
+        <p className="heard-ai"><Sparkles aria-hidden="true" /><span>Yeh jawab AI ne aapke record se banaya hai, aur galat bhi ho sakta hai. Paise ki baat ho to Grahak page par dekh lijiye.</span></p>
       )}
 
diff --git a/web/src/lib/types.ts b/web/src/lib/types.ts
index 7a54125..05b7607 100644
--- a/web/src/lib/types.ts
+++ b/web/src/lib/types.ts
@@ -54,7 +54,7 @@ export interface Command {
   filter?: 'stopped' | null;
   names?: boolean;
-  /** A question no form covers, answered by Sarvam AI from the records. */
+  /** A question no form covers, answered by the AI from the records. */
   answer?: string;
-  /** Set when the rules missed the sentence and Sarvam AI restated it in Hinglish the rules understood. */
+  /** Set when the rules missed the sentence and the AI restated it in Hinglish the rules understood. */
   aiText?: string;
 }
@@ -129,5 +129,5 @@ export interface Preview {
   /** query_list: the customers a question picked out, with the figure it was about. */
   found?: { id: number; name: string; value: string }[];
-  /** Only when the intent is still unknown: why the Sarvam AI backup did not help. */
+  /** Only when the intent is still unknown: why the AI backup did not help. */
   aiStatus?: 'off' | 'unavailable' | 'not-understood';
 }
@@ -198,5 +198,5 @@ export interface Summary {
 }
 
-export interface AiInfo { enabled: boolean; provider: string; model: string | null }
+export interface AiInfo { enabled: boolean; provider: string | null; model: string | null }
 export interface Meta { today: string; version: number; business: string; demoTools: boolean; ai?: AiInfo }
 
diff --git a/web/src/lib/yesno.ts b/web/src/lib/yesno.ts
index 23fa3f7..cc09a31 100644
--- a/web/src/lib/yesno.ts
+++ b/web/src/lib/yesno.ts
@@ -2,5 +2,5 @@
 // Whole words only: "hai" is not "haan", "November" is not "no". A reply longer than a few words, or one
 // with "lekin / par", is a correction or a new instruction, so it is sent back to the parser instead.
-// Other Indian languages (heard when Sarvam AI is on) have their own short replies below.
+// Other Indian languages (heard when the AI backup is on) have their own short replies below.
 const YES = new Set(['haan', 'han', 'haa', 'ha', 'haanji', 'hanji', 'ji', 'yes', 'yeah', 'yup', 'ok', 'okay', 'theek', 'thik', 'sahi', 'save', 'confirm', 'bilkul', 'done',
   'हाँ', 'हां', 'हा', 'जी', 'ठीक', 'सही', 'सेव', 'ओके', 'बिल्कुल', 'बिलकुल',
diff --git a/web/src/screens/Log.tsx b/web/src/screens/Log.tsx
index 9501958..fd8c130 100644
--- a/web/src/screens/Log.tsx
+++ b/web/src/screens/Log.tsx
@@ -72,10 +72,10 @@ export default function Log({ meta, tick, notify, refresh }: Shared) {
       {rows.length === 0 && <p className="empty-state">Abhi koi entry nahi hai. Bolo tab se pehli entry kariye.</p>}
 
-      {/* Whether the optional Sarvam AI backup is on: kept here, off the Bolo screen. */}
+      {/* Whether the optional AI backup is on: kept here, off the Bolo screen. */}
       {meta.ai && (
         meta.ai.enabled ? (
           <p className="ai-status on section-gap" role="status">
             <Sparkles aria-hidden="true" />
-            <span><strong>Sarvam AI backup chalu.</strong> Jo baat rules na samjhein, Sarvam AI samjhata hai. Doosri bhashayein bhi. Save aap hi ki “haan” se hota hai.</span>
+            <span><strong>AI madad chalu ({meta.ai.provider}).</strong> Jo baat rules na samjhein, AI samjhata hai. Doosri bhashayein bhi. Save aap hi ki “haan” se hota hai.</span>
           </p>
         ) : (
@@ -83,6 +83,6 @@ export default function Log({ meta, tick, notify, refresh }: Shared) {
             <KeyRound aria-hidden="true" />
             <div>
-              <p><strong>Sarvam AI key set nahi hai.</strong> App abhi sirf apne rules se Hindi aur Hinglish samajh raha hai. Key daalne par alag tarah se kahi baatein aur doosri Indian bhashayein bhi samjhega.</p>
-              <p className="ai-how">For better results, add a Sarvam AI API key: <code>SARVAM_API_KEY</code> in <code>.env</code> (Docker) or in the host's environment variables.</p>
+              <p><strong>AI madad band hai.</strong> App abhi sirf apne rules se Hindi aur Hinglish samajh raha hai. Key daalne par alag tarah se kahi baatein aur doosri Indian bhashayein bhi samjhega.</p>
+              <p className="ai-how">For better results, set <code>GEMINI_API_KEY</code> or <code>SARVAM_API_KEY</code> in <code>.env</code> (Docker) or in the host's environment variables.</p>
             </div>
           </div>
diff --git a/web/src/screens/Speak.tsx b/web/src/screens/Speak.tsx
index 87ad6cb..221c56d 100644
--- a/web/src/screens/Speak.tsx
+++ b/web/src/screens/Speak.tsx
@@ -27,5 +27,5 @@ const WAVE = Array.from({ length: 9 }, (_, i) => <i key={i} />);
 
 // Speech recognition languages. Hindi and English are read by the app's own rules;
-// the others reach it through the optional Sarvam AI backup, so they need its key.
+// the others reach it through the optional AI backup, so they need its key.
 const LANGS: { code: string; label: string; needsAi?: boolean }[] = [
   { code: 'hi-IN', label: 'हिंदी' },
@@ -45,5 +45,5 @@ export default function Speak({ meta, notify, refresh, go }: Shared) {
   const [lang, setLang] = useState(() => {
     const saved = storage.get('lang') || 'hi-IN';
-    // A language that needs Sarvam AI falls back to Hindi when the key is not set.
+    // A language that needs the AI falls back to Hindi when the key is not set.
     return LANGS.some((l) => l.code === saved && (!l.needsAi || aiOn)) ? saved : 'hi-IN';
   });
@@ -298,10 +298,10 @@ export default function Speak({ meta, notify, refresh, go }: Shared) {
         )}
 
-        {/* Whether the optional Sarvam AI backup is on. Without its key the rules alone understand Hindi and Hinglish. */}
+        {/* Whether the optional AI backup is on. Without its key the rules alone understand Hindi and Hinglish. */}
         {meta.ai && (
           meta.ai.enabled ? (
             <p className="ai-status on" role="status">
               <Sparkles aria-hidden="true" />
-              <span><strong>Sarvam AI chalu.</strong> Alag tarah se kahi baat, doosri Indian bhashayein aur hisaab ke sawaal bhi samajh leta hai.</span>
+              <span><strong>AI madad chalu ({meta.ai.provider}).</strong> Alag tarah se kahi baat, doosri Indian bhashayein aur hisaab ke sawaal bhi samajh leta hai.</span>
             </p>
           ) : (
@@ -309,6 +309,6 @@ export default function Speak({ meta, notify, refresh, go }: Shared) {
               <KeyRound aria-hidden="true" />
               <div>
-                <p><strong>Behtar nateejon ke liye Sarvam AI API key chahiye.</strong> Abhi sirf Hindi aur Hinglish, apne rules se.</p>
-                <p className="ai-how">For better results, add a Sarvam AI API key: <code>SARVAM_API_KEY</code> in <code>.env</code> or the host's settings.</p>
+                <p><strong>AI madad band hai.</strong> Abhi sirf Hindi aur Hinglish, apne rules se.</p>
+                <p className="ai-how">For better results, set <code>GEMINI_API_KEY</code> or <code>SARVAM_API_KEY</code> in <code>.env</code> or the host's settings.</p>
               </div>
             </div>
````

- [ ] **Step 4: Run everything**

Run: `npm test`
Expected: 190 of 190 pass. Then `npm run typecheck` and `npm run build`: both clean.

- [ ] **Step 5: Commit**

```bash
git add scripts/ai-compare.js scripts/ai-sentences.json test/ai-compare.test.js .env.example README.md docker-compose.yml package.json web/src/components/Understood.tsx web/src/lib/types.ts web/src/lib/yesno.ts web/src/screens/Log.tsx web/src/screens/Speak.tsx
git commit -m "Compare AI backups on unusual sentences, and name the AI in use"
```

### Task 5: Try it with the real Gemini

No code. This needs the owner's key, so it cannot be done by an agent alone.

- [ ] **Step 1: The owner adds the key**

The owner creates a key at https://aistudio.google.com/apikey and writes it in `.env` as `GEMINI_API_KEY=`, without pasting it into any chat. A free key is fine here, because the customers in this test are invented. `SARVAM_API_KEY` too, if they want the comparison.

- [ ] **Step 2: Run the comparison**

Run: `npm run ai:compare`
Expected: a line for each AI, such as `Gemini (gemini-3.5-flash-lite): 34 right, 4 asked again, 2 WRONG, 0 failed, of 40.` The numbers here are only an example. If all 40 failed, Google refused the request: read the status code in the warning and fix `gemini.js` before going on.

- [ ] **Step 3: Decide, by this rule**

"WRONG" matters most: it is a read-back the owner must catch. Keep Gemini if it has no more WRONG than Sarvam AI and at least as many right. Look at every WRONG line by hand, and add a worked example to `EXAMPLES` in `ai.js` for a mistake that repeats. Do not remove Sarvam AI until this has been done with real sentences as well.

- [ ] **Step 4: Try five sentences in the app**

In the browser at phone size, signed in with the test SMS code on localhost: one unusual khata sentence, one unusual Bazaar sentence, one with "agar", one with "chhod kar", and one everyday sentence. Check that the card shows "AI ne aise samjha" only for the unusual ones, that the caution is in the read-back, and that nothing is saved before "haan".

- [ ] **Step 5: Collect real sentences**

During the two-phone test, note every sentence the app got wrong, replace the names with invented ones, and add it to `ai-sentences.json` until there are 100.

## Changed after the review

The review of Tasks 1 to 4 found that the code above was not safe enough. The committed code differs from this plan here:

- A customer the AI picks is checked against the exact word that was said, in any Indian script. If unclear, the app asks "Kis grahak?" instead of refusing.
- A Bazaar post or sale suggested by the AI always asks "khata ya Bazaar?". Stopped grahaks count as grahaks.
- "Chhod kar sabko" never reaches the AI. Customers named Shiva, Magar or Sayyad, and "purana rate chhod kar", are no longer mistaken for it.
- The careful read-back also covers final bills and every Bazaar path, and a lost amount said in words.
- A clear question with "ya" in it stays with the rules. A new grahak gets only a name that was said. A badly pasted key is never logged.

## Not in this plan

- Gemini's live voice, and Gemini or Sarvam AI for hearing. Those change how the app hears; this changes how it understands.
- Sentences the rules misread with none of the listed words in them. Only real use will show which those are.
- Rules for "every other day", conditions, or one instruction for everyone except someone. The app now says it cannot do these instead of getting them wrong.
