/**
 * One take, from samples to a review: pitch tracker → segmenter → follower live, and the review when it stops. No
 * DOM, so the browser (listener.ts) and the Node check (tools/practice-check.ts) run exactly the same pipeline.
 */
import { CountFollower, type Count } from './count-follower'
import { Follower, type FollowUpdate } from './follower'
import { PitchTracker, type Frame } from './pitch-tracker'
import { Place } from './place'
import { review, type Review } from './review'
import type { ScoreEvent } from './score'
import { Segmenter, type PlayedNote } from './segmenter'

export class PracticeSession {
  readonly tracker: PitchTracker
  readonly segmenter = new Segmenter()
  readonly follower: Follower | CountFollower
  /** What the stand shows of where the player is: the place, and how sure it is. */
  readonly place: Place
  readonly notes: PlayedNote[] = []
  /** The player's position moved. */
  onFollow: (update: FollowUpdate, note: PlayedNote) => void = () => {}
  /** The place shown, or how sure it is, changed with this note. */
  onPlace: (place: Place, note: PlayedNote) => void = () => {}
  /** Every note as it starts, after the follower has placed it. */
  onNote: (note: PlayedNote) => void = () => {}
  /** Every frame, for meters and debugging. */
  onFrame: (frame: Frame) => void = () => {}
  /** Seconds of input heard so far. */
  now = 0

  /** With `count`, the take starts where a count-in says, and is followed by the beat rather than by pitch. */
  constructor(timeline: ScoreEvent[], sampleRate: number, count?: Count) {
    this.tracker = new PitchTracker(sampleRate, pitchRange(timeline))
    this.follower = count ? new CountFollower(timeline, count, this.segmenter.unclear) : new Follower(timeline)
    this.place = new Place(timeline, !!count)
  }

  /** A metronome click reaches the microphone at `time`, seconds on the tracker's clock: tell the segmenter first. */
  click(time: number) {
    this.segmenter.click(time)
  }

  push(samples: Float32Array) {
    for (const frame of this.tracker.push(samples)) {
      this.now = frame.time
      this.onFrame(frame)
      for (const { type, note } of this.segmenter.push(frame)) {
        if (type === 'end') {
          this.notes.push(note)
          continue
        }
        const update = this.follower.noteStart(note)
        if (update) this.onFollow(update, note)
        const { position, secondsPerQuarter, locked } = this.follower
        if (this.place.note(note, { position: locked ? position : -1, secondsPerQuarter })) this.onPlace(this.place, note)
        this.onNote(note)
      }
    }
  }

  /** Whether anything has been played: a note heard, or the first one still sounding. */
  get played(): boolean {
    return this.notes.length > 0 || this.segmenter.sounding
  }

  /** End the take and review it. */
  finish(): Review {
    for (const { type, note } of this.segmenter.flush(this.now)) if (type === 'end') this.notes.push(note)
    const { timeline } = this.follower
    if (!(this.follower instanceof CountFollower)) return review(timeline, this.notes, this.follower.passes, this.segmenter.unclear)
    // laid along the score again now that each note is known whole: its pitch as it was held, not as it began
    const again = new CountFollower(timeline, this.follower.count, this.segmenter.unclear)
    for (const note of this.notes) again.noteStart(note)
    return review(timeline, this.notes, again.passes, this.segmenter.unclear, again.placed())
  }
}

const LOWEST_HZ = 28 // a five-string bass's low B is 31 Hz
const HIGHEST_HZ = 4500 // a piccolo's top C is 4186 Hz
const midiHz = (midi: number) => 440 * 2 ** ((midi - 69) / 12)

/**
 * What the pitch tracker listens for: the piece's own range and an octave either side (a wrong note below the lowest
 * written, a passage taken up an octave), so a violin's top notes are heard and a bass's octave slips aren't invited. Two notes at once are heard as the fundamental they share, up to two octaves under the lower one (a
 * major third, 4:5, shares the note two octaves down), so a piece with them reaches that far down.
 */
export function pitchRange(timeline: ScoreEvent[]): { minFreq: number; maxFreq: number } {
  const all = timeline.flatMap((e) => e.midi)
  if (!all.length) return { minFreq: LOWEST_HZ, maxFreq: 2000 }
  const chords = timeline.some((e) => e.midi.length > 1)
  const low = midiHz(Math.min(...all)) / (chords ? 4.5 : 2)
  const high = midiHz(Math.max(...all)) * 2
  return { minFreq: Math.max(LOWEST_HZ, low), maxFreq: Math.min(HIGHEST_HZ, high) }
}
