# VELUDO — M2.2 Engineering & Experimental Results (`M2_2_RESULTS.md`)

All metrics below were directly measured on this codebase using `npm run typecheck`, `npm test`, `npm run build`, `npm run smoke:worklet`, and `npx tsx scripts/benchmark.ts --full` (structured artifact saved at `benchmarks/m2_2_results.json`). No results are extrapolated or simulated.

**Test Environment:** Node `v22.24.0` · `linux/x64` · 2 CPU cores · Headless Chromium via Playwright `1.66.1`.
*(Software timing figures in Node/V8 are NOT measured hardware audio dropouts.)*

---

## 1. M2.1 Preliminary Items Resolved (Section 5)

| Item | Change Implemented | Verification |
|---|---|---|
| **5.1 Lockfile hygiene** | Removed duplicate `bun.lock`; `package-lock.json` is the sole canonical npm lockfile. | `npm ci` / workspace clean |
| **5.2 `YinDifferenceFFT` DC precision** | Added conditional mean-centering when DC energy exceeds `50%` of raw energy, negative-only numerical clamp (`-1e-12` noise -> `0`), and `cumE <= 1e-28` early exit. | `src/tests/yin-precision.test.ts` (4/4 PASS) |
| **5.3 Honest timing separation** | Added explicit `TimingSource = 'high-res' \| 'low-res' \| 'unavailable'` across `Diagnostics`, `VeludoEngine`, `SweetnessProcessor`, `VeludoWorklet`, `AudioEngine`, and `DiagnosticsBar`. Removed `Date.now()` fallback completely so coarse wall-clock is never reported as high-res DSP timing. | `mode-c.test.ts` + Chromium `smoke:worklet` (`timingSource: "unavailable"` in Worklet, `"high-res"` in Node) |
| **5.4 Hardened Stage 2 Worklet smoke** | Added live `AnalyserNode` RMS probe BEFORE `muteGain(0)`, `node.onprocessorerror` failure hook, `elapsedAudioTimeSec >= 0.5s`, `diagCount >= 10` (`full`/`scalar`) and `0` (`off`), monotonic advancing `frameIndex`, and Mode C Stage 1 & Stage 2 runs. Never claims zero hardware dropouts from rAF delta. | `npm run smoke:worklet` (Stage 1 + Stage 2 PASS) |

---

## 2. Automated Verification & Fixtures Summary

- **`npm run typecheck`**: `0` errors (`tsc --noEmit`).
- **`npm test` (`vitest run`)**: **8 test files / 67 tests PASSED**:
  - `src/tests/dsp.test.ts`: 15/15 PASS (M1 acceptance baseline)
  - `src/tests/hardening.test.ts`: 14/14 PASS (M1.1 hardening)
  - `src/tests/golden.test.ts`: 1/1 PASS (all **8 frozen M1.1 golden fixtures** untouched, exact SHA-256)
  - `src/tests/yin-fft.test.ts`: 3/3 PASS
  - `src/tests/noise-floor.test.ts`: 2/2 PASS
  - `src/tests/backend-matrix.test.ts`: 3/3 PASS (all 4 backend combos `0.00e+0` vs frozen M1.1 golden fixtures)
  - `src/tests/yin-precision.test.ts`: 4/4 PASS (M2.2 Section 5.2 DC/cancellation precision)
  - `src/tests/mode-c.test.ts`: **25/25 PASS** (all 24 mandatory M2.2 Mode C criteria + Section 5.3 timing check + 7 deterministic experimental fixtures)
- **Experimental Mode C Fixtures (`fixtures/experimental/m2_2/`)**: 7 versioned fixtures + `manifest.json` (`experimental: true`, `milestone: "M2.2"`, `frozenM11GoldenUntouched: true`).

---

## 3. Mode C Computational Overhead & Real-Time Feasibility (O/O Backend)

Target for Mode C incremental frame cost at FFT 2048: **`< 0.20 ms`** vs Mode B.

### 3.1 Frame Cost & Mode C vs Mode B Delta (`formant_vowel`, 2.0 s, 3 reps, non-profiling + isolated profiling)

| Sample Rate | FFT Size | Mode B Mean (ms) | Mode C Mean (ms) | Delta `C - B` (ms) | Profiled C-Exclusive (ms) | Target `< 0.20 ms` (@ 2048) | Mode C RT Factor |
|---:|---:|---:|---:|---:|---:|---|---:|
| 44.1 kHz | 1024 | 0.2225 | 0.3043 | +0.0818 | 0.0674 | — | — |
| 44.1 kHz | **2048** | **0.4205** | **0.5205** | **+0.1000** | **0.0887** | **PASS (2.0× margin)** | — |
| 44.1 kHz | 4096 | 0.8190 | 0.9995 | +0.1805 | 0.1516 | — | — |
| 48 kHz | 1024 | 0.2261 | 0.2763 | +0.0501 | 0.0249 | — | 14.7× |
| 48 kHz | **2048** | **0.4165** | **0.5117** | **+0.0952** | **0.0950** | **PASS (2.1× margin)** | **15.8×** |
| 48 kHz | 4096 | 0.9290 | 1.0368 | +0.1079 | 0.1471 | — | 15.0× |
| 96 kHz | 1024 | 0.1913 | 0.2263 | +0.0349 | 0.0252 | — | 8.8× |
| 96 kHz | **2048** | **0.3755** | **0.3874** | **+0.0120** | **0.0300** | **PASS** | **10.0×** |
| 96 kHz | 4096 | 0.7242 | 0.7470 | +0.0228 | 0.0921 | — | 9.9× |

