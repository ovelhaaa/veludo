/**
 * YIN Difference & CMNDF Backend Interface (M2.1 Section 5 & 6)
 *
 * Isolates the computational kernel for YIN's fixed-window difference function:
 *   d(tau) = sum_{j=0}^{W-1} (x[j] - x[j + tau])^2,   tau in [1 .. activeMaxLag]
 * and its Cumulative Mean Normalized Difference Function (CMNDF):
 *   cmndf(0) = 1.0
 *   cmndf(tau) = d(tau) / ((1 / tau) * sum_{k=1}^{tau} d(k))
 *
 * Keeping candidate selection, spectral harmonic scoring, refinement, and tracking
 * completely external guarantees bit-level architectural separation between the
 * reference O(W * maxLag) kernel and the FFT-accelerated O(M log M) kernel.
 */

export type YinBackendMode = 'reference' | 'optimized';

export interface IYinDifferenceBackend {
  readonly mode: YinBackendMode;
  readonly fftSize: number;

  /**
   * Computes `diffOut[0 .. activeMaxLag]` and `cmndfOut[0 .. activeMaxLag]`
   * for fixed integration window `yinWindowSize` with zero heap allocations.
   */
  compute(
    timeFrame: Float64Array,
    activeMaxLag: number,
    yinWindowSize: number,
    diffOut: Float64Array,
    cmndfOut: Float64Array
  ): void;

  reset(): void;
}
