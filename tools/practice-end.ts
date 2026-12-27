/**
 * When a take that ends by itself ends (`take-end.ts`): each section of the scores, its last bars played as a player
 * with unsure notes does (slower than the count, muted, cracked, airy, a last note that breaks and comes back or isn't
 * heard, a stop on the way, clicks and knocks in the room), through
 * the app's own pipeline. A take must never end before the last note has, nor go on long after it.
 *
 *   pnpm practice:end <folder of .musicxml files> [--each]
 */
import { execFile } from 'node:child_process'
import { readdirSync, readFileSync } from 'node:fs'
import { availableParallelism } from 'node:os'
import { join } from 'node:path'
import createVerovioModule from 'verovio/wasm'
import { VerovioToolkit } from 'verovio/esm'
import { readTimeline, type ScoreEvent } from '../src/practice/score'
import { PracticeSession } from '../src/practice/session'
import { synthTake, type Unsteady } from '../src/practice/synth'
import { clickSamples } from '../src/metronome/metronome'
import { takeOver } from '../src/practice/take-end'

const RATE = 24000
const BARS = 4 // the last ones of each section
const SECTIONS = 9
const SEEDS = (process.env.SEEDS ?? '1,2,3').split(',').map(Number)
const LONGEST = 6 // seconds after the last note that the take may still be running…
const LONGEST_LOST = 25 // …when much of it wasn't heard
const SPQ = 0.8 // seconds a quarter counted in: not 1, which would hide seconds taken for quarters
interface Kind extends Partial<Unsteady> {
  /** Seconds of silence in the middle of the last note (when it is long enough). */
  breaks?: number
  /** The last note is held this many times its written length, and breaks for 1.4 s just past that length. */
  fermata?: number
  /** The last note is air from half way. */
  fades?: boolean
  /** The metronome clicks through a speaker, and the room rings after each click. */
  clicks?: boolean
  /** Knocks every second or two once the player has stopped. */
  knocks?: boolean
  /** The last note isn't played at all. */
  noLast?: boolean
  /** Seconds the player stops on the way (not just before the last note or two: that is how unheard ones look). */
  pause?: number
  /** The last bar is marked at half the tempo. */
  halfTempo?: boolean
  /** Followed by pitch, as with no count-in. */
  byPitch?: boolean
}
const unsure = { tuning: 30, wander: 45, tempo: 0.87 }
const KINDS: Record<string, Kind> = {
  steady: {},
  slower: unsure,
  'much slower': { ...unsure, tempo: 0.75 },
  'far slower': { ...unsure, tempo: 0.6 }, // the follower often loses them: late is all right, cut short isn't
  'slower, unsure': { ...unsure, crack: 0.2, airy: 0.12 },
  'slower, muted': { ...unsure, wander: 60, crack: 0.15, airy: 0.1, muted: true },
  'last note breaks': { ...unsure, breaks: 0.15 },
  'breaks for long': { ...unsure, breaks: 1.4 },
  'fermata, breaks': { ...unsure, fermata: 1.8 },
  'fades to air': { ...unsure, fades: true },
  'echoing clicks': { ...unsure, clicks: true },
  'knocks after': { ...unsure, knocks: true },
  'last one missing': { ...unsure, noLast: true, knocks: true },
  'stops for 12 s': { ...unsure, pause: 12 },
  'ends half as fast': { ...unsure, halfTempo: true, breaks: 1.4 },
  'by pitch': { byPitch: true },
  'by pitch, breaks': { byPitch: true, breaks: 1.4 },
}

