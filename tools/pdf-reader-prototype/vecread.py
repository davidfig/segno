"""Read notes for one part straight from a vector (MuseScore-exported) PDF.

Staff lines, beams and stems are vector paths; clefs, noteheads, rests,
accidentals, flags, dots and time signatures are SMuFL glyphs in the MScore font.
Usage: python vecread.py score.pdf "Contrabass,Cb." out.musicxml [first_page last_page]
"""
import sys, statistics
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
# diatonic number (octave*7 + step) of the bottom staff line for each clef
REF = {"G": 4 * 7 + 4, "F": 3 * 7 + 3, "C": 4 * 7 + 0}  # the pitch each clef marks: G4, F3, C4


def bottom_of(clef):
    """Diatonic number of the bottom staff line for a clef like ('C', 4)."""
    sign, line = clef
    return REF[sign] - 2 * (line - 1)
SHARP_ORDER, FLAT_ORDER = "FCGDAEB", "BEADGCF"


def staves_on(page):
    """Group per-bar 5-line paths into staves: {(ys): [segments]}."""
    staves = {}
    for g in page.get_drawings():
        items = g["items"]
        if g["type"] != "s" or len(items) != 5 or any(i[0] != "l" for i in items):
            continue
        ys = tuple(round(i[1].y, 1) for i in items)
        if not all(abs(i[1].y - i[2].y) < 0.1 for i in items):
            continue
        r = g["rect"]
        staves.setdefault(ys, []).append((r.x0, r.x1))
    out = []
    for ys, segs in staves.items():
        segs.sort()
        out.append({"ys": ys, "top": ys[0], "bot": ys[-1], "sp": (ys[-1] - ys[0]) / 4,
                    "x0": segs[0][0], "x1": segs[-1][1],
                    "bars": sorted({round(s[0], 1) for s in segs} | {round(segs[-1][1], 1)})})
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


def glyphs_on(page):
    gl = []
    for b in page.get_text("rawdict")["blocks"]:
        for l in b.get("lines", []):
            for s in l["spans"]:
                if not s["font"].startswith("MScore"):
                    continue
                for ch in s["chars"]:
                    gl.append({"cp": ord(ch["c"]), "x": ch["origin"][0], "y": ch["origin"][1],
                               "bbox": ch["bbox"], "size": s["size"]})
    return gl


