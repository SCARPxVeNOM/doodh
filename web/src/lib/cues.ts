import { audioContext } from './audio';

// Short sounds and a buzz, so a person whose eyes are on the milk knows what happened without looking:
// the mic is open, it was saved, or something went wrong. Made on the fly, no sound files.
export type Cue = 'listen' | 'heard' | 'saved' | 'error';

const NOTES: Record<Cue, { f: number; at: number; len: number }[]> = {
  listen: [{ f: 660, at: 0, len: 0.09 }, { f: 880, at: 0.09, len: 0.12 }], // rising: speak now
  heard: [{ f: 880, at: 0, len: 0.08 }, { f: 660, at: 0.08, len: 0.1 }], // falling: got it, thinking
  saved: [{ f: 784, at: 0, len: 0.1 }, { f: 988, at: 0.1, len: 0.1 }, { f: 1319, at: 0.2, len: 0.22 }], // bright chime
  error: [{ f: 220, at: 0, len: 0.16 }, { f: 196, at: 0.18, len: 0.24 }], // low, two steps down
};
const BUZZ: Record<Cue, number | number[]> = { listen: 25, heard: 15, saved: [30, 60, 30], error: [120, 80, 120] };

let muted = false;
export const setCuesMuted = (on: boolean) => { muted = on; };

export function cue(kind: Cue) {
  if (muted) return;
  try { navigator.vibrate?.(BUZZ[kind]); } catch { /* not on this phone */ }
  const c = audioContext();
  if (!c || c.state !== 'running') return;
  const t0 = c.currentTime + 0.01;
  const out = c.createGain();
  out.gain.value = kind === 'error' ? 0.22 : 0.16;
  out.connect(c.destination);
  for (const n of NOTES[kind]) {
    const o = c.createOscillator();
    const g = c.createGain();
    o.type = kind === 'error' ? 'triangle' : 'sine';
    o.frequency.value = n.f;
    // A soft start and end: no click.
    g.gain.setValueAtTime(0, t0 + n.at);
    g.gain.linearRampToValueAtTime(1, t0 + n.at + 0.012);
    g.gain.exponentialRampToValueAtTime(0.001, t0 + n.at + n.len);
    o.connect(g).connect(out);
    o.start(t0 + n.at);
    o.stop(t0 + n.at + n.len + 0.02);
  }
  setTimeout(() => out.disconnect(), 800);
}
