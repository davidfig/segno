/**
 * What the stand shows while someone plays: the place it is sure of, or that it isn't.
 *
 * A follower always has one best guess, and a guess can be bars away after a few notes that were cracked, played
 * twice, gone back over or left out. This weighs every place the player could be instead (the forward pass of a hidden
 * Markov model): each note moves the weight along the score, by how well its time and then its pitch fit. A note on
 * time is most likely the next one, whatever its pitch; it may also be a stray, the same note again, one a little
 * further on or back, and, hardly ever, anywhere. There is a place off the score as well, for playing that fits
 * nowhere. How the weight is spread is how sure it is: when that thins, the place shown stays where it was, and when
 * it stays thin the player is lost, and the stand says so. Somewhere far takes several clear notes to outweigh what is
 * near, so one odd note never sends it there.
 *
 * It changes only what is shown during a take (the box, the page, the metronome's place). The review and the end of a
 * take go by the followers, which this leaves alone. No DOM.
 */
import { beforeAir, overAir } from './air'
import { eventPitchClasses } from './follower'
import type { AirBar, ScoreEvent } from './score'
import type { PlayedNote } from './segmenter'

/** `waiting`: nothing found yet. `unsure`: staying at the last sure place for now. `lost`: it no longer knows. */
export type Sureness = 'waiting' | 'sure' | 'unsure' | 'lost'

// what a note is, given the one before (shares)
const NEXT = 0.8
const SKIP = [0.08, 0.03, 0.015, 0.008, 0.004, 0.002, 0.001] // one event passed over, two, …
const STRAY = 0.12 // a crack, a held note breaking, a knock: the player hasn't moved
const STRAY_SAME = 0.7 // …of these, the ones at the pitch just heard: an airy note is heard in pieces
const STRAY_HELD = 0.4 // how often a piece comes, per quarter, while the note is still due to sound
const AGAIN = 0.05 // the same note played again
const BACK = [0.025, 0.02, 0.016, 0.01, 0.005, 0.003, 0.002, 0.001] // one event back, two, …
const UNTOLD = 0.1 // …and this much of those, when the note would sound the same as simply going on: nothing says it
const JUMP = 0.0004 // anywhere on the score
const OFF = 0.004 // playing that isn't the score…
const OFF_STAY = 0.9 // …and goes on not being it
// time, in quarters at the tempo kept: how near its beat a note comes
const TIME_SPREAD = 0.1 // …at least, and this share of the gap
const TIME_SHARE = 0.13
const REST_SHARE = 0.3 // …more after a rest of two quarters or more: entries aren't exact
const LONG_REST = 2
const LATE = 0.12 // share of notes that come after a pause of any length…
const LATE_LENGTH = 3 // …around this long
const ANY_TIME = 0.004
// pitch, in semitones, the take's own tuning allowed for
const PITCH_SPREAD = 0.35
const PITCH_WRONG = 0.18 // share of notes heard as some other pitch
const PITCH_WRONG_UNSURE = 0.5 // …when it was only named by its chromagram
const TUNING_MOST = 0.6
const TUNING_NOTES = 4
// counted in, the beat already says the place, so the tuning can be learnt sooner and from places less sure; by pitch
// that could settle on one a half step off
const TUNING_NOTES_COUNTED = 3
const TUNING_SURE_COUNTED = 0.5
// a breathy note is heard in many short pieces, named only roughly: pieces this close together (seconds), before this
// much of the time to the next note has gone, say nothing about the place
const PIECE = 0.25
const PIECE_SHARE = 0.6
const TEMPO_SPREAD = 0.45 // how far from the guess the tempo of a take started anywhere may be (natural log)
const TEMPO_EASE = 0.3
const TEMPO_FASTEST = 0.6
const TEMPO_SLOWEST = 1.8
const AT_FIRST = 0.25 // how often a take started anywhere starts at the first note in view
const IN_VIEW = 4 // times likelier that a take started anywhere starts in the music in view
// how much of the weight must be within a note of the place, or in its bar…
const SURE = 0.75 // …to show it, near where it was
const SURE_FAR = 0.9 // …or further off, or once lost, and for this many notes in a row
const FAR_NOTES = 2
const DOUBT = 0.72 // …and under this it is unsure
const LOST_NOTES = 4 // notes it stays unsure for before it is lost
const LOST_OFF = 0.6 // …or this much of the weight off the score
const TWIN = 4 // notes up to here that are the same as at another place: heard alone, the two can't be told apart
const TWIN_SHARE = 0.2 // …and one with this share of the likeliest's weight may be the place shown
const CLOSE = 3 // events on or back that are close by; so is anything in the same bar or the next

