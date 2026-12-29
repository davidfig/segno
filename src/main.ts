import './ui/select'
import type { SegnoSelect } from './ui/select'
import { engrave, type EngravedPage } from './layout/verovio'
import { placePageText } from './layout/credits'
import { saveBarNumbers, savedBarNumbers, type BarNumbers } from './layout/bar-numbers'
import { choosePaper, savedPaperChoice, savePaperChoice, type PaperChoice } from './layout/paper'
import { SceneBuilder, type Measure, type NotePlace, type Scene } from './layout/scene'
import { Renderer, THEME, type Disc, type Highlight, type Label } from './render/renderer'
import { Camera } from './view/camera'
import { captureProblem, type Source } from './practice/capture'
import { CountFollower, type Count } from './practice/count-follower'
import { Listener } from './practice/listener'
import { tunerView } from './tuner/tuner-view'
import { sharedAudio } from './metronome/metronome'
import { metronomeView } from './metronome/metronome-view'
import { THRESHOLDS, type FindingKind, type Review } from './practice/review'
import type { AirBar, ScoreEvent } from './practice/score'
import type { PracticeSession } from './practice/session'
import { takeOver } from './practice/take-end'
import { addPiece, lastPiece, listPieces, pieceSource, removePiece, touchPiece, type Piece } from './library/library'
import { onePart, readScore, scoreInfo } from './library/score-file'
import { doubtfulBars, getOriginal, removeOriginal, saveOriginal, type BarSource, type Original } from './library/originals'
import { closeOriginal, drawOriginalBar } from './view/original-bar'
import { fetchVersion, pieceCredit, preferredPart, type Catalogue, type CatalogueVersion } from './library/public-library'
import { publicView } from './library/public-view'
import { catalogue, fold, search } from './library/public-library'
import { describeExcerpt, excerpt, sectionsOf, type Excerpt } from './library/excerpt'
import { coachCard } from './guide/coach'
import { dockPlacer } from './view/dock-place'
import { dock, makeDialog, onDialogOpen } from './ui/dialog'
import { guideView, logTake, takeContext } from './guide/guide'
import type { Target } from './guide/programme'
import type { Stand, TakeResult } from './guide/stand'
import { remoteControl } from './remote/remote'

const stage = document.getElementById('stage')!
const status = document.getElementById('status')!
const resetButton = document.getElementById('reset')!
const listenButton = document.getElementById('listen') as HTMLButtonElement
const demoButton = document.getElementById('demo') as HTMLButtonElement
const paperSelect = document.getElementById('paper') as SegnoSelect
// (kept on Escape, which also fits the page: after a take of the player's own nothing would bring it back)
const reviewDialog = makeDialog(document.getElementById('review')!, { title: 'Review', onClose: closeReview, column: 0, keep: true })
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
/** The PDF the piece on the stand was read from, if it was, and the bars of the part shown that may be wrong. */
let original: Original | null = null
let doubts = new Map<string, BarSource[]>()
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

/** Set once the metronome is: where it would start follows the page on the stand. */
let refreshMetronome = () => {}
camera.onChange = () => {
  dirty = true
  refreshMetronome()
}
camera.onFitChange = (fitted) => (resetButton.hidden = fitted)
resetButton.addEventListener('click', () => camera.reset())

function frame(now: number) {
  const dt = Math.min(100, now - lastFrame)
  lastFrame = now
  if (updatePageFade(dt)) dirty = true
  if (renderer.resize()) {
    camera.resize(stage.clientWidth, stage.clientHeight)
    dockPlace.resized()
  }
  if (practice) {
    turnAhead()
    showFollowStatus()
    if (autoStop && takeOver(practice)) stopListening(true, 'end')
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
    if (!practice && !busyCount) status.textContent = hit ? barStatus(hit) : idleStatus()
  }
})

function summary() {
  if (!scene) return ''
  const count = (n: number, one: string) => `${n} ${one}${n === 1 ? '' : 's'}`
  const doubtful = scene.measures.filter((m) => doubts.has(m.n)).length
  return `${count(scene.measures.length, 'bar')} · ${count(scene.pages.length, 'page')} · ${count(scene.instances.length, 'glyph')}` +
    (doubtful ? ` · ${doubtful} may be misread` : '')
}

function barStatus(m: Measure) {
  const why = doubts.get(m.n)
  return why ? `Bar ${m.n || m.index + 1} may be misread: ${why.flatMap((b) => b.warn).join('; ')} · tap to see the original` : `Bar ${m.index + 1}`
}

// --- bars that may be misread (read from a PDF), and the original beside them

const originalCard = document.createElement('aside')
originalCard.id = 'original'
originalCard.hidden = true
document.body.append(originalCard)

/** Show a bar as it was printed, in a card at the foot of the stand. */
async function showOriginal(m: Measure) {
  const bars = doubts.get(m.n)
  if (!original || !bars) return
  const head = document.createElement('header')
  const title = document.createElement('h2')
  title.textContent = `Bar ${m.n} as printed`
  const close = document.createElement('button')
  close.type = 'button'
  close.textContent = '×'
  close.setAttribute('aria-label', 'Close')
  close.addEventListener('click', () => (originalCard.hidden = true))
  head.append(title, close)
  const why = document.createElement('p')
  why.textContent = `Segno read this bar as not adding up (${bars.flatMap((b) => b.warn).join('; ')}). Here it is in the PDF it came from.`
  const width = Math.min(560, window.innerWidth - 56)
  const pdf = original.pdf
  const canvases = await Promise.all(bars.map((b) => drawOriginalBar(pdf, b, width)))
  if (original?.pdf !== pdf) return // another piece went on the stand meanwhile
  originalCard.replaceChildren(head, why, ...canvases)
  originalCard.hidden = false
}

