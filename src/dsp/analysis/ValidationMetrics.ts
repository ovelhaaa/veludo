/**
 * ValidationMetrics — Objective DSP quality measurement utilities for M1.1 validation.
 * Pure TypeScript, zero browser dependencies.
 *
 * Implements individual (non-aggregated) harmonic/sub-harmonic spectral deltas,
 * pitch tracking accuracy (cents, octave/twelfth error rates, false voiced rate,
 * pause recovery time, note adaptation time), residual preservation, clean signal
 * reconstruction error, undue processing intensity, and attack preservation.
 */

import { FFT } from '../core/FFT';
import { createHannWindow } from '../core/WindowFunctions';
import { SweetnessAlgorithm, VeludoParameters } from '../engine/Parameters';
import { VeludoEngine } from '../engine/VeludoEngine';

export interface PartialMeasurement {
  freqHz: number;
  label: string;
  inputDb: number;
  outputDb: number;
  deltaDb: number; // outputDb - inputDb (negative = attenuated)
}

export interface SpectralPartialsReport {
  harmonics: PartialMeasurement[];
  subHarmonics: PartialMeasurement[];
  harmonicMeanDeltaDb: number;
  harmonicMaxAbsDeltaDb: number;
  subHarmonicMeanAttenDb: number;
  subHarmonicMinAttenDb: number;
  subHarmonicMaxAttenDb: number;
}

export interface PitchTrackingReport {
  voicedRefFrames: number;
  unvoicedRefFrames: number;
  voicedDetectedOnVoicedRef: number;
  falseVoicedFrames: number;
  falseVoicedRate: number; // 0..1
  medianAbsErrorCents: number;
  meanAbsErrorCents: number;
  p95AbsErrorCents: number;
  octaveErrorRate: number; // 0..1 fraction of voiced frames with |err +/- 1200c| < 100c
  twelfthErrorRate: number; // 0..1 fraction of voiced frames with |err +/- 1902c| < 100c
}

export interface CleanTransparencyReport {
  algorithm: SweetnessAlgorithm;
  rmsErrorDb: number;
  meanEffectiveAlpha: number;
  maxEffectiveAlpha: number;
  meanRoughness: number;
  maxRoughness: number;
  residualEnergyDeltaDb: number;
  meanAffectedBinsPct: number;
}

/**
 * Computes RMS difference in dBFS between two aligned Float32Arrays over [startIdx, endIdx).
 */
export function computeRmsErrorDb(
  a: Float32Array,
  b: Float32Array,
  startIdx: number,
  endIdx: number
): number {
  let errSq = 0;
  let count = 0;
  const end = Math.min(endIdx, a.length, b.length);
  for (let i = Math.max(0, startIdx); i < end; i++) {
    const d = a[i] - b[i];
    errSq += d * d;
    count++;
  }
  const rms = Math.sqrt(errSq / Math.max(1, count));
  return rms > 1e-15 ? 20 * Math.log10(rms) : -300;
}

/**
 * Computes RMS level in dBFS of a slice [startIdx, endIdx).
 */
export function computeRmsDb(samples: Float32Array, startIdx: number, endIdx: number): number {
  let sumSq = 0;
  let count = 0;
  const end = Math.min(endIdx, samples.length);
  for (let i = Math.max(0, startIdx); i < end; i++) {
    sumSq += samples[i] * samples[i];
    count++;
  }
  const rms = Math.sqrt(sumSq / Math.max(1, count));
  return rms > 1e-15 ? 20 * Math.log10(rms) : -300;
}

/**
 * Measures spectral power (dB) in +/- binRadius around a single frequency bin.
 */
export function measureSinglePartialDb(
  re: Float64Array,
  im: Float64Array,
  sampleRate: number,
  fftSize: number,
  freqHz: number,
  binRadius: number = 2
): number {
  const numBins = (fftSize >>> 1) + 1;
  const binWidth = sampleRate / fftSize;
  const center = Math.round(freqHz / binWidth);
  let power = 0;
  for (
    let k = Math.max(1, center - binRadius);
    k <= Math.min(numBins - 2, center + binRadius);
    k++
  ) {
    power += re[k] * re[k] + im[k] * im[k];
  }
  return power > 1e-18 ? 10 * Math.log10(power) : -180;
}

/**
 * Computes individual (non-aggregated) measurements for every harmonic and sub-harmonic
 * partial below `maxFreqHz` on a steady-state window of `input` vs `output`.
 */
