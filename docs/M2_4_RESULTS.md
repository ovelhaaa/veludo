# VELUDO — M2.4 Results: DSP Freeze Preparation & Native Port Readiness

**Milestone**: M2.4 (Final TypeScript Preparation Before C++20/VST3 Port)  
**DSP Freeze Version**: `2.4.0-m2.4-freeze-candidate`  
**Historical Baseline Reference**: M2.3 commit `ff1e109` *(note: container workspace contains no `.git` metadata; baseline verified bit-identically via SHA-256 across all 23 untouched historical fixtures)*  
**Status**: **ENGINEERING REFERENCE FREEZE READY — PRODUCT SOUND FREEZE HELD PENDING REAL HUMAN LISTENING**

---

## 1. Executive Summary

M2.4 introduced **zero changes to DSP algorithms or numerical outputs** across all five modes (`A`, `B`, `C`, `C2`, `BC`) and preserved **Mode B** as the canonical default. Every deliverable focused on eliminating contract inconsistencies, hardening perceptual evaluation methodology, validating dynamic harmonic protection directly in the reconstructed output audio, freezing a language-independent binary fixture suite for cross-language C++20 verification, and consolidating the real-time, numeric, latency, and channel strategies.

---

## 2. Resolved Contract Inconsistencies (`contracts/parameters.v1.json`)

Canonical source of truth: `src/dsp/engine/Parameters.ts` (**30 parameters**).

| # | Inconsistency Found in M2.3 Docs | Canonical TS Truth (`Parameters.ts`) | Resolution in M2.4 |
| :---: | --- | --- | --- |
| 1 | `docs/CPP_PORTABILITY_SPEC.md` listed `amount = 65.0f` | `DEFAULT_PARAMETERS.amount === 50` | Corrected `CPP_PORTABILITY_SPEC.md` to `50.0` and locked in `contracts/parameters.v1.json`. |
| 2 | `roughnessMetric` (`'shf' \| 'energy'`) omitted from C++ `ParamSnapshot` | `roughnessMetric: 'shf'` (default) | Added `RoughnessMetricKind` (`SHF`, `Energy`) to C++ `ParamSnapshot` and `contracts/parameters.v1.json`. |
| 3 | `docs/LOW_REGISTER_LIMITATIONS.md` advised `minPitchHz` `45–55 Hz` | `sanitizeParameters` clamps `minPitchHz` to `[50, 250]` Hz | Corrected `LOW_REGISTER_LIMITATIONS.md` to `>= 50 Hz` and verified in `m2-4.test.ts` #1–2. |

---

## 3. Reconstructed-Audio Harmonic Protection Validation (Section 6)

Added `evaluateDynamicTransitionAudioDomain()` to `src/dsp/analysis/ValidationMetrics.ts` using Hann-windowed synchronous quadrature demodulation (`2.5` cycles of `postJumpF0`, stepped every `1 ms`) on latency-compensated reconstructed output audio for the canonical `200 Hz (f0/2 rough) -> 300 Hz (clean)` step transition (`amount=90, adaptive=50, releaseMs=260, maxAttenuationDb=20, FFT=2048, 48 kHz`):

| Algorithm | Algo Latency | Pitch Lock Lag | Mask Peak Atten | Mask Recovery | **Audio Peak F0 Dip** | **Audio Peak H1–5 Dip** | **Audio Mean F0 Dip (0–60 ms)** | **Audio F0 Recovery (≤0.5 dB)** | **Attack Alteration (0–25 ms)** | **Transition RMS Error (0–60 ms)** | **Click Ratio (`Δ²y/Δ²x`)** |
| :--- | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| **Mode A** | 42.67 ms | 8.67 ms | 0.76 dB | 21.3 ms | 0.17 dB | 0.17 dB | 0.029 dB | ≤ 5 ms | -0.11 dB | -36.83 dB | 1.001 |
| **Mode B** | 42.67 ms | 8.67 ms | 3.82 dB | 85.3 ms | 3.99 dB | 4.22 dB | 1.871 dB | **72 ms** (74 ms H1–5) | **-2.06 dB** | -14.38 dB | 0.953 |
| **Mode C** | 42.67 ms | 8.67 ms | 1.52 dB | 32.0 ms | 1.52 dB | 1.56 dB | 0.588 dB | **30 ms** (31 ms H1–5) | **-0.82 dB** | -22.36 dB | 0.996 |
| **Mode C2** | 42.67 ms | 8.67 ms | **0.04 dB** | **10.7 ms** | **0.07 dB** | **0.07 dB** | **0.006 dB** | **≤ 5 ms** | **-0.02 dB** | **-42.63 dB** | **1.001** |
| **Mode BC** | 42.67 ms | 8.67 ms | 0.04 dB | 10.7 ms | 0.07 dB | 0.07 dB | 0.006 dB | ≤ 5 ms | -0.02 dB | -42.63 dB | 1.001 |

