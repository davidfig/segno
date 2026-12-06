/**
 * Score following and practice review, end to end without an instrument: a synthetic bass take of the sample
 * (src/practice/synth.ts), with known mistakes, through the same pipeline the app runs, then held against what was
 * put in.
 *
 *   pnpm practice:check
 *
 * Exits non-zero when the follower loses its place too often or a planted mistake isn't found.
 */
import { readFileSync } from 'node:fs'
import createVerovioModule from 'verovio/wasm'
import { VerovioToolkit } from 'verovio/esm'
import { readTimeline } from '../src/practice/score'
import { synthTake } from '../src/practice/synth'
import { PracticeSession } from '../src/practice/session'

const SAMPLE = new URL('../public/samples/koussevitzky-concerto-bass.musicxml', import.meta.url)
const RATE = 24000

const tk = new VerovioToolkit(await createVerovioModule())
if (!tk.loadData(readFileSync(SAMPLE, 'utf8'))) throw new Error('Verovio could not read the sample')
const timeline = readTimeline(tk, tk.getMEI())

// pnpm practice:check [fromBar toBar jumpAfter jumpTo [seed [secondsPerQuarter]]]   (and LEAVE=…, below)
const [fromBar = 18, toBar = 40, jumpAfter = 30, jumpTo = 26, seed = 7, secondsPerQuarter = 0.55] = process.argv
  .slice(2)
  .map(Number)
  .map((v) => (Number.isFinite(v) ? v : undefined))
// LEAVE=567,601 also leaves out those score events (a skip anywhere, not only on a long note)
const leaveOut = process.env.LEAVE?.split(',').map(Number)
const take = synthTake(timeline, { sampleRate: RATE, fromBar, toBar, jumpAfter, jumpTo, seed, secondsPerQuarter, leaveOut })
console.log(`take: ${take.notes.length} notes, ${(take.samples.length / RATE).toFixed(1)} s`)
for (const m of take.mistakes) console.log(`  put in: ${m.kind} at bar ${timeline[m.event].bar} (event ${m.event}), ${m.detail}`)

const session = new PracticeSession(timeline, RATE)
// as in the app, where the pages on the stand settle places that fit equally well (repeats, the recapitulation)
// (STAND=1-117 puts those bars on the stand instead of the ten either side of the take)
const shown = take.order.map((i) => timeline[i].bar)
const [standFrom, standTo] = process.env.STAND
  ? process.env.STAND.split('-').map(Number)
  : [Math.min(...shown) - 10, Math.max(...shown) + 10]
session.follower.hint = () => ({
  first: timeline.findIndex((e) => e.bar >= standFrom),
  last: Math.max(...timeline.filter((e) => e.bar <= standTo).map((e) => e.index)),
})
const followed: { time: number; index: number; jumped: boolean }[] = []
session.onFollow = (u, note) => followed.push({ time: note.start, index: u.index, jumped: u.jumped })

const started = performance.now()
const BLOCK = 128
for (let i = 0; i < take.samples.length; i += BLOCK) session.push(take.samples.subarray(i, i + BLOCK))
const result = session.finish()
const seconds = (performance.now() - started) / 1000
console.log(`\npipeline: ${seconds.toFixed(1)} s for ${(take.samples.length / RATE).toFixed(0)} s of audio`)

// --- segmentation: each truth note heard as one note, near its onset
const heard = session.notes
let found = 0
const onsetErrors: number[] = []
for (const n of take.notes) {
  const hit = heard.find((h) => Math.abs(h.start - n.start) < 0.08)
  if (hit) {
    found++
    onsetErrors.push(hit.start - n.start)
  }
}
const sortedErr = onsetErrors.sort((a, b) => a - b)
console.log(
  `segmenter: ${heard.length} notes heard for ${take.notes.length} played; ${found} within 80 ms of an onset` +
    ` (median ${(sortedErr[sortedErr.length >> 1] * 1000).toFixed(0)} ms)`,
)

// --- following: where the follower put each played note, against where it came from
let right = 0
let judged = 0
let lockedAt = Infinity
for (const f of followed) {
  lockedAt = Math.min(lockedAt, f.time)
  const truth = take.notes.find((n) => Math.abs(n.start - f.time) < 0.08)
  if (!truth) continue
  judged++
  if (truth.event === f.index) right++
}
const jumps = followed.filter((f) => f.jumped)
console.log(
  `follower: locked on after ${(lockedAt - take.notes[0].start).toFixed(2)} s; ${right} of ${judged} moves on the right event;` +
    ` ${jumps.length} jump(s) at ${jumps.map((j) => `bar ${timeline[j.index].bar} (${j.time.toFixed(1)} s)`).join(', ')}`,
)
console.log(`passes: ${session.follower.passes.map((p) => `${p.start.toFixed(1)} s bars ${timeline[p.first]?.bar}–${timeline[p.last]?.bar}`).join(' | ')}`)

// --- review
console.log(`\nreview: ${result.summary}`)
for (const place of result.places) {
  const items = place.items.map((i) => `${i.text}${i.of > 1 ? ` (${i.times} of ${i.of} times)` : ''} [event ${i.event}]`)
  console.log(`  bar ${place.bar}: ${items.join('; ')}`)
}

const expectKind = { skip: 'not-heard', wrong: 'wrong', sharp: 'intonation', late: 'rhythm' } as const
let missing = 0
console.log('')
for (const m of take.mistakes) {
  if (m.kind === 'jump') {
    // the follower needs a few notes to be sure, so it says so a little after the jump; the review's passes say where
    const ok = result.passes.some((p, k) => k > 0 && p.firstBar === timeline[m.event].bar)
    console.log(`${ok ? 'found  ' : 'MISSED '} jump ${m.detail}`)
    if (!ok) missing++
    continue
  }
  const attempts = result.attempts.get(m.event) ?? []
  const expected = expectKind[m.kind]
  const f = attempts.flatMap((a) => a.findings).find((x) => x.kind === expected)
  console.log(`${f ? 'found  ' : 'MISSED '} ${m.kind} at bar ${timeline[m.event].bar}: ${f ? f.text : 'nothing said'}`)
  if (!f) missing++
}
const planted = new Set(take.mistakes.map((m) => m.event))
const extra = result.places.flatMap((p) => p.items).filter((i) => !planted.has(i.event))
console.log(`${extra.length} other finding(s) not planted`)

const followRate = judged ? right / judged : 0
console.log(`\nfollowing ${(followRate * 100).toFixed(1)}%, ${missing} planted mistake(s) missed`)
if (followRate < 0.95 || missing) process.exit(1)
