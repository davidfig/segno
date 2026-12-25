/**
 * The metronome panel: the tempo (− and +, a slider, or tapped), the bar it is in and that bar's time signature, a
 * light for each beat of the bar, the sound, and what Listen does with it: start at once, count in a bar, or count in
 * and keep clicking while you play. The Metronome button's light pulses with the beat while it runs, with the panel
 * open or closed.
 *
 * It follows the score bar by bar (`bar-map.ts`): its time signatures, pickups and tempo marks. The tempo shown is the
 * one in the bar it is in; changing it changes the whole piece in proportion, and each piece keeps its own. A piece not
 * played with the metronome before starts at its marked tempo, else at the last one used. It starts at the first bar of
 * the page on the stand (`startBar`).
 */
import type { SegnoSelect } from '../ui/select'
import { readBars } from './bar-map'
import { beatSign, clampBpm, Metronome, TapTempo, type Beat, type Meter } from './metronome'

const TEMPI_KEY = 'segno.metronomeQpm'
const LAST_KEY = 'segno.metronomeLastQpm'
const SOUND_KEY = 'segno.metronomeSound'
const LISTEN_KEY = 'segno.metronomeListen'
const VOLUMES = { loud: 0.9, soft: 0.35, light: 0 }

export type ListenMode = 'off' | 'count' | 'keep'
type Sound = keyof typeof VOLUMES

const byId = <T extends HTMLElement>(id: string) => document.getElementById(id) as T

/**
 * `onOpen` runs as the panel opens (to close the tuner, which sits in the same place); `startBar` says where to start:
 * a bar as the timeline counts them (every bar from 1).
 */
