/**
 * VELUDO M2.1 — Reproducible DSP & Streaming Quantum Benchmark Suite (Section 12)
 *
 * Modes:
 *   npm run benchmark:quick  (--quick) — Fast 48 kHz 4-way matrix (1 rep, 1.0 s signal)
 *   npm run benchmark                  — Standard 48 kHz 4-way matrix + Golden parity + JSON export
 *   npm run benchmark:full   (--full)  — Complete matrix: 44.1 / 48 / 96 kHz, FFT 1024 / 2048 / 4096,
 *                                        blocks 64 / 128 / 256 / 512, Mode A & B, 4 backend combos
 *                                        (R/R, O/R, R/O, O/O), telemetry (full / scalar / off),
 *                                        separated profiling vs non-profiling runs, explicit outlier
 *                                        reporting, approx heap delta, and JSON export.
 *
 * Scientific honesty rules:
 *   - Never hides or drops outliers (reports max, P99, and outlier counts > 2x P50).
 *   - Explicitly separates non-profiling total timings from per-module profiled timings.
 *   - Explicitly notes these are Node/V8 software timings, NOT hardware audio dropouts.
 */

import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { performance } from 'node:perf_hooks';
import { renderOffline } from '../src/audio/OfflineRenderer';
import { YinBackendMode } from '../src/dsp/analysis/pitch/YinDifferenceBackend';
import { NoiseFloorBackendMode } from '../src/dsp/analysis/spectral/NoiseFloorBackend';
import { percentile } from '../src/dsp/analysis/ValidationMetrics';
import { SupportedFFTSize } from '../src/dsp/core/STFT';
import { ModuleTimingsMs, TelemetryMode } from '../src/dsp/engine/Diagnostics';
import { DEFAULT_PARAMETERS, VeludoParameters } from '../src/dsp/engine/Parameters';
import { VeludoEngine } from '../src/dsp/engine/VeludoEngine';
import { generateSignal } from '../src/dsp/signals/SignalLabGenerator';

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

/**
 * Measures non-profiling end-to-end frame timing and throughput (separating profiling overhead!),
 * followed by an independent per-module profiled pass.
 */
function runFrameBenchmark(
  samples: Float32Array,
  sampleRate: number,
  fftSize: SupportedFFTSize,
  algorithm: 'A' | 'B',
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
        frameTimes.push(eng.diagnostics.frameProcessTimeMs);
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
  const modSums: ModuleTimingsMs = {
    peaks: 0,
    pitch: 0,
    voicing: 0,
    classify: 0,
    roughness: 0,
    transient: 0,
    adaptive: 0,
    transform: 0,
  };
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
    },
  };
}

