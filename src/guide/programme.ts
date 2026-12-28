/**
 * A practice programme: what each day's blocks hold, worked out from the week the player is in and what the log says
 * has been played. The first is the trumpet comeback routine (David's vault: "Trumpet Comeback - Daily Routine and
 * Leveled Pieces"). DOM-free.
 *
 * Steps point at scores by `score`: a public-library version id ('v-…'), or words from a title in My library (the
 * personal *Comeback Warm-up* and Clarke *Elementary Studies* live there, not in the public library).
 */

export interface Target {
  /** A public-library version id ('v-…') or words from a My library title. */
  score: string
  section?: number
  bars?: [number, number]
}

export type StepMode = 'play' | 'timer' | 'free'

export interface Step {
  /** Stable within a block, so the log can say which steps are done today. */
  id: string
  title: string
  /** What to do, in a line or two: shown on the step card. */
  how: string
  mode: StepMode
  target?: Target
  /** ♩ per minute, for music that prints no tempo; otherwise the printed one is used. */
  tempo?: number
  /** For a timer step, and as the step's rough length. */
  minutes?: number
}

export type BlockId = 'A' | 'B' | 'C'

export interface Block {
  id: BlockId
  title: string
  minutes: number
  steps: Step[]
}

export interface DayContext {
  /** Week of the programme, from 1 (the first week with any practice). */
  week: number
  /** This practice day, from 1 (days with any step logged before today, plus one). */
  day: number
  /** Version ids and titles already played (any day), for picking an unseen piece. */
  played: Set<string>
}

export interface Programme {
  id: string
  title: string
  blocks(ctx: DayContext): Block[]
}

// --- the trumpet comeback

const WARMUP = 'Comeback Warm-up'
const CLARKE = 'Clarke - Elementary Studies'
const V = {
  longTones: 'v-9jwrs7',
  lipSlurs: 'v-ewnp32',
  scales: 'v-e5qaes',
  tonguing: 'v-gtmrkd',
  arban: 'v-5qfpwc',
  rhythm: ['v-yvyhd1', 'v-drmcta', 'v-59gr57', 'v-m8yfs4', 'v-0df3yt'],
  odeToJoy: 'v-g9razc',
  bist: 'v-p99qwf',
  aveMaria: 'v-ddkvjk',
}
/** Sight-reading tunes, easiest first. (Ode to Joy is Block C's piece, so it isn't new.) */
const TUNES: [string, string][] = [
  ['v-0n7mpw', 'Twinkle, Twinkle, Little Star'],
  ['v-gdqa9y', 'Yankee Doodle'],
  ['v-f7spzw', 'Frère Jacques'],
  ['v-51dpyt', 'Jingle Bells'],
  ['v-rdfnwq', 'Minuet in G'],
]
/** Arban First Studies by week, from the routine's ten-week outline. */
const ARBAN: number[][] = [[1, 2], [3, 2], [4, 5, 6], [7, 8, 9, 10], [11, 12, 13, 14, 15], [16, 17, 18, 19, 20], [21, 22, 23, 24, 25, 26, 27], [28, 29, 30, 31, 32], [33, 34, 35, 36, 37, 38, 39, 40], [41, 42, 43, 44, 45]]
/** Clarke Elementary Studies by week (none after week 3). */
const CLARKE_WEEKS: number[][] = [[1, 2, 3, 4, 5, 6, 7, 8], [9, 10, 11, 12, 13, 14, 15], [16, 17, 18, 19, 20]]
/** Rhythm Reading: which drill and lines each week. */
const RHYTHM: { v: number; lines: number[] }[] = [
  { v: 0, lines: [1, 2, 3, 4, 5] },
  { v: 0, lines: [6, 7, 8, 9, 10] },
  { v: 1, lines: [1, 2, 3, 4, 5, 6, 7, 8] },
  { v: 1, lines: [1, 2, 3, 4, 5, 6, 7, 8] },
  { v: 2, lines: [1, 2, 3, 4, 5, 6, 7, 8] },
  { v: 2, lines: [1, 2, 3, 4, 5, 6, 7, 8] },
  { v: 2, lines: [1, 2, 3, 4, 5, 6, 7, 8] },
  { v: 3, lines: [1, 2, 3, 4, 5, 6, 7, 8] },
  { v: 3, lines: [1, 2, 3, 4, 5, 6, 7, 8] },
  { v: 4, lines: [1, 2, 3, 4, 5, 6, 7, 8] },
]
const SCALES: { key: string; bars: [number, number] }[] = [
  { key: 'C', bars: [1, 4] },
  { key: 'F', bars: [5, 8] },
  { key: 'G', bars: [9, 12] },
  { key: 'B♭', bars: [13, 16] },
  { key: 'D', bars: [17, 20] },
]

const pick = <T>(list: T[], day: number) => list[(day - 1) % list.length]
const ofWeek = <T>(list: T[], week: number) => list[Math.min(week, list.length) - 1]

