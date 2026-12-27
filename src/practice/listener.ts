/**
 * Listening to the piece on the stand: captured sound (capture.ts) → a practice session on the main thread.
 *
 * It captures on the audio context the metronome plays through, so it can tell the session when each click reaches the
 * microphone: the click's time on that clock, less when the first captured sample was heard, plus the trip out of the
 * speaker and back in.
 */
import { Capture, type Source } from './capture'
import type { Count } from './count-follower'
import { PracticeSession } from './session'
import type { ScoreEvent } from './score'

const TARGET_RATE = 24000
const INPUT_LAG = 0.01 // seconds from the microphone to the capture worklet, roughly; browsers don't report it

export class Listener {
  session: PracticeSession | null = null
  private capture = new Capture()
  private clicks: number[] = []

  /** The microphone went away (unplugged, or taken) while listening. */
  set onLost(fn: () => void) {
    this.capture.onLost = fn
  }

  get listening() {
    return this.session !== null
  }

  /**
   * Listen on `context`: the metronome's (`sharedAudio`), so its clicks can be told apart from the playing. With
   * `count`, the take is followed from the beat it is counted in to.
   */
  async start(timeline: ScoreEvent[], source: Source, context?: AudioContext, count?: Count): Promise<PracticeSession> {
    this.stop()
    let session!: PracticeSession
    await this.capture.start(
      source,
      (sampleRate) => {
        session = this.session = new PracticeSession(timeline, sampleRate, count)
        return (samples) => {
          if (this.session !== session) return
          this.passClicks()
          session.push(samples)
        }
      },
      TARGET_RATE,
      context,
    )
    return session
  }

  /** A metronome click sounds at `time` on the shared audio context's clock (it is booked a little ahead). */
  click(time: number) {
    if (!this.session) return
    this.clicks.push(time)
    this.passClicks()
  }

  /** A time on the session's clock (seconds of input) on the shared audio context's clock, once capture has begun. */
  contextTime(sessionTime: number): number | null {
    const start = this.capture.startTime
    const context = this.capture.audioContext
    if (start === null || !context) return null
    return start + sessionTime - ((context.outputLatency || context.baseLatency || 0) + INPUT_LAG)
  }

  /** The other way: when something heard at `time` on the shared audio context's clock falls on the session's. */
  sessionTime(time: number): number | null {
    const zero = this.contextTime(0)
    return zero === null ? null : time - zero
  }

  private passClicks() {
    const start = this.capture.startTime
    const context = this.capture.audioContext
    if (start === null || !context || !this.session || !this.clicks.length) return
    const lag = (context.outputLatency || context.baseLatency || 0) + INPUT_LAG
    for (const t of this.clicks) if (t + lag >= start) this.session.click(t - start + lag)
    this.clicks = []
  }

  /** Stop listening; returns the session that was running, if any. */
  stop(): PracticeSession | null {
    const session = this.session
    this.session = null
    this.clicks = []
    this.capture.stop()
    return session
  }
}
