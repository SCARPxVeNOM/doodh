// The talking side of the app: a small team of Sarvam AI agents that run the conversation.
//
//   Sathi (the lead)   hears every sentence the rules cannot read on their own, or one that leans on
//                      what was said before ("uska bill", "aur Suresh ka?", "nahi, 600 the"). It decides
//                      what the person means, writes it as one full instruction, chats back, or asks one
//                      short question when something essential was never said.
//   Specialists        one per book: the khata (this dairy's grahaks), the business book (vendors, bulk
//                      buying and selling), the Bazaar (other shops) and the app itself. Each knows only its
//                      own sentences and rewrites a line into one of them. The khata and Bazaar specialists
//                      are the older AI backup in ai.js; the business and app ones live here.
//   Answer helper      turns a loose reply to a question ("arre woh Sharma ji wale") into the plain value the
//                      rules can read.
//   Speaker            says the app's replies in the language the family picked (i18n.js).
//
// Each agent is a folder here: agent.json (role, model, checks, memory), system.md, user.md and
// examples.json; see README.md. This file only calls them.
//
// Agents talk, rules decide. Every line an agent writes is read again by the same rules as a typed
// sentence. It may only use names and numbers the family said in this conversation; anything else is
// refused and the app carries on as it would without the agents. Nothing is saved without the read-back
// and "haan". Without SARVAM_API_KEY none of this runs.
import { FORMS, BAZAAR_FORMS } from '../ai.js';
import { normalise, parseCommand } from '../parser.js';
import { parseBazaar } from '../voice-router.js';
import { parseTrade } from '../trade.js';
import { parseVendor } from '../vendors.js';
import { parseAppCommand } from '../app-voice.js';
import { parseDairyWide } from '../briefing.js';
import { loadAgent } from './loader.js';
import { CHECKS, failedCheck } from './checks.js';
import { createProviders, createSarvam } from './llm.js';

export { numbersIn, trustLine } from './checks.js';
const MODEL = 'sarvam-105b-conversations';

// The business book. Each example is read by parseTrade or parseVendor (test/agents.test.js checks).
export const BUSINESS_FORMS = [
  ['Bought milk in bulk', 'add_trade', ['<Vendor> se 200 litre doodh kharida, 48 rupaye']],
  ['Sold milk in bulk', 'add_trade', ['<Vendor> ko 120 litre becha 55 rupaye litre']],
  ['Business totals', 'query_trades', ['business ka hisaab batao', 'pichhle mahine vyapar mein kitna becha']],
  ['New vendor', 'add_vendor', ['Naya vendor <Vendor>', 'Naya vendor <Vendor>, number 9876543210']],
  ['We paid a vendor', 'vendor_payment', ['<Vendor> ko 5000 UPI se diye', '<Vendor> ko 2000 cash diye']],
  ['A vendor paid us', 'vendor_payment', ['<Vendor> ne 3000 cash diye']],
  ['One vendor\'s balance', 'query_vendor', ['<Vendor> ka kitna dena hai']],
  ['Every vendor\'s balance', 'query_vendors', ['kis vendor ka kitna baaki hai']],
];
// The app and the whole dairy at once. Read by parseAppCommand or parseDairyWide.
export const APP_FORMS = [
  ['Open a page', 'app_nav', ['Bolo par chalo', 'Grahak page kholo', 'Hisaab kholo', 'Log kholo', '<Naam> ka khata kholo', 'kal ki delivery list dikhao']],
  ['Look of the app', 'app_nav', ['dark mode karo', 'light mode karo']],
  ['Print or sign out', 'app_nav', ['print karo', 'logout karo']],
  ['Day summary', 'query_briefing', ['Aaj ka haal batao']],
  ['What can I say', 'query_help', ['Kya bol sakte hain?']],
  ['Close the month', 'close_month', ['Mahina band karo', 'October ka mahina band karo']],
];

export const listed = (forms) => forms.map(([label, , ex]) => `- ${label}: ${ex.map((e) => `"${e}"`).join(' | ')}`).join('\n');

// What the new words lean on: a pronoun, "bhi", "same", "aur X ka?". In skel() spelling.
const LEANS = /\b(?:us|un|is|in)(?:ka|ki|ke|ko|ne|se|e|he|hen)\b|\b(?:uska|unka|iska|usko|unko|isko|wahi|vahi|vohi|wohi|wo hi|same|bi|bhi|him|her|his|them|it|that|again|fir se|phir se|dobara)\b|^(?:aur|or|and)\b/;
export const leansBack = (text) => LEANS.test(normalise(text).sk.join(' '));

// What the rules take this sentence to be (its intent), or null when they cannot read it alone.
export function readingOf(text, { customers = [], vendors = [], today, now = Date.now() }) {
  const hit = parseVendor(text, { customers, vendors, today }) || parseTrade(text, { customers, today }) || parseDairyWide(text, { today })
    || parseAppCommand(text, { customers, today }) || parseBazaar(text, { customers, now });
  if (hit) return hit.intent;
  const cmd = parseCommand(text, { customers, today });
  return cmd.intent !== 'unknown' && !cmd.unsure ? cmd.intent : null;
}

