// Rule-based parser for Hindi / Hinglish dairy instructions.
//
// Input can be Latin ("Ramesh ko agle 3 din doodh mat dena") or Devanagari
// ("रमेश को अगले तीन दिन दूध मत देना"), which is what hi-IN speech recognition returns.
// Output is a structured command. Anything unclear is listed in `missing`
// so the UI asks instead of guessing (PRD §7, §16).

import { addDays, dateRange, parseISO, toISO, monthOf } from './dates.js';

/* ---------------- Devanagari → Latin ---------------- */

const CONS = {
  'क': 'k', 'ख': 'kh', 'ग': 'g', 'घ': 'gh', 'ङ': 'n', 'च': 'ch', 'छ': 'chh', 'ज': 'j', 'झ': 'jh', 'ञ': 'n',
  'ट': 't', 'ठ': 'th', 'ड': 'd', 'ढ': 'dh', 'ण': 'n', 'त': 't', 'थ': 'th', 'द': 'd', 'ध': 'dh', 'न': 'n',
  'प': 'p', 'फ': 'ph', 'ब': 'b', 'भ': 'bh', 'म': 'm', 'य': 'y', 'र': 'r', 'ल': 'l', 'व': 'v', 'श': 'sh',
  'ष': 'sh', 'स': 's', 'ह': 'h', 'क़': 'k', 'ख़': 'kh', 'ग़': 'g', 'ज़': 'z', 'ड़': 'r', 'ढ़': 'rh', 'फ़': 'f', 'य़': 'y',
};
const VOWELS = {
  'अ': 'a', 'आ': 'aa', 'इ': 'i', 'ई': 'ee', 'उ': 'u', 'ऊ': 'oo', 'ऋ': 'ri', 'ए': 'e', 'ऐ': 'ai', 'ओ': 'o', 'औ': 'au', 'ऑ': 'o',
};
const MATRAS = {
  'ा': 'aa', 'ि': 'i', 'ी': 'ee', 'ु': 'u', 'ू': 'oo', 'ृ': 'ri', 'े': 'e', 'ै': 'ai', 'ो': 'o', 'ौ': 'au', 'ॉ': 'o',
};
const HALANT = '्';
const NUKTA = '़';

export function transliterate(text) {
  let out = '';
  const chars = [...text.normalize('NFC')];
  for (let i = 0; i < chars.length; i++) {
    let c = chars[i];
    if (chars[i + 1] === NUKTA) { c += NUKTA; i++; }
    if (CONS[c] !== undefined) {
      const next = chars[i + 1];
      out += CONS[c];
      if (next === HALANT) { i++; continue; }
      if (MATRAS[next] !== undefined) { out += MATRAS[next]; i++; continue; }
      // Inherent 'a' – dropped at word end (schwa deletion: रमेश → ramesh, not ramesha).
      const atWordEnd = next === undefined || !/[ऀ-ॿ]/.test(next) || next === 'ं' || next === 'ँ';
      if (!(atWordEnd && next !== 'ं' && next !== 'ँ')) out += 'a';
      continue;
    }
    if (VOWELS[c] !== undefined) { out += VOWELS[c]; continue; }
    if (c === 'ं' || c === 'ँ') { out += 'n'; continue; }
    if (c === 'ः') { out += 'h'; continue; }
    if (c === '।') { out += '.'; continue; }
    if (c >= '०' && c <= '९') { out += String(c.charCodeAt(0) - 0x0966); continue; }
    out += c;
  }
  return out;
}

// Phonetic "skeleton" so doodh / dudh / दूध, shaam / sham / शाम all compare equal.
export function skel(word) {
  return word.toLowerCase()
    .replace(/[^a-z0-9]/g, '')
    .replace(/ph/g, 'f')
    .replace(/w/g, 'v')
    .replace(/z/g, 'j')
    .replace(/ee|ii|y(?=$)/g, 'i')
    .replace(/oo|uu/g, 'u')
    .replace(/([bcdgjklmnprstv])h/g, '$1')
    .replace(/(.)\1+/g, '$1')
    .replace(/aa/g, 'a');
}

/* ---------------- Vocabulary ---------------- */

