/**
 * VeludoWorklet — Real-time AudioWorkletProcessor executing the exact VeludoEngine DSP core.
 *
 * M1.1.1 Hardening (Sections 3.2 & 3.4):
 * - Uses centralized `TelemetryProtocol.ts` constants and indices (zero duplicated magic offsets).
 * - Measures complete `process()` quantum duration INCLUDING telemetry packing & `postMessage()`:
 *   explicitly separates (1) DSP-only time (`quantumDspMs`), (2) telemetry time (`quantumTelemetryMs`),
 *   (3) total `process()` time (`quantumLastMs` / `quantumMaxMs`), (4) quantum budget, and
 *   (5) deadline exceedance counts.
 * - Reports `timingAvailable: false` and `NaN` timings if high-resolution clock (`performance.now`)
 *   is unavailable in `AudioWorkletGlobalScope` (never masks unavailable timing as `0`).
 * - Supports explicit `sync` / `syncAck` MessagePort handshake for deterministic parameter verification.
 * - Double-buffered transferable ArrayBuffer return pool (2 pre-allocated slots) with buffer-return
 *   accounting (`buffersSentCount`, `buffersReturnedCount`, `droppedVisualFrames`).
 */

import { MAX_DIAG_HARM_PROT, MAX_DIAG_PEAKS, TelemetryMode, TimingSource } from '../dsp/engine/Diagnostics';
import { VeludoParameters } from '../dsp/engine/Parameters';
import {
  SCALAR_INDEX,
  SCALAR_PACKET_LEN,
  SPECTRAL_OFFSETS,
  TELEMETRY_MAX_BINS,
  TELEMETRY_PACKED_FLOATS,
  TELEMETRY_POOL_SLOTS,
  WorkletDiagnosticsMessage,
  WorkletInboundMessage,
  WorkletSyncAckMessage,
} from '../dsp/engine/TelemetryProtocol';
import { VeludoEngine } from '../dsp/engine/VeludoEngine';

export { SCALAR_PACKET_LEN, TELEMETRY_MAX_BINS, TELEMETRY_PACKED_FLOATS };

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

function hasWorkletClock(): boolean {
  return typeof performance !== 'undefined' && typeof performance.now === 'function';
}

function workletNowMs(): number {
  if (typeof performance !== 'undefined' && typeof performance.now === 'function') {
    return performance.now();
  }
  return Number.NaN;
}

class VeludoWorkletProcessor extends AudioWorkletProcessor {
  private readonly engine: VeludoEngine;
  private readonly sr: number;
  private readonly clockAvailable: boolean;
  private monoIn: Float32Array;
  private monoOut: Float32Array;

  private telemetryMode: TelemetryMode = 'full';
  private samplesSinceDiag: number = 0;
  private diagIntervalSamples: number;
  private droppedVisualFrames: number = 0;
  private buffersSentCount: number = 0;
  private buffersReturnedCount: number = 0;

  // Double-buffered transferable pools (owned by audio thread while in pool, returned by main thread)
  private readonly spectralPool: Array<ArrayBuffer | null>;
  private readonly scalarPool: Array<ArrayBuffer | null>;

  // Worklet-level quantum execution timing (measures entire process() duration including telemetry)
  private quantumMaxMs: number = Number.NaN;
  private quantumDeadlineExceeded: number = 0;
  private quantumCount: number = 0;
  private lastPostMessageOverheadMs: number = 0.0;

