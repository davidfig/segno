/**
 * Verovio SVG pages → a flat scene the WebGL renderer can draw.
 *
 * Verovio's SVG is regular: music symbols are glyph outlines in <defs>, placed with <use transform="translate
 * scale">; beams are <polygon>s (hairpins and brackets are unfilled <polyline>s, drawn as lines); ties and slurs are filled <path>s with curves; staff lines, stems, barlines and
 * ledger lines are straight <path>s with a stroke-width; dots are <ellipse>s; labels and bar numbers are <text>.
 * The box, circle or diamond round a rehearsal mark is a <rect>, <ellipse> or <polygon> with fill-opacity="0": an outline, drawn as lines.
 * World units are Verovio's own (the inner viewBox): 1 staff space = 180 units at the default scale.
 */
import { apply, IDENTITY, multiply, parseTransform, scaleOf, type Matrix } from '../geometry/matrix'
import { flattenPath, type Contour } from '../geometry/path'
import { pruneBarNumbers, type BarNumbers } from './bar-numbers'

export interface GlyphDef {
  key: string
  /** Fan triangles (x, y pairs) in glyph units; drawn with a nonzero stencil fill. */
  triangles: Float32Array
  bbox: [number, number, number, number]
}

export interface GlyphInstance {
  glyph: number
  matrix: Matrix
  measure: number
}

export interface Fill {
  contours: Contour[]
  bbox: [number, number, number, number]
  measure: number
}

export interface Line {
  x0: number
  y0: number
  x1: number
  y1: number
  width: number
  round: boolean
}

export interface Dot {
  cx: number
  cy: number
  rx: number
  ry: number
}

export interface Text {
  x: number
  y: number
  text: string
  size: number
  anchor: 'start' | 'middle' | 'end'
  italic: boolean
  bold: boolean
}

export interface Measure {
  index: number
  /** Verovio's id for the bar, as in its timemap. */
  id: string
  /** The bar's number in the MusicXML (a pickup may be "0"; a multi-bar rest is one bar, numbered by its first). */
  n: string
  page: number
  /** The staff area of the bar: top line to bottom line, barline to barline. */
  x0: number
  y0: number
  x1: number
  y1: number
}

/** Where a note's head is drawn: its centre, world units. */
export interface NotePlace {
  x: number
  y: number
  measure: number
  page: number
}

export interface Page {
  x: number
  y: number
  width: number
  height: number
}

export interface Scene {
  glyphs: GlyphDef[]
  instances: GlyphInstance[]
  fills: Fill[]
  lines: Line[]
  dots: Dot[]
  texts: Text[]
  measures: Measure[]
  /** Notehead centres by Verovio note id. */
  notes: Map<string, NotePlace>
  pages: Page[]
  width: number
  height: number
}

const GLYPH_TOLERANCE = 0.4 // glyph units (1000 per em)
const WORLD_TOLERANCE = 0.6 // world units (180 per staff space)
/** Straight sides a circled mark's outline is drawn with. */
const CIRCLE_SIDES = 64
export const PAGE_GAP = 600

export interface SceneOptions {
  /** Which bars show their number; every bar Verovio numbered by default. */
  barNumbers?: BarNumbers
}

/** Builds a scene a page at a time, as the pages are engraved. */
export class SceneBuilder {
  readonly scene: Scene = {
    glyphs: [],
    instances: [],
    fills: [],
    lines: [],
    dots: [],
    texts: [],
    measures: [],
    notes: new Map(),
    pages: [],
    width: 0,
    height: 0,
  }
  private glyphIndex = new Map<string, number>()
  private parser = new DOMParser()

  constructor(private options: SceneOptions = {}) {}

  /** Add the next page, to the right of the ones before it, like a spread on a music stand. */
  addPage(svgText: string) {
    const { scene, glyphIndex, options } = this
    const pageNumber = scene.pages.length
    const x = pageNumber ? scene.width + PAGE_GAP : 0
    const doc = this.parser.parseFromString(svgText, 'image/svg+xml')
    const root = doc.documentElement
    if (options.barNumbers) pruneBarNumbers(root, options.barNumbers, pageNumber === 0)
    const inner = root.querySelector('svg.definition-scale') as SVGElement | null
    const viewBox = (inner?.getAttribute('viewBox') ?? '0 0 0 0').split(/\s+/).map(Number)
    const page: Page = { x, y: 0, width: viewBox[2], height: viewBox[3] }
    scene.pages.push(page)
    scene.height = Math.max(scene.height, page.height)

    // glyph outlines, keyed by SMuFL code point so pages share them
    const local = new Map<string, number>()
    for (const g of Array.from(root.querySelectorAll('defs > g[id]'))) {
      const id = g.getAttribute('id')!
      const key = id.split('-')[0]
      let index = glyphIndex.get(key)
      if (index === undefined) {
        index = scene.glyphs.length
        scene.glyphs.push(glyphFrom(key, g))
        glyphIndex.set(key, index)
      }
      local.set(id, index)
    }

    const ctx: WalkContext = { scene, local, page: pageNumber, measure: -1, staffLines: null, note: null, head: false }
    if (inner) walk(inner, multiply([1, 0, 0, 1, x, 0], IDENTITY), ctx)
    scene.width = x + page.width
  }
}

