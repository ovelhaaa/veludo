/**
 * SweetnessProcessor — Per-frame spectral analysis and transformation orchestrator.
 *
 * M1.1 Hardening:
 * - Strict isolation between Mode B's temporal mask smoothing state (`spectralMask.mask`)
 *   and Mode A's equivalent magnitude response (`appliedGainView`) so switching A <-> B
 *   never contaminates Mode B's internal smoothing state.
 * - Zero string/object allocations in `processFrame()` (musical note text formatting moved
 *   out of the DSP hot path to the main/UI thread).
 * - Dynamic PitchDetector range synchronization via `setFrequencyRange()` with zero allocations.
 * - Optional per-module micro-profiling (`enableProfiling`) for offline DSP benchmarks.
 * - Explicit telemetry level support (`'full' | 'scalar' | 'off'`) with zero impact on audio output.
 */

import {
  HarmonicClassifier,
  PEAK_CLASS_HARMONIC,
  PEAK_CLASS_SUB_HARMONIC,
} from '../analysis/HarmonicClassifier';
import { PitchDetector } from '../analysis/PitchDetector';
import { YinBackendMode } from '../analysis/pitch/YinDifferenceBackend';
import { PitchTracker } from '../analysis/PitchTracker';
import { PeakTrajectoryTracker } from '../analysis/roughness/PeakTrajectoryTracker';
import { RoughnessEvidence } from '../analysis/roughness/RoughnessEvidence';
import { SubHarmonicLattice } from '../analysis/roughness/SubHarmonicLattice';
import { VibratoProtection } from '../analysis/roughness/VibratoProtection';
import { RoughnessEstimator } from '../analysis/RoughnessEstimator';
import { SpectralPeakDetector } from '../analysis/SpectralPeakDetector';
import { NoiseFloorBackendMode } from '../analysis/spectral/NoiseFloorBackend';
import { TransientDetector } from '../analysis/TransientDetector';
import { VoicingDetector } from '../analysis/VoicingDetector';
import { WindowSpectrumLUT, WindowType } from '../core/WindowFunctions';
import {
  DiagnosticsSnapshot,
  MAX_DIAG_HARM_PROT,
  MAX_DIAG_PEAKS,
  ModuleTimingsMs,
  TelemetryMode,
} from '../engine/Diagnostics';
import { SweetnessAlgorithm, VeludoParameters } from '../engine/Parameters';
import { AdaptiveController } from './AdaptiveController';
import { HarmonicRenderer } from './HarmonicRenderer';
import { ResidualPreserver } from './ResidualPreserver';
import { SelectiveSpectralMask } from './selective/SelectiveSpectralMask';
import { SpectralMask } from './SpectralMask';

