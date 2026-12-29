"""Draw parts from all sides and cut open, so that somebody can look at them before they get printed.

    python3 render.py PART.stl [MORE.3mf ...] --out=SHEET.png [--cut=X,Y,Z]

Ten pictures of each part: from its four sides, from a corner, from above, from below, and three with the near side cut away. Plastic that is cut is orange.
Beside its name each picture says where the axes go: -Y> is to the right, Z^ is up. The numbers are mm. The green line is the bed.
Red is the back of a surface, or an edge that doesn't join two faces. On a part that is closed and turned the right way round nothing is red.
--cut: where to cut, in the numbers of the file. Without it, and where it misses a part, that is the middle.

Copyright (c) 2026 Keven Crick. SPDX-License-Identifier: MIT"""
import collections
import math
import operator
import pathlib
import struct
import sys
import zlib
from math import ceil

from stl import PARTS, WRONG, box, cross, options, parts, report

WIDE, HIGH, COLUMNS, TITLE = 384, 336, 5, 30        # pixels: a picture, how many of them stand beside each other, and the line above those of a part
LEFT, RIGHT, TOP, BOTTOM = 84, 14, 38, 42           # pixels that stay free around the part, for its measures
FINE = 1 << 16                                      # steps of depth in one pixel. They are whole numbers, because range() then fills a row at once
BEND = math.cos(math.radians(20))                   # an edge is drawn where the surface bends more than that
LIGHT = (-0.35, 0.45, 0.82)                         # from above, over the left shoulder of whoever looks at it
SHOWN = 4                                           # parts on a sheet. More would be too small to see

BLACK, WHITE, GREY, GREEN, LINE, ORANGE, RED, SHADE = range(8)       # numbers of the colours. From SHADE on they are those of the part, from dark to light
COLOURS = [(0, 0, 0), (255, 255, 255), (150, 158, 170), (70, 200, 110), (225, 236, 250), (255, 138, 30), (235, 45, 55), *((22 + 2 * i, 30 + 2 * i, 42 + 2 * i) for i in range(64))]
DOTS = [bytes([colour]) for colour in range(256)]

# Five columns of dots for each character from space to _, the top dot in bit 0
LETTERS = bytes.fromhex(
    "000000000000005f00000003000300147f147f14242a7f2a12231308646236495522500000030000001c2241000041221c0014083e081408083e08080040300000080808080800004000002010080402"
    "3e4141413e00427f4000625149494622414949361814127f1027454545393e4949493201611109073649494936264949493e000024000000403400000814224100141414141400412214080201510906"
    "3e415d551e7e0909097e7f494949363e414141227f4141413e7f494949417f090909013e4149493a7f0808087f00417f41002040413f017f081422417f404040407f020c027f7f0408107f3e4141413e"
    "7f090909063e4151215e7f09192946264949493201017f01013f4040403f1f2040201f7f2018207f631408146307087008076151494543007f41410002040810200041417f0004020102044040404040")

SLOPE = math.sqrt(0.5)
# what goes to the right, what goes up, and the axis along which the near side is cut away
VIEWS = {"FRONT": ((1, 0, 0), (0, 0, 1), None), "RIGHT": ((0, 1, 0), (0, 0, 1), None), "BACK": ((-1, 0, 0), (0, 0, 1), None), "LEFT": ((0, -1, 0), (0, 0, 1), None),
         "CORNER": ((SLOPE, SLOPE, 0), (-SLOPE / 2, SLOPE / 2, math.sqrt(0.75)), None), "TOP": ((1, 0, 0), (0, 1, 0), None), "BOTTOM": ((1, 0, 0), (0, -1, 0), None),
         "CUT X": ((0, 1, 0), (0, 0, 1), 0), "CUT Y": ((1, 0, 0), (0, 0, 1), 1), "CUT Z": ((1, 0, 0), (0, 1, 0), 2)}


def dot(a, b):
    return a[0] * b[0] + a[1] * b[1] + a[2] * b[2]


# a part

