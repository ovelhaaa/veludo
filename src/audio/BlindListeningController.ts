/**
 * BlindListeningController — Methodologically Hardened Blind Listening Lab (M2.3 -> M2.4).
 *
 * Pure TypeScript (zero React dependencies) so every invariant is directly verifiable in Vitest:
 *  - Synchronized crossfaded playback across Original / X / Y / Z / Delta preserving time position & loop
 *    without accidental simultaneous playback of multiple active voices.
 *  - Real listening exposure tracking (`normalMs`, `dspDeltaMs`, `auditionDeltaMs`, `totalMs`, `playbackStarts`)
 *    accumulated exclusively during active playback (paused button clicks never count as exposure).
 *  - Four methodologically distinct comparison protocols:
 *      1. `equal_amount`: same nominal `amount` across candidates.
 *      2. `matched_subharmonic_attenuation`: calibrates `amount` (0..100%) to match true sub-harmonic
 *         attenuation (dB) via multivariate stem decomposition — strictly requires known ground-truth stems.
 *      3. `matched_delta_energy`: calibrates `amount` (0..100%) to match removed-energy Delta RMS
 *         (explicitly distinct from roughness reduction).
 *      4. `perceptually_matched`: manual pre-blind per-algorithm amounts.
 *  - Non-monotonic calibration search across full 0..100% range with coarse sweep + local refinement,
 *    recording `targetValue`, `achievedValue`, `calibrationError`, `foundAmount`, `checkedMonotonic`,
 *    and `incomplete` when a candidate cannot reach the target within tolerance.
 *  - Immutable trial session snapshot frozen at render time with sanitized DSP parameters.
 *  - Strict rating integrity: rejects ratings on unheard candidates and ungrounded overall preferences,
 *    and cleanly distinguishes `complete` vs `partial` sessions.
 *  - Full backward compatibility with historical M2.3 v2 records, preserving historical
 *    `matched_attenuation` strictly as legacy Delta RMS calibration (`legacy_matched_attenuation_delta_rms`).
 */

import {
  sanitizeParameters,
  SweetnessAlgorithm,
  VeludoParameters,
} from '../dsp/engine/Parameters';
import { evaluateCompositeStemsMultivariate } from '../dsp/analysis/ValidationMetrics';
import { renderOffline } from './OfflineRenderer';

export const VELUDO_DSP_VERSION = '2.4.0-m2.4-freeze-candidate';

export type SlotKey = 'X' | 'Y' | 'Z';
export type AuditionTarget = 'original' | SlotKey;
export type DeltaMode = 'dsp' | 'audition';

export type BlindProtocol =
  | 'equal_amount'
  | 'matched_subharmonic_attenuation'
  | 'matched_delta_energy'
  | 'perceptually_matched';

/**
 * Historical M2.3 protocol identifier retained strictly for read-only backward compatibility.
 * Must NEVER be reinterpreted as `matched_subharmonic_attenuation`.
 */
export type LegacyBlindProtocol = 'matched_attenuation';

export type StoredBlindProtocol = BlindProtocol | LegacyBlindProtocol;

export type ProtocolInterpretation =
  | 'equal_amount'
  | 'matched_subharmonic_attenuation'
  | 'matched_delta_energy'
  | 'perceptually_matched'
  | 'legacy_matched_attenuation_delta_rms';

export type SessionCompleteness = 'complete' | 'partial';

export type RatingCriterionKey =
  | 'naturalness'
  | 'roughnessReduction'
  | 'vocalIdentity'
  | 'vibratoPreservation'
  | 'breathPreservation'
  | 'formantIntegrity'
  | 'artifactsAbsence';

export type SlotRatingsV2 = Record<RatingCriterionKey, number | null>;

export const RATING_CRITERIA_V2: ReadonlyArray<{
  key: RatingCriterionKey;
  label: string;
  hint: string;
}> = [
  { key: 'naturalness', label: 'Naturalness', hint: '1 = synthetic · 5 = natural' },
  { key: 'roughnessReduction', label: 'Roughness Reduction', hint: '1 = none · 5 = strong' },
  { key: 'vocalIdentity', label: 'Vocal Identity', hint: '1 = altered · 5 = intact' },
  { key: 'vibratoPreservation', label: 'Vibrato Preservation', hint: '1 = degraded · 5 = intact' },
  { key: 'breathPreservation', label: 'Breath Preservation', hint: '1 = stripped · 5 = natural air' },
  { key: 'formantIntegrity', label: 'Formant Integrity', hint: '1 = hollow/shifted · 5 = intact' },
  { key: 'artifactsAbsence', label: 'Artifact Freedom', hint: '1 = metallic/glitchy · 5 = clean' },
];

export function createEmptySlotRatings(): SlotRatingsV2 {
  return {
    naturalness: null,
    roughnessReduction: null,
    vocalIdentity: null,
    vibratoPreservation: null,
    breathPreservation: null,
    formantIntegrity: null,
    artifactsAbsence: null,
  };
}

export function createEmptyTrialRatings(): Record<SlotKey, SlotRatingsV2> {
  return {
    X: createEmptySlotRatings(),
    Y: createEmptySlotRatings(),
    Z: createEmptySlotRatings(),
  };
}

export interface TargetExposureRecord {
  readonly normalMs: number;
  readonly dspDeltaMs: number;
  readonly auditionDeltaMs: number;
  readonly totalMs: number;
  readonly playbackStarts: number;
}

export type SessionExposureMap = Record<AuditionTarget, TargetExposureRecord>;

export function createEmptyExposureRecord(): TargetExposureRecord {
  return {
    normalMs: 0,
    dspDeltaMs: 0,
    auditionDeltaMs: 0,
    totalMs: 0,
    playbackStarts: 0,
  };
}

export function createEmptySessionExposureMap(): SessionExposureMap {
  return {
    original: createEmptyExposureRecord(),
    X: createEmptyExposureRecord(),
    Y: createEmptyExposureRecord(),
    Z: createEmptyExposureRecord(),
  };
}

export interface GroundTruthStems {
  readonly harmonicStem: Float32Array;
  readonly subHarmonicStem: Float32Array;
  readonly residualStem: Float32Array;
  readonly transientStem: Float32Array;
}

export interface CandidateCalibrationReport {
  readonly metric: 'none' | 'subharmonic_attenuation_db' | 'delta_rms' | 'manual';
  readonly isReference: boolean;
  readonly targetValue: number | null;
  readonly achievedValue: number | null;
  readonly calibrationError: number | null;
  readonly tolerance: number | null;
  readonly foundAmount: number;
  readonly checkedMonotonic: boolean | null;
  readonly achievedTarget: boolean;
  readonly incomplete: boolean;
  readonly note: string;
}

export interface CandidateRenderSnapshot {
  readonly slot: SlotKey;
  readonly algorithm: SweetnessAlgorithm;
  readonly params: Readonly<VeludoParameters>;
  readonly dryRms: number;
  readonly wetRawRms: number;
  readonly wetAuditionRms: number;
  readonly levelMatchGainLinear: number;
  readonly levelMatchGainDb: number;
  readonly dspDeltaRms: number;
  readonly auditionDeltaRms: number;
  readonly dspDeltaReconstructionMaxErr: number;
  readonly calibration?: CandidateCalibrationReport;
}

export interface ImmutableTrialSnapshot {
  readonly sessionId: string;
  readonly createdAtIso: string;
  readonly dspVersion: string;
  readonly sourceId: string;
  readonly sourceLabel: string;
  readonly inputAudioHash: string;
  readonly regionAudioHash: string;
  readonly sampleRate: number;
  readonly totalSourceDurationSec: number;
  readonly regionStartSec: number;
  readonly regionEndSec: number;
  readonly regionDurationSec: number;
  readonly preRollSec: number;
  readonly protocol: StoredBlindProtocol;
  readonly protocolInterpretation?: ProtocolInterpretation;
  readonly hasGroundTruthStems?: boolean;
  readonly calibrationIncomplete?: boolean;
  readonly levelMatchEnabled: boolean;
  readonly defaultDeltaMode: DeltaMode;
  readonly fftSize: number;
  readonly windowType: string;
  readonly pitchBackend: string;
  readonly noiseFloorBackend: string;
  readonly latencySamples: number;
  readonly mapping: Readonly<Record<SlotKey, SweetnessAlgorithm>>;
  readonly candidateSnapshots: Readonly<Record<SlotKey, CandidateRenderSnapshot>>;
}