export function measureIndividualPartials(
  input: Float32Array,
  output: Float32Array,
  sampleRate: number,
  f0: number,
  subDivisor: 2 | 3,
  windowStartRatio: number = 0.45,
  maxFreqHz: number = 3500
): SpectralPartialsReport {
  const fftSize = 4096;
  const start = Math.max(0, Math.min(input.length - fftSize, Math.floor(input.length * windowStartRatio)));
  const fft = new FFT(fftSize);
  const win = createHannWindow(fftSize);

  const inFrame = new Float64Array(fftSize);
  const outFrame = new Float64Array(fftSize);
  for (let i = 0; i < fftSize; i++) {
    inFrame[i] = input[start + i] * win[i];
    outFrame[i] = output[start + i] * win[i];
  }

  const inRe = new Float64Array(fft.numBins);
  const inIm = new Float64Array(fft.numBins);
  const outRe = new Float64Array(fft.numBins);
  const outIm = new Float64Array(fft.numBins);
  fft.forwardReal(inFrame, inRe, inIm);
  fft.forwardReal(outFrame, outRe, outIm);

  const harmonics: PartialMeasurement[] = [];
  const subHarmonics: PartialMeasurement[] = [];

  for (let m = 1; m * f0 <= Math.min(maxFreqHz, sampleRate * 0.44); m++) {
    const f = m * f0;
    const inDb = measureSinglePartialDb(inRe, inIm, sampleRate, fftSize, f, 2);
    const outDb = measureSinglePartialDb(outRe, outIm, sampleRate, fftSize, f, 2);
    harmonics.push({
      freqHz: f,
      label: `${m}f0`,
      inputDb: inDb,
      outputDb: outDb,
      deltaDb: outDb - inDb,
    });
  }

  const maxK = Math.floor((Math.min(maxFreqHz, sampleRate * 0.44) * subDivisor) / f0);
  for (let k = 1; k <= maxK; k++) {
    if (k % subDivisor === 0) continue;
    const f = (k / subDivisor) * f0;
    if (f < 85.0) continue; // Respect default 80 Hz bandLow edge
    const inDb = measureSinglePartialDb(inRe, inIm, sampleRate, fftSize, f, 2);
    const outDb = measureSinglePartialDb(outRe, outIm, sampleRate, fftSize, f, 2);
    subHarmonics.push({
      freqHz: f,
      label: `(${k}/${subDivisor})f0`,
      inputDb: inDb,
      outputDb: outDb,
      deltaDb: outDb - inDb,
    });
  }

  let harmDeltaSum = 0;
  let harmMaxAbs = 0;
  for (const h of harmonics) {
    harmDeltaSum += h.deltaDb;
    if (Math.abs(h.deltaDb) > harmMaxAbs) harmMaxAbs = Math.abs(h.deltaDb);
  }

  let subAttenSum = 0;
  let subMinAtten = Infinity;
  let subMaxAtten = -Infinity;
  for (const s of subHarmonics) {
    const atten = -s.deltaDb; // positive means attenuated
    subAttenSum += atten;
    if (atten < subMinAtten) subMinAtten = atten;
    if (atten > subMaxAtten) subMaxAtten = atten;
  }

  return {
    harmonics,
    subHarmonics,
    harmonicMeanDeltaDb: harmonics.length > 0 ? harmDeltaSum / harmonics.length : 0,
    harmonicMaxAbsDeltaDb: harmMaxAbs,
    subHarmonicMeanAttenDb: subHarmonics.length > 0 ? subAttenSum / subHarmonics.length : 0,
    subHarmonicMinAttenDb: subHarmonics.length > 0 ? subMinAtten : 0,
    subHarmonicMaxAttenDb: subHarmonics.length > 0 ? subMaxAtten : 0,
  };
}

/**
 * Evaluates frame-by-frame pitch tracking accuracy against an exact time-aligned
 * ground-truth F0 callback `refF0AtSec(tSec)`.
 */
