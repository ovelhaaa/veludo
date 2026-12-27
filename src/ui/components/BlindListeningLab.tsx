/**
 * BlindListeningLab — Experimental Blind A/B/C Listening Evaluation Interface (M2.2 Section 21).
 *
 * Renders latency-aligned Original, Mode A, Mode B, and Mode C audio offline using the exact
 * VeludoEngine DSP core, randomly assigns A/B/C to hidden slots X/Y/Z, provides seamless
 * switching with Level Match, Delta Listen, and repeat loop, records explicit human ratings
 * (zero fabricated scores), reveals mappings post-submission, and exports trials to local JSON.
 */

import React, { useCallback, useEffect, useRef, useState } from 'react';
import { Download, Eye, Play, RefreshCw, Repeat, Square, Upload } from 'lucide-react';
import { AudioEngine } from '../../audio/AudioEngine';
import { renderOffline } from '../../audio/OfflineRenderer';
import { SweetnessAlgorithm, VeludoParameters } from '../../dsp/engine/Parameters';

type SlotKey = 'X' | 'Y' | 'Z';
type AuditionTarget = 'original' | SlotKey;

interface SlotRatings {
  naturalness: number;
  roughnessReduction: number;
  vocalIdentity: number;
  vibratoPreservation: number;
  clarity: number;
  artifactsAbsence: number; // 1 = strong artifacts .. 5 = artifact-free
}

interface BlindTrialRecord {
  trialId: string;
  timestampIso: string;
  sourceLabel: string;
  sampleRate: number;
  durationSec: number;
  levelMatch: boolean;
  parameters: VeludoParameters;
  mapping: Record<SlotKey, SweetnessAlgorithm>;
  ratings: Record<SlotKey, SlotRatings>;
  overallPreference: AuditionTarget | 'tie';
  notes: string;
}

const DEFAULT_RATING: SlotRatings = {
  naturalness: 3,
  roughnessReduction: 3,
  vocalIdentity: 3,
  vibratoPreservation: 3,
  clarity: 3,
  artifactsAbsence: 3,
};

const RATING_FIELDS: Array<{ key: keyof SlotRatings; label: string; hint: string }> = [
  { key: 'naturalness', label: 'Naturalness', hint: '1 = synthetic · 5 = natural' },
  { key: 'roughnessReduction', label: 'Roughness Reduction', hint: '1 = none · 5 = strong' },
  { key: 'vocalIdentity', label: 'Vocal Identity', hint: '1 = altered · 5 = intact' },
  { key: 'vibratoPreservation', label: 'Vibrato Preservation', hint: '1 = degraded · 5 = intact' },
  { key: 'clarity', label: 'Clarity / Formants', hint: '1 = dull · 5 = clear' },
  { key: 'artifactsAbsence', label: 'Artifact Freedom', hint: '1 = audible artifacts · 5 = clean' },
];

function shuffleAlgorithms(): Record<SlotKey, SweetnessAlgorithm> {
  const arr: SweetnessAlgorithm[] = ['A', 'B', 'C'];
  for (let i = arr.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1));
    const tmp = arr[i];
    arr[i] = arr[j];
    arr[j] = tmp;
  }
  return { X: arr[0], Y: arr[1], Z: arr[2] };
}

function rmsOf(samples: Float32Array): number {
  let sumSq = 0;
  for (let i = 0; i < samples.length; i++) {
    sumSq += samples[i] * samples[i];
  }
  return Math.sqrt(sumSq / Math.max(1, samples.length));
}

function applyRmsMatch(samples: Float32Array, targetRms: number): Float32Array {
  const cur = rmsOf(samples);
  if (cur <= 1e-6 || targetRms <= 1e-6) return samples;
  const gain = Math.max(0.5, Math.min(2.0, targetRms / cur));
  const out = new Float32Array(samples.length);
  for (let i = 0; i < samples.length; i++) {
    out[i] = samples[i] * gain;
  }
  return out;
}

interface BlindListeningLabProps {
  audioEngine: AudioEngine;
  currentParams: VeludoParameters;
  sourceLabel: string;
  onFileLoaded: (file: File) => Promise<void>;
}

