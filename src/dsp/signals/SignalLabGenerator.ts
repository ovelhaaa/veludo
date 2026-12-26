/**
 * Signal Lab — Deterministic internal test signal generator for objective DSP validation.
 * Pure TypeScript, zero browser dependencies, reproducible PRNG.
 */

export type SignalPresetType =
  | 'pure_harmonic'
  | 'interleaved'
  | 'period_doubling'
  | 'period_tripling'
  | 'amplitude_mod'
  | 'frequency_mod'
  | 'vibrato'
  | 'white_noise'
  | 'pink_noise'
  | 'harmonic_noise'
  | 'rapid_transition'
  | 'formant_vowel';

export type SpectralEnvelopeType =
  | 'vocal_slope'
  | 'flat'
  | 'formant_a'
  | 'formant_e'
  | 'formant_i';

export interface SignalLabConfig {
  type: SignalPresetType;
  sampleRate: number;
  durationSec: number;
  f0: number; // Fundamental frequency in Hz (65..1500)
  subHarmonicLevel: number; // 0..1 relative amplitude of sub-harmonic / modulation component
  noiseAmount: number; // 0..1 relative broadband noise amplitude
  vibratoDepthCents: number; // 0..150 cents peak deviation
  vibratoRateHz: number; // 1..10 Hz
  spectralEnvelope: SpectralEnvelopeType;
  amplitude?: number; // Peak normalization target (default 0.7)
  seed?: number;
}

export const DEFAULT_SIGNAL_LAB_CONFIG: SignalLabConfig = {
  type: 'period_tripling',
  sampleRate: 48000,
  durationSec: 4.0,
  f0: 220,
  subHarmonicLevel: 0.45,
  noiseAmount: 0.08,
  vibratoDepthCents: 35,
  vibratoRateHz: 5.4,
  spectralEnvelope: 'formant_a',
  amplitude: 0.7,
  seed: 1337,
};

export interface SignalPresetInfo {
  id: SignalPresetType;
  label: string;
  description: string;
  expectedVoiced: boolean;
  hasSubHarmonics: boolean;
}

export const SIGNAL_PRESET_CATALOG: SignalPresetInfo[] = [
  {
    id: 'pure_harmonic',
    label: 'Pure Harmonic Series',
    description: 'Clean integer multiples m·f0 with zero sub-harmonics (control baseline).',
    expectedVoiced: true,
    hasSubHarmonics: false,
  },
  {
    id: 'interleaved',
    label: 'Interleaved Sub-Harmonics',
    description: 'Harmonic series with mid-spaced (m + 0.5)·f0 components.',
    expectedVoiced: true,
    hasSubHarmonics: true,
  },
  {
    id: 'period_doubling',
    label: 'Period Doubling (f0/2)',
    description: 'Diplophonic vocal fold doubling introducing f0/2 sub-harmonic lattice.',
    expectedVoiced: true,
    hasSubHarmonics: true,
  },
  {
    id: 'period_tripling',
    label: 'Period Tripling (f0/3)',
    description: 'Fabig & Janer Fig. 1 reference case with commensurable f0/3 sub-harmonics.',
    expectedVoiced: true,
    hasSubHarmonics: true,
  },
  {
    id: 'amplitude_mod',
    label: 'Amplitude Modulation (AM)',
    description: 'Glottal amplitude modulation at f0/2 generating sub-harmonic sidebands.',
    expectedVoiced: true,
    hasSubHarmonics: true,
  },
  {
    id: 'frequency_mod',
    label: 'Frequency Modulation (FM)',
    description: 'Rough glottal FM jitter generating dense inter-harmonic sidebands.',
    expectedVoiced: true,
    hasSubHarmonics: true,
  },
  {
    id: 'vibrato',
    label: 'Sung Vibrato',
    description: 'Periodic pitch vibrato testing harmonic tracking without false roughness.',
    expectedVoiced: true,
    hasSubHarmonics: false,
  },
  {
    id: 'white_noise',
    label: 'White Noise',
    description: 'Broadband unvoiced stochastic noise (must stay unvoiced and transparent).',
    expectedVoiced: false,
    hasSubHarmonics: false,
  },
  {
    id: 'pink_noise',
    label: 'Pink Noise (1/f)',
    description: '1/f breath-like spectrum testing residual preservation and voicing gate.',
    expectedVoiced: false,
    hasSubHarmonics: false,
  },
  {
    id: 'harmonic_noise',
    label: 'Harmonic + Breath Noise',
    description: 'Clean harmonic series mixed with pink breath noise for residual tests.',
    expectedVoiced: true,
    hasSubHarmonics: false,
  },
  {
    id: 'rapid_transition',
    label: 'Rapid Pitch Transitions',
    description: 'Step and glide pitch shifts (f0 -> 1.5·f0 -> 0.8·f0) testing tracker agility.',
    expectedVoiced: true,
    hasSubHarmonics: true,
  },
  {
    id: 'formant_vowel',
    label: 'Formant Vowel + Roughness Phrase',
    description: 'Synthetic sung phrase with transient attack, clean section, and rough vowel.',
    expectedVoiced: true,
    hasSubHarmonics: true,
  },
];

