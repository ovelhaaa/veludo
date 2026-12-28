# VELUDO — C++20 Portability Audit & VST3 Target Architecture Specification

**Scope**: Section 11 audit of the canonical TypeScript DSP core (`src/dsp/`) as a freeze candidate for a future native **C++20 / VST3** port. *(Note: No C++ code is written in M2.3; TypeScript remains the single canonical DSP implementation until DSP freeze criteria are met.)*

---

## 1. Module-by-Module Portability Audit (`src/dsp/`)

Every file under `src/dsp/` was audited for deterministic numeric behavior, heap allocations, JS/TS idioms, and real-time audio-thread readiness:

| Module | Hot-Path Heap Allocs | JS/TS Dependencies | C++20 Port Complexity | Notes |
| --- | :---: | --- | :---: | --- |
| `core/FFT.ts` | **0** | None (`Float64Array`) | Trivial | Direct radix-2 DIT Cooley-Tukey; drop-in replaceable with pffft/vDSP/FFTW/IPP once bit-parity tolerance is defined |
| `core/RingBuffer.ts` | **0** | None (`Float32Array`/`Float64Array`) | Trivial | Power-of-two or modulo circular buffer; maps to `std::span<float>` / fixed arena |
| `core/STFT.ts` | **0** | None | Low | Pre-allocated analysis/synthesis buffers, WOLA gain normalization, exact `N`-sample PDC latency |
| `core/WindowFunctions.ts` | **0** (init only) | None | Trivial | Kaiser ($\beta=6$) via $I_0$ series + Hann; deterministic across IEEE-754 double |
| `analysis/pitch/YinDifferenceBackend.ts` | **0** | None | Low | FFT cross-correlation (`FFT(2N)`) + prefix squared energy sum; matches direct YIN to `~1e-13` |
| `analysis/PitchDetector.ts` | **0** | None | Low | Parabolic interpolation + sub-harmonic octave preference heuristic |
| `analysis/PitchTracker.ts` | **0** | None | Low | Fixed-size median ring buffer + state machine (`UNVOICED/VOICED/HOLD`) |
| `analysis/spectral/NoiseFloorBackend.ts` | **0** | None | Low | Sliding dual-heap / order-statistic 25th-percentile noise floor; bit-exact vs insertion sort |
| `analysis/SpectralPeakDetector.ts` | **0** | None | Low | Fixed `MAX_SPECTRAL_PEAKS = 128` SoA arrays (`peakBin`, `peakFreq`, `peakMag`, `peakPhase`, `peakBandwidthBins`) |
| `analysis/HarmonicClassifier.ts` | **0** | None | Low | Fixed `MAX_HARMONICS = 64` SoA arrays |
| `analysis/RoughnessEstimator.ts` | **0** | None | Trivial | Scalar SHF + band-limited energy sub-harmonicity |
| `analysis/VoicingDetector.ts` | **0** | None | Trivial | Pure scalar features |
| `analysis/TransientDetector.ts` | **0** | None | Trivial | Spectral flux + RMS rise detector |
| `analysis/roughness/SubHarmonicLattice.ts` | **0** | None | Low | Per-peak `f0/2` and `f0/3` lattice scoring + global lattice confidence |
| `analysis/roughness/PeakTrajectoryTracker.ts` | **0** | None | Low | Fixed `MAX_TRACKS = 96` SoA track table (zero `Map`/`Set`/objects) |
| `analysis/roughness/VibratoProtection.ts` | **0** | None | Low | Fixed `F0` history ring + per-harmonic dynamic protection half-width |
| `analysis/roughness/RoughnessEvidence.ts` | **0** | None | Low | Multi-cue sigmoid/smoothstep evidence fusion |
| `analysis/roughness/SpectralResolvability.ts` | **0** | None | Trivial | Pure scalar bin-spacing resolvability index (`0.0002 ms/frame`) |
| `processing/HarmonicReconstructor.ts` | **0** | None | Low | Mode A sinusoidal kernel synthesis + complex interpolation |
| `processing/SpectralMask.ts` | **0** | None | Low | Mode B adaptive mask + asymmetric temporal smoother |
| `processing/ResidualPreserver.ts` | **0** | None | Trivial | Diffuse-ratio per-bin estimate |
| `processing/selective/LocalAttenuationKernel.ts` | **0** | None | Trivial | Raised-cosine bounded local attenuation kernel |
| `processing/selective/SelectiveSpectralMask.ts` | **0** | None | Low | Mode C (M2.2 canonical) selective mask |
| `processing/selective/ModeC2Mask.ts` | **0** | None | Low | Mode C2 post-smoother harmonic shield + 64-slot fixed hysteresis table |
| `processing/selective/HybridBCMask.ts` | **0** | None | Low | Single-STFT convex blend (optional in C++ pending perceptual verdict) |
| `processing/AdaptiveController.ts` | **0** | None | Trivial | Scalar EAC smoothing |
| `processing/SweetnessProcessor.ts` | **0** | `performance.now()` only when `moduleProfiling=true` | Low | Remove wall-clock profiling hooks in release C++ audio callback |
| `engine/VeludoEngine.ts` | **0** | Telemetry snapshot copies (`Float32Array`) | Low | Replace JS diagnostics object with POD `TelemetrySnapshot` written to lock-free SPSC ring buffer |
| `engine/Parameters.ts` | **0** (runtime) | TS object spread in `sanitizeParameters` | Trivial | Maps directly to POD `struct VeludoParamSnapshot` |

