/**
 * A synthetic take for testing without an instrument: the score's own notes, played an octave down like a bass, with
 * additive harmonics, a little vibrato and timing jitter, and a few known mistakes put in. The Node check
 * (tools/practice-check.ts) and the dev-only Demo take both use it, so what they find can be held against what was
 * put in.
 *
 * The take is clean by default: a pure synthetic tone in a silent room, played in strict time. `rough` adds, one by
 * one, what real playing has and the clean take lacks, so a change to the listening can be judged on both and the
 * thresholds aren't tuned to the synth alone. Roughness draws on its own random numbers, so the clean take is the same
 * whatever is turned on.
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
  /** Semitones away it cracked to first, and whether it was mostly air (see `Unsteady`). */
  crack?: number
  airy?: boolean
  muted?: boolean
  attack?: number
  level?: number
}

export interface SynthTake {
  samples: Float32Array
  sampleRate: number
  notes: TruthNote[]
  mistakes: Mistake[]
  /** Event indices in the order played. */
  order: number[]
}

/** What real playing has that the clean take lacks. */
export interface Roughness {
  /** A room: reverb tail of about 0.7 s. */
  echo: boolean
  /** A real bass's low notes: the fundamental much weaker than the octave above (most of their pitch is implied). */
  weakFundamental: boolean
  /** The two notes of a double stop not quite in tune with each other, ±10 cents. */
  detune: boolean
  /** Each note starts flat and slides up to pitch over its first 50 ms. */
  scoop: boolean
  /** Bow noise: a scratch at each attack, and hiss under the note. */
  bowNoise: boolean
  /** Time that breathes: the tempo swells ±8% over four bars, offbeat 16ths lean late, timing jitter ±20 ms. */
  rubato: boolean
}

/** A player coming back to an instrument: what makes notes hard to name, though the rhythm is right. */
export interface Unsteady {
  /** Cents the whole take is off (a mute, a cold instrument), and how far single notes stray from that (± at most). */
  tuning: number
  wander: number
  /** Share of notes that crack: another note of the harmonic series sounds for the first tenth of a second or so. */
  crack: number
  /** Share of notes that are mostly air. */
  airy: number
  /** The tempo kept, as a share of the one counted in: 0.87 for ♩ = 52 after a count-in at 60. */
  tempo: number
  /** Notes are held for their length at the tempo kept, not the one counted in. */
  holds: boolean
  /** Share of notes with a stumble before them: a beat or so lost. */
  stumble: number
  /** Quarters after the beat counted in that the first note comes. */
  entry: number
  /** Share of notes played twice; after which the player goes back one to four notes and on from there; and skipped, half
   * of them with the time they take and half without. */
  repeat: number
  backUp: number
  skip: number
  /** A practice mute: a tenth of the level, a nasal tone with little fundamental, and breath under it. */
  muted: boolean
  /** How long the player takes over bars of air, as a share of the time written; and how the air sounds: blown through the
   * horn, with valves clicking, and with faint notes where the lips catch. */
  airTime: number
  /** Quarters rested halfway through the air; and how many of its notes the lips catch on, when they do. */
  airRest: number
  catches: number
  blows: 'silent' | 'air' | 'leaks'
  /** How hard it is blown: 1 is a tenth or so as loud as a note. */
  blowing: number
  /** Seconds each note takes to swell to its level; and how loud the notes after bars of air are, as a share of the rest. */
  attack: number
  softer: number
  /** How loud the note just before bars of air is, but the first, as a share of the rest. */
  softFirst: number
}

export const ROUGHNESS: (keyof Roughness)[] = ['echo', 'weakFundamental', 'detune', 'scoop', 'bowNoise', 'rubato']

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
  /** Score events to play wrong as well: the top note a whole tone up (for a double stop, the other note stays right). */
  playWrong?: number[]
  rough?: Partial<Roughness>
  /** Play unsteadily, without the planted mistakes. */
  unsteady?: Partial<Unsteady>
}

