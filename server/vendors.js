// The vendor book: the other businesses a dairy buys milk from or sells it to (another dairy, a chai shop,
// a sweet shop), and the money between them. Kept apart from households: a vendor is never a grahak.
//
//   "Naya vendor Gupta Dairy, number 98765 43210"        add a vendor
//   "Gupta Dairy se 200 litre kharida, 48 rupaye"         a purchase (trade.js), linked to the vendor
//   "Gupta Dairy ko 5000 diye" / "Sharma Tea Stall se 3000 aaye"   money paid out / received
//   "Gupta Dairy ka hisaab" / "kis vendor ka kitna baaki"  balances
//
// Each vendor's balance: what they bought from us minus what they paid us, against what we bought from
// them minus what we paid them. Worked out from the records every time, never stored.

import { addDays, fmtDate } from './dates.js';
import { findAmount, findDates, matchCustomer, normalise } from './parser.js';
import { numberAt } from './voice-router.js';

const VENDOR = /^(?:vendor|vendar|vendors|vendaro|saplair|supplier|vyapari|beopari|vepari)$/;
const ADD = /^(?:jod\w*|ad|add|naya|nayi|naye|banao|likho|dalo|save)$/;
const MONEY = /^(?:rs|rupa?y?e?|rupa[iy]?[ey]|rupis?|rupi?ya|pais[ae]|hajar|sau)$/;
const LITRE = /^(?:litre|liter|litr|ltr|litar|kilo|kg)$/;
const OUT = /\b(?:ko|kou) .*\b(?:die|diye|diya|dia|de die|de diye|de diya|bheje|bheja|beje|beja|cukae|cukaye|cukaya|cuka die|payment kiya|pement kiya|transfar)\b/;
const IN = /\b(?:se|ne) .*\b(?:ae|aye|aya|aaye|mile|mila|lie|liye|liya|die|diye|diya|bheje|beje|cukae|cukaye|payment kiya|pement kiya)\b/;
const ASK = /\b(?:kitn[aie]|kya|kaun|kon|kisko|kiska|kiske|hisab|baki|baaki|dena|lena|balance|batao|dikao)\b/;
const NOT_NAME = /^(?:naya|nayi|naye|vendor|vendar|saplair|supplier|vyapari|ko|ka|ki|ke|se|ne|mein|me|list|naam|nam|number|nambar|fon|jodo|add|karo|kar|do|banao|likho|dalo|aur|hai|ek|sab)$/;

const round2 = (n) => Math.round(n * 100) / 100;
const rs = (n) => `₹${Math.round(Number(n)).toLocaleString('en-IN')}`;
// English shop words written in Hindi script come back sounding right: "डेयरी" is Dairy, not Deyaree.
const SHOP_WORDS = { deyaree: 'dairy', deyari: 'dairy', dairi: 'dairy', sveets: 'sweets', sveet: 'sweet', tee: 'tea', stol: 'stall', stoll: 'stall', shop: 'shop', dukaan: 'dukan' };
const cap = (s) => s.split(' ').map((w) => SHOP_WORDS[w.toLowerCase()] || w.replace(/aa/g, 'a')).join(' ').replace(/(^|\s)(\p{L})/gu, (_m, a, b) => a + b.toUpperCase());
const command = (text, intent, more) => ({ text, intent, customer: null, candidates: [], missing: [], ...more });

// A vendor said by name: every word said must belong to the name ("Gupta" or "Gupta Dairy" for Gupta Dairy).
export function vendorIn(sk, vendors) {
  if (!vendors.length) return null;
  const hit = matchCustomer(sk, vendors).customer;
  if (!hit) return null;
  const own = normalise(hit.name).sk;
  return sk.some((w) => own.includes(w)) ? hit : null;
}

function phoneIn(raw) {
  const digits = raw.join('').replace(/\D/g, '').replace(/^(?:91|0)(?=\d{10}$)/, '');
  return /^[6-9]\d{9}$/.test(digits) ? digits : null;
}

