/**
 * DiagnosticsBar — Real-time DSP measurement strip polled at ~15 Hz directly
 * from VeludoEngine.diagnostics. Zero fake telemetry or placeholder data.
 */

import React, { useEffect, useState } from 'react';
import { AudioEngine } from '../../audio/AudioEngine';
import { TimingSource } from '../../dsp/engine/Diagnostics';
import { SweetnessAlgorithm } from '../../dsp/engine/Parameters';

interface DiagnosticsBarProps {
  audioEngine: AudioEngine;
  algorithm: SweetnessAlgorithm;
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
  timingSource: TimingSource;
  timingAvailable: boolean;
  quantumDspMs: number;
  quantumTelemetryMs: number;
  quantumMaxMs: number;
  quantumBudgetMs: number;
  quantumDeadlineExceededCount: number;
  harmonicEnergy: number;
  residualEnergy: number;
  // Mode C metrics
  modeCRoughnessConf: number;
  modeCF02Conf: number;
  modeCF03Conf: number;
  modeCDominantHypothesis: number;
  modeCCandidateCount: number;
  modeCApprovedCount: number;
  modeCRejectedCount: number;
  modeCTrajectoryCount: number;
  modeCVibratoProtectLevel: number;
  modeCVibratoDepthCents: number;
  modeCRemovedEnergyRatio: number;
  modeCAffectedBinsPct: number;
  modeCMeanAttenDb: number;
  modeCMaxAttenDb: number;
  // M2.3 Resolvability, C2, Hybrid BC
  spectralResolvability: number;
  resolvabilityF02: number;
  resolvabilityF03: number;
  lowResWarning: boolean;
  c2HarmonicCollisionBins: number;
  c2MaxHarmonicResidualAttenDb: number;
  c2ObsoleteNotchBins: number;
  c2OnsetProtectionLevel: number;
  hybridBlendWeight: number;
  hybridUnexplainedRoughness: number;
}

function hypothesisLabel(h: number): string {
  switch (h) {
    case 1:
      return 'F0/2';
    case 2:
      return 'F0/3';
    case 3:
      return 'F0/2 + F0/3';
    case 4:
      return 'Isolated';
    default:
      return 'None';
  }
}

