import { describe, expect, it } from 'vitest';
import { renderOffline } from '../audio/OfflineRenderer';
import { PitchDetector } from '../dsp/analysis/PitchDetector';
import { PitchObservation, PitchTracker } from '../dsp/analysis/PitchTracker';
import {
  computeRmsErrorDb,
  evaluateCleanTransparency,
  evaluatePitchTracking,
  measureIndividualPartials,
  measurePitchTransitionLatency,
} from '../dsp/analysis/ValidationMetrics';
import { SupportedFFTSize } from '../dsp/core/STFT';
import { DEFAULT_PARAMETERS, VeludoParameters } from '../dsp/engine/Parameters';
import { VeludoEngine } from '../dsp/engine/VeludoEngine';
import {
  generateSignal,
  getReferenceF0AtTime,
  SignalLabConfig,
} from '../dsp/signals/SignalLabGenerator';

function makeObs(
  f0: number,
  confidence: number,
  candidates: Array<{ f0: number; score: number }> = []
): PitchObservation {
  const candidateFreq = new Float64Array(8);
  const candidateScore = new Float64Array(8);
  const candidatePeriodicity = new Float64Array(8);
  for (let i = 0; i < Math.min(8, candidates.length); i++) {
    candidateFreq[i] = candidates[i].f0;
    candidateScore[i] = candidates[i].score;
    candidatePeriodicity[i] = Math.min(1, Math.max(0, candidates[i].score));
  }
  return {
    hasPitch: Number.isFinite(f0) && f0 > 0 && candidates.length > 0,
    f0,
    confidence,
    candidateCount: Math.min(8, candidates.length),
    candidateFreq,
    candidateScore,
    candidatePeriodicity,
  };
}

