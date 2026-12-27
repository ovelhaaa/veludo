/**
 * VeludoEngine — Unified, self-contained mono spectral DSP engine.
 *
 * M1.1 Hardening:
 * - Supports explicit TelemetryMode ('full' | 'scalar' | 'off') guaranteed not to affect audio output.
 * - Conservative structural reconfiguration guard: `fftSize` / `windowType` changes are rejected
 *   while `structuralLock` is enabled (active transport), or cleanly rebuild & reset all buffers
 *   when unlocked, preserving exact dry/wet latency alignment.
 * - Tracks both hop-level compute time (estimated software load) AND quantum-level block execution
 *   time (actual deadline exceedance count vs quantum budget) cleanly without conflating them with
 *   measured hardware dropouts.
 * - Exposes module profiling hook for offline DSP benchmarking.
 */

import { FixedDelayLine } from '../core/RingBuffer';
import { STFT, STFTFrameCallback, SupportedFFTSize } from '../core/STFT';
import { WindowType } from '../core/WindowFunctions';
import { SweetnessProcessor } from '../processing/SweetnessProcessor';
import {
  createDiagnosticsSnapshot,
  dbToLinear,
  DiagnosticsSnapshot,
  linearToDb,
  ModuleTimingsMs,
  TelemetryMode,
} from './Diagnostics';
import {
  DEFAULT_PARAMETERS,
  OnePoleSmoother,
  sanitizeParameters,
  VeludoParameters,
} from './Parameters';

function hasHighResClock(): boolean {
  return typeof performance !== 'undefined' && typeof performance.now === 'function';
}

function hiResNowMs(): number {
  if (typeof performance !== 'undefined' && typeof performance.now === 'function') {
    return performance.now();
  }
  return Number.NaN;
}

export class VeludoEngine {
  public readonly sampleRate: number;
  private params: VeludoParameters;

  private stft: STFT;
  private processor: SweetnessProcessor;
  private dryDelay: FixedDelayLine;
  public diagnostics: DiagnosticsSnapshot;

  // Scratch buffer for STFT wet output (pre-allocated for up to 4096-sample blocks)
  private wetBuffer: Float32Array;

  // Smoothers for click-free automation
  private readonly mixSmoother: OnePoleSmoother;
  private readonly gainSmoother: OnePoleSmoother;
  private readonly bypassSmoother: OnePoleSmoother;
  private readonly deltaSmoother: OnePoleSmoother;

  // Level-matched RMS tracking
  private dryRmsSq: number = 0.0;
  private wetRmsSq: number = 0.0;
  private rmsCoeff: number = 0.001;
  private levelMatchGain: number = 1.0;

  // Metering
  private inMeterSq: number = 0.0;
  private outMeterSq: number = 0.0;

  // Telemetry & Structural Policy
  private telemetryMode: TelemetryMode = 'full';
  private structuralLocked: boolean = false;
  private readonly boundFrameCallback: STFTFrameCallback;

  // Quantum timing counters (updated inside processBlock when telemetry != 'off')
  private quantumMaxMs: number = 0.0;
  private quantumDeadlineExceededCount: number = 0;
  private quantumTotalCount: number = 0;

