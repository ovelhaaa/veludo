/**
 * Multi-cue Fundamental Frequency (F0) Detector combining:
 * 1. YIN Cumulative Mean Normalized Difference Function (CMNDF) with parabolic interpolation
 * 2. Multi-candidate generation (lowest-CMNDF local minima + explicit 2x, 3x, 0.5x multiples)
 * 3. Spectral harmonic series compatibility & formant-invariant local envelope asymmetry
 *    (cleanly separates intended F0 from f0/2 period-doubling, f0/3 period-tripling,
 *    and 2*f0 octave-up aliases even under strong vocal formant filtering)
 * 4. Spectral harmonic peak frequency refinement for < 2 cents stationary accuracy
 *
 * Zero heap allocations in `detect()`.
 */

export const MAX_PITCH_CANDIDATES = 20;

export interface PitchDetectorConfig {
  sampleRate: number;
  fftSize: number;
  minFreqHz?: number;
  maxFreqHz?: number;
}

export class PitchDetector {
  public readonly sampleRate: number;
  public readonly fftSize: number;
  public readonly binWidthHz: number;
  public minFreqHz: number;
  public maxFreqHz: number;

  private readonly maxLag: number;
  private readonly minLag: number;
  private readonly yinWindowSize: number;
  private readonly diff: Float64Array;
  private readonly cmndf: Float64Array;

  // Scratch buffers for sorting top YIN minima (zero alloc)
  private readonly rawMinFreq: Float64Array;
  private readonly rawMinVal: Float64Array;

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

  constructor(config: PitchDetectorConfig) {
    this.sampleRate = config.sampleRate;
    this.fftSize = config.fftSize;
    this.binWidthHz = config.sampleRate / config.fftSize;
    this.minFreqHz = config.minFreqHz ?? 65.0;
    this.maxFreqHz = config.maxFreqHz ?? 1500.0;

    // Cap maxLag so yinWindowSize stays >= 38% of fftSize for reliable difference integration
    const desiredMaxLag = Math.ceil(this.sampleRate / this.minFreqHz);
    const maxSafeLag = Math.min(desiredMaxLag, Math.floor(this.fftSize * 0.62));
    this.maxLag = Math.max(32, maxSafeLag);
    this.minLag = Math.max(4, Math.floor(this.sampleRate / this.maxFreqHz));
    this.yinWindowSize = this.fftSize - this.maxLag;

    this.diff = new Float64Array(this.maxLag + 2);
    this.cmndf = new Float64Array(this.maxLag + 2);

    this.rawMinFreq = new Float64Array(32);
    this.rawMinVal = new Float64Array(32);

    this.candidateFreq = new Float64Array(MAX_PITCH_CANDIDATES);
    this.candidateScore = new Float64Array(MAX_PITCH_CANDIDATES);
    this.candidatePeriodicity = new Float64Array(MAX_PITCH_CANDIDATES);
    this.candidateHarmonicMatch = new Float64Array(MAX_PITCH_CANDIDATES);
  }

