import { useCallback, useEffect, useRef, useState } from 'react';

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

export const canListen = Boolean(SR);

export type ListenState = 'idle' | 'starting' | 'listening' | 'thinking';

// Every way the mic can fail, in words that say what to do next.
const MSG = {
  insecure: 'Mic sirf https ya localhost par chalta hai. Is computer par http://localhost:3000 kholiye. Tab tak neeche likhiye.',
  unsupported: 'Is browser mein awaaz pehchanna nahi chalta. Chrome ya Edge kholiye, ya neeche likhiye.',
  denied: 'Is site ke liye mic band hai. Address bar ke left mein site settings dabaiye, Microphone ko Allow kariye, phir page refresh kariye.',
  system: 'Computer ne Chrome ko mic nahi diya. Mac par: System Settings, Privacy & Security, Microphone mein Google Chrome on kariye, phir Chrome dobara kholiye.',
  noDevice: 'Koi mic nahi mila. Mic ya headphone lagaiye, ya neeche likhiye.',
  busy: 'Mic kisi aur app mein chal raha hai (Zoom, Meet). Use band kariye, phir dobara dabaiye.',
  network: 'Awaaz pehchanne ki service se jud nahi paaye. Net check kariye. Brave ya Arc mein yeh nahi chalta, Chrome ya Edge kholiye.',
  service: 'Mic theek hai, par browser ki speech service band hai. Chrome ya Edge mein kholiye, ya neeche likhiye.',
  noSpeech: 'Kuch sunai nahi diya. Mic dabakar thoda paas se boliye.',
  language: 'Yeh bhasha is browser mein nahi chalti. Mic ke paas bhasha mein हिंदी ya Hinglish chuniye.',
  failed: 'Mic shuru nahi hua. Page refresh karke dobara dabaiye, ya neeche likhiye.',
};

// After a failure, find the real cause: the page, the site permission, the computer, or the device.
async function diagnose(srError: string): Promise<string> {
  if (!window.isSecureContext) return MSG.insecure;
  if (srError === 'network') return MSG.network;
  if (srError === 'no-speech') return MSG.noSpeech;
  if (srError === 'language-not-supported') return MSG.language;
  try {
    const st = await navigator.permissions.query({ name: 'microphone' as PermissionName });
    if (st.state === 'denied') return MSG.denied;
  } catch { /* some browsers cannot query the microphone permission */ }
  if (!navigator.mediaDevices?.getUserMedia) return MSG.failed;
  try {
    const stream = await navigator.mediaDevices.getUserMedia({ audio: true });
    stream.getTracks().forEach((t) => t.stop());
  } catch (e) {
    const { name, message } = e as DOMException;
    if (name === 'NotAllowedError') return /system/i.test(message) ? MSG.system : MSG.denied;
    if (name === 'NotFoundError' || name === 'OverconstrainedError') return MSG.noDevice;
    if (name === 'NotReadableError') return MSG.busy;
    return MSG.failed;
  }
  // The microphone itself works, so the speech service is what refused.
  return srError === 'audio-capture' ? MSG.busy : MSG.service;
}

export function useVoice(lang: string) {
  const rec = useRef<SRInstance | null>(null);
  const [state, setState] = useState<ListenState>('idle');
  const [interim, setInterim] = useState('');
  const [error, setError] = useState<string | null>(null);

  const stop = useCallback(() => {
    const r = rec.current;
    if (!r) return;
    try { r.stop(); } catch { /* not started */ }
  }, []);

  const listen = useCallback((onFinal: (text: string) => void) => {
    setError(null);
    setInterim('');
    if (!window.isSecureContext) { setError(MSG.insecure); return; }
    if (!SR) { setError(MSG.unsupported); return; }
    stopSpeaking();
    const old = rec.current;
    rec.current = null; // events from the old session must not touch the new one
    try { old?.abort(); } catch { /* already stopped */ }

    const r = new SR();
    r.lang = lang;
    r.interimResults = true;
    r.continuous = false;
    r.maxAlternatives = 1;
    let finalText = '';
    let failure: string | null = null;
    const mine = () => rec.current === r;

    r.onstart = () => { if (mine()) setState('listening'); };
    r.onresult = (e) => {
      if (!mine()) return;
      let live = '';
      for (let i = e.resultIndex; i < e.results.length; i++) {
        const res = e.results[i];
        if (res.isFinal) finalText += res[0].transcript; else live += res[0].transcript;
      }
      setInterim(`${finalText}${live}`);
    };
    r.onerror = (e) => { if (mine() && e.error !== 'aborted') failure = e.error; };
    r.onend = () => {
      if (!mine()) return;
      rec.current = null;
      const text = finalText.trim();
      if (text) { setState('thinking'); onFinal(text); return; }
      setState('idle');
      if (failure) diagnose(failure).then(setError);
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

  useEffect(() => () => {
    const r = rec.current;
    rec.current = null;
    try { r?.abort(); } catch { /* ignore */ }
  }, []);

  return { state, setState, interim, setInterim, error, setError, listen, stop };
}

/* ---- Read-back ---- */

// Chrome can drop an utterance that is garbage-collected mid-sentence, and then never
// fires 'end'. Holding a reference and a time limit keeps hands-free listening going.
let speaking: SpeechSynthesisUtterance | null = null;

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
export function spokenText(text: string): string {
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

export function speak(text: string, then?: () => void) {
  if (!('speechSynthesis' in window)) { then?.(); return; }
  stopSpeaking();
  const clean = spokenText(text);
  const u = new SpeechSynthesisUtterance(clean);
  u.lang = 'hi-IN';
  u.rate = 0.95; // a touch slower than default: calmer, easier to follow
  const voice = bestVoice || pickVoice();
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
  };
  const limit = setTimeout(finish, 2500 + clean.length * 90);
  u.onend = finish;
  u.onerror = finish;
  speaking = u;
  speechSynthesis.speak(u);
}

export function stopSpeaking() {
  speaking = null;
  try { speechSynthesis.cancel(); } catch { /* unsupported */ }
}

export { yesNo } from './yesno';
