/**
 * VELUDO M2.3 — Reproducible DSP, C2/BC Overhead, Low-Register, 3-Regime Quality & 5-Min Soak Suite
 *
 * Modes:
 *   npm run benchmark:quick  (--quick) — Fast 48 kHz matrix (1 rep, 1.0 s signal)
 *   npm run benchmark                  — Standard 48 kHz A/B/C/C2/BC matrix + quality + JSON export
 *   npm run benchmark:full   (--full)  — Complete multi-SR / multi-FFT / multi-block matrix
 *   npm run benchmark:m23    (--m23)   — Full M2.3 suite: 5-algo (A/B/C/C2/BC) 3-regime comparison,
 *                                        multivariate least-squares stems, dynamic pitch-jump C vs C2,
 *                                        low-register 55..220 Hz matrix, multi-SR/FFT/block/telemetry
 *                                        performance matrix, >= 5-minute sustained streaming soak test,
 *                                        frozen golden parity -> benchmarks/m2_3_results.json
 *
 * Scientific honesty rules:
 *   - Never hides or drops outliers (reports max, P99, and outlier counts > 2x P50).
 *   - Explicitly separates non-profiling total timings from per-module profiled timings.
 *   - Explicitly notes these are Node/V8 software timings, NOT measured hardware audio dropouts.
 *   - Uses both orthogonal stem projection and multivariate least-squares (3x3 Gram matrix)
 *     to account for finite-window residual stem cross-correlation.
 */

import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { performance } from 'node:perf_hooks';
import { renderOffline } from '../src/audio/OfflineRenderer';
import { YinBackendMode } from '../src/dsp/analysis/pitch/YinDifferenceBackend';
import { SpectralResolvability } from '../src/dsp/analysis/roughness/SpectralResolvability';
import { NoiseFloorBackendMode } from '../src/dsp/analysis/spectral/NoiseFloorBackend';
import {
  computeRmsErrorDb,
  evaluateCleanTransparency,
  evaluateCompositeStems,
  evaluateCompositeStemsMultivariate,
  evaluateDynamicTransition,
  matchAttenuationAmount,
  MultivariateStemReport,
  percentile,
  StemEvaluationReport,
} from '../src/dsp/analysis/ValidationMetrics';
import { SupportedFFTSize } from '../src/dsp/core/STFT';
import { ModuleTimingsMs, TelemetryMode } from '../src/dsp/engine/Diagnostics';
import { DEFAULT_PARAMETERS, SweetnessAlgorithm, VeludoParameters } from '../src/dsp/engine/Parameters';
import { VeludoEngine } from '../src/dsp/engine/VeludoEngine';
import { generateCompositeWithStems, generateSignal } from '../src/dsp/signals/SignalLabGenerator';

interface BackendCombo {
  id: 'R/R' | 'O/R' | 'R/O' | 'O/O';
  pitchBackend: YinBackendMode;
  noiseFloorBackend: NoiseFloorBackendMode;
}

const COMBOS: BackendCombo[] = [
  { id: 'R/R', pitchBackend: 'reference', noiseFloorBackend: 'reference' },
  { id: 'O/R', pitchBackend: 'optimized', noiseFloorBackend: 'reference' },
  { id: 'R/O', pitchBackend: 'reference', noiseFloorBackend: 'optimized' },
  { id: 'O/O', pitchBackend: 'optimized', noiseFloorBackend: 'optimized' },
];

interface StatsSummary {
  count: number;
  mean: number;
  p50: number;
  p95: number;
  p99: number;
  max: number;
  outliersOver2xP50: number;
}

function summarize(values: number[]): StatsSummary {
  const sorted = [...values].sort((a, b) => a - b);
  let sum = 0;
  for (let i = 0; i < values.length; i++) sum += values[i];
  const p50 = percentile(sorted, 50);
  const thresh = Math.max(0.02, p50 * 2.0);
  let outliers = 0;
  for (let i = 0; i < values.length; i++) {
    if (values[i] > thresh) outliers++;
  }
  return {
    count: values.length,
    mean: values.length > 0 ? sum / values.length : 0,
    p50,
    p95: percentile(sorted, 95),
    p99: percentile(sorted, 99),
    max: sorted.length > 0 ? sorted[sorted.length - 1] : 0,
    outliersOver2xP50: outliers,
  };
}

function sha256Float32(arr: Float32Array): string {
  return crypto
    .createHash('sha256')
    .update(Buffer.from(arr.buffer, arr.byteOffset, arr.byteLength))
    .digest('hex');
}

function decodeFloat32Base64(b64: string): Float32Array {
  const buf = Buffer.from(b64, 'base64');
  const copy = new Uint8Array(buf.byteLength);
  copy.set(buf);
  return new Float32Array(copy.buffer);
}

function createZeroTimings(): ModuleTimingsMs {
  return {
    peaks: 0,
    pitch: 0,
    voicing: 0,
    classify: 0,
    roughness: 0,
    transient: 0,
    adaptive: 0,
    transform: 0,
    cLattice: 0,
    cTracker: 0,
    cVibrato: 0,
    cEvidence: 0,
    cMask: 0,
    cResolvability: 0,
    c2Mask: 0,
    hybridBC: 0,
  };
}

