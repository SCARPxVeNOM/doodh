import { useEffect, useMemo, useState } from 'react';
import { Button } from '@/components/ui/button';
import { Check, CircleSlash, FileText, PhoneOff, Send, Share2, SkipForward } from 'lucide-react';
import { api, privateBusinessActive } from '../lib/api';
import { fmtMonth, rs } from '../lib/format';
import type { MonthBillRow, MonthBills } from '../lib/types';
import { t } from '../lib/i18n';

// Note in the family log that a receipt went out, so the other phone sees it too.
export const markSent = (customerId: number, month: string) =>
  api('/api/receipts/sent', { method: 'POST', body: { customerId, month } }).catch(() => {});

// Phones that can hand a file to WhatsApp (Android Chrome, iPhone Safari) get the PDF itself.
const canShareFiles = () => {
  try { return typeof navigator !== 'undefined' && 'canShare' in navigator && navigator.canShare({ files: [new File([''], 'r.pdf', { type: 'application/pdf' })] }); }
  catch { return false; }
};

async function sharePdf(url: string, file: string, title: string) {
  const response = await fetch(new URL(url, location.href).pathname, { cache: 'no-store' });
  if (!response.ok) throw new Error(t('Could not get the receipt.'));
  const blob = await response.blob();
  await navigator.share({ files: [new File([blob], file, { type: 'application/pdf' })], title });
}

interface ButtonsProps {
  customerId: number; month: string; name: string;
  waLink: string | null; receiptUrl?: string | null; receiptFile?: string;
  versions?: { version: number }[];
  onSent?: () => void;
  size?: 'sm' | 'default';
}

/* One customer's receipt: WhatsApp with the PDF link, the PDF itself, and the phone's share sheet. */
export function ReceiptButtons(props: ButtonsProps) {
  if (!privateBusinessActive()) return <ReceiptLinks {...props} />;
  if (!props.versions?.length) return <span className="muted small">PDF link ke liye pehle bill final kariye.</span>;
  return <PrivateReceipt key={`${props.customerId}-${props.month}-${props.versions[0].version}`} {...props} versions={props.versions} />;
}

function PrivateReceipt(props: ButtonsProps & { versions: { version: number }[] }) {
  const [version, setVersion] = useState(props.versions[0].version);
  return <>
    <label>{t('Final bill')} <select value={version} onChange={event => setVersion(Number(event.target.value))}>
      {props.versions.map(v => <option key={v.version} value={v.version}>v{v.version}</option>)}
    </select></label>
    <ShareVersion key={version} {...props} version={version} />
  </>;
}

function ShareVersion(props: ButtonsProps & { version: number }) {
  const [link, setLink] = useState<{ receiptUrl: string; waLink: string | null } | null>(null);
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState('');
  async function update(method: 'POST' | 'DELETE') {
    setBusy(true);
    setMessage('');
    try {
      const result = await api<{ receiptUrl: string; waLink: string | null }>(`/api/bill/${props.customerId}/share`, {
        method, body: { month: props.month, version: props.version },
      });
      setLink(method === 'POST' ? result : null);
      if (method === 'DELETE') setMessage(t('Shared links for this version are turned off.'));
    } catch (e) { setMessage(e instanceof Error ? e.message : t('Please try again.')); }
    finally { setBusy(false); }
  }
  return <>
    {link ? <ReceiptLinks {...props} {...link} /> :
      <Button variant="outline" disabled={busy} onClick={() => update('POST')}><Share2 />{t('Make a receipt link')}</Button>}
    <Button variant="ghost" disabled={busy} onClick={() => update('DELETE')}>{t('Turn off links for this version')}</Button>
    {message && <span role="status">{message}</span>}
  </>;
}

function ReceiptLinks({ customerId, month, name, waLink, receiptUrl, receiptFile, onSent, size = 'default' }: ButtonsProps) {
  const [shareable] = useState(canShareFiles);
  const sent = () => { markSent(customerId, month); onSent?.(); };
  return (
    <>
      {waLink && (
        <Button asChild variant="whatsapp" size={size}>
          <a href={waLink} target="_blank" rel="noopener" onClick={sent}><Send />{t('Send on WhatsApp')}</a>
        </Button>
      )}
      {receiptUrl && (
        <Button asChild variant="outline" size={size}>
          <a href={receiptUrl} target="_blank" rel="noopener"><FileText />{t('Receipt PDF')}</a>
        </Button>
      )}
      {receiptUrl && shareable && (
        <Button variant="outline" size={size} onClick={() => sharePdf(receiptUrl, receiptFile || 'receipt.pdf', `${name}: ${fmtMonth(month)}`).then(sent).catch(() => {})}>
          <Share2 />PDF share
        </Button>
      )}
    </>
  );
}

