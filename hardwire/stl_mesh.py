"""The same STL reader for a part in the wiring plan and the print checks in the enclosure skill.

Copyright (c) 2026 Keven Crick. SPDX-License-Identifier: MIT"""
import math
import re
import struct

LARGEST = 24 << 20
MOST = 500_000
NUMBER = rb"([-+]?(?:\d+(?:\.\d*)?|\.\d+)(?:[eE][-+]?\d+)?)\s+"
FACET = re.compile(rb"facet\s+normal\s+" + NUMBER * 3 + rb"outer\s+loop\s+" + (rb"vertex\s+" + NUMBER * 3) * 3 + rb"endloop\s+endfacet\s+", re.I)
SOLID = re.compile(rb"solid\b[^\r\n]*[\r\n]\s*", re.I)
END = re.compile(rb"endsolid\b[^\r\n]*\s*", re.I)


def triangles(data, most):
    """Nine coordinates per face, without rounding or keeping a second copy of the file."""
    count = struct.unpack_from("<I", data, 80)[0] if len(data) >= 84 else -1
    if len(data) == 84 + 50 * count:                # even a binary file can begin with 'solid'
        if count > most:
            raise ValueError("it has more than %d triangles" % most)
        yield from struct.iter_unpack("<12x9f2x", memoryview(data)[84:])
        return
    at, count = re.match(rb"\s*", data).end(), 0
    while start := SOLID.match(data, at):
        at = start.end()
        while face := FACET.match(data, at):
            at, count = face.end(), count + 1
            if count > most:
                raise ValueError("it has more than %d triangles" % most)
            yield tuple(map(float, face.groups()[3:]))
        end = END.match(data, at)
        if not end:
            break
        at = end.end()
        if at == len(data):
            return
    raise ValueError("it is not a whole STL file")


def part_box(path):
    """The two corners and the size in mm, in the axes of the file."""
    with path.open("rb") as source:
        data = source.read(LARGEST + 1)
    if len(data) > LARGEST:
        raise ValueError("it is larger than 24 MiB")
    low, high = [math.inf] * 3, [-math.inf] * 3
    for face in triangles(data, MOST):
        for i, n in enumerate(face):
            if not math.isfinite(n):
                raise ValueError("a corner has no finite position")
            k = i % 3
            if n < low[k]:
                low[k] = n
            if n > high[k]:
                high[k] = n
    size = [b - a for a, b in zip(low, high)]
    if not all(0 < side <= 1000 for side in size):
        raise ValueError("the part needs a width, depth and height, each at most 1000 mm")
    return {"min": low, "max": high, "size": size}
