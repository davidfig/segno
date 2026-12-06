/**
 * A bar as it was printed: cut from the PDF the piece was read from, with a little of the bars either side, so a
 * player can see what the reader may have got wrong. pdf.js loads only when one is shown.
 */
import type { PDFDocumentProxy } from 'pdfjs-dist'
import type { BarSource } from '../library/originals'

let pdfjs: Promise<typeof import('pdfjs-dist')> | null = null

function loadPdfjs() {
  pdfjs ??= Promise.all([import('pdfjs-dist'), import('pdfjs-dist/build/pdf.worker.min.mjs?url')]).then(([lib, worker]) => {
    lib.GlobalWorkerOptions.workerSrc = worker.default
    return lib
  })
  return pdfjs
}

const MAX_SCALE = 2.5

/** One open PDF at a time: the piece on the stand's. */
let open: { pdf: Blob; doc: Promise<PDFDocumentProxy>; destroy: () => void } | null = null

async function documentFor(pdf: Blob): Promise<PDFDocumentProxy> {
  if (open?.pdf !== pdf) {
    open?.destroy()
    const lib = await loadPdfjs()
    const task = lib.getDocument({ data: new Uint8Array(await pdf.arrayBuffer()), verbosity: 0 })
    open = { pdf, doc: task.promise, destroy: () => void task.destroy() }
  }
  return open.doc
}

/** Forget the open PDF (another piece went on the stand). */
export function closeOriginal() {
  open?.destroy()
  open = null
}

/**
 * Draw one bar of the original, `width` CSS pixels wide at most: the bar itself shaded, the bars either side as room
 * allows, and the staff with room above and below for what's printed there.
 */
export async function drawOriginalBar(pdf: Blob, bar: BarSource, width: number): Promise<HTMLCanvasElement> {
  const doc = await documentFor(pdf)
  const page = await doc.getPage(bar.page)
  const full = page.getViewport({ scale: 1 })
  const { x0, x1, y0, y1 } = bar.box
  const sp = (y1 - y0) / 4
  // at most 2.5× the PDF's size; the room the card has left goes to the bars either side
  const side = Math.max((x1 - x0) / 3, (width / MAX_SCALE - (x1 - x0)) / 2)
  const crop = {
    x0: Math.max(0, x0 - side),
    x1: Math.min(full.width, x1 + side),
    y0: Math.max(0, y0 - 6 * sp),
    y1: Math.min(full.height, y1 + 6 * sp),
  }
  const scale = Math.min(MAX_SCALE, width / (crop.x1 - crop.x0))
  const ratio = window.devicePixelRatio || 1
  const viewport = page.getViewport({ scale: scale * ratio, offsetX: -crop.x0 * scale * ratio, offsetY: -crop.y0 * scale * ratio })
  const canvas = document.createElement('canvas')
  canvas.width = Math.round((crop.x1 - crop.x0) * scale * ratio)
  canvas.height = Math.round((crop.y1 - crop.y0) * scale * ratio)
  canvas.style.width = `${canvas.width / ratio}px`
  canvas.style.height = `${canvas.height / ratio}px`
  const ctx = canvas.getContext('2d')!
  ctx.fillStyle = '#fff'
  ctx.fillRect(0, 0, canvas.width, canvas.height)
  await page.render({ canvas, canvasContext: ctx, viewport }).promise
  // shade the bar itself, under the ink
  ctx.globalCompositeOperation = 'multiply'
  ctx.fillStyle = 'rgba(47, 143, 138, 0.16)'
  const k = scale * ratio
  ctx.fillRect((x0 - crop.x0) * k, (y0 - 2 * sp - crop.y0) * k, (x1 - x0) * k, (y1 - y0 + 4 * sp) * k)
  return canvas
}
