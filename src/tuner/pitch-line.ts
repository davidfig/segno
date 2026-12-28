/**
 * The pitch line: the last few seconds of a player's pitch, moving left as they play. The line across the middle is
 * the note itself, and the player's line drifts above it when they go sharp and below it when they go flat, so a long
 * note can be steered while it lasts. It shows where the pitch is and doesn't grade it.
 */
export interface Point {
  /** performance.now() seconds */
  t: number
  midi: number
  cents: number
}

const SECONDS = 8 // a whole note at ♩ = 60, the rest after it, and some more
const MOST = 1000 // readings kept: some 47 come a second
const BREAK = 0.15 // seconds without a reading that break the line
const BRIEF = 0.2 // seconds: a run this short (a crack, a note passed through) is drawn faintly
const NEAR_RANGE = 50 // cents from the middle to the top…
const FAR_RANGE = 100 // …when what's in view goes further
const GUTTER = 40 // px at the left for the note's name and which way is sharp
const AHEAD = 40 // px at the right for how far off the note is now
const INK = '#2a251f'
const MUTED = '#6b6256'
const TEAL = '#2f8f8a'

/** One note's stretch of the line. */
export interface Run {
  points: Point[]
  brief: boolean
}

/** The notes in `history` in turn; the last one is brief only once it is over at `now`. */
export function runsOf(history: Point[], now: number): Run[] {
  const runs: Run[] = []
  let from = 0
  for (let i = 1; i <= history.length; i++) {
    const q = history[i - 1]
    if (i < history.length && history[i].midi === q.midi && history[i].t - q.t < BREAK) continue
    const over = i < history.length || now - q.t > BREAK
    runs.push({ points: history.slice(from, i), brief: over && q.t - history[from].t < BRIEF })
    from = i
  }
  return runs
}

export class PitchLine {
  private history: Point[] = []
  private canvas: HTMLCanvasElement
  /** A sounding note's name, as the player reads it. */
  private name: (midi: number) => string
  private inTune: number

  constructor(canvas: HTMLCanvasElement, name: (midi: number) => string, inTune: number) {
    this.canvas = canvas
    this.name = name
    this.inTune = inTune
  }

  add(point: Point) {
    this.history.push(point)
    // (trimmed here too, in one go: nothing is drawn while the page is hidden)
    if (this.history.length > MOST) this.history.splice(0, this.history.length - MOST)
  }

  clear() {
    this.history = []
  }

  /** `now` in performance.now() seconds; `sounding`, whether the last note still is. */
  draw(now: number, sounding: boolean) {
    const { canvas, history, inTune } = this
    const dpr = window.devicePixelRatio || 1
    const w = Math.round(canvas.clientWidth * dpr)
    const h = Math.round(canvas.clientHeight * dpr)
    if (!w || !h) return
    if (canvas.width !== w || canvas.height !== h) Object.assign(canvas, { width: w, height: h })
    const g = canvas.getContext('2d')!
    g.clearRect(0, 0, w, h)

    while (history.length && history[0].t < now - SECONDS) history.shift()
    const runs = runsOf(history, now)
    const furthest = Math.max(0, ...runs.filter((r) => !r.brief).flatMap((r) => r.points.map((p) => Math.abs(p.cents))))
    const range = furthest > NEAR_RANGE ? FAR_RANGE : NEAR_RANGE
    const pad = 5 * dpr
    const left = GUTTER * dpr
    const right = w - AHEAD * dpr
    const x = (t: number) => right - ((now - t) / SECONDS) * (right - left)
    const y = (cents: number) => h / 2 - (Math.max(-range, Math.min(range, cents)) / range) * (h / 2 - pad)

    // the in-tune band, the note itself, and half way to the top and bottom
    g.fillStyle = 'rgba(47, 143, 138, 0.16)'
    g.fillRect(left, y(inTune), right - left, y(-inTune) - y(inTune))
    g.fillStyle = 'rgba(40, 36, 30, 0.1)'
    for (const c of [-range / 2, range / 2]) g.fillRect(left, Math.round(y(c)) - dpr / 2, right - left, dpr)
    g.fillStyle = 'rgba(40, 36, 30, 0.45)'
    g.fillRect(left, Math.round(h / 2) - dpr / 2, right - left, dpr)

    const last = history[history.length - 1]
    g.textAlign = 'right'
    g.textBaseline = 'middle'
    g.font = `${11 * dpr}px system-ui, sans-serif`
    g.fillStyle = MUTED
    g.fillText('sharp', left - 5 * dpr, 9 * dpr)
    g.fillText('flat', left - 5 * dpr, h - 9 * dpr)
    if (last) {
      g.font = `600 ${15 * dpr}px system-ui, sans-serif`
      g.fillStyle = INK
      g.fillText(this.name(last.midi), left - 5 * dpr, h / 2)
    }

    g.save()
    g.beginPath()
    g.rect(left, 0, w - left, h)
    g.clip()
    g.lineJoin = g.lineCap = 'round'
    for (const { points, brief } of runs) {
      g.lineWidth = (brief ? 1.5 : 3) * dpr
      g.globalAlpha = brief ? 0.35 : 1
      // teal where it was in tune, a stroke for each stretch of one colour
      for (let a = 0; a < points.length; ) {
        const tuned = Math.abs(points[a].cents) <= inTune
        let b = a + 1
        while (b < points.length && Math.abs(points[b].cents) <= inTune === tuned) b++
        g.strokeStyle = tuned ? TEAL : INK
        g.beginPath()
        const start = points[Math.max(0, a - 1)]
        g.moveTo(x(start.t), y(start.cents))
        for (let k = a; k < b; k++) g.lineTo(x(points[k].t), y(points[k].cents))
        if (points.length === 1) g.lineTo(x(start.t) + dpr, y(start.cents))
        g.stroke()
        a = b
      }
      if (brief) continue
      // each note's name where it began, along the bottom
      g.textAlign = 'left'
      g.font = `${10 * dpr}px system-ui, sans-serif`
      g.fillStyle = MUTED
      g.fillText(this.name(points[0].midi), Math.max(left, x(points[0].t)) + 2 * dpr, h - 9 * dpr)
    }
    g.globalAlpha = 1
    if (last && sounding) {
      // where the pitch is now
      const tuned = Math.abs(last.cents) <= inTune
      const at = y(last.cents)
      g.fillStyle = tuned ? TEAL : INK
      g.beginPath()
      g.arc(x(last.t), at, 5 * dpr, 0, Math.PI * 2)
      g.fill()
      const cents = Math.round(last.cents)
      g.textAlign = 'left'
      g.font = `600 ${13 * dpr}px system-ui, sans-serif`
      g.fillText(cents ? `${cents > 0 ? '+' : '−'}${Math.abs(cents)}` : '0', right + 9 * dpr, Math.max(9 * dpr, Math.min(h - 9 * dpr, at)))
    }
    g.restore()
  }
}