const folder = process.argv[2]
const each = process.argv.includes('--each')
if (!folder) throw new Error('pnpm practice:end <folder of .musicxml files> [--each]')
const only = process.env.ONLY
type Sum = { takes: number; cut: number; worst: number; long: number; wait: number }
if (!only) {
  // a process per score and kind, some at a time; each prints its lines, then its sums
  const jobs = readdirSync(folder)
    .filter((f) => f.endsWith('.musicxml'))
    .flatMap((f) => Object.keys(KINDS).map((k) => ({ f, k })))
  const all: Record<string, Sum> = {}
  const work = async () => {
    for (let j = jobs.shift(); j; j = jobs.shift()) {
      const { f, k } = j
      const out = await new Promise<string>((resolve, reject) =>
        execFile(process.execPath, ['--import', './tools/ts-hook.mjs', 'tools/practice-end.ts', ...process.argv.slice(2)], { env: { ...process.env, ONLY: f, KIND: k } }, (err, stdout) => (err ? reject(err) : resolve(stdout))),
      )
      const lines = out.trim().split('\n')
      const s = JSON.parse(lines.pop()!) as Sum
      for (const l of lines) console.log(l)
      const t = (all[k] ??= { takes: 0, cut: 0, worst: 0, long: 0, wait: 0 })
      for (const key of ['takes', 'cut', 'long', 'wait'] as const) t[key] += s[key]
      t.worst = Math.max(t.worst, s.worst)
    }
  }
  await Promise.all(Array.from({ length: availableParallelism() }, work))
  let bad = 0
  for (const kind of Object.keys(KINDS)) {
    const s = all[kind]
    bad += s.cut + s.long
    console.log(`${kind.padEnd(18)} ${String(s.takes).padStart(4)} takes · ${String(s.cut).padStart(3)} cut short${s.cut ? ` (by up to ${s.worst.toFixed(1)} s)` : ''} · ${s.long} went on too long · otherwise ended ${(s.wait / Math.max(1, s.takes - s.cut)).toFixed(1)} s after the last note`)
  }
  console.log(bad ? `end: ${bad} WRONG` : 'end: all right')
  process.exit(bad ? 1 : 0)
}
const tk = new VerovioToolkit(await createVerovioModule())
tk.setOptions({ expandNever: true })

/** The score's sections (bar numbers starting again), cut to their last bars. */
function endings(mei: string, timeline: ScoreEvent[]): ScoreEvent[][] {
  const starts: number[] = []
  let bar = 0
  let last = Infinity
  for (const m of mei.matchAll(/<measure\b[^>]*>/g)) {
    bar++
    const n = Number(/\sn="(\d+)"/.exec(m[0])?.[1] ?? last + 1)
    if (n <= last && (n <= 1 || last === Infinity)) starts.push(bar)
    last = n
  }
  return starts.map((from, i) => {
    const all = timeline.filter((e) => e.bar >= from && e.bar < (starts[i + 1] ?? Infinity))
    const to = all[all.length - 1]?.bar ?? 0
    const events = all.filter((e) => e.bar > to - BARS)
    const first = events[0]
    return events.map((e, k) => ({ ...e, index: k, q: e.q - first.q, ms: e.ms - first.ms, bar: e.bar - first.bar + 1 }))
  })
}

