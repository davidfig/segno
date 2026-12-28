/**
 * The tuner's ear: samples → the note being played and how far it is from true. No DOM, so `pnpm tuner:check` runs it
 * in Node. Uses the practice partner's pitch tracker, steadied: each reading is the median of the last few frames,
 * and the note named doesn't change until the pitch is clearly nearer another one.
 *
 * A note is hard to start and easy to keep. It starts on a few clear frames in a row; once sounding, it carries on
 * through frames that are weaker (a soft or breathy tone, a bow change, a note held away from the microphone) as long
 * as they stay near its pitch, and it ends only after a fifth of a second without one. Each frame is held against the
 * one before rather than against the note's median, so a slide or a turn of a peg is followed as it goes rather than
 * read as a string of new notes.
 *
 * The tracker runs at ~24 kHz, where a high note's period is too few samples to measure to a cent (or to find at all
 * in a bright tone), so high notes are read again from the input as it came, usually 48 kHz. Looking only for short
 * periods makes that second reading cheap.
 */
import { PitchTracker, type Frame } from '../practice/pitch-tracker'
import { yin } from '../practice/yin'

export interface Reading {
  /** The sounding note, as a MIDI number (concert pitch). */
  midi: number
  /** How far the pitch is from that note: negative is flat, positive sharp. */
  cents: number
  hz: number
}

const MIN_HZ = 28 // a five-string bass's low B is 31 Hz
const MAX_HZ = 4500 // a piccolo's top C is 4186 Hz
const TRACKER_RATE = 24000
const HIGH_HZ = 600 // notes above this are read at the full rate
const HIGH_WINDOW = 2048
// how clear and how loud a frame must be to start a note, and to keep one going (RMS; full scale is 1)
const START_SURE = 0.8
const START_LEVEL = 0.0005
const KEEP_SURE = 0.5
const KEEP_LEVEL = 0.0002
const FRAMES = 7 // ~150 ms of frames behind each reading
const STEADY = 3 // frames in a row that start a note
const GLIDE = 0.5 // semitones between one frame and the next that still count as the same note
const STAY = 0.6 // semitones from the named note before another is named
const HOLD = 10 // frames (~210 ms) without the note that end it
// with `holds`: a note keeps its name while the player drifts off it
const SETTLED = 24 // readings (~0.5 s) after which a note is held, and its name is kept…
const STAY_HELD = 0.9 // …as far as this from it, unless the pitch steps to another note…
const SURE = 0.35 // …once it has been this near it (until then the name is a guess, and STAY holds)…
const SURE_SETTLED = 0.45 // …or this near as it settled
const STEP = 0.5 // semitones moved within…
const STEP_READINGS = 10 // …this many readings (~210 ms); a drift or a waver is slower
const BACK = 0.25 // semitones: a pitch this near the held note's last, soon after it, is that note again…
const KEPT = 60 // frames in tune under a new name before the name the note began with is forgotten
const BACK_FRAMES = 70 // …within ~1.5 s: a crack or a break in the sound, or the note tongued again

export class Tuner {
  /** A new reading, or null when the note stops. */
  onReading: (reading: Reading | null) => void = () => {}
  /** Hz of the A above middle C. */
  a4: number
  /**
   * A held note keeps its name while it drifts, so a note gone 70 cents sharp isn't called the next one, 30 flat. For
   * players who hold notes; not for tuning a string, which is turned from one note to the next.
   */
  holds = false
  private readonly sampleRate: number
  private tracker: PitchTracker
  /** Input samples per tracker sample, and the average being gathered for the next. */
  private readonly factor: number
  private sum = 0
  private summed = 0
  /** The last input samples, as they came. */
  private latest = new Float32Array(HIGH_WINDOW)
  /** The current note's recent pitches, as fractional MIDI numbers at A = 440; empty when nothing sounds. */
  private recent: number[] = []
  /** The current note's last pitch, which the next frame must be near to carry it on. */
  private last = 0
  /** Clear frames away from the current note: the start of the next one, or a slip to drop. */
  private next: number[] = []
  private missed = 0
  private midi: number | null = null
  /** Readings since the note began, its last few pitches, and frames heard in all. */
  private kept = 0
  private age = 0
  /** The pitch has been near enough to the name for the name to be sure. */
  private sure = false
  private near = false
  /** The name the note drifted off, if it did: near it again, it is that note after all. */
  private first: number | null = null
  private trail: number[] = []
  private frames = 0
  /** The last note held long enough to settle: its name, where its pitch was last, and when. */
  private held: { midi: number; pitch: number; frame: number } | null = null

  constructor(sampleRate: number, a4 = 440) {
    this.sampleRate = sampleRate
    this.factor = Math.max(1, Math.round(sampleRate / TRACKER_RATE))
    this.tracker = new PitchTracker(sampleRate / this.factor, {
      minFreq: MIN_HZ,
      maxFreq: MAX_HZ,
      giveUp: 1 - KEEP_SURE,
      chroma: false,
    })
    this.a4 = a4
  }

