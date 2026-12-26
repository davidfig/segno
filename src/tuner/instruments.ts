/**
 * The instruments the tuner can be set to. A transposing instrument reads a different note from the one that sounds:
 * a B♭ trumpet's written C sounds a B♭, two semitones lower. `semitones` is written minus sounding, octaves included,
 * so the tuner names notes as the player reads them.
 */
export interface Instrument {
  id: string
  name: string
  semitones: number
  /** Open strings, low to high, as sounding MIDI numbers: the notes a string player tunes to. */
  strings?: number[]
}

const concert = (id: string, name: string, semitones = 0): Instrument => ({ id, name, semitones })

export const INSTRUMENTS: Instrument[] = [
  concert('concert', 'Concert pitch'),
  // brass
  { id: 'trumpet-bb', name: 'Trumpet in B♭', semitones: 2 },
  concert('trumpet-c', 'Trumpet in C'),
  { id: 'trumpet-d', name: 'Trumpet in D', semitones: -2 },
  { id: 'trumpet-eb', name: 'Trumpet in E♭', semitones: -3 },
  { id: 'piccolo-trumpet-bb', name: 'Piccolo trumpet in B♭', semitones: -10 },
  { id: 'piccolo-trumpet-a', name: 'Piccolo trumpet in A', semitones: -9 },
  { id: 'cornet', name: 'Cornet in B♭', semitones: 2 },
  { id: 'flugelhorn', name: 'Flugelhorn', semitones: 2 },
  { id: 'horn', name: 'Horn in F', semitones: 7 },
  concert('trombone', 'Trombone'),
  concert('euphonium', 'Euphonium (bass clef)'),
  { id: 'euphonium-treble', name: 'Euphonium (treble clef)', semitones: 14 },
  concert('tuba', 'Tuba'),
  // woodwind
  concert('piccolo', 'Piccolo', -12),
  concert('flute', 'Flute'),
  { id: 'alto-flute', name: 'Alto flute', semitones: 5 },
  concert('recorder', 'Recorder (descant)', -12),
  concert('recorder-alto', 'Recorder (treble)'),
  concert('oboe', 'Oboe'),
  { id: 'english-horn', name: 'English horn', semitones: 7 },
  { id: 'clarinet-bb', name: 'Clarinet in B♭', semitones: 2 },
  { id: 'clarinet-a', name: 'Clarinet in A', semitones: 3 },
  { id: 'clarinet-eb', name: 'Clarinet in E♭', semitones: -3 },
  { id: 'bass-clarinet', name: 'Bass clarinet', semitones: 14 },
  { id: 'soprano-sax', name: 'Soprano saxophone', semitones: 2 },
  { id: 'alto-sax', name: 'Alto saxophone', semitones: 9 },
  { id: 'tenor-sax', name: 'Tenor saxophone', semitones: 14 },
  { id: 'baritone-sax', name: 'Baritone saxophone', semitones: 21 },
  concert('bassoon', 'Bassoon'),
  concert('contrabassoon', 'Contrabassoon', 12),
  // strings, voice
  { ...concert('violin', 'Violin'), strings: [55, 62, 69, 76] },
  { ...concert('viola', 'Viola'), strings: [48, 55, 62, 69] },
  { ...concert('cello', 'Cello'), strings: [36, 43, 50, 57] },
  { ...concert('double-bass', 'Double bass', 12), strings: [28, 33, 38, 43] },
  // tuned a tone up and read as if it weren't: the open F♯ string is read as an E
  { id: 'double-bass-solo', name: 'Double bass (solo tuning)', semitones: 10, strings: [30, 35, 40, 45] },
  { ...concert('guitar', 'Guitar', 12), strings: [40, 45, 50, 55, 59, 64] },
  concert('voice', 'Voice'),
]

export const instrumentById = (id: string | null) => INSTRUMENTS.find((i) => i.id === id) ?? INSTRUMENTS[0]

/** The instrument a part is for: of those that read `semitones` from what sounds, the one its name says, else the first. */
export function instrumentFor(semitones: number, partName: string): Instrument {
  const same = INSTRUMENTS.filter((i) => i.semitones === semitones)
  const name = partName.toLowerCase()
  const named = semitones ? same.find((i) => name.includes(i.name.toLowerCase().split(' ')[0])) : undefined
  return named ?? same[0] ?? INSTRUMENTS[0]
}

const NAMES = ['C', 'C♯', 'D', 'E♭', 'E', 'F', 'F♯', 'G', 'A♭', 'A', 'B♭', 'B']
const OTHER_NAMES: Record<number, string> = { 1: 'D♭', 3: 'D♯', 6: 'G♭', 8: 'G♯', 10: 'A♯' }

export interface NoteName {
  name: string
  /** The black key's other spelling. */
  other: string | null
  octave: number
}

/** A MIDI number's name; middle C (60) is C4. */
export function noteName(midi: number): NoteName {
  const pc = ((midi % 12) + 12) % 12
  return { name: NAMES[pc], other: OTHER_NAMES[pc] ?? null, octave: Math.floor(midi / 12) - 1 }
}
