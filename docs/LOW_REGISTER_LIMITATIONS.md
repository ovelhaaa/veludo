# VELUDO — Low-Register Spectral Resolvability & Physical Limitations

**Module**: `src/dsp/analysis/roughness/SpectralResolvability.ts`  
**Parameter**: `resolvabilityGuard` (`0..100%`, default `80%`, Mode C2 & Hybrid BC)

---

## 1. The Time-Frequency Physics Constraint

Short-Time Fourier Transform (STFT) processing faces an unavoidable uncertainty trade-off between latency/temporal responsiveness and frequency resolution:

$$\Delta f = \frac{f_s}{N_{\text{FFT}}}$$

With a Kaiser ($\beta = 6$) analysis window (effective two-peak separation width $\approx 2.5\text{ bins}$), cleanly resolving a period-doubling sub-harmonic ($f_0/2$) or period-tripling sub-harmonic ($f_0/3$) without main-lobe overlap into adjacent primary harmonics requires approximately $2.9\text{ bins}$ between adjacent spectral peaks:

- **Minimum $f_0$ for clean $f_0/2$ separation**: $f_{0,\min}^{(1/2)} \approx 5.75 \cdot \Delta f$
- **Minimum $f_0$ for clean $f_0/3$ separation**: $f_{0,\min}^{(1/3)} \approx 8.63 \cdot \Delta f$

| Configuration | $\Delta f$ (Hz) | Latency (ms) | Clean $f_0/2$ Min $f_0$ | Clean $f_0/3$ Min $f_0$ |
| --- | ---: | ---: | ---: | ---: |
| 44.1 kHz · FFT 1024 | 43.07 | 23.2 | ~248 Hz | ~372 Hz |
| 44.1 kHz · FFT 2048 | 21.53 | 46.4 | ~124 Hz | ~186 Hz |
| 44.1 kHz · FFT 4096 | 10.77 | 92.9 | ~62 Hz | ~93 Hz |
| **48.0 kHz · FFT 1024** | 46.88 | 21.3 | ~270 Hz | ~405 Hz |
| **48.0 kHz · FFT 2048** | **23.44** | **42.7** | **~135 Hz** | **~202 Hz** |
| **48.0 kHz · FFT 4096** | **11.72** | **85.3** | **~67 Hz** | **~101 Hz** |
| 96.0 kHz · FFT 2048 | 46.88 | 21.3 | ~270 Hz | ~405 Hz |
| 96.0 kHz · FFT 4096 | 23.44 | 42.7 | ~135 Hz | ~202 Hz |

---

## 2. Measured Low-Register Matrix (`f0/3` Formant Vowel, `minPitchHz = 50 Hz` canonical floor, Mode C2)

*(Note: `sanitizeParameters` in `src/dsp/engine/Parameters.ts` and `contracts/parameters.v1.json` enforces the canonical clamp `minPitchHz ∈ [50, 250] Hz`; any lower requested value such as `45 Hz` is clamped deterministically to `50 Hz`.)*

From `benchmarks/m2_3_results.json`:

### 2.1 48 kHz — FFT 1024 vs FFT 2048 vs FFT 4096

| $f_0$ (Hz) | FFT 1024 (`f0/3` bins · Res · F0 Err · SubAtt) | FFT 2048 (`f0/3` bins · Res · F0 Err · SubAtt) | FFT 4096 (`f0/3` bins · Res · F0 Err · SubAtt) |
| ---: | --- | --- | --- |
| **55 Hz** | 0.39b · `0.00` · LOST · 0.03 dB | 0.78b · `0.00` · LOST · 0.03 dB | 1.56b · `0.37` · **-0.1c** · 0.02 dB |
| **65 Hz** | 0.46b · `0.00` · LOST · -0.36 dB | 0.92b · `0.00` · LOST · -0.34 dB | 1.85b · `0.61` · **+0.7c** · -0.70 dB |
| **80 Hz** | 0.57b · `0.00` · LOST · 0.01 dB | 1.14b · `0.06` · +419c · 0.01 dB | 2.28b · `0.81` · **0.0c** · 1.45 dB |
| **100 Hz** | 0.71b · `0.00` · LOST · -0.01 dB | 1.42b · `0.25` · **+0.7c** · -0.01 dB | 2.84b · `0.99` · **-0.1c** · **6.66 dB** |
| **120 Hz** | 0.85b · `0.00` · LOST · -0.03 dB | 1.71b · `0.50` · **+2.0c** · -0.04 dB | 3.41b · `1.00` · **+0.2c** · **8.64 dB** |
| **150 Hz** | 1.07b · `0.03` · LOST · 0.18 dB | 2.13b · `0.75` · **+0.4c** · 0.20 dB | 4.27b · `1.00` · **0.0c** · **10.03 dB** |
| **220 Hz** | 1.56b · `0.37` · -259c · 0.10 dB | 3.13b · `1.00` · **+0.1c** · **9.61 dB** | 6.26b · `1.00` · **0.0c** · **10.34 dB** |