  constructor(sampleRate: number, initialParams?: Partial<VeludoParameters>) {
    this.sampleRate = sampleRate > 0 ? sampleRate : 48000;
    this.params = sanitizeParameters(initialParams ?? {}, DEFAULT_PARAMETERS);

    const fftSize = this.params.fftSize;
    const hopSize = fftSize >>> 2;

    this.stft = new STFT({
      fftSize,
      hopSize,
      windowType: this.params.windowType,
      kaiserBeta: 6.0,
    });
    this.processor = new SweetnessProcessor(
      fftSize,
      hopSize,
      this.sampleRate,
      this.params.windowType,
      this.params.pitchBackend,
      this.params.noiseFloorBackend
    );
    this.dryDelay = new FixedDelayLine(this.stft.latencySamples);
    this.diagnostics = createDiagnosticsSnapshot(fftSize, hopSize, this.sampleRate);

    this.wetBuffer = new Float32Array(4096);

    this.mixSmoother = new OnePoleSmoother(this.params.mix * 0.01, 12.0, this.sampleRate);
    this.gainSmoother = new OnePoleSmoother(
      dbToLinear(this.params.outputGainDb),
      12.0,
      this.sampleRate
    );
    this.bypassSmoother = new OnePoleSmoother(
      this.params.bypass ? 1.0 : 0.0,
      10.0,
      this.sampleRate
    );
    this.deltaSmoother = new OnePoleSmoother(
      this.params.deltaListen ? 1.0 : 0.0,
      10.0,
      this.sampleRate
    );

    this.rmsCoeff = 1.0 - Math.exp(-1.0 / (0.15 * this.sampleRate));

    this.boundFrameCallback = (
      specRe: Float64Array,
      specIm: Float64Array,
      timeFrame: Float64Array,
      frameIndex: number
    ) => {
      const measure = this.telemetryMode !== 'off';
      const hiRes = measure && hasHighResClock();
      const t0 = hiRes ? hiResNowMs() : Number.NaN;
      this.processor.processFrame(
        specRe,
        specIm,
        timeFrame,
        frameIndex,
        this.params,
        this.stft.windowSpectrumLUT,
        this.diagnostics,
        this.telemetryMode
      );
      if (measure) {
        if (hiRes && Number.isFinite(t0)) {
          const elapsed = Math.max(0.0, hiResNowMs() - t0);
          const hopBudgetMs = (this.stft.hopSize / this.sampleRate) * 1000.0;
          this.diagnostics.frameProcessTimeMs = elapsed;
          this.diagnostics.cpuLoadRatio = hopBudgetMs > 0 ? elapsed / hopBudgetMs : 0;
          const estOver = elapsed > hopBudgetMs * 0.85;
          this.diagnostics.estimatedOverload = estOver;
          this.diagnostics.overload = estOver;
        } else {
          // Never fabricate high-res DSP cost from Date.now()
          this.diagnostics.frameProcessTimeMs = Number.NaN;
          this.diagnostics.cpuLoadRatio = Number.NaN;
          this.diagnostics.estimatedOverload = false;
          this.diagnostics.overload = false;
        }
      }
    };
  }

  public get latencySamples(): number {
    return this.stft.latencySamples;
  }

  public get fftSize(): SupportedFFTSize {
    return this.stft.fftSize;
  }

  public get hopSize(): number {
    return this.stft.hopSize;
  }

  public get isStructuralLocked(): boolean {
    return this.structuralLocked;
  }

  public getParameters(): VeludoParameters {
    return { ...this.params };
  }

  public getModuleTimings(): ModuleTimingsMs {
    return { ...this.processor.lastModuleTimings };
  }

  public setModuleProfiling(enabled: boolean): void {
    this.processor.enableProfiling = enabled;
  }

  public setTelemetryMode(mode: TelemetryMode): void {
    this.telemetryMode = mode;
  }

  public getTelemetryMode(): TelemetryMode {
    return this.telemetryMode;
  }

  /**
   * Backward-compatible toggle mapping boolean to TelemetryMode.
   */
  public setCaptureDiagnostics(enabled: boolean): void {
    this.telemetryMode = enabled ? 'full' : 'off';
  }

  /**
   * Locks/unlocks structural changes (`fftSize`, `windowType`).
   * Per M1.1 Section 9, structural reconfiguration is permitted only when transport is stopped.
   */
  public setStructuralLock(locked: boolean): void {
    this.structuralLocked = locked;
  }

