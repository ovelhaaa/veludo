/**
 * VELUDO M2.2 — Section 5.2: Numerical Precision Investigation of Optimized FFT-YIN
 *
 * Tests edge cases specifically requested in M2.2 Section 5.2:
 *  1. Near-constant signals (tiny linear ramps / sub-noise variations)
 *  2. Dominant DC components (pure DC & DC + periodic signal)
 *  3. Small oscillations riding on a large DC offset (down to -120 dB AC/DC ratio)
 *  4. Near-exact integer period cancellation (lag = integer samples)
 *  5. Large dynamic range signals (1e-6 to 1e+3 and intra-frame 100 dB step)
 */

import { describe, expect, it } from 'vitest';
import { PitchDetector } from '../dsp/analysis/PitchDetector';
import { YinDifferenceFFT } from '../dsp/analysis/pitch/YinDifferenceFFT';
import { YinDifferenceReference } from '../dsp/analysis/pitch/YinDifferenceReference';

describe('M2.2 Section 5.2 — FFT-YIN Numerical Precision Edge Cases', () => {
  const sr = 48000;
  const fftSize = 2048;
  const maxLag = Math.floor(fftSize * 0.62);
  const winSize = fftSize - maxLag;

  function runBoth(frame: Float64Array) {
    const ref = new YinDifferenceReference(fftSize);
    const opt = new YinDifferenceFFT(fftSize, maxLag);
    const dRef = new Float64Array(maxLag + 2);
    const cRef = new Float64Array(maxLag + 2);
    const dOpt = new Float64Array(maxLag + 2);
    const cOpt = new Float64Array(maxLag + 2);
    ref.compute(frame, maxLag, winSize, dRef, cRef);
    opt.compute(frame, maxLag, winSize, dOpt, cOpt);
    return { dRef, cRef, dOpt, cOpt };
  }

  it('handles pure DC and near-constant signals without NaN or false periodicity', () => {
    const pureDc = new Float64Array(fftSize).fill(5.0);
    const { dRef, cRef, dOpt, cOpt } = runBoth(pureDc);
    for (let tau = 1; tau <= maxLag; tau++) {
      expect(Number.isFinite(dOpt[tau])).toBe(true);
      expect(Number.isFinite(cOpt[tau])).toBe(true);
      expect(dOpt[tau]).toBe(0);
      expect(cOpt[tau]).toBe(1);
      expect(dRef[tau]).toBe(0);
      expect(cRef[tau]).toBe(1);
    }

    // Near-constant tiny ramp: x[n] = 1.0 + 1e-4 * (n / N)
    const nearConst = new Float64Array(fftSize);
    for (let i = 0; i < fftSize; i++) {
      nearConst[i] = 1.0 + 1e-4 * (i / fftSize);
    }
    const rampRes = runBoth(nearConst);
    let maxCmndfErr = 0;
    for (let tau = 1; tau <= maxLag; tau++) {
      expect(Number.isFinite(rampRes.dOpt[tau])).toBe(true);
      expect(Number.isFinite(rampRes.cOpt[tau])).toBe(true);
      const err = Math.abs(rampRes.cOpt[tau] - rampRes.cRef[tau]);
      if (err > maxCmndfErr) maxCmndfErr = err;
    }
    expect(maxCmndfErr).toBeLessThan(1e-5);
  });

  it('tracks small periodic oscillations riding on a dominant DC offset', () => {
    const f0 = 240.0; // exact integer period = 200 samples @ 48 kHz
    const acAmps = [1e-1, 1e-3, 1e-5]; // -20 dB, -60 dB, -100 dB relative to DC=1.0
    const dummyMag = new Float64Array((fftSize >>> 1) + 1);

    for (const ac of acAmps) {
      const frame = new Float64Array(fftSize);
      for (let i = 0; i < fftSize; i++) {
        frame[i] = 1.0 + ac * Math.sin((2 * Math.PI * f0 * i) / sr);
      }
      const { cRef, cOpt } = runBoth(frame);
      // True minimum must appear cleanly at tau = 200 (exact period)
      expect(cRef[200]).toBeLessThan(1e-6);
      expect(cOpt[200]).toBeLessThan(1e-4);
      // Non-period lag tau = 100 (half period) must stay clearly elevated (> 1.0)
      expect(cOpt[100]).toBeGreaterThan(1.0);
      expect(Math.abs(cOpt[100] - cRef[100])).toBeLessThan(1e-3);

      // Verify PitchDetector agrees on F0 across both backends
      const detRef = new PitchDetector({ sampleRate: sr, fftSize, backend: 'reference' });
      const detOpt = new PitchDetector({ sampleRate: sr, fftSize, backend: 'optimized' });
      detRef.detect(frame, dummyMag, dummyMag.length);
      detOpt.detect(frame, dummyMag, dummyMag.length);
      expect(Math.abs(detOpt.f0 - detRef.f0)).toBeLessThan(0.5);
    }
  });

  it('tracks ultra-small AC/DC (-140 dB) accurately after DC-centered FFT and preserves exact integer period curvature', () => {
    // With conditional DC-centering (N*mean^2 > 0.5*rawEnergy), even AC = 1e-7 on DC = 1.0 (-140 dB)
    // recovers the exact lag 200 minimum cleanly without catastrophic cancellation!
    const frame = new Float64Array(fftSize);
    for (let i = 0; i < fftSize; i++) {
      frame[i] = 1.0 + 1e-7 * Math.sin((2 * Math.PI * 240.0 * i) / sr);
    }
    const { dOpt, cOpt, cRef } = runBoth(frame);
    for (let tau = 1; tau <= maxLag; tau++) {
      expect(Number.isFinite(dOpt[tau])).toBe(true);
      expect(dOpt[tau]).toBeGreaterThanOrEqual(0);
      expect(Number.isFinite(cOpt[tau])).toBe(true);
    }
    expect(cOpt[200]).toBeLessThan(1e-4);
    expect(Math.abs(cOpt[100] - cRef[100])).toBeLessThan(1e-4);

    // Exact integer period without DC (240 Hz -> period = 200 samples, 480 Hz -> 100 samples)
    for (const exactF0 of [120, 240, 480]) {
      const exactPeriod = Math.round(sr / exactF0);
      const clean = new Float64Array(fftSize);
      for (let i = 0; i < fftSize; i++) {
        clean[i] =
          0.6 * Math.sin((2 * Math.PI * exactF0 * i) / sr) +
          0.3 * Math.sin((2 * Math.PI * 2 * exactF0 * i) / sr);
      }
      const res = runBoth(clean);
      expect(res.dOpt[exactPeriod]).toBeGreaterThanOrEqual(0);
      expect(res.dOpt[exactPeriod]).toBeLessThan(1e-9);
      expect(res.cOpt[exactPeriod]).toBeLessThan(1e-9);
      // Adjacent lags (exactPeriod +/- 1) must NOT be zeroed out (parabolic curvature preserved!)
      expect(res.dOpt[exactPeriod - 1]).toBeGreaterThan(1e-3);
      expect(res.dOpt[exactPeriod + 1]).toBeGreaterThan(1e-3);
      const relErrLeft =
        Math.abs(res.dOpt[exactPeriod - 1] - res.dRef[exactPeriod - 1]) /
        res.dRef[exactPeriod - 1];
      const relErrRight =
        Math.abs(res.dOpt[exactPeriod + 1] - res.dRef[exactPeriod + 1]) /
        res.dRef[exactPeriod + 1];
      expect(relErrLeft).toBeLessThan(1e-10);
      expect(relErrRight).toBeLessThan(1e-10);
    }
  });

  it('preserves accuracy across extreme dynamic ranges (1e-6 to 1e+3 and 100 dB intra-frame step)', () => {
    for (const gain of [1e-6, 1e-3, 1.0, 1e3]) {
      const frame = new Float64Array(fftSize);
      for (let i = 0; i < fftSize; i++) {
        frame[i] = gain * Math.sin((2 * Math.PI * 220.0 * i) / sr);
      }
      const { cRef, cOpt } = runBoth(frame);
      let maxErr = 0;
      for (let tau = 20; tau <= maxLag; tau++) {
        const err = Math.abs(cOpt[tau] - cRef[tau]);
        if (err > maxErr) maxErr = err;
      }
      expect(maxErr).toBeLessThan(1e-9);
    }

    // Intra-frame 100 dB step: quiet first half (1e-5), loud second half (1.0).
    // Float64 FFT roundoff is O(eps * E_total) ~ 1e-13 vs local quiet energy ~1e-9 -> ~1e-4 CMNDF bound.
    const stepFrame = new Float64Array(fftSize);
    for (let i = 0; i < fftSize; i++) {
      const g = i < fftSize / 2 ? 1e-5 : 1.0;
      stepFrame[i] = g * Math.sin((2 * Math.PI * 220.0 * i) / sr);
    }
    const stepRes = runBoth(stepFrame);
    let maxStepErr = 0;
    for (let tau = 20; tau <= maxLag; tau++) {
      expect(Number.isFinite(stepRes.cOpt[tau])).toBe(true);
      const err = Math.abs(stepRes.cOpt[tau] - stepRes.cRef[tau]);
      if (err > maxStepErr) maxStepErr = err;
    }
    expect(maxStepErr).toBeLessThan(1e-3);
  });
});