**Mode C Per-Module Breakdown @ 48 kHz / FFT 2048 (ms/frame):**
- `SubHarmonicLattice`: `0.0126 ms`
- `PeakTrajectoryTracker`: `0.0310 ms`
- `VibratoProtection`: `0.0057 ms`
- `RoughnessEvidence`: `0.0113 ms`
- `SelectiveSpectralMask` (kernel + smoother): `0.0344 ms`
- **Total Mode C Exclusive**: **`0.0950 ms`** (Mode A and Mode B execute `0.0000 ms` of Mode C code).

### 3.2 Mode C Streaming Quantum & Telemetry Impact @ 48 kHz (`Q = 128`, budget `2.667 ms`, 750 quanta)

| FFT Size | Telemetry Mode | Mean (ms) | P95 (ms) | P99 (ms) | Max (ms) | Exceeded (`> 2.667 ms`) |
|---:|---|---:|---:|---:|---:|---:|
| 2048 | `full` | 0.182 | 0.720 | 0.950 | 3.208 | 1/750 (0.13%, single V8 spike) |
| 2048 | `scalar` | 0.161 | 0.658 | 0.826 | 1.846 | **0/750 (0.00%)** |
| 2048 | `off` | 0.186 | 0.806 | 1.100 | 2.079 | **0/750 (0.00%)** |
| 4096 | `full` | 0.170 | 1.325 | 1.501 | 1.902 | **0/750 (0.00%)** |
| 4096 | `scalar` | 0.160 | 1.208 | 1.373 | 4.469 | 1/750 (0.13%, single V8 spike) |
| 4096 | `off` | 0.152 | 1.195 | 1.346 | 2.117 | **0/750 (0.00%)** |

Block sizes `256` (`5.333 ms`) and `512` (`10.667 ms`) at 48 kHz recorded **0/375 (0.00%)** and **0/187 (0.00%)** exceedances for Mode C across FFT 2048 & 4096.

---

## 4. Objective A vs B vs C Comparison (Matched Sub-Harmonic Attenuation, 48 kHz / FFT 2048)

All rough scenarios use deterministic orthogonal ground-truth stems (`generateCompositeWithStems`) and binary-search `amount` (`adaptive = 0`, `residualPreserve = 0`) so Mode A, Mode B, and Mode C are evaluated at **equal measured sub-harmonic attenuation**.

### 4.1 Matched-Attenuation Rough Scenarios

| Scenario | Algo | Matched Amt | Sub-Harm Atten | Harmonic Delta | Residual Breath Delta | SDR vs Clean Target | Affected Bins (`G < 0.98`) |
|---|---|---:|---:|---:|---:|---:|---:|
| **`f0/2` rough + breath (0.14)** *(target 10 dB)* | Mode A | 67.2% | 10.03 dB | +0.00 dB | -3.44 dB | 15.77 dB | 77.9% |
| | Mode B | 68.8% | 9.97 dB | -0.02 dB | -2.77 dB | 15.87 dB | 78.8% |
| | **Mode C** | 75.0% | **10.06 dB** | **-0.01 dB** | **-1.39 dB** | **16.17 dB** | **44.8%** |
| **`f0/3` rough + breath (0.14)** *(target 10 dB)* | Mode A | 67.2% | 9.90 dB | +0.00 dB | -3.52 dB | 15.52 dB | 78.6% |
| | Mode B | 75.0% | 10.09 dB | -0.02 dB | -3.13 dB | **15.75 dB** | 79.1% |
| | **Mode C** | 77.3% | **10.03 dB** | **-0.01 dB** | **-1.58 dB** | 15.63 dB | **47.0%** |
| **`f0/3` rough + 80c vibrato + breath** *(target 8 dB)* | Mode A | 62.5% | 8.04 dB | **-0.21 dB** | -1.91 dB | **13.91 dB** | 85.5% |
| | Mode B | 71.9% | 7.98 dB | -1.12 dB | -1.92 dB | 12.22 dB | 98.7% |
| | **Mode C** | 99.2% | 7.94 dB | -0.66 dB | **-0.69 dB** | 12.44 dB | **34.6%** |
| **Isolated `2.5·f0` + breath (0.14)** *(target 10 dB)* | Mode A | 67.2% | 10.02 dB | +0.01 dB | -3.32 dB | 21.59 dB | 77.9% |
| | Mode B | 68.8% | 9.96 dB | -0.01 dB | -2.66 dB | 22.17 dB | 78.8% |
| | **Mode C** | 73.4% | **10.02 dB** | **-0.00 dB** | **-0.73 dB** | **24.12 dB** | **54.9%** |