  constructor(options?: { processorOptions?: { initialParams?: Partial<VeludoParameters> } }) {
    super();
    this.sr = typeof sampleRate === 'number' && sampleRate > 0 ? sampleRate : 48000;
    this.clockAvailable = hasWorkletClock();
    this.engine = new VeludoEngine(this.sr, options?.processorOptions?.initialParams);
    this.monoIn = new Float32Array(256);
    this.monoOut = new Float32Array(256);
    this.diagIntervalSamples = Math.max(512, Math.round(this.sr / 30));

    this.spectralPool = new Array<ArrayBuffer | null>(TELEMETRY_POOL_SLOTS);
    this.scalarPool = new Array<ArrayBuffer | null>(TELEMETRY_POOL_SLOTS);
    for (let i = 0; i < TELEMETRY_POOL_SLOTS; i++) {
      this.spectralPool[i] = new ArrayBuffer(
        TELEMETRY_PACKED_FLOATS * Float32Array.BYTES_PER_ELEMENT
      );
      this.scalarPool[i] = new ArrayBuffer(SCALAR_PACKET_LEN * Float64Array.BYTES_PER_ELEMENT);
    }

    this.port.onmessage = (event: MessageEvent<WorkletInboundMessage>) => {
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
          this.quantumMaxMs = Number.NaN;
          this.quantumDeadlineExceeded = 0;
          this.quantumCount = 0;
          this.lastPostMessageOverheadMs = 0.0;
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
            if (this.returnToPool(this.scalarPool, msg.scalarBuffer)) {
              this.buffersReturnedCount++;
            }
          }
          if (msg.spectralBuffer && msg.spectralBuffer.byteLength > 0) {
            this.returnToPool(this.spectralPool, msg.spectralBuffer);
          }
          break;
        case 'sync': {
          const timingSource: TimingSource = this.clockAvailable ? 'high-res' : 'unavailable';
          const ack: WorkletSyncAckMessage = {
            type: 'syncAck',
            id: typeof msg.id === 'number' ? msg.id : 0,
            params: this.engine.getParameters(),
            telemetryMode: this.telemetryMode,
            timingSource,
            timingAvailable: this.clockAvailable,
            quantumCount: this.quantumCount,
            buffersSentCount: this.buffersSentCount,
            buffersReturnedCount: this.buffersReturnedCount,
            droppedVisualFrames: this.droppedVisualFrames,
          };
          this.port.postMessage(ack);
          break;
        }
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

  private returnToPool(pool: Array<ArrayBuffer | null>, buf: ArrayBuffer): boolean {
    for (let i = 0; i < pool.length; i++) {
      if (pool[i] === null) {
        pool[i] = buf;
        return true;
      }
    }
    return false;
  }

  public process(inputs: Float32Array[][], outputs: Float32Array[][]): boolean {
    const measureClock = this.clockAvailable && this.telemetryMode !== 'off';
    const tStart = measureClock ? workletNowMs() : Number.NaN;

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

    const quantumBudgetMs = (numSamples / this.sr) * 1000.0;
    const tAfterDsp = measureClock ? workletNowMs() : Number.NaN;
    const quantumDspMs =
      measureClock && Number.isFinite(tStart) && Number.isFinite(tAfterDsp)
        ? Math.max(0.0, tAfterDsp - tStart)
        : Number.NaN;

    if (this.telemetryMode === 'off') {
      return true;
    }

    let emittedTelemetry = false;
    this.samplesSinceDiag += numSamples;
    if (this.samplesSinceDiag >= this.diagIntervalSamples) {
      this.samplesSinceDiag = 0;
      emittedTelemetry = this.emitPooledDiagnostics(
        quantumBudgetMs,
        quantumDspMs,
        tStart,
        tAfterDsp
      );
    }

    // Record true total process() duration INCLUDING telemetry preparation & postMessage()
    if (measureClock && Number.isFinite(tStart)) {
      const tEnd = emittedTelemetry ? workletNowMs() : tAfterDsp;
      if (Number.isFinite(tEnd) && tEnd >= tStart) {
        const totalQuantumMs = Math.max(0.0, tEnd - tStart);
        this.quantumCount++;
        if (!Number.isFinite(this.quantumMaxMs) || totalQuantumMs > this.quantumMaxMs) {
          this.quantumMaxMs = totalQuantumMs;
        }
        if (totalQuantumMs > quantumBudgetMs) {
          this.quantumDeadlineExceeded++;
        }
      }
    }

    return true;
  }

  private emitPooledDiagnostics(
    quantumBudgetMs: number,
    quantumDspMs: number,
    tStart: number,
    tAfterDsp: number
  ): boolean {
    const scalarBuf = this.acquireFromPool(this.scalarPool);
    if (scalarBuf === null) {
      // Main thread has not returned a buffer yet: drop stale frame rather than allocating/queuing
      this.droppedVisualFrames++;
      return false;
    }

    let spectralBuf: ArrayBuffer | null = null;
    if (this.telemetryMode === 'full') {
      spectralBuf = this.acquireFromPool(this.spectralPool);
      if (spectralBuf === null) {
        this.returnToPool(this.scalarPool, scalarBuf);
        this.droppedVisualFrames++;
        return false;
      }
    }

    const d = this.engine.diagnostics;
    const sc = new Float64Array(scalarBuf);
    sc[SCALAR_INDEX.frameIndex] = d.frameIndex;
    sc[SCALAR_INDEX.sampleRate] = d.sampleRate;
    sc[SCALAR_INDEX.fftSize] = d.fftSize;
    sc[SCALAR_INDEX.hopSize] = d.hopSize;
    sc[SCALAR_INDEX.f0] = d.f0;
    sc[SCALAR_INDEX.pitchConfidence] = d.pitchConfidence;
    sc[SCALAR_INDEX.voicingConfidence] = d.voicingConfidence;
    sc[SCALAR_INDEX.isVoiced] = d.isVoiced ? 1 : 0;
    sc[SCALAR_INDEX.octaveAmbiguity] = d.octaveAmbiguity ? 1 : 0;
    sc[SCALAR_INDEX.pitchEffectiveMinHz] = d.pitchEffectiveMinHz;
    sc[SCALAR_INDEX.pitchEffectiveMaxHz] = d.pitchEffectiveMaxHz;
    sc[SCALAR_INDEX.pitchSupportedMinHz] = d.pitchSupportedMinHz;
    sc[SCALAR_INDEX.pitchRangeClamped] = d.pitchRangeClamped ? 1 : 0;
    sc[SCALAR_INDEX.pitchNearBoundary] = d.pitchNearBoundary ? 1 : 0;
    sc[SCALAR_INDEX.subHarmonicity] = d.subHarmonicity;
    sc[SCALAR_INDEX.shf] = d.shf;
    sc[SCALAR_INDEX.energySubHarmonicity] = d.energySubHarmonicity;
    sc[SCALAR_INDEX.harmonicEnergy] = d.harmonicEnergy;
    sc[SCALAR_INDEX.subHarmonicEnergy] = d.subHarmonicEnergy;
    sc[SCALAR_INDEX.residualEnergy] = d.residualEnergy;
    sc[SCALAR_INDEX.excitationSlopeDbPerKhz] = d.excitationSlopeDbPerKhz;
    sc[SCALAR_INDEX.transientProbability] = d.transientProbability;
    sc[SCALAR_INDEX.requestedAmount] = d.requestedAmount;
    sc[SCALAR_INDEX.effectiveAlpha] = d.effectiveAlpha;
    sc[SCALAR_INDEX.latencySamples] = d.latencySamples;
    sc[SCALAR_INDEX.frameProcessTimeMs] = d.frameProcessTimeMs;
    sc[SCALAR_INDEX.cpuLoadRatio] = d.cpuLoadRatio;
    sc[SCALAR_INDEX.inputRmsDb] = d.inputRmsDb;
    sc[SCALAR_INDEX.outputRmsDb] = d.outputRmsDb;
    sc[SCALAR_INDEX.levelMatchGainDb] = d.levelMatchGainDb;
    sc[SCALAR_INDEX.numBins] = d.numBins;
    sc[SCALAR_INDEX.modeCRoughnessConf] = d.modeCRoughnessConf;
    sc[SCALAR_INDEX.modeCF02Conf] = d.modeCF02Conf;
    sc[SCALAR_INDEX.modeCF03Conf] = d.modeCF03Conf;
    sc[SCALAR_INDEX.modeCDominantHypothesis] = d.modeCDominantHypothesis;
    sc[SCALAR_INDEX.modeCCandidateCount] = d.modeCCandidateCount;
    sc[SCALAR_INDEX.modeCApprovedCount] = d.modeCApprovedCount;
    sc[SCALAR_INDEX.modeCRejectedCount] = d.modeCRejectedCount;
    sc[SCALAR_INDEX.modeCTrajectoryCount] = d.modeCTrajectoryCount;
    sc[SCALAR_INDEX.modeCVibratoProtectLevel] = d.modeCVibratoProtectLevel;
    sc[SCALAR_INDEX.modeCVibratoDepthCents] = d.modeCVibratoDepthCents;
    sc[SCALAR_INDEX.modeCRemovedEnergyRatio] = d.modeCRemovedEnergyRatio;
    sc[SCALAR_INDEX.modeCAffectedBinsPct] = d.modeCAffectedBinsPct;
    sc[SCALAR_INDEX.modeCMeanAttenDb] = d.modeCMeanAttenDb;
    sc[SCALAR_INDEX.modeCMaxAttenDb] = d.modeCMaxAttenDb;
    sc[SCALAR_INDEX.spectralResolvability] = d.spectralResolvability;
    sc[SCALAR_INDEX.resolvabilityF02] = d.resolvabilityF02;
    sc[SCALAR_INDEX.resolvabilityF03] = d.resolvabilityF03;
    sc[SCALAR_INDEX.lowResWarning] = d.lowResWarning ? 1 : 0;
    sc[SCALAR_INDEX.c2HarmonicCollisionBins] = d.c2HarmonicCollisionBins;
    sc[SCALAR_INDEX.c2MaxHarmonicResidualAttenDb] = d.c2MaxHarmonicResidualAttenDb;
    sc[SCALAR_INDEX.c2ObsoleteNotchBins] = d.c2ObsoleteNotchBins;
    sc[SCALAR_INDEX.c2OnsetProtectionLevel] = d.c2OnsetProtectionLevel;
    sc[SCALAR_INDEX.hybridBlendWeight] = d.hybridBlendWeight;
    sc[SCALAR_INDEX.hybridUnexplainedRoughness] = d.hybridUnexplainedRoughness;

    if (spectralBuf !== null) {
      const sp = new Float32Array(spectralBuf);
      const numBins = Math.min(d.numBins, TELEMETRY_MAX_BINS);
      const offProc = SPECTRAL_OFFSETS.processedMagDb;
      const offDelta = SPECTRAL_OFFSETS.deltaMagDb;
      const offMask = SPECTRAL_OFFSETS.spectralMask;
      const offHFreq = SPECTRAL_OFFSETS.harmonicPeakFreqs;
      const offHDb = SPECTRAL_OFFSETS.harmonicPeakDb;
      const offSFreq = SPECTRAL_OFFSETS.subHarmonicPeakFreqs;
      const offSDb = SPECTRAL_OFFSETS.subHarmonicPeakDb;
      const offCFreq = SPECTRAL_OFFSETS.candidatePeakFreqs;
      const offCDb = SPECTRAL_OFFSETS.candidatePeakDb;
      const offCConf = SPECTRAL_OFFSETS.candidatePeakConf;
      const offCAppr = SPECTRAL_OFFSETS.candidatePeakApproved;
      const offHPLo = SPECTRAL_OFFSETS.harmonicProtLowHz;
      const offHPHi = SPECTRAL_OFFSETS.harmonicProtHighHz;

      for (let k = 0; k < numBins; k++) {
        sp[k] = d.originalMagDb[k];
        sp[offProc + k] = d.processedMagDb[k];
        sp[offDelta + k] = d.deltaMagDb[k];
        sp[offMask + k] = d.spectralMask[k];
      }
      const hCnt = Math.min(d.harmonicPeakCount, MAX_DIAG_PEAKS);
      const sCnt = Math.min(d.subHarmonicPeakCount, MAX_DIAG_PEAKS);
      const cCnt = Math.min(d.candidatePeakCount, MAX_DIAG_PEAKS);
      const hpCnt = Math.min(d.harmonicProtCount, MAX_DIAG_HARM_PROT);
      for (let i = 0; i < hCnt; i++) {
        sp[offHFreq + i] = d.harmonicPeakFreqs[i];
        sp[offHDb + i] = d.harmonicPeakDb[i];
      }
      for (let i = 0; i < sCnt; i++) {
        sp[offSFreq + i] = d.subHarmonicPeakFreqs[i];
        sp[offSDb + i] = d.subHarmonicPeakDb[i];
      }
      for (let i = 0; i < cCnt; i++) {
        sp[offCFreq + i] = d.candidatePeakFreqs[i];
        sp[offCDb + i] = d.candidatePeakDb[i];
        sp[offCConf + i] = d.candidatePeakConf[i];
        sp[offCAppr + i] = d.candidatePeakApproved[i];
      }
      for (let i = 0; i < hpCnt; i++) {
        sp[offHPLo + i] = d.harmonicProtLowHz[i];
        sp[offHPHi + i] = d.harmonicProtHighHz[i];
      }
    }

    const timingAvailable = this.clockAvailable && Number.isFinite(tStart);
    const timingSource: TimingSource = timingAvailable ? 'high-res' : 'unavailable';
    const tBeforePost = timingAvailable ? workletNowMs() : Number.NaN;
    const prepMs =
      timingAvailable && Number.isFinite(tAfterDsp) && Number.isFinite(tBeforePost)
        ? Math.max(0.0, tBeforePost - tAfterDsp)
        : Number.NaN;
    const estTelemetryMs = timingAvailable ? prepMs + this.lastPostMessageOverheadMs : Number.NaN;
    const estTotalMs = timingAvailable ? quantumDspMs + estTelemetryMs : Number.NaN;
    const reportedMaxMs = timingAvailable
      ? Number.isFinite(this.quantumMaxMs)
        ? Math.max(this.quantumMaxMs, estTotalMs)
        : estTotalMs
      : Number.NaN;

    this.buffersSentCount++;

    const payload: WorkletDiagnosticsMessage = {
      type: 'diagnostics',
      scalarBuffer: scalarBuf,
      spectralBuffer: spectralBuf,
      harmonicPeakCount: spectralBuf !== null ? Math.min(d.harmonicPeakCount, MAX_DIAG_PEAKS) : 0,
      subHarmonicPeakCount:
        spectralBuf !== null ? Math.min(d.subHarmonicPeakCount, MAX_DIAG_PEAKS) : 0,
      candidatePeakCount:
        spectralBuf !== null ? Math.min(d.candidatePeakCount, MAX_DIAG_PEAKS) : 0,
      harmonicProtCount:
        spectralBuf !== null ? Math.min(d.harmonicProtCount, MAX_DIAG_HARM_PROT) : 0,
      timingSource,
      timingAvailable,
      quantumBudgetMs,
      quantumDspMs: timingAvailable ? quantumDspMs : Number.NaN,
      quantumTelemetryMs: estTelemetryMs,
      quantumLastMs: estTotalMs,
      quantumMaxMs: reportedMaxMs,
      quantumDeadlineExceeded: this.quantumDeadlineExceeded,
      quantumCount: this.quantumCount + (timingAvailable ? 1 : 0),
      droppedVisualFrames: this.droppedVisualFrames,
      buffersSentCount: this.buffersSentCount,
      buffersReturnedCount: this.buffersReturnedCount,
    };

    if (spectralBuf !== null) {
      this.port.postMessage(payload, [scalarBuf, spectralBuf]);
    } else {
      this.port.postMessage(payload, [scalarBuf]);
    }

    if (timingAvailable && Number.isFinite(tBeforePost)) {
      const tAfterPost = workletNowMs();
      if (Number.isFinite(tAfterPost) && tAfterPost >= tBeforePost) {
        this.lastPostMessageOverheadMs = Math.max(0.0, tAfterPost - tBeforePost);
      }
    }

    return true;
  }
}

registerProcessor('veludo-processor', VeludoWorkletProcessor);
