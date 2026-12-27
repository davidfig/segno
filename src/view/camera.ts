/**
 * The view onto the music: world (Verovio units) → CSS pixels.
 *
 * Reading works like a music stand: the pages sit side by side and the view shows one page, or a two-page spread
 * when the screen is wide enough. Turn pages with the arrow keys, Page Up/Down, Space (page-turn pedals send these),
 * a tap near the left or right edge, a horizontal swipe, or a scroll. Each turn moves a whole spread, like turning
 * the leaf of a book; the pages not being read are faded (see main.ts).
 *
 * Zoom with a pinch (touch or trackpad) or ctrl/⌘ + wheel, about the fingers or cursor; while zoomed, drag and scroll
 * pan freely. Turning a page, or Escape, fits the pages to the view again.
 */

export interface PageRect {
  x: number
  y: number
  width: number
  height: number
}

/** CSS px of the view kept clear of the pages. */
export interface Insets {
  top: number
  left: number
}

const MARGIN = 24 // CSS px around the fitted pages
const TURN_MS = 260
const TAP_EDGE = 0.3 // fraction of the pages' room at each side that turns the page on a tap
const SWIPE_TURN = 40 // px a slow swipe must travel to turn
const FLICK_SPEED = 0.25 // px/ms: a quicker flick turns however short it is (past the tap slop)
const WHEEL_TURN = 30 // px of scroll that turns a page
const WHEEL_QUIET_MS = 220 // a scroll gesture (with its inertia) turns at most one page

export class Camera {
  scale = 0.05
  x = 0 // CSS px offset of world origin
  y = 0
  width = 1
  height = 1
  /** What something beside or above the pages takes of the view (the dock): they are fitted in the rest. */
  private insets: Insets = { top: 0, left: 0 }
  minScale = 0.004
  maxScale = 2
  onChange: () => void = () => {}
  /** Called when the view goes in or out of fit (zoomed or panned away from the pages). */
  onFitChange: (fitted: boolean) => void = () => {}

  /** First page shown. */
  page = 0
  /** The page being read, of those shown: the one kept in view when a change of size turns a spread into one page. */
  reading = 0
  /** Pages shown at once: 1, or 2 for a spread. */
  spread = 1
  private _fitted = false

  private pages: PageRect[] = []
  private pointers = new Map<number, { x: number; y: number }>()
  private pinch: { distance: number; scale: number; wx: number; wy: number } | null = null
  private press: {
    x: number
    y: number
    time: number
    startX: number
    moved: boolean
    /** Smoothed horizontal speed, px/ms, for flicks. */
    vx: number
    lastX: number
    lastTime: number
  } | null = null
  /** A quick tap that didn't move, in view pixels: returns true when it was used, so it doesn't turn the page. */
  onTap: ((x: number, y: number) => boolean) | null = null
  private wheelTotal = 0
  private wheelTurned = false
  private wheelTimer = 0
  private animation = 0

  constructor(private element: HTMLElement) {
    element.addEventListener('wheel', (e) => this.wheel(e), { passive: false })
    element.addEventListener('pointerdown', (e) => this.down(e))
    element.addEventListener('pointermove', (e) => this.move(e))
    element.addEventListener('pointerup', (e) => this.up(e))
    element.addEventListener('pointercancel', (e) => this.up(e))
    window.addEventListener('keydown', (e) => this.key(e))
    // Safari trackpad pinch
    element.addEventListener('gesturestart', (e) => e.preventDefault())
  }

  /** True while the view shows the current pages fitted, as opposed to zoomed or panned freely. */
  get fitted() {
    return this._fitted
  }

  private set fitted(value: boolean) {
    if (value === this._fitted) return
    this._fitted = value
    this.onFitChange(value)
  }

  /** Fit the pages in view again after zooming or panning. */
  reset() {
    this.turn(0)
  }

  resize(width: number, height: number) {
    this.width = width
    this.height = height
    if (this.fitted) this.showPage(this.reading, false)
    else this.onChange()
  }

