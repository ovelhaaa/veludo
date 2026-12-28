/**
 * AudioEngine — Web Audio API host bridging local file playback, Signal Lab buffers,
 * live microphone/interface capture, and the real-time VeludoWorklet DSP node.
 *
 * M1.1 Hardening:
 * - Implements the return side of the Worklet double-buffered transferable telemetry pool
 *   (immediately returning ArrayBuffers after copying into the main-thread display snapshot).
 * - Formats musical note strings (`freqToMusicalNote`) strictly on the main thread.
 * - Enforces conservative structural locking (`setStructuralLock(true)`) during active
 *   playback or live microphone streaming, and resets DSP state cleanly on seek/stop/source change.
 * - Exposes runtime `setTelemetryMode('full' | 'scalar' | 'off')` and `setTelemetryHz(hz)`.
 */

import {
  createDiagnosticsSnapshot,
  DiagnosticsSnapshot,
  freqToMusicalNote,
  MAX_DIAG_HARM_PROT,
  MAX_DIAG_PEAKS,
  TelemetryMode,
} from '../dsp/engine/Diagnostics';
import { DEFAULT_PARAMETERS, VeludoParameters } from '../dsp/engine/Parameters';
import {
  SCALAR_INDEX,
  SPECTRAL_OFFSETS,
  TELEMETRY_MAX_BINS,
  WorkletDiagnosticsMessage,
} from '../dsp/engine/TelemetryProtocol';
import { renderOffline } from './OfflineRenderer';
import { downloadWav, WavBitDepth } from './WavExporter';
import workletUrl from './VeludoWorklet.ts?worker&url';

export type InputSourceMode = 'file' | 'signal' | 'mic';

export interface TimelineEntry {
  f0: number;
  pitchConfidence: number;
  voicingConfidence: number;
  isVoiced: boolean;
  subHarmonicity: number;
  requestedAmount: number;
  effectiveAlpha: number;
  transientProbability: number;
}

export interface AudioTransportState {
  sourceMode: InputSourceMode;
  sourceLabel: string;
  isPlaying: boolean;
  isMicActive: boolean;
  isTransportActive: boolean;
  loop: boolean;
  durationSec: number;
  currentTimeSec: number;
  sampleRate: number;
  hasBuffer: boolean;
  telemetryMode: TelemetryMode;
  errorMessage: string | null;
}

export const TIMELINE_CAPACITY = 260;
export const SPECTROGRAM_COLUMNS = 220;
export const SPECTROGRAM_BINS = 256;

type PooledDiagMessage = WorkletDiagnosticsMessage;

export class AudioEngine {
  private ctx: AudioContext | null = null;
  private workletNode: AudioWorkletNode | null = null;
  private sourceNode: AudioBufferSourceNode | null = null;
  private micStream: MediaStream | null = null;
  private micSourceNode: MediaStreamAudioSourceNode | null = null;
  private workletLoaded: boolean = false;

  private audioBuffer: AudioBuffer | null = null;
  private monoSourceData: Float32Array | null = null;

  private params: VeludoParameters = { ...DEFAULT_PARAMETERS };
  private telemetryMode: TelemetryMode = 'full';
  private telemetryHz: number = 30;
  private sourceMode: InputSourceMode = 'signal';
  private sourceLabel: string = 'Signal Lab — Period Tripling (f0/3)';
  private isPlaying: boolean = false;
  private isMicActive: boolean = false;
  private loop: boolean = true;
  private playStartContextTime: number = 0;
  private pauseOffsetSec: number = 0;
  private errorMessage: string | null = null;

  // Decoupled real-time visualization store (polled by requestAnimationFrame)
  public latestDiagnostics: DiagnosticsSnapshot = createDiagnosticsSnapshot(2048, 512, 48000);
  public diagnosticsVersion: number = 0;
  public droppedVisualFrames: number = 0;

  // Rolling timeline ring buffer
  public readonly timeline: TimelineEntry[] = [];
  public timelineHead: number = 0;
  public timelineLength: number = 0;

  // Rolling spectrogram rings
  public readonly specOrigCols: Float32Array[] = [];
  public readonly specProcCols: Float32Array[] = [];
  public readonly specDeltaCols: Float32Array[] = [];
  public specHead: number = 0;
  public specCount: number = 0;

