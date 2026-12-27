/**
 * Multi-cue Fundamental Frequency (F0) Detector combining:
 * 1. YIN Cumulative Mean Normalized Difference Function (CMNDF) with parabolic interpolation
 * 2. Multi-candidate generation (lowest-CMNDF local minima + explicit 2x, 3x, 0.5x multiples)
 * 3. Spectral harmonic series compatibility & formant-invariant local envelope asymmetry
 *    (cleanly separates intended F0 from f0/2 period-doubling, f0/3 period-tripling,
 *    2*f0 octave-up, and 3*f0 formant-harmonic aliases)
 * 4. Spectral harmonic peak frequency refinement for < 2 cents stationary accuracy
 *
 * M1.1 Hardening:
 * - Explicit separation of requested, supported, and effective F0 range.
 * - Pre-allocated YIN buffers sized to maximum supported lag (`maxBufferLag`) so dynamic
 *   runtime changes to min/max pitch range require zero reallocations.
 * - Confidence attenuation near the lower temporal resolution limit (e.g. low voices at FFT 1024).
 * - Zero object allocations in `detect()` and `evaluateSpectralHarmonics()`.
 */

import { IYinDifferenceBackend, YinBackendMode } from './pitch/YinDifferenceBackend';
import { YinDifferenceFFT } from './pitch/YinDifferenceFFT';
import { YinDifferenceReference } from './pitch/YinDifferenceReference';

export const MAX_PITCH_CANDIDATES = 20;

export interface PitchDetectorConfig {
  sampleRate: number;
  fftSize: number;
  minFreqHz?: number;
  maxFreqHz?: number;
  backend?: YinBackendMode;
}

export class PitchDetector {
  public readonly sampleRate: number;
  public readonly fftSize: number;
  public readonly binWidthHz: number;

  // Hardware/configuration capacity bounds (fixed for this fftSize & sampleRate)
  public readonly maxBufferLag: number;
  public readonly minBufferLag: number;
  public readonly supportedMinFreqHz: number;
  public readonly supportedMaxFreqHz: number;

  // User-requested bounds
  public requestedMinFreqHz: number;
  public requestedMaxFreqHz: number;

  // Effective bounds actually analyzed by YIN + spectral candidate scoring
  public effectiveMinFreqHz: number;
  public effectiveMaxFreqHz: number;
  public isRangeClamped: boolean = false;

  // Active lag bounds derived dynamically from effectiveMin/MaxFreqHz
  private activeMinLag: number;
  private activeMaxLag: number;
  private activeYinWindowSize: number;

  // Pre-allocated to maxBufferLag + 2 (never reallocated on range changes)
  private readonly diff: Float64Array;
  private readonly cmndf: Float64Array;
  private readonly rawMinFreq: Float64Array;
  private readonly rawMinVal: Float64Array;
  private readonly refBackend: YinDifferenceReference;
  private readonly fftBackend: YinDifferenceFFT;
  private activeBackend: IYinDifferenceBackend;

  // Pre-allocated scalar scratch for evaluateSpectralHarmonics (zero object return allocation)
  private evalHarmonicScore: number = 0.0;
  private evalSubHarmonicPenalty: number = 0.0;
  private evalOctaveUpPenalty: number = 0.0;

  // Candidate arrays (pre-allocated)
  public candidateCount: number = 0;
  public readonly candidateFreq: Float64Array;
  public readonly candidateScore: Float64Array;
  public readonly candidatePeriodicity: Float64Array;
  public readonly candidateHarmonicMatch: Float64Array;

  // Primary detection results
  public f0: number = 0.0;
  public confidence: number = 0.0;
  public bestPeriodicity: number = 0.0;
  public octaveAmbiguity: boolean = false;
  public hasPitch: boolean = false;
  public nearBoundaryWarning: boolean = false;

