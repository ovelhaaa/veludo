# VELUDO — M1 / M1.1 / M2.1 / M2.2 / M2.3 Architecture Specification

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
        YinDifferenceFFT.ts        # 2-real-in-1-complex O(N log N) FFT backend (DC-hardened, default)
      spectral/            # M2.1 pluggable spectral noise-floor backends
        NoiseFloorBackend.ts
        NoiseFloorReference.ts     # Insertion-sort reference
        NoiseFloorOptimized.ts     # Bit-exact parity-split sliding sorted window (default)
      roughness/           # M2.2/M2.3 selective roughness & resolvability modules (zero hot-path alloc)
        SubHarmonicLattice.ts      # F0/2 & F0/3 commensurable lattice scoring + ambiguity penalty
        PeakTrajectoryTracker.ts   # Zero-lookahead F0-normalized + Hz persistence tracker (MAX=64)
        VibratoProtection.ts       # Causal 20-frame F0 vibrato depth/rate/slew & sideband discrimination
        RoughnessEvidence.ts       # Decomposed 5-factor evidence combiner (lattice/tonal/persist/harm/mod)
        SpectralResolvability.ts   # M2.3 low-register F0/2 & F0/3 bin-spacing resolvability index (0.0002 ms)
      SpectralPeakDetector.ts      # Parabolic peaks + telemetry-invariant peakCurvatureDb / side drops
      PitchDetector.ts     # Dynamic bounds, pre-allocated maxBufferLag, YIN first-dip seeding
      PitchTracker.ts      # Coherent circular buffer reset & non-finite guards
      VoicingDetector.ts
      HarmonicClassifier.ts
      RoughnessEstimator.ts
      TransientDetector.ts
      ValidationMetrics.ts # Partial deltas, multivariate least-squares stems (3x3 Gram), dynamic transitions
    processing/            # Spectral transformation & adaptive control
      selective/           # M2.2/M2.3 selective & hybrid mask pipelines (zero hot-path alloc)
        LocalAttenuationKernel.ts  # Tight flat-top raised-cosine notch clamped to harmonic boundaries
        MaskTemporalSmoother.ts    # Asymmetric per-bin mask attack/release smoothing
        SelectiveSpectralMask.ts   # Mode C (M2.2 canonical, numerically frozen)
        ModeC2Mask.ts              # M2.3 Mode C2 dynamic post-smoother harmonic shield & hysteresis
        HybridBCMask.ts            # M2.3 single-STFT conservative Hybrid B/C mask blender
      HarmonicRenderer.ts  # Mode A (Reference sinusoidal window-convolution renderer)
      ResidualPreserver.ts # Diffuse stochastic noise-floor separator & preserver
      SpectralMask.ts      # Mode B (Phase-preserving adaptive spectral mask G[k], default)
      AdaptiveController.ts# Expression Adaptive Control (EAC) with attack/release
      SweetnessProcessor.ts# Per-frame orchestrator (strictly isolated A / B / C / C2 / BC states)
    engine/                # Unified public DSP API
      Parameters.ts        # Parameter bounds, defaults (Mode B, O/O), resolvabilityGuard, hybridMixCap
      Diagnostics.ts       # Pre-allocated diagnostic snapshot, TelemetryMode, TimingSource, M2.3 C2/BC metrics
      telemetrySchema.json # Single source of truth for AudioWorklet <-> Main Thread IPC (v2.3.0: 55 scalars)
      TelemetryProtocol.ts # Typed re-exports of telemetrySchema.json
      VeludoEngine.ts      # Block-level mono processor, structural lock, quantum timing
    signals/
      SignalLabGenerator.ts# Deterministic seeded 42-preset test signal generator (26 + 16 M2.3 transitions)
  audio/                   # Web Audio API, blind listening controller & corpus utilities
    VeludoWorklet.ts       # AudioWorkletProcessor with 2-slot transferable pool (v2.3.0) & syncAck
    AudioEngine.ts         # File/Mic/Signal transport, Worklet pool handshake, main-thread note formatting
    OfflineRenderer.ts     # Offline block renderer using the exact VeludoEngine class
    WavExporter.ts         # 16-bit PCM, 24-bit PCM, 32-bit IEEE Float WAV encoder
    BlindListeningController.ts # M2.3 synchronized crossfaded transport, frozen snapshots, DSP vs Audition Delta
    VocalCorpusCatalog.ts  # M2.3 local real-vocal manifest validator & non-fabricating session aggregator
  ui/                      # Hardware-inspired React interface & 60 fps Canvas plots
    components/            # ControlRack (A/B/C/C2/BC), DiagnosticsBar, SignalLabPanel (5-mode bench), BlindListeningLab V2
    visualizations/        # SpectrumAnalyzer (with C/C2/BC evidence overlay), TimeSeries, Waveform
  tests/
    dsp.test.ts            # M1 16 acceptance criteria suite (15 tests, frozen baseline)
    hardening.test.ts      # M1.1 PitchTracker/PitchDetector/transitions/transparency suite (14 tests)
    golden.test.ts         # M1.1 versioned 8-fixture SHA-256 parity verification (pinned R/R)
    yin-fft.test.ts        # M2.1 FFT-YIN mathematical & trajectory equivalence suite (3 tests)
    yin-precision.test.ts  # M2.2 YinDifferenceFFT DC-offset cancellation precision suite (4 tests)
    noise-floor.test.ts    # M2.1 bit-exact noise floor & downstream analysis suite (2 tests)
    backend-matrix.test.ts # M2.1 4-way backend matrix (R/R, O/R, R/O, O/O) & Golden parity (3 tests)
    mode-c.test.ts         # M2.2 Mode C 25-test selective intelligence & experimental fixture suite
    m2-3.test.ts           # M2.3 12-block suite covering all 26 mandatory validation areas (79 total tests)
