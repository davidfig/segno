/**
 * MusicXML from the bars read: one part, with the first page's text as positioned <credit>s (credits.ts places them
 * as on the PDF page) and its titles and creators in <work> and <identification>.
 */
import { Frac, frac } from './fraction'
import type { Clef, Measure, PageMark } from './read'
import { round1 } from './round'

export interface Header {
  marks: PageMark[]
  /** Page size in points. */
  width: number
  height: number
  /** The page's ordinary staff space in points (a solo part is often drawn smaller), which sets the text's scale. */
  staffSpace: number
}

const esc = (text: string) => text.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
const PREFIX = ['edited by ', 'ed. ', 'ed ', 'arranged by ', 'arr. ', 'arr ', 'transcribed by ']
const ROMAN = ['I', 'II', 'III', 'IV', 'V', 'VI', 'VII', 'VIII', 'IX', 'X']
/** A tenths value as the prototype prints it ("220.0"). */
const fmt = (v: number) => {
  const s = String(v)
  return /[.e]/.test(s) ? s : `${s}.0`
}

/**
 * <work>, <identification>, <defaults> and one <credit> per page mark, positioned as on the PDF page. MusicXML
 * measures credits in tenths (40 per staff space) up from the bottom-left of the page. The bottom margin is set so
 * that marks below the music count as the footer.
 */
function headerXml(h: Header | null): string {
  if (!h) return ''
  const { marks, width: w, height: ht, staffSpace } = h
  const tenths = (pt: number) => round1((pt / staffSpace) * 40)
  const first = (kind: PageMark['type']) => marks.find((m) => m.type === kind)
  const out: string[] = []
  const title = first('title')
  if (title) out.push(`<work><work-title>${esc(title.text)}</work-title></work>`)
  const number = marks.find((m) => m.type === 'subtitle' && ROMAN.includes(m.text.replace(/^\.+|\.+$/g, '').toUpperCase()))
  if (number) out.push(`<movement-number>${esc(number.text)}</movement-number>`)
  const ident: string[] = []
  const composer = first('composer')
  const editor = first('arranger')
  const rights = first('rights')
  if (composer) ident.push(`<creator type="composer">${esc(composer.text)}</creator>`)
  if (editor) {
    let name = editor.text
    const p = PREFIX.find((p) => name.toLowerCase().startsWith(p))
    if (p) name = name.slice(p.length)
    const kind = editor.text.toLowerCase().startsWith('arr') ? 'arranger' : 'editor'
    ident.push(`<creator type="${kind}">${esc(name.trim())}</creator>`)
  }
  if (rights) ident.push(`<rights>${esc(rights.text)}</rights>`)
  if (ident.length) out.push(`<identification>${ident.join('')}</identification>`)
  const feet = marks.filter((m) => m.foot)
  const musicBottom = feet.length ? Math.min(...feet.map((m) => m.y - m.size)) : ht - 36
  const margin = tenths(ht - musicBottom) / 2 + 1
  out.push(
    `<defaults><scaling><millimeters>${((staffSpace * 25.4) / 72).toFixed(4)}</millimeters><tenths>40</tenths></scaling>` +
      `<page-layout><page-height>${fmt(tenths(ht))}</page-height><page-width>${fmt(tenths(w))}</page-width>` +
      `<page-margins type="both"><left-margin>${fmt(tenths(36))}</left-margin><right-margin>${fmt(tenths(36))}</right-margin>` +
      `<top-margin>${fmt(tenths(36))}</top-margin><bottom-margin>${margin.toFixed(1)}</bottom-margin></page-margins>` +
      '</page-layout></defaults>',
  )
  for (const m of marks) {
    const x = m.justify === 'left' ? m.x0 : m.justify === 'right' ? m.x1 : (m.x0 + m.x1) / 2
    const style = (m.font.includes('Bold') ? ' font-weight="bold"' : '') + (m.font.includes('Italic') ? ' font-style="italic"' : '')
    const kind = m.type ? `<credit-type>${m.type}</credit-type>` : ''
    out.push(
      `<credit page="1">${kind}<credit-words default-x="${fmt(tenths(x))}" default-y="${fmt(tenths(ht - m.y))}" ` +
        `justify="${m.justify}" valign="baseline" font-size="${+m.size.toPrecision(6)}"${style}>${esc(m.text)}</credit-words></credit>`,
    )
  }
  return out.join('\n') + '\n'
}