const NUM_WORDS = {
  ek: 1, one: 1, do: 2, two: 2, teen: 3, tin: 3, three: 3, char: 4, chaar: 4, four: 4, paanch: 5, panch: 5, five: 5,
  chhe: 6, chhah: 6, chah: 6, che: 6, six: 6, saat: 7, sat: 7, seven: 7, aath: 8, ath: 8, eight: 8, nau: 9, nine: 9,
  das: 10, dus: 10, ten: 10, gyarah: 11, barah: 12, terah: 13, chaudah: 14, pandrah: 15, solah: 16, satrah: 17,
  atharah: 18, unnees: 19, bees: 20, ikkees: 21, baaees: 22, bais: 22, teis: 23, chaubees: 24, pachchees: 25,
  chhabbees: 26, sattaees: 27, atthaees: 28, untees: 29, tees: 30, ikattees: 31,
};
const NUM_SKEL = new Map(Object.entries(NUM_WORDS).map(([w, n]) => [skel(w), n]));
// 'do' (two) clashes with 'do' (give, as in "kar do"); only treat it as a number before a unit/din/tareekh.
const AMBIGUOUS_NUM = new Set(['do', 'sat', 'tin']);

const FRACTIONS = { aadha: 0.5, adha: 0.5, half: 0.5, paav: 0.25, pav: 0.25, pao: 0.25, pau: 0.25, quarter: 0.25, dedh: 1.5, derh: 1.5, dhai: 2.5, dhaai: 2.5, dhaee: 2.5 };
const FRACTION_SKEL = new Map(Object.entries(FRACTIONS).map(([w, n]) => [skel(w), n]));
const MODIFIERS = { sava: 0.25, sawa: 0.25, sadhe: 0.5, saadhe: 0.5, paune: -0.25 };
const MODIFIER_SKEL = new Map(Object.entries(MODIFIERS).map(([w, n]) => [skel(w), n]));

const UNIT_L = new Set(['litre', 'liter', 'litr', 'ltr', 'lt', 'l', 'leetar', 'litar', 'kilo', 'kg'].map(skel));
const UNIT_ML = new Set(['ml', 'mili', 'millilitre', 'milliliter'].map(skel));

const MONTHS = [
  ['january', 'jan', 'janvari', 'janavari'], ['february', 'feb', 'farvari', 'pharavari'], ['march', 'mar', 'march'],
  ['april', 'apr', 'aprail', 'aprel'], ['may', 'mai', 'mee'], ['june', 'jun', 'joon'], ['july', 'jul', 'julai'],
  ['august', 'aug', 'agast'], ['september', 'sep', 'sept', 'sitambar', 'sitanbar'], ['october', 'oct', 'aktubar', 'aktoobar'],
  ['november', 'nov', 'navambar', 'navanbar'], ['december', 'dec', 'disambar', 'disanbar'],
];
const MONTH_SKEL = new Map();
MONTHS.forEach((names, i) => names.forEach((n) => MONTH_SKEL.set(skel(n), i + 1)));

