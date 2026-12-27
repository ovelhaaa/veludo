# VELUDO — M2.1 DSP Performance Optimization Results

Reference baseline commit: `86d1bfaf4c7820ac1496edaf66a5406d6052e119` (VELUDO M1.1).  
Benchmark machine: Linux x64, 2 vCPU cores, Node.js `v22.24.0` (V8).  
Full raw benchmark export: [`benchmarks/m2_1_results.json`](../benchmarks/m2_1_results.json).

---

## 1. Executive Summary

M2.1 resolved the M1.1.1 CI/AudioWorklet smoke-test gaps and eliminated the two dominant DSP bottlenecks identified in M1.1 (`PitchDetector` direct YIN + `SpectralPeakDetector` insertion-sort noise floor, previously `95–97%` of FFT 2048/4096 frame cost), while preserving Mode A, Mode B, and all 8 frozen M1.1 Golden Fixtures with **`0.00e+0` RMS difference**:

| Configuration (`48 kHz`, Mode B) | M2.1 `R/R` Mean | M2.1 `O/O` Mean | Speedup | RT Factor (`R/R` → `O/O`) | 128-q Exceedances (`R/R` → `O/O`) |
|---|---:|---:|---:|---:|---:|
| **FFT 1024** (`H=256`, budget `2.667 ms`) | `0.565 ms` | **`0.213 ms`** | **2.66×** | `8.41× → 18.84×` | `2/750 (0.27%) → 1/750 (0.13%)` |
| **FFT 2048** (`H=512`, budget `2.667 ms`) | `2.009 ms` | **`0.416 ms`** | **4.83×** | `4.93× → 18.75×` | `27/750 (3.60%) → 0/750 (0.00%)` |
| **FFT 4096** (`H=1024`, budget `2.667 ms`) | `5.215 ms` | **`0.787 ms`** | **6.63×** | `3.85× → 19.08×` | `93/750 (12.40%) → 1/750 (0.13%)*` |

*\*At 48 kHz / FFT 4096 (`O/O`), `scalar` and `off` telemetry achieved **`0 / 750 (0.00%)`** deadline exceedances (`P99 = 1.200 ms`, `max = 1.728 ms` vs `2.667 ms` budget); `full` telemetry had a single V8 jitter spike (`max = 2.726–2.772 ms`, `P99 = 1.277–1.428 ms`).*

At **96 kHz** (Mode B), `O/O` achieved a **`4.99×`** speedup at FFT 2048 (`1.940 → 0.388 ms`, **`0/1500`** exceeded vs `375/1500` in `R/R`) and a **`9.42×`** speedup at FFT 4096 (`6.973 → 0.740 ms`, RT `1.5× → 9.8×`).

All 10 default-promotion criteria (Section 6 below) were satisfied; **`DEFAULT_PARAMETERS` now defaults to `pitchBackend: 'optimized'` and `noiseFloorBackend: 'optimized'`**, while `'reference'` remains selectable for A/B verification and regression auditing.

---

## 2. M1.1.1 Preliminary Gate — CI, Telemetry Schema & Worklet Smoke Test

Before beginning DSP optimization, all M1.1.1 issues were resolved:

1. **Reproducible Playwright CI Setup:**
   - Added `playwright` as a `devDependency` in `package.json`, synchronized `package-lock.json`, and updated `.github/workflows/ci.yml` to run `npx playwright install --with-deps chromium` (no implicit global installs or `--yes` downloads).
2. **Centralized Telemetry Protocol Schema:**
   - Created `src/dsp/engine/telemetrySchema.json` + `src/dsp/engine/TelemetryProtocol.ts` as the single source of truth shared by `VeludoWorklet.ts`, `AudioEngine.ts`, and `scripts/worklet-smoke.mjs` (`scalarBuffer`, `spectralBuffer`, `scalarIndex` 0–30, `spectralOffsets`, `POOL_SIZE = 2`, `sync`/`syncAck` handshake).
