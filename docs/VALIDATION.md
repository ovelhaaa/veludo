# VELUDO — Validation, Benchmarks & Known Limitations (M1 – M2.4)

All results reported below were directly executed and measured via `npm test` (Vitest), `npm run benchmark:full`, and `npm run smoke:worklet` (Headless Chromium) against the exact `VeludoEngine` code shipped in each milestone. No numbers are estimated or mocked.

---

## 1. Automated Verification Suite Summary (`src/tests/dsp.test.ts`)

Command executed: `npm test` (`vitest run`)
Result: **15/15 test suites passed (covering all 16 M1 acceptance criteria)** in ~12.0 s.

| # | Acceptance Criterion | Measured Result | M1 Reference Target | Status |
|---|---|---|---|---|
| 1 | FFT/IFFT precision & Parseval energy | Max error `< 1e-12`, exact `Im(DC)=Im(Nyq)=0` | Machine precision | PASS |
| 2 | Neutral STFT WOLA reconstruction (1024/2048/4096, Hann/Kaiser, 44.1/48 kHz) | **`-∞ dBFS`** (bit-exact in Float32 interior) | `< -100 dBFS` | PASS |
| 3 | Stationary pitch accuracy (87.31 Hz – 880 Hz) | Max error **`0.62 cents`** | `< 10 cents` | PASS |
| 4 | Octave & sub-harmonic disambiguation ($f_0/2$, $f_0/3$, formant `/a/`) | Locked to true $f_0$ (`< 25 cents` tolerance) | No $f_0/2$, $f_0/3$, $3f_0$ lock | PASS |
| 5 | Harmonic / sub-harmonic / residual classification | Primary harmonics & $f_0/3$ sub-harmonics cleanly separated | Accurate 3-way separation | PASS |
| 6 | Artificial sub-harmonic attenuation (Amount=100%, Adaptive=0%) | Mode A: **38.89 – 48.82 dB** · Mode B: **20.55 – 32.00 dB** | `≥ 12 dB` | PASS |
| 7 | Primary harmonic preservation (same tests) | Mode A: **`+0.04 to +0.05 dB`** · Mode B: **`-0.04 dB`** | `< 1.0 dB` | PASS |
| 8 | Residual noise preservation (`Residual Preserve` 100% vs 0%) | `> 6 dB` more diffuse breath floor retained (both modes) | Measurable retention | PASS |
| 9 | Transient protection (15 ms broadband burst) | `transientProbability > 0.45`, alpha drops under protection | Rapid alpha suppression | PASS |
| 10 | Pure silence handling | Exact zero output (`< 1e-12`), `f0 = 0`, `voicing < 0.05` | Clean silence | PASS |
| 11 | Extreme amplitude stability (`1e-6`, `1.0`, `5.0`) | Finite, bounded output across all gains and modes | No instability | PASS |
| 12 | `NaN` & `±Infinity` input sanitization | Zero non-finite samples propagate to output | Strict finiteness | PASS |
| 13 | Determinism | Bit-for-bit identical across independent engine instances | Exact equality | PASS |
| 14 | Block-size invariance (`17, 64, 128, 256, 512, 1024`) | Bit-for-bit identical output | Exact equality | PASS |
| 15 | Offline vs 128-sample AudioWorklet streaming equivalence | Bit-for-bit identical output | Exact equality | PASS |
| 16 | Dry/Wet & Delta Listen latency alignment + WAV header | Neutral Delta `< -100 dBFS`, Bypass `< -120 dBFS`, valid 16/24/32b WAV | Sample-accurate alignment | PASS |

---

## 2. Quantitative Benchmarks

### 2.1 Stationary Pitch Accuracy (48 kHz, FFT 2048, Kaiser-Bessel)

| Reference F0 (Hz) | Measured F0 (Hz) | Absolute Error (cents) |
|---:|---:|---:|
| 87.31 | 87.284 | -0.520 |
| 146.83 | 146.882 | +0.616 |
| 220.00 | 220.026 | +0.202 |
| 440.00 | 439.947 | -0.210 |
| 880.00 | 879.974 | -0.052 |