  constructor(config: PitchDetectorConfig) {
    this.sampleRate = config.sampleRate > 0 ? config.sampleRate : 48000;
    this.fftSize = config.fftSize;
    this.binWidthHz = this.sampleRate / this.fftSize;

    // Maximum lag preserving >= 38% of fftSize as YIN integration window
    this.maxBufferLag = Math.max(32, Math.floor(this.fftSize * 0.62));
    // Minimum lag >= 4 samples (and capped at Nyquist/4 for reliable harmonic support)
    this.minBufferLag = Math.max(4, Math.floor(this.sampleRate / 2500.0));

    this.supportedMinFreqHz = this.sampleRate / this.maxBufferLag;
    this.supportedMaxFreqHz = Math.min(2500.0, this.sampleRate / this.minBufferLag);

    this.requestedMinFreqHz = config.minFreqHz ?? 65.0;
    this.requestedMaxFreqHz = config.maxFreqHz ?? 1500.0;

    this.effectiveMinFreqHz = this.supportedMinFreqHz;
    this.effectiveMaxFreqHz = this.supportedMaxFreqHz;
    this.activeMinLag = this.minBufferLag;
    this.activeMaxLag = this.maxBufferLag;
    this.activeYinWindowSize = this.fftSize - this.maxBufferLag;

    this.diff = new Float64Array(this.maxBufferLag + 2);
    this.cmndf = new Float64Array(this.maxBufferLag + 2);
    this.rawMinFreq = new Float64Array(32);
    this.rawMinVal = new Float64Array(32);

    this.refBackend = new YinDifferenceReference(this.fftSize);
    this.fftBackend = new YinDifferenceFFT(this.fftSize, this.maxBufferLag);
    this.activeBackend = config.backend === 'optimized' ? this.fftBackend : this.refBackend;

    this.candidateFreq = new Float64Array(MAX_PITCH_CANDIDATES);
    this.candidateScore = new Float64Array(MAX_PITCH_CANDIDATES);
    this.candidatePeriodicity = new Float64Array(MAX_PITCH_CANDIDATES);
    this.candidateHarmonicMatch = new Float64Array(MAX_PITCH_CANDIDATES);

    this.setFrequencyRange(this.requestedMinFreqHz, this.requestedMaxFreqHz);
  }

  public get backendMode(): YinBackendMode {
    return this.activeBackend.mode;
  }

  public setBackend(mode: YinBackendMode): void {
    this.activeBackend = mode === 'optimized' ? this.fftBackend : this.refBackend;
  }

  /**
   * Read-only diagnostic access to the last computed YIN buffers & active parameters
   * for mathematical equivalence verification tests.
   */
  public getLastDiffBuffer(): Float64Array {
    return this.diff;
  }

  public getLastCmndfBuffer(): Float64Array {
    return this.cmndf;
  }

  public getActiveLagBounds(): { minLag: number; maxLag: number; yinWindowSize: number } {
    return {
      minLag: this.activeMinLag,
      maxLag: this.activeMaxLag,
      yinWindowSize: this.activeYinWindowSize,
    };
  }

  /**
   * Backward-compatible getter aliases reflecting effective analyzed bounds.
   */
  public get minFreqHz(): number {
    return this.effectiveMinFreqHz;
  }

  public get maxFreqHz(): number {
    return this.effectiveMaxFreqHz;
  }

  /**
   * Updates user-requested pitch bounds without reallocating internal buffers.
   * Explicitly clamps effective range to what the current FFT size and sample rate support.
   */
  public setFrequencyRange(minHz: number, maxHz: number): void {
    const safeMin = Number.isFinite(minHz) ? Math.max(30.0, minHz) : 65.0;
    const safeMax = Number.isFinite(maxHz) ? Math.max(safeMin + 20.0, maxHz) : 1500.0;

    this.requestedMinFreqHz = safeMin;
    this.requestedMaxFreqHz = safeMax;

    const effMin = Math.max(safeMin, this.supportedMinFreqHz);
    const effMax = Math.min(safeMax, this.supportedMaxFreqHz);

    if (effMax <= effMin + 10.0) {
      this.effectiveMinFreqHz = this.supportedMinFreqHz;
      this.effectiveMaxFreqHz = this.supportedMaxFreqHz;
      this.isRangeClamped = true;
    } else {
      this.effectiveMinFreqHz = effMin;
      this.effectiveMaxFreqHz = effMax;
      this.isRangeClamped =
        safeMin < this.supportedMinFreqHz - 0.1 || safeMax > this.supportedMaxFreqHz + 0.1;
    }

    const desiredMaxLag = Math.ceil(this.sampleRate / this.effectiveMinFreqHz);
    const desiredMinLag = Math.floor(this.sampleRate / this.effectiveMaxFreqHz);

    this.activeMaxLag = Math.max(this.minBufferLag + 4, Math.min(this.maxBufferLag, desiredMaxLag));
    this.activeMinLag = Math.max(this.minBufferLag, Math.min(this.activeMaxLag - 4, desiredMinLag));
    // Fixed integration window bounded by fftSize - activeMaxLag guarantees full overlap for every active lag
    this.activeYinWindowSize = Math.max(64, this.fftSize - this.activeMaxLag);
  }