3. **Complete Quantum Timing & Honest Clock Unavailability Handling:**
   - Fixed `VeludoWorklet.ts` to measure total `process()` duration **including** `emitPooledDiagnostics()` (`quantumDspMs`, `quantumTelemetryMs`, `quantumLastMs` total, `quantumMaxMs`, `quantumDeadlineExceeded`, `timingAvailable`).
   - **Empirical Chromium Finding:** Real Headless Chromium testing confirmed that `performance.now()` is **not exposed** inside `AudioWorkletGlobalScope` (`timingAvailable: false`). When unavailable, `VeludoWorklet` explicitly reports `timingAvailable: false` and `NaN` timing fields, and `DiagnosticsBar.tsx` displays **`Clock N/A`** rather than masking unavailable timing as `0.00 ms`.
4. **Two-Stage Real Headless Chromium Verification (`npm run smoke:worklet`):**
   - **Stage 1 (`OfflineAudioContext` — DSP & IPC):** Explicitly does **not** claim real-time deadline compliance. Verifies worklet module load, `sync`/`syncAck`, neutral vs active DSP delta (`paramChangeDeltaRms = 0.06076`), F0 tracking (`220.019 Hz` on 220 Hz input), zero non-finite samples, `'full'` vs `'scalar'` vs `'off'` payloads (`8` spectralBuffers, `8` null spectralBuffers, `0` messages), and true buffer-pool return round-trips via deterministic `ctx.suspend()` checkpoints (`buffersSentCount === 8`, `buffersReturnedCount === 8`).
   - **Stage 2 (Real `AudioContext` — Sustained Streaming Check @ 48 kHz):** Verified sustained real-time audio graph streaming for both `FFT 2048` and `FFT 4096` under `'full'` and `'off'` telemetry:
     - `FFT 2048 full`: `26` diagnostics frames delivered, `0` dropped visual frames, `maxRafDeltaMs = 16.67 ms`.
     - `FFT 2048 off`: `0` diagnostics frames delivered, `maxRafDeltaMs = 16.67 ms`.
     - `FFT 4096 full`: `30` diagnostics frames delivered, `0` dropped visual frames, `maxRafDeltaMs = 33.33 ms`.
     - `FFT 4096 off`: `0` diagnostics frames delivered, `maxRafDeltaMs = 33.33 ms`.

---

## 3. Complete 4-Way Backend Matrix Benchmarks

All measurements executed via `npm run benchmark:full` (`2.0 s` `formant_vowel`, `3` repetitions per cell after warmup; frame timing measured in non-profiling pass, module breakdown measured in dedicated profiling pass).

### 3.1 48 kHz — Mode B (`Adaptive Spectral Mask`)