### 2.2 Objective Comparison: Mode A (Reference) vs Mode B (Adaptive Spectral Mask)

Measured on 1.5 s synthetic test signals (`f0 = 220 Hz`, `subHarmonicLevel = 0.45`, `vocal_slope`, `Amount = 100%`, `Adaptive = 0%`, `Residual Preserve = 0%`, `FFT = 2048`):

| Test Signal | Algorithm | Sub-Harmonic Attenuation | Primary Harmonic Delta | Throughput |
|---|---|---:|---:|---:|
| Period Doubling ($f_0/2$) | **Mode A (Reference)** | **48.82 dB** | +0.04 dB | 4.9× RT |
| Period Doubling ($f_0/2$) | **Mode B (Adaptive Mask)** | **32.00 dB** | -0.04 dB | 5.2× RT |
| Period Tripling ($f_0/3$) | **Mode A (Reference)** | **38.89 dB** | +0.05 dB | 6.7× RT |
| Period Tripling ($f_0/3$) | **Mode B (Adaptive Mask)** | **20.55 dB** | -0.04 dB | 6.5× RT |

**Objective Interpretation**:
- **Mode A** achieves deeper absolute attenuation of stationary artificial sub-harmonics (`+16.8 to +18.3 dB` deeper than Mode B at maximum settings) because inter-harmonic bins outside the rendered window main lobes are synthesized as exact zero before residual restoration.
- **Mode B** exhibits marginally lower primary-harmonic perturbation in complex signals with rapid vibrato or slight inharmonicity, preserves original phase everywhere (`Y[k] = X[k] * G[k]`), and avoids any sinusoidal re-synthesis discontinuity when harmonic peaks drop out or cross bin boundaries.

### 2.3 Real-Time Throughput & 128-Sample Quantum Deadlines (M2.1 Measured via `npm run benchmark:full`)

Measured on `formant_vowel` (2.0 s @ 48 kHz, Node v22 / V8 — software timings, NOT measured hardware dropouts; `O/O` default vs `R/R` M1.1 baseline):

| FFT Size | Hop Size | Hop Budget (ms) | Mean Frame (`R/R` → `O/O`) | RT Factor (`R/R` → `O/O`) | 128-q Budget | 128-q P95 (`O/O`) | 128-q Exceedances (`R/R` → `O/O`) |
|---:|---:|---:|---:|---:|---:|---:|---:|
| `1024` | `256` | `5.33 ms` | `0.565 → 0.213 ms` (**2.66×**) | `8.41× → 18.84×` | `2.667 ms` | `0.528 ms` | `2/750 → 1/750 (0.13%)` |
| `2048` | `512` | `10.67 ms` | `2.009 → 0.416 ms` (**4.83×**) | `4.93× → 18.75×` | `2.667 ms` | `0.640 ms` | `27/750 → 0/750 (0.00%)` |
| `4096` | `1024` | `21.33 ms` | `5.215 → 0.787 ms` (**6.63×**) | `3.85× → 19.08×` | `2.667 ms` | `1.164 ms` (`1.027` scalar) | `93/750 → 1/750 full / 0/750 scalar` |

> **M2.1 Update:** Replacing direct YIN with FFT cross-correlation and insertion-sort noise floor with a bit-exact sliding sorted window eliminated the M1.1 FFT 4096 deadline bottleneck (`93/750` -> `0/750` in `scalar`/`off`, `1/750` in `full` at 48 kHz). FFT 2048 remains the recommended real-time default (`0%` exceedances across 44.1/48/96 kHz).

### 2.4 Expanded Verification Suites (M1.1 – M2.2: 8 Files / 67 Tests)

