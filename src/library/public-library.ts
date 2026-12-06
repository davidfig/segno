/**
 * Segno's public library: public-domain music anyone can search and add (library.segno.band, built from the
 * segno-library repo). The catalogue is one JSON file, downloaded and searched here on the device; adding a piece
 * copies its MusicXML into the user's own library, so it works offline and never changes under the player.
 *
 * Every score carries the credit its licence asks for. Adding one writes that credit into the MusicXML (the rights
 * line at the foot of the page), so Segno shows it on the music and any copy made from it keeps it.
 */
import { readZip } from './zip'

/**
 * Where the library is. `localStorage['segno.libraryUrl']` points one browser at another copy (a local
 * `pnpm dev` of segno-library on http://localhost:5250, say); VITE_LIBRARY_URL does it for a build.
 */
export const LIBRARY_URL: string = (() => {
  try {
    const own = localStorage.getItem('segno.libraryUrl')
    if (own) return own.replace(/\/$/, '')
  } catch {
    // storage blocked: use the default
  }
  return (import.meta.env.VITE_LIBRARY_URL as string | undefined) ?? 'https://library.segno.band'
})()

/** The catalogue format this code reads (tools/build.ts FORMAT in segno-library). */
const FORMAT = 1
const CACHE = 'segno-public-library'

export interface CataloguePerson {
  id: string
  name: string
  display: string
  aliases?: string[]
  born?: number
  died?: number | null
}

export interface CatalogueWork {
  id: string
  composers: string[]
  lyricists?: string[]
  title: string
  aliases?: string[]
  catalogue?: { system: string; number: string }[]
  key?: string
  instrumentation: string[]
  ensemble: string
  movements?: string[] | number
  genre?: string
}

export interface CatalogueVersion {
  id: string
  work: string
  kind: 'edition' | 'arrangement' | 'transcription' | 'simplified' | 'corrected'
  basedOn?: { version?: string; edition?: string; year?: number; url?: string }
  credits: { role: string; person?: string; name?: string }[]
  source: { site: string; url: string }
  licence: { id: string; name: string; url: string; shareAlike: boolean }
  attribution: string
  parts: { id: string; name: string; instrument?: string }[]
  bars: number
  check: { level: 'auto' | 'spot-checked' | 'proofread'; barsAddUp: string }
  file: string
  sha256: string
  bytes: number
  rev: number
  revised: string
  revNote: string
}

export interface Catalogue {
  format: number
  built: string
  instruments: Record<string, string>
  people: CataloguePerson[]
  works: CatalogueWork[]
  versions: CatalogueVersion[]
}

interface Meta {
  format: number
  built: string
  sha256: string
}

/** Where a piece in the user's library came from, when it came from the public library. */
export interface Origin {
  library: 'segno-public'
  work: string
  version: string
  rev: number
  sha256: string
}

/** The credit a piece must show, from its licence. */
export interface PieceCredit {
  text: string
  licence: string
  licenceUrl: string
  source: string
}

// --- getting the catalogue: from the cache when it's current, so browsing works offline

let loaded: Promise<Catalogue> | null = null

/** The catalogue: the cached copy if the server's is the same (or the server can't be reached), else a fresh one. */
export function catalogue(): Promise<Catalogue> {
  loaded ??= fetchCatalogue().catch((err) => {
    loaded = null
    throw err
  })
  return loaded
}

async function fetchCatalogue(): Promise<Catalogue> {
  const cache = 'caches' in globalThis ? await caches.open(CACHE).catch(() => null) : null
  const url = `${LIBRARY_URL}/catalogue.json`
  const cached = await cache?.match(url)
  let meta: Meta | null = null
  try {
    const res = await fetch(`${LIBRARY_URL}/catalogue.meta.json`, { cache: 'no-cache' })
    if (res.ok) meta = (await res.json()) as Meta
  } catch {
    // offline: use what we have
  }
  if (cached && (!meta || cached.headers.get('x-segno-sha256') === meta.sha256)) {
    return check(await cached.json())
  }
  if (!meta && !cached) throw new Error("Can't reach the public library. Check the connection and try again.")
  const res = await fetch(url, { cache: 'no-cache' })
  if (!res.ok) throw new Error(`The public library answered ${res.status}`)
  const text = await res.text()
  if (meta && (await sha256Hex(new TextEncoder().encode(text))) !== meta.sha256) {
    // published mid-fetch; the next open picks up the new one
    console.warn('public library: catalogue changed while downloading')
  }
  await cache?.put(url, new Response(text, { headers: { 'content-type': 'application/json', 'x-segno-sha256': meta?.sha256 ?? '' } }))
  return check(JSON.parse(text))
}

