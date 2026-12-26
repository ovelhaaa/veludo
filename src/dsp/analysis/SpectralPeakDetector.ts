/**
 * Spectral Peak Detector with parabolic log-magnitude interpolation,
 * peak bandwidth estimation, and local spectral noise floor estimation.
 *
 * All buffers are pre-allocated TypedArrays (zero hot-path allocations).
 */

export const MAX_SPECTRAL_PEAKS = 256;

export class SpectralPeakDetector {
  public readonly numBins: number;
  public readonly fftSize: number;
  public readonly sampleRate: number;
  public readonly binWidthHz: number;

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

  // Scratch ring for local noise floor sorting (small fixed window)
  private readonly floorWindow: Float64Array;
  private readonly floorHalfWidth: number;

  constructor(fftSize: number, sampleRate: number) {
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

    // ~150-200 Hz half-window for local noise floor estimation
    this.floorHalfWidth = Math.max(6, Math.min(18, Math.round(180 / this.binWidthHz)));
    this.floorWindow = new Float64Array(this.floorHalfWidth * 2 + 1);
  }

  public reset(): void {
    this.magnitude.fill(0);
    this.logMagDb.fill(-120);
    this.phase.fill(0);
    this.noiseFloor.fill(0);
    this.count = 0;
  }

  /**
   * Computes magnitude, dB magnitude, phase, local noise floor, and local maxima peaks.
   */
  public analyze(specRe: Float64Array, specIm: Float64Array): void {
    const numBins = this.numBins;
    const mag = this.magnitude;
    const logDb = this.logMagDb;
    const phase = this.phase;

    const invScale = 2.0 / this.fftSize;
    let maxMag = 0.0;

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

    this.estimateNoiseFloor();

    // Dynamic peak threshold: ignore numerical floor and ultra-quiet artifacts
    const absMinMag = Math.max(maxMag * 1e-4, 1e-6 * this.fftSize);
    const binWidthHz = this.binWidthHz;
    const noiseFloor = this.noiseFloor;

    let count = 0;
    const maxBin = numBins - 2;

    for (let k = 2; k <= maxBin && count < MAX_SPECTRAL_PEAKS; k++) {
      const mk = mag[k];
      if (mk < absMinMag) {
        continue;
      }
      const mPrev = mag[k - 1];
      const mNext = mag[k + 1];

      if (mk > mPrev && mk >= mNext) {
        // Parabolic interpolation on log-magnitude spectrum
        const lPrev = logDb[k - 1];
        const lCurr = logDb[k];
        const lNext = logDb[k + 1];
        const denom = lPrev - 2.0 * lCurr + lNext;
        let delta = 0.0;
        let interpDb = lCurr;
        if (denom < -1e-9) {
          delta = 0.5 * (lPrev - lNext) / denom;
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

        this.peakBin[count] = k;
        this.peakInterpBin[count] = interpBin;
        this.peakFreq[count] = freq;
        this.peakMag[count] = interpMag;
        this.peakLogMagDb[count] = interpDb;
        this.peakPhase[count] = phase[k];
        this.peakBandwidthBins[count] = leftDist + rightDist;
        this.peakProminenceDb[count] = promDb;
        count++;
      }
    }

    this.count = count;
  }

  /**
   * Estimates local broadband noise floor per bin using the 25th percentile
   * of magnitudes in a sliding spectral neighborhood (robust against tonal peaks).
   */
  private estimateNoiseFloor(): void {
    const numBins = this.numBins;
    const mag = this.magnitude;
    const floor = this.noiseFloor;
    const hw = this.floorHalfWidth;
    const win = this.floorWindow;

    // Stride-2 estimation + linear interpolation keeps O(N * hw) ultra-fast in AudioWorklet
    for (let k = 0; k < numBins; k += 2) {
      const start = k - hw < 1 ? 1 : k - hw;
      const end = k + hw >= numBins ? numBins - 1 : k + hw;
      let len = 0;
      for (let j = start; j <= end; j++) {
        win[len++] = mag[j];
      }
      // Insertion sort on tiny array (len <= 37, zero allocation)
      for (let i = 1; i < len; i++) {
        const val = win[i];
        let j = i - 1;
        while (j >= 0 && win[j] > val) {
          win[j + 1] = win[j];
          j--;
        }
        win[j + 1] = val;
      }
      // 25th percentile represents diffuse noise floor while ignoring tonal peaks
      const qIdx = Math.floor(len * 0.25);
      floor[k] = win[qIdx];
    }

    // Fill odd bins by averaging neighbors
    for (let k = 1; k < numBins - 1; k += 2) {
      floor[k] = 0.5 * (floor[k - 1] + floor[k + 1]);
    }
    if ((numBins & 1) === 0 && numBins >= 2) {
      floor[numBins - 1] = floor[numBins - 2];
    }
  }
}
