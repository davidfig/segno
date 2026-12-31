/**
 * Upload addresses: how a coach sends a score as a file instead of typing it into a tool call. `upload_score` opens one;
 * the coach posts one file to it, and the relay hands that to the stand as an ordinary `add_score`.
 *
 * An address takes one file, for ten minutes. The open ones are kept on the stand's WebSocket (its attachment, which
 * outlives the Durable Object sleeping and goes when the socket closes), so they end when the stand disconnects or gets
 * a new link, and the relay still stores nothing. No Worker types here, so tools/remote-check.ts can test it in Node.
 */

export const UPLOAD_MINUTES = 10
/** As much as `add_score` takes. */
export const MAX_BYTES = 900_000
/** Open at once on one stand; the oldest goes first. Keeps the attachment well under its 16 KB. */
const MAX_OPEN = 10

export interface Upload {
  token: string
  name: string
  open: boolean
  expires: number
}

/** A file that can't be taken, with the HTTP status that says so. */
export class Refused extends Error {
  readonly status: number
  constructor(status: number, message: string) {
    super(message)
    this.status = status
  }
}

export const live = (uploads: Upload[], now: number) => uploads.filter((u) => u.expires > now)

/** The open address with this token, if its time isn't up. */
export const findUpload = (uploads: Upload[], token: string, now: number) => live(uploads, now).find((u) => u.token === token)

/** The open addresses with a new one added. */
export function openUpload(uploads: Upload[], token: string, name: string, open: boolean, now: number): Upload[] {
  const added = { token, name: name.slice(0, 200), open, expires: now + UPLOAD_MINUTES * 60_000 }
  return [...live(uploads, now), added].slice(-MAX_OPEN)
}

/** 160 random bits, in letters and digits. */
export function newToken(): string {
  return [...crypto.getRandomValues(new Uint8Array(32))].map((b) => 'abcdefghijklmnopqrstuvwxyz234567'[b & 31]).join('')
}

/** How much of a refused body is read and thrown away, so the sender gets the answer and not a dropped connection. */
const MAX_DRAIN = 10_000_000

export async function drain(body: ReadableStream<Uint8Array> | null): Promise<void> {
  await readLimited(body, 0).catch(() => {})
}

/** The body, refused when it is over the limit, whatever its Content-Length says. Never holds more than the limit. */
export async function readLimited(body: ReadableStream<Uint8Array> | null, limit = MAX_BYTES): Promise<Uint8Array> {
  if (!body) return new Uint8Array()
  const reader = body.getReader()
  let chunks: Uint8Array[] = []
  let size = 0
  for (;;) {
    const { done, value } = await reader.read()
    if (done) break
    size += value.length
    if (size <= limit) chunks.push(value)
    else chunks = []
    if (size > MAX_DRAIN) {
      void reader.cancel().catch(() => {})
      break
    }
  }
  if (size > limit) throw new Refused(413, 'That score is over 900 KB; Segno takes MusicXML up to 900 KB this way.')
  const out = new Uint8Array(size)
  let at = 0
  for (const c of chunks) {
    out.set(c, at)
    at += c.length
  }
  return out
}

/**
 * The MusicXML text in an uploaded file: UTF-8, or UTF-16 with its byte-order mark. Only the first element is looked at
 * here; the stand reads the whole document before it adds it.
 */
export function musicXmlText(bytes: Uint8Array): string {
  if (!bytes.length) throw new Refused(422, 'The file is empty. With curl, send it with --data-binary @file.')
  if (bytes[0] === 0x50 && bytes[1] === 0x4b) throw new Refused(422, 'That is a compressed file (.mxl). Send uncompressed MusicXML (.musicxml or .xml).')
  const encoding = bytes[0] === 0xff && bytes[1] === 0xfe ? 'utf-16le' : bytes[0] === 0xfe && bytes[1] === 0xff ? 'utf-16be' : 'utf-8'
  let text: string
  try {
    text = new TextDecoder(encoding, { fatal: true, ignoreBOM: false }).decode(bytes)
  } catch {
    throw new Refused(422, "That isn't MusicXML text in UTF-8 or UTF-16.")
  }
  const root = rootElement(text)
  if (root === 'score-timewise') throw new Refused(422, "Timewise MusicXML isn't supported; export it partwise.")
  if (root !== 'score-partwise') throw new Refused(422, "That isn't MusicXML: it doesn't start with <score-partwise>.")
  return text
}

/** The document's first element, past the XML declaration, comments and doctype. */
function rootElement(text: string): string | null {
  let at = 0
  for (;;) {
    while (/\s/.test(text.charAt(at))) at++
    const end = text.startsWith('<?', at) ? '?>' : text.startsWith('<!--', at) ? '-->' : /^<!doctype/i.test(text.slice(at, at + 9)) ? '>' : null
    // a doctype may hold declarations of its own, in brackets
    if (end === '>') {
      const subset = /^[^>[]*\[/.exec(text.slice(at, at + 1000))
      if (subset) at = text.indexOf(']', at + subset[0].length)
      if (at < 0) return null
    }
    if (!end) return /^<([\w.-]+)[\s/>]/.exec(text.slice(at, at + 100))?.[1] ?? null
    const close = text.indexOf(end, at + (end === '>' ? 1 : 2))
    if (close < 0) return null
    at = close + end.length
  }
}
