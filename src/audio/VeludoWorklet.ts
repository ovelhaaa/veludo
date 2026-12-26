/**
 * VeludoWorklet — AudioWorkletProcessor executing the exact VeludoEngine DSP core
 * on the dedicated Web Audio rendering thread.
 *
 * Zero DOM/React dependencies. Throttles diagnostic frame telemetry to ~30 Hz
 * so UI updates never stall or contend with audio rendering.
 */

import { VeludoParameters } from '../dsp/engine/Parameters';
import { VeludoEngine } from '../dsp/engine/VeludoEngine';

// Minimal AudioWorkletGlobalScope typings for strict TS compilation without DOM conflicts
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

interface WorkletMessage {
  type: 'setParams' | 'reset' | 'setDiagRate';
  params?: Partial<VeludoParameters>;
  intervalSamples?: number;
}

class VeludoWorkletProcessor extends AudioWorkletProcessor {
  private readonly engine: VeludoEngine;
  private monoIn: Float32Array;
  private monoOut: Float32Array;
  private samplesSinceDiag: number = 0;
  private diagIntervalSamples: number;

  constructor(options?: { processorOptions?: { initialParams?: Partial<VeludoParameters> } }) {
    super();
    const sr = typeof sampleRate === 'number' && sampleRate > 0 ? sampleRate : 48000;
    this.engine = new VeludoEngine(sr, options?.processorOptions?.initialParams);
    this.monoIn = new Float32Array(256);
    this.monoOut = new Float32Array(256);
    // ~30 Hz UI telemetry update cadence
    this.diagIntervalSamples = Math.max(512, Math.round(sr / 30));

    this.port.onmessage = (event: MessageEvent<WorkletMessage>) => {
      const msg = event.data;
      if (!msg) return;
      if (msg.type === 'setParams' && msg.params) {
        this.engine.setParameters(msg.params, false);
      } else if (msg.type === 'reset') {
        this.engine.reset();
      } else if (msg.type === 'setDiagRate' && typeof msg.intervalSamples === 'number') {
        this.diagIntervalSamples = Math.max(512, msg.intervalSamples);
      }
    };
  }

  public process(inputs: Float32Array[][], outputs: Float32Array[][]): boolean {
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
      // Downmix stereo/multi-channel to mono for monophonic vocal processing
      const ch0 = input[0];
      const ch1 = input[1];
      for (let i = 0; i < numSamples; i++) {
        monoIn[i] = 0.5 * (ch0[i] + ch1[i]);
      }
    }

    this.engine.processBlock(monoIn, monoOut, numSamples);

    // Copy processed mono signal to all output channels (typically L/R)
    for (let ch = 0; ch < output.length; ch++) {
      const outCh = output[ch];
      for (let i = 0; i < numSamples; i++) {
        outCh[i] = monoOut[i];
      }
    }

    // Throttled diagnostics emission (decoupled from audio render quantum)
    this.samplesSinceDiag += numSamples;
    if (this.samplesSinceDiag >= this.diagIntervalSamples) {
      this.samplesSinceDiag = 0;
      const d = this.engine.diagnostics;

      // Downsample spectrum arrays to <= 513 bins if fftSize=4096 for lightweight IPC
      const numBins = d.numBins;
      const origCopy = new Float32Array(numBins);
      const procCopy = new Float32Array(numBins);
      const deltaCopy = new Float32Array(numBins);
      const maskCopy = new Float32Array(numBins);
      origCopy.set(d.originalMagDb);
      procCopy.set(d.processedMagDb);
      deltaCopy.set(d.deltaMagDb);
      maskCopy.set(d.spectralMask);

      const hFreqs = new Float32Array(d.harmonicPeakCount);
      const hDb = new Float32Array(d.harmonicPeakCount);
      for (let i = 0; i < d.harmonicPeakCount; i++) {
        hFreqs[i] = d.harmonicPeakFreqs[i];
        hDb[i] = d.harmonicPeakDb[i];
      }

      const sFreqs = new Float32Array(d.subHarmonicPeakCount);
      const sDb = new Float32Array(d.subHarmonicPeakCount);
      for (let i = 0; i < d.subHarmonicPeakCount; i++) {
        sFreqs[i] = d.subHarmonicPeakFreqs[i];
        sDb[i] = d.subHarmonicPeakDb[i];
      }

      this.port.postMessage(
        {
          type: 'diagnostics',
          data: {
            frameIndex: d.frameIndex,
            sampleRate: d.sampleRate,
            fftSize: d.fftSize,
            hopSize: d.hopSize,
            f0: d.f0,
            noteLabel: d.noteLabel,
            noteCents: d.noteCents,
            pitchConfidence: d.pitchConfidence,
            voicingConfidence: d.voicingConfidence,
            isVoiced: d.isVoiced,
            octaveAmbiguity: d.octaveAmbiguity,
            subHarmonicity: d.subHarmonicity,
            shf: d.shf,
            energySubHarmonicity: d.energySubHarmonicity,
            harmonicEnergy: d.harmonicEnergy,
            subHarmonicEnergy: d.subHarmonicEnergy,
            residualEnergy: d.residualEnergy,
            excitationSlopeDbPerKhz: d.excitationSlopeDbPerKhz,
            transientProbability: d.transientProbability,
            requestedAmount: d.requestedAmount,
            effectiveAlpha: d.effectiveAlpha,
            latencySamples: d.latencySamples,
            latencyMs: d.latencyMs,
            frameProcessTimeMs: d.frameProcessTimeMs,
            cpuLoadRatio: d.cpuLoadRatio,
            overload: d.overload,
            inputRmsDb: d.inputRmsDb,
            outputRmsDb: d.outputRmsDb,
            levelMatchGainDb: d.levelMatchGainDb,
            numBins,
            originalMagDb: origCopy,
            processedMagDb: procCopy,
            deltaMagDb: deltaCopy,
            spectralMask: maskCopy,
            harmonicPeakCount: d.harmonicPeakCount,
            harmonicPeakFreqs: hFreqs,
            harmonicPeakDb: hDb,
            subHarmonicPeakCount: d.subHarmonicPeakCount,
            subHarmonicPeakFreqs: sFreqs,
            subHarmonicPeakDb: sDb,
          },
        },
        [
          origCopy.buffer,
          procCopy.buffer,
          deltaCopy.buffer,
          maskCopy.buffer,
          hFreqs.buffer,
          hDb.buffer,
          sFreqs.buffer,
          sDb.buffer,
        ]
      );
    }

    return true;
  }
}

registerProcessor('veludo-processor', VeludoWorkletProcessor);
