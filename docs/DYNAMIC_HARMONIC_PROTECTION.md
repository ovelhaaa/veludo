# VELUDO — Dynamic Harmonic Protection (Mode C2)

**Module**: `src/dsp/processing/selective/ModeC2Mask.ts`  
**Status**: Opt-in experimental variant (`algorithm: 'C2'`); Mode B remains default; M2.2 Mode C (`'C'`) remains numerically frozen.

---

## 1. Failure Mode Identified in M2.2 Mode C

In M2.2 Mode C (`SelectiveSpectralMask`), harmonic protection `harmProt[k]` was applied **before** per-bin asymmetric temporal smoothing (`targetMask[k] -> mask[k]`). When a singer makes an abrupt pitch jump (e.g., `200 Hz` with an active `f0/2` notch at `300 Hz` jumping to `300 Hz`, where `300 Hz` becomes the new fundamental `1·f0`), the instantaneous target `targetMask[k]` immediately returns to `1.0`, **but the temporally smoothed state `mask[k]` decays back toward `1.0` at the release time constant** (`releaseMs`).

During those first 2–4 STFT hops (~21–43 ms), the newly arrived primary harmonic suffers transient dip attenuation — measured at **1.52 dB peak** (and **3.82 dB peak** in Mode B) on our controlled `200 Hz -> 300 Hz` step transition benchmark.

---

## 2. Mode C2 Architecture

`ModeC2Mask` introduces five strictly bounded, zero-allocation mechanisms isolated from `SelectiveSpectralMask`:

1. **Post-Smoother Dynamic Harmonic Shield**:
   - Builds `harmProt[k]` for the current frame's tracked harmonics (slightly widened by up to `+22%` during rapid glissandos via `slewBoost`).
   - Detects **harmonic collisions** (`harmProt[k] > 0.25 && prevMask[k] < 0.985`) where a legitimate harmonic has moved onto a previously notched bin.
   - Applies a dedicated fast click-free collision release (`collisionRelMs = 3.2 ms`) **plus** a confidence-gated post-smoother harmonic floor:
     ```
     minHarmGain = 1 - (1 - minGainLin) * (1 - harmProt[k] * harmFloorTrust)
     next = next + 0.88 * (minHarmGain - next)   (when next < minHarmGain)
     ```
     This smoothly recovers ~88% of residual error per hop (~18 dB/hop) without hard step discontinuities in WOLA synthesis.
2. **Accelerated Obsolete-Notch Release**:
   - Bins whose instantaneous target returned to unity (`target >= 0.995 && prev < 0.985`) while pitch is moving (`pitchShifting || pitchJumpNow`) release at `obsoleteRelMs = clamp(releaseMs * 0.09, 4.5, 12.0) ms`, preventing spectral shadows trailing behind glissandos.
3. **Confidence-Dependent Peak Approval Hysteresis**:
   - Tracks up to 64 normalized peak frequencies (`freq / f0`) across consecutive frames.
   - Newly appearing non-harmonic peaks require `entryThresh` (raised up to `+0.14` during fast non-vibrato glissandos), while sustained sub-harmonics hold at `sustainThresh = baseThresh - 0.07 * pitchConfidence`, reducing binary frame-to-frame flicker.
4. **Adaptive Post-Unvoiced Recovery & Onset/Offset Guard**:
   - Tracks frame RMS delta `dRmsDb`: abrupt note attacks (`dRmsDb > 3.0 dB/hop`) and note offsets (`dRmsDb < -4.5 dB/hop`) raise `onsetGuardEnv` (scaled by `transientPreserve`), gently backing off notch depth across vocal attacks/releases.
   - After an unvoiced pause (`>= 2` unvoiced hops), notches ramp in smoothly over 4 voiced hops (`0.25 -> 0.58 -> 0.85 -> 1.00`).
5. **Low-Register Spectral Resolvability Scaling**:
   - Multiplies candidate evidence by `SpectralResolvability.getSlotProtectionScale(latticeType, resolvabilityGuardNorm)` so `f0/2` and `f0/3` notches back off automatically when STFT bin resolution cannot cleanly separate sub-harmonics from primary harmonics.

---

## 3. Measured Comparison: Mode B vs Mode C vs Mode C2

### 3.1 Abrupt Pitch Jump (`200 Hz f0/2 -> 300 Hz`, `releaseMs = 260 ms`, `FFT 2048`)

| Algorithm | Peak New-Harmonic Atten (dB) | Mean New-Harmonic Atten (dB) | Recovery Hops (ms) |
| --- | ---: | ---: | ---: |
| **Mode B** | 3.82 | 0.97 | 8 hops (85.3 ms) |
| **Mode C (M2.2)** | 1.52 | 0.25 | 3 hops (32.0 ms) |
| **Mode C2 (M2.3)** | **0.04** | **0.00** | **1 hop (10.7 ms)** |

### 3.2 Wide Vibrato (`f0/3 + 80c vibrato`, Equal Amount 80% / Matched 8 dB)
- **Harmonic preservation**: Mode C2 improves primary harmonic preservation from `-0.44 dB` (Mode C) and `-0.65 dB` (Mode B) to **`-0.00 dB`** (at matched settings: `-0.01 dB` vs `-0.67 dB` for C and `-1.12 dB` for B).
- **Affected-bin footprint**: Reduced from `30.0%` (Mode C) to **`13.3%`** (Mode C2).
- **Honest trade-off**: Because C2 refuses to notch bins that collide with vibrato-swept harmonics, maximum `f0/3` attenuation on 80-cent wide vibrato is slightly lower (`4.09 dB` equal-amount / `6.89 dB` matched vs `4.89 dB` / `8.05 dB` for Mode C).

### 3.3 Clean Voice Transparency (Default Settings)
- `clean_vibrato_100c`: RMS error improves from `-49.25 dBFS` (Mode C) to **`-51.16 dBFS`** (Mode C2); affected bins drop from `1.2%` to **`0.7%`**.
- `clean_breathy_voice`: RMS error improves from `-65.16 dBFS` (Mode C) to **`-65.98 dBFS`** (Mode C2); affected bins drop from `6.6%` to **`4.9%`**.

### 3.4 Computational Cost
- Isolated `ModeC2Mask` execution at 48 kHz / FFT 2048 (`O/O`): **0.0399 ms/frame** (only `+0.0115 ms` above `SelectiveSpectralMask`'s `0.0284 ms`).
- End-to-end non-profiling mean delta `C2 - C`: **`+0.0899 ms/frame`** (well within the `< 0.20 ms` M2.3 budget).
