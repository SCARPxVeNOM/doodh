// Checks Sarvam speech with the key in .env: speaks a read-back, then transcribes a spoken sentence back.
// Run: npm run voice:check   (the key is never printed). Writes voice-check.mp3 so you can listen to the voice.
import { writeFileSync } from 'node:fs';
import { createVoice } from '../server/voice.js';

if (!process.env.SARVAM_API_KEY) {
  console.error('SARVAM_API_KEY is not set. Add it to .env (see .env.example).');
  process.exit(1);
}
const voice = createVoice();
const line = 'Ramesh Kumar se 500 rupaye cash mila, 28 November ko. Sahi hai?';
let started = Date.now();
const mp3 = await voice.speak(line);
if (!mp3) { console.error('Text-to-speech failed. See the warning above.'); process.exit(1); }
writeFileSync('voice-check.mp3', mp3);
console.log(`Voice (${voice.model.tts}, ${voice.model.speaker}): ${mp3.length} bytes in ${Date.now() - started} ms -> voice-check.mp3`);

// A spoken instruction, made as 16 kHz WAV by the same service, then heard back.
const say = 'पूजा ने पाँच सौ रुपये UPI से दिए';
const res = await fetch('https://api.sarvam.ai/text-to-speech', {
  method: 'POST', headers: { 'api-subscription-key': process.env.SARVAM_API_KEY, 'content-type': 'application/json' },
  body: JSON.stringify({ text: say, language_code: 'hi-IN', model: 'bulbul:v3', speaker: 'rahul', speech_sample_rate: 16000, output_audio_codec: 'wav' }),
});
const wav = Buffer.from((await res.json()).audios?.[0] || '', 'base64');
started = Date.now();
const heard = await voice.transcribe(wav, { lang: 'hi-IN', names: ['Pooja Singh', 'Ramesh Kumar'] });
console.log(`Speech-to-text (${voice.model.stt}): "${heard.text ?? heard.status}" in ${Date.now() - started} ms`);
