/**
 * Line breaks Segno keeps from a MusicXML file: only where the bar numbers start again, which is where a new study,
 * movement or piece begins (a book of studies in one file, or the movements of a quartet). Every other encoded system
 * or page break is the layout of whoever made the file, for their page size, so Verovio lays those bars out itself.
 *
 * Verovio runs with `breaks: 'smart'` and `breaksSmartSb: 0`: it honours each system break left here, and breaks lines
 * on its own everywhere else.
 */
export function sectionBreaksOnly(musicxml: string): string {
  return musicxml.replace(/<part\b[^>]*>[\s\S]*?<\/part>/g, (part) => {
    let previous: number | null = null
    return part.replace(/<measure\b[^>]*>[\s\S]*?<\/measure>/g, (measure) => {
      const n = Number(/\bnumber="(-?\d+)/.exec(measure)?.[1] ?? NaN)
      const restart = previous !== null && Number.isFinite(n) && n <= previous
      if (Number.isFinite(n)) previous = n
      return measure.replace(/<print\b[^>]*>/g, (print) =>
        restart
          ? print.replace(/\snew-page="yes"/, ' new-system="yes"')
          : print.replace(/\snew-(?:system|page)="yes"/g, ''),
      )
    })
  })
}
