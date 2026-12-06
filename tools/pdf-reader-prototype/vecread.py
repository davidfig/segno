"""Read notes for one part straight from a PDF exported from notation software.

Staff lines, beams and stems are vector paths; clefs, noteheads, rests, accidentals, flags, dots and time signatures
are glyphs in a music font, named one of three ways (`music_font`): SMuFL code points (MuseScore, Dorico), the old
Sonata layout (Finale, Sibelius), or the glyph names in LilyPond's embedded font.
Usage: python vecread.py score.pdf "Contrabass,Cb." out.musicxml [first_page last_page]
       (the label "*" reads every staff, for a part with one staff per system)
"""
import math, re, sys, statistics
from fractions import Fraction as F
import pymupdf

pdf, labels, out = sys.argv[1], sys.argv[2].split(","), sys.argv[3]
page_range = (int(sys.argv[4]), int(sys.argv[5])) if len(sys.argv) > 5 else None

# SMuFL code points
NOTEHEAD = {0xE0A2: F(1), 0xE0A3: F(1, 2), 0xE0A4: F(1, 4)}   # base value before beams/flags
REST = {0xE4E3: "measure", 0xE4E4: F(1, 2), 0xE4E5: F(1, 4), 0xE4E6: F(1, 8),
        0xE4E7: F(1, 16), 0xE4E8: F(1, 32)}
CLEF = {0xE050: "G", 0xE07A: "G", 0xE062: "F", 0xE07C: "F", 0xE05C: "C", 0xE07B: "C"}
ACC = {0xE260: -1, 0xE261: 0, 0xE262: 1, 0xE263: 2, 0xE264: -2}
FLAG = {0xE240: 1, 0xE241: 1, 0xE242: 2, 0xE243: 2, 0xE244: 3, 0xE245: 3}
DOT = 0xE1E7
TIMEDIGIT = {0xE080 + i: i for i in range(10)}
COMMON, CUT = 0xE08A, 0xE08B
STEPS = "CDEFGAB"
# Sonata-layout fonts (Finale's Maestro, Sibelius's Opus, Petrucci…): the byte (the PDF reports it through MacRoman,
# so a black notehead 0xCF reads as "œ") → SMuFL. "." is both the augmentation dot and the staccato.
SONATA = {0xCF: 0xE0A4, 0xFA: 0xE0A3, 0x77: 0xE0A2, 0x26: 0xE050, 0x3F: 0xE062, 0x42: 0xE05C,
          0x23: 0xE262, 0x62: 0xE260, 0x6E: 0xE261, 0xDC: 0xE263, 0xBA: 0xE264,
          0xB7: 0xE4E3, 0xEE: 0xE4E4, 0xCE: 0xE4E5, 0xE4: 0xE4E6, 0xC5: 0xE4E7, 0xA8: 0xE4E8,
          0x6A: 0xE240, 0x4A: 0xE241, 0x72: 0xE242, 0x52: 0xE243, 0x2E: 0xE1E7, 0x63: 0xE08A, 0x43: 0xE08B,
          **{0x30 + i: 0xE080 + i for i in range(10)}}
# diatonic number (octave*7 + step) of the bottom staff line for each clef
REF = {"G": 4 * 7 + 4, "F": 3 * 7 + 3, "C": 4 * 7 + 0}  # the pitch each clef marks: G4, F3, C4


def bottom_of(clef):
    """Diatonic number of the bottom staff line for a clef like ('C', 4)."""
    sign, line = clef
    return REF[sign] - 2 * (line - 1)
SHARP_ORDER, FLAT_ORDER = "FCGDAEB", "BEADGCF"


SMUFL_FONTS = ("MScore", "Leland", "Bravura", "Petaluma", "Finale Maestro", "Finale Broadway", "Finale Jazz")
SONATA_FONTS = ("Maestro", "Opus", "Petrucci", "Jazz", "Engraver Font", "Broadway Copyist")


def music_font(name):
    """How a font names its music glyphs: 'smufl', 'sonata', 'lily' (by glyph name), or None for a text font."""
    if name.startswith(SMUFL_FONTS):
        return "smufl"
    if name.startswith(SONATA_FONTS) and "Text" not in name:
        return "sonata"
    if "Emmentaler" in name:
        return "lily"
    return None


