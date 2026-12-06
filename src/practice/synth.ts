/**
 * A synthetic take for testing without an instrument: the score's own notes, played an octave down like a bass, with
 * additive harmonics, a little vibrato and timing jitter, and a few known mistakes put in. The Node check
 * (tools/practice-check.ts) and the dev-only Demo take both use it, so what they find can be held against what was
 * put in.
 */
import type { ScoreEvent } from './score'

export type MistakeKind = 'skip' | 'wrong' | 'sharp' | 'late' | 'jump'

export interface Mistake {
  kind: MistakeKind
  /** The score event it was made on (for a jump, the event jumped back to). */
  event: number
  detail: string
}

export interface TruthNote {
  event: number
  /** Seconds from the start of the take. */
  start: number
  end: number
  /** Sounding pitches, fractional MIDI. */
  midi: number[]
}

export interface SynthTake {
  samples: Float32Array
  sampleRate: number
  notes: TruthNote[]
  mistakes: Mistake[]
  /** Event indices in the order played. */
  order: number[]
}

export interface SynthOptions {
  sampleRate: number
  fromBar: number
  toBar: number
  /** After the last note of this bar, go back to the first of `jumpTo`. */
  jumpAfter?: number
  jumpTo?: number
  secondsPerQuarter?: number
  /** Semitones from the written pitch: -12 for a bass. */
  transpose?: number
  seed?: number
  /** Score events to leave out as well, wherever they are (the planted skip is always a long note). */
  leaveOut?: number[]
}

const MAX_REST_QUARTERS = 4 // long rests are cut short: nobody counts 23 bars of tutti in a test
const LEAD_IN = 0.6

export function synthTake(timeline: ScoreEvent[], options: SynthOptions): SynthTake {
  const { sampleRate, fromBar, toBar, jumpAfter, jumpTo, secondsPerQuarter: spq = 0.55, transpose = -12 } = options
  const random = mulberry32(options.seed ?? 7)
  const inBars = (a: number, b: number) => timeline.filter((e) => e.bar >= a && e.bar <= b).map((e) => e.index)
  const order =
    jumpAfter && jumpTo
      ? [...inBars(fromBar, jumpAfter), ...inBars(jumpTo, toBar)]
      : inBars(fromBar, toBar)
  if (!order.length) throw new Error(`no notes in bars ${fromBar}–${toBar}`)

  // where in the played order each mistake goes: single notes at least a beat long, inside a phrase, away from the
  // ends and the jump, so there are neighbours to hear it against
  const jumpAt = jumpAfter && jumpTo ? inBars(fromBar, jumpAfter).length : -1
  const usable = (k: number) => {
    const e = timeline[order[k]]
    const before = timeline[order[k - 1]]
    const after = timeline[order[k + 1]]
    return (
      k > 6 &&
      k < order.length - 6 &&
      Math.abs(k - jumpAt) > 6 &&
      e.midi.length === 1 &&
      e.dur >= 1 &&
      before && after &&
      e.q - (before.q + before.dur) < 0.01 &&
      after.q - (e.q + e.dur) < 0.01 &&
      order[k - 1] === order[k] - 1 &&
      order[k + 1] === order[k] + 1
    )
  }
  const taken = new Set<number>()
  const pick = (fraction: number) => {
    const target = Math.floor(order.length * fraction)
    for (let d = 0; d < order.length; d++) {
      for (const k of [target + d, target - d]) {
        if (k >= 0 && k < order.length && usable(k) && ![...taken].some((t) => Math.abs(t - k) < 4)) {
          taken.add(k)
          return k
        }
      }
    }
    return -1
  }
  const plan = new Map<number, MistakeKind>()
  for (const [kind, fraction] of [['skip', 0.12], ['wrong', 0.25], ['sharp', 0.38], ['late', 0.8]] as const) {
    const k = pick(fraction)
    if (k >= 0) plan.set(k, kind)
  }

  const mistakes: Mistake[] = []
  const notes: TruthNote[] = []
  let t = LEAD_IN
  for (let k = 0; k < order.length; k++) {
    const e = timeline[order[k]]
    if (k > 0) {
      const prev = timeline[order[k - 1]]
      if (k === jumpAt) {
        t += (prev.dur + 0.5) * spq
        mistakes.push({ kind: 'jump', event: e.index, detail: `back to bar ${e.bar}` })
      } else {
        const rest = Math.max(0, e.q - (prev.q + prev.dur))
        t += (e.q - prev.q - rest + Math.min(rest, MAX_REST_QUARTERS)) * spq
      }
    }
    const kind = plan.get(k)
    const jitter = (random() - 0.5) * 0.016
    let start = t + jitter
    const end = t + e.dur * spq * 0.92
    let midi = e.midi.map((m) => m + transpose)
    if (kind === 'skip' || options.leaveOut?.includes(e.index)) {
      mistakes.push({ kind: 'skip', event: e.index, detail: 'left out' })
      continue
    }
    if (kind === 'wrong') {
      const neighbours = [timeline[order[k - 1]], timeline[order[k + 1]]].flatMap((n) => n.midi.map((m) => m % 12))
      const shift = neighbours.includes((e.midi[0] + 3) % 12) ? -3 : 3
      midi = midi.map((m) => m + shift)
      mistakes.push({ kind, event: e.index, detail: `played ${shift > 0 ? 'a minor third up' : 'a minor third down'}` })
    }
    if (kind === 'sharp') {
      midi = midi.map((m) => m + 0.35)
      mistakes.push({ kind, event: e.index, detail: '35 cents sharp' })
    }
    if (kind === 'late') {
      start += spq / 3
      // the note before is held into the gap, as a player would
      const prev = notes[notes.length - 1]
      if (prev) prev.end = start - 0.03
      mistakes.push({ kind, event: e.index, detail: 'a third of a beat late' })
    }
    notes.push({ event: e.index, start, end: Math.max(start + 0.06, end), midi })
  }
  // a repeated note is re-bowed: the one before stops short, so there is a break to hear
  for (let k = 1; k < notes.length; k++) {
    const [a, b] = [notes[k - 1], notes[k]]
    if (a.midi.some((m) => b.midi.some((n) => Math.abs(m - n) < 0.5))) a.end = Math.min(a.end, b.start - RELEASE - 0.03)
  }

  const duration = Math.max(...notes.map((n) => n.end)) + 1
  const samples = new Float32Array(Math.ceil(duration * sampleRate))
  for (const n of notes) render(samples, sampleRate, n, random)
  // a quiet room
  for (let i = 0; i < samples.length; i++) samples[i] += (random() - 0.5) * 0.002
  return { samples, sampleRate, notes, mistakes, order }
}

