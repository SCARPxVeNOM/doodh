// Receipt PDFs, drawn by hand so the app needs no PDF library and no font files.
//
// A receipt link carries its own content: the bill as it stood when it was sent, packed into
// the URL. So the link a customer gets on WhatsApp keeps showing what they were sent, even
// after later entries, and it opens from any server copy (the demo host runs several).
import zlib from 'node:zlib';
import { billLines } from './bill.js';
import { fmtDate, fmtMonth, fmtSpan } from './dates.js';

const MAX_TOKEN = 6000;

// What goes into a receipt: names, dates and the bill lines, nothing else.
export function receiptData(customer, st, { business, upiId, today }) {
  return {
    v: 1,
    b: business,
    u: upiId || '',
    i: customer.id,
    n: customer.name,
    p: customer.phone || '',
    m: st.month,
    f: st.from,
    t: st.to,
    l: billLines(st).map((x) => [x.label, x.amount, x.strong ? 1 : 0]),
    c: st.closing,
    d: today,
  };
}

export const encodeReceipt = (r) => zlib.deflateRawSync(Buffer.from(JSON.stringify(r)), { level: 9 }).toString('base64url');

// Anything malformed is refused rather than drawn.
export function decodeReceipt(token) {
  if (typeof token !== 'string' || !token || token.length > MAX_TOKEN || !/^[A-Za-z0-9_-]+$/.test(token)) return null;
  let r;
  try { r = JSON.parse(zlib.inflateRawSync(Buffer.from(token, 'base64url'), { maxOutputLength: 40_000 }).toString('utf8')); } catch { return null; }
  const str = (x, n) => (typeof x === 'string' ? x.slice(0, n) : '');
  const money = (x) => (typeof x === 'number' && Number.isFinite(x) && Math.abs(x) < 1e8 ? x : null);
  const day = (x) => (typeof x === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(x) ? x : null);
  if (!r || r.v !== 1 || !Array.isArray(r.l) || !day(r.f) || !day(r.t) || !day(r.d) || !/^\d{4}-\d{2}$/.test(r.m || '') || money(r.c) === null) return null;
  const lines = r.l.slice(0, 80).map((x) => (Array.isArray(x) && money(x[1]) !== null ? [str(x[0], 160), x[1], x[2] ? 1 : 0] : null));
  if (lines.some((x) => !x)) return null;
  return { b: str(r.b, 80), u: str(r.u, 80), i: Number(r.i) || 0, n: str(r.n, 60), p: str(r.p, 15), m: r.m, f: r.f, t: r.t, l: lines, c: r.c, d: r.d };
}

export const receiptFileName = (r) => `Receipt-${pdfSafe(r.n).replace(/[^A-Za-z0-9]+/g, '-').replace(/^-|-$/g, '') || 'grahak'}-${fmtMonth(r.m).replace(/\s+/g, '-')}.pdf`;

/* ---------- PDF drawing ---------- */

// Advance widths (1/1000 em) of the standard Helvetica faces for ASCII 32..126.
const HELV = [278, 278, 355, 556, 556, 889, 667, 191, 333, 333, 389, 584, 278, 333, 278, 278, 556, 556, 556, 556, 556, 556, 556, 556, 556, 556, 278, 278, 584, 584, 584, 556,
  1015, 667, 667, 722, 722, 667, 611, 778, 722, 278, 500, 667, 556, 833, 722, 778, 667, 778, 722, 667, 611, 722, 667, 944, 667, 667, 611, 278, 278, 278, 469, 556,
  333, 556, 556, 500, 556, 556, 278, 556, 556, 222, 222, 500, 222, 833, 556, 556, 556, 556, 333, 500, 278, 556, 500, 722, 500, 500, 500, 334, 260, 334, 584];
const HELV_BOLD = [278, 333, 474, 556, 556, 889, 722, 238, 333, 333, 389, 584, 278, 333, 278, 278, 556, 556, 556, 556, 556, 556, 556, 556, 556, 556, 333, 333, 584, 584, 584, 611,
  975, 722, 722, 722, 722, 667, 611, 778, 722, 278, 556, 722, 611, 833, 722, 778, 667, 778, 722, 667, 611, 722, 667, 944, 667, 667, 611, 333, 278, 333, 584, 556,
  333, 556, 611, 556, 611, 556, 333, 611, 611, 278, 278, 556, 278, 889, 611, 611, 611, 611, 389, 556, 333, 611, 556, 778, 556, 556, 500, 389, 280, 389, 584];