def staves_on(page):
    """Staves from horizontal lines however they're drawn (MuseScore 2/3: one 5-line path per bar; the others: one
    stroke per line, per bar or per system): five equally spaced rows that overlap along one stretch, so ledger lines
    at staff spacing don't count. Bars come from the barlines: vertical lines (LilyPond: thin rectangles) that run
    from the top line to the bottom one, which stems don't."""
    segs = []   # (y, x0, x1)
    verts = []  # (x, y0, y1)
    for g in page.get_drawings():
        if g["type"] not in ("s", "fs"):
            continue
        for i in g["items"]:
            if i[0] != "l":
                continue
            a, b = i[1], i[2]
            if abs(a.y - b.y) < 0.05 and abs(a.x - b.x) > 5:
                segs.append((round(a.y, 1), min(a.x, b.x), max(a.x, b.x)))
            elif abs(a.x - b.x) < 0.05 and abs(a.y - b.y) > 5:
                verts.append((a.x, min(a.y, b.y), max(a.y, b.y)))
    for g in page.get_drawings():
        for i in g["items"]:
            if i[0] == "re" and i[1].width < 1.2 and i[1].height > 5:
                r = i[1]
                verts.append(((r.x0 + r.x1) / 2, r.y0, r.y1))

    def merged_row(y):
        out = []
        for a, b in sorted(rows[y]):
            if out and a <= out[-1][1] + 1.5:
                out[-1][1] = max(out[-1][1], b)
            else:
                out.append([a, b])
        return out

    rows = {}
    for y, x0, x1 in segs:
        rows.setdefault(y, []).append((x0, x1))
    ys = sorted(rows)
    out = []
    for i, y in enumerate(ys):
        for j in range(i + 1, len(ys)):
            sp = ys[j] - y
            if sp < 2 or sp > 15:
                continue
            five = [y]
            for k in range(1, 5):
                # step from the last line found: multiplying a spacing measured off rounded lines drifts
                want = five[-1] + (five[-1] - y) / (k - 1) if k > 1 else y + sp
                hit = next((v for v in ys if abs(v - want) < 0.3), None)
                if hit is None:
                    break
                five.append(hit)
            if len(five) < 5:
                continue
            common = merged_row(five[0])
            for v in five[1:]:
                other = merged_row(v)
                common = [[max(a, c), min(b, d)] for a, b in common for c, d in other if min(b, d) - max(a, c) > 0]
            if not common:
                continue
            x0, x1 = max(common, key=lambda iv: iv[1] - iv[0])
            if x1 - x0 < 12 * sp:
                continue
            top, bot = five[0], five[-1]
            bars = {round(x0, 1), round(x1, 1)}
            for x, v0, v1 in verts:
                # a barline joining staves runs on to another staff's bottom line; a stem from the top line ends between
                if abs(v0 - top) < 0.6 and any(abs(v1 - r) < 0.6 for r in ys if r >= bot - 0.6) and x0 - 1 <= x <= x1 + 1:
                    bars.add(round(x, 1))
            # per-bar 5-line groups (MuseScore 2/3): their segment ends are the bars
            for a, b in rows[top]:
                bars.add(round(a, 1)); bars.add(round(b, 1))
            bars = sorted(bars)
            merged = [bars[0]]
            for b in bars[1:]:
                if b - merged[-1] > 3 * sp:
                    merged.append(b)
                else:
                    merged[-1] = b if b >= x1 - 0.5 else merged[-1]
            # staff lines that run on past the last barline hold courtesy signatures for the next line: keep them in
            # the last bar, where the courtesy rule finds them, rather than as a bar of their own
            if len(merged) > 2 and merged[-1] - merged[-2] < 6 * (bot - top) / 4:
                del merged[-2]
            out.append({"ys": tuple(five), "top": top, "bot": bot, "sp": (bot - top) / 4, "x0": x0, "x1": x1, "bars": merged})
    # the longest candidates first; a shorter one that overlaps a kept staff is ledger lines or two staves mixed
    keep = []
    for st in sorted(out, key=lambda s: s["x1"] - s["x0"], reverse=True):
        if not any(st["top"] < k["bot"] + 0.5 and k["top"] < st["bot"] + 0.5 for k in keep):
            keep.append(st)
    out = keep
    out.sort(key=lambda s: s["top"])
    return out


def label_staves(page, staves):
    """Return staves whose left-hand label matches one of `labels`."""
    hits = []
    for b in page.get_text("dict")["blocks"]:
        for l in b.get("lines", []):
            for s in l["spans"]:
                if s["text"].strip() in labels:
                    cy = (s["bbox"][1] + s["bbox"][3]) / 2
                    st = min(staves, key=lambda st: abs((st["top"] + st["bot"]) / 2 - cy))
                    if s["bbox"][2] < st["x0"] + 2:
                        hits.append(st)
    return hits


EMMENTALER = {"noteheads.s2": 0xE0A4, "noteheads.s1": 0xE0A3, "noteheads.s0": 0xE0A2, "clefs.G": 0xE050,
              "clefs.F": 0xE062, "clefs.C": 0xE05C, "clefs.G_change": 0xE07A, "clefs.F_change": 0xE07C,
              "clefs.C_change": 0xE07B, "accidentals.sharp": 0xE262, "accidentals.flat": 0xE260,
              "accidentals.natural": 0xE261, "accidentals.doublesharp": 0xE263, "accidentals.flatflat": 0xE264,
              "rests.0": 0xE4E3, "rests.1": 0xE4E4, "rests.2": 0xE4E5, "rests.3": 0xE4E6, "rests.4": 0xE4E7,
              "rests.5": 0xE4E8, "flags.u3": 0xE240, "flags.d3": 0xE241, "flags.u4": 0xE242, "flags.d4": 0xE243,
              "dots.dot": 0xE1E7, "timesig.C44": 0xE08A, "timesig.C22": 0xE08B,
              **{w: 0xE080 + i for i, w in enumerate("zero one two three four five six seven eight nine".split())}}


def lily_glyphs(page):
    """LilyPond's text layer is junk, but its embedded font (CFF) names every glyph."""
    import io
    from fontTools.cffLib import CFFFontSet
    doc = page.parent
    names = {}
    for xref, _, _, base, *_ in page.get_fonts(full=True):
        if "Emmentaler" in base and "Brace" not in base:
            buf = doc.extract_font(xref)[3]
            cff = CFFFontSet(); cff.decompile(io.BytesIO(buf), None)
            names[base.split("+")[-1]] = cff[cff.fontNames[0]].charset
    gl = []
    for span in page.get_texttrace():
        cs = names.get(span["font"])
        if not cs:
            continue
        for uni, gid, origin, bbox in span["chars"]:
            cp = EMMENTALER.get(cs[gid] if 0 <= gid < len(cs) else "")
            if cp:
                gl.append({"cp": cp, "x": origin[0], "y": origin[1], "bbox": bbox, "size": span["size"]})
    return gl


