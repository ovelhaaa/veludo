/**
 * VELUDO M2.4 — DSP Freeze Preparation & Native Port Readiness Test Suite (Section 13, 17 Mandatory Areas).
 *
 * Covers:
 *  1. Canonical parameter manifest (`contracts/parameters.v1.json`) integrity vs `Parameters.ts`
 *  2. Exact canonical defaults (`DEFAULT_PARAMETERS`, Mode B default, `amount === 50`, `minPitchHz` floor `50`)
 *  3. Preservation of all 5 algorithms (`A`, `B`, `C`, `C2`, `BC`)
 *  4. Preservation of all 23 historical fixtures (8 M1.1 golden + 7 M2.2 + 8 M2.3 by SHA-256)
 *  5. Interop fixtures v1 binary little-endian Float32 PCM read/write & exact rendering (incl. automation schedule)
 *  6. Interop SHA-256 hash validation (`inputSha256` and `expectedOutputSha256`)
 *  7. Exact DSP Delta reconstruction (`dryAligned + dspDelta ≈ wetRawAligned`)
 *  8. Distinction across all 4 calibration protocols (`equal_amount`, `matched_subharmonic_attenuation`,
 *     `matched_delta_energy`, `perceptually_matched`), rejecting `matched_subharmonic_attenuation` without stems
 *  9. Unreachable attenuation targets flagged `incomplete: true` with best approximation & calibration error
 * 10. Historical perceptual session compatibility (`matched_attenuation` preserved as legacy Delta RMS, never sub-harmonic)
 * 11. Rejection of invalid ratings on unheard candidates, ungrounded overall preference, & paused-click non-exposure
 * 12. Distinction between `partial` and `complete` sessions in validation and `VocalCorpusCatalog` aggregation
 * 13. Immutability of frozen snapshots, sanitized DSP parameters, session invalidation, rapid switches & interrupts
 * 14. Reconstructed-audio harmonic protection on `200 Hz (f0/2) -> 300 Hz` comparing Modes `B`, `C`, `C2`
 * 15. Block-size invariance (`64, 128, 256, 512, 1024`)
 * 16. Telemetry mode invariance (`full`, `scalar`, `off`)
 * 17. Robustness under extreme configurations (out-of-range params, `NaN`, clipping, silence)
 */

import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import {
  ActiveVoiceHandle,
  AudioTransportBackend,
  BlindTrialRecordV2,
  BlindTrialRecordV3,
  createEmptySessionExposureMap,
  createEmptyTrialRatings,
  exportTrialsToCsv,
  interpretProtocol,
  normalizeBlindTrialRecord,
  PlaybackBufferKey,
  prepareBlindSession,
  RATING_CRITERIA_V2,
  resolvePlaybackKey,
  SessionExposureMap,
  SynchronizedAuditionTransport,
  validateTrialSubmission,
} from '../audio/BlindListeningController';
import { renderOffline } from '../audio/OfflineRenderer';
import { aggregateListeningSessions } from '../audio/VocalCorpusCatalog';
import { evaluateDynamicTransitionAudioDomain } from '../dsp/analysis/ValidationMetrics';
import {
  DEFAULT_PARAMETERS,
  sanitizeParameters,
  SweetnessAlgorithm,
  VeludoParameters,
} from '../dsp/engine/Parameters';
import { VeludoEngine } from '../dsp/engine/VeludoEngine';
import {
  DEFAULT_SIGNAL_LAB_CONFIG,
  generateCompositeWithStems,
  generateSignal,
} from '../dsp/signals/SignalLabGenerator';

function sha256Float32LE(samples: Float32Array): string {
  const buf = Buffer.allocUnsafe(samples.length * 4);
  for (let i = 0; i < samples.length; i++) {
    buf.writeFloatLE(samples[i], i * 4);
  }
  return crypto.createHash('sha256').update(buf).digest('hex');
}

function sha256Buffer(buf: Buffer): string {
  return crypto.createHash('sha256').update(buf).digest('hex');
}

function readF32LE(filePath: string): Float32Array {
  const buf = fs.readFileSync(filePath);
  const out = new Float32Array(buf.byteLength / 4);
  for (let i = 0; i < out.length; i++) {
    out[i] = buf.readFloatLE(i * 4);
  }
  return out;
}