camera.onTap = (x, y) => {
  if (!scene || !doubts.size) return false
  const [wx, wy] = camera.toWorld(x, y)
  const hit = scene.measures.find((m) => doubts.has(m.n) && wx >= m.x0 && wx <= m.x1 && wy >= m.y0 - HOVER_PAD && wy <= m.y1 + HOVER_PAD)
  if (!hit) return false
  showOriginal(hit).catch(fail)
  return true
}

function idleStatus() {
  return review ? review.summary : summary()
}

/** Steps the user is waiting on (reading a file, downloading, laying out); the status line spins while any run. */
let busyCount = 0

async function working<T>(text: string, work: () => Promise<T>): Promise<T> {
  busyCount++
  status.classList.add('busy')
  status.textContent = text
  // let the line paint before work that may hold the main thread (the PDF reader runs on it)
  await new Promise<void>((done) => {
    requestAnimationFrame(() => setTimeout(done))
    setTimeout(done, 100)
  })
  try {
    return await work()
  } finally {
    if (--busyCount === 0) status.classList.remove('busy')
  }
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
/** Quarters before that event that the page is needed: when bars of air come first on it. */
let airOnPage: number[] = []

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
  airOnPage = firstOnPage.map((i, p) => timeline[i]?.air?.find((a) => byId.get(a.measureId)?.page === p)?.before ?? 0)
}

// --- overlays: hover, the follow cursor, the review's marks

const KIND_ORDER: FindingKind[] = ['wrong', 'not-heard', 'intonation', 'rhythm']
const LABEL_SIZE = 240 // world units, a staff space and a third
const LABEL_FONT = '600 {size}px -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif' // as the renderer draws it
const LABEL_GAP = 40 // world units of clear space kept around a label
const LOST = 'Lost you here: play on'
const LOST_SIZE = 480 // world units: read from behind an instrument
const LOST_HALF = 2700 // about half that label's width, in world units: it stays on the page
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
  // (not during a take: a green box on a bar that may be misread was taken for the place)
  if (!practice) for (const m of scene.measures) if (doubts.has(m.n)) rects.push(barRect(m, THEME.doubt, 0.14))
  // (not during a take: a pointer left over another bar would look like the place)
  if (hovered && !practice) rects.push(barRect(hovered))
  // where the player is. Unsure, the box stays at the last sure place, paler and without its note; lost, it goes, and
  // the bar where they were last heard says so
  const followed = followIndex !== null ? places[followIndex] : null
  const sureness = practice?.place.sureness ?? 'sure'
  if (waitingIn) {
    // blowing, with nothing to hear: all the air bars, paler, until the playing goes on
    // (looked up again, since laying the music out anew gives the bars other ids)
    const air = new Set(timeline[(followIndex ?? -2) + 1]?.air?.map((a) => a.measureId))
    for (const m of scene.measures) if (air.has(m.id)) rects.push(barRect(m, THEME.follow, 0.14))
  } else if (followed?.measure && sureness !== 'lost') rects.push(barRect(followed.measure, THEME.follow, sureness === 'sure' ? 0.3 : 0.14))
  if (followed?.measure && sureness === 'lost') {
    const m = followed.measure
    const page = scene.pages[m.page]
    const x = Math.max(page.x + LOST_HALF, Math.min(page.x + page.width - LOST_HALF, (m.x0 + m.x1) / 2))
    rects.push(barRect(m, THEME.lost, 0.14))
    labels.push({ x, y: m.y0 - HOVER_PAD - 80, text: LOST, size: LOST_SIZE, color: THEME.lost })
  }
  if (followed && sureness === 'sure' && !waitingIn) for (const h of followed.heads) discs.push({ x: h.x, y: h.y, r: 190, color: THEME.follow, alpha: 0.5 })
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
listener.onLost = () => {
  stopListening() // what was heard until then counts
  status.textContent = 'The microphone went away: press Listen to start again'
}
let practice: PracticeSession | null = null
let review: Review | null = null
/** The page the player was last heard on, and the page turned ahead from (so it isn't turned back to). */
let followPage = -1
let turnedAheadFrom = -1
/** The bars of air Segno is waiting through. */
let waitingIn: AirBar[] | null = null
let lastStatus = ''
/** Listen started the metronome (to count in), so Stop stops it too. */
let metronomeForListen = false
/** During a take that is counted in: note where the count leads, which a tempo change while it counts moves. */
let noteCount: () => void = () => {}
/** The metronome is counting in: the status line shows the count, not the follower. */
let countingIn = false
/** When this take started listening (performance.now), and whether it ends by itself after the last note. */
let takeStarted = 0
let autoStop = false
let lastTake: TakeResult | null = null
let takeWaiters: ((t: TakeResult) => void)[] = []

const TURN_AHEAD_SECONDS = 2.5

