/**
 * Which fonts hold music, and how each names its glyphs. Everything downstream speaks SMuFL code points.
 *
 * - SMuFL fonts (MuseScore's MScore and Leland, Dorico's Bravura): the character is the SMuFL code point.
 * - Sonata-layout fonts (Finale's Maestro, Sibelius's Opus, Petrucci…): glyphs sit where Adobe's Sonata had them. The
 *   PDF reports them through MacRoman (a black notehead, byte 0xCF, reads as "œ"), so the character goes back to its
 *   byte, and the byte to SMuFL. The same "." is the augmentation dot and the staccato.
 * - LilyPond's Emmentaler has no usable characters; its glyphs are known by the names in the embedded font, which
 *   pdf.js doesn't hand out reliably, so it isn't read yet (tools/pdf-reader-prototype reads it in Python).
 */

export type MusicFont = 'smufl' | 'sonata' | 'lily'

const SMUFL_FONTS = ['MScore', 'Leland', 'Bravura', 'Petaluma', 'Finale Maestro', 'Finale Broadway', 'Finale Jazz']
const SONATA_FONTS = ['Maestro', 'Opus', 'Petrucci', 'Jazz', 'Engraver Font', 'Broadway Copyist']

/** The font's name without the subset tag ("QZAAAA+Leland" → "Leland"). */
export const baseFontName = (name: string) => name.slice(name.indexOf('+') + 1)

export function musicFont(name: string): MusicFont | null {
  if (SMUFL_FONTS.some((p) => name.startsWith(p))) return 'smufl'
  if (SONATA_FONTS.some((p) => name.startsWith(p)) && !name.includes('Text')) return 'sonata'
  if (name.includes('Emmentaler')) return 'lily'
  return null
}

/** Sonata byte → SMuFL code point. */
const SONATA: Record<number, number> = {
  0xcf: 0xe0a4, 0xfa: 0xe0a3, 0x77: 0xe0a2, 0x26: 0xe050, 0x3f: 0xe062, 0x42: 0xe05c,
  0x23: 0xe262, 0x62: 0xe260, 0x6e: 0xe261, 0xdc: 0xe263, 0xba: 0xe264,
  0xb7: 0xe4e3, 0xee: 0xe4e4, 0xce: 0xe4e5, 0xe4: 0xe4e6, 0xc5: 0xe4e7, 0xa8: 0xe4e8,
  0x6a: 0xe240, 0x4a: 0xe241, 0x72: 0xe242, 0x52: 0xe243, 0x2e: 0xe1e7, 0x63: 0xe08a, 0x43: 0xe08b,
}
for (let i = 0; i < 10; i++) SONATA[0x30 + i] = 0xe080 + i

// MacRoman's upper half, 0x80–0xFF
const MAC_ROMAN_HIGH =
  'ÄÅÇÉÑÖÜáàâäãåçéèêëíìîïñóòôöõúùûü†°¢£§•¶ß®©™´¨≠ÆØ∞±≤≥¥µ∂∑∏π∫ªºΩæø¿¡¬√ƒ≈∆«»… ÀÃÕŒœ–—“”‘’÷◊ÿŸ⁄€‹›ﬁﬂ‡·‚„‰ÂÊÁËÈÍÎÏÌÓÔÒÚÛÙıˆ˜¯˘˙˚¸˝˛ˇ'
const MAC_ROMAN = new Map<number, number>()
for (let i = 0; i < 128; i++) MAC_ROMAN.set(i, i)
;[...MAC_ROMAN_HIGH].forEach((c, i) => MAC_ROMAN.set(c.codePointAt(0)!, 0x80 + i))

/** The SMuFL code point of a character in a music font, or null if it isn't one the reader uses. */
export function smuflOf(kind: MusicFont, char: string): number | null {
  const cp = char.codePointAt(0)
  if (cp === undefined) return null
  if (kind === 'smufl') return cp
  if (kind === 'sonata') {
    const byte = MAC_ROMAN.get(cp)
    return byte === undefined ? null : (SONATA[byte] ?? null)
  }
  return null
}
