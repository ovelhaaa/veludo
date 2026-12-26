/**
 * Mode A — Reference Harmonic Renderer (inspired by Fabig & Janer, DAFx-04, Section 4.1).
 *
 * Constructs a predominantly harmonic complex spectrum H[k] by convolving each
 * classified primary harmonic peak with the complex Fourier transform of the
 * analysis window (via pre-computed WindowSpectrumLUT).
 *
 * Phase Coherence:
 * Rather than re-synthesizing an arbitrary synthetic phase, each harmonic peak's
 * complex phasor is anchored directly to the observed STFT bin X[k_p] divided by
 * W_causal(k_p - k_0). Consequently:
 *   H[k] = (X[k_p] / W_causal(k_p - k_0)) * W_causal(k - k_0)
 * At k = k_p, H[k_p] === X[k_p] identically (0.0 dB error, 0.0 rad phase jump),
 * and across the main lobe k = k_p +/- M, H[k] reproduces the exact analytical
 * window lobe with continuous inter-frame phase progression.
 *
 * Bins outside [bandLowHz, bandHighHz] smoothly preserve the original spectrum X[k],
 * analogous to Fabig & Janer's untouched upper frequency band.
 */

import { HarmonicClassifier } from '../analysis/HarmonicClassifier';
import { SpectralPeakDetector } from '../analysis/SpectralPeakDetector';
import { WindowSpectrumLUT } from '../core/WindowFunctions';

export class HarmonicRenderer {
  public readonly numBins: number;
  public readonly binWidthHz: number;
  public readonly lobeHalfWidthBins: number;

  public readonly harmRe: Float64Array;
  public readonly harmIm: Float64Array;
  public readonly harmCoverage: Float64Array; // [0..1] indicator of bins covered by rendered harmonics

  private readonly lutOutCenter: Float64Array;
  private readonly lutOutBin: Float64Array;

  constructor(fftSize: number, sampleRate: number, lobeHalfWidthBins: number = 4) {
    this.numBins = (fftSize >>> 1) + 1;
    this.binWidthHz = sampleRate / fftSize;
    this.lobeHalfWidthBins = lobeHalfWidthBins;

    this.harmRe = new Float64Array(this.numBins);
    this.harmIm = new Float64Array(this.numBins);
    this.harmCoverage = new Float64Array(this.numBins);

    this.lutOutCenter = new Float64Array(2);
    this.lutOutBin = new Float64Array(2);
  }

  public reset(): void {
    this.harmRe.fill(0);
    this.harmIm.fill(0);
    this.harmCoverage.fill(0);
  }

  /**
   * Renders the pure harmonic spectrum H[k] into `this.harmRe`, `this.harmIm`.
   */
  public render(
    specRe: Float64Array,
    specIm: Float64Array,
    peaks: SpectralPeakDetector,
    classifier: HarmonicClassifier,
    windowLUT: WindowSpectrumLUT,
    bandLowHz: number,
    bandHighHz: number
  ): void {
    const numBins = this.numBins;
    const hRe = this.harmRe;
    const hIm = this.harmIm;
    const cov = this.harmCoverage;

    hRe.fill(0.0);
    hIm.fill(0.0);
    cov.fill(0.0);

    const maxOrder = classifier.numHarmonicRegions;
    const lobeHalf = this.lobeHalfWidthBins;
    const wCenter = this.lutOutCenter;
    const wBin = this.lutOutBin;

    // 1. Convolve each primary harmonic peak with the causal analysis window spectrum
    for (let m = 1; m <= maxOrder; m++) {
      const pIdx = classifier.regionHarmonicPeakIdx[m];
      if (pIdx < 0) {
        continue;
      }

      const kCenter = peaks.peakBin[pIdx];
      const kExact = peaks.peakInterpBin[pIdx];
      const freq = peaks.peakFreq[pIdx];

      if (freq < bandLowHz * 0.5 || freq > bandHighHz * 1.15) {
        continue;
      }
      if (kCenter <= 0 || kCenter >= numBins - 1) {
        continue;
      }

      // Evaluate causal window response at integer peak bin delta0 = kCenter - kExact
      const delta0 = kCenter - kExact;
      windowLUT.evaluateCausal(delta0, wCenter);
      const wcRe = wCenter[0];
      const wcIm = wCenter[1];
      const wcMagSq = wcRe * wcRe + wcIm * wcIm;
      if (wcMagSq < 1e-12) {
        continue;
      }

      // Recover underlying complex sinusoidal phasor A * exp(j*phi) = X[kCenter] / W_causal(delta0)
      const xRe = specRe[kCenter];
      const xIm = specIm[kCenter];
      const invWcSq = 1.0 / wcMagSq;
      const aRe = (xRe * wcRe + xIm * wcIm) * invWcSq;
      const aIm = (xIm * wcRe - xRe * wcIm) * invWcSq;

      const kStart = Math.max(1, kCenter - lobeHalf);
      const kEnd = Math.min(numBins - 2, kCenter + lobeHalf);

      for (let k = kStart; k <= kEnd; k++) {
        const delta = k - kExact;
        windowLUT.evaluateCausal(delta, wBin);
        const wbRe = wBin[0];
        const wbIm = wBin[1];

        hRe[k] += aRe * wbRe - aIm * wbIm;
        hIm[k] += aRe * wbIm + aIm * wbRe;

        const lobeEnv = Math.sqrt(wbRe * wbRe + wbIm * wbIm);
        if (lobeEnv > cov[k]) {
          cov[k] = lobeEnv > 1.0 ? 1.0 : lobeEnv;
        }
      }
    }

    // 2. Outside processing band [bandLowHz, bandHighHz], smoothly preserve original X[k]
    const binWidth = this.binWidthHz;
    const lowTransWidth = Math.max(binWidth * 2.0, bandLowHz * 0.25);
    const highTransWidth = Math.max(binWidth * 4.0, bandHighHz * 0.15);

    hRe[0] = specRe[0];
    hIm[0] = 0.0;
    hRe[numBins - 1] = specRe[numBins - 1];
    hIm[numBins - 1] = 0.0;

    for (let k = 1; k < numBins - 1; k++) {
      const freq = k * binWidth;
      let inBandWeight = 1.0;

      if (freq < bandLowHz) {
        const t = (bandLowHz - freq) / lowTransWidth;
        inBandWeight = t >= 1.0 ? 0.0 : 0.5 * (1.0 + Math.cos(Math.PI * t));
      } else if (freq > bandHighHz) {
        const t = (freq - bandHighHz) / highTransWidth;
        inBandWeight = t >= 1.0 ? 0.0 : 0.5 * (1.0 + Math.cos(Math.PI * t));
      }

      if (inBandWeight < 1.0) {
        const keepOrig = 1.0 - inBandWeight;
        hRe[k] = inBandWeight * hRe[k] + keepOrig * specRe[k];
        hIm[k] = inBandWeight * hIm[k] + keepOrig * specIm[k];
      }
    }
  }
}
