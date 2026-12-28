/**
 * VocalCorpusCatalog — Local Real Vocal Corpus Manifest & Honest Session Aggregator (M2.3 Section 9).
 *
 * Strictly local-only (zero external network services, zero AI evaluation, zero copyrighted audio
 * bundled in the repository, zero fabricated human scores).
 */

import { SweetnessAlgorithm } from '../dsp/engine/Parameters';
import {
  BlindTrialRecordV2,
  RATING_CRITERIA_V2,
  RatingCriterionKey,
  SlotKey,
} from './BlindListeningController';

export type VocalCorpusCategory =
  | 'clean_female_vibrato'
  | 'clean_male_vibrato'
  | 'breathy_intimate'
  | 'light_natural_raspy'
  | 'moderate_roughness'
  | 'heavy_growl_drive'
  | 'vocal_fry_creaky'
  | 'low_register_bass_baritone'
  | 'high_register_soprano_belt'
  | 'melisma_glissando'
  | 'spoken_sung_consonant_mix'
  | 'studio_dry_vs_room_reverb';

export const VOCAL_CORPUS_CATEGORIES: ReadonlyArray<{
  id: VocalCorpusCategory;
  label: string;
}> = [
  { id: 'clean_female_vibrato', label: 'Clean Female Voice + Vibrato' },
  { id: 'clean_male_vibrato', label: 'Clean Male Voice + Vibrato' },
  { id: 'breathy_intimate', label: 'Breathy / Intimate Voice' },
  { id: 'light_natural_raspy', label: 'Light Natural Raspy Voice' },
  { id: 'moderate_roughness', label: 'Moderate Roughness' },
  { id: 'heavy_growl_drive', label: 'Heavy Growl / Drive' },
  { id: 'vocal_fry_creaky', label: 'Vocal Fry / Creaky Voice' },
  { id: 'low_register_bass_baritone', label: 'Low Register (Bass / Baritone)' },
  { id: 'high_register_soprano_belt', label: 'High Register (Soprano / Belt)' },
  { id: 'melisma_glissando', label: 'Melisma & Fast Glissando' },
  { id: 'spoken_sung_consonant_mix', label: 'Spoken / Sung with Strong Consonants' },
  { id: 'studio_dry_vs_room_reverb', label: 'Studio Dry vs Natural Room Reverb' },
];

export interface CorpusSegmentOfInterest {
  readonly label: string;
  readonly startSec: number;
  readonly endSec: number;
  readonly focus: string;
}

export interface VocalCorpusEntry {
  readonly id: string;
  readonly localFilename: string;
  readonly category: VocalCorpusCategory;
  readonly pitchRangeHz: readonly [number, number];
  readonly phonationType: string;
  readonly roughnessPresence: 'none' | 'light' | 'moderate' | 'heavy' | 'intermittent';
  readonly segments: ReadonlyArray<CorpusSegmentOfInterest>;
  readonly licenseOrProvenance: string;
  readonly notes: string;
}

export interface VocalCorpusManifest {
  readonly schema: 'veludo-m23-vocal-corpus-v1';
  readonly updatedAtIso: string;
  readonly description: string;
  readonly entries: ReadonlyArray<VocalCorpusEntry>;
}

export interface CriterionSummary {
  readonly ratedCount: number;
  readonly missingCount: number;
  readonly mean: number | null;
  readonly median: number | null;
}

export interface AlgorithmAggregateSummary {
  readonly algorithm: SweetnessAlgorithm;
  readonly appearances: number;
  readonly auditionedCount: number;
  readonly preferenceWins: number;
  readonly criteria: Record<RatingCriterionKey, CriterionSummary>;
}

export interface AggregatedListeningReport {
  readonly totalTrials: number;
  readonly uniqueSources: number;
  readonly uniqueEvaluators: number;
  readonly tieCount: number;
  readonly originalWinCount: number;
  readonly noPreferenceCount: number;
  readonly insufficientSampleWarning: boolean;
  readonly methodologyNote: string;
  readonly byAlgorithm: Partial<Record<SweetnessAlgorithm, AlgorithmAggregateSummary>>;
}

export function validateCorpusManifest(raw: unknown): VocalCorpusManifest {
  if (!raw || typeof raw !== 'object') {
    throw new Error('Corpus manifest must be a JSON object.');
  }
  const obj = raw as Record<string, unknown>;
  if (obj.schema !== 'veludo-m23-vocal-corpus-v1') {
    throw new Error(`Unsupported corpus manifest schema: ${String(obj.schema)}`);
  }
  if (!Array.isArray(obj.entries)) {
    throw new Error('Corpus manifest must contain an entries array.');
  }
  const entries: VocalCorpusEntry[] = obj.entries.map((item, idx) => {
    const e = item as Record<string, unknown>;
    if (typeof e.id !== 'string' || !e.id.trim()) {
      throw new Error(`Corpus entry #${idx} is missing a valid string id.`);
    }
    const pr = Array.isArray(e.pitchRangeHz) && e.pitchRangeHz.length === 2
      ? ([Number(e.pitchRangeHz[0]) || 80, Number(e.pitchRangeHz[1]) || 400] as const)
      : ([80, 400] as const);
    const segments: CorpusSegmentOfInterest[] = Array.isArray(e.segments)
      ? e.segments.map((s) => {
          const seg = s as Record<string, unknown>;
          return {
            label: String(seg.label ?? 'Segment'),
            startSec: Math.max(0, Number(seg.startSec) || 0),
            endSec: Math.max(0.2, Number(seg.endSec) || 4),
            focus: String(seg.focus ?? ''),
          };
        })
      : [];
    return {
      id: e.id.trim(),
      localFilename: String(e.localFilename ?? ''),
      category: (e.category as VocalCorpusCategory) ?? 'moderate_roughness',
      pitchRangeHz: pr,
      phonationType: String(e.phonationType ?? 'unspecified'),
      roughnessPresence: (e.roughnessPresence as VocalCorpusEntry['roughnessPresence']) ?? 'moderate',
      segments,
      licenseOrProvenance: String(e.licenseOrProvenance ?? 'user-local'),
      notes: String(e.notes ?? ''),
    };
  });

  return {
    schema: 'veludo-m23-vocal-corpus-v1',
    updatedAtIso: String(obj.updatedAtIso ?? new Date().toISOString()),
    description: String(obj.description ?? ''),
    entries,
  };
}