// Formant definitions [freqHz, bandwidthHz, gainLinear]
const FORMANT_MAP: Record<
  'formant_a' | 'formant_e' | 'formant_i',
  Array<[number, number, number]>
> = {
  formant_a: [
    [730, 90, 1.0],
    [1090, 110, 0.7],
    [2440, 170, 0.35],
    [3400, 220, 0.15],
  ],
  formant_e: [
    [530, 80, 1.0],
    [1840, 120, 0.75],
    [2480, 170, 0.45],
    [3500, 240, 0.18],
  ],
  formant_i: [
    [270, 65, 1.0],
    [2290, 115, 0.65],
    [3010, 170, 0.38],
    [3700, 240, 0.15],
  ],
};

function evaluateSpectralEnvelope(freqHz: number, env: SpectralEnvelopeType): number {
  if (freqHz <= 20.0) return 0.0;
  if (env === 'flat') {
    // Mild rolloff above 5 kHz to avoid aliasing
    return 1.0 / (1.0 + Math.pow(freqHz / 5000.0, 2));
  }
  if (env === 'vocal_slope') {
    // Classic -12 dB/oct glottal excitation slope
    return 1.0 / Math.pow(Math.max(1.0, freqHz / 150.0), 1.05);
  }
  const formants = FORMANT_MAP[env];
  let response = 0.06; // Base floor so non-formant harmonics are still present
  for (let i = 0; i < formants.length; i++) {
    const [fc, bw, gain] = formants[i];
    const diff = (freqHz - fc) / bw;
    response += gain / (1.0 + diff * diff);
  }
  // Combine vocal excitation slope with vocal tract formants
  const glottalSlope = 1.0 / Math.pow(Math.max(1.0, freqHz / 200.0), 0.75);
  return response * glottalSlope;
}

/**
 * Deterministic Xorshift32 PRNG returning values in [-1, 1].
 */
class SeededNoise {
  private state: number;
  private b0 = 0;
  private b1 = 0;
  private b2 = 0;
  private b3 = 0;
  private b4 = 0;
  private b5 = 0;
  private b6 = 0;

  constructor(seed: number) {
    this.state = seed >>> 0 || 2463534242;
  }

  public nextWhite(): number {
    let x = this.state;
    x ^= x << 13;
    x ^= x >>> 17;
    x ^= x << 5;
    this.state = x >>> 0;
    return (this.state / 2147483647.5) - 1.0;
  }

  // Paul Kellet pink noise filter
  public nextPink(): number {
    const white = this.nextWhite();
    this.b0 = 0.99886 * this.b0 + white * 0.0555179;
    this.b1 = 0.99332 * this.b1 + white * 0.0750759;
    this.b2 = 0.96900 * this.b2 + white * 0.1538520;
    this.b3 = 0.86650 * this.b3 + white * 0.3104856;
    this.b4 = 0.55000 * this.b4 + white * 0.5329522;
    this.b5 = -0.7616 * this.b5 - white * 0.0168980;
    const pink =
      this.b0 + this.b1 + this.b2 + this.b3 + this.b4 + this.b5 + this.b6 + white * 0.5362;
    this.b6 = white * 0.115926;
    return pink * 0.14;
  }
}

export interface GeneratedSignalResult {
  samples: Float32Array;
  sampleRate: number;
  config: SignalLabConfig;
  referenceF0Hz: number;
}

