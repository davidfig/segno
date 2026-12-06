/**
 * The PDF a piece was read from, kept with it so the stand can show a bar as it was printed, and where each bar came
 * from in it. Only pieces read from a PDF have one.
 *
 * Kept in a database of its own, apart from the library's: a PDF is far bigger than its MusicXML, and the library's
 * list never needs it.
 */
import type { BarSource } from '../pdf'

export type { BarSource } from '../pdf'

export interface Original {
  pdf: Blob
  /** Each part's bars, by the MusicXML part id (P1, P2…). */
  bars: Record<string, BarSource[]>
}

const DB = 'segno-originals'
const STORE = 'originals'

let db: Promise<IDBDatabase> | null = null

function open(): Promise<IDBDatabase> {
  db ??= new Promise((resolve, reject) => {
    const req = indexedDB.open(DB, 1)
    req.onupgradeneeded = () => req.result.createObjectStore(STORE)
    req.onsuccess = () => resolve(req.result)
    req.onerror = () => reject(req.error)
  })
  return db
}

function request<T>(mode: IDBTransactionMode, run: (s: IDBObjectStore) => IDBRequest<T>): Promise<T> {
  return open().then(
    (d) =>
      new Promise<T>((resolve, reject) => {
        const req = run(d.transaction(STORE, mode).objectStore(STORE))
        req.onsuccess = () => resolve(req.result)
        req.onerror = () => reject(req.error)
      }),
  )
}

export function saveOriginal(pieceId: string, original: Original): Promise<unknown> {
  return request('readwrite', (s) => s.put(original, pieceId))
}

export function getOriginal(pieceId: string): Promise<Original | null> {
  return request<Original | undefined>('readonly', (s) => s.get(pieceId)).then((o) => o ?? null, () => null)
}

export function removeOriginal(pieceId: string): Promise<unknown> {
  return request('readwrite', (s) => s.delete(pieceId)).catch(() => undefined)
}

/** The bars that may be wrong in one part, by bar number. */
export function doubtfulBars(original: Original | null, partId: string | null): Map<string, BarSource[]> {
  const out = new Map<string, BarSource[]>()
  for (const bar of original?.bars[partId ?? 'P1'] ?? []) {
    if (!bar.warn.length) continue
    out.set(bar.number, [...(out.get(bar.number) ?? []), bar])
  }
  return out
}
