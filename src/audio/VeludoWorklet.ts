/**
 * VeludoWorklet — Real-time AudioWorkletProcessor executing the exact VeludoEngine DSP core.
 *
 * M1.1 Hardening (Sections 6, 7, 8, 9):
 * - Double-buffered transferable ArrayBuffer return pool (2 pre-allocated slots):
 *   eliminates per-frame Float32Array allocations during spectral telemetry.
 * - Automatic stale-frame drop when the main thread is busy (never queues unbounded messages
 *   and never allocates fallback buffers on the audio thread).
 * - Runtime-configurable telemetry mode ('full' | 'scalar' | 'off') and update rate (Hz).
 * - Scalar-only path transfers zero ArrayBuffers; 'off' mode emits zero IPC messages.
 * - Musical note text formatting is never performed on the audio thread.
 * - Measures real total AudioWorklet `process()` quantum execution time (including downmix,
 *   FFT/IFFT, STFT, OLA, analysis, and output copy) against exact quantum budget.
 */

import { MAX_DIAG_PEAKS, TelemetryMode } from '../dsp/engine/Diagnostics';
import { VeludoParameters } from '../dsp/engine/Parameters';
import { VeludoEngine } from '../dsp/engine/VeludoEngine';

declare const sampleRate: number;

declare abstract class AudioWorkletProcessor {
  readonly port: MessagePort;
  constructor(options?: unknown);
  abstract process(
    inputs: Float32Array[][],
    outputs: Float32Array[][],
    parameters: Record<string, Float32Array>
  ): boolean;
}

declare function registerProcessor(
  name: string,
  processorCtor: new (options?: {
    processorOptions?: { initialParams?: Partial<VeludoParameters> };
  }) => AudioWorkletProcessor
): void;

// Fixed-capacity packed spectral telemetry buffer layout (supports up to FFT 4096 -> 2049 bins):
// [0 .. MAX_BINS-1]:                       originalMagDb
// [MAX_BINS .. 2*MAX_BINS-1]:              processedMagDb
// [2*MAX_BINS .. 3*MAX_BINS-1]:            deltaMagDb
// [3*MAX_BINS .. 4*MAX_BINS-1]:            spectralMask
// [4*MAX_BINS .. +MAX_PEAKS]:              harmonicPeakFreqs
// [4*MAX_BINS + MAX_PEAKS .. +MAX_PEAKS]:  harmonicPeakDb
// [4*MAX_BINS + 2*MAX_PEAKS .. +MAX_PEAKS]:subHarmonicPeakFreqs
// [4*MAX_BINS + 3*MAX_PEAKS .. +MAX_PEAKS]:subHarmonicPeakDb
export const TELEMETRY_MAX_BINS = 2049;
export const TELEMETRY_PACKED_FLOATS = TELEMETRY_MAX_BINS * 4 + MAX_DIAG_PEAKS * 4;
const POOL_SLOTS = 2;

// Compact scalar packet (31 float64 values) — zero string allocations on audio thread!
export const SCALAR_PACKET_LEN = 31;

interface WorkletMessage {
  type:
    | 'setParams'
    | 'reset'
    | 'setTelemetryMode'
    | 'setTelemetryHz'
    | 'setStructuralLock'
    | 'returnBuffers';
  params?: Partial<VeludoParameters>;
  mode?: TelemetryMode;
  hz?: number;
  locked?: boolean;
  spectralBuffer?: ArrayBuffer;
  scalarBuffer?: ArrayBuffer;
}

function workletNowMs(): number {
  if (typeof performance !== 'undefined' && typeof performance.now === 'function') {
    return performance.now();
  }
  return -1;
}

class VeludoWorkletProcessor extends AudioWorkletProcessor {
  private readonly engine: VeludoEngine;
  private readonly sr: number;
  private monoIn: Float32Array;
  private monoOut: Float32Array;

  private telemetryMode: TelemetryMode = 'full';
  private samplesSinceDiag: number = 0;
  private diagIntervalSamples: number;
  private droppedVisualFrames: number = 0;

  // Double-buffered transferable pools (owned by audio thread while in pool, returned by main thread)
  private readonly spectralPool: Array<ArrayBuffer | null>;
  private readonly scalarPool: Array<ArrayBuffer | null>;

  // Worklet-level quantum execution timing (measures entire process() duration)
  private quantumMaxMs: number = 0.0;
  private quantumDeadlineExceeded: number = 0;
  private quantumCount: number = 0;

