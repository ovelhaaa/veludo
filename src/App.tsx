/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 */

import { useCallback, useEffect, useRef, useState } from 'react';
import { Download } from 'lucide-react';
import { AudioEngine, AudioTransportState } from './audio/AudioEngine';
import { WavBitDepth } from './audio/WavExporter';
import {
  DEFAULT_PARAMETERS,
  sanitizeParameters,
  VeludoParameters,
} from './dsp/engine/Parameters';
import {
  DEFAULT_SIGNAL_LAB_CONFIG,
  generateSignal,
  SIGNAL_PRESET_CATALOG,
  SignalLabConfig,
} from './dsp/signals/SignalLabGenerator';
import { BlindListeningLab } from './ui/components/BlindListeningLab';
import { ControlRack } from './ui/components/ControlRack';
import { DiagnosticsBar } from './ui/components/DiagnosticsBar';
import { SignalLabPanel } from './ui/components/SignalLabPanel';
import { TransportBar } from './ui/components/TransportBar';
import { ExpressionTimeline } from './ui/visualizations/ExpressionTimeline';
import { PitchTimeline } from './ui/visualizations/PitchTimeline';
import { SpectrogramView } from './ui/visualizations/SpectrogramView';
import { SpectrumAnalyzer } from './ui/visualizations/SpectrumAnalyzer';

type WorkspaceView = 'workbench' | 'signal_lab' | 'blind_lab';

