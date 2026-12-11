/**
 * Page text: title, composer, editor, notes and copyright (MusicXML <credit>s), and page numbers.
 *
 * Verovio lays out the music; Segno places the page text where the source page had it. A <credit-words> carries its
 * position (tenths, up from the page's bottom-left corner) and size, so the original header is copied, scaled to
 * Segno's page width. Verovio only reserves the room: an empty figure of the right height in its page head and foot.
 */
import type { Text } from './scene'

/** A line of page text, in world units within its page (y down from the top, at the baseline). */
export interface PageMark extends Text {
  /** The first page's head, or the foot of every page (the copyright line repeats, as on the printed part). */
  where: 'head' | 'foot'
}

export interface PageText {
  marks: PageMark[]
  /** Page numbers' baseline and size; they go in the outer bottom corner from page 2 on. */
  number: { y: number; size: number }
  /** Room to keep under the top margin of page one, and above the bottom margin of every page (world units). */
  headHeight: number
  footHeight: number
}

export interface PageGeometry {
  /** World units (Verovio pixels × 10). */
  width: number
  height: number
  margin: number
}

const WORLD_PER_MM = 100
const MM_PER_POINT = 25.4 / 72
/** Page numbers when the file has no footer to set them by. */
const DEFAULT_NUMBER_POINTS = 10

/**
 * Read the page-one credits that carry a position. When the file has none, or lacks the page size and scaling
 * needed to place them, the head is a plain one from its titles and creators (`defaultHead`).
 */
export function readPageText(musicxml: string, page: PageGeometry): PageText {
  const xml = new DOMParser().parseFromString(musicxml, 'application/xml')
  const num = (sel: string) => Number(xml.querySelector(sel)?.textContent ?? NaN)
  const mm = num('defaults > scaling > millimeters')
  const tenths = num('defaults > scaling > tenths')
  const sourceWidth = num('defaults > page-layout > page-width')
  const sourceHeight = num('defaults > page-layout > page-height')
  const mmPerTenth = mm / tenths
  const scale = (page.width / WORLD_PER_MM) / (sourceWidth * mmPerTenth) // Segno page width over the source's
  const ready = [mm, tenths, sourceWidth, sourceHeight].every((v) => v > 0)

  const marks: PageMark[] = []
  if (ready) {
    const words = Array.from(xml.querySelectorAll('credit[page="1"] > credit-words'))
      .filter((w) => w.hasAttribute('default-x') && w.hasAttribute('default-y'))
    for (const w of words) {
      const text = (w.textContent ?? '').replace(/\s+/g, ' ').trim()
      if (!text) continue
      const world = (t: number) => t * mmPerTenth * scale * WORLD_PER_MM
      const x = world(Number(w.getAttribute('default-x')))
      const fromBottom = world(Number(w.getAttribute('default-y')))
      const fromTop = world(sourceHeight) - fromBottom
      const points = parseFloat(w.getAttribute('font-size') ?? '') || 12
      const justify = w.getAttribute('justify') ?? w.getAttribute('halign') ?? 'left'
      // the head hangs from the top of the page and the foot from the bottom, so each keeps its distance from its
      // edge when the source page has another height (US Letter against A4)
      const foot = fromBottom < fromTop
      marks.push({
        where: foot ? 'foot' : 'head',
        x,
        y: foot ? page.height - fromBottom : fromTop,
        text,
        size: points * MM_PER_POINT * scale * WORLD_PER_MM,
        anchor: justify === 'center' ? 'middle' : justify === 'right' ? 'end' : 'start',
        italic: w.getAttribute('font-style') === 'italic',
        bold: w.getAttribute('font-weight') === 'bold',
      })
    }
  }

  // a file with no head placed on its page (most exported without a layout) gets a plain one: title, subtitle,
  // composer and lyricist or arranger
  if (!marks.some((m) => m.where === 'head')) marks.push(...defaultHead(xml, page))
  // a part taken out of a score (or a part file) names its instrument top left, unless the page already places it
  const partName = Array.from(xml.querySelectorAll('credit'))
    .find((c) => c.querySelector('credit-type')?.textContent?.trim() === 'part name')
    ?.querySelector('credit-words')
  const partText = partName?.textContent?.replace(/\s+/g, ' ').trim()
  if (partText && !(partName!.hasAttribute('default-x') && ready) && !marks.some((m) => m.text === partText)) {
    const size = BYLINE_POINTS * MM_PER_POINT * WORLD_PER_MM
    const head = marks.filter((m) => m.where === 'head')
    const top = head.length ? Math.min(...head.map((m) => m.y - 0.8 * m.size)) : page.margin
    marks.push({ where: 'head', x: page.margin, y: top + 0.8 * size, text: partText, size, anchor: 'start', italic: false, bold: true })
  }
  const head = marks.filter((m) => m.where === 'head')
  const foot = marks.filter((m) => m.where === 'foot')
  // page numbers sit on the lowest footer line, at its size; without a footer, on the bottom margin
  const lowest = foot.reduce<PageMark | null>((low, m) => (!low || m.y > low.y ? m : low), null)
  const number = lowest
    ? { y: lowest.y, size: lowest.size }
    : { y: page.height - page.margin, size: DEFAULT_NUMBER_POINTS * MM_PER_POINT * WORLD_PER_MM }

  // the room each needs inside the margins: from the top margin down to the head's last descender, and from the
  // bottom margin up to the foot's first cap
  const headHeight = Math.max(0, ...head.map((m) => m.y + 0.25 * m.size - page.margin))
  const footTop = Math.min(number.y - 0.8 * number.size, ...foot.map((m) => m.y - 0.8 * m.size))
  const footHeight = Math.max(0, page.height - page.margin - footTop)
  return { marks, number, headHeight, footHeight }
}