function glyphFrom(key: string, g: Element): GlyphDef {
  const triangles: number[] = []
  let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity
  for (const path of Array.from(g.querySelectorAll('path'))) {
    const m = parseTransform(path.getAttribute('transform'))
    for (const contour of flattenPath(path.getAttribute('d') ?? '', GLYPH_TOLERANCE)) {
      const pts: number[] = []
      for (let i = 0; i < contour.length; i += 2) {
        const [px, py] = apply(m, contour[i], contour[i + 1])
        pts.push(px, py)
        minX = Math.min(minX, px); minY = Math.min(minY, py); maxX = Math.max(maxX, px); maxY = Math.max(maxY, py)
      }
      fan(pts, triangles)
    }
  }
  return { key, triangles: new Float32Array(triangles), bbox: [minX, minY, maxX, maxY] }
}

/** Triangle fan of a closed contour; with a nonzero stencil the fan's overlaps cancel out correctly. */
function fan(pts: number[], out: number[]) {
  for (let i = 2; i + 3 < pts.length; i += 2) {
    out.push(pts[0], pts[1], pts[i], pts[i + 1], pts[i + 2], pts[i + 3])
  }
}

interface WalkContext {
  scene: Scene
  local: Map<string, number>
  page: number
  measure: number
  staffLines: Line[] | null
  /** Id of the note being walked, and whether the walk is inside its head. */
  note: string | null
  head: boolean
}

