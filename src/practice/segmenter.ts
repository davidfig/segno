/**
 * Pitch frames → played notes.
 *
 * A note `start`s after a few steady voiced frames, so the follower hears about it within ~60 ms of the attack, and
 * `end`s with everything known about it: onset, end, and its pitch as the median of its frames with the attack left
 * out (the scoop into a note isn't its intonation). Notes split on a sustained change of pitch, on silence, and on a
 * re-attack at the same pitch (a new bow or tongue on a repeated note), seen as a dip and rise in level.
 *
 * Where YIN isn't sure but there is sound, the frame is read by its chromagram instead: the two strongest note names,
 * taken as the pitch class a tracker hears for them together (the fundamental a double stop's notes share, as YIN hears
 * it when they are in tune; for a single note, the note itself). That is how two notes a little out of tune with each
 * other are heard at all. Such a frame has a note name but no exact pitch, so it doesn't count toward intonation.
 *
 * The metronome's clicks reach the microphone too. A click has no pitch, but it is a burst of new energy like an
 * attack and a jump in level, so around each click (`click`) the segmenter takes no onset from the flux, no re-attack
 * from the level, no note named only by its chromagram, and no unclear sound.
 */
import { strongestTwo, type Chroma } from './chroma'
import { pairPitchClass } from './follower'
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
  /** Whether `midi` was measured (by YIN) rather than only named (by the chromagram), so its cents mean something. */
  exact: boolean
  /** The average chromagram of its frames (at the start, of the first few): which note names it held. */
  chroma: Chroma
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
const ONSET_FLUX = 0.1 // spectral flux of an onset, at least (vibrato and a held note stay around 0.02–0.05)…
const ONSET_OVER_TYPICAL = 3 // …and this many times the recent median
// A note's own attack is the onset at most ONSET_LEAD before it opened (YIN opens a note some 40 ms after its attack),
// or failing that the first onset after (chroma frames can open it a moment before). An onset that splits a note comes
// after its attack, by ONSET_GAP at least, and after the note opened
const ONSET_LEAD = 0.08
const ONSET_GAP = 0.05
const ONSET_AFTER_START = 0.02
const ONSET_CONFIRM = 0.08 // seconds the pitch holds after an onset for it to be the same note again
const FLUX_HISTORY = 24 // frames of flux the median is taken over (~0.5 s)
const OCTAVE_EARLY = 3 // frames into a note during which a reading whole octaves off corrects its octave
const SILENT_FRAMES = 2 // unvoiced frames that end a note (one is a dropout)
const MIN_CONFIDENCE = 0.75
const CHROMA_SHARE = 0.6 // the two strongest note names hold this share of the frame at least, for a chroma reading
const MIN_RMS = 0.002
const GATE_OVER_FLOOR = 4
const QUIET = 0.1 // share of the recent loudest level under which an unpitched frame counts as the room
const REATTACK_RISE = 1.5 // level over the recent dip that counts as a new attack
const REATTACK_DIP = 0.7 // …when the dip fell under this share of the note's loudest level
const UNCLEAR_JOIN = 0.03 // seconds: sounding frames this close are one unclear stretch
const REATTACK_BACK = 0.6 // a re-attack comes back up to this share of the note's loudest level (a dying tail doesn't)
const TAIL_SECONDS = 0.25 // after a note ends, its own pitch this soon after…
const TAIL_LEVEL = 0.5 // …and under this share of its loudest level is its tail ringing on in the room, not a new note
// seconds around a click that it can reach: a frame's window is ~85 ms wide and its time is the window's middle, and
// the flux names the frame before a peak
const CLICK_BEFORE = 0.06
const CLICK_AFTER = 0.09
// frames of level looked back over for a re-attack's dip: a few, or, when a click has just passed, enough to reach back
// past it, since a note tongued again on the beat dips and rises under the click and is only judged once it has gone
const DIP_FRAMES = 5
const DIP_FRAMES_CLICKED = 10

interface Voiced {
  time: number
  midi: number
  /** Named by the chromagram, not measured by YIN: a whole-number pitch near the last one heard. */
  byChroma?: boolean
  chroma: Chroma
  rms: number
  /** The frame's short-window level (see Frame.level). */
  level: number
}

/** Any frame inside a note, pitched or not, for spotting the dip of a re-attack. */
interface Level {
  time: number
  level: number
}

