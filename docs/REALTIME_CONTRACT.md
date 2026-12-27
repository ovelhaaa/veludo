# VELUDO — Real-Time Execution Contract (M2.2)

This document defines the real-time audio safety contract for `src/dsp/` and `src/audio/VeludoWorklet.ts`, summarizes the static hot-path allocation audit, and honestly states the boundaries of JavaScript / Web Audio `AudioWorklet` execution relative to native C++.

---

## 1. Honest Scope of Real-Time Guarantees in JavaScript

- **What VELUDO M2.2 guarantees:**
  - The entire pure-TypeScript DSP core (`src/dsp/`), including both M2.1 optimized backends (`YinDifferenceFFT` and `NoiseFloorOptimized`) and all 7 M2.2 Mode C modules, performs **zero heap allocations** inside `VeludoEngine.processBlock()` and `SweetnessProcessor.processFrame()` during steady-state streaming.
  - `VeludoWorklet` pre-allocates a 2-slot transferable `ArrayBuffer` pool (`telemetrySchema.json` v2.2.0) for diagnostics and drops stale visual frames if the main thread has not yet returned a buffer, eliminating per-frame `Float32Array` allocations.
  - Structural parameters (`fftSize`, `windowType`, `pitchBackend`, `noiseFloorBackend`) are locked while transport/microphone streaming is active (`structuralLock = true`), preventing mid-stream buffer reallocation or latency glitches.
- **What JavaScript / AudioWorklet CANNOT guarantee:**
  - Unlike a native C++ VST3/AU audio callback with lock-free OS-scheduled real-time threads, V8 inside an `AudioWorkletGlobalScope` remains subject to JIT compilation/deoptimization pauses, browser IPC message envelope allocations (`postMessage`), and host garbage collection.
  - Furthermore, real Headless Chromium verification confirmed that Chromium does **not** expose `performance.now` inside `AudioWorkletGlobalScope`. Since M2.2, `VeludoEngine` and `VeludoWorklet` report an explicit `TimingSource = 'high-res' | 'low-res' | 'unavailable'` and **never** fall back to wall-clock `Date.now()` (`timingSource: 'unavailable'` renders honestly as `Clock N/A` in `DiagnosticsBar`).
  - Therefore, VELUDO's Web Audio build is **soft real-time / allocation-minimized**, NOT hard real-time, and Node/V8 benchmark timings must never be equated with hardware audio dropouts. True hard real-time determinism requires the planned C++20 native port (M2.4).

---

## 2. Static Hot-Path Allocation Audit

Audited call graph for `VeludoWorklet.process()` -> `VeludoEngine.processBlock()` -> `STFT.processBlock()` -> `SweetnessProcessor.processFrame()`:

| Module / Function | Hot-Path Heap Allocations | Status & Rationale |
|---|---|---|
| `STFT.processBlock()` | **0** | Uses pre-allocated `inputHopBuf`, `outputHopBuf`, `fftRe`, `fftIm`, `timeFrame`, `OverlapAdd`. |
| `FFT.forwardReal()` / `inverseReal()` | **0** | Uses pre-allocated `twiddleRe/Im`, `bitRev`, `bufRe/Im`. |
| `SpectralPeakDetector.analyze()` (`NoiseFloorReference` / `NoiseFloorOptimized`) | **0** | Struct-of-Arrays (`MAX_SPECTRAL_PEAKS = 256`), pre-allocated `mag`, `magDb`, `noiseFloor`, `peakCurvatureDb`, `peakMinSideDropDb`, `sortScratch` / `sorted` sliding buffer. |
| `PitchDetector.detect()` (`YinDifferenceReference` / `YinDifferenceFFT`) | **0** | Pre-allocated `diff`, `cmndf` (`maxBufferLag + 2`), `prefixEnergy`, `workRe/Im`, `FFT(M)`, candidate arrays, and scalar harmonic evaluation fields. |
| `PitchTracker.update()` | **0** | Pre-allocated `historyF0` (`Float64Array(8)`), scalar fields only. |
| `VoicingDetector.analyze()` | **0** | Scalar arithmetic only. |
| `HarmonicClassifier.classify()` | **0** | Pre-allocated `peakClass`, `peakHarmonicOrder`, `regionHarmonicPeakIdx`. |
| `RoughnessEstimator.estimate()` | **0** | Scalar arithmetic only. |
| `TransientDetector.detect()` | **0** | Pre-allocated `prevLogMag`. |
| `AdaptiveController.update()` | **0** | Scalar smoothers only. |
| `SubHarmonicLattice.analyze()` (Mode C) | **0** | Pre-allocated per-peak TypedArrays (`MAX_SPECTRAL_PEAKS = 256`) and fixed lattice scratch buffers. |
| `PeakTrajectoryTracker.update()` (Mode C) | **0** | Fixed Struct-of-Arrays (`MAX_TRAJECTORIES = 64`), zero-lookahead matching with pre-allocated index tables. |
| `VibratoProtection.update()` (Mode C) | **0** | Fixed circular F0 history (`Float64Array(20)`) and scalar depth/rate/slew state. |
| `RoughnessEvidence.evaluate()` (Mode C) | **0** | Pre-allocated per-peak evidence arrays (`evLattice`, `evTonal`, `evPersistence`, `evHarmonicSep`, `evModDiscrim`, `evCombined`, `approved`). |
| `LocalAttenuationKernel.apply()` (Mode C) | **0** | Operates in-place on pre-allocated `rawMask` (`Float32Array(numBins)`). |
| `MaskTemporalSmoother.smooth()` (Mode C) | **0** | Operates in-place on pre-allocated `mask` (`Float32Array(numBins)`). |
| `SelectiveSpectralMask.compute()` (Mode C) | **0** | Pre-allocated `rawMask`, `mask`, `harmShield`; skipped completely (`0.000 ms`) in Mode A/B. |
| `HarmonicRenderer.render()` (Mode A) | **0** | Pre-allocated `harmRe`, `harmIm`, `WindowSpectrumLUT`. |
| `ResidualPreserver.apply()` | **0** | Pre-allocated `diffuseRatio`. |
| `SpectralMask.compute()` (Mode B) | **0** | Pre-allocated `mask`, `harmProtection`, `rawMask`, `specSmoothed`. |
| `SweetnessProcessor.processFrame()` | **0** | Pre-allocated `origRe`, `origIm`, `appliedGainView`. M1.1 removed `freqToMusicalNote()` string/object allocation from hot path. |
| `VeludoEngine.processBlock()` | **0** (for `numSamples <= 4096`) | Pre-allocated `wetBuffer = Float32Array(4096)`, `FixedDelayLine`, `boundFrameCallback` (created once in constructor). |
| `VeludoWorklet.process()` (Audio) | **0** | Copies Web Audio `inputs[0][0]` into pre-allocated `inputScratch(128)` / `outputScratch(128)`. |
| `VeludoWorklet.emitDiagnostics()` (IPC) | **Unavoidable small JS message envelope** | Data payloads (`scalarsBuffer`, `spectralBuffer`) are zero-allocation recycled `ArrayBuffer`s from a 2-slot pool; only the outer `{ type, ... }` descriptor object and 1–2 element transfer list array required by `MessagePort.postMessage()` are created at <= 30 Hz (and 0 allocations when `telemetryMode === 'off'`). |

---

## 3. Double-Buffered Transferable Telemetry Protocol

To keep visual diagnostics decoupled from audio rendering:

1. **Worklet Pool Initialization:** `VeludoWorklet` owns 2 reusable `Float64Array` scalar buffers and 2 reusable packed `Float32Array` spectral buffers (re-initialized only on `rebuildPool` when `numBins` changes while stopped).
2. **Throttled Emission:** `emitDiagnostics()` runs at most at `telemetryHz` (default `30 Hz`, configurable `1–60 Hz`).
   - `telemetryMode === 'off'`: skips emission completely (0 IPC messages, 0 diagnostics copy).
   - `telemetryMode === 'scalar'`: transfers only `scalarBuffer` (45 `Float64` values = 360 bytes, schema v2.2.0 in `telemetrySchema.json`, including Mode C summary diagnostics and encoded `timingSource`).
   - `telemetryMode === 'full'`: transfers `scalarBuffer` + single packed `spectralBuffer` (`9060` `Float32` slots max at FFT 4096) containing `originalMagDb`, `processedMagDb`, `deltaMagDb`, `spectralMask`, peak tables, and Mode C per-peak evidence/approval arrays.
   - `VeludoWorklet.process()` measures total quantum time across both DSP and `emitPooledDiagnostics()` strictly when a monotonic high-resolution clock (`performance.now`) is present (`timingSource: 'high-res'`), never falling back to `Date.now()`.
