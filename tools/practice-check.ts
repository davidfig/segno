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
import { ROUGHNESS, synthTake, type Roughness } from '../src/practice/synth'
import { PracticeSession } from '../src/practice/session'
import { strongestTwo } from '../src/practice/chroma'
import type { Frame } from '../src/practice/pitch-tracker'
import { clickSamples } from '../src/metronome/metronome'
import { writeWav } from './wav'

const SAMPLE = new URL('../public/samples/koussevitzky-concerto-bass.musicxml', import.meta.url)
const RATE = 24000

const tk = new VerovioToolkit(await createVerovioModule())
tk.setOptions({ expandNever: true }) // as the stand has it (src/layout/verovio.ts)
if (!tk.loadData(readFileSync(SAMPLE, 'utf8'))) throw new Error('Verovio could not read the sample')
const timeline = readTimeline(tk, tk.getMEI())

// pnpm practice:check [fromBar toBar jumpAfter jumpTo [seed [secondsPerQuarter]]]   (and LEAVE=…, below)
const [fromBar = 18, toBar = 40, jumpAfter = 30, jumpTo = 26, seed = 7, secondsPerQuarter = 0.55] = process.argv
  .slice(2)
  .map(Number)
  .map((v) => (Number.isFinite(v) ? v : undefined))
// LEAVE=567,601 also leaves out those score events (a skip anywhere, not only on a long note)
const leaveOut = process.env.LEAVE?.split(',').map(Number)
// WRONG=571,590 also plays those events wrong (the top note a whole tone up), double stops included
const playWrong = process.env.WRONG?.split(',').map(Number)
// ROUGH=all (or a list: ROUGH=echo,scoop) makes the take sound more like real playing; see Roughness in synth.ts
const roughNames = process.env.ROUGH === 'all' ? ROUGHNESS : (process.env.ROUGH?.split(',') ?? [])
for (const name of roughNames) if (!ROUGHNESS.includes(name as keyof Roughness)) throw new Error(`ROUGH: no ${name}; one of ${ROUGHNESS.join(', ')}`)
const rough = Object.fromEntries(roughNames.map((name) => [name, true])) as Partial<Roughness>
const take = synthTake(timeline, { sampleRate: RATE, fromBar, toBar, jumpAfter, jumpTo, seed, secondsPerQuarter, leaveOut, playWrong, rough })
if (roughNames.length) console.log(`rough: ${roughNames.join(', ')}`)
// CLICK=0.5 mixes in a metronome on every quarter at the take's tempo, its click half as loud as the playing at its
// loudest (CLICK=1 as loud), and tells the session when each click sounds, as the app does
const clickLevel = Number(process.env.CLICK)
const clicks: number[] = []
if (clickLevel > 0) {
  let peak = 0
  for (const v of take.samples) peak = Math.max(peak, Math.abs(v))
  const first = take.notes[0]?.start ?? 0
  const sounds = [clickSamples(RATE, true), clickSamples(RATE, false)]
  for (let i = 0, t = first - Math.floor(first / secondsPerQuarter) * secondsPerQuarter; t < take.samples.length / RATE; i++, t += secondsPerQuarter) {
    clicks.push(t)
    const sound = sounds[i % 4 === 0 ? 0 : 1]
    const at = Math.round(t * RATE)
    for (let j = 0; j < sound.length && at + j < take.samples.length; j++) take.samples[at + j] += sound[j] * 2 * peak * clickLevel
  }
  console.log(`clicks: ${clicks.length}, level ${clickLevel}`)
}
// WRITE=take.wav saves the take, to listen to, or to run through practice:listen
if (process.env.WRITE) writeWav(process.env.WRITE, take.samples, RATE)
console.log(`take: ${take.notes.length} notes, ${(take.samples.length / RATE).toFixed(1)} s`)
for (const m of take.mistakes) console.log(`  put in: ${m.kind} at bar ${timeline[m.event].bar} (event ${m.event}), ${m.detail}`)

