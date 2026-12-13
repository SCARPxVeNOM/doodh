import { audioContext } from './audio';

// Records one spoken instruction and prepares it for speech-to-text, the way the recogniser hears best:
//
//  1. The phone's own clean-up: echo cancellation (the app's voice is not heard back), noise
//     suppression and automatic gain, all asked of the microphone itself.
//  2. A high-pass filter at 90 Hz: fan, generator and traffic rumble carry no speech.
//  3. Voice activity detection on 20 ms frames, against a noise floor measured from the room and
//     kept up to date: recording starts with the first syllable (400 ms kept from before it, so the
//     start of a name is never cut) and ends after a pause of 0.8 s, long enough for
//     "paanch sau… pachaas". Clicks and coughs shorter than 250 ms are not taken as speech.
//     In a loud room (a hall, a market, a crowd) the room never goes quiet, so the end of an instruction
//     is the person's own voice dropping back to the room's chatter (or 8 dB under how loud they were
//     speaking), judged on a level smoothed over about 60 ms so one loud word nearby does not count. The person
//     holds the phone, so they are much louder than the crowd. A loud room also waits less (0.6 s) and
//     records at most 8 s (12 s in a quiet room).
//     Hold-to-talk (hold: true): nothing is detected at all. Every frame from the press is kept, and the
//     take ends only on stop() (the button let go) or at the time limit.
//  4. Silence trimmed at both ends, and the loudness of the voiced part brought to about -20 dBFS
//     without clipping: a quiet speaker and a loud one reach the recogniser alike.
//  5. Resampled to 16 kHz mono by the browser's own anti-aliased resampler, and written as 16-bit WAV,
//     the format the recogniser is trained on.

const FRAME_MS = 20;
const PREROLL_MS = 400;
const PAD_START_MS = 200;
const PAD_END_MS = 300;
const MIN_VOICED_MS = 250;
const TARGET_RMS = 0.1; // -20 dBFS
const MAX_GAIN = 10; // +20 dB at most: never turn room noise into "speech"
const OUT_RATE = 16000;
const WARM_FRAMES = 15; // 300 ms
const FLOOR_CAP = 0.03;
const NOISY_FLOOR = FLOOR_CAP * 0.8; // the room's noise at or near the cap: a crowd, not a quiet house
const NOISY_DROP = 0.4; // about -8 dB under the speaker's own level ends a sentence in a loud room
const NOISY_ROOM_OVER = 1.4; // ... or just above the room's own chatter, whichever is higher
const NOISY_CEILING = 0.6; // never higher than -4.5 dB under the speaker: their own quiet words are kept
const NOISY_SILENCE_MS = 600;
const NOISY_MAX_MS = 8000;
// Nothing said for this long after the mic opens: it closes, so a noisy hall does not keep it open.
export const NOTHING_SAID_MS = 5000;
// Listening again by itself after a reply: a shorter wait, so the mic is not left open.
export const AUTO_WAIT_MS = 3000;
// The longest one instruction may run (the recogniser takes up to 29 s, but nobody needs that).
export const MAX_TAKE_MS = 12_000;
// The pause that ends an instruction in a quiet room: long enough for "paanch sau… pachaas".
export const END_PAUSE_MS = 800;

// The last room the mic heard was loud. The app then does not open the mic by itself (speech.ts).
let noisy = false;
export const roomIsNoisy = () => noisy;

/** quiet: the voice reached the phone faintly (far from the mic); clipped: so loud it distorted. Both still sent. */
export interface Take { wav: Blob; seconds: number; voicedMs: number; quiet: boolean; clipped: boolean }
export interface RecordOptions {
  /** 0..1, about 50 times a second, for the level meter. */
  onLevel?: (level: number) => void;
  /** The first syllable was heard. */
  onSpeech?: () => void;
  /** The app's own voice is playing: only a clear, sustained voice counts, so it can be interrupted but never hears itself. */
  talkingBack?: () => boolean;
  /** Pause that ends the instruction. */
  silenceMs?: number;
  /** Give up if nothing is said for this long (counted once the app has stopped talking). */
  waitMs?: number;
  maxMs?: number;
  /** Hold-to-talk: keep everything until stop(), with no voice detection. */
  hold?: boolean;
}
export interface Recording { done: Promise<Take | null>; stop(): void; cancel(): void; echoCancelled: boolean }

export const canRecord = () => typeof window !== 'undefined' && window.isSecureContext
  && Boolean(navigator.mediaDevices?.getUserMedia) && typeof AudioWorkletNode !== 'undefined' && Boolean(audioContext());

