import { useEffect, useState, type FormEvent, type ReactNode } from 'react';
import { Button } from '@/components/ui/button';
import { api, setBusinessContext } from '../lib/api';
import { storage } from '../lib/format';
import { stopSpeaking } from '../lib/speech';
import { Logo } from './Logo';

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
    await api('/api/auth/logout', { method: 'POST', body: {} });
    announceSessionChange();
  }
  if (error) return <main className="main"><h1 className="page-title">Server se jud nahi paaye</h1><p role="alert">{error}</p><Button onClick={reloadSession}>Phir koshish karein</Button></main>;
  if (!session) return null;
  if (session.privateMode && !session.member) return <PhoneLogin />;
  return children(session.member, logout);
}

function PhoneLogin() {
  const [phone, setPhone] = useState('');
  const [code, setCode] = useState('');
  const [sent, setSent] = useState(false);
  const [register, setRegister] = useState(false);
  const [name, setName] = useState('');
  const [locality, setLocality] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  async function submit(event: FormEvent) {
    event.preventDefault();
    if (busy) return;
    setError('');
    setBusy(true);
    const digits = phone.replace(/[\s()-]/g, '');
    const international = /^\d{10}$/.test(digits) ? '+91' + digits : digits;
    try {
      if (sent) {
        await api('/api/auth/login', { method: 'POST', body: { phone: international, code, ...(register && { name, locality }) } });
        announceSessionChange();
      } else {
        await api('/api/auth/code', { method: 'POST', body: { phone: international } });
        setSent(true);
      }
    } catch (e) { setError(e instanceof Error ? e.message : 'Phir koshish karein.'); }
    finally { setBusy(false); }
  }
  const field = 'rounded-lg border border-input bg-background p-2 text-base text-foreground';
  return <main className="mx-auto my-12 w-full max-w-md rounded-2xl border border-border bg-card p-6 text-card-foreground">
    <div className="wordmark"><Logo /><span className="wordmark-text">Dairy<span>Sathi</span></span></div>
    <h1 className="page-title">Apna khata kholein</h1>
    <form className="grid gap-4" onSubmit={submit}>
      <label className="grid gap-1">Mobile number<input className={field} autoComplete="tel" type="tel" placeholder="98765 43210" required readOnly={sent} value={phone} onChange={e => setPhone(e.target.value)} /></label>
      <label><input type="checkbox" checked={register} onChange={e => setRegister(e.target.checked)} /> Pehli baar khata khol rahe hain</label>
      {register && <>
        <label className="grid gap-1">Aapka naam<input className={field} autoComplete="name" required maxLength={200} value={name} onChange={e => setName(e.target.value)} /></label>
        <label className="grid gap-1">Gaon ya mohalla<input className={field} required maxLength={200} value={locality} onChange={e => setLocality(e.target.value)} /></label>
      </>}
      {sent && <label className="grid gap-1">SMS ka code<input className={field} inputMode="numeric" autoComplete="one-time-code" autoFocus required value={code} onChange={e => setCode(e.target.value.trim())} /></label>}
      {error && <p role="alert">{error}</p>}
      <Button type="submit" disabled={busy}>{busy ? 'Rukiye…' : sent ? 'Khata kholein' : 'SMS code mangaiye'}</Button>
      {sent && <Button variant="ghost" type="button" disabled={busy} onClick={() => { setSent(false); setCode(''); setError(''); }}>Number badlein ya naya code mangayein</Button>}
    </form>
  </main>;
}
