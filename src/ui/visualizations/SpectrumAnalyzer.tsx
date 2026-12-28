/**
 * SpectrumAnalyzer — High-precision Canvas visualization of real DSP spectral data:
 * - Original magnitude spectrum (slate)
 * - Processed magnitude spectrum (ivory)
 * - Primary harmonic peaks (emerald circles)
 * - Sub-harmonic / inter-harmonic candidates (burnt-orange squares, per Fabig & Janer Fig. 1)
 * - Applied spectral mask G[k] (cyan curve on secondary 0..-32 dB scale)
 * - Active processing band shading + interactive crosshair probe
 */

import React, { useEffect, useRef, useState } from 'react';
import { AudioEngine } from '../../audio/AudioEngine';
import { SweetnessAlgorithm } from '../../dsp/engine/Parameters';

interface SpectrumAnalyzerProps {
  audioEngine: AudioEngine;
  bandLowHz: number;
  bandHighHz: number;
  algorithm: SweetnessAlgorithm;
}

const MIN_FREQ = 50;
const MAX_FREQ = 12000;
const MIN_DB = -96;
const MAX_DB = 0;

function freqToX(freq: number, left: number, plotW: number): number {
  const clamped = Math.max(MIN_FREQ, Math.min(MAX_FREQ, freq));
  const norm = Math.log(clamped / MIN_FREQ) / Math.log(MAX_FREQ / MIN_FREQ);
  return left + norm * plotW;
}

function xToFreq(x: number, left: number, plotW: number): number {
  const norm = Math.max(0, Math.min(1, (x - left) / plotW));
  return MIN_FREQ * Math.pow(MAX_FREQ / MIN_FREQ, norm);
}

function dbToY(db: number, top: number, plotH: number): number {
  const clamped = Math.max(MIN_DB, Math.min(MAX_DB, db));
  const norm = (clamped - MIN_DB) / (MAX_DB - MIN_DB);
  return top + (1 - norm) * plotH;
}

