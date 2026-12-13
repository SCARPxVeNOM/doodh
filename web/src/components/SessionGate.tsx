import { useEffect, useState, type FormEvent, type ReactNode } from 'react';
import { Button } from '@/components/ui/button';
import { api, setBusinessContext } from '../lib/api';
import { storage } from '../lib/format';
import { stopSpeaking } from '../lib/speech';
import { Logo } from './Logo';
import { MicFill } from './MicFill';
import { setCloudVoice, speak } from '../lib/speech';
import { disablePush } from '../lib/push';
import { LanguagePicker } from './LanguagePicker';
import { t, useLang } from '../lib/i18n';
import { lazy, Suspense } from 'react';

const CustomerApp = lazy(() => import('../screens/CustomerApp'));

export interface Member { accountId: string; businessId: string; name: string }
interface Session { privateMode: boolean; member: Member | null; customer?: boolean }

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
    api<Session>('/api/session').then(async (s) => {
      // Nobody from a dairy signed in: perhaps a customer is (the second login).
      if (s.privateMode && !s.member) s.customer = await fetch('/api/customer/me', { cache: 'no-store' }).then((r) => r.ok).catch(() => false);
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
  if (error) return <main className="main"><h1 className="page-title">{t('Could not reach the server')}</h1><p role="alert">{error}</p><Button onClick={reloadSession}>{t('Try again')}</Button></main>;
  if (!session) return null;
  if (session.privateMode && !session.member) return session.customer ? <Suspense fallback={null}><CustomerApp /></Suspense> : <PhoneLogin />;
  return children(session.member, logout);
}

type Verified = { status: 'signed_in' } | { status: 'new'; ticket: string } | { status: 'invited'; ticket: string; dairy: string; name: string };
type Step = { at: 'role' } | { at: 'phone' } | { at: 'code' } | { at: 'invited'; ticket: string; dairy: string; name: string } | { at: 'profile'; ticket: string };
type Role = 'dairy' | 'customer';

function PhoneLogin() {
  useLang();
  // Nobody is signed in yet: the phone listens itself; the read-outs still come in Sarvam's voice (limited per address).
  useEffect(() => { setCloudVoice(false); }, []);
  // Two logins: the doodhwala (or dairy family) who keeps the book, and the customer who reads their own khata.
  const [role, setRole] = useState<Role>(() => (storage.get('loginRole') === 'customer' ? 'customer' : 'dairy'));
  const [step, setStep] = useState<Step>({ at: storage.get('loginRole') ? 'phone' : 'role' });
  const [phone, setPhone] = useState('');
  const [code, setCode] = useState('');
  const [mockCode, setMockCode] = useState('');
  const [name, setName] = useState('');
  const [locality, setLocality] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const digits = phone.replace(/[\s()-]/g, '');
  const international = /^\d{10}$/.test(digits) ? '+91' + digits : digits;
  const post = <T,>(path: string, body: unknown) => api<T>((role === 'customer' ? '/api/customer/auth/' : '/api/auth/') + path, { method: 'POST', body });
  function choose(r: Role) { setRole(r); storage.set('loginRole', r); setStep({ at: 'phone' }); }
  async function submit(event: FormEvent) {
    event.preventDefault();
    if (busy) return;
    setError('');
    setBusy(true);
    try {
      if (step.at === 'phone') {
        const sent = await post<{ ok: boolean; mockCode?: string }>('code', { phone: international });
        setMockCode(sent.mockCode || '');
        if (sent.mockCode) speak(t('Mock SMS arrived. The code is {code}.', { code: sent.mockCode.split('').join(' ') }));
        setStep({ at: 'code' });
      } else if (step.at === 'code') {
        const result = await post<Verified>('login', { phone: international, code });
        if (result.status === 'new') setStep({ at: 'profile', ticket: result.ticket });
        else if (result.status === 'invited') setStep({ at: 'invited', ticket: result.ticket, dairy: result.dairy, name: result.name });
        else announceSessionChange();
      } else {
        if (step.at === 'invited') await post('join', { ticket: step.ticket });
        else if (role === 'customer') await post('register', { ticket: (step as { ticket: string }).ticket, name });
        else await post('register', { ticket: (step as { ticket: string }).ticket, name, locality });
        announceSessionChange();
      }
    } catch (e) { setError(e instanceof Error ? e.message : t('Please try again.')); }
    finally { setBusy(false); }
  }
  function restart() { setStep({ at: 'phone' }); setCode(''); setError(''); }
  const field = 'rounded-lg border border-input bg-background p-2 text-base text-foreground';
  const go = t({ role: 'Continue', phone: 'Get SMS code', code: 'Continue', invited: 'Yes, join', profile: role === 'customer' ? 'Open my khata' : 'Open my book' }[step.at]);
  return <main className="mx-auto my-12 w-full max-w-md rounded-2xl border border-border bg-card p-6 text-card-foreground">
    <div className="wordmark login-head"><Logo /><span className="wordmark-text">Dairy<span>Sathi</span></span><LanguagePicker agentsOn className="lang-pick login-lang" /></div>
    <h1 className="page-title">{step.at === 'invited' ? t('{name}, join {dairy}?', { name: step.name, dairy: step.dairy }) : step.at === 'role' ? t('Who are you?') : role === 'customer' ? t('See your milk khata') : t('Open your dairy book')}</h1>
    {step.at === 'role' && <div className="grid gap-3">
      <Button size="lg" onClick={() => choose('dairy')}>{t('I sell milk (doodhwala / dairy)')}</Button>
      <Button size="lg" variant="outline" onClick={() => choose('customer')}>{t('I buy milk (customer)')}</Button>
      <Button variant="ghost" onClick={() => speak(t('If you sell milk, tap the first button. If you buy milk, tap the second.'))}>{t('Read this out')}</Button>
    </div>}
    {step.at !== 'role' && <form className="grid gap-4" onSubmit={submit}>
      {(step.at === 'phone' || step.at === 'code') && <label className="grid gap-1">{t('Mobile number')}<span className="fill-row"><input className={field} autoComplete="tel" type="tel" placeholder="98765 43210" required readOnly={step.at === 'code'} value={phone} onChange={e => setPhone(e.target.value)} />{step.at === 'phone' && <MicFill digits label={t('Say the number')} ask={t('Say your mobile number, one digit at a time.')} onHeard={setPhone} />}</span></label>}
      {step.at === 'code' && <label className="grid gap-1">{t('SMS code')}<span className="fill-row"><input className={field} inputMode="numeric" autoComplete="one-time-code" autoFocus required value={code} onChange={e => setCode(e.target.value.trim())} /><MicFill digits label={t('Say the code')} ask={t('Say the code from the SMS.')} onHeard={setCode} /></span></label>}
      {step.at === 'code' && mockCode && (
        <div className="mock-sms" role="status">
          <span>Mock SMS · DairySathi</span>
          <strong>{t('Your code is {code}', { code: mockCode })}</strong>
          <Button type="button" variant="outline" size="sm" onClick={() => setCode(mockCode)}>{t('Fill in the code')}</Button>
        </div>
      )}
      {step.at === 'invited' && <p>{t('You will be able to see and change this dairy\'s whole book.')}</p>}
      {step.at === 'profile' && <>
        <label className="grid gap-1">{t('Your name')}<span className="fill-row"><input className={field} autoComplete="name" autoFocus required maxLength={200} value={name} onChange={e => setName(e.target.value)} /><MicFill label={t('Say your name')} ask={t('What is your name?')} onHeard={setName} /></span></label>
        {role === 'dairy' && <label className="grid gap-1">{t('Village or neighbourhood')}<span className="fill-row"><input className={field} required maxLength={200} value={locality} onChange={e => setLocality(e.target.value)} /><MicFill label={t('Say the place')} ask={t('Which village or neighbourhood are you in?')} onHeard={setLocality} /></span></label>}
      </>}
      {error && <p role="alert">{error}</p>}
      <Button type="submit" disabled={busy}>{busy ? t('Please wait…') : go}</Button>
      {step.at === 'invited' && <Button variant="ghost" type="button" disabled={busy} onClick={() => { setError(''); setStep({ at: 'profile', ticket: step.ticket }); }}>{t('No, open a book of my own')}</Button>}
      {step.at !== 'phone' && <Button variant="ghost" type="button" disabled={busy} onClick={restart}>{t('Change the number or get a new code')}</Button>}
      {step.at === 'phone' && <Button variant="ghost" type="button" onClick={() => setStep({ at: 'role' })}>{role === 'customer' ? t('I sell milk: open the dairy book instead') : t('I buy milk: see my khata instead')}</Button>}
    </form>}
  </main>;
}