  public reset(): void {
    this.diff.fill(0);
    this.cmndf.fill(1);
    this.refBackend.reset();
    this.fftBackend.reset();
    this.candidateCount = 0;
    this.f0 = 0.0;
    this.confidence = 0.0;
    this.bestPeriodicity = 0.0;
    this.octaveAmbiguity = false;
    this.hasPitch = false;
    this.nearBoundaryWarning = false;
  }

  /**
   * Detects pitch candidates and scores them using both time-domain YIN
   * and formant-invariant frequency-domain harmonic structure.
   */
  public detect(
    timeFrame: Float64Array,
    magSpectrum: Float64Array,
    numBins: number
  ): void {
    this.nearBoundaryWarning = false;

    // 1. Frame RMS silence guard
    const n = this.fftSize;
    let energy = 0.0;
    for (let i = 0; i < n; i++) {
      const s = timeFrame[i];
      energy += s * s;
    }
    const rms = Math.sqrt(energy / n);
    if (!Number.isFinite(rms) || rms < 5e-4) {
      this.candidateCount = 0;
      this.f0 = 0.0;
      this.confidence = 0.0;
      this.bestPeriodicity = 0.0;
      this.octaveAmbiguity = false;
      this.hasPitch = false;
      return;
    }

    // 2. Compute YIN difference function & CMNDF strictly across [1 .. activeMaxLag]
    const maxLag = this.activeMaxLag;
    const minLag = this.activeMinLag;
    const cmndf = this.cmndf;
    this.activeBackend.compute(timeFrame, maxLag, this.activeYinWindowSize, this.diff, cmndf);

    // 3. Collect local minima of CMNDF sorted by deepest minimum (lowest CMNDF value),
    //    AND track the first two smallest-lag local minima below YIN threshold (0.30)
    //    so high-register fundamentals are never crowded out by multi-period integer-lag dips.
    let rawCount = 0;
    let globalMinVal = 1.0;
    let globalMinTau = minLag;
    let firstDipTau1 = -1;
    let firstDipTau2 = -1;

    for (let tau = minLag + 1; tau < maxLag; tau++) {
      const val = cmndf[tau];
      if (val < globalMinVal) {
        globalMinVal = val;
        globalMinTau = tau;
      }
      if (val < cmndf[tau - 1] && val <= cmndf[tau + 1] && val < 0.72) {
        if (val < 0.30) {
          if (firstDipTau1 < 0) {
            firstDipTau1 = tau;
          } else if (firstDipTau2 < 0) {
            firstDipTau2 = tau;
          }
        }
        const refinedTau = this.parabolicRefineLag(tau);
        const freq = this.sampleRate / refinedTau;
        if (rawCount < 32) {
          this.rawMinFreq[rawCount] = freq;
          this.rawMinVal[rawCount] = val;
          rawCount++;
        } else {
          let worstIdx = 0;
          let worstVal = this.rawMinVal[0];
          for (let r = 1; r < 32; r++) {
            if (this.rawMinVal[r] > worstVal) {
              worstVal = this.rawMinVal[r];
              worstIdx = r;
            }
          }
          if (val < worstVal) {
            this.rawMinFreq[worstIdx] = freq;
            this.rawMinVal[worstIdx] = val;
          }
        }
      }
    }

    // Insertion sort raw minima ascending by CMNDF value (best periodicity first)
    for (let i = 1; i < rawCount; i++) {
      const v = this.rawMinVal[i];
      const f = this.rawMinFreq[i];
      let j = i - 1;
      while (j >= 0 && this.rawMinVal[j] > v) {
        this.rawMinVal[j + 1] = this.rawMinVal[j];
        this.rawMinFreq[j + 1] = this.rawMinFreq[j];
        j--;
      }
      this.rawMinVal[j + 1] = v;
      this.rawMinFreq[j + 1] = f;
    }

    this.candidateCount = 0;

    // Seed with classic YIN first-dip (smallest-lag) minima first so true high F0 is always evaluated
    if (firstDipTau1 > 0) {
      const f1 = this.sampleRate / this.parabolicRefineLag(firstDipTau1);
      this.addCandidate(f1);
      this.addCandidate(f1 * 0.5);
    }
    if (firstDipTau2 > 0) {
      const f2 = this.sampleRate / this.parabolicRefineLag(firstDipTau2);
      this.addCandidate(f2);
      this.addCandidate(f2 * 0.5);
    }

    // Seed with global minimum and its 2x, 3x, 0.5x multiples
    if (globalMinVal < 0.85) {
      const globalFreq = this.sampleRate / this.parabolicRefineLag(globalMinTau);
      this.addCandidate(globalFreq);
      this.addCandidate(globalFreq * 2.0);
      this.addCandidate(globalFreq * 3.0);
      this.addCandidate(globalFreq * 0.5);
    }

    // Add top deepest local minima and their harmonic/sub-harmonic multiples
    const topRaw = Math.min(rawCount, 6);
    for (let i = 0; i < topRaw; i++) {
      const f = this.rawMinFreq[i];
      this.addCandidate(f);
      this.addCandidate(f * 2.0);
      this.addCandidate(f * 3.0);
      this.addCandidate(f * 0.5);
    }

    if (this.candidateCount === 0) {
      this.f0 = 0.0;
      this.confidence = 0.0;
      this.bestPeriodicity = 0.0;
      this.octaveAmbiguity = false;
      this.hasPitch = false;
      return;
    }

    // Total spectral magnitude in harmonic analysis band (50 Hz .. 4500 Hz)
    const lowBin = Math.max(1, Math.floor(50.0 / this.binWidthHz));
    const highBin = Math.min(numBins - 1, Math.ceil(4500.0 / this.binWidthHz));
    let totalBandMag = 1e-12;
    for (let k = lowBin; k <= highBin; k++) {
      totalBandMag += magSpectrum[k];
    }

    // 4. Score each candidate (zero heap allocation via scalar result fields)
    let bestIdx = 0;
    let bestScore = -1e9;
    let secondBestScore = -1e9;
    let secondBestFreq = 0.0;

    for (let i = 0; i < this.candidateCount; i++) {
      const f = this.candidateFreq[i];
      const tauFloat = this.sampleRate / f;
      const cmndfVal = this.interpolateCmndf(tauFloat);
      const periodicity = Math.max(0.0, 1.0 - cmndfVal);

      this.evaluateSpectralHarmonics(f, magSpectrum, numBins, totalBandMag);

      const score =
        0.36 * periodicity +
        0.64 * this.evalHarmonicScore -
        this.evalSubHarmonicPenalty -
        this.evalOctaveUpPenalty;

      this.candidatePeriodicity[i] = periodicity;
      this.candidateHarmonicMatch[i] = this.evalHarmonicScore;
      this.candidateScore[i] = score;

      if (score > bestScore) {
        secondBestScore = bestScore;
        secondBestFreq = this.candidateFreq[bestIdx];
        bestScore = score;
        bestIdx = i;
      } else if (score > secondBestScore) {
        secondBestScore = score;
        secondBestFreq = f;
      }
    }

    // 5. Check octave/sub-harmonic ambiguity between top two candidates
    const rawBestFreq = this.candidateFreq[bestIdx];
    const ratio =
      secondBestFreq > 0.0
        ? Math.max(rawBestFreq / secondBestFreq, secondBestFreq / rawBestFreq)
        : 1.0;
    this.octaveAmbiguity =
      this.candidateCount >= 2 &&
      bestScore - secondBestScore < 0.12 &&
      (Math.abs(ratio - 2.0) < 0.12 || Math.abs(ratio - 3.0) < 0.15);

    // 6. Refine winning F0 using spectral harmonic parabolic peaks
    const refinedF0 = this.refineFrequencyHarmonic(rawBestFreq, magSpectrum, numBins);
    const bestPer = this.candidatePeriodicity[bestIdx];
    const bestHarm = this.candidateHarmonicMatch[bestIdx];

    const effectivePer = Math.max(bestPer, (1.0 - globalMinVal) * 0.85);
    let conf = 0.45 * effectivePer + 0.55 * Math.min(1.0, bestHarm * 1.25);
    if (bestScore < 0.25) {
      conf *= Math.max(0.0, bestScore / 0.25);
    }

    // Attenuate confidence gently when near the lower temporal resolution limit
    // (fewer than ~1.8 periods fit inside the analysis window, e.g. low bass notes at FFT 1024)
    const periodsInFrame = (refinedF0 * this.fftSize) / this.sampleRate;
    if (periodsInFrame < 1.85) {
      this.nearBoundaryWarning = true;
      const boundaryFactor = Math.max(0.45, Math.min(1.0, (periodsInFrame - 1.0) / 0.85));
      conf *= boundaryFactor;
    }

    conf = Number.isFinite(conf) ? Math.max(0.0, Math.min(1.0, conf)) : 0.0;

    this.bestPeriodicity = effectivePer;
    this.confidence = conf;
    this.hasPitch =
      conf >= 0.35 &&
      Number.isFinite(refinedF0) &&
      refinedF0 >= this.effectiveMinFreqHz &&
      refinedF0 <= this.effectiveMaxFreqHz;
    this.f0 = this.hasPitch ? refinedF0 : 0.0;
  }

