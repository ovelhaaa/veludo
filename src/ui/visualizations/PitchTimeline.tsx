/**
 * PitchTimeline — Real-time scrolling Canvas visualization of:
 * - Estimated F0 trajectory (65 Hz .. 1500 Hz log scale)
 * - Pitch confidence (opacity & band indicator)
 * - Voiced vs Unvoiced region background shading
 */

import React, { useEffect, useRef } from 'react';
import { AudioEngine, TIMELINE_CAPACITY } from '../../audio/AudioEngine';

interface PitchTimelineProps {
  audioEngine: AudioEngine;
}

const F_MIN = 60;
const F_MAX = 1500;

function fToY(freq: number, top: number, plotH: number): number {
  const c = Math.max(F_MIN, Math.min(F_MAX, freq));
  const norm = Math.log(c / F_MIN) / Math.log(F_MAX / F_MIN);
  return top + (1 - norm) * plotH;
}

export const PitchTimeline: React.FC<PitchTimelineProps> = ({ audioEngine }) => {
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const containerRef = useRef<HTMLDivElement | null>(null);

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
      const width = Math.max(220, Math.floor(rect.width));
      const height = Math.max(110, Math.floor(rect.height));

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

      const padLeft = 40;
      const padRight = 10;
      const padTop = 10;
      const padBottom = 16;
      const plotW = width - padLeft - padRight;
      const plotH = height - padTop - padBottom;

      ctx.fillStyle = '#15171A';
      ctx.fillRect(0, 0, width, height);

      // Horizontal log-F0 grid
      const ticks = [80, 150, 300, 600, 1200];
      ctx.font = '9.5px "IBM Plex Mono", monospace';
      ctx.textAlign = 'right';
      ctx.textBaseline = 'middle';
      for (const f of ticks) {
        const y = Math.round(fToY(f, padTop, plotH)) + 0.5;
        ctx.strokeStyle = 'rgba(255,255,255,0.065)';
        ctx.beginPath();
        ctx.moveTo(padLeft, y);
        ctx.lineTo(padLeft + plotW, y);
        ctx.stroke();

        ctx.fillStyle = '#7C828A';
        ctx.fillText(`${f}`, padLeft - 5, y);
      }

      const len = audioEngine.timelineLength;
      const head = audioEngine.timelineHead;
      const timeline = audioEngine.timeline;
      const stepX = plotW / (TIMELINE_CAPACITY - 1);

      if (len > 1) {
        const startOffset = TIMELINE_CAPACITY - len;

        // 1. Voiced region vertical shading + confidence ribbon at bottom
        for (let i = 0; i < len; i++) {
          const idx = (head - len + i + TIMELINE_CAPACITY) % TIMELINE_CAPACITY;
          const entry = timeline[idx];
          const x = padLeft + (startOffset + i) * stepX;

          if (entry.isVoiced) {
            ctx.fillStyle = 'rgba(34, 197, 94, 0.08)';
            ctx.fillRect(x, padTop, Math.ceil(stepX) + 0.5, plotH);
          }

          // Pitch confidence bottom micro-bar (12px max height)
          const confH = entry.pitchConfidence * 14;
          if (confH > 0.5) {
            ctx.fillStyle = 'rgba(56, 189, 248, 0.35)';
            ctx.fillRect(x, padTop + plotH - confH, Math.ceil(stepX) + 0.5, confH);
          }
        }

        // 2. F0 continuous trace (breaks cleanly across unvoiced frames)
        ctx.lineWidth = 1.8;
        let prevValid = false;
        let prevX = 0;
        let prevY = 0;

        for (let i = 0; i < len; i++) {
          const idx = (head - len + i + TIMELINE_CAPACITY) % TIMELINE_CAPACITY;
          const entry = timeline[idx];
          const x = padLeft + (startOffset + i) * stepX;

          if (entry.f0 >= F_MIN && entry.pitchConfidence >= 0.3) {
            const y = fToY(entry.f0, padTop, plotH);
            if (prevValid) {
              const alpha = Math.max(0.35, Math.min(1.0, entry.pitchConfidence));
              ctx.strokeStyle = `rgba(242, 239, 233, ${alpha.toFixed(2)})`;
              ctx.beginPath();
              ctx.moveTo(prevX, prevY);
              ctx.lineTo(x, y);
              ctx.stroke();
            }
            prevX = x;
            prevY = y;
            prevValid = true;
          } else {
            prevValid = false;
          }
        }
      }

      ctx.strokeStyle = '#2F3338';
      ctx.strokeRect(padLeft + 0.5, padTop + 0.5, plotW - 1, plotH - 1);

      ctx.restore();
      rafId = requestAnimationFrame(draw);
    };

    rafId = requestAnimationFrame(draw);
    return () => cancelAnimationFrame(rafId);
  }, [audioEngine]);

  return (
    <div className="flex flex-col bg-[#1E2023] border border-[#2F3338] rounded-[2px] overflow-hidden">
      <div className="flex items-center justify-between gap-2 px-3 py-1.5 bg-[#242629] border-b border-[#32363C]">
        <span className="text-[11px] font-semibold tracking-[0.04em] text-[#F2F1ED]">
          Pitch Timeline
        </span>
        <div className="flex items-center gap-3 text-[10px] font-mono text-[#9EA2A8]">
          <span className="text-[#F2EFE9]">— F0 (Hz)</span>
          <span className="text-[#38BDF8]">▮ Conf</span>
          <span className="text-[#22C55E]">░ Voiced</span>
        </div>
      </div>
      <div ref={containerRef} className="w-full h-[132px]">
        <canvas ref={canvasRef} className="block w-full h-full" />
      </div>
    </div>
  );
};
