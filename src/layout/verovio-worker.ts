/**
 * Verovio in a worker, so laying out a score never freezes the stand. It holds the one toolkit; `verovio.ts` talks to
 * it and keeps the steps that need the DOM (which a worker doesn't have) on the main thread.
 *
 * - `load`: set the options, read the MusicXML, answer with Verovio's MEI.
 * - `render`: read the MEI given (the page head and foot swapped for spacers), or keep what `load` read; answer with
 *   each page's SVG as soon as it is drawn (so the stand can show the first pages while the rest come), then the
 *   timeline.
 */
import createVerovioModule from 'verovio/wasm'
import { VerovioToolkit } from 'verovio/esm'
import { readTimeline } from '../practice/score'

export type WorkerRequest =
  | { id: number; type: 'load'; musicxml: string; options: object }
  | { id: number; type: 'render'; mei: string | null; original: string }

/** A page on the way to a render's result. */
export interface WorkerPage {
  svg: string
  index: number
  count: number
}

/** A request's answer, or, when `page` is set, one page of it with the answer still to come. */
export type WorkerResponse = { id: number; error?: string; result?: unknown; page?: WorkerPage }

const toolkit = createVerovioModule().then((module) => new VerovioToolkit(module))

self.onmessage = async (e: MessageEvent<WorkerRequest>) => {
  const req = e.data
  try {
    const tk = await toolkit
    if (req.type === 'load') {
      tk.setOptions(req.options)
      if (!tk.loadData(req.musicxml)) throw new Error('Verovio could not read this MusicXML')
      post({ id: req.id, result: tk.getMEI() })
    } else {
      if (req.mei && !tk.loadData(req.mei)) throw new Error('Verovio could not read its own MEI')
      const count = tk.getPageCount()
      for (let index = 0; index < count; index++) post({ id: req.id, page: { svg: tk.renderToSVG(index + 1), index, count } })
      post({ id: req.id, result: readTimeline(tk, req.mei ?? req.original) })
    }
  } catch (err) {
    post({ id: req.id, error: err instanceof Error ? err.message : String(err) })
  }
}

function post(message: WorkerResponse) {
  ;(self as unknown as Worker).postMessage(message)
}
