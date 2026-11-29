/**
 * Call sounds, synthesized with the Web Audio API so the repo ships no
 * audio files. Every loop returns a stop function that the call engine
 * calls on hang-up, reject, or cleanup, so nothing keeps ringing after
 * the call screen is gone.
 */

type RingKind = "outgoing" | "incoming";

let context: AudioContext | null = null;

function audioContext(): AudioContext | null {
  const Ctor =
    window.AudioContext ??
    (window as unknown as { webkitAudioContext?: typeof AudioContext })
      .webkitAudioContext;
  if (!Ctor) {
    return null;
  }
  if (!context) {
    context = new Ctor();
  }
  if (context.state === "suspended") {
    // The click that started (or answered) the call counts as the gesture
    // browsers require before audio may play.
    void context.resume().catch(() => {});
  }
  return context;
}

function beep(
  ctx: AudioContext,
  frequency: number,
  offset: number,
  duration: number,
  volume = 0.12,
  type: OscillatorType = "sine",
): void {
  const start = ctx.currentTime + offset;
  const oscillator = ctx.createOscillator();
  const gain = ctx.createGain();
  oscillator.type = type;
  oscillator.frequency.value = frequency;
  gain.gain.setValueAtTime(0, start);
  gain.gain.linearRampToValueAtTime(volume, start + 0.02);
  gain.gain.setValueAtTime(volume, start + duration - 0.04);
  gain.gain.linearRampToValueAtTime(0, start + duration);
  oscillator.connect(gain);
  gain.connect(ctx.destination);
  oscillator.start(start);
  oscillator.stop(start + duration + 0.02);
}

/**
 * Ring loop for both sides of a ringing call: a long tone for the caller
 * (ringback) and a two-note chime for the callee (ringtone).
 */
export function playRing(kind: RingKind): () => void {
  const ctx = audioContext();
  if (!ctx) {
    return () => {};
  }

  let stopped = false;
  let timer = 0;

  const cycle = () => {
    if (stopped) {
      return;
    }
    if (ctx.state === "suspended") {
      // Nothing scheduled while frozen: pending tones would all fire at
      // once when the context resumes. Try again on the next cycle.
      void ctx.resume().catch(() => {});
    } else if (kind === "outgoing") {
      beep(ctx, 440, 0, 1.4, 0.1);
    } else {
      beep(ctx, 740, 0, 0.18, 0.1, "triangle");
      beep(ctx, 988, 0.2, 0.18, 0.1, "triangle");
      beep(ctx, 740, 0.45, 0.18, 0.1, "triangle");
      beep(ctx, 988, 0.65, 0.18, 0.1, "triangle");
    }
    timer = window.setTimeout(cycle, kind === "outgoing" ? 4000 : 2600);
  };
  cycle();

  return () => {
    stopped = true;
    window.clearTimeout(timer);
  };
}

/** Short rising two-note chime when the call connects. */
export function playConnect(): void {
  const ctx = audioContext();
  if (!ctx || ctx.state !== "running") {
    return;
  }
  beep(ctx, 523, 0, 0.12, 0.12, "triangle");
  beep(ctx, 784, 0.12, 0.18, 0.12, "triangle");
}

/** Falling two-note tone when the call ends or is declined. */
export function playCallEnd(): void {
  const ctx = audioContext();
  if (!ctx || ctx.state !== "running") {
    return;
  }
  beep(ctx, 660, 0, 0.14, 0.1, "sine");
  beep(ctx, 440, 0.14, 0.3, 0.1, "sine");
}
