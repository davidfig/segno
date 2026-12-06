# PDF glyph reader (Python prototype)

Reads one part straight out of a PDF exported from notation software: noteheads, rests, clefs, accidentals, flags,
dots and time signatures are music-font glyphs at exact positions, and staff lines, stems and beams are vector paths.
No image recognition. This is the reference for the TypeScript port in `src/pdf/` (on pdf.js), which reads the
samples and the concerto bar for bar the same; `pnpm pdf:check` prints its reading in this script's format, to diff.
Change both together.

```bash
uv run --with pymupdf --with fonttools python -I vecread.py score.pdf "Contrabass,Cb." out.musicxml
uv run --with pymupdf --with fonttools python -I vecread.py samples/clair-de-lune-violin-3-musescore4.pdf "*" out.musicxml
uv run --with verovio --with pymupdf python -I render.py out.musicxml 1-19 preview   # re-engrave to check
uv run --with music21 python -I compare.py                                           # compare against Audiveris
```

The label picks the part's staff in a score by its name at the left; `*` reads every staff (a part, one staff per
system). Needs Python 3.12 or later.

**Three ways a font names its glyphs** (`music_font`):

- **SMuFL** (MuseScore 2–4's MScore and Leland, Dorico's Bravura): the character is the SMuFL code point.
- **Sonata layout** (Finale's Maestro, Sibelius's Opus, Petrucci): glyphs sit where Adobe's Sonata had them, and the
  PDF reports them through MacRoman (a black notehead, byte 0xCF, reads as "œ"). `SONATA` maps byte → SMuFL. The same
  "." is the augmentation dot and the staccato.
- **Glyph names** (LilyPond's Emmentaler): the text layer is junk, but the embedded CFF font names each glyph
  (`noteheads.s2`, `clefs.F`); `EMMENTALER` maps them.

**Staff lines** are drawn one 5-line path per bar (MuseScore 2/3) or one stroke per line (everything else).
`staves_on` takes five equally spaced rows that overlap along one stretch (ledger lines at staff spacing don't), and
bars from the barlines: vertical lines (LilyPond: thin rectangles) from the top line to the bottom one.

**Multi-bar rests** are an empty bar with a count above the staff, in the time-signature digits: they become that
many whole-bar rests, the first carrying MusicXML's `<multiple-rest>` so it's drawn as one H-bar again. A bar that
holds only a clef, key or time (before a start-repeat barline, or a courtesy at the end of a line) isn't a bar: its
signatures go to the next one.

**Tuplets** are marked by a digit in an italic text font (or SMuFL's tuplet digits) just above or below the staff,
centred on as many notes and rests as it says: a duplet in 9/8, Finale's printed triplets. Each counts as the usual
value (2 in 3, 3 in 2, 4 in 3, 5 in 4…), or the other common one when that's what makes the bar add up. Beamed groups
of three that overfill a bar with no number are still read as unmarked triplets.

**Dots:** a rest's dot sits beside it at its height. A dot over a notehead is a staccato (the same glyph in Sonata
fonts), and a stacked pair in the middle two spaces at a barline is a repeat sign. A second's two heads sit side by
side; they're one chord when they're the same length.

**Bar numbers** follow the print: a pickup is bar 0, and a bar split in two by a repeat sign is one bar (its second
half is `implicit`).
Tested 2026-12-06 (bars that add up, from the bar-length check), the first four again after tuplets:

| File | Program | Bars | Add up |
|---|---|---|---|
| Koussevitzky concerto, bass part in the piano score | MuseScore 3 | 381 | 379 (a real pickup, a real short bar) |
| `samples/boccherini-quintet-violin-1-finale2011.pdf` | Finale 2011 | 170 | 170 |
| `samples/clair-de-lune-violin-3-musescore4.pdf` | MuseScore 4.7 | 72 | 72 |
| Second Childhood (piano, both staves) | MuseScore 4.0 | 128 | 110 |
| Nazareth, Odeon (guitar) | Sibelius 7 | 129 | 12: two voices on one staff |
| Bach cello suite 2 (Mutopia) | LilyPond 2.18 | 256 | 127: beams don't find LilyPond's stems yet |

Not handled yet: two voices on one staff, parenthesised noteheads, tuplets in Sonata fonts' own digits, and tuplet
numbers in an upright font.

The samples are public domain (Wikimedia Commons): Debussy's *Clair de Lune* arranged by Hubert Mouton for the
WikiOrchestra, and Boccherini's String Quintet G.339, Violin I, transcribed by Jennifer Ann Parker.

What it handles, and why:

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
