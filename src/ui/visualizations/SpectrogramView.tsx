/**
 * SpectrogramView — Real-time scrolling time-frequency spectrogram Canvas
 * supporting instant switching between Original, Processed, and Delta views.
 */

import React, { useEffect, useRef, useState } from 'react';
import {
  AudioEngine,
  SPECTROGRAM_BINS,
  SPECTROGRAM_COLUMNS,
} from '../../audio/AudioEngine';

type SpectrogramMode = 'original' | 'processed' | 'delta';

interface SpectrogramViewProps {
  audioEngine: AudioEngine;
}

// Precomputed 256-entry scientific inferno-charcoal-orange LUT (avoids per-pixel color math)
const COLOR_LUT = new Uint8ClampedArray(256 * 3);
(function buildLut() {
  const stops: Array<[number, number, number, number]> = [
    [0.0, 18, 20, 24],
    [0.25, 36, 48, 66],
    [0.5, 92, 68, 84],
    [0.72, 188, 76, 36],
    [0.88, 236, 134, 42],
    [1.0, 250, 235, 198],
  ];
  for (let i = 0; i < 256; i++) {
    const t = i / 255;
    let s0 = stops[0];
    let s1 = stops[stops.length - 1];
    for (let j = 0; j < stops.length - 1; j++) {
      if (t >= stops[j][0] && t <= stops[j + 1][0]) {
        s0 = stops[j];
        s1 = stops[j + 1];
        break;
      }
    }
    const span = Math.max(1e-6, s1[0] - s0[0]);
    const u = (t - s0[0]) / span;
    COLOR_LUT[i * 3] = Math.round(s0[1] + u * (s1[1] - s0[1]));
    COLOR_LUT[i * 3 + 1] = Math.round(s0[2] + u * (s1[2] - s0[2]));
    COLOR_LUT[i * 3 + 2] = Math.round(s0[3] + u * (s1[3] - s0[3]));
  }
})();

