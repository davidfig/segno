/**
 * Following by the count: where the player is from the beat counted in and the rhythm of what is heard since, for a take
 * that starts where the count-in says (the guide's, a coach's, Listen's when it counts in). The other follower (`follower.ts`) goes by pitch, so
 * someone can start anywhere; it loses a player whose notes are off pitch, crack or are half air, and can't place a
 * line on one note at all. Here the player is taken at their word: the note heard when an event is due is that event,
 * whatever its pitch, and pitch only leans between places the rhythm likes about equally.
 *
 * It keeps every way of laying the notes heard so far along the score, each with its cost and its own idea of the
 * tempo, and the cheapest says where the player is (a Viterbi search). So one odd note doesn't decide anything: a
 * cracked attack that looked like the next note is put right by the notes after it. What costs: a gap longer or shorter
 * than the score's, an event with no note, a note with no event, and a little for a note of another name. It never goes
 * back: playing a passage again is another take.
 *
 * The count says where the music starts, and the first note heard says when: a player who comes in late starts from the
 * first event all the same, with the metronome or without, unless something without a pitch was heard as it was due.
 */
import { beforeAir, overAir } from './air'
import { eventPitchClasses, type FollowUpdate, type Pass } from './follower'
import type { ScoreEvent } from './score'
import type { PlayedNote, Unclear } from './segmenter'

/** Where a counted-in take starts. */
export interface Count {
  /** Quarters from the start of the music that the count-in leads to. */
  q: number
  /** Where the bar it leads to starts, in the same quarters: a pickup's notes can come before `q`, but never an earlier bar's. */
  bar: number
  secondsPerQuarter: number
  /** When that beat falls, seconds on the session's clock, or null while that isn't known yet. */
  at: () => number | null
  /** Whether the metronome could be heard as this note began: someone who drops out comes back in where it is. */
  clicking?: (note: PlayedNote) => boolean
}

const REACH = 16 // events a gap may pass over
const EXTRA = 0.55 // a note the score doesn't have: half of a cracked one, a held note breaking
const EXTRA_SAME = 0.35 // …of the same name as the note before it, which most likely is that note breaking
const MISSED = 0.6 // an event of a quarter or more with no note heard; shorter ones by their length, as lateness is by time…
const MISSED_LEAST = 0.2
const MISSED_UNCLEAR = 0.2 // …when there was sound just then with no pitch in it (air)
const MISSED_AIRY_IN = 0.04 // …and at the start, when it lasted like a note: under LATE_IN, so it was the first note, not a late one
const CLICKING = 0.35 // share of that when the metronome is heard, which says how many beats went by
const EXTRA_AFTER = 1 // a note the score doesn't have, when it comes past the next event's time by the metronome heard
const LATE = 0.8 // per quarter later than the score's gap (less, over a long gap)…
const LATE_MOST = 1.3 // …and at most: a stumble or a breath can last as long as it likes
const EARLY = 3 // per share of the gap that is missing
const TIME_SLACK = 0.1
const AFTER_REST = 0.4 // what lateness costs after a rest of two quarters or more, or at the start: entries aren't exact
const LATE_AIR = 0.3 // …and at most after bars of air, metronome or not: nobody blows for just as long as is written…
const EARLY_AIR = 1.5 // …and what coming early costs then
const LATE_IN = 0.15 // …and at most for the first note, under MISSED_LEAST: however late it is, it's the first note
const REST = 2
const BAR_SLACK = 0.05 // quarters: the bar map sums the file's durations, which can drift some thousandths from Verovio's onsets
const NEAR = 0.7 // semitones off that count as the note written
const NEXT = 1.5 // …and as its neighbour
const PITCH_NEXT = 0.2
const PITCH_OTHER = 0.45 // under EXTRA + MISSED by far: another note in the right place is still that place
const TEMPO_EASE = 0.3 // how much of the way one gap of a quarter or more moves the tempo
const TEMPO_FASTEST = 0.6 // the tempo stays within this and this share of the seconds per quarter counted in
const TEMPO_SLOWEST = 1.8
const TUNING_MOST = 0.6 // semitones the whole take can be off
const TUNING_NOTES = 4

/** One way of laying the notes along the score: its last placed note, and the one before. */
interface Way {
  cost: number
  event: number
  time: number
  spq: number
  pair: Placed | null
}

interface Placed {
  note: number
  event: number
  before: Placed | null
}

export class CountFollower {
  readonly timeline: ScoreEvent[]
  position = -1
  passes: Pass[] = []
  secondsPerQuarter: number
  matchedAt = 0
  /** (Only the other follower chooses by the page in view.) */
  hint: () => { first: number; last: number } | null = () => null
  /** Where it started: fixed at the first note, so the review can go by it once the clocks have stopped. */
  count: Count
  private pcs: number[][]
  /** Each event's onset in quarters at the starting tempo, from where the count led: the score's tempo marks counted in. */
  private due: number[] = []
  private clicked = new Map<number, boolean>()
  /** The best way ending at each event; -1 is before the first. */
  private ways = new Map<number, Way>()
  private best: Way | null = null
  private notes: PlayedNote[] = []
  private tuning = 0
  private unclear: Unclear[]

