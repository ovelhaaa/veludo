/**
 * PeakTrajectoryTracker — Zero-lookahead deterministic spectral peak trajectory tracker
 * for Mode C Selective Sub-Harmonic Attenuation (M2.2 Section 10).
 *
 * Tracks non-harmonic tonal candidate peaks across consecutive STFT frames in both
 * absolute frequency and F0-normalized frequency (`f / f0`). Normalized tracking ensures
 * sub-harmonic trajectories remain coherently linked during vibrato and smooth pitch glides,
 * while sporadic 1-frame noise peaks receive low temporal persistence.
 *
 * Strictly pre-allocated TypedArrays (zero hot-path allocations, zero added latency).
 */

import { HarmonicClassifier, PEAK_CLASS_HARMONIC } from '../HarmonicClassifier';
import { MAX_SPECTRAL_PEAKS, SpectralPeakDetector } from '../SpectralPeakDetector';

export const MAX_TRAJECTORIES = 64;
const UNVOICED_RESET_FRAMES = 4;
const MAX_MISSING_FRAMES = 2;

export class PeakTrajectoryTracker {
  public readonly hopMs: number;

  // Trajectory pool (Struct-of-Arrays)
  public readonly trajActive: Uint8Array;
  public readonly trajFreqHz: Float64Array;
  public readonly trajNormFreq: Float64Array;
  public readonly trajMag: Float64Array;
  public readonly trajAgeFrames: Int32Array;
  public readonly trajMissingFrames: Int32Array;
  public readonly trajPersistence: Float64Array;
  private readonly trajMatched: Uint8Array;

  // Per-peak outputs (length = MAX_SPECTRAL_PEAKS)
  public readonly peakTrajIndex: Int16Array;
  public readonly peakPersistence: Float64Array;
  public readonly peakAgeFrames: Int32Array;

  // Frame summary
  public activeTrajectoryCount: number = 0;
  public pitchJumpReset: boolean = false;

  private prevF0: number = 0.0;
  private unvoicedFrames: number = 0;

  constructor(hopSize: number, sampleRate: number) {
    this.hopMs = (hopSize / Math.max(1.0, sampleRate)) * 1000.0;

    this.trajActive = new Uint8Array(MAX_TRAJECTORIES);
    this.trajFreqHz = new Float64Array(MAX_TRAJECTORIES);
    this.trajNormFreq = new Float64Array(MAX_TRAJECTORIES);
    this.trajMag = new Float64Array(MAX_TRAJECTORIES);
    this.trajAgeFrames = new Int32Array(MAX_TRAJECTORIES);
    this.trajMissingFrames = new Int32Array(MAX_TRAJECTORIES);
    this.trajPersistence = new Float64Array(MAX_TRAJECTORIES);
    this.trajMatched = new Uint8Array(MAX_TRAJECTORIES);

    this.peakTrajIndex = new Int16Array(MAX_SPECTRAL_PEAKS).fill(-1);
    this.peakPersistence = new Float64Array(MAX_SPECTRAL_PEAKS);
    this.peakAgeFrames = new Int32Array(MAX_SPECTRAL_PEAKS);
  }

  public reset(): void {
    this.trajActive.fill(0);
    this.trajFreqHz.fill(0.0);
    this.trajNormFreq.fill(0.0);
    this.trajMag.fill(0.0);
    this.trajAgeFrames.fill(0);
    this.trajMissingFrames.fill(0);
    this.trajPersistence.fill(0.0);
    this.trajMatched.fill(0);
    this.peakTrajIndex.fill(-1);
    this.peakPersistence.fill(0.0);
    this.peakAgeFrames.fill(0);
    this.activeTrajectoryCount = 0;
    this.pitchJumpReset = false;
    this.prevF0 = 0.0;
    this.unvoicedFrames = 0;
  }

  private clearTrajectories(): void {
    this.trajActive.fill(0);
    this.trajAgeFrames.fill(0);
    this.trajMissingFrames.fill(0);
    this.trajPersistence.fill(0.0);
    this.activeTrajectoryCount = 0;
  }

