/**
 * VibratoProtection — Dynamic harmonic-order-scaled vibrato & modulation protector
 * for Mode C Selective Sub-Harmonic Attenuation (M2.2 Section 11).
 *
 * Estimates instantaneous F0 excursion rate, vibrato depth (cents), and modulation rate
 * from a short causal F0 history (zero lookahead). Expands harmonic protection zones
 * proportionally to harmonic order `m` (reflecting FM bandwidth `Delta_f(m) ~ m * f0 * beta + f_vib`)
 * and scores candidate peaks near harmonics for FM/AM sideband likelihood.
 *
 * Strictly zero hot-path allocations.
 */

import {
  HarmonicClassifier,
  MAX_HARMONIC_ORDERS,
  PEAK_CLASS_HARMONIC,
} from '../HarmonicClassifier';
import { MAX_SPECTRAL_PEAKS, SpectralPeakDetector } from '../SpectralPeakDetector';

const VIBRATO_HIST_LEN = 20;
const UNVOICED_RESET_FRAMES = 4;

export class VibratoProtection {
  public readonly fftSize: number;
  public readonly hopSize: number;
  public readonly sampleRate: number;
  public readonly binWidthHz: number;
  public readonly hopSec: number;

  // Causal circular F0 history
  private readonly f0Hist: Float64Array;
  private histPos: number = 0;
  private histCount: number = 0;
  private prevF0: number = 0.0;
  private unvoicedFrames: number = 0;

  // Estimated vibrato / modulation descriptors
  public vibratoDepthCents: number = 0.0;
  public vibratoRateHz: number = 0.0;
  public f0RateSemiPerSec: number = 0.0;
  public vibratoStrength: number = 0.0;
  public protectionLevel: number = 0.0;
  public isPitchJump: boolean = false;

  // Dynamic per-harmonic protection zones (1-indexed: order m in 1..numProtectedHarmonics)
  public numProtectedHarmonics: number = 0;
  public readonly harmonicCenterHz: Float64Array;
  public readonly harmonicProtHalfHz: Float64Array;
  public readonly harmonicProtLowHz: Float64Array;
  public readonly harmonicProtHighHz: Float64Array;

  // Per-peak modulation sideband score & discrimination factor [0..1]
  // peakModulationDiscrimination = 1.0 (not vibrato sideband) .. 0.0 (strong vibrato sideband)
  public readonly peakModulationScore: Float64Array;
  public readonly peakModulationDiscrimination: Float64Array;

  constructor(fftSize: number, hopSize: number, sampleRate: number) {
    this.fftSize = fftSize;
    this.hopSize = hopSize;
    this.sampleRate = sampleRate;
    this.binWidthHz = sampleRate / fftSize;
    this.hopSec = hopSize / Math.max(1.0, sampleRate);

    this.f0Hist = new Float64Array(VIBRATO_HIST_LEN);
    this.harmonicCenterHz = new Float64Array(MAX_HARMONIC_ORDERS + 1);
    this.harmonicProtHalfHz = new Float64Array(MAX_HARMONIC_ORDERS + 1);
    this.harmonicProtLowHz = new Float64Array(MAX_HARMONIC_ORDERS + 1);
    this.harmonicProtHighHz = new Float64Array(MAX_HARMONIC_ORDERS + 1);

    this.peakModulationScore = new Float64Array(MAX_SPECTRAL_PEAKS);
    this.peakModulationDiscrimination = new Float64Array(MAX_SPECTRAL_PEAKS).fill(1.0);
  }

  public reset(): void {
    this.f0Hist.fill(0.0);
    this.histPos = 0;
    this.histCount = 0;
    this.prevF0 = 0.0;
    this.unvoicedFrames = 0;
    this.vibratoDepthCents = 0.0;
    this.vibratoRateHz = 0.0;
    this.f0RateSemiPerSec = 0.0;
    this.vibratoStrength = 0.0;
    this.protectionLevel = 0.0;
    this.isPitchJump = false;
    this.numProtectedHarmonics = 0;
    this.harmonicCenterHz.fill(0.0);
    this.harmonicProtHalfHz.fill(0.0);
    this.harmonicProtLowHz.fill(0.0);
    this.harmonicProtHighHz.fill(0.0);
    this.peakModulationScore.fill(0.0);
    this.peakModulationDiscrimination.fill(1.0);
  }