In addition to the 15 original M1 acceptance tests (`src/tests/dsp.test.ts`, preserved unchanged), VELUDO runs:
- `src/tests/hardening.test.ts` (**14 tests**): `PitchTracker` circular reset & non-finite stress tests; `PitchDetector` requested/supported/effective bounds across 55–1760 Hz & 44.1/48/96 kHz; missing fundamental & octave-jump/pause recovery; telemetry mode bit-invariance; repeated A↔B mask isolation; conservative structural lock; individual partial deltas; Mode B wide-vibrato & breath audit; and Clean Signal Transparency suite.
- `src/tests/golden.test.ts` (**1 suite / 8 frozen fixtures**): Bit-exact SHA-256 parity across 8 untouched M1.1 golden fixtures (`fixtures/golden/`).
- `src/tests/yin-fft.test.ts` (**3 tests**): Machine-precision `d(tau)` / `cmndf(tau)` parity, identical local minima/candidates/tracker trajectories across vocal signal classes, glissando, and 44.1/48/96 kHz.
- `src/tests/yin-precision.test.ts` (**4 tests**, M2.2): `YinDifferenceFFT` catastrophic-cancellation immunity under DC offsets up to `10.0` alongside quiet `1e-4` signals.
- `src/tests/noise-floor.test.ts` (**2 tests**): Bit-exact (`0.0` ULP) 25th-percentile noise floor parity across 7 SR/FFT configs and edge spectra, plus downstream harmonic/roughness/EAC parity.
- `src/tests/backend-matrix.test.ts` (**3 tests**): Full 4-way backend matrix (`R/R`, `O/R`, `R/O`, `O/O`) against all 8 frozen Golden Fixtures (`0.00e+0` RMS diff), Mode A & B partial preservation, multi-block/multi-SR/telemetry invariance, and `structuralLock`.
- `src/tests/mode-c.test.ts` (**25 tests**, M2.2): Comprehensive validation of Mode C selective sub-harmonic attenuation — unity mask neutrality, $f_0/2$ & $f_0/3$ lattice attenuation, isolated partial behavior, clean vibrato (`100 cents`) & clean breath transparency, transient burst rejection, pitch-jump/pause trajectory resets, harmonic protection, strict gain bounds (`maxAttenuationDb`, DC/Nyquist = `1.0`), Mode A/B/C state isolation, zero Mode C overhead on A/B, offline/streaming/block-size/telemetry/backend invariance, explicit `TimingSource` contract, and SHA-256 parity across 7 experimental fixtures (`fixtures/experimental/m2_2/`).
- `scripts/worklet-smoke.mjs` (Headless Chromium, M2.2 hardened): Stage 1 (`OfflineAudioContext` Mode B & Mode C DSP + IPC buffer-return round-trips) + Stage 2 (5 real `AudioContext` sustained streaming runs for Mode B & Mode C @ FFT 2048 & 4096 with live `AnalyserNode` RMS probe before `muteGain(0)`, `onprocessorerror === 0`, `>= 0.5 s` elapsed audio time, monotonic `frameIndex`, and honest `timingSource: 'unavailable'`).

### 2.5 M2.2 Objective Mode A vs Mode B vs Mode C Comparison (Matched Attenuation)

Measured via `npm run benchmark:full` (`benchmarks/m2_2_results.json`, 48 kHz / FFT 2048, `O/O` backend). At 48 kHz / FFT 2048, Mode C adds **`+0.095 ms`** per frame over Mode B (`0.512 ms` vs `0.417 ms`, **`15.8× RT`** — 2.1× better than the `< 0.20 ms` budget) with `0/750` 128-sample exceedances in `scalar`/`off` (`1/750` in `full`).