const phrases = (list) => list.map((p) => p.split(/\s+/).map(skel).join(' '));
const P = {
  skip: phrases(['mat dena', 'mat dena', 'mat do', 'na dena', 'nahi dena', 'nahin dena', 'nhi dena', 'mat bhejna', 'nahi bhejna', 'mat dalna', 'nahi chahiye', 'nahin chahiye', 'nhi chahiye', 'band', 'band karo', 'band kar do', 'skip', 'cancel', 'chhutti', 'chutti', 'bahar ja', 'nahi lenge', 'nahi lena', 'nahi liya', 'nahin liya', 'nahi liye', 'nhi liya', 'nahi chahiye tha']),
  notReceived: phrases(['nahi mila', 'nahin mila', 'nhi mila', 'nahi aaya', 'nahin aaya', 'nhi aaya', 'mila hi nahi', 'missing', 'gayab', 'chori', 'nahi pahuncha', 'not received', 'did not get', 'didnt get']),
  extra: phrases(['extra', 'ekstra', 'eksatra', 'zyada', 'jyada', 'jada', 'adhik', 'aur', 'more', 'additional', 'alag se']),
  comp: phrases(['compensation', 'muavza', 'muavaza', 'badle', 'badle mein', 'bharpai', 'bharpaai', 'free', 'muft', 'chhoota', 'choota', 'chhute', 'chute', 'adjust', 'kami', 'bina paise']),
  paid: phrases(['paid', 'paise wala', 'paise lagenge', 'charge', 'bill mein', 'bill me', 'bill main', 'kharid', 'paisa lena', 'paise lena']),
  pastVerb: phrases(['diya', 'diye', 'de diya', 'de diye', 'diya tha', 'gaya', 'mila', 'aaya', 'liya', 'liye', 'tha', 'thi', 'the', 'bheja', 'bheje', 'ho gaya', 'kiya', 'kiye', 'gave', 'paid']),
  payment: phrases(['rupaye', 'rupae', 'rupye', 'kaish', 'kesh', 'yupiai', 'rupay', 'rupees', 'rupee', 'rupiya', 'rs', 'inr', 'payment', 'paisa', 'paise', 'jama', 'cash', 'nakad', 'nagad', 'upi', 'gpay', 'google pay', 'phonepe', 'phone pe', 'paytm', 'online']),
  cash: phrases(['cash', 'kaish', 'kesh', 'kash', 'nakad', 'nagad', 'haath mein', 'hath me']),
  upi: phrases(['upi', 'yupiai', 'yu pi ai', 'yupi', 'gpay', 'google pay', 'phonepe', 'phone pe', 'paytm', 'online', 'transfer', 'account mein', 'qr', 'scan']),
  rate: phrases(['rate', 'bhav', 'bhaav', 'daam', 'dam', 'keemat', 'kimat', 'price', 'per litre']),
  pending: phrases(['pending', 'baaki', 'baki', 'bakaya', 'bakaaya', 'udhaar', 'udhar', 'outstanding', 'due', 'kitna dena', 'kisne nahi diya', 'kiska payment', 'kis ka payment', 'balance']),
  bill: phrases(['parchi', 'parchee', 'bill', 'hisab', 'hisaab', 'invoice', 'statement']),
  addCustomer: phrases(['naya customer', 'new customer', 'naya grahak', 'naye customer', 'naya graahak', 'add customer', 'customer add', 'customer jodo', 'grahak jodo']),
  evening: phrases(['shaam', 'sham', 'evening', 'raat', 'sanjh', 'shamko']),
  morning: phrases(['subah', 'subha', 'morning', 'savere', 'sawere', 'savera', 'prabhat']),
  ongoing: phrases(['hamesha', 'humesha', 'roz', 'rozana', 'daily', 'permanent', 'ab se', 'aage se', 'regular', 'har din', 'har roz', 'is mahine se', 'aaj se hamesha']),
  qtyChangeVerb: phrases(['kar do', 'kardo', 'kar dena', 'kar diya', 'karna', 'dena', 'do', 'bhejna', 'chahiye', 'set']),
  allCustomers: phrases(['sabka', 'sab ka', 'sabhi', 'sab customer', 'sab ke', 'sabke', 'all', 'everyone', 'common']),
};

const STOP_FOR_NAME = new Set(['ko', 'ka', 'ki', 'ke', 'ne', 'se', 'ji', 'bhaiya', 'bhai', 'aunty', 'anti', 'uncle', 'didi', 'wale', 'vale', 'wali', 'sahab', 'saab', 'madam', 'mam', 'sir', 'ghar', 'yahan', 'yaha'].map(skel));

/* ---------------- Tokenising ---------------- */

export function normalise(text) {
  let t = transliterate(String(text || ''));
  t = t.replace(/₹\s*/g, ' rs ')
    .replace(/(\d),(\d{3})/g, '$1$2')
    .replace(/(\d+(?:\.\d+)?)\s*(?:st|nd|rd|th)\b/gi, '$1')
    .replace(/(\d)([a-zA-Z])/g, '$1 $2')
    .replace(/([a-zA-Z])(\d)/g, '$1 $2')
    .replace(/[^\p{L}\p{N}.\s]/gu, ' ')
    .replace(/\.(?!\d)/g, ' ');
  const raw = t.split(/\s+/).filter(Boolean);
  return { raw, sk: raw.map((w) => (/^\d+(\.\d+)?$/.test(w) ? w : skel(w))) };
}

const joined = (sk) => ` ${sk.join(' ')} `;
const has = (sk, list) => { const j = joined(sk); return list.some((p) => j.includes(` ${p} `)); };
const findPhrase = (sk, list) => {
  const j = joined(sk);
  for (const p of list) {
    const at = j.indexOf(` ${p} `);
    if (at >= 0) return j.slice(0, at).trim().split(' ').filter(Boolean).length; // token index
  }
  return -1;
};