**Audit Finding**: Zero closures, zero `Array.prototype.push/map/filter/sort`, zero `Map`/`Set`, zero exceptions, and zero dynamic allocations exist on the `processBlock()` hot path of `src/dsp/`. Every per-frame structure already uses fixed upper bounds (`MAX_SPECTRAL_PEAKS=128`, `MAX_HARMONICS=64`, `MAX_TRACKS=96`, `HYST_SLOTS=64`) and flat Structure-of-Arrays (SoA) typed buffers.

---

## 2. Target C++20 Core API (`namespace veludo::dsp`)

```cpp
#pragma once
#include <cstdint>
#include <span>

namespace veludo::dsp {

enum class Algorithm : uint8_t { A = 0, B = 1, C = 2, C2 = 3, BC = 4 };
enum class WindowKind : uint8_t { Kaiser = 0, Hann = 1 };
enum class BackendKind : uint8_t { Reference = 0, Optimized = 1 };
enum class TelemetryLevel : uint8_t { Off = 0, Scalar = 1, Full = 2 };

struct alignas(64) ParamSnapshot {
  float amount = 65.0f;
  float adaptive = 75.0f;
  float residualPreserve = 70.0f;
  float transientPreserve = 90.0f;
  float sensitivity = 50.0f;
  float selectivity = 70.0f;
  float persistence = 50.0f;
  float vibratoProtect = 80.0f;
  float latticeConfidence = 60.0f;
  float maxAttenuationDb = 24.0f;
  float resolvabilityGuard = 80.0f;
  float hybridMixCap = 45.0f;
  float harmonicTolerance = 50.0f;
  float attackMs = 30.0f;
  float releaseMs = 120.0f;
  float bandLowHz = 80.0f;
  float bandHighHz = 8000.0f;
  float minPitchHz = 65.0f;
  float maxPitchHz = 1500.0f;
  float mix = 100.0f;
  float outputGainDb = 0.0f;
  uint32_t fftSize = 2048;       // Structural: only applied in prepare()
  WindowKind window = WindowKind::Kaiser;
  Algorithm algorithm = Algorithm::B;
  BackendKind pitchBackend = BackendKind::Optimized;
  BackendKind noiseFloorBackend = BackendKind::Optimized;
  bool bypass = false;
  bool deltaListen = false;
  bool levelMatch = false;
};

struct alignas(64) TelemetryScalarPacket {
  // Exact 1:1 layout match with src/dsp/engine/telemetrySchema.json (v2.3.0, 55 scalars)
  float scalars[55];
};

class VeludoDspEngine {
public:
  // Called ONLY on non-realtime thread (VST3 setupProcessing / setActive)
  void prepare(double sampleRate, uint32_t maxBlockSize, uint32_t fftSize, WindowKind window);
  void reset() noexcept;

  // Real-time audio thread: strictly noexcept, zero heap allocation, zero locks
  void setParameters(const ParamSnapshot& params, bool snapSmoothers = false) noexcept;
  void processBlock(std::span<const float> input, std::span<float> output) noexcept;

  // Deterministic Plugin Delay Compensation (PDC) in samples (always == fftSize)
  [[nodiscard]] uint32_t latencySamples() const noexcept;

  // Non-blocking snapshot copy to caller-owned POD buffer (for SPSC UI queue)
  bool tryReadTelemetry(TelemetryScalarPacket& outScalars) const noexcept;
};

} // namespace veludo::dsp
```

