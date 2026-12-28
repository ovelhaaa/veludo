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
export const MAX_DIAG_HARM_PROT = 48;

export type TelemetryMode = 'full' | 'scalar' | 'off';

/**
 * Explicit clock quality classification (M2.2 Section 5.3).
 * High-resolution DSP cost is ONLY reported when `'high-res'` (`performance.now`) is available;
 * coarse wall-clock `Date.now()` is never presented as high-res DSP timing.
 */
export type TimingSource = 'high-res' | 'low-res' | 'unavailable';

export interface ModuleTimingsMs {
  peaks: number;
  pitch: number;
  voicing: number;
  classify: number;
  roughness: number;
  transient: number;
  adaptive: number;
  transform: number;
  // Mode C / C2 / Hybrid BC granular breakdown (0 when unused)
  cLattice: number;
  cTracker: number;
  cVibrato: number;
  cEvidence: number;
  cMask: number;
  cResolvability: number;
  c2Mask: number;
  hybridBC: number;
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

  // Mode C — Selective Sub-Harmonic Diagnostics (M2.2 Section 17)
  modeCRoughnessConf: number;
  modeCF02Conf: number;
  modeCF03Conf: number;
  modeCDominantHypothesis: number; // 0=none, 1=f0/2, 2=f0/3, 3=mixed, 4=isolated
  modeCCandidateCount: number;
  modeCApprovedCount: number;
  modeCRejectedCount: number;
  modeCTrajectoryCount: number;
  modeCVibratoProtectLevel: number;
  modeCVibratoDepthCents: number;
  modeCRemovedEnergyRatio: number;
  modeCAffectedBinsPct: number;
  modeCMeanAttenDb: number;
  modeCMaxAttenDb: number;

  // M2.3 Low-Register Spectral Resolvability, Mode C2 Dynamic Protection & Hybrid BC
  spectralResolvability: number;
  resolvabilityF02: number;
  resolvabilityF03: number;
  lowResWarning: boolean;
  c2HarmonicCollisionBins: number;
  c2MaxHarmonicResidualAttenDb: number;
  c2ObsoleteNotchBins: number;
  c2OnsetProtectionLevel: number;
  hybridBlendWeight: number;
  hybridUnexplainedRoughness: number;

  // Real-Time Performance & Metering (explicitly separated software estimates vs deadlines)
  latencySamples: number;
  latencyMs: number;
  frameProcessTimeMs: number;
  cpuLoadRatio: number;
  estimatedOverload: boolean; // Hop compute > 85% of hop budget (software estimate)
  overload: boolean; // Alias preserved for backwards UI compatibility

  // Quantum-level timing (128-sample AudioWorklet deadline tracking)
  // `timingSource === 'unavailable'` and `timingAvailable === false` when high-resolution clock
  // is absent in AudioWorkletGlobalScope; unavailable metrics are NaN, never Date.now() or 0.
  timingSource: TimingSource;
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

  // Mode C selective overlay (candidates, approval status, confidence, dynamic harmonic zones)
  candidatePeakCount: number;
  candidatePeakFreqs: Float32Array;
  candidatePeakDb: Float32Array;
  candidatePeakConf: Float32Array;
  candidatePeakApproved: Float32Array; // 1.0 = approved (orange), 0.0 = rejected (gray)

  harmonicProtCount: number;
  harmonicProtLowHz: Float32Array;
  harmonicProtHighHz: Float32Array;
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

    modeCRoughnessConf: 0,
    modeCF02Conf: 0,
    modeCF03Conf: 0,
    modeCDominantHypothesis: 0,
    modeCCandidateCount: 0,
    modeCApprovedCount: 0,
    modeCRejectedCount: 0,
    modeCTrajectoryCount: 0,
    modeCVibratoProtectLevel: 0,
    modeCVibratoDepthCents: 0,
    modeCRemovedEnergyRatio: 0,
    modeCAffectedBinsPct: 0,
    modeCMeanAttenDb: 0,
    modeCMaxAttenDb: 0,

    spectralResolvability: 1,
    resolvabilityF02: 1,
    resolvabilityF03: 1,
    lowResWarning: false,
    c2HarmonicCollisionBins: 0,
    c2MaxHarmonicResidualAttenDb: 0,
    c2ObsoleteNotchBins: 0,
    c2OnsetProtectionLevel: 0,
    hybridBlendWeight: 0,
    hybridUnexplainedRoughness: 0,

    latencySamples: fftSize,
    latencyMs: (fftSize / sampleRate) * 1000.0,
    frameProcessTimeMs: Number.NaN,
    cpuLoadRatio: Number.NaN,
    estimatedOverload: false,
    overload: false,

    timingSource: 'unavailable',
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

    candidatePeakCount: 0,
    candidatePeakFreqs: new Float32Array(MAX_DIAG_PEAKS),
    candidatePeakDb: new Float32Array(MAX_DIAG_PEAKS),
    candidatePeakConf: new Float32Array(MAX_DIAG_PEAKS),
    candidatePeakApproved: new Float32Array(MAX_DIAG_PEAKS),

    harmonicProtCount: 0,
    harmonicProtLowHz: new Float32Array(MAX_DIAG_HARM_PROT),
    harmonicProtHighHz: new Float32Array(MAX_DIAG_HARM_PROT),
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
