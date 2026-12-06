/**
 * Live score following: where in the score is the player, note by note?
 *
 * Pitches are compared as pitch classes, not octaves, so a bass reading an octave below the written pitch follows with
 * no setting, and an octave slip in the pitch tracker doesn't derail it. On each note it looks a few events ahead of
 * the last match. When it isn't locked on, or a few notes in a row fit nowhere ahead, it relocates: the last few
 * played notes are aligned against the whole score, and ties go to the place nearest where it was (or to the page in
 * view). Every jump starts a new pass, which the review compares with the score separately.
 */
import { similarity, template, type Chroma } from './chroma'
import type { ScoreEvent } from './score'
import type { PlayedNote } from './segmenter'

export interface Pass {
  /** Seconds: notes from here until the next pass's start belong to this pass. */
  start: number
  /** Range of score events matched in the pass. */
  first: number
  last: number
}

export interface FollowUpdate {
  index: number
  event: ScoreEvent
  /** A jump: this note started a new pass. */
  jumped: boolean
  /** The pass so far turned out to be at another place that sounds the same (see `Follower.twins`). */
  moved: boolean
}

const AHEAD = 7 // events looked at past the last match
const SKIP_COST = 0.5
// once the tempo is known, a note's timing helps place it: where the beat says the player should be by now. In fast
// runs of notes that sound alike (16th double stops over a pedal) pitch can't tell the events apart and a note the
// tracker missed would put the follower a note behind for good. Skipping costs less then, since timing vouches for
// it, and the timing cost is capped so a pause, rubato or a late note never outweighs the pitch.
const TIMED_SKIP_COST = 0.2
// …rising after a held note, to this at most. A narrow window: over the 0.21 that rubato on a held note can make
// between two like events a 16th apart (the first is right), under the 0.3 by which an event long past (left out)
// outweighs the next one come early
const LONG_SKIP_COST = 0.25
const SKIP_EARLY = 0.15 // quarters (per quarter since the last match) an event passed over may still be from due
// the note's chromagram against what each candidate should sound like (its notes and their harmonics), relative to the
// best fit among them: under a pedal (every double stop in bar 131 has a G) the pitch the tracker hears fits every
// event alike, but the chromagram sees both notes, and tells G with B♭ from G with D
const CHROMA_COST = 3
const CHROMA_CAP = 0.7 // …at most: enough to choose between neighbours, not to justify jumping several events ahead
const TIME_COST = 2 // per quarter note between where the beat says and the event
const MAX_TIME_COST = 0.6
const STAY_COST = 0.8 // the same event again: a re-attack the score doesn't have
const ACCEPT = 1.1 // a match two events on, or a semitone one event on
const LOST_AFTER = 3 // unmatched notes in a row before relocating
const QUERY = 12 // played notes aligned when relocating, at most
const MIN_RELOCATE = 4 // …and how many are needed at least
const TEMPO_MATCHES = 8
const TEMPO_REST = 2 // quarters of rest after which the tempo is counted afresh: nobody counts a tutti exactly

export class Follower {
  readonly timeline: ScoreEvent[]
  /** Index of the last matched event, or -1. */
  position = -1
  locked = false
  passes: Pass[] = []
  /** Seconds per quarter note, from recent matches (the score's tempo until there are some). */
  secondsPerQuarter: number
  /** When the last match was played, seconds. */
  matchedAt = 0
  /** The events in view (on the pages on the stand), preferred when nothing else decides between places. */
  hint: () => { first: number; last: number } | null = () => null

  private pcs: number[][]
  private templates: Chroma[]
  private recent: { pc: number; time: number }[] = []
  private unmatched = 0
  /** Notes since the last one that matched, and when the first of them started. */
  private sinceMatch = 0
  private unmatchedFrom = 0
  /** Places the last relocation found equally good, and their offsets from the one it chose. */
  private tied: number[] = []
  private twins: number[] = []
  private matches: { time: number; q: number }[] = []

  constructor(timeline: ScoreEvent[]) {
    this.timeline = timeline
    this.pcs = timeline.map((e) => eventPitchClasses(e.midi))
    this.templates = timeline.map((e) => template(e.midi))
    const last = timeline[timeline.length - 1]
    this.secondsPerQuarter = last && last.q > 0 ? last.ms / 1000 / last.q : 0.5
  }