function numAt(sk, i) {
  const w = sk[i];
  if (w === undefined) return null;
  if (/^\d+(\.\d+)?$/.test(w)) return Number(w);
  if (NUM_SKEL.has(w)) return NUM_SKEL.get(w);
  return null;
}

/* ---------------- Quantities ---------------- */

// Returns { qty, index } for the first milk quantity in the sentence.
export function findQuantity(sk) {
  for (let i = 0; i < sk.length; i++) {
    const mod = MODIFIER_SKEL.get(sk[i]);
    // "sawa do litre" = 2.25, "sadhe teen" = 3.5, "paune do" = 1.75
    if (mod !== undefined) {
      const n = numAt(sk, i + 1);
      if (n !== null) return { qty: n + mod, index: i, len: UNIT_L.has(sk[i + 2]) ? 3 : 2 };
    }
    if (FRACTION_SKEL.has(sk[i])) {
      return { qty: FRACTION_SKEL.get(sk[i]), index: i, len: UNIT_L.has(sk[i + 1]) ? 2 : 1, fractionWord: sk[i] };
    }
    const n = numAt(sk, i);
    if (n !== null) {
      if (UNIT_L.has(sk[i + 1])) return { qty: n, index: i, len: 2 };
      if (UNIT_ML.has(sk[i + 1])) return { qty: n / 1000, index: i, len: 2 };
      // "1 aur 1/2" style is rare; "2 packet" is not used for loose milk. Unitless numbers are not litres.
    }
  }
  return null;
}

/* ---------------- Amounts ---------------- */

export function findAmount(sk, { exclude = [] } = {}) {
  const skipIdx = new Set(exclude);
  for (let i = 0; i < sk.length; i++) {
    if (skipIdx.has(i)) continue;
    let n = numAt(sk, i);
    if (n === null) continue;
    if (AMBIGUOUS_NUM.has(sk[i]) && !/^(sau|hajar|hazar|thousand|hundred)$/.test(sk[i + 1] || '')) continue;
    let len = 1;
    // "paanch sau", "dedh hazaar", "2 hazaar 5 sau"
    if (/^(sau|hundred)$/.test(sk[i + 1] || '')) { n *= 100; len = 2; }
    else if (/^(hajar|hazar|thousand|k)$/.test(sk[i + 1] || '')) {
      n *= 1000; len = 2;
      const m = numAt(sk, i + 2);
      if (m !== null && /^(sau|hundred)$/.test(sk[i + 3] || '')) { n += m * 100; len = 4; }
    }
    if (UNIT_L.has(sk[i + len]) || UNIT_ML.has(sk[i + len])) continue; // that's milk, not money
    return { amount: n, index: i, len };
  }
  // "dedh hazaar"
  for (let i = 0; i < sk.length; i++) {
    if (FRACTION_SKEL.has(sk[i]) && /^(hajar|hazar|thousand)$/.test(sk[i + 1] || '')) return { amount: FRACTION_SKEL.get(sk[i]) * 1000, index: i, len: 2 };
  }
  return null;
}

/* ---------------- Dates ---------------- */

function resolveDay(day, month, today, direction) {
  const t = parseISO(today);
  let y = t.getUTCFullYear();
  let m = month ?? t.getUTCMonth() + 1;
  const make = () => toISO(new Date(Date.UTC(y, m - 1, day)));
  let d = make();
  if (month == null) {
    if (direction === 'future' && d < today) { m += 1; if (m > 12) { m = 1; y += 1; } d = make(); }
    if (direction === 'past' && d > today) { m -= 1; if (m < 1) { m = 12; y -= 1; } d = make(); }
  } else {
    if (direction === 'future' && d < addDays(today, -31)) { y += 1; d = make(); }
    if (direction === 'past' && d > today) { y -= 1; d = make(); }
  }
  return d;
}

