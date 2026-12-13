/**
 * What the metronome needs to know about each bar of the music on the stand: its time signature as beats, how long it
 * really is (a pickup is shorter than its time signature), and the tempo marked in it, carried on from the last mark.
 *
 * Read from the MusicXML of the part shown, first part only, in page order: bar `n` here is the bar the timeline
 * numbers `n + 1` (`ScoreEvent.bar`, every bar counted from 1). Repeats aren't played out, as on the page. A multi-bar
 * rest is one bar, as Verovio makes it: the metronome counts its bars through, each first beat accented.
 */
import { DEFAULT_METER, meterOf, type Meter } from './metronome'

export interface BarInfo {
  meter: Meter
  /** The time signature as written: "3/4", "6/8". */
  signature: string
  /** How long it really is, in quarters: the meter's length, or less in a pickup or the bar that completes it. */
  quarters: number
  /** Where in its meter the bar's music starts, in quarters: a pickup of 1½ beats in 4/4 starts at 2½, else 0. */
  offset: number
  /** The meter's beats that fall in the bar: the first (from 0; a pickup's is a late one, so it isn't accented)… */
  firstBeat: number
  /** …and how many (in a multi-bar rest, the beats of all its bars). */
  beats: number
  /** Quarter notes a minute marked here or before (♩ = 72, ♩. = 60 as 90), or null if nothing is marked yet. */
  qpm: number | null
  /** Where a tempo mark is in this very bar. */
  marked: boolean
  /** Its time signature changes here (or it is the first bar). */
  meterChanged: boolean
}

const UNITS: Record<string, number> = { breve: 8, whole: 4, half: 2, quarter: 1, eighth: 0.5, '16th': 0.25, '32nd': 0.125 }

const kids = (el: Element, name: string) => Array.from(el.children).filter((c) => c.localName === name)
const kid = (el: Element, name: string) => kids(el, name)[0] as Element | undefined
const num = (el: Element | undefined) => Number(el?.textContent?.trim())

export function readBars(xml: string): BarInfo[] {
  const doc = new DOMParser().parseFromString(xml, 'application/xml')
  const part = doc.getElementsByTagName('part')[0]
  if (!part) return []
  const bars: BarInfo[] = []
  let divisions = 1
  let meter = DEFAULT_METER
  let signature = '4/4'
  let qpm: number | null = null
  const measures = kids(part, 'measure')
  /** Bars still to fold into a multi-bar rest, and the bar they fold into. */
  let folding = 0
  let into: BarInfo | null = null
  measures.forEach((measure, i) => {
    let multiRest = 0
    let meterChanged = i === 0
    let markedQpm: number | null = null
    let soundQpm: number | null = null
    let pos = 0
    let end = 0
    for (const child of Array.from(measure.children)) {
      switch (child.localName) {
        case 'attributes': {
          const style = kid(child, 'measure-style')
          multiRest = num(style && kid(style, 'multiple-rest')) || multiRest
          const d = num(kid(child, 'divisions'))
          if (d > 0) divisions = d
          const time = kid(child, 'time')
          const beats = num(time && kid(time, 'beats'))
          const type = num(time && kid(time, 'beat-type'))
          if (beats > 0 && type > 0) {
            const next = meterOf(beats, type)
            if (next.beats !== meter.beats || next.beatQuarters !== meter.beatQuarters) meterChanged = true
            meter = next
            signature = `${beats}/${type}`
          }
          break
        }
        case 'note': {
          if (kid(child, 'chord') || kid(child, 'grace')) break
          pos += num(kid(child, 'duration')) || 0
          end = Math.max(end, pos)
          break
        }
        case 'backup':
          pos -= num(kid(child, 'duration')) || 0
          break
        case 'forward':
          pos += num(kid(child, 'duration')) || 0
          end = Math.max(end, pos)
          break
        case 'direction': {
          for (const mark of Array.from(child.getElementsByTagName('metronome'))) {
            const unit = UNITS[mark.getElementsByTagName('beat-unit')[0]?.textContent?.trim() ?? '']
            const dots = mark.getElementsByTagName('beat-unit-dot').length
            const perMinute = num(mark.getElementsByTagName('per-minute')[0])
            if (unit && perMinute > 0 && markedQpm === null) markedQpm = perMinute * unit * (dots ? 2 - 0.5 ** dots : 1)
          }
          const sound = kid(child, 'sound')
          const t = Number(sound?.getAttribute('tempo'))
          if (t > 0 && soundQpm === null) soundQpm = t
          break
        }
        case 'sound': {
          const t = Number(child.getAttribute('tempo'))
          if (t > 0 && soundQpm === null) soundQpm = t
          break
        }
      }
    }
    const here = markedQpm ?? soundQpm
    if (here !== null) qpm = here
    const full = meter.beats * meter.beatQuarters
    const quarters = end / divisions
    // a bar noticeably short of its time signature: a pickup, or the bar that completes one (or a cadenza that is
    // longer, which keeps its own count)
    const length = quarters > 1e-6 ? quarters : full
    // a short first bar (or one marked as not counted) ends the bar it belongs to; a short one elsewhere begins it
    const pickup = length < full - 1e-6 && (i === 0 || measure.getAttribute('implicit') === 'yes')
    const offset = pickup ? full - length : 0
    const q = meter.beatQuarters
    const firstBeat = Math.ceil(offset / q - 1e-6)
    // (none, in a pickup shorter than a beat: an eighth before a 6/8 bar comes in the count-in's last beat)
    const beats = Math.max(pickup ? 0 : 1, Math.ceil((offset + length) / q - 1e-6) - firstBeat)
    if (folding > 0 && into) {
      into.quarters += length
      into.beats += beats
      folding--
      return
    }
    const bar: BarInfo = { meter, signature, quarters: length, offset, firstBeat, beats, qpm, marked: here !== null, meterChanged }
    bars.push(bar)
    if (multiRest > 1) {
      folding = multiRest - 1
      into = bar
    }
  })
  // bars before the first mark play at it
  const first = bars.find((b) => b.qpm !== null)?.qpm ?? null
  for (const b of bars) {
    if (b.qpm !== null) break
    b.qpm = first
  }
  return bars
}
