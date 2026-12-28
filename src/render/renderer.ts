/**
 * WebGL2 renderer for an engraved scene.
 *
 * - Glyphs (noteheads, clefs, accidentals, rests…) are outlines, not textures: each glyph's flattened outline is
 *   uploaded once and drawn instanced with a stencil-then-cover nonzero fill, so it stays sharp at any zoom.
 * - Beams, ties and slurs use the same stencil fill in world space.
 * - Lines (staff lines, stems, barlines, ledger lines) are instanced quads with a one-device-pixel minimum width,
 *   so staff lines never vanish when zoomed out.
 * - Text is drawn on a 2D canvas over the GL canvas, in the same camera.
 */
import type { Camera } from '../view/camera'
import type { Scene } from '../layout/scene'
import { buffer, createProgram, rgba } from './gl'

export const THEME = {
  desk: rgba('#e9e5de'),
  paper: rgba('#ffffff'),
  shadow: rgba('#3a2f20', 0.08),
  ink: rgba('#1c1915'),
  highlight: rgba('#e8a33d', 0.18),
  /** Bars read from a PDF that may be misread. */
  doubt: '#2f8f8a',
  /** Practice: the follow cursor, and the review's marks by kind. */
  follow: '#e8a33d',
  lost: '#6b6256',
  marks: {
    'not-heard': '#6b7d99',
    wrong: '#d0453a',
    intonation: '#e08a1e',
    rhythm: '#7b5cc4',
  } as Record<string, string>,
  /** Opacity of the desk-coloured veil over pages outside the spread being read. */
  fadedPage: 0.6,
}

const VIEW_UNIFORMS = `
uniform vec2 u_offset;
uniform float u_scale;
uniform vec2 u_size;
vec4 toClip(vec2 world) {
  vec2 px = world * u_scale + u_offset;
  return vec4(px.x / u_size.x * 2.0 - 1.0, 1.0 - px.y / u_size.y * 2.0, 0.0, 1.0);
}`

const SOLID_VS = `#version 300 es
in vec2 a_pos;
in vec4 a_color;
out vec4 v_color;
${VIEW_UNIFORMS}
void main() { v_color = a_color; gl_Position = toClip(a_pos); }`

const COLOR_FS = `#version 300 es
precision mediump float;
in vec4 v_color;
out vec4 outColor;
void main() { outColor = vec4(v_color.rgb * v_color.a, v_color.a); }`

const LINE_VS = `#version 300 es
in vec4 a_line;   // x0 y0 x1 y1
in vec2 a_width;  // width (world), round caps (0/1)
in vec4 a_color;
uniform float u_minPx;
out vec4 v_color;
${VIEW_UNIFORMS}
void main() {
  vec2 p0 = a_line.xy, p1 = a_line.zw;
  vec2 d = p1 - p0;
  float len = length(d);
  vec2 dir = len > 0.0 ? d / len : vec2(1.0, 0.0);
  vec2 n = vec2(-dir.y, dir.x);
  float w = max(a_width.x, u_minPx / u_scale);
  float ext = a_width.y * w * 0.5;
  int c = gl_VertexID;          // 0..5 → quad corners
  float along = (c == 1 || c == 2 || c == 4) ? 1.0 : 0.0;
  float side = (c == 2 || c == 4 || c == 5) ? 0.5 : -0.5;
  vec2 p = mix(p0 - dir * ext, p1 + dir * ext, along) + n * w * side;
  v_color = a_color;
  gl_Position = toClip(p);
}`

const STENCIL_VS = `#version 300 es
in vec2 a_pos;
in vec4 a_m;   // a b c d
in vec2 a_t;   // e f
${VIEW_UNIFORMS}
void main() {
  vec2 w = vec2(a_m.x * a_pos.x + a_m.z * a_pos.y + a_t.x, a_m.y * a_pos.x + a_m.w * a_pos.y + a_t.y);
  gl_Position = toClip(w);
}`

const STENCIL_FS = `#version 300 es
precision mediump float;
out vec4 outColor;
void main() { outColor = vec4(0.0); }`

