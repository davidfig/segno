/**
 * After a take: what happened, place by place. Describes, doesn't grade.
 *
 * Each pass (see follower.ts) is lined up with its stretch of the score by a full edit distance with a traceback,
 * modelled on music-companion's src/analysis/align-score.js (© Ian Karoly, MIT,
 * https://github.com/iankaroly/music-companion): a wrong note (1.4) is cheaper than a skipped note plus an extra one
 * (2), so it is read as the note it was meant to be; the ends are free, since a pass starts and stops where it likes.
 * Pitches compare as pitch classes, so an octave is a match (a bass reads an octave down). Where pitch can't tell
 * events apart (a run of 16th double stops that all sound alike), timing does: after a first alignment by pitch alone,
 * each note's place in the score is estimated from its matched neighbours' times, and the alignment is run again with
 * a small, capped cost for being far from it.
 *
 * Then, on what lined up:
 * - not heard: a score note the alignment stepped over inside the pass, unless something was sounding then that the
 *   pitch tracker couldn't settle on (a fast double stop): that was played, just not caught, so nothing is said,
 * - a different note: the pitch class played,
 * - intonation: cents from the nearest octave of the written pitch (single notes only),
 * - rhythm: the onset against a straight line through its matched neighbours (local tempo), in note values.
 */
import { eventPitchClasses, pcDistance, pitchClass } from './follower'
import type { Pass } from './follower'
import type { ScoreEvent } from './score'
import type { PlayedNote, Unclear } from './segmenter'

export type FindingKind = 'not-heard' | 'wrong' | 'intonation' | 'rhythm'

export interface Finding {
  kind: FindingKind
  /** For the list: "28 cents sharp", "played E♭", "about a 16th late". */
  text: string
  /** For the mark on the page: "+28", "E♭", "late". */
  short: string
}

export interface Attempt {
  pass: number
  played: PlayedNote | null
  findings: Finding[]
}

export interface PlaceItem {
  event: number
  kind: FindingKind
  text: string
  /** How many attempts had it, of how many. */
  times: number
  of: number
}

export interface Place {
  bar: number
  measureId: string
  /** First event of the bar with something to say. */
  event: number
  items: PlaceItem[]
}

export interface Mark {
  event: number
  kind: FindingKind
  short: string
  /** Only an earlier attempt had it; the latest one didn't. Drawn faintly. */
  earlier: boolean
}

export interface Review {
  passes: { first: number; last: number; firstBar: number; lastBar: number }[]
  /** Every attempt at each event, in pass order. */
  attempts: Map<number, Attempt[]>
  /** What to draw: the latest attempt's findings, and faintly, what only earlier attempts had. */
  marks: Mark[]
  places: Place[]
  summary: string
}

export const THRESHOLDS = {
  cents: 20,
  /** An onset is off when it misses its local pulse by more than this share of a beat… */
  beat: 0.18,
  /** …or this many seconds, whichever is more. */
  seconds: 0.07,
  /** Notes shorter than this, seconds, are too short for a fair pitch reading. */
  pitchMinSeconds: 0.12,
}

const COST = { wrong: 1.4, insert: 1, delete: 1 }
const TIME_COST = 2 // per quarter note between a note's estimated place in the score and the event…
const MAX_TIME_COST = 0.45 // …capped under insert + delete − wrong (0.6), so timing only decides what pitch can't
const TIMED_PASSES = 2 // alignments by timing after the first by pitch; the second settles what the first moved
const FIT_NOTES = 8 // matched notes either side that estimate a note's place in the score
const UNCLEAR_MIN = 0.05 // seconds of sound with no note in it that count as a note played but not caught
const UNCLEAR_SLACK = 0.04 // seconds either side of an unclear stretch that an event may be due in
const MARGIN = 8 // score events either side of a pass's matched range that it may still claim
const NEIGHBOURS = 6
const PHRASE_REST = 2 // quarters of rest that start a new phrase (an entrance is counted afresh)
const NAMES = ['C', 'C♯', 'D', 'E♭', 'E', 'F', 'F♯', 'G', 'A♭', 'A', 'B♭', 'B']

export function noteName(midi: number) {
  return NAMES[pitchClass(Math.round(midi))]
}

