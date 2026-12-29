"""Lay parts beside each other on the bed and write them into one .3mf file for a slicer, where each is an object of its own with its name.

    python3 pack3mf.py BASE.stl LID.stl [MORE.stl ...] --out=CASE.3mf [--bed=220x220] [--gap=8]

A part stays as it lies in its file and only goes down to the bed. So export each of them the way it gets printed.
--bed: width and depth in mm of what the printer can print. The parts then lie in the middle, in several rows if they have to.
--gap: mm between two parts. 8 leaves room for a brim.

Copyright (c) 2026 Keven Crick. SPDX-License-Identifier: MIT"""
import math
import pathlib
import re
import sys
import zipfile
from xml.sax.saxutils import escape

from stl import WRONG, bed, box, cross, mm, options, parts, report

CORNER = 10                                         # mm from the corner of a bed whose size nobody has said
HEAD = '<?xml version="1.0" encoding="UTF-8"?>\n'
PACKAGE = "http://schemas.openxmlformats.org/package/2006"
TYPES = HEAD + ('<Types xmlns="%s/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>'
                '<Default Extension="model" ContentType="application/vnd.ms-package.3dmanufacturing-3dmodel+xml"/></Types>') % PACKAGE
LINKS = HEAD + '<Relationships xmlns="%s/relationships"><Relationship Target="/3D/3dmodel.model" Id="model" Type="http://schemas.microsoft.com/3dmanufacturing/2013/01/3dmodel"/></Relationships>' % PACKAGE
MODEL = HEAD + ('<model unit="millimeter" xml:lang="en-US" xmlns="http://schemas.microsoft.com/3dmanufacturing/core/2015/02">\n<metadata name="Title">%s</metadata>\n'
                '<metadata name="Application">Hardwire</metadata>\n<resources>\n%s</resources>\n<build>%s</build>\n</model>\n')
OBJECT = '<object id="%d" name="%s" type="model"><mesh>\n<vertices>\n%s\n</vertices>\n<triangles>\n%s\n</triangles>\n</mesh></object>\n'


def rows(sizes, gap, wide):
    """From left to right, and where the bed ends a new row behind the last one -> ([(x, y) of each], width and depth of all)"""
    places, x, y, deep = [], 0, 0, 0
    for w, d in sizes:
        if x and x + w > wide:
            x, y, deep = 0, y + deep + gap, 0
        places.append((x, y))
        x, deep = x + w + gap, max(deep, d)
    return places, max(x + w for (x, _), (w, _) in zip(places, sizes)), y + deep


def lay(sizes, gap, bed):
    """-> ([(x, y) of each part], whether all of them make a quarter turn to have room)"""
    for turned in (False, True):
        places, w, d = rows([size[::-1] if turned else size for size in sizes], gap, bed[0] if bed else math.inf)
        if not bed:
            return [(CORNER + x, CORNER + y) for x, y in places], False
        if w <= bed[0] and d <= bed[1]:
            return [((bed[0] - w) / 2 + x, (bed[1] - d) / 2 + y) for x, y in places], turned
    sys.exit("There is no room for all of them on %g x %g mm. Put them into several files, one for each time you print." % bed[:2])


def named(text):
    """For XML. A character that it can't hold becomes a space."""
    return escape(re.sub("[^\x20-\ud7ff\ue000-\ufffd\U00010000-\U0010ffff]", " ", text), {'"': "&quot;"})


def thing(number, name, faces):
    known = {}                                      # a corner -> its number. A slicer joins faces only by that
    turns = [[known.setdefault(p, len(known)) for p in f] for f in faces if len(set(f)) == 3]
    return OBJECT % (number, named(name), "\n".join('<vertex x="%.10g" y="%.10g" z="%.10g"/>' % p for p in known), "\n".join('<triangle v1="%d" v2="%d" v3="%d"/>' % tuple(t) for t in turns))


def main():
    ap = options(__doc__)
    ap.add_argument("--out", type=pathlib.Path, required=True)
    ap.add_argument("--bed", type=bed)
    ap.add_argument("--gap", type=mm, default=8)
    a = ap.parse_args()
    found = [part for path in a.files for part in parts(path)]
    for name, faces in found:
        for line in report(faces, a.bed):
            if line.startswith(WRONG):
                sys.exit("%s is %s" % (name, line))
    boxes = [box(faces) for _, faces in found]
    places, turned = lay([size[:2] for _, size in boxes], a.gap, a.bed)
    things = []
    for (name, faces), (low, (w, d, h)), (x, y) in zip(found, boxes, places):
        by = [round(n, 4) for n in ((x + low[1] + d, y - low[0], -low[2]) if turned else (x - low[0], y - low[1], -low[2]))]       # on the same grid as the corners, so that none of them meet
        put = [tuple(tuple(round(v + n, 4) + 0.0 for v, n in zip((-p[1], p[0], p[2]) if turned else p, by)) for p in f) for f in faces]
        things.append(thing(len(things) + 1, name, put))
        down = sum(math.hypot(*cross(*f)) / 2 for f in put if not any(p[2] for p in f))
        print("%s: %.2f x %.2f x %.2f mm, %.0f mm2 of it on the bed, at (%.2f, %.2f)" % (name, *((d, w) if turned else (w, d)), h, down, x, y))
    files = {"[Content_Types].xml": TYPES, "_rels/.rels": LINKS, "3D/3dmodel.model": MODEL % (named(a.out.stem), "".join(things), "".join('<item objectid="%d"/>' % n for n in range(1, len(things) + 1)))}
    if a.out.exists() and not (zipfile.is_zipfile(a.out) and set(zipfile.ZipFile(a.out).namelist()) == set(files)):
        sys.exit("%s is there already, and it isn't from here: a slicer, for example, has saved its settings in it. Choose another name." % a.out)
    with zipfile.ZipFile(a.out, "w") as z:
        for name, text in files.items():
            z.writestr(zipfile.ZipInfo(name), text, zipfile.ZIP_DEFLATED)       # with a fixed time, so that the same parts always give the same file
    print("%s: %d part%s" % (a.out, len(things), "s"[:len(things) > 1]))


if __name__ == "__main__":
    main()
