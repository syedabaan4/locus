let sharedCtx: AudioContext | null = null;

function getAudioContext(): AudioContext | null {
  if (typeof window === "undefined") return null;
  if (!sharedCtx) {
    const AudioCtx = window.AudioContext || (window as unknown as { webkitAudioContext: typeof AudioContext }).webkitAudioContext;
    if (AudioCtx) {
      sharedCtx = new AudioCtx();
    }
  }
  if (sharedCtx && sharedCtx.state === "suspended") {
    void sharedCtx.resume();
  }
  return sharedCtx;
}

function playTone(
  ctx: AudioContext,
  freq: number,
  startOffset: number,
  duration: number,
  gainPeak: number,
) {
  const now = ctx.currentTime + startOffset;
  const osc = ctx.createOscillator();
  const harmonic = ctx.createOscillator();
  const gain = ctx.createGain();
  const harmGain = ctx.createGain();

  osc.type = "sine";
  osc.frequency.setValueAtTime(freq, now);

  harmonic.type = "triangle";
  harmonic.frequency.setValueAtTime(freq * 2, now);

  gain.gain.setValueAtTime(0.0001, now);
  gain.gain.exponentialRampToValueAtTime(Math.max(0.001, gainPeak), now + 0.025);
  gain.gain.exponentialRampToValueAtTime(0.0001, now + duration);

  harmGain.gain.setValueAtTime(0.0001, now);
  harmGain.gain.exponentialRampToValueAtTime(Math.max(0.0005, gainPeak * 0.16), now + 0.02);
  harmGain.gain.exponentialRampToValueAtTime(0.0001, now + duration * 0.6);

  osc.connect(gain);
  harmonic.connect(harmGain);
  harmGain.connect(gain);
  gain.connect(ctx.destination);

  osc.start(now);
  harmonic.start(now);
  osc.stop(now + duration + 0.05);
  harmonic.stop(now + duration + 0.05);
}

export function playChime(kind: string, volume = 0.65) {
  const ctx = getAudioContext();
  if (!ctx) return;
  const vol = Math.max(0.05, Math.min(1, volume)) * 0.28;

  if (kind === "start") {
    playTone(ctx, 523.25, 0, 0.28, vol * 0.55); // soft C5 marimba tap
    return;
  }

  if (kind === "break_done") {
    playTone(ctx, 587.33, 0, 0.55, vol * 0.8); // D5
    playTone(ctx, 783.99, 0.16, 0.75, vol * 0.75); // G5
    return;
  }

  if (kind === "reminder") {
    playTone(ctx, 698.46, 0, 0.34, vol * 0.72); // F5
    playTone(ctx, 880.0, 0.14, 0.52, vol * 0.68); // A5
    return;
  }

  // "focus_done" — gentle warm ascending triad (E5 -> G#5 -> B5)
  playTone(ctx, 659.25, 0, 0.7, vol);
  playTone(ctx, 830.61, 0.18, 0.8, vol * 0.88);
  playTone(ctx, 987.77, 0.36, 1.1, vol * 0.75);
}
