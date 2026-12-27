/**
 * VELUDO M2.2 — Experimental Mode C Fixtures Generator (Section 25)
 *
 * Generates 7 deterministic, versioned EXPERIMENTAL fixtures for Mode C under
 * `fixtures/experimental/m2_2/` — strictly separated from the 8 frozen M1.1
 * golden fixtures in `fixtures/golden/` (which are NEVER modified).
 *
 * Usage: npx tsx scripts/generate-mode-c-fixtures.ts
 */

import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { renderOffline } from '../src/audio/OfflineRenderer';
import { computeRmsDb, computeRmsErrorDb } from '../src/dsp/analysis/ValidationMetrics';
import { DEFAULT_PARAMETERS, sanitizeParameters, VeludoParameters } from '../src/dsp/engine/Parameters';
import { VeludoEngine } from '../src/dsp/engine/VeludoEngine';
import { generateSignal, SignalLabConfig } from '../src/dsp/signals/SignalLabGenerator';

export interface ExperimentalModeCFixture {
  schemaVersion: string;
  experimental: true;
  milestone: 'M2.2';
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
    meanModeCRoughnessConf: number;
    meanModeCF02Conf: number;
    meanModeCF03Conf: number;
    meanModeCApprovedCount: number;
    meanModeCAffectedBinsPct: number;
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

const MODE_C_SPECS: FixtureSpec[] = [
  {
    fixtureId: '01_mode_c_period_doubling',
    description: 'Mode C selective attenuation on period doubling (f0/2) rough vocal signal',
    blockSize: 128,
    compensateLatency: true,
    signalConfig: {
      type: 'period_doubling',
      sampleRate: 48000,
      durationSec: 0.30,
      f0: 220,
      subHarmonicLevel: 0.45,
      noiseAmount: 0.02,
      vibratoDepthCents: 0,
      vibratoRateHz: 5,
      spectralEnvelope: 'formant_a',
      seed: 2201,
    },
    params: {
      ...DEFAULT_PARAMETERS,
      algorithm: 'C',
      amount: 85,
      adaptive: 60,
      fftSize: 2048,
      windowType: 'kaiser',
    },
  },
  {
    fixtureId: '02_mode_c_period_tripling',
    description: 'Mode C selective attenuation on period tripling (f0/3) rough vocal signal',
    blockSize: 128,
    compensateLatency: true,
    signalConfig: {
      type: 'period_tripling',
      sampleRate: 48000,
      durationSec: 0.30,
      f0: 220,
      subHarmonicLevel: 0.45,
      noiseAmount: 0.02,
      vibratoDepthCents: 0,
      vibratoRateHz: 5,
      spectralEnvelope: 'formant_a',
      seed: 2202,
    },
    params: {
      ...DEFAULT_PARAMETERS,
      algorithm: 'C',
      amount: 85,
      adaptive: 60,
      fftSize: 2048,
      windowType: 'kaiser',
    },
  },
  {
    fixtureId: '03_mode_c_clean_vibrato',
    description: 'Mode C clean expressive vibrato (90 cents) verifying selective neutrality and vibrato protection',
    blockSize: 128,
    compensateLatency: true,
    signalConfig: {
      type: 'vibrato',
      sampleRate: 48000,
      durationSec: 0.35,
      f0: 240,
      subHarmonicLevel: 0.0,
      noiseAmount: 0.0,
      vibratoDepthCents: 90,
      vibratoRateHz: 5.5,
      spectralEnvelope: 'formant_a',
      seed: 2203,
    },
    params: {
      ...DEFAULT_PARAMETERS,
      algorithm: 'C',
      amount: 75,
      adaptive: 75,
      vibratoProtect: 80,
      fftSize: 2048,
      windowType: 'kaiser',
    },
  },
  {
    fixtureId: '04_mode_c_rough_vibrato',
    description: 'Mode C rough vibrato (f0/3 + 75 cents vibrato) testing simultaneous roughness removal and vibrato safety',
    blockSize: 128,
    compensateLatency: true,
    signalConfig: {
      type: 'vibrato_rough',
      sampleRate: 48000,
      durationSec: 0.35,
      f0: 220,
      subHarmonicLevel: 0.45,
      noiseAmount: 0.08,
      vibratoDepthCents: 75,
      vibratoRateHz: 5.4,
      spectralEnvelope: 'formant_a',
      seed: 2204,
    },
    params: {
      ...DEFAULT_PARAMETERS,
      algorithm: 'C',
      amount: 80,
      adaptive: 70,
      vibratoProtect: 80,
      fftSize: 2048,
      windowType: 'kaiser',
    },
  },
  {
    fixtureId: '05_mode_c_breathy_voice',
    description: 'Mode C clean breathy vocal (harmonics + pink breath noise) testing residual preservation',
    blockSize: 128,
    compensateLatency: true,
    signalConfig: {
      type: 'harmonic_noise',
      sampleRate: 48000,
      durationSec: 0.30,
      f0: 250,
      subHarmonicLevel: 0.0,
      noiseAmount: 0.16,
      vibratoDepthCents: 15,
      vibratoRateHz: 5.0,
      spectralEnvelope: 'formant_e',
      seed: 2205,
    },
    params: {
      ...DEFAULT_PARAMETERS,
      algorithm: 'C',
      amount: 75,
      adaptive: 75,
      fftSize: 2048,
      windowType: 'kaiser',
    },
  },
  {
    fixtureId: '06_mode_c_voiced_unvoiced',
    description: 'Mode C voiced/unvoiced/silence alternation verifying tracker reset and unvoiced pass-through',
    blockSize: 128,
    compensateLatency: true,
    signalConfig: {
      type: 'voiced_unvoiced_alt',
      sampleRate: 48000,
      durationSec: 0.40,
      f0: 220,
      subHarmonicLevel: 0.45,
      noiseAmount: 0.03,
      vibratoDepthCents: 0,
      vibratoRateHz: 5.0,
      spectralEnvelope: 'formant_a',
      seed: 2206,
    },
    params: {
      ...DEFAULT_PARAMETERS,
      algorithm: 'C',
      amount: 75,
      adaptive: 70,
      fftSize: 2048,
      windowType: 'kaiser',
    },
  },
  {
    fixtureId: '07_mode_c_rapid_pitch_shift',
    description: 'Mode C rapid melodic glide and pitch step verifying fast mask release and zero stale notches',
    blockSize: 128,
    compensateLatency: true,
    signalConfig: {
      type: 'rapid_transition',
      sampleRate: 48000,
      durationSec: 0.40,
      f0: 200,
      subHarmonicLevel: 0.42,
      noiseAmount: 0.04,
      vibratoDepthCents: 20,
      vibratoRateHz: 5.2,
      spectralEnvelope: 'formant_a',
      seed: 2207,
    },
    params: {
      ...DEFAULT_PARAMETERS,
      algorithm: 'C',
      amount: 75,
      adaptive: 70,
      fftSize: 2048,
      windowType: 'kaiser',
    },
  },
];

function generateModeCFixtures() {
  const outDir = path.resolve(process.cwd(), 'fixtures/experimental/m2_2');
  fs.mkdirSync(outDir, { recursive: true });

  const manifestEntries: Array<{
    fixtureId: string;
    file: string;
    inputSha256: string;
    outputSha256: string;
    sampleRate: number;
    fftSize: number;
  }> = [];

  for (const spec of MODE_C_SPECS) {
    const fullParams = sanitizeParameters(spec.params, DEFAULT_PARAMETERS);
    const sig = generateSignal(spec.signalConfig);
    const rendered = renderOffline(
      sig.samples,
      sig.sampleRate,
      fullParams,
      spec.blockSize,
      spec.compensateLatency
    );

    const diagEngine = new VeludoEngine(sig.sampleRate, fullParams);
    diagEngine.setParameters(fullParams, true);
    const tmpOut = new Float32Array(spec.blockSize);

    let alphaSum = 0;
    let roughConfSum = 0;
    let f02Sum = 0;
    let f03Sum = 0;
    let approvedSum = 0;
    let affectedSum = 0;
    let count = 0;
    let f0Sum = 0;
    let f0Count = 0;

    for (let off = 0; off + spec.blockSize <= sig.samples.length; off += spec.blockSize) {
      diagEngine.processBlock(
        sig.samples.subarray(off, off + spec.blockSize),
        tmpOut,
        spec.blockSize
      );
      const d = diagEngine.diagnostics;
      alphaSum += d.effectiveAlpha;
      roughConfSum += d.modeCRoughnessConf;
      f02Sum += d.modeCF02Conf;
      f03Sum += d.modeCF03Conf;
      approvedSum += d.modeCApprovedCount;
      affectedSum += d.modeCAffectedBinsPct;
      count++;
      if (d.f0 > 0) {
        f0Sum += d.f0;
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

    const invC = 1.0 / Math.max(1, count);
    const fixture: ExperimentalModeCFixture = {
      schemaVersion: '2.2.0-experimental',
      experimental: true,
      milestone: 'M2.2',
      fixtureId: spec.fixtureId,
      description: spec.description,
      generatorVersion: 'VELUDO-M2.2',
      sampleRate: sig.sampleRate,
      fftSize: fullParams.fftSize,
      windowType: fullParams.windowType,
      blockSize: spec.blockSize,
      latencySamples: rendered.latencySamples,
      compensateLatency: spec.compensateLatency,
      seed: spec.signalConfig.seed ?? 2200,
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
        meanEffectiveAlpha: Number((alphaSum * invC).toFixed(6)),
        meanDetectedF0Hz: Number((f0Count > 0 ? f0Sum / f0Count : 0).toFixed(3)),
        meanModeCRoughnessConf: Number((roughConfSum * invC).toFixed(5)),
        meanModeCF02Conf: Number((f02Sum * invC).toFixed(5)),
        meanModeCF03Conf: Number((f03Sum * invC).toFixed(5)),
        meanModeCApprovedCount: Number((approvedSum * invC).toFixed(3)),
        meanModeCAffectedBinsPct: Number((affectedSum * invC).toFixed(3)),
      },
      inputSamplesBase64: encodeFloat32Base64(sig.samples),
      expectedOutputSamplesBase64: encodeFloat32Base64(rendered.samples),
    };

    const fileName = `${spec.fixtureId}.json`;
    fs.writeFileSync(path.join(outDir, fileName), JSON.stringify(fixture, null, 2) + '\n', 'utf8');
    manifestEntries.push({
      fixtureId: spec.fixtureId,
      file: fileName,
      inputSha256: fixture.inputSha256,
      outputSha256: fixture.outputSha256,
      sampleRate: fixture.sampleRate,
      fftSize: fixture.fftSize,
    });
    console.log(
      `Generated ${fileName}: out=${fixture.outputSha256.slice(0, 12)} ` +
        `diffRms=${fixture.referenceMetrics.diffFromInputRmsDb.toFixed(2)} dBFS ` +
        `approved=${fixture.referenceMetrics.meanModeCApprovedCount.toFixed(2)} ` +
        `affected=${fixture.referenceMetrics.meanModeCAffectedBinsPct.toFixed(1)}%`
    );
  }

  fs.writeFileSync(
    path.join(outDir, 'manifest.json'),
    JSON.stringify(
      {
        schemaVersion: '2.2.0-experimental',
        experimental: true,
        milestone: 'M2.2',
        frozenM11GoldenUntouched: true,
        generatorVersion: 'VELUDO-M2.2',
        fixtureCount: manifestEntries.length,
        fixtures: manifestEntries,
      },
      null,
      2
    ) + '\n',
    'utf8'
  );
  console.log(`\nWrote ${manifestEntries.length} experimental Mode C fixtures to fixtures/experimental/m2_2/`);
}

generateModeCFixtures();