  private transportListeners: Set<(state: AudioTransportState) => void> = new Set();

  constructor() {
    for (let i = 0; i < TIMELINE_CAPACITY; i++) {
      this.timeline.push({
        f0: 0,
        pitchConfidence: 0,
        voicingConfidence: 0,
        isVoiced: false,
        subHarmonicity: 0,
        requestedAmount: 0,
        effectiveAlpha: 0,
        transientProbability: 0,
      });
    }
    for (let c = 0; c < SPECTROGRAM_COLUMNS; c++) {
      this.specOrigCols.push(new Float32Array(SPECTROGRAM_BINS).fill(-120));
      this.specProcCols.push(new Float32Array(SPECTROGRAM_BINS).fill(-120));
      this.specDeltaCols.push(new Float32Array(SPECTROGRAM_BINS).fill(-120));
    }
  }

  public subscribeTransport(listener: (state: AudioTransportState) => void): () => void {
    this.transportListeners.add(listener);
    listener(this.getTransportState());
    return () => {
      this.transportListeners.delete(listener);
    };
  }

  public getTransportState(): AudioTransportState {
    const durationSec = this.audioBuffer ? this.audioBuffer.duration : 0;
    let currentTimeSec = this.pauseOffsetSec;
    if (this.isPlaying && this.ctx && durationSec > 0) {
      const elapsed = this.ctx.currentTime - this.playStartContextTime;
      currentTimeSec = this.loop
        ? (this.pauseOffsetSec + elapsed) % durationSec
        : Math.min(durationSec, this.pauseOffsetSec + elapsed);
    }

    return {
      sourceMode: this.sourceMode,
      sourceLabel: this.sourceLabel,
      isPlaying: this.isPlaying,
      isMicActive: this.isMicActive,
      isTransportActive: this.isPlaying || this.isMicActive,
      loop: this.loop,
      durationSec,
      currentTimeSec,
      sampleRate: this.ctx ? this.ctx.sampleRate : 48000,
      hasBuffer: this.monoSourceData !== null && this.monoSourceData.length > 0,
      telemetryMode: this.telemetryMode,
      errorMessage: this.errorMessage,
    };
  }

  private emitTransport(): void {
    const state = this.getTransportState();
    this.syncStructuralLock(state.isTransportActive);
    this.transportListeners.forEach((fn) => fn(state));
  }

  private syncStructuralLock(locked: boolean): void {
    if (this.workletNode) {
      this.workletNode.port.postMessage({
        type: 'setStructuralLock',
        locked,
      });
    }
  }

  public getSampleRate(): number {
    return this.ctx ? this.ctx.sampleRate : 48000;
  }

  public getSourceSamples(): Float32Array | null {
    return this.monoSourceData;
  }

  public async ensureAudioContext(): Promise<AudioContext> {
    if (!this.ctx) {
      const AudioCtx =
        window.AudioContext ||
        (window as unknown as { webkitAudioContext: typeof AudioContext }).webkitAudioContext;
      this.ctx = new AudioCtx();
    }
    if (this.ctx.state === 'suspended') {
      await this.ctx.resume();
    }
    if (!this.workletLoaded) {
      await this.ctx.audioWorklet.addModule(workletUrl);
      this.workletLoaded = true;
    }
    if (!this.workletNode) {
      this.workletNode = new AudioWorkletNode(this.ctx, 'veludo-processor', {
        numberOfInputs: 1,
        numberOfOutputs: 1,
        outputChannelCount: [2],
        processorOptions: {
          initialParams: this.params,
        },
      });
      this.workletNode.connect(this.ctx.destination);
      this.workletNode.port.postMessage({
        type: 'setTelemetryMode',
        mode: this.telemetryMode,
      });
      this.workletNode.port.postMessage({
        type: 'setTelemetryHz',
        hz: this.telemetryHz,
      });
      this.workletNode.port.onmessage = (event: MessageEvent) => {
        const msg = event.data as PooledDiagMessage;
        if (msg && msg.type === 'diagnostics' && msg.scalarBuffer) {
          this.handlePooledDiagnostics(msg);
        }
      };
    }
    return this.ctx;
  }

  public setTelemetryMode(mode: TelemetryMode): void {
    this.telemetryMode = mode;
    if (this.workletNode) {
      this.workletNode.port.postMessage({ type: 'setTelemetryMode', mode });
    }
    this.emitTransport();
  }