export class Segmenter {
  /** Stretches of sound with no note in them, so the review can tell "nothing played" from "played, not caught". */
  readonly unclear: Unclear[] = []
  private nextId = 0
  private floor = Infinity
  private loud = 0
  private pending: Voiced[] = []
  private fluxes: number[] = []
  private lastFlux: { time: number; flux: number; before: number } | null = null
  private lastOnset = -Infinity
  private lastMidi = 36
  /** When the metronome's clicks reach the microphone, on the tracker's clock, in order. */
  private clicks: number[] = []
  private lastClicked = -Infinity
  /** The last onset passed over for a click: a note that opens just after it most likely began under it. */
  private clickOnset = -Infinity
  /** The note that ended last, to tell its tail ringing on from a new note. */
  private ended: { midi: number; end: number; peak: number } | null = null
  private current: {
    note: PlayedNote
    frames: Voiced[]
    away: Voiced[]
    silent: number
    recent: Level[]
    /** When the note's own attack showed in the flux. */
    attack: number | null
    /** An onset inside the note, not yet known to be a new note on the same pitch rather than the next one coming. */
    onset: number | null
  } | null = null

  /** A metronome click reaches the microphone at `time` (the tracker's clock): say so before its frames arrive. */
  click(time: number) {
    this.clicks.push(time)
  }

  /** Whether a click can be heard at `time`. */
  private nearClick(time: number): boolean {
    while (this.clicks.length && this.clicks[0] < time - 1) this.clicks.shift()
    for (const c of this.clicks) {
      if (c - CLICK_BEFORE > time) return false
      if (time <= c + CLICK_AFTER) return true
    }
    return false
  }