| Scenario | Mode A (Ref) | Mode B (Mask) | Mode C (Selective) | Key Objective Observation |
|---|---|---|---|---|
| `f0/2` rough + 0.14 breath (matched 10 dB) | Resid `-3.44 dB` · SDR `15.77` · `77.9%` bins | Resid `-2.77 dB` · SDR `15.87` · `78.8%` bins | **Resid `-1.39 dB` · SDR `16.17` · `44.8%` bins** | Mode C preserves `+1.38 dB` more breath & highest SDR |
| `f0/3` rough + 0.14 breath (matched 10 dB) | Resid `-3.52 dB` · SDR `15.52` · `78.6%` bins | Resid `-3.13 dB` · **SDR `15.75`** · `79.1%` bins | **Resid `-1.58 dB`** · SDR `15.63` · **`47.0%` bins** | Mode C preserves `+1.55 dB` breath; Mode B edges SDR by `+0.12 dB` |
| `f0/3` rough + 80c vibrato + breath (matched 8 dB) | **Harm `-0.21 dB` · SDR `13.91`** · `85.5%` bins | Harm `-1.12 dB` · SDR `12.22` · `98.7%` bins | Harm `-0.66 dB` · **Resid `-0.69 dB`** · `34.6%` bins | **Mode A wins SDR** under wide vibrato + heavy roughness |
| Isolated `2.5·f0` + breath (matched 10 dB) | Resid `-3.32 dB` · SDR `21.59` · `77.9%` bins | Resid `-2.66 dB` · SDR `22.17` · `78.8%` bins | **Resid `-0.73 dB` · SDR `24.12` · `54.9%` bins** | Mode C wins by `+1.95 dB` SDR & `+1.93 dB` breath |
| Clean 100c Vibrato (`amt=65, adapt=75`) | Err `-29.63 dBFS` · `88.3%` bins | Err `-28.46 dBFS` · `99.5%` bins | **Err `-46.97 dBFS` · `1.3%` bins** | Mode C is `+18.5 dB` cleaner (`76×` fewer bins) |
| Clean Breathy Voice (`amt=65, adapt=75`) | Err `-48.32 dBFS` · `73.1%` bins | Err `-45.25 dBFS` · `89.6%` bins | **Err `-62.88 dBFS` · `7.8%` bins** | Mode C is `+17.6 dB` cleaner |
| Default Settings on `f0/3` + 35c vib + breath | Atten `2.83 dB` · SDR `9.18` | Atten `4.28 dB` · SDR `10.57` | **Atten `6.97 dB` · SDR `12.91` · `39.5%` bins** | Strongest default balance on moderate vibrato roughness |

Full milestone reports and derivations are documented in [`M1_1_RESULTS.md`](./M1_1_RESULTS.md), [`M2_1_RESULTS.md`](./M2_1_RESULTS.md), [`M2_2_RESULTS.md`](./M2_2_RESULTS.md), [`M2_3_RESULTS.md`](./M2_3_RESULTS.md), [`M2_4_RESULTS.md`](./M2_4_RESULTS.md), [`DSP_FREEZE_MANIFEST.md`](./DSP_FREEZE_MANIFEST.md), [`INTEROP_FIXTURES.md`](./INTEROP_FIXTURES.md), [`DYNAMIC_HARMONIC_PROTECTION.md`](./DYNAMIC_HARMONIC_PROTECTION.md), [`LOW_REGISTER_LIMITATIONS.md`](./LOW_REGISTER_LIMITATIONS.md), [`HYBRID_BC_EVALUATION.md`](./HYBRID_BC_EVALUATION.md), [`PERCEPTUAL_VALIDATION_V2.md`](./PERCEPTUAL_VALIDATION_V2.md), [`CPP_PORTABILITY_SPEC.md`](./CPP_PORTABILITY_SPEC.md), and [`DSP_FREEZE_CRITERIA.md`](./DSP_FREEZE_CRITERIA.md).

### 2.6 M2.3 Verification Summary (9 Suites / 79 Tests, 300s Soak & 5-Algorithm Benchmark)

