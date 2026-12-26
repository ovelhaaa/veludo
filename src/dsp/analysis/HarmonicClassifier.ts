/**
 * Harmonic Classifier classifying detected spectral peaks into:
 *   0 = HARMONIC      (primary integer harmonic partial of F0)
 *   1 = SUB_HARMONIC  (inter-harmonic / sub-harmonic roughness candidate)
 *   2 = RESIDUAL      (aperiodic / noise-floor / out-of-band / unvoiced content)
 *
 * Uses F0, adaptive frequency tolerance (dependent on F0, FFT resolution, window main lobe,
 * and user Harmonic Tolerance parameter), relative peak energy, peak bandwidth,
 * pitch confidence, and temporal continuity of harmonic partial frequencies.
 */

import { MAX_SPECTRAL_PEAKS, SpectralPeakDetector } from './SpectralPeakDetector';

export const PEAK_CLASS_HARMONIC = 0;
export const PEAK_CLASS_SUB_HARMONIC = 1;
export const PEAK_CLASS_RESIDUAL = 2;

export const MAX_HARMONIC_ORDERS = 128;

export class HarmonicClassifier {
  public readonly sampleRate: number;
  public readonly fftSize: number;
  public readonly binWidthHz: number;
  public readonly windowMainLobeBins: number;

  // Per-peak classification outputs (indexed by peak index 0..peaks.count-1)
  public readonly peakClass: Uint8Array;
  public readonly peakHarmonicRegion: Int16Array;

  // Per-harmonic-order representative peak (1-indexed: order m in [1..maxOrder])
  public numHarmonicRegions: number = 0;
  public readonly regionHarmonicPeakIdx: Int16Array; // -1 if no primary harmonic detected
  public readonly regionCenterFreq: Float64Array;
  public readonly prevHarmonicFreq: Float64Array;

  // Diagnostics counts
  public harmonicCount: number = 0;
  public subHarmonicCount: number = 0;
  public residualPeakCount: number = 0;

  constructor(fftSize: number, sampleRate: number, windowMainLobeBins: number = 3.0) {
    this.fftSize = fftSize;
    this.sampleRate = sampleRate;
    this.binWidthHz = sampleRate / fftSize;
    this.windowMainLobeBins = windowMainLobeBins;

    this.peakClass = new Uint8Array(MAX_SPECTRAL_PEAKS);
    this.peakHarmonicRegion = new Int16Array(MAX_SPECTRAL_PEAKS);

    this.regionHarmonicPeakIdx = new Int16Array(MAX_HARMONIC_ORDERS + 1);
    this.regionCenterFreq = new Float64Array(MAX_HARMONIC_ORDERS + 1);
    this.prevHarmonicFreq = new Float64Array(MAX_HARMONIC_ORDERS + 1);
  }

  public reset(): void {
    this.peakClass.fill(PEAK_CLASS_RESIDUAL);
    this.peakHarmonicRegion.fill(-1);
    this.regionHarmonicPeakIdx.fill(-1);
    this.regionCenterFreq.fill(0);
    this.prevHarmonicFreq.fill(0);
    this.numHarmonicRegions = 0;
    this.harmonicCount = 0;
    this.subHarmonicCount = 0;
    this.residualPeakCount = 0;
  }

