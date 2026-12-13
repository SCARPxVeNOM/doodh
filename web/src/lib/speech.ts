import { useCallback, useEffect, useRef, useState } from 'react';
import { audioContext, unlockAudio } from './audio';
import { cue } from './cues';
import { AUTO_WAIT_MS, canRecord, MAX_TAKE_MS, NOTHING_SAID_MS, record, roomIsNoisy, type Recording } from './recorder';
export { roomIsNoisy } from './recorder';
import { getLang, speechLang, t, type Lang } from './i18n';

// Minimal typing for the browser speech recognition API (Chrome/Edge expose it prefixed).
interface SRResult { isFinal: boolean; 0: { transcript: string } }
interface SREvent { resultIndex: number; results: ArrayLike<SRResult> }
interface SRInstance {
  lang: string; interimResults: boolean; continuous: boolean; maxAlternatives: number;
  onstart: (() => void) | null; onend: (() => void) | null;
  onresult: ((e: SREvent) => void) | null; onerror: ((e: { error: string }) => void) | null;
  start(): void; stop(): void; abort(): void;
}
type SRCtor = new () => SRInstance;

const SR: SRCtor | undefined = (window as unknown as { SpeechRecognition?: SRCtor; webkitSpeechRecognition?: SRCtor }).SpeechRecognition
  || (window as unknown as { webkitSpeechRecognition?: SRCtor }).webkitSpeechRecognition;

/* ---- Which engine ---- */

// With SARVAM_API_KEY on the server, the phone records and cleans the audio itself and the server
// transcribes it (Saaras), and read-backs are spoken in Sarvam's Hindi voice. Without it, or when that
// service fails twice in a row, the browser's own recognition and voice are used, as before.
// Listening: Sarvam (Saaras) when the server has it, else the browser's own recogniser.
// Speaking: always Sarvam (Bulbul) first, on every screen; the phone's own voice only if Sarvam does not answer.
let cloud = false;
let cloudFailures = 0;
let sttPath = '/api/stt';
export function setCloudVoice(on: boolean, path = '/api/stt') { cloud = on; cloudFailures = 0; sttPath = path; }
const cloudListening = () => cloud && cloudFailures < 2 && canRecord();
export const usesCloudListening = cloudListening;

export const canListen = Boolean(SR) || canRecord();

// The browser recogniser's other guesses for the last thing it heard, sent with it to the server.
let alternatives: { text: string; alts: string[] } | null = null;
export function alternativesFor(text: string): string[] {
  return alternatives && alternatives.text === text ? alternatives.alts : [];
}

export type ListenState = 'idle' | 'starting' | 'listening' | 'thinking';
export interface ListenOptions {
  /** Start while the app is still talking; the person may answer over it, and the app then stops. */
  bargeIn?: boolean;
  /** Quietly give up when nothing is said (an answer the app was hoping for, not one the person asked to give). */
  quietTimeout?: boolean;
  /** Hold-to-talk: listen from now until stop() (the mic button let go), with no detection of the end. */
  hold?: boolean;
}

// Every way the mic can fail, in words that say what to do next.
// English here; t() at the moment of failure gives the family's language.
const MSG = {
  insecure: "The mic only works on https or localhost. Open http://localhost:3000 on this computer. Until then, type below.",
  unsupported: "This browser cannot recognise speech. Open Chrome or Edge, or type below.",
  denied: "The mic is blocked for this site. Tap the site settings left of the address bar, set Microphone to Allow, then refresh the page.",
  system: "The computer has not given Chrome the mic. On a Mac: System Settings, Privacy & Security, Microphone, turn on Google Chrome, then reopen Chrome.",
  noDevice: "No mic found. Plug in a mic or headphones, or type below.",
  busy: "The mic is in use by another app (Zoom, Meet). Close it, then tap again.",
  network: "Could not reach the speech service. Check the network. It does not work in Brave or Arc; open Chrome or Edge.",
  service: "The mic is fine, but the browser's speech service is off. Open this in Chrome or Edge, or type below.",
  noSpeech: "Nothing was heard. Tap the mic and speak a little closer.",
  language: "This browser does not support this language. Pick English or Hinglish in the language list.",
  failed: "The mic did not start. Refresh the page and tap again, or type below.",
  cloudDown: "The speech service is not available right now. Say it once more.",
  offline: "No network, so your voice did not reach the server. Say it again when the network is back, or type below.",
};

