# VELUDO — M2.1 FFT-Accelerated YIN Mathematical Derivation

This document derives the exact FFT-accelerated YIN difference function implemented in `src/dsp/analysis/pitch/YinDifferenceFFT.ts`, proves its algebraic equivalence to the direct reference implementation (`YinDifferenceReference.ts`), documents its numerical edge cases, and provides concrete porting notes for a future native C++20 / SIMD implementation.

---

## 1. Exact Definition of the Fixed-Window YIN Difference Function

Given a time-domain analysis frame $x[0 \dots N-1]$ of length $N = \text{fftSize}$, an active integration window length $W \ge 64$, and maximum lag $L = \text{activeMaxLag}$, `PitchDetector.ts` computes the fixed-window YIN difference function:

$$
d(\tau) = \sum_{j=0}^{W-1} \bigl(x[j] - x[j + \tau]\bigr)^2, \qquad \tau \in \{1, 2, \dots, L\}
$$

with $d(0) = 0$.

In VELUDO's `PitchDetector.computeEffectiveBounds()`:

- `maxBufferLag = floor(fftSize * 0.62)` (e.g., `634` for `N=1024`, `1269` for `N=2048`, `2539` for `N=4096`).
- `activeMaxLag = clamp(ceil(sampleRate / effectiveMinFreqHz) + 2, activeMinLag + 4, maxBufferLag)`.
- `activeYinWindowSize = max(64, fftSize - activeMaxLag)`.

Crucially, this always satisfies the exact domain invariant:

$$
W + L \le N \qquad \text{(strictly } W + L = N \text{ whenever } N - L \ge 64\text{)}
$$

so every index $j + \tau \le (W - 1) + L \le N - 1$ lies strictly inside $x[0 \dots N-1]$.

The Cumulative Mean Normalized Difference Function (CMNDF) computed subsequently in `PitchDetector.ts` is completely untouched across backends:

$$
d'(0) = 1, \qquad d'(\tau) = \frac{d(\tau)}{\frac{1}{\tau} \sum_{k=1}^{\tau} d(k)}
$$

---

## 2. Algebraic Expansion into Energy Terms + Linear Cross-Correlation

Expanding the square in $d(\tau)$ yields:

$$
d(\tau) = \underbrace{\sum_{j=0}^{W-1} x[j]^2}_{E_0} + \underbrace{\sum_{j=0}^{W-1} x[j + \tau]^2}_{E_\tau} - 2 \underbrace{\sum_{j=0}^{W-1} x[j]\, x[j + \tau]}_{r(\tau)}
$$

### 2.1 Exact $O(N)$ Energy Prefix Sums

Define the cumulative squared-energy prefix sum array `prefixEnergy` of length $N + 1$:

$$
P[0] = 0, \qquad P[k + 1] = P[k] + x[k]^2 \quad \text{for } k = 0, \dots, N - 1
$$

Then for any $\tau \in \{1, \dots, L\}$:

$$
E_0 = P[W], \qquad E_\tau = P[W + \tau] - P[\tau]
$$

Computing all $E_0, E_\tau$ takes $O(N)$ additions and zero multiplications beyond the single prefix pass.

### 2.2 Exact Linear Cross-Correlation via Zero-Padded FFT

Define two zero-padded sequences of length $M$ (power of 2):

$$
a[n] = \begin{cases} x[n], & 0 \le n < W \\ 0, & W \le n < M \end{cases}
\qquad\qquad
b[n] = \begin{cases} x[n], & 0 \le n < W + L \\ 0, & W + L \le n < M \end{cases}
$$

The circular cross-correlation of $a$ and $b$ of length $M$ is:

$$
r_{\text{circ}}(\tau) = \sum_{n=0}^{M-1} a[n]\, b[(n + \tau) \bmod M] = \text{IFFT}\bigl( A^*[k]\, B[k] \bigr)[\tau]
$$

**Zero Circular Aliasing Proof:**

Because $a[n] = 0$ for all $n \ge W$, only indices $n \in \{0, \dots, W - 1\}$ contribute to the sum. For any queried lag $\tau \in \{0, \dots, L\}$:

$$
0 \le n + \tau \le (W - 1) + L = (W + L) - 1
$$

Therefore, as long as:

$$
M \ge W + L
$$

the index $(n + \tau)$ **never wraps around** modulo $M$! That is:

$$
(n + \tau) \bmod M = n + \tau \quad \forall\, n \in [0, W - 1],\; \tau \in [0, L]
$$

and therefore:

$$
r_{\text{circ}}(\tau) \equiv \sum_{j=0}^{W-1} x[j]\, x[j + \tau] = r(\tau) \quad \text{EXACTLY for all } \tau \in \{0, \dots, L\}.
$$

**Why $M = N = \text{fftSize}$ suffices without doubling the FFT size:**

Because VELUDO guarantees $W + L \le N$ and $N \in \{1024, 2048, 4096\}$ is already a power of two, choosing $M = \text{nextPow2}(\max(N, W_{\max} + L_{\max}))$ resolves to **$M = N$** (half the size of a naive $2N$ autocorrelation FFT), cutting FFT work and cache footprint in half with zero circular wraparound.

---

## 3. Two-Real-in-One-Complex FFT Packing Optimization

A naive FFT cross-correlation computes 3 FFTs: $\text{FFT}(a)$, $\text{FFT}(b)$, and $\text{IFFT}(A^* B)$.

Because $a[n]$ and $b[n]$ are strictly real sequences, we pack both into a single complex input vector:

$$
z[n] = a[n] + i\, b[n], \qquad n = 0, \dots, M - 1
$$

Computing one forward complex FFT $Z[k] = \text{FFT}(z)[k]$ gives, by Hermitian symmetry of real DFTs ($Z[M] \equiv Z[0]$):

$$
A[k] = \frac{1}{2}\bigl(Z[k] + Z^*[M - k]\bigr), \qquad B[k] = \frac{1}{2i}\bigl(Z[k] - Z^*[M - k]\bigr)
$$

Writing $Z[k] = Z_r + i Z_i$ and $Z[M - k] = W_r + i W_i$:

$$
\begin{aligned}
A_r &= \tfrac{1}{2}(Z_r + W_r), & A_i &= \tfrac{1}{2}(Z_i - W_i) \\
B_r &= \tfrac{1}{2}(Z_i + W_i), & B_i &= \tfrac{1}{2}(W_r - Z_r)
\end{aligned}
$$

Then the cross-spectrum $C[k] = A^*[k]\, B[k]$ is formed directly in-place:

$$
C_r[k] = A_r B_r + A_i B_i, \qquad C_i[k] = A_r B_i - A_i B_r
$$

At conjugate-symmetric bin $M - k$, $C[M - k] = C^*[k]$, so we only loop $k = 1 \dots M/2 - 1$ (plus scalar DC $k = 0$ and Nyquist $k = M/2$).

Finally, one inverse complex FFT (`fft.inverseComplex`) yields $r(\tau) = \operatorname{Re}\bigl(\text{IFFT}(C)[\tau]\bigr)$ directly.

**Total FFT work per frame:** **1 forward complex FFT + 1 inverse complex FFT of size $M = N$** (instead of 3 FFTs of size $2N$ — a **3× FFT cost reduction** before even counting cache locality).

---

## 4. Numerical Precision, Catastrophic Cancellation & Edge-Case Guards

Although algebraically identical, floating-point subtraction $E_0 + E_\tau - 2 r(\tau)$ introduces two classic numerical failure modes that `YinDifferenceFFT.ts` explicitly handles in `Float64`:

### 4.1 Zero-Energy Prefix Guard (Onset / Silence-to-Voiced Frames)

When a voiced note enters from the right edge of the analysis buffer, $x[0 \dots W-1] \equiv 0$ so $E_0 = 0$ while $E_\tau > 0$ (or vice versa). In exact arithmetic $r(\tau) = 0$ and $d(\tau) = E_0 + E_\tau$.

In FFT arithmetic, tiny floating-point roundoff ($\sim 10^{-17} \cdot E_{\text{frame}}$) leaks into $r(\tau)$ even when $a[n] \equiv 0$. Because $E_\tau$ can vary smoothly, that $10^{-17}$ ripple can create spurious micro-minima in $d'(\tau)$ on onset frames (observed directly during `voiced_unvoiced_alt` testing).

**Guard:**
```ts
if (energy0 <= 0.0 || energyTau <= 0.0) {
  outDiff[tau] = pairEnergy;
  continue;
}
```
This guarantees **bit-exact** $d(\tau) = E_0 + E_\tau$ whenever either sub-window is identically silent, matching `YinDifferenceReference` 100%.

### 4.2 Catastrophic Cancellation Floor at Near-Perfect Periodicity

When $x[j] \approx x[j + \tau]$ (exact harmonic periodicity), $E_0 + E_\tau \approx 2 r(\tau)$. Because IEEE-754 `Float64` has $\epsilon_{\text{mach}} \approx 2.22 \times 10^{-16}$ and an $N$-point FFT accumulates $O(\epsilon_{\text{mach}} \log_2 N \cdot E_{\text{total}})$ roundoff, $E_0 + E_\tau - 2 r(\tau)$ can evaluate to a tiny negative value (e.g., $-10^{-15} \cdot E_{\text{pair}}$).

