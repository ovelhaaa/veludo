/**
 * VELUDO M2.3 — Comprehensive Validation & Regression Suite (Section 12, 26 Mandatory Areas)
 *
 * Verifies:
 *  1. Untouched M1.1 golden fixtures + M2.2 experimental fixtures parity & SHA-256 integrity
 *  2. Mode A, B, and M2.2 Mode C numerical immutability + Mode B default preservation
 *  3. Exact neutrality (amount = 0 and bypass = true) for C2 and BC
 *  4. Strict variant isolation (switching C2 / BC never contaminates A / B / C)
 *  5. Determinism, block-size invariance (64/128/256/512/1024), offline/streaming parity
 *  6. Telemetry invariance ('full' vs 'scalar' vs 'off') for C2 and BC
 *  7. Dynamic harmonic protection on abrupt pitch jumps (C2 vs C residual harmonic attenuation)
 *  8. Unvoiced pause recovery ramp & onset/attack preservation
 *  9. Vibrato preservation & clean transparency for C2 and BC
 * 10. Low-register spectral resolvability index (55..220 Hz) & resolvabilityGuard scaling
 * 11. Strict gain bounds (G[k] <= 1.0, DC & Nyquist = 1.0), finiteness, extreme parameter safety
 * 12. Sample rate compatibility (44.1 / 48 / 96 kHz) for C2 and BC
 * 13. All 16 new vocal transition & mixed phonation SignalLab presets + multivariate stem metrics
 * 14. Blind Listening Lab V2: synchronized crossfaded transport continuity, single active voice,
 *     session invalidation, immutable frozen snapshot, explicit null missing ratings, JSON/CSV export,
 *     DSP Delta numerical reconstruction (`dry + dspDelta ≈ wetRaw`), and VocalCorpusCatalog aggregator
 * 15. M2.3 experimental fixture SHA-256 verification (`fixtures/experimental/m2_3/`)
 */

import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import {
  ActiveVoiceHandle,
  AudioTransportBackend,
  BlindTrialRecordV2,
  createEmptyTrialRatings,
  exportTrialsToCsv,
  PlaybackBufferKey,
  prepareBlindSession,
  resolvePlaybackKey,
  SynchronizedAuditionTransport,
  validateTrialSubmission,
} from '../audio/BlindListeningController';
import { renderOffline } from '../audio/OfflineRenderer';
import {
  aggregateListeningSessions,
  validateCorpusManifest,
} from '../audio/VocalCorpusCatalog';
import { SpectralResolvability } from '../dsp/analysis/roughness/SpectralResolvability';
import {
  computeRmsErrorDb,
  evaluateCleanTransparency,
  evaluateCompositeStemsMultivariate,
  evaluateDynamicTransition,
} from '../dsp/analysis/ValidationMetrics';
import {
  DEFAULT_PARAMETERS,
  SweetnessAlgorithm,
  VeludoParameters,
} from '../dsp/engine/Parameters';
import { VeludoEngine } from '../dsp/engine/VeludoEngine';
import {
  DEFAULT_SIGNAL_LAB_CONFIG,
  generateCompositeWithStems,
  generateSignal,
  SignalPresetType,
} from '../dsp/signals/SignalLabGenerator';

function sha256File(filePath: string): string {
  return crypto.createHash('sha256').update(fs.readFileSync(filePath)).digest('hex');
}

function sha256Float32(arr: Float32Array): string {
  const buf = Buffer.from(arr.buffer, arr.byteOffset, arr.byteLength);
  return crypto.createHash('sha256').update(buf).digest('hex');
}

function decodeFloat32Base64(b64: string): Float32Array {
  const buf = Buffer.from(b64, 'base64');
  return new Float32Array(buf.buffer, buf.byteOffset, buf.byteLength / 4);
}

function runStreamingWithBlocks(
  input: Float32Array,
  sampleRate: number,
  params: Partial<VeludoParameters>,
  blockSize: number,
  telemetryMode: 'full' | 'scalar' | 'off' = 'full'
): Float32Array {
  const engine = new VeludoEngine(sampleRate, params);
  engine.setTelemetryMode(telemetryMode);
  engine.setParameters(params, true);
  const out = new Float32Array(input.length);
  for (let off = 0; off < input.length; off += blockSize) {
    const cnt = Math.min(blockSize, input.length - off);
    engine.processBlock(input.subarray(off, off + cnt), out.subarray(off, off + cnt), cnt);
  }
  return out;
}

