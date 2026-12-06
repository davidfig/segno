/**
 * `<segno-select>`: Segno's own drop-down, drawn the same in every browser and on every device instead of the
 * platform's native picker. It behaves like a `<select>` where Segno uses one: `value`, a `change` event when the user
 * picks (not when code sets `value`), `hidden`, and `<option value="…">` children in the markup. Options set from code
 * go through `setOptions`.
 *
 * The button is a select-only combobox (WAI-ARIA APG); the list is a listbox in the top layer of the page (a
 * `popover`), so a panel's overflow never clips it. Keys: ↓ ↑ Enter Space Alt+↓ open; in the list ↑ ↓ Home End
 * PageUp PageDown move, Enter Space Tab pick, Escape closes; typing a name jumps to it.
 */

export interface SelectOption {
  value: string
  label: string
}

let nextId = 0

export class SegnoSelect extends HTMLElement {
  private items: SelectOption[] = []
  private current = ''
  private readonly button = document.createElement('button')
  private readonly list = document.createElement('ul')
  private active = -1
  private typed = ''
  private typedAt = 0
  private built = false
  private readonly id_ = `segno-select-${nextId++}`

  connectedCallback() {
    if (this.built) return
    this.built = true
    const options = [...this.querySelectorAll('option')]
    this.items = options.map((o) => ({ value: o.value, label: o.textContent ?? '' }))
    const chosen = options.find((o) => o.selected) ?? options[0]
    this.current = this.current || chosen?.value || ''
    this.replaceChildren()

    const b = this.button
    b.type = 'button'
    b.className = 'segno-select-button'
    b.setAttribute('role', 'combobox')
    b.setAttribute('aria-haspopup', 'listbox')
    b.setAttribute('aria-expanded', 'false')
    b.setAttribute('aria-controls', `${this.id_}-list`)
    const label = this.getAttribute('aria-label') ?? this.closest('label')?.querySelector('span')?.textContent
    if (label) b.setAttribute('aria-label', label)
    if (this.title) b.title = this.title
    b.append(document.createElement('span'), Object.assign(document.createElement('span'), { className: 'chevron' }))
    ;(b.lastChild as HTMLElement).setAttribute('aria-hidden', 'true')
    this.append(b)

    const l = this.list
    l.id = `${this.id_}-list`
    l.className = 'segno-select-list'
    l.setAttribute('role', 'listbox')
    l.tabIndex = -1
    l.popover = 'manual'
    if (label) l.setAttribute('aria-label', label)
    document.body.append(l)

    b.addEventListener('click', () => (this.open ? this.close() : this.show()))
    b.addEventListener('keydown', (e) => this.buttonKey(e))
    l.addEventListener('keydown', (e) => this.listKey(e))
    l.addEventListener('pointermove', (e) => {
      const i = this.indexAt(e.target)
      if (i >= 0 && i !== this.active) this.setActive(i, false)
    })
    l.addEventListener('click', (e) => {
      const i = this.indexAt(e.target)
      if (i >= 0) this.pick(i)
    })
    l.addEventListener('focusout', (e) => {
      if (!this.contains(e.relatedTarget as Node) && !l.contains(e.relatedTarget as Node)) this.close(false)
    })
    // A tap on the setting's label focuses the picker, as it would a native one.
    this.closest('label')?.addEventListener('click', (e) => {
      if (!this.contains(e.target as Node)) {
        e.preventDefault()
        b.focus()
      }
    })
    this.render()
  }

  disconnectedCallback() {
    this.close(false)
  }

  get value() {
    return this.current
  }

  set value(v: string) {
    this.current = this.items.some((o) => o.value === v) ? v : (this.items[0]?.value ?? '')
    this.render()
  }

  get options(): readonly SelectOption[] {
    return this.items
  }

  /** Replaces the options. The value stays if it is still one of them, else becomes `value` or the first. */
  setOptions(options: SelectOption[], value = this.current) {
    this.items = options.map((o) => ({ ...o }))
    this.value = value
  }

  /** Changes what one option says, e.g. "Auto (A4, from the score)". */
  setLabel(value: string, label: string) {
    const o = this.items.find((o) => o.value === value)
    if (o) o.label = label
    this.render()
  }

  override focus(options?: FocusOptions) {
    this.button.focus(options)
  }

  override blur() {
    this.close(false)
    this.button.blur()
  }

  private get open() {
    return this.button.getAttribute('aria-expanded') === 'true'
  }

  private render() {
    const o = this.items.find((o) => o.value === this.current)
    ;(this.button.firstChild as HTMLElement).textContent = o?.label ?? ''
    if (this.open) this.fill()
  }

  private fill() {
    this.list.replaceChildren(
      ...this.items.map((o, i) => {
        const li = document.createElement('li')
        li.id = `${this.id_}-${i}`
        li.setAttribute('role', 'option')
        li.setAttribute('aria-selected', String(o.value === this.current))
        li.dataset.index = String(i)
        li.textContent = o.label
        return li
      }),
    )
  }

  private show() {
    if (this.open || !this.items.length) return
    this.fill()
    this.button.setAttribute('aria-expanded', 'true')
    this.list.showPopover()
    this.place()
    this.setActive(Math.max(0, this.items.findIndex((o) => o.value === this.current)), true)
    this.list.focus({ preventScroll: true })
    document.addEventListener('pointerdown', this.outside, true)
    window.addEventListener('resize', this.dismiss)
    window.addEventListener('scroll', this.scrolled, true)
  }

