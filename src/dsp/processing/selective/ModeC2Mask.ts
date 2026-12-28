/**
 * ModeC2Mask — Opt-in Experimental Mode C2: Dynamic Harmonic Protection & Low-Register
 * Resolvability Guard (M2.3 Sections 5.1 & 6.1).
 *
 * Strictly isolated from Mode C (`SelectiveSpectralMask`) and Mode B (`SpectralMask`) so
 * Modes A, B, and M2.2 Mode C remain 100% bit-identical.
 *
 * Key mechanisms investigated in C2:
 *  1. Post-smoother dynamic harmonic protection: enforces rapid, click-free release and a
 *     smooth harmonic protection floor on the *final* temporally smoothed mask whenever
 *     rapid F0 jumps, glissandos, or wide vibrato move a legitimate harmonic onto a bin
 *     previously occupied by a sub-harmonic notch.
 *  2. Accelerated obsolete-notch release: bins where the instantaneous target returned to
 *     unity while pitch is moving release at `obsoleteRelMs` (~8-14 ms) instead of lingering.
 *  3. Confidence-dependent peak approval hysteresis: reduces frame-to-frame binary flicker
 *     (musical noise) and suppresses false approvals during rapid glissandos.
 *  4. Adaptive post-unvoiced recovery & onset/offset envelope protection: smoothly ramps
 *     notch depth after unvoiced pauses and during vocal attacks/releases.
 *  5. Low-register Spectral Resolvability scaling: conservatively scales back evidence
 *     when `f0/2` or `f0/3` spacing falls below STFT main-lobe resolution.
 *
 * Strictly zero hot-path allocations; exposes detailed dynamic protection instrumentation.
 */

import { HarmonicClassifier } from '../../analysis/HarmonicClassifier';
import { RoughnessEvidence } from '../../analysis/roughness/RoughnessEvidence';
import { SpectralResolvability } from '../../analysis/roughness/SpectralResolvability';
import { LATTICE_F0_2, LATTICE_F0_3, SubHarmonicLattice } from '../../analysis/roughness/SubHarmonicLattice';
import { VibratoProtection } from '../../analysis/roughness/VibratoProtection';
import { MAX_SPECTRAL_PEAKS, SpectralPeakDetector } from '../../analysis/SpectralPeakDetector';
import { dbToLinear } from '../../engine/Diagnostics';
import { ResidualPreserver } from '../ResidualPreserver';
import { LocalAttenuationKernel } from './LocalAttenuationKernel';

function smoothstep(edge0: number, edge1: number, x: number): number {
  if (edge1 <= edge0) return x >= edge1 ? 1.0 : 0.0;
  const t = (x - edge0) / (edge1 - edge0);
  if (t <= 0.0) return 0.0;
  if (t >= 1.0) return 1.0;
  return t * t * (3.0 - 2.0 * t);
}

const HYST_SLOTS = 64;

export class ModeC2Mask {
  public readonly fftSize: number;
  public readonly hopSize: number;
  public readonly numBins: number;
  public readonly sampleRate: number;
  public readonly binWidthHz: number;
  public readonly hopMs: number;

  public readonly kernel: LocalAttenuationKernel;
  public readonly mask: Float64Array;

  // Pre-allocated work buffers
  private readonly maxAtten: Float64Array;
  private readonly coreWeight: Float64Array;
  public readonly harmProt: Float64Array;
  private readonly targetMask: Float64Array;
  private readonly notchAgeFrames: Int32Array;

  // Hysteresis state (tracks normalized frequencies previously approved to prevent flicker)
  private readonly hystActive: Uint8Array;
  private readonly hystNormFreq: Float64Array;
  private readonly hystAge: Int32Array;
  private readonly hystSeen: Uint8Array;

  // Temporal voicing / pitch / RMS envelope state
  private prevF0: number = 0.0;
  private unvoicedStreak: number = 0;
  private postPauseFrames: number = 0;
  private prevRmsDb: number = -96.0;
  private onsetGuardEnv: number = 0.0;

  // Standard Mode C compatible frame metrics
  public estimatedRemovedEnergyRatio: number = 0.0;
  public affectedBinsPct: number = 0.0;
  public meanAttenuationDb: number = 0.0;
  public maxAttenuationDb: number = 0.0;
  public approvedCount: number = 0;
  public rejectedCount: number = 0;
  public readonly peakApproved: Uint8Array;
  public readonly peakCombinedEff: Float64Array;