// After a failure, find the real cause: the page, the site permission, the computer, or the device.
async function diagnose(srError: string): Promise<string> {
  if (!window.isSecureContext) return t(MSG.insecure);
  if (srError === 'network') return t(MSG.network);
  if (srError === 'no-speech') return t(MSG.noSpeech);
  if (srError === 'language-not-supported') return t(MSG.language);
  try {
    const st = await navigator.permissions.query({ name: 'microphone' as PermissionName });
    if (st.state === 'denied') return t(MSG.denied);
  } catch { /* some browsers cannot query the microphone permission */ }
  if (!navigator.mediaDevices?.getUserMedia) return t(MSG.failed);
  try {
    const stream = await navigator.mediaDevices.getUserMedia({ audio: true });
    stream.getTracks().forEach((t) => t.stop());
  } catch (e) {
    return micError(e);
  }
  // The microphone itself works, so the speech service is what refused.
  return srError === 'audio-capture' ? t(MSG.busy) : t(MSG.service);
}
function micError(e: unknown): string {
  const { name, message } = e as DOMException;
  if (name === 'NotAllowedError') return /system/i.test(message) ? t(MSG.system) : t(MSG.denied);
  if (name === 'NotFoundError' || name === 'OverconstrainedError') return t(MSG.noDevice);
  if (name === 'NotReadableError') return t(MSG.busy);
  return t(MSG.failed);
}

// The cleaned recording, transcribed on the server. null: nothing usable came back.
// echoOf: what the app was saying while this was recorded. If the take is only that, heard back
// through the speaker, the server says so and nothing is acted on.
async function transcribe(wav: Blob, lang: string, echoOf?: string): Promise<{ text?: string; echo?: boolean; fallback?: boolean; offline?: boolean }> {
  let res: Response;
  try {
    res = await fetch(sttPath, { method: 'POST', body: wav, cache: 'no-store',
      headers: { 'content-type': 'audio/wav', 'x-speech-lang': lang, ...(echoOf && { 'x-echo-of': encodeURIComponent(echoOf.slice(0, 600)) }) } });
  } catch { return { offline: true }; }
  const data = await res.json().catch(() => ({}));
  if (res.ok) return { text: String(data.text || '').trim(), echo: Boolean(data.echo) };
  return { fallback: Boolean(data.fallback) };
}

