/**
 * Weighted Overlap-Add (WOLA) synthesis accumulator with exact periodic normalization.
 * Supports arbitrary COLA and non-COLA window pairs (Hann, Kaiser-Bessel) with
 * machine-precision (< -120 dBFS RMS) neutral reconstruction.
 */

import { computeWolaNorm } from './WindowFunctions';

export class OverlapAdd {
  public readonly fftSize: number;
  public readonly hopSize: number;

  private readonly synthesisWindow: Float64Array;
  private readonly invNormTable: Float64Array;
  private readonly accum: Float64Array;

  constructor(
    fftSize: number,
    hopSize: number,
    analysisWindow: Float64Array,
    synthesisWindow: Float64Array
  ) {
    this.fftSize = fftSize;
    this.hopSize = hopSize;
    this.synthesisWindow = synthesisWindow;
    this.accum = new Float64Array(fftSize);

    const norm = computeWolaNorm(analysisWindow, synthesisWindow, hopSize);
    this.invNormTable = new Float64Array(hopSize);
    for (let h = 0; h < hopSize; h++) {
      this.invNormTable[h] = 1.0 / norm[h];
    }
  }

  public clear(): void {
    this.accum.fill(0.0);
  }

  /**
   * Multiplies `timeFrame` by synthesis window, accumulates into internal OLA buffer,
   * writes normalized `hopSize` output samples to `outHop`, and shifts accumulator left.
   */
  public addAndExtract(timeFrame: Float64Array, outHop: Float32Array): void {
    const n = this.fftSize;
    const h = this.hopSize;
    const win = this.synthesisWindow;
    const accum = this.accum;
    const invNorm = this.invNormTable;

    for (let i = 0; i < n; i++) {
      accum[i] += timeFrame[i] * win[i];
    }

    for (let i = 0; i < h; i++) {
      outHop[i] = accum[i] * invNorm[i];
    }

    // Shift left by hopSize
    const remain = n - h;
    for (let i = 0; i < remain; i++) {
      accum[i] = accum[i + h];
    }
    for (let i = remain; i < n; i++) {
      accum[i] = 0.0;
    }
  }
}
