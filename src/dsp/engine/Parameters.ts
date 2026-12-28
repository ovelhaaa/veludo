/**
 * Parameter specification, defaults, clamping, and real-time smoothers for VELUDO M1.
 * All defaults are experimental starting points per M1 Section 11.
 */

import { YinBackendMode } from '../analysis/pitch/YinDifferenceBackend';
import { RoughnessMetricMode } from '../analysis/RoughnessEstimator';
import { NoiseFloorBackendMode } from '../analysis/spectral/NoiseFloorBackend';
import { SupportedFFTSize } from '../core/STFT';
import { WindowType } from '../core/WindowFunctions';

export type SweetnessAlgorithm = 'A' | 'B' | 'C' | 'C2' | 'BC';

export interface VeludoParameters {
  // Expression
  amount: number; // 0 .. 100 (%)
  adaptive: number; // 0 .. 100 (%)
  residualPreserve: number; // 0 .. 100 (%)
  transientPreserve: number; // 0 .. 100 (%)
  sensitivity: number; // 0 .. 100 (%)

  // Mode C — Selective Sub-Harmonic Attenuation (M2.2)
  selectivity: number; // 0 .. 100 (%)
  persistence: number; // 0 .. 100 (%)
  vibratoProtect: number; // 0 .. 100 (%)
  latticeConfidence: number; // 0 .. 100 (%)
  maxAttenuationDb: number; // 0 .. 36 (dB)

  // M2.3 Experimental Mode C2 & Hybrid BC Controls (ignored by Modes A, B, and original C)
  resolvabilityGuard: number; // 0 .. 100 (%) low-register conservatism
  hybridMixCap: number; // 0 .. 65 (%) conservative Mode B blend cap in Hybrid BC

  // Advanced
  harmonicTolerance: number; // 0 .. 100 (%)
  attackMs: number; // 5 .. 200 (ms)
  releaseMs: number; // 20 .. 500 (ms)
  bandLowHz: number; // 40 .. 2000 (Hz)
  bandHighHz: number; // 1000 .. 16000 (Hz)
  fftSize: SupportedFFTSize; // 1024 | 2048 | 4096
  windowType: WindowType; // 'kaiser' | 'hann'
  roughnessMetric: RoughnessMetricMode; // 'shf' | 'energy'
  minPitchHz: number; // 50 .. 200 (Hz)
  maxPitchHz: number; // 400 .. 2000 (Hz)
  pitchBackend: YinBackendMode; // 'reference' | 'optimized'
  noiseFloorBackend: NoiseFloorBackendMode; // 'reference' | 'optimized'

  // Monitoring & Comparison
  algorithm: SweetnessAlgorithm; // 'A' | 'B' | 'C'
  mix: number; // 0 .. 100 (%)
  outputGainDb: number; // -18 .. +6 (dB)
  bypass: boolean;
  deltaListen: boolean;
  levelMatch: boolean;
}

export const DEFAULT_PARAMETERS: VeludoParameters = {
  amount: 50,
  adaptive: 75,
  residualPreserve: 70,
  transientPreserve: 90,
  sensitivity: 50,

  selectivity: 70,
  persistence: 50,
  vibratoProtect: 80,
  latticeConfidence: 60,
  maxAttenuationDb: 24,

  resolvabilityGuard: 80,
  hybridMixCap: 45,

  harmonicTolerance: 50,
  attackMs: 30,
  releaseMs: 120,
  bandLowHz: 80,
  bandHighHz: 8000,
  fftSize: 2048,
  windowType: 'kaiser',
  roughnessMetric: 'shf',
  minPitchHz: 65,
  maxPitchHz: 1500,
  pitchBackend: 'optimized',
  noiseFloorBackend: 'optimized',

  algorithm: 'B',
  mix: 100,
  outputGainDb: 0,
  bypass: false,
  deltaListen: false,
  levelMatch: false,
};

export function clamp(val: number, min: number, max: number): number {
  if (!Number.isFinite(val)) return min;
  if (val < min) return min;
  if (val > max) return max;
  return val;
}