  push(frame: Frame): NoteEvent[] {
    const out: NoteEvent[] = []
    const clicked = this.nearClick(frame.time)
    if (clicked) this.lastClicked = frame.time
    let onset = this.onsetBefore(frame)
    if (onset !== null && this.nearClick(onset)) {
      this.clickOnset = onset
      onset = null
    }
    if (onset !== null) this.lastOnset = onset
    // the room's noise floor: drops at once, and creeps back up (~2% a frame) only on frames that are both unpitched and
    // quiet next to the playing (the loudest recent level, fading ~20% a second), so neither a long note nor the
    // unpitched moments between fast notes lift the gate over the music
    if (!clicked) this.loud = Math.max(frame.rms, this.loud * 0.995)
    if (this.floor === Infinity) this.floor = frame.rms
    else if (frame.rms < this.floor) this.floor = frame.rms
    else if (!clicked && (frame.frequency === null || frame.confidence < 0.5) && frame.rms < this.loud * QUIET) {
      this.floor = Math.min(frame.rms, this.floor * 1.02)
    }
    const gate = Math.max(MIN_RMS, this.floor * GATE_OVER_FLOOR)
    let voiced: Voiced | null =
      frame.frequency !== null && frame.confidence >= MIN_CONFIDENCE && frame.rms >= gate
        ? { time: frame.time, midi: midiOf(frame.frequency), rms: frame.rms, level: frame.level, chroma: frame.chroma }
        : null
    if (!voiced && frame.rms >= gate && !(clicked && !this.current)) {
      const { pcs, share } = strongestTwo(frame.chroma)
      if (share >= CHROMA_SHARE) {
        // the pitch class in the octave nearest the last pitch heard, so it reads as the same note as YIN's frames
        const pc = pairPitchClass(pcs[0], pcs[1])
        const midi = this.lastMidi + ((((pc - this.lastMidi) % 12) + 18) % 12) - 6
        voiced = { time: frame.time, midi, rms: frame.rms, level: frame.level, byChroma: true, chroma: frame.chroma }
      }
    }
    if (voiced) this.lastMidi = Math.round(voiced.midi)

    const cur = this.current
    if (!cur && frame.rms >= gate && !clicked) {
      const last = this.unclear[this.unclear.length - 1]
      if (last && frame.time - last.end < UNCLEAR_JOIN) last.end = frame.time
      else this.unclear.push({ start: frame.time, end: frame.time })
    }
    if (cur) {
      // every frame's level, pitched or not: at a quick bow change the dip may have no pitch in it
      cur.recent.push({ time: frame.time, level: frame.level })
      if (cur.recent.length > DIP_FRAMES_CLICKED) cur.recent.shift()
      // under a loud click YIN can read a wild pitch with confidence: not the note changing. A real change on the beat
      // shows in the frames just after the click, and takes its time from the onset under it
      if (clicked && voiced && apart(voiced, this.reference(cur.frames)) > SPLIT_SEMITONES) voiced = null
      if (!voiced) {
        // a loud click can hide the note from YIN for a frame or three; that isn't the note stopping
        if (!clicked) cur.silent++
        if (cur.silent >= SILENT_FRAMES) this.finish(frame.time - (SILENT_FRAMES - 1) * this.hopOf(cur), out)
        return out
      }
      cur.silent = 0
      // an attack inside the note (a burst of new energy across the spectrum, a frame ago): either the next note, which
      // YIN hears a few frames later as the window fills with it, or a quick bow change on the same note, where the level
      // hardly dips under the echo and the last note's release. Which one shows once the pitch has held a while after it
      if (onset !== null) {
        if (cur.attack === null) cur.attack = onset
        else if (onset - cur.attack >= ONSET_GAP && onset - cur.note.start >= ONSET_AFTER_START) cur.onset = onset
      }
      if (cur.onset !== null && cur.away.length === 0 && voiced.time - cur.onset >= ONSET_CONFIRM) {
        const at = cur.onset
        if (apart(voiced, this.reference(cur.frames)) <= SPLIT_SEMITONES) {
          const since = cur.frames.filter((f) => f.time >= at)
          cur.frames = cur.frames.filter((f) => f.time < at)
          this.finish(at, out)
          this.pending = [...since, voiced]
          this.maybeOpen(out)
          return out
        }
        cur.onset = null
      }
      // a re-attack: a valley, the level fallen well under where the note had been and come back up (a note's own
      // attack only rises, so it is never one)
      const looked = frame.time - this.lastClicked < 0.2 ? cur.recent : cur.recent.slice(-DIP_FRAMES)
      const dip = looked.reduce((a, b) => (b.level < a.level ? b : a))
      let peakBefore = 0
      for (const f of cur.frames) if (f.time < dip.time) peakBefore = Math.max(peakBefore, f.level)
      if (
        !clicked &&
        dip.time !== voiced.time &&
        dip.level < peakBefore * REATTACK_DIP &&
        voiced.level > dip.level * REATTACK_RISE &&
        voiced.level > peakBefore * REATTACK_BACK
      ) {
        // the new note opens like any other, on steady frames: the rise may be the next note's attack under the
        // last of this one
        this.finish(dip.time, out)
        this.pending = [voiced]
        return out
      }
      const ref = this.reference(cur.frames)
      // the octave of a note is settled by the first frame YIN measures in it, and early on by later ones: chroma frames
      // have no octave, and YIN's first frames of a note can read it an octave or two off. Either way it's the same note
      const unsettled = cur.frames.every((f) => f.byChroma) || cur.frames.length <= OCTAVE_EARLY
      if (unsettled && !voiced.byChroma && apart({ ...voiced, byChroma: true }, ref) <= SPLIT_SEMITONES) {
        const shift = 12 * Math.round((voiced.midi - ref) / 12)
        if (shift) for (const f of [...cur.frames, ...cur.away]) f.midi += shift
      }
      if (apart(voiced, this.reference(cur.frames)) > SPLIT_SEMITONES) {
        cur.away.push(voiced)
        const slip = cur.away.every((f) => !f.byChroma && octavesFrom(f.midi, ref))
        if (cur.away.length >= (slip ? OCTAVE_FRAMES : CHANGE_FRAMES)) {
          const away = cur.away
          // the change came at the onset just before YIN heard it, if there was one since this note's attack
          const after = cur.attack ?? cur.note.start
          const fits = (onset: number, lead: number) => onset <= away[0].time && away[0].time - onset <= lead && onset > after
          const at = fits(this.lastOnset, ONSET_LEAD)
            ? this.lastOnset
            : fits(this.clickOnset, ONSET_LEAD + CLICK_AFTER)
              ? this.clickOnset
              : away[0].time
          this.finish(at, out)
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

  /**
   * When the frame before this one was an onset, its time: a peak of spectral flux, well over the recent run of it
   * (the median of the last half second or so) and over an absolute floor, so the small flux of vibrato never is one.
   */
  private onsetBefore(frame: Frame): number | null {
    const prev = this.lastFlux
    this.lastFlux = { time: frame.time, flux: frame.flux, before: prev?.flux ?? 0 }
    this.fluxes.push(frame.flux)
    if (this.fluxes.length > FLUX_HISTORY) this.fluxes.shift()
    if (!prev || prev.flux < prev.before || prev.flux < frame.flux) return null
    const typical = median(this.fluxes)
    return prev.flux >= ONSET_FLUX && prev.flux >= ONSET_OVER_TYPICAL * typical ? prev.time : null
  }

  /** Whether a note is sounding now. */
  get sounding(): boolean {
    return this.current !== null
  }

  /** The note sounding now, as far as it is known: its loudness and pitch so far. */
  get playing(): PlayedNote | null {
    const cur = this.current
    return cur && { ...cur.note, midi: this.reference(cur.frames), exact: cur.frames.some((f) => !f.byChroma) }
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
      const last = this.ended
      const midi = median(this.pending.map((f) => f.midi))
      const loudest = Math.max(...this.pending.map((f) => f.level))
      if (
        last &&
        this.pending[0].time - last.end < TAIL_SECONDS &&
        Math.abs(midi - last.midi) <= SPLIT_SEMITONES &&
        loudest < last.peak * TAIL_LEVEL
      ) {
        this.pending = [] // the last note's tail
        return
      }
      this.open(this.pending, out)
      this.pending = []
    }
  }

  private open(frames: Voiced[], out: NoteEvent[]) {
    const first = frames[0].time
    const since = this.ended?.end ?? -Infinity
    // at the onset just before its first frame, if there was one since the last note ended: YIN hears a note some
    // 40 ms after its attack, the flux at once. Failing that, at an onset passed over for a click just before: a note
    // begun on the beat is under its click, which can hide it from YIN for a few frames more (and the note before may
    // have been ended a frame after it, at the first frame YIN heard as different)
    const start =
      this.lastOnset <= first && first - this.lastOnset <= ONSET_LEAD && this.lastOnset >= since
        ? this.lastOnset
        : this.clickOnset <= first && first - this.clickOnset <= ONSET_LEAD + CLICK_AFTER && this.clickOnset >= since - ONSET_GAP
          ? this.clickOnset
          : first
    const note: PlayedNote = {
      id: this.nextId++,
      start,
      end: frames[frames.length - 1].time,
      midi: this.reference(frames),
      level: Math.max(...frames.map((f) => f.rms)),
      exact: frames.some((f) => !f.byChroma),
      // at the start, the latest frame alone: the earlier ones' windows still hold the note before, and its echo
      chroma: meanChroma(frames.slice(-1)),
    }
    const recent = frames.slice(-5).map((f) => ({ time: f.time, level: f.level }))
    this.current = { note, frames: [...frames], away: [], silent: 0, recent, onset: null,
      attack: this.lastOnset >= note.start - ONSET_LEAD ? this.lastOnset : null }
    out.push({ type: 'start', note: { ...note } })
  }

  private finish(end: number, out: NoteEvent[]) {
    const cur = this.current!
    this.current = null
    cur.note.end = Math.max(cur.note.start, end)
    cur.note.midi = this.reference(cur.frames)
    cur.note.exact = cur.frames.some((f) => !f.byChroma)
    cur.note.chroma = meanChroma(cur.frames)
    this.ended = { midi: cur.note.midi, end: cur.note.end, peak: Math.max(...cur.frames.map((f) => f.level)) }
    out.push({ type: 'end', note: cur.note })
  }

  /**
   * The note's pitch: the median of its frames with the attack (and, when long, the release) left out; of the frames
   * YIN measured, when there are any.
   */
  private reference(all: Voiced[]) {
    const measured = all.filter((f) => !f.byChroma)
    const frames = measured.length ? measured : all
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
  const measured = frames.filter((f) => !f.byChroma)
  const m = median((measured.length ? measured : frames).map((f) => f.midi))
  return frames.every((f) => apart(f, m) <= STEADY_SEMITONES)
}

function meanChroma(frames: Voiced[]): Chroma {
  const c = new Float32Array(12)
  for (const f of frames) for (let i = 0; i < 12; i++) c[i] += f.chroma[i] / frames.length
  return c
}

/** Semitones from a frame's pitch to `ref`; for a frame named by the chromagram, which has no octave, by name alone. */
function apart(f: Voiced, ref: number) {
  if (!f.byChroma) return Math.abs(f.midi - ref)
  const d = (((f.midi - ref) % 12) + 12) % 12
  return Math.min(d, 12 - d)
}

export function median(values: number[]) {
  if (!values.length) return NaN
  const s = [...values].sort((a, b) => a - b)
  const mid = s.length >> 1
  return s.length % 2 ? s[mid] : (s[mid - 1] + s[mid]) / 2
}
