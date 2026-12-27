/**
 * The metronome: a click on every beat, the first of each bar stronger, with a bar counted in before Listen.
 *
 * It follows the music's notation bar by bar (`bar-map.ts`): each bar's time signature, a pickup's few beats (the last
 * of its bar, so not accented), and the tempo marks, as a share of the player's own tempo: set ♩ = 60 where the score
 * marks ♩ = 120, and a later ♩ = 90 plays at 45. It doesn't slow for a rit. With Listen it is moved to where the
 * player is when they go somewhere else (`moveTo`), after a repeat or a jump. Past the last bar it clicks on in that
 * bar's meter until it is stopped: the player may be repeating, or a little behind.
 *
 * The click is a short burst of band-passed noise, not a beep: it has no pitch, so the practice partner, which listens
 * through the same microphone the click reaches, never hears it as a note. It still makes a burst of new energy, like
 * an attack, so the listener is told when each click sounds and looks past it (`Segmenter.click`).
 *
 * Clicks are scheduled ahead on the audio clock (a timer wakes every 25 ms and books the next 120 ms), so they keep
 * time even when the page is busy drawing. `clickSamples` is DOM-free, so the Node check mixes the same click into its
 * synthetic takes.
 */
import type { BarInfo } from './bar-map'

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
 * A time signature as beats, as players count them: compound meters (6/8, 9/8, 12/8, 6/4) in dotted beats, the rest in
 * the lower number's note value (3/4 in quarters, 2/2 in halves, 5/8 in eighths).
 */
