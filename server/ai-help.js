import { READ_ONLY } from './actions.js';
import { lev, normalise, parseCommand, spokenNumbers } from './parser.js';
import { isSmall, namedIn, parseBazaar } from './voice-router.js';

// All patterns below are in skel() spelling: "chhod" is chod, "shayad" is sayad.
const CUT = 'ch?o[dr] ?a?(?:kar|ke)';
const AS_NAME = '(?! (?:ko|ne|ka|ki|ke|se|ji)\\b)'; // Magar ne, Sayyad ko: a person
// Words that turn a sentence round or split it in two. The rules skip them, so a sentence that has one
// can be read confidently and wrongly: "Ramesh ko kal mat dena agar woh phone kare".
const TURN = new RegExp(`\\b(?:agar|yadi|jab tak|tabi|lekin|(?:magar|sayad)${AS_NAME}|ya|pata nahin?|dusa?re din|din ${CUT}|ke bina|if|unles|but|maybe|every other|alternate)\\b`);
// "Ramesh ko chhod kar sabko" means everyone but Ramesh. Not "shahar chhod kar chale gaye".
const EXCEPT = new RegExp([`\\b${CUT}\\b.*\\b(?:sab|baki)`, `(?<!\\b(?:gar|gav|gaon|sahar|sehar|saher)) ko ${CUT}\\b`, `\\b(?:ga(?:a?[iy]|ya?i)|b[ae]i?ns) ka dud ${CUT}\\b`,
  `\\bke (?:alava|siv(?:a|ai|aie|aye|ay))\\b${AS_NAME}`, '\\bexcept\\b'].join('|'));
const spelt = (text) => normalise(text).sk.join(' ');

export const isException = (text) => EXCEPT.test(spelt(text));
export const isDoubtful = (text) => TURN.test(spelt(text)) || isException(text);

// The rules may have misread it. A clear question changes nothing, so it is left alone.
export const mayMisread = (text, cmd) => isException(text) || (isDoubtful(text) && !(READ_ONLY.has(cmd.intent) && !cmd.missing.length));
const unclear = (cmd) => cmd.intent === 'unknown' || (cmd.missing.includes('customer') && !cmd.candidates?.length);
export const needsAi = (text, cmd) => unclear(cmd) || mayMisread(text, cmd);
// Only a sentence the rules could not place may be answered as an open question.
export const mayAnswer = unclear;

// The Indian scripts share one layout, so a name in Bengali or Telugu is compared letter by letter as Hindi.
const SAME = { '\u0929': 'न', '\u0931': 'र', '\u0934': 'ल', '\u0946': 'े', '\u094A': 'ो', '\u090E': 'ए', '\u0912': 'ओ' }; // southern letters Hindi lacks
export const asHindi = (text) => text.replace(/[\u0980-\u0D7F]/g, (c) => { const h = String.fromCharCode(0x0900 + (c.charCodeAt(0) & 0x7F)); return SAME[h] || h; });
// Some languages join the ending to the name: "रमेशला" and "রমেশকে" are Ramesh ko. "Rameshwar" is someone else.
const ENDING = /^[ae]?(?:la|ne|na|ni|no|nu|n|ke|ki|ka|ko|ku|k|er|r|c[aei]|cya|bai|ben|vin|in|ai|uku|ku?ku|inu)$/;
const near = (w, part) => w === part || (part.length >= 4 && w.length >= 3 && lev(w, part) <= 1);
const joined = (w, part, same) => part.length >= 3 && ENDING.test(w.slice(part.length)) && same(w.slice(0, part.length), part);
// How well a spoken word fits a name: 3 the same, 2 the same with an ending, 1 one letter off, 0 not at all.
const fit = (w, part) => (w === part ? 3 : joined(w, part, (a, b) => a === b) ? 2 : near(w, part) || joined(w, part, near) ? 1 : 0);
const isWord = (w) => /^[a-z]{3,}$/.test(w || '') && !isSmall(w);

