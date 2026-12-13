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
// Agents talk, rules decide. Every line an agent writes is read again by the same rules as a typed
// sentence. It may only use names and numbers the family said in this conversation; anything else is
// refused and the app carries on as it would without the agents. Nothing is saved without the read-back
// and "haan". Without SARVAM_API_KEY none of this runs.
import { SarvamAIClient } from 'sarvamai';
import { FORMS, BAZAAR_FORMS } from './ai.js';
import { asHindi, namedAt } from './ai-help.js';
import { normalise, parseCommand, spokenNumbers } from './parser.js';
import { parseBazaar } from './voice-router.js';
import { parseTrade } from './trade.js';
import { parseVendor } from './vendors.js';
import { parseAppCommand } from './app-voice.js';
import { parseDairyWide } from './briefing.js';

const MODEL = 'sarvam-105b-conversations';
const NOT_ROMAN = /[ऀ-ൿ]/;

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

const listed = (forms) => forms.map(([label, , ex]) => `- ${label}: ${ex.map((e) => `"${e}"`).join(' | ')}`).join('\n');

const LEAD = `You are Sathi, the lead voice of a milk-dairy app used by Indian families who are not comfortable typing.
You see the last turns of the conversation, what is waiting on screen, and the new words. Work out what the person means.

Books:
- khata: this dairy's own customers (grahak): daily milk, stopping or adding milk, payments from customers, bills, rates, new customers.
- business: bulk milk bought from or sold to other dairies and shops (vendors), money paid to or received from vendors.
- bazaar: posting milk to sell or buy in the local marketplace, finding other shops that sell or buy.
- app: opening pages, dark/light mode, print, logout, today's summary, help, closing the month.

Reply with ONE line of JSON and nothing else, in one of these shapes:
{"kind":"instruction","book":"khata|business|bazaar|app","line":"..."}  the instruction, complete on its own, in plain Roman Hinglish, like the examples below
{"kind":"correction","book":"...","line":"..."}  the person changed the instruction waiting for "haan": the whole instruction again with the change
{"kind":"chat","reply":"..."}  greetings, thanks, small talk: one short friendly sentence
{"kind":"ask","reply":"..."}  they want something done but one essential thing was never said and cannot be guessed: one short question for it

Rules:
- Fill in from earlier turns what the new words point back to: usko, uska, unka, iska, wahi, same, bhi, him, her, "aur Suresh ka?" (the earlier instruction, now for Suresh).
- Copy every number exactly as said in these turns, as digits or the same words. Never add, change or calculate a number. Never invent a name, number or date.
- If a detail (amount, litres, date) was never said, leave it out of the line: the app asks for it itself. Use "ask" only when you cannot tell what they want at all.
- Leave out ji, bhaiya, didi, sahab, aunty from names. Use a known customer's or vendor's name when the words clearly mean them.
- Any language in; "line" and "reply" are always Roman Hinglish (English letters only).

Example instructions:
${listed(FORMS.slice(0, 12))}
${listed(BUSINESS_FORMS.slice(0, 5))}
${listed(BAZAAR_FORMS.slice(0, 3))}
${listed(APP_FORMS.slice(0, 4))}`;

const LEAD_EXAMPLES = [
  [{ turns: [['Ramesh ka bill dikhao', 'Ramesh ka bill ₹1,540.']], said: 'aur Suresh ka?' }, { kind: 'instruction', book: 'khata', line: 'Suresh ka bill dikhao' }],
  [{ turns: [['Pooja ne 500 UPI se diye', 'Pooja ne ₹500 UPI se diye. Sahi hai?']], draft: 'Pooja ne 500 UPI se diye', said: 'nahi 600 the, cash mein' }, { kind: 'correction', book: 'khata', line: 'Pooja ne 600 cash diye' }],
  [{ turns: [['Amit ki details batao', 'Amit roz 2 litre subah, ₹60 litre.']], said: 'usko kal doodh mat dena' }, { kind: 'instruction', book: 'khata', line: 'Amit ko kal doodh mat dena' }],
  [{ said: 'Gupta Dairy wale ko paanch hazaar de diye online' }, { kind: 'instruction', book: 'business', line: 'Gupta Dairy ko paanch hazaar UPI se diye' }],
  [{ said: 'Ramesh paid five hundred in cash' }, { kind: 'instruction', book: 'khata', line: 'Ramesh ne 500 cash diye' }],
  [{ said: 'namaste, kaise ho' }, { kind: 'chat', reply: 'Namaste! Main theek hoon. Boliye, aaj kya likhna hai?' }],
  [{ said: 'woh wala kar do' }, { kind: 'ask', reply: 'Kaunsa kaam karna hai? Grahak ka naam aur kaam boliye.' }],
  [{ said: 'shaam ko jo doodh bacha hai uska kya karein' }, { kind: 'instruction', book: 'bazaar', line: 'doodh bechna hai shaam tak' }],
  [{ said: 'dark kar do screen' }, { kind: 'instruction', book: 'app', line: 'dark mode karo' }],
];

