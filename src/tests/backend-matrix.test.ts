/**
 * VELUDO M2.1 — 4-Way Experimental Backend Matrix & Golden Fixture Parity (Sections 10, 11, 18)
 *
 * Tests all four independent backend combinations:
 *   1. R/R — Reference Pitch + Reference Noise Floor (M1.1 bit-exact SHA-256 baseline)
 *   2. O/R — Optimized Pitch (FFT YIN) + Reference Noise Floor
 *   3. R/O — Reference Pitch + Optimized Noise Floor (Sliding Sorted Window)
 *   4. O/O — Optimized Pitch + Optimized Noise Floor
 *
 * Against:
 *   - All 8 frozen M1.1 Golden Fixtures (NEVER regenerated or modified)
 *   - Mode A (Reference Harmonic Reconstruction) & Mode B (Adaptive Spectral Mask)
 *   - Multi-SR (44.1 / 48 / 96 kHz), multi-block (64 / 128 / 256 / 512), telemetry invariance
 *   - Safe backend switching and structuralLock enforcement
 */

import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { renderOffline } from '../audio/OfflineRenderer';
import { YinBackendMode } from '../dsp/analysis/pitch/YinDifferenceBackend';
import { NoiseFloorBackendMode } from '../dsp/analysis/spectral/NoiseFloorBackend';
import {
  computeRmsErrorDb,
  evaluateCleanTransparency,
  measureIndividualPartials,
} from '../dsp/analysis/ValidationMetrics';
import { DEFAULT_PARAMETERS, VeludoParameters } from '../dsp/engine/Parameters';
import { VeludoEngine } from '../dsp/engine/VeludoEngine';
import { generateSignal } from '../dsp/signals/SignalLabGenerator';

interface BackendCombo {
  label: string;
  pitchBackend: YinBackendMode;
  noiseFloorBackend: NoiseFloorBackendMode;
}

const BACKEND_COMBOS: BackendCombo[] = [
  { label: 'R/R', pitchBackend: 'reference', noiseFloorBackend: 'reference' },
  { label: 'O/R', pitchBackend: 'optimized', noiseFloorBackend: 'reference' },
  { label: 'R/O', pitchBackend: 'reference', noiseFloorBackend: 'optimized' },
  { label: 'O/O', pitchBackend: 'optimized', noiseFloorBackend: 'optimized' },
];

interface GoldenFixtureFile {
  fixtureId: string;
  sampleRate: number;
  blockSize: number;
  latencySamples: number;
  compensateLatency: boolean;
  params: VeludoParameters;
  outputSha256: string;
  inputSamplesBase64: string;
  expectedOutputSamplesBase64: string;
}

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

function computeLinearErrors(a: Float32Array, b: Float32Array): { rms: number; maxAbs: number } {
  const n = Math.min(a.length, b.length);
  let sumSq = 0.0;
  let maxAbs = 0.0;
  for (let i = 0; i < n; i++) {
    const d = Math.abs(a[i] - b[i]);
    if (d > maxAbs) maxAbs = d;
    sumSq += d * d;
  }
  return { rms: Math.sqrt(sumSq / Math.max(1, n)), maxAbs };
}

