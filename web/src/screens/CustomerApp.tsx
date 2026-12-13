import { useEffect, useState, type FormEvent } from 'react';
import { Mic, Square } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { api } from '../lib/api';
import { fmtDate, rs, storage, timeAgo } from '../lib/format';
import { canListen, setCloudVoice, speak, stopSpeaking, useVoice, yesNo } from '../lib/speech';
import { speechLang, t, useLang } from '../lib/i18n';
import type { Bill } from '../lib/types';
import { Khata } from '../components/Khata';
import { MilkCalendar } from '../components/MilkCalendar';
import { MicFill } from '../components/MicFill';
import { Logo } from '../components/Logo';
import { LanguagePicker } from '../components/LanguagePicker';

// The customer's own app: their doodhwalas, their khata with each, and requests by voice.
// Nothing here writes into a dairy's book: a request waits until the doodhwala says haan.

interface Link { id: string; status: 'joined' | 'waiting' | 'invited'; businessId: string | null; dairy: string | null; customerName: string | null;
  doodhwalaPhone: string; doodhwalaName: string | null; inviteLink?: string }
interface Me { customer: { name: string; phone: string }; links: Link[] }
interface KhataView { dairy: { name?: string } | null; today: string; month: string; bill: Bill | null;
  summary: { id: number; name: string; due?: number; balance?: number; qty?: number; slot?: string } | null;
  payments: { date: string; amount: number; mode: string }[];
  requests: { id: number; text: string; status: 'pending' | 'done' | 'declined'; at: string; doneAt: string | null }[] }
interface Said { command: unknown; readback: string; ready: boolean; readOnly?: boolean; questions: { field: string; text: string }[]; answer?: string }

export default function CustomerApp() {
  useLang();
  // Listening goes through Sarvam (Saaras) on the customer's own sign-in; speaking always does.
  useEffect(() => { setCloudVoice(true, '/api/customer/stt'); }, []);
  const [me, setMe] = useState<Me | null>(null);
  const [error, setError] = useState('');
  const [open, setOpen] = useState<string | null>(storage.get('customerDairy'));
  const load = () => api<Me>('/api/customer/me').then(setMe).catch((e) => setError(e.message));
  useEffect(() => { load(); }, []);
  async function logout() {
    stopSpeaking();
    await api('/api/customer/auth/logout', { method: 'POST', body: {} });
    storage.set('sessionChange', crypto.randomUUID());
    window.location.reload();
  }
  if (!me) return error ? <main className="main"><p role="alert">{error}</p></main> : null;
  const joined = me.links.filter((l) => l.status === 'joined');
  const current = joined.find((l) => l.businessId === open) || joined[0];
  return <main className="main customer-app">
    <header className="wordmark login-head"><Logo /><span className="wordmark-text">Dairy<span>Sathi</span></span>
      <LanguagePicker agentsOn className="lang-pick login-lang" /></header>
    <h1 className="page-title">{t('Namaste, {name}', { name: me.customer.name })}</h1>
    {joined.length > 1 && <nav className="chip-row" aria-label={t('Your doodhwalas')}>
      {joined.map((l) => <Button key={l.id} size="sm" variant={l === current ? 'default' : 'outline'} onClick={() => { setOpen(l.businessId); storage.set('customerDairy', l.businessId || ''); }}>{l.dairy}</Button>)}
    </nav>}
    {current?.businessId ? <DairyView key={current.businessId} link={current} /> : <p className="empty-state">{t('Join your doodhwala to see your khata here.')}</p>}
    <Others links={me.links.filter((l) => l.status !== 'joined')} onChange={load} />
    <JoinForm onJoined={load} />
    <Button variant="ghost" onClick={logout}>{t('Sign out')}</Button>
  </main>;
}