describe('M1.1 — PitchTracker Hardening (Section 4)', () => {
  it('resets circular buffer cleanly after short and long sequences followed by pauses', () => {
    const tracker = new PitchTracker();

    // Short sequence (2 frames) before 5-frame pause
    for (let i = 0; i < 2; i++) {
      tracker.update(makeObs(220, 0.9, [{ f0: 220, score: 0.9 }]));
      expect(Number.isFinite(tracker.f0)).toBe(true);
      expect(Number.isFinite(tracker.stability)).toBe(true);
    }
    for (let i = 0; i < 5; i++) {
      tracker.update(makeObs(0, 0, []));
      expect(Number.isFinite(tracker.f0)).toBe(true);
      expect(Number.isFinite(tracker.stability)).toBe(true);
      expect(Number.isFinite(tracker.confidence)).toBe(true);
    }
    expect(tracker.f0).toBe(0);
    expect(tracker.stability).toBe(0);

    // Resume on same note (220 Hz) — must recover immediately with finite stability
    tracker.update(makeObs(220, 0.92, [{ f0: 220, score: 0.92 }]));
    expect(tracker.f0).toBeCloseTo(220, 3);
    expect(tracker.stability).toBeGreaterThanOrEqual(0);
    expect(tracker.stability).toBeLessThanOrEqual(1);

    // Long sequence (18 frames, wrapping circular buffer multiple times) before pause
    for (let i = 0; i < 18; i++) {
      tracker.update(makeObs(220 + (i % 2) * 0.5, 0.9, [{ f0: 220, score: 0.9 }]));
      expect(Number.isFinite(tracker.stability)).toBe(true);
    }
    expect(tracker.stability).toBeGreaterThan(0.8);

    // Pause for 6 frames -> complete reset
    for (let i = 0; i < 6; i++) {
      tracker.update(makeObs(0, 0, []));
    }
    expect(tracker.f0).toBe(0);
    expect(tracker.stability).toBe(0);

    // Resume on a different note (440 Hz) — must NOT be dragged toward old 220 Hz history
    tracker.update(makeObs(440, 0.9, [{ f0: 440, score: 0.9 }]));
    expect(tracker.f0).toBeCloseTo(440, 3);
    tracker.update(makeObs(440, 0.9, [{ f0: 440, score: 0.9 }]));
    expect(tracker.f0).toBeCloseTo(440, 3);
    expect(tracker.stability).toBeGreaterThan(0.85);
  });

  it('survives rapid voiced/unvoiced alternation and 500+ detect/lose cycles without NaN or state contamination', () => {
    const tracker = new PitchTracker();

    for (let cycle = 0; cycle < 600; cycle++) {
      const note = 110 * Math.pow(2, (cycle % 24) / 12);
      const voicedFrames = 1 + (cycle % 7);
      const unvoicedFrames = 1 + (cycle % 6);

      for (let v = 0; v < voicedFrames; v++) {
        tracker.update(makeObs(note, 0.85, [{ f0: note, score: 0.85 }]));
        expect(Number.isFinite(tracker.f0)).toBe(true);
        expect(Number.isFinite(tracker.confidence)).toBe(true);
        expect(Number.isFinite(tracker.stability)).toBe(true);
        expect(tracker.confidence).toBeGreaterThanOrEqual(0);
        expect(tracker.confidence).toBeLessThanOrEqual(1);
        expect(tracker.stability).toBeGreaterThanOrEqual(0);
        expect(tracker.stability).toBeLessThanOrEqual(1);
      }

      for (let u = 0; u < unvoicedFrames; u++) {
        tracker.update(makeObs(0, 0, []));
        expect(Number.isFinite(tracker.f0)).toBe(true);
        expect(Number.isFinite(tracker.stability)).toBe(true);
        expect(Number.isFinite(tracker.confidence)).toBe(true);
      }
    }
  });

  it('rejects non-finite, zero, and negative values injected into PitchObservation safely', () => {
    const tracker = new PitchTracker();

    // Prime tracker with valid note
    for (let i = 0; i < 4; i++) {
      tracker.update(makeObs(261.63, 0.9, [{ f0: 261.63, score: 0.9 }]));
    }

    const malformedInputs: PitchObservation[] = [
      makeObs(Number.NaN, 0.9, [{ f0: Number.NaN, score: 0.9 }]),
      makeObs(Number.POSITIVE_INFINITY, 0.9, [{ f0: Number.POSITIVE_INFINITY, score: 0.9 }]),
      makeObs(Number.NEGATIVE_INFINITY, Number.NaN, [{ f0: -200, score: Number.POSITIVE_INFINITY }]),
      makeObs(-150, 0.95, [{ f0: -150, score: 0.95 }, { f0: 0, score: 1.0 }]),
      makeObs(0, 1.5, [{ f0: 0, score: 0.99 }]),
      makeObs(220, Number.NaN, [{ f0: 220, score: Number.NaN }]),
    ];

    for (const bad of malformedInputs) {
      tracker.update(bad);
      expect(Number.isFinite(tracker.f0)).toBe(true);
      expect(Number.isFinite(tracker.confidence)).toBe(true);
      expect(Number.isFinite(tracker.stability)).toBe(true);
      expect(tracker.f0).toBeGreaterThanOrEqual(0);
      expect(tracker.confidence).toBeGreaterThanOrEqual(0);
      expect(tracker.confidence).toBeLessThanOrEqual(1);
      expect(tracker.stability).toBeGreaterThanOrEqual(0);
      expect(tracker.stability).toBeLessThanOrEqual(1);
    }

    // Must recover cleanly on next valid voiced frames
    for (let i = 0; i < 6; i++) {
      tracker.update(makeObs(330, 0.92, [{ f0: 330, score: 0.92 }]));
    }
    expect(Math.abs(1200 * Math.log2(tracker.f0 / 330))).toBeLessThan(20);
    expect(tracker.stability).toBeGreaterThan(0.7);
  });
});

