/**
 * BlindListeningLab — Methodologically Hardened Blind Listening Lab V2 (M2.3 Sections 4 & 9).
 *
 * Key V2 upgrades over M2.2 V1:
 *  - Synchronized crossfaded playback across Original / X / Y / Z / Delta preserving time position & loop.
 *  - Waveform region selection (start / end) + automatic stabilization pre-roll excluded from audition.
 *  - Immutable frozen trial snapshot captured at preparation time (audio hash, exact params, gains,
 *    backends, FFT, window, latency, DSP version, hidden random mapping).
 *  - Separate DSP Delta (`wetRawAligned - dryAligned`, default) vs Audition Delta (post-level-match).
 *  - Three explicit evaluation protocols: Equal Amount, Matched Attenuation, Perceptually Matched.
 *  - Explicit `null` ("Not evaluated") state across all 8 criteria (zero default middle scores),
 *    tracking auditioned stimuli, blocking empty submission, exporting JSON & CSV.
 *  - Local-only Real Vocal Corpus Manifest loader & honest non-fabricating session aggregator.
 */

import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  Check,
  Download,
  Eye,
  FileSpreadsheet,
  FolderOpen,
  Play,
  RefreshCw,
  Repeat,
  Square,
  Upload,
} from 'lucide-react';
import { AudioEngine } from '../../audio/AudioEngine';
import {
  AuditionTarget,
  BlindProtocol,
  BlindTrialRecord,
  BlindTrialRecordV3,
  createEmptySessionExposureMap,
  createEmptyTrialRatings,
  DeltaMode,
  exportTrialsToCsv,
  interpretProtocol,
  normalizeBlindTrialRecord,
  prepareBlindSession,
  PreparedBlindSession,
  RATING_CRITERIA_V2,
  RatingCriterionKey,
  resolvePlaybackKey,
  SessionExposureMap,
  SlotKey,
  SlotRatingsV2,
  SynchronizedAuditionTransport,
  validateTrialSubmission,
  WebAudioTransportBackend,
} from '../../audio/BlindListeningController';
import {
  aggregateListeningSessions,
  validateCorpusManifest,
  VocalCorpusEntry,
  VocalCorpusManifest,
} from '../../audio/VocalCorpusCatalog';
import { SweetnessAlgorithm, VeludoParameters } from '../../dsp/engine/Parameters';

type CandidateSetKey = 'ABC' | 'BCC2' | 'BC2BC';

const CANDIDATE_SETS: Record<
  CandidateSetKey,
  { label: string; algorithms: readonly [SweetnessAlgorithm, SweetnessAlgorithm, SweetnessAlgorithm] }
> = {
  ABC: { label: 'A / B / C (Canonical)', algorithms: ['A', 'B', 'C'] },
  BCC2: { label: 'B / C / C2 (Dyn Protect)', algorithms: ['B', 'C', 'C2'] },
  BC2BC: { label: 'B / C2 / BC (Hybrid)', algorithms: ['B', 'C2', 'BC'] },
};

const STORAGE_KEY_V2 = 'veludo_m23_blind_trials_v2';

