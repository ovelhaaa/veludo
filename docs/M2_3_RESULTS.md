# VELUDO — M2.3 Technical Results Report

**Milestone**: M2.3 — Perceptual Validation, Adaptive Protection & DSP Freeze Candidate  
**Date**: 2026-12-27  
**Environment**: Node `v22.22.2` · `linux/x64` · 12 cores (`Intel Xeon CPU @ 2.20GHz`)  
**Benchmark Artifact**: `benchmarks/m2_3_results.json`  
**Baseline Anchor**: `benchmarks/m2_2_baseline.json` (17 SHA-256 fixture digests untouched)

> **Methodological Disclosure**: All timing numbers below are software execution measurements in Node/V8 and headless Chromium AudioWorklet smoke tests, **not** hardware audio driver dropout telemetry. **No human listening scores are reported or fabricated** in this repository; perceptual superiority on real human voices remains unverified until human listening sessions are conducted via Blind Listening Lab V2.

---

## 1. Baseline Preservation & Invariant Status

| Artifact / Invariant | Status | Evidence |
| --- | --- | --- |
| Default algorithm (`DEFAULT_PARAMETERS.algorithm`) | **Preserved (`'B'`)** | Verified by `src/tests/m2-3.test.ts` #1 |
| 8 Frozen M1.1 Golden Fixtures (`fixtures/golden/`) | **Bit-identical (SHA-256)** | 8/8 `EXACT` on R/R & R/O; `0.00e+0` RMS on O/O |
| 7 Historical M2.2 Mode C Fixtures (`fixtures/experimental/m2_2/`) | **Bit-identical (SHA-256)** | Verified against `benchmarks/m2_2_baseline.json` |
| 8 Experimental M2.3 C2 & BC Fixtures (`fixtures/experimental/m2_3/`) | **Deterministic (SHA-256)** | Verified by `src/tests/m2-3.test.ts` #12 |
| Automated Vitest Suites | **9/9 files, 79/79 tests PASS** | M1 + M1.1 + M2.1 + M2.2 + M2.3 |
| Mode A, B, and M2.2 Mode C codepaths | **Numerically unaltered** | Isolated `ModeC2Mask` & `HybridBCMask` modules |
| Hot-path heap allocations (`src/dsp/`) | **Zero** | Pre-allocated typed arrays verified across 300s soak |

---

## 2. Five-Algorithm Objective Comparison (`A`, `B`, `C`, `C2`, `BC`)

### 2.1 Regime 1 — Equal Nominal Amount (`amount=80%`, `adaptive=60%`, `residualPreserve=70%`, Multivariate Least-Squares Stems)

Stem orthogonality was audited via the 3×3 Gram matrix (`maxStemCrossCorr` remained `< 0.020` and linear mix reconstruction error `< -100 dBFS` across all scenarios).