export function evaluatePitchTracking(
  samples: Float32Array,
  sampleRate: number,
  params: Partial<VeludoParameters>,
  refF0AtSec: (tSec: number) => number,
  skipInitialSec: number = 0.08
): PitchTrackingReport {
  const engine = new VeludoEngine(sampleRate, params);
  engine.setParameters(params, true);

  const hopSize = engine.hopSize;
  const fftSize = engine.fftSize;
  const out = new Float32Array(hopSize);

  const absErrorsCents: number[] = [];
  let voicedRefFrames = 0;
  let unvoicedRefFrames = 0;
  let voicedDetectedOnVoicedRef = 0;
  let falseVoicedFrames = 0;
  let octaveErrors = 0;
  let twelfthErrors = 0;

  for (let off = 0; off + hopSize <= samples.length; off += hopSize) {
    engine.processBlock(samples.subarray(off, off + hopSize), out, hopSize);

    // Center time of the analysis window that just triggered
    const centerSample = off + hopSize - (fftSize >>> 1);
    const tSec = centerSample / sampleRate;
    if (tSec < skipInitialSec) continue;

    const refF0 = refF0AtSec(tSec);
    const estF0 = engine.diagnostics.f0;
    const isVoiced = engine.diagnostics.voicingConfidence >= 0.5 && estF0 > 0;

    if (refF0 <= 0) {
      unvoicedRefFrames++;
      if (isVoiced) {
        falseVoicedFrames++;
      }
    } else {
      voicedRefFrames++;
      if (estF0 > 0) {
        voicedDetectedOnVoicedRef++;
        const errCents = 1200 * Math.log2(estF0 / refF0);
        const absErr = Math.abs(errCents);
        absErrorsCents.push(absErr);

        if (Math.abs(absErr - 1200) < 100) {
          octaveErrors++;
        } else if (Math.abs(absErr - 1901.955) < 100) {
          twelfthErrors++;
        }
      }
    }
  }

  absErrorsCents.sort((a, b) => a - b);
  const n = absErrorsCents.length;
  const medianAbsErrorCents = n > 0 ? absErrorsCents[Math.floor(n * 0.5)] : Infinity;
  const p95AbsErrorCents = n > 0 ? absErrorsCents[Math.min(n - 1, Math.floor(n * 0.95))] : Infinity;
  const meanAbsErrorCents =
    n > 0 ? absErrorsCents.reduce((acc, v) => acc + v, 0) / n : Infinity;

  return {
    voicedRefFrames,
    unvoicedRefFrames,
    voicedDetectedOnVoicedRef,
    falseVoicedFrames,
    falseVoicedRate: unvoicedRefFrames > 0 ? falseVoicedFrames / unvoicedRefFrames : 0,
    medianAbsErrorCents,
    meanAbsErrorCents,
    p95AbsErrorCents,
    octaveErrorRate: voicedDetectedOnVoicedRef > 0 ? octaveErrors / voicedDetectedOnVoicedRef : 0,
    twelfthErrorRate: voicedDetectedOnVoicedRef > 0 ? twelfthErrors / voicedDetectedOnVoicedRef : 0,
  };
}

/**
 * Measures recovery time (in hops & ms) after a pause ends, or adaptation time
 * after a melodic step starts, until `|1200 * log2(estF0 / targetF0)| <= toleranceCents`.
 */
export function measurePitchTransitionLatency(
  samples: Float32Array,
  sampleRate: number,
  params: Partial<VeludoParameters>,
  eventTimeSec: number,
  targetF0Hz: number,
  toleranceCents: number = 35.0
): { recovered: boolean; latencyHops: number; latencyMs: number } {
  const engine = new VeludoEngine(sampleRate, params);
  engine.setParameters(params, true);

  const hopSize = engine.hopSize;
  const fftSize = engine.fftSize;
  const out = new Float32Array(hopSize);
  const hopMs = (hopSize / sampleRate) * 1000.0;

  let hopsSinceEvent = 0;
  let trackingStarted = false;

  for (let off = 0; off + hopSize <= samples.length; off += hopSize) {
    engine.processBlock(samples.subarray(off, off + hopSize), out, hopSize);
    const centerTimeSec = (off + hopSize - (fftSize >>> 1)) / sampleRate;
    if (centerTimeSec >= eventTimeSec) {
      if (!trackingStarted) {
        trackingStarted = true;
        hopsSinceEvent = 0;
      } else {
        hopsSinceEvent++;
      }

      const est = engine.diagnostics.f0;
      if (est > 0) {
        const errCents = Math.abs(1200 * Math.log2(est / targetF0Hz));
        if (errCents <= toleranceCents) {
          return {
            recovered: true,
            latencyHops: hopsSinceEvent,
            latencyMs: hopsSinceEvent * hopMs,
          };
        }
      }
    }
  }

  return { recovered: false, latencyHops: -1, latencyMs: -1 };
}

