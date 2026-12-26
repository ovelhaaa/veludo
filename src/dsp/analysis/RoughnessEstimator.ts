/**
 * Roughness Estimator implementing two experimental vocal sub-harmonicity metrics:
 *
 * 1. Paper-Reference Sub-Harmonic Factor (SHF) from Fabig & Janer (DAFx-04, Eq. 3 & 5):
 *      RSH_r = |HPeak_r| / sum_{i in region r} |SPeak_i|
 *      SHF   = (1 / R) * sum_{r: f_r <= 3500 Hz} (1 - RSH_r)
 *    Normalized to [0, 1] (0 = pure harmonic series, -> 1 = strong sub-harmonics).
 *    Note: Only peaks exceeding local noise-floor prominence are summed in the denominator
 *    to mitigate the peak-count sensitivity documented in Fabig & Janer Section 6.
 *
 * 2. Experimental Energy-Distribution Sub-Harmonic Ratio (ESHR):
 *    Computes the ratio of tonal inter-harmonic excess energy (above local noise floor)
 *    to total harmonic + inter-harmonic tonal energy below 3500 Hz.
 *
 * Also computes diagnostic energies (harmonicEnergy, subHarmonicEnergy, residualEnergy)
 * and the EpR-inspired harmonic Excitation Slope (dB/kHz).
 *
 * Disclaimer: Strictly an experimental musical DSP metric, not a medical diagnostic tool.
 */

import {
  HarmonicClassifier,
  PEAK_CLASS_HARMONIC,
  PEAK_CLASS_SUB_HARMONIC,
} from './HarmonicClassifier';
import { SpectralPeakDetector } from './SpectralPeakDetector';

export type RoughnessMetricMode = 'shf' | 'energy';

export class RoughnessEstimator {
  public readonly sampleRate: number;
  public readonly fftSize: number;
  public readonly binWidthHz: number;
  public readonly maxAnalysisFreqHz: number;

  // Outputs [0..1]
  public shf: number = 0.0; // Fabig & Janer Sub-Harmonic Factor
  public energySubHarmonicity: number = 0.0; // Energy-distribution variant
  public subHarmonicity: number = 0.0; // Active selected metric

  // Diagnostic energy breakdown (normalized fractions / RMS)
  public harmonicEnergy: number = 0.0;
  public subHarmonicEnergy: number = 0.0;
  public residualEnergy: number = 0.0;
  public excitationSlopeDbPerKhz: number = 0.0;

  // Pre-allocated per-region accumulators for SHF
  private readonly regionPeakMagSum: Float64Array;
  private readonly regionHarmMag: Float64Array;

  constructor(fftSize: number, sampleRate: number, maxAnalysisFreqHz: number = 3500.0) {
    this.fftSize = fftSize;
    this.sampleRate = sampleRate;
    this.binWidthHz = sampleRate / fftSize;
    this.maxAnalysisFreqHz = maxAnalysisFreqHz;

    this.regionPeakMagSum = new Float64Array(129);
    this.regionHarmMag = new Float64Array(129);
  }

  public reset(): void {
    this.shf = 0.0;
    this.energySubHarmonicity = 0.0;
    this.subHarmonicity = 0.0;
    this.harmonicEnergy = 0.0;
    this.subHarmonicEnergy = 0.0;
    this.residualEnergy = 0.0;
    this.excitationSlopeDbPerKhz = 0.0;
    this.regionPeakMagSum.fill(0);
    this.regionHarmMag.fill(0);
  }