def paths_on(page):
    vlines, beams, curves = [], [], []
    for g in page.get_drawings():
        it, r = g["items"], g["rect"]
        kinds = "".join(i[0] for i in it)
        if g["type"] == "s" and kinds == "l" and r.width < 0.5 and r.height > 2:
            vlines.append((r.x0, r.y0, r.y1))
        elif g["type"] == "f" and kinds == "llll":
            pts = sorted((i[1].x, i[1].y) for i in it)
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
                if s["font"].startswith("MScore") or not s["chars"]:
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
        targets = label_staves(page, staves)
        if page_size is None and staves:
            # the first page's title, composer, notes and copyright; later pages only repeat the footer
            marks = classify_marks(page_marks(page, staves))
            page_size = (page.rect.width, page.rect.height)
            # the page's ordinary staff size (a solo part is often drawn smaller), which sets the text's scale
            staff_space = max(s["sp"] for s in staves)
        gl = glyphs_on(page)
        vlines, beams, curves = paths_on(page)
        for st in targets:
            mine, full = read_staff(st, gl, vlines, beams, curves, staves)
            sp = st["sp"]
            bars = st["bars"]
            noteheads = [g for g in mine if g["cp"] in NOTEHEAD]
            for i in range(len(bars) - 1):
                bx0, bx1 = bars[i], bars[i + 1]
                inbar = [g for g in mine if bx0 - 0.5 <= g["x"] < bx1 - 0.5]
                m = {"page": pno + 1, "events": [], "attrs": [], "warn": []}
                # --- attributes: clef / key / time at the start of the bar ---
                evx = [g["x"] for g in inbar if g["cp"] in NOTEHEAD or g["cp"] in REST]
                first_event_x = min(evx or [bx1])
                last_event_x = max(evx or [bx0])
                # a time or key signature after the bar's last note is a courtesy for the next line
                inbar = [g for g in inbar if not ((g["cp"] in TIMEDIGIT or g["cp"] in (COMMON, CUT)) and g["x"] > last_event_x and evx)]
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
                    elif cp in TIMEDIGIT:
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
                    nxt = min([n["x"] for n in heads if n["x"] > h["x"] + 0.5 * sp] or [1e9])
                    dots = [g for g in inbar if g["cp"] == DOT and 0 < g["x"] - hx1 < 3.5 * sp and g["x"] < nxt and abs(g["y"] - h["y"]) < 1.1 * sp]
                    if dots:
                        dur = dur * F(3, 2)
                    events.append({"x": h["x"], "kind": "note", "step": stepname, "octave": octave, "alter": alter,
                                   "dur": dur, "grace": bool(grace), "y": h["y"], "bbox": h["bbox"], "beam": beam_id})
                for r in rests:
                    d = REST[r["cp"]]
                    if d == "measure":
                        d = F(state["time"][0], state["time"][1])
                    dots = [g for g in inbar if g["cp"] == DOT and 0 < g["x"] - r["bbox"][2] < 2 * sp]
                    if dots:
                        d = d * F(3, 2)
                    events.append({"x": r["x"], "kind": "rest", "dur": d})
                events.sort(key=lambda e: e["x"])
                # merge chord notes (same x)
                merged = []
                for e in events:
                    if merged and e["kind"] == "note" and merged[-1]["kind"] == "note" and abs(e["x"] - merged[-1]["x"]) < 0.5 * sp:
                        e["chord"] = True
                    merged.append(e)
                # ties: a curve whose ends sit on two consecutive same-pitch notes
                notes = [e for e in merged if e["kind"] == "note"]
                for a, b in zip(notes, notes[1:]):
                    if (a["step"], a["octave"], a["alter"]) == (b["step"], b["octave"], b["alter"]):
                        for c in curves:
                            if abs(c.x0 - a["bbox"][2]) < 1.5 * sp and abs(c.x1 - b["bbox"][0]) < 1.5 * sp and abs((c.y0 + c.y1) / 2 - a["y"]) < 2 * sp:
                                a["tie_start"] = b["tie_stop"] = True
                # unmarked triplets: beamed groups of three equal notes that overfill the bar
                expect = F(*state["time"])
                total = sum(e["dur"] for e in merged if not e.get("chord") and not e.get("grace"))
                if total > expect and not (len(measures) == 0):
                    groups = {}
                    for e in merged:
                        if e["kind"] == "note" and e.get("beam") and not e.get("chord"):
                            groups.setdefault(e["beam"], []).append(e)
                    trip = [g for g in groups.values() if len(g) == 3 and len({e["dur"] for e in g}) == 1]
                    fixed = total - sum(g[0]["dur"] for g in trip)   # each triplet group shrinks by one note's value
                    if trip and fixed == expect:
                        for g in trip:
                            for e in g:
                                e["dur"] = e["dur"] * F(2, 3)
                                e["tuplet"] = True
                            g[0]["tuplet_start"] = g[-1]["tuplet_stop"] = True
                        m["inferred"] = f"{len(trip)} unmarked triplet group(s)"
                m["events"] = merged
                m["end_clef"] = clef_for(bx1 + 1)
                total = sum(e["dur"] for e in merged if not e.get("chord") and not e.get("grace"))
                expect = F(*state["time"])
                m["total"], m["expect"] = total, expect
                if not merged:
                    m["warn"].append("empty")
                elif total != expect and not (len(measures) == 0 and total < expect):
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
    div = 24
    lines = ['<?xml version="1.0" encoding="UTF-8"?>',
             '<!DOCTYPE score-partwise PUBLIC "-//Recordare//DTD MusicXML 4.0 Partwise//EN" "http://www.musicxml.org/dtds/partwise.dtd">',
             '<score-partwise version="4.0">' + header_xml() + '<part-list><score-part id="P1"><part-name>%s</part-name></score-part></part-list><part id="P1">' % part_name]
    clef_sign = lambda c: c
    for i, m in enumerate(measures, 1):
        lines.append(f'<measure number="{i}">')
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
                if e["dur"] * (F(3, 2) if e.get("tuplet") else 1) <= F(1, 16):
                    prev = k > 0 and g[k - 1]["dur"] * (F(3, 2) if g[k - 1].get("tuplet") else 1) <= F(1, 16)
                    nxt = k < len(g) - 1 and g[k + 1]["dur"] * (F(3, 2) if g[k + 1].get("tuplet") else 1) <= F(1, 16)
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
                typ = DUR_TYPE.get(d, ("whole", 0))
                lines.append(f'<note><rest{" measure=\"yes\"" if is_measure else ""}/><duration>{int(d * 4 * div)}</duration>'
                             + ("" if is_measure else f"<type>{typ[0]}</type>" + "<dot/>" * typ[1]) + "</note>")
                continue
            typ = DUR_TYPE.get(d * F(3, 2) if e.get("tuplet") else d, ("quarter", 0))
            alter = f"<alter>{e['alter']}</alter>" if e["alter"] else ""
            tie = ""
            notations = ""
            if e.get("tie_stop"):
                tie += '<tie type="stop"/>'; notations += '<tied type="stop"/>'
            if e.get("tie_start"):
                tie += '<tie type="start"/>'; notations += '<tied type="start"/>'
            if e.get("tuplet_start"):
                notations += '<tuplet type="start" show-number="none"/>'
            if e.get("tuplet_stop"):
                notations += '<tuplet type="stop"/>'
            tm = "<time-modification><actual-notes>3</actual-notes><normal-notes>2</normal-notes></time-modification>" if e.get("tuplet") else ""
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
