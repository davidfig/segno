/**
 * SVG path data → flattened contours (closed polylines).
 *
 * Supports every path command (M L H V C S Q T A Z, absolute and relative). Curves are flattened with Wang's
 * formula against `tolerance`, in the path's own units, so callers pick a tolerance that stays under a pixel at
 * the deepest zoom they allow.
 */
export type Contour = number[] // x0, y0, x1, y1, ...

export function flattenPath(d: string, tolerance: number): Contour[] {
  const tokens = d.match(/[a-zA-Z]|[-+]?(?:\d*\.\d+|\d+\.?)(?:[eE][-+]?\d+)?/g) ?? []
  const contours: Contour[] = []
  let current: Contour = []
  let i = 0
  let cmd = ''
  let x = 0
  let y = 0
  let startX = 0
  let startY = 0
  let lastCtrlX = 0
  let lastCtrlY = 0
  let lastCmd = ''

  const num = () => Number(tokens[i++])
  const isNum = () => i < tokens.length && !/[a-zA-Z]/.test(tokens[i])
  const close = () => {
    if (current.length >= 6) contours.push(current)
    current = []
  }
  const lineTo = (nx: number, ny: number) => {
    if (current.length === 0) current.push(x, y)
    current.push(nx, ny)
    x = nx
    y = ny
  }
  const cubic = (x1: number, y1: number, x2: number, y2: number, x3: number, y3: number) => {
    const ddx = Math.max(Math.abs(x - 2 * x1 + x2), Math.abs(x1 - 2 * x2 + x3))
    const ddy = Math.max(Math.abs(y - 2 * y1 + y2), Math.abs(y1 - 2 * y2 + y3))
    const n = Math.max(1, Math.min(256, Math.ceil(Math.sqrt((0.75 * Math.hypot(ddx, ddy)) / tolerance))))
    const x0 = x
    const y0 = y
    for (let k = 1; k <= n; k++) {
      const t = k / n
      const u = 1 - t
      const a = u * u * u
      const b = 3 * u * u * t
      const c = 3 * u * t * t
      const e = t * t * t
      lineTo(a * x0 + b * x1 + c * x2 + e * x3, a * y0 + b * y1 + c * y2 + e * y3)
    }
    lastCtrlX = x2
    lastCtrlY = y2
  }
  const quad = (x1: number, y1: number, x2: number, y2: number) => {
    const dd = Math.hypot(x - 2 * x1 + x2, y - 2 * y1 + y2)
    const n = Math.max(1, Math.min(256, Math.ceil(Math.sqrt((0.25 * dd) / tolerance))))
    const x0 = x
    const y0 = y
    for (let k = 1; k <= n; k++) {
      const t = k / n
      const u = 1 - t
      lineTo(u * u * x0 + 2 * u * t * x1 + t * t * x2, u * u * y0 + 2 * u * t * y1 + t * t * y2)
    }
    lastCtrlX = x1
    lastCtrlY = y1
  }
  const arc = (rx: number, ry: number, phiDeg: number, large: number, sweep: number, x2: number, y2: number) => {
    // endpoint → center parameterization (SVG 1.1 F.6.5)
    if (rx === 0 || ry === 0) return lineTo(x2, y2)
    const phi = (phiDeg * Math.PI) / 180
    const cos = Math.cos(phi)
    const sin = Math.sin(phi)
    const dx = (x - x2) / 2
    const dy = (y - y2) / 2
    const x1p = cos * dx + sin * dy
    const y1p = -sin * dx + cos * dy
    rx = Math.abs(rx)
    ry = Math.abs(ry)
    const lambda = (x1p * x1p) / (rx * rx) + (y1p * y1p) / (ry * ry)
    if (lambda > 1) {
      rx *= Math.sqrt(lambda)
      ry *= Math.sqrt(lambda)
    }
    const num2 = rx * rx * ry * ry - rx * rx * y1p * y1p - ry * ry * x1p * x1p
    const den = rx * rx * y1p * y1p + ry * ry * x1p * x1p
    let coef = Math.sqrt(Math.max(0, num2 / den))
    if (large === sweep) coef = -coef
    const cxp = (coef * rx * y1p) / ry
    const cyp = (-coef * ry * x1p) / rx
    const cx = cos * cxp - sin * cyp + (x + x2) / 2
    const cy = sin * cxp + cos * cyp + (y + y2) / 2
    const angle = (ux: number, uy: number, vx: number, vy: number) => {
      const a = Math.atan2(ux * vy - uy * vx, ux * vx + uy * vy)
      return a
    }
    const theta1 = angle(1, 0, (x1p - cxp) / rx, (y1p - cyp) / ry)
    let delta = angle((x1p - cxp) / rx, (y1p - cyp) / ry, (-x1p - cxp) / rx, (-y1p - cyp) / ry)
    if (!sweep && delta > 0) delta -= 2 * Math.PI
    if (sweep && delta < 0) delta += 2 * Math.PI
    const r = Math.max(rx, ry)
    const step = 2 * Math.acos(Math.max(-1, Math.min(1, 1 - tolerance / r)))
    const n = Math.max(2, Math.min(256, Math.ceil(Math.abs(delta) / (step || 0.1))))
    for (let k = 1; k <= n; k++) {
      const t = theta1 + (delta * k) / n
      const px = rx * Math.cos(t)
      const py = ry * Math.sin(t)
      lineTo(cos * px - sin * py + cx, sin * px + cos * py + cy)
    }
  }

  while (i < tokens.length) {
    if (!isNum()) cmd = tokens[i++]
    const rel = cmd === cmd.toLowerCase()
    const ox = rel ? x : 0
    const oy = rel ? y : 0
    switch (cmd.toUpperCase()) {
      case 'M': {
        close()
        x = num() + ox
        y = num() + oy
        startX = x
        startY = y
        current.push(x, y)
        cmd = rel ? 'l' : 'L' // further pairs are line-tos
        break
      }
      case 'L':
        lineTo(num() + ox, num() + oy)
        break
      case 'H':
        lineTo(num() + ox, y)
        break
      case 'V':
        lineTo(x, num() + oy)
        break
      case 'C': {
        const x1 = num() + ox, y1 = num() + oy, x2 = num() + ox, y2 = num() + oy, x3 = num() + ox, y3 = num() + oy
        cubic(x1, y1, x2, y2, x3, y3)
        break
      }
      case 'S': {
        const reflect = lastCmd === 'C' || lastCmd === 'S'
        const x1 = reflect ? 2 * x - lastCtrlX : x
        const y1 = reflect ? 2 * y - lastCtrlY : y
        const x2 = num() + ox, y2 = num() + oy, x3 = num() + ox, y3 = num() + oy
        cubic(x1, y1, x2, y2, x3, y3)
        break
      }
      case 'Q': {
        const x1 = num() + ox, y1 = num() + oy, x2 = num() + ox, y2 = num() + oy
        quad(x1, y1, x2, y2)
        break
      }
      case 'T': {
        const reflect = lastCmd === 'Q' || lastCmd === 'T'
        const x1 = reflect ? 2 * x - lastCtrlX : x
        const y1 = reflect ? 2 * y - lastCtrlY : y
        quad(x1, y1, num() + ox, num() + oy)
        break
      }
      case 'A': {
        const rx = num(), ry = num(), phi = num(), large = num(), sweep = num()
        arc(rx, ry, phi, large, sweep, num() + ox, num() + oy)
        break
      }
      case 'Z':
        x = startX
        y = startY
        close()
        break
      default:
        i++ // unknown token: skip
    }
    lastCmd = cmd.toUpperCase()
  }
  close()
  return contours
}
