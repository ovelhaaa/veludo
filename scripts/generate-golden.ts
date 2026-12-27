/**
 * VELUDO M1.1 — Deterministic Versioned Golden Fixtures Generator
 *
 * Generates reproducible, versioned JSON fixtures under `fixtures/golden/` containing:
 * - Full engine configuration & synthesis metadata (sampleRate, fftSize, windowType, blockSize, seed, params)
 * - Exact IEEE-754 little-endian Float32 input and expected output vectors (base64 encoded)
 * - SHA-256 digests of raw Float32 input/output byte streams (C++/WASM cross-language parity)
 * - Objective reference metrics for regression verification
 *
 * Usage: npm run generate:fixtures
 */

import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { renderOffline } from '../src/audio/OfflineRenderer';
import { computeRmsDb, computeRmsErrorDb } from '../src/dsp/analysis/ValidationMetrics';
import { DEFAULT_PARAMETERS, sanitizeParameters, VeludoParameters } from '../src/dsp/engine/Parameters';
import { VeludoEngine } from '../src/dsp/engine/VeludoEngine';
import { generateSignal, SignalLabConfig } from '../src/dsp/signals/SignalLabGenerator';

export interface GoldenFixture {
  schemaVersion: string;
  fixtureId: string;
  description: string;
  generatorVersion: string;
  sampleRate: number;
  fftSize: number;
  windowType: string;
  blockSize: number;
  latencySamples: number;
  compensateLatency: boolean;
  seed: number;
  signalConfig: SignalLabConfig;
  params: VeludoParameters;
  inputLength: number;
  outputLength: number;
  inputSha256: string;
  outputSha256: string;
  referenceMetrics: {
    inputRmsDb: number;
    outputRmsDb: number;
    diffFromInputRmsDb: number;
    peakAbsOutput: number;
    meanEffectiveAlpha: number;
    meanDetectedF0Hz: number;
  };
  inputSamplesBase64: string;
  expectedOutputSamplesBase64: string;
}

function sha256Float32(arr: Float32Array): string {
  const buf = Buffer.from(arr.buffer, arr.byteOffset, arr.byteLength);
  return crypto.createHash('sha256').update(buf).digest('hex');
}

function encodeFloat32Base64(arr: Float32Array): string {
  const buf = Buffer.from(arr.buffer, arr.byteOffset, arr.byteLength);
  return buf.toString('base64');
}

interface FixtureSpec {
  fixtureId: string;
  description: string;
  blockSize: number;
  compensateLatency: boolean;
  signalConfig: SignalLabConfig;
  params: Partial<VeludoParameters>;
}

