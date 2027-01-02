"""Pictures that need no page: the wiring plan, 3D models and parts, for an agent in a terminal, on a server or in another program.

Python draws them by itself, so they work on every computer. Only for the wiring in 3D it borrows a browser, if there is one with the engine of Chrome. That runs the
3D view of the page out of sight. If anything goes wrong there, the diagram takes its place, and a note says why.

Copyright (c) 2026 Keven Crick. SPDX-License-Identifier: MIT"""
from __future__ import annotations

import base64
import collections
import http.server
import json
import math
import os
import pathlib
import re
import secrets
import struct
import subprocess
import sys
import tempfile
import textwrap
import threading
import time
import unicodedata
import urllib.parse
import zlib

from . import adapters, inventory, probe, programs, wiring
from .contract import Refused, is_far
from .media import picture

HERE = pathlib.Path(__file__).parent
STATIC, SHEET = HERE / "static", HERE / "skills" / "print3d-enclosure" / "render.py"
FIELDS = {"wiring": {"mode"}, "model": {"path"}, "parts": {"query", "ids"}}
MOST_PARTS, MOST_PROBLEMS = 24, 6                   # on one picture


def render(call):
    """The verb"""
    target = call.args["target"]
    for field in call.args.keys() - {"target"} - FIELDS[target]:
        raise Refused("invalid_arguments", "%s doesn't go with target %s." % (field, target), problems=[{"field": field, "message": "goes with another target"}])
    if target != "parts" and not call.folder:
        raise Refused("no_folder", "This looks into a project folder. Open a chat first.")
    return {"wiring": of_wiring, "model": of_model, "parts": of_parts}[target](call)


def shown(data):
    return {"png": base64.b64encode(data).decode()}


# ---- Paper and ink -------------------------------------------------------------------------

WIRES = {"black": "2c2e33", "brown": "7b4a2b", "red": "dc3440", "orange": "ec8a2c", "yellow": "ecc92f", "green": "2fae63", "blue": "3a86e0", "purple": "9163c4", "gray": "8d9299", "white": "eceef0"}      # as in netlist.js
INKS = {"paper": "f4f5f7", "card": "ffffff", "text": "181b21", "soft": "626a76", "line": "c9ced6", "rim": "4a505a", "head": "e6e9ee", "pcb": "1d5c48", "blue pcb": "23497c", "screen": "0d1016", "glow": "58b7e6",
        "gold": "d9ac45", "metal": "aeb5bf", "plastic": "3b414b", "bread": "e9e6dc", "error": "c01f30", "warning": "9a5b00", "ok": "1c7a48", **{"wire " + k: v for k, v in WIRES.items()}}
NUMBER = {name: i for i, name in enumerate(INKS)}

# Five columns of dots for each character from space to ~, the top dot in bit 0
LETTERS = bytes.fromhex(
    "000000000000005f00000003000300147f147f14242a7f2a12231308646236495522500000030000001c2241000041221c0014083e081408083e08080040300000080808080800004000002010080402"
    "3e4141413e00427f4000625149494622414949361814127f1027454545393e4949493201611109073649494936264949493e000024000000403400000814224100141414141400412214080201510906"
    "3e415d551e7e0909097e7f494949363e414141227f4141413e7f494949417f090909013e4149493a7f0808087f00417f41002040413f017f081422417f404040407f020c027f7f0408107f3e4141413e"
    "7f090909063e4151215e7f09192946264949493201017f01013f4040403f1f2040201f7f2018207f631408146307087008076151494543007f41410002040810200041417f0004020102044040404040"
    "000102040020545454787f484444383844444420384444487f3854545418087e0901020c5252523e7f0804047800447d40002040443d007f1028440000417f40007c041804787c080404783844444438"
    "7c14141408081414187c7c080404084854545420043f4440203c4040207c1c2040201c3c4030403c44281028440c5050503c4464544c44000836410000007f000000413608000804081008")
SAID = str.maketrans({"\u03a9": "ohm", "\u2126": "ohm", "\u00b5": "u", "\u03bc": "u", "\u00d7": "x", "\u00b0": " deg ", "\u2013": "-", "\u2014": "-", "\u2212": "-", "\u00b7": "-", "\u2019": "'", "\u2018": "'", "\u201c": '"', "\u201d": '"', "\u2026": "..."})


def plain(text):
    """The text in the letters that we can draw"""
    text = "".join(c for c in unicodedata.normalize("NFKD", str(text).translate(SAID)) if not unicodedata.combining(c))
    return " ".join("".join(c if " " <= c <= "~" else "?" for c in text).split())


def cut(text, most):
    text = plain(text)
    return text if len(text) <= most else text[:max(1, most - 2)].rstrip() + ".."