export function useVoice(lang: string) {
  const rec = useRef<SRInstance | null>(null);
  const take = useRef<Recording | null>(null);
  const [state, setState] = useState<ListenState>('idle');
  const [interim, setInterim] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [level, setLevel] = useState(0);
  // A tip about the last recording: too far from the mic, or too close.
  const [hint, setHint] = useState<string | null>(null);
  const run = useRef(0); // each listen gets a number; late events from an older one are ignored
  // Let go before the mic had opened: stop as soon as it does.
  const stopSoon = useRef(false);

  const stop = useCallback(() => {
    if (take.current) { take.current.stop(); return; } // ends now and sends what was said
    const r = rec.current;
    if (!r) { stopSoon.current = true; return; }
    try { r.stop(); } catch { /* not started */ }
  }, []);

  const cancelAll = () => {
    take.current?.cancel();
    take.current = null;
    const old = rec.current;
    rec.current = null; // events from the old session must not touch the new one
    try { old?.abort(); } catch { /* already stopped */ }
  };

  const listenCloud = async (id: number, onFinal: (text: string) => void, opts: ListenOptions, echoes = 0): Promise<void> => {
    let frame = 0;
    let over: string | null = null; // the read-back that was playing when the person started to speak
    try {
      setState('starting');
      const recording = await record({
        hold: opts.hold,
        waitMs: opts.quietTimeout ? AUTO_WAIT_MS : NOTHING_SAID_MS,
        maxMs: opts.hold ? 25_000 : MAX_TAKE_MS, // held down: the person decides when it ends
        talkingBack: () => Boolean(opts.bargeIn) && isSpeaking(),
        onLevel: (l) => { if (++frame % 3 === 0 && run.current === id) setLevel(l); },
        // Spoken over the read-back: it gets quiet at once, and stops only once the words are known
        // to be the person's own, not the app's voice heard back through the speaker.
        onSpeech: () => { if (opts.bargeIn && isSpeaking()) { over = lastSpoken; duckSpeech(true); } },
      });
      if (run.current !== id) { recording.cancel(); return; }
      take.current = recording;
      setState('listening');
      if (stopSoon.current) { stopSoon.current = false; recording.stop(); }
      if (!(opts.bargeIn && isSpeaking())) cue('listen');
      const got = await recording.done;
      if (run.current !== id) return;
      take.current = null;
      setLevel(0);
      if (!got) {
        setState('idle');
        if (!opts.quietTimeout) setError(t(MSG.noSpeech));
        return;
      }
      if (!over) cue('heard');
      setHint(got.quiet ? t('Your voice came through faint. Hold the phone a little closer.') : got.clipped ? t('Your voice came through too loud. Hold the phone a little further away.') : null);
      setState('thinking');
      setInterim('…');
      const out = await transcribe(got.wav, lang, over ?? undefined);
      if (run.current !== id) return;
      if (out.echo && echoes < 3) { duckSpeech(false); setInterim(''); return listenCloud(id, onFinal, opts, echoes + 1); }
      if (over) { stopSpeaking(); cue('heard'); }
      if (out.text) { cloudFailures = 0; setInterim(out.text); onFinal(out.text); return; }
      setState('idle');
      setInterim('');
      if (out.text === '') { setError(t(MSG.noSpeech)); return; }
      if (out.fallback) cloudFailures++;
      cue('error');
      setError(out.offline ? t(MSG.offline) : t(MSG.cloudDown));
    } catch (e) {
      if (run.current !== id) return;
      take.current = null;
      setState('idle');
      setLevel(0);
      setError(micError(e));
    }
  };

  const listen = useCallback((onFinal: (text: string) => void, opts: ListenOptions = {}) => {
    setError(null);
    setInterim('');
    const id = ++run.current;
    stopSoon.current = false;
    if (!window.isSecureContext) { setError(t(MSG.insecure)); return; }
    // A loud room: the app does not open the mic by itself, or the crowd would talk to it. The person taps
    // (or holds) the mic when they want to speak.
    if (opts.quietTimeout && !opts.hold && roomIsNoisy()) {
      setState('idle');
      setHint(t('The room is noisy. Tap the mic when you want to speak, or hold it while you talk.'));
      return;
    }
    if (!opts.bargeIn) stopSpeaking();
    cancelAll();
    unlockAudio();
    if (cloudListening()) { listenCloud(id, onFinal, opts); return; }
    if (!SR) { setError(t(MSG.unsupported)); return; }
    // The browser cannot listen and talk at once: wait for the read-back to finish.
    if (opts.bargeIn && isSpeaking()) { whenSilent(() => { if (run.current === id) listen(onFinal, { ...opts, bargeIn: false }); }); return; }

    const r = new SR();
    r.lang = lang;
    r.interimResults = true;
    r.continuous = Boolean(opts.hold); // held down: keep listening until the button is let go
    r.maxAlternatives = 3; // the other guesses are tried when the first is not understood
    let finalText = '';
    let others: string[] = [];
    let failure: string | null = null;
    const mine = () => rec.current === r;

    // Nothing heard within 5 seconds of the mic opening: stop (held down, it waits for the button instead).
    let heardAny = false;
    let giveUp: ReturnType<typeof setTimeout> | undefined;
    r.onstart = () => {
      if (!mine()) return;
      setState('listening');
      cue('listen');
      if (!opts.hold) giveUp = setTimeout(() => { if (mine() && !heardAny) { failure = 'no-speech'; try { r.stop(); } catch { /* ended */ } } }, opts.quietTimeout ? AUTO_WAIT_MS : NOTHING_SAID_MS);
      // Never longer than one instruction needs, held down or not.
      setTimeout(() => { if (mine()) { try { r.stop(); } catch { /* ended */ } } }, MAX_TAKE_MS + (opts.hold ? 13_000 : 0));
    };
    r.onresult = (e) => {
      if (!mine()) return;
      heardAny = true;
      let live = '';
      for (let i = e.resultIndex; i < e.results.length; i++) {
        const res = e.results[i];
        if (res.isFinal) {
          finalText += res[0].transcript;
          const alt = res as unknown as ArrayLike<{ transcript: string }>;
          others = Array.from({ length: Math.min(alt.length, 3) }, (_, k) => alt[k]?.transcript).filter((x, k) => k > 0 && x).map((x) => x.trim());
        } else live += res[0].transcript;
      }
      setInterim(`${finalText}${live}`);
    };
    r.onerror = (e) => { if (mine() && e.error !== 'aborted') failure = e.error; };
    r.onend = () => {
      clearTimeout(giveUp);
      if (!mine()) return;
      rec.current = null;
      const text = finalText.trim();
      if (text) { alternatives = { text, alts: others }; cue('heard'); setState('thinking'); onFinal(text); return; }
      setState('idle');
      if (failure && !(opts.quietTimeout && failure === 'no-speech')) diagnose(failure).then(setError);
    };

    rec.current = r;
    setState('starting');
    try {
      r.start();
    } catch (e) {
      rec.current = null;
      setState('idle');
      console.warn('[mic] start failed', e);
      diagnose('start-failed').then(setError);
    }
  }, [lang]);

  useEffect(() => () => { run.current++; cancelAll(); }, []);

  return { state, setState, interim, setInterim, error, setError, listen, stop, level, hint, setHint };
}

