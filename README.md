# VELUDO — Spectral Vocal Expression Lab (M1.1)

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
npm run lint

# Run all automated tests (M1 acceptance, M1.1 hardening, clean transparency, golden fixtures)
npm test

# Run dedicated Offline DSP + Streaming 128-sample Quantum benchmark suite
npm run benchmark

# Regenerate versioned C++-portable golden fixtures under fixtures/golden/
npm run generate:fixtures

# Production build (bundles AudioWorklet as standalone module)
npm run build
```

## Architecture Overview

- `src/dsp/` — Pure TypeScript DSP core (zero React, DOM, or Web Audio dependencies; portable to C++).
  - `core/`: Radix-2 FFT, WOLA STFT, Kaiser/Hann windows, ring buffer, fixed delay line.
  - `analysis/`: Multi-cue YIN + spectral `PitchDetector`, circular-buffer `PitchTracker`, `SpectralPeakDetector`, `HarmonicClassifier`, `VoicingDetector`, `RoughnessEstimator`, `TransientDetector`, `ValidationMetrics`.
  - `processing/`: `HarmonicRenderer` (Mode A), `SpectralMask` (Mode B), `ResidualPreserver`, `AdaptiveController`, `SweetnessProcessor`.
  - `engine/`: `VeludoEngine`, `Parameters`, `Diagnostics`.
  - `signals/`: Deterministic seeded PRNG `SignalLabGenerator` (20 test scenarios).
- `src/audio/` — Web Audio `AudioEngine`, `VeludoWorklet` (with double-buffered transferable telemetry pool), `OfflineRenderer`, `WavExporter` (16/24/32-bit).
- `src/ui/` — Hardware-inspired DSP workbench, real-time Canvas visualizations, and Signal Lab bench.
- `fixtures/golden/` — 8 versioned binary+JSON golden fixtures with SHA-256 digests for future C++/WASM parity.

## Known Limitations (M1.1)

- **FFT 4096 real-time deadline:** Under Web Audio's 128-sample render quantum (`2.667 ms` budget @ 48 kHz), FFT 4096 executes ~4.1 ms per hop (every 8th quantum) due to `O(N·L)` time-domain YIN pitch detection (`~72%` of frame time). FFT 1024 and FFT 2048 are recommended for real-time use; FFT 4096 is suitable for offline rendering until M2 introduces FFT-accelerated YIN.
- **JavaScript AudioWorklet contract:** While `src/dsp/` performs zero heap allocations per frame and `VeludoWorklet` uses a transferable return pool for telemetry, JavaScript/V8 does not provide native C++ hard real-time guarantees. See `docs/REALTIME_CONTRACT.md`.
- **Structural parameter lock:** `FFT Size` and `Window` can only be changed while transport is stopped to prevent mid-stream buffer reallocations and clicks.

## Documentation

- [`docs/ARCHITECTURE.md`](docs/ARCHITECTURE.md)
- [`docs/DSP_REFERENCE.md`](docs/DSP_REFERENCE.md)
- [`docs/REALTIME_CONTRACT.md`](docs/REALTIME_CONTRACT.md)
- [`docs/GOLDEN_FIXTURES.md`](docs/GOLDEN_FIXTURES.md)
- [`docs/VALIDATION.md`](docs/VALIDATION.md)
- [`docs/M1_1_RESULTS.md`](docs/M1_1_RESULTS.md)
- [`docs/ROADMAP.md`](docs/ROADMAP.md)
