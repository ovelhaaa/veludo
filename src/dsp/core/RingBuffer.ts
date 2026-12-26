/**
 * Pre-allocated fixed-capacity RingBuffer and FixedDelayLine for real-time audio DSP.
 * Zero heap allocations after construction.
 */

export class RingBuffer {
  public readonly capacity: number;
  private readonly buffer: Float32Array;
  private writeIndex: number = 0;
  private readIndex: number = 0;
  private count: number = 0;

  constructor(capacity: number) {
    if (capacity < 1) {
      throw new Error(`RingBuffer capacity must be >= 1, got ${capacity}`);
    }
    this.capacity = capacity;
    this.buffer = new Float32Array(capacity);
  }

  public get availableRead(): number {
    return this.count;
  }

  public get availableWrite(): number {
    return this.capacity - this.count;
  }

  public clear(): void {
    this.buffer.fill(0);
    this.writeIndex = 0;
    this.readIndex = 0;
    this.count = 0;
  }

  public pushSample(sample: number): boolean {
    if (this.count >= this.capacity) {
      return false;
    }
    this.buffer[this.writeIndex] = sample;
    this.writeIndex++;
    if (this.writeIndex >= this.capacity) {
      this.writeIndex = 0;
    }
    this.count++;
    return true;
  }

  public popSample(): number {
    if (this.count === 0) {
      return 0.0;
    }
    const v = this.buffer[this.readIndex];
    this.readIndex++;
    if (this.readIndex >= this.capacity) {
      this.readIndex = 0;
    }
    this.count--;
    return v;
  }

  public pushBlock(input: Float32Array, offset: number, length: number): number {
    let written = 0;
    const cap = this.capacity;
    while (written < length && this.count < cap) {
      this.buffer[this.writeIndex] = input[offset + written];
      this.writeIndex++;
      if (this.writeIndex >= cap) {
        this.writeIndex = 0;
      }
      this.count++;
      written++;
    }
    return written;
  }

  public popBlock(output: Float32Array, offset: number, length: number): number {
    let read = 0;
    const cap = this.capacity;
    while (read < length && this.count > 0) {
      output[offset + read] = this.buffer[this.readIndex];
      this.readIndex++;
      if (this.readIndex >= cap) {
        this.readIndex = 0;
      }
      this.count--;
      read++;
    }
    return read;
  }
}

/**
 * Sample-accurate fixed integer delay line for aligning dry/wet mix and Delta Listen
 * to the exact algorithmic latency of the STFT pipeline.
 */
export class FixedDelayLine {
  public readonly delaySamples: number;
  private readonly buffer: Float32Array;
  private pos: number = 0;

  constructor(delaySamples: number) {
    this.delaySamples = Math.max(0, Math.floor(delaySamples));
    this.buffer = new Float32Array(Math.max(1, this.delaySamples));
  }

  public clear(): void {
    this.buffer.fill(0);
    this.pos = 0;
  }

  public processSample(input: number): number {
    if (this.delaySamples === 0) {
      return input;
    }
    const delayed = this.buffer[this.pos];
    this.buffer[this.pos] = input;
    this.pos++;
    if (this.pos >= this.delaySamples) {
      this.pos = 0;
    }
    return delayed;
  }
}
