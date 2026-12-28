/**
 * BlindListeningController — Methodologically hardened Blind Listening Lab V2 core (M2.3 Section 4).
 *
 * Pure TypeScript (zero React dependencies) so every invariant is directly verifiable in Vitest:
 *  - Synchronized crossfaded playback across Original / X / Y / Z / Delta preserving time position & loop
 *    without accidental simultaneous playback of multiple active voices.
 *  - Immutable trial session snapshot frozen at render time (audio hash, exact params, gains, latency,
 *    backends, FFT, window, DSP version, random mapping).
 *  - Separate DSP Delta (`wetRawAligned - dryAligned`, default) and Audition Delta (post-level-match)
 *    with numerical reconstruction validation (`dry + dspDelta ≈ wetRaw`).
 *  - Pre-roll stabilization window (excluded from audition buffer) so STFT/EAC/pitch trackers settle
 *    before the selected region starts.
 *  - Three explicit comparison protocols (`equal_amount`, `matched_attenuation`, `perceptually_matched`).
 *  - Explicit `null` ("Not evaluated") ratings across 8 criteria (zero fabricated/default middle scores),
 *    tracking which stimuli were actually auditioned, blocking accidental empty submission, and exporting
 *    clean JSON and CSV.
 */

import { SweetnessAlgorithm, VeludoParameters } from '../dsp/engine/Parameters';
import { renderOffline } from './OfflineRenderer';

export const VELUDO_DSP_VERSION = '2.3.0-m2.3';

export type SlotKey = 'X' | 'Y' | 'Z';
export type AuditionTarget = 'original' | SlotKey;
export type DeltaMode = 'dsp' | 'audition';
export type BlindProtocol = 'equal_amount' | 'matched_attenuation' | 'perceptually_matched';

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
  readonly protocol: BlindProtocol;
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
  /** Used when protocol === 'perceptually_matched' (manual pre-blind per-algorithm amounts 0..100). */
  readonly customAmounts?: Partial<Record<SweetnessAlgorithm, number>>;
  /** Optional deterministic RNG in [0, 1) for reproducible tests. */
  readonly rng?: () => number;
  /** Optional fixed mapping override for tests. */
  readonly fixedMapping?: Record<SlotKey, SweetnessAlgorithm>;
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
  const res = renderOffline(
    sub,
    sampleRate,
    {
      ...params,
      bypass: false,
      deltaListen: false,
      levelMatch: false,
      mix: 100,
      outputGainDb: 0,
    },
    512,
    true
  );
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

/**
 * Prepares a complete, immutable Blind Listening V2 session with latency alignment,
 * stabilization pre-roll, protocol-controlled amounts, and validated DSP vs Audition Delta buffers.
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
    customAmounts,
    rng,
    fixedMapping,
  } = options;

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

  // Determine effective parameters per algorithm according to protocol
  const paramsByAlgo = new Map<SweetnessAlgorithm, VeludoParameters>();
  const rawByAlgo = new Map<SweetnessAlgorithm, Float32Array>();
  let latencySamples: number = baseParams.fftSize;

  // For matched_attenuation protocol, use the first non-A candidate (or first algorithm) as target delta RMS
  let referenceDeltaRms = -1;
  if (protocol === 'matched_attenuation') {
    const refAlgo = algorithms.includes('B') ? 'B' : algorithms[0];
    const refParams: VeludoParameters = {
      ...baseParams,
      algorithm: refAlgo,
      bypass: false,
      deltaListen: false,
      levelMatch: false,
      mix: 100,
      outputGainDb: 0,
    };
    const rendered = renderWithPreRoll(
      sourceSamples,
      sampleRate,
      startSample,
      endSample,
      actualPreRollSamples,
      refParams
    );
    latencySamples = rendered.latencySamples;
    paramsByAlgo.set(refAlgo, refParams);
    rawByAlgo.set(refAlgo, rendered.alignedRegion);
    referenceDeltaRms = deltaRmsOf(rendered.alignedRegion, dryAligned);
  }

  for (const algo of algorithms) {
    if (rawByAlgo.has(algo)) continue;

    if (protocol === 'matched_attenuation' && referenceDeltaRms > 1e-5) {
      // Bounded 5-step binary search on amount [10..100] to match removed-energy delta RMS
      let lo = 10;
      let hi = 100;
      let bestAmt = baseParams.amount;
      let bestErr = Number.POSITIVE_INFINITY;
      let bestAudio: Float32Array | null = null;
      let bestParams: VeludoParameters = {
        ...baseParams,
        algorithm: algo,
        bypass: false,
        deltaListen: false,
        levelMatch: false,
        mix: 100,
        outputGainDb: 0,
      };

      for (let iter = 0; iter < 5; iter++) {
        const mid = Math.round((lo + hi) * 0.5);
        const tryParams: VeludoParameters = {
          ...baseParams,
          algorithm: algo,
          amount: mid,
          bypass: false,
          deltaListen: false,
          levelMatch: false,
          mix: 100,
          outputGainDb: 0,
        };
        const rendered = renderWithPreRoll(
          sourceSamples,
          sampleRate,
          startSample,
          endSample,
          actualPreRollSamples,
          tryParams
        );
        latencySamples = rendered.latencySamples;
        const dRms = deltaRmsOf(rendered.alignedRegion, dryAligned);
        const err = Math.abs(dRms - referenceDeltaRms);
        if (err < bestErr) {
          bestErr = err;
          bestAmt = mid;
          bestAudio = rendered.alignedRegion;
          bestParams = tryParams;
        }
        if (dRms < referenceDeltaRms) {
          lo = mid;
        } else {
          hi = mid;
        }
      }
      paramsByAlgo.set(algo, { ...bestParams, amount: bestAmt });
      rawByAlgo.set(algo, bestAudio ?? new Float32Array(regionLen));
    } else {
      const amt =
        protocol === 'perceptually_matched' && customAmounts?.[algo] !== undefined
          ? Math.max(0, Math.min(100, customAmounts[algo]!))
          : baseParams.amount;
      const p: VeludoParameters = {
        ...baseParams,
        algorithm: algo,
        amount: amt,
        bypass: false,
        deltaListen: false,
        levelMatch: false,
        mix: 100,
        outputGainDb: 0,
      };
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

  for (const slot of ['X', 'Y', 'Z'] as SlotKey[]) {
    const algo = mapping[slot];
    const wetRaw = rawByAlgo.get(algo)!;
    const p = paramsByAlgo.get(algo)!;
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
    levelMatchEnabled: levelMatch,
    defaultDeltaMode: 'dsp' as DeltaMode,
    fftSize: baseParams.fftSize,
    windowType: baseParams.windowType,
    pitchBackend: baseParams.pitchBackend,
    noiseFloorBackend: baseParams.noiseFloorBackend,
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

/**
 * Validates that a human listener actually auditioned and evaluated the session before submitting.
 * Prevents accidental empty or un-evaluated submissions.
 */
