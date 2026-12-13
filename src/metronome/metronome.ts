/**
 * The metronome: a click on every beat, the first of each bar stronger, with a bar counted in before Listen.
 *
 * The click is a short burst of band-passed noise, not a beep: it has no pitch, so the practice partner, which listens
 * through the same microphone the click reaches, never hears it as a note. It still makes a burst of new energy, like
 * an attack, so the listener is told when each click sounds and looks past it (`Segmenter.click`).
 *
 * Clicks are scheduled ahead on the audio clock (a timer wakes every 25 ms and books the next 120 ms), so they keep
 * time even when the page is busy drawing. `clickSamples` is DOM-free, so the Node check mixes the same click into its
 * synthetic takes.
 */

/** How a piece's bar divides into beats: 4/4 is four quarter beats, 6/8 two dotted-quarter beats. */
export interface Meter {
  /** Beats in a bar. */
  beats: number
  /** Length of a beat in quarter notes: 1 for a quarter, 1.5 for a dotted quarter, 0.5 for an eighth, 2 for a half. */
  beatQuarters: number
}

export const DEFAULT_METER: Meter = { beats: 4, beatQuarters: 1 }
export const MIN_BPM = 30
export const MAX_BPM = 240

/**
 * The first time signature in a MusicXML file, as beats: compound meters (6/8, 9/8, 12/8, 6/4) count in dotted beats,
 * as players count them; the rest count in the lower number's note value (3/4 in quarters, 2/2 in halves).
 */
export function readMeter(xml: string): Meter {
  const m = /<time\b[^>]*>\s*<beats>\s*(\d+)\s*<\/beats>\s*<beat-type>\s*(\d+)\s*<\/beat-type>/.exec(xml)
  if (!m) return DEFAULT_METER
  const count = Number(m[1])
  const unit = Number(m[2])
  if (!(count > 0 && unit > 0)) return DEFAULT_METER
  const unitQuarters = 4 / unit
  if (count % 3 === 0 && count > 3 && unit >= 4) return { beats: count / 3, beatQuarters: unitQuarters * 3 }
  return { beats: count, beatQuarters: unitQuarters }
}

const BEAT_UNITS: Record<string, number> = { whole: 4, half: 2, quarter: 1, eighth: 0.5, '16th': 0.25 }

/**
 * The piece's first tempo in beats a minute, for `meter`'s beat: from its metronome mark (♩ = 60, ♩. = 72), else from
 * a `<sound tempo>` (quarters a minute), else null.
 */
export function readTempo(xml: string, meter: Meter): number | null {
  const mark = /<metronome\b[^>]*>([\s\S]*?)<\/metronome>/.exec(xml)?.[1]
  if (mark) {
    const unit = /<beat-unit>\s*([a-z0-9]+)\s*<\/beat-unit>/.exec(mark)?.[1]
    const dotted = /<beat-unit-dot\s*\/>/.test(mark)
    const perMinute = Number(/<per-minute>\s*([\d.]+)/.exec(mark)?.[1])
    const quarters = unit ? BEAT_UNITS[unit] : undefined
    if (quarters && perMinute > 0) return clampBpm((perMinute * quarters * (dotted ? 1.5 : 1)) / meter.beatQuarters)
  }
  const sound = Number(/<sound\b[^>]*\btempo="([\d.]+)"/.exec(xml)?.[1])
  return sound > 0 ? clampBpm(sound / meter.beatQuarters) : null
}

export const clampBpm = (bpm: number) => Math.round(Math.max(MIN_BPM, Math.min(MAX_BPM, bpm)))

/** The beat as a note sign, for "♩ = 60": ♩, ♩., ♪, 𝅗𝅥, … */
export function beatSign(meter: Meter): string {
  const q = meter.beatQuarters
  const dotted = Math.abs(q / 1.5 - Math.round(q / 1.5)) < 1e-6 && ![1, 2, 4].includes(q)
  const plain = dotted ? q / 1.5 : q
  const sign = plain >= 4 ? '𝅝' : plain >= 2 ? '𝅗𝅥' : plain >= 1 ? '♩' : plain >= 0.5 ? '♪' : '𝅘𝅥𝅯'
  return dotted ? `${sign}.` : sign
}