scripts/
  benchmark.ts             # Offline 5-algo 3-regime, low-register matrix, streaming quanta & 300s soak test
  generate-golden.ts       # Deterministic versioned M1.1 golden fixtures generator
  generate-mode-c-fixtures.ts # Deterministic experimental M2.2 Mode C fixtures generator
  generate-mode-c2-bc-fixtures.ts # Deterministic experimental M2.3 C2 & BC fixtures generator
  worklet-smoke.mjs        # Headless Chromium Stage 1 & Stage 2 verifying Modes B, C, C2 & BC
fixtures/
  golden/                  # 8 frozen M1.1 binary+JSON fixtures + manifest.json (schema 1.1.0, untouched)
  experimental/m2_2/       # 7 historical M2.2 Mode C binary+JSON fixtures + manifest.json (untouched)
  experimental/m2_3/       # 8 experimental M2.3 Mode C2 & Hybrid BC fixtures + manifest.json
benchmarks/
  m2_1_results.json        # Structured M2.1 full benchmark export
  m2_2_baseline.json       # M2.2 frozen baseline & 17 fixture SHA-256 digests
  m2_2_results.json        # Structured M2.2 full benchmark + matched-attenuation A/B/C export
  m2_3_results.json        # Structured M2.3 5-algo, low-register matrix, performance & 300s soak export
```

## 2. Unified DSP Execution Path

Both real-time playback (`VeludoWorklet.ts`) and offline export (`OfflineRenderer.ts`) instantiate and invoke the exact same `VeludoEngine.processBlock(input, output, numSamples)` method.

Because `STFT.ts` accumulates incoming samples into an internal `hopSize` buffer sample-by-sample and triggers frame processing strictly on `hopSize` boundaries:
- Output is **bit-identical** across any external block size (17, 64, 128, 256, 512, 1024 samples) and across all telemetry modes (`'full' | 'scalar' | 'off'`).
- Algorithmic latency is **strictly equal to `fftSize` samples** (e.g., 2048 samples = 42.67 ms at 48 kHz / 46.44 ms at 44.1 kHz).
- `FixedDelayLine` delays the dry input by exactly `fftSize` samples, guaranteeing sample-accurate alignment for Wet/Dry Mix, Bypass, and Delta Listen (`processed - delayedDry`).

## 3. Real-Time Thread, Structural Lock & Telemetry Discipline

- **Zero Hot-Path Allocations in `src/dsp/`**: All FFT twiddles, bit-reversal indices, window LUTs, analysis/synthesis frames, YIN lag buffers (`maxBufferLag + 2`), peak Struct-of-Arrays, Mode C trajectory/vibrato/evidence buffers (`MAX_TRAJECTORIES = 64`), spectral masks, and diagnostic buffers are pre-allocated at construction.
- **Double-Buffered Transferable Telemetry Pool**: `VeludoWorklet` recycles 2 pre-allocated `Float64Array` scalar buffers (55 fields defined in `telemetrySchema.json` v2.3.0, including Mode C2 harmonic collision metrics, `SpectralResolvability`, and `HybridBC` blend diagnostics) and 2 packed `Float32Array` spectral buffers via `returnBuffers` handshake with `AudioEngine`, dropping stale frames if the main thread lags.
- **Conservative Structural Lock**: `fftSize`, `windowType`, `pitchBackend`, and `noiseFloorBackend` changes are locked (`setStructuralLock(true)`) while transport/microphone streaming is active.
- **5-Mode State Isolation (`A / B / C / C2 / BC`)**: `SweetnessProcessor` strictly isolates `spectralMask` (Mode B), `selectiveMask` (M2.2 Mode C), `modeC2Mask` (Mode C2), and `hybridBCMask` (Hybrid BC with its own private `isolatedMaskB`), guaranteeing zero cross-mode state bleed.

## 4. C++20 / VST3 Portability Readiness

See [`CPP_PORTABILITY_SPEC.md`](./CPP_PORTABILITY_SPEC.md) for the complete module-by-module M2.3 portability audit, pre-allocated 64-byte-aligned memory arena budget (~424 KB @ FFT 2048, ~824 KB @ FFT 4096), lock-free VST3 threading contract, and cross-language TypeScript ↔ C++20 verification harness.
