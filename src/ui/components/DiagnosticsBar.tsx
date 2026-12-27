/**
 * DiagnosticsBar — Real-time DSP measurement strip polled at ~15 Hz directly
 * from VeludoEngine.diagnostics. Zero fake telemetry or placeholder data.
 */

import React, { useEffect, useState } from 'react';
import { AudioEngine } from '../../audio/AudioEngine';

interface DiagnosticsBarProps {
  audioEngine: AudioEngine;
}

interface ReadoutState {
  f0: number;
  noteLabel: string;
  noteCents: number;
  pitchConfidence: number;
  voicingConfidence: number;
  isVoiced: boolean;
  octaveAmbiguity: boolean;
  pitchEffectiveMinHz: number;
  pitchRangeClamped: boolean;
  pitchNearBoundary: boolean;
  subHarmonicity: number;
  shf: number;
  energySubHarmonicity: number;
  transientProbability: number;
  effectiveAlpha: number;
  latencySamples: number;
  latencyMs: number;
  frameProcessTimeMs: number;
  cpuLoadRatio: number;
  estimatedOverload: boolean;
  timingAvailable: boolean;
  quantumDspMs: number;
  quantumTelemetryMs: number;
  quantumMaxMs: number;
  quantumBudgetMs: number;
  quantumDeadlineExceededCount: number;
  harmonicEnergy: number;
  residualEnergy: number;
}