interface At {
  weight: number
  /** When its event was played, and the tempo then (seconds per quarter). */
  time: number
  spq: number
  /** The tempo is only a guess: started anywhere, with no second note yet to give it. */
  guessed: boolean
}

export class Place {
  /** The event shown, or -1 before there is one. */
  index = -1
  sureness: Sureness = 'waiting'
  /** How much of the weight is at the likeliest place. */
  confidence = 0
  /** The events in view (on the pages on the stand). */
  hint: () => { first: number; last: number } | null = () => null
  private timeline: ScoreEvent[]
  private pcs: number[][]
  /** Each event's onset in quarters at one tempo: the score's tempo marks counted in. */
  private due: number[] = []
  /** Seconds per quarter the take was counted in at, or null: then the tempo is whatever is heard. */
  private set: number | null
  private at = new Map<number, At>()
  private off = 0
  private offAt = { time: 0, spq: 1 }
  private doubted = 0
  private found = 0
  private foundAt = -1
  private offs: number[] = []
  private notes = 0 // heard since it began
  private last = -Infinity // when the last note began, pieces included
  /** The pitch of the note before. */
  private heard = 0

  /** `counted`: the take is counted in, so it starts where the follower puts the first note. */
  constructor(timeline: ScoreEvent[], counted: boolean) {
    this.timeline = timeline
    this.set = counted ? 1 : null
    this.pcs = timeline.map((e) => eventPitchClasses(e.midi))
  }

  /**
   * A note began. `guess` is where the follower puts the player (-1: nowhere) and the tempo it goes by. Returns whether
   * the place shown, or how sure it is, changed.
   */
  note(note: PlayedNote, guess: { position: number; secondsPerQuarter: number }): boolean {
    const { index, sureness } = this
    const since = note.start - this.last
    this.last = note.start
    if (!note.exact && since < PIECE && this.sounding(note.start)) return false
    if (!this.at.size && !this.off) {
      if (!this.begin(note, guess)) return false
    } else this.weigh(note)
    this.notes++
    this.settle()
    return this.index !== index || this.sureness !== sureness
  }

  /** The first note: counted in, near where the follower puts it; otherwise anywhere it fits. */
  private begin(note: PlayedNote, { position, secondsPerQuarter: spq }: { position: number; secondsPerQuarter: number }): boolean {
    const { timeline } = this
    if (this.set !== null) {
      if (position < 0) return false // before the count, nothing counts
      this.set = spq
    }
    this.due = dues(timeline, Math.max(0, position))
    const n = timeline.length
    const view = this.hint()
    for (let k = 0; k < n; k++) {
      const seen = view && k >= view.first && k <= view.last ? IN_VIEW : 1
      const prior = this.set === null ? (seen * (1 - AT_FIRST)) / n + (k === (view?.first ?? 0) ? AT_FIRST : 0) : k === position ? 0.9 : Math.abs(k - position) <= 3 ? 0.03 : 0
      if (prior) this.at.set(k, { weight: prior * (this.set === null ? this.pitch(note, k) : 1), time: note.start, spq, guessed: this.set === null })
    }
    this.off = this.set === null ? 0.2 / 12 : 0.01
    this.heard = note.midi
    this.offAt = { time: note.start, spq }
    this.normalise()
    return true
  }