function decodeBase64Float32(b64: string): Float32Array {
  const buf = Buffer.from(b64, 'base64');
  const ab = new ArrayBuffer(buf.byteLength);
  new Uint8Array(ab).set(buf);
  return new Float32Array(ab);
}

class MockTransportBackend implements AudioTransportBackend {
  public timeSec = 0;
  public nextId = 1;
  public activeVoices = new Set<number>();
  public fadingVoices = new Set<number>();

  public nowSec(): number {
    return this.timeSec;
  }

  public async ensureRunning(): Promise<void> {}

  public startVoice(
    key: PlaybackBufferKey,
    offsetSec: number,
    _loop: boolean,
    _fadeInSec: number,
    _onNaturalEnd: () => void
  ): ActiveVoiceHandle {
    const id = this.nextId++;
    this.activeVoices.add(id);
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

describe('VELUDO M2.4 — DSP Freeze Preparation & Native Port Readiness', () => {
  // 1 & 2. Parameter Manifest Integrity + Exact Defaults
  it('1-2. contracts/parameters.v1.json matches Parameters.ts 1:1 with exact canonical defaults and bounds', () => {
    const manifestPath = path.resolve(process.cwd(), 'contracts/parameters.v1.json');
    const manifest = JSON.parse(fs.readFileSync(manifestPath, 'utf8'));
    expect(manifest.schema).toBe('veludo-parameter-manifest-v1');
    expect(manifest.canonicalDefaultAlgorithm).toBe('B');

    const tsKeys = Object.keys(DEFAULT_PARAMETERS).sort();
    const manifestIds = manifest.parameters.map((p: { id: string }) => p.id).sort();
    expect(manifest.parameterCount).toBe(tsKeys.length);
    expect(manifestIds).toEqual(tsKeys);

    // Verify canonical defaults and the 3 resolved M2.4 contract inconsistencies
    expect(DEFAULT_PARAMETERS.algorithm).toBe('B');
    expect(DEFAULT_PARAMETERS.amount).toBe(50);
    expect(DEFAULT_PARAMETERS.roughnessMetric).toBe('shf');
    expect(DEFAULT_PARAMETERS.minPitchHz).toBe(65);

    const byId = new Map<string, Record<string, unknown>>(
      manifest.parameters.map((p: Record<string, unknown>) => [String(p.id), p])
    );

    for (const key of tsKeys) {
      const entry = byId.get(key)!;
      expect(entry.default).toBe(DEFAULT_PARAMETERS[key as keyof VeludoParameters]);
      if (entry.type === 'number' && typeof entry.min === 'number' && typeof entry.max === 'number') {
        const clampedLow = sanitizeParameters({ [key]: -1e9 } as Partial<VeludoParameters>);
        const clampedHigh = sanitizeParameters({ [key]: 1e9 } as Partial<VeludoParameters>);
        const lowVal = clampedLow[key as keyof VeludoParameters] as number;
        const highVal = clampedHigh[key as keyof VeludoParameters] as number;
        expect(lowVal).toBeGreaterThanOrEqual(entry.min);
        expect(highVal).toBeLessThanOrEqual(entry.max);
      }
    }

    // Explicitly verify minPitchHz clamps at 50 Hz (not 45 Hz)
    expect(sanitizeParameters({ minPitchHz: 45 }).minPitchHz).toBe(50);
    expect(byId.get('minPitchHz')!.min).toBe(50);
    expect(byId.get('minPitchHz')!.max).toBe(250);
    expect(byId.get('amount')!.default).toBe(50);
    expect(byId.get('roughnessMetric')!.default).toBe('shf');
  });

  // 3. Preservation of all 5 algorithms
  it('3. Preserves all 5 algorithms (A, B, C, C2, BC) with deterministic finite outputs', () => {
    const sig = generateSignal({
      ...DEFAULT_SIGNAL_LAB_CONFIG,
      type: 'period_tripling',
      sampleRate: 48000,
      durationSec: 0.3,
      f0: 220,
      seed: 2430,
    });
    const algos: SweetnessAlgorithm[] = ['A', 'B', 'C', 'C2', 'BC'];
    for (const algorithm of algos) {
      const r1 = renderOffline(sig.samples, sig.sampleRate, { ...DEFAULT_PARAMETERS, algorithm, amount: 75 }, 128, true);
      const r2 = renderOffline(sig.samples, sig.sampleRate, { ...DEFAULT_PARAMETERS, algorithm, amount: 75 }, 128, true);
      expect(sha256Float32LE(r1.samples)).toBe(sha256Float32LE(r2.samples));
      for (let i = 0; i < r1.samples.length; i++) {
        expect(Number.isFinite(r1.samples[i])).toBe(true);
      }
    }
  });

  // 4. Preservation of all 23 historical fixtures (8 M1.1 + 7 M2.2 + 8 M2.3)
  it('4. Preserves all 23 historical fixtures (8 M1.1 golden + 7 M2.2 + 8 M2.3) bit-identically by SHA-256', () => {
    const groups = [
      { dir: 'fixtures/golden', expectedCount: 8 },
      { dir: 'fixtures/experimental/m2_2', expectedCount: 7 },
      { dir: 'fixtures/experimental/m2_3', expectedCount: 8 },
    ];

    let totalVerified = 0;
    for (const g of groups) {
      const absDir = path.resolve(process.cwd(), g.dir);
      const manifest = JSON.parse(fs.readFileSync(path.join(absDir, 'manifest.json'), 'utf8'));
      expect(manifest.fixtures.length).toBe(g.expectedCount);
      for (const entry of manifest.fixtures) {
        const fx = JSON.parse(fs.readFileSync(path.join(absDir, entry.file), 'utf8'));
        const input = decodeBase64Float32(fx.inputSamplesBase64);
        const expectedSha = fx.expectedOutputSha256 ?? fx.outputSha256;
        expect(sha256Float32LE(input)).toBe(fx.inputSha256);
        const rendered = renderOffline(
          input,
          fx.sampleRate,
          fx.params,
          fx.blockSize ?? 128,
          fx.compensateLatency ?? true
        );
        expect(sha256Float32LE(rendered.samples)).toBe(expectedSha);
        totalVerified++;
      }
    }
    expect(totalVerified).toBe(23);
  }, 25000);

  // 5 & 6. Interop fixtures v1 binary little-endian read/write & exact SHA-256 verification
  it('5-6. Verifies all 20 language-independent interop fixtures (f32le binary + JSON + SHA-256 + automation schedule)', () => {
    const dir = path.resolve(process.cwd(), 'fixtures/interop/v1');
    const manifest = JSON.parse(fs.readFileSync(path.join(dir, 'manifest.json'), 'utf8'));
    expect(manifest.schema).toBe('veludo-interop-manifest-v1');
    expect(manifest.pcmFormat).toBe('float32');
    expect(manifest.endianness).toBe('little');
    expect(manifest.fixtureCount).toBeGreaterThanOrEqual(15);
    expect(manifest.totalMegabytes).toBeLessThan(5.0);

    for (const item of manifest.fixtures) {
      const meta = JSON.parse(fs.readFileSync(path.join(dir, item.metadataFile), 'utf8'));
      const inBuf = fs.readFileSync(path.join(dir, meta.inputFile));
      const expBuf = fs.readFileSync(path.join(dir, meta.expectedOutputFile));
      expect(sha256Buffer(inBuf)).toBe(meta.inputSha256);
      expect(sha256Buffer(expBuf)).toBe(meta.expectedOutputSha256);

      const input = readF32LE(path.join(dir, meta.inputFile));
      expect(input.length).toBe(meta.numSamples);

      // Re-render streaming with exact parameterSchedule support
      const engine = new VeludoEngine(meta.sampleRate, meta.sanitizedParams);
      engine.setTelemetryMode('off');
      engine.setParameters(meta.sanitizedParams, true);
      const latency = engine.latencySamples;
      expect(latency).toBe(meta.latencySamples);

      const totalLen = meta.compensateLatency ? input.length + latency : input.length;
      const paddedIn = new Float32Array(totalLen);
      paddedIn.set(input, 0);
      const rawOut = new Float32Array(totalLen);
      const sched = [...(meta.parameterSchedule ?? [])].sort(
        (a: { atSample: number }, b: { atSample: number }) => a.atSample - b.atSample
      );
      let sIdx = 0;
      for (let off = 0; off < totalLen; off += meta.blockSize) {
        while (sIdx < sched.length && sched[sIdx].atSample <= off) {
          engine.setParameters(sched[sIdx].params, sched[sIdx].snapSmoothers);
          sIdx++;
        }
        const count = Math.min(meta.blockSize, totalLen - off);
        engine.processBlock(paddedIn.subarray(off, off + count), rawOut.subarray(off, off + count), count);
      }
      const actualOut = meta.compensateLatency
        ? rawOut.subarray(latency, latency + input.length)
        : rawOut.subarray(0, input.length);
      expect(sha256Float32LE(actualOut)).toBe(meta.expectedOutputSha256);
    }
  }, 25000);

  // 7, 8, 9. DSP Delta reconstruction + 4 distinct protocols + unreachable target incomplete flagging
  it('7-9. Distinguishes all 4 calibration protocols, enforces stems for sub-harmonic calibration, flags unreachable targets, and preserves exact DSP Delta', () => {
    const stems = generateCompositeWithStems({
      sampleRate: 48000,
      durationSec: 0.75,
      f0: 210,
      subHarmonicType: 'f0_3',
      subHarmonicLevel: 0.65,
      noiseAmount: 0.08,
      vibratoDepthCents: 15,
      vibratoRateHz: 5.2,
      spectralEnvelope: 'formant_a',
      seed: 2440,
    });

    // Rejects matched_subharmonic_attenuation without stems
    expect(() =>
      prepareBlindSession({
        sourceSamples: stems.mix,
        sampleRate: stems.sampleRate,
        sourceId: 's_no_stems',
        sourceLabel: 'No Stems',
        baseParams: DEFAULT_PARAMETERS,
        algorithms: ['B', 'C', 'C2'],
        regionStartSec: 0.15,
        regionEndSec: 0.65,
        levelMatch: true,
        protocol: 'matched_subharmonic_attenuation',
      })
    ).toThrow(/groundTruthStems/);

    // 1) equal_amount
    const eqSess = prepareBlindSession({
      sourceSamples: stems.mix,
      sampleRate: stems.sampleRate,
      sourceId: 's_eq',
      sourceLabel: 'Equal',
      baseParams: { ...DEFAULT_PARAMETERS, amount: 70 },
      algorithms: ['B', 'C', 'C2'],
      regionStartSec: 0.2,
      regionEndSec: 0.65,
      levelMatch: true,
      protocol: 'equal_amount',
      fixedMapping: { X: 'B', Y: 'C', Z: 'C2' },
    });
    expect(eqSess.snapshot.protocolInterpretation).toBe('equal_amount');
    expect(eqSess.snapshot.candidateSnapshots.X.params.amount).toBe(70);
    expect(eqSess.snapshot.candidateSnapshots.Z.params.amount).toBe(70);
    for (const slot of ['X', 'Y', 'Z'] as const) {
      expect(eqSess.snapshot.candidateSnapshots[slot].dspDeltaReconstructionMaxErr).toBeLessThan(1e-6);
    }

    // 2) matched_delta_energy
    const deltaSess = prepareBlindSession({
      sourceSamples: stems.mix,
      sampleRate: stems.sampleRate,
      sourceId: 's_delta',
      sourceLabel: 'Delta RMS',
      baseParams: { ...DEFAULT_PARAMETERS, amount: 65 },
      algorithms: ['B', 'C', 'C2'],
      regionStartSec: 0.2,
      regionEndSec: 0.65,
      levelMatch: true,
      protocol: 'matched_delta_energy',
      fixedMapping: { X: 'B', Y: 'C', Z: 'C2' },
    });
    expect(deltaSess.snapshot.protocolInterpretation).toBe('matched_delta_energy');
    expect(deltaSess.snapshot.candidateSnapshots.X.calibration?.metric).toBe('delta_rms');
    expect(deltaSess.snapshot.candidateSnapshots.Z.calibration?.calibrationError).not.toBeNull();

    // 3) matched_subharmonic_attenuation with known stems (achievable + unreachable target!)
    const subOk = prepareBlindSession({
      sourceSamples: stems.mix,
      sampleRate: stems.sampleRate,
      sourceId: 's_sub_ok',
      sourceLabel: 'SubH Ok',
      baseParams: { ...DEFAULT_PARAMETERS, amount: 70 },
      algorithms: ['B', 'C', 'C2'],
      regionStartSec: 0.2,
      regionEndSec: 0.65,
      levelMatch: true,
      protocol: 'matched_subharmonic_attenuation',
      groundTruthStems: stems,
      targetSubHarmonicAttenDb: 4.0,
      calibrationToleranceDb: 1.0,
      fixedMapping: { X: 'B', Y: 'C', Z: 'C2' },
    });
    expect(subOk.snapshot.protocolInterpretation).toBe('matched_subharmonic_attenuation');
    expect(subOk.snapshot.hasGroundTruthStems).toBe(true);
    expect(subOk.snapshot.candidateSnapshots.Z.calibration?.metric).toBe('subharmonic_attenuation_db');

    // Unreachable target (45 dB sub-harmonic attenuation) must flag incomplete = true with best approx!
    const subUnreachable = prepareBlindSession({
      sourceSamples: stems.mix,
      sampleRate: stems.sampleRate,
      sourceId: 's_sub_unreach',
      sourceLabel: 'SubH Unreachable',
      baseParams: { ...DEFAULT_PARAMETERS, amount: 70 },
      algorithms: ['B', 'C', 'C2'],
      regionStartSec: 0.2,
      regionEndSec: 0.65,
      levelMatch: true,
      protocol: 'matched_subharmonic_attenuation',
      groundTruthStems: stems,
      targetSubHarmonicAttenDb: 45.0,
      calibrationToleranceDb: 0.5,
      fixedMapping: { X: 'B', Y: 'C', Z: 'C2' },
    });
    expect(subUnreachable.snapshot.calibrationIncomplete).toBe(true);
    expect(subUnreachable.snapshot.candidateSnapshots.Z.calibration?.incomplete).toBe(true);
    expect(subUnreachable.snapshot.candidateSnapshots.Z.calibration?.achievedTarget).toBe(false);
    expect(subUnreachable.snapshot.candidateSnapshots.Z.calibration?.calibrationError).toBeGreaterThan(10);

    // 4) perceptually_matched
    const manSess = prepareBlindSession({
      sourceSamples: stems.mix,
      sampleRate: stems.sampleRate,
      sourceId: 's_man',
      sourceLabel: 'Manual',
      baseParams: DEFAULT_PARAMETERS,
      algorithms: ['B', 'C', 'C2'],
      regionStartSec: 0.2,
      regionEndSec: 0.65,
      levelMatch: true,
      protocol: 'perceptually_matched',
      customAmounts: { B: 40, C: 75, C2: 85 },
      fixedMapping: { X: 'B', Y: 'C', Z: 'C2' },
    });
    expect(manSess.snapshot.protocolInterpretation).toBe('perceptually_matched');
    expect(manSess.snapshot.candidateSnapshots.X.params.amount).toBe(40);
    expect(manSess.snapshot.candidateSnapshots.Y.params.amount).toBe(75);
    expect(manSess.snapshot.candidateSnapshots.Z.params.amount).toBe(85);
  }, 30000);

  // 10, 11, 12, 13. Historical compatibility, exposure-gated validation, partial vs complete, snapshot sanitization & transport resilience
  it('10-13. Enforces active-playback exposure integrity, rejects unheard ratings, separates partial/complete sessions, preserves legacy matched_attenuation as Delta RMS, and sanitizes frozen snapshots', async () => {
    // Sanitized parameters in frozen snapshot (out-of-range inputs must be clamped before freeze!)
    const sig = generateSignal({
      ...DEFAULT_SIGNAL_LAB_CONFIG,
      type: 'period_doubling',
      sampleRate: 48000,
      durationSec: 0.6,
      f0: 200,
      seed: 2450,
    });
    const session = prepareBlindSession({
      sourceSamples: sig.samples,
      sampleRate: sig.sampleRate,
      sourceId: 's_sanitize',
      sourceLabel: 'Sanitize Test',
      baseParams: { ...DEFAULT_PARAMETERS, amount: 180, minPitchHz: 20, maxAttenuationDb: 99 },
      algorithms: ['B', 'C', 'C2'],
      regionStartSec: 0.1,
      regionEndSec: 0.5,
      levelMatch: true,
      protocol: 'equal_amount',
      fixedMapping: { X: 'B', Y: 'C', Z: 'C2' },
    });
    expect(Object.isFrozen(session.snapshot)).toBe(true);
    expect(session.snapshot.candidateSnapshots.X.params.amount).toBe(100);
    expect(session.snapshot.candidateSnapshots.X.params.minPitchHz).toBe(50);
    expect(session.snapshot.candidateSnapshots.X.params.maxAttenuationDb).toBe(36);

    // Transport exposure tracking: paused switches MUST NOT count as exposure!
    const backend = new MockTransportBackend();
    const transport = new SynchronizedAuditionTransport(backend, 18);
    transport.loadDuration(2.0);
    await transport.switchKey(resolvePlaybackKey('X', false, 'dsp'));
    await transport.switchKey(resolvePlaybackKey('Y', false, 'dsp'));
    expect(transport.getExposureSnapshot().X.totalMs).toBe(0);
    expect(transport.getExposureSnapshot().Y.totalMs).toBe(0);
    expect(transport.getAuditionedTargets().size).toBe(0);

    // Active playback with rapid switches & DSP Delta separation
    await transport.play(resolvePlaybackKey('original', false, 'dsp'));
    backend.timeSec = 0.6; // 600 ms on original
    await transport.switchKey(resolvePlaybackKey('X', false, 'dsp'));
    backend.timeSec = 1.1; // 500 ms on X normal
    await transport.switchKey(resolvePlaybackKey('X', true, 'dsp'));
    backend.timeSec = 1.4; // 300 ms on X DSP Delta
    await transport.switchKey(resolvePlaybackKey('Z', false, 'dsp'));
    backend.timeSec = 1.9; // 500 ms on Z normal
    transport.stop(false);

    const exp = transport.getExposureSnapshot();
    expect(exp.original.normalMs).toBeCloseTo(600, 1);
    expect(exp.X.normalMs).toBeCloseTo(500, 1);
    expect(exp.X.dspDeltaMs).toBeCloseTo(300, 1);
    expect(exp.X.totalMs).toBeCloseTo(800, 1);
    expect(exp.Y.totalMs).toBe(0); // Y was NEVER played!
    expect(exp.Z.normalMs).toBeCloseTo(500, 1);

    // Rating unheard candidate Y must be REJECTED!
    const badRatings = createEmptyTrialRatings();
    badRatings.Y.naturalness = 4;
    const badCheck = validateTrialSubmission(badRatings, null, transport.getAuditionedTargets(), exp);
    expect(badCheck.valid).toBe(false);
    expect(badCheck.invalidUnheardSlots).toEqual(['Y']);

    // Selecting unheard Y as overall preference must be REJECTED!
    const okXRatings = createEmptyTrialRatings();
    okXRatings.X.naturalness = 4;
    const badPrefCheck = validateTrialSubmission(okXRatings, 'Y', transport.getAuditionedTargets(), exp);
    expect(badPrefCheck.valid).toBe(false);

    // Selecting overallPreference when only 1 target was heard must be REJECTED!
    const oneTargetExp: SessionExposureMap = {
      ...createEmptySessionExposureMap(),
      X: { normalMs: 500, dspDeltaMs: 0, auditionDeltaMs: 0, totalMs: 500, playbackStarts: 1 },
    };
    expect(
      validateTrialSubmission(okXRatings, 'X', new Set(['X']), oneTargetExp).valid
    ).toBe(false);

    // Partial session (only X and Z heard & rated) is VALID as `partial`
    okXRatings.Z.naturalness = 5;
    const partialCheck = validateTrialSubmission(okXRatings, 'Z', transport.getAuditionedTargets(), exp);
    expect(partialCheck.valid).toBe(true);
    expect(partialCheck.completeness).toBe('partial');

    // Complete session (all X, Y, Z heard and all 7*3 + overall rated) is `complete`
    const fullExp: SessionExposureMap = {
      original: { normalMs: 500, dspDeltaMs: 0, auditionDeltaMs: 0, totalMs: 500, playbackStarts: 1 },
      X: { normalMs: 500, dspDeltaMs: 0, auditionDeltaMs: 0, totalMs: 500, playbackStarts: 1 },
      Y: { normalMs: 500, dspDeltaMs: 0, auditionDeltaMs: 0, totalMs: 500, playbackStarts: 1 },
      Z: { normalMs: 500, dspDeltaMs: 0, auditionDeltaMs: 0, totalMs: 500, playbackStarts: 1 },
    };
    const fullRatings = createEmptyTrialRatings();
    for (const slot of ['X', 'Y', 'Z'] as const) {
      for (const c of RATING_CRITERIA_V2) {
        fullRatings[slot][c.key] = slot === 'Z' ? 5 : 3;
      }
    }
    const completeCheck = validateTrialSubmission(
      fullRatings,
      'Z',
      new Set(['original', 'X', 'Y', 'Z']),
      fullExp
    );
    expect(completeCheck.valid).toBe(true);
    expect(completeCheck.completeness).toBe('complete');

    // Invalidation clears exposure and stops voices cleanly
    transport.invalidateSession();
    expect(transport.getExposureSnapshot().X.totalMs).toBe(0);
    expect(backend.activeVoices.size).toBe(0);

    // Historical v2 record with `protocol: 'matched_attenuation'` MUST map to legacy Delta RMS!
    expect(interpretProtocol('matched_attenuation')).toBe('legacy_matched_attenuation_delta_rms');
    const legacyV2: BlindTrialRecordV2 = {
      schema: 'veludo-m23-blind-listening-v2',
      trialId: 'legacy_v2_01',
      submittedAtIso: '2026-12-27T00:00:00.000Z',
      evaluatorId: 'eval_legacy',
      corpusEntryId: 'c1',
      snapshot: { ...session.snapshot, protocol: 'matched_attenuation' },
      auditionedTargets: ['original', 'X', 'Z'],
      auditionedDeltaModes: ['dsp'],
      ratings: okXRatings,
      overallPreference: 'Z',
      notes: 'historical delta rms record',
    };
    const normLegacy = normalizeBlindTrialRecord(legacyV2);
    expect(normLegacy.protocolInterpretation).toBe('legacy_matched_attenuation_delta_rms');
    expect(normLegacy.completeness).toBe('partial');

    const v3Complete: BlindTrialRecordV3 = {
      schema: 'veludo-m24-blind-listening-v3',
      trialId: 'v3_complete_01',
      submittedAtIso: '2026-12-28T00:00:00.000Z',
      evaluatorId: 'eval_new',
      corpusEntryId: 'c1',
      snapshot: session.snapshot,
      protocolInterpretation: 'equal_amount',
      completeness: 'complete',
      auditionedTargets: ['original', 'X', 'Y', 'Z'],
      auditionedDeltaModes: [],
      exposureByTarget: fullExp,
      ratings: fullRatings,
      overallPreference: 'Z',
      notes: 'complete v3 trial',
    };

    const agg = aggregateListeningSessions([legacyV2, v3Complete]);
    expect(agg.totalTrials).toBe(2);
    expect(agg.completeTrials).toBe(1);
    expect(agg.partialTrials).toBe(1);
    expect(agg.byProtocolInterpretation.legacy_matched_attenuation_delta_rms).toBe(1);
    expect(agg.byProtocolInterpretation.matched_subharmonic_attenuation).toBe(0);
    expect(agg.byAlgorithm.C2?.completeTrialPreferenceWins).toBe(1);
    expect(agg.byAlgorithm.C2?.preferenceWins).toBe(2);

    const csv = exportTrialsToCsv([legacyV2, v3Complete]);
    expect(csv).toContain('legacy_matched_attenuation_delta_rms,partial');
    expect(csv).toContain('equal_amount,complete');
  });

  // 14. Reconstructed-audio harmonic protection on 200 Hz (f0/2) -> 300 Hz comparing B, C, C2
  it('14. Validates reconstructed-audio harmonic protection on 200 Hz (f0/2) -> 300 Hz jump across Modes B, C, and C2', () => {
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
      for (let m = 1; m <= 10; m++) s += (1.0 / m) * Math.sin(m * ph1);
      if (n < jumpSample) {
        for (let m = 1; m <= 8; m++) s += (0.55 / m) * Math.sin((2 * m - 1) * phSub);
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

    const repB = evaluateDynamicTransitionAudioDomain(samples, sr, { ...common, algorithm: 'B' }, 0.45, 300.0);
    const repC = evaluateDynamicTransitionAudioDomain(samples, sr, { ...common, algorithm: 'C' }, 0.45, 300.0);
    const repC2 = evaluateDynamicTransitionAudioDomain(samples, sr, { ...common, algorithm: 'C2' }, 0.45, 300.0);

    // Distinct timing components reported cleanly
    expect(repC2.algorithmicLatencyMs).toBeCloseTo((2048 / 48000) * 1000, 2);
    expect(repC2.pitchDetectionLagMs).toBeLessThan(20);

    // C2 translates mask protection into reconstructed output audio cleanly vs both B and C!
    expect(repC2.audioPeakFundamentalAttenDb).toBeLessThan(0.25);
    expect(repC2.audioPeakFundamentalAttenDb).toBeLessThan(repC.audioPeakFundamentalAttenDb);
    expect(repC2.audioPeakFundamentalAttenDb).toBeLessThan(repB.audioPeakFundamentalAttenDb);
    expect(repC2.audioFundamentalRecoveryMs).toBeLessThan(repC.audioFundamentalRecoveryMs);
    expect(repC2.audioFundamentalRecoveryMs).toBeLessThan(repB.audioFundamentalRecoveryMs);
    expect(repC2.transitionRmsErrorDb).toBeLessThan(repC.transitionRmsErrorDb - 10);
    expect(repC2.clickDiscontinuityRatio).toBeLessThan(1.15);
  });

  // 15 & 16. Block-size invariance (64..1024) + Telemetry mode invariance (full/scalar/off)
  it('15-16. Enforces exact block-size invariance (64/128/256/512/1024) and telemetry invariance (full/scalar/off) for Mode B and Mode C2', () => {
    const sig = generateSignal({
      ...DEFAULT_SIGNAL_LAB_CONFIG,
      type: 'period_doubling',
      sampleRate: 48000,
      durationSec: 0.25,
      f0: 200,
      seed: 2460,
    });

    for (const algorithm of ['B', 'C2'] as SweetnessAlgorithm[]) {
      const ref = renderOffline(sig.samples, sig.sampleRate, { ...DEFAULT_PARAMETERS, algorithm, amount: 80 }, 128, false);
      const refHash = sha256Float32LE(ref.samples);

      for (const blockSize of [64, 256, 512, 1024]) {
        const alt = renderOffline(sig.samples, sig.sampleRate, { ...DEFAULT_PARAMETERS, algorithm, amount: 80 }, blockSize, false);
        expect(sha256Float32LE(alt.samples)).toBe(refHash);
      }

      for (const mode of ['full', 'scalar', 'off'] as const) {
        const engine = new VeludoEngine(sig.sampleRate, { ...DEFAULT_PARAMETERS, algorithm, amount: 80 });
        engine.setTelemetryMode(mode);
        engine.setParameters({ ...DEFAULT_PARAMETERS, algorithm, amount: 80 }, true);
        const out = new Float32Array(sig.samples.length);
        for (let off = 0; off < sig.samples.length; off += 128) {
          const count = Math.min(128, sig.samples.length - off);
          engine.processBlock(sig.samples.subarray(off, off + count), out.subarray(off, off + count), count);
        }
        expect(sha256Float32LE(out)).toBe(refHash);
      }
    }
  });

  // 17. Extreme configuration robustness (out-of-range, NaN, clipping, silence)
  it('17. Remains strictly finite and stable under extreme parameters, NaN inputs, clipping, and silence', () => {
    const sr = 48000;
    const len = 8192;
    const hostile = new Float32Array(len);
    for (let i = 0; i < len; i++) {
      if (i % 500 === 0) hostile[i] = Number.NaN;
      else if (i % 700 === 0) hostile[i] = Number.POSITIVE_INFINITY;
      else if (i < 2048) hostile[i] = 0;
      else hostile[i] = i % 2 === 0 ? 4.5 : -4.5;
    }

    const extremeParams = sanitizeParameters({
      amount: Number.NaN,
      adaptive: 999,
      bandLowHz: 5000,
      bandHighHz: 50,
      minPitchHz: -100,
      maxPitchHz: 99999,
      maxAttenuationDb: 120,
      outputGainDb: 50,
      fftSize: 9999 as unknown as 2048,
      algorithm: 'C2',
    });

    const engine = new VeludoEngine(sr, extremeParams);
    engine.setParameters(extremeParams, true);
    const out = new Float32Array(len);
    for (let off = 0; off < len; off += 128) {
      engine.processBlock(hostile.subarray(off, off + 128), out.subarray(off, off + 128), 128);
    }
    for (let i = 0; i < len; i++) {
      expect(Number.isFinite(out[i])).toBe(true);
    }
  });
});
