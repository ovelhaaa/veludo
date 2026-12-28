/**
 * VELUDO M2.3 — Experimental Mode C2 & Hybrid BC Fixtures Generator (Section 12)
 *
 * Generates 8 deterministic, versioned EXPERIMENTAL fixtures under `fixtures/experimental/m2_3/`
 * strictly isolated from the 8 frozen M1.1 golden fixtures (`fixtures/golden/`) and the 7
 * historical M2.2 Mode C fixtures (`fixtures/experimental/m2_2/`), which are NEVER touched.
 *
 * Usage: npx tsx scripts/generate-mode-c2-bc-fixtures.ts
 */

import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { renderOffline } from '../src/audio/OfflineRenderer';
import { computeRmsDb, computeRmsErrorDb } from '../src/dsp/analysis/ValidationMetrics';
import { DEFAULT_PARAMETERS, sanitizeParameters, VeludoParameters } from '../src/dsp/engine/Parameters';
import { VeludoEngine } from '../src/dsp/engine/VeludoEngine';
import { generateSignal, SignalLabConfig } from '../src/dsp/signals/SignalLabGenerator';

export interface ExperimentalM23Fixture {
  schemaVersion: string;
  experimental: true;
  milestone: 'M2.3';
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
    meanSpectralResolvability: number;
    maxC2HarmonicCollisionBins: number;
    maxC2HarmonicResidualAttenDb: number;
    meanHybridBlendWeight: number;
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

const M23_SPECS: FixtureSpec[] = [
  {
    fixtureId: '01_c2_rapid_octave_shifts',
    description: 'Mode C2 dynamic harmonic protection on rapid octave jumps with f0/3 roughness',
    blockSize: 128,
    compensateLatency: true,
    signalConfig: {
      type: 'rapid_octave_shifts',
      sampleRate: 48000,
      durationSec: 0.45,
      f0: 200,
      subHarmonicLevel: 0.45,
      noiseAmount: 0.02,
      vibratoDepthCents: 0,
      vibratoRateHz: 5,
      spectralEnvelope: 'formant_a',
      seed: 2301,
    },
    params: {
      ...DEFAULT_PARAMETERS,
      algorithm: 'C2',
      amount: 85,
      adaptive: 65,
      fftSize: 2048,
      windowType: 'kaiser',
    },
  },
  {
    fixtureId: '02_c2_glissando_up_down',
    description: 'Mode C2 glissando harmonic shield and obsolete-notch release',
    blockSize: 128,
    compensateLatency: true,
    signalConfig: {
      type: 'glissando_up_down',
      sampleRate: 48000,
      durationSec: 0.45,
      f0: 210,
      subHarmonicLevel: 0.42,
      noiseAmount: 0.03,
      vibratoDepthCents: 0,
      vibratoRateHz: 5,
      spectralEnvelope: 'formant_a',
      seed: 2302,
    },
    params: {
      ...DEFAULT_PARAMETERS,
      algorithm: 'C2',
      amount: 80,
      adaptive: 70,
      fftSize: 2048,
      windowType: 'kaiser',
    },
  },
  {
    fixtureId: '03_c2_low_register_65hz',
    description: 'Mode C2 low-register 65 Hz blurred sub-harmonics with resolvability guard active',
    blockSize: 128,
    compensateLatency: true,
    signalConfig: {
      type: 'low_register_blurred',
      sampleRate: 48000,
      durationSec: 0.40,
      f0: 65,
      subHarmonicLevel: 0.45,
      noiseAmount: 0.02,
      vibratoDepthCents: 0,
      vibratoRateHz: 5,
      spectralEnvelope: 'formant_a',
      seed: 2303,
    },
    params: {
      ...DEFAULT_PARAMETERS,
      algorithm: 'C2',
      amount: 80,
      adaptive: 65,
      minPitchHz: 45,
      resolvabilityGuard: 80,
      fftSize: 2048,
      windowType: 'kaiser',
    },
  },
  {
    fixtureId: '04_c2_abrupt_onset',
    description: 'Mode C2 abrupt glottal vocal onset verifying RMS onset guard & post-pause recovery',
    blockSize: 128,
    compensateLatency: true,
    signalConfig: {
      type: 'abrupt_vocal_onset',
      sampleRate: 48000,
      durationSec: 0.40,
      f0: 220,
      subHarmonicLevel: 0.45,
      noiseAmount: 0.02,
      vibratoDepthCents: 0,
      vibratoRateHz: 5,
      spectralEnvelope: 'formant_a',
      seed: 2304,
    },
    params: {
      ...DEFAULT_PARAMETERS,
      algorithm: 'C2',
      amount: 80,
      adaptive: 70,
      transientPreserve: 80,
      fftSize: 2048,
      windowType: 'kaiser',
    },
  },
  {
    fixtureId: '05_c2_clean_variable_vibrato',
    description: 'Mode C2 clean variable vibrato (10c -> 110c) verifying transparency',
    blockSize: 128,
    compensateLatency: true,
    signalConfig: {
      type: 'variable_vibrato',
      sampleRate: 48000,
      durationSec: 0.40,
      f0: 240,
      subHarmonicLevel: 0.0,
      noiseAmount: 0.0,
      vibratoDepthCents: 110,
      vibratoRateHz: 5.5,
      spectralEnvelope: 'formant_a',
      seed: 2305,
    },
    params: {
      ...DEFAULT_PARAMETERS,
      algorithm: 'C2',
      amount: 80,
      adaptive: 75,
      vibratoProtect: 80,
      fftSize: 2048,
      windowType: 'kaiser',
    },
  },
  {
    fixtureId: '06_bc_mixed_periodic_aperiodic',
    description: 'Hybrid BC single-STFT blend on mixed periodic f0/3 + aperiodic roughness',
    blockSize: 128,
    compensateLatency: true,
    signalConfig: {
      type: 'mixed_periodic_aperiodic',
      sampleRate: 48000,
      durationSec: 0.35,
      f0: 220,
      subHarmonicLevel: 0.55,
      noiseAmount: 0.03,
      vibratoDepthCents: 0,
      vibratoRateHz: 5,
      spectralEnvelope: 'formant_a',
      seed: 2306,
    },
    params: {
      ...DEFAULT_PARAMETERS,
      algorithm: 'BC',
      amount: 85,
      adaptive: 65,
      hybridMixCap: 45,
      fftSize: 2048,
      windowType: 'kaiser',
    },
  },
  {
    fixtureId: '07_bc_clean_modulated_breath',
    description: 'Hybrid BC clean breathy voice verifying zero false Mode B bleed on diffuse air',
    blockSize: 128,
    compensateLatency: true,
    signalConfig: {
      type: 'modulated_breath_noise',
      sampleRate: 48000,
      durationSec: 0.35,
      f0: 250,
      subHarmonicLevel: 0.0,
      noiseAmount: 0.18,
      vibratoDepthCents: 15,
      vibratoRateHz: 5,
      spectralEnvelope: 'formant_e',
      seed: 2307,
    },
    params: {
      ...DEFAULT_PARAMETERS,
      algorithm: 'BC',
      amount: 80,
      adaptive: 75,
      hybridMixCap: 45,
      residualPreserve: 75,
      fftSize: 2048,
      windowType: 'kaiser',
    },
  },
  {
    fixtureId: '08_bc_voiced_unvoiced_phrase',
    description: 'Hybrid BC multi-syllable voiced/unvoiced phrase with consonants and pauses',
    blockSize: 128,
    compensateLatency: true,
    signalConfig: {
      type: 'voiced_unvoiced_phrase',
      sampleRate: 48000,
      durationSec: 0.45,
      f0: 220,
      subHarmonicLevel: 0.45,
      noiseAmount: 0.03,
      vibratoDepthCents: 0,
      vibratoRateHz: 5,
      spectralEnvelope: 'formant_a',
      seed: 2308,
    },
    params: {
      ...DEFAULT_PARAMETERS,
      algorithm: 'BC',
      amount: 80,
      adaptive: 70,
      hybridMixCap: 45,
      fftSize: 2048,
      windowType: 'kaiser',
    },
  },
];

function generateM23Fixtures() {
  const outDir = path.resolve(process.cwd(), 'fixtures/experimental/m2_3');
  fs.mkdirSync(outDir, { recursive: true });

  const manifestEntries: Array<{
    fixtureId: string;
    file: string;
    algorithm: string;
    inputSha256: string;
    outputSha256: string;
    sampleRate: number;
    fftSize: number;
  }> = [];

  for (const spec of M23_SPECS) {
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
    let resSum = 0;
    let hybSum = 0;
    let affectedSum = 0;
    let maxCol = 0;
    let maxHarmRes = 0;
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
      resSum += d.spectralResolvability;
      hybSum += d.hybridBlendWeight;
      affectedSum += d.modeCAffectedBinsPct;
      if (d.c2HarmonicCollisionBins > maxCol) maxCol = d.c2HarmonicCollisionBins;
      if (d.c2MaxHarmonicResidualAttenDb > maxHarmRes) maxHarmRes = d.c2MaxHarmonicResidualAttenDb;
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
    const fixture: ExperimentalM23Fixture = {
      schemaVersion: '2.3.0-experimental',
      experimental: true,
      milestone: 'M2.3',
      fixtureId: spec.fixtureId,
      description: spec.description,
      generatorVersion: 'VELUDO-M2.3',
      sampleRate: sig.sampleRate,
      fftSize: fullParams.fftSize,
      windowType: fullParams.windowType,
      blockSize: spec.blockSize,
      latencySamples: rendered.latencySamples,
      compensateLatency: spec.compensateLatency,
      seed: spec.signalConfig.seed ?? 2300,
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
        meanSpectralResolvability: Number((resSum * invC).toFixed(4)),
        maxC2HarmonicCollisionBins: maxCol,
        maxC2HarmonicResidualAttenDb: Number(maxHarmRes.toFixed(4)),
        meanHybridBlendWeight: Number((hybSum * invC).toFixed(5)),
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
      algorithm: fullParams.algorithm,
      inputSha256: fixture.inputSha256,
      outputSha256: fixture.outputSha256,
      sampleRate: fixture.sampleRate,
      fftSize: fixture.fftSize,
    });
    console.log(
      `Generated ${fileName} [${fullParams.algorithm}]: out=${fixture.outputSha256.slice(0, 12)} ` +
        `res=${fixture.referenceMetrics.meanSpectralResolvability.toFixed(2)} ` +
        `hybW=${fixture.referenceMetrics.meanHybridBlendWeight.toFixed(3)} ` +
        `affected=${fixture.referenceMetrics.meanModeCAffectedBinsPct.toFixed(1)}%`
    );
  }

  fs.writeFileSync(
    path.join(outDir, 'manifest.json'),
    JSON.stringify(
      {
        schemaVersion: '2.3.0-experimental',
        experimental: true,
        milestone: 'M2.3',
        frozenM11GoldenUntouched: true,
        historicalM22Untouched: true,
        generatorVersion: 'VELUDO-M2.3',
        fixtureCount: manifestEntries.length,
        fixtures: manifestEntries,
      },
      null,
      2
    ) + '\n',
    'utf8'
  );
  console.log(`\nWrote ${manifestEntries.length} experimental M2.3 fixtures to fixtures/experimental/m2_3/`);
}

generateM23Fixtures();
