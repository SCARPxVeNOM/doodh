import { findAmount, findQuantity, matchCustomer, NOT_A_NAME, normalise, numAt, parseCommand } from './parser.js';

const HOUR = 3600_000;
const DAY = 24 * HOUR;
const IST = 5.5 * HOUR;

// All word lists below are in skel() spelling: "bhains" is bains, "doodh" is dud, "chahiye" is cahie.
const BAZAAR = /^(?:bajar|mandi|market|markit)$/;
const POST = /^(?:post|posting|listing)$/;
const MILK = /^(?:dud|milk)$/;
const COW = /^(?:gai|gaya?i|cov|kau)$/;
const BUFFALO = /^(?:b[ae]i?ns|bafalo|bufalo)$/;
const SELL = /^(?:bec|bec(?:a|e|i|o|na|ne|ni|ana|ane|ani|ta|te|ti|unga|enge|oge|ega|egi|diya|kar)|bik|bik(?:a|e|i|na|ne|au|ri|ega|gaya)|sel|seling|seler|sale)$/;
const BUY = /^(?:karid\w*|buy|buying|buyer)$/;
const WANT = /^(?:cahi?e|cahia|cah?iy?en?)$/; // "chahiye", "chaiye", "chahiyen"; not "chai"
const OTHER_GOODS = /^(?:dahi|panir|gi|makan|mava|mavaa|koya|cac|butar)$/;
// Words that mean this is about a household's account, even beside "bik gaya" or "chahiye".
const KHATA = /^(?:ekstra|extra|hisab|bil|payment|pement|grahak|grahako|customer|kastamar|kompensation|compensation|rasid|receipt|delivery|dilivari)$/;
const MONEY = /^(?:rs|rupa?y?e?|rupa[iy]?[ey]|rupis?|rupi?ya|pais[ae]|cash|kaish|upi)$/;
const RATE = /^(?:rate|ret|bav|dam|kimat)$/;
const LITRE = /^(?:litre|liter|litr|ltr|lt|l|litar|kilo|kg|litres|liters|ltrs|kilos)$/;
// Small words one letter away from a real name: "lena" and Leena, "raha" and Raja, "diya" and Diya.
const SMALL = new RegExp(`^(?:${[
  'len[aie]|lo|li?[ay]a|lie|dia|diya|die|den[aie]|de|do|dij?ie|mil(?:a|e|i|na|ne|ega|enge)?|kar(?:o|na|ne|ke|ta|te|ega)?|gaya|ga[iy]e?|jay?eg[aie]|ja[na]*|uta|aya|aye',
  'rah?[aei]|rok(?:o|a|na|do)?|bac(?:a|e|i|na|gaya)?|bata(?:o|na|do|ie|iye)?|bat|dika\\w*|dund\\w*|ch?o[dr]\\w*|hata\\w*|badal\\w*|badl\\w*|bada\\w*|gata\\w*|cal(?:o|u|a|na|ega)?|suru|band|katam|post|posting',
  'hai|he|ho|hu[aei]?|ta|ti|te|koi|kaun|kon|kab|kaha|kahan|kya|kit(?:a?n[aei]|ni)|kis(?:i|e|a?ko|a?ka|a?ke|a?ki|a?ne)?|mera|mer[ei]|apn[aei]|hamar[aei]|muje|mujko|ham|hame|hamko|hamen|ap|apk[aei]|apko|me|mein|main|par|pe|pas|aspas|najdik',
  'unko|usko|isko|inko|unka|uska|iska|pehl[aei]|pahal[aei]|pahl[aei]|dusr[aei]|tisr[aei]|agl[aei]|agal[aei]|val[aei]|sab|sabi|sabk[aei]|sabko|sar[aei]|pur[aei]|aur|ya|tak|baje|gant[ae]',
  'bajar|mandi|market|markit|dukan|dairi|deiri|location|jagah|fat|fait|kal|aj|parso|paraso|parason|subah|sam|rat|dopahar|taja|aca|abi|jaldi|blo[ck]+|report|fon|call|busi|busy|biji',
].join('|')})$`);
// Regular needs, refusals and totals are khata talk: "roz 1 litre chahiye", "doodh nahi chahiye", "kitna doodh becha".
const REGULAR = /^(?:roj|rojana|har|nahi|nahin|mat|unko|usko|inko|isko|kita?n[aie])$/;
const TITLE = /^(?:ji|bai|baia|didi|anti|uncle|sahab|sab)$/;
const PERSON_NEXT = /^(?:ko|ka|ki|ke|ne|se)$/;

