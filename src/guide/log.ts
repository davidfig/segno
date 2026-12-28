/**
 * The practice log, on this device: one record per step played, skipped or stopped, and the morning lip check-ins.
 * Kept in IndexedDB beside the library. Nothing here grades: it records what happened, in the review's own words.
 */

export type Outcome = 'done' | 'skipped' | 'tired'
export type Lips = 'fresh' | 'tired' | 'sore'

export interface StepRecord {
  id?: number
  /** Local date, yyyy-mm-dd. */
  date: string
  /** When it ended, ms since 1970. */
  at: number
  /** Who ran it: Segno's guide, a remote coach, or the player on their own. */
  source: 'guide' | 'remote' | 'own'
  block?: string
  step?: string
  title: string
  pieceId?: string
  section?: number
  bars?: [number, number]
  outcome: Outcome
  tempoSet?: number
  tempoKept?: number
  /** Notes whose pitch couldn't be measured. */
  unmeasured?: number
  /** How long the take or step lasted, and how much of it was sound. */
  seconds?: number
  voicedSeconds?: number
  summary?: string
  /** Bars the review pointed at. */
  places?: number[]
  note?: string
}

export interface CheckIn {
  date: string
  lips: Lips
  at: number
}

const DB = 'segno-practice'
const STEPS = 'steps'
const CHECKINS = 'checkins'

let opened: Promise<IDBDatabase> | null = null

function db(): Promise<IDBDatabase> {
  opened ??= new Promise((resolve, reject) => {
    const req = indexedDB.open(DB, 1)
    req.onupgradeneeded = () => {
      const d = req.result
      const steps = d.createObjectStore(STEPS, { keyPath: 'id', autoIncrement: true })
      steps.createIndex('date', 'date')
      d.createObjectStore(CHECKINS, { keyPath: 'date' })
    }
    req.onsuccess = () => resolve(req.result)
    req.onerror = () => reject(req.error)
  })
  return opened
}

function done<T>(req: IDBRequest<T>): Promise<T> {
  return new Promise((resolve, reject) => {
    req.onsuccess = () => resolve(req.result)
    req.onerror = () => reject(req.error)
  })
}

/** Today's date (or `t`'s) on the device's clock, yyyy-mm-dd. */
export function localDate(t = Date.now()): string {
  const d = new Date(t)
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`
}

/** Days from one yyyy-mm-dd to another. */
export function daysBetween(a: string, b: string): number {
  const t = (s: string) => Date.UTC(Number(s.slice(0, 4)), Number(s.slice(5, 7)) - 1, Number(s.slice(8, 10)))
  return Math.round((t(b) - t(a)) / 86_400_000)
}

/** Listeners told after each new record, so open views can refresh. */
const watchers = new Set<() => void>()
export function onLogChange(fn: () => void): () => void {
  watchers.add(fn)
  return () => watchers.delete(fn)
}
const changed = () => watchers.forEach((fn) => fn())

export async function addStep(record: Omit<StepRecord, 'date' | 'at'> & { at?: number }): Promise<StepRecord> {
  const at = record.at ?? Date.now()
  const full: StepRecord = { ...record, at, date: localDate(at) }
  const d = await db()
  full.id = (await done(d.transaction(STEPS, 'readwrite').objectStore(STEPS).add(full))) as number
  changed()
  return full
}

/** Steps on or after a date (yyyy-mm-dd), oldest first. */
export async function stepsSince(date: string): Promise<StepRecord[]> {
  const d = await db()
  const index = d.transaction(STEPS).objectStore(STEPS).index('date')
  return done(index.getAll(IDBKeyRange.lowerBound(date))) as Promise<StepRecord[]>
}

export async function allSteps(): Promise<StepRecord[]> {
  const d = await db()
  return done(d.transaction(STEPS).objectStore(STEPS).getAll()) as Promise<StepRecord[]>
}

export async function setCheckIn(lips: Lips, date = localDate()): Promise<void> {
  const d = await db()
  await done(d.transaction(CHECKINS, 'readwrite').objectStore(CHECKINS).put({ date, lips, at: Date.now() } satisfies CheckIn))
  changed()
}

export async function checkIn(date = localDate()): Promise<CheckIn | null> {
  const d = await db()
  return ((await done(d.transaction(CHECKINS).objectStore(CHECKINS).get(date))) as CheckIn | undefined) ?? null
}

export async function checkInsSince(date: string): Promise<CheckIn[]> {
  const d = await db()
  return done(d.transaction(CHECKINS).objectStore(CHECKINS).getAll(IDBKeyRange.lowerBound(date))) as Promise<CheckIn[]>
}

/** The whole log as one JSON file, for keeping or for a coach to read. */
export async function exportLog(): Promise<Blob> {
  const d = await db()
  const checkins = (await done(d.transaction(CHECKINS).objectStore(CHECKINS).getAll())) as CheckIn[]
  const steps = await allSteps()
  const body = { format: 1, exported: new Date().toISOString(), checkins, steps }
  return new Blob([JSON.stringify(body, null, 2)], { type: 'application/json' })
}
