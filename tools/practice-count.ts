/**
 * Following by the count-in: practice scores played with the right rhythm and unsure notes (off pitch, cracked, airy,
 * slower than the count, a beat lost here and there, coming in late, a practice mute), through the app's own pipeline, with the place Segno gives each
 * note held against the one it was played for.
 *
 *   pnpm practice:count <folder of .musicxml files> [--old]
 *
 * Each file's first few sections are played with several seeds. --old follows by pitch, as a take with no count-in
 * does. SEEDS=11,12 plays others, KIND=late only some kinds. Reports, per score and kind of playing: notes put in the right place live, and in the review.
 */
import { execFile } from 'node:child_process'
import { readdirSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import createVerovioModule from 'verovio/wasm'
import { VerovioToolkit } from 'verovio/esm'
import { readTimeline, type ScoreEvent } from '../src/practice/score'
import { PracticeSession } from '../src/practice/session'
import { synthTake, type Unsteady } from '../src/practice/synth'

const RATE = 24000
// SEEDS=11,12 plays others than the ones it was tuned on
const SEEDS = (process.env.SEEDS ?? '1,2').split(',').map(Number)
const SECTIONS = 2
const ALL: Record<string, Partial<Unsteady>> = {
  steady: {},
  'drops a bar': { tuning: 30, wander: 45 },
  'off pitch': { tuning: 30, wander: 45 },
  'cracks, airy': { tuning: 30, wander: 35, crack: 0.2, airy: 0.12 },
  'slower than the count': { tuning: 30, wander: 45, crack: 0.1, airy: 0.05, tempo: 0.87 },
  'lost beats': { tuning: 30, wander: 45, crack: 0.1, airy: 0.05, stumble: 0.06 },
  'late in': { tuning: 30, wander: 45 },
  'late, clicks': { tuning: 30, wander: 45 },
  'late, muted': { tuning: 30, wander: 60, crack: 0.15, airy: 0.1, muted: true },
}
// KIND=late runs only the kinds with that in their name
const KINDS = Object.fromEntries(Object.entries(ALL).filter(([k]) => k.includes(process.env.KIND ?? '')))
const ENTRIES = [2.5, 1, 5] // quarters after the count that the "late" kinds come in, by seed

const args = process.argv.slice(2)
const old = args.includes('--old')
const folder = args.find((a) => !a.startsWith('--'))
if (!folder) throw new Error('pnpm practice:count <folder of .musicxml files> [--old]')
const only = process.env.ONLY
if (!only) {
  // a process per score, all at once; each prints its row, then its sums
  const files = readdirSync(folder).filter((f) => f.endsWith('.musicxml')).sort()
  const outs = await Promise.all(files.map((f) => new Promise<string>((resolve, reject) =>
    execFile(process.execPath, ['--import', './tools/ts-hook.mjs', 'tools/practice-count.ts', ...args], { env: { ...process.env, ONLY: f } },
      (err, stdout) => (err ? reject(err) : resolve(stdout))))))
  const sums: Record<string, number[]> = {}
  console.log(`${''.padEnd(27)} ${Object.keys(KINDS).map((k) => k.slice(0, 11).padEnd(11)).join('   ')}   (each: live, review)`)
  for (const out of outs) {
    const lines = out.trim().split('\n')
    const one = JSON.parse(lines.pop()!) as Record<string, number[]>
    console.log(lines.pop())
    for (const [k, t] of Object.entries(one)) sums[k] = t.map((v, i) => v + (sums[k]?.[i] ?? 0))
  }
  const share = (a: number, b: number) => `${Math.round((a / b) * 100)}%`.padStart(5)
  console.log(`${(old ? 'all, by pitch' : 'all, by the count').padEnd(27)} ${Object.values(sums).map((t) => `${share(t[0], t[1])} ${share(t[2], t[3])}`).join('   ')}`)
  process.exit(0)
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
    // from the start of its first bar (these scores are in whole bars of 4/4 or 3/4 from there)
    const q0 = events[0]?.q ?? 0
    return events.map((e, k) => ({ ...e, index: k, q: e.q - q0, ms: e.ms - (events[0]?.ms ?? 0), bar: e.bar - from + 1 }))
  })
}

const pct = (a: number, b: number) => (b ? `${Math.round((a / b) * 100)}%` : '–').padStart(5)
const totals = new Map<string, number[]>()
for (const file of readdirSync(folder).filter((f) => f.endsWith('.musicxml') && f === only).sort()) {
  if (!tk.loadData(readFileSync(join(folder, file), 'utf8'))) throw new Error(`Verovio could not read ${file}`)
  const mei = tk.getMEI()
  const parts = sections(mei, readTimeline(tk, mei)).filter((s) => s.length > 3).slice(0, SECTIONS)
  const cells: string[] = []
  for (const [kind, unsteady] of Object.entries(KINDS)) {
    const sum = [0, 0, 0, 0]
    // out for bar 5 and back in with the metronome, which is on
    const drops = kind === 'drops a bar'
    const clicking = drops || kind === 'late, clicks'
    for (const timeline of parts) {
      // the first bars only: long enough to get lost in
      const toBar = Math.min(timeline[timeline.length - 1].bar, 20)
      const part = timeline.filter((e) => e.bar <= toBar)
      for (const seed of SEEDS) {
        const take = synthTake(part, { sampleRate: RATE, fromBar: 1, toBar, secondsPerQuarter: 1, transpose: 0, seed, unsteady: kind.startsWith('late') ? { ...unsteady, entry: ENTRIES[seed % 3] } : unsteady, leaveOut: drops ? part.filter((e) => e.bar === 5).map((e) => e.index) : undefined })
        const session = new PracticeSession(part, RATE, old ? undefined : { q: 0, bar: 0, secondsPerQuarter: 1, at: () => 0.6, clicking: () => clicking })
        const live: { time: number; index: number }[] = []
        session.onNote = (note) => live.push({ time: note.start, index: session.follower.locked ? session.follower.position : -1 })
        for (let i = 0; i < take.samples.length; i += 1024) session.push(take.samples.subarray(i, i + 1024))
        const review = session.finish()
        const placed = new Map<number, number>()
        for (const [event, list] of review.attempts) for (const a of list) if (a.played) placed.set(a.played.id, event)
        for (const n of take.notes) {
          sum[1]++
          // live: the place shown a little into the note, when anything was heard of it
          const shown = live.filter((l) => l.time < n.start + 0.4).pop()
          if (shown?.index === n.event) sum[0]++
          const heard = session.notes.filter((h) => h.start > n.start - 0.1 && h.start < Math.min(n.end, n.start + 0.4))
          if (!heard.length) continue
          sum[3]++
          if (heard.some((h) => placed.get(h.id) === n.event)) sum[2]++
        }
      }
    }
    cells.push(`${pct(sum[0], sum[1])} ${pct(sum[2], sum[3])}`)
    const t = totals.get(kind) ?? [0, 0, 0, 0]
    totals.set(kind, t.map((v, i) => v + sum[i]))
  }
  console.log(`${file.replace(/\.musicxml$/, '').slice(0, 26).padEnd(27)} ${cells.join('   ')}`)
}
console.log(JSON.stringify(Object.fromEntries(totals)))