// The words of a new vendor's name, as said: after "vendor"/"naam", before a number.
function nameIn(sk, raw) {
  let start = sk.findIndex((w) => /^(?:nam|naam)$/.test(w));
  if (start < 0) start = sk.findIndex((w) => VENDOR.test(w));
  const words = [];
  const take = (i) => !NOT_NAME.test(sk[i]) && !/\d/.test(sk[i]) && numberAt(sk, i) === null;
  if (start >= 0) {
    for (let i = start + 1; i < sk.length && words.length < 4; i++) { if (!take(i)) { if (words.length) break; continue; } words.push(raw[i]); }
  }
  if (!words.length) { // "Gupta Dairy ko vendor mein jodo"
    const ko = sk.findIndex((w, i) => w === 'ko' && sk.slice(i).some((x) => VENDOR.test(x)));
    for (let i = ko - 1; i >= 0 && words.length < 4; i--) { if (!take(i)) break; words.unshift(raw[i]); }
  }
  return words.length ? cap(words.join(' ')) : null;
}

function amountIn(sk) {
  for (let i = 0; i < sk.length; i++) {
    const n = numberAt(sk, i);
    if (!n || LITRE.test(sk[i + n.len] || '')) continue;
    if (n.n >= 1 && (MONEY.test(sk[i + n.len] || '') || n.n >= 10)) return n.n;
  }
  return findAmount(sk)?.amount ?? null;
}

// Hindi-script spellings of English shop words, as the Latin ones sound: "डेयरी" (deyari) is dairi.
const SAME = { deyari: 'dairi', deyri: 'dairi', dayri: 'dairi', deri: 'dairi', ti: 'tea', stol: 'stal', svit: 'svits' };
export function parseVendor(text, { customers = [], vendors = [], today }) {
  const n = normalise(text);
  const sk = n.sk.map((w) => SAME[w] || w);
  const { raw } = n;
  if (!sk.length) return null;
  const s = sk.join(' ');
  const said = sk.some((w) => VENDOR.test(w));
  const vendor = vendorIn(sk, vendors);
  const grahak = matchCustomer(sk, customers).customer;
  // A grahak said by name stays with the khata, unless the words also name a vendor beyond the grahak's name
  // ("Gupta Dairy" when there is a grahak Rakesh Gupta), or the person said "vendor".
  if (grahak && !said) {
    const g = new Set(normalise(grahak.name).sk);
    if (!vendor || !normalise(vendor.name).sk.some((w) => sk.includes(w) && !g.has(w))) return null;
  }

  // "Vendors ka hisaab", "kis vendor ka kitna baaki", "Gupta Dairy ka kitna dena hai".
  if (ASK.test(s) && !/\b(?:kharid|beca|bec diya|bik)\w*/.test(s)) {
    if (vendor) return command(text, 'query_vendor', { vendor: { id: vendor.id, name: vendor.name } });
    if (said) return command(text, 'query_vendors');
    return null;
  }
  // A new vendor.
  if (said && sk.some((w) => ADD.test(w)) && !/\b(?:kharid|beca|bik)\w*/.test(s)) {
    const name = nameIn(sk, raw);
    const cmd = command(text, 'add_vendor', { name, phone: phoneIn(raw) });
    cmd.missing = name ? [] : ['name'];
    return cmd;
  }
  // Money to or from a known vendor (a sale or purchase of milk is trade.js's).
  if (vendor && !sk.some((w) => LITRE.test(w))) {
    const direction = OUT.test(s) ? 'out' : IN.test(s) ? 'in' : null;
    if (!direction) return null;
    const mode = /\b(?:upi|gpe|gpay|fonpe|phonepe|paytm|online)\b/.test(s) ? 'upi' : /\b(?:cash|cas|kas|kais|nakad|nagad)\b/.test(s) ? 'cash' : null;
    const d = findDates(sk, today, 'past');
    const date = d.dates?.[0] && d.dates[0] <= today ? d.dates[0] : today;
    const cmd = command(text, 'vendor_payment', { vendor: { id: vendor.id, name: vendor.name }, direction, amount: amountIn(sk), mode, date });
    cmd.missing = [!cmd.amount && 'amount', !cmd.mode && 'mode'].filter(Boolean);
    return cmd;
  }
  return null;
}