function runFrameBenchmark(
  samples: Float32Array,
  sampleRate: number,
  fftSize: SupportedFFTSize,
  algorithm: SweetnessAlgorithm,
  combo: BackendCombo,
  repetitions: number
) {
  const params: Partial<VeludoParameters> = {
    ...DEFAULT_PARAMETERS,
    fftSize,
    algorithm,
    amount: 75,
    adaptive: 75,
    pitchBackend: combo.pitchBackend,
    noiseFloorBackend: combo.noiseFloorBackend,
  };

  // Warm-up JIT thoroughly
  const warmEng = new VeludoEngine(sampleRate, params);
  warmEng.setTelemetryMode('scalar');
  const warmOut = new Float32Array(512);
  for (let off = 0; off + 512 <= Math.min(samples.length, 24576); off += 512) {
    warmEng.processBlock(samples.subarray(off, off + 512), warmOut, 512);
  }

  // Pass 1: Non-profiling frame benchmark (multiple repetitions)
  const frameTimes: number[] = [];
  let totalElapsedMs = 0;
  let totalAudioMs = 0;
  const hop = fftSize >>> 2;
  const out = new Float32Array(hop);
  const heapBefore = process.memoryUsage().heapUsed;

  for (let rep = 0; rep < repetitions; rep++) {
    const eng = new VeludoEngine(sampleRate, params);
    eng.setTelemetryMode('scalar');
    eng.setModuleProfiling(false);

    const t0 = performance.now();
    let lastFrameIdx = -1;
    for (let off = 0; off + hop <= samples.length; off += hop) {
      eng.processBlock(samples.subarray(off, off + hop), out, hop);
      if (eng.diagnostics.frameIndex !== lastFrameIdx) {
        lastFrameIdx = eng.diagnostics.frameIndex;
        if (Number.isFinite(eng.diagnostics.frameProcessTimeMs)) {
          frameTimes.push(eng.diagnostics.frameProcessTimeMs);
        }
      }
    }
    totalElapsedMs += performance.now() - t0;
    totalAudioMs += (samples.length / sampleRate) * 1000.0;
  }
  const heapDeltaKb = Math.round((process.memoryUsage().heapUsed - heapBefore) / 1024);

  // Pass 2: Independent per-module profiled pass
  const profEng = new VeludoEngine(sampleRate, params);
  profEng.setTelemetryMode('scalar');
  profEng.setModuleProfiling(true);
  const modSums = createZeroTimings();
  let profFrames = 0;
  let lastProfFrame = -1;
  for (let off = 0; off + hop <= samples.length; off += hop) {
    profEng.processBlock(samples.subarray(off, off + hop), out, hop);
    if (profEng.diagnostics.frameIndex !== lastProfFrame) {
      lastProfFrame = profEng.diagnostics.frameIndex;
      profFrames++;
      const m = profEng.getModuleTimings();
      modSums.peaks += m.peaks;
      modSums.pitch += m.pitch;
      modSums.voicing += m.voicing;
      modSums.classify += m.classify;
      modSums.roughness += m.roughness;
      modSums.transient += m.transient;
      modSums.adaptive += m.adaptive;
      modSums.transform += m.transform;
      modSums.cLattice += m.cLattice;
      modSums.cTracker += m.cTracker;
      modSums.cVibrato += m.cVibrato;
      modSums.cEvidence += m.cEvidence;
      modSums.cMask += m.cMask;
      modSums.cResolvability += m.cResolvability;
      modSums.c2Mask += m.c2Mask;
      modSums.hybridBC += m.hybridBC;
    }
  }
  const invF = 1.0 / Math.max(1, profFrames);

  return {
    sampleRate,
    fftSize,
    hopSize: hop,
    hopBudgetMs: (hop / sampleRate) * 1000.0,
    algorithm,
    backend: combo.id,
    repetitions,
    rtFactor: totalAudioMs / Math.max(0.001, totalElapsedMs),
    heapDeltaKb,
    frameStats: summarize(frameTimes),
    moduleMeanMs: {
      peaks: modSums.peaks * invF,
      pitch: modSums.pitch * invF,
      voicing: modSums.voicing * invF,
      classify: modSums.classify * invF,
      roughness: modSums.roughness * invF,
      transient: modSums.transient * invF,
      adaptive: modSums.adaptive * invF,
      transform: modSums.transform * invF,
      cLattice: modSums.cLattice * invF,
      cTracker: modSums.cTracker * invF,
      cVibrato: modSums.cVibrato * invF,
      cEvidence: modSums.cEvidence * invF,
      cMask: modSums.cMask * invF,
      cResolvability: modSums.cResolvability * invF,
      c2Mask: modSums.c2Mask * invF,
      hybridBC: modSums.hybridBC * invF,
      cTotalExclusive:
        (modSums.cLattice +
          modSums.cTracker +
          modSums.cVibrato +
          modSums.cEvidence +
          modSums.cMask +
          modSums.cResolvability +
          modSums.c2Mask +
          modSums.hybridBC) *
        invF,
    },
  };
}

function runStreamingQuantumBenchmark(
  samples: Float32Array,
  sampleRate: number,
  fftSize: SupportedFFTSize,
  algorithm: SweetnessAlgorithm,
  combo: BackendCombo,
  quantumSize: number,
  telemetryMode: TelemetryMode
) {
  const params: Partial<VeludoParameters> = {
    ...DEFAULT_PARAMETERS,
    fftSize,
    algorithm,
    amount: 75,
    adaptive: 75,
    pitchBackend: combo.pitchBackend,
    noiseFloorBackend: combo.noiseFloorBackend,
  };

  const eng = new VeludoEngine(sampleRate, params);
  eng.setTelemetryMode(telemetryMode);
  eng.setStructuralLock(true);

  const inQ = new Float32Array(quantumSize);
  const outQ = new Float32Array(quantumSize);
  const budgetMs = (quantumSize / sampleRate) * 1000.0;

  for (let i = 0; i < 48; i++) {
    const start = (i * quantumSize) % Math.max(1, samples.length - quantumSize);
    inQ.set(samples.subarray(start, start + quantumSize));
    eng.processBlock(inQ, outQ, quantumSize);
  }
  eng.reset();

  const quantumTimes: number[] = [];
  const hopQuantumTimes: number[] = [];
  let exceededCount = 0;
  let lastFrameIdx = eng.diagnostics.frameIndex;

  for (let off = 0; off + quantumSize <= samples.length; off += quantumSize) {
    inQ.set(samples.subarray(off, off + quantumSize));
    const t0 = performance.now();
    eng.processBlock(inQ, outQ, quantumSize);
    const dt = performance.now() - t0;
    quantumTimes.push(dt);
    if (dt > budgetMs) exceededCount++;
    if (telemetryMode !== 'off' && eng.diagnostics.frameIndex !== lastFrameIdx) {
      lastFrameIdx = eng.diagnostics.frameIndex;
      hopQuantumTimes.push(dt);
    }
  }

  return {
    sampleRate,
    fftSize,
    algorithm,
    backend: combo.id,
    quantumSize,
    telemetryMode,
    budgetMs,
    hopEveryNQuanta: (fftSize >>> 2) / quantumSize,
    exceededCount,
    totalQuanta: quantumTimes.length,
    exceededPct: (exceededCount / Math.max(1, quantumTimes.length)) * 100.0,
    stats: summarize(quantumTimes),
    hopQuantumStats: hopQuantumTimes.length > 0 ? summarize(hopQuantumTimes) : null,
  };
}

function evaluateGoldenFixtureParity() {
  const goldenDir = path.resolve(process.cwd(), 'fixtures/golden');
  const manifestPath = path.join(goldenDir, 'manifest.json');
  const manifest = JSON.parse(fs.readFileSync(manifestPath, 'utf8')) as {
    fixtures: Array<{ fixtureId: string; file: string; outputSha256: string }>;
  };

  const rows: Array<{
    fixtureId: string;
    rrShaMatch: boolean;
    roShaMatch: boolean;
    orLinearRms: number;
    orMaxAbs: number;
    ooLinearRms: number;
    ooMaxAbs: number;
  }> = [];

  for (const entry of manifest.fixtures) {
    const fixture = JSON.parse(fs.readFileSync(path.join(goldenDir, entry.file), 'utf8'));
    const input = decodeFloat32Base64(fixture.inputSamplesBase64);
    const expected = decodeFloat32Base64(fixture.expectedOutputSamplesBase64);

    const calcErr = (arr: Float32Array) => {
      let sq = 0;
      let mx = 0;
      for (let i = 0; i < expected.length; i++) {
        const d = Math.abs(arr[i] - expected[i]);
        if (d > mx) mx = d;
        sq += d * d;
      }
      return { rms: Math.sqrt(sq / Math.max(1, expected.length)), maxAbs: mx };
    };

    const run = (p: YinBackendMode, n: NoiseFloorBackendMode) =>
      renderOffline(
        input,
        fixture.sampleRate,
        { ...fixture.params, pitchBackend: p, noiseFloorBackend: n },
        fixture.blockSize,
        fixture.compensateLatency
      ).samples;

    const rr = run('reference', 'reference');
    const orOut = run('optimized', 'reference');
    const ro = run('reference', 'optimized');
    const oo = run('optimized', 'optimized');

    const orErr = calcErr(orOut);
    const ooErr = calcErr(oo);
    rows.push({
      fixtureId: fixture.fixtureId,
      rrShaMatch: sha256Float32(rr) === fixture.outputSha256,
      roShaMatch: sha256Float32(ro) === fixture.outputSha256,
      orLinearRms: orErr.rms,
      orMaxAbs: orErr.maxAbs,
      ooLinearRms: ooErr.rms,
      ooMaxAbs: ooErr.maxAbs,
    });
  }

  return rows;
}