/** Resolves to whether it is listening: not if that failed, or it was stopped or started again meanwhile. */
async function startListening(source: Source, countIn?: boolean, clicks?: boolean): Promise<boolean> {
  if (!timeline.length) return false
  takeStarted = performance.now()
  tuner.duringTake(true)
  clearReview()
  followIndex = null
  followPage = -1
  turnedAheadFrom = -1
  listenButton.textContent = 'Stop'
  listenButton.classList.add('on')
  status.textContent = 'Starting…'
  // a bar counted in (by the guide, a coach, or Listen when it is set to): the take starts where that leads, and is
  // followed by the beat, not by pitch. With no count-in, a metronome already going included, it goes by pitch
  const { listenMode } = metronomeUi
  const countsIn =
    countIn === undefined
      ? source === 'microphone' && !metronomeUi.metronome.running && listenMode !== 'off'
      : countIn && (clicks !== undefined || !metronomeUi.metronome.running)
  // (kept here once known: after a count-in alone the metronome stops before the beat it leads to)
  let led: { time: number; q: number; bar: number; secondsPerQuarter: number } | null = null
  let counting = false
  const lead = () => {
    const { metronome } = metronomeUi
    if (counting && metronome.downbeat) led = { ...metronome.downbeat, secondsPerQuarter: 60 / metronome.qpmAt(metronome.bar) }
    return led
  }
  const count: Count = {
    get q() {
      return lead()?.q ?? 0
    },
    get bar() {
      return lead()?.bar ?? 0
    },
    get secondsPerQuarter() {
      return lead()?.secondsPerQuarter ?? 1
    },
    at: () => {
      const beat = lead()
      return beat && listener.sessionTime(beat.time)
    },
    clicking: () => metronomeUi.metronome.active && metronomeUi.metronome.sound,
  }
  try {
    // on the metronome's audio clock, so each click can be told apart from the playing
    practice = await listener.start(timeline, source, sharedAudio(), countsIn ? count : undefined)
  } catch (err) {
    if (err instanceof DOMException && err.name === 'AbortError') return false // stopped, or started again, meanwhile
    stopListening(false)
    status.textContent = captureProblem(err)
    return false
  }
  updateOverlay() // without the marks that aren't about where the player is
  const session = practice
  const metronome = metronomeUi.metronome
  if (countsIn) {
    // the guide's card says whether it clicks on through the take (`clicks`); otherwise it does, unless Listen is set to
    // count in only
    metronomeForListen = true
    await metronomeUi.start(1, clicks === undefined && listenMode === 'count', clicks === false)
    counting = true
    lead()
    noteCount = lead
  }
  if (practice !== session) return false // stopped while the metronome was starting
  // the tempo the player is keeping to, until the follower has heard enough to say
  if (metronome.running) practice.follower.secondsPerQuarter = metronome.beatSeconds / metronome.meterAt(metronome.bar).beatQuarters
  practice.follower.hint = practice.place.hint = () => {
    const after = camera.page + camera.spread
    return { first: firstOnPage[camera.page] ?? 0, last: (firstOnPage[after] ?? timeline.length) - 1 }
  }
  practice.onPlace = (place, note) => {
    // the metronome counts on from wherever the player went (a repeat, a jump back); in a take that goes by its count
    // the player follows it
    const metronome = metronomeUi.metronome
    const moved = place.sureness === 'sure' && place.index !== followIndex
    if (metronome.running && !countsIn && moved) {
      const at = listener.contextTime(note.start)
      if (at !== null) metronome.moveTo(timeline[place.index].q, at)
    }
    followIndex = place.index < 0 ? null : place.index
    const page = places[place.index]?.page ?? -1
    // act on the moment the player reaches another page, never continuously, so a turn by hand isn't fought
    if (page >= 0 && page !== followPage) {
      followPage = page
      if (camera.isCurrent(page)) camera.reading = page
      else if (camera.fitted) camera.showPage(page)
    }
    updateOverlay()
  }
  return true
}

/** Turn ahead when the player is on the spread's last page and its end is a couple of seconds away. */
function turnAhead() {
  if (!practice || !scene || !camera.fitted || practice.place.sureness !== 'sure') return
  const lastShown = Math.min(scene.pages.length - 1, camera.page + camera.spread - 1)
  const next = lastShown + 1
  // (no places while the music is being laid out again)
  if (firstOnPage[next] === undefined || followPage !== lastShown || next >= scene.pages.length || turnedAheadFrom === lastShown) return
  const spq = practice.place.secondsPerQuarter ?? 0
  const left = practice.place.timeUntil(firstOnPage[next], practice.now) - airOnPage[next] * spq
  if (left < TURN_AHEAD_SECONDS) {
    turnedAheadFrom = lastShown
    camera.showPage(next)
  }
}

function showFollowStatus() {
  if (!practice || countingIn) return
  const f = practice.follower
  let text = f instanceof CountFollower ? 'Listening, from the count-in' : 'Listening, start anywhere'
  const { index, sureness } = practice.place
  const air = practice.place.airAt(practice.now)
  if (air !== waitingIn) {
    waitingIn = air
    updateOverlay()
  }
  if (index >= 0) {
    const { bar } = timeline[index]
    if (air) {
      const [from, to] = [air[0].bar, air[air.length - 1].bar]
      text = `Air: ${from === to ? `bar ${from}` : `bars ${from}–${to}`}. Waiting for you at bar ${timeline[index + 1].bar}`
    } else if (sureness === 'sure') text = `Bar ${bar} · ♩ ≈ ${Math.round(60 / (practice.place.secondsPerQuarter ?? f.secondsPerQuarter))}`
    else if (sureness === 'unsure') text = `Near bar ${bar}, not sure where`
    else text = `Lost you after bar ${bar}: play on, and it will find you after a few clear notes`
  }
  if (text !== lastStatus) status.textContent = lastStatus = text
}

function stopListening(showReview = true, endedBy: 'end' | 'stop' = 'stop') {
  const session = listener.stop()
  tuner.duringTake(false)
  autoStop = false
  if (metronomeForListen || metronomeUi.metronome.quiet) metronomeUi.stop()
  metronomeForListen = false
  noteCount = () => {}
  countingIn = false
  practice = null
  lastStatus = ''
  listenButton.textContent = 'Listen'
  listenButton.classList.remove('on')
  followIndex = null
  waitingIn = null
  if (session && showReview) {
    review = session.finish()
    openReview(takeContext.source !== 'guide') // the guide's card says it in a line, and can open it
    lastTake = takeResult(session, review, endedBy)
    const waiting = takeWaiters
    takeWaiters = []
    for (const w of waiting) w(lastTake)
    logTake(lastTake).catch(console.error)
  }
  updateOverlay()
  status.textContent = idleStatus()
}

