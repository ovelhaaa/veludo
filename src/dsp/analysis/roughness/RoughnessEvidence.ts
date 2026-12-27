/**
 * RoughnessEvidence — Explicit, decomposed per-peak roughness evidence combiner
 * for Mode C Selective Sub-Harmonic Attenuation (M2.2 Section 9).
 *
 * Combines independent, inspectable evidence factors for every candidate spectral peak:
 *   1. Sub-harmonic lattice compatibility (SubHarmonicLattice)
 *   2. Tonal prominence & narrow spectral bandwidth (rejecting diffuse breath/noise)
 *   3. Temporal trajectory persistence (PeakTrajectoryTracker)
 *   4. Global pitch, voicing & transient gate
 *   5. Harmonic separation outside dynamic protection zones
 *   6. Vibrato / modulation sideband discrimination (VibratoProtection)
 *
 * Strictly zero hot-path heap allocations.
 */

import { HarmonicClassifier, PEAK_CLASS_HARMONIC } from '../HarmonicClassifier';
import { MAX_SPECTRAL_PEAKS, SpectralPeakDetector } from '../SpectralPeakDetector';
import { PeakTrajectoryTracker } from './PeakTrajectoryTracker';
import { SubHarmonicLattice } from './SubHarmonicLattice';
import { VibratoProtection } from './VibratoProtection';

function smoothstep(edge0: number, edge1: number, x: number): number {
  if (edge1 <= edge0) return x >= edge1 ? 1.0 : 0.0;
  const t = (x - edge0) / (edge1 - edge0);
  if (t <= 0.0) return 0.0;
  if (t >= 1.0) return 1.0;
  return t * t * (3.0 - 2.0 * t);
}

export class RoughnessEvidence {
  public readonly windowMainLobeBins: number;

  // Decomposed per-peak evidence arrays (length = MAX_SPECTRAL_PEAKS)
  public readonly peakIsCandidate: Uint8Array;
  public readonly peakApproved: Uint8Array;
  public readonly evLattice: Float64Array;
  public readonly evTonal: Float64Array;
  public readonly evPersistence: Float64Array;
  public readonly evHarmonicSep: Float64Array;
  public readonly evModDiscrim: Float64Array;
  public readonly evCombined: Float64Array;
  public readonly approvedStrength: Float64Array;

  // Frame-level diagnostic summary
  public pitchVoicingGate: number = 0.0;
  public approvalThreshold: number = 0.45;
  public candidateCount: number = 0;
  public approvedCount: number = 0;
  public rejectedCount: number = 0;

  constructor(windowMainLobeBins: number = 3.0) {
    this.windowMainLobeBins = windowMainLobeBins;

    this.peakIsCandidate = new Uint8Array(MAX_SPECTRAL_PEAKS);
    this.peakApproved = new Uint8Array(MAX_SPECTRAL_PEAKS);
    this.evLattice = new Float64Array(MAX_SPECTRAL_PEAKS);
    this.evTonal = new Float64Array(MAX_SPECTRAL_PEAKS);
    this.evPersistence = new Float64Array(MAX_SPECTRAL_PEAKS);
    this.evHarmonicSep = new Float64Array(MAX_SPECTRAL_PEAKS);
    this.evModDiscrim = new Float64Array(MAX_SPECTRAL_PEAKS);
    this.evCombined = new Float64Array(MAX_SPECTRAL_PEAKS);
    this.approvedStrength = new Float64Array(MAX_SPECTRAL_PEAKS);
  }

  public reset(): void {
    this.peakIsCandidate.fill(0);
    this.peakApproved.fill(0);
    this.evLattice.fill(0.0);
    this.evTonal.fill(0.0);
    this.evPersistence.fill(0.0);
    this.evHarmonicSep.fill(0.0);
    this.evModDiscrim.fill(0.0);
    this.evCombined.fill(0.0);
    this.approvedStrength.fill(0.0);
    this.pitchVoicingGate = 0.0;
    this.candidateCount = 0;
    this.approvedCount = 0;
    this.rejectedCount = 0;
  }

