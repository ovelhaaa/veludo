# VELUDO — Native C++20 & VST3 Port Plan (M3 Roadmap)

**Prerequisite**: M2.4 Engineering Reference Freeze (`docs/DSP_FREEZE_MANIFEST.md`, `contracts/parameters.v1.json`, `fixtures/interop/v1/`).  
**Constraint**: Zero C++/JUCE/VST3 code is written in M2.4. This document is the execution blueprint for M3.

---

## 1. Product & Native Port Priority

| Tier | Modules / Algorithms | Rationale |
| :--- | :--- | :--- |
| **Phase 1 Core (Mandatory)** | Shared STFT/Analysis pipeline + **Mode B** (*Smooth* candidate, default) + **Mode C2** (*Selective* candidate) | Covers both commercial product candidates with zero redundant dual-path complexity. |
| **Phase 1 Internal Ref (Optional)** | **Mode A** (*Reference*) | Lightweight scientific anchor for regression testing against Fabig & Janer (2004). |
| **Deferred (Post-Phase 1)** | **Mode C** (historical M2.2), **Hybrid BC** (experimental), **FFT 8192 / Multiresolution**, **Stereo linked processing** | Avoids carrying unvalidated lab complexity into initial native VST3 stabilization. Re-evaluate only after real human blind listening sessions. |

---

## 2. Step-by-Step M3 Implementation Sequence

### Stage M3.1 — Pure C++20 DSP Library (`libveludo_dsp`, Zero GUI/Plugin Dependencies)
1. **Build System**: CMake (`C++20`), strict IEEE-754 flags (`-fno-fast-math`, `-ffp-contract=off` on GCC/Clang; `/fp:precise`, `/fp:contract-` on MSVC), zero external runtime dependencies beyond standard `<cmath>`, `<cstdint>`, `<span>`, `<array>`.
2. **Contract Codegen / Header Parity**: Generate or lock `veludo_params.hpp` directly against `contracts/parameters.v1.json` (all 30 parameters, exact defaults including `amount = 50.0`, `roughnessMetric = SHF`, `minPitchHz` floor `50.0`, and dependent clamping rules).
3. **Core Infrastructure**:
   - Pre-allocated 64-byte-aligned contiguous memory arena initialized exclusively in `prepare()`.
   - Radix-2 DIT Cooley-Tukey `FFT` (`double`), `WindowFunctions` (Kaiser $\beta=6.0$ + Hann), WOLA `STFT`, `FixedDelayLine` (`latencySamples() == fftSize`), and `OnePoleSmoother` (`12 ms` mix/gain, `10 ms` bypass/delta).
4. **Analysis Modules**:
   - `YinDifferenceFFT` (DC-hardened 2-real-in-1-complex FFT cross-correlation) + `PitchDetector` + `PitchTracker`.
   - `NoiseFloorOptimized` (sliding order-statistic 25th percentile) + `SpectralPeakDetector` + `HarmonicClassifier` + `VoicingDetector` + `RoughnessEstimator` + `TransientDetector` + `AdaptiveController` + `ResidualPreserver`.
5. **Mode B & Mode C2 Processors**:
   - `SpectralMask` (Mode B).
   - `SubHarmonicLattice`, `PeakTrajectoryTracker`, `VibratoProtection`, `RoughnessEvidence`, `SpectralResolvability`, `LocalAttenuationKernel`, `ModeC2Mask` (Mode C2).

### Stage M3.2 — Cross-Language Parity Runner (`veludo_parity_runner`)
1. Implement a standalone C++20 CLI executable that reads `fixtures/interop/v1/manifest.json`, loads `.input.f32le.bin` and `.expected.f32le.bin` directly as raw IEEE-754 little-endian `float` arrays, replays `parameterSchedule` events at exact sample offsets, and checks every fixture against `docs/CPP_PORTABILITY_SPEC.md`:
   - Neutral reconstruction (`03_neutral_reconstruction_b`): RMS error `< -110 dBFS`.
   - All Phase 1 Mode B & Mode C2 fixtures (17 fixtures): RMS error `< -90 dBFS`, max abs sample diff `< 1e-4`, F0 trajectory deviation `< 0.1 cents`.
   - Block-size invariance (`32, 64, 128, 256, 512, 1024`), `reset()` repeatability, and in-place aliasing (`input == output`).
2. Wire `veludo_parity_runner` into GitHub Actions CI across Linux (GCC/Clang), macOS (AppleClang ARM64), and Windows (MSVC x64).

### Stage M3.3 — Real-Time Hardening & Native Micro-Benchmarks
1. Audit audio callback with allocation-trap instrumentation (override global `operator new` in real-time test harness to assert **0 allocations** inside `processBlock()`).
2. Measure native SIMD/scalar frame cost across `44.1 / 48 / 96 kHz` × `FFT 1024 / 2048 / 4096` × `32 / 64 / 128 / 256` buffer sizes with scoped FTZ/DAZ denormal protection.
3. Verify `>= 30-minute` continuous real-time soak with random host automation, `reset()`, and sample-rate switching.

### Stage M3.4 — VST3 Plugin Wrapper (Mono→Mono Phase 1)
1. Wrap `veludo::dsp::VeludoDspEngine` in VST3 (Steinberg VST3 SDK or JUCE thin wrapper, keeping `libveludo_dsp` 100% decoupled).
2. Support **Mono→Mono** (primary) and **Mono→Stereo** (dual-copy output) bus layouts (`docs/PLUGIN_CHANNEL_STRATEGY.md`).
3. Implement exact PDC (`getLatencySamples() == fftSize`), structural latency restart (`restartComponent(kLatencyChanged)`), lock-free ownership-safe SPSC parameter & telemetry queues (`docs/REALTIME_CONTRACT.md`), and block-edge/sub-block host automation (`sampleOffset`).
4. Validate in Steinberg `vst3validator` + Reaper / Logic / Ableton Live / Cubase host matrix.

### Stage M3.5 — Human Perceptual Sign-Off & Product Sound Freeze
1. Complete `>= 10` blinded human listening trials on a diverse real vocal corpus using the hardened M2.4 Blind Listening Lab (`veludo-m24-blind-listening-v3`).
2. Lock final product defaults, UI parameter grouping (*Smooth* vs *Selective*), and release `v1.0-product-sound-freeze`.