  constructor(timeline: ScoreEvent[], count: Count, unclear: Unclear[] = []) {
    this.timeline = timeline
    this.count = count
    this.unclear = unclear
    this.secondsPerQuarter = count.secondsPerQuarter
    this.pcs = timeline.map((e) => eventPitchClasses(e.midi))
  }

  get locked() {
    return this.position >= 0
  }

  timeUntil(index: number, now: number) {
    if (this.position < 0) return Infinity
    return (this.due[index] - this.due[this.position]) * this.secondsPerQuarter - (now - this.matchedAt)
  }

  /** Seconds event `index` is written to last, at the tempo kept and with the score's tempo marks. */
  lengthOf(index: number): number {
    const { dur, q } = this.timeline[index]
    let before = index - 1
    while (before >= 0 && this.timeline[before].q >= q) before--
    const pace = before >= 0 && this.due.length ? (this.due[index] - this.due[before]) / (q - this.timeline[before].q) : 1
    return dur * pace * this.secondsPerQuarter
  }

  /** A note has just started. Returns where that puts the player, if it moved. */
  noteStart(note: PlayedNote): FollowUpdate | null {
    if (!this.ways.size) {
      // before the metronome has started, nothing has been counted in: not part of the take
      const at = this.count.at()
      if (at === null) return null
      const { q, bar, secondsPerQuarter } = this.count
      const { clicking } = this.count
      const { clicked } = this
      this.count = {
        q,
        bar,
        secondsPerQuarter,
        at: () => at,
        clicking: (n) => {
          if (!clicked.has(n.id)) clicked.set(n.id, clicking?.(n) ?? false)
          return clicked.get(n.id)!
        },
      }
      this.due = dueFrom(this.timeline, q)
      // the page on the stand may be a later one: from the first event there
      const from = this.timeline.findIndex((e) => e.q >= bar - BAR_SLACK)
      const before = (from < 0 ? this.timeline.length : from) - 1
      this.ways.set(before, { cost: 0, event: before, time: at, spq: this.count.secondsPerQuarter, pair: null })
    }
    const id = this.notes.push(note) - 1
    const clicking = this.count.clicking!(note)
    const next = new Map<number, Way>()
    const keep = (way: Way) => {
      const there = next.get(way.event)
      if (!there || way.cost < there.cost) next.set(way.event, way)
    }
    const cheapest = Math.min(...[...this.ways.values()].map((w) => w.cost))
    for (const way of this.ways.values()) {
      if (way.cost > cheapest + 6) continue // too far behind to win
      const last = way.pair && this.notes[way.pair.note]
      const again = last && Math.abs(fold(note.midi - last.midi)) < NEAR
      const following = this.timeline[way.event + 1]
      const past = clicking && way.pair && following && (note.start - way.time) / way.spq > this.due[way.event + 1] - this.due[way.event] + 0.5
      keep({ ...way, cost: way.cost + (past ? EXTRA_AFTER : again ? EXTRA_SAME : EXTRA) })
      let missed = 0
      for (let k = way.event + 1; k < this.timeline.length && k <= way.event + REACH; k++) {
        if (way.pair && beforeAir(this.timeline, way.event, k, (note.start - way.time) / way.spq)) break
        const { cost, spq } = this.gap(way, k, note.start, clicking)
        keep({
          cost: way.cost + missed + cost + this.pitch(note, k),
          event: k,
          time: note.start,
          spq,
          pair: { note: id, event: k, before: way.pair },
        })
        missed += this.missing(way, k) * (clicking && way.pair ? CLICKING : 1)
      }
    }
    this.ways = next
    let best: Way | null = null
    for (const way of next.values()) if (!best || way.cost < best.cost) best = way
    this.best = best
    this.tune()
    if (!best?.pair) return null
    const was = this.position
    this.position = best.event
    this.secondsPerQuarter = best.spq
    this.matchedAt = best.time
    let first = best.pair
    while (first?.before) first = first.before
    this.passes = [{ start: 0, first: first?.event ?? best.event, last: best.event }]
    if (best.event === was) return null
    return { index: best.event, event: this.timeline[best.event], jumped: false, moved: best.event < was }
  }

  /** Which event each note was, for the review: the cheapest way through the whole take. */
  placed(): Map<PlayedNote, number> {
    const out = new Map<PlayedNote, number>()
    for (let p = this.best?.pair ?? null; p; p = p.before) out.set(this.notes[p.note], p.event)
    return out
  }

