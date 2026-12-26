/**
 * Residual Preserver protecting natural stochastic vocal components (breathiness,
 * aspiration, consonant friction, and high-frequency air) while allowing tonal
 * sub-harmonic roughness peaks above the diffuse noise floor to be attenuated.
 *
 * Used by both Mode A (adds stochastic floor back into harmonic resynthesis)
 * and Mode B (raises minimum spectral mask floor on noise-dominated bins).
 */

export class ResidualPreserver {
  public readonly numBins: number;
  public readonly binWidthHz: number;

  // Per-bin diffuse noise ratio [0..1] (1 = bin magnitude sits at/below diffuse noise floor,
  // 0 = bin is a prominent tonal peak far above noise floor)
  public readonly diffuseRatio: Float64Array;

  constructor(fftSize: number, sampleRate: number) {
    this.numBins = (fftSize >>> 1) + 1;
    this.binWidthHz = sampleRate / fftSize;
    this.diffuseRatio = new Float64Array(this.numBins);
  }

  public reset(): void {
    this.diffuseRatio.fill(0);
  }

  /**
   * Computes per-bin diffuse stochastic ratio from observed magnitude vs local noise floor.
   */
  public computeDiffuseRatio(magnitude: Float64Array, noiseFloor: Float64Array): void {
    const numBins = this.numBins;
    const ratio = this.diffuseRatio;

    for (let k = 0; k < numBins; k++) {
      const m = magnitude[k];
      const nf = noiseFloor[k];
      if (m <= 1e-12) {
        ratio[k] = 0.0;
        continue;
      }
      // Allow a modest 1.25x margin above 25th-percentile floor to capture stochastic variance
      const r = (nf * 1.25) / m;
      ratio[k] = r >= 1.0 ? 1.0 : r;
    }
  }

  /**
   * Mode A helper: blends stochastic diffuse residual from original spectrum X[k]
   * into rendered harmonic spectrum H[k] in non-harmonic bins according to `residualPreserveNorm`.
   * Tonal sub-harmonics rising sharply above `noiseFloor[k]` are clamped to the floor,
   * preserving breath while suppressing sub-harmonic partials.
   */
  public blendIntoHarmonicSpectrum(
    origRe: Float64Array,
    origIm: Float64Array,
    harmRe: Float64Array,
    harmIm: Float64Array,
    harmCoverage: Float64Array,
    magnitude: Float64Array,
    residualPreserveNorm: number,
    bandLowHz: number,
    bandHighHz: number
  ): void {
    if (residualPreserveNorm <= 1e-4) {
      return;
    }

    const numBins = this.numBins;
    const binWidth = this.binWidthHz;
    const diffRatio = this.diffuseRatio;

    for (let k = 1; k < numBins - 1; k++) {
      const freq = k * binWidth;
      if (freq < bandLowHz || freq > bandHighHz) {
        continue;
      }

      const nonHarmWeight = 1.0 - harmCoverage[k];
      if (nonHarmWeight <= 1e-4) {
        continue;
      }

      const m = magnitude[k];
      if (m <= 1e-12) {
        continue;
      }

      // Fraction of X[k] that belongs to diffuse stochastic floor rather than tonal sub-harmonic peak
      const stochasticGain = diffRatio[k] * residualPreserveNorm * nonHarmWeight;
      harmRe[k] += origRe[k] * stochasticGain;
      harmIm[k] += origIm[k] * stochasticGain;
    }
  }
}
