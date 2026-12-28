/**
 * HybridBCMask — Experimental Single-STFT Hybrid B/C Mask Blender (M2.3 Section 8).
 *
 * Combines Mode C2's dynamically protected selective mask `G_c[k]` with a conservatively
 * weighted contribution from an isolated Mode B mask `G_b[k]` within the SAME STFT pass:
 *
 *     G[k] = (1 - w[k]) * G_c[k] + w[k] * G_b[k]
 *
 * Strict methodological safeguards (Section 8.2):
 *  - NEVER treats absence of structured sub-harmonic lattice evidence as automatic evidence
 *    of aperiodic roughness (clean and breathy voices keep w[k] ≈ 0!).
 *  - Activates w[k] ONLY when there is explicit *excess* inter-harmonic tonal/aperiodic
 *    roughness energy above the diffuse noise floor (`energySubHarmonicity` and `shf`) that
 *    is NOT already explained by the structured F0/2–F0/3 lattice.
 *  - Gated by pitch confidence, voicing confidence, spectral resolvability, transient
 *    protection, primary harmonic protection (`harmProt[k]`), and diffuse breath ratio.
 *  - Strictly bounded: `G[k] in [minGain, 1.0]`, `G[0] = G[N/2] = 1.0`, zero hot-path
 *    allocations, completely isolated temporal state from Mode B and Mode C.
 */

import { HarmonicClassifier } from '../../analysis/HarmonicClassifier';
import { SpectralResolvability } from '../../analysis/roughness/SpectralResolvability';
import { SpectralPeakDetector } from '../../analysis/SpectralPeakDetector';
import { dbToLinear } from '../../engine/Diagnostics';
import { ResidualPreserver } from '../ResidualPreserver';
import { SpectralMask } from '../SpectralMask';

function smoothstep(edge0: number, edge1: number, x: number): number {
  if (edge1 <= edge0) return x >= edge1 ? 1.0 : 0.0;
  const t = (x - edge0) / (edge1 - edge0);
  if (t <= 0.0) return 0.0;
  if (t >= 1.0) return 1.0;
  return t * t * (3.0 - 2.0 * t);
}

export class HybridBCMask {
  public readonly fftSize: number;
  public readonly hopSize: number;
  public readonly numBins: number;
  public readonly sampleRate: number;
  public readonly binWidthHz: number;
  public readonly hopMs: number;

  // Dedicated isolated Mode B mask state (never shared with Mode B itself)
  public readonly isolatedMaskB: SpectralMask;
  public readonly mask: Float64Array;
  public readonly blendWeights: Float64Array;

  // Smoothed global scalar blend weight & diagnostics
  public smoothedGlobalWeight: number = 0.0;
  public unexplainedRoughness: number = 0.0;
  public meanBlendWeight: number = 0.0;
  public estimatedRemovedEnergyRatio: number = 0.0;
  public affectedBinsPct: number = 0.0;
  public meanAttenuationDb: number = 0.0;
  public maxAttenuationDb: number = 0.0;

  constructor(fftSize: number, hopSize: number, sampleRate: number) {
    this.fftSize = fftSize;
    this.hopSize = hopSize;
    this.numBins = (fftSize >>> 1) + 1;
    this.sampleRate = sampleRate;
    this.binWidthHz = sampleRate / fftSize;
    this.hopMs = (hopSize / Math.max(1.0, sampleRate)) * 1000.0;

    this.isolatedMaskB = new SpectralMask(fftSize, hopSize, sampleRate);
    this.mask = new Float64Array(this.numBins).fill(1.0);
    this.blendWeights = new Float64Array(this.numBins);
  }

  public reset(): void {
    this.isolatedMaskB.reset();
    this.mask.fill(1.0);
    this.blendWeights.fill(0.0);
    this.smoothedGlobalWeight = 0.0;
    this.unexplainedRoughness = 0.0;
    this.meanBlendWeight = 0.0;
    this.estimatedRemovedEnergyRatio = 0.0;
    this.affectedBinsPct = 0.0;
    this.meanAttenuationDb = 0.0;
    this.maxAttenuationDb = 0.0;
  }

