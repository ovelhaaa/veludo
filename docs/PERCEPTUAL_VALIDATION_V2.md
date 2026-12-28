# VELUDO — Perceptual Validation V2 (Blind Listening Lab V2)

**Modules**: `src/audio/BlindListeningController.ts`, `src/ui/components/BlindListeningLab.tsx`  
**Schema**: `veludo-m23-blind-listening-v2`

---

## 1. Methodological Limitations Corrected from M2.2

The M2.2 blind listening utility suffered from five methodological flaws that could bias perceptual comparisons:

1. **Playback reset on A/B/C switch**: Switching candidates restarted playback from `t = 0`, preventing instantaneous comparison of the same vocal syllable or transition.
2. **Loudness-matched Delta contamination**: Computing Delta Listen from loudness-matched wet buffers mixed broadband gain offset into the removed-component residual.
3. **Mutable session parameters**: Changing rack sliders mid-trial could silently desynchronize rendered candidates from exported trial metadata.
4. **Pre-filled neutral ratings**: Defaulting unrated criteria to `3` artificially pulled aggregate means toward the midpoint and masked missing data.
5. **No pre-roll warm-up on excerpt slicing**: Slicing a short vocal excerpt directly at `t_start` caused YIN/STFT/temporal-persistence startup transients at the very start of the evaluated phrase.

---

## 2. Architecture of Blind Listening Lab V2

### 2.1 Synchronized Crossfaded Audition Transport (`SynchronizedAuditionTransport`)
- Maintains a single authoritative playhead position `posSec` modulo the selected region duration.
- Switching between `Original`, `X`, `Y`, `Z`, `DSP Delta`, or `Audition Delta` schedules a **18 ms equal-power crossfade** starting at the **exact current playhead offset** (`offsetSec`), guaranteeing **at most one active primary voice** at any moment (and strict immediate cleanup on stop or session invalidation).
- Tested deterministically via `MockTransportBackend` in `src/tests/m2-3.test.ts` #11.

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

### 2.4 Immutable Frozen Render Snapshot (`BlindSessionSnapshot`)
- Every prepared session freezes (`Object.freeze` recursively) its `sessionId`, source `audioSha256`, `regionStartSec`, `regionEndSec`, `preRollSec`, `protocol`, `mapping` (`X/Y/Z -> algorithm`), and per-candidate `params` + `levelMatchGainDb` + `removedEnergyDb`.
- Any subsequent change to source audio or rack parameters invalidates the active session and forces an explicit re-render rather than contaminating metadata.

### 2.5 Three Controlled Comparison Protocols
1. **Equal Nominal Amount** (`equal_amount`): All three blinded candidates run at the identical rack `amount`.
2. **Matched Attenuation** (`matched_attenuation`): Bounded binary search adjusts each candidate's `amount` so removed-energy Delta RMS matches the reference candidate within tight bounds.
3. **Perceptually Matched** (`perceptually_matched`): Allows explicit per-algorithm nominal amounts calibrated before blinding.

### 2.6 Non-Biased Rating Discipline & Export
- Evaluators rate 7 criteria (`roughnessReduction`, `naturalness`, `vibratoPreservation`, `breathPreservation`, `timbralIntegrity`, `artifactAbsence`, `transitionQuality`) plus `overallPreference` (`original | X | Y | Z | tie`).
- Every criterion initializes to **`null` (`N/A`)** — never `3` or `0`.
- Submission is blocked unless the evaluator has actually auditioned at least one target and entered at least one non-null rating or overall preference.
- **JSON export** preserves explicit `null` values; **CSV export** writes empty cells for unrated fields, never fabricated scores.

---

## 3. Current Perceptual Evidence Status

**Zero real human listening trials have been executed or fabricated inside this repository.** The Blind Listening Lab V2 and `VocalCorpusCatalog` provide the complete, verified protocol for human evaluators to run real vocal sessions and produce statistically honest summaries.
