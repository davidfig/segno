/**
 * A recorded take through the practice partner, without the browser: what it heard, where it followed, and the review.
 *
 *   pnpm practice:listen take.m4a              the whole score is on the stand
 *   pnpm practice:listen take.wav 124 145      bars 124–145 on the stand (as the pages in view settle ties in the app)
 *   NOTES=1 pnpm practice:listen take.wav      also every note heard
 *
 * Any recording works: WAV is read directly, anything else (a phone's m4a, mp3, aiff) is converted with afconvert
 * (macOS) or ffmpeg. There is no answer key for a real take, so it reports and doesn't judge: compare it with what
 * the player says they did.
 */
import { readFileSync } from 'node:fs'
import createVerovioModule from 'verovio/wasm'
import { VerovioToolkit } from 'verovio/esm'
import { readTimeline } from '../src/practice/score'
import { PracticeSession } from '../src/practice/session'
import { noteName } from '../src/practice/review'
import { readAudio } from './wav'

const SAMPLE = new URL('../public/samples/koussevitzky-concerto-bass.musicxml', import.meta.url)
const RATE = 24000

const [file, ...rest] = process.argv.slice(2)
if (!file) {
  console.error('usage: pnpm practice:listen <recording> [fromBar toBar]')
  process.exit(2)
}
const [standFrom, standTo] = rest.map(Number)

const tk = new VerovioToolkit(await createVerovioModule())
tk.setOptions({ expandNever: true }) // as the stand has it (src/layout/verovio.ts)
if (!tk.loadData(readFileSync(SAMPLE, 'utf8'))) throw new Error('Verovio could not read the sample')
const timeline = readTimeline(tk, tk.getMEI())

const samples = readAudio(file, RATE)
console.log(`${file}: ${(samples.length / RATE).toFixed(1)} s`)

const session = new PracticeSession(timeline, RATE)
if (Number.isFinite(standFrom) && Number.isFinite(standTo)) {
  session.follower.hint = () => ({
    first: timeline.findIndex((e) => e.bar >= standFrom),
    last: Math.max(...timeline.filter((e) => e.bar <= standTo).map((e) => e.index)),
  })
}
const followed: { time: number; bar: number; jumped: boolean }[] = []
session.onFollow = (u, note) => followed.push({ time: note.start, bar: u.event.bar, jumped: u.jumped })
let loudest = 0
session.onFrame = (f) => (loudest = Math.max(loudest, f.rms))

const started = performance.now()
for (let i = 0; i < samples.length; i += 128) session.push(samples.subarray(i, i + 128))
const result = session.finish()
console.log(`processed in ${((performance.now() - started) / 1000).toFixed(1)} s; loudest level ${loudest.toFixed(3)}` +
  (loudest < 0.01 ? ' (very quiet: is the mic close enough?)' : ''))

const notes = session.notes
const unclear = session.segmenter.unclear.reduce((a, u) => a + u.end - u.start, 0)
console.log(`heard ${notes.length} notes; ${unclear.toFixed(1)} s of sound with no clear pitch`)
if (process.env.NOTES) {
  for (const n of notes) {
    const cents = Math.round((n.midi - Math.round(n.midi)) * 100)
    console.log(`  ${n.start.toFixed(2)}–${n.end.toFixed(2)} s  ${noteName(n.midi)}${Math.floor(Math.round(n.midi) / 12) - 1} ${cents >= 0 ? '+' : ''}${cents}`)
  }
}

// where it followed: one line each time the bar changes
console.log('\nfollowing:')
let last = -1
const lines: string[] = []
for (const f of followed) {
  if (f.bar === last && !f.jumped) continue
  lines.push(`${f.time.toFixed(1)} s bar ${f.bar}${f.jumped ? ' (jump)' : ''}`)
  last = f.bar
}
console.log(lines.length ? '  ' + lines.join(' · ') : '  never locked on')
console.log(`passes: ${session.follower.passes.map((p) => `${p.start.toFixed(1)} s bars ${timeline[p.first]?.bar}–${timeline[p.last]?.bar}`).join(' | ') || 'none'}`)

console.log(`\nreview: ${result.summary}`)
for (const place of result.places) {
  const items = place.items.map((i) => `${i.text}${i.of > 1 ? ` (${i.times} of ${i.of} times)` : ''}`)
  console.log(`  bar ${place.bar}: ${items.join('; ')}`)
}