- **Automated Test Suites**: `src/tests/m2-3.test.ts` adds 12 comprehensive test blocks covering all 26 mandatory M2.3 verification areas (bringing total coverage to **9 files / 79 tests — 100% PASS**), including SHA-256 verification of all 8 untouched M1.1 golden fixtures, all 7 untouched M2.2 fixtures, and all 8 new experimental M2.3 C2/BC fixtures (`fixtures/experimental/m2_3/`).
- **Dynamic Pitch-Jump Protection**: On `200 Hz (f0/2) -> 300 Hz`, Mode C2 reduces peak newly-arrived harmonic dip from `3.82 dB` (Mode B) and `1.52 dB` (Mode C) down to **`0.04 dB`** and recovers in **1 hop (10.7 ms)** vs 3 hops (32.0 ms) for C and 8 hops (85.3 ms) for B.
- **Overhead Budget**: At 48 kHz / FFT 2048 (`O/O`), `Δ(C2 - C) = +0.0899 ms/frame` (`14.4× RT`) and `Δ(BC - C) = +0.0871 ms/frame` (`14.7× RT`), both well below the `< 0.20 ms` M2.3 budget.
- **300-Second Sustained Streaming Soak (`48 kHz`, `Q=128`, `FFT 2048`, `112,500 quanta`)**: Mode B (`19.65× RT`), Mode C2 (`17.11× RT`), and Hybrid BC (`16.60× RT`) completed 5 continuous minutes with zero progressive P95 drift and `0` non-finite samples across 43.2 million total processed samples.
- **Multivariate Least-Squares Stem Audit**: 3×3 Gram matrix projection confirmed `maxStemCrossCorr < 0.020` and mix reconstruction error `< -100 dBFS` across all synthetic composite benchmarks.

### 2.7 M2.4 Verification Summary (10 Suites / 88 Tests, Reconstructed-Audio Transition Proof & 20 Interop Fixtures)

- **Automated Test Suites**: `src/tests/m2-4.test.ts` adds 9 multi-part test blocks covering all 17 mandatory M2.4 contract, perceptual, audio-domain, and interop areas (total **10 files / 88 tests — 100% PASS**), with zero modifications to any of the 79 existing tests or 23 historical fixtures.
- **Reconstructed-Audio Pitch-Jump Validation (`evaluateDynamicTransitionAudioDomain`, `200 Hz f0/2 -> 300 Hz`, `amount=90, adaptive=50, releaseMs=260, maxAttenuationDb=20, FFT=2048, 48 kHz`, `algorithmicLatencyMs=42.67 ms`, `pitchDetectionLagMs=8.67 ms`)**:
  - **Mode A**: mask peak `0.76 dB` (`21.3 ms`) | audio peak F0 `0.17 dB`, audio rec `<= 5 ms`, attack `-0.11 dB`, transition RMS `-36.83 dB`, click ratio `1.001`
  - **Mode B**: mask peak `3.82 dB` (`85.3 ms`) | audio peak F0 `3.99 dB` (H1–5 `4.22 dB`), mean F0 `1.87 dB`, audio rec `72 ms` (`74 ms` H1–5), attack `-2.06 dB`, transition RMS `-14.38 dB`, click ratio `0.953`
  - **Mode C**: mask peak `1.52 dB` (`32.0 ms`) | audio peak F0 `1.52 dB` (H1–5 `1.56 dB`), mean F0 `0.59 dB`, audio rec `30 ms` (`31 ms` H1–5), attack `-0.82 dB`, transition RMS `-22.36 dB`, click ratio `0.996`
  - **Mode C2**: mask peak `0.04 dB` (`10.7 ms`) | audio peak F0 **`0.07 dB`** (H1–5 `0.07 dB`), mean F0 `0.006 dB`, audio rec **`<= 5 ms`**, attack **`-0.02 dB`**, transition RMS **`-42.63 dB`**, click ratio **`1.001`**
  - **Mode BC**: matches C2 on clean post-jump (`0.07 dB`, `<= 5 ms`, `-42.63 dB`, `1.001`)
