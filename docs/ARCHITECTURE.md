# VELUDO — M1 / M1.1 / M2.1 Architecture Specification

## 1. Design Principles & Separation of Concerns

VELUDO is architected with a strict boundary between the portable, pure-TypeScript DSP core and the browser host/UI layers. This ensures bit-identical execution across real-time AudioWorklet rendering, offline WAV export, automated Node/Vitest verification, and versioned Golden Fixture checks, while preparing the DSP core for direct translation to C++20 (VST3) in later milestones.

```text
src/
  dsp/                     # 100% browser-free, React-free, DOM-free DSP core
    core/                  # Deterministic math & framing infrastructure
      FFT.ts               # Radix-2 Cooley-Tukey real/complex FFT/IFFT (Float64 internal)
      WindowFunctions.ts   # Periodic Hann, Kaiser-Bessel (I0), WOLA COLA norm, WindowSpectrumLUT
      RingBuffer.ts        # Fixed-capacity RingBuffer & exact-sample FixedDelayLine
      OverlapAdd.ts        # Weighted Overlap-Add accumulator with periodic normalization
      STFT.ts              # Streaming STFT engine (1024/2048/4096, hop N/4, latency = N)
    analysis/              # Frame-level acoustic analysis modules (Struct-of-Arrays)
      pitch/               # M2.1 pluggable YIN difference backends (zero hot-path alloc)
        YinDifferenceBackend.ts
        YinDifferenceReference.ts  # Direct O(W * L) fixed-window reference
        YinDifferenceFFT.ts        # 2-real-in-1-complex O(N log N) FFT backend (default)
      spectral/            # M2.1 pluggable spectral noise-floor backends
        NoiseFloorBackend.ts
        NoiseFloorReference.ts     # Insertion-sort reference
        NoiseFloorOptimized.ts     # Bit-exact parity-split sliding sorted window (default)
      SpectralPeakDetector.ts
      PitchDetector.ts     # Dynamic bounds, pre-allocated maxBufferLag, YIN first-dip seeding
      PitchTracker.ts      # Coherent circular buffer reset & non-finite guards
      VoicingDetector.ts
      HarmonicClassifier.ts
      RoughnessEstimator.ts
      TransientDetector.ts
      ValidationMetrics.ts # Individual partial deltas, pitch tracking & clean transparency metrics
    processing/            # Spectral transformation & adaptive control
      HarmonicRenderer.ts  # Mode A (Reference sinusoidal window-convolution renderer)
      ResidualPreserver.ts # Diffuse stochastic noise-floor separator & preserver
      SpectralMask.ts      # Mode B (Phase-preserving adaptive spectral mask G[k])
      AdaptiveController.ts# Expression Adaptive Control (EAC) with attack/release
      SweetnessProcessor.ts# Per-frame orchestrator (isolated appliedGainView vs Mode B mask)
    engine/                # Unified public DSP API
      Parameters.ts        # Parameter bounds, defaults (O/O in M2.1), OnePoleSmoother
      Diagnostics.ts       # Pre-allocated diagnostic snapshot, TelemetryMode, ModuleTimingsMs
      telemetrySchema.json # Single source of truth for AudioWorklet <-> Main Thread IPC layout
      TelemetryProtocol.ts # Typed re-exports of telemetrySchema.json
      VeludoEngine.ts      # Block-level mono processor, structural lock, quantum timing
    signals/
      SignalLabGenerator.ts# Deterministic seeded 20-preset test signal generator + ground-truth F0
  audio/                   # Web Audio API & file I/O host layer
    VeludoWorklet.ts       # AudioWorkletProcessor with 2-slot transferable pool & syncAck handshake
    AudioEngine.ts         # File/Mic/Signal transport, Worklet pool handshake, main-thread note formatting
    OfflineRenderer.ts     # Offline block renderer using the exact VeludoEngine class
    WavExporter.ts         # 16-bit PCM, 24-bit PCM, 32-bit IEEE Float WAV encoder
  ui/                      # Hardware-inspired React interface & 60 fps Canvas plots
    components/
    visualizations/
  tests/
    dsp.test.ts            # M1 16 acceptance criteria suite (15 tests, frozen baseline)
    hardening.test.ts      # M1.1 PitchTracker/PitchDetector/transitions/transparency suite (14 tests)
    golden.test.ts         # M1.1 versioned 8-fixture SHA-256 parity verification (pinned R/R)
    yin-fft.test.ts        # M2.1 FFT-YIN mathematical & trajectory equivalence suite (3 tests)
    noise-floor.test.ts    # M2.1 bit-exact noise floor & downstream analysis suite (2 tests)
    backend-matrix.test.ts # M2.1 4-way backend matrix (R/R, O/R, R/O, O/O) & Golden parity (3 tests)
scripts/
  benchmark.ts             # Offline 4-way DSP + Streaming quantum (64/128/256/512) + JSON export
  generate-golden.ts       # Deterministic versioned golden fixtures generator
  worklet-smoke.mjs        # Headless Chromium Stage 1 (Offline) + Stage 2 (Real AudioContext) smoke test
fixtures/
  golden/                  # 8 frozen M1.1 binary+JSON fixtures + manifest.json (schema 1.1.0)
benchmarks/
  m2_1_results.json        # Structured M2.1 full benchmark export
```

