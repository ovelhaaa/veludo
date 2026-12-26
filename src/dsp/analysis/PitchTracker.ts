/**
 * Temporal Pitch Tracker enforcing continuity across consecutive STFT frames,
 * suppressing transient octave/sub-harmonic jumps while preserving rapid intentional
 * melodic transitions and vibrato.
 *
 * Does NOT quantize pitch to musical semitones (per M1 requirement 6).
 */

import { PitchDetector } from './PitchDetector';

const HISTORY_LEN = 8;

export class PitchTracker {
  public f0: number = 0.0;
  public confidence: number = 0.0;
  public stability: number = 0.0;
  public octaveJumpSuppressed: boolean = false;

  private prevF0: number = 0.0;
  private unvoicedFrames: number = 0;
  private readonly historyF0: Float64Array;
  private historyPos: number = 0;
  private historyCount: number = 0;

  constructor() {
    this.historyF0 = new Float64Array(HISTORY_LEN);
  }

  public reset(): void {
    this.f0 = 0.0;
    this.confidence = 0.0;
    this.stability = 0.0;
    this.octaveJumpSuppressed = false;
    this.prevF0 = 0.0;
    this.unvoicedFrames = 0;
    this.historyF0.fill(0);
    this.historyPos = 0;
    this.historyCount = 0;
  }

  /**
   * Selects the temporally consistent pitch from `detector`'s candidate pool.
   */
  public update(detector: PitchDetector): void {
    this.octaveJumpSuppressed = false;

    if (!detector.hasPitch || detector.candidateCount === 0) {
      this.unvoicedFrames++;
      // Graceful confidence decay during brief unvoiced dropouts
      this.confidence *= 0.65;
      if (this.unvoicedFrames >= 4) {
        this.f0 = 0.0;
        this.prevF0 = 0.0;
        this.confidence = 0.0;
        this.stability = 0.0;
        this.historyCount = 0;
      }
      return;
    }

    this.unvoicedFrames = 0;

    // If we have a recent reliable F0, re-evaluate candidates with temporal continuity bonus
    let chosenF0 = detector.f0;
    let chosenConf = detector.confidence;

    if (this.prevF0 > 0.0) {
      let bestCombined = -1e9;
      let bestCandIdx = -1;
      const prevF0 = this.prevF0;

      for (let i = 0; i < detector.candidateCount; i++) {
        const cf = detector.candidateFreq[i];
        const baseScore = detector.candidateScore[i];
        const semitoneDiff = Math.abs(12.0 * Math.log2(cf / prevF0));

        // Smooth Gaussian continuity bonus (~2.5 semitone sigma allows vibrato & fast glides)
        const continuityBonus = 0.09 * Math.exp(-0.5 * (semitoneDiff / 2.5) * (semitoneDiff / 2.5));

        // Mildly penalize exact octave/twelfth jumps unless the new score clearly dominates
        let jumpPenalty = 0.0;
        if (Math.abs(semitoneDiff - 12.0) < 1.2 || Math.abs(semitoneDiff - 19.02) < 1.2) {
          jumpPenalty = 0.07;
        }

        const total = baseScore + continuityBonus - jumpPenalty;
        if (total > bestCombined) {
          bestCombined = total;
          bestCandIdx = i;
        }
      }

      if (bestCandIdx >= 0) {
        const trackedRaw = detector.candidateFreq[bestCandIdx];
        const rawDiffSemi = Math.abs(12.0 * Math.log2(detector.f0 / prevF0));
        const trackedDiffSemi = Math.abs(12.0 * Math.log2(trackedRaw / prevF0));

        // If tracker picked a candidate much closer to prevF0 than raw detector's octave jump
        if (rawDiffSemi > 9.0 && trackedDiffSemi < 3.5) {
          chosenF0 = trackedRaw;
          this.octaveJumpSuppressed = true;
          // Blend confidence slightly lower when continuity override was active
          chosenConf = Math.min(chosenConf, 0.5 + 0.5 * detector.candidatePeriodicity[bestCandIdx]);
        }
      }
    }

    // Light smoothing only for tiny jitter (< 0.8 semitones) so fast pitch glides stay crisp
    if (this.prevF0 > 0.0) {
      const diffSemi = Math.abs(12.0 * Math.log2(chosenF0 / this.prevF0));
      if (diffSemi < 0.8) {
        this.f0 = 0.78 * chosenF0 + 0.22 * this.prevF0;
      } else {
        this.f0 = chosenF0;
      }
    } else {
      this.f0 = chosenF0;
    }

    this.prevF0 = this.f0;
    this.confidence = chosenConf;

    // Update circular F0 history to measure pitch stability
    this.historyF0[this.historyPos] = this.f0;
    this.historyPos = (this.historyPos + 1) % HISTORY_LEN;
    if (this.historyCount < HISTORY_LEN) {
      this.historyCount++;
    }

    this.stability = this.computeStability();
  }

  private computeStability(): number {
    const count = this.historyCount;
    if (count < 2 || this.f0 <= 0.0) {
      return 0.5;
    }
    let meanLog = 0.0;
    for (let i = 0; i < count; i++) {
      meanLog += Math.log2(this.historyF0[i]);
    }
    meanLog /= count;

    let varCents = 0.0;
    for (let i = 0; i < count; i++) {
      const diffCents = 1200.0 * (Math.log2(this.historyF0[i]) - meanLog);
      varCents += diffCents * diffCents;
    }
    const stdCents = Math.sqrt(varCents / count);
    // 0 cents std -> 1.0 stability; 150 cents std (wide glide) -> ~0.37 stability
    return Math.exp(-(stdCents / 180.0));
  }
}