export function review(timeline: ScoreEvent[], notes: PlayedNote[], passes: Pass[], unclear: Unclear[] = []): Review {
  const sounding = unclear.filter((u) => u.end - u.start >= UNCLEAR_MIN)
  const attempts = new Map<number, Attempt[]>()
  const summaryPasses: Review['passes'] = []
  passes.forEach((pass, p) => {
    if (pass.first < 0) return
    const end = passes[p + 1]?.start ?? Infinity
    const played = notes.filter((n) => n.start >= pass.start && n.start < end)
    if (!played.length) return
    const lo = Math.max(0, pass.first - MARGIN)
    const hi = Math.min(timeline.length - 1, pass.last + MARGIN)
    let pairs = align(timeline, lo, hi, played)
    for (let k = 0; k < TIMED_PASSES; k++) pairs = align(timeline, lo, hi, played, placeInScore(timeline, pairs, played))
    const matchedIdx = pairs.filter((x) => x.played).map((x) => x.event)
    if (!matchedIdx.length) return
    const first = Math.min(...matchedIdx)
    const last = Math.max(...matchedIdx)
    summaryPasses.push({ first, last, firstBar: timeline[first].bar, lastBar: timeline[last].bar })
    const timing = rhythmOf(timeline, pairs)
    const due = dueTimes(timeline, pairs)
    for (const { event, played: note } of pairs) {
      if (event < first || event > last) continue
      const findings: Finding[] = []
      if (!note) {
        const t = due.get(event)
        const caught = t === undefined || !sounding.some((u) => t >= u.start - UNCLEAR_SLACK && t <= u.end + UNCLEAR_SLACK)
        if (caught) findings.push({ kind: 'not-heard', text: 'not heard', short: 'not heard' })
      } else {
        const e = timeline[event]
        if (pcDistance(pitchClass(Math.round(note.midi)), eventPitchClasses(e.midi)) !== 0) {
          const name = noteName(note.midi)
          findings.push({ kind: 'wrong', text: `played ${name}`, short: name })
        } else if (e.midi.length === 1 && note.end - note.start >= THRESHOLDS.pitchMinSeconds) {
          // a double stop is heard as the fundamental its notes share, so there is no one written pitch to measure
          const cents = centsFrom(note.midi, e.midi)
          if (Math.abs(cents) >= THRESHOLDS.cents) {
            const c = Math.round(Math.abs(cents))
            findings.push({
              kind: 'intonation',
              text: `${c} cents ${cents > 0 ? 'sharp' : 'flat'}`,
              short: `${cents > 0 ? '+' : '−'}${c}`,
            })
          }
        }
        const t = timing.get(event)
        if (t) findings.push(t)
      }
      const list = attempts.get(event) ?? []
      list.push({ pass: p, played: note, findings })
      attempts.set(event, list)
    }
  })

  const marks: Mark[] = []
  const byBar = new Map<number, Place>()
  for (const [event, list] of [...attempts].sort((a, b) => a[0] - b[0])) {
    const latest = list[list.length - 1]
    for (const f of latest.findings) marks.push({ event, kind: f.kind, short: f.short, earlier: false })
    const kinds = new Set(list.flatMap((a) => a.findings.map((f) => f.kind)))
    for (const kind of kinds) {
      if (latest.findings.some((f) => f.kind === kind)) continue
      const f = list.flatMap((a) => a.findings).filter((x) => x.kind === kind).pop()!
      marks.push({ event, kind, short: f.short, earlier: true })
    }
    if (!kinds.size) continue
    const e = timeline[event]
    const place = byBar.get(e.bar) ?? { bar: e.bar, measureId: e.measureId, event, items: [] }
    byBar.set(e.bar, place)
    for (const kind of kinds) {
      const with_ = list.filter((a) => a.findings.some((f) => f.kind === kind))
      const text = with_[with_.length - 1].findings.find((f) => f.kind === kind)!.text
      place.items.push({ event, kind, text, times: with_.length, of: list.length })
    }
  }
  return {
    passes: summaryPasses,
    attempts,
    marks,
    places: [...byBar.values()],
    summary: summarise(summaryPasses),
  }
}

/** Cents from the nearest octave of the nearest written pitch. */
export function centsFrom(played: number, written: number[]) {
  let best = Infinity
  for (const w of written) {
    const d = played - w
    const c = (d - 12 * Math.round(d / 12)) * 100
    if (Math.abs(c) < Math.abs(best)) best = c
  }
  return best
}

interface Pair {
  event: number
  played: PlayedNote | null
}

const DIAGONAL = 0
const UP = 1 // a score event, nothing played
const LEFT = 2 // a played note the score doesn't have

