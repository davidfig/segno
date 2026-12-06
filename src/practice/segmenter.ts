/**
 * Pitch frames → played notes.
 *
 * A note `start`s after a few steady voiced frames, so the follower hears about it within ~60 ms of the attack, and
 * `end`s with everything known about it: onset, end, and its pitch as the median of its frames with the attack left
 * out (the scoop into a note isn't its intonation). Notes split on a sustained change of pitch, on silence, and on a
 * re-attack at the same pitch (a new bow or tongue on a repeated note), seen as a dip and rise in level.
 */
import { midiOf, type Frame } from './pitch-tracker'

export interface PlayedNote {
  id: number
  /** Seconds, on the tracker's clock. */
  start: number
  end: number
  /** Fractional MIDI number: the median pitch of the note, attack left out. While it is still sounding, a first guess. */
  midi: number
  /** Loudest RMS level in the note. */
  level: number
}

export type NoteEvent = { type: 'start' | 'end'; note: PlayedNote }

/** Seconds: a stretch with sound over the gate but no note sounding, where the pitch never held still long enough. */
export interface Unclear {
  start: number
  end: number
}

// voiced frames within STEADY_SEMITONES of each other that start a note: two, because a fast double stop (16ths at
// ♩ = 110) gives YIN only about two confident frames of the fundamental its notes share
const STEADY_FRAMES = 2
const STEADY_SEMITONES = 0.35 // tighter than a split, so the glide from one note to the next never starts one
const SPLIT_SEMITONES = 0.6
const CHANGE_FRAMES = 2 // frames away from the note's pitch that end it
// …or, when they are the same note whole octaves away, this many: as one note hands over to the next, the window holds
// both and YIN can hear the fundamental they share for a frame or two (F♯ to C♯ reads briefly as a low F♯)
const OCTAVE_FRAMES = 4
const SILENT_FRAMES = 2 // unvoiced frames that end a note (one is a dropout)
const MIN_CONFIDENCE = 0.75
const MIN_RMS = 0.002
const GATE_OVER_FLOOR = 4
const QUIET = 0.1 // share of the recent loudest level under which an unpitched frame counts as the room
const REATTACK_RISE = 1.5 // level over the recent dip that counts as a new attack
const REATTACK_DIP = 0.7 // …when the dip fell under this share of the note's loudest level
const UNCLEAR_JOIN = 0.03 // seconds: sounding frames this close are one unclear stretch

interface Voiced {
  time: number
  midi: number
  rms: number
}

export class Segmenter {
  /** Stretches of sound with no note in them, so the review can tell "nothing played" from "played, not caught". */
  readonly unclear: Unclear[] = []
  private nextId = 0
  private floor = Infinity
  private loud = 0
  private pending: Voiced[] = []
  private current: { note: PlayedNote; frames: Voiced[]; away: Voiced[]; silent: number; recent: Voiced[] } | null = null