| FFT | Backend | Mean (ms) | P50 (ms) | P95 (ms) | P99 (ms) | Max (ms) | RT Factor | Speedup vs R/R | `peaks` (ms) | `pitch` (ms) | Other DSP (ms) |
|---:|---|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|
| `1024` | `R/R` | `0.565` | `0.547` | `0.643` | `0.795` | `2.834` | `8.41×` | `1.00×` | `0.113` | `0.433` | `0.028` |
| `1024` | `O/R` | `0.247` | `0.237` | `0.285` | `0.368` | `1.585` | `16.92×` | `2.29×` | `0.112` | `0.101` | `0.029` |
| `1024` | `R/O` | `0.544` | `0.509` | `0.671` | `1.081` | `2.684` | `8.67×` | `1.04×` | `0.075` | `0.446` | `0.030` |
| `1024` | **`O/O`** | **`0.213`** | **`0.196`** | **`0.269`** | **`0.447`** | `3.060` | **`18.84×`** | **`2.66×`** | **`0.083`** | **`0.109`** | `0.032` |
| `2048` | `R/R` | `2.009` | `1.919` | `2.539` | `3.110` | `9.740` | `4.93×` | `1.00×` | `0.288` | `1.555` | `0.059` |
| `2048` | `O/R` | `0.547` | `0.507` | `0.705` | `1.169` | `2.379` | `15.26×` | `3.68×` | `0.288` | `0.188` | `0.062` |
| `2048` | `R/O` | `1.883` | `1.756` | `2.557` | `3.080` | `6.728` | `5.24×` | `1.07×` | `0.165` | `1.697` | `0.072` |
| `2048` | **`O/O`** | **`0.416`** | **`0.376`** | **`0.601`** | **`0.923`** | `1.687` | **`18.75×`** | **`4.83×`** | **`0.172`** | **`0.204`** | `0.064` |
| `4096` | `R/R` | `5.215` | `5.236` | `5.754` | `6.249` | `6.824` | `3.85×` | `1.00×` | `1.042` | `3.971` | `0.120` |
| `4096` | `O/R` | `1.488` | `1.450` | `1.814` | `2.123` | `2.289` | `11.77×` | `3.50×` | `0.992` | `0.346` | `0.104` |
| `4096` | `R/O` | `4.553` | `4.381` | `5.344` | `6.932` | `18.138` | `4.38×` | `1.15×` | `0.347` | `4.185` | `0.125` |
| `4096` | **`O/O`** | **`0.787`** | **`0.729`** | **`1.118`** | **`1.482`** | `1.964` | **`19.08×`** | **`6.63×`** | **`0.313`** | **`0.355`** | `0.109` |

### 3.2 48 kHz — Mode A (`Reference Harmonic Reconstruction`)

| FFT | `R/R` Mean (ms) | `O/O` Mean (ms) | `O/O` P99 (ms) | RT Factor (`R/R` → `O/O`) | Speedup |
|---:|---:|---:|---:|---:|---:|
| `1024` | `0.598` | **`0.221`** | `0.382` | `7.94× → 18.36×` | **2.71×** |
| `2048` | `1.907` | **`0.408`** | `0.668` | `5.19× → 19.18×` | **4.68×** |
| `4096` | `5.208` | **`0.801`** | `1.433` | `3.88× → 18.79×` | **6.50×** |

### 3.3 44.1 kHz & 96 kHz — Mode B Summary (`R/R` vs `O/O`)

| Sample Rate | FFT | `R/R` Mean (ms) | `O/O` Mean (ms) | `O/O` P99 (ms) | `O/O` `peaks` (ms) | `O/O` `pitch` (ms) | RT (`R/R` → `O/O`) | Speedup |
|---:|---:|---:|---:|---:|---:|---:|---:|---:|
| `44.1 kHz` | `1024` | `0.630` | **`0.210`** | `0.349` | `0.073` | `0.102` | `8.21× → 20.97×` | **3.00×** |
| `44.1 kHz` | `2048` | `1.790` | **`0.390`** | `0.700` | `0.148` | `0.169` | `6.01× → 21.69×` | **4.59×** |
| `44.1 kHz` | `4096` | `4.912` | **`0.779`** | `1.264` | `0.345` | `0.380` | `4.43× → 21.02×` | **6.31×** |
| `96 kHz` | `1024` | `0.606` | **`0.193`** | `0.447` | `0.079` | `0.096` | `3.9× → 10.1×` | **3.15×** |
| `96 kHz` | `2048` | `1.940` | **`0.388`** | `0.809` | `0.148` | `0.187` | `2.5× → 9.8×` | **4.99×** |
| `96 kHz` | `4096` | `6.973` | **`0.740`** | `1.823` | `0.256` | `0.354` | `1.5× → 9.8×` | **9.42×** |

### 3.4 Streaming Quantum Budgets (64 / 128 / 256 / 512 samples) & Telemetry Impact

Measured in Node/V8 streaming simulation (software timings, **not** hardware AudioWorklet dropout measurements):

