/**
 * Pre-allocated diagnostic frame snapshot and informational pitch-to-note utilities.
 *
 * M1.1 Hardening:
 * - Musical note string formatting (`freqToMusicalNote`) is strictly executed on the
 *   main/UI thread, never inside the real-time DSP hot path.
 * - Exposes effective vs supported pitch detection range and clamping warning.
 * - Distinguishes hop-level compute time, estimated software overload, and quantum-level
 *   deadline exceedances cleanly without conflating them with measured audio dropouts.
 */

export const MAX_DIAG_PEAKS = 96;

export type TelemetryMode = 'full' | 'scalar' | 'off';

export interface ModuleTimingsMs {
  peaks: number;
  pitch: number;
  voicing: number;
  classify: number;
  roughness: number;
  transient: number;
  adaptive: number;
  transform: number;
}

export interface DiagnosticsSnapshot {
  frameIndex: number;
  sampleRate: number;
  fftSize: number;
  hopSize: number;

  // Pitch & Voicing (noteLabel formatted on UI thread, not DSP hot path)
  f0: number;
  noteLabel: string;
  noteCents: number;
  pitchConfidence: number;
  voicingConfidence: number;
  isVoiced: boolean;
  octaveAmbiguity: boolean;

  // Pitch range transparency (M1.1 Section 5)
  pitchEffectiveMinHz: number;
  pitchEffectiveMaxHz: number;
  pitchSupportedMinHz: number;
  pitchRangeClamped: boolean;
  pitchNearBoundary: boolean;

  // Roughness & Energy breakdown
  subHarmonicity: number;
  shf: number;
  energySubHarmonicity: number;
  harmonicEnergy: number;
  subHarmonicEnergy: number;
  residualEnergy: number;
  excitationSlopeDbPerKhz: number;
  transientProbability: number;

  // Adaptive Controller
  requestedAmount: number;
  effectiveAlpha: number;

  // Real-Time Performance & Metering (explicitly separated software estimates vs deadlines)
  latencySamples: number;
  latencyMs: number;
  frameProcessTimeMs: number;
  cpuLoadRatio: number;
  estimatedOverload: boolean; // Hop compute > 85% of hop budget (software estimate)
  overload: boolean; // Alias preserved for backwards UI compatibility

  // Quantum-level timing (128-sample AudioWorklet deadline tracking)
  // `timingAvailable` is false when high-resolution clock is unavailable in AudioWorkletGlobalScope;
  // unavailable metrics are reported as NaN rather than masked as 0.
  timingAvailable: boolean;
  quantumBudgetMs: number;
  quantumDspMs: number;
  quantumTelemetryMs: number;
  quantumLastMs: number; // Total quantum time (DSP + telemetry emission)
  quantumMaxMs: number;
  quantumDeadlineExceededCount: number;
  quantumTotalCount: number;

  inputRmsDb: number;
  outputRmsDb: number;
  levelMatchGainDb: number;

  // Spectral arrays (length = numBins)
  numBins: number;
  originalMagDb: Float32Array;
  processedMagDb: Float32Array;
  deltaMagDb: Float32Array;
  spectralMask: Float32Array;

  // Classified peaks for Spectrum Analyzer overlay
  harmonicPeakCount: number;
  harmonicPeakFreqs: Float32Array;
  harmonicPeakDb: Float32Array;

  subHarmonicPeakCount: number;
  subHarmonicPeakFreqs: Float32Array;
  subHarmonicPeakDb: Float32Array;
}

const NOTE_NAMES = ['C', 'C#', 'D', 'D#', 'E', 'F', 'F#', 'G', 'G#', 'A', 'A#', 'B'];

/**
 * Informational conversion of F0 (Hz) to nearest 12-TET note name and cent offset.
 * Strictly for UI/main-thread display — NEVER called inside the audio thread hot path,
 * and pitch is NEVER quantized in DSP.
 */
export function freqToMusicalNote(freqHz: number): { label: string; cents: number } {
  if (!Number.isFinite(freqHz) || freqHz < 20.0 || freqHz > 10000.0) {
    return { label: '—', cents: 0 };
  }
  const midiFloat = 69.0 + 12.0 * Math.log2(freqHz / 440.0);
  const midiRound = Math.round(midiFloat);
  const cents = Math.round((midiFloat - midiRound) * 100.0);
  const noteIdx = ((midiRound % 12) + 12) % 12;
  const octave = Math.floor(midiRound / 12) - 1;
  return {
    label: `${NOTE_NAMES[noteIdx]}${octave}`,
    cents,
  };
}

export function createDiagnosticsSnapshot(
  fftSize: number,
  hopSize: number,
  sampleRate: number
): DiagnosticsSnapshot {
  const numBins = (fftSize >>> 1) + 1;
  const supportedMinHz = sampleRate / Math.max(32, Math.floor(fftSize * 0.62));
  return {
    frameIndex: 0,
    sampleRate,
    fftSize,
    hopSize,

    f0: 0,
    noteLabel: '—',
    noteCents: 0,
    pitchConfidence: 0,
    voicingConfidence: 0,
    isVoiced: false,
    octaveAmbiguity: false,

    pitchEffectiveMinHz: Math.max(65, supportedMinHz),
    pitchEffectiveMaxHz: 1500,
    pitchSupportedMinHz: supportedMinHz,
    pitchRangeClamped: 65 < supportedMinHz - 0.1,
    pitchNearBoundary: false,

    subHarmonicity: 0,
    shf: 0,
    energySubHarmonicity: 0,
    harmonicEnergy: 0,
    subHarmonicEnergy: 0,
    residualEnergy: 0,
    excitationSlopeDbPerKhz: 0,
    transientProbability: 0,

    requestedAmount: 0,
    effectiveAlpha: 0,

    latencySamples: fftSize,
    latencyMs: (fftSize / sampleRate) * 1000.0,
    frameProcessTimeMs: 0,
    cpuLoadRatio: 0,
    estimatedOverload: false,
    overload: false,

    timingAvailable: false,
    quantumBudgetMs: (128 / sampleRate) * 1000.0,
    quantumDspMs: Number.NaN,
    quantumTelemetryMs: Number.NaN,
    quantumLastMs: Number.NaN,
    quantumMaxMs: Number.NaN,
    quantumDeadlineExceededCount: 0,
    quantumTotalCount: 0,

    inputRmsDb: -96,
    outputRmsDb: -96,
    levelMatchGainDb: 0,

    numBins,
    originalMagDb: new Float32Array(numBins).fill(-120),
    processedMagDb: new Float32Array(numBins).fill(-120),
    deltaMagDb: new Float32Array(numBins).fill(-120),
    spectralMask: new Float32Array(numBins).fill(1),

    harmonicPeakCount: 0,
    harmonicPeakFreqs: new Float32Array(MAX_DIAG_PEAKS),
    harmonicPeakDb: new Float32Array(MAX_DIAG_PEAKS),

    subHarmonicPeakCount: 0,
    subHarmonicPeakFreqs: new Float32Array(MAX_DIAG_PEAKS),
    subHarmonicPeakDb: new Float32Array(MAX_DIAG_PEAKS),
  };
}

export function linearToDb(lin: number, floorDb: number = -96.0): number {
  if (!Number.isFinite(lin) || lin <= 1e-6) {
    return floorDb;
  }
  const db = 20.0 * Math.log10(lin);
  return db < floorDb ? floorDb : db;
}

export function dbToLinear(db: number): number {
  if (!Number.isFinite(db)) return 1.0;
  return Math.pow(10.0, db * 0.05);
}
