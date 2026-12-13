import { useEffect, useRef, useState } from 'react';
import { Button } from '@/components/ui/button';
import { KeyRound, Keyboard, MicOff, Mic, Square, SendHorizontal, Sparkles, Sunrise } from 'lucide-react';
import type { Shared, View } from '../App';
import type { Theme } from '../lib/theme';
import { api, NoAnswer } from '../lib/api';
import { fmtDate, weekday } from '../lib/format';
import { alternativesFor, canListen, isSpeaking, setCloudVoice, speak, stopSpeaking, useVoice, usesCloudListening, yesNo } from '../lib/speech';
import { cue } from '../lib/cues';
import { keep } from '../lib/outbox';
import type { CommitResult, Preview } from '../lib/types';
import { Understood } from '../components/Understood';
import { useTaskLog } from '../lib/tasks';
import { fromSpeech, setLang, speechLang, t, useLang } from '../lib/i18n';
import { LanguagePicker } from '../components/LanguagePicker';
import { enablePush, pushSupported } from '../lib/push';

// One of these shows under the mic, a new one each time the page opens. They are what to say, so they
// stay in the words the app reads best; English speakers get English ones the agents understand.
const SAY_LIKE_EN = ['Ramesh paid 500 in cash', 'Stop milk for Ramesh for the next 3 days', 'How much milk goes out tomorrow?', 'Show everyone\'s bills', 'What can I say?'];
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


const ALERT_EVERY_MS = 10_000;
// How long a card stays before an alert may take its place: an answer, or shops nobody called.
const READING_MS = 60_000;
const LEFT_OPEN_MS = 10 * 60_000;

// Hands-free across pages: a spoken "Grahak page kholo" opens the page, and its mic listens on.
let resumeListening = false;
// The conversation so far, for the agents: "aur Suresh ka?" needs the turn before it. Shared by the
// mic on every page, so the conversation carries on after "Grahak page kholo".
let turns: { u: string; a: string }[] = [];

