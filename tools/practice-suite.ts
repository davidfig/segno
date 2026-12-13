/**
 * The listening's regression suite: practice:check on a set of passages, clean and rough, at two tempos, with skips and wrong notes planted, and with a metronome clicking, all at once,
 * held against the numbers last accepted (tools/practice-baseline.json).
 *
 *   pnpm practice:suite              run it; fails when any case got worse
 *   pnpm practice:suite double       only the cases whose name contains "double"
 *   pnpm practice:suite --update     run it and accept the results as the new baseline
 *
 * Worse means: following down by more than half a point, a planted mistake missed that wasn't, more than one finding
 * that wasn't planted beyond the baseline's, or more than two notes fewer heard near their onsets. A change to the
 * listening is done when this passes; when a change makes things better, run --update so the gains are kept.
 */
import { spawn } from 'node:child_process'
import { existsSync, readFileSync, writeFileSync } from 'node:fs'
import { cpus } from 'node:os'

interface Case {
  name: string
  /** practice:check's arguments: fromBar toBar jumpAfter jumpTo seed secondsPerQuarter */
  args: string
  env?: Record<string, string>
}

interface Numbers {
  heard: number
  played: number
  onset: number
  follow: number
  missed: number
  extra: number
}

const FAST = 0.45 // seconds per quarter: ♩ ≈ 133
const PASSAGES: [string, string][] = [
  ['opening, jump 30→26', '18 40 30 26'],
  ['bars 100–125', '100 125 0 0'],
  ['double stops 124–145', '124 145 0 0'],
  ['bars 200–240, jump 230→222', '200 240 230 222'],
  ['bars 300–340', '300 340 0 0'],
]
const CASES: Case[] = [
  ...PASSAGES.map(([name, bars]) => ({ name, args: `${bars} 7 0.55` })),
  ...PASSAGES.map(([name, bars]) => ({ name: `${name}, rough`, args: `${bars} 7 0.55`, env: { ROUGH: 'all' } })),
  { name: 'double stops 124–145, fast', args: `124 145 0 0 7 ${FAST}` },
  { name: 'double stops 124–145, fast, rough', args: `124 145 0 0 7 ${FAST}`, env: { ROUGH: 'all' } },
  { name: 'double stops 124–145, rough, seed 3', args: '124 145 0 0 3 0.55', env: { ROUGH: 'all' } },
  { name: 'double stops 124–145, skips in the run', args: '124 145 0 0 7 0.55', env: { LEAVE: '567,583,600,679,700' } },
  { name: 'double stops 124–145, wrong ones, rough', args: '124 145 0 0 7 0.55', env: { ROUGH: 'all', WRONG: '571,590,612,665,689,707' } },
  // left out next to the same note again: "not heard" has to land on the one that was missing
  { name: 'bars 18–46, skips among repeated notes, rough', args: '18 46 0 0 7 0.55', env: { ROUGH: 'all', LEAVE: '43,63,77,97' } },
  { name: 'opening, fast, rough', args: `18 40 30 26 11 ${FAST}`, env: { ROUGH: 'all' } },
  { name: 'bars 300–340, fast, rough, seed 3', args: `300 340 0 0 3 ${FAST}`, env: { ROUGH: 'all' } },
  // with the metronome on: its clicks reach the microphone, half as loud as the playing, or as loud
  { name: 'opening, metronome', args: '18 40 30 26 7 0.55', env: { CLICK: '0.5' } },
  { name: 'opening, loud metronome', args: '18 40 30 26 7 0.55', env: { CLICK: '1' } },
  { name: 'opening, metronome, rough, seed 3', args: '18 40 30 26 3 0.55', env: { ROUGH: 'all', CLICK: '0.5' } },
  { name: 'bars 300–340, fast, loud metronome', args: `300 340 0 0 3 ${FAST}`, env: { CLICK: '1' } },
  { name: 'double stops 124–145, metronome', args: '124 145 0 0 7 0.55', env: { CLICK: '0.5' } },
]

const BASELINE = new URL('./practice-baseline.json', import.meta.url)
const update = process.argv.includes('--update')
const filter = process.argv.slice(2).find((a) => !a.startsWith('--'))
const cases = CASES.filter((c) => !filter || c.name.includes(filter))
const baseline: Record<string, Numbers> = existsSync(BASELINE) ? JSON.parse(readFileSync(BASELINE, 'utf8')) : {}

function run(c: Case): Promise<Numbers> {
  return new Promise((resolve, reject) => {
    const child = spawn(
      process.execPath,
      ['--import', './tools/ts-hook.mjs', 'tools/practice-check.ts', ...c.args.split(' ')],
      { env: { ...process.env, ...c.env, SUMMARY: '1' }, stdio: ['ignore', 'pipe', 'pipe'] },
    )
    let out = ''
    let err = ''
    child.stdout.on('data', (d) => (out += d))
    child.stderr.on('data', (d) => (err += d))
    child.on('close', () => {
      const last = out.trim().split('\n').pop() ?? ''
      try {
        resolve(JSON.parse(last))
      } catch {
        reject(new Error(`${c.name}: no summary\n${err || out}`))
      }
    })
  })
}

const started = performance.now()
const results = new Map<string, Numbers>()
const queue = [...cases]
const workers = Array.from({ length: Math.min(queue.length, Math.max(1, cpus().length - 2)) }, async () => {
  for (let c = queue.shift(); c; c = queue.shift()) results.set(c.name, await run(c))
})
await Promise.all(workers)

const pct = (x: number) => `${(x * 100).toFixed(1)}%`
const signed = (d: number, digits = 0) => (d > 0 ? '+' : '') + d.toFixed(digits)
let worse = 0
const width = Math.max(...cases.map((c) => c.name.length))
console.log(`${'case'.padEnd(width)}  heard     on time  follow          missed  other findings`)
for (const c of cases) {
  const r = results.get(c.name)!
  const b = baseline[c.name]
  const problems: string[] = []
  if (b) {
    if (r.follow < b.follow - 0.005) problems.push('follow')
    if (r.missed > b.missed) problems.push('missed')
    if (r.extra > b.extra + 1) problems.push('findings')
    if (r.onset < b.onset - 2) problems.push('on time')
  }
  if (problems.length) worse++
  const delta = (now: number, then: number | undefined, f: (x: number) => string) =>
    then === undefined || Math.abs(now - then) < 1e-9 ? '' : ` (${f(now - then)})`
  console.log(
    `${c.name.padEnd(width)}  ${`${r.heard}/${r.played}`.padEnd(9)} ` +
      `${(String(r.onset) + delta(r.onset, b?.onset, (d) => signed(d))).padEnd(8)} ` +
      `${(pct(r.follow) + delta(r.follow, b?.follow, (d) => signed(d * 100, 1))).padEnd(15)} ` +
      `${(String(r.missed) + delta(r.missed, b?.missed, (d) => signed(d))).padEnd(7)} ` +
      `${String(r.extra) + delta(r.extra, b?.extra, (d) => signed(d))}` +
      (problems.length ? `   WORSE: ${problems.join(', ')}` : b ? '' : '   (no baseline)'),
  )
}
console.log(`\n${cases.length} cases in ${((performance.now() - started) / 1000).toFixed(0)} s`)

if (update) {
  const next = { ...baseline }
  for (const c of cases) next[c.name] = results.get(c.name)!
  writeFileSync(BASELINE, JSON.stringify(next, null, 2) + '\n')
  console.log(`baseline updated (${cases.length} cases)`)
} else if (worse) {
  console.log(`${worse} case(s) worse than the baseline`)
  process.exit(1)
}
