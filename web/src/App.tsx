import { useCallback, useEffect, useRef, useState } from 'react';
import { BookOpenText, History, Mic, MonitorSmartphone, Moon, Sun, Users, WifiOff } from 'lucide-react';
import { api } from './lib/api';
import { flush, waiting } from './lib/outbox';
import { storage } from './lib/format';
import type { Activity, Meta } from './lib/types';
import { applyTheme, getTheme, setTheme, type Theme } from './lib/theme';
import { Button } from '@/components/ui/button';
import { ToggleGroup, ToggleGroupItem } from '@/components/ui/toggle-group';
import { Logo } from './components/Logo';
import { OperatorBadge, OperatorCard, OperatorDialog } from './components/Operator';
import { Toast, type ToastMsg } from './components/Toast';
import SessionGate, { type Member } from './components/SessionGate';
import Speak from './screens/Speak';
import Customers from './screens/Customers';
import Accounts from './screens/Accounts';
import Log from './screens/Log';
import { t, useLang } from './lib/i18n';
import { LanguagePicker } from './components/LanguagePicker';

export type View = 'speak' | 'delivery' | 'customers' | 'accounts' | 'log';

// Delivery lives inside Grahak: same customers, today's round.
const NAV: { id: View; label: string; icon: typeof Mic }[] = [
  { id: 'speak', label: 'Speak', icon: Mic },
  { id: 'customers', label: 'Customers', icon: Users },
  { id: 'accounts', label: 'Accounts', icon: BookOpenText },
  { id: 'log', label: 'Family log', icon: History },
];
const VIEWS: View[] = ['speak', 'delivery', 'customers', 'accounts', 'log'];
const tabOf = (v: View): View => (v === 'delivery' ? 'customers' : v);

export interface Shared {
  signedIn: boolean; // a business of its own, so it has the Bazaar
  meta: Meta;
  operator: string;
  tick: number; // bumps whenever either family phone saves something
  notify: (text: string, tone?: ToastMsg['tone'], action?: ToastMsg['action']) => void;
  refresh: () => void;
  go: (v: View, opts?: { customerId?: number; date?: string }) => void;
  /** What the voice can change besides the page: the theme, who is speaking, signing out. */
  app: { view: View; setTheme: (t: Theme) => void; setOperator: (name: string) => void; logout: (() => Promise<void>) | null };
  focusCustomer: number | null;
  focusDate: string | null;
}

const viewFromHash = (): View => {
  const h = location.hash.replace('#', '') as View;
  return VIEWS.includes(h) ? h : 'speak';
};

export default function App() {
  return <SessionGate>{(member, logout) => <DairyApp member={member} logout={logout} />}</SessionGate>;
}