  private weigh(note: PlayedNote) {
    const { timeline, due } = this
    const n = timeline.length
    const next = new Map<number, At & { most: number }>()
    const add = (k: number, weight: number, time: number, spq: number, guessed = false) => {
      const there = next.get(k)
      if (!there) return void next.set(k, { weight, most: weight, time, spq, guessed })
      there.weight += weight
      if (weight > there.most) Object.assign(there, { most: weight, time, spq, guessed })
    }
    const pitch: number[] = []
    const fits = (k: number) => (pitch[k] ??= this.pitch(note, k))
    const same = bell(fold(note.midi - this.heard), PITCH_SPREAD)
    this.heard = note.midi
    let jumping = this.off * (1 - OFF_STAY)
    for (const [i, a] of this.at) {
      const dt = Math.max(0, note.start - a.time)
      const x = dt / a.spq // quarters since
      jumping += a.weight * JUMP * anyTime(x)
      const step = (k: number, share: number) => {
        const dq = due[k] - due[i]
        if (beforeAir(timeline, i, k, x)) return
        const before = timeline[k - 1]
        const rested = timeline[k].q - (before.q + before.dur) >= LONG_REST
        if (a.guessed && dq > 0) {
          const spq = dt / dq
          const fit = bell(Math.log(spq / a.spq), TEMPO_SPREAD) / Math.max(x, 0.1) + ANY_TIME
          return add(k, a.weight * share * fit * fits(k), note.start, Math.max(0.12, Math.min(3, spq)))
        }
        add(k, a.weight * share * onTime(x, dq, rested) * fits(k), note.start, overAir(timeline, i, k) ? a.spq : this.tempo(a.spq, dt, dq))
      }
      if (i + 1 < n) step(i + 1, NEXT)
      SKIP.forEach((share, m) => i + 2 + m < n && step(i + 2 + m, share))
      // a stray keeps the time of the note it broke; after a crack, the note itself comes at once
      const crack = Math.exp(-dt / 0.15) / (0.15 / a.spq)
      const held = x < timeline[i].dur * 1.1 ? STRAY_HELD : anyTime(x)
      add(i, a.weight * STRAY * (0.4 * crack * fits(i) + 0.6 * held * (STRAY_SAME * same + (1 - STRAY_SAME) / 12)), a.time, a.spq, a.guessed)
      const untold = (k: number) => (i + 1 < n && this.alike(k, i + 1) ? UNTOLD : 1)
      const over = onTime(x, Math.max(0.25, timeline[i].dur), false)
      add(i, a.weight * AGAIN * untold(i) * over * fits(i), note.start, a.spq, a.guessed)
      const lost = x < timeline[i].dur * 0.5 ? 0.05 : 1 // nobody goes back before the note is half over
      BACK.forEach((share, m) => i - 1 - m >= 0 && add(i - 1 - m, a.weight * share * untold(i - 1 - m) * lost * anyTime(x) * fits(i - 1 - m), note.start, a.spq, a.guessed))
    }
    const x = Math.max(0, note.start - this.offAt.time) / this.offAt.spq
    if (jumping > 1e-12) {
      const spq = this.at.get(this.best())?.spq ?? this.offAt.spq
      for (let k = 0; k < n; k++) add(k, (jumping / n) * fits(k), note.start, spq)
      this.offAt.spq = spq
    }
    let on = 0
    for (const a of this.at.values()) on += a.weight
    this.off = ((on * OFF + this.off * OFF_STAY) * anyTime(x)) / 12
    this.offAt.time = note.start
    this.at = next
    this.normalise()
    this.tune(note)
  }

  private normalise() {
    let sum = this.off
    for (const a of this.at.values()) sum += a.weight
    // nothing left to go by: start again from the next note
    if (!(sum > 0) || !Number.isFinite(sum)) {
      this.at.clear()
      this.off = 0
      return
    }
    this.off /= sum
    for (const [k, a] of this.at) {
      a.weight /= sum
      if (a.weight < 1e-7) this.at.delete(k)
    }
  }

