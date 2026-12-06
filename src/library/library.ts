/**
 * The library: every score the user has opened, kept on this device (IndexedDB) so it's there next time, and which
 * part of it they read. The sample that comes with Segno is in it from the start and can't be removed.
 *
 * Syncing across devices (the user's own storage) comes later; this is the local store it will sync.
 */
import type { Origin, PieceCredit } from './public-library'
import { scoreInfo, type ScorePart } from './score-file'

export interface Piece {
  id: string
  title: string
  composer: string
  fileName: string
  parts: ScorePart[]
  /** The part shown, for a score with several. */
  part: string | null
  added: number
  opened: number
  /** Comes with Segno: fetched from `url`, not stored. */
  builtIn?: boolean
  url?: string
  /** Added from the public library: which version and revision. */
  origin?: Origin
  /** The credit its licence asks for, shown in the library and on the page. */
  credit?: PieceCredit
  /** Opened from the public library to look at, not added: held in memory only, never stored. */
  preview?: boolean
}

export interface AddOptions {
  origin?: Origin
  credit?: PieceCredit
  /** The part to show first. */
  part?: string | null
}

const DB = 'segno'
const PIECES = 'pieces'
const SOURCES = 'sources' // the MusicXML, apart from the list so listing doesn't read every score
const LAST_KEY = 'segno.lastPiece'

export const SAMPLE: Piece = {
  id: 'sample:koussevitzky-concerto-bass',
  title: 'Concerto for Double Bass and Orchestra',
  composer: 'Serge Koussevitzky',
  fileName: 'koussevitzky-concerto-bass.musicxml',
  parts: [],
  part: null,
  added: 0,
  opened: 0,
  builtIn: true,
  url: '/samples/koussevitzky-concerto-bass.musicxml',
}

let db: Promise<IDBDatabase> | null = null

function open(): Promise<IDBDatabase> {
  db ??= new Promise((resolve, reject) => {
    const req = indexedDB.open(DB, 1)
    req.onupgradeneeded = () => {
      req.result.createObjectStore(PIECES, { keyPath: 'id' })
      req.result.createObjectStore(SOURCES)
    }
    req.onsuccess = () => resolve(req.result)
    req.onerror = () => reject(req.error)
  })
  return db
}

function request<T>(store: string, mode: IDBTransactionMode, run: (s: IDBObjectStore) => IDBRequest<T>): Promise<T> {
  return open().then(
    (d) =>
      new Promise<T>((resolve, reject) => {
        const req = run(d.transaction(store, mode).objectStore(store))
        req.onsuccess = () => resolve(req.result)
        req.onerror = () => reject(req.error)
      }),
  )
}

/** Every piece, the sample first, then by when it was last opened. */
export async function listPieces(): Promise<Piece[]> {
  const stored = await request<Piece[]>(PIECES, 'readonly', (s) => s.getAll()).catch(() => [])
  return [SAMPLE, ...stored.sort((a, b) => b.opened - a.opened)]
}

/**
 * Add a score the user opened (or replace the same file opened again); returns it. A piece from the public library is
 * the same piece again when it's the same version, whatever its file is called.
 */
export async function addPiece(xml: string, fileName: string, options: AddOptions = {}): Promise<Piece> {
  const info = scoreInfo(xml, fileName)
  const { origin, credit } = options
  const existing = (await listPieces()).find((p) =>
    !p.builtIn && (origin ? p.origin?.version === origin.version : !p.origin && p.fileName === fileName && p.title === info.title),
  )
  const wanted = options.part ?? existing?.part
  const now = Date.now()
  const piece: Piece = {
    id: existing?.id ?? `piece:${now.toString(36)}${Math.random().toString(36).slice(2, 6)}`,
    title: info.title,
    composer: info.composer,
    fileName,
    parts: info.parts,
    part: wanted && info.parts.some((p) => p.id === wanted) ? wanted : (info.parts[0]?.id ?? null),
    added: existing?.added ?? now,
    opened: now,
    ...(origin ? { origin } : {}),
    ...(credit ? { credit } : {}),
  }
  await request(SOURCES, 'readwrite', (s) => s.put(xml, piece.id))
  await request(PIECES, 'readwrite', (s) => s.put(piece))
  return piece
}

/** The MusicXML of a piece, whole (all its parts). */
export async function pieceSource(piece: Piece): Promise<string> {
  if (piece.builtIn) {
    const res = await fetch(piece.url!)
    if (!res.ok) throw new Error(`Could not load ${piece.fileName} (${res.status})`)
    return res.text()
  }
  const xml = await request<string | undefined>(SOURCES, 'readonly', (s) => s.get(piece.id))
  if (xml === undefined) throw new Error(`${piece.title} is missing from the library`)
  return xml
}

/** Remember the piece as opened now, with the part shown. */
export async function touchPiece(piece: Piece): Promise<void> {
  if (piece.preview) return
  localStorage.setItem(LAST_KEY, piece.id)
  if (piece.builtIn) return
  piece.opened = Date.now()
  await request(PIECES, 'readwrite', (s) => s.put(piece))
}

export async function removePiece(piece: Piece): Promise<void> {
  if (piece.builtIn) return
  await request(PIECES, 'readwrite', (s) => s.delete(piece.id))
  await request(SOURCES, 'readwrite', (s) => s.delete(piece.id))
  if (localStorage.getItem(LAST_KEY) === piece.id) localStorage.removeItem(LAST_KEY)
}

/** The piece open last time, else the sample. */
export async function lastPiece(): Promise<Piece> {
  const id = localStorage.getItem(LAST_KEY)
  return (await listPieces()).find((p) => p.id === id) ?? SAMPLE
}
