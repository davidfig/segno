/**
 * Reading a PDF exported from notation software into MusicXML: the notes are glyphs in a music font at exact
 * positions and the staff lines, stems and beams are vector paths, so this is exact and needs no recognition model.
 * Scans and LilyPond PDFs aren't read (yet); they get an error that says so.
 *
 * A part (one staff per system) is read whole. A score (staves joined into systems) names its staves at the left;
 * each name on page 1 becomes a part, found on later pages by its abbreviation ("Contrabass" → "Cb."), and all of
 * them go in one MusicXML file. Unnamed staves (a piano accompaniment, usually) are left out.
 */
import type { PDFDocumentProxy } from 'pdfjs-dist'
import { musicFont } from './fonts'
import { barNumbers, toMusicXml, type Header } from './musicxml'
import { readPage, type Ops, type PageContent } from './page'
import { classifyMarks, pageMarks, readMeasures, type Measure } from './read'
import { findStaves, labelledStaves, staffLabels, type Staff } from './staves'

export type { Measure } from './read'

export interface PdfPart {
  name: string
  measures: Measure[]
}

/** Where one bar of the MusicXML came from in the PDF, and what didn't add up in it. */
export interface BarSource {
  /** The bar's number in the MusicXML (as printed). */
  number: string
  page: number
  /** Its staff, barline to barline, in PDF points (y down). */
  box: { x0: number; x1: number; y0: number; y1: number }
  /** Why the bar may be wrong; empty when it adds up. */
  warn: string[]
}

export interface PdfScore {
  musicxml: string
  parts: PdfPart[]
  header: Header | null
  /** Each part's bars (the MusicXML's part P1, P2…), where they came from. */
  bars: BarSource[][]
}

interface Page {
  number: number
  content: PageContent
  staves: Staff[]
}

/**
 * Read the music in a PDF. `labels` picks one part's staves by the names at their left ("*" for every staff); without
 * it, the parts are found as described above.
 */
export async function readNotationPdf(doc: PDFDocumentProxy, OPS: Ops, options: { labels?: string[]; pages?: [number, number] } = {}): Promise<PdfScore> {
  const pages: Page[] = []
  const [from, to] = options.pages ?? [1, doc.numPages]
  for (let n = from; n <= Math.min(to, doc.numPages); n++) {
    const content = await readPage(await doc.getPage(n), OPS)
    pages.push({ number: n, content, staves: findStaves(content) })
  }
  checkReadable(pages)

  const first = pages.find((p) => p.staves.length)
  let header: Header | null = null
  if (first) {
    header = {
      marks: classifyMarks(pageMarks(first.content, first.staves)),
      width: first.content.width,
      height: first.content.height,
      staffSpace: Math.max(...first.staves.map((s) => s.sp)),
    }
  }

  let parts: PdfPart[]
  if (options.labels) {
    const all = options.labels.length === 1 && options.labels[0] === '*'
    const targets = (p: Page) => (all ? p.staves : labelledStaves(p.content, p.staves, options.labels!))
    parts = [{ name: options.labels[0], measures: readMeasures(pages.map((p) => ({ ...p, targets: targets(p) }))) }]
  } else {
    // page 1's first system has the full names; its later systems may already use abbreviations
    const found = first ? [...new Set(staffLabels(first.content, first.staves).values())] : []
    const names = found.filter((n) => partOf(n, found.filter((o) => o !== n)) === null)
    // a part (staves not joined into systems) is read whole, whatever its first staff is called
    if (!names.length || !first!.staves.some((s) => s.joined)) {
      parts = [{ name: names[0] ?? partNameOf(header) ?? 'Part', measures: readMeasures(pages.map((p) => ({ ...p, targets: p.staves }))) }]
    } else {
      parts = names.map((name) => ({
        name,
        measures: readMeasures(pages.map((p) => {
          const labels = staffLabels(p.content, p.staves)
          return { ...p, targets: p.staves.filter((s) => labels.has(s) && partOf(labels.get(s)!, names) === name) }
        })),
      })).filter((p) => p.measures.length)
    }
  }
  if (!parts.some((p) => p.measures.length)) throw new Error('no music found on these pages')
  const bars = parts.map((p) => {
    const numbers = barNumbers(p.measures)
    return p.measures.map((m, k) => ({ number: numbers[k], page: m.page, box: m.box, warn: m.warn }))
  })
  return { musicxml: toMusicXml(parts, header), parts, header, bars }
}

/** A part's name as printed on it: text at the top left, at or above the title ("Violin I", "violin 3"). */
function partNameOf(header: Header | null): string | null {
  const marks = header?.marks ?? []
  const title = marks.find((m) => m.type === 'title')
  const name = marks.find((m) => !m.foot && !m.type && m.justify === 'left' && (!title || m.y <= title.y + title.size))
  return name?.text.trim() || null
}

/** Throws, saying why, when the PDF isn't one this reader can read. */
function checkReadable(pages: Page[]) {
  const fonts = new Set(pages.flatMap((p) => p.content.glyphs.map((g) => g.font)))
  const kinds = new Set([...fonts].map(musicFont))
  if (kinds.has('smufl') || kinds.has('sonata')) {
    if (!pages.some((p) => p.staves.length)) throw new Error('found music symbols but no staff lines')
    return
  }
  if (kinds.has('lily')) throw new Error("it was made with LilyPond, which Segno can't read yet")
  if (!pages.some((p) => p.content.glyphs.length || p.content.drawings.length))
    throw new Error('it looks like a scan (pictures of pages), not a PDF exported from notation software')
  throw new Error('no music font found: a scan, or notation software Segno doesn\'t know yet')
}

const squash = (s: string) => s.toLowerCase().replace(/[.\s]/g, '')

/**
 * Which part a staff label belongs to: the name itself, or an abbreviation of it (its letters in order, starting
 * with the same one: "Cb." for "Contrabass", "Vln. I" for "Violin I"). When several names fit ("Cl." could be
 * Clarinet or Cello), the one sharing the longest start wins; a tie is nobody's.
 */
export function partOf(label: string, names: string[]): string | null {
  if (names.includes(label)) return label
  const a = squash(label)
  if (!a) return null
  let best: string | null = null
  let bestScore = -1
  let tie = false
  for (const name of names) {
    const n = squash(name)
    if (n[0] !== a[0]) continue
    let k = 0
    for (const c of n) if (c === a[k]) k++
    if (k < a.length) continue
    let prefix = 0
    while (prefix < a.length && a[prefix] === n[prefix]) prefix++
    if (prefix > bestScore) (best = name), (bestScore = prefix), (tie = false)
    else if (prefix === bestScore) tie = true
  }
  return tie ? null : best
}
