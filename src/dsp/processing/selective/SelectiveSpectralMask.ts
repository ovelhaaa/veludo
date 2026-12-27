/**
 * SelectiveSpectralMask — Mode C phase-preserving selective attenuation mask
 * (M2.2 Sections 6, 12, 13, 14).
 *
 * Unlike Mode B (which attenuates broad inter-harmonic regions outside harmonic domes),
 * Mode C starts from a strictly unit neutral mask (`G[k] = 1.0` everywhere) and applies
 * smooth local attenuation kernels ONLY at spectral regions backed by approved roughness
 * evidence.
 *
 * Overlapping candidates combine via bounded maximum attenuation (never runaway
 * multiplicative compounding), primary harmonic protection zones are strictly guarded,
 * and diffuse breath/noise skirts respect `residualPreserve`.
 *
 * Strictly zero hot-path allocations.
 */

import { HarmonicClassifier } from '../../analysis/HarmonicClassifier';
import { RoughnessEvidence } from '../../analysis/roughness/RoughnessEvidence';
import { VibratoProtection } from '../../analysis/roughness/VibratoProtection';
import { SpectralPeakDetector } from '../../analysis/SpectralPeakDetector';
import { dbToLinear } from '../../engine/Diagnostics';
import { ResidualPreserver } from '../ResidualPreserver';
import { LocalAttenuationKernel } from './LocalAttenuationKernel';
import { MaskTemporalSmoother } from './MaskTemporalSmoother';

export class SelectiveSpectralMask {
  public readonly fftSize: number;
  public readonly hopSize: number;
  public readonly numBins: number;
  public readonly sampleRate: number;
  public readonly binWidthHz: number;

  public readonly kernel: LocalAttenuationKernel;
  public readonly smoother: MaskTemporalSmoother;

  // Pre-allocated work buffers
  private readonly maxAtten: Float64Array;
  private readonly coreWeight: Float64Array;
  private readonly harmProt: Float64Array;
  private readonly targetMask: Float64Array;

  // Frame-level Mode C diagnostics
  public estimatedRemovedEnergyRatio: number = 0.0;
  public affectedBinsPct: number = 0.0;
  public meanAttenuationDb: number = 0.0;
  public maxAttenuationDb: number = 0.0;

  constructor(
    fftSize: number,
    hopSize: number,
    sampleRate: number,
    windowMainLobeBins: number = 3.0
  ) {
    this.fftSize = fftSize;
    this.hopSize = hopSize;
    this.numBins = (fftSize >>> 1) + 1;
    this.sampleRate = sampleRate;
    this.binWidthHz = sampleRate / fftSize;

    this.kernel = new LocalAttenuationKernel(fftSize, sampleRate, windowMainLobeBins);
    this.smoother = new MaskTemporalSmoother(fftSize, hopSize, sampleRate);

    this.maxAtten = new Float64Array(this.numBins);
    this.coreWeight = new Float64Array(this.numBins);
    this.harmProt = new Float64Array(this.numBins);
    this.targetMask = new Float64Array(this.numBins).fill(1.0);
  }

  public get mask(): Float64Array {
    return this.smoother.mask;
  }

  public reset(): void {
    this.smoother.reset();
    this.maxAtten.fill(0.0);
    this.coreWeight.fill(0.0);
    this.harmProt.fill(0.0);
    this.targetMask.fill(1.0);
    this.estimatedRemovedEnergyRatio = 0.0;
    this.affectedBinsPct = 0.0;
    this.meanAttenuationDb = 0.0;
    this.maxAttenuationDb = 0.0;
  }