const SPECIALIST = (book, forms) => `You rewrite one instruction for the ${book} of a milk-dairy app into ONE of these forms, in Roman Hinglish:
${listed(forms)}
Copy names, numbers and dates exactly as given; never add a number. Leave out what was not said.
If none of the forms fits, reply exactly: UNKNOWN
Reply with the single rewritten line only.`;

const ANSWER = `A milk-dairy app asked a question and the person answered in their own words, in any language.
Give the answer as the shortest plain value the app can read, in Roman Hinglish: a name from the choices, a date phrase (aaj, kal, parso, 13 tareekh, somvar), litres ("2 litre", "aadha litre"), an amount as said, subah or shaam, cash or UPI, haan or nahi.
Copy numbers exactly as said. If the reply does not answer the question, reply exactly: UNKNOWN
Reply with the value only.`;

// "five hundred", "two thousand": English number words, so a line that writes 500 for them passes the check.
const EN = { zero: 0, one: 1, two: 2, three: 3, four: 4, five: 5, six: 6, seven: 7, eight: 8, nine: 9, ten: 10, eleven: 11, twelve: 12, thirteen: 13, fourteen: 14, fifteen: 15,
  sixteen: 16, seventeen: 17, eighteen: 18, nineteen: 19, twenty: 20, thirty: 30, forty: 40, fifty: 50, sixty: 60, seventy: 70, eighty: 80, ninety: 90, half: 0.5 };
function englishNumbers(text) {
  const out = new Set();
  let total = 0; let part = 0; let any = false;
  const flush = () => { if (any) { out.add(total + part); out.add(part); } total = 0; part = 0; any = false; };
  for (const w of String(text).toLowerCase().split(/[^a-z]+/)) {
    if (w in EN) { part += EN[w]; any = true; }
    else if (w === 'hundred' && any) part *= 100;
    else if (w === 'thousand' && any) { total += part * 1000; part = 0; }
    else if ((w === 'lakh' || w === 'lakhs') && any) { total += part * 100000; part = 0; }
    else if (w === 'and') { if (any) out.add(total + part); }
    else flush();
  }
  flush();
  return out;
}
const digits = (s) => [...String(s).replace(/(\d),(?=\d)/g, '$1').matchAll(/\d+(?:\.\d+)?/g)].map((m) => Number(m[0]));
export const numbersIn = (text) => new Set([...spokenNumbers(text), ...digits(text), ...englishNumbers(text)]);

// What the new words lean on: a pronoun, "bhi", "same", "aur X ka?". In skel() spelling.
const LEANS = /\b(?:us|un|is|in)(?:ka|ki|ke|ko|ne|se|e|he|hen)\b|\b(?:uska|unka|iska|usko|unko|isko|wahi|vahi|vohi|wohi|wo hi|same|bi|bhi|him|her|his|them|it|that|again|fir se|phir se|dobara)\b|^(?:aur|or|and)\b/;
export const leansBack = (text) => LEANS.test(normalise(text).sk.join(' '));

