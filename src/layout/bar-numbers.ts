/**
 * Which bars show their number. Verovio numbers every bar (`mnumInterval: 1`); the scene keeps only the ones this
 * setting asks for. Printed parts usually number the first bar of each line, and some every 5th or 10th bar as well.
 * The very first bar of the piece goes unnumbered, as in print, unless every bar is numbered.
 */

export type BarNumbers = 'lines' | '5' | '10' | 'all'

const STORAGE_KEY = 'segno.barNumbers'

export function savedBarNumbers(): BarNumbers {
  const v = localStorage.getItem(STORAGE_KEY)
  return v === '5' || v === '10' || v === 'all' ? v : 'lines'
}

export function saveBarNumbers(choice: BarNumbers) {
  if (choice === 'lines') localStorage.removeItem(STORAGE_KEY)
  else localStorage.setItem(STORAGE_KEY, choice)
}

/** Take out of one engraved page the bar numbers the setting doesn't show. */
export function pruneBarNumbers(page: Element, choice: BarNumbers, firstPage: boolean) {
  if (choice === 'all') return
  const every = choice === 'lines' ? 0 : Number(choice)
  page.querySelectorAll('g.system').forEach((system, s) => {
    system.querySelectorAll('g.measure').forEach((measure, m) => {
      const n = parseInt(measure.getAttribute('data-n') ?? '', 10)
      const lineStart = m === 0 && !(firstPage && s === 0)
      const keep = lineStart || (every > 0 && n > 0 && n % every === 0)
      if (keep) return
      for (const num of Array.from(measure.children)) if (/\bmNum\b/.test(num.getAttribute('class') ?? '')) num.remove()
    })
  })
}