class Solid:
    """corners: where they are. faces: three of their numbers, and which way the face looks. edges: two of their numbers, where the surface bends, and which way the faces beside it look."""

    def __init__(self, faces):
        self.wrong = next((line.partition(":")[0] for line in report(faces) if line.startswith(WRONG)), "")
        self.low, self.size = box(faces)
        numbers, self.faces, beside = {}, [], collections.defaultdict(list)
        for f in faces:
            x, y, z = cross(*f)
            twice = math.hypot(x, y, z)             # its area
            way = (x / twice, y / twice, z / twice) if twice > 1e-9 else None
            a, b, c = [numbers.setdefault(p, len(numbers)) for p in f]
            for one, other in ((a, b), (b, c), (c, a)):
                beside[(one, other) if one < other else (other, one)].append(way)
            if way:
                self.faces.append((a, b, c, way))
        self.corners = list(numbers)
        self.edges = [(*edge, ways) for edge, ways in beside.items() if len(ways) != 2 or all(ways) and dot(*ways) < BEND]

    def opened(self, axis, at, side):
        """The part without what lies above `at` on this axis or, if side is -1, below it -> (corners, faces, edges). The outline of the cut is among the edges."""
        corners, faces, edges, known = [*self.corners], [], [], {}
        gone = [side * (p[axis] - at) > 0 for p in corners]

        def between(a, b):
            a, b = min(a, b), max(a, b)
            if (a, b) not in known:
                p, q = corners[a], corners[b]
                share = (at - p[axis]) / (q[axis] - p[axis])
                known[a, b] = len(corners)
                corners.append(tuple(u + share * (v - u) for u, v in zip(p, q)))
            return known[a, b]
        for face in self.faces:
            a, b, c, way = face
            away = gone[a] + gone[b] + gone[c]
            if not away:
                faces.append(face)
            elif away < 3:
                left, cut = [], []
                for one, other in ((a, b), (b, c), (c, a)):
                    if not gone[one]:
                        left.append(one)
                    if gone[one] != gone[other]:
                        cut.append(between(one, other))
                        left.append(cut[-1])
                faces += [(left[0], b, c, way) for b, c in zip(left[1:], left[2:])]
                edges.append((*cut, ()))
        edges += [(between(a, b) if gone[a] else a, between(a, b) if gone[b] else b, ways) for a, b, ways in self.edges if not (gone[a] and gone[b])]
        return corners, faces, edges


def pieces(faces):
    """One file can hold bodies that lie beside each other, such as a case and its lid -> [the faces of each]. What is within the reach of another one stays with it."""
    faces = [f for f in faces if len(set(f)) == 3]  # what has shrunk to a line or a point is no body
    first, bodies = {}, collections.defaultdict(list)

    def top(p):
        while first.setdefault(p, p) != p:
            first[p] = p = first[first[p]]
        return p
    for a, b, c in faces:
        first[top(b)] = first[top(c)] = top(a)
    for f in faces:
        bodies[top(f[0])].append(f)
    found, before = list(bodies.values()), None
    if len(found) > PARTS:                          # nobody looks at that many one by one, and to compare each with each would take hours
        return [faces]
    while len(found) != before:
        before, groups = len(found), []
        for some in found:
            low, size = box(some)
            for low2, size2, others in groups:
                if all(a <= b + t and b <= a + s for a, s, b, t in zip(low, size, low2, size2)):
                    others += some
                    break
            else:
                groups.append((low, size, some))
        found = [some for _, _, some in groups]
    return found


# a picture: the number of a colour for each pixel, row by row