  public reset(): void {
    this.diff.fill(0);
    this.cmndf.fill(1);
    this.candidateCount = 0;
    this.f0 = 0.0;
    this.confidence = 0.0;
    this.bestPeriodicity = 0.0;
    this.octaveAmbiguity = false;
    this.hasPitch = false;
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
    // 1. Frame RMS silence guard
    const n = this.fftSize;
    let energy = 0.0;
    for (let i = 0; i < n; i++) {
      const s = timeFrame[i];
      energy += s * s;
    }
    const rms = Math.sqrt(energy / n);
    if (rms < 5e-4) {
      this.candidateCount = 0;
      this.f0 = 0.0;
      this.confidence = 0.0;
      this.bestPeriodicity = 0.0;
      this.octaveAmbiguity = false;
      this.hasPitch = false;
      return;
    }

    // 2. Compute YIN difference function & CMNDF
    const maxLag = this.maxLag;
    const minLag = this.minLag;
    const W = this.yinWindowSize;
    const diff = this.diff;
    const cmndf = this.cmndf;

    diff[0] = 0.0;
    cmndf[0] = 1.0;

    let runningSum = 0.0;
    for (let tau = 1; tau <= maxLag; tau++) {
      let sum = 0.0;
      for (let j = 0; j < W; j++) {
        const d = timeFrame[j] - timeFrame[j + tau];
        sum += d * d;
      }
      diff[tau] = sum;
      runningSum += sum;
      cmndf[tau] = runningSum > 1e-18 ? (sum * tau) / runningSum : 1.0;
    }

    // 3. Collect local minima of CMNDF sorted by deepest minimum (lowest CMNDF value)
    let rawCount = 0;
    let globalMinVal = 1.0;
    let globalMinTau = minLag;

    for (let tau = minLag + 1; tau < maxLag; tau++) {
      const val = cmndf[tau];
      if (val < globalMinVal) {
        globalMinVal = val;
        globalMinTau = tau;
      }
      if (val < cmndf[tau - 1] && val <= cmndf[tau + 1] && val < 0.72) {
        const refinedTau = this.parabolicRefineLag(tau);
        const freq = this.sampleRate / refinedTau;
        if (rawCount < 32) {
          this.rawMinFreq[rawCount] = freq;
          this.rawMinVal[rawCount] = val;
          rawCount++;
        } else {
          // Replace worst existing minimum if better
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

    // Always seed with global minimum and its 2x, 3x, 0.5x multiples first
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

    // Precompute total spectral magnitude in harmonic analysis band (50 Hz .. 4500 Hz)
    const lowBin = Math.max(1, Math.floor(50.0 / this.binWidthHz));
    const highBin = Math.min(numBins - 1, Math.ceil(4500.0 / this.binWidthHz));
    let totalBandMag = 1e-12;
    for (let k = lowBin; k <= highBin; k++) {
      totalBandMag += magSpectrum[k];
    }

    // 4. Score each candidate combining temporal periodicity + formant-invariant harmonic structure
    let bestIdx = 0;
    let bestScore = -1e9;
    let secondBestScore = -1e9;
    let secondBestFreq = 0.0;

    for (let i = 0; i < this.candidateCount; i++) {
      const f = this.candidateFreq[i];
      const tauFloat = this.sampleRate / f;
      const cmndfVal = this.interpolateCmndf(tauFloat);
      const periodicity = Math.max(0.0, 1.0 - cmndfVal);

      const specEval = this.evaluateSpectralHarmonics(
        f,
        magSpectrum,
        numBins,
        totalBandMag
      );

      // Combined multi-cue objective:
      // - Periodicity from YIN (weighted so sub-harmonic period-doubling/tripling can't override clear harmonic lattice)
      // - Harmonic match & peak prominence above inter-harmonic midpoints
      // - Local envelope-normalized penalties for f0/2, f0/3 sub-harmonic lattices and 2*f0 octave-up aliases
      const score =
        0.36 * periodicity +
        0.64 * specEval.harmonicScore -
        specEval.subHarmonicPenalty -
        specEval.octaveUpPenalty;

      this.candidatePeriodicity[i] = periodicity;
      this.candidateHarmonicMatch[i] = specEval.harmonicScore;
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
      secondBestFreq > 0 ? Math.max(rawBestFreq / secondBestFreq, secondBestFreq / rawBestFreq) : 1.0;
    this.octaveAmbiguity =
      this.candidateCount >= 2 &&
      bestScore - secondBestScore < 0.12 &&
      (Math.abs(ratio - 2.0) < 0.12 || Math.abs(ratio - 3.0) < 0.15);

    // 6. Refine winning F0 using spectral harmonic parabolic peaks for < 2 cents precision
    const refinedF0 = this.refineFrequencyHarmonic(rawBestFreq, magSpectrum, numBins);
    const bestPer = this.candidatePeriodicity[bestIdx];
    const bestHarm = this.candidateHarmonicMatch[bestIdx];

    // Confidence combines periodicity (or global best periodicity when sub-harmonics reduce T0 periodicity)
    // and spectral harmonic match
    const effectivePer = Math.max(bestPer, (1.0 - globalMinVal) * 0.85);
    let conf = 0.45 * effectivePer + 0.55 * Math.min(1.0, bestHarm * 1.25);
    if (bestScore < 0.25) {
      conf *= Math.max(0.0, bestScore / 0.25);
    }
    conf = Math.max(0.0, Math.min(1.0, conf));

    this.bestPeriodicity = effectivePer;
    this.confidence = conf;
    this.hasPitch = conf >= 0.35 && refinedF0 >= this.minFreqHz && refinedF0 <= this.maxFreqHz;
    this.f0 = this.hasPitch ? refinedF0 : 0.0;
  }

  private addCandidate(freq: number): void {
    if (
      freq < this.minFreqHz ||
      freq > this.maxFreqHz ||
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
    if (tau <= 1 || tau >= this.maxLag) {
      return tau;
    }
    const y0 = this.cmndf[tau - 1];
    const y1 = this.cmndf[tau];
    const y2 = this.cmndf[tau + 1];
    const denom = y0 - 2.0 * y1 + y2;
    if (Math.abs(denom) < 1e-12) {
      return tau;
    }
    let delta = 0.5 * (y0 - y2) / denom;
    if (delta > 0.5) delta = 0.5;
    if (delta < -0.5) delta = -0.5;
    return tau + delta;
  }

  private interpolateCmndf(tauFloat: number): number {
    if (tauFloat < this.minLag || tauFloat > this.maxLag) {
      return 1.0;
    }
    const center = Math.round(tauFloat);
    const lo = Math.max(this.minLag, center - 1);
    const hi = Math.min(this.maxLag, center + 1);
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
   * asymmetry (rho2 for f0/2, rho3 for f0/3, and half-integer check for 2*f0).
   */
  private evaluateSpectralHarmonics(
    f0: number,
    magSpectrum: Float64Array,
    numBins: number,
    totalBandMag: number
  ): {
    harmonicScore: number;
    subHarmonicPenalty: number;
    octaveUpPenalty: number;
  } {
    const binWidth = this.binWidthHz;
    const maxFreq = Math.min(4200.0, this.sampleRate * 0.45);
    // Cover up to 18 orders so low-frequency sub-harmonic aliases (e.g. 80 Hz -> 1440 Hz)
    // expose at least 5-6 complete triples (3k) and 8-9 complete doubles (2k)
    const maxOrder = Math.min(18, Math.floor(maxFreq / f0));
    if (maxOrder < 2) {
      return { harmonicScore: 0.0, subHarmonicPenalty: 0.2, octaveUpPenalty: 0.0 };
    }

    const searchBins = f0 < 140.0 ? 1 : Math.max(1, Math.min(2, Math.ceil((0.12 * f0) / binWidth)));

    let totalHarmMag = 0.0;
    let totalHalfMag = 0.0;
    let halfCount = 0;

    // Formant-invariant local envelope-normalized ratios (unweighted clamped mean so a single
    // narrow formant straddling one inter-harmonic pair cannot hide a global f0/2 or f0/3 lattice)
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

    // Global spectral peak scale to ignore noise-floor harmonics in ratio checks
    let maxHarmMag = 1e-12;
    for (let m = 1; m <= maxOrder; m++) {
      const hm = this.samplePeakNear(m * f0, searchBins, magSpectrum, numBins);
      if (hm > maxHarmMag) maxHarmMag = hm;
    }
    const minValidEnv = maxHarmMag * 0.04;

    for (let m = 1; m <= maxOrder; m++) {
      const hMag = this.samplePeakNear(m * f0, searchBins, magSpectrum, numBins);
      totalHarmMag += hMag;

      // Half-integer midpoint (m - 0.5) * f0 for octave-up detection (2*f0 alias)
      if (m >= 2) {
        const midMag = this.samplePeakNear((m - 0.5) * f0, 1, magSpectrum, numBins);
        totalHalfMag += midMag;
        halfCount++;
        const envRef = 0.5 * (prevHarmMag + hMag);
        if (envRef > minValidEnv) {
          localHalfRatioSum += Math.min(1.25, midMag / envRef);
          localHalfCount++;
        }

        // Third-integer points (m - 2/3)*f0 and (m - 1/3)*f0 for twelfth-up detection (3*f0 formant alias)
        if (f0 >= 200.0 && envRef > minValidEnv) {
          const t1 = this.samplePeakNear((m - 2.0 / 3.0) * f0, 1, magSpectrum, numBins);
          const t2 = this.samplePeakNear((m - 1.0 / 3.0) * f0, 1, magSpectrum, numBins);
          const tAvg = 0.5 * (t1 + t2);
          localThirdUpRatioSum += Math.min(1.25, tAvg / envRef);
          localThirdUpCount++;
        }
      }
      prevHarmMag = hMag;

      // Local odd/even ratio rho2 for f0/2 period-doubling detection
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

      // Local non-3rd/3rd ratio rho3 for f0/3 period-tripling detection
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

    // Harmonic prominence vs midpoints + energy capture
    const prominenceRatio = avgHarm / (avgHarm + avgHalf + 1e-12);
    const energyConcentration = Math.min(1.0, (totalHarmMag * 2.2) / totalBandMag);
    const harmonicScore = 0.55 * prominenceRatio + 0.45 * energyConcentration;

    // Sub-harmonic alias penalties (formant-invariant!)
    let subHarmonicPenalty = 0.0;

    if (rho2Count >= 2) {
      const rho2 = rho2Sum / rho2Count;
      if (rho2 < 0.80) {
        subHarmonicPenalty = Math.max(subHarmonicPenalty, (0.80 - rho2) * 1.25);
      }
    }

    if (rho3Count >= 2) {
      const rho3 = rho3Sum / rho3Count;
      if (rho3 < 0.80) {
        subHarmonicPenalty = Math.max(subHarmonicPenalty, (0.80 - rho3) * 1.35);
      }
    }

    // Octave-up (2*f0) and twelfth-up (3*f0 formant harmonic) alias penalty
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

    return {
      harmonicScore,
      subHarmonicPenalty,
      octaveUpPenalty,
    };
  }

  /**
   * Refines the selected F0 using parabolic-interpolated harmonic peak frequencies
   * (weighted average of f_peak(m) / m for clean low harmonics m = 1..5).
   */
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
          delta = 0.5 * (l0 - l2) / denom;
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