// The built-in PDF fonts only cover Western characters (WinAnsi): ₹ becomes "Rs", and a
// name written in another script is kept out rather than printed as boxes.
const WIN = { '×': 215, '–': 150, '—': 151, '‘': 145, '’': 146, '“': 147, '”': 148, '•': 149, '…': 133 };
function pdfSafe(s) {
  return String(s ?? '')
    .replace(/₹\s?/g, 'Rs ')
    .replace(/−/g, '-')
    .replace(/[^\x20-\x7e -ÿ×–—‘’“”•…]/g, '')
    .replace(/\s+/g, ' ')
    .trim();
}
const esc = (s) => [...s].map((ch) => {
  if (ch === '(' || ch === ')' || ch === '\\') return `\\${ch}`;
  const c = WIN[ch] ?? ch.charCodeAt(0);
  return c < 128 ? ch : `\\${c.toString(8).padStart(3, '0')}`;
}).join('');

function textWidth(s, size, bold) {
  const t = bold ? HELV_BOLD : HELV;
  let w = 0;
  for (const ch of s) {
    const c = ch.charCodeAt(0);
    w += c >= 32 && c <= 126 ? t[c - 32] : ch === '×' ? 584 : 556;
  }
  return (w * size) / 1000;
}

function wrap(s, size, bold, max) {
  const out = [];
  let line = '';
  for (const word of s.split(' ')) {
    const next = line ? `${line} ${word}` : word;
    if (line && textWidth(next, size, bold) > max) { out.push(line); line = word; } else line = next;
  }
  if (line) out.push(line);
  return out.length ? out : [''];
}

const hex = (h) => [1, 3, 5].map((i) => (parseInt(h.slice(i, i + 2), 16) / 255).toFixed(3)).join(' ');
const C = { neel: '#2c3793', ink: '#171c3f', ink2: '#5a5f7d', rule: '#b9cbe8', margin: '#d9706a', wash: '#fdf3dc', due: '#c8372d', clear: '#2e7d4f', white: '#ffffff', head2: '#dfe3ff' };

const rupees = (n) => {
  const a = Math.abs(n);
  const s = a.toLocaleString('en-IN', { minimumFractionDigits: Number.isInteger(a) ? 0 : 2, maximumFractionDigits: 2 });
  return `${n < 0 ? '- ' : ''}Rs ${s}`;
};

