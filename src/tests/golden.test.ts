import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { renderOffline } from '../audio/OfflineRenderer';
import { computeRmsErrorDb } from '../dsp/analysis/ValidationMetrics';
import { VeludoParameters } from '../dsp/engine/Parameters';
import { generateSignal, SignalLabConfig } from '../dsp/signals/SignalLabGenerator';

interface GoldenFixtureFile {
  schemaVersion: string;
  fixtureId: string;
  description: string;
  sampleRate: number;
  fftSize: number;
  windowType: string;
  blockSize: number;
  latencySamples: number;
  compensateLatency: boolean;
  seed: number;
  signalConfig: SignalLabConfig;
  params: VeludoParameters;
  inputLength: number;
  outputLength: number;
  inputSha256: string;
  outputSha256: string;
  inputSamplesBase64: string;
  expectedOutputSamplesBase64: string;
}

interface GoldenManifest {
  schemaVersion: string;
  fixtureCount: number;
  fixtures: Array<{
    fixtureId: string;
    file: string;
    inputSha256: string;
    outputSha256: string;
  }>;
}

function sha256Float32(arr: Float32Array): string {
  const buf = Buffer.from(arr.buffer, arr.byteOffset, arr.byteLength);
  return crypto.createHash('sha256').update(buf).digest('hex');
}

function decodeFloat32Base64(b64: string): Float32Array {
  const buf = Buffer.from(b64, 'base64');
  // Copy into aligned ArrayBuffer so Float32Array view is always byteOffset-aligned
  const copy = new Uint8Array(buf.byteLength);
  copy.set(buf);
  return new Float32Array(copy.buffer);
}

describe('M1.1 — Versioned Golden Fixtures Parity (Section 14)', () => {
  const goldenDir = path.resolve(process.cwd(), 'fixtures/golden');
  const manifestPath = path.join(goldenDir, 'manifest.json');

  it('loads golden fixture manifest and verifies all 8 fixtures match bit-exact SHA-256 and numerical parity', () => {
    expect(fs.existsSync(manifestPath)).toBe(true);
    const manifest = JSON.parse(fs.readFileSync(manifestPath, 'utf8')) as GoldenManifest;
    expect(manifest.fixtureCount).toBe(8);
    expect(manifest.fixtures.length).toBe(8);

    for (const entry of manifest.fixtures) {
      const fixturePath = path.join(goldenDir, entry.file);
      expect(fs.existsSync(fixturePath)).toBe(true);

      const fixture = JSON.parse(fs.readFileSync(fixturePath, 'utf8')) as GoldenFixtureFile;
      expect(fixture.schemaVersion).toBe('1.1.0');
      expect(fixture.fixtureId).toBe(entry.fixtureId);

      // 1. Verify decoded binary input matches SignalLabGenerator and recorded SHA-256
      const storedInput = decodeFloat32Base64(fixture.inputSamplesBase64);
      const regenerated = generateSignal(fixture.signalConfig);
      expect(storedInput.length).toBe(fixture.inputLength);
      expect(sha256Float32(storedInput)).toBe(fixture.inputSha256);
      expect(sha256Float32(regenerated.samples)).toBe(fixture.inputSha256);

      // 2. Process decoded input through VeludoEngine Reference/Reference baseline
      const rendered = renderOffline(
        storedInput,
        fixture.sampleRate,
        {
          ...fixture.params,
          pitchBackend: 'reference',
          noiseFloorBackend: 'reference',
        },
        fixture.blockSize,
        fixture.compensateLatency
      );

      expect(rendered.latencySamples).toBe(fixture.latencySamples);
      expect(rendered.samples.length).toBe(fixture.outputLength);

      // 3. Bit-exact SHA-256 parity in TypeScript reference runtime
      const actualOutHash = sha256Float32(rendered.samples);
      expect(actualOutHash).toBe(fixture.outputSha256);
      expect(actualOutHash).toBe(entry.outputSha256);

      // 4. Verify RMS difference against decoded expected output is identically -300 dBFS (0.0)
      const expectedOut = decodeFloat32Base64(fixture.expectedOutputSamplesBase64);
      const rmsDiffDb = computeRmsErrorDb(rendered.samples, expectedOut, 0, expectedOut.length);
      expect(rmsDiffDb).toBeLessThan(-120);
    }
  });
});
