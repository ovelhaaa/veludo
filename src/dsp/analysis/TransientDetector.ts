/**
 * Spectral Transient Detector for protecting plosive consonants, vocal attacks,
 * and broadband onset events from harmonic smoothing artifacts.
 *
 * Uses half-wave rectified log-compressed spectral flux + wideband energy ratio
 * against an adaptive running baseline. Zero heap allocations.
 */

export class TransientDetector {
  public readonly numBins: number;
  public readonly binWidthHz: number;

  public transientProbability: number = 0.0;
  public rawFlux: number = 0.0;

  private readonly prevLogMag: Float64Array;
  private runningFluxAvg: number = 0.0;
  private prevRms: number = 0.0;
  private holdEnvelope: number = 0.0;

  constructor(fftSize: number, sampleRate: number) {
    this.numBins = (fftSize >>> 1) + 1;
    this.binWidthHz = sampleRate / fftSize;
    this.prevLogMag = new Float64Array(this.numBins);
  }

  public reset(): void {
    this.prevLogMag.fill(0);
    this.transientProbability = 0.0;
    this.rawFlux = 0.0;
    this.runningFluxAvg = 0.0;
    this.prevRms = 0.0;
    this.holdEnvelope = 0.0;
  }

  public analyze(
    timeFrame: Float64Array,
    magSpectrum: Float64Array,
    numBins: number
  ): void {
    // 1. Frame RMS for broadband attack detection
    let sumSq = 0.0;
    for (let i = 0; i < timeFrame.length; i++) {
      const s = timeFrame[i];
      sumSq += s * s;
    }
    const rms = Math.sqrt(sumSq / timeFrame.length);

    // 2. Half-wave rectified log-compressed spectral flux (200 Hz .. 10 kHz)
    const startBin = Math.max(1, Math.floor(200.0 / this.binWidthHz));
    const endBin = Math.min(numBins - 1, Math.ceil(10000.0 / this.binWidthHz));
    const prev = this.prevLogMag;

    let fluxSum = 0.0;
    let binCount = 0;
    const scale = 4.0 / (numBins * 2);

    for (let k = startBin; k <= endBin; k++) {
      const lm = Math.log(1.0 + 25.0 * magSpectrum[k] * scale);
      const diff = lm - prev[k];
      if (diff > 0.0) {
        fluxSum += diff;
      }
      prev[k] = lm;
      binCount++;
    }

    const normFlux = binCount > 0 ? fluxSum / binCount : 0.0;
    this.rawFlux = normFlux;

    // Adaptive baseline
    const fluxRatio =
      this.runningFluxAvg > 1e-5 ? normFlux / (this.runningFluxAvg + 0.002) : normFlux * 20.0;
    this.runningFluxAvg = 0.88 * this.runningFluxAvg + 0.12 * normFlux;

    // Broadband RMS jump cue (fast attack of plosive or impulse)
    const rmsRatio = rms > 1e-4 ? rms / (this.prevRms + 1e-4) : 1.0;
    this.prevRms = 0.75 * this.prevRms + 0.25 * rms;

    // Combine spectral flux onset and RMS surge
    let fluxProb = 0.0;
    if (normFlux > 0.008 && fluxRatio > 1.8) {
      fluxProb = Math.min(1.0, (fluxRatio - 1.8) / 2.8);
    }

    let rmsProb = 0.0;
    if (rms > 0.005 && rmsRatio > 1.85) {
      rmsProb = Math.min(1.0, (rmsRatio - 1.85) / 2.2);
    }

    const instantProb = Math.max(fluxProb, rmsProb);

    // Instant attack, smooth release over ~3-4 hops so transient stays protected
    if (instantProb > this.holdEnvelope) {
      this.holdEnvelope = instantProb;
    } else {
      this.holdEnvelope *= 0.68;
    }

    this.transientProbability = Math.max(0.0, Math.min(1.0, this.holdEnvelope));
  }
}
