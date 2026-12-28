import type { Target } from './programme'

/** What a take was, in the words the review uses: for the guide, the log and a remote coach. */
export interface TakeResult {
  title: string
  pieceId: string
  section?: number
  bars?: [number, number]
  /** Wall-clock seconds from the start of listening to the end. */
  seconds: number
  /** Seconds of it that were sound (notes heard). */
  voicedSeconds: number
  tempoSet: number
  /** ♩ per minute the player kept, when the follower heard enough to say. */
  tempoKept?: number
  /** Bars played, first and last, per pass through the music. */
  passes: { firstBar: number; lastBar: number }[]
  summary: string
  places: { bar: number; items: string[] }[]
  /** Notes too short or unclear to measure the pitch of: without a mark, but not known to be in tune. */
  unmeasured: number
  endedBy: 'end' | 'stop'
  at: number
  /** When the last note stopped sounding (Date.now), a little before the take ended: rest counts from here. */
  playedUntil: number
}

export interface StandState {
  score: { id: string; title: string; section?: number; bars?: [number, number]; sections: number; preview: boolean } | null
  tempo: number
  listening: boolean
  metronome: boolean
  lastTake: TakeResult | null
}

/** What the guide and remote control can do with the stand: the same things the player can do with its buttons. */
export interface Stand {
  state(): StandState
  pieces(query?: string): Promise<{ id: string; title: string; composer: string; source: 'mine' | 'public'; sections?: string[] }[]>
  /** Put a score (or one section, or some bars of it) on the stand. Throws with a message the player can act on. */
  open(target: Target): Promise<{ title: string; sections: number }>
  /** Add MusicXML to My library, as a dropped file is; optionally put it on the stand. */
  addScore(fileName: string, musicxml: string, open: boolean): Promise<{ id: string; title: string; parts: number; sections: number }>
  setTempo(bpm: number): void
  tempo(): number
  /** The tempo printed on the music where the metronome starts, in the same beat, or null if none is. */
  markedTempo(): number | null
  /** Start listening through the microphone. Call from a tap: browsers want one before the microphone and sound. */
  /** `clicks`: whether the metronome clicks on after the count-in; left out, as Listen is set to. */
  listen(options: { countIn: boolean; clicks?: boolean }): Promise<void>
  /** The Review panel: it stays closed after the guide's takes until the player opens it. */
  reviewState(): 'none' | 'closed' | 'open'
  showReview(on: boolean): void
  /** Turn the metronome's clicks on or off during a take. */
  takeClicks(on: boolean): Promise<void>
  /**
   * End the take now, or give up starting one; null if nothing was being heard. With `keep` false (or 'if played', when
   * no note was heard) it is dropped: no review, no log.
   */
  stopListening(keep?: boolean | 'if played'): TakeResult | null
  /** The next take to end, or null on timeout. */
  nextTake(timeoutMs: number): Promise<TakeResult | null>
  metronome(on: boolean): Promise<void>
  /** Whether sound can start without a tap (the audio context is running). */
  audioReady(): boolean
}