function check(c: Catalogue): Catalogue {
  if (c.format !== FORMAT) throw new Error('The public library has a newer format than this version of Segno. Update Segno to browse it.')
  return c
}

async function sha256Hex(bytes: Uint8Array): Promise<string> {
  const digest = await crypto.subtle.digest('SHA-256', bytes as Uint8Array<ArrayBuffer>)
  return [...new Uint8Array(digest)].map((b) => b.toString(16).padStart(2, '0')).join('')
}

// --- searching

/** One work in the results, with its versions. */
export interface Result {
  work: CatalogueWork
  composers: CataloguePerson[]
  versions: CatalogueVersion[]
}

export interface Query {
  text: string
  /** An instrument ID (strings.viola): only versions with a part for it. */
  instrument?: string
}

/** Lower case, no accents, catalogue numbers run together: "Dvořák Op. 96" → "dvorak op96". */
export function fold(s: string): string {
  return s
    .toLowerCase()
    .normalize('NFD')
    .replace(/[̀-ͯ]/g, '')
    .replace(/ß/g, 'ss')
    .replace(/\b(op|no|k|kv|d|bwv|hob|b|woo|sz|h)\s*\.?\s*(?=[\divx])/g, '$1')
    .replace(/[^\p{L}\p{N}♭♯:]+/gu, ' ')
    .trim()
}

const indexes = new WeakMap<Catalogue, Map<string, string>>()

/** Each work's searchable text: titles, aliases, catalogue numbers, key, composers' names. */
function index(c: Catalogue): Map<string, string> {
  let idx = indexes.get(c)
  if (idx) return idx
  const people = new Map(c.people.map((p) => [p.id, p]))
  idx = new Map(
    c.works.map((w) => {
      const names = [...w.composers, ...(w.lyricists ?? [])].flatMap((id) => {
        const p = people.get(id)
        return p ? [p.display, p.name, ...(p.aliases ?? [])] : []
      })
      const numbers = (w.catalogue ?? []).map((n) => `${n.system} ${n.number}`)
      return [w.id, fold([w.title, ...(w.aliases ?? []), ...numbers, w.key ?? '', w.genre ?? '', ...names].join(' '))]
    }),
  )
  indexes.set(c, idx)
  return idx
}

const LEVEL_ORDER = { proofread: 0, 'spot-checked': 1, auto: 2 }

/** Works matching every word of the query, best first; each with the versions that match the instrument. */
export function search(c: Catalogue, q: Query, limit = 100): Result[] {
  const words = fold(q.text).split(' ').filter(Boolean)
  const idx = index(c)
  const people = new Map(c.people.map((p) => [p.id, p]))
  const byWork = new Map<string, CatalogueVersion[]>()
  for (const v of c.versions) {
    if (q.instrument && !v.parts.some((p) => p.instrument === q.instrument)) continue
    byWork.set(v.work, [...(byWork.get(v.work) ?? []), v])
  }
  const results: (Result & { score: number })[] = []
  for (const w of c.works) {
    const versions = byWork.get(w.id)
    if (!versions) continue
    const hay = idx.get(w.id) ?? ''
    if (!words.every((word) => hay.includes(word))) continue
    // whole words and title words rank higher than parts of words
    const title = fold(w.title)
    const score = words.reduce((s, word) => s + (new RegExp(`\\b${word}\\b`).test(hay) ? 2 : 1) + (title.includes(word) ? 1 : 0), 0)
    results.push({
      work: w,
      composers: w.composers.map((id) => people.get(id)).filter((p): p is CataloguePerson => !!p),
      versions: versions.sort((a, b) => LEVEL_ORDER[a.check.level] - LEVEL_ORDER[b.check.level]),
      score,
    })
  }
  results.sort(
    (a, b) =>
      b.score - a.score ||
      (a.composers[0]?.name ?? '').localeCompare(b.composers[0]?.name ?? '') ||
      a.work.title.localeCompare(b.work.title, undefined, { numeric: true }),
  )
  return results.slice(0, limit)
}

/** Instruments that have at least one part in the catalogue, by name. */
export function instruments(c: Catalogue): { id: string; name: string }[] {
  const used = new Set(c.versions.flatMap((v) => v.parts.map((p) => p.instrument).filter(Boolean)))
  return Object.entries(c.instruments)
    .filter(([id]) => used.has(id))
    .map(([id, name]) => ({ id, name }))
}

// --- describing a version

const SITES: Record<string, string> = {
  openscore: 'OpenScore',
  mutopia: 'Mutopia',
  commons: 'Wikimedia Commons',
  imslp: 'IMSLP',
  contributor: 'contributed',
  segno: 'Segno',
}

export function siteName(site: string): string {
  return SITES[site] ?? site
}