// The rules can read this as it stands: no agent needed.
export function rulesRead(text, { customers = [], vendors = [], today, now = Date.now() }) {
  if (parseVendor(text, { customers, vendors, today }) || parseTrade(text, { customers, today }) || parseDairyWide(text, { today })
    || parseAppCommand(text, { customers, today }) || parseBazaar(text, { customers, now })) return true;
  const cmd = parseCommand(text, { customers, today });
  return cmd.intent !== 'unknown' && !cmd.unsure && !(cmd.missing.includes('customer') && !cmd.candidates?.length);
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

/** null without a key. client: a stand-in for tests. */
export function createAgents({ apiKey = process.env.SARVAM_API_KEY, client, model = MODEL, dailyLimit = Number(process.env.AGENT_DAILY_LIMIT) || 600, timeoutInSeconds = 6 } = {}) {
  if (!apiKey && !client) return null;
  const ai = client || new SarvamAIClient({ apiSubscriptionKey: apiKey });
  const usage = { calls: 0, input: 0, output: 0 };
  let day = ''; let used = 0;
  const today = () => new Date(Date.now() + 5.5 * 3600_000).toISOString().slice(0, 10);
  const failed = (e) => console.warn(`Sarvam agent unavailable: ${e?.statusCode || ''} ${apiKey && String(e?.message).includes(apiKey.trim()) ? 'the key is not valid' : e?.message || e}`.trim());

  async function chat(messages, maxTokens = 120) {
    if (day !== today()) { day = today(); used = 0; }
    if (used >= dailyLimit) return null;
    used++;
    try {
      const res = await ai.chat.completions({ model, temperature: 0, max_tokens: maxTokens, messages }, { timeoutInSeconds, maxRetries: 0 });
      usage.calls++;
      usage.input += res.usage?.prompt_tokens || 0;
      usage.output += res.usage?.completion_tokens || 0;
      return String(res.choices?.[0]?.message?.content || '').trim();
    } catch (e) { failed(e); return null; }
  }

  const situation = ({ turns = [], draft, question, said }) => [
    turns.length ? `Earlier:\n${turns.map(([u, a]) => `Person: ${u}\nApp: ${a}`).join('\n')}` : 'No earlier turns.',
    draft ? `Waiting for "haan": ${draft}` : '',
    question ? `The app just asked: ${question}` : '',
    `New words: ${said}`,
  ].filter(Boolean).join('\n');

  return {
    model,
    usage,
    today: () => ({ used, dailyLimit }),
    /** Sathi. Returns { kind, book, line } | { kind, reply } | null. */
    async lead(said, ctx, { customers = [], vendors = [] } = {}) {
      const messages = [
        { role: 'system', content: `${LEAD}\n\nKnown customers: ${customers.map((c) => c.name).join(', ') || 'none yet'}.\nKnown vendors: ${vendors.map((v) => v.name).join(', ') || 'none yet'}.` },
        ...LEAD_EXAMPLES.flatMap(([q, a]) => [
          { role: 'user', content: situation({ turns: (q.turns || []), draft: q.draft, said: q.said }) },
          { role: 'assistant', content: JSON.stringify(a) },
        ]),
        { role: 'user', content: situation({ ...ctx, said }) },
      ];
      const out = firstJson(await chat(messages, 160));
      if (!out || typeof out.kind !== 'string') return null;
      if (['instruction', 'correction'].includes(out.kind)) {
        const line = oneLine(out.line);
        if (!line || NOT_ROMAN.test(line)) return null;
        return { kind: out.kind, book: ['khata', 'business', 'bazaar', 'app'].includes(out.book) ? out.book : 'khata', line };
      }
      if (['chat', 'ask'].includes(out.kind)) {
        const reply = String(out.reply || '').replace(/\s+/g, ' ').trim().slice(0, 240);
        return reply && !NOT_ROMAN.test(reply) ? { kind: out.kind, reply } : null;
      }
      return null;
    },
    /** A specialist for the business book or the app. The khata and Bazaar ones are ai.js. */
    async specialist(book, line) {
      const forms = book === 'business' ? BUSINESS_FORMS : book === 'app' ? APP_FORMS : null;
      if (!forms) return null;
      const out = oneLine(await chat([{ role: 'system', content: SPECIALIST(book === 'business' ? 'business book' : 'app itself', forms) }, { role: 'user', content: line }], 80));
      return !out || /^unknown\b/i.test(out) || NOT_ROMAN.test(out) ? null : out;
    },
    /** The answer helper: a loose reply to one question, as a plain value. */
    async answer({ question, field, options = [], reply }) {
      const choices = options.map((o) => o.label || o.name || o.value).filter(Boolean).slice(0, 12);
      const out = oneLine(await chat([
        { role: 'system', content: ANSWER },
        { role: 'user', content: `Question (${field}): ${question || field}${choices.length ? `\nChoices: ${choices.join(', ')}` : ''}\nReply: ${reply}` },
      ], 40));
      return !out || /^unknown\b/i.test(out) || NOT_ROMAN.test(out) ? null : out;
    },
    chat, // the Speaker in i18n.js shares this agent's key and daily limit
  };
}

// Every number in the agent's line was said by the family in this conversation, and every grahak or
// vendor it names was named by them (or is the one the conversation is about).
export function trustLine(line, heard, { customers = [], vendors = [] } = {}) {
  const said = numbersIn(heard);
  if ([...numbersIn(line)].some((n) => !said.has(n))) return false;
  const lineSk = normalise(line).sk;
  const heardSk = normalise(asHindi(heard)).sk; // Bengali, Tamil ... read letter by letter as Hindi
  return [...customers, ...vendors].every((p) => !namedAt(lineSk, p) || namedAt(heardSk, p));
}