def glyphs_on(page):
    if any(music_font(f[3].split("+")[-1]) == "lily" for f in page.get_fonts()):
        return lily_glyphs(page)
    gl = []
    for b in page.get_text("rawdict")["blocks"]:
        for l in b.get("lines", []):
            for s in l["spans"]:
                kind = music_font(s["font"])
                if kind not in ("smufl", "sonata"):
                    continue
                for ch in s["chars"]:
                    cp = ord(ch["c"])
                    if kind == "sonata":
                        try:
                            byte = ch["c"].encode("mac_roman")[0]
                        except UnicodeEncodeError:
                            continue
                        cp = SONATA.get(byte)
                        if cp is None:
                            continue
                    gl.append({"cp": cp, "x": ch["origin"][0], "y": ch["origin"][1],
                               "bbox": ch["bbox"], "size": s["size"]})
    return gl


def paths_on(page):
    vlines, beams, curves = [], [], []
    for g in page.get_drawings():
        it, r = g["items"], g["rect"]
        kinds = "".join(i[0] for i in it)
        # stems: a stroke, or (LilyPond) a thin rectangle
        if (g["type"] == "s" and kinds == "l" or kinds == "re") and r.width < 0.5 and r.height > 2:
            vlines.append((r.x0, r.y0, r.y1))
        # beams: a filled quadrilateral, four lines or (Finale) three and a close, so take every corner
        elif g["type"] == "f" and kinds in ("llll", "lll") and r.width > 3 * r.height / 2:
            pts = sorted({(round(p.x, 2), round(p.y, 2)) for i in it for p in (i[1], i[2])})
            lx, rx = pts[0][0], pts[-1][0]
            ly = sum(p[1] for p in pts[:2]) / 2
            ry = sum(p[1] for p in pts[2:]) / 2
            beams.append((lx, ly, rx, ry, r.height))
        elif kinds == "cc":
            curves.append(r)
    return vlines, beams, curves


def page_marks(page, staves):
    """Text above the first staff and below the last one: title, composer, editor, notes, copyright.

    Each piece of text (a span split where the line has a wide gap) becomes one mark, with its position and size.
    """
    if not staves:
        return []
    # a tempo or expression mark can sit just above the first staff, so the header ends 3 staff spaces above it
    top = staves[0]["top"] - 3 * staves[0]["sp"]
    bot = staves[-1]["bot"] + 3 * staves[-1]["sp"]
    marks = []
    for b in page.get_text("rawdict")["blocks"]:
        for l in b.get("lines", []):
            for s in l["spans"]:
                if music_font(s["font"]) or not s["chars"]:
                    continue
                base, y0 = s["chars"][0]["origin"][1], s["bbox"][1]
                if not (base < top or y0 > bot):
                    continue
                # split where the line jumps a wide gap: notation software often puts two marks in one span
                pieces, ink = [], []
                for ch in s["chars"]:
                    if ch["c"].isspace():
                        continue
                    if ink and ch["bbox"][0] - ink[-1]["bbox"][2] > 2 * s["size"]:
                        pieces.append(ink)
                        ink = []
                    ink.append(ch)
                if ink:
                    pieces.append(ink)
                chars = s["chars"]
                for ink in pieces:
                    i, j = chars.index(ink[0]), chars.index(ink[-1])
                    marks.append({"text": "".join(c["c"] for c in chars[i:j + 1]), "x0": ink[0]["bbox"][0],
                                  "x1": ink[-1]["bbox"][2], "y": ink[0]["origin"][1], "size": s["size"],
                                  "font": s["font"], "foot": y0 > bot})
    w = page.rect.width
    for m in marks:
        mid = (m["x0"] + m["x1"]) / 2
        m["justify"] = "center" if abs(mid - w / 2) < w * 0.08 else "left" if mid < w / 2 else "right"
    return sorted(marks, key=lambda m: (m["foot"], m["y"], m["x0"]))


def classify_marks(marks):
    """Name each mark (MusicXML credit-type): the biggest header text is the title, the copyright line is rights."""
    head = [m for m in marks if not m["foot"]]
    biggest = max((m["size"] for m in head), default=0)
    titled = False
    for m in marks:
        t = m["text"].lower()
        if m["foot"]:
            if any(k in t for k in ("©", "copyright", "license", "licence", "rights", "creative commons", "public domain")):
                m["type"] = "rights"
        elif m["size"] == biggest and m["justify"] == "center" and not titled:
            m["type"], titled = "title", True
        elif t.startswith(("ed.", "edited", "edition", "arr", "transcribed", "trans.")):
            m["type"] = "arranger"
        elif m["justify"] == "right":
            m["type"] = "composer"
        elif m["justify"] == "center":
            m["type"] = "subtitle"
    return marks


def tuplet_numbers(page, gl):
    """A tuplet's number: a digit in an italic text font, or in the music font's tuplet digits."""
    out = []
    for b in page.get_text("rawdict")["blocks"]:
        for l in b.get("lines", []):
            for s in l["spans"]:
                text = "".join(c["c"] for c in s["chars"]).strip()
                if len(text) != 1 or text not in "23456789" or music_font(s["font"]) or not re.search("Ital|Obl", s["font"], re.I):
                    continue
                c = next(c for c in s["chars"] if c["c"] == text)
                out.append({"n": int(text), "cx": (c["bbox"][0] + c["bbox"][2]) / 2, "y": c["origin"][1]})
    for g in gl:
        if 0xE882 <= g["cp"] <= 0xE889:
            out.append({"n": g["cp"] - 0xE880, "cx": (g["bbox"][0] + g["bbox"][2]) / 2, "y": g["y"]})
    return out


# how many a tuplet of n usually stands for, the likeliest first: 2 in 3, 3 in 2, 4 in 3 (or 6), 5 in 4...
NORMAL = {2: [3], 3: [2], 4: [3, 6], 5: [4, 6], 6: [4], 7: [4, 8, 6], 8: [6], 9: [8, 6]}


