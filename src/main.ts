import { engrave } from './layout/verovio'
import { placePageText } from './layout/credits'
import { choosePaper, savedPaperChoice, savePaperChoice, type PaperChoice } from './layout/paper'
import { buildScene, type Measure, type NotePlace, type Scene } from './layout/scene'
import { Renderer, THEME, type Disc, type Highlight, type Label } from './render/renderer'
import { Camera } from './view/camera'
import { Listener, type Source } from './practice/listener'
import type { FindingKind, Review } from './practice/review'
import type { ScoreEvent } from './practice/score'
import type { PracticeSession } from './practice/session'

const SAMPLE = '/samples/koussevitzky-concerto-bass.musicxml'

const stage = document.getElementById('stage')!
const status = document.getElementById('status')!
const resetButton = document.getElementById('reset')!
const listenButton = document.getElementById('listen') as HTMLButtonElement
const demoButton = document.getElementById('demo') as HTMLButtonElement
const paperSelect = document.getElementById('paper') as HTMLSelectElement
const reviewPanel = document.getElementById('review')!
const reviewSummary = document.getElementById('review-summary')!
const reviewPlaces = document.getElementById('review-places')!
const camera = new Camera(stage)
const renderer = new Renderer(
  document.getElementById('gl') as HTMLCanvasElement,
  document.getElementById('text') as HTMLCanvasElement,
  camera,
)

let dirty = true
let scene: Scene | null = null
let timeline: ScoreEvent[] = []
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
  if (practice) {
    turnAhead()
    showFollowStatus()
  }
  if (dirty) {
    dirty = false
    renderer.render()
  }
  requestAnimationFrame(frame)
}

const HOVER_PAD = 360 // two staff spaces above and below the staff

stage.addEventListener('pointermove', (e) => {
  if (!scene || e.buttons) return
  const r = stage.getBoundingClientRect()
  const [wx, wy] = camera.toWorld(e.clientX - r.left, e.clientY - r.top)
  const hit =
    scene.measures.find((m) => wx >= m.x0 && wx <= m.x1 && wy >= m.y0 - HOVER_PAD && wy <= m.y1 + HOVER_PAD) ?? null
  if (hit !== hovered) {
    hovered = hit
    updateOverlay()
    if (!practice) status.textContent = hit ? `Bar ${hit.index + 1}` : idleStatus()
  }
})

function summary() {
  if (!scene) return ''
  return `${scene.measures.length} bars · ${scene.pages.length} pages · ${scene.instances.length} glyphs`
}

function idleStatus() {
  return review ? review.summary : summary()
}

// --- where each score event is on the page

interface EventPlace {
  heads: NotePlace[]
  x: number
  y: number
  page: number
  measure: Measure | null
}

let places: (EventPlace | null)[] = []
/** First event on or after each page, for page turns and the follower's hint. */
let firstOnPage: number[] = []

function placeEvents() {
  if (!scene) return
  const byId = new Map(scene.measures.map((m) => [m.id, m]))
  places = timeline.map((e) => {
    const heads = e.ids.map((id) => scene!.notes.get(id)).filter((h): h is NotePlace => !!h)
    const measure = byId.get(e.measureId) ?? null
    if (heads.length) {
      const x = heads.reduce((a, h) => a + h.x, 0) / heads.length
      const y = heads.reduce((a, h) => a + h.y, 0) / heads.length
      return { heads, x, y, page: heads[0].page, measure }
    }
    if (measure) return { heads, x: (measure.x0 + measure.x1) / 2, y: (measure.y0 + measure.y1) / 2, page: measure.page, measure }
    return null
  })
  firstOnPage = scene.pages.map((_, p) => {
    const i = places.findIndex((pl) => pl && pl.page >= p)
    return i < 0 ? timeline.length - 1 : i
  })
}

// --- overlays: hover, the follow cursor, the review's marks

const KIND_ORDER: FindingKind[] = ['wrong', 'not-heard', 'intonation', 'rhythm']
const LABEL_SIZE = 240 // world units, a staff space and a third
const LABEL_FONT = '600 {size}px -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif' // as the renderer draws it
const LABEL_GAP = 40 // world units of clear space kept around a label
const HEAD_HALF = { x: 130, y: 100 } // a notehead's half-extent, in world units
let followIndex: number | null = null
let focused: number | null = null

