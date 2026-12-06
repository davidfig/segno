/**
 * Listening in the browser: the microphone (or any AudioNode, for the demo take) → capture worklet → a practice
 * session (tracker, segmenter, follower) on the main thread.
 *
 * The microphone is opened with echo cancellation, noise suppression and automatic gain all off: each of them bends
 * pitch and level, which is what the session measures.
 */
import workletUrl from './capture-worklet.ts?worker&url'
import { PracticeSession } from './session'
import type { ScoreEvent } from './score'

const TARGET_RATE = 24000

export type Source = 'microphone' | ((context: AudioContext) => AudioNode)

export class Listener {
  session: PracticeSession | null = null
  private context: AudioContext | null = null
  private stream: MediaStream | null = null
  private node: AudioWorkletNode | null = null

  get listening() {
    return this.session !== null
  }

  async start(timeline: ScoreEvent[], source: Source): Promise<PracticeSession> {
    this.stop()
    const context = new AudioContext({ latencyHint: 'interactive' })
    this.context = context
    try {
      await context.resume()
      await context.audioWorklet.addModule(workletUrl)
      const factor = Math.max(1, Math.round(context.sampleRate / TARGET_RATE))
      const session = new PracticeSession(timeline, context.sampleRate / factor)
      const node = new AudioWorkletNode(context, 'segno-capture', {
        numberOfInputs: 1,
        numberOfOutputs: 1,
        channelCount: 1,
        channelCountMode: 'explicit',
        processorOptions: { factor },
      })
      node.port.onmessage = (e: MessageEvent<Float32Array>) => this.session === session && session.push(e.data)
      // a worklet runs only while it is part of a graph that reaches the output; this keeps it there, silently
      const mute = context.createGain()
      mute.gain.value = 0
      node.connect(mute).connect(context.destination)

      let input: AudioNode
      if (source === 'microphone') {
        this.stream = await navigator.mediaDevices.getUserMedia({
          audio: { echoCancellation: false, noiseSuppression: false, autoGainControl: false, channelCount: 1 },
        })
        input = context.createMediaStreamSource(this.stream)
      } else {
        input = source(context)
      }
      input.connect(node)
      this.node = node
      this.session = session
      return session
    } catch (err) {
      this.stop()
      throw err
    }
  }

  /** Stop listening; returns the session that was running, if any. */
  stop(): PracticeSession | null {
    const session = this.session
    this.session = null
    this.node?.port.close()
    this.node?.disconnect()
    this.node = null
    for (const track of this.stream?.getTracks() ?? []) track.stop()
    this.stream = null
    this.context?.close().catch(() => {})
    this.context = null
    return session
  }
}