## 2. Unified DSP Execution Path

Both real-time playback (`VeludoWorklet.ts`) and offline export (`OfflineRenderer.ts`) instantiate and invoke the exact same `VeludoEngine.processBlock(input, output, numSamples)` method.

Because `STFT.ts` accumulates incoming samples into an internal `hopSize` buffer sample-by-sample and triggers frame processing strictly on `hopSize` boundaries:
- Output is **bit-identical** across any external block size (17, 64, 128, 256, 512, 1024 samples) and across all telemetry modes (`'full' | 'scalar' | 'off'`).
- Algorithmic latency is **strictly equal to `fftSize` samples** (e.g., 2048 samples = 42.67 ms at 48 kHz / 46.44 ms at 44.1 kHz).
- `FixedDelayLine` delays the dry input by exactly `fftSize` samples, guaranteeing sample-accurate alignment for Wet/Dry Mix, Bypass, and Delta Listen (`processed - delayedDry`).

## 3. Real-Time Thread, Structural Lock & Telemetry Discipline

- **Zero Hot-Path Allocations in `src/dsp/`**: All FFT twiddles, bit-reversal indices, window LUTs, analysis/synthesis frames, YIN lag buffers (`maxBufferLag + 2`), peak Struct-of-Arrays, spectral masks, and diagnostic buffers are pre-allocated at construction.
- **Double-Buffered Transferable Telemetry Pool**: `VeludoWorklet` recycles 2 pre-allocated `Float64Array` scalar buffers (31 fields defined in `telemetrySchema.json`) and 2 packed `Float32Array` spectral buffers via `returnBuffers` handshake with `AudioEngine`, dropping stale frames if the main thread lags. Musical note string formatting (`freqToMusicalNote`) runs exclusively on the main/UI thread.
- **Conservative Structural Lock**: `fftSize`, `windowType`, `pitchBackend`, and `noiseFloorBackend` changes are locked (`setStructuralLock(true)`) while transport/microphone streaming is active, preventing mid-stream buffer reallocations or latency jumps.
- **Mode A / Mode B State Isolation**: `SweetnessProcessor` writes Mode A's equivalent gain curve strictly into `appliedGainView` rather than mutating `spectralMask.mask`, and resets `spectralMask` cleanly on A→B transitions.
- See [`REALTIME_CONTRACT.md`](./REALTIME_CONTRACT.md) for the complete per-module allocation audit and honest JS/AudioWorklet limits.

## 4. C++ / VST3 Portability Readiness

The `src/dsp/` directory adheres to strict C++-mappable idioms:
- Contiguous numeric TypedArrays (`Float32Array`, `Float64Array`, `Int32Array`, `Int16Array`, `Uint8Array`).
- Struct-of-Arrays peak tables (`MAX_SPECTRAL_PEAKS = 256`, `MAX_PITCH_CANDIDATES = 20`) avoiding dynamic arrays or object graphs in loops.
- Versioned binary+JSON Golden Fixtures (`fixtures/golden/`) with SHA-256 digests and documented cross-language float tolerances (see [`GOLDEN_FIXTURES.md`](./GOLDEN_FIXTURES.md)).
