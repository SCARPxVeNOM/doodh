// Date helpers. All dates are plain 'YYYY-MM-DD' strings handled in UTC so a
// server's timezone can never shift a delivery to the wrong day.

const pad = (n) => String(n).padStart(2, '0');

export function toISO(d) {
  return `${d.getUTCFullYear()}-${pad(d.getUTCMonth() + 1)}-${pad(d.getUTCDate())}`;
}

export function parseISO(s) {
  const [y, m, d] = s.split('-').map(Number);
  return new Date(Date.UTC(y, m - 1, d));
}

export function addDays(s, n) {
  const d = parseISO(s);
  d.setUTCDate(d.getUTCDate() + n);
  return toISO(d);
}

// "Today" for the business is the date in India. DEMO_TODAY pins it for demos and tests.
export function todayIST() {
  if (process.env.DEMO_TODAY) return process.env.DEMO_TODAY;
  const parts = new Intl.DateTimeFormat('en-CA', {
    timeZone: 'Asia/Kolkata', year: 'numeric', month: '2-digit', day: '2-digit',
  }).format(new Date());
  return parts; // en-CA formats as YYYY-MM-DD
}

export const monthOf = (s) => s.slice(0, 7);

export function monthStart(month) {
  return `${month}-01`;
}

export function monthEnd(month) {
  const [y, m] = month.split('-').map(Number);
  return toISO(new Date(Date.UTC(y, m, 0)));
}

export function nextMonth(month) {
  const [y, m] = month.split('-').map(Number);
  return toISO(new Date(Date.UTC(y, m, 1))).slice(0, 7);
}

export function prevMonth(month) {
  const [y, m] = month.split('-').map(Number);
  return toISO(new Date(Date.UTC(y, m - 2, 1))).slice(0, 7);
}

export function* eachDay(from, to) {
  for (let d = from; d <= to; d = addDays(d, 1)) yield d;
}

export function dateRange(from, days) {
  return Array.from({ length: days }, (_, i) => addDays(from, i));
}

const MONTHS_EN = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
const MONTHS_FULL = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December'];

export function fmtDate(s) {
  const d = parseISO(s);
  return `${d.getUTCDate()} ${MONTHS_EN[d.getUTCMonth()]}`;
}

export function fmtMonth(month) {
  const [y, m] = month.split('-').map(Number);
  return `${MONTHS_FULL[m - 1]} ${y}`;
}

// A run of days: "5 Nov", "1–28 Nov" or "30 Nov – 2 Dec".
export function fmtSpan(from, to) {
  if (from === to) return fmtDate(from);
  if (monthOf(from) === monthOf(to)) return `${parseISO(from).getUTCDate()}–${fmtDate(to)}`;
  return `${fmtDate(from)} – ${fmtDate(to)}`;
}

// Compact list like "13, 14 Nov", "13–15 Nov" or "30 Nov – 2 Dec" for read-backs.
export function fmtDates(list) {
  if (!list.length) return '';
  if (list.length === 1) return fmtDate(list[0]);
  const sorted = [...list].sort();
  const contiguous = sorted.every((d, i) => i === 0 || addDays(sorted[i - 1], 1) === d);
  if (contiguous && sorted.length > 2) return fmtSpan(sorted[0], sorted.at(-1));
  const sameMonth = sorted.every((d) => monthOf(d) === monthOf(sorted[0]));
  if (sameMonth) {
    return `${sorted.map((d) => parseISO(d).getUTCDate()).join(', ')} ${MONTHS_EN[parseISO(sorted[0]).getUTCMonth()]}`;
  }
  return sorted.map(fmtDate).join(', ');
}