// The microphone stays open between turns of one conversation (opening it again costs a few hundred ms
// and can clip the first word), and is closed after a short quiet spell.
let mic: MediaStream | null = null;
let closeTimer: ReturnType<typeof setTimeout> | undefined;
async function openMic(): Promise<MediaStream> {
  clearTimeout(closeTimer);
  if (mic && mic.getAudioTracks().some((t) => t.readyState === 'live')) return mic;
  mic = await navigator.mediaDevices.getUserMedia({
    audio: { channelCount: 1, echoCancellation: true, noiseSuppression: true, autoGainControl: true },
  });
  return mic;
}
function releaseMicSoon() {
  clearTimeout(closeTimer);
  closeTimer = setTimeout(() => { mic?.getTracks().forEach((t) => t.stop()); mic = null; }, 20_000);
}
if (typeof document !== 'undefined') {
  document.addEventListener('visibilitychange', () => {
    if (document.hidden && mic) { mic.getTracks().forEach((t) => t.stop()); mic = null; }
  });
}

// The worklet only copies samples out, in 20 ms frames, off the main thread's timing.
const WORKLET = `
class Tap extends AudioWorkletProcessor {
  constructor(o) { super(); this.n = o.processorOptions.frame; this.buf = new Float32Array(this.n); this.i = 0; }
  process(inputs) {
    const ch = inputs[0] && inputs[0][0];
    if (ch) for (let k = 0; k < ch.length; k++) {
      this.buf[this.i++] = ch[k];
      if (this.i === this.n) { this.port.postMessage(this.buf); this.buf = new Float32Array(this.n); this.i = 0; }
    }
    return true;
  }
}
registerProcessor('doodh-tap', Tap);`;
const loaded = new WeakSet<AudioContext>();
async function ensureWorklet(ctx: AudioContext) {
  if (loaded.has(ctx)) return;
  const url = URL.createObjectURL(new Blob([WORKLET], { type: 'application/javascript' }));
  try { await ctx.audioWorklet.addModule(url); loaded.add(ctx); } finally { URL.revokeObjectURL(url); }
}

const rmsOf = (f: Float32Array) => { let s = 0; for (let i = 0; i < f.length; i++) s += f[i] * f[i]; return Math.sqrt(s / f.length); };