  public compute(
    peaks: SpectralPeakDetector,
    classifier: HarmonicClassifier,
    residual: ResidualPreserver,
    resolvability: SpectralResolvability,
    maskC: Float64Array,
    harmProtC: Float64Array,
    f0: number,
    pitchConfidence: number,
    voicingConfidence: number,
    pitchStability: number,
    transientProbability: number,
    transientPreserveNorm: number,
    energySubHarmonicity: number,
    shf: number,
    latticeRoughnessConf: number,
    effectiveAlpha: number,
    maxAttenuationDb: number,
    residualPreserveNorm: number,
    harmonicTolNorm: number,
    resolvabilityGuardNorm: number,
    hybridMixCapNorm: number,
    bandLowHz: number,
    bandHighHz: number
  ): void {
    const numBins = this.numBins;
    const binWidth = this.binWidthHz;
    const safeMaxAttDb = Math.max(0.0, Math.min(36.0, maxAttenuationDb));
    const minGainLin = safeMaxAttDb > 1e-4 ? dbToLinear(-safeMaxAttDb) : 1.0;

    if (effectiveAlpha <= 1e-4 || safeMaxAttDb <= 1e-4 || f0 < 40.0 || voicingConfidence < 0.25) {
      this.isolatedMaskB.reset();
      this.blendWeights.fill(0.0);
      this.smoothedGlobalWeight *= 0.5;
      this.unexplainedRoughness = 0.0;
      this.meanBlendWeight = 0.0;
      for (let k = 0; k < numBins; k++) {
        this.mask[k] = maskC[k];
      }
      this.computeMetrics(peaks.magnitude, bandLowHz, bandHighHz);
      return;
    }

    // 1. Compute isolated Mode B mask inside the same STFT frame
    this.isolatedMaskB.compute(
      peaks,
      classifier,
      residual,
      f0,
      effectiveAlpha,
      residualPreserveNorm,
      harmonicTolNorm,
      bandLowHz,
      bandHighHz
    );

    // 2. Estimate positive *unexplained* aperiodic/mixed roughness (above diffuse noise floor)
    //    Key discipline: clean voice -> energySubHarmonicity ~ 0 -> unexplained = 0 -> w = 0!
    //    Pure lattice f0/2 or f0/3 -> latticeRoughnessConf ~ 0.9 -> unexplained ~ 0 -> Mode C leads!
    //    Mixed / jitter / aperiodic roughness -> energySubHarmonicity high while latticeConf modest -> w > 0!
    const pitchGate = smoothstep(0.45, 0.80, pitchConfidence);
    const voiceGate = smoothstep(0.42, 0.78, voicingConfidence);
    const stabGate = smoothstep(0.25, 0.70, pitchStability);
    const transGate = Math.max(
      0.0,
      1.0 - transientPreserveNorm * smoothstep(0.15, 0.55, transientProbability)
    );
    const resGate =
      (1.0 - resolvabilityGuardNorm) + resolvabilityGuardNorm * resolvability.overallResolvability;

    // Require BOTH positive non-harmonic spectral peak clutter (SHF) AND excess inter-harmonic
    // energy above the diffuse noise floor (energySubHarmonicity), so clean and breathy voices
    // remain strictly at 0.0, while suppressing blend when structured f0/2-f0/3 lattice explains it.
    const shfSupport = smoothstep(0.04, 0.14, shf);
    const energySupport = smoothstep(0.11, 0.26, energySubHarmonicity);
    const clutterSupport = shfSupport * energySupport;
    const unexplainedShare = Math.max(0.0, Math.min(1.0, 1.0 - 1.12 * latticeRoughnessConf));
    const unexplained = clutterSupport * unexplainedShare;
    this.unexplainedRoughness = unexplained;

    const rawMixEvidence = smoothstep(0.15, 0.65, unexplained);
    const maxCap = Math.max(0.0, Math.min(0.65, hybridMixCapNorm));
    const targetGlobalW =
      maxCap * rawMixEvidence * pitchGate * voiceGate * stabGate * transGate * resGate;

    // Asymmetric temporal smoothing for global blend weight (~40 ms attack, ~25 ms release)
    const wCoeff =
      targetGlobalW > this.smoothedGlobalWeight
        ? 1.0 - Math.exp(-this.hopMs / 42.0)
        : 1.0 - Math.exp(-this.hopMs / 24.0);
    this.smoothedGlobalWeight += wCoeff * (targetGlobalW - this.smoothedGlobalWeight);
    if (this.smoothedGlobalWeight < 1e-4) this.smoothedGlobalWeight = 0.0;

    // 3. Convex per-bin blend: G[k] = (1 - w[k]) * G_c[k] + w[k] * G_b[k]
    const maskB = this.isolatedMaskB.mask;
    const diffRatio = residual.diffuseRatio;
    const outMask = this.mask;
    const wArr = this.blendWeights;

    const kLow = Math.max(1, Math.floor(bandLowHz / binWidth));
    const kHigh = Math.min(numBins - 2, Math.ceil(bandHighHz / binWidth));
    const gW = this.smoothedGlobalWeight;

    outMask[0] = 1.0;
    outMask[numBins - 1] = 1.0;
    wArr[0] = 0.0;
    wArr[numBins - 1] = 0.0;

    let sumW = 0.0;
    let inBandCount = 0;

    for (let k = 1; k < numBins - 1; k++) {
      const gc = maskC[k];
      if (gW <= 1e-4 || k < kLow || k > kHigh) {
        wArr[k] = 0.0;
        outMask[k] = gc;
        continue;
      }

      inBandCount++;
      // Protect primary harmonics & diffuse breath noise strictly from Mode B bleed
      const hp = harmProtC[k];
      const breathGuard = 1.0 - residualPreserveNorm * diffRatio[k];
      const wk = gW * (1.0 - hp) * Math.max(0.0, breathGuard);
      wArr[k] = wk;
      sumW += wk;

      // Clamp Mode B contribution to the same maxAttenuationDb floor so Hybrid BC respects bounds
      const gbRaw = maskB[k];
      const gb = gbRaw < minGainLin ? minGainLin : gbRaw > 1.0 ? 1.0 : gbRaw;

      let g = (1.0 - wk) * gc + wk * gb;
      if (!Number.isFinite(g)) g = 1.0;
      if (g < minGainLin) g = minGainLin;
      if (g > 1.0) g = 1.0;
      outMask[k] = g;
    }

    this.meanBlendWeight = inBandCount > 0 ? sumW / inBandCount : 0.0;
    this.computeMetrics(peaks.magnitude, bandLowHz, bandHighHz);
  }

  private computeMetrics(
    origMag: Float64Array,
    bandLowHz: number,
    bandHighHz: number
  ): void {
    const numBins = this.numBins;
    const mask = this.mask;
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
          if (attDb > maxAttDb) maxAttDb = attDb;
        }
      }
    }

    this.affectedBinsPct = inBandBins > 0 ? (affectedBins / inBandBins) * 100.0 : 0.0;
    this.meanAttenuationDb = affectedBins > 0 ? sumAttDb / affectedBins : 0.0;
    this.maxAttenuationDb = maxAttDb;
    this.estimatedRemovedEnergyRatio = totalEnergy > 1e-12 ? removedEnergy / totalEnergy : 0.0;
  }
}