export function vendorQuestions(cmd) {
  return cmd.missing.map((f) => (
    f === 'name' ? { field: 'name', question: 'Vendor ka naam boliye. Jaise: Gupta Dairy.', options: [], kind: 'text' }
      : f === 'amount' ? { field: 'amount', question: cmd.direction === 'out' ? 'Kitne rupaye diye?' : 'Kitne rupaye aaye?', options: [], kind: 'number' }
        : { field: 'mode', question: 'Cash ya UPI?', options: [{ value: 'cash', label: 'Cash' }, { value: 'upi', label: 'UPI' }] }));
}

export function vendorAnswer(cmd, field, value, spoken) {
  const text = String(spoken ?? value ?? '').trim();
  const { sk, raw } = normalise(text);
  const c = { ...cmd };
  if (field === 'name') { const n = text && text.length <= 50 ? cap(raw.filter((_, i) => !NOT_NAME.test(sk[i])).join(' ') || text) : null; if (!n) return null; c.name = n; }
  else if (field === 'amount') { const n = spoken == null ? Number(value) : amountIn(sk) ?? numberAt(sk, 0)?.n; if (!(n > 0)) return null; c.amount = n; }
  else if (field === 'mode') {
    const m = spoken == null ? value : /\b(?:upi|gpe|gpay|online|paytm)\b/.test(sk.join(' ')) ? 'upi' : /\b(?:cash|cas|kas|kais|nakad|nagad)\b/.test(sk.join(' ')) ? 'cash' : null;
    if (m !== 'cash' && m !== 'upi') return null;
    c.mode = m;
  } else return null;
  c.missing = c.missing.filter((f) => f !== field);
  return c;
}

export function vendorReadback(cmd) {
  if (cmd.intent === 'add_vendor') return `Naya vendor: ${cmd.name || '—'}${cmd.phone ? `, number ${cmd.phone.split('').join(' ')}` : ''}. Grahakon se alag rahega.`;
  if (cmd.intent === 'vendor_payment') {
    const how = cmd.mode ? ` ${cmd.mode === 'upi' ? 'UPI' : 'cash'}` : '';
    return cmd.direction === 'out'
      ? `Vendor ${cmd.vendor.name} ko ${cmd.amount ? rs(cmd.amount) : ''}${how} diye, ${fmtDate(cmd.date)}.`
      : `Vendor ${cmd.vendor.name} se ${cmd.amount ? rs(cmd.amount) : ''}${how} aaye, ${fmtDate(cmd.date)}.`;
  }
  return '';
}

export function validateVendor(db, cmd, today) {
  if (cmd.intent === 'add_vendor') {
    const name = typeof cmd.name === 'string' ? cmd.name.replace(/\s+/g, ' ').trim() : '';
    if (!name || name.length > 60) return 'Vendor ka naam sahi nahi hai.';
    if (db.prepare('SELECT 1 FROM vendors WHERE active=1 AND lower(name)=lower(?)').get(name)) return `${name} pehle se vendor list mein hai.`;
    if (cmd.phone != null && !/^[6-9]\d{9}$/.test(String(cmd.phone))) return 'Phone number 10 ankon ka hona chahiye.';
    cmd.name = name;
    return null;
  }
  const v = db.prepare('SELECT id, name FROM vendors WHERE id=? AND active=1').get(Number(cmd.vendor?.id));
  if (!v) return 'Vendor nahi mila. Naam dobara boliye.';
  cmd.vendor = { id: v.id, name: v.name };
  if (!(typeof cmd.amount === 'number' && cmd.amount >= 1 && cmd.amount <= 10_000_000)) return 'Rakam sahi nahi hai.';
  cmd.amount = round2(cmd.amount);
  if (!['in', 'out'].includes(cmd.direction)) return 'Diye ya aaye?';
  if (!['cash', 'upi'].includes(cmd.mode)) return 'Cash ya UPI?';
  if (!/^\d{4}-\d{2}-\d{2}$/.test(String(cmd.date)) || cmd.date > today || cmd.date < addDays(today, -400)) return 'Tareekh sahi nahi hai.';
  return null;
}