const FIXTURE_SPECS: FixtureSpec[] = [
  {
    fixtureId: '01_mode_a_period_tripling',
    description: 'Mode A (Fabig & Janer reference harmonic renderer) on f0/3 period-tripling rough signal',
    blockSize: 128,
    compensateLatency: true,
    signalConfig: {
      type: 'period_tripling',
      sampleRate: 48000,
      durationSec: 0.25,
      f0: 220,
      subHarmonicLevel: 0.45,
      noiseAmount: 0.0,
      vibratoDepthCents: 0,
      vibratoRateHz: 5,
      spectralEnvelope: 'vocal_slope',
      seed: 1337,
    },
    params: {
      algorithm: 'A',
      amount: 100,
      adaptive: 0,
      residualPreserve: 0,
      fftSize: 2048,
      windowType: 'kaiser',
    },
  },
  {
    fixtureId: '02_mode_b_period_tripling',
    description: 'Mode B (Adaptive Spectral Mask) on f0/3 period-tripling rough signal',
    blockSize: 128,
    compensateLatency: true,
    signalConfig: {
      type: 'period_tripling',
      sampleRate: 48000,
      durationSec: 0.25,
      f0: 220,
      subHarmonicLevel: 0.45,
      noiseAmount: 0.0,
      vibratoDepthCents: 0,
      vibratoRateHz: 5,
      spectralEnvelope: 'vocal_slope',
      seed: 1337,
    },
    params: {
      algorithm: 'B',
      amount: 100,
      adaptive: 0,
      residualPreserve: 0,
      fftSize: 2048,
      windowType: 'kaiser',
    },
  },
  {
    fixtureId: '03_neutral_reconstruction',
    description: 'Neutral WOLA STFT reconstruction (Amount=0%, Mix=100%) validating < -100 dBFS identity',
    blockSize: 128,
    compensateLatency: true,
    signalConfig: {
      type: 'formant_vowel',
      sampleRate: 48000,
      durationSec: 0.25,
      f0: 220,
      subHarmonicLevel: 0.4,
      noiseAmount: 0.05,
      vibratoDepthCents: 20,
      vibratoRateHz: 5,
      spectralEnvelope: 'formant_a',
      seed: 2026,
    },
    params: {
      algorithm: 'B',
      amount: 0,
      adaptive: 75,
      mix: 100,
      fftSize: 2048,
      windowType: 'kaiser',
    },
  },
  {
    fixtureId: '04_delta_listen',
    description: 'Delta Listen isolation (wet - latency-aligned dry) on Mode B rough signal',
    blockSize: 128,
    compensateLatency: true,
    signalConfig: {
      type: 'period_doubling',
      sampleRate: 48000,
      durationSec: 0.25,
      f0: 240,
      subHarmonicLevel: 0.45,
      noiseAmount: 0.02,
      vibratoDepthCents: 0,
      vibratoRateHz: 5,
      spectralEnvelope: 'formant_a',
      seed: 4242,
    },
    params: {
      algorithm: 'B',
      amount: 85,
      adaptive: 50,
      deltaListen: true,
      mix: 100,
      fftSize: 2048,
      windowType: 'kaiser',
    },
  },
  {
    fixtureId: '05_dry_wet_mix_50',
    description: 'Latency-aligned 50% dry/wet parallel blend with Mode B adaptive processing',
    blockSize: 128,
    compensateLatency: true,
    signalConfig: {
      type: 'period_tripling',
      sampleRate: 48000,
      durationSec: 0.25,
      f0: 220,
      subHarmonicLevel: 0.45,
      noiseAmount: 0.05,
      vibratoDepthCents: 15,
      vibratoRateHz: 5,
      spectralEnvelope: 'formant_a',
      seed: 5555,
    },
    params: {
      algorithm: 'B',
      amount: 80,
      adaptive: 60,
      mix: 50,
      fftSize: 2048,
      windowType: 'kaiser',
    },
  },
  {
    fixtureId: '06_stationary_harmonic_clean',
    description: 'Clean stationary harmonic vowel at default adaptive parameters (clean transparency reference)',
    blockSize: 128,
    compensateLatency: true,
    signalConfig: {
      type: 'pure_harmonic',
      sampleRate: 48000,
      durationSec: 0.25,
      f0: 261.63,
      subHarmonicLevel: 0,
      noiseAmount: 0,
      vibratoDepthCents: 0,
      vibratoRateHz: 5,
      spectralEnvelope: 'formant_e',
      seed: 6001,
    },
    params: {
      ...DEFAULT_PARAMETERS,
      algorithm: 'B',
    },
  },
  {
    fixtureId: '07_time_varying_formant_phrase',
    description: 'Time-varying melodic transition with vibrato and f0/3 roughness under Mode B EAC',
    blockSize: 128,
    compensateLatency: true,
    signalConfig: {
      type: 'rapid_transition',
      sampleRate: 48000,
      durationSec: 0.35,
      f0: 200,
      subHarmonicLevel: 0.4,
      noiseAmount: 0.04,
      vibratoDepthCents: 25,
      vibratoRateHz: 5.5,
      spectralEnvelope: 'formant_a',
      seed: 7070,
    },
    params: {
      ...DEFAULT_PARAMETERS,
      algorithm: 'B',
      amount: 70,
      adaptive: 75,
      fftSize: 2048,
      windowType: 'hann',
    },
  },
  {
    fixtureId: '08_pause_recovery',
    description: 'Voiced / unvoiced breath / silence pause / attack recovery phrase validating PitchTracker reset',
    blockSize: 128,
    compensateLatency: true,
    signalConfig: {
      type: 'voiced_unvoiced_alt',
      sampleRate: 48000,
      durationSec: 0.40,
      f0: 220,
      subHarmonicLevel: 0.45,
      noiseAmount: 0.02,
      vibratoDepthCents: 0,
      vibratoRateHz: 5,
      spectralEnvelope: 'formant_a',
      seed: 8080,
    },
    params: {
      ...DEFAULT_PARAMETERS,
      algorithm: 'B',
      amount: 65,
      adaptive: 75,
      fftSize: 2048,
      windowType: 'kaiser',
    },
  },
];

