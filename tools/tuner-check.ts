/**
 * The tuner without an instrument: synthetic tones a known distance from true, through src/tuner.
 *
 *   pnpm tuner:check
 *
 * Exits non-zero when a note is named wrong or its cents are off by more than 2.
 */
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

// as the player reads it: a concert B♭3 is a B♭ trumpet's written C4
const reads = (id: string, midi: number) => {
  const n = noteName(midi + instrumentById(id).semitones)
  return n.name + n.octave
}
for (const [id, midi, want] of [
  ['concert', 58, 'B♭3'], ['trumpet-bb', 58, 'C4'], ['horn', 53, 'C4'], ['alto-sax', 51, 'C4'],
  ['baritone-sax', 39, 'C4'], ['bass-clarinet', 46, 'C4'], ['clarinet-a', 57, 'C4'], ['double-bass', 28, 'E2'],
  ['piccolo-trumpet-bb', 70, 'C4'], ['trumpet-eb', 63, 'C4'],
] as const) check(reads(id, midi) === want, `${id} ${midi}: reads ${reads(id, midi)}, wanted ${want}`)

console.log(failures ? `${failures} failed` : `tuner: all right, worst ${worst.toFixed(2)}¢ off`)
process.exit(failures ? 1 : 0)
