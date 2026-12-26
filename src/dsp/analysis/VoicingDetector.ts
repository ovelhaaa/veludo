/**
 * Voicing Detector distinguishing voiced harmonic frames from unvoiced consonants,
 * breathiness, sibilants, and silence.
 *
 * Combines:
 * - Pitch periodicity & confidence
 * - Spectral Flatness Measure (SFM) in vocal harmonic band (100 Hz - 4 kHz)
 * - High-frequency to low-frequency energy ratio (sibilance guard > 4 kHz)
 * - Frame RMS silence gate
 */

export class VoicingDetector {
  public readonly sampleRate: number;
  public readonly fftSize: number;
  public readonly binWidthHz: number;

  public voicingConfidence: number = 0.0;
  public isVoiced: boolean = false;
  public spectralFlatness: number = 1.0;
  public highLowRatio: number = 0.0;

  private smoothedVoicing: number = 0.0;

  constructor(fftSize: number, sampleRate: number) {
    this.fftSize = fftSize;
    this.sampleRate = sampleRate;
    this.binWidthHz = sampleRate / fftSize;
  }

  public reset(): void {
    this.voicingConfidence = 0.0;
    this.isVoiced = false;
    this.spectralFlatness = 1.0;
    this.highLowRatio = 0.0;
    this.smoothedVoicing = 0.0;
  }

  public analyze(
    timeFrame: Float64Array,
    magSpectrum: Float64Array,
    numBins: number,
    pitchConfidence: number,
    periodicity: number
  ): void {
    // 1. Frame RMS silence gate (-65 dBFS)
    let energy = 0.0;
    for (let i = 0; i < timeFrame.length; i++) {
      const s = timeFrame[i];
      energy += s * s;
    }
    const rms = Math.sqrt(energy / timeFrame.length);
    if (rms < 5.6e-4) {
      this.spectralFlatness = 1.0;
      this.highLowRatio = 0.0;
      this.smoothedVoicing *= 0.6;
      this.voicingConfidence = this.smoothedVoicing;
      this.isVoiced = false;
      return;
    }

    // 2. Spectral Flatness Measure (100 Hz .. 4000 Hz) and Low vs High Energy (sibilants)
    const lowStart = Math.max(1, Math.floor(80.0 / this.binWidthHz));
    const lowEnd = Math.min(numBins - 1, Math.ceil(4000.0 / this.binWidthHz));
    const highEnd = Math.min(numBins - 1, Math.ceil(12000.0 / this.binWidthHz));

    let logPowerSum = 0.0;
    let linPowerSum = 0.0;
    let count = 0;

    for (let k = lowStart; k <= lowEnd; k++) {
      const p = magSpectrum[k] * magSpectrum[k] + 1e-18;
      logPowerSum += Math.log(p);
      linPowerSum += p;
      count++;
    }

    let sfm = 1.0;
    if (count > 0 && linPowerSum > 1e-16) {
      const geoMean = Math.exp(logPowerSum / count);
      const arithMean = linPowerSum / count;
      sfm = Math.max(0.0, Math.min(1.0, geoMean / arithMean));
    }
    this.spectralFlatness = sfm;

    let highPowerSum = 0.0;
    for (let k = lowEnd + 1; k <= highEnd; k++) {
      highPowerSum += magSpectrum[k] * magSpectrum[k];
    }
    const hlRatio = highPowerSum / (linPowerSum + 1e-16);
    this.highLowRatio = hlRatio;

    // 3. Tonality from SFM (voiced vowels have very low SFM < 0.15; white noise has SFM > 0.5)
    const tonality = Math.max(0.0, Math.min(1.0, 1.0 - Math.pow(sfm, 0.35)));

    // Sibilance suppression: strong energy above 4 kHz relative to < 4 kHz indicates /s/, /f/, /sh/
    const sibilancePenalty = hlRatio > 0.6 ? Math.min(1.0, (hlRatio - 0.6) / 1.5) : 0.0;

    // Combined raw voicing probability
    let rawVoicing =
      0.5 * pitchConfidence + 0.3 * periodicity + 0.2 * tonality - 0.55 * sibilancePenalty;
    rawVoicing = Math.max(0.0, Math.min(1.0, rawVoicing));

    // Asymmetric temporal smoothing (fast rise into vowel, smooth release)
    const alpha = rawVoicing > this.smoothedVoicing ? 0.55 : 0.35;
    this.smoothedVoicing += alpha * (rawVoicing - this.smoothedVoicing);

    this.voicingConfidence = this.smoothedVoicing;
    this.isVoiced = this.voicingConfidence >= 0.42;
  }
}