  /**
   * Computes Mode C's selective gain mask `this.mask[k] in [minGain, 1.0]`.
   */
  public compute(
    peaks: SpectralPeakDetector,
    classifier: HarmonicClassifier,
    residual: ResidualPreserver,
    vibrato: VibratoProtection,
    evidence: RoughnessEvidence,
    f0: number,
    effectiveAlpha: number,
    maxAttenuationDb: number,
    residualPreserveNorm: number,
    attackMs: number,
    releaseMs: number,
    bandLowHz: number,
    bandHighHz: number,
    fastRelease: boolean
  ): void {
    const numBins = this.numBins;
    const binWidth = this.binWidthHz;
    const safeMaxAttDb = Math.max(0.0, Math.min(36.0, maxAttenuationDb));
    const minGainLin = safeMaxAttDb > 1e-4 ? dbToLinear(-safeMaxAttDb) : 1.0;

    // Fast path: neutral unity mask when inactive, zero max attenuation, or no approved candidates
    if (
      effectiveAlpha <= 1e-4 ||
      safeMaxAttDb <= 1e-4 ||
      f0 < 40.0 ||
      evidence.approvedCount === 0
    ) {
      this.targetMask.fill(1.0);
      this.smoother.smooth(this.targetMask, minGainLin, attackMs, releaseMs, true);
      this.computeMetrics(peaks.magnitude, bandLowHz, bandHighHz);
      return;
    }

    const maxAtten = this.maxAtten;
    const coreWeight = this.coreWeight;
    const harmProt = this.harmProt;
    const targetMask = this.targetMask;

    maxAtten.fill(0.0);
    coreWeight.fill(0.0);
    harmProt.fill(0.0);

    // 1. Build dynamic harmonic protection shield `harmProt[k] in [0, 1]` from VibratoProtection
    const maxOrder = vibrato.numProtectedHarmonics;
    for (let m = 1; m <= maxOrder; m++) {
      const centerHz = vibrato.harmonicCenterHz[m];
      if (centerHz > bandHighHz * 1.15) {
        break;
      }
      const halfHz = vibrato.harmonicProtHalfHz[m];
      const coreHz = halfHz * 0.62;
      const kStart = Math.max(1, Math.floor((centerHz - halfHz) / binWidth));
      const kEnd = Math.min(numBins - 2, Math.ceil((centerHz + halfHz) / binWidth));

      for (let k = kStart; k <= kEnd; k++) {
        const dist = Math.abs(k * binWidth - centerHz);
        let p = 0.0;
        if (dist <= coreHz) {
          p = 1.0;
        } else if (dist < halfHz) {
          const t = (dist - coreHz) / Math.max(1e-6, halfHz - coreHz);
          p = 0.5 * (1.0 + Math.cos(Math.PI * t));
        }
        if (p > harmProt[k]) {
          harmProt[k] = p;
        }
      }
    }

    // 2. Stamp local raised-cosine attenuation kernels ONLY at approved roughness candidates
    const peakCount = peaks.count;
    const invBinWidth = 1.0 / binWidth;

    for (let i = 0; i < peakCount; i++) {
      if (evidence.peakApproved[i] === 0) {
        continue;
      }
      const freq = peaks.peakFreq[i];
      const interpBin = peaks.peakInterpBin[i];
      const bwBins = peaks.peakBandwidthBins[i];
      const demand = Math.max(0.0, Math.min(1.0, effectiveAlpha * evidence.approvedStrength[i]));
      if (demand <= 1e-5) {
        continue;
      }

      // Compute safe distance to adjacent lower & upper harmonic protection boundaries
      const floorOrder = Math.floor(freq / f0);
      let maxLeftBins = 8.0;
      let maxRightBins = 8.0;

      if (floorOrder >= 1 && floorOrder <= maxOrder) {
        const lowerHarmEdgeHz = vibrato.harmonicProtHighHz[floorOrder];
        const gapHz = Math.max(binWidth * 0.8, freq - lowerHarmEdgeHz);
        maxLeftBins = gapHz * invBinWidth;
      }
      const upperOrder = floorOrder + 1;
      if (upperOrder >= 1 && upperOrder <= maxOrder) {
        const upperHarmEdgeHz = vibrato.harmonicProtLowHz[upperOrder];
        const gapHz = Math.max(binWidth * 0.8, upperHarmEdgeHz - freq);
        maxRightBins = gapHz * invBinWidth;
      }

      this.kernel.stampCandidate(
        interpBin,
        bwBins,
        demand,
        maxLeftBins,
        maxRightBins,
        bandLowHz,
        bandHighHz,
        maxAtten,
        coreWeight
      );
    }

    // 3. Convert bounded attenuation profile to target gain mask, strictly guarding harmonics & diffuse skirts
    const diffRatio = residual.diffuseRatio;
    const attSpan = 1.0 - minGainLin;

    targetMask[0] = 1.0;
    targetMask[numBins - 1] = 1.0;

    for (let k = 1; k < numBins - 1; k++) {
      let a = maxAtten[k];
      if (a <= 1e-6) {
        targetMask[k] = 1.0;
        continue;
      }
      // Harmonic protection shield strictly prevents attenuating primary harmonic cores
      const hp = harmProt[k];
      if (hp > 0.0) {
        a *= 1.0 - hp;
      }
      // Residual skirt guard: diffuse bins on the outer skirt of a notch keep natural breath energy
      const cw = coreWeight[k];
      const resGuard = residualPreserveNorm * diffRatio[k] * (1.0 - cw * 0.85);
      a *= Math.max(0.0, 1.0 - resGuard);

      if (a > 1.0) a = 1.0;
      const g = 1.0 - a * attSpan;
      targetMask[k] = g < minGainLin ? minGainLin : g > 1.0 ? 1.0 : g;
    }

    // 4. Temporal smoothing with fast release on pitch jumps / transients
    this.smoother.smooth(targetMask, minGainLin, attackMs, releaseMs, fastRelease);

    // 5. Update Mode C frame diagnostics
    this.computeMetrics(peaks.magnitude, bandLowHz, bandHighHz);
  }

  private computeMetrics(
    origMag: Float64Array,
    bandLowHz: number,
    bandHighHz: number
  ): void {
    const numBins = this.numBins;
    const mask = this.smoother.mask;
    const binWidth = this.binWidthHz;
    const kLow = Math.max(1, Math.floor(bandLowHz / binWidth));
    const kHigh = Math.min(numBins - 2, Math.ceil(bandHighHz / binWidth));

    let inBandBins = 0;
    let affectedBins = 0;
    let sumAttDb = 0.0;
    let maxAttDb = 0.0;
    let totalEnergy = 0.0;
    let removedEnergy = 0.0;

    for (let k = 1; k < numBins - 1; k++) {
      const m = origMag[k];
      const e = m * m;
      const g = mask[k];
      totalEnergy += e;
      if (g < 0.9999) {
        removedEnergy += e * Math.max(0.0, 1.0 - g * g);
      }

      if (k >= kLow && k <= kHigh) {
        inBandBins++;
        if (g < 0.98) {
          affectedBins++;
          const attDb = -20.0 * Math.log10(Math.max(1e-4, g));
          sumAttDb += attDb;
          if (attDb > maxAttDb) {
            maxAttDb = attDb;
          }
        }
      }
    }

    this.affectedBinsPct = inBandBins > 0 ? (affectedBins / inBandBins) * 100.0 : 0.0;
    this.meanAttenuationDb = affectedBins > 0 ? sumAttDb / affectedBins : 0.0;
    this.maxAttenuationDb = maxAttDb;
    this.estimatedRemovedEnergyRatio = totalEnergy > 1e-12 ? removedEnergy / totalEnergy : 0.0;
  }
}
