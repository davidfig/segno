/**
 * AudioWorklet: downsample the input to ~24 kHz and post it to the main thread in blocks, where the pitch tracker
 * runs, and say once when the first sample was heard. Kept import-free: worklet module graphs are the least portable part of the platform.
 */

declare class AudioWorkletProcessor {
  readonly port: MessagePort
  constructor(options?: { processorOptions?: unknown })
}
declare const currentTime: number
declare function registerProcessor(name: string, processor: new (options?: { processorOptions?: unknown }) => AudioWorkletProcessor): void

const BLOCK = 1024 // output samples per message, ~43 ms at 24 kHz

class CaptureProcessor extends AudioWorkletProcessor {
  private factor: number
  private sum = 0
  private count = 0
  private out = new Float32Array(BLOCK)
  private filled = 0
  private started = false

  constructor(options?: { processorOptions?: unknown }) {
    super(options)
    this.factor = Math.max(1, (options?.processorOptions as { factor?: number } | undefined)?.factor ?? 1)
  }

  process(inputs: Float32Array[][]) {
    const channel = inputs[0]?.[0]
    if (!channel) return true
    if (!this.started) {
      // when the first sample was heard, so the main thread can line captured sound up with the metronome's clicks
      this.started = true
      this.port.postMessage({ start: currentTime })
    }
    for (let i = 0; i < channel.length; i++) {
      // average `factor` samples into one: a box filter, enough against aliasing for pitch
      this.sum += channel[i]
      if (++this.count < this.factor) continue
      this.out[this.filled++] = this.sum / this.factor
      this.sum = 0
      this.count = 0
      if (this.filled === BLOCK) {
        this.port.postMessage(this.out, [this.out.buffer])
        this.out = new Float32Array(BLOCK)
        this.filled = 0
      }
    }
    return true
  }
}

registerProcessor('segno-capture', CaptureProcessor)

export {}
