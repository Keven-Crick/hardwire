"""Say whether the parts in .stl and .3mf files can be printed: their size, whether their surface is closed, and what hangs in the air.

    python3 stl.py CASE.stl [MORE.3mf ...] [--bed=220x220x250] [--strict]

--bed: width, depth and height in mm of what the printer can print. Is there room for each part?
--strict: end with an error if a part isn't closed, is inside out, isn't one body, or has no room.

Copyright (c) 2026 Keven Crick. SPDX-License-Identifier: MIT"""
import argparse
import collections
import io
import math
import pathlib
import sys
import xml.etree.ElementTree as ElementTree
import zipfile

sys.path.insert(0, str(pathlib.Path(__file__).resolve().parents[3]))
from hardwire import stl_mesh

MM = {"micron": 0.001, "millimeter": 1, "centimeter": 10, "inch": 25.4, "foot": 304.8, "meter": 1000}
LARGEST = 64 << 20                                  # bytes that a .3mf file may unpack to, because a small one can hold terabytes. Each can take 40 in memory
MOST, PARTS = 2_000_000, 1000                       # triangles that it may be put together from, and parts that it may want printed
FAR = 1e6                                           # mm. Beyond that no corner is meant, and sizes and volumes turn into nonsense
WRONG = ("NOT CLOSED", "INSIDE OUT", "NOT ONE BODY", "TOO LARGE")       # how a line of report() begins if the part can't be printed like that


# reading

def parts(path):
    """-> [(name, faces)]: an .stl file is one part, a .3mf file has those that it wants printed. Ends the script if the file is damaged."""
    try:
        data = pathlib.Path(path).read_bytes()
        return threemf(data) if data[:4] == b"PK\3\4" else [(pathlib.Path(path).stem, triangles(data))]
    except OSError as e:
        sys.exit("%s: %s" % (path, e.strerror))
    except Exception as e:                          # a damaged file can break a reader in any way
        sys.exit("%s can't be read: %s" % (path, e if type(e) is ValueError else "%s: %s" % (type(e).__name__, e)))


def triangles(data):
    """The faces in an .stl file -> [(a, b, c)], each corner as (x, y, z)"""
    return exact([(n[:3], n[3:6], n[6:]) for n in stl_mesh.triangles(data, MOST)])


def exact(faces, scale=1):
    """Corners that differ by less than 0.0001 mm are one."""
    known = {p: tuple(round(v * scale, 4) + 0.0 for v in p) for p in {p for f in faces for p in f}}
    faces = [(known[a], known[b], known[c]) for a, b, c in faces]
    if not any(math.hypot(*cross(*f)) > 1e-9 for f in faces):
        raise ValueError("it has no whole surface in it")
    if not all(abs(v) < FAR for p in known.values() for v in p):
        raise ValueError("it has corners that are no numbers, or more than 1 km away")
    return faces


class Plain(ElementTree.TreeBuilder):
    def doctype(self, *_):                          # its entities could turn a small file into gigabytes
        raise ValueError("it has a document type, which no .3mf file needs")


def threemf(data):
    """The parts that a .3mf file wants printed -> [(name, faces)], as they lie on the bed. A part can be put together from others, and in the files of Bambu Studio and
    OrcaSlicer those are in models of their own. A small file can unpack to terabytes and ask for billions of triangles, so all of both is counted."""
    z, models, made, room, left = zipfile.ZipFile(io.BytesIO(data)), {}, {}, LARGEST, MOST

    def model(path):
        """-> all that is in it, and its objects by their id"""
        nonlocal room
        if path not in models:
            if z.getinfo(path).compress_type not in (zipfile.ZIP_STORED, zipfile.ZIP_DEFLATED):       # older versions of Python unpack the others whole, however little is asked for
                raise ValueError("it is packed in a way that no .3mf file is")
            with z.open(path) as f:
                text = f.read(room + 1)
            room -= len(text)
            if room < 0:
                raise ValueError("it unpacks to more than %d MB" % (LARGEST >> 20))
            root = ElementTree.fromstring(text, ElementTree.XMLParser(target=Plain()))
            models[path] = root, {o.get("id"): o for o in root.iterfind("{*}resources/{*}object")}
        return models[path]

    def faces(path, id, transform):
        """An object in one of its places. It is put together only once, however many places it has."""
        nonlocal left
        if (path, id) not in made:
            made[path, id] = None                   # until it is whole
            thing = model(path)[1][id]
            corners = {str(i): tuple(float(v.get(k)) for k in "xyz") for i, v in enumerate(thing.iterfind("{*}mesh/{*}vertices/{*}vertex"))}
            found = [(corners[t.get("v1")], corners[t.get("v2")], corners[t.get("v3")]) for t in thing.iterfind("{*}mesh/{*}triangles/{*}triangle")]
            for c in thing.iterfind("{*}components/{*}component"):
                found += faces(next((v for k, v in c.items() if k.endswith("}path")), path).lstrip("/"), c.get("objectid"), c.get("transform"))
            made[path, id] = found
        if made[path, id] is None:
            raise ValueError("one of its objects is made of itself")
        left -= len(made[path, id])
        if left < 0:
            raise ValueError("it is put together from more than %d triangles" % MOST)
        return moved(made[path, id], transform)
    root, objects = model("3D/3dmodel.model")
    items, found = root.findall("{*}build/{*}item"), []
    if not 0 < len(items) <= PARTS:
        raise ValueError("it wants %d parts printed. It can be 1 to %d" % (len(items), PARTS))
    for n, i in enumerate(items, 1):
        name = " ".join(objects[i.get("objectid")].get("name", "").split())[:60]         # whoever made the file can have put whole lines there
        found.append((name or "part %d" % n, exact(faces("3D/3dmodel.model", i.get("objectid"), i.get("transform")), MM[root.get("unit", "millimeter")])))
    return found


