/**
 * The coach card: one small card at the top of the stand that the guide and a remote coach use to say what's next,
 * ask a question with buttons, or count down a rest. One at a time: showing another replaces it, and the one replaced
 * answers null.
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
  /** A countdown, seconds; when it reaches 0 the card answers `countdownValue`. */
  countdown?: number
  countdownValue?: string
}

interface Showing {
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
    if (c.buttons?.length) {
      const row = el('div', 'buttons')
      for (const b of c.buttons) {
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
      parts.push(row)
    }
    card.replaceChildren(...parts)
    card.hidden = false
    return new Promise((resolve) => {
      const s: Showing = { resolve, timer: null }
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
    get visible() {
      return !card.hidden
    },
    /** What the card says now, for a remote coach's get_state. */
    get text(): string | null {
      return card.hidden ? null : card.innerText.replace(/\s+\n/g, '\n').trim()
    },
  }
}

export type Coach = ReturnType<typeof coachCard>