export const DiagnosticsBar: React.FC<DiagnosticsBarProps> = ({ audioEngine, algorithm }) => {
  const readSnapshot = (): ReadoutState => {
    const cur = audioEngine.latestDiagnostics;
    return {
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
      timingSource: cur.timingSource,
      timingAvailable: cur.timingAvailable,
      quantumDspMs: cur.quantumDspMs,
      quantumTelemetryMs: cur.quantumTelemetryMs,
      quantumMaxMs: cur.quantumMaxMs,
      quantumBudgetMs: cur.quantumBudgetMs,
      quantumDeadlineExceededCount: cur.quantumDeadlineExceededCount,
      harmonicEnergy: cur.harmonicEnergy,
      residualEnergy: cur.residualEnergy,
      modeCRoughnessConf: cur.modeCRoughnessConf,
      modeCF02Conf: cur.modeCF02Conf,
      modeCF03Conf: cur.modeCF03Conf,
      modeCDominantHypothesis: cur.modeCDominantHypothesis,
      modeCCandidateCount: cur.modeCCandidateCount,
      modeCApprovedCount: cur.modeCApprovedCount,
      modeCRejectedCount: cur.modeCRejectedCount,
      modeCTrajectoryCount: cur.modeCTrajectoryCount,
      modeCVibratoProtectLevel: cur.modeCVibratoProtectLevel,
      modeCVibratoDepthCents: cur.modeCVibratoDepthCents,
      modeCRemovedEnergyRatio: cur.modeCRemovedEnergyRatio,
      modeCAffectedBinsPct: cur.modeCAffectedBinsPct,
      modeCMeanAttenDb: cur.modeCMeanAttenDb,
      modeCMaxAttenDb: cur.modeCMaxAttenDb,
      spectralResolvability: cur.spectralResolvability,
      resolvabilityF02: cur.resolvabilityF02,
      resolvabilityF03: cur.resolvabilityF03,
      lowResWarning: cur.lowResWarning,
      c2HarmonicCollisionBins: cur.c2HarmonicCollisionBins,
      c2MaxHarmonicResidualAttenDb: cur.c2MaxHarmonicResidualAttenDb,
      c2ObsoleteNotchBins: cur.c2ObsoleteNotchBins,
      c2OnsetProtectionLevel: cur.c2OnsetProtectionLevel,
      hybridBlendWeight: cur.hybridBlendWeight,
      hybridUnexplainedRoughness: cur.hybridUnexplainedRoughness,
    };
  };

  const [d, setD] = useState<ReadoutState>(readSnapshot);

  useEffect(() => {
    const id = window.setInterval(() => {
      setD(readSnapshot());
    }, 66);
    return () => window.clearInterval(id);
  }, [audioEngine]);

  const centsStr = d.f0 > 0 ? `${d.noteCents >= 0 ? '+' : ''}${d.noteCents}c` : '';

  return (
    <div className="flex flex-col gap-2">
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
            {d.lowResWarning && d.isVoiced ? (
              <span
                className="text-[#B45309] font-semibold"
                title={`Low spectral resolvability (${(d.spectralResolvability * 100).toFixed(0)}%) — F0/2: ${(d.resolvabilityF02 * 100).toFixed(0)}%, F0/3: ${(d.resolvabilityF03 * 100).toFixed(0)}%`}
              >
                {' '}· LowRes
              </span>
            ) : null}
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
              {d.timingSource === 'high-res' && Number.isFinite(d.frameProcessTimeMs)
                ? d.frameProcessTimeMs.toFixed(2)
                : '—'}
            </span>
            <span className="font-mono text-[10px] text-[#666B73]">ms</span>
          </div>
          <div
            className="font-mono tabular-nums text-[10px] text-[#5B6068] mt-0.5"
            title="Software high-res timing estimate vs quantum budget (Date.now() is never presented as high-res DSP timing)"
          >
            {d.timingSource !== 'high-res' || !d.timingAvailable
              ? 'Clock N/A'
              : d.quantumDeadlineExceededCount > 0
                ? `Q>${d.quantumBudgetMs.toFixed(1)}ms: ${d.quantumDeadlineExceededCount}`
                : `${Number.isFinite(d.cpuLoadRatio) ? (d.cpuLoadRatio * 100).toFixed(1) : '—'}% · Qmax ${Number.isFinite(d.quantumMaxMs) ? d.quantumMaxMs.toFixed(2) : '—'}ms`}
          </div>
        </div>
      </div>

      {/* Selective Family Diagnostics Strip (Mode C, C2, BC) */}
      {(algorithm === 'C' || algorithm === 'C2' || algorithm === 'BC') && (
        <div className="grid grid-cols-2 sm:grid-cols-4 xl:grid-cols-6 gap-px bg-[#32363C] border border-[#191B1E] rounded-[2px] overflow-hidden text-[#F2F1ED]">
          <div className="bg-[#242629] px-3 py-1.5">
            <span className="text-[9.5px] font-mono text-[#9EA2A8]">Roughness / Lattice</span>
            <div className="font-mono tabular-nums text-[12px] font-semibold text-[#F97316] mt-0.5">
              {(d.modeCRoughnessConf * 100).toFixed(0)}% · {hypothesisLabel(d.modeCDominantHypothesis)}
            </div>
            <div className="font-mono tabular-nums text-[9.5px] text-[#8A8F98]">
              F0/2 {(d.modeCF02Conf * 100).toFixed(0)}% · F0/3 {(d.modeCF03Conf * 100).toFixed(0)}%
            </div>
          </div>

          <div className="bg-[#242629] px-3 py-1.5">
            <span className="text-[9.5px] font-mono text-[#9EA2A8]">Candidates (Appr / Tot)</span>
            <div className="font-mono tabular-nums text-[12px] font-semibold mt-0.5">
              <span className="text-[#F97316]">{d.modeCApprovedCount}</span>
              <span className="text-[#8A8F98]"> / {d.modeCCandidateCount}</span>
            </div>
            <div className="font-mono tabular-nums text-[9.5px] text-[#8A8F98]">
              Rejected: {d.modeCRejectedCount} · Trk {d.modeCTrajectoryCount}
            </div>
          </div>

          <div className="bg-[#242629] px-3 py-1.5">
            <span className="text-[9.5px] font-mono text-[#9EA2A8]">Resolvability</span>
            <div
              className={`font-mono tabular-nums text-[12px] font-semibold mt-0.5 ${
                d.lowResWarning ? 'text-[#EAB308]' : 'text-[#22C55E]'
              }`}
            >
              {(d.spectralResolvability * 100).toFixed(0)}%
            </div>
            <div className="font-mono tabular-nums text-[9.5px] text-[#8A8F98]">
              /2 {(d.resolvabilityF02 * 100).toFixed(0)}% · /3 {(d.resolvabilityF03 * 100).toFixed(0)}%
            </div>
          </div>

          <div className="bg-[#242629] px-3 py-1.5">
            <span className="text-[9.5px] font-mono text-[#9EA2A8]">
              {algorithm === 'BC'
                ? 'Hybrid B Weight'
                : algorithm === 'C2'
                  ? 'Dyn Harm Guard'
                  : 'Vibrato Protection'}
            </span>
            {algorithm === 'BC' ? (
              <>
                <div className="font-mono tabular-nums text-[12px] font-semibold text-[#38BDF8] mt-0.5">
                  {(d.hybridBlendWeight * 100).toFixed(1)}%
                </div>
                <div className="font-mono tabular-nums text-[9.5px] text-[#8A8F98]">
                  Unexpl {(d.hybridUnexplainedRoughness * 100).toFixed(0)}%
                </div>
              </>
            ) : algorithm === 'C2' ? (
              <>
                <div className="font-mono tabular-nums text-[12px] font-semibold text-[#22C55E] mt-0.5">
                  Col {d.c2HarmonicCollisionBins} · Obs {d.c2ObsoleteNotchBins}
                </div>
                <div className="font-mono tabular-nums text-[9.5px] text-[#8A8F98]">
                  Res {d.c2MaxHarmonicResidualAttenDb.toFixed(2)} dB · Ons {(d.c2OnsetProtectionLevel * 100).toFixed(0)}%
                </div>
              </>
            ) : (
              <>
                <div className="font-mono tabular-nums text-[12px] font-semibold text-[#22C55E] mt-0.5">
                  {(d.modeCVibratoProtectLevel * 100).toFixed(0)}%
                </div>
                <div className="font-mono tabular-nums text-[9.5px] text-[#8A8F98]">
                  Depth ±{d.modeCVibratoDepthCents.toFixed(0)}c
                </div>
              </>
            )}
          </div>

          <div className="bg-[#242629] px-3 py-1.5">
            <span className="text-[9.5px] font-mono text-[#9EA2A8]">Selective Mask Footprint</span>
            <div className="font-mono tabular-nums text-[12px] font-semibold text-[#38BDF8] mt-0.5">
              {d.modeCAffectedBinsPct.toFixed(1)}% bins
            </div>
            <div className="font-mono tabular-nums text-[9.5px] text-[#8A8F98]">
              Removed E: {(d.modeCRemovedEnergyRatio * 100).toFixed(1)}%
            </div>
          </div>

          <div className="bg-[#242629] px-3 py-1.5">
            <span className="text-[9.5px] font-mono text-[#9EA2A8]">Local Attenuation</span>
            <div className="font-mono tabular-nums text-[12px] font-semibold mt-0.5">
              -{d.modeCMeanAttenDb.toFixed(1)} dB
            </div>
            <div className="font-mono tabular-nums text-[9.5px] text-[#8A8F98]">
              Max: -{d.modeCMaxAttenDb.toFixed(1)} dB
            </div>
          </div>
        </div>
      )}
    </div>
  );
};