---

## 3. Memory Arena & Footprint Budget (Pre-Allocated in `prepare()`)

All internal buffers are allocated once in `prepare()` from a single 64-byte-aligned contiguous arena (`std::aligned_alloc` / `std::vector<std::byte>` resized exclusively in `prepare()`):

| Subsystem | FFT 2048 Memory (double) | FFT 4096 Memory (double) |
| --- | ---: | ---: |
| STFT + Dry/Wet Delay Rings | ~112 KB | ~224 KB |
| FFT (N & 2N YIN) Twiddles + Scratch | ~160 KB | ~320 KB |
| Peak / Harmonic / Lattice / Track SoA | ~24 KB | ~24 KB |
| Noise Floor Dual-Heap / Order-Stat | ~32 KB | ~64 KB |
| Mode A / B / C / C2 / BC Masks & Work | ~96 KB | ~192 KB |
| **Total per Mono Instance** | **~424 KB** | **~824 KB** |

Double precision (`double`) is retained inside FFT, YIN prefix sums, and mask smoothers to preserve exact parity with TypeScript IEEE-754 `Float64Array`, while audio I/O and ring buffers interface in `float` (32-bit VST3 `kSample32`, with optional `kSample64` pass-through).

---

## 4. VST3 Integration & Threading Contract

1. **Parameter Passing**: Host automation & UI edits write `ParamSnapshot` into a lock-free atomic double-buffer / SPSC queue; `process()` reads the latest snapshot at block boundaries and drives per-sample linear smoothers (preserving exact TS smoothing constants).
2. **Structural Parameters (`fftSize`, `windowType`)**: Changing `fftSize` changes PDC (`latencySamples() == fftSize`). In VST3, `fftSize` changes must trigger `IComponentHandler::restartComponent(kLatencyChanged)` and execute `prepare()` off the audio thread — identical to VELUDO's `structuralLock` contract.
3. **Telemetry**: Audio thread publishes `TelemetryScalarPacket` (55 floats matching `telemetrySchema.json` v2.3.0) + optional spectrum arrays into a lock-free SPSC ring buffer polled by the GUI timer at 30–60 Hz. No `std::mutex`, no `std::shared_ptr`, no syscalls on the audio thread.
4. **Denormal Protection**: Set FTZ/DAZ (`_MM_SET_FLUSH_ZERO_MODE`, `_MM_SET_DENORMALS_ZERO_MODE` on x86_64; FPCR FZ on ARM64) scoped to `processBlock()`.

---

## 5. TypeScript ↔ C++20 Cross-Language Verification Harness

Before releasing any C++20 build, a standalone C++ CLI (`veludo_parity_runner`) will consume the exact JSON fixtures from:
- `fixtures/golden/` (8 frozen M1.1 fixtures)
- `fixtures/experimental/m2_2/` (7 historical M2.2 Mode C fixtures)
- `fixtures/experimental/m2_3/` (8 experimental M2.3 C2 & BC fixtures)

**Acceptance Criteria for TS ↔ C++ Parity**:
- Neutral reconstruction & bypass: RMS error `< -110 dBFS`
- Modes A, B, C, C2, BC vs canonical TypeScript reference:
  - Sample-wise RMS difference `< -90 dBFS` (`< 3.2e-5` linear)
  - Max absolute sample difference `< 1e-4`
  - Pitch F0 trajectory agreement `< 0.1 cents` on all voiced frames
  - Identical `latencySamples()` and bit-accurate `blockSize` invariance (`32, 64, 128, 256, 512, 1024`).
