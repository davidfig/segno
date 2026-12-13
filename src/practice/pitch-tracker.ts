/**
 * Audio → pitch frames: a ring buffer of the (downsampled) input, read every hop with YIN and an RMS level.
 *
 * At ~24 kHz a 2048-sample window is 85 ms and reaches a five-string bass's low B (31 Hz, a period of ~780 samples);
 * a 512-sample hop gives a frame every ~21 ms. Besides the window's RMS, each frame has the level of its middle hop
 * alone, short enough to show the brief dip of a quick bow change, which the full window smooths over. No DOM: it runs
 * in Node for the checks.
 */
import { ChromaAnalyser, type Chroma } from './chroma'
import { yin } from './yin'

export interface Frame {
  /** Seconds from the start of the input, at the middle of the window. */
  time: number
  /** Hz, or null when unvoiced. */
  frequency: number | null
  confidence: number
  rms: number
  /** RMS over the middle hop of the window only (~21 ms): sharp enough to see the dip of a quick bow change. */
  level: number
  /** How much of each note name the window holds (see chroma.ts), for what YIN can't read. */
  chroma: Chroma
  /** New energy since the frame before, across the spectrum (see ChromaAnalyser.flux): high at an attack. */
  flux: number
}

export interface TrackerOptions {
  window?: number
  hop?: number
  minFreq?: number
  maxFreq?: number
  /** See YinOptions.giveUp. */
  giveUp?: number
  /** Whether frames carry chroma and flux (the tuner doesn't use them). Default true. */
  chroma?: boolean
}

export class PitchTracker {
  readonly sampleRate: number
  readonly window: number
  readonly hop: number
  private minFreq: number
  private maxFreq: number
  private ring: Float32Array
  private frame: Float32Array
  private giveUp: number | undefined
  private chroma: ChromaAnalyser | null
  /** Samples received so far. */
  private received = 0
  /** Samples received when the next frame is due. */
  private due: number

  constructor(sampleRate: number, options: TrackerOptions = {}) {
    this.sampleRate = sampleRate
    this.window = options.window ?? 2048
    this.hop = options.hop ?? 512
    this.minFreq = options.minFreq ?? 28
    this.maxFreq = options.maxFreq ?? 2000
    this.ring = new Float32Array(this.window)
    this.frame = new Float32Array(this.window)
    this.giveUp = options.giveUp
    this.chroma = options.chroma === false ? null : new ChromaAnalyser(this.window)
    this.due = this.window
  }

  /** Add samples; returns the frames that became due. */
  push(samples: Float32Array): Frame[] {
    const frames: Frame[] = []
    const size = this.window
    for (let i = 0; i < samples.length; i++) {
      this.ring[this.received % size] = samples[i]
      this.received++
      if (this.received === this.due) {
        frames.push(this.analyse())
        this.due += this.hop
      }
    }
    return frames
  }

  private analyse(): Frame {
    const size = this.window
    const start = this.received % size // the oldest sample
    this.frame.set(this.ring.subarray(start))
    this.frame.set(this.ring.subarray(0, start), size - start)
    let sum = 0
    for (let i = 0; i < size; i++) sum += this.frame[i] * this.frame[i]
    const rms = Math.sqrt(sum / size)
    const from = (size - this.hop) >> 1
    let near = 0
    for (let i = from; i < from + this.hop; i++) near += this.frame[i] * this.frame[i]
    const level = Math.sqrt(near / this.hop)
    const time = (this.received - size / 2) / this.sampleRate
    if (rms < 1e-4) return { time, frequency: null, confidence: 0, rms, level, chroma: new Float32Array(12), flux: 0 }
    const { minFreq, maxFreq, giveUp } = this
    const { frequency, confidence } = yin(this.frame, this.sampleRate, { minFreq, maxFreq, giveUp })
    if (!this.chroma) return { time, frequency, confidence, rms, level, chroma: new Float32Array(12), flux: 0 }
    const chroma = this.chroma.analyse(this.frame, this.sampleRate)
    return { time, frequency, confidence, rms, level, chroma, flux: this.chroma.flux }
  }
}

export const midiOf = (hz: number) => 69 + 12 * Math.log2(hz / 440)
