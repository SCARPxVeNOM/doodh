// Business purchases and sales, dictated separately from the household khata (Wave 3 blueprint:
// "monthly business records"). A trade never touches a grahak's bill, and a Bazaar pickup never makes one.
// Each entry: date, sold or bought, the other business, litres, rate, total. Our code works out the total.

import { addDays, fmtDate, fmtMonth, monthEnd, monthOf, prevMonth } from './dates.js';
import { findDates, findPeriod, matchCustomer, normalise, numAt } from './parser.js';
import { numberAt } from './voice-router.js';

// Word lists in skel() spelling: "vyapaar" is vyapar, "dhandha" is danda, "becha" is beca.
const BOOK = /^(?:v?[yi]apar|b[yi]apar|vyapari|busines+|bijnes|bisnes|danda|dande|dandha|karobar)$/;
const SOLD = /^(?:beca|beci|bece|becdiya|bik[aei]|sold|sel)$/;
const SOLD_PAIR = /\bbec (?:diya|di|die|dia|cuk\w*)\b|\bbik (?:gaya|gai|gaye|cuk\w*)\b/;
const BOUGHT = /^(?:karida|karidi|karide|bought|parcez|purchase)$/;
const BOUGHT_PAIR = /\bkarid (?:liya|li|lia|lie|cuk\w*)\b/;
const MARK = /^(?:ko|se|ne)$/;
const ASK = /^(?:kita?n[aie]|kya|kaun|kon|kisko|kisse|hisab|batao|bataiye|dikao|dikaiye|report|total|jod\w*)$/;
const MONEY = /^(?:rs|rupa?y?e?|rupa[iy]?[ey]|rupis?|rupi?ya|pais[ae])$/;
const LITRE = /^(?:litre|liter|litr|ltr|lt|l|litar|kilo|kg|litres|liters)$/;
const TOTAL = /^(?:kul|total|pura|pure|puri|poora|sab|milakar)$/;
const RATE_WORD = /^(?:rate|ret|bav|dam|kimat)$/;
// Words that are never part of the other business's name.
const NOT_NAME = /^(?:is|iss|us|pichale|pichle|picale|pichla|mahine|mahina|month|aj|kal|parso|maine|hamne|humne|mene|mere|mera|hamara|vyapar|v?[yi]apar|busines+|danda|dande|mein|me|main|men|entri|entry|liko|likh\w*|dalo|daal\w*|karo|kar|do|ki|ka|ke|to|aur|ne|ko|se|dud|milk|tarik|tarikh|bhi|ek|hai|he)$/;

const round2 = (n) => Math.round(n * 100) / 100;
const cap = (s) => s.replace(/(^|\s)(\p{L})/gu, (_, a, b) => a + b.toUpperCase());

function direction(sk, text) {
  const joined = sk.join(' ');
  if (sk.some((w) => SOLD.test(w)) || SOLD_PAIR.test(joined)) return 'sale';
  if (sk.some((w) => BOUGHT.test(w)) || BOUGHT_PAIR.test(joined)) return 'purchase';
  return null;
}

// "Sharma Tea Stall ko", "Gupta Dairy se": the words before the marker, up to four, as said.
function partyIn(sk, raw) {
  for (let i = 0; i < sk.length; i++) {
    if (!MARK.test(sk[i])) continue;
    const words = [];
    for (let j = i - 1; j >= 0 && words.length < 4; j--) {
      if (NOT_NAME.test(sk[j]) || numAt(sk, j) !== null || /^\d/.test(sk[j])) break;
      words.unshift(raw[j]);
    }
    if (words.length && words.join('').length >= 3) return cap(words.join(' '));
  }
  return null;
}