  push(samples: Float32Array) {
    // in short pieces, so the full-rate window lines up with the frame it belongs to
    for (let at = 0; at < samples.length; at += 512) this.piece(samples.subarray(at, at + 512))
  }

  private piece(samples: Float32Array) {
    this.latest.copyWithin(0, samples.length)
    this.latest.set(samples, HIGH_WINDOW - samples.length)
    const low: number[] = []
    for (const s of samples) {
      this.sum += s
      if (++this.summed < this.factor) continue
      low.push(this.sum / this.factor)
      this.sum = 0
      this.summed = 0
    }
    for (const frame of this.tracker.push(Float32Array.from(low))) {
      if (frame.rms >= KEEP_LEVEL) {
        const high = yin(this.latest, this.sampleRate, { minFreq: HIGH_HZ, maxFreq: MAX_HZ, nearBest: 0 })
        // only a clear period counts (a low note has none this short), and not one cut off at the end of the range
        if (high.frequency !== null && high.frequency > HIGH_HZ * 1.05 && high.confidence > 0.9) Object.assign(frame, high)
      }
      this.frame(frame)
    }
  }

  private frame({ frequency, confidence, rms }: Frame) {
    this.frames++
    const pitch = frequency === null ? null : 69 + 12 * Math.log2(frequency / 440)
    const sounding = this.recent.length > 0
    if (pitch !== null && sounding && Math.abs(pitch - this.last) <= GLIDE && confidence >= KEEP_SURE && rms >= KEEP_LEVEL) {
      this.next = []
      this.missed = 0
      this.last = pitch
      this.recent.push(pitch)
      if (this.recent.length > FRAMES) this.recent.shift()
    } else if (pitch !== null && confidence >= START_SURE && rms >= START_LEVEL) {
      // a clear frame away from the note: the next note if a few in a row agree, else a slip (an octave, a valve's
      // click) to drop
      if (this.next.length && Math.abs(pitch - this.next[this.next.length - 1]) > GLIDE) this.next = []
      this.next.push(pitch)
      if (this.next.length < STEADY) return this.miss()
      this.recent = this.next
      this.next = []
      this.missed = 0
      this.last = pitch
      this.midi = null
    } else {
      this.next = []
      return this.miss()
    }

    const heard = median(this.recent)
    const tuned = heard - 12 * Math.log2(this.a4 / 440)
    this.midi = this.name(tuned)
    this.onReading({ midi: this.midi, cents: (tuned - this.midi) * 100, hz: 440 * 2 ** ((heard - 69) / 12) })
  }

  /** The note a pitch is, given the one named so far. */
  private name(pitch: number): number {
    if (this.midi === null) {
      this.age = 0
      this.sure = this.near = false
      this.first = null
      this.trail = []
    }
    let midi = this.midi ?? Math.round(pitch)
    if (!this.holds) return Math.abs(pitch - midi) > STAY ? Math.round(pitch) : midi
    const { held } = this
    if (this.midi === null && held && this.frames - held.frame <= BACK_FRAMES && Math.abs(pitch - held.pitch) <= BACK) {
      midi = held.midi
      this.age = SETTLED + 1
      this.sure = true
    }
    this.trail.push(pitch)
    if (this.trail.length > STEP_READINGS) this.trail.shift()
    // a step to another note (slurred, with no break between them), which then settles afresh
    if (Math.abs(pitch - this.trail[0]) >= STEP) {
      this.age = 0
      this.sure = this.near = false
      this.first = null
    }
    const was = midi
    // (named afresh as it settles: a note scooped into, or caught half way through a slur, may have the wrong name)
    if (this.age === SETTLED || Math.abs(pitch - midi) > (this.sure ? STAY_HELD : STAY)) midi = Math.round(pitch)
    if (this.first !== null && Math.abs(pitch - this.first) <= SURE) midi = this.first
    if (midi !== was) {
      this.sure = this.near = false
      if (this.age) this.first ??= was
    }
    if (Math.abs(pitch - midi) <= (this.age === SETTLED ? SURE_SETTLED : SURE)) this.near = true
    if (++this.age > SETTLED && this.near) this.sure = true
    // played well in tune as this note for a while: the first name was only the way in
    this.kept = this.sure && Math.abs(pitch - midi) <= BACK ? this.kept + 1 : 0
    if (this.kept > KEPT) this.first = null
    if (this.sure) this.held = { midi, pitch, frame: this.frames }
    return midi
  }

  /** A frame without the note. */
  private miss() {
    if (!this.recent.length || ++this.missed < HOLD) return
    this.recent = []
    this.midi = null
    this.onReading(null)
  }
}

function median(values: number[]) {
  const s = [...values].sort((a, b) => a - b)
  const mid = s.length >> 1
  return s.length % 2 ? s[mid] : (s[mid - 1] + s[mid]) / 2
}
