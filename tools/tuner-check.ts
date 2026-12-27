/**
 * The tuner without an instrument: synthetic tones a known distance from true, through src/tuner.
 *
 *   pnpm tuner:check
 *
 * Exits non-zero when a note is named wrong or its cents are off by more than 2.
 */
import { clickSamples } from '../src/metronome/metronome'
import { instrumentById, noteName } from '../src/tuner/instruments'
import { Tuner, type Reading } from '../src/tuner/tuner'

const RATE = 48000
let failures = 0
const check = (ok: boolean, what: string) => {
  if (!ok) failures++, console.log('FAIL', what)
}

// harmonics' levels: a plain tone, a bright brass one, and one whose fundamental a phone's microphone barely hears
const TIMBRES = { plain: [1], brass: [0.6, 1, 0.9, 0.7, 0.5, 0.3, 0.2], thin: [0.1, 0.5, 1, 0.8, 0.5, 0.3] }

function tone(hz: number, levels: number[], seconds = 0.6, noise = 0.003) {
  const out = new Float32Array(RATE * seconds)
  const used = levels.filter((_, k) => hz * (k + 1) < RATE / 2)
  const scale = 0.2 / used.reduce((a, b) => a + b, 0)
  for (let i = 0; i < out.length; i++) {
    for (let k = 0; k < used.length; k++) out[i] += scale * used[k] * Math.sin((2 * Math.PI * hz * (k + 1) * i) / RATE + k)
    out[i] += noise * (Math.random() * 2 - 1)
  }
  return out
}

function hear(samples: Float32Array[], a4 = 440) {
  const tuner = new Tuner(RATE, a4)
  const readings: (Reading | null)[] = []
  tuner.onReading = (r) => readings.push(r)
  for (const s of samples) tuner.push(s)
  return readings
}

let worst = 0
for (const [timbre, levels] of Object.entries(TIMBRES)) {
  for (let midi = 28; midi <= 108; midi++) {
    if (timbre === 'brass' && midi > 96) continue // nothing bright plays higher
    if (timbre === 'thin' && midi > 72) continue // a microphone only loses low fundamentals
    for (const cents of [-30, 0, 12]) {
      for (const a4 of [440, 415]) {
        const last = hear([tone(a4 * 2 ** ((midi - 69 + cents / 100) / 12), levels)], a4).at(-1)
        const off = last ? Math.abs(last.cents - cents) : NaN
        check(last?.midi === midi && off <= 2, `${timbre} ${midi} ${cents}¢ A=${a4}: heard ${last?.midi} ${last?.cents.toFixed(1)}¢`)
        if (last?.midi === midi) worst = Math.max(worst, off)
      }
    }
  }
}

// silence and noise name nothing; a note that stops says so; two notes in a row are both heard, and only they
const noise = Float32Array.from({ length: RATE }, () => 0.02 * (Math.random() * 2 - 1))
check(hear([new Float32Array(RATE)]).length === 0, 'silence')
check(hear([noise]).length === 0, 'noise')
check(hear([tone(440, TIMBRES.brass), new Float32Array(RATE / 2)]).at(-1) === null, 'the end of a note')
const two = new Set(hear([tone(233.08, TIMBRES.brass), tone(349.23, TIMBRES.brass)]).map((r) => r?.midi))
check(two.size === 2 && two.has(58) && two.has(65), `B♭3 then F4: heard ${[...two]}`)

// what made the old tuner let go of a note still sounding: each must be followed without a break from its first
// reading to its end, and named right throughout
function voice(seconds: number, pitch: (t: number) => number, levels: number[], level: (t: number) => number, noise = 0.002) {
  const out = new Float32Array(RATE * seconds)
  const phase = levels.map(() => 0)
  const scale = 0.2 / levels.reduce((a, b) => a + b, 0)
  for (let i = 0; i < out.length; i++) {
    const hz = 440 * 2 ** ((pitch(i / RATE) - 69) / 12)
    let s = 0
    for (let k = 0; k < levels.length; k++) {
      if (hz * (k + 1) >= RATE / 2) continue
      phase[k] += (2 * Math.PI * hz * (k + 1)) / RATE
      s += levels[k] * Math.sin(phase[k] + k)
    }
    out[i] = scale * s * level(i / RATE) + noise * (Math.random() * 2 - 1)
  }
  return out
}
/** `pitch` is the fractional MIDI number sounding at a time; the note named must be the nearest, or within a semitone
 * while it slides (the name changes only once the pitch is clearly nearer the next). */
