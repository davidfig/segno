/**
 * The tuner's reference tone: a steady pitch to tune to by ear, as a drone. A soft, reedy timbre (a few harmonics,
 * falling away) that an ear can lock onto without it being harsh, faded in and out so it starts and stops without a
 * click. It has its own audio context, apart from the microphone's, so it plays whether or not the tuner is
 * listening; the tuner hears it too, which is how a player sees the drone is true.
 */

const HARMONICS = [0, 1, 0.45, 0.3, 0.18, 0.1, 0.06] // the first is the DC term, which a PeriodicWave ignores
const LEVEL = 0.22
const FADE = 0.06 // seconds

export class ReferenceTone {
  private context: AudioContext | null = null
  private oscillator: OscillatorNode | null = null
  private gain: GainNode | null = null

  get playing() {
    return this.oscillator !== null
  }

  /** Start sounding `hz`, or glide to it if already sounding. */
  play(hz: number) {
    const context = (this.context ??= new AudioContext({ latencyHint: 'interactive' }))
    context.resume().catch(() => {})
    const now = context.currentTime
    if (this.oscillator) {
      this.oscillator.frequency.setTargetAtTime(hz, now, 0.02)
      return
    }
    const oscillator = context.createOscillator()
    const imag = new Float32Array(HARMONICS.length)
    oscillator.setPeriodicWave(context.createPeriodicWave(Float32Array.from(HARMONICS), imag))
    oscillator.frequency.value = hz
    const gain = context.createGain()
    gain.gain.setValueAtTime(0, now)
    gain.gain.linearRampToValueAtTime(LEVEL, now + FADE)
    oscillator.connect(gain).connect(context.destination)
    oscillator.start()
    this.oscillator = oscillator
    this.gain = gain
  }

  stop() {
    const { context, oscillator, gain } = this
    if (!context || !oscillator || !gain) return
    const now = context.currentTime
    gain.gain.cancelScheduledValues(now)
    gain.gain.setValueAtTime(gain.gain.value, now)
    gain.gain.linearRampToValueAtTime(0, now + FADE)
    oscillator.stop(now + FADE + 0.02)
    oscillator.onended = () => gain.disconnect()
    this.oscillator = null
    this.gain = null
  }
}
