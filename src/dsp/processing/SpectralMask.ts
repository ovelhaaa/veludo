/**
 * Mode B — Adaptive Spectral Mask (Y[k] = X[k] * G[k]).
 *
 * Modifies magnitude selectively while strictly preserving original STFT phase.
 * Features:
 * - Smooth raised-cosine / Gaussian protection domes centered on detected primary
 *   harmonics (guaranteeing < 0.1-0.5 dB alteration of primary harmonic partials).
 * - Deep, smooth attenuation of tonal sub-harmonic / inter-harmonic components
 *   driven by effectiveAlpha from the Adaptive Controller.
 * - Noise-floor residual preservation via ResidualPreserver.
 * - Smooth cosine frequency-band transitions at [bandLowHz, bandHighHz].
 * - Spectral smoothing (outside protected harmonic cores) + temporal smoothing
 *   preventing musical noise, binary gating artifacts, and pumping.
 */

import { HarmonicClassifier } from '../analysis/HarmonicClassifier';
import { SpectralPeakDetector } from '../analysis/SpectralPeakDetector';
import { ResidualPreserver } from './ResidualPreserver';

export class SpectralMask {
  public readonly numBins: number;
  public readonly binWidthHz: number;
  public readonly sampleRate: number;
  public readonly hopSize: number;

  // Final applied mask G[k] in [minGain, 1.0]
  public readonly mask: Float64Array;

  // Pre-allocated intermediate buffers
  private readonly harmProtection: Float64Array;
  private readonly rawMask: Float64Array;
  private readonly specSmoothed: Float64Array;

  constructor(fftSize: number, hopSize: number, sampleRate: number) {
    this.numBins = (fftSize >>> 1) + 1;
    this.hopSize = hopSize;
    this.sampleRate = sampleRate;
    this.binWidthHz = sampleRate / fftSize;

    this.mask = new Float64Array(this.numBins).fill(1.0);
    this.harmProtection = new Float64Array(this.numBins);
    this.rawMask = new Float64Array(this.numBins).fill(1.0);
    this.specSmoothed = new Float64Array(this.numBins).fill(1.0);
  }

  public reset(): void {
    this.mask.fill(1.0);
    this.harmProtection.fill(0.0);
    this.rawMask.fill(1.0);
    this.specSmoothed.fill(1.0);
  }

