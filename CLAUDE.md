# Segno

Music software for players (strings, winds, brass, voice): a library of your parts, a music stand that reads them,
and a practice partner that listens. It turns PDFs into real music (MusicXML) and draws it with its own WebGL renderer.

## Shipping: move fast

At this stage nobody but David uses the live app (segno.band), and David often checks it from another computer where
local dev servers can't be seen. So **ship every change as soon as it works**, without asking: commit everything
outstanding in the checkout (all files, including other sessions' work — this repo commits it all together), push to
`main`, and deploy with `pnpm run deploy` (plain `pnpm deploy` is pnpm's own workspace command) (wrangler builds, typechecks and uploads). Then say it's live. Don't hold changes
back for review; if something breaks, fix it forward in the next ship. (This overrides the usual "only commit your own
files" and "ask before committing" rules, for this repo only.)

Commands: `pnpm dev` (port 5240) · `pnpm typecheck` · `pnpm build` · `pnpm practice:suite` · `pnpm practice:check` ·
`pnpm practice:listen` · `pnpm tuner:check` · `pnpm pdf:check` · `pnpm remote:check` · `pnpm marks:check`. Run `typecheck` before finishing any change, and `practice:suite` after any change under
`src/practice/`: it must pass, and when a change makes things better, `practice:suite --update` keeps the gains.
- `practice:suite [filter] [--update]` — practice:check on 23 cases (passages clean and rough, two tempos, skips
  (some next to the same note again), wrong double stops, and a metronome clicking), in parallel, against `tools/practice-baseline.json`.
- `practice:count <folder of .musicxml>  [--old]` — scores played from a count-in with the right rhythm and unsure notes
  (off pitch, cracked, airy, slower, beats lost), and how many land in the right place live and in the review; `--old`
  follows by pitch, `SEEDS=11,12` picks others, `KIND=late` runs only some kinds. Run it after any change to
  `count-follower.ts`, with `practice:entry`: how a take begins (in late, a stray sound first, an airy first note), note by note.
- `practice:end <folder of .musicxml>  [--each]` — when a take that ends by itself ends: the last bars of each section,
  played slower than the count, muted, airy, the last note breaking. No take may end before its last note has. Run it after
  any change to `take-end.ts`, `count-follower.ts` or `segmenter.ts`.
- `practice:place <folder of .musicxml>` — where the box is against where the player is, for playing that is off pitch,
  cracked, muted, skips, repeats, goes back and pauses, from a count-in and by pitch. `SHOW=follower` judges the followers'
  own guess (what the stand showed before `place.ts`; it fails). About a minute on 24 cores. Run it after any change to
  `place.ts`, the followers or `segmenter.ts`.
- `practice:air <folder of .musicxml>` — bars of air (below), blown silently, hard, with the lips catching, rushed and
  dragged, then played with soft attacks or softly: the box waits, and is right from the first notes back. It needs scores
  that have them; `SEEDS=` picks others. Run it after any change to `air.ts`, the followers, `place.ts` or `segmenter.ts`.
- `practice:check [fromBar toBar jumpAfter jumpTo [seed [secondsPerQuarter]]]` — a synthetic take with planted
  mistakes, held against what was put in. `ROUGH=all` (or `ROUGH=echo,detune,…`) makes it sound more like real playing
  (see `Roughness` in `synth.ts`); `LEAVE=567,601` also leaves out those events, `WRONG=571,590` plays them wrong;
  `WRITE=take.wav` saves the audio; `CLICK=0.5` mixes in the metronome's click on every quarter, half as loud as the
  playing (`CLICK=1` as loud; `CLICKBLIND=1` doesn't tell the session about it). To see why: `MISSES=1` (notes not heard near their onsets, with their frames),
  `EXTRAS=1` (heard notes nothing was played for), `HEARD=1.2-1.9` (notes and frames in that stretch, seconds),
  `TRACE=26-28` (each event in those bars, when it was played and what the review paired with it), `WRONGMOVES=1`
  (each place the follower got wrong), `FLUXSTATS=1`. Zsh doesn't split `$args` in a loop: use `${=args}`.
- `pdf:check score.pdf ["Contrabass,Cb." | "*"] [first last]` — reads a notation-software PDF with `src/pdf` and
  prints every bar exactly as the Python prototype does, so the two can be diffed (`OUT=x.musicxml` writes the
  MusicXML). After any change under `src/pdf/`, run it on `tools/pdf-reader-prototype/samples/` and check the bar
  counts in that folder's README still hold.
- `tuner:check` — synthetic tones a known number of cents off, through `src/tuner`; run it after any change there or in
  `yin.ts` or `pitch-tracker.ts`.
- `marks:check` — boxed and circled marks (rehearsal letters, words in a box) reach the scene as outlines, not solid
  shapes, in a whole piece and a bar range. Run it after any change to `scene.ts`.
- `line:check` — the pitch line on held notes that drift, waver, crack and break, open and muted: the note keeps its name
  and the line goes the way the player went. Run it with `tuner:check` after any change under `src/tuner/`.
- `practice:listen <recording> [fromBar toBar]` — a real recording (WAV, or a phone's m4a via afconvert/ffmpeg)
  through the same pipeline; reports what it heard, where it followed, and the review. No answer key.

In dev, `window.segno` exposes `{ camera, scene, renderer, timeline, listener, demo }` for poking at the view from the
console; `segno.demo(fromBar, toBar, jumpAfter, jumpTo)` plays a synthetic take of the piece on the stand (by default
its first 20 bars; in the sample, bars 18–40 with a jump from 30 back to 26).

## How it runs

Like Golem Docs: free and local. Files sync across devices through the user's own storage (Google Drive and similar)
or an optional file-sharing server. **No ai backend and no recognition server.** Everything that reads music runs on
the device. The one piece of server code is the remote-control relay (`worker/index.ts`, below): it passes a coach's
commands to the stand and stores nothing. Scans of old music are converted to MusicXML by the user's own ai (planned: skills for that), then
imported.

## Pipeline

```
PDF from notation software ──(glyph reader, src/pdf)──────────┐
MusicXML file ────────────────────────────────────────────────┼─→ Verovio (layout) → scene → WebGL renderer
Scan → user's own ai → MusicXML ──────────────────────────────┘
```

- `src/library/` — the scores the user opens. `score-file.ts` reads a dropped or chosen file (.musicxml, .xml, or
  compressed .mxl through `zip.ts`, or a PDF from notation software through `src/pdf`, loaded only then; other
  notation-program files get a message saying what to export), its title,
  composer and parts, and `onePart` cuts a score down to the part being read (the name moves to the page head, as on a
  printed part). `library.ts` keeps every score opened in IndexedDB with the part chosen, and reopens the last one; the
  sample is always there. The Library button top left opens the list; the part picker beside it shows for a score with
  more than one part. The panel's **Public library** tab (`public-view.ts`, `public-library.ts`) searches the public
  domain catalogue at library.segno.band (built from `../segno-library`) on the device. **Open** puts a version on the
  stand without saving it (a `preview` piece, held in memory; the top bar then offers "Add to My library"); **Add**
  adds it as an ordinary piece with its `origin` and the credit its licence asks for, written into the MusicXML
  (`<rights>` and the rights line at the foot of the page). `localStorage['segno.libraryUrl']` points one browser at a local copy
  (`pnpm dev` in segno-library serves it on port 5250).
  A piece read from a PDF keeps the PDF (`originals.ts`, its own IndexedDB database) with where each bar came from
  and what didn't add up in it. The stand tints those bars (matched by MusicXML bar number, which Verovio puts on each
  bar as `data-n`), counts them in the status line, and a tap on one shows it cut from the PDF
  (`src/view/original-bar.ts`).
- `src/pdf/` — the glyph reader: a PDF exported from notation software → MusicXML, exactly, with no recognition
  model, ported from `tools/pdf-reader-prototype/vecread.py` (keep the two in step; its README says what it handles).
  `page.ts` runs pdf.js's operator list through a small graphics state into glyphs, painted paths and text runs, in
  PyMuPDF's coordinates (points, y down); `fonts.ts` names music glyphs as SMuFL (SMuFL fonts as they are; Finale's
  and Sibelius's Sonata-layout fonts through MacRoman); `staves.ts` finds staves, bars, stems, beams and ties;
  `read.ts` reads the bars; `musicxml.ts` writes them, with page 1's text as positioned credits. `index.ts` decides
  the parts: a PDF whose staves aren't joined into systems is one part; a score's parts are the staff names on page 1,
  found later by their abbreviations. LilyPond PDFs aren't read yet (pdf.js gives Emmentaler's glyph names shifted
  by one); scans get an error.
- `src/layout/verovio.ts` — MusicXML → laid-out SVG pages with Verovio (WebAssembly). The SVG is only an interchange
  format; it never goes in the DOM. Verovio itself runs in a worker (`verovio-worker.ts`: load, render, timeline), so
  the stand stays live during a layout, and it posts each page as it is drawn: the first spread goes on the stand at
  once (`SceneBuilder`, `show` in main.ts), the rest follow, and the timeline comes last (Listen waits for it); steps that need the DOM (page text, the room kept for it) stay on the main
  thread. One layout runs at a time, and a newer request replaces one still waiting (`engrave` resolves it to null).
  Line breaks: Verovio breaks lines itself, except that a file's encoded system break is kept where the bar numbers
  start again, at a new study or movement (`section-breaks.ts`); other encoded breaks are the maker's layout and go.
  Each section is then its own MEI mdiv (`sections.ts`), so its last line isn't stretched to the margin.
- `src/layout/paper.ts` — A4 or Letter: the user's setting (Paper size in the Settings panel top right, kept in localStorage), else the
  scanned page's size (the MusicXML `<defaults>`), else the user's region.
- `src/layout/bar-numbers.ts` — which bars show their number (Bar numbers in Settings, kept in localStorage): the start
  of each line by default, or also every 5th or 10th bar, or every bar. Verovio numbers every bar; `SceneBuilder` drops
  the rest.
- `src/layout/credits.ts` — page text: the MusicXML `<credit>`s (title, composer, editor, copyright) placed where the
  source page had them, scaled to the page, and page numbers (outer bottom corner, from page 2). A file with no
  positioned credits (most exports) gets a plain head from its titles and creators. Verovio only keeps
  the room, through an empty figure of that height in its page head and foot.
- `src/layout/scene.ts` — SVG → `Scene`: glyph outlines (shared, by SMuFL code point) and their instances, world-space
  fills (beams, ties), lines, dots, text, and each bar's staff rectangle (`measures`). World units are Verovio's
  (180 per staff space).
- `src/ui/select.ts` — `<segno-select>`, Segno's own drop-down (button + listbox popover, full keyboard and
  type-ahead), used instead of `<select>` everywhere so it looks and works the same in every browser and on phones.
  Use it for any new picker; options from code go through `setOptions`, and `change` fires only when the user picks.
- `src/ui/dialog.ts` — the dialog Practice, the coach card, the review, the metronome and the tuner share (`makeDialog`): a bar
  with a pin and an ×, over a body that scrolls. Pinned, it stands in `#dock` and takes room: `src/view/dock-place.ts` puts
  the dock where the music keeps its size (one or two columns beside the pages, on blank paper under the last line, or
  above) and the camera fits the pages in the rest. Dragged by its bar or unpinned, it floats and takes none. It opens
  where it was left in this browser (`segno.dialogs`), pinned the first time, and all can be open at once. Use it for
  any new panel that is open while playing, with a shallow layout for a dock that isn't `side` and a `.tight` one with
  its main controls first.
- `src/geometry/` — `matrix.ts` (2D affine, SVG order), `path.ts` (SVG path → flattened contours, all commands).
- `src/render/renderer.ts` — WebGL2. Glyphs and fills: stencil-then-cover nonzero fills from outlines, instanced per
  glyph, so they stay sharp at any zoom (no atlas). Lines: instanced quads with a one-device-pixel minimum width.
  Text: a 2D canvas over the GL canvas, same camera. Colors live in `THEME`.
- `src/view/camera.ts` — reads like a music stand: pages sit side by side and the view fits one page, or a two-page
  spread on a wide screen. Turns move one page (arrows, Page Up/Down, Space, edge tap, swipe, scroll). Pinch or
  ctrl/⌘ + wheel zooms about the pointer and pans freely; the Fit page button (or Escape) fits the spread again.
- `src/practice/` — the practice partner, DOM-free except `capture.ts`, `listener.ts` and `capture-worklet.ts`:
  - `score.ts` — the timeline: Verovio's timemap as `ScoreEvent`s (onsets in page order, repeats not played out, ties folded in, double stops
    as one event, bar numbers). A bar whose notes all have x heads is a bar of air (blown, not played: the Flex in the
    *Comeback Warm-up*): it has no events, and the next event carries it (`ScoreEvent.air`). A score that is all x is played.
  - `air.ts` — the wait through bars of air: hiss, valves and faint notes there are held back from the followers, and
    handed over after all if one swells to a real note or a few in a row turn out to be the music after the air. The
    followers let the air take as long as it takes. The stand shows it as a pale box over the bars of air.
  - `capture-worklet.ts` → `capture.ts` (shared with the tuner) → `listener.ts` — mic (echo cancellation, noise suppression, auto gain all off) or any
    AudioNode, downsampled to ~24 kHz → `session.ts`, which runs `pitch-tracker.ts` (YIN, `yin.ts`, ported from
    music-companion) → `segmenter.ts` (frames → played notes) → `follower.ts` (live position, passes) and, on Stop,
    `review.ts` (per-pass alignment → not heard, a different note, intonation, rhythm).
  - `place.ts` — what the stand *shows* of the place, apart from the followers (which the review and `take-end.ts` go
    by): it weighs every place the player could be (a forward pass over next / skipped / repeated / a few back / a jump)
    and is `sure`, `unsure` (the box stays, paler), `lost` (no box; the bar and status line say so) or `waiting`. Far
    moves need two clear notes in a row. Green "may be misread" tints are hidden during a take, so the only box is the place.
  - `count-follower.ts` — the follower for a take with a count-in (the guide's, a coach's, or Listen's when it is
    set to count in): it goes by the beat and the rhythm, not pitch, and takes the player at their word about the notes, so cracks, air and poor intonation don't lose
    them; it never jumps back. The review then uses its places, and says "played X" only when a note is clearly another,
    the take's own tuning allowed for. Listen without a count-in follows by pitch (`follower.ts`), from anywhere.
  - `take-end.ts` — when a take that ends by itself (the guide's, a coach's) is over: the last note reached, its written
    length gone by at the player's tempo, and quiet.
  - `chroma.ts` — each frame's energy per note name. Where YIN isn't sure (two notes a little out of tune with each
    other), the segmenter names the frame from its two strongest note names; the follower and the review compare a
    note's chromagram with what each event should sound like, which tells double stops over a pedal apart. It also
    gives each frame's spectral flux (new energy across the spectrum): the segmenter splits a note at a flux onset
    when the pitch holds after it, which catches a quick re-bow on the same note that the level hardly dips for, and
    starts each note at the onset just before it (YIN hears a note some 40 ms late), so the timing the follower and
    the review lean on is even.
  - Pitches compare as pitch classes (a bass reads an octave down); a double stop also matches the fundamental its two
    notes share, which is what YIN hears.
  - `synth.ts` — a synthetic bass take with planted mistakes, for `tools/practice-check.ts` (Node, via
    `tools/ts-hook.mjs`) and the dev-only Demo take button.
- `src/metronome/` — the metronome (Metronome button): a click on every beat, the bar's first brighter, tempo by −/+,
  slider or tap. It follows the notation bar by bar (`bar-map.ts`, from the part's MusicXML, bars counted as the
  timeline counts them, a multi-bar rest as one bar as Verovio makes it): each bar's time signature (6/8 in dotted
  beats), a pickup's beats as the last of its bar (counted in up to its first), and tempo marks as a share of the
  player's tempo (each piece keeps its own; no rit.). It starts at the first bar of the page on the stand,
  and clicks on past the last bar (a repeat, a player behind) until stopped. Listen can
  count in a bar first, and clicks on with it if asked (a coach always does, unless Listen is set to count in only; in
  the guide the card's Metronome switch decides, off by default; off, it keeps the beat unheard (`quiet`), so it comes
  back in time); while it follows, the metronome moves to where the player went
  (`moveTo`) when that is more than 1½ beats off. The click is band-passed
  noise, so it has no pitch; the metronome and the listener share one AudioContext (`sharedAudio`), and the listener
  tells the segmenter when each click reaches the mic (`Segmenter.click`), which then takes no onset, re-attack,
  chroma-only note, wild pitch reading, silence or unclear sound from it. In dev, `segno.metronome`.
