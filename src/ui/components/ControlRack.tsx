import React, { useEffect, useState } from 'react';
import { ChevronDown, ChevronRight, RotateCcw } from 'lucide-react';
import { AudioEngine } from '../../audio/AudioEngine';
import { SupportedFFTSize } from '../../dsp/core/STFT';
import { TelemetryMode } from '../../dsp/engine/Diagnostics';
import { DEFAULT_PARAMETERS, VeludoParameters } from '../../dsp/engine/Parameters';
import { ParameterSlider } from './ParameterSlider';

interface ControlRackProps {
  audioEngine: AudioEngine;
  params: VeludoParameters;
  activeSlot: 'A' | 'B';
  isTransportActive: boolean;
  telemetryMode: TelemetryMode;
  onChangeParams: (partial: Partial<VeludoParameters>) => void;
  onChangeTelemetryMode: (mode: TelemetryMode) => void;
  onSelectSlot: (slot: 'A' | 'B') => void;
  onCopySlot: () => void;
  onReset: () => void;
}

export const ControlRack: React.FC<ControlRackProps> = ({
  audioEngine,
  params,
  activeSlot,
  isTransportActive,
  telemetryMode,
  onChangeParams,
  onChangeTelemetryMode,
  onSelectSlot,
  onCopySlot,
  onReset,
}) => {
  const [advancedOpen, setAdvancedOpen] = useState(true);
  const [meters, setMeters] = useState({
    inDb: -96,
    outDb: -96,
    lmDb: 0,
  });

  useEffect(() => {
    const id = window.setInterval(() => {
      const diag = audioEngine.latestDiagnostics;
      setMeters({
        inDb: diag.inputRmsDb,
        outDb: diag.outputRmsDb,
        lmDb: diag.levelMatchGainDb,
      });
    }, 66);
    return () => window.clearInterval(id);
  }, [audioEngine]);

  const meterPct = (db: number) => Math.max(0, Math.min(100, ((db + 72) / 72) * 100));

  return (
    <aside className="w-full lg:w-[336px] xl:w-[352px] shrink-0 flex flex-col gap-3">
      {/* MODULE 1: EXPRESSION */}
      <section className="bg-[#242629] border border-[#191B1E] rounded-[2px] text-[#F2F1ED]">
        <div className="flex items-center justify-between px-3.5 py-2 border-b border-[#32363C]">
          <h2 className="text-[11px] font-semibold tracking-[0.06em] text-[#F2F1ED]">
            Expression
          </h2>
          <span className="font-mono text-[10px] text-[#8A8F98]">
            {params.algorithm === 'A'
              ? 'Mode A · Reference'
              : params.algorithm === 'B'
                ? 'Mode B · Adaptive Mask'
                : params.algorithm === 'C'
                  ? 'Mode C · Selective'
                  : params.algorithm === 'C2'
                    ? 'Mode C2 · Dyn Protect'
                    : 'Mode BC · Hybrid (Exp)'}
          </span>
        </div>

        <div className="p-3.5 flex flex-col gap-3.5">
          {/* Algorithm Mode Switch */}
          <div className="flex flex-col gap-1.5">
            <span className="text-[10.5px] font-medium text-[#9EA2A8]">
              Processing Algorithm
            </span>
            <div className="grid grid-cols-3 gap-1 bg-[#1A1C1F] p-0.5 border border-[#32363C] rounded-[2px]">
              <button
                type="button"
                onClick={() => onChangeParams({ algorithm: 'A' })}
                className={`py-1.5 px-1.5 text-[10.5px] font-mono rounded-[1px] whitespace-nowrap transition-colors ${
                  params.algorithm === 'A'
                    ? 'bg-[#D9531E] text-[#FFFFFF] font-semibold'
                    : 'text-[#9EA2A8] hover:text-[#F2F1ED]'
                }`}
              >
                A · Ref
              </button>
              <button
                type="button"
                onClick={() => onChangeParams({ algorithm: 'B' })}
                className={`py-1.5 px-1.5 text-[10.5px] font-mono rounded-[1px] whitespace-nowrap transition-colors ${
                  params.algorithm === 'B'
                    ? 'bg-[#D9531E] text-[#FFFFFF] font-semibold'
                    : 'text-[#9EA2A8] hover:text-[#F2F1ED]'
                }`}
              >
                B · Mask
              </button>
              <button
                type="button"
                onClick={() => onChangeParams({ algorithm: 'C' })}
                className={`py-1.5 px-1.5 text-[10.5px] font-mono rounded-[1px] whitespace-nowrap transition-colors ${
                  params.algorithm === 'C'
                    ? 'bg-[#D9531E] text-[#FFFFFF] font-semibold'
                    : 'text-[#9EA2A8] hover:text-[#F2F1ED]'
                }`}
              >
                C · Selective
              </button>
            </div>
            <div className="grid grid-cols-2 gap-1 bg-[#1A1C1F] p-0.5 border border-[#32363C] rounded-[2px]">
              <button
                type="button"
                title="Opt-in M2.3 experimental variant: Dynamic Harmonic Protection + Low-Register Resolvability Guard"
                onClick={() => onChangeParams({ algorithm: 'C2' })}
                className={`py-1 px-1.5 text-[10px] font-mono rounded-[1px] whitespace-nowrap transition-colors ${
                  params.algorithm === 'C2'
                    ? 'bg-[#D9531E] text-[#FFFFFF] font-semibold'
                    : 'text-[#8A8F98] hover:text-[#F2F1ED]'
                }`}
              >
                C2 · Dyn Protect (Exp)
              </button>
              <button
                type="button"
                title="Opt-in M2.3 experimental variant: Single-STFT Hybrid B/C convex mask blend"
                onClick={() => onChangeParams({ algorithm: 'BC' })}
                className={`py-1 px-1.5 text-[10px] font-mono rounded-[1px] whitespace-nowrap transition-colors ${
                  params.algorithm === 'BC'
                    ? 'bg-[#D9531E] text-[#FFFFFF] font-semibold'
                    : 'text-[#8A8F98] hover:text-[#F2F1ED]'
                }`}
              >
                BC · Hybrid (Exp)
              </button>
            </div>
          </div>

          <ParameterSlider
            label="Amount"
            value={params.amount}
            min={0}
            max={100}
            unit="%"
            defaultValue={DEFAULT_PARAMETERS.amount}
            onChange={(v) => onChangeParams({ amount: v })}
          />
          <ParameterSlider
            label="Sensitivity"
            value={params.sensitivity}
            min={0}
            max={100}
            unit="%"
            defaultValue={DEFAULT_PARAMETERS.sensitivity}
            onChange={(v) => onChangeParams({ sensitivity: v })}
          />
          <ParameterSlider
            label="Adaptive (EAC)"
            value={params.adaptive}
            min={0}
            max={100}
            unit="%"
            defaultValue={DEFAULT_PARAMETERS.adaptive}
            onChange={(v) => onChangeParams({ adaptive: v })}
          />
          <ParameterSlider
            label="Residual Preserve"
            value={params.residualPreserve}
            min={0}
            max={100}
            unit="%"
            defaultValue={DEFAULT_PARAMETERS.residualPreserve}
            onChange={(v) => onChangeParams({ residualPreserve: v })}
          />
          <ParameterSlider
            label="Transient Preserve"
            value={params.transientPreserve}
            min={0}
            max={100}
            unit="%"
            defaultValue={DEFAULT_PARAMETERS.transientPreserve}
            onChange={(v) => onChangeParams({ transientPreserve: v })}
          />

          {(params.algorithm === 'C' || params.algorithm === 'C2' || params.algorithm === 'BC') && (
            <div className="flex flex-col gap-3 pt-2.5 border-t border-[#32363C]">
              <div className="flex items-center justify-between">
                <span className="text-[10px] font-mono uppercase tracking-[0.06em] text-[#D9531E]">
                  {params.algorithm === 'C'
                    ? 'Mode C · Selective Intelligence'
                    : params.algorithm === 'C2'
                      ? 'Mode C2 · Dynamic Protection'
                      : 'Mode BC · Hybrid Selective'}
                </span>
                <span className="text-[9.5px] font-mono text-[#8A8F98]">Experimental</span>
              </div>
              <ParameterSlider
                label="Selectivity"
                value={params.selectivity}
                min={0}
                max={100}
                unit="%"
                defaultValue={DEFAULT_PARAMETERS.selectivity}
                onChange={(v) => onChangeParams({ selectivity: v })}
              />
              <ParameterSlider
                label="Persistence"
                value={params.persistence}
                min={0}
                max={100}
                unit="%"
                defaultValue={DEFAULT_PARAMETERS.persistence}
                onChange={(v) => onChangeParams({ persistence: v })}
              />
              <ParameterSlider
                label="Vibrato Protect"
                value={params.vibratoProtect}
                min={0}
                max={100}
                unit="%"
                defaultValue={DEFAULT_PARAMETERS.vibratoProtect}
                onChange={(v) => onChangeParams({ vibratoProtect: v })}
              />
              <ParameterSlider
                label="Lattice Confidence"
                value={params.latticeConfidence}
                min={0}
                max={100}
                unit="%"
                defaultValue={DEFAULT_PARAMETERS.latticeConfidence}
                onChange={(v) => onChangeParams({ latticeConfidence: v })}
              />
              <ParameterSlider
                label="Max Attenuation"
                value={params.maxAttenuationDb}
                min={0}
                max={36}
                step={0.5}
                decimals={1}
                unit=" dB"
                defaultValue={DEFAULT_PARAMETERS.maxAttenuationDb}
                onChange={(v) => onChangeParams({ maxAttenuationDb: v })}
              />
              {(params.algorithm === 'C2' || params.algorithm === 'BC') && (
                <ParameterSlider
                  label="Resolvability Guard"
                  value={params.resolvabilityGuard}
                  min={0}
                  max={100}
                  unit="%"
                  defaultValue={DEFAULT_PARAMETERS.resolvabilityGuard}
                  onChange={(v) => onChangeParams({ resolvabilityGuard: v })}
                />
              )}
              {params.algorithm === 'BC' && (
                <ParameterSlider
                  label="Hybrid B Cap"
                  value={params.hybridMixCap}
                  min={0}
                  max={65}
                  unit="%"
                  defaultValue={DEFAULT_PARAMETERS.hybridMixCap}
                  onChange={(v) => onChangeParams({ hybridMixCap: v })}
                />
              )}
            </div>
          )}
        </div>
      </section>

      {/* MODULE 2: MONITORING & A/B COMPARISON */}
      <section className="bg-[#242629] border border-[#191B1E] rounded-[2px] text-[#F2F1ED]">
        <div className="flex items-center justify-between px-3.5 py-2 border-b border-[#32363C]">
          <h2 className="text-[11px] font-semibold tracking-[0.06em] text-[#F2F1ED]">
            Monitoring
          </h2>
          <button
            type="button"
            onClick={onReset}
            title="Reset all DSP parameters to defaults"
            className="inline-flex items-center gap-1 text-[10px] font-mono text-[#9EA2A8] hover:text-[#F2F1ED] transition-colors"
          >
            <RotateCcw className="w-3 h-3" />
            Reset
          </button>
        </div>

        <div className="p-3.5 flex flex-col gap-3">
          {/* Primary Compare Switches: Bypass, Delta, Level-Match */}
          <div className="grid grid-cols-3 gap-1.5">
            <button
              type="button"
              onClick={() => onChangeParams({ bypass: !params.bypass })}
              className={`py-1.5 px-2 text-[11px] font-mono border rounded-[2px] whitespace-nowrap transition-colors ${
                params.bypass
                  ? 'bg-[#EAB308] text-[#141618] border-[#CA8A04] font-semibold'
                  : 'bg-[#1A1C1F] text-[#B5B9BF] border-[#363A40] hover:border-[#6B7078]'
              }`}
            >
              Bypass
            </button>
            <button
              type="button"
              onClick={() => onChangeParams({ deltaListen: !params.deltaListen })}
              className={`py-1.5 px-2 text-[11px] font-mono border rounded-[2px] whitespace-nowrap transition-colors ${
                params.deltaListen
                  ? 'bg-[#D9531E] text-[#FFFFFF] border-[#B84314] font-semibold'
                  : 'bg-[#1A1C1F] text-[#B5B9BF] border-[#363A40] hover:border-[#6B7078]'
              }`}
            >
              Delta
            </button>
            <button
              type="button"
              onClick={() => onChangeParams({ levelMatch: !params.levelMatch })}
              title="Automatic RMS level matching between dry and processed output"
              className={`py-1.5 px-2 text-[11px] font-mono border rounded-[2px] whitespace-nowrap transition-colors ${
                params.levelMatch
                  ? 'bg-[#38BDF8] text-[#141618] border-[#0284C7] font-semibold'
                  : 'bg-[#1A1C1F] text-[#B5B9BF] border-[#363A40] hover:border-[#6B7078]'
              }`}
            >
              Lvl Match
            </button>
          </div>

          {/* A / B State Comparison Slots */}
          <div className="flex items-center justify-between gap-2 bg-[#1A1C1F] border border-[#32363C] rounded-[2px] p-1">
            <div className="flex items-center gap-1 flex-1">
              <button
                type="button"
                onClick={() => onSelectSlot('A')}
                className={`flex-1 py-1 text-[11px] font-mono rounded-[1px] transition-colors ${
                  activeSlot === 'A'
                    ? 'bg-[#34383F] text-[#F2F1ED] font-semibold'
                    : 'text-[#8A8F98] hover:text-[#F2F1ED]'
                }`}
              >
                Slot A
              </button>
              <button
                type="button"
                onClick={() => onSelectSlot('B')}
                className={`flex-1 py-1 text-[11px] font-mono rounded-[1px] transition-colors ${
                  activeSlot === 'B'
                    ? 'bg-[#34383F] text-[#F2F1ED] font-semibold'
                    : 'text-[#8A8F98] hover:text-[#F2F1ED]'
                }`}
              >
                Slot B
              </button>
            </div>
            <button
              type="button"
              onClick={onCopySlot}
              className="px-2 py-1 text-[10px] font-mono text-[#9EA2A8] hover:text-[#F2F1ED] border-l border-[#32363C] whitespace-nowrap"
            >
              Copy {activeSlot}→{activeSlot === 'A' ? 'B' : 'A'}
            </button>
          </div>

          {/* Mix & Output Gain */}
          <ParameterSlider
            label="Wet / Dry Mix"
            value={params.mix}
            min={0}
            max={100}
            unit="%"
            defaultValue={DEFAULT_PARAMETERS.mix}
            onChange={(v) => onChangeParams({ mix: v })}
          />
          <ParameterSlider
            label="Output Trim"
            value={params.outputGainDb}
            min={-18}
            max={6}
            step={0.5}
            decimals={1}
            unit=" dB"
            defaultValue={DEFAULT_PARAMETERS.outputGainDb}
            onChange={(v) => onChangeParams({ outputGainDb: v })}
          />

          {/* Input / Output Real-Time RMS Meters */}
          <div className="flex flex-col gap-1.5 pt-1 border-t border-[#32363C]">
            <div className="flex items-center gap-2">
              <span className="w-7 text-[10px] font-mono text-[#8A8F98]">IN</span>
              <div className="flex-1 h-[6px] bg-[#15171A] border border-[#2F3338] overflow-hidden">
                <div
                  className="h-full bg-[#9EA2A8]"
                  style={{ width: `${meterPct(meters.inDb)}%` }}
                />
              </div>
              <span className="w-12 text-right font-mono tabular-nums text-[10px] text-[#B5B9BF]">
                {meters.inDb > -90 ? `${meters.inDb.toFixed(1)}` : '-∞'}
              </span>
            </div>
            <div className="flex items-center gap-2">
              <span className="w-7 text-[10px] font-mono text-[#8A8F98]">OUT</span>
              <div className="flex-1 h-[6px] bg-[#15171A] border border-[#2F3338] overflow-hidden">
                <div
                  className="h-full bg-[#D9531E]"
                  style={{ width: `${meterPct(meters.outDb)}%` }}
                />
              </div>
              <span className="w-12 text-right font-mono tabular-nums text-[10px] text-[#F2F1ED]">
                {meters.outDb > -90 ? `${meters.outDb.toFixed(1)}` : '-∞'}
              </span>
            </div>
            {params.levelMatch && (
              <div className="flex items-center justify-between text-[10px] font-mono text-[#38BDF8]">
                <span>RMS Level Match Gain</span>
                <span className="tabular-nums">
                  {meters.lmDb >= 0 ? '+' : ''}
                  {meters.lmDb.toFixed(2)} dB
                </span>
              </div>
            )}
          </div>
        </div>
      </section>

      {/* MODULE 3: ADVANCED DSP CONFIGURATION */}
      <section className="bg-[#242629] border border-[#191B1E] rounded-[2px] text-[#F2F1ED]">
        <button
          type="button"
          onClick={() => setAdvancedOpen((v) => !v)}
          className="w-full flex items-center justify-between px-3.5 py-2 border-b border-[#32363C] text-left hover:bg-[#2A2D31] transition-colors"
        >
          <span className="text-[11px] font-semibold tracking-[0.06em] text-[#F2F1ED]">
            Advanced STFT & EAC
          </span>
          {advancedOpen ? (
            <ChevronDown className="w-3.5 h-3.5 text-[#9EA2A8]" />
          ) : (
            <ChevronRight className="w-3.5 h-3.5 text-[#9EA2A8]" />
          )}
        </button>

        {advancedOpen && (
          <div className="p-3.5 flex flex-col gap-3">
            {/* FFT Size */}
            <div className="flex flex-col gap-1">
              <div className="flex items-center justify-between gap-2">
                <span className="text-[10.5px] font-medium text-[#9EA2A8]">
                  FFT Size (Hop N/4)
                </span>
                {isTransportActive && (
                  <span className="text-[9.5px] font-mono text-[#EAB308]">
                    Stop to change
                  </span>
                )}
              </div>
              <div className="grid grid-cols-3 gap-1 bg-[#1A1C1F] p-0.5 border border-[#32363C] rounded-[2px]">
                {([1024, 2048, 4096] as SupportedFFTSize[]).map((sz) => (
                  <button
                    key={sz}
                    type="button"
                    disabled={isTransportActive}
                    title={
                      isTransportActive
                        ? 'Stop playback or microphone input before changing FFT size'
                        : `Set STFT size to ${sz} samples`
                    }
                    onClick={() => onChangeParams({ fftSize: sz })}
                    className={`py-1 text-[11px] font-mono tabular-nums rounded-[1px] transition-colors ${
                      params.fftSize === sz
                        ? 'bg-[#D9531E] text-[#FFFFFF] font-semibold'
                        : 'text-[#9EA2A8] hover:text-[#F2F1ED]'
                    } ${isTransportActive ? 'opacity-50 cursor-not-allowed' : ''}`}
                  >
                    {sz}
                  </button>
                ))}
              </div>
            </div>

            {/* Window & Roughness Metric */}
            <div className="grid grid-cols-2 gap-2">
              <div className="flex flex-col gap-1">
                <span className="text-[10.5px] font-medium text-[#9EA2A8]">Window</span>
                <div className="grid grid-cols-2 gap-0.5 bg-[#1A1C1F] p-0.5 border border-[#32363C] rounded-[2px]">
                  <button
                    type="button"
                    disabled={isTransportActive}
                    title={
                      isTransportActive
                        ? 'Stop transport before changing analysis window'
                        : 'Use Kaiser-Bessel window'
                    }
                    onClick={() => onChangeParams({ windowType: 'kaiser' })}
                    className={`py-1 text-[10px] font-mono rounded-[1px] ${
                      params.windowType === 'kaiser'
                        ? 'bg-[#34383F] text-[#F2F1ED] font-semibold'
                        : 'text-[#8A8F98]'
                    } ${isTransportActive ? 'opacity-50 cursor-not-allowed' : ''}`}
                  >
                    Kaiser
                  </button>
                  <button
                    type="button"
                    disabled={isTransportActive}
                    title={
                      isTransportActive
                        ? 'Stop transport before changing analysis window'
                        : 'Use Hann window'
                    }
                    onClick={() => onChangeParams({ windowType: 'hann' })}
                    className={`py-1 text-[10px] font-mono rounded-[1px] ${
                      params.windowType === 'hann'
                        ? 'bg-[#34383F] text-[#F2F1ED] font-semibold'
                        : 'text-[#8A8F98]'
                    } ${isTransportActive ? 'opacity-50 cursor-not-allowed' : ''}`}
                  >
                    Hann
                  </button>
                </div>
              </div>

              <div className="flex flex-col gap-1">
                <span className="text-[10.5px] font-medium text-[#9EA2A8]">Roughness Est.</span>
                <div className="grid grid-cols-2 gap-0.5 bg-[#1A1C1F] p-0.5 border border-[#32363C] rounded-[2px]">
                  <button
                    type="button"
                    onClick={() => onChangeParams({ roughnessMetric: 'shf' })}
                    className={`py-1 text-[10px] font-mono rounded-[1px] ${
                      params.roughnessMetric === 'shf'
                        ? 'bg-[#34383F] text-[#F2F1ED] font-semibold'
                        : 'text-[#8A8F98]'
                    }`}
                  >
                    SHF
                  </button>
                  <button
                    type="button"
                    onClick={() => onChangeParams({ roughnessMetric: 'energy' })}
                    className={`py-1 text-[10px] font-mono rounded-[1px] ${
                      params.roughnessMetric === 'energy'
                        ? 'bg-[#34383F] text-[#F2F1ED] font-semibold'
                        : 'text-[#8A8F98]'
                    }`}
                  >
                    Energy
                  </button>
                </div>
              </div>
            </div>

            {/* Experimental DSP Backends (M2.1 Section 15) */}
            <div className="flex flex-col gap-2 pt-1 border-t border-[#32363C]">
              <div className="flex items-center justify-between gap-2">
                <span className="text-[10.5px] font-medium text-[#9EA2A8]">
                  DSP Analysis Backends
                </span>
                <button
                  type="button"
                  disabled={isTransportActive}
                  onClick={() =>
                    onChangeParams({
                      pitchBackend: DEFAULT_PARAMETERS.pitchBackend,
                      noiseFloorBackend: DEFAULT_PARAMETERS.noiseFloorBackend,
                    })
                  }
                  title={
                    isTransportActive
                      ? 'Stop transport to reset DSP backends'
                      : 'Reset Pitch and Noise Floor backends to defaults'
                  }
                  className={`text-[9.5px] font-mono text-[#9EA2A8] hover:text-[#F2F1ED] transition-colors ${
                    isTransportActive ? 'opacity-40 cursor-not-allowed' : ''
                  }`}
                >
                  Reset Backends
                </button>
              </div>
              <div className="grid grid-cols-2 gap-2">
                <div className="flex flex-col gap-1">
                  <span className="text-[10px] font-mono text-[#8A8F98]">Pitch (YIN)</span>
                  <div className="grid grid-cols-2 gap-0.5 bg-[#1A1C1F] p-0.5 border border-[#32363C] rounded-[2px]">
                    <button
                      type="button"
                      disabled={isTransportActive}
                      onClick={() => onChangeParams({ pitchBackend: 'reference' })}
                      className={`py-1 text-[10px] font-mono rounded-[1px] ${
                        params.pitchBackend === 'reference'
                          ? 'bg-[#34383F] text-[#F2F1ED] font-semibold'
                          : 'text-[#8A8F98]'
                      } ${isTransportActive ? 'opacity-50 cursor-not-allowed' : ''}`}
                    >
                      Ref
                    </button>
                    <button
                      type="button"
                      disabled={isTransportActive}
                      onClick={() => onChangeParams({ pitchBackend: 'optimized' })}
                      className={`py-1 text-[10px] font-mono rounded-[1px] ${
                        params.pitchBackend === 'optimized'
                          ? 'bg-[#D9531E] text-[#FFFFFF] font-semibold'
                          : 'text-[#8A8F98]'
                      } ${isTransportActive ? 'opacity-50 cursor-not-allowed' : ''}`}
                    >
                      Opt
                    </button>
                  </div>
                </div>
                <div className="flex flex-col gap-1">
                  <span className="text-[10px] font-mono text-[#8A8F98]">Noise Floor</span>
                  <div className="grid grid-cols-2 gap-0.5 bg-[#1A1C1F] p-0.5 border border-[#32363C] rounded-[2px]">
                    <button
                      type="button"
                      disabled={isTransportActive}
                      onClick={() => onChangeParams({ noiseFloorBackend: 'reference' })}
                      className={`py-1 text-[10px] font-mono rounded-[1px] ${
                        params.noiseFloorBackend === 'reference'
                          ? 'bg-[#34383F] text-[#F2F1ED] font-semibold'
                          : 'text-[#8A8F98]'
                      } ${isTransportActive ? 'opacity-50 cursor-not-allowed' : ''}`}
                    >
                      Ref
                    </button>
                    <button
                      type="button"
                      disabled={isTransportActive}
                      onClick={() => onChangeParams({ noiseFloorBackend: 'optimized' })}
                      className={`py-1 text-[10px] font-mono rounded-[1px] ${
                        params.noiseFloorBackend === 'optimized'
                          ? 'bg-[#D9531E] text-[#FFFFFF] font-semibold'
                          : 'text-[#8A8F98]'
                      } ${isTransportActive ? 'opacity-50 cursor-not-allowed' : ''}`}
                    >
                      Opt
                    </button>
                  </div>
                </div>
              </div>
              <div className="flex items-center justify-between text-[9.5px] font-mono text-[#8A8F98]">
                <span>
                  Active: Mode {params.algorithm} · YIN {params.pitchBackend === 'optimized' ? 'FFT' : 'Ref'} · NF{' '}
                  {params.noiseFloorBackend === 'optimized' ? 'Slide' : 'Ref'}
                </span>
              </div>
            </div>

            {/* Worklet Telemetry Mode */}
            <div className="flex flex-col gap-1">
              <span className="text-[10.5px] font-medium text-[#9EA2A8]">
                Worklet Telemetry
              </span>
              <div className="grid grid-cols-3 gap-0.5 bg-[#1A1C1F] p-0.5 border border-[#32363C] rounded-[2px]">
                {(
                  [
                    { id: 'full', label: 'Full' },
                    { id: 'scalar', label: 'Scalar' },
                    { id: 'off', label: 'Off' },
                  ] as Array<{ id: TelemetryMode; label: string }>
                ).map((item) => (
                  <button
                    key={item.id}
                    type="button"
                    onClick={() => onChangeTelemetryMode(item.id)}
                    className={`py-1 text-[10px] font-mono rounded-[1px] transition-colors ${
                      telemetryMode === item.id
                        ? 'bg-[#34383F] text-[#F2F1ED] font-semibold'
                        : 'text-[#8A8F98] hover:text-[#F2F1ED]'
                    }`}
                  >
                    {item.label}
                  </button>
                ))}
              </div>
            </div>

            <ParameterSlider
              label="Harmonic Tolerance"
              value={params.harmonicTolerance}
              min={0}
              max={100}
              unit="%"
              defaultValue={DEFAULT_PARAMETERS.harmonicTolerance}
              onChange={(v) => onChangeParams({ harmonicTolerance: v })}
            />
            <ParameterSlider
              label="EAC Attack"
              value={params.attackMs}
              min={5}
              max={200}
              unit=" ms"
              defaultValue={DEFAULT_PARAMETERS.attackMs}
              onChange={(v) => onChangeParams({ attackMs: v })}
            />
            <ParameterSlider
              label="EAC Release"
              value={params.releaseMs}
              min={20}
              max={500}
              unit=" ms"
              defaultValue={DEFAULT_PARAMETERS.releaseMs}
              onChange={(v) => onChangeParams({ releaseMs: v })}
            />

            {/* Processing Band */}
            <div className="grid grid-cols-2 gap-2.5 pt-1 border-t border-[#32363C]">
              <ParameterSlider
                label="Band Low"
                value={params.bandLowHz}
                min={40}
                max={1200}
                step={10}
                unit=" Hz"
                defaultValue={DEFAULT_PARAMETERS.bandLowHz}
                onChange={(v) => onChangeParams({ bandLowHz: v })}
              />
              <ParameterSlider
                label="Band High"
                value={params.bandHighHz}
                min={1500}
                max={14000}
                step={100}
                unit=" Hz"
                defaultValue={DEFAULT_PARAMETERS.bandHighHz}
                onChange={(v) => onChangeParams({ bandHighHz: v })}
              />
            </div>
          </div>
        )}
      </section>
    </aside>
  );
};