  /**
   * Classifies spectral peaks for the current frame.
   * @param peaks Analyzed spectral peaks
   * @param f0 Tracked fundamental frequency (Hz)
   * @param pitchConfidence Pitch confidence [0..1]
   * @param voicingConfidence Voicing probability [0..1]
   * @param harmonicToleranceNorm User harmonic tolerance parameter [0..1] (default 0.5)
   * @param bandLowHz Lower processing frequency limit (Hz)
   * @param bandHighHz Upper processing frequency limit (Hz)
   */
  public classify(
    peaks: SpectralPeakDetector,
    f0: number,
    pitchConfidence: number,
    voicingConfidence: number,
    harmonicToleranceNorm: number,
    bandLowHz: number,
    bandHighHz: number
  ): void {
    const count = peaks.count;
    this.harmonicCount = 0;
    this.subHarmonicCount = 0;
    this.residualPeakCount = 0;
    this.numHarmonicRegions = 0;

    // Default all peaks to residual when unvoiced or pitch uncertain
    for (let i = 0; i < count; i++) {
      this.peakClass[i] = PEAK_CLASS_RESIDUAL;
      this.peakHarmonicRegion[i] = -1;
    }

    if (f0 < 40.0 || pitchConfidence < 0.25 || voicingConfidence < 0.25) {
      this.residualPeakCount = count;
      this.prevHarmonicFreq.fill(0);
      return;
    }

    const nyquist = this.sampleRate * 0.5;
    const maxAnalysisFreq = Math.min(nyquist - this.binWidthHz * 2, Math.max(bandHighHz, 4500.0));
    const maxOrder = Math.min(MAX_HARMONIC_ORDERS, Math.floor((maxAnalysisFreq + 0.5 * f0) / f0));
    this.numHarmonicRegions = maxOrder;

    for (let m = 1; m <= maxOrder; m++) {
      this.regionHarmonicPeakIdx[m] = -1;
      this.regionCenterFreq[m] = m * f0;
    }

    // Frequency tolerance scales with F0, FFT bin resolution, and user harmonicToleranceNorm [0..1].
    // Keep strictly below 0.30 * f0 so f0/3 sub-harmonics (+/- 0.333 * f0) are never captured as primary harmonics!
    const relTolFraction = 0.08 + 0.16 * harmonicToleranceNorm; // 8% .. 24% of f0
    const minTolHz = this.binWidthHz * (0.85 + 0.6 * harmonicToleranceNorm);

    // Assign each peak to its nearest harmonic region m = round(freq / f0)
    // and find the best primary harmonic peak within tolerance for each region m.
    for (let i = 0; i < count; i++) {
      const freq = peaks.peakFreq[i];
      if (freq < 0.5 * f0 || freq > maxAnalysisFreq) {
        continue;
      }

      const m = Math.round(freq / f0);
      if (m < 1 || m > maxOrder) {
        continue;
      }
      this.peakHarmonicRegion[i] = m;

      // Expected harmonic frequency blends ideal m*f0 with slight temporal continuity from previous frame
      let expectedFreq = m * f0;
      const prevF = this.prevHarmonicFreq[m];
      if (prevF > 0.0 && Math.abs(prevF - expectedFreq) < 0.18 * f0) {
        expectedFreq = 0.8 * expectedFreq + 0.2 * prevF;
      }

      // Tolerance grows gently with harmonic order for slight inharmonicity, capped below 0.28 * f0
      const orderTolHz = Math.min(
        0.28 * f0,
        Math.max(minTolHz, relTolFraction * f0 * (1.0 + 0.015 * (m - 1)))
      );

      const distHz = Math.abs(freq - expectedFreq);
      if (distHz <= orderTolHz) {
        const currIdx = this.regionHarmonicPeakIdx[m];
        if (currIdx === -1) {
          this.regionHarmonicPeakIdx[m] = i;
        } else {
          // Prefer peak with stronger magnitude weighted by proximity to expected m*f0
          const currScore =
            peaks.peakMag[currIdx] * (1.0 - 0.35 * (Math.abs(peaks.peakFreq[currIdx] - expectedFreq) / orderTolHz));
          const newScore =
            peaks.peakMag[i] * (1.0 - 0.35 * (distHz / orderTolHz));
          if (newScore > currScore) {
            this.regionHarmonicPeakIdx[m] = i;
          }
        }
      }
    }

    // Mark selected primary harmonics and update temporal frequency memory
    for (let m = 1; m <= maxOrder; m++) {
      const idx = this.regionHarmonicPeakIdx[m];
      if (idx >= 0) {
        this.peakClass[idx] = PEAK_CLASS_HARMONIC;
        this.prevHarmonicFreq[m] = peaks.peakFreq[idx];
        this.harmonicCount++;
      } else {
        this.prevHarmonicFreq[m] = 0.0;
      }
    }

    // Classify remaining peaks into SUB_HARMONIC vs RESIDUAL
    const maxTonalWidth = this.windowMainLobeBins * 1.9;

    for (let i = 0; i < count; i++) {
      if (this.peakClass[i] === PEAK_CLASS_HARMONIC) {
        continue;
      }

      const freq = peaks.peakFreq[i];
      const m = this.peakHarmonicRegion[i];

      // Peaks outside processing band or below 0.35*f0 remain residual
      if (freq < Math.max(bandLowHz * 0.5, 0.35 * f0) || freq > bandHighHz || m < 1 || m > maxOrder) {
        this.peakClass[i] = PEAK_CLASS_RESIDUAL;
        this.residualPeakCount++;
        continue;
      }

      const promDb = peaks.peakProminenceDb[i];
      const widthBins = peaks.peakBandwidthBins[i];
      const harmIdx = this.regionHarmonicPeakIdx[m];
      const harmMag = harmIdx >= 0 ? peaks.peakMag[harmIdx] : 0.0;
      const peakMag = peaks.peakMag[i];

      // A peak is classified as a SUB_HARMONIC / inter-harmonic roughness candidate if:
      // 1. It stands out tonally above the local diffuse noise floor (prominence > 5 dB)
      // 2. Its spectral width is reasonably narrow (not broad diffuse breath noise)
      // 3. Its energy is perceptually relevant relative to the local harmonic (at least -36 dB below harmonic, or strong standalone)
      const isTonal = promDb >= 5.5 && widthBins <= maxTonalWidth;
      const isRelevantEnergy = harmMag <= 0.0 || peakMag >= harmMag * 0.015;

      if (isTonal && isRelevantEnergy) {
        this.peakClass[i] = PEAK_CLASS_SUB_HARMONIC;
        this.subHarmonicCount++;
      } else {
        this.peakClass[i] = PEAK_CLASS_RESIDUAL;
        this.residualPeakCount++;
      }
    }
  }
}