const session = new PracticeSession(timeline, RATE)
if (!process.env.CLICKBLIND) for (const t of clicks) session.click(t)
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
const frames: Frame[] = []
if (process.env.MISSES || process.env.FLUXSTATS || process.env.HEARD) session.onFrame = (f) => frames.push(f)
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
// one heard note per played note at most (in fast notes one heard note can be near two onsets): the nearest unused one
const heardFor = new Map<(typeof take.notes)[number], (typeof heard)[number]>()
const used = new Set<(typeof heard)[number]>()
for (const n of take.notes) {
  let best: (typeof heard)[number] | undefined
  for (const h of heard) {
    if (used.has(h) || Math.abs(h.start - n.start) >= 0.08) continue
    if (!best || Math.abs(h.start - n.start) < Math.abs(best.start - n.start)) best = h
  }
  if (best) heardFor.set(n, best), used.add(best)
}
const found = heardFor.size
const onsetErrors = [...heardFor].map(([n, h]) => h.start - n.start)
const sortedErr = onsetErrors.sort((a, b) => a - b)
console.log(
  `segmenter: ${heard.length} notes heard for ${take.notes.length} played; ${found} within 80 ms of an onset` +
    ` (median ${(sortedErr[sortedErr.length >> 1] * 1000).toFixed(0)} ms)`,
)

// MISSES=1: each note not heard near its onset, what was heard around it, and the frames from its onset on
if (process.env.MISSES) {
  const NAMES = ['C', 'C♯', 'D', 'E♭', 'E', 'F', 'F♯', 'G', 'A♭', 'A', 'B♭', 'B']
  const name = (m: number) => `${NAMES[((Math.round(m) % 12) + 12) % 12]}${Math.floor(Math.round(m) / 12) - 1}`
  for (const n of take.notes) {
    if (heardFor.has(n)) continue
    const around = heard.filter((h) => h.end > n.start - 0.05 && h.start < n.end + 0.05)
    console.log(
      `missed ${n.start.toFixed(2)}–${n.end.toFixed(2)} s bar ${timeline[n.event].bar} ${n.midi.map(name).join('+')}; heard ` +
        (around.map((h) => `${h.start.toFixed(2)}–${h.end.toFixed(2)} ${name(h.midi)}${h.exact ? '' : '*'}`).join(', ') || 'nothing'),
    )
    for (const f of frames.filter((f) => f.time >= n.start - 0.12 && f.time <= n.end + 0.03)) {
      const { pcs, share } = strongestTwo(f.chroma)
      const yin = f.frequency ? name(69 + 12 * Math.log2(f.frequency / 440)) : '–'
      console.log(`    ${f.time.toFixed(3)}  yin ${yin.padEnd(4)} ${f.confidence.toFixed(2)}  chroma ${NAMES[pcs[0]]}+${NAMES[pcs[1]]} ${share.toFixed(2)}  rms ${f.rms.toFixed(3)} level ${f.level.toFixed(3)}  flux ${f.flux.toFixed(3)}`)
    }
  }
}

// HEARD=1.2-1.9: every note heard in that stretch, and the frames
if (process.env.HEARD) {
  const [from, to] = process.env.HEARD.split('-').map(Number)
  for (const h of heard.filter((h) => h.end > from && h.start < to)) {
    console.log(`heard ${h.start.toFixed(3)}–${h.end.toFixed(3)} midi ${h.midi.toFixed(2)}${h.exact ? '' : '*'}`)
  }
  for (const f of frames.filter((f) => f.time >= from && f.time <= to)) {
    const yin = f.frequency ? (69 + 12 * Math.log2(f.frequency / 440)).toFixed(2) : '–'
    console.log(`    ${f.time.toFixed(3)}  yin ${yin.padEnd(6)} ${f.confidence.toFixed(2)}  rms ${f.rms.toFixed(3)} level ${f.level.toFixed(3)}  flux ${f.flux.toFixed(3)}`)
  }
}

