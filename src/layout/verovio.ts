/**
 * Engraving: MusicXML → laid-out pages (SVG) with Verovio (LGPL-3.0, WebAssembly).
 *
 * Verovio decides where the music goes; Segno draws it (src/render). The SVG is only an interchange format
 * between the two and is never put in the DOM. Page text (title, composer, copyright, page numbers) is placed by
 * Segno from the file's credits (src/layout/credits.ts); Verovio keeps the room for it.
 */
import createVerovioModule from 'verovio/wasm'
import { VerovioToolkit } from 'verovio/esm'
import { readPageText, type PageText } from './credits'
import { sectionBreaksOnly } from './section-breaks'
import { readTimeline, type ScoreEvent } from '../practice/score'

let toolkit: Promise<VerovioToolkit> | null = null

function getToolkit(): Promise<VerovioToolkit> {
  toolkit ??= createVerovioModule().then((module) => new VerovioToolkit(module))
  return toolkit
}

export interface EngraveOptions {
  /** Page size in Verovio pixels, tenths of a millimetre (world units are 10× these). A4 by default. */
  pageWidth?: number
  pageHeight?: number
}

export interface Engraved {
  pages: string[]
  pageText: PageText
  /** Page margin, world units. */
  margin: number
  /** The notes in playing order, for following and reviewing a take. */
  timeline: ScoreEvent[]
}

/** Verovio pixels: tenths of a millimetre. World units are 10× these. */
const MARGIN = 120
const MEI_NS = 'http://www.music-encoding.org/ns/mei'
const SVG_NS = 'http://www.w3.org/2000/svg'

export async function engrave(musicxml: string, options: EngraveOptions = {}): Promise<Engraved> {
  const tk = await getToolkit()
  const pageWidth = options.pageWidth ?? 2100
  const pageHeight = options.pageHeight ?? 2970
  tk.setOptions({
    font: 'Bravura',
    pageWidth,
    pageHeight,
    pageMarginLeft: MARGIN,
    pageMarginRight: MARGIN,
    pageMarginTop: MARGIN,
    pageMarginBottom: MARGIN,
    adjustPageHeight: false,
    // a new study or movement starts a new line (section-breaks.ts); Verovio breaks the other lines itself
    breaks: 'smart',
    breaksSmartSb: 0,
    // Segno always places the page head (credits.ts) and Verovio only keeps the room; 'auto' is the fallback should a
    // file somehow have none
    header: 'auto',
    footer: 'auto',
    // room under the head for the first system's bar numbers (the default, one staff space, lets them touch)
    bottomMarginHeader: 6,
    mnumInterval: 1,
    // each bar's number from the MusicXML on its SVG group (data-n), to match bars to what was read from a PDF
    svgAdditionalAttribute: ['measure@n'],
  })
  if (!tk.loadData(sectionBreaksOnly(musicxml))) throw new Error('Verovio could not read this MusicXML')
  const pageText = readPageText(musicxml, { width: pageWidth * 10, height: pageHeight * 10, margin: MARGIN * 10 })
  const original = tk.getMEI()
  const mei = withReservedRoom(original, pageText)
  if (mei && !tk.loadData(mei)) throw new Error('Verovio could not read its own MEI')
  const pages: string[] = []
  for (let i = 1; i <= tk.getPageCount(); i++) pages.push(tk.renderToSVG(i))
  const timeline = readTimeline(tk, mei ?? original)
  return { pages, pageText, margin: MARGIN * 10, timeline }
}

/**
 * Swap Verovio's page head and foot for empty figures as tall as Segno's page text: the head on page one when the
 * credits are placed by Segno, the foot (copyright line, page number) on every page. Verovio sizes a head or foot by
 * its content, so the systems start below the head and stop above the foot.
 */
function withReservedRoom(mei: string, pageText: PageText): string | null {
  const doc = new DOMParser().parseFromString(mei, 'application/xml')
  if (doc.querySelector('parsererror')) return null
  const scoreDef = doc.getElementsByTagNameNS(MEI_NS, 'scoreDef')[0]
  if (!scoreDef) return null
  const placed = pageText.marks.some((m) => m.where === 'head')
  for (const old of Array.from(scoreDef.children)) {
    if (old.localName === 'pgFoot' || (placed && old.localName === 'pgHead')) old.remove()
  }
  const before = Array.from(scoreDef.children).find((c) => c.localName !== 'pgHead') ?? null
  const spacer = (tag: string, func: string, height: number) => {
    const block = doc.createElementNS(MEI_NS, tag)
    block.setAttribute('func', func)
    const fig = doc.createElementNS(MEI_NS, 'fig')
    const svg = doc.createElementNS(SVG_NS, 'svg')
    svg.setAttribute('width', '1')
    svg.setAttribute('height', String(Math.max(1, Math.ceil(height / 10)))) // Verovio pixels
    fig.appendChild(svg)
    block.appendChild(fig)
    scoreDef.insertBefore(block, before)
  }
  if (placed) spacer('pgHead', 'first', pageText.headHeight)
  spacer('pgFoot', 'all', pageText.footHeight)
  return new XMLSerializer().serializeToString(doc)
}
