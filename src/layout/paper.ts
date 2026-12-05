/**
 * Paper size for the engraved pages: A4 or US Letter.
 *
 * The user's setting wins. On "auto", the size of the source page (the PDF that was read, kept in the MusicXML's
 * <defaults>) decides, and failing that the user's region (Letter in the Americas that use it, A4 elsewhere).
 */

export type PaperName = 'a4' | 'letter'
export type PaperChoice = 'auto' | PaperName

export interface Paper {
  name: PaperName
  label: string
  /** Verovio pixels: tenths of a millimetre. */
  width: number
  height: number
}

export const PAPERS: Record<PaperName, Paper> = {
  a4: { name: 'a4', label: 'A4', width: 2100, height: 2970 },
  letter: { name: 'letter', label: 'Letter', width: 2159, height: 2794 },
}

/** Where the paper size came from, to show next to "Auto". */
export type PaperSource = 'setting' | 'score' | 'region'

/** Regions where Letter is the usual paper. */
const LETTER_REGIONS = new Set(['US', 'CA', 'MX', 'PH', 'CL', 'CO', 'VE', 'GT', 'CR', 'PA', 'DO', 'PR', 'SV', 'NI', 'BZ'])

/** How far (mm, each side) a source page may be from A4 or Letter and still count as it. */
const TOLERANCE_MM = 8

const STORAGE_KEY = 'segno.paper'

export function savedPaperChoice(): PaperChoice {
  const v = localStorage.getItem(STORAGE_KEY)
  return v === 'a4' || v === 'letter' ? v : 'auto'
}

export function savePaperChoice(choice: PaperChoice) {
  if (choice === 'auto') localStorage.removeItem(STORAGE_KEY)
  else localStorage.setItem(STORAGE_KEY, choice)
}

export function choosePaper(choice: PaperChoice, musicxml: string): { paper: Paper; source: PaperSource } {
  if (choice !== 'auto') return { paper: PAPERS[choice], source: 'setting' }
  const fromScore = scorePaper(musicxml)
  if (fromScore) return { paper: fromScore, source: 'score' }
  return { paper: regionPaper(), source: 'region' }
}

/** A4 or Letter, if the MusicXML's page size (from the scanned PDF) is one of them. */
export function scorePaper(musicxml: string): Paper | null {
  const xml = new DOMParser().parseFromString(musicxml, 'application/xml')
  const num = (sel: string) => Number(xml.querySelector(sel)?.textContent ?? NaN)
  const mmPerTenth = num('defaults > scaling > millimeters') / num('defaults > scaling > tenths')
  const width = num('defaults > page-layout > page-width') * mmPerTenth
  const height = num('defaults > page-layout > page-height') * mmPerTenth
  if (!(width > 0 && height > 0)) return null
  return (
    Object.values(PAPERS).find(
      (p) => Math.abs(p.width / 10 - width) <= TOLERANCE_MM && Math.abs(p.height / 10 - height) <= TOLERANCE_MM,
    ) ?? null
  )
}

export function regionPaper(): Paper {
  try {
    const region = new Intl.Locale(navigator.language).maximize().region
    return region && LETTER_REGIONS.has(region) ? PAPERS.letter : PAPERS.a4
  } catch {
    return PAPERS.a4
  }
}