/**
 * Evaluates clean signal transparency (undue processing, RMS distortion, and
 * broadband residual energy delta) with latency alignment.
 */
export function evaluateCleanTransparency(
  samples: Float32Array,
  sampleRate: number,
  params: Partial<VeludoParameters>
): CleanTransparencyReport {
  const engine = new VeludoEngine(sampleRate, params);
  engine.setParameters(params, true);

  const latency = engine.latencySamples;
  const hopSize = engine.hopSize;
  const totalLen = samples.length + latency;
  const padded = new Float32Array(totalLen);
  padded.set(samples, 0);
  const rawOut = new Float32Array(totalLen);

  let alphaSum = 0;
  let alphaMax = 0;
  let roughSum = 0;
  let roughMax = 0;
  let affectedBinsSum = 0;
  let frameCount = 0;

  const startCollect = Math.floor(samples.length * 0.2);
  const endCollect = Math.floor(samples.length * 0.9);

  for (let off = 0; off < totalLen; off += hopSize) {
    const count = Math.min(hopSize, totalLen - off);
    engine.processBlock(
      padded.subarray(off, off + count),
      rawOut.subarray(off, off + count),
      count
    );
    if (off >= startCollect && off <= endCollect) {
      const a = engine.diagnostics.effectiveAlpha;
      const r = engine.diagnostics.subHarmonicity;
      alphaSum += a;
      if (a > alphaMax) alphaMax = a;
      roughSum += r;
      if (r > roughMax) roughMax = r;
      // Count affected in-band bins for any algorithm
      const mask = engine.diagnostics.spectralMask;
      const binW = sampleRate / engine.fftSize;
      const kLo = Math.max(1, Math.floor((params.bandLowHz ?? 80) / binW));
      const kHi = Math.min(mask.length - 2, Math.ceil((params.bandHighHz ?? 8000) / binW));
      let aff = 0;
      let tot = 0;
      for (let k = kLo; k <= kHi; k++) {
        tot++;
        if (mask[k] < 0.98) aff++;
      }
      affectedBinsSum += tot > 0 ? (aff / tot) * 100.0 : 0;
      frameCount++;
    }
  }

  const aligned = rawOut.subarray(latency, latency + samples.length);
  const margin = engine.fftSize * 2;
  const rmsErrorDb = computeRmsErrorDb(samples, aligned, margin, samples.length - margin);

  const inRmsDb = computeRmsDb(samples, margin, samples.length - margin);
  const outRmsDb = computeRmsDb(aligned, margin, samples.length - margin);

  return {
    algorithm: (params.algorithm ?? 'B') as SweetnessAlgorithm,
    rmsErrorDb,
    meanEffectiveAlpha: frameCount > 0 ? alphaSum / frameCount : 0,
    maxEffectiveAlpha: alphaMax,
    meanRoughness: frameCount > 0 ? roughSum / frameCount : 0,
    maxRoughness: roughMax,
    residualEnergyDeltaDb: outRmsDb - inRmsDb,
    meanAffectedBinsPct: frameCount > 0 ? affectedBinsSum / frameCount : 0,
  };
}

export interface StemEvaluationReport {
  algorithm: SweetnessAlgorithm;
  amount: number;
  /** Projection-based sub-harmonic reduction in dB (positive = attenuated) */
  subHarmonicReductionDb: number;
  /** Error relative to ideal clean target (harmonic + residual + transient) in dB (lower = closer to clean target) */
  errorToCleanTargetDb: number;
  /** Signal-to-distortion ratio vs clean target (dB, higher = better) */
  sdrVsCleanTargetDb: number;
  /** Harmonic stem preservation delta in dB (0 = untouched) */
  harmonicPreservationDb: number;
  /** Residual/breath stem preservation delta in dB (0 = untouched; negative = attenuated) */
  residualPreservationDb: number;
  /** Mean percentage of in-band bins with G[k] < 0.98 */
  meanAffectedBinsPct: number;
  /** Output RMS minus Input RMS (dB) */
  overallRmsDeltaDb: number;
}

/**
 * Projects processed output onto orthogonal ground-truth stems (harmonic, sub-harmonic,
 * residual breath) to quantify simultaneous roughness removal and desired-component
 * preservation (M2.2 Section 19).
 */
