/**
 * FFT-Accelerated Exact YIN Difference Function Backend (M2.1 Section 6)
 *
 * Mathematical identity for fixed integration window W = yinWindowSize:
 *   d(tau) = sum_{j=0}^{W-1} (x[j] - x[j + tau])^2
 *          = sum_{j=0}^{W-1} x[j]^2 + sum_{j=0}^{W-1} x[j + tau]^2 - 2 * sum_{j=0}^{W-1} x[j] * x[j + tau]
 *          = E[W] + (E[tau + W] - E[tau]) - 2 * r_W(tau)
 *
 * where:
 *   - E[m] = sum_{i=0}^{m-1} x[i]^2 is the exact cumulative squared-energy prefix sum.
 *   - r_W(tau) = sum_{j=0}^{W-1} a[j] * b[j + tau] is the exact linear cross-correlation
 *     between a[0..W-1] = x[0..W-1] (zero-padded for n >= W) and b[0..N-1] = x[0..N-1].
 *
 * Zero-circular-aliasing guarantee:
 *   For every valid index j in [0 .. W-1] and tau in [0 .. activeMaxLag]:
 *     0 <= j + tau <= (W - 1) + activeMaxLag = W + activeMaxLag - 1.
 *   Choosing transform size M = nextPow2(max(fftSize, maxSupportedWindowPlusLag)) ensures
 *   W + activeMaxLag <= M (specifically M = fftSize whenever W = fftSize - activeMaxLag),
 *   so (j + tau) mod M === j + tau identically and zero circular wrap-around occurs.
 *
 * Two-real-in-one-complex FFT optimization:
 *   Packs z[n] = a[n] + i * b[n], computes ONE complex forward FFT of length M,
 *   unmixes A[k] and B[k] via Hermitian symmetry, forms P[k] = conj(A[k]) * B[k],
 *   and computes ONE complex inverse FFT of length M to recover r_W(tau) = Re(IFFT(P))[tau].
 *   Total cost: 2 complex FFTs of size M (O(M log M)) with ZERO hot-path allocations.
 */

import { FFT } from '../../core/FFT';
import { IYinDifferenceBackend, YinBackendMode } from './YinDifferenceBackend';

function nextPow2(v: number): number {
  let p = 1;
  while (p < v) {
    p <<= 1;
  }
  return p;
}

export class YinDifferenceFFT implements IYinDifferenceBackend {
  public readonly mode: YinBackendMode = 'optimized';
  public readonly fftSize: number;
  public readonly corrFftSize: number;

  private readonly fft: FFT;
  private readonly prefixEnergy: Float64Array;
  private readonly bufRe: Float64Array;
  private readonly bufIm: Float64Array;
  private readonly prodRe: Float64Array;
  private readonly prodIm: Float64Array;

  constructor(fftSize: number, maxSupportedLag?: number) {
    this.fftSize = fftSize;
    const maxLag = maxSupportedLag ?? Math.max(32, Math.floor(fftSize * 0.62));
    const maxWin = Math.max(64, fftSize - maxLag);
    // Guarantee strict linear cross-correlation capacity M >= max(fftSize, maxWin + maxLag)
    this.corrFftSize = nextPow2(Math.max(fftSize, maxWin + maxLag));
    this.fft = new FFT(this.corrFftSize);

    this.prefixEnergy = new Float64Array(fftSize + 1);
    this.bufRe = new Float64Array(this.corrFftSize);
    this.bufIm = new Float64Array(this.corrFftSize);
    this.prodRe = new Float64Array(this.corrFftSize);
    this.prodIm = new Float64Array(this.corrFftSize);
  }