def moved(faces, transform):
    """transform: where x, y and z go, three numbers for each, and then how far everything moves"""
    if not transform:
        return faces
    m = [float(n) for n in transform.split()]
    x, y, z, by = m[:3], m[3:6], m[6:9], m[9:12]
    to = lambda p: tuple(p[0] * x[k] + p[1] * y[k] + p[2] * z[k] + by[k] for k in range(3))
    way = -1 if sum(a * b for a, b in zip(x, cross((0, 0, 0), y, z))) < 0 else 1        # a mirror turns every face inside out
    return [tuple(map(to, f[::way])) for f in faces]


# checking

def cross(a, b, c):
    """Where the front of a triangle looks, and as long as twice its area"""
    x, y, z, u, v, w = b[0] - a[0], b[1] - a[1], b[2] - a[2], c[0] - a[0], c[1] - a[1], c[2] - a[2]
    return y * w - z * v, z * u - x * w, x * v - y * u


def box(faces):
    """-> its lowest corner, and its size. A triangle that has shrunk to a line or a point can lie anywhere, so it doesn't count."""
    sides = [(min(side), max(side)) for side in zip(*{p for f in faces if len(set(f)) == 3 for p in f})]
    return [low for low, _ in sides], [high - low for low, high in sides]


def ceilings(faces, low):
    """What is flat and looks down, not on the bed, as pieces that hang together -> [(height, area, can a printer span it), ...]"""
    rest = {f for f in faces if f[0][2] == f[1][2] == f[2][2] > low + 0.3 and cross(*f)[2] < 0}
    heights, beyond = {f[0][2] for f in rest}, {}
    for a, b, c in faces if rest else ():
        beyond.update(((p, q), r) for p, q, r in ((a, b, c), (b, c, a), (c, a, b)) if p[2] == q[2] in heights)      # edge -> the third corner of its face
    while rest:
        area, rim, todo = 0, [], [rest.pop()]
        while todo:
            a, b, c = todo.pop()
            area += math.hypot(*cross(a, b, c)) / 2
            for p, q in ((a, b), (b, c), (c, a)):
                r = beyond.get((q, p), (0, 0, math.inf))        # of the face on the other side
                if r[2] != p[2]:
                    rim.append((p, q, r[2] < p[2]))
                elif f := next((f for f in ((q, p, r), (p, r, q), (r, q, p)) if f in rest), None):
                    rest.remove(f)
                    todo.append(f)
        yield a[2], area, spanned(rim)


def spanned(rim, most=6):
    """A printer draws a flat ceiling as straight lines through the air. Is there a direction in which each of them is held at both ends, and none is longer than most mm? rim: the edges of the ceiling, as
    [(a, b, held), ...]. held: a wall goes down from there."""
    ways = collections.Counter()
    for a, b, _ in rim:
        ways[round(math.degrees(math.atan2(b[1] - a[1], b[0] - a[0])) % 90, 1)] += math.dist(a, b)
    for way in (math.radians(edge + turn) for edge, _ in ways.most_common(3) for turn in (0, 45, 90, 135)):
        c, s = math.cos(way), math.sin(way)
        lines = [(a[0] * c + a[1] * s, a[1] * c - a[0] * s, b[0] * c + b[1] * s, b[1] * c - b[0] * s, held) for a, b, held in rim]     # along that direction, and across it
        low, high = min(y for _, y, *_ in lines), max(y for _, y, *_ in lines)
        for i in range(16):
            at = low + (high - low) * (i + 0.5) / 16
            ends = sorted((x + (at - y) / (v - y) * (u - x), held) for x, y, u, v, held in lines if (y > at) != (v > at))
            if any(not (one and other) or to - start > most for (start, one), (to, other) in zip(ends[::2], ends[1::2])):
                break
        else:
            return True
    return False


