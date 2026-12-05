# PDF glyph reader (Python prototype)

Reads one part straight out of a PDF exported from notation software (tested on MuseScore 3): noteheads, rests,
clefs, accidentals, flags, dots and time signatures are SMuFL glyphs at exact positions, and staff lines, stems and
beams are vector paths. No image recognition. This is the reference for the TypeScript port (pdf.js exposes the same
glyphs and paths in the browser).

```bash
uv run --with pymupdf python -I vecread.py score.pdf "Contrabass,Cb." out.musicxml
uv run --with verovio --with pymupdf python -I render.py out.musicxml 1-19 preview   # re-engrave to check
uv run --with music21 python -I compare.py                                           # compare against Audiveris
```

What it handles, and why (see the vault note *Practice App - Reading and Rendering Sheet Music (2026-12)*):

- **Bar-length check.** Every bar must add up to its time signature. It found almost every bug while this was written.
- **Unmarked triplets.** Editors hide the "3". Beamed groups of three equal notes that overfill a bar are triplets.
- **Clef lines.** A C clef can be alto or tenor: the clef's line comes from its position.
- **Courtesy signatures** after a bar's last note belong to the next line.
- **Glyph size.** A solo staff can be drawn smaller than the piano's; glyphs are filtered by size against the staff.
- **Page marks.** Text above the first staff and below the last one on page 1 (title, composer, editor, notes,
  copyright) becomes MusicXML `<credit>`s with their position and size, plus `<work-title>`, `<creator>` and
  `<rights>`. A span with a wide gap is split, since notation software often puts two marks in one span.

On the Koussevitzky Double Bass Concerto (Trapkus edition, 27 pages) it read all 381 bars in about a second; every bar
adds up except a real pickup and a real short bar. Audiveris 5.11 on the same PDF: 367 bars, 52% of notes matching.