const DUR_TYPE = new Map<string, [string, number]>([
  ['1/1', ['whole', 0]], ['1/2', ['half', 0]], ['1/4', ['quarter', 0]], ['1/8', ['eighth', 0]], ['1/16', ['16th', 0]],
  ['1/32', ['32nd', 0]], ['3/2', ['whole', 1]], ['3/4', ['half', 1]], ['3/8', ['quarter', 1]], ['3/16', ['eighth', 1]],
  ['3/32', ['16th', 1]],
])

const gcdOf = (a: number, b: number): number => (b ? gcdOf(b, a % b) : a)
/** Divisions per quarter that every duration in the part is a whole number of: 24, or more for quintuplets and such. */
function divisionsFor(measures: Measure[]) {
  let div = 24
  for (const m of measures) for (const e of m.events) {
    const q = e.dur.mul(frac(4)) // in quarters
    div = (div * q.d) / gcdOf(div, q.d)
  }
  return div
}
const clefXml = ([sign, line]: Clef) => `<clef><sign>${sign}</sign><line>${line}</line></clef>`
const sameClef = (a: Clef | null, b: Clef | null) => a?.[0] === b?.[0] && a?.[1] === b?.[1]

/** A score with each part's bars; the header (page text) once, from page 1. */
export function toMusicXml(parts: { name: string; measures: Measure[] }[], header: Header | null): string {
  // a part on its own names its instrument at the top of the page, not in front of the first staff
  const shown = parts.length > 1 ? '' : ' print-object="no"'
  const list = parts.map((p, i) => `<score-part id="P${i + 1}"><part-name${shown}>${esc(p.name)}</part-name></score-part>`).join('')
  const lines = [
    '<?xml version="1.0" encoding="UTF-8"?>',
    '<!DOCTYPE score-partwise PUBLIC "-//Recordare//DTD MusicXML 4.0 Partwise//EN" "http://www.musicxml.org/dtds/partwise.dtd">',
    `<score-partwise version="4.0">${headerXml(header)}<part-list>${list}</part-list>`,
  ]
  parts.forEach((p, i) => {
    lines.push(`<part id="P${i + 1}">`)
    partXml(p.measures, lines)
    lines.push('</part>')
  })
  lines.push('</score-partwise>')
  return lines.join('\n')
}

/**
 * Each bar's number as printed: a pickup is 0, and the second half of a bar split by a repeat shares the first
 * half's number.
 */
export function barNumbers(measures: Measure[]): string[] {
  let n = measures[0]?.implicit ? -1 : 0
  return measures.map((m, k) => String(!m.implicit || k === 0 ? ++n : n))
}

