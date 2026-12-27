/**
 * Spectral Peak Detector with parabolic log-magnitude interpolation,
 * peak bandwidth estimation, and pluggable local spectral noise floor estimation.
 *
 * M2.1 Optimization (Section 8):
 * - Separates local 25th-percentile noise floor estimation into pluggable backends:
 *   `NoiseFloorReference` (original M1.1 insertion sort) and `NoiseFloorOptimized`
 *   (bit-exact incremental sliding sorted window).
 * - In `'optimized'` mode, defers `Math.atan2` phase calculation to detected peak bins only
 *   (no downstream DSP module consumes full-spectrum `phase[]`; `peakPhase[]` remains bit-exact).
 * - All buffers remain pre-allocated TypedArrays (zero hot-path allocations).
 */

import { INoiseFloorBackend, NoiseFloorBackendMode } from './spectral/NoiseFloorBackend';
import { NoiseFloorOptimized } from './spectral/NoiseFloorOptimized';
import { NoiseFloorReference } from './spectral/NoiseFloorReference';

export const MAX_SPECTRAL_PEAKS = 256;

export class SpectralPeakDetector {
  public readonly numBins: number;
  public readonly fftSize: number;
  public readonly sampleRate: number;
  public readonly binWidthHz: number;
  public readonly floorHalfWidth: number;

  // Per-bin pre-allocated spectral views
  public readonly magnitude: Float64Array;
  public readonly logMagDb: Float64Array;
  public readonly phase: Float64Array;
  public readonly noiseFloor: Float64Array;

  // Detected peaks (Struct-of-Arrays for C++ portability & cache locality)
  public count: number = 0;
  public readonly peakBin: Int32Array;
  public readonly peakInterpBin: Float64Array;
  public readonly peakFreq: Float64Array;
  public readonly peakMag: Float64Array;
  public readonly peakLogMagDb: Float64Array;
  public readonly peakPhase: Float64Array;
  public readonly peakBandwidthBins: Float64Array;
  public readonly peakProminenceDb: Float64Array;
  public readonly peakCurvatureDb: Float64Array;
  public readonly peakMinSideDropDb: Float64Array;

  private readonly refBackend: NoiseFloorReference;
  private readonly optBackend: NoiseFloorOptimized;
  private activeBackend: INoiseFloorBackend;

  constructor(
    fftSize: number,
    sampleRate: number,
    noiseFloorBackend: NoiseFloorBackendMode = 'reference'
  ) {
    this.fftSize = fftSize;
    this.sampleRate = sampleRate;
    this.numBins = (fftSize >>> 1) + 1;
    this.binWidthHz = sampleRate / fftSize;

    this.magnitude = new Float64Array(this.numBins);
    this.logMagDb = new Float64Array(this.numBins);
    this.phase = new Float64Array(this.numBins);
    this.noiseFloor = new Float64Array(this.numBins);

    this.peakBin = new Int32Array(MAX_SPECTRAL_PEAKS);
    this.peakInterpBin = new Float64Array(MAX_SPECTRAL_PEAKS);
    this.peakFreq = new Float64Array(MAX_SPECTRAL_PEAKS);
    this.peakMag = new Float64Array(MAX_SPECTRAL_PEAKS);
    this.peakLogMagDb = new Float64Array(MAX_SPECTRAL_PEAKS);
    this.peakPhase = new Float64Array(MAX_SPECTRAL_PEAKS);
    this.peakBandwidthBins = new Float64Array(MAX_SPECTRAL_PEAKS);
    this.peakProminenceDb = new Float64Array(MAX_SPECTRAL_PEAKS);
    this.peakCurvatureDb = new Float64Array(MAX_SPECTRAL_PEAKS);
    this.peakMinSideDropDb = new Float64Array(MAX_SPECTRAL_PEAKS);

    // ~150-200 Hz half-window for local noise floor estimation
    this.floorHalfWidth = Math.max(6, Math.min(18, Math.round(180 / this.binWidthHz)));
    this.refBackend = new NoiseFloorReference(this.numBins, this.floorHalfWidth);
    this.optBackend = new NoiseFloorOptimized(this.numBins, this.floorHalfWidth);
    this.activeBackend = noiseFloorBackend === 'optimized' ? this.optBackend : this.refBackend;
  }

  public get backendMode(): NoiseFloorBackendMode {
    return this.activeBackend.mode;
  }

  public setBackend(mode: NoiseFloorBackendMode): void {
    this.activeBackend = mode === 'optimized' ? this.optBackend : this.refBackend;
  }

  public reset(): void {
    this.magnitude.fill(0);
    this.logMagDb.fill(-120);
    this.phase.fill(0);
    this.noiseFloor.fill(0);
    this.refBackend.reset();
    this.optBackend.reset();
    this.count = 0;
  }