**Key Empirical Finding**: Mode C2's mask-domain improvement translates **directly and completely** into the reconstructed audio waveform:
- Peak attenuation on the new `300 Hz` fundamental drops from `3.99 dB` (Mode B) and `1.52 dB` (Mode C) to **`0.07 dB`** (Mode C2).
- Reconstructed audio envelope recovery drops from `72 ms` (Mode B) and `30 ms` (Mode C) to **`≤ 5 ms`** (never crossing the `0.5 dB` dip threshold!).
- New-note attack droop (`0–25 ms`) drops from `-2.06 dB` (B) and `-0.82 dB` (C) to **`-0.02 dB`** (C2), with `+20.3 dB` cleaner transition RMS fidelity vs Mode C and zero click discontinuities (`1.001`).

---

## 4. Perceptual Methodology & Listening Integrity Hardening (Sections 4–5)

- **Four distinct protocols**: `equal_amount`, `matched_subharmonic_attenuation` (requires synthetic `groundTruthStems` via `evaluateCompositeStemsMultivariate`; throws if called without stems), `matched_delta_energy` (explicitly labeled as removed Delta RMS, **not** roughness reduction), and `perceptually_matched`.
- **Non-monotonic 0–100% calibration search**: Replaced the 5-step `[10..100]` monotonic binary search with a full `[0, 15, 30, 45, 60, 75, 90, 100]` sweep + straddling bracket / local ternary refinement, recording `targetValue`, `achievedValue`, `calibrationError`, `foundAmount`, `checkedMonotonic`, and `incomplete`.
- **Active-playback exposure integrity**: `SynchronizedAuditionTransport` accumulates real playback duration (`normalMs`, `dspDeltaMs`, `auditionDeltaMs`, `totalMs`, `playbackStarts`) strictly during active playback. Paused button clicks record `0 ms`. `validateTrialSubmission` rejects ratings on unheard candidates and ungrounded `overallPreference`, and classifies trials explicitly as `complete` vs `partial`.
- **Schema v3 + Legacy v2 Compatibility**: New trials export `veludo-m24-blind-listening-v3`; historical `veludo-m23-blind-listening-v2` records with `protocol: 'matched_attenuation'` normalize strictly to `legacy_matched_attenuation_delta_rms`.
- **Frozen snapshot sanitization**: `prepareBlindSession` passes all parameters through `sanitizeParameters` before rendering and freezing.

---

## 5. Language-Independent Interop Fixtures (`fixtures/interop/v1/`)

Generated **20** deterministic interop fixtures (`2.878 MB` total) in raw IEEE-754 little-endian Float32 PCM (`.input.f32le.bin` + `.expected.f32le.bin`) + JSON metadata + `manifest.json`, prioritizing **Mode B** and **Mode C2** plus complementary `A`, `C`, and `BC` references, including explicit mid-stream parameter automation (`17_param_automation_b`). Verified 20/20 bit-identical via `npm run verify:interop-fixtures`. See [`INTEROP_FIXTURES.md`](./INTEROP_FIXTURES.md).

---

## 6. Verification & Regression Benchmark Summary (Section 14)

| Command / Gate | Result | Details |
| --- | :---: | --- |
| `npm run typecheck` | **PASS** | 0 TypeScript errors |
| `npm test` | **PASS** | **10/10 files, 88/88 tests** (79 preserved + 9 multi-part M2.4 blocks covering all 17 mandatory areas) |
| `npm run verify:interop-fixtures` | **PASS** | 20/20 interop fixtures bit-identical by SHA-256 (`2.878 MB`) |
| Historical fixtures (23 total) | **PASS** | 8/8 M1.1 golden + 7/7 M2.2 + 8/8 M2.3 bit-identical by SHA-256 |
| `npm run benchmark:quick` | **PASS** | 48 kHz / FFT 2048 (`O/O`): Mode B `0.402 ms` (`19.7× RT`, `0/375` exc), Mode C2 `0.788 ms` (`11.0× RT`, `1/375` exc); FFT 4096 Mode C2 `0.929 ms` (`17.2× RT`, `0/375` exc) |
| `npm run build` | **PASS** | Clean Vite + AudioWorklet production bundle |
| `npm run smoke:worklet` | **PASS** | Headless Chromium Stage 1 (`OfflineAudioContext` B/C/C2/BC) + Stage 2 (7 real `AudioContext` runs, `0` errors) |

---

## 7. Honest Perceptual Status

**0 real human listening trials** have been executed in this repository. Therefore:
- **Engineering Reference Freeze**: **READY** (contracts, numeric tolerances, real-time architecture, interop fixtures, and automated parity verification are complete).
- **Product Sound Freeze / Commercial Default Promotion**: **HELD** until human blind listening sessions (`>= 10` complete trials) over a real singing vocal corpus validate `Mode B` (*Smooth*) vs `Mode C2` (*Selective*) and finalize product defaults.