  /** Keep the top and left of the view clear of the pages, while they are fitted. */
  setInsets(insets: Insets, animate = true) {
    if (insets.top === this.insets.top && insets.left === this.insets.left) return
    this.insets = insets
    if (this.fitted) this.showPage(this.reading, animate)
  }

  /** How the spread holding page `index` fits the view with that much of it kept clear. */
  fit(insets: Insets, index = this.reading): { scale: number; x: number; y: number; spread: number } {
    if (!this.pages.length) return { scale: this.scale, x: this.x, y: this.y, spread: this.spread }
    const spread = this.chooseSpread(insets)
    const clamped = Math.max(0, Math.min(index, this.pages.length - 1))
    const page = clamped - (clamped % spread)
    const shown = this.pages.slice(page, page + spread)
    // frame a full spread even when the last one is a single page, so the page doesn't jump in size or place
    const first = this.pages[0]
    const template = this.pages[spread - 1]
    const x0 = shown[0].x
    const x1 = x0 + template.x + template.width - first.x
    const y0 = Math.min(...shown.map((p) => p.y))
    const y1 = Math.max(...shown.map((p) => p.y + p.height))
    const scale = this.fitScale(x1 - x0, y1 - y0, insets)
    return {
      scale,
      x: insets.left + (this.width - insets.left - (x1 - x0) * scale) / 2 - x0 * scale,
      y: insets.top + (this.height - insets.top - (y1 - y0) * scale) / 2 - y0 * scale,
      spread,
    }
  }

  /** Set the pages to read and show the first. */
  setPages(pages: PageRect[]) {
    this.pages = pages
    this.showPage(0, false)
  }

  /** The same pages with more after them: the view stays where it is. */
  extendPages(pages: PageRect[]) {
    this.pages = pages
  }

  /**
   * Fit the spread holding page `index` to the view. Spreads start on pages 1, 3, 5… (0, 2, 4… here), like a book
   * opened flat; a last page on its own sits on the left at the same size.
   */
  showPage(index: number, animate = true) {
    if (!this.pages.length) return
    const target = this.fit(this.insets, index)
    this.spread = target.spread
    this.reading = Math.max(0, Math.min(index, this.pages.length - 1))
    this.page = this.reading - (this.reading % this.spread)
    this.fitted = true
    const { scale, x, y } = target
    if (animate) this.animateTo({ scale, x, y })
    else {
      cancelAnimationFrame(this.animation)
      Object.assign(this, { scale, x, y })
      this.onChange()
    }
  }

  /** Move by `delta` spreads from the pages in view. */
  turn(delta: number) {
    const page = this.currentPage()
    this.showPage(delta || page !== this.page ? page + delta * this.spread : this.reading)
  }

  /** Whether page `index` is in the spread being read. */
  isCurrent(index: number) {
    return index >= this.page && index < this.page + this.spread
  }

  /** The spread being read: the fitted one, or after zooming, the one still in view (else the page panned to). */
  private currentPage() {
    if (this.fitted) return this.page
    const inView = this.pageInView()
    return inView >= this.page && inView < this.page + this.spread ? this.page : inView
  }

  toWorld(px: number, py: number): [number, number] {
    return [(px - this.x) / this.scale, (py - this.y) / this.scale]
  }

  zoomAt(px: number, py: number, factor: number) {
    cancelAnimationFrame(this.animation)
    const [wx, wy] = this.toWorld(px, py)
    this.scale = Math.min(this.maxScale, Math.max(this.minScale, this.scale * factor))
    this.x = px - wx * this.scale
    this.y = py - wy * this.scale
    this.fitted = false
    this.onChange()
  }

  private fitScale(w: number, h: number, insets: Insets) {
    const room = (px: number) => Math.max(1, px - MARGIN * 2)
    return Math.min(this.maxScale, room(this.width - insets.left) / w, room(this.height - insets.top) / h)
  }

