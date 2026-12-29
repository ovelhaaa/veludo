# VELUDO — Perceptual Validation V2 / M2.4 Hardened Protocol (Blind Listening Lab)

**Modules**: `src/audio/BlindListeningController.ts`, `src/audio/VocalCorpusCatalog.ts`, `src/ui/components/BlindListeningLab.tsx`  
**Schema**: `veludo-m24-blind-listening-v3` *(fully backward-compatible on import with `veludo-m23-blind-listening-v2`)*

---

## 1. Methodological Limitations Corrected (M2.3 + M2.4)

### Corrected in M2.3
1. **Playback reset on A/B/C switch**: Switching candidates restarted playback from `t = 0`, preventing instantaneous comparison of the same vocal syllable or transition.
2. **Loudness-matched Delta contamination**: Computing Delta Listen from loudness-matched wet buffers mixed broadband gain offset into the removed-component residual.
3. **Mutable session parameters**: Changing rack sliders mid-trial could silently desynchronize rendered candidates from exported trial metadata.
4. **Pre-filled neutral ratings**: Defaulting unrated criteria to `3` artificially pulled aggregate means toward the midpoint and masked missing data.
5. **No pre-roll warm-up on excerpt slicing**: Slicing a short vocal excerpt directly at `t_start` caused YIN/STFT/temporal-persistence startup transients at the start of the evaluated phrase.

### Corrected in M2.4
6. **Protocol ambiguity (`matched_attenuation`)**: Matching `|wetRaw - dry|` Delta RMS on real recordings was conflated with true sub-harmonic roughness attenuation, even though Delta RMS also counts altered harmonics or breath. M2.4 splits this explicitly into `matched_subharmonic_attenuation` (ground-truth stems only) and `matched_delta_energy` (removed-energy proxy).
7. **Monotonic binary search assumption**: Adaptive/EAC algorithms (e.g. Mode C/C2/BC) are not guaranteed strictly monotonic in `amount`. M2.4 replaces naive binary search with a coarse `0..100%` scan + bracket/ternary refinement that reports `incomplete` honestly if the target cannot be achieved within tolerance.
8. **Paused button clicks counted as auditioning**: Previously, clicking a candidate tab while transport was paused could mark it "auditioned". M2.4 tracks real active-playback exposure (`normalMs`, `dspDeltaMs`, `auditionDeltaMs`, `totalMs`, `playbackStarts`) strictly while transport is playing.
9. **Unheard-slot ratings & ungrounded preferences**: M2.4 rejects submissions containing ratings on slots with `totalMs === 0`, rejects `overallPreference` pointing to an unheard target or with `< 2` auditioned targets, and separates `complete` vs `partial` trials in aggregation.
10. **Unsanitized snapshot parameters**: M2.4 passes all candidate parameters through `sanitizeParameters()` before rendering and freezing into `ImmutableTrialSnapshot`.

---

## 2. Architecture of Blind Listening Lab (`v3`)

### 2.1 Synchronized Crossfaded Audition Transport & Active Exposure Tracking
- Maintains a single authoritative playhead position `posSec` modulo the selected region duration.
- Switching between `Original`, `X`, `Y`, `Z`, `DSP Delta`, or `Audition Delta` schedules an **18 ms equal-power crossfade** starting at the **exact current playhead offset** (`offsetSec`), guaranteeing **at most one active primary voice** at any moment.
- **Active-Playback Exposure Ledger (`AuditionExposureSnapshot`)**: Accumulates real elapsed playback milliseconds (`normalMs`, `dspDeltaMs`, `auditionDeltaMs`, `totalMs`, `playbackStarts`) per target (`original`, `X`, `Y`, `Z`) exclusively while playback is actively running. Clicking target buttons while paused accumulates exactly `0 ms`.

### 2.2 Waveform Region Selection & Pre-Roll Rendering
- Evaluators select any `[regionStartSec, regionEndSec]` excerpt interactively on the waveform canvas.
- Before rendering each candidate (`A`, `B`, `C`, `C2`, or `BC`), the engine prepends up to **0.40 seconds of actual preceding audio** (`preRollSec`) from the source recording, processes the full pre-rolled span with latency compensation, and trims the pre-roll cleanly so STFT buffers, YIN pitch trackers, and Mode C/C2 temporal persistence are warmed up prior to `regionStartSec`.

### 2.3 Strict Separation of DSP Delta vs Audition Delta
For every candidate slot `S ∈ {X, Y, Z}`:
- **`dryAligned`**: Latency-aligned region audio (`Float32Array`).
- **`wetRawBySlot[S]`**: Latency-aligned algorithm output with `mix = 100%`, `outputGainDb = 0`, `levelMatch = false`.
- **`wetAuditionBySlot[S]`**: Loudness-matched (`levelMatch = true`, capped to `±6 dB`) audition buffer used for blind comparison.
- **`dspDeltaBySlot[S]`**: `wetRawBySlot[S][n] - dryAligned[n]`. Verified numerically so `max |dry[n] + dspDelta[n] - wetRaw[n]| < 1e-6`.
- **`auditionDeltaBySlot[S]`**: `wetAuditionBySlot[S][n] - dryAligned[n]`, explicitly labeled as including the applied loudness-matching gain (`levelMatchGainDb`).