function hiResNowMs(): number {
  if (typeof performance !== 'undefined' && typeof performance.now === 'function') {
    return performance.now();
  }
  return Number.NaN;
}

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

  // Mode C — Selective Harmonic Intelligence modules (M2.2)
  public readonly subHarmonicLattice: SubHarmonicLattice;
  public readonly peakTrajectoryTracker: PeakTrajectoryTracker;
  public readonly vibratoProtection: VibratoProtection;
  public readonly roughnessEvidence: RoughnessEvidence;
  public readonly selectiveMask: SelectiveSpectralMask;

  public readonly harmonicRenderer: HarmonicRenderer;
  public readonly residualPreserver: ResidualPreserver;
  public readonly spectralMask: SpectralMask;
  public readonly adaptiveController: AdaptiveController;

  // Separate pre-allocated buffers:
  // - origRe/origIm: untouched input spectrum for Mode A interpolation & Delta visualization
  // - appliedGainView: read-only effective magnitude gain curve for diagnostics (NEVER feeds Mode B/C state)
  private readonly origRe: Float64Array;
  private readonly origIm: Float64Array;
  public readonly appliedGainView: Float64Array;

  private lastAlgorithm: SweetnessAlgorithm | null = null;
  private lastMinPitchHz: number = -1;
  private lastMaxPitchHz: number = -1;

  // Optional per-module profiling (disabled by default for zero overhead)
  public enableProfiling: boolean = false;
  public readonly lastModuleTimings: ModuleTimingsMs = {
    peaks: 0,
    pitch: 0,
    voicing: 0,
    classify: 0,
    roughness: 0,
    transient: 0,
    adaptive: 0,
    transform: 0,
    cLattice: 0,
    cTracker: 0,
    cVibrato: 0,
    cEvidence: 0,
    cMask: 0,
  };

  constructor(
    fftSize: number,
    hopSize: number,
    sampleRate: number,
    windowType: WindowType,
    pitchBackend: YinBackendMode = 'reference',
    noiseFloorBackend: NoiseFloorBackendMode = 'reference'
  ) {
    this.fftSize = fftSize;
    this.hopSize = hopSize;
    this.numBins = (fftSize >>> 1) + 1;
    this.sampleRate = sampleRate;

    const mainLobeBins = windowType === 'kaiser' ? 3.5 : 2.2;
    const renderLobeHalf = windowType === 'kaiser' ? 4 : 3;

    this.peakDetector = new SpectralPeakDetector(fftSize, sampleRate, noiseFloorBackend);
    this.pitchDetector = new PitchDetector({ sampleRate, fftSize, backend: pitchBackend });
    this.pitchTracker = new PitchTracker();
    this.voicingDetector = new VoicingDetector(fftSize, sampleRate);
    this.harmonicClassifier = new HarmonicClassifier(fftSize, sampleRate, mainLobeBins);
    this.roughnessEstimator = new RoughnessEstimator(fftSize, sampleRate, 3500.0);
    this.transientDetector = new TransientDetector(fftSize, sampleRate);

    this.subHarmonicLattice = new SubHarmonicLattice(fftSize, sampleRate);
    this.peakTrajectoryTracker = new PeakTrajectoryTracker(hopSize, sampleRate);
    this.vibratoProtection = new VibratoProtection(fftSize, hopSize, sampleRate);
    this.roughnessEvidence = new RoughnessEvidence(mainLobeBins);
    this.selectiveMask = new SelectiveSpectralMask(fftSize, hopSize, sampleRate, mainLobeBins);

    this.harmonicRenderer = new HarmonicRenderer(fftSize, sampleRate, renderLobeHalf);
    this.residualPreserver = new ResidualPreserver(fftSize, sampleRate);
    this.spectralMask = new SpectralMask(fftSize, hopSize, sampleRate);
    this.adaptiveController = new AdaptiveController(hopSize, sampleRate);

    this.origRe = new Float64Array(this.numBins);
    this.origIm = new Float64Array(this.numBins);
    this.appliedGainView = new Float64Array(this.numBins).fill(1.0);
  }

  public setBackends(
    pitchBackend: YinBackendMode,
    noiseFloorBackend: NoiseFloorBackendMode
  ): void {
    this.pitchDetector.setBackend(pitchBackend);
    this.peakDetector.setBackend(noiseFloorBackend);
  }

  public reset(): void {
    this.peakDetector.reset();
    this.pitchDetector.reset();
    this.pitchTracker.reset();
    this.voicingDetector.reset();
    this.harmonicClassifier.reset();
    this.roughnessEstimator.reset();
    this.transientDetector.reset();
    this.subHarmonicLattice.reset();
    this.peakTrajectoryTracker.reset();
    this.vibratoProtection.reset();
    this.roughnessEvidence.reset();
    this.selectiveMask.reset();
    this.harmonicRenderer.reset();
    this.residualPreserver.reset();
    this.spectralMask.reset();
    this.adaptiveController.reset();
    this.origRe.fill(0.0);
    this.origIm.fill(0.0);
    this.appliedGainView.fill(1.0);
    this.lastAlgorithm = null;
  }

  /**
   * Analyzes and transforms a single STFT frame in-place.
   * Zero heap allocations regardless of `telemetryMode`.
   */
  public processFrame(
    specRe: Float64Array,
    specIm: Float64Array,
    timeFrame: Float64Array,
    frameIndex: number,
    params: VeludoParameters,
    windowLUT: WindowSpectrumLUT,
    diagnostics: DiagnosticsSnapshot,
    telemetryMode: TelemetryMode
  ): void {
    const numBins = this.numBins;
    const origRe = this.origRe;
    const origIm = this.origIm;
    const prof = this.enableProfiling;

    // Copy original complex spectrum
    for (let k = 0; k < numBins; k++) {
      origRe[k] = specRe[k];
      origIm[k] = specIm[k];
    }

    // Handle clean Mode A <-> Mode B <-> Mode C transition without cross-contaminating temporal state
    if (this.lastAlgorithm !== null && this.lastAlgorithm !== params.algorithm) {
      if (params.algorithm === 'B') {
        this.spectralMask.reset();
      } else if (params.algorithm === 'C') {
        this.subHarmonicLattice.reset();
        this.peakTrajectoryTracker.reset();
        this.vibratoProtection.reset();
        this.roughnessEvidence.reset();
        this.selectiveMask.reset();
      }
    }
    this.lastAlgorithm = params.algorithm;

    // Synchronize dynamic PitchDetector bounds only when changed (zero alloc)
    if (
      params.minPitchHz !== this.lastMinPitchHz ||
      params.maxPitchHz !== this.lastMaxPitchHz
    ) {
      this.pitchDetector.setFrequencyRange(params.minPitchHz, params.maxPitchHz);
      this.lastMinPitchHz = params.minPitchHz;
      this.lastMaxPitchHz = params.maxPitchHz;
    }

    // 1. Spectral Peak & Noise Floor Analysis
    let tMark = prof ? hiResNowMs() : 0;
    this.peakDetector.analyze(specRe, specIm, telemetryMode === 'full');
    if (prof) {
      const tNext = hiResNowMs();
      this.lastModuleTimings.peaks = tNext - tMark;
      tMark = tNext;
    }

    // 2. Pitch Detection & Temporal Tracking
    this.pitchDetector.detect(timeFrame, this.peakDetector.magnitude, numBins);
    this.pitchTracker.update(this.pitchDetector);
    if (prof) {
      const tNext = hiResNowMs();
      this.lastModuleTimings.pitch = tNext - tMark;
      tMark = tNext;
    }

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
    if (prof) {
      const tNext = hiResNowMs();
      this.lastModuleTimings.voicing = tNext - tMark;
      tMark = tNext;
    }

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
    if (prof) {
      const tNext = hiResNowMs();
      this.lastModuleTimings.classify = tNext - tMark;
      tMark = tNext;
    }

    // 5. Roughness Estimation (SHF + Energy Variant)
    this.roughnessEstimator.analyze(
      this.peakDetector,
      this.harmonicClassifier,
      f0,
      voicingConf,
      params.roughnessMetric
    );
    if (prof) {
      const tNext = hiResNowMs();
      this.lastModuleTimings.roughness = tNext - tMark;
      tMark = tNext;
    }

    // 6. Transient Detection
    this.transientDetector.analyze(timeFrame, this.peakDetector.magnitude, numBins);
    if (prof) {
      const tNext = hiResNowMs();
      this.lastModuleTimings.transient = tNext - tMark;
      tMark = tNext;
    }

    // 7. Expression Adaptive Control (EAC) & Mode C Roughness Intelligence
    const amountNorm = params.amount * 0.01;
    const adaptiveNorm = params.adaptive * 0.01;
    const sensitivityNorm = params.sensitivity * 0.01;
    const residualPreserveNorm = params.residualPreserve * 0.01;
    const transientPreserveNorm = params.transientPreserve * 0.01;

    const isModeC = params.algorithm === 'C';
    let roughnessDrive = this.roughnessEstimator.subHarmonicity;

    if (isModeC) {
      const selectivityNorm = params.selectivity * 0.01;
      const persistenceNorm = params.persistence * 0.01;
      const vibratoProtectNorm = params.vibratoProtect * 0.01;
      const latticeConfNorm = params.latticeConfidence * 0.01;

      const tC0 = prof ? hiResNowMs() : 0;
      this.subHarmonicLattice.analyze(
        this.peakDetector,
        this.harmonicClassifier,
        f0,
        pitchConf,
        voicingConf,
        this.pitchDetector.octaveAmbiguity,
        params.bandLowHz,
        params.bandHighHz
      );
      const tC1 = prof ? hiResNowMs() : 0;
      this.peakTrajectoryTracker.update(
        this.peakDetector,
        this.harmonicClassifier,
        f0,
        voicingConf,
        params.bandLowHz,
        params.bandHighHz
      );
      const tC2 = prof ? hiResNowMs() : 0;
      this.vibratoProtection.analyze(
        this.peakDetector,
        this.harmonicClassifier,
        f0,
        voicingConf,
        vibratoProtectNorm,
        harmTolNorm,
        params.bandHighHz,
        this.subHarmonicLattice.peakLatticeF02,
        this.subHarmonicLattice.peakLatticeF03
      );
      const tC3 = prof ? hiResNowMs() : 0;
      this.roughnessEvidence.evaluate(
        this.peakDetector,
        this.harmonicClassifier,
        this.subHarmonicLattice,
        this.peakTrajectoryTracker,
        this.vibratoProtection,
        f0,
        pitchConf,
        voicingConf,
        this.transientDetector.transientProbability,
        transientPreserveNorm,
        selectivityNorm,
        persistenceNorm,
        latticeConfNorm,
        params.bandLowHz,
        params.bandHighHz
      );
      const tC4 = prof ? hiResNowMs() : 0;
      if (prof) {
        this.lastModuleTimings.cLattice = tC1 - tC0;
        this.lastModuleTimings.cTracker = tC2 - tC1;
        this.lastModuleTimings.cVibrato = tC3 - tC2;
        this.lastModuleTimings.cEvidence = tC4 - tC3;
        tMark = tC4;
      }

      // Drive EAC in Mode C from lattice confidence + approved candidate evidence so even
      // isolated approved candidates are not starved by global SHF while clean voices stay neutral
      let maxApprovedEv = 0.0;
      if (this.roughnessEvidence.approvedCount > 0) {
        for (let i = 0; i < this.peakDetector.count; i++) {
          if (this.roughnessEvidence.peakApproved[i] !== 0) {
            const ev = this.roughnessEvidence.evCombined[i];
            if (ev > maxApprovedEv) maxApprovedEv = ev;
          }
        }
      }
      roughnessDrive = Math.max(
        this.roughnessEstimator.subHarmonicity,
        this.subHarmonicLattice.globalRoughnessConfidence,
        maxApprovedEv * 0.85
      );
    } else if (prof) {
      this.lastModuleTimings.cLattice = 0;
      this.lastModuleTimings.cTracker = 0;
      this.lastModuleTimings.cVibrato = 0;
      this.lastModuleTimings.cEvidence = 0;
      this.lastModuleTimings.cMask = 0;
    }

    const effectiveAlpha = this.adaptiveController.update(
      amountNorm,
      adaptiveNorm,
      sensitivityNorm,
      transientPreserveNorm,
      params.attackMs,
      params.releaseMs,
      roughnessDrive,
      pitchConf,
      voicingConf,
      this.pitchTracker.stability,
      this.transientDetector.transientProbability
    );
    if (prof) {
      const tNext = hiResNowMs();
      this.lastModuleTimings.adaptive = tNext - tMark;
      tMark = tNext;
    }

    // 8. Diffuse residual floor estimation
    this.residualPreserver.computeDiffuseRatio(
      this.peakDetector.magnitude,
      this.peakDetector.noiseFloor
    );

    // 9. Spectral Transformation (strictly neutral when amount == 0 or bypass)
    const isActive = !params.bypass && amountNorm > 1e-5;
    const gainView = this.appliedGainView;

    if (!isActive) {
      // Reset temporal masks cleanly to unity when inactive, without modifying specRe/Im
      this.spectralMask.mask.fill(1.0);
      this.selectiveMask.reset();
      if (telemetryMode === 'full') {
        gainView.fill(1.0);
      }
      if (prof) {
        this.lastModuleTimings.cMask = 0;
      }
    } else if (params.algorithm === 'A') {
      // Mode A — Reference (Fabig & Janer 2004): Y[k] = (1 - alpha)*X[k] + alpha*H[k]
      // Note: NEVER writes to this.spectralMask.mask or this.selectiveMask.mask!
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
        const recordView = telemetryMode === 'full';

        for (let k = 1; k < numBins - 1; k++) {
          const yRe = keepOrig * origRe[k] + effectiveAlpha * hRe[k];
          const yIm = keepOrig * origIm[k] + effectiveAlpha * hIm[k];
          specRe[k] = yRe;
          specIm[k] = yIm;

          if (recordView) {
            const origM = this.peakDetector.magnitude[k];
            const procM = Math.sqrt(yRe * yRe + yIm * yIm);
            gainView[k] = origM > 1e-12 ? Math.min(1.5, procM / origM) : 1.0;
          }
        }
        if (recordView) {
          gainView[0] = 1.0;
          gainView[numBins - 1] = 1.0;
        }
      } else if (telemetryMode === 'full') {
        gainView.fill(1.0);
      }
    } else if (params.algorithm === 'B') {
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
      const recordView = telemetryMode === 'full';
      for (let k = 1; k < numBins - 1; k++) {
        const gk = g[k];
        specRe[k] = origRe[k] * gk;
        specIm[k] = origIm[k] * gk;
        if (recordView) {
          gainView[k] = gk;
        }
      }
      if (recordView) {
        gainView[0] = 1.0;
        gainView[numBins - 1] = 1.0;
      }
    } else {
      // Mode C — Selective Sub-Harmonic Attenuation: Y[k] = X[k] * G_sel[k] (phase preserved)
      const fastRelease =
        this.peakTrajectoryTracker.pitchJumpReset ||
        this.vibratoProtection.isPitchJump ||
        this.transientDetector.transientProbability > 0.55 ||
        voicingConf < 0.28;

      const tMask0 = prof ? hiResNowMs() : 0;
      this.selectiveMask.compute(
        this.peakDetector,
        this.harmonicClassifier,
        this.residualPreserver,
        this.vibratoProtection,
        this.roughnessEvidence,
        f0,
        effectiveAlpha,
        params.maxAttenuationDb,
        residualPreserveNorm,
        params.attackMs,
        params.releaseMs,
        params.bandLowHz,
        params.bandHighHz,
        fastRelease
      );

      const g = this.selectiveMask.mask;
      const recordView = telemetryMode === 'full';
      for (let k = 1; k < numBins - 1; k++) {
        const gk = g[k];
        specRe[k] = origRe[k] * gk;
        specIm[k] = origIm[k] * gk;
        if (recordView) {
          gainView[k] = gk;
        }
      }
      if (recordView) {
        gainView[0] = 1.0;
        gainView[numBins - 1] = 1.0;
      }
      if (prof) {
        this.lastModuleTimings.cMask = hiResNowMs() - tMask0;
      }
    }

    if (prof) {
      this.lastModuleTimings.transform = hiResNowMs() - tMark;
    }

    // 10. Populate Diagnostics Snapshot (zero string/object allocations!)
    if (telemetryMode !== 'off') {
      diagnostics.frameIndex = frameIndex;
      diagnostics.f0 = f0;
      // Note string formatting intentionally deferred to main/UI thread!
      diagnostics.pitchConfidence = pitchConf;
      diagnostics.voicingConfidence = voicingConf;
      diagnostics.isVoiced = this.voicingDetector.isVoiced;
      diagnostics.octaveAmbiguity = this.pitchDetector.octaveAmbiguity;

      diagnostics.pitchEffectiveMinHz = this.pitchDetector.effectiveMinFreqHz;
      diagnostics.pitchEffectiveMaxHz = this.pitchDetector.effectiveMaxFreqHz;
      diagnostics.pitchSupportedMinHz = this.pitchDetector.supportedMinFreqHz;
      diagnostics.pitchRangeClamped = this.pitchDetector.isRangeClamped;
      diagnostics.pitchNearBoundary = this.pitchDetector.nearBoundaryWarning;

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

      // Mode C scalar diagnostics (zeroed cleanly when not in Mode C)
      if (isModeC) {
        diagnostics.modeCRoughnessConf = this.subHarmonicLattice.globalRoughnessConfidence;
        diagnostics.modeCF02Conf = this.subHarmonicLattice.globalF02Confidence;
        diagnostics.modeCF03Conf = this.subHarmonicLattice.globalF03Confidence;
        diagnostics.modeCDominantHypothesis = this.subHarmonicLattice.dominantHypothesis;
        diagnostics.modeCCandidateCount = this.roughnessEvidence.candidateCount;
        diagnostics.modeCApprovedCount = this.roughnessEvidence.approvedCount;
        diagnostics.modeCRejectedCount = this.roughnessEvidence.rejectedCount;
        diagnostics.modeCTrajectoryCount = this.peakTrajectoryTracker.activeTrajectoryCount;
        diagnostics.modeCVibratoProtectLevel = this.vibratoProtection.protectionLevel;
        diagnostics.modeCVibratoDepthCents = this.vibratoProtection.vibratoDepthCents;
        diagnostics.modeCRemovedEnergyRatio = this.selectiveMask.estimatedRemovedEnergyRatio;
        diagnostics.modeCAffectedBinsPct = this.selectiveMask.affectedBinsPct;
        diagnostics.modeCMeanAttenDb = this.selectiveMask.meanAttenuationDb;
        diagnostics.modeCMaxAttenDb = this.selectiveMask.maxAttenuationDb;
      } else {
        diagnostics.modeCRoughnessConf = 0;
        diagnostics.modeCF02Conf = 0;
        diagnostics.modeCF03Conf = 0;
        diagnostics.modeCDominantHypothesis = 0;
        diagnostics.modeCCandidateCount = 0;
        diagnostics.modeCApprovedCount = 0;
        diagnostics.modeCRejectedCount = 0;
        diagnostics.modeCTrajectoryCount = 0;
        diagnostics.modeCVibratoProtectLevel = 0;
        diagnostics.modeCVibratoDepthCents = 0;
        diagnostics.modeCRemovedEnergyRatio = 0;
        diagnostics.modeCAffectedBinsPct = 0;
        diagnostics.modeCMeanAttenDb = 0;
        diagnostics.modeCMaxAttenDb = 0;
      }

      if (telemetryMode === 'full') {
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

          maskOut[k] = gainView[k];
        }

        let hCount = 0;
        let sCount = 0;
        let cCount = 0;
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

          if (isModeC && this.roughnessEvidence.peakIsCandidate[i] !== 0 && cCount < MAX_DIAG_PEAKS) {
            diagnostics.candidatePeakFreqs[cCount] = this.peakDetector.peakFreq[i];
            diagnostics.candidatePeakDb[cCount] = this.peakDetector.peakLogMagDb[i];
            diagnostics.candidatePeakConf[cCount] = this.roughnessEvidence.evCombined[i];
            diagnostics.candidatePeakApproved[cCount] = this.roughnessEvidence.peakApproved[i];
            cCount++;
          }
        }
        diagnostics.harmonicPeakCount = hCount;
        diagnostics.subHarmonicPeakCount = sCount;
        diagnostics.candidatePeakCount = cCount;

        if (isModeC) {
          const hpCnt = Math.min(this.vibratoProtection.numProtectedHarmonics, MAX_DIAG_HARM_PROT);
          diagnostics.harmonicProtCount = hpCnt;
          for (let m = 1; m <= hpCnt; m++) {
            diagnostics.harmonicProtLowHz[m - 1] = this.vibratoProtection.harmonicProtLowHz[m];
            diagnostics.harmonicProtHighHz[m - 1] = this.vibratoProtection.harmonicProtHighHz[m];
          }
        } else {
          diagnostics.harmonicProtCount = 0;
        }
      }
    }
  }
}
