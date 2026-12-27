# VELUDO — Spectral Vocal Expression Lab (M2.2)

VELUDO is an experimental, 100% local digital signal processing (DSP) workbench for analyzing and transforming vocal roughness, texture, and sub-harmonic content in singing voices and monophonic signals. Implemented in strict TypeScript with real-time Web Audio (`AudioWorklet`) processing, it serves as the validated algorithmic foundation for a future native C++ / VST3 port.

## Scientific References

- **Fabig, L.; Janer, J. (2004).** *Transforming Singing Voice Expression – The Sweetness Effect.* Proc. 7th Int. Conf. on Digital Audio Effects (DAFx-04), Naples, Italy.
- **Loscos, A.; Bonada, J. (2004).** *Emulating Rough and Growl Voice in Spectral Domain.* Proc. 7th Int. Conf. on Digital Audio Effects (DAFx-04), Naples, Italy (planned expansion reference).

## Implemented DSP Algorithms

- **Mode A — Reference (Fabig & Janer inspired):** Harmonic peak rendering via Kaiser-Bessel/Hann window spectrum convolution and complex spectral interpolation between original and sinusoidal harmonic spectra, with diffuse residual preservation.
- **Mode B — Adaptive Spectral Mask (Default):** Smooth phase-preserving frequency-domain attenuation mask (`Y[k] = X[k] · G[k]`) with flat-top cosine harmonic protection domes, diffuse noise-floor preservation, and spectral/temporal smoothing.
- **Mode C — Selective Sub-Harmonic Attenuation (M2.2 Experimental):** Phase-preserving unit-neutral selective mask (`Y[k] = X[k] · G_sel[k]`) that leaves the spectrum untouched unless explicit 5-factor roughness evidence (commensurable $f_0/2$ & $f_0/3$ lattice alignment, curvature-aware tonality, zero-lookahead trajectory persistence, vibrato-protected harmonic separation, and FM/AM modulation discrimination) justifies localized raised-cosine notching.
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

# Run all 67 automated tests across 8 suites (M1 acceptance, M1.1 hardening, frozen M1.1 golden fixtures, M2.1 YIN-FFT/noise-floor/4-way matrix, M2.2 YIN DC precision & 25-test Mode C suite)
npm test

# Run quick (~10s) or full (44.1/48/96 kHz + A/B/C matched-attenuation comparison + JSON export) benchmark suite
npm run benchmark:quick
npm run benchmark:full

# Run real Headless Chromium AudioWorklet smoke test (Stage 1 Offline Mode B/C + Stage 2 real AudioContext Mode B/C @ FFT 2048 & 4096)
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
- `fixtures/golden/` — 8 frozen versioned binary+JSON M1.1 golden fixtures with SHA-256 digests (`0.00e+0` RMS diff across all M2.1/M2.2 backends; untouched in M2.2).
- `fixtures/experimental/m2_2/` — 7 deterministic experimental Mode C fixtures with SHA-256 digests (`scripts/generate-mode-c-fixtures.ts`).

## Known Limitations (M2.2)

- **Mode C experimental status & perceptual evaluation:** Objective tests confirm Mode C preserves substantially more diffuse breath/residual energy and stays far closer to unity on clean vibrato (`-46.97 dBFS` vs `-28.46 dBFS` in Mode B) and clean breathy voices (`-62.88 dBFS` vs `-45.25 dBFS`). However, Mode A achieves higher SDR on heavy roughness combined with wide 80-cent vibrato, and Mode B remains the default algorithm until controlled human listening evaluations (via `BlindListeningLab`) validate Mode C on real vocal recordings.
- **Mode C real-time profile:** At 48 kHz / FFT 2048 (`O/O`), Mode C adds **`+0.095 ms`** per frame over Mode B (`0.512 ms` vs `0.417 ms`, **`15.8× RT`**, `0/750` 128-sample exceedances in `scalar`/`off`, `1/750` in `full`), well within the `< 0.20 ms` M2.2 budget. At 48 kHz / FFT 4096, Mode C averages `1.037 ms` (`15.0× RT`, `0/750` in `full`/`off`).
- **JavaScript AudioWorklet contract & Chromium clock restriction:** While `src/dsp/` performs zero heap allocations per frame and `VeludoWorklet` uses a transferable return pool for telemetry, JavaScript/V8 does not provide native C++ hard real-time guarantees, and Chromium omits `performance.now` inside `AudioWorkletGlobalScope` (explicitly reported as `timingSource: 'unavailable'` / `Clock N/A`, never substituted with `Date.now()`). See `docs/REALTIME_CONTRACT.md`.
- **Structural parameter lock:** `FFT Size`, `Window`, `Pitch (YIN)` backend, and `Noise Floor` backend can only be changed while transport is stopped to prevent mid-stream buffer reallocations and clicks.

## Documentation

- [`docs/ARCHITECTURE.md`](docs/ARCHITECTURE.md)
- [`docs/DSP_REFERENCE.md`](docs/DSP_REFERENCE.md)
- [`docs/MODE_C_ALGORITHM.md`](docs/MODE_C_ALGORITHM.md)
- [`docs/ROUGHNESS_EVIDENCE.md`](docs/ROUGHNESS_EVIDENCE.md)
- [`docs/PERCEPTUAL_EVALUATION.md`](docs/PERCEPTUAL_EVALUATION.md)
- [`docs/YIN_FFT_DERIVATION.md`](docs/YIN_FFT_DERIVATION.md)
- [`docs/NOISE_FLOOR_OPTIMIZATION.md`](docs/NOISE_FLOOR_OPTIMIZATION.md)
- [`docs/REALTIME_CONTRACT.md`](docs/REALTIME_CONTRACT.md)
- [`docs/GOLDEN_FIXTURES.md`](docs/GOLDEN_FIXTURES.md)
- [`docs/VALIDATION.md`](docs/VALIDATION.md)
- [`docs/M1_1_RESULTS.md`](docs/M1_1_RESULTS.md)
- [`docs/M2_1_RESULTS.md`](docs/M2_1_RESULTS.md)
- [`docs/M2_2_RESULTS.md`](docs/M2_2_RESULTS.md)
- [`docs/ROADMAP.md`](docs/ROADMAP.md)