class Canvas:
    """One byte for each pixel: the number of its colour. Whole rows are filled at once, so it is quick, and the file gets small."""

    def __init__(self, wide, high):
        self.wide, self.high = int(wide), int(high)
        self.rows = [bytearray([NUMBER["paper"]]) * self.wide for _ in range(self.high)]

    def box(self, x0, y0, x1, y1, ink):
        x0, y0, x1, y1 = max(0, round(x0)), max(0, round(y0)), min(self.wide, round(x1)), min(self.high, round(y1))
        if x1 > x0:
            dots = bytes([NUMBER[ink]]) * (x1 - x0)
            for row in self.rows[y0:y1]:
                row[x0:x1] = dots

    def panel(self, x0, y0, x1, y1, ink, edge=None, r=8, thick=2):
        """A box with round corners"""
        for off, colour in ([(0, edge), (thick, ink)] if edge else [(0, ink)]):
            left, top, right, bottom, curve = x0 + off, y0 + off, x1 - off, y1 - off, max(0, r - off)
            for y in range(round(top), round(bottom)):
                into = max(0, curve - min(y + 0.5 - top, bottom - y - 0.5))
                inset = curve - math.sqrt(max(0, curve * curve - into * into))
                self.box(left + inset, y, right - inset, y + 1, colour)

    def disc(self, x, y, r, ink):
        for dy in range(-int(r), int(r) + 1):
            half = math.sqrt(max(0, (r + 0.3) ** 2 - dy * dy))
            self.box(x - half, y + dy, x + half + 1, y + dy + 1, ink)

    def text(self, x, y, words, ink="text", size=2, share=0):
        """y: its top. share: how much of it lies to the left of x -> how wide it is"""
        words, dots = plain(words), bytes([NUMBER[ink]]) * size
        wide = 6 * size * len(words) - size
        x, y = round(x - share * wide), round(y)
        for i, letter in enumerate(words):
            at = 5 * (ord(letter) - 32)
            for column, bits in enumerate(LETTERS[at:at + 5]):
                left = x + (6 * i + column) * size
                if 0 <= left <= self.wide - size:
                    for n in range(7):
                        if bits >> n & 1:
                            for row in self.rows[max(0, y + n * size):max(0, y + (n + 1) * size)]:
                                row[left:left + size] = dots
        return wide

    def png(self):
        chunk = lambda kind, data: struct.pack(">I", len(data)) + kind + data + struct.pack(">I", zlib.crc32(kind + data))
        return b"".join([b"\x89PNG\r\n\x1a\n", chunk(b"IHDR", struct.pack(">2I5B", self.wide, self.high, 8, 3, 0, 0, 0)), chunk(b"PLTE", bytes.fromhex("".join(INKS.values()))),
                         chunk(b"IDAT", zlib.compress(b"".join(b"\0" + row for row in self.rows), 9)), chunk(b"IEND", b"")])


def sketch(c, part, x, y, w, h):
    """The part from above, as large as there is room: its outline, pins, screw holes, USB sockets and screen"""
    kind, (wide, deep) = part.kind, part.size or (22, 16)
    scale = min(w / wide, h / deep)
    left, top = x + (w - scale * wide) / 2, y + (h - scale * deep) / 2
    at = lambda u, v: (left + scale * u, top + scale * v)
    for _, u, v, side in part.sockets:
        (px, py), across, along = at(wide / 2 if u is None else u, v), 4.5 * scale, 3.6 * scale
        dx, dy = (along, across) if side in ("left", "right") else (across, along)
        c.panel(px - dx, py - dy, px + dx, py + dy, "metal", "rim", 3, 1)
    c.panel(left, top, left + scale * wide, top + scale * deep, {"board": "pcb", "breadboard": "bread", "small": "bread", "power": "plastic", "input": "plastic", "output": "plastic"}.get(kind, "blue pcb"), "rim", 5, 1)
    if kind == "display" or part.type.get("screen"):
        c.panel(left + scale * wide * 0.12, top + scale * deep * 0.2, left + scale * wide * 0.88, top + scale * deep * 0.84, "screen", None, 3)
        c.box(left + scale * wide * 0.2, top + scale * deep * 0.34, left + scale * wide * 0.56, top + scale * deep * 0.34 + 3, "glow")
        c.box(left + scale * wide * 0.2, top + scale * deep * 0.5, left + scale * wide * 0.74, top + scale * deep * 0.5 + 3, "glow")
    holes = part.type.get("holes", ())
    for u, v, d in holes.get(part.row.get("size"), ()) if isinstance(holes, dict) else holes:
        c.disc(*at(u, v), max(1, scale * d / 2), "paper")
    r = max(1, min(3, 0.55 * scale))
    for spot in filter(None, part.places.values()):
        px, py = at(*spot)
        c.box(px - r, py - r, px + r, py + r, "rim" if kind == "breadboard" else "gold")


# ---- The wiring ----------------------------------------------------------------------------

# what a signal does -> the usual colour of its wire, the first that fits. The same as CARRIES and OTHERS in netlist.js
USUAL = [("i2c-sda", "blue"), ("i2c-scl", "yellow"), ("spi-sck", "yellow"), ("spi-mosi", "green"), ("spi-miso", "white"), ("spi-cs", "gray"), ("i2s-sck", "yellow"), ("i2s-ws", "purple"), ("uart-rx", "green"), ("uart-tx", "white")]
OTHERS = ["green", "white", "blue", "yellow", "gray", "brown", "purple"]
EDGE, SIDE, MIDDLE, ROW, HEAD, LANE, GAP = 30, 372, 300, 26, 74, 14, 26      # pixels: the margin, how wide a part and the board are, a pin, the head of a part, from wire to wire, between two parts

Net = collections.namedtuple("Net", "name colour pins kind")      # kind: supply, ground, signal, or error for a wire that must not be there


def in_cable(t):
    """{pin of a board: the colour that its wire has in the cable for this board}, for the pins that are only in a socket for one"""
    rows = [(names.split(), more not in ([], [wiring.PITCH]) and "battery" not in more) for _, _, _, names, *more in t["rows"]] if "cable_colors" in t else []
    others = {pin for names, takes_cable in rows if not takes_cable for pin in names}
    return {pin: colour for names, takes_cable in rows if takes_cable for pin, colour in zip(names if names[0] == "GND" else names[::-1], t["cable_colors"].split()) if pin not in others}


