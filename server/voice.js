// Speech in and out through Sarvam AI, when SARVAM_API_KEY is set. Without it the phone's own
// browser speech is used, as before.
//
// In: the phone records, cleans and trims the audio (web/src/lib/recorder.ts) and sends 16 kHz
// mono WAV. Saaras v4 transcribes it, told the names of this dairy's customers so "Pooja" is not
// heard as "puja" and "Harish" not as "Haris". The transcript then goes through the same rules as
// typed text: nothing is saved without a read-back and "haan".
//
// Out: the read-back is Hinglish in Latin letters. Bulbul speaks Hindi best from Devanagari, so the
// line is transliterated first, then spoken in one woman's voice. Both steps are cached by text.

const API = 'https://api.sarvam.ai';
const STT_MODEL = 'saaras:v4';
const TTS_MODEL = 'bulbul:v3';
// Words this app hears all day, as the recogniser should spell them.
const DOMAIN_TERMS = ['UPI', 'cash', 'compensation', 'litre', 'paav', 'aadha', 'dedh', 'hisaab', 'khata', 'grahak', 'Bazaar', 'vyapar', 'receipt', 'extra'];
const LANGS = new Set(['hi-IN', 'en-IN', 'bn-IN', 'gu-IN', 'kn-IN', 'ml-IN', 'mr-IN', 'od-IN', 'pa-IN', 'ta-IN', 'te-IN']);
const DEVANAGARI_DIGITS = /[०-९]/g;

// Up to 50 hints of at most 64 characters: customers first (the likeliest to be misheard), then the app's words.
export function keytermsFor(names = []) {
  const seen = new Set();
  const out = [];
  for (const t of [...names, ...DOMAIN_TERMS]) {
    const term = String(t || '').replace(/\s+/g, ' ').trim().slice(0, 64);
    const k = term.toLowerCase();
    if (!term || seen.has(k)) continue;
    seen.add(k);
    out.push(term);
    if (out.length === 50) break;
  }
  return out;
}