- **Language-Independent Interop Fixtures (`fixtures/interop/v1/`)**: `npm run verify:interop-fixtures` passes **20/20 bit-identical** across `2.878 MB` of raw `f32le` IEEE-754 Float32 PCM + JSON metadata + SHA-256 digests (covering all 15 mandatory categories + complementary `A/C/BC` references + mid-stream parameter automation).
- **M2.4 `benchmark:quick` (Node v22.24.0, 48 kHz, `O/O`) & Chromium Smoke**: FFT 1024 B `0.359 ms` (`10.9× RT`) / C2 `0.339 ms` (`12.9× RT`); FFT 2048 B `0.402 ms` (`19.7× RT`) / C `0.697 ms` (`12.2× RT`) / C2 `0.788 ms` (`11.0× RT`) / BC `0.777 ms` (`11.3× RT`); FFT 4096 B `0.747 ms` (`20.4× RT`) / C2 `0.929 ms` (`17.2× RT`) / BC `1.399 ms` (`12.2× RT`). `npm run smoke:worklet` Stage 1 + Stage 2 passed in Headless Chromium with `0` errors.

---

## 3. Known Limitations & Open Problems

1. **High-Rate / Micro-Buffer FFT 4096 in JS/V8**: While M2.1 makes FFT 4096 viable for soft real-time at 44.1/48 kHz (`128`-sample quantum), 96 kHz (`1.333 ms` budget) and 64-sample buffers (`1.333 ms` budget) still show occasional exceedances (`0.6%–1.9%`) in JS/V8 and await the C++20 native port. Additionally, Chromium omits `performance.now` inside `AudioWorkletGlobalScope`.
2. **Low-Bass Clamping at FFT 1024**: At 48 kHz / FFT 1024, `supportedMinFreqHz ≈ 75.7 Hz` (`151.4 Hz` at 96 kHz). Now transparently clamped and surfaced in `DiagnosticsBar`.
3. **Extreme Low-Pitch Growl (`F0 < 100 Hz` with Strong FM/Sub-Harmonics)**: Consistent with Fabig & Janer Section 6, harmonic spacing (`< 100 Hz`) approaches the Kaiser-Bessel main-lobe width at `FFT = 2048`.
4. **Severe Period Doubling Where Sub-Harmonics Exceed Primary Harmonics (`subLevel > 0.85`)**: The acoustic stimulus becomes genuinely ambiguous with an octave-lower fundamental.
5. **Strong Wide Vibrato (`>= 80–100 cents`)**: Mode B attenuates wide FM sidebands globally (`-1.12 dB` harmonic delta at 80 cents), whereas Mode C stays transparent on clean 100-cent vibrato (`-46.97 dBFS`) but requires high `Amount` (`~99%`) to match 8 dB attenuation when wide 80-cent vibrato co-occurs with heavy $f_0/3$ roughness (where Mode A achieves the highest SDR).
6. **Purely Stochastic Hoarseness & Extreme Attenuation**: Because Mode C requires tonal sub-harmonic evidence and caps attenuation via `maxAttenuationDb` (default `24 dB`), purely stochastic non-lattice hoarseness or extreme `> 24 dB` suppression may still favor Mode A or Mode B.
7. **Monophonic Assumption**: Polyphonic mixes or heavy reverb tails reduce pitch confidence (triggering graceful EAC retreat toward neutral).

---

## 4. Conclusions Requiring Human Auditory Evaluation

Objective spectral metrics confirm that Modes A, B, and C exhibit distinct, reproducible trade-offs across residual preservation, harmonic stability, and clean-signal transparency. However, the following questions **cannot be settled objectively** and require controlled blind A/B/C listening sessions on real recorded vocal performances (supported in-app via `BlindListeningLab` and documented in [`PERCEPTUAL_EVALUATION.md`](./PERCEPTUAL_EVALUATION.md)):
- Whether **Mode C's** selective raised-cosine notching sounds perceptually more natural and less metallic/sinusoidal than **Mode A** and **Mode B** across real jazz, pop, soul, and rock vocal recordings, or whether localized notches introduce audible timbral modulation on unsteady roughness.
- Whether **Mode C** should remain an experimental alternative or be promoted to default in a future milestone.
- Optimal perceptual defaults for `Selectivity`, `Persistence`, `Vibrato Protect`, `Lattice Confidence`, `Residual Preserve`, and `Attack/Release` across diverse vocal registers and microphones.
- Audibility of `42.7 ms` (`FFT = 2048`) latency during live microphone monitoring versus studio post-production playback.
