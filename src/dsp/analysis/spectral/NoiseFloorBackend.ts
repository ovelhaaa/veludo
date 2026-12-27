/**
 * Spectral Noise Floor Estimator Backend Interface (M2.1 Sections 5 & 8)
 *
 * Isolates the local 25th-percentile spectral noise floor estimation kernel
 * used by `SpectralPeakDetector`, `RoughnessEstimator`, and `ResidualPreserver`.
 *
 * Separating the estimator into `reference` (original M1.1 insertion sort)
 * and `optimized` (incremental sliding sorted order-statistic window) enables
 * independent A/B verification across all 4 backend combinations (`R/R`, `O/R`, `R/O`, `O/O`).
 */

export type NoiseFloorBackendMode = 'reference' | 'optimized';

export interface INoiseFloorBackend {
  readonly mode: NoiseFloorBackendMode;
  readonly numBins: number;
  readonly floorHalfWidth: number;

  /**
   * Computes `floorOut[0 .. numBins - 1]` from `magnitude[0 .. numBins - 1]`
   * with zero heap allocations.
   */
  estimate(magnitude: Float64Array, floorOut: Float64Array): void;

  reset(): void;
}
