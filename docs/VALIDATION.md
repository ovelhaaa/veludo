# VELUDO — M1 Validation, Benchmarks & Known Limitations

All results reported below were directly executed and measured via `npm test` (Vitest) and Node/tsx offline DSP benchmarks against the exact `VeludoEngine` code shipped in M1. No numbers are estimated or mocked.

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

### 2.4 Expanded M1.1 & M2.1 Verification Suites (6 Files / 38 Tests)

In addition to the 15 original M1 acceptance tests (`src/tests/dsp.test.ts`, preserved unchanged), VELUDO runs:
- `src/tests/hardening.test.ts` (**14 tests**): `PitchTracker` circular reset & non-finite stress tests; `PitchDetector` requested/supported/effective bounds across 55–1760 Hz & 44.1/48/96 kHz; missing fundamental & octave-jump/pause recovery; telemetry mode bit-invariance; repeated A↔B mask isolation; conservative structural lock; individual (non-aggregated) partial deltas; Mode B wide-vibrato & breath audit; and dedicated Clean Signal Transparency suite.
- `src/tests/golden.test.ts` (**1 suite / 8 frozen fixtures**): Bit-exact SHA-256 parity across 8 untouched M1.1 golden fixtures (`fixtures/golden/`).
- `src/tests/yin-fft.test.ts` (**3 tests**): Machine-precision `d(tau)` / `cmndf(tau)` parity, identical local minima/candidates/tracker trajectories across vocal signal classes, glissando, and 44.1/48/96 kHz.
- `src/tests/noise-floor.test.ts` (**2 tests**): Bit-exact (`0.0` ULP) 25th-percentile noise floor parity across 7 SR/FFT configs and edge spectra, plus downstream harmonic/roughness/EAC parity.
- `src/tests/backend-matrix.test.ts` (**3 tests**): Full 4-way backend matrix (`R/R`, `O/R`, `R/O`, `O/O`) against all 8 frozen Golden Fixtures (`0.00e+0` RMS diff), Mode A & B partial preservation, multi-block/multi-SR/telemetry invariance, and `structuralLock`.
- `scripts/worklet-smoke.mjs` (Headless Chromium): Stage 1 (`OfflineAudioContext` DSP & IPC buffer-return round-trips) + Stage 2 (real `AudioContext` sustained streaming @ 48 kHz for FFT 2048 & FFT 4096).

Full M1.1 and M2.1 benchmark tables and mathematical derivations are documented in [`M1_1_RESULTS.md`](./M1_1_RESULTS.md), [`M2_1_RESULTS.md`](./M2_1_RESULTS.md), [`YIN_FFT_DERIVATION.md`](./YIN_FFT_DERIVATION.md), [`NOISE_FLOOR_OPTIMIZATION.md`](./NOISE_FLOOR_OPTIMIZATION.md), and [`GOLDEN_FIXTURES.md`](./GOLDEN_FIXTURES.md).

---

## 3. Known Limitations & Open Problems

1. **High-Rate / Micro-Buffer FFT 4096 in JS/V8**: While M2.1 makes FFT 4096 viable for soft real-time at 44.1/48 kHz (`128`-sample quantum), 96 kHz (`1.333 ms` budget) and 64-sample buffers (`1.333 ms` budget) still show occasional exceedances (`0.6%–1.9%`) in JS/V8 and await the C++20 native port. Additionally, Chromium omits `performance.now` inside `AudioWorkletGlobalScope`.
2. **Low-Bass Clamping at FFT 1024**: At 48 kHz / FFT 1024, `supportedMinFreqHz ≈ 75.7 Hz` (`151.4 Hz` at 96 kHz). Now transparently clamped and surfaced in `DiagnosticsBar`.
3. **Extreme Low-Pitch Growl (`F0 < 100 Hz` with Strong FM/Sub-Harmonics)**: Consistent with Fabig & Janer Section 6, harmonic spacing (`< 100 Hz`) approaches the Kaiser-Bessel main-lobe width at `FFT = 2048`.
4. **Severe Period Doubling Where Sub-Harmonics Exceed Primary Harmonics (`subLevel > 0.85`)**: The acoustic stimulus becomes genuinely ambiguous with an octave-lower fundamental.
5. **Strong Wide Vibrato (`> 100 cents`)**: Mode B's global inter-harmonic attenuation slightly attenuates wide FM sidebands (`-0.30 dB` energy delta at 120 cents); targeted sub-harmonic notching is scoped for M2.
6. **Monophonic Assumption**: Polyphonic mixes or heavy reverb tails reduce pitch confidence (triggering graceful EAC retreat toward neutral).

---

## 4. Conclusions Requiring Human Auditory Evaluation

Objective spectral metrics confirm that both algorithms cleanly separate and attenuate sub-harmonics while preserving primary partials and residual noise floors. However, the following questions **cannot be settled objectively** and require controlled blind A/B listening tests on real recorded vocal performances:
- Whether **Mode B's** phase-preserving soft masking sounds more organic and less "phasey/sinusoidal" than **Mode A's** harmonic peak rendering on expressive rock/jazz vocals.
- Optimal perceptual balance between `Residual Preserve`, `Attack/Release`, and `Adaptive` sensitivity across different vocal timbres (breathy mezzo, pressed baritone, chest growl, fry).
- Audibility of `42.7 ms` (`FFT = 2048`) latency during live microphone monitoring versus studio post-production playback.