/* ---- Read-back ---- */

// Chrome can drop an utterance that is garbage-collected mid-sentence, and then never
// fires 'end'. Holding a reference and a time limit keeps hands-free listening going.
let speaking: SpeechSynthesisUtterance | null = null;
// The Sarvam voice: the request in flight, and the sound playing.
let cloudTalk: { abort: AbortController; source?: AudioBufferSourceNode; gain?: GainNode; done: boolean } | null = null;
let lastSpoken = '';
// Quieter while the person talks over it, back to full if it was only an echo.
function duckSpeech(on: boolean) {
  const g = cloudTalk?.gain;
  if (g) g.gain.setTargetAtTime(on ? 0.2 : 1, g.context.currentTime, 0.04);
}
const silentWaiters: (() => void)[] = [];
const nowSilent = () => { while (silentWaiters.length && !isSpeaking()) silentWaiters.shift()!(); };
function whenSilent(fn: () => void) { silentWaiters.push(fn); setTimeout(nowSilent, 0); }

export const isSpeaking = () => Boolean(cloudTalk && !cloudTalk.done) || Boolean(speaking)
  || ('speechSynthesis' in window && speechSynthesis.speaking);

// The most natural Hindi voice on this device. The first one listed is often the oldest, most robotic
// one (macOS "Lekha" compact); network and "natural" voices (Edge's Swara, Chrome's Google हिन्दी,
// Apple's enhanced/premium downloads) sound far more like a person.
let bestVoice: SpeechSynthesisVoice | null = null;
function pickVoice(): SpeechSynthesisVoice | null {
  const voices = speechSynthesis.getVoices().filter((v) => v.lang.replace('_', '-').toLowerCase() === 'hi-in');
  // The family liked a woman's voice: Swara (Edge), Lekha (Apple), Google हिन्दी (Chrome) and the
  // other female Hindi voices come first; male ones (Madhur, Hemant) only if nothing else exists.
  const female = /swara|lekha|kalpana|neerja|kiyara|aditi|veena|heera|google|female/i;
  const male = /madhur|hemant|rishi|prabhat|\bmale/i;
  const score = (v: SpeechSynthesisVoice) =>
    (male.test(v.name) ? -20 : 0) + (female.test(v.name) ? 6 : 0)
    + (/natural|neural/i.test(v.name) ? 8 : 0) + (/online/i.test(v.name) ? 4 : 0) + (/premium|enhanced/i.test(v.name) ? 4 : 0)
    + (/google/i.test(v.name) ? 3 : 0) + (v.localService ? 0 : 1);
  return voices.sort((a, b) => score(b) - score(a))[0] || null;
}
if (typeof window !== 'undefined' && 'speechSynthesis' in window) {
  bestVoice = pickVoice();
  speechSynthesis.addEventListener?.('voiceschanged', () => { bestVoice = pickVoice(); });
}

const MONTHS: Record<string, string> = { Jan: 'January', Feb: 'February', Mar: 'March', Apr: 'April', Jun: 'June', Jul: 'July', Aug: 'August', Sep: 'September', Oct: 'October', Nov: 'November', Dec: 'December' };