/**
 * M2.3 Section 10.2 — 5-Algorithm Comparison (A, B, C, C2, BC) across 3 regimes:
 *   1. Equal Nominal Amount (multivariate least-squares stems)
 *   2. Matched Sub-Harmonic Attenuation
 *   3. Default Settings (including Clean Transparency)
 * Plus Dynamic Pitch-Jump Transition (C vs C2 vs BC).
 */
function runM23FiveAlgoQualitySuite() {
  const sr = 48000;
  const allAlgos: SweetnessAlgorithm[] = ['A', 'B', 'C', 'C2', 'BC'];

  // Regime 1: Equal Nominal Amount (amount=80, adaptive=60, residualPreserve=70) with multivariate stems
  const equalAmountSpecs: Array<{
    id: string;
    description: string;
    subType: 'f0_2' | 'f0_3' | 'mixed_aperiodic';
    subLevel: number;
    noise: number;
    vibCents: number;
    vibRate: number;
  }> = [
    {
      id: 'f0_2_breathy',
      description: 'Period doubling (f0/2) + pink breath (0.14)',
      subType: 'f0_2',
      subLevel: 0.45,
      noise: 0.14,
      vibCents: 0,
      vibRate: 5.0,
    },
    {
      id: 'f0_3_breathy',
      description: 'Period tripling (f0/3) + pink breath (0.14)',
      subType: 'f0_3',
      subLevel: 0.45,
      noise: 0.14,
      vibCents: 0,
      vibRate: 5.0,
    },
    {
      id: 'f0_3_vibrato_80c',
      description: 'Period tripling (f0/3) + 80c vibrato + breath (0.10)',
      subType: 'f0_3',
      subLevel: 0.45,
      noise: 0.10,
      vibCents: 80,
      vibRate: 5.6,
    },
    {
      id: 'mixed_periodic_aperiodic',
      description: 'Mixed periodic f0/3 + aperiodic roughness + breath (0.10)',
      subType: 'mixed_aperiodic',
      subLevel: 0.55,
      noise: 0.10,
      vibCents: 20,
      vibRate: 5.2,
    },
  ];

  const regimeEqualAmount: Array<{
    scenarioId: string;
    description: string;
    byAlgorithm: Record<SweetnessAlgorithm, MultivariateStemReport>;
  }> = [];

  for (const sc of equalAmountSpecs) {
    const stems = generateCompositeWithStems({
      sampleRate: sr,
      durationSec: 1.0,
      f0: 220,
      subHarmonicType: sc.subType,
      subHarmonicLevel: sc.subLevel,
      noiseAmount: sc.noise,
      vibratoDepthCents: sc.vibCents,
      vibratoRateHz: sc.vibRate,
      spectralEnvelope: 'formant_a',
      seed: 2350,
    });
    const byAlgo = {} as Record<SweetnessAlgorithm, MultivariateStemReport>;
    for (const algo of allAlgos) {
      byAlgo[algo] = evaluateCompositeStemsMultivariate(
        stems.mix,
        stems.harmonicStem,
        stems.subHarmonicStem,
        stems.residualStem,
        stems.transientStem,
        sr,
        { ...DEFAULT_PARAMETERS, algorithm: algo, amount: 80, adaptive: 60, residualPreserve: 70 }
      );
    }
    regimeEqualAmount.push({
      scenarioId: sc.id,
      description: sc.description,
      byAlgorithm: byAlgo,
    });
  }

  // Glottal jitter & shimmer aperiodic comparison (measuring output difference, hybrid weight & affected bins)
  const aperiodicSpecs: Array<{ id: string; type: 'glottal_jitter' | 'glottal_shimmer' | 'synthetic_vocal_fry' }> = [
    { id: 'glottal_jitter', type: 'glottal_jitter' },
    { id: 'glottal_shimmer', type: 'glottal_shimmer' },
    { id: 'synthetic_vocal_fry', type: 'synthetic_vocal_fry' },
  ];
  const aperiodicComparison: Array<{
    scenarioId: string;
    byAlgorithm: Record<
      SweetnessAlgorithm,
      {
        diffFromInputRmsDb: number;
        meanEffectiveAlpha: number;
        meanAffectedBinsPct: number;
        meanHybridBlendWeight: number;
        meanUnexplainedRoughness: number;
      }
    >;
  }> = [];

  for (const ap of aperiodicSpecs) {
    const sig = generateSignal({
      type: ap.type,
      sampleRate: sr,
      durationSec: 0.75,
      f0: ap.type === 'synthetic_vocal_fry' ? 85 : 220,
      subHarmonicLevel: 0.55,
      noiseAmount: 0.04,
      vibratoDepthCents: 0,
      vibratoRateHz: 5,
      spectralEnvelope: 'formant_a',
      seed: 2360,
    });
    const byAlgo = {} as (typeof aperiodicComparison)[number]['byAlgorithm'];
    for (const algo of allAlgos) {
      const p: Partial<VeludoParameters> = {
        ...DEFAULT_PARAMETERS,
        algorithm: algo,
        amount: 85,
        adaptive: 65,
        minPitchHz: 45,
        hybridMixCap: 45,
      };
      const rendered = renderOffline(sig.samples, sr, p, 128, true);
      const diffDb = computeRmsErrorDb(sig.samples, rendered.samples, 4096, sig.samples.length - 4096);
      const eng = new VeludoEngine(sr, p);
      eng.setParameters(p, true);
      const tmp = new Float32Array(128);
      let n = 0;
      let aSum = 0;
      let affSum = 0;
      let hwSum = 0;
      let unexSum = 0;
      for (let o = 0; o + 128 <= sig.samples.length; o += 128) {
        eng.processBlock(sig.samples.subarray(o, o + 128), tmp, 128);
        if (o >= 4096) {
          aSum += eng.diagnostics.effectiveAlpha;
          affSum += eng.diagnostics.modeCAffectedBinsPct;
          hwSum += eng.diagnostics.hybridBlendWeight;
          unexSum += eng.diagnostics.hybridUnexplainedRoughness;
          n++;
        }
      }
      byAlgo[algo] = {
        diffFromInputRmsDb: diffDb,
        meanEffectiveAlpha: aSum / Math.max(1, n),
        meanAffectedBinsPct: affSum / Math.max(1, n),
        meanHybridBlendWeight: hwSum / Math.max(1, n),
        meanUnexplainedRoughness: unexSum / Math.max(1, n),
      };
    }
    aperiodicComparison.push({ scenarioId: ap.id, byAlgorithm: byAlgo });
  }

  // Regime 2: Matched Sub-Harmonic Attenuation across all 5 algorithms
  const matchedSpecs: Array<{
    id: string;
    targetSubAttenDb: number;
    subType: 'f0_2' | 'f0_3';
    noise: number;
    vibCents: number;
  }> = [
    { id: 'f0_2_matched_10db', targetSubAttenDb: 10.0, subType: 'f0_2', noise: 0.14, vibCents: 0 },
    { id: 'f0_3_matched_10db', targetSubAttenDb: 10.0, subType: 'f0_3', noise: 0.14, vibCents: 0 },
    { id: 'f0_3_vib80_matched_8db', targetSubAttenDb: 8.0, subType: 'f0_3', noise: 0.10, vibCents: 80 },
  ];

  const regimeMatchedAttenuation: Array<{
    scenarioId: string;
    targetSubAttenDb: number;
    byAlgorithm: Record<SweetnessAlgorithm, StemEvaluationReport>;
  }> = [];

  for (const ms of matchedSpecs) {
    const stems = generateCompositeWithStems({
      sampleRate: sr,
      durationSec: 1.0,
      f0: 220,
      subHarmonicType: ms.subType,
      subHarmonicLevel: 0.45,
      noiseAmount: ms.noise,
      vibratoDepthCents: ms.vibCents,
      vibratoRateHz: 5.5,
      spectralEnvelope: 'formant_a',
      seed: 2222,
    });
    const byAlgo = {} as Record<SweetnessAlgorithm, StemEvaluationReport>;
    for (const algo of allAlgos) {
      byAlgo[algo] = matchAttenuationAmount(
        stems.mix,
        stems.harmonicStem,
        stems.subHarmonicStem,
        stems.residualStem,
        stems.transientStem,
        sr,
        { ...DEFAULT_PARAMETERS, adaptive: 0, residualPreserve: 0, algorithm: algo },
        ms.targetSubAttenDb
      );
    }
    regimeMatchedAttenuation.push({
      scenarioId: ms.id,
      targetSubAttenDb: ms.targetSubAttenDb,
      byAlgorithm: byAlgo,
    });
  }

  // Regime 3: Default Settings Clean Transparency + Default Rough Phrase
  const cleanTransparency: Array<{
    scenarioId: string;
    byAlgorithm: Record<SweetnessAlgorithm, ReturnType<typeof evaluateCleanTransparency>>;
  }> = [];

  for (const cs of [
    { id: 'clean_vibrato_100c', noise: 0.0, vibCents: 100 },
    { id: 'clean_breathy_voice', noise: 0.16, vibCents: 20 },
  ]) {
    const stems = generateCompositeWithStems({
      sampleRate: sr,
      durationSec: 1.0,
      f0: 240,
      subHarmonicType: 'none',
      subHarmonicLevel: 0.0,
      noiseAmount: cs.noise,
      vibratoDepthCents: cs.vibCents,
      vibratoRateHz: 5.5,
      spectralEnvelope: 'formant_a',
      seed: 3333,
    });
    const byAlgo = {} as Record<SweetnessAlgorithm, ReturnType<typeof evaluateCleanTransparency>>;
    for (const algo of allAlgos) {
      byAlgo[algo] = evaluateCleanTransparency(stems.mix, sr, {
        ...DEFAULT_PARAMETERS,
        algorithm: algo,
      });
    }
    cleanTransparency.push({ scenarioId: cs.id, byAlgorithm: byAlgo });
  }

  // Dynamic Pitch-Jump Transition Benchmark (200 Hz f0/2 -> 300 Hz new F0 directly on stale 300 Hz notch)
  const jumpSamples = new Float32Array(Math.round(sr * 0.9));
  const jumpSampleIdx = Math.round(sr * 0.45);
  let ph1 = 0;
  let phSub = 0;
  for (let n = 0; n < jumpSamples.length; n++) {
    const f0 = n < jumpSampleIdx ? 200.0 : 300.0;
    ph1 += (2 * Math.PI * f0) / sr;
    phSub += (2 * Math.PI * f0 * 0.5) / sr;
    let s = 0;
    for (let m = 1; m <= 10; m++) s += (1.0 / m) * Math.sin(m * ph1);
    if (n < jumpSampleIdx) {
      for (let m = 1; m <= 8; m++) s += (0.55 / m) * Math.sin((2 * m - 1) * phSub);
    }
    jumpSamples[n] = s * 0.25;
  }

  const jumpParamsBase: Partial<VeludoParameters> = {
    ...DEFAULT_PARAMETERS,
    amount: 90,
    adaptive: 50,
    releaseMs: 260,
    maxAttenuationDb: 20,
    fftSize: 2048,
  };
  const dynamicPitchJump = {
    description: 'Abrupt pitch jump 200 Hz (f0/2 notch @ 300 Hz) -> 300 Hz (new F0 lands on stale notch)',
    modeB: evaluateDynamicTransition(jumpSamples, sr, { ...jumpParamsBase, algorithm: 'B' }, 0.45, 300.0),
    modeC: evaluateDynamicTransition(jumpSamples, sr, { ...jumpParamsBase, algorithm: 'C' }, 0.45, 300.0),
    modeC2: evaluateDynamicTransition(jumpSamples, sr, { ...jumpParamsBase, algorithm: 'C2' }, 0.45, 300.0),
    modeBC: evaluateDynamicTransition(jumpSamples, sr, { ...jumpParamsBase, algorithm: 'BC' }, 0.45, 300.0),
  };

  return {
    regimeEqualAmount,
    aperiodicComparison,
    regimeMatchedAttenuation,
    cleanTransparency,
    dynamicPitchJump,
  };
}