### 2.4 Immutable Sanitized Render Snapshot (`ImmutableTrialSnapshot`)
- Every prepared session sanitizes all candidate parameters via `sanitizeParameters()`, then recursively freezes (`Object.freeze`) its `sessionId`, `dspVersion` (`2.4.0-m2.4-freeze-candidate`), source `audioSha256`, `regionStartSec`, `regionEndSec`, `preRollSec`, `protocol`, `mapping` (`X/Y/Z -> algorithm`), per-candidate `params`, `calibration` report, `levelMatchGainDb`, and `removedEnergyDb`.
- Any subsequent change to source audio or rack parameters invalidates the active session and forces an explicit re-render rather than contaminating metadata.

### 2.5 Four Controlled Comparison Protocols
1. **Equal Nominal Amount** (`equal_amount`): All three blinded candidates run at the identical sanitized rack `amount`.
2. **Matched Sub-Harmonic Attenuation** (`matched_subharmonic_attenuation`): Matches true sub-harmonic stem attenuation in dB via `evaluateCompositeStemsMultivariate()`. **Strictly requires known `groundTruthStems`** (e.g. synthetic composite stems); disabled in the UI and rejected by `prepareBlindSession()` for unseparated real recordings.
3. **Matched Delta Energy** (`matched_delta_energy`): Matches removed-energy proxy (`|wetRaw - dry|` Delta RMS in dB) across candidates on real recordings, explicitly documented as a broadband removed-energy proxy rather than true roughness reduction.
4. **Perceptually Matched** (`perceptually_matched`): Allows explicit per-algorithm nominal amounts calibrated before blinding.

- **Non-Monotonic `0..100%` Calibration Search**: Both matched protocols perform an 8-point coarse scan (`[0, 15, 30, 45, 60, 75, 90, 100]`) across the full `0..100%` range, detect whether the response curve is monotonic (`checkedMonotonic`), refine the best straddling bracket (or local ternary minimum if non-monotonic), and record a full `CandidateCalibrationReport` (`targetValue`, `achievedValue`, `calibrationError`, `tolerance`, `foundAmount`, `checkedMonotonic`, `achievedTarget`, `incomplete`, `note`). When a target cannot be reached within tolerance, the candidate is flagged `incomplete: true` transparently rather than silently clamped.
- **Legacy `v2` Normalization**: Historical `v2` records with `protocol: 'matched_attenuation'` are normalized via `normalizeBlindTrialRecord()` to protocol interpretation `'legacy_matched_attenuation_delta_rms'` and kept strictly separate from `'matched_subharmonic_attenuation'` in `aggregateListeningSessions()`.

### 2.6 Non-Biased Rating Discipline, Completeness & Export
- Evaluators rate 7 criteria (`roughnessReduction`, `naturalness`, `vibratoPreservation`, `breathPreservation`, `timbralIntegrity`, `artifactAbsence`, `transitionQuality`) plus `overallPreference` (`original | X | Y | Z | tie`).
- Every criterion initializes to **`null` (`N/A`)** — never `3` or `0`.
- `validateTrialSubmission()` enforces:
  - At least one target actually heard during active playback (`totalMs > 0`).
  - Zero ratings allowed on any slot with `totalMs === 0` (slots without playback exposure are disabled in the UI and rejected on submit).
  - `overallPreference` requires at least 2 auditioned targets and cannot select an unheard slot.
  - Classifies each valid trial as **`complete`** (all 3 blinded slots heard and rated) or **`partial`** (subset heard/rated).
- **Aggregation (`VocalCorpusCatalog.ts`)**: Separates `completeTrials` vs `partialTrials`, stratifies `byProtocolInterpretation`, tracks `completeTrialPreferenceWins`, and excludes any unheard-slot ratings (`excludedUnheardRatingCount`).
- **JSON & CSV Export**: JSON (`veludo-m24-blind-listening-v3`) preserves explicit `null` values, exposure ledgers, and calibration reports; CSV preserves all legacy `v2` columns in identical order and appends M2.4 metadata columns after `notes`, writing empty cells for unrated fields.

---

## 3. Current Perceptual Evidence Status

**Zero real human listening trials have been executed or fabricated inside this repository.** Blind Listening Lab (`v3`) and `VocalCorpusCatalog` provide the complete, methodologically hardened protocol for human evaluators to run real vocal sessions and produce honest summaries prior to Product Sound Freeze.
