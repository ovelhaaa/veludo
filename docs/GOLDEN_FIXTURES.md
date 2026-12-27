# VELUDO — Versioned Golden Fixtures Specification (M1.1)

To prepare for a future native **C++20 / VST3** (or WebAssembly) port of `src/dsp/` without losing mathematical fidelity, VELUDO M1.1 establishes a deterministic, versioned set of **8 Golden Fixtures** committed under `fixtures/golden/`.

---

## 1. Fixture Inventory (`fixtures/golden/manifest.json`, Schema `1.1.0`)

| # | Fixture ID | Scenario Covered | FFT / Window | Input SHA-256 (prefix) | Output SHA-256 (prefix) |
|---|---|---|---|---|---|
| 1 | `01_mode_a_period_tripling` | Mode A (Reference harmonic renderer) on $f_0/3$ roughness | 2048 / Kaiser | `d6e95fa586dd` | `478e264d23b3` |
| 2 | `02_mode_b_period_tripling` | Mode B (Adaptive Spectral Mask) on $f_0/3$ roughness | 2048 / Kaiser | `d6e95fa586dd` | `311ab371e2ac` |
| 3 | `03_neutral_reconstruction` | Neutral WOLA STFT identity (`Amount = 0%`, `diffRms = -300 dBFS`) | 2048 / Kaiser | `9be41d2a28fd` | `c219a574ff47` |
| 4 | `04_delta_listen` | Latency-aligned `Delta Listen` (`wet - delayedDry`) on Mode B | 2048 / Kaiser | `090425b46e81` | `e669a43afc97` |
| 5 | `05_dry_wet_mix_50` | Latency-aligned 50% parallel Dry/Wet mix on Mode B | 2048 / Kaiser | `004e7940df5d` | `a2c6cb2dff63` |
| 6 | `06_stationary_harmonic_clean` | Clean stationary vowel at default EAC (`diffRms = -77.05 dBFS`) | 2048 / Kaiser | `3bedc3338f5e` | `d7122e86ae04` |
| 7 | `07_time_varying_formant_phrase` | Time-varying melodic transition + vibrato + $f_0/3$ roughness | 2048 / Hann | `ac422b07b44a` | `e682c8ad9118` |
| 8 | `08_pause_recovery` | Voiced / breath / silence pause / plosive attack recovery | 2048 / Kaiser | `14d3ee4807c7` | `1681202be595` |

All fixtures use `sampleRate = 48000 Hz`, `blockSize = 128` (matching Web Audio quantum), `compensateLatency = true`, and explicit deterministic `seed` values.

---

## 2. File Schema (`fixtures/golden/<fixtureId>.json`)

Each JSON fixture is self-contained and language-agnostic:
- `schemaVersion`: Semantic version of the fixture format (`"1.1.0"`).
- `sampleRate`, `fftSize`, `windowType`, `blockSize`, `latencySamples`, `compensateLatency`, `seed`.
- `signalConfig`: Exact `SignalLabConfig` used to synthesize the input vector.
- `params`: Complete sanitized `VeludoParameters` object.
- `inputLength`, `outputLength`: Sample counts.
- `inputSha256`, `outputSha256`: Hex SHA-256 digests computed directly over the raw **IEEE-754 little-endian `Float32`** byte stream (`Float32Array.buffer`).
- `referenceMetrics`: Pre-computed scalar metrics (`inputRmsDb`, `outputRmsDb`, `diffFromInputRmsDb`, `peakAbsOutput`, `meanEffectiveAlpha`, `meanDetectedF0Hz`).
- `inputSamplesBase64` / `expectedOutputSamplesBase64`: Exact lossless base64-encoded IEEE-754 little-endian `Float32` buffers (avoids decimal text formatting precision loss).

---

## 3. Verification & Regeneration Workflow

- **Verify parity (runs automatically in `npm test` and CI):**
  ```bash
  npm test
  ```
  `src/tests/golden.test.ts` loads `fixtures/golden/manifest.json`, verifies input signal determinism and SHA-256, runs `renderOffline()` with `blockSize = 128`, and asserts **exact SHA-256 match** against the committed reference output.
- **Regenerate fixtures (ONLY on intentional, documented algorithmic changes):**
  ```bash
  npm run generate:fixtures
  ```
  Any regeneration must document why output hashes changed and bump `schemaVersion` if fields are modified.

---

## 4. Justified Numerical Tolerances for Future C++20 / WASM Port

- **Within TypeScript / V8 (same runtime):** **Bit-exact SHA-256 equality** (`RMS diff = 0.0`, `-Infinity dBFS`).
- **Cross-Language Port (C++20 / SIMD / clang / MSVC vs TypeScript/V8):**
  Transcendental math library implementations (`std::sin`, `std::cos`, `std::exp`, `std::log`, `std::log2`), FMA (fused multiply-add) contraction, and `float`/`double` rounding boundaries can differ by `1–2 ULP` (`~1e-7` in Float32, `~1e-15` in Float64). Over recursive IIR smoothers (`OnePoleSmoother`, `AdaptiveController`, `SpectralMask` temporal smoothing), small ULP differences remain strictly bounded unless a frame sits directly on a hard branch threshold.
  - **Recommended C++20 parity gate:**
    - `RMS error < 1e-5` (`< -100 dBFS`) on neutral reconstruction (`03_neutral_reconstruction`) and stationary fixtures (`01`, `02`, `05`, `06`).
    - `RMS error < 1e-4` (`< -80 dBFS`) on time-varying/transition fixtures (`04`, `07`, `08`) where one-frame smoothing phase boundaries may shift by `< 1e-5`.
    - `Max absolute sample error < 1e-3` and `|meanDetectedF0Hz delta| < 0.2 Hz` across all 8 fixtures.
