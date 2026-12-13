// The app in the family's own language. The default is English; Hinglish and the Indian languages
// Sarvam speaks are a switch away.
//
// Screens: the phone holds the English and Hinglish words itself (web/src/lib/i18n.ts, with the
// Hinglish in i18n-hinglish.json here). For any other language it asks here once; the Speaker agent
// translates those same English words (and nothing else) and the result is kept on disk, so each
// language is translated only once.
//
// Spoken replies: the rules write their read-backs and questions in Roman Hinglish. When the phone asks
// for another language (header x-lang), the Speaker says the same thing in that language. A translation
// that loses or changes a number, or a name it was given, is not used: the Hinglish line goes instead.
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';

// The screens' English words: the only screen text the Speaker will translate.
export const SCREEN_WORDS = Object.keys(JSON.parse(readFileSync(new URL('./i18n-hinglish.json', import.meta.url), 'utf8')));

export const LANGUAGES = {
  en: { name: 'English', speech: 'en-IN' },
  hinglish: { name: 'Hinglish', speech: 'hi-IN' },
  hi: { name: 'Hindi (Devanagari script)', speech: 'hi-IN' },
  mr: { name: 'Marathi', speech: 'mr-IN' },
  bn: { name: 'Bengali', speech: 'bn-IN' },
  gu: { name: 'Gujarati', speech: 'gu-IN' },
  pa: { name: 'Punjabi (Gurmukhi script)', speech: 'pa-IN' },
  ta: { name: 'Tamil', speech: 'ta-IN' },
  te: { name: 'Telugu', speech: 'te-IN' },
  kn: { name: 'Kannada', speech: 'kn-IN' },
  ml: { name: 'Malayalam', speech: 'ml-IN' },
  od: { name: 'Odia', speech: 'od-IN' },
};
export const langOf = (req) => {
  const l = String(req.get?.('x-lang') || '').toLowerCase();
  return LANGUAGES[l] ? l : 'hinglish';
};

const digits = (s) => [...String(s).replace(/(\d),(?=\d)/g, '$1').matchAll(/\d+(?:\.\d+)?/g)].map((m) => m[0]).sort().join(' ');
// Names, amounts and dates as written: a translation must keep every number it was given.
export const keepsNumbers = (from, to) => digits(from) === digits(to);
const PLACEHOLDER = /\{\w+\}/g;
const keepsSlots = (from, to) => (String(from).match(PLACEHOLDER) || []).sort().join() === (String(to).match(PLACEHOLDER) || []).sort().join();

const SPEAKER = (lang) => `You translate short messages from a milk-dairy app into ${LANGUAGES[lang].name}, for a family that runs a small dairy.
The messages are in Roman Hinglish (Hindi in English letters) or English.
- Plain, warm, spoken style, as short as the original. ${lang === 'en' ? 'Simple Indian English.' : `Use the ${LANGUAGES[lang].name} script.`}
- Keep every number, ₹ amount, date and digit exactly as written, in 0-9 digits.
- Keep people's and shop names as they are (written in the target script if it has one). Keep {placeholders} untouched.
- Common words: grahak = customer, khata = customer book, hisaab = accounts, vendor = vendor, Bazaar = Bazaar.
Reply with a JSON array of strings: one translation per input, in the same order. Nothing else.`;

