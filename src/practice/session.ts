/**
 * One take, from samples to a review: pitch tracker → segmenter → follower live, and the review when it stops. No
 * DOM, so the browser (listener.ts) and the Node check (tools/practice-check.ts) run exactly the same pipeline.
 */
import { Follower, type FollowUpdate } from './follower'
import { PitchTracker, type Frame } from './pitch-tracker'
import { review, type Review } from './review'
import type { ScoreEvent } from './score'
import { Segmenter, type PlayedNote } from './segmenter'

export class PracticeSession {
  readonly tracker: PitchTracker
  readonly segmenter = new Segmenter()
  readonly follower: Follower
  readonly notes: PlayedNote[] = []
  /** The player's position moved. */
  onFollow: (update: FollowUpdate, note: PlayedNote) => void = () => {}
  /** Every frame, for meters and debugging. */
  onFrame: (frame: Frame) => void = () => {}
  /** Seconds of input heard so far. */
  now = 0

  constructor(timeline: ScoreEvent[], sampleRate: number) {
    this.tracker = new PitchTracker(sampleRate)
    this.follower = new Follower(timeline)
  }

  push(samples: Float32Array) {
    for (const frame of this.tracker.push(samples)) {
      this.now = frame.time
      this.onFrame(frame)
      for (const { type, note } of this.segmenter.push(frame)) {
        if (type === 'end') {
          this.notes.push(note)
          continue
        }
        const update = this.follower.noteStart(note)
        if (update) this.onFollow(update, note)
      }
    }
  }

  /** End the take and review it. */
  finish(): Review {
    for (const { type, note } of this.segmenter.flush(this.now)) if (type === 'end') this.notes.push(note)
    return review(this.follower.timeline, this.notes, this.follower.passes, this.segmenter.unclear)
  }
}
