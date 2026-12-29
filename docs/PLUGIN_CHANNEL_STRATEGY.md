# VELUDO — Plugin Channel Architecture Strategy (Mono / Stereo VST3)

**Scope**: M2.4 Section 12 architectural decision record for the future VST3 plugin wrapper (M3). *(Zero stereo DSP is implemented in M2.4; the canonical TypeScript core remains strictly monophonic.)*

---

## 1. Acoustic Context

VELUDO is a monophonic vocal expression processor designed primarily for **lead vocal tracks** (single voice, typically recorded with a single mono microphone). However, real DAW workflows frequently insert vocal plugins on stereo tracks (e.g., mono vocal printed to dual-mono stereo, stereo vocal bus with stereo room ambience, or stereo vocal doubles).

---

## 2. Bus Layouts & Phase 1 Requirements

| Bus Layout | M3 Phase 1 Support | Behavior |
| :--- | :---: | :--- |
| **Mono → Mono** (`1 in / 1 out`) | **Mandatory (Primary)** | Native single-instance `VeludoDspEngine`. Exact `fftSize` PDC. |
| **Mono → Stereo** (`1 in / 2 out`) | **Recommended (Trivial)** | Process mono input through single `VeludoDspEngine`; copy mono output identically to L and R. Zero extra CPU, zero stereo image shift. |
| **Stereo → Stereo** (`2 in / 2 out`) | **Explicit Policy Required (See §3)** | Must never silently create L/R stereo image drift due to independent pitch-tracker divergence! |

---

## 3. Stereo → Stereo Processing Trade-Off Analysis

When inserted on a stereo track (`L`, `R`), four architectures exist:

### Option A: Independent Dual-Mono (Two Unlinked `VeludoDspEngine` Instances)
- **Pros**: Preserves independent L/R stereo signals if L and R contain distinct vocals.
- **Critical Risk (Why NOT default)**: On a centered vocal with subtle stereo room reverb or L/R mic imbalance, independent `PitchDetector` / `VoicingDetector` / `ModeC2Mask` instances can diverge at frame boundaries (e.g., L locks to `f0` one hop earlier than R, or L approves a sub-harmonic notch while R does not). Because spectral masks modulate narrowband energy, divergent L/R masks cause **audible stereo image pumping and phase/timbre shift**. Also doubles CPU (`2×`).

### Option B: Shared Mono Analysis (`Mid = 0.5*(L+R)`) + Linked Spectral Mask Applied to Both L & R (**Recommended Future Stereo Mode**)
- **Mechanism**: Compute `STFT(L)` and `STFT(R)` (2 STFTs), sum `0.5*(L+R)` into a **single** shared analysis pipeline (`PitchDetector`, `SpectralPeakDetector`, `HarmonicClassifier`, `EAC`, `Mode B / Mode C2` mask `G[k]`), and apply the **exact same real-valued phase-preserving mask `G[k]`** identically to both `L[k]` and `R[k]` (`Y_L[k] = X_L[k] * G[k]`, `Y_R[k] = X_R[k] * G[k]`).
- **Pros**:
  - **Zero L/R image shift** (identical gain & zero relative phase distortion between L and R at every bin `k`!).
  - Works natively with **Mode B** and **Mode C2** (both are phase-preserving real masks).
  - Runs the expensive YIN/Peak/Lattice analysis **only once** (`~1.25×` CPU instead of `2×`).
  - Reduces identically to Mono→Mono on dual-mono stereo tracks!
- **Limitation**: Assumes the target vocal is monophonic / centered in the stereo field (not two panned singers singing different pitches simultaneously).

### Option C: Mid-Only Processing (`M/S` Encode → Process `Mid` → Leave `Side` Delayed by `fftSize` Untouched)
- **Pros**: Preserves wide stereo reverb/ambience in `Side` completely untouched (`FixedDelayLine(fftSize)` aligns `Side` sample-accurately); runs only `1` STFT + `1` analysis (`1.0×` CPU).
- **Risk**: If stereo room ambience contains strong early reflections of the rough vocal in `Side`, attenuating roughness in `Mid` while leaving `Side` raw can expose "roughness in the sides" during heavy attenuation. Useful as an optional **Mid-Only** toggle for dry vocal + stereo room tracks, but less predictable than Option B as a default.

### Option D: Safe Pass-Through / Explicit Dual-Mono Warning
- If Stereo→Stereo is not yet implemented in an early M3 prototype, hosts that force stereo buses must either reject stereo bus negotiation (`setBusArrangements` returns `false` for 2-in/2-out, prompting DAWs to use Mono→Mono or Mono→Stereo) or explicitly run Option B (Linked Mask) once verified. Never silently run unlinked dual-mono without explicit user selection.

---

## 4. Concrete M3 Channel Decision

1. **M3 Phase 1 (Initial VST3 Bring-Up)**: Implement **Mono → Mono** (required) and **Mono → Stereo** (identical L/R copy from single engine).
2. **M3 Phase 2 (Full DAW Compatibility)**: Implement **Stereo → Stereo via Option B (Shared Mid Analysis + Linked Real Mask `G[k]` applied identically to L and R)** for Modes B and C2, plus optional **Mid-Only (Option C)** with exact `fftSize`-sample delay alignment on `Side`. Keep unlinked Dual-Mono disabled by default to prevent stereo image drift.