describe('M2.1 — 4-Way Backend Matrix & Frozen Golden Fixtures (Sections 10 & 11)', () => {
  it('validates all 4 backend combinations (R/R, O/R, R/O, O/O) against all 8 frozen M1.1 Golden Fixtures', () => {
    const goldenDir = path.resolve(process.cwd(), 'fixtures/golden');
    const manifest = JSON.parse(
      fs.readFileSync(path.join(goldenDir, 'manifest.json'), 'utf8')
    ) as { fixtures: Array<{ fixtureId: string; file: string; outputSha256: string }> };

    expect(manifest.fixtures.length).toBe(8);

    for (const entry of manifest.fixtures) {
      const fixture = JSON.parse(
        fs.readFileSync(path.join(goldenDir, entry.file), 'utf8')
      ) as GoldenFixtureFile;
      const input = decodeFloat32Base64(fixture.inputSamplesBase64);
      const expected = decodeFloat32Base64(fixture.expectedOutputSamplesBase64);

      for (const combo of BACKEND_COMBOS) {
        const rendered = renderOffline(
          input,
          fixture.sampleRate,
          {
            ...fixture.params,
            pitchBackend: combo.pitchBackend,
            noiseFloorBackend: combo.noiseFloorBackend,
          },
          fixture.blockSize,
          fixture.compensateLatency
        );

        expect(rendered.samples.length).toBe(expected.length);

        const err = computeLinearErrors(rendered.samples, expected);

        if (combo.label === 'R/R' || combo.label === 'R/O') {
          // Both Reference/Reference and Reference/Optimized (sliding sorted window) are bit-exact!
          expect(
            sha256Float32(rendered.samples),
            `${fixture.fixtureId} [${combo.label}] expected bit-exact SHA-256`
          ).toBe(fixture.outputSha256);
          expect(err.rms).toBe(0);
          expect(err.maxAbs).toBe(0);
        } else {
          // FFT-accelerated YIN (O/R and O/O): strictly bounded within M2.1 Section 11 tolerance (< 1e-5 RMS)
          expect(
            err.rms,
            `${fixture.fixtureId} [${combo.label}] linear RMS error=${err.rms}`
          ).toBeLessThan(1e-5);
          expect(
            err.maxAbs,
            `${fixture.fixtureId} [${combo.label}] maxAbs error=${err.maxAbs}`
          ).toBeLessThan(1e-4);
        }
      }
    }
  });

  it('preserves Mode A and Mode B partial attenuation, harmonic preservation, and adaptive alpha across all 4 backend combinations', () => {
    const sr = 48000;
    const f0 = 220;
    const roughSig = generateSignal({
      type: 'period_tripling',
      sampleRate: sr,
      durationSec: 0.9,
      f0,
      subHarmonicLevel: 0.45,
      noiseAmount: 0.0,
      vibratoDepthCents: 0,
      vibratoRateHz: 5,
      spectralEnvelope: 'vocal_slope',
      seed: 1337,
    });

    for (const algo of ['A', 'B'] as const) {
      const refRender = renderOffline(
        roughSig.samples,
        sr,
        {
          ...DEFAULT_PARAMETERS,
          algorithm: algo,
          amount: 100,
          adaptive: 0,
          residualPreserve: 0,
          pitchBackend: 'reference',
          noiseFloorBackend: 'reference',
        },
        512,
        true
      );
      const refPartials = measureIndividualPartials(
        roughSig.samples,
        refRender.samples,
        sr,
        f0,
        3,
        0.45,
        2500
      );
      const refAdaptive = evaluateCleanTransparency(roughSig.samples, sr, {
        ...DEFAULT_PARAMETERS,
        algorithm: algo,
        pitchBackend: 'reference',
        noiseFloorBackend: 'reference',
      });

      for (const combo of BACKEND_COMBOS.slice(1)) {
        const optRender = renderOffline(
          roughSig.samples,
          sr,
          {
            ...DEFAULT_PARAMETERS,
            algorithm: algo,
            amount: 100,
            adaptive: 0,
            residualPreserve: 0,
            pitchBackend: combo.pitchBackend,
            noiseFloorBackend: combo.noiseFloorBackend,
          },
          512,
          true
        );
        const optPartials = measureIndividualPartials(
          roughSig.samples,
          optRender.samples,
          sr,
          f0,
          3,
          0.45,
          2500
        );
        const optAdaptive = evaluateCleanTransparency(roughSig.samples, sr, {
          ...DEFAULT_PARAMETERS,
          algorithm: algo,
          pitchBackend: combo.pitchBackend,
          noiseFloorBackend: combo.noiseFloorBackend,
        });

        expect(optPartials.harmonicMaxAbsDeltaDb).toBeLessThan(1.5);
        expect(optPartials.subHarmonicMeanAttenDb).toBeGreaterThan(15.0);
        expect(
          Math.abs(optPartials.subHarmonicMeanAttenDb - refPartials.subHarmonicMeanAttenDb)
        ).toBeLessThan(0.05);
        expect(
          Math.abs(optAdaptive.meanEffectiveAlpha - refAdaptive.meanEffectiveAlpha)
        ).toBeLessThan(1e-4);
      }
    }
  });

  it('maintains multi-block invariance, multi-SR parity, telemetry invariance, and structuralLock safety under O/O', () => {
    // 1. Multi-block (64, 128, 256, 512) bit-identical streaming for O/O
    const sr = 48000;
    const sig = generateSignal({
      type: 'formant_vowel',
      sampleRate: sr,
      durationSec: 0.4,
      f0: 220,
      subHarmonicLevel: 0.4,
      noiseAmount: 0.05,
      vibratoDepthCents: 25,
      vibratoRateHz: 5,
      spectralEnvelope: 'formant_a',
      seed: 99,
    });

    const paramsOO: Partial<VeludoParameters> = {
      ...DEFAULT_PARAMETERS,
      algorithm: 'B',
      amount: 75,
      adaptive: 70,
      pitchBackend: 'optimized',
      noiseFloorBackend: 'optimized',
    };

    const runBlock = (blockSize: number, telemetryMode: 'full' | 'scalar' | 'off') => {
      const eng = new VeludoEngine(sr, paramsOO);
      eng.setTelemetryMode(telemetryMode);
      eng.setParameters(paramsOO, true);
      const out = new Float32Array(sig.samples.length);
      for (let off = 0; off < sig.samples.length; off += blockSize) {
        const n = Math.min(blockSize, sig.samples.length - off);
        eng.processBlock(sig.samples.subarray(off, off + n), out.subarray(off, off + n), n);
      }
      return out;
    };

    const out128 = runBlock(128, 'full');
    for (const bs of [64, 256, 512]) {
      const outBs = runBlock(bs, 'full');
      expect(sha256Float32(outBs)).toBe(sha256Float32(out128));
    }

    // Telemetry invariance under O/O
    expect(sha256Float32(runBlock(128, 'scalar'))).toBe(sha256Float32(out128));
    expect(sha256Float32(runBlock(128, 'off'))).toBe(sha256Float32(out128));

    // 2. Multi-SR (44.1 / 96 kHz) O/O vs R/R parity
    for (const testSr of [44100, 96000]) {
      const srSig = generateSignal({
        type: 'period_tripling',
        sampleRate: testSr,
        durationSec: 0.35,
        f0: 220,
        subHarmonicLevel: 0.4,
        noiseAmount: 0.02,
        vibratoDepthCents: 0,
        vibratoRateHz: 5,
        spectralEnvelope: 'vocal_slope',
        seed: 55,
      });
      const rOut = renderOffline(
        srSig.samples,
        testSr,
        { ...paramsOO, pitchBackend: 'reference', noiseFloorBackend: 'reference' },
        256,
        true
      ).samples;
      const oOut = renderOffline(srSig.samples, testSr, paramsOO, 256, true).samples;
      const err = computeLinearErrors(oOut, rOut);
      expect(err.rms, `SR=${testSr} O/O vs R/R RMS=${err.rms}`).toBeLessThan(1e-5);
    }

    // 3. StructuralLock protects backend switches during active streaming, allows when stopped
    const eng = new VeludoEngine(sr, { pitchBackend: 'reference', noiseFloorBackend: 'reference' });
    eng.setStructuralLock(true);
    eng.setParameters({ pitchBackend: 'optimized', noiseFloorBackend: 'optimized', amount: 80 });
    expect(eng.getParameters().pitchBackend).toBe('reference');
    expect(eng.getParameters().noiseFloorBackend).toBe('reference');
    expect(eng.getParameters().amount).toBe(80);

    eng.setStructuralLock(false);
    eng.setParameters({ pitchBackend: 'optimized', noiseFloorBackend: 'optimized', amount: 0, deltaListen: true }, true);
    expect(eng.getParameters().pitchBackend).toBe('optimized');
    expect(eng.getParameters().noiseFloorBackend).toBe('optimized');

    const deltaOut = new Float32Array(sig.samples.length);
    eng.processBlock(sig.samples, deltaOut, sig.samples.length);
    const zeros = new Float32Array(sig.samples.length);
    expect(computeRmsErrorDb(deltaOut, zeros, 4096, sig.samples.length - 2048)).toBeLessThan(-100);
  });
});