  private best(): number {
    let best = -1
    let most = 0
    for (const [k, a] of this.at) if (a.weight > most) [best, most] = [k, a.weight]
    return best
  }

  /** Decide what to show. */
  private settle() {
    let best = this.best()
    if (best < 0) return
    // a passage written twice: both places fit, and one of them is right. Take the one by the place shown, or in view, or
    // the first, and count the others as agreeing
    const { weight: most } = this.at.get(best)!
    const twins = [best]
    for (const k of this.at.keys()) if (!this.near(best, k) && !this.near(k, best) && this.twin(k, best)) twins.push(k)
    if (twins.length > 1 && !(this.index >= 0 && this.near(this.index, best))) {
      const view = this.hint()
      const far = (k: number) => (this.index >= 0 ? Math.abs(k - this.index) : view && k >= view.first && k <= view.last ? k : k + this.timeline.length)
      best = twins.filter((k) => this.at.get(k)!.weight >= most * TWIN_SHARE).reduce((a, b) => (far(b) < far(a) ? b : a))
    }
    const { bar } = this.timeline[best]
    let here = 0
    for (const [k, a] of this.at) if (Math.abs(k - best) <= 1 || this.timeline[k].bar === bar || twins.includes(k)) here += a.weight
    this.confidence = here
    this.found = here >= SURE_FAR && (this.foundAt < 0 || this.near(this.foundAt, best)) ? this.found + 1 : here >= SURE_FAR ? 1 : 0
    this.foundAt = here >= SURE_FAR ? best : -1
    const settled = this.sureness === 'sure' || this.sureness === 'unsure' || (this.sureness === 'waiting' && this.set !== null)
    if ((settled && here >= SURE && (this.index < 0 || this.near(this.index, best))) || this.found >= FAR_NOTES) {
      this.index = best
      this.sureness = 'sure'
      this.doubted = 0
    } else if (this.sureness === 'sure') {
      // still near and not much in doubt: stay
      if (here >= DOUBT && this.near(this.index, best)) return
      this.sureness = 'unsure'
      this.doubted = 1
    } else if (this.sureness === 'unsure' && (++this.doubted >= LOST_NOTES || this.off > LOST_OFF)) this.sureness = 'lost'
  }

  /** At the likeliest place, a note is still sounding, well before the next is due. */
  private sounding(time: number): boolean {
    const best = this.best()
    const here = this.at.get(best)
    if (!here || here.guessed) return false
    // (its written length, not a rest after it)
    const gap = Math.min(this.timeline[best].dur, best + 1 < this.due.length ? this.due[best + 1] - this.due[best] : Infinity)
    return (time - here.time) / here.spq < gap * PIECE_SHARE
  }

  private alike(a: number, b: number): boolean {
    const [x, y] = [this.pcs[a], this.pcs[b]]
    return x.length === y.length && x.every((pc, i) => pc === y[i])
  }

  /** The notes up to `a` are those up to `b`, as far back as has been heard. */
  private twin(a: number, b: number): boolean {
    const back = Math.min(TWIN, this.notes)
    if (a < back || b < back) return a === b
    for (let i = 0; i <= back; i++) {
      if (!this.alike(a - i, b - i)) return false
      if (i && Math.abs(this.due[a] - this.due[a - i] - (this.due[b] - this.due[b - i])) > 0.01) return false
    }
    return true
  }

  /** The tempo it goes by at the place shown, seconds per quarter, or null when it isn't sure. */
  get secondsPerQuarter(): number | null {
    return (this.sureness === 'sure' && this.at.get(this.index)?.spq) || null
  }

  /** The place shown, when its note was played, and the tempo then; null before there is one. */
  get shown(): { position: number; time: number; secondsPerQuarter: number } | null {
    const here = this.at.get(this.index)
    return here ? { position: this.index, time: here.time, secondsPerQuarter: here.spq } : null
  }