const CLICK_SECONDS = 0.035

/**
 * One click: noise through a band-pass filter, dying away in a few milliseconds. The bar's first beat is brighter and
 * louder. Seeded, so the same click every time.
 */
export function clickSamples(sampleRate: number, accent: boolean): Float32Array {
  const n = Math.round(CLICK_SECONDS * sampleRate)
  const out = new Float32Array(n)
  // RBJ band-pass, constant peak gain
  const f0 = accent ? 2600 : 1700
  const q = 1.4
  const w = (2 * Math.PI * Math.min(f0, sampleRate * 0.45)) / sampleRate
  const alpha = Math.sin(w) / (2 * q)
  const a0 = 1 + alpha
  const b0 = alpha / a0
  const b2 = -alpha / a0
  const a1 = (-2 * Math.cos(w)) / a0
  const a2 = (1 - alpha) / a0
  let x1 = 0, x2 = 0, y1 = 0, y2 = 0
  let seed = accent ? 0x5e6e0 : 0x5e6e1
  const random = () => {
    seed = (seed * 1664525 + 1013904223) >>> 0
    return seed / 4294967296 - 0.5
  }
  const gain = accent ? 1.6 : 1
  const decay = 0.006 * sampleRate // ~6 ms
  let peak = 0
  for (let i = 0; i < n; i++) {
    const x = random() * Math.exp(-i / decay)
    const y = b0 * x + b2 * x2 - a1 * y1 - a2 * y2
    x2 = x1
    x1 = x
    y2 = y1
    y1 = y
    out[i] = y
    peak = Math.max(peak, Math.abs(y))
  }
  for (let i = 0; i < n; i++) out[i] = (out[i] / peak) * 0.5 * gain
  return out
}

export interface Beat {
  /** Beats from the start, the count-in included. */
  index: number
  /** Beat in the bar, from 0. */
  inBar: number
  /** Whether it is part of the counted-in bar. */
  countIn: boolean
  /** When it sounds, on the audio context's clock (seconds). */
  time: number
}

let shared: AudioContext | null = null

/**
 * The audio context the metronome and the practice partner share, so a click and the sound captured with it are on one
 * clock and the listener knows when each click reaches the microphone. Made on first use (in a click, as browsers ask)
 * and kept open.
 */
export function sharedAudio(): AudioContext {
  if (!shared || shared.state === 'closed') shared = new AudioContext({ latencyHint: 'interactive' })
  return shared
}

const LOOKAHEAD = 0.12 // seconds of clicks booked ahead
const WAKE_MS = 25

export class Metronome {
  bpm = 60
  meter: Meter = DEFAULT_METER
  /** Clicks you hear; off, the beat is only shown. */
  sound = true
  volume = 0.8
  /** Every beat as it is booked, ahead of time: for the listener, which needs to know about each click. */
  onSchedule: (beat: Beat) => void = () => {}
  /** Every beat as it sounds (near enough: on the next animation frame after), for a light that pulses with it. */
  onBeat: (beat: Beat) => void = () => {}
  /** It stopped by itself, after a count-in alone. */
  onStop: () => void = () => {}

  private context: AudioContext | null = null
  private gain: GainNode | null = null
  private buffers: { accent: AudioBuffer; plain: AudioBuffer } | null = null
  private timer = 0
  private raf = 0
  private next: Beat | null = null
  private booked: Beat[] = []
  private lastTime = 0
  private countInBeats = 0
  private countInOnly = false

  get running() {
    return this.context !== null
  }

  /** Seconds a beat lasts at the current tempo. */
  get beatSeconds() {
    return 60 / this.bpm
  }

