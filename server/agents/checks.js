// The checks (scripts) an agent's output must pass before anything uses it. Each agent.json names its
// own; test/agents.test.js fails if one names a check that is not here. The agents talk; these, and the
// rules after them, decide.
import { asHindi, namedAt } from '../ai-help.js';
import { normalise, spokenNumbers } from '../parser.js';

const NOT_ROMAN = /[ऀ-ൿ]/;

// "five hundred", "two thousand": English number words, so a line that writes 500 for them passes.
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
const digitList = (s) => [...String(s).replace(/(\d),(?=\d)/g, '$1').matchAll(/\d+(?:\.\d+)?/g)].map((m) => m[0]);
export const numbersIn = (text) => new Set([...spokenNumbers(text), ...digitList(text).map(Number), ...englishNumbers(text)]);

// Long text (a page of records, several turns) in pieces the parser reads whole: normalise() reads at
// most 600 characters, so a customer listed last would otherwise not be seen.
function pieces(text, size = 450) {
  const out = [];
  let cur = '';
  for (const part of String(text).split(/(?<=[\n,}\]])/)) {
    if (cur && cur.length + part.length > size) { out.push(cur); cur = ''; }
    cur += part;
    while (cur.length > size) { out.push(cur.slice(0, size)); cur = cur.slice(size); }
  }
  if (cur) out.push(cur);
  return out;
}
const mentions = (text, person) => pieces(asHindi(text)).some((piece) => namedAt(normalise(piece).sk, person));

const PLACEHOLDER = /\{\w+\}/g;
const slots = (s) => (String(s).match(PLACEHOLDER) || []).sort().join();

/** Each check: (output, context) → true when the output may be used. */
export const CHECKS = {
  // Lines go back to the rules, which read Roman Hinglish.
  'roman-only': (out) => !NOT_ROMAN.test(out),
  // Every number in the output was said by the family in this conversation (context.heard).
  'numbers-said': (out, { heard = '' }) => { const said = numbersIn(heard); return [...numbersIn(out)].every((n) => said.has(n)); },
  // Every customer or vendor the output names was named by the family: in any script, or by a nickname
  // this dairy's memory holds (context.heard already has those names added, see memory.js).
  'names-said': (out, { heard = '', customers = [], vendors = [] }) => {
    const outSk = normalise(out).sk;
    return [...customers, ...vendors].every((p) => !namedAt(outSk, p) || mentions(heard, p));
  },
  // The rules can read the line (context.rulesRead decides; the conductor passes it).
  'rules-read': (out, { rulesRead = () => true }) => rulesRead(out),
  // A translation keeps every figure and {slot} it was given.
  'keeps-numbers': (out, { source = '' }) => digitList(source).sort().join(' ') === digitList(out).sort().join(' '),
  'keeps-slots': (out, { source = '' }) => slots(source) === slots(out),
  // A translation into a language with its own script is written in that script, not left in Hinglish.
  'in-language': (out, { lang = 'en', source = '' }) => ['en', 'hinglish'].includes(lang) || !/[a-z]{3}/i.test(source) || /[\u0900-\u0D7F]/.test(out),
  // An answer from the records uses only figures in the records or the question.
  'numbers-in-records': (out, { facts = '', question = '' }) => {
    const allowed = new Set([...digitList(facts).map(Number), ...numbersIn(question)]);
    return [...numbersIn(out)].every((n) => allowed.has(n));
  },
  // An answer from the records names only customers and vendors that are in the records (or the question).
  'names-in-records': (out, { facts = '', question = '', customers = [], vendors = [] }) => {
    const outSk = normalise(out).sk;
    return [...customers, ...vendors].every((p) => !namedAt(outSk, p) || mentions(facts, p) || mentions(question, p));
  },
};

/** Runs the named checks; returns the name of the first that failed, or null. */
export function failedCheck(names, out, context = {}) {
  for (const name of names) if (!CHECKS[name](out, context)) return name;
  return null;
}

// Kept for the conductor and older callers: an agent line may use only names and numbers the family said.
export const trustLine = (line, heard, { customers = [], vendors = [] } = {}) =>
  !failedCheck(['numbers-said', 'names-said'], line, { heard, customers, vendors });
export const keepsNumbers = (from, to) => CHECKS['keeps-numbers'](to, { source: from });
export const keepsSlots = (from, to) => CHECKS['keeps-slots'](to, { source: from });