export const isSmall = (w) => NOT_A_NAME.has(w) || [SMALL, BAZAAR, POST, MILK, COW, BUFFALO, SELL, BUY, WANT, OTHER_GOODS, KHATA, MONEY, RATE, LITRE, REGULAR].some((re) => re.test(w)) || numAt([w], 0) !== null;

// A grahak said by name. An everyday word is a name only when it is spelt the same and "ko / ka / ne" follows: "Diya ko", not "das litre diya".
export function namedIn(sk, people) {
  if (!people.length) return { customer: null, candidates: [] };
  const parts = new Set(people.flatMap((c) => normalise(c.name).sk));
  const after = (i) => PERSON_NEXT.test((TITLE.test(sk[i + 1] || '') ? sk[i + 2] : sk[i + 1]) || '');
  return matchCustomer(sk.filter((w, i) => !isSmall(w) || (parts.has(w) && after(i))), people);
}

// "Ramesh ko", "Sharma ji ne": a person, known or not.
export const someone = (sk, marker = /^(?:ko|ne)$/) => sk.some((_, i) => {
  if (!marker.test(sk[i + 1] || '')) return false;
  const w = TITLE.test(sk[i]) && i > 0 ? sk[i - 1] : sk[i];
  return /^[a-z]{3,}$/.test(w) && !isSmall(w);
});

// Hindi script keeps a vowel that Hinglish drops: "अगला" is agala. Both spellings are tried.
const shorter = (w) => (w.length >= 5 ? w.replace(/([^aeiou])a([^aeiou][aeiou]+)$/, '$1$2') : w);
export function heard(text) {
  const { sk } = normalise(text);
  const alt = sk.map(shorter);
  return { sk, any: (re) => sk.some((w) => re.test(w)) || alt.some((w) => re.test(w)), says: (re) => re.test(sk.join(' ')) || re.test(alt.join(' ')) };
}

const ml = (litres) => Math.round(litres * 1000);

const MORE_OR_LESS = { sade: 0.5, sava: 0.25, paune: -0.25 };
const PART_OF_ONE = { ada: 0.5, half: 0.5, pav: 0.25, pao: 0.25, ded: 1.5, der: 1.5, dai: 2.5 };
const SCALES = [[/^(?:hajar|thousand)$/, 1000], [/^(?:sau|so|hundred)$/, 100]];

// One number however it is said: "8", "sadhe aath", "dedh sau", "do sau pachas", "sadhe teen sau", "sau".
export function numberAt(sk, i) {
  const small = (at) => {
    const more = MORE_OR_LESS[sk[at]];
    if (more !== undefined) {
      const n = numAt(sk, at + 1);
      return n !== null ? { n: n + more, len: 2 } : more === 0.5 ? null : { n: 1 + more, len: 1 };
    }
    const n = PART_OF_ONE[sk[at]] ?? numAt(sk, at);
    return n === null ? null : { n, len: 1 };
  };
  let at = i;
  let total = 0;
  for (const [word, size] of SCALES) {
    const times = small(at) || (word.test(sk[at] || '') && !/^so$/.test(sk[at]) ? { n: 1, len: 0 } : null);
    if (times && word.test(sk[at + times.len] || '')) { total += times.n * size; at += times.len + 1; }
  }
  const rest = small(at);
  if (!total) return rest;
  // "paanch sau do": give five hundred, not 502.
  const counts = rest && rest.n < 100 && (!/^(?:do|sat|tin)$/.test(sk[at]) || LITRE.test(sk[at + 1] || '') || MONEY.test(sk[at + 1] || ''));
  return counts ? { n: total + rest.n, len: at + rest.len - i } : { n: total, len: at - i };
}

function quantityIn(sk) {
  for (let i = 0; i < sk.length; i++) {
    const n = numberAt(sk, i);
    if (n && LITRE.test(sk[i + n.len] || '')) return { ml: ml(n.n), index: i, len: n.len + 1 };
  }
  const q = findQuantity(sk);
  return q && { ml: ml(q.qty), index: q.index, len: q.len };
}

