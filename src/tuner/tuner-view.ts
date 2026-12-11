/**
 * The tuner panel: the note being played, named as the chosen instrument reads it, and a needle for how far it is
 * from true. Listens while the panel is open. It says how far off a note is and doesn't grade it.
 */
import { Capture, captureProblem, type Source } from '../practice/capture'
import type { SegnoSelect } from '../ui/select'
import { INSTRUMENTS, instrumentById, noteName } from './instruments'
import { Tuner, type Reading } from './tuner'

const IN_TUNE = 5 // cents either side of true that read as in tune, about what an ear can tell
const INSTRUMENT_KEY = 'segno.tunerInstrument'
const A4_KEY = 'segno.tunerA4'
const A4S = [415, 430, 432, 435, 438, 439, 440, 441, 442, 443, 444, 446]

const byId = <T extends HTMLElement>(id: string) => document.getElementById(id) as T

/** `onOpen` runs before the tuner takes the microphone. */
export function tunerView(onOpen: () => void) {
  const panel = byId('tuner')
  const button = byId<HTMLButtonElement>('tuner-button')
  const instrumentSelect = byId<SegnoSelect>('tuner-instrument')
  const a4Select = byId<SegnoSelect>('tuner-a4')
  const note = byId('tuner-note')
  const other = byId('tuner-other')
  const meter = byId('tuner-meter')
  const needle = byId('tuner-needle')
  const says = byId('tuner-says')
  const capture = new Capture()
  let tuner: Tuner | null = null
  let last: Reading | null = null

  instrumentSelect.setOptions(
    INSTRUMENTS.map((i) => ({ value: i.id, label: i.name })),
    localStorage.getItem(INSTRUMENT_KEY) ?? undefined,
  )
  const savedA4 = Number(localStorage.getItem(A4_KEY))
  a4Select.setOptions(
    A4S.map((hz) => ({ value: String(hz), label: `A = ${hz}` })),
    String(A4S.includes(savedA4) ? savedA4 : 440),
  )
  instrumentSelect.addEventListener('change', () => {
    localStorage.setItem(INSTRUMENT_KEY, instrumentSelect.value)
    if (last) show(last, panel.classList.contains('sounding'))
  })
  a4Select.addEventListener('change', () => {
    localStorage.setItem(A4_KEY, a4Select.value)
    if (tuner) tuner.a4 = Number(a4Select.value)
  })

  function show(reading: Reading, sounding: boolean) {
    last = reading
    const { semitones } = instrumentById(instrumentSelect.value)
    const read = noteName(reading.midi + semitones)
    const octave = document.createElement('sub')
    octave.textContent = String(read.octave)
    note.replaceChildren(read.name, octave)
    const concert = noteName(reading.midi)
    other.textContent = [
      read.other && `or ${read.other}`,
      semitones && `sounds ${concert.name}${concert.octave}`,
      `${reading.hz.toFixed(1)} Hz`,
    ]
      .filter(Boolean)
      .join(' · ')
    const cents = Math.round(reading.cents)
    const inTune = Math.abs(reading.cents) <= IN_TUNE
    const off = `${Math.abs(cents)} ${Math.abs(cents) === 1 ? 'cent' : 'cents'} ${cents < 0 ? 'flat' : 'sharp'}`
    says.textContent = inTune ? (cents === 0 ? 'In tune' : `In tune (${off})`) : off
    needle.style.left = `${50 + Math.max(-50, Math.min(50, reading.cents))}%`
    meter.setAttribute('aria-valuenow', String(Math.max(-50, Math.min(50, cents))))
    meter.setAttribute('aria-valuetext', `${read.name}${read.octave}, ${says.textContent}`)
    panel.classList.add('heard')
    panel.classList.toggle('sounding', sounding)
    panel.classList.toggle('in-tune', inTune)
  }

  function clear(message: string) {
    last = null
    note.textContent = '–'
    other.textContent = ''
    says.textContent = message
    meter.removeAttribute('aria-valuetext')
    panel.classList.remove('heard', 'sounding', 'in-tune')
  }

  async function open(source: Source = 'microphone') {
    onOpen()
    panel.hidden = false
    button.setAttribute('aria-expanded', 'true')
    clear('Starting…')
    try {
      await capture.start(source, (sampleRate) => {
        const t = (tuner = new Tuner(sampleRate, Number(a4Select.value)))
        // when the note stops, its reading stays, dimmed, so there's time to look
        t.onReading = (reading) => (reading ? show(reading, true) : panel.classList.remove('sounding'))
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
    tuner = null
    panel.hidden = true
    button.setAttribute('aria-expanded', 'false')
  }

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