def report(faces, bed=None):
    low, size = box(faces)
    volume, flat, hanging, lowest = 0, 0, 0, math.inf
    for a, b, c in faces:
        x, y, z = cross(a, b, c)
        twice = math.hypot(x, y, z)                 # its area
        volume += (a[0] * x + a[1] * y + a[2] * z) / 6
        flat += twice < 1e-6
        if z < -0.72 * twice and min(a[2], b[2], c[2]) > low[2] + 0.3 and not a[2] == b[2] == c[2]:        # leans out by more than 46 degrees, and not on the bed
            hanging, lowest = hanging + twice / 2, min(lowest, a[2], b[2], c[2])
    for z, area, held in ceilings(faces, low[2]):
        if not held:
            hanging, lowest = hanging + area, min(lowest, z)
    faces = [f for f in faces if len(set(f)) == 3]
    # On a closed surface every edge has a partner: the triangle next to it goes along it the other way.
    number = {p: i for i, p in enumerate({p for f in faces for p in f})}
    edges = collections.Counter(edge for a, b, c in ([number[p] for p in f] for f in faces) for edge in ((a, b), (b, c), (c, a)))
    odd = sum(abs(n - edges[(b, a)]) for (a, b), n in edges.items() if a < b or (b, a) not in edges)
    shared = sum(n > 1 for (a, b), n in edges.items() if a < b)
    yield "%d triangles, %.2f x %.2f x %.2f mm, from (%.2f, %.2f, %.2f)" % (len(faces), *size, *low)
    if odd:
        yield "NOT CLOSED: %d edges have no partner. A slicer may leave out walls. Mend the part before you hand it over." % odd
    elif volume <= 0:
        yield "INSIDE OUT: the surface is closed, but its triangles are turned the wrong way round."
    elif shared:
        yield "NOT ONE BODY: %d edges belong to more than two triangles. Bodies only touch there, or something is there twice. Let them overlap a little and join them." % shared
    else:
        yield "Closed. %.2f cm3 of plastic if it is printed solid." % (volume / 1000)
    if bed and (size[2] > bed[2] or not any(w <= bed[0] and d <= bed[1] for w, d in (size[:2], size[1::-1]))):
        yield "TOO LARGE: the printer has room for %s mm, and a quarter turn doesn't help. Lay the part another way, or cut it in two." % " x ".join("%g" % side for side in bed if side < math.inf)
    if hanging >= 1:
        yield ("%.0f mm2 hang out by more than 45 degrees, the lowest at z = %.2f. They need a slope, support, or another side down. "
               "Flat ceilings up to 6 mm wide between two walls are fine and don't count here." % (hanging, lowest))
    if flat:
        yield "Triangles without area: %d. A slicer leaves them out, so they do no harm." % flat


# the command line of all scripts here

def mm(text):
    """A length on a printer: 0 to 10 m. With nan, inf or 1e300 the parts would end up nowhere."""
    if not 0 <= float(text) <= 10_000:
        raise ValueError(text)
    return float(text)


def bed(text):
    """220x220x250 -> (220.0, 220.0, 250.0). Without a height nothing is too high."""
    sides = [mm(side) for side in text.lower().split("x")]
    if len(sides) not in (2, 3) or not all(sides):
        raise ValueError(text)
    return (*sides, math.inf)[:3]


def options(doc):
    for stream in (sys.stdout, sys.stderr):
        stream.reconfigure(encoding="utf-8", errors="replace")        # Hardwire reads it like that. The code page that Windows would take has no letters for many names
    ap = argparse.ArgumentParser(usage=doc.split("\n\nCopyright")[0])
    ap.add_argument("files", nargs="+")
    return ap


def main():
    ap, wrong = options(__doc__), []
    ap.add_argument("--bed", type=bed)
    ap.add_argument("--strict", action="store_true")
    a = ap.parse_args()
    for path in a.files:
        found = parts(path)
        for name, faces in found:
            title, lines = path if len(found) == 1 else "%s, %s" % (path, name), list(report(faces, a.bed))
            print("\n".join([title + ":", *lines]), flush=True)         # so that an error comes out after the lines before it
            if any(line.startswith(WRONG) for line in lines):
                wrong.append(title)
    if a.strict and wrong:
        sys.exit("Not ready to print: " + "; ".join(wrong))


if __name__ == "__main__":
    main()