// Explicit calendar dates mentioned: "13 tareekh", "13 November", "1 December se", "13 se 15 tak".
function explicitDates(sk, today, direction) {
  const found = [];
  for (let i = 0; i < sk.length; i++) {
    const n = numAt(sk, i);
    if (n === null || n < 1 || n > 31 || !Number.isInteger(n)) continue;
    const next = sk[i + 1];
    const prev = sk[i - 1];
    let month = null;
    if (MONTH_SKEL.has(next)) month = MONTH_SKEL.get(next);
    else if (MONTH_SKEL.has(prev)) month = MONTH_SKEL.get(prev);
    const isDateWord = /^(tarik|tarika|tarikh|tarik|tarikha|date|tarik)$/.test(next || '') || /^tari/.test(next || '');
    const isRangeWord = next === 'se' || next === 'tak' || next === 'ko' || next === 'and' || next === 'aur' || next === 'or';
    if (AMBIGUOUS_NUM.has(sk[i]) && month == null && !isDateWord) continue;
    if (UNIT_L.has(next) || UNIT_ML.has(next) || next === 'din' || next === 'days' || next === 'day') continue;
    if (month != null || isDateWord || (isRangeWord && (findRangePartner(sk, i) || next === 'ko'))) {
      found.push({ index: i, day: n, month, word: next });
    }
  }
  // "13, 14 aur 15 tareekh": a list of bare numbers that ends in a date word / month.
  const listMonth = found.find((f) => f.month != null)?.month ?? null;
  return found.map((f) => ({ ...f, iso: resolveDay(f.day, f.month ?? listMonth, today, direction) }));
}

function findRangePartner(sk, i) {
  // "13 se 15 tak" → i points at 13, look for "N tak" after.
  for (let j = i + 2; j < Math.min(sk.length, i + 6); j++) if (numAt(sk, j) !== null && (sk[j + 1] === 'tak' || MONTH_SKEL.has(sk[j + 1]) || /^tari/.test(sk[j + 1] || ''))) return true;
  for (let j = i - 4; j < i; j++) if (j >= 0 && numAt(sk, j) !== null && sk[j + 1] === 'se') return true;
  return false;
}

// Relative words: aaj, kal, parson, and "agle N din" / "N din".
export function findDates(sk, today, direction) {
  const past = direction === 'past';
  const rel = { aj: 0, today: 0, kal: past ? -1 : 1, tomorow: 1, tomorrow: 1, yesterday: -1, parson: past ? -2 : 2, parso: past ? -2 : 2 };
  const out = { dates: [], start: null, end: null, days: null, explicit: false };

  // duration: "agle 3 din", "3 din tak", "next 3 days", "ek hafta"
  for (let i = 0; i < sk.length; i++) {
    if (sk[i] === 'din' || sk[i] === 'days' || sk[i] === 'day' || sk[i] === 'dino') {
      const n = numAt(sk, i - 1);
      if (n !== null) out.days = n;
    }
    if (/^(hafta|hafte|week)$/.test(sk[i])) out.days = (numAt(sk, i - 1) ?? 1) * 7;
  }

  const ex = explicitDates(sk, today, direction);
  // range "X se Y tak"
  const seIdx = ex.findIndex((e) => e.word === 'se');
  if (seIdx >= 0) {
    out.start = ex[seIdx].iso;
    out.explicit = true;
    const endE = ex.find((e, k) => k > seIdx);
    if (endE) {
      let end = endE.iso;
      if (end < out.start) end = resolveDay(endE.day, endE.month, out.start, 'future');
      out.end = end;
    }
  } else if (ex.length) {
    out.dates = [...new Set(ex.map((e) => e.iso))].sort();
    out.explicit = true;
  }

  // relative start: "kal se", "aaj se"
  for (let i = 0; i < sk.length; i++) {
    if (rel[sk[i]] !== undefined) {
      const d = addDays(today, rel[sk[i]]);
      if (sk[i + 1] === 'se' || sk[i + 2] === 'se') { out.start = out.start ?? d; }
      else if (!out.dates.includes(d)) out.dates.push(d);
      out.explicit = true;
    }
  }
  if (has(sk, phrases(['agle', 'agale', 'next', 'aane wale'])) && out.days && !out.start) {
    out.start = addDays(today, 1);
  }

  if (out.start && out.end) out.dates = rangeDates(out.start, out.end);
  else if (out.start && out.days) out.dates = dateRange(out.start, out.days);
  else if (!out.dates.length && out.days && !out.start) out.needsStart = true;
  out.dates.sort();
  return out;
}

function rangeDates(a, b) {
  const list = [];
  for (let d = a; d <= b && list.length < 62; d = addDays(d, 1)) list.push(d);
  return list;
}

