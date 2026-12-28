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
 * - a different note: the pitch class played (in a take followed by the count, only when it is clearly another); for a double stop, judged by its chromagram against the two written
 *   notes and their harmonics (the pitch a tracker hears for two notes is only their shared fundamental), and named
 *   by its two strongest note names,
 * - intonation: cents from the nearest octave of the written pitch (single notes only),
 * - rhythm: the onset against a straight line through its matched neighbours (local tempo), in note values.
 */
import { similarity, strongestTwo, template } from './chroma'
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
  /** Notes in the right place whose pitch was too unclear to measure: they carry no intonation mark, in tune or not. */
  unmeasured: number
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
const TIME_COST = 2 // per quarter note between a note's estimated place in the score and the event, at first…
// …levelling off towards this, under insert + delete − wrong (0.6), so timing only decides what pitch can't. It levels
// off rather than stopping there, so of two identical notes the nearer still costs less however far both are
const MAX_TIME_COST = 0.45
const TIMED_PASSES = 2 // alignments by timing after the first by pitch; the second settles what the first moved
const FIT_NOTES = 8 // matched notes either side that estimate a note's place in the score
const WRONG_REACH = 1 // quarters from its estimated place within which a note of another pitch can be the event, wrong
const OUTLIER_QUARTERS = 0.5
const NEAR_SECONDS = 1 // a neighbour this much further away counts half as much in the line // a neighbour this far off the line through the rest is left out of it
const DOUBLE_STOP_FIT = 0.8 // chromagram similarity under which a double stop wasn't the one written (right ≥ 0.87)
const UNCLEAR_MIN = 0.05 // seconds of sound with no note in it that count as a note played but not caught
const UNCLEAR_SLACK = 0.04 // seconds either side of an unclear stretch that an event may be due in
const CLEARLY_OTHER = 0.7 // semitones off, the take's own tuning allowed for, past which a note is another one
const TUNING_MOST = 0.6 // semitones a whole take can be off
const MARGIN = 8 // score events either side of a pass's matched range that it may still claim
const NEIGHBOURS = 6
const CURVE_NEIGHBOURS = 6 // matched neighbours (two or more on each side) for the local pulse to bend with the tempo
const PHRASE_REST = 2 // quarters of rest that start a new phrase (an entrance is counted afresh)
const NAMES = ['C', 'C♯', 'D', 'E♭', 'E', 'F', 'F♯', 'G', 'A♭', 'A', 'B♭', 'B']

export function noteName(midi: number) {
  return NAMES[pitchClass(Math.round(midi))]
}

export function review(timeline: ScoreEvent[], notes: PlayedNote[], passes: Pass[], unclear: Unclear[] = [], placed?: Map<PlayedNote, number>): Review {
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
    // a take followed by the count comes with each note's place; otherwise pitch says, then timing
    let pairs = placed ? pairsOf(placed) : align(timeline, lo, hi, played)
    for (let k = 0; k < TIMED_PASSES && !placed; k++) pairs = align(timeline, lo, hi, played, placeInScore(timeline, pairs, played))
    const matchedIdx = pairs.filter((x) => x.played).map((x) => x.event)
    if (!matchedIdx.length) return
    const first = Math.min(...matchedIdx)
    const last = Math.max(...matchedIdx)
    summaryPasses.push({ first, last, firstBar: timeline[first].bar, lastBar: timeline[last].bar })
    const tuning = placed ? tuningOf(timeline, pairs) : null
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
        if (e.midi.length >= 2) {
          if (similarity(note.chroma, template(e.midi)) < DOUBLE_STOP_FIT) {
            const [a, b] = strongestTwo(note.chroma).pcs.sort((x, y) => x - y).map((pc) => NAMES[pc])
            findings.push({ kind: 'wrong', text: `played ${a} and ${b}`, short: `${a} ${b}` })
          }
        } else if (!isWritten(note, e, tuning)) {
          // as the player reads it: a B♭ trumpet's written C sounds B♭
          const name = noteName(note.midi - e.transpose)
          findings.push({ kind: 'wrong', text: `played ${name}`, short: name })
        } else if (e.midi.length === 1 && note.exact && note.end - note.start >= THRESHOLDS.pitchMinSeconds) {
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

  let unmeasured = 0
  for (const [event, list] of attempts) {
    const { played, findings } = list[list.length - 1]
    if (!played || timeline[event].midi.length > 1 || findings.some((f) => f.kind === 'wrong')) continue
    if (!played.exact || played.end - played.start < THRESHOLDS.pitchMinSeconds) unmeasured++
  }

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
    unmeasured,
    summary: summarise(summaryPasses),
  }
}