interface Box {
  x0: number
  y0: number
  x1: number
  y1: number
}

const overlaps = (a: Box, b: Box) => a.x0 < b.x1 && b.x0 < a.x1 && a.y0 < b.y1 && b.y0 < a.y1
const measurer = document.createElement('canvas').getContext('2d')!

/** The box a line of text covers, from its baseline: ascent ~0.75 of the size, descent ~0.2. */
function textBox(text: string, font: string, size: number, x: number, y: number, anchor: 'start' | 'middle' | 'end', pad = 0): Box {
  measurer.font = font.replace('{size}', String(size))
  const w = measurer.measureText(text).width
  const x0 = anchor === 'middle' ? x - w / 2 : anchor === 'end' ? x - w : x
  return { x0: x0 - pad, y0: y - size * 0.75 - pad, x1: x0 + w + pad, y1: y + size * 0.2 + pad }
}

/** What a mark's label must not cover: the score's text (bar numbers, dynamics, directions) and its noteheads. */
const obstacleCache = new WeakMap<Scene, Box[]>()
function scoreObstacles(s: Scene): Box[] {
  let boxes = obstacleCache.get(s)
  if (!boxes) {
    boxes = s.texts.map((t) => {
      const font = `${t.italic ? 'italic ' : ''}${t.bold ? 'bold ' : ''}{size}px "Times New Roman", Times, serif`
      return textBox(t.text, font, t.size, t.x, t.y, t.anchor)
    })
    for (const h of s.notes.values()) {
      boxes.push({ x0: h.x - HEAD_HALF.x, y0: h.y - HEAD_HALF.y, x1: h.x + HEAD_HALF.x, y1: h.y + HEAD_HALF.y })
    }
    obstacleCache.set(s, boxes)
  }
  return boxes
}

function updateOverlay() {
  if (!scene) return
  const rects: Highlight[] = []
  const discs: Disc[] = []
  const labels: Label[] = []
  const barRect = (m: Measure, color?: string, alpha?: number): Highlight => ({
    x0: m.x0, y0: m.y0 - HOVER_PAD, x1: m.x1, y1: m.y1 + HOVER_PAD, color, alpha,
  })
  if (hovered) rects.push(barRect(hovered))
  const followed = followIndex !== null ? places[followIndex] : null
  if (followed?.measure) rects.push(barRect(followed.measure, THEME.follow, 0.12))
  if (followed) for (const h of followed.heads) discs.push({ x: h.x, y: h.y, r: 190, color: THEME.follow, alpha: 0.5 })
  const focusPlace = focused !== null ? places[focused] : null
  if (focusPlace?.measure) rects.push(barRect(focusPlace.measure, THEME.follow, 0.22))

  if (review) {
    const byEvent = new Map<number, FindingKind[]>()
    const marks = new Map<string, { short: string; earlier: boolean }>()
    for (const m of review.marks) {
      byEvent.set(m.event, [...(byEvent.get(m.event) ?? []), m.kind])
      marks.set(`${m.event}:${m.kind}`, m)
    }
    // labels sit above the staff and move up until they clear the score's own text, its noteheads, and each other
    const obstacles = [...scoreObstacles(scene)]
    for (const [event, kinds] of [...byEvent].sort((a, b) => a[0] - b[0])) {
      const place = places[event]
      if (!place) continue
      // what the latest attempt had comes first; what only an earlier one had is drawn faintly
      const mark = (kind: FindingKind) => marks.get(`${event}:${kind}`)!
      kinds.sort((a, b) => Number(mark(a).earlier) - Number(mark(b).earlier) || KIND_ORDER.indexOf(a) - KIND_ORDER.indexOf(b))
      const faint = mark(kinds[0]).earlier
      for (const h of place.heads.length ? place.heads : [place]) {
        discs.push({ x: h.x, y: h.y, r: 170, color: THEME.marks[kinds[0]], alpha: faint ? 0.14 : 0.32 })
      }
      let y = (place.measure ? place.measure.y0 : place.y) - 200
      for (const kind of kinds) {
        const { short: text, earlier } = mark(kind)
        const box = (baseline: number) =>
          textBox(text, LABEL_FONT, LABEL_SIZE, place.x, baseline, 'middle', LABEL_GAP)
        while (obstacles.some((b) => overlaps(b, box(y)))) y -= LABEL_SIZE * 0.25
        obstacles.push(box(y))
        labels.push({ x: place.x, y, text, size: LABEL_SIZE, color: THEME.marks[kind], alpha: earlier ? 0.45 : 1 })
        y -= LABEL_SIZE * 1.15
      }
    }
  }
  renderer.setHighlights(rects, discs)
  renderer.setLabels(labels)
  dirty = true
}

