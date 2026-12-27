/**
 * Optimized Spectral Noise Floor Backend (M2.1 Section 8)
 *
 * Exact incremental sliding sorted window (order-statistic maintenance):
 *   - Maintains the active spectral neighborhood `magnitude[start .. end]` in a
 *     pre-allocated sorted `Float64Array` (`sortedWin[0 .. len - 1]`).
 *   - Across each stride-2 step (`k += 2`), at most 2 elements leave the left edge
 *     and at most 2 elements enter the right edge.
 *   - Each removal/insertion locates the exact position via binary search (O(log hw))
 *     and shifts contiguous elements in-place (O(hw)), reducing total complexity from
 *     O(N * hw^2) to O(N * hw) with ZERO heap allocations.
 *   - Mathematical guarantee: produces BIT-EXACT (0.0 deviation) 25th-percentile values
 *     compared to `NoiseFloorReference` across all bins (DC, edges, interior, Nyquist),
 *     flat spectra, silence, ties, and extreme dynamic ranges.
 */

import { INoiseFloorBackend, NoiseFloorBackendMode } from './NoiseFloorBackend';

export class NoiseFloorOptimized implements INoiseFloorBackend {
  public readonly mode: NoiseFloorBackendMode = 'optimized';
  public readonly numBins: number;
  public readonly floorHalfWidth: number;
  private readonly sortedWin: Float64Array;

  constructor(numBins: number, floorHalfWidth: number) {
    this.numBins = numBins;
    this.floorHalfWidth = floorHalfWidth;
    this.sortedWin = new Float64Array(floorHalfWidth * 2 + 1);
  }

  public estimate(magnitude: Float64Array, floorOut: Float64Array): void {
    const numBins = this.numBins;
    if (numBins <= 1) {
      if (numBins === 1) floorOut[0] = magnitude[0];
      return;
    }

    const hw = this.floorHalfWidth;
    const win = this.sortedWin;

    // 1. Seed initial window at k = 0: start = 1, end = min(numBins - 1, hw)
    let prevStart = 1;
    let prevEnd = hw >= numBins ? numBins - 1 : hw;
    let len = 0;
    for (let j = prevStart; j <= prevEnd; j++) {
      const val = magnitude[j];
      // Insert in sorted order
      let idx = len;
      while (idx > 0 && win[idx - 1] > val) {
        win[idx] = win[idx - 1];
        idx--;
      }
      win[idx] = val;
      len++;
    }
    floorOut[0] = win[len >>> 2];

    // 2. Slide window by stride 2, incrementally updating sortedWin (<= 2 removes, <= 2 inserts)
    for (let k = 2; k < numBins; k += 2) {
      const newStart = k - hw < 1 ? 1 : k - hw;
      const newEnd = k + hw >= numBins ? numBins - 1 : k + hw;

      // Remove outgoing elements [prevStart .. newStart - 1]
      for (let j = prevStart; j < newStart; j++) {
        const target = magnitude[j];
        // Binary search for exact element (guaranteed present in win[0 .. len-1])
        let lo = 0;
        let hi = len - 1;
        while (lo < hi) {
          const mid = (lo + hi) >>> 1;
          if (win[mid] < target) {
            lo = mid + 1;
          } else {
            hi = mid;
          }
        }
        // Shift left by 1
        len--;
        for (let s = lo; s < len; s++) {
          win[s] = win[s + 1];
        }
      }

      // Insert incoming elements [prevEnd + 1 .. newEnd]
      for (let j = prevEnd + 1; j <= newEnd; j++) {
        const val = magnitude[j];
        // Binary search for insertion index
        let lo = 0;
        let hi = len;
        while (lo < hi) {
          const mid = (lo + hi) >>> 1;
          if (win[mid] < val) {
            lo = mid + 1;
          } else {
            hi = mid;
          }
        }
        // Shift right by 1
        for (let s = len; s > lo; s--) {
          win[s] = win[s - 1];
        }
        win[lo] = val;
        len++;
      }

      floorOut[k] = win[len >>> 2];
      prevStart = newStart;
      prevEnd = newEnd;
    }

    // 3. Fill odd bins by averaging neighbors (exact match to Reference)
    for (let k = 1; k < numBins - 1; k += 2) {
      floorOut[k] = 0.5 * (floorOut[k - 1] + floorOut[k + 1]);
    }
    if ((numBins & 1) === 0 && numBins >= 2) {
      floorOut[numBins - 1] = floorOut[numBins - 2];
    }
  }

  public reset(): void {
    this.sortedWin.fill(0);
  }
}
