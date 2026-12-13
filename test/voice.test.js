import assert from 'node:assert/strict';
import { once } from 'node:events';
import test from 'node:test';
import { openDb } from '../server/db.js';
import { createApp } from '../server/index.js';
import { cleanTranscript, createVoice, keytermsFor } from '../server/voice.js';

// A 16 kHz mono 16-bit WAV of `secs` seconds, as the phone sends it.
function wav(secs = 1) {
  const samples = Math.round(16000 * secs);
  const b = Buffer.alloc(44 + samples * 2);
  b.write('RIFF', 0); b.writeUInt32LE(36 + samples * 2, 4); b.write('WAVE', 8); b.write('fmt ', 12);
  b.writeUInt32LE(16, 16); b.writeUInt16LE(1, 20); b.writeUInt16LE(1, 22); b.writeUInt32LE(16000, 24);
  b.writeUInt32LE(32000, 28); b.writeUInt16LE(2, 32); b.writeUInt16LE(16, 34); b.write('data', 36); b.writeUInt32LE(samples * 2, 40);
  return b;
}

// A stand-in for Sarvam that records what it was sent.
function fakeSarvam(replies = {}) {
  const calls = [];
  const fetch = async (url, init) => {
    const path = new URL(url).pathname;
    calls.push({ path, init });
    const reply = replies[path];
    const body = typeof reply === 'function' ? reply(init) : reply;
    return { ok: !body?.status, status: body?.status || 200, json: async () => body };
  };
  return { fetch, calls };
}

test('transcripts are made ready for the rules', () => {
  assert.equal(cleanTranscript('रमेश ने ५०० रुपये कैश दिए।'), 'रमेश ने 500 रुपये कैश दिए');
  assert.equal(cleanTranscript('Amit ne 1,500 UPI kiye.'), 'Amit ne 1500 UPI kiye');
  assert.equal(cleanTranscript('Sharma ko 1,50,000/- ka bill?'), 'Sharma ko 150000 ka bill');
  assert.equal(cleanTranscript('dedh litre. Sahi hai!'), 'dedh litre Sahi hai');
  assert.equal(cleanTranscript('rate 62.50 hai'), 'rate 62.50 hai');
});

test('customer names come first among at most 50 hints', () => {
  const names = Array.from({ length: 60 }, (_, i) => `Grahak ${i}`);
  const terms = keytermsFor(['Pooja Singh', 'pooja singh', ...names]);
  assert.equal(terms.length, 50);
  assert.equal(terms[0], 'Pooja Singh');
  assert.equal(terms.filter((t) => t.toLowerCase() === 'pooja singh').length, 1);
  assert.ok(keytermsFor(['Ramu']).includes('UPI'));
});

test('speech-to-text: Saaras v4, code-mixed Hindi, the dairy\'s names as hints', async () => {
  const sarvam = fakeSarvam({ '/speech-to-text': { transcript: 'Pooja ने 500 UPI किए।', language_code: 'hi-IN' } });
  const voice = createVoice({ apiKey: 'k', fetch: sarvam.fetch });
  const out = await voice.transcribe(wav(), { lang: 'en-IN', names: ['Pooja Singh', 'Harish Patel'] });
  assert.equal(out.status, 'ok');
  assert.equal(out.text, 'Pooja ने 500 UPI किए');
  const form = sarvam.calls[0].init.body;
  assert.equal(form.get('model'), 'saaras:v4');
  assert.equal(form.get('mode'), 'codemix');
  assert.equal(form.get('language_code'), 'hi-IN');
  assert.deepEqual(JSON.parse(form.get('keyterms')).slice(0, 2), ['Pooja Singh', 'Harish Patel']);
  assert.equal(sarvam.calls[0].init.headers['api-subscription-key'], 'k');
  // Another Indian language is transcribed in its own script, for the AI backup to restate.
  await voice.transcribe(wav(), { lang: 'ta-IN' });
  assert.equal(sarvam.calls[1].init.body.get('mode'), 'transcribe');
  assert.equal(sarvam.calls[1].init.body.get('language_code'), 'ta-IN');
});

test('the read-back is transliterated to Devanagari, spoken once, and cached', async () => {
  const sarvam = fakeSarvam({
    '/transliterate': (init) => ({ transliterated_text: `देव:${JSON.parse(init.body).input}` }),
    '/text-to-speech': { audios: [Buffer.from('ID3a').toString('base64'), Buffer.from('b').toString('base64')] },
  });
  const voice = createVoice({ apiKey: 'k', fetch: sarvam.fetch, speaker: 'ishita' });
  const audio = await voice.speak('Ramesh Kumar se 500 rupaye cash mila. Sahi hai?');
  assert.equal(audio.toString(), 'ID3ab');
  const tts = JSON.parse(sarvam.calls[1].init.body);
  assert.equal(tts.text, 'देव:Ramesh Kumar se 500 rupaye cash mila. Sahi hai?');
  assert.deepEqual([tts.language_code, tts.model, tts.speaker, tts.output_audio_codec], ['hi-IN', 'bulbul:v3', 'ishita', 'mp3']);
  await voice.speak('Ramesh Kumar se 500 rupaye cash mila. Sahi hai?');
  assert.equal(sarvam.calls.length, 2); // cached
  await voice.speak('रमेश को कल दूध मत देना');
  assert.equal(sarvam.calls.at(-1).path, '/text-to-speech'); // already Devanagari: no transliteration
});