def switched(c, net):
    """The volts on a net over which a part gets its power, but only through contacts or a diode, or None. The same as switched() in netlist.js"""
    def feeds(at, been):
        on = [c.nets.root((id, "K")) for id, pin in c.net.get(at, ()) if pin == "A" and c.parts[id].drops] + [other for _, other, ohms, lost in c.ways.get(at, ()) if ohms == wiring.CLOSED and not lost]
        return any(c.role(n) == "power" for n in c.net.get(at, ())) or any(feeds(other, been | {other}) for other in on if other not in been and other not in c.levels)

    def comes(at, been):
        for _, other, ohms, lost in c.ways.get(at, ()):
            if ohms == wiring.CLOSED and other not in been:
                volts = c.levels[other][0] if other in c.levels else comes(other, been | {other})
                if volts and volts > lost:
                    return round(volts - lost, 3)

    return None if any(c.role(n) == "io" for n in c.net[net]) or not feeds(net, {net}) else comes(net, {net})


def colours(c):
    """{net: the colour of its wires}, by the rules of describe() in netlist.js. So an agent that looks at this picture means the same wire as the guide and the 3D view"""
    cables = {id: in_cable(part.type) for id, part in c.parts.items()}
    wires = []                                      # (its net, its colour if the plan or a cable says that)
    for wire in c.plan["wires"]:
        ends = [wiring.node(wire[k]) for k in ("from", "to")]
        wires.append((c.nets.root(ends[0]), wire.get("color") or next((cables[id][pin] for id, pin in ends if pin in cables[id]), None)))
    supplies = sorted({c.levels[net][0] for net, _ in wires if net in c.levels and c.levels[net][0] > 0})
    wired = {net for net, _ in wires}
    wires += [(net, None) for net in c.net if net not in wired]         # last, what only meets in a breadboard
    paths, along = wiring.Groups(), collections.defaultdict(list)        # a signal goes on through a diode, too
    paths.up.update(c.signals.up)
    for part in c.parts.values():
        ends = [c.nets.root((part.id, pin)) for pin in "AK"] if part.drops else ()
        if ends and not c.levels.keys() & {*ends}:
            paths.join(*ends)
    for net, nodes in c.net.items():
        along[paths.root(net)] += nodes
    users = {net: c.users(along[paths.root(net)]) for net, _ in wires}

    def normal(net):
        volts = c.levels[net][0] if net in c.levels else switched(c, net)
        if volts is not None:
            return "black" if not volts else "blue" if volts < 0 else "orange" if supplies[1:] and volts == supplies[0] else "red"
        return next((colour for role, colour in USUAL if any(c.role(n) == role for n in users[net])), None)

    usual, said, turns, taken = {net: normal(net) for net in users}, {}, {}, collections.defaultdict(set)
    for net, own in wires:
        if own:
            said.setdefault(net, own)
        for id, _ in users[net]:
            taken[id].add(own or usual[net])
    for net, own in wires:
        signal = paths.root(net)
        if not (own or usual[net] or signal in turns):
            order = [OTHERS[(len(turns) + i) % len(OTHERS)] for i in range(len(OTHERS))]
            turns[signal] = next((colour for colour in order if not any(colour in taken[id] for id, _ in users[net])), order[0])
            for id, _ in users[net]:
                taken[id].add(turns[signal])
    return {net: said.get(net) or usual[net] or turns[paths.root(net)] for net in users}


def nets(plan):
    """-> (the circuit, what copper joins: a Net each). A breadboard only joins, so it isn't among the pins."""
    c, found = wiring.Circuit(plan), []
    colour = colours(c)
    for root, nodes in c.net.items():
        pins = [n for n in nodes if c.parts[n[0]].kind != "breadboard"]
        if len(pins) < 2:
            continue
        level = c.level(root)
        first = next((n for n in pins if c.parts[n[0]].kind == "board"), pins[0])
        if level:
            kind, name = "supply" if level[0] else "ground", level[1][1]
        else:
            kind, name = "signal", first[1]
        found.append(Net(name, colour[root], pins, kind))
    for wire in plan["wires"]:
        ends = [wiring.node(wire[k]) for k in ("from", "to")]
        if c.nets.root(ends[0]) != c.nets.root(ends[1]) and all(c.parts[n[0]].kind != "breadboard" for n in ends):       # a short circuit. Whoever looks at this has to see it
            found.append(Net("must not be joined", "red", ends, "error"))
    return c, found


def what_is(part):
    """A line about a part: its chip and its settings"""
    row, t = part.row, part.type
    words = [t.get("chip") if t.get("chip") != t["name"] else None, row.get("value"), row.get("size"), row.get("color"), "%d pixels" % row["count"] if "count" in row else None, "I2C %s" % row["address"] if "address" in row else None]
    return ", ".join(str(w) for w in words if w and str(w) != row.get("name"))


