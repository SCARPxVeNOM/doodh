// Customer-facing bill (parchi) built only from the deterministic statement.
import { fmtDate, fmtDates, fmtMonth, fmtSpan } from './dates.js';
import { fmtQty, fmtRs } from './actions.js';

export function billLines(st) {
  const lines = [];
  if (st.opening) lines.push({ label: 'Pichhla baaki (opening balance)', amount: st.opening });
  for (const g of st.regular) {
    lines.push({ label: `Doodh ${fmtSpan(g.from, g.to)}: ${g.litres} L × ${fmtRs(g.rate)}`, amount: g.amount });
  }
  for (const x of st.paidExtras) lines.push({ label: `Extra ${fmtDate(x.date)}: ${fmtQty(x.qty)} × ${fmtRs(x.rate)}`, amount: x.amount });
  if (st.skips.length) {
    const byRate = new Map();
    for (const s of st.skips) {
      const k = s.rate;
      const g = byRate.get(k) || { dates: [], qty: 0, amount: 0, rate: k };
      g.dates.push(s.date); g.qty += s.qty; g.amount += s.amount;
      byRate.set(k, g);
    }
    for (const g of byRate.values()) {
      lines.push({ label: `Doodh nahi liya (${fmtDates(g.dates)}): ${round(g.qty)} L × ${fmtRs(g.rate)}`, amount: -round(g.amount) });
    }
  }
  for (const c of st.compensations) {
    if (!c.reversal) continue;
    lines.push({ label: `Compensation diya ${fmtDate(c.date)}: ${fmtQty(c.qty)} (chhoote doodh ke badle)`, amount: c.reversal });
  }
  for (const n of st.notReceived) lines.push({ label: `Doodh nahi mila ${fmtDate(n.date)}: ${fmtQty(n.qty)}`, amount: -n.amount });
  lines.push({ label: 'Kul dena (total payable)', amount: st.payable, strong: true });
  for (const p of st.payments) lines.push({ label: `Payment mila ${fmtDate(p.date)} (${p.mode === 'upi' ? 'UPI' : 'Cash'})`, amount: -p.amount });
  lines.push({ label: st.closing >= 0 ? 'Baaki (balance due)' : 'Advance jama', amount: st.closing, strong: true });
  return lines;
}

const round = (n) => Math.round(n * 100) / 100;

export function whatsappText(customer, st, { business = process.env.BUSINESS_NAME || 'DairySathi Doodh Seva', upiId = process.env.UPI_ID } = {}) {
  const pad = (s, n) => (s.length >= n ? s : s + ' '.repeat(n - s.length));
  const rows = billLines(st).map((l) => `${l.strong ? '*' : ''}${l.label}${l.strong ? '*' : ''}\n   ${pad('', 2)}${l.amount < 0 ? '−' : ''}${fmtRs(Math.abs(l.amount))}`);
  const due = st.closing;
  return [
    `🥛 *${business}*`,
    `Namaste ${customer.name} ji,`,
    `${fmtMonth(st.month)} ka doodh ka hisaab:`,
    '',
    ...rows,
    '',
    due > 0
      ? `Kripya ${fmtRs(due)} jama karein${upiId ? ` — UPI: ${upiId}` : ''}. Dhanyavaad 🙏`
      : 'Koi baaki nahi. Dhanyavaad 🙏',
  ].join('\n');
}

export function reminderText(customer, due, month, { business = process.env.BUSINESS_NAME || 'DairySathi Doodh Seva', upiId = process.env.UPI_ID } = {}) {
  return `🥛 *${business}*\nNamaste ${customer.name} ji, ${fmtMonth(month)} tak ka ${fmtRs(due)} baaki hai. Suvidha anusaar jama kar dijiye${upiId ? ` (UPI: ${upiId})` : ''}. Dhanyavaad 🙏`;
}

export function waLink(phone, text) {
  const digits = String(phone || '').replace(/\D/g, '');
  const num = digits.length === 10 ? `91${digits}` : digits;
  return `https://wa.me/${num}?text=${encodeURIComponent(text)}`;
}