/**
 * Generates a mono Float32Array test signal matching `config`.
 */
export function generateSignal(config: SignalLabConfig): GeneratedSignalResult {
  const sr = config.sampleRate;
  const totalSamples = Math.max(128, Math.round(config.durationSec * sr));
  const out = new Float32Array(totalSamples);
  const prng = new SeededNoise(config.seed ?? 1337);

  const f0Base = Math.max(65.0, Math.min(1500.0, config.f0));
  const subLevel = Math.max(0.0, Math.min(1.0, config.subHarmonicLevel));
  const noiseLevel = Math.max(0.0, Math.min(1.0, config.noiseAmount));
  const vibDepthCents = Math.max(0.0, Math.min(200.0, config.vibratoDepthCents));
  const vibRateHz = Math.max(0.5, Math.min(12.0, config.vibratoRateHz));
  const targetPeak = config.amplitude ?? 0.7;

  if (config.type === 'white_noise') {
    for (let n = 0; n < totalSamples; n++) {
      out[n] = prng.nextWhite() * targetPeak * 0.5;
    }
    return { samples: out, sampleRate: sr, config, referenceF0Hz: 0 };
  }

  if (config.type === 'pink_noise') {
    for (let n = 0; n < totalSamples; n++) {
      out[n] = prng.nextPink() * targetPeak;
    }
    return { samples: out, sampleRate: sr, config, referenceF0Hz: 0 };
  }

  const maxHarmFreq = Math.min(sr * 0.44, 7500.0);
  const maxHarmonics = Math.min(24, Math.floor(maxHarmFreq / f0Base));
  const twoPiOverSr = (2.0 * Math.PI) / sr;

  // Precompute harmonic and sub-harmonic weights from selected spectral envelope
  const harmWeights = new Float64Array(maxHarmonics + 1);
  for (let m = 1; m <= maxHarmonics; m++) {
    harmWeights[m] = evaluateSpectralEnvelope(m * f0Base, config.spectralEnvelope);
  }

  let phaseMain = 0.0;
  let phaseSub2 = 0.0;
  let phaseSub3 = 0.0;

  for (let n = 0; n < totalSamples; n++) {
    const t = n / sr;
    let instF0 = f0Base;
    let localSubScale = subLevel;
    let localAmpEnv = 1.0;

    // Gentle 15 ms fade-in / fade-out to avoid click artifacts at buffer edges
    const fadeSamples = Math.min(Math.floor(sr * 0.015), totalSamples >>> 3);
    if (n < fadeSamples) {
      localAmpEnv = n / fadeSamples;
    } else if (n > totalSamples - fadeSamples) {
      localAmpEnv = (totalSamples - n) / fadeSamples;
    }

    if (config.type === 'vibrato') {
      const semi = (vibDepthCents / 100.0) * Math.sin(2.0 * Math.PI * vibRateHz * t);
      instF0 = f0Base * Math.pow(2.0, semi / 12.0);
    } else if (config.type === 'frequency_mod') {
      // Rough vocal fold FM modulation at f0/2 + subtle aperiodic jitter
      const fmDev = 0.16 * subLevel;
      instF0 =
        f0Base *
        (1.0 + fmDev * Math.sin(phaseSub2) + 0.04 * subLevel * Math.sin(phaseSub3 * 1.07));
    } else if (config.type === 'rapid_transition') {
      const frac = n / totalSamples;
      if (frac < 0.25) {
        instF0 = f0Base;
      } else if (frac < 0.40) {
        // Rapid upward glide to a fifth above (1.5 * f0)
        const u = (frac - 0.25) / 0.15;
        instF0 = f0Base * (1.0 + 0.5 * u);
      } else if (frac < 0.65) {
        instF0 = f0Base * 1.5;
      } else if (frac < 0.72) {
        // Step down to 0.8 * f0
        instF0 = Math.max(70.0, f0Base * 0.8);
      } else {
        instF0 = Math.max(70.0, f0Base * 0.8);
      }
    } else if (config.type === 'formant_vowel') {
      // Synthetic expressive phrase:
      // 0..0.04s: short plosive/consonant burst transient
      // 0.04..1.2s: clean voiced vowel (low roughness)
      // 1.2..2.8s: rough growl/hoarse section (f0/3 sub-harmonics swelling in & out)
      // 2.8..end: clean sweet release with vibrato
      const frac = n / totalSamples;
      const vib =
        (vibDepthCents / 100.0) *
        0.5 *
        Math.sin(2.0 * Math.PI * vibRateHz * t) *
        (frac > 0.15 ? 1.0 : 0.0);
      instF0 = f0Base * Math.pow(2.0, vib / 12.0);

      if (t < 0.035) {
        // Consonant burst transient
        const env = Math.sin((Math.PI * t) / 0.035);
        out[n] = prng.nextWhite() * env * 0.55;
        phaseMain += twoPiOverSr * instF0;
        phaseSub2 += twoPiOverSr * instF0 * 0.5;
        phaseSub3 += twoPiOverSr * instF0 / 3.0;
        continue;
      } else if (frac < 0.30) {
        localSubScale = 0.0;
      } else if (frac < 0.72) {
        const u = (frac - 0.30) / 0.42;
        // Smooth swell of roughness across middle vowel
        localSubScale = subLevel * Math.sin(Math.PI * u);
      } else {
        localSubScale = 0.0;
      }
    }

    phaseMain += twoPiOverSr * instF0;
    phaseSub2 += twoPiOverSr * instF0 * 0.5;
    phaseSub3 += twoPiOverSr * (instF0 / 3.0);

    // 1. Primary harmonic series
    let sample = 0.0;
    for (let m = 1; m <= maxHarmonics; m++) {
      if (m * instF0 >= sr * 0.46) break;
      sample += harmWeights[m] * Math.sin(m * phaseMain);
    }

    // 2. Sub-harmonic / roughness components depending on preset
    if (config.type === 'interleaved' || config.type === 'period_doubling') {
      // Odd multiples of f0/2: (0.5, 1.5, 2.5, 3.5 ...) * f0
      for (let m = 1; m <= maxHarmonics; m++) {
        const subFreq = (m - 0.5) * instF0;
        if (subFreq >= sr * 0.46) break;
        const w = evaluateSpectralEnvelope(subFreq, config.spectralEnvelope);
        sample += localSubScale * w * Math.sin((2 * m - 1) * phaseSub2);
      }
    } else if (
      config.type === 'period_tripling' ||
      config.type === 'formant_vowel' ||
      config.type === 'rapid_transition'
    ) {
      // Commensurable f0/3 sub-harmonics excluding integer multiples of 3 (Fabig & Janer Fig. 1b)
      if (localSubScale > 1e-4) {
        const maxSubOrder = Math.min(36, maxHarmonics * 3);
        for (let k = 1; k <= maxSubOrder; k++) {
          if (k % 3 === 0) continue; // Integer harmonics already synthesized above
          const subFreq = (k / 3.0) * instF0;
          if (subFreq >= sr * 0.46) break;
          const w = evaluateSpectralEnvelope(subFreq, config.spectralEnvelope);
          sample += localSubScale * 0.72 * w * Math.sin(k * phaseSub3);
        }
      }
    } else if (config.type === 'amplitude_mod') {
      // Multiplicative AM at f0/2 produces sub-harmonic sidebands at (m +/- 0.5)*f0
      const modDepth = Math.min(0.95, subLevel * 0.9);
      sample *= 1.0 + modDepth * Math.sin(phaseSub2);
    }

    // 3. Additive breath/noise floor (for harmonic_noise or user noiseAmount > 0)
    const effectiveNoise =
      config.type === 'harmonic_noise'
        ? Math.max(0.12, noiseLevel)
        : config.type === 'pure_harmonic'
        ? 0.0
        : noiseLevel;
    if (effectiveNoise > 1e-4) {
      sample += prng.nextPink() * effectiveNoise * 1.4;
    }

    out[n] = sample * localAmpEnv;
  }

  // Normalize to targetPeak cleanly
  let maxAbs = 0.0;
  for (let n = 0; n < totalSamples; n++) {
    const a = Math.abs(out[n]);
    if (a > maxAbs) maxAbs = a;
  }
  if (maxAbs > 1e-6) {
    const scale = targetPeak / maxAbs;
    for (let n = 0; n < totalSamples; n++) {
      out[n] *= scale;
    }
  }

  return {
    samples: out,
    sampleRate: sr,
    config,
    referenceF0Hz: f0Base,
  };
}