export function receiptPdf(r) {
  const W = 420;
  const X = 30;            // left edge of text
  const R = W - 30;        // right edge for amounts
  const LABEL_X = 54;      // labels sit right of the red khata margin
  const LABEL_W = R - LABEL_X - 92;
  const lines = r.l.map(([label, amount, strong]) => ({ label: pdfSafe(label), amount, strong }));
  const last = lines.at(-1);
  const rows = lines.slice(0, -1).map((l) => ({ ...l, wrapped: wrap(l.label, 10, l.strong, LABEL_W) }));
  const rowH = (row) => Math.max(24, 13 * row.wrapped.length + 11);
  const tableH = rows.reduce((s, row) => s + rowH(row), 0);
  const H = Math.max(595, Math.ceil(212 + tableH + 150));

  const ops = [];
  const y = (top) => (H - top).toFixed(2);
  const text = (s, x, top, { size = 10, bold = false, color = C.ink, align = 'left' } = {}) => {
    const t = pdfSafe(s);
    const left = align === 'right' ? x - textWidth(t, size, bold) : x;
    ops.push(`BT /${bold ? 'F2' : 'F1'} ${size} Tf ${hex(color)} rg ${left.toFixed(2)} ${y(top)} Td (${esc(t)}) Tj ET`);
  };
  const rect = (x, top, w, h, color) => ops.push(`${hex(color)} rg ${x} ${y(top + h)} ${w} ${h} re f`);
  const line = (x1, top1, x2, top2, color, width = 0.7) => ops.push(`${hex(color)} RG ${width} w ${x1} ${y(top1)} m ${x2} ${y(top2)} l S`);

  // Header band
  rect(0, 0, W, 74, C.neel);
  text(r.b || 'Doodh ka hisaab', X, 36, { size: 17, bold: true, color: C.white });
  text('Doodh ki receipt', X, 56, { size: 10, color: C.head2 });
  text(`Receipt no. ${r.m.replace('-', '')}-${r.i}`, R, 56, { size: 9, color: C.head2, align: 'right' });

  // Who and which month
  text('Grahak', X, 104, { size: 8.5, color: C.ink2 });
  text(r.n || 'Grahak', X, 122, { size: 14, bold: true });
  if (r.p) text(r.p, X, 138, { size: 9.5, color: C.ink2 });
  text('Mahina', R, 104, { size: 8.5, color: C.ink2, align: 'right' });
  text(fmtMonth(r.m), R, 122, { size: 12, bold: true, align: 'right' });
  text(`${fmtSpan(r.f, r.t)}${r.t < monthEndOf(r.m) ? ' (ab tak)' : ''}`, R, 138, { size: 9.5, color: C.ink2, align: 'right' });

  // The bill, written on a ruled khata page
  const top0 = 166;
  text('Vivaran', LABEL_X, top0 - 6, { size: 8.5, color: C.ink2 });
  text('Rakam', R, top0 - 6, { size: 8.5, color: C.ink2, align: 'right' });
  line(X, top0, R, top0, C.rule, 1);
  let t = top0;
  for (const row of rows) {
    const h = rowH(row);
    row.wrapped.forEach((ln, k) => text(ln, LABEL_X, t + 16 + k * 13, { size: 10, bold: row.strong }));
    text(rupees(row.amount), R, t + 16, { size: 10, bold: row.strong, color: row.amount < 0 ? C.clear : C.ink, align: 'right' });
    t += h;
    line(X, t, R, t, C.rule, 0.7);
  }
  line(LABEL_X - 8, top0 - 18, LABEL_X - 8, t, C.margin, 0.9);

  // What is left to pay
  const due = r.c > 0.005;
  const boxTop = t + 18;
  rect(X, boxTop, R - X, 58, C.wash);
  text(due ? 'Kul baaki' : r.c < -0.005 ? 'Advance jama' : 'Koi baaki nahi', X + 14, boxTop + 25, { size: 12, bold: true });
  text(due ? 'Kripya jama kar dijiye' : 'Dhanyavaad', X + 14, boxTop + 42, { size: 9, color: C.ink2 });
  text(rupees(Math.abs(r.c)), R - 14, boxTop + 37, { size: 20, bold: true, color: due ? C.due : C.clear, align: 'right' });
  if (last && !/^(Baaki|Advance)/.test(last.label)) text(last.label, X, boxTop + 76, { size: 9, color: C.ink2 });

  // Footer
  let f = boxTop + 86;
  if (r.u && due) { text(`UPI se bhejiye: ${r.u}`, X, f, { size: 10.5, bold: true }); f += 18; }
  text(`${fmtDate(r.d)} ${r.d.slice(0, 4)} ko banaya gaya. Hisaab har din ki entry se juda hai.`, X, H - 28, { size: 8, color: C.ink2 });

  return pdfFile(ops.join('\n'), W, H, `Receipt ${pdfSafe(r.n)} ${fmtMonth(r.m)}`);
}

function monthEndOf(m) {
  const [yy, mm] = m.split('-').map(Number);
  return new Date(Date.UTC(yy, mm, 0)).toISOString().slice(0, 10);
}

function pdfFile(content, W, H, title) {
  const objs = [
    '<< /Type /Catalog /Pages 2 0 R >>',
    '<< /Type /Pages /Kids [3 0 R] /Count 1 >>',
    `<< /Type /Page /Parent 2 0 R /MediaBox [0 0 ${W} ${H}] /Resources << /Font << /F1 4 0 R /F2 5 0 R >> >> /Contents 6 0 R >>`,
    '<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica /Encoding /WinAnsiEncoding >>',
    '<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica-Bold /Encoding /WinAnsiEncoding >>',
    `<< /Length ${Buffer.byteLength(content, 'latin1')} >>\nstream\n${content}\nendstream`,
    `<< /Title (${esc(pdfSafe(title))}) /Producer (DairySathi) >>`,
  ];
  let out = '%PDF-1.4\n';
  const offsets = [];
  objs.forEach((o, i) => { offsets.push(Buffer.byteLength(out, 'latin1')); out += `${i + 1} 0 obj\n${o}\nendobj\n`; });
  const xref = Buffer.byteLength(out, 'latin1');
  out += `xref\n0 ${objs.length + 1}\n0000000000 65535 f \n${offsets.map((o) => `${String(o).padStart(10, '0')} 00000 n \n`).join('')}`;
  out += `trailer\n<< /Size ${objs.length + 1} /Root 1 0 R /Info 7 0 R >>\nstartxref\n${xref}\n%%EOF\n`;
  return Buffer.from(out, 'latin1');
}
