import { useEffect, useRef, useState } from 'react';
import { Button } from '@/components/ui/button';
import { CalendarDays, KeyRound, Languages, MicOff, Mic, Square, SendHorizontal, Sparkles, Truck } from 'lucide-react';
import type { Shared } from '../App';
import { api } from '../lib/api';
import { fmtDate, storage, weekday } from '../lib/format';
import { canListen, speak, stopSpeaking, useVoice, yesNo } from '../lib/speech';
import type { CommitResult, DeliveryDay, Preview } from '../lib/types';
import { Understood } from '../components/Understood';
import { DayGlance } from '../components/DayGlance';
import { useTaskLog } from '../lib/tasks';
import { CustomersPanel, LogPanel, Overview } from '../components/HomePanels';

const SAY_LIKE = [
  'Ramesh ko agle 3 din doodh mat dena',
  'Amit ne 1000 cash diye',
  'Kal kitna doodh jaana hai?',
  'Kiska payment pending hai?',
  'रमेश को आधा लीटर कंपनसेशन दिया',
  'Amit ka 1000 wala payment cancel karo',
  'Galti ho gayi, abhi wala wapas lo',
];

// Speech recognition languages. Hindi and English are read by the app's own rules;
// the others reach it through the optional Sarvam AI backup, so they need its key.
const LANGS: { code: string; label: string; needsAi?: boolean }[] = [
  { code: 'hi-IN', label: 'हिंदी' },
  { code: 'en-IN', label: 'Hinglish / English' },
  { code: 'mr-IN', label: 'मराठी', needsAi: true },
  { code: 'bn-IN', label: 'বাংলা', needsAi: true },
  { code: 'ta-IN', label: 'தமிழ்', needsAi: true },
  { code: 'te-IN', label: 'తెలుగు', needsAi: true },
  { code: 'gu-IN', label: 'ગુજરાતી', needsAi: true },
  { code: 'kn-IN', label: 'ಕನ್ನಡ', needsAi: true },
  { code: 'ml-IN', label: 'മലയാളം', needsAi: true },
  { code: 'pa-IN', label: 'ਪੰਜਾਬੀ', needsAi: true },
];