  public compute(
    timeFrame: Float64Array,
    activeMaxLag: number,
    yinWindowSize: number,
    diffOut: Float64Array,
    cmndfOut: Float64Array
  ): void {
    const N = this.fftSize;
    const M = this.corrFftSize;
    const halfM = M >>> 1;
    const W = yinWindowSize;

    // Guard: ensure W + activeMaxLag fits inside both timeFrame and linear correlation length M
    const safeMaxLag = Math.min(activeMaxLag, N - W, M - W);

    // 1. Check whether frame is DC-dominated (N * mean^2 > 0.5 * rawEnergy).
    //    Since (x[j] - c) - (x[j+tau] - c) === x[j] - x[j+tau] identically for any constant c,
    //    centering DC-dominated / near-constant frames eliminates Float64 catastrophic cancellation,
    //    while leaving AC audio & zero-padded onset frames unshifted preserves the exact zero-prefix guard.
    let meanSum = 0.0;
    let rawEnergy = 0.0;
    for (let i = 0; i < N; i++) {
      const s = timeFrame[i];
      meanSum += s;
      rawEnergy += s * s;
    }
    const mean = meanSum / N;
    const dcEnergy = N * mean * mean;
    const dcOffset = rawEnergy > 0.0 && dcEnergy > 0.5 * rawEnergy ? mean : 0.0;

    // 2. Exact cumulative squared-energy prefix sums E[0 .. N] and pack a (length W) & b (length N)
    //    into single complex buffer z[n] = a[n] + i * b[n]
    const E = this.prefixEnergy;
    const zRe = this.bufRe;
    const zIm = this.bufIm;
    let cumE = 0.0;
    E[0] = 0.0;
    if (dcOffset === 0.0) {
      for (let i = 0; i < W; i++) {
        const s = timeFrame[i];
        cumE += s * s;
        E[i + 1] = cumE;
        zRe[i] = s;
        zIm[i] = s;
      }
      for (let i = W; i < N; i++) {
        const s = timeFrame[i];
        cumE += s * s;
        E[i + 1] = cumE;
        zRe[i] = 0.0;
        zIm[i] = s;
      }
    } else {
      for (let i = 0; i < W; i++) {
        const s = timeFrame[i] - dcOffset;
        cumE += s * s;
        E[i + 1] = cumE;
        zRe[i] = s;
        zIm[i] = s;
      }
      for (let i = W; i < N; i++) {
        const s = timeFrame[i] - dcOffset;
        cumE += s * s;
        E[i + 1] = cumE;
        zRe[i] = 0.0;
        zIm[i] = s;
      }
    }
    for (let i = N; i < M; i++) {
      zRe[i] = 0.0;
      zIm[i] = 0.0;
    }

    // Fast exact early exit for pure silence or pure constant DC (zero AC energy)
    if (cumE <= 1e-28) {
      diffOut[0] = 0.0;
      cmndfOut[0] = 1.0;
      for (let tau = 1; tau <= activeMaxLag; tau++) {
        diffOut[tau] = 0.0;
        cmndfOut[tau] = 1.0;
      }
      return;
    }

    // 3. Single forward complex FFT -> Z[k] = A[k] + i * B[k]
    this.fft.forwardComplex(zRe, zIm);

    // 4. Unmix A[k], B[k] and compute P[k] = conj(A[k]) * B[k] with exact Hermitian symmetry
    const pRe = this.prodRe;
    const pIm = this.prodIm;

    // DC (k = 0) and Nyquist (k = M/2): A and B are strictly real
    pRe[0] = zRe[0] * zIm[0];
    pIm[0] = 0.0;
    pRe[halfM] = zRe[halfM] * zIm[halfM];
    pIm[halfM] = 0.0;

    for (let k = 1; k < halfM; k++) {
      const mk = M - k;
      const zr = zRe[k];
      const zi = zIm[k];
      const cr = zRe[mk];
      const ci = zIm[mk];

      // A[k] = 0.5 * (Z[k] + conj(Z[M-k]))
      const ar = 0.5 * (zr + cr);
      const ai = 0.5 * (zi - ci);

      // B[k] = -0.5i * (Z[k] - conj(Z[M-k]))
      const br = 0.5 * (zi + ci);
      const bi = 0.5 * (cr - zr);

      // P[k] = conj(A[k]) * B[k] = (ar - i*ai)(br + i*bi)
      const pr = ar * br + ai * bi;
      const pi = ar * bi - ai * br;

      pRe[k] = pr;
      pIm[k] = pi;
      pRe[mk] = pr;
      pIm[mk] = -pi;
    }

    // 5. Single inverse complex FFT -> pRe[tau] = sum_{j=0}^{W-1} y[j] * y[j + tau]
    this.fft.inverseComplex(pRe, pIm);

    // 6. Reconstruct exact d(tau) and CMNDF(tau)
    const energy0 = E[W];
    diffOut[0] = 0.0;
    cmndfOut[0] = 1.0;

    let runningSum = 0.0;
    for (let tau = 1; tau <= safeMaxLag; tau++) {
      const energyTau = E[tau + W] - E[tau];
      const pairEnergy = energy0 + energyTau;
      let d: number;
      if (energy0 <= 0.0 || energyTau <= 0.0) {
        // Exact analytical identity: if either window is identically zero, cross-correlation is 0
        d = pairEnergy;
      } else {
        d = pairEnergy - 2.0 * pRe[tau];
        // Clamp only strictly negative floating-point roundoff (never erase small real positive diffs)
        if (d < 0.0) {
          d = 0.0;
        }
      }

      diffOut[tau] = d;
      runningSum += d;
      cmndfOut[tau] = runningSum > 1e-18 ? (d * tau) / runningSum : 1.0;
    }

    // Defensive fill if activeMaxLag ever exceeded safeMaxLag
    for (let tau = safeMaxLag + 1; tau <= activeMaxLag; tau++) {
      diffOut[tau] = 0.0;
      cmndfOut[tau] = 1.0;
    }
  }

  public reset(): void {
    this.prefixEnergy.fill(0);
    this.bufRe.fill(0);
    this.bufIm.fill(0);
    this.prodRe.fill(0);
    this.prodIm.fill(0);
  }
}