Primary harmonic delta remained between `-0.04 dB` and `+0.10 dB` across **every single cell** in the matrix — proving that `SpectralResolvability` successfully prevents destructive harmonic notching when sub-harmonics cannot be resolved!

### 2.2 Sample Rate Scaling (`44.1 kHz` & `96 kHz`, `f0/3`)

| Config | $f_0 = 65\text{ Hz}$ (Res · F0 Err · SubAtt) | $f_0 = 100\text{ Hz}$ (Res · F0 Err · SubAtt) |
| --- | --- | --- |
| **44.1 kHz · FFT 2048** | `0.01` · LOST · 0.49 dB | `0.36` · +1.0c · -0.56 dB |
| **44.1 kHz · FFT 4096** | `0.70` · **+1.0c** · 0.05 dB | **`1.00`** · **+0.2c** · **9.47 dB** |
| **96.0 kHz · FFT 2048** | `0.00` · LOST · 0.48 dB | `0.00` · LOST · -0.56 dB |
| **96.0 kHz · FFT 4096** | `0.00` · LOST · 0.49 dB | `0.25` · +0.7c · -0.56 dB |

---

## 3. Architectural Policy & Operational Guidance

1. **No Automatic FFT Switching**: Changing `fftSize` alters STFT latency (`N` samples) and triggers structural audio reallocation. VELUDO **never** switches FFT size automatically during live playback; instead, `SpectralResolvability` exposes a real-time `lowResolutionWarning` badge in `DiagnosticsBar` and scales candidate evidence conservatively via `resolvabilityGuard`.
2. **Bass / Low Baritone Voices (`< 130 Hz`)**: Users processing bass vocals, growl, or low baritone passages at 44.1/48 kHz should explicitly select **FFT 4096** (latency ~85 ms @ 48 kHz, validated real-time safe under O/O backends with `17.9× RT` in Node and clean Chromium AudioWorklet streaming) and lower `minPitchHz` to **`50–55 Hz`** (`50 Hz` is the canonical sanitized floor per `contracts/parameters.v1.json`).
3. **96 kHz Limitation**: At 96 kHz, FFT 4096 has the exact same bin width (`23.44 Hz`) as 48 kHz / FFT 2048. Processing bass voices `< 130 Hz` at 96 kHz with surgical `f0/3` selectivity would require FFT 8192 (explicitly deferred to post-M3 evaluation).
4. **Below ~75 Hz (`f0/3` Period Tripling)**: Even at 48 kHz / FFT 4096, `f0/3` spacing at 55–65 Hz is `1.56–1.85 bins`. Although YIN locks accurately to `-0.1c / +0.7c`, `Mode C2` conservatively holds back `f0/3` notching to preserve fundamental warmth rather than risking harmonic cancellation.

---

## 4. Operational Quality / Latency Profiles (M2.4 / M3 Plugin Guidance)

Rather than implementing automatic FFT switching or multiresolution STFT inside the frozen DSP core, VELUDO standardizes three explicit user-selectable structural profiles:

| Profile | `fftSize` | PDC Latency @ 48 kHz | $\Delta f$ @ 48 kHz | Recommended Use Case |
| --- | :---: | ---: | ---: | --- |
| **Low Latency** | `1024` | `21.3 ms` | `46.88 Hz` | Live tracking / vocal monitoring, higher voices (`f0 >= 270 Hz` for clean `f0/2` separation) |
| **Studio Default** | `2048` | `42.7 ms` | `23.44 Hz` | General vocal mixing & post-production (default; clean `f0/2 >= 135 Hz`, `f0/3 >= 202 Hz`) |
| **High Resolution** | `4096` | `85.3 ms` | `11.72 Hz` | Low baritone / bass vocals (`< 130 Hz`) and surgical `f0/3` separation (`>= 101 Hz`) |

*Deferred scope*: `FFT 8192` (for 96 kHz bass vocals) and dual-rate / multiresolution STFT are intentionally **not** part of M2.4 or M3 Phase 1 and remain deferred to post-M3 research.
