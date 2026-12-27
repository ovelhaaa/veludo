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
  | 'formant_vowel'
  // M1.1 Stress & Edge-Case Validation Presets
  | 'low_pitch_rough'
  | 'vibrato_rough'
  | 'missing_fundamental'
  | 'octave_jump'
  | 'voiced_unvoiced_alt'
  | 'ambiguous_subharmonics'
  | 'dual_monophonic_mix'
  | 'low_snr_vocal';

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
  f0: number; // Fundamental frequency in Hz (45..2200)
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
  // M1.1 Hardening & Stress Presets
  {
    id: 'low_pitch_rough',
    label: 'Low Bass + Sub-Harmonics',
    description: 'Low-register F0 (55–120 Hz) with period-doubling sub-harmonics testing FFT bounds.',
    expectedVoiced: true,
    hasSubHarmonics: true,
  },
  {
    id: 'vibrato_rough',
    label: 'Vibrato + Noise + Sub-Harmonics',
    description: 'Combined vibrato (10–150 cents), pink breath noise, and f0/3 sub-harmonics.',
    expectedVoiced: true,
    hasSubHarmonics: true,
  },
  {
    id: 'missing_fundamental',
    label: 'Missing Fundamental (Formant-Dominated)',
    description: 'Suppressed F0 fundamental with strong upper formant harmonics (m >= 2).',
    expectedVoiced: true,
    hasSubHarmonics: false,
  },
  {
    id: 'octave_jump',
    label: 'Octave Jump & Glissando Phrase',
    description: 'Legitimate upward octave jump, glissando, silence pause, and return note.',
    expectedVoiced: true,
    hasSubHarmonics: false,
  },
  {
    id: 'voiced_unvoiced_alt',
    label: 'Voiced / Unvoiced / Pause / Attack',
    description: 'Rapid alternations between voiced vowels, breath noise, silence pauses, and plosive attacks.',
    expectedVoiced: true,
    hasSubHarmonics: true,
  },
  {
    id: 'ambiguous_subharmonics',
    label: 'Ambiguous Extreme Roughness',
    description: 'Sub-harmonics with amplitude >= primary harmonics stressing F0 disambiguation.',
    expectedVoiced: true,
    hasSubHarmonics: true,
  },
  {
    id: 'dual_monophonic_mix',
    label: 'Dual Monophonic Mix (Stress)',
    description: 'Two simultaneous monophonic voices (f0 and 1.25·f0) testing polyphonic ambiguity limits.',
    expectedVoiced: true,
    hasSubHarmonics: false,
  },
  {
    id: 'low_snr_vocal',
    label: 'Low SNR Harmonic + Noise',
    description: 'Harmonic vocal signal buried in high broadband noise testing voicing/pitch robustness.',
    expectedVoiced: true,
    hasSubHarmonics: false,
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
 * Returns the exact deterministic ground-truth instantaneous F0 (Hz) at time `tSec`
 * for a given SignalLabConfig (0 Hz indicates unvoiced/pause/noise).
 */
export function getReferenceF0AtTime(config: SignalLabConfig, tSec: number): number {
  const f0Base = Math.max(45.0, Math.min(2200.0, config.f0));
  const dur = Math.max(1e-3, config.durationSec);
  const frac = Math.max(0.0, Math.min(1.0, tSec / dur));
  const vibDepthCents = Math.max(0.0, Math.min(200.0, config.vibratoDepthCents));
  const vibRateHz = Math.max(0.5, Math.min(12.0, config.vibratoRateHz));

  switch (config.type) {
    case 'white_noise':
    case 'pink_noise':
      return 0.0;
    case 'vibrato':
    case 'vibrato_rough': {
      const semi = (vibDepthCents / 100.0) * Math.sin(2.0 * Math.PI * vibRateHz * tSec);
      return f0Base * Math.pow(2.0, semi / 12.0);
    }
    case 'rapid_transition': {
      if (frac < 0.25) return f0Base;
      if (frac < 0.40) {
        const u = (frac - 0.25) / 0.15;
        return f0Base * (1.0 + 0.5 * u);
      }
      if (frac < 0.65) return f0Base * 1.5;
      return Math.max(70.0, f0Base * 0.8);
    }
    case 'formant_vowel': {
      if (tSec < 0.035) return 0.0;
      const vib =
        (vibDepthCents / 100.0) *
        0.5 *
        Math.sin(2.0 * Math.PI * vibRateHz * tSec) *
        (frac > 0.15 ? 1.0 : 0.0);
      return f0Base * Math.pow(2.0, vib / 12.0);
    }
    case 'octave_jump': {
      // 0.00..0.25: f0Base
      // 0.25..0.50: legitimate upward octave jump (2 * f0Base)
      // 0.50..0.60: unvoiced silence pause
      // 0.60..0.75: return to f0Base * 1.25 (major third)
      // 0.75..0.90: smooth glissando down to f0Base
      // 0.90..1.00: steady f0Base
      if (frac < 0.25) return f0Base;
      if (frac < 0.50) return Math.min(1800.0, f0Base * 2.0);
      if (frac < 0.60) return 0.0;
      if (frac < 0.75) return f0Base * 1.25;
      if (frac < 0.90) {
        const u = (frac - 0.75) / 0.15;
        return f0Base * (1.25 - 0.25 * u);
      }
      return f0Base;
    }
    case 'voiced_unvoiced_alt': {
      // Alternating segments across 8 equal slices:
      // 0: voiced f0, 1: unvoiced breath, 2: plosive + voiced f0,
      // 3: silence pause, 4: voiced 1.25*f0 (with roughness), 5: breath noise,
      // 6: silence pause, 7: voiced f0
      const seg = Math.min(7, Math.floor(frac * 8.0));
      if (seg === 0 || seg === 7) return f0Base;
      if (seg === 2) {
        const segLocal = frac * 8.0 - 2.0;
        return segLocal < 0.12 ? 0.0 : f0Base;
      }
      if (seg === 4) return f0Base * 1.25;
      return 0.0;
    }
    default:
      return f0Base;
  }
}

/**
 * Generates a mono Float32Array test signal matching `config`.
 */
export function generateSignal(config: SignalLabConfig): GeneratedSignalResult {
  const sr = config.sampleRate;
  const totalSamples = Math.max(128, Math.round(config.durationSec * sr));
  const out = new Float32Array(totalSamples);
  const prng = new SeededNoise(config.seed ?? 1337);

  // Preserve exact M1 clamping for original 12 presets when f0 >= 65 Hz,
  // while supporting bass fundamentals down to 45 Hz and soprano up to 2200 Hz.
  const f0Base = Math.max(45.0, Math.min(2200.0, config.f0));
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
  const maxHarmonics = Math.min(
    config.type === 'low_pitch_rough' ? 32 : 24,
    Math.floor(maxHarmFreq / f0Base)
  );
  const twoPiOverSr = (2.0 * Math.PI) / sr;

  // Precompute harmonic weights from selected spectral envelope
  const harmWeights = new Float64Array(maxHarmonics + 1);
  for (let m = 1; m <= maxHarmonics; m++) {
    harmWeights[m] = evaluateSpectralEnvelope(m * f0Base, config.spectralEnvelope);
  }
  if (config.type === 'missing_fundamental' && maxHarmonics >= 2) {
    // Suppress fundamental completely (0.0) and emphasize upper formants
    harmWeights[1] = 0.0;
  }

  let phaseMain = 0.0;
  let phaseSecondVoice = 0.0;
  let phaseSub2 = 0.0;
  let phaseSub3 = 0.0;

  for (let n = 0; n < totalSamples; n++) {
    const t = n / sr;
    const frac = n / totalSamples;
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

    if (config.type === 'vibrato' || config.type === 'vibrato_rough') {
      const semi = (vibDepthCents / 100.0) * Math.sin(2.0 * Math.PI * vibRateHz * t);
      instF0 = f0Base * Math.pow(2.0, semi / 12.0);
    } else if (config.type === 'frequency_mod') {
      // Rough vocal fold FM modulation at f0/2 + subtle aperiodic jitter
      const fmDev = 0.16 * subLevel;
      instF0 =
        f0Base *
        (1.0 + fmDev * Math.sin(phaseSub2) + 0.04 * subLevel * Math.sin(phaseSub3 * 1.07));
    } else if (config.type === 'rapid_transition') {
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
    } else if (config.type === 'octave_jump') {
      localSubScale = 0.0;
      if (frac < 0.25) {
        instF0 = f0Base;
      } else if (frac < 0.50) {
        instF0 = Math.min(1800.0, f0Base * 2.0);
      } else if (frac < 0.60) {
        // Silence pause
        out[n] = 0.0;
        continue;
      } else if (frac < 0.75) {
        instF0 = f0Base * 1.25;
      } else if (frac < 0.90) {
        const u = (frac - 0.75) / 0.15;
        instF0 = f0Base * (1.25 - 0.25 * u);
      } else {
        instF0 = f0Base;
      }
    } else if (config.type === 'voiced_unvoiced_alt') {
      const segPos = frac * 8.0;
      const seg = Math.min(7, Math.floor(segPos));
      const segLocal = segPos - seg;
      if (seg === 3 || seg === 6) {
        // Pure silence pause
        out[n] = 0.0;
        continue;
      }
      if (seg === 1 || seg === 5) {
        // Unvoiced breath noise segment
        const breathEnv = Math.sin(Math.PI * segLocal);
        out[n] = prng.nextPink() * 0.42 * breathEnv * localAmpEnv;
        continue;
      }
      if (seg === 2 && segLocal < 0.12) {
        // Percussive consonant attack
        const atkEnv = Math.sin((Math.PI * segLocal) / 0.12);
        out[n] = prng.nextWhite() * 0.65 * atkEnv * localAmpEnv;
        continue;
      }
      instF0 = seg === 4 ? f0Base * 1.25 : f0Base;
      localSubScale = seg === 4 ? Math.max(0.4, subLevel) : 0.0;
      // Short 5ms smoothing at voiced segment boundaries
      const edge = Math.min(segLocal, 1.0 - segLocal);
      if (edge < 0.04) {
        localAmpEnv *= edge / 0.04;
      }
    }

    phaseMain += twoPiOverSr * instF0;
    phaseSecondVoice += twoPiOverSr * (instF0 * 1.25);
    phaseSub2 += twoPiOverSr * instF0 * 0.5;
    phaseSub3 += twoPiOverSr * (instF0 / 3.0);

    // 1. Primary harmonic series
    let sample = 0.0;
    for (let m = 1; m <= maxHarmonics; m++) {
      if (m * instF0 >= sr * 0.46) break;
      sample += harmWeights[m] * Math.sin(m * phaseMain);
    }

    // Dual monophonic voice mix (major third above)
    if (config.type === 'dual_monophonic_mix') {
      for (let m = 1; m <= maxHarmonics; m++) {
        const f2 = m * instF0 * 1.25;
        if (f2 >= sr * 0.46) break;
        const w2 = evaluateSpectralEnvelope(f2, config.spectralEnvelope);
        sample += 0.85 * w2 * Math.sin(m * phaseSecondVoice);
      }
    }

    // 2. Sub-harmonic / roughness components depending on preset
    if (
      config.type === 'interleaved' ||
      config.type === 'period_doubling' ||
      config.type === 'low_pitch_rough'
    ) {
      // Odd multiples of f0/2: (0.5, 1.5, 2.5, 3.5 ...) * f0
      for (let m = 1; m <= maxHarmonics; m++) {
        const subFreq = (m - 0.5) * instF0;
        if (subFreq >= sr * 0.46) break;
        const w = evaluateSpectralEnvelope(subFreq, config.spectralEnvelope);
        sample += localSubScale * w * Math.sin((2 * m - 1) * phaseSub2);
      }
    } else if (config.type === 'ambiguous_subharmonics') {
      // Sub-harmonics equal to or slightly stronger than primary harmonics (1.05x)
      const extremeSub = Math.max(1.0, localSubScale * 1.25);
      for (let m = 1; m <= maxHarmonics; m++) {
        const subFreq = (m - 0.5) * instF0;
        if (subFreq >= sr * 0.46) break;
        const w = evaluateSpectralEnvelope(subFreq, config.spectralEnvelope);
        sample += extremeSub * w * Math.sin((2 * m - 1) * phaseSub2);
      }
    } else if (
      config.type === 'period_tripling' ||
      config.type === 'formant_vowel' ||
      config.type === 'rapid_transition' ||
      config.type === 'vibrato_rough' ||
      config.type === 'voiced_unvoiced_alt'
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

    // 3. Additive breath/noise floor (for harmonic_noise, low_snr_vocal, vibrato_rough, or noiseAmount > 0)
    const effectiveNoise =
      config.type === 'harmonic_noise'
        ? Math.max(0.12, noiseLevel)
        : config.type === 'low_snr_vocal'
        ? Math.max(0.55, noiseLevel)
        : config.type === 'vibrato_rough'
        ? Math.max(0.10, noiseLevel)
        : config.type === 'pure_harmonic' || config.type === 'missing_fundamental'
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