/** When each event the alignment stepped over was due, seconds: from the matched notes either side of it. */
function dueTimes(timeline: ScoreEvent[], pairs: Pair[]): Map<number, number> {
  const out = new Map<number, number>()
  pairs.forEach(({ event, played }, k) => {
    if (played) return
    let before: Pair | undefined
    let after: Pair | undefined
    for (let i = k - 1; i >= 0 && !before; i--) if (pairs[i].played) before = pairs[i]
    for (let i = k + 1; i < pairs.length && !after; i++) if (pairs[i].played) after = pairs[i]
    if (!before || !after) return
    const [qa, qb] = [timeline[before.event].q, timeline[after.event].q]
    const [ta, tb] = [before.played!.start, after.played!.start]
    if (qb <= qa) return
    out.set(event, ta + ((timeline[event].q - qa) / (qb - qa)) * (tb - ta))
  })
  return out
}

/**
 * Each played note's estimated place in the score, in quarters: a straight line of score time against played time
 * through the matched notes near it (its own match left out, so a misplaced note doesn't vouch for itself).
 */
function placeInScore(timeline: ScoreEvent[], pairs: Pair[], played: PlayedNote[]): (number | null)[] {
  const matchOf = new Map(pairs.filter((x) => x.played).map((x) => [x.played!, timeline[x.event].q]))
  return played.map((note, j) => {
    const near: [number, number][] = []
    for (let k = j - 1, n = 0; k >= 0 && n < FIT_NOTES; k--) {
      const q = matchOf.get(played[k])
      if (q !== undefined) near.push([played[k].start, q]), n++
    }
    for (let k = j + 1, n = 0; k < played.length && n < FIT_NOTES; k++) {
      const q = matchOf.get(played[k])
      if (q !== undefined) near.push([played[k].start, q]), n++
    }
    if (near.length < 4) return null
    const mt = near.reduce((a, [t]) => a + t, 0) / near.length
    const mq = near.reduce((a, [, q]) => a + q, 0) / near.length
    let num = 0
    let den = 0
    for (const [t, q] of near) (num += (t - mt) * (q - mq)), (den += (t - mt) ** 2)
    if (den <= 0) return null
    const qps = num / den // quarters per second
    if (!(qps > 1 / 3 && qps < 10)) return null
    return mq + qps * (note.start - mt)
  })
}

/**
 * Edit distance of played notes against events lo..hi, free at both ends of the score. With `places` (each note's
 * estimated place in the score), a match also costs a little for each quarter it is from there. Returns events in
 * order.
 */
function align(
  timeline: ScoreEvent[],
  lo: number,
  hi: number,
  played: PlayedNote[],
  places: (number | null)[] = [],
): Pair[] {
  const S = hi - lo + 1
  const P = played.length
  const width = P + 1
  const from = new Uint8Array((S + 1) * width)
  let above = new Float32Array(width)
  let row = new Float32Array(width)
  const pcs = timeline.slice(lo, hi + 1).map((e) => eventPitchClasses(e.midi))
  const playedPc = played.map((n) => pitchClass(Math.round(n.midi)))
  for (let j = 1; j <= P; j++) {
    above[j] = j * COST.insert
    from[j] = LEFT
  }
  let bestCost = Infinity
  let bestRow = 0
  let anyCost = Infinity
  let anyRow = 0
  for (let i = 1; i <= S; i++) {
    const base = i * width
    row[0] = 0 // score events before the pass are free
    from[base] = UP
    for (let j = 1; j <= P; j++) {
      const place = places[j - 1]
      const off = place == null ? 0 : Math.min(MAX_TIME_COST, TIME_COST * Math.abs(timeline[lo + i - 1].q - place))
      const sub = (pcDistance(playedPc[j - 1], pcs[i - 1]) === 0 ? 0 : COST.wrong) + off
      const diagonal = above[j - 1] + sub
      const up = above[j] + COST.delete
      const left = row[j - 1] + COST.insert
      let best = up
      let step = UP
      if (diagonal < best) [best, step] = [diagonal, DIAGONAL]
      if (left < best) [best, step] = [left, LEFT]
      row[j] = best
      from[base + j] = step
    }
    // the pass ends where its last note matched (else wherever is cheapest); the rest of the score is free
    if (row[P] < anyCost) [anyCost, anyRow] = [row[P], i]
    if (from[base + P] === DIAGONAL && row[P] < bestCost) [bestCost, bestRow] = [row[P], i]
    ;[above, row] = [row, above]
  }
  let i = Number.isFinite(bestCost) ? bestRow : anyRow
  let j = P
  const out: Pair[] = []
  while (i > 0 && j > 0) {
    const step = from[i * width + j]
    if (step === DIAGONAL) out.push({ event: lo + i - 1, played: played[j - 1] }), i--, j--
    else if (step === UP) out.push({ event: lo + i - 1, played: null }), i--
    else j--
  }
  // what's left of the score before the first note is outside the pass
  return out.reverse()
}

