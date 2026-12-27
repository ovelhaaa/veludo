/**
 * SubHarmonicLattice — Mode C structural sub-harmonicity analyzer (M2.2 Section 8).
 *
 * Evaluates commensurable sub-harmonic lattice hypotheses:
 *   - F0/2 (period doubling):  (m + 1/2) * f0
 *   - F0/3 (period tripling):  (m + 1/3) * f0 and (m + 2/3) * f0
 *
 * Separates local per-peak geometric lattice match from global multi-region
 * structural evidence so isolated spurious peaks do not trigger false global
 * roughness, while coherent multi-region sub-harmonic series produce strong
 * confidence. Also handles octave/sub-octave ambiguity conservatively.
 *
 * Strictly zero hot-path heap allocations; Struct-of-Arrays for C++ portability.
 */

import {
  HarmonicClassifier,
  MAX_HARMONIC_ORDERS,
  PEAK_CLASS_HARMONIC,
} from '../HarmonicClassifier';
import { MAX_SPECTRAL_PEAKS, SpectralPeakDetector } from '../SpectralPeakDetector';

export const LATTICE_NONE = 0;
export const LATTICE_F0_2 = 1;
export const LATTICE_F0_3 = 2;
export const LATTICE_MIXED = 3;
export const LATTICE_ISOLATED = 4;

const MAX_LATTICE_REGIONS = 20;

export class SubHarmonicLattice {
  public readonly sampleRate: number;
  public readonly fftSize: number;
  public readonly binWidthHz: number;

  // Per-peak outputs (length = MAX_SPECTRAL_PEAKS)
  public readonly peakLatticeF02: Float64Array;
  public readonly peakLatticeF03: Float64Array;
  public readonly peakLatticeScore: Float64Array;
  public readonly peakLatticeType: Uint8Array;
  public readonly peakHarmonicDistNorm: Float64Array;

  // Global hypothesis metrics
  public globalF02Confidence: number = 0.0;
  public globalF03Confidence: number = 0.0;
  public globalRoughnessConfidence: number = 0.0;
  public dominantHypothesis: number = LATTICE_NONE;
  public f02MatchedRegions: number = 0;
  public f03MatchedRegions: number = 0;
  public f03MatchedSlots: number = 0;
  public ambiguityPenalty: number = 1.0;

  // Pre-allocated region accumulators (zero allocations)
  private readonly regF02Best: Float64Array;
  private readonly regF03Slot1Best: Float64Array;
  private readonly regF03Slot2Best: Float64Array;
  private readonly regF02Energy: Float64Array;
  private readonly regF03Energy: Float64Array;
  private readonly regHarmEnergy: Float64Array;

  constructor(fftSize: number, sampleRate: number) {
    this.fftSize = fftSize;
    this.sampleRate = sampleRate;
    this.binWidthHz = sampleRate / fftSize;

    this.peakLatticeF02 = new Float64Array(MAX_SPECTRAL_PEAKS);
    this.peakLatticeF03 = new Float64Array(MAX_SPECTRAL_PEAKS);
    this.peakLatticeScore = new Float64Array(MAX_SPECTRAL_PEAKS);
    this.peakLatticeType = new Uint8Array(MAX_SPECTRAL_PEAKS);
    this.peakHarmonicDistNorm = new Float64Array(MAX_SPECTRAL_PEAKS);

    this.regF02Best = new Float64Array(MAX_LATTICE_REGIONS + 1);
    this.regF03Slot1Best = new Float64Array(MAX_LATTICE_REGIONS + 1);
    this.regF03Slot2Best = new Float64Array(MAX_LATTICE_REGIONS + 1);
    this.regF02Energy = new Float64Array(MAX_LATTICE_REGIONS + 1);
    this.regF03Energy = new Float64Array(MAX_LATTICE_REGIONS + 1);
    this.regHarmEnergy = new Float64Array(MAX_LATTICE_REGIONS + 1);
  }

  public reset(): void {
    this.peakLatticeF02.fill(0.0);
    this.peakLatticeF03.fill(0.0);
    this.peakLatticeScore.fill(0.0);
    this.peakLatticeType.fill(LATTICE_NONE);
    this.peakHarmonicDistNorm.fill(0.0);
    this.regF02Best.fill(0.0);
    this.regF03Slot1Best.fill(0.0);
    this.regF03Slot2Best.fill(0.0);
    this.regF02Energy.fill(0.0);
    this.regF03Energy.fill(0.0);
    this.regHarmEnergy.fill(0.0);
    this.globalF02Confidence = 0.0;
    this.globalF03Confidence = 0.0;
    this.globalRoughnessConfidence = 0.0;
    this.dominantHypothesis = LATTICE_NONE;
    this.f02MatchedRegions = 0;
    this.f03MatchedRegions = 0;
    this.f03MatchedSlots = 0;
    this.ambiguityPenalty = 1.0;
  }

