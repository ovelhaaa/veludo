# VELUDO — Experimental Hybrid BC Evaluation

**Module**: `src/dsp/processing/selective/HybridBCMask.ts`  
**Status**: Strictly opt-in experimental variant (`algorithm: 'BC'`, `hybridMixCap` default `45%`). **NOT promoted to default.**

---

## 1. Scientific Hypothesis

Mode C / C2 excels when vocal roughness manifests as coherent sub-harmonic lattices (`f0/2`, `f0/3`), because narrow spectral kernels remove roughness while leaving broadband breath and clean harmonics untouched. However, real vocal fold irregularities can also exhibit **aperiodic / stochastic roughness** (e.g., glottal jitter, chaotic press, inharmonic sidebands) that does not align cleanly on `f0/2` or `f0/3` lattice slots.

The Hybrid BC hypothesis investigates whether a **single-STFT convex mask blend**:

$$G[k] = (1 - w[k]) \cdot G_{C2}[k] + w[k] \cdot G_{B}[k]$$

can conservatively supplement Mode C2 with an isolated Mode B mask *only* when positive unexplained aperiodic roughness is present, without sacrificing clean-voice or breath-noise transparency.

---

## 2. Methodological Safeguards

1. **Single STFT Pass**: `HybridBCMask` reuses the exact same STFT frame, peaks, harmonic classifier, and residual preserver as Mode C2 — zero extra FFTs, zero extra latency, and isolated `SpectralMask` temporal state (`isolatedMaskB`).
2. **Never Confuses Absence of Lattice with Aperiodic Roughness**:
   - Clean voices and clean breathy voices have `latticeRoughnessConf ≈ 0`, so naively using `1 - latticeRoughnessConf` would bleed Mode B onto clean voices.
   - Instead, `HybridBCMask` requires **both** elevated non-harmonic spectral peak clutter (`SHF` above `0.04..0.14`) **and** excess inter-harmonic energy above the diffuse noise floor (`energySubHarmonicity` above `0.11..0.26`):
     ```
     clutterSupport   = smoothstep(0.04, 0.14, shf) * smoothstep(0.11, 0.26, energySubHarmonicity)
     unexplainedShare = clamp(1 - 1.12 * latticeRoughnessConf, 0, 1)
     unexplained      = clutterSupport * unexplainedShare
     ```
3. **Multi-Gate & Per-Bin Protection**:
   - Global weight `targetGlobalW` is capped by `hybridMixCap` (max `0.65`, default `0.45`) and gated by pitch confidence, voicing confidence, pitch stability, transient protection, and `SpectralResolvability`.
   - Per-bin blend weight `w[k] = gW * (1 - harmProtC[k]) * max(0, 1 - residualPreserve * diffuseRatio[k])` shields primary harmonics and diffuse air from Mode B bleed.

---

## 3. Measured Synthetic Results (`benchmarks/m2_3_results.json`)

| Signal Class | Algo | Diff vs Dry (dBFS) | Affected Bins (%) | Mean `unexplained` | Mean `hybridBlendWeight` | Behavior |
| --- | --- | ---: | ---: | ---: | ---: | --- |
| `clean_vibrato_100c` | **C2 / BC** | -51.16 | 0.7 | 0.000 | **0.000** | Strictly transparent (zero bleed) |
| `clean_breathy_voice` | **C2 / BC** | -65.98 | 4.9 | 0.000 | **0.000** | Strictly transparent (zero bleed) |
| `f0_2_breathy` (structured) | **C2 / BC** | — (10.48 dB atten) | 38.2 | 0.000 | **0.000** | Defers cleanly to Mode C2 |
| `f0_3_breathy` (structured) | **C2 / BC** | — (9.07 dB atten) | 41.3 | 0.002 | **0.000** | Defers cleanly to Mode C2 |
| `mixed_periodic_aperiodic` | **C2 / BC** | — (6.41 dB atten) | 23.6 | 0.002 | **0.000** | Strong `f0/3` lattice keeps C2 in charge |
| `glottal_jitter` (aperiodic) | **B** | -27.47 | 0.0* | — | — | Broad inter-harmonic attenuation |
| `glottal_jitter` (aperiodic) | **C2** | -65.40 | 0.9 | 0.000 | 0.000 | Almost inert (no `f0/2–f0/3` lattice) |
| `glottal_jitter` (aperiodic) | **BC** | **-52.35** | **15.4** | **0.225** | **0.093** | Conservative activation on aperiodic clutter |
| `synthetic_vocal_fry` (85 Hz) | **BC** | -300.00 | 0.0 | 0.303 | **0.000** | Held back by low-register resolvability gate |

*\*Mode B does not populate `modeCAffectedBinsPct`; its spectral mask affects ~75–90% of inter-harmonic bins.*

### Computational Cost
- Isolated `HybridBCMask` module cost at 48 kHz / FFT 2048 (`O/O`): **0.0258 ms/frame** (48 kHz / FFT 4096: **0.0451 ms/frame**).
- Total frame mean at 48 kHz / FFT 2048: `0.5698 ms` (`14.7× RT`), delta vs Mode C = `+0.0871 ms` (`< 0.20 ms` target).

---

## 4. Honest Verdict

- **What works**: Hybrid BC completely obeys all transparency and safety invariants — zero Mode B bleed on clean vibrato, clean breathy voices, pure structured lattices, or unresolvable low-register fry — and activates conservatively (`w ≈ 0.093`, `15.4%` affected bins) on pure aperiodic `glottal_jitter` where Mode C2 is nearly blind (`0.9%` affected bins).
- **What is NOT proven**: On mixed periodic+aperiodic signals where a strong `f0/3` lattice coexists with aperiodic noise, the conservative `1 - 1.12 * latticeConf` gate keeps `w ≈ 0`, so BC produces identical output to C2. Even on `glottal_jitter`, BC's attenuation (`-52.35 dBFS` diff) is far subtler than Mode B (`-27.47 dBFS`), and whether that subtle blend is perceptually preferable or audible on real hoarse human singing voices is **unknown without human blind listening trials**.
- **Recommendation**: Keep `'BC'` strictly as an **opt-in experimental candidate** for Blind Listening Lab V2 comparisons against `B` and `C2` on real hoarse/raspy human recordings; do **not** promote to default and do **not** complicate C++20 Phase 1 unless human listening data confirms a clear perceptual benefit.