  /**
   * Start clicking, `countIn` bars first, on the audio clock the listener shares (`sharedAudio`); with `countInOnly`,
   * stop after them. `at` is when the first beat sounds (default: just after now).
   */
  async start(options: { countIn?: number; countInOnly?: boolean; at?: number } = {}) {
    this.stop()
    const context = sharedAudio()
    this.context = context
    await context.resume()
    if (this.context !== context) return
    this.buffers = {
      accent: this.buffer(context, true),
      plain: this.buffer(context, false),
    }
    this.gain = context.createGain()
    this.gain.gain.value = this.volume
    this.gain.connect(context.destination)
    this.countInBeats = Math.max(0, Math.round(options.countIn ?? 0)) * this.meter.beats
    this.countInOnly = !!options.countInOnly && this.countInBeats > 0
    this.next = { index: 0, inBar: 0, countIn: this.countInBeats > 0, time: options.at ?? context.currentTime + 0.08 }
    this.booked = []
    this.schedule()
    this.timer = window.setInterval(() => this.schedule(), WAKE_MS)
    const pulse = () => {
      this.raf = requestAnimationFrame(pulse)
      const now = context.currentTime - (context.outputLatency || 0)
      while (this.booked.length && this.booked[0].time <= now) this.onBeat(this.booked.shift()!)
      // after a count-in alone, stop once its last beat has had its moment
      if (!this.next && !this.booked.length && now > this.lastTime + this.beatSeconds * 0.5) {
        this.stop()
        this.onStop()
      }
    }
    this.raf = requestAnimationFrame(pulse)
  }

  stop() {
    clearInterval(this.timer)
    cancelAnimationFrame(this.raf)
    this.gain?.disconnect()
    this.gain = null
    this.context = null
    this.next = null
    this.booked = []
  }

  /** Change the tempo while running: the next beat comes at the new spacing from the last one. */
  setBpm(bpm: number) {
    const before = this.beatSeconds
    this.bpm = clampBpm(bpm)
    if (this.next && this.context) {
      const last = this.next.time - before
      this.next.time = Math.max(this.context.currentTime + 0.02, last + this.beatSeconds)
    }
  }

  setVolume(volume: number) {
    this.volume = volume
    if (this.gain) this.gain.gain.value = volume
  }

  private buffer(context: AudioContext, accent: boolean) {
    const samples = clickSamples(context.sampleRate, accent)
    const buffer = context.createBuffer(1, samples.length, context.sampleRate)
    buffer.copyToChannel(samples as Float32Array<ArrayBuffer>, 0)
    return buffer
  }

  private schedule() {
    const context = this.context
    if (!context || !this.next || !this.buffers || !this.gain) return
    while (this.next && this.next.time < context.currentTime + LOOKAHEAD) {
      const beat: Beat = this.next
      if (this.sound) {
        const node = context.createBufferSource()
        node.buffer = beat.inBar === 0 ? this.buffers.accent : this.buffers.plain
        node.connect(this.gain)
        node.start(Math.max(beat.time, context.currentTime))
        this.onSchedule(beat)
      }
      this.booked.push(beat)
      this.lastTime = beat.time
      const index: number = beat.index + 1
      if (this.countInOnly && index >= this.countInBeats) {
        this.next = null
        return
      }
      this.next = {
        index,
        inBar: index % this.meter.beats,
        countIn: index < this.countInBeats,
        time: beat.time + this.beatSeconds,
      }
    }
  }
}

/** A tempo from taps: the median gap of the last few, once there are three taps less than two seconds apart. */
export class TapTempo {
  private taps: number[] = []

  tap(now = performance.now() / 1000): number | null {
    if (this.taps.length && now - this.taps[this.taps.length - 1] > 2) this.taps = []
    this.taps.push(now)
    if (this.taps.length > 6) this.taps.shift()
    if (this.taps.length < 3) return null
    const gaps = this.taps.slice(1).map((t, i) => t - this.taps[i]).sort((a, b) => a - b)
    return clampBpm(60 / gaps[Math.floor(gaps.length / 2)])
  }
}
