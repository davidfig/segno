/**
 * One take, from samples to a review: pitch tracker → segmenter → follower live, and the review when it stops. No
 * DOM, so the browser (listener.ts) and the Node check (tools/practice-check.ts) run exactly the same pipeline.
 */
import { Air } from './air'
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
  /** Sounds in the bars of air, which aren't notes unless they turn out to be, by id. */
  private blown = new Map<number, { note: PlayedNote; ended: boolean }>()
  private air: Air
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
    this.air = new Air(timeline)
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
          this.end(note)
          continue
        }
        if (this.air.covers(note, this.lastPlaced(note))) {
          this.blown.set(note.id, { note, ended: false })
          continue
        }
        this.hear(note)
      }
      // one that was held for being faint may have swelled to a note
      const playing = this.blown.size ? this.segmenter.playing : null
      if (playing && this.blown.has(playing.id) && !this.air.covers(playing, this.lastPlaced(playing))) this.release([playing])
    }
  }

  /** A note: place it. */
  private hear(note: PlayedNote) {
    for (const [id, { ended }] of this.blown) if (ended) this.blown.delete(id) // before this note: air, then
    const update = this.follower.noteStart(note)
    if (update) this.onFollow(update, note)
    const { position, secondsPerQuarter, locked } = this.follower
    if (this.place.note(note, { position: locked ? position : -1, secondsPerQuarter })) this.onPlace(this.place, note)
    this.onNote(note)
  }

  /**
   * Where the player was last heard, and when. Followed by pitch, that is the place shown, which knows better than the
   * follower; and not found yet, the first note in view.
   */
  private lastPlaced(note: PlayedNote) {
    const { position, matchedAt: time, secondsPerQuarter } = this.follower
    if (this.follower instanceof CountFollower) return { position, time, secondsPerQuarter }
    const shown = this.place.shown
    if (shown) return shown
    return { position: this.follower.hint()?.first ?? 0, time: this.notes[0]?.start ?? note.start, secondsPerQuarter }
  }

  /** Sounds held as air were notes. */
  private release(notes: PlayedNote[]) {
    const ended = notes.map(({ id }) => this.blown.get(id)!.ended)
    for (const { id } of notes) this.blown.delete(id)
    notes.forEach((note, i) => {
      this.hear(note)
      if (ended[i]) this.end(note)
    })
  }

  private end(note: PlayedNote) {
    const held = this.blown.get(note.id)
    if (held) {
      Object.assign(held, { note, ended: true })
      const notes = this.air.resumed([...this.blown.values()].filter((h) => h.ended).map((h) => h.note), this.lastPlaced(note))
      if (notes) this.release(notes)
      return
    }
    this.notes.push(note)
    this.air.played(note)
  }

  /** Whether anything has been played: a note heard, or the first one still sounding. */
  get played(): boolean {
    return this.notes.length > 0 || this.segmenter.sounding
  }

  /** End the take and review it. */
  finish(): Review {
    for (const { type, note } of this.segmenter.flush(this.now)) if (type === 'end') this.end(note)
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