export function evaluateCompositeStems(
  mix: Float32Array,
  harmonicStem: Float32Array,
  subHarmonicStem: Float32Array,
  residualStem: Float32Array,
  transientStem: Float32Array,
  sampleRate: number,
  params: Partial<VeludoParameters>
): StemEvaluationReport {
  const engine = new VeludoEngine(sampleRate, params);
  engine.setParameters(params, true);

  const latency = engine.latencySamples;
  const hopSize = engine.hopSize;
  const totalLen = mix.length + latency;
  const padded = new Float32Array(totalLen);
  padded.set(mix, 0);
  const rawOut = new Float32Array(totalLen);

  let affectedBinsSum = 0;
  let frameCount = 0;
  const startCollect = Math.floor(mix.length * 0.25);
  const endCollect = Math.floor(mix.length * 0.85);
  const binW = sampleRate / engine.fftSize;
  const kLo = Math.max(1, Math.floor((params.bandLowHz ?? 80) / binW));

  for (let off = 0; off < totalLen; off += hopSize) {
    const count = Math.min(hopSize, totalLen - off);
    engine.processBlock(
      padded.subarray(off, off + count),
      rawOut.subarray(off, off + count),
      count
    );
    if (off >= startCollect && off <= endCollect) {
      const mask = engine.diagnostics.spectralMask;
      const kHi = Math.min(mask.length - 2, Math.ceil((params.bandHighHz ?? 8000) / binW));
      let aff = 0;
      let tot = 0;
      for (let k = kLo; k <= kHi; k++) {
        tot++;
        if (mask[k] < 0.98) aff++;
      }
      affectedBinsSum += tot > 0 ? (aff / tot) * 100.0 : 0;
      frameCount++;
    }
  }

  const aligned = rawOut.subarray(latency, latency + mix.length);
  const start = Math.min(mix.length - 1, Math.max(engine.fftSize * 2, Math.floor(mix.length * 0.22)));
  const end = Math.max(start + 1, Math.min(mix.length - engine.fftSize, Math.floor(mix.length * 0.88)));

  let dotH = 0, normH = 0;
  let dotS = 0, normS = 0;
  let dotR = 0, normR = 0;
  let cleanEnergy = 0;
  let cleanErrEnergy = 0;
  let inEnergy = 0;
  let outEnergy = 0;

  for (let i = start; i < end; i++) {
    const y = aligned[i];
    const x = mix[i];
    const h = harmonicStem[i];
    const s = subHarmonicStem[i];
    const r = residualStem[i];
    const tr = transientStem[i];
    const cleanTarget = h + r + tr;

    dotH += y * h;
    normH += h * h;
    dotS += y * s;
    normS += s * s;
    dotR += y * r;
    normR += r * r;

    cleanEnergy += cleanTarget * cleanTarget;
    const err = y - cleanTarget;
    cleanErrEnergy += err * err;
    inEnergy += x * x;
    outEnergy += y * y;
  }

  const gainH = normH > 1e-12 ? Math.abs(dotH / normH) : 1.0;
  const gainS = normS > 1e-12 ? Math.abs(dotS / normS) : 1.0;
  const gainR = normR > 1e-12 ? Math.abs(dotR / normR) : 1.0;

  const subHarmonicReductionDb =
    normS > 1e-12 ? -20.0 * Math.log10(Math.max(1e-4, gainS)) : 0.0;
  const harmonicPreservationDb =
    normH > 1e-12 ? 20.0 * Math.log10(Math.max(1e-4, gainH)) : 0.0;
  const residualPreservationDb =
    normR > 1e-12 ? 20.0 * Math.log10(Math.max(1e-4, gainR)) : 0.0;

  const nEval = Math.max(1, end - start);
  const errorToCleanTargetDb =
    cleanErrEnergy > 1e-18 ? 10.0 * Math.log10(cleanErrEnergy / nEval) : -180.0;
  const sdrVsCleanTargetDb =
    cleanEnergy > 1e-18 && cleanErrEnergy > 1e-18
      ? 10.0 * Math.log10(cleanEnergy / cleanErrEnergy)
      : 60.0;
  const overallRmsDeltaDb =
    inEnergy > 1e-18 && outEnergy > 1e-18 ? 10.0 * Math.log10(outEnergy / inEnergy) : 0.0;

  return {
    algorithm: (params.algorithm ?? 'B') as SweetnessAlgorithm,
    amount: params.amount ?? 50,
    subHarmonicReductionDb,
    errorToCleanTargetDb,
    sdrVsCleanTargetDb,
    harmonicPreservationDb,
    residualPreservationDb,
    meanAffectedBinsPct: frameCount > 0 ? affectedBinsSum / frameCount : 0,
    overallRmsDeltaDb,
  };
}

