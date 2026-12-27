/**
 * The dialog Practice, the coach card, the metronome and the tuner share: a bar with its name, a pin and an ×, over
 * a body that scrolls when it has to.
 *
 * It opens pinned: it stands in the dock, which takes room of its own (`view/dock-place.ts` finds where, and the music
 * is fitted in the rest). Dragged by its bar, or unpinned, it floats over the music and takes no room; the pin puts it
 * back. Pinned ones share the dock, and a panel opening there takes the place of the one before; the coach card
 * (`keep`) stays, and so does anything floating.
 */

const DRAG = 6 // px a press on the bar moves before the dialog comes off the dock with it
const EDGE = 4 // px kept between a floating dialog and the edge of the window
const PIN =
  '<svg viewBox="0 0 16 16" width="15" height="15" aria-hidden="true"><path d="M5.5 1.5h5l-.8 1.2v3.6l2.3 2.2v1.2H4V8.5l2.3-2.2V2.7z" fill="var(--pin-fill, none)" stroke="currentColor" stroke-width="1.2" stroke-linejoin="round"/><path d="M8 9.7v4.8" stroke="currentColor" stroke-width="1.3" stroke-linecap="round"/></svg>'

export interface Dialog {
  element: HTMLElement
  /** What goes under the bar. */
  body: HTMLElement
  title: string
  readonly isOpen: boolean
  /** Shows it, pinned (or where it was, if `again`); one already open stays as it is. */
  open(again?: boolean): void
  hide(): void
}

interface Options {
  title: string
  /** The × was pressed (or Escape, unless `keep`), or another panel took its place in the dock: it should hide. */
  onClose: () => void
  /** Stays when another opens, and on Escape. */
  keep?: boolean
}

interface Open {
  options: Options
  element: HTMLElement
}

/** Holds every dialog; only the pinned ones are laid out in it. It comes before the panels that open over it. */
export const dock = document.createElement('div')
dock.id = 'dock'
document.getElementById('stage')!.after(dock)

/** Those open, the last one opened or touched at the end. */
let opened: Open[] = []
let dockChanged = () => {}
let opening: (element: HTMLElement) => void = () => {}

/** Told when a dialog joins or leaves the dock. */
export const onDockChange = (fn: () => void) => (dockChanged = fn)
/** Told once a dialog has opened, and each time an open one is asked to show itself again. */
export const onDialogOpen = (fn: (element: HTMLElement) => void) => (opening = fn)
/** The dialogs in the dock now. */
export const pinnedDialogs = () => [...dock.children].filter((d): d is HTMLElement => d.classList.contains('pinned') && !(d as HTMLElement).hidden)

