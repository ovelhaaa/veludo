# VELUDO — Real-Time Execution Contract (M2.1)

This document defines the real-time audio safety contract for `src/dsp/` and `src/audio/VeludoWorklet.ts`, summarizes the static hot-path allocation audit, and honestly states the boundaries of JavaScript / Web Audio `AudioWorklet` execution relative to native C++.

---

## 1. Honest Scope of Real-Time Guarantees in JavaScript

- **What VELUDO M2.1 guarantees:**
  - The entire pure-TypeScript DSP core (`src/dsp/`), including both M2.1 optimized backends (`YinDifferenceFFT` and `NoiseFloorOptimized`), performs **zero heap allocations** inside `VeludoEngine.processBlock()` and `SweetnessProcessor.processFrame()` during steady-state streaming.
  - `VeludoWorklet` pre-allocates a 2-slot transferable `ArrayBuffer` pool (`telemetrySchema.json`) for diagnostics and drops stale visual frames if the main thread has not yet returned a buffer, eliminating per-frame `Float32Array` allocations.
  - Structural parameters (`fftSize`, `windowType`, `pitchBackend`, `noiseFloorBackend`) are locked while transport/microphone streaming is active (`structuralLock = true`), preventing mid-stream buffer reallocation or latency glitches.
- **What JavaScript / AudioWorklet CANNOT guarantee:**
  - Unlike a native C++ VST3/AU audio callback with lock-free OS-scheduled real-time threads, V8 inside an `AudioWorkletGlobalScope` remains subject to JIT compilation/deoptimization pauses, browser IPC message envelope allocations (`postMessage`), and host garbage collection.
  - Furthermore, real Headless Chromium verification in M2.1 confirmed that Chromium does **not** expose `performance.now` inside `AudioWorkletGlobalScope`. `VeludoWorklet` explicitly reports `timingAvailable: false` (rendered as `Clock N/A` in `DiagnosticsBar`) rather than faking `0.00 ms`.
  - Therefore, VELUDO's Web Audio build is **soft real-time / allocation-minimized**, NOT hard real-time. True hard real-time determinism requires the planned C++20 native port (M2.4).

---

## 2. Static Hot-Path Allocation Audit

Audited call graph for `VeludoWorklet.process()` -> `VeludoEngine.processBlock()` -> `STFT.processBlock()` -> `SweetnessProcessor.processFrame()`:

| Module / Function | Hot-Path Heap Allocations | Status & Rationale |
|---|---|---|
| `STFT.processBlock()` | **0** | Uses pre-allocated `inputHopBuf`, `outputHopBuf`, `fftRe`, `fftIm`, `timeFrame`, `OverlapAdd`. |
| `FFT.forwardReal()` / `inverseReal()` | **0** | Uses pre-allocated `twiddleRe/Im`, `bitRev`, `bufRe/Im`. |
| `SpectralPeakDetector.analyze()` (`NoiseFloorReference` / `NoiseFloorOptimized`) | **0** | Struct-of-Arrays (`MAX_SPECTRAL_PEAKS = 256`), pre-allocated `mag`, `magDb`, `noiseFloor`, `sortScratch` / `sorted` sliding buffer. |
| `PitchDetector.detect()` (`YinDifferenceReference` / `YinDifferenceFFT`) | **0** | Pre-allocated `diff`, `cmndf` (`maxBufferLag + 2`), `prefixEnergy`, `workRe/Im`, `FFT(M)`, candidate arrays, and scalar harmonic evaluation fields. |
| `PitchTracker.update()` | **0** | Pre-allocated `historyF0` (`Float64Array(8)`), scalar fields only. |
| `VoicingDetector.analyze()` | **0** | Scalar arithmetic only. |
| `HarmonicClassifier.classify()` | **0** | Pre-allocated `peakClass`, `peakHarmonicOrder`, `regionHarmonicPeakIdx`. |
| `RoughnessEstimator.estimate()` | **0** | Scalar arithmetic only. |
| `TransientDetector.detect()` | **0** | Pre-allocated `prevLogMag`. |
| `AdaptiveController.update()` | **0** | Scalar smoothers only. |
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
   - `telemetryMode === 'scalar'`: transfers only `scalarBuffer` (31 `Float64` values = 248 bytes, schema-defined in `telemetrySchema.json`).
   - `telemetryMode === 'full'`: transfers `scalarBuffer` + single packed `spectralBuffer` containing `originalMagDb`, `processedMagDb`, `deltaMagDb`, `spectralMask`, and peak tables.
   - `VeludoWorklet.process()` measures total quantum time across both DSP and `emitPooledDiagnostics()` whenever a monotonic clock is available, reporting `quantumDspMs`, `quantumTelemetryMs`, `quantumLastMs`, `quantumMaxMs`, and `timingAvailable`.