  public evaluate(
    peaks: SpectralPeakDetector,
    classifier: HarmonicClassifier,
    lattice: SubHarmonicLattice,
    tracker: PeakTrajectoryTracker,
    vibrato: VibratoProtection,
    f0: number,
    pitchConfidence: number,
    voicingConfidence: number,
    transientProbability: number,
    transientPreserveNorm: number,
    selectivityNorm: number,
    persistenceNorm: number,
    latticeConfidenceNorm: number,
    bandLowHz: number,
    bandHighHz: number
  ): void {
    const count = peaks.count;
    for (let i = 0; i < count; i++) {
      this.peakIsCandidate[i] = 0;
      this.peakApproved[i] = 0;
      this.evLattice[i] = 0.0;
      this.evTonal[i] = 0.0;
      this.evPersistence[i] = 0.0;
      this.evHarmonicSep[i] = 0.0;
      this.evModDiscrim[i] = 0.0;
      this.evCombined[i] = 0.0;
      this.approvedStrength[i] = 0.0;
    }

    this.candidateCount = 0;
    this.approvedCount = 0;
    this.rejectedCount = 0;

    // 1. Global pitch / voicing / transient gate
    const pitchGate = smoothstep(0.30, 0.72, pitchConfidence);
    const voiceGate = smoothstep(0.28, 0.68, voicingConfidence);
    const transSup =
      transientPreserveNorm *
      Math.min(1.0, Math.max(0.0, (transientProbability - 0.12) * 1.55));
    const transGate = Math.max(0.0, 1.0 - transSup);
    const globalGate = pitchGate * voiceGate * transGate;
    this.pitchVoicingGate = globalGate;

    // Selectivity controls approval threshold [0.16 .. 0.58] (default 70% -> 0.454)
    const threshold = 0.16 + 0.42 * selectivityNorm;
    this.approvalThreshold = threshold;

    if (!Number.isFinite(f0) || f0 < 40.0 || globalGate <= 1e-4) {
      return;
    }

    const minFreqHz = Math.max(bandLowHz * 0.5, 0.35 * f0);
    const maxFreqHz = Math.min(peaks.sampleRate * 0.48, bandHighHz);
    const maxTonalBw = this.windowMainLobeBins * 2.05;
    const latticeExponent = 0.32 + 1.18 * latticeConfidenceNorm;
    const maxOrder = vibrato.numProtectedHarmonics;

    let candCnt = 0;
    let apprCnt = 0;
    let rejCnt = 0;

    for (let i = 0; i < count; i++) {
      if (classifier.peakClass[i] === PEAK_CLASS_HARMONIC) {
        continue;
      }

      const freq = peaks.peakFreq[i];
      if (freq < minFreqHz || freq > maxFreqHz) {
        continue;
      }

      // Compute local 1-bin sinusoidal curvature alongside 25-bin noise-floor prominence so
      // densely packed f0/3 sub-harmonics (~3 bins apart, including half-bin offsets) retain
      // accurate tonality scores without depending on one-sided bin drop.
      const promDb = peaks.peakProminenceDb[i];
      const curvDb = peaks.peakCurvatureDb[i];
      const curvTonal = smoothstep(2.4, 5.0, curvDb);

      // Filter out negligible floor ripples so candidate diagnostics stay clean and meaningful
      if (promDb < 4.5 && curvTonal < 0.25) {
        continue;
      }

      const m = Math.round(freq / f0);
      const harmIdx = m >= 1 && m <= classifier.numHarmonicRegions ? classifier.regionHarmonicPeakIdx[m] : -1;
      const harmMag = harmIdx >= 0 ? peaks.peakMag[harmIdx] : 0.0;
      // Ignore ultra-tiny peaks more than 42 dB below local harmonic
      if (harmMag > 0.0 && peaks.peakMag[i] < harmMag * 0.008) {
        continue;
      }

      this.peakIsCandidate[i] = 1;
      candCnt++;

      // Factor 1: Lattice compatibility weighted by user Lattice Confidence control
      const rawLat = lattice.peakLatticeScore[i];
      const latFactor = rawLat > 0.005 ? Math.pow(rawLat, latticeExponent) : 0.0;
      this.evLattice[i] = latFactor;

      // Factor 2: Tonal prominence & narrow spectral width (distinguishes tonal roughness from diffuse breath)
      const bw = peaks.peakBandwidthBins[i];
      const rawPromScore = smoothstep(4.8, 13.5, promDb);
      const promScore = Math.max(rawPromScore, curvTonal);
      const rawBwScore = 1.0 - smoothstep(this.windowMainLobeBins * 1.15, maxTonalBw, bw);
      const bwScore = Math.max(rawBwScore, curvTonal);
      const tonalScore = promScore * (0.20 + 0.80 * bwScore);
      this.evTonal[i] = tonalScore;

      // Factor 3: Temporal trajectory persistence controlled by user Persistence parameter
      const rawPers = tracker.peakPersistence[i];
      // At persistence = 0: fast response (even 1-frame peaks pass with >= 0.72)
      // At persistence = 0.5 (default): requires ~2-3 frames (~20-35ms)
      // At persistence = 1.0: strict multi-frame persistence (rawPers^1.3)
      let persScore: number;
      if (persistenceNorm <= 0.5) {
        const w = persistenceNorm * 2.0; // 0..1
        const floor = 0.78 * (1.0 - w) + 0.18 * w;
        persScore = floor + (1.0 - floor) * rawPers;
      } else {
        const w = (persistenceNorm - 0.5) * 2.0; // 0..1
        const floor = 0.18 * (1.0 - w);
        const exp = 1.0 + 0.45 * w;
        persScore = floor + (1.0 - floor) * Math.pow(Math.max(0.0, rawPers), exp);
      }
      this.evPersistence[i] = persScore;

      // Factor 4: Separation from dynamic harmonic protection zone
      let harmSep = 1.0;
      if (m >= 1 && m <= maxOrder) {
        const center = vibrato.harmonicCenterHz[m];
        const halfHz = vibrato.harmonicProtHalfHz[m];
        const distHz = Math.abs(freq - center);
        harmSep = smoothstep(halfHz * 0.85, halfHz * 1.15, distHz);
      } else {
        const distNorm = lattice.peakHarmonicDistNorm[i];
        harmSep = smoothstep(0.14, 0.24, distNorm);
      }
      this.evHarmonicSep[i] = harmSep;

      // Factor 5: Vibrato / modulation sideband discrimination
      const modDiscrim = vibrato.peakModulationDiscrimination[i];
      this.evModDiscrim[i] = modDiscrim;

      // Combined evidence score in [0, 1]
      const combined = Math.max(
        0.0,
        Math.min(1.0, globalGate * latFactor * tonalScore * persScore * harmSep * modDiscrim)
      );
      this.evCombined[i] = combined;

      if (combined >= threshold) {
        this.peakApproved[i] = 1;
        // Smooth transition from threshold to full attenuation strength prevents abrupt binary switching
        const excess = smoothstep(threshold * 0.94, Math.min(0.96, threshold + 0.22), combined);
        this.approvedStrength[i] = 0.25 + 0.75 * excess;
        apprCnt++;
      } else {
        this.peakApproved[i] = 0;
        this.approvedStrength[i] = 0.0;
        rejCnt++;
      }
    }

    this.candidateCount = candCnt;
    this.approvedCount = apprCnt;
    this.rejectedCount = rejCnt;
  }
}