  /**
   * Updates parameters.
   * Returns `true` if a structural rebuild (`fftSize` or `windowType`) occurred,
   * or `false` otherwise. If `structuralLocked` is true, structural fields are preserved
   * without reallocating mid-stream while continuous parameters still update smoothly.
   */
  public setParameters(partial: Partial<VeludoParameters>, snapSmoothers: boolean = false): boolean {
    const prevFft = this.params.fftSize;
    const prevWin = this.params.windowType;
    const prevPitchBackend = this.params.pitchBackend;
    const prevNoiseBackend = this.params.noiseFloorBackend;

    const sanitized = sanitizeParameters(partial, this.params);
    let structuralChanged = false;
    let backendChanged = false;

    if (sanitized.fftSize !== prevFft || sanitized.windowType !== prevWin) {
      if (this.structuralLocked) {
        // Conservative policy: do not reallocate STFT buffers while actively streaming
        sanitized.fftSize = prevFft;
        sanitized.windowType = prevWin;
      } else {
        structuralChanged = true;
      }
    }

    if (
      sanitized.pitchBackend !== prevPitchBackend ||
      sanitized.noiseFloorBackend !== prevNoiseBackend
    ) {
      if (this.structuralLocked) {
        sanitized.pitchBackend = prevPitchBackend;
        sanitized.noiseFloorBackend = prevNoiseBackend;
      } else {
        backendChanged = true;
      }
    }

    this.params = sanitized;

    if (structuralChanged) {
      this.rebuildPipeline(this.params.fftSize, this.params.windowType);
    } else if (backendChanged) {
      this.processor.setBackends(this.params.pitchBackend, this.params.noiseFloorBackend);
    }

    const mixNorm = this.params.mix * 0.01;
    const gainLin = dbToLinear(this.params.outputGainDb);
    const bypassVal = this.params.bypass ? 1.0 : 0.0;
    const deltaVal = this.params.deltaListen ? 1.0 : 0.0;

    if (snapSmoothers || structuralChanged) {
      this.mixSmoother.snap(mixNorm);
      this.gainSmoother.snap(gainLin);
      this.bypassSmoother.snap(bypassVal);
      this.deltaSmoother.snap(deltaVal);
    } else {
      this.mixSmoother.setTarget(mixNorm);
      this.gainSmoother.setTarget(gainLin);
      this.bypassSmoother.setTarget(bypassVal);
      this.deltaSmoother.setTarget(deltaVal);
    }

    return structuralChanged;
  }

  public reset(): void {
    this.stft.reset();
    this.processor.reset();
    this.dryDelay.clear();
    this.dryRmsSq = 0.0;
    this.wetRmsSq = 0.0;
    this.levelMatchGain = 1.0;
    this.inMeterSq = 0.0;
    this.outMeterSq = 0.0;
    this.quantumMaxMs = 0.0;
    this.quantumDeadlineExceededCount = 0;
    this.quantumTotalCount = 0;

    this.diagnostics.timingSource = 'unavailable';
    this.diagnostics.timingAvailable = false;
    this.diagnostics.frameProcessTimeMs = Number.NaN;
    this.diagnostics.cpuLoadRatio = Number.NaN;
    this.diagnostics.estimatedOverload = false;
    this.diagnostics.overload = false;
    this.diagnostics.quantumDspMs = Number.NaN;
    this.diagnostics.quantumTelemetryMs = Number.NaN;
    this.diagnostics.quantumLastMs = Number.NaN;
    this.diagnostics.quantumMaxMs = Number.NaN;
    this.diagnostics.quantumDeadlineExceededCount = 0;
    this.diagnostics.quantumTotalCount = 0;

    this.mixSmoother.snap(this.params.mix * 0.01);
    this.gainSmoother.snap(dbToLinear(this.params.outputGainDb));
    this.bypassSmoother.snap(this.params.bypass ? 1.0 : 0.0);
    this.deltaSmoother.snap(this.params.deltaListen ? 1.0 : 0.0);
  }

  private rebuildPipeline(fftSize: SupportedFFTSize, windowType: WindowType): void {
    const hopSize = fftSize >>> 2;
    this.stft = new STFT({
      fftSize,
      hopSize,
      windowType,
      kaiserBeta: 6.0,
    });
    this.processor = new SweetnessProcessor(
      fftSize,
      hopSize,
      this.sampleRate,
      windowType,
      this.params.pitchBackend,
      this.params.noiseFloorBackend
    );
    this.dryDelay = new FixedDelayLine(this.stft.latencySamples);
    this.diagnostics = createDiagnosticsSnapshot(fftSize, hopSize, this.sampleRate);
    this.dryRmsSq = 0.0;
    this.wetRmsSq = 0.0;
    this.levelMatchGain = 1.0;
    this.inMeterSq = 0.0;
    this.outMeterSq = 0.0;
    this.quantumMaxMs = 0.0;
    this.quantumDeadlineExceededCount = 0;
    this.quantumTotalCount = 0;
  }