/** agents: createAgents() (its chat and daily limit), or null. */
export function createTranslator({ agents, cacheDir = process.env.I18N_CACHE_DIR || path.resolve('data/i18n') } = {}) {
  if (!agents) return null;
  const cache = new Map(); // `${lang}\n${text}` → translation
  const tried = new Set();

  async function batch(items, lang) {
    const raw = await agents.chat([
      { role: 'system', content: SPEAKER(lang) },
      { role: 'user', content: JSON.stringify(items) },
    ], Math.min(6000, 80 + items.join(' ').length * 3));
    let out = null;
    try { out = JSON.parse(String(raw).match(/\[[\s\S]*\]/)?.[0] || 'null'); } catch { out = null; }
    if (!Array.isArray(out) || out.length !== items.length) return; // left as it was
    items.forEach((from, k) => {
      const to = String(out[k] ?? '').trim();
      if (to && keepsNumbers(from, to) && keepsSlots(from, to)) cache.set(`${lang}\n${from}`, to);
    });
    while (cache.size > 5000) cache.delete(cache.keys().next().value);
  }

  // Up to 40 lines a call, four calls at a time: a whole screen's words in a few seconds.
  async function many(texts, lang) {
    const todo = [...new Set(texts.filter((t) => t && !cache.has(`${lang}\n${t}`)))];
    const parts = [];
    for (let i = 0; i < todo.length; i += 40) parts.push(todo.slice(i, i + 40));
    for (let i = 0; i < parts.length; i += 4) await Promise.all(parts.slice(i, i + 4).map((p) => batch(p, lang)));
    return texts.map((t) => cache.get(`${lang}\n${t}`) ?? t);
  }

  // The screens' words for one language, translated once and kept on disk.
  async function screens(lang, strings = SCREEN_WORDS) {
    const file = path.join(cacheDir, `ui-${lang}.json`);
    let kept = {};
    try { kept = JSON.parse(readFileSync(file, 'utf8')); } catch { /* not yet */ }
    // A line the Speaker could not translate safely is tried once per run, then shown in English.
    const missing = strings.filter((s) => !(s in kept) && !tried.has(`${lang}\n${s}`));
    if (missing.length) {
      const done = await many(missing, lang);
      missing.forEach((s, i) => { if (done[i] !== s) kept[s] = done[i]; else tried.add(`${lang}\n${s}`); });
      try { mkdirSync(cacheDir, { recursive: true }); writeFileSync(file, JSON.stringify(kept)); } catch { /* read-only disk: kept in memory */ }
    }
    return kept;
  }
  return { many, screens };
}

/** Says every reply in the language the phone asked for. Mount it before the voice routes. */
export function createLanguageLayer({ translator }) {
  return function language(req, res, next) {
    const lang = langOf(req);
    req.lang = lang;
    if (req.method === 'POST' && req.path === '/api/i18n') {
      const want = String(req.body?.lang || '');
      if (!translator || !LANGUAGES[want] || want === 'en' || want === 'hinglish') return res.json({ lang: want, strings: {} });
      translator.screens(want).then((s) => res.json({ lang: want, strings: s })).catch(next);
      return;
    }
    if (!translator || lang === 'hinglish' || !/^\/api\//.test(req.path)) return next();
    const send = res.json.bind(res);
    res.json = (body) => {
      if (!body || typeof body !== 'object') return send(body);
      say(body, lang).then(send, () => send(body));
      return res;
    };
    next();
  };

  // The words a person hears or reads: read-backs, questions and their choices, warnings, messages,
  // errors, alerts, and the lines of a bill. Names and figures in them are kept as they are.
  async function say(body, lang) {
    const spots = [];
    const at = (o, k) => { if (o && typeof o[k] === 'string' && o[k]) spots.push([o, k]); };
    const walk = (o, depth) => {
      if (!o || typeof o !== 'object' || depth > 3) return;
      for (const k of ['readback', 'message', 'error']) at(o, k);
      if (Array.isArray(o.questions)) o.questions.forEach((q) => {
        at(q, 'question');
        if (Array.isArray(q?.options) && q.options.length <= 8) q.options.forEach((opt) => at(opt, 'label'));
      });
      if (Array.isArray(o.warnings)) o.warnings.forEach((_, i) => at(o.warnings, i));
      if (Array.isArray(o.conflicts)) o.conflicts.forEach((c) => at(c, 'message'));
      if (Array.isArray(o.details)) o.details.forEach((d) => at(d, 0));
      if (Array.isArray(o.bill?.lines)) o.bill.lines.forEach((l) => at(l, 'label'));
      if (o.command && typeof o.command.answer === 'string') at(o.command, 'answer');
      for (const k of ['next', 'alert', 'preview']) walk(o[k], depth + 1);
    };
    const copy = structuredClone(body);
    walk(copy, 0);
    if (!spots.length) return body;
    const done = await translator.many(spots.map(([o, k]) => o[k]), lang);
    spots.forEach(([o, k], i) => { o[k] = done[i]; });
    return { ...copy, lang };
  }
}