// --- listening

const listener = new Listener()
let practice: PracticeSession | null = null
let review: Review | null = null
/** The page the player was last heard on, and the page turned ahead from (so it isn't turned back to). */
let followPage = -1
let turnedAheadFrom = -1
let lastStatus = ''

const TURN_AHEAD_SECONDS = 2.5

async function startListening(source: Source) {
  if (!timeline.length) return
  clearReview()
  followIndex = null
  followPage = -1
  turnedAheadFrom = -1
  listenButton.textContent = 'Stop'
  listenButton.classList.add('on')
  status.textContent = 'Starting…'
  try {
    practice = await listener.start(timeline, source)
  } catch (err) {
    stopListening(false)
    status.textContent = err instanceof DOMException && err.name === 'NotAllowedError'
      ? 'Segno needs the microphone to listen'
      : `Could not listen: ${err instanceof Error ? err.message : err}`
    return
  }
  practice.follower.hint = () => {
    const after = camera.page + camera.spread
    return { first: firstOnPage[camera.page] ?? 0, last: (firstOnPage[after] ?? timeline.length) - 1 }
  }
  practice.onFollow = (update) => {
    followIndex = update.index
    const page = places[update.index]?.page ?? -1
    // act on the moment the player reaches another page, never continuously, so a turn by hand isn't fought
    if (page >= 0 && page !== followPage) {
      followPage = page
      if (camera.fitted && !camera.isCurrent(page)) camera.showPage(page)
    }
    updateOverlay()
  }
}

/** Turn ahead when the player is on the spread's last page and its end is a couple of seconds away. */
function turnAhead() {
  if (!practice || !scene || !camera.fitted || !practice.follower.locked) return
  const lastShown = Math.min(scene.pages.length - 1, camera.page + camera.spread - 1)
  const next = lastShown + 1
  if (followPage !== lastShown || next >= scene.pages.length || turnedAheadFrom === lastShown) return
  const left = practice.follower.timeUntil(firstOnPage[next], practice.now)
  if (left < TURN_AHEAD_SECONDS) {
    turnedAheadFrom = lastShown
    camera.showPage(next)
  }
}

function showFollowStatus() {
  if (!practice) return
  const f = practice.follower
  let text = 'Listening, start anywhere'
  if (f.locked && f.position >= 0) {
    const bpm = Math.round(60 / f.secondsPerQuarter)
    text = `Bar ${timeline[f.position].bar} · ♩ ≈ ${bpm}`
  } else if (f.position >= 0) {
    text = `Listening (last heard in bar ${timeline[f.position].bar})`
  }
  if (text !== lastStatus) status.textContent = lastStatus = text
}

function stopListening(showReview = true) {
  const session = listener.stop()
  practice = null
  lastStatus = ''
  listenButton.textContent = 'Listen'
  listenButton.classList.remove('on')
  followIndex = null
  if (session && showReview) {
    review = session.finish()
    openReview()
  }
  updateOverlay()
  status.textContent = idleStatus()
}

listenButton.addEventListener('click', () => {
  // let page-turn pedals (Space, Page Down) reach the music rather than this button
  listenButton.blur()
  if (practice || listener.listening) stopListening()
  else startListening('microphone')
})

// --- the review