function walk(el: Element, parent: Matrix, ctx: WalkContext) {
  const tag = el.tagName
  const cls = el.getAttribute('class') ?? ''
  if (cls.includes('placeholder')) return
  const m = tag === 'svg' ? parent : multiply(parent, parseTransform(el.getAttribute('transform')))

  if (tag === 'g' && /\bmeasure\b/.test(cls)) {
    ctx.measure = ctx.scene.measures.length
    const measure: Measure = { index: ctx.measure, id: el.getAttribute('id') ?? '', n: el.getAttribute('data-n') ?? '', page: ctx.page, x0: Infinity, y0: Infinity, x1: -Infinity, y1: -Infinity }
    ctx.scene.measures.push(measure)
    for (const child of Array.from(el.children)) walk(child, m, ctx)
    if (!Number.isFinite(measure.x0)) ctx.scene.measures.pop()
    return
  }
  if (tag === 'g' && /\bstaff\b/.test(cls) && ctx.measure >= 0) {
    // staff lines are the strokes directly inside the staff group: they frame the bar
    const measure = ctx.scene.measures[ctx.measure]
    for (const child of Array.from(el.children)) {
      const before = ctx.scene.lines.length
      walk(child, m, ctx)
      if (child.tagName !== 'path') continue
      for (let i = before; i < ctx.scene.lines.length; i++) {
        const l = ctx.scene.lines[i]
        if (Math.abs(l.y0 - l.y1) > 0.5) continue
        measure.x0 = Math.min(measure.x0, l.x0, l.x1)
        measure.x1 = Math.max(measure.x1, l.x0, l.x1)
        measure.y0 = Math.min(measure.y0, l.y0)
        measure.y1 = Math.max(measure.y1, l.y0)
      }
    }
    return
  }

  if (tag === 'g' && /\b(note|notehead)\b/.test(cls)) {
    const saved = { note: ctx.note, head: ctx.head }
    if (/\bnotehead\b/.test(cls)) ctx.head = true
    else ctx.note = el.getAttribute('id')
    for (const child of Array.from(el.children)) walk(child, m, ctx)
    Object.assign(ctx, saved)
    return
  }

  switch (tag) {
    case 'use': {
      const href = el.getAttribute('xlink:href') ?? el.getAttribute('href') ?? ''
      const glyph = ctx.local.get(href.replace(/^#/, ''))
      if (glyph !== undefined) {
        const x = Number(el.getAttribute('x') ?? 0)
        const y = Number(el.getAttribute('y') ?? 0)
        const matrix = multiply(m, [1, 0, 0, 1, x, y])
        ctx.scene.instances.push({ glyph, matrix, measure: ctx.measure })
        if (ctx.head && ctx.note && !ctx.scene.notes.has(ctx.note)) {
          const [bx0, by0, bx1, by1] = ctx.scene.glyphs[glyph].bbox
          const [cx, cy] = apply(matrix, (bx0 + bx1) / 2, (by0 + by1) / 2)
          ctx.scene.notes.set(ctx.note, { x: cx, y: cy, measure: ctx.measure, page: ctx.page })
        }
      }
      return
    }
    case 'path': {
      const d = el.getAttribute('d') ?? ''
      const stroke = Number(el.getAttribute('stroke-width') ?? 0)
      const round = el.getAttribute('stroke-linecap') === 'round'
      if (/^[\sMLml\d.,-]+$/.test(d) && stroke > 0) {
        // straight segments: staff lines, stems, barlines, ledger lines
        const nums = d.match(/[-+]?(?:\d*\.\d+|\d+\.?)/g)!.map(Number)
        const width = stroke * scaleOf(m)
        for (let i = 0; i + 3 < nums.length; i += 2) {
          const [x0, y0] = apply(m, nums[i], nums[i + 1])
          const [x1, y1] = apply(m, nums[i + 2], nums[i + 3])
          ctx.scene.lines.push({ x0, y0, x1, y1, width, round })
        }
        return
      }
      addFill(ctx, flattenPath(d, WORLD_TOLERANCE), m)
      if (stroke > 0) {
        // a filled curve with an outline (ties, slurs): stroke its edge so the tips get their rounded thickness
        for (const c of flattenPath(d, WORLD_TOLERANCE)) {
          for (let i = 0; i + 3 < c.length; i += 2) {
            const [x0, y0] = apply(m, c[i], c[i + 1])
            const [x1, y1] = apply(m, c[i + 2], c[i + 3])
            ctx.scene.lines.push({ x0, y0, x1, y1, width: stroke * scaleOf(m), round: true })
          }
        }
      }
      return
    }
    case 'polygon':
    case 'polyline': {
      const nums = (el.getAttribute('points') ?? '').split(/[\s,]+/).filter(Boolean).map(Number)
      if (el.getAttribute('fill') === 'none') {
        // an outline, not a shape: hairpins, tuplet and ending brackets are stroked open lines
        const width = Number(el.getAttribute('stroke-width') ?? 0) * scaleOf(m)
        if (tag === 'polygon') nums.push(nums[0], nums[1])
        for (let i = 0; i + 3 < nums.length; i += 2) {
          const [x0, y0] = apply(m, nums[i], nums[i + 1])
          const [x1, y1] = apply(m, nums[i + 2], nums[i + 3])
          ctx.scene.lines.push({ x0, y0, x1, y1, width, round: el.getAttribute('stroke-linecap') === 'round' })
        }
        return
      }
      if (tag === 'polygon' && unfilled(el)) addOutline(ctx, nums, el, m) // the diamond round a mark
      else addFill(ctx, [nums], m)
      return
    }
    case 'rect': {
      const x = Number(el.getAttribute('x') ?? 0), y = Number(el.getAttribute('y') ?? 0)
      const w = Number(el.getAttribute('width') ?? 0), h = Number(el.getAttribute('height') ?? 0)
      const corners = [x, y, x + w, y, x + w, y + h, x, y + h]
      if (unfilled(el)) addOutline(ctx, corners, el, m)
      else addFill(ctx, [corners], m)
      return
    }
    case 'ellipse':
    case 'circle': {
      const cx = Number(el.getAttribute('cx') ?? 0), cy = Number(el.getAttribute('cy') ?? 0)
      const r = Number(el.getAttribute('r') ?? 0)
      const rx = Number(el.getAttribute('rx') ?? r), ry = Number(el.getAttribute('ry') ?? r)
      if (unfilled(el)) {
        const points: number[] = []
        for (let i = 0; i < CIRCLE_SIDES; i++) {
          const a = (i / CIRCLE_SIDES) * 2 * Math.PI
          points.push(cx + rx * Math.cos(a), cy + ry * Math.sin(a))
        }
        addOutline(ctx, points, el, m)
        return
      }
      const [x, y] = apply(m, cx, cy)
      const s = scaleOf(m)
      ctx.scene.dots.push({ cx: x, cy: y, rx: rx * s, ry: ry * s })
      return
    }
    case 'text': {
      addText(el, m, ctx)
      return
    }
  }
  for (const child of Array.from(el.children)) walk(child, m, ctx)
}

/** Whether a shape is only an outline: the box, circle or diamond round a mark has fill-opacity="0". */
function unfilled(el: Element): boolean {
  return el.getAttribute('fill') === 'none' || parseFloat(el.getAttribute('fill-opacity') ?? '1') === 0
}

/** The edge of a closed shape, as lines of its stroke's width. */
function addOutline(ctx: WalkContext, points: number[], el: Element, m: Matrix) {
  const width = Number(el.getAttribute('stroke-width') ?? 0) * scaleOf(m)
  if (!(width > 0)) return
  for (let i = 0; i < points.length; i += 2) {
    const j = (i + 2) % points.length
    const [x0, y0] = apply(m, points[i], points[i + 1])
    const [x1, y1] = apply(m, points[j], points[j + 1])
    ctx.scene.lines.push({ x0, y0, x1, y1, width, round: true }) // round, so the corners meet
  }
}

function addFill(ctx: WalkContext, contours: Contour[], m: Matrix) {
  let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity
  const world = contours.map((c) => {
    const out: number[] = []
    for (let i = 0; i < c.length; i += 2) {
      const [x, y] = apply(m, c[i], c[i + 1])
      out.push(x, y)
      minX = Math.min(minX, x); minY = Math.min(minY, y); maxX = Math.max(maxX, x); maxY = Math.max(maxY, y)
    }
    return out
  })
  if (world.length) ctx.scene.fills.push({ contours: world, bbox: [minX, minY, maxX, maxY], measure: ctx.measure })
}

function addText(el: Element, m: Matrix, ctx: WalkContext) {
  // a label or direction is positioned on <text>; a page-head or -foot line (title, composer, copyright) on a
  // <tspan class="rend"> inside it, one per line
  // (Verovio leaves out an x or y of 0, as at a system's start: a missing one is 0, as in SVG)
  const runs = el.hasAttribute('x') || el.hasAttribute('y')
    ? [el]
    : Array.from(el.querySelectorAll('tspan[x]')).filter((t) => !t.parentElement?.closest('tspan[x]'))
  let italic = false
  let bold = false
  for (let p: Element | null = el; p; p = p.parentElement) {
    const c = p.getAttribute('class') ?? ''
    if (/\b(mNum|dir|dynam)\b/.test(c)) italic = true
    if (/\b(tempo|reh|ending|fing)\b/.test(c)) bold = true
  }
  for (const run of runs) {
    const text = plainNotes(visibleText(run)).replace(/\s+/g, ' ').trim()
    if (!text) continue
    const sizes = [run, ...Array.from(run.querySelectorAll('[font-size]'))]
      .map((t) => parseFloat(t.getAttribute('font-size') ?? '0'))
      .filter((s) => s > 0)
    const own = parseFloat(el.getAttribute('font-size') ?? '0')
    const size = (sizes.length ? Math.max(...sizes) : own) * scaleOf(m)
    const [x, y] = apply(m, Number(run.getAttribute('x') ?? 0), Number(run.getAttribute('y') ?? 0))
    const styled = [run, ...Array.from(run.querySelectorAll('*'))]
    const anchor = (run.getAttribute('text-anchor') ?? el.getAttribute('text-anchor') ?? 'start') as Text['anchor']
    ctx.scene.texts.push({
      x, y, text, size, anchor,
      italic: italic || styled.some((t) => t.getAttribute('font-style') === 'italic'),
      bold: bold || styled.some((t) => t.getAttribute('font-weight') === 'bold'),
    })
  }
}

/**
 * Text is drawn in an ordinary font, which has no SMuFL glyphs: a metronome mark's note (Verovio writes " = 60")
 * would show as a box. These become the Unicode music symbols most fonts have.
 */
const SMUFL_TEXT: Record<string, string> = {
  '': '\u{1D15C}', // breve
  '': '\u{1D15D}', // whole
  '': '\u{1D15E}', // half, stem up
  '': '\u{1D15E}',
  '': '♩', // quarter, stem up
  '': '♩',
  '': '♪', // eighth, stem up
  '': '♪',
  '': '\u{1D161}', // 16th
  '': '\u{1D161}',
  '': '.', // augmentation dot
}

function plainNotes(text: string): string {
  // a dotted note's dot comes in its own run, so the SVG's whitespace sits between them: "♩ ." should read "♩."
  return text.replace(/\s+(?=\uECB7)/g, '').replace(/[\uECA0-\uECB7]/g, (c) => SMUFL_TEXT[c] ?? '')
}

/** An element's text as drawn: without the <title> tooltips Verovio puts in some (a page head's "title" label). */
function visibleText(el: Element): string {
  let out = ''
  for (const node of Array.from(el.childNodes)) {
    if (node.nodeType === 3) out += node.textContent ?? ''
    else if (node.nodeType === 1 && (node as Element).localName !== 'title') out += visibleText(node as Element)
  }
  return out
}