// What each vendor and the dairy owe each other, from trades and payments.
export function vendorBalances(db, { vendorId = null } = {}) {
  const vendors = db.prepare(`SELECT id, name, phone FROM vendors WHERE active=1 ${vendorId ? 'AND id=?' : ''} ORDER BY name`).all(...(vendorId ? [vendorId] : []));
  return vendors.map((v) => {
    const t = db.prepare("SELECT direction, SUM(amount) a, SUM(qty) q, COUNT(*) n FROM trades WHERE status='confirmed' AND vendor_id=? GROUP BY direction").all(v.id);
    const p = db.prepare("SELECT direction, SUM(amount) a FROM vendor_payments WHERE status='confirmed' AND vendor_id=? GROUP BY direction").all(v.id);
    const get = (rows, d, k = 'a') => rows.find((r) => r.direction === d)?.[k] || 0;
    const sold = get(t, 'sale'); const bought = get(t, 'purchase');
    const received = get(p, 'in'); const paid = get(p, 'out');
    const last = db.prepare("SELECT date FROM trades WHERE status='confirmed' AND vendor_id=? ORDER BY date DESC LIMIT 1").get(v.id)?.date || null;
    // Positive: the vendor owes the dairy. Negative: the dairy owes the vendor.
    return { id: v.id, name: v.name, phone: v.phone, sold: round2(sold), bought: round2(bought), received: round2(received), paid: round2(paid),
      soldL: round2(get(t, 'sale', 'q')), boughtL: round2(get(t, 'purchase', 'q')), net: round2((sold - received) - (bought - paid)), last };
  });
}

const owe = (v) => (v.net > 0.5 ? `${v.name} se ${rs(v.net)} lena hai` : v.net < -0.5 ? `${v.name} ko ${rs(-v.net)} dena hai` : `${v.name} ka hisaab barabar hai`);

export function vendorReport(db, cmd) {
  if (cmd.intent === 'query_vendor') {
    const [v] = vendorBalances(db, { vendorId: cmd.vendor.id });
    if (!v) return { readback: 'Vendor nahi mila.', rows: [] };
    const parts = [];
    if (v.bought) parts.push(`aapne ${v.boughtL} litre kharida, ${rs(v.bought)}, ${rs(v.paid)} diye`);
    if (v.sold) parts.push(`aapne ${v.soldL} litre becha, ${rs(v.sold)}, ${rs(v.received)} aaye`);
    return {
      readback: `${parts.length ? `${v.name}: ${parts.join('. ')}. ` : `${v.name} ke saath abhi koi entry nahi. `}${v.net > 0.5 ? `Abhi unse ${rs(v.net)} lena hai` : v.net < -0.5 ? `Abhi aapko ${rs(-v.net)} dena hai` : 'Hisaab barabar hai'}.`,
      rows: [['Kharida', `${v.boughtL} L · ${rs(v.bought)}`], ['Diye', rs(v.paid)], ['Becha', `${v.soldL} L · ${rs(v.sold)}`], ['Aaye', rs(v.received)], ['Baaki', owe(v)]]
        .map(([name, value], id) => ({ id, name, value })),
    };
  }
  const all = vendorBalances(db);
  if (!all.length) return { readback: 'Abhi koi vendor nahi hai. Boliye: naya vendor Gupta Dairy.', rows: [] };
  const toPay = all.filter((v) => v.net < -0.5);
  const toGet = all.filter((v) => v.net > 0.5);
  const sum = (l) => rs(Math.abs(l.reduce((t, v) => t + v.net, 0)));
  const readback = `${all.length} vendor. ${toPay.length ? `Aapko ${sum(toPay)} dena hai, ${toPay.length} ko: ${toPay.slice(0, 3).map((v) => v.name).join(', ')}.` : 'Kisi ko kuch dena nahi.'} `
    + `${toGet.length ? `${sum(toGet)} lena hai, ${toGet.length} se: ${toGet.slice(0, 3).map((v) => v.name).join(', ')}.` : 'Kisi se kuch lena nahi.'}`;
  return { readback, rows: all.map((v) => ({ id: v.id, name: v.name, value: v.net > 0.5 ? `lena ${rs(v.net)}` : v.net < -0.5 ? `dena ${rs(-v.net)}` : 'barabar' })) };
}
