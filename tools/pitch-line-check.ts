/**
 * The pitch line on held trumpet notes, without a trumpet: long tones that drift, waver, crack and break, through
 * src/tuner as the panel runs it. The line has to go the way the player went, on the note they are holding.
 *
 *   pnpm line:check
 *
 * Exits non-zero when a held note changes its name, the line is far from the pitch played, or it is late to show it.
 */
import { execFile } from 'node:child_process'
import { Tuner } from '../src/tuner/tuner'

const RATE = 48000
const LAG = 0.12 // seconds a reading is behind the sound: half the window and half the frames behind it
let failures = 0

type Curve = (t: number) => number
interface Tone {
  seconds: number
  /** The pitch sounding, fractional MIDI. */
  pitch: Curve
  level?: Curve
  /** A practice mute: soft, nasal, with breath under it. */
  muted?: boolean
}
const OPEN = [0.6, 1, 0.9, 0.7, 0.5, 0.3, 0.2]

function sound({ seconds, pitch, level = () => 1, muted }: Tone, seed = 1) {
  const out = new Float32Array(Math.round(RATE * seconds))
  let a = seed
  const random = () => ((a = (a * 1103515245 + 12345) & 0x7fffffff) / 0x7fffffff) * 2 - 1
  const parts = muted ? 10 : OPEN.length
  let phase = 0
  for (let i = 0; i < out.length; i++) {
    const t = i / RATE
    const hz = 440 * 2 ** ((pitch(t) - 69) / 12)
    phase += (2 * Math.PI * hz) / RATE
    let s = 0
    for (let k = 1; k <= parts; k++) s += (muted ? 0.12 + 0.6 * Math.exp(-(((hz * k - 1500) / 700) ** 2)) : OPEN[k - 1]) * Math.sin(k * phase + k)
    out[i] = s * (muted ? 0.012 : 0.05) * level(t) + random() * (muted ? 0.002 : 0.001)
  }
  return out
}

/** Plays a tone; `held(t)` is the note being held then (null: anything goes, as in a crack or the change between notes). */
function line(what: string, tone: Tone, held: (t: number) => number | null, most = 8) {
  const samples = sound(tone)
  const tuner = new Tuner(RATE)
  tuner.holds = true
  let at = 0
  let named = 0
  let off = 0
  let shown = 0
  let due = 0
  let latest: { midi: number; cents: number } | null = null
  const names = new Set<number>()
  tuner.onReading = (r) => (latest = r)
  for (; at < samples.length; at += 512) {
    tuner.push(samples.subarray(at, at + 512))
    const t = at / RATE
    // only where one note has been held since well before
    const note = held(t)
    if (note === null || t < 0.35 || [0.05, 0.1, 0.15, 0.2, 0.25, 0.3, 0.35].some((d) => held(t - d) !== note)) continue
    due++
    const r = latest as { midi: number; cents: number } | null
    if (!r) continue
    shown++
    if (r.midi !== note) named++, names.add(r.midi)
    off = Math.max(off, Math.abs(r.midi * 100 + r.cents - pitchAt(tone, t - LAG) * 100))
  }
  const ok = !named && off <= most && shown >= due * 0.97 && due > 0
  if (!ok) failures++
  console.log(`${ok ? 'ok  ' : 'FAIL'} ${what.padEnd(46)} line within ${off.toFixed(0).padStart(3)}¢ · shown ${Math.round((shown / due) * 100)}%${named ? ` · called ${[...names]} for ${((named * 512) / RATE).toFixed(1)} s` : ''}`)
}
const pitchAt = (tone: Tone, t: number) => tone.pitch(Math.max(0, t))
const ramp = (from: number, to: number, a: number, b: number): Curve => (t) => from + (to - from) * Math.max(0, Math.min(1, (t - a) / (b - a)))

