/**
 * SpectralResolvability — Low-Register Spectral Resolvability Index (M2.3 Section 6.1).
 *
 * Quantifies whether the current STFT configuration `(sampleRate, fftSize, windowType)`
 * provides sufficient frequency resolution to cleanly separate primary harmonics `m·f0`
 * from sub-harmonic components at `f0/2` and `f0/3` without main-lobe overlap.
 *
 * Strictly zero hot-path allocations; NEVER triggers automatic FFT switching.
 */

import { WindowType } from '../../core/WindowFunctions';

function smoothstep(edge0: number, edge1: number, x: number): number {
  if (edge1 <= edge0) return x >= edge1 ? 1.0 : 0.0;
  const t = (x - edge0) / (edge1 - edge0);
  if (t <= 0.0) return 0.0;
  if (t >= 1.0) return 1.0;
  return t * t * (3.0 - 2.0 * t);
}

export class SpectralResolvability {
  public readonly fftSize: number;
  public readonly sampleRate: number;
  public readonly binWidthHz: number;
  public readonly windowType: WindowType;
  /** Effective -6 dB two-peak separation width in FFT bins (Kaiser β=6: ~2.5, Hann: ~2.0) */
  public readonly effectiveMainLobeBins: number;
  /** Minimum F0 (Hz) for reliable F0/2 sub-harmonic separation */
  public readonly recommendedMinF0ForF02Hz: number;
  /** Minimum F0 (Hz) for reliable F0/3 sub-harmonic separation */
  public readonly recommendedMinF0ForF03Hz: number;

  // Per-frame evaluated resolvability indices in [0, 1]
  public harmonicResolvability: number = 1.0;
  public f02Resolvability: number = 1.0;
  public f03Resolvability: number = 1.0;
  public overallResolvability: number = 1.0;
  public harmonicBinsSpacing: number = 0.0;
  public f02BinsSpacing: number = 0.0;
  public f03BinsSpacing: number = 0.0;
  public lowResolutionWarning: boolean = false;

  constructor(fftSize: number, sampleRate: number, windowType: WindowType) {
    this.fftSize = fftSize;
    this.sampleRate = sampleRate;
    this.binWidthHz = sampleRate / Math.max(1, fftSize);
    this.windowType = windowType;
    this.effectiveMainLobeBins = windowType === 'kaiser' ? 2.5 : 2.0;
    // Require ~1.15 * effectiveMainLobeBins for clean valley separation
    this.recommendedMinF0ForF02Hz = 2.0 * this.effectiveMainLobeBins * 1.15 * this.binWidthHz;
    this.recommendedMinF0ForF03Hz = 3.0 * this.effectiveMainLobeBins * 1.15 * this.binWidthHz;
  }

  public reset(): void {
    this.harmonicResolvability = 1.0;
    this.f02Resolvability = 1.0;
    this.f03Resolvability = 1.0;
    this.overallResolvability = 1.0;
    this.harmonicBinsSpacing = 0.0;
    this.f02BinsSpacing = 0.0;
    this.f03BinsSpacing = 0.0;
    this.lowResolutionWarning = false;
  }

  /**
   * Evaluates spectral resolvability for the current tracked fundamental `f0` (Hz).
   * Zero allocations; pure scalar arithmetic.
   */
  public evaluate(f0: number, voicingConfidence: number): void {
    if (!Number.isFinite(f0) || f0 < 20.0 || voicingConfidence < 0.2) {
      this.harmonicResolvability = 1.0;
      this.f02Resolvability = 1.0;
      this.f03Resolvability = 1.0;
      this.overallResolvability = 1.0;
      this.harmonicBinsSpacing = 0.0;
      this.f02BinsSpacing = 0.0;
      this.f03BinsSpacing = 0.0;
      this.lowResolutionWarning = false;
      return;
    }

    const invBinW = 1.0 / this.binWidthHz;
    const ml = this.effectiveMainLobeBins;

    const sepHarm = f0 * invBinW;
    const sepF02 = 0.5 * f0 * invBinW;
    const sepF03 = (f0 / 3.0) * invBinW;

    this.harmonicBinsSpacing = sepHarm;
    this.f02BinsSpacing = sepF02;
    this.f03BinsSpacing = sepF03;

    // Harmonic series itself requires >= ~0.85..1.55 main-lobe widths between adjacent harmonics
    const rHarm = smoothstep(ml * 0.85, ml * 1.55, sepHarm);
    // Sub-harmonic slots sit at 0.5*f0 (F0/2) or 0.333*f0 (F0/3) from the nearest harmonic.
    // Below 0.55*ml bins separation, main lobes overlap heavily; above 1.20*ml bins, a distinct
    // valley forms so selective notching can act safely without harming adjacent harmonics.
    const rF02 = Math.min(rHarm, smoothstep(ml * 0.55, ml * 1.20, sepF02));
    const rF03 = Math.min(rHarm, smoothstep(ml * 0.55, ml * 1.20, sepF03));

    this.harmonicResolvability = rHarm;
    this.f02Resolvability = rF02;
    this.f03Resolvability = rF03;
    this.overallResolvability = Math.min(rHarm, 0.55 * rF02 + 0.45 * rF03);
    this.lowResolutionWarning = this.overallResolvability < 0.65;
  }

  /**
   * Conservative scaling factor in `[0, 1]` for a given lattice slot (`1 = F0/2`, `2 = F0/3`, else mixed)
   * weighted by user `resolvabilityGuardNorm` in `[0, 1]`.
   */
  public getSlotProtectionScale(latticeType: number, guardNorm: number): number {
    if (guardNorm <= 1e-4) return 1.0;
    const r =
      latticeType === 1
        ? this.f02Resolvability
        : latticeType === 2
          ? this.f03Resolvability
          : this.overallResolvability;
    return (1.0 - guardNorm) + guardNorm * r;
  }
}
