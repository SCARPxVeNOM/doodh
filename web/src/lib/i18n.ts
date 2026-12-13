// The app's words in the family's language. Every word on screen is written in English in the code,
// wrapped in t('...'). Hinglish lives in server/i18n-hinglish.json (the server translates only those
// same words, so nobody can spend the key on other text); any other language is translated once by the
// server's Speaker agent (Sarvam) and kept on this phone. The default is English.
//
// The server's own read-backs and questions come back in the same language: every request says which
// one (header x-lang, see api.ts).
import { useSyncExternalStore } from 'react';
import HINGLISH from '../../../server/i18n-hinglish.json';

export type Lang = 'en' | 'hinglish' | 'hi' | 'mr' | 'bn' | 'gu' | 'pa' | 'ta' | 'te' | 'kn' | 'ml' | 'od';
// label: in its own script, so a person can find their language without reading English.
export const LANGUAGES: { code: Lang; label: string; speech: string }[] = [
  { code: 'en', label: 'English', speech: 'en-IN' },
  { code: 'hinglish', label: 'Hinglish', speech: 'hi-IN' },
  { code: 'hi', label: 'हिंदी', speech: 'hi-IN' },
  { code: 'mr', label: 'मराठी', speech: 'mr-IN' },
  { code: 'bn', label: 'বাংলা', speech: 'bn-IN' },
  { code: 'gu', label: 'ગુજરાતી', speech: 'gu-IN' },
  { code: 'pa', label: 'ਪੰਜਾਬੀ', speech: 'pa-IN' },
  { code: 'ta', label: 'தமிழ்', speech: 'ta-IN' },
  { code: 'te', label: 'తెలుగు', speech: 'te-IN' },
  { code: 'kn', label: 'ಕನ್ನಡ', speech: 'kn-IN' },
  { code: 'ml', label: 'മലയാളം', speech: 'ml-IN' },
  { code: 'od', label: 'ଓଡ଼ିଆ', speech: 'od-IN' },
];
const isLang = (l: unknown): l is Lang => LANGUAGES.some((x) => x.code === l);

// localStorage can throw in private browsing.
const store = {
  get(k: string) { try { return localStorage.getItem(`ds.${k}`); } catch { return null; } },
  set(k: string, v: string) { try { localStorage.setItem(`ds.${k}`, v); } catch { /* private mode */ } },
};
const kept = (l: Lang): Record<string, string> => { try { return JSON.parse(store.get(`words.${l}`) || '{}'); } catch { return {}; } };

let lang: Lang = isLang(store.get('ui-lang')) ? store.get('ui-lang') as Lang : 'en';
let words: Record<string, string> = lang === 'hinglish' ? (HINGLISH as Record<string, string>) : lang === 'en' ? {} : kept(lang);
let loading: Promise<void> | null = null;
const listeners = new Set<() => void>();
let stamp = 0; // bumps when the language or its words change, so the screens draw again
const changed = () => { stamp++; listeners.forEach((f) => f()); };

/** The words in the chosen language. {name} slots are filled from vars. */
export function t(english: string, vars?: Record<string, string | number | null | undefined>): string {
  const s = (lang === 'en' ? english : words[english] ?? english);
  return vars ? s.replace(/\{(\w+)\}/g, (m, k) => (k in vars ? String(vars[k] ?? '') : m)) : s;
}

export const getLang = () => lang;
export const speechLang = (l: Lang = lang) => LANGUAGES.find((x) => x.code === l)?.speech || 'en-IN';
// "English mein sunna hai" gives a speech code (en-IN), "Hinglish mein" gives hinglish; the app language for it.
export const fromSpeech = (code: string): Lang => (isLang(code) ? code : code === 'en-IN' ? 'en' : code === 'hi-IN' ? 'hi' : (LANGUAGES.find((x) => x.speech === code)?.code || 'en'));

/** Switches the whole app. Other languages are fetched once from the server and kept on the phone. */
export function setLang(next: Lang) {
  if (!isLang(next)) return;
  lang = next;
  store.set('ui-lang', next);
  document.documentElement.lang = next === 'en' || next === 'hinglish' ? 'en-IN' : speechLang(next);
  words = next === 'hinglish' ? (HINGLISH as Record<string, string>) : next === 'en' ? {} : kept(next);
  changed();
  if (next !== 'en' && next !== 'hinglish') loading = fetchWords(next);
}

async function fetchWords(l: Lang) {
  const have = kept(l);
  if (Object.keys(HINGLISH).every((s) => s in have)) return;
  try {
    const res = await fetch('/api/i18n', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ lang: l }) });
    const got = (await res.json()).strings || {};
    const all = { ...have, ...got };
    store.set(`words.${l}`, JSON.stringify(all));
    if (lang === l) { words = all; changed(); }
  } catch { /* offline: English until the next try */ }
}
if (lang !== 'en' && lang !== 'hinglish') loading = fetchWords(lang);

/** Re-renders a component when the language changes. */
export function useLang(): Lang {
  useSyncExternalStore((f) => { listeners.add(f); return () => listeners.delete(f); }, () => stamp);
  return lang;
}
export const languageReady = () => loading;
