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
