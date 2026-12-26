/**
 * Pre-allocated diagnostic frame snapshot and informational pitch-to-note utilities.
 * All data originates directly from the real-time DSP pipeline.
 */

export const MAX_DIAG_PEAKS = 96;

export interface DiagnosticPeak {
  freq: number;
  db: number;
}

export interface DiagnosticsSnapshot {
  frameIndex: number;
  sampleRate: number;
  fftSize: number;
  hopSize: number;

  // Pitch & Voicing
  f0: number;
  noteLabel: string;
  noteCents: number;
  pitchConfidence: number;
  voicingConfidence: number;
  isVoiced: boolean;
  octaveAmbiguity: boolean;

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

  // Real-Time Performance & Metering
  latencySamples: number;
  latencyMs: number;
  frameProcessTimeMs: number;
  cpuLoadRatio: number;
  overload: boolean;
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
 * Strictly for display — pitch is NEVER quantized in DSP.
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
    overload: false,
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