export interface PreparedBlindSession {
  readonly snapshot: ImmutableTrialSnapshot;
  readonly dryAligned: Float32Array;
  readonly wetRawBySlot: Readonly<Record<SlotKey, Float32Array>>;
  readonly wetAuditionBySlot: Readonly<Record<SlotKey, Float32Array>>;
  readonly dspDeltaBySlot: Readonly<Record<SlotKey, Float32Array>>;
  readonly auditionDeltaBySlot: Readonly<Record<SlotKey, Float32Array>>;
}

export interface BlindTrialRecordV2 {
  readonly schema: 'veludo-m23-blind-listening-v2';
  readonly trialId: string;
  readonly submittedAtIso: string;
  readonly evaluatorId: string;
  readonly corpusEntryId: string;
  readonly snapshot: ImmutableTrialSnapshot;
  readonly auditionedTargets: ReadonlyArray<AuditionTarget>;
  readonly auditionedDeltaModes: ReadonlyArray<DeltaMode>;
  readonly ratings: Readonly<Record<SlotKey, SlotRatingsV2>>;
  readonly overallPreference: AuditionTarget | 'tie' | null;
  readonly notes: string;
}

export interface BlindTrialRecordV3 {
  readonly schema: 'veludo-m24-blind-listening-v3';
  readonly trialId: string;
  readonly submittedAtIso: string;
  readonly evaluatorId: string;
  readonly corpusEntryId: string;
  readonly snapshot: ImmutableTrialSnapshot;
  readonly protocolInterpretation: ProtocolInterpretation;
  readonly completeness: SessionCompleteness;
  readonly auditionedTargets: ReadonlyArray<AuditionTarget>;
  readonly auditionedDeltaModes: ReadonlyArray<DeltaMode>;
  readonly exposureByTarget: Readonly<SessionExposureMap>;
  readonly ratings: Readonly<Record<SlotKey, SlotRatingsV2>>;
  readonly overallPreference: AuditionTarget | 'tie' | null;
  readonly notes: string;
}

export type BlindTrialRecord = BlindTrialRecordV2 | BlindTrialRecordV3;

export interface NormalizedBlindTrialRecord {
  readonly rawSchema: 'veludo-m23-blind-listening-v2' | 'veludo-m24-blind-listening-v3';
  readonly trialId: string;
  readonly submittedAtIso: string;
  readonly evaluatorId: string;
  readonly corpusEntryId: string;
  readonly snapshot: ImmutableTrialSnapshot;
  readonly protocolInterpretation: ProtocolInterpretation;
  readonly completeness: SessionCompleteness;
  readonly auditionedTargets: ReadonlyArray<AuditionTarget>;
  readonly auditionedDeltaModes: ReadonlyArray<DeltaMode>;
  readonly exposureByTarget: Readonly<SessionExposureMap> | null;
  readonly ratings: Readonly<Record<SlotKey, SlotRatingsV2>>;
  readonly overallPreference: AuditionTarget | 'tie' | null;
  readonly notes: string;
}

export interface PrepareBlindSessionOptions {
  readonly sourceSamples: Float32Array;
  readonly sampleRate: number;
  readonly sourceId: string;
  readonly sourceLabel: string;
  readonly baseParams: VeludoParameters;
  readonly algorithms: readonly [SweetnessAlgorithm, SweetnessAlgorithm, SweetnessAlgorithm];
  readonly regionStartSec: number;
  readonly regionEndSec: number;
  readonly preRollMaxSec?: number;
  readonly levelMatch: boolean;
  readonly protocol: BlindProtocol;
  /** Required when protocol === 'matched_subharmonic_attenuation'. Must match `sourceSamples.length`. */
  readonly groundTruthStems?: GroundTruthStems;
  /** Optional explicit target sub-harmonic attenuation (dB) for `matched_subharmonic_attenuation`. */
  readonly targetSubHarmonicAttenDb?: number;
  /** Optional tolerance (dB) for `matched_subharmonic_attenuation` (default 0.5 dB). */
  readonly calibrationToleranceDb?: number;
  /** Optional explicit target Delta RMS for `matched_delta_energy`. */
  readonly targetDeltaRms?: number;
  /** Optional relative tolerance fraction for `matched_delta_energy` (default 0.05 = 5%). */
  readonly calibrationRelativeTolerance?: number;
  /** Used when protocol === 'perceptually_matched' (manual pre-blind per-algorithm amounts 0..100). */
  readonly customAmounts?: Partial<Record<SweetnessAlgorithm, number>>;
  /** Optional deterministic RNG in [0, 1) for reproducible tests. */
  readonly rng?: () => number;
  /** Optional fixed mapping override for tests. */
  readonly fixedMapping?: Record<SlotKey, SweetnessAlgorithm>;
}

export function interpretProtocol(protocol: StoredBlindProtocol): ProtocolInterpretation {
  if (protocol === 'matched_attenuation') {
    return 'legacy_matched_attenuation_delta_rms';
  }
  return protocol;
}

export function normalizeBlindTrialRecord(record: BlindTrialRecord): NormalizedBlindTrialRecord {
  const protocolInterpretation =
    record.schema === 'veludo-m24-blind-listening-v3'
      ? record.protocolInterpretation
      : interpretProtocol(record.snapshot.protocol);

  const exposureByTarget =
    record.schema === 'veludo-m24-blind-listening-v3' ? record.exposureByTarget : null;

  const heardSet = new Set<AuditionTarget>(
    exposureByTarget
      ? (['original', 'X', 'Y', 'Z'] as AuditionTarget[]).filter(
          (t) => exposureByTarget[t].totalMs > 0
        )
      : record.auditionedTargets
  );

  let allSlotsHeardAndRated = true;
  for (const slot of ['X', 'Y', 'Z'] as SlotKey[]) {
    if (!heardSet.has(slot)) {
      allSlotsHeardAndRated = false;
      break;
    }
    for (const c of RATING_CRITERIA_V2) {
      const v = record.ratings[slot][c.key];
      if (v === null || v === undefined || !Number.isFinite(v)) {
        allSlotsHeardAndRated = false;
        break;
      }
    }
    if (!allSlotsHeardAndRated) break;
  }
  const computedCompleteness: SessionCompleteness =
    allSlotsHeardAndRated && record.overallPreference !== null ? 'complete' : 'partial';

  return {
    rawSchema: record.schema,
    trialId: record.trialId,
    submittedAtIso: record.submittedAtIso,
    evaluatorId: record.evaluatorId,
    corpusEntryId: record.corpusEntryId,
    snapshot: record.snapshot,
    protocolInterpretation,
    completeness:
      record.schema === 'veludo-m24-blind-listening-v3'
        ? record.completeness
        : computedCompleteness,
    auditionedTargets: record.auditionedTargets,
    auditionedDeltaModes: record.auditionedDeltaModes,
    exposureByTarget,
    ratings: record.ratings,
    overallPreference: record.overallPreference,
    notes: record.notes,
  };
}

/**
 * Deterministic 64-bit hex digest (two independent 32-bit FNV-1a passes over quantized samples)
 * for local audio integrity & immutable session snapshots without async SubtleCrypto overhead.
 */
export function computeAudioHashHex(samples: Float32Array, sampleRate: number): string {
  let h1 = 0x811c9dc5 ^ (sampleRate >>> 0);
  let h2 = 0x9e3779b9 ^ (samples.length >>> 0);
  const step = Math.max(1, Math.floor(samples.length / 16384));
  for (let i = 0; i < samples.length; i += step) {
    const q = Math.round(Math.max(-1, Math.min(1, samples[i])) * 32767) & 0xffff;
    h1 ^= q;
    h1 = Math.imul(h1, 0x01000193) >>> 0;
    h2 ^= (q ^ (i & 0xffff)) & 0xffff;
    h2 = Math.imul(h2, 0x85ebca6b) >>> 0;
  }
  return `${h1.toString(16).padStart(8, '0')}${h2.toString(16).padStart(8, '0')}`;
}

export function computeRms(samples: Float32Array): number {
  if (samples.length === 0) return 0;
  let sumSq = 0;
  for (let i = 0; i < samples.length; i++) {
    sumSq += samples[i] * samples[i];
  }
  return Math.sqrt(sumSq / samples.length);
}