| SR | Quantum `Q` | Budget (ms) | FFT | Backend | Telemetry | All-Q P95 (ms) | All-Q P99 (ms) | Hop-Q P95 (ms) | Hop-Q Max (ms) | Exceeded Quanta |
|---:|---:|---:|---:|---|---|---:|---:|---:|---:|---:|
| `44.1k` | `128` | `2.902` | `2048` | `O/O` | `full` | `0.583` | `0.694` | `0.675` | `1.535` | **`0 / 689 (0.00%)`** |
| `44.1k` | `128` | `2.902` | `4096` | `R/R` | `full` | `5.416` | `6.230` | `6.449` | `6.968` | `86 / 689 (12.48%)` |
| `44.1k` | `128` | `2.902` | `4096` | **`O/O`** | `full` | **`1.259`** | **`1.671`** | **`1.800`** | **`2.155`** | **`0 / 689 (0.00%)`** |
| `48k` | `64` | `1.333` | `1024` | `O/O` | `full` | `0.304` | `0.377` | `0.369` | `1.147` | **`0 / 1500 (0.00%)`** |
| `48k` | `64` | `1.333` | `2048` | `O/O` | `full` | `0.600` | `0.998` | `1.121` | `3.260` | `9 / 1500 (0.60%)` |
| `48k` | `64` | `1.333` | `4096` | `O/O` | `full` | `1.109` | `1.486` | `1.862` | `4.103` | `29 / 1500 (1.93%)` |
| `48k` | `128` | `2.667` | `2048` | `R/R` | `full` | `2.559` | `3.432` | `3.346` | `5.671` | `27 / 750 (3.60%)` |
| `48k` | `128` | `2.667` | `2048` | **`O/O`** | `full` | **`0.640`** | **`0.850`** | **`0.792`** | `1.687` | **`0 / 750 (0.00%)`** |
| `48k` | `128` | `2.667` | `4096` | `R/R` | `full` | `5.725` | `6.937` | `7.328` | `9.168` | `93 / 750 (12.40%)` |
| `48k` | `128` | `2.667` | `4096` | **`O/O`** | `full` | **`1.164`** | **`1.277`** | **`1.315`** | `2.726` | `1 / 750 (0.13%)` |
| `48k` | `128` | `2.667` | `4096` | **`O/O`** | `scalar` | **`1.027`** | **`1.200`** | **`1.278`** | **`1.728`** | **`0 / 750 (0.00%)`** |
| `48k` | `128` | `2.667` | `4096` | **`O/O`** | `off` | **`0.992`** | **`1.279`** | — | **`2.082`** | **`0 / 750 (0.00%)`** |
| `48k` | `256` | `5.333` | `4096` | `O/O` | `full` | `1.287` | `1.613` | `1.486` | `4.962` | **`0 / 375 (0.00%)`** |
| `48k` | `512` | `10.667` | `4096` | `O/O` | `full` | `1.282` | `1.649` | `1.335` | `3.091` | **`0 / 187 (0.00%)`** |
| `96k` | `128` | `1.333` | `2048` | `R/R` | `full` | `2.031` | `2.402` | `2.354` | `5.944` | `375 / 1500 (25.00%)` |
| `96k` | `128` | `1.333` | `2048` | **`O/O`** | `full` | **`0.550`** | **`0.652`** | **`0.632`** | **`1.121`** | **`0 / 1500 (0.00%)`** |
| `96k` | `128` | `1.333` | `4096` | `R/R` | `full` | `7.038` | `7.943` | `8.256` | `10.360` | `187 / 1500 (12.47%)` |
| `96k` | `128` | `1.333` | `4096` | **`O/O`** | `full` | **`1.072`** | **`1.231`** | **`1.300`** | `15.364` | `9 / 1500 (0.60%)` |

---

## 4. Frozen M1.1 Golden Fixtures Parity (All 8 Fixtures Untouched)

