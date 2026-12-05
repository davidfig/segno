import sys, difflib, warnings
warnings.filterwarnings("ignore")
from music21 import converter

def notes(path, part_index=0):
    s = converter.parse(path)
    p = s.parts[part_index]
    seq, bad, nbars = [], 0, 0
    for m in p.getElementsByClass("Measure"):
        nbars += 1
        ts = m.timeSignature or m.getContextByClass("TimeSignature")
        if ts and abs(m.duration.quarterLength - ts.barDuration.quarterLength) > 1e-6 and m.duration.quarterLength:
            bad += 1
        for n in m.recurse().notes:
            if n.isChord:
                n = n.notes[-1]
            seq.append((n.pitch.nameWithOctave.replace("-", "b"), round(float(n.quarterLength), 3)))
    return seq, nbars, bad, [p.partName for p in s.parts]

ref, rb, rbad, _ = notes("cb.musicxml")
aud = []; ab = abad = 0
for mv in (1, 2, 3):
    s, b, bad, names = notes(f"aud/kouss.mvt{mv}.mxl")
    print("mvt", mv, "parts", names, "bars", b, "bars not adding up", bad)
    aud += s; ab += b; abad += bad
print("glyphs: bars", rb, "notes", len(ref), "bars not adding up", rbad)
print("audiveris: bars", ab, "notes", len(aud), "bars not adding up", abad)
for label, key in (("pitch", lambda x: x[0]), ("pitch+rhythm", lambda x: x)):
    sm = difflib.SequenceMatcher(None, [key(x) for x in ref], [key(x) for x in aud], autojunk=False)
    same = sum(b.size for b in sm.get_matching_blocks())
    print(f"{label}: {same}/{len(ref)} glyph-read notes matched in order ({100*same/len(ref):.1f}%)")
