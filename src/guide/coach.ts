/**
 * The coach card: one small card at the top of the stand that the guide and a remote coach use to say what's next,
 * ask a question with buttons, or count down a rest. One at a time: showing another replaces it, and the one replaced
 * answers null. Its × closes it, which also answers null (a remote coach waiting for an answer gets `closed`). The
 * stand finds it a place off the music (`view/card-place.ts`), as long as the player hasn't zoomed in.
 */

export interface CoachButton {
  label: string
  value: string
  primary?: boolean
}

export interface CoachCard {
  /** A small line above the title: "Block A · step 2 of 5", "From your coach". */
  kicker?: string
  title?: string
  text?: string
  /** A second, quieter line: the tempo, the review. */
  detail?: string
  buttons?: CoachButton[]
  /** A switch beside the buttons: tapping it doesn't answer the card. */
  toggle?: { label: (on: boolean) => string; on: () => boolean; set: (on: boolean) => void; hidden?: () => boolean }
  /** A countdown, seconds; when it reaches 0 the card answers `countdownValue`. */
  countdown?: number
  countdownValue?: string
  /** The player closed it with its × (not run when another card replaces it). */
  onClose?: () => void
}

/** What `nextAnswer` gives when the player closed the card with its ×. */
const CLOSED = 'closed'

interface Showing {
  onClose?: () => void
  resolve: (value: string | null) => void
  timer: number | null
}

export function coachCard() {
  const card = document.createElement('aside')
  card.id = 'coach'
  card.hidden = true
  card.setAttribute('aria-live', 'polite')
  document.body.append(card)

  let showing: Showing | null = null
  /** Draws the card's switch as it is now. */
  let redraw = () => {}
  /** Told when the player closes the card. */
  let onDismiss: () => void = () => {}
  /** Answers given while nobody was waiting for them (a remote coach asks again with wait_for_answer). */
  let lastAnswer: string | null = null
  let answerWaiters: ((v: string | null) => void)[] = []

  function settle(value: string | null) {
    const s = showing
    showing = null
    if (s?.timer) clearInterval(s.timer)
    s?.resolve(value)
    if (value !== null) {
      lastAnswer = value
      for (const w of answerWaiters) w(value)
      answerWaiters = []
    }
  }

  /** Show a card; resolves with the value of the button tapped (or the countdown's), or null if replaced or hidden. */
  function show(c: CoachCard): Promise<string | null> {
    settle(null)
    lastAnswer = null
    redraw = () => {}
    const close = document.createElement('button')
    close.type = 'button'
    close.className = 'close'
    close.textContent = '×'
    close.setAttribute('aria-label', 'Close')
    close.addEventListener('click', dismiss)
    const parts: HTMLElement[] = []
    const el = (tag: string, cls: string, text?: string) => {
      const e = document.createElement(tag)
      e.className = cls
      if (text) e.textContent = text
      return e
    }
    if (c.kicker) parts.push(el('div', 'kicker', c.kicker))
    if (c.title) parts.push(el('h2', 'title', c.title))
    if (c.text) parts.push(el('p', 'text', c.text))
    let clock: HTMLElement | null = null
    if (c.countdown !== undefined) {
      clock = el('div', 'clock')
      parts.push(clock)
    }
    if (c.detail) parts.push(el('p', 'detail', c.detail))
    const says = el('div', 'says')
    says.append(...parts)
    const all = [says]
    if (c.buttons?.length || c.toggle) {
      const row = el('div', 'buttons')
      for (const b of c.buttons ?? []) {
        const button = document.createElement('button')
        button.type = 'button'
        button.textContent = b.label
        if (b.primary) button.className = 'primary'
        button.addEventListener('click', () => {
          button.blur()
          if (showing && card.contains(button)) settle(b.value)
        })
        row.append(button)
      }
      const t = c.toggle
      if (t) {
        const button = document.createElement('button')
        button.type = 'button'
        const draw = () => {
          button.hidden = !!t.hidden?.()
          button.className = t.on() ? 'toggle on' : 'toggle'
          button.textContent = t.label(t.on())
        }
        button.addEventListener('click', () => {
          button.blur()
          t.set(!t.on())
          draw()
        })
        draw()
        redraw = draw
        row.append(button)
      }
      all.push(row)
    }
    card.replaceChildren(...all, close)
    card.hidden = false
    return new Promise((resolve) => {
      const s: Showing = { resolve, timer: null, onClose: c.onClose }
      showing = s
      if (c.countdown !== undefined && clock) {
        const end = performance.now() + c.countdown * 1000
        const tick = () => {
          const left = Math.max(0, Math.ceil((end - performance.now()) / 1000))
          clock!.textContent = `${Math.floor(left / 60)}:${String(left % 60).padStart(2, '0')}`
          if (left <= 0 && showing === s) settle(c.countdownValue ?? 'done')
        }
        tick()
        s.timer = window.setInterval(tick, 250)
      }
    })
  }

  function hide() {
    settle(null)
    card.hidden = true
  }

  /** The player closed the card: whoever showed it gets null, as if hidden, but a coach waiting for an answer is told. */
  function dismiss() {
    const closed = showing?.onClose
    onDismiss()
    hide()
    closed?.()
    lastAnswer = CLOSED
    const waiting = answerWaiters
    answerWaiters = []
    for (const w of waiting) w(CLOSED)
  }

  /** The next button tapped on whatever card is showing, or null on timeout. A tap already made answers at once. */
  function nextAnswer(timeoutMs: number): Promise<string | null> {
    if (lastAnswer !== null) {
      const a = lastAnswer
      lastAnswer = null
      return Promise.resolve(a)
    }
    return new Promise((resolve) => {
      const w = (v: string | null) => {
        clearTimeout(t)
        lastAnswer = null
        resolve(v)
      }
      const t = setTimeout(() => {
        answerWaiters = answerWaiters.filter((x) => x !== w)
        resolve(null)
      }, timeoutMs)
      answerWaiters.push(w)
    })
  }

  return {
    show,
    hide,
    nextAnswer,
    /** The card's switch was changed elsewhere. */
    redraw: () => redraw(),
    set onDismiss(fn: () => void) {
      onDismiss = fn
    },
    /** The card itself, for placing it (view/card-place.ts). */
    element: card,
    get visible() {
      return !card.hidden
    },
    /** What the card says now, for a remote coach's get_state. */
    get text(): string | null {
      return card.hidden ? null : card.innerText.replace(/\n*×\s*$/, '').replace(/\s+\n/g, '\n').trim()
    },
  }
}

export type Coach = ReturnType<typeof coachCard>
