/**
 * Window functions and spectral window-response kernels for STFT analysis,
 * WOLA synthesis, and sinusoidal harmonic peak rendering (Mode A).
 *
 * Zero browser/DOM dependencies; deterministic C++-portable numerics.
 */

export type WindowType = 'hann' | 'kaiser';

/**
 * 0th-order modified Bessel function of the first kind, I0(x),
 * computed via rapidly converging power series.
 */
export function besselI0(x: number): number {
  let sum = 1.0;
  let term = 1.0;
  const halfX = 0.5 * x;
  const halfXSq = halfX * halfX;
  for (let k = 1; k <= 32; k++) {
    term *= halfXSq / (k * k);
    sum += term;
    if (term < 1e-15 * sum) {
      break;
    }
  }
  return sum;
}

/**
 * Generates a periodic Hann window of length N.
 * Periodic Hann satisfies exact COLA for 50% and 75% overlap (hop = N/2, N/4).
 */
export function createHannWindow(size: number): Float64Array {
  const win = new Float64Array(size);
  const factor = (2.0 * Math.PI) / size;
  for (let n = 0; n < size; n++) {
    win[n] = 0.5 * (1.0 - Math.cos(factor * n));
  }
  return win;
}

/**
 * Generates a Kaiser-Bessel window of length N with shape parameter beta.
 * Fabig & Janer (DAFx-04) use a Kaiser-Bessel window (~46 ms length at 44.1 kHz,
 * i.e. 2048 samples). Default beta = 6.0 provides ~-44 dB sidelobe attenuation
 * with a clean main lobe (~3 bins half-width) and strong WOLA overlap energy.
 */
export function createKaiserWindow(size: number, beta: number = 6.0): Float64Array {
  const win = new Float64Array(size);
  const denom = besselI0(beta);
  // Periodic alignment (matches DFT periodicity over N)
  const halfN = 0.5 * size;
  for (let n = 0; n < size; n++) {
    const ratio = (n - halfN) / halfN;
    const rad = 1.0 - ratio * ratio;
    const arg = beta * Math.sqrt(rad > 0.0 ? rad : 0.0);
    win[n] = besselI0(arg) / denom;
  }
  return win;
}

export function createWindow(
  type: WindowType,
  size: number,
  kaiserBeta: number = 6.0
): Float64Array {
  if (type === 'kaiser') {
    return createKaiserWindow(size, kaiserBeta);
  }
  return createHannWindow(size);
}

/**
 * Computes the exact periodic WOLA normalization vector of length `hopSize`:
 *   norm[h] = sum_{m=0}^{N/H - 1} w_a[h + m*H] * w_s[h + m*H]
 * Dividing each emitted hop sample by norm[h] yields machine-precision
 * reconstruction (< -120 dBFS RMS error) for both Hann and Kaiser-Bessel windows.
 */
export function computeWolaNorm(
  analysisWin: Float64Array,
  synthesisWin: Float64Array,
  hopSize: number
): Float64Array {
  const n = analysisWin.length;
  const norm = new Float64Array(hopSize);
  for (let h = 0; h < hopSize; h++) {
    let acc = 0.0;
    for (let pos = h; pos < n; pos += hopSize) {
      acc += analysisWin[pos] * synthesisWin[pos];
    }
    norm[h] = acc > 1e-12 ? acc : 1.0;
  }
  return norm;
}

/**
 * Computes the coherent gain (sum of window samples) and main-lobe half-width in bins.
 */
export function getWindowMetrics(
  win: Float64Array,
  type: WindowType
): { coherentGain: number; energyGain: number; mainLobeHalfBins: number } {
  let sum = 0.0;
  let sumSq = 0.0;
  for (let i = 0; i < win.length; i++) {
    sum += win[i];
    sumSq += win[i] * win[i];
  }
  const mainLobeHalfBins = type === 'kaiser' ? 3.5 : 2.0;
  return {
    coherentGain: sum,
    energyGain: sumSq,
    mainLobeHalfBins,
  };
}

/**
 * Pre-computed zero-phase Fourier Transform main-lobe lookup table of an analysis window.
 *
 * For a causal window w[n] (symmetric around n = N/2):
 *   W_causal(delta) = sum_{n=0}^{N-1} w[n] * exp(-j * 2*pi * delta * n / N)
 *                   = exp(-j * pi * delta) * W_zp(delta)
 * where W_zp(delta) is purely real (and symmetric: W_zp(-delta) = W_zp(delta)).
 *
 * This LUT allows Mode A (HarmonicRenderer) to convolve detected harmonic peaks with
 * the exact analysis window spectrum in O(1) per bin with zero allocations.
 */
export class WindowSpectrumLUT {
  public readonly maxBinOffset: number;
  public readonly tableSize: number;
  private readonly step: number;
  private readonly invStep: number;
  private readonly zpRe: Float64Array;
  private readonly zpIm: Float64Array;

  constructor(window: Float64Array, maxBinOffset: number = 4.5, tableSize: number = 1024) {
    this.maxBinOffset = maxBinOffset;
    this.tableSize = tableSize;
    this.step = maxBinOffset / (tableSize - 1);
    this.invStep = 1.0 / this.step;
    this.zpRe = new Float64Array(tableSize);
    this.zpIm = new Float64Array(tableSize);

    const n = window.length;
    const halfN = 0.5 * n;
    const twoPiOverN = (2.0 * Math.PI) / n;

    // Normalize by W(0) so lookup(0) = 1.0
    let w0 = 0.0;
    for (let i = 0; i < n; i++) {
      w0 += window[i];
    }
    const invW0 = w0 > 1e-12 ? 1.0 / w0 : 1.0;

    for (let t = 0; t < tableSize; t++) {
      const delta = t * this.step;
      let re = 0.0;
      let im = 0.0;
      const omega = twoPiOverN * delta;
      for (let i = 0; i < n; i++) {
        // Centered at halfN -> zero-phase kernel
        const angle = omega * (i - halfN);
        const w = window[i];
        re += w * Math.cos(angle);
        im -= w * Math.sin(angle);
      }
      this.zpRe[t] = re * invW0;
      this.zpIm[t] = im * invW0;
    }
  }

  /**
   * Evaluates normalized zero-phase window transform W_zp(delta) for |delta| <= maxBinOffset.
   * Writes result into out[0] (re), out[1] (im) without allocating.
   */
  public evaluateZeroPhase(delta: number, out: Float64Array): void {
    const absDelta = delta < 0.0 ? -delta : delta;
    if (absDelta >= this.maxBinOffset) {
      out[0] = 0.0;
      out[1] = 0.0;
      return;
    }
    const pos = absDelta * this.invStep;
    const idx = pos | 0;
    const frac = pos - idx;
    const nextIdx = idx + 1 < this.tableSize ? idx + 1 : idx;

    const re = this.zpRe[idx] + frac * (this.zpRe[nextIdx] - this.zpRe[idx]);
    let im = this.zpIm[idx] + frac * (this.zpIm[nextIdx] - this.zpIm[idx]);
    if (delta < 0.0) {
      im = -im;
    }
    out[0] = re;
    out[1] = im;
  }

  /**
   * Evaluates normalized causal window transform W_causal(delta) = exp(-j*pi*delta) * W_zp(delta).
   */
  public evaluateCausal(delta: number, out: Float64Array): void {
    this.evaluateZeroPhase(delta, out);
    const re = out[0];
    const im = out[1];
    const angle = -Math.PI * delta;
    const c = Math.cos(angle);
    const s = Math.sin(angle);
    out[0] = re * c - im * s;
    out[1] = re * s + im * c;
  }
}