  /**
   * Computes magnitude, dB magnitude, local noise floor, and local maxima peaks.
   * When `computeFullLogDb` is false in `'optimized'` mode, `logMagDb` is computed only at
   * peak triplets `[k-1, k, k+1]`, preserving bit-exact peak interpolation while avoiding
   * unused per-bin `Math.log10` calls during scalar/off telemetry.
   */
  public analyze(
    specRe: Float64Array,
    specIm: Float64Array,
    computeFullLogDb: boolean = true
  ): void {
    const numBins = this.numBins;
    const mag = this.magnitude;
    const logDb = this.logMagDb;
    const phase = this.phase;
    const isOptimized = this.activeBackend.mode === 'optimized';

    const invScale = 2.0 / this.fftSize;
    let maxMag = 0.0;

    if (isOptimized) {
      if (computeFullLogDb) {
        for (let k = 0; k < numBins; k++) {
          const re = specRe[k];
          const im = specIm[k];
          const m = Math.sqrt(re * re + im * im);
          mag[k] = m;
          if (m > maxMag) {
            maxMag = m;
          }
          const normM = m * invScale;
          logDb[k] = normM > 1e-7 ? 20.0 * Math.log10(normM) : -140.0;
        }
      } else {
        for (let k = 0; k < numBins; k++) {
          const re = specRe[k];
          const im = specIm[k];
          const m = Math.sqrt(re * re + im * im);
          mag[k] = m;
          if (m > maxMag) {
            maxMag = m;
          }
        }
      }
    } else {
      // Exact M1.1 reference pass
      for (let k = 0; k < numBins; k++) {
        const re = specRe[k];
        const im = specIm[k];
        const m = Math.sqrt(re * re + im * im);
        mag[k] = m;
        if (m > maxMag) {
          maxMag = m;
        }
        const normM = m * invScale;
        logDb[k] = normM > 1e-7 ? 20.0 * Math.log10(normM) : -140.0;
        phase[k] = Math.atan2(im, re);
      }
    }

    this.activeBackend.estimate(mag, this.noiseFloor);

    // Dynamic peak threshold: ignore numerical floor and ultra-quiet artifacts
    const absMinMag = Math.max(maxMag * 1e-4, 1e-6 * this.fftSize);
    const binWidthHz = this.binWidthHz;
    const noiseFloor = this.noiseFloor;

    let count = 0;
    const maxBin = numBins - 2;
    const lazyLog = isOptimized && !computeFullLogDb;

    for (let k = 2; k <= maxBin && count < MAX_SPECTRAL_PEAKS; k++) {
      const mk = mag[k];
      if (mk < absMinMag) {
        continue;
      }
      const mPrev = mag[k - 1];
      const mNext = mag[k + 1];

      if (mk > mPrev && mk >= mNext) {
        // Parabolic interpolation on log-magnitude spectrum (bit-exact Math.log10)
        let lPrev: number;
        let lCurr: number;
        let lNext: number;
        if (lazyLog) {
          const nPrev = mPrev * invScale;
          const nCurr = mk * invScale;
          const nNext = mNext * invScale;
          lPrev = nPrev > 1e-7 ? 20.0 * Math.log10(nPrev) : -140.0;
          lCurr = nCurr > 1e-7 ? 20.0 * Math.log10(nCurr) : -140.0;
          lNext = nNext > 1e-7 ? 20.0 * Math.log10(nNext) : -140.0;
          logDb[k] = lCurr;
        } else {
          lPrev = logDb[k - 1];
          lCurr = logDb[k];
          lNext = logDb[k + 1];
        }
        const denom = lPrev - 2.0 * lCurr + lNext;
        let delta = 0.0;
        let interpDb = lCurr;
        if (denom < -1e-9) {
          delta = (0.5 * (lPrev - lNext)) / denom;
          if (delta > 0.5) delta = 0.5;
          if (delta < -0.5) delta = -0.5;
          interpDb = lCurr - 0.25 * (lPrev - lNext) * delta;
        }

        const interpBin = k + delta;
        const freq = interpBin * binWidthHz;

        // Reconstruct interpolated linear magnitude from parabolic dB peak
        const interpMag =
          denom < -1e-9 ? Math.pow(10.0, interpDb * 0.05) / invScale : mk;

        // Estimate -6 dB peak width in bins (distinguishes sharp tonal peaks from broad noise)
        const halfThresh = mk * 0.5;
        let leftDist = 1.0;
        for (let d = 1; d <= 6 && k - d >= 0; d++) {
          if (mag[k - d] <= halfThresh) {
            const mHi = mag[k - d + 1];
            const mLo = mag[k - d];
            const frac = mHi > mLo ? (mHi - halfThresh) / (mHi - mLo) : 0.0;
            leftDist = d - 1 + frac;
            break;
          }
          leftDist = d;
        }
        let rightDist = 1.0;
        for (let d = 1; d <= 6 && k + d < numBins; d++) {
          if (mag[k + d] <= halfThresh) {
            const mHi = mag[k + d - 1];
            const mLo = mag[k + d];
            const frac = mHi > mLo ? (mHi - halfThresh) / (mHi - mLo) : 0.0;
            rightDist = d - 1 + frac;
            break;
          }
          rightDist = d;
        }

        const nf = noiseFloor[k];
        const promDb =
          nf > 1e-12 ? 20.0 * Math.log10((mk + 1e-12) / (nf + 1e-12)) : 60.0;

        const peakPh = isOptimized ? Math.atan2(specIm[k], specRe[k]) : phase[k];
        if (isOptimized) {
          phase[k] = peakPh;
        }

        this.peakBin[count] = k;
        this.peakInterpBin[count] = interpBin;
        this.peakFreq[count] = freq;
        this.peakMag[count] = interpMag;
        this.peakLogMagDb[count] = interpDb;
        this.peakPhase[count] = peakPh;
        const dl = lCurr - lPrev;
        const dr = lCurr - lNext;
        this.peakBandwidthBins[count] = leftDist + rightDist;
        this.peakProminenceDb[count] = promDb;
        this.peakCurvatureDb[count] = 0.5 * (dl + dr);
        this.peakMinSideDropDb[count] = dl < dr ? dl : dr;
        count++;
      }
    }

    this.count = count;
  }
}