/**
 * Binary-searches `amount` in `[0, 100]` for a given algorithm so its measured
 * sub-harmonic reduction matches `targetAttenDb` (M2.2 Section 19 matched-attenuation protocol).
 */
export function matchAttenuationAmount(
  mix: Float32Array,
  harmonicStem: Float32Array,
  subHarmonicStem: Float32Array,
  residualStem: Float32Array,
  transientStem: Float32Array,
  sampleRate: number,
  baseParams: Partial<VeludoParameters>,
  targetAttenDb: number,
  iterations: number = 7
): StemEvaluationReport {
  let lo = 0.0;
  let hi = 100.0;
  let best: StemEvaluationReport = evaluateCompositeStems(
    mix,
    harmonicStem,
    subHarmonicStem,
    residualStem,
    transientStem,
    sampleRate,
    { ...baseParams, amount: 50 }
  );

  for (let it = 0; it < iterations; it++) {
    const mid = 0.5 * (lo + hi);
    const res = evaluateCompositeStems(
      mix,
      harmonicStem,
      subHarmonicStem,
      residualStem,
      transientStem,
      sampleRate,
      { ...baseParams, amount: mid }
    );
    if (Math.abs(res.subHarmonicReductionDb - targetAttenDb) < Math.abs(best.subHarmonicReductionDb - targetAttenDb)) {
      best = res;
    }
    if (res.subHarmonicReductionDb < targetAttenDb) {
      lo = mid;
    } else {
      hi = mid;
    }
  }
  return best;
}

/**
 * Computes percentile (0..100) from a sorted ascending array of numbers.
 */
export function percentile(sortedValues: number[], p: number): number {
  if (sortedValues.length === 0) return 0;
  const idx = Math.min(
    sortedValues.length - 1,
    Math.max(0, Math.floor((p / 100) * (sortedValues.length - 1)))
  );
  return sortedValues[idx];
}

export interface MultivariateStemReport extends StemEvaluationReport {
  /** Multivariate least-squares (3x3 Gram inversion) sub-harmonic reduction (dB) */
  lsSubHarmonicReductionDb: number;
  /** Multivariate least-squares harmonic preservation (dB) */
  lsHarmonicPreservationDb: number;
  /** Multivariate least-squares residual preservation (dB) */
  lsResidualPreservationDb: number;
  /** Stem pairwise normalized correlations checking orthogonality */
  corrHarmonicSub: number;
  corrHarmonicResidual: number;
  corrSubResidual: number;
  maxStemCrossCorr: number;
  /** Linear mix reconstruction error ||mix - (h+s+r+tr)|| in dBFS */
  mixReconstructionErrorDb: number;
  /** True when |corr| > 0.05 (warns univariate projection may suffer cross-talk) */
  hasNonTrivialCrossTalk: boolean;
}

function solveSymmetric3x3(
  a00: number,
  a01: number,
  a02: number,
  a11: number,
  a12: number,
  a22: number,
  b0: number,
  b1: number,
  b2: number
): [number, number, number] {
  // Regularize zero-energy stems cleanly to identity diagonal
  const d0 = a00 > 1e-12 ? a00 : 1.0;
  const d1 = a11 > 1e-12 ? a11 : 1.0;
  const d2 = a22 > 1e-12 ? a22 : 1.0;
  const m01 = a00 > 1e-12 && a11 > 1e-12 ? a01 : 0.0;
  const m02 = a00 > 1e-12 && a22 > 1e-12 ? a02 : 0.0;
  const m12 = a11 > 1e-12 && a22 > 1e-12 ? a12 : 0.0;

  const det =
    d0 * (d1 * d2 - m12 * m12) -
    m01 * (m01 * d2 - m12 * m02) +
    m02 * (m01 * m12 - d1 * m02);

  if (!Number.isFinite(det) || Math.abs(det) < 1e-18) {
    return [b0 / d0, b1 / d1, b2 / d2];
  }
  const invDet = 1.0 / det;
  const c00 = (d1 * d2 - m12 * m12) * invDet;
  const c01 = (m02 * m12 - m01 * d2) * invDet;
  const c02 = (m01 * m12 - d1 * m02) * invDet;
  const c11 = (d0 * d2 - m02 * m02) * invDet;
  const c12 = (m01 * m02 - d0 * m12) * invDet;
  const c22 = (d0 * d1 - m01 * m01) * invDet;

  return [
    c00 * b0 + c01 * b1 + c02 * b2,
    c01 * b0 + c11 * b1 + c12 * b2,
    c02 * b0 + c12 * b1 + c22 * b2,
  ];
}