/**
 * M2.3 Section 6 — Low-Register Limitation Matrix (55..220 Hz x FFT 1024/2048/4096 x SR)
 */
function runLowRegisterMatrix() {
  const f0List = [55, 65, 80, 100, 120, 150, 220];
  const fftSizes: SupportedFFTSize[] = [1024, 2048, 4096];
  const rows: Array<{
    sampleRate: number;
    fftSize: SupportedFFTSize;
    f0Hz: number;
    signalType: string;
    binWidthHz: number;
    f0Over2Bins: number;
    f0Over3Bins: number;
    resolvabilityIndex: number;
    lowResWarning: boolean;
    detectedF0Hz: number;
    f0ErrorCents: number;
    c2SubAttenDb: number;
    c2HarmonicDeltaDb: number;
    c2Guard0DiffDb: number;
    c2Guard80DiffDb: number;
  }> = [];

  // Primary 48 kHz sweep across all F0s and FFT sizes for period tripling (hardest spacing: f0/3)
  for (const fftSize of fftSizes) {
    const resCalc = new SpectralResolvability(fftSize, 48000, 'kaiser');
    for (const f0Hz of f0List) {
      resCalc.evaluate(f0Hz, 0.9);
      const stems = generateCompositeWithStems({
        sampleRate: 48000,
        durationSec: 0.75,
        f0: f0Hz,
        subHarmonicType: 'f0_3',
        subHarmonicLevel: 0.45,
        noiseAmount: 0.03,
        vibratoDepthCents: 0,
        vibratoRateHz: 5,
        spectralEnvelope: 'formant_a',
        seed: 2370 + f0Hz,
      });

      const baseP: Partial<VeludoParameters> = {
        ...DEFAULT_PARAMETERS,
        algorithm: 'C2',
        fftSize,
        amount: 80,
        adaptive: 50,
        minPitchHz: 45,
        resolvabilityGuard: 80,
      };
      const evalC2 = evaluateCompositeStems(
        stems.mix,
        stems.harmonicStem,
        stems.subHarmonicStem,
        stems.residualStem,
        stems.transientStem,
        48000,
        baseP
      );

      // Measure detected F0 & compare guard=0 vs guard=80
      const eng = new VeludoEngine(48000, baseP);
      eng.setParameters(baseP, true);
      const tmp = new Float32Array(256);
      let f0Sum = 0;
      let f0Cnt = 0;
      for (let o = 0; o + 256 <= stems.mix.length; o += 256) {
        eng.processBlock(stems.mix.subarray(o, o + 256), tmp, 256);
        if (o >= fftSize * 2 && eng.diagnostics.f0 > 0) {
          f0Sum += eng.diagnostics.f0;
          f0Cnt++;
        }
      }
      const detF0 = f0Cnt > 0 ? f0Sum / f0Cnt : 0;
      const f0ErrCents = detF0 > 0 ? 1200.0 * Math.log2(detF0 / f0Hz) : 9999;

      const outG0 = renderOffline(stems.mix, 48000, { ...baseP, resolvabilityGuard: 0 }, 256, true);
      const outG80 = renderOffline(stems.mix, 48000, baseP, 256, true);
      const margin = Math.min(fftSize * 2, Math.floor(stems.mix.length * 0.25));
      const diffG0 = computeRmsErrorDb(stems.mix, outG0.samples, margin, stems.mix.length - margin);
      const diffG80 = computeRmsErrorDb(stems.mix, outG80.samples, margin, stems.mix.length - margin);

      rows.push({
        sampleRate: 48000,
        fftSize,
        f0Hz,
        signalType: 'f0_3',
        binWidthHz: Number((48000 / fftSize).toFixed(2)),
        f0Over2Bins: Number(resCalc.f02BinsSpacing.toFixed(2)),
        f0Over3Bins: Number(resCalc.f03BinsSpacing.toFixed(2)),
        resolvabilityIndex: Number(resCalc.overallResolvability.toFixed(4)),
        lowResWarning: resCalc.lowResolutionWarning,
        detectedF0Hz: Number(detF0.toFixed(2)),
        f0ErrorCents: Number(f0ErrCents.toFixed(1)),
        c2SubAttenDb: Number(evalC2.subHarmonicReductionDb.toFixed(2)),
        c2HarmonicDeltaDb: Number(evalC2.harmonicPreservationDb.toFixed(2)),
        c2Guard0DiffDb: Number(diffG0.toFixed(2)),
        c2Guard80DiffDb: Number(diffG80.toFixed(2)),
      });
    }
  }

  // Multi-SR spot checks at 44.1 kHz & 96 kHz (65 Hz and 100 Hz, FFT 2048 & 4096)
  for (const sr of [44100, 96000]) {
    for (const fftSize of [2048, 4096] as SupportedFFTSize[]) {
      const resCalc = new SpectralResolvability(fftSize, sr, 'kaiser');
      for (const f0Hz of [65, 100]) {
        resCalc.evaluate(f0Hz, 0.9);
        const stems = generateCompositeWithStems({
          sampleRate: sr,
          durationSec: 0.65,
          f0: f0Hz,
          subHarmonicType: 'f0_3',
          subHarmonicLevel: 0.45,
          noiseAmount: 0.03,
          vibratoDepthCents: 0,
          vibratoRateHz: 5,
          spectralEnvelope: 'formant_a',
          seed: 2380 + sr + f0Hz,
        });
        const baseP: Partial<VeludoParameters> = {
          ...DEFAULT_PARAMETERS,
          algorithm: 'C2',
          fftSize,
          amount: 80,
          adaptive: 50,
          minPitchHz: 45,
          resolvabilityGuard: 80,
        };
        const evalC2 = evaluateCompositeStems(
          stems.mix,
          stems.harmonicStem,
          stems.subHarmonicStem,
          stems.residualStem,
          stems.transientStem,
          sr,
          baseP
        );
        const eng = new VeludoEngine(sr, baseP);
        eng.setParameters(baseP, true);
        const tmp = new Float32Array(256);
        let f0Sum = 0;
        let f0Cnt = 0;
        for (let o = 0; o + 256 <= stems.mix.length; o += 256) {
          eng.processBlock(stems.mix.subarray(o, o + 256), tmp, 256);
          if (o >= fftSize * 2 && eng.diagnostics.f0 > 0) {
            f0Sum += eng.diagnostics.f0;
            f0Cnt++;
          }
        }
        const detF0 = f0Cnt > 0 ? f0Sum / f0Cnt : 0;
        const f0ErrCents = detF0 > 0 ? 1200.0 * Math.log2(detF0 / f0Hz) : 9999;

        rows.push({
          sampleRate: sr,
          fftSize,
          f0Hz,
          signalType: 'f0_3',
          binWidthHz: Number((sr / fftSize).toFixed(2)),
          f0Over2Bins: Number(resCalc.f02BinsSpacing.toFixed(2)),
          f0Over3Bins: Number(resCalc.f03BinsSpacing.toFixed(2)),
          resolvabilityIndex: Number(resCalc.overallResolvability.toFixed(4)),
          lowResWarning: resCalc.lowResolutionWarning,
          detectedF0Hz: Number(detF0.toFixed(2)),
          f0ErrorCents: Number(f0ErrCents.toFixed(1)),
          c2SubAttenDb: Number(evalC2.subHarmonicReductionDb.toFixed(2)),
          c2HarmonicDeltaDb: Number(evalC2.harmonicPreservationDb.toFixed(2)),
          c2Guard0DiffDb: 0,
          c2Guard80DiffDb: 0,
        });
      }
    }
  }

  return rows;
}