function openReview() {
  if (!review) return
  reviewSummary.textContent = review.places.length
    ? `${review.summary}. ${review.places.length} ${review.places.length === 1 ? 'bar' : 'bars'} to look at.`
    : `${review.summary}. Nothing stood out.`
  reviewPlaces.replaceChildren(
    ...review.places.map((place) => {
      const li = document.createElement('li')
      const bar = document.createElement('div')
      bar.className = 'bar'
      bar.textContent = `Bar ${place.bar}`
      const ul = document.createElement('ul')
      for (const item of place.items) {
        const row = document.createElement('li')
        const dot = document.createElement('span')
        dot.className = 'dot'
        dot.style.background = THEME.marks[item.kind]
        row.append(dot, item.of > 1 ? `${item.text} (${item.times} of ${item.of} times)` : item.text)
        ul.append(row)
      }
      li.append(bar, ul)
      li.addEventListener('click', () => {
        for (const other of reviewPlaces.children) other.classList.remove('focused')
        li.classList.add('focused')
        focused = place.event
        const page = places[place.event]?.page
        if (page !== undefined && !camera.isCurrent(page)) camera.showPage(page)
        updateOverlay()
      })
      return li
    }),
  )
  reviewPanel.hidden = false
}

function clearReview() {
  review = null
  focused = null
  reviewPanel.hidden = true
  updateOverlay()
}

document.getElementById('review-close')!.addEventListener('click', () => {
  reviewPanel.hidden = true
  focused = null
  updateOverlay()
})
document.getElementById('review-clear')!.addEventListener('click', () => {
  clearReview()
  status.textContent = idleStatus()
})

// --- the music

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
  const engraved = await engrave(xml, { pageWidth: paper.width, pageHeight: paper.height })
  const laidOut = performance.now()
  scene = buildScene(engraved.pages)
  scene.texts.push(...placePageText(engraved.pageText, scene.pages, engraved.margin))
  timeline = engraved.timeline
  placeEvents()
  renderer.setScene(scene)
  renderer.resize()
  camera.resize(stage.clientWidth, stage.clientHeight)
  camera.setPages(scene.pages)
  updateOverlay()
  status.textContent = idleStatus()
  if (import.meta.env.DEV) Object.assign(window, { segno: { camera, scene, renderer, timeline, demo, listener } })
  console.info(
    `engraved in ${Math.round(laidOut - started)} ms, scene in ${Math.round(performance.now() - laidOut)} ms`,
  )
  dirty = true
}

// --- dev only: a synthetic take, played aloud through the same listener, for trying this without an instrument

/** The default take (bars 18–40) jumps from 30 back to 26; any other range plays straight through unless told to jump. */
async function demo(fromBar = 18, toBar = 40, jumpAfter = fromBar === 18 ? 30 : 0, jumpTo = fromBar === 18 ? 26 : 0) {
  if (!import.meta.env.DEV || !timeline.length) return
  if (practice) stopListening(false)
  const { synthTake } = await import('./practice/synth')
  const page = places[timeline.findIndex((e) => e.bar === fromBar)]?.page
  if (page !== undefined) camera.showPage(page)
  await startListening((context) => {
    const take = synthTake(timeline, { sampleRate: context.sampleRate, fromBar, toBar, jumpAfter, jumpTo })
    for (const m of take.mistakes) console.info(`demo take: ${m.kind} at bar ${timeline[m.event].bar}, ${m.detail}`)
    const buffer = context.createBuffer(1, take.samples.length, context.sampleRate)
    buffer.copyToChannel(take.samples as Float32Array<ArrayBuffer>, 0)
    const node = context.createBufferSource()
    node.buffer = buffer
    node.connect(context.destination)
    node.onended = () => practice && stopListening()
    node.start()
    return node
  })
}

if (import.meta.env.DEV) {
  demoButton.hidden = false
  demoButton.addEventListener('click', () => {
    demoButton.blur()
    demo().catch(fail)
  })
}

requestAnimationFrame(frame)
load(SAMPLE).catch(fail)

function fail(err: unknown) {
  status.textContent = String(err)
  console.error(err)
}
