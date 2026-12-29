/**
 * Language-Independent Interop Golden Fixture Generator & Verifier (VELUDO M2.4 Section 9).
 *
 * Exports deterministic Float32 little-endian PCM binary files (`.input.f32le.bin` and
 * `.expected.f32le.bin`) plus explicit JSON metadata and `manifest.json` under
 * `fixtures/interop/v1/` so future C++20/VST3 implementations can validate bit-level /
 * numeric parity without any TypeScript, Node.js, or Base64/JSON-array decoding overhead.
 *
 * Usage:
 *   npm run generate:interop-fixtures          # generate all fixtures under fixtures/interop/v1/
 *   npm run verify:interop-fixtures            # verify existing fixtures bit-identically by SHA-256
 */

import * as crypto from 'node:crypto';
import * as fs from 'node:fs';
import * as path from 'node:path';
import { DEFAULT_SIGNAL_LAB_CONFIG, generateSignal } from '../src/dsp/signals/SignalLabGenerator';
import {
  DEFAULT_PARAMETERS,
  sanitizeParameters,
  VeludoParameters,
} from '../src/dsp/engine/Parameters';
import { VeludoEngine } from '../src/dsp/engine/VeludoEngine';

export interface ParameterScheduleEvent {
  readonly atSample: number;
  readonly snapSmoothers: boolean;
  readonly params: Partial<VeludoParameters>;
}

export interface InteropFixtureMetadata {
  readonly schema: 'veludo-interop-fixture-v1';
  readonly id: string;
  readonly category: string;
  readonly description: string;
  readonly priority: 'phase1_core' | 'complementary_reference';
  readonly dspVersion: string;
  readonly pcmFormat: 'float32';
  readonly endianness: 'little';
  readonly channels: 1;
  readonly sampleRate: number;
  readonly numSamples: number;
  readonly blockSize: number;
  readonly latencySamples: number;
  readonly compensateLatency: boolean;
  readonly alignmentNote: string;
  readonly inputFile: string;
  readonly expectedOutputFile: string;
  readonly inputSha256: string;
  readonly expectedOutputSha256: string;
  readonly sanitizedParams: VeludoParameters;
  readonly parameterSchedule: ReadonlyArray<ParameterScheduleEvent>;
  readonly backends: {
    readonly pitchBackend: VeludoParameters['pitchBackend'];
    readonly noiseFloorBackend: VeludoParameters['noiseFloorBackend'];
  };
  readonly expectedMetrics: {
    readonly inputRms: number;
    readonly outputRms: number;
    readonly peakAbsInput: number;
    readonly peakAbsOutput: number;
    readonly diffRmsDb: number;
    readonly maxAbsDiff: number;
  };
}

export function float32ToLittleEndianBuffer(samples: Float32Array): Buffer {
  const buf = Buffer.allocUnsafe(samples.length * 4);
  for (let i = 0; i < samples.length; i++) {
    buf.writeFloatLE(samples[i], i * 4);
  }
  return buf;
}

export function littleEndianBufferToFloat32(buf: Buffer): Float32Array {
  if (buf.byteLength % 4 !== 0) {
    throw new Error(`Invalid f32le buffer byte length: ${buf.byteLength}`);
  }
  const len = buf.byteLength / 4;
  const out = new Float32Array(len);
  for (let i = 0; i < len; i++) {
    out[i] = buf.readFloatLE(i * 4);
  }
  return out;
}

export function sha256Buffer(buf: Buffer): string {
  return crypto.createHash('sha256').update(buf).digest('hex');
}

