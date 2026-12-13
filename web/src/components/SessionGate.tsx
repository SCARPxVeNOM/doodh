import { useEffect, useState, type FormEvent, type ReactNode } from 'react';
import { Button } from '@/components/ui/button';
import { api, setBusinessContext } from '../lib/api';
import { storage } from '../lib/format';
import { stopSpeaking } from '../lib/speech';
import { Logo } from './Logo';
import { MicFill } from './MicFill';
import { setCloudVoice, speak } from '../lib/speech';
import { disablePush } from '../lib/push';

export interface Member { accountId: string; businessId: string; name: string }
interface Session { privateMode: boolean; member: Member | null }

function reloadSession() {
  stopSpeaking();
  window.location.reload();
}

function announceSessionChange() {
  storage.set('sessionChange', crypto.randomUUID());
  reloadSession();
}

export default function SessionGate({ children }: { children: (member: Member | null, logout: () => Promise<void>) => ReactNode }) {
  const [session, setSession] = useState<Session | null>(null);
  const [error, setError] = useState('');
  useEffect(() => {
    let active = true;
    api<Session>('/api/session').then((s) => {
      if (active) {
        setBusinessContext(s.member?.businessId);
        storage.set('business', s.member?.businessId || ''); // each dairy keeps its own waiting saves
        setSession(s);
      }
    }).catch((e) => { if (active) setError(e.message); });
    const changed = (event: StorageEvent) => {
      if (event.key === 'ds.sessionChange') reloadSession();
    };
    const restored = (event: PageTransitionEvent) => { if (event.persisted) reloadSession(); };
    window.addEventListener('storage', changed);
    window.addEventListener('pageshow', restored);
    window.addEventListener('dairy-session-expired', reloadSession);
    return () => {
      active = false;
      window.removeEventListener('storage', changed);
      window.removeEventListener('pageshow', restored);
      window.removeEventListener('dairy-session-expired', reloadSession);
    };
  }, []);
  async function logout() {
    await disablePush(); // a shared phone stops getting this dairy's Bazaar alerts
    await api('/api/auth/logout', { method: 'POST', body: {} });
    announceSessionChange();
  }
  if (error) return <main className="main"><h1 className="page-title">Server se jud nahi paaye</h1><p role="alert">{error}</p><Button onClick={reloadSession}>Phir koshish karein</Button></main>;
  if (!session) return null;
  if (session.privateMode && !session.member) return <PhoneLogin />;
  return children(session.member, logout);
}

type Verified = { status: 'signed_in' } | { status: 'new'; ticket: string } | { status: 'invited'; ticket: string; dairy: string; name: string };
type Step = { at: 'phone' } | { at: 'code' } | { at: 'invited'; ticket: string; dairy: string; name: string } | { at: 'profile'; ticket: string };

