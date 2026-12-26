import { describe, expect, it } from 'vitest';
import { renderOffline } from '../audio/OfflineRenderer';
import { encodeWav } from '../audio/WavExporter';
import {
  HarmonicClassifier,
  PEAK_CLASS_HARMONIC,
  PEAK_CLASS_SUB_HARMONIC,
} from '../dsp/analysis/HarmonicClassifier';
import { SpectralPeakDetector } from '../dsp/analysis/SpectralPeakDetector';
import { FFT } from '../dsp/core/FFT';
import { STFT, SupportedFFTSize } from '../dsp/core/STFT';
import { createHannWindow, WindowType } from '../dsp/core/WindowFunctions';
import { DEFAULT_PARAMETERS, VeludoParameters } from '../dsp/engine/Parameters';
import { VeludoEngine } from '../dsp/engine/VeludoEngine';
import { generateSignal } from '../dsp/signals/SignalLabGenerator';

function computeRmsErrorDb(
  a: Float32Array,
  b: Float32Array,
  startIdx: number,
  endIdx: number
): number {
  let errSq = 0;
  let count = 0;
  for (let i = startIdx; i < endIdx; i++) {
    const d = a[i] - b[i];
    errSq += d * d;
    count++;
  }
  const rms = Math.sqrt(errSq / Math.max(1, count));
  return rms > 1e-15 ? 20 * Math.log10(rms) : -300;
}

function measureBinsPowerDb(
  samples: Float32Array,
  sampleRate: number,
  freqs: number[],
  windowStartRatio: number = 0.45
): number {
  const fftSize = 4096;
  const start = Math.floor(samples.length * windowStartRatio);
  const fft = new FFT(fftSize);
  const win = createHannWindow(fftSize);
  const frame = new Float64Array(fftSize);
  for (let i = 0; i < fftSize; i++) {
    frame[i] = samples[start + i] * win[i];
  }
  const re = new Float64Array(fft.numBins);
  const im = new Float64Array(fft.numBins);
  fft.forwardReal(frame, re, im);

  const binWidth = sampleRate / fftSize;
  let power = 0;
  for (const f of freqs) {
    const c = Math.round(f / binWidth);
    for (let k = Math.max(1, c - 2); k <= Math.min(fft.numBins - 2, c + 2); k++) {
      power += re[k] * re[k] + im[k] * im[k];
    }
  }
  return power > 1e-18 ? 10 * Math.log10(power) : -160;
}