  public setTelemetryHz(hz: number): void {
    this.telemetryHz = Math.max(2, Math.min(60, hz));
    if (this.workletNode) {
      this.workletNode.port.postMessage({ type: 'setTelemetryHz', hz: this.telemetryHz });
    }
  }

  public setParameters(partial: Partial<VeludoParameters>): void {
    const isActive = this.isPlaying || this.isMicActive;
    const filtered = { ...partial };
    // Conservative structural guard: ignore FFT/window/backend changes while transport is active
    if (isActive) {
      delete filtered.fftSize;
      delete filtered.windowType;
      delete filtered.pitchBackend;
      delete filtered.noiseFloorBackend;
    }
    this.params = { ...this.params, ...filtered };

    // Keep main-thread diagnostics latency/fft metadata coherent when stopped
    if (!isActive && (filtered.fftSize !== undefined || filtered.windowType !== undefined)) {
      const sr = this.getSampleRate();
      const fftSize = this.params.fftSize;
      this.latestDiagnostics = createDiagnosticsSnapshot(fftSize, fftSize >>> 2, sr);
    }

    if (this.workletNode) {
      this.workletNode.port.postMessage({
        type: 'setParams',
        params: filtered,
      });
    }
  }

  public setLoop(enabled: boolean): void {
    this.loop = enabled;
    if (this.sourceNode) {
      this.sourceNode.loop = enabled;
    }
    this.emitTransport();
  }

  public async loadMonoSamples(
    samples: Float32Array,
    sampleRate: number,
    label: string,
    mode: InputSourceMode = 'signal'
  ): Promise<void> {
    const wasPlaying = this.isPlaying;
    this.stopSourceNode();
    this.stopMic();
    this.resetWorkletState();

    this.sourceMode = mode;
    this.sourceLabel = label;
    this.monoSourceData = samples;
    this.pauseOffsetSec = 0;
    this.errorMessage = null;

    if (this.ctx) {
      const buf = this.ctx.createBuffer(1, samples.length, sampleRate);
      buf.getChannelData(0).set(samples);
      this.audioBuffer = buf;
    } else {
      this.audioBuffer = null;
    }

    this.emitTransport();
    if (wasPlaying) {
      await this.play();
    }
  }

  public async loadAudioFile(file: File): Promise<void> {
    try {
      this.errorMessage = null;
      const ctx = await this.ensureAudioContext();
      this.stopSourceNode();
      this.stopMic();
      this.isPlaying = false;
      this.resetWorkletState();

      const arrayBuffer = await file.arrayBuffer();
      const decoded = await ctx.decodeAudioData(arrayBuffer);

      const length = decoded.length;
      const mono = new Float32Array(length);
      if (decoded.numberOfChannels === 1) {
        mono.set(decoded.getChannelData(0));
      } else {
        const ch0 = decoded.getChannelData(0);
        const ch1 = decoded.getChannelData(1);
        for (let i = 0; i < length; i++) {
          mono[i] = 0.5 * (ch0[i] + ch1[i]);
        }
      }

      const monoBuffer = ctx.createBuffer(1, length, decoded.sampleRate);
      monoBuffer.getChannelData(0).set(mono);

      this.audioBuffer = monoBuffer;
      this.monoSourceData = mono;
      this.sourceMode = 'file';
      this.sourceLabel = file.name;
      this.pauseOffsetSec = 0;
      this.clearVisualHistory();
      this.emitTransport();
    } catch (err) {
      this.errorMessage =
        err instanceof Error ? `Failed to decode audio file: ${err.message}` : 'Failed to decode audio file.';
      this.emitTransport();
    }
  }