/** Rhythm findings by event: each onset against a line through its matched neighbours in the same phrase. */
function rhythmOf(timeline: ScoreEvent[], pairs: Pair[]): Map<number, Finding> {
  const out = new Map<number, Finding>()
  const matched = pairs.filter((x) => x.played) as { event: number; played: PlayedNote }[]
  const phrase = (k: number) => {
    // phrase number of event k: count of long rests before it
    let n = 0
    for (let i = 1; i <= k; i++) {
      const prev = timeline[i - 1]
      if (timeline[i].q - (prev.q + prev.dur) >= PHRASE_REST) n++
    }
    return n
  }
  const phraseOf = new Map<number, number>()
  if (matched.length) {
    let n = phrase(matched[0].event)
    for (let k = matched[0].event; k <= matched[matched.length - 1].event; k++) {
      if (k > matched[0].event) {
        const prev = timeline[k - 1]
        if (timeline[k].q - (prev.q + prev.dur) >= PHRASE_REST) n++
      }
      phraseOf.set(k, n)
    }
  }
  matched.forEach(({ event, played }, idx) => {
    const ph = phraseOf.get(event)
    const firstOfPhrase = event === 0 || phraseOf.get(event - 1) !== ph
    if (firstOfPhrase) return
    const near = matched.filter(
      (m, k) => k !== idx && Math.abs(m.event - event) <= NEIGHBOURS && phraseOf.get(m.event) === ph,
    )
    if (near.length < 3) return
    const qs = near.map((m) => timeline[m.event].q)
    const ts = near.map((m) => m.played.start)
    const mq = qs.reduce((a, b) => a + b, 0) / qs.length
    const mt = ts.reduce((a, b) => a + b, 0) / ts.length
    let num = 0
    let den = 0
    qs.forEach((q, k) => ((num += (q - mq) * (ts[k] - mt)), (den += (q - mq) ** 2)))
    if (den <= 0) return
    const spq = num / den
    if (!(spq > 0.1 && spq < 3)) return
    const dev = played.start - (mt + spq * (timeline[event].q - mq))
    if (Math.abs(dev) <= Math.max(THRESHOLDS.seconds, THRESHOLDS.beat * spq)) return
    out.set(event, describeTiming(dev, spq))
  })
  return out
}

function describeTiming(dev: number, spq: number): Finding {
  const beats = Math.abs(dev) / spq
  if (dev > 0 && beats > 1) {
    const b = Math.round(beats * 2) / 2
    const amount = b === 1 ? 'a beat' : `${String(b).replace('.5', '½')} beats`
    return { kind: 'rhythm', text: `a pause of about ${amount} before this note`, short: 'pause' }
  }
  const values: [number, string][] = [
    [0.125, 'a 32nd'],
    [0.25, 'a 16th'],
    [1 / 3, 'a triplet 8th'],
    [0.5, 'an 8th'],
    [0.75, 'a dotted 8th'],
    [1, 'a beat'],
  ]
  let name = values[0][1]
  let best = Infinity
  for (const [v, n] of values) {
    const d = Math.abs(Math.log(beats / v))
    if (d < best) [best, name] = [d, n]
  }
  const way = dev > 0 ? 'late' : 'early'
  return { kind: 'rhythm', text: `about ${name} ${way}`, short: way }
}

function summarise(passes: Review['passes']) {
  if (!passes.length) return 'Nothing to compare with the score yet'
  const ranges: { text: string; count: number }[] = []
  for (const p of passes) {
    const text = p.firstBar === p.lastBar ? `bar ${p.firstBar}` : `bars ${p.firstBar}–${p.lastBar}`
    const last = ranges[ranges.length - 1]
    if (last && last.text === text) last.count++
    else ranges.push({ text, count: 1 })
  }
  const times = (n: number) => (n === 1 ? '' : n === 2 ? ' twice' : ` ${n} times`)
  return 'Played ' + ranges.map((r) => r.text + times(r.count)).join(', then ')
}