  /** A note has just started. Returns where that puts the player, if it moved. */
  noteStart(note: PlayedNote): FollowUpdate | null {
    const pc = pitchClass(Math.round(note.midi))
    this.recent.push({ pc, time: note.start })
    if (this.recent.length > QUERY) this.recent.shift()
    if (this.sinceMatch++ === 0) this.unmatchedFrom = note.start

    if (this.locked) {
      const step = this.stepFrom(this.position, pc, note.start, note.chroma, Math.min(1, this.unmatched))
      if (step !== null) {
        this.unmatched = 0
        this.sinceMatch = 0
        if (step === this.position) return null
        return this.moveTo(step, note.start, false)
      }
      this.unmatched++
      if (this.unmatched < LOST_AFTER) return null
    }
    const index = this.relocate()
    if (index === null) {
      if (this.unmatched >= LOST_AFTER) this.locked = false
      return null
    }
    const first = this.position < 0
    // the place chosen last time may have been the wrong one of two that sounded alike (a repeat in view): if this
    // place carries straight on from one of those, the player was there all along, so the pass moves rather than ends
    const twin = this.twins.find((o) => {
      const ahead = index - o - this.position
      return ahead >= -1 && ahead <= AHEAD + LOST_AFTER
    })
    this.twins = this.tied.filter((t) => Math.abs(t - index) > 2).map((t) => t - index)
    if (!first && twin !== undefined) {
      const pass = this.passes[this.passes.length - 1]
      pass.first += twin
      pass.last += twin
      this.matches = []
      this.locked = true
      this.unmatched = 0
      return this.moveTo(index, note.start, false, true)
    }
    // a new pass starts with the first note that didn't fit where the player had been
    const from = this.unmatchedFrom
    const jumped = !first && (index <= this.position || index > this.position + AHEAD)
    // the first pass takes everything from the start of the take; a jump starts a new one where its notes began
    if (!this.passes.length) this.passes.push({ start: 0, first: -1, last: -1 })
    else if (jumped && this.passes[this.passes.length - 1].first >= 0) this.passes.push({ start: from, first: -1, last: -1 })
    if (first || jumped) this.matches = []
    this.locked = true
    this.unmatched = 0
    return this.moveTo(index, note.start, jumped)
  }

  /** Seconds from `now` until event `index` is due, at the played tempo. */
  timeUntil(index: number, now: number) {
    if (this.position < 0) return Infinity
    const dq = this.timeline[index].q - this.timeline[this.position].q
    return dq * this.secondsPerQuarter - (now - this.matchedAt)
  }

  private moveTo(index: number, time: number, jumped: boolean, moved = false): FollowUpdate {
    if (this.position >= 0 && index > this.position) {
      const before = this.timeline[index - 1]
      if (this.timeline[index].q - (before.q + before.dur) >= TEMPO_REST) this.matches = []
    }
    this.position = index
    this.sinceMatch = 0
    this.matchedAt = time
    if (!this.passes.length) this.passes.push({ start: 0, first: -1, last: -1 })
    const pass = this.passes[this.passes.length - 1]
    pass.first = pass.first < 0 ? index : Math.min(pass.first, index)
    pass.last = Math.max(pass.last, index)
    this.matches.push({ time, q: this.timeline[index].q })
    if (this.matches.length > TEMPO_MATCHES) this.matches.shift()
    this.updateTempo()
    return { index, event: this.timeline[index], jumped, moved }
  }