def diagram(plan, problems):
    """-> (PNG, the nets). The board stands in the middle, with a row for each pin in use, and the parts beside it. Every net has a lane of its own from top to bottom, and every pin a height of its own.
    So wires can cross, but never lie on each other."""
    c, all = nets(plan)
    parts = [p for p in c.parts.values() if p.kind != "breadboard"]
    used = {p.id: [pin for pin in p.roles if any((p.id, pin) in net.pins for net in all)] for p in parts}
    middle = max(parts, key=lambda p: (p.kind == "board", len(used[p.id])), default=None)
    others = [p for p in parts if p is not middle]
    tall = lambda p: HEAD + ROW * max(1, len(used[p.id])) + 12

    # which side: parts that are wired to each other without the board stay together, and the sides get about as high as each other
    together = wiring.Groups()
    for net in all:
        ids = [id for id, _ in net.pins]
        if middle and middle.id not in ids:
            for id in ids[1:]:
                together.join(ids[0], id)
    bunches = collections.defaultdict(list)
    for p in others:
        bunches[together.root(p.id)].append(p)
    sides, high = {-1: [], 1: []}, {-1: 0, 1: 0}
    alone = sum(tall(p) + GAP for p in others) <= 760
    for bunch in sorted(bunches.values(), key=lambda b: -sum(map(tall, b))):
        side = 1 if alone or high[1] <= high[-1] else -1
        sides[side] += bunch
        high[side] += sum(tall(p) + GAP for p in bunch)
    of = {p.id: side for side, some in sides.items() for p in some}
    lanes = {side: [net for net in all if any(of.get(id) == side for id, _ in net.pins)] for side in sides}
    room = {side: 2 * 24 + LANE * max(6, len(lanes[side])) if sides[side] else 0 for side in sides}

    title = cut(plan.get("title") or "Wiring", 60)
    said = [(p["level"], line) for p in problems[:MOST_PROBLEMS] for line in textwrap.wrap("%s: %s" % (p["level"], plain(p["message"])), 100, subsequent_indent="  ")]
    if problems[MOST_PROBLEMS:]:
        said.append(("warning", "and %d more" % (len(problems) - MOST_PROBLEMS)))
    top, block = 112, 150 + ROW * len(used[middle.id]) if middle else 60
    body = max(high[-1], high[1], block)
    wide = max(2 * EDGE + sum(SIDE + room[side] for side in sides if sides[side]) + MIDDLE, 2 * EDGE + 12 * max([len(line) for _, line in said], default=0), 760)
    canvas = Canvas(wide, top + body + EDGE + (24 + 22 * len(said) if said else 0))
    x0 = (wide - sum(SIDE + room[side] for side in sides if sides[side]) - MIDDLE) / 2 + (SIDE + room[-1] if sides[-1] else 0)
    edge = {-1: x0, 1: x0 + MIDDLE}                 # where the wires leave the board

    # where each pin is
    spot, peers = {}, collections.defaultdict(list)
    for net in all:
        for pin in net.pins:
            peers[pin] += [n for n in net.pins if n != pin]
    corner = {}
    for side, some in sides.items():
        y = top + (body - high[side] + GAP) / 2
        for p in some:
            corner[p.id] = (edge[side] + side * room[side] - (SIDE if side < 0 else 0), y)
            for i, pin in enumerate(used[p.id]):
                spot[p.id, pin] = y + HEAD + ROW * (i + 0.5)
            y += tall(p) + GAP
    if middle:
        kinds = {pin: next(net.kind for net in all if (middle.id, pin) in net.pins) for pin in used[middle.id]}
        mean = lambda pin: sum(ys) / len(ys) if (ys := [spot[n] for n in peers[middle.id, pin] if n in spot]) else 0
        order = sorted(used[middle.id], key=lambda pin: ({"supply": 0, "ground": 2}.get(kinds[pin], 1), mean(pin)))      # so that few wires cross
        y0 = top + (body - block) / 2
        for i, pin in enumerate(order):
            spot[middle.id, pin] = y0 + 138 + ROW * (i + 0.5)

    # the wires. Ground and supplies go to many parts, so they lie next to those
    for side in sides:
        def rank(net):
            ours = [spot[n] for n in net.pins if middle and n[0] == middle.id]
            theirs = [spot[n] for n in net.pins if of.get(n[0]) == side]
            begin, end = (ours or theirs)[0], sum(theirs) / len(theirs)
            return {"signal": 0, "error": 0, "supply": 1, "ground": 2}[net.kind], end > begin, -begin if end > begin else begin
        for i, net in enumerate(sorted(lanes[side], key=rank)):
            x, near = edge[side] + side * (24 + LANE * (i + 0.5)), edge[side]
            far = edge[side] + side * room[side]
            ys = [(spot[n], near) for n in net.pins if middle and n[0] == middle.id] + [(spot[n], far) for n in net.pins if of.get(n[0]) == side]
            low, last = min(y for y, _ in ys), max(y for y, _ in ys)
            for half, ink in ((5, "paper"), (3, "error" if net.kind == "error" else "rim"), (2, "wire " + net.colour)):       # the paper around it shows which of two wires that cross goes on top
                canvas.box(x - half, low - half, x + half, last + half, ink)
                for y, end in ys:
                    canvas.box(min(x, end), y - half, max(x, end), y + half, ink)
            for y, _ in ys:
                if low < y < last or sum(1 for other, _ in ys if other == y) > 1:
                    canvas.disc(x, y, 5, "rim")
                    canvas.disc(x, y, 3, "wire " + net.colour)

    # the parts, over the ends of the wires
    colour = {n: net.colour for net in all for n in net.pins}
    called = lambda n: n[1] if middle and n[0] == middle.id else "%s:%s" % n
    for side, some in sides.items():
        for p in some:
            x, y = corner[p.id]
            canvas.panel(x, y, x + SIDE, y + tall(p), "card", "line", 10)
            canvas.panel(x + 2, y + 2, x + SIDE - 2, y + HEAD - 12, "head", None, 8)
            sketch(canvas, p, x + SIDE - 82, y + 8, 70, HEAD - 28)
            canvas.text(x + 14, y + 12, cut(p.row.get("name") or p.type["name"], 22))
            canvas.text(x + 14, y + 36, cut("%s: %s" % (p.id, what_is(p)) if what_is(p) else p.id, 22), "soft")
            if not used[p.id]:
                canvas.text(x + 14, y + HEAD, "not wired to anything yet", "warning")
            for pin in used[p.id]:
                n, near, away = (p.id, pin), x if side > 0 else x + SIDE, x + SIDE - 14 if side > 0 else x + 14
                canvas.disc(near, spot[n], 6, "rim")
                canvas.disc(near, spot[n], 4, "wire " + colour[n])
                width = canvas.text(near + side * 14, spot[n] - 7, cut(pin, 12), share=0 if side > 0 else 1)
                home = sorted(peers[n], key=lambda m: not (middle and m[0] == middle.id))
                canvas.text(away, spot[n] - 7, cut(called(home[0]) + (" +%d" % (len(home) - 1) if home[1:] and home[0][0] != getattr(middle, "id", None) else ""), int((SIDE - 46 - width) / 12)), "soft", share=1 if side > 0 else 0)
    if middle:
        canvas.panel(x0, y0, x0 + MIDDLE, y0 + block, "card", "rim", 12)
        sketch(canvas, middle, x0 + 40, y0 + 12, MIDDLE - 80, 66)
        canvas.text(x0 + MIDDLE / 2, y0 + 88, cut(middle.row.get("name") or middle.type["name"], 23), share=0.5)
        canvas.text(x0 + MIDDLE / 2, y0 + 110, cut(middle.id, 23), "soft", share=0.5)
        numbers = {pin: "pin " + number for number, pin in middle.numbers.items()}
        for pin in used[middle.id]:
            n, note = (middle.id, pin), middle.type.get("notes", {}).get(pin, "")
            other = numbers.get(pin) or (note if re.fullmatch(r"[A-Z]+\d+", note) else "")
            canvas.box(x0 + 14, spot[n] + ROW / 2 - 1, x0 + MIDDLE - 14, spot[n] + ROW / 2, "head")
            canvas.text(x0 + MIDDLE / 2, spot[n] - 7, cut(pin + " = " * bool(other) + other, 20), share=0.5)
            for side in sides:
                if any(of.get(m[0]) == side for m in peers[n]):
                    canvas.disc(edge[side], spot[n], 6, "rim")
                    canvas.disc(edge[side], spot[n], 4, "wire " + colour[n])

    canvas.text(EDGE, 26, title, size=3)
    bread = any(p.kind == "breadboard" for p in c.parts.values())
    about = "%s, %s%s." % (many(len(parts), "part"), many(len(plan["wires"]), "wire"), ", joined on a breadboard" if bread else "")
    at = EDGE + canvas.text(EDGE, 62, about, "soft") + 14
    errors = sum(p["level"] != "warning" for p in problems)
    verdict = "No mistakes found." if not problems else ", ".join(filter(None, [errors and many(errors, "error"), len(problems) - errors and many(len(problems) - errors, "warning")])) + ", see below."
    canvas.text(at, 62, verdict, "ok" if not problems else "error" if errors else "warning")
    for i, (level, line) in enumerate(said):
        canvas.text(EDGE, top + body + 24 + 22 * i, line, "warning" if level == "warning" else "error")
    return canvas.png(), all


