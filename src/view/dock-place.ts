/**
 * Where the dock goes (the pinned dialogs, `ui/dialog.ts`), so the music keeps its size and nothing sits on it: in the
 * first of these places that leaves the pages as large as they are without it.
 *
 * - `side`: a column on the left, with the pages moved over into the room beside it (most landscape screens).
 * - `wide`: two columns there, for dialogs that one hasn't the height for.
 * - `paper`: over the blank paper below the last line, for a study that ends partway down its page.
 * - `top`: above the pages (a phone held upright, where the page's width sets its size).
 *
 * - `tight`: one column after all, each dialog with its main controls first and the rest a scroll away.
 *
 * Where none of them does (a full page on an upright tablet), the one that leaves the pages largest.
 */
import { onDockChange, pinnedDialogs } from '../ui/dialog'
import type { Scene } from '../layout/scene'
import type { Camera, Insets } from './camera'

type Dock = 'side' | 'wide' | 'paper' | 'top' | 'tight'
const DOCKS: Dock[] = ['side', 'wide', 'paper', 'top', 'tight']
const NONE: Insets = { top: 0, left: 0 }
const SAME = 0.99 // pages this near their size without the card count as kept
const GROWS = 32 // CSS px a later card may be taller by: blank paper is chosen only with that to spare
const LIST_LEAST = 240 // CSS px of a list (Practice's, the review's) that will do: it scrolls anyway
const GAP = 12 // CSS px between the card and the music, at least
const TEXT_BELOW = 1200 // world units under the lowest line in which text (a fingering, a direction) is still the music's

/** The lowest the music reaches on any page, in world units; page numbers and the copyright line don't count. */
export function musicBottom(scene: Scene): number {
  let bottom = -Infinity
  for (const m of scene.measures) bottom = Math.max(bottom, m.y1)
  for (const f of scene.fills) bottom = Math.max(bottom, f.bbox[3])
  for (const { glyph, matrix } of scene.instances) {
    const [, y0, , y1] = scene.glyphs[glyph].bbox
    bottom = Math.max(bottom, matrix[5] + Math.max(matrix[3] * y0, matrix[3] * y1))
  }
  for (const l of scene.lines) bottom = Math.max(bottom, Math.max(l.y0, l.y1) + l.width / 2)
  for (const d of scene.dots) bottom = Math.max(bottom, d.cy + d.ry)
  const near = bottom + TEXT_BELOW
  for (const t of scene.texts) if (t.y <= near) bottom = Math.max(bottom, t.y)
  return bottom
}

export function dockPlacer(element: HTMLElement, camera: Camera) {
  /** How low the music goes, or null while pages are still coming. */
  let lowest: number | null = null
  let dock: Dock | null = null
  /** Room kept above the pages: the tallest the dock has been, so the music doesn't move as the player starts. */
  let covered = 0
  /** The tallest the dock has been, for the same reason: on blank paper it must have room for that. */
  let tallest = 0
  let sizedFor = ''
  /** The dialogs in the dock: others start those heights again. */
  let holding: HTMLElement[] = []
  let emptied = 0
  /** A dialog says something longer or shorter. */
  const sizes = new ResizeObserver(() => pinnedDialogs().length && place())
  const watched = new Set<HTMLElement>()

  /** Whether a dialog in the dock has to scroll to show all it holds. */
  const crowded = () =>
    holding.some((d) => {
      const body = d.querySelector('.dialog-body')!
      return body.scrollHeight > body.clientHeight + 1 && !((d.id === 'practice' || d.id === 'review') && body.clientHeight >= LIST_LEAST)
    })

  /** style.css lays it out: `wide` and `tight` are kinds of `side`. */
  function setDock(d: Dock) {
    const side = d === 'side' || d === 'wide' || d === 'tight'
    element.dataset.dock = side ? 'side' : d
    element.classList.toggle('wide', d === 'wide')
    element.classList.toggle('tight', d === 'wide' || d === 'tight')
  }

  function tryDock(d: Dock): { insets: Insets; ratio: number } {
    setDock(d)
    // two columns help only with something for each
    if (d === 'wide' && !(holding.length > 1 && element.lastElementChild!.querySelector('.pinned:not([hidden])'))) return { insets: NONE, ratio: 0 }
    const r = element.getBoundingClientRect()
    const alone = camera.fit(NONE)
    if (d === 'paper') {
      tallest = Math.max(tallest, r.height)
      const top = r.bottom - tallest - (dock === 'paper' ? 0 : GROWS)
      const clear = lowest !== null && lowest * alone.scale + alone.y + GAP <= top
      return { insets: NONE, ratio: clear ? 1 : 0 }
    }
    if (d === 'side' && crowded()) return { insets: NONE, ratio: 0 }
    const insets = d !== 'top' ? { top: 0, left: Math.ceil(r.right) - GAP } : { top: Math.max(covered, Math.ceil(r.bottom)), left: 0 }
    return { insets, ratio: camera.fit(insets).scale / alone.scale }
  }

  function place(animate = true) {
    clearTimeout(emptied)
    const pinned = pinnedDialogs()
    if (!pinned.length) {
      dock = null
      holding = []
      covered = tallest = 0
      camera.setInsets(NONE, animate)
      return
    }
    const size = `${camera.width}×${camera.height}`
    if (size !== sizedFor || pinned.length !== holding.length || pinned.some((d) => !holding.includes(d))) {
      dock = null
      covered = tallest = 0
    }
    sizedFor = size
    holding = pinned
    for (const d of pinned) if (!watched.has(d)) (watched.add(d), sizes.observe(d))
    // where it already is, if that still does; else the first place that does; else the one that shrinks the pages least
    // (trying the places out can lose how far each part was scrolled)
    const scrolled = [element, ...element.querySelectorAll('.dock-column, .pinned .dialog-body')].filter((e) => e.scrollTop).map((e) => [e, e.scrollTop] as const)
    const order = dock ? [dock, ...DOCKS.filter((d) => d !== dock)] : DOCKS
    let best: { d: Dock; insets: Insets; ratio: number } | null = null
    for (const d of order) {
      const t = tryDock(d)
      if (!best || t.ratio > best.ratio + 0.01) best = { d, ...t }
      if (t.ratio >= SAME) break
    }
    dock = best!.d
    setDock(dock)
    for (const [e, top] of scrolled) if (e.scrollTop !== top) e.scrollTop = top
    covered = dock === 'top' ? best!.insets.top : 0
    camera.setInsets(best!.insets, animate)
  }

  onDockChange(() => {
    clearTimeout(emptied)
    // one dialog often gives way to another (Practice to its first card): the music waits a moment before it moves back
    if (pinnedDialogs().length) place()
    else emptied = window.setTimeout(place, 80)
  })
  return {
    /** The view has a new size, and the camera knows it. */
    resized: () => place(false),
    /** Pages went on the stand; `complete` once they are all there. */
    pages(scene: Scene, complete: boolean) {
      lowest = complete ? musicBottom(scene) : null
      place(false)
    },
  }
}
