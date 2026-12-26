/**
 * The tuner panel: the note being played, named as the chosen instrument reads it, a needle for how far it is from
 * true, and a trace of the last few seconds, so a player sees whether a note holds steady, drifts or settles late.
 * String players get their open strings, each showing how far the string is from its note even when it is too far off
 * to be named as that note. A reference tone plays any note, to tune to by ear. Listens while the panel is open. It
 * says how far off a note is and doesn't grade it.
 */
import { Capture, captureProblem, type Source } from '../practice/capture'
import type { SegnoSelect } from '../ui/select'
import { INSTRUMENTS, instrumentById, instrumentFor, noteName } from './instruments'
import { ReferenceTone } from './tone'
import { Tuner, type Reading } from './tuner'

const IN_TUNE = 5 // cents either side of true that read as in tune, about what an ear can tell
const INSTRUMENT_KEY = 'segno.tunerInstrument'
const A4_KEY = 'segno.tunerA4'
const TONE_KEY = 'segno.tunerTone'
const A4_MIN = 400
const A4_MAX = 480
const STRING_REACH = 1.5 // semitones from an open string within which a note is that string being tuned
const NEEDLE_EASE = 0.05 // seconds: how quickly the needle catches up with a reading, smooth but not slow
const TRACE_SECONDS = 6
const TRACE_BREAK = 0.15 // seconds without a reading that break the trace
const INK = '#2a251f'
const MUTED = '#6b6256'
const TEAL = '#2f8f8a'

const byId = <T extends HTMLElement>(id: string) => document.getElementById(id) as T

interface Point {
  /** performance.now() seconds */
  t: number
  midi: number
  cents: number
}

/**
 * `onOpen` runs before the tuner takes the microphone. `part` is the part on the stand: until the player chooses an
 * instrument, the tuner names notes as that part does (a B♭ trumpet part's C, not the B♭ it sounds).
 */