/* ---------------- Customers ---------------- */

function lev(a, b) {
  const dp = Array.from({ length: a.length + 1 }, (_, i) => [i, ...Array(b.length).fill(0)]);
  for (let j = 1; j <= b.length; j++) dp[0][j] = j;
  for (let i = 1; i <= a.length; i++) {
    for (let j = 1; j <= b.length; j++) {
      dp[i][j] = Math.min(dp[i - 1][j] + 1, dp[i][j - 1] + 1, dp[i - 1][j - 1] + (a[i - 1] === b[j - 1] ? 0 : 1));
    }
  }
  return dp[a.length][b.length];
}

// Match spoken words against customer names. Returns best match and any ties.
export function matchCustomer(sk, customers) {
  const scored = [];
  for (const c of customers) {
    const parts = normalise(c.name).sk.filter((p) => !STOP_FOR_NAME.has(p));
    if (!parts.length) continue;
    let score = 0;
    let firstHit = false;
    parts.forEach((p, pi) => {
      for (let i = 0; i < sk.length; i++) {
        const w = sk[i];
        if (w.length < 2 || STOP_FOR_NAME.has(w)) continue;
        if (w === p) { score += 3; if (pi === 0) firstHit = true; break; }
        if (p.length >= 4 && w.length >= 3 && lev(w, p) <= 1) { score += 2; if (pi === 0) firstHit = true; break; }
      }
    });
    if (score > 0) scored.push({ id: c.id, name: c.name, score: score + (firstHit ? 1 : 0) });
  }
  scored.sort((a, b) => b.score - a.score);
  if (!scored.length) return { customer: null, candidates: [] };
  const top = scored.filter((s) => s.score === scored[0].score);
  if (top.length > 1) return { customer: null, candidates: top.map(({ id, name }) => ({ id, name })) };
  return { customer: { id: scored[0].id, name: scored[0].name }, candidates: [] };
}

function guessNewName(raw, sk) {
  // Words after "naam"/"customer"/"grahak" that are not keywords or numbers.
  let start = sk.findIndex((w) => w === 'nam' || w === 'name');
  if (start < 0) start = sk.findIndex((w) => w === 'customer' || w === 'custamer' || w === 'grahak' || w === 'graak');
  if (start < 0) return null;
  const name = [];
  for (let i = start + 1; i < raw.length && name.length < 3; i++) {
    const w = sk[i];
    if (STOP_FOR_NAME.has(w) || ['hai', 'he', 'h', 'is'].includes(w)) { if (name.length) break; continue; }
    if (numAt(sk, i) !== null || FRACTION_SKEL.has(w) || has([w], P.morning) || has([w], P.evening) || w === 'rate' || w === 'fon' || w === 'phone' || w === 'mobile' || w === 'number') break;
    name.push(raw[i][0].toUpperCase() + raw[i].slice(1));
  }
  return name.length ? name.join(' ') : null;
}

/* ---------------- Main entry ---------------- */