  /**
   * Computes smooth gain mask G[k] for the current frame.
   */
  public compute(
    peaks: SpectralPeakDetector,
    classifier: HarmonicClassifier,
    residual: ResidualPreserver,
    f0: number,
    effectiveAlpha: number,
    residualPreserveNorm: number,
    harmonicToleranceNorm: number,
    bandLowHz: number,
    bandHighHz: number
  ): void {
    const numBins = this.numBins;
    const binWidth = this.binWidthHz;
    const prot = this.harmProtection;
    const raw = this.rawMask;
    const specSm = this.specSmoothed;
    const mask = this.mask;

    // Neutral shortcut when effective processing is negligible or no pitch
    if (effectiveAlpha <= 1e-4 || f0 < 40.0 || classifier.numHarmonicRegions < 1) {
      for (let k = 0; k < numBins; k++) {
        // Smoothly release mask back to 1.0
        mask[k] = mask[k] + 0.45 * (1.0 - mask[k]);
        if (mask[k] > 0.9995) mask[k] = 1.0;
      }
      return;
    }

    // 1. Build smooth harmonic protection profile P_harm[k] in [0, 1]
    prot.fill(0.0);
    const maxOrder = classifier.numHarmonicRegions;

    // Flat-top core protects exact harmonic peak + immediate main-lobe bins;
    // cosine skirt rolls off smoothly before reaching f0/3 (+/- 0.333*f0) or f0/2 (+/- 0.5*f0)
    const coreHalfHzBase = Math.max(binWidth * 1.15, f0 * (0.045 + 0.045 * harmonicToleranceNorm));
    const skirtHalfHzBase = Math.min(
      0.26 * f0,
      Math.max(coreHalfHzBase + binWidth * 1.5, f0 * (0.11 + 0.11 * harmonicToleranceNorm))
    );

    for (let m = 1; m <= maxOrder; m++) {
      const pIdx = classifier.regionHarmonicPeakIdx[m];
      // Use detected peak frequency if locked, otherwise fall back gently to ideal m*f0
      const centerFreq = pIdx >= 0 ? peaks.peakFreq[pIdx] : m * f0;
      if (centerFreq > bandHighHz * 1.15) {
        break;
      }

      // Slight width scaling with harmonic order for natural vibrato/FM bandwidth,
      // strictly capped below 0.27*f0 so f0/3 sub-harmonics remain outside protection dome
      const coreHalfHz = Math.min(0.16 * f0, coreHalfHzBase * (1.0 + 0.01 * (m - 1)));
      const skirtHalfHz = Math.min(0.27 * f0, Math.max(coreHalfHz + binWidth, skirtHalfHzBase));

      const kStart = Math.max(1, Math.floor((centerFreq - skirtHalfHz) / binWidth));
      const kEnd = Math.min(numBins - 2, Math.ceil((centerFreq + skirtHalfHz) / binWidth));

      for (let k = kStart; k <= kEnd; k++) {
        const dist = Math.abs(k * binWidth - centerFreq);
        let p = 0.0;
        if (dist <= coreHalfHz) {
          p = 1.0;
        } else if (dist < skirtHalfHz) {
          const t = (dist - coreHalfHz) / (skirtHalfHz - coreHalfHz);
          p = 0.5 * (1.0 + Math.cos(Math.PI * t));
        }
        if (p > prot[k]) {
          prot[k] = p;
        }
      }
    }

    // 2. Construct raw mask G_raw[k] combining harmonic protection, attenuation depth,
    //    diffuse residual preservation, and frequency band edges
    // Max attenuation floor = 0.025 (~-32 dB at effectiveAlpha = 1.0)
    const minGainFloor = 0.025;
    const baseSubGain = 1.0 - effectiveAlpha * (1.0 - minGainFloor);

    const lowTransWidth = Math.max(binWidth * 2.0, bandLowHz * 0.25);
    const highTransWidth = Math.max(binWidth * 4.0, bandHighHz * 0.15);
    const diffRatio = residual.diffuseRatio;

    raw[0] = 1.0;
    raw[numBins - 1] = 1.0;

    for (let k = 1; k < numBins - 1; k++) {
      const freq = k * binWidth;
      let inBand = 1.0;
      if (freq < bandLowHz) {
        const t = (bandLowHz - freq) / lowTransWidth;
        inBand = t >= 1.0 ? 0.0 : 0.5 * (1.0 + Math.cos(Math.PI * t));
      } else if (freq > bandHighHz) {
        const t = (freq - bandHighHz) / highTransWidth;
        inBand = t >= 1.0 ? 0.0 : 0.5 * (1.0 + Math.cos(Math.PI * t));
      }

      if (inBand <= 1e-4) {
        raw[k] = 1.0;
        continue;
      }

      // Diffuse noise floor protection: bins sitting near noise floor stay closer to 1.0
      // proportional to residualPreserveNorm; prominent sub-harmonic peaks have diffRatio -> 0
      const resFloorGain = residualPreserveNorm * diffRatio[k];
      const targetSubGain = baseSubGain > resFloorGain ? baseSubGain : resFloorGain;

      const pHarm = prot[k];
      const maskedGain = pHarm + (1.0 - pHarm) * targetSubGain;

      // Apply smooth band-edge blend
      raw[k] = 1.0 - inBand * (1.0 - maskedGain);
    }

    // 3. Gentle spectral smoothing (3-tap) while keeping harmonic cores strictly >= raw[k]
    specSm[0] = raw[0];
    specSm[numBins - 1] = raw[numBins - 1];
    for (let k = 1; k < numBins - 1; k++) {
      const sm = 0.18 * raw[k - 1] + 0.64 * raw[k] + 0.18 * raw[k + 1];
      // Never pull down protected primary harmonic peaks during spectral smoothing
      specSm[k] = prot[k] > 0.85 ? Math.max(raw[k], sm) : sm;
    }

    // 4. Temporal smoothing per bin (avoids rapid bin-to-bin modulation / musical noise)
    // Attack/release of the mask itself is kept snappy (~15-35ms) since EAC already handles macro attack/release
    const hopMs = (this.hopSize / this.sampleRate) * 1000.0;
    const attCoeff = 1.0 - Math.exp(-hopMs / 18.0);
    const relCoeff = 1.0 - Math.exp(-hopMs / 35.0);

    for (let k = 0; k < numBins; k++) {
      const target = specSm[k];
      const prev = mask[k];
      const c = target < prev ? attCoeff : relCoeff;
      let nextVal = prev + c * (target - prev);
      if (nextVal < minGainFloor) nextVal = minGainFloor;
      if (nextVal > 1.0) nextVal = 1.0;
      mask[k] = nextVal;
    }
  }
}