  constructor(options?: { processorOptions?: { initialParams?: Partial<VeludoParameters> } }) {
    super();
    this.sr = typeof sampleRate === 'number' && sampleRate > 0 ? sampleRate : 48000;
    this.engine = new VeludoEngine(this.sr, options?.processorOptions?.initialParams);
    this.monoIn = new Float32Array(256);
    this.monoOut = new Float32Array(256);
    this.diagIntervalSamples = Math.max(512, Math.round(this.sr / 30));

    this.spectralPool = new Array<ArrayBuffer | null>(POOL_SLOTS);
    this.scalarPool = new Array<ArrayBuffer | null>(POOL_SLOTS);
    for (let i = 0; i < POOL_SLOTS; i++) {
      this.spectralPool[i] = new ArrayBuffer(TELEMETRY_PACKED_FLOATS * Float32Array.BYTES_PER_ELEMENT);
      this.scalarPool[i] = new ArrayBuffer(SCALAR_PACKET_LEN * Float64Array.BYTES_PER_ELEMENT);
    }

    this.port.onmessage = (event: MessageEvent<WorkletMessage>) => {
      const msg = event.data;
      if (!msg) return;
      switch (msg.type) {
        case 'setParams':
          if (msg.params) {
            this.engine.setParameters(msg.params, false);
          }
          break;
        case 'reset':
          this.engine.reset();
          this.quantumMaxMs = 0.0;
          this.quantumDeadlineExceeded = 0;
          this.quantumCount = 0;
          this.droppedVisualFrames = 0;
          break;
        case 'setTelemetryMode':
          if (msg.mode === 'full' || msg.mode === 'scalar' || msg.mode === 'off') {
            this.telemetryMode = msg.mode;
            this.engine.setTelemetryMode(msg.mode);
          }
          break;
        case 'setTelemetryHz':
          if (typeof msg.hz === 'number' && Number.isFinite(msg.hz)) {
            const clampedHz = Math.max(2, Math.min(60, msg.hz));
            this.diagIntervalSamples = Math.max(512, Math.round(this.sr / clampedHz));
          }
          break;
        case 'setStructuralLock':
          this.engine.setStructuralLock(Boolean(msg.locked));
          break;
        case 'returnBuffers':
          if (msg.scalarBuffer && msg.scalarBuffer.byteLength > 0) {
            this.returnToPool(this.scalarPool, msg.scalarBuffer);
          }
          if (msg.spectralBuffer && msg.spectralBuffer.byteLength > 0) {
            this.returnToPool(this.spectralPool, msg.spectralBuffer);
          }
          break;
      }
    };
  }

  private acquireFromPool(pool: Array<ArrayBuffer | null>): ArrayBuffer | null {
    for (let i = 0; i < pool.length; i++) {
      const buf = pool[i];
      if (buf !== null && buf.byteLength > 0) {
        pool[i] = null;
        return buf;
      }
    }
    return null;
  }

  private returnToPool(pool: Array<ArrayBuffer | null>, buf: ArrayBuffer): void {
    for (let i = 0; i < pool.length; i++) {
      if (pool[i] === null) {
        pool[i] = buf;
        return;
      }
    }
  }

  public process(inputs: Float32Array[][], outputs: Float32Array[][]): boolean {
    const tStart = this.telemetryMode !== 'off' ? workletNowMs() : -1;

    const input = inputs[0];
    const output = outputs[0];

    if (!output || output.length === 0) {
      return true;
    }

    const numSamples = output[0].length;
    if (numSamples === 0) {
      return true;
    }

    if (this.monoIn.length < numSamples) {
      this.monoIn = new Float32Array(numSamples);
      this.monoOut = new Float32Array(numSamples);
    }

    const monoIn = this.monoIn;
    const monoOut = this.monoOut;

    if (!input || input.length === 0 || !input[0]) {
      monoIn.fill(0, 0, numSamples);
    } else if (input.length === 1) {
      const ch0 = input[0];
      for (let i = 0; i < numSamples; i++) {
        monoIn[i] = ch0[i];
      }
    } else {
      const ch0 = input[0];
      const ch1 = input[1];
      for (let i = 0; i < numSamples; i++) {
        monoIn[i] = 0.5 * (ch0[i] + ch1[i]);
      }
    }

    this.engine.processBlock(monoIn, monoOut, numSamples);

    for (let ch = 0; ch < output.length; ch++) {
      const outCh = output[ch];
      for (let i = 0; i < numSamples; i++) {
        outCh[i] = monoOut[i];
      }
    }

    // Measure complete worklet process() quantum elapsed time
    let quantumLastMs = 0.0;
    const quantumBudgetMs = (numSamples / this.sr) * 1000.0;
    if (tStart >= 0) {
      const tEnd = workletNowMs();
      if (tEnd >= tStart) {
        quantumLastMs = tEnd - tStart;
        this.quantumCount++;
        if (quantumLastMs > this.quantumMaxMs) {
          this.quantumMaxMs = quantumLastMs;
        }
        if (quantumLastMs > quantumBudgetMs) {
          this.quantumDeadlineExceeded++;
        }
      }
    }

    if (this.telemetryMode === 'off') {
      return true;
    }

    this.samplesSinceDiag += numSamples;
    if (this.samplesSinceDiag >= this.diagIntervalSamples) {
      this.samplesSinceDiag = 0;
      this.emitPooledDiagnostics(quantumBudgetMs, quantumLastMs);
    }

    return true;
  }

