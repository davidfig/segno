/**
 * Sound in the browser: the microphone (or any AudioNode, for the demo take) → capture worklet → blocks of samples on
 * the main thread. The practice partner and the tuner both listen through it.
 *
 * The microphone is opened with echo cancellation, noise suppression and automatic gain all off: each of them bends
 * pitch and level, which is what they measure.
 */
import workletUrl from './capture-worklet.ts?worker&url'

export type Source = 'microphone' | ((context: AudioContext) => AudioNode)

/** The microphone, open once however many captures listen to it: a second request can silence the first (Safari). */
let microphone: { stream: Promise<MediaStream>; users: number } | null = null

/** Opens the microphone, or joins those using it; returns the stream and what to call when done with it. */
async function useMicrophone(): Promise<{ stream: MediaStream; release: () => void }> {
  let open = microphone
  if (!open) {
    const stream = navigator.mediaDevices.getUserMedia({
      audio: { echoCancellation: false, noiseSuppression: false, autoGainControl: false, channelCount: 1 },
    })
    open = microphone = { stream, users: 0 }
  }
  const mic = open
  mic.users++
  const forget = () => {
    if (microphone === mic) microphone = null
  }
  let released = false
  const release = () => {
    if (released) return
    released = true
    if (--mic.users) return
    forget()
    mic.stream.then((s) => s.getTracks().forEach((t) => t.stop())).catch(() => {})
  }
  try {
    const stream = await mic.stream
    // unplugged, or taken away: the next start asks for it afresh
    for (const track of stream.getTracks()) track.addEventListener('ended', forget)
    if (stream.getTracks().some((t) => t.readyState === 'ended')) forget()
    return { stream, release }
  } catch (err) {
    forget()
    release()
    throw err
  }
}

export class Capture {
  private context: AudioContext | null = null
  /** Counts starts and stops, so a start can tell it was overtaken (a shared context is the same one each time). */
  private turn = 0
  private release: (() => void) | null = null
  /** The microphone went away while capturing (unplugged, or the browser took it back). */
  onLost: () => void = () => {}
  private node: AudioWorkletNode | null = null
  private input: AudioNode | null = null
  /** Whether the context is this capture's own, to close when it stops (not one shared with the metronome). */
  private ownContext = true
  /** When the first captured sample was heard, on the context's clock (seconds), once known. */
  startTime: number | null = null

  /** The audio context while capturing. */
  get audioContext(): AudioContext | null {
    return this.context
  }

  /**
   * Start, at about `targetRate` samples a second (the device's own rate if not given). `receiver` is given the rate
   * it came to, and returns what to call with each block. Rejects with an AbortError if stopped while starting, such
   * as while the browser asks for the microphone. A `shared` context is used and left open on stop: the metronome's,
   * so the clicks and the captured sound are on one clock.
   */
  async start(
    source: Source,
    receiver: (sampleRate: number) => (samples: Float32Array) => void,
    targetRate = Infinity,
    shared?: AudioContext,
  ) {
    this.stop()
    const context = shared ?? new AudioContext({ latencyHint: 'interactive' })
    this.ownContext = !shared
    this.context = context
    const turn = this.turn
    const checkCurrent = () => {
      if (this.turn !== turn) throw new DOMException('Stopped while starting', 'AbortError')
    }
    try {
      await context.resume()
      checkCurrent()
      await context.audioWorklet.addModule(workletUrl)
      checkCurrent()
      let input: AudioNode
      if (source === 'microphone') {
        const mic = await useMicrophone()
        if (this.turn !== turn) mic.release()
        checkCurrent()
        this.release = mic.release
        for (const track of mic.stream.getTracks()) {
          track.addEventListener('ended', () => this.turn === turn && this.onLost())
        }
        input = context.createMediaStreamSource(mic.stream)
      } else {
        input = source(context)
      }
      const factor = Math.max(1, Math.round(context.sampleRate / targetRate))
      const receive = receiver(context.sampleRate / factor)
      const node = new AudioWorkletNode(context, 'segno-capture', {
        numberOfInputs: 1,
        numberOfOutputs: 1,
        channelCount: 1,
        channelCountMode: 'explicit',
        processorOptions: { factor },
      })
      node.port.onmessage = (e: MessageEvent<Float32Array | { start: number }>) => {
        if (this.turn !== turn) return
        if (e.data instanceof Float32Array) receive(e.data)
        else this.startTime = e.data.start
      }
      // a worklet runs only while it is part of a graph that reaches the output; this keeps it there, silently
      const mute = context.createGain()
      mute.gain.value = 0
      node.connect(mute).connect(context.destination)
      input.connect(node)
      this.input = input
      this.node = node
    } catch (err) {
      if (this.turn !== turn) {
        if (!shared) context.close().catch(() => {})
        throw new DOMException('Stopped while starting', 'AbortError')
      }
      this.stop()
      throw err
    }
  }

  stop() {
    this.turn++
    this.node?.port.close()
    this.node?.disconnect()
    this.node = null
    // on a shared context nothing closes the source: a demo take would play on
    if (this.input instanceof AudioScheduledSourceNode) this.input.stop()
    this.input?.disconnect()
    this.input = null
    this.release?.()
    this.release = null
    if (this.ownContext) this.context?.close().catch(() => {})
    this.context = null
    this.startTime = null
  }
}

/** What to tell the user when starting fails. */
export function captureProblem(err: unknown) {
  return err instanceof DOMException && err.name === 'NotAllowedError'
    ? 'Segno needs the microphone to listen'
    : `Could not listen: ${err instanceof Error ? err.message : err}`
}
