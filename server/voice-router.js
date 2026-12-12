import { findAmount, findQuantity, matchCustomer, normalise, numAt, parseCommand } from './parser.js';

const HOUR = 3600_000;
const DAY = 24 * HOUR;
const IST = 5.5 * HOUR;

// All word lists below are in skel() spelling: "bhains" is bains, "doodh" is dud, "chahiye" is cahie.
const BAZAAR = /^(?:bajar|mandi|market|markit)$/;
const POST = /^(?:post|posting|listing)$/;
const MILK = /^(?:dud|milk)$/;
const COW = /^(?:gai|gaya?i|cov|kau)$/;
const BUFFALO = /^(?:b[ae]i?ns|bafalo|bufalo)$/;
const SELL = /^(?:bec|beca|beco|becana|becna|becne|becni|becoge|bik|bika|bike|biki|bikna|bikau|bikri|sel|seling|seler|sale|bikgaya)$/;
const BUY = /^(?:karid|karida|karide|karido|karidana|karidna|karidne|karidni|karidar|karidi|buy|buying|buyer)$/;
const WANT = /^(?:cahi?e|cahiye|cahia)$/;
const OTHER_GOODS = /^(?:dahi|panir|gi|makan|mava|mavaa|koya|cac|butar)$/;
// Words that mean this is about a household's account, even beside "bik gaya" or "chahiye".
const KHATA = /^(?:ekstra|extra|hisab|bil|payment|pement|grahak|grahako|customer|kastamar|kompensation|compensation|rasid|receipt|delivery|dilivari)$/;
const MONEY = /^(?:rs|rupa?y?e?|rupa[iy]?[ey]|rupis?|rupi?ya|pais[ae]|cash|kaish|upi)$/;
const RATE = /^(?:rate|ret|bav|dam|kimat)$/;
const LITRE = /^(?:litre|liter|litr|ltr|lt|l|litar|kilo|kg|litres|liters|ltrs|kilos)$/;
// Everyday verbs one letter away from a real name: "lena" and Leena, "liya" and Diya.
const VERB = /^(?:len[aie]|lia|liya|lie|lo|dia|diya|die|den[aie]|de|do|mil\w*|gaya|gai|gaye|hai|cahie|cahiye|kar\w*|koi|kaun)$/;
// Regular needs, refusals and totals are khata talk: "roz 1 litre chahiye", "doodh nahi chahiye", "kitna doodh becha".
const REGULAR = /^(?:roj|rojana|har|nahi|nahin|mat|unko|usko|inko|isko|kita?n[aie])$/;
const NOT_A_PERSON = /^(?:kal|aj|parso|subah|sam|rat|dopahar|dud|milk|post|bajar|dukan|muje|mujko|hamko|ham|hame|apko|ap|unko|usko|isko|inko|kis|kisi|kisko|sab|sabko|logo|logon|log|pehle|pahale|dusre|tisre|agle|jagah|location|tarik|ek|aur|litre|kilo|gai|bains|vale|vala|nambar|number|rate|ret)$/;

const ml = (litres) => Math.round(litres * 1000);

// "20 litre", "aadha litre", and for a shop's larger amounts "do sau litre", "ek hazaar paanch sau litre".
function quantityIn(sk) {
  for (let i = 0; i < sk.length; i++) {
    let n = 0;
    let at = i;
    for (const [word, size] of [[/^(?:hajar|thousand)$/, 1000], [/^(?:sau|so|hundred)$/, 100]]) {
      const k = numAt(sk, at);
      if (k !== null && word.test(sk[at + 1] || '')) { n += k * size; at += 2; }
    }
    if (!n) continue;
    const rest = numAt(sk, at);
    if (rest !== null && rest < 100) { n += rest; at += 1; }
    if (LITRE.test(sk[at] || '')) return { ml: ml(n), index: i, len: at + 1 - i };
  }
  const q = findQuantity(sk);
  return q && { ml: ml(q.qty), index: q.index, len: q.len };
}

