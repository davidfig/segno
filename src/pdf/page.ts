/**
 * One PDF page as the reader sees it: every glyph shown (with its font, position and size), every painted path, and
 * the text as runs, in page points with y down from the top (as PyMuPDF reports them, which the Python prototype was
 * tuned on).
 *
 * pdf.js's operator list is interpreted here with a small graphics state (the transform stack and PDF's text state),
 * since its text-content API merges and normalizes text and gives no paths.
 */
import type { PDFPageProxy } from 'pdfjs-dist'
import { baseFontName } from './fonts'

export interface Pt {
  x: number
  y: number
}

/** One glyph: its baseline origin, its box (x from the origin to the advance; y from ascent to descent) and size. */
export interface Glyph {
  char: string
  font: string
  x: number
  y: number
  x0: number
  x1: number
  top: number
  size: number
}

export interface Segment {
  kind: 'l' | 'c'
  a: Pt
  b: Pt
}

export interface Subpath {
  segments: Segment[]
  /** Every point the path passes through, including the start (for corners and bounds). */
  points: Pt[]
  closed: boolean
}

/** A painted path: stroked ('s'), filled ('f') or both ('fs'). */
export interface Drawing {
  type: 's' | 'f' | 'fs'
  subpaths: Subpath[]
  x0: number
  y0: number
  x1: number
  y1: number
}

/** Text shown together in one font and size on one baseline. */
export interface TextRun {
  font: string
  size: number
  glyphs: Glyph[]
  text: string
}

export interface PageContent {
  width: number
  height: number
  glyphs: Glyph[]
  drawings: Drawing[]
  runs: TextRun[]
}

type Matrix = [number, number, number, number, number, number]
const IDENTITY: Matrix = [1, 0, 0, 1, 0, 0]

/** m then n (PDF order: a point goes through m first). */
function mul(m: Matrix, n: Matrix): Matrix {
  return [
    m[0] * n[0] + m[1] * n[2],
    m[0] * n[1] + m[1] * n[3],
    m[2] * n[0] + m[3] * n[2],
    m[2] * n[1] + m[3] * n[3],
    m[4] * n[0] + m[5] * n[2] + n[4],
    m[4] * n[1] + m[5] * n[3] + n[5],
  ]
}
const apply = (m: Matrix, x: number, y: number): Pt => ({ x: m[0] * x + m[2] * y + m[4], y: m[1] * x + m[3] * y + m[5] })

/** pdf.js's OPS table, passed in so the same code runs on the browser build and Node's legacy build. */
export type Ops = Record<string, number>

interface PdfFont {
  name: string
  fontMatrix?: number[]
  ascent?: number
  descent?: number
  vertical?: boolean
}

interface PdfGlyph {
  unicode: string
  width: number
  isSpace: boolean
}

const PAINT_TYPE: Record<string, Drawing['type'] | null> = {
  stroke: 's',
  closeStroke: 's',
  fill: 'f',
  eoFill: 'f',
  fillStroke: 'fs',
  eoFillStroke: 'fs',
  closeFillStroke: 'fs',
  closeEOFillStroke: 'fs',
  endPath: null,
}

