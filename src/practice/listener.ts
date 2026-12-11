/** Listening to the piece on the stand: captured sound (capture.ts) → a practice session on the main thread. */
import { Capture, type Source } from './capture'
import { PracticeSession } from './session'
import type { ScoreEvent } from './score'

const TARGET_RATE = 24000

export class Listener {
  session: PracticeSession | null = null
  private capture = new Capture()

  get listening() {
    return this.session !== null
  }

  async start(timeline: ScoreEvent[], source: Source): Promise<PracticeSession> {
    this.stop()
    let session!: PracticeSession
    await this.capture.start(
      source,
      (sampleRate) => {
        session = this.session = new PracticeSession(timeline, sampleRate)
        return (samples) => this.session === session && session.push(samples)
      },
      TARGET_RATE,
    )
    return session
  }

  /** Stop listening; returns the session that was running, if any. */
  stop(): PracticeSession | null {
    const session = this.session
    this.session = null
    this.capture.stop()
    return session
  }
}