export function renderInteropFixture(
  input: Float32Array,
  sampleRate: number,
  initialParams: Partial<VeludoParameters>,
  blockSize: number,
  compensateLatency: boolean,
  schedule: ReadonlyArray<ParameterScheduleEvent> = []
): { output: Float32Array; latencySamples: number; sanitizedParams: VeludoParameters } {
  const sanitized = sanitizeParameters(initialParams, DEFAULT_PARAMETERS);
  const engine = new VeludoEngine(sampleRate, sanitized);
  engine.setTelemetryMode('off');
  engine.setParameters(sanitized, true);

  const latency = engine.latencySamples;
  const totalLen = compensateLatency ? input.length + latency : input.length;
  const paddedIn = new Float32Array(totalLen);
  paddedIn.set(input, 0);
  const rawOut = new Float32Array(totalLen);

  const sortedSchedule = [...schedule].sort((a, b) => a.atSample - b.atSample);
  let schedIdx = 0;

  for (let off = 0; off < totalLen; off += blockSize) {
    while (schedIdx < sortedSchedule.length && sortedSchedule[schedIdx].atSample <= off) {
      const ev = sortedSchedule[schedIdx++];
      engine.setParameters(ev.params, ev.snapSmoothers);
    }
    const count = Math.min(blockSize, totalLen - off);
    engine.processBlock(
      paddedIn.subarray(off, off + count),
      rawOut.subarray(off, off + count),
      count
    );
  }

  const output = new Float32Array(input.length);
  if (compensateLatency) {
    output.set(rawOut.subarray(latency, latency + input.length));
  } else {
    output.set(rawOut.subarray(0, input.length));
  }
  return { output, latencySamples: latency, sanitizedParams: sanitized };
}

function computeStats(input: Float32Array, output: Float32Array) {
  let inSq = 0;
  let outSq = 0;
  let diffSq = 0;
  let peakIn = 0;
  let peakOut = 0;
  let maxAbsDiff = 0;
  for (let i = 0; i < input.length; i++) {
    const a = input[i];
    const b = output[i];
    const d = b - a;
    inSq += a * a;
    outSq += b * b;
    diffSq += d * d;
    if (Math.abs(a) > peakIn) peakIn = Math.abs(a);
    if (Math.abs(b) > peakOut) peakOut = Math.abs(b);
    if (Math.abs(d) > maxAbsDiff) maxAbsDiff = Math.abs(d);
  }
  const n = Math.max(1, input.length);
  const diffRms = Math.sqrt(diffSq / n);
  return {
    inputRms: Math.sqrt(inSq / n),
    outputRms: Math.sqrt(outSq / n),
    peakAbsInput: peakIn,
    peakAbsOutput: peakOut,
    diffRmsDb: diffRms > 1e-15 ? 20 * Math.log10(diffRms) : -300,
    maxAbsDiff,
  };
}

interface InteropCaseSpec {
  id: string;
  category: string;
  description: string;
  priority: 'phase1_core' | 'complementary_reference';
  sampleRate: number;
  blockSize: number;
  compensateLatency: boolean;
  params: Partial<VeludoParameters>;
  schedule?: ParameterScheduleEvent[];
  makeInput: () => Float32Array;
}

