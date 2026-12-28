# VELUDO — M1 / M1.1 / M2.1 / M2.2 / M2.3 DSP Reference & Scientific Traceability

Primary scientific reference:
- Fabig, L.; Janer, J. (2004). *Transforming Singing Voice Expression – The Sweetness Effect*. Proc. 7th Int. Conf. on Digital Audio Effects (DAFx-04), Naples, Italy, pp. 1–6.

Secondary background reference (for future M2/M3 expansion):
- Loscos, A.; Bonada, J. (2004). *Emulating Rough and Growl Voice in Spectral Domain*. DAFx-04.

This document explicitly distinguishes **scientific formulations from the paper**, **engineering reinterpretations**, and **experimental M1 hypotheses**.

---

## 1. STFT Analysis & Synthesis Core

- **Paper Reference**: Fabig & Janer Section 3.1 specify a Kaiser-Bessel analysis window of ~46 ms (2048 samples at 44.1 kHz) with STFT analysis/synthesis and overlap-add.
- **M1 Implementation**:
  - Supports FFT sizes `1024`, `2048` (default), and `4096` with default hop size `N / 4` (75% overlap; 512 samples for `N = 2048`).
  - Supports periodic Hann and Kaiser-Bessel ($\beta = 6.0$) windows.
  - Weighted Overlap-Add (WOLA) divides each emitted hop sample by the exact periodic squared-window sum $\sum_m w_a[h + mH] w_s[h + mH]$, yielding bit-exact (`-Infinity dBFS` in Float32) neutral reconstruction for both Hann and Kaiser-Bessel windows.
  - Real-to-complex FFT preserves exact real DC (`bin 0`), exact real Nyquist (`bin N/2`), and Hermitian conjugate symmetry on inverse synthesis.

## 2. Fundamental Frequency (F0) Estimation & Tracking

