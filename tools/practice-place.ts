/**
 * What a struggling player sees: where the green box is while they play, against where they are. Practice scores played
 * with drifting and wavering pitch, cracks and air, notes left out, played twice or gone back over, and pauses, through
 * the app's own pipeline, followed from a count-in and by pitch.
 *
 *   pnpm practice:place <folder of .musicxml files>
 *
 * For each kind of playing: how much of the time the box is in the right bar, one bar off, or far (two bars or more)
 * while Segno claims to know; how often it says it is unsure or lost; and how many times the box jumped to a wrong bar
 * two or more away. SHOW=follower judges the followers' own guess, which is what the stand showed before Place, on the
 * same takes (it fails). SEEDS=11,12 plays others, KIND=back only some kinds. Exits non-zero when it is far more than
 * 5% of the time (steady playing: 0.5%; everything at once, a mistake every few notes: 10%), or when
 * playing without a mistake leaves it unsure or without a box.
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

const RATE = 24000
const SEEDS = (process.env.SEEDS ?? '1,2,3,4,5,6').split(',').map(Number)
const SECTIONS = 2
const BARS = 16
const unsure = { tuning: 30, wander: 45, crack: 0.1, airy: 0.05, tempo: 0.93 }
const ALL: Record<string, Partial<Unsteady>> = {
  steady: {},
  'off pitch, cracks': unsure,
  'muted, rough': { ...unsure, wander: 60, crack: 0.2, airy: 0.12, muted: true },
  'skips notes': { ...unsure, skip: 0.1 },
  'repeats notes': { ...unsure, repeat: 0.12 },
  'goes back a few': { ...unsure, backUp: 0.08 },
  'pauses': { ...unsure, stumble: 0.12 },
  'all of it': { ...unsure, skip: 0.05, repeat: 0.06, backUp: 0.05, stumble: 0.05, crack: 0.15 },
}
/** Begun part way through, which only a take followed by pitch can be. */
const LATER = 'starts part way'
ALL[LATER] = unsure
const KINDS = Object.entries(ALL).filter(([k]) => k.includes(process.env.KIND ?? ''))
const WAYS = ['count', 'pitch'] as const
interface Sum { time: number; right: number; near: number; far: number; unsure: number; lost: number; none: number; jumps: number; takes: number }
const zero = (): Sum => ({ time: 0, right: 0, near: 0, far: 0, unsure: 0, lost: 0, none: 0, jumps: 0, takes: 0 })

/** Music where the notes alone don't say where the player is: [midi, quarters] each. */
const TUNE: [number, number][] = [[58, 1], [62, 1], [65, 2], [63, 1], [60, 1], [62, 2], [65, 1], [67, 1], [65, 1], [62, 1], [60, 2], [58, 2]]
const MADE: Record<string, [number, number][]> = {
  'one pitch, quarters': Array.from({ length: 48 }, () => [65, 1]),
  'one pitch, long tones': Array.from({ length: 14 }, () => [65, 4]),
  'the same tune twice': [...TUNE, ...TUNE],
  'the same tune three times': [...TUNE, ...TUNE, ...TUNE],
}
function made(notes: [number, number][]): ScoreEvent[] {
  let q = 0
  return notes.map(([midi, dur], index) => {
    const e = { index, q, ms: q * 1000, dur, midi: [midi], bar: Math.floor(q / 4) + 1, ids: [], transpose: 0, measureId: '' }
    q += dur
    return e
  })
}

const folder = process.argv[2]
if (!folder) throw new Error('pnpm practice:place <folder of .musicxml files>')
if (!process.env.ONLY) {
  const files = [...readdirSync(folder).filter((f) => f.endsWith('.musicxml')).sort(), ...Object.keys(MADE)]
  const jobs = files.flatMap((f) => KINDS.map(([k]) => ({ f, k }))).filter(({ f, k }) => !(f in MADE) || k === 'steady')
  const sums: Record<string, Sum> = {}
  const each: string[] = []
  const hard: Record<string, Sum> = {}
  const work = async () => {
    for (let j = jobs.shift(); j; j = jobs.shift()) {
      const { f, k } = j
      const out = await new Promise<string>((resolve, reject) =>
        execFile(process.execPath, ['--import', './tools/ts-hook.mjs', 'tools/practice-place.ts', folder], { env: { ...process.env, ONLY: f, KIND: k } }, (err, stdout) => (err ? reject(err) : resolve(stdout))))
      for (const [way, s] of Object.entries(JSON.parse(out.trim().split('\n').pop()!) as Record<string, Sum>)) {
        if (!(f in MADE)) {
        const t = (sums[`${way}|${k}`] ??= zero())
        for (const key of Object.keys(t) as (keyof Sum)[]) t[key] += s[key]
        }
        if (f in MADE && k === 'steady') (hard[`${way}|${f}`] = s)
        if (process.env.EACH) each.push(`${way} ${k.padEnd(18)} ${f.padEnd(20)} far ${Math.round((s.far / s.time) * 100)}% jumps ${s.jumps}`)
      }
    }
  }
  await Promise.all(Array.from({ length: Math.max(2, availableParallelism() - 4) }, work))
  for (const l of each.sort()) console.log(l)
  let bad = 0
  for (const way of WAYS) {
    console.log(`\n${way === 'count' ? 'from a count-in' : 'by pitch'.padEnd(15)}`.padEnd(21), 'right bar   one off   far off   says unsure   says lost   nothing yet   wrong jumps a take')
    for (const [k] of KINDS) {
      const s = sums[`${way}|${k}`]
      if (!s.time) continue
      const p = (v: number, n: number) => `${((v / s.time) * 100).toFixed(1)}%`.padStart(n)
      // (of the time there is a box; and playing without a mistake should have one, and be sure of it)
      const over = s.far / (s.time - s.none) > (k === 'steady' ? 0.005 : k === 'all of it' ? 0.1 : 0.05) ||
        (k === 'steady' && (s.unsure + s.lost > 0.01 * s.time || s.none > (way === 'count' ? 0.01 : 0.35) * s.time))
      if (over) bad++
      console.log(k.padEnd(20), p(s.right, 9), p(s.near, 9), p(s.far, 9), p(s.unsure, 13), p(s.lost, 11), p(s.none, 13), (s.jumps / s.takes).toFixed(2).padStart(13), over ? ' WRONG' : '')
    }
  }
  console.log('\nplayed without a mistake, where the notes alone do not say the place')
  for (const [name, s] of Object.entries(hard).sort()) {
    const p = (v: number) => `${((v / s.time) * 100).toFixed(1)}%`
    // (by pitch nothing tells one place on one pitch from another, so those are only shown)
    const over = name.startsWith('count') ? s.right < 0.97 * s.time : name.includes('tune') && (s.none > 0.35 * s.time || s.far > 0.05 * s.time)
    if (over) bad++
    console.log(name.padEnd(32), `right ${p(s.right)}  one off ${p(s.near)}  far ${p(s.far)}  unsure ${p(s.unsure)}  lost ${p(s.lost)}  nothing yet ${p(s.none)}`, over ? ' WRONG' : '')
  }
  console.log(bad ? `place: ${bad} WRONG` : 'place: all right')
  process.exit(bad ? 1 : 0)
}