/**
 * Hardened multivariate least-squares stem projection (M2.3 Section 10.1):
 * solves `[H, S, R]^T [H, S, R] * g = [H, S, R]^T y` simultaneously to eliminate cross-talk
 * bias when stems are imperfectly orthogonal (e.g. vibrato or aperiodic roughness), and reports
 * pairwise stem correlations alongside univariate metrics.
 */
export function evaluateCompositeStemsMultivariate(
  mix: Float32Array,
  harmonicStem: Float32Array,
  subHarmonicStem: Float32Array,
  residualStem: Float32Array,
  transientStem: Float32Array,
  sampleRate: number,
  params: Partial<VeludoParameters>
): MultivariateStemReport {
  const base = evaluateCompositeStems(
    mix,
    harmonicStem,
    subHarmonicStem,
    residualStem,
    transientStem,
    sampleRate,
    params
  );

  const engine = new VeludoEngine(sampleRate, params);
  engine.setParameters(params, true);
  const latency = engine.latencySamples;
  const hopSize = engine.hopSize;
  const totalLen = mix.length + latency;
  const padded = new Float32Array(totalLen);
  padded.set(mix, 0);
  const rawOut = new Float32Array(totalLen);
  for (let off = 0; off < totalLen; off += hopSize) {
    const count = Math.min(hopSize, totalLen - off);
    engine.processBlock(
      padded.subarray(off, off + count),
      rawOut.subarray(off, off + count),
      count
    );
  }
  const aligned = rawOut.subarray(latency, latency + mix.length);
  const start = Math.min(mix.length - 1, Math.max(engine.fftSize * 2, Math.floor(mix.length * 0.22)));
  const end = Math.max(start + 1, Math.min(mix.length - engine.fftSize, Math.floor(mix.length * 0.88)));

  let gHH = 0, gSS = 0, gRR = 0;
  let gHS = 0, gHR = 0, gSR = 0;
  let bH = 0, bS = 0, bR = 0;
  let reconErrSq = 0;

  for (let i = start; i < end; i++) {
    const y = aligned[i];
    const h = harmonicStem[i];
    const s = subHarmonicStem[i];
    const r = residualStem[i];
    const tr = transientStem[i];
    gHH += h * h;
    gSS += s * s;
    gRR += r * r;
    gHS += h * s;
    gHR += h * r;
    gSR += s * r;
    bH += y * h;
    bS += y * s;
    bR += y * r;
    const rec = mix[i] - (h + s + r + tr);
    reconErrSq += rec * rec;
  }

  const [lsH, lsS, lsR] = solveSymmetric3x3(gHH, gHS, gHR, gSS, gSR, gRR, bH, bS, bR);

  const corrHarmonicSub = gHH > 1e-12 && gSS > 1e-12 ? gHS / Math.sqrt(gHH * gSS) : 0;
  const corrHarmonicResidual = gHH > 1e-12 && gRR > 1e-12 ? gHR / Math.sqrt(gHH * gRR) : 0;
  const corrSubResidual = gSS > 1e-12 && gRR > 1e-12 ? gSR / Math.sqrt(gSS * gRR) : 0;
  const maxStemCrossCorr = Math.max(
    Math.abs(corrHarmonicSub),
    Math.abs(corrHarmonicResidual),
    Math.abs(corrSubResidual)
  );
  const reconRms = Math.sqrt(reconErrSq / Math.max(1, end - start));

  return {
    ...base,
    lsHarmonicPreservationDb: gHH > 1e-12 ? 20.0 * Math.log10(Math.max(1e-4, Math.abs(lsH))) : 0.0,
    lsSubHarmonicReductionDb: gSS > 1e-12 ? -20.0 * Math.log10(Math.max(1e-4, Math.abs(lsS))) : 0.0,
    lsResidualPreservationDb: gRR > 1e-12 ? 20.0 * Math.log10(Math.max(1e-4, Math.abs(lsR))) : 0.0,
    corrHarmonicSub,
    corrHarmonicResidual,
    corrSubResidual,
    maxStemCrossCorr,
    mixReconstructionErrorDb: reconRms > 1e-15 ? 20.0 * Math.log10(reconRms) : -300.0,
    hasNonTrivialCrossTalk: maxStemCrossCorr > 0.05,
  };
}

