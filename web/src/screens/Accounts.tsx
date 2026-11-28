import { useEffect, useState } from 'react';
import { Button } from '@/components/ui/button';
import { Mic, ReceiptText, Send } from 'lucide-react';
import type { Shared } from '../App';
import { api } from '../lib/api';
import { fmtDate, fmtMonth, rs } from '../lib/format';
import type { MonthBills } from '../lib/types';
import { Overview } from '../components/HomePanels';
import { MonthBillsList, SendAll } from '../components/Receipts';

const prevMonth = (m: string) => {
  const [y, mo] = m.split('-').map(Number);
  return new Date(Date.UTC(y, mo - 2, 1)).toISOString().slice(0, 7);
};

// The whole dairy's money: today's numbers, the month for every customer, and their receipts.
// One customer's bill line by line is on their own page under Grahak.
export default function Accounts({ meta, tick, go }: Shared) {
  const [month, setMonth] = useState(meta.today.slice(0, 7));
  const [bills, setBills] = useState<MonthBills | null>(null);
  const [sending, setSending] = useState(false);

  useEffect(() => {
    let live = true;
    api<MonthBills>(`/api/bills?month=${month}`).then((b) => { if (live) setBills(b); }).catch(() => {});
    return () => { live = false; };
  }, [month, tick]);

  const months: string[] = [];
  for (let m = meta.today.slice(0, 7); months.length < 12; m = prevMonth(m)) months.push(m);
  const t = bills?.totals;

  return (
    <>
      <div className="page-head">
        <div>
          <h1 className="page-title">Hisaab</h1>
          <p className="page-sub">Poori dairy ka hisaab. Kisi grahak ka naam dabakar uska bill dekhiye.</p>
        </div>
      </div>

      <section className="panel" aria-labelledby="bills-title">
        <div className="panel-head">
          <h2 className="h2" id="bills-title"><ReceiptText aria-hidden="true" />Sabka hisaab</h2>
          <select className="field month-pick" value={month} onChange={(e) => { setMonth(e.target.value); setSending(false); }} aria-label="Mahina">
            {months.map((m) => <option key={m} value={m}>{fmtMonth(m)}</option>)}
          </select>
        </div>
        {bills && t && (t.customers ? (
          <>
            <p className="panel-sub">{bills.partial ? `${fmtDate(bills.through)} tak` : 'Poora mahina'}, {t.customers} grahak{t.sent ? `. ${t.sent} ko receipt bheji ja chuki hai` : ''}.</p>
            <dl className="facts month-facts">
              <div><dt>Doodh ka</dt><dd className="num">{rs(t.charges)}</dd></div>
              <div><dt>Payment aaye</dt><dd className="num">{rs(t.paid)}</dd></div>
              <div><dt>Kul baaki</dt><dd className="num due">{rs(t.due)}</dd></div>
            </dl>
            {sending
              ? <SendAll bills={bills} onClose={() => setSending(false)} />
              : <MonthBillsList bills={bills} onOpen={(id) => go('customers', { customerId: id })} />}
            {!sending && bills.list.some((r) => r.waLink) && (
              <div className="bill-actions">
                <Button variant="whatsapp" onClick={() => setSending(true)}><Send />Sabko receipt bhejiye</Button>
              </div>
            )}
            <p className="voice-hint"><Mic />Bolkar bhi: “Sabka hisaab kar do”, “Sabko receipt bhej do”, “Ramesh ko receipt bhej do”.</p>
          </>
        ) : <p className="muted">{fmtMonth(month)} ka koi hisaab nahi hai.</p>)}
      </section>

      <div className="section-gap overview-stack">
        <Overview tick={tick} go={go} here />
      </div>
    </>
  );
}