The 8 fixtures under `fixtures/golden/` were **never regenerated or modified**. Every backend combination was evaluated against them:

| Fixture ID | `R/R` SHA-256 | `R/O` SHA-256 | `O/R` RMS Diff | `O/R` Max Abs | `O/O` RMS Diff | `O/O` Max Abs |
|---|---|---|---|---:|---:|---:|
| `01_mode_a_period_tripling` | **EXACT** | **EXACT** | `0.00e+0` | `0.00e+0` | `0.00e+0` | `0.00e+0` |
| `02_mode_b_period_tripling` | **EXACT** | **EXACT** | `0.00e+0` | `0.00e+0` | `0.00e+0` | `0.00e+0` |
| `03_neutral_reconstruction` | **EXACT** | **EXACT** | `0.00e+0` | `0.00e+0` | `0.00e+0` | `0.00e+0` |
| `04_delta_listen` | **EXACT** | **EXACT** | `0.00e+0` | `0.00e+0` | `0.00e+0` | `0.00e+0` |
| `05_dry_wet_mix_50` | **EXACT** | **EXACT** | `0.00e+0` | `0.00e+0` | `0.00e+0` | `0.00e+0` |
| `06_stationary_harmonic_clean` | **EXACT** | **EXACT** | `0.00e+0` | `0.00e+0` | `0.00e+0` | `0.00e+0` |
| `07_time_varying_formant_phrase` | **EXACT** | **EXACT** | `0.00e+0` | `0.00e+0` | `0.00e+0` | `0.00e+0` |
| `08_pause_recovery` | **EXACT** | **EXACT** | `0.00e+0` | `0.00e+0` | `0.00e+0` | `0.00e+0` |

---

## 5. FFT 4096 Real-Time Viability Analysis

In M1.1, FFT 4096 exceeded the 48 kHz 128-sample Web Audio quantum deadline (`2.667 ms`) on **100% of STFT hop quanta** (`93/750 = 12.40%`, mean hop `5.82 ms`, P99 `6.94 ms`).

With M2.1 (`O/O`):
- **44.1 kHz (`2.902 ms` budget):** Hop-quantum mean `1.339 ms`, P95 `1.800 ms`, max `2.155 ms`, **`0 / 689 (0.00%)`** exceedances — **viable in soft real-time**.
- **48 kHz (`2.667 ms` budget):**
  - Under `'scalar'` / `'off'` telemetry: Hop-quantum mean `1.060 ms`, P95 `1.278 ms`, max `1.728 ms`, **`0 / 750 (0.00%)`** exceedances (~45% of budget used on hop quanta).
  - Under `'full'` telemetry: Hop-quantum mean `1.186–1.309 ms`, P95 `1.315–1.479 ms`, with `1 / 750 (0.13%)` occasional V8 outlier (`max = 2.726–2.772 ms`).
  - Sustained Headless Chromium Stage 2 real `AudioContext` streaming at 48 kHz / FFT 4096 completed cleanly with `30` diagnostics frames, `0` dropped visual frames, and `maxRafDeltaMs = 33.33 ms`.
- **96 kHz (`1.333 ms` budget) & 48 kHz `Q=64` (`1.333 ms` budget):** Hop-quantum P95 (`1.300–1.862 ms`) sits right at or above the `1.333 ms` ceiling (`0.60%–1.93%` exceeded). **Not recommended** for 128-sample real-time at 96 kHz or 64-sample real-time at 48 kHz in JS/V8; use `FFT 2048` (`0/1500` exceeded at 96 kHz!) or wait for the native C++20 port.
- **Architectural Note:** Even with FFT 4096 hop time down to `~0.79 ms` (DSP) / `~1.06–1.31 ms` (full hop quantum including STFT/OLA/telemetry), Web Audio remains **bursty** (all work fires on every 8th 128-sample quantum) and JavaScript/V8 cannot guarantee absence of OS/JIT/GC spikes. **FFT 2048 remains the recommended real-time default** (`42.7 ms` latency, `P95 = 0.64 ms`, `0%` exceedances across 44.1/48/96 kHz); **FFT 4096 is now viable for real-time low-bass analysis at 44.1/48 kHz** (ideally with `scalar` or `off` telemetry) at `85.3 ms` algorithmic latency.

