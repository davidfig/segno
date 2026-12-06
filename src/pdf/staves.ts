/**
 * Staves, bars, stems, beams and ties from a page's vector paths.
 */
import type { Drawing, PageContent, Subpath } from './page'
import { musicFont } from './fonts'
import { round1 } from './round'

export interface Staff {
  /** The five lines, top to bottom (page points, y down). */
  ys: number[]
  top: number
  bot: number
  /** Staff space. */
  sp: number
  x0: number
  x1: number
  /** Bar boundaries, left to right, including the staff's two ends. */
  bars: number[]
  /** A line at its start joins it to the staff below: they're one system of a score (or a piano's two hands). */
  joined: boolean
}

/** An axis-aligned rectangle (pdf.js turns PDF's `re` into a closed path of lines), or null. */
function asRect(s: Subpath) {
  if (s.segments.some((g) => g.kind !== 'l')) return null
  const xs = [...new Set(s.points.map((p) => Math.round(p.x * 100)))]
  const ys = [...new Set(s.points.map((p) => Math.round(p.y * 100)))]
  if (xs.length > 2 || ys.length > 2 || s.points.length < 4 || !s.closed) return null
  return { x0: Math.min(...xs) / 100, x1: Math.max(...xs) / 100, y0: Math.min(...ys) / 100, y1: Math.max(...ys) / 100 }
}

/**
 * Staves from horizontal lines however they're drawn (MuseScore 2/3: one 5-line path per bar; the others: one stroke
 * per line, per bar or per system): five equally spaced rows that overlap along one stretch, so ledger lines at staff
 * spacing don't count. Bars come from the barlines: vertical lines (or thin rectangles) that run from the top line to
 * the bottom one, which stems don't.
 */
export function findStaves(page: PageContent): Staff[] {
  const segs: [number, number, number][] = [] // y, x0, x1
  const verts: [number, number, number][] = [] // x, y0, y1
  for (const d of page.drawings) {
    for (const s of d.subpaths) {
      const rect = asRect(s)
      if (rect) {
        if (rect.x1 - rect.x0 < 1.2 && rect.y1 - rect.y0 > 5) verts.push([(rect.x0 + rect.x1) / 2, rect.y0, rect.y1])
        continue
      }
      if (d.type === 'f') continue
      for (const { kind, a, b } of s.segments) {
        if (kind !== 'l') continue
        if (Math.abs(a.y - b.y) < 0.05 && Math.abs(a.x - b.x) > 5) segs.push([round1(a.y), Math.min(a.x, b.x), Math.max(a.x, b.x)])
        else if (Math.abs(a.x - b.x) < 0.05 && Math.abs(a.y - b.y) > 5) verts.push([a.x, Math.min(a.y, b.y), Math.max(a.y, b.y)])
      }
    }
  }
  const rows = new Map<number, [number, number][]>()
  for (const [y, x0, x1] of segs) {
    if (!rows.has(y)) rows.set(y, [])
    rows.get(y)!.push([x0, x1])
  }
  const ys = [...rows.keys()].sort((a, b) => a - b)
  const mergedRow = (y: number) => {
    const out: [number, number][] = []
    for (const [a, b] of [...rows.get(y)!].sort((p, q) => p[0] - q[0] || p[1] - q[1])) {
      if (out.length && a <= out[out.length - 1][1] + 1.5) out[out.length - 1][1] = Math.max(out[out.length - 1][1], b)
      else out.push([a, b])
    }
    return out
  }

  const found: Staff[] = []
  ys.forEach((y, i) => {
    for (let j = i + 1; j < ys.length; j++) {
      const sp = ys[j] - y
      if (sp < 2 || sp > 15) continue
      const five = [y]
      for (let k = 1; k < 5; k++) {
        // step from the last line found: multiplying a spacing measured off rounded lines drifts
        const want = k > 1 ? five[five.length - 1] + (five[five.length - 1] - y) / (k - 1) : y + sp
        const hit = ys.find((v) => Math.abs(v - want) < 0.3)
        if (hit === undefined) break
        five.push(hit)
      }
      if (five.length < 5) continue
      let common = mergedRow(five[0])
      for (const v of five.slice(1)) {
        const other = mergedRow(v)
        common = common.flatMap(([a, b]) =>
          other.filter(([c, d]) => Math.min(b, d) - Math.max(a, c) > 0).map(([c, d]) => [Math.max(a, c), Math.min(b, d)] as [number, number]))
      }
      if (!common.length) continue
      const [x0, x1] = common.reduce((best, iv) => (iv[1] - iv[0] > best[1] - best[0] ? iv : best))
      if (x1 - x0 < 12 * sp) continue
      const top = five[0]
      const bot = five[4]
      const barSet = new Set([round1(x0), round1(x1)])
      for (const [x, v0, v1] of verts) {
        // a barline joining staves runs on to another staff's bottom line; a stem from the top line ends between
        if (Math.abs(v0 - top) < 0.6 && ys.some((r) => r >= bot - 0.6 && Math.abs(v1 - r) < 0.6) && x0 - 1 <= x && x <= x1 + 1)
          barSet.add(round1(x))
      }
      // per-bar 5-line groups (MuseScore 2/3): their segment ends are the bars
      for (const [a, b] of rows.get(top)!) barSet.add(round1(a)).add(round1(b))
      const bars = [...barSet].sort((a, b) => a - b)
      const merged = [bars[0]]
      for (const b of bars.slice(1)) {
        if (b - merged[merged.length - 1] > 3 * sp) merged.push(b)
        else if (b >= x1 - 0.5) merged[merged.length - 1] = b
      }
      // staff lines that run on past the last barline hold courtesy signatures for the next line: keep them in the
      // last bar, where the courtesy rule finds them, rather than as a bar of their own
      if (merged.length > 2 && merged[merged.length - 1] - merged[merged.length - 2] < (6 * (bot - top)) / 4) merged.splice(-2, 1)
      const joined = verts.some(([x, v0, v1]) => Math.abs(x - x0) < 1.5 && v0 < bot + 0.6 && v0 > top - 0.6 - 2 * sp && v1 > bot + 2 * sp)
      found.push({ ys: five, top, bot, sp: (bot - top) / 4, x0, x1, bars: merged, joined })
    }
  })
  // the longest candidates first; a shorter one that overlaps a kept staff is ledger lines or two staves mixed
  const keep: Staff[] = []
  for (const st of [...found].sort((a, b) => b.x1 - b.x0 - (a.x1 - a.x0))) {
    if (!keep.some((k) => st.top < k.bot + 0.5 && k.top < st.bot + 0.5)) keep.push(st)
  }
  return keep.sort((a, b) => a.top - b.top)
}