function PhoneLogin() {
  // Nobody is signed in yet, so the server's speech service is not open: the phone's own is used here.
  useEffect(() => { setCloudVoice(false); }, []);
  const [step, setStep] = useState<Step>({ at: 'phone' });
  const [phone, setPhone] = useState('');
  const [code, setCode] = useState('');
  const [mockCode, setMockCode] = useState('');
  const [name, setName] = useState('');
  const [locality, setLocality] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const digits = phone.replace(/[\s()-]/g, '');
  const international = /^\d{10}$/.test(digits) ? '+91' + digits : digits;
  const post = <T,>(path: string, body: unknown) => api<T>('/api/auth/' + path, { method: 'POST', body });
  async function submit(event: FormEvent) {
    event.preventDefault();
    if (busy) return;
    setError('');
    setBusy(true);
    try {
      if (step.at === 'phone') {
        const sent = await post<{ ok: boolean; mockCode?: string }>('code', { phone: international });
        setMockCode(sent.mockCode || '');
        if (sent.mockCode) speak(`Mock SMS aaya. Code hai ${sent.mockCode.split('').join(' ')}.`);
        setStep({ at: 'code' });
      } else if (step.at === 'code') {
        const result = await post<Verified>('login', { phone: international, code });
        if (result.status === 'new') setStep({ at: 'profile', ticket: result.ticket });
        else if (result.status === 'invited') setStep({ at: 'invited', ticket: result.ticket, dairy: result.dairy, name: result.name });
        else announceSessionChange();
      } else {
        if (step.at === 'invited') await post('join', { ticket: step.ticket });
        else await post('register', { ticket: step.ticket, name, locality });
        announceSessionChange();
      }
    } catch (e) { setError(e instanceof Error ? e.message : 'Phir koshish karein.'); }
    finally { setBusy(false); }
  }
  function restart() { setStep({ at: 'phone' }); setCode(''); setError(''); }
  const field = 'rounded-lg border border-input bg-background p-2 text-base text-foreground';
  const go = { phone: 'SMS code mangaiye', code: 'Aage badhein', invited: 'Haan, judna hai', profile: 'Khata kholein' }[step.at];
  return <main className="mx-auto my-12 w-full max-w-md rounded-2xl border border-border bg-card p-6 text-card-foreground">
    <div className="wordmark"><Logo /><span className="wordmark-text">Dairy<span>Sathi</span></span></div>
    <h1 className="page-title">{step.at === 'invited' ? `${step.name}, ${step.dairy} mein judna hai?` : 'Apna khata kholein'}</h1>
    <form className="grid gap-4" onSubmit={submit}>
      {(step.at === 'phone' || step.at === 'code') && <label className="grid gap-1">Mobile number<span className="fill-row"><input className={field} autoComplete="tel" type="tel" placeholder="98765 43210" required readOnly={step.at === 'code'} value={phone} onChange={e => setPhone(e.target.value)} />{step.at === 'phone' && <MicFill digits label="Number boliye" ask="Apna mobile number boliye, ek ek ank." onHeard={setPhone} />}</span></label>}
      {step.at === 'code' && <label className="grid gap-1">SMS ka code<span className="fill-row"><input className={field} inputMode="numeric" autoComplete="one-time-code" autoFocus required value={code} onChange={e => setCode(e.target.value.trim())} /><MicFill digits label="Code boliye" ask="SMS mein aaya code boliye." onHeard={setCode} /></span></label>}
      {step.at === 'code' && mockCode && (
        <div className="mock-sms" role="status">
          <span>Mock SMS · DairySathi</span>
          <strong>Aapka code {mockCode} hai</strong>
          <Button type="button" variant="outline" size="sm" onClick={() => setCode(mockCode)}>Code bhariye</Button>
        </div>
      )}
      {step.at === 'invited' && <p>Aap is dairy ka poora khata dekh aur badal sakenge.</p>}
      {step.at === 'profile' && <>
        <label className="grid gap-1">Aapka naam<span className="fill-row"><input className={field} autoComplete="name" autoFocus required maxLength={200} value={name} onChange={e => setName(e.target.value)} /><MicFill label="Naam boliye" ask="Aapka naam kya hai?" onHeard={setName} /></span></label>
        <label className="grid gap-1">Gaon ya mohalla<span className="fill-row"><input className={field} required maxLength={200} value={locality} onChange={e => setLocality(e.target.value)} /><MicFill label="Jagah boliye" ask="Aapka gaon ya mohalla kaunsa hai?" onHeard={setLocality} /></span></label>
      </>}
      {error && <p role="alert">{error}</p>}
      <Button type="submit" disabled={busy}>{busy ? 'Rukiye…' : go}</Button>
      {step.at === 'invited' && <Button variant="ghost" type="button" disabled={busy} onClick={() => { setError(''); setStep({ at: 'profile', ticket: step.ticket }); }}>Nahi, apna alag khata kholein</Button>}
      {step.at !== 'phone' && <Button variant="ghost" type="button" disabled={busy} onClick={restart}>Number badlein ya naya code mangayein</Button>}
    </form>
  </main>;
}
