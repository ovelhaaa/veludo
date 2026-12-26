/**
 * SweetnessProcessor — Per-frame spectral analysis and transformation orchestrator.
 *
 * Executes the complete Analysis -> Roughness -> EAC -> Transformation pipeline
 * on each STFT frame, supporting live A/B comparison between:
 *   Mode A (Reference): Complex spectral interpolation Y[k] = (1 - alpha)*X[k] + alpha*H[k]
 *                       with window-convolved harmonic peak rendering & residual preservation.
 *   Mode B (Adaptive Spectral Mask): Phase-preserving magnitude mask Y[k] = X[k] * G[k].
 *
 * Zero heap allocations in `processFrame()`.
 */

import {
  HarmonicClassifier,
  PEAK_CLASS_HARMONIC,
  PEAK_CLASS_SUB_HARMONIC,
} from '../analysis/HarmonicClassifier';
import { PitchDetector } from '../analysis/PitchDetector';
import { PitchTracker } from '../analysis/PitchTracker';
import { RoughnessEstimator } from '../analysis/RoughnessEstimator';
import { SpectralPeakDetector } from '../analysis/SpectralPeakDetector';
import { TransientDetector } from '../analysis/TransientDetector';
import { VoicingDetector } from '../analysis/VoicingDetector';
import { WindowSpectrumLUT, WindowType } from '../core/WindowFunctions';
import {
  DiagnosticsSnapshot,
  freqToMusicalNote,
  MAX_DIAG_PEAKS,
} from '../engine/Diagnostics';
import { VeludoParameters } from '../engine/Parameters';
import { AdaptiveController } from './AdaptiveController';
import { HarmonicRenderer } from './HarmonicRenderer';
import { ResidualPreserver } from './ResidualPreserver';
import { SpectralMask } from './SpectralMask';

export class SweetnessProcessor {
  public readonly fftSize: number;
  public readonly hopSize: number;
  public readonly numBins: number;
  public readonly sampleRate: number;

  public readonly peakDetector: SpectralPeakDetector;
  public readonly pitchDetector: PitchDetector;
  public readonly pitchTracker: PitchTracker;
  public readonly voicingDetector: VoicingDetector;
  public readonly harmonicClassifier: HarmonicClassifier;
  public readonly roughnessEstimator: RoughnessEstimator;
  public readonly transientDetector: TransientDetector;

  public readonly harmonicRenderer: HarmonicRenderer;
  public readonly residualPreserver: ResidualPreserver;
  public readonly spectralMask: SpectralMask;
  public readonly adaptiveController: AdaptiveController;

  // Saved original complex spectrum for delta computation & Mode A interpolation
  private readonly origRe: Float64Array;
  private readonly origIm: Float64Array;

  constructor(
    fftSize: number,
    hopSize: number,
    sampleRate: number,
    windowType: WindowType
  ) {
    this.fftSize = fftSize;
    this.hopSize = hopSize;
    this.numBins = (fftSize >>> 1) + 1;
    this.sampleRate = sampleRate;

    const mainLobeBins = windowType === 'kaiser' ? 3.5 : 2.2;
    const renderLobeHalf = windowType === 'kaiser' ? 4 : 3;

    this.peakDetector = new SpectralPeakDetector(fftSize, sampleRate);
    this.pitchDetector = new PitchDetector({ sampleRate, fftSize });
    this.pitchTracker = new PitchTracker();
    this.voicingDetector = new VoicingDetector(fftSize, sampleRate);
    this.harmonicClassifier = new HarmonicClassifier(fftSize, sampleRate, mainLobeBins);
    this.roughnessEstimator = new RoughnessEstimator(fftSize, sampleRate, 3500.0);
    this.transientDetector = new TransientDetector(fftSize, sampleRate);

    this.harmonicRenderer = new HarmonicRenderer(fftSize, sampleRate, renderLobeHalf);
    this.residualPreserver = new ResidualPreserver(fftSize, sampleRate);
    this.spectralMask = new SpectralMask(fftSize, hopSize, sampleRate);
    this.adaptiveController = new AdaptiveController(hopSize, sampleRate);

    this.origRe = new Float64Array(this.numBins);
    this.origIm = new Float64Array(this.numBins);
  }

  public reset(): void {
    this.peakDetector.reset();
    this.pitchDetector.reset();
    this.pitchTracker.reset();
    this.voicingDetector.reset();
    this.harmonicClassifier.reset();
    this.roughnessEstimator.reset();
    this.transientDetector.reset();
    this.harmonicRenderer.reset();
    this.residualPreserver.reset();
    this.spectralMask.reset();
    this.adaptiveController.reset();
    this.origRe.fill(0);
    this.origIm.fill(0);
  }

