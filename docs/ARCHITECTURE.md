# VELUDO — M1 Architecture Specification

## 1. Design Principles & Separation of Concerns

VELUDO M1 is architected with a strict boundary between the portable, pure-TypeScript DSP core and the browser host/UI layers. This ensures bit-identical execution across real-time AudioWorklet rendering, offline WAV export, and automated Node/Vitest verification, while preparing the DSP core for direct translation to C++ (VST3 / GeaStack) in later milestones.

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
      SpectralPeakDetector.ts
      PitchDetector.ts
      PitchTracker.ts
      VoicingDetector.ts
      HarmonicClassifier.ts
      RoughnessEstimator.ts
      TransientDetector.ts
    processing/            # Spectral transformation & adaptive control
      HarmonicRenderer.ts  # Mode A (Reference sinusoidal window-convolution renderer)
      ResidualPreserver.ts # Diffuse stochastic noise-floor separator & preserver
      SpectralMask.ts      # Mode B (Phase-preserving adaptive spectral mask G[k])
      AdaptiveController.ts# Expression Adaptive Control (EAC) with attack/release
      SweetnessProcessor.ts# Per-frame orchestrator
    engine/                # Unified public DSP API
      Parameters.ts        # Parameter bounds, defaults, OnePoleSmoother
      Diagnostics.ts       # Pre-allocated diagnostic frame snapshot
      VeludoEngine.ts      # Block-level mono processor (STFT + dry delay + mix/delta/level-match)
    signals/
      SignalLabGenerator.ts# Deterministic seeded 12-preset test signal generator
  audio/                   # Web Audio API & file I/O host layer
    VeludoWorklet.ts       # AudioWorkletProcessor wrapping VeludoEngine directly
    AudioEngine.ts         # File/Mic/Signal transport, Worklet bridge, visualization ring store
    OfflineRenderer.ts     # Offline block renderer using the exact VeludoEngine class
    WavExporter.ts         # 16-bit PCM, 24-bit PCM, 32-bit IEEE Float WAV encoder
  ui/                      # Hardware-inspired React interface & 60 fps Canvas plots
    components/
    visualizations/
  tests/
    dsp.test.ts            # 16 acceptance criteria automated verification suite
```

## 2. Unified DSP Execution Path

Both real-time playback (`VeludoWorklet.ts`) and offline export (`OfflineRenderer.ts`) instantiate and invoke the exact same `VeludoEngine.processBlock(input, output, numSamples)` method.

Because `STFT.ts` accumulates incoming samples into an internal `hopSize` buffer sample-by-sample and triggers frame processing strictly on `hopSize` boundaries:
- Output is **bit-identical** across any external block size (17, 64, 128, 256, 512, 1024 samples).
- Algorithmic latency is **strictly equal to `fftSize` samples** (e.g., 2048 samples = 42.67 ms at 48 kHz / 46.44 ms at 44.1 kHz).
- `FixedDelayLine` delays the dry input by exactly `fftSize` samples, guaranteeing sample-accurate alignment for Wet/Dry Mix, Bypass, and Delta Listen (`processed - delayedDry`).

## 3. Real-Time Thread & Memory Discipline

- **Zero Hot-Path Allocations**: All FFT twiddles, bit-reversal indices, window LUTs, analysis/synthesis frames, peak Struct-of-Arrays, spectral masks, and diagnostic buffers are pre-allocated at construction (or on explicit structural reconfiguration of `fftSize` / `windowType`).
- **Decoupled UI Telemetry**: `VeludoWorklet` throttles diagnostic messages to ~30 Hz using transferable TypedArrays. `AudioEngine` stores rolling spectrogram and timeline histories in pre-allocated circular buffers outside React state; Canvas plots read directly inside `requestAnimationFrame` without causing per-frame React reconciliations.
- **Numerical Hardening**: Non-finite inputs (`NaN`, `±Infinity`) are sanitized at the `STFT` and `VeludoEngine` boundaries before entering accumulators or smoothers.

## 4. C++ / VST3 Portability Readiness

The `src/dsp/` directory adheres to strict C++-mappable idioms:
- Contiguous numeric TypedArrays (`Float32Array`, `Float64Array`, `Int32Array`, `Int16Array`, `Uint8Array`).
- Struct-of-Arrays peak tables (`MAX_SPECTRAL_PEAKS = 256`, `MAX_PITCH_CANDIDATES = 20`) avoiding dynamic arrays or object graphs in loops.
- Explicit bounded `for` loops, zero closures in `processBlock`, and deterministic state reset (`reset()`).
