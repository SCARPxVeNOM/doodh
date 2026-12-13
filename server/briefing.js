// Three spoken jobs that cover the whole dairy at once:
//  - "Aaj ka haal batao": the morning summary. Today's rounds, what changed, money that came in, what is owed.
//  - "Kya bol sakte hain?": what the app understands, said aloud with examples.
//  - "Mahina band karo": every household's bill for the last month, read out as totals, finalized after
//    "haan", and then straight on to sending the receipts. One conversation instead of one per customer.

import { finalBillDraft, finalizeBill } from './final-bill.js';
import { addDays, fmtMonth, monthOf, prevMonth } from './dates.js';
import { findPeriod, normalise } from './parser.js';

const command = (text, intent, more) => ({ text, intent, customer: null, candidates: [], missing: [], ...more });
const said = (text) => normalise(text).sk.join(' ');
const rs = (n) => `₹${Math.round(Number(n)).toLocaleString('en-IN')}`;
const round2 = (n) => Math.round(n * 100) / 100;

// In skel() spelling: "haal" is hal, "jaankari" is jankari, "mahina" stays mahina.
const BRIEF = /\b(?:aj|aaj|subah|din) (?:ka|ki|ke) (?:hal|halat|report|riport|jankari|summary|samari|brifing|kam ?kaj)\b|\b(?:aj|aaj) kya kya hai\b|\b(?:summary|samari|briefing|brifing) (?:bata|suna|do|dijie)|^(?:gud )?morning report\b/;
const HELP = /\b(?:kya|kya kya) (?:bol|kah|keh) (?:saka?t|skt)|\b(?:kya|kya kya) kar (?:saka?t|skt)|\bkaise (?:bol|istemal|use|cala)|\b(?:help|madad) (?:karo|kijie|cahie|do)\b|^(?:help|madad)$|\bkya bolna hai\b/;
const CLOSE = /\bmahina (?:band|kloz|close|kat[ae]?m|pura) (?:kar|ho)|\bmahine ka (?:band|kloz|close)\b|\b(?:sab|sabke|sabka|sabhi|sare) (?:ke |ka |grahako ke )?bil (?:final|fainal|pakk[ae])\b|\bmo?a?nth? (?:end|kloz|close)\b/;

export function parseDairyWide(text, { today }) {
  const s = said(text);
  if (!s) return null;
  if (HELP.test(s)) return command(text, 'query_help');
  if (CLOSE.test(s)) {
    const p = findPeriod(normalise(text).sk, today);
    // A month said by name is that month, even this one (which is then refused as not over yet).
    const month = p && !/^(?:Is|Pichhle) (?:hafte|\d)/.test(p.label) ? p.from.slice(0, 7) : prevMonth(monthOf(today));
    return command(text, 'close_month', { month });
  }
  if (BRIEF.test(s)) return command(text, 'query_briefing');
  return null;
}

export const HELP_LINES = [
  ['Doodh band', 'Ramesh ko kal doodh mat dena'],
  ['Extra doodh', 'Suresh ko aaj aadha litre extra diya'],
  ['Payment', 'Amit ne 500 cash diye'],
  ['Naya grahak', 'Naya grahak Ramu, 1 litre subah, 60 rupaye litre'],
  ['Kal ka round', 'Kal kitna doodh jaana hai?'],
  ['Kiska baaki', 'Kiska payment pending hai?'],
  ['Bill', 'Ramesh ka bill dikhao'],
  ['Mahina band', 'Mahina band karo'],
  ['Aaj ka haal', 'Aaj ka haal batao'],
  ['Galti', 'Abhi wala wapas lo'],
  ['Vyapar', 'Gupta Dairy se 200 litre kharida, 48 rupaye'],
  ['Bazaar', '20 litre doodh bechna hai kal subah tak'],
];
export const helpReadback = () => `Aap aise bol sakte hain. ${HELP_LINES.slice(0, 7).map(([, s]) => `“${s}”`).join('. ')}. Aur mahine ke end mein: “Mahina band karo”. Galti ho to: “Abhi wala wapas lo”.`;