/**
 * M2.3 Section 10.4 — >= 5-Minute Sustained Streaming Stability (Soak) Test
 *
 * Streams 300 seconds (112,500 quanta of 128 samples @ 48 kHz) continuously through
 * VeludoEngine with a realistic dynamic multi-transition vocal phrase loop, checking
 * early / mid / late 100s windows for drift, deadline exceedances, heap growth, and NaN/Inf.
 */
function runSustainedSoakTest(durationSec: number = 300) {
  const sr = 48000;
  const quantumSize = 128;
  const budgetMs = (quantumSize / sr) * 1000.0;
  const totalQuanta = Math.floor((durationSec * sr) / quantumSize);
  const windowQuanta = Math.floor(totalQuanta / 3);

  // Build a rich 4-second dynamic vocal phrase (clean -> rough f0/3 -> pitch jump -> glissando -> pause -> onset -> jitter)
  const seg1 = generateSignal({
    type: 'clean_alt_f03',
    sampleRate: sr,
    durationSec: 1.0,
    f0: 210,
    subHarmonicLevel: 0.45,
    noiseAmount: 0.06,
    vibratoDepthCents: 35,
    vibratoRateHz: 5.3,
    spectralEnvelope: 'formant_a',
    seed: 9101,
  }).samples;
  const seg2 = generateSignal({
    type: 'rapid_octave_shifts',
    sampleRate: sr,
    durationSec: 1.0,
    f0: 190,
    subHarmonicLevel: 0.42,
    noiseAmount: 0.04,
    vibratoDepthCents: 0,
    vibratoRateHz: 5,
    spectralEnvelope: 'formant_e',
    seed: 9102,
  }).samples;
  const seg3 = generateSignal({
    type: 'voiced_unvoiced_phrase',
    sampleRate: sr,
    durationSec: 1.0,
    f0: 230,
    subHarmonicLevel: 0.40,
    noiseAmount: 0.08,
    vibratoDepthCents: 25,
    vibratoRateHz: 5.2,
    spectralEnvelope: 'formant_a',
    seed: 9103,
  }).samples;
  const seg4 = generateSignal({
    type: 'mixed_periodic_aperiodic',
    sampleRate: sr,
    durationSec: 1.0,
    f0: 200,
    subHarmonicLevel: 0.50,
    noiseAmount: 0.05,
    vibratoDepthCents: 30,
    vibratoRateHz: 5.5,
    spectralEnvelope: 'formant_e',
    seed: 9104,
  }).samples;

  const phrase = new Float32Array(seg1.length + seg2.length + seg3.length + seg4.length);
  phrase.set(seg1, 0);
  phrase.set(seg2, seg1.length);
  phrase.set(seg3, seg1.length + seg2.length);
  phrase.set(seg4, seg1.length + seg2.length + seg3.length);
  const phraseQuanta = Math.floor(phrase.length / quantumSize);

  const soakResults: Array<{
    algorithm: SweetnessAlgorithm;
    simulatedAudioSec: number;
    totalQuanta: number;
    wallClockSec: number;
    rtFactor: number;
    budgetMs: number;
    totalExceededCount: number;
    exceededPct: number;
    nonFiniteSamples: number;
    maxAbsSample: number;
    heapUsedStartMb: number;
    heapUsedEndMb: number;
    heapDeltaMb: number;
    rssStartMb: number;
    rssEndMb: number;
    earlyWindowMs: StatsSummary;
    midWindowMs: StatsSummary;
    lateWindowMs: StatsSummary;
  }> = [];

  for (const algo of ['B', 'C2', 'BC'] as SweetnessAlgorithm[]) {
    const params: Partial<VeludoParameters> = {
      ...DEFAULT_PARAMETERS,
      algorithm: algo,
      fftSize: 2048,
      amount: 75,
      adaptive: 70,
      pitchBackend: 'optimized',
      noiseFloorBackend: 'optimized',
    };
    const eng = new VeludoEngine(sr, params);
    eng.setTelemetryMode('scalar');
    eng.setStructuralLock(true);

    const outQ = new Float32Array(quantumSize);
    // Warmup 64 quanta
    for (let i = 0; i < 64; i++) {
      const off = (i % phraseQuanta) * quantumSize;
      eng.processBlock(phrase.subarray(off, off + quantumSize), outQ, quantumSize);
    }
    eng.reset();

    const memStart = process.memoryUsage();
    const earlyTimes: number[] = new Array(windowQuanta);
    const midTimes: number[] = new Array(windowQuanta);
    const lateTimes: number[] = new Array(totalQuanta - 2 * windowQuanta);

    let exceeded = 0;
    let nonFinite = 0;
    let maxAbs = 0;

    const wall0 = performance.now();
    for (let q = 0; q < totalQuanta; q++) {
      const off = (q % phraseQuanta) * quantumSize;
      const t0 = performance.now();
      eng.processBlock(phrase.subarray(off, off + quantumSize), outQ, quantumSize);
      const dt = performance.now() - t0;

      if (dt > budgetMs) exceeded++;
      if (q < windowQuanta) {
        earlyTimes[q] = dt;
      } else if (q < 2 * windowQuanta) {
        midTimes[q - windowQuanta] = dt;
      } else {
        lateTimes[q - 2 * windowQuanta] = dt;
      }

      for (let i = 0; i < quantumSize; i++) {
        const v = outQ[i];
        if (!Number.isFinite(v)) nonFinite++;
        const av = Math.abs(v);
        if (av > maxAbs) maxAbs = av;
      }
    }
    const wallSec = (performance.now() - wall0) / 1000.0;
    const memEnd = process.memoryUsage();

    const row = {
      algorithm: algo,
      simulatedAudioSec: (totalQuanta * quantumSize) / sr,
      totalQuanta,
      wallClockSec: Number(wallSec.toFixed(2)),
      rtFactor: Number(((totalQuanta * quantumSize) / sr / Math.max(0.001, wallSec)).toFixed(2)),
      budgetMs: Number(budgetMs.toFixed(4)),
      totalExceededCount: exceeded,
      exceededPct: Number(((exceeded / totalQuanta) * 100.0).toFixed(4)),
      nonFiniteSamples: nonFinite,
      maxAbsSample: Number(maxAbs.toFixed(6)),
      heapUsedStartMb: Number((memStart.heapUsed / (1024 * 1024)).toFixed(2)),
      heapUsedEndMb: Number((memEnd.heapUsed / (1024 * 1024)).toFixed(2)),
      heapDeltaMb: Number(((memEnd.heapUsed - memStart.heapUsed) / (1024 * 1024)).toFixed(2)),
      rssStartMb: Number((memStart.rss / (1024 * 1024)).toFixed(2)),
      rssEndMb: Number((memEnd.rss / (1024 * 1024)).toFixed(2)),
      earlyWindowMs: summarize(earlyTimes),
      midWindowMs: summarize(midTimes),
      lateWindowMs: summarize(lateTimes),
    };
    soakResults.push(row);
    console.log(
      `Soak 300s [${algo}] (${totalQuanta} quanta, wall=${row.wallClockSec}s, RT=${row.rtFactor}x): ` +
        `earlyP95=${row.earlyWindowMs.p95.toFixed(3)}ms midP95=${row.midWindowMs.p95.toFixed(3)}ms ` +
        `lateP95=${row.lateWindowMs.p95.toFixed(3)}ms max=${Math.max(row.earlyWindowMs.max, row.midWindowMs.max, row.lateWindowMs.max).toFixed(3)}ms ` +
        `| exceeded=${row.totalExceededCount}/${totalQuanta} (${row.exceededPct}%) | heapΔ=${row.heapDeltaMb >= 0 ? '+' : ''}${row.heapDeltaMb}MB | NaN=${row.nonFiniteSamples}`
    );
  }

  return soakResults;
}