| Scenario | Algo | LS Sub-Harm Atten (dB) | LS Harm Delta (dB) | LS Residual Delta (dB) | SDR vs Clean Target (dB) | Affected Bins (%) |
| --- | --- | ---: | ---: | ---: | ---: | ---: |
| `f0_2_breathy` (`f0/2` + 0.14 breath) | **A** | 8.02 | +0.10 | -1.85 | 14.49 | 68.1 |
| `f0_2_breathy` | **B** | 8.71 | -0.01 | -1.63 | 15.22 | 77.4 |
| `f0_2_breathy` | **C** | **10.49** | **-0.00** | -0.98 | **16.98** | 39.6 |
| `f0_2_breathy` | **C2** | 10.48 | **-0.00** | **-0.98** | 16.97 | **38.2** |
| `f0_2_breathy` | **BC** | 10.48 | **-0.00** | **-0.98** | 16.97 | **38.2** |
| `f0_3_breathy` (`f0/3` + 0.14 breath) | **A** | 4.04 | +0.18 | -1.38 | 10.43 | 69.8 |
| `f0_3_breathy` | **B** | 5.43 | -0.01 | -1.44 | 11.83 | 77.4 |
| `f0_3_breathy` | **C** | **9.09** | **-0.00** | -1.07 | **15.11** | 44.2 |
| `f0_3_breathy` | **C2** | 9.07 | **-0.00** | **-1.06** | 15.09 | **41.3** |
| `f0_3_breathy` | **BC** | 9.07 | **-0.00** | **-1.06** | 15.09 | **41.3** |
| `f0_3_vibrato_80c` (`f0/3` + 80c vib + breath) | **A** | 2.63 | +0.04 | -1.02 | 9.05 | 78.6 |
| `f0_3_vibrato_80c` | **B** | 3.90 | -0.65 | -1.43 | 10.01 | 98.3 |
| `f0_3_vibrato_80c` | **C** | **4.89** | -0.44 | -0.68 | **10.80** | 30.0 |
| `f0_3_vibrato_80c` | **C2** | 4.09 | **-0.00** | **-0.41** | 10.27 | **13.3** |
| `f0_3_vibrato_80c` | **BC** | 4.09 | **-0.00** | **-0.41** | 10.27 | **13.3** |
| `mixed_periodic_aperiodic` | **A** | 2.36 | +0.10 | -0.97 | 13.07 | 71.9 |
| `mixed_periodic_aperiodic` | **B** | 3.79 | -0.04 | -1.22 | 14.48 | 91.0 |
| `mixed_periodic_aperiodic` | **C** | **7.20** | -0.01 | -0.73 | **17.45** | 36.7 |
| `mixed_periodic_aperiodic` | **C2** | 6.41 | **-0.00** | **-0.60** | 16.61 | **23.6** |
| `mixed_periodic_aperiodic` | **BC** | 6.41 | **-0.00** | **-0.60** | 16.61 | **23.6** |

### 2.2 Regime 2 — Matched Sub-Harmonic Attenuation (`adaptive=0`, `residualPreserve=0`)

| Scenario (Target) | Algo | Amount (%) | Sub-Harm Atten (dB) | Harm Delta (dB) | Residual Delta (dB) | SDR (dB) | Affected Bins (%) |
| --- | --- | ---: | ---: | ---: | ---: | ---: | ---: |
| `f0_2` (10 dB) | **A** | 67.2 | 10.03 | 0.00 | -3.44 | 15.77 | 77.9 |
| `f0_2` (10 dB) | **B** | 68.8 | 9.97 | -0.02 | -2.77 | 15.87 | 78.8 |
| `f0_2` (10 dB) | **C** | 75.0 | 10.06 | -0.01 | -1.39 | **16.17** | 44.8 |
| `f0_2` (10 dB) | **C2 / BC** | 75.0 | 10.06 | -0.01 | **-1.38** | **16.17** | **43.0** |
| `f0_3` (10 dB) | **A** | 67.2 | 9.90 | 0.00 | -3.52 | 15.52 | 78.6 |
| `f0_3` (10 dB) | **B** | 75.0 | 10.09 | -0.02 | -3.13 | 15.75 | 79.1 |
| `f0_3` (10 dB) | **C** | 77.3 | 10.03 | -0.01 | -1.58 | 15.63 | 47.0 |
| `f0_3` (10 dB) | **C2 / BC** | 77.3 | 10.01 | -0.01 | **-1.56** | 15.61 | **43.8** |
| `f0_3 + 80c vib` (8 dB) | **A** | 62.5 | 8.06 | -0.22 | -3.07 | 13.93 | 85.6 |
| `f0_3 + 80c vib` (8 dB) | **B** | 71.9 | 8.01 | -1.12 | -2.97 | 12.23 | 98.7 |
| `f0_3 + 80c vib` (8 dB) | **C** | 97.7 | 8.05 | -0.67 | -1.58 | 12.48 | 32.7 |
| `f0_3 + 80c vib` (8 dB) | **C2 / BC** | 99.2 | 6.89* | **-0.01** | **-1.35** | 12.24 | **14.6** |

*\*Honest trade-off*: On wide 80-cent vibrato + `f0/3`, C2's post-smoother dynamic harmonic shield preserves primary harmonics to `-0.01 dB` (vs `-0.67 dB` for C and `-1.12 dB` for B), capping maximum `f0/3` attenuation at `6.89 dB` because bins colliding with vibrato-swept harmonics are never notched.