export const DiagnosticsBar: React.FC<DiagnosticsBarProps> = ({ audioEngine }) => {
  const [d, setD] = useState<ReadoutState>(() => {
    const init = audioEngine.latestDiagnostics;
    return {
      f0: init.f0,
      noteLabel: init.noteLabel,
      noteCents: init.noteCents,
      pitchConfidence: init.pitchConfidence,
      voicingConfidence: init.voicingConfidence,
      isVoiced: init.isVoiced,
      octaveAmbiguity: init.octaveAmbiguity,
      pitchEffectiveMinHz: init.pitchEffectiveMinHz,
      pitchRangeClamped: init.pitchRangeClamped,
      pitchNearBoundary: init.pitchNearBoundary,
      subHarmonicity: init.subHarmonicity,
      shf: init.shf,
      energySubHarmonicity: init.energySubHarmonicity,
      transientProbability: init.transientProbability,
      effectiveAlpha: init.effectiveAlpha,
      latencySamples: init.latencySamples,
      latencyMs: init.latencyMs,
      frameProcessTimeMs: init.frameProcessTimeMs,
      cpuLoadRatio: init.cpuLoadRatio,
      estimatedOverload: init.estimatedOverload,
      timingAvailable: init.timingAvailable,
      quantumDspMs: init.quantumDspMs,
      quantumTelemetryMs: init.quantumTelemetryMs,
      quantumMaxMs: init.quantumMaxMs,
      quantumBudgetMs: init.quantumBudgetMs,
      quantumDeadlineExceededCount: init.quantumDeadlineExceededCount,
      harmonicEnergy: init.harmonicEnergy,
      residualEnergy: init.residualEnergy,
    };
  });

  useEffect(() => {
    const id = window.setInterval(() => {
      const cur = audioEngine.latestDiagnostics;
      setD({
        f0: cur.f0,
        noteLabel: cur.noteLabel,
        noteCents: cur.noteCents,
        pitchConfidence: cur.pitchConfidence,
        voicingConfidence: cur.voicingConfidence,
        isVoiced: cur.isVoiced,
        octaveAmbiguity: cur.octaveAmbiguity,
        pitchEffectiveMinHz: cur.pitchEffectiveMinHz,
        pitchRangeClamped: cur.pitchRangeClamped,
        pitchNearBoundary: cur.pitchNearBoundary,
        subHarmonicity: cur.subHarmonicity,
        shf: cur.shf,
        energySubHarmonicity: cur.energySubHarmonicity,
        transientProbability: cur.transientProbability,
        effectiveAlpha: cur.effectiveAlpha,
        latencySamples: cur.latencySamples,
        latencyMs: cur.latencyMs,
        frameProcessTimeMs: cur.frameProcessTimeMs,
        cpuLoadRatio: cur.cpuLoadRatio,
        estimatedOverload: cur.estimatedOverload,
        timingAvailable: cur.timingAvailable,
        quantumDspMs: cur.quantumDspMs,
        quantumTelemetryMs: cur.quantumTelemetryMs,
        quantumMaxMs: cur.quantumMaxMs,
        quantumBudgetMs: cur.quantumBudgetMs,
        quantumDeadlineExceededCount: cur.quantumDeadlineExceededCount,
        harmonicEnergy: cur.harmonicEnergy,
        residualEnergy: cur.residualEnergy,
      });
    }, 66);
    return () => window.clearInterval(id);
  }, [audioEngine]);

  const centsStr =
    d.f0 > 0 ? `${d.noteCents >= 0 ? '+' : ''}${d.noteCents}c` : '';

  return (
    <div className="grid grid-cols-2 sm:grid-cols-4 xl:grid-cols-7 gap-px bg-[#D2CFC6] border border-[#D2CFC6] rounded-[2px] overflow-hidden">
      {/* F0 + Informational Note */}
      <div className="bg-[#FAF9F6] px-3 py-2 flex flex-col justify-between">
        <span className="text-[10px] font-medium text-[#666B73]">Fundamental F0</span>
        <div className="flex items-baseline gap-1.5 mt-0.5">
          <span className="font-mono tabular-nums text-[15px] font-semibold text-[#1A1C1E]">
            {d.f0 > 0 ? d.f0.toFixed(1) : '—'}
          </span>
          <span className="font-mono text-[10px] text-[#666B73]">Hz</span>
        </div>
        <div className="font-mono tabular-nums text-[10px] text-[#5B6068] mt-0.5">
          {d.noteLabel} {centsStr}
          {d.octaveAmbiguity ? ' · Oct?' : ''}
          {d.pitchRangeClamped ? ` · ≥${Math.ceil(d.pitchEffectiveMinHz)}Hz` : ''}
        </div>
      </div>

      {/* Pitch Confidence */}
      <div className="bg-[#FAF9F6] px-3 py-2 flex flex-col justify-between">
        <span className="text-[10px] font-medium text-[#666B73]">Pitch Confidence</span>
        <div className="flex items-baseline gap-1 mt-0.5">
          <span className="font-mono tabular-nums text-[15px] font-semibold text-[#1A1C1E]">
            {(d.pitchConfidence * 100).toFixed(0)}
          </span>
          <span className="font-mono text-[10px] text-[#666B73]">%</span>
        </div>
        <div className="h-[3px] w-full bg-[#E3E1DA] mt-1.5">
          <div
            className="h-full bg-[#242629]"
            style={{ width: `${Math.min(100, d.pitchConfidence * 100)}%` }}
          />
        </div>
      </div>

      {/* Voicing */}
      <div className="bg-[#FAF9F6] px-3 py-2 flex flex-col justify-between">
        <span className="text-[10px] font-medium text-[#666B73]">Voicing</span>
        <div className="flex items-baseline gap-1.5 mt-0.5">
          <span className="font-mono tabular-nums text-[15px] font-semibold text-[#1A1C1E]">
            {(d.voicingConfidence * 100).toFixed(0)}
          </span>
          <span className="font-mono text-[10px] text-[#666B73]">%</span>
        </div>
        <div className="font-mono text-[10px] mt-0.5 text-[#5B6068]">
          {d.isVoiced ? 'Voiced' : 'Unvoiced'} · Tr {(d.transientProbability * 100).toFixed(0)}%
        </div>
      </div>

      {/* Sub-Harmonicity */}
      <div className="bg-[#FAF9F6] px-3 py-2 flex flex-col justify-between">
        <span className="text-[10px] font-medium text-[#666B73]">Sub-Harmonicity</span>
        <div className="flex items-baseline gap-1 mt-0.5">
          <span className="font-mono tabular-nums text-[15px] font-semibold text-[#1A1C1E]">
            {(d.subHarmonicity * 100).toFixed(1)}
          </span>
          <span className="font-mono text-[10px] text-[#666B73]">%</span>
        </div>
        <div className="font-mono tabular-nums text-[10px] text-[#5B6068] mt-0.5">
          SHF {(d.shf * 100).toFixed(0)} · En {(d.energySubHarmonicity * 100).toFixed(0)}
        </div>
      </div>

      {/* Effective Alpha */}
      <div className="bg-[#FAF9F6] px-3 py-2 flex flex-col justify-between">
        <span className="text-[10px] font-medium text-[#666B73]">Effective Reduction α</span>
        <div className="flex items-baseline gap-1 mt-0.5">
          <span className="font-mono tabular-nums text-[15px] font-semibold text-[#D9531E]">
            {(d.effectiveAlpha * 100).toFixed(1)}
          </span>
          <span className="font-mono text-[10px] text-[#666B73]">%</span>
        </div>
        <div className="h-[3px] w-full bg-[#E3E1DA] mt-1.5">
          <div
            className="h-full bg-[#D9531E]"
            style={{ width: `${Math.min(100, d.effectiveAlpha * 100)}%` }}
          />
        </div>
      </div>

      {/* Algorithmic Latency */}
      <div className="bg-[#FAF9F6] px-3 py-2 flex flex-col justify-between">
        <span className="text-[10px] font-medium text-[#666B73]">STFT Latency</span>
        <div className="flex items-baseline gap-1 mt-0.5">
          <span className="font-mono tabular-nums text-[15px] font-semibold text-[#1A1C1E]">
            {d.latencyMs.toFixed(1)}
          </span>
          <span className="font-mono text-[10px] text-[#666B73]">ms</span>
        </div>
        <div className="font-mono tabular-nums text-[10px] text-[#5B6068] mt-0.5">
          {d.latencySamples} smp
        </div>
      </div>

      {/* DSP Frame / Quantum Timing */}
      <div className="bg-[#FAF9F6] px-3 py-2 flex flex-col justify-between">
        <span className="text-[10px] font-medium text-[#666B73]">Frame / Quantum</span>
        <div className="flex items-baseline gap-1 mt-0.5">
          <span
            className={`font-mono tabular-nums text-[15px] font-semibold ${
              d.estimatedOverload || d.quantumDeadlineExceededCount > 0
                ? 'text-[#B91C1C]'
                : 'text-[#1A1C1E]'
            }`}
          >
            {Number.isFinite(d.frameProcessTimeMs) ? d.frameProcessTimeMs.toFixed(2) : '—'}
          </span>
          <span className="font-mono text-[10px] text-[#666B73]">ms</span>
        </div>
        <div
          className="font-mono tabular-nums text-[10px] text-[#5B6068] mt-0.5"
          title="Software timing estimate vs quantum budget (not a measured hardware dropout)"
        >
          {!d.timingAvailable
            ? 'Clock N/A'
            : d.quantumDeadlineExceededCount > 0
              ? `Q>${d.quantumBudgetMs.toFixed(1)}ms: ${d.quantumDeadlineExceededCount}`
              : `${(d.cpuLoadRatio * 100).toFixed(1)}% · Qmax ${Number.isFinite(d.quantumMaxMs) ? d.quantumMaxMs.toFixed(2) : '—'}ms`}
        </div>
      </div>
    </div>
  );
};