describe('VELUDO M1 — DSP Verification Suite (16 Acceptance Criteria)', () => {
  // 1. FFT / IFFT Accuracy
  it('1. FFT/IFFT roundtrip accuracy, Parseval energy, and DC/Nyquist symmetry', () => {
    for (const size of [1024, 2048, 4096] as const) {
      const fft = new FFT(size);
      const input = new Float64Array(size);
      let timeEnergy = 0;
      for (let i = 0; i < size; i++) {
        // Multi-tone + DC offset + Nyquist alternating component
        const s =
          0.15 +
          0.4 * Math.sin((2 * Math.PI * 17 * i) / size) +
          0.25 * Math.cos((2 * Math.PI * 93 * i) / size) +
          0.1 * (i % 2 === 0 ? 1 : -1);
        input[i] = s;
        timeEnergy += s * s;
      }

      const re = new Float64Array(fft.numBins);
      const im = new Float64Array(fft.numBins);
      const recon = new Float64Array(size);

      fft.forwardReal(input, re, im);
      // DC and Nyquist imaginary components must be identically zero
      expect(im[0]).toBe(0);
      expect(im[size / 2]).toBe(0);

      // Parseval's theorem check
      let freqEnergy = re[0] * re[0] + re[size / 2] * re[size / 2];
      for (let k = 1; k < size / 2; k++) {
        freqEnergy += 2 * (re[k] * re[k] + im[k] * im[k]);
      }
      freqEnergy /= size;
      expect(Math.abs(timeEnergy - freqEnergy)).toBeLessThan(1e-8);

      fft.inverseReal(re, im, recon);
      let maxErr = 0;
      for (let i = 0; i < size; i++) {
        const err = Math.abs(input[i] - recon[i]);
        if (err > maxErr) maxErr = err;
      }
      expect(maxErr).toBeLessThan(1e-12);
    }
  });

  // 2. Neutral STFT Reconstruction (< -100 dBFS)
  it('2. Neutral STFT WOLA reconstruction achieves < -100 dBFS RMS error across FFT sizes, windows, and sample rates', () => {
    const configs: Array<{ fftSize: SupportedFFTSize; windowType: WindowType; sr: number }> = [
      { fftSize: 1024, windowType: 'hann', sr: 44100 },
      { fftSize: 2048, windowType: 'kaiser', sr: 44100 },
      { fftSize: 2048, windowType: 'hann', sr: 48000 },
      { fftSize: 2048, windowType: 'kaiser', sr: 48000 },
      { fftSize: 4096, windowType: 'kaiser', sr: 48000 },
    ];

    for (const cfg of configs) {
      const gen = generateSignal({
        type: 'formant_vowel',
        sampleRate: cfg.sr,
        durationSec: 1.0,
        f0: 220,
        subHarmonicLevel: 0.4,
        noiseAmount: 0.05,
        vibratoDepthCents: 20,
        vibratoRateHz: 5,
        spectralEnvelope: 'formant_a',
      });

      const stft = new STFT({
        fftSize: cfg.fftSize,
        hopSize: cfg.fftSize >>> 2,
        windowType: cfg.windowType,
      });

      const total = gen.samples.length + stft.latencySamples;
      const padded = new Float32Array(total);
      padded.set(gen.samples);
      const out = new Float32Array(total);
      stft.processBlock(padded, out, total);

      // Compensate exact latencySamples and exclude boundary edges
      const aligned = out.subarray(stft.latencySamples, stft.latencySamples + gen.samples.length);
      const margin = cfg.fftSize * 2;
      const rmsErrDb = computeRmsErrorDb(
        gen.samples,
        aligned,
        margin,
        gen.samples.length - margin
      );
      expect(rmsErrDb).toBeLessThan(-100);
    }
  });

  // 3. Pitch Detection Accuracy (< 10 cents)
  it('3. Pitch detector achieves < 10 cents error across stationary harmonic test signals (85 Hz - 880 Hz)', () => {
    const sr = 48000;
    const testFreqs = [87.31, 146.83, 220.0, 329.63, 440.0, 659.25, 880.0];

    for (const targetF0 of testFreqs) {
      const gen = generateSignal({
        type: 'pure_harmonic',
        sampleRate: sr,
        durationSec: 0.6,
        f0: targetF0,
        subHarmonicLevel: 0,
        noiseAmount: 0,
        vibratoDepthCents: 0,
        vibratoRateHz: 5,
        spectralEnvelope: 'vocal_slope',
      });

      const engine = new VeludoEngine(sr, { fftSize: 2048, amount: 0 });
      const out = new Float32Array(512);
      const f0Samples: number[] = [];

      for (let off = 0; off + 512 <= gen.samples.length; off += 512) {
        engine.processBlock(gen.samples.subarray(off, off + 512), out, 512);
        if (off > sr * 0.2 && engine.diagnostics.f0 > 0) {
          f0Samples.push(engine.diagnostics.f0);
        }
      }

      expect(f0Samples.length).toBeGreaterThan(5);
      const avgF0 = f0Samples.reduce((a, b) => a + b, 0) / f0Samples.length;
      const errCents = Math.abs(1200 * Math.log2(avgF0 / targetF0));
      expect(errCents).toBeLessThan(10.0);
    }
  });

  // 4. Octave-Error & Sub-Harmonic Disambiguation
  it('4. Distinguishes intended musical fundamental from f0/2 period-doubling and f0/3 period-tripling sub-harmonics', () => {
    const sr = 48000;
    const cases: Array<{ type: 'period_doubling' | 'period_tripling'; f0: number; sub: number }> = [
      { type: 'period_doubling', f0: 220, sub: 0.45 },
      { type: 'period_tripling', f0: 240, sub: 0.5 },
      { type: 'period_doubling', f0: 330, sub: 0.4 },
    ];

    for (const c of cases) {
      const gen = generateSignal({
        type: c.type,
        sampleRate: sr,
        durationSec: 0.8,
        f0: c.f0,
        subHarmonicLevel: c.sub,
        noiseAmount: 0.01,
        vibratoDepthCents: 0,
        vibratoRateHz: 5,
        spectralEnvelope: 'formant_a',
      });

      const engine = new VeludoEngine(sr, { fftSize: 2048, amount: 50 });
      const out = new Float32Array(512);
      const f0Samples: number[] = [];

      for (let off = 0; off + 512 <= gen.samples.length; off += 512) {
        engine.processBlock(gen.samples.subarray(off, off + 512), out, 512);
        if (off > sr * 0.25 && engine.diagnostics.f0 > 0) {
          f0Samples.push(engine.diagnostics.f0);
        }
      }

      expect(f0Samples.length).toBeGreaterThan(5);
      const medianF0 = f0Samples.sort((a, b) => a - b)[Math.floor(f0Samples.length / 2)];
      const errCents = Math.abs(1200 * Math.log2(medianF0 / c.f0));
      // Must lock to F0 (not f0/2 = -1200 cents or f0/3 = -1902 cents!)
      expect(errCents).toBeLessThan(25.0);
    }
  });

  // 5. Harmonic & Sub-Harmonic Classification
  it('5. Classifies primary harmonics and sub-harmonic candidates accurately', () => {
    const sr = 48000;
    const fftSize = 2048;
    const f0 = 220;
    const gen = generateSignal({
      type: 'period_tripling',
      sampleRate: sr,
      durationSec: 0.5,
      f0,
      subHarmonicLevel: 0.5,
      noiseAmount: 0,
      vibratoDepthCents: 0,
      vibratoRateHz: 5,
      spectralEnvelope: 'flat',
    });

    const fft = new FFT(fftSize);
    const win = createHannWindow(fftSize);
    const frame = new Float64Array(fftSize);
    const start = Math.floor(gen.samples.length * 0.4);
    for (let i = 0; i < fftSize; i++) {
      frame[i] = gen.samples[start + i] * win[i];
    }
    const re = new Float64Array(fft.numBins);
    const im = new Float64Array(fft.numBins);
    fft.forwardReal(frame, re, im);

    const detector = new SpectralPeakDetector(fftSize, sr);
    detector.analyze(re, im);

    const classifier = new HarmonicClassifier(fftSize, sr, 2.5);
    classifier.classify(detector, f0, 0.95, 0.95, 0.5, 80, 8000);

    expect(classifier.harmonicCount).toBeGreaterThanOrEqual(8);
    expect(classifier.subHarmonicCount).toBeGreaterThanOrEqual(8);

    // Verify classified harmonics sit close to integer multiples of f0
    for (let i = 0; i < detector.count; i++) {
      const freq = detector.peakFreq[i];
      const cls = classifier.peakClass[i];
      const nearestM = Math.round(freq / f0);
      const dist = Math.abs(freq - nearestM * f0);
      if (cls === PEAK_CLASS_HARMONIC) {
        expect(dist).toBeLessThan(0.25 * f0);
      } else if (cls === PEAK_CLASS_SUB_HARMONIC) {
        expect(dist).toBeGreaterThan(0.15 * f0);
      }
    }
  });

  // 6 & 7. Sub-Harmonic Attenuation (>= 12 dB) & Primary Harmonic Preservation (< 1 dB)
  it('6 & 7. Both Mode A and Mode B attenuate artificial sub-harmonics >= 12 dB while altering primary harmonics < 1 dB', () => {
    const sr = 48000;
    const f0 = 220;
    const testTypes: Array<'period_doubling' | 'period_tripling'> = [
      'period_doubling',
      'period_tripling',
    ];

    for (const sigType of testTypes) {
      const gen = generateSignal({
        type: sigType,
        sampleRate: sr,
        durationSec: 1.2,
        f0,
        subHarmonicLevel: 0.45,
        noiseAmount: 0.0,
        vibratoDepthCents: 0,
        vibratoRateHz: 5,
        spectralEnvelope: 'vocal_slope',
      });

      const harmFreqs = [1, 2, 3, 4, 5, 6].map((m) => m * f0);
      const subFreqs =
        sigType === 'period_doubling'
          ? [1.5, 2.5, 3.5, 4.5, 5.5].map((m) => m * f0)
          : [4 / 3, 5 / 3, 7 / 3, 8 / 3, 10 / 3, 11 / 3].map((m) => m * f0);

      const origHarmDb = measureBinsPowerDb(gen.samples, sr, harmFreqs);
      const origSubDb = measureBinsPowerDb(gen.samples, sr, subFreqs);

      for (const algo of ['A', 'B'] as const) {
        const res = renderOffline(
          gen.samples,
          sr,
          {
            algorithm: algo,
            amount: 100,
            adaptive: 0, // Maximum deterministic processing for acceptance verification
            residualPreserve: 0,
            transientPreserve: 90,
            fftSize: 2048,
            bandLowHz: 80,
            bandHighHz: 8000,
            mix: 100,
            outputGainDb: 0,
            bypass: false,
            deltaListen: false,
            levelMatch: false,
          },
          512,
          true
        );

        const procHarmDb = measureBinsPowerDb(res.samples, sr, harmFreqs);
        const procSubDb = measureBinsPowerDb(res.samples, sr, subFreqs);

        const subAttenDb = origSubDb - procSubDb;
        const harmDeltaDb = Math.abs(procHarmDb - origHarmDb);

        expect(subAttenDb).toBeGreaterThanOrEqual(12.0);
        expect(harmDeltaDb).toBeLessThan(1.0);
      }
    }
  });

  // 8. Residual Content Preservation
  it('8. Preserves broadband residual noise when Residual Preserve is raised', () => {
    const sr = 48000;
    const f0 = 220;
    const gen = generateSignal({
      type: 'harmonic_noise',
      sampleRate: sr,
      durationSec: 1.0,
      f0,
      subHarmonicLevel: 0,
      noiseAmount: 0.25,
      vibratoDepthCents: 0,
      vibratoRateHz: 5,
      spectralEnvelope: 'vocal_slope',
    });

    // Inter-harmonic frequencies where only diffuse breath noise lives
    const noiseProbeFreqs = [1.5, 2.5, 3.5, 4.5, 5.5, 6.5].map((m) => m * f0);

    for (const algo of ['A', 'B'] as const) {
      const lowRes = renderOffline(
        gen.samples,
        sr,
        { algorithm: algo, amount: 100, adaptive: 0, residualPreserve: 0 },
        512,
        true
      );
      const highRes = renderOffline(
        gen.samples,
        sr,
        { algorithm: algo, amount: 100, adaptive: 0, residualPreserve: 100 },
        512,
        true
      );

      const lowNoiseDb = measureBinsPowerDb(lowRes.samples, sr, noiseProbeFreqs);
      const highNoiseDb = measureBinsPowerDb(highRes.samples, sr, noiseProbeFreqs);

      // Residual Preserve = 100% must retain substantially more diffuse noise (> 6 dB more) than 0%
      expect(highNoiseDb - lowNoiseDb).toBeGreaterThan(6.0);
    }
  });

  // 9. Transient Protection
  it('9. Detects sudden broadband transients and reduces effective processing when Transient Preserve is active', () => {
    const sr = 48000;
    const len = sr; // 1.0 s
    const sig = new Float32Array(len);

    // Steady harmonic + sub-harmonic tone for first 0.5s, then sharp broadband transient burst at 0.5s
    const base = generateSignal({
      type: 'period_doubling',
      sampleRate: sr,
      durationSec: 1.0,
      f0: 220,
      subHarmonicLevel: 0.45,
      noiseAmount: 0,
      vibratoDepthCents: 0,
      vibratoRateHz: 5,
      spectralEnvelope: 'vocal_slope',
    });
    sig.set(base.samples);

    // Inject sharp consonant-like plosive impulse at t = 0.5s (10 ms)
    const burstStart = Math.floor(0.5 * sr);
    let seed = 42;
    for (let i = 0; i < Math.floor(0.015 * sr); i++) {
      seed = (seed * 1664525 + 1013904223) >>> 0;
      const white = (seed / 2147483647.5) - 1.0;
      const env = Math.sin((Math.PI * i) / Math.floor(0.015 * sr));
      sig[burstStart + i] += white * env * 0.9;
    }

    const engineProtected = new VeludoEngine(sr, {
      algorithm: 'B',
      amount: 100,
      adaptive: 0,
      transientPreserve: 100,
      attackMs: 20,
      releaseMs: 80,
    });
    const engineUnprotected = new VeludoEngine(sr, {
      algorithm: 'B',
      amount: 100,
      adaptive: 0,
      transientPreserve: 0,
      attackMs: 20,
      releaseMs: 80,
    });

    const outA = new Float32Array(512);
    const outB = new Float32Array(512);
    let maxTransientProb = 0;
    let minAlphaDuringBurstProtected = 1.0;
    let minAlphaDuringBurstUnprotected = 1.0;

    for (let off = 0; off + 512 <= len; off += 512) {
      const chunk = sig.subarray(off, off + 512);
      engineProtected.processBlock(chunk, outA, 512);
      engineUnprotected.processBlock(chunk, outB, 512);

      if (off >= burstStart && off <= burstStart + 3072) {
        if (engineProtected.diagnostics.transientProbability > maxTransientProb) {
          maxTransientProb = engineProtected.diagnostics.transientProbability;
        }
        if (engineProtected.diagnostics.effectiveAlpha < minAlphaDuringBurstProtected) {
          minAlphaDuringBurstProtected = engineProtected.diagnostics.effectiveAlpha;
        }
        if (engineUnprotected.diagnostics.effectiveAlpha < minAlphaDuringBurstUnprotected) {
          minAlphaDuringBurstUnprotected = engineUnprotected.diagnostics.effectiveAlpha;
        }
      }
    }

    expect(maxTransientProb).toBeGreaterThan(0.45);
    expect(minAlphaDuringBurstProtected).toBeLessThan(minAlphaDuringBurstUnprotected);
  });

  // 10. Silence Processing
  it('10. Handles pure silence cleanly with zero pitch, zero voicing, and zero output energy', () => {
    const sr = 48000;
    const silence = new Float32Array(sr * 0.5);
    const engine = new VeludoEngine(sr, { algorithm: 'B', amount: 80 });
    const out = new Float32Array(512);

    for (let off = 0; off + 512 <= silence.length; off += 512) {
      engine.processBlock(silence.subarray(off, off + 512), out, 512);
      for (let i = 0; i < 512; i++) {
        expect(Number.isFinite(out[i])).toBe(true);
        expect(Math.abs(out[i])).toBeLessThan(1e-12);
      }
    }

    expect(engine.diagnostics.f0).toBe(0);
    expect(engine.diagnostics.voicingConfidence).toBeLessThan(0.05);
    expect(engine.diagnostics.effectiveAlpha).toBeLessThan(0.01);
  });

  // 11. Extreme Amplitude Stability
  it('11. Remains numerically stable on ultra-quiet (1e-6) and overdriven (+14 dBFS) signals', () => {
    const sr = 48000;
    const base = generateSignal({
      type: 'period_doubling',
      sampleRate: sr,
      durationSec: 0.4,
      f0: 220,
      subHarmonicLevel: 0.4,
      noiseAmount: 0.05,
      vibratoDepthCents: 15,
      vibratoRateHz: 5,
      spectralEnvelope: 'vocal_slope',
    });

    for (const gain of [1e-6, 1.0, 5.0]) {
      const scaled = new Float32Array(base.samples.length);
      for (let i = 0; i < scaled.length; i++) {
        scaled[i] = base.samples[i] * gain;
      }
      for (const algo of ['A', 'B'] as const) {
        const res = renderOffline(scaled, sr, { algorithm: algo, amount: 100 }, 256, true);
        let maxAbs = 0;
        for (let i = 0; i < res.samples.length; i++) {
          expect(Number.isFinite(res.samples[i])).toBe(true);
          const a = Math.abs(res.samples[i]);
          if (a > maxAbs) maxAbs = a;
        }
        // Output should never explode beyond reasonable bound of input gain
        expect(maxAbs).toBeLessThan(gain * 3.0 + 1e-4);
      }
    }
  });

  // 12. NaN & Infinity Injection Safety
  it('12. Sanitizes NaN and Infinity samples without polluting output stream', () => {
    const sr = 48000;
    const input = new Float32Array(8192);
    for (let i = 0; i < input.length; i++) {
      input[i] = 0.3 * Math.sin((2 * Math.PI * 220 * i) / sr);
    }
    input[1000] = Number.NaN;
    input[2048] = Number.POSITIVE_INFINITY;
    input[3500] = Number.NEGATIVE_INFINITY;

    const engine = new VeludoEngine(sr, { algorithm: 'B', amount: 80 });
    const out = new Float32Array(input.length);
    engine.processBlock(input, out, input.length);

    for (let i = 0; i < out.length; i++) {
      expect(Number.isFinite(out[i])).toBe(true);
    }
  });

  // 13. Determinism
  it('13. Produces bit-exact deterministic output across independent engine instances', () => {
    const sr = 48000;
    const gen = generateSignal({
      type: 'formant_vowel',
      sampleRate: sr,
      durationSec: 0.6,
      f0: 220,
      subHarmonicLevel: 0.45,
      noiseAmount: 0.08,
      vibratoDepthCents: 30,
      vibratoRateHz: 5.5,
      spectralEnvelope: 'formant_a',
    });

    const params: Partial<VeludoParameters> = {
      ...DEFAULT_PARAMETERS,
      algorithm: 'B',
      amount: 75,
      adaptive: 80,
    };

    const run1 = renderOffline(gen.samples, sr, params, 256, true);
    const run2 = renderOffline(gen.samples, sr, params, 256, true);

    expect(run1.samples.length).toBe(run2.samples.length);
    for (let i = 0; i < run1.samples.length; i++) {
      expect(run1.samples[i]).toBe(run2.samples[i]);
    }
  });

  // 14. Arbitrary Block Size Invariance
  it('14. Produces bit-identical output across block sizes (17, 64, 128, 256, 512, 1024)', () => {
    const sr = 48000;
    const gen = generateSignal({
      type: 'period_tripling',
      sampleRate: sr,
      durationSec: 0.5,
      f0: 220,
      subHarmonicLevel: 0.45,
      noiseAmount: 0.05,
      vibratoDepthCents: 0,
      vibratoRateHz: 5,
      spectralEnvelope: 'formant_a',
    });

    const params: Partial<VeludoParameters> = {
      algorithm: 'B',
      amount: 80,
      adaptive: 70,
      fftSize: 2048,
    };

    const ref = renderOffline(gen.samples, sr, params, 512, true);
    for (const blockSize of [17, 64, 128, 256, 1024]) {
      const testRun = renderOffline(gen.samples, sr, params, blockSize, true);
      expect(testRun.samples.length).toBe(ref.samples.length);
      for (let i = 0; i < ref.samples.length; i++) {
        expect(testRun.samples[i]).toBe(ref.samples[i]);
      }
    }
  });

  // 15. Offline vs Real-Time Streaming AudioWorklet Quantum Equivalence
  it('15. Offline rendering is bit-identical to 128-sample AudioWorklet streaming quantum', () => {
    const sr = 48000;
    const gen = generateSignal({
      type: 'period_doubling',
      sampleRate: sr,
      durationSec: 0.5,
      f0: 260,
      subHarmonicLevel: 0.45,
      noiseAmount: 0.03,
      vibratoDepthCents: 0,
      vibratoRateHz: 5,
      spectralEnvelope: 'vocal_slope',
    });

    const params: Partial<VeludoParameters> = {
      algorithm: 'A',
      amount: 65,
      adaptive: 60,
      residualPreserve: 50,
    };

    const offline = renderOffline(gen.samples, sr, params, 512, false);

    // Simulate AudioWorklet 128-sample streaming loop
    const streamEngine = new VeludoEngine(sr, params);
    streamEngine.setCaptureDiagnostics(false);
    streamEngine.setParameters(params, true);
    const streamOut = new Float32Array(gen.samples.length);
    const inQ = new Float32Array(128);
    const outQ = new Float32Array(128);

    for (let off = 0; off < gen.samples.length; off += 128) {
      const count = Math.min(128, gen.samples.length - off);
      inQ.set(gen.samples.subarray(off, off + count), 0);
      streamEngine.processBlock(inQ, outQ, count);
      streamOut.set(outQ.subarray(0, count), off);
    }

    for (let i = 0; i < gen.samples.length; i++) {
      expect(streamOut[i]).toBe(offline.samples[i]);
    }
  });

  // 16. Dry/Wet Latency Alignment, Bypass, Delta Listen & WAV Export
  it('16. Aligns dry/wet latency accurately so neutral Delta Listen < -100 dBFS and Bypass is bit-accurate', () => {
    const sr = 48000;
    const gen = generateSignal({
      type: 'period_tripling',
      sampleRate: sr,
      durationSec: 0.6,
      f0: 220,
      subHarmonicLevel: 0.45,
      noiseAmount: 0.05,
      vibratoDepthCents: 0,
      vibratoRateHz: 5,
      spectralEnvelope: 'formant_a',
    });

    // A) Neutral Delta Listen (Amount=0%, deltaListen=true) -> difference between wet and delayedDry must be < -100 dBFS!
    const neutralDelta = renderOffline(
      gen.samples,
      sr,
      { amount: 0, deltaListen: true, bypass: false, mix: 100, outputGainDb: 0, levelMatch: false },
      256,
      true
    );
    const zeros = new Float32Array(gen.samples.length);
    const margin = 4096;
    const deltaNullDb = computeRmsErrorDb(
      neutralDelta.samples,
      zeros,
      margin,
      gen.samples.length - margin
    );
    expect(deltaNullDb).toBeLessThan(-100);

    // B) Bypass must equal exact latency-aligned dry input (< -120 dBFS error)
    const bypassed = renderOffline(
      gen.samples,
      sr,
      { amount: 100, bypass: true, deltaListen: false, mix: 100, outputGainDb: 0 },
      256,
      true
    );
    const bypassErrDb = computeRmsErrorDb(
      bypassed.samples,
      gen.samples,
      margin,
      gen.samples.length - margin
    );
    expect(bypassErrDb).toBeLessThan(-120);

    // C) Active Delta Listen (Amount=100%, deltaListen=true) must match (processed - delayedDry)
    const processed = renderOffline(
      gen.samples,
      sr,
      { algorithm: 'B', amount: 100, adaptive: 0, deltaListen: false, bypass: false, mix: 100, outputGainDb: 0, levelMatch: false },
      256,
      true
    );
    const activeDelta = renderOffline(
      gen.samples,
      sr,
      { algorithm: 'B', amount: 100, adaptive: 0, deltaListen: true, bypass: false, mix: 100, outputGainDb: 0, levelMatch: false },
      256,
      true
    );
    const expectedDelta = new Float32Array(gen.samples.length);
    for (let i = 0; i < gen.samples.length; i++) {
      expectedDelta[i] = processed.samples[i] - gen.samples[i];
    }
    const deltaMatchDb = computeRmsErrorDb(
      activeDelta.samples,
      expectedDelta,
      margin,
      gen.samples.length - margin
    );
    expect(deltaMatchDb).toBeLessThan(-115);

    // D) WAV encoder produces valid RIFF/WAVE header for 16/24/32-bit
    for (const depth of [16, 24, 32] as const) {
      const wav = encodeWav(processed.samples.subarray(0, 1000), sr, depth);
      const view = new DataView(wav);
      const riff = String.fromCharCode(
        view.getUint8(0),
        view.getUint8(1),
        view.getUint8(2),
        view.getUint8(3)
      );
      const wave = String.fromCharCode(
        view.getUint8(8),
        view.getUint8(9),
        view.getUint8(10),
        view.getUint8(11)
      );
      expect(riff).toBe('RIFF');
      expect(wave).toBe('WAVE');
      expect(view.getUint32(24, true)).toBe(sr);
      expect(view.getUint16(34, true)).toBe(depth);
      expect(wav.byteLength).toBe(44 + 1000 * (depth / 8));
    }
  });
});