  public analyze(
    peaks: SpectralPeakDetector,
    classifier: HarmonicClassifier,
    f0: number,
    voicingConfidence: number,
    metricMode: RoughnessMetricMode = 'shf'
  ): void {
    const maxRegion = classifier.numHarmonicRegions;
    if (f0 < 40.0 || voicingConfidence < 0.25 || maxRegion < 1) {
      this.shf = 0.0;
      this.energySubHarmonicity = 0.0;
      this.subHarmonicity = 0.0;
      this.harmonicEnergy = 0.0;
      this.subHarmonicEnergy = 0.0;
      this.residualEnergy = this.computeTotalEnergy(peaks.magnitude, peaks.numBins);
      this.excitationSlopeDbPerKhz = 0.0;
      return;
    }

    const maxFreq = this.maxAnalysisFreqHz;
    const regionSum = this.regionPeakMagSum;
    const regionHarm = this.regionHarmMag;

    for (let m = 1; m <= maxRegion; m++) {
      regionSum[m] = 0.0;
      regionHarm[m] = 0.0;
    }

    // 1. Compute Fabig & Janer Region Sub-Harmonicity (RSH_r) up to 3.5 kHz
    let harmE = 0.0;
    let subE = 0.0;
    let resPeakE = 0.0;

    // Linear regression accumulators for EpR-inspired Excitation Slope (dB vs kHz)
    let regN = 0;
    let regSumX = 0.0;
    let regSumY = 0.0;
    let regSumXX = 0.0;
    let regSumXY = 0.0;

    for (let i = 0; i < peaks.count; i++) {
      const m = classifier.peakHarmonicRegion[i];
      const cls = classifier.peakClass[i];
      const mag = peaks.peakMag[i];
      const freq = peaks.peakFreq[i];
      const e = mag * mag;

      if (cls === PEAK_CLASS_HARMONIC) {
        harmE += e;
        if (m >= 1 && m <= maxRegion && freq <= maxFreq) {
          regionHarm[m] = mag;
          regionSum[m] += mag;
        }
        if (freq <= 5000.0) {
          const xKhz = freq * 0.001;
          const yDb = peaks.peakLogMagDb[i];
          regN++;
          regSumX += xKhz;
          regSumY += yDb;
          regSumXX += xKhz * xKhz;
          regSumXY += xKhz * yDb;
        }
      } else if (cls === PEAK_CLASS_SUB_HARMONIC) {
        subE += e;
        if (m >= 1 && m <= maxRegion && freq <= maxFreq) {
          regionSum[m] += mag;
        }
      } else {
        resPeakE += e;
      }
    }

    // Equation (5): SHF = (1 / R) * sum_{f_r <= 3500 Hz} (1 - RSH_r)
    let shfSum = 0.0;
    let validRegions = 0;
    for (let m = 1; m <= maxRegion; m++) {
      const centerFreq = m * f0;
      if (centerFreq > maxFreq) {
        break;
      }
      const hMag = regionHarm[m];
      const totMag = regionSum[m];
      if (hMag > 1e-12 && totMag > 1e-12) {
        const rsh = Math.min(1.0, hMag / totMag);
        shfSum += 1.0 - rsh;
        validRegions++;
      }
    }

    const shfVal = validRegions > 0 ? shfSum / validRegions : 0.0;
    this.shf = Math.max(0.0, Math.min(1.0, shfVal));

    // 2. Experimental Energy-Distribution Sub-Harmonic Ratio (bin-level below 3.5 kHz)
    const maxBin = Math.min(peaks.numBins - 1, Math.floor(maxFreq / this.binWidthHz));
    const minBin = Math.max(1, Math.floor((0.4 * f0) / this.binWidthHz));
    const binWidth = this.binWidthHz;
    const harmHalfWidthHz = Math.min(0.24 * f0, Math.max(binWidth * 2.0, 0.14 * f0));

    let binHarmE = 0.0;
    let binSubExcessE = 0.0;
    let binResidualE = 0.0;

    for (let k = minBin; k <= maxBin; k++) {
      const freq = k * binWidth;
      const mag = peaks.magnitude[k];
      const nf = peaks.noiseFloor[k];
      const nearestM = Math.max(1, Math.round(freq / f0));
      const distHz = Math.abs(freq - nearestM * f0);

      if (distHz <= harmHalfWidthHz) {
        binHarmE += mag * mag;
      } else {
        // Decompose inter-harmonic bin into diffuse noise floor (residual) + excess tonal roughness
        const floorMag = Math.min(mag, nf * 1.15);
        const excessMag = Math.max(0.0, mag - floorMag);
        binResidualE += floorMag * floorMag;
        binSubExcessE += excessMag * excessMag;
      }
    }

    // Normalized energy sub-harmonicity with perceptual sqrt compression so -18 dB .. 0 dB maps clearly to [0..1]
    const rawEnergyRatio = binSubExcessE / (binHarmE + binSubExcessE + 1e-18);
    this.energySubHarmonicity = Math.max(0.0, Math.min(1.0, Math.sqrt(rawEnergyRatio * 2.2)));

    // Active metric selection
    this.subHarmonicity =
      metricMode === 'energy' ? this.energySubHarmonicity : this.shf;

    // Normalize diagnostic energies to relative fractions summing cleanly
    const normFactor = 1.0 / (this.fftSize * this.fftSize * 0.25);
    this.harmonicEnergy = Math.sqrt(Math.max(0.0, harmE) * normFactor);
    this.subHarmonicEnergy = Math.sqrt(Math.max(0.0, subE) * normFactor);
    this.residualEnergy = Math.sqrt(Math.max(0.0, binResidualE + resPeakE) * normFactor);

    // Compute Excitation Slope (dB / kHz)
    if (regN >= 3) {
      const denom = regN * regSumXX - regSumX * regSumX;
      if (Math.abs(denom) > 1e-9) {
        this.excitationSlopeDbPerKhz = (regN * regSumXY - regSumX * regSumY) / denom;
      } else {
        this.excitationSlopeDbPerKhz = 0.0;
      }
    } else {
      this.excitationSlopeDbPerKhz = 0.0;
    }
  }

  private computeTotalEnergy(mag: Float64Array, numBins: number): number {
    let sumSq = 0.0;
    for (let k = 1; k < numBins; k++) {
      sumSq += mag[k] * mag[k];
    }
    return Math.sqrt(sumSq / (this.fftSize * this.fftSize * 0.25));
  }
}