const TITLE_POINTS = 20
const SUBTITLE_POINTS = 14
const BYLINE_POINTS = 11

/** A plain page head from the file's titles and creators, for a file whose credits don't say where they go. */
function defaultHead(xml: Document, page: PageGeometry): PageMark[] {
  const text = (el: Element | null | undefined) => el?.textContent?.replace(/\s+/g, ' ').trim() ?? ''
  const credits = Array.from(xml.querySelectorAll('credit'))
  const credit = (type: string) =>
    text(credits.find((c) => text(c.querySelector('credit-type')) === type)?.querySelector('credit-words'))
  const creator = (type: string) => text(xml.querySelector(`identification > creator[type="${type}"]`))
  const work = text(xml.querySelector('work > work-title'))
  const movement = text(xml.querySelector('movement-title'))
  const title = credit('title') || work || movement
  const subtitle = credit('subtitle') || (work && movement && movement !== work ? movement : '')
  const composer = credit('composer') || creator('composer')
  const left = credit('lyricist') || creator('lyricist') || creator('poet') || credit('arranger') || creator('arranger')

  const size = (points: number) => points * MM_PER_POINT * WORLD_PER_MM
  const marks: PageMark[] = []
  const line = (y: number, words: string, points: number, anchor: Text['anchor'], extra: Partial<PageMark> = {}) => {
    const x = anchor === 'middle' ? page.width / 2 : anchor === 'end' ? page.width - page.margin : page.margin
    marks.push({ where: 'head', x, y, text: words, size: size(points), anchor, italic: false, bold: false, ...extra })
  }
  let y = page.margin
  if (title) line((y += 0.9 * size(TITLE_POINTS)), title, TITLE_POINTS, 'middle')
  if (subtitle) line((y += 1.35 * size(SUBTITLE_POINTS)), subtitle, SUBTITLE_POINTS, 'middle')
  if (composer || left) {
    y += (marks.length ? 1.8 : 0.9) * size(BYLINE_POINTS)
    if (composer) line(y, composer, BYLINE_POINTS, 'end')
    if (left) line(y, left, BYLINE_POINTS, 'start', { italic: true })
  }
  return marks
}

/** Every page's text, in scene coordinates: the marks, and the page numbers in the outer corner from page 2 on. */
export function placePageText(
  pageText: PageText,
  pages: { x: number; y: number; width: number }[],
  margin: number,
  /** The first page to place text on, when the ones before it have theirs. */
  from = 0,
): Text[] {
  const out: Text[] = []
  pages.forEach((page, i) => {
    if (i < from) return
    for (const { where: w, ...mark } of pageText.marks) {
      if (w === 'head' && i > 0) continue
      out.push({ ...mark, x: page.x + mark.x, y: page.y + mark.y })
    }
    if (i === 0) return
    // odd pages are right-hand pages, so their number sits on the right
    const right = (i + 1) % 2 === 1
    out.push({
      x: page.x + (right ? page.width - margin : margin),
      y: page.y + pageText.number.y,
      text: String(i + 1),
      size: pageText.number.size,
      anchor: right ? 'end' : 'start',
      italic: false,
      bold: false,
    })
  })
  return out
}