const MAX_REST_QUARTERS = 4 // long rests are cut short: nobody counts 23 bars of tutti in a test
const LEAD_IN = 0.6

export function synthTake(timeline: ScoreEvent[], options: SynthOptions): SynthTake {
  const { sampleRate, fromBar, toBar, jumpAfter, jumpTo, secondsPerQuarter: spq = 0.55, transpose = -12 } = options
  const random = mulberry32(options.seed ?? 7)
  const rough = options.rough ?? {}
  const roughRandom = mulberry32((options.seed ?? 7) + 1000)
  const swellPhase = roughRandom() * Math.PI * 2
  const inBars = (a: number, b: number) => timeline.filter((e) => e.bar >= a && e.bar <= b).map((e) => e.index)
  const order =
    jumpAfter && jumpTo
      ? [...inBars(fromBar, jumpAfter), ...inBars(jumpTo, toBar)]
      : inBars(fromBar, toBar)
  if (options.unsteady) order.splice(0, order.length, ...stumbled(order, options.unsteady, mulberry32((options.seed ?? 7) + 3000)))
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
  const unsteady = options.unsteady
  const shaky = mulberry32((options.seed ?? 7) + 2000)
  if (!unsteady) for (const [kind, fraction] of [['skip', 0.12], ['wrong', 0.25], ['sharp', 0.38], ['late', 0.8]] as const) {
    const k = pick(fraction)
    if (k >= 0) plan.set(k, kind)
  }

  const mistakes: Mistake[] = []
  const notes: TruthNote[] = []
  const blown: Blown[] = []
  let afterAir = false
  let t = LEAD_IN + (unsteady?.entry ?? 0) * spq
  for (let k = 0; k < order.length; k++) {
    const e = timeline[order[k]]
    if (k > 0) {
      const prev = timeline[order[k - 1]]
      if (k === jumpAt) {
        t += (prev.dur + 0.5) * spq
        mistakes.push({ kind: 'jump', event: e.index, detail: `back to bar ${e.bar}` })
      } else {
        const went = order[k] - order[k - 1]
        // again, or back: once the note before is over, and a moment to find the place. Over a note: in its time, or not
        const gap = went === 1 ? e.q - prev.q : went < 1 ? prev.dur + (went < 0 ? 0.5 : 0) : order[k] % 2 ? prev.dur : e.q - prev.q
        const rest = went === 1 ? Math.max(0, e.q - (prev.q + prev.dur)) : 0
        if (unsteady && shaky() < (unsteady.stumble ?? 0)) t += (0.7 + shaky()) * spq
        // rubato: the tempo swells and eases over four bars (sixteen quarters)
        const swell = rough.rubato ? 1 + 0.08 * Math.sin((2 * Math.PI * e.q) / 16 + swellPhase) : 1
        const blown = went === 1 && e.air?.length ? e.air[0].before : 0
        t += (gap - rest + (blown ? rest - blown + blown * (unsteady?.airTime ?? 1) + (unsteady?.airRest ?? 0) : Math.min(rest, MAX_REST_QUARTERS))) * (spq / (unsteady?.tempo ?? 1)) * swell
      }
    }
    if (e.air?.length && k > 0 && unsteady?.blows && unsteady.blows !== 'silent') {
      const beat = (spq / (unsteady.tempo ?? 1)) * (unsteady.airTime ?? 1)
      const rest = (unsteady.airRest ?? 0) * (spq / (unsteady.tempo ?? 1))
      blown.push({ from: t - rest - e.air[0].before * beat, to: t - rest - 0.4 * beat, rest, beat, next: e.index, leaks: unsteady.blows === 'leaks', catches: unsteady.catches ?? 0.6, hard: unsteady.blowing ?? 1 })
    }
    if (e.air?.length) afterAir = true
    else if (k > 0 && e.q - timeline[order[k - 1]].q - timeline[order[k - 1]].dur >= 2) afterAir = false
    const kind = plan.get(k)
    const jitter = (random() - 0.5) * 0.016
    let start = t + jitter
    if (rough.rubato) {
      // wider jitter, and offbeat 16ths a little late, as fast notes tend to be played unevenly
      start += (roughRandom() - 0.5) * 0.024
      const sixteenth = Math.round((e.q % 1) * 4) % 4
      if (sixteenth === 1 || sixteenth === 3) start += 0.012
    }
    const end = t + e.dur * (spq / (unsteady?.holds ? (unsteady.tempo ?? 1) : 1)) * 0.92
    let midi = e.midi.map((m) => m + transpose)
    if (rough.detune && midi.length > 1) midi = midi.map((m) => m + (roughRandom() - 0.5) * 0.2)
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
    if (kind !== 'wrong' && options.playWrong?.includes(e.index)) {
      const top = Math.max(...midi)
      midi = midi.map((m) => (m === top ? m + 2 : m))
      mistakes.push({ kind: 'wrong', event: e.index, detail: 'the top note a whole tone up' })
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
    const note: TruthNote = { event: e.index, start, end: Math.max(start + 0.06, end), midi }
    if (unsteady) {
      const off = ((unsteady.tuning ?? 0) + (shaky() * 2 - 1) * (unsteady.wander ?? 0)) / 100
      note.midi = midi.map((m) => m + off)
      if (shaky() < (unsteady.crack ?? 0)) note.crack = [-5, 4, 5, 7][Math.floor(shaky() * 4)]
      if (shaky() < (unsteady.airy ?? 0)) note.airy = true
      if (unsteady.muted) note.muted = true
      if (unsteady.attack) note.attack = unsteady.attack
      if (unsteady.softer && afterAir) note.level = unsteady.softer
      if (unsteady.softFirst && k > 0 && timeline[order[k + 1]]?.air) note.level = unsteady.softFirst
    }
    notes.push(note)
  }
  // a repeated note is re-bowed: the one before stops short, so there is a break to hear; in fast notes a short one,
  // as a quick bow change is (a quarter of the time to the next note, so at most 80 ms with the release)
  for (let k = 1; k < notes.length; k++) {
    const [a, b] = [notes[k - 1], notes[k]]
    const gap = Math.min(RELEASE + 0.03, 0.25 * (b.start - a.start))
    if (a.midi.some((m) => b.midi.some((n) => Math.abs(m - n) < 0.5))) a.end = Math.min(a.end, b.start - gap)
  }

  const duration = Math.max(...notes.map((n) => n.end)) + 1
  const samples = new Float32Array(Math.ceil(duration * sampleRate))
  for (const n of notes) render(samples, sampleRate, n, random, rough, roughRandom)
  for (const b of blown) blow(samples, sampleRate, timeline, b, transpose, !!unsteady?.muted, mulberry32((options.seed ?? 7) + 4000 + b.next))
  if (rough.echo) reverb(samples, sampleRate)
  // a quiet room
  for (let i = 0; i < samples.length; i++) samples[i] += (random() - 0.5) * 0.002
  return { samples, sampleRate, notes, mistakes, order }
}

/** The order a stumbling player plays in: some notes twice, some left out, and now and then back a few notes. */
function stumbled(order: number[], { repeat = 0, backUp = 0, skip = 0 }: Partial<Unsteady>, random: () => number): number[] {
  if (!repeat && !backUp && !skip) return order
  const out: number[] = []
  let furthest = -1 // going back happens once at any place
  for (let k = 0; k < order.length; k++) {
    const r = random()
    if (k > 0 && k < order.length - 1 && r < skip) continue
    out.push(order[k])
    if (r > 1 - repeat) out.push(order[k])
    if (k > furthest) {
      furthest = k
      if (k > 3 && random() < backUp) k -= 1 + Math.floor(random() * 4)
    }
  }
  return out
}

interface Blown {
  from: number
  to: number
  beat: number
  /** The event after the air. */
  next: number
  leaks: boolean
  catches: number
  /** Seconds rested halfway: from and to leave it out. */
  rest: number
  hard: number
}

/**
 * Air through a trumpet without a buzz: noise with the horn's resonances in it, a breath every two bars, valves clicking
 * in the second half, and, when it leaks, faint notes of the music that follows, which is what is being blown.
 */
function blow(out: Float32Array, rate: number, timeline: ScoreEvent[], b: Blown, transpose: number, muted: boolean, random: () => number) {
  const level = muted ? 0.15 : 1
  const half = (b.from + b.to) / 2 - b.beat
  const add = (start: number, end: number, v: (i: number, s: number) => number) => {
    const from = start < half ? start : start + b.rest
    const to = from + end - start
    for (let i = Math.round(from * rate); i < to * rate && i < out.length; i++) out[i] += level * v(i, i / rate - from)
  }
  for (let t = b.from; t < b.to - 0.5; t += 8 * b.beat) {
    const to = Math.min(b.to, t + 7.3 * b.beat)
    // two of the horn's resonances ringing in the noise, at another strength each breath
    const peaks = [233, 349, 466, 587, 698].map((f) => ({ w: (2 * Math.PI * f) / rate, r: 0.985, gain: 0.25 * (1 - 0.985) * Math.sin((2 * Math.PI * f) / rate) * random(), a: 0, b: 0 }))
    add(t, to, (_, s) => {
      const n = random() - 0.5
      let v = 0.05 * n
      for (const p of peaks) {
        const y = n * p.gain + 2 * p.r * Math.cos(p.w) * p.a - p.r * p.r * p.b
        p.b = p.a
        p.a = y
        v += y
      }
      return b.hard * v * Math.min(1, s / 0.1, (to - t - s) / 0.1)
    })
  }
  for (let t = (b.from + b.to) / 2; t < b.to; t += b.beat) add(t, t + 0.05, (_, s) => 0.12 * (random() - 0.5) * Math.exp(-s / 0.008))
  if (!b.leaks) return
  // the phrase that follows, to its end, blown as many times as fits
  const phrase = [timeline[b.next]]
  for (let k = b.next + 1; k < timeline.length && !timeline[k].air && timeline[k].q - timeline[k - 1].q - timeline[k - 1].dur < 2; k++) phrase.push(timeline[k])
  const length = Math.ceil((phrase[phrase.length - 1].q + phrase[phrase.length - 1].dur - phrase[0].q) / 4) * 4
  for (let t = b.from; t < b.to - 1; t += length * b.beat) {
    for (const e of phrase) {
      const start = t + (e.q - phrase[0].q) * b.beat
      const loud = 0.012 + 0.018 * random()
      const f = 440 * 2 ** ((e.midi[0] + transpose - 69) / 12)
      if (start + 0.5 < b.to && random() < b.catches) add(start + 0.05, start + Math.min(e.dur, 1) * b.beat * 0.9, (_, s) => loud * Math.min(1, s / 0.05) * (Math.sin(2 * Math.PI * f * s) + 0.5 * Math.sin(4 * Math.PI * f * s)))
    }
  }
}

const PARTIALS = 10
const ATTACK = 0.025
const RELEASE = 0.05

function render(
  out: Float32Array,
  rate: number,
  note: TruthNote,
  random: () => number,
  rough: Partial<Roughness>,
  roughRandom: () => number,
) {
  const start = Math.round(note.start * rate)
  const length = Math.round((note.end - note.start + RELEASE) * rate)
  const level = (0.22 / Math.sqrt(note.midi.length)) * (note.airy ? 0.12 : 1) * (note.muted ? 0.1 : 1) * (note.level ?? 1)
  const attack = note.attack ?? ATTACK
  if (note.muted) for (let i = 0; i < length && start + i < out.length; i++) out[start + i] += (roughRandom() - 0.5) * 0.004
  if (note.airy) for (let i = 0; i < length && start + i < out.length; i++) out[start + i] += (roughRandom() - 0.5) * (note.muted ? 0.012 : 0.09)
  const vibratoRate = 5 + random()
  if (rough.bowNoise) {
    // a scratch as the bow bites (~30 ms), then a little hiss under the note; differenced noise, so it is bright
    let last = 0
    for (let i = 0; i < length && start + i < out.length; i++) {
      const s = i / rate
      const n = roughRandom() - 0.5
      const bright = n - last
      last = n
      const env = 0.09 * Math.exp(-s / 0.012) + (s < note.end - note.start ? 0.012 : 0)
      out[start + i] += bright * env
    }
  }
  for (const midi of note.midi) {
    const f0 = 440 * 2 ** ((midi - 69) / 12)
    const amps = Array.from({ length: PARTIALS }, (_, i) => (i === 0 ? 0.55 : 1) / (i + 1) ** 1.1)
    if (rough.weakFundamental) {
      // a bass body barely radiates its lowest notes: under ~100 Hz the fundamental fades, down to a sixth at 30 Hz
      const weak = Math.min(1, Math.max(1 / 6, (f0 - 30) / 70 + 1 / 6))
      amps[0] *= weak
      amps[1] *= Math.sqrt(weak)
    }
    // a stem-out Harmon-like mute: a weak fundamental, a hump around 1.5 kHz, little above it
    if (note.muted) for (let p = 0; p < PARTIALS; p++) amps[p] = 0.12 + 0.6 * Math.exp(-(((f0 * (p + 1) - 1500) / 700) ** 2))
    let phase = random() * Math.PI * 2
    for (let i = 0; i < length && start + i < out.length; i++) {
      const s = i / rate
      // vibrato fades in after the attack, ±12 cents
      const depth = 0.12 * Math.min(1, Math.max(0, (s - 0.2) / 0.3))
      // a scoop: 30 cents flat at the attack, up to pitch over 50 ms
      const scoop = rough.scoop ? -0.3 * Math.max(0, 1 - s / 0.05) : 0
      const slip = note.crack && s < 0.13 ? note.crack : 0
      const f = f0 * 2 ** ((slip + scoop + depth * Math.sin(2 * Math.PI * vibratoRate * s)) / 12)
      phase += (2 * Math.PI * f) / rate
      const held = note.end - note.start
      const env =
        s < attack ? s / attack : s > held ? Math.max(0, 1 - (s - held) / RELEASE) : 1 - 0.25 * Math.min(1, s / 2)
      let v = 0
      for (let p = 0; p < PARTIALS; p++) {
        if (f0 * (p + 1) > rate / 2.2) break
        v += amps[p] * Math.sin(phase * (p + 1))
      }
      out[start + i] += v * env * level
    }
  }
}

/** A small room: Schroeder reverb (four combs in parallel, two allpasses in series), about 0.7 s, mixed in at 30%. */
function reverb(samples: Float32Array, rate: number) {
  const RT60 = 0.7
  const wet = new Float32Array(samples.length)
  for (const ms of [29.7, 37.1, 41.1, 43.7]) {
    const d = Math.round((ms / 1000) * rate)
    const g = 10 ** ((-3 * ms) / 1000 / RT60)
    const buf = new Float32Array(samples.length)
    for (let i = 0; i < samples.length; i++) {
      buf[i] = samples[i] + (i >= d ? g * buf[i - d] : 0)
      wet[i] += buf[i] / 4
    }
  }
  for (const ms of [5, 1.7]) {
    const d = Math.round((ms / 1000) * rate)
    const g = 0.7
    const x = Float32Array.from(wet)
    for (let i = 0; i < wet.length; i++) wet[i] = -g * x[i] + (i >= d ? x[i - d] + g * wet[i - d] : 0)
  }
  for (let i = 0; i < samples.length; i++) samples[i] = 0.8 * samples[i] + 0.3 * wet[i]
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