describe('M1.1 — PitchDetector Bounds, Multi-SR & Challenging Signals (Section 5)', () => {
  it('separates requested, supported, and effective frequency bounds across FFT sizes and sample rates', () => {
    // 48 kHz / FFT 1024: maxBufferLag = floor(1024 * 0.62) = 634 -> supportedMin ~ 75.71 Hz
    const det1024 = new PitchDetector({
      fftSize: 1024,
      sampleRate: 48000,
      minFreqHz: 55,
      maxFreqHz: 1600,
    });
    expect(det1024.requestedMinFreqHz).toBe(55);
    expect(det1024.supportedMinFreqHz).toBeGreaterThan(70);
    expect(det1024.effectiveMinFreqHz).toBeCloseTo(det1024.supportedMinFreqHz, 6);
    expect(det1024.isRangeClamped).toBe(true);

    // 48 kHz / FFT 2048: maxBufferLag = floor(2048 * 0.62) = 1269 -> supportedMin ~ 37.82 Hz
    const det2048 = new PitchDetector({
      fftSize: 2048,
      sampleRate: 48000,
      minFreqHz: 55,
      maxFreqHz: 1600,
    });
    expect(det2048.isRangeClamped).toBe(false);
    expect(det2048.effectiveMinFreqHz).toBe(55);
    expect(det2048.effectiveMaxFreqHz).toBe(1600);

    // 96 kHz / FFT 1024: maxBufferLag = 634 -> supportedMin ~ 151.4 Hz
    const det96k = new PitchDetector({
      fftSize: 1024,
      sampleRate: 96000,
      minFreqHz: 65,
      maxFreqHz: 2000,
    });
    expect(det96k.supportedMinFreqHz).toBeGreaterThan(145);
    expect(det96k.isRangeClamped).toBe(true);

    // Dynamic range update at runtime without reallocation
    det2048.setFrequencyRange(100, 2000);
    expect(det2048.effectiveMinFreqHz).toBe(100);
    expect(det2048.effectiveMaxFreqHz).toBe(2000);
    expect(det2048.isRangeClamped).toBe(false);

    // Requesting below physical floor clamps transparently
    det2048.setFrequencyRange(20, 2000);
    expect(det2048.isRangeClamped).toBe(true);
    expect(det2048.effectiveMinFreqHz).toBeGreaterThanOrEqual(det2048.supportedMinFreqHz);
  });

  it('tracks fundamentals across bass to high soprano (55 Hz – 1760 Hz) across 44.1 / 48 / 96 kHz', () => {
    const cases: Array<{ sr: number; fftSize: SupportedFFTSize; f0: number; maxErrCents: number }> = [
      { sr: 48000, fftSize: 4096, f0: 55.0, maxErrCents: 15 },
      { sr: 48000, fftSize: 4096, f0: 65.41, maxErrCents: 15 },
      { sr: 48000, fftSize: 2048, f0: 82.41, maxErrCents: 12 },
      { sr: 44100, fftSize: 2048, f0: 110.0, maxErrCents: 10 },
      { sr: 44100, fftSize: 1024, f0: 220.0, maxErrCents: 12 },
      { sr: 48000, fftSize: 2048, f0: 440.0, maxErrCents: 10 },
      { sr: 48000, fftSize: 2048, f0: 1046.5, maxErrCents: 12 },
      { sr: 96000, fftSize: 4096, f0: 220.0, maxErrCents: 12 },
      { sr: 96000, fftSize: 4096, f0: 1318.5, maxErrCents: 15 },
    ];

    for (const c of cases) {
      const gen = generateSignal({
        type: 'pure_harmonic',
        sampleRate: c.sr,
        durationSec: 0.7,
        f0: c.f0,
        subHarmonicLevel: 0,
        noiseAmount: 0,
        vibratoDepthCents: 0,
        vibratoRateHz: 5,
        spectralEnvelope: 'vocal_slope',
      });

      const report = evaluatePitchTracking(
        gen.samples,
        c.sr,
        {
          fftSize: c.fftSize,
          amount: 0,
          minPitchHz: 50,
          maxPitchHz: 2000,
          bandLowHz: Math.min(80, Math.floor(c.f0 * 0.85)),
        },
        () => c.f0,
        0.15
      );
      expect(report.voicedDetectedOnVoicedRef).toBeGreaterThan(3);
      expect(report.medianAbsErrorCents).toBeLessThan(c.maxErrCents);
      expect(report.octaveErrorRate).toBe(0);
    }
  });

  it('tracks missing-fundamental formant-dominated vowels and octave-jump / pause recovery phrases', () => {
    const sr = 48000;

    // 1) Missing fundamental (m=1 zeroed out, formant_a emphasizes F1=730 / F2=1090)
    const missingFund = generateSignal({
      type: 'missing_fundamental',
      sampleRate: sr,
      durationSec: 0.8,
      f0: 185,
      subHarmonicLevel: 0,
      noiseAmount: 0,
      vibratoDepthCents: 0,
      vibratoRateHz: 5,
      spectralEnvelope: 'formant_a',
    });
    const mfReport = evaluatePitchTracking(
      missingFund.samples,
      sr,
      { fftSize: 2048, amount: 50 },
      () => 185,
      0.15
    );
    expect(mfReport.medianAbsErrorCents).toBeLessThan(15);
    expect(mfReport.octaveErrorRate).toBeLessThan(0.05);

    // 2) Legitimate octave jump + pause recovery
    const octCfg: SignalLabConfig = {
      type: 'octave_jump',
      sampleRate: sr,
      durationSec: 2.0,
      f0: 220,
      subHarmonicLevel: 0,
      noiseAmount: 0,
      vibratoDepthCents: 0,
      vibratoRateHz: 5,
      spectralEnvelope: 'formant_a',
    };
    const octSig = generateSignal(octCfg);
    // Adaptation to upward octave jump at t = 0.5s (220 -> 440 Hz)
    const jumpAdapt = measurePitchTransitionLatency(
      octSig.samples,
      sr,
      { fftSize: 2048, amount: 50 },
      0.5,
      440,
      35
    );
    expect(jumpAdapt.recovered).toBe(true);
    expect(jumpAdapt.latencyMs).toBeLessThan(120);

    // Recovery after silence pause at t = 1.2s (target 275 Hz)
    const pauseRec = measurePitchTransitionLatency(
      octSig.samples,
      sr,
      { fftSize: 2048, amount: 50 },
      1.2,
      275,
      35
    );
    expect(pauseRec.recovered).toBe(true);
    expect(pauseRec.latencyMs).toBeLessThan(120);

    // 3) False voiced detection rate on pure broadband noise must remain ~0
    const white = generateSignal({
      type: 'white_noise',
      sampleRate: sr,
      durationSec: 0.8,
      f0: 220,
      subHarmonicLevel: 0,
      noiseAmount: 1,
      vibratoDepthCents: 0,
      vibratoRateHz: 5,
      spectralEnvelope: 'flat',
    });
    const noiseReport = evaluatePitchTracking(
      white.samples,
      sr,
      { fftSize: 2048, amount: 50 },
      () => 0,
      0.1
    );
    expect(noiseReport.falseVoicedRate).toBeLessThan(0.05);
  });
});