// The rules can read this as it stands: no agent needed.
export function rulesRead(text, { customers = [], vendors = [], today, now = Date.now() }) {
  if (parseVendor(text, { customers, vendors, today }) || parseTrade(text, { customers, today }) || parseDairyWide(text, { today })
    || parseAppCommand(text, { customers, today }) || parseBazaar(text, { customers, now })) return true;
  // A clear job with a detail missing ("kal 2 litre extra dena": whose?) is the rules' to ask about: their
  // question comes with the list to pick from. A name they could not place goes to the older AI backup.
  const cmd = parseCommand(text, { customers, today });
  return cmd.intent !== 'unknown' && !cmd.unsure;
}

// The context the phone sends: its last few turns, and the instruction waiting for "haan".
export function cleanContext(raw) {
  const c = raw && typeof raw === 'object' ? raw : {};
  const str = (s, n = 400) => String(s ?? '').replace(/\s+/g, ' ').trim().slice(0, n);
  const turns = (Array.isArray(c.turns) ? c.turns : []).slice(-4)
    .map((t) => [str(t?.u), str(t?.a)]).filter(([u, a]) => u || a);
  return { turns, draft: str(c.draft) || null, question: str(c.question) || null };
}

const firstJson = (s) => {
  const m = String(s).match(/\{[\s\S]*\}/);
  if (!m) return null;
  try { return JSON.parse(m[0]); } catch { return null; }
};
const oneLine = (s) => String(s || '').split('\n')[0].replace(/^["“'\s]+|["”'\s]+$/g, '').slice(0, 240);

/**
 * null when no provider is set up. providers: the order to try (llm.js); client: a stand-in Sarvam for tests.
 */
export function createAgents({ apiKey = process.env.SARVAM_API_KEY, client, providers, dailyLimit = Number(process.env.AGENT_DAILY_LIMIT) || 600, timeoutInSeconds = 6 } = {}) {
  const team = providers || (client ? [createSarvam({ client })] : createProviders({ sarvam: createSarvam({ apiKey, timeoutInSeconds }) }));
  if (!team.length) return null;
  const model = team[0].model;
  const usage = { calls: 0, input: 0, output: 0, by: {} };
  let day = ''; let used = 0; let last = null;
  let refused = null; // the last agent line a check refused: { agent, check, line }, for agents:check
  const today = () => new Date(Date.now() + 5.5 * 3600_000).toISOString().slice(0, 10);
  const safeMessage = (e) => (apiKey && String(e?.message).includes(apiKey.trim()) ? 'the key is not valid' : e?.message || e);

  // Every agent's call: the first provider that answers. A provider that fails is skipped for this call.
  async function chat(messages, maxTokens = 120) {
    if (day !== today()) { day = today(); used = 0; }
    if (used >= dailyLimit) return null;
    used++;
    for (const p of team) {
      try {
        const out = await p.chat(messages, { maxTokens });
        if (!out) continue; // Hermes not safe to use: next one
        usage.calls++;
        usage.input += out.usage?.prompt_tokens || 0;
        usage.output += out.usage?.completion_tokens || 0;
        usage.by[p.name] = (usage.by[p.name] || 0) + 1;
        last = p.name;
        return out.text;
      } catch (e) { console.warn(`${p.name} agent call failed: ${e?.statusCode || ''} ${safeMessage(e)}`.trim()); }
    }
    return null;
  }
  // The same calls in the shape of an OpenAI-style client, for the khata and records agents in ai.js.
  const asClient = { chat: { completions: async ({ messages, max_tokens: maxTokens }) => {
    const text = await chat(messages, maxTokens);
    if (text == null) throw new Error('no agent provider answered');
    return { choices: [{ message: { content: text } }], usage: {} };
  } } };

  // Sathi's user prompt (sathi/user.md) from what the phone sent.
  const situation = ({ turns = [], draft, question, said }) => loadAgent('sathi').user({
    earlier: turns.length ? `Earlier:\n${turns.map(([u, a]) => `Person: ${u}\nApp: ${a}`).join('\n')}` : 'No earlier turns.',
    waiting: draft ? `Waiting for "haan": ${draft}` : '',
    asked: question ? `The app just asked: ${question}` : '',
    said,
  });
  const ask = (agent, messages) => chat(messages, agent.maxTokens);
  const roman = (s) => CHECKS['roman-only'](s);

  return {
    model,
    usage,
    client: asClient,
    providers: () => team.map((p) => ({ name: p.name, model: p.model, ...p.status() })),
    lastProvider: () => last,
    lastRefused: () => { const r = refused; refused = null; return r; },
    today: () => ({ used, dailyLimit }),
    /** Sathi. Returns { kind, book, line } | { kind, reply } | null. */
    async lead(said, ctx, { customers = [], vendors = [], nicknames = '' } = {}) {
      const sathi = loadAgent('sathi');
      const messages = [
        { role: 'system', content: sathi.system({
          // Every form the app can carry out, by book: Sathi decides which one was meant, so it must know them all.
          forms: [`Khata:\n${listed(FORMS)}`, `Business:\n${listed(BUSINESS_FORMS)}`, `Bazaar:\n${listed(BAZAAR_FORMS)}`, `App:\n${listed(APP_FORMS)}`].join('\n'),
          customers: customers.map((c) => c.name).join(', ') || 'none yet',
          vendors: vendors.map((v) => v.name).join(', ') || 'none yet',
          nicknames,
        }) },
        ...sathi.examples.flatMap((ex) => [
          { role: 'user', content: situation(ex) },
          { role: 'assistant', content: JSON.stringify(ex.reply) },
        ]),
        { role: 'user', content: situation({ ...ctx, said }) },
      ];
      const out = firstJson(await ask(sathi, messages));
      if (!out || typeof out.kind !== 'string') return null;
      if (['instruction', 'correction'].includes(out.kind)) {
        const line = oneLine(out.line);
        if (!line || !roman(line)) return null;
        return { kind: out.kind, book: ['khata', 'business', 'bazaar', 'app'].includes(out.book) ? out.book : 'khata', line };
      }
      if (['chat', 'ask'].includes(out.kind)) {
        const reply = String(out.reply || '').replace(/\s+/g, ' ').trim().slice(0, 240);
        return reply && roman(reply) ? { kind: out.kind, reply } : null;
      }
      return null;
    },
    /** A specialist for the business book or the app. The khata and Bazaar one is called from ai.js. */
    async specialist(book, line) {
      const forms = book === 'business' ? BUSINESS_FORMS : book === 'app' ? APP_FORMS : null;
      if (!forms) return null;
      const agent = loadAgent(book);
      const out = oneLine(await ask(agent, [{ role: 'system', content: agent.system({ forms: listed(forms) }) }, { role: 'user', content: agent.user({ line }) }]));
      return !out || /^unknown\b/i.test(out) || !roman(out) ? null : out;
    },
    /** The answer helper: a loose reply to one question, as a plain value. */
    async answer({ question, field, options = [], reply, nicknames = '' }) {
      const agent = loadAgent('answer');
      const choices = options.map((o) => o.label || o.name || o.value).filter(Boolean).slice(0, 12);
      const out = oneLine(await ask(agent, [
        { role: 'system', content: [agent.system({}), nicknames].filter(Boolean).join('\n') },
        { role: 'user', content: agent.user({ field, question: question || field, choices: choices.length ? `Choices: ${choices.join(', ')}` : '', reply }) },
      ]));
      return !out || /^unknown\b/i.test(out) || !roman(out) ? null : out;
    },
    /**
     * The narrator: the spoken answer to a question, from the rows the rules read out of the database.
     * facts: those rows as text. Returns the line, or null (the rules' own read-back is used instead).
     */
    async narrate({ said, facts, turns = [], customers = [], vendors = [] }) {
      const agent = loadAgent('narrator');
      const earlier = turns.length ? `Earlier:\n${turns.map(([u, a]) => `Person: ${u}\nApp: ${a}`).join('\n')}` : '';
      // The records sit right above each question, in the examples and in the real one alike.
      const raw = await ask(agent, [
        { role: 'system', content: agent.system({}) },
        ...agent.examples.flatMap((ex) => [
          { role: 'user', content: agent.user({ facts: ex.facts, said: ex.said }) },
          { role: 'assistant', content: ex.line },
        ]),
        { role: 'user', content: agent.user({ facts, earlier, said }) },
      ]);
      const out = String(raw || '').replace(/\s+/g, ' ').trim().replace(/^["“']+|["”']+$/g, '').slice(0, 400);
      if (!out || /^unknown\b/i.test(out)) { refused = { agent: 'narrator', check: raw == null ? 'no answer' : 'said UNKNOWN', line: out }; return null; }
      const failed = failedCheck(agent.checks, out, { facts, question: said, customers, vendors });
      if (failed) { refused = { agent: 'narrator', check: failed, line: out }; return null; }
      return out;
    },
    /** The negotiator: one owner's message about a deal the rules worked out (bazaar-deals.js). */
    async negotiator(facts) {
      const agent = loadAgent('negotiator');
      const raw = await ask(agent, [
        { role: 'system', content: agent.system({}) },
        ...agent.examples.flatMap((ex) => [{ role: 'user', content: agent.user({ facts: JSON.stringify(ex.facts) }) }, { role: 'assistant', content: ex.line }]),
        { role: 'user', content: agent.user({ facts: JSON.stringify(facts) }) },
      ]);
      const out = String(raw || '').replace(/\s+/g, ' ').trim().slice(0, 500);
      return out && !failedCheck(agent.checks, out, { facts: JSON.stringify(facts) }) ? out : null;
    },
    chat, // the Speaker in i18n.js shares this agent's key and daily limit
  };
}