function algoLabel(a: SweetnessAlgorithm): string {
  switch (a) {
    case 'A':
      return 'Mode A (Ref)';
    case 'B':
      return 'Mode B (Mask)';
    case 'C':
      return 'Mode C (Selective)';
    case 'C2':
      return 'Mode C2 (Dyn Protect)';
    case 'BC':
      return 'Mode BC (Hybrid)';
  }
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
  const manifestInputRef = useRef<HTMLInputElement | null>(null);
  const waveformCanvasRef = useRef<HTMLCanvasElement | null>(null);

  const backendRef = useRef<WebAudioTransportBackend | null>(null);
  const transportRef = useRef<SynchronizedAuditionTransport | null>(null);

  if (!backendRef.current) {
    backendRef.current = new WebAudioTransportBackend();
  }
  if (!transportRef.current) {
    transportRef.current = new SynchronizedAuditionTransport(backendRef.current, 18);
  }

  // Configuration state (changes invalidate active session cleanly)
  const [candidateSetKey, setCandidateSetKey] = useState<CandidateSetKey>('BCC2');
  const [protocol, setProtocol] = useState<BlindProtocol>('equal_amount');
  const [levelMatch, setLevelMatch] = useState(true);
  const [customAmounts, setCustomAmounts] = useState<Record<SweetnessAlgorithm, number>>({
    A: currentParams.amount,
    B: currentParams.amount,
    C: currentParams.amount,
    C2: currentParams.amount,
    BC: currentParams.amount,
  });

  // Region selection (seconds)
  const [sourceDurationSec, setSourceDurationSec] = useState(0);
  const [regionStartSec, setRegionStartSec] = useState(0);
  const [regionEndSec, setRegionEndSec] = useState(8);

  // Active prepared immutable session
  const [session, setSession] = useState<PreparedBlindSession | null>(null);
  const [preparing, setPreparing] = useState(false);
  const [prepInfo, setPrepInfo] = useState('');

  // Synchronized audition state
  const [activeTarget, setActiveTarget] = useState<AuditionTarget>('original');
  const [isPlaying, setIsPlaying] = useState(false);
  const [loop, setLoop] = useState(true);
  const [deltaListen, setDeltaListen] = useState(false);
  const [deltaMode, setDeltaMode] = useState<DeltaMode>('dsp');
  const [playheadSec, setPlayheadSec] = useState(0);

  // Evaluation state (explicitly null / "Not evaluated" by default; exposure driven strictly by active playback!)
  const [exposureByTarget, setExposureByTarget] = useState<SessionExposureMap>(
    createEmptySessionExposureMap
  );
  const [ratings, setRatings] = useState<Record<SlotKey, SlotRatingsV2>>(createEmptyTrialRatings);
  const [overallPref, setOverallPref] = useState<AuditionTarget | 'tie' | null>(null);
  const [notes, setNotes] = useState('');
  const [evaluatorId, setEvaluatorId] = useState('');
  const [revealed, setRevealed] = useState(false);

  // Local corpus & saved trials (supports both v2 historical & v3 M2.4 records)
  const [corpusManifest, setCorpusManifest] = useState<VocalCorpusManifest | null>(null);
  const [selectedCorpusEntryId, setSelectedCorpusEntryId] = useState('');
  const [corpusError, setCorpusError] = useState('');
  const [showCorpusPanel, setShowCorpusPanel] = useState(false);

  const [trials, setTrials] = useState<BlindTrialRecord[]>(() => {
    try {
      const saved = window.localStorage.getItem(STORAGE_KEY_V2);
      return saved ? (JSON.parse(saved) as BlindTrialRecord[]) : [];
    } catch {
      return [];
    }
  });

  const syncExposureFromTransport = useCallback(() => {
    const tr = transportRef.current;
    if (tr) {
      setExposureByTarget(tr.getExposureSnapshot());
    }
  }, []);

  // Sync source duration whenever sourceLabel changes
  useEffect(() => {
    const raw = audioEngine.getSourceSamples();
    const sr = audioEngine.getSampleRate();
    const dur = raw && sr > 0 ? raw.length / sr : 0;
    setSourceDurationSec(dur);
    setRegionStartSec(0);
    setRegionEndSec(dur > 0 ? Math.min(dur, 10) : 8);
    transportRef.current?.invalidateSession();
    setSession(null);
    setIsPlaying(false);
    setPlayheadSec(0);
    setExposureByTarget(createEmptySessionExposureMap());
  }, [audioEngine, sourceLabel]);

  // Dispose Web Audio backend on unmount
  useEffect(() => {
    return () => {
      transportRef.current?.invalidateSession();
      backendRef.current?.dispose();
    };
  }, []);

  // Poll playhead position and live listening exposure smoothly while playing
  useEffect(() => {
    if (!isPlaying) return;
    const id = window.setInterval(() => {
      const tr = transportRef.current;
      if (tr) {
        setPlayheadSec(tr.getCurrentPositionSec());
        setExposureByTarget(tr.getExposureSnapshot());
        if (!tr.getIsPlaying()) {
          setIsPlaying(false);
        }
      }
    }, 60);
    return () => window.clearInterval(id);
  }, [isPlaying]);

  // Draw waveform overview + selected region + playhead
  useEffect(() => {
    const canvas = waveformCanvasRef.current;
    if (!canvas) return;
    const ctx = canvas.getContext('2d');
    if (!ctx) return;

    const w = canvas.width;
    const h = canvas.height;
    ctx.fillStyle = '#15171A';
    ctx.fillRect(0, 0, w, h);

    const raw = audioEngine.getSourceSamples();
    const sr = audioEngine.getSampleRate();
    if (!raw || raw.length === 0 || sr <= 0) {
      ctx.fillStyle = '#6B7078';
      ctx.font = '11px monospace';
      ctx.fillText('No audio source loaded. Load a vocal file or Signal Lab preset.', 12, h / 2 + 4);
      return;
    }

    const totalDur = raw.length / sr;
    const midY = h / 2;

    // Highlight selected region
    const xStart = Math.max(0, Math.min(w, (regionStartSec / totalDur) * w));
    const xEnd = Math.max(xStart + 2, Math.min(w, (regionEndSec / totalDur) * w));
    ctx.fillStyle = 'rgba(217, 83, 30, 0.16)';
    ctx.fillRect(xStart, 0, xEnd - xStart, h);

    // Draw min/max waveform envelope
    const samplesPerPx = Math.max(1, Math.floor(raw.length / w));
    ctx.strokeStyle = '#9EA2A8';
    ctx.lineWidth = 1;
    ctx.beginPath();
    for (let x = 0; x < w; x++) {
      const start = x * samplesPerPx;
      const end = Math.min(raw.length, start + samplesPerPx);
      let lo = 0;
      let hi = 0;
      for (let i = start; i < end; i++) {
        const s = raw[i];
        if (s < lo) lo = s;
        if (s > hi) hi = s;
      }
      ctx.moveTo(x + 0.5, midY - hi * (h * 0.42));
      ctx.lineTo(x + 0.5, midY - lo * (h * 0.42));
    }
    ctx.stroke();

    // Region boundaries
    ctx.strokeStyle = '#D9531E';
    ctx.lineWidth = 1.5;
    ctx.beginPath();
    ctx.moveTo(xStart, 0);
    ctx.lineTo(xStart, h);
    ctx.moveTo(xEnd, 0);
    ctx.lineTo(xEnd, h);
    ctx.stroke();

    // Active playhead inside prepared region
    if (session) {
      const absPlaySec = session.snapshot.regionStartSec + playheadSec;
      const xPlay = Math.max(0, Math.min(w, (absPlaySec / totalDur) * w));
      ctx.strokeStyle = '#22C55E';
      ctx.lineWidth = 1.5;
      ctx.beginPath();
      ctx.moveTo(xPlay, 0);
      ctx.lineTo(xPlay, h);
      ctx.stroke();
    }
  }, [audioEngine, sourceLabel, regionStartSec, regionEndSec, playheadSec, session]);

  const invalidateCurrentSession = useCallback(() => {
    transportRef.current?.invalidateSession();
    setSession(null);
    setIsPlaying(false);
    setPlayheadSec(0);
    setRevealed(false);
    setExposureByTarget(createEmptySessionExposureMap());
  }, []);

  const auditionedTargets = useMemo(() => {
    const s = new Set<AuditionTarget>();
    for (const t of ['original', 'X', 'Y', 'Z'] as AuditionTarget[]) {
      if (exposureByTarget[t].totalMs > 0) s.add(t);
    }
    return s;
  }, [exposureByTarget]);

  const auditionedDeltaModes = useMemo(() => {
    const s = new Set<DeltaMode>();
    for (const slot of ['X', 'Y', 'Z'] as SlotKey[]) {
      if (exposureByTarget[slot].dspDeltaMs > 0) s.add('dsp');
      if (exposureByTarget[slot].auditionDeltaMs > 0) s.add('audition');
    }
    return s;
  }, [exposureByTarget]);

  const prepareNewTrial = useCallback(async () => {
    const raw = audioEngine.getSourceSamples();
    if (!raw || raw.length === 0) {
      setPrepInfo('Load an audio file or Signal Lab source first.');
      return;
    }

    transportRef.current?.invalidateSession();
    audioEngine.stop();
    setPreparing(true);
    setIsPlaying(false);
    setPlayheadSec(0);
    setRevealed(false);
    setExposureByTarget(createEmptySessionExposureMap());
    setRatings(createEmptyTrialRatings());
    setOverallPref(null);
    setNotes('');

    const sr = audioEngine.getSampleRate();
    const algos = CANDIDATE_SETS[candidateSetKey].algorithms;

    try {
      const prepared = prepareBlindSession({
        sourceSamples: raw,
        sampleRate: sr,
        sourceId: selectedCorpusEntryId || sourceLabel,
        sourceLabel,
        baseParams: currentParams,
        algorithms: algos,
        regionStartSec,
        regionEndSec,
        preRollMaxSec: 0.5,
        levelMatch,
        protocol,
        customAmounts,
      });

      backendRef.current!.loadSessionBuffers(prepared);
      transportRef.current!.loadDuration(prepared.snapshot.regionDurationSec);
      transportRef.current!.setLoop(loop);

      setSession(prepared);
      setActiveTarget('original');
      setDeltaListen(false);
      setDeltaMode('dsp');
      setPreparing(false);
      const calWarn = prepared.snapshot.calibrationIncomplete
        ? ' · ⚠ Calibration incomplete (best approximation in 0–100%)'
        : '';
      setPrepInfo(
        `Snapshot ${prepared.snapshot.sessionId} · Region ${prepared.snapshot.regionStartSec.toFixed(2)}–${prepared.snapshot.regionEndSec.toFixed(2)}s (pre-roll ${prepared.snapshot.preRollSec.toFixed(2)}s) · ${sr} Hz · Protocol: ${protocol}${calWarn}`
      );
    } catch (err) {
      setPreparing(false);
      setPrepInfo(err instanceof Error ? err.message : 'Failed to prepare blind trial.');
    }
  }, [
    audioEngine,
    candidateSetKey,
    currentParams,
    customAmounts,
    levelMatch,
    loop,
    protocol,
    regionEndSec,
    regionStartSec,
    selectedCorpusEntryId,
    sourceLabel,
  ]);

  const handleTogglePlay = async () => {
    const tr = transportRef.current;
    if (!tr || !session) return;
    if (isPlaying) {
      tr.stop(false);
      setIsPlaying(false);
      setPlayheadSec(tr.getCurrentPositionSec());
      syncExposureFromTransport();
    } else {
      const key = resolvePlaybackKey(activeTarget, deltaListen, deltaMode);
      await tr.play(key, undefined, () => {
        setIsPlaying(false);
        syncExposureFromTransport();
      });
      setIsPlaying(tr.getIsPlaying());
      syncExposureFromTransport();
    }
  };

  const handleSelectTarget = async (target: AuditionTarget) => {
    setActiveTarget(target);
    const tr = transportRef.current;
    if (!tr || !session) return;
    const key = resolvePlaybackKey(target, deltaListen, deltaMode);
    if (isPlaying) {
      const pos = await tr.switchKey(key, () => {
        setIsPlaying(false);
        syncExposureFromTransport();
      });
      setPlayheadSec(pos);
      syncExposureFromTransport();
    }
    // Paused selection intentionally does NOT record listening exposure!
  };

  const handleAuditionSlotNow = async (slot: SlotKey) => {
    setActiveTarget(slot);
    const tr = transportRef.current;
    if (!tr || !session) return;
    const key = resolvePlaybackKey(slot, deltaListen, deltaMode);
    if (isPlaying) {
      const pos = await tr.switchKey(key, () => {
        setIsPlaying(false);
        syncExposureFromTransport();
      });
      setPlayheadSec(pos);
    } else {
      await tr.play(key, undefined, () => {
        setIsPlaying(false);
        syncExposureFromTransport();
      });
      setIsPlaying(tr.getIsPlaying());
    }
    syncExposureFromTransport();
  };

  const handleToggleDelta = async () => {
    const next = !deltaListen;
    setDeltaListen(next);
    const tr = transportRef.current;
    if (tr && session && isPlaying && activeTarget !== 'original') {
      const key = resolvePlaybackKey(activeTarget, next, deltaMode);
      const pos = await tr.switchKey(key, () => {
        setIsPlaying(false);
        syncExposureFromTransport();
      });
      setPlayheadSec(pos);
      syncExposureFromTransport();
    }
  };

  const handleChangeDeltaMode = async (mode: DeltaMode) => {
    setDeltaMode(mode);
    const tr = transportRef.current;
    if (tr && session && isPlaying && deltaListen && activeTarget !== 'original') {
      const key = resolvePlaybackKey(activeTarget, true, mode);
      const pos = await tr.switchKey(key, () => {
        setIsPlaying(false);
        syncExposureFromTransport();
      });
      setPlayheadSec(pos);
      syncExposureFromTransport();
    }
  };

  const handleToggleLoop = () => {
    const next = !loop;
    setLoop(next);
    transportRef.current?.setLoop(next);
  };

  const updateRating = (slot: SlotKey, field: RatingCriterionKey, value: number | null) => {
    setRatings((prev) => ({
      ...prev,
      [slot]: { ...prev[slot], [field]: value },
    }));
  };

  const submissionCheck = useMemo(
    () => validateTrialSubmission(ratings, overallPref, auditionedTargets, exposureByTarget),
    [ratings, overallPref, auditionedTargets, exposureByTarget]
  );

  const handleRevealAndRecord = () => {
    if (!session) return;
    const latestExposure = transportRef.current?.getExposureSnapshot() ?? exposureByTarget;
    const latestTargets = new Set<AuditionTarget>(
      (['original', 'X', 'Y', 'Z'] as AuditionTarget[]).filter(
        (t) => latestExposure[t].totalMs > 0
      )
    );
    const check = validateTrialSubmission(ratings, overallPref, latestTargets, latestExposure);
    if (!check.valid) return;

    const latestDeltaModes: DeltaMode[] = [];
    for (const slot of ['X', 'Y', 'Z'] as SlotKey[]) {
      if (latestExposure[slot].dspDeltaMs > 0 && !latestDeltaModes.includes('dsp')) {
        latestDeltaModes.push('dsp');
      }
      if (latestExposure[slot].auditionDeltaMs > 0 && !latestDeltaModes.includes('audition')) {
        latestDeltaModes.push('audition');
      }
    }

    const record: BlindTrialRecordV3 = {
      schema: 'veludo-m24-blind-listening-v3',
      trialId: `trial_${Date.now().toString(36)}`,
      submittedAtIso: new Date().toISOString(),
      evaluatorId: evaluatorId.trim() || 'anonymous',
      corpusEntryId: selectedCorpusEntryId,
      snapshot: session.snapshot,
      protocolInterpretation: interpretProtocol(session.snapshot.protocol),
      completeness: check.completeness,
      auditionedTargets: Array.from(latestTargets),
      auditionedDeltaModes: latestDeltaModes,
      exposureByTarget: latestExposure,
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
      window.localStorage.setItem(STORAGE_KEY_V2, JSON.stringify(nextTrials));
    } catch {
      // Ignore storage quota errors
    }
  };

  const handleExportJson = () => {
    const aggregated = aggregateListeningSessions(trials);
    const payload = {
      schema: 'veludo-m24-blind-listening-v3-export',
      exportedAtIso: new Date().toISOString(),
      note: 'Human listener responses recorded locally; missing criteria are explicitly null (never fabricated). Complete vs partial trials and historical Delta RMS records are tracked separately.',
      trialCount: trials.length,
      summary: aggregated,
      trials,
    };
    const blob = new Blob([JSON.stringify(payload, null, 2)], { type: 'application/json' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `VELUDO_M2_4_BlindListening_${new Date().toISOString().slice(0, 10)}.json`;
    a.click();
    URL.revokeObjectURL(url);
  };

  const handleExportCsv = () => {
    const csv = exportTrialsToCsv(trials);
    const blob = new Blob([csv], { type: 'text/csv;charset=utf-8' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `VELUDO_M2_4_BlindListening_${new Date().toISOString().slice(0, 10)}.csv`;
    a.click();
    URL.revokeObjectURL(url);
  };

  const handleImportManifest = async (file: File) => {
    try {
      const text = await file.text();
      const parsed = validateCorpusManifest(JSON.parse(text));
      setCorpusManifest(parsed);
      setCorpusError('');
      setShowCorpusPanel(true);
    } catch (err) {
      setCorpusError(err instanceof Error ? err.message : 'Failed to parse corpus manifest JSON.');
    }
  };

  const applyCorpusSegment = (entry: VocalCorpusEntry, startSec: number, endSec: number) => {
    setSelectedCorpusEntryId(entry.id);
    if (sourceDurationSec > 0) {
      const s = Math.max(0, Math.min(sourceDurationSec - 0.25, startSec));
      const e = Math.max(s + 0.25, Math.min(sourceDurationSec, endSec));
      setRegionStartSec(Number(s.toFixed(2)));
      setRegionEndSec(Number(e.toFixed(2)));
      invalidateCurrentSession();
    }
  };

  const aggregatedReport = useMemo(() => aggregateListeningSessions(trials), [trials]);
  const activeAlgos = CANDIDATE_SETS[candidateSetKey].algorithms;

  return (
    <div className="flex flex-col gap-4">
      {/* Top Setup, Protocol & Synchronized Audition Control Strip */}
      <div className="bg-[#242629] border border-[#191B1E] rounded-[2px] text-[#F2F1ED]">
        <div className="px-4 py-2.5 border-b border-[#32363C] flex flex-wrap items-center justify-between gap-2">
          <div>
            <h2 className="text-[12px] font-semibold tracking-[0.04em]">
              Blind Listening Lab V2 — Synchronized Perceptual Evaluation
            </h2>
            <p className="text-[10.5px] text-[#9EA2A8] mt-0.5">
              Source: <span className="font-mono text-[#F2F1ED]">{sourceLabel}</span>
              {sourceDurationSec > 0 ? ` (${sourceDurationSec.toFixed(2)}s)` : ''} · Crossfaded
              position-preserving switching · Frozen render snapshot.
            </p>
          </div>
          <div className="flex flex-wrap items-center gap-2">
            <input
              ref={fileInputRef}
              type="file"
              accept="audio/*"
              className="hidden"
              onChange={(e) => {
                const file = e.target.files?.[0];
                if (file) {
                  void onFileLoaded(file).then(() => invalidateCurrentSession());
                }
              }}
            />
            <input
              ref={manifestInputRef}
              type="file"
              accept="application/json"
              className="hidden"
              onChange={(e) => {
                const file = e.target.files?.[0];
                if (file) void handleImportManifest(file);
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
              onClick={() => setShowCorpusPanel((v) => !v)}
              className="inline-flex items-center gap-1.5 px-2.5 py-1.5 text-[11px] font-mono bg-[#1A1C1F] border border-[#363A40] rounded-[2px] text-[#D1D5DB] hover:border-[#6B7078]"
            >
              <FolderOpen className="w-3.5 h-3.5" />
              Corpus &amp; Summary
            </button>
            <button
              type="button"
              disabled={preparing}
              onClick={() => void prepareNewTrial()}
              className="inline-flex items-center gap-1.5 px-3 py-1.5 text-[11px] font-semibold bg-[#D9531E] border border-[#B84314] rounded-[2px] text-[#FFFFFF] hover:bg-[#C34918]"
            >
              <RefreshCw className={`w-3.5 h-3.5 ${preparing ? 'animate-spin' : ''}`} />
              {session ? 'New Shuffled Trial' : 'Prepare Blind Trial'}
            </button>
          </div>
        </div>

        {/* Protocol, Candidate Set & Region Selector */}
        <div className="px-4 py-3 border-b border-[#32363C] bg-[#1E2024] flex flex-col gap-3">
          <div className="grid grid-cols-1 md:grid-cols-3 gap-3">
            {/* Candidate Trio */}
            <div className="flex flex-col gap-1">
              <span className="text-[10px] font-mono uppercase tracking-[0.06em] text-[#9EA2A8]">
                Candidate Trio (Shuffled to X / Y / Z)
              </span>
              <div className="grid grid-cols-3 gap-1 bg-[#15171A] p-0.5 border border-[#32363C] rounded-[2px]">
                {(Object.keys(CANDIDATE_SETS) as CandidateSetKey[]).map((key) => (
                  <button
                    key={key}
                    type="button"
                    onClick={() => {
                      setCandidateSetKey(key);
                      invalidateCurrentSession();
                    }}
                    className={`py-1 px-1 text-[10px] font-mono rounded-[1px] ${
                      candidateSetKey === key
                        ? 'bg-[#D9531E] text-[#FFFFFF] font-semibold'
                        : 'text-[#8A8F98] hover:text-[#F2F1ED]'
                    }`}
                  >
                    {CANDIDATE_SETS[key].algorithms.join('/')}
                  </button>
                ))}
              </div>
            </div>

            {/* Comparison Protocol */}
            <div className="flex flex-col gap-1">
              <span className="text-[10px] font-mono uppercase tracking-[0.06em] text-[#9EA2A8]">
                Comparison Protocol
              </span>
              <div className="grid grid-cols-4 gap-1 bg-[#15171A] p-0.5 border border-[#32363C] rounded-[2px]">
                {(
                  [
                    {
                      id: 'equal_amount',
                      label: 'Equal Amt',
                      title: 'Same nominal amount (%) across candidates',
                      disabled: false,
                    },
                    {
                      id: 'matched_delta_energy',
                      label: 'Match Δ RMS',
                      title:
                        'Matches removed-energy Delta RMS across 0..100% (NOT equivalent to sub-harmonic roughness reduction)',
                      disabled: false,
                    },
                    {
                      id: 'matched_subharmonic_attenuation',
                      label: 'Match Sub-H',
                      title:
                        'Requires synthetic ground-truth stems (available programmatically via ValidationMetrics / Signal Lab stems; unavailable on unseparated real vocal files)',
                      disabled: true,
                    },
                    {
                      id: 'perceptually_matched',
                      label: 'Manual',
                      title: 'Manual pre-blind per-algorithm amounts',
                      disabled: false,
                    },
                  ] as Array<{ id: BlindProtocol; label: string; title: string; disabled: boolean }>
                ).map((p) => (
                  <button
                    key={p.id}
                    type="button"
                    disabled={p.disabled}
                    title={p.title}
                    onClick={() => {
                      if (p.disabled) return;
                      setProtocol(p.id);
                      invalidateCurrentSession();
                    }}
                    className={`py-1 px-1 text-[9.5px] font-mono rounded-[1px] ${
                      protocol === p.id
                        ? 'bg-[#34383F] text-[#F2F1ED] font-semibold'
                        : 'text-[#8A8F98] hover:text-[#F2F1ED]'
                    } ${p.disabled ? 'opacity-40 cursor-not-allowed' : ''}`}
                  >
                    {p.label}
                  </button>
                ))}
              </div>
            </div>

            {/* Evaluator ID (optional local label) */}
            <div className="flex flex-col gap-1">
              <span className="text-[10px] font-mono uppercase tracking-[0.06em] text-[#9EA2A8]">
                Evaluator ID (Local Optional)
              </span>
              <input
                type="text"
                value={evaluatorId}
                onChange={(e) => setEvaluatorId(e.target.value)}
                placeholder="e.g. listener_01"
                className="px-2 py-1 text-[11px] font-mono bg-[#15171A] border border-[#32363C] rounded-[2px] text-[#F2F1ED]"
              />
            </div>
          </div>

          {protocol === 'perceptually_matched' && (
            <div className="grid grid-cols-3 gap-3 pt-1 border-t border-[#32363C]">
              {activeAlgos.map((algo) => (
                <label key={algo} className="flex flex-col gap-1 text-[10px] font-mono text-[#9EA2A8]">
                  <span className="flex justify-between">
                    <span>Pre-blind {algoLabel(algo)} Amount</span>
                    <span className="text-[#F2F1ED]">{customAmounts[algo]}%</span>
                  </span>
                  <input
                    type="range"
                    min={0}
                    max={100}
                    value={customAmounts[algo]}
                    onChange={(e) => {
                      setCustomAmounts((prev) => ({ ...prev, [algo]: Number(e.target.value) }));
                      invalidateCurrentSession();
                    }}
                    className="accent-[#D9531E]"
                  />
                </label>
              ))}
            </div>
          )}

          {/* Waveform + Region Selection */}
          <div className="flex flex-col gap-1.5">
            <canvas
              ref={waveformCanvasRef}
              width={920}
              height={54}
              className="w-full h-[54px] border border-[#32363C] rounded-[2px] block"
            />
            <div className="flex flex-wrap items-center justify-between gap-3 text-[10.5px] font-mono text-[#9EA2A8]">
              <div className="flex flex-wrap items-center gap-3">
                <label className="inline-flex items-center gap-1.5">
                  <span>Start (s)</span>
                  <input
                    type="number"
                    min={0}
                    max={Math.max(0, Number((regionEndSec - 0.25).toFixed(2)))}
                    step={0.25}
                    value={regionStartSec}
                    onChange={(e) => {
                      const v = Math.max(0, Math.min(regionEndSec - 0.25, Number(e.target.value) || 0));
                      setRegionStartSec(Number(v.toFixed(2)));
                      invalidateCurrentSession();
                    }}
                    className="w-16 px-1.5 py-0.5 bg-[#15171A] border border-[#32363C] rounded-[2px] text-[#F2F1ED]"
                  />
                </label>
                <label className="inline-flex items-center gap-1.5">
                  <span>End (s)</span>
                  <input
                    type="number"
                    min={Number((regionStartSec + 0.25).toFixed(2))}
                    max={Math.max(0.5, Number(sourceDurationSec.toFixed(2)))}
                    step={0.25}
                    value={regionEndSec}
                    onChange={(e) => {
                      const maxD = sourceDurationSec > 0 ? sourceDurationSec : 12;
                      const v = Math.max(regionStartSec + 0.25, Math.min(maxD, Number(e.target.value) || maxD));
                      setRegionEndSec(Number(v.toFixed(2)));
                      invalidateCurrentSession();
                    }}
                    className="w-16 px-1.5 py-0.5 bg-[#15171A] border border-[#32363C] rounded-[2px] text-[#F2F1ED]"
                  />
                </label>
                <span>
                  Region: {(Math.max(0, regionEndSec - regionStartSec)).toFixed(2)}s · Auto pre-roll
                  ≤ 0.50s (excluded from audition)
                </span>
              </div>
              {session && (
                <span className="text-[#22C55E]">
                  Playhead: {playheadSec.toFixed(2)}s / {session.snapshot.regionDurationSec.toFixed(2)}s
                </span>
              )}
            </div>
          </div>
        </div>

        {/* Synchronized Transport & Delta Mode Controls */}
        <div className="p-4 flex flex-wrap items-center justify-between gap-4">
          <div className="flex flex-wrap items-center gap-2">
            <button
              type="button"
              disabled={!session}
              onClick={() => void handleTogglePlay()}
              className={`inline-flex items-center gap-1.5 px-3.5 py-2 text-[11.5px] font-semibold rounded-[2px] border transition-colors ${
                !session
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
              {(['original', 'X', 'Y', 'Z'] as AuditionTarget[]).map((t) => {
                const listened = auditionedTargets.has(t);
                return (
                  <button
                    key={t}
                    type="button"
                    disabled={!session}
                    onClick={() => void handleSelectTarget(t)}
                    className={`inline-flex items-center gap-1 px-3 py-1.5 text-[11.5px] font-mono rounded-[1px] transition-colors ${
                      activeTarget === t
                        ? 'bg-[#D9531E] text-[#FFFFFF] font-semibold'
                        : 'text-[#B5B9BF] hover:text-[#FFFFFF]'
                    } ${!session ? 'opacity-40 cursor-not-allowed' : ''}`}
                  >
                    {listened && <Check className="w-3 h-3 text-[#22C55E]" />}
                    {t === 'original'
                      ? 'Original'
                      : revealed && session
                        ? `${t} (${algoLabel(session.snapshot.mapping[t])})`
                        : `Candidate ${t}`}
                  </button>
                );
              })}
            </div>
          </div>

          {/* Modifiers: Level Match, DSP vs Audition Delta, Loop */}
          <div className="flex flex-wrap items-center gap-2">
            <button
              type="button"
              onClick={() => {
                setLevelMatch((v) => !v);
                invalidateCurrentSession();
              }}
              className={`px-2.5 py-1.5 text-[11px] font-mono border rounded-[2px] ${
                levelMatch
                  ? 'bg-[#38BDF8] text-[#141618] border-[#0284C7] font-semibold'
                  : 'bg-[#1A1C1F] text-[#9EA2A8] border-[#363A40]'
              }`}
            >
              RMS Match: {levelMatch ? 'ON' : 'OFF'}
            </button>
            <button
              type="button"
              disabled={!session}
              onClick={() => void handleToggleDelta()}
              className={`px-2.5 py-1.5 text-[11px] font-mono border rounded-[2px] ${
                deltaListen
                  ? 'bg-[#D9531E] text-[#FFFFFF] border-[#B84314] font-semibold'
                  : 'bg-[#1A1C1F] text-[#9EA2A8] border-[#363A40]'
              } ${!session ? 'opacity-40 cursor-not-allowed' : ''}`}
            >
              Delta: {deltaListen ? 'ON' : 'OFF'}
            </button>
            <div className="flex items-center bg-[#1A1C1F] p-0.5 border border-[#363A40] rounded-[2px]">
              <button
                type="button"
                disabled={!session}
                title="DSP Delta = wetRawAligned - dryAligned (pre-normalization, default)"
                onClick={() => void handleChangeDeltaMode('dsp')}
                className={`px-2 py-1 text-[10px] font-mono rounded-[1px] ${
                  deltaMode === 'dsp'
                    ? 'bg-[#34383F] text-[#F2F1ED] font-semibold'
                    : 'text-[#8A8F98]'
                }`}
              >
                DSP Δ
              </button>
              <button
                type="button"
                disabled={!session}
                title="Audition Delta = wetAuditionAligned - dryAligned (post RMS match)"
                onClick={() => void handleChangeDeltaMode('audition')}
                className={`px-2 py-1 text-[10px] font-mono rounded-[1px] ${
                  deltaMode === 'audition'
                    ? 'bg-[#34383F] text-[#F2F1ED] font-semibold'
                    : 'text-[#8A8F98]'
                }`}
              >
                Audition Δ
              </button>
            </div>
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

        {(prepInfo || session) && (
          <div className="px-4 py-1.5 border-t border-[#32363C] bg-[#1A1C1F] font-mono text-[10px] text-[#9EA2A8] flex flex-wrap items-center justify-between gap-2">
            <span>{prepInfo}</span>
            {session && (
              <span>
                Hash {session.snapshot.regionAudioHash} · FFT {session.snapshot.fftSize} ·{' '}
                {session.snapshot.windowType} · DSP v{session.snapshot.dspVersion}
              </span>
            )}
          </div>
        )}
      </div>

      {/* Optional Local Real Vocal Corpus & Honest Aggregation Drawer */}
      {showCorpusPanel && (
        <div className="bg-[#FAF9F6] border border-[#D2CFC6] rounded-[2px] p-4 flex flex-col gap-3">
          <div className="flex flex-wrap items-center justify-between gap-2 border-b border-[#E4E2DB] pb-2">
            <div>
              <h3 className="text-[12px] font-semibold text-[#1A1C1E]">
                Local Real Vocal Corpus Catalog &amp; Session Summary
              </h3>
              <p className="text-[10.5px] text-[#5B6068]">
                Import a local corpus manifest JSON (see docs/vocal_corpus_manifest.template.json).
                Zero cloud services, zero fabricated scores.
              </p>
            </div>
            <button
              type="button"
              onClick={() => manifestInputRef.current?.click()}
              className="inline-flex items-center gap-1.5 px-2.5 py-1 text-[11px] font-mono bg-[#242629] text-[#F2F1ED] rounded-[2px]"
            >
              <Upload className="w-3.5 h-3.5" />
              Import Local Manifest JSON
            </button>
          </div>
          {corpusError && (
            <div className="text-[11px] font-mono text-[#B91C1C]">{corpusError}</div>
          )}
          {corpusManifest && (
            <div className="flex flex-col gap-1.5 max-h-44 overflow-y-auto">
              {corpusManifest.entries.map((entry) => (
                <div
                  key={entry.id}
                  className="flex flex-wrap items-center justify-between gap-2 px-2.5 py-1.5 bg-[#FFFFFF] border border-[#E4E2DB] rounded-[2px] text-[10.5px]"
                >
                  <div>
                    <span className="font-mono font-semibold text-[#1A1C1E]">{entry.id}</span>{' '}
                    <span className="font-mono text-[#6B7078]">
                      ({entry.category} · {entry.pitchRangeHz[0]}–{entry.pitchRangeHz[1]} Hz ·{' '}
                      {entry.roughnessPresence})
                    </span>
                  </div>
                  <div className="flex flex-wrap items-center gap-1.5">
                    {entry.segments.map((seg, idx) => (
                      <button
                        key={idx}
                        type="button"
                        onClick={() => applyCorpusSegment(entry, seg.startSec, seg.endSec)}
                        className="px-2 py-0.5 font-mono text-[10px] bg-[#EAE8E2] hover:bg-[#D9531E] hover:text-[#FFFFFF] rounded-[2px]"
                      >
                        {seg.label} ({seg.startSec}–{seg.endSec}s)
                      </button>
                    ))}
                  </div>
                </div>
              ))}
            </div>
          )}

          {/* Honest Real-Trial Aggregator */}
          <div className="border-t border-[#E4E2DB] pt-2">
            <div className="text-[11px] font-mono text-[#5B6068] mb-2">
              {aggregatedReport.methodologyNote}
            </div>
            {Object.values(aggregatedReport.byAlgorithm).length > 0 && (
              <div className="overflow-x-auto">
                <table className="w-full text-left font-mono text-[10px] border-collapse">
                  <thead>
                    <tr className="border-b border-[#D2CFC6] text-[#5B6068]">
                      <th className="py-1 pr-2">Algorithm</th>
                      <th className="py-1 px-1.5">Trials</th>
                      <th className="py-1 px-1.5">Pref Wins</th>
                      {RATING_CRITERIA_V2.map((c) => (
                        <th key={c.key} className="py-1 px-1.5">
                          {c.label.split(' ')[0]}
                        </th>
                      ))}
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-[#EAE8E2]">
                    {Object.values(aggregatedReport.byAlgorithm).map((alg) => (
                      <tr key={alg.algorithm}>
                        <td className="py-1 pr-2 font-semibold">{algoLabel(alg.algorithm)}</td>
                        <td className="py-1 px-1.5">{alg.appearances}</td>
                        <td className="py-1 px-1.5 font-semibold text-[#D9531E]">
                          {alg.preferenceWins}
                        </td>
                        {RATING_CRITERIA_V2.map((c) => {
                          const s = alg.criteria[c.key];
                          return (
                            <td key={c.key} className="py-1 px-1.5">
                              {s.mean !== null ? `${s.mean.toFixed(2)} (n=${s.ratedCount})` : '—'}
                            </td>
                          );
                        })}
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
          </div>
        </div>
      )}

      {/* Blind Subjective Evaluation Grid — Explicit `null` ("Not eval") default */}
      <div className="grid grid-cols-1 lg:grid-cols-3 gap-4">
        {(['X', 'Y', 'Z'] as SlotKey[]).map((slot) => {
          const snap = session?.snapshot.candidateSnapshots[slot];
          const exp = exposureByTarget[slot];
          const slotHeard = exp.totalMs > 0;
          const calIncomplete = Boolean(snap?.calibration?.incomplete);
          return (
            <div
              key={slot}
              className="bg-[#FAF9F6] border border-[#D2CFC6] rounded-[2px] flex flex-col"
            >
              <div className="px-4 py-2 border-b border-[#D2CFC6] bg-[#EAE8E2] flex items-center justify-between gap-2">
                <div className="flex flex-col">
                  <span className="font-mono text-[11.5px] font-semibold text-[#1A1C1E]">
                    Candidate {slot}
                    {revealed && snap
                      ? ` — ${algoLabel(snap.algorithm)} (Amt ${snap.params.amount}%, LM ${snap.levelMatchGainDb >= 0 ? '+' : ''}${snap.levelMatchGainDb.toFixed(1)} dB)`
                      : ' (Hidden)'}
                  </span>
                  {session && (
                    <span className="font-mono text-[9.5px] text-[#5B6068]">
                      Heard: {(exp.totalMs / 1000).toFixed(1)}s (Δ{' '}
                      {((exp.dspDeltaMs + exp.auditionDeltaMs) / 1000).toFixed(1)}s)
                      {calIncomplete ? ' · ⚠ Cal incomplete' : ''}
                    </span>
                  )}
                </div>
                <button
                  type="button"
                  disabled={!session}
                  onClick={() => void handleAuditionSlotNow(slot)}
                  className="px-2 py-0.5 text-[10px] font-mono bg-[#242629] text-[#F2F1ED] rounded-[2px] disabled:opacity-40"
                >
                  {slotHeard ? '✓ ' : ''}Audition {slot}
                </button>
              </div>

              <div className="p-3.5 flex flex-col gap-2.5">
                {session && !slotHeard && !revealed && (
                  <div className="text-[10px] font-mono text-[#92400E] bg-[#FEF3C7] border border-[#F59E0B] px-2 py-1 rounded-[2px]">
                    Play Candidate {slot} before rating it.
                  </div>
                )}
                {RATING_CRITERIA_V2.map((field) => {
                  const val = ratings[slot][field.key];
                  const ratingDisabled = !session || revealed || !slotHeard;
                  return (
                    <div key={field.key} className="flex flex-col gap-1">
                      <div className="flex items-center justify-between text-[11px]">
                        <span className="font-medium text-[#1A1C1E]">{field.label}</span>
                        <span
                          className={`font-mono text-[10.5px] font-semibold ${
                            val === null ? 'text-[#8A8F98]' : 'text-[#D9531E]'
                          }`}
                        >
                          {val === null ? 'Not evaluated' : `${val} / 5`}
                        </span>
                      </div>
                      <div className="grid grid-cols-6 gap-1">
                        <button
                          type="button"
                          disabled={!session || revealed}
                          onClick={() => updateRating(slot, field.key, null)}
                          className={`py-1 text-[10px] font-mono border rounded-[2px] ${
                            val === null
                              ? 'bg-[#242629] text-[#F2F1ED] border-[#242629] font-semibold'
                              : 'bg-[#F3F2EE] text-[#6B7078] border-[#C9C6BC]'
                          } ${!session || revealed ? 'opacity-50 cursor-not-allowed' : ''}`}
                        >
                          N/A
                        </button>
                        {[1, 2, 3, 4, 5].map((score) => (
                          <button
                            key={score}
                            type="button"
                            disabled={ratingDisabled}
                            onClick={() => updateRating(slot, field.key, score)}
                            className={`py-1 text-[10.5px] font-mono border rounded-[2px] ${
                              val === score
                                ? 'bg-[#D9531E] text-[#FFFFFF] border-[#B84314] font-semibold'
                                : 'bg-[#FFFFFF] text-[#1A1C1E] border-[#C9C6BC] hover:border-[#6B7078]'
                            } ${ratingDisabled ? 'opacity-50 cursor-not-allowed' : ''}`}
                          >
                            {score}
                          </button>
                        ))}
                      </div>
                      <span className="text-[9.5px] font-mono text-[#6B7078]">{field.hint}</span>
                    </div>
                  );
                })}
              </div>
            </div>
          );
        })}
      </div>

      {/* Overall Preference, Reveal & JSON / CSV Export */}
      <div className="bg-[#FAF9F6] border border-[#D2CFC6] rounded-[2px] p-4 flex flex-col gap-3">
        <div className="flex flex-wrap items-center justify-between gap-4">
          <div className="flex flex-wrap items-center gap-1.5">
            <span className="text-[11.5px] font-semibold text-[#1A1C1E] mr-1">
              Overall Preference:
            </span>
            {(
              [
                { id: null, label: 'Not evaluated' },
                { id: 'X', label: 'Candidate X' },
                { id: 'Y', label: 'Candidate Y' },
                { id: 'Z', label: 'Candidate Z' },
                { id: 'original', label: 'Original' },
                { id: 'tie', label: 'Tie' },
              ] as Array<{ id: AuditionTarget | 'tie' | null; label: string }>
            ).map((opt) => (
              <button
                key={String(opt.id)}
                type="button"
                disabled={!session || revealed}
                onClick={() => setOverallPref(opt.id)}
                className={`px-2.5 py-1 text-[11px] font-mono border rounded-[2px] ${
                  overallPref === opt.id
                    ? 'bg-[#242629] text-[#F2F1ED] border-[#242629] font-semibold'
                    : 'bg-[#F3F2EE] text-[#4B4F55] border-[#C9C6BC]'
                } ${!session || revealed ? 'opacity-50 cursor-not-allowed' : ''}`}
              >
                {opt.label}
              </button>
            ))}
          </div>

          <div className="flex flex-wrap items-center gap-2">
            <button
              type="button"
              disabled={!session || revealed || !submissionCheck.valid}
              onClick={handleRevealAndRecord}
              title={
                submissionCheck.valid
                  ? `Record human response (${submissionCheck.ratedCount}/${submissionCheck.totalCriteria} criteria rated) and reveal mapping`
                  : submissionCheck.reason
              }
              className="inline-flex items-center gap-1.5 px-3.5 py-1.5 text-[11.5px] font-semibold bg-[#242629] text-[#F2F1ED] border border-[#191B1E] rounded-[2px] hover:bg-[#32353A] disabled:opacity-40"
            >
              <Eye className="w-3.5 h-3.5" />
              Record &amp; Reveal ({submissionCheck.ratedCount}/{submissionCheck.totalCriteria})
            </button>
            <button
              type="button"
              disabled={trials.length === 0}
              onClick={handleExportJson}
              className="inline-flex items-center gap-1.5 px-3 py-1.5 text-[11.5px] font-semibold bg-[#D9531E] text-[#FFFFFF] border border-[#B84314] rounded-[2px] hover:bg-[#C34918] disabled:opacity-40"
            >
              <Download className="w-3.5 h-3.5" />
              JSON ({trials.length})
            </button>
            <button
              type="button"
              disabled={trials.length === 0}
              onClick={handleExportCsv}
              className="inline-flex items-center gap-1.5 px-3 py-1.5 text-[11.5px] font-semibold bg-[#1A1C1F] text-[#F2F1ED] border border-[#32363C] rounded-[2px] hover:bg-[#2A2D32] disabled:opacity-40"
            >
              <FileSpreadsheet className="w-3.5 h-3.5" />
              CSV
            </button>
          </div>
        </div>

        {session && !revealed && !submissionCheck.valid && (
          <div className="text-[10.5px] font-mono text-[#B45309]">{submissionCheck.reason}</div>
        )}

        <input
          type="text"
          disabled={!session || revealed}
          value={notes}
          onChange={(e) => setNotes(e.target.value)}
          placeholder="Optional listening notes (e.g. vibrato artifacts, breathiness, low-register harmonic dip, formant shift)..."
          className="w-full px-3 py-1.5 text-[11.5px] bg-[#FFFFFF] border border-[#C9C6BC] rounded-[2px] text-[#1A1C1E] focus:outline-none focus:border-[#D9531E]"
        />

        {trials.length > 0 && (
          <div className="border-t border-[#E4E2DB] pt-3">
            <div className="flex items-center justify-between mb-2">
              <span className="text-[11px] font-semibold text-[#1A1C1E]">
                Recorded V2 Local Trials ({trials.length})
              </span>
              <button
                type="button"
                onClick={() => {
                  setTrials([]);
                  window.localStorage.removeItem(STORAGE_KEY_V2);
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
                    <th className="py-1 pr-2">Time</th>
                    <th className="py-1 px-2">Source &amp; Region</th>
                    <th className="py-1 px-2">Protocol</th>
                    <th className="py-1 px-2">Mapping</th>
                    <th className="py-1 px-2">Preferred</th>
                    <th className="py-1 pl-2">Notes</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-[#EAE8E2]">
                  {trials.slice(0, 10).map((rawTr) => {
                    const tr = normalizeBlindTrialRecord(rawTr);
                    const prefAlgo =
                      tr.overallPreference === 'X' ||
                      tr.overallPreference === 'Y' ||
                      tr.overallPreference === 'Z'
                        ? `${tr.overallPreference} → ${tr.snapshot.mapping[tr.overallPreference]}`
                        : tr.overallPreference ?? 'Not eval';
                    return (
                      <tr key={tr.trialId}>
                        <td className="py-1 pr-2 text-[#6B7078]">
                          {tr.submittedAtIso.slice(11, 19)}
                        </td>
                        <td className="py-1 px-2">
                          {tr.snapshot.sourceLabel.slice(0, 22)} (
                          {tr.snapshot.regionStartSec.toFixed(1)}–{tr.snapshot.regionEndSec.toFixed(1)}s)
                        </td>
                        <td className="py-1 px-2">
                          {tr.protocolInterpretation} [{tr.completeness}]
                        </td>
                        <td className="py-1 px-2">
                          X:{tr.snapshot.mapping.X} · Y:{tr.snapshot.mapping.Y} · Z:
                          {tr.snapshot.mapping.Z}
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