  /** Closes the list; `refocus` puts focus back on the button (not when focus has already gone elsewhere). */
  private close(refocus = true) {
    if (!this.open) return
    this.button.setAttribute('aria-expanded', 'false')
    this.list.hidePopover()
    this.list.removeAttribute('aria-activedescendant')
    document.removeEventListener('pointerdown', this.outside, true)
    window.removeEventListener('resize', this.dismiss)
    window.removeEventListener('scroll', this.scrolled, true)
    if (refocus) this.button.focus({ preventScroll: true })
  }

  private readonly outside = (e: PointerEvent) => {
    const t = e.target as Node
    if (this.list.contains(t)) return
    // A press on our own button closes through its click; anywhere else closes now.
    if (this.button.contains(t)) return
    this.close(false)
  }

  private readonly dismiss = () => this.close(false)

  private readonly scrolled = (e: Event) => {
    if (e.target !== this.list) this.close(false)
  }

  /** Below the button where there's room, else above; never wider than the screen. */
  private place() {
    const r = this.button.getBoundingClientRect()
    const l = this.list
    const margin = 8
    l.style.minWidth = `${r.width}px`
    l.style.maxHeight = ''
    const natural = l.scrollHeight
    const below = innerHeight - r.bottom - margin
    const above = r.top - margin
    const down = natural <= below || below >= above
    const room = Math.max(80, down ? below : above) - 4
    l.style.maxHeight = `${Math.min(natural, room)}px`
    const height = Math.min(natural, room)
    l.style.top = `${down ? r.bottom + 4 : r.top - 4 - height}px`
    const width = l.offsetWidth
    l.style.left = `${Math.max(margin, Math.min(r.left, innerWidth - margin - width))}px`
  }

  private indexAt(target: EventTarget | null): number {
    const li = (target as Element | null)?.closest?.('li[data-index]') as HTMLElement | null
    return li ? Number(li.dataset.index) : -1
  }

  private setActive(i: number, scroll: boolean) {
    const items = this.list.children
    items[this.active]?.classList.remove('active')
    this.active = Math.max(0, Math.min(this.items.length - 1, i))
    const li = items[this.active] as HTMLElement | undefined
    if (!li) return
    li.classList.add('active')
    this.list.setAttribute('aria-activedescendant', li.id)
    if (scroll) li.scrollIntoView({ block: 'nearest' })
  }

  private pick(i: number) {
    const o = this.items[i]
    this.close()
    if (!o || o.value === this.current) return
    this.current = o.value
    this.render()
    this.dispatchEvent(new Event('change', { bubbles: true }))
  }

  private buttonKey(e: KeyboardEvent) {
    if (['ArrowDown', 'ArrowUp', 'Enter', ' '].includes(e.key)) {
      e.preventDefault()
      this.show()
      if (e.key === 'ArrowUp' && !e.altKey) this.setActive(this.active - 1, true)
      else if (e.key === 'ArrowDown' && !e.altKey) this.setActive(this.active + 1, true)
    } else if (e.key.length === 1 && !e.metaKey && !e.ctrlKey && !e.altKey) {
      // Typing on the closed picker opens it at the match, so the choice is still one more key away.
      e.preventDefault()
      this.show()
      this.typeahead(e.key)
    }
  }

  private listKey(e: KeyboardEvent) {
    const page = Math.max(1, Math.floor(this.list.clientHeight / ((this.list.firstElementChild as HTMLElement)?.offsetHeight || 1)) - 1)
    switch (e.key) {
      case 'ArrowDown':
        this.setActive(this.active + 1, true)
        break
      case 'ArrowUp':
        if (e.altKey) this.pick(this.active)
        else this.setActive(this.active - 1, true)
        break
      case 'PageDown':
        this.setActive(this.active + page, true)
        break
      case 'PageUp':
        this.setActive(this.active - page, true)
        break
      case 'Home':
        this.setActive(0, true)
        break
      case 'End':
        this.setActive(this.items.length - 1, true)
        break
      case 'Enter':
        this.pick(this.active)
        break
      case ' ':
        if (this.typed && performance.now() - this.typedAt < 600) this.typeahead(' ')
        else this.pick(this.active)
        break
      case 'Escape':
        this.close()
        break
      case 'Tab':
        this.pick(this.active)
        return // let Tab move focus on from the button
      default:
        if (e.key.length === 1 && !e.metaKey && !e.ctrlKey && !e.altKey) this.typeahead(e.key)
        else return
    }
    e.preventDefault()
    e.stopPropagation()
  }

  /** Jumps to the first option starting with what was typed in the last moment, or cycles on one repeated letter. */
  private typeahead(key: string) {
    const now = performance.now()
    this.typed = now - this.typedAt < 600 ? this.typed + key.toLowerCase() : key.toLowerCase()
    this.typedAt = now
    const repeated = [...this.typed].every((c) => c === this.typed[0])
    const n = this.items.length
    const from = repeated ? this.active + 1 : this.active
    const prefix = repeated ? this.typed[0] : this.typed
    for (let k = 0; k < n; k++) {
      const i = (from + k) % n
      if (this.items[i].label.toLowerCase().startsWith(prefix)) return this.setActive(i, true)
    }
  }
}

customElements.define('segno-select', SegnoSelect)

declare global {
  interface HTMLElementTagNameMap {
    'segno-select': SegnoSelect
  }
}
