/**
 * Reading a score the user opens: MusicXML as text (.musicxml, .xml) or compressed (.mxl), or a PDF exported from
 * notation software (read by src/pdf), into MusicXML text, with what the library shows of it (title, composer) and
 * its parts.
 *
 * A score with several parts is shown one part at a time: Segno is for a player reading their own part, and the
 * practice partner follows one line of music. `onePart` cuts the others out before engraving.
 */
import type { Original } from './originals'
import { readZip } from './zip'

export interface ScorePart {
  id: string
  name: string
}

export interface ScoreInfo {
  title: string
  composer: string
  parts: ScorePart[]
}

/** The MusicXML in a file, or an error that says what to do instead. */
export async function readScoreFile(file: File): Promise<string> {
  return (await readScore(file)).xml
}

/** The MusicXML in a file and, for a PDF, the PDF itself with where each bar came from in it. */
export async function readScore(file: File): Promise<{ xml: string; original?: Original }> {
  const name = file.name.toLowerCase()
  const ext = name.slice(name.lastIndexOf('.') + 1)
  const bytes = new Uint8Array(await file.arrayBuffer())
  if (ext === 'pdf' || isPdf(bytes)) return fromPdf(bytes, file.name)
  if (ext === 'mid' || ext === 'midi') throw new Error(`${file.name}: MIDI has no engraving to read. Open it in a notation program and export MusicXML.`)
  if (ext === 'mscz' || ext === 'mscx' || ext === 'sib' || ext === 'musx' || ext === 'dorico') {
    throw new Error(`${file.name}: export MusicXML from the program that made it (File → Export → MusicXML).`)
  }
  // a ZIP whatever its name says (some programs save .mxl as .xml or .musicxml, and the reverse)
  const xml = isZip(bytes) ? await fromMxl(bytes, file.name) : decodeText(bytes)
  checkMusicXml(xml, file.name)
  return { xml }
}

function isPdf(bytes: Uint8Array) {
  return bytes[0] === 0x25 && bytes[1] === 0x50 && bytes[2] === 0x44 && bytes[3] === 0x46 // %PDF
}

/** The music in a PDF exported from notation software. pdf.js and the reader load only when a PDF is opened. */
async function fromPdf(bytes: Uint8Array, fileName: string): Promise<{ xml: string; original: Original }> {
  const [pdfjs, worker, { readNotationPdf }] = await Promise.all([
    import('pdfjs-dist'),
    import('pdfjs-dist/build/pdf.worker.min.mjs?url'),
    import('../pdf'),
  ])
  pdfjs.GlobalWorkerOptions.workerSrc = worker.default
  // pdf.js takes the buffer over to its worker, so it gets a copy
  const task = pdfjs.getDocument({ data: bytes.slice(), fontExtraProperties: true, verbosity: 0 })
  const doc = await task.promise.catch(() => {
    throw new Error(`${fileName}: not a readable PDF`)
  })
  try {
    const score = await readNotationPdf(doc, pdfjs.OPS)
    const bars = score.parts.reduce((n, p) => n + p.measures.length, 0)
    const off = score.parts.reduce((n, p) => n + p.measures.filter((m) => m.warn.length).length, 0)
    if (off) console.info(`${fileName}: ${off} of ${bars} bars read don't add up to their time signature`)
    const original: Original = {
      pdf: new Blob([bytes.slice().buffer], { type: 'application/pdf' }),
      bars: Object.fromEntries(score.bars.map((b, i) => [`P${i + 1}`, b])),
    }
    return { xml: score.musicxml, original }
  } catch (err) {
    const why = err instanceof Error ? err.message : String(err)
    throw new Error(`${fileName}: ${why}. Export MusicXML from the notation program, or convert a scan to MusicXML first.`)
  } finally {
    void task.destroy()
  }
}

function isZip(bytes: Uint8Array) {
  return bytes[0] === 0x50 && bytes[1] === 0x4b && bytes[2] === 0x03 && bytes[3] === 0x04
}

/** UTF-8 or UTF-16 (with its byte-order mark), as MusicXML may be either. */
function decodeText(bytes: Uint8Array): string {
  if (bytes[0] === 0xff && bytes[1] === 0xfe) return new TextDecoder('utf-16le').decode(bytes)
  if (bytes[0] === 0xfe && bytes[1] === 0xff) return new TextDecoder('utf-16be').decode(bytes)
  return new TextDecoder().decode(bytes)
}