export function shuffleCandidateAlgorithms(
  algorithms: readonly [SweetnessAlgorithm, SweetnessAlgorithm, SweetnessAlgorithm],
  rng: () => number = Math.random
): Record<SlotKey, SweetnessAlgorithm> {
  const arr: SweetnessAlgorithm[] = [algorithms[0], algorithms[1], algorithms[2]];
  for (let i = arr.length - 1; i > 0; i--) {
    const j = Math.floor(rng() * (i + 1));
    const tmp = arr[i];
    arr[i] = arr[j];
    arr[j] = tmp;
  }
  return { X: arr[0], Y: arr[1], Z: arr[2] };
}

function deepFreeze<T>(obj: T): T {
  if (obj === null || typeof obj !== 'object') return obj;
  if (ArrayBuffer.isView(obj)) return obj;
  Object.freeze(obj);
  for (const key of Object.keys(obj as Record<string, unknown>)) {
    deepFreeze((obj as Record<string, unknown>)[key]);
  }
  return obj;
}

function makeRenderParams(
  sanitizedBase: VeludoParameters,
  algorithm: SweetnessAlgorithm,
  amount: number
): VeludoParameters {
  return sanitizeParameters(
    {
      ...sanitizedBase,
      algorithm,
      amount,
      bypass: false,
      deltaListen: false,
      levelMatch: false,
      mix: 100,
      outputGainDb: 0,
    },
    sanitizedBase
  );
}

function renderWithPreRoll(
  sourceSamples: Float32Array,
  sampleRate: number,
  startSample: number,
  endSample: number,
  preRollSamples: number,
  params: VeludoParameters
): { alignedRegion: Float32Array; latencySamples: number } {
  const sliceStart = Math.max(0, startSample - preRollSamples);
  const actualPreRoll = startSample - sliceStart;
  const sub = sourceSamples.subarray(sliceStart, endSample);
  const res = renderOffline(sub, sampleRate, params, 512, true);
  const regionLen = endSample - startSample;
  const alignedRegion = new Float32Array(regionLen);
  alignedRegion.set(res.samples.subarray(actualPreRoll, actualPreRoll + regionLen));
  return { alignedRegion, latencySamples: res.latencySamples };
}

function deltaRmsOf(wet: Float32Array, dry: Float32Array): number {
  let sumSq = 0;
  const len = Math.min(wet.length, dry.length);
  for (let i = 0; i < len; i++) {
    const d = wet[i] - dry[i];
    sumSq += d * d;
  }
  return Math.sqrt(sumSq / Math.max(1, len));
}

function measureSubHarmonicAttenDb(
  sourceSamples: Float32Array,
  stems: GroundTruthStems,
  sampleRate: number,
  startSample: number,
  endSample: number,
  preRollSamples: number,
  params: VeludoParameters
): number {
  const sliceStart = Math.max(0, startSample - preRollSamples);
  const mv = evaluateCompositeStemsMultivariate(
    sourceSamples.subarray(sliceStart, endSample),
    stems.harmonicStem.subarray(sliceStart, endSample),
    stems.subHarmonicStem.subarray(sliceStart, endSample),
    stems.residualStem.subarray(sliceStart, endSample),
    stems.transientStem.subarray(sliceStart, endSample),
    sampleRate,
    params
  );
  return mv.lsSubHarmonicReductionDb;
}

interface NonMonotonicSearchPoint {
  amount: number;
  value: number;
  audio: Float32Array;
  params: VeludoParameters;
  latencySamples: number;
}

/**
 * Non-monotonic 1D target search across full `amount` domain `[0..100]`:
 *  1. Evaluates a coarse grid `[0, 15, 30, 45, 60, 75, 90, 100]` to detect non-monotonicity and
 *     avoid getting trapped by local plateaus or inversions.
 *  2. Identifies any interval `[a, b]` straddling `targetValue` (choosing the closest straddling
 *     bracket if multiple exist), or falls back to the bracket around the global best grid point.
 *  3. Runs bounded local refinement (5 steps) to refine `amount` to integer precision.
 */
function searchCalibrationAmount(
  targetValue: number,
  tolerance: number,
  monotonicEpsilon: number,
  evaluateAt: (amount: number) => NonMonotonicSearchPoint
): {
  best: NonMonotonicSearchPoint;
  checkedMonotonic: boolean;
  achievedTarget: boolean;
  calibrationError: number;
} {
  const coarseGrid = [0, 15, 30, 45, 60, 75, 90, 100];
  const samples: NonMonotonicSearchPoint[] = coarseGrid.map((amt) => evaluateAt(amt));

  // Monotonicity check across coarse sweep (non-decreasing within epsilon)
  let checkedMonotonic = true;
  for (let i = 1; i < samples.length; i++) {
    if (samples[i].value + monotonicEpsilon < samples[i - 1].value) {
      checkedMonotonic = false;
      break;
    }
  }

  let best = samples[0];
  let bestErr = Math.abs(best.value - targetValue);
  let bestGridIdx = 0;

  for (let i = 1; i < samples.length; i++) {
    const err = Math.abs(samples[i].value - targetValue);
    if (err < bestErr) {
      bestErr = err;
      best = samples[i];
      bestGridIdx = i;
    }
  }

  // Find straddling bracket [samples[i], samples[i+1]] if target lies between them
  let bracketLoIdx = -1;
  let bracketHiIdx = -1;
  let bestBracketMidErr = Number.POSITIVE_INFINITY;
  for (let i = 0; i < samples.length - 1; i++) {
    const v0 = samples[i].value;
    const v1 = samples[i + 1].value;
    const straddles =
      (v0 <= targetValue && v1 >= targetValue) || (v0 >= targetValue && v1 <= targetValue);
    if (straddles) {
      const midErr = Math.min(Math.abs(v0 - targetValue), Math.abs(v1 - targetValue));
      if (midErr < bestBracketMidErr) {
        bestBracketMidErr = midErr;
        bracketLoIdx = i;
        bracketHiIdx = i + 1;
      }
    }
  }

  if (bracketLoIdx >= 0 && bracketHiIdx >= 0) {
    let loPt = samples[bracketLoIdx];
    let hiPt = samples[bracketHiIdx];
    for (let iter = 0; iter < 5; iter++) {
      if (hiPt.amount - loPt.amount <= 1) break;
      const midAmt = Math.round((loPt.amount + hiPt.amount) * 0.5);
      if (midAmt === loPt.amount || midAmt === hiPt.amount) break;
      const midPt = evaluateAt(midAmt);
      const err = Math.abs(midPt.value - targetValue);
      if (err < bestErr) {
        bestErr = err;
        best = midPt;
      }
      const loToMidStraddles =
        (loPt.value <= targetValue && midPt.value >= targetValue) ||
        (loPt.value >= targetValue && midPt.value <= targetValue);
      if (loToMidStraddles) {
        hiPt = midPt;
      } else {
        loPt = midPt;
      }
    }
  } else {
    // Refine locally around the global best grid point (handles interior peaks/valleys without straddling)
    let loAmt = coarseGrid[Math.max(0, bestGridIdx - 1)];
    let hiAmt = coarseGrid[Math.min(coarseGrid.length - 1, bestGridIdx + 1)];
    for (let iter = 0; iter < 4; iter++) {
      if (hiAmt - loAmt <= 2) break;
      const q1 = Math.round(loAmt + (hiAmt - loAmt) / 3);
      const q2 = Math.round(hiAmt - (hiAmt - loAmt) / 3);
      const p1 = evaluateAt(q1);
      const p2 = evaluateAt(q2);
      const e1 = Math.abs(p1.value - targetValue);
      const e2 = Math.abs(p2.value - targetValue);
      if (e1 < bestErr) {
        bestErr = e1;
        best = p1;
      }
      if (e2 < bestErr) {
        bestErr = e2;
        best = p2;
      }
      if (e1 <= e2) {
        hiAmt = q2;
      } else {
        loAmt = q1;
      }
    }
  }

  return {
    best,
    checkedMonotonic,
    achievedTarget: bestErr <= tolerance,
    calibrationError: bestErr,
  };
}

/**
 * Prepares a complete, immutable Blind Listening session with sanitized DSP parameters,
 * latency alignment, stabilization pre-roll, protocol-controlled calibration (supporting
 * non-monotonic search across 0..100%), and validated DSP vs Audition Delta buffers.
 */