/** "OpenScore String Quartets, transcribed by flutemouse · CC0 1.0". */
export function creditLine(v: CatalogueVersion): string {
  return `${v.attribution} · ${v.licence.name}`
}

export function pieceCredit(v: CatalogueVersion): PieceCredit {
  return { text: v.attribution, licence: v.licence.name, licenceUrl: v.licence.url, source: v.source.url }
}

export const CHECK_LABEL = { auto: 'checked automatically', 'spot-checked': 'spot-checked', proofread: 'proofread' }

// --- adding a version to the user's library

/** A version's MusicXML, with its credit written in. Verifies the file against the catalogue's hash. */
export async function fetchVersion(v: CatalogueVersion): Promise<string> {
  const res = await fetch(`${LIBRARY_URL}/${v.file}`)
  if (!res.ok) throw new Error(`Couldn't download ${v.file} (${res.status})`)
  const bytes = new Uint8Array(await res.arrayBuffer())
  if ((await sha256Hex(bytes)) !== v.sha256) throw new Error('The downloaded score is damaged (its checksum is wrong). Try again.')
  return withCredit(await mxlText(bytes), `${v.attribution} · ${v.licence.name}`)
}

async function mxlText(bytes: Uint8Array): Promise<string> {
  const decode = (b: Uint8Array) => new TextDecoder().decode(b)
  if (!(bytes[0] === 0x50 && bytes[1] === 0x4b)) return decode(bytes)
  const entries = readZip(bytes)
  const container = entries.find((e) => e.name === 'META-INF/container.xml')
  const path = container ? /full-path="([^"]+)"/.exec(decode(await container.read()))?.[1] : undefined
  const entry = entries.find((e) => e.name === path) ?? entries.find((e) => !e.name.includes('/') && /\.(xml|musicxml)$/i.test(e.name))
  if (!entry) throw new Error('No score inside the downloaded file')
  return decode(await entry.read())
}

/**
 * Write the credit into the score: <rights> in its identification, and the copyright line at the foot of page 1
 * (replacing the file's own, or placed under the bottom margin when it has none and its page size is known).
 */
export function withCredit(xml: string, credit: string): string {
  const doc = new DOMParser().parseFromString(xml, 'application/xml')
  const root = doc.documentElement
  const make = (name: string, text?: string) => {
    const el = doc.createElement(name)
    if (text !== undefined) el.textContent = text
    return el
  }
  let ident = root.querySelector(':scope > identification')
  if (!ident) {
    ident = make('identification')
    const after = root.querySelector(':scope > movement-title') ?? root.querySelector(':scope > movement-number') ?? root.querySelector(':scope > work')
    root.insertBefore(ident, after ? after.nextSibling : root.firstChild)
  }
  for (const r of ident.querySelectorAll(':scope > rights')) r.remove()
  // <rights> follows <creator> in the schema
  const creators = ident.querySelectorAll(':scope > creator')
  const anchor = creators.length ? creators[creators.length - 1].nextSibling : ident.firstChild
  ident.insertBefore(make('rights', credit), anchor)

  const rightsCredits = [...root.querySelectorAll(':scope > credit')].filter(
    (c) => c.querySelector('credit-type')?.textContent?.trim() === 'rights',
  )
  const pageOne = rightsCredits.find((c) => (c.getAttribute('page') ?? '1') === '1')?.querySelector('credit-words')
  if (pageOne) {
    for (const c of rightsCredits) {
      const words = c.querySelector('credit-words')
      if (words) words.textContent = credit
    }
  } else {
    const num = (sel: string) => Number(root.querySelector(sel)?.textContent ?? NaN)
    const width = num('defaults > page-layout > page-width')
    const bottom = num('defaults > page-layout > page-margins > bottom-margin')
    if (width > 0 && bottom > 0) {
      const c = make('credit')
      c.setAttribute('page', '1')
      c.append(make('credit-type', 'rights'))
      const words = make('credit-words', credit)
      words.setAttribute('default-x', String(width / 2))
      words.setAttribute('default-y', String(bottom * 0.6))
      words.setAttribute('justify', 'center')
      words.setAttribute('valign', 'bottom')
      words.setAttribute('font-size', '8')
      c.append(words)
      // credits come after <defaults> and before <part-list>
      root.insertBefore(c, root.querySelector(':scope > part-list'))
    }
  }
  return new XMLSerializer().serializeToString(doc)
}

/** The part to show first: the one for the player's instrument if there is one, else the first. */
export function preferredPart(v: CatalogueVersion, instrument?: string): string | null {
  return (instrument && v.parts.find((p) => p.instrument === instrument)?.id) || v.parts[0]?.id || null
}