export function metronomeView(onOpen: () => void, startBar: () => number) {
  const metronome = new Metronome()
  const panel = byId('metronome')
  const button = byId<HTMLButtonElement>('metronome-button')
  const buttonLabel = byId('metronome-button-label')
  const bpmOutput = byId<HTMLOutputElement>('metronome-bpm')
  const where = byId('metronome-where')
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
  /** Runs after each beat's light, for the count-in shown in the status line. */
  let onBeat: (beat: Beat) => void = () => {}
  let lightsFor: Meter | null = null
  /** Told when the panel's button starts or stops the clicks. */
  let onSwitch: (on: boolean) => void = () => {}
  /** Whether stopping should only mute it (during a take), so it can come back on the beat. */
  let keepBeat = () => false

  const tempi = (): Record<string, number> => {
    try {
      return JSON.parse(localStorage.getItem(TEMPI_KEY) ?? '{}')
    } catch {
      return {}
    }
  }

  /** Where the metronome will start, when it isn't running. */
  function placeStart() {
    if (!metronome.running) metronome.setStart(Math.max(0, startBar() - 1))
  }

  // --- what's shown: the bar, its time signature, its tempo

  function show() {
    const bar = metronome.bar
    const meter = metronome.meterAt(bar)
    const bpm = Math.round(metronome.bpmAt(bar))
    const text = `${beatSign(meter)} = ${bpm}`
    bpmOutput.textContent = text
    slider.value = String(bpm)
    buttonLabel.textContent = metronome.active ? text : 'Metronome'
    const info = metronome.ownMeter ? null : metronome.bars[bar]
    const signature = info ? ` · ${info.signature}` : ''
    where.textContent = metronome.bars.length ? `${metronome.running ? 'Bar' : 'Starts at bar'} ${bar + 1}${signature}` : ''
    const marked = metronome.markedBpmAt(bar)
    markedButton.hidden = marked === null || Math.round(marked) === bpm
    if (marked !== null) markedButton.textContent = `Score: ${beatSign(meter)} = ${Math.round(marked)}`
    showLights(meter.beats === lightsFor?.beats ? lightsFor : meter)
  }

  function showLights(meter: Meter) {
    if (meter === lightsFor) return
    lightsFor = meter
    lights.replaceChildren(
      ...Array.from({ length: meter.beats }, (_, i) => {
        const light = document.createElement('span')
        if (i === 0) light.className = 'first'
        return light
      }),
    )
  }

  // --- the tempo

  function setBpm(bpm: number) {
    metronome.setBpm(bpm)
    localStorage.setItem(LAST_KEY, String(metronome.qpm))
    if (pieceId) localStorage.setItem(TEMPI_KEY, JSON.stringify({ ...tempi(), [pieceId]: metronome.qpm }))
    show()
  }
  const shownBpm = () => Math.round(metronome.bpmAt(metronome.bar))

  repeatOnHold(byId('metronome-slower'), () => (placeStart(), setBpm(shownBpm() - 1)))
  repeatOnHold(byId('metronome-faster'), () => (placeStart(), setBpm(shownBpm() + 1)))
  slider.addEventListener('input', () => (placeStart(), setBpm(Number(slider.value))))
  tapButton.addEventListener('click', () => {
    const bpm = tapper.tap()
    if (bpm !== null) (placeStart(), setBpm(bpm))
  })
  markedButton.addEventListener('click', () => {
    const marked = metronome.markedBpmAt(metronome.bar)
    if (marked !== null) setBpm(marked)
  })

  // --- the beats in a bar: the score's, or a count of your own

  function showBeatChoices() {
    beatsSelect.setOptions(
      [
        { value: 'score', label: 'As the score' },
        ...[1, 2, 3, 4, 5, 6, 7, 8, 9, 12].map((n) => ({ value: String(n), label: String(n) })),
      ],
      'score',
    )
  }
  beatsSelect.addEventListener('change', () => {
    const v = beatsSelect.value
    const bpm = shownBpm()
    if (v === 'score') {
      metronome.ownMeter = false
    } else {
      // a steady count at the tempo shown, in the beat of the bar it is in
      metronome.meter = { beats: Number(v), beatQuarters: metronome.meterAt(metronome.bar).beatQuarters }
      metronome.ownMeter = true
    }
    metronome.setBpm(bpm)
    show()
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
    if (!metronome.active) return showRunning() // it keeps the beat, unheard
    if (startButton.textContent !== 'Stop') showRunning() // heard again
    showLights(beat.meter)
    const all = lights.children
    for (let i = 0; i < all.length; i++) all[i].classList.toggle('on', i === beat.inBar)
    button.classList.remove('beat', 'first')
    void button.offsetWidth // restart the pulse
    button.classList.add('beat')
    if (beat.inBar === 0) button.classList.add('first')
    show()
    onBeat(beat)
  }
  metronome.onStop = () => showRunning()

  function showRunning() {
    const running = metronome.active
    startButton.textContent = running ? 'Stop' : 'Start'
    startButton.classList.toggle('on', running)
    button.classList.toggle('running', running)
    if (!running) {
      button.classList.remove('beat', 'first')
      for (const light of lights.children) light.classList.remove('on')
      placeStart()
    }
    show()
  }

  async function start(countIn = 0, countInOnly = false, quiet = false) {
    metronome.stop()
    placeStart()
    await metronome.start({ countIn, countInOnly, quiet })
    showRunning()
  }

  function stop() {
    metronome.stop()
    showRunning()
  }

  /** Heard after the count-in or not, while it runs; `muted` silences the count-in too. */
  function setQuiet(quiet: boolean, muted = false) {
    metronome.quiet = quiet
    metronome.muted = muted
    showRunning()
  }

  startButton.addEventListener('click', () => {
    const on = !metronome.active
    if (on && metronome.running) setQuiet(false)
    else if (on) start().catch(console.error)
    else if (keepBeat()) setQuiet(true, true)
    else stop()
    onSwitch(on)
  })

  // --- the panel

  function open() {
    onOpen()
    placeStart()
    show()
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
    setQuiet,
    set onBeat(fn: (beat: Beat) => void) {
      onBeat = fn
    },
    set onSwitch(fn: (on: boolean) => void) {
      onSwitch = fn
    },
    set keepBeat(fn: () => boolean) {
      keepBeat = fn
    },
    /** Set the tempo (as the panel's −/+ do): kept for this piece. */
    setTempo(bpm: number) {
      placeStart()
      setBpm(clampBpm(bpm))
    },
    /** What Listen does with the metronome. */
    get listenMode(): ListenMode {
      const v = listenSelect.value
      return v === 'count' || v === 'keep' ? v : 'off'
    },
    /** The stand moved: where it would start may have too. */
    refresh() {
      if (panel.hidden || metronome.running) return
      placeStart()
      show()
    },
    /** A piece went on the stand: its bars, and its tempo (its own, else marked, else the last used). */
    setPiece(id: string | null, xml: string) {
      if (metronome.running) stop()
      pieceId = id
      metronome.bars = readBars(xml)
      metronome.ownMeter = false
      showBeatChoices()
      const own = id ? tempi()[id] : undefined
      const last = Number(localStorage.getItem(LAST_KEY))
      metronome.qpm = own ?? metronome.bars[0]?.qpm ?? (last > 0 ? last : 60)
      metronome.setStart(0)
      show()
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