  // M2.3 Section 5.1 Dynamic Harmonic Protection instrumentation
  public harmonicCollisionBins: number = 0;
  public maxHarmonicResidualAttenDb: number = 0.0;
  public meanHarmonicResidualAttenDb: number = 0.0;
  public obsoleteNotchBins: number = 0;
  public maxObsoleteNotchAgeFrames: number = 0;
  public onsetProtectionLevel: number = 0.0;
  public postPauseRecoveryFactor: number = 1.0;
  public glissandoSlewSemiPerSec: number = 0.0;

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
    this.hopMs = (hopSize / Math.max(1.0, sampleRate)) * 1000.0;

    this.kernel = new LocalAttenuationKernel(fftSize, sampleRate, windowMainLobeBins);
    this.mask = new Float64Array(this.numBins).fill(1.0);
    this.maxAtten = new Float64Array(this.numBins);
    this.coreWeight = new Float64Array(this.numBins);
    this.harmProt = new Float64Array(this.numBins);
    this.targetMask = new Float64Array(this.numBins).fill(1.0);
    this.notchAgeFrames = new Int32Array(this.numBins);

    this.hystActive = new Uint8Array(HYST_SLOTS);
    this.hystNormFreq = new Float64Array(HYST_SLOTS);
    this.hystAge = new Int32Array(HYST_SLOTS);
    this.hystSeen = new Uint8Array(HYST_SLOTS);

