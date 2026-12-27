# VELUDO — Mode C Decomposed Roughness Evidence Model (`ROUGHNESS_EVIDENCE.md`)

## 1. Design Philosophy: Explicit, Inspectable Evidence

Rather than using a black-box threshold or broad inter-harmonic gate, Mode C evaluates every non-harmonic candidate spectral peak $i$ through **five explicit, independently inspectable evidence factors** (`src/dsp/analysis/roughness/RoughnessEvidence.ts`):

$$E_{\text{combined}}[i] = G_{\text{global}} \cdot E_{\text{lattice}}[i] \cdot E_{\text{tonal}}[i] \cdot E_{\text{persist}}[i] \cdot E_{\text{harmSep}}[i] \cdot E_{\text{modDiscrim}}[i] \in [0, 1]$$

Every factor is stored in a dedicated pre-allocated `Float64Array(MAX_SPECTRAL_PEAKS)` (`evLattice`, `evTonal`, `evPersistence`, `evHarmonicSep`, `evModDiscrim`, `evCombined`) so unit tests, diagnostics, and offline analysis can audit **exactly why** any peak was approved or rejected.

---

## 2. Factor-by-Factor Breakdown

### 2.1 Global Pitch, Voicing & Transient Gate ($G_{\text{global}}$)
$$G_{\text{global}} = \text{smoothstep}(0.30, 0.72, c_{\text{pitch}}) \cdot \text{smoothstep}(0.28, 0.68, c_{\text{voice}}) \cdot \max\!\big(0,\, 1 - p_{\text{transPreserve}} \cdot \text{clamp}(1.55(p_{\text{trans}} - 0.12))\big)$$
- Immediately suppresses candidate approval during unvoiced fricatives/sibilants, silence, uncertain pitch, or consonant plosive attacks.

### 2.2 Sub-Harmonic Lattice Compatibility ($E_{\text{lattice}}[i]$)
- `SubHarmonicLattice` computes each peak's local Gaussian proximity to $f_0/2$ (`g2`) and $f_0/3$ (`g3`), modulated by multi-region structural confidence (`globalF02Confidence`, `globalF03Confidence`) and `ambiguityPenalty`:
  $$s_r = g_r \cdot (0.30 + 0.70 \cdot C_{\text{global}, r}) \cdot P_{\text{ambig}}, \qquad r \in \{2, 3\}$$
- Off-lattice inter-harmonic tones receive only a low baseline score (`0.12 * ambiguityPenalty`).
- User `latticeConfidence` ($u_L \in [0, 1]$) shapes selectivity nonlinearly:
  $$E_{\text{lattice}}[i] = (\text{peakLatticeScore}[i])^{0.32 + 1.18 u_L}$$
  - At default `60%` (`exp = 1.03`), a strong multi-region $f_0/2$ or $f_0/3$ series scores `~0.85–1.00`, while a spurious off-lattice tone (`2.19 * f0`) scores `~0.11` and is rejected.
  - Lowering `latticeConfidence` to `15%` (`exp = 0.50`) lets a valid isolated $2.5 f_0$ peak (`score ~ 0.45`) reach `~0.67` for targeted notching.

### 2.3 Tonal Prominence & Sinusoidal Sharpness ($E_{\text{tonal}}[i]$)
- Combines global 25-bin prominence (`peakProminenceDb[i]`) with **1-bin parabolic sinusoidal curvature** (`peakCurvatureDb[i] = logMag[k] - 0.5 * (logMag[k-1] + logMag[k+1])`), pre-computed directly inside `SpectralPeakDetector` from the parabolic interpolation triplet (`lPrev`, `lCurr`, `lNext`) for exact invariance across `'full'`, `'scalar'`, and `'off'` telemetry modes:
  - Why curvature matters: On $f_0/3$ period tripling at `220 Hz / 2048 FFT`, peaks sit only `~3.1 bins` apart, lifting the 25-bin 25th-percentile floor artificially. Meanwhile, a Kaiser/Hann sinusoid maintains `peakCurvatureDb >= 3.2 dB` even at exact half-bin offsets (`k + 0.5`), whereas broadband breath fluctuations remain broad and low-curvature.
  - `tonalScore = max(promScore, curvTonal) * (0.20 + 0.80 * max(bwScore, curvTonal))`.

### 2.4 Temporal Trajectory Persistence ($E_{\text{persist}}[i]$)
- `PeakTrajectoryTracker` tracks non-harmonic peaks in F0-normalized frequency ($f/f_0$) and computes exponential age persistence $p_{\text{raw}} = 1 - e^{-\text{ageMs} / 32\text{ ms}}$.
- User `persistence` ($u_P \in [0, 1]$) interpolates smoothly between immediate response (`u_P = 0`: floor `0.78`) and strict multi-frame stability (`u_P = 1`: floor `0.0`, exponent `1.45`).
- Verified in `src/tests/mode-c.test.ts` Test 7: on a brief 24 ms burst, `persistence = 95%` cuts approved peak-frames from `20` down to `3` while retaining `> 12 dB` attenuation on sustained roughness.

### 2.5 Harmonic Separation ($E_{\text{harmSep}}[i]$) & Modulation Discrimination ($E_{\text{modDiscrim}}[i]$)
- $E_{\text{harmSep}}[i]$ smoothly suppresses any candidate encroaching on the dynamic harmonic protection half-width (`harmonicProtHalfHz[m]`) computed by `VibratoProtection`.
- $E_{\text{modDiscrim}}[i] = 1 - u_{\text{vibProt}} \cdot \text{peakModulationScore}[i]$ downweights FM/AM vibrato sidebands located at $m f_0 \pm k f_{\text{vib}}$ without blocking peaks seated squarely on commensurable $f_0/2$ or $f_0/3$ slots.

---

## 3. Approval Decision & Smooth Attenuation Strength

A candidate peak is approved iff:
$$E_{\text{combined}}[i] \ge \theta_{\text{approve}} = 0.16 + 0.42 \cdot u_{\text{selectivity}}$$
At default `selectivity = 70%`, $\theta_{\text{approve}} = 0.454$. Approved candidates map smoothly (never abruptly) to notch strength:
$$S_{\text{approved}}[i] = 0.25 + 0.75 \cdot \text{smoothstep}\!\big(0.94\,\theta,\; \min(0.96,\, \theta + 0.22),\; E_{\text{combined}}[i]\big)$$
When `approvedCount === 0`, `SelectiveSpectralMask` drives the smoothed mask cleanly back to exact unity (`G[k] = 1.0`), ensuring near-zero distortion on clean vocals.

---

## 4. Ambiguous Signal Behavior

Mode C is intentionally **conservative** on ambiguous inputs:
- **Legitimate lower octave ($f_0/2$ fundamental)**: Detected as a clean harmonic series at the lower pitch -> `approvedCount === 0` (`< -60 dBFS` RMS error).
- **Sub-harmonics stronger than primary harmonics (`ambiguous_subharmonics`)**: `ambiguityPenalty` scales confidence down smoothly to prevent misclassifying a genuine low note as roughness.
- **Dual monophonic voices / low SNR**: Reduced `pitchConfidence` and `ambiguityPenalty` trigger graceful retreat toward neutral with zero numerical instability.