def read_staff(st, gl, vlines, beams, curves, staves):
    sp = st["sp"]
    center = (st["top"] + st["bot"]) / 2
    mine = []
    for g in gl:
        if not (st["x0"] - 1 <= g["x"] <= st["x1"] + 1):
            continue
        if abs(g["y"] - center) > 9 * sp:
            continue
        near = min(staves, key=lambda s: abs((s["top"] + s["bot"]) / 2 - g["y"]) / s["sp"])
        if near is st:
            mine.append(g)
    mine.sort(key=lambda g: (g["x"], g["y"]))
    # glyph size is proportional to the staff space; drop glyphs drawn for another staff size
    ratio = statistics.median([g["size"] / sp for g in mine if g["cp"] in NOTEHEAD] or [0])
    full = ratio * sp
    mine = [g for g in mine if not full or 0.55 * full <= g["size"] <= 1.15 * full]
    return mine, full


def step_of(y, st):
    return round((st["bot"] - y) / (st["sp"] / 2))


def build(pages):
    doc = pymupdf.open(pdf)
    global marks, page_size, staff_space
    marks, page_size, staff_space = [], None, None
    measures = []          # list of dicts: time, clef changes, events
    state = {"clef": None, "fifths": 0, "time": (4, 4)}
    rng = range(page_range[0] - 1, page_range[1]) if page_range else range(len(doc))
    for pno in rng:
        page = doc[pno]
        staves = staves_on(page)
        targets = staves if labels == ["*"] else label_staves(page, staves)
        if page_size is None and staves:
            # the first page's title, composer, notes and copyright; later pages only repeat the footer
            marks = classify_marks(page_marks(page, staves))
            page_size = (page.rect.width, page.rect.height)
            # the page's ordinary staff size (a solo part is often drawn smaller), which sets the text's scale
            staff_space = max(s["sp"] for s in staves)
        gl = glyphs_on(page)
        vlines, beams, curves = paths_on(page)
        numbers = tuplet_numbers(page, gl)
        for st in targets:
            mine, full = read_staff(st, gl, vlines, beams, curves, staves)
            sp = st["sp"]
            bars = st["bars"]
            noteheads = [g for g in mine if g["cp"] in NOTEHEAD]
            carried = []   # signatures from a bar that held nothing else (before a start-repeat barline)
            for i in range(len(bars) - 1):
                bx0, bx1 = bars[i], bars[i + 1]
                inbar = [g for g in mine if bx0 - 0.5 <= g["x"] < bx1 - 0.5]
                m = {"page": pno + 1, "events": [], "attrs": list(carried), "warn": []}
                carried = []
                # --- attributes: clef / key / time at the start of the bar ---
                evx = [g["x"] for g in inbar if g["cp"] in NOTEHEAD or g["cp"] in REST]
                first_event_x = min(evx or [bx1])
                last_event_x = max(evx or [bx0])
                # a time or key signature after the bar's last note is a courtesy for the next line
                inbar = [g for g in inbar if not ((g["cp"] in TIMEDIGIT or g["cp"] in (COMMON, CUT)) and g["x"] > last_event_x and evx)]
                # a repeat sign's two dots (in the middle two spaces, at a barline) aren't augmentation dots
                def repeat_dot(g):
                    return (g["cp"] == DOT and (g["x"] - bx0 < 2.5 * sp or bx1 - g["x"] < 2.5 * sp)
                            and round((st["bot"] - g["y"]) / (sp / 2)) in (3, 5)
                            and any(o is not g and o["cp"] == DOT and abs(o["x"] - g["x"]) < 0.3
                                    and abs(abs(o["y"] - g["y"]) - sp) < 0.2 * sp for o in inbar))
                inbar = [g for g in inbar if not repeat_dot(g)]
                key_acc = []
                tdig = []
                for g in inbar:
                    cp = g["cp"]
                    if cp in CLEF:
                        line = round((st["bot"] - g["y"]) / sp) + 1   # the clef's origin sits on its line
                        state["clef"] = (CLEF[cp], line)
                        m["attrs"].append(("clef", state["clef"], g["x"]))
                    elif cp in ACC and g["x"] < first_event_x:
                        # an accidental with no notehead just to its right is part of a key signature
                        owner = [n for n in noteheads if 0 < n["x"] - g["x"] < 3.2 * sp and abs(n["y"] - g["y"]) < sp * 0.3]
                        if not owner:
                            key_acc.append(g)
                    # (a digit above the staff is a multi-bar rest's count, not a time signature)
                    elif cp in TIMEDIGIT and st["top"] - sp < g["y"] < st["bot"] + sp:
                        tdig.append(g)
                    elif cp in (COMMON, CUT):
                        state["time"] = (4, 4) if cp == COMMON else (2, 2)
                        m["attrs"].append(("time", state["time"], g["x"]))
                if key_acc and all(g["x"] < first_event_x for g in key_acc):
                    signs = {ACC[g["cp"]] for g in key_acc}
                    if signs == {0}:
                        state["fifths"] = 0
                    elif signs <= {1}:
                        state["fifths"] = len(key_acc)
                    elif signs <= {-1}:
                        state["fifths"] = -len(key_acc)
                    m["attrs"].append(("key", state["fifths"], key_acc[0]["x"]))
                if tdig:
                    tdig.sort(key=lambda g: g["y"])
                    top = [g for g in tdig if g["y"] < (st["top"] + st["bot"]) / 2 + 0.1]
                    bot = [g for g in tdig if g not in top]
                    num = int("".join(str(TIMEDIGIT[g["cp"]]) for g in sorted(top, key=lambda g: g["x"])) or 4)
                    den = int("".join(str(TIMEDIGIT[g["cp"]]) for g in sorted(bot, key=lambda g: g["x"])) or 4)
                    state["time"] = (num, den)
                    m["attrs"].append(("time", state["time"], tdig[0]["x"]))
                m["time"], m["fifths"] = state["time"], state["fifths"]
                # --- events in x order; clef changes mid-bar apply from their x ---
                clef_at = [(a[2], a[1]) for a in m["attrs"] if a[0] == "clef"]
                start_clef = measures[-1]["end_clef"] if measures else state["clef"]
                def clef_for(x):
                    c = start_clef
                    for cx, cc in clef_at:
                        if cx < x:
                            c = cc
                    return c
                bar_alter = {}
                key_alter = {}
                f = state["fifths"]
                for k in (SHARP_ORDER[:f] if f > 0 else FLAT_ORDER[:-f]):
                    key_alter[k] = 1 if f > 0 else -1
                heads = sorted([g for g in inbar if g["cp"] in NOTEHEAD], key=lambda g: g["x"])
                rests = [g for g in inbar if g["cp"] in REST]
                # group heads into chords by stem position
                events = []
                for h in heads:
                    grace = full and h["size"] < full * 0.8
                    clef = clef_for(h["x"])
                    dn = bottom_of(clef) + step_of(h["y"], st)
                    stepname, octave = STEPS[dn % 7], dn // 7
                    acc = [g for g in inbar if g["cp"] in ACC and 0 < h["x"] - g["x"] < 3.2 * sp and abs(g["y"] - h["y"]) < sp * 0.3]
                    if acc:
                        alter = ACC[acc[-1]["cp"]]
                        bar_alter[(stepname, octave)] = alter
                    else:
                        alter = bar_alter.get((stepname, octave), key_alter.get(stepname, 0))
                    base = NOTEHEAD[h["cp"]]
                    # stem: thin vertical line touching the head's left or right edge
                    hx0, hx1 = h["bbox"][0], h["bbox"][2]
                    stems = [v for v in vlines if (abs(v[0] - hx0) < 0.6 or abs(v[0] - hx1) < 0.6)
                             and v[1] - 0.3 * sp <= h["y"] <= v[2] + 0.3 * sp]
                    nbeam = 0
                    beam_id = None
                    if stems and h["cp"] == 0xE0A4:
                        v = max(stems, key=lambda v: v[2] - v[1])
                        up = abs(v[2] - h["y"]) < abs(v[1] - h["y"])
                        tip = v[1] if up else v[2]
                        sgn = 1 if up else -1
                        nbeam = 0
                        for (lx, ly, rx, ry, bh) in beams:
                            if not (lx - 0.5 <= v[0] <= rx + 0.5):
                                continue
                            cy = ly + (ry - ly) * ((v[0] - lx) / (rx - lx) if rx > lx else 0)
                            if -0.6 * sp <= (cy - tip) * sgn <= 2.6 * sp:
                                nbeam += 1
                                if abs(cy - tip) < 0.6 * sp:
                                    beam_id = (round(lx, 1), round(ly, 1))
                        flags = [g for g in inbar if g["cp"] in FLAG and abs(g["x"] - v[0]) < 1.0]
                        if flags:
                            nbeam = max(nbeam, FLAG[flags[0]["cp"]])
                    dur = base / (2 ** nbeam)
                    # (the other head of a second, beside this one, is the same chord)
                    nxt = min([n["x"] for n in heads if n["x"] > h["x"] + 0.5 * sp
                               and not (abs(abs(n["y"] - h["y"]) - sp / 2) < 0.2 * sp and n["x"] - h["x"] < 1.4 * (hx1 - hx0))] or [1e9])
                    dots = [g for g in inbar if g["cp"] == DOT and 0 < g["x"] - hx1 < 3.5 * sp and g["x"] < nxt and abs(g["y"] - h["y"]) < 1.1 * sp]
                    if dots:
                        dur = dur * F(3, 2)
                    events.append({"x": h["x"], "kind": "note", "step": stepname, "octave": octave, "alter": alter,
                                   "dur": dur, "grace": bool(grace), "y": h["y"], "bbox": h["bbox"], "beam": beam_id})
                for r in rests:
                    d = REST[r["cp"]]
                    if d == "measure":
                        d = F(state["time"][0], state["time"][1])
                    # a rest's dot sits beside it at about its height; a staccato (the same glyph in Sonata fonts)
                    # sits over a head
                    dots = [g for g in inbar if g["cp"] == DOT and 0 < g["x"] - r["bbox"][2] < 2 * sp and abs(g["y"] - r["y"]) < 1.5 * sp
                            and not any(h["bbox"][0] - 0.5 <= g["x"] <= h["bbox"][2] + 0.5 for h in heads)]
                    if dots:
                        d = d * F(3, 2)
                    events.append({"x": r["x"], "kind": "rest", "dur": d, "bbox": r["bbox"]})
                events.sort(key=lambda e: e["x"])
                # merge chord notes (same x, except a second, whose heads sit side by side)
                dn_of = lambda e: e["octave"] * 7 + STEPS.index(e["step"])
                merged = []
                for e in events:
                    p_ = merged[-1] if merged else None
                    if p_ and e["kind"] == "note" and p_["kind"] == "note":
                        second = (not e["grace"] and not p_["grace"] and e["dur"] == p_["dur"] and abs(dn_of(e) - dn_of(p_)) == 1
                                  and e["x"] - p_["x"] < 1.4 * (p_["bbox"][2] - p_["bbox"][0]))
                        if abs(e["x"] - p_["x"]) < 0.5 * sp or second:
                            e["chord"] = True
                    merged.append(e)
                # ties: a curve whose ends sit on two consecutive same-pitch notes
                notes = [e for e in merged if e["kind"] == "note"]
                for a, b in zip(notes, notes[1:]):
                    if (a["step"], a["octave"], a["alter"]) == (b["step"], b["octave"], b["alter"]):
                        for c in curves:
                            if abs(c.x0 - a["bbox"][2]) < 1.5 * sp and abs(c.x1 - b["bbox"][0]) < 1.5 * sp and abs((c.y0 + c.y1) / 2 - a["y"]) < 2 * sp:
                                a["tie_start"] = b["tie_stop"] = True
                expect = F(*state["time"])
                # marked tuplets: a number just above or below the staff, centred on as many notes and rests as it says
                timed = [e for e in merged if not e.get("chord") and not e.get("grace")]
                mid_x = lambda e: (e["bbox"][0] + e["bbox"][2]) / 2
                marked = []
                for num in numbers:
                    if not (bx0 <= num["cx"] < bx1) or not (st["top"] - 5 * sp < num["y"] < st["top"] or st["bot"] < num["y"] < st["bot"] + 5 * sp):
                        continue
                    best, off = None, 1.5 * sp
                    for k in range(len(timed) - num["n"] + 1):
                        group = timed[k:k + num["n"]]
                        d = abs((mid_x(group[0]) + mid_x(group[-1])) / 2 - num["cx"])
                        if d < off and not any(e is x for t in marked for x in t["group"] for e in group):
                            best, off = group, d
                    if best:
                        marked.append({"group": best, "n": num["n"], "normal": NORMAL.get(num["n"], [2 ** (num["n"].bit_length() - 1)])[0]})
                if marked:
                    def sum_with(pick):
                        tot = F(0)
                        for e in timed:
                            t = next((i for i, t in enumerate(marked) if any(e is x for x in t["group"])), -1)
                            tot += e["dur"] if t < 0 else e["dur"] * F(pick[t], marked[t]["n"])
                        return tot
                    # each tuplet's likeliest value, unless another one is what makes the bar add up
                    pick = [t["normal"] for t in marked]
                    if sum_with(pick) != expect:
                        for i, t in enumerate(marked):
                            for alt in NORMAL.get(t["n"], []):
                                if sum_with([alt if j == i else p for j, p in enumerate(pick)]) == expect:
                                    pick[i] = alt
                    for i, t in enumerate(marked):
                        for e in t["group"]:
                            e["dur"] = e["dur"] * F(pick[i], t["n"])
                            e["tuplet"] = {"actual": t["n"], "normal": pick[i], "shown": True}
                        t["group"][0]["tuplet_start"] = t["group"][-1]["tuplet_stop"] = True
                # unmarked triplets: beamed groups of three equal notes that overfill the bar
                total = sum(e["dur"] for e in merged if not e.get("chord") and not e.get("grace"))
                if total > expect and not (len(measures) == 0):
                    groups = {}
                    for e in merged:
                        if e["kind"] == "note" and e.get("beam") and not e.get("chord") and not e.get("tuplet"):
                            groups.setdefault(e["beam"], []).append(e)
                    trip = [g for g in groups.values() if len(g) == 3 and len({e["dur"] for e in g}) == 1]
                    fixed = total - sum(g[0]["dur"] for g in trip)   # each triplet group shrinks by one note's value
                    if trip and fixed == expect:
                        for g in trip:
                            for e in g:
                                e["dur"] = e["dur"] * F(2, 3)
                                e["tuplet"] = {"actual": 3, "normal": 2, "shown": False}
                            g[0]["tuplet_start"] = g[-1]["tuplet_stop"] = True
                        m["inferred"] = f"{len(trip)} unmarked triplet group(s)"
                m["events"] = merged
                m["end_clef"] = clef_for(bx1 + 1)
                if not merged:
                    # a multi-bar rest: an empty bar with its count above the staff, in time-signature digits
                    count = sorted([g for g in inbar if g["cp"] in TIMEDIGIT and st["top"] - 4 * sp < g["y"] <= st["top"] - sp],
                                   key=lambda g: g["x"])
                    n = int("".join(str(TIMEDIGIT[g["cp"]]) for g in count) or 0)
                    if n > 1:
                        whole = F(*state["time"])
                        m["events"] = [{"x": bx0, "kind": "rest", "dur": whole}]
                        m["total"] = m["expect"] = whole
                        m["multi_rest"] = n
                        m["inferred"] = f"multi-bar rest of {n}"
                        measures.append(m)
                        for _ in range(n - 1):
                            measures.append({**m, "attrs": [], "events": [{"x": bx0, "kind": "rest", "dur": whole}],
                                             "inferred": None, "multi_rest": None})
                        continue
                    # only signatures: before a start-repeat barline they belong to the next bar; at the end of a
                    # line they're a courtesy for the next one (which still changes the key or time from here on)
                    if m["attrs"]:
                        if i < len(bars) - 2:
                            carried = m["attrs"]
                        continue
                total = sum(e["dur"] for e in merged if not e.get("chord") and not e.get("grace"))
                expect = F(*state["time"])
                m["total"], m["expect"] = total, expect
                prev = measures[-1] if measures else None
                if not merged:
                    m["warn"].append("empty")
                elif len(measures) == 0 and total < expect:
                    m["implicit"] = True   # a pickup
                elif (prev and not prev.get("implicit") and total < expect and prev["total"] < prev["expect"]
                      and prev["total"] + total == expect and prev["events"] and len(prev["warn"]) == 1):
                    # one bar split in two (by a repeat sign): together they're whole
                    prev["warn"] = []
                    prev["inferred"] = m["inferred"] = "one bar, split by a repeat"
                    m["implicit"] = True
                elif total != expect:
                    m["warn"].append(f"duration {total} != {expect}")
                measures.append(m)
    return measures


