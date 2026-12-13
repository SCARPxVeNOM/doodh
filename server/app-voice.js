// The app itself, by voice: every screen, every setting, and the housekeeping buttons. The phone
// carries out what this returns (open a page, change the theme, sign out); nothing here touches the khata,
// except the two resets, which are saved only after "haan" like any other change.
//
//   "Grahak page kholo", "Ramesh ka khata kholo", "kal ki delivery list dikhao", "Hisaab kholo",
//   "Log kholo", "wapas jao", "Bolo par chalo", "dark mode karo", "English mein sunna", "print karo",
//   "likhna hai", "chup ho jao", "logout karo", "main Bhai hoon", "notification chalu karo",
//   "ginti saaf karo", "demo data reset karo".

import { addDays, fmtDate } from './dates.js';
import { findDates, normalise } from './parser.js';
import { namedIn } from './voice-router.js';

const command = (text, more) => ({ text, intent: 'app_nav', customer: null, candidates: [], missing: [], ...more });

// In skel() spelling.
const OPEN = /\b(?:kol\w*|dika\w*|open|so|le calo|le jao|calo|jao|par jao|pe jao|pe calo|par calo|dekh\w*)\b/;
const PAGE = /\b(?:pej|page|skrin|screen|tab|panna|list)\b/;
const VIEWS = [
  ['speak', /\b(?:bolo|mik|mic|hom|home|suru|pehla) ?(?:pej|page|skrin|screen|tab)?\b/],
  ['delivery', /\b(?:deliv\w*|diliv\w*|round|raund)\b/],
  ['accounts', /\b(?:hisab|akaunt|accounts?) (?:pej|page|skrin|screen|tab|kol\w*)|\bhisab (?:wala|vala) (?:pej|page)/],
  ['log', /\b(?:log|famili log|family log|activity|aktiviti|kisne kya likha)\b/],
  ['customers', /\b(?:grahak|grahako|grahakon|kastamar|customers?) (?:ki |vala |wala )?(?:list )?(?:pej|page|skrin|screen|tab|kol\w*)/],
];
const SAY = {
  speak: 'Bolo khol rahe hain.', delivery: 'Delivery list khol rahe hain.', accounts: 'Hisaab khol rahe hain.',
  log: 'Family log khol rahe hain.', customers: 'Grahakon ki list khol rahe hain.',
};
const LANGS = [
  ['hinglish', /\b(?:hinglis|hinglish)\b/], ['hi-IN', /\b(?:hindi)\b/], ['en-IN', /\b(?:english|englis|inglis|inglish)\b/], ['od-IN', /\b(?:odia|oriya)\b/], ['mr-IN', /\bmarati\b/], ['bn-IN', /\bbangl?a\b|\bbengali\b/],
  ['ta-IN', /\btamil\b/], ['te-IN', /\btelugu\b/], ['gu-IN', /\bgujarati\b/], ['kn-IN', /\bkannada\b/], ['ml-IN', /\bmalayalam\b/], ['pa-IN', /\bpanjabi|punjabi\b/],
];

