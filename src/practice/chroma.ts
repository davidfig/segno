/**
 * How much of each of the 12 note names a frame holds (a chromagram), for what YIN can't read: two notes at once that
 * aren't quite in tune with each other, so the fundamental they share never settles.
 *
 * The spectrum's peaks are found, each one's frequency interpolated (the window's 12 Hz bins are coarser than a
 * semitone low down), and its energy added to its note name. A bass's two notes a third apart sit only a bin or two
 * apart, but their harmonics spread out, and a harmonic's note name is mostly its note's own (2nd, 4th, 8th) or the
 * fifth above (3rd, 6th), so the two strongest names are the two notes.
 */

export type Chroma = Float32Array // 12 values, C to B, summing to 1 (or all 0 for silence)

const MIN_HZ = 25
const MAX_HZ = 2500
const PEAK_FLOOR = 0.02 // peaks under this share of the frame's strongest are left out

export class ChromaAnalyser {
  private size: number
  private window: Float32Array
  private re: Float32Array
  private im: Float32Array
  private mag: Float32Array
  private lastLog: Float32Array
  /**
   * Spectral flux of the last frame analysed: how much new energy appeared since the frame before, summed over the
   * spectrum (log magnitudes, increases only). An attack, a bow change, a tongued note puts new energy everywhere at
   * once, even where the level hardly dips.
   */
  flux = 0

  constructor(size: number) {
    if (size & (size - 1)) throw new Error('chroma: size must be a power of two')
    this.size = size
    this.window = Float32Array.from({ length: size }, (_, i) => 0.5 - 0.5 * Math.cos((2 * Math.PI * i) / size))
    this.re = new Float32Array(size)
    this.im = new Float32Array(size)
    this.mag = new Float32Array(size / 2)
    this.lastLog = new Float32Array(size / 2)
  }

  analyse(frame: Float32Array, sampleRate: number): Chroma {
    const n = this.size
    for (let i = 0; i < n; i++) {
      this.re[i] = frame[i] * this.window[i]
      this.im[i] = 0
    }
    fft(this.re, this.im)
    let top = 0
    for (let k = 0; k < n / 2; k++) {
      this.mag[k] = Math.hypot(this.re[k], this.im[k])
      top = Math.max(top, this.mag[k])
    }
    let flux = 0
    for (let k = 1; k < n / 2; k++) {
      const l = Math.log1p(this.mag[k])
      if (l > this.lastLog[k]) flux += l - this.lastLog[k]
      this.lastLog[k] = l
    }
    this.flux = flux / (n / 2)
    const chroma = new Float32Array(12)
    if (top === 0) return chroma
    const binHz = sampleRate / n
    const lo = Math.max(2, Math.floor(MIN_HZ / binHz))
    const hi = Math.min(n / 2 - 2, Math.ceil(MAX_HZ / binHz))
    let sum = 0
    for (let k = lo; k <= hi; k++) {
      const m = this.mag[k]
      if (m < top * PEAK_FLOOR || m < this.mag[k - 1] || m <= this.mag[k + 1]) continue
      // parabolic interpolation on the log magnitude: the peak's frequency between bins
      const a = Math.log(this.mag[k - 1] + 1e-12)
      const b = Math.log(m + 1e-12)
      const c = Math.log(this.mag[k + 1] + 1e-12)
      const d = a - 2 * b + c
      const offset = d === 0 ? 0 : (0.5 * (a - c)) / d
      const hz = (k + offset) * binHz
      const midi = 69 + 12 * Math.log2(hz / 440)
      const energy = m * m
      chroma[(((Math.round(midi) % 12) + 12) % 12)] += energy
      sum += energy
    }
    if (sum > 0) for (let i = 0; i < 12; i++) chroma[i] /= sum
    return chroma
  }
}

/**
 * What a chromagram of these notes should look like: each note and its first four harmonics (weighted 1/h², so mostly
 * the note itself, its octave, and the fifth above), normalised like an analysed frame.
 */
export function template(midi: number[]): Chroma {
  const c = new Float32Array(12)
  for (const m of midi) for (let h = 1; h <= 4; h++) c[(((Math.round(m + 12 * Math.log2(h)) % 12) + 12) % 12)] += 1 / h ** 2
  const sum = c.reduce((a, b) => a + b, 0)
  for (let i = 0; i < 12; i++) c[i] /= sum
  return c
}

/** Cosine similarity of two chromagrams, 0–1. */
export function similarity(a: Chroma, b: Chroma): number {
  let dot = 0
  let aa = 0
  let bb = 0
  for (let i = 0; i < 12; i++) {
    dot += a[i] * b[i]
    aa += a[i] * a[i]
    bb += b[i] * b[i]
  }
  return aa && bb ? dot / Math.sqrt(aa * bb) : 0
}

/** The two strongest note names, strongest first, and what share of the whole they hold together. */
export function strongestTwo(chroma: Chroma): { pcs: [number, number]; share: number } {
  let a = 0
  let b = 1
  if (chroma[b] > chroma[a]) [a, b] = [b, a]
  for (let i = 2; i < 12; i++) {
    if (chroma[i] > chroma[a]) [a, b] = [i, a]
    else if (chroma[i] > chroma[b]) b = i
  }
  return { pcs: [a, b], share: chroma[a] + chroma[b] }
}

/** In-place radix-2 complex FFT. */
function fft(re: Float32Array, im: Float32Array) {
  const n = re.length
  for (let i = 1, j = 0; i < n; i++) {
    let bit = n >> 1
    for (; j & bit; bit >>= 1) j ^= bit
    j ^= bit
    if (i < j) {
      ;[re[i], re[j]] = [re[j], re[i]]
      ;[im[i], im[j]] = [im[j], im[i]]
    }
  }
  for (let len = 2; len <= n; len <<= 1) {
    const angle = (-2 * Math.PI) / len
    const wr = Math.cos(angle)
    const wi = Math.sin(angle)
    for (let i = 0; i < n; i += len) {
      let cr = 1
      let ci = 0
      for (let k = 0; k < len / 2; k++) {
        const ar = re[i + k + len / 2] * cr - im[i + k + len / 2] * ci
        const ai = re[i + k + len / 2] * ci + im[i + k + len / 2] * cr
        re[i + k + len / 2] = re[i + k] - ar
        im[i + k + len / 2] = im[i + k] - ai
        re[i + k] += ar
        im[i + k] += ai
        const t = cr * wr - ci * wi
        ci = cr * wi + ci * wr
        cr = t
      }
    }
  }
}
