# VELUDO — Spectral Vocal Expression Lab (M2.3)

VELUDO is an experimental, 100% local digital signal processing (DSP) workbench for analyzing and transforming vocal roughness, texture, and sub-harmonic content in singing voices and monophonic signals. Implemented in strict TypeScript with real-time Web Audio (`AudioWorklet`) processing, it serves as the validated algorithmic foundation for a future native C++ / VST3 port.

## Scientific References

- **Fabig, L.; Janer, J. (2004).** *Transforming Singing Voice Expression – The Sweetness Effect.* Proc. 7th Int. Conf. on Digital Audio Effects (DAFx-04), Naples, Italy.
- **Loscos, A.; Bonada, J. (2004).** *Emulating Rough and Growl Voice in Spectral Domain.* Proc. 7th Int. Conf. on Digital Audio Effects (DAFx-04), Naples, Italy (planned expansion reference).

## Implemented DSP Algorithms

- **Mode A — Reference (Fabig & Janer inspired):** Harmonic peak rendering via Kaiser-Bessel/Hann window spectrum convolution and complex spectral interpolation between original and sinusoidal harmonic spectra, with diffuse residual preservation.
- **Mode B — Adaptive Spectral Mask (Default):** Smooth phase-preserving frequency-domain attenuation mask (`Y[k] = X[k] · G[k]`) with flat-top cosine harmonic protection domes, diffuse noise-floor preservation, and spectral/temporal smoothing.
- **Mode C — Selective Sub-Harmonic Attenuation (M2.2 Canonical):** Phase-preserving unit-neutral selective mask (`Y[k] = X[k] · G_sel[k]`) that leaves the spectrum untouched unless explicit 5-factor roughness evidence justifies localized raised-cosine notching.
- **Mode C2 — Dynamic Harmonic Protection (M2.3 Experimental):** Opt-in refinement of Mode C adding post-smoother dynamic harmonic collision protection (`1.52 dB -> 0.04 dB` peak harmonic dip on abrupt pitch jumps), accelerated obsolete-notch release, approval hysteresis, onset/post-pause ramps, and low-register `SpectralResolvability` scaling (`resolvabilityGuard`).
- **Mode BC — Hybrid B/C Single-STFT Blend (M2.3 Experimental):** Opt-in conservative convex mask blend (`G[k] = (1 - w[k])·G_C2[k] + w[k]·G_B[k]`) engaging only on positive unexplained aperiodic roughness while keeping clean voices and structured lattices untouched.
- **Expression Adaptive Control (EAC):** Estimates musical sub-harmonic roughness (SHF or Energy ratio), weighted by excitation slope and transient protection, to adaptively modulate processing intensity.

> **Disclaimer:** Roughness and sub-harmonicity readouts are experimental musical DSP metrics, not medical or clinical voice pathology measurements.

## Requirements

- **Node.js** `>= 22.x` and **npm** `>= 10.x` (canonical package manager)
- Modern Chromium/Firefox/Safari browser with `AudioWorklet` support for real-time audio

## Quick Start

```bash
# Install dependencies (reproducible via package-lock.json)
npm ci

# Start local development server (http://localhost:3000)
npm run dev
```

## Validation, Benchmarks & Fixtures

```bash
# TypeScript strict typecheck
npm run typecheck

# Run all 79 automated tests across 9 suites (M1, M1.1, frozen golden, M2.1, M2.2 Mode C, M2.3 C2/BC/Blind Lab V2/resolvability)
npm test

# Run quick (~10s), full, or complete M2.3 suite (5-algo 3-regime, low-register matrix, 300s soak -> benchmarks/m2_3_results.json)
npm run benchmark:quick
npm run benchmark:m23

# Run real Headless Chromium AudioWorklet smoke test (Stage 1 Offline Mode B/C/C2/BC + Stage 2 real AudioContext)
npm run build && npm run smoke:worklet

# Production build (bundles AudioWorklet as standalone module)
npm run build
```

## Architecture Overview

- `src/dsp/` — Pure TypeScript DSP core (zero React, DOM, or Web Audio dependencies; portable to C++).
  - `core/`: Radix-2 FFT, WOLA STFT, Kaiser/Hann windows, ring buffer, fixed delay line.
  - `analysis/`: Multi-cue YIN + spectral `PitchDetector` (selectable `reference` / DC-hardened FFT-accelerated `optimized` YIN backends), circular-buffer `PitchTracker`, `SpectralPeakDetector` (selectable `reference` / sliding-window `optimized` noise-floor backends + telemetry-invariant peak curvature), `HarmonicClassifier`, `VoicingDetector`, `RoughnessEstimator`, `TransientDetector`, `ValidationMetrics`, and M2.2 `roughness/` (`SubHarmonicLattice`, `PeakTrajectoryTracker`, `VibratoProtection`, `RoughnessEvidence`).
  - `processing/`: `HarmonicRenderer` (Mode A), `SpectralMask` (Mode B), `selective/` (`LocalAttenuationKernel`, `MaskTemporalSmoother`, `SelectiveSpectralMask` for Mode C), `ResidualPreserver`, `AdaptiveController`, `SweetnessProcessor`.
  - `engine/`: `VeludoEngine`, `Parameters`, `Diagnostics`, `telemetrySchema.json` (v2.2.0) / `TelemetryProtocol`.
  - `signals/`: Deterministic seeded PRNG `SignalLabGenerator` (26 test presets + multi-stem composite synthesis for matched-attenuation evaluation).
