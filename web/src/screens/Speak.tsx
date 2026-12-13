import { useEffect, useRef, useState } from 'react';
import { Button } from '@/components/ui/button';
import { KeyRound, Keyboard, Languages, MicOff, Mic, Square, SendHorizontal, Sparkles, Sunrise } from 'lucide-react';
import type { Shared, View } from '../App';
import type { Theme } from '../lib/theme';
import { api, NoAnswer } from '../lib/api';
import { fmtDate, storage, weekday } from '../lib/format';
import { canListen, isSpeaking, setCloudVoice, speak, stopSpeaking, useVoice, usesCloudListening, yesNo } from '../lib/speech';
import { cue } from '../lib/cues';
import { keep } from '../lib/outbox';
import type { CommitResult, Preview } from '../lib/types';
import { Understood } from '../components/Understood';
import { useTaskLog } from '../lib/tasks';
import { enablePush, pushSupported } from '../lib/push';

// One of these shows under the mic, a new one each time the page opens.
const SAY_LIKE = [
  'Ramesh ko agle 3 din doodh mat dena',
  'Amit ne 1000 cash diye',
  'Kal kitna doodh jaana hai?',
  'Grahak add karo naam Ramu, 2 litre subah, 60 rupaye litre',
  'Sabka hisaab kar do',
  'Sabko receipt bhej do',
  '20 litre doodh bechna hai, kal subah aath baje tak',
  'Amit ka 1000 wala payment cancel karo',
  'रमेश को आधा लीटर कंपनसेशन दिया',
  'Aaj ka haal batao',
  'Mahina band karo',
  'Kya bol sakte hain?',
];

// Sound-wave bars either side of the mic: still while idle, lively while listening.
const WAVE = Array.from({ length: 9 }, (_, i) => <i key={i} />);

// Speech recognition languages. Hindi and English are read by the app's own rules;
// the others reach it through the optional AI backup, so they need its key.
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

const ALERT_EVERY_MS = 10_000;
// How long a card stays before an alert may take its place: an answer, or shops nobody called.
const READING_MS = 60_000;
const LEFT_OPEN_MS = 10 * 60_000;

// Hands-free across pages: a spoken "Grahak page kholo" opens the page, and its mic listens on.
let resumeListening = false;