  private addCandidate(freq: number): void {
    if (
      !Number.isFinite(freq) ||
      freq < this.effectiveMinFreqHz ||
      freq > this.effectiveMaxFreqHz ||
      this.candidateCount >= MAX_PITCH_CANDIDATES
    ) {
      return;
    }
    for (let i = 0; i < this.candidateCount; i++) {
      const existing = this.candidateFreq[i];
      if (Math.abs(existing - freq) < 0.025 * existing) {
        return;
      }
    }
    this.candidateFreq[this.candidateCount++] = freq;
  }

  private parabolicRefineLag(tau: number): number {
    if (tau <= 1 || tau >= this.activeMaxLag) {
      return tau;
    }
    const y0 = this.cmndf[tau - 1];
    const y1 = this.cmndf[tau];
    const y2 = this.cmndf[tau + 1];
    const denom = y0 - 2.0 * y1 + y2;
    if (Math.abs(denom) < 1e-12) {
      return tau;
    }
    let delta = (0.5 * (y0 - y2)) / denom;
    if (delta > 0.5) delta = 0.5;
    if (delta < -0.5) delta = -0.5;
    return tau + delta;
  }

  private interpolateCmndf(tauFloat: number): number {
    if (tauFloat < this.activeMinLag || tauFloat > this.activeMaxLag) {
      return 1.0;
    }
    const center = Math.round(tauFloat);
    const lo = Math.max(this.activeMinLag, center - 1);
    const hi = Math.min(this.activeMaxLag, center + 1);
    let bestVal = this.cmndf[center];
    for (let t = lo; t <= hi; t++) {
      if (this.cmndf[t] < bestVal) {
        bestVal = this.cmndf[t];
      }
    }
    return bestVal;
  }

