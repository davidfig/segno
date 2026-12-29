/**
 * Waiting through bars of air (`ScoreEvent.air`): the player blows them, or blows and fingers them, and what the
 * microphone gets is hiss, valves, and now and then a faint note where the lips catch. None of it says where the player
 * is, and followed as notes it would carry them off. So between the last note before the air and the time the next one
 * is due, a sound counts only when it could be the playing going on: as loud as the notes heard so far, and with a pitch.
 *
 * What is left out is held, not thrown away: a note that begins softly counts once it has swelled to its loudness, and
 * a few faint ones in a row that turn out to be the music after the air, about when it is due, all count (`resumed`).
 * The followers place what counts, however early or late it comes. No DOM.
 */
import { eventPitchClasses } from './follower'
import type { ScoreEvent } from './score'
import { median, type PlayedNote } from './segmenter'

const FAINT = 0.33 // of the loudest of the notes lately: under this it is air, or lips that catch…
const FAINT_UNTIL = 3 // …however long the player takes over it, up to this many times the time written
const LOUD_HISS_UNTIL = 0.7 // loud but with no clear pitch: air blown hard, until then
const EARLY = 1 // quarters before it is due that the air may begin, at most
const FAINT_FROM = 0.4 // of the time to the air, after which a faint sound may be it
const MISSED = 2 // notes before the air that may not have been heard
const HEARD = 24 // notes looked back over for the loudest: more than a step of an exercise, so one phrase played softly doesn't count alone

/** Where the player was last heard, when, and the tempo then. */
export interface Heard {
  position: number
  time: number
  secondsPerQuarter: number
}

export class Air {
  private timeline: ScoreEvent[]
  private levels: number[] = []

  constructor(timeline: ScoreEvent[]) {
    this.timeline = timeline
  }

  /** A note was played (and has ended): how loud notes are. */
  played(note: PlayedNote) {
    if (!note.exact) return // (an airy one, heard in pieces, says nothing of that)
    this.levels.push(note.level)
    if (this.levels.length > HEARD) this.levels.shift()
  }

  /** The event after the air ahead; or past the next note or two, which may have gone by unheard. */
  private ahead(position: number): ScoreEvent | undefined {
    return position < 0 ? undefined : this.timeline.slice(position + 1, position + 2 + MISSED).find((e) => e.air)
  }

  /** Whether the last of the notes held are the music after the air after all, played softly: those notes, or null. */
  resumed(held: PlayedNote[], { position, time, secondsPerQuarter: spq }: Heard): PlayedNote[] | null {
    const next = this.ahead(position)
    return next ? (this.run(held, RUN_SURE, next, position, time, spq) ?? this.run(held, RUN, next, position, time, spq)) : null
  }

  private run(held: PlayedNote[], count: number, next: ScoreEvent, position: number, time: number, spq: number): PlayedNote[] | null {
    const notes = held.filter((n) => n.exact && n.end - n.start >= LASTING)
    const run = notes.slice(-count)
    if (run.length < count) return null
    const { timeline } = this
    const { before } = next.air![0]
    const from = time + (next.q - before - timeline[position].q) * spq
    for (let k = next.index; k < next.index + RUN_AMONG && k + count <= timeline.length; k++) {
      const events = timeline.slice(k, k + count)
      if (events.some((e, i) => (i || k > next.index) && e.air)) break
      if (!events.every((e, i) => eventPitchClasses(e.midi).some((pc) => Math.abs(fold(run[i].midi - pc)) <= ON_PITCH))) continue
      const paces = events.slice(1).map((e, i) => (run[i + 1].start - run[i].start) / (e.q - events[i].q) / spq)
      if (paces.some((p) => !(p > 0.6 && p < 1.7)) || Math.max(...paces) > 1.5 * Math.min(...paces)) continue
      const began = run[0].start - (events[0].q - next.q) * spq
      if (began < from + RUN_FROM * before * spq) continue
      // (against the loudest of it, named clearly or not: most is hiss, fainter than the lips)
      const earlier = held.filter((n) => n.end - n.start >= LASTING && n.start < began - spq / 2).map((n) => n.level).sort((a, b) => b - a)
      if (earlier.length >= RUN && median(run.map((n) => n.level)) < RUN_LOUDER * earlier[RUN - 1]) continue
      return notes.filter((n) => n.start >= began - spq / 2)
    }
    return null
  }

  /** Whether a sound that begins now is only air, with the player last heard on event `position` at `time`. */
  covers(note: PlayedNote, { position, time, secondsPerQuarter }: Heard): boolean {
    const next = this.ahead(position)
    if (!next) return false
    const gone = (note.start - time) / secondsPerQuarter
    const { before } = next.air![0]
    const from = next.q - before - this.timeline[position].q
    const faint = note.level < FAINT * Math.max(...this.levels)
    // (the note before the air may break and come back, so not much sooner than the air is due; a faint sound sooner, as
    // the tempo may be taken too slow after a held note, but only with no note due before the air)
    if (gone < (faint && next.index === position + 1 ? from * FAINT_FROM : from - Math.min(EARLY, from / 4))) return false
    const share = (gone - from) / before
    if (faint) return share < FAINT_UNTIL
    return !note.exact && share < LOUD_HISS_UNTIL
  }
}

// faint notes that are the music after the air: this many in a row, each on its pitch and in time
const RUN = 3
const RUN_SURE = 5 // …or this many, however faint
const RUN_AMONG = 7 // …among the first so many after the air
const RUN_FROM = 0.8 // …begun after this share of the air's time: before, it is the lick blown, with the lips catching
const RUN_LOUDER = 1.1 // …and this much louder than the loudest the lips let through before, which can come as late, after a rest
const ON_PITCH = 0.85 // semitones, for a take that may be off as a whole
const LASTING = 0.12 // seconds
const BEGUN = 0.5 // of the time to the air, before which nobody has blown it already

/** Whether the way from event `from` to event `to` passes over bars of air: its length is only roughly the written one. */
export function overAir(timeline: ScoreEvent[], from: number, to: number): boolean {
  for (let k = Math.max(0, from + 1); k <= to; k++) if (timeline[k].air) return true
  return false
}

/**
 * Whether a note `quarters` after event `from` comes too soon to be event `to`, past bars of air: before the air has
 * even begun, it is the note before it breaking or played again (the music after the air often starts on that note).
 */
export function beforeAir(timeline: ScoreEvent[], from: number, to: number, quarters: number): boolean {
  if (from < 0) return false
  for (let k = from + 1; k <= to; k++) {
    const { air, q } = timeline[k]
    if (air) return quarters < (q - air[0].before - timeline[from].q) * BEGUN
  }
  return false
}

/** Semitones, octaves left out: -6 to 6. */
function fold(d: number) {
  return d - 12 * Math.round(d / 12)
}
