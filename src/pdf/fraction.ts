/** Exact fractions, for note durations: a bar must add up to its time signature exactly, not to within rounding. */
export class Frac {
  readonly n: number
  readonly d: number

  constructor(n: number, d = 1) {
    if (d < 0) (n = -n), (d = -d)
    const g = gcd(Math.abs(n), d) || 1
    this.n = n / g
    this.d = d / g
  }

  add(o: Frac) {
    return new Frac(this.n * o.d + o.n * this.d, this.d * o.d)
  }
  sub(o: Frac) {
    return new Frac(this.n * o.d - o.n * this.d, this.d * o.d)
  }
  mul(o: Frac) {
    return new Frac(this.n * o.n, this.d * o.d)
  }
  eq(o: Frac) {
    return this.n === o.n && this.d === o.d
  }
  cmp(o: Frac) {
    return this.n * o.d - o.n * this.d
  }
  valueOf() {
    return this.n / this.d
  }
  /** As Python's Fraction prints it: "3/4", or "1" for a whole number. */
  toString() {
    return this.d === 1 ? String(this.n) : `${this.n}/${this.d}`
  }
  /** A key for maps and sets. */
  get key() {
    return `${this.n}/${this.d}`
  }
}

function gcd(a: number, b: number): number {
  while (b) [a, b] = [b, a % b]
  return a
}

export const frac = (n: number, d = 1) => new Frac(n, d)
export const sum = (fs: Frac[]) => fs.reduce((a, b) => a.add(b), frac(0))
