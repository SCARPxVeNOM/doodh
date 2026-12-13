import { useEffect, useState } from 'react';
import { Button } from '@/components/ui/button';
import { Mic, ReceiptText, Send, Store } from 'lucide-react';
import type { Shared } from '../App';
import { api } from '../lib/api';
import { fmtDate, fmtMonth, rs, shiftMonth } from '../lib/format';
import type { MonthBills, VendorRow } from '../lib/types';
import { Overview } from '../components/HomePanels';
import { MonthBillsList, SendAll } from '../components/Receipts';
import { t } from '../lib/i18n';

// The whole dairy's money: today's numbers, the month for every customer, and their receipts.
// One customer's bill line by line is on their own page under Grahak.
export default function Accounts({ meta, tick, go }: Shared) {
  const [month, setMonth] = useState(meta.today.slice(0, 7));
  const [bills, setBills] = useState<MonthBills | null>(null);
  const [sending, setSending] = useState(false);
  const [vendors, setVendors] = useState<VendorRow[] | null>(null);
  useEffect(() => { api<VendorRow[]>('/api/vendors').then(setVendors).catch(() => {}); }, [tick]);

  useEffect(() => {
    let live = true;
    api<MonthBills>(`/api/bills?month=${month}`).then((b) => { if (live) setBills(b); }).catch(() => {});
    return () => { live = false; };
  }, [month, tick]);

  const months: string[] = [];
  for (let m = meta.today.slice(0, 7); months.length < 12; m = shiftMonth(m, -1)) months.push(m);
  const tot = bills?.totals;

  return (
    <>
      <div className="page-head">
        <div>
          <h1 className="page-title">{t('Accounts')}</h1>
          <p className="page-sub">{t('The whole dairy\'s accounts. Tap a customer\'s name to see their bill.')}</p>
        </div>
      </div>

      <section className="panel" aria-labelledby="bills-title">
        <div className="panel-head">
          <h2 className="h2" id="bills-title"><ReceiptText aria-hidden="true" />{t('Everyone\'s bills')}</h2>
          <select className="field month-pick" value={month} onChange={(e) => { setMonth(e.target.value); setSending(false); }} aria-label={t('Month')}>
            {months.map((m) => <option key={m} value={m}>{fmtMonth(m)}</option>)}
          </select>
        </div>
        {bills && tot && (tot.customers ? (
          <>
            <p className="panel-sub">{bills.partial ? t('until {time}', { time: fmtDate(bills.through) }) : t('Whole month')}, {t('{n} customers', { n: tot.customers })}{tot.sent ? `. ${t('Receipts sent to {n}', { n: tot.sent })}` : ''}.</p>
            <dl className="facts month-facts">
              <div><dt>{t('For milk')}</dt><dd className="num">{rs(tot.charges)}</dd></div>
              <div><dt>{t('Payments in')}</dt><dd className="num">{rs(tot.paid)}</dd></div>
              <div><dt>{t('Total due')}</dt><dd className="num due">{rs(tot.due)}</dd></div>
            </dl>
            {sending
              ? <SendAll bills={bills} onClose={() => setSending(false)} />
              : <MonthBillsList bills={bills} onOpen={(id) => go('customers', { customerId: id })} />}
            {!sending && bills.list.some((r) => r.waLink) && (
              <div className="bill-actions">
                <Button variant="whatsapp" onClick={() => setSending(true)}><Send />{t('Send everyone their receipt')}</Button>
              </div>
            )}
            <p className="voice-hint"><Mic />{t('By voice too: “Sabka hisaab kar do”, “Sabko receipt bhej do”, “Ramesh ko receipt bhej do”.')}</p>
          </>
        ) : <p className="muted">{t('No accounts for {month}.', { month: fmtMonth(month) })}</p>)}
      </section>

      {/* The vendor book: what the dairy owes other businesses and what they owe it. Apart from households. */}
      <section className="panel section-gap" aria-labelledby="vendors-title">
        <div className="panel-head"><h2 className="h2" id="vendors-title"><Store aria-hidden="true" />{t('Vendors')}</h2></div>
        {vendors && vendors.length ? (
          <ul className="dues sales" aria-label={t('Vendors')}>
            {vendors.map((v) => (
              <li key={v.id}>
                <div><strong>{v.name}</strong><div className="faint small">{t('Bought')} {rs(v.bought)} · {t('Sold')} {rs(v.sold)}</div></div>
                <span />
                <span className={`num${v.net < -0.5 ? ' due' : ''}`}>{v.net > 0.5 ? t('To get {amount}', { amount: rs(v.net) }) : v.net < -0.5 ? t('To pay {amount}', { amount: rs(-v.net) }) : t('Settled')}</span>
              </li>
            ))}
          </ul>
        ) : <p className="muted">{t('No vendors yet. Say: “Naya vendor Gupta Dairy”.')}</p>}
        <p className="voice-hint"><Mic />{t('By voice: “Gupta Dairy se 200 litre kharida, 48 rupaye”, “Gupta Dairy ko 5000 diye”, “Vendors ka hisaab batao”.')}</p>
      </section>

      <div className="section-gap overview-stack">
        <Overview tick={tick} />
      </div>
    </>
  );
}
