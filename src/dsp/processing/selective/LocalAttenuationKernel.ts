/**
 * LocalAttenuationKernel — Smooth, narrow spectral notch kernel builder
 * for Mode C Selective Sub-Harmonic Attenuation (M2.2 Section 12).
 *
 * Uses a flat-top raised-cosine (Tukey) kernel whose width adapts to the
 * analysis window main lobe and detected candidate peak bandwidth, while
 * strictly respecting adjacent primary harmonic protection boundaries so
 * selective notches never encroach on primary harmonic partials.
 *
 * Zero hot-path allocations.
 */

export class LocalAttenuationKernel {
  public readonly numBins: number;
  public readonly binWidthHz: number;
  public readonly windowMainLobeBins: number;

  constructor(fftSize: number, sampleRate: number, windowMainLobeBins: number = 3.0) {
    this.numBins = (fftSize >>> 1) + 1;
    this.binWidthHz = sampleRate / fftSize;
    this.windowMainLobeBins = windowMainLobeBins;
  }

  /**
   * Accumulates a single approved candidate's local attenuation profile into
   * `maxAttenOut[k]` (bounded maximum combination) and `coreWeightOut[k]`.
   *
   * @param interpBin Parabolic interpolated peak bin
   * @param bandwidthBins Estimated -6 dB peak width in bins
   * @param demand Desired peak attenuation in [0, 1]
   * @param maxLeftBins Maximum safe half-width to the left (without touching harmonic core)
   * @param maxRightBins Maximum safe half-width to the right (without touching harmonic core)
   * @param bandLowHz Lower processing frequency bound (Hz)
   * @param bandHighHz Upper processing frequency bound (Hz)
   * @param maxAttenOut Output buffer accumulating bounded max attenuation in [0, 1]
   * @param coreWeightOut Output buffer accumulating peak-core weight in [0, 1] (for residual skirt guard)
   */
  public stampCandidate(
    interpBin: number,
    bandwidthBins: number,
    demand: number,
    maxLeftBins: number,
    maxRightBins: number,
    bandLowHz: number,
    bandHighHz: number,
    maxAttenOut: Float64Array,
    coreWeightOut: Float64Array
  ): void {
    if (demand <= 1e-5 || !Number.isFinite(interpBin)) {
      return;
    }

    const numBins = this.numBins;
    const binWidth = this.binWidthHz;

    // Flat-top core covers the immediate sinusoidal peak main lobe (~0.6-1.2 bins) so attenuation
    // hits full depth at the sub-harmonic peak bin while keeping the notch tightly localized to
    // preserve surrounding broadband breath/residual energy.
    const desiredCore = Math.max(0.55, Math.min(1.20, 0.30 * bandwidthBins));
    const desiredHalf = Math.max(
      desiredCore + 0.95,
      Math.min(this.windowMainLobeBins * 0.92, Math.max(2.10, bandwidthBins * 0.68))
    );

    const leftHalf = Math.max(0.8, Math.min(desiredHalf, maxLeftBins));
    const rightHalf = Math.max(0.8, Math.min(desiredHalf, maxRightBins));
    const leftCore = Math.min(desiredCore, leftHalf * 0.50);
    const rightCore = Math.min(desiredCore, rightHalf * 0.50);

    const kStart = Math.max(1, Math.floor(interpBin - leftHalf));
    const kEnd = Math.min(numBins - 2, Math.ceil(interpBin + rightHalf));
    if (kStart > kEnd) {
      return;
    }

    const lowTrans = Math.max(binWidth * 2.0, bandLowHz * 0.2);
    const highTrans = Math.max(binWidth * 4.0, bandHighHz * 0.12);

    for (let k = kStart; k <= kEnd; k++) {
      const freq = k * binWidth;
      let inBand = 1.0;
      if (freq < bandLowHz) {
        const t = (bandLowHz - freq) / lowTrans;
        inBand = t >= 1.0 ? 0.0 : 0.5 * (1.0 + Math.cos(Math.PI * t));
      } else if (freq > bandHighHz) {
        const t = (freq - bandHighHz) / highTrans;
        inBand = t >= 1.0 ? 0.0 : 0.5 * (1.0 + Math.cos(Math.PI * t));
      }
      if (inBand <= 1e-4) {
        continue;
      }

      const d = k - interpBin;
      let w = 0.0;
      let coreW = 0.0;
      if (d < 0.0) {
        const ad = -d;
        if (ad <= leftCore) {
          w = 1.0;
          coreW = 1.0;
        } else if (ad < leftHalf) {
          const t = (ad - leftCore) / Math.max(1e-6, leftHalf - leftCore);
          w = 0.5 * (1.0 + Math.cos(Math.PI * t));
          coreW = w * w;
        }
      } else {
        if (d <= rightCore) {
          w = 1.0;
          coreW = 1.0;
        } else if (d < rightHalf) {
          const t = (d - rightCore) / Math.max(1e-6, rightHalf - rightCore);
          w = 0.5 * (1.0 + Math.cos(Math.PI * t));
          coreW = w * w;
        }
      }

      if (w > 0.0) {
        const att = demand * w * inBand;
        if (att > maxAttenOut[k]) {
          maxAttenOut[k] = att;
        }
        const cw = coreW * inBand;
        if (cw > coreWeightOut[k]) {
          coreWeightOut[k] = cw;
        }
      }
    }
  }
}
