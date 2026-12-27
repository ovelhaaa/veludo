/**
 * MaskTemporalSmoother — Dedicated per-bin temporal mask smoother for Mode C
 * Selective Sub-Harmonic Attenuation (M2.2 Section 13).
 *
 * Completely isolated from Mode B's `SpectralMask` state.
 * Features:
 * - Asymmetric attack / release smoothing preventing abrupt musical-noise gating.
 * - Rapid release mode on abrupt F0 jumps, unvoiced pauses, or transient surges so
 *   selective notches never linger on stale frequency bins after pitch shifts.
 * - Strict mathematical bounds: every bin remains finite in `[minGain, 1.0]`,
 *   with DC (`k = 0`) and Nyquist (`k = numBins - 1`) strictly `1.0`.
 */

export class MaskTemporalSmoother {
  public readonly numBins: number;
  public readonly hopMs: number;
  public readonly mask: Float64Array;

  constructor(fftSize: number, hopSize: number, sampleRate: number) {
    this.numBins = (fftSize >>> 1) + 1;
    this.hopMs = (hopSize / Math.max(1.0, sampleRate)) * 1000.0;
    this.mask = new Float64Array(this.numBins).fill(1.0);
  }

  public reset(): void {
    this.mask.fill(1.0);
  }

  /**
   * Smoothly updates `this.mask` toward `targetMask` with strict finite and range guards.
   */
  public smooth(
    targetMask: Float64Array,
    minGain: number,
    attackMs: number,
    releaseMs: number,
    fastRelease: boolean
  ): void {
    const numBins = this.numBins;
    const mask = this.mask;

    const safeMin = Number.isFinite(minGain) ? Math.max(0.01, Math.min(1.0, minGain)) : 0.0625;
    // Scale user macro attack/release gently for responsive bin-level tracking
    const effAttMs = Math.max(8.0, Math.min(120.0, attackMs * 0.65));
    const effRelMs = fastRelease
      ? Math.max(6.0, Math.min(20.0, releaseMs * 0.14))
      : Math.max(14.0, Math.min(180.0, releaseMs * 0.35));

    const attCoeff = 1.0 - Math.exp(-this.hopMs / effAttMs);
    const relCoeff = 1.0 - Math.exp(-this.hopMs / effRelMs);

    mask[0] = 1.0;
    mask[numBins - 1] = 1.0;

    for (let k = 1; k < numBins - 1; k++) {
      let target = targetMask[k];
      if (!Number.isFinite(target)) target = 1.0;
      if (target < safeMin) target = safeMin;
      if (target > 1.0) target = 1.0;

      const prev = mask[k];
      const coeff = target < prev ? attCoeff : relCoeff;
      let next = prev + coeff * (target - prev);
      if (!Number.isFinite(next)) next = 1.0;
      if (next < safeMin) next = safeMin;
      if (next > 0.9998 && target >= 0.9999) next = 1.0;
      if (next > 1.0) next = 1.0;
      mask[k] = next;
    }
  }

  /**
   * Releases all bins rapidly toward unity (1.0) when processing is inactive or neutral.
   */
  public releaseToUnity(immediate: boolean = false): void {
    if (immediate) {
      this.mask.fill(1.0);
      return;
    }
    const mask = this.mask;
    const numBins = this.numBins;
    mask[0] = 1.0;
    mask[numBins - 1] = 1.0;
    for (let k = 1; k < numBins - 1; k++) {
      const next = mask[k] + 0.55 * (1.0 - mask[k]);
      mask[k] = next > 0.9995 ? 1.0 : next;
    }
  }
}