export const BlindListeningLab: React.FC<BlindListeningLabProps> = ({
  audioEngine,
  currentParams,
  sourceLabel,
  onFileLoaded,
}) => {
  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const ctxRef = useRef<AudioContext | null>(null);
  const srcRef = useRef<AudioBufferSourceNode | null>(null);
  const buffersRef = useRef<Record<AuditionTarget, AudioBuffer | null>>({
    original: null,
    X: null,
    Y: null,
    Z: null,
  });
  const deltaBuffersRef = useRef<Record<SlotKey, AudioBuffer | null>>({
    X: null,
    Y: null,
    Z: null,
  });

  const [mapping, setMapping] = useState<Record<SlotKey, SweetnessAlgorithm>>(() =>
    shuffleAlgorithms()
  );
  const [prepared, setPrepared] = useState(false);
  const [preparing, setPreparing] = useState(false);
  const [prepInfo, setPrepInfo] = useState<string>('');
  const [activeTarget, setActiveTarget] = useState<AuditionTarget>('original');
  const [isPlaying, setIsPlaying] = useState(false);
  const [loop, setLoop] = useState(true);
  const [levelMatch, setLevelMatch] = useState(true);
  const [deltaListen, setDeltaListen] = useState(false);
  const [revealed, setRevealed] = useState(false);
  const [hasInteracted, setHasInteracted] = useState(false);
  const [notes, setNotes] = useState('');
  const [overallPref, setOverallPref] = useState<AuditionTarget | 'tie'>('tie');
  const [ratings, setRatings] = useState<Record<SlotKey, SlotRatings>>({
    X: { ...DEFAULT_RATING },
    Y: { ...DEFAULT_RATING },
    Z: { ...DEFAULT_RATING },
  });
  const [trials, setTrials] = useState<BlindTrialRecord[]>(() => {
    try {
      const saved = window.localStorage.getItem('veludo_m22_blind_trials');
      return saved ? (JSON.parse(saved) as BlindTrialRecord[]) : [];
    } catch {
      return [];
    }
  });

  const stopPlayback = useCallback(() => {
    if (srcRef.current) {
      srcRef.current.onended = null;
      try {
        srcRef.current.stop();
        srcRef.current.disconnect();
      } catch {
        // Ignore already stopped
      }
      srcRef.current = null;
    }
    setIsPlaying(false);
  }, []);

  useEffect(() => {
    return () => {
      stopPlayback();
      if (ctxRef.current) {
        ctxRef.current.close().catch(() => {});
        ctxRef.current = null;
      }
    };
  }, [stopPlayback]);

  const startTargetPlayback = useCallback(
    async (target: AuditionTarget, useDelta: boolean, useLoop: boolean) => {
      const ctx = ctxRef.current;
      if (!ctx) return;
      if (ctx.state === 'suspended') {
        await ctx.resume();
      }
      stopPlayback();

      const buf =
        target === 'original'
          ? buffersRef.current.original
          : useDelta
            ? deltaBuffersRef.current[target]
            : buffersRef.current[target];
      if (!buf) return;

      const node = ctx.createBufferSource();
      node.buffer = buf;
      node.loop = useLoop;
      node.connect(ctx.destination);
      node.onended = () => {
        if (srcRef.current === node && !useLoop) {
          srcRef.current = null;
          setIsPlaying(false);
        }
      };
      node.start(0);
      srcRef.current = node;
      setIsPlaying(true);
    },
    [stopPlayback]
  );

  const prepareNewTrial = useCallback(async () => {
    const raw = audioEngine.getSourceSamples();
    if (!raw || raw.length === 0) {
      setPrepInfo('Load an audio file or Signal Lab source first.');
      return;
    }

    stopPlayback();
    audioEngine.stop();
    setPreparing(true);
    setRevealed(false);
    setHasInteracted(false);
    setNotes('');
    setOverallPref('tie');
    setRatings({
      X: { ...DEFAULT_RATING },
      Y: { ...DEFAULT_RATING },
      Z: { ...DEFAULT_RATING },
    });

    const sr = audioEngine.getSampleRate();
    // Cap trial audition snippet to 12 seconds for fast responsive offline rendering
    const maxSamples = Math.min(raw.length, Math.round(sr * 12));
    const snippet = raw.subarray(0, maxSamples);

    const newMap = shuffleAlgorithms();
    setMapping(newMap);

    const dryRms = rmsOf(snippet);
    const renderedByAlgo: Record<SweetnessAlgorithm, Float32Array> = {
      A: renderOffline(
        snippet,
        sr,
        {
          ...currentParams,
          algorithm: 'A',
          bypass: false,
          deltaListen: false,
          levelMatch: false,
          mix: 100,
          outputGainDb: 0,
        },
        512,
        true
      ).samples,
      B: renderOffline(
        snippet,
        sr,
        {
          ...currentParams,
          algorithm: 'B',
          bypass: false,
          deltaListen: false,
          levelMatch: false,
          mix: 100,
          outputGainDb: 0,
        },
        512,
        true
      ).samples,
      C: renderOffline(
        snippet,
        sr,
        {
          ...currentParams,
          algorithm: 'C',
          bypass: false,
          deltaListen: false,
          levelMatch: false,
          mix: 100,
          outputGainDb: 0,
        },
        512,
        true
      ).samples,
    };

    if (!ctxRef.current) {
      const AudioCtx =
        window.AudioContext ||
        (window as unknown as { webkitAudioContext: typeof AudioContext }).webkitAudioContext;
      ctxRef.current = new AudioCtx({ sampleRate: sr });
    }
    const ctx = ctxRef.current;

    const toBuf = (samples: Float32Array): AudioBuffer => {
      const b = ctx.createBuffer(1, samples.length, sr);
      b.getChannelData(0).set(samples);
      return b;
    };

    buffersRef.current.original = toBuf(snippet);
    for (const slot of ['X', 'Y', 'Z'] as SlotKey[]) {
      const algo = newMap[slot];
      const proc = levelMatch
        ? applyRmsMatch(renderedByAlgo[algo], dryRms)
        : renderedByAlgo[algo];
      buffersRef.current[slot] = toBuf(proc);

      const delta = new Float32Array(snippet.length);
      for (let i = 0; i < snippet.length; i++) {
        delta[i] = proc[i] - snippet[i];
      }
      deltaBuffersRef.current[slot] = toBuf(delta);
    }

    setPrepared(true);
    setPreparing(false);
    setActiveTarget('original');
    setPrepInfo(
      `Prepared ${(snippet.length / sr).toFixed(2)}s trial (${sr} Hz) · A/B/C shuffled into X/Y/Z`
    );
  }, [audioEngine, currentParams, levelMatch, stopPlayback]);

  const handleSelectTarget = (target: AuditionTarget) => {
    setActiveTarget(target);
    if (isPlaying) {
      void startTargetPlayback(target, deltaListen, loop);
    }
  };

  const handleToggleDelta = () => {
    const next = !deltaListen;
    setDeltaListen(next);
    if (isPlaying && activeTarget !== 'original') {
      void startTargetPlayback(activeTarget, next, loop);
    }
  };

  const handleToggleLoop = () => {
    const next = !loop;
    setLoop(next);
    if (srcRef.current) {
      srcRef.current.loop = next;
    }
  };

  const updateRating = (slot: SlotKey, field: keyof SlotRatings, value: number) => {
    setHasInteracted(true);
    setRatings((prev) => ({
      ...prev,
      [slot]: { ...prev[slot], [field]: value },
    }));
  };

  const handleRevealAndRecord = () => {
    const raw = audioEngine.getSourceSamples();
    const sr = audioEngine.getSampleRate();
    const record: BlindTrialRecord = {
      trialId: `trial_${Date.now()}`,
      timestampIso: new Date().toISOString(),
      sourceLabel,
      sampleRate: sr,
      durationSec: raw ? Math.min(12, raw.length / sr) : 0,
      levelMatch,
      parameters: { ...currentParams },
      mapping: { ...mapping },
      ratings: {
        X: { ...ratings.X },
        Y: { ...ratings.Y },
        Z: { ...ratings.Z },
      },
      overallPreference: overallPref,
      notes: notes.trim(),
    };

    const nextTrials = [record, ...trials];
    setTrials(nextTrials);
    setRevealed(true);
    try {
      window.localStorage.setItem('veludo_m22_blind_trials', JSON.stringify(nextTrials));
    } catch {
      // Ignore storage quota errors
    }
  };

  const handleExportJson = () => {
    const payload = {
      schema: 'veludo-m22-blind-listening-v1',
      exportedAtIso: new Date().toISOString(),
      note: 'Human listener responses recorded locally; zero synthetic/fabricated ratings.',
      trialCount: trials.length,
      trials,
    };
    const blob = new Blob([JSON.stringify(payload, null, 2)], { type: 'application/json' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `VELUDO_M2_2_BlindListening_${new Date().toISOString().slice(0, 10)}.json`;
    a.click();
    URL.revokeObjectURL(url);
  };

  const algoLabel = (a: SweetnessAlgorithm) =>
    a === 'A' ? 'Mode A (Ref)' : a === 'B' ? 'Mode B (Mask)' : 'Mode C (Selective)';

  return (
    <div className="flex flex-col gap-4">
      {/* Top Setup & Audition Control Strip */}
      <div className="bg-[#242629] border border-[#191B1E] rounded-[2px] text-[#F2F1ED]">
        <div className="px-4 py-2.5 border-b border-[#32363C] flex flex-wrap items-center justify-between gap-2">
          <div>
            <h2 className="text-[12px] font-semibold tracking-[0.04em]">
              Experimental Blind Listening Evaluation (Hidden A / B / C)
            </h2>
            <p className="text-[10.5px] text-[#9EA2A8] mt-0.5">
              Source: <span className="font-mono text-[#F2F1ED]">{sourceLabel}</span> · Algorithms
              are randomly mapped to X, Y, Z and hidden until trial submission.
            </p>
          </div>
          <div className="flex items-center gap-2">
            <input
              ref={fileInputRef}
              type="file"
              accept="audio/*"
              className="hidden"
              onChange={(e) => {
                const file = e.target.files?.[0];
                if (file) {
                  void onFileLoaded(file).then(() => setPrepared(false));
                }
              }}
            />
            <button
              type="button"
              onClick={() => fileInputRef.current?.click()}
              className="inline-flex items-center gap-1.5 px-2.5 py-1.5 text-[11px] font-mono bg-[#1A1C1F] border border-[#363A40] rounded-[2px] text-[#D1D5DB] hover:border-[#6B7078]"
            >
              <Upload className="w-3.5 h-3.5" />
              Load Voice File
            </button>
            <button
              type="button"
              disabled={preparing}
              onClick={() => void prepareNewTrial()}
              className="inline-flex items-center gap-1.5 px-3 py-1.5 text-[11px] font-semibold bg-[#D9531E] border border-[#B84314] rounded-[2px] text-[#FFFFFF] hover:bg-[#C34918]"
            >
              <RefreshCw className={`w-3.5 h-3.5 ${preparing ? 'animate-spin' : ''}`} />
              {prepared ? 'New Shuffled Trial' : 'Prepare Blind Trial'}
            </button>
          </div>
        </div>

        <div className="p-4 flex flex-wrap items-center justify-between gap-4">
          {/* Audition Switcher */}
          <div className="flex flex-wrap items-center gap-2">
            <button
              type="button"
              disabled={!prepared}
              onClick={() =>
                isPlaying
                  ? stopPlayback()
                  : void startTargetPlayback(activeTarget, deltaListen, loop)
              }
              className={`inline-flex items-center gap-1.5 px-3.5 py-2 text-[11.5px] font-semibold rounded-[2px] border transition-colors ${
                !prepared
                  ? 'opacity-40 cursor-not-allowed bg-[#1A1C1F] border-[#32363C] text-[#8A8F98]'
                  : isPlaying
                    ? 'bg-[#EAB308] text-[#141618] border-[#CA8A04]'
                    : 'bg-[#22C55E] text-[#141618] border-[#16A34A]'
              }`}
            >
              {isPlaying ? <Square className="w-3.5 h-3.5" /> : <Play className="w-3.5 h-3.5" />}
              {isPlaying ? 'Stop' : 'Play'}
            </button>

            <div className="flex items-center gap-1 bg-[#1A1C1F] p-1 border border-[#32363C] rounded-[2px]">
              {(['original', 'X', 'Y', 'Z'] as AuditionTarget[]).map((t) => (
                <button
                  key={t}
                  type="button"
                  disabled={!prepared}
                  onClick={() => handleSelectTarget(t)}
                  className={`px-3.5 py-1.5 text-[11.5px] font-mono rounded-[1px] transition-colors ${
                    activeTarget === t
                      ? 'bg-[#D9531E] text-[#FFFFFF] font-semibold'
                      : 'text-[#B5B9BF] hover:text-[#FFFFFF]'
                  } ${!prepared ? 'opacity-40 cursor-not-allowed' : ''}`}
                >
                  {t === 'original'
                    ? 'Original'
                    : revealed
                      ? `${t} (${algoLabel(mapping[t])})`
                      : `Candidate ${t}`}
                </button>
              ))}
            </div>
          </div>

          {/* Audition Modifiers */}
          <div className="flex flex-wrap items-center gap-2">
            <button
              type="button"
              onClick={() => {
                setLevelMatch((v) => !v);
                setPrepared(false);
              }}
              className={`px-2.5 py-1.5 text-[11px] font-mono border rounded-[2px] ${
                levelMatch
                  ? 'bg-[#38BDF8] text-[#141618] border-[#0284C7] font-semibold'
                  : 'bg-[#1A1C1F] text-[#9EA2A8] border-[#363A40]'
              }`}
            >
              RMS Level Match: {levelMatch ? 'ON' : 'OFF'}
            </button>
            <button
              type="button"
              disabled={!prepared}
              onClick={handleToggleDelta}
              className={`px-2.5 py-1.5 text-[11px] font-mono border rounded-[2px] ${
                deltaListen
                  ? 'bg-[#D9531E] text-[#FFFFFF] border-[#B84314] font-semibold'
                  : 'bg-[#1A1C1F] text-[#9EA2A8] border-[#363A40]'
              } ${!prepared ? 'opacity-40 cursor-not-allowed' : ''}`}
            >
              Delta Listen
            </button>
            <button
              type="button"
              onClick={handleToggleLoop}
              className={`inline-flex items-center gap-1 px-2.5 py-1.5 text-[11px] font-mono border rounded-[2px] ${
                loop
                  ? 'bg-[#34383F] text-[#F2F1ED] border-[#4B5563]'
                  : 'bg-[#1A1C1F] text-[#8A8F98] border-[#363A40]'
              }`}
            >
              <Repeat className="w-3 h-3" />
              Loop
            </button>
          </div>
        </div>

        {prepInfo && (
          <div className="px-4 py-1.5 border-t border-[#32363C] bg-[#1A1C1F] font-mono text-[10.5px] text-[#9EA2A8]">
            {prepInfo}
          </div>
        )}
      </div>

      {/* Blind Subjective Evaluation Grid */}
      <div className="grid grid-cols-1 lg:grid-cols-3 gap-4">
        {(['X', 'Y', 'Z'] as SlotKey[]).map((slot) => (
          <div
            key={slot}
            className="bg-[#FAF9F6] border border-[#D2CFC6] rounded-[2px] flex flex-col"
          >
            <div className="px-4 py-2 border-b border-[#D2CFC6] bg-[#EAE8E2] flex items-center justify-between">
              <span className="font-mono text-[12px] font-semibold text-[#1A1C1E]">
                Candidate {slot}
                {revealed ? ` — ${algoLabel(mapping[slot])}` : ' (Hidden)'}
              </span>
              <button
                type="button"
                disabled={!prepared}
                onClick={() => {
                  setActiveTarget(slot);
                  void startTargetPlayback(slot, deltaListen, loop);
                }}
                className="px-2 py-0.5 text-[10px] font-mono bg-[#242629] text-[#F2F1ED] rounded-[2px] disabled:opacity-40"
              >
                Audition {slot}
              </button>
            </div>
            <div className="p-4 flex flex-col gap-3">
              {RATING_FIELDS.map((field) => (
                <div key={field.key} className="flex flex-col gap-1">
                  <div className="flex items-center justify-between text-[11px]">
                    <span className="font-medium text-[#1A1C1E]">{field.label}</span>
                    <span className="font-mono font-semibold text-[#D9531E]">
                      {ratings[slot][field.key]} / 5
                    </span>
                  </div>
                  <input
                    type="range"
                    min={1}
                    max={5}
                    step={1}
                    disabled={!prepared || revealed}
                    value={ratings[slot][field.key]}
                    onChange={(e) => updateRating(slot, field.key, Number(e.target.value))}
                    className="w-full accent-[#D9531E]"
                  />
                  <span className="text-[9.5px] font-mono text-[#6B7078]">{field.hint}</span>
                </div>
              ))}
            </div>
          </div>
        ))}
      </div>

      {/* Overall Preference, Reveal & Local JSON Export */}
      <div className="bg-[#FAF9F6] border border-[#D2CFC6] rounded-[2px] p-4 flex flex-col gap-3">
        <div className="flex flex-wrap items-center justify-between gap-4">
          <div className="flex flex-wrap items-center gap-2">
            <span className="text-[11.5px] font-semibold text-[#1A1C1E]">Overall Preference:</span>
            {(['X', 'Y', 'Z', 'original', 'tie'] as Array<AuditionTarget | 'tie'>).map((opt) => (
              <button
                key={opt}
                type="button"
                disabled={!prepared || revealed}
                onClick={() => {
                  setHasInteracted(true);
                  setOverallPref(opt);
                }}
                className={`px-3 py-1 text-[11px] font-mono border rounded-[2px] ${
                  overallPref === opt
                    ? 'bg-[#242629] text-[#F2F1ED] border-[#242629] font-semibold'
                    : 'bg-[#F3F2EE] text-[#4B4F55] border-[#C9C6BC]'
                } ${!prepared || revealed ? 'opacity-50 cursor-not-allowed' : ''}`}
              >
                {opt === 'original' ? 'Original' : opt === 'tie' ? 'Tie / Unsure' : `Candidate ${opt}`}
              </button>
            ))}
          </div>

          <div className="flex items-center gap-2">
            <button
              type="button"
              disabled={!prepared || revealed || !hasInteracted}
              onClick={handleRevealAndRecord}
              title={
                !hasInteracted
                  ? 'Adjust at least one rating or preference before revealing'
                  : 'Record human response and reveal hidden algorithm mapping'
              }
              className="inline-flex items-center gap-1.5 px-3.5 py-1.5 text-[11.5px] font-semibold bg-[#242629] text-[#F2F1ED] border border-[#191B1E] rounded-[2px] hover:bg-[#32353A] disabled:opacity-40"
            >
              <Eye className="w-3.5 h-3.5" />
              Record &amp; Reveal Mapping
            </button>
            <button
              type="button"
              disabled={trials.length === 0}
              onClick={handleExportJson}
              className="inline-flex items-center gap-1.5 px-3.5 py-1.5 text-[11.5px] font-semibold bg-[#D9531E] text-[#FFFFFF] border border-[#B84314] rounded-[2px] hover:bg-[#C34918] disabled:opacity-40"
            >
              <Download className="w-3.5 h-3.5" />
              Export Trials JSON ({trials.length})
            </button>
          </div>
        </div>

        <input
          type="text"
          disabled={!prepared || revealed}
          value={notes}
          onChange={(e) => setNotes(e.target.value)}
          placeholder="Optional listening notes (e.g. vibrato artifacts, breathiness, vocal fold edge)..."
          className="w-full px-3 py-1.5 text-[11.5px] bg-[#FFFFFF] border border-[#C9C6BC] rounded-[2px] text-[#1A1C1E] focus:outline-none focus:border-[#D9531E]"
        />

        {trials.length > 0 && (
          <div className="border-t border-[#E4E2DB] pt-3">
            <div className="flex items-center justify-between mb-2">
              <span className="text-[11px] font-semibold text-[#1A1C1E]">
                Recorded Local Evaluation Trials ({trials.length})
              </span>
              <button
                type="button"
                onClick={() => {
                  setTrials([]);
                  window.localStorage.removeItem('veludo_m22_blind_trials');
                }}
                className="text-[10px] font-mono text-[#6B7078] hover:text-[#B91C1C]"
              >
                Clear Local History
              </button>
            </div>
            <div className="overflow-x-auto">
              <table className="w-full text-left font-mono text-[10.5px] border-collapse">
                <thead>
                  <tr className="border-b border-[#D2CFC6] text-[#5B6068]">
                    <th className="py-1 pr-3">Time</th>
                    <th className="py-1 px-2">Source</th>
                    <th className="py-1 px-2">Mapping (X/Y/Z)</th>
                    <th className="py-1 px-2">Preferred</th>
                    <th className="py-1 pl-2">Notes</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-[#EAE8E2]">
                  {trials.slice(0, 8).map((tr) => {
                    const prefAlgo =
                      tr.overallPreference === 'X' ||
                      tr.overallPreference === 'Y' ||
                      tr.overallPreference === 'Z'
                        ? `${tr.overallPreference} -> Mode ${tr.mapping[tr.overallPreference]}`
                        : tr.overallPreference;
                    return (
                      <tr key={tr.trialId}>
                        <td className="py-1 pr-3 text-[#6B7078]">
                          {tr.timestampIso.slice(11, 19)}
                        </td>
                        <td className="py-1 px-2">{tr.sourceLabel.slice(0, 28)}</td>
                        <td className="py-1 px-2">
                          X:{tr.mapping.X} · Y:{tr.mapping.Y} · Z:{tr.mapping.Z}
                        </td>
                        <td className="py-1 px-2 font-semibold text-[#D9531E]">{prefAlgo}</td>
                        <td className="py-1 pl-2 text-[#5B6068]">{tr.notes || '—'}</td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
          </div>
        )}
      </div>
    </div>
  );
};
