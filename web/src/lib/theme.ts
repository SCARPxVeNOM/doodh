import { storage } from './format';

// Light by default: the app is designed around a white notebook page and is used in daylight.
// Dark and "follow the device" are a per-phone choice, so the look never changes on its own.
export type Theme = 'light' | 'dark' | 'auto';

const BAR = { light: '#f2f4f8', dark: '#09090b' };

export function getTheme(): Theme {
  const t = storage.get('theme');
  return t === 'dark' || t === 'auto' ? t : 'light';
}

export function applyTheme(t: Theme) {
  const root = document.documentElement;
  if (t === 'auto') delete root.dataset.theme; else root.dataset.theme = t;
  const metas = document.querySelectorAll<HTMLMetaElement>('meta[name="theme-color"]');
  metas.forEach((m) => {
    const scheme = m.media.includes('dark') ? 'dark' : 'light';
    m.content = t === 'auto' ? BAR[scheme] : BAR[t];
  });
}

export function setTheme(t: Theme) {
  storage.set('theme', t);
  applyTheme(t);
}