const COVER_VS = `#version 300 es
in vec4 a_box;  // local bbox
in vec4 a_m;
in vec2 a_t;
in vec4 a_color;
out vec4 v_color;
${VIEW_UNIFORMS}
void main() {
  int c = gl_VertexID;
  float fx = (c == 1 || c == 2 || c == 4) ? 1.0 : 0.0;
  float fy = (c == 2 || c == 4 || c == 5) ? 1.0 : 0.0;
  vec2 l = vec2(mix(a_box.x - 2.0, a_box.z + 2.0, fx), mix(a_box.y - 2.0, a_box.w + 2.0, fy));
  vec2 w = vec2(a_m.x * l.x + a_m.z * l.y + a_t.x, a_m.y * l.x + a_m.w * l.y + a_t.y);
  v_color = a_color;
  gl_Position = toClip(w);
}`

interface GlyphBatch {
  vertexFirst: number
  vertexCount: number
  instanceFirst: number
  instanceCount: number
}

export class Renderer {
  readonly gl: WebGL2RenderingContext
  private ctx2d: CanvasRenderingContext2D
  private solid: WebGLProgram
  private line: WebGLProgram
  private stencil: WebGLProgram
  private cover: WebGLProgram
  private vao: WebGLVertexArrayObject
  private scene: Scene | null = null

  private solidBuffer: WebGLBuffer | null = null
  private solidCount = 0
  private dotBuffer: WebGLBuffer | null = null
  private dotCount = 0
  private highlightBuffer: WebGLBuffer
  private highlightCount = 0
  private pageFade: number[] = []
  private labels: Label[] = []
  private lineBuffer: WebGLBuffer | null = null
  private lineCount = 0
  private outlineBuffer: WebGLBuffer | null = null
  private instanceBuffer: WebGLBuffer | null = null
  private batches: GlyphBatch[] = []
  private coverBuffer: WebGLBuffer | null = null
  private coverCount = 0

  constructor(private glCanvas: HTMLCanvasElement, private textCanvas: HTMLCanvasElement, private camera: Camera) {
    const gl = glCanvas.getContext('webgl2', { antialias: true, stencil: true, premultipliedAlpha: true, alpha: false })
    if (!gl) throw new Error('WebGL2 is not available')
    this.gl = gl
    this.ctx2d = textCanvas.getContext('2d')!
    this.solid = createProgram(gl, SOLID_VS, COLOR_FS)
    this.line = createProgram(gl, LINE_VS, COLOR_FS)
    this.stencil = createProgram(gl, STENCIL_VS, STENCIL_FS)
    this.cover = createProgram(gl, COVER_VS, COLOR_FS)
    this.vao = gl.createVertexArray()!
    this.highlightBuffer = gl.createBuffer()!
  }

