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

### 2.3 Real-Time Throughput Across FFT Sizes (2.0 s `formant_vowel` @ 48 kHz, 128-sample blocks)

| FFT Size | Hop Size | Hop Budget (ms) | Mode A (ms/frame) | Mode B (ms/frame) | Realtime Factor |
|---:|---:|---:|---:|---:|---:|
| 1024 | 256 | 5.33 ms | 0.756 ms | 0.821 ms | 6.5× – 7.1× RT |
| 2048 | 512 | 10.67 ms | 1.924 ms | 1.990 ms | 5.4× – 5.6× RT |
| 4096 | 1024 | 21.33 ms | 4.982 ms | 5.027 ms | 4.3× RT |

All three FFT configurations sustain real-time processing with `> 4.3×` headroom in single-threaded JavaScript, leaving substantial margin for browser AudioWorklet execution.

---

## 3. Known Limitations & Open Problems

1. **Extreme Low-Pitch Growl (`F0 < 100 Hz` with Strong FM/Sub-Harmonics)**: Consistent with Fabig & Janer Section 6, when fundamental frequency is very low and heavily frequency-modulated, harmonic spacing (`< 100 Hz`) approaches the Kaiser-Bessel main-lobe width at `FFT = 2048` (`~70–80 Hz`). Switching to `FFT = 4096` improves spectral resolution at the expense of higher latency (`85.3 ms` at 48 kHz) and slower transient response.
2. **Severe Period Doubling Where Sub-Harmonics Exceed Primary Harmonics (`subLevel > 0.85`)**: If sub-harmonic partials become equal to or louder than the intended harmonic partials across the entire spectrum, the acoustic stimulus itself becomes perceptually ambiguous with an octave-lower fundamental; `PitchDetector` may legitimately report $f_0/2$.
3. **Strong Wide Vibrato (`> 100 cents`) at `FFT = 4096`**: Long analysis windows smear rapidly modulated upper harmonics (`> 2.5 kHz`) across multiple bins. Increasing `Harmonic Tolerance` or using `FFT = 2048` mitigates unintended attenuation of high vibrato partials.
4. **Monophonic Assumption**: Polyphonic signals, double-tracked vocals, or heavy reverb tails violate the single-F0 harmonic comb assumption and will reduce pitch confidence (triggering graceful EAC retreat toward neutral).
5. **YIN Computational Cost**: Time-domain CMNDF (`O(W * maxLag)`) accounts for the majority of the ~1.9 ms/frame compute time at `FFT = 2048`. In M2, FFT-accelerated autocorrelation (Wiener–Khinchin theorem) can cut pitch detection cost by ~5× without changing accuracy.

---

## 4. Conclusions Requiring Human Auditory Evaluation

Objective spectral metrics confirm that both algorithms cleanly separate and attenuate sub-harmonics while preserving primary partials and residual noise floors. However, the following questions **cannot be settled objectively** and require controlled blind A/B listening tests on real recorded vocal performances:
- Whether **Mode B's** phase-preserving soft masking sounds more organic and less "phasey/sinusoidal" than **Mode A's** harmonic peak rendering on expressive rock/jazz vocals (the primary M1 experimental hypothesis).
- Optimal perceptual balance between `Residual Preserve`, `Attack/Release`, and `Adaptive` sensitivity across different vocal timbres (breathy mezzo, pressed baritone, chest growl, fry).
- Audibility of `42.7 ms` (`FFT = 2048`) latency during live microphone monitoring versus studio post-production playback.
