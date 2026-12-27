/**
 * VELUDO M2.1 — Spectral Noise Floor & Peak Detector Equivalence Suite (Section 9)
 *
 * Compares `NoiseFloorReference` (insertion sort) against `NoiseFloorOptimized`
 * (incremental sliding sorted window) and verifies full downstream equivalence across:
 *   - Pure sinusoid, dense harmonic series, white noise, pink noise, synthetic vowels,
 *     broadband transients, closely spaced peaks, silence, constant spectra, and
 *     extreme amplitude range (1e-6 to +14 dBFS).
 *   - All FFT sizes (1024, 2048, 4096) and sample rates (44.1, 48, 96 kHz).
 *   - Metrics: noiseFloor deviation (bit-exact!), peak count, frequency, magnitude,
 *     phase, prominence, bandwidth, HarmonicClassifier labels, ResidualPreserver diffuse
 *     ratio, RoughnessEstimator SHF/energySubHarmonicity, and AdaptiveController alpha.
 */

import { describe, expect, it } from 'vitest';
import { HarmonicClassifier } from '../dsp/analysis/HarmonicClassifier';
import { RoughnessEstimator } from '../dsp/analysis/RoughnessEstimator';
import { SpectralPeakDetector } from '../dsp/analysis/SpectralPeakDetector';
import { NoiseFloorOptimized } from '../dsp/analysis/spectral/NoiseFloorOptimized';
import { NoiseFloorReference } from '../dsp/analysis/spectral/NoiseFloorReference';
import { FFT } from '../dsp/core/FFT';
import { createWindow } from '../dsp/core/WindowFunctions';
import { AdaptiveController } from '../dsp/processing/AdaptiveController';
import { ResidualPreserver } from '../dsp/processing/ResidualPreserver';
import { generateSignal, SignalLabConfig } from '../dsp/signals/SignalLabGenerator';

function analyzeSpectrum(
  fft: FFT,
  win: Float64Array,
  samples: Float32Array,
  offset: number
): { re: Float64Array; im: Float64Array } {
  const n = fft.size;
  const frame = new Float64Array(n);
  for (let i = 0; i < n; i++) {
    frame[i] = (samples[offset + i] ?? 0) * win[i];
  }
  const re = new Float64Array(fft.numBins);
  const im = new Float64Array(fft.numBins);
  fft.forwardReal(frame, re, im);
  return { re, im };
}