// written C5, G4 and low C on a B♭ trumpet, as they sound: a process for each, open and muted, all at once
const NOTES = [['C5', 70], ['G4', 65], ['C4', 58]] as const
const only = process.env.ONLY
if (!only) {
  const bad = await Promise.all(NOTES.flatMap(([name]) => ['', ' muted'].map((m) => new Promise<number>((resolve) =>
    execFile(process.execPath, ['--import', './tools/ts-hook.mjs', 'tools/pitch-line-check.ts'], { env: { ...process.env, ONLY: name + m } }, (err, stdout, stderr) => {
      process.stdout.write(stdout + stderr)
      resolve(err ? 1 : 0)
    })))))
  const wrong = bad.some(Boolean)
  console.log(wrong ? 'line: WRONG' : 'line: all right')
  process.exit(wrong ? 1 : 0)
}
{
  const muted = only.endsWith('muted')
  const m = muted ? ', muted' : ''
  for (const [name, n] of NOTES.filter(([name]) => only.startsWith(name))) {
    const always = () => n
    line(`${name} held steady 30¢ sharp${m}`, { seconds: 4, muted, pitch: () => n + 0.3 }, always)
    line(`${name} drifting 10¢ to 75¢ sharp${m}`, { seconds: 6, muted, pitch: ramp(n + 0.1, n + 0.75, 1, 5) }, always)
    line(`${name} sagging to 75¢ flat${m}`, { seconds: 6, muted, pitch: ramp(n, n - 0.75, 1, 5) }, always)
    line(`${name} wavering ±20¢ around 50¢ sharp${m}`, { seconds: 6, muted, pitch: (t) => n + 0.3 + 0.2 * Math.min(1, t) + 0.2 * Math.sin(2 * Math.PI * 0.7 * t) * Math.min(1, t) }, always, 14)
    line(`${name} shaking ±25¢ faster, 60¢ sharp${m}`, { seconds: 5, muted, pitch: (t) => n + 0.2 + 0.4 * Math.min(1, t / 2) + 0.25 * Math.sin(2 * Math.PI * 1.5 * t) * Math.max(0, Math.min(1, t - 1.5)) }, always, 14)
    // cracks up to the next harmonic at the start, and again half way through a note gone sharp
    const cracked = (t: number) => t < 0.12 || (t > 3 && t < 3.15)
    line(`${name} cracking, drifting sharp${m}`, { seconds: 6, muted, pitch: (t) => ramp(n + 0.2, n + 0.7, 0.5, 2.8)(t) + (cracked(t) ? 5 : 0) }, (t) => (cracked(t) ? null : n))
    // the sound gives out for a moment and comes back
    line(`${name} breaking off and back, 65¢ sharp${m}`, { seconds: 6, muted, pitch: ramp(n + 0.2, n + 0.65, 0.5, 2.8), level: (t) => (t > 3 && t < 3.35 ? 0 : 1) }, (t) => (t > 2.95 && t < 3.4 ? null : n))
    // slurred a half step down and a step up, all of it sharp: new notes, each named for itself
    const slurred: Curve = (t) => (t < 2 ? n : t < 4 ? n - 1 : n + 1)
    line(`${name} slurred to its neighbours, all 35¢ sharp${m}`, { seconds: 6, muted, pitch: (t) => slurred(t) + 0.35 }, slurred)
    const change: Curve = (t) => (t < 3 ? n : n + 1)
    line(`${name} gone 65¢ sharp, then slurred up a half step${m}`, { seconds: 5, muted, pitch: (t) => (t < 3 ? ramp(n + 0.1, n + 0.65, 0.5, 2.6)(t) : n + 1.3) }, change)
    line(`${name} tongued every second, 65¢ sharp by the end${m}`, { seconds: 6, muted, pitch: ramp(n + 0.1, n + 0.65, 0.5, 4), level: (t) => (t % 1 > 0.88 && t > 1 ? 0 : 1) }, (t) => (t > 1 && (t % 1 > 0.85 || t % 1 < 0.05) ? null : n))
    line(`${name} scooped into, 40¢ flat, coming up slowly${m}`, { seconds: 4, muted, pitch: (t) => ramp(n - 0.8, n - 0.4, 0, 0.3)(t) + ramp(0, 0.4, 0.8, 3)(t) }, (t) => (t < 0.4 ? null : n))
    // swelling past half way to the next note just as it settles, then coming in: it is still this note, and so are the
    // ones tongued after it. A moment of either name is all right on the way, so it is judged once it has come back
    for (const [way, s] of [['sharp', 1], ['flat', -1]] as const) {
      const swell: Curve = (t) => n + s * (0.1 + (t < 0.7 ? ramp(0, 0.46, 0.1, 0.45)(t) : ramp(0.46, 0.1, 0.7, 1.3)(t)))
      line(`${name} swelling 56¢ ${way}, then 20¢, tongued again${m}`, { seconds: 6, muted, pitch: swell, level: (t) => (t > 1.8 && t % 1 > 0.88 ? 0 : 1) }, (t) => (t < 1.2 || (t > 1.8 && (t % 1 > 0.85 || t % 1 < 0.05)) ? null : n))
    }
    line(`${name} sagged 40¢ flat, then the half step below, sharp${m}`, { seconds: 6, muted, pitch: (t) => (t < 3 ? ramp(n, n - 0.4, 0.5, 2.6)(t) : n - 1 + 0.3), level: (t) => (t > 3 && t < 3.4 ? 0 : 1) }, (t) => (t < 3 ? n : t < 3.5 ? null : n - 1))
    // already well off when it settles, and further off as it lasts; and in again at the end
    line(`${name} 40¢ sharp from the start, climbing to 75¢${m}`, { seconds: 5, muted, pitch: (t) => ramp(n + 0.1, n + 0.42, 0, 0.45)(t) + ramp(0, 0.33, 1, 4)(t) }, always)
    line(`${name} 40¢ sharp, climbing to 70¢, then in to 20¢${m}`, { seconds: 6, muted, pitch: (t) => ramp(n + 0.4, n + 0.7, 0.8, 3)(t) - ramp(0, 0.5, 3.5, 4.5)(t) }, always)
    line(`${name} 40¢ flat from the start, sagging to 75¢${m}`, { seconds: 5, muted, pitch: (t) => ramp(n - 0.1, n - 0.42, 0, 0.45)(t) - ramp(0, 0.33, 1, 4)(t) }, always)
    // the same, but well off for longer before it comes in
    line(`${name} 56¢ sharp until 2 s, then in to 20¢${m}`, { seconds: 7, muted, pitch: (t) => n + 0.1 + (t < 2 ? ramp(0, 0.46, 0.1, 0.45)(t) : ramp(0.46, 0.1, 2, 2.6)(t)) }, (t) => (t < 3 ? null : n))
    // scooped into from below, then true, then sagging near where it began
    line(`${name} scooped into from 60¢ flat, then sagging 70¢${m}`, { seconds: 7, muted, pitch: (t) => ramp(n - 0.6, n, 0, 0.3)(t) - ramp(0, 0.7, 2.5, 4)(t) }, (t) => (t < 0.8 ? null : n))
    // tongued again on the same note, true this time; and a different note after a rest
    line(`${name} gone 70¢ sharp, then the next half step after a rest${m}`, { seconds: 6, muted, pitch: (t) => (t < 3 ? ramp(n + 0.1, n + 0.7, 0.5, 2.6)(t) : n + 1.05), level: (t) => (t > 3 && t < 3.7 ? 0 : 1) }, (t) => (t < 3 ? n : t < 3.8 ? null : n + 1))
  }
}
process.exit(failures ? 1 : 0)