test('a failure, a slow reply or the daily limit falls back to the phone\'s own speech', async () => {
  let failed = createVoice({ apiKey: 'secret-key', fetch: fakeSarvam({ '/speech-to-text': { status: 429, error: { message: 'bad secret-key' } } }).fetch });
  assert.equal((await failed.transcribe(wav())).status, 'unavailable');
  failed = createVoice({ apiKey: 'k', timeoutMs: 20, fetch: (_u, { signal }) => new Promise((_r, reject) => signal.addEventListener('abort', () => reject(Object.assign(new Error('x'), { name: 'AbortError' })))) });
  assert.equal(await failed.speak('Sahi hai?'), null);
  const capped = createVoice({ apiKey: 'k', dailyLimit: 1, fetch: fakeSarvam({ '/speech-to-text': { transcript: 'haan' } }).fetch });
  assert.equal((await capped.transcribe(wav())).status, 'ok');
  assert.equal((await capped.transcribe(wav())).status, 'limit');
  assert.equal(createVoice({ apiKey: '' }), null);
});

test('the HTTP routes accept only real WAV of a sensible length, and say when to fall back', async (t) => {
  const db = openDb(':memory:');
  db.prepare("INSERT INTO customers (name, start_date) VALUES ('Pooja Singh', '2026-11-01')").run();
  const sarvam = fakeSarvam({
    '/speech-to-text': { transcript: 'Pooja ko kal doodh mat dena।' },
    '/transliterate': { transliterated_text: 'सही है?' },
    '/text-to-speech': { audios: [Buffer.from('ID3').toString('base64')] },
  });
  const server = createApp(db, { rephrase: null, voice: createVoice({ apiKey: 'k', fetch: sarvam.fetch }) }).listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(async () => { await server[Symbol.asyncDispose](); db.close(); });
  const base = `http://127.0.0.1:${server.address().port}`;
  const stt = (body, type = 'audio/wav') => fetch(`${base}/api/stt`, { method: 'POST', headers: { 'content-type': type, 'x-speech-lang': 'hi-IN' }, body });

  assert.equal((await (await fetch(`${base}/api/meta`)).json()).voice.cloud, true);
  const ok = await stt(wav(1.2));
  assert.equal(ok.status, 200);
  assert.equal((await ok.json()).text, 'Pooja ko kal doodh mat dena');
  assert.deepEqual(JSON.parse(sarvam.calls[0].init.body.get('keyterms'))[0], 'Pooja Singh');
  assert.equal((await stt(Buffer.from('not audio at all, just text'))).status, 400);
  assert.equal((await stt(wav(0.1))).status, 400);
  assert.equal((await stt(wav(31))).status, 400);

  const tts = await fetch(`${base}/api/tts`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ text: 'Sahi hai?' }) });
  assert.equal(tts.headers.get('content-type'), 'audio/mpeg');
  assert.equal(Buffer.from(await tts.arrayBuffer()).toString(), 'ID3');

  // No key: the app says so, and the phone uses its own speech.
  const plain = createApp(db, { rephrase: null, voice: null }).listen(0, '127.0.0.1');
  await once(plain, 'listening');
  t.after(() => plain[Symbol.asyncDispose]());
  const p = `http://127.0.0.1:${plain.address().port}`;
  assert.equal((await (await fetch(`${p}/api/meta`)).json()).voice.cloud, false);
  const off = await fetch(`${p}/api/stt`, { method: 'POST', headers: { 'content-type': 'audio/wav' }, body: wav() });
  assert.equal(off.status, 503);
  assert.equal((await off.json()).fallback, true);
  assert.equal((await fetch(`${p}/api/tts`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: '{"text":"x"}' })).status, 204);
});

test('the app\'s own voice heard back is not an instruction; the person talking over it is', async () => {
  const { isEcho } = await import('../server/voice.js');
  const { normalise } = await import('../server/parser.js');
  const words = (t) => normalise(t).sk;
  const saying = 'Ramesh Kumar se 500 rupaye cash mila, 28 November ko. Sahi hai?';
  assert.equal(isEcho('रमेश कुमार से 500 रुपये कैश मिला 28 नवंबर को', saying, words), true);
  assert.equal(isEcho('Ramesh Kumar se 500 rupaye cash mila', saying, words), true);
  assert.equal(isEcho('haan sahi hai', saying, words), false);
  assert.equal(isEcho('nahi Ramesh ne 600 UPI diye the', saying, words), false);
  assert.equal(isEcho('Suresh ko kal doodh mat dena', saying, words), false);
});