  setScene(scene: Scene) {
    this.scene = scene
    const gl = this.gl
    const ink = THEME.ink
    for (const old of [this.solidBuffer, this.dotBuffer, this.lineBuffer, this.outlineBuffer, this.instanceBuffer, this.coverBuffer]) {
      gl.deleteBuffer(old)
    }

    // pages, with a soft two-step shadow
    const solid: number[] = []
    for (const p of scene.pages) {
      rect(solid, p.x + 40, p.y + 60, p.width, p.height, THEME.shadow)
      rect(solid, p.x + 15, p.y + 25, p.width, p.height, THEME.shadow)
      rect(solid, p.x, p.y, p.width, p.height, THEME.paper)
    }
    this.solidBuffer = buffer(gl, new Float32Array(solid))
    this.solidCount = solid.length / 6

    const dots: number[] = []
    for (const d of scene.dots) {
      const n = 24
      for (let i = 0; i < n; i++) {
        const a0 = (i / n) * Math.PI * 2
        const a1 = ((i + 1) / n) * Math.PI * 2
        dots.push(d.cx, d.cy, ...ink)
        dots.push(d.cx + Math.cos(a0) * d.rx, d.cy + Math.sin(a0) * d.ry, ...ink)
        dots.push(d.cx + Math.cos(a1) * d.rx, d.cy + Math.sin(a1) * d.ry, ...ink)
      }
    }
    this.dotBuffer = buffer(gl, new Float32Array(dots))
    this.dotCount = dots.length / 6

    const lines = new Float32Array(scene.lines.length * 10)
    scene.lines.forEach((l, i) => lines.set([l.x0, l.y0, l.x1, l.y1, l.width, l.round ? 1 : 0, ...ink], i * 10))
    this.lineBuffer = buffer(gl, lines)
    this.lineCount = scene.lines.length

    // glyph outlines + world fills share one vertex buffer; world fills are one extra "glyph" with an identity
    const verts: number[] = []
    const byGlyph = new Map<number, number[]>()
    scene.instances.forEach((inst, i) => {
      const list = byGlyph.get(inst.glyph) ?? []
      list.push(i)
      byGlyph.set(inst.glyph, list)
    })
    const instanceData: number[] = []
    const cover: number[] = []
    this.batches = []
    for (const [glyphIndex, list] of byGlyph) {
      const glyph = scene.glyphs[glyphIndex]
      const vertexFirst = verts.length / 2
      for (const v of glyph.triangles) verts.push(v)
      const instanceFirst = instanceData.length / 6
      for (const i of list) {
        const m = scene.instances[i].matrix
        instanceData.push(...m)
        cover.push(...glyph.bbox, ...m, ...ink)
      }
      this.batches.push({ vertexFirst, vertexCount: glyph.triangles.length / 2, instanceFirst, instanceCount: list.length })
    }
    // world-space fills (beams, ties)
    const fillFirst = verts.length / 2
    for (const f of scene.fills) {
      for (const c of f.contours) {
        for (let i = 2; i + 3 < c.length; i += 2) verts.push(c[0], c[1], c[i], c[i + 1], c[i + 2], c[i + 3])
      }
      cover.push(...f.bbox, 1, 0, 0, 1, 0, 0, ...ink)
    }
    const identityFirst = instanceData.length / 6
    instanceData.push(1, 0, 0, 1, 0, 0)
    this.batches.push({ vertexFirst: fillFirst, vertexCount: verts.length / 2 - fillFirst, instanceFirst: identityFirst, instanceCount: 1 })

    this.outlineBuffer = buffer(gl, new Float32Array(verts))
    this.instanceBuffer = buffer(gl, new Float32Array(instanceData))
    this.coverBuffer = buffer(gl, new Float32Array(cover))
    this.coverCount = cover.length / 14
  }

  /** Coloured words over the music (the review's marks), drawn with the page text. */
  setLabels(labels: Label[]) {
    this.labels = labels
  }

  /** How far each page is faded into the desk, 0 (clear) to 1 (`THEME.fadedPage`). */
  setPageFade(fade: number[]) {
    this.pageFade = fade
  }

  /**
   * Soft highlights behind the music: world rectangles (bars) and discs (noteheads), each in its own colour or the
   * theme's highlight.
   */
  setHighlights(rects: Highlight[], discs: Disc[] = []) {
    const data: number[] = []
    for (const r of rects) rect(data, r.x0, r.y0, r.x1 - r.x0, r.y1 - r.y0, r.color ? rgba(r.color, r.alpha ?? 0.18) : THEME.highlight)
    for (const d of discs) {
      const c = rgba(d.color, d.alpha ?? 0.35)
      const n = 32
      for (let i = 0; i < n; i++) {
        const a0 = (i / n) * Math.PI * 2
        const a1 = ((i + 1) / n) * Math.PI * 2
        data.push(d.x, d.y, ...c)
        data.push(d.x + Math.cos(a0) * d.r, d.y + Math.sin(a0) * d.r, ...c)
        data.push(d.x + Math.cos(a1) * d.r, d.y + Math.sin(a1) * d.r, ...c)
      }
    }
    const gl = this.gl
    gl.bindBuffer(gl.ARRAY_BUFFER, this.highlightBuffer)
    gl.bufferData(gl.ARRAY_BUFFER, new Float32Array(data), gl.DYNAMIC_DRAW)
    this.highlightCount = data.length / 6
  }

  resize(): boolean {
    const dpr = window.devicePixelRatio || 1
    const w = Math.round(this.glCanvas.clientWidth * dpr)
    const h = Math.round(this.glCanvas.clientHeight * dpr)
    if (this.glCanvas.width === w && this.glCanvas.height === h) return false
    for (const c of [this.glCanvas, this.textCanvas]) {
      c.width = w
      c.height = h
    }
    return true
  }

