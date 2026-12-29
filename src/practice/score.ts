/**
 * The music as a player meets it: a list of onsets in score order, each with the pitches that start there.
 *
 * Read from Verovio's timemap (the same timing its MIDI output uses), so it follows the engraving exactly. Repeats are
 * not played out (Verovio's `expandNever`): each bar is here once, as on the page, and going back is a jump the
 * follower knows. Played out, the second time through has notes that are nowhere on the page, and a book of studies
 * with only backward repeats goes back to its first bar at each one.
 *
 * Everything is read from the timemap and the MEI in one pass. Don't ask the toolkit about each note
 * (`getMIDIValuesForElement`): every call searches the whole score, which takes minutes on a long one.
 *
 * A tied note is one sound: its continuation is folded into the note it is tied from. Notes that start together (a
 * double stop, a chord) are one event.
 *
 * A bar with only x noteheads in it is an air bar: the player blows it (or fingers it) without a sound. It has no
 * events, since there is nothing to hear, but the next event says how long the air goes on (`air`). An x among other
 * notes is a note like them, a muffled one.
 *
 * Pitches are what the instrument sounds, since that's what the microphone hears: a part for a transposing
 * instrument (B♭ trumpet, horn in F, clarinet in A) carries its transposition in Verovio's staffDef (`trans.semi`),
 * and each note is moved by it. `transpose` keeps the offset so a note can be named as the player reads it.
 */

/** A bar of air alone. */
export interface AirBar {
  measureId: string
  /** Counted as events count them. */
  bar: number
  /** Quarters from its start to the event it comes before. */
  before: number
}

export interface ScoreEvent {
  index: number
  /** Verovio ids of the notes that start here (tie continuations left out). */
  ids: string[]
  /** Sounding pitches as MIDI numbers, low to high (written pitch for a part that isn't transposed). */
  midi: number[]
  /** Semitones from written to sounding: -2 for a B♭ trumpet, 0 for most parts. */
  transpose: number
  /** Onset in quarter notes from the start, and length in quarter notes (ties included). */
  q: number
  dur: number
  /** Onset at the score's own tempo, ms. */
  ms: number
  /** Id of the measure the event is in, and its number counting every bar from 1 (as the status line does). */
  measureId: string
  bar: number
  /** The air bars since the event before, in order: blown, not heard. */
  air?: AirBar[]
}

/** The parts of Verovio's toolkit this needs, so it runs in Node too. */
export interface TimelineSource {
  renderToTimemap(options: object): TimemapEntry[]
}

interface TimemapEntry {
  qstamp?: number
  tstamp: number
  on?: string[]
  off?: string[]
  measureOn?: string
  tempo?: number
}

const STEPS: Record<string, number> = { c: 0, d: 2, e: 4, f: 5, g: 7, a: 9, b: 11 }
const ACCIDENTALS: Record<string, number> = { s: 1, f: -1, n: 0, x: 2, ss: 2, ff: -2, xs: 3, sx: 3, ts: 3, tf: -3, nf: -1, ns: 1 }