  public update(
    peaks: SpectralPeakDetector,
    classifier: HarmonicClassifier,
    f0: number,
    voicingConfidence: number,
    bandLowHz: number,
    bandHighHz: number
  ): void {
    const count = peaks.count;
    for (let i = 0; i < count; i++) {
      this.peakTrajIndex[i] = -1;
      this.peakPersistence[i] = 0.0;
      this.peakAgeFrames[i] = 0;
    }
    this.pitchJumpReset = false;

    if (!Number.isFinite(f0) || f0 < 40.0 || voicingConfidence < 0.25) {
      this.unvoicedFrames++;
      if (this.unvoicedFrames >= UNVOICED_RESET_FRAMES) {
        this.clearTrajectories();
        this.prevF0 = 0.0;
      } else {
        let activeCnt = 0;
        for (let t = 0; t < MAX_TRAJECTORIES; t++) {
          if (this.trajActive[t] === 0) continue;
          this.trajMissingFrames[t]++;
          this.trajPersistence[t] *= 0.55;
          if (this.trajMissingFrames[t] > MAX_MISSING_FRAMES) {
            this.trajActive[t] = 0;
            this.trajPersistence[t] = 0.0;
          } else if (this.trajAgeFrames[t] >= 2) {
            activeCnt++;
          }
        }
        this.activeTrajectoryCount = activeCnt;
      }
      return;
    }

    this.unvoicedFrames = 0;

    // Reset trajectories on abrupt melodic jumps (> 2.5 semitones) so stale notches never linger
    if (this.prevF0 > 0.0) {
      const semiDiff = Math.abs(12.0 * Math.log2(f0 / this.prevF0));
      if (semiDiff > 2.5) {
        this.clearTrajectories();
        this.pitchJumpReset = true;
      }
    }
    this.prevF0 = f0;

    this.trajMatched.fill(0);

    const minFreqHz = Math.max(bandLowHz * 0.5, 0.35 * f0);
    const maxFreqHz = Math.min(peaks.sampleRate * 0.48, bandHighHz);
    const invF0 = 1.0 / f0;

    // Normalized-frequency gate: +/- 0.085 * f0 tracks vibrato/glides cleanly without jumping lattice slots
    const maxNormDist = 0.085;
    const maxAbsHzDist = Math.max(38.0, 0.14 * f0);
    // Persistence time constant (~32 ms: 1 frame ~ 0.28, 3 frames ~ 0.65, 6 frames ~ 0.88)
    const tauMs = 32.0;

    for (let i = 0; i < count; i++) {
      if (classifier.peakClass[i] === PEAK_CLASS_HARMONIC) {
        continue;
      }
      const freq = peaks.peakFreq[i];
      if (freq < minFreqHz || freq > maxFreqHz) {
        continue;
      }
      const promDb = peaks.peakProminenceDb[i];
      const sharpLocal = peaks.peakCurvatureDb[i] >= 2.6;
      if (promDb < 4.5 && !sharpLocal) {
        continue;
      }

      const normFreq = freq * invF0;
      const mag = peaks.peakMag[i];

      // Deterministic nearest-neighbor match among unmatched active trajectories
      let bestIdx = -1;
      let bestCost = 1e9;

      for (let t = 0; t < MAX_TRAJECTORIES; t++) {
        if (this.trajActive[t] === 0 || this.trajMatched[t] !== 0) {
          continue;
        }
        const dNorm = Math.abs(normFreq - this.trajNormFreq[t]);
        const dAbs = Math.abs(freq - this.trajFreqHz[t]);
        if (dNorm > maxNormDist && dAbs > maxAbsHzDist) {
          continue;
        }
        // Reject cross-slot jumps even if absolute Hz is small on very low F0
        if (dNorm > 0.13) {
          continue;
        }
        const prevMag = this.trajMag[t];
        const magRatioDb =
          prevMag > 1e-12 && mag > 1e-12 ? Math.abs(20.0 * Math.log10(mag / prevMag)) : 6.0;
        const cost = dNorm / maxNormDist + 0.04 * Math.min(18.0, magRatioDb);
        if (cost < bestCost) {
          bestCost = cost;
          bestIdx = t;
        }
      }

      if (bestIdx >= 0) {
        this.trajMatched[bestIdx] = 1;
        this.trajFreqHz[bestIdx] = 0.72 * freq + 0.28 * this.trajFreqHz[bestIdx];
        this.trajNormFreq[bestIdx] = 0.72 * normFreq + 0.28 * this.trajNormFreq[bestIdx];
        this.trajMag[bestIdx] = 0.65 * mag + 0.35 * this.trajMag[bestIdx];
        this.trajMissingFrames[bestIdx] = 0;
        const age = this.trajAgeFrames[bestIdx] + 1;
        this.trajAgeFrames[bestIdx] = age;

        const ageMs = age * this.hopMs;
        const persist = 1.0 - Math.exp(-ageMs / tauMs);
        this.trajPersistence[bestIdx] = persist;

        this.peakTrajIndex[i] = bestIdx;
        this.peakPersistence[i] = persist;
        this.peakAgeFrames[i] = age;
      } else {
        // Allocate free slot (or replace weakest missing trajectory)
        let slot = -1;
        let worstMissingScore = 1e9;
        for (let t = 0; t < MAX_TRAJECTORIES; t++) {
          if (this.trajActive[t] === 0) {
            slot = t;
            break;
          }
          if (this.trajMatched[t] === 0 && this.trajMissingFrames[t] > 0) {
            const score = this.trajPersistence[t] - 0.3 * this.trajMissingFrames[t];
            if (score < worstMissingScore) {
              worstMissingScore = score;
              slot = t;
            }
          }
        }

        if (slot >= 0) {
          this.trajActive[slot] = 1;
          this.trajMatched[slot] = 1;
          this.trajFreqHz[slot] = freq;
          this.trajNormFreq[slot] = normFreq;
          this.trajMag[slot] = mag;
          this.trajAgeFrames[slot] = 1;
          this.trajMissingFrames[slot] = 0;
          const initPersist = 1.0 - Math.exp(-this.hopMs / tauMs);
          this.trajPersistence[slot] = initPersist;

          this.peakTrajIndex[i] = slot;
          this.peakPersistence[i] = initPersist;
          this.peakAgeFrames[i] = 1;
        } else {
          // Pool full: treat as transient 1-frame observation
          this.peakTrajIndex[i] = -1;
          this.peakPersistence[i] = 0.20;
          this.peakAgeFrames[i] = 1;
        }
      }
    }

    // Age & expire unmatched trajectories
    let activeCnt = 0;
    for (let t = 0; t < MAX_TRAJECTORIES; t++) {
      if (this.trajActive[t] === 0) {
        continue;
      }
      if (this.trajMatched[t] === 0) {
        this.trajMissingFrames[t]++;
        this.trajPersistence[t] *= 0.52;
        if (this.trajMissingFrames[t] > MAX_MISSING_FRAMES) {
          this.trajActive[t] = 0;
          this.trajAgeFrames[t] = 0;
          this.trajPersistence[t] = 0.0;
          continue;
        }
      }
      if (this.trajAgeFrames[t] >= 2) {
        activeCnt++;
      }
    }
    this.activeTrajectoryCount = activeCnt;
  }
}