export async function record(opts: RecordOptions = {}): Promise<Recording> {
  const { onLevel, onSpeech, talkingBack = () => false, silenceMs = END_PAUSE_MS, waitMs = NOTHING_SAID_MS, maxMs = MAX_TAKE_MS, hold = false } = opts;
  const ctx = audioContext()!;
  if (ctx.state !== 'running') await ctx.resume().catch(() => {});
  const stream = await openMic();
  await ensureWorklet(ctx);
  const rate = ctx.sampleRate;
  const frameLen = Math.round((rate * FRAME_MS) / 1000);
  const source = ctx.createMediaStreamSource(stream);
  const highpass = ctx.createBiquadFilter();
  highpass.type = 'highpass';
  highpass.frequency.value = 90;
  highpass.Q.value = Math.SQRT1_2;
  const tap = new AudioWorkletNode(ctx, 'doodh-tap', { numberOfInputs: 1, numberOfOutputs: 0, processorOptions: { frame: frameLen } });
  source.connect(highpass).connect(tap);
  const echoCancelled = stream.getAudioTracks()[0]?.getSettings?.().echoCancellation === true;

  const preroll: Float32Array[] = [];
  const kept: Float32Array[] = [];
  let floor = 0;
  let warm = 0; // frames used to learn the room's noise
  const warmLevels: number[] = [];
  let loudRun = 0;
  let quietMs = 0;
  let voicedMs = 0;
  let speaking = false;
  let heardAt = 0;
  let waitedMs = 0;
  let totalMs = 0;
  let voice = 0; // how loud this person speaks, from their voiced frames
  let room = 0; // the room's own level, not capped like the floor: a hall's chatter
  let smooth = 0;
  let loudRoom = false;
  let finished = false;
  let resolve!: (t: Take | null) => void;
  const done = new Promise<Take | null>((r) => { resolve = r; });

  const finish = async (keep: boolean) => {
    if (finished) return;
    finished = true;
    tap.port.onmessage = null;
    try { source.disconnect(); highpass.disconnect(); } catch { /* already */ }
    onLevel?.(0);
    releaseMicSoon();
    if (warm >= WARM_FRAMES) noisy = loudRoom;
    if (!keep || !speaking || voicedMs < MIN_VOICED_MS) { resolve(null); return; }
    try { resolve(await prepare(kept, rate, floor, voicedMs)); } catch { resolve(null); }
  };

  tap.port.onmessage = (e: MessageEvent<Float32Array>) => {
    if (finished) return;
    const frame = e.data;
    const level = rmsOf(frame);
    totalMs += FRAME_MS;
    onLevel?.(Math.min(1, Math.sqrt(level / 0.2)));
    // The room's noise: learned in the first 200 ms, then followed slowly up and quickly down.
    // The phone's noise suppression settles in the first 300 ms: those frames only teach the noise floor
    // (and are kept as lead-in), they never start a take. Capped, so someone who starts talking the
    // instant the mic opens does not become the "noise".
    // The median, not the minimum: the very first frames of a fresh microphone are often pure zeros.
    if (warm < WARM_FRAMES) {
      warmLevels.push(level);
      warm++;
      const sorted = [...warmLevels].sort((x, y) => x - y);
      floor = Math.min(sorted[sorted.length >> 1], FLOOR_CAP);
      room = sorted[sorted.length >> 1];
      loudRoom = room >= NOISY_FLOOR;
      preroll.push(frame);
      if (preroll.length > PREROLL_MS / FRAME_MS) preroll.shift();
      // Held down: the person is talking from the press, so the lead-in is the start of the take.
      if (hold && warm === WARM_FRAMES) { speaking = true; heardAt = 0; kept.push(...preroll); onSpeech?.(); }
      return;
    }
    if (!speaking || level < floor * 2) floor = level < floor ? 0.8 * floor + 0.2 * level : 0.995 * floor + 0.005 * level;
    if (!speaking) room = 0.98 * room + 0.02 * level;
    if (floor >= NOISY_FLOOR) loudRoom = true;
    smooth = 0.6 * smooth + 0.4 * level;
    floor = Math.min(floor, FLOOR_CAP);
    const back = talkingBack();
    const startAt = back ? Math.max(floor * 6, 0.05) : Math.max(floor * 3.2, 0.012);
    const keepAt = Math.max(floor * 2, 0.008);
    const needRun = back ? 15 : 4; // 300 ms over the app's own voice, 80 ms otherwise

    if (!speaking) {
      preroll.push(frame);
      if (preroll.length > PREROLL_MS / FRAME_MS) preroll.shift();
      loudRun = level > startAt ? loudRun + 1 : 0;
      if (loudRun >= needRun) {
        speaking = true;
        heardAt = totalMs;
        kept.push(...preroll);
        voicedMs = loudRun * FRAME_MS;
        onSpeech?.();
        return;
      }
      if (!back) waitedMs += FRAME_MS;
      if (waitedMs >= waitMs) finish(false);
      return;
    }
    kept.push(frame);
    if (hold) {
      if (level > keepAt) voicedMs += FRAME_MS;
      if (totalMs >= maxMs) finish(true);
      return;
    }
    // In a loud room the sentence ends when this person's voice drops, not when the room goes quiet.
    if (level > Math.max(keepAt, voice * 0.7)) voice = voice ? 0.92 * voice + 0.08 * level : level; // the speaker's own loud syllables
    const endAt = loudRoom && voice
      ? Math.max(keepAt, Math.min(Math.max(voice * NOISY_DROP, room * NOISY_ROOM_OVER), voice * NOISY_CEILING)) : keepAt;
    const pause = loudRoom ? Math.min(silenceMs, NOISY_SILENCE_MS) : silenceMs;
    if (!loudRoom) { if (level > endAt) { voicedMs += FRAME_MS; quietMs = 0; } else quietMs += FRAME_MS; }
    else if (smooth > endAt) {
      // A syllable lasts 80 ms or more; a shout or a laugh nearby for one or two frames does not reset the pause.
      voicedMs += FRAME_MS;
      if (++loudRun >= 4) quietMs = 0; else quietMs += FRAME_MS;
    } else { loudRun = 0; quietMs += FRAME_MS; }
    // A short burst (a cough, a door) followed by silence: not an instruction. Listen on.
    if (quietMs >= pause && voicedMs < MIN_VOICED_MS) {
      speaking = false; kept.length = 0; voicedMs = 0; quietMs = 0; loudRun = 0; voice = 0; waitedMs = totalMs - heardAt;
      return;
    }
    if (quietMs >= pause || totalMs >= (loudRoom ? Math.min(maxMs, NOISY_MAX_MS) : maxMs)) finish(true);
  };

  return { done, stop: () => finish(true), cancel: () => finish(false), echoCancelled };
}