// What the screen shows, said the way a person would say it: "₹4,040" is "4040 rupaye", not "rupaye
// 4,040"; "dedh litre (1.5 L)" is just "dedh litre"; "29 Nov – 1 Dec" is "29 November se 1 December".
export function spokenText(text: string, lang: Lang = getLang()): string {
  // English: "₹4,040" is "4040 rupees", a range is "to". Other scripts: the voice reads ₹ and dates itself.
  if (lang !== 'hinglish') {
    const en = lang === 'en';
    return text
      .replace(/\s*\((\d+(?:\.\d+)?)\s?L\)/g, '')
      .replace(/₹\s?([\d,]+)(?:\.(\d{1,2}))?/g, (_m, r: string, p?: string) => (en ? `${r.replace(/,/g, '')} rupees${p && Number(p) ? ` ${Number(p.padEnd(2, '0'))} paise` : ''}` : `₹${r.replace(/,/g, '')}${p ? `.${p}` : ''}`))
      .replace(/(\d)\s?L\b/g, en ? '$1 litres' : '$1 L')
      .replace(/\b(\d{1,2})\s(Jan|Feb|Mar|Apr|Jun|Jul|Aug|Sep|Oct|Nov|Dec)\b/g, (_m, d: string, mo: string) => `${d} ${MONTHS[mo]}`)
      .replace(/\s*–\s*/g, en ? ' to ' : ' – ')
      .replace(/\s*—\s*/g, ', ')
      .replace(/\b(\d{10})\b/g, (n) => n.split('').join(' '))
      .replace(/[“”"()]/g, '')
      .replace(/\s{2,}/g, ' ')
      .trim();
  }
  return text
    .replace(/\s*\((\d+(?:\.\d+)?)\s?L\)/g, '')
    .replace(/₹\s?([\d,]+)(?:\.(\d{1,2}))?/g, (_m, r: string, p?: string) => `${r.replace(/,/g, '')} rupaye${p && Number(p) ? ` ${Number(p.padEnd(2, '0'))} paise` : ''}`)
    .replace(/\/\s?(litre|L)\b/g, ' litre')
    .replace(/(\d)\s?L\b/g, '$1 litre')
    .replace(/½/g, 'aadha').replace(/¼/g, 'paav').replace(/¾/g, 'paune')
    .replace(/\b(\d{1,2})\s(Jan|Feb|Mar|Apr|Jun|Jul|Aug|Sep|Oct|Nov|Dec)\b/g, (_m, d: string, mo: string) => `${d} ${MONTHS[mo]}`)
    .replace(/\s*–\s*/g, ' se ') // en dash: a range of days
    .replace(/\s*—\s*/g, ', ')
    .replace(/\b(\d{10})\b/g, (n) => n.split('').join(' ')) // a phone number, digit by digit
    .replace(/[“”"()]/g, '')
    .replace(/;/g, ',')
    .replace(/\s{2,}/g, ' ')
    .trim();
}

function speakWithBrowser(clean: string, then?: () => void) {
  if (!('speechSynthesis' in window)) { then?.(); nowSilent(); return; }
  const u = new SpeechSynthesisUtterance(clean);
  // The phone's own voice for the app's language; its best Hindi voice for Hinglish and Hindi.
  u.lang = speechLang();
  u.rate = 0.95; // a touch slower than default: calmer, easier to follow
  const voice = u.lang === 'hi-IN' ? bestVoice || pickVoice() : null;
  if (voice) u.voice = voice;
  let done = false;
  // A read-back cut short (the user tapped the mic) must not trigger the follow-up listen.
  const finish = () => {
    if (done) return;
    done = true;
    clearTimeout(limit);
    if (speaking !== u) return;
    speaking = null;
    then?.();
    nowSilent();
  };
  const limit = setTimeout(finish, 2500 + clean.length * 90);
  u.onend = finish;
  u.onerror = finish;
  speaking = u;
  speechSynthesis.speak(u);
}

// The Sarvam voice when the server has it, else the phone's own. `then` runs only if it played to the end.
export function speak(text: string, then?: () => void) {
  stopSpeaking();
  const clean = spokenText(text);
  if (!clean) { then?.(); return; }
  lastSpoken = clean;
  const ctx = audioContext();
  if (!ctx || ctx.state !== 'running') { speakWithBrowser(clean, then); return; }
  const talk = { abort: new AbortController(), done: false } as NonNullable<typeof cloudTalk>;
  cloudTalk = talk;
  const fallback = () => { if (cloudTalk === talk) { cloudTalk = null; speakWithBrowser(clean, then); } };
  fetch('/api/tts', { method: 'POST', headers: { 'content-type': 'application/json', 'x-lang': getLang() }, body: JSON.stringify({ text: clean }), signal: talk.abort.signal })
    .then(async (res) => {
      if (res.status !== 200) return fallback();
      const audio = await ctx.decodeAudioData(await res.arrayBuffer());
      if (cloudTalk !== talk) return;
      const source = ctx.createBufferSource();
      source.buffer = audio;
      const gain = ctx.createGain();
      source.connect(gain).connect(ctx.destination);
      talk.source = source;
      talk.gain = gain;
      source.onended = () => {
        if (cloudTalk !== talk || talk.done) return;
        talk.done = true;
        cloudTalk = null;
        then?.();
        nowSilent();
      };
      source.start();
    })
    .catch(() => { if (!talk.abort.signal.aborted) fallback(); });
}

export function stopSpeaking() {
  speaking = null;
  try { speechSynthesis.cancel(); } catch { /* unsupported */ }
  const talk = cloudTalk;
  cloudTalk = null;
  if (talk) {
    talk.done = true;
    talk.abort.abort();
    try { talk.source?.stop(); } catch { /* not started */ }
  }
  nowSilent();
}

export { yesNo } from './yesno';