export interface DynamicTransitionReport {
  algorithm: SweetnessAlgorithm;
  /** Maximum attenuation (dB) suffered by any newly arrived harmonic bin within 120 ms after jump */
  peakNewHarmonicAttenDb: number;
  /** Mean attenuation (dB) across newly arrived harmonic bins during first 60 ms after jump */
  meanNewHarmonicAttenDb: number;
  /** Recovery time (hops) until all newly arrived harmonic bins return within 0.5 dB of unity */
  recoveryHops: number;
  recoveryMs: number;
  /** Maximum harmonic collision bin count reported by C2 (0 for other modes) */
  maxCollisionBins: number;
  /** Maximum obsolete notch bins reported by C2 (0 for other modes) */
  maxObsoleteNotchBins: number;
}

/**
 * Evaluates dynamic harmonic protection immediately after a step pitch jump from `preJumpF0`
 * to `postJumpF0` at `jumpTimeSec` (M2.3 Section 5.1/5.2).
 */
export function evaluateDynamicTransition(
  samples: Float32Array,
  sampleRate: number,
  params: Partial<VeludoParameters>,
  jumpTimeSec: number,
  postJumpF0: number
): DynamicTransitionReport {
  const engine = new VeludoEngine(sampleRate, params);
  engine.setParameters(params, true);

  const hopSize = engine.hopSize;
  const fftSize = engine.fftSize;
  const binW = sampleRate / fftSize;
  const hopMs = (hopSize / sampleRate) * 1000.0;
  const out = new Float32Array(hopSize);

  let peakAttDb = 0.0;
  let sumAtt60 = 0.0;
  let cnt60 = 0;
  let recoveredHop = -1;
  let maxCol = 0;
  let maxObs = 0;

  // Inspect first 8 harmonics of postJumpF0 below 3500 Hz
  const targetHarmBins: number[] = [];
  for (let m = 1; m <= 8; m++) {
    const f = m * postJumpF0;
    if (f > 3500 || f > sampleRate * 0.44) break;
    targetHarmBins.push(Math.round(f / binW));
  }

  for (let off = 0; off + hopSize <= samples.length; off += hopSize) {
    engine.processBlock(samples.subarray(off, off + hopSize), out, hopSize);
    const centerSec = (off + hopSize - (fftSize >>> 1)) / sampleRate;
    const dtMs = (centerSec - jumpTimeSec) * 1000.0;
    if (dtMs < 0 || dtMs > 160) continue;

    const hopIdx = Math.max(0, Math.round(dtMs / hopMs));
    const mask = engine.diagnostics.spectralMask;
    let frameWorstAttDb = 0.0;

    for (let i = 0; i < targetHarmBins.length; i++) {
      const k = targetHarmBins[i];
      if (k < 1 || k >= mask.length - 1) continue;
      const g = Math.min(mask[k - 1], mask[k], mask[k + 1]);
      const attDb = g < 0.9999 ? -20.0 * Math.log10(Math.max(1e-4, g)) : 0.0;
      if (attDb > frameWorstAttDb) frameWorstAttDb = attDb;
      if (dtMs <= 60) {
        sumAtt60 += attDb;
        cnt60++;
      }
    }

    if (frameWorstAttDb > peakAttDb) peakAttDb = frameWorstAttDb;
    if (engine.diagnostics.c2HarmonicCollisionBins > maxCol) {
      maxCol = engine.diagnostics.c2HarmonicCollisionBins;
    }
    if (engine.diagnostics.c2ObsoleteNotchBins > maxObs) {
      maxObs = engine.diagnostics.c2ObsoleteNotchBins;
    }

    if (recoveredHop < 0 && hopIdx >= 1 && frameWorstAttDb <= 0.5) {
      recoveredHop = hopIdx;
    }
  }

  const finalRecHops = recoveredHop >= 0 ? recoveredHop : Math.ceil(160 / hopMs);
  return {
    algorithm: (params.algorithm ?? 'B') as SweetnessAlgorithm,
    peakNewHarmonicAttenDb: peakAttDb,
    meanNewHarmonicAttenDb: cnt60 > 0 ? sumAtt60 / cnt60 : 0.0,
    recoveryHops: finalRecHops,
    recoveryMs: finalRecHops * hopMs,
    maxCollisionBins: maxCol,
    maxObsoleteNotchBins: maxObs,
  };
}