def draw(solid, name, cut):
    right, up, axis = VIEWS[name]
    near = cross((0, 0, 0), right, up)              # the way to whoever looks at it
    corners, faces, edges = (solid.corners, solid.faces, solid.edges) if axis is None else solid.opened(axis, cut[axis], near[axis])
    (a, b, c), (d, e, f), (g, h, i) = right, up, near
    seen = [(a * x + b * y + c * z, d * x + e * y + f * z, g * x + h * y + i * z) for x, y, z in corners]
    low, high = [[f(side) for side in zip(*seen)] for f in (min, max)]
    wide, tall, deep = [max(h - l, 1e-6) for h, l in zip(high, low)]
    scale = min((WIDE - LEFT - RIGHT) / wide, (HIGH - TOP - BOTTOM) / tall)
    x0, y0 = (WIDE + LEFT - RIGHT - scale * wide) / 2, (HIGH + TOP - BOTTOM - scale * tall) / 2
    spots = [(x0 + scale * (x - low[0]), y0 + scale * (high[1] - y), scale * (z - low[2])) for x, y, z in seen]
    light, todo = [dot(LIGHT, ways) for ways in zip(right, up, near)], []
    for a, b, c, way in faces:
        turned = dot(way, near)
        if turned > 0:                              # of faces that look straight at you, the nearest is the lightest
            bright = (0.25 + 0.75 * max(0, dot(way, light))) * (0.5 + 0.5 * spots[a][2] / (scale * deep) if turned > 0.9999 else 1)
            colour = SHADE + int(63 * bright)
        elif axis is not None:                      # whoever sees the back of a surface looks through plastic, and that begins at the cut
            colour = ORANGE
        elif solid.wrong:
            colour = RED
        else:
            continue
        top, middle, bottom = spots[a], spots[b], spots[c]
        if top[1] > middle[1]:
            top, middle = middle, top
        if middle[1] > bottom[1]:
            middle, bottom = bottom, middle
        if top[1] > middle[1]:
            top, middle = middle, top
        if ceil(top[1] - 0.5) < ceil(bottom[1] - 0.5):          # else it lies between two rows
            todo.append((max(top[2], middle[2], bottom[2]), colour, top, middle, bottom))
    todo.sort(key=operator.itemgetter(0), reverse=True)        # the nearest first, because most of the others are then hidden
    pixels, depth = bytearray(WIDE * HIGH), [-FINE] * (WIDE * HIGH)
    for _, colour, top, middle, bottom in todo:
        fill(pixels, depth, colour, top, middle, bottom)
    if axis is not None:
        plane = int(FINE * scale * (near[axis] * cut[axis] - low[2]))
        depth = [plane if colour == ORANGE else z for colour, z in zip(pixels, depth)]
    for a, b, ways in edges:
        if len(ways) != 2 or solid.wrong or dot(ways[0], near) > 0 or dot(ways[1], near) > 0:           # else it is on the far side
            line(pixels, depth, spots[a], spots[b], RED if len(ways) not in (0, 2) else LINE)

    title = name if axis is None else "%s=%.1f" % (name, cut[axis])
    write(pixels, WIDE, title, 10, 16, WHITE, 0)
    if name == "CORNER":                            # nothing in it has its true length
        return pixels
    write(pixels, WIDE, " ".join("-"[:min(way) < 0] + "XYZ"[[*map(abs, way)].index(1)] + arrow for way, arrow in ((right, ">"), (up, "^"))), WIDE - 10, 16, GREY, 1)
    x1, y1 = x0 + scale * wide, y0 + scale * tall
    if up[2]:
        stroke(pixels, x0 - 12, y1 + 1, x1 + 12, y1 + 1, GREEN)
    for ends in ((x0, y1 + 12, x1, y1 + 12), (x0, y1 + 8, x0, y1 + 16), (x1, y1 + 8, x1, y1 + 16), (x0 - 16, y0, x0 - 16, y1), (x0 - 20, y0, x0 - 12, y0), (x0 - 20, y1, x0 - 12, y1)):
        stroke(pixels, *ends, GREY)
    write(pixels, WIDE, "%.1f" % wide, (x0 + x1) / 2, y1 + 27, WHITE)
    write(pixels, WIDE, "%.1f" % tall, x0 - 22, (y0 + y1) / 2, WHITE, 1)
    return pixels


def fill(pixels, depth, colour, top, middle, bottom):
    """A triangle, where nothing is nearer. A pixel belongs to it if its middle does."""
    (x0, y0, z0), (x1, y1, z1), (x2, y2, z2) = top, middle, bottom
    twice = (x1 - x0) * (y2 - y0) - (x2 - x0) * (y1 - y0)
    if not twice:
        return
    across, down = ((z1 - z0) * (y2 - y0) - (z2 - z0) * (y1 - y0)) / twice, ((x1 - x0) * (z2 - z0) - (x2 - x0) * (z1 - z0)) / twice
    step, long = int(FINE * across), (x2 - x0) / (y2 - y0)
    upper, lower = (x1 - x0) / (y1 - y0) if y1 > y0 else 0, (x2 - x1) / (y2 - y1) if y2 > y1 else 0
    for row in range(ceil(y0 - 0.5), ceil(y2 - 0.5)):
        y = row + 0.5
        a, b = x0 + (y - y0) * long, x0 + (y - y0) * upper if y < y1 else x1 + (y - y1) * lower
        i, j = (ceil(a - 0.5), ceil(b - 0.5)) if a < b else (ceil(b - 0.5), ceil(a - 0.5))
        if i >= j:
            continue
        z, n = int(FINE * (z0 + across * (i + 0.5 - x0) + down * (y - y0))), j - i
        i, j = i + row * WIDE, j + row * WIDE
        if n > 6:                                   # whole rows at once, where all of it is hidden or nothing is
            there, last = depth[i:j], z + step * (n - 1)
            low, high = (z, last) if step > 0 else (last, z)
            if there[0] >= high and min(there) >= high:
                continue
            if there[0] < low and max(there) < low:
                depth[i:j] = range(z, last + step, step) if step else [z] * n
                pixels[i:j] = DOTS[colour] * n
                continue
        for k in range(i, j):
            if z > depth[k]:
                depth[k], pixels[k] = z, colour
            z += step


