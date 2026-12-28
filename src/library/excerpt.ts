/**
 * One study out of a book of studies, or a few bars of it: the MusicXML cut down to those bars, so the stand, the
 * timeline, the metronome and the review all see only them. Sections are counted as Segno lays them out: a new one
 * starts where the bar numbers start again (`section-breaks.ts`).
 *
 * What was in force before the first bar kept (divisions, key, time signature, clef, transposition, staves) is
 * carried into it, so the excerpt reads the same as it did in place. So is its section's tempo mark.
 */

export interface Excerpt {
  /** The section, from 1. */
  section?: number
  /** Bars as numbered in the score (within the section, if one is given), first and last. */
  bars?: [number, number]
}

const MEASURE = /<measure\b[^>]*>[\s\S]*?<\/measure>/g
const numberOf = (measure: string) => Number(/\bnumber="(-?\d+)/.exec(measure)?.[1] ?? NaN)

/** Each section's bars, by index into the part's measures, for the first part of the score. */
export function sectionsOf(musicxml: string): { first: number; last: number; firstBar: number; lastBar: number; label: string }[] {
  const part = /<part(?:\s[^>]*)?>[\s\S]*?<\/part>/.exec(musicxml)?.[0] ?? ''
  const measures = part.match(MEASURE) ?? []
  const out: { first: number; last: number; firstBar: number; lastBar: number; label: string }[] = []
  let previous: number | null = null
  measures.forEach((m, i) => {
    const n = numberOf(m)
    if (!out.length || (previous !== null && Number.isFinite(n) && n <= previous)) {
      const words = [...m.matchAll(/<words\b[^>]*>([^<]*)<\/words>/g)].map((w) => w[1].trim()).filter(Boolean)
      out.push({ first: i, last: i, firstBar: n, lastBar: n, label: words.slice(0, 2).join(' · ') })
    }
    const s = out[out.length - 1]
    s.last = i
    if (Number.isFinite(n)) s.lastBar = n
    if (Number.isFinite(n)) previous = n
  })
  return out
}

/** Say what an excerpt is, for the status line and the step card: "Study 7", "bars 5–8". */
export function describeExcerpt(e: Excerpt | null | undefined, sections = 0): string {
  if (!e) return ''
  const parts: string[] = []
  if (e.section && sections > 1) parts.push(`No. ${e.section}`)
  if (e.bars) parts.push(`bars ${e.bars[0]}–${e.bars[1]}`)
  return parts.join(', ')
}

/** The score cut down to the excerpt, in every part. Throws if the section or bars aren't there. */
export function excerpt(musicxml: string, e: Excerpt): string {
  const sections = sectionsOf(musicxml)
  let first = 0
  let last = Number.POSITIVE_INFINITY
  if (e.section) {
    const s = sections[e.section - 1]
    if (!s) throw new Error(`This score has ${sections.length} section${sections.length === 1 ? '' : 's'}, not ${e.section}`)
    first = s.first
    last = s.last
  }
  let found = false
  const out = musicxml.replace(/(<part(?:\s[^>]*)?>)([\s\S]*?)(<\/part>)/g, (_all, open: string, body: string, close: string) => {
    const measures = body.match(MEASURE) ?? []
    let from = first
    let to = Math.min(last, measures.length - 1)
    if (e.bars) {
      const [a, b] = e.bars
      const inRange = measures.map((m, i) => ({ n: numberOf(m), i })).filter(({ i }) => i >= from && i <= to)
      const start = inRange.find(({ n }) => n === a)
      const end = [...inRange].reverse().find(({ n }) => n === b)
      if (!start || !end || end.i < start.i) return open + body + close
      from = start.i
      to = end.i
    }
    if (from > to || !measures[from]) return open + body + close
    found = true
    const carried = attributesBefore(measures.slice(0, from + 1))
    const kept = measures.slice(from, to + 1)
    kept[0] = withAttributes(kept[0].replace(/<print\b[^>]*\/>/g, '').replace(/<print\b[^>]*>[\s\S]*?<\/print>/g, ''), carried)
    // (a section that prints no tempo doesn't take the one before's)
    const section = sections.filter((s) => s.first <= from).pop()?.first ?? 0
    kept[0] = withTempo(kept[0], measures.slice(section, from))
    // the last bar ends the piece
    const end = kept.length - 1
    if (!/<barline\b[^>]*location="right"/.test(kept[end])) {
      kept[end] = kept[end].replace(/<\/measure>$/, '<barline location="right"><bar-style>light-heavy</bar-style></barline></measure>')
    }
    return `${open}\n${kept.join('\n')}\n${close}`
  })
  if (!found) throw new Error(e.bars ? `Bars ${e.bars[0]}–${e.bars[1]} aren't in this score` : 'Nothing to show')
  return out
}

const CARRIED = ['divisions', 'key', 'time', 'staves', 'clef', 'transpose'] as const

/** The latest of each attribute set in these bars (the last is the excerpt's first). */
function attributesBefore(measures: string[]): Map<string, string> {
  const latest = new Map<string, string>()
  for (const m of measures) {
    for (const attrs of m.match(/<attributes>[\s\S]*?<\/attributes>/g) ?? []) {
      for (const name of CARRIED) {
        const all = attrs.match(new RegExp(`<${name}\\b[^>]*(?:/>|>[\\s\\S]*?</${name}>)`, 'g'))
        // several clefs (one per staff) replace each other by number; keep them together
        if (all) latest.set(name, all.join(''))
      }
    }
  }
  return latest
}

/** Print the last tempo marked in the bars `before` at the head of a bar that doesn't start with one of its own. */
function withTempo(measure: string, before: string[]): string {
  const TEMPO = /<metronome\b|<sound\b[^>]*\btempo=/
  const head = measure.slice(0, measure.search(/<note\b/) >>> 0)
  if (TEMPO.test(head)) return measure
  const marks = before.flatMap((m) => m.match(/<direction\b[^>]*>[\s\S]*?<\/direction>|<sound\b[^>]*\btempo=[^>]*\/>/g) ?? []).filter((d) => TEMPO.test(d))
  const last = marks.pop()
  if (!last) return measure
  const metronome = /<metronome\b[^>]*>[\s\S]*?<\/metronome>/.exec(last)?.[0]
  const tempo = /<sound\b[^>]*\btempo="([^"]*)"/.exec(last)?.[1]
  const sound = tempo ? `<sound tempo="${tempo}"/>` : ''
  const mark = metronome ? `<direction placement="above"><direction-type>${metronome}</direction-type>${sound}</direction>` : sound
  const at = head.lastIndexOf('</attributes>')
  if (at >= 0) return measure.slice(0, at + 13) + mark + measure.slice(at + 13)
  return measure.replace(/(<measure\b[^>]*>)/, `$1${mark}`)
}

