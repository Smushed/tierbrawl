export type SoundKind = 'place' | 'lock' | 'unveil' | 'reveal' | 'chirp';

const SFX_STORAGE_KEY = 'tb_sfx_enabled';

let audioCtx: AudioContext | null = null;
const listeners = new Set<(enabled: boolean) => void>();

function prefersReducedMotion(): boolean {
  return (
    typeof window !== 'undefined' &&
    Boolean(window.matchMedia?.('(prefers-reduced-motion: reduce)').matches)
  );
}

export function isSoundEnabled(): boolean {
  if (typeof window === 'undefined') return false;
  try {
    return window.localStorage.getItem(SFX_STORAGE_KEY) !== '0';
  } catch {
    return true;
  }
}

export function setSoundEnabled(on: boolean): void {
  if (typeof window !== 'undefined') {
    try {
      window.localStorage.setItem(SFX_STORAGE_KEY, on ? '1' : '0');
    } catch {
      // Ignore storage quota or private mode failures
    }
  }
  for (const cb of listeners) {
    cb(on);
  }
}

export function subscribeSoundEnabled(cb: (enabled: boolean) => void): () => void {
  listeners.add(cb);
  return () => {
    listeners.delete(cb);
  };
}

function getAudioContext(): AudioContext | null {
  if (typeof window === 'undefined') return null;
  if (audioCtx) return audioCtx;
  const Ctor =
    window.AudioContext ??
    (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
  if (!Ctor) return null;
  try {
    audioCtx = new Ctor();
    return audioCtx;
  } catch {
    return null;
  }
}

function playTone(
  ctx: AudioContext,
  options: {
    type: OscillatorType;
    startFreq: number;
    endFreq?: number;
    startOffsetSec: number;
    durationSec: number;
    peakGain: number;
  }
): void {
  const now = ctx.currentTime + options.startOffsetSec;
  const osc = ctx.createOscillator();
  const gain = ctx.createGain();
  osc.type = options.type;
  osc.frequency.setValueAtTime(options.startFreq, now);
  if (options.endFreq !== undefined) {
    osc.frequency.exponentialRampToValueAtTime(options.endFreq, now + options.durationSec);
  }

  gain.gain.setValueAtTime(0.0001, now);
  gain.gain.linearRampToValueAtTime(options.peakGain, now + Math.min(0.012, options.durationSec * 0.25));
  gain.gain.exponentialRampToValueAtTime(0.0001, now + options.durationSec);

  osc.connect(gain);
  gain.connect(ctx.destination);
  osc.start(now);
  osc.stop(now + options.durationSec + 0.01);
}

export function playSound(kind: SoundKind): void {
  if (!isSoundEnabled() || prefersReducedMotion()) return;
  const ctx = getAudioContext();
  if (!ctx) return;

  try {
    if (ctx.state === 'suspended') {
      void ctx.resume().catch(() => {});
    }

    switch (kind) {
      case 'place':
        playTone(ctx, {
          type: 'triangle',
          startFreq: 260,
          endFreq: 390,
          startOffsetSec: 0,
          durationSec: 0.055,
          peakGain: 0.055,
        });
        break;
      case 'lock':
        playTone(ctx, {
          type: 'triangle',
          startFreq: 440,
          startOffsetSec: 0,
          durationSec: 0.065,
          peakGain: 0.065,
        });
        playTone(ctx, {
          type: 'triangle',
          startFreq: 660,
          startOffsetSec: 0.06,
          durationSec: 0.1,
          peakGain: 0.07,
        });
        break;
      case 'unveil':
        playTone(ctx, {
          type: 'sine',
          startFreq: 330,
          endFreq: 494,
          startOffsetSec: 0,
          durationSec: 0.11,
          peakGain: 0.06,
        });
        playTone(ctx, {
          type: 'triangle',
          startFreq: 659,
          startOffsetSec: 0.07,
          durationSec: 0.11,
          peakGain: 0.05,
        });
        break;
      case 'reveal':
        playTone(ctx, {
          type: 'triangle',
          startFreq: 523.25,
          startOffsetSec: 0,
          durationSec: 0.11,
          peakGain: 0.065,
        });
        playTone(ctx, {
          type: 'triangle',
          startFreq: 659.25,
          startOffsetSec: 0.065,
          durationSec: 0.12,
          peakGain: 0.065,
        });
        playTone(ctx, {
          type: 'sine',
          startFreq: 783.99,
          startOffsetSec: 0.13,
          durationSec: 0.14,
          peakGain: 0.07,
        });
        playTone(ctx, {
          type: 'sine',
          startFreq: 1046.5,
          startOffsetSec: 0.195,
          durationSec: 0.2,
          peakGain: 0.07,
        });
        break;
      case 'chirp':
        playTone(ctx, {
          type: 'sine',
          startFreq: 587.33,
          endFreq: 880,
          startOffsetSec: 0,
          durationSec: 0.075,
          peakGain: 0.055,
        });
        break;
    }
  } catch {
    // Fail silently if browser audio policy blocks playback
  }
}
