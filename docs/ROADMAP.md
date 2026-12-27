# VELUDO — Roadmap for M2 and Beyond

With **M1** (core algorithms & workbench), **M1.1** (DSP hardening, telemetry pooling, structural lock, golden fixtures, CI), and **M2.1** (CI/worklet smoke hardening, FFT-accelerated YIN, bit-exact sliding noise floor, `4.8×–9.4×` speedups, 38 automated tests, `0.00e+0` Golden Fixture parity, and promotion of optimized backends to default) completed, **M2.2** is now the top priority.

---

## Phase M2.1 — Real-Time Bottleneck Elimination (**COMPLETED**)
1. **M1.1.1 CI & Worklet Smoke Hardening (Done):** Reproducible `playwright` devDependency, centralized `telemetrySchema.json`, complete `process()` quantum timing with honest `Clock N/A` handling when Chromium omits `performance.now` in `AudioWorkletGlobalScope`, and two-stage Headless Chromium verification (Stage 1 Offline + Stage 2 real `AudioContext` @ FFT 2048 & 4096).
2. **FFT-Accelerated YIN (`src/dsp/analysis/pitch/YinDifferenceFFT.ts`) (Done):** Exact 2-real-in-1-complex $O(N \log N)$ FFT cross-correlation + energy prefix sums reduced `PitchDetector` by **`8.3×–17.6×`** with `< 1e-6 cents` pitch parity and `0.00e+0` Golden Fixture RMS difference.
3. **Bit-Exact Sliding Noise Floor (`src/dsp/analysis/spectral/NoiseFloorOptimized.ts`) (Done):** Parity-split incremental sliding sorted window + lazy peak-only `atan2` + telemetry-aware `log10` reduced `SpectralPeakDetector` by up to **`3.33×`** at FFT 4096 with **bit-exact** (`0.0` ULP) noise floor and exact SHA-256 Golden Fixture parity.
4. **Result:** FFT 2048 (`48 kHz`) reached `0.416 ms` (`4.83×`, `18.8× RT`, `0%` exceedances); FFT 4096 (`48 kHz`) reached `0.787 ms` (`6.63×`, `19.1× RT`, `0%` exceedances in `scalar`/`off`). Both optimized backends promoted to default while keeping reference backends selectable. See [`M2_1_RESULTS.md`](./M2_1_RESULTS.md).

## Phase M2.2 — Perceptual Validation & Selective Mode B Variant (Next Priority)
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