def name(e):
    acc = {1: "#", -1: "b", 0: "", 2: "##", -2: "bb"}[e["alter"]]
    return f"{e['step']}{acc}{e['octave']}"


def esc(text):
    return text.replace("&", "&amp;").replace("<", "&lt;").replace(">", "&gt;")


PREFIX = ("edited by ", "ed. ", "ed ", "arranged by ", "arr. ", "arr ", "transcribed by ")


def header_xml():
    """<work>, <identification>, <defaults> and one <credit> per page mark, positioned as on the PDF page.

    MusicXML measures credits in tenths (40 per staff space) up from the bottom-left of the page. The bottom margin
    is set so that marks below the music count as the footer (Verovio puts a credit in its page footer when it sits
    below twice the bottom margin).
    """
    if not page_size:
        return ""
    w, h = page_size
    tenths = lambda pt: round(pt / staff_space * 40, 1)
    first = lambda kind: next((m for m in marks if m.get("type") == kind), None)
    out = []
    title = first("title")
    if title:
        out.append(f"<work><work-title>{esc(title['text'])}</work-title></work>")
    number = next((m for m in marks if m.get("type") == "subtitle" and m["text"].strip(".").upper() in
                   ("I", "II", "III", "IV", "V", "VI", "VII", "VIII", "IX", "X")), None)
    if number:
        out.append(f"<movement-number>{esc(number['text'])}</movement-number>")
    ident = []
    composer, editor, rights = first("composer"), first("arranger"), first("rights")
    if composer:
        ident.append(f'<creator type="composer">{esc(composer["text"])}</creator>')
    if editor:
        name = editor["text"]
        for p in PREFIX:
            if name.lower().startswith(p):
                name = name[len(p):]
                break
        kind = "arranger" if editor["text"].lower().startswith("arr") else "editor"
        ident.append(f'<creator type="{kind}">{esc(name.strip())}</creator>')
    if rights:
        ident.append(f"<rights>{esc(rights['text'])}</rights>")
    if ident:
        out.append("<identification>" + "".join(ident) + "</identification>")
    feet = [m for m in marks if m["foot"]]
    music_bottom = min((m["y"] - m["size"] for m in feet), default=h - 36)
    margin = tenths(h - music_bottom) / 2 + 1
    out.append(f"<defaults><scaling><millimeters>{staff_space * 25.4 / 72:.4f}</millimeters><tenths>40</tenths></scaling>"
               f"<page-layout><page-height>{tenths(h)}</page-height><page-width>{tenths(w)}</page-width>"
               f'<page-margins type="both"><left-margin>{tenths(36)}</left-margin><right-margin>{tenths(36)}</right-margin>'
               f"<top-margin>{tenths(36)}</top-margin><bottom-margin>{margin:.1f}</bottom-margin></page-margins>"
               "</page-layout></defaults>")
    for m in marks:
        x = m["x0"] if m["justify"] == "left" else m["x1"] if m["justify"] == "right" else (m["x0"] + m["x1"]) / 2
        style = (' font-weight="bold"' if "Bold" in m["font"] else "") + (' font-style="italic"' if "Italic" in m["font"] else "")
        kind = f"<credit-type>{m['type']}</credit-type>" if m.get("type") else ""
        out.append(f'<credit page="1">{kind}<credit-words default-x="{tenths(x)}" default-y="{tenths(h - m["y"])}" '
                   f'justify="{m["justify"]}" valign="baseline" font-size="{m["size"]:g}"{style}>{esc(m["text"])}</credit-words></credit>')
    return "\n".join(out) + "\n"