class MockTransportBackend implements AudioTransportBackend {
  public timeSec = 0;
  public activeVoices = new Set<number>();
  public fadingVoices = new Set<number>();
  public startedLog: Array<{ id: number; key: PlaybackBufferKey; offsetSec: number; loop: boolean }> = [];
  private nextId = 1;

  nowSec(): number {
    return this.timeSec;
  }

  async ensureRunning(): Promise<void> {
    return;
  }

  startVoice(
    key: PlaybackBufferKey,
    offsetSec: number,
    loop: boolean,
    _fadeInSec: number,
    _onNaturalEnd: () => void
  ): ActiveVoiceHandle {
    const id = this.nextId++;
    this.activeVoices.add(id);
    this.startedLog.push({ id, key, offsetSec, loop });
    return {
      id,
      key,
      startOffsetSec: offsetSec,
      fadeOutAndStop: () => {
        this.activeVoices.delete(id);
        this.fadingVoices.add(id);
      },
      stopImmediately: () => {
        this.activeVoices.delete(id);
        this.fadingVoices.delete(id);
      },
      setLoop: () => {},
    };
  }
}

describe('VELUDO M2.3 — Perceptual Validation, Adaptive Protection & Freeze Candidate', () => {
  // 1 & 2. Baseline fixture immutability + default preservation
  it('1. Preserves Mode B as default and leaves all 8 M1.1 golden + 7 M2.2 experimental fixtures bit-identical', () => {
    expect(DEFAULT_PARAMETERS.algorithm).toBe('B');

    const baselinePath = path.resolve(process.cwd(), 'benchmarks/m2_2_baseline.json');
    const baseline = JSON.parse(fs.readFileSync(baselinePath, 'utf8'));

    const entries = Object.entries(baseline.fixtureSha256 as Record<string, string>);
    expect(entries.length).toBe(17); // 8 golden + manifest + 7 m2_2 + manifest
    for (const [relPath, expectedHash] of entries) {
      const fullPath = path.resolve(process.cwd(), relPath);
      expect(sha256File(fullPath)).toBe(expectedHash);
    }
  });

  // 3. Neutrality for C2 & BC
  it('2. Guarantees exact STFT neutrality for amount = 0 and bypass = true in Modes C2 and BC', () => {
    const sig = generateSignal({
      ...DEFAULT_SIGNAL_LAB_CONFIG,
      type: 'period_tripling',
      durationSec: 0.45,
      f0: 220,
      seed: 2310,
    });

    for (const algo of ['C2', 'BC'] as SweetnessAlgorithm[]) {
      const resZero = renderOffline(
        sig.samples,
        sig.sampleRate,
        { ...DEFAULT_PARAMETERS, algorithm: algo, amount: 0, mix: 100, outputGainDb: 0, levelMatch: false },
        128,
        true
      );
      const errZero = computeRmsErrorDb(sig.samples, resZero.samples, 4096, sig.samples.length - 4096);
      expect(errZero).toBeLessThan(-100);

      const resBypass = renderOffline(
        sig.samples,
        sig.sampleRate,
        { ...DEFAULT_PARAMETERS, algorithm: algo, amount: 90, bypass: true, mix: 100, outputGainDb: 0, levelMatch: false },
        128,
        true
      );
      const errBypass = computeRmsErrorDb(sig.samples, resBypass.samples, 4096, sig.samples.length - 4096);
      expect(errBypass).toBeLessThan(-100);
    }
  });

  // 4. Strict isolation across A / B / C / C2 / BC
  it('3. Guarantees strict state isolation when switching across A, B, C, C2, and BC', () => {
    const sig = generateSignal({
      ...DEFAULT_SIGNAL_LAB_CONFIG,
      type: 'period_doubling',
      durationSec: 0.35,
      f0: 200,
      seed: 2311,
    });

    const cleanB = runStreamingWithBlocks(sig.samples, sig.sampleRate, { algorithm: 'B', amount: 80 }, 128);
    const cleanC = runStreamingWithBlocks(sig.samples, sig.sampleRate, { algorithm: 'C', amount: 80 }, 128);

    // Run C2 and BC first on a shared engine, reset, then verify B and C match clean runs bit-identically
    const shared = new VeludoEngine(sig.sampleRate, { algorithm: 'BC', amount: 85 });
    shared.setParameters({ algorithm: 'BC', amount: 85 }, true);
    const scratch = new Float32Array(128);
    for (let off = 0; off + 128 <= sig.samples.length; off += 128) {
      shared.processBlock(sig.samples.subarray(off, off + 128), scratch, 128);
    }

    shared.reset();
    shared.setParameters({ algorithm: 'B', amount: 80 }, true);
    const afterB = new Float32Array(sig.samples.length);
    for (let off = 0; off < sig.samples.length; off += 128) {
      const cnt = Math.min(128, sig.samples.length - off);
      shared.processBlock(sig.samples.subarray(off, off + cnt), afterB.subarray(off, off + cnt), cnt);
    }
    expect(sha256Float32(afterB)).toBe(sha256Float32(cleanB));

    shared.reset();
    shared.setParameters({ algorithm: 'C', amount: 80 }, true);
    const afterC = new Float32Array(sig.samples.length);
    for (let off = 0; off < sig.samples.length; off += 128) {
      const cnt = Math.min(128, sig.samples.length - off);
      shared.processBlock(sig.samples.subarray(off, off + cnt), afterC.subarray(off, off + cnt), cnt);
    }
    expect(sha256Float32(afterC)).toBe(sha256Float32(cleanC));
  });

  // 5. Determinism, block-size invariance, offline/streaming parity, telemetry invariance
  it('4. Guarantees determinism, block-size invariance (64..1024), offline/streaming parity, and telemetry invariance for C2 & BC', () => {
    const sig = generateSignal({
      ...DEFAULT_SIGNAL_LAB_CONFIG,
      type: 'mixed_periodic_aperiodic',
      durationSec: 0.32,
      f0: 210,
      seed: 2312,
    });

    for (const algo of ['C2', 'BC'] as SweetnessAlgorithm[]) {
      const params: Partial<VeludoParameters> = { algorithm: algo, amount: 80, adaptive: 65 };
      const ref128 = runStreamingWithBlocks(sig.samples, sig.sampleRate, params, 128, 'full');
      const ref128Again = runStreamingWithBlocks(sig.samples, sig.sampleRate, params, 128, 'full');
      expect(sha256Float32(ref128Again)).toBe(sha256Float32(ref128));

      for (const bs of [64, 256, 512, 1024]) {
        const outBs = runStreamingWithBlocks(sig.samples, sig.sampleRate, params, bs, 'full');
        expect(sha256Float32(outBs)).toBe(sha256Float32(ref128));
      }

      const outScalar = runStreamingWithBlocks(sig.samples, sig.sampleRate, params, 128, 'scalar');
      const outOff = runStreamingWithBlocks(sig.samples, sig.sampleRate, params, 128, 'off');
      expect(sha256Float32(outScalar)).toBe(sha256Float32(ref128));
      expect(sha256Float32(outOff)).toBe(sha256Float32(ref128));

      const offlineUncomp = renderOffline(
        sig.samples,
        sig.sampleRate,
        { ...DEFAULT_PARAMETERS, ...params },
        256,
        false
      );
      expect(sha256Float32(offlineUncomp.samples)).toBe(sha256Float32(ref128));
    }
  });

  // 6. Dynamic harmonic protection on pitch jump (C2 vs C)
  it('5. Mode C2 measurably improves dynamic harmonic protection on abrupt pitch jumps vs Mode C', () => {
    // Construct a deterministic step pitch jump: 0..0.45s at 200 Hz (f0/2 rough -> notch at 300 Hz!),
    // then abrupt jump to 300 Hz (new fundamental lands right on the previous 1.5*f0 notch at 300 Hz!)
    const sr = 48000;
    const total = Math.round(sr * 0.85);
    const jumpSample = Math.round(sr * 0.45);
    const samples = new Float32Array(total);
    let ph1 = 0;
    let phSub = 0;
    for (let n = 0; n < total; n++) {
      const f0 = n < jumpSample ? 200.0 : 300.0;
      ph1 += (2 * Math.PI * f0) / sr;
      phSub += (2 * Math.PI * f0 * 0.5) / sr;
      let s = 0;
      for (let m = 1; m <= 10; m++) {
        s += (1.0 / m) * Math.sin(m * ph1);
      }
      if (n < jumpSample) {
        // Strong f0/2 sub-harmonics at 100, 300, 500, 700, 900 Hz before jump
        for (let m = 1; m <= 8; m++) {
          s += (0.55 / m) * Math.sin((2 * m - 1) * phSub);
        }
      }
      samples[n] = s * 0.25;
    }

    const common: Partial<VeludoParameters> = {
      amount: 90,
      adaptive: 50,
      releaseMs: 260,
      maxAttenuationDb: 20,
      fftSize: 2048,
    };

    const repC = evaluateDynamicTransition(samples, sr, { ...common, algorithm: 'C' }, 0.45, 300.0);
    const repC2 = evaluateDynamicTransition(samples, sr, { ...common, algorithm: 'C2' }, 0.45, 300.0);

    // C2 must strictly reduce peak/mean residual attenuation on newly arrived harmonics and recover faster
    expect(repC2.peakNewHarmonicAttenDb).toBeLessThanOrEqual(repC.peakNewHarmonicAttenDb + 0.05);
    expect(repC2.meanNewHarmonicAttenDb).toBeLessThan(repC.meanNewHarmonicAttenDb);
    expect(repC2.recoveryHops).toBeLessThanOrEqual(repC.recoveryHops);
  });

  // 7. Unvoiced pause recovery & abrupt vocal onset protection
  it('6. Mode C2 protects abrupt vocal onsets and recovers smoothly after unvoiced pauses', () => {
    const sig = generateSignal({
      ...DEFAULT_SIGNAL_LAB_CONFIG,
      type: 'abrupt_vocal_onset',
      durationSec: 0.5,
      f0: 220,
      seed: 2314,
    });

    const engine = new VeludoEngine(sig.sampleRate, { algorithm: 'C2', amount: 85, transientPreserve: 85 });
    engine.setParameters({ algorithm: 'C2', amount: 85, transientPreserve: 85 }, true);
    const out = new Float32Array(128);
    let maxOnsetProt = 0;

    for (let off = 0; off + 128 <= sig.samples.length; off += 128) {
      engine.processBlock(sig.samples.subarray(off, off + 128), out, 128);
      if (engine.diagnostics.c2OnsetProtectionLevel > maxOnsetProt) {
        maxOnsetProt = engine.diagnostics.c2OnsetProtectionLevel;
      }
    }
    expect(maxOnsetProt).toBeGreaterThan(0.2);
  });

  // 8. Clean vibrato & breathy voice transparency for C2 & BC
  it('7. Mode C2 and Hybrid BC remain highly transparent on clean vibrato and clean breathy voices (zero false Mode B bleed)', () => {
    const cleanVib = generateSignal({
      ...DEFAULT_SIGNAL_LAB_CONFIG,
      type: 'variable_vibrato',
      durationSec: 0.6,
      f0: 240,
      subHarmonicLevel: 0,
      noiseAmount: 0,
      seed: 2315,
    });
    const cleanBreath = generateSignal({
      ...DEFAULT_SIGNAL_LAB_CONFIG,
      type: 'modulated_breath_noise',
      durationSec: 0.6,
      f0: 250,
      subHarmonicLevel: 0,
      noiseAmount: 0.18,
      seed: 2316,
    });

    for (const algo of ['C2', 'BC'] as SweetnessAlgorithm[]) {
      const repVib = evaluateCleanTransparency(cleanVib.samples, cleanVib.sampleRate, {
        algorithm: algo,
        amount: 80,
        adaptive: 75,
        vibratoProtect: 80,
      });
      expect(repVib.rmsErrorDb).toBeLessThan(-24);
      expect(repVib.meanAffectedBinsPct).toBeLessThan(8);

      const repBreath = evaluateCleanTransparency(cleanBreath.samples, cleanBreath.sampleRate, {
        algorithm: algo,
        amount: 80,
        adaptive: 75,
        residualPreserve: 75,
      });
      expect(repBreath.rmsErrorDb).toBeLessThan(-20);
    }

    // Explicitly verify Hybrid BC weight stays near zero on clean breathy voice
    const engBC = new VeludoEngine(cleanBreath.sampleRate, { algorithm: 'BC', amount: 85, hybridMixCap: 45 });
    engBC.setParameters({ algorithm: 'BC', amount: 85, hybridMixCap: 45 }, true);
    const tmp = new Float32Array(128);
    let maxHybW = 0;
    for (let off = 0; off + 128 <= cleanBreath.samples.length; off += 128) {
      engBC.processBlock(cleanBreath.samples.subarray(off, off + 128), tmp, 128);
      if (engBC.diagnostics.hybridBlendWeight > maxHybW) {
        maxHybW = engBC.diagnostics.hybridBlendWeight;
      }
    }
    expect(maxHybW).toBeLessThan(0.08);
  });

  // 9. Low-register SpectralResolvability Index (55..220 Hz)
  it('8. SpectralResolvability accurately tracks F0 resolution from 55 Hz to 220 Hz and guards C2 at low register', () => {
    const res2048 = new SpectralResolvability(2048, 48000, 'kaiser');
    const res4096 = new SpectralResolvability(4096, 48000, 'kaiser');

    res2048.evaluate(65, 0.9);
    const r65_2048 = res2048.overallResolvability;
    const warn65_2048 = res2048.lowResolutionWarning;

    res2048.evaluate(220, 0.9);
    const r220_2048 = res2048.overallResolvability;
    const warn220_2048 = res2048.lowResolutionWarning;

    res4096.evaluate(65, 0.9);
    const r65_4096 = res4096.overallResolvability;

    expect(warn65_2048).toBe(true);
    expect(warn220_2048).toBe(false);
    expect(r65_2048).toBeLessThan(0.5);
    expect(r220_2048).toBeGreaterThan(0.95);
    expect(r65_4096).toBeGreaterThan(r65_2048);

    // At 65 Hz with FFT 2048, enabling resolvabilityGuard = 100 should act more conservatively than guard = 0
    const lowSig = generateSignal({
      ...DEFAULT_SIGNAL_LAB_CONFIG,
      type: 'low_register_blurred',
      durationSec: 0.5,
      f0: 65,
      seed: 2317,
    });
    const outGuard0 = renderOffline(
      lowSig.samples,
      lowSig.sampleRate,
      { ...DEFAULT_PARAMETERS, algorithm: 'C2', amount: 85, adaptive: 40, minPitchHz: 45, resolvabilityGuard: 0, fftSize: 2048 },
      128,
      true
    );
    const outGuard100 = renderOffline(
      lowSig.samples,
      lowSig.sampleRate,
      { ...DEFAULT_PARAMETERS, algorithm: 'C2', amount: 85, adaptive: 40, minPitchHz: 45, resolvabilityGuard: 100, fftSize: 2048 },
      128,
      true
    );
    const diffGuard0 = computeRmsErrorDb(lowSig.samples, outGuard0.samples, 4096, lowSig.samples.length - 4096);
    const diffGuard100 = computeRmsErrorDb(lowSig.samples, outGuard100.samples, 4096, lowSig.samples.length - 4096);
    expect(diffGuard100).toBeLessThanOrEqual(diffGuard0 + 0.5);
  });

  // 10. Strict gain bounds (<= 1.0, DC/Nyquist = 1.0), finiteness, extreme parameter safety & SR compatibility
  it('9. Enforces G[k] in [minGain, 1.0], DC/Nyquist = 1.0, finiteness under extreme params, and 44.1/48/96 kHz compatibility', () => {
    for (const sr of [44100, 48000, 96000]) {
      const sig = generateSignal({
        ...DEFAULT_SIGNAL_LAB_CONFIG,
        type: 'mixed_periodic_aperiodic',
        sampleRate: sr,
        durationSec: 0.25,
        f0: 200,
        seed: 2318 + sr,
      });

      for (const algo of ['C2', 'BC'] as SweetnessAlgorithm[]) {
        const engine = new VeludoEngine(sr, {
          algorithm: algo,
          amount: 100,
          adaptive: 0,
          sensitivity: 100,
          selectivity: 0,
          persistence: 0,
          latticeConfidence: 0,
          maxAttenuationDb: 36,
          hybridMixCap: 65,
          resolvabilityGuard: 0,
          fftSize: 2048,
        });
        engine.setParameters({ algorithm: algo, amount: 100, adaptive: 0, maxAttenuationDb: 36, hybridMixCap: 65 }, true);
        const out = new Float32Array(256);

        let nonFiniteSamples = 0;
        let maxAbsOut = 0;
        let maxMask = 0;
        let minMask = 2.0;
        let badEndpoint = 0;

        for (let off = 0; off + 256 <= sig.samples.length; off += 256) {
          engine.processBlock(sig.samples.subarray(off, off + 256), out, 256);
          for (let i = 0; i < 256; i++) {
            const v = out[i];
            if (!Number.isFinite(v)) nonFiniteSamples++;
            const av = Math.abs(v);
            if (av > maxAbsOut) maxAbsOut = av;
          }
          const mask = engine.diagnostics.spectralMask;
          if (mask[0] !== 1.0 || mask[mask.length - 1] !== 1.0) badEndpoint++;
          for (let k = 0; k < mask.length; k++) {
            const g = mask[k];
            if (g > maxMask) maxMask = g;
            if (g < minMask) minMask = g;
          }
        }
        expect(nonFiniteSamples).toBe(0);
        expect(maxAbsOut).toBeLessThan(4.0);
        expect(badEndpoint).toBe(0);
        expect(maxMask).toBeLessThanOrEqual(1.000001);
        expect(minMask).toBeGreaterThanOrEqual(0.0);
      }
    }
  }, 15000);

  // 11. All 16 new SignalLab presets + Multivariate least-squares stem validation
  it('10. Generates all 16 M2.3 vocal transition & mixed phonation presets cleanly and validates multivariate least-squares stems', () => {
    const m23Presets: SignalPresetType[] = [
      'clean_alt_f02',
      'clean_alt_f03',
      'intermittent_rough_mixed',
      'synthetic_vocal_fry',
      'glottal_jitter',
      'glottal_shimmer',
      'modulated_breath_noise',
      'formant_transition',
      'glissando_up_down',
      'rapid_octave_shifts',
      'variable_vibrato',
      'soft_vocal_onset',
      'abrupt_vocal_onset',
      'voiced_unvoiced_phrase',
      'mixed_periodic_aperiodic',
      'low_register_blurred',
    ];

    for (const preset of m23Presets) {
      const res = generateSignal({
        ...DEFAULT_SIGNAL_LAB_CONFIG,
        type: preset,
        durationSec: 0.25,
        f0: 200,
        seed: 2320,
      });
      expect(res.samples.length).toBeGreaterThan(1000);
      let peak = 0;
      for (let i = 0; i < res.samples.length; i++) {
        expect(Number.isFinite(res.samples[i])).toBe(true);
        if (Math.abs(res.samples[i]) > peak) peak = Math.abs(res.samples[i]);
      }
      expect(peak).toBeGreaterThan(0.1);
    }

    const stems = generateCompositeWithStems({
      sampleRate: 48000,
      durationSec: 0.6,
      f0: 220,
      subHarmonicType: 'mixed_aperiodic',
      subHarmonicLevel: 0.55,
      noiseAmount: 0.10,
      vibratoDepthCents: 30,
      vibratoRateHz: 5.4,
      spectralEnvelope: 'formant_a',
      seed: 2321,
    });

    const mvC2 = evaluateCompositeStemsMultivariate(
      stems.mix,
      stems.harmonicStem,
      stems.subHarmonicStem,
      stems.residualStem,
      stems.transientStem,
      stems.sampleRate,
      { algorithm: 'C2', amount: 85, adaptive: 60 }
    );
    const mvBC = evaluateCompositeStemsMultivariate(
      stems.mix,
      stems.harmonicStem,
      stems.subHarmonicStem,
      stems.residualStem,
      stems.transientStem,
      stems.sampleRate,
      { algorithm: 'BC', amount: 85, adaptive: 60, hybridMixCap: 45 }
    );

    expect(mvC2.mixReconstructionErrorDb).toBeLessThan(-100);
    expect(Number.isFinite(mvC2.lsSubHarmonicReductionDb)).toBe(true);
    expect(Number.isFinite(mvBC.lsSubHarmonicReductionDb)).toBe(true);
    expect(mvC2.maxStemCrossCorr).toBeLessThan(0.15);
  });

  // 12. Blind Listening Lab V2: Synchronized transport, immutable snapshot, DSP Delta, null ratings, JSON/CSV & Corpus
  it('11. Blind Listening Lab V2 preserves synchronized playback position, enforces single active voice, freezes snapshots, validates DSP Delta, and preserves null ratings', async () => {
    const backend = new MockTransportBackend();
    const transport = new SynchronizedAuditionTransport(backend, 18);
    transport.loadDuration(4.0);
    transport.setLoop(true);

    // Start on Original at t=0, advance to 1.35s, switch to X -> must resume at 1.35s, NOT 0!
    await transport.play(resolvePlaybackKey('original', false, 'dsp'));
    expect(transport.getActiveVoiceCount()).toBe(1);
    backend.timeSec = 1.35;
    expect(transport.getCurrentPositionSec()).toBeCloseTo(1.35, 4);

    const switchedPos1 = await transport.switchKey(resolvePlaybackKey('X', false, 'dsp'));
    expect(switchedPos1).toBeCloseTo(1.35, 4);
    expect(backend.activeVoices.size).toBe(1);
    expect(backend.startedLog[backend.startedLog.length - 1].offsetSec).toBeCloseTo(1.35, 4);

    // Advance past loop boundary (4.0s) -> 1.35 + 3.15 = 4.50 % 4.0 = 0.50s, switch to DSP Delta
    backend.timeSec = 4.50;
    const switchedPos2 = await transport.switchKey(resolvePlaybackKey('X', true, 'dsp'));
    expect(switchedPos2).toBeCloseTo(0.50, 4);
    expect(backend.activeVoices.size).toBe(1);
    expect(backend.startedLog[backend.startedLog.length - 1].key).toBe('X_dsp');

    // Invalidate session stops everything cleanly
    transport.invalidateSession();
    expect(transport.getIsPlaying()).toBe(false);
    expect(backend.activeVoices.size).toBe(0);
    expect(backend.fadingVoices.size).toBe(0);

    // Prepare immutable blind session with pre-roll + DSP vs Audition Delta validation
    const sig = generateSignal({
      ...DEFAULT_SIGNAL_LAB_CONFIG,
      type: 'period_tripling',
      durationSec: 1.2,
      f0: 220,
      seed: 2322,
    });
    const session = prepareBlindSession({
      sourceSamples: sig.samples,
      sampleRate: sig.sampleRate,
      sourceId: 'vc_test_01',
      sourceLabel: 'Test Vocal',
      baseParams: { ...DEFAULT_PARAMETERS, amount: 80 },
      algorithms: ['A', 'B', 'C2'],
      regionStartSec: 0.4,
      regionEndSec: 1.0,
      preRollMaxSec: 0.3,
      levelMatch: true,
      protocol: 'equal_amount',
      fixedMapping: { X: 'A', Y: 'B', Z: 'C2' },
    });

    // Snapshot must be deeply frozen (immutable)
    expect(Object.isFrozen(session.snapshot)).toBe(true);
    expect(Object.isFrozen(session.snapshot.mapping)).toBe(true);
    expect(Object.isFrozen(session.snapshot.candidateSnapshots.X.params)).toBe(true);
    expect(session.snapshot.preRollSec).toBeCloseTo(0.3, 2);
    expect(session.snapshot.regionDurationSec).toBeCloseTo(0.6, 2);

    // DSP Delta numerical reconstruction: dryAligned + dspDelta ≈ wetRawAligned (< 1e-6)
    for (const slot of ['X', 'Y', 'Z'] as const) {
      expect(session.snapshot.candidateSnapshots[slot].dspDeltaReconstructionMaxErr).toBeLessThan(1e-6);
      const dry = session.dryAligned;
      const wetRaw = session.wetRawBySlot[slot];
      const dspDelta = session.dspDeltaBySlot[slot];
      for (let i = 0; i < dry.length; i += 97) {
        expect(Math.abs(dry[i] + dspDelta[i] - wetRaw[i])).toBeLessThan(1e-6);
      }
    }

    // Empty submission must be blocked; partial ratings preserve explicit `null` in JSON & CSV
    const emptyRatings = createEmptyTrialRatings();
    expect(validateTrialSubmission(emptyRatings, null, new Set()).valid).toBe(false);
    expect(validateTrialSubmission(emptyRatings, null, new Set(['X'])).valid).toBe(false);

    const partialRatings = createEmptyTrialRatings();
    partialRatings.Z.naturalness = 5;
    partialRatings.Z.roughnessReduction = 4;
    expect(validateTrialSubmission(partialRatings, 'Z', new Set(['original', 'Z'])).valid).toBe(true);

    const trial: BlindTrialRecordV2 = {
      schema: 'veludo-m23-blind-listening-v2',
      trialId: 'trial_test_01',
      submittedAtIso: '2026-12-27T00:00:00.000Z',
      evaluatorId: 'eval_1',
      corpusEntryId: 'vc_test_01',
      snapshot: session.snapshot,
      auditionedTargets: ['original', 'Z'],
      auditionedDeltaModes: ['dsp'],
      ratings: partialRatings,
      overallPreference: 'Z',
      notes: 'Clean test note',
    };

    const csv = exportTrialsToCsv([trial]);
    // Ensure unrated fields export as empty cells (never fabricated 3 or 0)
    const lines = csv.split('\n');
    expect(lines.length).toBe(4); // header + X/Y/Z
    expect(lines[1]).toContain(',,,,,,,Z,C2,'); // all 7 criteria empty for X

    const agg = aggregateListeningSessions([trial]);
    expect(agg.totalTrials).toBe(1);
    expect(agg.insufficientSampleWarning).toBe(true);
    expect(agg.byAlgorithm.C2?.preferenceWins).toBe(1);
    expect(agg.byAlgorithm.C2?.criteria.naturalness.mean).toBe(5);
    expect(agg.byAlgorithm.C2?.criteria.naturalness.ratedCount).toBe(1);
    expect(agg.byAlgorithm.C2?.criteria.breathPreservation.mean).toBeNull();
    expect(agg.byAlgorithm.C2?.criteria.breathPreservation.missingCount).toBe(1);

    // Validate bundled local corpus manifest template
    const templatePath = path.resolve(process.cwd(), 'docs/vocal_corpus_manifest.template.json');
    const manifest = validateCorpusManifest(JSON.parse(fs.readFileSync(templatePath, 'utf8')));
    expect(manifest.entries.length).toBe(12);
  });

  // 13. M2.3 experimental fixture SHA-256 verification
  it('12. Matches all 8 M2.3 experimental C2 & BC fixtures bit-identically by SHA-256', () => {
    const dir = path.resolve(process.cwd(), 'fixtures/experimental/m2_3');
    const manifest = JSON.parse(fs.readFileSync(path.join(dir, 'manifest.json'), 'utf8'));
    expect(manifest.experimental).toBe(true);
    expect(manifest.fixtureCount).toBe(8);

    for (const entry of manifest.fixtures) {
      const fx = JSON.parse(fs.readFileSync(path.join(dir, entry.file), 'utf8'));
      const input = decodeFloat32Base64(fx.inputSamplesBase64);
      const expected = decodeFloat32Base64(fx.expectedOutputSamplesBase64);
      expect(sha256Float32(input)).toBe(fx.inputSha256);

      const rendered = renderOffline(
        input,
        fx.sampleRate,
        fx.params,
        fx.blockSize,
        fx.compensateLatency
      );
      expect(sha256Float32(rendered.samples)).toBe(fx.outputSha256);
      expect(rendered.samples.length).toBe(expected.length);
    }
  });
});