/**
 * Whether a note is the one written. By its nearest note name; or, in a take followed by the count (`tuning`, how far
 * the whole take is off, semitones), unless it is clearly another: a G half a semitone sharp is a sharp G there, not an
 * A♭, all the more when everything is a little sharp.
 */
function isWritten(note: PlayedNote, e: ScoreEvent, tuning: number | null): boolean {
  if (tuning === null) return pcDistance(pitchClass(Math.round(note.midi)), eventPitchClasses(e.midi)) === 0
  return Math.abs(centsFrom(note.midi - tuning, e.midi)) <= CLEARLY_OTHER * 100
}

/** How far the take is off as a whole, semitones: the median of its single notes that are near the ones written. */
function tuningOf(timeline: ScoreEvent[], pairs: Pair[]): number {
  const offs = pairs
    .filter((x) => x.played?.exact && timeline[x.event].midi.length === 1)
    .map((x) => centsFrom(x.played!.midi, timeline[x.event].midi) / 100)
    .filter((c) => Math.abs(c) < 1)
    .sort((a, b) => a - b)
  if (offs.length < 4) return 0
  return Math.max(-TUNING_MOST, Math.min(TUNING_MOST, offs[offs.length >> 1]))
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

/** The events from the first placed note's to the last's, each with its note. */
function pairsOf(placed: Map<PlayedNote, number>): Pair[] {
  const noteOf = new Map([...placed].map(([note, event]) => [event, note]))
  const events = [...noteOf.keys()].sort((a, b) => a - b)
  const out: Pair[] = []
  for (let k = events[0]; k <= events[events.length - 1]; k++) out.push({ event: k, played: noteOf.get(k) ?? null })
  return out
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
 * through the matched notes near it (its own match left out, so a misplaced note doesn't vouch for itself). Only notes
 * of the same phrase count: across a long rest the tempo starts afresh (and a test take cuts long rests short). A note
 * the line misses by more than OUTLIER_QUARTERS is left out and the line drawn again: one misplaced note would
 * otherwise bend it for all its neighbours.
 */
function placeInScore(timeline: ScoreEvent[], pairs: Pair[], played: PlayedNote[]): (number | null)[] {
  const matchOf = new Map(pairs.filter((x) => x.played).map((x) => [x.played!, x.event]))
  const phraseOf: number[] = []
  timeline.forEach((e, i) => {
    const prev = timeline[i - 1]
    phraseOf.push(i === 0 ? 0 : phraseOf[i - 1] + (e.q - (prev.q + prev.dur) >= PHRASE_REST ? 1 : 0))
  })
  // a note's phrase: its own match's, else the nearest matched note's after it, else before it
  const phrases = played.map((_, j) => {
    for (let k = j; k < played.length; k++) {
      const e = matchOf.get(played[k])
      if (e !== undefined) return phraseOf[e]
    }
    for (let k = j - 1; k >= 0; k--) {
      const e = matchOf.get(played[k])
      if (e !== undefined) return phraseOf[e]
    }
    return null
  })
  return played.map((note, j) => {
    const phrase = phrases[j]
    if (phrase === null) return null
    const near: [number, number][] = []
    for (let k = j - 1, n = 0; k >= 0 && n < FIT_NOTES; k--) {
      const e = matchOf.get(played[k])
      if (e === undefined) continue
      if (phraseOf[e] !== phrase) break
      near.push([played[k].start, timeline[e].q]), n++
    }
    for (let k = j + 1, n = 0; k < played.length && n < FIT_NOTES; k++) {
      const e = matchOf.get(played[k])
      if (e === undefined) continue
      if (phraseOf[e] !== phrase) break
      near.push([played[k].start, timeline[e].q]), n++
    }
    for (;;) {
      if (near.length < 4) return null
      const line = fitLine(near, note.start)
      if (!line) return null
      let worst = 0
      let off = 0
      near.forEach(([t, q], k) => {
        const d = Math.abs(q - (line.mq + line.qps * (t - line.mt)))
        if (d > off) [worst, off] = [k, d]
      })
      if (off > OUTLIER_QUARTERS) {
        near.splice(worst, 1)
        continue
      }
      return line.mq + line.qps * (note.start - line.mt)
    }
  })
}

/**
 * Least-squares line of score time (quarters) against played time, through its means; null for no plausible tempo.
 * Points near `at` weigh more (halving every NEAR_SECONDS): the tempo drifts, and the notes either side of a note say
 * best where it is.
 */
function fitLine(points: [number, number][], at: number): { mt: number; mq: number; qps: number } | null {
  const w = points.map(([t]) => 0.5 ** (Math.abs(t - at) / NEAR_SECONDS))
  const sw = w.reduce((a, b) => a + b, 0)
  const mt = points.reduce((a, [t], k) => a + w[k] * t, 0) / sw
  const mq = points.reduce((a, [, q], k) => a + w[k] * q, 0) / sw
  let num = 0
  let den = 0
  points.forEach(([t, q], k) => ((num += w[k] * (t - mt) * (q - mq)), (den += w[k] * (t - mt) ** 2)))
  if (den <= 0) return null
  const qps = num / den // quarters per second
  return qps > 1 / 3 && qps < 10 ? { mt, mq, qps } : null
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
      const away = place == null ? 0 : Math.abs(timeline[lo + i - 1].q - place)
      const off = MAX_TIME_COST * (1 - Math.exp((-TIME_COST * away) / MAX_TIME_COST))
      const right = pcDistance(playedPc[j - 1], pcs[i - 1]) === 0
      // a wrong note is one played in the event's place: far from it, it's a note the score doesn't have
      const sub = right ? off : away > WRONG_REACH ? Infinity : COST.wrong + off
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
    const fit = localPulse(
      near.map((m) => timeline[m.event].q - timeline[event].q),
      near.map((m) => m.played.start),
    )
    if (!fit) return
    const { expected, spq } = fit
    const dev = played.start - expected
    if (Math.abs(dev) <= Math.max(THRESHOLDS.seconds, THRESHOLDS.beat * spq)) return
    out.set(event, describeTiming(dev, spq))
  })
  return out
}

/**
 * The pulse around a note from its neighbours (score time `dq` from the note, quarters; played time `t`, seconds):
 * when the note was due, and the seconds per quarter there. A curve (quadratic) when there are neighbours enough on
 * both sides, so a tempo that swells and eases (rubato, a ritardando) bends the line rather than reading as notes off
 * it; a single note displaced from its neighbours still stands out. Otherwise a straight line.
 */
function localPulse(dq: number[], t: number[]): { expected: number; spq: number } | null {
  const n = dq.length
  const curved = n >= CURVE_NEIGHBOURS && dq.filter((d) => d < 0).length >= 2 && dq.filter((d) => d > 0).length >= 2
  const k = curved ? 3 : 2
  // normal equations for t = a + b·dq (+ c·dq²)
  const A = Array.from({ length: k }, () => new Array<number>(k + 1).fill(0))
  for (let i = 0; i < n; i++) {
    const row = [1, dq[i], dq[i] ** 2].slice(0, k)
    for (let r = 0; r < k; r++) {
      for (let c = 0; c < k; c++) A[r][c] += row[r] * row[c]
      A[r][k] += row[r] * t[i]
    }
  }
  const x = solve(A)
  if (!x) return null
  const spq = x[1]
  if (!(spq > 0.1 && spq < 3)) return null
  return { expected: x[0], spq }
}

/** Gaussian elimination with partial pivoting on an augmented matrix; null when singular. */
function solve(A: number[][]): number[] | null {
  const k = A.length
  for (let c = 0; c < k; c++) {
    let p = c
    for (let r = c + 1; r < k; r++) if (Math.abs(A[r][c]) > Math.abs(A[p][c])) p = r
    if (Math.abs(A[p][c]) < 1e-9) return null
    ;[A[c], A[p]] = [A[p], A[c]]
    for (let r = 0; r < k; r++) {
      if (r === c) continue
      const f = A[r][c] / A[c][c]
      for (let j = c; j <= k; j++) A[r][j] -= f * A[c][j]
    }
  }
  return A.map((row, r) => row[k] / row[r])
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
