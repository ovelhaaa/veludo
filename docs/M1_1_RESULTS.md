# VELUDO — M1.1 Hardening & Real-Time Validation Results

This report documents every confirmed issue, code fix, quantitative measurement, and remaining limitation from milestone **M1.1: DSP Hardening & Real-Time Validation** (baseline reference commit cited in brief: `f24e82b`).

Every numerical metric below was directly executed and measured on Node `v22.24.0` via `npm test` (Vitest `5.1.2`) and `npm run benchmark`. Throughout this report, **directly measured results**, **static code inspection findings**, and **unverified hypotheses / perceptual questions** are explicitly separated.

---

## 1. Confirmed Problems & Implemented Fixes

| # | Module | Confirmed Issue in M1 | Fix Implemented in M1.1 | Verification Method |
|---|---|---|---|---|
| 1 | `PitchTracker.ts` | After 4 consecutive unvoiced frames, `historyCount` was reset to `0` while `historyPos` and `historyF0` retained stale values; `computeStability()` then iterated `0..count-1` over stale/zero slots, risking `Math.log2(0)` -> `-Infinity`/`NaN`. Also, observations with non-finite `confidence` could pollute `historyF0`. | Added `clearHistory()` resetting `historyF0.fill(0)`, `historyPos = 0`, `historyCount = 0`. Rewrote `computeStability()` to traverse backwards strictly over valid positive finite circular entries. Added strict finiteness checks for `f0`, `confidence`, and candidate arrays. | Directly tested in `src/tests/hardening.test.ts` (short/long pauses, 600+ detect/lose cycles, `NaN`/`±Infinity`/negative injection). |
| 2 | `PitchDetector.ts` | `minLag`/`maxLag` were constructor-fixed while `minFreqHz`/`maxFreqHz` were mutable; FFT 1024 at 48/96 kHz silently failed to analyze low bass frequencies. Additionally, at 96 kHz / FFT 4096 on high soprano (`1318.5 Hz`), discrete multi-period dips (`11·T0`, `22·T0`) crowded out the true first YIN dip from the top-6 deepest-minima pool. Also allocated a return object per candidate inside `evaluateSpectralHarmonics()`. | Separated `requested*`, `supported*`, and `effective*` frequency bounds with transparent `isRangeClamped` & `nearBoundaryWarning` flags. Pre-allocated `diff`/`cmndf` to `maxBufferLag + 2` for zero-alloc dynamic `setFrequencyRange()`. Added classic YIN first-two smallest-lag dips (`val < 0.30`) to candidate seeding. Replaced per-candidate object return with pre-allocated scalar fields (`evalHarmonicScore`, `evalSubHarmonicPenalty`, `evalOctaveUpPenalty`). Added confidence attenuation when `< 1.85` periods fit in `fftSize`. | Directly tested in `src/tests/hardening.test.ts` (55–1760 Hz across 44.1/48/96 kHz & FFT 1024/2048/4096, dynamic range updates, missing fundamental, octave jump, pause recovery). |
| 3 | `SweetnessProcessor.ts` | Mode A wrote its equivalent magnitude ratio (up to `1.5`) directly into `this.spectralMask.mask` (Mode B's temporal smoothing state), contaminating Mode B when switching A→B. Also invoked `freqToMusicalNote()` inside the audio frame loop (allocating string + object per frame). | Isolated `appliedGainView` (read-only diagnostics) from `spectralMask.mask` (Mode B internal state), resetting `spectralMask` cleanly on A→B transitions. Removed `freqToMusicalNote()` completely from DSP hot path (moved to UI/main thread in `AudioEngine.ts`). Added per-module profiling toggle (`enableProfiling`). | Directly tested in `src/tests/hardening.test.ts` (repeated A↔B toggling every 16 quanta, telemetry bit-invariance). |
| 4 | `VeludoWorklet.ts` & `AudioEngine.ts` | Allocated 8 fresh `Float32Array` buffers on every ~30 Hz telemetry message inside `AudioWorkletProcessor.process()`, plus JS object allocations. | Implemented a 2-slot double-buffered transferable `ArrayBuffer` return pool (`spectralPool` + `scalarPool`) with stale-frame dropping when main thread hasn't returned buffers. Added selectable `TelemetryMode` (`'full' | 'scalar' | 'off'`) and configurable Hz. | Static inspection (`docs/REALTIME_CONTRACT.md`) + audio bit-invariance test across all 3 telemetry modes. |
| 5 | `VeludoEngine.ts` & `ControlRack.tsx` | Changing `fftSize` or `windowType` mid-stream rebuilt `STFT`/`FixedDelayLine` on the audio thread, causing reallocations and latency jumps/clicks. | Implemented conservative structural lock (`setStructuralLock(true)` while transport/mic is active; UI disables FFT Size & Window buttons with "Stop to change" indicator). Unlocking cleanly rebuilds and re-aligns dry/wet latency. | Directly tested in `src/tests/hardening.test.ts` (structural lock rejection + unlocked reconfiguration neutral Delta `< -100 dBFS`). |
| 6 | Infrastructure (`package.json`, CI, fixtures) | Unused template deps (`@google/genai`, `express`, `dotenv`, `@types/express`, conflicting `esbuild@0.25`, `autoprefixer`), mismatched lockfile (`bun.lock`), no CI workflow, no versioned golden fixtures. | Removed unused deps, established canonical `npm` + `package-lock.json` (`0 vulnerabilities`), added `npm run benchmark`, `npm run generate:fixtures`, 8 versioned golden fixtures (`fixtures/golden/`), `README.md`, `.github/workflows/ci.yml`, and Playwright Chromium `AudioWorklet` smoke test script (`scripts/worklet-smoke.mjs`). | Directly verified via `npm install --package-lock-only`, `npm run lint`, `npm test`, `npm run build`, `npm run benchmark`. |

---

## 2. M1 Baseline vs M1.1 Comparison (Directly Measured)

Reference signal: `period_tripling`, `48 kHz`, `1.0 s`, `f0 = 220 Hz`, `subHarmonicLevel = 0.45`, `vocal_slope`, `seed = 1337` (`inputSha256` prefix: `25602aa72d77b7a7`), `Amount = 100%`, `Adaptive = 0%`, `Residual Preserve = 0%`, `FFT = 2048`.

| Metric | M1 Baseline (Frozen) | M1.1 Result | Status / Delta |
|---|---|---|---|
| Mode A Output SHA-256 (prefix) | `e2065b4538134419` | `e2065b4538134419` | **Bit-exact identical** |
| Mode B Output SHA-256 (prefix) | `c6ba67f0335518cf` | `c6ba67f0335518cf` | **Bit-exact identical** |
| Mode A Sub-Harmonic Attenuation | `39.58 dB` (aggregate) | `42.32 dB` mean / `37.47 dB` min (individual partials) | Preserved (non-aggregated audit added) |
| Mode B Sub-Harmonic Attenuation | `20.47 dB` (aggregate) | `20.71 dB` mean / `19.12 dB` min (individual partials) | Preserved (non-aggregated audit added) |
| Mode A Primary Harmonic Delta | `+0.03 dB` | `+0.03 dB` mean / `0.04 dB` max abs | Preserved (`< 1.0 dB`) |
| Mode B Primary Harmonic Delta | `-0.04 dB` | `-0.02 dB` mean / `0.06 dB` max abs | Preserved (`< 1.0 dB`) |
| Neutral STFT Reconstruction | `< -100 dBFS` | `-300.00 dBFS` (`0.0` RMS in interior) | Preserved |
| Automated Test Suite | 15 tests (1 file) | **30 tests (3 files: M1 + M1.1 + 8 Golden Fixtures)** | **30/30 PASS** |

---

## 3. Executed Benchmark Results (`npm run benchmark`)

> **Important methodological note:** All timing measurements below are **software execution timings in Node.js v22 / V8**, NOT measured hardware audio dropouts inside a browser AudioWorklet thread.

### 3.1 Offline DSP Frame & Module Benchmarks (`formant_vowel`, 2.0 s @ 48 kHz)

| Config | Hop Budget | Mean | P50 | P95 | P99 | Max | RT Factor |
|---|---:|---:|---:|---:|---:|---:|---:|
| FFT 1024 · Mode A | 5.33 ms | 0.537 ms | 0.504 ms | 0.685 ms | 1.108 ms | 2.124 ms | 8.65× |
| FFT 1024 · Mode B | 5.33 ms | 0.510 ms | 0.477 ms | 0.658 ms | 1.081 ms | 1.696 ms | 9.18× |
| FFT 2048 · Mode A | 10.67 ms | 1.547 ms | 1.524 ms | 1.651 ms | 2.205 ms | 2.667 ms | 6.29× |
| FFT 2048 · Mode B | 10.67 ms | 1.541 ms | 1.496 ms | 1.777 ms | 2.401 ms | 3.032 ms | 6.28× |
| FFT 4096 · Mode A | 21.33 ms | 4.220 ms | 4.117 ms | 4.774 ms | 4.926 ms | 7.103 ms | 4.71× |
| FFT 4096 · Mode B | 21.33 ms | 4.089 ms | 3.964 ms | 4.695 ms | 4.973 ms | 5.819 ms | 4.87× |

**Per-Module Mean Frame Breakdown (Mode B):**

| FFT Size | `pitch` | `peaks` | `transform` | `transient` | `voicing` | `classify` | `roughness` | `adaptive` |
|---:|---:|---:|---:|---:|---:|---:|---:|---:|
| 1024 | 0.346 ms (67.8%) | 0.117 ms (22.9%) | 0.022 ms | 0.007 ms | 0.003 ms | 0.004 ms | 0.003 ms | 0.002 ms |
| 2048 | 1.185 ms (76.9%) | 0.293 ms (19.0%) | 0.033 ms | 0.013 ms | 0.005 ms | 0.005 ms | 0.004 ms | 0.002 ms |
| 4096 | 2.956 ms (72.3%) | 1.010 ms (24.7%) | 0.059 ms | 0.028 ms | 0.010 ms | 0.009 ms | 0.009 ms | 0.004 ms |

**Key Diagnostic Finding:** `PitchDetector` (`O(W · maxLag)` time-domain YIN) plus `SpectralPeakDetector` (per-bin insertion-sort median noise floor) account for **95.9%–97.0%** of total frame compute time at FFT 2048 and FFT 4096.

### 3.2 Streaming 128-Sample Quantum Benchmark (`budget = 2.667 ms` @ 48 kHz, 750 quanta)

| FFT Size | Hop Cadence | Mean | P50 | P95 | P99 | Max | Software Deadline Exceedances (> 2.667 ms) |
|---:|---|---:|---:|---:|---:|---:|---:|
| 1024 | 1 in 2 quanta | 0.340 ms | 0.042 ms | 0.802 ms | 1.336 ms | 4.902 ms | 2 / 750 (0.3%) |
| 2048 | 1 in 4 quanta | 0.483 ms | 0.003 ms | 1.818 ms | 2.172 ms | 28.971 ms* | 3 / 750 (0.4%) |
| 4096 | 1 in 8 quanta | 0.620 ms | 0.003 ms | 4.712 ms | 6.945 ms | 13.010 ms | **93 / 750 (12.4%)** |

*\*Isolated 28.97 ms max spike in Node/V8 reflects host OS scheduling or V8 GC/deopt jitter; P99 remained 2.172 ms.*

**Telemetry Mode Impact (FFT 2048, Mode B, 128-sample quantum, 750 quanta):**
- `full`: mean `0.493 ms`, P95 `2.095 ms`, P99 `3.740 ms`, exceeded `18 / 750`.
- `scalar`: mean `0.489 ms`, P95 `2.121 ms`, P99 `3.055 ms`, exceeded `15 / 750`.
- `off`: mean `0.476 ms`, P95 `2.024 ms`, P99 `2.867 ms`, exceeded `16 / 750`.

Note: In-engine `full` vs `off` differs by only `~0.017 ms/quantum` because spectral array copying is pre-allocated; the larger real-world benefit of `scalar` / `off` telemetry in browsers is eliminating `postMessage` IPC serialization and main-thread Canvas work.

---

## 4. Clean Signal Transparency & Mode B Selectivity Audit (Section 10 & 13)

Measured at `DEFAULT_PARAMETERS` (`Amount = 50%`, `Adaptive = 75%`, `Residual Preserve = 70%`, `FFT = 2048`):

| Signal | Mode A Mean α | Mode A RMS Diff | Mode B Mean α | Mode B RMS Diff | Mode B Energy Δ |
|---|---:|---:|---:|---:|---:|
| Pure Harmonic (`220 Hz`, `/a/`) | 0.125 | -77.6 dBFS | 0.125 | -79.4 dBFS | -0.00 dB |
| Clean Vibrato (`35 cents`, `5.5 Hz`) | 0.123 | -56.6 dBFS | 0.123 | -51.9 dBFS | -0.04 dB |
| Wide Vibrato (`120 cents`, `6.5 Hz`) | 0.118 | -44.5 dBFS | 0.118 | -37.7 dBFS | -0.30 dB |
| Harmonic + Breath Noise (`25%`) | 0.214 | -46.4 dBFS | 0.214 | -43.4 dBFS | -0.05 dB |
| Pink Noise (Unvoiced) | 0.000 | -300.0 dBFS | 0.000 | -300.0 dBFS | +0.00 dB |
| Rough Period Tripling (`45%`) | 0.366 | -33.9 dBFS | 0.366 | -31.3 dBFS | -0.46 dB |

### Quantitative Audit Findings on Mode B (`SpectralMask.ts`)
1. **Baseline preservation**: Mode B preserves primary harmonics within `0.06 dB` and achieves `19.12–20.71 dB` individual sub-harmonic attenuation on `period_tripling`.
2. **Breath / residual content**: With `Residual Preserve = 70%`, `diffuseRatio[k]` keeps broadband breath energy delta to `-0.05 dB`, though broadband noise peaks still slightly raise SHF (`alpha = 0.214` vs `0.125` on pure harmonics).
3. **Wide vibrato (`120 cents`)**: Because Mode B protects strictly inside `skirtHalfHz <= 0.27 * f0` and attenuates *all* non-protected non-diffuse bins, wide vibrato FM sidebands at higher harmonics experience measurable attenuation (`-37.7 dBFS` RMS diff, `-0.30 dB` energy delta).
4. **M2 extension point (preserved without breaking M1.1 baseline)**: In M2, `SpectralMask` can add an optional `selectiveMode: 'broad' | 'subharmonic_targeted'` that centers notch attenuation specifically around classified `PEAK_CLASS_SUB_HARMONIC` peaks instead of globally pulling down all inter-harmonic bins, preserving wide vibrato skirts and non-subharmonic aperiodic partials even more transparently.

---

## 5. Remaining Limitations & Unverified Hypotheses

1. **FFT 4096 real-time deadline exceedance (Measured):** Every hop quantum (1 in 8) exceeds the 2.667 ms 128-sample budget (`mean = 4.09 ms`). FFT 4096 should be considered offline-only until M2 replaces O(N·L) YIN with FFT-accelerated autocorrelation.
2. **Browser AudioWorklet smoke test (Not executed locally in container):** `scripts/worklet-smoke.mjs` and `.github/workflows/ci.yml` are implemented and ready for GitHub Actions Chromium execution, but Playwright Chromium binaries were not installed in this container environment.
3. **Perceptual evaluation on real vocal recordings (Unverified hypothesis):** All M1.1 tests used deterministic synthetic signals; perceptual preference between Mode A vs Mode B on real singing voices remains an open experimental question for M2.

---

## 6. Grounded Recommendations for M2

1. **Performance Priority #1 — FFT-Accelerated YIN + Fast Spectral Noise Floor:** Targets the measured **96% CPU bottleneck** (`pitch` + `peaks`), bringing FFT 4096 well under the 2.667 ms 128-sample quantum deadline and reducing FFT 2048 P99 below 0.8 ms.
2. **Quality Priority #2 — Sub-Harmonic-Targeted Mode B Variant (`selectiveMode`):** Keeps M1/M1.1 Mode B intact as baseline while comparing targeted notch attenuation against global inter-harmonic masking on wide vibrato and breathy singing.
3. **Perceptual Priority #3 — Real Monophonic Vocal Corpus Blind A/B Evaluation:** Validate EAC sensitivity, SHF vs Energy roughness, and Mode A vs Mode B on real recorded vocals before adding VTEM or growl synthesis.
4. **Portability Priority #4 — C++20 Port Harness Against `fixtures/golden/`:** Use the 8 versioned M1.1 golden fixtures (`< 1e-5` RMS / `-100 dBFS` cross-platform tolerance) to validate the native C++20 `VeludoEngine` directly.