export function parseAppCommand(text, { customers = [], today, demoTools = false, privateMode = false }) {
  const { sk, raw } = normalise(text);
  const s = sk.join(' ');
  if (!s || sk.length > 12) return null;

  // Settings and controls.
  if (/\b(?:dark|darak|andhera|kala|raat vala) (?:mode?|theme|rang)\b/.test(s)) return command(text, { action: 'theme', theme: 'dark', say: 'Dark rang laga diya.' });
  if (/\b(?:lait|ligt|light|ujala|safed|din vala) (?:mode?|theme|rang)\b/.test(s)) return command(text, { action: 'theme', theme: 'light', say: 'Light rang laga diya.' });
  if (/\b(?:auto|fon jaisa|phone jaisa) (?:mode?|theme|rang)\b/.test(s)) return command(text, { action: 'theme', theme: 'auto', say: 'Rang phone jaisa rahega.' });
  if (/\b(?:sab|sabi|sabhi|sare|sari|har) (?:fon|phone|mobail|mobile|device)/.test(s)) return null; // "sab phone se logout karo": the family voice handles it
  if (/\b(?:log ?aut|logout|sain aut|sign ?out|bahar nikalo|account band)\b/.test(s)) {
    return command(text, privateMode ? { action: 'logout', say: 'Is phone se sign out kar rahe hain.' } : { action: 'none', say: 'Demo mein login nahi hota. Kaun bol raha hai, badalna ho to boliye: main Bhai hoon.' });
  }
  const me = s.match(/^(?:main|mai|me|mera nam|apna nam) ([a-z]+(?: [a-z]+)?) (?:hun|hu|hai|hoon|likho|rakho)$/);
  if (me && !privateMode && !namedIn(me[1].split(' '), customers).customer) {
    // The name as it was said ("Bhai"), not its sound-alike spelling ("bai").
    const at = s.slice(0, s.indexOf(me[1])).split(' ').filter(Boolean).length;
    const name = raw.slice(at, at + me[1].split(' ').length).join(' ').replace(/(^|\s)(\p{L})/gu, (_m, a, c) => a + c.toUpperCase());
    return command(text, { action: 'operator', name, say: `Theek hai, ab ${name} ke naam se likhenge.` });
  }
  const lang = /\b(?:bhasa|basa|language|lengvej|mein suna?|me suna?|mein bolu|me bolu|mein bolunga|mein bat)\b/.test(s) && LANGS.find(([, re]) => re.test(s));
  if (lang) return command(text, { action: 'language', lang: lang[0], say: 'Bhasha badal di. Ab mic dabakar boliye.' });
  if (/\b(?:print|prent|chap)\b.*\b(?:kar\w*|nikal\w*|do)\b|^print$/.test(s)) return command(text, { action: 'print', say: 'Print khol rahe hain.' });
  if (/\b(?:likna|likhna|lik kar|type karna|keyboard|kibord)\b/.test(s) && sk.length <= 5) return command(text, { action: 'typing', say: 'Likhne ka dabba khol diya.' });
  if (/^(?:cup|chup|bas|ruko|bas karo|cup ho jao|chup ho jao|cup raho|stop|band karo bolna)$/.test(s)) return command(text, { action: 'stop', say: '' });
  if (/\b(?:notifikesan|notification|notifi\w*)\b.*\b(?:calu|on|suru|kar)/.test(s)) {
    return command(text, privateMode ? { action: 'notifications', say: 'Phone notification ki ijazat maang raha hai. Allow dabaiye.' } : { action: 'none', say: 'Notification ke liye login wala app chahiye.' });
  }
  if (/\b(?:ginti|count|testing)\b.*\b(?:saf|clear|reset|mita)/.test(s)) return command(text, demoTools ? { action: 'reset_counts', save: true, say: 'Testing ki saari ginti mitegi. Sahi hai?' } : { action: 'none', say: 'Yeh ginti asli khate mein nahi mitti.' });
  if (/\bdemo\b.*\b(?:reset|saf|mita|naya)/.test(s)) {
    return demoTools ? command(text, { action: 'demo_reset', save: true, say: 'Demo ka saara data mitkar naya banega. Pakka?' }) : command(text, { action: 'none', say: 'Yeh data asli hai, isliye reset band hai.' });
  }
  if (/\b(?:vapas|vapis|piche|pice|back) (?:jao|calo|le calo|jaye)\b|^(?:back|piche)$/.test(s)) return command(text, { action: 'back', say: 'Peeche ja rahe hain.' });

  // Pages. One that names a grahak opens that grahak's own page.
  if (!OPEN.test(s) && !PAGE.test(s)) return null;
  const named = namedIn(sk, customers);
  // "Ramesh ka khata dikhao" is his bill, answered by the khata; "kholo" or "page" opens his page.
  if (named.customer && /\b(?:pej|page|profile|profail|calendar|kalendar)\b|\bkol\w*/.test(s) && !/\b(?:bil|parci|hisab|rasid|receipt)\b/.test(s)) {
    return command(text, { action: 'open', view: 'customers', customerId: named.customer.id, customer: named.customer, say: `${named.customer.name} ka page khol rahe hain.` });
  }
  if (named.customer || named.candidates.length) return null; // "Ramesh ka bill dikhao" and friends stay with the khata
  for (const [view, re] of VIEWS) {
    if (!re.test(s)) continue;
    if (view === 'delivery') {
      if (!/\b(?:list|pej|page|kol\w*|dika\w*|screen)\b/.test(s) || /\bkita?n[aie]\b/.test(s)) return null; // "kal kitna doodh jaana hai" is a question
      const d = findDates(sk, today, 'future');
      const date = d.start || d.dates[0] || today;
      return command(text, { action: 'open', view, date, say: `${date === today ? 'Aaj' : date === addDays(today, 1) ? 'Kal' : fmtDate(date)} ki delivery list khol rahe hain.` });
    }
    return command(text, { action: 'open', view, say: SAY[view] });
  }
  return null;
}
