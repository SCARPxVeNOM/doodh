// One audio context for the whole app: the recorder, the spoken read-back and the sound cues.
// Phones only let a page make sound after a tap, so the first tap on the mic unlocks it, and it stays unlocked.

type Ctor = typeof AudioContext;
const Ctx: Ctor | undefined = typeof window !== 'undefined'
  ? (window.AudioContext || (window as unknown as { webkitAudioContext?: Ctor }).webkitAudioContext)
  : undefined;

let ctx: AudioContext | null = null;

export const hasAudio = () => Boolean(Ctx);

export function audioContext(): AudioContext | null {
  if (!Ctx) return null;
  if (!ctx || ctx.state === 'closed') ctx = new Ctx({ latencyHint: 'interactive' });
  return ctx;
}

// Call from a tap. Resuming outside a tap is refused on iPhone, so this is best-effort elsewhere.
export function unlockAudio() {
  const c = audioContext();
  if (c && c.state !== 'running') c.resume().catch(() => {});
}

if (typeof window !== 'undefined') {
  const once = () => unlockAudio();
  window.addEventListener('pointerdown', once, { passive: true });
  window.addEventListener('keydown', once);
}