function partXml(measures: Measure[], lines: string[]) {
  const div = divisionsFor(measures)
  const duration = (d: Frac) => Math.trunc(d.mul(frac(4 * div)).valueOf())
  type Timed = { dur: Frac; tuplet?: { actual: number; normal: number } }
  const unTuplet = (e: Timed) => (e.tuplet ? e.dur.mul(frac(e.tuplet.actual, e.tuplet.normal)) : e.dur)
  const tupletXml = (e: Measure['events'][number]) => {
    if (!e.tuplet) return { tm: '', notations: '' }
    const tm = `<time-modification><actual-notes>${e.tuplet.actual}</actual-notes><normal-notes>${e.tuplet.normal}</normal-notes></time-modification>`
    let notations = ''
    if (e.tupletStart) notations += `<tuplet type="start"${e.tuplet.shown ? '' : ' show-number="none"'}/>`
    if (e.tupletStop) notations += '<tuplet type="stop"/>'
    return { tm, notations }
  }
  const numbers = barNumbers(measures)
  measures.forEach((m, k) => {
    const i = k + 1
    const prev = k ? measures[k - 1] : null
    lines.push(`<measure number="${numbers[k]}"${m.implicit ? ' implicit="yes"' : ''}>`)
    const attrs: string[] = []
    if (i === 1) attrs.push(`<divisions>${div}</divisions>`)
    if (!prev || m.fifths !== prev.fifths) attrs.push(`<key><fifths>${m.fifths}</fifths></key>`)
    if (!prev || m.time[0] !== prev.time[0] || m.time[1] !== prev.time[1])
      attrs.push(`<time><beats>${m.time[0]}</beats><beat-type>${m.time[1]}</beat-type></time>`)
    const clefs = m.attrs.filter((a): a is ['clef', Clef, number] => a[0] === 'clef')
    const firstX = m.events.length ? m.events[0].x : 1e9
    const lead = clefs.filter((c) => c[2] < firstX)
    let mid = clefs.filter((c) => c[2] >= firstX)
    if (!prev || lead.length) {
      const c = lead.length ? lead[lead.length - 1][1] : m.endClef
      if (c && (!prev || !sameClef(c, prev.endClef))) attrs.push(clefXml(c))
    }
    if (m.multiRest) attrs.push(`<measure-style><multiple-rest>${m.multiRest}</multiple-rest></measure-style>`)
    if (attrs.length) lines.push(`<attributes>${attrs.join('')}</attributes>`)
    // beam groups: notes that hang from the same primary beam
    const groups = new Map<string, Extract<Measure['events'][number], { kind: 'note' }>[]>()
    for (const e of m.events) {
      if (e.kind !== 'note' || !e.beam || e.chord || e.grace) continue
      if (!groups.has(e.beam)) groups.set(e.beam, [])
      groups.get(e.beam)!.push(e)
    }
    const short = (e: Timed) => unTuplet(e).cmp(frac(1, 16)) <= 0
    for (const g of groups.values()) {
      if (g.length < 2) continue
      g.forEach((e, j) => {
        e.beam1 = j === 0 ? 'begin' : j === g.length - 1 ? 'end' : 'continue'
        if (short(e)) {
          const before = j > 0 && short(g[j - 1])
          const after = j < g.length - 1 && short(g[j + 1])
          e.beam2 = before && after ? 'continue' : before ? 'end' : after ? 'begin' : j > 0 ? 'backward hook' : 'forward hook'
        }
      })
    }
    for (const e of m.events) {
      for (const c of [...mid]) {
        if (c[2] < e.x) {
          lines.push(`<attributes>${clefXml(c[1])}</attributes>`)
          mid = mid.filter((x) => x !== c)
        }
      }
      const d = e.dur
      if (e.kind === 'rest') {
        const isMeasure = d.eq(m.expect) && m.events.length === 1
        const [type, dots] = DUR_TYPE.get(unTuplet(e).key) ?? ['whole', 0]
        const { tm, notations } = tupletXml(e)
        lines.push(`<note><rest${isMeasure ? ' measure="yes"' : ''}/><duration>${duration(d)}</duration>` +
          (isMeasure ? '' : `<type>${type}</type>` + '<dot/>'.repeat(dots)) + tm +
          (notations ? `<notations>${notations}</notations>` : '') + '</note>')
        continue
      }
      const [type, dots] = DUR_TYPE.get(unTuplet(e).key) ?? ['quarter', 0]
      const alter = e.alter ? `<alter>${e.alter}</alter>` : ''
      let tie = ''
      let notations = ''
      if (e.tieStop) (tie += '<tie type="stop"/>'), (notations += '<tied type="stop"/>')
      if (e.tieStart) (tie += '<tie type="start"/>'), (notations += '<tied type="start"/>')
      const tup = tupletXml(e)
      notations += tup.notations
      const tm = tup.tm
      const body = (e.grace ? '<grace/>' : '') + (e.chord ? '<chord/>' : '') +
        `<pitch><step>${e.step}</step>${alter}<octave>${e.octave}</octave></pitch>` +
        (e.grace ? '' : `<duration>${duration(d)}</duration>`) +
        tie + `<type>${type}</type>` + '<dot/>'.repeat(dots) + tm +
        (e.beam1 ? `<beam number="1">${e.beam1}</beam>` : '') +
        (e.beam2 ? `<beam number="2">${e.beam2}</beam>` : '') +
        (notations ? `<notations>${notations}</notations>` : '')
      lines.push(`<note>${body}</note>`)
    }
    for (const c of mid) lines.push(`<attributes>${clefXml(c[1])}</attributes>`) // clef changes after the bar's last note
    lines.push('</measure>')
  })
}
