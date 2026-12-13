import { Mic, Square } from 'lucide-react';
import { useEffect } from 'react';
import { canListen, speak, useVoice } from '../lib/speech';
import { speechLang, t } from '../lib/i18n';

// Digits said one by one, in Hindi or English, in either script: "nau aath saat…" → 987…
const DIGIT: Record<string, string> = {
  zero: '0', shunya: '0', sunya: '0', sifar: '0', 'शून्य': '0', 'जीरो': '0',
  one: '1', ek: '1', 'एक': '1', two: '2', do: '2', 'दो': '2', three: '3', teen: '3', tin: '3', 'तीन': '3',
  four: '4', char: '4', chaar: '4', 'चार': '4', five: '5', panch: '5', paanch: '5', 'पांच': '5', 'पाँच': '5',
  six: '6', chhe: '6', che: '6', chah: '6', chhah: '6', 'छह': '6', 'छः': '6', 'छे': '6', seven: '7', saat: '7', sat: '7', 'सात': '7',
  eight: '8', aath: '8', ath: '8', 'आठ': '8', nine: '9', nau: '9', no: '9', 'नौ': '9',
};
const DEV = '०१२३४५६७८९';
export function spokenDigits(text: string): string {
  return text.toLowerCase().replace(/[०-९]/g, (d) => String(DEV.indexOf(d))).split(/[\s,.-]+/)
    .map((w) => (/^\d+$/.test(w) ? w : DIGIT[w] ?? '')).join('');
}

// A mic beside a form field: says the question, listens once, and fills the field. Uses the phone's
// own speech recognition, since nobody is signed in yet.
export function MicFill({ ask, onHeard, digits = false, label }: { ask: string; onHeard: (v: string) => void; digits?: boolean; label: string }) {
  const voice = useVoice(speechLang());
  const listening = voice.state === 'listening' || voice.state === 'starting';
  useEffect(() => { if (voice.state === 'thinking') voice.setState('idle'); }, [voice.state]);
  if (!canListen) return null;
  const start = () => {
    if (listening) { voice.stop(); return; }
    speak(ask, () => voice.listen((text) => onHeard(digits ? spokenDigits(text) : text.replace(/[।.]+$/, '').trim())));
  };
  return (
    <button type="button" className="mic-fill" aria-label={listening ? t('Stop listening') : label} onClick={start} data-on={listening || undefined}>
      {listening ? <Square fill="currentColor" /> : <Mic />}
    </button>
  );
}
