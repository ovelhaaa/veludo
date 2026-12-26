# VELUDO — Roadmap for M2 and Beyond

With the M1 DSP core validated across all 16 acceptance criteria and both Mode A (Reference) and Mode B (Adaptive Spectral Mask) operational in real time and offline, M2 should prioritize **perceptual validation on real vocal corpora**, **algorithmic refinement of identified M1 bottlenecks**, and **preparation for native C++ / VST3 porting**.

---

## Phase M2.1 — Real Vocal Corpus Evaluation & Perceptual Calibration
1. **Blind A/B Listening Protocol**: Evaluate Mode A vs Mode B across a curated monophonic vocal dataset (clean jazz, breathy bossa nova, mildly hoarse pop, heavy rock growl, low baritone, high soprano) using the M1 level-matched Delta/A-B infrastructure.
2. **Empirical Parameter Calibration**: Refine default curves for `Sensitivity`, `Adaptive`, `Residual Preserve`, and `Harmonic Tolerance` based on listening outcomes rather than synthetic signals alone.
3. **Adaptive Window / Multi-Resolution Investigation**: Evaluate whether a dual-resolution STFT (long window below 1.5 kHz for low-pitch sub-harmonic separation; shorter window above 1.5 kHz for crisp vibrato and sibilants) outperforms single-window `2048`/`4096` FFTs on low-pitched growl vocals.

## Phase M2.2 — DSP Core Refinements
1. **FFT-Accelerated YIN**: Replace the $O(W \cdot \tau_{\max})$ inner difference loop in `PitchDetector.ts` with FFT-based autocorrelation to reduce per-frame compute time by ~4–5× (important for multi-instance DAW plugin usage).
2. **Vocal Tract Excitation Modification (VTEM)**: Implement Fabig & Janer Section 3.4 & 4.2 EpR spectral slope modeling and equalization (building on the `excitationSlopeDbPerKhz` already computed in `RoughnessEstimator.ts`) to allow continuous loudness/effort softening alongside sub-harmonic reduction.
3. **Optional Intonation Contour Smoothing (IM)**: Investigate gentle, non-quantized pitch-trajectory smoothing (Fabig & Janer Section 4.3) strictly as an optional expressive module decoupled from pitch correction.
4. **Improved Low-Pitch FM Growl Tracking**: Incorporate instantaneous frequency / phase-derivative reassignment to separate closely spaced modulated harmonics and sub-harmonics below 120 Hz.

## Phase M2.3 — C++20 Port & VST3 Plugin Architecture
1. **Bit-Equivalence Test Harness**: Export deterministic golden input/output PCM fixtures from M1 `VeludoEngine` (using `SignalLabGenerator`) to serve as regression verification vectors for the C++20 port.
2. **Port `src/dsp/` 1:1 to C++20**: Mirror the exact module boundaries (`FFT`, `STFT`, `PitchDetector`, `HarmonicClassifier`, `SpectralMask`, `HarmonicRenderer`, `AdaptiveController`, `VeludoEngine`) with SIMD vectorization (NEON / AVX2) and lock-free parameter atomics.
3. **VST3 / AU Wrapper**: Wrap the native C++ `VeludoEngine` using JUCE or CLAP/VST3 SDK, reporting exact `latencySamples` to the DAW for automatic plugin delay compensation (PDC).
