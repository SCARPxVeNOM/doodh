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

export type ListenState = 'idle' | 'listening' | 'thinking';

export function useVoice(lang: string) {
  const rec = useRef<SRInstance | null>(null);
  const [state, setState] = useState<ListenState>('idle');
  const [interim, setInterim] = useState('');
  const [error, setError] = useState<string | null>(null);

  const stop = useCallback(() => { rec.current?.stop(); }, []);

  const listen = useCallback((onFinal: (text: string) => void) => {
    if (!SR) { setError('Is browser mein mic nahi chalta. Chrome ya Edge kholiye, ya neeche likhiye.'); return; }
    stopSpeaking();
    try { rec.current?.abort(); } catch { /* already stopped */ }
    const r = new SR();
    r.lang = lang;
    r.interimResults = true;
    r.continuous = false;
    r.maxAlternatives = 1;
    let finalText = '';
    setError(null);
    setInterim('');
    r.onstart = () => setState('listening');
    r.onresult = (e) => {
      let live = '';
      for (let i = e.resultIndex; i < e.results.length; i++) {
        const res = e.results[i];
        if (res.isFinal) finalText += res[0].transcript; else live += res[0].transcript;
      }
      setInterim(`${finalText}${live}`);
    };
    r.onerror = (e) => {
      if (e.error === 'not-allowed') setError('Mic ki permission band hai. Address bar mein mic icon dabakar allow kariye.');
      else if (e.error === 'no-speech') setError('Kuch sunai nahi diya. Mic dabakar dobara boliye.');
      else if (e.error !== 'aborted') setError('Mic se awaaz nahi aayi. Dobara koshish kariye.');
    };
    r.onend = () => {
      const text = finalText.trim();
      setState(text ? 'thinking' : 'idle');
      if (text) onFinal(text);
    };
    rec.current = r;
    r.start();
  }, [lang]);

  useEffect(() => () => { try { rec.current?.abort(); } catch { /* ignore */ } }, []);

  return { state, setState, interim, setInterim, error, setError, listen, stop };
}

/* ---- Read-back ---- */

export function speak(text: string, then?: () => void) {
  if (!('speechSynthesis' in window)) { then?.(); return; }
  stopSpeaking();
  const clean = text.replace(/₹/g, ' rupaye ').replace(/(\d)\s?L\b/g, '$1 litre').replace(/½/g, 'aadha');
  const u = new SpeechSynthesisUtterance(clean);
  u.lang = 'hi-IN';
  u.rate = 1.02;
  const voice = speechSynthesis.getVoices().find((v) => v.lang === 'hi-IN');
  if (voice) u.voice = voice;
  u.onend = () => then?.();
  u.onerror = () => then?.();
  speechSynthesis.speak(u);
}

export function stopSpeaking() {
  try { speechSynthesis.cancel(); } catch { /* unsupported */ }
}

const YES = ['haan', 'han', 'ha', 'haa', 'yes', 'ok', 'okay', 'theek', 'thik', 'sahi', 'save', 'confirm', 'kar do', 'हाँ', 'हां', 'हा', 'ठीक', 'सही', 'सेव', 'कर दो', 'ओके', 'जी'];
const NO = ['nahi', 'nahin', 'no', 'cancel', 'galat', 'mat', 'नहीं', 'नही', 'गलत', 'कैंसल', 'रहने दो'];

export function yesNo(text: string): 'yes' | 'no' | null {
  const t = text.toLowerCase();
  if (NO.some((w) => t.includes(w))) return 'no';
  if (YES.some((w) => t.includes(w))) return 'yes';
  return null;
}
