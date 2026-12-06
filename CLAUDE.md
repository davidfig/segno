# Segno

Music software for players (strings, winds, brass, voice): a library of your parts, a music stand that reads them,
and a practice partner that listens. It turns PDFs into real music (MusicXML) and draws it with its own WebGL renderer.

Commands: `pnpm dev` (port 5240) · `pnpm typecheck` · `pnpm build` · `pnpm practice:check`. Run `typecheck` before
finishing any change, and `practice:check` after any change under `src/practice/`.
In dev, `window.segno` exposes `{ camera, scene, renderer, timeline, listener, demo }` for poking at the view from the
console; `segno.demo(fromBar, toBar, jumpAfter, jumpTo)` plays a synthetic take (no jump unless given, except in the default bars 18–40).

## How it runs

Like Golem Docs: free and local. Files sync across devices through the user's own storage (Google Drive and similar)
or an optional file-sharing server. **No ai backend and no recognition server.** Everything that reads music runs on
the device. Scans of old music are converted to MusicXML by the user's own ai (planned: skills for that), then
imported.

## Pipeline

```
PDF from notation software ──(glyph reader, planned TS port)──┐
MusicXML file ────────────────────────────────────────────────┼─→ Verovio (layout) → scene → WebGL renderer
Scan → user's own ai → MusicXML ──────────────────────────────┘
```

- `src/layout/verovio.ts` — MusicXML → laid-out SVG pages with Verovio (WebAssembly). The SVG is only an interchange
  format; it never goes in the DOM.
- `src/layout/paper.ts` — A4 or Letter: the user's setting (the menu top right, kept in localStorage), else the
  scanned page's size (the MusicXML `<defaults>`), else the user's region.
- `src/layout/credits.ts` — page text: the MusicXML `<credit>`s (title, composer, editor, copyright) placed where the
  source page had them, scaled to the page, and page numbers (outer bottom corner, from page 2). Verovio only keeps
  the room, through an empty figure of that height in its page head and foot.
- `src/layout/scene.ts` — SVG → `Scene`: glyph outlines (shared, by SMuFL code point) and their instances, world-space
  fills (beams, ties), lines, dots, text, and each bar's staff rectangle (`measures`). World units are Verovio's
  (180 per staff space).
- `src/geometry/` — `matrix.ts` (2D affine, SVG order), `path.ts` (SVG path → flattened contours, all commands).
- `src/render/renderer.ts` — WebGL2. Glyphs and fills: stencil-then-cover nonzero fills from outlines, instanced per
  glyph, so they stay sharp at any zoom (no atlas). Lines: instanced quads with a one-device-pixel minimum width.
  Text: a 2D canvas over the GL canvas, same camera. Colors live in `THEME`.
- `src/view/camera.ts` — reads like a music stand: pages sit side by side and the view fits one page, or a two-page
  spread on a wide screen. Turns move one page (arrows, Page Up/Down, Space, edge tap, swipe, scroll). Pinch or
  ctrl/⌘ + wheel zooms about the pointer and pans freely; the Fit page button (or Escape) fits the spread again.
- `src/practice/` — the practice partner, DOM-free except `listener.ts` and `capture-worklet.ts`:
  - `score.ts` — the timeline: Verovio's timemap as `ScoreEvent`s (onsets in playing order, ties folded in, double stops
    as one event, bar numbers).
  - `capture-worklet.ts` → `listener.ts` — mic (echo cancellation, noise suppression, auto gain all off) or any
    AudioNode, downsampled to ~24 kHz → `session.ts`, which runs `pitch-tracker.ts` (YIN, `yin.ts`, ported from
    music-companion) → `segmenter.ts` (frames → played notes) → `follower.ts` (live position, passes) and, on Stop,
    `review.ts` (per-pass alignment → not heard, a different note, intonation, rhythm).
  - Pitches compare as pitch classes (a bass reads an octave down); a double stop also matches the fundamental its two
    notes share, which is what YIN hears.
  - `synth.ts` — a synthetic bass take with planted mistakes, for `tools/practice-check.ts` (Node, via
    `tools/ts-hook.mjs`) and the dev-only Demo take button.
- `tools/pdf-reader-prototype/` — the Python glyph reader that proved the approach; the reference for the TS port.
- `public/samples/` — test music. `koussevitzky-concerto-bass.musicxml` is the bass part read from the Trapkus edition
  (CC BY 4.0) by the prototype.

## Rules

- Don't write an engraver: Verovio decides positions, Segno draws. If a layout is wrong, fix the MusicXML or the
  Verovio options, not the renderer. The one exception is page text (`credits.ts`): Verovio's page head is a rigid
  three-row grid that can't copy a real title page, and credits carry their own positions.
- Glyphs are drawn from outlines, never from textures, so zoom never blurs them.
- Practice feedback describes what happened (bars practised, where you hesitated, tempo); it doesn't grade.
- [iankaroly/music-companion](https://github.com/iankaroly/music-companion) (MIT) is a reference for the listening
  side (YIN worklet, `practice-runs.js`, `align-score.js`, `rhythm.js`). Borrow ideas or code with attribution; don't
  fork it.