### 2.3 Regime 3 — Default Settings Clean Voice Transparency

| Clean Signal | Algo | RMS Error vs Dry (dBFS) | Residual Delta (dB) | Affected Bins (%) |
| --- | --- | ---: | ---: | ---: |
| `clean_vibrato_100c` | **A** | -31.91 | -0.23 | 87.8 |
| `clean_vibrato_100c` | **B** | -30.64 | -0.51 | 99.3 |
| `clean_vibrato_100c` | **C** | -49.25 | -0.02 | 1.2 |
| `clean_vibrato_100c` | **C2 / BC** | **-51.16** | **-0.01** | **0.7** |
| `clean_breathy_voice` | **A** | -50.60 | 0.00 | 72.3 |
| `clean_breathy_voice` | **B** | -47.53 | -0.03 | 88.1 |
| `clean_breathy_voice` | **C** | -65.16 | -0.00 | 6.6 |
| `clean_breathy_voice` | **C2 / BC** | **-65.98** | **-0.00** | **4.9** |

### 2.4 Dynamic Pitch-Jump Protection (`200 Hz f0/2 -> 300 Hz` New Fundamental on Stale Notch)

| Algorithm | Peak New-Harmonic Dip (dB) | Mean New-Harmonic Dip (dB) | Recovery Time |
| --- | ---: | ---: | ---: |
| **Mode B** | 3.82 | 0.97 | 8 hops (85.3 ms) |
| **Mode C (M2.2)** | 1.52 | 0.25 | 3 hops (32.0 ms) |
| **Mode C2 (M2.3)** | **0.04** | **0.00** | **1 hop (10.7 ms)** |
| **Hybrid BC (M2.3)** | **0.04** | **0.00** | **1 hop (10.7 ms)** |

Mode C2 achieves a **38× reduction** in peak residual harmonic dip (1.52 dB → 0.04 dB) and **3× faster recovery** (32.0 ms → 10.7 ms) compared to M2.2 Mode C.

---

## 3. Computational Overhead & Real-Time Performance Matrix

### 3.1 Frame Execution Time (`O/O` Backends, Non-Profiling Pass)

| Sample Rate | FFT | Mode B (ms) | Mode C (ms) | Mode C2 (ms) | Hybrid BC (ms) | Δ(C2 − C) | Δ(BC − C) | `< 0.20 ms` Target (FFT 2048) |
| ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | :---: |
| 44.1 kHz | 1024 | 0.2633 | 0.2643 | 0.2791 | 0.2728 | +0.0147 ms | +0.0085 ms | — |
| 44.1 kHz | 2048 | 0.4059 | 0.5525 | 0.6714 | 0.6050 | **+0.1190 ms** | **+0.0526 ms** | **PASS** |
| 44.1 kHz | 4096 | 0.7675 | 0.9085 | 0.9564 | 1.1583 | +0.0479 ms | +0.2498 ms | — |
| **48.0 kHz** | 1024 | 0.2058 | 0.2591 | 0.2256 | 0.2584 | -0.0334 ms | -0.0007 ms | — |
| **48.0 kHz** | **2048** | **0.4107** | **0.4827** | **0.5726** | **0.5698** | **+0.0899 ms** | **+0.0871 ms** | **PASS** |
| **48.0 kHz** | 4096 | 0.8293 | 0.9720 | 0.8715 | 0.9407 | -0.1004 ms | -0.0312 ms | — |
| 96.0 kHz | 1024 | 0.1850 | 0.2014 | 0.2261 | 0.2130 | +0.0247 ms | +0.0115 ms | — |
| 96.0 kHz | 2048 | 0.3627 | 0.4197 | 0.4100 | 0.4310 | **-0.0096 ms** | **+0.0113 ms** | **PASS** |
| 96.0 kHz | 4096 | 0.6917 | 0.7317 | 0.8312 | 0.8389 | +0.0995 ms | +0.1072 ms | — |

