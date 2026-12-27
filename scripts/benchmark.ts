/**
 * VELUDO M1.1 — Dedicated Performance & Quality Benchmark Suite
 *
 * Implements two independent measurement systems per M1.1 Section 8:
 *   8.1 Offline DSP Benchmarks (frame timings, P50/P95/P99, throughput, RT factor, per-module timings)
 *   8.2 Streaming Quantum Benchmarks (128/256-sample quantum total processBlock() time,
 *       deadline exceedance counts vs quantum budget, and telemetry mode comparison)
 *
 * Also prints M1 baseline parity hashes, Mode B selectivity audit, and Clean Signal Transparency
 * metrics so documentation (`docs/M1_1_RESULTS.md`) reflects exact executed measurements.
 *
 * Usage: npm run benchmark
 */

import crypto from 'node:crypto';
import { performance } from 'node:perf_hooks';
import { renderOffline } from '../src/audio/OfflineRenderer';
import {
  evaluateCleanTransparency,
  measureIndividualPartials,
  percentile,
} from '../src/dsp/analysis/ValidationMetrics';
import { SupportedFFTSize } from '../src/dsp/core/STFT';
import { ModuleTimingsMs, TelemetryMode } from '../src/dsp/engine/Diagnostics';
import { DEFAULT_PARAMETERS, VeludoParameters } from '../src/dsp/engine/Parameters';
import { VeludoEngine } from '../src/dsp/engine/VeludoEngine';
import { generateSignal } from '../src/dsp/signals/SignalLabGenerator';

function sha256Float32(arr: Float32Array): string {
  const bytes = Buffer.from(arr.buffer, arr.byteOffset, arr.byteLength);
  return crypto.createHash('sha256').update(bytes).digest('hex');
}

function summarize(values: number[]) {
  const sorted = [...values].sort((a, b) => a - b);
  const sum = values.reduce((a, b) => a + b, 0);
  return {
    count: values.length,
    mean: values.length > 0 ? sum / values.length : 0,
    p50: percentile(sorted, 50),
    p95: percentile(sorted, 95),
    p99: percentile(sorted, 99),
    max: sorted.length > 0 ? sorted[sorted.length - 1] : 0,
  };
}

