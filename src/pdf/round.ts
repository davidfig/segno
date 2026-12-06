/** Rounding as Python does it (exact halves to even), so the port reads the same as the prototype. */
export function roundEven(v: number): number {
  const f = Math.floor(v)
  const diff = v - f
  if (diff === 0.5) return f % 2 === 0 ? f : f + 1
  return Math.round(v)
}

/** To one decimal place. */
export const round1 = (v: number) => roundEven(v * 10) / 10

export function median(values: number[]): number {
  if (!values.length) return 0
  const s = [...values].sort((a, b) => a - b)
  const m = s.length >> 1
  return s.length % 2 ? s[m] : (s[m - 1] + s[m]) / 2
}