export async function readPage(page: PDFPageProxy, OPS: Ops): Promise<PageContent> {
  const viewport = page.getViewport({ scale: 1 })
  const list = await page.getOperatorList()
  const opName = new Map(Object.entries(OPS).map(([k, v]) => [v, k]))
  const view = viewport.transform as Matrix

  const glyphs: Glyph[] = []
  const drawings: Drawing[] = []
  const runs: TextRun[] = []

  interface State {
    ctm: Matrix
    font: PdfFont | null
    fontSize: number
    charSpacing: number
    wordSpacing: number
    hScale: number
    leading: number
    rise: number
  }
  let st: State = { ctm: IDENTITY, font: null, fontSize: 1, charSpacing: 0, wordSpacing: 0, hScale: 1, leading: 0, rise: 0 }
  const stack: State[] = []
  let tm: Matrix = IDENTITY // text matrix
  let tlm: Matrix = IDENTITY // text line matrix

  const moveText = (x: number, y: number) => {
    tlm = mul([1, 0, 0, 1, x, y], tlm)
    tm = tlm
  }

  for (let i = 0; i < list.fnArray.length; i++) {
    const op = opName.get(list.fnArray[i])
    const args = list.argsArray[i] as any[]
    switch (op) {
      case 'save':
        stack.push({ ...st })
        break
      case 'restore':
        st = stack.pop() ?? st
        break
      case 'transform':
        st.ctm = mul(args as Matrix, st.ctm)
        break
      case 'beginText':
        tm = tlm = IDENTITY
        break
      case 'setFont':
        st.font = page.commonObjs.has(args[0]) ? (page.commonObjs.get(args[0]) as PdfFont) : null
        st.fontSize = args[1]
        break
      case 'setTextMatrix': {
        const m = (args.length === 1 ? Array.from(args[0] as ArrayLike<number>) : args) as Matrix
        tm = tlm = m
        break
      }
      case 'moveText':
        moveText(args[0], args[1])
        break
      case 'setLeadingMoveText':
        st.leading = -args[1]
        moveText(args[0], args[1])
        break
      case 'nextLine':
        moveText(0, -st.leading)
        break
      case 'setLeading':
        st.leading = args[0]
        break
      case 'setCharSpacing':
        st.charSpacing = args[0]
        break
      case 'setWordSpacing':
        st.wordSpacing = args[0]
        break
      case 'setHScale':
        st.hScale = args[0] / 100
        break
      case 'setTextRise':
        st.rise = args[0]
        break
      case 'showText': {
        const font = st.font
        if (!font || font.vertical) break
        const name = baseFontName(font.name ?? '')
        const unitsPerEm = font.fontMatrix?.[0] ?? 0.001
        const run: Glyph[] = []
        for (const item of args[0] as (PdfGlyph | number | null)[]) {
          if (item === null) continue
          if (typeof item === 'number') {
            tm = mul([1, 0, 0, 1, (-item / 1000) * st.fontSize * st.hScale, 0], tm)
            continue
          }
          // text space → page: font size and horizontal scale, the text matrix, the transform, the viewport
          const trm = mul(mul([st.fontSize * st.hScale, 0, 0, st.fontSize, 0, st.rise], tm), mul(st.ctm, view))
          const origin = apply(trm, 0, 0)
          const advance = item.width * unitsPerEm
          const end = apply(trm, advance / st.hScale, 0)
          const size = Math.hypot(trm[2], trm[3])
          const ascent = font.ascent ?? 0.8
          const glyph: Glyph = {
            char: /^\s$/.test(item.unicode) ? ' ' : item.unicode,
            font: name,
            x: origin.x,
            y: origin.y,
            x0: Math.min(origin.x, end.x),
            x1: Math.max(origin.x, end.x),
            top: origin.y - ascent * size,
            size,
          }
          glyphs.push(glyph)
          run.push(glyph)
          const tx = (advance * st.fontSize + st.charSpacing + (item.isSpace ? st.wordSpacing : 0)) * st.hScale
          tm = mul([1, 0, 0, 1, tx, 0], tm)
        }
        if (run.length) {
          const size = run[0].size
          const last = runs[runs.length - 1]
          const lastGlyph = last?.glyphs[last.glyphs.length - 1]
          // a run that carries on the last one (same font and size, same baseline, no wide gap) is one span
          if (last && last.font === name && Math.abs(last.size - size) < 0.01 && Math.abs(lastGlyph.y - run[0].y) < 0.1 * size &&
              run[0].x0 - lastGlyph.x1 < size && run[0].x0 - lastGlyph.x1 > -0.5 * size) {
            last.glyphs.push(...run)
            last.text += run.map((g) => g.char).join('')
          } else {
            runs.push({ font: name, size, glyphs: run, text: run.map((g) => g.char).join('') })
          }
        }
        break
      }
      case 'constructPath': {
        const type = PAINT_TYPE[opName.get(args[0]) ?? ''] ?? null
        if (!type) break
        const data = (args[1] as ArrayLike<number>[])[0]
        if (!data) break
        const m = mul(st.ctm, view)
        const subpaths = readPath(data, m)
        if (!subpaths.length) break
        const pts = subpaths.flatMap((s) => s.points)
        drawings.push({
          type,
          subpaths,
          x0: Math.min(...pts.map((p) => p.x)),
          y0: Math.min(...pts.map((p) => p.y)),
          x1: Math.max(...pts.map((p) => p.x)),
          y1: Math.max(...pts.map((p) => p.y)),
        })
        break
      }
    }
  }
  return { width: viewport.width, height: viewport.height, glyphs, drawings, runs }
}

// pdf.js's path codes (DrawOPS)
const MOVE = 0, LINE = 1, CURVE = 2, QUAD = 3, CLOSE = 4

function readPath(data: ArrayLike<number>, m: Matrix): Subpath[] {
  const out: Subpath[] = []
  let cur: Subpath | null = null
  let at: Pt = { x: 0, y: 0 }
  let i = 0
  const pt = () => {
    const p = apply(m, data[i], data[i + 1])
    i += 2
    return p
  }
  while (i < data.length) {
    const code = data[i++]
    if (code === MOVE) {
      at = pt()
      cur = { segments: [], points: [at], closed: false }
      out.push(cur)
    } else if (code === LINE) {
      const b = pt()
      cur?.segments.push({ kind: 'l', a: at, b })
      cur?.points.push(b)
      at = b
    } else if (code === CURVE || code === QUAD) {
      const c1 = pt()
      const c2 = code === CURVE ? pt() : c1
      const b = pt()
      cur?.segments.push({ kind: 'c', a: at, b })
      cur?.points.push(c1, c2, b)
      at = b
    } else if (code === CLOSE) {
      if (cur) {
        cur.closed = true
        at = cur.points[0]
      }
    } else {
      break
    }
  }
  return out.filter((s) => s.segments.length)
}
