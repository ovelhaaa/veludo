# VELUDO — Mode C: Selective Sub-Harmonic Attenuation (`MODE_C_ALGORITHM.md`)

## 1. Scientific Motivation & Core Hypothesis

**Mode C — Selective Sub-Harmonic Attenuation** is an experimental third algorithm introduced in M2.2 alongside Mode A (Fabig & Janer reference harmonic rendering) and Mode B (Adaptive Spectral Mask).

- **Mode B** protects primary harmonic domes and attenuates broadly across inter-harmonic bands, then relies on `Residual Preserve` to restore diffuse breath. On signals with wide vibrato (`> 80–100 cents`), sparse/isolated sub-harmonics, or airy breathiness, broad inter-harmonic attenuation can unnecessarily alter bins that carry no sub-harmonic roughness.
- **Mode C** inverts the default action:
  $$Y[k] = X[k] \cdot G_{\text{sel}}[k], \qquad G_{\text{sel}}[k] \in [G_{\min}, 1.0]$$
  It begins every frame from a **strictly unit neutral mask** ($G_{\text{sel}}[k] = 1.0$ everywhere) and carves smooth, narrow local attenuation notches **only** where explicit, multi-factor roughness evidence approves a specific candidate spectral peak.
- **Phase & Latency Invariance**: Like Mode B, Mode C preserves original STFT phase strictly, introduces **zero additional lookahead latency** (`latencySamples === fftSize`), and performs **zero hot-path heap allocations**.

> **Important:** Any perceptual preference between Mode A, Mode B, and Mode C remains a hypothesis subject to blind human listening tests on real recorded singing voices (see [`PERCEPTUAL_EVALUATION.md`](./PERCEPTUAL_EVALUATION.md)).

---

## 2. Mode C Processing Pipeline

Mode C executes **only** when `params.algorithm === 'C'` (Mode A and Mode B incur `0.000 ms` extra execution cost and remain bit-identical to M2.1).

```text
SpectralPeakDetector (peaks + peakCurvatureDb)
  └─► HarmonicClassifier (HARMONIC / SUB_HARMONIC / RESIDUAL)
        ├─► 1. SubHarmonicLattice       (F0/2 & F0/3 lattice + ambiguity penalty)
        ├─► 2. PeakTrajectoryTracker    (zero-lookahead F0-normalized persistence)
        ├─► 3. VibratoProtection        (causal F0 depth/rate + order-m zones + FM sideband check)
        ├─► 4. RoughnessEvidence        (5-factor multiplicative evidence & approval gate)
        └─► 5. SelectiveSpectralMask
                ├─► LocalAttenuationKernel  (flat-top Tukey local notch, harmonic-clamped)
                ├─► Harmonic Shield & Diffuse Skirt Guard
                └─► MaskTemporalSmoother    (asymmetric attack/release + fast pitch-jump release)
```

---

## 3. Architectural Components

### 3.1 `SubHarmonicLattice` (`src/dsp/analysis/roughness/SubHarmonicLattice.ts`)
- Evaluates two commensurable sub-harmonic hypotheses:
  - **Period Doubling ($f_0/2$)**: $(m + \tfrac{1}{2}) f_0$
  - **Period Tripling ($f_0/3$)**: $(m + \tfrac{1}{3}) f_0$ and $(m + \tfrac{2}{3}) f_0$
- Separates local geometric proximity (`peakLatticeF02[i]`, `peakLatticeF03[i]`) from multi-region global structural confidence (`globalF02Confidence`, `globalF03Confidence`).
- Combines 25-bin noise-floor prominence with **telemetry-invariant 1-bin sinusoidal curvature** (`peaks.peakCurvatureDb[i]`, invariant to fractional-bin offsets such as `k + 0.5`) so densely packed $f_0/3$ peaks (~3.1 bins apart at 220 Hz / 2048 FFT) retain full tonal fidelity while diffuse broadband noise humps are rejected.
- Applies a conservative `ambiguityPenalty` when `octaveAmbiguity` is flagged, when $f_0/2$ total energy rivals primary harmonic energy (`> 0.90`), or when `pitchConfidence < 0.60`.

