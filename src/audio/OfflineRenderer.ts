/**
 * OfflineRenderer — Executes the EXACT same VeludoEngine DSP core offline
 * for deterministic WAV export, A/B measurement, and streaming equivalence tests.
 *
 * Automatically compensates for exact algorithmic latency (`engine.latencySamples`)
 * by appending zero-padding tail and discarding the initial latency prefix so the
 * rendered output aligns sample-for-sample with the original input.
 */

import { VeludoParameters } from '../dsp/engine/Parameters';
import { VeludoEngine } from '../dsp/engine/VeludoEngine';

export interface OfflineRenderResult {
  samples: Float32Array;
  sampleRate: number;
  latencySamples: number;
  elapsedMs: number;
  realtimeFactor: number;
}

export function renderOffline(
  input: Float32Array,
  sampleRate: number,
  params: Partial<VeludoParameters>,
  blockSize: number = 512,
  compensateLatency: boolean = true
): OfflineRenderResult {
  const engine = new VeludoEngine(sampleRate, params);
  engine.setCaptureDiagnostics(false);
  engine.setParameters(params, true); // Snap smoothers for deterministic offline start

  const latency = engine.latencySamples;
  const n = input.length;
  const totalToRun = compensateLatency ? n + latency : n;

  const rawOut = new Float32Array(totalToRun);
  const inChunk = new Float32Array(blockSize);
  const outChunk = new Float32Array(blockSize);

  const t0 = typeof performance !== 'undefined' ? performance.now() : Date.now();

  let offset = 0;
  while (offset < totalToRun) {
    const count = Math.min(blockSize, totalToRun - offset);
    for (let i = 0; i < count; i++) {
      const idx = offset + i;
      inChunk[i] = idx < n ? input[idx] : 0.0;
    }
    engine.processBlock(inChunk, outChunk, count);
    for (let i = 0; i < count; i++) {
      rawOut[offset + i] = outChunk[i];
    }
    offset += count;
  }

  const elapsedMs = (typeof performance !== 'undefined' ? performance.now() : Date.now()) - t0;
  const durationMs = (n / sampleRate) * 1000.0;
  const realtimeFactor = elapsedMs > 0 ? durationMs / elapsedMs : 0;

  let aligned: Float32Array;
  if (compensateLatency) {
    aligned = rawOut.subarray(latency, latency + n).slice();
  } else {
    aligned = rawOut;
  }

  return {
    samples: aligned,
    sampleRate,
    latencySamples: latency,
    elapsedMs,
    realtimeFactor,
  };
}