  render() {
    const gl = this.gl
    const cam = this.camera
    const dpr = window.devicePixelRatio || 1
    gl.viewport(0, 0, this.glCanvas.width, this.glCanvas.height)
    gl.clearColor(...THEME.desk)
    gl.clearStencil(0)
    gl.clear(gl.COLOR_BUFFER_BIT | gl.STENCIL_BUFFER_BIT)
    gl.enable(gl.BLEND)
    gl.blendFunc(gl.ONE, gl.ONE_MINUS_SRC_ALPHA)
    gl.bindVertexArray(this.vao)

    const view = (program: WebGLProgram) => {
      gl.useProgram(program)
      gl.uniform2f(gl.getUniformLocation(program, 'u_offset'), cam.x, cam.y)
      gl.uniform1f(gl.getUniformLocation(program, 'u_scale'), cam.scale)
      gl.uniform2f(gl.getUniformLocation(program, 'u_size'), cam.width, cam.height)
    }

    if (this.scene) {
      view(this.solid)
      this.drawSolid(this.solidBuffer!, this.solidCount)
      if (this.highlightCount) this.drawSolid(this.highlightBuffer, this.highlightCount)

      view(this.line)
      gl.uniform1f(gl.getUniformLocation(this.line, 'u_minPx'), 1 / dpr)
      this.drawLines()

      view(this.solid)
      this.drawSolid(this.dotBuffer!, this.dotCount)

      this.drawOutlines(view)
    }
    this.drawText(dpr)
  }

  private drawSolid(buf: WebGLBuffer, count: number) {
    const gl = this.gl
    const pos = gl.getAttribLocation(this.solid, 'a_pos')
    const color = gl.getAttribLocation(this.solid, 'a_color')
    gl.bindBuffer(gl.ARRAY_BUFFER, buf)
    gl.enableVertexAttribArray(pos)
    gl.vertexAttribPointer(pos, 2, gl.FLOAT, false, 24, 0)
    gl.vertexAttribDivisor(pos, 0)
    gl.enableVertexAttribArray(color)
    gl.vertexAttribPointer(color, 4, gl.FLOAT, false, 24, 8)
    gl.vertexAttribDivisor(color, 0)
    gl.drawArrays(gl.TRIANGLES, 0, count)
    gl.disableVertexAttribArray(pos)
    gl.disableVertexAttribArray(color)
  }

  private drawLines() {
    const gl = this.gl
    const p = this.line
    const attrs: [string, number, number][] = [['a_line', 4, 0], ['a_width', 2, 16], ['a_color', 4, 24]]
    gl.bindBuffer(gl.ARRAY_BUFFER, this.lineBuffer)
    const locs = attrs.map(([name, size, offset]) => {
      const loc = gl.getAttribLocation(p, name)
      gl.enableVertexAttribArray(loc)
      gl.vertexAttribPointer(loc, size, gl.FLOAT, false, 40, offset)
      gl.vertexAttribDivisor(loc, 1)
      return loc
    })
    gl.drawArraysInstanced(gl.TRIANGLES, 0, 6, this.lineCount)
    for (const loc of locs) {
      gl.vertexAttribDivisor(loc, 0)
      gl.disableVertexAttribArray(loc)
    }
  }