/** What a take was, for the guide, the log and a remote coach. */
function takeResult(session: PracticeSession, r: Review, endedBy: 'end' | 'stop'): TakeResult {
  const f = session.follower
  const m = metronomeUi.metronome
  const lastNote = session.notes[session.notes.length - 1]
  return {
    title: [piece?.title ?? 'Untitled', describeExcerpt(excerptNow, sectionCount)].filter(Boolean).join(', '),
    pieceId: piece ? (piece.origin?.version ?? piece.id.replace(/^public:/, '')) : '',
    section: excerptNow?.section,
    bars: excerptNow?.bars,
    seconds: (performance.now() - takeStarted) / 1000,
    voicedSeconds: session.notes.reduce((t, n) => t + Math.max(0, n.end - n.start), 0),
    tempoSet: Math.round(m.qpm),
    tempoKept: f.passes.length && f.secondsPerQuarter > 0 ? Math.round(60 / f.secondsPerQuarter) : undefined,
    passes: r.passes.map((p) => ({ firstBar: p.firstBar, lastBar: p.lastBar })),
    summary: r.summary,
    places: r.places.map((p) => ({ bar: p.bar, items: p.items.map((i) => (i.of > 1 ? `${i.text} (${i.times} of ${i.of} times)` : i.text)) })),
    unmeasured: r.unmeasured,
    endedBy,
    at: Date.now(),
    playedUntil: Date.now() - (lastNote ? Math.max(0, session.now - lastNote.end) * 1000 : 0),
  }
}

listenButton.addEventListener('click', () => {
  // let page-turn pedals (Space, Page Down) reach the music rather than this button
  listenButton.blur()
  if (listenButton.classList.contains('on')) stopListening() // also while the browser asks for the microphone
  else startListening('microphone')
})

// --- the tuner: it and the practice partner can listen at the same time

const tuner = tunerView(() => (timeline.length ? { semitones: -timeline[0].transpose, name: (piece?.parts.find((p) => p.id === piece?.part) ?? piece?.parts[0])?.name ?? '' } : null))

// --- the metronome: on its own, or with Listen, which hears its clicks and looks past them

const metronomeUi = metronomeView(
  // the first bar of the page on the stand (the left page of a spread), counted as the timeline counts them
  () => (scene?.measures.find((m) => m.page === camera.page)?.index ?? 0) + 1,
)
refreshMetronome = () => metronomeUi.refresh()
metronomeUi.metronome.onSchedule = (beat) => listener.click(beat.time)
metronomeUi.metronome.onBook = () => noteCount()
// during a take the panel's button mutes and unmutes, so the clicks come back in time; the guide's card says the same
metronomeUi.onSwitch = (on) => {
  if (practice && guide.running) guide.clicksSwitched(on)
}
metronomeUi.keepBeat = () => !!practice
metronomeUi.onBeat = (beat) => {
  if (!beat.countIn || !practice) return
  countingIn = true
  const beats = beat.meter.beats
  status.textContent = lastStatus = `Counting in · ${beat.inBar + 1} of ${beats}`
  // the status goes back to the follower when the bar's last beat is over
  if (beat.inBar === beats - 1) setTimeout(() => (countingIn = false), beat.seconds * 1000)
}

// --- the review

function openReview(show = true) {
  if (!review) return
  reviewSummary.textContent = review.places.length
    ? `${review.summary}. ${review.places.length} ${review.places.length === 1 ? 'bar' : 'bars'} to look at.`
    : `${review.summary}. Nothing stood out.`
  // a note without a mark isn't a note in tune
  const { unmeasured } = review
  if (review.passes.length) reviewSummary.textContent += ` Pitch is marked from ${THRESHOLDS.cents} cents off.`
  if (unmeasured) reviewSummary.textContent += ` ${unmeasured === 1 ? '1 note was' : `${unmeasured} notes were`} too short or unclear to measure.`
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
  if (show) reviewDialog.open()
  else reviewDialog.hide()
  reviewDialog.body.scrollTop = 0
  coach.redraw()
}

function clearReview() {
  review = null
  closeReview()
}

/** Puts the panel away; the marks stay on the music. */
function closeReview() {
  reviewDialog.hide()
  focused = null
  updateOverlay()
  coach.redraw()
}

document.getElementById('review-clear')!.addEventListener('click', () => {
  clearReview()
  status.textContent = idleStatus()
})

// --- the music

let source = ''

const barNumbersSelect = document.getElementById('bar-numbers') as SegnoSelect
barNumbersSelect.value = savedBarNumbers()
barNumbersSelect.addEventListener('change', () => {
  saveBarNumbers(barNumbersSelect.value as BarNumbers)
  if (source) show(source).catch(fail)
})

paperSelect.value = savedPaperChoice()
paperSelect.addEventListener('change', () => {
  savePaperChoice(paperSelect.value as PaperChoice)
  if (source) show(source).catch(fail)
})

// --- the library: which score is on the stand, and opening others

const libraryPanel = document.getElementById('library')!
const libraryButton = document.getElementById('library-button') as HTMLButtonElement
const libraryError = document.getElementById('library-error')!
const piecesList = document.getElementById('pieces')!
const partSelect = document.getElementById('part') as SegnoSelect
const fileInput = document.getElementById('file-input') as HTMLInputElement
// iPadOS and iOS grey out every file whose type they can't map from `accept`, and .musicxml and .mxl have no system
// type there, so offer all files; score-file.ts says what it can't read. (iPadOS reports itself as a Mac with touch.)
if (/iPad|iPhone|iPod/.test(navigator.userAgent) || (/Macintosh/.test(navigator.userAgent) && navigator.maxTouchPoints > 1)) {
  fileInput.removeAttribute('accept')
}
const dropOverlay = document.getElementById('drop')!