function DairyApp({ member, logout }: { member: Member | null; logout: () => Promise<void> }) {
  useLang(); // the whole app re-renders in the new language
  const [meta, setMeta] = useState<Meta | null>(null);
  const [failed, setFailed] = useState<string | null>(null);
  const [view, setView] = useState<View>(viewFromHash);
  const [operator, setOperator] = useState(member?.name || storage.get('operator') || '');
  const [askWho, setAskWho] = useState(!member && !storage.get('operator'));
  const [tick, setTick] = useState(0);
  const [toast, setToast] = useState<ToastMsg | null>(null);
  const [focusCustomer, setFocusCustomer] = useState<number | null>(null);
  const [focusDate, setFocusDate] = useState<string | null>(null);
  const [online, setOnline] = useState(true);
  const [queued, setQueued] = useState(() => waiting().length);
  const [theme, setThemeState] = useState<Theme>(getTheme);
  useEffect(() => { applyTheme(theme); }, [theme]);
  const chooseTheme = (t: Theme) => { setTheme(t); setThemeState(t); };
  const version = useRef<number | null>(null);

  const notify = useCallback((text: string, tone: ToastMsg['tone'] = 'ok', action?: ToastMsg['action']) => setToast({ text, tone, id: Date.now(), action }), []);
  const refresh = useCallback(() => setTick((x) => x + 1), []);

  // Each tab is a history entry, so the phone's Back button returns to the previous tab.
  const go = useCallback((v: View, opts?: { customerId?: number; date?: string }) => {
    setFocusCustomer(opts?.customerId ?? null);
    setFocusDate(opts?.date ?? null);
    setView(v);
    if (location.hash !== `#${v}`) history.pushState(null, '', `#${v}`);
    window.scrollTo({ top: 0 });
  }, []);

  useEffect(() => {
    const sync = () => { setFocusCustomer(null); setFocusDate(null); setView(viewFromHash()); };
    window.addEventListener('popstate', sync);
    window.addEventListener('hashchange', sync);
    return () => { window.removeEventListener('popstate', sync); window.removeEventListener('hashchange', sync); };
  }, []);

  useEffect(() => {
    api<Meta>('/api/meta').then((m) => { setMeta(m); version.current = m.version; }).catch((e) => setFailed(e.message));
  }, []);

  // Both phones poll a version number; a change by Maa shows up for Bhai within seconds.
  // A failed poll means saves would fail too, so the app says so instead of pretending.
  useEffect(() => {
    const poll = async () => {
      try {
        const { version: v } = await api<{ version: number }>('/api/version');
        setOnline(true);
        if (version.current !== null && v !== version.current) {
          setTick((x) => x + 1);
          const [last] = await api<Activity[]>('/api/activity?limit=1');
          const me = member?.name || storage.get('operator');
          if (last?.actor && last.actor !== me && last.actor !== 'Seed') notify(`${last.actor}: ${last.detail?.text || last.action}`, 'sync');
        }
        version.current = v;
      } catch { setOnline(false); }
    };
    const t = setInterval(poll, 3000);
    const back = () => { poll(); };
    const gone = () => setOnline(false);
    window.addEventListener('online', back);
    window.addEventListener('offline', gone);
    return () => { clearInterval(t); window.removeEventListener('online', back); window.removeEventListener('offline', gone); };
  }, [notify, member]);

  // Saves kept on the phone while offline: sent as soon as the server answers again.
  useEffect(() => {
    const count = () => setQueued(waiting().length);
    const send = () => flush((text, ok) => { notify(text, ok ? 'ok' : 'error'); if (ok) refresh(); }).then(count);
    window.addEventListener('outbox-change', count);
    window.addEventListener('online', send);
    const t = setInterval(() => { if (waiting().length && navigator.onLine) send(); }, 15_000);
    send();
    return () => { clearInterval(t); window.removeEventListener('outbox-change', count); window.removeEventListener('online', send); };
  }, [notify, refresh]);

  if (failed) return <div className="main"><h1 className="page-title">{t('Could not reach the server')}</h1><p className="page-sub">{failed}. {t('Check that the server is running, then refresh the page.')}</p></div>;
  if (!meta) return null;

  const app = {
    view, setTheme: chooseTheme, logout: member ? logout : null,
    setOperator: (name: string) => { storage.set('operator', name); setOperator(name); setAskWho(false); },
  };
  const shared: Shared = { signedIn: Boolean(member), meta, operator: operator || 'Family', tick, notify, go, app, focusCustomer, focusDate, refresh };
  const signOut = <Button variant="outline" onClick={() => logout().catch(e => notify(e.message, 'error'))}>{t('Sign out')}</Button>;
  const screen = {
    speak: <Speak {...shared} />,
    delivery: <Customers key="delivery" {...shared} tab="delivery" />,
    customers: <Customers key={`c${focusCustomer ?? ''}`} {...shared} tab="list" />,
    accounts: <Accounts {...shared} />,
    log: <Log {...shared} />,
  }[view];

  return (
    <div className="shell">
      <aside className="sidebar">
        <a className="wordmark" href="#speak" onClick={(e) => { e.preventDefault(); go('speak'); }}>
          <Logo /><span className="wordmark-text">Dairy<span>Sathi</span></span>
        </a>
        <nav className="side-nav" aria-label="Sections">
          {NAV.map(({ id, label, icon: Icon }) => (
            <Button key={id} variant="ghost" className={SIDE_ITEM} aria-current={tabOf(view) === id ? 'page' : undefined} onClick={() => go(id)}><Icon />{t(label)}</Button>
          ))}
        </nav>
        <div className="side-foot">
          <LanguagePicker agentsOn={Boolean(meta.agents?.enabled)} className="lang-pick app-lang" />
          <ThemeSwitch theme={theme} onChange={chooseTheme} />
          {member ? <><span>{member.name}</span>{signOut}</> : <OperatorCard name={operator} onClick={() => setAskWho(true)} />}
          <div className={`side-status${online ? '' : ' down'}`} role="status"><i />{online ? t('Both phones in sync') : t('No contact with the server')}</div>
        </div>
      </aside>

      <header className="mobile-head">
        <a className="wordmark" href="#speak" onClick={(e) => { e.preventDefault(); go('speak'); }}>
          <Logo /><span className="wordmark-text">Dairy<span>Sathi</span></span>
        </a>
        <div className="head-tools">
          <LanguagePicker agentsOn={Boolean(meta.agents?.enabled)} className="lang-pick app-lang head-lang" />
          <Button
            variant="outline"
            size="icon-sm"
            className="rounded-full text-muted-foreground"
            onClick={() => chooseTheme(NEXT[theme])}
            aria-label={t('Colours: {name}. Tap to change', { name: t(THEMES[theme].label) })}
            title={t(THEMES[theme].label)}
          >
            {(() => { const I = THEMES[theme].icon; return <I />; })()}
          </Button>
          {member ? signOut : <OperatorBadge name={operator} onClick={() => setAskWho(true)} />}
        </div>
      </header>

      {/* Bolo shows the farm photo through its own glass; every other page sits on one frosted sheet. */}
      <main className={view === 'speak' ? 'main' : 'main sheet-page'}>
        {!online && (
          <div className="offline-bar" role="alert">
            <WifiOff />
            <span>{t('Lost contact with the server. Spoken entries are kept on this phone and save by themselves when the network is back.')}{queued ? ` ${t('{n} waiting.', { n: queued })}` : ''}</span>
          </div>
        )}
        {online && queued > 0 && (
          <div className="offline-bar" role="status"><WifiOff /><span>{t('{n} entries waiting, sending…', { n: queued })}</span></div>
        )}
        {screen}
      </main>
      {/* Every other page keeps a mic too, so the whole app can be run by voice. Outside the frosted
          sheet, which would otherwise hold it in place instead of the screen. */}
      {view !== 'speak' && <Speak key="dock" {...shared} docked />}

      <nav className="bottom-nav" aria-label="Sections">
        {NAV.map(({ id, label, icon: Icon }) => (
          <Button key={id} variant="ghost" className={TAB_ITEM} aria-current={tabOf(view) === id ? 'page' : undefined} onClick={() => go(id)}><Icon />{t(label === 'Family log' ? 'Log' : label)}</Button>
        ))}
      </nav>

      <OperatorDialog
        open={askWho}
        current={operator}
        onPick={(name) => { storage.set('operator', name); setOperator(name); setAskWho(false); }}
        onClose={() => setAskWho(false)}
      />
      <Toast msg={toast} onDone={() => setToast(null)} />
    </div>
  );
}

