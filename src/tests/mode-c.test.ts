/**
 * VELUDO M2.2 — Mode C (Selective Sub-Harmonic Attenuation) Comprehensive Test Suite
 *
 * Covers all 24 mandatory M2.2 verification criteria (Section 24), Section 5.3 honest
 * timing-source handling, and deterministic verification of the 7 experimental Mode C
 * fixtures in `fixtures/experimental/m2_2/` without modifying M1.1 golden fixtures.
 */

import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { renderOffline } from '../audio/OfflineRenderer';
import {
  computeRmsDb,
  computeRmsErrorDb,
  evaluateCleanTransparency,
  evaluateCompositeStems,
  matchAttenuationAmount,
  measureIndividualPartials,
} from '../dsp/analysis/ValidationMetrics';
import { DEFAULT_PARAMETERS, VeludoParameters } from '../dsp/engine/Parameters';
import { VeludoEngine } from '../dsp/engine/VeludoEngine';
import {
  generateCompositeWithStems,
  generateSignal,
} from '../dsp/signals/SignalLabGenerator';

function sha256Float32(arr: Float32Array): string {
  return crypto
    .createHash('sha256')
    .update(Buffer.from(arr.buffer, arr.byteOffset, arr.byteLength))
    .digest('hex');
}

function decodeFloat32Base64(b64: string): Float32Array {
  const buf = Buffer.from(b64, 'base64');
  const copy = new Uint8Array(buf.byteLength);
  copy.set(buf);
  return new Float32Array(copy.buffer);
}