let piece: Piece | null = null
/** The public-library version on the stand when it was opened without adding it, so it can still be added. */
let previewing: { v: CatalogueVersion; cat: Catalogue; instrument?: string } | null = null
const addPreviewButton = document.getElementById('add-preview') as HTMLButtonElement
/** The piece's whole MusicXML, every part in it. */
let wholeScore = ''
/** Only one study, or some bars, of the piece is on the stand; and how many sections the piece has. */
let excerptNow: Excerpt | null = null
let sectionCount = 0
const excerptButton = document.getElementById('excerpt') as HTMLButtonElement

/** The part being read, cut down to the excerpt if there is one. */
function shownXml(xml: string, part: string | null, cut: Excerpt | null): string {
  const one = piece && piece.parts.length > 1 && part ? onePart(xml, part) : xml
  sectionCount = sectionsOf(one).length
  return cut ? excerpt(one, cut) : one
}

function showExcerptChip() {
  const what = describeExcerpt(excerptNow, sectionCount)
  excerptButton.hidden = !what
  excerptButton.textContent = what ? `${what} · Show all` : ''
}
excerptButton.addEventListener('click', () => {
  excerptButton.blur()
  if (!piece) return
  excerptNow = null
  showExcerptChip()
  show(shownXml(wholeScore, piece.part, null)).catch(fail)
})

/** Put a piece on the stand, in the part last read from it; with `cut`, only that study or those bars. */
async function openPiece(next: Piece, previewXml?: string, cut: Excerpt | null = null) {
  if (practice || listener.listening) stopListening(false)
  clearReview()
  const xml = previewXml ?? (await working(`Opening ${next.title}…`, () => pieceSource(next)))
  if (next.id !== piece?.id) {
    closeOriginal()
    originalCard.hidden = true
    original = next.builtIn || next.preview ? null : await getOriginal(next.id)
  }
  if (!next.parts.length) next.parts = scoreInfo(xml, next.fileName).parts
  if (next.parts.length && !next.parts.some((p) => p.id === next.part)) next.part = next.parts[0].id
  const was = piece
  piece = next
  let toShow: string
  try {
    toShow = shownXml(xml, next.part, cut)
  } catch (err) {
    piece = was
    throw err
  }
  wholeScore = xml
  excerptNow = cut
  showExcerptChip()
  if (!next.preview) previewing = null
  addPreviewButton.hidden = !next.preview
  showParts()
  await show(toShow)
  await touchPiece(next)
  await showLibrary()
}

/** Scores the user opened or dropped: each goes into the library, and the first onto the stand. */
async function openFiles(files: File[]) {
  libraryError.hidden = true
  const problems: string[] = []
  let first: Piece | null = null
  for (const file of files) {
    try {
      const read = await working(`Reading ${file.name}…`, () => readScore(file))
      const added = await addPiece(read.xml, file.name)
      if (read.original) await saveOriginal(added.id, read.original)
      else await removeOriginal(added.id) // the same piece again, now from MusicXML
      if (added.id === piece?.id) piece = null // reopen it, original and all
      first ??= added
    } catch (err) {
      problems.push(err instanceof Error ? err.message : String(err))
    }
  }
  if (problems.length) {
    libraryError.textContent = problems.join('\n')
    libraryError.hidden = false
    libraryPanel.hidden = false
  }
  if (first) {
    await openPiece(first)
    if (!problems.length) libraryPanel.hidden = true
  } else {
    await showLibrary()
  }
}

function showParts() {
  const parts = piece?.parts ?? []
  partSelect.hidden = parts.length < 2
  partSelect.setOptions(
    parts.map((p) => ({ value: p.id, label: p.name })),
    piece?.part ?? undefined,
  )
}

partSelect.addEventListener('change', () => {
  if (!piece) return
  partSelect.blur()
  piece.part = partSelect.value
  if (practice || listener.listening) stopListening(false)
  clearReview()
  show(shownXml(wholeScore, piece.part, excerptNow))
    .then(() => touchPiece(piece!))
    .catch(fail)
})

async function showLibrary() {
  const pieces = await listPieces()
  publicLibrary.setAdded(new Set(pieces.flatMap((p) => (p.origin ? [p.origin.version] : []))))
  piecesList.replaceChildren(
    ...pieces.map((p) => {
      const li = document.createElement('li')
      li.classList.toggle('current', p.id === piece?.id)
      const what = document.createElement('div')
      what.className = 'what'
      const title = document.createElement('div')
      title.className = 'title'
      title.textContent = p.title
      const detail = document.createElement('div')
      detail.className = 'detail'
      const parts = p.parts.length > 1 ? `${p.parts.length} parts` : ''
      detail.textContent = [p.composer, parts, p.builtIn ? 'sample' : ''].filter(Boolean).join(' · ')
      if (p.credit) detail.title = `${p.credit.text} · ${p.credit.licence}`
      what.append(title, detail)
      li.append(what)
      li.addEventListener('click', () => {
        libraryPanel.hidden = true
        if (p.id !== piece?.id) openPiece(p).catch(fail)
      })
      if (!p.builtIn) {
        const remove = document.createElement('button')
        remove.type = 'button'
        remove.className = 'remove'
        remove.textContent = '×'
        remove.title = `Remove ${p.title} from the library`
        remove.setAttribute('aria-label', remove.title)
        remove.addEventListener('click', (e) => {
          e.stopPropagation()
          Promise.all([removePiece(p), removeOriginal(p.id)])
            .then(async () => (p.id === piece?.id ? openPiece(await lastPiece()) : showLibrary()))
            .catch(fail)
        })
        li.append(remove)
      }
      return li
    }),
  )
}