def many(n, word):
    return "%d %s%s" % (n, word, "" if n == 1 else "s")


def of_wiring(call):
    path = pathlib.Path(call.folder) / wiring.FILE
    data, plan, problems = wiring.look(path)
    if plan is None:
        if data is None and not problems:
            raise Refused("not_found", 'There is no wiring plan in %s yet. run("wiring") makes one.' % call.folder, 404)
        raise Refused("not_possible", "The wiring plan has mistakes, so it can't be drawn. Fix them first.", 409, problems=problems)
    image, note = None, None
    if call.args.get("mode") != "diagram":
        call.say("Drawing the wiring in 3D")
        image, note = in_3d(call, plan)
        if call.stopped.is_set():
            return None
    flat, joined = diagram(plan, problems)
    return {**shown(image or flat), "view": "3d" if image else "diagram", "title": plan.get("title"), "parts": sum(wiring.TYPES[p["type"]]["kind"] != "breadboard" for p in plan["parts"]), "wires": len(plan["wires"]),
            "nets": ["%s %s: %s" % (net.colour, net.name, " ".join("%s:%s" % n for n in net.pins)) for net in joined],
            "problems": ["%s: %s" % (p["level"], p["message"]) for p in problems], **({"note": note} if note else {})}


# ---- The same in 3D, in a browser ----------------------------------------------------------

# as SLICERS in probe.py: name, programs, Flatpaks, apps on macOS, where the installers for Windows put it
BROWSERS = {"chrome": ("Chrome", ["google-chrome", "google-chrome-stable", "chrome"], [], ["Google Chrome"], ["Google/Chrome/Application/chrome.exe", "../Program Files (x86)/Google/Chrome/Application/chrome.exe"], None),
            "chromium": ("Chromium", ["chromium", "chromium-browser"], [], ["Chromium"], ["Chromium/Application/chrome.exe"], None),
            "edge": ("Edge", ["microsoft-edge", "microsoft-edge-stable", "msedge"], [], ["Microsoft Edge"], ["../Program Files (x86)/Microsoft/Edge/Application/msedge.exe", "Microsoft/Edge/Application/msedge.exe"], None)}