DUR_TYPE = {F(1): ("whole", 0), F(1, 2): ("half", 0), F(1, 4): ("quarter", 0), F(1, 8): ("eighth", 0),
            F(1, 16): ("16th", 0), F(1, 32): ("32nd", 0), F(3, 2): ("whole", 1), F(3, 4): ("half", 1),
            F(3, 8): ("quarter", 1), F(3, 16): ("eighth", 1), F(3, 32): ("16th", 1)}


def to_musicxml(measures, path, part_name):
    # divisions per quarter that every duration is a whole number of: 24, or more for quintuplets and such
    div = 24
    for m in measures:
        for e in m["events"]:
            q = e["dur"] * 4
            div = div * q.denominator // math.gcd(div, q.denominator)
    untup = lambda e: e["dur"] * F(e["tuplet"]["actual"], e["tuplet"]["normal"]) if e.get("tuplet") else e["dur"]

    def tuplet_xml(e):
        if not e.get("tuplet"):
            return "", ""
        t = e["tuplet"]
        tm = f"<time-modification><actual-notes>{t['actual']}</actual-notes><normal-notes>{t['normal']}</normal-notes></time-modification>"
        notations = ""
        if e.get("tuplet_start"):
            notations += '<tuplet type="start"' + ("" if t["shown"] else ' show-number="none"') + "/>"
        if e.get("tuplet_stop"):
            notations += '<tuplet type="stop"/>'
        return tm, notations
    lines = ['<?xml version="1.0" encoding="UTF-8"?>',
             '<!DOCTYPE score-partwise PUBLIC "-//Recordare//DTD MusicXML 4.0 Partwise//EN" "http://www.musicxml.org/dtds/partwise.dtd">',
             '<score-partwise version="4.0">' + header_xml() + '<part-list><score-part id="P1"><part-name>%s</part-name></score-part></part-list><part id="P1">' % part_name]
    clef_sign = lambda c: c
    # printed bar numbers: a pickup is 0, and the second half of a bar split by a repeat shares the first half's number
    shown = -1 if measures and measures[0].get("implicit") else 0
    for i, m in enumerate(measures, 1):
        if not m.get("implicit") or i == 1:
            shown += 1
        lines.append(f'<measure number="{shown}"' + (' implicit="yes"' if m.get("implicit") else "") + '>')
        attrs = []
        if i == 1:
            attrs.append(f"<divisions>{div}</divisions>")
        prev = measures[i - 2] if i > 1 else None
        if i == 1 or m["fifths"] != prev["fifths"]:
            attrs.append(f'<key><fifths>{m["fifths"]}</fifths></key>')
        if i == 1 or m["time"] != prev["time"]:
            attrs.append(f'<time><beats>{m["time"][0]}</beats><beat-type>{m["time"][1]}</beat-type></time>')
        start_clef = m["events"] and None
        clefs = [a for a in m["attrs"] if a[0] == "clef"]
        first_x = m["events"][0]["x"] if m["events"] else 1e9
        lead = [c for c in clefs if c[2] < first_x]
        mid = [c for c in clefs if c[2] >= first_x]
        if i == 1 or lead:
            c = lead[-1][1] if lead else m["end_clef"]
            if i == 1 or c != (prev["end_clef"] if prev else None):
                s, l = clef_sign(c)
                attrs.append(f"<clef><sign>{s}</sign><line>{l}</line></clef>")
        if m.get("multi_rest"):
            attrs.append(f"<measure-style><multiple-rest>{m['multi_rest']}</multiple-rest></measure-style>")
        if attrs:
            lines.append("<attributes>" + "".join(attrs) + "</attributes>")
        # beam groups: notes that hang from the same primary beam
        groups = {}
        for e in m["events"]:
            if e["kind"] == "note" and e.get("beam") and not e.get("chord") and not e.get("grace"):
                groups.setdefault(e["beam"], []).append(e)
        for g in groups.values():
            if len(g) < 2:
                continue
            for k, e in enumerate(g):
                e["beam1"] = "begin" if k == 0 else "end" if k == len(g) - 1 else "continue"
                if untup(e) <= F(1, 16):
                    prev = k > 0 and untup(g[k - 1]) <= F(1, 16)
                    nxt = k < len(g) - 1 and untup(g[k + 1]) <= F(1, 16)
                    e["beam2"] = ("continue" if prev and nxt else "end" if prev else "begin" if nxt
                                  else "backward hook" if k > 0 else "forward hook")
        for e in m["events"]:
            for c in mid:
                if c[2] < e["x"] and not c[3:]:
                    s, l = clef_sign(c[1])
                    lines.append(f"<attributes><clef><sign>{s}</sign><line>{l}</line></clef></attributes>")
                    mid = [x for x in mid if x is not c]
            d = e["dur"]
            if e["kind"] == "rest":
                is_measure = d == m["expect"] and len(m["events"]) == 1
                typ = DUR_TYPE.get(untup(e), ("whole", 0))
                tm, notations = tuplet_xml(e)
                lines.append(f'<note><rest{" measure=\"yes\"" if is_measure else ""}/><duration>{int(d * 4 * div)}</duration>'
                             + ("" if is_measure else f"<type>{typ[0]}</type>" + "<dot/>" * typ[1]) + tm
                             + (f"<notations>{notations}</notations>" if notations else "") + "</note>")
                continue
            typ = DUR_TYPE.get(untup(e), ("quarter", 0))
            alter = f"<alter>{e['alter']}</alter>" if e["alter"] else ""
            tie = ""
            notations = ""
            if e.get("tie_stop"):
                tie += '<tie type="stop"/>'; notations += '<tied type="stop"/>'
            if e.get("tie_start"):
                tie += '<tie type="start"/>'; notations += '<tied type="start"/>'
            tm, tup_notations = tuplet_xml(e)
            notations += tup_notations
            body = (("<grace/>" if e["grace"] else "") + ("<chord/>" if e.get("chord") else "")
                    + f"<pitch><step>{e['step']}</step>{alter}<octave>{e['octave']}</octave></pitch>"
                    + ("" if e["grace"] else f"<duration>{int(d * 4 * div)}</duration>")
                    + tie + f"<type>{typ[0]}</type>" + "<dot/>" * typ[1] + tm
                    + (f'<beam number="1">{e["beam1"]}</beam>' if e.get("beam1") else "")
                    + (f'<beam number="2">{e["beam2"]}</beam>' if e.get("beam2") else "")
                    + (f"<notations>{notations}</notations>" if notations else ""))
            lines.append(f"<note>{body}</note>")
        for c in mid:   # clef changes after the bar's last note (e.g. before a line break)
            s_, l_ = clef_sign(c[1])
            lines.append(f"<attributes><clef><sign>{s_}</sign><line>{l_}</line></clef></attributes>")
        lines.append("</measure>")
    lines.append("</part></score-partwise>")
    open(path, "w").write("\n".join(lines))


if __name__ == "__main__":
    ms = build(None)
    bad = 0
    for i, m in enumerate(ms, 1):
        ev = " ".join(("r" + str(e["dur"]) if e["kind"] == "rest" else ("+" if e.get("chord") else "") + name(e) + "/" + str(e["dur"]) + ("~" if e.get("tie_start") else ""))
                      for e in m["events"])
        flag = ("  !! " + "; ".join(m["warn"])) if m["warn"] else ""
        if m.get("inferred"):
            flag += "  (" + m["inferred"] + ")"
        bad += bool(m["warn"])
        print(f"p{m['page']:>2} m{i:>3} {m['time'][0]}/{m['time'][1]} k{m['fifths']:+d} {m['end_clef'][0]}{m['end_clef'][1]}: {ev}{flag}")
    print(f"\n{len(ms)} measures, {bad} with warnings")
    for mk in marks:
        print(f"{'foot' if mk['foot'] else 'head'} {mk['justify']:6} {mk['size']:4.1f}pt {mk.get('type', '-'):9} {mk['text']}")
    to_musicxml(ms, out, labels[0])