3. **Stale-Frame Dropping:** If the main thread has not returned a pooled buffer (`availableCount === 0`), the worklet silently skips emission rather than allocating a new buffer, incrementing `droppedVisualFrames`.
4. **Main-Thread Return Handshake:** `AudioEngine.ts` unpacks the transferred buffers via `TELEMETRY_SCHEMA` offsets into its local ring buffers, computes `freqToMusicalNote(f0)` on the main thread, and immediately posts `{ type: 'returnBuffers', scalarBuffer, spectralBuffer }` transferring ownership back to the worklet. Explicit `{ type: 'sync', seq }` / `{ type: 'syncAck', seq }` messages synchronize parameter/telemetry verification.
5. **Audio Invariance Guarantee:** Verified bit-identical Float32 output across `'full'`, `'scalar'`, and `'off'` in `src/tests/hardening.test.ts` and `src/tests/backend-matrix.test.ts`.

---

## 4. Quantum Budget & FFT Size Real-Time Policy (M2.1 Measured, `O/O` Default)

Web Audio processes audio in fixed **128-sample render quanta** (`2.667 ms` at 48 kHz; `2.902 ms` at 44.1 kHz; `1.333 ms` at 96 kHz). Because `STFT` executes an entire analysis/synthesis frame synchronously on every hop boundary (`N/4` samples):

| FFT Size | Hop Size | Hop Cadence (128-q) | M1.1 `R/R` Mean (48 kHz) | M2.1 `O/O` Mean (48 kHz) | 128-q Hop P95 (`O/O`, 48k) | Real-Time Suitability (M2.1) |
|---:|---:|---|---:|---:|---:|---|
| `1024` | `256` | Every 2nd quantum | `0.565 ms` | **`0.213 ms`** | `0.616 ms` | **Recommended for low-latency live monitoring** (`21.3 ms` latency). Low bass clamped at ~75.7 Hz. |
| `2048` | `512` | Every 4th quantum | `2.009 ms` | **`0.416 ms`** | `0.792 ms` | **Recommended default** (`42.7 ms` latency). `0%` exceedances across 44.1 / 48 / 96 kHz. |
| `4096` | `1024` | Every 8th quantum | `5.215 ms` | **`0.787 ms`** | `1.278–1.315 ms` | **Viable in soft real-time at 44.1 / 48 kHz** (`85.3 ms` latency; `0%` exceedances in `scalar`/`off`, `0.13%` single V8 spike in `full`; Stage 2 Chromium streaming verified). Not recommended for 96 kHz 128-q or 48 kHz 64-q in JS. |

---

## 5. Structural Reconfiguration Policy

Per M1.1 Section 9 and M2.1 Section 11, **conservative structural locking** is enforced:
- While playback or live microphone monitoring is active (`AudioEngine.isTransportActive === true`), `VeludoEngine.setStructuralLock(true)` prevents changes to `fftSize`, `windowType`, `pitchBackend`, and `noiseFloorBackend`.
- Continuous parameters (`amount`, `adaptive`, `sensitivity`, `residualPreserve`, `transientPreserve`, `algorithm`, `mix`, `outputGainDb`, `bypass`, `deltaListen`, `levelMatch`, `bandLowHz`, `bandHighHz`, `minPitchHz`, `maxPitchHz`) remain freely adjustable in real time with zero reallocations.
- Stopping transport unlocks structural parameters, allowing clean pipeline rebuilds and sample-accurate `FixedDelayLine` re-alignment.
