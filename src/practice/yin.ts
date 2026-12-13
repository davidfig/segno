/**
 * YIN pitch detection (de Cheveigné & Kawahara, 2002).
 *
 * Ported from music-companion's src/audio/yin.js, © Ian Karoly, MIT licence
 * (https://github.com/iankaroly/music-companion), with its two refinements:
 *
 * - When no dip clears the threshold (a breathy or noisy note), take the first dip within `nearBest` of the deepest
 *   rather than the deepest itself. Noise lifts every dip by about the same amount, so the dip at twice the period
 *   wins by a hair and the note reads an octave low.
 * - Read the final position of the minimum off the raw difference function, not the normalised one. Noise tilts the
 *   normalised curve and slides its minimum toward shorter periods, which reads sharp.
 */

export interface PitchEstimate {
  /** Hz, or null when nothing periodic was found (silence, noise, out of range). */
  frequency: number | null
  /** 0–1: one minus the normalised difference at the chosen period. */
  confidence: number
}

export interface YinOptions {
  threshold?: number
  minFreq?: number
  maxFreq?: number
  nearBest?: number
  /** With no dip under the threshold, the deepest dip above which nothing is found (0–1). */
  giveUp?: number
}

/** Scratch arrays, reused between calls of the same size. */
let diff = new Float64Array(0)
let cmnd = new Float64Array(0)

export function yin(buffer: Float32Array, sampleRate: number, options: YinOptions = {}): PitchEstimate {
  const { threshold = 0.1, minFreq = 28, maxFreq = 2000, nearBest = 0.03, giveUp = 0.3 } = options
  const n = buffer.length
  const w = Math.floor(n / 2) // integration window
  const maxLag = Math.min(Math.floor(sampleRate / minFreq), w)
  const minLag = Math.max(2, Math.floor(sampleRate / maxFreq))
  if (diff.length < maxLag + 1) {
    diff = new Float64Array(maxLag + 1)
    cmnd = new Float64Array(maxLag + 1)
  }

  // the difference function over candidate lags
  diff[0] = 0
  for (let lag = 1; lag <= maxLag; lag++) {
    let sum = 0
    for (let j = 0; j < w; j++) {
      const d = buffer[j] - buffer[j + lag]
      sum += d * d
    }
    diff[lag] = sum
  }

  // cumulative mean normalised difference: dips below 1 are candidate periods, with no bias toward lag 0
  cmnd[0] = 1
  let running = 0
  for (let lag = 1; lag <= maxLag; lag++) {
    running += diff[lag]
    cmnd[lag] = running === 0 ? 1 : (diff[lag] * lag) / running
  }

  // the FIRST dip under the threshold, ridden down to its minimum (the global minimum invites octave errors)
  let tau = -1
  for (let lag = minLag; lag <= maxLag; lag++) {
    if (cmnd[lag] < threshold) {
      while (lag + 1 <= maxLag && cmnd[lag + 1] < cmnd[lag]) lag++
      tau = lag
      break
    }
  }
  if (tau === -1) {
    let best = minLag
    for (let lag = minLag; lag <= maxLag; lag++) if (cmnd[lag] < cmnd[best]) best = lag
    if (cmnd[best] > giveUp) return { frequency: null, confidence: Math.max(0, 1 - cmnd[best]) }
    tau = best
    // the first dip nearly as deep as the deepest, not the deepest (see the header)
    if (nearBest > 0) {
      for (let lag = minLag + 1; lag < best; lag++) {
        if (cmnd[lag] <= cmnd[lag - 1] && cmnd[lag] <= cmnd[lag + 1] && cmnd[lag] <= cmnd[best] + nearBest) {
          tau = lag
          break
        }
      }
    }
  }

  // where the minimum sits, read off the raw difference function, a few per cent either side at most
  const reach = Math.max(2, Math.round(tau * 0.04))
  let best = tau
  for (let lag = Math.max(1, tau - reach); lag <= Math.min(maxLag, tau + reach); lag++) {
    if (diff[lag] < diff[best]) best = lag
  }
  const settled = best > 1 && best < maxLag && diff[best] <= diff[best - 1] && diff[best] <= diff[best + 1]
  const at = settled ? best : tau
  const curve = settled ? diff : cmnd

  // parabolic interpolation for a sub-sample period (worth several cents low down)
  let refined = at
  if (at > 1 && at < maxLag) {
    const s0 = curve[at - 1]
    const s1 = curve[at]
    const s2 = curve[at + 1]
    const denom = 2 * (2 * s1 - s2 - s0)
    if (denom !== 0) refined = at + (s2 - s0) / denom
  }
  return { frequency: sampleRate / refined, confidence: 1 - cmnd[tau] }
}
