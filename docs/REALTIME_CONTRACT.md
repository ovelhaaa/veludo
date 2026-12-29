# VELUDO — Real-Time Execution Contract (M2.4)

This document defines the real-time audio safety contract for `src/dsp/` and `src/audio/VeludoWorklet.ts`, summarizes the static hot-path allocation audit, states the boundaries of JavaScript / Web Audio `AudioWorklet` execution, and establishes the binding **C++20 Hard Real-Time Contract** for M3.

---

## 1. Honest Scope of Real-Time Guarantees in JavaScript

- **What VELUDO M2.4 guarantees:**
  - The entire pure-TypeScript DSP core (`src/dsp/`), including both M2.1 optimized backends (`YinDifferenceFFT`, `NoiseFloorOptimized`), all M2.2 Mode C modules, and all M2.3 modules (`SpectralResolvability`, `ModeC2Mask`, `HybridBCMask`), performs **zero heap allocations** inside `VeludoEngine.processBlock()` and `SweetnessProcessor.processFrame()` during steady-state streaming.
  - `VeludoWorklet` pre-allocates a 2-slot transferable `ArrayBuffer` pool (`telemetrySchema.json` v2.3.0, 55 scalar fields) for diagnostics and drops stale visual frames if the main thread has not yet returned a buffer, eliminating per-frame `Float32Array` allocations.
  - Structural parameters (`fftSize`, `windowType`, `pitchBackend`, `noiseFloorBackend`) are locked while transport/microphone streaming is active (`structuralLock = true`), preventing mid-stream buffer reallocation or latency glitches.
- **What JavaScript / AudioWorklet CANNOT guarantee:**
  - Unlike a native C++ VST3/AU audio callback with lock-free OS-scheduled real-time threads, V8 inside an `AudioWorkletGlobalScope` remains subject to JIT compilation/deoptimization pauses, browser IPC message envelope allocations (`postMessage`), and host garbage collection.
  - Furthermore, real Headless Chromium verification confirmed that Chromium does **not** expose `performance.now` inside `AudioWorkletGlobalScope`. Since M2.2, `VeludoEngine` and `VeludoWorklet` report an explicit `TimingSource = 'high-res' | 'low-res' | 'unavailable'` and **never** fall back to wall-clock `Date.now()` (`timingSource: 'unavailable'` renders honestly as `Clock N/A` in `DiagnosticsBar`).
  - Therefore, VELUDO's Web Audio build is **soft real-time / allocation-minimized**, NOT hard real-time, and Node/V8 benchmark timings must never be equated with hardware audio dropouts. True hard real-time determinism requires the planned C++20 native port (M3; see Section 6 below).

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
| `SelectiveSpectralMask.compute()` (Mode C) | **0** | Pre-allocated `rawMask`, `mask`, `harmShield`; skipped completely (`0.000 ms`) in Mode A/B/C2/BC. |
| `SpectralResolvability.evaluate()` (M2.3) | **0** | Pure scalar bin-spacing index (`0.0002 ms/frame`); never triggers automatic FFT switches. |
| `ModeC2Mask.compute()` (Mode C2 / BC) | **0** | Pre-allocated `mask`, `harmProt`, `targetMask`, `notchAgeFrames`, 64-slot fixed hysteresis arrays (`0.0399 ms/frame`). |
| `HybridBCMask.compute()` (Mode BC) | **0** | Dedicated pre-allocated `isolatedMaskB`, `mask`, `blendWeights` (`0.0258 ms/frame`); skipped completely outside `'BC'`. |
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
- `telemetryMode === 'scalar'`: transfers only `scalarBuffer` (55 `Float64` values = 440 bytes, schema v2.3.0 in `telemetrySchema.json`, including Mode C2 harmonic collision metrics, `SpectralResolvability`, and `HybridBC` blend weight).
- `telemetryMode === 'full'`: transfers `scalarBuffer` + single packed `spectralBuffer` (`9060` `Float32` slots max at FFT 4096) containing `originalMagDb`, `processedMagDb`, `deltaMagDb`, `spectralMask`, peak tables, and Mode C/C2/BC per-peak evidence/approval arrays.
- `VeludoWorklet.process()` measures total quantum time across both DSP and `emitPooledDiagnostics()` strictly when a monotonic high-resolution clock (`performance.now`) is present (`timingSource: 'high-res'`), never falling back to `Date.now()`.
3. **Stale-Frame Dropping:** If the main thread has not returned a pooled buffer (`availableCount === 0`), the worklet silently skips emission rather than allocating a new buffer, incrementing `droppedVisualFrames`.
4. **Main-Thread Return Handshake:** `AudioEngine.ts` unpacks the transferred buffers via `TELEMETRY_SCHEMA` offsets into its local ring buffers, computes `freqToMusicalNote(f0)` on the main thread, and immediately posts `{ type: 'returnBuffers', scalarBuffer, spectralBuffer }` transferring ownership back to the worklet.
5. **Audio Invariance Guarantee:** Verified bit-identical Float32 output across `'full'`, `'scalar'`, and `'off'` for Modes A, B, C, C2, and BC in `src/tests/hardening.test.ts`, `src/tests/backend-matrix.test.ts`, `src/tests/mode-c.test.ts`, and `src/tests/m2-3.test.ts`.