function buildCases(): InteropCaseSpec[] {
  const sr = 48000;
  return [
    {
      id: '01_silence_b',
      category: 'silence',
      description: 'Pure digital silence through Mode B (zero-noise / zero-NaN sanity)',
      priority: 'phase1_core',
      sampleRate: sr,
      blockSize: 128,
      compensateLatency: true,
      params: { algorithm: 'B', amount: 65, fftSize: 2048 },
      makeInput: () => new Float32Array(Math.round(0.25 * sr)),
    },
    {
      id: '02_impulse_c2',
      category: 'impulse',
      description: 'Unit impulse at sample 2048 through Mode C2 (delay & COLA alignment)',
      priority: 'phase1_core',
      sampleRate: sr,
      blockSize: 128,
      compensateLatency: true,
      params: { algorithm: 'C2', amount: 80, fftSize: 2048 },
      makeInput: () => {
        const s = new Float32Array(Math.round(0.25 * sr));
        s[2048] = 0.85;
        return s;
      },
    },
    {
      id: '03_neutral_reconstruction_b',
      category: 'neutral_reconstruction',
      description: 'Neutral STFT COLA reconstruction (amount=0, Mode B, must match dry < -110 dBFS)',
      priority: 'phase1_core',
      sampleRate: sr,
      blockSize: 128,
      compensateLatency: true,
      params: { algorithm: 'B', amount: 0, fftSize: 2048 },
      makeInput: () =>
        generateSignal({
          ...DEFAULT_SIGNAL_LAB_CONFIG,
          type: 'pure_harmonic',
          sampleRate: sr,
          durationSec: 0.3,
          f0: 220,
          seed: 2403,
        }).samples,
    },
    {
      id: '04_sine_440_c2',
      category: 'pure_sine',
      description: 'Pure 440 Hz sinusoid through Mode C2 (zero false sub-harmonic triggering)',
      priority: 'phase1_core',
      sampleRate: sr,
      blockSize: 128,
      compensateLatency: true,
      params: { algorithm: 'C2', amount: 80, adaptive: 60, fftSize: 2048 },
      makeInput: () => {
        const len = Math.round(0.3 * sr);
        const s = new Float32Array(len);
        for (let n = 0; n < len; n++) {
          s[n] = 0.5 * Math.sin((2 * Math.PI * 440 * n) / sr);
        }
        return s;
      },
    },
    {
      id: '05_missing_fundamental_b',
      category: 'missing_fundamental',
      description: 'Missing fundamental harmonic series (220 Hz) through Mode B',
      priority: 'phase1_core',
      sampleRate: sr,
      blockSize: 128,
      compensateLatency: true,
      params: { algorithm: 'B', amount: 70, adaptive: 65, fftSize: 2048 },
      makeInput: () =>
        generateSignal({
          ...DEFAULT_SIGNAL_LAB_CONFIG,
          type: 'missing_fundamental',
          sampleRate: sr,
          durationSec: 0.35,
          f0: 220,
          seed: 2405,
        }).samples,
    },
    {
      id: '06_period_doubling_b',
      category: 'period_doubling',
      description: 'Period doubling (f0/2 sub-harmonics, 200 Hz) through Mode B',
      priority: 'phase1_core',
      sampleRate: sr,
      blockSize: 128,
      compensateLatency: true,
      params: { algorithm: 'B', amount: 80, adaptive: 60, fftSize: 2048 },
      makeInput: () =>
        generateSignal({
          ...DEFAULT_SIGNAL_LAB_CONFIG,
          type: 'period_doubling',
          sampleRate: sr,
          durationSec: 0.4,
          f0: 200,
          subHarmonicLevel: 0.65,
          seed: 2406,
        }).samples,
    },
    {
      id: '07_period_doubling_c2',
      category: 'period_doubling',
      description: 'Period doubling (f0/2 sub-harmonics, 200 Hz) through Mode C2',
      priority: 'phase1_core',
      sampleRate: sr,
      blockSize: 128,
      compensateLatency: true,
      params: { algorithm: 'C2', amount: 80, adaptive: 60, fftSize: 2048 },
      makeInput: () =>
        generateSignal({
          ...DEFAULT_SIGNAL_LAB_CONFIG,
          type: 'period_doubling',
          sampleRate: sr,
          durationSec: 0.4,
          f0: 200,
          subHarmonicLevel: 0.65,
          seed: 2406,
        }).samples,
    },
    {
      id: '08_period_tripling_b',
      category: 'period_tripling',
      description: 'Period tripling (f0/3 sub-harmonics, 220 Hz) through Mode B',
      priority: 'phase1_core',
      sampleRate: sr,
      blockSize: 128,
      compensateLatency: true,
      params: { algorithm: 'B', amount: 80, adaptive: 60, fftSize: 2048 },
      makeInput: () =>
        generateSignal({
          ...DEFAULT_SIGNAL_LAB_CONFIG,
          type: 'period_tripling',
          sampleRate: sr,
          durationSec: 0.4,
          f0: 220,
          subHarmonicLevel: 0.65,
          seed: 2408,
        }).samples,
    },
    {
      id: '09_period_tripling_c2',
      category: 'period_tripling',
      description: 'Period tripling (f0/3 sub-harmonics, 220 Hz) through Mode C2',
      priority: 'phase1_core',
      sampleRate: sr,
      blockSize: 128,
      compensateLatency: true,
      params: { algorithm: 'C2', amount: 80, adaptive: 60, fftSize: 2048 },
      makeInput: () =>
        generateSignal({
          ...DEFAULT_SIGNAL_LAB_CONFIG,
          type: 'period_tripling',
          sampleRate: sr,
          durationSec: 0.4,
          f0: 220,
          subHarmonicLevel: 0.65,
          seed: 2408,
        }).samples,
    },
    {
      id: '10_breathy_voice_c2',
      category: 'breathy_voice',
      description: 'Synthetic breathy voice (220 Hz) through Mode C2 (residual air preservation)',
      priority: 'phase1_core',
      sampleRate: sr,
      blockSize: 128,
      compensateLatency: true,
      params: { algorithm: 'C2', amount: 85, adaptive: 60, fftSize: 2048 },
      makeInput: () =>
        generateSignal({
          ...DEFAULT_SIGNAL_LAB_CONFIG,
          type: 'modulated_breath_noise',
          sampleRate: sr,
          durationSec: 0.4,
          f0: 220,
          noiseAmount: 0.2,
          seed: 2410,
        }).samples,
    },
    {
      id: '11_wide_vibrato_c2',
      category: 'wide_vibrato',
      description: 'Clean voice with wide vibrato (100 cents, 5.5 Hz) through Mode C2',
      priority: 'phase1_core',
      sampleRate: sr,
      blockSize: 128,
      compensateLatency: true,
      params: { algorithm: 'C2', amount: 85, adaptive: 50, vibratoProtect: 80, fftSize: 2048 },
      makeInput: () =>
        generateSignal({
          ...DEFAULT_SIGNAL_LAB_CONFIG,
          type: 'vibrato',
          sampleRate: sr,
          durationSec: 0.45,
          f0: 260,
          vibratoDepthCents: 100,
          vibratoRateHz: 5.5,
          seed: 2411,
        }).samples,
    },
    {
      id: '12_transients_b',
      category: 'transients',
      description: 'Abrupt vocal onset / transient burst + vowel through Mode B',
      priority: 'phase1_core',
      sampleRate: sr,
      blockSize: 128,
      compensateLatency: true,
      params: { algorithm: 'B', amount: 80, transientPreserve: 90, fftSize: 2048 },
      makeInput: () =>
        generateSignal({
          ...DEFAULT_SIGNAL_LAB_CONFIG,
          type: 'abrupt_vocal_onset',
          sampleRate: sr,
          durationSec: 0.4,
          f0: 220,
          seed: 2412,
        }).samples,
    },
    {
      id: '13_pitch_jump_c2',
      category: 'pitch_jump',
      description: 'Pitch jump 200 Hz (f0/2 rough) -> 300 Hz (clean) at 0.30 s through Mode C2',
      priority: 'phase1_core',
      sampleRate: sr,
      blockSize: 128,
      compensateLatency: true,
      params: {
        algorithm: 'C2',
        amount: 90,
        adaptive: 50,
        releaseMs: 260,
        maxAttenuationDb: 20,
        fftSize: 2048,
      },
      makeInput: () => {
        const total = Math.round(sr * 0.55);
        const jumpSample = Math.round(sr * 0.3);
        const out = new Float32Array(total);
        let ph1 = 0;
        let phSub = 0;
        for (let n = 0; n < total; n++) {
          const f0 = n < jumpSample ? 200.0 : 300.0;
          ph1 += (2 * Math.PI * f0) / sr;
          phSub += (2 * Math.PI * f0 * 0.5) / sr;
          let s = 0;
          for (let m = 1; m <= 10; m++) s += (1.0 / m) * Math.sin(m * ph1);
          if (n < jumpSample) {
            for (let m = 1; m <= 8; m++) s += (0.55 / m) * Math.sin((2 * m - 1) * phSub);
          }
          out[n] = s * 0.25;
        }
        return out;
      },
    },
    {
      id: '14_glissando_c2',
      category: 'glissando',
      description: 'Continuous pitch glissando up/down through Mode C2',
      priority: 'phase1_core',
      sampleRate: sr,
      blockSize: 128,
      compensateLatency: true,
      params: { algorithm: 'C2', amount: 80, adaptive: 55, fftSize: 2048 },
      makeInput: () =>
        generateSignal({
          ...DEFAULT_SIGNAL_LAB_CONFIG,
          type: 'glissando_up_down',
          sampleRate: sr,
          durationSec: 0.45,
          f0: 200,
          seed: 2415,
        }).samples,
    },
    {
      id: '15_low_register_4096_c2',
      category: 'low_register',
      description: 'Low-register 80 Hz bass with FFT 4096 High Resolution profile through Mode C2',
      priority: 'phase1_core',
      sampleRate: sr,
      blockSize: 128,
      compensateLatency: true,
      params: {
        algorithm: 'C2',
        amount: 80,
        adaptive: 50,
        minPitchHz: 55,
        resolvabilityGuard: 80,
        fftSize: 4096,
      },
      makeInput: () =>
        generateSignal({
          ...DEFAULT_SIGNAL_LAB_CONFIG,
          type: 'low_register_blurred',
          sampleRate: sr,
          durationSec: 0.5,
          f0: 80,
          seed: 2416,
        }).samples,
    },
    {
      id: '16_unvoiced_pauses_c2',
      category: 'unvoiced_pauses',
      description: 'Voiced/unvoiced phrase with silence & fricative pauses through Mode C2',
      priority: 'phase1_core',
      sampleRate: sr,
      blockSize: 128,
      compensateLatency: true,
      params: { algorithm: 'C2', amount: 80, adaptive: 65, fftSize: 2048 },
      makeInput: () =>
        generateSignal({
          ...DEFAULT_SIGNAL_LAB_CONFIG,
          type: 'voiced_unvoiced_phrase',
          sampleRate: sr,
          durationSec: 0.45,
          f0: 210,
          seed: 2417,
        }).samples,
    },
    {
      id: '17_param_automation_b',
      category: 'mid_stream_param_change',
      description:
        'Mid-stream dynamic automation (amount 20->90, mix 100->75, outputGainDb 0->-3) in Mode B',
      priority: 'phase1_core',
      sampleRate: sr,
      blockSize: 128,
      compensateLatency: true,
      params: { algorithm: 'B', amount: 20, mix: 100, outputGainDb: 0, fftSize: 2048 },
      schedule: [
        { atSample: 9600, snapSmoothers: false, params: { amount: 90, mix: 75 } },
        { atSample: 14400, snapSmoothers: false, params: { outputGainDb: -3 } },
      ],
      makeInput: () =>
        generateSignal({
          ...DEFAULT_SIGNAL_LAB_CONFIG,
          type: 'period_tripling',
          sampleRate: sr,
          durationSec: 0.45,
          f0: 220,
          subHarmonicLevel: 0.6,
          seed: 2418,
        }).samples,
    },
    {
      id: '18_reference_mode_a_f03',
      category: 'complementary_mode_a',
      description: 'Complementary scientific reference Mode A on period tripling (f0/3)',
      priority: 'complementary_reference',
      sampleRate: sr,
      blockSize: 128,
      compensateLatency: true,
      params: { algorithm: 'A', amount: 75, adaptive: 60, fftSize: 2048 },
      makeInput: () =>
        generateSignal({
          ...DEFAULT_SIGNAL_LAB_CONFIG,
          type: 'period_tripling',
          sampleRate: sr,
          durationSec: 0.35,
          f0: 220,
          subHarmonicLevel: 0.65,
          seed: 2419,
        }).samples,
    },
    {
      id: '19_historical_mode_c_f03',
      category: 'complementary_mode_c',
      description: 'Complementary historical selective Mode C reference on period tripling (f0/3)',
      priority: 'complementary_reference',
      sampleRate: sr,
      blockSize: 128,
      compensateLatency: true,
      params: { algorithm: 'C', amount: 80, adaptive: 60, fftSize: 2048 },
      makeInput: () =>
        generateSignal({
          ...DEFAULT_SIGNAL_LAB_CONFIG,
          type: 'period_tripling',
          sampleRate: sr,
          durationSec: 0.35,
          f0: 220,
          subHarmonicLevel: 0.65,
          seed: 2419,
        }).samples,
    },
    {
      id: '20_experimental_mode_bc_jitter',
      category: 'complementary_mode_bc',
      description: 'Complementary lab-only Hybrid BC reference on glottal jitter (deferred in C++ Phase 1)',
      priority: 'complementary_reference',
      sampleRate: sr,
      blockSize: 128,
      compensateLatency: true,
      params: { algorithm: 'BC', amount: 80, adaptive: 60, hybridMixCap: 45, fftSize: 2048 },
      makeInput: () =>
        generateSignal({
          ...DEFAULT_SIGNAL_LAB_CONFIG,
          type: 'glottal_jitter',
          sampleRate: sr,
          durationSec: 0.35,
          f0: 210,
          seed: 2420,
        }).samples,
    },
  ];
}