/** Put the carried attributes into the bar's first <attributes>, where the bar doesn't set them itself. */
function withAttributes(measure: string, carried: Map<string, string>): string {
  const own = /<attributes>([\s\S]*?)<\/attributes>/.exec(measure)
  const has = (name: string) => !!own && new RegExp(`<${name}\\b`).test(own[1])
  const add = CARRIED.filter((n) => carried.has(n) && !has(n)).map((n) => carried.get(n)!)
  if (!add.length) return measure
  if (own) {
    // MusicXML wants them in order: divisions, key, time, staves, …, clef, …, transpose
    const items = new Map<string, string>()
    for (const n of CARRIED) {
      const mine = own[1].match(new RegExp(`<${n}\\b[^>]*(?:/>|>[\\s\\S]*?</${n}>)`, 'g'))
      if (mine) items.set(n, mine.join(''))
      else if (carried.has(n)) items.set(n, carried.get(n)!)
    }
    const rest = own[1].replace(new RegExp(`<(${CARRIED.join('|')})\\b[^>]*(?:/>|>[\\s\\S]*?</\\1>)`, 'g'), '')
    const order = ['divisions', 'key', 'time', 'staves', 'clef', 'transpose']
    const body = order.map((n) => items.get(n) ?? '').join('') + rest
    return measure.replace(own[0], `<attributes>${body}</attributes>`)
  }
  return measure.replace(/(<measure\b[^>]*>)/, `$1<attributes>${add.join('')}</attributes>`)
}
