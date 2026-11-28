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

export function speak(text: string, then?: () => void) {
  if (!('speechSynthesis' in window)) { then?.(); return; }
  stopSpeaking();
  const clean = text.replace(/₹/g, ' rupaye ').replace(/(\d)\s?L\b/g, '$1 litre').replace(/½/g, 'aadha');
  const u = new SpeechSynthesisUtterance(clean);
  u.lang = 'hi-IN';
  u.rate = 1.02;
  const voice = speechSynthesis.getVoices().find((v) => v.lang === 'hi-IN');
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