const PART = [[/^(?:subah|savere|sabah|morning)$/, 'am'], [/^(?:dopahar|dopehar)$/, 'noon'], [/^(?:sam|evening)$/, 'pm'], [/^(?:rat|rat ko|night)$/, 'night']];
const partOf = (w) => PART.find(([re]) => re.test(w || ''))?.[1] ?? null;
const DEFAULT_HOUR = { am: 10, noon: 14, pm: 20, night: 22 };

const WEEKDAY = [/^(?:ravi|it|et)a?var$|^sunday$/, /^som[aw]?var$|^mon?dai$|^monday$/, /^mangala?var$|^tuesda[iy]$/, /^buda?var$|^vednesda[iy]$/, /^guruvar$|^tursda[iy]$/, /^sukra?a?var$|^frida[iy]$/, /^saniva?r$|^saturda[iy]$/];

// "kal subah aath baje tak", "aaj shaam", "do ghante mein". Returns { at, used, slot }; at is null when no time was said.
export function findDeadline(sk, now) {
  const used = [];
  let slot = null;
  let part = null;
  let day = null;
  let hour = null;
  let minute = 0;
  const which = (i) => partOf(sk[i]) && /^(?:ka|ke|ki|vala|vale)$/.test(sk[i + 1] || ''); // "subah ka doodh" is which milk, not when
  const today = new Date(now + IST).getUTCDay();
  for (let i = 0; i < sk.length; i++) {
    const p = partOf(sk[i]);
    if (p) {
      if (which(i) && (p === 'am' || p === 'pm')) slot = p === 'am' ? 'morning' : 'evening';
      else part ??= p;
    }
    if (!which(i + 1)) {
      if (/^(?:aj|today)$/.test(sk[i])) day ??= 0;
      if (/^(?:kal|tomorov)$/.test(sk[i])) day ??= 1;
      if (/^(?:paraso|parason|parso|parson)$/.test(sk[i])) day ??= 2;
      const named = WEEKDAY.findIndex((re) => re.test(sk[i]));
      if (named >= 0) day ??= (named - today + 7) % 7;
    }
    if (used.includes(i)) continue;
    const n = numberAt(sk, i);
    if (!n) continue;
    const span = (len) => Array.from({ length: len }, (_, k) => i + k);
    if (/^(?:gante|ganta|hour|hours)$/.test(sk[i + n.len] || '')) return { at: now + n.n * HOUR, used: span(n.len), slot };
    const clock = /^\d{1,2}\.\d\d$/.test(sk[i]) ? sk[i].split('.').map(Number) // "8.30 baje"
      : /^\d{1,2}$/.test(sk[i]) && /^[0-5]\d$/.test(sk[i + 1] || '') ? [Number(sk[i]), Number(sk[i + 1])] : null; // "8:30"
    const len = clock && !sk[i].includes('.') ? 2 : n.len;
    const unit = sk[i + len] || '';
    if (hour === null && n.n <= 24 && (/^(?:baje|baj|bje|am|pm)$/.test(unit) || (clock && unit === 'tak'))) {
      hour = clock ? clock[0] : Math.floor(n.n);
      minute = clock ? clock[1] : Math.round((n.n % 1) * 60);
      used.push(...span(len));
      if (unit === 'am' || unit === 'pm') part = unit;
    }
  }
  if (hour === null && part === null && day === null) return { at: null, used, slot };
  const midnight = Math.floor((now + IST) / DAY) * DAY - IST;
  const at = (d, h) => midnight + d * DAY + h * HOUR + minute * 60_000;
  const first = (hours) => {
    if (day !== null) return at(day, hours.find((h) => at(day, h) > now) ?? hours[0]);
    return [0, 1].flatMap((d) => hours.map((h) => at(d, h))).find((time) => time > now);
  };
  if (hour === null) return { at: first([part ? DEFAULT_HOUR[part] : 20]), used, slot };
  if (hour > 12 || part === 'am') return { at: first([hour === 12 && part === 'am' ? 0 : hour]), used, slot };
  if (part === 'pm') return { at: first([hour % 12 + 12]), used, slot };
  if (part === 'noon') return { at: first([hour <= 4 ? hour + 12 : hour]), used, slot };
  if (part === 'night') return { at: first([hour === 12 ? 24 : hour <= 4 ? hour + 24 : hour + 12]), used, slot };
  // Only "aath baje": the next one today, or the working-hours one on a named day.
  if (day === null || day === 0) return { at: first([hour % 12, hour % 12 + 12].filter((h) => h > 0)), used, slot };
  return { at: first([hour >= 5 && hour < 12 ? hour : hour % 12 + 12]), used, slot };
}

