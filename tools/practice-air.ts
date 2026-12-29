/**
 * Bars of air alone (x noteheads): the player blows them, or blows and fingers them, and there is next to nothing to
 * hear. Segno must wait through them where it is, however long the player takes and whatever the horn hisses, know the
 * place again when the playing goes on, and not end the take or count the air as notes.
 *
 *   pnpm practice:air <folder of .musicxml files with air bars>
 *
 * For each kind of playing: how much of the air the box waited rather than moving; how much of the playing after it
 * the box was in the right bar, in a wrong one, or not sure; and the notes the review put in the wrong place or missed.
 */
import { execFile } from 'node:child_process'
import { readdirSync, readFileSync } from 'node:fs'
import { availableParallelism } from 'node:os'
import { join } from 'node:path'
import createVerovioModule from 'verovio/wasm'
import { VerovioToolkit } from 'verovio/esm'
import { readTimeline } from '../src/practice/score'
import { PracticeSession } from '../src/practice/session'
import { synthTake, type Unsteady } from '../src/practice/synth'
import { takeOver } from '../src/practice/take-end'

const RATE = 24000
const unsure = { tuning: 30, wander: 45, crack: 0.1, airy: 0.05, tempo: 0.93, holds: true }
const KINDS: Record<string, Partial<Unsteady>> = {
  'in silence': { blows: 'silent' },
  'blown': { blows: 'air' },
  'blown hard': { blows: 'air', blowing: 5 },
  'blown, unsure notes': { ...unsure, blows: 'air' },
  'lips catch': { ...unsure, blows: 'leaks' },
  'rushes the air': { ...unsure, blows: 'leaks', airTime: 0.75 },
  'drags the air': { ...unsure, blows: 'leaks', airTime: 1.35 },
  'rests halfway': { ...unsure, blows: 'leaks', airTime: 1.2, airRest: 8, catches: 0.9 },
  'slow, lips catch': { ...unsure, blows: 'leaks', airTime: 1.6, catches: 0.9 },
  'soft first notes': { ...unsure, blows: 'leaks', softFirst: 0.28 },
  'soft attacks': { ...unsure, blows: 'leaks', attack: 0.15 },
  'very soft attacks': { ...unsure, blows: 'leaks', attack: 0.4 },
  'then plays softly': { ...unsure, blows: 'leaks', softer: 0.4 },
  'then very softly': { ...unsure, blows: 'leaks', softer: 0.25 },
  'muted, lips catch': { ...unsure, muted: true, blows: 'leaks' },
}
const SEEDS = (process.env.SEEDS ?? '1,2,3,4').split(',').map(Number)
const folder = process.argv[2]
if (!folder) throw new Error('pnpm practice:air <folder of .musicxml files with air bars>')
const WAYS = ['count', 'pitch'] as const
if (!process.env.KIND) {
  // a process per way and kind, some at a time
  const jobs = WAYS.flatMap((way) => Object.keys(KINDS).map((kind) => ({ way, kind, out: '' })))
  const left = [...jobs]
  let failed = false
  const work = async () => {
    for (let j = left.shift(); j; j = left.shift()) {
      const { way, kind } = j
      j.out = await new Promise<string>((resolve) =>
        execFile(process.execPath, ['--import', './tools/ts-hook.mjs', 'tools/practice-air.ts', folder], { env: { ...process.env, KIND: kind, WAY: way } }, (err, stdout, stderr) => {
          if (err) failed = true
          resolve(stdout || stderr)
        }))
    }
  }
  await Promise.all(Array.from({ length: Math.max(2, availableParallelism() - 4) }, work))
  for (const j of jobs) console.log(j.out.trim())
  console.log(failed ? 'air: WRONG' : 'air: all right')
  process.exit(failed ? 1 : 0)
}
const tk = new VerovioToolkit(await createVerovioModule())
tk.setOptions({ expandNever: true })
let bad = 0
let found = 0
for (const file of readdirSync(folder).filter((f) => f.endsWith('.musicxml')).sort()) {
  if (!tk.loadData(readFileSync(join(folder, file), 'utf8'))) throw new Error(`Verovio could not read ${file}`)
  const timeline = readTimeline(tk, tk.getMEI())
  if (!timeline.some((e) => e.air)) continue
  found++
  for (const way of WAYS) for (const [kind, unsteady] of Object.entries(KINDS)) {
    if (way !== process.env.WAY || kind !== process.env.KIND) continue
    const s = { air: 0, waited: 0, time: 0, right: 0, near: 0, far: 0, doubt: 0, notes: 0, placed: 0, wrong: 0, cut: 0 }
    for (const seed of SEEDS) {
      const take = synthTake(timeline, { sampleRate: RATE, fromBar: 1, toBar: Infinity, secondsPerQuarter: 1, transpose: 0, seed, unsteady })
      const session = new PracticeSession(timeline, RATE, way === 'count' ? { q: 0, bar: 0, secondsPerQuarter: 1, at: () => 0.6 } : undefined)
      let k = 0
      for (let i = 0; i < take.samples.length; i += 1024) {
        const t = i / RATE
        while (k < take.notes.length - 1 && take.notes[k + 1].start <= t) k++
        session.push(take.samples.subarray(i, i + 1024))
        const here = take.notes[k]
        const { index, sureness } = session.place
        if (k < take.notes.length - 1 && takeOver(session)) {
          s.cut++
          break
        }
        const next = timeline[here.event + 1]
        if (next?.air && t > here.end + 0.5 && k + 1 < take.notes.length && take.notes[k + 1].event === next.index) {
          // (by pitch nothing is known before a few notes)
          if (way === 'pitch' && k < 3) continue
          s.air++
          // (a first note that was mostly air may not be heard: then it waits at the one before)
          const at = here.airy ? [here.event, here.event - 1] : [here.event]
          // (sure or not, the stand shows the bars of air the same)
          if (sureness !== 'lost' && at.some((e) => timeline[index]?.bar === timeline[e]?.bar)) s.waited++
        } else if (t > here.start + 0.3 && t < here.end) {
          if (way === 'pitch' && k < 3) continue
          s.time++
          const off = index < 0 ? 0 : Math.abs(timeline[index].bar - timeline[here.event].bar)
          if (index < 0 || sureness !== 'sure') s.doubt++
          else if (off === 0) s.right++
          else if (off === 1) s.near++
          else s.far++
        }
      }
      const review = session.finish()
      const was = { placed: s.placed, cut: s.cut, waited: s.air - s.waited }
      for (const n of take.notes) {
        s.notes++
        const played = review.attempts.get(n.event)?.map((a) => a.played).filter((p) => !!p) ?? []
        if (played.some((p) => p.start < n.end && p.end > n.start)) s.placed++
        else if (played.length) s.wrong++
      }
      if (process.env.EACH) console.log(`   seed ${seed}: placed ${s.placed - was.placed} of ${take.notes.length}, passes ${JSON.stringify(session.follower.passes.map((p) => [Math.round(p.start), p.first, p.last]))}, airy ${take.notes.filter((n) => n.airy).map((n) => n.event)}`)
    }
    const p = (v: number, of: number) => `${((v / Math.max(1, of)) * 100).toFixed(1)}%`.padStart(6)
    // (followed by pitch, unsure notes at the start can put the follower, and so the review, on another step that sounds
    // alike, air or no air: only the box is judged)
    // Two corners have looser limits. A phrase a quarter as loud is about as faint as the lips catching in the air: it is
    // known only by its first few notes, and now and then not at all. And very slow air, the lips catching nearly
    // throughout, with no count-in to give the beat, may lose the place in one of them.
    const soft = (unsteady.softer ?? 1) < 0.33
    const slow = way === 'pitch' && (unsteady.airTime ?? 1) > 1.5
    const limit = soft
      ? { waited: 0.87, far: 0.2, right: 0.75, wrong: 0.1, placed: 0.8 }
      : { waited: slow ? 0.7 : way === 'count' ? 0.97 : 0.9, far: slow ? 0.05 : 0.03, right: 0.88, wrong: 0.03, placed: 0.88 }
    const over = s.waited < limit.waited * s.air || s.far > limit.far * s.time || s.right < limit.right * s.time ||
      (way === 'count' && (s.cut > 0 || s.wrong > limit.wrong * s.notes || s.placed < limit.placed * s.notes))
    if (over) bad++
    console.log(`${way === 'count' ? 'count-in' : 'by pitch'}  ${kind.padEnd(20)} waited ${p(s.waited, s.air)} · then right ${p(s.right, s.time)}  one off ${p(s.near, s.time)}  far ${p(s.far, s.time)}  not sure ${p(s.doubt, s.time)} · review: placed ${p(s.placed, s.notes)}  misplaced ${p(s.wrong, s.notes)} · cut short ${s.cut}${over ? '  WRONG' : ''}`)
  }
}
if (!found) throw new Error('No air bars in those scores')
process.exit(bad ? 1 : 0)