function main() {
  const verifyOnly = process.argv.includes('--verify');
  const outDir = path.resolve(process.cwd(), 'fixtures/interop/v1');
  const dspVersion = '2.4.0-m2.4-freeze-candidate';

  if (verifyOnly) {
    const manifestPath = path.join(outDir, 'manifest.json');
    const manifest = JSON.parse(fs.readFileSync(manifestPath, 'utf8'));
    let checked = 0;
    for (const item of manifest.fixtures) {
      const meta: InteropFixtureMetadata = JSON.parse(
        fs.readFileSync(path.join(outDir, item.metadataFile), 'utf8')
      );
      const inBuf = fs.readFileSync(path.join(outDir, meta.inputFile));
      const expBuf = fs.readFileSync(path.join(outDir, meta.expectedOutputFile));
      if (sha256Buffer(inBuf) !== meta.inputSha256) {
        throw new Error(`Input SHA-256 mismatch for ${meta.id}`);
      }
      if (sha256Buffer(expBuf) !== meta.expectedOutputSha256) {
        throw new Error(`Expected output SHA-256 mismatch for ${meta.id}`);
      }
      const input = littleEndianBufferToFloat32(inBuf);
      const { output, latencySamples } = renderInteropFixture(
        input,
        meta.sampleRate,
        meta.sanitizedParams,
        meta.blockSize,
        meta.compensateLatency,
        meta.parameterSchedule
      );
      if (latencySamples !== meta.latencySamples) {
        throw new Error(`Latency mismatch for ${meta.id}: ${latencySamples} vs ${meta.latencySamples}`);
      }
      const actualSha = sha256Buffer(float32ToLittleEndianBuffer(output));
      if (actualSha !== meta.expectedOutputSha256) {
        throw new Error(`Rendered output SHA-256 mismatch for ${meta.id}: ${actualSha}`);
      }
      checked++;
    }
    console.log(`Verified ${checked} interop fixtures in fixtures/interop/v1/ — ALL BIT-IDENTICAL.`);
    return;
  }

  fs.mkdirSync(outDir, { recursive: true });
  const cases = buildCases();
  const manifestEntries: Array<{
    id: string;
    category: string;
    algorithm: string;
    priority: string;
    sampleRate: number;
    fftSize: number;
    numSamples: number;
    metadataFile: string;
    inputFile: string;
    expectedOutputFile: string;
    inputSha256: string;
    expectedOutputSha256: string;
    bytesTotal: number;
  }> = [];

  let totalBytes = 0;

  for (const c of cases) {
    const input = c.makeInput();
    const { output, latencySamples, sanitizedParams } = renderInteropFixture(
      input,
      c.sampleRate,
      c.params,
      c.blockSize,
      c.compensateLatency,
      c.schedule ?? []
    );

    const inputFile = `${c.id}.input.f32le.bin`;
    const expectedOutputFile = `${c.id}.expected.f32le.bin`;
    const metadataFile = `${c.id}.json`;

    const inBuf = float32ToLittleEndianBuffer(input);
    const outBuf = float32ToLittleEndianBuffer(output);
    const inputSha256 = sha256Buffer(inBuf);
    const expectedOutputSha256 = sha256Buffer(outBuf);

    const metadata: InteropFixtureMetadata = {
      schema: 'veludo-interop-fixture-v1',
      id: c.id,
      category: c.category,
      description: c.description,
      priority: c.priority,
      dspVersion,
      pcmFormat: 'float32',
      endianness: 'little',
      channels: 1,
      sampleRate: c.sampleRate,
      numSamples: input.length,
      blockSize: c.blockSize,
      latencySamples,
      compensateLatency: c.compensateLatency,
      alignmentNote: c.compensateLatency
        ? `Input is zero-padded by latencySamples (${latencySamples}) at the tail; output discards the first ${latencySamples} samples so expectedOutput[n] aligns sample-for-sample with input[n].`
        : 'Raw streaming output without latency trimming.',
      inputFile,
      expectedOutputFile,
      inputSha256,
      expectedOutputSha256,
      sanitizedParams,
      parameterSchedule: c.schedule ?? [],
      backends: {
        pitchBackend: sanitizedParams.pitchBackend,
        noiseFloorBackend: sanitizedParams.noiseFloorBackend,
      },
      expectedMetrics: computeStats(input, output),
    };

    const metaBuf = Buffer.from(JSON.stringify(metadata, null, 2) + '\n', 'utf8');
    fs.writeFileSync(path.join(outDir, inputFile), inBuf);
    fs.writeFileSync(path.join(outDir, expectedOutputFile), outBuf);
    fs.writeFileSync(path.join(outDir, metadataFile), metaBuf);

    const caseBytes = inBuf.byteLength + outBuf.byteLength + metaBuf.byteLength;
    totalBytes += caseBytes;

    manifestEntries.push({
      id: c.id,
      category: c.category,
      algorithm: sanitizedParams.algorithm,
      priority: c.priority,
      sampleRate: c.sampleRate,
      fftSize: sanitizedParams.fftSize,
      numSamples: input.length,
      metadataFile,
      inputFile,
      expectedOutputFile,
      inputSha256,
      expectedOutputSha256,
      bytesTotal: caseBytes,
    });
  }

  const manifest = {
    schema: 'veludo-interop-manifest-v1',
    version: '1.0.0',
    dspVersion,
    canonicalLanguage: 'TypeScript',
    pcmFormat: 'float32',
    endianness: 'little',
    channels: 1,
    fixtureCount: manifestEntries.length,
    totalBytes,
    totalMegabytes: Number((totalBytes / (1024 * 1024)).toFixed(3)),
    parityThresholds: {
      neutralReconstructionRmsErrorDbMax: -110.0,
      crossLanguageRmsErrorDbMax: -90.0,
      crossLanguageMaxAbsDiffMax: 1e-4,
      pitchTrackingDeviationCentsMax: 0.1,
    },
    fixtures: manifestEntries,
  };

  fs.writeFileSync(
    path.join(outDir, 'manifest.json'),
    JSON.stringify(manifest, null, 2) + '\n',
    'utf8'
  );

  console.log(
    `Generated ${manifestEntries.length} interop fixtures in fixtures/interop/v1/ (${manifest.totalMegabytes} MB total).`
  );
}

main();
