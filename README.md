# VELUDO — Spectral Vocal Expression Lab (M2.1)

VELUDO is an experimental, 100% local digital signal processing (DSP) workbench for analyzing and transforming vocal roughness, texture, and sub-harmonic content in singing voices and monophonic signals. Implemented in strict TypeScript with real-time Web Audio (`AudioWorklet`) processing, it serves as the validated algorithmic foundation for a future native C++ / VST3 port.

## Scientific References

- **Fabig, L.; Janer, J. (2004).** *Transforming Singing Voice Expression – The Sweetness Effect.* Proc. 7th Int. Conf. on Digital Audio Effects (DAFx-04), Naples, Italy.
- **Loscos, A.; Bonada, J. (2004).** *Emulating Rough and Growl Voice in Spectral Domain.* Proc. 7th Int. Conf. on Digital Audio Effects (DAFx-04), Naples, Italy (planned expansion reference).

## Implemented DSP Algorithms

- **Mode A — Reference (Fabig & Janer inspired):** Harmonic peak rendering via Kaiser-Bessel/Hann window spectrum convolution and complex spectral interpolation between original and sinusoidal harmonic spectra, with diffuse residual preservation.
- **Mode B — Adaptive Spectral Mask:** Smooth phase-preserving frequency-domain attenuation mask (`Y[k] = X[k] · G[k]`) with flat-top cosine harmonic protection domes, diffuse noise-floor preservation, and spectral/temporal smoothing.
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

# Run all 38 automated tests (M1 acceptance, M1.1 hardening, golden fixtures, M2.1 YIN-FFT, noise floor & 4-way backend matrix)
npm test

# Run quick (~10s) or full (44.1/48/96 kHz + JSON export) DSP & streaming benchmark suite
npm run benchmark:quick
npm run benchmark:full

# Run real Headless Chromium AudioWorklet smoke test (Stage 1 Offline + Stage 2 real AudioContext)
npm run build && npm run smoke:worklet

# Production build (bundles AudioWorklet as standalone module)
npm run build
```

## Architecture Overview

- `src/dsp/` — Pure TypeScript DSP core (zero React, DOM, or Web Audio dependencies; portable to C++).
  - `core/`: Radix-2 FFT, WOLA STFT, Kaiser/Hann windows, ring buffer, fixed delay line.
  - `analysis/`: Multi-cue YIN + spectral `PitchDetector` (selectable `reference` / FFT-accelerated `optimized` YIN backends), circular-buffer `PitchTracker`, `SpectralPeakDetector` (selectable `reference` / sliding-window `optimized` noise-floor backends), `HarmonicClassifier`, `VoicingDetector`, `RoughnessEstimator`, `TransientDetector`, `ValidationMetrics`.
  - `processing/`: `HarmonicRenderer` (Mode A), `SpectralMask` (Mode B), `ResidualPreserver`, `AdaptiveController`, `SweetnessProcessor`.
  - `engine/`: `VeludoEngine`, `Parameters`, `Diagnostics`, `telemetrySchema.json` / `TelemetryProtocol`.
  - `signals/`: Deterministic seeded PRNG `SignalLabGenerator` (20 test scenarios).
- `src/audio/` — Web Audio `AudioEngine`, `VeludoWorklet` (with double-buffered transferable telemetry pool), `OfflineRenderer`, `WavExporter` (16/24/32-bit).
- `src/ui/` — Hardware-inspired DSP workbench, real-time Canvas visualizations, and Signal Lab bench.
- `fixtures/golden/` — 8 frozen versioned binary+JSON M1.1 golden fixtures with SHA-256 digests (`0.00e+0` RMS diff across all M2.1 backends).

## Known Limitations (M2.1)

- **FFT 4096 real-time profile:** M2.1 reduced FFT 4096 Mode B mean frame time at 48 kHz from `5.215 ms` to `0.787 ms` (`6.63×` speedup; `0/750` 128-sample deadline exceedances in `scalar`/`off` telemetry, `1/750` in `full` telemetry). FFT 4096 is now viable for soft real-time low-bass analysis at 44.1/48 kHz (`85.3 ms` latency), while **FFT 2048 remains the recommended real-time default** (`42.7 ms` latency, `0%` exceedances across 44.1/48/96 kHz). At 96 kHz or 64-sample buffers, FFT 4096 remains best suited for offline rendering until the C++20 port.
- **JavaScript AudioWorklet contract & Chromium clock restriction:** While `src/dsp/` performs zero heap allocations per frame and `VeludoWorklet` uses a transferable return pool for telemetry, JavaScript/V8 does not provide native C++ hard real-time guarantees, and Chromium omits `performance.now` inside `AudioWorkletGlobalScope` (honestly displayed as `Clock N/A`). See `docs/REALTIME_CONTRACT.md`.
- **Structural parameter lock:** `FFT Size`, `Window`, `Pitch (YIN)` backend, and `Noise Floor` backend can only be changed while transport is stopped to prevent mid-stream buffer reallocations and clicks.

## Documentation

- [`docs/ARCHITECTURE.md`](docs/ARCHITECTURE.md)
- [`docs/DSP_REFERENCE.md`](docs/DSP_REFERENCE.md)
- [`docs/YIN_FFT_DERIVATION.md`](docs/YIN_FFT_DERIVATION.md)
- [`docs/NOISE_FLOOR_OPTIMIZATION.md`](docs/NOISE_FLOOR_OPTIMIZATION.md)
- [`docs/REALTIME_CONTRACT.md`](docs/REALTIME_CONTRACT.md)
- [`docs/GOLDEN_FIXTURES.md`](docs/GOLDEN_FIXTURES.md)
- [`docs/VALIDATION.md`](docs/VALIDATION.md)
- [`docs/M1_1_RESULTS.md`](docs/M1_1_RESULTS.md)
- [`docs/M2_1_RESULTS.md`](docs/M2_1_RESULTS.md)
- [`docs/ROADMAP.md`](docs/ROADMAP.md)