libraryButton.addEventListener('click', () => {
  libraryButton.blur()
  libraryPanel.hidden = !libraryPanel.hidden
  if (!libraryPanel.hidden) {
    settingsPanel.hidden = true
    showLibrary().catch(fail)
  }
})

// --- settings: a panel top right, opened the same way as the library

const settingsPanel = document.getElementById('settings')!
const settingsButton = document.getElementById('settings-button') as HTMLButtonElement
settingsButton.addEventListener('click', () => {
  settingsButton.blur()
  settingsPanel.hidden = !settingsPanel.hidden
  if (!settingsPanel.hidden) libraryPanel.hidden = true
})
document.getElementById('settings-close')!.addEventListener('click', () => (settingsPanel.hidden = true))

/** Keep each panel's button saying whether its panel is open, however the panel was opened or closed. */
for (const [panel, button] of [
  [libraryPanel, libraryButton],
  [settingsPanel, settingsButton],
] as const) {
  const sync = () => button.setAttribute('aria-expanded', String(!panel.hidden))
  new MutationObserver(sync).observe(panel, { attributes: true, attributeFilter: ['hidden'] })
  sync()
}
// My library | Public library
const tabs = { mine: document.getElementById('tab-mine')!, public: document.getElementById('tab-public')! }
const views = { mine: document.getElementById('mine-view')!, public: document.getElementById('public-view')! }
/** A public-library version into My library, in the part being read (or the one for the chosen instrument). */
async function addFromPublic(v: CatalogueVersion, cat: Catalogue, part: string | null | undefined, xml?: string) {
  const work = cat.works.find((w) => w.id === v.work)
  const composer = cat.people.find((p) => p.id === work?.composers[0])
  const added = await addPiece(xml ?? (await working(`Downloading ${work?.title ?? v.id}…`, () => fetchVersion(v))), `${work?.title ?? v.id}.mxl`, {
    origin: { library: 'segno-public', work: v.work, version: v.id, rev: v.rev, sha256: v.sha256 },
    credit: pieceCredit(v),
    part,
  })
  if (!added.composer && composer) added.composer = composer.display
  return added
}

const publicLibrary = publicView(async (v, cat, how, instrument) => {
  if (how === 'add') {
    const added = await addFromPublic(v, cat, preferredPart(v, instrument))
    libraryPanel.hidden = true
    await openPiece(added)
    return
  }
  const mine = (await listPieces()).find((p) => p.origin?.version === v.id)
  if (mine) {
    libraryPanel.hidden = true
    if (mine.id !== piece?.id) await openPiece(mine)
    return
  }
  libraryPanel.hidden = true
  await openPublic(v, cat, instrument)
})

/** A public-library version on the stand without adding it (or the copy in My library, if it's there). */
async function openPublic(v: CatalogueVersion, cat: Catalogue, instrument?: string, cut: Excerpt | null = null) {
  const mine = (await listPieces()).find((p) => p.origin?.version === v.id)
  if (mine) return openPiece(mine, undefined, cut)
  const work = cat.works.find((w) => w.id === v.work)
  const xml = await working(`Downloading ${work?.title ?? v.id}…`, () => fetchVersion(v))
  const info = scoreInfo(xml, `${v.id}.mxl`)
  const wanted = preferredPart(v, instrument)
  const look: Piece = {
    id: `public:${v.id}`,
    title: info.title || work?.title || v.id,
    composer: info.composer || cat.people.find((p) => p.id === work?.composers[0])?.display || '',
    fileName: `${work?.title ?? v.id}.mxl`,
    parts: info.parts,
    part: wanted && info.parts.some((p) => p.id === wanted) ? wanted : (info.parts[0]?.id ?? null),
    added: Date.now(),
    opened: Date.now(),
    credit: pieceCredit(v),
    preview: true,
  }
  await openPiece(look, xml, cut)
  previewing = { v, cat, instrument }
}

addPreviewButton.addEventListener('click', () => {
  addPreviewButton.blur()
  if (!previewing || !piece?.preview) return
  const { v, cat } = previewing
  addPreviewButton.disabled = true
  addFromPublic(v, cat, piece.part, wholeScore)
    .then(async (added) => {
      piece = added
      previewing = null
      addPreviewButton.hidden = true
      await touchPiece(added)
      await showLibrary()
    })
    .catch(fail)
    .finally(() => (addPreviewButton.disabled = false))
})
function showTab(which: 'mine' | 'public') {
  for (const k of ['mine', 'public'] as const) {
    tabs[k].setAttribute('aria-selected', String(k === which))
    views[k].hidden = k !== which
  }
  if (which === 'public') publicLibrary.open()
}
tabs.mine.addEventListener('click', () => showTab('mine'))
tabs.public.addEventListener('click', () => showTab('public'))

document.getElementById('library-close')!.addEventListener('click', () => {
  libraryPanel.hidden = true
  libraryError.hidden = true
})
document.getElementById('open-file')!.addEventListener('click', () => fileInput.click())
fileInput.addEventListener('change', () => {
  const files = [...(fileInput.files ?? [])]
  fileInput.value = ''
  if (files.length) openFiles(files).catch(fail)
})