  /**
   * Processes a mono block of arbitrary length `numSamples`.
   * Audio output is strictly invariant to `telemetryMode`.
   */
  public processBlock(
    input: Float32Array,
    output: Float32Array,
    numSamples: number = input.length
  ): void {
    if (numSamples <= 0) {
      return;
    }

    const measureQuantum = this.telemetryMode !== 'off';
    const hiResClock = measureQuantum && hasHighResClock();
    const blockStartMs = hiResClock ? hiResNowMs() : Number.NaN;

    if (this.wetBuffer.length < numSamples) {
      this.wetBuffer = new Float32Array(numSamples);
    }

    const wetBuf = this.wetBuffer;
    // Run streaming STFT + frame processing into wetBuf
    this.stft.processBlock(input, wetBuf, numSamples, this.boundFrameCallback);

    const rmsC = this.rmsCoeff;
    const useLevelMatch = this.params.levelMatch;

    for (let i = 0; i < numSamples; i++) {
      const rawIn = input[i];
      const safeIn = Number.isFinite(rawIn) ? rawIn : 0.0;
      const delayedDry = this.dryDelay.processSample(safeIn);

      const rawWet = wetBuf[i];
      const safeWet = Number.isFinite(rawWet) ? rawWet : 0.0;

      // Update input/wet RMS envelopes for level-matched comparison
      this.dryRmsSq += rmsC * (delayedDry * delayedDry - this.dryRmsSq);
      this.wetRmsSq += rmsC * (safeWet * safeWet - this.wetRmsSq);

      let lmGain = 1.0;
      if (useLevelMatch && this.dryRmsSq > 1e-8 && this.wetRmsSq > 1e-8) {
        const targetLm = Math.sqrt(this.dryRmsSq / this.wetRmsSq);
        const clampedLm = targetLm < 0.5 ? 0.5 : targetLm > 2.0 ? 2.0 : targetLm;
        this.levelMatchGain += 0.002 * (clampedLm - this.levelMatchGain);
        lmGain = this.levelMatchGain;
      } else {
        this.levelMatchGain += 0.005 * (1.0 - this.levelMatchGain);
        lmGain = useLevelMatch ? this.levelMatchGain : 1.0;
      }

      const matchedWet = safeWet * lmGain;

      const mix = this.mixSmoother.next();
      const outGain = this.gainSmoother.next();
      const bypass = this.bypassSmoother.next();
      const delta = this.deltaSmoother.next();

      const blended = delayedDry * (1.0 - mix) + matchedWet * mix;
      const deltaSig = matchedWet - delayedDry;

      const monitorSig = blended * (1.0 - delta) + deltaSig * delta;
      const finalSig = (monitorSig * (1.0 - bypass) + delayedDry * bypass) * outGain;

      const safeOut = Number.isFinite(finalSig) ? finalSig : 0.0;
      output[i] = safeOut;

      this.inMeterSq += rmsC * (safeIn * safeIn - this.inMeterSq);
      this.outMeterSq += rmsC * (safeOut * safeOut - this.outMeterSq);
    }

    if (measureQuantum) {
      const quantumBudgetMs = (numSamples / this.sampleRate) * 1000.0;
      this.diagnostics.quantumBudgetMs = quantumBudgetMs;
      if (hiResClock && Number.isFinite(blockStartMs)) {
        const quantumElapsedMs = Math.max(0.0, hiResNowMs() - blockStartMs);
        this.quantumTotalCount++;
        if (quantumElapsedMs > this.quantumMaxMs) {
          this.quantumMaxMs = quantumElapsedMs;
        }
        if (quantumElapsedMs > quantumBudgetMs) {
          this.quantumDeadlineExceededCount++;
        }

        this.diagnostics.timingSource = 'high-res';
        this.diagnostics.timingAvailable = true;
        this.diagnostics.quantumDspMs = quantumElapsedMs;
        this.diagnostics.quantumTelemetryMs = 0.0;
        this.diagnostics.quantumLastMs = quantumElapsedMs;
        this.diagnostics.quantumMaxMs = this.quantumMaxMs;
        this.diagnostics.quantumDeadlineExceededCount = this.quantumDeadlineExceededCount;
        this.diagnostics.quantumTotalCount = this.quantumTotalCount;
      } else {
        this.diagnostics.timingSource = 'unavailable';
        this.diagnostics.timingAvailable = false;
        this.diagnostics.quantumDspMs = Number.NaN;
        this.diagnostics.quantumTelemetryMs = Number.NaN;
        this.diagnostics.quantumLastMs = Number.NaN;
        this.diagnostics.quantumMaxMs = Number.NaN;
      }

      this.diagnostics.inputRmsDb = linearToDb(Math.sqrt(Math.max(0.0, this.inMeterSq)));
      this.diagnostics.outputRmsDb = linearToDb(Math.sqrt(Math.max(0.0, this.outMeterSq)));
      this.diagnostics.levelMatchGainDb = linearToDb(this.levelMatchGain, -12.0);
    }
  }
}
