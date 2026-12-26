import React, { useEffect, useRef, useState } from 'react';
import {
  AudioEngine,
  AudioTransportState,
} from '../../audio/AudioEngine';
import {
  FolderOpen,
  Mic,
  MicOff,
  Pause,
  Play,
  Repeat,
  Square,
  Waves,
} from 'lucide-react';

interface TransportBarProps {
  audioEngine: AudioEngine;
  transport: AudioTransportState;
  onOpenSignalLab: () => void;
  onFileLoaded: (file: File) => void;
}

function formatTime(sec: number): string {
  if (!Number.isFinite(sec) || sec < 0) return '00:00.0';
  const mins = Math.floor(sec / 60);
  const rem = sec - mins * 60;
  return `${String(mins).padStart(2, '0')}:${rem.toFixed(1).padStart(4, '0')}`;
}

export const TransportBar: React.FC<TransportBarProps> = ({
  audioEngine,
  transport,
  onOpenSignalLab,
  onFileLoaded,
}) => {
  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const [displayTime, setDisplayTime] = useState(transport.currentTimeSec);

  // Smooth playhead readout at 15 Hz only while playing (decoupled from audio thread)
  useEffect(() => {
    setDisplayTime(transport.currentTimeSec);
    if (!transport.isPlaying) return;
    const id = window.setInterval(() => {
      setDisplayTime(audioEngine.getTransportState().currentTimeSec);
    }, 66);
    return () => window.clearInterval(id);
  }, [audioEngine, transport.isPlaying, transport.currentTimeSec]);

  const progressPct =
    transport.durationSec > 0
      ? Math.max(0, Math.min(100, (displayTime / transport.durationSec) * 100))
      : 0;

  return (
    <div className="bg-[#EAE8E2] border-b border-[#D2CFC6] px-4 py-2">
      <div className="flex flex-wrap items-center justify-between gap-3">
        {/* Source Selection & File Import */}
        <div className="flex items-center gap-2">
          <input
            ref={fileInputRef}
            type="file"
            accept="audio/*,.wav,.mp3,.flac,.ogg,.m4a"
            className="hidden"
            onChange={(e) => {
              const file = e.target.files?.[0];
              if (file) {
                onFileLoaded(file);
                e.target.value = '';
              }
            }}
          />

          <button
            type="button"
            onClick={() => fileInputRef.current?.click()}
            className={`inline-flex items-center gap-1.5 px-2.5 py-1.5 text-[11px] font-medium border rounded-[2px] whitespace-nowrap shrink-0 transition-colors ${
              transport.sourceMode === 'file'
                ? 'bg-[#242629] text-[#F2F1ED] border-[#242629]'
                : 'bg-[#F3F2EE] text-[#242629] border-[#C9C6BC] hover:border-[#242629]'
            }`}
          >
            <FolderOpen className="w-3.5 h-3.5" />
            Load Audio
          </button>

          <button
            type="button"
            onClick={onOpenSignalLab}
            className={`inline-flex items-center gap-1.5 px-2.5 py-1.5 text-[11px] font-medium border rounded-[2px] whitespace-nowrap shrink-0 transition-colors ${
              transport.sourceMode === 'signal'
                ? 'bg-[#242629] text-[#F2F1ED] border-[#242629]'
                : 'bg-[#F3F2EE] text-[#242629] border-[#C9C6BC] hover:border-[#242629]'
            }`}
          >
            <Waves className="w-3.5 h-3.5" />
            Signal Lab
          </button>

          <button
            type="button"
            onClick={() => {
              if (transport.isMicActive) {
                audioEngine.stopMic();
              } else {
                audioEngine.startMic();
              }
            }}
            className={`inline-flex items-center gap-1.5 px-2.5 py-1.5 text-[11px] font-medium border rounded-[2px] whitespace-nowrap shrink-0 transition-colors ${
              transport.isMicActive
                ? 'bg-[#D9531E] text-[#FFFFFF] border-[#B84314]'
                : 'bg-[#F3F2EE] text-[#242629] border-[#C9C6BC] hover:border-[#242629]'
            }`}
          >
            {transport.isMicActive ? (
              <>
                <MicOff className="w-3.5 h-3.5" />
                Stop Live Mic
              </>
            ) : (
              <>
                <Mic className="w-3.5 h-3.5" />
                Live Input
              </>
            )}
          </button>
        </div>

        {/* Playback Transport */}
        <div className="flex items-center gap-1.5">
          <button
            type="button"
            disabled={!transport.hasBuffer || transport.isMicActive}
            onClick={() => {
              if (transport.isPlaying) {
                audioEngine.pause();
              } else {
                audioEngine.play();
              }
            }}
            className={`inline-flex items-center gap-1.5 px-3 py-1.5 text-[11px] font-semibold border rounded-[2px] whitespace-nowrap shrink-0 transition-colors disabled:opacity-40 disabled:cursor-not-allowed ${
              transport.isPlaying
                ? 'bg-[#D9531E] text-[#FFFFFF] border-[#B84314]'
                : 'bg-[#242629] text-[#F2F1ED] border-[#1A1C1F] hover:bg-[#32353A]'
            }`}
          >
            {transport.isPlaying ? (
              <>
                <Pause className="w-3.5 h-3.5" />
                Pause
              </>
            ) : (
              <>
                <Play className="w-3.5 h-3.5" />
                Play
              </>
            )}
          </button>

          <button
            type="button"
            onClick={() => audioEngine.stop()}
            aria-label="Stop playback"
            className="inline-flex items-center justify-center p-1.5 text-[#242629] bg-[#F3F2EE] border border-[#C9C6BC] rounded-[2px] hover:border-[#242629] transition-colors"
          >
            <Square className="w-3.5 h-3.5" />
          </button>

          <button
            type="button"
            onClick={() => audioEngine.setLoop(!transport.loop)}
            aria-label="Toggle loop"
            title="Loop playback"
            className={`inline-flex items-center gap-1 px-2 py-1.5 text-[11px] font-mono border rounded-[2px] whitespace-nowrap shrink-0 transition-colors ${
              transport.loop
                ? 'bg-[#242629] text-[#F2F1ED] border-[#242629]'
                : 'bg-[#F3F2EE] text-[#5B6068] border-[#C9C6BC] hover:border-[#242629]'
            }`}
          >
            <Repeat className="w-3.5 h-3.5" />
            Loop
          </button>
        </div>

        {/* Source Readout & Scrub Bar */}
        <div className="flex items-center gap-3 flex-1 min-w-[240px] max-w-[460px]">
          <div className="flex-1 flex flex-col gap-1 min-w-0">
            <div className="flex items-center justify-between gap-2 text-[11px]">
              <span className="font-medium text-[#1A1C1E] truncate">
                {transport.sourceLabel}
              </span>
              <span className="font-mono tabular-nums text-[10.5px] text-[#5B6068] shrink-0">
                {transport.isMicActive
                  ? 'LIVE STREAM'
                  : `${formatTime(displayTime)} / ${formatTime(transport.durationSec)}`}
              </span>
            </div>
            <div
              className="relative h-[6px] bg-[#D4D1C8] rounded-[1px] overflow-hidden cursor-pointer"
              onClick={(e) => {
                if (transport.isMicActive || transport.durationSec <= 0) return;
                const rect = e.currentTarget.getBoundingClientRect();
                const frac = Math.max(0, Math.min(1, (e.clientX - rect.left) / rect.width));
                audioEngine.seek(frac * transport.durationSec);
              }}
            >
              <div
                className="h-full bg-[#D9531E]"
                style={{ width: transport.isMicActive ? '100%' : `${progressPct}%` }}
              />
            </div>
          </div>

          <div className="hidden sm:flex flex-col items-end font-mono tabular-nums text-[10px] text-[#5B6068] shrink-0">
            <span>{(transport.sampleRate / 1000).toFixed(1)} kHz</span>
            <span>Mono DSP</span>
          </div>
        </div>
      </div>

      {transport.errorMessage && (
        <div className="mt-2 px-2.5 py-1.5 bg-[#3A1E17] text-[#FDE8E1] text-[11px] font-mono rounded-[2px]">
          Error: {transport.errorMessage}
        </div>
      )}
    </div>
  );
};