export function parseCommand(text, { customers = [], today }) {
  const { raw, sk } = normalise(text);
  const cmd = { text, intent: 'unknown', missing: [], customer: null, candidates: [] };
  if (!sk.length) return cmd;

  const pastTense = has(sk, P.pastVerb);
  const m = matchCustomer(sk, customers);
  cmd.customer = m.customer;
  cmd.candidates = m.candidates;
  const needCustomer = () => { if (!cmd.customer) cmd.missing.push('customer'); };
  const slot = has(sk, P.evening) ? 'evening' : has(sk, P.morning) ? 'morning' : null;
  const q = findQuantity(sk);

  // 1. Who still owes money?
  if (has(sk, P.pending) && !findQuantity(sk)) {
    cmd.intent = 'query_pending';
    return cmd;
  }

  // 2. Bill / parchi
  if (has(sk, P.bill) && !has(sk, P.rate)) {
    cmd.intent = 'bill';
    const t = parseISO(today);
    let month = t.getUTCDate() <= 10 ? monthOf(addDays(today, -t.getUTCDate())) : monthOf(today);
    const mi = sk.findIndex((w) => MONTH_SKEL.has(w));
    if (mi >= 0) {
      const mm = MONTH_SKEL.get(sk[mi]);
      let y = t.getUTCFullYear();
      if (mm > t.getUTCMonth() + 1) y -= 1;
      month = `${y}-${String(mm).padStart(2, '0')}`;
    } else if (has(sk, phrases(['pichle', 'pichhle', 'last', 'previous']))) {
      month = monthOf(addDays(`${monthOf(today)}-01`, -1));
    }
    cmd.month = month;
    needCustomer();
    return cmd;
  }

  // 3. New customer
  if (has(sk, P.addCustomer)) {
    cmd.intent = 'add_customer';
    cmd.customer = null;
    cmd.candidates = [];
    cmd.name = guessNewName(raw, sk);
    cmd.qty = q?.qty ?? null;
    cmd.slot = slot;
    const amt = findAmount(sk, { exclude: q ? Array.from({ length: q.len }, (_, k) => q.index + k) : [] });
    cmd.rate = amt && amt.amount >= 20 && amt.amount <= 200 ? amt.amount : null;
    const phone = raw.join('').match(/\d{10}/);
    cmd.phone = phone ? phone[0] : null;
    cmd.start_date = today;
    if (!cmd.name) cmd.missing.push('name');
    if (cmd.qty == null) cmd.missing.push('qty');
    if (!cmd.slot) cmd.missing.push('slot');
    if (cmd.rate == null) cmd.missing.push('rate');
    return cmd;
  }

  // 4. Rate change
  if (has(sk, P.rate)) {
    cmd.intent = 'rate';
    const d = findDates(sk, today, 'future');
    const amt = findAmount(sk, { exclude: explicitDates(sk, today, 'future').map((e) => e.index) });
    cmd.rate = amt ? amt.amount : null;
    cmd.effective_from = d.start || d.dates[0] || null;
    cmd.all = has(sk, P.allCustomers);
    if (cmd.all) { cmd.customer = null; cmd.candidates = []; } else needCustomer();
    if (cmd.rate == null) cmd.missing.push('rate');
    if (!cmd.effective_from) cmd.missing.push('effective_from');
    return cmd;
  }

  // 5. Payment
  const amt = findAmount(sk, { exclude: q ? Array.from({ length: q.len }, (_, k) => q.index + k) : [] });
  if (!q && amt && (has(sk, P.payment) || (pastTense && amt.amount >= 50))) {
    cmd.intent = 'payment';
    cmd.amount = amt.amount;
    cmd.mode = has(sk, P.upi) ? 'upi' : has(sk, P.cash) ? 'cash' : null;
    const d = findDates(sk, today, 'past');
    cmd.date = d.dates[0] || today;
    needCustomer();
    if (!cmd.mode) cmd.missing.push('mode');
    return cmd;
  }

  // 6. Milk not received
  if (has(sk, P.notReceived)) {
    cmd.intent = 'not_received';
    const d = findDates(sk, today, 'past');
    cmd.dates = d.dates.length ? d.dates : [today];
    cmd.qty = q?.qty ?? null; // null = the scheduled quantity for that day
    needCustomer();
    return cmd;
  }

  // 7. Skip
  if (has(sk, P.skip) && !(q && has(sk, P.extra))) {
    cmd.intent = 'skip';
    const d = findDates(sk, today, pastTense ? 'past' : 'future');
    cmd.dates = d.dates;
    if (d.needsStart) { cmd.days = d.days; cmd.missing.push('start_date'); }
    else if (!cmd.dates.length) cmd.missing.push('dates');
    needCustomer();
    return cmd;
  }

  // 8. Extra milk (paid vs compensation)
  if (q && has(sk, P.extra)) {
    cmd.intent = 'extra';
    cmd.qty = q.qty;
    const d = findDates(sk, today, pastTense ? 'past' : 'future');
    cmd.dates = d.dates.length ? d.dates : [today];
    cmd.delivered = pastTense;
    cmd.purpose = has(sk, P.comp) ? 'compensation' : has(sk, P.paid) ? 'paid' : null;
    needCustomer();
    if (!cmd.purpose) cmd.missing.push('purpose');
    if (q.fractionWord === skel('paav') && !has(sk, phrases(['litre', 'liter', 'ltr']))) cmd.confirmPaav = true;
    return cmd;
  }

  // 9. Compensation given without the word "extra": "Ramesh ko aadha litre compensation diya"
  if (q && has(sk, P.comp)) {
    cmd.intent = 'extra';
    cmd.qty = q.qty;
    cmd.purpose = 'compensation';
    const d = findDates(sk, today, pastTense ? 'past' : 'future');
    cmd.dates = d.dates.length ? d.dates : [today];
    cmd.delivered = pastTense;
    needCustomer();
    return cmd;
  }

  // 10. Quantity change (temporary or ongoing)
  if (q) {
    const d = findDates(sk, today, 'future');
    cmd.qty = q.qty;
    cmd.slot = slot;
    needCustomer();
    if (has(sk, P.ongoing) && !d.days) {
      cmd.intent = 'ongoing_qty';
      cmd.effective_from = d.start || d.dates[0] || today;
    } else if (d.dates.length > 0 && (d.days || d.end || (d.dates.length >= 1 && !d.start))) {
      cmd.intent = 'temp_qty';
      cmd.dates = d.dates;
    } else if (d.start) {
      // "Aaj se 1 litre kar do" – duration not said. Ask (PRD §7, §20).
      cmd.intent = 'qty_change';
      cmd.effective_from = d.start;
      cmd.missing.push('duration');
    } else if (d.needsStart) {
      cmd.intent = 'temp_qty';
      cmd.days = d.days;
      cmd.dates = [];
      cmd.missing.push('start_date');
    } else {
      cmd.intent = 'qty_change';
      cmd.effective_from = today;
      cmd.missing.push('duration');
    }
    if (q.fractionWord === skel('paav')) cmd.confirmPaav = true;
    return cmd;
  }

  // 11. Timing change (morning ↔ evening)
  if (slot) {
    const d = findDates(sk, today, 'future');
    cmd.slot = slot;
    needCustomer();
    if (has(sk, P.ongoing) && !d.days) {
      cmd.intent = 'ongoing_slot';
      cmd.effective_from = d.start || d.dates[0] || today;
    } else {
      cmd.intent = 'slot_change';
      cmd.dates = d.dates;
      if (!cmd.dates.length) cmd.missing.push(d.needsStart ? 'start_date' : 'dates');
      if (d.needsStart) cmd.days = d.days;
    }
    return cmd;
  }

  return cmd;
}

