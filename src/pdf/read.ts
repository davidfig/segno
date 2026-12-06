/**
 * The notes of one part, bar by bar, from the pages of a PDF exported from notation software. A port of
 * tools/pdf-reader-prototype/vecread.py (see its README for what it handles and why); keep the two in step.
 */
import { Frac, frac, sum } from './fraction'
import { musicFont, smuflOf } from './fonts'
import type { PageContent } from './page'
import { median, roundEven } from './round'
import { readPaths, type Beam, type Box, type Staff, type Stem } from './staves'

// SMuFL code points
const NOTEHEAD = new Map([[0xe0a2, frac(1)], [0xe0a3, frac(1, 2)], [0xe0a4, frac(1, 4)]]) // before beams and flags
const REST = new Map<number, Frac | 'measure'>([
  [0xe4e3, 'measure'], [0xe4e4, frac(1, 2)], [0xe4e5, frac(1, 4)], [0xe4e6, frac(1, 8)], [0xe4e7, frac(1, 16)], [0xe4e8, frac(1, 32)],
])
const CLEF = new Map([[0xe050, 'G'], [0xe07a, 'G'], [0xe062, 'F'], [0xe07c, 'F'], [0xe05c, 'C'], [0xe07b, 'C']])
const ACC = new Map([[0xe260, -1], [0xe261, 0], [0xe262, 1], [0xe263, 2], [0xe264, -2]])
const FLAG = new Map([[0xe240, 1], [0xe241, 1], [0xe242, 2], [0xe243, 2], [0xe244, 3], [0xe245, 3]])
const DOT = 0xe1e7
const BLACK = 0xe0a4
const TIMEDIGIT = new Map(Array.from({ length: 10 }, (_, i) => [0xe080 + i, i]))
const COMMON = 0xe08a
const CUT = 0xe08b
export const STEPS = 'CDEFGAB'
// diatonic number (octave*7 + step) of the pitch each clef marks: G4, F3, C4
const REF: Record<string, number> = { G: 4 * 7 + 4, F: 3 * 7 + 3, C: 4 * 7 + 0 }
const SHARP_ORDER = 'FCGDAEB'
const FLAT_ORDER = 'BEADGCF'

export type Clef = [sign: string, line: number]
/** Diatonic number of the bottom staff line for a clef like ['C', 4]. */
const bottomOf = ([sign, line]: Clef) => REF[sign] - 2 * (line - 1)

/** A music glyph, as SMuFL. */
interface Mark {
  cp: number
  x: number
  y: number
  x0: number
  x1: number
  size: number
}

/** A note or rest in a tuplet: `actual` in the time of `normal` (a triplet is 3 in 2). */
interface InTuplet {
  tuplet?: { actual: number; normal: number; shown: boolean }
  tupletStart?: boolean
  tupletStop?: boolean
}
export interface NoteEvent extends InTuplet {
  kind: 'note'
  x: number
  y: number
  x0: number
  x1: number
  step: string
  octave: number
  alter: number
  dur: Frac
  grace: boolean
  beam: string | null
  chord?: boolean
  tieStart?: boolean
  tieStop?: boolean
  beam1?: string
  beam2?: string
}
export interface RestEvent extends InTuplet {
  kind: 'rest'
  x: number
  x1: number
  dur: Frac
}
export type Event = NoteEvent | RestEvent

export type Attr = ['clef', Clef, number] | ['key', number, number] | ['time', [number, number], number]

export interface Measure {
  page: number
  events: Event[]
  attrs: Attr[]
  warn: string[]
  time: [number, number]
  fifths: number
  endClef: Clef | null
  total: Frac
  expect: Frac
  inferred?: string
  /** Not counted in the bar numbers: a pickup, or the second half of a bar split by a repeat. */
  implicit?: boolean
  /** The first of a multi-bar rest: how many bars it stands for (the rest follow as whole-bar rests). */
  multiRest?: number
  /** Where the bar is in the PDF: its page, and its staff from barline to barline (points, y down). */
  box: { x0: number; x1: number; y0: number; y1: number }
}