// The numbers: litres, and either a rate ("55 rupaye litre", "rate 55") or a total ("kul 16,500").
function figures(sk) {
  let qty = null;
  let rate = null;
  let amount = null;
  for (let i = 0; i < sk.length; i++) {
    // "do sau", "dedh sau", "sadhe teen hazaar": one number however it is said.
    const found = numberAt(sk, i);
    if (!found || /^(?:ka|ke|ki|ko|se)$/.test(sk[i]) && found.len === 1 && !/^\d/.test(sk[i])) continue;
    const n = found.n;
    const end = i + found.len - 1;
    const next = sk[end + 1] || '';
    const at = i;
    i = end;
    if (LITRE.test(next) && !MONEY.test(sk[at - 1] || '') && qty === null) { qty = n; continue; }
    const money = MONEY.test(next) || MONEY.test(sk[at - 1] || '') || RATE_WORD.test(sk[at - 1] || '') || /^(?:vala|vale|ka|ke)$/.test(next);
    if (!money) continue;
    const perLitre = (MONEY.test(next) && LITRE.test(sk[end + 2] || '')) || RATE_WORD.test(sk[at - 1] || '') || /^(?:vala|vale|ka|ke)$/.test(next) || /^(?:prati|per)$/.test(sk[end + 2] || '');
    const whole = TOTAL.test(sk[at - 1] || '') || TOTAL.test(sk[at - 2] || '');
    if (perLitre && !whole) rate ??= n;
    else if (whole) amount ??= n;
    // A bare "55 rupaye": milk costs tens of rupees a litre, a month's trade costs more.
    else if (n < 300) rate ??= n;
    else amount ??= n;
  }
  return { qty, rate, amount };
}

// When it happened: a day said, else the last day of a month said ("pichhle mahine"), else today.
function dateIn(sk, today) {
  const d = findDates(sk, today, 'past');
  if (d.dates?.length && d.explicit !== false) return d.dates[0] <= today ? d.dates[0] : null;
  if (d.start && d.start <= today) return d.start;
  const p = findPeriod(sk, today);
  if (p) return p.to > today ? today : p.to;
  return today;
}

// "Ramesh ko" is a grahak; "Verma Sweets ko" is not, even beside a grahak called Meena Verma:
// every word said must belong to that grahak's name.
function isGrahak(party, customers) {
  const said = normalise(party).sk;
  const hit = matchCustomer(said, customers).customer;
  if (!hit) return false;
  const own = new Set(normalise(hit.name).sk);
  return said.every((w) => own.has(w) || [...own].some((o) => o.startsWith(w) || w.startsWith(o)));
}

const command = (text, intent, more) => ({ text, intent, customer: null, candidates: [], missing: [], ...more });

// null: not a business entry. Runs before the Bazaar and the khata.
// Hindi script keeps vowels Hinglish drops: "पिछले" comes out as pichale, "शर्मा चाय" as Sharmaa Chaay.
const plainSk = (sk) => sk.map((w) => (w === 'pichale' || w === 'picale' ? 'pichle' : w));
const plainRaw = (raw, text) => (/[\u0900-\u097F]/.test(text) ? raw.map((w) => w.replace(/aa/g, 'a').replace(/ee/g, 'i').replace(/oo/g, 'u').replace(/ay$/, 'ai')) : raw);

export function parseTrade(text, { customers = [], today, force = false } = {}) {
  const n = normalise(text);
  const sk = plainSk(n.sk);
  const raw = plainRaw(n.raw, text);
  if (!sk.length) return null;
  const book = sk.some((w) => BOOK.test(w));
  const way = direction(sk, text);
  const asking = sk.some((w) => ASK.test(w));
  // "Vyapar ka hisaab", "business mein is mahine kitna becha": a report, never a save.
  if (book && asking && !force) {
    const p = findPeriod(sk, today) || { from: `${monthOf(today)}-01`, to: today, label: 'Is mahine' };
    return command(text, 'query_trades', { from: p.from, to: p.to, period: p.label, direction: way });
  }
  if (!way && !(book || force)) return null;
  if (asking && !book) return null; // "Mohit ko kitna doodh becha?" is the khata's question
  const party = partyIn(sk, raw);
  const nums = figures(sk);
  // A grahak said by name is the khata's, unless the person said it is business.
  if (!book && !force && party && isGrahak(party, customers)) return null;
  // Without "vyapar", only a sale or purchase with a named business and a price is one: "Gupta Dairy se 200 litre kharida, 48 rupaye".
  if (!book && !force && !(party && (nums.rate || nums.amount))) return null;
  const cmd = command(text, 'add_trade', { direction: way, party, qty: nums.qty, rate: nums.rate, amount: nums.amount, date: dateIn(sk, today) });
  return withMissing(cmd);
}