function generateAllFixtures() {
  const outDir = path.resolve(process.cwd(), 'fixtures/golden');
  fs.mkdirSync(outDir, { recursive: true });

  const manifest: Array<{
    fixtureId: string;
    file: string;
    inputSha256: string;
    outputSha256: string;
    sampleRate: number;
    fftSize: number;
  }> = [];

  for (const spec of FIXTURE_SPECS) {
    const fullParams = sanitizeParameters(spec.params, DEFAULT_PARAMETERS);
    const sig = generateSignal(spec.signalConfig);
    const rendered = renderOffline(
      sig.samples,
      sig.sampleRate,
      fullParams,
      spec.blockSize,
      spec.compensateLatency
    );

    // Collect diagnostics summary
    const diagEngine = new VeludoEngine(sig.sampleRate, fullParams);
    diagEngine.setParameters(fullParams, true);
    const tmpOut = new Float32Array(spec.blockSize);
    let alphaSum = 0;
    let alphaCount = 0;
    let f0Sum = 0;
    let f0Count = 0;
    for (let off = 0; off + spec.blockSize <= sig.samples.length; off += spec.blockSize) {
      diagEngine.processBlock(sig.samples.subarray(off, off + spec.blockSize), tmpOut, spec.blockSize);
      alphaSum += diagEngine.diagnostics.effectiveAlpha;
      alphaCount++;
      if (diagEngine.diagnostics.f0 > 0) {
        f0Sum += diagEngine.diagnostics.f0;
        f0Count++;
      }
    }

    let peakAbs = 0;
    for (let i = 0; i < rendered.samples.length; i++) {
      const a = Math.abs(rendered.samples[i]);
      if (a > peakAbs) peakAbs = a;
    }

    const margin = Math.min(fullParams.fftSize, Math.floor(sig.samples.length * 0.25));
    const inputRmsDb = computeRmsDb(sig.samples, 0, sig.samples.length);
    const outputRmsDb = computeRmsDb(rendered.samples, 0, rendered.samples.length);
    const diffFromInputRmsDb = computeRmsErrorDb(
      sig.samples,
      rendered.samples,
      margin,
      sig.samples.length - margin
    );

    const fixture: GoldenFixture = {
      schemaVersion: '1.1.0',
      fixtureId: spec.fixtureId,
      description: spec.description,
      generatorVersion: 'VELUDO-M1.1',
      sampleRate: sig.sampleRate,
      fftSize: fullParams.fftSize,
      windowType: fullParams.windowType,
      blockSize: spec.blockSize,
      latencySamples: rendered.latencySamples,
      compensateLatency: spec.compensateLatency,
      seed: spec.signalConfig.seed ?? 1337,
      signalConfig: spec.signalConfig,
      params: fullParams,
      inputLength: sig.samples.length,
      outputLength: rendered.samples.length,
      inputSha256: sha256Float32(sig.samples),
      outputSha256: sha256Float32(rendered.samples),
      referenceMetrics: {
        inputRmsDb: Number(inputRmsDb.toFixed(4)),
        outputRmsDb: Number(outputRmsDb.toFixed(4)),
        diffFromInputRmsDb: Number(diffFromInputRmsDb.toFixed(4)),
        peakAbsOutput: Number(peakAbs.toFixed(6)),
        meanEffectiveAlpha: Number((alphaCount > 0 ? alphaSum / alphaCount : 0).toFixed(6)),
        meanDetectedF0Hz: Number((f0Count > 0 ? f0Sum / f0Count : 0).toFixed(3)),
      },
      inputSamplesBase64: encodeFloat32Base64(sig.samples),
      expectedOutputSamplesBase64: encodeFloat32Base64(rendered.samples),
    };

    const fileName = `${spec.fixtureId}.json`;
    fs.writeFileSync(path.join(outDir, fileName), JSON.stringify(fixture, null, 2) + '\n', 'utf8');
    manifest.push({
      fixtureId: spec.fixtureId,
      file: fileName,
      inputSha256: fixture.inputSha256,
      outputSha256: fixture.outputSha256,
      sampleRate: fixture.sampleRate,
      fftSize: fixture.fftSize,
    });
    console.log(
      `Generated ${fileName}: in=${fixture.inputSha256.slice(0, 12)} out=${fixture.outputSha256.slice(0, 12)} ` +
        `diffRms=${fixture.referenceMetrics.diffFromInputRmsDb.toFixed(2)} dBFS alpha=${fixture.referenceMetrics.meanEffectiveAlpha.toFixed(3)}`
    );
  }

  fs.writeFileSync(
    path.join(outDir, 'manifest.json'),
    JSON.stringify(
      {
        schemaVersion: '1.1.0',
        generatorVersion: 'VELUDO-M1.1',
        fixtureCount: manifest.length,
        fixtures: manifest,
      },
      null,
      2
    ) + '\n',
    'utf8'
  );
  console.log(`\nWrote ${manifest.length} golden fixtures + manifest.json to fixtures/golden/`);
}

generateAllFixtures();
