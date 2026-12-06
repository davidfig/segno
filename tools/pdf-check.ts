/**
 * Read a PDF exported from notation software (src/pdf) and print every bar, as the Python prototype
 * (tools/pdf-reader-prototype/vecread.py) prints it, so the two can be diffed.
 *
 *   pnpm pdf:check score.pdf ["Contrabass,Cb." | "*"] [first last]
 *
 * With no label the parts are found as the app finds them. OUT=part.musicxml writes the MusicXML. Exits non-zero
 * when a bar doesn't add up.
 */
import { readFileSync, writeFileSync } from 'node:fs'
import { getDocument, OPS } from 'pdfjs-dist/legacy/build/pdf.mjs'
import { readNotationPdf } from '../src/pdf'
import type { Event } from '../src/pdf/read'

const [path, label, first, last] = process.argv.slice(2)
if (!path) {
  console.error('usage: pnpm pdf:check score.pdf ["Contrabass,Cb." | "*"] [first last]')
  process.exit(2)
}
const doc = await getDocument({ data: new Uint8Array(readFileSync(path)), fontExtraProperties: true, verbosity: 0 }).promise
const score = await readNotationPdf(doc, OPS, {
  labels: label ? label.split(',') : undefined,
  pages: first ? [Number(first), Number(last ?? first)] : undefined,
})

const ACC: Record<number, string> = { 1: '#', [-1]: 'b', 0: '', 2: '##', [-2]: 'bb' }
const show = (e: Event) =>
  e.kind === 'rest' ? `r${e.dur}` : `${e.chord ? '+' : ''}${e.step}${ACC[e.alter]}${e.octave}/${e.dur}${e.tieStart ? '~' : ''}`

let bad = 0
for (const part of score.parts) {
  if (score.parts.length > 1) console.log(`== ${part.name}`)
  part.measures.forEach((m, k) => {
    let flag = m.warn.length ? `  !! ${m.warn.join('; ')}` : ''
    if (m.inferred) flag += `  (${m.inferred})`
    if (m.warn.length) bad++
    const clef = m.endClef ? `${m.endClef[0]}${m.endClef[1]}` : '--'
    const key = m.fifths >= 0 ? `+${m.fifths}` : `${m.fifths}`
    console.log(`p${String(m.page).padStart(2)} m${String(k + 1).padStart(3)} ${m.time[0]}/${m.time[1]} k${key} ${clef}: ${m.events.map(show).join(' ')}${flag}`)
  })
}
const total = score.parts.reduce((n, p) => n + p.measures.length, 0)
console.log(`\n${total} measures, ${bad} with warnings`)
for (const mk of score.header?.marks ?? [])
  console.log(`${mk.foot ? 'foot' : 'head'} ${mk.justify.padEnd(6)} ${mk.size.toFixed(1).padStart(4)}pt ${(mk.type ?? '-').padEnd(9)} ${mk.text}`)
if (process.env.OUT) writeFileSync(process.env.OUT, score.musicxml)
process.exit(bad ? 1 : 0)