  private samplePeakNear(
    freqHz: number,
    searchBins: number,
    magSpectrum: Float64Array,
    numBins: number
  ): number {
    const centerBin = Math.round(freqHz / this.binWidthHz);
    if (centerBin < 1 || centerBin >= numBins) return 0.0;
    const bStart = Math.max(1, centerBin - searchBins);
    const bEnd = Math.min(numBins - 1, centerBin + searchBins);
    let peak = 0.0;
    for (let b = bStart; b <= bEnd; b++) {
      if (magSpectrum[b] > peak) {
        peak = magSpectrum[b];
      }
    }
    return peak;
  }

  /**
   * Evaluates spectral harmonic compatibility and formant-invariant local sub-harmonic
   * asymmetry. Writes results into scalar fields `evalHarmonicScore`, `evalSubHarmonicPenalty`,
   * `evalOctaveUpPenalty` with zero heap allocations.
   */
  private evaluateSpectralHarmonics(
    f0: number,
    magSpectrum: Float64Array,
    numBins: number,
    totalBandMag: number
  ): void {
    const binWidth = this.binWidthHz;
    const maxFreq = Math.min(4200.0, this.sampleRate * 0.45);
    const maxOrder = Math.min(18, Math.floor(maxFreq / f0));
    if (maxOrder < 2) {
      this.evalHarmonicScore = 0.0;
      this.evalSubHarmonicPenalty = 0.2;
      this.evalOctaveUpPenalty = 0.0;
      return;
    }

    const searchBins = f0 < 140.0 ? 1 : Math.max(1, Math.min(2, Math.ceil((0.12 * f0) / binWidth)));

    let totalHarmMag = 0.0;
    let totalHalfMag = 0.0;
    let halfCount = 0;

    let prevEvenMag = 0.0;
    let prevOddMag = 0.0;
    let rho2Sum = 0.0;
    let rho2Count = 0;

    let prevThirdMag = 0.0;
    let prevTriNon1 = 0.0;
    let prevTriNon2 = 0.0;
    let rho3Sum = 0.0;
    let rho3Count = 0;

    let localHalfRatioSum = 0.0;
    let localHalfCount = 0;
    let localThirdUpRatioSum = 0.0;
    let localThirdUpCount = 0;
    let prevHarmMag = 0.0;

    let maxHarmMag = 1e-12;
    for (let m = 1; m <= maxOrder; m++) {
      const hm = this.samplePeakNear(m * f0, searchBins, magSpectrum, numBins);
      if (hm > maxHarmMag) maxHarmMag = hm;
    }
    const minValidEnv = maxHarmMag * 0.04;

    for (let m = 1; m <= maxOrder; m++) {
      const hMag = this.samplePeakNear(m * f0, searchBins, magSpectrum, numBins);
      totalHarmMag += hMag;

      if (m >= 2) {
        const midMag = this.samplePeakNear((m - 0.5) * f0, 1, magSpectrum, numBins);
        totalHalfMag += midMag;
        halfCount++;
        const envRef = 0.5 * (prevHarmMag + hMag);
        if (envRef > minValidEnv) {
          localHalfRatioSum += Math.min(1.25, midMag / envRef);
          localHalfCount++;
        }

        if (f0 >= 200.0 && envRef > minValidEnv) {
          const t1 = this.samplePeakNear((m - 2.0 / 3.0) * f0, 1, magSpectrum, numBins);
          const t2 = this.samplePeakNear((m - 1.0 / 3.0) * f0, 1, magSpectrum, numBins);
          const tAvg = 0.5 * (t1 + t2);
          localThirdUpRatioSum += Math.min(1.25, tAvg / envRef);
          localThirdUpCount++;
        }
      }
      prevHarmMag = hMag;

      if ((m & 1) === 1) {
        prevOddMag = hMag;
      } else {
        if (m >= 4) {
          const evenEnv = 0.5 * (prevEvenMag + hMag);
          if (evenEnv > minValidEnv) {
            rho2Sum += Math.min(1.2, prevOddMag / evenEnv);
            rho2Count++;
          }
        } else if (m === 2 && hMag > minValidEnv) {
          rho2Sum += Math.min(1.2, prevOddMag / hMag);
          rho2Count++;
        }
        prevEvenMag = hMag;
      }

      const mod3 = m % 3;
      if (mod3 === 1) {
        prevTriNon1 = hMag;
      } else if (mod3 === 2) {
        prevTriNon2 = hMag;
      } else {
        const nonThirdAvg = 0.5 * (prevTriNon1 + prevTriNon2);
        if (m >= 6) {
          const thirdEnv = 0.5 * (prevThirdMag + hMag);
          if (thirdEnv > minValidEnv) {
            rho3Sum += Math.min(1.2, nonThirdAvg / thirdEnv);
            rho3Count++;
          }
        } else if (m === 3 && hMag > minValidEnv) {
          rho3Sum += Math.min(1.2, nonThirdAvg / hMag);
          rho3Count++;
        }
        prevThirdMag = hMag;
      }
    }

    const avgHarm = totalHarmMag / maxOrder;
    const avgHalf = halfCount > 0 ? totalHalfMag / halfCount : 0.0;

    const prominenceRatio = avgHarm / (avgHarm + avgHalf + 1e-12);
    const energyConcentration = Math.min(1.0, (totalHarmMag * 2.2) / totalBandMag);
    this.evalHarmonicScore = 0.55 * prominenceRatio + 0.45 * energyConcentration;

    let subHarmonicPenalty = 0.0;
    if (rho2Count >= 2) {
      const rho2 = rho2Sum / rho2Count;
      if (rho2 < 0.8) {
        subHarmonicPenalty = Math.max(subHarmonicPenalty, (0.8 - rho2) * 1.25);
      }
    }
    if (rho3Count >= 2) {
      const rho3 = rho3Sum / rho3Count;
      if (rho3 < 0.8) {
        subHarmonicPenalty = Math.max(subHarmonicPenalty, (0.8 - rho3) * 1.35);
      }
    }
    this.evalSubHarmonicPenalty = subHarmonicPenalty;

    let octaveUpPenalty = 0.0;
    if (localHalfCount >= 2) {
      const localHalfRatio = localHalfRatioSum / localHalfCount;
      if (localHalfRatio > 0.72) {
        octaveUpPenalty = Math.max(octaveUpPenalty, (localHalfRatio - 0.72) * 1.25);
      }
    }
    if (localThirdUpCount >= 2) {
      const localThirdRatio = localThirdUpRatioSum / localThirdUpCount;
      if (localThirdRatio > 0.62) {
        octaveUpPenalty = Math.max(octaveUpPenalty, (localThirdRatio - 0.62) * 1.35);
      }
    }
    this.evalOctaveUpPenalty = octaveUpPenalty;
  }