  private drawOutlines(view: (p: WebGLProgram) => void) {
    const gl = this.gl
    // 1. winding into the stencil (nonzero): front faces count up, back faces count down
    view(this.stencil)
    gl.enable(gl.STENCIL_TEST)
    gl.colorMask(false, false, false, false)
    gl.stencilFunc(gl.ALWAYS, 0, 0xff)
    gl.stencilOpSeparate(gl.FRONT, gl.KEEP, gl.KEEP, gl.INCR_WRAP)
    gl.stencilOpSeparate(gl.BACK, gl.KEEP, gl.KEEP, gl.DECR_WRAP)
    const pos = gl.getAttribLocation(this.stencil, 'a_pos')
    const am = gl.getAttribLocation(this.stencil, 'a_m')
    const at = gl.getAttribLocation(this.stencil, 'a_t')
    gl.bindBuffer(gl.ARRAY_BUFFER, this.outlineBuffer)
    gl.enableVertexAttribArray(pos)
    gl.vertexAttribPointer(pos, 2, gl.FLOAT, false, 8, 0)
    gl.enableVertexAttribArray(am)
    gl.enableVertexAttribArray(at)
    gl.vertexAttribDivisor(am, 1)
    gl.vertexAttribDivisor(at, 1)
    for (const b of this.batches) {
      gl.bindBuffer(gl.ARRAY_BUFFER, this.instanceBuffer)
      gl.vertexAttribPointer(am, 4, gl.FLOAT, false, 24, b.instanceFirst * 24)
      gl.vertexAttribPointer(at, 2, gl.FLOAT, false, 24, b.instanceFirst * 24 + 16)
      gl.drawArraysInstanced(gl.TRIANGLES, b.vertexFirst, b.vertexCount, b.instanceCount)
    }
    gl.disableVertexAttribArray(pos)
    gl.vertexAttribDivisor(am, 0)
    gl.vertexAttribDivisor(at, 0)
    gl.disableVertexAttribArray(am)
    gl.disableVertexAttribArray(at)

    // 2. cover every outline's box, painting where the stencil is non-zero and resetting it
    view(this.cover)
    gl.colorMask(true, true, true, true)
    gl.stencilFunc(gl.NOTEQUAL, 0, 0xff)
    gl.stencilOp(gl.ZERO, gl.ZERO, gl.ZERO)
    const attrs: [string, number, number][] = [['a_box', 4, 0], ['a_m', 4, 16], ['a_t', 2, 32], ['a_color', 4, 40]]
    gl.bindBuffer(gl.ARRAY_BUFFER, this.coverBuffer)
    const locs = attrs.map(([name, size, offset]) => {
      const loc = gl.getAttribLocation(this.cover, name)
      gl.enableVertexAttribArray(loc)
      gl.vertexAttribPointer(loc, size, gl.FLOAT, false, 56, offset)
      gl.vertexAttribDivisor(loc, 1)
      return loc
    })
    gl.drawArraysInstanced(gl.TRIANGLES, 0, 6, this.coverCount)
    for (const loc of locs) {
      gl.vertexAttribDivisor(loc, 0)
      gl.disableVertexAttribArray(loc)
    }
    gl.disable(gl.STENCIL_TEST)
  }

  private drawText(dpr: number) {
    const ctx = this.ctx2d
    const cam = this.camera
    ctx.setTransform(1, 0, 0, 1, 0, 0)
    ctx.clearRect(0, 0, this.textCanvas.width, this.textCanvas.height)
    if (!this.scene) return
    ctx.setTransform(dpr * cam.scale, 0, 0, dpr * cam.scale, dpr * cam.x, dpr * cam.y)
    ctx.fillStyle = '#1c1915'
    ctx.textBaseline = 'alphabetic'
    for (const t of this.scene.texts) {
      if (t.size * cam.scale < 2) continue // too small to read
      ctx.font = `${t.italic ? 'italic ' : ''}${t.bold ? 'bold ' : ''}${t.size}px "Times New Roman", Times, serif`
      ctx.textAlign = t.anchor === 'middle' ? 'center' : t.anchor === 'end' ? 'right' : 'left'
      ctx.fillText(t.text, t.x, t.y)
    }
    for (const l of this.labels) {
      if (l.size * cam.scale < 2) continue
      ctx.font = `600 ${l.size}px -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif`
      ctx.textAlign = 'center'
      ctx.fillStyle = l.color
      ctx.globalAlpha = l.alpha ?? 1
      ctx.fillText(l.text, l.x, l.y)
    }
    ctx.globalAlpha = 1
    // a desk-coloured veil over pages not being read; on this canvas it covers the WebGL music and the text alike
    const [r, g, b] = THEME.desk.map((v) => Math.round(v * 255))
    this.scene.pages.forEach((p, i) => {
      const fade = (this.pageFade[i] ?? 0) * THEME.fadedPage
      if (fade <= 0.001) return
      ctx.fillStyle = `rgba(${r}, ${g}, ${b}, ${fade})`
      ctx.fillRect(p.x, p.y, p.width + 40, p.height + 60) // with its shadow
    })
  }
}

export interface Highlight {
  x0: number
  y0: number
  x1: number
  y1: number
  color?: string
  alpha?: number
}

export interface Disc {
  x: number
  y: number
  r: number
  color: string
  alpha?: number
}

/** Centred on x, baseline at y, world units. */
export interface Label {
  x: number
  y: number
  text: string
  size: number
  color: string
  alpha?: number
}

function rect(out: number[], x: number, y: number, w: number, h: number, c: number[]) {
  out.push(x, y, ...c, x + w, y, ...c, x + w, y + h, ...c, x, y, ...c, x + w, y + h, ...c, x, y + h, ...c)
}
