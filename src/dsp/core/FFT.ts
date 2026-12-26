/**
 * Radix-2 Cooley-Tukey FFT/IFFT implementation optimized for real-time audio DSP
 * and straightforward portability to C++.
 *
 * - Zero allocations in forward/inverse transforms.
 * - Pre-computed bit-reversal indices and Float64 twiddle factors.
 * - Explicit DC, Nyquist, and Hermitian conjugate symmetry enforcement for real signals.
 */

export class FFT {
  public readonly size: number;
  public readonly halfSize: number;
  public readonly numBins: number;

  private readonly log2N: number;
  private readonly bitRev: Uint32Array;
  private readonly cosTable: Float64Array;
  private readonly sinTable: Float64Array;
  private readonly invSize: number;

  // Scratch complex buffers for real transforms (pre-allocated)
  private readonly scratchRe: Float64Array;
  private readonly scratchIm: Float64Array;

  constructor(size: number) {
    if (size < 2 || (size & (size - 1)) !== 0) {
      throw new Error(`FFT size must be a power of 2 >= 2, got ${size}`);
    }

    this.size = size;
    this.halfSize = size >>> 1;
    this.numBins = this.halfSize + 1;
    this.invSize = 1.0 / size;
    this.log2N = Math.round(Math.log2(size));

    this.bitRev = new Uint32Array(size);
    this.cosTable = new Float64Array(this.halfSize);
    this.sinTable = new Float64Array(this.halfSize);
    this.scratchRe = new Float64Array(size);
    this.scratchIm = new Float64Array(size);

    for (let i = 0; i < size; i++) {
      let x = i;
      let r = 0;
      for (let b = 0; b < this.log2N; b++) {
        r = (r << 1) | (x & 1);
        x >>>= 1;
      }
      this.bitRev[i] = r;
    }

    const twoPiOverN = (2.0 * Math.PI) / size;
    for (let k = 0; k < this.halfSize; k++) {
      const angle = twoPiOverN * k;
      this.cosTable[k] = Math.cos(angle);
      this.sinTable[k] = Math.sin(angle);
    }
  }

  /**
   * In-place complex forward FFT (Float64Array buffers of length `size`).
   */
  public forwardComplex(re: Float64Array, im: Float64Array): void {
    const n = this.size;
    const bitRev = this.bitRev;
    const cosTable = this.cosTable;
    const sinTable = this.sinTable;

    for (let i = 0; i < n; i++) {
      const j = bitRev[i];
      if (j > i) {
        const tmpRe = re[i];
        re[i] = re[j];
        re[j] = tmpRe;
        const tmpIm = im[i];
        im[i] = im[j];
        im[j] = tmpIm;
      }
    }

    for (let len = 2; len <= n; len <<= 1) {
      const halfLen = len >>> 1;
      const step = n / len;
      for (let i = 0; i < n; i += len) {
        let twiddleIdx = 0;
        for (let j = 0; j < halfLen; j++) {
          const wr = cosTable[twiddleIdx];
          const wi = -sinTable[twiddleIdx];
          twiddleIdx += step;

          const uIdx = i + j;
          const vIdx = uIdx + halfLen;

          const vr = re[vIdx];
          const vi = im[vIdx];
          const tr = wr * vr - wi * vi;
          const ti = wr * vi + wi * vr;

          re[vIdx] = re[uIdx] - tr;
          im[vIdx] = im[uIdx] - ti;
          re[uIdx] += tr;
          im[uIdx] += ti;
        }
      }
    }
  }

  /**
   * In-place complex inverse FFT with 1/N normalization.
   */
  public inverseComplex(re: Float64Array, im: Float64Array): void {
    const n = this.size;
    const bitRev = this.bitRev;
    const cosTable = this.cosTable;
    const sinTable = this.sinTable;

    for (let i = 0; i < n; i++) {
      const j = bitRev[i];
      if (j > i) {
        const tmpRe = re[i];
        re[i] = re[j];
        re[j] = tmpRe;
        const tmpIm = im[i];
        im[i] = im[j];
        im[j] = tmpIm;
      }
    }

    for (let len = 2; len <= n; len <<= 1) {
      const halfLen = len >>> 1;
      const step = n / len;
      for (let i = 0; i < n; i += len) {
        let twiddleIdx = 0;
        for (let j = 0; j < halfLen; j++) {
          const wr = cosTable[twiddleIdx];
          const wi = sinTable[twiddleIdx];
          twiddleIdx += step;

          const uIdx = i + j;
          const vIdx = uIdx + halfLen;

          const vr = re[vIdx];
          const vi = im[vIdx];
          const tr = wr * vr - wi * vi;
          const ti = wr * vi + wi * vr;

          re[vIdx] = re[uIdx] - tr;
          im[vIdx] = im[uIdx] - ti;
          re[uIdx] += tr;
          im[uIdx] += ti;
        }
      }
    }

    const invN = this.invSize;
    for (let i = 0; i < n; i++) {
      re[i] *= invN;
      im[i] *= invN;
    }
  }

  /**
   * Real-to-complex forward FFT.
   * Writes non-negative frequency bins [0 .. N/2] (length `numBins`) into outRe, outIm.
   * DC (bin 0) and Nyquist (bin N/2) have zero imaginary parts.
   */
  public forwardReal(
    input: Float32Array | Float64Array,
    outRe: Float64Array,
    outIm: Float64Array
  ): void {
    const n = this.size;
    const sRe = this.scratchRe;
    const sIm = this.scratchIm;

    for (let i = 0; i < n; i++) {
      sRe[i] = input[i];
      sIm[i] = 0.0;
    }

    this.forwardComplex(sRe, sIm);

    const numBins = this.numBins;
    for (let k = 0; k < numBins; k++) {
      outRe[k] = sRe[k];
      outIm[k] = sIm[k];
    }
    // Enforce exact real DC and Nyquist
    outIm[0] = 0.0;
    outIm[this.halfSize] = 0.0;
  }

  /**
   * Complex-to-real inverse FFT.
   * Reads bins [0 .. N/2] from inRe, inIm, reconstructs full Hermitian conjugate-symmetric
   * spectrum [N/2+1 .. N-1], executes inverse FFT, and writes real time-domain samples to output.
   */
  public inverseReal(
    inRe: Float64Array,
    inIm: Float64Array,
    output: Float32Array | Float64Array
  ): void {
    const n = this.size;
    const half = this.halfSize;
    const sRe = this.scratchRe;
    const sIm = this.scratchIm;

    // DC and Nyquist must be strictly real
    sRe[0] = inRe[0];
    sIm[0] = 0.0;
    sRe[half] = inRe[half];
    sIm[half] = 0.0;

    // Enforce exact Hermitian conjugate symmetry: X[N - k] = conj(X[k])
    for (let k = 1; k < half; k++) {
      const rk = inRe[k];
      const ik = inIm[k];
      sRe[k] = rk;
      sIm[k] = ik;
      sRe[n - k] = rk;
      sIm[n - k] = -ik;
    }

    this.inverseComplex(sRe, sIm);

    for (let i = 0; i < n; i++) {
      output[i] = sRe[i];
    }
  }
}