---

## 4. Quantum Budget & 300-Second Sustained Soak Summary (M2.3 Measured, `O/O` Default)

At 48 kHz / FFT 2048 (`128`-sample render quantum = `2.667 ms` budget):
- **Mode C2**: Mean frame `0.573 ms` (`14.4× RT`, `Δ(C2 - C) = +0.090 ms < 0.20 ms`), `0/562 (0.00%)` exceedances on short streaming, and across **300 continuous seconds (112,500 quanta)** sustained `early/mid/late P95 = 0.675 / 0.632 / 0.615 ms` (`17.11× RT`, `0.0284%` V8 spikes, `0` NaN).
- **Hybrid BC**: Mean frame `0.570 ms` (`14.7× RT`, `Δ(BC - C) = +0.087 ms < 0.20 ms`), `0/562 (0.00%)` exceedances on short streaming, and across **300 continuous seconds (112,500 quanta)** sustained `early/mid/late P95 = 0.655 / 0.648 / 0.684 ms` (`16.60× RT`, `0.0284%` V8 spikes, `0` NaN).
- **FFT 4096 @ 48 kHz**: Viable for low-register bass vocals (`< 130 Hz`, `85.3 ms` latency): Mode C2 `0.872 ms` (`17.9× RT`), Hybrid BC `0.941 ms` (`16.9× RT`, `0/562` exceedances in `full`/`scalar`/`off`).

---

## 5. Structural Reconfiguration Policy

Per M1.1 Section 9, M2.1 Section 11, M2.2, and M2.3, **conservative structural locking** is enforced:
- While playback or live microphone monitoring is active (`AudioEngine.isTransportActive === true`), `VeludoEngine.setStructuralLock(true)` prevents changes to `fftSize`, `windowType`, `pitchBackend`, and `noiseFloorBackend`.
- Continuous parameters (including M2.3 `resolvabilityGuard` and `hybridMixCap`) remain freely adjustable in real time with zero reallocations.
- Stopping transport unlocks structural parameters, allowing clean pipeline rebuilds and sample-accurate `FixedDelayLine` re-alignment.

---

## 6. C++20 Native Hard Real-Time Contract (M3 Target)

When porting `src/dsp/` to native C++20 (`veludo::dsp::VeludoDspEngine`), the audio callback (`processBlock`, `setParameters`, `reset`, `getLatencySamples`) must obey strict hard real-time guarantees:

### 6.1 Audio-Thread Prohibitions
The following operations are **strictly forbidden** on the audio thread:
- Heap allocations or deallocations (`new`, `delete`, `malloc`, `free`, `std::vector` growth, `std::string`, `std::function` heap capture).
- Blocking synchronization primitives (`std::mutex`, `std::shared_mutex`, condition variables, spinlocks waiting on non-RT threads, `std::shared_ptr` refcount drops that can deallocate on the RT thread).
- Operating system calls, file I/O, network I/O, console/file logging, or dynamic RTTI/exception throwing (`processBlock` is strictly `noexcept`).
- Unbounded loops or data-dependent allocation growth (all peak, harmonic, trajectory, and hysteresis tables use fixed upper bounds identical to TS).
- Structural reconfigurations (`fftSize`, `windowType`, `pitchBackend`, `noiseFloorBackend` changes must execute exclusively on the non-RT setup thread via `prepare()`).