export function prepareBlindSession(options: PrepareBlindSessionOptions): PreparedBlindSession {
  const {
    sourceSamples,
    sampleRate,
    sourceId,
    sourceLabel,
    baseParams,
    algorithms,
    levelMatch,
    protocol,
    groundTruthStems,
    targetSubHarmonicAttenDb,
    calibrationToleranceDb = 0.5,
    targetDeltaRms,
    calibrationRelativeTolerance = 0.05,
    customAmounts,
    rng,
    fixedMapping,
  } = options;

  if (protocol === 'matched_subharmonic_attenuation') {
    if (!groundTruthStems) {
      throw new Error(
        'Protocol "matched_subharmonic_attenuation" requires known groundTruthStems (synthetic ground truth). ' +
          'For real recordings without isolated stems, use "equal_amount", "matched_delta_energy", or "perceptually_matched".'
      );
    }
    const len = sourceSamples.length;
    if (
      groundTruthStems.harmonicStem.length !== len ||
      groundTruthStems.subHarmonicStem.length !== len ||
      groundTruthStems.residualStem.length !== len ||
      groundTruthStems.transientStem.length !== len
    ) {
      throw new Error('groundTruthStems lengths must match sourceSamples.length.');
    }
  }

  const sanitizedBase = sanitizeParameters(baseParams);

  const totalSamples = sourceSamples.length;
  const totalSourceDurationSec = totalSamples / Math.max(1, sampleRate);
  const safeStartSec = Math.max(0, Math.min(totalSourceDurationSec - 0.05, options.regionStartSec));
  const safeEndSec = Math.max(
    safeStartSec + Math.min(0.25, Math.max(0.05, totalSourceDurationSec - safeStartSec)),
    Math.min(totalSourceDurationSec, options.regionEndSec)
  );

  const startSample = Math.max(0, Math.min(totalSamples - 1, Math.round(safeStartSec * sampleRate)));
  const endSample = Math.max(startSample + 1, Math.min(totalSamples, Math.round(safeEndSec * sampleRate)));
  const regionLen = endSample - startSample;

  const preRollMaxSec = options.preRollMaxSec ?? 0.5;
  const requestedPreRoll = Math.round(preRollMaxSec * sampleRate);
  const actualPreRollSamples = Math.min(startSample, requestedPreRoll);

  const dryAligned = new Float32Array(regionLen);
  dryAligned.set(sourceSamples.subarray(startSample, endSample));
  const dryRms = computeRms(dryAligned);

  const mapping = fixedMapping ? { ...fixedMapping } : shuffleCandidateAlgorithms(algorithms, rng);

  const paramsByAlgo = new Map<SweetnessAlgorithm, VeludoParameters>();
  const rawByAlgo = new Map<SweetnessAlgorithm, Float32Array>();
  const calByAlgo = new Map<SweetnessAlgorithm, CandidateCalibrationReport>();
  let latencySamples: number = sanitizedBase.fftSize;

  if (protocol === 'matched_delta_energy') {
    const refAlgo = algorithms.includes('B') ? 'B' : algorithms[0];
    let resolvedTargetDeltaRms = targetDeltaRms;

    if (resolvedTargetDeltaRms === undefined) {
      const refParams = makeRenderParams(sanitizedBase, refAlgo, sanitizedBase.amount);
      const rendered = renderWithPreRoll(
        sourceSamples,
        sampleRate,
        startSample,
        endSample,
        actualPreRollSamples,
        refParams
      );
      latencySamples = rendered.latencySamples;
      const dRms = deltaRmsOf(rendered.alignedRegion, dryAligned);
      resolvedTargetDeltaRms = dRms;
      paramsByAlgo.set(refAlgo, refParams);
      rawByAlgo.set(refAlgo, rendered.alignedRegion);
      calByAlgo.set(refAlgo, {
        metric: 'delta_rms',
        isReference: true,
        targetValue: dRms,
        achievedValue: dRms,
        calibrationError: 0,
        tolerance: Math.max(1e-4, dRms * calibrationRelativeTolerance),
        foundAmount: refParams.amount,
        checkedMonotonic: null,
        achievedTarget: true,
        incomplete: false,
        note: 'Reference candidate for Delta RMS matching (removed energy, NOT equivalent to sub-harmonic roughness reduction).',
      });
    }

    const targetVal = Math.max(0, resolvedTargetDeltaRms);
    const tol = Math.max(1e-4, targetVal * calibrationRelativeTolerance);

    for (const algo of algorithms) {
      if (rawByAlgo.has(algo)) continue;
      const result = searchCalibrationAmount(targetVal, tol, 1e-4, (amt) => {
        const p = makeRenderParams(sanitizedBase, algo, amt);
        const r = renderWithPreRoll(
          sourceSamples,
          sampleRate,
          startSample,
          endSample,
          actualPreRollSamples,
          p
        );
        return {
          amount: amt,
          value: deltaRmsOf(r.alignedRegion, dryAligned),
          audio: r.alignedRegion,
          params: p,
          latencySamples: r.latencySamples,
        };
      });
      latencySamples = result.best.latencySamples;
      paramsByAlgo.set(algo, result.best.params);
      rawByAlgo.set(algo, result.best.audio);
      calByAlgo.set(algo, {
        metric: 'delta_rms',
        isReference: false,
        targetValue: targetVal,
        achievedValue: result.best.value,
        calibrationError: result.calibrationError,
        tolerance: tol,
        foundAmount: result.best.amount,
        checkedMonotonic: result.checkedMonotonic,
        achievedTarget: result.achievedTarget,
        incomplete: !result.achievedTarget,
        note: result.achievedTarget
          ? `Matched Delta RMS within tolerance (err ${result.calibrationError.toFixed(5)}).`
          : `Calibration incomplete: best approximation in 0..100% achieved ${result.best.value.toFixed(5)} vs target ${targetVal.toFixed(5)} (err ${result.calibrationError.toFixed(5)} > tol ${tol.toFixed(5)}).`,
      });
    }
  } else if (protocol === 'matched_subharmonic_attenuation') {
    const stems = groundTruthStems!;
    const refAlgo = algorithms.includes('B') ? 'B' : algorithms[0];
    let resolvedTargetDb = targetSubHarmonicAttenDb;

    if (resolvedTargetDb === undefined) {
      const refParams = makeRenderParams(sanitizedBase, refAlgo, sanitizedBase.amount);
      const rendered = renderWithPreRoll(
        sourceSamples,
        sampleRate,
        startSample,
        endSample,
        actualPreRollSamples,
        refParams
      );
      latencySamples = rendered.latencySamples;
      const refDb = measureSubHarmonicAttenDb(
        sourceSamples,
        stems,
        sampleRate,
        startSample,
        endSample,
        actualPreRollSamples,
        refParams
      );
      resolvedTargetDb = refDb;
      paramsByAlgo.set(refAlgo, refParams);
      rawByAlgo.set(refAlgo, rendered.alignedRegion);
      calByAlgo.set(refAlgo, {
        metric: 'subharmonic_attenuation_db',
        isReference: true,
        targetValue: refDb,
        achievedValue: refDb,
        calibrationError: 0,
        tolerance: calibrationToleranceDb,
        foundAmount: refParams.amount,
        checkedMonotonic: null,
        achievedTarget: true,
        incomplete: false,
        note: `Reference candidate for multivariate sub-harmonic attenuation (${refDb.toFixed(2)} dB).`,
      });
    }

    const targetVal = resolvedTargetDb;
    const tol = Math.max(0.05, calibrationToleranceDb);

    for (const algo of algorithms) {
      if (rawByAlgo.has(algo)) continue;
      const result = searchCalibrationAmount(targetVal, tol, 0.05, (amt) => {
        const p = makeRenderParams(sanitizedBase, algo, amt);
        const r = renderWithPreRoll(
          sourceSamples,
          sampleRate,
          startSample,
          endSample,
          actualPreRollSamples,
          p
        );
        const attDb = measureSubHarmonicAttenDb(
          sourceSamples,
          stems,
          sampleRate,
          startSample,
          endSample,
          actualPreRollSamples,
          p
        );
        return {
          amount: amt,
          value: attDb,
          audio: r.alignedRegion,
          params: p,
          latencySamples: r.latencySamples,
        };
      });
      latencySamples = result.best.latencySamples;
      paramsByAlgo.set(algo, result.best.params);
      rawByAlgo.set(algo, result.best.audio);
      calByAlgo.set(algo, {
        metric: 'subharmonic_attenuation_db',
        isReference: false,
        targetValue: targetVal,
        achievedValue: result.best.value,
        calibrationError: result.calibrationError,
        tolerance: tol,
        foundAmount: result.best.amount,
        checkedMonotonic: result.checkedMonotonic,
        achievedTarget: result.achievedTarget,
        incomplete: !result.achievedTarget,
        note: result.achievedTarget
          ? `Matched sub-harmonic attenuation within ±${tol.toFixed(2)} dB (achieved ${result.best.value.toFixed(2)} dB vs ${targetVal.toFixed(2)} dB).`
          : `Calibration incomplete: best approximation in 0..100% achieved ${result.best.value.toFixed(2)} dB vs target ${targetVal.toFixed(2)} dB (err ${result.calibrationError.toFixed(2)} dB > tol ${tol.toFixed(2)} dB).`,
      });
    }
  } else {
    for (const algo of algorithms) {
      const amt =
        protocol === 'perceptually_matched' && customAmounts?.[algo] !== undefined
          ? Math.max(0, Math.min(100, customAmounts[algo]!))
          : sanitizedBase.amount;
      const p = makeRenderParams(sanitizedBase, algo, amt);
      const rendered = renderWithPreRoll(
        sourceSamples,
        sampleRate,
        startSample,
        endSample,
        actualPreRollSamples,
        p
      );
      latencySamples = rendered.latencySamples;
      paramsByAlgo.set(algo, p);
      rawByAlgo.set(algo, rendered.alignedRegion);
      calByAlgo.set(algo, {
        metric: protocol === 'perceptually_matched' ? 'manual' : 'none',
        isReference: false,
        targetValue: null,
        achievedValue: null,
        calibrationError: null,
        tolerance: null,
        foundAmount: p.amount,
        checkedMonotonic: null,
        achievedTarget: true,
        incomplete: false,
        note:
          protocol === 'perceptually_matched'
            ? `Manual pre-blind amount (${p.amount}%).`
            : `Equal nominal amount (${p.amount}%).`,
      });
    }
  }

  const wetRawBySlot: Record<SlotKey, Float32Array> = {
    X: new Float32Array(0),
    Y: new Float32Array(0),
    Z: new Float32Array(0),
  };
  const wetAuditionBySlot: Record<SlotKey, Float32Array> = {
    X: new Float32Array(0),
    Y: new Float32Array(0),
    Z: new Float32Array(0),
  };
  const dspDeltaBySlot: Record<SlotKey, Float32Array> = {
    X: new Float32Array(0),
    Y: new Float32Array(0),
    Z: new Float32Array(0),
  };
  const auditionDeltaBySlot: Record<SlotKey, Float32Array> = {
    X: new Float32Array(0),
    Y: new Float32Array(0),
    Z: new Float32Array(0),
  };
  const candidateSnapshots: Record<SlotKey, CandidateRenderSnapshot> = {} as Record<
    SlotKey,
    CandidateRenderSnapshot
  >;

  let anyCalibrationIncomplete = false;

  for (const slot of ['X', 'Y', 'Z'] as SlotKey[]) {
    const algo = mapping[slot];
    const wetRaw = rawByAlgo.get(algo)!;
    const p = paramsByAlgo.get(algo)!;
    const cal = calByAlgo.get(algo)!;
    if (cal.incomplete) anyCalibrationIncomplete = true;
    const wetRawRms = computeRms(wetRaw);

    let gainLin = 1.0;
    if (levelMatch && wetRawRms > 1e-6 && dryRms > 1e-6) {
      gainLin = Math.max(0.5, Math.min(2.0, dryRms / wetRawRms));
    }
    const wetAudition = new Float32Array(regionLen);
    const dspDelta = new Float32Array(regionLen);
    const auditionDelta = new Float32Array(regionLen);

    let maxReconErr = 0.0;
    for (let i = 0; i < regionLen; i++) {
      const dryVal = dryAligned[i];
      const rawVal = wetRaw[i];
      const audVal = rawVal * gainLin;
      const dDsp = rawVal - dryVal;
      wetAudition[i] = audVal;
      dspDelta[i] = dDsp;
      auditionDelta[i] = audVal - dryVal;

      const reconErr = Math.abs(dryVal + dDsp - rawVal);
      if (reconErr > maxReconErr) maxReconErr = reconErr;
    }

    wetRawBySlot[slot] = wetRaw;
    wetAuditionBySlot[slot] = wetAudition;
    dspDeltaBySlot[slot] = dspDelta;
    auditionDeltaBySlot[slot] = auditionDelta;

    candidateSnapshots[slot] = {
      slot,
      algorithm: algo,
      params: { ...p },
      dryRms,
      wetRawRms,
      wetAuditionRms: computeRms(wetAudition),
      levelMatchGainLinear: gainLin,
      levelMatchGainDb: gainLin > 1e-6 ? 20 * Math.log10(gainLin) : 0,
      dspDeltaRms: computeRms(dspDelta),
      auditionDeltaRms: computeRms(auditionDelta),
      dspDeltaReconstructionMaxErr: maxReconErr,
      calibration: cal,
    };
  }

  const snapshot: ImmutableTrialSnapshot = deepFreeze({
    sessionId: `sess_${Date.now().toString(36)}_${Math.floor((rng ?? Math.random)() * 1e6)
      .toString(36)
      .padStart(4, '0')}`,
    createdAtIso: new Date().toISOString(),
    dspVersion: VELUDO_DSP_VERSION,
    sourceId,
    sourceLabel,
    inputAudioHash: computeAudioHashHex(sourceSamples, sampleRate),
    regionAudioHash: computeAudioHashHex(dryAligned, sampleRate),
    sampleRate,
    totalSourceDurationSec,
    regionStartSec: startSample / sampleRate,
    regionEndSec: endSample / sampleRate,
    regionDurationSec: regionLen / sampleRate,
    preRollSec: actualPreRollSamples / sampleRate,
    protocol,
    protocolInterpretation: interpretProtocol(protocol),
    hasGroundTruthStems: Boolean(groundTruthStems),
    calibrationIncomplete: anyCalibrationIncomplete,
    levelMatchEnabled: levelMatch,
    defaultDeltaMode: 'dsp' as DeltaMode,
    fftSize: sanitizedBase.fftSize,
    windowType: sanitizedBase.windowType,
    pitchBackend: sanitizedBase.pitchBackend,
    noiseFloorBackend: sanitizedBase.noiseFloorBackend,
    latencySamples,
    mapping: { ...mapping },
    candidateSnapshots,
  });

  return {
    snapshot,
    dryAligned,
    wetRawBySlot,
    wetAuditionBySlot,
    dspDeltaBySlot,
    auditionDeltaBySlot,
  };
}

