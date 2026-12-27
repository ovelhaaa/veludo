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
import { VeludoParameters } from '../engine/Parameters';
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
  algorithm: 'A' | 'B';
  rmsErrorDb: number;
  meanEffectiveAlpha: number;
  maxEffectiveAlpha: number;
  meanRoughness: number;
  maxRoughness: number;
  residualEnergyDeltaDb: number;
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
      frameCount++;
    }
  }

  const aligned = rawOut.subarray(latency, latency + samples.length);
  const margin = engine.fftSize * 2;
  const rmsErrorDb = computeRmsErrorDb(samples, aligned, margin, samples.length - margin);

  const inRmsDb = computeRmsDb(samples, margin, samples.length - margin);
  const outRmsDb = computeRmsDb(aligned, margin, samples.length - margin);

  return {
    algorithm: (params.algorithm ?? 'B') as 'A' | 'B',
    rmsErrorDb,
    meanEffectiveAlpha: frameCount > 0 ? alphaSum / frameCount : 0,
    maxEffectiveAlpha: alphaMax,
    meanRoughness: frameCount > 0 ? roughSum / frameCount : 0,
    maxRoughness: roughMax,
    residualEnergyDeltaDb: outRmsDb - inRmsDb,
  };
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