  public async play(): Promise<void> {
    try {
      this.errorMessage = null;
      const ctx = await this.ensureAudioContext();
      this.stopMic();
      this.stopSourceNode();

      if (!this.monoSourceData || this.monoSourceData.length === 0) {
        return;
      }

      if (!this.audioBuffer || this.audioBuffer.length !== this.monoSourceData.length) {
        const buf = ctx.createBuffer(1, this.monoSourceData.length, ctx.sampleRate);
        buf.getChannelData(0).set(this.monoSourceData);
        this.audioBuffer = buf;
      }

      if (this.pauseOffsetSec >= this.audioBuffer.duration) {
        this.pauseOffsetSec = 0;
      }

      this.resetWorkletState();

      const src = ctx.createBufferSource();
      src.buffer = this.audioBuffer;
      src.loop = this.loop;
      src.connect(this.workletNode!);

      src.onended = () => {
        if (this.sourceNode === src && !this.loop) {
          this.isPlaying = false;
          this.pauseOffsetSec = 0;
          this.sourceNode = null;
          this.emitTransport();
        }
      };

      this.playStartContextTime = ctx.currentTime;
      src.start(0, this.pauseOffsetSec);
      this.sourceNode = src;
      this.isPlaying = true;
      this.emitTransport();
    } catch (err) {
      this.errorMessage =
        err instanceof Error ? `Playback error: ${err.message}` : 'Audio playback error.';
      this.emitTransport();
    }
  }

  public pause(): void {
    if (!this.isPlaying || !this.ctx || !this.audioBuffer) {
      return;
    }
    const elapsed = this.ctx.currentTime - this.playStartContextTime;
    this.pauseOffsetSec = this.loop
      ? (this.pauseOffsetSec + elapsed) % this.audioBuffer.duration
      : Math.min(this.audioBuffer.duration, this.pauseOffsetSec + elapsed);
    this.stopSourceNode();
    this.isPlaying = false;
    this.emitTransport();
  }

  public stop(): void {
    this.stopSourceNode();
    this.stopMic();
    this.isPlaying = false;
    this.pauseOffsetSec = 0;
    this.resetWorkletState();
    this.emitTransport();
  }

  public async seek(timeSec: number): Promise<void> {
    if (!this.audioBuffer) return;
    const clamped = Math.max(0, Math.min(this.audioBuffer.duration, timeSec));
    this.pauseOffsetSec = clamped;
    this.resetWorkletState();
    if (this.isPlaying) {
      await this.play();
    } else {
      this.emitTransport();
    }
  }

  public async startMic(): Promise<void> {
    try {
      this.errorMessage = null;
      const ctx = await this.ensureAudioContext();
      this.stopSourceNode();
      this.isPlaying = false;

      if (this.isMicActive) {
        return;
      }

      const stream = await navigator.mediaDevices.getUserMedia({
        audio: {
          echoCancellation: false,
          noiseSuppression: false,
          autoGainControl: false,
          channelCount: 1,
        },
      });

      this.resetWorkletState();
      const micSrc = ctx.createMediaStreamSource(stream);
      micSrc.connect(this.workletNode!);

      this.micStream = stream;
      this.micSourceNode = micSrc;
      this.isMicActive = true;
      this.sourceMode = 'mic';
      this.sourceLabel = 'Live Microphone / Interface';
      this.clearVisualHistory();
      this.emitTransport();
    } catch (err) {
      this.errorMessage =
        err instanceof Error
          ? `Microphone access failed: ${err.message}`
          : 'Microphone access denied or unavailable.';
      this.isMicActive = false;
      this.emitTransport();
    }
  }

  public stopMic(): void {
    if (this.micSourceNode) {
      try {
        this.micSourceNode.disconnect();
      } catch {
        // Ignore already disconnected
      }
      this.micSourceNode = null;
    }
    if (this.micStream) {
      this.micStream.getTracks().forEach((t) => t.stop());
      this.micStream = null;
    }
    if (this.isMicActive) {
      this.isMicActive = false;
      this.resetWorkletState();
      this.emitTransport();
    }
  }

  public exportProcessedWav(bitDepth: WavBitDepth = 24): {
    elapsedMs: number;
    realtimeFactor: number;
  } | null {
    if (!this.monoSourceData || this.monoSourceData.length === 0) {
      return null;
    }
    const sr = this.audioBuffer ? this.audioBuffer.sampleRate : this.getSampleRate();
    const res = renderOffline(this.monoSourceData, sr, this.params, 512, true);
    const algoTag = this.params.deltaListen
      ? 'DELTA'
      : `Mode${this.params.algorithm}_Amt${Math.round(this.params.amount)}`;
    const cleanBase = this.sourceLabel
      .replace(/\.[^.]+$/, '')
      .replace(/[^a-zA-Z0-9_-]+/g, '_')
      .slice(0, 32);
    downloadWav(res.samples, sr, `VELUDO_${cleanBase}_${algoTag}.wav`, bitDepth);
    return {
      elapsedMs: res.elapsedMs,
      realtimeFactor: res.realtimeFactor,
    };
  }