/** Makes `element` a dialog; what it holds becomes the body. */
export function makeDialog(element: HTMLElement, options: Options): Dialog {
  const bar = document.createElement('header')
  const name = document.createElement('h2')
  const pin = document.createElement('button')
  const close = document.createElement('button')
  const body = document.createElement('div')
  body.className = 'dialog-body'
  body.append(...element.childNodes)
  bar.className = 'dialog-bar'
  name.textContent = options.title
  pin.type = close.type = 'button'
  pin.className = 'pin'
  pin.innerHTML = PIN
  close.className = 'close'
  close.textContent = '×'
  close.setAttribute('aria-label', `Close ${options.title.toLowerCase()}`)
  bar.append(name, pin, close)
  element.classList.add('dialog', 'pinned')
  element.hidden = true
  element.replaceChildren(bar, body)
  dock.append(element)

  const entry: Open = { options, element }
  /** Where it floats, top left. */
  let at = { x: 0, y: 0 }

  const isPinned = () => element.classList.contains('pinned')

  function toFront() {
    opened = [...opened.filter((o) => o !== entry), entry]
    opened.forEach((o, i) => (o.element.style.zIndex = String(i + 1)))
  }

  /** One panel in the dock at a time, beside the coach card: the one there gives way. */
  function takeDock() {
    if (options.keep) return
    for (const o of opened) if (o !== entry && !o.options.keep && o.element.classList.contains('pinned')) o.options.onClose()
  }

  function showPin() {
    pin.setAttribute('aria-pressed', String(isPinned()))
    pin.setAttribute('aria-label', 'Pinned beside the music')
    pin.title = isPinned() ? 'Unpin: float over the music (or drag it by its bar)' : 'Pin: the music makes room for it'
  }

  function setPinned(on: boolean) {
    element.classList.toggle('pinned', on)
    if (on) element.style.left = element.style.top = ''
    showPin()
    dockChanged()
  }

  /** Floats with its top left as near `x`, `y` as the window allows. */
  function moveTo(x: number, y: number) {
    const keep = (v: number, size: number, room: number) => Math.max(EDGE, Math.min(v, room - size - EDGE))
    at = { x: keep(x, element.offsetWidth, window.innerWidth), y: keep(y, element.offsetHeight, window.innerHeight) }
    element.style.left = `${at.x}px`
    element.style.top = `${at.y}px`
  }

  const keepInside = () => !element.hidden && !isPinned() && moveTo(at.x, at.y)
  new ResizeObserver(keepInside).observe(element) // it says something longer now
  window.addEventListener('resize', keepInside)

  pin.addEventListener('click', () => {
    pin.blur() // so page-turn pedals reach the music
    const { left, top } = element.getBoundingClientRect()
    if (!isPinned()) takeDock()
    setPinned(!isPinned())
    if (!isPinned()) moveTo(left, top)
  })
  close.addEventListener('click', () => {
    close.blur()
    options.onClose()
  })
  element.addEventListener('pointerdown', () => toFront())

  // --- dragging by the bar

  bar.addEventListener('pointerdown', (e) => {
    if (e.button !== 0 || !e.isPrimary || (e.target as Element).closest('button')) return
    e.preventDefault() // no text selection
    const box = element.getBoundingClientRect()
    const grab = { x: e.clientX - box.left, y: e.clientY - box.top }
    const across = grab.x / box.width
    let dragging = false
    const move = (m: PointerEvent) => {
      if (m.pointerId !== e.pointerId) return
      if (element.hidden) return end()
      if (!dragging) {
        if (Math.hypot(m.clientX - e.clientX, m.clientY - e.clientY) < DRAG) return
        dragging = true
        element.classList.add('dragging')
        if (isPinned()) {
          setPinned(false)
          grab.x = across * element.offsetWidth // it may be wider off the dock: keep the bar under the finger
        }
      }
      moveTo(m.clientX - grab.x, m.clientY - grab.y)
    }
    const up = (u: PointerEvent) => u.pointerId === e.pointerId && end()
    const end = () => {
      element.classList.remove('dragging')
      bar.removeEventListener('pointermove', move)
      bar.removeEventListener('pointerup', up)
      bar.removeEventListener('pointercancel', up)
    }
    bar.setPointerCapture(e.pointerId)
    bar.addEventListener('pointermove', move)
    bar.addEventListener('pointerup', up)
    bar.addEventListener('pointercancel', up)
  })

  return {
    element,
    body,
    get title() {
      return name.textContent ?? ''
    },
    set title(t: string) {
      name.textContent = t
    },
    get isOpen() {
      return !element.hidden
    },
    open(again = false) {
      if (!element.hidden) return opening(element)
      const floats = again && !isPinned()
      if (!floats) takeDock()
      element.hidden = false
      toFront()
      setPinned(!floats)
      if (floats) moveTo(at.x, at.y)
      opening(element)
    },
    hide() {
      if (element.hidden) return
      element.hidden = true
      opened = opened.filter((o) => o !== entry)
      dockChanged()
    },
  }
}

// Escape closes the panel opened or touched last (camera.ts also fits the page again)
window.addEventListener('keydown', (e) => {
  if (e.key !== 'Escape' || e.defaultPrevented) return
  opened.filter((o) => !o.options.keep).at(-1)?.options.onClose()
})

/** Runs `step` on a press, and again and again while the button is held. */
export function repeatOnHold(button: HTMLElement, step: () => void) {
  let timer = 0
  const stop = () => clearTimeout(timer)
  button.addEventListener('pointerdown', (e) => {
    if (e.button !== 0) return
    step()
    const again = (wait: number) => (timer = window.setTimeout(() => (step(), again(80)), wait))
    again(400)
  })
  for (const type of ['pointerup', 'pointerleave', 'pointercancel']) button.addEventListener(type, stop)
  // keyboards click without a pointer
  button.addEventListener('click', (e) => {
    if (e.detail === 0) step()
  })
}