export function validateTrialSubmission(
  ratings: Record<SlotKey, SlotRatingsV2>,
  overallPreference: AuditionTarget | 'tie' | null,
  auditionedTargets: ReadonlySet<AuditionTarget>
): { valid: boolean; reason: string; ratedCount: number; totalCriteria: number } {
  let ratedCount = 0;
  const totalCriteria = 3 * RATING_CRITERIA_V2.length + 1;

  for (const slot of ['X', 'Y', 'Z'] as SlotKey[]) {
    for (const c of RATING_CRITERIA_V2) {
      if (ratings[slot][c.key] !== null) {
        ratedCount++;
      }
    }
  }
  if (overallPreference !== null) {
    ratedCount++;
  }

  if (auditionedTargets.size === 0) {
    return {
      valid: false,
      reason: 'Audition at least one stimulus before submitting a blind trial.',
      ratedCount,
      totalCriteria,
    };
  }
  if (ratedCount === 0) {
    return {
      valid: false,
      reason: 'Evaluate at least one criterion or overall preference before revealing.',
      ratedCount,
      totalCriteria,
    };
  }
  return { valid: true, reason: '', ratedCount, totalCriteria };
}

/**
 * Exports recorded Blind Listening V2 trials to RFC 4180 CSV with explicit empty cells for `null`
 * (never substituting default scores such as 3 or 0).
 */
export function exportTrialsToCsv(trials: ReadonlyArray<BlindTrialRecordV2>): string {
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
  for (const t of trials) {
    const prefAlgo =
      t.overallPreference === 'X' || t.overallPreference === 'Y' || t.overallPreference === 'Z'
        ? t.snapshot.mapping[t.overallPreference]
        : t.overallPreference ?? '';

    for (const slot of ['X', 'Y', 'Z'] as SlotKey[]) {
      const snap = t.snapshot.candidateSnapshots[slot];
      const r = t.ratings[slot];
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

/**
 * Coordinates synchronized playback across Original / X / Y / Z / Delta with smooth crossfading,
 * exact position preservation on switches, loop continuity, and guaranteed single active voice.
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

  constructor(backend: AudioTransportBackend, crossfadeMs: number = 18) {
    this.backend = backend;
    this.crossfadeSec = Math.max(0.005, Math.min(0.05, crossfadeMs * 0.001));
  }

  public loadDuration(durationSec: number): void {
    this.invalidateSession();
    this.durationSec = Math.max(0, durationSec);
    this.pausedOffsetSec = 0;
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

    const offset =
      fromOffsetSec !== undefined
        ? Math.max(0, Math.min(this.durationSec - 1e-4, fromOffsetSec))
        : this.isPlaying
          ? this.getCurrentPositionSec()
          : this.pausedOffsetSec >= this.durationSec - 0.01
            ? 0
            : this.pausedOffsetSec;

    this.stopAllVoicesImmediately();
    const now = this.backend.nowSec();
    const voice = this.backend.startVoice(key, offset, this.loop, this.crossfadeSec, () => {
      if (this.activeVoice === voice && !this.loop) {
        this.activeVoice = null;
        this.isPlaying = false;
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
  }

  /**
   * Switches target (e.g. X -> Y or Dry -> DSP Delta) without restarting at t=0.
   * Crossfades out the outgoing voice and starts the incoming voice at the exact same offset.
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

    // Stop any previously fading voices immediately so at most one fade-out exists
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
        this.activeVoice = null;
        this.isPlaying = false;
        this.pausedOffsetSec = 0;
        onEnded?.();
      }
    });
    if (!incoming) {
      this.isPlaying = false;
      return pos;
    }

    this.activeVoice = incoming;
    this.playStartCtxTime = now;
    this.playStartOffsetSec = pos;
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
    const pos = this.getCurrentPositionSec();
    this.stopAllVoicesImmediately();
    this.isPlaying = false;
    this.pausedOffsetSec = resetToStart ? 0 : pos;
  }

  public invalidateSession(): void {
    this.sessionGeneration++;
    this.stopAllVoicesImmediately();
    this.isPlaying = false;
    this.pausedOffsetSec = 0;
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