  /**
   * Two pages when they'd be drawn nearly as large as one alone (a landscape screen), else one. Beside something else
   * they must be as large: the music keeps its size, and the second page waits for its turn.
   */
  private chooseSpread(insets: Insets) {
    if (this.pages.length < 2) return 1
    const [a, b] = this.pages
    const one = this.fitScale(a.width, a.height, insets)
    const two = this.fitScale(b.x + b.width - a.x, Math.max(a.height, b.height), insets)
    return two >= one * (insets.left ? 0.98 : 0.85) ? 2 : 1
  }

  /** The page under the middle of the view, or the nearest one. */
  private pageInView() {
    const [cx] = this.toWorld(this.width / 2, this.height / 2)
    let best = 0
    let bestDistance = Infinity
    this.pages.forEach((p, i) => {
      const d = cx < p.x ? p.x - cx : cx > p.x + p.width ? cx - p.x - p.width : 0
      if (d < bestDistance) [best, bestDistance] = [i, d]
    })
    return best
  }

  private animateTo(target: { x: number; y: number; scale: number }) {
    cancelAnimationFrame(this.animation)
    const from = { x: this.x, y: this.y, scale: this.scale }
    const start = performance.now()
    const step = (now: number) => {
      const t = Math.min(1, (now - start) / TURN_MS)
      const k = 1 - (1 - t) ** 3
      // interpolate the zoom in log space so it feels even
      this.scale = from.scale * (target.scale / from.scale) ** k
      this.x = from.x + (target.x - from.x) * k
      this.y = from.y + (target.y - from.y) * k
      this.onChange()
      if (t < 1) this.animation = requestAnimationFrame(step)
    }
    this.animation = requestAnimationFrame(step)
  }

  private key(e: KeyboardEvent) {
    const typing = e.target instanceof Element && e.target.closest('input, textarea, select, button, [contenteditable]')
    if (typing || e.metaKey || e.ctrlKey || e.altKey) return
    let delta = 0
    if (e.key === 'ArrowRight' || e.key === 'ArrowDown' || e.key === 'PageDown') delta = 1
    else if (e.key === 'ArrowLeft' || e.key === 'ArrowUp' || e.key === 'PageUp') delta = -1
    else if (e.key === ' ') delta = e.shiftKey ? -1 : 1
    else if (e.key === 'Home') return e.preventDefault(), this.showPage(0)
    else if (e.key === 'End') return e.preventDefault(), this.showPage(this.pages.length)
    else if (e.key === 'Escape') return this.reset()
    else return
    e.preventDefault()
    this.turn(delta)
  }

  private local(e: { clientX: number; clientY: number }): [number, number] {
    const r = this.element.getBoundingClientRect()
    return [e.clientX - r.left, e.clientY - r.top]
  }

  private wheel(e: WheelEvent) {
    e.preventDefault()
    const [px, py] = this.local(e)
    const lineScale = e.deltaMode === 1 ? 16 : e.deltaMode === 2 ? this.height : 1
    if (e.ctrlKey || e.metaKey) {
      this.zoomAt(px, py, Math.exp(-e.deltaY * lineScale * 0.01))
    } else if (this.fitted) {
      // one scroll gesture turns one page, whichever way it mostly goes
      clearTimeout(this.wheelTimer)
      this.wheelTimer = window.setTimeout(() => ((this.wheelTotal = 0), (this.wheelTurned = false)), WHEEL_QUIET_MS)
      if (this.wheelTurned) return
      const d = Math.abs(e.deltaX) > Math.abs(e.deltaY) ? e.deltaX : e.deltaY
      this.wheelTotal += d * lineScale
      if (Math.abs(this.wheelTotal) >= WHEEL_TURN) {
        this.wheelTurned = true
        this.turn(Math.sign(this.wheelTotal))
      }
    } else {
      this.x -= e.deltaX * lineScale
      this.y -= e.deltaY * lineScale
      this.onChange()
    }
  }

