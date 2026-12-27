# VELUDO — Roadmap for M2 and Beyond

With **M1** (core algorithms & workbench) and **M1.1** (DSP hardening, real-time telemetry pooling, structural lock, 30 automated tests, benchmark suite, CI workflow, and 8 versioned golden fixtures) completed with bit-exact parity against the M1 baseline, **M2** should prioritize the bottlenecks and experimental questions directly evidenced by M1.1 measurements.

---

## Phase M2.1 — Real-Time Bottleneck Elimination (Top Measured Priority)
1. **FFT-Accelerated YIN (`PitchDetector.ts`)**: M1.1 per-module profiling proved that time-domain YIN (`O(W · maxLag)`) consumes **72–77%** of frame time (`1.185 ms` at FFT 2048; `2.956 ms` at FFT 4096). Replacing the difference loop with Wiener–Khinchin FFT autocorrelation will bring FFT 4096 inside the 128-sample `2.667 ms` Web Audio quantum budget.
2. **Fast Spectral Noise-Floor Estimator (`SpectralPeakDetector.ts`)**: M1.1 profiling showed per-bin sorting consumes **19–25%** of frame time (`1.010 ms` at FFT 4096). Switching to a sliding order-statistic or decimated quantile estimator eliminates the second bottleneck.

## Phase M2.2 — Perceptual Validation & Selective Mode B Variant
1. **Real Vocal Corpus Blind A/B Evaluation**: Evaluate Mode A vs Mode B on real monophonic singing recordings (clean jazz, breathy bossa nova, mildly hoarse pop, heavy rock growl, low baritone, high soprano) using VELUDO's level-matched Delta/A-B workflow.
2. **Sub-Harmonic-Targeted Mode B Variant (`SpectralMask.ts`)**: Preserve M1/M1.1 Mode B as the baseline while adding an optional selective mode that targets classified `PEAK_CLASS_SUB_HARMONIC` peaks directly, mitigating the `-0.30 dB` sideband attenuation observed on 120-cent wide vibrato.
3. **Adaptive / Multi-Resolution STFT Investigation**: Evaluate dual-resolution STFT (longer window below 1.5 kHz for low-register growl separation; shorter window above 1.5 kHz for vibrato & sibilants).

## Phase M2.3 — Paper Extensions (VTEM & Optional IM)
1. **Vocal Tract Excitation Modification (VTEM)**: Implement Fabig & Janer Section 3.4 & 4.2 EpR spectral slope modeling and equalization (building on the `excitationSlopeDbPerKhz` already computed in `RoughnessEstimator.ts`).
2. **Optional Intonation Contour Smoothing (IM)**: Investigate gentle, non-quantized pitch-trajectory smoothing (Fabig & Janer Section 4.3) strictly decoupled from pitch correction.
3. **Growl Synthesis Exploration**: Evaluate Loscos & Bonada (DAFx-04) spectral roughness/growl emulation as a complementary expressive direction.

## Phase M2.4 — C++20 Port & VST3 Plugin Architecture
1. **C++20 Parity Harness**: Validate the C++20 port of `src/dsp/` directly against the 8 versioned M1.1 fixtures in `fixtures/golden/` using the tolerances specified in [`GOLDEN_FIXTURES.md`](./GOLDEN_FIXTURES.md) (`< 1e-5` RMS on stationary/neutral, `< 1e-4` RMS on transitions).
2. **1:1 Native Port**: Mirror `FFT`, `STFT`, `PitchDetector`, `PitchTracker`, `HarmonicClassifier`, `SpectralMask`, `HarmonicRenderer`, `AdaptiveController`, and `VeludoEngine` with SIMD vectorization (NEON / AVX2) and lock-free parameter atomics.
3. **VST3 / AU / CLAP Wrapper**: Wrap the native C++ `VeludoEngine` and report exact `latencySamples` for DAW plugin delay compensation (PDC).
