/**
 * VELUDO M2.1 — Mathematical Equivalence Test Suite for FFT-Accelerated YIN (Section 7)
 *
 * Compares `YinDifferenceReference` (direct O(W * maxLag)) against `YinDifferenceFFT`
 * (O(M log M) exact linear cross-correlation + prefix squared-energy sums) across:
 *   - Impulses, constants (DC), pure sines, harmonic series, deterministic noise,
 *     period-doubling (f0/2), period-tripling (f0/3), vibrato, glissando,
 *     formant-dominated vowels, missing fundamental, voiced/unvoiced alternations,
 *     silence, ultra-quiet (1e-6), and overdriven (+14 dBFS) signals.
 *   - All FFT sizes (1024, 2048, 4096), sample rates (44.1, 48, 96 kHz), and dynamic
 *     runtime pitch range changes.
 *
 * Verifies equivalence on:
 *   1. d(tau) (maximum absolute & relative error)
 *   2. cmndf(tau) (maximum absolute error)
 *   3. Local minima positions
 *   4. Generated candidate frequencies
 *   5. Winning candidate & refined F0
 *   6. Confidence & octaveAmbiguity flag
 *   7. Downstream PitchTracker output across multi-frame trajectories
 */

import { describe, expect, it } from 'vitest';
import { PitchDetector } from '../dsp/analysis/PitchDetector';
import { PitchTracker } from '../dsp/analysis/PitchTracker';
import { YinDifferenceFFT } from '../dsp/analysis/pitch/YinDifferenceFFT';
import { YinDifferenceReference } from '../dsp/analysis/pitch/YinDifferenceReference';
import { FFT } from '../dsp/core/FFT';
import { createWindow } from '../dsp/core/WindowFunctions';
import { generateSignal, SignalLabConfig } from '../dsp/signals/SignalLabGenerator';

function seededNoiseFrame(n: number, seed: number, scale: number = 0.3): Float64Array {
  const out = new Float64Array(n);
  let s = seed >>> 0;
  for (let i = 0; i < n; i++) {
    s = (1664525 * s + 1013904223) >>> 0;
    out[i] = ((s / 0xffffffff) * 2.0 - 1.0) * scale;
  }
  return out;
}

function computeMagSpectrum(fft: FFT, window: Float64Array, timeFrame: Float64Array): Float64Array {
  const n = fft.size;
  const windowed = new Float64Array(n);
  for (let i = 0; i < n; i++) {
    windowed[i] = timeFrame[i] * window[i];
  }
  const re = new Float64Array(fft.numBins);
  const im = new Float64Array(fft.numBins);
  fft.forwardReal(windowed, re, im);
  const mag = new Float64Array(fft.numBins);
  for (let k = 0; k < fft.numBins; k++) {
    mag[k] = Math.hypot(re[k], im[k]);
  }
  return mag;
}

function findCmndfMinima(cmndf: Float64Array, minLag: number, maxLag: number): number[] {
  const mins: number[] = [];
  for (let tau = minLag + 1; tau < maxLag; tau++) {
    const v = cmndf[tau];
    if (v < cmndf[tau - 1] && v <= cmndf[tau + 1] && v < 0.72) {
      mins.push(tau);
    }
  }
  return mins;
}