export function meterOf(count: number, unit: number): Meter {
  if (!(count > 0 && unit > 0)) return DEFAULT_METER
  const unitQuarters = 4 / unit
  if (count % 3 === 0 && count > 3 && unit >= 4) return { beats: count / 3, beatQuarters: unitQuarters * 3 }
  return { beats: count, beatQuarters: unitQuarters }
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
  /** The bar (index into the bar map, 0 for the first), or -1 in the count-in. */
  bar: number
  /** Beat in the bar's meter, from 0: the first is accented. A pickup starts on a later one. */
  inBar: number
  /** Beats in the bar's meter, and the beat's length in quarters. */
  meter: Meter
  /** Whether it is part of the counted-in bar. */
  countIn: boolean
  /** When it sounds, on the audio context's clock (seconds). */
  time: number
  /** How long it lasts, seconds. */
  seconds: number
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

const MOVE_BEATS = 1.5 // beats the player is from where the metronome is before it moves there
const LOOKAHEAD = 0.12 // seconds of clicks booked ahead
const WAKE_MS = 25

/**
 * Where the next beat is: a bar of the map and a beat of it (counted from the bar's first, not the meter's). Past the
 * end of the music the bar is `bars.length`, and its beats go on without end.
 */
interface Place {
  bar: number
  beat: number
}

export class Metronome {
  private _bars: BarInfo[] = []
  /** The music's bars; with none, bars of `meter` without end. */
  get bars(): BarInfo[] {
    return this._bars
  }
  set bars(bars: BarInfo[]) {
    this._bars = bars
    this.starts = []
  }
  /** With no bars, or when `ownMeter` is set: the beats of every bar. */
  meter: Meter = DEFAULT_METER
  /** Count this meter in every bar instead of the score's (the player's choice). */
  ownMeter = false
  /** Quarter notes a minute where the score marks its first tempo (or everywhere, if it marks none). */
  qpm = 60
  /** Clicks you hear; off, the beat is only shown. */
  sound = true
  volume = 0.8
  /** Only the count-in is heard: after it the beats are kept, unheard, so that turning it off again clicks on in time. */
  quiet = false
  /** The count-in isn't heard either: stopped from the panel during it. */
  muted = false
  /** Every beat as it is booked, ahead of time: for the listener, which needs to know about each click. */
  onSchedule: (beat: Beat) => void = () => {}
  /** Every beat as it is booked, heard or not: from then on its time is fixed. */
  onBook: (beat: Beat) => void = () => {}
  /** Every beat as it sounds (near enough: on the next animation frame after), for a light that pulses with it. */
  onBeat: (beat: Beat) => void = () => {}
  /** It stopped by itself, after a count-in alone. */
  onStop: () => void = () => {}

  private context: AudioContext | null = null
  private gain: GainNode | null = null
  private buffers: { accent: AudioBuffer; plain: AudioBuffer } | null = null
  private timer = 0
  private raf = 0
  /** Counts starts and stops, so a start still waiting for the audio can tell it was overtaken. */
  private turn = 0
  /** The next beat to book: its time, and its place (null in the count-in). */
  private next: { index: number; time: number; place: Place | null; countIn: number } | null = null
  private booked: Beat[] = []
  private last: Beat | null = null
  private countInOnly = false
  /** The first beat after the count-in: when it sounds, on the audio clock, and its place in quarters. */
  downbeat: { time: number; q: number; bar: number } | null = null
  private startBar = 0
  private starts: number[] = []

  get running() {
    return this.context !== null
  }

  /** Running and heard (or shown): not while it only keeps the beat after a quiet count-in. */
  get active() {
    return this.running && !this.muted && !(this.quiet && !this.countingIn)
  }

  /** Running, and still before the first beat after the count-in (if any) has sounded. */
  get countingIn() {
    return this.running && (!this.last || this.last.countIn)
  }

  /** Whether the bars come from the score. */
  private get scored() {
    return this.bars.length > 0 && !this.ownMeter
  }

  /** The bar the metronome is in (the one sounding, or where it starts), as an index into the bar map. */
  get bar(): number {
    const last = this.last
    const bar = last && last.bar >= 0 ? last.bar : this.startBar
    return this.bars.length ? Math.min(bar, this.bars.length - 1) : bar
  }

  /** The score's tempo marks as a share of the first: 1 where nothing else is marked. */
  private ratio(bar: number): number {
    if (!this.scored) return 1
    const first = this.bars[0]?.qpm
    const here = this.bars[Math.max(0, Math.min(bar, this.bars.length - 1))]?.qpm
    return first && here ? here / first : 1
  }

  meterAt(bar: number): Meter {
    if (!this.scored) return this.meter
    return this.bars[Math.max(0, Math.min(bar, this.bars.length - 1))].meter
  }

  /** Quarters a minute in `bar`. */
  qpmAt(bar: number): number {
    return this.qpm * this.ratio(bar)
  }

  /** Beats a minute in `bar` (in its meter's beat), as the player hears it. */
  bpmAt(bar: number): number {
    return (this.qpm * this.ratio(bar)) / this.meterAt(bar).beatQuarters
  }

  /** Beats a minute the score marks in `bar`, in its meter's beat, or null if it marks no tempo. */
  markedBpmAt(bar: number): number | null {
    if (!this.scored) return null
    const qpm = this.bars[Math.max(0, Math.min(bar, this.bars.length - 1))]?.qpm
    return qpm ? qpm / this.meterAt(bar).beatQuarters : null
  }

  /** Seconds a beat lasts in the bar the metronome is in. */
  get beatSeconds() {
    return 60 / this.bpmAt(this.bar)
  }

  /** Set the tempo as beats a minute in `bar` (default: the bar it is in); the rest of the music keeps its proportions. */
  setBpm(bpm: number, bar = this.bar) {
    const target = Math.max(MIN_BPM, Math.min(MAX_BPM, bpm))
    this.qpm = (target * this.meterAt(bar).beatQuarters) / this.ratio(bar)
    // running: the next beat comes at the new spacing from the last one
    if (this.next && this.context && this.last) {
      const seconds = this.beatLength(this.last.bar >= 0 ? this.last.bar : this.startBar)
      this.next.time = Math.max(this.context.currentTime + 0.02, this.last.time + seconds)
      const left = this.next.countIn - this.next.index
      if (left >= 0 && this.downbeat) this.downbeat.time = this.next.time + left * seconds
    }
  }

  /** Where to start, when not running: a bar index. */
  setStart(bar: number) {
    this.startBar = Math.max(0, this.scored ? Math.min(bar, this.bars.length - 1) : bar)
    if (!this.running) this.last = null
  }

  /**
   * Start clicking at the start bar, `countIn` bars first, on the audio clock the listener shares (`sharedAudio`); with
   * `countInOnly`, stop after them; with `quiet`, keep the beat after them without a sound.
   */
  async start(options: { countIn?: number; countInOnly?: boolean; quiet?: boolean } = {}) {
    this.stop()
    this.quiet = !!options.quiet
    const context = sharedAudio()
    this.context = context
    const turn = this.turn
    await context.resume()
    if (this.turn !== turn) return
    this.buffers = {
      accent: this.buffer(context, true),
      plain: this.buffer(context, false),
    }
    this.gain = context.createGain()
    this.gain.gain.value = this.volume
    this.gain.connect(context.destination)
    // a bar counted in, up to the start bar's first beat: a pickup's own bar, or a whole one first if that leaves too few
    const lead = this.scored ? this.bars[this.startBar].firstBeat : 0
    const countIn = options.countIn ? (lead >= 2 ? lead : this.meterAt(this.startBar).beats + lead) : 0
    this.countInOnly = !!options.countInOnly && countIn > 0
    const place = countIn ? null : this.firstPlace(this.startBar)
    const time = context.currentTime + 0.08
    this.next = { index: 0, time, place, countIn }
    const first = this.scored ? this.bars[this.startBar] : null
    this.downbeat = {
      time: time + countIn * this.beatLength(this.startBar),
      q: this.barStart(this.startBar) + (first ? first.firstBeat * first.meter.beatQuarters - first.offset : 0),
      bar: this.barStart(this.startBar),
    }
    this.booked = []
    this.last = null
    this.schedule()
    this.timer = window.setInterval(() => this.schedule(), WAKE_MS)
    const pulse = () => {
      this.raf = requestAnimationFrame(pulse)
      const now = context.currentTime - (context.outputLatency || 0)
      while (this.booked.length && this.booked[0].time <= now) {
        this.last = this.booked.shift()!
        this.onBeat(this.last)
      }
      // after a count-in alone, stop once the last beat has had its moment
      if (!this.next && !this.booked.length && (!this.last || now > this.last.time + this.last.seconds * 0.5)) {
        this.stop()
        this.onStop()
      }
    }
    this.raf = requestAnimationFrame(pulse)
  }

  stop() {
    this.turn++
    this.quiet = this.muted = false
    clearInterval(this.timer)
    cancelAnimationFrame(this.raf)
    this.gain?.disconnect()
    this.gain = null
    this.context = null
    this.downbeat = null
    this.next = null
    this.booked = []
    this.last = null
  }

  /** Quarters from the start of the music to the start of `bar`. */
  barStart(bar: number): number {
    if (this.starts.length !== this.bars.length + 1) {
      this.starts = [0]
      for (let b = 0; b < this.bars.length; b++) this.starts.push(this.starts[b] + this.barQuarters(b))
    }
    return this.starts[Math.max(0, Math.min(bar, this.bars.length))]
  }

  /**
   * The player is at `quarters` from the start of the music (as `barStart` counts) at `time` on the audio clock: when
   * that is somewhere else (a repeat, a jump back, a skip), carry on from there, on the same beat grid. Playing a little
   * ahead of or behind the clicks changes nothing: that is the player's to fix, not the metronome's.
   */
  moveTo(quarters: number, time: number) {
    const next = this.next
    if (!next || !this.scored || next.countIn > next.index) return
    let b = 0
    while (b + 1 < this.bars.length && this.barStart(b + 1) <= quarters) b++
    // where the player will be at the next beat, at the tempo of the bar they are in
    const ahead = ((next.time - time) * this.qpm * this.ratio(b)) / 60
    const at = quarters + ahead
    if (next.place) {
      const { bar, beat } = next.place
      const nb = bar < this.bars.length ? this.bars[bar] : { firstBeat: 0, offset: 0, meter: this.meterAt(bar) }
      const here = this.barStart(bar) + (nb.firstBeat + beat) * nb.meter.beatQuarters - nb.offset
      if (Math.abs(at - here) < MOVE_BEATS * this.meterAt(b).beatQuarters) return
    }
    let pos = at - this.barStart(b)
    while (b < this.bars.length && pos >= this.barQuarters(b) - 1e-6) {
      pos -= this.barQuarters(b)
      b++
    }
    if (b >= this.bars.length) return
    const info = this.bars[b]
    const beat = Math.max(0, Math.round((info.offset + pos) / info.meter.beatQuarters) - info.firstBeat)
    next.place = beat >= info.beats ? this.firstPlace(b + 1) : { bar: b, beat }
  }

  setVolume(volume: number) {
    this.volume = volume
    if (this.gain) this.gain.gain.value = volume
  }

  private barQuarters(bar: number) {
    return this.bars[bar].quarters
  }

  private beatLength(bar: number) {
    return 60 / this.bpmAt(bar)
  }

  /** The first beat at or after the start of `bar` (a pickup with no beat in it has none), or past the end. */
  private firstPlace(bar: number): Place {
    if (this.scored) while (bar < this.bars.length && this.bars[bar].beats === 0) bar++
    return { bar, beat: 0 }
  }

  private buffer(context: AudioContext, accent: boolean) {
    const samples = clickSamples(context.sampleRate, accent)
    const buffer = context.createBuffer(1, samples.length, context.sampleRate)
    buffer.copyToChannel(samples as Float32Array<ArrayBuffer>, 0)
    return buffer
  }

  /** The beat at `next`, and the one after it. */
  private beatAt(next: NonNullable<Metronome['next']>): Beat {
    const counting = next.index < next.countIn
    if (counting || !next.place) {
      const meter = this.meterAt(this.startBar)
      return { index: next.index, bar: -1, inBar: next.index % meter.beats, meter, countIn: true, time: next.time, seconds: this.beatLength(this.startBar) }
    }
    const { bar, beat } = next.place
    const meter = this.meterAt(bar)
    if (!this.scored) return { index: next.index, bar, inBar: beat % meter.beats, meter, countIn: false, time: next.time, seconds: this.beatLength(bar) }
    // past the end of the music: whole bars of the last bar's meter
    if (bar >= this.bars.length) return { index: next.index, bar: this.bars.length - 1, inBar: beat % meter.beats, meter, countIn: false, time: next.time, seconds: this.beatLength(bar) }
    // the beat lasts to the next one, or to the bar's end when that comes sooner (a bar short of its meter)
    const info = this.bars[bar]
    const at = (info.firstBeat + beat) * meter.beatQuarters
    const until = Math.min(at + meter.beatQuarters, info.offset + info.quarters)
    const seconds = this.beatLength(bar) * Math.max(0.25, (until - at) / meter.beatQuarters)
    // (in a multi-bar rest, the beats of each of its bars in turn)
    return { index: next.index, bar, inBar: (info.firstBeat + beat) % meter.beats, meter, countIn: false, time: next.time, seconds }
  }

  private schedule() {
    const context = this.context
    if (!context || !this.buffers || !this.gain) return
    while (this.next && this.next.time < context.currentTime + LOOKAHEAD) {
      const next = this.next
      const beat = this.beatAt(next)
      if (this.sound && !this.muted && (beat.countIn || !this.quiet)) {
        const node = context.createBufferSource()
        node.buffer = beat.inBar === 0 ? this.buffers.accent : this.buffers.plain
        node.connect(this.gain)
        node.start(Math.max(beat.time, context.currentTime))
        this.onSchedule(beat)
      }
      this.booked.push(beat)
      this.onBook(beat)
      const index = next.index + 1
      if (beat.countIn) {
        if (index < next.countIn) next.place = null
        else if (this.countInOnly) {
          this.next = null
          return
        } else {
          next.place = this.firstPlace(this.startBar)
        }
      } else {
        const { bar, beat: b } = next.place!
        const beats = this.scored && bar < this.bars.length ? this.bars[bar].beats : Infinity
        next.place = b + 1 < beats ? { bar, beat: b + 1 } : this.firstPlace(bar + 1)
      }
      next.index = index
      next.time = beat.time + beat.seconds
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