  private emitPooledDiagnostics(quantumBudgetMs: number, quantumLastMs: number): void {
    const scalarBuf = this.acquireFromPool(this.scalarPool);
    if (scalarBuf === null) {
      // Main thread has not returned a buffer yet: drop stale frame rather than allocating/queuing
      this.droppedVisualFrames++;
      return;
    }

    let spectralBuf: ArrayBuffer | null = null;
    if (this.telemetryMode === 'full') {
      spectralBuf = this.acquireFromPool(this.spectralPool);
      if (spectralBuf === null) {
        this.returnToPool(this.scalarPool, scalarBuf);
        this.droppedVisualFrames++;
        return;
      }
    }

    const d = this.engine.diagnostics;
    const sc = new Float64Array(scalarBuf);
    sc[0] = d.frameIndex;
    sc[1] = d.sampleRate;
    sc[2] = d.fftSize;
    sc[3] = d.hopSize;
    sc[4] = d.f0;
    sc[5] = d.pitchConfidence;
    sc[6] = d.voicingConfidence;
    sc[7] = d.isVoiced ? 1 : 0;
    sc[8] = d.octaveAmbiguity ? 1 : 0;
    sc[9] = d.pitchEffectiveMinHz;
    sc[10] = d.pitchEffectiveMaxHz;
    sc[11] = d.pitchSupportedMinHz;
    sc[12] = d.pitchRangeClamped ? 1 : 0;
    sc[13] = d.pitchNearBoundary ? 1 : 0;
    sc[14] = d.subHarmonicity;
    sc[15] = d.shf;
    sc[16] = d.energySubHarmonicity;
    sc[17] = d.harmonicEnergy;
    sc[18] = d.subHarmonicEnergy;
    sc[19] = d.residualEnergy;
    sc[20] = d.excitationSlopeDbPerKhz;
    sc[21] = d.transientProbability;
    sc[22] = d.requestedAmount;
    sc[23] = d.effectiveAlpha;
    sc[24] = d.latencySamples;
    sc[25] = d.frameProcessTimeMs;
    sc[26] = d.cpuLoadRatio;
    sc[27] = d.inputRmsDb;
    sc[28] = d.outputRmsDb;
    sc[29] = d.levelMatchGainDb;
    sc[30] = d.numBins;

    if (spectralBuf !== null) {
      const sp = new Float32Array(spectralBuf);
      const numBins = Math.min(d.numBins, TELEMETRY_MAX_BINS);
      const offProc = TELEMETRY_MAX_BINS;
      const offDelta = TELEMETRY_MAX_BINS * 2;
      const offMask = TELEMETRY_MAX_BINS * 3;
      const offHFreq = TELEMETRY_MAX_BINS * 4;
      const offHDb = offHFreq + MAX_DIAG_PEAKS;
      const offSFreq = offHDb + MAX_DIAG_PEAKS;
      const offSDb = offSFreq + MAX_DIAG_PEAKS;

      for (let k = 0; k < numBins; k++) {
        sp[k] = d.originalMagDb[k];
        sp[offProc + k] = d.processedMagDb[k];
        sp[offDelta + k] = d.deltaMagDb[k];
        sp[offMask + k] = d.spectralMask[k];
      }
      for (let i = 0; i < d.harmonicPeakCount; i++) {
        sp[offHFreq + i] = d.harmonicPeakFreqs[i];
        sp[offHDb + i] = d.harmonicPeakDb[i];
      }
      for (let i = 0; i < d.subHarmonicPeakCount; i++) {
        sp[offSFreq + i] = d.subHarmonicPeakFreqs[i];
        sp[offSDb + i] = d.subHarmonicPeakDb[i];
      }

      this.port.postMessage(
        {
          type: 'diagnostics',
          scalarBuffer: scalarBuf,
          spectralBuffer: spectralBuf,
          harmonicPeakCount: d.harmonicPeakCount,
          subHarmonicPeakCount: d.subHarmonicPeakCount,
          quantumBudgetMs,
          quantumLastMs,
          quantumMaxMs: this.quantumMaxMs,
          quantumDeadlineExceeded: this.quantumDeadlineExceeded,
          quantumCount: this.quantumCount,
          droppedVisualFrames: this.droppedVisualFrames,
        },
        [scalarBuf, spectralBuf]
      );
    } else {
      this.port.postMessage(
        {
          type: 'diagnostics',
          scalarBuffer: scalarBuf,
          spectralBuffer: null,
          harmonicPeakCount: 0,
          subHarmonicPeakCount: 0,
          quantumBudgetMs,
          quantumLastMs,
          quantumMaxMs: this.quantumMaxMs,
          quantumDeadlineExceeded: this.quantumDeadlineExceeded,
          quantumCount: this.quantumCount,
          droppedVisualFrames: this.droppedVisualFrames,
        },
        [scalarBuf]
      );
    }
  }
}

registerProcessor('veludo-processor', VeludoWorkletProcessor);
