/**
 * VELUDO M2.2 — Reproducible DSP, Mode C Overhead & Matched-Attenuation A/B/C Benchmark Suite
 *
 * Modes:
 *   npm run benchmark:quick  (--quick) — Fast 48 kHz matrix (1 rep, 1.0 s signal)
 *   npm run benchmark                  — Standard 48 kHz A/B/C matrix + Mode C breakdown +
 *                                        Matched-Attenuation A/B/C evaluation + Golden parity +
 *                                        JSON export to benchmarks/m2_2_results.json
 *   npm run benchmark:full   (--full)  — Complete matrix: 44.1 / 48 / 96 kHz, FFT 1024 / 2048 / 4096,
 *                                        blocks 64 / 128 / 256 / 512, Modes A, B & C,
 *                                        telemetry (full / scalar / off), Mode C per-module profiling,
 *                                        matched-attenuation A/B/C stems, Golden parity, JSON export.
 *
 * Scientific honesty rules:
 *   - Never hides or drops outliers (reports max, P99, and outlier counts > 2x P50).
 *   - Explicitly separates non-profiling total timings from per-module profiled timings.
 *   - Explicitly notes these are Node/V8 software timings, NOT hardware audio dropouts.
 *   - Matched-attenuation A/B/C comparison uses orthogonal ground-truth stems and binary-searched
 *     `amount` so algorithms are compared at equal sub-harmonic attenuation.
 */

import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { performance } from 'node:perf_hooks';
import { renderOffline } from '../src/audio/OfflineRenderer';
import { YinBackendMode } from '../src/dsp/analysis/pitch/YinDifferenceBackend';
import { NoiseFloorBackendMode } from '../src/dsp/analysis/spectral/NoiseFloorBackend';
import {
  evaluateCleanTransparency,
  evaluateCompositeStems,
  matchAttenuationAmount,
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
  const sum = values.reduce((a, b) => a + b, 0);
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
  };
}

/**
 * Measures non-profiling end-to-end frame timing and throughput (separating profiling overhead),
 * followed by an independent per-module profiled pass.
 */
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

  // Pass 2: Independent per-module profiled pass (isolated from non-profiling timing above)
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
      cTotalExclusive:
        (modSums.cLattice + modSums.cTracker + modSums.cVibrato + modSums.cEvidence + modSums.cMask) *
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

  // Warmup 48 quanta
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

interface MatchedScenarioResult {
  scenarioId: string;
  description: string;
  targetSubAttenDb: number | null;
  modeA: StemEvaluationReport;
  modeB: StemEvaluationReport;
  modeC: StemEvaluationReport;
}

/**
 * M2.2 Section 19 — Objective A vs B vs C comparison at matched sub-harmonic attenuation
 * using orthogonal ground-truth stems + clean voice transparency scenarios.
 */
