/**
 * When a take that ends by itself is over (the guide's, a coach's): the last note has been reached, its written length
 * has gone by at the tempo the player keeps, and nothing has sounded for a moment. All three, since a held note can
 * break and come back or turn to air for a while, and one odd note can put the follower on the last note too soon.
 * No DOM, so `practice:end` runs it as the stand does.
 */
import { CountFollower } from './count-follower'
import type { PracticeSession } from './session'
import type { Unclear } from './segmenter'

const QUIET = 1.2 // seconds without a sound, once the last note's time is up…
const QUIET_LONG = 2.5 // …after one this long or longer, which may be held on (a fermata) and break on the way
const LONG = 2
const AIR = 0.3 // a sound with no pitch counts when it lasts this long: shorter ones are a click's echo, a key, a chair
const AIR_MOST = 8 // …and for this long after the last note heard: then it's the room
const LONGEST = 20 // seconds past the last note's time that a note may go on sounding (a drone, another player)
const LEFT = 8 // without the last note or two heard: this long past the end, and as long without a note
const LOST = 15 // …and when the player's place was lost before that: this long without a note…
const LOST_SLOWER = 1.5 // …and past the end for someone this much slower than the tempo followed
const GIVE_UP = 60 // …or this long past that, whatever still sounds (a hum, someone else playing)

/** Whether the take is over, asked again and again while it runs. */
export function takeOver(session: PracticeSession): boolean {
  const { follower: f, now, notes, segmenter } = session
  const end = f.timeline.length - 1
  if (end < 0 || f.position < 0) return false
  const heard = notes[notes.length - 1]?.end ?? 0
  const quiet = segmenter.sounding ? 0 : now - heard // without a note
  const counted = f instanceof CountFollower
  const length = counted ? f.lengthOf(end) : f.timeline[end].dur * f.secondsPerQuarter
  const past = -f.timeUntil(end, now) - length // seconds since the last note's time was up

  if (f.position === end) {
    if (past <= 0) return false
    const wait = length >= LONG ? QUIET_LONG : QUIET
    return (quiet > wait && now - lastAir(segmenter.unclear, heard) > wait) || quiet > AIR_MOST || past > LONGEST
  }
  // (one note alone may be a stray sound before the entrance)
  if (counted && (f.passes[0]?.first ?? 0) < f.position && f.position >= end - 2 && quiet > LEFT && past > LEFT) return true
  const sinceMatched = now - f.matchedAt
  const late = sinceMatched - (sinceMatched - past) * LOST_SLOWER
  return (quiet > LOST && late > LOST) || late > GIVE_UP
}

/** When the last sound without a pitch that lasts ended, after `from`. */
function lastAir(unclear: Unclear[], from: number): number {
  for (let i = unclear.length - 1; i >= 0 && unclear[i].end > from; i--) {
    if (unclear[i].end - unclear[i].start >= AIR) return unclear[i].end
  }
  return 0
}