  push(frame: Frame): NoteEvent[] {
    const out: NoteEvent[] = []
    // the room's noise floor: drops at once, and creeps back up (~2% a frame) only on frames that are both unpitched and
    // quiet next to the playing (the loudest recent level, fading ~20% a second), so neither a long note nor the
    // unpitched moments between fast notes lift the gate over the music
    this.loud = Math.max(frame.rms, this.loud * 0.995)
    if (this.floor === Infinity) this.floor = frame.rms
    else if (frame.rms < this.floor) this.floor = frame.rms
    else if ((frame.frequency === null || frame.confidence < 0.5) && frame.rms < this.loud * QUIET) {
      this.floor = Math.min(frame.rms, this.floor * 1.02)
    }
    const gate = Math.max(MIN_RMS, this.floor * GATE_OVER_FLOOR)
    const voiced: Voiced | null =
      frame.frequency !== null && frame.confidence >= MIN_CONFIDENCE && frame.rms >= gate
        ? { time: frame.time, midi: midiOf(frame.frequency), rms: frame.rms }
        : null

    const cur = this.current
    if (!cur && frame.rms >= gate) {
      const last = this.unclear[this.unclear.length - 1]
      if (last && frame.time - last.end < UNCLEAR_JOIN) last.end = frame.time
      else this.unclear.push({ start: frame.time, end: frame.time })
    }
    if (cur) {
      if (!voiced) {
        cur.silent++
        if (cur.silent >= SILENT_FRAMES) this.finish(frame.time - (SILENT_FRAMES - 1) * this.hopOf(cur), out)
        return out
      }
      cur.silent = 0
      // a re-attack: a valley, the level fallen well under where the note had been and come back up (a note's own
      // attack only rises, so it is never one)
      cur.recent.push(voiced)
      if (cur.recent.length > 5) cur.recent.shift()
      const dip = cur.recent.reduce((a, b) => (b.rms < a.rms ? b : a))
      let peakBefore = 0
      for (const f of cur.frames) if (f.time < dip.time) peakBefore = Math.max(peakBefore, f.rms)
      if (
        dip !== voiced &&
        dip.rms < peakBefore * REATTACK_DIP &&
        voiced.rms > dip.rms * REATTACK_RISE
      ) {
        // the new note opens like any other, on steady frames: the rise may be the next note's attack under the
        // last of this one
        this.finish(dip.time, out)
        this.pending = [voiced]
        return out
      }
      const ref = this.reference(cur.frames)
      if (Math.abs(voiced.midi - ref) > SPLIT_SEMITONES) {
        cur.away.push(voiced)
        const slip = cur.away.every((f) => octavesFrom(f.midi, ref))
        if (cur.away.length >= (slip ? OCTAVE_FRAMES : CHANGE_FRAMES)) {
          const away = cur.away
          this.finish(away[0].time, out)
          this.pending = steady(away) ? away : [voiced]
          this.maybeOpen(out)
        }
        return out
      }
      cur.frames.push(...cur.away, voiced)
      cur.away = []
      cur.note.level = Math.max(cur.note.level, voiced.rms)
      return out
    }

    if (!voiced) {
      this.pending = []
      return out
    }
    this.pending = steady([...this.pending, voiced]) ? [...this.pending, voiced] : [voiced]
    this.maybeOpen(out)
    return out
  }

  /** End the note still sounding, at `time`. */
  flush(time: number): NoteEvent[] {
    const out: NoteEvent[] = []
    if (this.current) this.finish(time, out)
    this.pending = []
    return out
  }

  private hopOf(cur: { frames: Voiced[] }) {
    const f = cur.frames
    return f.length >= 2 ? (f[f.length - 1].time - f[0].time) / (f.length - 1) : 0.02
  }

  private maybeOpen(out: NoteEvent[]) {
    if (this.pending.length >= STEADY_FRAMES) {
      this.open(this.pending, out)
      this.pending = []
    }
  }

  private open(frames: Voiced[], out: NoteEvent[]) {
    const note: PlayedNote = {
      id: this.nextId++,
      start: frames[0].time,
      end: frames[frames.length - 1].time,
      midi: median(frames.map((f) => f.midi)),
      level: Math.max(...frames.map((f) => f.rms)),
    }
    this.current = { note, frames: [...frames], away: [], silent: 0, recent: [...frames].slice(-5) }
    out.push({ type: 'start', note: { ...note } })
  }

  private finish(end: number, out: NoteEvent[]) {
    const cur = this.current!
    this.current = null
    cur.note.end = Math.max(cur.note.start, end)
    cur.note.midi = this.reference(cur.frames)
    out.push({ type: 'end', note: cur.note })
  }

  /** The note's pitch: the median of its frames with the attack (and, when long, the release) left out. */
  private reference(frames: Voiced[]) {
    const skip = frames.length >= 8 ? 3 : frames.length >= 4 ? 1 : 0
    const tail = frames.length >= 12 ? 1 : 0
    return median(frames.slice(skip, frames.length - tail).map((f) => f.midi))
  }
}

/** Whether a pitch is the same note as `ref`, a whole number of octaves (not zero) away. */
function octavesFrom(midi: number, ref: number) {
  const k = Math.round((midi - ref) / 12)
  return k !== 0 && Math.abs(midi - ref - 12 * k) <= SPLIT_SEMITONES
}

function steady(frames: Voiced[]) {
  const m = median(frames.map((f) => f.midi))
  return frames.every((f) => Math.abs(f.midi - m) <= STEADY_SEMITONES)
}

export function median(values: number[]) {
  if (!values.length) return NaN
  const s = [...values].sort((a, b) => a - b)
  const mid = s.length >> 1
  return s.length % 2 ? s[mid] : (s[mid - 1] + s[mid]) / 2
}
