# VELUDO — C++20 Portability Audit & VST3 Target Architecture Specification (M2.4)

**Scope**: Engineering Reference Freeze specification for porting the canonical TypeScript DSP core (`src/dsp/`) to native **C++20 / VST3** (`M3`). Canonical parameter metadata lives in [`contracts/parameters.v1.json`](../contracts/parameters.v1.json), cross-language binary test vectors live in [`fixtures/interop/v1/`](../fixtures/interop/v1/), and multi-channel topology is specified in [`PLUGIN_CHANNEL_STRATEGY.md`](./PLUGIN_CHANNEL_STRATEGY.md). *(Note: No C++ code is written in M2.4; TypeScript remains the single canonical DSP implementation until native parity is verified.)*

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
enum class RoughnessMetricKind : uint8_t { SHF = 0, Energy = 1 };
enum class BackendKind : uint8_t { Reference = 0, Optimized = 1 };
enum class TelemetryLevel : uint8_t { Off = 0, Scalar = 1, Full = 2 };

// Canonical 30-parameter POD snapshot — exact 1:1 parity with
// contracts/parameters.v1.json and src/dsp/engine/Parameters.ts (DEFAULT_PARAMETERS).
struct alignas(64) ParamSnapshot {
  double amount = 50.0;                 // [0, 100] % (canonical TS default = 50)
  double adaptive = 75.0;               // [0, 100] %
  double residualPreserve = 70.0;       // [0, 100] %
  double transientPreserve = 90.0;      // [0, 100] %
  double sensitivity = 50.0;            // [0, 100] %
  double selectivity = 70.0;            // [0, 100] %
  double persistence = 50.0;            // [0, 100] %
  double vibratoProtect = 80.0;         // [0, 100] %
  double latticeConfidence = 60.0;      // [0, 100] %
  double maxAttenuationDb = 24.0;       // [6, 36] dB
  double resolvabilityGuard = 80.0;     // [0, 100] %
  double hybridMixCap = 45.0;           // [0, 100] %
  double harmonicTolerance = 50.0;      // [0, 100] %
  double attackMs = 30.0;               // [5, 150] ms
  double releaseMs = 120.0;             // [20, 500] ms
  double bandLowHz = 80.0;              // [40, 2000] Hz
  double bandHighHz = 8000.0;           // [1000, 20000] Hz (sanitized >= bandLowHz + 200)
  double minPitchHz = 65.0;             // [50, 250] Hz (sanitized clamp [50, 250])
  double maxPitchHz = 1500.0;           // [300, 2000] Hz (sanitized >= minPitchHz + 50)
  double mix = 100.0;                   // [0, 100] %
  double outputGainDb = 0.0;            // [-12, 12] dB
  uint32_t fftSize = 2048;              // Structural: {1024, 2048, 4096}, applied in prepare()
  WindowKind windowType = WindowKind::Kaiser;                // Structural
  Algorithm algorithm = Algorithm::B;                        // Dynamic (Mode B default)
  RoughnessMetricKind roughnessMetric = RoughnessMetricKind::SHF; // Dynamic
  BackendKind pitchBackend = BackendKind::Optimized;         // Structural
  BackendKind noiseFloorBackend = BackendKind::Optimized;    // Structural
  bool bypass = false;                  // Dynamic (5 ms crossfade)
  bool deltaListen = false;             // Dynamic (5 ms crossfade)
  bool levelMatch = false;              // Dynamic (smoothed RMS matcher)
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

1. **Parameter Passing (Ownership-Safe SPSC Queue)**: Host automation and UI edits publish sanitized `ParamSnapshot` values into an **ownership-safe, lock-free single-producer / single-consumer (SPSC) ring buffer** using `std::atomic` acquire/release fences (never a naive unsynchronized double-buffer — see `docs/REALTIME_CONTRACT.md` §6). `processBlock()` drains to the latest queued snapshot at block boundaries and drives per-sample one-pole smoothers matching the exact time constants in `contracts/parameters.v1.json`.
2. **Structural Parameters (`fftSize`, `windowType`, `pitchBackend`, `noiseFloorBackend`)**: Changing `fftSize` changes PDC (`latencySamples() == fftSize`). In VST3, `fftSize` changes must trigger `IComponentHandler::restartComponent(kLatencyChanged)` and execute `prepare()` off the audio thread — identical to VELUDO's `structuralLock` contract.
3. **Telemetry**: Audio thread publishes `TelemetryScalarPacket` (55 floats matching `telemetrySchema.json` v2.3.0) + optional spectrum arrays into a separate lock-free SPSC ring buffer polled by the GUI timer at 30–60 Hz (dropping frames when full, never blocking). No `std::mutex`, no `std::shared_ptr`, no syscalls on the audio thread.
4. **Denormal Protection**: Set FTZ/DAZ (`_MM_SET_FLUSH_ZERO_MODE`, `_MM_SET_DENORMALS_ZERO_MODE` on x86_64; FPCR FZ on ARM64) scoped to `processBlock()`, while sanitizing any incoming `NaN`/`±Inf` samples to `0.0f` before STFT ingestion.

---

## 5. TypeScript ↔ C++20 Cross-Language Verification Harness

Every C++20 build must pass a standalone native parity runner (`veludo_parity_runner`) consuming the language-independent binary fixture suite in [`fixtures/interop/v1/`](../fixtures/interop/v1/) (`manifest.json` + 20 pairs of raw little-endian IEEE-754 Float32 `.input.f32le.bin` / `.expected.f32le.bin` + `.json` metadata + SHA-256 digests, total `2.878 MB`, documented in [`INTEROP_FIXTURES.md`](./INTEROP_FIXTURES.md)), alongside regression checks against the 23 historical TypeScript JSON fixtures (`fixtures/golden/`, `fixtures/experimental/m2_2/`, `fixtures/experimental/m2_3/`).

**Acceptance Criteria for TS ↔ C++ Parity**:
- Neutral reconstruction (`amount = 0`) & bypass (`bypass = true`): RMS error **`< -110 dBFS`**
- Modes A, B, C, C2, BC vs canonical TypeScript reference (`fixtures/interop/v1/`):
  - Sample-wise RMS difference **`< -90 dBFS`** (`< 3.16e-5` linear)
  - Max absolute sample difference **`< 1e-4`** (strictly bounded; mid-stream automation fixture `17_param_automation_b` validated with exact block-boundary step schedule)
  - Pitch F0 trajectory agreement **`< 0.1 cents`** on all voiced frames
  - Identical `latencySamples()` (`== fftSize`) and bit-accurate `blockSize` invariance (`32, 64, 128, 256, 512, 1024`).

---

## 6. Numeric Precision & Floating-Point Contract for C++20

To prevent silent cross-compiler divergence between TypeScript (IEEE-754 `double` math + `Float32Array` audio I/O) and native C++20:

### 6.1 Exact `float` vs `double` Boundary Map

| Precision | Subsystems & Buffers | Rationale |
| --- | --- | --- |
| **`float` (IEEE-754 binary32)** | Plugin audio I/O (`processBlock` spans), `FixedDelayLine` dry ring, STFT input/output hop buffers, final `appliedGainView` / `mask` views (`Float32Array` in TS), `TelemetryScalarPacket` | Matches VST3 `kSample32` and TS `Float32Array` storage; keeps cache footprint compact |
| **`double` (IEEE-754 binary64)** | Radix-2 FFT/IFFT (`FFT(N)` & `FFT(2N)`), Kaiser/Hann window tables & WOLA normalization, `YinDifferenceFFT` prefix squared-energy sums & CMNDF, `NoiseFloorOptimized` sliding order-statistic buffer, `SpectralPeakDetector` mags/phases/curvatures, `HarmonicClassifier`, `RoughnessEstimator`, `AdaptiveController`, `OnePoleSmoother` state, `SubHarmonicLattice`, `PeakTrajectoryTracker`, `VibratoProtection`, `RoughnessEvidence`, `ModeC2Mask` hysteresis & `HybridBCMask` | Matches TS `Float64Array` & JS `number` arithmetic; prevents DC catastrophic cancellation in YIN and cumulative drift in temporal smoothers |

### 6.2 Compiler Flags & Math Reproducibility
- **Prohibited flags**: `-ffast-math`, `-Ofast`, `-funsafe-math-optimizations`, `/fp:fast`. Fast-math breaks `std::isfinite` NaN guards, reorders YIN prefix-sum subtraction, and violates IEEE-754 rounding.
- **Required flags**:
  - GCC / Clang: `-O3 -fno-fast-math -ffp-contract=off` (disables unexpected FMA contraction differences across x86_64 AVX2 vs ARM64 NEON when validating parity).
  - MSVC: `/O2 /fp:precise` (`/fp:contract` off).
- **Transcendental (`libm`) tolerances**: `std::sin`, `std::cos`, `std::exp`, `std::log10`, `std::atan2`, and `std::hypot` may differ by `1–2 ULP` across glibc, Apple libSystem, and MSVC CRT. The `-90 dBFS` RMS / `1e-4` max-abs parity gate accommodates `libm` ULP variance while immediately catching algorithmic, indexing, or precision bugs.
- **Zero-Allocation Guarantee**: All `double` and `float` scratch arrays live in the single 64-byte-aligned arena pre-allocated in `prepare()`. No `std::vector::push_back`, `std::map`, or dynamic allocation may ever occur in `processBlock()`.
