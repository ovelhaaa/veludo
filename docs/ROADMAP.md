# VELUDO — Roadmap for M2 and Beyond

With **M1** (core algorithms & workbench), **M1.1** (DSP hardening, telemetry pooling, structural lock, golden fixtures, CI), **M2.1** (FFT-accelerated YIN, bit-exact sliding noise floor, `4.8×–9.4×` speedups), and **M2.2** (M2.1 minor fixes, **Mode C — Selective Sub-Harmonic Attenuation**, Blind Listening Lab, 67 automated tests, 7 experimental Mode C fixtures, and `+0.095 ms` real-time overhead) completed, **human perceptual validation on real vocals** and **M2.3** are the next priorities.

---

## Phase M2.1 — Real-Time Bottleneck Elimination (**COMPLETED**)
1. **M1.1.1 CI & Worklet Smoke Hardening (Done):** Reproducible `playwright` devDependency, centralized `telemetrySchema.json`, complete `process()` quantum timing with honest `Clock N/A` handling when Chromium omits `performance.now` in `AudioWorkletGlobalScope`, and two-stage Headless Chromium verification (Stage 1 Offline + Stage 2 real `AudioContext` @ FFT 2048 & 4096).
2. **FFT-Accelerated YIN (`src/dsp/analysis/pitch/YinDifferenceFFT.ts`) (Done):** Exact 2-real-in-1-complex $O(N \log N)$ FFT cross-correlation + energy prefix sums reduced `PitchDetector` by **`8.3×–17.6×`** with `< 1e-6 cents` pitch parity and `0.00e+0` Golden Fixture RMS difference.
3. **Bit-Exact Sliding Noise Floor (`src/dsp/analysis/spectral/NoiseFloorOptimized.ts`) (Done):** Parity-split incremental sliding sorted window + lazy peak-only `atan2` + telemetry-aware `log10` reduced `SpectralPeakDetector` by up to **`3.33×`** at FFT 4096 with **bit-exact** (`0.0` ULP) noise floor and exact SHA-256 Golden Fixture parity.
4. **Result:** FFT 2048 (`48 kHz`) reached `0.416 ms` (`4.83×`, `18.8× RT`, `0%` exceedances); FFT 4096 (`48 kHz`) reached `0.787 ms` (`6.63×`, `19.1× RT`, `0%` exceedances in `scalar`/`off`). Both optimized backends promoted to default while keeping reference backends selectable. See [`M2_1_RESULTS.md`](./M2_1_RESULTS.md).

## Phase M2.2 — Selective Harmonic Intelligence (**COMPLETED**)
1. **M2.1 Minor Fixes (Done):** Removed stale `bun.lock`, hardened `YinDifferenceFFT` against DC catastrophic cancellation (`src/tests/yin-precision.test.ts`), enforced explicit `TimingSource = 'high-res' | 'low-res' | 'unavailable'` without `Date.now()` fallback, and hardened Chromium Stage 2 smoke tests with live `AnalyserNode` RMS probing and Mode C coverage.
2. **Mode C — Selective Sub-Harmonic Attenuation (Done):** Implemented zero-allocation 5-factor roughness evidence (`SubHarmonicLattice`, `PeakTrajectoryTracker`, `VibratoProtection`, `RoughnessEvidence`) driving a unit-neutral, phase-preserving localized raised-cosine mask (`LocalAttenuationKernel`, `MaskTemporalSmoother`, `SelectiveSpectralMask`). Overhead at 48 kHz / FFT 2048 is **`+0.095 ms`** (`15.8× RT`, well below the `0.20 ms` budget), with `0.000 ms` impact on Mode A/B and all 8 M1.1 golden fixtures untouched.
3. **Matched-Attenuation Evaluation & Blind Listening Lab (Done):** Verified 67 automated tests across 8 suites, 7 experimental Mode C fixtures (`fixtures/experimental/m2_2/`), and an in-app `BlindListeningLab` for blinded A/B/C human listening sessions. Objective benchmarks confirmed superior breath preservation and clean-signal transparency for Mode C alongside specific trade-offs where Mode A (wide 80c vibrato + heavy roughness) or Mode B (dense stationary `f0/3`) edges ahead in SDR. See [`M2_2_RESULTS.md`](./M2_2_RESULTS.md) and [`PERCEPTUAL_EVALUATION.md`](./PERCEPTUAL_EVALUATION.md).

## Phase M2.3 — Human Perceptual Validation, Multi-Resolution STFT & Paper Extensions (Next Priority)
1. **Controlled Human Blind A/B/C Evaluation**: Run real monophonic singing recordings (clean jazz, breathy bossa nova, hoarse pop, heavy rock growl, low baritone, high soprano) through `BlindListeningLab` to decide Mode C's default parameters and whether Mode B or Mode C becomes the primary default.
2. **Adaptive / Multi-Resolution STFT Investigation**: Evaluate dual-resolution STFT (longer window below ~1.5 kHz to resolve low-register growl and wide-vibrato $f_0/3$ partials; shorter window above 1.5 kHz for transients and sibilants).
3. **Vocal Tract Excitation Modification (VTEM) & Optional Intonation Smoothing (IM)**: Implement Fabig & Janer Section 3.4 & 4.2 EpR spectral slope equalization (building on `excitationSlopeDbPerKhz`) and optional non-quantized pitch-contour smoothing (Section 4.3).
4. **Growl Synthesis Exploration**: Evaluate Loscos & Bonada (DAFx-04) spectral roughness/growl emulation as a complementary expressive direction.

## Phase M2.4 — C++20 Port & VST3 Plugin Architecture
1. **C++20 Parity Harness**: Validate the C++20 port of `src/dsp/` directly against the 8 versioned M1.1 fixtures in `fixtures/golden/` using the tolerances specified in [`GOLDEN_FIXTURES.md`](./GOLDEN_FIXTURES.md) (`< 1e-5` RMS on stationary/neutral, `< 1e-4` RMS on transitions).
2. **1:1 Native Port**: Mirror `FFT`, `STFT`, `PitchDetector`, `PitchTracker`, `HarmonicClassifier`, `SpectralMask`, `HarmonicRenderer`, `AdaptiveController`, and `VeludoEngine` with SIMD vectorization (NEON / AVX2) and lock-free parameter atomics.
3. **VST3 / AU / CLAP Wrapper**: Wrap the native C++ `VeludoEngine` and report exact `latencySamples` for DAW plugin delay compensation (PDC).