// What the recogniser wrote, made ready for the rules: plain digits, no sentence marks, "500/-" as 500.
export function cleanTranscript(text) {
  return String(text || '')
    .replace(DEVANAGARI_DIGITS, (d) => String('०१२३४५६७८९'.indexOf(d)))
    .replace(/(\d)\s*\/-/g, '$1')
    .replace(/(\d),(?=\d{2,3}\b)/g, '$1') // 1,500 and 1,50,000: the rules read whole numbers
    .replace(/[।॥?!]+/g, ' ')
    .replace(/\.(?=\s|$)/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

// The app's own read-back heard back through the speaker, rather than the person: most of what was
// heard (in order) is in what the app was saying. Short replies ("haan, sahi hai") are never echoes.
// `words` turns text in either script into comparable words (the parser's normalise().sk).
export function isEcho(heard, saying, words) {
  if (!heard || !saying) return false;
  const a = words(heard);
  const b = words(saying);
  if (a.length < 4) return false;
  // Longest common subsequence: the same words in the same order.
  let prev = new Array(b.length + 1).fill(0);
  for (const w of a) {
    const row = [0];
    for (let j = 0; j < b.length; j++) row.push(w === b[j] ? prev[j] + 1 : Math.max(prev[j + 1], row[j]));
    prev = row;
  }
  return prev[b.length] / a.length >= 0.7;
}

// A minimal check that the body is the WAV the phone makes, so a stranger cannot use the key as a free relay.
export function isWav(buf) {
  return Buffer.isBuffer(buf) && buf.length > 44 && buf.toString('ascii', 0, 4) === 'RIFF' && buf.toString('ascii', 8, 12) === 'WAVE';
}
// Seconds of audio in a 16-bit PCM WAV, read from its header.
export function wavSeconds(buf) {
  const rate = buf.readUInt32LE(24);
  const channels = buf.readUInt16LE(22) || 1;
  const bits = buf.readUInt16LE(34) || 16;
  return rate ? (buf.length - 44) / (rate * channels * (bits / 8)) : 0;
}

const SPEECH = { mr: 'mr-IN', bn: 'bn-IN', gu: 'gu-IN', pa: 'pa-IN', ta: 'ta-IN', te: 'te-IN', kn: 'kn-IN', ml: 'ml-IN', od: 'od-IN' };

export function createVoice({
  apiKey = process.env.SARVAM_API_KEY,
  fetch = globalThis.fetch,
  dailyLimit = Number(process.env.VOICE_DAILY_LIMIT) || 3000,
  speaker = process.env.SARVAM_TTS_SPEAKER || 'ishita',
  pace = Number(process.env.SARVAM_TTS_PACE) || 1,
  sttMode = process.env.SARVAM_STT_MODE || 'codemix',
  timeoutMs = 8000,
  today = () => new Date(Date.now() + 5.5 * 3600_000).toISOString().slice(0, 10),
} = {}) {
  if (!apiKey) return null;
  let day = '';
  let used = 0;
  const spoken = new Map(); // read-back text → mp3
  const allow = () => {
    if (day !== today()) { day = today(); used = 0; }
    if (used >= dailyLimit) return false;
    used++;
    return true;
  };
  // A badly pasted key can come back in an error message: never log it.
  const safe = (msg) => String(msg || '').split(apiKey.trim()).join('[key]').slice(0, 200);

  async function call(path, init) {
    const ctl = new AbortController();
    const t = setTimeout(() => ctl.abort(), timeoutMs);
    try {
      const res = await fetch(`${API}${path}`, { ...init, signal: ctl.signal, headers: { 'api-subscription-key': apiKey, ...(init.headers || {}) } });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) {
        const err = new Error(safe(data?.error?.message || `Sarvam ${res.status}`));
        err.status = res.status;
        throw err;
      }
      return data;
    } finally { clearTimeout(t); }
  }

  return {
    model: { stt: STT_MODEL, tts: TTS_MODEL, speaker },
    usage: () => ({ day, used, limit: dailyLimit }),

    // lang: the language picked under the mic. Hindi and Hinglish both go as hi-IN: Saaras then
    // writes English words in Latin letters (codemix), the way the rules read them.
    async transcribe(wav, { lang = 'hi-IN', names = [] } = {}) {
      if (!allow()) return { status: 'limit' };
      const language = lang === 'en-IN' ? 'hi-IN' : LANGS.has(lang) ? lang : 'unknown';
      const form = new FormData();
      form.append('file', new Blob([wav], { type: 'audio/wav' }), 'speech.wav');
      form.append('model', STT_MODEL);
      form.append('mode', language === 'hi-IN' ? sttMode : 'transcribe');
      form.append('language_code', language);
      form.append('keyterms', JSON.stringify(keytermsFor(names)));
      const started = Date.now();
      try {
        const data = await call('/speech-to-text', { method: 'POST', body: form });
        return { status: 'ok', text: cleanTranscript(data.transcript), language: data.language_code || language, ms: Date.now() - started };
      } catch (e) {
        console.warn(`Sarvam speech-to-text unavailable: ${e.status || ''} ${e.name === 'AbortError' ? 'timed out' : e.message}`.trim());
        return { status: 'unavailable' };
      }
    },

    // Returns mp3 bytes, or null (the phone then speaks with its own voice).
    // lang: the app's language (i18n.js). Hinglish, and any line still in Hinglish, is turned into
    // Devanagari and spoken as Hindi; English as Indian English; the others in their own language.
    async speak(text, { lang = 'hinglish' } = {}) {
      const line = String(text || '').replace(/\s+/g, ' ').trim().slice(0, 1200);
      if (!line) return null;
      const native = /[\u0900-\u0D7F]/.test(line) ? SPEECH[lang] : null; // Marathi, Bengali ... Malayalam scripts
      const code = lang === 'en' ? 'en-IN' : native || 'hi-IN';
      const key = `${code}\n${line}`;
      if (spoken.has(key)) return spoken.get(key);
      if (!allow()) return null;
      try {
        // Latin letters to Devanagari for a Hindi voice; a line already in an Indian script is left as it is.
        const words = code === 'hi-IN' && /[a-z]/i.test(line)
          ? (await call('/transliterate', { method: 'POST', headers: { 'content-type': 'application/json' },
            body: JSON.stringify({ input: line, source_language_code: 'en-IN', target_language_code: 'hi-IN' }) })).transliterated_text || line
          : line;
        const data = await call('/text-to-speech', { method: 'POST', headers: { 'content-type': 'application/json' },
          body: JSON.stringify({ text: words, language_code: code, model: TTS_MODEL, speaker, pace, speech_sample_rate: 24000, output_audio_codec: 'mp3' }) });
        // Long lines can come back in parts; MP3 frames play one after another when joined.
        const audio = Buffer.concat((data.audios || []).map((a) => Buffer.from(a, 'base64')));
        if (!audio.length) return null;
        if (spoken.size >= 400) spoken.delete(spoken.keys().next().value);
        spoken.set(key, audio);
        return audio;
      } catch (e) {
        console.warn(`Sarvam voice unavailable: ${e.status || ''} ${e.name === 'AbortError' ? 'timed out' : e.message}`.trim());
        return null;
      }
    },
  };
}
