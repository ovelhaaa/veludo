# VELUDO — DSP Freeze Criteria & Readiness Assessment (M2.4)

**Assessment Date**: 2026-12-28  
**Engineering Reference Freeze Verdict**: **READY — SAFE TO BEGIN M3 C++20 PHASE 1 CORE (`VeludoDspEngine` + Modes B & C2)**  
**Product Sound Freeze Verdict**: **HELD — 0 REAL HUMAN LISTENING TRIALS EXECUTED (Mode B remains default)**

See also [`DSP_FREEZE_MANIFEST.md`](./DSP_FREEZE_MANIFEST.md) and [`NATIVE_PORT_PLAN.md`](./NATIVE_PORT_PLAN.md).

---

## 1. Objective Freeze Checklist

| # | Criterion | Status | Verified Evidence |
| --- | --- | :---: | --- |
| 1 | Exact neutrality (`amount=0`, `bypass=true`) `< -100 dBFS` across all modes (`A, B, C, C2, BC`) | **MET** | `dsp.test.ts`, `mode-c.test.ts`, `m2-3.test.ts` #2, `fixtures/interop/v1/` |
| 2 | 100% historical fixture parity: `8/8` M1.1 golden + `7/7` M2.2 + `8/8` M2.3 (exact SHA-256) | **MET** | `golden.test.ts`, `backend-matrix.test.ts`, `m2-3.test.ts`, `m2-4.test.ts` #1 |
| 3 | Determinism, block-size invariance (`64..1024`), offline/streaming parity, telemetry invariance | **MET** | `dsp.test.ts`, `hardening.test.ts`, `mode-c.test.ts`, `m2-3.test.ts`, `m2-4.test.ts` |
| 4 | Dynamic harmonic protection verified in **both mask domain and reconstructed output audio** (`Mode C2`) | **MET** | `200 Hz f0/2 -> 300 Hz`: mask dip `3.82 B / 1.52 C -> 0.04 dB C2`; **reconstructed audio** peak F0 dip `3.99 dB B / 1.52 dB C -> 0.07 dB C2`, audio recovery `72 ms B / 30 ms C -> <= 5 ms C2`, attack droop `-0.02 dB`, transition RMS `-42.63 dB`, click ratio `1.001` (`m2-4.test.ts`) |
| 5 | Low-register physical limitation quantified & guarded without auto-FFT switching + latency profiles | **MET** | `SpectralResolvability` + `55–220 Hz` matrix + Low Latency/Studio/High Res profiles (`LOW_REGISTER_LIMITATIONS.md`) |
| 6 | Computational budget (`Δ(C2 - C) < 0.20 ms` and `Δ(BC - C) < 0.20 ms` @ 48 kHz / FFT 2048) | **MET** | `Δ(C2 - C) = +0.0899 ms`, `Δ(BC - C) = +0.0871 ms` (`benchmarks/m2_3_results.json`); M2.4 `benchmark:quick` confirms `19.7× RT` (B) / `11.0–12.9× RT` (C2) |
| 7 | Sustained `>= 5-minute` continuous streaming stability (zero drift, zero NaN, bounded heap) | **MET** | 300s (112,500 quanta) soak PASS for B, C2, BC (`0` NaN across 43.2M samples) |
| 8 | Chromium AudioWorklet live integration smoke test across Modes `B, C, C2, BC` | **MET** | `npm run smoke:worklet` Stage 1 & Stage 2 (0 errors in M2.4) |
| 9 | Canonical parameter contract & C++20 numeric/RT/channel specs | **MET** | `contracts/parameters.v1.json` (30 params; 3 doc inconsistencies fixed: `amount=50`, `roughnessMetric='shf'`, `minPitchHz=[50,250]`), `CPP_PORTABILITY_SPEC.md`, `REALTIME_CONTRACT.md`, `PLUGIN_CHANNEL_STRATEGY.md` |
| 10 | Language-independent binary interop fixtures for C++20 parity harness | **MET** | `fixtures/interop/v1/`: **20 raw `f32le` fixtures** + JSON + SHA-256 (`2.878 MB`), 20/20 bit-identical via `npm run verify:interop-fixtures` |
| 11 | Methodologically hardened perceptual lab (4 protocols, non-monotonic search, active exposure) | **MET** | `veludo-m24-blind-listening-v3`, active-playback exposure gating, unheard-slot rejection, `complete` vs `partial` aggregation (`m2-4.test.ts`, `PERCEPTUAL_VALIDATION_V2.md`) |
| 12 | Full automated test suite green | **MET** | `npm test`: **10 suites / 88 tests PASS** (`typecheck` 0 errors, `build` PASS) |
| 13 | **Blind human perceptual validation on real singing voices** (`>= 10` complete trials across real vocal corpus) | **OPEN (PRODUCT BLOCKER)** | **0 human trials conducted in repository.** Blind Listening Lab (`v3`) & `VocalCorpusCatalog` are ready; real human sessions must be executed before Product Sound Freeze. |
| 14 | **Default algorithm promotion decision** (`B` vs `C2` vs `BC`) backed by human listening evidence | **OPEN (PRODUCT BLOCKER)** | Mode B remains default. Do not promote `C2` or `BC` solely on synthetic stems. |
| 15 | **Final disposition of `Hybrid BC` & `Mode A` in shipping VST3 product** | **OPEN** | C++ Phase 1 ports shared DSP + Mode B + Mode C2; Mode A/C/BC remain optional Phase 2/lab items pending real vocal trials (`NATIVE_PORT_PLAN.md`). |