  private down(e: PointerEvent) {
    this.element.setPointerCapture(e.pointerId)
    this.pointers.set(e.pointerId, { x: e.clientX, y: e.clientY })
    this.element.classList.add('dragging')
    if (this.pointers.size === 1) {
      cancelAnimationFrame(this.animation)
      const time = performance.now()
      this.press = { x: e.clientX, y: e.clientY, time, startX: this.x, moved: false, vx: 0, lastX: e.clientX, lastTime: time }
    } else {
      this.press = null
    }
    if (this.pointers.size === 2) this.startPinch()
  }

  private move(e: PointerEvent) {
    const last = this.pointers.get(e.pointerId)
    if (!last) return
    if (this.pointers.size === 1) {
      const press = this.press
      if (press) {
        if (Math.hypot(e.clientX - press.x, e.clientY - press.y) > 8) press.moved = true
        const now = performance.now()
        const dt = now - press.lastTime
        if (dt > 0) {
          const k = Math.min(1, dt / 50) // weigh the last ~50 ms
          press.vx += ((e.clientX - press.lastX) / dt - press.vx) * k
          press.lastX = e.clientX
          press.lastTime = now
        }
      }
      this.x += e.clientX - last.x
      // while fitted, a drag is a page swipe: it only moves sideways
      if (!this.fitted) this.y += e.clientY - last.y
      this.pointers.set(e.pointerId, { x: e.clientX, y: e.clientY })
      this.onChange()
      return
    }
    this.pointers.set(e.pointerId, { x: e.clientX, y: e.clientY })
    if (this.pinch && this.pointers.size === 2) {
      const [a, b] = [...this.pointers.values()]
      const distance = Math.hypot(a.x - b.x, a.y - b.y)
      const [cx, cy] = this.local({ clientX: (a.x + b.x) / 2, clientY: (a.y + b.y) / 2 })
      this.scale = Math.min(this.maxScale, Math.max(this.minScale, (this.pinch.scale * distance) / this.pinch.distance))
      this.x = cx - this.pinch.wx * this.scale
      this.y = cy - this.pinch.wy * this.scale
      this.fitted = false
      this.onChange()
    }
  }

  private up(e: PointerEvent) {
    const press = this.pointers.size === 1 ? this.press : null
    this.pointers.delete(e.pointerId)
    if (this.pointers.size < 2) this.pinch = null
    if (this.pointers.size === 2) this.startPinch()
    if (this.pointers.size === 0) this.element.classList.remove('dragging')
    if (press && !press.moved && e.type !== 'pointercancel' && performance.now() - press.time <= 400 && this.onTap) {
      const [px, py] = this.local(e)
      if (this.onTap(px, py)) {
        this.press = null
        return
      }
    }
    if (!press || !this.fitted || e.type === 'pointercancel') return
    this.press = null
    if (!press.moved) {
      if (performance.now() - press.time > 400) return
      const [px] = this.local(e)
      const across = (px - this.insets.left) / (this.width - this.insets.left) // of the room the pages have
      if (across < TAP_EDGE) this.turn(-1)
      else if (across > 1 - TAP_EDGE) this.turn(1)
      return
    }
    const dx = this.x - press.startX
    // a pause before letting go cancels a flick
    const vx = performance.now() - press.lastTime > 80 ? 0 : press.vx
    if (Math.abs(vx) > FLICK_SPEED && Math.sign(vx) === Math.sign(dx)) this.turn(-Math.sign(vx))
    else if (Math.abs(dx) > SWIPE_TURN) this.turn(-Math.sign(dx))
    else this.showPage(this.reading) // not far enough: settle back
  }

  private startPinch() {
    const [a, b] = [...this.pointers.values()]
    const [cx, cy] = this.local({ clientX: (a.x + b.x) / 2, clientY: (a.y + b.y) / 2 })
    const [wx, wy] = this.toWorld(cx, cy)
    this.pinch = { distance: Math.max(1, Math.hypot(a.x - b.x, a.y - b.y)), scale: this.scale, wx, wy }
  }
}