// The morning summary, from the same calculations the delivery list, bills and dues use.
export function briefing(db, today, { deliveryList, deliveryReadback, pendingList }) {
  const day = deliveryList(db, today);
  const parts = [];
  const lines = [];
  parts.push(deliveryReadback(day, { today }));
  lines.push(['Subah', `${day.totals.morning} L · ${day.morning.length} ghar`], ['Shaam', `${day.totals.evening} L · ${day.evening.length} ghar`]);
  if (day.skipped.length) lines.push(['Band', day.skipped.map((i) => i.name.split(' ')[0]).join(', ')]);

  const tomorrow = deliveryList(db, addDays(today, 1));
  const changed = [...tomorrow.morning, ...tomorrow.evening].filter((i) => i.tags.length).length + tomorrow.skipped.length;
  if (changed) parts.push(`Kal ke round mein ${changed} badlaav hain.`);

  const paid = db.prepare("SELECT date, SUM(amount) total, COUNT(*) n FROM payments WHERE status='confirmed' AND date BETWEEN ? AND ? GROUP BY date").all(addDays(today, -1), today);
  const byDay = Object.fromEntries(paid.map((r) => [r.date, r]));
  const money = [[today, 'Aaj'], [addDays(today, -1), 'Kal']].filter(([d]) => byDay[d]).map(([d, w]) => `${w} ${rs(byDay[d].total)} aaye`);
  if (money.length) { parts.push(`${money.join(', ')}.`); lines.push(['Paisa aaya', money.join(', ')]); }

  const owed = pendingList(db, today);
  if (owed.length) {
    const total = round2(owed.reduce((t, p) => t + p.due, 0));
    parts.push(`Pichhle mahine ka ${rs(total)} baaki hai, ${owed.length} grahakon par. Sabse zyada ${owed[0].name.split(' ')[0]} ka.`);
    lines.push(['Baaki', `${rs(total)} · ${owed.length} grahak`]);
  }
  // Early in the month, with last month's bills not yet final: say how to close it.
  const last = prevMonth(monthOf(today));
  if (Number(today.slice(8, 10)) <= 7) {
    const open = db.prepare(`SELECT COUNT(*) n FROM customers c WHERE c.active=1 AND c.start_date <= ? AND NOT EXISTS
      (SELECT 1 FROM bills b WHERE b.customer_id = c.id AND b.month = ?)`).get(`${last}-31`, last).n;
    if (open) parts.push(`${fmtMonth(last)} ke ${open} bill abhi final nahi hue. Boliye: mahina band karo.`);
  }
  return { readback: `Namaste. ${parts.join(' ')}`, lines };
}

// Every active household with a bill for the month: its draft and token, so a bill that changes
// between the read-back and "haan" is caught.
export function closeMonthDraft(db, month, today) {
  if (month >= monthOf(today)) return { error: `${fmtMonth(month)} abhi poora nahi hua.` };
  const ids = db.prepare('SELECT id FROM customers WHERE active=1 ORDER BY name').all().map((r) => r.id);
  const drafts = ids.map((id) => ({ id, ...finalBillDraft(db, id, month, today) })).filter((d) => !d.error);
  if (!drafts.length) return { error: `${fmtMonth(month)} ka koi bill nahi hai.` };
  const sum = (f) => round2(drafts.reduce((t, d) => t + f(d.statement), 0));
  const totals = {
    customers: drafts.length, litres: sum((s) => s.litresDelivered), charges: sum((s) => s.monthCharges),
    paid: sum((s) => s.totals.payments), due: sum((s) => Math.max(0, s.closing)),
    owing: drafts.filter((d) => d.statement.closing > 0.5).length,
    already: drafts.filter((d) => db.prepare('SELECT 1 FROM bills WHERE customer_id=? AND month=? AND snapshot=?').get(d.id, month, d.snapshot)).length,
  };
  const tokens = Object.fromEntries(drafts.map((d) => [d.id, d.token]));
  const readback = `${fmtMonth(month)} ke ${totals.customers} grahakon ke bill final honge: ${totals.litres} litre, ${rs(totals.charges)} ka doodh, `
    + `${rs(totals.paid)} payment aaye, ${totals.owing ? `${rs(totals.due)} baaki ${totals.owing} grahakon par` : 'kisi ka kuch baaki nahi'}.`
    + `${totals.already ? ` ${totals.already} pehle se final hain, waise hi rahenge.` : ''}`;
  return { totals, tokens, readback };
}

// Finalizes them all, or none: if any bill changed since the read-back, nothing is saved and it is read again.
export function closeMonth(db, { month, tokens }, { actor, today, tx }) {
  if (!tokens || typeof tokens !== 'object') return { ok: false, invalid: true, error: 'Pehle hisaab sunkar confirm kariye.' };
  const draft = closeMonthDraft(db, month, today);
  if (draft.error) return { ok: false, invalid: true, error: draft.error };
  const same = Object.keys(draft.tokens).length === Object.keys(tokens).length && Object.entries(draft.tokens).every(([id, t]) => tokens[id] === t);
  if (!same) return { ok: false, stale: true, error: 'Hisaab badal gaya. Naya hisaab sunkar confirm kariye.' };
  try {
    return tx(db, () => {
      let made = 0;
      for (const [id, token] of Object.entries(tokens)) {
        const out = finalizeBill(db, { id: Number(id), month, today, actor, expectedToken: token });
        if (!out.ok) throw Object.assign(new Error(out.error), { refused: true });
        if (/final ho gaya/.test(out.message)) made++;
      }
      return { ok: true, month, made, message: `${fmtMonth(month)} band: ${made ? `${made} bill final hue` : 'sab bill pehle se final the'}.` };
    });
  } catch (e) {
    if (!e.refused) throw e;
    return { ok: false, stale: true, error: 'Hisaab badal gaya. Naya hisaab sunkar confirm kariye.' };
  }
}