def line(pixels, depth, one, other, colour):
    """An edge, where nothing hides it. It may lie up to 1.5 pixels deeper than what is there, because it seldom goes through the middle of a pixel."""
    (x, y, z), (x1, y1, z1) = one, other
    n = int(max(abs(x1 - x), abs(y1 - y))) + 1
    dx, dy, dz, z = (x1 - x) / n, (y1 - y) / n, FINE * (z1 - z) / n, FINE * (z + 1.5)
    for s in range(n + 1):
        k = int(y + s * dy) * WIDE + int(x + s * dx)
        if z + s * dz > depth[k]:
            pixels[k] = colour


def stroke(pixels, x0, y0, x1, y1, colour):
    """A line to the right or down, over everything"""
    for row in range(int(y0), int(y1) + 1):
        pixels[row * WIDE + int(x0):row * WIDE + int(x1) + 1] = DOTS[colour] * (int(x1) - int(x0) + 1)


def write(pixels, wide, text, x, y, colour, share=0.5):
    """share: how much of the text lies to the left of x. Its middle is at y."""
    x, y = int(x - share * (12 * len(text) - 2)), int(y) - 7
    for i, letter in enumerate(text.upper()):
        at = 5 * (ord(letter) - 32) if " " <= letter <= "_" else 5 * 31
        for column, dots in enumerate(LETTERS[at:at + 5]):
            for row in range(14):
                if dots >> row // 2 & 1:
                    k = (y + row) * wide + x + 12 * i + 2 * column
                    pixels[k:k + 2] = DOTS[colour] * 2


def png(rows):
    def chunk(kind, data):
        return struct.pack(">I", len(data)) + kind + data + struct.pack(">I", zlib.crc32(kind + data))
    head = struct.pack(">2I5B", len(rows[0]), len(rows), 8, 3, 0, 0, 0)        # 8 bits for each pixel, which are the number of a colour
    return b"\x89PNG\r\n\x1a\n" + chunk(b"IHDR", head) + chunk(b"PLTE", bytes(v for colour in COLOURS for v in colour)) + chunk(b"IDAT", zlib.compress(b"".join(b"\0" + row for row in rows))) + chunk(b"IEND", b"")


def point(text):
    x, y, z = map(float, text.split(","))
    return x, y, z


def main():
    ap, solids, rows = options(__doc__), [], []
    ap.add_argument("--out", type=pathlib.Path, required=True)
    ap.add_argument("--cut", type=point)
    a = ap.parse_args()
    for path in a.files:
        for name, faces in parts(path):
            some = sorted((solid for solid in map(Solid, pieces(faces)) if solid.faces), key=lambda solid: -math.prod(solid.size))
            solids += [(name if len(some) == 1 else "%s %d/%d" % (name, i, len(some)), solid) for i, solid in enumerate(some, 1)]
    for name, solid in solids[:SHOWN]:
        middle = [l + s / 2 for l, s in zip(solid.low, solid.size)]
        cut = [c if l < c < l + s else m for c, l, s, m in zip(a.cut or middle, solid.low, solid.size, middle)]
        title, wide = bytearray(COLUMNS * WIDE * TITLE), COLUMNS * WIDE
        write(title, wide, "%s  %.1f X %.1f X %.1f MM" % (name[:40], *solid.size), 10, 18, WHITE, 0)
        write(title, wide, solid.wrong, wide - 10, 18, RED, 1)
        pictures = [draw(solid, view, cut) for view in VIEWS]
        rows += [title[k:k + wide] for k in range(0, len(title), wide)]
        rows += [b"".join(p[k:k + WIDE] for p in pictures[i:i + COLUMNS]) for i in range(0, len(pictures), COLUMNS) for k in range(0, WIDE * HIGH, WIDE)]
    a.out.write_bytes(png(rows))
    print("%s: %d x %d pixels, %s" % (a.out, len(rows[0]), len(rows), ", ".join(name for name, _ in solids[:SHOWN])))
    for name, solid in solids[SHOWN:]:
        print("Not drawn: %s, %.2f x %.2f x %.2f mm, from (%.2f, %.2f, %.2f)" % (name, *solid.size, *solid.low))


if __name__ == "__main__":
    main()