    this.peakApproved = new Uint8Array(MAX_SPECTRAL_PEAKS);
    this.peakCombinedEff = new Float64Array(MAX_SPECTRAL_PEAKS);
  }

  public reset(): void {
    this.mask.fill(1.0);
    this.maxAtten.fill(0.0);
    this.coreWeight.fill(0.0);
    this.harmProt.fill(0.0);
    this.targetMask.fill(1.0);
    this.notchAgeFrames.fill(0);
    this.hystActive.fill(0);
    this.hystNormFreq.fill(0.0);
    this.hystAge.fill(0);
    this.hystSeen.fill(0);
    this.peakApproved.fill(0);
    this.peakCombinedEff.fill(0.0);

    this.prevF0 = 0.0;
    this.unvoicedStreak = 0;
    this.postPauseFrames = 0;
    this.prevRmsDb = -96.0;
    this.onsetGuardEnv = 0.0;

    this.estimatedRemovedEnergyRatio = 0.0;
    this.affectedBinsPct = 0.0;
    this.meanAttenuationDb = 0.0;
    this.maxAttenuationDb = 0.0;
    this.approvedCount = 0;
    this.rejectedCount = 0;

    this.harmonicCollisionBins = 0;
    this.maxHarmonicResidualAttenDb = 0.0;
    this.meanHarmonicResidualAttenDb = 0.0;
    this.obsoleteNotchBins = 0;
    this.maxObsoleteNotchAgeFrames = 0;
    this.onsetProtectionLevel = 0.0;
    this.postPauseRecoveryFactor = 1.0;
    this.glissandoSlewSemiPerSec = 0.0;
  }

  private clearHysteresis(): void {
    this.hystActive.fill(0);
    this.hystAge.fill(0);
  }

  private wasPreviouslyApproved(normFreq: number): boolean {
    for (let s = 0; s < HYST_SLOTS; s++) {
      if (this.hystActive[s] !== 0 && Math.abs(this.hystNormFreq[s] - normFreq) <= 0.065) {
        this.hystSeen[s] = 1;
        this.hystNormFreq[s] = 0.7 * normFreq + 0.3 * this.hystNormFreq[s];
        this.hystAge[s]++;
        return this.hystAge[s] >= 2;
      }
    }
    return false;
  }

  private registerApproved(normFreq: number): void {
    for (let s = 0; s < HYST_SLOTS; s++) {
      if (this.hystActive[s] !== 0 && Math.abs(this.hystNormFreq[s] - normFreq) <= 0.065) {
        this.hystSeen[s] = 1;
        this.hystNormFreq[s] = 0.7 * normFreq + 0.3 * this.hystNormFreq[s];
        return;
      }
    }
    for (let s = 0; s < HYST_SLOTS; s++) {
      if (this.hystActive[s] === 0) {
        this.hystActive[s] = 1;
        this.hystSeen[s] = 1;
        this.hystNormFreq[s] = normFreq;
        this.hystAge[s] = 1;
        return;
      }
    }
  }

  public compute(
    peaks: SpectralPeakDetector,
    classifier: HarmonicClassifier,
    residual: ResidualPreserver,
    lattice: SubHarmonicLattice,
    vibrato: VibratoProtection,
    evidence: RoughnessEvidence,
    resolvability: SpectralResolvability,
    f0: number,
    pitchConfidence: number,
    voicingConfidence: number,
    frameRmsDb: number,
    effectiveAlpha: number,
    maxAttenuationDb: number,
    residualPreserveNorm: number,
    transientPreserveNorm: number,
    resolvabilityGuardNorm: number,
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

    // 1. Track onset/offset RMS envelope & unvoiced pause recovery
    const dRmsDb = frameRmsDb - this.prevRmsDb;
    this.prevRmsDb = frameRmsDb;
    // Detect abrupt/soft note attacks (dRmsDb > 3.5 dB/hop) or note offsets (dRmsDb < -5 dB/hop)
    const attackSpike = smoothstep(3.0, 12.0, dRmsDb);
    const offsetDrop = smoothstep(4.5, 14.0, -dRmsDb);
    const rawOnsetGuard = Math.max(attackSpike, offsetDrop * 0.75) * transientPreserveNorm;
    const guardDecay = Math.exp(-this.hopMs / 22.0);
    this.onsetGuardEnv = Math.max(rawOnsetGuard, this.onsetGuardEnv * guardDecay);
    this.onsetProtectionLevel = this.onsetGuardEnv;

    const isVoicedNow = Number.isFinite(f0) && f0 >= 40.0 && voicingConfidence >= 0.25;
    let pitchJumpNow = false;
    let pitchShifting = false;
    let semiDelta = 0.0;

    if (!isVoicedNow) {
      this.unvoicedStreak++;
      if (this.unvoicedStreak >= 2) {
        this.clearHysteresis();
        this.postPauseFrames = 0;
        this.prevF0 = 0.0;
      }
    } else {
      if (this.unvoicedStreak >= 2) {
        // Recovering after an unvoiced pause: start gentle ramp-in (~3 hops)
        this.postPauseFrames = 1;
      } else if (this.postPauseFrames > 0 && this.postPauseFrames < 4) {
        this.postPauseFrames++;
      }
      this.unvoicedStreak = 0;

      if (this.prevF0 > 0.0) {
        semiDelta = Math.abs(12.0 * Math.log2(f0 / this.prevF0));
        this.glissandoSlewSemiPerSec = semiDelta / Math.max(1e-4, this.hopMs * 0.001);
        if (semiDelta > 1.5) {
          pitchJumpNow = true;
          this.clearHysteresis();
        }
        if (semiDelta > 0.35 || this.glissandoSlewSemiPerSec > 5.0) {
          pitchShifting = true;
        }
      } else {
        this.glissandoSlewSemiPerSec = 0.0;
      }
      this.prevF0 = f0;
    }

    // Smooth post-pause ramp factor: 0.25 -> 0.55 -> 0.82 -> 1.0 over 3-4 hops
    const postPauseFactor =
      this.postPauseFrames === 0
        ? 1.0
        : this.postPauseFrames === 1
          ? 0.25
          : this.postPauseFrames === 2
            ? 0.58
            : this.postPauseFrames === 3
              ? 0.85
              : 1.0;
    this.postPauseRecoveryFactor = postPauseFactor;

    const harmProt = this.harmProt;
    harmProt.fill(0.0);

    // 2. Always build current-frame dynamic harmonic protection shield when voiced
    //    (needed BOTH for targetMask and for post-smoother harmonic collision protection!)
    const maxOrder = isVoicedNow ? vibrato.numProtectedHarmonics : 0;
    if (isVoicedNow && maxOrder > 0) {
      // Slightly widen harmonic protection during fast glissando/jump so moving harmonics stay clean
      const slewBoost = 1.0 + 0.22 * smoothstep(6.0, 28.0, this.glissandoSlewSemiPerSec);
      for (let m = 1; m <= maxOrder; m++) {
        const centerHz = vibrato.harmonicCenterHz[m];
        if (centerHz > bandHighHz * 1.15) {
          break;
        }
        const halfHz = Math.min(0.26 * f0, vibrato.harmonicProtHalfHz[m] * slewBoost);
        const coreHz = halfHz * 0.65;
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
    }

    // 3. Apply confidence-dependent hysteresis, glissando guard, onset guard & low-register resolvability
    const peakCount = peaks.count;
    this.hystSeen.fill(0);
    const baseThresh = evidence.approvalThreshold;
    // Raise approval threshold slightly during fast non-periodic glissando to suppress false positives
    const glissFactor =
      vibrato.vibratoStrength < 0.35
        ? smoothstep(8.0, 32.0, this.glissandoSlewSemiPerSec)
        : 0.0;
    const entryThresh = Math.min(0.82, baseThresh + 0.14 * glissFactor);
    const sustainThresh = Math.max(0.14, baseThresh - 0.07 * pitchConfidence);
    const envScale = postPauseFactor * Math.max(0.15, 1.0 - 0.85 * this.onsetGuardEnv);

    let apprCnt = 0;
    let rejCnt = 0;

    for (let i = 0; i < peakCount; i++) {
      this.peakApproved[i] = 0;
      this.peakCombinedEff[i] = 0.0;
      if (evidence.peakIsCandidate[i] === 0) {
        continue;
      }
      const lType = lattice.peakLatticeType[i];
      const resScale = resolvability.getSlotProtectionScale(
        lType === LATTICE_F0_2 ? 1 : lType === LATTICE_F0_3 ? 2 : 0,
        resolvabilityGuardNorm
      );
      const effEv = evidence.evCombined[i] * resScale * envScale;
      this.peakCombinedEff[i] = effEv;

      const normFreq = isVoicedNow ? peaks.peakFreq[i] / f0 : 0.0;
      const wasAppr = isVoicedNow && this.wasPreviouslyApproved(normFreq);
      const thresh = wasAppr ? sustainThresh : entryThresh;

      if (effEv >= thresh && !pitchJumpNow) {
        this.peakApproved[i] = 1;
        this.registerApproved(normFreq);
        apprCnt++;
      } else {
        rejCnt++;
      }
    }

    // Expire unseen hysteresis slots
    for (let s = 0; s < HYST_SLOTS; s++) {
      if (this.hystActive[s] !== 0 && this.hystSeen[s] === 0) {
        this.hystActive[s] = 0;
        this.hystAge[s] = 0;
      }
    }

    this.approvedCount = apprCnt;
    this.rejectedCount = rejCnt;

    // 4. Build instantaneous targetMask
    const targetMask = this.targetMask;
    const maxAtten = this.maxAtten;
    const coreWeight = this.coreWeight;

    if (effectiveAlpha <= 1e-4 || safeMaxAttDb <= 1e-4 || !isVoicedNow || apprCnt === 0) {
      targetMask.fill(1.0);
    } else {
      maxAtten.fill(0.0);
      coreWeight.fill(0.0);
      const invBinWidth = 1.0 / binWidth;

      for (let i = 0; i < peakCount; i++) {
        if (this.peakApproved[i] === 0) {
          continue;
        }
        const freq = peaks.peakFreq[i];
        const interpBin = peaks.peakInterpBin[i];
        const bwBins = peaks.peakBandwidthBins[i];
        const effEv = this.peakCombinedEff[i];
        const excess = smoothstep(baseThresh * 0.92, Math.min(0.96, baseThresh + 0.22), effEv);
        const strength = (0.25 + 0.75 * excess) * envScale;
        const demand = Math.max(0.0, Math.min(1.0, effectiveAlpha * strength));
        if (demand <= 1e-5) {
          continue;
        }

        const floorOrder = Math.floor(freq / f0);
        let maxLeftBins = 8.0;
        let maxRightBins = 8.0;
        if (floorOrder >= 1 && floorOrder <= maxOrder) {
          const lowerHarmEdgeHz = vibrato.harmonicProtHighHz[floorOrder];
          maxLeftBins = Math.max(binWidth * 0.8, freq - lowerHarmEdgeHz) * invBinWidth;
        }
        const upperOrder = floorOrder + 1;
        if (upperOrder >= 1 && upperOrder <= maxOrder) {
          const upperHarmEdgeHz = vibrato.harmonicProtLowHz[upperOrder];
          maxRightBins = Math.max(binWidth * 0.8, upperHarmEdgeHz - freq) * invBinWidth;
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
        const hp = harmProt[k];
        if (hp > 0.0) {
          a *= 1.0 - hp;
        }
        const cw = coreWeight[k];
        const resGuard = residualPreserveNorm * diffRatio[k] * (1.0 - cw * 0.85);
        a *= Math.max(0.0, 1.0 - resGuard);
        if (a > 1.0) a = 1.0;
        const g = 1.0 - a * attSpan;
        targetMask[k] = g < minGainLin ? minGainLin : g > 1.0 ? 1.0 : g;
      }
    }

    // 5. Dynamic temporal smoothing with:
    //    (a) normal asymmetric attack/release for stationary bins,
    //    (b) accelerated release for obsolete notches during pitch shifts/jumps,
    //    (c) post-smoother harmonic-collision protection so new harmonics are NEVER
    //        attenuated by stale notches left behind from a previous F0!
    const mask = this.mask;
    const notchAge = this.notchAgeFrames;
    const safeMin = Math.max(0.01, Math.min(1.0, minGainLin));
    const effAttMs = Math.max(8.0, Math.min(120.0, attackMs * 0.65));
    const effFastRel = fastRelease || pitchJumpNow || !isVoicedNow;
    const effRelMs = effFastRel
      ? Math.max(5.0, Math.min(14.0, releaseMs * 0.10))
      : Math.max(14.0, Math.min(160.0, releaseMs * 0.32));
    const obsoleteRelMs = Math.max(4.5, Math.min(12.0, releaseMs * 0.09));
    // Harmonic collision release (~3.2 ms -> smooth click-free WOLA recovery in 1 hop)
    const collisionRelMs = 3.2;

    const attCoeff = 1.0 - Math.exp(-this.hopMs / effAttMs);
    const relCoeff = 1.0 - Math.exp(-this.hopMs / effRelMs);
    const obsCoeff = 1.0 - Math.exp(-this.hopMs / obsoleteRelMs);
    const colCoeff = 1.0 - Math.exp(-this.hopMs / collisionRelMs);
    const harmFloorTrust = isVoicedNow ? smoothstep(0.35, 0.72, pitchConfidence) : 0.0;

    let collisionBins = 0;
    let maxHarmResAttDb = 0.0;
    let sumHarmResAttDb = 0.0;
    let harmCoreCount = 0;
    let obsBins = 0;
    let maxObsAge = 0;

    mask[0] = 1.0;
    mask[numBins - 1] = 1.0;

    for (let k = 1; k < numBins - 1; k++) {
      let target = targetMask[k];
      if (!Number.isFinite(target)) target = 1.0;
      if (target < safeMin) target = safeMin;
      if (target > 1.0) target = 1.0;

      const prev = mask[k];
      const hp = harmProt[k];
      const isObsolete = target >= 0.995 && prev < 0.985;

      let coeff: number;
      if (target < prev) {
        coeff = attCoeff;
      } else if (hp > 0.25 && prev < 0.985) {
        // Active harmonic has arrived on a previously notched bin!
        coeff = colCoeff;
        collisionBins++;
      } else if (isObsolete && (pitchShifting || pitchJumpNow || effFastRel)) {
        coeff = obsCoeff;
      } else {
        coeff = relCoeff;
      }

      let next = prev + coeff * (target - prev);

      // Post-smoother harmonic protection floor: prevents stale temporal tail from dipping
      // legitimate harmonic cores even during instantaneous step jumps in F0.
      if (hp > 0.0 && harmFloorTrust > 0.0) {
        // At hp = 1.0 and high confidence, minimum allowed gain is smoothly raised toward 1.0
        const minHarmGain = 1.0 - (1.0 - safeMin) * (1.0 - hp * harmFloorTrust);
        if (next < minHarmGain) {
          // Blend smoothly rather than discontinuous snap (0.88 per hop ~ -18 dB residual error/hop)
          next = next + 0.88 * (minHarmGain - next);
        }
      }

      if (!Number.isFinite(next)) next = 1.0;
      if (next < safeMin) next = safeMin;
      if (next > 0.9998 && target >= 0.9999) next = 1.0;
      if (next > 1.0) next = 1.0;
      mask[k] = next;

      // Instrumentation tracking
      if (isObsolete && next < 0.985) {
        notchAge[k]++;
        obsBins++;
        if (notchAge[k] > maxObsAge) maxObsAge = notchAge[k];
      } else {
        notchAge[k] = 0;
      }

      if (hp > 0.85) {
        harmCoreCount++;
        const resAttDb = next < 0.9999 ? -20.0 * Math.log10(Math.max(1e-4, next)) : 0.0;
        sumHarmResAttDb += resAttDb;
        if (resAttDb > maxHarmResAttDb) maxHarmResAttDb = resAttDb;
      }
    }

    this.harmonicCollisionBins = collisionBins;
    this.maxHarmonicResidualAttenDb = maxHarmResAttDb;
    this.meanHarmonicResidualAttenDb = harmCoreCount > 0 ? sumHarmResAttDb / harmCoreCount : 0.0;
    this.obsoleteNotchBins = obsBins;
    this.maxObsoleteNotchAgeFrames = maxObsAge;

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
