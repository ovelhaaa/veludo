/**
 * Temporal Pitch Tracker enforcing continuity across consecutive STFT frames,
 * suppressing transient octave/sub-harmonic jumps while preserving rapid intentional
 * melodic transitions and vibrato.
 *
 * M1.1 Hardening:
 * - Coherent full reset of circular history buffer, write pointer, and count after unvoiced pauses.
 * - Stability calculation reads strictly valid positive finite entries from the active circular window.
 * - Strict finite & positive guards preventing NaN / Infinity propagation from invalid inputs.
 * - Zero heap allocations in `update()`.
 *
 * Does NOT quantize pitch to musical semitones.
 */

import { PitchDetector } from './PitchDetector';

const HISTORY_LEN = 8;
const UNVOICED_RESET_FRAMES = 4;

export interface PitchObservation {
  hasPitch: boolean;
  f0: number;
  confidence: number;
  candidateCount: number;
  candidateFreq: Float64Array;
  candidateScore: Float64Array;
  candidatePeriodicity: Float64Array;
}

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
    this.clearHistory();
  }

  private clearHistory(): void {
    this.historyF0.fill(0.0);
    this.historyPos = 0;
    this.historyCount = 0;
  }

  /**
   * Selects the temporally consistent pitch from `detector`'s candidate pool.
   */
  public update(detector: PitchDetector | PitchObservation): void {
    this.octaveJumpSuppressed = false;

    const rawF0 = detector.f0;
    const rawConf = detector.confidence;
    const validRawF0 = Number.isFinite(rawF0) && rawF0 > 0.0;
    const validRawConf = Number.isFinite(rawConf) && rawConf >= 0.0;
    const safeRawConf = validRawConf ? (rawConf > 1.0 ? 1.0 : rawConf) : 0.0;

    if (!detector.hasPitch || !validRawF0 || !validRawConf || detector.candidateCount <= 0) {
      this.unvoicedFrames++;
      this.confidence *= 0.65;
      if (!Number.isFinite(this.confidence) || this.confidence < 1e-5) {
        this.confidence = 0.0;
      }
      if (this.unvoicedFrames >= UNVOICED_RESET_FRAMES) {
        this.f0 = 0.0;
        this.prevF0 = 0.0;
        this.confidence = 0.0;
        this.stability = 0.0;
        this.clearHistory();
      }
      return;
    }

    this.unvoicedFrames = 0;

    let chosenF0 = rawF0;
    let chosenConf = safeRawConf;

    if (Number.isFinite(this.prevF0) && this.prevF0 > 0.0) {
      let bestCombined = -1e9;
      let bestCandIdx = -1;
      const prevF0 = this.prevF0;
      const candCount = Math.min(detector.candidateCount, detector.candidateFreq.length);

      for (let i = 0; i < candCount; i++) {
        const cf = detector.candidateFreq[i];
        const baseScore = detector.candidateScore[i];
        if (!Number.isFinite(cf) || cf <= 0.0 || !Number.isFinite(baseScore)) {
          continue;
        }
        const ratio = cf / prevF0;
        if (!Number.isFinite(ratio) || ratio <= 0.0) {
          continue;
        }
        const semitoneDiff = Math.abs(12.0 * Math.log2(ratio));

        // Smooth Gaussian continuity bonus (~2.5 semitone sigma allows vibrato & fast glides)
        const continuityBonus =
          0.09 * Math.exp(-0.5 * (semitoneDiff / 2.5) * (semitoneDiff / 2.5));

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
        if (Number.isFinite(trackedRaw) && trackedRaw > 0.0) {
          const rawDiffSemi = Math.abs(12.0 * Math.log2(rawF0 / prevF0));
          const trackedDiffSemi = Math.abs(12.0 * Math.log2(trackedRaw / prevF0));

          if (rawDiffSemi > 9.0 && trackedDiffSemi < 3.5) {
            chosenF0 = trackedRaw;
            this.octaveJumpSuppressed = true;
            const candPer = detector.candidatePeriodicity[bestCandIdx];
            const safePer = Number.isFinite(candPer) ? Math.max(0.0, Math.min(1.0, candPer)) : 0.0;
            chosenConf = Math.min(chosenConf, 0.5 + 0.5 * safePer);
          }
        }
      }
    }

    // Light smoothing only for tiny jitter (< 0.8 semitones) so fast pitch glides stay crisp
    if (Number.isFinite(this.prevF0) && this.prevF0 > 0.0) {
      const diffSemi = Math.abs(12.0 * Math.log2(chosenF0 / this.prevF0));
      if (diffSemi < 0.8) {
        this.f0 = 0.78 * chosenF0 + 0.22 * this.prevF0;
      } else {
        this.f0 = chosenF0;
      }
    } else {
      this.f0 = chosenF0;
    }

    if (!Number.isFinite(this.f0) || this.f0 <= 0.0) {
      this.reset();
      return;
    }

    this.prevF0 = this.f0;
    this.confidence = Math.max(0.0, Math.min(1.0, chosenConf));

    // Write into circular history and advance pointer cleanly
    this.historyF0[this.historyPos] = this.f0;
    this.historyPos = (this.historyPos + 1) % HISTORY_LEN;
    if (this.historyCount < HISTORY_LEN) {
      this.historyCount++;
    }

    this.stability = this.computeStability();
  }

  private computeStability(): number {
    const count = this.historyCount;
    if (count < 2 || !Number.isFinite(this.f0) || this.f0 <= 0.0) {
      return 0.5;
    }

    let meanLog = 0.0;
    let validCount = 0;

    // Traverse strictly the most recent `count` entries written before `historyPos`
    for (let i = 0; i < count; i++) {
      const idx = (this.historyPos - 1 - i + HISTORY_LEN) % HISTORY_LEN;
      const val = this.historyF0[idx];
      if (Number.isFinite(val) && val > 0.0) {
        meanLog += Math.log2(val);
        validCount++;
      }
    }

    if (validCount < 2) {
      return 0.5;
    }
    meanLog /= validCount;

    let varCents = 0.0;
    for (let i = 0; i < count; i++) {
      const idx = (this.historyPos - 1 - i + HISTORY_LEN) % HISTORY_LEN;
      const val = this.historyF0[idx];
      if (Number.isFinite(val) && val > 0.0) {
        const diffCents = 1200.0 * (Math.log2(val) - meanLog);
        varCents += diffCents * diffCents;
      }
    }

    const stdCents = Math.sqrt(Math.max(0.0, varCents / validCount));
    const stab = Math.exp(-(stdCents / 180.0));
    return Number.isFinite(stab) ? Math.max(0.0, Math.min(1.0, stab)) : 0.5;
  }
}