describe('M1.1 — Telemetry Invariance & State/Parameter Transitions (Sections 7 & 9)', () => {
  it('produces bit-identical audio across full, scalar, and off telemetry modes', () => {
    const sr = 48000;
    const gen = generateSignal({
      type: 'period_tripling',
      sampleRate: sr,
      durationSec: 0.5,
      f0: 220,
      subHarmonicLevel: 0.45,
      noiseAmount: 0.05,
      vibratoDepthCents: 20,
      vibratoRateHz: 5,
      spectralEnvelope: 'formant_a',
    });

    const runWithTelemetry = (mode: 'full' | 'scalar' | 'off'): Float32Array => {
      const engine = new VeludoEngine(sr, { algorithm: 'B', amount: 80, adaptive: 65 });
      engine.setTelemetryMode(mode);
      engine.setParameters({ algorithm: 'B', amount: 80, adaptive: 65 }, true);
      const out = new Float32Array(gen.samples.length);
      for (let off = 0; off < gen.samples.length; off += 128) {
        const n = Math.min(128, gen.samples.length - off);
        engine.processBlock(gen.samples.subarray(off, off + n), out.subarray(off, off + n), n);
      }
      return out;
    };

    const fullOut = runWithTelemetry('full');
    const scalarOut = runWithTelemetry('scalar');
    const offOut = runWithTelemetry('off');

    for (let i = 0; i < fullOut.length; i++) {
      expect(scalarOut[i]).toBe(fullOut[i]);
      expect(offOut[i]).toBe(fullOut[i]);
    }
  });

  it('isolates Mode B spectralMask state across repeated Mode A <-> Mode B switches', () => {
    const sr = 48000;
    const gen = generateSignal({
      type: 'period_tripling',
      sampleRate: sr,
      durationSec: 1.0,
      f0: 220,
      subHarmonicLevel: 0.45,
      noiseAmount: 0.04,
      vibratoDepthCents: 0,
      vibratoRateHz: 5,
      spectralEnvelope: 'formant_a',
    });

    const engine = new VeludoEngine(sr, {
      algorithm: 'B',
      amount: 90,
      adaptive: 0,
      residualPreserve: 10,
    });
    engine.setParameters({ algorithm: 'B', amount: 90, adaptive: 0, residualPreserve: 10 }, true);

    const out = new Float32Array(gen.samples.length);
    const blockSize = 128;
    let maxStepJump = 0;
    let prevSample = 0;
    let invalidMaskCount = 0;
    let nonFiniteOutCount = 0;

    // Toggle algorithm A <-> B every 16 quanta (~42 ms)
    for (let q = 0, off = 0; off < gen.samples.length; q++, off += blockSize) {
      if (q > 0 && q % 16 === 0) {
        const nextAlgo: 'A' | 'B' = (q / 16) % 2 === 0 ? 'B' : 'A';
        engine.setParameters({ algorithm: nextAlgo });
      }
      const n = Math.min(blockSize, gen.samples.length - off);
      engine.processBlock(gen.samples.subarray(off, off + n), out.subarray(off, off + n), n);

      // Verify appliedGainView / diagnostics remain finite and bounded
      const mask = engine.diagnostics.spectralMask;
      for (let k = 0; k < mask.length; k++) {
        const m = mask[k];
        if (!Number.isFinite(m) || m < 0 || m > 2.0) {
          invalidMaskCount++;
        }
      }

      for (let i = 0; i < n; i++) {
        const s = out[off + i];
        if (!Number.isFinite(s)) {
          nonFiniteOutCount++;
        } else {
          const jump = Math.abs(s - prevSample);
          if (jump > maxStepJump) maxStepJump = jump;
          prevSample = s;
        }
      }
    }

    expect(invalidMaskCount).toBe(0);
    expect(nonFiniteOutCount).toBe(0);
    // No catastrophic spikes/explosions across repeated switches
    expect(maxStepJump).toBeLessThan(1.2);
  });

  it('enforces conservative structural lock during active streaming and re-aligns latency cleanly when stopped', () => {
    const sr = 48000;
    const engine = new VeludoEngine(sr, { fftSize: 2048, windowType: 'kaiser', amount: 0 });
    expect(engine.fftSize).toBe(2048);
    expect(engine.latencySamples).toBe(2048);

    // Engage structural lock (active transport)
    engine.setStructuralLock(true);
    engine.setParameters({ fftSize: 4096, windowType: 'hann', amount: 60 });
    // Structural changes must be ignored while locked, non-structural params still apply!
    expect(engine.fftSize).toBe(2048);
    expect(engine.getParameters().fftSize).toBe(2048);
    expect(engine.getParameters().windowType).toBe('kaiser');
    expect(engine.getParameters().amount).toBe(60);

    // Unlock (transport stopped) -> structural change succeeds and dry/wet latency aligns
    engine.setStructuralLock(false);
    engine.setParameters({ fftSize: 1024, windowType: 'hann', amount: 0, deltaListen: true }, true);
    expect(engine.fftSize).toBe(1024);
    expect(engine.latencySamples).toBe(1024);

    // Verify neutral Delta Listen after reconfiguration is still < -100 dBFS
    const gen = generateSignal({
      type: 'pure_harmonic',
      sampleRate: sr,
      durationSec: 0.4,
      f0: 220,
      subHarmonicLevel: 0,
      noiseAmount: 0,
      vibratoDepthCents: 0,
      vibratoRateHz: 5,
      spectralEnvelope: 'vocal_slope',
    });
    const out = new Float32Array(gen.samples.length);
    engine.processBlock(gen.samples, out, gen.samples.length);
    const zeros = new Float32Array(gen.samples.length);
    const deltaDb = computeRmsErrorDb(out, zeros, 2048, gen.samples.length - 1024);
    expect(deltaDb).toBeLessThan(-100);
  });
});

