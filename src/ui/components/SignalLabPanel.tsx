/**
 * SignalLabPanel — Internal deterministic test signal generator & Objective A/B Bench.
 *
 * Allows generating all 12 scientific test signals, tuning synthesis parameters,
 * auditioning them live in the AudioWorklet, and running an offline Mode A vs Mode B
 * quantitative measurement using the exact same VeludoEngine DSP core.
 */

import React, { useState } from 'react';
import { Activity, Play } from 'lucide-react';
import { renderOffline } from '../../audio/OfflineRenderer';
import { FFT } from '../../dsp/core/FFT';
import { createHannWindow } from '../../dsp/core/WindowFunctions';
import { VeludoParameters } from '../../dsp/engine/Parameters';
import { VeludoEngine } from '../../dsp/engine/VeludoEngine';
import {
  generateSignal,
  SIGNAL_PRESET_CATALOG,
  SignalLabConfig,
  SignalPresetType,
  SpectralEnvelopeType,
} from '../../dsp/signals/SignalLabGenerator';
import { ParameterSlider } from './ParameterSlider';

interface SignalLabPanelProps {
  config: SignalLabConfig;
  currentParams: VeludoParameters;
  onChangeConfig: (next: SignalLabConfig) => void;
  onLoadAndPlay: (cfg: SignalLabConfig) => void;
}

interface BenchmarkMetrics {
  mode: 'A' | 'B' | 'C';
  measuredF0Hz: number;
  pitchErrorCents: number;
  harmonicDeltaDb: number;
  subHarmonicAttenDb: number;
  affectedBinsPct: number;
  realtimeFactor: number;
}

function measureBandPowerDb(
  samples: Float32Array,
  sampleRate: number,
  targetFreqs: number[]
): number {
  const fftSize = 4096;
  const start = Math.max(0, Math.floor(samples.length * 0.45));
  if (start + fftSize > samples.length) return -120;

  const fft = new FFT(fftSize);
  const win = createHannWindow(fftSize);
  const frame = new Float64Array(fftSize);
  for (let i = 0; i < fftSize; i++) {
    frame[i] = samples[start + i] * win[i];
  }
  const re = new Float64Array(fft.numBins);
  const im = new Float64Array(fft.numBins);
  fft.forwardReal(frame, re, im);

  const binWidth = sampleRate / fftSize;
  let powerSum = 0;
  for (const f of targetFreqs) {
    if (f <= 40 || f >= sampleRate * 0.45) continue;
    const center = Math.round(f / binWidth);
    for (let k = Math.max(1, center - 2); k <= Math.min(fft.numBins - 2, center + 2); k++) {
      powerSum += re[k] * re[k] + im[k] * im[k];
    }
  }
  return powerSum > 1e-18 ? 10 * Math.log10(powerSum) : -140;
}

