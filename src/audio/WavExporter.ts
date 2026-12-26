/**
 * Pure TypeScript WAV encoder (16-bit PCM, 24-bit PCM, or 32-bit IEEE Float)
 * and browser download utility. Zero external dependencies.
 */

export type WavBitDepth = 16 | 24 | 32;

export function encodeWav(
  samples: Float32Array,
  sampleRate: number,
  bitDepth: WavBitDepth = 24
): ArrayBuffer {
  const numChannels = 1;
  const bytesPerSample = bitDepth / 8;
  const blockAlign = numChannels * bytesPerSample;
  const byteRate = sampleRate * blockAlign;
  const dataSize = samples.length * bytesPerSample;
  const buffer = new ArrayBuffer(44 + dataSize);
  const view = new DataView(buffer);

  // RIFF chunk descriptor
  writeString(view, 0, 'RIFF');
  view.setUint32(4, 36 + dataSize, true);
  writeString(view, 8, 'WAVE');

  // fmt sub-chunk
  writeString(view, 12, 'fmt ');
  view.setUint32(16, 16, true); // PCM / IEEE float fmt chunk size
  view.setUint16(20, bitDepth === 32 ? 3 : 1, true); // 3 = IEEE float, 1 = PCM
  view.setUint16(22, numChannels, true);
  view.setUint32(24, sampleRate, true);
  view.setUint32(28, byteRate, true);
  view.setUint16(32, blockAlign, true);
  view.setUint16(34, bitDepth, true);

  // data sub-chunk
  writeString(view, 36, 'data');
  view.setUint32(40, dataSize, true);

  let offset = 44;
  if (bitDepth === 32) {
    for (let i = 0; i < samples.length; i++) {
      const s = Number.isFinite(samples[i]) ? samples[i] : 0;
      view.setFloat32(offset, Math.max(-1, Math.min(1, s)), true);
      offset += 4;
    }
  } else if (bitDepth === 24) {
    for (let i = 0; i < samples.length; i++) {
      const raw = Number.isFinite(samples[i]) ? samples[i] : 0;
      const clamped = Math.max(-1, Math.min(1, raw));
      const intVal = Math.round(clamped * 8388607);
      view.setUint8(offset, intVal & 0xff);
      view.setUint8(offset + 1, (intVal >> 8) & 0xff);
      view.setUint8(offset + 2, (intVal >> 16) & 0xff);
      offset += 3;
    }
  } else {
    for (let i = 0; i < samples.length; i++) {
      const raw = Number.isFinite(samples[i]) ? samples[i] : 0;
      const clamped = Math.max(-1, Math.min(1, raw));
      const intVal = Math.round(clamped < 0 ? clamped * 32768 : clamped * 32767);
      view.setInt16(offset, intVal, true);
      offset += 2;
    }
  }

  return buffer;
}

function writeString(view: DataView, offset: number, str: string): void {
  for (let i = 0; i < str.length; i++) {
    view.setUint8(offset + i, str.charCodeAt(i));
  }
}

export function downloadWav(
  samples: Float32Array,
  sampleRate: number,
  filename: string,
  bitDepth: WavBitDepth = 24
): void {
  const wavBuffer = encodeWav(samples, sampleRate, bitDepth);
  const blob = new Blob([wavBuffer], { type: 'audio/wav' });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = filename.endsWith('.wav') ? filename : `${filename}.wav`;
  document.body.appendChild(a);
  a.click();
  document.body.removeChild(a);
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}