---

## 2. Explicit Two-Stage Freeze Policy (M2.4)

### 2.1 Engineering Reference Freeze — **READY TODAY**
Frozen at `VELUDO_DSP_VERSION = 2.4.0-m2.4-freeze-candidate` (`docs/DSP_FREEZE_MANIFEST.md`):
- Canonical 30-parameter contract (`contracts/parameters.v1.json`)
- Shared DSP core (`STFT`, `FFT`, `RingBuffer`, `FixedDelayLine`, `YinDifferenceFFT`, `NoiseFloorOptimized`, `PitchTracker`, `SpectralPeakDetector`, `HarmonicClassifier`, `RoughnessEstimator`, `TransientDetector`, `AdaptiveController`, `ResidualPreserver`)
- All 5 reference algorithms (`A`, `B`, `C`, `C2`, `BC`) numerically frozen and verified across 23 historical fixtures + 20 language-independent binary interop fixtures (`fixtures/interop/v1/`)
- **Authorized Next Step (M3 Phase 1)**: Implement C++20 `veludo::dsp::VeludoDspEngine` (shared DSP + Mode B + Mode C2) and verify `< -90 dBFS` RMS / `< 1e-4` max-abs parity against `fixtures/interop/v1/` (`docs/NATIVE_PORT_PLAN.md`).

### 2.2 Product Sound Freeze — **HELD PENDING HUMAN PERCEPTUAL VALIDATION**
Before tagging a shipping product sound freeze (`v1.0-product-sound-freeze`) or changing the default algorithm from Mode B:
1. Assemble a local real-voice evaluation set using `docs/vocal_corpus_manifest.template.json` covering clean, breathy, vibrato, mild/moderate roughness, growl/fry, low-register bass, high soprano, melisma, and consonant-heavy takes.
2. Conduct blinded listening sessions in **Blind Listening Lab (`v3`)** comparing `B` vs `C2` (and `BC`/`A` as needed) across `equal_amount`, `matched_delta_energy`, and `perceptually_matched` protocols (using `matched_subharmonic_attenuation` strictly on separated ground-truth stems).
3. Aggregate real JSON session exports with `aggregateListeningSessions()` (`>= 10` **complete** trials, separating `complete` vs `partial` and never mixing legacy `matched_attenuation` with `matched_subharmonic_attenuation`).
4. Based on real human ratings, decide whether to keep Mode B or promote Mode C2 as default, finalize default parameter values, and determine whether `Hybrid BC` merits inclusion in the shipping VST3 build.