**Guard:**
```ts
const epsFloor = 1e-13 * pairEnergy;
if (d <= epsFloor) {
  if (d < 0.0) d = 0.0;
}
```
Notice that:
- Negative roundoff (`d < 0`) is strictly clamped to `0.0` (never corrupting CMNDF running sum or producing negative lags).
- The tolerance threshold is **scale-invariant** (`1e-13 * pairEnergy`), preserving full accuracy from ultra-quiet signals (`1e-6`, where $E \sim 10^{-9}$) up to overdriven signals (`+14 dBFS`, where $E \sim 10^4$).
- Non-negative values above `0` are kept untouched so genuine small parabolic curvature around true minima is never flattened.

### 4.3 Frame-Level Silence Early Exit

If `totalEnergy = P[N] <= 0.0`, `outDiff[0..L]` is immediately filled with `0.0`, avoiding both FFT calls completely on pure silence.

---

## 5. Complexity Comparison

| Metric | `YinDifferenceReference` | `YinDifferenceFFT` |
|---|---|---|
| Time complexity | $O(W \cdot L) \approx O(0.24\, N^2)$ | $O(N \log_2 N)$ |
| Multiplications at $N=2048$ ($L \approx 962, W \approx 1086$) | $\sim 1.04 \times 10^6$ | $\sim 4.5 \times 10^4$ (**~23× fewer ops**) |
| Multiplications at $N=4096$ ($L \approx 1922, W \approx 2174$) | $\sim 4.18 \times 10^6$ | $\sim 9.8 \times 10^4$ (**~42× fewer ops**) |
| Hot-path allocations | **0** | **0** |
| Pre-allocated memory ($N=4096$, Float64) | 0 extra bytes | `prefixEnergy(4097)` + `workRe/Im(4096)` + `FFT(4096)` ≈ **160 KB** |

---

## 6. Empirical Equivalence Summary

Validated in `src/tests/yin-fft.test.ts` and `src/tests/backend-matrix.test.ts`:

- **Machine-precision `d(tau)` & `cmndf(tau)` parity:** Max relative error `< 1e-11` across impulses, DC, silence, pure sines, ultra-quiet (`1e-6`), overdriven (`+14 dBFS`), white/pink noise, period doubling, period tripling, vibrato, formant vowels, glissando, and voiced/unvoiced alternations across `FFT 1024/2048/4096` and `44.1/48/96 kHz`.
- **Downstream `PitchDetector` & `PitchTracker` parity:** Identical local minima, candidate lists, winning `f0` (`< 1e-6 cents`), `confidence`, `octaveAmbiguity`, and `PitchTracker` trajectories.
- **Full-pipeline Golden Fixtures parity (8 frozen M1.1 fixtures):** **`0.00e+0` RMS and `0.00e+0` max sample difference** between `R/R` and `O/R` (and `O/O`).

---

## 7. C++20 / SIMD Porting Notes

`YinDifferenceFFT` maps 1:1 to a native C++20 DSP class for VST3/AU/CLAP:

1. **Buffer ownership:** Pre-allocate `alignas(64) double prefixEnergy[N + 1]`, `workRe[M]`, `workIm[M]` in `prepare(fftSize, sampleRate)`. No heap allocation inside `processBlock()`.
2. **Real-FFT backend choice in C++:**
   - Using **pffft / KissFFT / FFTS / vDSP (`vDSP_fft_zripD`) / Intel IPP / FFTW**: either keep the 2-real-in-1-complex FFT packing with complex FFT or run two native SIMD real-to-complex FFTs (`r2c` + `c2r`), which execute at half the complex-FFT length and often run faster on AVX2/NEON due to real-only butterfly specializations.
3. **Precision recommendation:** Keep `prefixEnergy` and `E0 + Etau - 2*r(tau)` in **`double` (`float64_t`)** even if the audio I/O bus is `float` (`float32_t`). In `float32`, subtracting two large energies $E_0 + E_\tau - 2 r(\tau)$ loses ~7 significant digits near exact periodicity (`1e-7 * pairEnergy`), which can distort shallow YIN minima on pure harmonic tones; `double` keeps ~15 digits with negligible SIMD cost on modern x86-64/ARM64.
4. **Vectorization:** Prefix sum energy (`x[k] * x[k]`) and the unmixing loop (`k = 1..half-1`) are strictly linear, branchless, and trivially auto-vectorized with `-O3 -march=native` (AVX2 / ARM NEON).