export interface TrialValidationResult {
  readonly valid: boolean;
  readonly reason: string;
  readonly ratedCount: number;
  readonly totalCriteria: number;
  readonly unratedCriteriaCount: number;
  readonly completeness: SessionCompleteness;
  readonly heardTargets: ReadonlyArray<AuditionTarget>;
  readonly unheardSlots: ReadonlyArray<SlotKey>;
  readonly invalidUnheardSlots: ReadonlyArray<SlotKey>;
  readonly ratedSlots: ReadonlyArray<SlotKey>;
}

/**
 * Validates that a human listener actually listened via active playback and only rated
 * candidates they were genuinely exposed to.
 *
 * Enforces M2.4 Section 5 integrity:
 *  - Blocks empty submissions and ratings on unheard candidates.
 *  - Blocks overall preference pointing to an unheard target or lacking comparative exposure (>= 2 heard targets).
 *  - Explicitly classifies valid trials as `complete` vs `partial`.
 */
export function validateTrialSubmission(
  ratings: Record<SlotKey, SlotRatingsV2>,
  overallPreference: AuditionTarget | 'tie' | null,
  auditionedTargets: ReadonlySet<AuditionTarget>,
  exposureByTarget?: Readonly<SessionExposureMap>,
  options?: { minExposureMs?: number }
): TrialValidationResult {
  const minExposureMs = Math.max(0.001, options?.minExposureMs ?? 1);

  const isTargetHeard = (target: AuditionTarget): boolean => {
    if (exposureByTarget) {
      return exposureByTarget[target].totalMs >= minExposureMs;
    }
    return auditionedTargets.has(target);
  };

  const heardTargets: AuditionTarget[] = (['original', 'X', 'Y', 'Z'] as AuditionTarget[]).filter(
    isTargetHeard
  );
  const unheardSlots: SlotKey[] = (['X', 'Y', 'Z'] as SlotKey[]).filter((s) => !isTargetHeard(s));

  let ratedCount = 0;
  const totalCriteria = 3 * RATING_CRITERIA_V2.length + 1;
  const ratedSlots: SlotKey[] = [];
  const invalidUnheardSlots: SlotKey[] = [];

  for (const slot of ['X', 'Y', 'Z'] as SlotKey[]) {
    let slotHasAnyRating = false;
    for (const c of RATING_CRITERIA_V2) {
      if (ratings[slot][c.key] !== null) {
        ratedCount++;
        slotHasAnyRating = true;
      }
    }
    if (slotHasAnyRating) {
      ratedSlots.push(slot);
      if (!isTargetHeard(slot)) {
        invalidUnheardSlots.push(slot);
      }
    }
  }
  if (overallPreference !== null) {
    ratedCount++;
  }

  const unratedCriteriaCount = totalCriteria - ratedCount;
  const allThreeSlotsHeard = unheardSlots.length === 0;
  const completeness: SessionCompleteness =
    allThreeSlotsHeard && ratedCount === totalCriteria && overallPreference !== null
      ? 'complete'
      : 'partial';

  if (heardTargets.length === 0) {
    return {
      valid: false,
      reason: 'Audition at least one stimulus via active playback before submitting a blind trial.',
      ratedCount,
      totalCriteria,
      unratedCriteriaCount,
      completeness,
      heardTargets,
      unheardSlots,
      invalidUnheardSlots,
      ratedSlots,
    };
  }

  if (invalidUnheardSlots.length > 0) {
    return {
      valid: false,
      reason: `Cannot submit ratings for unheard candidate(s): ${invalidUnheardSlots.join(', ')}. Play each rated candidate first.`,
      ratedCount,
      totalCriteria,
      unratedCriteriaCount,
      completeness,
      heardTargets,
      unheardSlots,
      invalidUnheardSlots,
      ratedSlots,
    };
  }

  if (overallPreference !== null) {
    if (overallPreference !== 'tie' && !isTargetHeard(overallPreference)) {
      return {
        valid: false,
        reason: `Cannot choose "${overallPreference}" as overall preference without auditioning it during active playback.`,
        ratedCount,
        totalCriteria,
        unratedCriteriaCount,
        completeness,
        heardTargets,
        unheardSlots,
        invalidUnheardSlots,
        ratedSlots,
      };
    }
    if (heardTargets.length < 2) {
      return {
        valid: false,
        reason: 'Overall preference requires auditioning at least two stimuli for comparison.',
        ratedCount,
        totalCriteria,
        unratedCriteriaCount,
        completeness,
        heardTargets,
        unheardSlots,
        invalidUnheardSlots,
        ratedSlots,
      };
    }
  }

  if (ratedCount === 0) {
    return {
      valid: false,
      reason: 'Evaluate at least one criterion or overall preference before revealing.',
      ratedCount,
      totalCriteria,
      unratedCriteriaCount,
      completeness,
      heardTargets,
      unheardSlots,
      invalidUnheardSlots,
      ratedSlots,
    };
  }

  return {
    valid: true,
    reason: '',
    ratedCount,
    totalCriteria,
    unratedCriteriaCount,
    completeness,
    heardTargets,
    unheardSlots,
    invalidUnheardSlots,
    ratedSlots,
  };
}