function fatIn(sk) {
  const i = sk.findIndex((w) => /^(?:fat|fait)$/.test(w));
  if (i < 0) return { fat: null, used: [] };
  const good = (at, n) => (n && n.n > 0 && n.n < 20 ? { fat: n.n, used: Array.from({ length: n.len }, (_, k) => at + k) } : null);
  // "sadhe chhe fat", "chhe pratishat fat", else "fat 6". "10 litre fat 6" is not ten fat.
  for (const end of [i, /^(?:pratisat|percent|parsent)$/.test(sk[i - 1] || '') ? i - 1 : -1]) {
    for (let at = Math.max(0, end - 2); at < end; at++) {
      const n = numberAt(sk, at);
      const hit = n && at + n.len === end && good(at, n);
      if (hit) return hit;
    }
  }
  return good(i + 1, numberAt(sk, i + 1)) || { fat: null, used: [] };
}

// The rate: the number beside "rupaye" or "rate", said whole.
function rateIn(sk, taken) {
  for (let i = 0; i < sk.length; i++) {
    const n = taken.includes(i) ? null : numberAt(sk, i);
    if (!n || LITRE.test(sk[i + n.len] || '') || sk[i + n.len] === 'se') continue;
    if (MONEY.test(sk[i + n.len] || '') || (sk[i] !== 'do' && (RATE.test(sk[i - 1] || '') || MONEY.test(sk[i - 1] || '')))) return n.n;
  }
  return findAmount(sk, { exclude: taken })?.amount ?? null;
}

// Where the two vendors will meet: "Mandi chowk par milenge", "milne ki jagah bus stand", "Bazaar mein milna".
// Returns the place as it was said, or null. ("Mil gaya" and "mila" are a pickup, never a meeting.)
const MEET_VERB = /^(?:milenge|milege|milna|milo|milunga|milungi|milte|milenga)$/;
const MEET_STOP = /^(?:badlo|badal|badlna|cange|ab|nayi|naya|ko|ka|ki|ke|se|hum|ham|vahan|vaha|yahan|aap|tum|par|pe|mein|me|hai|hain|tak|baje|aur|doodh|dud|litre|liter|kal|aj|subah|sam|rat|post|bechna|kharidna|cahie)$/;
export function meetIn(text) {
  const { sk, raw } = normalise(text);
  // Said in Hindi script, the place comes back with its long vowels doubled ("Mandee"): written as people write it.
  const hindi = /[\u0900-\u097F]/.test(text);
  const cap = (w) => w.map((x) => (hindi ? x.replace(/ee/g, 'i').replace(/oo/g, 'u').replace(/aa/g, 'a') : x)).join(' ').replace(/(^|\s)(\p{L})/gu, (_m, a, b) => a + b.toUpperCase()) || null;
  const words = (from, step) => {
    const out = [];
    for (let i = from; i >= 0 && i < sk.length && out.length < 4; i += step) {
      if (MEET_STOP.test(sk[i]) || numberAt(sk, i) || /\d/.test(sk[i])) break;
      if (step < 0) out.unshift(raw[i]); else out.push(raw[i]);
    }
    return out;
  };
  const jagah = sk.findIndex((w, i) => /^(?:jagah|jaga|location)$/.test(w) && /^(?:milne|milan|pickup)$/.test(sk[i - 2] || sk[i - 1] || ''));
  const verb = sk.findIndex((w) => MEET_VERB.test(w));
  if (jagah >= 0 && (verb < 0 || verb < jagah)) return cap(words(jagah + 1, 1));
  if (verb < 0) return null;
  // "<place> par milenge": the words before "par"; "milna <place> par": the words after the verb.
  if (/^(?:par|pe|mein|me)$/.test(sk[verb - 1] || '')) return cap(words(verb - 2, -1));
  const after = words(verb + 1, 1);
  return after.length && /^(?:par|pe|mein|me)$/.test(sk[verb + 1 + after.length] || '') ? cap(after) : null;
}