- **Paper Reference**: Fabig & Janer detect spectral peaks and estimate pitch + voiced/unvoiced decision from spectral peaks (CLAM Spectral Peak Processing).
- **M1 / M1.1 Reinterpretation (Hybrid Time-Frequency Multi-Cue Detector)**:
  - Pure spectral-peak pitch detectors can struggle on strong formants or low-SNR voices, while pure time-domain YIN locks onto $f_0/2$ or $f_0/3$ under vocal fold period doubling or period tripling.
  - VELUDO combines:
    1. **YIN CMNDF** ($d'(\tau)$) with parabolic lag interpolation and explicit separation of **requested**, **supported** (`sampleRate / floor(fftSize * 0.62)`), and **effective** F0 ranges. Buffers are pre-allocated to `maxBufferLag + 2`, allowing zero-allocation dynamic `setFrequencyRange(minHz, maxHz)` updates at runtime (`50 Hz – 2000 Hz`). When `< 1.85` periods fit within `fftSize`, confidence is smoothly attenuated and `nearBoundaryWarning` is raised. Since M2.1, the difference function $d(\tau)$ supports pluggable backends: `reference` (direct $O(W \cdot L)$) and `optimized` (default; exact 2-real-in-1-complex $O(N \log N)$ FFT cross-correlation with energy prefix sums and M2.2 mean-centering against DC catastrophic cancellation — see [`YIN_FFT_DERIVATION.md`](./YIN_FFT_DERIVATION.md)).
    2. **Multi-Candidate Generation (M1.1 Hardened)**: Seeds the candidate pool with the **first two smallest-lag local minima below YIN threshold (`0.30`)** (preventing high-register 96 kHz fundamentals from being crowded out by multi-period integer-lag aliases), followed by the global minimum and top deepest local minima plus their explicit $2\times$, $3\times$, and $0.5\times$ multiples.
    3. **Formant-Invariant Spectral Asymmetry Scoring**:
       - Local odd-to-even envelope ratio $\rho_2$: compares odd partials $(2k-1)f_c$ against bracketing even partials $(2k-2)f_c, 2k f_c$. Penalizes $f_0/2$ period-doubling aliases even under strong vocal formant tilt.
       - Local non-3rd-to-3rd envelope ratio $\rho_3$: compares $(3k-2)f_c, (3k-1)f_c$ against bracketing $3k f_c$ partials. Penalizes $f_0/3$ period-tripling aliases.
       - Local half-integer and third-integer midpoint checks penalize $2 f_0$ (octave-up) and $3 f_0$ (strong-formant harmonic) aliases.
    4. **Harmonic Peak Refinement**: Weighted parabolic log-magnitude refinement across low harmonics $m = 1 \dots 5$ achieves `< 1 cent` error on stationary harmonic test signals.
    5. **Temporal Continuity (`PitchTracker`, M1.1 Hardened)**: Soft Gaussian continuity bonus around `prevF0` with calibrated hysteresis so transient jitter is suppressed without locking permanently onto onset errors. After 4 consecutive unvoiced frames, `clearHistory()` resets `historyF0`, `historyPos`, and `historyCount` coherently, and `computeStability()` reads strictly valid positive finite circular entries. Non-finite `f0` or `confidence` observations are safely rejected. Pitch is **never** quantized to musical semitones.

## 3. Spectral Peak Classification

- **Paper Reference**: Section 3.2 divides the spectrum into regions centered on integer multiples $m f_0$ and selects the maximum peak per region as the representative Harmonic Peak.
- **M1 Extension (3-Way Classification)**:
  - Each parabolic-refined local maximum is classified as:
    1. `HARMONIC`: Primary harmonic partial within an adaptive tolerance scaled by $f_0$, FFT bin width $f_s / N$, harmonic order, and user `Harmonic Tolerance` (strictly capped below $0.28 f_0$ so $f_0/3$ partials cannot be captured).
    2. `SUB_HARMONIC`: Tonal inter-harmonic peak inside `[bandLowHz, bandHighHz]` exhibiting narrow bandwidth and prominence $\ge 5.5\text{ dB}$ above the local 25th-percentile spectral noise floor.
    3. `RESIDUAL`: Low-prominence diffuse noise peaks, broad aperiodic energy, or out-of-band/unvoiced peaks.
  - **M2.1 Local Noise-Floor Backend & M2.2 Peak Curvature**: The local 25th-percentile spectral noise floor (`SpectralPeakDetector.ts`) supports `reference` (per-bin insertion sort) and `optimized` (default; bit-exact parity-split incremental sliding sorted window with deferred peak-only `Math.atan2` and telemetry-aware lazy `Math.log10` — see [`NOISE_FLOOR_OPTIMIZATION.md`](./NOISE_FLOOR_OPTIMIZATION.md)). In M2.2, `SpectralPeakDetector` also records telemetry-invariant `peakCurvatureDb` and `peakMinSideDropDb` directly from the already-computed parabolic triplet `(lPrev, lCurr, lNext)` (zero extra `Math.log10` calls; bit-identical across all telemetry and backend modes) so Mode C can assess tonality cleanly even for densely packed $f_0/3$ partials or half-bin offsets.

## 4. Roughness Estimators

*Disclaimer: These metrics are strictly experimental musical signal-processing descriptors, not medical or clinical diagnostic indicators.*

1. **Paper-Reference Sub-Harmonic Factor (SHF)** (Fabig & Janer Eq. 3 & Eq. 5):
   $$\text{RSH}_r = \frac{|HPeak_r|}{\sum_{i \in r} |SPeak_i|}, \qquad \text{SHF} = \frac{1}{R}\sum_{r:\, f_r \le 3500\,\text{Hz}} (1 - \text{RSH}_r)$$
   - *Reinterpretation*: Fabig & Janer Section 6 noted that raw SHF lacked robustness because weak noise peaks inflated the denominator. VELUDO restricts the sum to classified tonal peaks (`HARMONIC` + `SUB_HARMONIC`) above the local noise floor, mitigating false triggers on clean breathy voices.
2. **Experimental Energy-Distribution Variant (`energySubHarmonicity`)**:
   - Computes the bin-level ratio of tonal excess inter-harmonic energy (squared magnitude exceeding `1.15 * noiseFloor`) to total harmonic + inter-harmonic tonal energy below 3.5 kHz, compressed via square root to `[0, 1]`. Both metrics remain selectable for live comparison.

## 5. Sweetness Algorithms (Mode A vs Mode B vs Mode C)

### Mode A — Reference (Inspired by Fabig & Janer Section 4.1)
- Renders a pure harmonic complex spectrum $H[k]$ by convolving each classified primary harmonic peak with the pre-computed causal analysis window Fourier transform $W_{\text{causal}}(\delta)$ (`WindowSpectrumLUT`).
- **Phase-Coherence Engineering Decision**: Rather than generating synthetic unwrapped oscillator phases, each harmonic phasor is anchored to the observed STFT bin:
  $$H[k] = \frac{X[k_p]}{W_{\text{causal}}(k_p - k_0)} \cdot W_{\text{causal}}(k - k_0)$$
  This guarantees $H[k_p] = X[k_p]$ identically at the peak center and exact inter-frame phase continuity across the main lobe.
- `ResidualPreserver` optionally restores `residualPreserve` fraction of the diffuse noise floor (clamped to `1.25 * noiseFloor`) in non-harmonic bins so breathiness is preserved while prominent tonal sub-harmonics remain suppressed.
- Final complex interpolation inside `[bandLowHz, bandHighHz]` (untouched outside, analogous to the paper's 13 kHz upper boundary):
  $$Y[k] = (1 - \alpha) X[k] + \alpha H_{\text{res}}[k]$$

### Mode B — Adaptive Spectral Mask (Default Experimental Alternative)
- Modifies magnitude selectively while strictly preserving original STFT phase:
  $$Y[k] = X[k] \cdot G[k]$$
- Constructs smooth flat-top raised-cosine protection domes $P_{\text{harm}}[k] \in [0, 1]$ around primary harmonics (zero alteration at harmonic cores), smoothly transitioning to attenuated gain floor $G_{\text{sub}}[k]$ in inter-harmonic zones.
- Protects diffuse stochastic bins sitting near the local noise floor via `ResidualPreserver`, and applies gentle 3-tap spectral smoothing + asymmetric per-bin temporal smoothing to prevent binary gating artifacts and musical noise.
- **State Isolation**: Mode B's temporal state (`spectralMask.mask`) is strictly isolated from Mode A diagnostics (`appliedGainView`) and Mode C (`selectiveMask`), resetting cleanly across mode transitions.

### Mode C — Selective Sub-Harmonic Attenuation (M2.2 Experimental)
- Preserves original STFT phase via a **unit-neutral** selective mask:
  $$Y[k] = X[k] \cdot G_{\text{sel}}[k], \qquad G_{\text{sel}}[k] \in [G_{\min}(\text{maxAttenuationDb}),\, 1.0]$$
- Unlike Mode B (which attenuates inter-harmonic regions broadly around harmonic domes), Mode C starts from $G_{\text{sel}}[k] = 1.0$ everywhere and carves tight flat-top raised-cosine notches (`LocalAttenuationKernel`) **only** around candidate peaks backed by explicit 5-factor roughness evidence (`RoughnessEvidence`):
  1. **Commensurable Lattice Support (`SubHarmonicLattice`)**: Evaluates coherent $f_0/2$ (period doubling) and $f_0/3$ (period tripling) lattice alignment with conservative `ambiguityPenalty` when harmonic spacing approaches main-lobe resolution.
  2. **Curvature-Aware Tonality**: Combines prominence above the local noise floor with parabolic `peakCurvatureDb` so closely packed $f_0/3$ peaks and exact half-bin partials remain separable from diffuse breath noise.
  3. **Zero-Lookahead Trajectory Persistence (`PeakTrajectoryTracker`)**: Tracks up to `MAX_TRAJECTORIES = 64` inter-harmonic tracks in both $f_0$-normalized ratio and Hz space, suppressing transient/consonant spikes while resetting cleanly on pauses or abrupt pitch jumps.
  4. **Vibrato-Protected Harmonic Separation (`VibratoProtection`)**: Estimates causal vibrato depth/rate/slew over 20 frames, widening harmonic protection bands up to a hard cap ($\le 0.255 f_0$ so $f_0/3$ stays reachable) and penalizing harmonic-locked FM/AM sidebands.
  5. **Diffuse Skirt Guard & Bounded Smoothing (`SelectiveSpectralMask`, `MaskTemporalSmoother`)**: Enforces DC/Nyquist unity (`1.0`), harmonic shields, residual skirt preservation, and asymmetric per-bin temporal smoothing.
- See [`MODE_C_ALGORITHM.md`](./MODE_C_ALGORITHM.md) and [`ROUGHNESS_EVIDENCE.md`](./ROUGHNESS_EVIDENCE.md) for full equations and design details.

### Mode C2 — Dynamic Harmonic Protection & Low-Register Guard (M2.3 Experimental)
- Isolated opt-in refinement (`ModeC2Mask.ts`) leaving Mode C (`'C'`) numerically untouched.
- Enforces post-smoother harmonic collision recovery (`collisionRelMs = 3.2 ms` + confidence-gated harmonic floor blended at `0.88/hop`) so rapid F0 jumps or wide vibrato never leave newly arrived primary harmonics attenuated by stale temporal notches.
- Adds accelerated obsolete-notch release during pitch motion, 64-slot normalized-frequency approval hysteresis, RMS attack/offset envelope guarding, 4-hop post-unvoiced recovery ramping, and `SpectralResolvability` (`resolvabilityGuard`) low-register scaling (`docs/DYNAMIC_HARMONIC_PROTECTION.md`, `docs/LOW_REGISTER_LIMITATIONS.md`).

### Mode BC — Experimental Single-STFT Hybrid B/C Blend (M2.3 Experimental)
- Isolated opt-in single-STFT convex mask blend (`HybridBCMask.ts`): $G[k] = (1 - w[k]) G_{C2}[k] + w[k] G_{B}[k]$.
- Engages $w[k] > 0$ only when positive unexplained aperiodic roughness is detected (both elevated `SHF` and `energySubHarmonicity` alongside low structured lattice confidence), strictly gated by harmonic protection, diffuse breath ratio, pitch/voicing/stability/transient/resolvability gates, and `hybridMixCap` (`docs/HYBRID_BC_EVALUATION.md`).

## 6. Expression Adaptive Control (EAC)

- **Paper Reference**: Section 5 weights SHF by the EpR Excitation Slope and smooths via frame-rate moving average; bypasses unvoiced frames.
- **M1 / M1.1 Implementation (`AdaptiveController.ts`)**:
  - Blends manual `Amount` (`adaptive = 0%`) and roughness-driven modulation (`adaptive = 100%`) scaled by `Sensitivity`.
  - Applies smooth S-curve gates on `pitchConfidence` and `voicingConfidence` (avoiding hard voiced/unvoiced clicks).
  - Applies rapid transient protection withdrawal (`1 - transientPreserve * transientProbability`) triggered by adaptive log-spectral flux and RMS surges (`TransientDetector.ts`).
  - Smooths `effectiveAlpha` with independent `Attack` (5–200 ms) and `Release` (20–500 ms) one-pole envelopes.

## 7. Paper Scope Intentionally Deferred to M2+

Per M1/M1.1 scope boundaries, the following paper components are intentionally deferred (while the EpR excitation slope diagnostic is already exposed):
- Intonation Modification (IM — pitch contour smoothing / transposition).
- Vocal Tract Excitation Modification (VTEM — EpR spectral slope equalization).