VIEW, IN_TIME, LARGEST = (1280, 860), 45, 700_000    # pixels; seconds, because a call may take 50; bytes, because some programs cut off an answer above 1 MB
MIME = {".js": "text/javascript", ".css": "text/css", ".json": "application/json", ".woff2": "font/woff2", ".webp": "image/webp", ".svg": "image/svg+xml", ".png": "image/png", **wiring.MODELS}
SCENE = """<!doctype html><meta charset="utf-8"><title>Hardwire</title>
<link rel="stylesheet" href="/static/css/tokens.css"><link rel="stylesheet" href="/static/css/ui.css"><link rel="stylesheet" href="/static/css/workbench3d.css">
<style>html, body { margin: 0; height: 100%; overflow: hidden } #desk { position: fixed; inset: 0 }</style>
<div id="desk"></div><script type="application/json" id="job">@JOB@</script>
<script type="module">
const { plan, session, largest } = JSON.parse(document.getElementById('job').textContent);
const send = (type, body) => post(location.pathname, { method: 'POST', headers: { 'content-type': type }, body });
const pause = (ms) => new Promise((done) => setTimeout(done, ms));
const post = window.fetch.bind(window);
let loading = 0;
window.fetch = (...what) => (loading++, post(...what).finally(() => loading--));
try {
  const [{ Desk, makeStudio, mountWiring3D }, { PMREMGenerator }] = await Promise.all(['workbench3d', 'vendor/three'].map((name) => import(`/static/${name}.js`)));
  const test = document.createElement('canvas').getContext('webgl2');
  const card = test?.getExtension('WEBGL_debug_renderer_info');
  const isSlow = !card || /swiftshader|llvmpipe|software|basic render/i.test(test.getParameter(card.UNMASKED_RENDERER_WEBGL)); // without a graphics card the processor draws
  test?.getExtension('WEBGL_lose_context')?.loseContext();
  if (isSlow) {
    Object.assign(document.getElementById('desk').style, { right: 'auto', bottom: 'auto', width: '960px', height: '600px' });
    Desk.prototype.reflect = function () { // the usual reflections have 16 times as many pixels
      this.studio = new PMREMGenerator(this.renderer).fromScene(makeStudio(), 0, 0.1, 100, { size: 64 });
      this.scene.environment = this.studio.texture;
    };
  }
  await document.fonts.ready;
  const desk = mountWiring3D(document.getElementById('desk'), { live: () => null, select() {}, open() {}, ask() {}, run() {}, on() {} });
  if (!desk.renderer) throw new Error('it has no WebGL');
  desk.wake = () => {}; // nobody watches, so it draws once, when everything is there
  desk.set({ session: { id: session }, wiring: plan });
  desk.show(true);
  for (let calm = 0; calm < 3; calm = loading || !desk.renderer.info.programs.every((program) => program.isReady()) ? 0 : calm + 1) await pause(50);
  desk.controls.update();
  for (let i = 0; i < (isSlow ? 1 : 16); i++) desk.expose();
  const gl = desk.renderer.getContext(); // the browser empties the picture once it is on the screen, so its pixels are read at once, from the bottom to the top
  const [wide, high] = [gl.drawingBufferWidth, gl.drawingBufferHeight];
  const [dots, picture] = [new Uint8Array(4 * wide * high), new ImageData(wide, high)];
  gl.readPixels(0, 0, wide, high, gl.RGBA, gl.UNSIGNED_BYTE, dots);
  for (let y = 0; y < high; y++) picture.data.set(dots.subarray(4 * wide * (high - 1 - y), 4 * wide * (high - y)), 4 * wide * y);
  for (let i = 3; i < picture.data.length; i += 4) picture.data[i] = 255;
  if (picture.data.every((value, i) => i % 4 === 3 || value === picture.data[i % 4])) throw new Error('its picture was empty');
  const paper = (w, h) => Object.assign(document.createElement('canvas'), { width: w, height: h }).getContext('2d', { willReadFrequently: true });
  const whole = paper(wide, high);
  whole.putImageData(picture, 0, 0);
  for (let size = 1; ; size *= 0.85) {
    const ink = paper(Math.round(wide * size), Math.round(high * size));
    ink.imageSmoothingQuality = 'high';
    ink.drawImage(whole.canvas, 0, 0, ink.canvas.width, ink.canvas.height);
    const image = await new Promise((done) => ink.canvas.toBlob(done, 'image/png'));
    if (image.size > largest && size > 0.4) continue;
    await send('image/png', image);
    break;
  }
} catch (error) {
  send('text/plain', String(error.message ?? error));
}
</script>"""


def browser():
    """-> (the program, its name), or None"""
    for row in probe.installed(BROWSERS, sys.platform):
        path = row["path"]
        return ("%s/Contents/MacOS/%s" % (path, pathlib.Path(path).stem) if path.endswith(".app") else path), row["name"]
    return None


class Stage(http.server.ThreadingHTTPServer):
    """What that browser may see, for as long as it draws: the files of our page, the plan, and the 3D models that the plan names. Only it knows the address."""
    daemon_threads = True

    def __init__(self, folder, plan):
        super().__init__(("127.0.0.1", 0), Scene)
        self.key, self.folder, self.done, self.image, self.why = secrets.token_urlsafe(24), folder, threading.Event(), None, None
        self.host = "127.0.0.1:%d" % self.server_address[1]
        self.page = SCENE.replace("@JOB@", json.dumps({"plan": plan, "session": self.key, "largest": LARGEST}).replace("<", "\\u003c")).encode()

    def handle_error(self, *_):                     # the browser is gone
        pass

    def file(self, path):
        """-> (bytes, type) or None"""
        url = urllib.parse.urlsplit(path)
        if url.path == "/" + self.key:
            return self.page, "text/html; charset=utf-8"
        if url.path.startswith("/static/"):
            file = (STATIC / urllib.parse.unquote(url.path[8:]).replace("\0", "").lstrip("/\\")).resolve()
            file = file if file.is_relative_to(STATIC.resolve()) and file.is_file() else None
        else:
            asked = dict(urllib.parse.parse_qsl(url.query))
            file = wiring.local_file(self.folder, asked.get("path", ""), wiring.MODELS) if url.path == "/api/wiring/file" and secrets.compare_digest(asked.get("session", "").encode(), self.key.encode()) else None
        if file is None or file.suffix.lower() not in MIME or file.stat().st_size > wiring.LARGEST_MODEL:
            return None
        return file.read_bytes(), MIME[file.suffix.lower()]