/* ---------------- Spoken answers to a clarifying question ---------------- */

// Resolve a short spoken reply ("compensation", "cash", "kal se", "Ramesh") to a value
// for the field being asked about. Returns null when unsure so the UI asks again.
export function resolveSpoken(field, text, { customers = [], today, options = [] } = {}) {
  const { sk } = normalise(text);
  if (!sk.length) return null;
  const j = (list) => has(sk, phrases(list));
  switch (field) {
    case 'customer': return matchCustomer(sk, customers).customer?.id ?? null;
    case 'purpose':
      if (has(sk, P.comp)) return 'compensation';
      if (has(sk, P.paid) || j(['paise', 'paisa', 'paid extra', 'pedh', 'ped'])) return 'paid';
      return null;
    case 'mode':
      if (has(sk, P.upi)) return 'upi';
      if (has(sk, P.cash)) return 'cash';
      return null;
    case 'slot':
      if (has(sk, P.evening)) return 'evening';
      if (has(sk, P.morning)) return 'morning';
      return null;
    case 'duration': {
      if (has(sk, P.ongoing) || j(['hamesha', 'humesha', 'ongoing', 'always'])) return 'ongoing';
      const d = findDates(sk, today, 'future');
      if (d.days) return String(d.days);
      const n = numAt(sk, 0);
      return n ? String(n) : null;
    }
    case 'start_date': case 'dates': case 'effective_from': {
      const d = findDates(sk, today, 'future');
      if (j(['agle mahine', 'next month'])) return `${monthOf(addDays(`${monthOf(today)}-28`, 5))}-01`;
      return d.start || d.dates[0] || null;
    }
    case 'qty': {
      const q = findQuantity(sk);
      if (q) return q.qty;
      if (j(['haan', 'han', 'ha', 'yes', 'sahi', 'thik', 'ok'])) return options[0]?.value ?? null;
      const n = numAt(sk, 0);
      return n ?? null;
    }
    case 'amount': case 'rate': {
      const a = findAmount(sk);
      return a ? a.amount : (numAt(sk, 0) ?? null);
    }
    case 'name': return text.trim().replace(/^\p{L}/u, (c) => c.toUpperCase());
    default: return null;
  }
}
