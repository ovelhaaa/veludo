/**
 * VeludoEngine — Unified, self-contained mono spectral DSP engine.
 *
 * Identical execution path for:
 * - Real-time AudioWorklet processing
 * - Offline WAV rendering
 * - Automated Vitest verification & benchmarks
 *
 * Guarantees:
 * - Zero dependencies on React, DOM, or Web Audio API.
 * - Pre-allocated internal scratch buffers (zero hot-path allocations).
 * - Sample-accurate latency-aligned dry/wet mixing and Delta Listen (`wet - delayedDry`).
 * - Optional RMS level-matched output comparison.
 * - NaN / Infinity / silence resilience and CPU overload detection.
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
} from './Diagnostics';
import {
  DEFAULT_PARAMETERS,
  OnePoleSmoother,
  sanitizeParameters,
  VeludoParameters,
} from './Parameters';

function nowMs(): number {
  if (typeof performance !== 'undefined' && typeof performance.now === 'function') {
    return performance.now();
  }
  return Date.now();
}

export class VeludoEngine {
  public readonly sampleRate: number;
  private params: VeludoParameters;

  private stft: STFT;
  private processor: SweetnessProcessor;
  private dryDelay: FixedDelayLine;
  public diagnostics: DiagnosticsSnapshot;

  // Scratch buffer for STFT wet output (grown only if blockSize exceeds pre-allocated size)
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

  // Timing & diagnostics
  private captureDiagnostics: boolean = true;
  private readonly boundFrameCallback: STFTFrameCallback;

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
      this.params.windowType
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

    // ~150 ms RMS envelope time constant for level-matched comparison
    this.rmsCoeff = 1.0 - Math.exp(-1.0 / (0.15 * this.sampleRate));

    // Bind once in constructor so zero closure allocation happens in processBlock
    this.boundFrameCallback = (
      specRe: Float64Array,
      specIm: Float64Array,
      timeFrame: Float64Array,
      frameIndex: number
    ) => {
      const t0 = nowMs();
      this.processor.processFrame(
        specRe,
        specIm,
        timeFrame,
        frameIndex,
        this.params,
        this.stft.windowSpectrumLUT,
        this.diagnostics,
        this.captureDiagnostics
      );
      const elapsed = nowMs() - t0;
      const hopBudgetMs = (this.stft.hopSize / this.sampleRate) * 1000.0;
      this.diagnostics.frameProcessTimeMs = elapsed;
      this.diagnostics.cpuLoadRatio = hopBudgetMs > 0 ? elapsed / hopBudgetMs : 0;
      this.diagnostics.overload = elapsed > hopBudgetMs * 0.85;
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

  public getParameters(): VeludoParameters {
    return { ...this.params };
  }

  public setCaptureDiagnostics(enabled: boolean): void {
    this.captureDiagnostics = enabled;
  }

  /**
   * Updates parameters. Rebuilds STFT/processor cleanly only when structural
   * parameters (`fftSize` or `windowType`) change.
   */
  public setParameters(partial: Partial<VeludoParameters>, snapSmoothers: boolean = false): void {
    const prevFft = this.params.fftSize;
    const prevWin = this.params.windowType;
    this.params = sanitizeParameters(partial, this.params);

    if (this.params.fftSize !== prevFft || this.params.windowType !== prevWin) {
      this.rebuildPipeline(this.params.fftSize, this.params.windowType);
    }

    const mixNorm = this.params.mix * 0.01;
    const gainLin = dbToLinear(this.params.outputGainDb);
    const bypassVal = this.params.bypass ? 1.0 : 0.0;
    const deltaVal = this.params.deltaListen ? 1.0 : 0.0;

    if (snapSmoothers) {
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
    this.processor = new SweetnessProcessor(fftSize, hopSize, this.sampleRate, windowType);
    this.dryDelay = new FixedDelayLine(this.stft.latencySamples);
    this.diagnostics = createDiagnosticsSnapshot(fftSize, hopSize, this.sampleRate);
    this.dryRmsSq = 0.0;
    this.wetRmsSq = 0.0;
    this.levelMatchGain = 1.0;
  }

  /**
   * Processes a mono block of arbitrary length `numSamples`.
   * `input` and `output` may safely alias the same buffer.
   */
  public processBlock(
    input: Float32Array,
    output: Float32Array,
    numSamples: number = input.length
  ): void {
    if (numSamples <= 0) {
      return;
    }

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
        // Clamp makeup gain safely within [-6 dB, +6 dB]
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

      // Latency-aligned wet/dry blend
      const blended = delayedDry * (1.0 - mix) + matchedWet * mix;
      // Latency-aligned Delta Listen: exact difference (processed - delayedDry)
      const deltaSig = matchedWet - delayedDry;

      // Crossfade normal vs delta, then bypass
      const monitorSig = blended * (1.0 - delta) + deltaSig * delta;
      const finalSig = (monitorSig * (1.0 - bypass) + delayedDry * bypass) * outGain;

      const safeOut = Number.isFinite(finalSig) ? finalSig : 0.0;
      output[i] = safeOut;

      // Metering envelopes
      this.inMeterSq += rmsC * (safeIn * safeIn - this.inMeterSq);
      this.outMeterSq += rmsC * (safeOut * safeOut - this.outMeterSq);
    }

    if (this.captureDiagnostics) {
      this.diagnostics.inputRmsDb = linearToDb(Math.sqrt(Math.max(0.0, this.inMeterSq)));
      this.diagnostics.outputRmsDb = linearToDb(Math.sqrt(Math.max(0.0, this.outMeterSq)));
      this.diagnostics.levelMatchGainDb = linearToDb(this.levelMatchGain, -12.0);
    }
  }
}