function runObjectiveComparison(
  cfg: SignalLabConfig,
  baseParams: VeludoParameters
): { modeA: BenchmarkMetrics; modeB: BenchmarkMetrics; modeC: BenchmarkMetrics; neutralRmsDb: number } {
  const gen = generateSignal({ ...cfg, durationSec: 1.5 });
  const sr = gen.sampleRate;
  const f0 = cfg.f0;

  // Build harmonic & sub-harmonic probe frequencies below 3500 Hz
  const harmFreqs: number[] = [];
  const subFreqs: number[] = [];
  for (let m = 1; m <= 8; m++) {
    if (m * f0 < 3500) harmFreqs.push(m * f0);
    if (
      cfg.type === 'period_tripling' ||
      cfg.type === 'formant_vowel' ||
      cfg.type === 'clean_to_rough_gradual'
    ) {
      if ((m - 2 / 3) * f0 > 60 && (m - 2 / 3) * f0 < 3500) subFreqs.push((m - 2 / 3) * f0);
      if ((m - 1 / 3) * f0 > 60 && (m - 1 / 3) * f0 < 3500) subFreqs.push((m - 1 / 3) * f0);
    } else if (cfg.type === 'isolated_subharmonic') {
      if (m === 1) subFreqs.push(2.5 * f0);
    } else {
      if ((m - 0.5) * f0 > 60 && (m - 0.5) * f0 < 3500) subFreqs.push((m - 0.5) * f0);
    }
  }

  const origHarmDb = measureBandPowerDb(gen.samples, sr, harmFreqs);
  const origSubDb = measureBandPowerDb(gen.samples, sr, subFreqs);

  // Measure neutral reconstruction RMS error (steady interior)
  const neutralRes = renderOffline(
    gen.samples,
    sr,
    { ...baseParams, amount: 0, mix: 100, outputGainDb: 0, bypass: false, deltaListen: false, levelMatch: false },
    512,
    true
  );
  const margin = baseParams.fftSize * 2;
  let errSq = 0;
  let count = 0;
  for (let i = margin; i < gen.samples.length - margin; i++) {
    const d = neutralRes.samples[i] - gen.samples[i];
    errSq += d * d;
    count++;
  }
  const neutralRms = count > 0 ? Math.sqrt(errSq / count) : 0;
  const neutralRmsDb = neutralRms > 1e-12 ? 20 * Math.log10(neutralRms) : -140;

  const evalMode = (mode: 'A' | 'B' | 'C'): BenchmarkMetrics => {
    const testParams: VeludoParameters = {
      ...baseParams,
      algorithm: mode,
      bypass: false,
      deltaListen: false,
      mix: 100,
      outputGainDb: 0,
      levelMatch: false,
    };

    const diagEngine = new VeludoEngine(sr, testParams);
    diagEngine.setParameters(testParams, true);
    const outTmp = new Float32Array(512);
    let f0Accum = 0;
    let f0Count = 0;
    let affAccum = 0;
    let affCount = 0;
    const midStart = Math.floor(gen.samples.length * 0.35);
    const midEnd = Math.floor(gen.samples.length * 0.75);
    const binW = sr / diagEngine.fftSize;
    const kLo = Math.max(1, Math.floor(testParams.bandLowHz / binW));
    const kHi = Math.min(diagEngine.diagnostics.spectralMask.length - 2, Math.ceil(testParams.bandHighHz / binW));
    for (let offset = 0; offset + 512 <= gen.samples.length; offset += 512) {
      diagEngine.processBlock(gen.samples.subarray(offset, offset + 512), outTmp, 512);
      if (offset >= midStart && offset <= midEnd) {
        if (diagEngine.diagnostics.f0 > 0) {
          f0Accum += diagEngine.diagnostics.f0;
          f0Count++;
        }
        let aff = 0;
        let tot = 0;
        const msk = diagEngine.diagnostics.spectralMask;
        for (let k = kLo; k <= kHi; k++) {
          tot++;
          if (msk[k] < 0.98) aff++;
        }
        affAccum += tot > 0 ? (aff / tot) * 100 : 0;
        affCount++;
      }
    }
    const measuredF0Hz = f0Count > 0 ? f0Accum / f0Count : 0;
    const pitchErrorCents =
      measuredF0Hz > 0 && f0 > 0 ? 1200 * Math.log2(measuredF0Hz / f0) : 0;

    const rendered = renderOffline(gen.samples, sr, testParams, 512, true);
    const procHarmDb = measureBandPowerDb(rendered.samples, sr, harmFreqs);
    const procSubDb = measureBandPowerDb(rendered.samples, sr, subFreqs);

    return {
      mode,
      measuredF0Hz,
      pitchErrorCents,
      harmonicDeltaDb: procHarmDb - origHarmDb,
      subHarmonicAttenDb: origSubDb - procSubDb,
      affectedBinsPct: affCount > 0 ? affAccum / affCount : 0,
      realtimeFactor: rendered.realtimeFactor,
    };
  };

  return {
    modeA: evalMode('A'),
    modeB: evalMode('B'),
    modeC: evalMode('C'),
    neutralRmsDb,
  };
}