  private refineFrequencyHarmonic(
    coarseF0: number,
    magSpectrum: Float64Array,
    numBins: number
  ): number {
    const binWidth = this.binWidthHz;
    const maxH = Math.min(5, Math.floor((this.sampleRate * 0.42) / coarseF0));
    let weightedF0Sum = 0.0;
    let totalWeight = 0.0;

    for (let m = 1; m <= maxH; m++) {
      const targetBin = (m * coarseF0) / binWidth;
      const center = Math.round(targetBin);
      const radius = Math.max(1, Math.min(3, Math.round((0.06 * m * coarseF0) / binWidth)));
      const bStart = Math.max(2, center - radius);
      const bEnd = Math.min(numBins - 3, center + radius);

      let bestBin = -1;
      let bestMag = 0.0;
      for (let b = bStart; b <= bEnd; b++) {
        const mb = magSpectrum[b];
        if (mb > bestMag && mb > magSpectrum[b - 1] && mb >= magSpectrum[b + 1]) {
          bestMag = mb;
          bestBin = b;
        }
      }

      if (bestBin > 0 && bestMag > 1e-9) {
        const l0 = Math.log(magSpectrum[bestBin - 1] + 1e-12);
        const l1 = Math.log(magSpectrum[bestBin] + 1e-12);
        const l2 = Math.log(magSpectrum[bestBin + 1] + 1e-12);
        const denom = l0 - 2.0 * l1 + l2;
        let delta = 0.0;
        if (denom < -1e-9) {
          delta = (0.5 * (l0 - l2)) / denom;
          if (delta > 0.5) delta = 0.5;
          if (delta < -0.5) delta = -0.5;
        }
        const fPeak = (bestBin + delta) * binWidth;
        const estF0 = fPeak / m;

        if (Math.abs(estF0 - coarseF0) < 0.04 * coarseF0) {
          const w = bestMag * m;
          weightedF0Sum += estF0 * w;
          totalWeight += w;
        }
      }
    }

    if (totalWeight > 0.0) {
      return weightedF0Sum / totalWeight;
    }
    return coarseF0;
  }
}