  /** The bars of air the player should be in at `now`, waited through with nothing to hear; null when not in any. */
  airAt(now: number): AirBar[] | null {
    const { shown } = this
    const air = this.timeline[this.index + 1]?.air
    if (!shown || !air || this.sureness === 'lost') return null
    const { q } = this.timeline[this.index]
    const from = this.timeline[this.index + 1].q - air[0].before - q
    return (now - shown.time) / shown.secondsPerQuarter >= from ? air : null
  }

  /** Seconds from `now` until event `index` is due, at the tempo kept. */
  timeUntil(index: number, now: number): number {
    const here = this.at.get(this.index)
    return here ? (this.due[index] - this.due[this.index]) * here.spq - (now - here.time) : Infinity
  }

  private near(a: number, b: number): boolean {
    const [from, to] = [this.timeline[a], this.timeline[b]]
    return Math.abs(a - b) <= CLOSE || to.bar === from.bar || to.bar === from.bar + 1
  }

  /** How likely event `k` is to be heard as this note. */
  private pitch(note: PlayedNote, k: number): number {
    const d = Math.min(...this.pcs[k].map((pc) => Math.abs(fold(note.midi - this.tuning - pc))))
    const wrong = note.exact ? PITCH_WRONG : PITCH_WRONG_UNSURE
    return (1 - wrong) * bell(d, PITCH_SPREAD) + wrong / 12
  }

  private tempo(spq: number, dt: number, dq: number): number {
    if (!(dq > 0)) return spq
    const heard = dt / dq
    if (heard > spq * 0.7 && heard < spq * 1.4) spq += TEMPO_EASE * Math.min(1, dq) * (heard - spq)
    if (this.set === null) return Math.max(0.12, Math.min(3, spq))
    return Math.max(this.set * TEMPO_FASTEST, Math.min(this.set * TEMPO_SLOWEST, spq))
  }

  /** How far the whole take is from true (a mute, a cold instrument): the median of the notes it is sure of. */
  private tuning = 0
  private tune(note: PlayedNote) {
    const best = this.best()
    const e = this.timeline[best]
    if (!e || !note.exact || e.midi.length > 1 || this.at.get(best)!.weight < (this.set === null ? SURE : TUNING_SURE_COUNTED)) return
    const off = fold(note.midi - e.midi[0])
    if (Math.abs(off) >= 1) return
    this.offs.push(off)
    if (this.offs.length > 24) this.offs.shift()
    if (this.offs.length < (this.set === null ? TUNING_NOTES : TUNING_NOTES_COUNTED)) return
    const s = [...this.offs].sort((a, b) => a - b)
    this.tuning = Math.max(-TUNING_MOST, Math.min(TUNING_MOST, s[s.length >> 1]))
  }
}

/** How likely a note is to come `x` quarters after one written `dq` before it. */
function onTime(x: number, dq: number, rested: boolean): number {
  const spread = TIME_SPREAD + (rested ? REST_SHARE : TIME_SHARE) * dq
  const late = x > dq ? (LATE * Math.exp(-(x - dq) / LATE_LENGTH)) / LATE_LENGTH : 0
  return (1 - LATE) * bell(x - dq, spread) + late + ANY_TIME
}

/** How likely a note that has no time of its own is to come `x` quarters after the last. */
const anyTime = (x: number) => Math.exp(-x / 3) / 3 + ANY_TIME

const bell = (d: number, spread: number) => Math.exp(-0.5 * (d / spread) ** 2) / (spread * 2.5066)

/** Each event's onset in quarters of the tempo at event `from`. */
function dues(timeline: ScoreEvent[], from: number): number[] {
  const start = timeline[from]
  const next = timeline.find((e) => e.q > start.q)
  const msPerQuarter = next ? (next.ms - start.ms) / (next.q - start.q) : 0
  if (!(msPerQuarter > 0)) return timeline.map((e) => e.q)
  return timeline.map((e) => e.ms / msPerQuarter)
}

/** Semitones, octaves left out: -6 to 6. */
function fold(d: number) {
  return d - 12 * Math.round(d / 12)
}