export default function Speak({ signedIn, meta, notify, refresh, go, app, docked = false }: Shared & { docked?: boolean }) {
  const aiOn = Boolean(meta.ai?.enabled);
  const [lang, setLang] = useState(() => {
    const saved = storage.get('lang') || 'hi-IN';
    // A language that needs the AI falls back to Hindi when the key is not set.
    return LANGS.some((l) => l.code === saved && (!l.needsAi || aiOn)) ? saved : 'hi-IN';
  });
  const voice = useVoice(lang);
  // Sarvam speech when the server has the key: cleaner audio in, a natural Hindi voice out.
  useEffect(() => { setCloudVoice(Boolean(meta.voice?.cloud)); }, [meta.voice?.cloud]);
  const [preview, setPreview] = useState<Preview | null>(null);
  const [typed, setTyped] = useState('');
  const [saving, setSaving] = useState(false);
  const [typing, setTyping] = useState(false);
  const [example] = useState(() => Math.floor(Math.random() * SAY_LIKE.length));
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

  // Bazaar alerts come only while nobody is in the middle of something: no mic, no typing, no open question.
  const shownAt = useRef(0);
  useEffect(() => { shownAt.current = Date.now(); }, [preview]);
  const busy = useRef(false);
  busy.current = voice.state !== 'idle' || Boolean(typed) || saving;
  const open = () => {
    const p = previewRef.current;
    if (!p) return false;
    const age = Date.now() - shownAt.current;
    if (p.command.intent === 'bazaar_find') return age < LEFT_OPEN_MS;
    return !p.readOnly || p.questions.length > 0 || age < READING_MS;
  };
  useEffect(() => {
    if (!signedIn) return;
    let waiting: Preview | null = null; // came just as the person began to speak: shown when they are done
    let asking = false;
    let gone = false;
    const look = async () => {
      const free = () => !gone && !document.hidden && !busy.current && !open() && !isSpeaking();
      if (asking || !free()) return;
      asking = true;
      try { waiting ??= (await api<{ alert: Preview | null }>('/api/alerts', { method: 'POST', body: {} })).alert; }
      catch { /* offline: the bar at the top says so */ }
      asking = false;
      if (!waiting || !free()) return;
      const alert = waiting;
      waiting = null;
      setPreview(alert);
      // The mic never opens by itself: nobody asked for this just now.
      if (!alert.quiet) speak([alert.readback, alert.questions[0]?.question].filter(Boolean).join(' '));
    };
    look();
    const t = setInterval(look, ALERT_EVERY_MS);
    return () => { gone = true; clearInterval(t); };
  }, [signedIn]);


  // After every update: read back what was understood, ask what is missing, then listen for the reply.
  // Plain functions on purpose: they must see the current language, not the one from the first render.
  function show(p: Preview) {
    if (p.command.intent === 'app_nav' && p.readOnly) { runApp(p); return; }
    setPreview(p);
    voice.setState('idle');
    const c = p.command;
    const q = p.questions.find((x) => !x.soft) || p.questions[0];
    const canSave = p.ready && !p.readOnly && p.conflicts.length === 0;
    task.seen(c.intent, { asked: Boolean(q), understood: c.intent !== 'unknown' });
    if (p.readOnly && !p.questions.length && c.intent !== 'unknown') task.end('answered');
    let say = p.readback;
    if (c.intent === 'bill' && p.bill?.customer.phone && !p.bill.empty) say += ' WhatsApp ka button dabakar bhejiye.';
    // "Sabka hisaab": offer to send everyone their receipt; "sabko receipt bhej do" starts it.
    const offerSend = c.intent === 'bill_all' && !c.send && Boolean(p.bills?.list.some((r) => r.waLink));
    if (c.intent === 'bill_all' && c.send && p.bills?.list.length) say += ' Har grahak ke liye WhatsApp ka button dabaiye, phir WhatsApp mein Send.';
    if (offerSend) say += ' Sabko receipt bhej dein?';
    if (q) say += ` ${q.question}`;
    else if (p.conflicts.length) say += ` Dhyan dijiye. ${p.conflicts[0].message}`;
    else if (canSave) say += ' Sahi hai?';
    // What the reply will answer. Hands-free, the mic opens by itself for it; with Sarvam speech it opens
    // at once, so the person can answer over the read-back ("haan" before "Sahi hai?" is finished).
    const next = !handsFree.current || !canListen || p.call ? null // the phone call needs the mic now
      : q ? heard((t) => answerSpoken(q.field, t)) : canSave ? heard(confirmSpoken) : offerSend ? heard(sendAllSpoken) : null;
    if (next && usesCloudListening()) { speak(say); voice.listen(next, { bargeIn: true, quietTimeout: true }); }
    else speak(say, () => { if (next) voice.listen(next, { quietTimeout: true }); });
  }

  function sendAllSpoken(text: string) {
    const v = yesNo(text);
    const p = previewRef.current;
    if (v === 'yes' && p) {
      setPreview({ ...p, command: { ...p.command, send: true } });
      speak('Theek hai. Har grahak ke liye WhatsApp ka button dabaiye, phir WhatsApp mein Send.');
    } else if (v === 'no') speak('Theek hai.');
    else send(text);
  }

  function openTyping() {
    setTyping(true);
    setTimeout(() => typeBox.current?.focus(), 0);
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

  // The save may have landed. Sending the same draft again is safe: the server counts it once.
  function offerResend() {
    voice.setState('idle');
    const ask = 'Server ka jawab nahi mila. Dobara bhejein?';
    notify(ask, 'error');
    speak(ask, () => {
      if (!handsFree.current || !canListen) return;
      voice.listen(heard((t) => {
        const v = yesNo(t);
        if (v === 'yes') save(false);
        else if (v === 'no') { clear(); speak('Theek hai. Khata dekh lijiye, ho sakta hai save ho gaya ho.'); }
        else offerResend();
      }));
    });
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
        cue('saved');
        if (p.command.intent === 'app_nav') refresh();
        const undo = out.undo?.audit ? out.undo : null;
        // A misheard name or date can be taken back in one tap. The record is voided, never erased.
        // Alerts on: offer them for when the app is closed too. The phone asks permission only after this tap.
        const offer = out.offerPush && pushSupported()
          ? { label: 'Band app mein bhi batayein', run: () => { enablePush().then((m) => notify(m)).catch((e) => notify((e as Error).message, 'error')); } }
          : undefined;
        notify(msg, 'ok', undo ? { label: 'Wapas lo', run: () => takeBack(undo, taskId) } : offer);
        if (out.next) show({ ...out.next, readback: `${msg} ${out.next.readback}` });
        else { clear(); speak(msg); }
        refresh();
      } else if (out.preview) {
        show(out.preview);
      } else if (out.conflicts) show({ ...p, conflicts: out.conflicts });
      else {
        const message = out.error || 'Save nahi hua.';
        cue('error');
        voice.setState('idle');
        notify(message, 'error');
        speak(message);
      }
    } catch (e) {
      if (e instanceof NoAnswer && !navigator.onLine) {
        // No network at all: the save waits on this phone and goes by itself when the network is back.
        keep(p.command, p.readback);
        task.end('saved');
        clear();
        cue('heard');
        const msg = 'Net nahi hai. Yeh entry phone mein rakh li hai, net aate hi apne aap save ho jayegi.';
        notify(msg, 'sync');
        speak(msg);
        return;
      }
      if (e instanceof NoAnswer) { offerResend(); return; }
      const message = (e as Error).message;
      voice.setState('idle');
      notify(message, 'error');
      speak(message);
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

  // "Grahak page kholo", "dark mode karo", "print karo", "logout karo": done on this phone, said aloud.
  function runApp(p: Preview) {
    const c = p.command as Preview['command'] & { action: string; view?: View; customerId?: number; date?: string; theme?: Theme; name?: string; lang?: string };
    task.seen(c.intent, { asked: false, understood: true });
    task.end('answered');
    voice.setState('idle');
    voice.setInterim('');
    setPreview(null);
    const keep = handsFree.current;
    // A page that mounts a new mic takes over the listening. If this one stays (the same page,
    // another grahak), it listens on itself.
    const leave = (fn: () => void) => {
      resumeListening = keep;
      speak(p.readback);
      fn();
      if (keep) setTimeout(() => { if (!resumeListening) return; resumeListening = false; voice.listen(heard(send), { bargeIn: true, quietTimeout: true }); }, 500);
    };
    switch (c.action) {
      case 'open': return leave(() => go(c.view!, { customerId: c.customerId, date: c.date }));
      case 'back': return leave(() => history.back());
      case 'theme': app.setTheme(c.theme!); break;
      case 'operator': app.setOperator(c.name!); break;
      case 'language': if (c.lang) setLanguage(c.lang); break;
      case 'typing': handsFree.current = false; openTyping(); break;
      case 'stop': handsFree.current = false; stopSpeaking(); return;
      case 'print': speak(p.readback, () => window.print()); return;
      case 'logout': speak(p.readback); app.logout?.().catch((e) => notify((e as Error).message, 'error')); return;
      case 'notifications':
        // The phone asks for permission only after a tap, so the voice offers the button.
        notify('Notification chalu karne ke liye yeh button dabaiye.', 'ok', { label: 'Chalu karein', run: () => { enablePush().then((m) => notify(m)).catch((e) => notify((e as Error).message, 'error')); } });
        speak(p.readback);
        return;
      default:
    }
    notify(p.readback || 'Theek hai.');
    speak(p.readback, () => { if (keep && canListen) voice.listen(heard(send), { quietTimeout: true }); });
  }

  // A page opened by voice: its mic takes over where the last one stopped.
  useEffect(() => {
    if (!resumeListening) return;
    resumeListening = false;
    handsFree.current = true;
    const t = setTimeout(() => voice.listen(heard(send), { bargeIn: true, quietTimeout: true }), 300);
    return () => clearTimeout(t);
  }, []);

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
    else if (p?.command.intent === 'bill_all' && !p.command.send && p.bills?.list.some((r) => r.waLink)) voice.listen(heard(sendAllSpoken));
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
    // A Bazaar question takes any reply, as the mic does: the server knows "kal subah aath baje" from a new instruction.
    if (q && (preview?.command.intent.startsWith('bazaar_') || v.split(/\s+/).length <= 3)) answerSpoken(q.field, v); else send(v);
  }

  const setLanguage = (l: string) => { setLang(l); storage.set('lang', l); };

  const listening = voice.state === 'listening' || voice.state === 'starting';
  const micState = voice.error && voice.state === 'idle' ? 'problem' : voice.state;

  const card = preview && (
    <Understood
      preview={preview}
      onAnswer={(f, v) => { task.input('tapped'); answer(f, v); }}
      onSave={(force) => { task.input('tapped'); save(force); }}
      onCancel={() => { task.end('cancelled'); clear(); }}
      onOpenDelivery={(d) => { clear(); go('delivery', { date: d }); }} today={meta.today} saving={saving} />
  );

  // On every other page: a mic at the bottom, what it heard, and the card above it.
  if (docked) {
    return (
      <div className="voice-dock" data-open={Boolean(preview) || undefined}>
        {card && (
          <div className="dock-sheet">
            <button type="button" className="dock-close" aria-label="Band kariye" onClick={() => { task.end('cancelled'); clear(); }}>×</button>
            {card}
          </div>
        )}
        {typing && (
          <form className="type-row dock-type" onSubmit={onType}>
            <input ref={typeBox} className="field" value={typed} onChange={(e) => setTyped(e.target.value)} placeholder="Likhiye" aria-label="Instruction likhiye" />
            <Button size="icon-lg" className="send-btn rounded-full text-white hover:opacity-90" aria-label="Bhejiye"><SendHorizontal /></Button>
          </form>
        )}
        <div className="dock-bar mic-wrap" data-state={micState} data-metered={voice.level > 0 || undefined} style={{ '--level': voice.level.toFixed(2) } as React.CSSProperties}>
          <p className="dock-live" aria-live="polite">
            {voice.error && voice.state === 'idle' ? voice.error
              : voice.interim || (voice.state === 'listening' ? 'Sun raha hoon… boliye' : voice.state === 'starting' ? 'Mic khul raha hai…'
                : voice.state === 'thinking' ? 'Samajh raha hoon…' : 'Boliye: “Bolo par chalo”, “Ramesh ka page kholo”…')}
          </p>
          <span className="wave" aria-hidden="true">{WAVE}</span>
          <button className="mic dock-mic" data-state={micState} onClick={onMic} aria-label={listening ? 'Sunna band kariye' : 'Mic dabakar boliye'}>
            {voice.state === 'listening' ? <Square fill="currentColor" /> : micState === 'problem' ? <MicOff /> : <Mic />}
          </button>
        </div>
      </div>
    );
  }

  return (
    <div className={`bolo${preview ? ' has-preview' : ''}`}>
      <section className="hero stage" aria-labelledby="ask-title">
        {/* Farm scene behind the glass: cow and milk cans on the left, farmhouse and windmill on the right. */}
        <div className="stage-art" aria-hidden="true" />
        <p className="stage-hello">Namaste. {weekday(meta.today)}, {fmtDate(meta.today)}</p>
        <h1 className="ask" id="ask-title">Boliye, kya karna <span className="ask-hi">hai?</span></h1>

        <div className="mic-wrap" data-state={micState} data-metered={voice.level > 0 || undefined} style={{ '--level': voice.level.toFixed(2) } as React.CSSProperties}>
          <span className="wave" aria-hidden="true">{WAVE}</span>
          <button
            className="mic"
            data-state={micState}
            onClick={onMic}
            aria-label={listening ? 'Sunna band kariye' : 'Mic dabakar boliye'}
          >
            {voice.state === 'listening' ? <Square fill="currentColor" /> : micState === 'problem' ? <MicOff /> : <Mic />}
          </button>
          <span className="wave" aria-hidden="true">{WAVE}</span>
        </div>

        <div className="stage-live" aria-live="polite">
          <p className={`live${voice.interim ? '' : ' placeholder'}`}>
            {voice.interim
              || (voice.state === 'listening' ? 'Sun raha hoon… boliye'
                : voice.state === 'starting' ? (slowStart ? 'Chrome mic ki permission maang raha hai. Upar “Allow” dabaiye.' : 'Mic khul raha hai…')
                  : voice.state === 'thinking' ? 'Samajh raha hoon…'
                    : voice.error ? ''
                      : meta.customers === 0 ? <>Pehle apna pehla grahak jodiye. Mic dabakar boliye: “Naya grahak Ramu, 1 litre subah, 60 rupaye litre”</>
                        : <>Mic dabaiye aur boliye. Jaise: “{SAY_LIKE[example]}”</>)}
          </p>
        </div>

        {voice.error && voice.state === 'idle' && (
          <div className="mic-problem" role="alert">
            <MicOff />
            <div>
              <p>{voice.error}</p>
              <Button variant="outline" size="sm" onClick={() => { voice.setError(null); openTyping(); }}>Likhkar bhejiye</Button>
            </div>
          </div>
        )}

        <div className="stage-tools">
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
          <button type="button" className="lang-pick type-toggle" aria-expanded={typing} onClick={() => (typing ? setTyping(false) : openTyping())}>
            <Keyboard aria-hidden="true" />Likhiye
          </button>
          {/* One tap for the morning summary, read aloud: today's rounds, money in, dues. */}
          <button type="button" className="lang-pick type-toggle" onClick={() => { handsFree.current = false; task.begin(); task.input('tapped'); send('aaj ka haal batao'); }}>
            <Sunrise aria-hidden="true" />Aaj ka haal
          </button>
        </div>

        {typing && (
          <form className="type-row" onSubmit={onType}>
            <input ref={typeBox} className="field" value={typed} onChange={(e) => setTyped(e.target.value)} placeholder="Likhiye, ya Wispr Flow se boliye" aria-label="Instruction likhiye" />
            <Button size="icon-lg" className="send-btn rounded-full text-white hover:opacity-90" aria-label="Bhejiye"><SendHorizontal /></Button>
          </form>
        )}

        {/* Whether the optional AI backup is on. Without its key the rules alone understand Hindi and Hinglish. */}
        {meta.ai && (
          meta.ai.enabled ? (
            <p className="ai-status on" role="status">
              <Sparkles aria-hidden="true" />
              <span><strong>AI madad chalu ({meta.ai.provider}).</strong> Alag tarah se kahi baat, doosri Indian bhashayein aur hisaab ke sawaal bhi samajh leta hai.
                {meta.voice?.cloud && ' Awaaz Sarvam se: saaf recording, grahakon ke naam pehchanna, aur asli Hindi awaaz mein jawab. Jawab ke beech bhi bol sakte hain.'}</span>
            </p>
          ) : (
            <div className="ai-status off" role="status">
              <KeyRound aria-hidden="true" />
              <div>
                <p><strong>AI madad band hai.</strong> Abhi sirf Hindi aur Hinglish, apne rules se.</p>
                <p className="ai-how">For better results, set <code>GEMINI_API_KEY</code> or <code>SARVAM_API_KEY</code> in <code>.env</code> or the host's settings.</p>
              </div>
            </div>
          )
        )}
      </section>

      {card}
    </div>
  );
}
