import { useCallback, useEffect, useRef, useState } from 'react';
import { BookOpenText, History, Mic, Truck, Users, WifiOff } from 'lucide-react';
import { api } from './lib/api';
import { storage } from './lib/format';
import type { Activity, Meta } from './lib/types';
import { Logo } from './components/Logo';
import { OperatorBadge, OperatorDialog } from './components/Operator';
import { Toast, type ToastMsg } from './components/Toast';
import Speak from './screens/Speak';
import Delivery from './screens/Delivery';
import Customers from './screens/Customers';
import Accounts from './screens/Accounts';
import Log from './screens/Log';

export type View = 'speak' | 'delivery' | 'customers' | 'accounts' | 'log';

const NAV: { id: View; label: string; icon: typeof Mic }[] = [
  { id: 'speak', label: 'Bolo', icon: Mic },
  { id: 'delivery', label: 'Delivery', icon: Truck },
  { id: 'customers', label: 'Grahak', icon: Users },
  { id: 'accounts', label: 'Hisaab', icon: BookOpenText },
  { id: 'log', label: 'Family log', icon: History },
];

export interface Shared {
  meta: Meta;
  operator: string;
  tick: number; // bumps whenever either family phone saves something
  notify: (text: string, tone?: ToastMsg['tone'], action?: ToastMsg['action']) => void;
  refresh: () => void;
  go: (v: View, opts?: { customerId?: number }) => void;
  focusCustomer: number | null;
}

const viewFromHash = (): View => {
  const h = location.hash.replace('#', '') as View;
  return NAV.some((n) => n.id === h) ? h : 'speak';
};

export default function App() {
  const [meta, setMeta] = useState<Meta | null>(null);
  const [failed, setFailed] = useState<string | null>(null);
  const [view, setView] = useState<View>(viewFromHash);
  const [operator, setOperator] = useState(storage.get('operator') || '');
  const [askWho, setAskWho] = useState(!storage.get('operator'));
  const [tick, setTick] = useState(0);
  const [toast, setToast] = useState<ToastMsg | null>(null);
  const [focusCustomer, setFocusCustomer] = useState<number | null>(null);
  const [online, setOnline] = useState(true);
  const version = useRef<number | null>(null);

  const notify = useCallback((text: string, tone: ToastMsg['tone'] = 'ok', action?: ToastMsg['action']) => setToast({ text, tone, id: Date.now(), action }), []);
  const refresh = useCallback(() => setTick((x) => x + 1), []);

  // Each tab is a history entry, so the phone's Back button returns to the previous tab.
  const go = useCallback((v: View, opts?: { customerId?: number }) => {
    setFocusCustomer(opts?.customerId ?? null);
    setView(v);
    if (location.hash !== `#${v}`) history.pushState(null, '', `#${v}`);
    window.scrollTo({ top: 0 });
  }, []);

  useEffect(() => {
    const sync = () => { setFocusCustomer(null); setView(viewFromHash()); };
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
          const me = storage.get('operator');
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
  }, [notify]);

  if (failed) return <div className="main"><h1 className="page-title">Server se jud nahi paaye</h1><p className="page-sub">{failed}. Server chal raha hai, check kariye, phir page refresh kariye.</p></div>;
  if (!meta) return null;

  const shared: Shared = { meta, operator: operator || 'Family', tick, notify, go, focusCustomer, refresh };
  const screen = {
    speak: <Speak {...shared} />,
    delivery: <Delivery {...shared} />,
    customers: <Customers {...shared} />,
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
            <button key={id} aria-current={view === id ? 'page' : undefined} onClick={() => go(id)}><Icon />{label}</button>
          ))}
        </nav>
        <div className="side-foot">
          <OperatorBadge name={operator} onClick={() => setAskWho(true)} />
          <div className={`side-status${online ? '' : ' down'}`} role="status"><i />{online ? 'Dono phone sync mein' : 'Server se sampark nahi'}</div>
        </div>
      </aside>

      <header className="mobile-head">
        <a className="wordmark" href="#speak" onClick={(e) => { e.preventDefault(); go('speak'); }}>
          <Logo /><span className="wordmark-text">Dairy<span>Sathi</span></span>
        </a>
        <OperatorBadge name={operator} onClick={() => setAskWho(true)} />
      </header>

      <main className="main">
        {!online && (
          <div className="offline-bar" role="alert">
            <WifiOff />
            <span>Server se sampark toot gaya hai. Abhi ki entries save nahi hongi. Net aate hi apne aap jud jayega.</span>
          </div>
        )}
        {screen}
      </main>

      <nav className="bottom-nav" aria-label="Sections">
        {NAV.map(({ id, label, icon: Icon }) => (
          <button key={id} aria-current={view === id ? 'page' : undefined} onClick={() => go(id)}><Icon />{label === 'Family log' ? 'Log' : label}</button>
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