  /** The best place for a note starting just after `from` at `time`, or null when nothing ahead fits. */
  /**
   * `played` notes went by unplaced since `from` (heard as no event near enough): the last one most likely was the next
   * event, misheard, so one event is passed over for nothing. More than one isn't: a run of unplaced notes is as likely
   * noise, or the player somewhere else, which relocating settles.
   */
  private stepFrom(from: number, pc: number, time: number, chroma?: Chroma, played = 0): number | null {
    const timed = from >= 0 && this.matches.length >= TEMPO_MATCHES / 2
    const due = timed ? this.timeline[from].q + (time - this.matchedAt) / this.secondsPerQuarter : 0
    // the beat's guess drifts with the time since the last match (rubato on a held note), so it's held to that: off by
    // a quarter after a 16th is a lot, after a note held two beats it isn't
    const since = timed ? Math.max(1, due - this.timeline[from].q) : 1
    const late = (k: number) =>
      timed ? Math.min(MAX_TIME_COST, (TIME_COST * Math.abs(this.timeline[k].q - due)) / since) : 0
    // …and a skip is cheapest while the beat is a good guess, dearer after a held note
    const skip = timed ? Math.min(LONG_SKIP_COST, TIMED_SKIP_COST * since) : SKIP_COST
    const last = Math.min(this.timeline.length - 1, from + AHEAD)
    const fits = new Map<number, number>()
    if (chroma && chroma.some((v) => v > 0)) for (let k = Math.max(0, from); k <= last; k++) fits.set(k, similarity(chroma, this.templates[k]))
    const bestFit = fits.size ? Math.max(...fits.values()) : 0
    const unlike = (k: number) => (fits.size ? Math.min(CHROMA_CAP, CHROMA_COST * (bestFit - fits.get(k)!)) : 0)
    let best: number | null = null
    let bestCost = ACCEPT
    if (from >= 0 && this.pcs[from].includes(pc)) [best, bestCost] = [from, STAY_COST + late(from) + unlike(from)]
    for (let k = from + 1; k <= last; k++) {
      // a skip passes over notes that went by unheard, and that takes time: never over an event not yet due
      if (timed && k > from + 1 && this.timeline[k - 1].q > due + SKIP_EARLY * since) break
      const cost = pitchCost(pc, this.pcs[k]) + skip * Math.max(0, k - from - 1 - played) + late(k) + unlike(k)
      if (cost < bestCost) [best, bestCost] = [k, cost]
    }
    return best
  }

  /**
   * Align the last few played notes against the whole score, ending on the newest. Smith–Waterman scoring, with the
   * newest note required to land on an event: the place that answers is where the player is now. Places that fit
   * equally well by pitch are told apart by rhythm, then by nearness.
   */
  private relocate(): number | null {
    // only the notes since the last match: the ones before it fit where the player was, not where they are
    this.tied = []
    const query = this.recent.slice(-Math.min(this.recent.length, this.sinceMatch))
    if (query.length < MIN_RELOCATE) return null
    const m = query.length
    const n = this.timeline.length
    const MATCH = 2, NEAR = -0.5, WRONG = -1, GAP = -1.5
    // rows: query notes; row[j] = best local alignment ending with this query note on event j
    let prev = new Float32Array(n + 1)
    let row = new Float32Array(n + 1)
    for (let i = 1; i <= m; i++) {
      row[0] = 0
      for (let j = 1; j <= n; j++) {
        const d = pcDistance(query[i - 1].pc, this.pcs[j - 1])
        const sub = d === 0 ? MATCH : d === 1 ? NEAR : WRONG
        // up: a played note the score doesn't have; left: a score event not played
        row[j] = Math.max(0, prev[j - 1] + sub, prev[j] + GAP, row[j - 1] + GAP)
      }
      ;[prev, row] = [row, prev]
    }
    // the last row is in `prev`; the newest note must be on an event of its own pitch
    const newest = query[m - 1].pc
    let bestScore = 0
    let ties: number[] = []
    for (let j = 1; j <= n; j++) {
      if (pcDistance(newest, this.pcs[j - 1]) !== 0) continue
      const s = prev[j]
      if (s > bestScore + 1e-6) [bestScore, ties] = [s, []]
      if (Math.abs(s - bestScore) <= 1e-6) ties.push(j - 1)
    }
    // at least MIN_RELOCATE notes' worth of agreement
    if (bestScore < MATCH * MIN_RELOCATE - 1) return null

    if (ties[ties.length - 1] - ties[0] > 2) {
      // music repeats itself (sequences, recapitulations): the same pitches in another rhythm are another place
      const scored = ties.map((t) => ({ t, misfit: this.rhythmMisfit(t) })).sort((a, b) => a.misfit - b.misfit)
      const best = scored[0].misfit
      const close = scored.filter((x) => x.misfit <= best * 1.5 + 0.03)
      // still more than one place: wait for more notes, while there is room to
      if (close[close.length - 1].t - close[0].t > 2 && query.length < QUERY && this.sinceMatch < QUERY) return null
      ties = close.map((x) => x.t).sort((a, b) => a - b)
    }
    // still tied (a repeat, a recapitulation): the music in view first, then the place nearest where the player was
    this.tied = ties
    const view = this.hint()
    const inView = view ? ties.filter((t) => t >= view.first && t <= view.last) : []
    if (inView.length) ties = inView
    const ref = this.position >= 0 ? this.position : (view?.first ?? null)
    let index = ties[0]
    if (ref !== null) for (const t of ties) if (Math.abs(t - ref) < Math.abs(index - ref)) index = t
    return index
  }