function runMatchedAttenuationComparison() {
  const sr = 48000;
  const results: MatchedScenarioResult[] = [];

  const roughScenarios: Array<{
    id: string;
    description: string;
    targetSubAttenDb: number;
    subType: 'f0_2' | 'f0_3' | 'isolated';
    subLevel: number;
    noise: number;
    vibCents: number;
    vibRate: number;
    extraModeC?: Partial<VeludoParameters>;
  }> = [
    {
      id: 'f0_2_rough_breathy',
      description: 'Period doubling (f0/2) + pink breath noise (0.14) — matched 10 dB sub-harmonic reduction',
      targetSubAttenDb: 10.0,
      subType: 'f0_2',
      subLevel: 0.45,
      noise: 0.14,
      vibCents: 0,
      vibRate: 5.0,
    },
    {
      id: 'f0_3_rough_breathy',
      description: 'Period tripling (f0/3) + pink breath noise (0.14) — matched 10 dB sub-harmonic reduction',
      targetSubAttenDb: 10.0,
      subType: 'f0_3',
      subLevel: 0.45,
      noise: 0.14,
      vibCents: 0,
      vibRate: 5.0,
    },
    {
      id: 'f0_3_rough_vibrato_80c',
      description: 'Period tripling (f0/3) + 80c vibrato + breath (0.10) — matched 8 dB sub-harmonic reduction',
      targetSubAttenDb: 8.0,
      subType: 'f0_3',
      subLevel: 0.45,
      noise: 0.10,
      vibCents: 80,
      vibRate: 5.6,
    },
    {
      id: 'isolated_subharmonic_breathy',
      description: 'Isolated 2.5*f0 sub-harmonic + breath (0.14) — matched 10 dB sub-harmonic reduction',
      targetSubAttenDb: 10.0,
      subType: 'isolated',
      subLevel: 0.50,
      noise: 0.14,
      vibCents: 0,
      vibRate: 5.0,
      extraModeC: { latticeConfidence: 15, selectivity: 50 },
    },
  ];

  for (const sc of roughScenarios) {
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
      seed: 2222,
    });

    const baseCommon: Partial<VeludoParameters> = {
      ...DEFAULT_PARAMETERS,
      adaptive: 0, // Controlled manual attenuation so binary search directly matches target dB
      residualPreserve: 0,
      fftSize: 2048,
      windowType: 'kaiser',
    };

    const modeA = matchAttenuationAmount(
      stems.mix,
      stems.harmonicStem,
      stems.subHarmonicStem,
      stems.residualStem,
      stems.transientStem,
      sr,
      { ...baseCommon, algorithm: 'A' },
      sc.targetSubAttenDb
    );
    const modeB = matchAttenuationAmount(
      stems.mix,
      stems.harmonicStem,
      stems.subHarmonicStem,
      stems.residualStem,
      stems.transientStem,
      sr,
      { ...baseCommon, algorithm: 'B' },
      sc.targetSubAttenDb
    );
    const modeC = matchAttenuationAmount(
      stems.mix,
      stems.harmonicStem,
      stems.subHarmonicStem,
      stems.residualStem,
      stems.transientStem,
      sr,
      { ...baseCommon, algorithm: 'C', ...(sc.extraModeC ?? {}) },
      sc.targetSubAttenDb
    );

    results.push({
      scenarioId: sc.id,
      description: sc.description,
      targetSubAttenDb: sc.targetSubAttenDb,
      modeA,
      modeB,
      modeC,
    });
  }

  // Clean voice transparency scenarios (default adaptive=75, amount=65)
  const cleanScenarios: Array<{
    id: string;
    description: string;
    noise: number;
    vibCents: number;
  }> = [
    {
      id: 'clean_vibrato_100c',
      description: 'Clean expressive voice with 100c vibrato (default adaptive=75, amount=65)',
      noise: 0.0,
      vibCents: 100,
    },
    {
      id: 'clean_breathy_voice',
      description: 'Clean breathy voice with 0.16 pink breath noise (default adaptive=75, amount=65)',
      noise: 0.16,
      vibCents: 20,
    },
  ];

  const cleanReports: Array<{
    scenarioId: string;
    description: string;
    modeA: ReturnType<typeof evaluateCleanTransparency>;
    modeB: ReturnType<typeof evaluateCleanTransparency>;
    modeC: ReturnType<typeof evaluateCleanTransparency>;
  }> = [];

  for (const cs of cleanScenarios) {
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
    const baseClean: Partial<VeludoParameters> = {
      ...DEFAULT_PARAMETERS,
      amount: 65,
      adaptive: 75,
      fftSize: 2048,
      windowType: 'kaiser',
    };
    cleanReports.push({
      scenarioId: cs.id,
      description: cs.description,
      modeA: evaluateCleanTransparency(stems.mix, sr, { ...baseClean, algorithm: 'A' }),
      modeB: evaluateCleanTransparency(stems.mix, sr, { ...baseClean, algorithm: 'B' }),
      modeC: evaluateCleanTransparency(stems.mix, sr, { ...baseClean, algorithm: 'C' }),
    });
  }

  // Also record fixed-amount (amount=80, adaptive=60, residualPreserve=70 default user settings) on f0/3 breathy
  const defaultStems = generateCompositeWithStems({
    sampleRate: sr,
    durationSec: 1.0,
    f0: 220,
    subHarmonicType: 'f0_3',
    subHarmonicLevel: 0.45,
    noiseAmount: 0.14,
    vibratoDepthCents: 35,
    vibratoRateHz: 5.3,
    spectralEnvelope: 'formant_a',
    seed: 4444,
  });
  const defaultSettingComparison = {
    scenarioId: 'default_params_f0_3_vibrato_breathy',
    description: 'Default user settings (amount=75, adaptive=75, residualPreserve=70) on f0/3 + 35c vibrato + breath',
    targetSubAttenDb: null,
    modeA: evaluateCompositeStems(
      defaultStems.mix,
      defaultStems.harmonicStem,
      defaultStems.subHarmonicStem,
      defaultStems.residualStem,
      defaultStems.transientStem,
      sr,
      { ...DEFAULT_PARAMETERS, algorithm: 'A', amount: 75 }
    ),
    modeB: evaluateCompositeStems(
      defaultStems.mix,
      defaultStems.harmonicStem,
      defaultStems.subHarmonicStem,
      defaultStems.residualStem,
      defaultStems.transientStem,
      sr,
      { ...DEFAULT_PARAMETERS, algorithm: 'B', amount: 75 }
    ),
    modeC: evaluateCompositeStems(
      defaultStems.mix,
      defaultStems.harmonicStem,
      defaultStems.subHarmonicStem,
      defaultStems.residualStem,
      defaultStems.transientStem,
      sr,
      { ...DEFAULT_PARAMETERS, algorithm: 'C', amount: 75 }
    ),
  };

  return { matchedRough: results, cleanTransparency: cleanReports, defaultSettingComparison };
}