const PART = [[/^(?:subah|savere|sabah|morning)$/, 'am'], [/^(?:dopahar|dopehar)$/, 'noon'], [/^(?:sam|evening)$/, 'pm'], [/^(?:rat|rat ko|night)$/, 'night']];
const partOf = (w) => PART.find(([re]) => re.test(w || ''))?.[1] ?? null;
const DEFAULT_HOUR = { am: 10, noon: 14, pm: 20, night: 22 };

// "kal subah aath baje tak", "aaj shaam", "do ghante mein". Returns { at, used, slot }; at is null when no time was said.
export function findDeadline(sk, now) {
  const used = [];
  let slot = null;
  let part = null;
  let day = null;
  let hour = null;
  let minute = 0;
  for (let i = 0; i < sk.length; i++) {
    const p = partOf(sk[i]);
    if (p) {
      // "subah ka doodh" is which milk, not when.
      if (/^(?:ka|ke|ki|vala|vale)$/.test(sk[i + 1] || '') && (p === 'am' || p === 'pm')) slot = p === 'am' ? 'morning' : 'evening';
      else part ??= p;
    }
    if (/^(?:aj|today)$/.test(sk[i])) day ??= 0;
    if (/^(?:kal|tomorov)$/.test(sk[i])) day ??= 1;
    if (/^(?:paraso|parason|parso|parson)$/.test(sk[i])) day ??= 2;
    const n = numAt(sk, i);
    if (n === null) continue;
    if (/^(?:gante|ganta|hour|hours)$/.test(sk[i + 1] || '')) return { at: now + n * HOUR, used: [i], slot };
    const minutes = /^\d\d$/.test(sk[i + 1] || '') && Number(sk[i + 1]) < 60 ? 1 : 0; // "8:30 baje"
    const unit = sk[i + 1 + minutes] || '';
    if (hour === null && /^(?:baje|baj|bje|am|pm)$/.test(unit)) {
      hour = n;
      used.push(i);
      if (minutes) { minute = Number(sk[i + 1]); used.push(i + 1); }
      if (/^sade$/.test(sk[i - 1] || '')) minute = 30;
      if (/^sava$/.test(sk[i - 1] || '')) minute = 15;
      if (/^paune$/.test(sk[i - 1] || '')) { hour -= 1; minute = 45; }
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
  for (const at of [i - 1, i - 2, i + 1]) {
    const n = numAt(sk, at);
    if (n !== null && n > 0 && n < 20) return { fat: n + (/^sade$/.test(sk[at - 1] || '') ? 0.5 : 0), used: [at] };
  }
  return { fat: null, used: [] };
}

// Everything a Bazaar sentence can say about milk, in one place: also used for spoken answers and edits.
export function milkDetails(text, now) {
  const { sk } = normalise(text);
  const time = findDeadline(sk, now);
  const { fat, used } = fatIn(sk);
  const taken = [...time.used, ...used];
  // "sadhe aath baje tak 10 litre": the time and the fat are not litres.
  const amount = quantityIn(sk.map((w, i) => (taken.includes(i) || (taken.includes(i + 1) && /^(?:sade|sava|paune)$/.test(w)) ? '-' : w)));
  if (amount) for (let i = 0; i < amount.len; i++) taken.push(amount.index + i);
  const money = sk.some((w) => MONEY.test(w) || RATE.test(w)) ? findAmount(sk, { exclude: taken }) : null;
  return {
    ml: amount?.ml ?? null, expiresAt: time.at, slot: time.slot, fat, pricePaise: money ? Math.round(money.amount * 100) : null,
    milk: sk.some((w) => COW.test(w)) ? 'cow' : sk.some((w) => BUFFALO.test(w)) ? 'buffalo' : null,
  };
}

// "Ramesh ko", "Ramesh ne": somebody this khata does not know.
const someone = (sk) => sk.some((w, i) => /^(?:ko|ne)$/.test(sk[i + 1] || '') && /^[a-z]{3,}$/.test(w)
  && !NOT_A_PERSON.test(w) && numAt(sk, i) === null && ![SELL, BUY, WANT, MILK].some((re) => re.test(w)));

const command = (text, intent, more = {}) => ({ text, intent, customer: null, candidates: [], missing: [], ...more });

// Decides between khata and Bazaar (spec section 3). Returns null for the khata, or a Bazaar command.
// openPosts are this business's own posts; they decide whether "das litre diya" is a question.
export function parseBazaar(text, { customers = [], openPosts = [], now }) {
  const { sk } = normalise(text);
  const any = (re) => sk.some((w) => re.test(w));
  const says = (re) => re.test(sk.join(' '));
  const bazaar = any(BAZAAR);
  const post = any(POST);
  const what = milkDetails(text, now);

  // Sentences about the Bazaar itself. No grahak is called "meri post".
  if (bazaar && says(/\b(?:c?ho[dr]o|c?ho[dr] do|cor do|coro|codo|cod do|leave|band kar|se nikal|se hat)/)) return command(text, 'bazaar_leave');
  if (says(/(?:^|\b(?:mer[ai]|apn[ai]|hamar[ai]|dukan k[ai]) )(?:jagah|location|lokeshan|loketion|adres) (?:bad[ae]?l|cange)/)) return command(text, 'bazaar_place');
  if (says(/\bblo[ck]+ (?:hata|kol|nikal|kolo)|unblo[ck]/)) return command(text, 'bazaar_unblock');
  if (says(/\bblo[ck]+ ?kar/)) return command(text, 'bazaar_block', { postId: null });
  if (post || bazaar) {
    if (says(/\b(?:vapas l|vapis l|undo)/)) return command(text, 'bazaar_undo', { pickup: null });
    if (says(/\bphir se|fir se|calu|suru|resume|kol do/) && post) return command(text, 'bazaar_hold', { kind: 'resume', milk: what.milk, postId: null });
    if (says(/\b(?:rok|pause)/) && post) return command(text, 'bazaar_hold', { kind: 'pause', milk: what.milk, postId: null });
    if (says(/\b(?:band kar|hata|delete|dilit|katam|nikal)/) && post) return command(text, 'bazaar_hold', { kind: 'close', milk: what.milk, postId: null });
    if (post && says(/\b(?:kar|badal|bada|gata|cange)/) && !any(SELL) && !any(BUY) && !says(/\bpost karo?\b|post kar do\b/)) {
      return command(text, 'bazaar_edit', { postId: null, milk: what.milk, ml: what.ml, pricePaise: what.pricePaise, expiresAt: what.expiresAt });
    }
    if (says(/\b(?:kita?n[aie]|kya|bac[aie]|status|batao|dikao)\b/) && !any(WANT) && (post || says(/\bkita?n[aie]\b.*\b(?:bac[aie]|bik)/))) return command(text, 'bazaar_balance');
  }

  // A known grahak is named: the khata, always. Bazaar words must not be mistaken for a name.
  const words = sk.filter((w) => ![BAZAAR, POST, MILK, SELL, BUY, WANT, COW, BUFFALO, VERB].some((re) => re.test(w)));
  const known = matchCustomer(words, customers);
  if (known.customer || known.candidates.length) return null;
  if (any(KHATA) && !bazaar) return null;
  if (any(MONEY) && !what.ml && !bazaar) return null;
  if (any(REGULAR) && !bazaar) return null;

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
  if (found && someone(sk) && !bazaar) return command(text, 'bazaar_which', { past: null, then: found });
  return found;
}

// "Wapas lo" with no name: the khata and the Bazaar both understand it, so the newer save wins.
export const isBareUndo = (text) => { const c = parseCommand(text, { customers: [], today: '2026-01-01' }); return c.intent === 'undo_last' && !c.heardName; };