export function readTimeline(tk: TimelineSource, mei: string): ScoreEvent[] {
  // a tie's end note sounds as part of its start note
  const tiedFrom = new Map<string, string>()
  for (const m of mei.matchAll(/<tie\b[^>]*>/g)) {
    const start = /startid="#([^"]+)"/.exec(m[0])?.[1]
    const end = /endid="#([^"]+)"/.exec(m[0])?.[1]
    if (start && end) tiedFrom.set(end, start)
  }
  const rootOf = (id: string) => {
    let at = id
    for (let guard = 0; tiedFrom.has(at) && guard < 64; guard++) at = tiedFrom.get(at)!
    return at
  }

  // each note's written pitch, and its staff's transposition (the last staffDef for that staff before the note wins)
  const pitchOf = new Map<string, number>()
  let lastNote = ''
  const transposeOf = new Map<string, number>()
  const staffTranspose = new Map<string, number>()
  let staffN = ''
  for (const m of mei.matchAll(/<staffDef\b[^>]*>|<staff\b[^>]*>|<note\b[^>]*>|<accid\b[^>]*>|<\/note>/g)) {
    const tag = m[0]
    if (tag === '</note>') {
      lastNote = ''
      continue
    }
    if (tag.startsWith('<accid')) {
      const pitch = pitchOf.get(lastNote)
      if (pitch !== undefined) pitchOf.set(lastNote, pitch + alteration(tag))
      continue
    }
    const n = /\sn="([^"]+)"/.exec(tag)?.[1]
    if (tag.startsWith('<staffDef')) {
      if (n) staffTranspose.set(n, Number(/trans\.semi="(-?\d+)"/.exec(tag)?.[1] ?? staffTranspose.get(n) ?? 0))
    } else if (tag.startsWith('<staff')) {
      staffN = n ?? staffN
    } else {
      const id = /xml:id="([^"]+)"/.exec(tag)?.[1]
      const semi = staffTranspose.get(staffN) ?? 0
      if (id && semi) transposeOf.set(id, semi)
      const step = STEPS[/\spname="(\w)"/.exec(tag)?.[1] ?? '']
      const oct = /\soct\.ges="(-?\d+)"/.exec(tag)?.[1] ?? /\soct="(-?\d+)"/.exec(tag)?.[1]
      if (id && step !== undefined && oct !== undefined) pitchOf.set(id, (Number(oct) + 1) * 12 + step + alteration(tag))
      lastNote = id && !tag.endsWith('/>') ? id : ''
    }
  }

  const barOf = new Map<string, number>()
  for (const m of mei.matchAll(/<measure\b[^>]*xml:id="([^"]+)"/g)) barOf.set(m[1], barOf.size + 1)

  // bars of x noteheads alone (unless that is all the music there is)
  const airBars = new Set<string>()
  const silent = new Set<string>()
  let sounds = false
  for (const m of mei.matchAll(/<measure\b[^>]*xml:id="([^"]+)"[^>]*>([\s\S]*?)<\/measure>/g)) {
    const notes = m[2].match(/<note\b[^>]*>/g) ?? []
    if (!notes.length) continue
    if (!notes.every((n) => /\shead\.shape="x"/.test(n))) {
      sounds = true
      continue
    }
    airBars.add(m[1])
    for (const n of notes) silent.add(/xml:id="([^"]+)"/.exec(n)?.[1] ?? '')
  }
  if (!sounds) airBars.clear(), silent.clear()
  let air: { measureId: string; q: number }[] = []

  const timemap = tk.renderToTimemap({ includeMeasures: true })
  const events: ScoreEvent[] = []
  const byRoot = new Map<string, ScoreEvent>()
  let measureId = ''
  let tempo = 120
  const quarter = timemap.map((entry) => {
    if (entry.tempo) tempo = entry.tempo
    return entry.qstamp ?? (entry.tstamp / 60000) * tempo
  })
  const endOf = new Map<string, number>()
  timemap.forEach((entry, i) => {
    for (const id of entry.off ?? []) endOf.set(id, quarter[i])
  })
  for (const [i, entry] of timemap.entries()) {
    if (entry.measureOn) measureId = entry.measureOn
    const q = quarter[i]
    if (entry.measureOn && airBars.has(measureId)) air.push({ measureId, q })
    const ids: string[] = []
    const midi: number[] = []
    let dur = 0
    let transpose = 0
    for (const id of entry.on ?? []) {
      if (silent.has(id)) continue
      const pitch = pitchOf.get(id)
      const quarters = Math.max(0, (endOf.get(id) ?? q) - q)
      const root = rootOf(id)
      if (root !== id) {
        // lengthen the event the tie started in
        const from = byRoot.get(root)
        if (from) {
          from.dur = Math.max(from.dur, q - from.q + quarters)
          byRoot.set(id, from)
        }
        // (tied on from a bar of air: it sounds from here)
        if (from || !silent.has(root)) continue
      }
      if (pitch === undefined || pitch <= 0) continue
      ids.push(id)
      transpose = transposeOf.get(id) ?? 0
      midi.push(pitch + transpose)
      dur = Math.max(dur, quarters)
    }
    if (!ids.length) continue
    const event: ScoreEvent = {
      index: events.length,
      ids,
      midi: [...new Set(midi)].sort((a, b) => a - b),
      transpose,
      q,
      dur,
      ms: entry.tstamp,
      measureId,
      bar: barOf.get(measureId) ?? 0,
    }
    if (air.length) event.air = air.map((a) => ({ measureId: a.measureId, bar: barOf.get(a.measureId) ?? 0, before: q - a.q }))
    air = []
    events.push(event)
    for (const id of ids) byRoot.set(id, event)
  }
  return events
}

/** Semitones an MEI tag's accidental moves its note: the sounding one (`accid.ges`) if it says, else the one shown. */
function alteration(tag: string): number {
  const accid = /\saccid\.ges="(\w+)"/.exec(tag)?.[1] ?? /\saccid="(\w+)"/.exec(tag)?.[1]
  return ACCIDENTALS[accid ?? ''] ?? 0
}