export const SpectrumAnalyzer: React.FC<SpectrumAnalyzerProps> = ({
  audioEngine,
  bandLowHz,
  bandHighHz,
  algorithm,
}) => {
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const containerRef = useRef<HTMLDivElement | null>(null);
  const pointerRef = useRef<{ x: number; y: number; active: boolean }>({
    x: 0,
    y: 0,
    active: false,
  });

  const [showOriginal, setShowOriginal] = useState(true);
  const [showProcessed, setShowProcessed] = useState(true);
  const [showPeaks, setShowPeaks] = useState(true);
  const [showMask, setShowMask] = useState(true);

  const layersRef = useRef({ showOriginal, showProcessed, showPeaks, showMask });
  layersRef.current = { showOriginal, showProcessed, showPeaks, showMask };

  const bandRef = useRef({ bandLowHz, bandHighHz, algorithm });
  bandRef.current = { bandLowHz, bandHighHz, algorithm };

  useEffect(() => {
    let rafId = 0;

    const draw = () => {
      const canvas = canvasRef.current;
      const container = containerRef.current;
      if (!canvas || !container) {
        rafId = requestAnimationFrame(draw);
        return;
      }

      const dpr = window.devicePixelRatio || 1;
      const rect = container.getBoundingClientRect();
      const width = Math.max(300, Math.floor(rect.width));
      const height = Math.max(180, Math.floor(rect.height));

      if (canvas.width !== Math.floor(width * dpr) || canvas.height !== Math.floor(height * dpr)) {
        canvas.width = Math.floor(width * dpr);
        canvas.height = Math.floor(height * dpr);
      }

      const ctx = canvas.getContext('2d');
      if (!ctx) {
        rafId = requestAnimationFrame(draw);
        return;
      }

      ctx.save();
      ctx.scale(dpr, dpr);

      const padLeft = 44;
      const padRight = 42;
      const padTop = 14;
      const padBottom = 24;
      const plotW = width - padLeft - padRight;
      const plotH = height - padTop - padBottom;

      // Background
      ctx.fillStyle = '#15171A';
      ctx.fillRect(0, 0, width, height);

      // Processing band highlight
      const bx1 = freqToX(bandRef.current.bandLowHz, padLeft, plotW);
      const bx2 = freqToX(bandRef.current.bandHighHz, padLeft, plotW);
      ctx.fillStyle = 'rgba(217, 83, 30, 0.055)';
      ctx.fillRect(bx1, padTop, Math.max(0, bx2 - bx1), plotH);

      // Grid: Frequency vertical lines (log)
      const freqTicks = [60, 100, 200, 350, 500, 1000, 2000, 3500, 5000, 8000, 10000];
      ctx.font = '10px "IBM Plex Mono", monospace';
      ctx.textAlign = 'center';
      ctx.textBaseline = 'top';

      for (const f of freqTicks) {
        const x = Math.round(freqToX(f, padLeft, plotW)) + 0.5;
        ctx.strokeStyle = f === 3500 ? 'rgba(217, 83, 30, 0.28)' : 'rgba(255, 255, 255, 0.07)';
        ctx.lineWidth = 1;
        ctx.beginPath();
        ctx.moveTo(x, padTop);
        ctx.lineTo(x, padTop + plotH);
        ctx.stroke();

        ctx.fillStyle = f === 3500 ? '#D9531E' : '#7C828A';
        const lbl = f >= 1000 ? `${(f / 1000).toFixed(f % 1000 === 0 ? 0 : 1)}k` : `${f}`;
        ctx.fillText(lbl, x, padTop + plotH + 6);
      }

      // Grid: dB horizontal lines
      const dbTicks = [0, -12, -24, -36, -48, -60, -72, -84, -96];
      ctx.textAlign = 'right';
      ctx.textBaseline = 'middle';
      for (const db of dbTicks) {
        const y = Math.round(dbToY(db, padTop, plotH)) + 0.5;
        ctx.strokeStyle = 'rgba(255, 255, 255, 0.065)';
        ctx.lineWidth = 1;
        ctx.beginPath();
        ctx.moveTo(padLeft, y);
        ctx.lineTo(padLeft + plotW, y);
        ctx.stroke();

        ctx.fillStyle = '#7C828A';
        ctx.fillText(`${db}`, padLeft - 6, y);
      }

      // Right axis ticks for Spectral Mask (0 dB to -32 dB attenuation)
      ctx.textAlign = 'left';
      const maskDbTicks = [0, -8, -16, -24, -32];
      for (const mdb of maskDbTicks) {
        const norm = 1 - mdb / -32; // 0 dB -> 1 (top), -32 dB -> 0 (bottom)
        const y = Math.round(padTop + (1 - norm) * plotH) + 0.5;
        ctx.fillStyle = '#38BDF8';
        ctx.fillText(`${mdb}dB`, padLeft + plotW + 5, y);
      }

      // Processing band boundary vertical ticks
      ctx.strokeStyle = 'rgba(217, 83, 30, 0.45)';
      ctx.setLineDash([3, 3]);
      ctx.beginPath();
      ctx.moveTo(bx1, padTop);
      ctx.lineTo(bx1, padTop + plotH);
      ctx.moveTo(bx2, padTop);
      ctx.lineTo(bx2, padTop + plotH);
      ctx.stroke();
      ctx.setLineDash([]);

      const diag = audioEngine.latestDiagnostics;
      const numBins = diag.numBins;
      const binWidth = diag.sampleRate / diag.fftSize;
      const {
        showOriginal: drawOrig,
        showProcessed: drawProc,
        showPeaks: drawPk,
        showMask: drawMsk,
      } = layersRef.current;

      // Clip spectral traces to plot area
      ctx.save();
      ctx.beginPath();
      ctx.rect(padLeft, padTop, plotW, plotH);
      ctx.clip();

      // 1. Original Spectrum (fill + stroke)
      if (drawOrig && numBins > 2) {
        ctx.beginPath();
        let started = false;
        let lastX = padLeft;
        for (let k = 1; k < numBins; k++) {
          const f = k * binWidth;
          if (f < MIN_FREQ) continue;
          if (f > MAX_FREQ) break;
          const x = freqToX(f, padLeft, plotW);
          const y = dbToY(diag.originalMagDb[k], padTop, plotH);
          if (!started) {
            ctx.moveTo(x, padTop + plotH);
            ctx.lineTo(x, y);
            started = true;
          } else {
            ctx.lineTo(x, y);
          }
          lastX = x;
        }
        if (started) {
          ctx.lineTo(lastX, padTop + plotH);
          ctx.closePath();
          ctx.fillStyle = 'rgba(134, 146, 160, 0.14)';
          ctx.fill();

          // Stroke top contour
          ctx.beginPath();
          started = false;
          for (let k = 1; k < numBins; k++) {
            const f = k * binWidth;
            if (f < MIN_FREQ) continue;
            if (f > MAX_FREQ) break;
            const x = freqToX(f, padLeft, plotW);
            const y = dbToY(diag.originalMagDb[k], padTop, plotH);
            if (!started) {
              ctx.moveTo(x, y);
              started = true;
            } else {
              ctx.lineTo(x, y);
            }
          }
          ctx.strokeStyle = '#7E8A97';
          ctx.lineWidth = 1.25;
          ctx.stroke();
        }
      }

      // 2. Processed Spectrum
      if (drawProc && numBins > 2) {
        ctx.beginPath();
        let started = false;
        for (let k = 1; k < numBins; k++) {
          const f = k * binWidth;
          if (f < MIN_FREQ) continue;
          if (f > MAX_FREQ) break;
          const x = freqToX(f, padLeft, plotW);
          const y = dbToY(diag.processedMagDb[k], padTop, plotH);
          if (!started) {
            ctx.moveTo(x, y);
            started = true;
          } else {
            ctx.lineTo(x, y);
          }
        }
        ctx.strokeStyle = '#F2EFE9';
        ctx.lineWidth = 1.65;
        ctx.stroke();
      }

      // 3. Applied Spectral Mask G[k] (mapped 0 dB .. -32 dB across plot height)
      if (drawMsk && numBins > 2) {
        ctx.beginPath();
        let started = false;
        for (let k = 1; k < numBins; k++) {
          const f = k * binWidth;
          if (f < MIN_FREQ) continue;
          if (f > MAX_FREQ) break;
          const g = Math.max(0.025, Math.min(1.0, diag.spectralMask[k]));
          const gDb = 20 * Math.log10(g); // 0 .. -32 dB
          const norm = Math.max(0, Math.min(1, 1 - gDb / -32));
          const x = freqToX(f, padLeft, plotW);
          const y = padTop + (1 - norm) * plotH;
          if (!started) {
            ctx.moveTo(x, y);
            started = true;
          } else {
            ctx.lineTo(x, y);
          }
        }
        ctx.strokeStyle = 'rgba(56, 189, 248, 0.85)';
        ctx.lineWidth = 1.3;
        ctx.stroke();
      }

      // 4. Harmonic Protection Zones (Mode C / C2 / BC), Harmonic Peaks & Sub-Harmonic / Candidate Peaks
      if (drawPk) {
        const isModeC =
          bandRef.current.algorithm === 'C' ||
          bandRef.current.algorithm === 'C2' ||
          bandRef.current.algorithm === 'BC';

        // Dynamic Harmonic Protection Zones (Mode C)
        if (isModeC && diag.harmonicProtCount > 0) {
          ctx.fillStyle = 'rgba(34, 197, 94, 0.08)';
          for (let m = 0; m < diag.harmonicProtCount; m++) {
            const lo = diag.harmonicProtLowHz[m];
            const hi = diag.harmonicProtHighHz[m];
            if (hi < MIN_FREQ || lo > MAX_FREQ || hi <= lo) continue;
            const x1 = freqToX(lo, padLeft, plotW);
            const x2 = freqToX(hi, padLeft, plotW);
            ctx.fillRect(x1, padTop, Math.max(1, x2 - x1), plotH);
          }
        }

        // Harmonic peaks (emerald circles)
        ctx.fillStyle = '#22C55E';
        ctx.strokeStyle = 'rgba(34, 197, 94, 0.45)';
        ctx.lineWidth = 1;
        for (let i = 0; i < diag.harmonicPeakCount; i++) {
          const f = diag.harmonicPeakFreqs[i];
          const db = diag.harmonicPeakDb[i];
          if (f < MIN_FREQ || f > MAX_FREQ || db < MIN_DB) continue;
          const x = freqToX(f, padLeft, plotW);
          const y = dbToY(db, padTop, plotH);
          ctx.beginPath();
          ctx.arc(x, y, 3.2, 0, Math.PI * 2);
          ctx.fill();
        }

        if (isModeC && diag.candidatePeakCount > 0) {
          // Mode C: Distinguish Approved candidates (burnt-orange filled squares + confidence)
          // vs Rejected candidates (muted gray hollow squares)
          for (let i = 0; i < diag.candidatePeakCount; i++) {
            const f = diag.candidatePeakFreqs[i];
            const db = diag.candidatePeakDb[i];
            const conf = diag.candidatePeakConf[i];
            const approved = diag.candidatePeakApproved[i] > 0.5;
            if (f < MIN_FREQ || f > MAX_FREQ || db < MIN_DB) continue;
            const x = freqToX(f, padLeft, plotW);
            const y = dbToY(db, padTop, plotH);

            if (approved) {
              const half = 3.0 + Math.min(2.2, conf * 2.2);
              ctx.strokeStyle = '#F97316';
              ctx.fillStyle = `rgba(249, 115, 22, ${0.22 + 0.45 * conf})`;
              ctx.lineWidth = 1.5;
              ctx.fillRect(x - half, y - half, half * 2, half * 2);
              ctx.strokeRect(x - half, y - half, half * 2, half * 2);
            } else {
              ctx.strokeStyle = 'rgba(156, 163, 175, 0.65)';
              ctx.lineWidth = 1.1;
              ctx.strokeRect(x - 2.8, y - 2.8, 5.6, 5.6);
            }
          }
        } else {
          // Mode A / B: Sub-harmonic candidates (square markers as in Fabig & Janer Fig. 1)
          ctx.strokeStyle = '#F97316';
          ctx.fillStyle = 'rgba(249, 115, 22, 0.25)';
          ctx.lineWidth = 1.3;
          for (let i = 0; i < diag.subHarmonicPeakCount; i++) {
            const f = diag.subHarmonicPeakFreqs[i];
            const db = diag.subHarmonicPeakDb[i];
            if (f < MIN_FREQ || f > MAX_FREQ || db < MIN_DB) continue;
            const x = freqToX(f, padLeft, plotW);
            const y = dbToY(db, padTop, plotH);
            ctx.fillRect(x - 3.2, y - 3.2, 6.4, 6.4);
            ctx.strokeRect(x - 3.2, y - 3.2, 6.4, 6.4);
          }
        }

        // Mode C lattice hypothesis indicator inside top-right corner of plot
        if (isModeC && (diag.modeCF02Conf > 0.15 || diag.modeCF03Conf > 0.15 || diag.modeCApprovedCount > 0)) {
          const hyp =
            diag.modeCDominantHypothesis === 1
              ? 'LATTICE F0/2'
              : diag.modeCDominantHypothesis === 2
                ? 'LATTICE F0/3'
                : diag.modeCDominantHypothesis === 3
                  ? 'LATTICE F0/2+F0/3'
                  : 'SELECTIVE ACTIVE';
          const badgeText = `${hyp} · ${diag.modeCApprovedCount}/${diag.modeCCandidateCount} APPR`;
          ctx.font = '10px "IBM Plex Mono", monospace';
          const bw = ctx.measureText(badgeText).width + 12;
          const bx = padLeft + plotW - bw - 8;
          const by = padTop + 8;
          ctx.fillStyle = 'rgba(21, 23, 26, 0.88)';
          ctx.fillRect(bx, by, bw, 18);
          ctx.strokeStyle = '#F97316';
          ctx.lineWidth = 1;
          ctx.strokeRect(bx + 0.5, by + 0.5, bw - 1, 17);
          ctx.fillStyle = '#FDBA74';
          ctx.textAlign = 'left';
          ctx.textBaseline = 'middle';
          ctx.fillText(badgeText, bx + 6, by + 9.5);
        }
      }

      ctx.restore();

      // Plot border
      ctx.strokeStyle = '#2F3338';
      ctx.lineWidth = 1;
      ctx.strokeRect(padLeft + 0.5, padTop + 0.5, plotW - 1, plotH - 1);

      // Interactive Crosshair Probe
      const ptr = pointerRef.current;
      if (
        ptr.active &&
        ptr.x >= padLeft &&
        ptr.x <= padLeft + plotW &&
        ptr.y >= padTop &&
        ptr.y <= padTop + plotH
      ) {
        const probeFreq = xToFreq(ptr.x, padLeft, plotW);
        const probeBin = Math.min(numBins - 1, Math.max(0, Math.round(probeFreq / binWidth)));
        const origVal = diag.originalMagDb[probeBin];
        const procVal = diag.processedMagDb[probeBin];
        const maskGain = Math.max(0.025, diag.spectralMask[probeBin]);
        const maskDb = 20 * Math.log10(maskGain);

        ctx.strokeStyle = 'rgba(242, 239, 233, 0.35)';
        ctx.lineWidth = 1;
        ctx.setLineDash([2, 2]);
        ctx.beginPath();
        ctx.moveTo(ptr.x, padTop);
        ctx.lineTo(ptr.x, padTop + plotH);
        ctx.moveTo(padLeft, ptr.y);
        ctx.lineTo(padLeft + plotW, ptr.y);
        ctx.stroke();
        ctx.setLineDash([]);

        // Probe HUD box
        const hudText = `${probeFreq.toFixed(1)} Hz  |  Orig ${origVal.toFixed(1)} dB  |  Proc ${procVal.toFixed(1)} dB  |  Mask ${maskDb.toFixed(1)} dB`;
        ctx.font = '10px "IBM Plex Mono", monospace';
        const tw = ctx.measureText(hudText).width + 14;
        const hx = Math.min(padLeft + plotW - tw - 6, Math.max(padLeft + 6, ptr.x + 10));
        const hy = padTop + 8;
        ctx.fillStyle = 'rgba(21, 23, 26, 0.92)';
        ctx.fillRect(hx, hy, tw, 20);
        ctx.strokeStyle = '#3B4046';
        ctx.strokeRect(hx + 0.5, hy + 0.5, tw - 1, 19);
        ctx.fillStyle = '#F2EFE9';
        ctx.textAlign = 'left';
        ctx.textBaseline = 'middle';
        ctx.fillText(hudText, hx + 7, hy + 10.5);
      }

      ctx.restore();
      rafId = requestAnimationFrame(draw);
    };

    rafId = requestAnimationFrame(draw);
    return () => cancelAnimationFrame(rafId);
  }, [audioEngine]);

  return (
    <div className="flex flex-col bg-[#1E2023] border border-[#2F3338] rounded-[2px] overflow-hidden">
      <div className="flex flex-wrap items-center justify-between gap-2 px-3 py-1.5 bg-[#242629] border-b border-[#32363C]">
        <div className="flex items-center gap-3">
          <span className="text-[11px] font-semibold tracking-[0.04em] text-[#F2F1ED]">
            Spectrum Analyzer
          </span>
          <span className="text-[10px] font-mono text-[#8A8F98]">
            50 Hz – 12 kHz · Log Scale
          </span>
        </div>
        <div className="flex items-center gap-2 text-[10px] font-mono">
          <button
            type="button"
            onClick={() => setShowOriginal((v) => !v)}
            className={`px-2 py-0.5 border rounded-[2px] whitespace-nowrap transition-colors ${
              showOriginal
                ? 'border-[#7E8A97] text-[#E5E7EB] bg-[#2D3137]'
                : 'border-[#32363C] text-[#6B7078] bg-transparent'
            }`}
          >
            Orig
          </button>
          <button
            type="button"
            onClick={() => setShowProcessed((v) => !v)}
            className={`px-2 py-0.5 border rounded-[2px] whitespace-nowrap transition-colors ${
              showProcessed
                ? 'border-[#F2EFE9] text-[#F2EFE9] bg-[#2D3137]'
                : 'border-[#32363C] text-[#6B7078] bg-transparent'
            }`}
          >
            Proc
          </button>
          <button
            type="button"
            onClick={() => setShowPeaks((v) => !v)}
            className={`px-2 py-0.5 border rounded-[2px] whitespace-nowrap transition-colors ${
              showPeaks
                ? 'border-[#22C55E] text-[#86EFAC] bg-[#1F2D24]'
                : 'border-[#32363C] text-[#6B7078] bg-transparent'
            }`}
          >
            ● Harm / □ Sub
          </button>
          <button
            type="button"
            onClick={() => setShowMask((v) => !v)}
            className={`px-2 py-0.5 border rounded-[2px] whitespace-nowrap transition-colors ${
              showMask
                ? 'border-[#38BDF8] text-[#7DD3FC] bg-[#1C2A33]'
                : 'border-[#32363C] text-[#6B7078] bg-transparent'
            }`}
          >
            Mask G[k]
          </button>
        </div>
      </div>

      <div
        ref={containerRef}
        className="relative w-full h-[250px] cursor-crosshair"
        onMouseMove={(e) => {
          const rect = e.currentTarget.getBoundingClientRect();
          pointerRef.current = {
            x: e.clientX - rect.left,
            y: e.clientY - rect.top,
            active: true,
          };
        }}
        onMouseLeave={() => {
          pointerRef.current.active = false;
        }}
      >
        <canvas ref={canvasRef} className="block w-full h-full" />
      </div>
    </div>
  );
};