class Scene(http.server.BaseHTTPRequestHandler):
    protocol_version, timeout = "HTTP/1.1", 30

    def log_message(self, *_):
        pass

    def reply(self, status, data=b"", kind="text/plain"):
        self.send_response(status)
        for name, value in (("Content-Type", kind), ("Content-Length", str(len(data))), ("X-Content-Type-Options", "nosniff"), ("Referrer-Policy", "no-referrer")):
            self.send_header(name, value)
        self.end_headers()
        self.wfile.write(data)

    def do_GET(self):
        found = self.server.file(self.path) if self.headers.get("Host") == self.server.host else None
        self.reply(200, *found) if found else self.reply(404)

    def do_POST(self):
        size, stage = self.headers.get("Content-Length") or "", self.server
        if self.path != "/" + stage.key or self.headers.get("Host") != stage.host or not re.fullmatch(r"[0-9]{1,8}", size) or int(size) > 32 << 20:
            self.close_connection = True
            return self.reply(404)
        data = self.rfile.read(int(size))
        if picture(data) == ".png":
            stage.image = data
        else:
            stage.why = data[:300].decode(errors="replace")
        self.reply(200)
        stage.done.set()


def in_3d(call, plan):
    """-> (PNG, None), or (None, why there is none)"""
    found = browser()
    if found is None:
        return None, "This is the diagram, because the 3D view needs Chrome, Chromium or Edge on this computer."
    program, name = found
    with tempfile.TemporaryDirectory(prefix="hardwire-", ignore_cleanup_errors=True) as profile, Stage(call.folder, plan) as stage:
        threading.Thread(target=stage.serve_forever, daemon=True).start()
        try:
            # Without a screen, Linux finds the graphics card through EGL. As root its sandbox can't start, and it only sees our own page
            p = programs.start([program, "--headless=new", "--user-data-dir=" + profile, "--window-size=%d,%d" % VIEW, "--force-device-scale-factor=1", "--force-prefers-reduced-motion", "--ignore-gpu-blocklist", "--enable-unsafe-swiftshader", *(["--use-angle=gl-egl"] if sys.platform == "linux" else []), "--no-first-run",
                                "--no-default-browser-check", "--disable-extensions", "--disable-sync", "--disable-background-networking", "--disable-component-update", "--mute-audio", *(["--no-sandbox"] if os.name == "posix" and os.geteuid() == 0 else []),
                                "http://%s/%s" % (stage.host, stage.key)], stdin=subprocess.DEVNULL, stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL, env=programs.environment())
        except Refused as e:
            stage.shutdown()
            return None, "This is the diagram, because %s" % e
        try:
            end = time.monotonic() + IN_TIME
            while not stage.done.wait(0.1) and time.monotonic() < end and not call.stopped.is_set() and p.poll() is None:
                pass
            time_is_up = time.monotonic() >= end
        finally:
            programs.stop(p)
            stage.shutdown()
    if stage.image:
        return stage.image, None
    return None, "This is the diagram, because %s couldn't show the wiring in 3D: %s." % (name, stage.why or ("it took longer than %d seconds" % IN_TIME if time_is_up else "it ended too soon"))


# ---- 3D models -----------------------------------------------------------------------------

def own_model(folder, wanted):
    """The bytes of a model in the project folder -> (its path there, bytes). Nothing outside of it, and nothing through a link, not even one that is made at this moment."""
    def no(why, code="invalid_arguments", status=400):
        raise Refused(code, "%s %s." % (wanted[:200], why), status, problems=[{"field": "path", "message": why}])
    folder = pathlib.Path(folder).resolve()
    inside = wanted
    if not is_far(wanted, folder) and pathlib.Path(wanted).is_absolute() and pathlib.Path(wanted).is_relative_to(folder):
        inside = pathlib.Path(wanted).relative_to(folder).as_posix()        # agents like to write a path in full
    if "\0" in inside or wiring.outside(inside):
        no("is outside of the project folder")
    if pathlib.PurePath(inside).suffix.lower() not in (".stl", ".3mf"):
        no("is no .stl or .3mf file")
    path = folder
    for name in re.split(r"[/\\]" if os.name == "nt" else "/", inside):
        path = path / name
        if path.is_symlink():
            no("leads through a link")
    if not path.is_file():
        no("is not there", "not_found", 404)
    try:
        with open(os.open(path, os.O_RDONLY | getattr(os, "O_NOFOLLOW", 0) | getattr(os, "O_BINARY", 0) | getattr(os, "O_NONBLOCK", 0)), "rb") as f:
            if not path.resolve().is_relative_to(folder) or not os.path.samestat(os.fstat(f.fileno()), os.lstat(path)):        # somebody has just put a link in its way
                no("leads through a link")
            data = f.read(wiring.LARGEST_MODEL + 1)
    except OSError as e:
        no("can't be read: %s" % (e.strerror or e), "not_found", 404)
    if len(data) > wiring.LARGEST_MODEL:
        no("is larger than %d MB" % (wiring.LARGEST_MODEL / 1e6), "too_large", 413)
    return path.relative_to(folder), data