function runOfflineFrameBenchmark(
  samples: Float32Array,
  sampleRate: number,
  fftSize: SupportedFFTSize,
  algorithm: 'A' | 'B'
) {
  const params: Partial<VeludoParameters> = {
    ...DEFAULT_PARAMETERS,
    fftSize,
    algorithm,
    amount: 75,
    adaptive: 75,
  };

  // Warmup JIT
  const warmupEngine = new VeludoEngine(sampleRate, params);
  warmupEngine.setTelemetryMode('scalar');
  const warmOut = new Float32Array(512);
  for (let off = 0; off + 512 <= Math.min(samples.length, 16384); off += 512) {
    warmupEngine.processBlock(samples.subarray(off, off + 512), warmOut, 512);
  }

  // Measured run with per-module profiling
  const engine = new VeludoEngine(sampleRate, params);
  engine.setTelemetryMode('scalar');
  engine.setModuleProfiling(true);
  const hop = engine.hopSize;
  const out = new Float32Array(hop);

  const frameTimes: number[] = [];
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

  const tTotalStart = performance.now();
  let lastFrameIdx = -1;
  for (let off = 0; off + hop <= samples.length; off += hop) {
    engine.processBlock(samples.subarray(off, off + hop), out, hop);
    if (engine.diagnostics.frameIndex !== lastFrameIdx) {
      lastFrameIdx = engine.diagnostics.frameIndex;
      frameTimes.push(engine.diagnostics.frameProcessTimeMs);
      const m = engine.getModuleTimings();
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
  const totalElapsedMs = performance.now() - tTotalStart;
  const audioDurMs = (samples.length / sampleRate) * 1000.0;
  const stats = summarize(frameTimes);
  const frames = Math.max(1, frameTimes.length);

  return {
    fftSize,
    algorithm,
    hopSize: hop,
    hopBudgetMs: (hop / sampleRate) * 1000.0,
    totalElapsedMs,
    rtFactor: audioDurMs / Math.max(0.001, totalElapsedMs),
    frameStats: stats,
    moduleMeanMs: {
      peaks: modSums.peaks / frames,
      pitch: modSums.pitch / frames,
      voicing: modSums.voicing / frames,
      classify: modSums.classify / frames,
      roughness: modSums.roughness / frames,
      transient: modSums.transient / frames,
      adaptive: modSums.adaptive / frames,
      transform: modSums.transform / frames,
    },
  };
}

function runStreamingQuantumBenchmark(
  samples: Float32Array,
  sampleRate: number,
  fftSize: SupportedFFTSize,
  algorithm: 'A' | 'B',
  quantumSize: number,
  telemetryMode: TelemetryMode
) {
  const params: Partial<VeludoParameters> = {
    ...DEFAULT_PARAMETERS,
    fftSize,
    algorithm,
    amount: 75,
    adaptive: 75,
  };

  const engine = new VeludoEngine(sampleRate, params);
  engine.setTelemetryMode(telemetryMode);
  engine.setStructuralLock(true);

  const inQ = new Float32Array(quantumSize);
  const outQ = new Float32Array(quantumSize);
  const budgetMs = (quantumSize / sampleRate) * 1000.0;

  // Warmup 32 quanta
  for (let i = 0; i < 32; i++) {
    inQ.set(samples.subarray((i * quantumSize) % (samples.length - quantumSize), ((i * quantumSize) % (samples.length - quantumSize)) + quantumSize));
    engine.processBlock(inQ, outQ, quantumSize);
  }
  engine.reset();

  const quantumTimes: number[] = [];
  let exceededCount = 0;

  for (let off = 0; off + quantumSize <= samples.length; off += quantumSize) {
    inQ.set(samples.subarray(off, off + quantumSize));
    const t0 = performance.now();
    engine.processBlock(inQ, outQ, quantumSize);
    const dt = performance.now() - t0;
    quantumTimes.push(dt);
    if (dt > budgetMs) {
      exceededCount++;
    }
  }

  return {
    fftSize,
    algorithm,
    quantumSize,
    telemetryMode,
    budgetMs,
    hopEveryNQuanta: (fftSize >>> 2) / quantumSize,
    exceededCount,
    totalQuanta: quantumTimes.length,
    exceededPct: (exceededCount / Math.max(1, quantumTimes.length)) * 100.0,
    stats: summarize(quantumTimes),
  };
}

function main() {
  const sr = 48000;
  console.log('====================================================================');
  console.log('VELUDO M1.1 — DSP & Real-Time Quantum Benchmark Suite');
  console.log(`Node ${process.version} · Sample Rate ${sr} Hz`);
  console.log('NOTE: Software timing measurements in Node/V8 (NOT measured hardware audio dropouts).');
  console.log('====================================================================\n');

  // 1. M1 Baseline Parity Verification (exact M1 freeze fixture)
  const baselineSig = generateSignal({
    type: 'period_tripling',
    sampleRate: sr,
    durationSec: 1.0,
    f0: 220,
    subHarmonicLevel: 0.45,
    noiseAmount: 0.0,
    vibratoDepthCents: 0,
    vibratoRateHz: 5,
    spectralEnvelope: 'vocal_slope',
    seed: 1337,
  });

  console.log('--- 1. M1 vs M1.1 Baseline Parity (period_tripling, 220 Hz, seed=1337) ---');
  console.log(`Input SHA-256 (prefix): ${sha256Float32(baselineSig.samples).slice(0, 16)}`);
  for (const algo of ['A', 'B'] as const) {
    const res = renderOffline(
      baselineSig.samples,
      sr,
      {
        algorithm: algo,
        amount: 100,
        adaptive: 0,
        residualPreserve: 0,
        fftSize: 2048,
      },
      512,
      true
    );
    const partials = measureIndividualPartials(
      baselineSig.samples,
      res.samples,
      sr,
      220,
      3,
      0.45,
      2500
    );
    console.log(
      `Mode ${algo}: outHash=${sha256Float32(res.samples).slice(0, 16)} | ` +
        `subAttenMean=${partials.subHarmonicMeanAttenDb.toFixed(2)} dB (min=${partials.subHarmonicMinAttenDb.toFixed(2)} dB) | ` +
        `harmMeanDelta=${partials.harmonicMeanDeltaDb >= 0 ? '+' : ''}${partials.harmonicMeanDeltaDb.toFixed(2)} dB (maxAbs=${partials.harmonicMaxAbsDeltaDb.toFixed(2)} dB) | ` +
        `RT=${res.realtimeFactor.toFixed(2)}x`
    );
  }

  // 2. Offline DSP Benchmark (8.1)
  const phraseSig = generateSignal({
    type: 'formant_vowel',
    sampleRate: sr,
    durationSec: 2.0,
    f0: 220,
    subHarmonicLevel: 0.45,
    noiseAmount: 0.06,
    vibratoDepthCents: 30,
    vibratoRateHz: 5.2,
    spectralEnvelope: 'formant_a',
    seed: 1337,
  });

  console.log('\n--- 2. Offline DSP Frame Benchmark (Section 8.1 — formant_vowel 2.0s @ 48 kHz) ---');
  for (const fftSize of [1024, 2048, 4096] as SupportedFFTSize[]) {
    for (const algo of ['A', 'B'] as const) {
      const r = runOfflineFrameBenchmark(phraseSig.samples, sr, fftSize, algo);
      console.log(
        `FFT ${fftSize} Mode ${algo} (hopBudget=${r.hopBudgetMs.toFixed(2)}ms): ` +
          `mean=${r.frameStats.mean.toFixed(3)}ms p50=${r.frameStats.p50.toFixed(3)}ms ` +
          `p95=${r.frameStats.p95.toFixed(3)}ms p99=${r.frameStats.p99.toFixed(3)}ms ` +
          `max=${r.frameStats.max.toFixed(3)}ms | RT=${r.rtFactor.toFixed(2)}x`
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

  // 3. Streaming Quantum Benchmark (8.2)
  console.log('\n--- 3. Streaming 128-Sample Quantum Benchmark (Section 8.2 — budget = 2.667 ms) ---');
  for (const fftSize of [1024, 2048, 4096] as SupportedFFTSize[]) {
    const r = runStreamingQuantumBenchmark(phraseSig.samples, sr, fftSize, 'B', 128, 'full');
    console.log(
      `FFT ${fftSize} (hop every ${r.hopEveryNQuanta} quanta, telemetry=full): ` +
        `mean=${r.stats.mean.toFixed(3)}ms p50=${r.stats.p50.toFixed(3)}ms ` +
        `p95=${r.stats.p95.toFixed(3)}ms p99=${r.stats.p99.toFixed(3)}ms ` +
        `max=${r.stats.max.toFixed(3)}ms | exceeded=${r.exceededCount}/${r.totalQuanta} (${r.exceededPct.toFixed(1)}%)`
    );
  }

  console.log('\n--- 4. Telemetry Mode Impact (FFT 2048, Mode B, 128-sample quantum) ---');
  for (const mode of ['full', 'scalar', 'off'] as TelemetryMode[]) {
    const r = runStreamingQuantumBenchmark(phraseSig.samples, sr, 2048, 'B', 128, mode);
    console.log(
      `Telemetry=${mode.padEnd(6)}: mean=${r.stats.mean.toFixed(3)}ms p95=${r.stats.p95.toFixed(3)}ms ` +
        `p99=${r.stats.p99.toFixed(3)}ms max=${r.stats.max.toFixed(3)}ms | exceeded=${r.exceededCount}/${r.totalQuanta}`
    );
  }

  // 5. Clean Signal Transparency & Mode B Selectivity Audit
  console.log('\n--- 5. Clean Signal Transparency & Mode B Audit (DEFAULT_PARAMETERS: Amt=50%, EAC=75%) ---');
  const auditSignals = [
    {
      name: 'Pure Harmonic (220 Hz, /a/)',
      sig: generateSignal({
        type: 'pure_harmonic',
        sampleRate: sr,
        durationSec: 1.0,
        f0: 220,
        subHarmonicLevel: 0,
        noiseAmount: 0,
        vibratoDepthCents: 0,
        vibratoRateHz: 5,
        spectralEnvelope: 'formant_a',
        seed: 1337,
      }),
    },
    {
      name: 'Clean Vibrato (35c, 5.5Hz)',
      sig: generateSignal({
        type: 'vibrato',
        sampleRate: sr,
        durationSec: 1.0,
        f0: 260,
        subHarmonicLevel: 0,
        noiseAmount: 0,
        vibratoDepthCents: 35,
        vibratoRateHz: 5.5,
        spectralEnvelope: 'formant_a',
        seed: 1337,
      }),
    },
    {
      name: 'Wide Vibrato (120c, 6.5Hz)',
      sig: generateSignal({
        type: 'vibrato',
        sampleRate: sr,
        durationSec: 1.0,
        f0: 260,
        subHarmonicLevel: 0,
        noiseAmount: 0,
        vibratoDepthCents: 120,
        vibratoRateHz: 6.5,
        spectralEnvelope: 'formant_a',
        seed: 1337,
      }),
    },
    {
      name: 'Harmonic + Breath Noise (25%)',
      sig: generateSignal({
        type: 'harmonic_noise',
        sampleRate: sr,
        durationSec: 1.0,
        f0: 220,
        subHarmonicLevel: 0,
        noiseAmount: 0.25,
        vibratoDepthCents: 0,
        vibratoRateHz: 5,
        spectralEnvelope: 'formant_a',
        seed: 1337,
      }),
    },
    {
      name: 'Pink Noise (Unvoiced)',
      sig: generateSignal({
        type: 'pink_noise',
        sampleRate: sr,
        durationSec: 1.0,
        f0: 220,
        subHarmonicLevel: 0,
        noiseAmount: 1.0,
        vibratoDepthCents: 0,
        vibratoRateHz: 5,
        spectralEnvelope: 'flat',
        seed: 1337,
      }),
    },
    {
      name: 'Rough Period Tripling (45%)',
      sig: generateSignal({
        type: 'period_tripling',
        sampleRate: sr,
        durationSec: 1.0,
        f0: 220,
        subHarmonicLevel: 0.45,
        noiseAmount: 0.0,
        vibratoDepthCents: 0,
        vibratoRateHz: 5,
        spectralEnvelope: 'formant_a',
        seed: 1337,
      }),
    },
  ];

  for (const item of auditSignals) {
    const repA = evaluateCleanTransparency(item.sig.samples, sr, {
      ...DEFAULT_PARAMETERS,
      algorithm: 'A',
    });
    const repB = evaluateCleanTransparency(item.sig.samples, sr, {
      ...DEFAULT_PARAMETERS,
      algorithm: 'B',
    });
    console.log(
      `${item.name.padEnd(30)} | Mode A: alpha=${repA.meanEffectiveAlpha.toFixed(3)} rmsErr=${repA.rmsErrorDb.toFixed(1)}dB ` +
        `| Mode B: alpha=${repB.meanEffectiveAlpha.toFixed(3)} rmsErr=${repB.rmsErrorDb.toFixed(1)}dB resDelta=${repB.residualEnergyDeltaDb >= 0 ? '+' : ''}${repB.residualEnergyDeltaDb.toFixed(2)}dB`
    );
  }
}

main();
