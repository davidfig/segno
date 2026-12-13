/**
 * The metronome panel: the tempo (− and +, a slider, or tapped), a light for each beat of the bar, the sound, and what
 * Listen does with it: start at once, count in a bar, or count in and keep clicking while you play. The Metronome
 * button's light pulses with the beat while it runs, with the panel open or closed.
 *
 * Each piece keeps its own tempo; a piece not played with the metronome before starts at its marked tempo (♩ = 72 in
 * the score), else at the last tempo used. The beats in a bar come from the score's time signature.
 */
import type { SegnoSelect } from '../ui/select'
import { beatSign, clampBpm, DEFAULT_METER, Metronome, readMeter, readTempo, TapTempo, type Beat, type Meter } from './metronome'

const TEMPI_KEY = 'segno.metronomeTempi'
const LAST_KEY = 'segno.metronomeTempo'
const SOUND_KEY = 'segno.metronomeSound'
const LISTEN_KEY = 'segno.metronomeListen'
const VOLUMES = { loud: 0.9, soft: 0.35, light: 0 }

export type ListenMode = 'off' | 'count' | 'keep'
type Sound = keyof typeof VOLUMES

const byId = <T extends HTMLElement>(id: string) => document.getElementById(id) as T

/** `onOpen` runs as the panel opens (to close the tuner, which sits in the same place). */
export function metronomeView(onOpen: () => void) {
  const metronome = new Metronome()
  const panel = byId('metronome')
  const button = byId<HTMLButtonElement>('metronome-button')
  const buttonLabel = byId('metronome-button-label')
  const bpmOutput = byId<HTMLOutputElement>('metronome-bpm')
  const slider = byId<HTMLInputElement>('metronome-slider')
  const startButton = byId<HTMLButtonElement>('metronome-start')
  const tapButton = byId<HTMLButtonElement>('metronome-tap')
  const lights = byId('metronome-lights')
  const beatsSelect = byId<SegnoSelect>('metronome-beats-select')
  const soundSelect = byId<SegnoSelect>('metronome-sound')
  const listenSelect = byId<SegnoSelect>('metronome-listen')
  const markedButton = byId<HTMLButtonElement>('metronome-marked')
  const tapper = new TapTempo()

  let pieceId: string | null = null
  let scoreMeter: Meter = DEFAULT_METER
  let marked: number | null = null
  /** Runs after each beat's light, for the count-in shown in the status line. */
  let onBeat: (beat: Beat) => void = () => {}

  const tempi = (): Record<string, number> => {
    try {
      return JSON.parse(localStorage.getItem(TEMPI_KEY) ?? '{}')
    } catch {
      return {}
    }
  }

  // --- the tempo

  function setBpm(bpm: number, remember = true) {
    metronome.setBpm(bpm)
    slider.value = String(metronome.bpm)
    showTempo()
    if (!remember) return
    localStorage.setItem(LAST_KEY, String(metronome.bpm))
    if (pieceId) localStorage.setItem(TEMPI_KEY, JSON.stringify({ ...tempi(), [pieceId]: metronome.bpm }))
  }

  function showTempo() {
    const text = `${beatSign(metronome.meter)} = ${metronome.bpm}`
    bpmOutput.textContent = text
    buttonLabel.textContent = metronome.running ? text : 'Metronome'
    markedButton.hidden = marked === null || marked === metronome.bpm
    if (marked !== null) markedButton.textContent = `Score: ${beatSign(metronome.meter)} = ${marked}`
  }

  repeatOnHold(byId('metronome-slower'), () => setBpm(metronome.bpm - 1))
  repeatOnHold(byId('metronome-faster'), () => setBpm(metronome.bpm + 1))
  slider.min = '30'
  slider.max = '240'
  slider.addEventListener('input', () => setBpm(Number(slider.value)))
  tapButton.addEventListener('click', () => {
    const bpm = tapper.tap()
    if (bpm !== null) setBpm(bpm)
  })
  markedButton.addEventListener('click', () => marked !== null && setBpm(marked))

  // --- the beats in a bar: the score's, or another count

  function setMeter(meter: Meter) {
    metronome.meter = meter
    lights.replaceChildren(
      ...Array.from({ length: meter.beats }, (_, i) => {
        const light = document.createElement('span')
        if (i === 0) light.className = 'first'
        return light
      }),
    )
    showTempo()
  }

  function showBeatChoices() {
    const fromScore = `${scoreMeter.beats} (the score's)`
    beatsSelect.setOptions(
      [
        { value: 'score', label: fromScore },
        ...[1, 2, 3, 4, 5, 6, 7, 8, 9, 12].filter((n) => n !== scoreMeter.beats).map((n) => ({ value: String(n), label: String(n) })),
      ],
      'score',
    )
  }
  beatsSelect.addEventListener('change', () => {
    const v = beatsSelect.value
    setMeter(v === 'score' ? scoreMeter : { beats: Number(v), beatQuarters: scoreMeter.beatQuarters })
  })

  // --- the sound and what Listen does

  soundSelect.setOptions(
    [
      { value: 'loud', label: 'Clicks' },
      { value: 'soft', label: 'Soft clicks' },
      { value: 'light', label: 'Light only' },
    ],
    localStorage.getItem(SOUND_KEY) ?? 'loud',
  )
  const applySound = () => {
    const sound = (soundSelect.value in VOLUMES ? soundSelect.value : 'loud') as Sound
    metronome.sound = sound !== 'light'
    metronome.setVolume(VOLUMES[sound])
  }
  applySound()
  soundSelect.addEventListener('change', () => {
    localStorage.setItem(SOUND_KEY, soundSelect.value)
    applySound()
  })

  listenSelect.setOptions(
    [
      { value: 'off', label: 'Starts at once' },
      { value: 'count', label: 'Counts in a bar' },
      { value: 'keep', label: 'Counts in, then clicks on' },
    ],
    localStorage.getItem(LISTEN_KEY) ?? 'off',
  )
  listenSelect.addEventListener('change', () => localStorage.setItem(LISTEN_KEY, listenSelect.value))

  // --- running

  metronome.onBeat = (beat) => {
    const all = lights.children
    for (let i = 0; i < all.length; i++) all[i].classList.toggle('on', i === beat.inBar)
    button.classList.remove('beat', 'first')
    void button.offsetWidth // restart the pulse
    button.classList.add('beat')
    if (beat.inBar === 0) button.classList.add('first')
    onBeat(beat)
  }
  metronome.onStop = () => showRunning()

  function showRunning() {
    const running = metronome.running
    startButton.textContent = running ? 'Stop' : 'Start'
    startButton.classList.toggle('on', running)
    button.classList.toggle('running', running)
    if (!running) {
      button.classList.remove('beat', 'first')
      for (const light of lights.children) light.classList.remove('on')
    }
    showTempo()
  }

  async function start(countIn = 0, countInOnly = false) {
    await metronome.start({ countIn, countInOnly })
    showRunning()
  }

  function stop() {
    metronome.stop()
    showRunning()
  }

  startButton.addEventListener('click', () => (metronome.running ? stop() : start().catch(console.error)))

  // --- the panel

  function open() {
    onOpen()
    panel.hidden = false
    button.setAttribute('aria-expanded', 'true')
  }
  function close() {
    panel.hidden = true
    button.setAttribute('aria-expanded', 'false')
  }
  button.addEventListener('click', () => {
    button.blur() // let page-turn pedals (Space, Page Down) reach the music
    if (panel.hidden) open()
    else close()
  })
  byId('metronome-close').addEventListener('click', close)

  return {
    metronome,
    open,
    close,
    start,
    stop,
    set onBeat(fn: (beat: Beat) => void) {
      onBeat = fn
    },
    /** What Listen does with the metronome. */
    get listenMode(): ListenMode {
      const v = listenSelect.value
      return v === 'count' || v === 'keep' ? v : 'off'
    },
    /** A piece went on the stand: its time signature, and its tempo (its own, else marked, else the last used). */
    setPiece(id: string | null, xml: string) {
      if (metronome.running) stop()
      pieceId = id
      scoreMeter = readMeter(xml)
      marked = readTempo(xml, scoreMeter)
      showBeatChoices()
      setMeter(scoreMeter)
      const own = id ? tempi()[id] : undefined
      const last = Number(localStorage.getItem(LAST_KEY))
      setBpm(clampBpm(own ?? marked ?? (last > 0 ? last : 60)), false)
    },
  }
}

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
