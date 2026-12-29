"""Say whether an .stl file can be printed: its size, whether its surface is closed, and what hangs in the air.

    python3 stl.py CASE.stl [MORE.stl ...]

Copyright (c) 2026 Keven Crick. SPDX-License-Identifier: MIT"""
import collections
import math
import pathlib
import re
import struct
import sys


def triangles(data):
    """-> [(a, b, c)], each corner as (x, y, z). Corners that differ by less than 0.0001 mm are one."""
    count = struct.unpack_from("<I", data, 80)[0] if len(data) >= 84 else -1
    if len(data) == 84 + 50 * count:
        numbers = [struct.unpack_from("<9f", data, 84 + 50 * i + 12) for i in range(count)]
    else:
        words = [float(x) for row in re.findall(rb"vertex\s+(\S+)\s+(\S+)\s+(\S+)", data) for x in row]
        numbers = [words[i:i + 9] for i in range(0, len(words), 9)]
    if not numbers or any(len(n) != 9 or not all(map(math.isfinite, n)) for n in numbers):
        sys.exit("This is not a whole .stl file.")
    return [tuple(tuple(round(v, 4) + 0.0 for v in n[k:k + 3]) for k in (0, 3, 6)) for n in numbers]


def cross(a, b, c):
    u, v = [b[i] - a[i] for i in range(3)], [c[i] - a[i] for i in range(3)]
    return u[1] * v[2] - u[2] * v[1], u[2] * v[0] - u[0] * v[2], u[0] * v[1] - u[1] * v[0]


def report(faces):
    low, high = [min(p[i] for f in faces for p in f) for i in range(3)], [max(p[i] for f in faces for p in f) for i in range(3)]
    flat = sum(math.hypot(*cross(*f)) < 1e-6 for f in faces)
    faces = [f for f in faces if len(set(f)) == 3]
    # On a closed surface every edge has a partner: the triangle next to it goes along it the other way.
    edges = collections.Counter((f[k], f[(k + 1) % 3]) for f in faces for k in range(3))
    odd = sum(abs(n - edges[(b, a)]) for (a, b), n in edges.items() if a < b or (b, a) not in edges)
    shared = sum(n > 1 for (a, b), n in edges.items() if a < b)
    volume = sum(sum(x * y for x, y in zip(f[0], cross((0, 0, 0), f[1], f[2]))) for f in faces) / 6
    hanging, lowest = 0, math.inf
    for f in faces:
        n = cross(*f)
        size = math.hypot(*n)
        if size and n[2] < -0.72 * size and min(p[2] for p in f) > low[2] + 0.3:       # leans out by more than 46 degrees, and not on the bed
            hanging, lowest = hanging + size / 2, min(lowest, min(p[2] for p in f))
    yield "%d triangles, %.2f x %.2f x %.2f mm, from (%.2f, %.2f, %.2f)" % (len(faces), *(h - l for h, l in zip(high, low)), *low)
    if odd:
        yield "NOT CLOSED: %d edges have no partner. A slicer may leave out walls. Mend the part before you hand it over." % odd
    elif volume <= 0:
        yield "INSIDE OUT: the surface is closed, but its triangles are turned the wrong way round."
    elif shared:
        yield "NOT ONE BODY: %d edges belong to more than two triangles. Bodies only touch there, or something is there twice. Let them overlap a little and join them." % shared
    else:
        yield "Closed. %.2f cm3 of plastic if it is printed solid." % (volume / 1000)
    if hanging >= 1:
        yield "%.0f mm2 hang out by more than 45 degrees, the lowest at z = %.2f. Flat ceilings up to 6 mm wide are fine; the rest needs a slope, support, or another side down." % (hanging, lowest)
    if flat:
        yield "Triangles without area: %d. A slicer leaves them out, so they do no harm." % flat


if __name__ == "__main__":
    if len(sys.argv) < 2:
        sys.exit(__doc__.split("\n\nCopyright")[0])
    for name in sys.argv[1:]:
        print("\n".join([name + ":", *report(triangles(pathlib.Path(name).read_bytes()))]))