function medianOf(sorted: number[]): number | null {
  if (sorted.length === 0) return null;
  const mid = sorted.length >>> 1;
  return sorted.length % 2 === 1 ? sorted[mid] : 0.5 * (sorted[mid - 1] + sorted[mid]);
}

/**
 * Aggregates real local BlindListening V2 trials strictly over explicitly rated non-null entries.
 * Never fabricates responses, never replaces missing values with 3, and explicitly flags low N.
 */
export function aggregateListeningSessions(
  trials: ReadonlyArray<BlindTrialRecordV2>
): AggregatedListeningReport {
  const sources = new Set<string>();
  const evaluators = new Set<string>();
  let tieCount = 0;
  let originalWinCount = 0;
  let noPreferenceCount = 0;

  const buckets = new Map<
    SweetnessAlgorithm,
    {
      appearances: number;
      auditionedCount: number;
      preferenceWins: number;
      values: Record<RatingCriterionKey, number[]>;
      missing: Record<RatingCriterionKey, number>;
    }
  >();

  const getBucket = (algo: SweetnessAlgorithm) => {
    let b = buckets.get(algo);
    if (!b) {
      const values = {} as Record<RatingCriterionKey, number[]>;
      const missing = {} as Record<RatingCriterionKey, number>;
      for (const c of RATING_CRITERIA_V2) {
        values[c.key] = [];
        missing[c.key] = 0;
      }
      b = { appearances: 0, auditionedCount: 0, preferenceWins: 0, values, missing };
      buckets.set(algo, b);
    }
    return b;
  };

  for (const trial of trials) {
    sources.add(trial.snapshot.sourceId || trial.snapshot.sourceLabel);
    if (trial.evaluatorId.trim()) {
      evaluators.add(trial.evaluatorId.trim());
    }

    if (trial.overallPreference === null) {
      noPreferenceCount++;
    } else if (trial.overallPreference === 'tie') {
      tieCount++;
    } else if (trial.overallPreference === 'original') {
      originalWinCount++;
    }

    for (const slot of ['X', 'Y', 'Z'] as SlotKey[]) {
      const algo = trial.snapshot.mapping[slot];
      const b = getBucket(algo);
      b.appearances++;
      if (trial.auditionedTargets.includes(slot)) {
        b.auditionedCount++;
      }
      if (trial.overallPreference === slot) {
        b.preferenceWins++;
      }
      const r = trial.ratings[slot];
      for (const c of RATING_CRITERIA_V2) {
        const val = r[c.key];
        if (val === null || val === undefined || !Number.isFinite(val)) {
          b.missing[c.key]++;
        } else {
          b.values[c.key].push(val);
        }
      }
    }
  }

  const byAlgorithm: Partial<Record<SweetnessAlgorithm, AlgorithmAggregateSummary>> = {};
  for (const [algo, b] of buckets.entries()) {
    const criteria = {} as Record<RatingCriterionKey, CriterionSummary>;
    for (const c of RATING_CRITERIA_V2) {
      const vals = [...b.values[c.key]].sort((x, y) => x - y);
      const mean = vals.length > 0 ? vals.reduce((acc, v) => acc + v, 0) / vals.length : null;
      criteria[c.key] = {
        ratedCount: vals.length,
        missingCount: b.missing[c.key],
        mean,
        median: medianOf(vals),
      };
    }
    byAlgorithm[algo] = {
      algorithm: algo,
      appearances: b.appearances,
      auditionedCount: b.auditionedCount,
      preferenceWins: b.preferenceWins,
      criteria,
    };
  }

  const insufficientSampleWarning = trials.length < 10;
  const methodologyNote =
    trials.length === 0
      ? 'No human listening trials recorded yet. Perceptual superiority remains unverified until real blind listening sessions are completed.'
      : insufficientSampleWarning
        ? `Small sample size (N=${trials.length} trials). Descriptive summary only — insufficient for statistical significance claims.`
        : `Aggregated from N=${trials.length} locally recorded human blind trials across ${sources.size} source(s).`;

  return {
    totalTrials: trials.length,
    uniqueSources: sources.size,
    uniqueEvaluators: evaluators.size,
    tieCount,
    originalWinCount,
    noPreferenceCount,
    insufficientSampleWarning,
    methodologyNote,
    byAlgorithm,
  };
}
