# VELUDO — Perceptual Evaluation Protocol & Blind Listening Lab (`PERCEPTUAL_EVALUATION.md`)

## 1. Scientific Principle: Objective Metrics Do Not Replace Human Ears

Objective DSP metrics (sub-harmonic attenuation in dB, harmonic delta, residual breath preservation, SDR vs clean target, and affected-bin footprint) verify mathematical correctness and expose clear structural differences between Mode A, Mode B, and Mode C.

However, **objective metrics alone cannot prove perceptual superiority** on real singing voices:
- A deeper synthetic notch can sound more hollow or metallic on real vocal tracts.
- A slightly lower SDR can sound more natural if its spectral envelope or breath texture feels organic.
- Vibrato, vocal fry, chest growl, and formant transitions interact nonlinearly with human auditory masking.

Therefore, VELUDO M2.2 ships a built-in **Blind A/B/C Listening Lab** (`src/ui/components/BlindListeningLab.tsx`) designed for structured, unbiased human evaluation.

---

## 2. Blind Listening Lab Capabilities

1. **Randomized Hidden Assignment (`X`, `Y`, `Z`)**:
   - Each session randomly shuffles `Mode A`, `Mode B`, and `Mode C` behind opaque labels `X`, `Y`, and `Z` using Fisher-Yates randomization.
   - Algorithm identities remain hidden until the listener explicitly clicks **Reveal & Save Session**.
2. **Original Reference & Delta Isolation**:
   - Instant switching between `Original`, `X`, `Y`, `Z` on the exact same playback position.
   - Toggleable **RMS Level Match** (normalizes wet RMS to input RMS so loudness differences never bias preference).
   - Toggleable **Delta Listen** (`wet - latency-aligned dry`) to inspect exactly what each hidden candidate removes.
   - Seamless **Loop** toggle for focused critical listening on short vocal phrases.
3. **Real Vocal & Synthetic Material Support**:
   - Load any local monophonic vocal recording (`.wav`, `.mp3`, `.flac`, `.ogg`, `.m4a` via Web Audio decode) or generate reproducible built-in test clips directly inside the lab.
4. **Structured Subjective Evaluation Rubric (0–10 scales + Notes)**:
   - **Naturalness** (overall human vocal realism)
   - **Roughness Reduction** (perceived attenuation of hoarseness/growl)
   - **Vibrato Preservation** (absence of FM/AM vibrato thinning or wobble)
   - **Breath / Air Preservation** (retention of natural vocal breathiness)
   - **Artifact Freedom** (absence of metallic ringing, musical noise, or watery warble)
   - **Formant / Timbre Integrity** (vowel quality preserved without hollowness)
   - **Overall Preference** (`X` / `Y` / `Z` / `No Preference`) + free-text listener notes.
5. **Local Persistence & JSON Export**:
   - Completed blind sessions are stored locally in browser `localStorage` and can be exported as a structured `.json` report containing full stimulus metadata, exact DSP parameters, randomized mapping, and listener ratings.
   - **Zero Fabricated Data**: VELUDO never pre-populates or simulates human listening scores.

---

## 3. Recommended Blind Evaluation Corpus (For Human Sessions)

To thoroughly evaluate Mode A vs Mode B vs Mode C before M2.3 decisions, run blind sessions across at least these real monophonic vocal categories (44.1 or 48 kHz dry studio recordings):
1. **Clean jazz / pop vocal with wide vibrato** (`80–120 cents`): tests false-positive transparency and vibrato preservation.
2. **Clean airy / breathy bossa nova or ballad vocal**: tests whether diffuse breath remains untouched.
3. **Mildly hoarse chest voice (sustained vowels `/a/`, `/e/`, `/i/`)**: tests gentle sweetness smoothing without losing vocal presence.
4. **Heavy rock / blues vocal with intermittent intentional growl**: tests rapid onset/release tracking across clean-to-rough phrases.
5. **Low baritone / bass rough phonation (`80–130 Hz`)**: tests closely spaced low-register harmonics vs FFT 2048 / 4096 resolution.
6. **High soprano expressive passage (`500–1000 Hz`)**: tests high-frequency pitch tracking and upper-band neutrality.
7. **Consonant-heavy lyric phrase (plosives `/p/, /t/, /k/` & sibilants `/s/, /ʃ/`)**: tests transient and unvoiced pass-through.

---

## 4. Matched-Attenuation Protocol

When comparing algorithms perceptually:
- Match perceived roughness reduction (or use the matched-attenuation `amount` calibration from `scripts/benchmark.ts`), enable **RMS Level Match**, and audition both normal playback and **Delta Listen** before rating.
- Record at least 3 independent blind trials per vocal category before drawing conclusions about default algorithm selection.

---

## 5. M2.3 Upgrade — Blind Listening Lab V2 & Local Vocal Corpus

In **M2.3**, `BlindListeningLab` was upgraded to **Blind Listening Lab V2** (`src/audio/BlindListeningController.ts`, `src/audio/VocalCorpusCatalog.ts`) to eliminate M2.2 methodological flaws:
- Synchronized 18 ms equal-power crossfade switching preserving exact playback position (`SynchronizedAuditionTransport`, single active voice).
- Interactive waveform region selection with up to `0.40 s` pre-roll DSP warm-up prior to `regionStartSec`.
- Strict separation of **DSP Delta** (`wetRaw - dry`, verified `< 1e-6` reconstruction error) from **Audition Delta** (`wetLevelMatched - dry`).
- Deeply frozen render snapshots (`Object.freeze`) and automatic invalidation on parameter/source changes.
- Explicit `null` (`N/A`) missing-rating preservation in JSON & CSV exports (no default `3` midpoint bias), 5-candidate trio selection (`A / B / C / C2 / BC`), and local 12-category real-voice corpus manifest validation + non-fabricating session aggregation.

See [`PERCEPTUAL_VALIDATION_V2.md`](./PERCEPTUAL_VALIDATION_V2.md) and [`REAL_VOCAL_CORPUS.md`](./REAL_VOCAL_CORPUS.md) for the complete M2.3 specification.