describe('M2.1 — Optimized Spectral Noise Floor Equivalence (Sections 8 & 9)', () => {
  it('produces bit-exact 25th-percentile noise floor across all FFT sizes, sample rates, edges, ties, and extreme ranges', () => {
    const configs = [
      { sr: 44100, fftSize: 1024 },
      { sr: 48000, fftSize: 1024 },
      { sr: 44100, fftSize: 2048 },
      { sr: 48000, fftSize: 2048 },
      { sr: 44100, fftSize: 4096 },
      { sr: 48000, fftSize: 4096 },
      { sr: 96000, fftSize: 4096 },
    ];

    for (const c of configs) {
      const numBins = (c.fftSize >>> 1) + 1;
      const binWidthHz = c.sr / c.fftSize;
      const hw = Math.max(6, Math.min(18, Math.round(180 / binWidthHz)));

      const ref = new NoiseFloorReference(numBins, hw);
      const opt = new NoiseFloorOptimized(numBins, hw);

      const floorRef = new Float64Array(numBins);
      const floorOpt = new Float64Array(numBins);

      // Synthetic edge spectra: silence, constant ties, monotonic ramp, reverse ramp,
      // closely spaced spikes, extreme dynamic range, and deterministic pseudo-random spectrum
      const spectra: Array<{ name: string; mag: Float64Array }> = [];

      spectra.push({ name: 'silence', mag: new Float64Array(numBins) });
      spectra.push({ name: 'constant_ties', mag: new Float64Array(numBins).fill(0.12345) });

      const rampUp = new Float64Array(numBins);
      const rampDown = new Float64Array(numBins);
      const closeSpikes = new Float64Array(numBins);
      const extremeRange = new Float64Array(numBins);
      const pseudoRand = new Float64Array(numBins);

      let seed = 987654321 >>> 0;
      for (let k = 0; k < numBins; k++) {
        rampUp[k] = k * 0.01;
        rampDown[k] = (numBins - k) * 0.01;
        // Closely spaced narrow peaks with low diffuse floor
        closeSpikes[k] = k % 3 === 0 ? 50.0 : k % 5 === 0 ? 12.0 : 0.02;
        // Extreme dynamic range (1e-6 to 1e+3)
        extremeRange[k] = k % 17 === 0 ? 1e3 : k % 7 === 0 ? 1e-6 : 1e-3 * (1 + (k % 4));
        seed = (1664525 * seed + 1013904223) >>> 0;
        pseudoRand[k] = (seed / 0xffffffff) * 10.0;
      }

      spectra.push({ name: 'ramp_up', mag: rampUp });
      spectra.push({ name: 'ramp_down', mag: rampDown });
      spectra.push({ name: 'close_spikes', mag: closeSpikes });
      spectra.push({ name: 'extreme_range', mag: extremeRange });
      spectra.push({ name: 'pseudo_random', mag: pseudoRand });

      for (const s of spectra) {
        ref.estimate(s.mag, floorRef);
        opt.estimate(s.mag, floorOpt);

        for (let k = 0; k < numBins; k++) {
          expect(
            floorOpt[k],
            `Mismatch at bin ${k} (${s.name}, sr=${c.sr}, fft=${c.fftSize})`
          ).toBe(floorRef[k]);
        }
      }
    }
  });

  it('preserves peak detection, harmonic classification, diffuse ratio, SHF, and adaptive alpha across all spectral signal types', () => {
    const sr = 48000;
    const fftSize = 2048;
    const hopSize = 512;
    const fft = new FFT(fftSize);
    const win = createWindow('kaiser', fftSize, 6.0);

    const cases: Array<{ name: string; cfg: SignalLabConfig; f0Ref: number }> = [
      {
        name: 'sinusoid',
        f0Ref: 440,
        cfg: {
          type: 'pure_harmonic',
          sampleRate: sr,
          durationSec: 0.4,
          f0: 440,
          subHarmonicLevel: 0,
          noiseAmount: 0,
          vibratoDepthCents: 0,
          vibratoRateHz: 5,
          spectralEnvelope: 'flat',
          seed: 201,
        },
      },
      {
        name: 'dense_harmonic_tripling',
        f0Ref: 130,
        cfg: {
          type: 'period_tripling',
          sampleRate: sr,
          durationSec: 0.4,
          f0: 130,
          subHarmonicLevel: 0.45,
          noiseAmount: 0.03,
          vibratoDepthCents: 0,
          vibratoRateHz: 5,
          spectralEnvelope: 'vocal_slope',
          seed: 202,
        },
      },
      {
        name: 'white_noise',
        f0Ref: 0,
        cfg: {
          type: 'white_noise',
          sampleRate: sr,
          durationSec: 0.4,
          f0: 220,
          subHarmonicLevel: 0,
          noiseAmount: 1,
          vibratoDepthCents: 0,
          vibratoRateHz: 5,
          spectralEnvelope: 'flat',
          seed: 203,
        },
      },
      {
        name: 'pink_noise',
        f0Ref: 0,
        cfg: {
          type: 'pink_noise',
          sampleRate: sr,
          durationSec: 0.4,
          f0: 220,
          subHarmonicLevel: 0,
          noiseAmount: 1,
          vibratoDepthCents: 0,
          vibratoRateHz: 5,
          spectralEnvelope: 'flat',
          seed: 204,
        },
      },
      {
        name: 'synthetic_vowel_rough',
        f0Ref: 220,
        cfg: {
          type: 'formant_vowel',
          sampleRate: sr,
          durationSec: 0.4,
          f0: 220,
          subHarmonicLevel: 0.45,
          noiseAmount: 0.08,
          vibratoDepthCents: 25,
          vibratoRateHz: 5.5,
          spectralEnvelope: 'formant_a',
          seed: 205,
        },
      },
      {
        name: 'rapid_transition',
        f0Ref: 220,
        cfg: {
          type: 'rapid_transition',
          sampleRate: sr,
          durationSec: 0.4,
          f0: 220,
          subHarmonicLevel: 0.3,
          noiseAmount: 0.05,
          vibratoDepthCents: 0,
          vibratoRateHz: 5,
          spectralEnvelope: 'formant_e',
          seed: 206,
        },
      },
    ];

    for (const item of cases) {
      const sig = generateSignal(item.cfg);
      const detRef = new SpectralPeakDetector(fftSize, sr, 'reference');
      const detOpt = new SpectralPeakDetector(fftSize, sr, 'optimized');

      const clsRef = new HarmonicClassifier(fftSize, sr, 3.5);
      const clsOpt = new HarmonicClassifier(fftSize, sr, 3.5);

      const roughRef = new RoughnessEstimator(fftSize, sr, 3500.0);
      const roughOpt = new RoughnessEstimator(fftSize, sr, 3500.0);

      const resRef = new ResidualPreserver(fftSize, sr);
      const resOpt = new ResidualPreserver(fftSize, sr);

      const eacRef = new AdaptiveController(hopSize, sr);
      const eacOpt = new AdaptiveController(hopSize, sr);

      for (let off = 2048; off + fftSize <= sig.samples.length; off += hopSize) {
        const { re, im } = analyzeSpectrum(fft, win, sig.samples, off);
        detRef.analyze(re, im);
        detOpt.analyze(re, im);

        // 1. Bit-exact noiseFloor
        for (let k = 0; k < detRef.numBins; k++) {
          expect(detOpt.noiseFloor[k]).toBe(detRef.noiseFloor[k]);
        }

        // 2. Peak count, frequency, magnitude, phase, prominence, bandwidth
        expect(detOpt.count).toBe(detRef.count);
        for (let p = 0; p < detRef.count; p++) {
          expect(detOpt.peakBin[p]).toBe(detRef.peakBin[p]);
          expect(Math.abs(detOpt.peakFreq[p] - detRef.peakFreq[p])).toBeLessThan(1e-10);
          expect(Math.abs(detOpt.peakMag[p] - detRef.peakMag[p])).toBeLessThan(1e-10);
          expect(detOpt.peakPhase[p]).toBe(detRef.peakPhase[p]);
          expect(Math.abs(detOpt.peakProminenceDb[p] - detRef.peakProminenceDb[p])).toBeLessThan(
            1e-10
          );
          expect(detOpt.peakBandwidthBins[p]).toBe(detRef.peakBandwidthBins[p]);
        }

        // 3. Downstream HarmonicClassifier, ResidualPreserver, RoughnessEstimator, AdaptiveController
        const isVoiced = item.f0Ref > 0;
        const pConf = isVoiced ? 0.95 : 0.0;
        const vConf = isVoiced ? 0.95 : 0.0;

        clsRef.classify(detRef, item.f0Ref, pConf, vConf, 0.5, 80, 8000);
        clsOpt.classify(detOpt, item.f0Ref, pConf, vConf, 0.5, 80, 8000);

        expect(clsOpt.harmonicCount).toBe(clsRef.harmonicCount);
        expect(clsOpt.subHarmonicCount).toBe(clsRef.subHarmonicCount);
        for (let p = 0; p < detRef.count; p++) {
          expect(clsOpt.peakClass[p]).toBe(clsRef.peakClass[p]);
        }

        resRef.computeDiffuseRatio(detRef.magnitude, detRef.noiseFloor);
        resOpt.computeDiffuseRatio(detOpt.magnitude, detOpt.noiseFloor);
        for (let k = 0; k < detRef.numBins; k++) {
          expect(resOpt.diffuseRatio[k]).toBe(resRef.diffuseRatio[k]);
        }

        roughRef.analyze(detRef, clsRef, item.f0Ref, vConf, 'shf');
        roughOpt.analyze(detOpt, clsOpt, item.f0Ref, vConf, 'shf');
        expect(Math.abs(roughOpt.shf - roughRef.shf)).toBeLessThan(1e-11);
        expect(Math.abs(roughOpt.energySubHarmonicity - roughRef.energySubHarmonicity)).toBeLessThan(
          1e-11
        );

        const alphaRef = eacRef.update(
          0.5,
          0.75,
          0.5,
          0.9,
          30,
          120,
          roughRef.subHarmonicity,
          pConf,
          vConf,
          0.95,
          0.0
        );
        const alphaOpt = eacOpt.update(
          0.5,
          0.75,
          0.5,
          0.9,
          30,
          120,
          roughOpt.subHarmonicity,
          pConf,
          vConf,
          0.95,
          0.0
        );
        expect(Math.abs(alphaOpt - alphaRef)).toBeLessThan(1e-11);
      }
    }
  });
});