  public clearVisualHistory(): void {
    this.timelineHead = 0;
    this.timelineLength = 0;
    this.specHead = 0;
    this.specCount = 0;
    for (let c = 0; c < SPECTROGRAM_COLUMNS; c++) {
      this.specOrigCols[c].fill(-120);
      this.specProcCols[c].fill(-120);
      this.specDeltaCols[c].fill(-120);
    }
  }

  public dispose(): void {
    this.stop();
    if (this.workletNode) {
      this.workletNode.disconnect();
      this.workletNode = null;
    }
    if (this.ctx) {
      this.ctx.close().catch(() => {});
      this.ctx = null;
    }
  }

  private resetWorkletState(): void {
    if (this.workletNode) {
      this.workletNode.port.postMessage({ type: 'reset' });
    }
  }

  private stopSourceNode(): void {
    if (this.sourceNode) {
      this.sourceNode.onended = null;
      try {
        this.sourceNode.stop();
        this.sourceNode.disconnect();
      } catch {
        // Ignore already stopped
      }
      this.sourceNode = null;
    }
  }

  private handlePooledDiagnostics(msg: PooledDiagMessage): void {
    const sc = new Float64Array(msg.scalarBuffer);
    const fftSize = sc[SCALAR_INDEX.fftSize] | 0;
    const hopSize = sc[SCALAR_INDEX.hopSize] | 0;
    const sr = sc[SCALAR_INDEX.sampleRate];
    const numBins = sc[SCALAR_INDEX.numBins] | 0;

    if (
      this.latestDiagnostics.fftSize !== fftSize ||
      this.latestDiagnostics.sampleRate !== sr
    ) {
      this.latestDiagnostics = createDiagnosticsSnapshot(
        fftSize || 2048,
        hopSize || 512,
        sr || 48000
      );
    }

    const d = this.latestDiagnostics;
    d.frameIndex = sc[SCALAR_INDEX.frameIndex];
    d.sampleRate = sr;
    d.fftSize = fftSize;
    d.hopSize = hopSize;
    d.f0 = sc[SCALAR_INDEX.f0];
    // Main-thread informational musical note formatting (zero worklet string allocation!)
    const note = freqToMusicalNote(d.f0);
    d.noteLabel = note.label;
    d.noteCents = note.cents;
    d.pitchConfidence = sc[SCALAR_INDEX.pitchConfidence];
    d.voicingConfidence = sc[SCALAR_INDEX.voicingConfidence];
    d.isVoiced = sc[SCALAR_INDEX.isVoiced] > 0.5;
    d.octaveAmbiguity = sc[SCALAR_INDEX.octaveAmbiguity] > 0.5;
    d.pitchEffectiveMinHz = sc[SCALAR_INDEX.pitchEffectiveMinHz];
    d.pitchEffectiveMaxHz = sc[SCALAR_INDEX.pitchEffectiveMaxHz];
    d.pitchSupportedMinHz = sc[SCALAR_INDEX.pitchSupportedMinHz];
    d.pitchRangeClamped = sc[SCALAR_INDEX.pitchRangeClamped] > 0.5;
    d.pitchNearBoundary = sc[SCALAR_INDEX.pitchNearBoundary] > 0.5;
    d.subHarmonicity = sc[SCALAR_INDEX.subHarmonicity];
    d.shf = sc[SCALAR_INDEX.shf];
    d.energySubHarmonicity = sc[SCALAR_INDEX.energySubHarmonicity];
    d.harmonicEnergy = sc[SCALAR_INDEX.harmonicEnergy];
    d.subHarmonicEnergy = sc[SCALAR_INDEX.subHarmonicEnergy];
    d.residualEnergy = sc[SCALAR_INDEX.residualEnergy];
    d.excitationSlopeDbPerKhz = sc[SCALAR_INDEX.excitationSlopeDbPerKhz];
    d.transientProbability = sc[SCALAR_INDEX.transientProbability];
    d.requestedAmount = sc[SCALAR_INDEX.requestedAmount];
    d.effectiveAlpha = sc[SCALAR_INDEX.effectiveAlpha];
    d.latencySamples = sc[SCALAR_INDEX.latencySamples];
    d.latencyMs = sr > 0 ? (sc[SCALAR_INDEX.latencySamples] / sr) * 1000.0 : 0;
    d.frameProcessTimeMs = sc[SCALAR_INDEX.frameProcessTimeMs];
    d.cpuLoadRatio = sc[SCALAR_INDEX.cpuLoadRatio];
    const estOver = Number.isFinite(d.cpuLoadRatio) && d.cpuLoadRatio > 0.85;
    d.estimatedOverload = estOver;
    d.overload = estOver;
    d.inputRmsDb = sc[SCALAR_INDEX.inputRmsDb];
    d.outputRmsDb = sc[SCALAR_INDEX.outputRmsDb];
    d.levelMatchGainDb = sc[SCALAR_INDEX.levelMatchGainDb];
    d.numBins = numBins;

    d.modeCRoughnessConf = sc[SCALAR_INDEX.modeCRoughnessConf];
    d.modeCF02Conf = sc[SCALAR_INDEX.modeCF02Conf];
    d.modeCF03Conf = sc[SCALAR_INDEX.modeCF03Conf];
    d.modeCDominantHypothesis = sc[SCALAR_INDEX.modeCDominantHypothesis];
    d.modeCCandidateCount = sc[SCALAR_INDEX.modeCCandidateCount];
    d.modeCApprovedCount = sc[SCALAR_INDEX.modeCApprovedCount];
    d.modeCRejectedCount = sc[SCALAR_INDEX.modeCRejectedCount];
    d.modeCTrajectoryCount = sc[SCALAR_INDEX.modeCTrajectoryCount];
    d.modeCVibratoProtectLevel = sc[SCALAR_INDEX.modeCVibratoProtectLevel];
    d.modeCVibratoDepthCents = sc[SCALAR_INDEX.modeCVibratoDepthCents];
    d.modeCRemovedEnergyRatio = sc[SCALAR_INDEX.modeCRemovedEnergyRatio];
    d.modeCAffectedBinsPct = sc[SCALAR_INDEX.modeCAffectedBinsPct];
    d.modeCMeanAttenDb = sc[SCALAR_INDEX.modeCMeanAttenDb];
    d.modeCMaxAttenDb = sc[SCALAR_INDEX.modeCMaxAttenDb];
    d.spectralResolvability = sc[SCALAR_INDEX.spectralResolvability];
    d.resolvabilityF02 = sc[SCALAR_INDEX.resolvabilityF02];
    d.resolvabilityF03 = sc[SCALAR_INDEX.resolvabilityF03];
    d.lowResWarning = sc[SCALAR_INDEX.lowResWarning] > 0.5;
    d.c2HarmonicCollisionBins = sc[SCALAR_INDEX.c2HarmonicCollisionBins];
    d.c2MaxHarmonicResidualAttenDb = sc[SCALAR_INDEX.c2MaxHarmonicResidualAttenDb];
    d.c2ObsoleteNotchBins = sc[SCALAR_INDEX.c2ObsoleteNotchBins];
    d.c2OnsetProtectionLevel = sc[SCALAR_INDEX.c2OnsetProtectionLevel];
    d.hybridBlendWeight = sc[SCALAR_INDEX.hybridBlendWeight];
    d.hybridUnexplainedRoughness = sc[SCALAR_INDEX.hybridUnexplainedRoughness];

    d.timingSource = msg.timingSource ?? (msg.timingAvailable ? 'high-res' : 'unavailable');
    d.timingAvailable = Boolean(msg.timingAvailable);
    d.quantumBudgetMs = msg.quantumBudgetMs;
    d.quantumDspMs = msg.timingAvailable ? msg.quantumDspMs : Number.NaN;
    d.quantumTelemetryMs = msg.timingAvailable ? msg.quantumTelemetryMs : Number.NaN;
    d.quantumLastMs = msg.timingAvailable ? msg.quantumLastMs : Number.NaN;
    d.quantumMaxMs = msg.timingAvailable ? msg.quantumMaxMs : Number.NaN;
    d.quantumDeadlineExceededCount = msg.quantumDeadlineExceeded;
    d.quantumTotalCount = msg.quantumCount;
    this.droppedVisualFrames = msg.droppedVisualFrames;

    // Unpack spectral buffer if present ('full' telemetry mode)
    if (msg.spectralBuffer) {
      const sp = new Float32Array(msg.spectralBuffer);
      const copyBins = Math.min(numBins, d.originalMagDb.length, TELEMETRY_MAX_BINS);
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

      for (let k = 0; k < copyBins; k++) {
        d.originalMagDb[k] = sp[k];
        d.processedMagDb[k] = sp[offProc + k];
        d.deltaMagDb[k] = sp[offDelta + k];
        d.spectralMask[k] = sp[offMask + k];
      }

      const hCnt = Math.min(msg.harmonicPeakCount, MAX_DIAG_PEAKS);
      const sCnt = Math.min(msg.subHarmonicPeakCount, MAX_DIAG_PEAKS);
      const cCnt = Math.min(msg.candidatePeakCount ?? 0, MAX_DIAG_PEAKS);
      const hpCnt = Math.min(msg.harmonicProtCount ?? 0, MAX_DIAG_HARM_PROT);
      d.harmonicPeakCount = hCnt;
      d.subHarmonicPeakCount = sCnt;
      d.candidatePeakCount = cCnt;
      d.harmonicProtCount = hpCnt;
      for (let i = 0; i < hCnt; i++) {
        d.harmonicPeakFreqs[i] = sp[offHFreq + i];
        d.harmonicPeakDb[i] = sp[offHDb + i];
      }
      for (let i = 0; i < sCnt; i++) {
        d.subHarmonicPeakFreqs[i] = sp[offSFreq + i];
        d.subHarmonicPeakDb[i] = sp[offSDb + i];
      }
      for (let i = 0; i < cCnt; i++) {
        d.candidatePeakFreqs[i] = sp[offCFreq + i];
        d.candidatePeakDb[i] = sp[offCDb + i];
        d.candidatePeakConf[i] = sp[offCConf + i];
        d.candidatePeakApproved[i] = sp[offCAppr + i];
      }
      for (let i = 0; i < hpCnt; i++) {
        d.harmonicProtLowHz[i] = sp[offHPLo + i];
        d.harmonicProtHighHz[i] = sp[offHPHi + i];
      }

      // Push spectrogram slice
      const maxDisplayHz = Math.min(10000, sr * 0.48);
      const binWidth = sr / fftSize;
      const origCol = this.specOrigCols[this.specHead];
      const procCol = this.specProcCols[this.specHead];
      const deltaCol = this.specDeltaCols[this.specHead];

      for (let r = 0; r < SPECTROGRAM_BINS; r++) {
        const freq = (r / (SPECTROGRAM_BINS - 1)) * maxDisplayHz;
        const bin = Math.min(copyBins - 1, Math.max(0, Math.round(freq / binWidth)));
        origCol[r] = d.originalMagDb[bin];
        procCol[r] = d.processedMagDb[bin];
        deltaCol[r] = d.deltaMagDb[bin];
      }
      this.specHead = (this.specHead + 1) % SPECTROGRAM_COLUMNS;
      if (this.specCount < SPECTROGRAM_COLUMNS) {
        this.specCount++;
      }
    }

    // Return ArrayBuffers immediately back to Worklet pool (zero recurrent allocation!)
    if (this.workletNode) {
      const transfers: ArrayBuffer[] = [msg.scalarBuffer];
      if (msg.spectralBuffer) {
        transfers.push(msg.spectralBuffer);
      }
      this.workletNode.port.postMessage(
        {
          type: 'returnBuffers',
          scalarBuffer: msg.scalarBuffer,
          spectralBuffer: msg.spectralBuffer ?? undefined,
        },
        transfers
      );
    }

    this.diagnosticsVersion++;

    // Push into rolling timeline ring buffer (zero allocation)
    const entry = this.timeline[this.timelineHead];
    entry.f0 = d.f0;
    entry.pitchConfidence = d.pitchConfidence;
    entry.voicingConfidence = d.voicingConfidence;
    entry.isVoiced = d.isVoiced;
    entry.subHarmonicity = d.subHarmonicity;
    entry.requestedAmount = d.requestedAmount;
    entry.effectiveAlpha = d.effectiveAlpha;
    entry.transientProbability = d.transientProbability;

    this.timelineHead = (this.timelineHead + 1) % TIMELINE_CAPACITY;
    if (this.timelineLength < TIMELINE_CAPACITY) {
      this.timelineLength++;
    }
  }
}