export function sanitizeParameters(
  input: Partial<VeludoParameters>,
  base: VeludoParameters = DEFAULT_PARAMETERS
): VeludoParameters {
  const merged = { ...base, ...input };
  const bandLowHz = clamp(merged.bandLowHz, 40, 2000);
  const bandHighHz = clamp(merged.bandHighHz, Math.max(1000, bandLowHz + 200), 16000);
  const minPitchHz = clamp(merged.minPitchHz, 50, 250);
  const maxPitchHz = clamp(merged.maxPitchHz, Math.max(400, minPitchHz * 2), 2000);
  const fftSize: SupportedFFTSize =
    merged.fftSize === 1024 || merged.fftSize === 4096 ? merged.fftSize : 2048;
  const algorithm: SweetnessAlgorithm =
    merged.algorithm === 'A'
      ? 'A'
      : merged.algorithm === 'C'
        ? 'C'
        : merged.algorithm === 'C2'
          ? 'C2'
          : merged.algorithm === 'BC'
            ? 'BC'
            : 'B';

  return {
    amount: clamp(merged.amount, 0, 100),
    adaptive: clamp(merged.adaptive, 0, 100),
    residualPreserve: clamp(merged.residualPreserve, 0, 100),
    transientPreserve: clamp(merged.transientPreserve, 0, 100),
    sensitivity: clamp(merged.sensitivity, 0, 100),

    selectivity: clamp(merged.selectivity, 0, 100),
    persistence: clamp(merged.persistence, 0, 100),
    vibratoProtect: clamp(merged.vibratoProtect, 0, 100),
    latticeConfidence: clamp(merged.latticeConfidence, 0, 100),
    maxAttenuationDb: clamp(merged.maxAttenuationDb, 0, 36),

    resolvabilityGuard: clamp(merged.resolvabilityGuard, 0, 100),
    hybridMixCap: clamp(merged.hybridMixCap, 0, 65),

    harmonicTolerance: clamp(merged.harmonicTolerance, 0, 100),
    attackMs: clamp(merged.attackMs, 5, 200),
    releaseMs: clamp(merged.releaseMs, 20, 500),
    bandLowHz,
    bandHighHz,
    fftSize,
    windowType: merged.windowType === 'hann' ? 'hann' : 'kaiser',
    roughnessMetric: merged.roughnessMetric === 'energy' ? 'energy' : 'shf',
    minPitchHz,
    maxPitchHz,
    pitchBackend: merged.pitchBackend === 'optimized' ? 'optimized' : 'reference',
    noiseFloorBackend: merged.noiseFloorBackend === 'optimized' ? 'optimized' : 'reference',

    algorithm,
    mix: clamp(merged.mix, 0, 100),
    outputGainDb: clamp(merged.outputGainDb, -18, 6),
    bypass: Boolean(merged.bypass),
    deltaListen: Boolean(merged.deltaListen),
    levelMatch: Boolean(merged.levelMatch),
  };
}

/**
 * Per-sample one-pole exponential parameter smoother preventing zipper noise.
 */
export class OnePoleSmoother {
  private current: number;
  private target: number;
  private coeff: number;

  constructor(initialValue: number, timeConstantMs: number, sampleRate: number) {
    this.current = initialValue;
    this.target = initialValue;
    this.coeff = this.computeCoeff(timeConstantMs, sampleRate);
  }

  private computeCoeff(timeMs: number, sampleRate: number): number {
    const tauSamples = Math.max(1.0, (timeMs * 0.001) * sampleRate);
    return 1.0 - Math.exp(-1.0 / tauSamples);
  }

  public setTarget(value: number): void {
    if (Number.isFinite(value)) {
      this.target = value;
    }
  }

  public snap(value: number): void {
    if (Number.isFinite(value)) {
      this.current = value;
      this.target = value;
    }
  }

  public next(): number {
    this.current += this.coeff * (this.target - this.current);
    return this.current;
  }

  public get value(): number {
    return this.current;
  }
}