  /** What it costs for event `k` to come at `time` after `way`, and the tempo then. */
  private gap(way: Way, k: number, time: number, clicking: boolean): { cost: number; spq: number } {
    const e = this.timeline[k]
    const start = !way.pair
    const dq = this.due[k] - (start ? 0 : this.due[way.event])
    const dt = time - way.time
    const off = dt / way.spq - dq // quarters late
    const air = !start && overAir(this.timeline, way.event, k)
    let cost: number
    if (off >= 0) {
      const before = this.timeline[k - 1]
      // an entry, or the last note held back: nothing after it would put an "extra" right
      const free = !before || e.q - (before.q + before.dur) >= REST || k === this.timeline.length - 1
      const late = (LATE * Math.max(0, off - TIME_SLACK)) / Math.sqrt(Math.max(1, dq))
      // with the metronome heard, time passes: beats left out are beats gone, not a pause
      cost = start ? Math.min(LATE_IN, late * AFTER_REST) : air ? Math.min(LATE_AIR, late * AFTER_REST) : clicking ? late : Math.min(LATE_MOST, late) * (free ? AFTER_REST : 1)
    } else if (dq < 1e-6 || start) {
      cost = Math.min(LATE_MOST, LATE * Math.max(0, -off - TIME_SLACK))
    } else {
      cost = (air ? EARLY_AIR : EARLY) * Math.max(0, -off / dq - TIME_SLACK)
    }
    let spq = way.spq
    if (!start && dq > 0 && !air) {
      const heard = dt / dq
      // a gap near the beat says how fast it is going; one far off it is a stumble, not a tempo
      if (heard > spq * 0.7 && heard < spq * 1.4) spq += TEMPO_EASE * Math.min(1, dq) * (heard - spq)
      const set = this.count.secondsPerQuarter
      spq = Math.max(set * TEMPO_FASTEST, Math.min(set * TEMPO_SLOWEST, spq))
    }
    return { cost, spq }
  }

  /** What it costs to pass over event `k`: less when something without a pitch was sounding as it was due. */
  private missing(way: Way, k: number): number {
    const whole = Math.max(MISSED_LEAST, MISSED * Math.min(1, this.timeline[k].dur))
    // after bars of air, the sound may be the air going on
    if (way.pair && overAir(this.timeline, way.event, k)) return whole
    const due = way.time + (this.due[k] - (way.pair ? this.due[way.event] : 0)) * way.spq
    // the first stretch that ends late enough (they are in order)
    let lo = 0
    let hi = this.unclear.length
    while (lo < hi) {
      const mid = (lo + hi) >> 1
      if (this.unclear[mid].end < due - 0.3) lo = mid + 1
      else hi = mid
    }
    let heard = false
    for (; lo < this.unclear.length && this.unclear[lo].start < due + 0.3; lo++) {
      const lasted = this.unclear[lo].end - this.unclear[lo].start
      const half = (this.timeline[k].dur * way.spq) / 2
      // (begun as this event was due, so that one breath isn't several short notes)
      if (!way.pair && lasted >= Math.min(0.35, half) && Math.abs(this.unclear[lo].start - due) < Math.min(0.3, half)) return MISSED_AIRY_IN
      if (lasted > 0.05) heard = true
    }
    if (heard) return MISSED_UNCLEAR
    return whole
  }

  private pitch(note: PlayedNote, k: number): number {
    const d = Math.min(...this.pcs[k].map((pc) => Math.abs(fold(note.midi - this.tuning - pc))))
    const cost = d <= NEAR ? 0 : d <= NEXT ? PITCH_NEXT : PITCH_OTHER
    return note.exact ? cost : cost / 2
  }

  /** How far the whole take is from true (a mute, a cold instrument): the median of its placed notes. */
  private tune() {
    const offs: number[] = []
    for (let p = this.best?.pair ?? null; p && offs.length < 24; p = p.before) {
      const { midi, exact } = this.notes[p.note]
      const off = fold(midi - this.timeline[p.event].midi[0])
      if (exact && this.timeline[p.event].midi.length === 1 && Math.abs(off) < 1) offs.push(off)
    }
    if (offs.length < TUNING_NOTES) return
    offs.sort((a, b) => a - b)
    this.tuning = Math.max(-TUNING_MOST, Math.min(TUNING_MOST, offs[offs.length >> 1]))
  }
}

/** Each event's onset in quarters of the tempo at `q`, counted from there. */
function dueFrom(timeline: ScoreEvent[], q: number): number[] {
  const at = Math.max(0, timeline.findIndex((e) => e.q >= q - 1e-6))
  const from = timeline[at]
  const next = timeline.find((e) => e.q > from.q)
  const msPerQuarter = next ? (next.ms - from.ms) / (next.q - from.q) : 0
  if (!(msPerQuarter > 0)) return timeline.map((e) => e.q - q)
  return timeline.map((e) => (e.ms - from.ms) / msPerQuarter + from.q - q)
}

/** Semitones, octaves left out: -6 to 6. */
function fold(d: number) {
  return d - 12 * Math.round(d / 12)
}