/** A line of page text: title, composer, editor, notes, copyright. */
export interface PageMark {
  text: string
  x0: number
  x1: number
  y: number
  size: number
  font: string
  foot: boolean
  justify: 'left' | 'center' | 'right'
  type?: 'title' | 'subtitle' | 'composer' | 'arranger' | 'rights'
}

function musicMarks(page: PageContent): Mark[] {
  const out: Mark[] = []
  const seen = new Set<string>()
  for (const g of page.glyphs) {
    const kind = musicFont(g.font)
    if (kind !== 'smufl' && kind !== 'sonata') continue
    const cp = smuflOf(kind, g.char)
    if (cp === null) continue
    // the same glyph drawn twice in the same place (some programs overprint) is one glyph
    const key = `${cp}:${g.x.toFixed(2)}:${g.y.toFixed(2)}`
    if (seen.has(key)) continue
    seen.add(key)
    out.push({ cp, x: g.x, y: g.y, x0: g.x0, x1: g.x1, size: g.size })
  }
  return out
}

/**
 * Text above the first staff and below the last one: title, composer, editor, notes, copyright. Each piece of text
 * (a run split where the line has a wide gap) becomes one mark, with its position and size.
 */
export function pageMarks(page: PageContent, staves: Staff[]): PageMark[] {
  if (!staves.length) return []
  // a tempo or expression mark can sit just above the first staff, so the header ends 3 staff spaces above it
  const top = staves[0].top - 3 * staves[0].sp
  const bot = staves[staves.length - 1].bot + 3 * staves[staves.length - 1].sp
  const marks: Omit<PageMark, 'justify'>[] = []
  for (const run of page.runs) {
    if (musicFont(run.font) || !run.glyphs.length) continue
    const base = run.glyphs[0].y
    const y0 = Math.min(...run.glyphs.map((g) => g.top))
    if (!(base < top || y0 > bot)) continue
    // split where the line jumps a wide gap: notation software often puts two marks in one run
    const pieces: (typeof run.glyphs)[] = []
    let ink: typeof run.glyphs = []
    for (const g of run.glyphs) {
      if (!g.char.trim()) continue
      if (ink.length && g.x0 - ink[ink.length - 1].x1 > 2 * run.size) {
        pieces.push(ink)
        ink = []
      }
      ink.push(g)
    }
    if (ink.length) pieces.push(ink)
    for (const piece of pieces) {
      const i = run.glyphs.indexOf(piece[0])
      const j = run.glyphs.indexOf(piece[piece.length - 1])
      marks.push({
        text: run.glyphs.slice(i, j + 1).map((g) => g.char).join(''),
        x0: piece[0].x0,
        x1: piece[piece.length - 1].x1,
        y: piece[0].y,
        size: run.size,
        font: run.font,
        foot: y0 > bot,
      })
    }
  }
  const w = page.width
  return marks
    .map((m): PageMark => {
      const mid = (m.x0 + m.x1) / 2
      return { ...m, justify: Math.abs(mid - w / 2) < w * 0.08 ? 'center' : mid < w / 2 ? 'left' : 'right' }
    })
    .sort((a, b) => Number(a.foot) - Number(b.foot) || a.y - b.y || a.x0 - b.x0)
}

/** Name each mark (MusicXML credit-type): the biggest header text is the title, the copyright line is rights. */
export function classifyMarks(marks: PageMark[]): PageMark[] {
  const biggest = Math.max(0, ...marks.filter((m) => !m.foot).map((m) => m.size))
  let titled = false
  for (const m of marks) {
    const t = m.text.toLowerCase()
    if (m.foot) {
      if (['©', 'copyright', 'license', 'licence', 'rights', 'creative commons', 'public domain'].some((k) => t.includes(k))) m.type = 'rights'
    } else if (m.size === biggest && m.justify === 'center' && !titled) {
      m.type = 'title'
      titled = true
    } else if (['ed.', 'edited', 'edition', 'arr', 'transcribed', 'trans.'].some((k) => t.startsWith(k))) {
      m.type = 'arranger'
    } else if (m.justify === 'right') {
      m.type = 'composer'
    } else if (m.justify === 'center') {
      m.type = 'subtitle'
    }
  }
  return marks
}

