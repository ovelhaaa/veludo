# VELUDO — Real Vocal Evaluation Corpus & Local Manifest Protocol

**Module**: `src/audio/VocalCorpusCatalog.ts`  
**Template Manifest**: `docs/vocal_corpus_manifest.template.json`

---

## 1. Zero-Audio Repository Policy

VELUDO does **not** commit, bundle, or fabricate third-party copyrighted vocal recordings or synthetic placeholders disguised as real voices. All real vocal evaluation files remain strictly **local** on the evaluator's workstation and are indexed via a structured JSON manifest (`veludo-vocal-corpus-v1`) loaded into Blind Listening Lab V2.

---

## 2. Recommended 12-Category Real Vocal Corpus Coverage

`docs/vocal_corpus_manifest.template.json` defines 12 structured categories covering the real-world vocal phenomena required to validate VELUDO before freezing the DSP core:

| # | Category Key | Clinical / Musical Purpose | Recommended Register |
| --- | --- | --- | --- |
| 1 | `clean_sustained_vowel` | Transparency baseline on healthy modal phonation | Mid (180–350 Hz) |
| 2 | `clean_wide_vibrato` | Verify vibrato sidebands are not mistaken for sub-harmonics | Mid–High |
| 3 | `clean_breathy_soft` | Verify diffuse air / whisper naturalness preservation | Mid–High |
| 4 | `mild_hoarseness` | Subtle pressed / breathy roughness (`EAC` sensitivity test) | Mid |
| 5 | `moderate_roughness_subharmonic` | Audible `f0/2` or `f0/3` sub-harmonic roughness | Mid |
| 6 | `heavy_growl_fry` | Strong vocal fry / growl / diplophonia stress test | Low–Mid |
| 7 | `low_register_bass` | Bass / low baritone (`55–120 Hz`) FFT 2048 vs 4096 test | Low |
| 8 | `high_register_soprano` | High soprano (`500–1200 Hz`) formant & harmonic stability | High |
| 9 | `rapid_melisma_glissando` | Fast pitch runs / jumps testing Mode C2 dynamic harmonic shield | Mid–High |
| 10 | `spoken_mixed_consonants` | Unvoiced plosives, fricatives (`/s/`, `/f/`, `/t/`), pause recovery | Speech / Mixed |
| 11 | `onset_offset_dynamics` | Soft breathy vs abrupt glottal attacks and phrase decays | Mid |
| 12 | `room_or_low_snr_take` | Non-ideal studio take with mild room noise / mic bleed | Any |

---

## 3. Manifest Schema (`veludo-vocal-corpus-v1`)

Each entry records:
- `id` (unique string identifier, e.g., `vc_05_moderate_rough`)
- `label` (human-readable label)
- `category` (one of the 12 canonical `VocalCorpusCategory` values)
- `localRelativePath` (local path on evaluator's machine — never uploaded)
- `register` (`bass | baritone | tenor | alto | mezzo | soprano | mixed`)
- `roughnessType` (`none | periodic_subharmonic | aperiodic_hoarse | mixed | vocal_fry | breathy`)
- `estimatedF0RangeHz` (`[minHz, maxHz]`)
- `licenseOrSource` (provenance / recording consent note)
- `suggestedRegions` (array of `{ label, startSec, endSec }` targeting specific transitions or rough vowels)

Use `validateCorpusManifest(raw)` in `src/audio/VocalCorpusCatalog.ts` (or import via the **Corpus & Summary** drawer in Blind Listening Lab V2) to validate local manifests before running sessions.

---

## 4. Non-Fabricating Session Aggregator (`aggregateListeningSessions`)

Evaluators export completed Blind Listening Lab V2 JSON logs and load one or more files into `aggregateListeningSessions(trials)`:

- **Explicit Missing-Data Tracking**: Every criterion reports `ratedCount`, `missingCount`, `mean`, `median`, `min`, and `max`. Criteria with zero ratings return `mean: null` — **never** `0` or `3`.
- **Small-Sample Warning**: Sets `insufficientSampleWarning: true` whenever `totalTrials < 10`, preventing premature statistical claims.
- **Per-Algorithm & Per-Category Breakdown**: Aggregates preference win counts (`preferenceWins`, `preferenceWinRate`) and per-criterion statistics by algorithm (`A`, `B`, `C`, `C2`, `BC`), protocol (`equal_amount`, `matched_attenuation`, `perceptually_matched`), and corpus entry.
- **Honest Repository State**: Currently `0` human sessions are stored in this repository. Running real-voice blind trials with this infrastructure is the **primary open gate** in `docs/DSP_FREEZE_CRITERIA.md`.
