/**
 * ExpressionTimeline — Real-time scrolling Canvas visualization of:
 * - Sub-harmonicity indicator (SHF / Energy variant)
 * - Requested reduction amount (user Amount)
 * - Effective applied reduction intensity (EAC effectiveAlpha)
 * - Transient protection spikes
 */

import React, { useEffect, useRef } from 'react';
import { AudioEngine, TIMELINE_CAPACITY } from '../../audio/AudioEngine';

interface ExpressionTimelineProps {
  audioEngine: AudioEngine;
}

export const ExpressionTimeline: React.FC<ExpressionTimelineProps> = ({ audioEngine }) => {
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

      const padLeft = 36;
      const padRight = 10;
      const padTop = 10;
      const padBottom = 16;
      const plotW = width - padLeft - padRight;
      const plotH = height - padTop - padBottom;

      ctx.fillStyle = '#15171A';
      ctx.fillRect(0, 0, width, height);

      // Horizontal 0..100% grid
      const ticks = [0, 0.25, 0.5, 0.75, 1.0];
      ctx.font = '9.5px "IBM Plex Mono", monospace';
      ctx.textAlign = 'right';
      ctx.textBaseline = 'middle';
      for (const v of ticks) {
        const y = Math.round(padTop + (1 - v) * plotH) + 0.5;
        ctx.strokeStyle = 'rgba(255,255,255,0.065)';
        ctx.beginPath();
        ctx.moveTo(padLeft, y);
        ctx.lineTo(padLeft + plotW, y);
        ctx.stroke();

        ctx.fillStyle = '#7C828A';
        ctx.fillText(`${Math.round(v * 100)}`, padLeft - 5, y);
      }

      const len = audioEngine.timelineLength;
      const head = audioEngine.timelineHead;
      const timeline = audioEngine.timeline;
      const stepX = plotW / (TIMELINE_CAPACITY - 1);

      if (len > 1) {
        const startOffset = TIMELINE_CAPACITY - len;

        // 1. Transient markers (subtle yellow vertical pulses)
        for (let i = 0; i < len; i++) {
          const idx = (head - len + i + TIMELINE_CAPACITY) % TIMELINE_CAPACITY;
          const tp = timeline[idx].transientProbability;
          if (tp > 0.2) {
            const x = padLeft + (startOffset + i) * stepX;
            const h = tp * plotH;
            ctx.fillStyle = 'rgba(250, 204, 21, 0.14)';
            ctx.fillRect(x, padTop + plotH - h, Math.ceil(stepX) + 0.5, h);
          }
        }

        // 2. Requested Amount (dashed slate line)
        ctx.strokeStyle = '#7E8A97';
        ctx.lineWidth = 1.1;
        ctx.setLineDash([4, 3]);
        ctx.beginPath();
        for (let i = 0; i < len; i++) {
          const idx = (head - len + i + TIMELINE_CAPACITY) % TIMELINE_CAPACITY;
          const x = padLeft + (startOffset + i) * stepX;
          const y = padTop + (1 - Math.max(0, Math.min(1, timeline[idx].requestedAmount))) * plotH;
          if (i === 0) ctx.moveTo(x, y);
          else ctx.lineTo(x, y);
        }
        ctx.stroke();
        ctx.setLineDash([]);

        // 3. Sub-harmonicity (cyan-amber trace)
        ctx.strokeStyle = '#38BDF8';
        ctx.lineWidth = 1.4;
        ctx.beginPath();
        for (let i = 0; i < len; i++) {
          const idx = (head - len + i + TIMELINE_CAPACITY) % TIMELINE_CAPACITY;
          const x = padLeft + (startOffset + i) * stepX;
          const y = padTop + (1 - Math.max(0, Math.min(1, timeline[idx].subHarmonicity))) * plotH;
          if (i === 0) ctx.moveTo(x, y);
          else ctx.lineTo(x, y);
        }
        ctx.stroke();

        // 4. Effective Applied Alpha (burnt orange filled curve)
        ctx.beginPath();
        let firstX = padLeft;
        let lastX = padLeft;
        for (let i = 0; i < len; i++) {
          const idx = (head - len + i + TIMELINE_CAPACITY) % TIMELINE_CAPACITY;
          const x = padLeft + (startOffset + i) * stepX;
          const y = padTop + (1 - Math.max(0, Math.min(1, timeline[idx].effectiveAlpha))) * plotH;
          if (i === 0) {
            firstX = x;
            ctx.moveTo(x, padTop + plotH);
            ctx.lineTo(x, y);
          } else {
            ctx.lineTo(x, y);
          }
          lastX = x;
        }
        ctx.lineTo(lastX, padTop + plotH);
        ctx.closePath();
        ctx.fillStyle = 'rgba(217, 83, 30, 0.22)';
        ctx.fill();

        ctx.beginPath();
        for (let i = 0; i < len; i++) {
          const idx = (head - len + i + TIMELINE_CAPACITY) % TIMELINE_CAPACITY;
          const x = padLeft + (startOffset + i) * stepX;
          const y = padTop + (1 - Math.max(0, Math.min(1, timeline[idx].effectiveAlpha))) * plotH;
          if (i === 0) ctx.moveTo(x, y);
          else ctx.lineTo(x, y);
        }
        ctx.strokeStyle = '#D9531E';
        ctx.lineWidth = 1.8;
        ctx.stroke();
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
          Expression Timeline
        </span>
        <div className="flex items-center gap-3 text-[10px] font-mono text-[#9EA2A8]">
          <span className="text-[#38BDF8]">— Sub-H</span>
          <span className="text-[#7E8A97]">-- Req</span>
          <span className="text-[#D9531E]">— Effective α</span>
        </div>
      </div>
      <div ref={containerRef} className="w-full h-[132px]">
        <canvas ref={canvasRef} className="block w-full h-full" />
      </div>
    </div>
  );
};