def of_model(call):
    if "path" not in call.args:
        raise Refused("invalid_arguments", "Say which model.", problems=[{"field": "path", "message": "is missing", "accepted": "an .stl or .3mf file in the project folder"}])
    path, data = own_model(call.folder, call.args["path"])
    with tempfile.TemporaryDirectory(prefix="hardwire-") as lent:         # it draws a copy, so what was checked is what gets read
        (pathlib.Path(lent) / path.name).write_bytes(data)
        lines = adapters.run(call, [sys.executable, str(SHEET), os.path.join(".", path.name), "--out=sheet.png"], "render_failed", cwd=lent)
        image = (pathlib.Path(lent) / "sheet.png").read_bytes()
    drawn = lines[0].partition(" pixels, ")[2] if lines else ""
    left = [line for line in lines[1:] if line.startswith("Not drawn: ")]
    return {**shown(image), "path": path.as_posix(), "parts": drawn.split(", ") if drawn else [], "views": "front, right, back, left, corner, top, bottom, and cut at the middle of x, y and z", **({"note": " ".join(left)} if left else {})}


# ---- Parts ---------------------------------------------------------------------------------

def drawn_like(p):
    """The part of the 3D view that this one of the user looks like, or None"""
    if not p["drawing"]:
        return None
    stem = pathlib.PurePosixPath(p["drawing"]).stem
    kind = max((k for k in wiring.TYPES if stem == k or stem.startswith(k + "-")), key=len)
    settings = {k: v[0] for k, v in wiring.TYPES[kind].get("settings", {}).items() if isinstance(v, list)}
    if "size" in settings:
        settings["size"] = next((s for s in wiring.TYPES[kind]["settings"]["size"] if str(s) in stem[len(kind):].split("-")), settings["size"])
    return wiring.Part({"id": "x", "type": kind, **settings}, 0)


def cards(parts, title, note):
    """-> PNG"""
    across = min(3, len(parts))
    w, h, gap = 456, 158, 18
    canvas = Canvas(max(2 * EDGE + across * (w + gap) - gap, 760), 104 + -(-len(parts) // across) * (h + gap) + EDGE - gap)
    canvas.text(EDGE, 26, title, size=3)
    canvas.text(EDGE, 62, note, "soft")
    for i, p in enumerate(parts):
        x, y, like = EDGE + i % across * (w + gap), 104 + i // across * (h + gap), drawn_like(p)
        canvas.panel(x, y, x + w, y + h, "card", "line", 10)
        canvas.panel(x + 10, y + 10, x + 138, y + h - 10, "head", None, 8)
        if like:
            sketch(canvas, like, x + 22, y + 24, 104, h - 48)
        else:
            canvas.panel(x + 36, y + 46, x + 112, y + 98, "blue pcb", "rim", 6)
            for k in range(5):
                canvas.box(x + 46 + 13 * k, y + 98, x + 50 + 13 * k, y + 108, "gold")
            canvas.text(x + 74, y + 65, cut(p["category"], 6), "card", share=0.5)
        count = "x%d" % p["qty"]
        canvas.text(x + w - 14, y + 16, count, "text" if p["qty"] else "error", 3, 1)
        first = max(8, (w - 172 - 18 * len(count)) // 12)
        lines = textwrap.wrap(plain(p["name"]), first) or ["part %d" % p["id"]]
        for k, line in enumerate(lines[:2]):
            canvas.text(x + 152, y + 16 + 22 * k, line if k == 0 or not lines[2:] else cut(line + " " + lines[2], first))
        about = ["%s, no. %d" % (p["category"], p["id"]), ", ".join(filter(None, [p["mcu_family"], p["voltage_v"] and "%s V" % p["voltage_v"]])), ", ".join(p["interfaces"]) or "; ".join("%s: %s" % s for s in p["specs"].items()),
                 "" if p["status"] == "in_stock" else p["status"].replace("_", " ")]
        for k, line in enumerate([a for a in about if a][:4 if not lines[1:] else 3]):
            canvas.text(x + 152, y + (44 if not lines[1:] else 68) + 24 * k, cut(line, 24), "warning" if line == about[3] else "soft")
    return canvas.png()


def of_parts(call):
    query, ids = call.args.get("query", ""), call.args.get("ids")
    found = call.app.inventory.search(query, ids=ids, limit=MOST_PARTS, full=True)
    parts, total = found["parts"], found["total"]
    if not parts:
        raise Refused("not_found", "The user has none of these parts." if ids else "Nothing in the inventory matches %r." % query if query else "The inventory is empty. inventory_upsert adds parts, and inventory_import reads them from a file.", 404)
    rows = [{**inventory.short(p), **({"specs": p["specs"]} if p["specs"] and len(parts) < 7 else {})} for p in parts]
    answer = {"total": total, "shown": len(parts), "parts": rows, **({"note": "Only the first %d are in the picture. Search for something, or give ids." % len(parts)} if total > len(parts) else {})}
    if total == 1:                                  # its photo, or ours of such a part
        p, media = parts[0], call.app.media
        kept = p["image"] and media.find(p["image"]) or p["drawing"] and media.add((HERE / p["drawing"].lstrip("/")).read_bytes())
        if kept:
            return {"pictures": [kept["id"]], **answer}
    pieces = sum(p["qty"] for p in parts)
    return {**shown(cards(parts, "Parts of the user" + (": %s" % cut(query, 30) if query else ""), "%s, %s%s" % (many(total, "kind"), many(pieces, "piece"), "" if total == len(parts) else " in the %d shown here" % len(parts)))), **answer}