// Everything a Bazaar sentence can say about milk, in one place: also used for spoken answers and edits.
export function milkDetails(text, now) {
  const { sk } = normalise(text);
  const time = findDeadline(sk, now);
  const { fat, used } = fatIn(sk);
  const taken = [...time.used, ...used];
  // "sadhe aath baje tak 10 litre": the time and the fat are not litres.
  const amount = quantityIn(sk.map((w, i) => (taken.includes(i) ? '-' : w)));
  if (amount) for (let i = 0; i < amount.len; i++) taken.push(amount.index + i);
  const money = sk.some((w) => MONEY.test(w) || RATE.test(w)) ? rateIn(sk, taken) : null;
  return {
    ml: amount?.ml ?? null, expiresAt: time.at, slot: time.slot, fat, pricePaise: money ? Math.round(money * 100) : null,
    milk: sk.some((w) => COW.test(w)) ? 'cow' : sk.some((w) => BUFFALO.test(w)) ? 'buffalo' : null,
    meet: meetIn(text),
  };
}

// "5 litre badha do" adds, "5 litre kam karo" takes away; "badha kar 35 litre kar do" names the new total.
export function changeBy(text) {
  const { says } = heard(text);
  if (says(/\b(?:bada|gata|kam) ?(?:kar|ke) (?:\d|[a-z]+ (?:litre|liter|rup))/)) return 0;
  return says(/\b(?:bada|bara\b|barao\b|jod|jyada)/) ? 1 : says(/\b(?:kam|gata|hata)/) ? -1 : 0;
}

const command = (text, intent, more = {}) => ({ text, intent, customer: null, candidates: [], missing: [], ...more });

const ALERT = /^(?:al[ae]ra?ts?|alarat|notifi\w+)$/;
// "Paas mein doodh aaye to batana", "alert band karo". direction is this shop's own side, as in a post. null: not about alerts.
function alertIn(text, { sk, any, says }, what, board) {
  if (someone(sk.filter((w) => !ALERT.test(w)))) return null;
  const named = any(ALERT);
  const off = (named && says(/\b(?:band|rok|hata|off|mat|nahin?|cancel|stop)/)) || says(/\bbatana band\b/);
  if (off) return command(text, 'bazaar_alert', { on: false });
  if (any(KHATA) || any(/^(?:nahin?|mat|kita?n[aie]|kam)$/)) return null;
  // "Sharma ji doodh lene aaye to", "doodh mila to": one household, or something already over.
  if (sk.some((w) => w !== 'sab' && TITLE.test(w)) || says(/\b(?:mila|liya|aya|diya) to\b/)) return null;
  const tellMe = says(/\b(?:to|tab|jab)\b.*\b(?:batana|bata de|bata dij|kabar|inform|alert)/) || says(/\b(?:batana|kabar kar\w*) jab\b/);
  const about = any(MILK) || any(BUY) || board;
  if (!(tellMe && about) && !(named && (about || !any(MONEY)))) return null;
  if (named && !tellMe && says(/\bhai\b/) && !any(WANT)) return command(text, 'bazaar_alert', { on: null });
  const buyers = (any(BUY) || (any(WANT) && !says(/\bal[ae]ra?ts? cah/)) || says(/\blen[ae] val/)) && !says(/\b(?:muje|mujko|ham|hame|hamko|hamen)\b.*\b(?:cahi|karidna)/);
  return command(text, 'bazaar_alert', { on: true, direction: buyers ? 'sell' : any(MILK) ? 'buy' : null, milk: what.milk });
}

