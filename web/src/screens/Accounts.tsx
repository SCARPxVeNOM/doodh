import { useEffect, useState } from 'react';
import { Button } from '@/components/ui/button';
import { BadgeCheck, Copy, Printer, Send } from 'lucide-react';
import type { Shared } from '../App';
import { api } from '../lib/api';
import { fmtMonth, rs } from '../lib/format';

const prevMonth = (m: string) => {
  const [y, mo] = m.split('-').map(Number);
  return new Date(Date.UTC(y, mo - 2, 1)).toISOString().slice(0, 7);
};
import type { Bill, CustomerSummary, PendingRow } from '../lib/types';
import { Khata } from '../components/Khata';

export default function Accounts({ meta, tick, notify, focusCustomer, refresh }: Shared) {
  const [people, setPeople] = useState<CustomerSummary[]>([]);
  const [cid, setCid] = useState<number | null>(focusCustomer);
  const [month, setMonth] = useState(meta.today.slice(0, 7));
  const [full, setFull] = useState(false);
  const [bill, setBill] = useState<Bill | null>(null);
  const [pending, setPending] = useState<{ total: number; list: PendingRow[] } | null>(null);

  useEffect(() => {
    api<CustomerSummary[]>('/api/customers').then((l) => { setPeople(l); setCid((c) => c ?? l[0]?.id ?? null); });
    api<{ total: number; list: PendingRow[] }>('/api/pending').then(setPending);
  }, [tick]);

  useEffect(() => {
    if (!cid) return;
    let live = true;
    api<Bill>(`/api/bill/${cid}?month=${month}${full ? '&full=1' : ''}`).then((b) => { if (live) setBill(b); });
    return () => { live = false; };
  }, [cid, month, full, tick]);

  // Every month this customer has a bill for, newest first.
  const start = people.find((p) => p.id === cid)?.start_date.slice(0, 7) || meta.today.slice(0, 7);
  const months: string[] = [];
  for (let m = meta.today.slice(0, 7); m >= start && months.length < 36; m = prevMonth(m)) months.push(m);
  if (!months.includes(month)) months.push(month);

  async function finalize() {
    try {
      const r = await api<{ version: number }>(`/api/bill/${cid}/finalize`, { method: 'POST', body: { month } });
      notify(`Bill final ho gaya (version ${r.version})`);
      refresh();
    } catch (e) { notify((e as Error).message, 'error'); }
  }
  async function copy() {
    try { await navigator.clipboard.writeText(bill!.whatsapp); notify('Bill ka message copy ho gaya'); }
    catch { notify('Copy nahi hua. Text select karke copy kariye.', 'error'); }
  }

  return (
    <>
      <div className="page-head">
        <div>
          <h1 className="page-title">Hisaab</h1>
          <p className="page-sub">Har grahak ka mahine ka bill, dated entries se banta hai.</p>
        </div>
      </div>

      <div className="bill-controls no-print">
        <select className="field" value={cid ?? ''} onChange={(e) => setCid(Number(e.target.value))} aria-label="Grahak">
          {people.map((p) => <option key={p.id} value={p.id}>{p.name}</option>)}
        </select>
        <select className="field" value={month} onChange={(e) => setMonth(e.target.value)} aria-label="Mahina">
          {months.map((m) => <option key={m} value={m}>{fmtMonth(m)}</option>)}
        </select>
      </div>
      <label className="check no-print"><input type="checkbox" checked={full} onChange={(e) => setFull(e.target.checked)} />Poore mahine ka bill (baaki dinon ki regular delivery maan kar)</label>

      {bill && <Khata bill={bill} />}
      {bill && !bill.empty && (
        <div className="bill-actions no-print">
          {bill.customer.phone && <Button asChild variant="whatsapp"><a href={bill.waLink} target="_blank" rel="noopener"><Send />WhatsApp par bhejiye</a></Button>}
          <Button variant="outline" onClick={copy}><Copy />Copy</Button>
          <Button variant="outline" onClick={() => window.print()}><Printer />Print ya PDF</Button>
          <Button variant="outline" onClick={finalize}><BadgeCheck />Final kariye</Button>
        </div>
      )}

      {pending && (
        <section className="no-print" style={{ marginTop: 40 }}>
          <h2 className="h2">Kiska paisa baaki hai</h2>
          <div className="dues-total">
            <span className="muted">{pending.list[0] ? `${fmtMonth(pending.list[0].lastMonth)} tak ka kul baaki` : 'Sab clear'}</span>
            <span className="num">{rs(pending.total)}</span>
          </div>
          <ul className="dues">
            {pending.list.map((p) => (
              <li key={p.id}>
                <div><strong>{p.name}</strong><div className="faint small">Is mahine ab tak {rs(p.running)}</div></div>
                <span className="num">{rs(p.due)}</span>
                {p.waLink ? <Button asChild variant="whatsapp" size="sm"><a href={p.waLink} target="_blank" rel="noopener">Yaad dilaiye</a></Button> : <span />}
              </li>
            ))}
          </ul>
          {pending.list.length === 0 && <p className="muted">Pichhle mahine tak sabka paisa aa gaya hai.</p>}
        </section>
      )}
    </>
  );
}