function runStreamingQuantumBenchmark(
  samples: Float32Array,
  sampleRate: number,
  fftSize: SupportedFFTSize,
  algorithm: 'A' | 'B',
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

function main() {
  const args = new Set(process.argv.slice(2));
  const isQuick = args.has('--quick');
  const isFull = args.has('--full');
  const modeLabel = isQuick ? 'QUICK' : isFull ? 'FULL' : 'STANDARD';

  const envInfo = {
    mode: modeLabel,
    timestamp: new Date().toISOString(),
    nodeVersion: process.version,
    platform: process.platform,
    arch: process.arch,
    cpuModel: os.cpus()[0]?.model ?? 'unknown',
    cpuCores: os.cpus().length,
  };

  console.log('========================================================================');
  console.log(`VELUDO M2.1 — DSP Optimization Benchmark Suite (${modeLabel})`);
  console.log(
    `Node ${envInfo.nodeVersion} · ${envInfo.platform}/${envInfo.arch} · ${envInfo.cpuCores} cores (${envInfo.cpuModel})`
  );
  console.log('NOTE: Software timings in Node/V8 (NOT measured hardware audio dropouts).');
  console.log('========================================================================\n');

  const durationSec = isQuick ? 1.0 : 2.0;
  const reps = isQuick ? 1 : isFull ? 3 : 2;
  const sampleRates = isFull ? [44100, 48000, 96000] : [48000];
  const fftSizes: SupportedFFTSize[] = [1024, 2048, 4096];
  const algos: Array<'A' | 'B'> = isQuick ? ['B'] : ['A', 'B'];

  const frameResults: ReturnType<typeof runFrameBenchmark>[] = [];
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

    console.log(`--- 1. Offline Frame 4-Way Matrix @ ${sr} Hz (${durationSec}s, ${reps} rep(s), non-profiling + profiled) ---`);
    for (const fftSize of fftSizes) {
      for (const algo of algos) {
        const refRow = runFrameBenchmark(phraseSig.samples, sr, fftSize, algo, COMBOS[0], reps);
        frameResults.push(refRow);
        for (const combo of COMBOS) {
          const r =
            combo.id === 'R/R'
              ? refRow
              : runFrameBenchmark(phraseSig.samples, sr, fftSize, algo, combo, reps);
          if (combo.id !== 'R/R') frameResults.push(r);
          const speedup = refRow.frameStats.mean / Math.max(0.001, r.frameStats.mean);
          console.log(
            `SR ${sr} FFT ${fftSize} Mode ${algo} [${combo.id}]: ` +
              `mean=${r.frameStats.mean.toFixed(3)}ms p50=${r.frameStats.p50.toFixed(3)}ms ` +
              `p95=${r.frameStats.p95.toFixed(3)}ms p99=${r.frameStats.p99.toFixed(3)}ms ` +
              `max=${r.frameStats.max.toFixed(3)}ms (out>${r.frameStats.outliersOver2xP50}) ` +
              `| RT=${r.rtFactor.toFixed(1)}x | ${speedup.toFixed(2)}x`
          );
          if (algo === 'B') {
            const m = r.moduleMeanMs;
            console.log(
              `   Modules(ms): peaks=${m.peaks.toFixed(3)} pitch=${m.pitch.toFixed(3)} ` +
                `voicing=${m.voicing.toFixed(3)} classify=${m.classify.toFixed(3)} ` +
                `rough=${m.roughness.toFixed(3)} trans=${m.transient.toFixed(3)} ` +
                `eac=${m.adaptive.toFixed(3)} xform=${m.transform.toFixed(3)}`
            );
          }
        }
      }
    }

    // Streaming Quantum Benchmark (128-sample budget + additional blocks in --full)
    const blockSizes = isFull && sr === 48000 ? [64, 128, 256, 512] : [128];
    console.log(`\n--- 2. Streaming Quantum Benchmark @ ${sr} Hz ---`);
    for (const bs of blockSizes) {
      const combosToTest = bs === 128 ? [COMBOS[0], COMBOS[3]] : [COMBOS[3]];
      for (const fftSize of fftSizes) {
        for (const combo of combosToTest) {
          const r = runStreamingQuantumBenchmark(
            phraseSig.samples,
            sr,
            fftSize,
            'B',
            combo,
            bs,
            'full'
          );
          streamingResults.push(r);
          console.log(
            `SR ${sr} Q=${bs} (budget=${r.budgetMs.toFixed(3)}ms) FFT ${fftSize} [${combo.id}] full: ` +
              `mean=${r.stats.mean.toFixed(3)}ms p95=${r.stats.p95.toFixed(3)}ms ` +
              `p99=${r.stats.p99.toFixed(3)}ms max=${r.stats.max.toFixed(3)}ms ` +
              `| exceeded=${r.exceededCount}/${r.totalQuanta} (${r.exceededPct.toFixed(2)}%)`
          );
        }
      }
    }

    // Telemetry mode impact at 48 kHz (FFT 2048 & 4096 under O/O)
    if (sr === 48000) {
      console.log('\n--- 3. Telemetry Mode Impact @ 48 kHz (128-sample quantum, O/O) ---');
      for (const fftSize of [2048, 4096] as SupportedFFTSize[]) {
        for (const tMode of ['full', 'scalar', 'off'] as TelemetryMode[]) {
          const r = runStreamingQuantumBenchmark(
            phraseSig.samples,
            sr,
            fftSize,
            'B',
            COMBOS[3],
            128,
            tMode
          );
          streamingResults.push(r);
          console.log(
            `FFT ${fftSize} [O/O] telemetry=${tMode.padEnd(6)}: ` +
              `mean=${r.stats.mean.toFixed(3)}ms p95=${r.stats.p95.toFixed(3)}ms ` +
              `p99=${r.stats.p99.toFixed(3)}ms max=${r.stats.max.toFixed(3)}ms ` +
              `| exceeded=${r.exceededCount}/${r.totalQuanta} (${r.exceededPct.toFixed(2)}%)`
          );
        }
      }
    }
  }

  // Golden Fixtures Parity Table
  const goldenRows = isQuick ? [] : evaluateGoldenFixtureParity();
  if (goldenRows.length > 0) {
    console.log('\n--- 4. Frozen M1.1 Golden Fixtures Parity (8 Fixtures) ---');
    for (const row of goldenRows) {
      console.log(
        `${row.fixtureId.padEnd(28)} | R/R SHA=${row.rrShaMatch ? 'EXACT' : 'DIFF '} | ` +
          `R/O SHA=${row.roShaMatch ? 'EXACT' : 'DIFF '} | ` +
          `O/R rms=${row.orLinearRms.toExponential(2)} max=${row.orMaxAbs.toExponential(2)} | ` +
          `O/O rms=${row.ooLinearRms.toExponential(2)} max=${row.ooMaxAbs.toExponential(2)}`
      );
    }
  }

  // Export JSON report (except in --quick)
  if (!isQuick) {
    const outDir = path.resolve(process.cwd(), 'benchmarks');
    fs.mkdirSync(outDir, { recursive: true });
    const outPath = path.join(outDir, 'm2_1_results.json');
    fs.writeFileSync(
      outPath,
      JSON.stringify(
        {
          envInfo,
          frameResults,
          streamingResults,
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