  /**
   * How badly the notes played since the last match fit the rhythm of the events ending at `end`, taken one note per
   * event: the scatter of their onsets about a straight line against score time, in quarter notes.
   */
  private rhythmMisfit(end: number): number {
    const count = Math.max(MIN_RELOCATE, Math.min(this.sinceMatch, this.recent.length, 8))
    const notes = this.recent.slice(-count)
    const first = end - notes.length + 1
    if (first < 0) return Infinity
    const qs = notes.map((_, k) => this.timeline[first + k].q)
    const ts = notes.map((x) => x.time)
    const mq = qs.reduce((a, b) => a + b, 0) / qs.length
    const mt = ts.reduce((a, b) => a + b, 0) / ts.length
    let num = 0
    let den = 0
    qs.forEach((q, k) => ((num += (q - mq) * (ts[k] - mt)), (den += (q - mq) ** 2)))
    if (den === 0) return Infinity
    const spq = num / den
    if (!(spq > 0.1 && spq < 3)) return Infinity
    let sum = 0
    qs.forEach((q, k) => (sum += (ts[k] - (mt + spq * (q - mq))) ** 2))
    return Math.sqrt(sum / qs.length) / spq
  }

  private updateTempo() {
    const pts = this.matches
    if (pts.length < 4) return
    const span = pts[pts.length - 1].q - pts[0].q
    if (span < 1) return
    const n = pts.length
    const mq = pts.reduce((a, p) => a + p.q, 0) / n
    const mt = pts.reduce((a, p) => a + p.time, 0) / n
    let num = 0
    let den = 0
    for (const p of pts) {
      num += (p.q - mq) * (p.time - mt)
      den += (p.q - mq) ** 2
    }
    const spq = num / den
    if (Number.isFinite(spq) && spq > 0.12 && spq < 3) this.secondsPerQuarter = spq
  }
}

export const pitchClass = (midi: number) => ((midi % 12) + 12) % 12

/**
 * Low ratio term of the just interval for each interval in semitones (mod 12): two notes in ratio p:q share a
 * fundamental at the lower note / p. A pitch tracker hears a double stop as that fundamental (E with G as a low C),
 * so it is an accepted reading of the event too. Intervals with no small ratio (semitone, tritone, major 7th) have none.
 */
const LOW_RATIO: (number | null)[] = [1, null, 8, 5, 4, 3, null, 2, 5, 3, 4, null]

/** The pitch classes that count as hearing an event: its notes, and for a double stop the fundamental they share. */
export function eventPitchClasses(midi: number[]): number[] {
  const pcs = new Set(midi.map(pitchClass))
  if (midi.length >= 2) {
    const low = Math.min(...midi)
    const high = Math.max(...midi)
    const p = LOW_RATIO[(high - low) % 12]
    if (p && high > low) pcs.add(pitchClass(Math.round(low - 12 * Math.log2(p))))
  }
  return [...pcs]
}

/**
 * The pitch class a pitch tracker would hear for two pitch classes sounding together, strongest first: the
 * fundamental they share, where that is the same whichever is on top (thirds, fourths, fifths, sixths, octaves);
 * otherwise (seconds, sevenths, a semitone, a tritone) the stronger one.
 */
export function pairPitchClass(strong: number, other: number): number {
  const shared = (low: number, high: number) => {
    const p = LOW_RATIO[(((high - low) % 12) + 12) % 12]
    return p ? pitchClass(Math.round(low - 12 * Math.log2(p))) : null
  }
  const up = shared(strong, other + 12)
  const down = shared(other, strong + 12)
  return up !== null && up === down ? up : strong
}

/** Semitones between a pitch class and the nearest of an event's, 0–6. */
export function pcDistance(pc: number, pcs: number[]) {
  let best = 6
  for (const p of pcs) {
    const d = Math.abs(pc - p) % 12
    best = Math.min(best, d, 12 - d)
  }
  return best
}

function pitchCost(pc: number, pcs: number[]) {
  const d = pcDistance(pc, pcs)
  return d === 0 ? 0 : d === 1 ? 0.6 : 1.4
}