describe('M1.1 — Individual Partial Metrics & Mode B Selectivity Audit (Sections 10 & 12)', () => {
  it('verifies every individual primary harmonic (< 1.5 dB) and individual sub-harmonic attenuation on period tripling', () => {
    const sr = 48000;
    const f0 = 220;
    const gen = generateSignal({
      type: 'period_tripling',
      sampleRate: sr,
      durationSec: 1.0,
      f0,
      subHarmonicLevel: 0.45,
      noiseAmount: 0,
      vibratoDepthCents: 0,
      vibratoRateHz: 5,
      spectralEnvelope: 'vocal_slope',
    });

    for (const algo of ['A', 'B'] as const) {
      const rendered = renderOffline(
        gen.samples,
        sr,
        {
          algorithm: algo,
          amount: 100,
          adaptive: 0,
          residualPreserve: 0,
          fftSize: 2048,
        },
        512,
        true
      );
      const report = measureIndividualPartials(gen.samples, rendered.samples, sr, f0, 3, 0.45, 2500);
      expect(report.harmonics.length).toBeGreaterThanOrEqual(8);
      expect(report.subHarmonics.length).toBeGreaterThanOrEqual(12);
      // Individual harmonic worst-case check (not masked by averaging)
      expect(report.harmonicMaxAbsDeltaDb).toBeLessThan(1.5);
      // Individual sub-harmonic mean and minimum attenuation
      expect(report.subHarmonicMeanAttenDb).toBeGreaterThan(15.0);
      expect(report.subHarmonicMinAttenDb).toBeGreaterThan(10.0);
    }
  });

  it('audits Mode B selectivity on wide vibrato (100 cents) and harmonic + breath noise', () => {
    const sr = 48000;

    // Wide vibrato (100 cents, 6 Hz) without sub-harmonics under default adaptive params
    const wideVib = generateSignal({
      type: 'vibrato',
      sampleRate: sr,
      durationSec: 1.2,
      f0: 260,
      subHarmonicLevel: 0,
      noiseAmount: 0,
      vibratoDepthCents: 100,
      vibratoRateHz: 6.0,
      spectralEnvelope: 'formant_a',
    });
    const vibReport = evaluateCleanTransparency(wideVib.samples, sr, {
      ...DEFAULT_PARAMETERS,
      algorithm: 'B',
    });
    // Wide vibrato should remain numerically clean and not trigger heavy false-positive smoothing
    expect(Number.isFinite(vibReport.rmsErrorDb)).toBe(true);
    expect(vibReport.meanEffectiveAlpha).toBeLessThan(0.35);

    // Voiced + breath noise with Residual Preserve = 60% (default) vs 0%
    const breathy = generateSignal({
      type: 'harmonic_noise',
      sampleRate: sr,
      durationSec: 1.0,
      f0: 220,
      subHarmonicLevel: 0,
      noiseAmount: 0.25,
      vibratoDepthCents: 0,
      vibratoRateHz: 5,
      spectralEnvelope: 'formant_a',
    });
    const breathDefault = evaluateCleanTransparency(breathy.samples, sr, {
      ...DEFAULT_PARAMETERS,
      algorithm: 'B',
    });
    expect(Math.abs(breathDefault.residualEnergyDeltaDb)).toBeLessThan(2.5);
  });
});

