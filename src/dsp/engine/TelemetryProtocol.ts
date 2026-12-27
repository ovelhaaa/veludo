/**
 * Centralized Telemetry Protocol (M1.1.1 Section 3.2)
 *
 * Single source of truth for AudioWorklet <-> Main-Thread MessagePort payloads,
 * transferable buffer field names, packed Float64 scalar indices, and packed
 * Float32 spectral buffer offsets.
 *
 * Imported directly by `VeludoWorklet.ts`, `AudioEngine.ts`, and `scripts/worklet-smoke.mjs`
 * (via `telemetrySchema.json`) so index drift or field name mismatches cannot occur.
 */

import schema from './telemetrySchema.json';
import { TelemetryMode, TimingSource } from './Diagnostics';
import { VeludoParameters } from './Parameters';

export const TELEMETRY_PROTOCOL_VERSION = schema.version;
export const TELEMETRY_POOL_SLOTS = schema.poolSlots;
export const TELEMETRY_MAX_BINS = schema.maxBins;
export const TELEMETRY_MAX_PEAKS = schema.maxDiagPeaks;
export const TELEMETRY_MAX_HARM_PROT = schema.maxDiagHarmProt;
export const SCALAR_PACKET_LEN = schema.scalarPacketLen;
export const TELEMETRY_PACKED_FLOATS = schema.packedSpectralFloats;

export const TELEMETRY_MSG_TYPES = schema.messageTypes;
export const TELEMETRY_BUFFER_FIELDS = schema.bufferFields;
export const SCALAR_INDEX = schema.scalarIndex;
export const SPECTRAL_OFFSETS = schema.spectralOffsets;

export interface WorkletInboundMessage {
  type:
    | 'setParams'
    | 'reset'
    | 'setTelemetryMode'
    | 'setTelemetryHz'
    | 'setStructuralLock'
    | 'returnBuffers'
    | 'sync';
  id?: number;
  params?: Partial<VeludoParameters>;
  mode?: TelemetryMode;
  hz?: number;
  locked?: boolean;
  spectralBuffer?: ArrayBuffer;
  scalarBuffer?: ArrayBuffer;
}

export interface WorkletDiagnosticsMessage {
  type: 'diagnostics';
  scalarBuffer: ArrayBuffer;
  spectralBuffer: ArrayBuffer | null;
  harmonicPeakCount: number;
  subHarmonicPeakCount: number;
  candidatePeakCount: number;
  harmonicProtCount: number;
  timingSource: TimingSource;
  timingAvailable: boolean;
  quantumBudgetMs: number;
  quantumDspMs: number;
  quantumTelemetryMs: number;
  quantumLastMs: number;
  quantumMaxMs: number;
  quantumDeadlineExceeded: number;
  quantumCount: number;
  droppedVisualFrames: number;
  buffersSentCount: number;
  buffersReturnedCount: number;
}

export interface WorkletSyncAckMessage {
  type: 'syncAck';
  id: number;
  params: VeludoParameters;
  telemetryMode: TelemetryMode;
  timingSource: TimingSource;
  timingAvailable: boolean;
  quantumCount: number;
  buffersSentCount: number;
  buffersReturnedCount: number;
  droppedVisualFrames: number;
}

export type WorkletOutboundMessage = WorkletDiagnosticsMessage | WorkletSyncAckMessage;