function follows(what: string, samples: Float32Array, pitch: (t: number) => number, sliding = false) {
  const tuner = new Tuner(RATE)
  let at = 0
  let first = -1
  let lastAt = 0
  let gap = 0
  let wrong = 0
  tuner.onReading = (r) => {
    const t = at / RATE
    if (r === null) return void (lastAt = Infinity)
    if (first < 0) first = t
    else gap = Math.max(gap, t - lastAt)
    lastAt = t
    // a reading is the pitch of about 0.1 s ago (half the window, half the frames behind it)
    if (sliding ? Math.abs(r.midi - pitch(Math.max(0, t - 0.1))) > 1 : r.midi !== Math.round(pitch(t))) wrong++
  }
  for (; at < samples.length; at += 512) tuner.push(samples.subarray(at, at + 512))
  const end = samples.length / RATE
  check(first >= 0 && first < 0.3 && gap < 0.1 && lastAt > end - 0.1 && !wrong, `${what}: first ${first.toFixed(2)}s, longest gap ${gap.toFixed(2)}s, last ${lastAt.toFixed(2)}s, ${wrong} named wrong`)
}
const bowed = [1, 0.7, 0.5, 0.45, 0.3, 0.25, 0.2, 0.15, 0.1]
const breathy = [1, 0.3, 0.1]
follows('a quiet note', voice(3, () => 60, TIMBRES.brass, () => 0.03, 0.0003), () => 60)
follows('a note half a semitone off', voice(3, () => 57.49, bowed, () => 1), () => 57)
follows('a breathy note', voice(3, () => 72.3, breathy, () => 1, 0.04), () => 72)
follows('bow changes', voice(4, () => 45.3, bowed, (t) => (t % 0.8 < 0.06 ? 0.05 : 1)), () => 45)
follows('a pizzicato dying away', voice(4, () => 45, bowed, (t) => Math.exp(-1.2 * t), 0.0005), () => 45)
const tuneUp = (t: number) => 42.1 + 0.9 * Math.min(1, t / 3)
follows('a string tuned up from 90 cents flat', voice(4, tuneUp, bowed, () => 1), tuneUp, true)
const peg = (t: number) => 50 + 4 * t
follows('a fast turn of a peg', voice(2, peg, bowed, () => 1), peg, true)
follows('vibrato', voice(3, (t) => 64 + 0.3 * Math.sin(2 * Math.PI * 6 * t), bowed, () => 1), () => 64)

// the metronome clicking in the same room, as loud as the playing
function clicking(samples: Float32Array, every = 0.5) {
  const out = Float32Array.from(samples)
  for (let beat = 0; beat * every * RATE < out.length; beat++) {
    const at = Math.round(beat * every * RATE)
    const click = clickSamples(RATE, beat % 4 === 0)
    for (let i = 0; i < click.length && at + i < out.length; i++) out[at + i] += 0.2 * click[i]
  }
  return out
}
check(hear([clicking(new Float32Array(RATE * 4))]).length === 0, 'clicks alone')
follows('a note through the clicks', clicking(voice(4, () => 58.1, TIMBRES.brass, () => 1)), () => 58)
follows('a soft note through the clicks', clicking(voice(4, () => 58.1, TIMBRES.brass, () => 0.3)), () => 58)

// as the player reads it: a concert B♭3 is a B♭ trumpet's written C4
const reads = (id: string, midi: number) => {
  const n = noteName(midi + instrumentById(id).semitones)
  return n.name + n.octave
}
for (const [id, midi, want] of [
  ['concert', 58, 'B♭3'], ['trumpet-bb', 58, 'C4'], ['horn', 53, 'C4'], ['alto-sax', 51, 'C4'],
  ['baritone-sax', 39, 'C4'], ['bass-clarinet', 46, 'C4'], ['clarinet-a', 57, 'C4'], ['double-bass', 28, 'E2'],
  ['piccolo-trumpet-bb', 70, 'C4'], ['trumpet-eb', 63, 'C4'], ['double-bass-solo', 30, 'E2'],
] as const) check(reads(id, midi) === want, `${id} ${midi}: reads ${reads(id, midi)}, wanted ${want}`)

console.log(failures ? `${failures} failed` : `tuner: all right, worst ${worst.toFixed(2)}¢ off`)
process.exit(failures ? 1 : 0)
