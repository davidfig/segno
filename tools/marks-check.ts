/**
 * Boxed and circled marks: an outline Verovio draws with no fill must reach the stand as lines, with the letter
 * readable inside, and shapes that are meant to be solid must stay solid. MusicXML → Verovio → scene, in Node.
 *
 *   pnpm marks:check
 *
 * Exits non-zero when a mark is filled in, its outline is missing, or a solid shape isn't solid. A second or two.
 */
import './mini-dom'
import createVerovioModule from 'verovio/wasm'
import { VerovioToolkit } from 'verovio/esm'
import { SceneBuilder, type Scene } from '../src/layout/scene'
import { excerpt } from '../src/library/excerpt'

let failures = 0
const check = (ok: boolean, what: string, got?: unknown) => {
  if (ok) return console.log('ok  ', what)
  failures++
  console.log('FAIL', what, got === undefined ? '' : JSON.stringify(got))
}

const direction = (type: string) => `<direction placement="above"><direction-type>${type}</direction-type></direction>`
const quarter = (extra = '') => `<note><pitch><step>C</step><octave>5</octave></pitch><duration>2</duration><type>quarter</type>${extra}</note>`
const eighth = (beam: string) => `<note><pitch><step>E</step><octave>5</octave></pitch><duration>1</duration><type>eighth</type><beam number="1">${beam}</beam></note>`
const slur = (type: string) => `<notations><slur number="1" type="${type}"/></notations>`

/** 24 bars with the marks at bars 1, 7, 13 and 19, each bar with a beam and a slur. */
const MARKS: Record<number, string> = { 1: 'A', 7: 'B', 13: 'C', 19: 'D' }
const score = (extra: Record<number, string> = {}) =>
  `<score-partwise version="4.0"><part-list><score-part id="P1"><part-name>Trumpet</part-name></score-part></part-list><part id="P1">` +
  Array.from({ length: 24 }, (_, i) => i + 1)
    .map((n) =>
      `<measure number="${n}">` +
      (n === 1 ? '<attributes><divisions>2</divisions><key><fifths>0</fifths></key><time><beats>4</beats><beat-type>4</beat-type></time><clef><sign>G</sign><line>2</line></clef></attributes>' : '') +
      (MARKS[n] ? direction(`<rehearsal>${MARKS[n]}</rehearsal>`) : '') +
      (extra[n] ?? '') +
      quarter(slur('start')) + quarter(slur('stop')) + eighth('begin') + eighth('end') + quarter() +
      '</measure>')
    .join('') +
  '</part></score-partwise>'

const toolkit = new VerovioToolkit(await createVerovioModule())
toolkit.setOptions({ font: 'Bravura', svgAdditionalAttribute: ['measure@n'] })
function sceneOf(musicxml: string): Scene {
  if (!toolkit.loadData(musicxml)) throw new Error('Verovio could not read the test score')
  const builder = new SceneBuilder()
  for (let p = 1; p <= toolkit.getPageCount(); p++) builder.addPage(toolkit.renderToSVG(p))
  return builder.scene
}

/** What is drawn round a piece of text: whether something solid covers it, and the outline enclosing it. */
function around(scene: Scene, text: string) {
  const t = scene.texts.find((t) => t.text === text)
  if (!t) return null
  const x = t.anchor === 'middle' ? t.x : t.x + t.size * 0.3
  const y = t.y - t.size * 0.3 // about the middle of a capital
  const near = scene.lines.filter((l) => [l.x0, l.x1].every((v) => Math.abs(v - x) < 2000) && [l.y0, l.y1].every((v) => Math.abs(v - y) < 400))
  const meets = (x0: number, y0: number, dx: number, dy: number) =>
    near.some((l) => {
      // does the ray from the letter cross this line?
      const ex = l.x1 - l.x0, ey = l.y1 - l.y0
      const det = dx * -ey + dy * ex
      if (Math.abs(det) < 1e-9) return false
      const ax = l.x0 - x0, ay = l.y0 - y0
      const along = (ax * -ey + ay * ex) / det
      const on = (dx * ay - dy * ax) / det
      return along > 0 && on >= 0 && on <= 1
    })
  return {
    covered:
      scene.fills.some((f) => f.bbox[0] <= x && x <= f.bbox[2] && f.bbox[1] <= y && y <= f.bbox[3]) ||
      scene.dots.some((d) => ((x - d.cx) / d.rx) ** 2 + ((y - d.cy) / d.ry) ** 2 <= 1),
    enclosed: meets(x, y, 1, 0.01) && meets(x, y, -1, 0.01) && meets(x, y, 0.01, 1) && meets(x, y, 0.01, -1),
  }
}
function outlined(scene: Scene, text: string, where: string) {
  const a = around(scene, text)
  check(!!a && !a.covered && a.enclosed, `${where}: ${text} is readable in an outline, not filled in`, a)
}

const whole = sceneOf(score())
for (const letter of Object.values(MARKS)) outlined(whole, letter, 'whole piece')

const part = sceneOf(excerpt(score(), { bars: [17, 24] }))
check(part.measures.length === 8, 'bars 17 to 24 are eight bars', part.measures.length)
outlined(part, 'D', 'bars 17 to 24')

const others = sceneOf(score({
  3: direction('<words enclosure="rectangle">Boxed</words>'),
  10: direction('<rehearsal enclosure="circle">R</rehearsal>'),
  12: direction('<rehearsal enclosure="diamond">S</rehearsal>'),
  16: direction('<rehearsal enclosure="none">N</rehearsal>'),
}))
outlined(others, 'Boxed', 'words in a box')
outlined(others, 'R', 'a circled mark')
outlined(others, 'S', 'a mark in a diamond')
const plain = around(others, 'N')
check(!!plain && !plain.covered && !plain.enclosed, 'a mark with no enclosure has none', plain)

// the marks add nothing solid: the beams, slurs and barlines are the same with and without them
const unmarked = sceneOf(score().replace(/<direction\b[\s\S]*?<\/direction>/g, ''))
check(whole.fills.length === unmarked.fills.length && whole.dots.length === unmarked.dots.length, 'marks add no solid shapes', [whole.fills.length, unmarked.fills.length])
check(whole.fills.length >= 48, 'the 24 beams and 24 slurs are still solid', whole.fills.length)
const dotted = sceneOf(score().replace('<type>quarter</type>', '<type>quarter</type><dot/>'))
check(dotted.dots.length === whole.dots.length + 1, 'an augmentation dot is still a solid dot', [whole.dots.length, dotted.dots.length])

console.log(failures ? `\n${failures} failed` : '\nall good')
process.exit(failures ? 1 : 0)
