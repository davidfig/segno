/**
 * The Public library tab of the Library panel: search the catalogue, see each work's versions with their source,
 * licence and how they were checked, and open one to look at or add it to My library.
 */
import {
  CHECK_LABEL,
  catalogue,
  instruments,
  search,
  siteName,
  type Catalogue,
  type CatalogueVersion,
  type Result,
} from './public-library'
import type { SegnoSelect } from '../ui/select'

const INSTRUMENT_KEY = 'segno.publicInstrument'

export interface PublicView {
  /** Show it (loads the catalogue the first time). */
  open(): void
  /** Mark versions already in My library as added. */
  setAdded(versionIds: Set<string>): void
}

/**
 * `choose` puts a version on the stand: `open` just to look at it (or the copy in My library, if it's there), `add`
 * into My library too. It gets the instrument chosen in the filter, if any.
 */
export function publicView(
  choose: (v: CatalogueVersion, c: Catalogue, how: 'open' | 'add', instrument?: string) => Promise<void>,
): PublicView {
  const input = document.getElementById('public-search') as HTMLInputElement
  const select = document.getElementById('public-instrument') as SegnoSelect
  const statusLine = document.getElementById('public-status')!
  const list = document.getElementById('public-results')!
  let cat: Catalogue | null = null
  let added = new Set<string>()
  let loading = false

  const saved = (() => {
    try {
      return localStorage.getItem(INSTRUMENT_KEY) ?? ''
    } catch {
      return ''
    }
  })()

  async function load() {
    if (cat || loading) return
    loading = true
    statusLine.textContent = 'Loading the public library…'
    try {
      cat = await catalogue()
      select.setOptions([{ value: '', label: 'Any instrument' }, ...instruments(cat).map((i) => ({ value: i.id, label: i.name }))], saved)
      render()
    } catch (err) {
      statusLine.textContent = err instanceof Error ? err.message : String(err)
    } finally {
      loading = false
    }
  }

  function render() {
    if (!cat) return
    const results = search(cat, { text: input.value, instrument: select.value || undefined })
    const versions = results.reduce((n, r) => n + r.versions.length, 0)
    statusLine.textContent = results.length
      ? `${results.length} ${results.length === 1 ? 'work' : 'works'}, ${versions} ${versions === 1 ? 'version' : 'versions'}${results.length === 100 ? ' (first 100)' : ''}`
      : input.value.trim()
        ? 'Nothing matches. Try fewer words, or another spelling.'
        : 'The public library is empty for this instrument.'
    list.replaceChildren(...results.map(row))
  }

  function row(r: Result): HTMLLIElement {
    const li = document.createElement('li')
    const title = document.createElement('div')
    title.className = 'title'
    title.textContent = r.work.title
    const detail = document.createElement('div')
    detail.className = 'detail'
    const movements = typeof r.work.movements === 'number' ? r.work.movements : r.work.movements?.length
    detail.textContent = [
      r.composers.map((p) => p.display).join(', '),
      r.composers[0]?.born && r.composers[0]?.died ? `(${r.composers[0].born}–${r.composers[0].died})` : '',
      movements && movements > 1 ? `${movements} movements` : '',
    ]
      .filter(Boolean)
      .join(' ')
    const versions = document.createElement('ul')
    versions.className = 'versions'
    versions.append(...r.versions.map((v) => versionRow(v)))
    li.append(title, detail, versions)
    return li
  }

  function versionRow(v: CatalogueVersion): HTMLLIElement {
    const li = document.createElement('li')
    const about = document.createElement('div')
    about.className = 'about'
    const what = document.createElement('div')
    what.className = 'detail'
    const kind = v.kind === 'edition' ? 'Edition' : v.kind[0].toUpperCase() + v.kind.slice(1)
    const parts = v.parts.length > 1 ? `${v.parts.map((p) => p.name).join(', ')}` : (v.parts[0]?.name ?? '')
    what.textContent = [kind, parts, `${v.bars} bars`].filter(Boolean).join(' · ')
    const credit = document.createElement('div')
    credit.className = 'credit'
    const source = document.createElement('a')
    source.href = v.source.url
    source.target = '_blank'
    source.rel = 'noopener'
    source.textContent = siteName(v.source.site)
    const licence = document.createElement('a')
    licence.href = v.licence.url
    licence.target = '_blank'
    licence.rel = 'noopener'
    licence.textContent = v.licence.name
    const [ok, total] = v.check.barsAddUp.split('/')
    const checked = ok === total ? CHECK_LABEL[v.check.level] : `${CHECK_LABEL[v.check.level]}, ${Number(total) - Number(ok)} bars to look at`
    credit.append(`${v.attribution} · `, licence, ' · ', source, ` · ${checked}`)
    about.append(what, credit)
    const isAdded = added.has(v.id)
    const buttons = document.createElement('div')
    buttons.className = 'actions'
    const action = (how: 'open' | 'add', label: string, busy: string, title: string) => {
      const button = document.createElement('button')
      button.type = 'button'
      button.className = how
      button.textContent = label
      button.title = title
      button.addEventListener('click', () => {
        if (!cat) return
        for (const b of buttons.querySelectorAll('button')) b.disabled = true
        button.textContent = busy
        choose(v, cat, how, select.value || undefined)
          .then(() => {
            if (how === 'add') {
              added.add(v.id)
              button.remove()
            }
          })
          .catch((err) => (statusLine.textContent = err instanceof Error ? err.message : String(err)))
          .finally(() => {
            button.textContent = label
            for (const b of buttons.querySelectorAll('button')) b.disabled = false
          })
      })
      return button
    }
    buttons.append(
      action('open', 'Open', 'Opening…', isAdded ? 'Already in My library: open it' : 'Open it to look at, without adding it to My library'),
    )
    if (!isAdded) buttons.append(action('add', 'Add', 'Adding…', 'Add to My library and open it'))
    li.append(about, buttons)
    return li
  }

  let timer = 0
  input.addEventListener('input', () => {
    clearTimeout(timer)
    timer = window.setTimeout(render, 120)
  })
  select.addEventListener('change', () => {
    try {
      localStorage.setItem(INSTRUMENT_KEY, select.value)
    } catch {
      // private window: the choice just isn't remembered
    }
    render()
  })

  return {
    open() {
      if (cat) render()
      else load()
      input.focus()
    },
    setAdded(ids) {
      added = ids
    },
  }
}
