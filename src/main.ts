import { engrave } from './layout/verovio'
import { placePageText } from './layout/credits'
import { choosePaper, savedPaperChoice, savePaperChoice, type PaperChoice } from './layout/paper'
import { buildScene, type Measure, type Scene } from './layout/scene'
import { Renderer } from './render/renderer'
import { Camera } from './view/camera'

const SAMPLE = '/samples/koussevitzky-concerto-bass.musicxml'

const stage = document.getElementById('stage')!
const status = document.getElementById('status')!
const resetButton = document.getElementById('reset')!
const paperSelect = document.getElementById('paper') as HTMLSelectElement
const camera = new Camera(stage)
const renderer = new Renderer(
  document.getElementById('gl') as HTMLCanvasElement,
  document.getElementById('text') as HTMLCanvasElement,
  camera,
)

let dirty = true
let scene: Scene | null = null
let hovered: Measure | null = null
let pageFade: number[] = []
let lastFrame = performance.now()

const FADE_MS = 180 // time constant of the fade as pages come into and out of the spread

/** Ease each page's fade toward 0 (in the spread being read) or 1; true while still moving. */
function updatePageFade(dt: number): boolean {
  if (!scene) return false
  const k = 1 - Math.exp(-dt / FADE_MS)
  let moving = false
  pageFade = scene.pages.map((_, i) => {
    const target = camera.isCurrent(i) ? 0 : 1
    const from = pageFade[i] ?? target
    const next = Math.abs(target - from) < 0.005 ? target : from + (target - from) * k
    if (next !== target) moving = true
    return next
  })
  renderer.setPageFade(pageFade)
  return moving
}

camera.onChange = () => (dirty = true)
camera.onFitChange = (fitted) => (resetButton.hidden = fitted)
resetButton.addEventListener('click', () => camera.reset())

function frame(now: number) {
  const dt = Math.min(100, now - lastFrame)
  lastFrame = now
  if (updatePageFade(dt)) dirty = true
  if (renderer.resize()) {
    camera.resize(stage.clientWidth, stage.clientHeight)
  }
  if (dirty) {
    dirty = false
    renderer.render()
  }
  requestAnimationFrame(frame)
}

stage.addEventListener('pointermove', (e) => {
  if (!scene || e.buttons) return
  const r = stage.getBoundingClientRect()
  const [wx, wy] = camera.toWorld(e.clientX - r.left, e.clientY - r.top)
  const pad = 360 // two staff spaces above and below the staff
  const hit = scene.measures.find((m) => wx >= m.x0 && wx <= m.x1 && wy >= m.y0 - pad && wy <= m.y1 + pad) ?? null
  if (hit !== hovered) {
    hovered = hit
    renderer.setHighlights(hit ? [{ x0: hit.x0, y0: hit.y0 - pad, x1: hit.x1, y1: hit.y1 + pad }] : [])
    status.textContent = hit ? `Bar ${hit.index + 1}` : summary()
    dirty = true
  }
})

function summary() {
  if (!scene) return ''
  return `${scene.measures.length} bars · ${scene.pages.length} pages · ${scene.instances.length} glyphs`
}

let source = ''

paperSelect.value = savedPaperChoice()
paperSelect.addEventListener('change', () => {
  savePaperChoice(paperSelect.value as PaperChoice)
  if (source) show(source).catch(fail)
})

async function load(url: string) {
  return show(await (await fetch(url)).text())
}

async function show(xml: string) {
  source = xml
  const started = performance.now()
  const { paper, source: from } = choosePaper(paperSelect.value as PaperChoice, xml)
  // "Auto" says what it picked, and why
  paperSelect.options[0].textContent = from === 'setting' ? 'Auto' : `Auto (${paper.label}, from the ${from === 'score' ? 'score' : 'region'})`
  const { pages, pageText, margin } = await engrave(xml, { pageWidth: paper.width, pageHeight: paper.height })
  const engraved = performance.now()
  scene = buildScene(pages)
  scene.texts.push(...placePageText(pageText, scene.pages, margin))
  renderer.setScene(scene)
  renderer.resize()
  camera.resize(stage.clientWidth, stage.clientHeight)
  camera.setPages(scene.pages)
  status.textContent = summary()
  if (import.meta.env.DEV) Object.assign(window, { hemiola: { camera, scene, renderer } })
  console.info(
    `engraved in ${Math.round(engraved - started)} ms, scene in ${Math.round(performance.now() - engraved)} ms`,
  )
  dirty = true
}

requestAnimationFrame(frame)
load(SAMPLE).catch(fail)

function fail(err: unknown) {
  status.textContent = String(err)
  console.error(err)
}