Isolated per-module profiled means at **48 kHz / FFT 2048 (`O/O`)**:
- `SpectralResolvability`: **0.0002 ms/frame**
- `ModeC2Mask`: **0.0399 ms/frame** (vs `SelectiveSpectralMask` 0.0284 ms → **+0.0115 ms** isolated cost)
- `HybridBCMask`: **0.0258 ms/frame** (isolated single-STFT Mode B mask + blend)

### 3.2 Streaming Quantum Matrix @ 48 kHz (`O/O`, `full` telemetry)

| Quantum (Budget) | FFT | Mode B P95 / Max (Exc) | Mode C2 P95 / Max (Exc) | Hybrid BC P95 / Max (Exc) |
| --- | ---: | --- | --- | --- |
| 64 (1.333 ms) | 2048 | 0.578 / 4.254 ms (0.09%) | 0.667 / 0.882 ms (0.00%) | 0.707 / 1.319 ms (0.00%) |
| 128 (2.667 ms) | 1024 | — | 0.327 / 0.389 ms (0.00%) | 0.343 / 0.593 ms (0.00%) |
| 128 (2.667 ms) | 2048 | — | 0.676 / 0.843 ms (0.00%) | 0.705 / 1.874 ms (0.00%) |
| 128 (2.667 ms) | 4096 | — | 1.417 / 3.690 ms (0.36%) | 1.423 / 3.678 ms (0.18%) |
| 256 (5.333 ms) | 2048 | 0.661 / 1.807 ms (0.00%) | 0.824 / 1.685 ms (0.00%) | 0.729 / 1.025 ms (0.00%) |
| 512 (10.667 ms) | 2048 | 0.682 / 0.785 ms (0.00%) | 0.800 / 4.761 ms (0.00%) | 0.920 / 7.451 ms (0.00%) |
| 1024 (21.333 ms) | 2048 | 1.287 / 1.676 ms (0.00%) | 1.613 / 1.815 ms (0.00%) | 1.645 / 2.118 ms (0.00%) |

---

## 4. 5-Minute (300-Second) Sustained Streaming Soak Test (`48 kHz`, `Q=128`, `FFT 2048`, `O/O`)

112,500 consecutive quanta (14,400,000 audio samples per algorithm) of a dynamic multi-transition vocal phrase loop:

| Algorithm | Wall Time (RT Factor) | Early P95 (ms) | Mid P95 (ms) | Late P95 (ms) | Max Spike (ms) | > 2.667 ms Exceedances | Heap Δ (MB) | NaN / Inf |
| --- | --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| **Mode B** | 15.27 s (19.65×) | 0.537 | 0.581 | 0.551 | 13.470 | 22 / 112,500 (0.0196%) | -4.45 | 0 |
| **Mode C2** | 17.54 s (17.11×) | 0.675 | 0.632 | 0.615 | 6.301 | 32 / 112,500 (0.0284%) | +5.25 | 0 |
| **Hybrid BC** | 18.07 s (16.60×) | 0.655 | 0.648 | 0.684 | 14.745 | 32 / 112,500 (0.0284%) | -2.77 | 0 |

**Findings**:
- Zero progressive performance degradation between early, mid, and late 100-second windows.
- Zero `NaN`, `Infinity`, or runaway amplitude across 43.2 million total processed samples.
- Rare isolated spikes (`0.02–0.03%` of quanta) correspond to Node/V8 runtime scheduling/GC pauses in the container and are reported unfiltered.

---

## 5. Companion Documents

- `docs/PERCEPTUAL_VALIDATION_V2.md` — Blind Listening Lab V2 methodology & safeguards
- `docs/DYNAMIC_HARMONIC_PROTECTION.md` — Mode C2 post-smoother harmonic shield design & metrics
- `docs/LOW_REGISTER_LIMITATIONS.md` — 55–220 Hz resolvability matrix & FFT 4096 recommendations
- `docs/HYBRID_BC_EVALUATION.md` — Honest evaluation of single-STFT Hybrid BC
- `docs/REAL_VOCAL_CORPUS.md` — Local real-voice manifest schema & aggregation workflow
- `docs/CPP_PORTABILITY_SPEC.md` — C++20 portability audit, memory arena, and VST3 architecture
- `docs/DSP_FREEZE_CRITERIA.md` — Objective DSP freeze readiness verdict