const tk = new VerovioToolkit(await createVerovioModule())
tk.setOptions({ expandNever: true })
/** The score's sections (bar numbers starting again), each a timeline of its own as the stand's excerpt makes it. */
function sections(mei: string, timeline: ScoreEvent[]): ScoreEvent[][] {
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
    const events = timeline.filter((e) => e.bar >= from && e.bar < (starts[i + 1] ?? Infinity))
    const q0 = events[0]?.q ?? 0
    return events.map((e, k) => ({ ...e, index: k, q: e.q - q0, ms: e.ms - (events[0]?.ms ?? 0), bar: e.bar - from + 1 }))
  })
}

const sums: Record<string, Sum> = { count: zero(), pitch: zero() }
function read(file: string): ScoreEvent[][] {
  if (!tk.loadData(readFileSync(join(folder, file), 'utf8'))) throw new Error('Verovio could not read it')
  const mei = tk.getMEI()
  return sections(mei, readTimeline(tk, mei)).filter((s) => s.length > 3).slice(0, SECTIONS)
}
const { ONLY } = process.env
const parts = ONLY in MADE ? [made(MADE[ONLY])] : read(ONLY)
for (const part of parts) for (const seed of SEEDS) {
  const last = part[part.length - 1].bar
  const later = process.env.KIND === LATER
  const fromBar = later ? part[Math.floor(part.length * (seed % 2 ? 0.3 : 0.55))].bar : 1
  const toBar = Math.min(last, fromBar + BARS - 1)
  const take = synthTake(part, { sampleRate: RATE, fromBar, toBar, secondsPerQuarter: 1, transpose: 0, seed, unsteady: ALL[process.env.KIND!] })
  for (const way of WAYS) {
    if (later && way === 'count') continue
    const session = new PracticeSession(part, RATE, way === 'count' ? { q: 0, bar: 0, secondsPerQuarter: 1, at: () => 0.6 } : undefined)
    const sum = sums[way]
    sum.takes++
    let box = -1
    let k = 0
    const old = process.env.SHOW === 'follower'
    const moved = (place: { index: number }) => {
      if (box >= 0 && place.index !== box) {
        // (the note may be heard a moment before the clock here reaches it)
        const off = [k, Math.min(k + 1, take.notes.length - 1)].map((n) => Math.abs(part[place.index].bar - part[take.notes[n].event].bar))
        if (Math.abs(part[place.index].bar - part[box].bar) >= 2 && Math.min(...off) >= 2) sum.jumps++
      }
      box = place.index
    }
    if (old) session.onFollow = moved
    else session.onPlace = moved
    const step = 1024
    for (let i = 0; i < take.samples.length; i += step) {
      const t = i / RATE
      while (k < take.notes.length - 1 && take.notes[k + 1].start <= t) k++
      session.push(take.samples.subarray(i, i + step))
      // judged while a note sounds, once there has been time to hear it
      if (t < take.notes[k].start + 0.3 || t > take.notes[k].end) continue
      sum.time++
      const off = box < 0 ? -1 : Math.abs(part[box].bar - part[take.notes[k].event].bar)
      const sureness = old ? (session.follower.locked ? 'sure' : 'unsure') : session.place.sureness
      if (box < 0) sum.none++
      else if (sureness === 'lost') sum.lost++
      else if (sureness !== 'sure') sum.unsure++
      else if (off === 0) sum.right++
      else if (off === 1) sum.near++
      else sum.far++
    }
  }
}
console.log(JSON.stringify(sums))