const PARTIALS = 10
const ATTACK = 0.025
const RELEASE = 0.05

function render(out: Float32Array, rate: number, note: TruthNote, random: () => number) {
  const start = Math.round(note.start * rate)
  const length = Math.round((note.end - note.start + RELEASE) * rate)
  const level = 0.22 / Math.sqrt(note.midi.length)
  const vibratoRate = 5 + random()
  for (const midi of note.midi) {
    const f0 = 440 * 2 ** ((midi - 69) / 12)
    const amps = Array.from({ length: PARTIALS }, (_, i) => (i === 0 ? 0.55 : 1) / (i + 1) ** 1.1)
    let phase = random() * Math.PI * 2
    for (let i = 0; i < length && start + i < out.length; i++) {
      const s = i / rate
      // vibrato fades in after the attack, ±12 cents
      const depth = 0.12 * Math.min(1, Math.max(0, (s - 0.2) / 0.3))
      const f = f0 * 2 ** ((depth * Math.sin(2 * Math.PI * vibratoRate * s)) / 12)
      phase += (2 * Math.PI * f) / rate
      const held = note.end - note.start
      const env =
        s < ATTACK ? s / ATTACK : s > held ? Math.max(0, 1 - (s - held) / RELEASE) : 1 - 0.25 * Math.min(1, s / 2)
      let v = 0
      for (let p = 0; p < PARTIALS; p++) {
        if (f0 * (p + 1) > rate / 2.2) break
        v += amps[p] * Math.sin(phase * (p + 1))
      }
      out[start + i] += v * env * level
    }
  }
}

function mulberry32(seed: number) {
  let a = seed >>> 0
  return () => {
    a = (a + 0x6d2b79f5) >>> 0
    let t = a
    t = Math.imul(t ^ (t >>> 15), t | 1)
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61)
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296
  }
}