function main() {
  const args = new Set(process.argv.slice(2));
  const isQuick = args.has('--quick');
  const isFull = args.has('--full');
  const isM23 = args.has('--m23');
  const modeLabel = isM23 ? 'M2.3' : isQuick ? 'QUICK' : isFull ? 'FULL' : 'STANDARD';

  const envInfo = {
    milestone: isM23 ? 'M2.3' : 'M2.2',
    mode: modeLabel,
    timestamp: new Date().toISOString(),
    nodeVersion: process.version,
    platform: process.platform,
    arch: process.arch,
    cpuModel: os.cpus()[0]?.model ?? 'unknown',
    cpuCores: os.cpus().length,
  };

  console.log('========================================================================');
  console.log(`VELUDO ${envInfo.milestone} — Comprehensive DSP Benchmark Suite (${modeLabel})`);
  console.log(
    `Node ${envInfo.nodeVersion} · ${envInfo.platform}/${envInfo.arch} · ${envInfo.cpuCores} cores (${envInfo.cpuModel})`
  );
  console.log('NOTE: Software timings in Node/V8 (NOT measured hardware audio dropouts).');
  console.log('========================================================================\n');

  const durationSec = isQuick ? 1.0 : 1.5;
  const reps = isQuick ? 1 : 2;
  const sampleRates = isFull || isM23 ? [44100, 48000, 96000] : [48000];
  const fftSizes: SupportedFFTSize[] = [1024, 2048, 4096];
  const algos: SweetnessAlgorithm[] = isQuick ? ['B', 'C', 'C2', 'BC'] : ['A', 'B', 'C', 'C2', 'BC'];

  const frameResults: ReturnType<typeof runFrameBenchmark>[] = [];
  const overheadSummary: Array<{
    sampleRate: number;
    fftSize: SupportedFFTSize;
    modeBMeanMs: number;
    modeCMeanMs: number;
    modeC2MeanMs: number;
    modeBCMeanMs: number;
    deltaC2vsCMs: number;
    deltaBCvsCMs: number;
    c2TargetUnder020Ms: boolean | null;
    bcTargetUnder020Ms: boolean | null;
  }> = [];
  const streamingResults: ReturnType<typeof runStreamingQuantumBenchmark>[] = [];

  for (const sr of sampleRates) {
    const phraseSig = generateSignal({
      type: 'mixed_periodic_aperiodic',
      sampleRate: sr,
      durationSec,
      f0: 220,
      subHarmonicLevel: 0.45,
      noiseAmount: 0.06,
      vibratoDepthCents: 30,
      vibratoRateHz: 5.2,
      spectralEnvelope: 'formant_a',
      seed: 1337,
    });

    console.log(
      `--- 1. Offline Frame A / B / C / C2 / BC Matrix @ ${sr} Hz (${durationSec}s, ${reps} rep(s)) ---`
    );
    for (const fftSize of fftSizes) {
      let meanB = 0;
      let meanC = 0;
      let meanC2 = 0;
      let meanBC = 0;

      for (const algo of algos) {
        const combosForAlgo =
          !isQuick && sr === 48000 && algo === 'B' ? [COMBOS[0], COMBOS[3]] : [COMBOS[3]];
        for (const combo of combosForAlgo) {
          const r = runFrameBenchmark(phraseSig.samples, sr, fftSize, algo, combo, reps);
          frameResults.push(r);
          if (combo.id === 'O/O') {
            if (algo === 'B') meanB = r.frameStats.mean;
            if (algo === 'C') meanC = r.frameStats.mean;
            if (algo === 'C2') meanC2 = r.frameStats.mean;
            if (algo === 'BC') meanBC = r.frameStats.mean;
          }
          console.log(
            `SR ${sr} FFT ${fftSize} Mode ${algo.padEnd(2)} [${combo.id}]: ` +
              `mean=${r.frameStats.mean.toFixed(3)}ms p50=${r.frameStats.p50.toFixed(3)}ms ` +
              `p95=${r.frameStats.p95.toFixed(3)}ms p99=${r.frameStats.p99.toFixed(3)}ms ` +
              `max=${r.frameStats.max.toFixed(3)}ms | RT=${r.rtFactor.toFixed(1)}x`
          );
        }
      }

      if (meanC > 0 && meanC2 > 0 && meanBC > 0) {
        const dC2 = meanC2 - meanC;
        const dBC = meanBC - meanC;
        overheadSummary.push({
          sampleRate: sr,
          fftSize,
          modeBMeanMs: meanB,
          modeCMeanMs: meanC,
          modeC2MeanMs: meanC2,
          modeBCMeanMs: meanBC,
          deltaC2vsCMs: dC2,
          deltaBCvsCMs: dBC,
          c2TargetUnder020Ms: fftSize === 2048 ? dC2 < 0.20 : null,
          bcTargetUnder020Ms: fftSize === 2048 ? dBC < 0.20 : null,
        });
        console.log(
          `   => Overhead @ ${sr} Hz FFT ${fftSize}: C2-C=${dC2 >= 0 ? '+' : ''}${dC2.toFixed(4)}ms | BC-C=${dBC >= 0 ? '+' : ''}${dBC.toFixed(4)}ms`
        );
      }
    }

    // Streaming Quantum Matrix
    const blockSizes = (isFull || isM23) && sr === 48000 ? [64, 128, 256, 512, 1024] : [128];
    const streamAlgos: SweetnessAlgorithm[] = sr === 48000 ? ['B', 'C', 'C2', 'BC'] : ['B', 'C2', 'BC'];
    console.log(`\n--- 2. Streaming Quantum Benchmark @ ${sr} Hz (O/O) ---`);
    for (const bs of blockSizes) {
      const fftsForBlock: SupportedFFTSize[] = bs === 128 ? fftSizes : [2048];
      for (const fftSize of fftsForBlock) {
        for (const algo of streamAlgos) {
          const r = runStreamingQuantumBenchmark(
            phraseSig.samples,
            sr,
            fftSize,
            algo,
            COMBOS[3],
            bs,
            'full'
          );
          streamingResults.push(r);
          console.log(
            `SR ${sr} Q=${String(bs).padEnd(4)} (budget=${r.budgetMs.toFixed(3)}ms) FFT ${fftSize} Mode ${algo.padEnd(2)} [O/O]: ` +
              `mean=${r.stats.mean.toFixed(3)}ms p95=${r.stats.p95.toFixed(3)}ms ` +
              `p99=${r.stats.p99.toFixed(3)}ms max=${r.stats.max.toFixed(3)}ms ` +
              `| exc=${r.exceededCount}/${r.totalQuanta} (${r.exceededPct.toFixed(2)}%)`
          );
        }
      }
    }

    // Telemetry Mode Impact @ 48 kHz for C2 & BC
    if (sr === 48000) {
      console.log('\n--- 3. Telemetry Impact @ 48 kHz (Q=128, FFT 2048 & 4096, C2 & BC) ---');
      for (const algo of ['C2', 'BC'] as SweetnessAlgorithm[]) {
        for (const fftSize of [2048, 4096] as SupportedFFTSize[]) {
          for (const tMode of ['full', 'scalar', 'off'] as TelemetryMode[]) {
            const r = runStreamingQuantumBenchmark(
              phraseSig.samples,
              sr,
              fftSize,
              algo,
              COMBOS[3],
              128,
              tMode
            );
            streamingResults.push(r);
            console.log(
              `FFT ${fftSize} Mode ${algo.padEnd(2)} telemetry=${tMode.padEnd(6)}: ` +
                `mean=${r.stats.mean.toFixed(3)}ms p95=${r.stats.p95.toFixed(3)}ms ` +
                `p99=${r.stats.p99.toFixed(3)}ms max=${r.stats.max.toFixed(3)}ms | exc=${r.exceededPct.toFixed(2)}%`
            );
          }
        }
      }
    }
  }

  // Quality Suite (5 algos, 3 regimes, multivariate stems, dynamic pitch jump)
  const qualitySuite = isQuick ? null : runM23FiveAlgoQualitySuite();
  if (qualitySuite) {
    console.log('\n--- 4. Five-Algorithm Quality Comparison (A / B / C / C2 / BC) ---');
    console.log('Regime 1: Equal Nominal Amount (80%, adaptive=60%, multivariate least-squares stems):');
    for (const sc of qualitySuite.regimeEqualAmount) {
      console.log(`  Scenario: ${sc.scenarioId}`);
      for (const algo of ['A', 'B', 'C', 'C2', 'BC'] as SweetnessAlgorithm[]) {
        const r = sc.byAlgorithm[algo];
        console.log(
          `    ${algo.padEnd(2)}: lsSubAtt=${r.lsSubHarmonicReductionDb.toFixed(2)}dB | lsHarm=${r.lsHarmonicPreservationDb.toFixed(2)}dB ` +
            `| lsResid=${r.lsResidualPreservationDb.toFixed(2)}dB | SDR=${r.sdrVsCleanTargetDb.toFixed(2)}dB ` +
            `| maxCorr=${r.maxStemCrossCorr.toFixed(4)} | aff=${r.meanAffectedBinsPct.toFixed(1)}%`
        );
      }
    }
    console.log('\nRegime 2: Matched Sub-Harmonic Attenuation:');
    for (const sc of qualitySuite.regimeMatchedAttenuation) {
      console.log(`  Scenario: ${sc.scenarioId} (target=${sc.targetSubAttenDb} dB)`);
      for (const algo of ['A', 'B', 'C', 'C2', 'BC'] as SweetnessAlgorithm[]) {
        const r = sc.byAlgorithm[algo];
        console.log(
          `    ${algo.padEnd(2)} (amt=${r.amount.toFixed(1)}%): subAtt=${r.subHarmonicReductionDb.toFixed(2)}dB ` +
            `| harm=${r.harmonicPreservationDb.toFixed(2)}dB | resid=${r.residualPreservationDb.toFixed(2)}dB ` +
            `| SDR=${r.sdrVsCleanTargetDb.toFixed(2)}dB | aff=${r.meanAffectedBinsPct.toFixed(1)}%`
        );
      }
    }
    console.log('\nDynamic Pitch-Jump Transition (200 Hz f0/2 -> 300 Hz new F0 on stale notch):');
    for (const [k, r] of Object.entries(qualitySuite.dynamicPitchJump)) {
      if (typeof r === 'string') continue;
      console.log(
        `  ${k.padEnd(6)}: peakNewHarmAtt=${r.peakNewHarmonicAttenDb.toFixed(2)}dB | meanNewHarmAtt=${r.meanNewHarmonicAttenDb.toFixed(2)}dB ` +
          `| recHops=${r.recoveryHops} (${r.recoveryMs.toFixed(1)}ms) | colBins=${r.maxCollisionBins}`
      );
    }
  }

  // Low-Register Limitation Matrix (Section 6)
  const lowRegisterMatrix = isQuick ? [] : runLowRegisterMatrix();
  if (lowRegisterMatrix.length > 0) {
    console.log('\n--- 5. Low-Register Spectral Resolvability Matrix (55..220 Hz) ---');
    for (const row of lowRegisterMatrix) {
      if (row.sampleRate === 48000 && row.fftSize === 2048) {
        console.log(
          `  48k FFT2048 f0=${String(row.f0Hz).padEnd(3)}Hz: f0/3=${row.f0Over3Bins.toFixed(2)}bins ` +
            `res=${row.resolvabilityIndex.toFixed(2)} warn=${row.lowResWarning ? 'YES' : 'no '} ` +
            `detF0=${row.detectedF0Hz.toFixed(1)}Hz (err=${row.f0ErrorCents.toFixed(1)}c) ` +
            `subAtt=${row.c2SubAttenDb.toFixed(2)}dB harm=${row.c2HarmonicDeltaDb.toFixed(2)}dB`
        );
      }
    }
  }

  // >= 5-Minute Sustained Streaming Soak Test (Section 10.4, runs in --m23 and --full)
  const soakResults = isM23 || isFull ? runSustainedSoakTest(300) : [];

  // Frozen Golden Fixtures Parity
  const goldenRows = isQuick ? [] : evaluateGoldenFixtureParity();
  if (goldenRows.length > 0) {
    console.log('\n--- 6. Frozen M1.1 Golden Fixtures Parity (8 Fixtures — Untouched) ---');
    for (const row of goldenRows) {
      console.log(
        `${row.fixtureId.padEnd(28)} | R/R SHA=${row.rrShaMatch ? 'EXACT' : 'DIFF '} | ` +
          `R/O SHA=${row.roShaMatch ? 'EXACT' : 'DIFF '} | ` +
          `O/O rms=${row.ooLinearRms.toExponential(2)} max=${row.ooMaxAbs.toExponential(2)}`
      );
    }
  }

  // Export JSON report
  if (!isQuick) {
    const outDir = path.resolve(process.cwd(), 'benchmarks');
    fs.mkdirSync(outDir, { recursive: true });
    const outFile = isM23 ? 'm2_3_results.json' : 'm2_2_results.json';
    const outPath = path.join(outDir, outFile);
    fs.writeFileSync(
      outPath,
      JSON.stringify(
        {
          envInfo,
          frameResults,
          overheadSummary,
          streamingResults,
          qualitySuite,
          lowRegisterMatrix,
          soakResults,
          goldenRows,
        },
        null,
        2
      ) + '\n',
      'utf8'
    );
    console.log(`\nExported JSON benchmark report to: ${outPath}`);
  }
}

main();