const THEMES: Record<Theme, { label: string; icon: typeof Sun }> = {
  light: { label: 'Light', icon: Sun },
  dark: { label: 'Dark', icon: Moon },
  auto: { label: 'Like the phone', icon: MonitorSmartphone },
};
const NEXT: Record<Theme, Theme> = { light: 'dark', dark: 'auto', auto: 'light' };

// Navigation is shadcn Buttons; the active tab is marked with aria-current, which also styles it.
const SIDE_ITEM = "h-12 w-full justify-start gap-3 rounded-xl px-3.5 text-base font-medium text-muted-foreground has-[>svg]:px-3.5 aria-[current=page]:bg-primary aria-[current=page]:font-semibold aria-[current=page]:text-primary-foreground aria-[current=page]:shadow-[0_8px_20px_-10px_var(--neel)] aria-[current=page]:hover:bg-primary aria-[current=page]:hover:text-primary-foreground [&_svg:not([class*='size-'])]:size-5";
const TAB_ITEM = "h-auto flex-col gap-0.5 rounded-xl px-0 pt-1.5 pb-1 text-[0.78rem] font-medium text-muted-foreground hover:bg-transparent aria-[current=page]:font-bold aria-[current=page]:text-primary [&_svg]:mt-0 [&_svg:not([class*='size-'])]:size-[22px] aria-[current=page]:[&_svg]:stroke-[2.4]";

function ThemeSwitch({ theme, onChange }: { theme: Theme; onChange: (t: Theme) => void }) {
  return (
    <ToggleGroup type="single" variant="outline" size="sm" className="w-full" value={theme} onValueChange={(v) => v && onChange(v as Theme)} aria-label={t('Colours')}>
      {(Object.keys(THEMES) as Theme[]).map((k) => {
        const { label, icon: Icon } = THEMES[k];
        return (
          <ToggleGroupItem key={k} value={k} title={t(label)} className="flex-1 gap-1.5">
            <Icon />{k === 'auto' ? t('Auto') : t(label)}
          </ToggleGroupItem>
        );
      })}
    </ToggleGroup>
  );
}