export const SpectrogramView: React.FC<SpectrogramViewProps> = ({ audioEngine }) => {
  const [mode, setMode] = useState<SpectrogramMode>('processed');
  const modeRef = useRef<SpectrogramMode>(mode);
  modeRef.current = mode;

  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const containerRef = useRef<HTMLDivElement | null>(null);
  const offscreenRef = useRef<HTMLCanvasElement | null>(null);

  useEffect(() => {
    const off = document.createElement('canvas');
    off.width = SPECTROGRAM_COLUMNS;
    off.height = SPECTROGRAM_BINS;
    offscreenRef.current = off;
    const offCtx = off.getContext('2d');
    const imgData = offCtx ? offCtx.createImageData(SPECTROGRAM_COLUMNS, SPECTROGRAM_BINS) : null;

    let rafId = 0;

    const draw = () => {
      const canvas = canvasRef.current;
      const container = containerRef.current;
      if (!canvas || !container || !offCtx || !imgData) {
        rafId = requestAnimationFrame(draw);
        return;
      }

      const dpr = window.devicePixelRatio || 1;
      const rect = container.getBoundingClientRect();
      const width = Math.max(300, Math.floor(rect.width));
      const height = Math.max(130, Math.floor(rect.height));

      if (canvas.width !== Math.floor(width * dpr) || canvas.height !== Math.floor(height * dpr)) {
        canvas.width = Math.floor(width * dpr);
        canvas.height = Math.floor(height * dpr);
      }

      const ctx = canvas.getContext('2d');
      if (!ctx) {
        rafId = requestAnimationFrame(draw);
        return;
      }

      const m = modeRef.current;
      const cols =
        m === 'original'
          ? audioEngine.specOrigCols
          : m === 'delta'
          ? audioEngine.specDeltaCols
          : audioEngine.specProcCols;

      const head = audioEngine.specHead;
      const data = imgData.data;
      const minDb = m === 'delta' ? -90 : -92;
      const maxDb = m === 'delta' ? -12 : -6;
      const invSpan = 255 / (maxDb - minDb);

      for (let x = 0; x < SPECTROGRAM_COLUMNS; x++) {
        // Oldest column on the left, newest on the right
        const colIdx = (head + x) % SPECTROGRAM_COLUMNS;
        const col = cols[colIdx];
        for (let r = 0; r < SPECTROGRAM_BINS; r++) {
          const y = SPECTROGRAM_BINS - 1 - r;
          const db = col[r];
          let lutIdx = Math.round((db - minDb) * invSpan);
          if (lutIdx < 0) lutIdx = 0;
          if (lutIdx > 255) lutIdx = 255;
          const pIdx = (y * SPECTROGRAM_COLUMNS + x) * 4;
          data[pIdx] = COLOR_LUT[lutIdx * 3];
          data[pIdx + 1] = COLOR_LUT[lutIdx * 3 + 1];
          data[pIdx + 2] = COLOR_LUT[lutIdx * 3 + 2];
          data[pIdx + 3] = 255;
        }
      }

      offCtx.putImageData(imgData, 0, 0);

      ctx.save();
      ctx.scale(dpr, dpr);

      const padLeft = 44;
      const padRight = 14;
      const padTop = 8;
      const padBottom = 18;
      const plotW = width - padLeft - padRight;
      const plotH = height - padTop - padBottom;

      ctx.fillStyle = '#15171A';
      ctx.fillRect(0, 0, width, height);

      ctx.imageSmoothingEnabled = true;
      ctx.drawImage(off, padLeft, padTop, plotW, plotH);

      // Frequency axis labels (0 .. 10 kHz linear)
      const diag = audioEngine.latestDiagnostics;
      const maxHz = Math.min(10000, diag.sampleRate * 0.48);
      const ticks = [0, 2000, 3500, 6000, 8000, 10000];
      ctx.font = '10px "IBM Plex Mono", monospace';
      ctx.textAlign = 'right';
      ctx.textBaseline = 'middle';

      for (const f of ticks) {
        if (f > maxHz) continue;
        const norm = f / maxHz;
        const y = Math.round(padTop + (1 - norm) * plotH) + 0.5;
        ctx.strokeStyle = f === 3500 ? 'rgba(217, 83, 30, 0.45)' : 'rgba(255, 255, 255, 0.12)';
        ctx.lineWidth = 1;
        ctx.beginPath();
        ctx.moveTo(padLeft, y);
        ctx.lineTo(padLeft + plotW, y);
        ctx.stroke();

        ctx.fillStyle = f === 3500 ? '#D9531E' : '#8A8F98';
        ctx.fillText(f === 0 ? '0' : `${(f / 1000).toFixed(f % 1000 === 0 ? 0 : 1)}k`, padLeft - 6, y);
      }

      ctx.strokeStyle = '#2F3338';
      ctx.strokeRect(padLeft + 0.5, padTop + 0.5, plotW - 1, plotH - 1);

      // Bottom time direction caption
      ctx.fillStyle = '#7C828A';
      ctx.textAlign = 'left';
      ctx.textBaseline = 'top';
      ctx.fillText('← History', padLeft, padTop + plotH + 4);
      ctx.textAlign = 'right';
      ctx.fillText('Now →', padLeft + plotW, padTop + plotH + 4);

      ctx.restore();
      rafId = requestAnimationFrame(draw);
    };

    rafId = requestAnimationFrame(draw);
    return () => cancelAnimationFrame(rafId);
  }, [audioEngine]);

  return (
    <div className="flex flex-col bg-[#1E2023] border border-[#2F3338] rounded-[2px] overflow-hidden">
      <div className="flex items-center justify-between gap-2 px-3 py-1.5 bg-[#242629] border-b border-[#32363C]">
        <div className="flex items-center gap-3">
          <span className="text-[11px] font-semibold tracking-[0.04em] text-[#F2F1ED]">
            Spectrogram
          </span>
          <span className="text-[10px] font-mono text-[#8A8F98]">0 – 10 kHz · 3.5 kHz SHF Ref</span>
        </div>
        <div className="flex items-center gap-1 bg-[#1A1C1F] p-0.5 border border-[#32363C] rounded-[2px]">
          {(['original', 'processed', 'delta'] as const).map((tab) => (
            <button
              key={tab}
              type="button"
              onClick={() => setMode(tab)}
              className={`px-2 py-0.5 text-[10px] font-mono capitalize rounded-[1px] whitespace-nowrap transition-colors ${
                mode === tab
                  ? 'bg-[#D9531E] text-[#FFFFFF]'
                  : 'text-[#9EA2A8] hover:text-[#F2F1ED]'
              }`}
            >
              {tab}
            </button>
          ))}
        </div>
      </div>
      <div ref={containerRef} className="w-full h-[155px]">
        <canvas ref={canvasRef} className="block w-full h-full" />
      </div>
    </div>
  );
};