- `src/audio/` — Web Audio `AudioEngine`, `VeludoWorklet` (with double-buffered transferable telemetry pool and explicit `TimingSource` reporting), `OfflineRenderer`, `WavExporter` (16/24/32-bit).
- `src/ui/` — Hardware-inspired DSP workbench, real-time Canvas visualizations (including Mode C evidence overlay), Signal Lab bench, and `BlindListeningLab` for blinded A/B/C human evaluation.
- `fixtures/golden/` — 8 frozen versioned binary+JSON M1.1 golden fixtures with SHA-256 digests (`0.00e+0` RMS diff; untouched across M2.1–M2.3).
- `fixtures/experimental/m2_2/` — 7 historical deterministic M2.2 Mode C fixtures (untouched in M2.3).
- `fixtures/experimental/m2_3/` — 8 deterministic experimental M2.3 Mode C2 & Hybrid BC fixtures (`npm run generate:m23-fixtures`).

## Known Limitations & Freeze Status (M2.3)

- **Human perceptual validation still required before DSP Freeze:** Mode B remains the default algorithm. While Mode C2 objectively cuts abrupt pitch-jump harmonic dip by **38×** (`1.52 dB -> 0.04 dB`), improves clean vibrato transparency (`-51.16 dBFS`), and stays within `+0.090 ms/frame` of Mode C (`14.4× RT` @ 48 kHz / FFT 2048, 300s soak PASS with `0` NaN), **no human listening scores are fabricated or present in this repository**. Real human blind listening sessions via **Blind Listening Lab V2** (`docs/PERCEPTUAL_VALIDATION_V2.md`, `docs/REAL_VOCAL_CORPUS.md`) are required before declaring final DSP freeze and beginning C++20/VST3 porting.
- **Low-register physics (`< 130 Hz`):** At 48 kHz / FFT 2048, `f0/3` spacing falls below main-lobe separation below ~130 Hz. VELUDO exposes `SpectralResolvability` (`lowResolutionWarning` + `resolvabilityGuard`) without auto-switching FFT; users processing bass voices should explicitly select **FFT 4096** (`docs/LOW_REGISTER_LIMITATIONS.md`).
- **JavaScript AudioWorklet contract:** `src/dsp/` performs zero hot-path allocations (audited in `docs/CPP_PORTABILITY_SPEC.md` and `docs/REALTIME_CONTRACT.md`), but V8/AudioWorklet remains soft real-time and Chromium omits `performance.now` inside `AudioWorkletGlobalScope` (`Clock N/A`).

## Documentation

- [`docs/M2_3_RESULTS.md`](docs/M2_3_RESULTS.md) · [`docs/DSP_FREEZE_CRITERIA.md`](docs/DSP_FREEZE_CRITERIA.md) · [`docs/CPP_PORTABILITY_SPEC.md`](docs/CPP_PORTABILITY_SPEC.md)
- [`docs/PERCEPTUAL_VALIDATION_V2.md`](docs/PERCEPTUAL_VALIDATION_V2.md) · [`docs/REAL_VOCAL_CORPUS.md`](docs/REAL_VOCAL_CORPUS.md)
- [`docs/DYNAMIC_HARMONIC_PROTECTION.md`](docs/DYNAMIC_HARMONIC_PROTECTION.md) · [`docs/LOW_REGISTER_LIMITATIONS.md`](docs/LOW_REGISTER_LIMITATIONS.md) · [`docs/HYBRID_BC_EVALUATION.md`](docs/HYBRID_BC_EVALUATION.md)
- [`docs/ARCHITECTURE.md`](docs/ARCHITECTURE.md) · [`docs/DSP_REFERENCE.md`](docs/DSP_REFERENCE.md) · [`docs/VALIDATION.md`](docs/VALIDATION.md) · [`docs/REALTIME_CONTRACT.md`](docs/REALTIME_CONTRACT.md)
- [`docs/MODE_C_ALGORITHM.md`](docs/MODE_C_ALGORITHM.md) · [`docs/ROUGHNESS_EVIDENCE.md`](docs/ROUGHNESS_EVIDENCE.md) · [`docs/PERCEPTUAL_EVALUATION.md`](docs/PERCEPTUAL_EVALUATION.md)
- [`docs/YIN_FFT_DERIVATION.md`](docs/YIN_FFT_DERIVATION.md) · [`docs/NOISE_FLOOR_OPTIMIZATION.md`](docs/NOISE_FLOOR_OPTIMIZATION.md) · [`docs/GOLDEN_FIXTURES.md`](docs/GOLDEN_FIXTURES.md)
- [`docs/M1_1_RESULTS.md`](docs/M1_1_RESULTS.md) · [`docs/M2_1_RESULTS.md`](docs/M2_1_RESULTS.md) · [`docs/M2_2_RESULTS.md`](docs/M2_2_RESULTS.md) · [`docs/ROADMAP.md`](docs/ROADMAP.md)