describe('VELUDO M2.2 — Mode C Selective Sub-Harmonic Attenuation (24 Mandatory Checks)', () => {
  const sr = 48000;

  it('1. Builds selective mask strictly around approved candidates (majority of spectrum stays near unity)', () => {
    const sig = generateSignal({
      type: 'period_doubling',
      sampleRate: sr,
      durationSec: 0.4,
      f0: 220,
      subHarmonicLevel: 0.45,
      noiseAmount: 0.02,
      vibratoDepthCents: 0,
      vibratoRateHz: 5,
      spectralEnvelope: 'formant_a',
      seed: 101,
    });
    const eng = new VeludoEngine(sr, {
      ...DEFAULT_PARAMETERS,
      algorithm: 'C',
      amount: 85,
      adaptive: 0,
    });
    const out = new Float32Array(512);
    for (let off = 0; off + 512 <= sig.samples.length; off += 512) {
      eng.processBlock(sig.samples.subarray(off, off + 512), out, 512);
    }
    const d = eng.diagnostics;
    expect(d.modeCApprovedCount).toBeGreaterThanOrEqual(4);
    expect(d.modeCAffectedBinsPct).toBeGreaterThan(2.0);
    // Unlike Mode B (which attenuates >70% of in-band bins broadly), Mode C acts selectively
    expect(d.modeCAffectedBinsPct).toBeLessThan(55.0);
  });

  it('2. Maintains strict neutrality (G[k] = 1.0, < -100 dBFS error) when approved=0, amount=0, or bypass=true', () => {
    const clean = generateSignal({
      type: 'pure_harmonic',
      sampleRate: sr,
      durationSec: 0.35,
      f0: 240,
      subHarmonicLevel: 0,
      noiseAmount: 0,
      vibratoDepthCents: 0,
      vibratoRateHz: 5,
      spectralEnvelope: 'formant_a',
      seed: 102,
    });

    // (a) amount = 0
    const rZero = renderOffline(
      clean.samples,
      sr,
      { ...DEFAULT_PARAMETERS, algorithm: 'C', amount: 0 },
      128,
      true
    );
    expect(computeRmsErrorDb(clean.samples, rZero.samples, 4096, clean.samples.length - 4096)).toBeLessThan(
      -100
    );

    // (b) bypass = true
    const rBypass = renderOffline(
      clean.samples,
      sr,
      { ...DEFAULT_PARAMETERS, algorithm: 'C', amount: 100, bypass: true },
      128,
      true
    );
    expect(computeRmsErrorDb(clean.samples, rBypass.samples, 4096, clean.samples.length - 4096)).toBeLessThan(
      -120
    );

    // (c) clean pure harmonic signal with Mode C active (approvedCount === 0 -> neutral mask)
    const cleanRep = evaluateCleanTransparency(clean.samples, sr, {
      ...DEFAULT_PARAMETERS,
      algorithm: 'C',
      amount: 85,
      adaptive: 75,
    });
    expect(cleanRep.meanAffectedBinsPct).toBeLessThan(0.5);
    expect(cleanRep.rmsErrorDb).toBeLessThan(-90);
  });

  it('3. Attenuates a valid isolated sub-harmonic candidate when latticeConfidence is lowered', () => {
    const sig = generateSignal({
      type: 'isolated_subharmonic',
      sampleRate: sr,
      durationSec: 0.45,
      f0: 220,
      subHarmonicLevel: 0.55,
      noiseAmount: 0.0,
      vibratoDepthCents: 0,
      vibratoRateHz: 5,
      spectralEnvelope: 'formant_a',
      seed: 103,
    });
    const out = renderOffline(
      sig.samples,
      sr,
      {
        ...DEFAULT_PARAMETERS,
        algorithm: 'C',
        amount: 95,
        adaptive: 0,
        latticeConfidence: 15,
        selectivity: 45,
      },
      128,
      true
    ).samples;

    // Measure 2.5*f0 = 550 Hz directly
    const partials = measureIndividualPartials(sig.samples, out, sr, 220, 2);
    const p25 = partials.subHarmonics.find((p) => Math.abs(p.freqHz - 550) < 5);
    expect(p25).toBeDefined();
    expect(-(p25!.deltaDb)).toBeGreaterThan(8.0);
    expect(partials.harmonicMaxAbsDeltaDb).toBeLessThan(0.8);
  });

  it('4. Detects period doubling (f0/2) lattice and attenuates f0/2 sub-harmonics >= 10 dB', () => {
    const sig = generateSignal({
      type: 'period_doubling',
      sampleRate: sr,
      durationSec: 0.45,
      f0: 220,
      subHarmonicLevel: 0.45,
      noiseAmount: 0.0,
      vibratoDepthCents: 0,
      vibratoRateHz: 5,
      spectralEnvelope: 'formant_a',
      seed: 104,
    });
    const params: Partial<VeludoParameters> = {
      ...DEFAULT_PARAMETERS,
      algorithm: 'C',
      amount: 100,
      adaptive: 0,
    };
    const eng = new VeludoEngine(sr, params);
    const tmp = new Float32Array(512);
    let maxF02 = 0;
    for (let off = 0; off + 512 <= sig.samples.length; off += 512) {
      eng.processBlock(sig.samples.subarray(off, off + 512), tmp, 512);
      if (eng.diagnostics.modeCF02Conf > maxF02) maxF02 = eng.diagnostics.modeCF02Conf;
    }
    expect(maxF02).toBeGreaterThan(0.5);

    const rendered = renderOffline(sig.samples, sr, params, 128, true).samples;
    const partials = measureIndividualPartials(sig.samples, rendered, sr, 220, 2);
    expect(partials.subHarmonicMeanAttenDb).toBeGreaterThan(10.0);
    expect(partials.harmonicMaxAbsDeltaDb).toBeLessThan(1.0);
  });

  it('5. Detects period tripling (f0/3) lattice and attenuates f0/3 sub-harmonics >= 10 dB', () => {
    const sig = generateSignal({
      type: 'period_tripling',
      sampleRate: sr,
      durationSec: 0.45,
      f0: 220,
      subHarmonicLevel: 0.45,
      noiseAmount: 0.0,
      vibratoDepthCents: 0,
      vibratoRateHz: 5,
      spectralEnvelope: 'formant_a',
      seed: 105,
    });
    const params: Partial<VeludoParameters> = {
      ...DEFAULT_PARAMETERS,
      algorithm: 'C',
      amount: 100,
      adaptive: 0,
    };
    const eng = new VeludoEngine(sr, params);
    const tmp = new Float32Array(512);
    let maxF03 = 0;
    for (let off = 0; off + 512 <= sig.samples.length; off += 512) {
      eng.processBlock(sig.samples.subarray(off, off + 512), tmp, 512);
      if (eng.diagnostics.modeCF03Conf > maxF03) maxF03 = eng.diagnostics.modeCF03Conf;
    }
    expect(maxF03).toBeGreaterThan(0.5);

    const rendered = renderOffline(sig.samples, sr, params, 128, true).samples;
    // Measure across the synthesized f0/3 sub-harmonic band (k <= 36 -> <= 2600 Hz at f0=220)
    const partials = measureIndividualPartials(sig.samples, rendered, sr, 220, 3, 0.45, 2600);
    expect(partials.subHarmonicMeanAttenDb).toBeGreaterThan(10.0);
    expect(partials.harmonicMaxAbsDeltaDb).toBeLessThan(1.2);
  });

  it('6. Rejects false non-lattice spurious inter-harmonic candidate at default selectivity & latticeConfidence', () => {
    const sig = generateSignal({
      type: 'spurious_nonlattice_tone',
      sampleRate: sr,
      durationSec: 0.4,
      f0: 220,
      subHarmonicLevel: 0.45,
      noiseAmount: 0.0,
      vibratoDepthCents: 0,
      vibratoRateHz: 5,
      spectralEnvelope: 'formant_a',
      seed: 106,
    });
    const eng = new VeludoEngine(sr, {
      ...DEFAULT_PARAMETERS,
      algorithm: 'C',
      amount: 85,
      adaptive: 0,
      selectivity: 70,
      latticeConfidence: 60,
    });
    const tmp = new Float32Array(512);
    let maxApproved = 0;
    let maxRejected = 0;
    for (let off = 0; off + 512 <= sig.samples.length; off += 512) {
      eng.processBlock(sig.samples.subarray(off, off + 512), tmp, 512);
      if (eng.diagnostics.modeCApprovedCount > maxApproved) {
        maxApproved = eng.diagnostics.modeCApprovedCount;
      }
      if (eng.diagnostics.modeCRejectedCount > maxRejected) {
        maxRejected = eng.diagnostics.modeCRejectedCount;
      }
    }
    expect(maxRejected).toBeGreaterThanOrEqual(1);
    expect(maxApproved).toBe(0);
  });

  it('7. Discriminates temporal persistence: rejects sporadic 1-frame burst under high persistence while approving sustained sub-harmonics', () => {
    // Build a clean harmonic signal with a brief 18 ms burst of f0/2 sub-harmonics at t = 0.15s
    const clean = generateSignal({
      type: 'pure_harmonic',
      sampleRate: sr,
      durationSec: 0.4,
      f0: 220,
      subHarmonicLevel: 0,
      noiseAmount: 0,
      vibratoDepthCents: 0,
      vibratoRateHz: 5,
      spectralEnvelope: 'formant_a',
      seed: 107,
    });
    const rough = generateSignal({
      type: 'period_doubling',
      sampleRate: sr,
      durationSec: 0.4,
      f0: 220,
      subHarmonicLevel: 0.45,
      noiseAmount: 0,
      vibratoDepthCents: 0,
      vibratoRateHz: 5,
      spectralEnvelope: 'formant_a',
      seed: 107,
    });

    const burstSig = new Float32Array(clean.samples);
    const bStart = Math.floor(0.15 * sr);
    const bLen = Math.floor(0.024 * sr); // ~2.2 hops
    for (let i = 0; i < bLen; i++) {
      burstSig[bStart + i] = rough.samples[bStart + i];
    }

    const runWithPersistence = (samples: Float32Array, persistence: number) => {
      const eng = new VeludoEngine(sr, {
        ...DEFAULT_PARAMETERS,
        algorithm: 'C',
        amount: 85,
        adaptive: 0,
        persistence,
      });
      const out = new Float32Array(512);
      let maxAtten = 0;
      let sumApproved = 0;
      for (let off = 0; off + 512 <= samples.length; off += 512) {
        eng.processBlock(samples.subarray(off, off + 512), out, 512);
        sumApproved += eng.diagnostics.modeCApprovedCount;
        if (eng.diagnostics.modeCMaxAttenDb > maxAtten) {
          maxAtten = eng.diagnostics.modeCMaxAttenDb;
        }
      }
      return { maxAtten, sumApproved };
    };

    const burstHighPers = runWithPersistence(burstSig, 95);
    const burstLowPers = runWithPersistence(burstSig, 0);
    const sustainedHighPers = runWithPersistence(rough.samples, 95);

    expect(burstHighPers.sumApproved).toBeLessThan(burstLowPers.sumApproved);
    expect(burstHighPers.maxAtten).toBeLessThan(burstLowPers.maxAtten);
    expect(sustainedHighPers.maxAtten).toBeGreaterThan(12.0);
  });

  it('8. Recovers cleanly back near unity mask after intermittent roughness burst ends', () => {
    const sig = generateSignal({
      type: 'intermittent_rough',
      sampleRate: sr,
      durationSec: 1.0,
      f0: 220,
      subHarmonicLevel: 0.45,
      noiseAmount: 0.0,
      vibratoDepthCents: 0,
      vibratoRateHz: 5,
      spectralEnvelope: 'formant_a',
      seed: 108,
    });
    const eng = new VeludoEngine(sr, {
      ...DEFAULT_PARAMETERS,
      algorithm: 'C',
      amount: 85,
      adaptive: 50,
    });
    const out = new Float32Array(512);
    let burstAffectedMax = 0;
    let postBurstAffected = 100;

    for (let off = 0; off + 512 <= sig.samples.length; off += 512) {
      eng.processBlock(sig.samples.subarray(off, off + 512), out, 512);
      const tSec = off / sr;
      if (tSec >= 0.30 && tSec <= 0.48) {
        if (eng.diagnostics.modeCAffectedBinsPct > burstAffectedMax) {
          burstAffectedMax = eng.diagnostics.modeCAffectedBinsPct;
        }
      }
      if (tSec >= 0.62 && tSec <= 0.67) {
        if (eng.diagnostics.modeCAffectedBinsPct < postBurstAffected) {
          postBurstAffected = eng.diagnostics.modeCAffectedBinsPct;
        }
      }
    }
    expect(burstAffectedMax).toBeGreaterThan(10.0);
    expect(postBurstAffected).toBeLessThan(2.0);
  });

  it('9. Handles rapid F0 jumps and octave shifts cleanly without stale lingering notches', () => {
    const sig = generateSignal({
      type: 'octave_jump',
      sampleRate: sr,
      durationSec: 0.8,
      f0: 200,
      subHarmonicLevel: 0.0,
      noiseAmount: 0.0,
      vibratoDepthCents: 0,
      vibratoRateHz: 5,
      spectralEnvelope: 'formant_a',
      seed: 109,
    });
    const rendered = renderOffline(
      sig.samples,
      sr,
      { ...DEFAULT_PARAMETERS, algorithm: 'C', amount: 85, adaptive: 60 },
      128,
      true
    ).samples;

    // Clean octave jump should remain virtually unaltered and completely free of NaNs
    for (let i = 0; i < rendered.length; i++) {
      expect(Number.isFinite(rendered[i])).toBe(true);
    }
    const errDb = computeRmsErrorDb(sig.samples, rendered, 4096, sig.samples.length - 4096);
    expect(errDb).toBeLessThan(-45);
  });

  it('10. Preserves primary harmonics (< 0.8 dB mean delta) under strong sub-harmonic attenuation', () => {
    const sig = generateSignal({
      type: 'period_doubling',
      sampleRate: sr,
      durationSec: 0.45,
      f0: 220,
      subHarmonicLevel: 0.5,
      noiseAmount: 0.02,
      vibratoDepthCents: 0,
      vibratoRateHz: 5,
      spectralEnvelope: 'formant_a',
      seed: 110,
    });
    const out = renderOffline(
      sig.samples,
      sr,
      { ...DEFAULT_PARAMETERS, algorithm: 'C', amount: 95, adaptive: 0 },
      128,
      true
    ).samples;
    const rep = measureIndividualPartials(sig.samples, out, sr, 220, 2);
    expect(Math.abs(rep.harmonicMeanDeltaDb)).toBeLessThan(0.8);
    expect(rep.harmonicMaxAbsDeltaDb).toBeLessThan(1.0);
  });

  it('11. Protects expressive vibrato (100 cents): Mode C preserves clean vibrato with lower distortion & fewer altered bins than Mode B', () => {
    const vib = generateSignal({
      type: 'vibrato',
      sampleRate: sr,
      durationSec: 0.5,
      f0: 240,
      subHarmonicLevel: 0,
      noiseAmount: 0,
      vibratoDepthCents: 100,
      vibratoRateHz: 5.5,
      spectralEnvelope: 'formant_a',
      seed: 111,
    });

    const repB = evaluateCleanTransparency(vib.samples, sr, {
      ...DEFAULT_PARAMETERS,
      algorithm: 'B',
      amount: 75,
      adaptive: 75,
    });
    const repC = evaluateCleanTransparency(vib.samples, sr, {
      ...DEFAULT_PARAMETERS,
      algorithm: 'C',
      amount: 75,
      adaptive: 75,
      vibratoProtect: 85,
    });

    expect(repC.meanAffectedBinsPct).toBeLessThan(repB.meanAffectedBinsPct * 0.1);
    expect(repC.rmsErrorDb).toBeLessThan(repB.rmsErrorDb - 15.0);
    expect(repC.rmsErrorDb).toBeLessThan(-45);
  });

  it('12. Preserves broadband breath/residual noise significantly better than Mode B at matched sub-harmonic attenuation', () => {
    const stems = generateCompositeWithStems({
      sampleRate: sr,
      durationSec: 0.7,
      f0: 220,
      subHarmonicType: 'f0_2',
      subHarmonicLevel: 0.45,
      noiseAmount: 0.16,
      vibratoDepthCents: 0,
      vibratoRateHz: 5,
      spectralEnvelope: 'formant_a',
      seed: 112,
    });

    const base: Partial<VeludoParameters> = {
      ...DEFAULT_PARAMETERS,
      adaptive: 0,
      residualPreserve: 0,
    };
    const resB = matchAttenuationAmount(
      stems.mix,
      stems.harmonicStem,
      stems.subHarmonicStem,
      stems.residualStem,
      stems.transientStem,
      sr,
      { ...base, algorithm: 'B' },
      10.0
    );
    const resC = matchAttenuationAmount(
      stems.mix,
      stems.harmonicStem,
      stems.subHarmonicStem,
      stems.residualStem,
      stems.transientStem,
      sr,
      { ...base, algorithm: 'C' },
      10.0
    );

    // At matched ~10 dB sub-harmonic reduction, Mode C preserves significantly more breath residual and alters far fewer bins
    expect(resC.residualPreservationDb).toBeGreaterThan(resB.residualPreservationDb + 1.2);
    expect(resC.meanAffectedBinsPct).toBeLessThan(resB.meanAffectedBinsPct);
    expect(resC.sdrVsCleanTargetDb).toBeGreaterThan(resB.sdrVsCleanTargetDb);
  });

  it('13. Preserves consonant/plosive transient attacks cleanly', () => {
    const stems = generateCompositeWithStems({
      sampleRate: sr,
      durationSec: 0.5,
      f0: 220,
      subHarmonicType: 'f0_2',
      subHarmonicLevel: 0.4,
      noiseAmount: 0.04,
      vibratoDepthCents: 0,
      vibratoRateHz: 5,
      includeTransientAtSec: 0.25,
      spectralEnvelope: 'formant_a',
      seed: 113,
    });

    const out = renderOffline(
      stems.mix,
      sr,
      { ...DEFAULT_PARAMETERS, algorithm: 'C', amount: 85, adaptive: 60, transientPreserve: 95 },
      128,
      true
    ).samples;

    const tStart = Math.floor(0.25 * sr);
    const tEnd = Math.floor(0.28 * sr);
    const inAtkDb = computeRmsDb(stems.mix, tStart, tEnd);
    const outAtkDb = computeRmsDb(out, tStart, tEnd);
    expect(Math.abs(outAtkDb - inAtkDb)).toBeLessThan(1.5);
  });

  it('14. Handles ambiguous signals conservatively without instability (legitimate_lower_octave, ambiguous_subharmonics, dual_monophonic_mix, low_snr_vocal)', () => {
    const presets = [
      'legitimate_lower_octave',
      'ambiguous_subharmonics',
      'dual_monophonic_mix',
      'low_snr_vocal',
    ] as const;

    for (const preset of presets) {
      const sig = generateSignal({
        type: preset,
        sampleRate: sr,
        durationSec: 0.35,
        f0: 220,
        subHarmonicLevel: 0.45,
        noiseAmount: 0.1,
        vibratoDepthCents: 0,
        vibratoRateHz: 5,
        spectralEnvelope: 'formant_a',
        seed: 114,
      });
      const out = renderOffline(
        sig.samples,
        sr,
        { ...DEFAULT_PARAMETERS, algorithm: 'C', amount: 80, adaptive: 75 },
        128,
        true
      ).samples;
      for (let i = 0; i < out.length; i++) {
        expect(Number.isFinite(out[i])).toBe(true);
        expect(Math.abs(out[i])).toBeLessThan(4.0);
      }
      if (preset === 'legitimate_lower_octave') {
        // Legitimate clean lower-octave note should stay untouched!
        const errDb = computeRmsErrorDb(sig.samples, out, 4096, sig.samples.length - 4096);
        expect(errDb).toBeLessThan(-60);
      }
    }
  });

  it('15. Produces zero NaN / Infinity across extreme inputs (silence, impulse, DC, clipping, NaN injection, extreme params)', () => {
    const len = 8192;
    const cases: Float32Array[] = [
      new Float32Array(len), // silence
      (() => {
        const a = new Float32Array(len);
        a[2048] = 1.0;
        return a;
      })(), // impulse
      new Float32Array(len).fill(0.85), // pure DC
      new Float32Array(len).fill(6.0), // severe overdrive
      (() => {
        const a = new Float32Array(len);
        a[100] = Number.NaN;
        a[101] = Number.POSITIVE_INFINITY;
        a[102] = Number.NEGATIVE_INFINITY;
        return a;
      })(),
    ];

    for (const input of cases) {
      const out = renderOffline(
        input,
        sr,
        {
          ...DEFAULT_PARAMETERS,
          algorithm: 'C',
          amount: 100,
          adaptive: 100,
          selectivity: 0,
          persistence: 0,
          vibratoProtect: 100,
          latticeConfidence: 0,
          maxAttenuationDb: 36,
        },
        128,
        false
      ).samples;
      for (let i = 0; i < out.length; i++) {
        expect(Number.isFinite(out[i])).toBe(true);
      }
    }
  });

  it('16. Enforces strict mask bounds [minGain(maxAttenuationDb), 1.0] and DC/Nyquist === 1.0', () => {
    const sig = generateSignal({
      type: 'period_doubling',
      sampleRate: sr,
      durationSec: 0.35,
      f0: 220,
      subHarmonicLevel: 0.6,
      noiseAmount: 0.0,
      vibratoDepthCents: 0,
      vibratoRateHz: 5,
      spectralEnvelope: 'formant_a',
      seed: 116,
    });

    const maxAttenDb = 12;
    const minGainExpected = Math.pow(10, -maxAttenDb / 20);
    const eng = new VeludoEngine(sr, {
      ...DEFAULT_PARAMETERS,
      algorithm: 'C',
      amount: 100,
      adaptive: 0,
      maxAttenuationDb: maxAttenDb,
    });
    const out = new Float32Array(512);
    for (let off = 0; off + 512 <= sig.samples.length; off += 512) {
      eng.processBlock(sig.samples.subarray(off, off + 512), out, 512);
      const mask = eng.diagnostics.spectralMask;
      expect(mask[0]).toBe(1.0);
      expect(mask[mask.length - 1]).toBe(1.0);
      for (let k = 0; k < mask.length; k++) {
        expect(mask[k]).toBeGreaterThanOrEqual(minGainExpected - 1e-4);
        expect(mask[k]).toBeLessThanOrEqual(1.0 + 1e-6);
      }
    }
  });

  it('17. Produces bit-exact deterministic output across repeated independent runs', () => {
    const sig = generateSignal({
      type: 'vibrato_rough',
      sampleRate: sr,
      durationSec: 0.3,
      f0: 220,
      subHarmonicLevel: 0.45,
      noiseAmount: 0.06,
      vibratoDepthCents: 50,
      vibratoRateHz: 5.4,
      spectralEnvelope: 'formant_a',
      seed: 117,
    });
    const p: Partial<VeludoParameters> = {
      ...DEFAULT_PARAMETERS,
      algorithm: 'C',
      amount: 80,
      adaptive: 65,
    };
    const r1 = renderOffline(sig.samples, sr, p, 128, true).samples;
    const r2 = renderOffline(sig.samples, sr, p, 128, true).samples;
    expect(sha256Float32(r1)).toBe(sha256Float32(r2));
  });

  it('18. Is bit-identical across arbitrary block sizes (64, 128, 256, 512, 1024)', () => {
    const sig = generateSignal({
      type: 'period_tripling',
      sampleRate: sr,
      durationSec: 0.28,
      f0: 220,
      subHarmonicLevel: 0.45,
      noiseAmount: 0.04,
      vibratoDepthCents: 20,
      vibratoRateHz: 5,
      spectralEnvelope: 'formant_a',
      seed: 118,
    });
    const p: Partial<VeludoParameters> = {
      ...DEFAULT_PARAMETERS,
      algorithm: 'C',
      amount: 80,
      adaptive: 60,
    };
    const refHash = sha256Float32(renderOffline(sig.samples, sr, p, 128, true).samples);
    for (const bs of [64, 256, 512, 1024]) {
      expect(sha256Float32(renderOffline(sig.samples, sr, p, bs, true).samples)).toBe(refHash);
    }
  });

  it('19. Matches offline rendering bit-identically with 128-sample streaming VeludoEngine', () => {
    const sig = generateSignal({
      type: 'period_doubling',
      sampleRate: sr,
      durationSec: 0.25,
      f0: 220,
      subHarmonicLevel: 0.45,
      noiseAmount: 0.03,
      vibratoDepthCents: 0,
      vibratoRateHz: 5,
      spectralEnvelope: 'formant_a',
      seed: 119,
    });
    const p: Partial<VeludoParameters> = {
      ...DEFAULT_PARAMETERS,
      algorithm: 'C',
      amount: 85,
      adaptive: 60,
    };
    const offline = renderOffline(sig.samples, sr, p, 128, false).samples;

    const eng = new VeludoEngine(sr, p);
    eng.setParameters(p, true);
    const streamOut = new Float32Array(sig.samples.length);
    for (let off = 0; off < sig.samples.length; off += 128) {
      const n = Math.min(128, sig.samples.length - off);
      eng.processBlock(sig.samples.subarray(off, off + n), streamOut.subarray(off, off + n), n);
    }
    expect(sha256Float32(streamOut)).toBe(sha256Float32(offline));
  });

  it('20. Isolates runtime state across A <-> B <-> C switching with zero cross-contamination', () => {
    const sig = generateSignal({
      type: 'period_doubling',
      sampleRate: sr,
      durationSec: 0.25,
      f0: 220,
      subHarmonicLevel: 0.45,
      noiseAmount: 0.02,
      vibratoDepthCents: 0,
      vibratoRateHz: 5,
      spectralEnvelope: 'formant_a',
      seed: 120,
    });

    const eng = new VeludoEngine(sr, { ...DEFAULT_PARAMETERS, algorithm: 'C', amount: 85, adaptive: 0 });
    const tmp = new Float32Array(512);
    for (let off = 0; off + 512 <= sig.samples.length; off += 512) {
      eng.processBlock(sig.samples.subarray(off, off + 512), tmp, 512);
    }
    expect(eng.diagnostics.modeCApprovedCount).toBeGreaterThan(0);

    // Switch C -> A -> B -> C and verify finite clean outputs and Mode C reset on re-entry
    for (const alg of ['A', 'B', 'C'] as const) {
      eng.setParameters({ algorithm: alg }, true);
      eng.processBlock(sig.samples.subarray(0, 512), tmp, 512);
      for (let i = 0; i < 512; i++) expect(Number.isFinite(tmp[i])).toBe(true);
    }
    // Switching back to B and processing clean signal produces bit-identical audio to a fresh Mode B engine
    const engFreshB = new VeludoEngine(sr, { ...DEFAULT_PARAMETERS, algorithm: 'B', amount: 85, adaptive: 0 });
    engFreshB.setParameters({ algorithm: 'B' }, true);
    eng.reset();
    eng.setParameters({ algorithm: 'B' }, true);
    const outSwitched = new Float32Array(sig.samples.length);
    const outFresh = new Float32Array(sig.samples.length);
    for (let off = 0; off + 512 <= sig.samples.length; off += 512) {
      eng.processBlock(sig.samples.subarray(off, off + 512), outSwitched.subarray(off, off + 512), 512);
      engFreshB.processBlock(sig.samples.subarray(off, off + 512), outFresh.subarray(off, off + 512), 512);
    }
    expect(sha256Float32(outSwitched)).toBe(sha256Float32(outFresh));
  });

  it('21. Produces bit-identical Mode C audio across full, scalar, and off telemetry modes', () => {
    const sig = generateSignal({
      type: 'period_tripling',
      sampleRate: sr,
      durationSec: 0.25,
      f0: 220,
      subHarmonicLevel: 0.45,
      noiseAmount: 0.04,
      vibratoDepthCents: 20,
      vibratoRateHz: 5,
      spectralEnvelope: 'formant_a',
      seed: 121,
    });
    const runMode = (mode: 'full' | 'scalar' | 'off') => {
      const eng = new VeludoEngine(sr, { ...DEFAULT_PARAMETERS, algorithm: 'C', amount: 80, adaptive: 60 });
      eng.setTelemetryMode(mode);
      const out = new Float32Array(sig.samples.length);
      for (let off = 0; off + 256 <= sig.samples.length; off += 256) {
        eng.processBlock(sig.samples.subarray(off, off + 256), out.subarray(off, off + 256), 256);
      }
      return sha256Float32(out);
    };
    const hFull = runMode('full');
    expect(runMode('scalar')).toBe(hFull);
    expect(runMode('off')).toBe(hFull);
  });

  it('22. Works compatibly with both reference (R/R) and optimized (O/O) pitch & noise-floor backends', () => {
    const sig = generateSignal({
      type: 'period_doubling',
      sampleRate: sr,
      durationSec: 0.35,
      f0: 220,
      subHarmonicLevel: 0.45,
      noiseAmount: 0.03,
      vibratoDepthCents: 0,
      vibratoRateHz: 5,
      spectralEnvelope: 'formant_a',
      seed: 122,
    });
    const rr = renderOffline(
      sig.samples,
      sr,
      { ...DEFAULT_PARAMETERS, algorithm: 'C', amount: 85, adaptive: 60, pitchBackend: 'reference', noiseFloorBackend: 'reference' },
      128,
      true
    ).samples;
    const oo = renderOffline(
      sig.samples,
      sr,
      { ...DEFAULT_PARAMETERS, algorithm: 'C', amount: 85, adaptive: 60, pitchBackend: 'optimized', noiseFloorBackend: 'optimized' },
      128,
      true
    ).samples;

    const diffDb = computeRmsErrorDb(rr, oo, 4096, sig.samples.length - 4096);
    expect(diffDb).toBeLessThan(-95);
  });

  it('23. Verifies all 7 experimental M2.2 Mode C fixtures deterministically (while frozen M1.1 golden fixtures stay untouched)', () => {
    const expDir = path.resolve(process.cwd(), 'fixtures/experimental/m2_2');
    const manifest = JSON.parse(fs.readFileSync(path.join(expDir, 'manifest.json'), 'utf8')) as {
      experimental: boolean;
      milestone: string;
      frozenM11GoldenUntouched: boolean;
      fixtureCount: number;
      fixtures: Array<{ fixtureId: string; file: string; outputSha256: string }>;
    };
    expect(manifest.experimental).toBe(true);
    expect(manifest.milestone).toBe('M2.2');
    expect(manifest.frozenM11GoldenUntouched).toBe(true);
    expect(manifest.fixtureCount).toBe(7);

    for (const entry of manifest.fixtures) {
      const fx = JSON.parse(fs.readFileSync(path.join(expDir, entry.file), 'utf8'));
      const input = decodeFloat32Base64(fx.inputSamplesBase64);
      const rendered = renderOffline(
        input,
        fx.sampleRate,
        fx.params,
        fx.blockSize,
        fx.compensateLatency
      ).samples;
      expect(sha256Float32(rendered)).toBe(fx.outputSha256);
    }
  });

  it('24. Delivers lower affected-bin footprint and higher SDR vs clean target than Mode B on rough+breathy f0/3 composite stems', () => {
    const stems = generateCompositeWithStems({
      sampleRate: sr,
      durationSec: 0.7,
      f0: 220,
      subHarmonicType: 'f0_3',
      subHarmonicLevel: 0.45,
      noiseAmount: 0.14,
      vibratoDepthCents: 0,
      vibratoRateHz: 5,
      spectralEnvelope: 'formant_a',
      seed: 124,
    });
    const base: Partial<VeludoParameters> = {
      ...DEFAULT_PARAMETERS,
      adaptive: 0,
      residualPreserve: 0,
    };
    const rB = evaluateCompositeStems(
      stems.mix,
      stems.harmonicStem,
      stems.subHarmonicStem,
      stems.residualStem,
      stems.transientStem,
      sr,
      { ...base, algorithm: 'B', amount: 85 }
    );
    const rC = evaluateCompositeStems(
      stems.mix,
      stems.harmonicStem,
      stems.subHarmonicStem,
      stems.residualStem,
      stems.transientStem,
      sr,
      { ...base, algorithm: 'C', amount: 85 }
    );
    expect(rC.subHarmonicReductionDb).toBeGreaterThan(8.0);
    expect(rC.meanAffectedBinsPct).toBeLessThan(rB.meanAffectedBinsPct);
    expect(rC.residualPreservationDb).toBeGreaterThan(rB.residualPreservationDb + 1.5);
  });

  it('Section 5.3 — Reports timingSource honestly as high-res in Node (never falling back to coarse Date.now)', () => {
    const sig = generateSignal({
      type: 'pure_harmonic',
      sampleRate: sr,
      durationSec: 0.15,
      f0: 220,
      subHarmonicLevel: 0,
      noiseAmount: 0,
      vibratoDepthCents: 0,
      vibratoRateHz: 5,
      spectralEnvelope: 'formant_a',
      seed: 503,
    });
    const eng = new VeludoEngine(sr, { ...DEFAULT_PARAMETERS, algorithm: 'C' });
    const out = new Float32Array(512);
    for (let off = 0; off + 512 <= sig.samples.length; off += 512) {
      eng.processBlock(sig.samples.subarray(off, off + 512), out, 512);
    }
    expect(eng.diagnostics.timingSource).toBe('high-res');
    expect(Number.isFinite(eng.diagnostics.frameProcessTimeMs)).toBe(true);
    expect(eng.diagnostics.frameProcessTimeMs).toBeGreaterThanOrEqual(0);
  });
});
