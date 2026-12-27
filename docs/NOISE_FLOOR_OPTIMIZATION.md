# VELUDO — M2.1 Spectral Noise-Floor Optimization

This document audits the M1.1 bottleneck inside `SpectralPeakDetector.ts`, derives the exact incremental sliding-window quantile algorithm implemented in `src/dsp/analysis/spectral/NoiseFloorOptimized.ts`, proves bit-exact equivalence to `NoiseFloorReference.ts`, documents deferred phase/dB computation, and provides C++20 porting notes.

---

## 1. M1.1 Bottleneck Audit (`SpectralPeakDetector.ts`)

M1.1 per-module profiling established that `SpectralPeakDetector.analyze()` was the second-largest CPU consumer in the entire pipeline:

| FFT Size (`48 kHz`) | `SpectralPeakDetector` (M1.1) | Share of Non-YIN Frame Time |
|---:|---:|---:|
| `1024` | `0.113 ms` | ~70% |
| `2048` | `0.288 ms` | ~63% |
| `4096` | `1.042 ms` | ~84% |

Static and micro-benchmark auditing of `SpectralPeakDetector.analyze()` revealed three cost centers:

1. **Per-bin Insertion Sort for Local 25th-Percentile Noise Floor (`~70–85%` of `peaks` at FFT 4096):**
   - For every bin `k = 0 .. numBins - 1`, `NoiseFloorReference` extracts a window `[lo, hi] = [max(1, k - halfWin), min(numBins - 1, k + halfWin)]` with stride `2` (`i += 2`), where `halfWin = max(8, round(350 Hz / binWidth))`.
   - At `48 kHz` / `FFT 4096` (`binWidth = 11.72 Hz`), `halfWin = 30`, giving `~31` elements per bin × `2049` bins.
   - Rebuilding and running $O(m^2)$ insertion sort from scratch on every single bin costs $O(N \cdot \text{halfWin}^2)$ operations — scaling quadratically as `fftSize` increases because `halfWin` grows proportionally with `fftSize`!
2. **Eager `Math.atan2(im[k], re[k])` on All `numBins` Bins (`~10–15%`):**
   - `SpectralPeakDetector` computed `phase[k] = Math.atan2(im[k], re[k])` for all `2049` bins on every frame, even though **zero downstream modules read `peakDetector.phase[]`** — only `peakPhase[p]` (at `<= 256` detected peaks, typically `20–80` peaks) is ever consumed.
3. **Eager `Math.log10` on All Non-Peak Bins When Full Telemetry Is Unused:**
   - Full `magDb[k] = 20 * Math.log10(max(mag[k], 1e-12))` is required for `originalMagDb` spectrum visualization in `'full'` telemetry mode, but downstream DSP modules (`VoicingDetector`, `HarmonicClassifier`, `ResidualPreserver`, `RoughnessEstimator`, `TransientDetector`, `SpectralMask`) operate on linear `mag[]`, `noiseFloor[]`, and peak triplets `peakMagDb[]` (at detected peaks only).

---

## 2. Exact Incremental Sliding-Window Algorithm (`NoiseFloorOptimized.ts`)

### 2.1 Key Parity-Split Observation

Consider the exact sampled index set of `NoiseFloorReference` for bin $k$:

$$
S(k) = \{ i \in \mathbb{Z} \mid \text{lo}(k) \le i \le \text{hi}(k),\; i \equiv \text{lo}(k) \pmod 2 \}
$$

where:
- $\text{lo}(k) = \max(1,\; k - h)$
- $\text{hi}(k) = \min(B - 1,\; k + h)$
- $h = \text{halfWin}$, $B = \text{numBins} = \text{fftSize}/2 + 1$.

Observe that as $k$ advances by $+1$, the parity of $\text{lo}(k)$ flips (`even -> odd -> even`) whenever $k - h > 1$!
Therefore, stepping $k$ by $+1$ would replace the **entire** stride-2 set on every bin.

However, advancing $k$ in **two interleaved parity passes of step $+2$** (first $k = 0, 2, 4, \dots$, then $k = 1, 3, 5, \dots$):

1. For all interior bins where $k - h \ge 1$, $\text{lo}(k + 2) = \text{lo}(k) + 2$ has the **exact same parity** as $\text{lo}(k)$!
2. Between consecutive bins $k$ and $k + 2$ in the same pass:
   - At most **1 element leaves** on the left ($\text{lo}_{\text{prev}}$ when $\text{lo}$ advances by $+2$).
   - At most **1 element enters** on the right ($\text{hi}_{\text{cur}}$ when $\text{hi}$ advances by $+2$).
   - Only at the single left-edge transition where $\text{lo}$ first moves off the clamp `1` onto an even index (i.e. parity flips once per pass when `startParity === 0`) do we re-seed the window once in $O(m \log m)$.

### 2.2 Sorted Array Maintenance & Bit-Exact Proof

We maintain a single pre-allocated sorted `Float64Array` buffer `sorted[0 .. len - 1]` of max capacity `halfWin + 4`:

- **Removal of leaving value `vOut`:** Binary search ($O(\log m)$) locates `vOut` in `sorted[0 .. len - 1]` and shifts the tail left via a tight contiguous loop ($O(m)$, cache-resident inside L1 since `m <= 64` = 512 bytes).
- **Insertion of entering value `vIn`:** Binary search ($O(\log m)$) locates the insertion position and shifts the tail right ($O(m)$).
- **Quantile extraction:** Identical formula to `NoiseFloorReference`:
  $$
  q = \min\bigl(\text{len} - 1,\; \lfloor 0.25 \cdot \text{len} \rfloor\bigr), \qquad \text{outNoiseFloor}[k] = \text{sorted}[q]
  $$

**Bit-Exact Equivalence Theorem:**

For every bin $k \in \{0, \dots, B - 1\}$, the multiset of elements stored in `sorted[0 .. len - 1]` is **identical** (same indices, same IEEE-754 `Float64` values, same multiplicity) to the slice sorted by `NoiseFloorReference`. Since sorting a finite multiset of finite IEEE-754 numbers defines a unique non-decreasing sequence, `sorted[Math.min(len - 1, Math.floor(len * 0.25))]` is **bit-for-bit identical** (`0.0` ULP error) to `NoiseFloorReference` for every bin, including DC (`k = 0`), left clamp (`k <= halfWin + 1`), right clamp (`k >= B - 1 - halfWin`), Nyquist (`k = B - 1`), flat spectra, impulses, and tied values!

### 2.3 Complexity Reduction

| Parameter | `NoiseFloorReference` | `NoiseFloorOptimized` |
|---|---|---|
| Per-bin cost (window size $m \approx h$) | $O(m^2)$ insertion sort | $O(m)$ shift + $O(\log m)$ binary search |
| Total frame cost | $O(B \cdot h^2) = O(N^3 / f_s^2)$ | $O(B \cdot h) = O(N^2 / f_s)$ |
| At `48 kHz / FFT 4096` ($B=2049, m=31$) | $\sim 5 \times 10^5$ ops | $\sim 6 \times 10^4$ ops |
| Hot-path allocations | **0** | **0** |
| Extra memory (`FFT 4096`) | 0 | `Float64Array(64)` = **512 bytes** |

---

## 3. Additional Exact Optimizations in `SpectralPeakDetector.ts`

1. **Lazy `Math.atan2` (`backend === 'optimized'`):**
   - Skips computing `phase[k]` across all `numBins` bins; computes `Math.atan2(im[k], re[k])` **only** at detected local maxima (`peakCount <= 256`, typically `20–80` peaks).
   - Verified zero regressions: no other module accesses `SpectralPeakDetector.phase[]`.
2. **Exact `Math.log10` Preservation + Lazy Non-Peak `magDb` (`computeFullLogDb`):**
   - Initially tested `Math.log(v) * (20 / Math.LN10)`, which introduced a 1 ULP (`~2e-10 Hz`) parabolic peak-frequency difference relative to `20.0 * Math.log10(v)`. We reverted to exact `20.0 * Math.log10` so `R/O` achieves **bit-exact SHA-256 identity** with `R/R` on all 8 frozen M1.1 Golden Fixtures!
   - When `telemetryMode !== 'full'` (`'scalar'` or `'off'`), `SweetnessProcessor` passes `computeFullLogDb = false`, skipping `Math.log10` on non-peak bins while computing exact `20 * Math.log10` on every candidate peak triplet `(k-1, k, k+1)` — keeping audio output bit-identical across all 3 telemetry modes (`full`, `scalar`, `off`) while eliminating ~1800 unused `Math.log10` calls per frame at FFT 4096.

---

## 4. Empirical Verification Summary

Validated in `src/tests/noise-floor.test.ts` and `src/tests/backend-matrix.test.ts`:

- **Bit-exact noise floor parity:** `maxAbsDiff === 0` (`0.0` ULP!) across all 7 `(sampleRate, fftSize)` combinations (`44.1 / 48 / 96 kHz` × `1024 / 2048 / 4096`) and 7 pathological spectra (silence, flat constant, tied values, single impulse, dense comb, ultra-quiet `1e-6`, overdriven `+14 dBFS`).
- **Golden Fixtures SHA-256 parity:** `R/O` matches all **8/8 frozen M1.1 Golden Fixtures with bit-exact SHA-256 digests**.
- **Measured speedup (`48 kHz`, Mode B, `full` telemetry):**
  - `FFT 1024`: `peaks` `0.113 ms -> 0.075 ms` (`1.5×`)
  - `FFT 2048`: `peaks` `0.288 ms -> 0.165 ms` (`1.75×`; `0.148 ms` at 44.1 kHz & 96 kHz; even lower in `scalar`/`off` telemetry)
  - `FFT 4096`: `peaks` `1.042 ms -> 0.313 ms` (**`3.33×`**, saving `0.73 ms` per frame!)

---

## 5. C++20 / SIMD Porting Notes

1. **Direct 1:1 C++ Translation:** Replace `Float64Array` with a fixed `std::array<double, 128>` (or `std::vector<double>` pre-sized in `prepare()`) and `std::memmove` for the tight shift (`len <= 64` fits in 8 cache lines, so `memmove` executes in a few SIMD vector stores).
2. **Branchless Binary Search:** Use branchless lower-bound search (`cmov`) over `sorted[0..len-1]` to eliminate branch mispredictions on noisy spectra.
3. **Optional `float` Precision:** Because `noiseFloor` only compares magnitudes for order statistics and prominence thresholds, `float32_t` matches `float64_t` within `< 1e-6` relative error on all vocal signals and halves the L1 cache footprint of `sorted[]` to 256 bytes.