/*
 * "Sabko receipt bhejiye". WhatsApp lets no app send a message by itself: each one needs a tap on
 * Send inside WhatsApp. So this walks through the customers one by one. Each tap opens that
 * customer's chat with the bill and the PDF link already written; back in the app, the next one waits.
 */
export function SendAll({ bills, onClose }: { bills: MonthBills; onClose?: () => void }) {
  const queue = useMemo(() => bills.list.filter((r) => r.waLink), [bills]);
  const noPhone = bills.list.filter((r) => !r.waLink);
  const [done, setDone] = useState<Record<number, 'sent' | 'skipped'>>({});
  const current = queue.find((r) => !done[r.id]);
  const sentCount = Object.values(done).filter((x) => x === 'sent').length;

  // Coming back from WhatsApp: keep the next customer in view.
  useEffect(() => { document.getElementById('send-current')?.scrollIntoView({ block: 'nearest', behavior: 'smooth' }); }, [current?.id]);

  const step = (r: MonthBillRow, how: 'sent' | 'skipped') => {
    if (how === 'sent') markSent(r.id, bills.month);
    setDone((d) => ({ ...d, [r.id]: how }));
  };

  return (
    <div className="send-all">
      <div className="send-head">
        <strong>{current ? t('Sending receipts: {at} / {of}', { at: queue.indexOf(current) + 1, of: queue.length }) : t('{n} receipts sent', { n: sentCount })}</strong>
        <span className="muted small">{fmtMonth(bills.month)}{bills.partial ? ` (${t('so far')})` : ''}</span>
      </div>
      <div className="send-bar" aria-hidden="true"><i style={{ width: `${queue.length ? (Object.keys(done).length / queue.length) * 100 : 100}%` }} /></div>

      {current ? (
        <div className="send-now" id="send-current">
          <div>
            <div className="send-name">{current.name}</div>
            <div className="muted small">{current.closing > 0.5 ? t('{amount} due', { amount: rs(current.closing) }) : t('Nothing due')}, {current.phone}</div>
          </div>
          <div className="send-buttons">
            <Button asChild variant="whatsapp" size="lg">
              <a href={current.waLink!} target="_blank" rel="noopener" onClick={() => step(current, 'sent')}><Send />{t('Send to {name}', { name: current.name.split(' ')[0] })}</a>
            </Button>
            <Button variant="ghost" onClick={() => step(current, 'skipped')}><SkipForward />{t('Skip')}</Button>
          </div>
          <p className="muted small send-why">{t('WhatsApp opens with the bill and the PDF link written in. Tap Send there, then come back here.')}</p>
        </div>
      ) : (
        <div className="note ok"><Check />{t('All done. Receipts sent to {n} customers', { n: sentCount })}{Object.values(done).some((x) => x === 'skipped') ? `, ${t('{n} skipped', { n: Object.values(done).filter((x) => x === 'skipped').length })}` : ''}.</div>
      )}

      <ul className="send-list">
        {queue.map((r) => (
          <li key={r.id} data-state={done[r.id] || (r === current ? 'now' : 'wait')}>
            {done[r.id] === 'sent' ? <Check /> : done[r.id] === 'skipped' ? <CircleSlash /> : <span className="dot" />}
            <span>{r.name}</span>
            <span className="num">{rs(r.closing)}</span>
          </li>
        ))}
        {noPhone.map((r) => (
          <li key={r.id} data-state="nophone"><PhoneOff /><span>{r.name}</span><span className="small">{t('no phone')}</span></li>
        ))}
      </ul>
      {onClose && !current && <Button variant="outline" onClick={onClose}>{t('Close')}</Button>}
    </div>
  );
}

/* The month for every customer: what the milk came to, what came in, what is left, and who has their receipt. */
export function MonthBillsList({ bills, onOpen }: { bills: MonthBills; onOpen?: (id: number) => void }) {
  return (
    <ul className="dues month-bills">
      {bills.list.map((r) => (
        <li key={r.id}>
          <button type="button" className="mb-who" onClick={() => onOpen?.(r.id)} disabled={!onOpen}>
            <strong>{r.name}</strong>
            <span className="faint small">{t('{amount} of milk', { amount: rs(r.charges) })}{r.paid ? `, ${t('{amount} received', { amount: rs(r.paid) })}` : ''}{r.sentAt ? `, ${t('receipt sent')}` : ''}</span>
          </button>
          <span className={`num${r.closing > 0.5 ? ' due' : ''}`}>{rs(r.closing)}</span>
          {r.sentAt ? <span className="sent-mark" title={t('Receipt sent')}><Check /></span> : <span />}
        </li>
      ))}
    </ul>
  );
}