// Trim, level and resample one take, then write it as WAV.
async function prepare(frames: Float32Array[], rate: number, floor: number, voicedMs: number): Promise<Take> {
  const frameLen = frames[0].length;
  const levels = frames.map(rmsOf);
  // Speech, for trimming and loudness: frames well above the noise AND within about 18 dB of the
  // voice's loud parts, so a noisy room's hiss before and after is not taken for words.
  const loud = [...levels].sort((a, b) => a - b)[Math.floor(levels.length * 0.9)] || 0;
  const keepAt = Math.max(floor * 2, 0.008, loud * 0.12);
  let first = levels.findIndex((l) => l > keepAt);
  let last = levels.length - 1 - [...levels].reverse().findIndex((l) => l > keepAt);
  if (first < 0) { first = 0; last = levels.length - 1; }
  first = Math.max(0, first - PAD_START_MS / FRAME_MS);
  last = Math.min(levels.length - 1, last + PAD_END_MS / FRAME_MS);
  const used = frames.slice(first, last + 1);
  const pcm = new Float32Array(used.length * frameLen);
  used.forEach((f, i) => pcm.set(f, i * frameLen));

  // Loudness from the voiced frames only, so the pauses do not pull it down.
  let sum = 0;
  let n = 0;
  let peak = 0;
  used.forEach((f, i) => {
    if (levels[first + i] > keepAt) { for (let k = 0; k < f.length; k++) sum += f[k] * f[k]; n += f.length; }
  });
  for (let i = 0; i < pcm.length; i++) peak = Math.max(peak, Math.abs(pcm[i]));
  const voicedRms = n ? Math.sqrt(sum / n) : TARGET_RMS;
  let hot = 0;
  for (let i = 0; i < pcm.length; i++) if (Math.abs(pcm[i]) > 0.98) hot++;
  // Far from the mic shows less as low level (the phone's gain makes up for it) than as a voice barely above
  // the room's noise: under about 12 dB, the recogniser struggles.
  const quiet = voicedRms < 0.012 || voicedRms < Math.max(floor, 1e-4) * 4;
  const clipped = hot > pcm.length * 0.002;
  const gain = Math.min(TARGET_RMS / Math.max(voicedRms, 1e-4), MAX_GAIN, 0.97 / Math.max(peak, 1e-4));
  for (let i = 0; i < pcm.length; i++) pcm[i] *= gain;

  const out = await resample(pcm, rate, OUT_RATE);
  return { wav: toWav(out, OUT_RATE), seconds: out.length / OUT_RATE, voicedMs, quiet, clipped };
}

async function resample(pcm: Float32Array, from: number, to: number): Promise<Float32Array> {
  if (from === to) return pcm;
  const length = Math.max(1, Math.ceil((pcm.length * to) / from));
  const offline = new OfflineAudioContext(1, length, to);
  const buf = offline.createBuffer(1, pcm.length, from);
  buf.getChannelData(0).set(pcm);
  const src = offline.createBufferSource();
  src.buffer = buf;
  src.connect(offline.destination);
  src.start();
  return (await offline.startRendering()).getChannelData(0);
}

export function toWav(samples: Float32Array, rate: number): Blob {
  const view = new DataView(new ArrayBuffer(44 + samples.length * 2));
  const text = (at: number, s: string) => { for (let i = 0; i < s.length; i++) view.setUint8(at + i, s.charCodeAt(i)); };
  text(0, 'RIFF'); view.setUint32(4, 36 + samples.length * 2, true); text(8, 'WAVE'); text(12, 'fmt ');
  view.setUint32(16, 16, true); view.setUint16(20, 1, true); view.setUint16(22, 1, true); view.setUint32(24, rate, true);
  view.setUint32(28, rate * 2, true); view.setUint16(32, 2, true); view.setUint16(34, 16, true); text(36, 'data');
  view.setUint32(40, samples.length * 2, true);
  for (let i = 0; i < samples.length; i++) {
    const s = Math.max(-1, Math.min(1, samples[i]));
    view.setInt16(44 + i * 2, s < 0 ? s * 0x8000 : s * 0x7fff, true);
  }
  return new Blob([view], { type: 'audio/wav' });
}