const sum: Sum = { takes: 0, cut: 0, worst: 0, long: 0, wait: 0 }
{
  const file = only
  if (!tk.loadData(readFileSync(join(folder, file), 'utf8'))) throw new Error(`Verovio could not read ${file}`)
  const mei = tk.getMEI()
  const parts = endings(mei, readTimeline(tk, mei)).filter((s) => s.length > 3).slice(0, SECTIONS)
  const kind = process.env.KIND!
  const { breaks, fermata, fades, clicks, knocks, noLast, pause, halfTempo, byPitch, ...unsteady } = KINDS[kind]
  for (const [n, part] of parts.entries()) {
    const lastBar = part[part.length - 1].bar
    const slowFrom = part.find((e) => e.bar === lastBar)!
    // at half the tempo from the last bar on: the onsets move, and the last note lasts twice as long
    const timeline = part.map((e) => (halfTempo && e.q > slowFrom.q ? { ...e, ms: e.ms + (e.ms - slowFrom.ms) } : e))
    const pace = halfTempo && timeline.length > 1 && slowFrom.index < timeline.length - 1 ? 2 : 1
    for (const seed of SEEDS) {
      const last = timeline[timeline.length - 1]
      // what is played: the same with the slowing written out in quarters, for the synth plays one tempo
      const played = timeline.map((e) => ({ ...e, q: pace === 2 && e.q > slowFrom.q ? e.q + (e.q - slowFrom.q) : e.q, dur: (pace === 2 && e.bar === lastBar ? e.dur * 2 : e.dur) * (fermata && e === last ? fermata : 1) }))
      const take = synthTake(played, { sampleRate: RATE, fromBar: 1, toBar: last.bar, secondsPerQuarter: SPQ, transpose: 0, seed, unsteady: { ...unsteady, holds: true }, leaveOut: noLast ? [last.index] : undefined })
      let s = seed * 7919
      const random = () => ((s = (s * 1103515245 + 12345) & 0x7fffffff) / 0x7fffffff) - 0.5
      let note = take.notes[take.notes.length - 1]
      let audio = take.samples
      let end = note.end
      const sec = (t: number) => Math.round(t * RATE)
      if (pause) {
        if (take.notes.length < 6) continue
        const at = take.notes[take.notes.length >> 2].start - 0.03
        audio = new Float32Array(take.samples.length + sec(pause))
        audio.set(take.samples.subarray(0, sec(at)))
        audio.set(take.samples.subarray(sec(at)), sec(at + pause))
        end += pause
      }
      const samples = new Float32Array(audio.length + sec(LONGEST_LOST + 1))
      samples.set(audio)
      const half = note.start + (note.end - note.start) / 2
      if (breaks && note.end - half > breaks + 0.3) samples.fill(0, sec(half), sec(half + breaks))
      const past = note.start + ((note.end - note.start) / (fermata ?? 1)) * 1.15
      if (fermata && note.end - past > 1.6) samples.fill(0, sec(past), sec(past + 1.4))
      if (fades) for (let i = sec(half); i < sec(note.end); i++) samples[i] = samples[i] * 0.02 + random() * 0.05
      for (let i = 0; i < samples.length; i++) samples[i] += random() * 0.0005
      const session = new PracticeSession(timeline, RATE, byPitch ? undefined : { q: 0, bar: 0, secondsPerQuarter: SPQ, at: () => 0.6 })
      if (clicks) {
        const click = clickSamples(RATE, false)
        for (let t = 0.6; t < samples.length / RATE - 1; t += SPQ) {
          session.click(t)
          for (let i = 0; i < sec(0.4); i++) samples[sec(t) + i] += 0.3 * (click[i] ?? 0) + 0.02 * random() * 10 ** ((-3 * i) / RATE / 0.4)
        }
      }
      if (knocks) for (let t = end + 0.5; t < samples.length / RATE - 1; t += 1.5 + random()) for (let i = 0; i < sec(0.15); i++) samples[sec(t) + i] += 0.3 * random() * Math.exp(-i / RATE / 0.03)
      let at = Infinity
      for (let i = 0; i < samples.length; i += 512) {
        session.push(samples.subarray(i, i + 512))
        if (takeOver(session)) {
          at = i / RATE
          break
        }
      }
      const after = Math.min(at, samples.length / RATE) - end
      const most = noLast || unsteady.airy || unsteady.tempo === 0.6 || pause ? LONGEST_LOST : LONGEST
      sum.takes++
      if (after < 0) {
        sum.cut++
        sum.worst = Math.max(sum.worst, -after)
      } else sum.wait += after
      if (after > most) sum.long++
      if (each && (after < 0 || after > most)) console.log(`${file.slice(0, 24)} no. ${n + 1} seed ${seed} ${kind}: ended ${after.toFixed(1)} s after the last note (${last.dur} quarters)`)
    }
  }
}
console.log(JSON.stringify(sum))