  public analyze(
    peaks: SpectralPeakDetector,
    classifier: HarmonicClassifier,
    f0: number,
    pitchConfidence: number,
    voicingConfidence: number,
    octaveAmbiguity: boolean,
    bandLowHz: number,
    bandHighHz: number
  ): void {
    const count = peaks.count;
    for (let i = 0; i < count; i++) {
      this.peakLatticeF02[i] = 0.0;
      this.peakLatticeF03[i] = 0.0;
      this.peakLatticeScore[i] = 0.0;
      this.peakLatticeType[i] = LATTICE_NONE;
      this.peakHarmonicDistNorm[i] = 0.0;
    }

    this.globalF02Confidence = 0.0;
    this.globalF03Confidence = 0.0;
    this.globalRoughnessConfidence = 0.0;
    this.dominantHypothesis = LATTICE_NONE;
    this.f02MatchedRegions = 0;
    this.f03MatchedRegions = 0;
    this.f03MatchedSlots = 0;
    this.ambiguityPenalty = 1.0;

    if (
      !Number.isFinite(f0) ||
      f0 < 40.0 ||
      pitchConfidence < 0.25 ||
      voicingConfidence < 0.25 ||
      classifier.numHarmonicRegions < 1
    ) {
      return;
    }

    this.regF02Best.fill(0.0);
    this.regF03Slot1Best.fill(0.0);
    this.regF03Slot2Best.fill(0.0);
    this.regF02Energy.fill(0.0);
    this.regF03Energy.fill(0.0);
    this.regHarmEnergy.fill(0.0);

    const maxOrder = Math.min(classifier.numHarmonicRegions, MAX_HARMONIC_ORDERS);
    const maxEvalRegion = Math.min(maxOrder, MAX_LATTICE_REGIONS);

    // Record primary harmonic energies per region for relative-energy & octave-ambiguity checks
    let totalHarmEnergy = 0.0;
    for (let m = 1; m <= maxEvalRegion; m++) {
      const hIdx = classifier.regionHarmonicPeakIdx[m];
      if (hIdx >= 0) {
        const hm = peaks.peakMag[hIdx];
        const e = hm * hm;
        this.regHarmEnergy[m] = e;
        totalHarmEnergy += e;
      }
    }

    // Effective lattice frequency tolerance in normalized F0 units:
    // accounts for FFT bin resolution while staying well below the 1/6 F0 gap between F0/2 and F0/3 slots
    const binNorm = this.binWidthHz / f0;
    const baseTolNorm = Math.min(0.115, Math.max(0.055, binNorm * 1.45));
    const minFreqHz = Math.max(bandLowHz * 0.5, 0.35 * f0);
    const maxFreqHz = Math.min(this.sampleRate * 0.48, Math.max(bandHighHz, 4500.0));
    const invF0 = 1.0 / f0;

    let totalF02Energy = 0.0;
    let totalF03Energy = 0.0;

    // Pass 1: Evaluate local geometric match of every non-harmonic peak to F0/2 and F0/3 lattices
    for (let i = 0; i < count; i++) {
      if (classifier.peakClass[i] === PEAK_CLASS_HARMONIC) {
        this.peakHarmonicDistNorm[i] = 0.0;
        continue;
      }

      const freq = peaks.peakFreq[i];
      if (freq < minFreqHz || freq > maxFreqHz) {
        continue;
      }

      const ratio = freq * invF0;
      const nearestOrder = Math.round(ratio);
      const distToHarm = Math.abs(ratio - nearestOrder);
      this.peakHarmonicDistNorm[i] = distToHarm;

      // Peaks hugging primary harmonics are not sub-harmonic lattice evidence
      if (distToHarm < 0.14) {
        continue;
      }

      const floorOrder = Math.floor(ratio);
      const frac = ratio - floorOrder; // in [0, 1)
      const orderScale = 1.0 + 0.014 * Math.min(floorOrder, 16);
      const tolNorm = Math.min(0.125, baseTolNorm * orderScale);

      // F0/2 slot: frac ~ 0.5
      const d2 = Math.abs(frac - 0.5);
      let g2 = 0.0;
      if (d2 <= tolNorm * 1.25) {
        const s = d2 / (tolNorm * 0.62);
        g2 = Math.exp(-0.5 * s * s);
      }

      // F0/3 slots: frac ~ 1/3 or 2/3
      const d3a = Math.abs(frac - 1.0 / 3.0);
      const d3b = Math.abs(frac - 2.0 / 3.0);
      const d3 = d3a <= d3b ? d3a : d3b;
      let g3 = 0.0;
      if (d3 <= tolNorm * 1.15) {
        const s = d3 / (tolNorm * 0.58);
        g3 = Math.exp(-0.5 * s * s);
      }

      this.peakLatticeF02[i] = g2;
      this.peakLatticeF03[i] = g3;

      // Only tonally prominent, reasonably narrow peaks contribute to global lattice evidence.
      // For tightly packed f0/3 peaks (~3 bins apart), the 25-bin 25th-percentile floor can be
      // elevated by neighboring main lobes; combining 25-bin prominence with local 1-bin sinusoidal
      // curvature (c - 0.5*(left+right), ~4-7 dB for Kaiser/Hann sinusoids) cleanly captures dense
      // f0/3 peaks while rejecting flat/broad noise humps.
      const promDb = peaks.peakProminenceDb[i];
      const bw = peaks.peakBandwidthBins[i];
      const curvDb = peaks.peakCurvatureDb[i];
      // Note: Even at exact half-bin (k + 0.5), a Kaiser/Hann sinusoid maintains curvDb >= 3.2 dB
      // (whereas one side drop approaches 0 dB), so curvDb is phase/bin-offset invariant.
      const curvTonal = curvDb > 2.4 ? Math.min(1.0, (curvDb - 2.4) / 2.6) : 0.0;
      const rawPromScore = Math.min(1.0, Math.max(0.0, (promDb - 4.5) / 13.0));
      const promScore = Math.max(rawPromScore, curvTonal);
      if (promScore < 0.12 || (curvTonal < 0.25 && bw > 6.5)) {
        continue;
      }
      const rawBwScore = Math.min(1.0, Math.max(0.15, 1.0 - (bw - 2.6) / 5.5));
      const bwScore = Math.max(rawBwScore, curvTonal);
      const peakQual = promScore * bwScore;

      // Region index for global evidence (floorOrder = 0 means sub-fundamental 0.5*f0 or 0.67*f0)
      const regIdx = Math.max(0, Math.min(MAX_LATTICE_REGIONS, floorOrder));
      const pm = peaks.peakMag[i];
      const pe = pm * pm;

      // Require peak energy to be non-negligible compared to nearby harmonic if one exists
      const nearbyHarmE =
        regIdx >= 1 && this.regHarmEnergy[regIdx] > 0.0
          ? this.regHarmEnergy[regIdx]
          : regIdx + 1 <= maxEvalRegion
            ? this.regHarmEnergy[regIdx + 1]
            : 0.0;
      const relAmpOk = nearbyHarmE <= 0.0 || pe >= nearbyHarmE * 1e-4; // >= -40 dB relative to harmonic

      if (relAmpOk) {
        if (g2 > 0.35 && g2 >= g3) {
          const w2 = g2 * peakQual;
          if (w2 > this.regF02Best[regIdx]) {
            this.regF02Best[regIdx] = w2;
          }
          this.regF02Energy[regIdx] += pe;
          totalF02Energy += pe;
        }
        if (g3 > 0.35 && g3 > g2) {
          const w3 = g3 * peakQual;
          if (d3a <= d3b) {
            if (w3 > this.regF03Slot1Best[regIdx]) {
              this.regF03Slot1Best[regIdx] = w3;
            }
          } else {
            if (w3 > this.regF03Slot2Best[regIdx]) {
              this.regF03Slot2Best[regIdx] = w3;
            }
          }
          this.regF03Energy[regIdx] += pe;
          totalF03Energy += pe;
        }
      }
    }

    // Pass 2: Aggregate multi-region global structural evidence
    let f02Regions = 0;
    let f02QualSum = 0.0;
    let f03Regions = 0;
    let f03Slots = 0;
    let f03QualSum = 0.0;

    for (let r = 0; r <= maxEvalRegion; r++) {
      if (this.regF02Best[r] > 0.25) {
        f02Regions++;
        f02QualSum += this.regF02Best[r];
      }
      const s1 = this.regF03Slot1Best[r];
      const s2 = this.regF03Slot2Best[r];
      const has1 = s1 > 0.25;
      const has2 = s2 > 0.25;
      if (has1 || has2) {
        f03Regions++;
        if (has1) {
          f03Slots++;
          f03QualSum += s1;
        }
        if (has2) {
          f03Slots++;
          f03QualSum += s2;
        }
      }
    }

    this.f02MatchedRegions = f02Regions;
    this.f03MatchedRegions = f03Regions;
    this.f03MatchedSlots = f03Slots;

    // Region-count scaling: a single isolated peak yields modest global confidence (~0.18-0.25),
    // whereas >= 2 coherent regions across the spectrum build high structural confidence.
    let rawF02Conf = 0.0;
    if (f02Regions > 0) {
      const meanQ = f02QualSum / f02Regions;
      const spreadFactor =
        f02Regions === 1 ? 0.24 : Math.min(1.0, 0.45 + 0.20 * (f02Regions - 1));
      const energyRatio =
        totalHarmEnergy > 1e-12 ? Math.min(1.0, Math.sqrt(totalF02Energy / totalHarmEnergy) * 3.5) : 0.6;
      rawF02Conf = Math.min(1.0, meanQ * spreadFactor * (0.45 + 0.55 * energyRatio));
    }

    let rawF03Conf = 0.0;
    if (f03Slots > 0) {
      const meanQ = f03QualSum / f03Slots;
      const slotFactor =
        f03Slots === 1
          ? 0.22
          : f03Regions === 1
            ? 0.36
            : Math.min(1.0, 0.42 + 0.14 * (f03Slots - 1) + 0.08 * (f03Regions - 1));
      const energyRatio =
        totalHarmEnergy > 1e-12 ? Math.min(1.0, Math.sqrt(totalF03Energy / totalHarmEnergy) * 3.5) : 0.6;
      rawF03Conf = Math.min(1.0, meanQ * slotFactor * (0.45 + 0.55 * energyRatio));
    }

    // Pass 3: Ambiguity handling (Section 8.3)
    // Reduce confidence when pitch is octave-ambiguous, when sub-harmonics rival or exceed
    // primary harmonic energy (indicative of a legitimate F0/2 note or polyphonic interference),
    // or when pitch confidence is weak.
    let ambPen = 1.0;
    if (octaveAmbiguity) {
      ambPen *= 0.62;
    }
    if (totalHarmEnergy > 1e-12) {
      const f02Ratio = totalF02Energy / totalHarmEnergy;
      // In legitimate period doubling roughness, sub-harmonics are generally weaker than primary
      // harmonics; when F0/2 peaks rival or surpass primary harmonics (> 0.90), pitch may be an octave high
      if (f02Ratio > 0.90) {
        const excess = f02Ratio - 0.90;
        ambPen *= Math.max(0.28, 1.0 - 0.65 * excess);
      }
      // Also check if primary fundamental (m=1) is completely missing while F0/2 dominates
      if (this.regHarmEnergy[1] <= 0.0 && f02Ratio > 0.55 && octaveAmbiguity) {
        ambPen *= 0.65;
      }
    }
    if (pitchConfidence < 0.60) {
      ambPen *= Math.max(0.30, pitchConfidence / 0.60);
    }

    this.ambiguityPenalty = ambPen;
    this.globalF02Confidence = Math.min(1.0, rawF02Conf * ambPen);
    this.globalF03Confidence = Math.min(1.0, rawF03Conf * ambPen);
    this.globalRoughnessConfidence = Math.max(this.globalF02Confidence, this.globalF03Confidence);

    if (this.globalF02Confidence >= 0.35 && this.globalF03Confidence >= 0.35) {
      this.dominantHypothesis = LATTICE_MIXED;
    } else if (this.globalF02Confidence >= 0.25 && this.globalF02Confidence >= this.globalF03Confidence) {
      this.dominantHypothesis = LATTICE_F0_2;
    } else if (this.globalF03Confidence >= 0.25) {
      this.dominantHypothesis = LATTICE_F0_3;
    } else {
      this.dominantHypothesis = LATTICE_NONE;
    }

    // Pass 4: Assign combined per-peak lattice score
    for (let i = 0; i < count; i++) {
      if (classifier.peakClass[i] === PEAK_CLASS_HARMONIC) {
        continue;
      }
      const freq = peaks.peakFreq[i];
      if (freq < minFreqHz || freq > maxFreqHz) {
        continue;
      }
      const distToHarm = this.peakHarmonicDistNorm[i];
      if (distToHarm < 0.14) {
        continue;
      }

      const g2 = this.peakLatticeF02[i];
      const g3 = this.peakLatticeF03[i];

      const s2 = g2 > 0.0 ? g2 * (0.30 + 0.70 * this.globalF02Confidence) : 0.0;
      const s3 = g3 > 0.0 ? g3 * (0.30 + 0.70 * this.globalF03Confidence) : 0.0;

      if (s2 >= s3 && s2 > 0.08) {
        this.peakLatticeScore[i] = Math.min(1.0, s2 * ambPen);
        this.peakLatticeType[i] = LATTICE_F0_2;
      } else if (s3 > 0.08) {
        this.peakLatticeScore[i] = Math.min(1.0, s3 * ambPen);
        this.peakLatticeType[i] = LATTICE_F0_3;
      } else {
        // Off-lattice inter-harmonic peak: very low baseline lattice score (evaluated conservatively)
        this.peakLatticeScore[i] = 0.12 * ambPen;
        this.peakLatticeType[i] = LATTICE_ISOLATED;
      }
    }
  }
}
