# VELUDO — Real-Time Execution Contract (M1.1)

This document defines the real-time audio safety contract for `src/dsp/` and `src/audio/VeludoWorklet.ts`, summarizes the static hot-path allocation audit, and honestly states the boundaries of JavaScript / Web Audio `AudioWorklet` execution relative to native C++.

---

## 1. Honest Scope of Real-Time Guarantees in JavaScript

- **What VELUDO M1.1 guarantees:**
  - The entire pure-TypeScript DSP core (`src/dsp/`) performs **zero heap allocations** inside `VeludoEngine.processBlock()` and `SweetnessProcessor.processFrame()` during steady-state streaming (verified by static audit across all core, analysis, and processing modules).
  - `VeludoWorklet` pre-allocates a 2-slot transferable `ArrayBuffer` pool for diagnostics and drops stale visual frames if the main thread has not yet returned a buffer, eliminating per-frame `Float32Array` allocations.
  - Structural parameters (`fftSize`, `windowType`) are locked while transport/microphone streaming is active (`structuralLock = true`), preventing mid-stream buffer reallocation or latency glitches.
- **What JavaScript / AudioWorklet CANNOT guarantee:**
  - Unlike a native C++ VST3/AU audio callback with lock-free OS-scheduled real-time threads, V8 inside an `AudioWorkletGlobalScope` remains subject to JIT compilation/deoptimization pauses, browser IPC message envelope allocations (`postMessage`), and host garbage collection.
  - Therefore, VELUDO's Web Audio build is **soft real-time / allocation-minimized**, NOT hard real-time. True hard real-time determinism requires the planned C++20 native port (M2/M3).

---

## 2. Static Hot-Path Allocation Audit

Audited call graph for `VeludoWorklet.process()` -> `VeludoEngine.processBlock()` -> `STFT.processBlock()` -> `SweetnessProcessor.processFrame()`:

| Module / Function | Hot-Path Heap Allocations | Status & Rationale |
|---|---|---|
| `STFT.processBlock()` | **0** | Uses pre-allocated `inputHopBuf`, `outputHopBuf`, `fftRe`, `fftIm`, `timeFrame`, `OverlapAdd`. |
| `FFT.forwardReal()` / `inverseReal()` | **0** | Uses pre-allocated `twiddleRe/Im`, `bitRev`, `bufRe/Im`. |
| `SpectralPeakDetector.analyze()` | **0** | Struct-of-Arrays (`MAX_SPECTRAL_PEAKS = 256`), pre-allocated `mag`, `magDb`, `noiseFloor`, `sortScratch`. |
| `PitchDetector.detect()` | **0** | Pre-allocated `diff`, `cmndf` (sized to `maxBufferLag + 2`), `rawMinFreq/Val`, candidate arrays; M1.1 replaced `evaluateSpectralHarmonics()` return object with scalar fields (`evalHarmonicScore`, `evalSubHarmonicPenalty`, `evalOctaveUpPenalty`). |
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
   - `telemetryMode === 'scalar'`: transfers only `scalarsBuffer` (23 `Float64` values = 184 bytes).
   - `telemetryMode === 'full'`: transfers `scalarsBuffer` + single packed `spectralBuffer` containing `originalMagDb`, `processedMagDb`, `deltaMagDb`, `spectralMask`, and peak tables.
3. **Stale-Frame Dropping:** If the main thread has not returned a pooled buffer (`availableCount === 0`), the worklet silently skips emission rather than allocating a new buffer.
4. **Main-Thread Return Handshake:** `AudioEngine.ts` unpacks the transferred buffers into its local ring buffers, computes `freqToMusicalNote(f0)` on the main thread, and immediately posts `{ type: 'returnBuffers', scalarsBuffer, spectralBuffer }` transferring ownership back to the worklet.
5. **Audio Invariance Guarantee:** Verified bit-identical Float32 output across `'full'`, `'scalar'`, and `'off'` in `src/tests/hardening.test.ts`.

---

## 4. Quantum Budget & FFT Size Real-Time Policy

Web Audio processes audio in fixed **128-sample render quanta** (`2.667 ms` at 48 kHz; `2.902 ms` at 44.1 kHz). Because `STFT` executes an entire analysis/synthesis frame synchronously on every hop boundary (`N/4` samples):

| FFT Size | Hop Size | Hop Cadence (128-q) | Measured Mean Hop Time (Node/V8) | Real-Time Suitability (48 kHz) |
|---:|---:|---|---:|---|
| `1024` | `256` | Every 2nd quantum | `0.51–0.54 ms` | **Recommended for low-latency live monitoring** (21.3 ms latency). Low bass clamped at ~75.7 Hz. |
| `2048` | `512` | Every 4th quantum | `1.54–1.55 ms` | **Recommended default** (42.7 ms latency). Fits inside 2.667 ms quantum budget (P99 ~2.2 ms). |
| `4096` | `1024` | Every 8th quantum | `4.09–4.22 ms` | **Exceeds single 128-sample quantum deadline (2.667 ms) on every hop.** Suitable for offline WAV rendering and low-bass analysis; live real-time support deferred to M2 (FFT-accelerated YIN). |

---

## 5. Structural Reconfiguration Policy

Per M1.1 Section 9, **conservative structural locking** is enforced:
- While playback or live microphone monitoring is active (`AudioEngine.isTransportActive === true`), `VeludoEngine.setStructuralLock(true)` prevents changes to `fftSize` and `windowType`.
- Continuous parameters (`amount`, `adaptive`, `sensitivity`, `residualPreserve`, `transientPreserve`, `algorithm`, `mix`, `outputGainDb`, `bypass`, `deltaListen`, `levelMatch`, `bandLowHz`, `bandHighHz`, `minPitchHz`, `maxPitchHz`) remain freely adjustable in real time with zero reallocations.
- Stopping transport unlocks structural parameters, allowing `fftSize` or `windowType` changes with a clean pipeline rebuild and sample-accurate `FixedDelayLine` re-alignment.
