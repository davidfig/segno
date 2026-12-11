/**
 * Engraving: MusicXML → laid-out pages (SVG) with Verovio (LGPL-3.0, WebAssembly).
 *
 * Verovio decides where the music goes; Segno draws it (src/render). The SVG is only an interchange format
 * between the two and is never put in the DOM. Page text (title, composer, copyright, page numbers) is placed by
 * Segno from the file's credits (src/layout/credits.ts); Verovio keeps the room for it.
 *
 * Verovio runs in a worker (verovio-worker.ts), so the stand stays live while a score is laid out; the steps that need
 * the DOM (the page text and the room kept for it) run here. Pages come one at a time as they are drawn, and the
 * timeline after the last, so the music is on the stand without waiting for all of it.
 */
import { readPageText, type PageText } from './credits'
import { sectionBreaksOnly } from './section-breaks'
import { splitSections } from './sections'
import type { ScoreEvent } from '../practice/score'
import type { WorkerPage, WorkerRequest, WorkerResponse } from './verovio-worker'

export interface EngraveOptions {
  /** Page size in Verovio pixels, tenths of a millimetre (world units are 10× these). A4 by default. */
  pageWidth?: number
  pageHeight?: number
  /** Called with each page as it is drawn, in order. */
  onPage?: (page: EngravedPage) => void
}

export interface EngravedPage extends WorkerPage {
  pageText: PageText
  /** Page margin, world units. */
  margin: number
}

export interface Engraved {
  /** The notes in playing order, for following and reviewing a take. */
  timeline: ScoreEvent[]
}

/** Verovio pixels: tenths of a millimetre. World units are 10× these. */
const MARGIN = 120
const MEI_NS = 'http://www.music-encoding.org/ns/mei'
const SVG_NS = 'http://www.w3.org/2000/svg'

// --- the worker (verovio-worker.ts), started on first use

let worker: Worker | null = null
let nextId = 0
const waiting = new Map<
  number,
  { resolve: (v: unknown) => void; reject: (e: Error) => void; onPage?: (page: WorkerPage) => void }
>()

type Request = WorkerRequest extends infer R ? (R extends WorkerRequest ? Omit<R, 'id'> : never) : never

function ask<T>(req: Request, onPage?: (page: WorkerPage) => void): Promise<T> {
  if (!worker) {
    worker = new Worker(new URL('./verovio-worker.ts', import.meta.url), { type: 'module' })
    worker.onmessage = (e: MessageEvent<WorkerResponse>) => {
      const w = waiting.get(e.data.id)
      if (e.data.page) return w?.onPage?.(e.data.page)
      waiting.delete(e.data.id)
      if (e.data.error !== undefined) w?.reject(new Error(e.data.error))
      else w?.resolve(e.data.result)
    }
    worker.onerror = (e) => {
      const err = new Error(e.message || 'The layout worker failed')
      for (const w of waiting.values()) w.reject(err)
      waiting.clear()
    }
  }
  const id = nextId++
  return new Promise<T>((resolve, reject) => {
    waiting.set(id, { resolve: resolve as (v: unknown) => void, reject, onPage })
    worker!.postMessage({ ...req, id } as WorkerRequest)
  })
}

// One layout at a time, since the toolkit holds one score. A request made while one runs waits; a newer one replaces
// it, and the one replaced resolves to null (nobody wants a layout for settings already changed again).
let running: Promise<unknown> | null = null
let queued: { run: () => void; drop: () => void } | null = null

/**
 * MusicXML → laid-out pages, off the main thread: each to `onPage` as it is drawn. Resolves to null when a later call has replaced this one before it
 * started.
 */
export function engrave(musicxml: string, options: EngraveOptions = {}): Promise<Engraved | null> {
  return new Promise<Engraved | null>((resolve, reject) => {
    const run = () => {
      const job = layOut(musicxml, options).then(resolve, reject)
      running = job.finally(() => {
        running = null
        const next = queued
        queued = null
        next?.run()
      })
    }
    if (!running) return run()
    queued?.drop()
    queued = { run, drop: () => resolve(null) }
  })
}

async function layOut(musicxml: string, options: EngraveOptions): Promise<Engraved> {
  const pageWidth = options.pageWidth ?? 2100
  const pageHeight = options.pageHeight ?? 2970
  const original = await ask<string>({
    type: 'load',
    musicxml: sectionBreaksOnly(musicxml),
    options: {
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
      // Segno always places the page head (credits.ts) and Verovio only keeps the room; 'auto' is the fallback should
      // a file somehow have none
      header: 'auto',
      footer: 'auto',
      // room under the head for the first system's bar numbers (the default, one staff space, lets them touch)
      bottomMarginHeader: 6,
      mnumInterval: 1,
      // the timeline has each bar once, as on the page (see practice/score.ts)
      expandNever: true,
      // each study or movement is an mdiv, so its last line isn't stretched (sections.ts)
      mdivAll: true,
      // each bar's number from the MusicXML on its SVG group (data-n), to match bars to what was read from a PDF
      svgAdditionalAttribute: ['measure@n'],
    },
  })
  const pageText = readPageText(musicxml, { width: pageWidth * 10, height: pageHeight * 10, margin: MARGIN * 10 })
  const mei = prepared(original, pageText)
  const timeline = await ask<ScoreEvent[]>({ type: 'render', mei, original }, (page) =>
    options.onPage?.({ ...page, pageText, margin: MARGIN * 10 }),
  )
  return { timeline }
}

/** The MEI ready to lay out: room kept for the page text, and each section on its own; null to lay out what was read. */
function prepared(mei: string, pageText: PageText): string | null {
  const doc = new DOMParser().parseFromString(mei, 'application/xml')
  if (doc.querySelector('parsererror') || !reserveRoom(doc, pageText)) return null
  splitSections(doc) // after the room is kept, so every section's score definition keeps it
  return new XMLSerializer().serializeToString(doc)
}

/**
 * Swap Verovio's page head and foot for empty figures as tall as Segno's page text: the head on page one when the
 * credits are placed by Segno, the foot (copyright line, page number) on every page. Verovio sizes a head or foot by
 * its content, so the systems start below the head and stop above the foot.
 */
function reserveRoom(doc: Document, pageText: PageText): boolean {
  const scoreDef = doc.getElementsByTagNameNS(MEI_NS, 'scoreDef')[0]
  if (!scoreDef) return false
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
  return true
}