export default function Speak({ signedIn, meta, notify, refresh, go, app, docked = false }: Shared & { docked?: boolean }) {
  // The app's language (i18n.ts) decides the language the mic listens for and the voice speaks.
  const uiLang = useLang();
  const lang = speechLang(uiLang);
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
  const heard = (fn: (said: string) => void) => (said: string) => { task.input('spoken'); fn(said); };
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
  const remember = (u: string, p: Preview) => {
    if (!u) return;
    turns = [...turns, { u, a: [p.readback, p.questions[0]?.question].filter(Boolean).join(' ') }].slice(-4);
  };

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
    if (c.intent === 'bill' && p.bill?.customer.phone && !p.bill.empty) say += ` ${t('Tap the WhatsApp button to send it.')}`;
    // "Sabka hisaab": offer to send everyone their receipt; "sabko receipt bhej do" starts it.
    const offerSend = c.intent === 'bill_all' && !c.send && Boolean(p.bills?.list.some((r) => r.waLink));
    if (c.intent === 'bill_all' && c.send && p.bills?.list.length) say += ` ${t('Tap the WhatsApp button for each customer, then Send in WhatsApp.')}`;
    if (offerSend) say += ` ${t('Send everyone their receipt?')}`;
    if (q) say += ` ${q.question}`;
    else if (p.conflicts.length) say += ` ${t('Careful.')} ${p.conflicts[0].message}`;
    else if (canSave) say += ` ${t('Is that right?')}`;
    // What the reply will answer. Hands-free, the mic opens by itself for it; with Sarvam speech it opens
    // at once, so the person can answer over the read-back ("haan" before "Sahi hai?" is finished).
    const next = !handsFree.current || !canListen || p.call ? null // the phone call needs the mic now
      : q ? heard((said) => answerSpoken(q.field, said)) : canSave ? heard(confirmSpoken) : offerSend ? heard(sendAllSpoken)
        : c.intent === 'agent_ask' || c.intent === 'agent_chat' ? heard(send) : null; // Sathi asked something back: the reply carries on
    if (next && usesCloudListening()) { speak(say); voice.listen(next, { bargeIn: true, quietTimeout: true }); }
    else speak(say, () => { if (next) voice.listen(next, { quietTimeout: true }); });
  }

  function sendAllSpoken(text: string) {
    const v = yesNo(text);
    const p = previewRef.current;
    if (v === 'yes' && p) {
      setPreview({ ...p, command: { ...p.command, send: true } });
      speak(`${t('OK.')} ${t('Tap the WhatsApp button for each customer, then Send in WhatsApp.')}`);
    } else if (v === 'no') speak(t('OK.'));
    else send(text);
  }

  function openTyping() {
    setTyping(true);
    setTimeout(() => typeBox.current?.focus(), 0);
  }

  // draft: the instruction waiting for "haan", when the reply was neither yes nor no ("nahi, 600 the").
  async function send(text: string, draft?: string) {
    voice.setInterim(text);
    voice.setState('thinking');
    const p = previewRef.current;
    const context = { turns, draft: draft || null, question: p?.command.intent === 'agent_ask' ? p.readback : null };
    try {
      const out = await api<Preview>('/api/parse', { method: 'POST', body: { text, alts: alternativesFor(text), context } });
      remember(text, out);
      show(out);
    } catch (e) { voice.setState('idle'); notify((e as Error).message, 'error'); }
  }

  async function answer(field: string, value: string | number) {
    if (!previewRef.current) return;
    try { show(await api<Preview>('/api/answer', { method: 'POST', body: { command: previewRef.current.command, field, value } })); }
    catch (e) { notify((e as Error).message, 'error'); }
  }
  async function answerSpoken(field: string, spoken: string) {
    if (!previewRef.current) return;
    try {
      const out = await api<Preview>('/api/answer', { method: 'POST', body: { command: previewRef.current.command, field, spoken } });
      remember(spoken, out);
      show(out);
    } catch (e) { voice.setState('idle'); notify((e as Error).message, 'error'); }
  }
  function confirmSpoken(text: string) {
    // "Nahi, 600 the" is a change, not a no: with the agents on, a no that says something more goes to them.
    const more = /\d/.test(text) || text.trim().split(/\s+/).length > 2;
    const v = yesNo(text) === 'no' && more && meta.agents?.enabled ? null : yesNo(text);
    if (v === 'yes') save(false);
    else if (v === 'no') { task.end('cancelled'); clear(); speak(t('OK, cancelled.')); }
    // A change ("nahi, 600 the") or something new: the agents see the waiting instruction and decide which.
    else send(text, previewRef.current?.command.text);
  }

  // The save may have landed. Sending the same draft again is safe: the server counts it once.
  function offerResend() {
    voice.setState('idle');
    const ask = t('No answer from the server. Send it again?');
    notify(ask, 'error');
    speak(ask, () => {
      if (!handsFree.current || !canListen) return;
      voice.listen(heard((said) => {
        const v = yesNo(said);
        if (v === 'yes') save(false);
        else if (v === 'no') { clear(); speak(t('OK. Check the book, it may have been saved.')); }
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
        const msg = out.message || t('Saved');
        cue('saved');
        if (p.command.intent === 'app_nav') refresh();
        const undo = out.undo?.audit ? out.undo : null;
        // A misheard name or date can be taken back in one tap. The record is voided, never erased.
        // Alerts on: offer them for when the app is closed too. The phone asks permission only after this tap.
        const offer = out.offerPush && pushSupported()
          ? { label: t('Tell me when the app is closed too'), run: () => { enablePush().then((m) => notify(m)).catch((e) => notify((e as Error).message, 'error')); } }
          : undefined;
        notify(msg, 'ok', undo ? { label: t('Take back'), run: () => takeBack(undo, taskId) } : offer);
        if (out.next) show({ ...out.next, readback: `${msg} ${out.next.readback}` });
        else { clear(); speak(msg); }
        refresh();
      } else if (out.preview) {
        show(out.preview);
      } else if (out.conflicts) show({ ...p, conflicts: out.conflicts });
      else {
        const message = out.error || t('Not saved.');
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
        const msg = t('No network. This entry is kept on the phone and will save by itself when the network is back.');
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
      notify(t('Taken back. The log shows both entries.'));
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
      // Without the Sarvam agents only English and Hinglish screens exist: Hindi falls back to Hinglish.
      case 'language': if (c.lang) { const l = fromSpeech(c.lang); setLang(meta.agents?.enabled || l === 'en' ? l : 'hinglish'); } break;
      case 'typing': handsFree.current = false; openTyping(); break;
      case 'stop': handsFree.current = false; stopSpeaking(); return;
      case 'print': speak(p.readback, () => window.print()); return;
      case 'logout': speak(p.readback); app.logout?.().catch((e) => notify((e as Error).message, 'error')); return;
      case 'notifications':
        // The phone asks for permission only after a tap, so the voice offers the button.
        notify(t('Tap this button to turn on notifications.'), 'ok', { label: t('Turn on'), run: () => { enablePush().then((m) => notify(m)).catch((e) => notify((e as Error).message, 'error')); } });
        speak(p.readback);
        return;
      default:
    }
    notify(p.readback || t('OK.'));
    speak(p.readback, () => { if (keep && canListen) voice.listen(heard(send), { quietTimeout: true }); });
  }

  // A button that asks by voice ("Naya grahak", a search): says the question, listens, and sends the
  // answer, with words added when the reply alone is only a name ("Ramesh" → "Ramesh ka page kholo").
  useEffect(() => {
    const ask = (e: Event) => {
      const { prompt, prefix, suffix } = (e as CustomEvent<{ prompt: string; prefix?: string; suffix?: string }>).detail;
      handsFree.current = true;
      task.begin();
      task.input('tapped');
      const go = heard((said) => send([prefix, said, suffix].filter(Boolean).join(' ')));
      if (usesCloudListening()) { speak(prompt); voice.listen(go, { bargeIn: true }); }
      else speak(prompt, () => voice.listen(go));
    };
    window.addEventListener('voice-ask', ask);
    return () => window.removeEventListener('voice-ask', ask);
  });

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

  function onMic(opts: { hold?: boolean } = {}) {
    if (voice.state === 'listening' || voice.state === 'starting') { voice.stop(); return; }
    handsFree.current = true;
    task.begin();
    const p = previewRef.current;
    const q = p?.questions.find((x) => !x.soft) || p?.questions[0];
    if (q) voice.listen(heard((said) => answerSpoken(q.field, said)), opts);
    else if (p?.ready && !p.readOnly && !p.conflicts.length) voice.listen(heard(confirmSpoken), opts);
    else if (p?.command.intent === 'bill_all' && !p.command.send && p.bills?.list.some((r) => r.waLink)) voice.listen(heard(sendAllSpoken), opts);
    else voice.listen(heard(send), opts);
  }

  // Tap: the mic listens and ends by itself when the person stops. Hold: it listens for as long as the
  // button is held, and sends on letting go. That is the way in a crowded hall, where the room never
  // goes quiet.
  const press = useRef<{ timer?: ReturnType<typeof setTimeout>; holding: boolean; justHeld: boolean }>({ holding: false, justHeld: false });
  const micPress = {
    onPointerDown: (e: React.PointerEvent) => {
      if (e.button !== 0 || voice.state === 'listening' || voice.state === 'starting') return;
      clearTimeout(press.current.timer);
      press.current.timer = setTimeout(() => { press.current.holding = true; onMic({ hold: true }); }, 350);
    },
    onPointerUp: () => {
      clearTimeout(press.current.timer);
      if (!press.current.holding) return;
      press.current.holding = false;
      press.current.justHeld = true; // the click that follows letting go must not start it again
      voice.stop();
    },
    onPointerCancel: () => micPress.onPointerUp(),
    onPointerLeave: () => { if (press.current.holding) micPress.onPointerUp(); else clearTimeout(press.current.timer); },
    onContextMenu: (e: React.MouseEvent) => e.preventDefault(), // a long press on a phone opens no menu
    onClick: () => { if (press.current.justHeld) { press.current.justHeld = false; return; } onMic(); },
  };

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
    if (q && (preview?.command.intent.startsWith('bazaar_') || v.split(/\s+/).length <= 3)) answerSpoken(q.field, v);
    // Waiting for "haan": a typed yes or no answers it; anything else may change it ("nahi, 600 the").
    else if (preview?.ready && !preview.readOnly && !preview.conflicts.length) confirmSpoken(v);
    else send(v);
  }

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
            <button type="button" className="dock-close" aria-label={t('Close')} onClick={() => { task.end('cancelled'); clear(); }}>×</button>
            {card}
          </div>
        )}
        {typing && (
          <form className="type-row dock-type" onSubmit={onType}>
            <input ref={typeBox} className="field" value={typed} onChange={(e) => setTyped(e.target.value)} placeholder={t('Type')} aria-label={t('Type an instruction')} />
            <Button size="icon-lg" className="send-btn rounded-full text-white hover:opacity-90" aria-label={t('Send')}><SendHorizontal /></Button>
          </form>
        )}
        <div className="dock-bar mic-wrap" data-state={micState} data-metered={voice.level > 0 || undefined} style={{ '--level': voice.level.toFixed(2) } as React.CSSProperties}>
          <p className="dock-live" aria-live="polite">
            {voice.error && voice.state === 'idle' ? voice.error : voice.hint && voice.state === 'idle' && !voice.interim ? voice.hint
              : voice.interim || (voice.state === 'listening' ? t('Listening… speak') : voice.state === 'starting' ? t('Opening the mic…')
                : voice.state === 'thinking' ? t('Understanding…') : t('Say: “Go to Speak”, “Open Ramesh\'s page”…'))}
          </p>
          <span className="wave" aria-hidden="true">{WAVE}</span>
          <button className="mic dock-mic" data-state={micState} {...micPress} aria-label={listening ? t('Stop listening') : t('Tap the mic and speak, or hold it while you talk')}>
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
        <p className="stage-hello">{t('Namaste.')} {weekday(meta.today)}, {fmtDate(meta.today)}</p>
        <h1 className="ask" id="ask-title">{t('What would you like')} <span className="ask-hi">{t('to do?')}</span></h1>

        <div className="mic-wrap" data-state={micState} data-metered={voice.level > 0 || undefined} style={{ '--level': voice.level.toFixed(2) } as React.CSSProperties}>
          <span className="wave" aria-hidden="true">{WAVE}</span>
          <button
            className="mic"
            data-state={micState}
            {...micPress}
            aria-label={listening ? t('Stop listening') : t('Tap the mic and speak, or hold it while you talk')}
          >
            {voice.state === 'listening' ? <Square fill="currentColor" /> : micState === 'problem' ? <MicOff /> : <Mic />}
          </button>
          <span className="wave" aria-hidden="true">{WAVE}</span>
        </div>

        <div className="stage-live" aria-live="polite">
          <p className={`live${voice.interim ? '' : ' placeholder'}`}>
            {voice.interim
              || (voice.state === 'listening' ? t('Listening… speak')
                : voice.state === 'starting' ? (slowStart ? t('Chrome is asking for the mic. Tap “Allow” at the top.') : t('Opening the mic…'))
                  : voice.state === 'thinking' ? t('Understanding…')
                    : voice.error ? ''
                      : meta.customers === 0 ? t('First add your first customer. Tap the mic and say: “Naya grahak Ramu, 1 litre subah, 60 rupaye litre”')
                        : t('Tap the mic and speak. For example: “{example}”', { example: uiLang === 'en' ? SAY_LIKE_EN[example % SAY_LIKE_EN.length] : SAY_LIKE[example] }))}
          </p>
        </div>

        {voice.hint && !voice.error && <p className="mic-hint" role="status">{voice.hint}</p>}
        {voice.error && voice.state === 'idle' && (
          <div className="mic-problem" role="alert">
            <MicOff />
            <div>
              <p>{voice.error}</p>
              <Button variant="outline" size="sm" onClick={() => { voice.setError(null); openTyping(); }}>{t('Type it instead')}</Button>
            </div>
          </div>
        )}

        <div className="stage-tools">
          <LanguagePicker agentsOn={Boolean(meta.agents?.enabled)} />
          <button type="button" className="lang-pick type-toggle" aria-expanded={typing} onClick={() => (typing ? setTyping(false) : openTyping())}>
            <Keyboard aria-hidden="true" />{t('Type')}
          </button>
          {/* One tap for the morning summary, read aloud: today's rounds, money in, dues. */}
          <button type="button" className="lang-pick type-toggle" onClick={() => { handsFree.current = false; task.begin(); task.input('tapped'); send('aaj ka haal batao'); }}>
            <Sunrise aria-hidden="true" />{t('Today\'s summary')}
          </button>
        </div>

        {typing && (
          <form className="type-row" onSubmit={onType}>
            <input ref={typeBox} className="field" value={typed} onChange={(e) => setTyped(e.target.value)} placeholder={t('Type, or dictate with Wispr Flow')} aria-label={t('Type an instruction')} />
            <Button size="icon-lg" className="send-btn rounded-full text-white hover:opacity-90" aria-label={t('Send')}><SendHorizontal /></Button>
          </form>
        )}

        {/* Whether the optional AI backup is on. Without its key the rules alone understand Hindi and Hinglish. */}
        {meta.ai && (
          meta.ai.enabled ? (
            <p className="ai-status on" role="status">
              <Sparkles aria-hidden="true" />
              <span><strong>{t('AI help is on ({provider}).', { provider: meta.ai.provider || '' })}</strong> {t('It also understands things said another way, other Indian languages and questions about the accounts.')}
                {meta.agents?.enabled && ` ${t('Sathi and its helper agents keep the conversation going: “aur Suresh ka?”, “nahi, 600 the”. Your rules still check every name and rupee.')}`}
                {meta.voice?.cloud && ` ${t('Voice by Sarvam: clean recording, customer names recognised, and a natural voice in your language. You can speak over the reply.')}`}</span>
            </p>
          ) : (
            <div className="ai-status off" role="status">
              <KeyRound aria-hidden="true" />
              <div>
                <p><strong>{t('AI help is off.')}</strong> {t('Only Hindi and Hinglish for now, by the app\'s own rules.')}</p>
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