function DairyView({ link }: { link: Link }) {
  const base = `/api/customer/dairy/${link.businessId}`;
  const [view, setView] = useState<KhataView | null>(null);
  const [tick, setTick] = useState(0);
  const [error, setError] = useState('');
  useEffect(() => { api<KhataView>(`${base}/khata`).then(setView).catch((e) => setError(e.message)); }, [base, tick]);
  if (error) return <p role="alert">{error}</p>;
  if (!view) return null;
  const s = view.summary;
  return <section className="grid gap-4" aria-label={link.dairy || ''}>
    <h2 className="section-title">{link.dairy}</h2>
    <p className="muted">{t('Your khata is in the name {name}.', { name: s?.name || link.customerName || '' })}</p>
    <Ask base={base} onSent={() => setTick((n) => n + 1)} />
    {view.requests.length > 0 && <div className="card-list">
      <h3>{t('Your requests')}</h3>
      {view.requests.map((r) => <div key={r.id} className="row-line"><span>“{r.text}”</span>
        <span className={`badge ${r.status}`}>{t(r.status === 'done' ? 'Done' : r.status === 'declined' ? 'Not done' : 'Waiting for the doodhwala')}</span>
        <span className="muted">{timeAgo(r.at)}</span></div>)}
    </div>}
    {view.bill && <Khata bill={view.bill} />}
    {s && <MilkCalendar id={s.id} today={view.today} tick={tick} src={(month) => `${base}/calendar?month=${month}`} />}
    <div className="card-list">
      <h3>{t('Payments')}</h3>
      {view.payments.length === 0 ? <p className="empty-state">{t('No payments yet.')}</p>
        : view.payments.map((p, i) => <div key={i} className="row-line"><span>{fmtDate(p.date)}</span><span>{rs(p.amount)}</span><span className="muted">{p.mode}</span></div>)}
    </div>
  </section>;
}

// "Kal doodh mat dena", "aaj 1 litre extra", "doodh nahi aaya", "kitna baaki hai?" — said, read back, sent on haan.
function Ask({ base, onSent }: { base: string; onSent: () => void }) {
  const voice = useVoice(speechLang());
  const [text, setText] = useState('');
  const [said, setSaid] = useState<Said | null>(null);
  const [note, setNote] = useState('');
  const [busy, setBusy] = useState(false);
  const listening = voice.state === 'listening' || voice.state === 'starting';
  useEffect(() => { if (voice.state === 'thinking') voice.setState('idle'); }, [voice.state]);
  const show = (s: Said) => {
    setSaid(s);
    const q = s.questions[0]?.text;
    const line = s.readOnly ? (s.answer || s.readback) : q ? `${s.readback} ${q}` : s.ready ? `${s.readback} ${t('Send it? Say haan or nahi.')}` : s.readback;
    speak(line, () => { if (s.ready && !s.readOnly && canListen) voice.listen(heardYesNo); });
  };
  async function heardYesNo(words: string) {
    const v = yesNo(words);
    if (v === 'yes') await send();
    else if (v === 'no') { setSaid(null); speak(t('Okay, not sent.')); }
  }
  async function say(words: string) {
    if (!words.trim() || busy) return;
    setBusy(true); setNote('');
    try {
      if (said && !said.ready && said.questions[0]) show(await api<Said>(`${base}/answer`, { method: 'POST', body: { command: said.command, field: said.questions[0].field, spoken: words } }));
      else show(await api<Said>(`${base}/say`, { method: 'POST', body: { text: words } }));
      setText('');
    } catch (e) { setNote(e instanceof Error ? e.message : t('Please try again.')); }
    finally { setBusy(false); }
  }
  async function send() {
    if (!said) return;
    setBusy(true);
    try {
      await api(`${base}/send`, { method: 'POST', body: { command: said.command } });
      setSaid(null);
      const done = t('Sent to your doodhwala. It will change when he says haan.');
      setNote(done); speak(done); onSent();
    } catch (e) { setNote(e instanceof Error ? e.message : t('Please try again.')); }
    finally { setBusy(false); }
  }
  const submit = (e: FormEvent) => { e.preventDefault(); say(text); };
  const mic = () => {
    if (listening) { voice.stop(); return; }
    stopSpeaking();
    voice.listen((words) => { setText(words); say(words); });
  };
  return <div className="speak-card grid gap-2">
    <form className="fill-row" onSubmit={submit}>
      {canListen && <Button type="button" size="icon" aria-label={t(listening ? 'Stop' : 'Speak')} onClick={mic}>{listening ? <Square /> : <Mic />}</Button>}
      <input className="rounded-lg border border-input bg-background p-2 text-base text-foreground" value={text} onChange={(e) => setText(e.target.value)}
        placeholder={t('Say: kal doodh mat dena')} aria-label={t('Tell your doodhwala')} />
      <Button type="submit" disabled={busy || !text.trim()}>{t('Continue')}</Button>
    </form>
    {said && <div className="readback" role="status">
      <p>{said.readOnly ? (said.answer || said.readback) : said.readback}</p>
      {said.questions[0] && <p className="muted">{said.questions[0].text}</p>}
      {said.ready && !said.readOnly && <span className="fill-row"><Button disabled={busy} onClick={send}>{t('Yes, send it')}</Button><Button variant="outline" onClick={() => setSaid(null)}>{t('No')}</Button></span>}
    </div>}
    {note && <p role="status">{note}</p>}
  </div>;
}