// a file dragged over the page: anywhere drops it
let dragDepth = 0
const carriesFiles = (e: DragEvent) => !!e.dataTransfer && [...e.dataTransfer.types].includes('Files')
window.addEventListener('dragenter', (e) => {
  if (!carriesFiles(e)) return
  e.preventDefault()
  dragDepth++
  dropOverlay.hidden = false
})
window.addEventListener('dragover', (e) => {
  if (!carriesFiles(e)) return
  e.preventDefault()
  e.dataTransfer!.dropEffect = 'copy'
})
window.addEventListener('dragleave', (e) => {
  if (!carriesFiles(e)) return
  if (--dragDepth <= 0) (dragDepth = 0), (dropOverlay.hidden = true)
})
window.addEventListener('drop', (e) => {
  if (!carriesFiles(e)) return
  e.preventDefault()
  dragDepth = 0
  dropOverlay.hidden = true
  const files = [...(e.dataTransfer?.files ?? [])]
  if (files.length) openFiles(files).catch(fail)
})

/** Counts calls to show, so a layout that finishes after a newer one was asked for is dropped. */
let showing = 0

const FIRST_SPREAD = 2 // pages laid out before any show, so a wide screen opens on a whole spread
const BATCH_MS = 400 // how often pages still coming are added to the stand

async function show(xml: string) {
  const call = ++showing
  if (xml !== source) {
    // other music: what's known about the notes on the stand no longer holds (the same music laid out again keeps it)
    timeline = []
    listenButton.disabled = true
    metronomeUi.setPiece(piece?.id ?? null, xml)
  }
  source = xml
  doubts = doubtfulBars(original, piece?.part ?? null)
  originalCard.hidden = true
  const started = performance.now()
  const { paper, source: from } = choosePaper(paperSelect.value as PaperChoice, xml)
  // "Auto" says what it picked, and why
  paperSelect.setLabel('auto', from === 'setting' ? 'Auto' : `Auto (${paper.label}, from the ${from === 'score' ? 'score' : 'region'})`)
  // pages go on the stand as they come: the first spread at once, then the rest in batches (each is a full upload)
  const builder = new SceneBuilder({ barNumbers: barNumbersSelect.value as BarNumbers })
  let firstShown = 0
  let lastShown = 0
  const onPage = ({ svg, index, count, pageText, margin }: EngravedPage) => {
    if (call !== showing) return
    const next = builder.scene
    builder.addPage(svg)
    next.texts.push(...placePageText(pageText, next.pages, margin, index))
    const last = index === count - 1
    const now = performance.now()
    if (!last && (firstShown ? now - lastShown < BATCH_MS : index < FIRST_SPREAD - 1)) return
    scene = next
    obstacleCache.delete(next)
    renderer.setScene(next)
    if (firstShown) {
      camera.extendPages([...next.pages])
    } else {
      firstShown = now
      hovered = null
      places = []
      firstOnPage = []
      renderer.resize()
      camera.resize(stage.clientWidth, stage.clientHeight)
      camera.setPages([...next.pages])
    }
    dockPlace.pages(next, last)
    updateOverlay()
    lastShown = performance.now()
  }
  const engraved = await working(`Laying out ${piece?.title ?? 'the music'}…`, () =>
    engrave(xml, { pageWidth: paper.width, pageHeight: paper.height, onPage }),
  )
  if (!engraved || call !== showing) return
  timeline = engraved.timeline
  tuner.matchPart() // it may be open already
  placeEvents()
  updateOverlay()
  listenButton.disabled = !timeline.length
  status.textContent = idleStatus()
  if (import.meta.env.DEV) Object.assign(window, { segno: { camera, scene, renderer, timeline, demo, listener, tuner, metronome: metronomeUi } })
  console.info(`first pages in ${Math.round(firstShown - started)} ms, all in ${Math.round(performance.now() - started)} ms`)
}

// --- dev only: a synthetic take, played aloud through the same listener, for trying this without an instrument

/**
 * The default take: in the sample, bars 18–40 with a jump from 30 back to 26; in any other piece, its first 20 bars
 * straight through. A range given plays straight through unless told to jump.
 */