export const TRUMPET_COMEBACK: Programme = {
  id: 'trumpet-comeback',
  title: 'Trumpet comeback',
  blocks({ week, day, played }) {
    // flex days alternate with interval days
    const flex = day % 2 === 0
    const level = week <= 2 ? 1 : week <= 4 ? 2 : week <= 7 ? 3 : 4
    const warm = (n: number, title: string, how: string, tempo: number): Step => ({
      id: `warmup-${n}`,
      title: `${n}. ${title}`,
      how,
      mode: 'play',
      target: { score: WARMUP, section: n },
      tempo,
    })

    const a: Step[] = [
      {
        id: 'off-horn',
        title: 'Off the horn',
        how: 'Massage the face, then horse-lip flutters. Four slow breaths: in for 4, out on a hiss for 8.',
        mode: 'timer',
        minutes: 1,
      },
      // one or the other, so the warm-up stays short: the longer one on the days without the Flex
      flex
        ? warm(2, 'Re-centering', "Don't watch the music. Let 1% of one tension go on each note.", 60)
        : warm(1, 'Rest drill', 'Tongue once, slur the rest. Every rest bar: horn off the lips.', 60),
      warm(3, 'Togetherness', 'Lips together, air one way. Soft and smooth.', 60),
    ]
    if (flex) {
      a.push(warm(5, 'Flex', 'Play the note, blow the line on air alone, then with valves, then play it.', 60))
    } else {
      // these two take turns as well (the slurs down to low G: the last line goes under it)
      a.push(
        day % 4 === 3
          ? warm(4, 'Expanding intervals', 'Aim for the middle of each note, a touch low rather than high.', 66)
          : { id: 'lip-slurs', title: 'Lip Slurs', how: 'Two notes at a time, soft, no pushing.', mode: 'play', target: { score: V.lipSlurs, bars: [1, 12] }, tempo: 60 },
      )
    }

    const rhythm = ofWeek(RHYTHM, week)
    const line = pick(rhythm.lines, day)
    const arban = pick(ofWeek(ARBAN, week), day)
    const tune = TUNES.find(([id]) => !played.has(id))
    const b: Step[] = [
      {
        id: 'rhythm',
        title: `Rhythm Reading ${rhythm.v + 1}, line ${line}`,
        how: 'Count it aloud and clap it first, then play it on its one note.',
        mode: 'play',
        target: { score: V.rhythm[rhythm.v], section: line },
        tempo: 60,
      },
    ]
    if (week <= CLARKE_WEEKS.length) {
      const n = pick(ofWeek(CLARKE_WEEKS, week), day)
      b.push({ id: 'clarke', title: `Clarke Elementary No. ${n}`, how: 'Always softly, never harshly. Breathe where it says.', mode: 'play', target: { score: CLARKE, section: n }, tempo: 60 })
    }
    b.push({
      id: 'arban',
      title: `Arban First Studies No. ${arban}`,
      how: 'Count it aloud and clap it first. Then play it at this tempo: steady matters more than right.',
      mode: 'play',
      target: { score: V.arban, section: arban },
      tempo: 60,
    })
    b.push(
      tune
        ? { id: 'sight-read', title: `Sight-read: ${tune[1]}`, how: "Once through without stopping, whatever happens. Keep the beat; skip what you miss.", mode: 'play', target: { score: tune[0] }, tempo: 72 }
        : { id: 'sight-read', title: 'Sight-read', how: "An easy study you haven't played, once through without stopping.", mode: 'free', minutes: 2 },
    )

    const scale = pick(level === 1 ? SCALES.slice(0, 3) : SCALES, day)
    const c: Step[] = [
      { id: 'scale', title: `${scale.key} major scale`, how: 'Slow: once slurred, once tongued.', mode: 'play', target: { score: V.scales, bars: scale.bars }, tempo: 60 },
      flex
        ? warm(6, 'Alternate fingerings', 'Same note, other valves: keep the air moving so the sound doesn’t bump.', 66)
        : { id: 'tonguing', title: 'Tonguing', how: 'Short, light “tu”. Slow.', mode: 'play', target: { score: V.tonguing }, tempo: 60 },
      week >= 7
        ? { id: 'piece', title: 'Ave Maria', how: 'Play it musically: long lines, full breaths.', mode: 'play', target: { score: V.aveMaria }, tempo: 60 }
        : week >= 5
          ? { id: 'piece', title: 'Bist du bei mir', how: 'Play it musically: long lines, full breaths.', mode: 'play', target: { score: V.bist }, tempo: 60 }
          : { id: 'piece', title: 'Ode to Joy', how: 'Play it musically: four-bar phrases, a full breath before each.', mode: 'play', target: { score: V.odeToJoy }, tempo: 72 },
      warm(7, 'Soft attacks', 'Start each note with air and the lightest “too”.', 60),
      warm(8, 'Cool-down', 'Very soft and slow, down to low G and back.', 60),
    ]

    return [
      { id: 'A', title: 'Warm-up', minutes: 8, steps: a },
      { id: 'B', title: 'Rhythm and reading', minutes: 12, steps: b },
      { id: 'C', title: 'Technique, then music', minutes: 10, steps: c },
    ]
  },
}

export const PROGRAMMES: Programme[] = [TRUMPET_COMEBACK]
