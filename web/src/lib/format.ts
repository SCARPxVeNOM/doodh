const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
const MONTHS_FULL = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December'];
const DAYS_HI = ['Ravivaar', 'Somvaar', 'Mangalvaar', 'Budhvaar', 'Guruvaar', 'Shukravaar', 'Shanivaar'];

export const rs = (n: number) => {
  const v = Number(n);
  return `₹${v.toLocaleString('en-IN', Number.isInteger(v) ? {} : { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
};

export const fmtDate = (s?: string | null) => (s ? `${Number(s.slice(8, 10))} ${MONTHS[Number(s.slice(5, 7)) - 1]}` : '');
export const fmtMonth = (m: string) => `${MONTHS_FULL[Number(m.slice(5, 7)) - 1]} ${m.slice(0, 4)}`;
export const weekday = (s: string) => DAYS_HI[new Date(`${s}T00:00:00Z`).getUTCDay()];

export const qtyLabel = (q?: number | null) => {
  if (q == null) return '';
  const named: Record<number, string> = { 0.25: 'Paav', 0.5: '½ L', 0.75: '¾ L', 1.5: '1½ L', 2.5: '2½ L' };
  return named[q] || `${q} L`;
};

export const slotLabel = (s?: string | null) => (s === 'evening' ? 'Shaam' : 'Subah');

export const addDays = (s: string, n: number) => {
  const t = new Date(`${s}T00:00:00Z`);
  t.setUTCDate(t.getUTCDate() + n);
  return t.toISOString().slice(0, 10);
};

export const shiftMonth = (m: string, n: number) => {
  const [y, mo] = m.split('-').map(Number);
  const d = new Date(Date.UTC(y, mo - 1 + n, 1));
  return d.toISOString().slice(0, 7);
};

// "13–15 Oct", "30 Nov – 2 Dec", "13, 15 Oct" or "13 Oct, 2 Nov".
export function fmtDateSpan(list: string[]) {
  if (!list.length) return '';
  const d = [...new Set(list)].sort();
  if (d.length === 1) return fmtDate(d[0]);
  const day = (s: string) => Number(s.slice(8, 10));
  const mon = (s: string) => MONTHS[Number(s.slice(5, 7)) - 1];
  const sameMonth = d.every((x) => x.slice(0, 7) === d[0].slice(0, 7));
  const contiguous = d.every((x, i) => i === 0 || addDays(d[i - 1], 1) === x);
  if (contiguous) return sameMonth ? `${day(d[0])}–${day(d.at(-1)!)} ${mon(d[0])}` : `${fmtDate(d[0])} – ${fmtDate(d.at(-1))}`;
  if (sameMonth) return `${d.map(day).join(', ')} ${mon(d[0])}`;
  return d.map(fmtDate).join(', ');
}

// A run of days from one date to another: "1–28 Nov" or "30 Nov – 2 Dec".
export function fmtSpan(from: string, to: string) {
  if (from === to) return fmtDate(from);
  if (from.slice(0, 7) === to.slice(0, 7)) return `${Number(from.slice(8, 10))}–${fmtDate(to)}`;
  return `${fmtDate(from)} – ${fmtDate(to)}`;
}

export function fmtDateList(list: string[]) {
  if (!list.length) return '';
  return list.length > 1 ? `${fmtDateSpan(list)} (${new Set(list).size} din)` : fmtDate(list[0]);
}

// Short litre figure for tight spaces like a calendar cell.
export const qtyShort = (q: number) => {
  const whole = Math.floor(q);
  const frac = Math.round((q - whole) * 100) / 100;
  const f: Record<number, string> = { 0.25: '¼', 0.5: '½', 0.75: '¾' };
  if (frac === 0) return String(whole);
  if (f[frac]) return `${whole || ''}${f[frac]}`;
  return String(q);
};

export const utcToDate = (isoUtc: string) => new Date(`${isoUtc.replace(' ', 'T')}Z`);

export function timeAgo(isoUtc: string) {
  const t = utcToDate(isoUtc).getTime();
  const m = Math.round((Date.now() - t) / 60000);
  if (m < 1) return 'abhi';
  if (m < 60) return `${m} min pehle`;
  const h = Math.round(m / 60);
  if (h < 24) return `${h} ghante pehle`;
  return new Date(t).toLocaleDateString('en-IN', { day: 'numeric', month: 'short' });
}

// localStorage can throw in private mode; it only holds per-phone conveniences.
export const storage = {
  get(k: string) { try { return localStorage.getItem(`ds.${k}`); } catch { return null; } },
  set(k: string, v: string) { try { localStorage.setItem(`ds.${k}`, v); } catch { /* private mode */ } },
};