/** The staves whose name or abbreviation at the left matches one of `labels`. */
export function labelledStaves(page: PageContent, staves: Staff[], labels: string[]): Staff[] {
  const hits = new Set<Staff>()
  if (!staves.length) return []
  for (const run of page.runs) {
    if (musicFont(run.font) || !labels.includes(run.text.trim())) continue
    const cy = run.glyphs[0].y - 0.3 * run.size
    const right = Math.max(...run.glyphs.map((g) => g.x1))
    const st = staves.reduce((best, s) => (Math.abs((s.top + s.bot) / 2 - cy) < Math.abs((best.top + best.bot) / 2 - cy) ? s : best))
    if (right < st.x0 + 2) hits.add(st)
  }
  return staves.filter((s) => hits.has(s))
}

/** Every staff's name at its left (the text that ends just before the staff starts), in page order. */
export function staffLabels(page: PageContent, staves: Staff[]): Map<Staff, string> {
  const out = new Map<Staff, string>()
  for (const run of page.runs) {
    const text = run.text.trim()
    if (!text || musicFont(run.font) || !staves.length) continue
    const cy = run.glyphs[0].y - 0.3 * run.size
    const right = Math.max(...run.glyphs.map((g) => g.x1))
    const st = staves.reduce((best, s) => (Math.abs((s.top + s.bot) / 2 - cy) < Math.abs((best.top + best.bot) / 2 - cy) ? s : best))
    if (right < st.x0 + 2 && right > st.x0 - 12 * st.sp && cy > st.top - 2 * st.sp && cy < st.bot + 2 * st.sp)
      out.set(st, out.has(st) ? `${out.get(st)} ${text}` : text)
  }
  return out
}

export interface Stem {
  x: number
  y0: number
  y1: number
}
export interface Beam {
  lx: number
  ly: number
  rx: number
  ry: number
}
export interface Box {
  x0: number
  y0: number
  x1: number
  y1: number
}

/** Stems (thin vertical strokes or rectangles), beams (filled quadrilaterals) and ties (paths of two curves). */
export function readPaths(page: PageContent) {
  const stems: Stem[] = []
  const beams: Beam[] = []
  const curves: Box[] = []
  for (const d of page.drawings) {
    const w = d.x1 - d.x0
    const h = d.y1 - d.y0
    const segs = d.subpaths.flatMap((s) => s.segments)
    const rect = d.subpaths.length === 1 ? asRect(d.subpaths[0]) : null
    const oneLine = d.type === 's' && segs.length === 1 && segs[0].kind === 'l'
    if ((oneLine || rect) && w < 0.5 && h > 2) {
      stems.push({ x: d.x0, y0: d.y0, y1: d.y1 })
    } else if (isBeam(d, rect !== null, w, h)) {
      const pts = [...new Map(d.subpaths[0].points.map((p) => [`${p.x.toFixed(2)},${p.y.toFixed(2)}`, p])).values()]
        .map((p) => ({ x: Math.round(p.x * 100) / 100, y: Math.round(p.y * 100) / 100 }))
        .sort((a, b) => a.x - b.x || a.y - b.y)
      beams.push({
        lx: pts[0].x,
        rx: pts[pts.length - 1].x,
        ly: (pts[0].y + pts[1].y) / 2,
        ry: (pts[pts.length - 2].y + pts[pts.length - 1].y) / 2,
      })
    } else if (segs.length === 2 && segs.every((s) => s.kind === 'c')) {
      curves.push({ x0: d.x0, y0: d.y0, x1: d.x1, y1: d.y1 })
    }
  }
  return { stems, beams, curves }
}

/** A filled quadrilateral wider than tall: three lines and a close, or four. A thin rectangle is a ledger line. */
function isBeam(d: Drawing, rect: boolean, w: number, h: number) {
  if (d.type !== 'f' || d.subpaths.length !== 1) return false
  const s = d.subpaths[0]
  if (s.segments.some((g) => g.kind !== 'l') || s.segments.length < 3 || s.segments.length > 4) return false
  const corners = new Set(s.points.map((p) => `${p.x.toFixed(2)},${p.y.toFixed(2)}`))
  if (corners.size !== 4) return false
  if (rect && h < 1) return false
  return w > (3 * h) / 2
}
