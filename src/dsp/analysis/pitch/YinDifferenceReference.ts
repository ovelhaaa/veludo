/**
 * Reference YIN Difference Function Backend (M1 / M1.1 Exact Baseline)
 *
 * Direct time-domain double loop:
 *   d(tau) = sum_{j=0}^{W-1} (x[j] - x[j + tau])^2
 * Complexity: O(W * activeMaxLag) per STFT frame.
 *
 * Preserved verbatim as the mathematical ground truth for equivalence testing,
 * A/B backend comparison, and Golden Fixture SHA-256 parity.
 */

import { IYinDifferenceBackend, YinBackendMode } from './YinDifferenceBackend';

export class YinDifferenceReference implements IYinDifferenceBackend {
  public readonly mode: YinBackendMode = 'reference';
  public readonly fftSize: number;

  constructor(fftSize: number) {
    this.fftSize = fftSize;
  }

  public compute(
    timeFrame: Float64Array,
    activeMaxLag: number,
    yinWindowSize: number,
    diffOut: Float64Array,
    cmndfOut: Float64Array
  ): void {
    diffOut[0] = 0.0;
    cmndfOut[0] = 1.0;

    let runningSum = 0.0;
    for (let tau = 1; tau <= activeMaxLag; tau++) {
      let sum = 0.0;
      for (let j = 0; j < yinWindowSize; j++) {
        const d = timeFrame[j] - timeFrame[j + tau];
        sum += d * d;
      }
      diffOut[tau] = sum;
      runningSum += sum;
      cmndfOut[tau] = runningSum > 1e-18 ? (sum * tau) / runningSum : 1.0;
    }
  }

  public reset(): void {
    // Stateless reference kernel
  }
}