export function withMissing(cmd) {
  if (cmd.qty && cmd.amount && !cmd.rate) cmd.rate = round2(cmd.amount / cmd.qty);
  if (cmd.qty && cmd.rate) cmd.amount = round2(cmd.qty * cmd.rate);
  cmd.missing = [
    !cmd.direction && 'direction', !cmd.party && 'party', !cmd.qty && 'qty', !cmd.rate && 'rate', !cmd.date && 'date',
  ].filter(Boolean);
  return cmd;
}

const rs = (n) => `₹${Number(n).toLocaleString('en-IN', Number.isInteger(n) ? {} : { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
const L = (q) => `${Number(q).toLocaleString('en-IN')} litre`;

export function tradeReadback(cmd) {
  const what = cmd.direction === 'purchase' ? 'kharida' : 'becha';
  const who = cmd.party ? `${cmd.party} ${cmd.direction === 'purchase' ? 'se' : 'ko'} ` : '';
  const price = cmd.rate ? `, ${rs(cmd.rate)} litre, kul ${rs(cmd.amount)}` : '';
  return `Vyapar ki entry: ${who}${cmd.qty ? L(cmd.qty) : ''} doodh ${what}${price}, ${fmtDate(cmd.date)}. Grahakon ke khate mein nahi judega.`;
}

export function tradeDetails(cmd) {
  return [
    ['Kaam', cmd.direction === 'purchase' ? 'Doodh kharida' : 'Doodh becha'],
    [cmd.direction === 'purchase' ? 'Kisse' : 'Kisko', cmd.party || '—'],
    ['Doodh', cmd.qty ? L(cmd.qty) : '—'],
    ['Rate', cmd.rate ? `${rs(cmd.rate)} litre` : '—'],
    ['Kul', cmd.amount ? rs(cmd.amount) : '—'],
    ['Tareekh', cmd.date ? fmtDate(cmd.date) : '—'],
  ];
}

export function tradeQuestions(cmd, today) {
  const qs = [];
  for (const f of cmd.missing) {
    if (f === 'direction') qs.push({ field: 'direction', question: 'Doodh becha ya kharida?', options: [{ value: 'sale', label: 'Becha' }, { value: 'purchase', label: 'Kharida' }] });
    if (f === 'party') qs.push({ field: 'party', question: cmd.direction === 'purchase' ? 'Kisse kharida? Dukaan ya dairy ka naam boliye.' : 'Kisko becha? Dukaan ya dairy ka naam boliye.', options: [], kind: 'text' });
    if (f === 'qty') qs.push({ field: 'qty', question: 'Kitne litre?', options: [], kind: 'number' });
    if (f === 'rate') qs.push({ field: 'rate', question: 'Rate kitna per litre? Ya kul rakam boliye.', options: [], kind: 'number' });
    if (f === 'date') qs.push({ field: 'date', question: 'Kis tareekh ka?', options: [{ value: today, label: `Aaj (${fmtDate(today)})` }, { value: addDays(today, -1), label: `Kal (${fmtDate(addDays(today, -1))})` }, { value: monthEnd(prevMonth(monthOf(today))), label: `Pichhle mahine (${fmtDate(monthEnd(prevMonth(monthOf(today))))})` }], kind: 'date' });
  }
  return qs;
}

// A spoken or tapped answer to one of the questions above. Returns the command, or null when not understood.
export function tradeAnswer(cmd, field, value, spoken, today) {
  const text = String(spoken ?? value ?? '').trim();
  const n = normalise(text);
  const sk = plainSk(n.sk);
  const raw = plainRaw(n.raw, text);
  const c = { ...cmd };
  if (field === 'direction') {
    const way = ['sale', 'purchase'].includes(value) && spoken == null ? value : direction(sk, text);
    if (!way) return null;
    c.direction = way;
  } else if (field === 'party') {
    const name = partyIn([...sk, 'ko'], [...raw, 'ko']) || (text && text.length <= 40 ? cap(text) : null);
    if (!name) return null;
    c.party = name;
  } else if (field === 'qty' || field === 'rate') {
    const nums = spoken == null ? null : figures(sk);
    const lone = numberAt(sk, 0)?.n ?? numAt(sk, 0);
    const n = spoken == null ? Number(value) : field === 'qty' ? (nums.qty ?? lone) : (nums.rate ?? nums.amount ?? lone);
    if (!Number.isFinite(n) || n <= 0) return null;
    // "kul 6,600" answers the rate question with a total.
    if (field === 'rate' && spoken != null && (nums.amount || (n >= 300 && c.qty))) { c.amount = n; c.rate = null; }
    else c[field] = n;
  } else if (field === 'date') {
    const d = spoken == null ? value : dateIn(sk, today);
    if (!/^\d{4}-\d{2}-\d{2}$/.test(String(d)) || d > today) return null;
    c.date = d;
  } else return null;
  return withMissing(c);
}

// Checked again on save: the browser sends the command back.
export function validateTrade(cmd, today) {
  const num = (v, lo, hi) => typeof v === 'number' && Number.isFinite(v) && v >= lo && v <= hi;
  if (!['sale', 'purchase'].includes(cmd.direction)) return 'Becha ya kharida?';
  const party = typeof cmd.party === 'string' ? cmd.party.replace(/\s+/g, ' ').trim() : '';
  if (!party || party.length > 60) return 'Dukaan ya dairy ka naam sahi nahi hai.';
  cmd.party = party;
  if (!num(cmd.qty, 0.5, 100000)) return 'Doodh aadha litre se 1 lakh litre tak ho sakta hai.';
  if (!num(cmd.rate, 1, 1000)) return 'Rate sahi nahi hai (₹1 se ₹1000 per litre).';
  cmd.qty = round2(cmd.qty);
  cmd.rate = round2(cmd.rate);
  cmd.amount = round2(cmd.qty * cmd.rate);
  if (!/^\d{4}-\d{2}-\d{2}$/.test(String(cmd.date)) || cmd.date > today || cmd.date < addDays(today, -400)) return 'Tareekh sahi nahi hai.';
  return null;
}

// Sales and purchases for a stretch, by business. Kept apart from what households owe.
export function tradeReport(db, { from, to, direction: only = null }) {
  const rows = db.prepare("SELECT * FROM trades WHERE status='confirmed' AND date BETWEEN ? AND ? ORDER BY date, id").all(from, to);
  const side = (d) => {
    const list = rows.filter((r) => r.direction === d);
    const by = new Map();
    for (const r of list) {
      const k = r.party.toLowerCase();
      const cur = by.get(k) || { name: r.party, qty: 0, amount: 0 };
      cur.qty = round2(cur.qty + r.qty);
      cur.amount = round2(cur.amount + r.amount);
      by.set(k, cur);
    }
    return {
      qty: round2(list.reduce((n, r) => n + r.qty, 0)), amount: round2(list.reduce((n, r) => n + r.amount, 0)),
      entries: list.length, parties: [...by.values()].sort((a, b) => b.amount - a.amount),
    };
  };
  const sale = side('sale');
  const purchase = side('purchase');
  return { from, to, only, sale, purchase, entries: rows.map((r) => ({ id: r.id, date: r.date, direction: r.direction, party: r.party, qty: r.qty, rate: r.rate, amount: r.amount })) };
}

export function tradeReportReadback(rep, label) {
  const span = label || `${fmtDate(rep.from)} se ${fmtDate(rep.to)}`;
  const part = (s, verb) => {
    if (!s.entries) return `kuch ${verb} nahi`;
    const top = s.parties.slice(0, 3).map((p) => `${p.name} ${L(p.qty)}`).join(', ');
    return `${L(s.qty)} ${verb}, ${rs(s.amount)}${top ? ` (${top})` : ''}`;
  };
  const sale = part(rep.sale, 'becha');
  const purchase = part(rep.purchase, 'kharida');
  if (!rep.sale.entries && !rep.purchase.entries) return `${span} vyapar ki koi entry nahi hai.`;
  const lines = rep.only === 'sale' ? [sale] : rep.only === 'purchase' ? [purchase] : [sale, purchase];
  return `${span} vyapar mein: ${lines.join('. ')}. Yeh grahakon ke hisaab se alag hai.`;
}

export const reportRows = (rep) => rep.entries.slice(-20).reverse().map((r) => ({
  id: r.id, name: `${fmtDate(r.date)} · ${r.party}`, value: `${r.direction === 'purchase' ? '−' : '+'} ${L(r.qty)} · ${rs(r.amount)}`,
}));

export { fmtMonth };