export default function Speak({ meta, operator, tick, notify, refresh, go }: Shared) {
  const aiOn = Boolean(meta.ai?.enabled);
  const [lang, setLang] = useState(() => {
    const saved = storage.get('lang') || 'hi-IN';
    // A language that needs Sarvam AI falls back to Hindi when the key is not set.
    return LANGS.some((l) => l.code === saved && (!l.needsAi || aiOn)) ? saved : 'hi-IN';
  });
  const voice = useVoice(lang);
  const [preview, setPreview] = useState<Preview | null>(null);
  const [typed, setTyped] = useState('');
  const [saving, setSaving] = useState(false);
  const [day, setDay] = useState<DeliveryDay | null>(null);
  const handsFree = useRef(false);
  const task = useTaskLog();
  // Anything the mic heard counts as a spoken input before it is acted on.
  const heard = (fn: (t: string) => void) => (t: string) => { task.input('spoken'); fn(t); };
  const [slowStart, setSlowStart] = useState(false);
  const typeBox = useRef<HTMLInputElement>(null);

  // If the mic takes a moment to open, Chrome is usually waiting on its permission prompt.
  useEffect(() => {
    if (voice.state !== 'starting') { setSlowStart(false); return; }
    const t = setTimeout(() => setSlowStart(true), 1200);
    return () => clearTimeout(t);
  }, [voice.state]);
  const previewRef = useRef<Preview | null>(null);
  previewRef.current = preview;

  useEffect(() => { api<DeliveryDay>(`/api/delivery?date=${meta.today}`).then(setDay).catch(() => {}); }, [meta.today, tick]);

  // After every update: read back what was understood, ask what is missing, then listen for the reply.
  // Plain functions on purpose: they must see the current language, not the one from the first render.
  function show(p: Preview, { talk = true } = {}) {
    setPreview(p);
    voice.setState('idle');
    if (!talk) return;
    const c = p.command;
    const q = p.questions.find((x) => !x.soft) || p.questions[0];
    const canSave = p.ready && !p.readOnly && p.conflicts.length === 0;
    task.seen(c.intent, { asked: Boolean(q), understood: c.intent !== 'unknown' });
    if (p.readOnly && !p.questions.length && c.intent !== 'unknown') task.end('answered');
    let say = p.readback;
    if (c.intent === 'bill' && p.bill?.customer.phone && !p.bill.empty) say += ' WhatsApp ka button dabakar bhejiye.';
    if (q) say += ` ${q.question}`;
    else if (p.conflicts.length) say += ` Dhyan dijiye. ${p.conflicts[0].message}`;
    else if (canSave) say += ' Sahi hai?';
    speak(say, () => {
      if (!handsFree.current || !canListen) return;
      if (q) voice.listen(heard((t) => answerSpoken(q.field, t)));
      else if (canSave) voice.listen(heard(confirmSpoken));
    });
  }

  async function send(text: string) {
    voice.setInterim(text);
    voice.setState('thinking');
    try { show(await api<Preview>('/api/parse', { method: 'POST', body: { text } })); }
    catch (e) { voice.setState('idle'); notify((e as Error).message, 'error'); }
  }

  async function answer(field: string, value: string | number) {
    if (!previewRef.current) return;
    try { show(await api<Preview>('/api/answer', { method: 'POST', body: { command: previewRef.current.command, field, value } })); }
    catch (e) { notify((e as Error).message, 'error'); }
  }
  async function answerSpoken(field: string, spoken: string) {
    if (!previewRef.current) return;
    try { show(await api<Preview>('/api/answer', { method: 'POST', body: { command: previewRef.current.command, field, spoken } })); }
    catch (e) { voice.setState('idle'); notify((e as Error).message, 'error'); }
  }
  function confirmSpoken(text: string) {
    const v = yesNo(text);
    if (v === 'yes') save(false);
    else if (v === 'no') { task.end('cancelled'); clear(); speak('Theek hai, cancel kar diya.'); }
    else send(text); // something new entirely: treat it as a fresh instruction
  }

  async function save(force: boolean) {
    const p = previewRef.current;
    if (!p) return;
    setSaving(true);
    try {
      const out = await api<CommitResult>('/api/commit', { method: 'POST', body: { command: p.command, force } });
      if (out.ok) {
        const taskId = task.end('saved');
        const msg = out.message || 'Save ho gaya';
        const undo = out.undo?.audit ? out.undo : null;
        // A misheard name or date can be taken back in one tap. The record is voided, never erased.
        notify(msg, 'ok', undo ? { label: 'Wapas lo', run: () => takeBack(undo, taskId) } : undefined);
        speak(msg);
        clear();
        refresh();
      } else if (out.conflicts) show({ ...p, conflicts: out.conflicts }, { talk: false });
      else notify(out.error || 'Save nahi hua', 'error');
    } catch (e) {
      notify((e as Error).message, 'error');
    } finally { setSaving(false); }
  }

  async function takeBack(undo: NonNullable<CommitResult['undo']>, taskId: Promise<number | null>) {
    try {
      await api('/api/void', { method: 'POST', body: { ...undo, undo: true } });
      const id = await taskId;
      if (id) api(`/api/tasks/${id}/undo`, { method: 'POST' }).catch(() => {});
      notify('Wapas le liya. Log mein dono entries dikhengi.');
      refresh();
    } catch (e) { notify((e as Error).message, 'error'); }
  }

  function clear() {
    setPreview(null);
    voice.setInterim('');
    voice.setState('idle');
    stopSpeaking();
  }

  function onMic() {
    if (voice.state === 'listening' || voice.state === 'starting') { voice.stop(); return; }
    handsFree.current = true;
    task.begin();
    const p = previewRef.current;
    const q = p?.questions.find((x) => !x.soft) || p?.questions[0];
    if (q) voice.listen(heard((t) => answerSpoken(q.field, t)));
    else if (p?.ready && !p.readOnly && !p.conflicts.length) voice.listen(heard(confirmSpoken));
    else voice.listen(heard(send));
  }

  function onType(e: React.FormEvent) {
    e.preventDefault();
    const v = typed.trim();
    if (!v) return;
    handsFree.current = false;
    setTyped('');
    task.input('typed');
    const q = preview?.questions.find((x) => !x.soft);
    // A short reply while a question is open answers it; anything longer is a new instruction.
    if (q && v.split(/\s+/).length <= 3) answerSpoken(q.field, v); else send(v);
  }

  const setLanguage = (l: string) => { setLang(l); storage.set('lang', l); };

  const hello = operator && operator !== 'Family' ? `Namaste, ${operator}` : 'Namaste';
  const listening = voice.state === 'listening' || voice.state === 'starting';

  return (
    <div className="home">
      <header className="home-head">
        <div>
          <p className="hello">{hello}</p>
          <p className="page-sub">Jo badalna hai, bol dijiye. Neeche aaj ka poora hisaab hai.</p>
        </div>
        <div className="date-chip">
          <CalendarDays aria-hidden="true" />
          <span><strong>{fmtDate(meta.today)} {meta.today.slice(0, 4)}</strong><small>{weekday(meta.today)}</small></span>
        </div>
      </header>

      <div className={`dash${preview ? ' has-preview' : ''}`}>
        <section className="hero" aria-labelledby="ask-title">
          <p className="hero-hello">{hello}. {weekday(meta.today)}, {fmtDate(meta.today)}</p>
          <h1 className="ask" id="ask-title">Boliye, kya badalna hai?</h1>

          <div className="voice-row">
            <button
              className="mic"
              data-state={voice.error && voice.state === 'idle' ? 'problem' : voice.state}
              onClick={onMic}
              aria-label={listening ? 'Sunna band kariye' : 'Mic dabakar boliye'}
            >
              {voice.state === 'listening' ? <Square fill="currentColor" /> : voice.error && voice.state === 'idle' ? <MicOff /> : <Mic />}
            </button>
            <div className="voice-copy">
              {voice.state === 'listening' && <div className="bars" aria-hidden="true"><i /><i /><i /><i /><i /></div>}
              <div className={`live${voice.interim ? '' : ' placeholder'}`} aria-live="polite">
                {voice.interim
                  || (voice.state === 'listening' ? 'Sun raha hoon… boliye'
                    : voice.state === 'starting' ? (slowStart ? 'Chrome mic ki permission maang raha hai. Upar “Allow” dabaiye.' : 'Mic khul raha hai…')
                      : voice.error ? '' : 'Mic dabaiye aur waise hi boliye jaise ghar mein bolte hain.')}
              </div>
              <label className="lang-pick">
                <Languages aria-hidden="true" />
                <span className="sr-only">Bolne ki bhasha</span>
                <select value={lang} onChange={(e) => setLanguage(e.target.value)}>
                  {LANGS.map((l) => (
                    <option key={l.code} value={l.code} disabled={l.needsAi && !aiOn}>
                      {l.label}{l.needsAi && !aiOn ? ' (AI key chahiye)' : ''}
                    </option>
                  ))}
                </select>
              </label>
            </div>
          </div>

          {voice.error && voice.state === 'idle' && (
            <div className="mic-problem" role="alert">
              <MicOff />
              <div>
                <p>{voice.error}</p>
                <Button variant="outline" size="sm" onClick={() => { voice.setError(null); typeBox.current?.focus(); }}>Likhkar bhejiye</Button>
              </div>
            </div>
          )}

          <form className="type-row" onSubmit={onType}>
            <input ref={typeBox} className="field" value={typed} onChange={(e) => setTyped(e.target.value)} placeholder="Likhiye, ya Wispr Flow se boliye" aria-label="Instruction likhiye" />
            <Button size="icon-lg" className="bg-[var(--mic-bg)] text-[var(--mic-ink)] hover:bg-[var(--mic-bg)] hover:opacity-90" aria-label="Bhejiye"><SendHorizontal /></Button>
          </form>

          {meta.ai && (
            meta.ai.enabled ? (
              <p className="ai-status on" role="status">
                <Sparkles aria-hidden="true" />
                <span><strong>Sarvam AI backup chalu.</strong> Jo baat rules na samjhein, Sarvam AI samjhata hai. Doosri bhashayein bhi. Save aap hi ki “haan” se hota hai.</span>
              </p>
            ) : (
              <div className="ai-status off" role="status">
                <KeyRound aria-hidden="true" />
                <div>
                  <p><strong>Sarvam AI key set nahi hai.</strong> Behtar nateejon ke liye Sarvam AI API key daaliye: tab app alag tarah se kahi baatein aur doosri Indian bhashayein bhi samjhega. Abhi sirf rules se, Hindi aur Hinglish mein samajh raha hai.</p>
                  <p className="ai-how">For better results, add a Sarvam AI API key: <code>SARVAM_API_KEY</code> in <code>.env</code> (Docker) or in the host's environment variables.</p>
                </div>
              </div>
            )
          )}

          <div className="say-like">
            <p>Aise bol sakte hain</p>
            <ul>
              {SAY_LIKE.map((t) => (
                <li key={t}>
                  <button type="button" onClick={() => { handsFree.current = false; task.input('tapped'); send(t); }}>“{t}”</button>
                </li>
              ))}
            </ul>
          </div>
        </section>

        {preview && (
          <div className="dash-full">
            <Understood
              preview={preview}
              onAnswer={(f, v) => { task.input('tapped'); answer(f, v); }}
              onSave={(force) => { task.input('tapped'); save(force); }}
              onCancel={() => { task.end('cancelled'); clear(); }}
              onOpenDelivery={(d) => { clear(); go('delivery', { date: d }); }} today={meta.today} saving={saving} />
          </div>
        )}

        <section className="panel today-panel" aria-labelledby="today-title">
          <div className="panel-head">
            <h2 className="h2" id="today-title"><Truck aria-hidden="true" />Aaj ki delivery</h2>
            <Button variant="outline" size="sm" className="rounded-full" onClick={() => go('delivery', { date: meta.today })}>Poori list</Button>
          </div>
          {day ? <DayGlance day={day} when="aaj" /> : <p className="muted">List aa rahi hai…</p>}
        </section>

        <Overview tick={tick} go={go} />
        <CustomersPanel tick={tick} go={go} />
        <LogPanel tick={tick} go={go} />
      </div>
    </div>
  );
}
