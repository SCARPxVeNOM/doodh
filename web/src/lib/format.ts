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

export function fmtDateList(list: string[]) {
  if (!list.length) return '';
  if (list.length > 3) return `${fmtDate(list[0])} se ${fmtDate(list.at(-1))}, ${list.length} din`;
  return list.map(fmtDate).join(', ');
}

export function timeAgo(isoUtc: string) {
  const t = new Date(`${isoUtc.replace(' ', 'T')}Z`).getTime();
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
