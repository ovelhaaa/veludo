/**
 * Reference Spectral Noise Floor Backend (M1 / M1.1 Exact Baseline)
 *
 * Preserves verbatim the stride-2 local 25th-percentile estimation using
 * full insertion sort per window (O(N * hw^2) per frame).
 */

import { INoiseFloorBackend, NoiseFloorBackendMode } from './NoiseFloorBackend';

export class NoiseFloorReference implements INoiseFloorBackend {
  public readonly mode: NoiseFloorBackendMode = 'reference';
  public readonly numBins: number;
  public readonly floorHalfWidth: number;
  private readonly floorWindow: Float64Array;

  constructor(numBins: number, floorHalfWidth: number) {
    this.numBins = numBins;
    this.floorHalfWidth = floorHalfWidth;
    this.floorWindow = new Float64Array(floorHalfWidth * 2 + 1);
  }

  public estimate(magnitude: Float64Array, floorOut: Float64Array): void {
    const numBins = this.numBins;
    const hw = this.floorHalfWidth;
    const win = this.floorWindow;

    for (let k = 0; k < numBins; k += 2) {
      const start = k - hw < 1 ? 1 : k - hw;
      const end = k + hw >= numBins ? numBins - 1 : k + hw;
      let len = 0;
      for (let j = start; j <= end; j++) {
        win[len++] = magnitude[j];
      }
      // Insertion sort on local window (zero allocation)
      for (let i = 1; i < len; i++) {
        const val = win[i];
        let j = i - 1;
        while (j >= 0 && win[j] > val) {
          win[j + 1] = win[j];
          j--;
        }
        win[j + 1] = val;
      }
      const qIdx = Math.floor(len * 0.25);
      floorOut[k] = win[qIdx];
    }

    // Fill odd bins by averaging neighbors
    for (let k = 1; k < numBins - 1; k += 2) {
      floorOut[k] = 0.5 * (floorOut[k - 1] + floorOut[k + 1]);
    }
    if ((numBins & 1) === 0 && numBins >= 2) {
      floorOut[numBins - 1] = floorOut[numBins - 2];
    }
  }

  public reset(): void {
    this.floorWindow.fill(0);
  }
}
