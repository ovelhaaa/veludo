/**
 * Streaming Short-Time Fourier Transform (STFT) analysis/synthesis engine.
 *
 * Guarantees:
 * - Exact algorithmic latency = `fftSize` samples regardless of external block size.
 * - Bit-identical output across arbitrary processing block sizes (1, 17, 64, 128, 512, 1024).
 * - Zero heap allocations during `processBlock`.
 * - Preserves real and imaginary spectral components with exact Hermitian symmetry.
 * - Supports FFT sizes 1024, 2048, 4096 and Hann / Kaiser-Bessel windows.
 */

import { FFT } from './FFT';
import { OverlapAdd } from './OverlapAdd';
import { createWindow, WindowSpectrumLUT, WindowType } from './WindowFunctions';

export type SupportedFFTSize = 1024 | 2048 | 4096;

export interface STFTConfig {
  fftSize: SupportedFFTSize;
  hopSize?: number;
  windowType?: WindowType;
  kaiserBeta?: number;
}

/**
 * Spectral frame callback invoked once per `hopSize` samples.
 * Implementations read/modify `specRe` and `specIm` (length `fftSize/2 + 1`) in-place
 * and may inspect `timeFrame` (the unwindowed analysis frame of length `fftSize`)
 * for time-domain analysis (e.g., YIN pitch detection).
 */
export type STFTFrameCallback = (
  specRe: Float64Array,
  specIm: Float64Array,
  timeFrame: Float64Array,
  frameIndex: number
) => void;

export class STFT {
  public readonly fftSize: SupportedFFTSize;
  public readonly hopSize: number;
  public readonly numBins: number;
  public readonly windowType: WindowType;
  public readonly kaiserBeta: number;
  public readonly latencySamples: number;
  public readonly windowSpectrumLUT: WindowSpectrumLUT;
  public readonly analysisWindow: Float64Array;

  private readonly fft: FFT;
  private readonly ola: OverlapAdd;

  // Pre-allocated streaming buffers
  private readonly inHopBuf: Float32Array;
  private readonly outHopBuf: Float32Array;
  private readonly analysisFrame: Float64Array;
  private readonly windowedFrame: Float64Array;
  private readonly synthFrame: Float64Array;
  private readonly specRe: Float64Array;
  private readonly specIm: Float64Array;

  private hopPos: number = 0;
  private frameCounter: number = 0;

  constructor(config: STFTConfig) {
    this.fftSize = config.fftSize;
    this.hopSize = config.hopSize ?? (config.fftSize >>> 2);
    if (this.fftSize % this.hopSize !== 0) {
      throw new Error(
        `hopSize (${this.hopSize}) must evenly divide fftSize (${this.fftSize})`
      );
    }
    this.windowType = config.windowType ?? 'kaiser';
    this.kaiserBeta = config.kaiserBeta ?? 6.0;
    this.numBins = (this.fftSize >>> 1) + 1;
    // Exact latency: collecting N samples across N/H hops before first sample exits OLA
    this.latencySamples = this.fftSize;

    this.analysisWindow = createWindow(this.windowType, this.fftSize, this.kaiserBeta);
    this.windowSpectrumLUT = new WindowSpectrumLUT(this.analysisWindow, 4.5, 1024);

    this.fft = new FFT(this.fftSize);
    this.ola = new OverlapAdd(
      this.fftSize,
      this.hopSize,
      this.analysisWindow,
      this.analysisWindow
    );

    this.inHopBuf = new Float32Array(this.hopSize);
    this.outHopBuf = new Float32Array(this.hopSize);
    this.analysisFrame = new Float64Array(this.fftSize);
    this.windowedFrame = new Float64Array(this.fftSize);
    this.synthFrame = new Float64Array(this.fftSize);
    this.specRe = new Float64Array(this.numBins);
    this.specIm = new Float64Array(this.numBins);
  }

  public reset(): void {
    this.inHopBuf.fill(0);
    this.outHopBuf.fill(0);
    this.analysisFrame.fill(0);
    this.windowedFrame.fill(0);
    this.synthFrame.fill(0);
    this.specRe.fill(0);
    this.specIm.fill(0);
    this.ola.clear();
    this.hopPos = 0;
    this.frameCounter = 0;
  }

  /**
   * Processes an arbitrary-length block of mono audio samples.
   * `input` and `output` may alias the same Float32Array safely.
   */
  public processBlock(
    input: Float32Array,
    output: Float32Array,
    numSamples: number,
    onFrame?: STFTFrameCallback
  ): void {
    const hopSize = this.hopSize;
    const inHop = this.inHopBuf;
    const outHop = this.outHopBuf;
    let pos = this.hopPos;

    for (let i = 0; i < numSamples; i++) {
      const rawIn = input[i];
      // Guard against NaN / Infinity in real-time audio path
      const safeIn = Number.isFinite(rawIn) ? rawIn : 0.0;
      const outSample = outHop[pos];
      output[i] = Number.isFinite(outSample) ? outSample : 0.0;
      inHop[pos] = safeIn;
      pos++;

      if (pos === hopSize) {
        this.processHopFrame(onFrame);
        pos = 0;
      }
    }

    this.hopPos = pos;
  }

  private processHopFrame(onFrame?: STFTFrameCallback): void {
    const n = this.fftSize;
    const h = this.hopSize;
    const aFrame = this.analysisFrame;
    const wFrame = this.windowedFrame;
    const win = this.analysisWindow;
    const inHop = this.inHopBuf;

    // Slide analysis frame left by hopSize and append new hop
    const keep = n - h;
    for (let i = 0; i < keep; i++) {
      aFrame[i] = aFrame[i + h];
    }
    for (let i = 0; i < h; i++) {
      aFrame[keep + i] = inHop[i];
    }

    // Apply analysis window
    for (let i = 0; i < n; i++) {
      wFrame[i] = aFrame[i] * win[i];
    }

    // Forward FFT
    this.fft.forwardReal(wFrame, this.specRe, this.specIm);

    // Optional spectral processing callback
    if (onFrame !== undefined) {
      onFrame(this.specRe, this.specIm, aFrame, this.frameCounter);
    }

    // Enforce exact real DC and Nyquist after user spectral callback
    this.specIm[0] = 0.0;
    this.specIm[n >>> 1] = 0.0;

    // Inverse FFT
    this.fft.inverseReal(this.specRe, this.specIm, this.synthFrame);

    // Weighted Overlap-Add
    this.ola.addAndExtract(this.synthFrame, this.outHopBuf);
    this.frameCounter++;
  }
}
