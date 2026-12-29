# VELUDO — DSP Freeze Manifest (`v2.4.0-m2.4-freeze-candidate`)

This manifest formally distinguishes between **Engineering Reference Freeze** (ready for starting the native C++20 core port in M3) and **Product Sound Freeze** (held until real human blind listening sessions confirm commercial algorithm defaults).

---

## 1. Freeze Classification & Verdict

| Freeze Gate | Status | Scope & Rationale |
| :--- | :---: | :--- |
| **Engineering Reference Freeze** | **READY** | Pure-TS DSP core (`src/dsp/`), 30-parameter canonical manifest (`contracts/parameters.v1.json`), Float32/Float64 numeric contract (`docs/CPP_PORTABILITY_SPEC.md`), real-time & SPSC contract (`docs/REALTIME_CONTRACT.md`), 23 historical fixtures + 20 language-independent binary interop fixtures (`fixtures/interop/v1/`), and 88 automated tests are complete, deterministic, and verified. **Safe to begin C++20 Phase 1 core porting (M3).** |
| **Product Sound Freeze** | **HELD (OPEN)** | **0 real human blind listening trials** exist in this repository. Commercial default promotion (`Mode B` vs `Mode C2`), final product tuning of `Selectivity/Persistence/VibratoProtect`, and final disposition of `Hybrid BC` MUST wait for real human vocal listening sessions (`>= 10` complete trials). |

---

## 2. Canonical Reference Identity

- **Canonical DSP Language & Source**: TypeScript (`src/dsp/`)
- **DSP Freeze Candidate Version**: `2.4.0-m2.4-freeze-candidate`
- **Historical Git Baseline Reference**: M2.3 commit `ff1e109` *(workspace container has no `.git` metadata; numerical identity is cryptographically anchored by the 43 SHA-256 fixture digests below)*
- **Canonical Parameter Manifest**: `contracts/parameters.v1.json` (`veludo-parameter-manifest-v1`, 30 parameters)
- **Canonical Default Algorithm**: **Mode B** (`algorithm: 'B'`)
- **Canonical Default Amount**: **`50`** (`DEFAULT_PARAMETERS.amount === 50`)
- **Canonical Pitch Minimum**: **`50 Hz`** (`sanitizeParameters` lower clamp; default `65 Hz`)

---

## 3. Algorithm Portfolio Classification (M2.4 Section 3)

| Algorithm | Role | Native C++20 Phase 1 Scope | Numerical Status |
| :--- | :--- | :--- | :--- |
| **Mode A — Reference** | Scientific reference (Fabig & Janer 2004 inspired) | Optional internal reference module (non-product) | Frozen since M1.1 (untouched) |
| **Mode B — Adaptive Spectral Mask** | Commercial candidate **Smooth**; **canonical default** | **Phase 1 Priority (Required)** | Frozen since M1.1 (untouched) |
| **Mode C — Selective Sub-Harmonic** | Historical selective reference (M2.2) | Reference only (superseded dynamically by C2) | Frozen since M2.2 (untouched) |
| **Mode C2 — Dynamic Harmonic Protection** | Commercial candidate **Selective** (primary selective candidate) | **Phase 1 Priority (Required)** | Frozen since M2.3 (untouched) |
| **Hybrid BC — Experimental Hybrid Mask** | Laboratory experimental variant | **Deferred** (excluded from C++20 Phase 1 pending human listening verdict) | Frozen since M2.3 (untouched) |

---

## 4. Supported Configurations, Quality Profiles & Deterministic Latency

All latency values equal `latencySamples == fftSize` (4× overlap, `hopSize = fftSize / 4`), compensated sample-accurately by `FixedDelayLine`:

| Profile | `fftSize` | `hopSize` | Latency @ 44.1 kHz | Latency @ 48 kHz | Latency @ 96 kHz | Primary Use Case |
| :--- | ---: | ---: | ---: | ---: | ---: | :--- |
| **Low Latency** | `1024` | `256` | `23.22 ms` | `21.33 ms` | `10.67 ms` | Monitoring / higher voices (`f0 >= 250–400 Hz`) |
| **Studio (Default)** | `2048` | `512` | `46.44 ms` | `42.67 ms` | `21.33 ms` | General singing voice production (`f0 >= 135–202 Hz`) |
| **High Resolution** | `4096` | `1024` | `92.88 ms` | `85.33 ms` | `42.67 ms` | Bass / low baritone (`< 130 Hz` @ 44.1/48 kHz) |