- `src/tuner/` — the tuner (Tuner button): the note being played, named as the chosen instrument reads it, and how many
  cents flat or sharp. `tuner.ts` (DOM-free) steadies the practice partner's pitch tracker, and reads notes above
  ~600 Hz again at the full input rate; `instruments.ts` has each instrument's transposition (written minus sounding
  semitones); `tuner-view.ts` is the panel, with the pitch line (`pitch-line.ts`: the last 8 seconds, above the middle when sharp, below when flat). For anyone but string players a held note keeps its name as it drifts (`Tuner.holds`), up to 90 cents: a C gone 70 sharp isn't a C♯ 30 flat (set to the part on the stand until the player picks an instrument). It and Listen can both run: `capture.ts` opens the microphone once and shares it. In dev, `segno.tuner.open((ctx) => node)` tunes any AudioNode.
- `src/guide/` — guided practice. `programme.ts` (DOM-free): a programme's blocks and steps for a given day (week,
  practice day, what's been played); the first is the trumpet comeback from David's vault note "Trumpet Comeback -
  Daily Routine and Leveled Pieces". Steps point at a public-library version id (`v-…`) or words from a My library
  title (the personal *Comeback Warm-up*), with a section or bars. `guide.ts`: the Practice button's panel (today's
  blocks, the lip check-in, a fortnight strip, Export log) and the step runner on the coach card (`coach.ts`;
  × closes it and stops the block): open the step at the tempo printed on the music (the programme's only where none is), listen, the review in a line (the
  Review panel stays closed; the card's Show review opens it), Next / Again / Slower / I'm tired, a rest timer as long
  as the sound lasted, counted from the last note (`playedUntil`), so time on the review is rest too. `log.ts`: the practice log in IndexedDB (`segno-practice`), one record per take or step (every
  take is logged, with who ran it: guide, remote, own). `stand.ts`: the `Stand` interface main.ts implements for the
  guide and remote control (open a target, tempo, listen with a take that ends by itself after the last note, the next
  take). Feedback describes, never grades.
- `src/library/excerpt.ts` — one section (counted where bar numbers restart) or some bars of a score, as MusicXML with
  the attributes in force carried in; the stand shows a "No. 7 · Show all" chip while one is on.
- `src/remote/` and `worker/` — remote control. Settings → Remote control opens a WebSocket from the page to
  `/remote/ws/<secret>` (160-bit secret made on the device, in localStorage; New link replaces it). A coach (Claude
  Code: `claude mcp add --scope user --transport http segno https://segno.band/mcp/<secret>`) calls `/mcp/<secret>`:
  MCP over streamable HTTP, JSON answers only. `worker/index.ts` is the Worker: a Durable Object per secret (`Room`)
  joins the two and stores nothing. A score too long to type into `add_score` goes as a file: `upload_score` gives a
  one-time address on this site (`/remote/upload/…`, `worker/uploads.ts`: one file, ten minutes, gone when the stand
  reconnects; kept on the stand's socket), and the relay passes the file on as an ordinary `add_score`. After any change
  to the relay run `pnpm remote:check`. The tools are listed once in `src/remote/tools.ts` (DOM-free, imported by both);
  `remote.ts` carries them out on the page. The microphone only starts after a tap on the coach card. In dev,
  `pnpm relay` runs the Worker on 8787 (`wrangler dev`, serving `dist/`, so build once) and Vite proxies `/mcp` and
  `/remote` to it; `localStorage['segno.demoListen'] = '1'` makes the guide and remote listen to the synthetic take.
  After changing wrangler.jsonc, run `pnpm exec wrangler types worker/worker-configuration.d.ts`.
- `tools/pdf-reader-prototype/` — the Python glyph reader that proved the approach and the reference for `src/pdf`;
  `samples/` holds public-domain test parts (MuseScore 4, Finale).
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
