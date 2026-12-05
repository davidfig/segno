/** A 2D affine transform [a b c d e f]: x' = a*x + c*y + e, y' = b*x + d*y + f (SVG order). */
export type Matrix = [number, number, number, number, number, number]

export const IDENTITY: Matrix = [1, 0, 0, 1, 0, 0]

export function multiply(m: Matrix, n: Matrix): Matrix {
  return [
    m[0] * n[0] + m[2] * n[1],
    m[1] * n[0] + m[3] * n[1],
    m[0] * n[2] + m[2] * n[3],
    m[1] * n[2] + m[3] * n[3],
    m[0] * n[4] + m[2] * n[5] + m[4],
    m[1] * n[4] + m[3] * n[5] + m[5],
  ]
}

export function apply(m: Matrix, x: number, y: number): [number, number] {
  return [m[0] * x + m[2] * y + m[4], m[1] * x + m[3] * y + m[5]]
}

export function translate(x: number, y: number): Matrix {
  return [1, 0, 0, 1, x, y]
}

export function scale(x: number, y = x): Matrix {
  return [x, 0, 0, y, 0, 0]
}

/** Parse an SVG transform attribute: translate, scale, matrix, rotate (in order, left to right). */
export function parseTransform(text: string | null): Matrix {
  let m: Matrix = IDENTITY
  if (!text) return m
  const re = /(translate|scale|matrix|rotate)\s*\(([^)]*)\)/g
  let match: RegExpExecArray | null
  while ((match = re.exec(text))) {
    const args = match[2].split(/[\s,]+/).filter(Boolean).map(Number)
    let n: Matrix = IDENTITY
    switch (match[1]) {
      case 'translate':
        n = translate(args[0] ?? 0, args[1] ?? 0)
        break
      case 'scale':
        n = scale(args[0] ?? 1, args[1] ?? args[0] ?? 1)
        break
      case 'matrix':
        n = args as Matrix
        break
      case 'rotate': {
        const r = ((args[0] ?? 0) * Math.PI) / 180
        const cx = args[1] ?? 0
        const cy = args[2] ?? 0
        const rot: Matrix = [Math.cos(r), Math.sin(r), -Math.sin(r), Math.cos(r), 0, 0]
        n = multiply(translate(cx, cy), multiply(rot, translate(-cx, -cy)))
        break
      }
    }
    m = multiply(m, n)
  }
  return m
}

/** Uniform scale factor of a matrix (geometric mean of its axis scales). */
export function scaleOf(m: Matrix): number {
  return Math.sqrt(Math.abs(m[0] * m[3] - m[1] * m[2]))
}