  public analyze(
    peaks: SpectralPeakDetector,
    classifier: HarmonicClassifier,
    f0: number,
    voicingConfidence: number,
    vibratoProtectNorm: number,
    harmonicTolNorm: number,
    bandHighHz: number,
    peakLatticeF02: Float64Array,
    peakLatticeF03: Float64Array
  ): void {
    const count = peaks.count;
    for (let i = 0; i < count; i++) {
      this.peakModulationScore[i] = 0.0;
      this.peakModulationDiscrimination[i] = 1.0;
    }
    this.isPitchJump = false;
    this.numProtectedHarmonics = 0;

    if (!Number.isFinite(f0) || f0 < 40.0 || voicingConfidence < 0.25) {
      this.unvoicedFrames++;
      if (this.unvoicedFrames >= UNVOICED_RESET_FRAMES) {
        this.f0Hist.fill(0.0);
        this.histPos = 0;
        this.histCount = 0;
        this.prevF0 = 0.0;
        this.vibratoDepthCents = 0.0;
        this.vibratoRateHz = 0.0;
        this.f0RateSemiPerSec = 0.0;
        this.vibratoStrength = 0.0;
        this.protectionLevel = 0.0;
      } else {
        this.vibratoStrength *= 0.7;
        this.protectionLevel *= 0.7;
      }
      return;
    }

    this.unvoicedFrames = 0;

    // Detect abrupt pitch jumps (> 1.8 semitones between frames)
    let instSemiPerSec = 0.0;
    if (this.prevF0 > 0.0) {
      const semiDelta = Math.abs(12.0 * Math.log2(f0 / this.prevF0));
      instSemiPerSec = semiDelta / Math.max(1e-4, this.hopSec);
      if (semiDelta > 1.8) {
        this.isPitchJump = true;
        this.f0Hist.fill(0.0);
        this.histPos = 0;
        this.histCount = 0;
      }
    }
    this.prevF0 = f0;
    this.f0RateSemiPerSec = instSemiPerSec;

    // Push F0 into causal circular history
    this.f0Hist[this.histPos] = f0;
    this.histPos = (this.histPos + 1) % VIBRATO_HIST_LEN;
    if (this.histCount < VIBRATO_HIST_LEN) {
      this.histCount++;
    }

    // Estimate vibrato depth (cents) & oscillation rate (Hz) over causal history window
    let depthCents = 0.0;
    let rateHz = 0.0;

    if (this.histCount >= 5) {
      let meanLog = 0.0;
      for (let i = 0; i < this.histCount; i++) {
        const idx = (this.histPos - 1 - i + VIBRATO_HIST_LEN) % VIBRATO_HIST_LEN;
        meanLog += Math.log2(this.f0Hist[idx]);
      }
      meanLog /= this.histCount;

      let varCents = 0.0;
      let zeroCrossings = 0;
      let prevSign = 0;
      // Traverse chronologically from oldest to newest
      for (let i = this.histCount - 1; i >= 0; i--) {
        const idx = (this.histPos - 1 - i + VIBRATO_HIST_LEN) % VIBRATO_HIST_LEN;
        const devCents = 1200.0 * (Math.log2(this.f0Hist[idx]) - meanLog);
        varCents += devCents * devCents;
        const sign = devCents > 3.0 ? 1 : devCents < -3.0 ? -1 : 0;
        if (sign !== 0) {
          if (prevSign !== 0 && sign !== prevSign) {
            zeroCrossings++;
          }
          prevSign = sign;
        }
      }

      const stdCents = Math.sqrt(varCents / this.histCount);
      // Sinusoidal peak excursion = sqrt(2) * std
      depthCents = Math.min(250.0, stdCents * Math.SQRT2);

      const windowDurSec = (this.histCount - 1) * this.hopSec;
      if (windowDurSec > 0.02 && zeroCrossings > 0) {
        rateHz = Math.min(16.0, zeroCrossings / (2.0 * windowDurSec));
      }
    }

    this.vibratoDepthCents = depthCents;
    this.vibratoRateHz = rateHz;

    // Coherent vibrato likelihood [0..1]
    const depthFactor = Math.min(1.0, Math.max(0.0, (depthCents - 10.0) / 55.0));
    // Vocal vibrato rate typically 3.0..9.5 Hz; also catch early ramp-in via instSemiPerSec
    let rateFactor = 0.0;
    if (rateHz >= 2.2 && rateHz <= 11.5) {
      if (rateHz >= 3.2 && rateHz <= 8.8) {
        rateFactor = 1.0;
      } else if (rateHz < 3.2) {
        rateFactor = (rateHz - 2.2) / 1.0;
      } else {
        rateFactor = Math.max(0.0, 1.0 - (rateHz - 8.8) / 2.7);
      }
    }
    // Instantaneous pitch modulation (catches fast vibrato/FM even before a full cycle completes)
    const glideFactor = Math.min(1.0, Math.max(0.0, (instSemiPerSec - 2.5) / 14.0));
    const rawVibStrength = Math.max(depthFactor * (0.35 + 0.65 * rateFactor), glideFactor * 0.75);
    this.vibratoStrength = 0.65 * rawVibStrength + 0.35 * this.vibratoStrength;
    this.protectionLevel = Math.min(1.0, this.vibratoStrength * vibratoProtectNorm);

    // Build harmonic-order-scaled protection bands
    const maxOrder = Math.min(classifier.numHarmonicRegions, MAX_HARMONIC_ORDERS);
    this.numProtectedHarmonics = maxOrder;

    // Base main-lobe width (same discipline as Mode B core, never touching F0/3 when static)
    const baseHalfHz = Math.max(
      this.binWidthHz * (1.25 + 0.45 * harmonicTolNorm),
      f0 * (0.045 + 0.045 * harmonicTolNorm)
    );
    // Fractional peak deviation corresponding to current vibrato depth
    const effectiveCents = Math.min(180.0, depthCents) * (0.45 + 0.55 * this.vibratoStrength);
    const fracDev = Math.pow(2.0, effectiveCents / 1200.0) - 1.0;
    // Extra glide widening for instantaneous F0 movement across one analysis window
    const winDurSec = this.fftSize / Math.max(1.0, this.sampleRate);
    const instGlideFrac = Math.min(0.04, (instSemiPerSec * winDurSec * 0.5) * 0.05946);
    const modSidebandHz =
      this.vibratoStrength > 0.2 ? Math.min(14.0, Math.max(4.5, rateHz * 1.45)) * this.vibratoStrength : 0.0;

    for (let m = 1; m <= maxOrder; m++) {
      const pIdx = classifier.regionHarmonicPeakIdx[m];
      const center = pIdx >= 0 ? peaks.peakFreq[pIdx] : m * f0;
      this.harmonicCenterHz[m] = center;

      // FM bandwidth scales linearly with harmonic order m:
      // Delta_f(m) ~ base + vibratoProtect * (m * f0 * (fracDev + instGlideFrac) + modSidebandHz)
      const dynamicExtra =
        vibratoProtectNorm * (m * f0 * (fracDev * 0.95 + instGlideFrac) + modSidebandHz * (1.0 + 0.08 * (m - 1)));

      // Strict cap so sub-harmonics at +/- 0.333*f0 and +/- 0.5*f0 remain accessible even under
      // simultaneous rough + vibrato singing, while protecting the harmonic core and FM shoulders.
      const maxCapFraction =
        this.protectionLevel > 0.35 && m >= 4
          ? Math.min(0.255, 0.19 + 0.065 * this.protectionLevel)
          : Math.min(0.23, 0.18 + 0.05 * this.protectionLevel);
      const halfHz = Math.min(maxCapFraction * f0, baseHalfHz + dynamicExtra);

      this.harmonicProtHalfHz[m] = halfHz;
      this.harmonicProtLowHz[m] = Math.max(0.0, center - halfHz);
      this.harmonicProtHighHz[m] = Math.min(this.sampleRate * 0.5, center + halfHz);
    }

    // Score each non-harmonic candidate peak for FM/AM vibrato sideband likelihood
    const maxEvalHz = Math.min(this.sampleRate * 0.48, bandHighHz * 1.05);
    for (let i = 0; i < count; i++) {
      if (classifier.peakClass[i] === PEAK_CLASS_HARMONIC) {
        continue;
      }
      const freq = peaks.peakFreq[i];
      if (freq < 0.35 * f0 || freq > maxEvalHz) {
        continue;
      }

      const m = Math.round(freq / f0);
      if (m < 1 || m > maxOrder) {
        continue;
      }
      const center = this.harmonicCenterHz[m];
      const halfHz = this.harmonicProtHalfHz[m];
      const distHz = Math.abs(freq - center);

      let modScore = 0.0;

      // 1. Inside or hugging the dynamic harmonic protection band
      if (distHz <= halfHz) {
        modScore = 1.0;
      } else if (distHz <= halfHz * 1.45 && this.vibratoStrength > 0.15) {
        const t = (distHz - halfHz) / (halfHz * 0.45);
        modScore = (1.0 - t) * (0.4 + 0.6 * this.vibratoStrength);
      }

      // 2. Explicit FM/AM sideband spacing check (distHz ~ k * vibratoRateHz, k = 1..3)
      //    Only applied when peak is NOT sitting squarely on a strong F0/2 or F0/3 lattice slot,
      //    so simultaneous rough + vibrato voices still attenuate genuine sub-harmonics!
      if (this.vibratoStrength > 0.22 && rateHz >= 2.5 && distHz <= 0.36 * f0) {
        const onSubLattice = Math.max(peakLatticeF02[i], peakLatticeF03[i]);
        const latticeDiscount = 1.0 - 0.78 * onSubLattice;
        const harmIdx = classifier.regionHarmonicPeakIdx[m];
        const harmMag = harmIdx >= 0 ? peaks.peakMag[harmIdx] : 0.0;
        const weakerThanHarm = harmMag <= 0.0 || peaks.peakMag[i] <= harmMag * 0.95;

        if (weakerThanHarm && latticeDiscount > 0.15) {
          const maxK = Math.min(4, Math.max(2, Math.ceil((m * f0 * fracDev) / Math.max(2.0, rateHz)) + 1));
          const sideTolHz = Math.max(this.binWidthHz * 0.75, rateHz * 0.32);
          for (let k = 1; k <= maxK; k++) {
            const sideErr = Math.abs(distHz - k * rateHz);
            if (sideErr <= sideTolHz) {
              const sbMatch = (1.0 - sideErr / sideTolHz) * this.vibratoStrength * latticeDiscount;
              if (sbMatch > modScore) {
                modScore = sbMatch;
              }
              break;
            }
          }
        }
      }

      // 3. Broadened harmonic shoulder under vibrato/AM (high harmonic order + strong vibrato)
      if (this.vibratoStrength > 0.30 && m >= 5 && distHz <= 0.32 * f0) {
        const onSubLattice = Math.max(peakLatticeF02[i], peakLatticeF03[i]);
        if (onSubLattice < 0.45) {
          const highOrderScore =
            this.vibratoStrength * (1.0 - distHz / (0.34 * f0)) * Math.min(1.0, (m - 3) / 6.0);
          if (highOrderScore > modScore) {
            modScore = highOrderScore;
          }
        }
      }

      modScore = Math.max(0.0, Math.min(1.0, modScore));
      this.peakModulationScore[i] = modScore;
      this.peakModulationDiscrimination[i] = Math.max(
        0.0,
        Math.min(1.0, 1.0 - vibratoProtectNorm * modScore)
      );
    }
  }
}