/** The glyphs that belong to a staff (nearest to it, at its size), sorted left to right, and the full glyph size. */
function staffMarks(st: Staff, marks: Mark[], staves: Staff[]) {
  const center = (st.top + st.bot) / 2
  let mine = marks.filter((g) => {
    if (!(st.x0 - 1 <= g.x && g.x <= st.x1 + 1) || Math.abs(g.y - center) > 9 * st.sp) return false
    const near = staves.reduce((best, s) =>
      Math.abs((s.top + s.bot) / 2 - g.y) / s.sp < Math.abs((best.top + best.bot) / 2 - g.y) / best.sp ? s : best)
    return near === st
  })
  mine.sort((a, b) => a.x - b.x || a.y - b.y)
  // glyph size is proportional to the staff space; drop glyphs drawn for another staff size
  const ratio = median(mine.filter((g) => NOTEHEAD.has(g.cp)).map((g) => g.size / st.sp))
  const full = ratio * st.sp
  if (full) mine = mine.filter((g) => 0.55 * full <= g.size && g.size <= 1.15 * full)
  return { mine, full }
}

const stepOf = (y: number, st: Staff) => roundEven((st.bot - y) / (st.sp / 2))

/** What a page holds for the reader. */
export interface ReadPage {
  number: number
  content: PageContent
  staves: Staff[]
  /** The staves of the part being read. */
  targets: Staff[]
}

/** The part's bars, in order, across the pages. */
export function readMeasures(pages: ReadPage[]): Measure[] {
  const measures: Measure[] = []
  const state: { clef: Clef | null; fifths: number; time: [number, number] } = { clef: null, fifths: 0, time: [4, 4] }
  for (const { number, content, staves, targets } of pages) {
    const gl = musicMarks(content)
    const { stems, beams, curves } = readPaths(content)
    const numbers = tupletNumbers(content, gl)
    for (const st of targets) readStaff(st, number, staves, gl, stems, beams, curves, numbers, state, measures)
  }
  return measures
}

/** A tuplet's number: a digit in an italic text font, or in the music font's tuplet digits. */
interface TupletNumber {
  n: number
  cx: number
  y: number
}

function tupletNumbers(page: PageContent, gl: Mark[]): TupletNumber[] {
  const out: TupletNumber[] = []
  for (const run of page.runs) {
    const text = run.text.trim()
    if (!/^[2-9]$/.test(text) || musicFont(run.font) || !/Ital|Obl/i.test(run.font)) continue
    const g = run.glyphs.find((g) => g.char === text)!
    out.push({ n: Number(text), cx: (g.x0 + g.x1) / 2, y: g.y })
  }
  for (const g of gl) if (g.cp >= 0xe882 && g.cp <= 0xe889) out.push({ n: g.cp - 0xe880, cx: (g.x0 + g.x1) / 2, y: g.y })
  return out
}

/** How many a tuplet of n usually stands for, the likeliest first: 2 in 3, 3 in 2, 4 in 3 (or 6), 5 in 4… */
const NORMAL: Record<number, number[]> = { 2: [3], 3: [2], 4: [3, 6], 5: [4, 6], 6: [4], 7: [4, 8, 6], 8: [6], 9: [8, 6] }