describe('M1.1 — Clean Signal Transparency (Section 13)', () => {
  it('explicitly distinguishes (1) neutral Amount=0, (2) adaptive transparency on clean signals, and (3) active processing on rough signals', () => {
    const sr = 48000;
    const cleanHarm = generateSignal({
      type: 'pure_harmonic',
      sampleRate: sr,
      durationSec: 1.0,
      f0: 220,
      subHarmonicLevel: 0,
      noiseAmount: 0,
      vibratoDepthCents: 0,
      vibratoRateHz: 5,
      spectralEnvelope: 'formant_a',
    });

    const roughTripling = generateSignal({
      type: 'period_tripling',
      sampleRate: sr,
      durationSec: 1.0,
      f0: 220,
      subHarmonicLevel: 0.45,
      noiseAmount: 0,
      vibratoDepthCents: 0,
      vibratoRateHz: 5,
      spectralEnvelope: 'formant_a',
    });

    for (const algo of ['A', 'B'] as const) {
      // (1) Neutral reconstruction at Amount = 0%
      const neutral = evaluateCleanTransparency(cleanHarm.samples, sr, {
        ...DEFAULT_PARAMETERS,
        algorithm: algo,
        amount: 0,
      });
      expect(neutral.rmsErrorDb).toBeLessThan(-100);
      expect(neutral.maxEffectiveAlpha).toBe(0);

      // (2) Adaptive transparency at default parameters (Amount=50%, Adaptive=75%) on clean signal
      const cleanAdaptive = evaluateCleanTransparency(cleanHarm.samples, sr, {
        ...DEFAULT_PARAMETERS,
        algorithm: algo,
      });
      expect(cleanAdaptive.meanEffectiveAlpha).toBeLessThan(0.18);

      // (3) Intentional processing at identical default parameters on rough signal
      const roughAdaptive = evaluateCleanTransparency(roughTripling.samples, sr, {
        ...DEFAULT_PARAMETERS,
        algorithm: algo,
      });
      expect(roughAdaptive.meanEffectiveAlpha).toBeGreaterThan(
        cleanAdaptive.meanEffectiveAlpha + 0.15
      );
    }
  });

  it('maintains low undue processing across clean vocal edge cases (vibrato, pink noise, formant vowel clean intro)', () => {
    const sr = 48000;
    const cleanCases: Array<{ name: string; cfg: SignalLabConfig; maxMeanAlpha: number }> = [
      {
        name: 'Clean Vibrato (35c, 5.5Hz)',
        cfg: {
          type: 'vibrato',
          sampleRate: sr,
          durationSec: 1.0,
          f0: 280,
          subHarmonicLevel: 0,
          noiseAmount: 0,
          vibratoDepthCents: 35,
          vibratoRateHz: 5.5,
          spectralEnvelope: 'formant_e',
        },
        maxMeanAlpha: 0.2,
      },
      {
        name: 'Unvoiced Pink Noise',
        cfg: {
          type: 'pink_noise',
          sampleRate: sr,
          durationSec: 0.8,
          f0: 220,
          subHarmonicLevel: 0,
          noiseAmount: 1,
          vibratoDepthCents: 0,
          vibratoRateHz: 5,
          spectralEnvelope: 'flat',
        },
        maxMeanAlpha: 0.05,
      },
      {
        name: 'Unvoiced White Noise',
        cfg: {
          type: 'white_noise',
          sampleRate: sr,
          durationSec: 0.8,
          f0: 220,
          subHarmonicLevel: 0,
          noiseAmount: 1,
          vibratoDepthCents: 0,
          vibratoRateHz: 5,
          spectralEnvelope: 'flat',
        },
        maxMeanAlpha: 0.05,
      },
    ];

    for (const c of cleanCases) {
      const sig = generateSignal(c.cfg);
      for (const algo of ['A', 'B'] as const) {
        const rep = evaluateCleanTransparency(sig.samples, sr, {
          ...DEFAULT_PARAMETERS,
          algorithm: algo,
        });
        expect(rep.meanEffectiveAlpha).toBeLessThan(c.maxMeanAlpha);
      }
    }
  });

  it('tracks voiced/unvoiced/pause/attack alternations cleanly without NaN or false voicing on silence', () => {
    const sr = 48000;
    const cfg: SignalLabConfig = {
      type: 'voiced_unvoiced_alt',
      sampleRate: sr,
      durationSec: 2.0,
      f0: 220,
      subHarmonicLevel: 0.45,
      noiseAmount: 0.02,
      vibratoDepthCents: 0,
      vibratoRateHz: 5,
      spectralEnvelope: 'formant_a',
    };
    const sig = generateSignal(cfg);
    const pitchRep = evaluatePitchTracking(
      sig.samples,
      sr,
      { ...DEFAULT_PARAMETERS, algorithm: 'B' },
      (t) => getReferenceF0AtTime(cfg, t),
      0.08
    );

    expect(pitchRep.voicedDetectedOnVoicedRef).toBeGreaterThan(20);
    expect(pitchRep.medianAbsErrorCents).toBeLessThan(20);
    expect(pitchRep.falseVoicedRate).toBeLessThan(0.2);
  });
});