// TRACE=26-28: in those bars, each event's played note (if any), what the review paired with it, and the notes heard
if (process.env.TRACE) {
  const [from, to] = process.env.TRACE.split('-').map(Number)
  const events = timeline.filter((e) => e.bar >= from && e.bar <= to)
  for (const e of events) {
    const playedNote = take.notes.find((n) => n.event === e.index)
    const paired = (result.attempts.get(e.index) ?? []).map((a) => (a.played ? `${a.played.start.toFixed(2)} ${a.played.midi.toFixed(1)}` : '—'))
    console.log(`  event ${e.index} bar ${e.bar} q ${e.q.toFixed(2)} [${e.midi.join(' ')}]  played ${playedNote ? playedNote.start.toFixed(2) : 'left out'}  paired ${paired.join(' | ')}`)
  }
}

// EXTRAS=1: heard notes that match no played note
if (process.env.EXTRAS) {
  const matched = new Set(heardFor.values())
  for (const h of heard) {
    if (matched.has(h)) continue
    const near = take.notes.filter((n) => n.end > h.start - 0.1 && n.start < h.end + 0.1)
    console.log(`extra ${h.start.toFixed(3)}–${h.end.toFixed(3)} midi ${h.midi.toFixed(1)}${h.exact ? '' : '*'} | played ${near.map((n) => `${n.start.toFixed(2)}–${n.end.toFixed(2)} ${n.midi.map((m) => m.toFixed(0)).join('+')}`).join(', ')}`)
  }
}

// FLUXSTATS=1: spectral flux at real onsets (the most within 40 ms) against flux in the middle of notes
if (process.env.FLUXSTATS) {
  const atOnset: number[] = []
  const inside: number[] = []
  for (const n of take.notes) {
    const near = frames.filter((f) => Math.abs(f.time - n.start) <= 0.04)
    if (near.length) atOnset.push(Math.max(...near.map((f) => f.flux)))
    for (const f of frames) if (f.time > n.start + 0.06 && f.time < n.end - 0.04) inside.push(f.flux)
  }
  const q = (a: number[], p: number) => [...a].sort((x, y) => x - y)[Math.floor((a.length - 1) * p)]?.toFixed(3)
  console.log(`flux at onsets: p10 ${q(atOnset, 0.1)} p50 ${q(atOnset, 0.5)} | inside notes: p50 ${q(inside, 0.5)} p99 ${q(inside, 0.99)} max ${q(inside, 1)}`)
}

// --- following: where the follower put each played note, against where it came from
const playedFor = new Map([...heardFor].map(([n, h]) => [h.start, n]))
let right = 0
let judged = 0
let lockedAt = Infinity
for (const f of followed) {
  lockedAt = Math.min(lockedAt, f.time)
  // the played note this heard note was paired with (one each, as for the onsets above)
  const truth = playedFor.get(f.time)
  if (!truth) continue
  judged++
  if (truth.event === f.index) right++
  // WRONGMOVES=1: each move the follower got wrong
  else if (process.env.WRONGMOVES) {
    const at = (i: number) => `${i} [${timeline[i].midi.join(' ')}]`
    const n = heard.find((h) => h.start === f.time)
    console.log(`wrong move ${f.time.toFixed(2)} s heard ${n ? n.midi.toFixed(1) : '?'}: to ${at(f.index)}, played ${at(truth.event)} at ${truth.start.toFixed(2)}`)
  }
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
// SUMMARY=1: the numbers as one line of JSON, last, for practice:suite
if (process.env.SUMMARY) {
  console.log(JSON.stringify({ heard: heard.length, played: take.notes.length, onset: found, follow: followRate, missed: missing, extra: extra.length }))
}
if (followRate < 0.95 || missing) process.exit(1)