3. **Stale-Frame Dropping:** If the main thread has not returned a pooled buffer (`availableCount === 0`), the worklet silently skips emission rather than allocating a new buffer, incrementing `droppedVisualFrames`.
4. **Main-Thread Return Handshake:** `AudioEngine.ts` unpacks the transferred buffers via `TELEMETRY_SCHEMA` offsets into its local ring buffers, computes `freqToMusicalNote(f0)` on the main thread, and immediately posts `{ type: 'returnBuffers', scalarBuffer, spectralBuffer }` transferring ownership back to the worklet. Explicit `{ type: 'sync', seq }` / `{ type: 'syncAck', seq }` messages synchronize parameter/telemetry verification.
5. **Audio Invariance Guarantee:** Verified bit-identical Float32 output across `'full'`, `'scalar'`, and `'off'` for Modes A, B, and C in `src/tests/hardening.test.ts`, `src/tests/backend-matrix.test.ts`, and `src/tests/mode-c.test.ts`.

---

## 4. Quantum Budget & FFT Size Real-Time Policy (M2.2 Measured, `O/O` Default)

Web Audio processes audio in fixed **128-sample render quanta** (`2.667 ms` at 48 kHz; `2.902 ms` at 44.1 kHz; `1.333 ms` at 96 kHz). Because `STFT` executes an entire analysis/synthesis frame synchronously on every hop boundary (`N/4` samples):

| FFT Size | Hop Size | Hop Cadence (128-q) | Mode B `O/O` Mean (48 kHz) | Mode C `O/O` Mean (48 kHz) | Mode C 128-q P95 (48 kHz, `scalar` / `full`) | Real-Time Suitability (M2.2) |
|---:|---:|---|---:|---:|---:|---|
| `1024` | `256` | Every 2nd quantum | `0.213 ms` | `~0.26 ms` | `< 0.70 ms` | **Recommended for low-latency live monitoring** (`21.3 ms` latency). Low bass clamped at ~75.7 Hz. |
| `2048` | `512` | Every 4th quantum | `0.417 ms` | **`0.512 ms`** (`+0.095 ms`, `15.8× RT`) | **`0.658 ms` (`0/750`)** / `0.720 ms` (`1/750`) | **Recommended default** (`42.7 ms` latency). Mode C adds `< 0.10 ms` (half the `0.20 ms` M2.2 budget); Stage 2 Chromium verified. |
| `4096` | `1024` | Every 8th quantum | `0.929 ms` | **`1.037 ms`** (`+0.108 ms`, `15.0× RT`) | `1.208 ms` (`1/750`) / **`1.325 ms` (`0/750`)** | **Viable in soft real-time at 44.1 / 48 kHz** (`85.3 ms` latency; `0%` exceedances at 256/512 block sizes; Stage 2 Chromium Mode C verified). |

---

## 5. Structural Reconfiguration Policy

Per M1.1 Section 9, M2.1 Section 11, and M2.2, **conservative structural locking** is enforced:
- While playback or live microphone monitoring is active (`AudioEngine.isTransportActive === true`), `VeludoEngine.setStructuralLock(true)` prevents changes to `fftSize`, `windowType`, `pitchBackend`, and `noiseFloorBackend`.
- Continuous parameters (`amount`, `adaptive`, `sensitivity`, `residualPreserve`, `transientPreserve`, `algorithm`, `selectivity`, `persistence`, `vibratoProtect`, `latticeConfidence`, `maxAttenuationDb`, `mix`, `outputGainDb`, `bypass`, `deltaListen`, `levelMatch`, `bandLowHz`, `bandHighHz`, `minPitchHz`, `maxPitchHz`) remain freely adjustable in real time with zero reallocations.
- Stopping transport unlocks structural parameters, allowing clean pipeline rebuilds and sample-accurate `FixedDelayLine` re-alignment.
