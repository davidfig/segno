/**
 * The tuner's ear: samples → the note being played and how far it is from true. No DOM, so `pnpm tuner:check` runs it
 * in Node. Uses the practice partner's pitch tracker, steadied: each reading is the median of the last few frames,
 * and the note named doesn't change until the pitch is clearly nearer another one.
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
const QUIET = 0.002 // RMS below which nothing is being played into the microphone
const SURE = 0.8
const FRAMES = 7 // ~150 ms of frames behind each reading
const STEADY = 4 // frames needed before a reading
const JUMP = 0.7 // semitones from the steady pitch that make a frame part of a new note
const STAY = 0.6 // semitones from the named note before another is named
const GAP = 4 // unvoiced frames in a row that end the note

export class Tuner {
  /** A new reading, or null when the note stops. */
  onReading: (reading: Reading | null) => void = () => {}
  /** Hz of the A above middle C. */
  a4: number
  private readonly sampleRate: number
  private tracker: PitchTracker
  /** Input samples per tracker sample, and the average being gathered for the next. */
  private readonly factor: number
  private sum = 0
  private summed = 0
  /** The last input samples, as they came. */
  private latest = new Float32Array(HIGH_WINDOW)
  /** The current note's recent pitches, as fractional MIDI numbers at A = 440. */
  private recent: number[] = []
  /** Pitches away from the current note: the start of the next one, or a slip to drop. */
  private next: number[] = []
  private unvoiced = 0
  private midi: number | null = null

  constructor(sampleRate: number, a4 = 440) {
    this.sampleRate = sampleRate
    this.factor = Math.max(1, Math.round(sampleRate / TRACKER_RATE))
    this.tracker = new PitchTracker(sampleRate / this.factor, { minFreq: MIN_HZ, maxFreq: MAX_HZ })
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
      if (frame.rms >= QUIET) {
        const high = yin(this.latest, this.sampleRate, { minFreq: HIGH_HZ, maxFreq: MAX_HZ, nearBest: 0 })
        // only a clear period counts (a low note has none this short), and not one cut off at the end of the range
        if (high.frequency !== null && high.frequency > HIGH_HZ * 1.05 && high.confidence > 0.9) Object.assign(frame, high)
      }
      this.frame(frame)
    }
  }

  private frame({ frequency, confidence, rms }: Frame) {
    if (frequency === null || confidence < SURE || rms < QUIET) {
      if (++this.unvoiced === GAP) {
        const sounding = this.midi !== null
        this.recent = []
        this.next = []
        this.midi = null
        if (sounding) this.onReading(null)
      }
      return
    }
    this.unvoiced = 0
    const pitch = 69 + 12 * Math.log2(frequency / 440)
    if (this.recent.length && Math.abs(pitch - median(this.recent)) > JUMP) {
      // one or two odd frames (an octave slip, the click of a valve) are dropped; a run that agrees is a new note
      if (this.next.length && Math.abs(pitch - median(this.next)) > JUMP) this.next = []
      this.next.push(pitch)
      if (this.next.length < STEADY) return
      this.recent = this.next
      this.next = []
      this.midi = null
    } else {
      this.next = []
      this.recent.push(pitch)
      if (this.recent.length > FRAMES) this.recent.shift()
    }
    if (this.recent.length < STEADY) return

    const heard = median(this.recent)
    const tuned = heard - 12 * Math.log2(this.a4 / 440)
    if (this.midi === null || Math.abs(tuned - this.midi) > STAY) this.midi = Math.round(tuned)
    this.onReading({ midi: this.midi, cents: (tuned - this.midi) * 100, hz: 440 * 2 ** ((heard - 69) / 12) })
  }
}

function median(values: number[]) {
  const s = [...values].sort((a, b) => a - b)
  const mid = s.length >> 1
  return s.length % 2 ? s[mid] : (s[mid - 1] + s[mid]) / 2
}