### 6.2 Native Lifecycle & Aliasing Semantics
- **`prepare(sampleRate, maxBlockSize, fftSize, windowType)`** *(non-RT thread only)*: Allocates the single 64-byte-aligned arena once for the configured `fftSize` and `maxBlockSize`, precomputes FFT twiddles and window tables, and sets `latencySamples = fftSize`.
- **`reset()`** *(noexcept, zero-alloc)*: Zeroes all ring buffers, STFT overlap-add accumulators, `FixedDelayLine`, pitch tracker history, trajectory tables, hysteresis slots, and snaps parameter smoothers cleanly on the next parameter update.
- **`setParameters(const ParamSnapshot& params, bool snapSmoothers = false)`** *(noexcept, zero-alloc)*: Clamps and sanitizes dynamic parameters according to `contracts/parameters.v1.json`; ignores structural changes while active.
- **`processBlock(std::span<const float> input, std::span<float> output)`** *(noexcept, zero-alloc)*: Must be **in-place safe** (`input.data() == output.data()` supported without aliasing corruption by copying/reading into the pre-allocated STFT input scratch before overwriting `output`). Must sanitize non-finite inputs (`NaN`/`±Inf -> 0.0f`) and guarantee finite bounded outputs.
- **`getLatencySamples()`** *(noexcept, const)*: Always returns exact deterministic PDC (`fftSize` samples).
- **`flush()`** *(optional offline/tail drain)*: Feeds `fftSize` zero samples to drain the deterministic STFT/WOLA tail for offline rendering and parity verification.

### 6.3 Ownership-Safe Lock-Free SPSC Queues (Why Not a Naive Double-Buffer)
- A naive atomic-index double-buffer (`std::atomic<int> activeIdx`) is **unsafe under real-time preemption**: if the audio thread reads slot `A`, gets preempted, and the UI thread writes twice (`B`, then overwrites `A`), the audio thread observes a torn `ParamSnapshot` or `TelemetryScalarPacket`.
- Therefore, VELUDO C++20 mandates **ownership-safe wait-free SPSC ring buffers** (`std::atomic<uint32_t> writeIdx`, `std::atomic<uint32_t> readIdx` with `memory_order_release` on publish and `memory_order_acquire` on consume, cache-line padded `alignas(64)` to prevent false sharing):
  - **UI/Host → Audio (`ParamSnapshot` SPSC queue, e.g., capacity 16–32)**: Audio thread pops all pending snapshots at block start and applies the newest valid snapshot (coalescing bursts without blocking or tearing).
  - **Audio → UI (`TelemetryScalarPacket` SPSC queue, e.g., capacity 4–8)**: Audio thread attempts a non-blocking `tryPush()`; if full, it silently drops the frame and increments an atomic `droppedVisualFrames` counter.

### 6.4 Host Automation & Multi-Channel Execution
- **Phase 1 Automation**: Apply incoming VST3 parameter changes at audio block boundaries, relying on `VeludoEngine`'s per-sample `OnePoleSmoother` (`20 ms` continuous parameters, `5 ms` bypass/delta/mix) for zipper-free transitions.
- **Sample-Accurate Automation Path**: Because `processBlock()` is strictly block-size invariant (`32..1024` samples, verified bit-exact), a VST3 wrapper can split incoming host buffers at `sampleOffset` automation breakpoints whenever sub-block precision is required without altering DSP math.
- **Multi-Channel Policy**: See [`PLUGIN_CHANNEL_STRATEGY.md`](./PLUGIN_CHANNEL_STRATEGY.md) (Phase 1 mono-first + independent dual-mono stereo instances sharing zero mutable state).