// Where this person is named, and how well: { at, fit }, or null. A surname alone is enough ("Sharma ji"), unless
// another first name stands before it: "Suresh Kumar" is not Amit Kumar.
export function namedAt(sk, person) {
  const [first, ...rest] = normalise(person.name).sk;
  const small = (w, i) => isSmall(w) && !(w === first && namedIn(sk.slice(i, i + 3), [person]).customer); // "Diya ko", not "diya"
  const best = (score) => sk.reduce((top, w, at) => {
    const f = /^[a-z]{2,}$/.test(w) && !small(w, at) ? score(w, at) : 0;
    return f > (top?.fit || 0) ? { at, fit: f } : top;
  }, null);
  return best((w) => fit(w, first)) || best((w, at) => (isWord(sk[at - 1]) ? 0 : Math.max(0, ...rest.map((part) => fit(w, part)))));
}

// The AI may tidy a name, never choose one. Anyone it picked who was not clearly named is asked about.
function checkNames(sk, khata, customers) {
  const { customer } = khata;
  const said = customers.flatMap((c) => { const hit = namedAt(sk, c); return hit ? [{ id: c.id, name: c.name, ...hit }] : []; });
  if (customer) {
    const me = said.find((c) => c.id === customer.id);
    const rivals = said.filter((c) => c.id !== customer.id && (!me || (c.at === me.at && c.fit >= me.fit))); // the same word fits them too
    if (me && (!rivals.length || namedIn(sk, customers).customer?.id === me.id)) return khata;
    const candidates = [...rivals, customer].sort((a, b) => a.id - b.id).map(({ id, name }) => ({ id, name }));
    return { ...khata, customer: null, candidates, missing: ['customer', ...khata.missing.filter((m) => m !== 'customer')] };
  }
  if (khata.intent === 'add_customer') {
    const named = !khata.name || normalise(khata.name).sk.every((part) => sk.some((w) => fit(w, part)));
    return named ? khata : { ...khata, name: null, missing: ['name', ...khata.missing] };
  }
  return said.length && !khata.missing.includes('customer') ? null : khata; // a name was said and the line lost it
}

const figures = (text) => normalise(text).sk.filter((w) => /^\d+(?:\.\d+)?$/.test(w)).map(Number);
// A figure was said that the line left out, in digits or as the largest number in words.
function lostFigure(text, line) {
  const kept = spokenNumbers(line);
  const all = [...spokenNumbers(text)];
  return figures(text).some((n) => !kept.has(n)) || (all.length > 0 && !kept.has(Math.max(...all)));
}

// Asks the AI to restate a sentence, then reads that line with the same rules as everything else.
// known: every grahak, stopped ones too; none of them may end up in the Bazaar.
// Returns { book: 'khata' | 'bazaar', command } or { status }: off, unavailable, question or not-understood.
export async function askAi(text, { rephrase, customers, known = customers, openPosts = [], today, now }) {
  if (!rephrase) return { status: 'off' };
  if (isException(text)) return { status: 'not-understood' }; // no form can hold "everyone except"
  const r = await rephrase(text, { customers, today });
  if (!r.text) return { status: r.status, refused: r.refused };
  const line = r.text;
  const { sk } = normalise(asHindi(text));
  const keep = (cmd) => ({ ...cmd, text, aiText: line, ...((isDoubtful(text) || lostFigure(asHindi(text), line)) && { unsure: true }) });

  const bazaar = parseBazaar(line, { customers, openPosts, now });
  if (bazaar) {
    if (known.some((c) => namedAt(sk, c))) return { status: 'not-understood' }; // a named grahak is always the khata
    const then = keep(bazaar);
    // A post is public and the AI chose the book, so the person confirms it.
    if (!['bazaar_post', 'bazaar_pickup'].includes(bazaar.intent)) return { book: 'bazaar', command: then };
    return { book: 'bazaar', command: { text, aiText: line, intent: 'bazaar_which', customer: null, candidates: [], missing: [], past: null, then } };
  }
  const khata = parseCommand(line, { customers, today });
  const checked = khata.intent === 'unknown' ? null : checkNames(sk, khata, customers);
  return checked ? { book: 'khata', command: keep(checked) } : { status: 'not-understood', refused: line };
}