### 4.2 Clean Voice Transparency (`amount = 65%`, `adaptive = 75%`, default user settings)

| Clean Scenario | Algo | RMS Error vs Input | Mean Alpha | Residual Energy Delta | Affected Bins (`G < 0.98`) |
|---|---|---:|---:|---:|---:|
| **Clean 100c Vibrato** | Mode A | -29.63 dBFS | 0.312 | -0.29 dB | 88.3% |
| | Mode B | -28.46 dBFS | 0.312 | -0.66 dB | 99.5% |
| | **Mode C** | **-46.97 dBFS** | 0.338 | **-0.02 dB** | **1.3%** |
| **Clean Breathy Voice (0.16 pink)** | Mode A | -48.32 dBFS | 0.237 | 0.00 dB | 73.1% |
| | Mode B | -45.25 dBFS | 0.237 | -0.04 dB | 89.6% |
| | **Mode C** | **-62.88 dBFS** | 0.638 | **0.00 dB** | **7.8%** |

### 4.3 Default User Settings Comparison (`amount = 75%`, `adaptive = 75%`, `residualPreserve = 70%`)

On `f0/3` rough + 35c vibrato + 0.14 breath:
- **Mode A**: `subAtten = 2.83 dB`, `SDR = 9.18 dB`, `harmDelta = +0.13 dB`, `residDelta = -1.24 dB`, `affectedBins = 74.6%`
- **Mode B**: `subAtten = 4.28 dB`, `SDR = 10.57 dB`, `harmDelta = -0.15 dB`, `residDelta = -1.55 dB`, `affectedBins = 95.4%`
- **Mode C**: **`subAtten = 6.97 dB`**, **`SDR = 12.91 dB`**, **`harmDelta = -0.07 dB`**, **`residDelta = -1.12 dB`**, **`affectedBins = 39.5%`**

---

## 5. Honest Trade-Offs & Cases Where Mode A or Mode B Wins

1. **Wide Vibrato + Heavy Roughness (`f0/3 + 80c vibrato`)**: Mode A achieved the highest clean-target SDR (`13.91 dB` vs Mode C `12.44 dB` and Mode B `12.22 dB`) and lowest harmonic perturbation (`-0.21 dB`), and Mode C needed `99.2%` amount to reach `8 dB` sub-harmonic reduction because vibrato protection conservatively narrows the accessible inter-harmonic window. However, Mode C preserved **`+1.22 dB`** more breath and touched almost `3×` fewer bins (`34.6%` vs `85.5%–98.7%`).
2. **Dense Stationary `f0/3` SDR**: At matched `10 dB` attenuation on dense stationary `f0/3`, Mode B slightly edged Mode C in overall SDR (`15.75 dB` vs `15.63 dB`, `0.12 dB` difference) because Mode B's uniform inter-harmonic floor removes minor spectral leakage between dense `f0/3` lobes, while Mode C preserved **`+1.55 dB`** more breath noise (`-1.58 dB` vs `-3.13 dB`).
3. **Maximum Brute-Force Attenuation**: For extreme synthetic growl reduction (`> 24 dB`), Mode A remains the deepest sub-harmonic remover (`38–48 dB` at `amount = 100%`), whereas Mode C caps attenuation by design at `maxAttenuationDb` (default `24 dB`, max `36 dB`) to avoid unnatural spectral holes.
4. **Stochastic / Non-Lattice Hoarseness**: When roughness behaves purely stochastically without commensurable $f_0/2$ or $f_0/3$ partials, Mode C intentionally retreats toward neutral unless `latticeConfidence` and `selectivity` are lowered; Mode B's broader inter-harmonic mask may offer stronger attenuation on purely aperiodic hoarseness.

---

## 6. Headless Chromium AudioWorklet Verification (`npm run smoke:worklet`)

- **Stage 1 (`OfflineAudioContext`)**: Mode B and Mode C both passed with `0` processor errors, `0` non-finite samples, `8/8` pooled transferable buffers returned, accurate F0 (`220.02 Hz`), Mode C `maxModeCF03Conf = 0.9999`, `maxModeCApprovedCount = 10`, `maxModeCAffectedBinsPct = 9.12%`, and neutral-to-active delta RMS `0.0575` (Mode C) / `0.0608` (Mode B).
- **Stage 2 (Hardened Real `AudioContext`)**: `rtBFull2048`, `rtBScalar2048`, `rtBOff2048`, `rtCFull2048`, and `rtCFull4096` all verified active audio via `AnalyserNode` before `muteGain(0)` (`maxObservedOutputRms = 0.160–0.166`, `45–50` non-silent probes), `0` processor errors, `elapsedAudioTimeSec = 1.02–1.20 s`, monotonic advancing `frameIndex`, `25–31` diagnostics messages in `full`/`scalar`, `0` in `off`, and honest `timingSource: "unavailable"` inside Chromium `AudioWorkletGlobalScope`.