// Decides between khata and Bazaar (spec section 3). Returns null for the khata, or a Bazaar command.
// openPosts are this business's own posts; they decide whether "das litre diya" is a question.
export function parseBazaar(text, { customers = [], openPosts = [], now }) {
  const { sk, any, says } = heard(text);
  // "Bazaar Road", "Bazaar wale Ramu" and "post office" are places, not the Bazaar.
  const bazaar = sk.some((w, i) => BAZAAR.test(w) && !/^(?:road|rod|gali|cauk|vale|vala|vali)$/.test(sk[i + 1] || '')) || says(/\b(?:bajar|mandi|market) vali (?:post|entri)\b/);
  const post = sk.some((w, i) => POST.test(w) && !/^(?:of+i[sc]e?|apis|ofis)$/.test(sk[i + 1] || ''));
  const what = milkDetails(text, now);

  // A known grahak is named: the khata, always.
  const known = namedIn(sk, customers);
  if (known.customer || known.candidates.length) return null;

  const alert = alertIn(text, { sk, any, says }, what, bazaar || post);
  if (alert) return alert;

  // Comparing prices: "sabse sasta doodh kaun de raha hai", "rate compare karo", "sabse zyada rate kaun dega".
  const cheap = says(/\b(?:sast\w*|sabse kam (?:rate|ret|dam|bav|kimat)|kam (?:rate|ret|dam|bav) (?:vala|vale|par)|compare|kampair|tulna|rate (?:mila|dika|bata|tulna))/);
  const dear = says(/\bsabse (?:jyada|jada|adik|aca|uca|unca|mahanga) (?:rate|ret|dam|bav|kimat|paise)/);
  if ((cheap || dear) && (any(MILK) || bazaar || post || any(SELL) || any(BUY)) && !any(KHATA)) {
    return command(text, 'bazaar_find', { direction: dear ? 'buy' : 'sell', milk: what.milk, ml: what.ml, km: 5, sort: dear ? 'price_high' : 'price', seen: [], matches: [], focus: null });
  }
  // "Milne ki jagah badlo, ab bus stand": where to meet, on one's own post.
  if (what.meet && says(/\b(?:badal|badl|cange|nayi|naya|ab)\b/) && !any(WANT) && !says(/\bbec(?:na|ne|ni)\b/)) {
    return command(text, 'bazaar_edit', { postId: null, by: 0, milk: what.milk, ml: null, pricePaise: null, expiresAt: null, meet: what.meet });
  }

  // Sentences about the Bazaar itself.
  if (bazaar && says(/\b(?:bajar|mandi|market) (?:ko |se |mein |me )*(?:ch?o[dr]|leave|band kar|nikal|hat|bahar)/)) return command(text, 'bazaar_leave');
  if (says(/(?:^|\b(?:mer[ai]|apn[ai]|hamar[ai]|dukan k[ai]) )(?:jagah|location|lokeshan|loketion|adres) (?:bad[ae]?l|cange)/)) return command(text, 'bazaar_place');
  if (says(/\bblo[ck]+ (?:hata|kol|nikal|kolo)|unblo[ck]/)) return command(text, 'bazaar_unblock');
  if (says(/\bblo[ck]+ ?kar/)) return command(text, 'bazaar_block', { postId: null });
  if (post || bazaar) {
    if (says(/\b(?:vapas l|vapis l|undo)/)) return command(text, 'bazaar_undo', { pickup: null });
    if (says(/\bphir se|fir se|calu|suru|resume|kol do/) && post) return command(text, 'bazaar_hold', { kind: 'resume', milk: what.milk, postId: null });
    if (says(/\b(?:rok|pause)/) && post) return command(text, 'bazaar_hold', { kind: 'pause', milk: what.milk, postId: null });
    const oneOf = says(/\bval[ie] post/); // "20 litre wali post" says which one
    const change = (what.ml && !oneOf) || any(RATE);
    if (says(/\b(?:band kar|hata|delete|dilit|katam|nikal)/) && post && !change) return command(text, 'bazaar_hold', { kind: 'close', milk: what.milk, postId: null });
    if (post && says(/\b(?:kar|bad[ae]?l|bada|bara\b|barao\b|gata|hata|jod|cange)/) && (oneOf || (!any(SELL) && !any(BUY))) && !says(/\bpost karo?\b|post kar do\b/)) {
      return command(text, 'bazaar_edit', { postId: null, by: changeBy(text), milk: what.milk, ml: what.ml, pricePaise: what.pricePaise, expiresAt: what.expiresAt, meet: what.meet });
    }
    if (says(/\b(?:kita?n[aie]|kya|bac[aie]|status|batao|dikao)\b/) && !any(WANT) && (post || says(/\bkita?n[aie]\b.*\b(?:bac[aie]|bik)/))) return command(text, 'bazaar_balance');
  }

  const surplus = says(/\be\w*[kx]s?\w*tra\b/) && any(/^bec(?:na|ne|ni)$/) && !sk.some((w) => KHATA.test(w) && !/tra$/.test(w)); // "extra doodh hai, bechna hai"
  if (any(KHATA) && !bazaar && !surplus) return null;
  if (any(MONEY) && !what.ml && !bazaar) return null;
  if (any(REGULAR) && !bazaar) return null;
  // "2 litre zyada chahiye", "Sharma ji ke yahan 2 litre": a household's need, not a shop's order.
  if (!bazaar && !any(SELL) && !any(BUY) && any(WANT) && (any(/^(?:jyada|jada|adik|aur)$/) || says(/\bke (?:yaha|yahan|gar)\b/))) return null;

  const sold = says(/\b(?:bik (?:gaya|gai|gaye|cuk)|bik[aei]\b|bikgaya|bec (?:d[ie]|cuk)|bec[ae]\b|becdiya)/);
  const bought = says(/\b(?:karid (?:l|cuk)|karid[aei]\b)/);
  const gave = says(/\b(?:diya|dia|die|de d|le gay|le gai|ut gaya)/);
  const got = says(/\b(?:mila|mile|mil ga\w+|liya|lia|aya)\b/);
  const trade = bazaar || any(SELL) || any(BUY);

  if (any(OTHER_GOODS) && !any(MILK) && (trade || any(WANT))) return command(text, 'bazaar_info', { say: 'Bazaar mein abhi sirf doodh hai.' });

  let found = null;
  const asking = any(/^(?:kaun|kon|kiske|kisko|kahan|kaha|milega|dund\w*|dikao|dikaiye|batao|bataiye|koi|search)$/) || (bazaar && !what.ml && any(/^(?:kya|rate|ret|bav)$/));
  if (sold || bought || (what.ml && (gave || got) && !any(WANT) && !says(/\bbec(?:na|ne|ni)\b/))) {
    const direction = sold || (!bought && gave) ? 'sell' : 'buy';
    const clear = sold || bought || bazaar;
    if (!clear && !openPosts.some((p) => p.direction === direction)) return null;
    if (!clear && someone(sk)) return null; // "Ramesh ko das litre diya": the khata asks who Ramesh is
    found = command(text, 'bazaar_pickup', { direction, ml: what.ml, all: any(/^(?:sab|sara|pura|puri|sari)$/) && !what.ml, milk: what.milk, postId: null });
    if (!clear || (someone(sk) && !bazaar)) return command(text, 'bazaar_which', { past: direction, then: found });
    return found;
  }
  const near = any(/^(?:pas|najdik|aspas)$/);
  const spare = what.ml && any(MILK) && says(/\bbac[aie]? (?:hai|he|hua|gaya)\b/); // "20 litre doodh bacha hai"
  if (asking && !spare && (trade || (any(WANT) && any(MILK) && says(/\b(?:kisko|koi|kaun)\b/)) || (any(MILK) && (near || any(/^(?:kiske|milega|dund\w*|kahan|kaha)$/))))) {
    const buyers = says(/\b(?:karidar|buyer|karidn?e? ?val[ae]|lene val[ae]|kisko|kaun karid|koi karid)/);
    found = command(text, 'bazaar_find', { direction: buyers ? 'buy' : 'sell', milk: what.milk, ml: what.ml, km: 5, seen: [], matches: [], focus: null });
  } else if (trade || (post && what.ml) || (any(WANT) && any(MILK)) || (what.ml && any(WANT)) || spare || (what.ml && any(MILK) && says(/\blen[aie] hai\b/))) {
    const direction = any(SELL) || spare ? 'sell' : any(BUY) || any(WANT) || says(/\blen[aie]\b/) ? 'buy' : null;
    found = command(text, 'bazaar_post', { direction, ...what });
  }
  // "Kal kisko doodh chahiye": tomorrow's deliveries, or buyers?
  const deliveries = found?.intent === 'bazaar_find' && !trade && says(/\bkisko\b/) && sk.some((w) => /^(?:kal|aj|parso|paraso)$/.test(w) || partOf(w));
  if (found && (deliveries || someone(sk)) && !bazaar) return command(text, 'bazaar_which', { past: null, then: found });
  return found;
}

// "Wapas lo" with no name: the khata and the Bazaar both understand it, so the newer save wins.
export const isBareUndo = (text) => { const c = parseCommand(text, { customers: [], today: '2026-01-01' }); return c.intent === 'undo_last' && !c.heardName; };