### 3.2 `PeakTrajectoryTracker` (`src/dsp/analysis/roughness/PeakTrajectoryTracker.ts`)
- Fixed-size Struct-of-Arrays pool (`MAX_TRAJECTORIES = 64`, zero heap allocations).
- Tracks candidate peaks in **both** F0-normalized frequency ($f / f_0$) and absolute Hz so genuine sub-harmonics track smoothly during vibrato and portamento while sporadic 1-frame noise spikes stay at low persistence ($\tau \approx 32\text{ ms}$).
- Resets cleanly on unvoiced pauses ($\ge 4$ frames) or abrupt melodic jumps ($> 2.5$ semitones) so stale notches never linger after pitch transitions.

### 3.3 `VibratoProtection` (`src/dsp/analysis/roughness/VibratoProtection.ts`)
- Maintains a 20-frame causal circular F0 history (zero lookahead) to estimate vibrato depth (cents), oscillation rate (Hz), and instantaneous F0 slew rate (semitones/sec).
- Computes dynamic harmonic protection half-widths scaled linearly with harmonic order $m$:
  $$\Delta f(m) = \min\!\big(c_{\max} f_0,\; \Delta f_{\text{base}} + v_{\text{prot}} \cdot (m f_0 (\delta_{\text{vib}} + \delta_{\text{glide}}) + f_{\text{side}}(m))\big)$$
  where $c_{\max} \le 0.255$ guarantees protection of harmonic FM cores without swallowing genuine $f_0/3$ ($0.333 f_0$) or $f_0/2$ ($0.50 f_0$) sub-harmonics during simultaneous rough + vibrato singing.
- Scores inter-harmonic peaks near $m f_0 \pm k f_{\text{vib}}$ ($k = 1 \dots 4$) for FM/AM vibrato sideband likelihood, discounting peaks that sit squarely on strong $f_0/2$ or $f_0/3$ lattice slots.

### 3.4 `LocalAttenuationKernel` (`src/dsp/processing/selective/LocalAttenuationKernel.ts`)
- Stamps a flat-top raised-cosine (Tukey) notch around each approved candidate's parabolic bin (`peakInterpBin[i]`), sized to the true sinusoidal main lobe (`~0.55–1.20` bin core, `~2.1–3.2` bin half-width) and strictly clamped against the adjacent lower and upper harmonic protection edges.
- Overlapping candidates combine via **bounded maximum attenuation** (`maxAtten[k] = max(maxAtten[k], att)`), never compounding multiplicatively into runaway spectral holes.

### 3.5 `SelectiveSpectralMask` & `MaskTemporalSmoother` (`src/dsp/processing/selective/`)
- Applies `harmProt[k]` shield (`a *= 1 - harmProt[k]`) and a diffuse residual skirt guard (`resGuard = residualPreserve * diffuseRatio[k] * (1 - 0.85 * coreWeight[k])`).
- Converts attenuation to target gain strictly bounded within $[10^{-\text{maxAttenDb}/20}, 1.0]$ with DC (`k = 0`) and Nyquist (`k = N/2`) pinned at `1.0`.
- `MaskTemporalSmoother` maintains Mode C's isolated temporal state (strictly decoupled from Mode B's `SpectralMask`) with asymmetric attack/release and fast release (`<= 18 ms`) on pitch jumps, unvoiced frames, or transients.

---

## 4. Mode C Parameters & Orthogonal Roles

| Parameter | Range | Default | Role in Mode C |
|---|---:|---:|---|
| `selectivity` | `0–100%` | `70%` | Controls the approval threshold (`0.16 + 0.42 * selectivity`). Higher = stricter rejection of weak/ambiguous peaks. |
| `persistence` | `0–100%` | `50%` | Weights trajectory persistence. `0%` responds immediately (1 frame); `100%` demands multi-frame tonal stability. |
| `vibratoProtect` | `0–100%` | `80%` | Scales dynamic harmonic-order protection zones and FM/AM sideband discrimination. |
| `latticeConfidence` | `0–100%` | `60%` | Exponent (`0.32 + 1.18 * latticeConfidence`) weighting commensurable $f_0/2$ & $f_0/3$ lattice membership. Lower values allow isolated inter-harmonic peaks. |
| `maxAttenuationDb` | `0–36 dB` | `24 dB` | Hard upper ceiling on local notch depth (`minGain = 10^(-maxAttenDb / 20)`). |

Shared Expression controls (`amount`, `adaptive`, `sensitivity`, `residualPreserve`, `transientPreserve`, `attackMs`, `releaseMs`, `bandLowHz`, `bandHighHz`) continue to apply cleanly. Mode C resets its isolated state whenever switching into or out of Mode C (`A <-> B <-> C`).