function readStaff(
  st: Staff, pageNumber: number, staves: Staff[], gl: Mark[], stems: Stem[], beams: Beam[], curves: Box[],
  numbers: TupletNumber[], state: { clef: Clef | null; fifths: number; time: [number, number] }, measures: Measure[],
) {
  const { mine, full } = staffMarks(st, gl, staves)
  const sp = st.sp
  const noteheads = mine.filter((g) => NOTEHEAD.has(g.cp))
  let carried: Attr[] = [] // signatures from a bar that held nothing else (before a start-repeat barline)
  for (let i = 0; i < st.bars.length - 1; i++) {
    const bx0 = st.bars[i]
    const bx1 = st.bars[i + 1]
    let inbar = mine.filter((g) => bx0 - 0.5 <= g.x && g.x < bx1 - 0.5)
    const m: Measure = {
      page: pageNumber, events: [], attrs: [], warn: [], time: state.time, fifths: state.fifths, endClef: null,
      total: frac(0), expect: frac(0), box: { x0: bx0, x1: bx1, y0: st.top, y1: st.bot },
    }
    m.attrs.push(...carried)
    carried = []
    // --- attributes: clef, key and time at the start of the bar ---
    const evx = inbar.filter((g) => NOTEHEAD.has(g.cp) || REST.has(g.cp)).map((g) => g.x)
    const firstEventX = evx.length ? Math.min(...evx) : bx1
    const lastEventX = evx.length ? Math.max(...evx) : bx0
    // a time or key signature after the bar's last note is a courtesy for the next line
    inbar = inbar.filter((g) => !((TIMEDIGIT.has(g.cp) || g.cp === COMMON || g.cp === CUT) && g.x > lastEventX && evx.length))
    // a repeat sign's two dots (in the middle two spaces, at a barline) aren't augmentation dots
    const repeatDot = (g: Mark) => g.cp === DOT && (g.x - bx0 < 2.5 * sp || bx1 - g.x < 2.5 * sp) &&
      [3, 5].includes(roundEven((st.bot - g.y) / (sp / 2))) &&
      inbar.some((o) => o !== g && o.cp === DOT && Math.abs(o.x - g.x) < 0.3 && Math.abs(Math.abs(o.y - g.y) - sp) < 0.2 * sp)
    inbar = inbar.filter((g) => !repeatDot(g))
    const keyAcc: Mark[] = []
    const tdig: Mark[] = []
    for (const g of inbar) {
      const cp = g.cp
      if (CLEF.has(cp)) {
        const line = roundEven((st.bot - g.y) / sp) + 1 // the clef's origin sits on its line
        state.clef = [CLEF.get(cp)!, line]
        m.attrs.push(['clef', state.clef, g.x])
      } else if (ACC.has(cp) && g.x < firstEventX) {
        // an accidental with no notehead just to its right is part of a key signature
        const owner = noteheads.some((n) => 0 < n.x - g.x && n.x - g.x < 3.2 * sp && Math.abs(n.y - g.y) < sp * 0.3)
        if (!owner) keyAcc.push(g)
      } else if (TIMEDIGIT.has(cp) && st.top - sp < g.y && g.y < st.bot + sp) {
        // (a digit above the staff is a multi-bar rest's count, not a time signature)
        tdig.push(g)
      } else if (cp === COMMON || cp === CUT) {
        state.time = cp === COMMON ? [4, 4] : [2, 2]
        m.attrs.push(['time', state.time, g.x])
      }
    }
    if (keyAcc.length && keyAcc.every((g) => g.x < firstEventX)) {
      const signs = new Set(keyAcc.map((g) => ACC.get(g.cp)!))
      if (signs.size === 1 && signs.has(0)) state.fifths = 0
      else if ([...signs].every((s) => s === 1)) state.fifths = keyAcc.length
      else if ([...signs].every((s) => s === -1)) state.fifths = -keyAcc.length
      m.attrs.push(['key', state.fifths, keyAcc[0].x])
    }
    if (tdig.length) {
      tdig.sort((a, b) => a.y - b.y)
      const upper = tdig.filter((g) => g.y < (st.top + st.bot) / 2 + 0.1)
      const lower = tdig.filter((g) => !upper.includes(g))
      const digits = (gs: Mark[]) => Number([...gs].sort((a, b) => a.x - b.x).map((g) => TIMEDIGIT.get(g.cp)).join('') || 4)
      state.time = [digits(upper), digits(lower)]
      m.attrs.push(['time', state.time, tdig[0].x])
    }
    m.time = state.time
    m.fifths = state.fifths
    // --- events in x order; clef changes mid-bar apply from their x ---
    const clefAt = m.attrs.filter((a): a is ['clef', Clef, number] => a[0] === 'clef').map((a) => [a[2], a[1]] as const)
    const startClef = measures.length ? measures[measures.length - 1].endClef : state.clef
    const clefFor = (x: number) => {
      let c = startClef
      for (const [cx, cc] of clefAt) if (cx < x) c = cc
      return c
    }
    const barAlter = new Map<string, number>()
    const keyAlter = new Map<string, number>()
    const f = state.fifths
    for (const k of f > 0 ? SHARP_ORDER.slice(0, f) : FLAT_ORDER.slice(0, -f)) keyAlter.set(k, f > 0 ? 1 : -1)
    const heads = inbar.filter((g) => NOTEHEAD.has(g.cp)).sort((a, b) => a.x - b.x)
    const rests = inbar.filter((g) => REST.has(g.cp))
    const events: Event[] = []
    for (const h of heads) {
      const grace = Boolean(full) && h.size < full * 0.8
      const clef = clefFor(h.x)
      if (!clef) continue // no clef yet: not music this reader can place
      const dn = bottomOf(clef) + stepOf(h.y, st)
      const step = STEPS[((dn % 7) + 7) % 7]
      const octave = Math.floor(dn / 7)
      const acc = inbar.filter((g) => ACC.has(g.cp) && 0 < h.x - g.x && h.x - g.x < 3.2 * sp && Math.abs(g.y - h.y) < sp * 0.3)
      let alter: number
      if (acc.length) {
        alter = ACC.get(acc[acc.length - 1].cp)!
        barAlter.set(`${step}${octave}`, alter)
      } else {
        alter = barAlter.get(`${step}${octave}`) ?? keyAlter.get(step) ?? 0
      }
      const base = NOTEHEAD.get(h.cp)!
      // stem: a thin vertical line touching the head's left or right edge
      const hx0 = h.x0
      const hx1 = h.x1
      const touching = stems.filter((v) => (Math.abs(v.x - hx0) < 0.6 || Math.abs(v.x - hx1) < 0.6) && v.y0 - 0.3 * sp <= h.y && h.y <= v.y1 + 0.3 * sp)
      let nbeam = 0
      let beamId: string | null = null
      if (touching.length && h.cp === BLACK) {
        const v = touching.reduce((best, s) => (s.y1 - s.y0 > best.y1 - best.y0 ? s : best))
        const up = Math.abs(v.y1 - h.y) < Math.abs(v.y0 - h.y)
        const tip = up ? v.y0 : v.y1
        const sgn = up ? 1 : -1
        for (const b of beams) {
          if (!(b.lx - 0.5 <= v.x && v.x <= b.rx + 0.5)) continue
          const cy = b.ly + (b.ry - b.ly) * (b.rx > b.lx ? (v.x - b.lx) / (b.rx - b.lx) : 0)
          const off = (cy - tip) * sgn
          if (-0.6 * sp <= off && off <= 2.6 * sp) {
            nbeam++
            if (Math.abs(cy - tip) < 0.6 * sp) beamId = `${b.lx.toFixed(1)},${b.ly.toFixed(1)}`
          }
        }
        const flags = inbar.filter((g) => FLAG.has(g.cp) && Math.abs(g.x - v.x) < 1.0)
        if (flags.length) nbeam = Math.max(nbeam, FLAG.get(flags[0].cp)!)
      }
      let dur = base.mul(frac(1, 2 ** nbeam))
      // (the other head of a second, beside this one, is the same chord)
      const later = heads.filter((n) => n.x > h.x + 0.5 * sp &&
        !(Math.abs(Math.abs(n.y - h.y) - sp / 2) < 0.2 * sp && n.x - h.x < 1.4 * (h.x1 - h.x0))).map((n) => n.x)
      const nxt = later.length ? Math.min(...later) : 1e9
      const dots = inbar.some((g) => g.cp === DOT && 0 < g.x - hx1 && g.x - hx1 < 3.5 * sp && g.x < nxt && Math.abs(g.y - h.y) < 1.1 * sp)
      if (dots) dur = dur.mul(frac(3, 2))
      events.push({ kind: 'note', x: h.x, y: h.y, x0: h.x0, x1: h.x1, step, octave, alter, dur, grace, beam: beamId })
    }
    for (const r of rests) {
      const rd = REST.get(r.cp)!
      let d = rd === 'measure' ? frac(state.time[0], state.time[1]) : rd
      // a rest's dot sits beside it at about its height; a staccato (the same glyph in Sonata fonts) sits over a head
      const dot = inbar.some((g) => g.cp === DOT && 0 < g.x - r.x1 && g.x - r.x1 < 2 * sp && Math.abs(g.y - r.y) < 1.5 * sp &&
        !heads.some((h) => h.x0 - 0.5 <= g.x && g.x <= h.x1 + 0.5))
      if (dot) d = d.mul(frac(3, 2))
      events.push({ kind: 'rest', x: r.x, x1: r.x1, dur: d })
    }
    events.sort((a, b) => a.x - b.x)
    // chord notes share an x, except a second, whose heads sit side by side
    const dn = (e: NoteEvent) => e.octave * 7 + STEPS.indexOf(e.step)
    events.forEach((e, k) => {
      const prev = events[k - 1]
      if (!k || e.kind !== 'note' || prev.kind !== 'note') return
      const second = !e.grace && !prev.grace && e.dur.eq(prev.dur) && Math.abs(dn(e) - dn(prev)) === 1 &&
        e.x - prev.x < 1.4 * (prev.x1 - prev.x0)
      if (Math.abs(e.x - prev.x) < 0.5 * sp || second) e.chord = true
    })
    // ties: a curve whose ends sit on two consecutive notes of the same pitch
    const notes = events.filter((e): e is NoteEvent => e.kind === 'note')
    for (let k = 0; k + 1 < notes.length; k++) {
      const a = notes[k]
      const b = notes[k + 1]
      if (a.step !== b.step || a.octave !== b.octave || a.alter !== b.alter) continue
      for (const c of curves) {
        if (Math.abs(c.x0 - a.x1) < 1.5 * sp && Math.abs(c.x1 - b.x0) < 1.5 * sp && Math.abs((c.y0 + c.y1) / 2 - a.y) < 2 * sp) {
          a.tieStart = true
          b.tieStop = true
        }
      }
    }
    const counted = () => sum(events.filter((e) => !(e.kind === 'note' && (e.chord || e.grace))).map((e) => e.dur))
    let expect = frac(...state.time)
    // marked tuplets: a number just above or below the staff, centred on as many notes and rests as it says
    const timed = events.filter((e) => !(e.kind === 'note' && (e.chord || e.grace)))
    const mid = (e: Event) => (e.kind === 'note' ? (e.x0 + e.x1) / 2 : (e.x + e.x1) / 2)
    const marked: { group: Event[]; n: number; normal: number }[] = []
    for (const num of numbers) {
      if (num.cx < bx0 || num.cx >= bx1 || !((num.y < st.top && num.y > st.top - 5 * sp) || (num.y > st.bot && num.y < st.bot + 5 * sp))) continue
      let best: Event[] | null = null
      let off = 1.5 * sp
      for (let k = 0; k + num.n <= timed.length; k++) {
        const group = timed.slice(k, k + num.n)
        const d = Math.abs((mid(group[0]) + mid(group[group.length - 1])) / 2 - num.cx)
        if (d < off && !group.some((e) => marked.some((t) => t.group.includes(e)))) (best = group), (off = d)
      }
      if (best) marked.push({ group: best, n: num.n, normal: (NORMAL[num.n] ?? [2 ** Math.floor(Math.log2(num.n))])[0] })
    }
    if (marked.length) {
      const sumWith = (pick: number[]) => sum(timed.map((e) => {
        const t = marked.findIndex((t) => t.group.includes(e))
        return t < 0 ? e.dur : e.dur.mul(frac(pick[t], marked[t].n))
      }))
      // each tuplet's likeliest value, unless another one is what makes the bar add up
      const pick = marked.map((t) => t.normal)
      if (!sumWith(pick).eq(expect)) {
        marked.forEach((t, i) => {
          for (const alt of NORMAL[t.n] ?? []) {
            const tryPick = pick.map((p, j) => (j === i ? alt : p))
            if (sumWith(tryPick).eq(expect)) pick[i] = alt
          }
        })
      }
      marked.forEach((t, i) => {
        for (const e of t.group) {
          e.dur = e.dur.mul(frac(pick[i], t.n))
          e.tuplet = { actual: t.n, normal: pick[i], shown: true }
        }
        t.group[0].tupletStart = t.group[t.group.length - 1].tupletStop = true
      })
    }
    // unmarked triplets: beamed groups of three equal notes that overfill the bar
    let total = counted()
    if (total.cmp(expect) > 0 && measures.length) {
      const groups = new Map<string, NoteEvent[]>()
      for (const e of notes) {
        if (!e.beam || e.chord || e.tuplet) continue
        if (!groups.has(e.beam)) groups.set(e.beam, [])
        groups.get(e.beam)!.push(e)
      }
      const trip = [...groups.values()].filter((g) => g.length === 3 && new Set(g.map((e) => e.dur.key)).size === 1)
      const fixed = total.sub(sum(trip.map((g) => g[0].dur))) // each triplet group shrinks by one note's value
      if (trip.length && fixed.eq(expect)) {
        for (const g of trip) {
          for (const e of g) {
            e.dur = e.dur.mul(frac(2, 3))
            e.tuplet = { actual: 3, normal: 2, shown: false }
          }
          g[0].tupletStart = g[g.length - 1].tupletStop = true
        }
        m.inferred = `${trip.length} unmarked triplet group(s)`
      }
    }
    m.events = events
    m.endClef = clefFor(bx1 + 1)
    if (!events.length) {
      // a multi-bar rest: an empty bar with its count above the staff, in time-signature digits
      const count = inbar.filter((g) => TIMEDIGIT.has(g.cp) && st.top - 4 * sp < g.y && g.y <= st.top - sp)
      const n = Number(count.sort((a, b) => a.x - b.x).map((g) => TIMEDIGIT.get(g.cp)).join(''))
      if (n > 1) {
        const whole = frac(...state.time)
        const rest = (): Event => ({ kind: 'rest', x: bx0, x1: bx0, dur: whole })
        m.events = [rest()]
        m.total = m.expect = whole
        m.multiRest = n
        m.inferred = `multi-bar rest of ${n}`
        measures.push(m)
        for (let k = 1; k < n; k++) {
          measures.push({ ...m, attrs: [], events: [rest()], inferred: undefined, multiRest: undefined })
        }
        continue
      }
      // only signatures: before a start-repeat barline they belong to the next bar; at the end of a line they're a
      // courtesy for the next one (which still changes the key or time from here on)
      if (m.attrs.length) {
        if (i < st.bars.length - 2) carried = m.attrs
        continue
      }
    }
    total = counted()
    expect = frac(...state.time)
    m.total = total
    m.expect = expect
    const prev = measures[measures.length - 1]
    if (!events.length) m.warn.push('empty')
    else if (measures.length === 0 && total.cmp(expect) < 0) m.implicit = true // a pickup
    else if (prev && !prev.implicit && total.cmp(expect) < 0 && prev.total.cmp(prev.expect) < 0 && prev.total.add(total).eq(expect) &&
             prev.events.length && prev.warn.length === 1) {
      // one bar split in two (by a repeat sign): together they're whole
      prev.warn = []
      prev.inferred = m.inferred = 'one bar, split by a repeat'
      m.implicit = true
    } else if (!total.eq(expect)) m.warn.push(`duration ${total} != ${expect}`)
    measures.push(m)
  }
}