  /**
   * Analyzes and transforms a single STFT frame in-place.
   */
  public processFrame(
    specRe: Float64Array,
    specIm: Float64Array,
    timeFrame: Float64Array,
    frameIndex: number,
    params: VeludoParameters,
    windowLUT: WindowSpectrumLUT,
    diagnostics: DiagnosticsSnapshot,
    captureDiagnostics: boolean
  ): void {
    const numBins = this.numBins;
    const origRe = this.origRe;
    const origIm = this.origIm;

    // Copy original complex spectrum
    for (let k = 0; k < numBins; k++) {
      origRe[k] = specRe[k];
      origIm[k] = specIm[k];
    }

    // 1. Spectral Peak & Noise Floor Analysis
    this.peakDetector.analyze(specRe, specIm);

    // 2. Pitch Detection & Temporal Tracking
    this.pitchDetector.minFreqHz = params.minPitchHz;
    this.pitchDetector.maxFreqHz = params.maxPitchHz;
    this.pitchDetector.detect(timeFrame, this.peakDetector.magnitude, numBins);
    this.pitchTracker.update(this.pitchDetector);

    const f0 = this.pitchTracker.f0;
    const pitchConf = this.pitchTracker.confidence;

    // 3. Voicing Detection
    this.voicingDetector.analyze(
      timeFrame,
      this.peakDetector.magnitude,
      numBins,
      pitchConf,
      this.pitchDetector.bestPeriodicity
    );
    const voicingConf = this.voicingDetector.voicingConfidence;

    // 4. Harmonic / Sub-Harmonic / Residual Classification
    const harmTolNorm = params.harmonicTolerance * 0.01;
    this.harmonicClassifier.classify(
      this.peakDetector,
      f0,
      pitchConf,
      voicingConf,
      harmTolNorm,
      params.bandLowHz,
      params.bandHighHz
    );

    // 5. Roughness Estimation (SHF + Energy Variant)
    this.roughnessEstimator.analyze(
      this.peakDetector,
      this.harmonicClassifier,
      f0,
      voicingConf,
      params.roughnessMetric
    );

    // 6. Transient Detection
    this.transientDetector.analyze(timeFrame, this.peakDetector.magnitude, numBins);

    // 7. Expression Adaptive Control (EAC)
    const amountNorm = params.amount * 0.01;
    const adaptiveNorm = params.adaptive * 0.01;
    const sensitivityNorm = params.sensitivity * 0.01;
    const residualPreserveNorm = params.residualPreserve * 0.01;
    const transientPreserveNorm = params.transientPreserve * 0.01;

    const effectiveAlpha = this.adaptiveController.update(
      amountNorm,
      adaptiveNorm,
      sensitivityNorm,
      transientPreserveNorm,
      params.attackMs,
      params.releaseMs,
      this.roughnessEstimator.subHarmonicity,
      pitchConf,
      voicingConf,
      this.pitchTracker.stability,
      this.transientDetector.transientProbability
    );

    // 8. Diffuse residual floor estimation
    this.residualPreserver.computeDiffuseRatio(
      this.peakDetector.magnitude,
      this.peakDetector.noiseFloor
    );

    // 9. Spectral Transformation (Neutral when amount == 0 or bypass)
    const isActive = !params.bypass && amountNorm > 1e-5;

    if (!isActive) {
      // Strictly untouched spectrum for exact neutral reconstruction (< -120 dBFS RMS)
      this.spectralMask.mask.fill(1.0);
    } else if (params.algorithm === 'A') {
      // Mode A — Reference (Fabig & Janer 2004): Y[k] = (1 - alpha)*X[k] + alpha*H[k]
      if (effectiveAlpha > 1e-4 && f0 >= 40.0 && this.harmonicClassifier.harmonicCount > 0) {
        this.harmonicRenderer.render(
          origRe,
          origIm,
          this.peakDetector,
          this.harmonicClassifier,
          windowLUT,
          params.bandLowHz,
          params.bandHighHz
        );

        this.residualPreserver.blendIntoHarmonicSpectrum(
          origRe,
          origIm,
          this.harmonicRenderer.harmRe,
          this.harmonicRenderer.harmIm,
          this.harmonicRenderer.harmCoverage,
          this.peakDetector.magnitude,
          residualPreserveNorm,
          params.bandLowHz,
          params.bandHighHz
        );

        const hRe = this.harmonicRenderer.harmRe;
        const hIm = this.harmonicRenderer.harmIm;
        const keepOrig = 1.0 - effectiveAlpha;

        for (let k = 1; k < numBins - 1; k++) {
          const yRe = keepOrig * origRe[k] + effectiveAlpha * hRe[k];
          const yIm = keepOrig * origIm[k] + effectiveAlpha * hIm[k];
          specRe[k] = yRe;
          specIm[k] = yIm;

          // Compute effective equivalent magnitude gain for unified visualization
          const origM = this.peakDetector.magnitude[k];
          const procM = Math.sqrt(yRe * yRe + yIm * yIm);
          this.spectralMask.mask[k] = origM > 1e-12 ? Math.min(1.5, procM / origM) : 1.0;
        }
        this.spectralMask.mask[0] = 1.0;
        this.spectralMask.mask[numBins - 1] = 1.0;
      } else {
        this.spectralMask.mask.fill(1.0);
      }
    } else {
      // Mode B — Adaptive Spectral Mask: Y[k] = X[k] * G[k] (phase preserved)
      this.spectralMask.compute(
        this.peakDetector,
        this.harmonicClassifier,
        this.residualPreserver,
        f0,
        effectiveAlpha,
        residualPreserveNorm,
        harmTolNorm,
        params.bandLowHz,
        params.bandHighHz
      );

      const g = this.spectralMask.mask;
      for (let k = 1; k < numBins - 1; k++) {
        const gk = g[k];
        specRe[k] = origRe[k] * gk;
        specIm[k] = origIm[k] * gk;
      }
    }

    // 10. Populate Diagnostics Snapshot (pre-allocated arrays, zero alloc except note string when capturing)
    if (captureDiagnostics) {
      diagnostics.frameIndex = frameIndex;
      diagnostics.f0 = f0;
      const noteInfo = freqToMusicalNote(f0);
      diagnostics.noteLabel = noteInfo.label;
      diagnostics.noteCents = noteInfo.cents;
      diagnostics.pitchConfidence = pitchConf;
      diagnostics.voicingConfidence = voicingConf;
      diagnostics.isVoiced = this.voicingDetector.isVoiced;
      diagnostics.octaveAmbiguity = this.pitchDetector.octaveAmbiguity;

      diagnostics.subHarmonicity = this.roughnessEstimator.subHarmonicity;
      diagnostics.shf = this.roughnessEstimator.shf;
      diagnostics.energySubHarmonicity = this.roughnessEstimator.energySubHarmonicity;
      diagnostics.harmonicEnergy = this.roughnessEstimator.harmonicEnergy;
      diagnostics.subHarmonicEnergy = this.roughnessEstimator.subHarmonicEnergy;
      diagnostics.residualEnergy = this.roughnessEstimator.residualEnergy;
      diagnostics.excitationSlopeDbPerKhz = this.roughnessEstimator.excitationSlopeDbPerKhz;
      diagnostics.transientProbability = this.transientDetector.transientProbability;

      diagnostics.requestedAmount = amountNorm;
      diagnostics.effectiveAlpha = isActive ? effectiveAlpha : 0.0;

      const invScale = 2.0 / this.fftSize;
      const origDbOut = diagnostics.originalMagDb;
      const procDbOut = diagnostics.processedMagDb;
      const deltaDbOut = diagnostics.deltaMagDb;
      const maskOut = diagnostics.spectralMask;

      for (let k = 0; k < numBins; k++) {
        origDbOut[k] = this.peakDetector.logMagDb[k];
        const pr = specRe[k];
        const pi = specIm[k];
        const pm = Math.sqrt(pr * pr + pi * pi) * invScale;
        procDbOut[k] = pm > 1e-7 ? 20.0 * Math.log10(pm) : -140.0;

        const dr = origRe[k] - pr;
        const di = origIm[k] - pi;
        const dm = Math.sqrt(dr * dr + di * di) * invScale;
        deltaDbOut[k] = dm > 1e-7 ? 20.0 * Math.log10(dm) : -140.0;

        maskOut[k] = this.spectralMask.mask[k];
      }

      // Export classified harmonic and sub-harmonic peak coordinates
      let hCount = 0;
      let sCount = 0;
      for (let i = 0; i < this.peakDetector.count; i++) {
        const cls = this.harmonicClassifier.peakClass[i];
        if (cls === PEAK_CLASS_HARMONIC && hCount < MAX_DIAG_PEAKS) {
          diagnostics.harmonicPeakFreqs[hCount] = this.peakDetector.peakFreq[i];
          diagnostics.harmonicPeakDb[hCount] = this.peakDetector.peakLogMagDb[i];
          hCount++;
        } else if (cls === PEAK_CLASS_SUB_HARMONIC && sCount < MAX_DIAG_PEAKS) {
          diagnostics.subHarmonicPeakFreqs[sCount] = this.peakDetector.peakFreq[i];
          diagnostics.subHarmonicPeakDb[sCount] = this.peakDetector.peakLogMagDb[i];
          sCount++;
        }
      }
      diagnostics.harmonicPeakCount = hCount;
      diagnostics.subHarmonicPeakCount = sCount;
    }
  }
}