/**
 * Exports recorded Blind Listening trials (v2 and v3) to RFC 4180 CSV with explicit empty cells
 * for `null` (never substituting default scores such as 3 or 0), preserving column compatibility
 * while appending M2.4 completeness, protocol interpretation, calibration, and exposure telemetry.
 */
export function exportTrialsToCsv(trials: ReadonlyArray<BlindTrialRecord>): string {
  const header = [
    'trialId',
    'submittedAtIso',
    'evaluatorId',
    'corpusEntryId',
    'sourceId',
    'sourceLabel',
    'inputAudioHash',
    'regionStartSec',
    'regionEndSec',
    'sampleRate',
    'protocol',
    'levelMatch',
    'fftSize',
    'windowType',
    'pitchBackend',
    'noiseFloorBackend',
    'dspVersion',
    'slot',
    'algorithm',
    'amount',
    'levelMatchGainDb',
    'auditioned',
    'naturalness',
    'roughnessReduction',
    'vocalIdentity',
    'vibratoPreservation',
    'breathPreservation',
    'formantIntegrity',
    'artifactsAbsence',
    'overallPreference',
    'preferredAlgorithm',
    'notes',
    'schemaVersion',
    'protocolInterpretation',
    'completeness',
    'calibrationIncomplete',
    'calibrationError',
    'exposureTotalMs',
    'exposureNormalMs',
    'exposureDspDeltaMs',
    'exposureAuditionDeltaMs',
  ];

  const esc = (v: unknown): string => {
    if (v === null || v === undefined) return '';
    const s = String(v);
    if (/[",\n\r]/.test(s)) {
      return `"${s.replace(/"/g, '""')}"`;
    }
    return s;
  };

  const lines: string[] = [header.join(',')];
  for (const rawTrial of trials) {
    const t = normalizeBlindTrialRecord(rawTrial);
    const prefAlgo =
      t.overallPreference === 'X' || t.overallPreference === 'Y' || t.overallPreference === 'Z'
        ? t.snapshot.mapping[t.overallPreference]
        : t.overallPreference ?? '';

    for (const slot of ['X', 'Y', 'Z'] as SlotKey[]) {
      const snap = t.snapshot.candidateSnapshots[slot];
      const r = t.ratings[slot];
      const exp = t.exposureByTarget ? t.exposureByTarget[slot] : null;
      const cal = snap.calibration;
      const row = [
        t.trialId,
        t.submittedAtIso,
        t.evaluatorId,
        t.corpusEntryId,
        t.snapshot.sourceId,
        t.snapshot.sourceLabel,
        t.snapshot.inputAudioHash,
        t.snapshot.regionStartSec.toFixed(3),
        t.snapshot.regionEndSec.toFixed(3),
        t.snapshot.sampleRate,
        t.snapshot.protocol,
        t.snapshot.levelMatchEnabled,
        t.snapshot.fftSize,
        t.snapshot.windowType,
        t.snapshot.pitchBackend,
        t.snapshot.noiseFloorBackend,
        t.snapshot.dspVersion,
        slot,
        snap.algorithm,
        snap.params.amount,
        snap.levelMatchGainDb.toFixed(3),
        t.auditionedTargets.includes(slot),
        r.naturalness,
        r.roughnessReduction,
        r.vocalIdentity,
        r.vibratoPreservation,
        r.breathPreservation,
        r.formantIntegrity,
        r.artifactsAbsence,
        t.overallPreference,
        prefAlgo,
        t.notes,
        t.rawSchema,
        t.protocolInterpretation,
        t.completeness,
        cal ? cal.incomplete : '',
        cal && cal.calibrationError !== null ? cal.calibrationError.toFixed(5) : '',
        exp ? exp.totalMs.toFixed(1) : '',
        exp ? exp.normalMs.toFixed(1) : '',
        exp ? exp.dspDeltaMs.toFixed(1) : '',
        exp ? exp.auditionDeltaMs.toFixed(1) : '',
      ];
      lines.push(row.map(esc).join(','));
    }
  }
  return lines.join('\n');
}

// ============================================================================
// Synchronized Crossfaded Playback Controller (Testable without DOM AudioContext)
// ============================================================================

export type PlaybackBufferKey =
  | 'original'
  | 'X'
  | 'Y'
  | 'Z'
  | 'X_dsp'
  | 'Y_dsp'
  | 'Z_dsp'
  | 'X_audition'
  | 'Y_audition'
  | 'Z_audition';

export function resolvePlaybackKey(
  target: AuditionTarget,
  deltaListen: boolean,
  deltaMode: DeltaMode
): PlaybackBufferKey {
  if (target === 'original') return 'original';
  if (!deltaListen) return target;
  return `${target}_${deltaMode}` as PlaybackBufferKey;
}

function parsePlaybackKey(key: PlaybackBufferKey): {
  target: AuditionTarget;
  kind: 'normal' | 'dsp' | 'audition';
} {
  if (key === 'original') return { target: 'original', kind: 'normal' };
  if (key.endsWith('_dsp')) {
    return { target: key.slice(0, 1) as SlotKey, kind: 'dsp' };
  }
  if (key.endsWith('_audition')) {
    return { target: key.slice(0, 1) as SlotKey, kind: 'audition' };
  }
  return { target: key as SlotKey, kind: 'normal' };
}

export interface ActiveVoiceHandle {
  readonly id: number;
  readonly key: PlaybackBufferKey;
  readonly startOffsetSec: number;
  fadeOutAndStop(atTimeSec: number, fadeSec: number): void;
  stopImmediately(): void;
  setLoop(loop: boolean): void;
}

export interface AudioTransportBackend {
  nowSec(): number;
  ensureRunning(): Promise<void>;
  startVoice(
    key: PlaybackBufferKey,
    offsetSec: number,
    loop: boolean,
    fadeInSec: number,
    onNaturalEnd: () => void
  ): ActiveVoiceHandle | null;
}

interface MutableExposureRecord {
  normalMs: number;
  dspDeltaMs: number;
  auditionDeltaMs: number;
  totalMs: number;
  playbackStarts: number;
}

/**
 * Coordinates synchronized playback across Original / X / Y / Z / Delta with smooth crossfading,
 * exact position preservation on switches, loop continuity, guaranteed single active voice,
 * and real active-playback exposure accumulation per target (separated into normal vs DSP/Audition Delta).
 */
export class SynchronizedAuditionTransport {
  private readonly backend: AudioTransportBackend;
  private readonly crossfadeSec: number;
  private durationSec: number = 0;
  private loop: boolean = true;
  private isPlaying: boolean = false;
  private activeKey: PlaybackBufferKey = 'original';
  private activeVoice: ActiveVoiceHandle | null = null;
  private fadingVoices: Set<ActiveVoiceHandle> = new Set();
  private playStartCtxTime: number = 0;
  private playStartOffsetSec: number = 0;
  private pausedOffsetSec: number = 0;
  private sessionGeneration: number = 0;

  // Real active-playback listening exposure tracking (M2.4 Section 5)
  private exposure: Record<AuditionTarget, MutableExposureRecord> =
    SynchronizedAuditionTransport.makeMutableExposure();
  private exposureSegmentStartCtxTime: number = 0;
  private exposureSegmentKey: PlaybackBufferKey | null = null;

  constructor(backend: AudioTransportBackend, crossfadeMs: number = 18) {
    this.backend = backend;
    this.crossfadeSec = Math.max(0.005, Math.min(0.05, crossfadeMs * 0.001));
  }

  private static makeMutableExposure(): Record<AuditionTarget, MutableExposureRecord> {
    return {
      original: { normalMs: 0, dspDeltaMs: 0, auditionDeltaMs: 0, totalMs: 0, playbackStarts: 0 },
      X: { normalMs: 0, dspDeltaMs: 0, auditionDeltaMs: 0, totalMs: 0, playbackStarts: 0 },
      Y: { normalMs: 0, dspDeltaMs: 0, auditionDeltaMs: 0, totalMs: 0, playbackStarts: 0 },
      Z: { normalMs: 0, dspDeltaMs: 0, auditionDeltaMs: 0, totalMs: 0, playbackStarts: 0 },
    };
  }

  private flushExposure(atCtxTimeSec?: number): void {
    if (!this.isPlaying || !this.exposureSegmentKey) return;
    const now = atCtxTimeSec ?? this.backend.nowSec();
    const elapsedMs = Math.max(0, (now - this.exposureSegmentStartCtxTime) * 1000.0);
    if (elapsedMs > 0) {
      const { target, kind } = parsePlaybackKey(this.exposureSegmentKey);
      const rec = this.exposure[target];
      if (kind === 'normal') rec.normalMs += elapsedMs;
      else if (kind === 'dsp') rec.dspDeltaMs += elapsedMs;
      else rec.auditionDeltaMs += elapsedMs;
      rec.totalMs += elapsedMs;
    }
    this.exposureSegmentStartCtxTime = now;
  }

  private beginExposureSegment(key: PlaybackBufferKey, atCtxTimeSec: number): void {
    const { target } = parsePlaybackKey(key);
    this.exposure[target].playbackStarts += 1;
    this.exposureSegmentKey = key;
    this.exposureSegmentStartCtxTime = atCtxTimeSec;
  }

  public resetExposure(): void {
    this.exposure = SynchronizedAuditionTransport.makeMutableExposure();
    if (this.isPlaying) {
      this.exposureSegmentStartCtxTime = this.backend.nowSec();
      this.exposureSegmentKey = this.activeKey;
    } else {
      this.exposureSegmentKey = null;
    }
  }

  public getExposureSnapshot(): SessionExposureMap {
    const now = this.backend.nowSec();
    const out: Record<AuditionTarget, MutableExposureRecord> = {
      original: { ...this.exposure.original },
      X: { ...this.exposure.X },
      Y: { ...this.exposure.Y },
      Z: { ...this.exposure.Z },
    };

    if (this.isPlaying && this.exposureSegmentKey) {
      const elapsedMs = Math.max(0, (now - this.exposureSegmentStartCtxTime) * 1000.0);
      if (elapsedMs > 0) {
        const { target, kind } = parsePlaybackKey(this.exposureSegmentKey);
        const rec = out[target];
        if (kind === 'normal') rec.normalMs += elapsedMs;
        else if (kind === 'dsp') rec.dspDeltaMs += elapsedMs;
        else rec.auditionDeltaMs += elapsedMs;
        rec.totalMs += elapsedMs;
      }
    }

    return out;
  }

  public getAuditionedTargets(minExposureMs: number = 1): Set<AuditionTarget> {
    const snap = this.getExposureSnapshot();
    const set = new Set<AuditionTarget>();
    for (const t of ['original', 'X', 'Y', 'Z'] as AuditionTarget[]) {
      if (snap[t].totalMs >= minExposureMs) {
        set.add(t);
      }
    }
    return set;
  }

  public getAuditionedDeltaModes(minExposureMs: number = 1): Set<DeltaMode> {
    const snap = this.getExposureSnapshot();
    const set = new Set<DeltaMode>();
    for (const s of ['X', 'Y', 'Z'] as SlotKey[]) {
      if (snap[s].dspDeltaMs >= minExposureMs) set.add('dsp');
      if (snap[s].auditionDeltaMs >= minExposureMs) set.add('audition');
    }
    return set;
  }

  public loadDuration(durationSec: number): void {
    this.invalidateSession();
    this.durationSec = Math.max(0, durationSec);
    this.pausedOffsetSec = 0;
    this.exposure = SynchronizedAuditionTransport.makeMutableExposure();
  }

  public getIsPlaying(): boolean {
    return this.isPlaying;
  }

  public getActiveKey(): PlaybackBufferKey {
    return this.activeKey;
  }

  public getActiveVoiceCount(): number {
    return this.activeVoice ? 1 : 0;
  }

  public getCurrentPositionSec(): number {
    if (this.durationSec <= 0) return 0;
    if (!this.isPlaying) {
      return Math.max(0, Math.min(this.durationSec, this.pausedOffsetSec));
    }
    const elapsed = Math.max(0, this.backend.nowSec() - this.playStartCtxTime);
    const raw = this.playStartOffsetSec + elapsed;
    if (this.loop) {
      return raw % this.durationSec;
    }
    return Math.min(this.durationSec, raw);
  }

  public setLoop(loop: boolean): void {
    if (this.isPlaying) {
      const pos = this.getCurrentPositionSec();
      this.playStartOffsetSec = pos;
      this.playStartCtxTime = this.backend.nowSec();
    }
    this.loop = loop;
    if (this.activeVoice) {
      this.activeVoice.setLoop(loop);
    }
  }

  public async play(
    key: PlaybackBufferKey,
    fromOffsetSec?: number,
    onEnded?: () => void
  ): Promise<void> {
    if (this.durationSec <= 0) return;
    const gen = this.sessionGeneration;
    await this.backend.ensureRunning();
    if (gen !== this.sessionGeneration) return;

    const now = this.backend.nowSec();
    this.flushExposure(now);

    const offset =
      fromOffsetSec !== undefined
        ? Math.max(0, Math.min(this.durationSec - 1e-4, fromOffsetSec))
        : this.isPlaying
          ? this.getCurrentPositionSec()
          : this.pausedOffsetSec >= this.durationSec - 0.01
            ? 0
            : this.pausedOffsetSec;

    this.stopAllVoicesImmediately();
    const voice = this.backend.startVoice(key, offset, this.loop, this.crossfadeSec, () => {
      if (this.activeVoice === voice && !this.loop) {
        this.flushExposure();
        this.activeVoice = null;
        this.isPlaying = false;
        this.exposureSegmentKey = null;
        this.pausedOffsetSec = 0;
        onEnded?.();
      }
    });
    if (!voice) return;

    this.activeVoice = voice;
    this.activeKey = key;
    this.playStartCtxTime = now;
    this.playStartOffsetSec = offset;
    this.isPlaying = true;
    this.beginExposureSegment(key, now);
  }

  /**
   * Switches target (e.g. X -> Y or Dry -> DSP Delta) without restarting at t=0.
   * Crossfades out the outgoing voice and starts the incoming voice at the exact same offset.
   * NOTE: Calling `switchKey` while paused ONLY updates target selection; it does NOT record
   * listening exposure or start audio playback.
   */
  public async switchKey(key: PlaybackBufferKey, onEnded?: () => void): Promise<number> {
    this.activeKey = key;
    if (!this.isPlaying || this.durationSec <= 0) {
      return this.pausedOffsetSec;
    }
    const gen = this.sessionGeneration;
    await this.backend.ensureRunning();
    if (gen !== this.sessionGeneration || !this.isPlaying) {
      return this.pausedOffsetSec;
    }

    const pos = this.getCurrentPositionSec();
    const now = this.backend.nowSec();
    this.flushExposure(now);

    for (const fv of this.fadingVoices) {
      fv.stopImmediately();
    }
    this.fadingVoices.clear();

    const outgoing = this.activeVoice;
    if (outgoing) {
      this.fadingVoices.add(outgoing);
      outgoing.fadeOutAndStop(now, this.crossfadeSec);
      this.activeVoice = null;
    }

    const incoming = this.backend.startVoice(key, pos, this.loop, this.crossfadeSec, () => {
      if (this.activeVoice === incoming && !this.loop) {
        this.flushExposure();
        this.activeVoice = null;
        this.isPlaying = false;
        this.exposureSegmentKey = null;
        this.pausedOffsetSec = 0;
        onEnded?.();
      }
    });
    if (!incoming) {
      this.isPlaying = false;
      this.exposureSegmentKey = null;
      return pos;
    }

    this.activeVoice = incoming;
    this.playStartCtxTime = now;
    this.playStartOffsetSec = pos;
    this.beginExposureSegment(key, now);
    return pos;
  }

  public async seek(offsetSec: number, onEnded?: () => void): Promise<void> {
    const clamped = Math.max(0, Math.min(Math.max(0, this.durationSec - 1e-4), offsetSec));
    this.pausedOffsetSec = clamped;
    if (this.isPlaying) {
      await this.play(this.activeKey, clamped, onEnded);
    }
  }

  public stop(resetToStart: boolean = false): void {
    const now = this.backend.nowSec();
    const pos = this.getCurrentPositionSec();
    this.flushExposure(now);
    this.stopAllVoicesImmediately();
    this.isPlaying = false;
    this.exposureSegmentKey = null;
    this.pausedOffsetSec = resetToStart ? 0 : pos;
  }

  public invalidateSession(): void {
    this.flushExposure();
    this.sessionGeneration++;
    this.stopAllVoicesImmediately();
    this.isPlaying = false;
    this.exposureSegmentKey = null;
    this.pausedOffsetSec = 0;
    this.exposure = SynchronizedAuditionTransport.makeMutableExposure();
  }

  private stopAllVoicesImmediately(): void {
    if (this.activeVoice) {
      this.activeVoice.stopImmediately();
      this.activeVoice = null;
    }
    for (const fv of this.fadingVoices) {
      fv.stopImmediately();
    }
    this.fadingVoices.clear();
  }
}

/**
 * Real Web Audio API adapter for SynchronizedAuditionTransport with click-free GainNode crossfades.
 */
export class WebAudioTransportBackend implements AudioTransportBackend {
  private ctx: AudioContext | null = null;
  private buffers: Partial<Record<PlaybackBufferKey, AudioBuffer>> = {};
  private nextVoiceId = 1;

  public loadSessionBuffers(session: PreparedBlindSession): void {
    const sr = session.snapshot.sampleRate;
    if (!this.ctx || this.ctx.sampleRate !== sr) {
      if (this.ctx) {
        this.ctx.close().catch(() => {});
      }
      const AudioCtx =
        window.AudioContext ||
        (window as unknown as { webkitAudioContext: typeof AudioContext }).webkitAudioContext;
      this.ctx = new AudioCtx({ sampleRate: sr });
    }
    const ctx = this.ctx;
    const toBuf = (samples: Float32Array): AudioBuffer => {
      const b = ctx.createBuffer(1, Math.max(1, samples.length), sr);
      b.getChannelData(0).set(samples);
      return b;
    };

    this.buffers = {
      original: toBuf(session.dryAligned),
      X: toBuf(session.wetAuditionBySlot.X),
      Y: toBuf(session.wetAuditionBySlot.Y),
      Z: toBuf(session.wetAuditionBySlot.Z),
      X_dsp: toBuf(session.dspDeltaBySlot.X),
      Y_dsp: toBuf(session.dspDeltaBySlot.Y),
      Z_dsp: toBuf(session.dspDeltaBySlot.Z),
      X_audition: toBuf(session.auditionDeltaBySlot.X),
      Y_audition: toBuf(session.auditionDeltaBySlot.Y),
      Z_audition: toBuf(session.auditionDeltaBySlot.Z),
    };
  }

  public nowSec(): number {
    return this.ctx ? this.ctx.currentTime : 0;
  }

  public async ensureRunning(): Promise<void> {
    if (this.ctx && this.ctx.state === 'suspended') {
      await this.ctx.resume();
    }
  }

  public startVoice(
    key: PlaybackBufferKey,
    offsetSec: number,
    loop: boolean,
    fadeInSec: number,
    onNaturalEnd: () => void
  ): ActiveVoiceHandle | null {
    const ctx = this.ctx;
    const buf = this.buffers[key];
    if (!ctx || !buf) return null;

    const src = ctx.createBufferSource();
    src.buffer = buf;
    src.loop = loop;
    src.loopStart = 0;
    src.loopEnd = buf.duration;

    const gain = ctx.createGain();
    const now = ctx.currentTime;
    gain.gain.setValueAtTime(0.0001, now);
    gain.gain.linearRampToValueAtTime(1.0, now + fadeInSec);

    src.connect(gain);
    gain.connect(ctx.destination);

    let stopped = false;
    src.onended = () => {
      if (!stopped) {
        stopped = true;
        try {
          src.disconnect();
          gain.disconnect();
        } catch {
          // Ignore disconnect errors
        }
        onNaturalEnd();
      }
    };

    const safeOffset = Math.max(0, Math.min(Math.max(0, buf.duration - 0.001), offsetSec));
    src.start(now, safeOffset);

    const id = this.nextVoiceId++;
    return {
      id,
      key,
      startOffsetSec: safeOffset,
      fadeOutAndStop(atTimeSec: number, fadeSec: number) {
        if (stopped) return;
        stopped = true;
        src.onended = null;
        try {
          gain.gain.cancelScheduledValues(atTimeSec);
          gain.gain.setValueAtTime(Math.max(0.0001, gain.gain.value), atTimeSec);
          gain.gain.linearRampToValueAtTime(0.0001, atTimeSec + fadeSec);
          src.stop(atTimeSec + fadeSec + 0.005);
        } catch {
          // Ignore already stopped
        }
      },
      stopImmediately() {
        if (stopped) return;
        stopped = true;
        src.onended = null;
        try {
          src.stop();
          src.disconnect();
          gain.disconnect();
        } catch {
          // Ignore already stopped
        }
      },
      setLoop(nextLoop: boolean) {
        src.loop = nextLoop;
      },
    };
  }

  public dispose(): void {
    this.buffers = {};
    if (this.ctx) {
      this.ctx.close().catch(() => {});
      this.ctx = null;
    }
  }
}