function Others({ links, onChange }: { links: Link[]; onChange: () => void }) {
  if (links.length === 0) return null;
  const remove = async (id: string) => { await api('/api/customer/unlink', { method: 'POST', body: { id } }); onChange(); };
  return <div className="card-list">
    <h3>{t('Waiting')}</h3>
    {links.map((l) => <div key={l.id} className="row-line">
      <span>{l.dairy || l.doodhwalaName || l.doodhwalaPhone}</span>
      <span className="muted">{t(l.status === 'waiting' ? 'Waiting for the doodhwala to add your number' : 'Not on DairySathi yet')}</span>
      {l.inviteLink && <a className="link" href={l.inviteLink} target="_blank" rel="noreferrer">{t('Invite on WhatsApp')}</a>}
      <Button size="sm" variant="ghost" onClick={() => remove(l.id)}>{t('Remove')}</Button>
    </div>)}
  </div>;
}

function JoinForm({ onJoined }: { onJoined: () => void }) {
  const [phone, setPhone] = useState('');
  const [name, setName] = useState('');
  const [busy, setBusy] = useState(false);
  const [note, setNote] = useState('');
  async function submit(e: FormEvent) {
    e.preventDefault();
    if (busy) return;
    setBusy(true); setNote('');
    try {
      const out = await api<{ message: string }>('/api/customer/link', { method: 'POST', body: { phone, name } });
      setNote(out.message); speak(out.message); setPhone(''); setName(''); onJoined();
    } catch (err) { setNote(err instanceof Error ? err.message : t('Please try again.')); }
    finally { setBusy(false); }
  }
  const field = 'rounded-lg border border-input bg-background p-2 text-base text-foreground';
  return <form className="grid gap-2 card-list" onSubmit={submit}>
    <h3>{t('Add your doodhwala')}</h3>
    <label className="grid gap-1">{t('Doodhwala\'s mobile number')}<span className="fill-row"><input className={field} type="tel" required value={phone} onChange={(e) => setPhone(e.target.value)} placeholder="98765 43210" />
      <MicFill digits label={t('Say the number')} ask={t('Say your doodhwala\'s mobile number, one digit at a time.')} onHeard={setPhone} /></span></label>
    <label className="grid gap-1">{t('Doodhwala\'s name (optional)')}<span className="fill-row"><input className={field} value={name} maxLength={100} onChange={(e) => setName(e.target.value)} />
      <MicFill label={t('Say the name')} ask={t('What is your doodhwala\'s name?')} onHeard={setName} /></span></label>
    <Button type="submit" disabled={busy}>{busy ? t('Please wait…') : t('Join')}</Button>
    {note && <p role="status">{note}</p>}
  </form>;
}
