/**
 * Expression Adaptive Controller (EAC), inspired by Fabig & Janer (DAFx-04, Section 5).
 *
 * Computes the effective frame-level processing intensity `effectiveAlpha` [0..1] from:
 * - User Amount (0..1)
 * - Adaptive Depth (0..1) and Sensitivity (0..1)
 * - Roughness / Sub-harmonicity estimate (0..1)
 * - Pitch confidence & temporal stability
 * - Voicing probability
 * - Transient probability & Transient Preserve
 *
 * Applies independent attack (5..200 ms) and release (20..500 ms) frame-rate envelopes
 * to guarantee smooth transitions without pumping, clicks, or abrupt switching.
 */

export class AdaptiveController {
  public readonly sampleRate: number;
  public readonly hopSize: number;
  public readonly hopMs: number;

  public targetAlpha: number = 0.0;
  public effectiveAlpha: number = 0.0;

  constructor(hopSize: number, sampleRate: number) {
    this.hopSize = hopSize;
    this.sampleRate = sampleRate;
    this.hopMs = (hopSize / sampleRate) * 1000.0;
  }

  public reset(): void {
    this.targetAlpha = 0.0;
    this.effectiveAlpha = 0.0;
  }

  public update(
    amountNorm: number,
    adaptiveNorm: number,
    sensitivityNorm: number,
    transientPreserveNorm: number,
    attackMs: number,
    releaseMs: number,
    subHarmonicity: number,
    pitchConfidence: number,
    voicingConfidence: number,
    pitchStability: number,
    transientProbability: number
  ): number {
    // 1. Confidence gate: smoothly pulls alpha -> 0 when pitch or voicing is uncertain
    const pitchGate = smoothStep(0.25, 0.72, pitchConfidence);
    const voicingGate = smoothStep(0.28, 0.68, voicingConfidence);
    // Stability gently tempers processing during extreme erratic pitch instability
    const stabilityWeight = 0.75 + 0.25 * pitchStability;
    const confidenceGate = pitchGate * voicingGate * stabilityWeight;

    // 2. Transient protection gate: rapidly withdraws processing on plosives/attacks
    const transientSuppression = 1.0 - transientPreserveNorm * transientProbability;
    const transientGate = transientSuppression < 0.0 ? 0.0 : transientSuppression;

    // 3. Adaptive sub-harmonicity drive curve controlled by Sensitivity (0..1)
    // At sensitivity=0.5, subHarmonicity >= 0.35 reaches full drive; higher sensitivity lowers knee
    const sensScale = 1.0 + 3.2 * sensitivityNorm; // 1.0 .. 4.2
    const adaptiveDrive = Math.min(1.0, Math.pow(Math.max(0.0, subHarmonicity * sensScale), 0.85));

    // Blend between fixed manual Amount (adaptive=0) and EAC-modulated Amount (adaptive=1)
    const driveFactor = (1.0 - adaptiveNorm) + adaptiveNorm * adaptiveDrive;

    const rawTarget = amountNorm * driveFactor * confidenceGate * transientGate;
    this.targetAlpha = rawTarget < 0.0 ? 0.0 : rawTarget > 1.0 ? 1.0 : rawTarget;

    // 4. Independent Attack / Release envelope follower (frame rate = sampleRate / hopSize)
    const safeAttack = Math.max(5.0, attackMs);
    const safeRelease = Math.max(20.0, releaseMs);

    // During sharp transients with high Transient Preserve, allow faster release-to-neutral
    // so the attack edge is protected immediately rather than lagging behind releaseMs
    let effectiveRelease = safeRelease;
    if (transientProbability > 0.35 && transientPreserveNorm > 0.3 && this.targetAlpha < this.effectiveAlpha) {
      effectiveRelease = Math.min(safeRelease, 12.0);
    }

    const attCoeff = 1.0 - Math.exp(-this.hopMs / safeAttack);
    const relCoeff = 1.0 - Math.exp(-this.hopMs / effectiveRelease);

    const coeff = this.targetAlpha > this.effectiveAlpha ? attCoeff : relCoeff;
    this.effectiveAlpha += coeff * (this.targetAlpha - this.effectiveAlpha);

    if (this.effectiveAlpha < 1e-5) this.effectiveAlpha = 0.0;
    if (this.effectiveAlpha > 1.0) this.effectiveAlpha = 1.0;

    return this.effectiveAlpha;
  }
}

function smoothStep(edge0: number, edge1: number, x: number): number {
  const t = (x - edge0) / (edge1 - edge0);
  if (t <= 0.0) return 0.0;
  if (t >= 1.0) return 1.0;
  return t * t * (3.0 - 2.0 * t);
}