- **Supported Sample Rates**: `44100 Hz`, `48000 Hz`, `96000 Hz` (arbitrary positive SR supported mathematically).
- **Supported Windows**: `kaiser` ($\beta = 6.0$, default), `hann`.
- **Supported Backends**: `optimized` (default: FFT-accelerated YIN + sliding order-statistic noise floor) and `reference` (direct YIN + insertion-sort noise floor).
- **Deferred to Post-M3**: `FFT 8192` and multiresolution STFT filterbanks (not implemented in M2.4).

---

## 5. Frozen Fixture Inventory (43 Total Fixtures — 100% SHA-256 Verified)

| Suite | Path | Count | Format | Purpose | Status |
| :--- | :--- | ---: | :--- | :--- | :---: |
| **M1.1 Golden** | `fixtures/golden/` | **8** | JSON + Base64 f32 | Frozen Mode A & B numerical ground truth | Untouched & Verified |
| **M2.2 Experimental** | `fixtures/experimental/m2_2/` | **7** | JSON + Base64 f32 | Historical Mode C selective baseline | Untouched & Verified |
| **M2.3 Experimental** | `fixtures/experimental/m2_3/` | **8** | JSON + Base64 f32 | Mode C2 & Hybrid BC reference | Untouched & Verified |
| **M2.4 Interop v1** | `fixtures/interop/v1/` | **20** | Raw `.f32le.bin` + JSON | Language-independent C++20/VST3 parity (`2.878 MB`) | Frozen & Verified |

---

## 6. Known Limitations Carried Into M3

1. **Perceptual Validation Gap**: `0` human listening trials recorded; commercial sound tuning and default promotion (`B` vs `C2`) remain open until real vocal trials complete.
2. **Low-Register Physics (`< 130 Hz`)**: Below ~130 Hz @ 48 kHz / FFT 2048 (`< 75 Hz` even at FFT 4096 for `f0/3`), sub-harmonic bin spacing approaches the Kaiser main-lobe width; Mode C2 conservatively suppresses notching via `SpectralResolvability` rather than risking harmonic cancellation.
3. **96 kHz Bass Vocals**: At 96 kHz, FFT 4096 has the same `23.44 Hz` bin width as 48 kHz / FFT 2048.
4. **Monophonic Core Scope**: Core DSP processes mono signals; stereo routing options are specified in `docs/PLUGIN_CHANNEL_STRATEGY.md` (Mono→Mono is required in C++20 Phase 1).
5. **Web Audio Soft Real-Time Ceiling**: Browser `AudioWorklet` cannot guarantee hard real-time deadlines or provide `performance.now()` in Chromium; hard real-time determinism begins in M3 native C++20.

---

## 7. Approved Scope for M3 (Native C++20 Port)

1. Port shared DSP foundation (`FFT`, `STFT`, `WindowFunctions`, `FixedDelayLine`, `YinDifferenceFFT`, `PitchDetector`, `PitchTracker`, `NoiseFloorOptimized`, `SpectralPeakDetector`, `HarmonicClassifier`, `VoicingDetector`, `RoughnessEstimator`, `TransientDetector`, `AdaptiveController`, `ResidualPreserver`).
2. Port **Mode B** (*Smooth*) and **Mode C2** (*Selective*, including `SubHarmonicLattice`, `PeakTrajectoryTracker`, `VibratoProtection`, `RoughnessEvidence`, `SpectralResolvability`, `ModeC2Mask`), plus optional internal **Mode A** reference. Exclude **Hybrid BC** in Phase 1.
3. Build standalone C++20 parity runner (`veludo_parity_runner`) validating all 20 `fixtures/interop/v1/` binary fixtures against the numeric thresholds in `docs/CPP_PORTABILITY_SPEC.md` (`< -110 dBFS` neutral, `< -90 dBFS` cross-language RMS error, `< 1e-4` max abs diff, `< 0.1 cents` F0).
4. Wrap in a Mono→Mono (and optional Mono→Stereo) VST3 plugin with exact PDC (`latencySamples() == fftSize`), lock-free ownership-safe SPSC parameter/telemetry queues, and zero audio-thread allocations.
