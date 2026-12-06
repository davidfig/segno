# Segno

Music software for players: your parts, a music stand that reads them, and a practice partner that listens. Free,
local-first, no account.

Early work. Today it engraves a MusicXML part with Verovio and draws it with a WebGL2 renderer you can pan and zoom
without losing sharpness.

```bash
pnpm install
pnpm dev        # http://localhost:5240/
```

## Credits

- [Verovio](https://www.verovio.org/) (LGPL-3.0) lays out the music.
- [Bravura](https://github.com/steinbergmedia/bravura) (SIL OFL 1.1), via Verovio, is the music font.
- Sample: Serge Koussevitzky, Concerto for Double Bass, Op. 3, edited by Isaac Trapkus
  ([IMSLP](https://imslp.org/), CC BY 4.0). The bass part was read from the PDF by `tools/pdf-reader-prototype`.

## License

[AGPL-3.0](LICENSE).