export const SignalLabPanel: React.FC<SignalLabPanelProps> = ({
  config,
  currentParams,
  onChangeConfig,
  onLoadAndPlay,
}) => {
  const [bench, setBench] = useState<{
    modeA: BenchmarkMetrics;
    modeB: BenchmarkMetrics;
    modeC: BenchmarkMetrics;
    neutralRmsDb: number;
  } | null>(null);

  const selectedInfo = SIGNAL_PRESET_CATALOG.find((p) => p.id === config.type);

  const update = (patch: Partial<SignalLabConfig>) => {
    onChangeConfig({ ...config, ...patch });
  };

  return (
    <div className="grid grid-cols-1 lg:grid-cols-12 gap-4">
      {/* Left: Signal Catalog */}
      <div className="lg:col-span-5 bg-[#FAF9F6] border border-[#D2CFC6] rounded-[2px] flex flex-col">
        <div className="px-4 py-2.5 border-b border-[#D2CFC6] bg-[#EAE8E2] flex items-center justify-between">
          <h2 className="text-[12px] font-semibold text-[#1A1C1E]">
            Test Signal Presets ({SIGNAL_PRESET_CATALOG.length} Reference Cases)
          </h2>
          <span className="font-mono text-[10px] text-[#5B6068]">Deterministic PRNG</span>
        </div>

        <div className="divide-y divide-[#E4E2DB] max-h-[520px] overflow-y-auto">
          {SIGNAL_PRESET_CATALOG.map((preset) => {
            const active = config.type === preset.id;
            return (
              <button
                key={preset.id}
                type="button"
                onClick={() => update({ type: preset.id as SignalPresetType })}
                className={`w-full text-left px-4 py-2.5 transition-colors ${
                  active ? 'bg-[#242629] text-[#F2F1ED]' : 'hover:bg-[#F0EEE8] text-[#1A1C1E]'
                }`}
              >
                <div className="flex items-center justify-between gap-2">
                  <span className="text-[12px] font-semibold">{preset.label}</span>
                  <span
                    className={`font-mono text-[10px] ${
                      active ? 'text-[#D9531E]' : 'text-[#6B7078]'
                    }`}
                  >
                    {preset.expectedVoiced
                      ? preset.hasSubHarmonics
                        ? 'Voiced · Sub-H'
                        : 'Voiced · Clean'
                      : 'Unvoiced'}
                  </span>
                </div>
                <p
                  className={`text-[11px] mt-0.5 leading-snug ${
                    active ? 'text-[#B5B9BF]' : 'text-[#5B6068]'
                  }`}
                >
                  {preset.description}
                </p>
              </button>
            );
          })}
        </div>
      </div>

      {/* Right: Signal Synthesis Controls & Objective Measurement Bench */}
      <div className="lg:col-span-7 flex flex-col gap-4">
        <div className="bg-[#FAF9F6] border border-[#D2CFC6] rounded-[2px]">
          <div className="px-4 py-2.5 border-b border-[#D2CFC6] bg-[#EAE8E2] flex items-center justify-between">
            <h2 className="text-[12px] font-semibold text-[#1A1C1E]">
              Synthesis Parameters — {selectedInfo?.label}
            </h2>
            <span className="font-mono text-[10px] text-[#5B6068]">
              {config.durationSec.toFixed(1)}s · {(config.sampleRate / 1000).toFixed(1)} kHz
            </span>
          </div>

          <div className="p-4 grid grid-cols-1 sm:grid-cols-2 gap-x-6 gap-y-4">
            <ParameterSlider
              variant="light"
              label="Fundamental F0"
              value={config.f0}
              min={50}
              max={2000}
              step={1}
              unit=" Hz"
              defaultValue={220}
              onChange={(v) => update({ f0: v })}
            />
            <ParameterSlider
              variant="light"
              label="Sub-Harmonic / Mod Level"
              value={Math.round(config.subHarmonicLevel * 100)}
              min={0}
              max={100}
              unit="%"
              defaultValue={45}
              onChange={(v) => update({ subHarmonicLevel: v / 100 })}
            />
            <ParameterSlider
              variant="light"
              label="Breath / Noise Amount"
              value={Math.round(config.noiseAmount * 100)}
              min={0}
              max={100}
              unit="%"
              defaultValue={8}
              onChange={(v) => update({ noiseAmount: v / 100 })}
            />
            <ParameterSlider
              variant="light"
              label="Vibrato Depth"
              value={config.vibratoDepthCents}
              min={0}
              max={150}
              unit=" cents"
              defaultValue={35}
              onChange={(v) => update({ vibratoDepthCents: v })}
            />
            <ParameterSlider
              variant="light"
              label="Vibrato Rate"
              value={config.vibratoRateHz}
              min={1}
              max={10}
              step={0.1}
              decimals={1}
              unit=" Hz"
              defaultValue={5.4}
              onChange={(v) => update({ vibratoRateHz: v })}
            />

            <div className="flex flex-col gap-1">
              <span className="text-[11px] font-medium text-[#4B4F55]">Spectral Envelope</span>
              <div className="grid grid-cols-5 gap-1">
                {(
                  [
                    ['formant_a', '/a/'],
                    ['formant_e', '/e/'],
                    ['formant_i', '/i/'],
                    ['vocal_slope', 'Slope'],
                    ['flat', 'Flat'],
                  ] as Array<[SpectralEnvelopeType, string]>
                ).map(([env, lbl]) => (
                  <button
                    key={env}
                    type="button"
                    onClick={() => update({ spectralEnvelope: env })}
                    className={`py-1 text-[10.5px] font-mono border rounded-[2px] transition-colors ${
                      config.spectralEnvelope === env
                        ? 'bg-[#242629] text-[#F2F1ED] border-[#242629]'
                        : 'bg-[#F3F2EE] text-[#4B4F55] border-[#C9C6BC] hover:border-[#242629]'
                    }`}
                  >
                    {lbl}
                  </button>
                ))}
              </div>
            </div>
          </div>

          <div className="px-4 py-3 border-t border-[#E4E2DB] bg-[#F3F2EE] flex flex-wrap items-center justify-between gap-3">
            <button
              type="button"
              onClick={() => onLoadAndPlay(config)}
              className="inline-flex items-center gap-2 px-4 py-2 text-[11.5px] font-semibold bg-[#D9531E] text-[#FFFFFF] border border-[#B84314] rounded-[2px] hover:bg-[#C34918] transition-colors whitespace-nowrap"
            >
              <Play className="w-3.5 h-3.5" />
              Generate & Audition in Workbench
            </button>

            <button
              type="button"
              onClick={() => setBench(runObjectiveComparison(config, currentParams))}
              className="inline-flex items-center gap-2 px-3.5 py-2 text-[11.5px] font-semibold bg-[#242629] text-[#F2F1ED] border border-[#191B1E] rounded-[2px] hover:bg-[#32353A] transition-colors whitespace-nowrap"
            >
              <Activity className="w-3.5 h-3.5" />
              Run Offline A vs B vs C Bench
            </button>
          </div>
        </div>

        {/* Objective Measurement Bench Output */}
        <div className="bg-[#242629] border border-[#191B1E] rounded-[2px] text-[#F2F1ED]">
          <div className="px-4 py-2 border-b border-[#32363C] flex items-center justify-between">
            <h3 className="text-[11px] font-semibold tracking-[0.04em]">
              Objective Offline DSP Verification (Current Parameters)
            </h3>
            <span className="font-mono text-[10px] text-[#9EA2A8]">
              Amount {currentParams.amount}% · Adaptive {currentParams.adaptive}% · FFT{' '}
              {currentParams.fftSize}
            </span>
          </div>

          {!bench ? (
            <div className="p-4 text-[11.5px] text-[#9EA2A8]">
              Click <span className="text-[#F2F1ED] font-medium">Run Offline A vs B vs C Bench</span>{' '}
              to compare pitch accuracy, primary harmonic alteration (dB), sub-harmonic attenuation
              (dB), affected spectral bins (%), and throughput across Modes A, B, and C.
            </div>
          ) : (
            <div className="p-4 flex flex-col gap-3">
              <div className="overflow-x-auto">
                <table className="w-full text-left font-mono tabular-nums text-[11px] border-collapse">
                  <thead>
                    <tr className="border-b border-[#34383F] text-[#9EA2A8]">
                      <th className="py-1.5 pr-3 font-medium">Metric</th>
                      <th className="py-1.5 px-2 font-medium">Mode A (Ref)</th>
                      <th className="py-1.5 px-2 font-medium">Mode B (Mask)</th>
                      <th className="py-1.5 px-2 font-medium text-[#22C55E]">Mode C (Sel)</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-[#2E3238]">
                    <tr>
                      <td className="py-1.5 pr-3 text-[#B5B9BF]">Measured F0 / Error</td>
                      <td className="py-1.5 px-2">
                        {bench.modeA.measuredF0Hz > 0
                          ? `${bench.modeA.measuredF0Hz.toFixed(1)} Hz (${bench.modeA.pitchErrorCents >= 0 ? '+' : ''}${bench.modeA.pitchErrorCents.toFixed(1)}c)`
                          : 'Unvoiced'}
                      </td>
                      <td className="py-1.5 px-2">
                        {bench.modeB.measuredF0Hz > 0
                          ? `${bench.modeB.measuredF0Hz.toFixed(1)} Hz (${bench.modeB.pitchErrorCents >= 0 ? '+' : ''}${bench.modeB.pitchErrorCents.toFixed(1)}c)`
                          : 'Unvoiced'}
                      </td>
                      <td className="py-1.5 px-2">
                        {bench.modeC.measuredF0Hz > 0
                          ? `${bench.modeC.measuredF0Hz.toFixed(1)} Hz (${bench.modeC.pitchErrorCents >= 0 ? '+' : ''}${bench.modeC.pitchErrorCents.toFixed(1)}c)`
                          : 'Unvoiced'}
                      </td>
                    </tr>
                    <tr>
                      <td className="py-1.5 pr-3 text-[#B5B9BF]">Sub-Harmonic Attenuation</td>
                      <td className="py-1.5 px-2 text-[#D9531E] font-semibold">
                        {bench.modeA.subHarmonicAttenDb.toFixed(2)} dB
                      </td>
                      <td className="py-1.5 px-2 text-[#38BDF8] font-semibold">
                        {bench.modeB.subHarmonicAttenDb.toFixed(2)} dB
                      </td>
                      <td className="py-1.5 px-2 text-[#22C55E] font-semibold">
                        {bench.modeC.subHarmonicAttenDb.toFixed(2)} dB
                      </td>
                    </tr>
                    <tr>
                      <td className="py-1.5 pr-3 text-[#B5B9BF]">Primary Harmonic Delta</td>
                      <td className="py-1.5 px-2">
                        {bench.modeA.harmonicDeltaDb >= 0 ? '+' : ''}
                        {bench.modeA.harmonicDeltaDb.toFixed(2)} dB
                      </td>
                      <td className="py-1.5 px-2">
                        {bench.modeB.harmonicDeltaDb >= 0 ? '+' : ''}
                        {bench.modeB.harmonicDeltaDb.toFixed(2)} dB
                      </td>
                      <td className="py-1.5 px-2">
                        {bench.modeC.harmonicDeltaDb >= 0 ? '+' : ''}
                        {bench.modeC.harmonicDeltaDb.toFixed(2)} dB
                      </td>
                    </tr>
                    <tr>
                      <td className="py-1.5 pr-3 text-[#B5B9BF]">Affected Bins (G &lt; 0.98)</td>
                      <td className="py-1.5 px-2">{bench.modeA.affectedBinsPct.toFixed(1)}%</td>
                      <td className="py-1.5 px-2">{bench.modeB.affectedBinsPct.toFixed(1)}%</td>
                      <td className="py-1.5 px-2 text-[#22C55E]">
                        {bench.modeC.affectedBinsPct.toFixed(1)}%
                      </td>
                    </tr>
                    <tr>
                      <td className="py-1.5 pr-3 text-[#B5B9BF]">Throughput Speed</td>
                      <td className="py-1.5 px-2">{bench.modeA.realtimeFactor.toFixed(1)}× RT</td>
                      <td className="py-1.5 px-2">{bench.modeB.realtimeFactor.toFixed(1)}× RT</td>
                      <td className="py-1.5 px-2">{bench.modeC.realtimeFactor.toFixed(1)}× RT</td>
                    </tr>
                  </tbody>
                </table>
              </div>
              <div className="flex items-center justify-between text-[10.5px] font-mono text-[#9EA2A8] pt-1 border-t border-[#32363C]">
                <span>Neutral STFT Reconstruction RMS Error (Amount = 0%)</span>
                <span className="text-[#22C55E] tabular-nums">
                  {bench.neutralRmsDb.toFixed(2)} dBFS (Target &lt; -100 dBFS)
                </span>
              </div>
            </div>
          )}
        </div>
      </div>
    </div>
  );
};
