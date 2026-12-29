# VELUDO — Language-Independent Interop Fixtures (`fixtures/interop/v1/`)

**Schema**: `veludo-interop-manifest-v1` / `veludo-interop-fixture-v1`  
**Generator & Verifier**: `scripts/generate-interop-fixtures.ts` (`npm run generate:interop-fixtures` / `npm run verify:interop-fixtures`)  
**Total Size**: **20 fixtures · `2.878 MB` (`3,018,013` bytes)**

---

## 1. Design Goals

Previous milestone fixtures (`fixtures/golden/`, `fixtures/experimental/m2_2/`, `fixtures/experimental/m2_3/`) remain frozen and untouched as TypeScript regression anchors, but encode audio as Base64 inside JSON. To eliminate decoding overhead and tooling dependencies in C++20, Rust, or Python parity harnesses, M2.4 introduces a clean, language-independent binary exchange format under `fixtures/interop/v1/`.

---

## 2. Binary & Metadata Specification

Every fixture `<id>` consists of three files:
1. `<id>.input.f32le.bin` — Raw mono IEEE-754 32-bit little-endian floating-point PCM (`numSamples * 4` bytes, no WAV header).
2. `<id>.expected.f32le.bin` — Raw mono IEEE-754 32-bit little-endian floating-point PCM produced by the canonical TypeScript `VeludoEngine` (`numSamples * 4` bytes).
3. `<id>.json` — Explicit metadata contract containing:
   - `schema`: `"veludo-interop-fixture-v1"`
   - `pcmFormat`: `"float32"`, `endianness`: `"little"`, `channels`: `1`
   - `sampleRate`, `numSamples`, `blockSize`, `latencySamples`, `compensateLatency`, `alignmentNote`
   - `dspVersion`: `"2.4.0-m2.4-freeze-candidate"`
   - `sanitizedParams`: Complete 30-field `VeludoParameters` object already sanitized via `sanitizeParameters()`
   - `parameterSchedule`: Array of `{ atSample, snapSmoothers, params }` events applied deterministically before processing the block starting at `atSample`
   - `backends`: `{ pitchBackend, noiseFloorBackend }`
   - `inputSha256`, `expectedOutputSha256` (hex SHA-256 of the exact `.f32le.bin` files)
   - `expectedMetrics`: `{ inputRms, outputRms, peakAbsInput, peakAbsOutput, diffRmsDb, maxAbsDiff }`

---

## 3. Latency Alignment & Streaming Replay Contract

When `compensateLatency === true`:
1. Construct engine with `sampleRate` and `sanitizedParams`; snap smoothers (`snapSmoothers = true`), telemetry `'off'`.
2. Verify `engine.latencySamples() == metadata.latencySamples`.
3. Create zero-padded input of length `numSamples + latencySamples`, copying `input[0..numSamples-1]` at index `0`.
4. Stream in fixed blocks of `blockSize` samples. Before each block at offset `off`, apply every `parameterSchedule` event with `atSample <= off` using `setParameters(ev.params, ev.snapSmoothers)`.
5. Discard the first `latencySamples` output samples and slice `output[latencySamples .. latencySamples + numSamples - 1]`.
6. Compare against `<id>.expected.f32le.bin`:
   - **TypeScript verification**: exact SHA-256 bit-identity.
   - **C++20 cross-language verification**: RMS error `< -90 dBFS` (`< -110 dBFS` on `03_neutral_reconstruction_b`), max absolute sample error `< 1e-4`.

---

## 4. Complete Fixture Catalog (`fixtures/interop/v1/manifest.json`)

| # | ID | Category | Algo | Priority | SR / FFT | Samples | Size (KB) |
| :---: | :--- | :--- | :---: | :--- | :--- | ---: | ---: |
| 1 | `01_silence_b` | Silence | B | Phase 1 Core | 48k / 2048 | 12,000 | 95.7 |
| 2 | `02_impulse_c2` | Unit impulse | C2 | Phase 1 Core | 48k / 2048 | 12,000 | 95.8 |
| 3 | `03_neutral_reconstruction_b` | Neutral COLA (`amount=0`) | B | Phase 1 Core | 48k / 2048 | 14,400 | 114.6 |
| 4 | `04_sine_440_c2` | Pure sine 440 Hz | C2 | Phase 1 Core | 48k / 2048 | 14,400 | 114.5 |
| 5 | `05_missing_fundamental_b` | Missing fundamental | B | Phase 1 Core | 48k / 2048 | 16,800 | 133.3 |
| 6 | `06_period_doubling_b` | Period doubling (`f0/2`) | B | Phase 1 Core | 48k / 2048 | 19,200 | 152.0 |
| 7 | `07_period_doubling_c2` | Period doubling (`f0/2`) | C2 | Phase 1 Core | 48k / 2048 | 19,200 | 152.0 |
| 8 | `08_period_tripling_b` | Period tripling (`f0/3`) | B | Phase 1 Core | 48k / 2048 | 19,200 | 152.0 |
| 9 | `09_period_tripling_c2` | Period tripling (`f0/3`) | C2 | Phase 1 Core | 48k / 2048 | 19,200 | 152.0 |
| 10 | `10_breathy_voice_c2` | Breathy voice | C2 | Phase 1 Core | 48k / 2048 | 19,200 | 152.1 |
| 11 | `11_wide_vibrato_c2` | Wide vibrato (100c) | C2 | Phase 1 Core | 48k / 2048 | 21,600 | 170.8 |
| 12 | `12_transients_b` | Abrupt vocal onset / transients | B | Phase 1 Core | 48k / 2048 | 19,200 | 152.0 |
| 13 | `13_pitch_jump_c2` | Pitch jump `200 Hz (f0/2) -> 300 Hz` | C2 | Phase 1 Core | 48k / 2048 | 26,400 | 208.3 |
| 14 | `14_glissando_c2` | Pitch glissando up/down | C2 | Phase 1 Core | 48k / 2048 | 21,600 | 170.8 |
| 15 | `15_low_register_4096_c2` | Low-register bass 80 Hz (FFT 4096) | C2 | Phase 1 Core | 48k / 4096 | 24,000 | 189.6 |
| 16 | `16_unvoiced_pauses_c2` | Voiced/unvoiced phrase with pauses | C2 | Phase 1 Core | 48k / 2048 | 21,600 | 170.8 |
| 17 | `17_param_automation_b` | Mid-stream automation (`amount/mix/gain`) | B | Phase 1 Core | 48k / 2048 | 21,600 | 171.1 |
| 18 | `18_reference_mode_a_f03` | Mode A scientific ref (`f0/3`) | A | Complementary Ref | 48k / 2048 | 16,800 | 133.3 |
| 19 | `19_historical_mode_c_f03` | Mode C historical selective ref (`f0/3`) | C | Complementary Ref | 48k / 2048 | 16,800 | 133.3 |
| 20 | `20_experimental_mode_bc_jitter` | Hybrid BC lab ref (`glottal_jitter`) | BC | Complementary Ref | 48k / 2048 | 16,800 | 133.4 |