describe('M2.1 — FFT-Accelerated YIN Mathematical Equivalence (Sections 6 & 7)', () => {
  it('matches direct d(tau) and cmndf(tau) to machine precision on canonical edge and test frames across FFT 1024/2048/4096', () => {
    for (const fftSize of [1024, 2048, 4096] as const) {
      const maxLag = Math.floor(fftSize * 0.62);
      const W = fftSize - maxLag;
      const ref = new YinDifferenceReference(fftSize);
      const opt = new YinDifferenceFFT(fftSize, maxLag);

      const diffRef = new Float64Array(maxLag + 2);
      const cmndfRef = new Float64Array(maxLag + 2);
      const diffOpt = new Float64Array(maxLag + 2);
      const cmndfOpt = new Float64Array(maxLag + 2);

      // Build diverse analytical test frames
      const impulse = new Float64Array(fftSize);
      impulse[0] = 1.0;

      const delayedImpulse = new Float64Array(fftSize);
      delayedImpulse[Math.floor(fftSize * 0.37)] = -0.85;

      const constantDc = new Float64Array(fftSize).fill(0.42);
      const silence = new Float64Array(fftSize);

      const pureSine = new Float64Array(fftSize);
      const tinySine = new Float64Array(fftSize);
      const loudSine = new Float64Array(fftSize);
      const harmonicPlusDc = new Float64Array(fftSize);
      for (let i = 0; i < fftSize; i++) {
        const t = i / 48000;
        const s = Math.sin(2 * Math.PI * 220 * t);
        pureSine[i] = 0.5 * s;
        tinySine[i] = 1e-6 * s;
        loudSine[i] = 5.0 * s; // ~ +14 dBFS
        harmonicPlusDc[i] =
          0.35 +
          0.4 * Math.sin(2 * Math.PI * 196 * t) +
          0.25 * Math.sin(2 * Math.PI * 392 * t + 0.7) +
          0.15 * Math.sin(2 * Math.PI * 588 * t + 1.3);
      }

      const noise = seededNoiseFrame(fftSize, 424242, 0.35);

      const frames: Array<{ name: string; data: Float64Array }> = [
        { name: 'impulse_0', data: impulse },
        { name: 'impulse_mid', data: delayedImpulse },
        { name: 'constant_dc', data: constantDc },
        { name: 'silence', data: silence },
        { name: 'pure_sine', data: pureSine },
        { name: 'tiny_sine_1e-6', data: tinySine },
        { name: 'loud_sine_+14dBFS', data: loudSine },
        { name: 'harmonic_plus_dc', data: harmonicPlusDc },
        { name: 'deterministic_noise', data: noise },
      ];

      for (const f of frames) {
        ref.compute(f.data, maxLag, W, diffRef, cmndfRef);
        opt.compute(f.data, maxLag, W, diffOpt, cmndfOpt);

        let maxDiffRef = 0;
        for (let tau = 0; tau <= maxLag; tau++) {
          if (diffRef[tau] > maxDiffRef) maxDiffRef = diffRef[tau];
        }
        const scaleRef = Math.max(1e-18, maxDiffRef);

        let maxAbsDiffErr = 0;
        let maxAbsCmndfErr = 0;
        for (let tau = 0; tau <= maxLag; tau++) {
          expect(Number.isFinite(diffOpt[tau])).toBe(true);
          expect(Number.isFinite(cmndfOpt[tau])).toBe(true);
          expect(diffOpt[tau]).toBeGreaterThanOrEqual(0);
          const dErr = Math.abs(diffOpt[tau] - diffRef[tau]);
          const cErr = Math.abs(cmndfOpt[tau] - cmndfRef[tau]);
          if (dErr > maxAbsDiffErr) maxAbsDiffErr = dErr;
          if (cErr > maxAbsCmndfErr) maxAbsCmndfErr = cErr;
        }

        const relDiffErr = maxAbsDiffErr / scaleRef;
        expect(relDiffErr, `${f.name} @ FFT ${fftSize} relDiffErr=${relDiffErr}`).toBeLessThan(1e-10);
        expect(maxAbsCmndfErr, `${f.name} @ FFT ${fftSize} cmndfErr=${maxAbsCmndfErr}`).toBeLessThan(
          1e-9
        );
      }
    }
  });

  it('produces identical local minima, candidates, winning F0, confidence, octaveAmbiguity, and PitchTracker trajectories across all vocal signal classes', () => {
    const sr = 48000;
    const fftSize = 2048;
    const hopSize = 512;
    const fft = new FFT(fftSize);
    const win = createWindow('kaiser', fftSize, 6.0);

    const configs: Array<{ name: string; cfg: SignalLabConfig }> = [
      {
        name: 'pure_harmonic_220',
        cfg: {
          type: 'pure_harmonic',
          sampleRate: sr,
          durationSec: 0.6,
          f0: 220,
          subHarmonicLevel: 0,
          noiseAmount: 0,
          vibratoDepthCents: 0,
          vibratoRateHz: 5,
          spectralEnvelope: 'vocal_slope',
          seed: 101,
        },
      },
      {
        name: 'period_doubling_f0_2',
        cfg: {
          type: 'period_doubling',
          sampleRate: sr,
          durationSec: 0.6,
          f0: 220,
          subHarmonicLevel: 0.45,
          noiseAmount: 0.02,
          vibratoDepthCents: 0,
          vibratoRateHz: 5,
          spectralEnvelope: 'formant_a',
          seed: 102,
        },
      },
      {
        name: 'period_tripling_f0_3',
        cfg: {
          type: 'period_tripling',
          sampleRate: sr,
          durationSec: 0.6,
          f0: 220,
          subHarmonicLevel: 0.45,
          noiseAmount: 0.02,
          vibratoDepthCents: 0,
          vibratoRateHz: 5,
          spectralEnvelope: 'formant_a',
          seed: 103,
        },
      },
      {
        name: 'vibrato_wide',
        cfg: {
          type: 'vibrato',
          sampleRate: sr,
          durationSec: 0.6,
          f0: 260,
          subHarmonicLevel: 0,
          noiseAmount: 0.01,
          vibratoDepthCents: 80,
          vibratoRateHz: 5.8,
          spectralEnvelope: 'formant_e',
          seed: 104,
        },
      },
      {
        name: 'octave_jump_transition',
        cfg: {
          type: 'octave_jump',
          sampleRate: sr,
          durationSec: 0.8,
          f0: 165,
          subHarmonicLevel: 0.2,
          noiseAmount: 0.02,
          vibratoDepthCents: 0,
          vibratoRateHz: 5,
          spectralEnvelope: 'formant_a',
          seed: 105,
        },
      },
      {
        name: 'formant_vowel_rough',
        cfg: {
          type: 'formant_vowel',
          sampleRate: sr,
          durationSec: 0.6,
          f0: 240,
          subHarmonicLevel: 0.4,
          noiseAmount: 0.05,
          vibratoDepthCents: 25,
          vibratoRateHz: 5.2,
          spectralEnvelope: 'formant_i',
          seed: 106,
        },
      },
      {
        name: 'missing_fundamental',
        cfg: {
          type: 'missing_fundamental',
          sampleRate: sr,
          durationSec: 0.6,
          f0: 185,
          subHarmonicLevel: 0,
          noiseAmount: 0,
          vibratoDepthCents: 0,
          vibratoRateHz: 5,
          spectralEnvelope: 'formant_a',
          seed: 107,
        },
      },
      {
        name: 'voiced_unvoiced_alt',
        cfg: {
          type: 'voiced_unvoiced_alt',
          sampleRate: sr,
          durationSec: 1.0,
          f0: 220,
          subHarmonicLevel: 0.4,
          noiseAmount: 0.03,
          vibratoDepthCents: 0,
          vibratoRateHz: 5,
          spectralEnvelope: 'formant_a',
          seed: 108,
        },
      },
    ];

    for (const item of configs) {
      const sig = generateSignal(item.cfg);
      const detRef = new PitchDetector({
        sampleRate: sr,
        fftSize,
        minFreqHz: 65,
        maxFreqHz: 1500,
        backend: 'reference',
      });
      const detOpt = new PitchDetector({
        sampleRate: sr,
        fftSize,
        minFreqHz: 65,
        maxFreqHz: 1500,
        backend: 'optimized',
      });
      const trkRef = new PitchTracker();
      const trkOpt = new PitchTracker();

      const frame = new Float64Array(fftSize);
      const bounds = detRef.getActiveLagBounds();

      for (let off = 0; off + fftSize <= sig.samples.length; off += hopSize) {
        for (let i = 0; i < fftSize; i++) {
          frame[i] = sig.samples[off + i];
        }
        const mag = computeMagSpectrum(fft, win, frame);

        detRef.detect(frame, mag, fft.numBins);
        detOpt.detect(frame, mag, fft.numBins);

        // Local minima positions match
        const minsRef = findCmndfMinima(detRef.getLastCmndfBuffer(), bounds.minLag, bounds.maxLag);
        const minsOpt = findCmndfMinima(detOpt.getLastCmndfBuffer(), bounds.minLag, bounds.maxLag);
        expect(minsOpt, `${item.name} local minima mismatch`).toEqual(minsRef);

        // Candidates & scores match
        expect(detOpt.candidateCount, `${item.name} candidateCount`).toBe(detRef.candidateCount);
        for (let c = 0; c < detRef.candidateCount; c++) {
          expect(Math.abs(detOpt.candidateFreq[c] - detRef.candidateFreq[c])).toBeLessThan(1e-7);
          expect(Math.abs(detOpt.candidateScore[c] - detRef.candidateScore[c])).toBeLessThan(1e-7);
        }

        // Winning F0, confidence, hasPitch, octaveAmbiguity
        expect(detOpt.hasPitch).toBe(detRef.hasPitch);
        expect(detOpt.octaveAmbiguity).toBe(detRef.octaveAmbiguity);
        expect(Math.abs(detOpt.f0 - detRef.f0)).toBeLessThan(1e-6);
        expect(Math.abs(detOpt.confidence - detRef.confidence)).toBeLessThan(1e-7);

        // Downstream PitchTracker trajectory equivalence
        trkRef.update({
          hasPitch: detRef.hasPitch,
          f0: detRef.f0,
          confidence: detRef.confidence,
          candidateCount: detRef.candidateCount,
          candidateFreq: detRef.candidateFreq,
          candidateScore: detRef.candidateScore,
          candidatePeriodicity: detRef.candidatePeriodicity,
        });
        trkOpt.update({
          hasPitch: detOpt.hasPitch,
          f0: detOpt.f0,
          confidence: detOpt.confidence,
          candidateCount: detOpt.candidateCount,
          candidateFreq: detOpt.candidateFreq,
          candidateScore: detOpt.candidateScore,
          candidatePeriodicity: detOpt.candidatePeriodicity,
        });

        expect(Math.abs(trkOpt.f0 - trkRef.f0)).toBeLessThan(1e-6);
        expect(Math.abs(trkOpt.confidence - trkRef.confidence)).toBeLessThan(1e-7);
        expect(Math.abs(trkOpt.stability - trkRef.stability)).toBeLessThan(1e-7);
      }
    }
  });

  it('remains equivalent across 44.1 / 48 / 96 kHz sample rates and dynamic setFrequencyRange() changes', () => {
    const cases = [
      { sr: 44100, fftSize: 1024, f0: 220, minHz: 80, maxHz: 1200 },
      { sr: 48000, fftSize: 2048, f0: 110, minHz: 55, maxHz: 1800 },
      { sr: 96000, fftSize: 4096, f0: 330, minHz: 65, maxHz: 2000 },
    ] as const;

    for (const c of cases) {
      const fft = new FFT(c.fftSize);
      const win = createWindow('kaiser', c.fftSize, 6.0);
      const sig = generateSignal({
        type: 'period_tripling',
        sampleRate: c.sr,
        durationSec: 0.25,
        f0: c.f0,
        subHarmonicLevel: 0.4,
        noiseAmount: 0.02,
        vibratoDepthCents: 0,
        vibratoRateHz: 5,
        spectralEnvelope: 'vocal_slope',
        seed: 777,
      });

      const detRef = new PitchDetector({ sampleRate: c.sr, fftSize: c.fftSize, backend: 'reference' });
      const detOpt = new PitchDetector({ sampleRate: c.sr, fftSize: c.fftSize, backend: 'optimized' });

      // Apply dynamic runtime frequency range changes without reallocation
      detRef.setFrequencyRange(c.minHz, c.maxHz);
      detOpt.setFrequencyRange(c.minHz, c.maxHz);

      const frame = new Float64Array(c.fftSize);
      for (let i = 0; i < c.fftSize; i++) {
        frame[i] = sig.samples[i + Math.floor(c.sr * 0.05)];
      }
      const mag = computeMagSpectrum(fft, win, frame);

      detRef.detect(frame, mag, fft.numBins);
      detOpt.detect(frame, mag, fft.numBins);

      expect(detOpt.hasPitch).toBe(detRef.hasPitch);
      expect(Math.abs(detOpt.f0 - detRef.f0)).toBeLessThan(1e-6);
      expect(Math.abs(detOpt.confidence - detRef.confidence)).toBeLessThan(1e-7);
    }

    // Continuous harmonic glissando (140 Hz -> 440 Hz over 0.5 s @ 48 kHz)
    const sr = 48000;
    const fftSize = 2048;
    const fft = new FFT(fftSize);
    const win = createWindow('kaiser', fftSize, 6.0);
    const totalLen = Math.floor(sr * 0.5);
    const gliss = new Float64Array(totalLen);
    let phase = 0.0;
    for (let i = 0; i < totalLen; i++) {
      const f = 140.0 * Math.pow(440.0 / 140.0, i / totalLen);
      phase += (2.0 * Math.PI * f) / sr;
      gliss[i] =
        0.4 * Math.sin(phase) +
        0.25 * Math.sin(2.0 * phase) +
        0.15 * Math.sin(3.0 * phase);
    }
    const detRefG = new PitchDetector({ sampleRate: sr, fftSize, backend: 'reference' });
    const detOptG = new PitchDetector({ sampleRate: sr, fftSize, backend: 'optimized' });
    const frame = new Float64Array(fftSize);
    for (let off = 0; off + fftSize <= totalLen; off += 512) {
      for (let i = 0; i < fftSize; i++) frame[i] = gliss[off + i];
      const mag = computeMagSpectrum(fft, win, frame);
      detRefG.detect(frame, mag, fft.numBins);
      detOptG.detect(frame, mag, fft.numBins);
      expect(detOptG.hasPitch).toBe(detRefG.hasPitch);
      expect(Math.abs(detOptG.f0 - detRefG.f0)).toBeLessThan(1e-6);
      expect(Math.abs(detOptG.confidence - detRefG.confidence)).toBeLessThan(1e-7);
    }
  });
});