function main() {
  const args = new Set(process.argv.slice(2));
  const isQuick = args.has('--quick');
  const isFull = args.has('--full');
  const modeLabel = isQuick ? 'QUICK' : isFull ? 'FULL' : 'STANDARD';

  const envInfo = {
    milestone: 'M2.2',
    mode: modeLabel,
    timestamp: new Date().toISOString(),
    nodeVersion: process.version,
    platform: process.platform,
    arch: process.arch,
    cpuModel: os.cpus()[0]?.model ?? 'unknown',
    cpuCores: os.cpus().length,
  };

  console.log('========================================================================');
  console.log(`VELUDO M2.2 — Mode C & A/B/C Benchmark Suite (${modeLabel})`);
  console.log(
    `Node ${envInfo.nodeVersion} · ${envInfo.platform}/${envInfo.arch} · ${envInfo.cpuCores} cores (${envInfo.cpuModel})`
  );
  console.log('NOTE: Software timings in Node/V8 (NOT measured hardware audio dropouts).');
  console.log('========================================================================\n');

  const durationSec = isQuick ? 1.0 : 2.0;
  const reps = isQuick ? 1 : isFull ? 3 : 2;
  const sampleRates = isFull ? [44100, 48000, 96000] : [48000];
  const fftSizes: SupportedFFTSize[] = [1024, 2048, 4096];
  const algos: SweetnessAlgorithm[] = isQuick ? ['B', 'C'] : ['A', 'B', 'C'];

  const frameResults: ReturnType<typeof runFrameBenchmark>[] = [];
  const modeCOverheadSummary: Array<{
    sampleRate: number;
    fftSize: SupportedFFTSize;
    modeBMeanMs: number;
    modeCMeanMs: number;
    deltaModeCvsBMs: number;
    modeCExclusiveProfiledMs: number;
    targetUnder020Ms: boolean | null;
  }> = [];
  const streamingResults: ReturnType<typeof runStreamingQuantumBenchmark>[] = [];

  for (const sr of sampleRates) {
    const phraseSig = generateSignal({
      type: 'formant_vowel',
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
      `--- 1. Offline Frame A / B / C Matrix @ ${sr} Hz (${durationSec}s, ${reps} rep(s), O/O backend) ---`
    );
    for (const fftSize of fftSizes) {
      let modeBMean = 0;
      let modeCMean = 0;
      let modeCExcl = 0;

      for (const algo of algos) {
        const combosForAlgo =
          !isQuick && sr === 48000 && algo === 'B' ? [COMBOS[0], COMBOS[3]] : [COMBOS[3]];
        for (const combo of combosForAlgo) {
          const r = runFrameBenchmark(phraseSig.samples, sr, fftSize, algo, combo, reps);
          frameResults.push(r);
          if (combo.id === 'O/O' && algo === 'B') modeBMean = r.frameStats.mean;
          if (combo.id === 'O/O' && algo === 'C') {
            modeCMean = r.frameStats.mean;
            modeCExcl = r.moduleMeanMs.cTotalExclusive;
          }
          console.log(
            `SR ${sr} FFT ${fftSize} Mode ${algo} [${combo.id}]: ` +
              `mean=${r.frameStats.mean.toFixed(3)}ms p50=${r.frameStats.p50.toFixed(3)}ms ` +
              `p95=${r.frameStats.p95.toFixed(3)}ms p99=${r.frameStats.p99.toFixed(3)}ms ` +
              `max=${r.frameStats.max.toFixed(3)}ms (out>${r.frameStats.outliersOver2xP50}) ` +
              `| RT=${r.rtFactor.toFixed(1)}x`
          );
          if (algo === 'C') {
            const m = r.moduleMeanMs;
            console.log(
              `   Mode C Modules(ms): lattice=${m.cLattice.toFixed(4)} tracker=${m.cTracker.toFixed(4)} ` +
                `vibrato=${m.cVibrato.toFixed(4)} evidence=${m.cEvidence.toFixed(4)} ` +
                `mask=${m.cMask.toFixed(4)} | cTotal=${m.cTotalExclusive.toFixed(4)}`
            );
          }
        }
      }

      if (modeBMean > 0 && modeCMean > 0) {
        const delta = modeCMean - modeBMean;
        modeCOverheadSummary.push({
          sampleRate: sr,
          fftSize,
          modeBMeanMs: modeBMean,
          modeCMeanMs: modeCMean,
          deltaModeCvsBMs: delta,
          modeCExclusiveProfiledMs: modeCExcl,
          targetUnder020Ms: fftSize === 2048 ? delta < 0.20 : null,
        });
        console.log(
          `   => Mode C vs B delta @ ${sr} Hz FFT ${fftSize}: ${delta >= 0 ? '+' : ''}${delta.toFixed(4)} ms ` +
            `(profiled C-exclusive=${modeCExcl.toFixed(4)} ms)`
        );
      }
    }

    // Streaming Quantum Benchmark (Mode B & Mode C under O/O)
    const blockSizes = isFull && sr === 48000 ? [64, 128, 256, 512] : [128];
    console.log(`\n--- 2. Streaming Quantum Benchmark @ ${sr} Hz (O/O) ---`);
    for (const bs of blockSizes) {
      for (const fftSize of fftSizes) {
        for (const algo of (['B', 'C'] as SweetnessAlgorithm[])) {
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
            `SR ${sr} Q=${bs} (budget=${r.budgetMs.toFixed(3)}ms) FFT ${fftSize} Mode ${algo} [O/O] full: ` +
              `mean=${r.stats.mean.toFixed(3)}ms p95=${r.stats.p95.toFixed(3)}ms ` +
              `p99=${r.stats.p99.toFixed(3)}ms max=${r.stats.max.toFixed(3)}ms ` +
              `| exceeded=${r.exceededCount}/${r.totalQuanta} (${r.exceededPct.toFixed(2)}%)`
          );
        }
      }
    }

    // Telemetry mode impact at 48 kHz for Mode C (FFT 2048 & 4096 under O/O)
    if (sr === 48000) {
      console.log('\n--- 3. Mode C Telemetry Mode Impact @ 48 kHz (128-sample quantum, O/O) ---');
      for (const fftSize of [2048, 4096] as SupportedFFTSize[]) {
        for (const tMode of ['full', 'scalar', 'off'] as TelemetryMode[]) {
          const r = runStreamingQuantumBenchmark(
            phraseSig.samples,
            sr,
            fftSize,
            'C',
            COMBOS[3],
            128,
            tMode
          );
          streamingResults.push(r);
          console.log(
            `FFT ${fftSize} Mode C [O/O] telemetry=${tMode.padEnd(6)}: ` +
              `mean=${r.stats.mean.toFixed(3)}ms p95=${r.stats.p95.toFixed(3)}ms ` +
              `p99=${r.stats.p99.toFixed(3)}ms max=${r.stats.max.toFixed(3)}ms ` +
              `| exceeded=${r.exceededCount}/${r.totalQuanta} (${r.exceededPct.toFixed(2)}%)`
          );
        }
      }
    }
  }

  // Section 19: Matched-Attenuation A vs B vs C Evaluation
  const abcComparison = isQuick ? null : runMatchedAttenuationComparison();
  if (abcComparison) {
    console.log('\n--- 4. Matched-Attenuation Objective Comparison: Mode A vs B vs C (Section 19) ---');
    for (const sc of abcComparison.matchedRough) {
      console.log(`Scenario: ${sc.scenarioId} (target=${sc.targetSubAttenDb} dB)`);
      for (const r of [sc.modeA, sc.modeB, sc.modeC]) {
        console.log(
          `  Mode ${r.algorithm} (amt=${r.amount.toFixed(1)}%): subAtten=${r.subHarmonicReductionDb.toFixed(2)}dB ` +
            `| harmDelta=${r.harmonicPreservationDb.toFixed(2)}dB | residDelta=${r.residualPreservationDb.toFixed(2)}dB ` +
            `| SDR=${r.sdrVsCleanTargetDb.toFixed(2)}dB | affectedBins=${r.meanAffectedBinsPct.toFixed(1)}%`
        );
      }
    }
    console.log('\nClean Voice Transparency (amount=65, adaptive=75):');
    for (const cs of abcComparison.cleanTransparency) {
      console.log(`Scenario: ${cs.scenarioId}`);
      for (const r of [cs.modeA, cs.modeB, cs.modeC]) {
        console.log(
          `  Mode ${r.algorithm}: rmsErr=${r.rmsErrorDb.toFixed(2)}dBFS | meanAlpha=${r.meanEffectiveAlpha.toFixed(3)} ` +
            `| residDelta=${r.residualEnergyDeltaDb.toFixed(2)}dB | affectedBins=${r.meanAffectedBinsPct.toFixed(1)}%`
        );
      }
    }
  }

  // Golden Fixtures Parity Table
  const goldenRows = isQuick ? [] : evaluateGoldenFixtureParity();
  if (goldenRows.length > 0) {
    console.log('\n--- 5. Frozen M1.1 Golden Fixtures Parity (8 Fixtures — Untouched) ---');
    for (const row of goldenRows) {
      console.log(
        `${row.fixtureId.padEnd(28)} | R/R SHA=${row.rrShaMatch ? 'EXACT' : 'DIFF '} | ` +
          `R/O SHA=${row.roShaMatch ? 'EXACT' : 'DIFF '} | ` +
          `O/O rms=${row.ooLinearRms.toExponential(2)} max=${row.ooMaxAbs.toExponential(2)}`
      );
    }
  }

  // Export JSON report (except in --quick)
  if (!isQuick) {
    const outDir = path.resolve(process.cwd(), 'benchmarks');
    fs.mkdirSync(outDir, { recursive: true });
    const outPath = path.join(outDir, 'm2_2_results.json');
    fs.writeFileSync(
      outPath,
      JSON.stringify(
        {
          envInfo,
          frameResults,
          modeCOverheadSummary,
          streamingResults,
          abcComparison,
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