/** The score in a compressed MusicXML file: the root file META-INF/container.xml names, else the one .xml at the top. */
async function fromMxl(bytes: Uint8Array, fileName: string): Promise<string> {
  const entries = readZip(bytes)
  const container = entries.find((e) => e.name === 'META-INF/container.xml')
  let path: string | null = null
  if (container) {
    const doc = new DOMParser().parseFromString(decodeText(await container.read()), 'application/xml')
    const roots = [...doc.getElementsByTagName('rootfile')]
    const root = roots.find((r) => !r.getAttribute('media-type') || r.getAttribute('media-type')!.includes('musicxml')) ?? roots[0]
    path = root?.getAttribute('full-path') ?? null
  }
  const entry =
    entries.find((e) => e.name === path) ??
    entries.find((e) => !e.name.includes('/') && /\.(musicxml|xml)$/i.test(e.name))
  if (!entry) throw new Error(`${fileName}: no score inside this compressed MusicXML file`)
  return decodeText(await entry.read())
}

function checkMusicXml(xml: string, fileName: string) {
  const doc = new DOMParser().parseFromString(xml, 'application/xml')
  if (doc.querySelector('parsererror')) throw new Error(`${fileName}: not a readable XML file`)
  const root = doc.documentElement.localName
  if (root === 'score-timewise') throw new Error(`${fileName}: timewise MusicXML isn't supported; export it partwise`)
  if (root !== 'score-partwise') throw new Error(`${fileName}: not a MusicXML score`)
  if (!doc.getElementsByTagName('part').length) throw new Error(`${fileName}: the score has no music in it`)
}

/** Title, composer and parts, for the library. `fileName` is the fallback title. */
export function scoreInfo(xml: string, fileName = 'Untitled'): ScoreInfo {
  const doc = new DOMParser().parseFromString(xml, 'application/xml')
  const text = (el: Element | null | undefined) => el?.textContent?.replace(/\s+/g, ' ').trim() ?? ''
  const credit = (type: string) =>
    text([...doc.querySelectorAll('credit')].find((c) => text(c.querySelector('credit-type')) === type)?.querySelector('credit-words'))
  const work = text(doc.querySelector('work > work-title'))
  const movement = text(doc.querySelector('movement-title'))
  const title = credit('title') || (work && movement && work !== movement ? `${work}: ${movement}` : work || movement) ||
    fileName.replace(/\.[^.]+$/, '')
  const composer = text(doc.querySelector('identification > creator[type="composer"]')) || credit('composer')
  const parts = [...doc.querySelectorAll('part-list > score-part')].map((p, i) => ({
    id: p.getAttribute('id') ?? `P${i + 1}`,
    name: text(p.querySelector('part-name')) || text(p.querySelector('score-instrument > instrument-name')) || `Part ${i + 1}`,
  }))
  return { title, composer, parts }
}

/** The score with only one part left in it (and the part groups that held more, gone). */
export function onePart(xml: string, partId: string): string {
  const doc = new DOMParser().parseFromString(xml, 'application/xml')
  const list = doc.querySelector('part-list')
  if (!list) return xml
  for (const p of [...list.querySelectorAll('score-part')]) if (p.getAttribute('id') !== partId) p.remove()
  for (const g of [...list.querySelectorAll('part-group')]) g.remove()
  for (const p of [...doc.querySelectorAll('score-partwise > part')]) if (p.getAttribute('id') !== partId) p.remove()
  // as on a printed part: the instrument's name at the top of the page, not in front of the first staff
  const kept = list.querySelector('score-part')
  const name = kept?.querySelector('part-name')
  if (name?.textContent?.trim()) {
    name.setAttribute('print-object', 'no')
    kept!.querySelector('part-abbreviation')?.setAttribute('print-object', 'no')
    const credit = doc.createElement('credit')
    credit.setAttribute('page', '1')
    const type = doc.createElement('credit-type')
    type.textContent = 'part name'
    const words = doc.createElement('credit-words')
    words.textContent = name.textContent.trim()
    credit.append(type, words)
    // credits come after <defaults> (or <identification>, <movement-title>…) and before the part list
    list.parentNode!.insertBefore(credit, list)
  }
  return new XMLSerializer().serializeToString(doc)
}
