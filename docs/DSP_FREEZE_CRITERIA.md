# VELUDO — DSP Freeze Criteria & Readiness Assessment (M2.3)

**Assessment Date**: 2026-12-27  
**Verdict**: **ENGINEERING CANDIDATE READY — FULL DSP FREEZE HELD PENDING REAL HUMAN VOCAL LISTENING VALIDATION**

---

## 1. Objective Freeze Checklist

| # | Criterion | Status | Verified Evidence |
| --- | --- | :---: | --- |
| 1 | Exact neutrality (`amount=0`, `bypass=true`) `< -100 dBFS` across all modes (`A, B, C, C2, BC`) | **MET** | `dsp.test.ts`, `mode-c.test.ts`, `m2-3.test.ts` #2 |
| 2 | 100% frozen M1.1 golden fixture parity (`8/8`) & historical M2.2 fixture parity (`7/7`) | **MET** | `golden.test.ts`, `backend-matrix.test.ts`, `m2-3.test.ts` #1 (exact SHA-256) |
| 3 | Determinism, block-size invariance (`64..1024`), offline/streaming parity, telemetry invariance | **MET** | `dsp.test.ts`, `hardening.test.ts`, `mode-c.test.ts`, `m2-3.test.ts` #4 |
| 4 | Dynamic harmonic protection during rapid F0 jumps & wide vibrato (`Mode C2`) | **MET** | Peak new-harmonic dip cut `1.52 dB -> 0.04 dB` (38×); recovery `32.0 ms -> 10.7 ms` |
| 5 | Low-register physical limitation quantified & guarded without auto-FFT switching | **MET** | `SpectralResolvability` + `55–220 Hz` matrix across FFT `1024/2048/4096` (`LOW_REGISTER_LIMITATIONS.md`) |
| 6 | Computational budget (`Δ(C2 - C) < 0.20 ms` and `Δ(BC - C) < 0.20 ms` @ 48 kHz / FFT 2048) | **MET** | `Δ(C2 - C) = +0.0899 ms`, `Δ(BC - C) = +0.0871 ms` (`benchmarks/m2_3_results.json`) |
| 7 | Sustained `>= 5-minute` continuous streaming stability (zero drift, zero NaN, bounded heap) | **MET** | 300s (112,500 quanta) soak PASS for B, C2, BC (`0` NaN across 43.2M samples) |
| 8 | Chromium AudioWorklet live integration smoke test across Modes `B, C, C2, BC` | **MET** | `npm run smoke:worklet` Stage 1 & Stage 2 |
| 9 | C++20 portability audit, zero hot-path allocations, POD schema & VST3 parity spec | **MET** | `docs/CPP_PORTABILITY_SPEC.md`, `telemetrySchema.json` v2.3.0 |
| 10 | **Blind human perceptual validation on real singing voices** (`>= 10` trials across diverse real vocal corpus) | **OPEN (BLOCKER)** | **0 human trials conducted in repository.** Blind Listening Lab V2 & `VocalCorpusCatalog` are ready; real human sessions must be executed before final freeze. |
| 11 | **Default algorithm promotion decision** (`B` vs `C2` vs `BC`) backed by human listening evidence | **OPEN (BLOCKER)** | Mode B remains default. Do not promote `C2` or `BC` solely on synthetic stems. |
| 12 | **Decision on retaining or dropping `Hybrid BC` before C++20 port** | **OPEN** | Synthetic benefit is narrow (`glottal_jitter` only); keep opt-in experimental until real hoarse vocal trials decide its fate. |

---

## 2. Explicit Freeze Recommendation

### What IS Ready to Freeze Today
- **Core STFT / WOLA / PDC / RingBuffer / Parameter Smoothing Engine** (`src/dsp/core/`, `src/dsp/engine/`)
- **Optimized Backends (`O/O`)**: FFT-accelerated YIN (`YinDifferenceBackend`) and sliding order-statistic Noise Floor (`NoiseFloorBackend`)
- **Reference Algorithms**: Mode A (Reference), Mode B (Default), Mode C (M2.2 canonical baseline)
- **Dynamic Protection & Resolvability Modules**: `SpectralResolvability` and `ModeC2Mask` as the primary selective-processing candidate for human perceptual comparison.

### What Must Happen Before Declaring Final DSP Freeze & Starting C++20 / VST3 (M3)
1. Assemble a local real-voice evaluation set using `docs/vocal_corpus_manifest.template.json` covering clean, breathy, vibrato, mild/moderate roughness, growl/fry, low-register bass, high soprano, melisma, and consonant-heavy takes.
2. Conduct blinded listening sessions in **Blind Listening Lab V2** comparing `B` vs `C2` vs `BC` (and `A` as anchor) across `equal_amount` and `matched_attenuation` protocols.
3. Aggregate real JSON session exports with `aggregateListeningSessions()` (`>= 10` trials, multiple evaluators if possible).
4. Based on real human ratings:
   - Confirm whether `Mode C2` perceptually outperforms `Mode B` on real rough singing voices without introducing metallic or choppy artifacts.
   - Decide whether `Hybrid BC` provides meaningful audible benefit on real aperiodic hoarseness or should be retired before C++20 porting to minimize native code complexity.
   - Lock final default parameters and tag `v1.0-dsp-freeze`, then begin the C++20 core & VST3 wrapper using `docs/CPP_PORTABILITY_SPEC.md`.