export default function App() {
  const engineRef = useRef<AudioEngine | null>(null);
  if (!engineRef.current) {
    engineRef.current = new AudioEngine();
  }
  const audioEngine = engineRef.current;

  const [view, setView] = useState<WorkspaceView>('workbench');
  const [params, setParams] = useState<VeludoParameters>(() => ({ ...DEFAULT_PARAMETERS }));
  const [activeSlot, setActiveSlot] = useState<'A' | 'B'>('A');
  const [slotStore, setSlotStore] = useState<{ A: VeludoParameters; B: VeludoParameters }>(() => ({
    A: { ...DEFAULT_PARAMETERS, algorithm: 'B' },
    B: { ...DEFAULT_PARAMETERS, algorithm: 'A' },
  }));

  const [signalConfig, setSignalConfig] = useState<SignalLabConfig>(() => ({
    ...DEFAULT_SIGNAL_LAB_CONFIG,
  }));
  const [exportBitDepth, setExportBitDepth] = useState<WavBitDepth>(24);
  const [exportNotice, setExportNotice] = useState<string | null>(null);

  const [transport, setTransport] = useState<AudioTransportState>(() =>
    audioEngine.getTransportState()
  );

  // Subscribe to transport updates & preload default Signal Lab period-tripling test signal
  useEffect(() => {
    const unsub = audioEngine.subscribeTransport(setTransport);

    const initial = generateSignal(DEFAULT_SIGNAL_LAB_CONFIG);
    audioEngine.loadMonoSamples(
      initial.samples,
      initial.sampleRate,
      'Signal Lab — Period Tripling (f0/3)',
      'signal'
    );

    return () => {
      unsub();
    };
  }, [audioEngine]);

  const handleChangeParams = useCallback(
    (partial: Partial<VeludoParameters>) => {
      setParams((prev) => {
        const next = sanitizeParameters(partial, prev);
        audioEngine.setParameters(next);
        setSlotStore((slots) => ({ ...slots, [activeSlot]: next }));
        return next;
      });
    },
    [audioEngine, activeSlot]
  );

  const handleSelectSlot = useCallback(
    (slot: 'A' | 'B') => {
      if (slot === activeSlot) return;
      setActiveSlot(slot);
      const target = slotStore[slot];
      setParams(target);
      audioEngine.setParameters(target);
    },
    [activeSlot, slotStore, audioEngine]
  );

  const handleCopySlot = useCallback(() => {
    const dest = activeSlot === 'A' ? 'B' : 'A';
    setSlotStore((slots) => ({ ...slots, [dest]: { ...params } }));
  }, [activeSlot, params]);

  const handleReset = useCallback(() => {
    const fresh = { ...DEFAULT_PARAMETERS };
    setParams(fresh);
    setSlotStore((slots) => ({ ...slots, [activeSlot]: fresh }));
    audioEngine.setParameters(fresh);
  }, [audioEngine, activeSlot]);

  const handleLoadSignalAndPlay = useCallback(
    async (cfg: SignalLabConfig) => {
      const sr = audioEngine.getSampleRate();
      const effectiveCfg = { ...cfg, sampleRate: sr };
      setSignalConfig(effectiveCfg);
      const generated = generateSignal(effectiveCfg);
      const presetInfo = SIGNAL_PRESET_CATALOG.find((p) => p.id === cfg.type);
      const label = `Signal Lab — ${presetInfo?.label ?? cfg.type} (${cfg.f0} Hz)`;
      await audioEngine.loadMonoSamples(generated.samples, sr, label, 'signal');
      audioEngine.clearVisualHistory();
      setView('workbench');
      await audioEngine.play();
    },
    [audioEngine]
  );

  const handleFileLoaded = useCallback(
    async (file: File) => {
      await audioEngine.loadAudioFile(file);
      setView('workbench');
    },
    [audioEngine]
  );

  const handleExportWav = useCallback(() => {
    const res = audioEngine.exportProcessedWav(exportBitDepth);
    if (!res) {
      setExportNotice('Load an audio file or Signal Lab source before exporting.');
      window.setTimeout(() => setExportNotice(null), 3500);
      return;
    }
    setExportNotice(
      `Exported ${exportBitDepth}-bit WAV (${res.elapsedMs.toFixed(0)} ms · ${res.realtimeFactor.toFixed(1)}× RT)`
    );
    window.setTimeout(() => setExportNotice(null), 4000);
  }, [audioEngine, exportBitDepth]);

  return (
    <div className="min-h-screen flex flex-col bg-[#F3F2EE] text-[#1A1C1E]">
      {/* Top Instrument Header — Strict 3-Zone Contract */}
      <header className="h-[52px] px-4 lg:px-6 bg-[#F3F2EE] border-b border-[#D2CFC6] flex items-center justify-between gap-8">
        {/* Zone 1: Single-element Brand Wordmark */}
        <div className="text-[16px] font-bold tracking-[0.14em] text-[#1A1C1E] whitespace-nowrap shrink-0">
          VELUDO
        </div>

        {/* Zone 2: Clean Single-Line Navigation */}
        <nav className="flex items-center gap-6 text-[12.5px] font-medium">
          <button
            type="button"
            onClick={() => setView('workbench')}
            className={`py-1 border-b-2 transition-colors whitespace-nowrap shrink-0 ${
              view === 'workbench'
                ? 'border-[#D9531E] text-[#1A1C1E] font-semibold'
                : 'border-transparent text-[#5B6068] hover:text-[#1A1C1E]'
            }`}
          >
            DSP Workbench
          </button>
          <button
            type="button"
            onClick={() => setView('signal_lab')}
            className={`py-1 border-b-2 transition-colors whitespace-nowrap shrink-0 ${
              view === 'signal_lab'
                ? 'border-[#D9531E] text-[#1A1C1E] font-semibold'
                : 'border-transparent text-[#5B6068] hover:text-[#1A1C1E]'
            }`}
          >
            Signal Lab
          </button>
          <button
            type="button"
            onClick={() => setView('blind_lab')}
            className={`py-1 border-b-2 transition-colors whitespace-nowrap shrink-0 ${
              view === 'blind_lab'
                ? 'border-[#D9531E] text-[#1A1C1E] font-semibold'
                : 'border-transparent text-[#5B6068] hover:text-[#1A1C1E]'
            }`}
          >
            Blind Listening
          </button>
        </nav>

        {/* Zone 3: Primary Action — Offline WAV Export */}
        <div className="flex items-center gap-2 shrink-0">
          <select
            aria-label="WAV bit depth"
            value={exportBitDepth}
            onChange={(e) => setExportBitDepth(Number(e.target.value) as WavBitDepth)}
            className="hidden sm:block bg-[#EAE8E2] border border-[#C9C6BC] rounded-[2px] px-2 py-1.5 text-[11px] font-mono text-[#242629] focus:outline-none focus:border-[#D9531E]"
          >
            <option value={16}>16-bit PCM</option>
            <option value={24}>24-bit PCM</option>
            <option value={32}>32-bit Float</option>
          </select>
          <button
            type="button"
            onClick={handleExportWav}
            className="inline-flex items-center gap-1.5 px-3.5 py-1.5 text-[11.5px] font-semibold bg-[#D9531E] text-[#FFFFFF] border border-[#B84314] rounded-[2px] hover:bg-[#C34918] transition-colors whitespace-nowrap shrink-0"
          >
            <Download className="w-3.5 h-3.5" />
            Export WAV
          </button>
        </div>
      </header>

      {/* Transport & Input Source Strip */}
      <TransportBar
        audioEngine={audioEngine}
        transport={transport}
        onOpenSignalLab={() => setView('signal_lab')}
        onFileLoaded={handleFileLoaded}
      />

      {exportNotice && (
        <div className="px-4 lg:px-6 py-1.5 bg-[#242629] text-[#F2F1ED] text-[11px] font-mono border-b border-[#191B1E]">
          {exportNotice}
        </div>
      )}

      {/* Main Workspace Container */}
      <main className="flex-1 p-4 lg:p-5 max-w-[1600px] w-full mx-auto">
        {view === 'workbench' ? (
          <div className="flex flex-col lg:flex-row items-start gap-4">
            {/* Left Hardware Control Rack */}
            <ControlRack
              audioEngine={audioEngine}
              params={params}
              activeSlot={activeSlot}
              isTransportActive={transport.isTransportActive}
              telemetryMode={transport.telemetryMode}
              onChangeParams={handleChangeParams}
              onChangeTelemetryMode={(mode) => audioEngine.setTelemetryMode(mode)}
              onSelectSlot={handleSelectSlot}
              onCopySlot={handleCopySlot}
              onReset={handleReset}
            />

            {/* Right Scientific Visualization Stage */}
            <div className="flex-1 min-w-0 w-full flex flex-col gap-3">
              {/* Real-Time DSP Diagnostics Readout Strip */}
              <DiagnosticsBar audioEngine={audioEngine} algorithm={params.algorithm} />

              {/* Dominant Visual Anchor: Spectrum Analyzer */}
              <SpectrumAnalyzer
                audioEngine={audioEngine}
                bandLowHz={params.bandLowHz}
                bandHighHz={params.bandHighHz}
                algorithm={params.algorithm}
              />

              {/* Scrolling Time-Frequency Spectrogram */}
              <SpectrogramView audioEngine={audioEngine} />

              {/* Dual Time-Series: Pitch Timeline & Expression Timeline */}
              <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
                <PitchTimeline audioEngine={audioEngine} />
                <ExpressionTimeline audioEngine={audioEngine} />
              </div>
            </div>
          </div>
        ) : view === 'signal_lab' ? (
          <SignalLabPanel
            config={signalConfig}
            currentParams={params}
            onChangeConfig={setSignalConfig}
            onLoadAndPlay={handleLoadSignalAndPlay}
          />
        ) : (
          <BlindListeningLab
            audioEngine={audioEngine}
            currentParams={params}
            sourceLabel={transport.sourceLabel}
            onFileLoaded={handleFileLoaded}
          />
        )}
      </main>

      {/* Quiet Laboratory Footer */}
      <footer className="px-4 lg:px-6 py-2.5 border-t border-[#D2CFC6] bg-[#EAE8E2] text-[10.5px] text-[#5B6068] flex flex-wrap items-center justify-between gap-2">
        <span>
          VELUDO M2.2 — Spectral Vocal Expression Lab · Local Web Audio DSP (Zero External APIs)
        </span>
        <span className="font-mono">
          Ref: Fabig &amp; Janer (DAFx-04) · Loscos &amp; Bonada (DAFx-04) · Experimental musical DSP
        </span>
      </footer>
    </div>
  );
}