async function demo(fromBar?: number, toBar?: number, jumpAfter?: number, jumpTo?: number) {
  if (!import.meta.env.DEV || !timeline.length) return
  const sample = piece?.builtIn && fromBar === undefined
  const firstBar = timeline[0].bar
  fromBar ??= sample ? 18 : firstBar
  toBar ??= sample ? 40 : Math.min(timeline[timeline.length - 1].bar, fromBar + 19)
  jumpAfter ??= sample ? 30 : 0
  jumpTo ??= sample ? 26 : 0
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

// --- the stand, for the practice guide and remote control: the same things the player's buttons do

/** Every word of `query` in `text`, both folded (no accents, lower case). */
const matches = (text: string, query: string) => {
  const hay = fold(text)
  return fold(query).split(' ').filter(Boolean).every((w) => hay.includes(w))
}

const stand: Stand = {
  state() {
    return {
      score: piece && {
        id: piece.origin?.version ?? piece.id.replace(/^public:/, ''),
        title: piece.title,
        section: excerptNow?.section,
        bars: excerptNow?.bars,
        sections: sectionCount,
        preview: !!piece.preview,
      },
      tempo: this.tempo(),
      listening: listener.listening || !!practice,
      metronome: metronomeUi.metronome.active,
      lastTake,
    }
  },
  async pieces(query) {
    const mine = (await listPieces())
      .filter((p) => !query || matches(`${p.title} ${p.composer}`, query))
      .map((p) => ({ id: p.origin?.version ?? p.id, title: p.title, composer: p.composer, source: 'mine' as const }))
    if (!query) return mine
    const cat = await catalogue()
    const have = new Set(mine.map((p) => p.id))
    const found = search(cat, { text: query }, 20).flatMap((r) =>
      r.versions
        .filter((v) => !have.has(v.id))
        .map((v) => ({ id: v.id, title: r.work.title, composer: r.composers.map((c) => c.display).join(', '), source: 'public' as const })),
    )
    return [...mine, ...found]
  },
  async open(target: Target) {
    const cut: Excerpt | null = target.section || target.bars ? { section: target.section, bars: target.bars } : null
    const score = target.score.trim()
    const pieces = await listPieces()
    const byId = pieces.find((p) => p.id === score || p.origin?.version === score)
    if (byId) {
      await openPiece(byId, undefined, cut)
    } else if (/^v-[a-z0-9]+$/.test(score)) {
      const cat = await catalogue()
      const v = cat.versions.find((x) => x.id === score)
      if (!v) throw new Error(`The public library has no score ${score}.`)
      await openPublic(v, cat, 'brass.trumpet', cut)
    } else {
      const mine = pieces.filter((p) => matches(p.title, score)).sort((a, b) => b.opened - a.opened)[0]
      if (mine) await openPiece(mine, undefined, cut)
      else {
        const cat = await catalogue()
        const v = search(cat, { text: score }, 1)[0]?.versions[0]
        if (!v) throw new Error(`“${score}” isn't in My library or the public library. Drop the file on Segno to add it.`)
        await openPublic(v, cat, undefined, cut)
      }
    }
    libraryPanel.hidden = true
    return { title: piece?.title ?? score, sections: sectionCount }
  },
  async addScore(fileName, musicxml, open) {
    const read = await readScore(new File([musicxml], fileName, { type: 'application/vnd.recordare.musicxml+xml' }))
    const added = await addPiece(read.xml, fileName)
    await removeOriginal(added.id)
    // a new version of the score on the stand goes on the stand in its place
    if (open || added.id === piece?.id) await openPiece(added)
    else await showLibrary()
    return { id: added.id, title: added.title, parts: added.parts.length, sections: sectionsOf(read.xml).length }
  },
  setTempo(bpm) {
    metronomeUi.setTempo(bpm)
  },
  tempo() {
    const m = metronomeUi.metronome
    return Math.round(m.bpmAt(m.bar))
  },
  markedTempo() {
    return metronomeUi.markedTempo()
  },
  async listen({ countIn, clicks }) {
    if (practice || listener.listening) stopListening(false)
    if (!timeline.length) throw new Error('Nothing on the stand to listen to yet.')
    if (import.meta.env.DEV && localStorage.getItem('segno.demoListen')) {
      // dev only: the guide and remote control hear the synthetic take instead of the microphone
      await demo(timeline[0].bar, timeline[timeline.length - 1].bar, 0, 0)
      autoStop = true
      return
    }
    if (clicks !== undefined) camera.showPage(0) // the guide's takes are of the whole step: Again starts from its top
    if (!(await startListening('microphone', countIn, clicks))) throw new Error(status.textContent || "Couldn't start the microphone.")
    autoStop = true
  },
  reviewState: () => (!review ? 'none' : reviewDialog.isOpen ? 'open' : 'closed'),
  showReview(on) {
    if (on) openReview()
    else closeReview()
  },
  async takeClicks(on) {
    if (!practice) return // still starting: `listen` was told
    if (metronomeUi.metronome.running) metronomeUi.setQuiet(!on)
    else if (on) {
      metronomeForListen = true
      await metronomeUi.start()
    }
  },
  stopListening(keep = true) {
    if (!listenButton.classList.contains('on')) return null // (it is on while starting, too)
    const before = lastTake
    stopListening(keep === 'if played' ? !!listener.session?.played : keep, 'stop')
    return lastTake !== before ? lastTake : null
  },
  nextTake(timeoutMs) {
    return new Promise((resolve) => {
      const w = (t: TakeResult) => {
        clearTimeout(timer)
        resolve(t)
      }
      const timer = setTimeout(() => {
        takeWaiters = takeWaiters.filter((x) => x !== w)
        resolve(null)
      }, timeoutMs)
      takeWaiters.push(w)
    })
  },
  async metronome(on) {
    // during a take, as the panel's button does: mute and unmute, on the beat
    if (practice && metronomeUi.metronome.running) metronomeUi.setQuiet(!on)
    else if (on) await metronomeUi.start()
    else metronomeUi.stop()
    if (practice && guide.running) guide.clicksSwitched(on)
  },
  audioReady() {
    return sharedAudio().state === 'running'
  },
}

const coach = coachCard()
const dockPlace = dockPlacer(dock, camera)
// the library and Settings open over the dock: they give way to a panel the player opens, and to a card or
// a review they would hide
onDialogOpen((opened) => {
  const card = opened.getBoundingClientRect()
  for (const panel of [libraryPanel, settingsPanel]) {
    const p = panel.getBoundingClientRect()
    const hides = p.left < card.right && card.left < p.right && p.top < card.bottom && card.top < p.bottom
    if ((opened.id !== 'coach' && opened.id !== 'review') || hides) panel.hidden = true
  }
})
const guide = guideView(stand, coach, () => {
  libraryPanel.hidden = true
  settingsPanel.hidden = false
})
const remote = remoteControl({
  stand,
  coach,
  plan: () => guide.plan(),
  runBlock: (id) => void guide.runBlock(id).catch(fail),
  guideRunning: () => guide.running,
})
settingsPanel.append(remote.settingsSection())
remote.onChange(() => settingsButton.classList.toggle('remote-on', remote.state === 'connected'))
settingsButton.classList.toggle('remote-on', remote.state === 'connected')

requestAnimationFrame(frame)
lastPiece()
  .then(openPiece)
  .catch(fail)

function fail(err: unknown) {
  status.textContent = String(err)
  console.error(err)
}