export function tunerView(onOpen: () => void, part: () => { semitones: number; name: string } | null) {
  const panel = byId('tuner')
  const button = byId<HTMLButtonElement>('tuner-button')
  const instrumentSelect = byId<SegnoSelect>('tuner-instrument')
  const a4Output = byId<HTMLOutputElement>('tuner-a4')
  const note = byId('tuner-note')
  const other = byId('tuner-other')
  const meter = byId('tuner-meter')
  const needle = byId('tuner-needle')
  const says = byId('tuner-says')
  const trace = byId<HTMLCanvasElement>('tuner-trace')
  const strings = byId('tuner-strings')
  const toneNote = byId<HTMLOutputElement>('tuner-tone-note')
  const tonePlay = byId<HTMLButtonElement>('tuner-tone-play')
  const capture = new Capture()
  const tone = new ReferenceTone()
  let tuner: Tuner | null = null
  let last: Reading | null = null
  let sounding = false
  let history: Point[] = []
  let needleAt = 0
  let needleTo = 0
  let frame = 0
  let frameAt = 0

  const savedA4 = Number(localStorage.getItem(A4_KEY))
  let a4 = savedA4 >= A4_MIN && savedA4 <= A4_MAX ? Math.round(savedA4) : 440
  const savedTone = Number(localStorage.getItem(TONE_KEY))
  let toneMidi = savedTone >= 24 && savedTone <= 108 ? Math.round(savedTone) : 69

  instrumentSelect.setOptions(
    INSTRUMENTS.map((i) => ({ value: i.id, label: i.name })),
    localStorage.getItem(INSTRUMENT_KEY) ?? undefined,
  )
  const instrument = () => instrumentById(instrumentSelect.value)
  /** A sounding MIDI number as the player reads it. */
  const written = (midi: number) => noteName(midi + instrument().semitones)
  const hzOf = (midi: number) => a4 * 2 ** ((midi - 69) / 12)

  instrumentSelect.addEventListener('change', () => {
    localStorage.setItem(INSTRUMENT_KEY, instrumentSelect.value)
    buildStrings()
    showTone()
    if (last) show(last)
  })

  // --- the tuning pitch: A = 400 to 480, a hertz at a time

  function setA4(hz: number) {
    a4 = Math.max(A4_MIN, Math.min(A4_MAX, hz))
    localStorage.setItem(A4_KEY, String(a4))
    a4Output.textContent = `A = ${a4}`
    if (tuner) tuner.a4 = a4
    if (tone.playing) tone.play(hzOf(toneMidi))
  }
  setA4(a4)
  repeatOnHold(byId('tuner-a4-down'), () => setA4(a4 - 1))
  repeatOnHold(byId('tuner-a4-up'), () => setA4(a4 + 1))

  // --- the reference tone

  function showTone() {
    const n = written(toneMidi)
    toneNote.textContent = `${n.name}${n.octave}`
    tonePlay.textContent = tone.playing ? 'Stop' : 'Play'
    tonePlay.setAttribute('aria-pressed', String(tone.playing))
    tonePlay.title = `${tone.playing ? 'Stop' : 'Play'} a steady ${n.name}${n.octave} (${hzOf(toneMidi).toFixed(1)} Hz) to tune to`
    for (const chip of strings.children as HTMLCollectionOf<HTMLElement>) {
      chip.classList.toggle('playing', tone.playing && Number(chip.dataset.midi) === toneMidi)
    }
  }
  function setTone(midi: number, play = tone.playing) {
    toneMidi = Math.max(24, Math.min(108, midi))
    localStorage.setItem(TONE_KEY, String(toneMidi))
    if (play) tone.play(hzOf(toneMidi))
    else tone.stop()
    showTone()
  }
  repeatOnHold(byId('tuner-tone-down'), () => setTone(toneMidi - 1))
  repeatOnHold(byId('tuner-tone-up'), () => setTone(toneMidi + 1))
  tonePlay.addEventListener('click', () => setTone(toneMidi, !tone.playing))

  // --- open strings, for string players

  function buildStrings() {
    const open = instrument().strings ?? []
    strings.hidden = !open.length
    strings.replaceChildren(
      ...open.map((midi) => {
        const n = written(midi)
        const chip = document.createElement('button')
        chip.type = 'button'
        chip.dataset.midi = String(midi)
        chip.title = `Play the ${n.name} string's note`
        const name = document.createElement('span')
        name.className = 'name'
        name.textContent = n.name
        const cents = document.createElement('span')
        cents.className = 'cents'
        chip.append(name, cents)
        chip.addEventListener('click', () => setTone(midi, !(tone.playing && toneMidi === midi)))
        return chip
      }),
    )
    showTone()
    showStrings()
  }

  /** Marks the open string the note is nearest, with how far it is from that string's note. */
  function showStrings() {
    const pitch = last && last.midi + last.cents / 100
    let nearest: HTMLElement | null = null
    let away = Infinity
    for (const chip of strings.children as HTMLCollectionOf<HTMLElement>) {
      const d = pitch === null ? Infinity : pitch - Number(chip.dataset.midi)
      if (Math.abs(d) < Math.abs(away)) (nearest = chip), (away = d)
    }
    for (const chip of strings.children as HTMLCollectionOf<HTMLElement>) {
      const near = chip === nearest && Math.abs(away) <= STRING_REACH
      const cents = Math.round(away * 100)
      chip.classList.toggle('near', near)
      chip.classList.toggle('in-tune', near && Math.abs(cents) <= IN_TUNE)
      chip.classList.toggle('faded', near && !sounding)
      ;(chip.lastChild as HTMLElement).textContent = near ? (cents === 0 ? '0' : `${cents > 0 ? '+' : '−'}${Math.abs(cents)}`) : ''
    }
  }

  // --- the reading

  function show(reading: Reading) {
    const changed = last?.midi !== reading.midi
    last = reading
    const read = written(reading.midi)
    const octave = document.createElement('sub')
    octave.textContent = String(read.octave)
    note.replaceChildren(read.name, octave)
    const concert = noteName(reading.midi)
    other.textContent = [
      read.other && `or ${read.other}`,
      instrument().semitones && `sounds ${concert.name}${concert.octave}`,
      `${reading.hz.toFixed(1)} Hz`,
    ]
      .filter(Boolean)
      .join(' · ')
    const cents = Math.round(reading.cents)
    const inTune = Math.abs(reading.cents) <= IN_TUNE
    const off = `${Math.abs(cents)} ${Math.abs(cents) === 1 ? 'cent' : 'cents'} ${cents < 0 ? 'flat' : 'sharp'}`
    says.textContent = inTune ? (cents === 0 ? 'In tune' : `In tune (${off})`) : off
    needleTo = Math.max(-50, Math.min(50, reading.cents))
    if (changed) needleAt = needleTo // a new note: no sweep across the meter from the last one
    meter.setAttribute('aria-valuenow', String(Math.max(-50, Math.min(50, cents))))
    meter.setAttribute('aria-valuetext', `${read.name}${read.octave}, ${says.textContent}`)
    panel.classList.add('heard')
    panel.classList.toggle('sounding', sounding)
    panel.classList.toggle('in-tune', inTune)
    showStrings()
  }

  function heard(reading: Reading | null) {
    if (!reading) {
      // when the note stops, its reading stays, dimmed, so there's time to look
      sounding = false
      panel.classList.remove('sounding')
      showStrings()
      return
    }
    sounding = true
    history.push({ t: performance.now() / 1000, midi: reading.midi, cents: reading.cents })
    show(reading)
  }

  function clear(message: string) {
    last = null
    sounding = false
    note.textContent = '–'
    other.textContent = ''
    says.textContent = message
    meter.removeAttribute('aria-valuetext')
    panel.classList.remove('heard', 'sounding', 'in-tune')
    showStrings()
  }

  // --- drawn each frame while open: the needle eased toward the reading, and the trace

  function tick(ms: number) {
    const now = ms / 1000
    const dt = frameAt ? Math.min(0.1, now - frameAt) : 0
    frameAt = now
    needleAt += (needleTo - needleAt) * (1 - Math.exp(-dt / NEEDLE_EASE))
    needle.style.left = `${50 + needleAt}%`
    drawTrace(now)
    frame = requestAnimationFrame(tick)
  }

  function drawTrace(now: number) {
    const dpr = window.devicePixelRatio || 1
    const w = Math.round(trace.clientWidth * dpr)
    const h = Math.round(trace.clientHeight * dpr)
    if (!w || !h) return
    if (trace.width !== w || trace.height !== h) Object.assign(trace, { width: w, height: h })
    const g = trace.getContext('2d')!
    g.clearRect(0, 0, w, h)
    const pad = 3 * dpr
    const x = (t: number) => w - ((now - t) / TRACE_SECONDS) * w
    const y = (cents: number) => h / 2 - (Math.max(-50, Math.min(50, cents)) / 50) * (h / 2 - pad)
    // the in-tune band and true
    g.fillStyle = 'rgba(47, 143, 138, 0.14)'
    g.fillRect(0, y(IN_TUNE), w, y(-IN_TUNE) - y(IN_TUNE))
    g.fillStyle = 'rgba(40, 36, 30, 0.25)'
    g.fillRect(0, Math.round(h / 2) - dpr / 2, w, dpr)

    while (history.length && history[0].t < now - TRACE_SECONDS) history.shift()
    g.lineWidth = 2 * dpr
    g.lineJoin = g.lineCap = 'round'
    g.font = `${10 * dpr}px system-ui, sans-serif`
    g.textBaseline = 'top'
    let from = 0
    for (let i = 1; i <= history.length; i++) {
      const p = history[i]
      const q = history[i - 1]
      if (i < history.length && p.midi === q.midi && p.t - q.t < TRACE_BREAK) continue
      // one run of a note, history[from] to history[i - 1]
      const run = history.slice(from, i)
      // teal where it was in tune, a stroke for each stretch of one colour
      for (let a = 0; a < run.length; ) {
        const inTune = Math.abs(run[a].cents) <= IN_TUNE
        let b = a + 1
        while (b < run.length && Math.abs(run[b].cents) <= IN_TUNE === inTune) b++
        g.strokeStyle = inTune ? TEAL : INK
        g.beginPath()
        g.moveTo(x(run[Math.max(0, a - 1)].t), y(run[Math.max(0, a - 1)].cents))
        for (let k = a; k < b; k++) g.lineTo(x(run[k].t), y(run[k].cents))
        if (run.length === 1) g.lineTo(x(run[0].t) + dpr, y(run[0].cents))
        g.stroke()
        a = b
      }
      const n = written(run[0].midi)
      g.fillStyle = MUTED
      g.fillText(`${n.name}${n.octave}`, Math.max(0, x(run[0].t)) + 2 * dpr, pad)
      from = i
    }
  }

  /** Set to the part on the stand, unless the player has chosen an instrument. */
  function matchPart() {
    const on = part()
    if (!on || localStorage.getItem(INSTRUMENT_KEY)) return
    const id = instrumentFor(on.semitones, on.name).id
    if (id === instrumentSelect.value) return
    instrumentSelect.value = id
    buildStrings()
  }

  // --- opening and closing

  async function open(source: Source = 'microphone') {
    onOpen()
    matchPart()
    panel.hidden = false
    button.setAttribute('aria-expanded', 'true')
    history = []
    clear('Starting…')
    cancelAnimationFrame(frame)
    frameAt = 0
    frame = requestAnimationFrame(tick)
    try {
      await capture.start(source, (sampleRate) => {
        const t = (tuner = new Tuner(sampleRate, a4))
        t.onReading = heard
        return (samples) => t.push(samples)
      })
      if (!last) clear('Play a note')
    } catch (err) {
      if (err instanceof DOMException && err.name === 'AbortError') return
      clear(captureProblem(err))
    }
  }

  function close() {
    capture.stop()
    tone.stop()
    showTone()
    tuner = null
    cancelAnimationFrame(frame)
    panel.hidden = true
    button.setAttribute('aria-expanded', 'false')
  }

  buildStrings()
  button.addEventListener('click', () => {
    button.blur() // so page-turn pedals reach the music
    if (panel.hidden) open()
    else close()
  })
  byId('tuner-close').addEventListener('click', close)
  window.addEventListener('keydown', (e) => {
    if (e.key === 'Escape' && !panel.hidden && !e.defaultPrevented) close()
  })
  return { open, close }
}

/** Runs `step` on a click, and again and again while the button is held. */
function repeatOnHold(button: HTMLElement, step: () => void) {
  let timer = 0
  const stop = () => clearTimeout(timer)
  button.addEventListener('pointerdown', (e) => {
    if (e.button !== 0) return
    step()
    const again = (wait: number) => (timer = window.setTimeout(() => (step(), again(80)), wait))
    again(400)
  })
  for (const type of ['pointerup', 'pointerleave', 'pointercancel']) button.addEventListener(type, stop)
  // keyboards click without a pointer
  button.addEventListener('click', (e) => {
    if (e.detail === 0) step()
  })
}