---

## 6. Default Backend Promotion Decision (All 10 Criteria Satisfied)

| # | Promotion Criterion | Status & Evidence |
|---|---|---|
| 1 | 38 automated tests passing (`dsp`, `hardening`, `golden`, `yin-fft`, `noise-floor`, `backend-matrix`) | **PASS** (6/6 files, 38/38 tests) |
| 2 | 8 frozen M1.1 Golden Fixtures parity (`< 1e-5` RMS; untouched fixtures) | **PASS** (`0.00e+0` RMS on all 8 fixtures; `R/R` & `R/O` exact SHA-256) |
| 3 | Pitch accuracy parity (`< 0.5 cents` delta across full range & edge cases) | **PASS** (`< 1e-6 cents` delta in `yin-fft.test.ts`) |
| 4 | Mode A & Mode B partial attenuation and harmonic preservation parity | **PASS** (`backend-matrix.test.ts`, identical within `< 1e-4 dB`) |
| 5 | Zero hot-path heap allocations in both optimized backends | **PASS** (static audit; all scratch arrays pre-allocated) |
| 6 | Multi-block (`17..1024`), multi-SR (`44.1/48/96 kHz`), and telemetry invariance | **PASS** (bit-identical audio across block sizes & `full/scalar/off`) |
| 7 | `structuralLock` protects backend switching while transport active | **PASS** (`VeludoEngine.ts` + UI disabled during transport) |
| 8 | Significant measured speedup (`>= 3×` FFT 2048, `>= 5×` FFT 4096) | **PASS** (**`4.83×`** @ FFT 2048, **`6.63×`** @ FFT 4096, **`9.42×`** @ 96k/4096) |
| 9 | Real Headless Chromium `AudioWorklet` smoke test Stage 1 & Stage 2 passing | **PASS** (`npm run smoke:worklet` exit 0, FFT 2048 & 4096 verified) |
| 10 | Reference backends preserved intact for A/B verification | **PASS** (`pitchBackend: 'reference'`, `noiseFloorBackend: 'reference'` selectable via API & Advanced UI) |

**Decision:** Promoted `DEFAULT_PARAMETERS.pitchBackend = 'optimized'` and `DEFAULT_PARAMETERS.noiseFloorBackend = 'optimized'`.

---

## 7. Remaining Limitations & Recommendations for M2.2

1. **Remaining Post-M2.1 Cost Distribution (`48 kHz`, FFT 4096 `O/O`):**
   - `PitchDetector` (`0.355 ms`, 45%) and `SpectralPeakDetector` (`0.313 ms`, 40%) are now roughly balanced, with `STFT/FFT` + downstream transform (`~0.11 ms`) making up the rest. Further major reductions in JavaScript have diminishing returns; the next `5–10×` jump belongs in the native C++20 / SIMD port.
2. **Chromium `AudioWorkletGlobalScope` Timing Limitation:**
   - Because Chromium omits `performance.now` inside `AudioWorkletGlobalScope`, exact browser-side per-quantum microsecond telemetry cannot be measured directly from within the worklet without browser flags or native profiling. Native C++ / VST3 hosts provide monotonic `std::chrono::steady_clock` / `rdtsc` timing without this restriction.
3. **Recommended Next Milestone (M2.2):**
   - Conduct blind human A/B perceptual evaluations of Mode A vs Mode B on real monophonic vocal recordings.
   - Explore the sub-harmonic-targeted selective Mode B variant (mitigating wide-vibrato sideband attenuation) before adding new effects (VTEM / IM / growl synthesis).
