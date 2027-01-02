"""A schematic becomes a breadboard: a file of KiCad (.kicad_sch) or LTspice (.asc) goes in, and out comes a wiring plan with a hole for each leg.

kicad() and ltspice() read such a file into the same kind of netlist: its parts, and which of their pins are joined. Both work that out from the places in
the file, as the program does that drew it. spice() reads a netlist that is one already. Bill turns each symbol into a part of a wiring plan, and Bench finds holes and wires for them. Then plan()
compares what the breadboard joins with what the schematic joins. What a file doesn't say isn't made up in silence: it is in review_items.

Copyright (c) 2026 Keven Crick. SPDX-License-Identifier: MIT"""
from __future__ import annotations

import base64
import binascii
import collections
import contextlib
import functools
import itertools
import json
import math
import pathlib
import random
import re

from . import enricher, wiring
from .contract import Refused
from .media import MAX_FILE
from .wiring import COLUMN, PITCH, TYPES, Groups, Part, apart, clear, split

SHEETS = 200                                        # a file that wants more of them has a loop or is an attack
LARGEST = 8 << 20                                   # bytes of one file


def wrong(name, why):
    return Refused("wrong_file", "%s can't be read as a schematic: %s." % (name, why))


def words(data):
    """The text of a file. KiCad writes UTF-8. LTspice also writes UTF-16 and, for the \u00b5 of older versions, the letters of Windows."""
    if data[:2] in (b"\xff\xfe", b"\xfe\xff"):
        return data.decode("utf-16", "replace")
    if data[1:2] == b"\0":
        return data.decode("utf-16-le", "replace")
    try:
        return data.decode("utf-8-sig")
    except UnicodeDecodeError:
        return data.decode("cp1252", "replace")


class Sheet:
    """What lies where on a sheet, and what that joins. A point is (x, y) in whole numbers, because for a computer 2.54 + 1.27 isn't 3.81."""

    def __init__(self, nets, id=""):
        self.nets, self.id, self.wires, self.points, self.along = nets, id, [], collections.Counter(), set()

    def put(self, at, what=None, along=False):
        """Something at this point: a pin, a name, the end of a wire. along: it also joins a wire that only passes there, as a dot does."""
        self.points[at] += 1
        if along:
            self.along.add(at)
        if what is not None:
            self.nets.join((self.id, at), what)

    def wire(self, a, b):
        self.wires.append((a, b))
        self.put(a)
        self.put(b)
        self.nets.join((self.id, a), (self.id, b))

    def on_wires(self, points):
        """[(point, the wire that it lies on)]. Two wires that only cross have no point there, so they stay apart."""
        across, down = collections.defaultdict(list), collections.defaultdict(list)
        for x, y in points:
            across[y].append((x, y))
            down[x].append((x, y))
        for (ax, ay), (bx, by) in self.wires:
            for x, y in across[ay] if ay == by else down[ax] if ax == bx else points:
                if min(ax, bx) <= x <= max(ax, bx) and min(ay, by) <= y <= max(ay, by) and (bx - ax) * (y - ay) == (by - ay) * (x - ax):
                    yield (x, y), ((ax, ay), (bx, by))

    def join(self, points):
        for at, (a, _) in self.on_wires([*points]):
            self.nets.join((self.id, a), (self.id, at))

    def passed(self):
        """Points that a wire only passes, without a dot: it looks as if they were joined, and they aren't"""
        return {at for at, (a, _) in self.on_wires([*self.points]) if self.nets.root((self.id, at)) != self.nets.root((self.id, a))}


# ---- KiCad ---------------------------------------------------------------------------------

BUS = re.compile(r"\[\d+\.\.\d+\]|(?<![~^_])\{[^}]*\}")        # D[0..7] and USB{DP DM}, but not ~{RESET}
TOKEN = re.compile(r'[()]|"((?:[^"\\]|\\.)*)"|[^\s()"]+', re.S)
OPEN = re.compile(r"Not settled yet(?:, ([A-Za-z][\w-]{0,31}))?: (.+)")          # what static/kicad.js writes on the sheet for each line of unresolved, with the id of its part


def tree(text):
    """(at 1 (b "c")) -> ["at", "1", ["b", "c"]]. None if its brackets don't match."""
    stack = [[]]
    for m in TOKEN.finditer(text):
        if m[0] == "(":
            stack.append([])
        elif m[0] == ")":
            if len(stack) < 2:
                return None
            done = stack.pop()
            stack[-1].append(done)
        else:
            stack[-1].append(m[0] if m[1] is None else re.sub(r"\\(.)", lambda m: {"n": "\n", "t": "\t"}.get(m[1], m[1]), m[1]))
    return stack[0][0] if len(stack) == 1 and len(stack[0]) == 1 and isinstance(stack[0][0], list) else None


def kids(node, *names):
    return [n for n in node if isinstance(n, list) and n and n[0] in names]


def kid(node, name, default=()):
    """What stands behind the name: (unit 2) -> ["2"]"""
    return next((n[1:] for n in kids(node, name)), default)


def yes(node, name):
    """A mark: hide, (hide yes), or (hide)"""
    return name in node or kid(node, name, ["no"])[:1] in ([], ["yes"])


def place(node, name="at"):
    """-> ((x, y), the angle) in steps of 0.1 µm"""
    x, y, *angle = [*map(float, kid(node, name)[:3])]
    return (round(x * 1e4), round(y * 1e4)), int(angle[0]) % 360 if angle else 0


def turned(x, y, angle, mirror):
    """Where a point of a symbol lies on the sheet, seen from the middle of the symbol. In a symbol y goes up, and on a sheet down."""
    y = -y
    for _ in range(angle // 90):
        x, y = y, -x
    return (-x if mirror == "y" else x), (-y if mirror == "x" else y)


def numbers(text):
    """One pin can stand for several that lie on top of each other: [1,4-6] -> 1 4 5 6"""
    if not re.fullmatch(r"\[[\w,\s-]+\]", text):
        return [text]
    found = []
    for piece in re.split(r"[,\s]+", text[1:-1].strip()):
        span = re.fullmatch(r"(\D*)(\d+)-\1?(\d+)", piece)
        found += [span[1] + str(n) for n in range(int(span[2]), min(int(span[3]), int(span[2]) + 99) + 1)] if span else [piece]
    return found


def symbols(top):
    """The symbols that a sheet uses, which it has in itself -> {name: {power, about, pins: [(unit, style, number, name, type, (x, y), is it hidden)]}}"""
    found = {}
    for s in kids([*kid(top, "lib_symbols")], "symbol"):
        about, pins, power = {p[1]: p[2] for p in kids(s, "property")}, [], kid(s, "power", None)
        for body in kids(s, "symbol"):
            unit, style = map(int, re.search(r"_(\d+)_(\d+)$", body[1]).groups())
            for p in kids(body, "pin"):
                (x, y), _ = place(p)
                for number in numbers(kid(p, "number", [""])[0]):
                    pins.append((unit, style, number, kid(p, "name", [""])[0], p[1], (x, y), yes(p, "hide")))
        found[s[1]] = {"power": power and power[0] if power else power if power is None else "global", "about": " ".join(about.get(k, "") for k in ("Description", "ki_description", "ki_keywords")).strip(),
                       "pins": pins, "like": kid(s, "extends", [None])[0]}
    for s in found.values():
        if s["like"] in found and not s["pins"]:
            s["pins"] = found[s["like"]]["pins"]
    return found


def kicad(name, read):
    """name: of the file. read(name) -> the text of a file beside it, or None -> the netlist"""
    nets, parts, names, open, missing, loose, buses, asked, count = Groups(), [], [], set(), [], [], [], [], itertools.count(1)

    def sheet(file, id, above):
        text = read(file)
        if text is None:
            missing.append(file)
            return None
        top = tree(text)
        if not top or top[0] != "kicad_sch":
            raise wrong(file, "it isn't a whole .kicad_sch file" if top is None else "it isn't one of KiCad 6 or newer. Open it in a newer KiCad and save it")
        if next(count) > SHEETS:
            raise wrong(name, "it has more than %d sheets" % SHEETS)
        on, known = Sheet(nets, id), symbols(top)

        def named(at, text, wide, strong=False):
            """The same name on one sheet is the same net, whatever kind of label it is on. A wide one reaches over all sheets."""
            on.put(at, ("name", id, text), along=not strong)
            if wide:
                nets.join(("name", id, text), ("name", text))
            names.append((text, (id, at), strong))
        thick = Sheet(nets, id)                     # its buses
        for w in kids(top, "wire", "bus"):
            points = [(round(float(x) * 1e4), round(float(y) * 1e4)) for _, x, y in kids([*kid(w, "pts")], "xy")]
            for a, b in zip(points, points[1:]):
                on.wire(a, b) if w[0] == "wire" else thick.wires.append((a, b))
        for dot in kids(top, "junction"):
            on.put(place(dot)[0], along=True)
        for cross in kids(top, "no_connect"):
            open.add((id, place(cross)[0]))
        asked.extend(found.groups() for text in kids(top, "text") if (found := OPEN.fullmatch(" ".join(str(text[1]).split()))))
        for label in kids(top, "label", "global_label", "hierarchical_label"):
            if label[0] != "label" and BUS.search(label[1]):
                buses.append(label[1])
            named(place(label)[0], label[1], label[0] == "global_label")
            if label[0] == "hierarchical_label":
                nets.join(("name", id, label[1]), ("port", id, label[1]))
        for s in kids(top, "symbol"):
            lib = known.get(kid(s, "lib_name", [""])[0]) or known.get(kid(s, "lib_id", [""])[0]) or {"power": None, "about": "", "pins": []}         # KiCad shows one that is missing as ??
            fields, (middle, angle) = {p[1]: p[2] for p in kids(s, "property")}, place(s)
            unit, style = int(kid(s, "unit", ["1"])[0]), int((kid(s, "body_style") or kid(s, "convert") or ["1"])[0])
            used = {path[1]: path for project in kids([*kid(s, "instances")], "project") for path in kids(project, "path")}         # a sheet that is there twice has other numbers each time
            mine = used.get(id, ())
            ref, unit = kid(mine, "reference", [fields.get("Reference", "")])[0], int(kid(mine, "unit", [unit])[0])
            row = {"key": len(parts), "ref": ref, "value": fields.get("Value", ""), "lib": kid(s, "lib_id", [""])[0], "about": lib["about"], "fields": fields, "fitted": not yes(s, "dnp"), "units": {unit}, "pins": []}
            twin = next((p for p in parts if p["ref"] == ref and p["lib"] == row["lib"] and unit not in p["units"] and not ref.endswith("?")), None)          # another unit of the same chip
            for u, _, number, pin, kind, spot, hidden in [p for p in lib["pins"] if p[0] in (0, unit) and p[1] in (0, style)]:
                dx, dy = turned(*spot, angle, kid(s, "mirror", [""])[0])
                at = middle[0] + dx, middle[1] + dy
                if lib["power"]:
                    if kind != "power_out":         # that is a PWR_FLAG, which names nothing. It only tells KiCad that there is power
                        named(at, row["value"] or pin, lib["power"] != "local", True)
                    continue
                part = twin or row
                n = ("pin", part["key"], number, id, at)
                if kind != "no_connect":            # for KiCad such a pin is in no net, whatever touches it, be it a wire or another one at the same place
                    on.put(at, n)
                part["pins"].append({"number": number, "name": pin, "type": kind, "unit": u, "spot": spot, "node": n, "at": (id, at)})
                if hidden and kind == "power_in" and pin:       # a hidden pin for power belongs to the net of its name, though nobody draws a wire to it
                    named(at, pin, True, True)
            if twin:
                twin["units"].add(unit)
            elif not lib["power"]:
                parts.append(row)
        for box in kids(top, "sheet"):
            inner, fields = "%s/%s" % (id, kid(box, "uuid", [""])[0]), {p[1]: p[2] for p in kids(box, "property")}
            (left, top_), (wide, high) = place(box)[0], place(box, "size")[0]
            for pin in kids(box, "pin"):            # they are at the edge of the box, also if another program has written them beside it
                (x, y), side = place(pin)
                if BUS.search(pin[1]):
                    buses.append(pin[1])
                on.put((left + wide if side == 0 else left if side == 180 else x, top_ if side == 90 else top_ + high if side == 270 else y), ("port", inner, pin[1]))
            below = fields.get("Sheetfile") or fields.get("Sheet file") or ""
            if below in above:
                raise wrong(file, "its sheet %s has itself inside" % below)
            sheet(below, inner, (*above, below))
        legs = {pin["at"][1]: "%s.%s" % (part["ref"], pin["number"]) for part in parts for pin in part["pins"] if pin["at"][0] == id}
        buses.extend("the one at " + legs[at] for at, _ in thick.on_wires([*legs]))
        on.join(on.along)                           # a pin or the end of a wire that only touches another wire isn't joined to it. KiCad asks for a dot there
        loose.append(on)
        return top
    top = tree(read(name) or "")
    top = sheet(name, "/" + kid(top or [], "uuid", [""])[0], (name,))
    return netlist("KiCad", kid([*kid(top, "title_block")], "title", [""])[0], parts, nets, names, open, missing, loose, buses, asked)


def netlist(by, title, parts, nets, names, open=(), missing=(), sheets=(), buses=(), asked=()):
    """-> {by, title, parts: [{ref, value, lib, about, fields, fitted, pins: [{number, name, type, unit, spot, net, crossed}]}], names: {net: [its names]}, power: nets with a symbol for
    power or ground, and what is odd: missing: sheets that aren't there, buses: that go from sheet to sheet, loose: [(ref, number)] of pins that lie on a wire without being joined to it, dangling:
    how many wires do, double: [(ref, number)] of pins that are in two nets. asked: [(id or None, message)] of what nobody had settled when Hardwire saved it}"""
    called, power = collections.defaultdict(list), set()
    for text, n, strong in names:
        if text not in called[nets.root(n)]:
            called[nets.root(n)].append(text)
        if strong:
            power.add(nets.root(n))
    passed, loose, double = {(on.id, at) for on in sheets for at in on.passed()}, [], []
    for part in parts:
        for pin in part["pins"]:
            at = pin.pop("at", None)
            pin.update(net=nets.root(pin.pop("node")), crossed=at in open)
            if at in passed:
                loose.append((part["ref"], pin["number"]))
    users = collections.Counter(pin["net"] for part in parts for pin in part["pins"])
    for part in parts:                              # a pin can be drawn twice, in two units of a chip or by mistake, but the part has it once
        pins = {}
        for i, pin in enumerate(part["pins"]):
            pin["number"] = pin["number"] or "P%d" % (i + 1)
            first = pins.setdefault(pin["number"], pin)
            if first["net"] != pin["net"] and users[pin["net"]] > 1:
                if users[first["net"]] > 1:
                    double.append((part["ref"], pin["number"]))
                else:
                    pins[pin["number"]] = pin
        part["pins"] = [*pins.values()]
    return {"by": by, "title": title, "parts": parts, "names": dict(called), "power": power, "missing": [*missing], "buses": [*buses], "loose": loose, "dangling": len(passed) - len(loose), "double": double, "asked": [*asked]}


# ---- LTspice -------------------------------------------------------------------------------

# A drawing of LTspice names its symbols, but the symbols are files of their own. So these are the common ones: what KiCad calls such a part, and number, name, type and place of each pin.
# Where there are several, the one counts whose pins all meet a wire.
DRAWN = {name: (lib, [[(number, "" if pin == "~" else pin, kind, (int(x), int(y))) for number, pin, kind, x, y in (p.split(":") for p in way.split())] for way in ways]) for names, lib, *ways in (
    ("res res2 europeanresistor", "Device:R", "1:~:passive:16:16 2:~:passive:16:96", "1:~:passive:16:0 2:~:passive:16:64"),
    ("cap europeancap", "Device:C", "1:~:passive:16:0 2:~:passive:16:64"),
    ("polcap europeanpolcap", "Device:C_Polarized", "1:+:passive:16:0 2:-:passive:16:64"),
    ("ind ind2", "Device:L", "1:~:passive:16:16 2:~:passive:16:96"),
    ("diode", "Device:D", "2:A:passive:16:0 1:K:passive:16:64"),
    ("schottky", "Device:D_Schottky", "2:A:passive:16:0 1:K:passive:16:64"),
    ("zener", "Device:D_Zener", "2:A:passive:16:0 1:K:passive:16:64"),
    ("tvsdiode", "Device:D_TVS", "2:A:passive:16:0 1:K:passive:16:64"),
    ("led", "Device:LED", "2:A:passive:16:0 1:K:passive:16:64"),
    ("voltage signal", "Simulation_SPICE:VDC", "1:+:passive:0:16 2:-:passive:0:96"),
    ("battery", "Device:Battery", "1:+:passive:0:16 2:-:passive:0:96"),
    ("cell", "Device:Battery_Cell", "1:+:passive:0:0 2:-:passive:0:64"),
    ("xtal", "Device:Crystal", "1:~:passive:16:0 2:~:passive:16:64"),
    ("jumper", "Jumper:Jumper_2_Bridged", "1:~:passive:-32:64 2:~:passive:32:64"),
    ("npn npn2 npn3", "Device:Q_NPN", "C:C:passive:64:0 B:B:passive:0:48 E:E:passive:64:96"),
    ("pnp pnp2", "Device:Q_PNP", "C:C:passive:64:0 B:B:passive:0:48 E:E:passive:64:96"),
    ("nmos", "Device:Q_NMOS", "D:D:passive:48:0 G:G:passive:0:80 S:S:passive:48:96"),
    ("pmos", "Device:Q_PMOS", "D:D:passive:48:0 G:G:passive:0:80 S:S:passive:48:96"),
    ("nmos4", "Device:Q_NMOS", "D:D:passive:48:0 G:G:passive:0:80 S:S:passive:48:96 B:B:passive:48:48"),
    ("pmos4", "Device:Q_PMOS", "D:D:passive:48:0 G:G:passive:0:80 S:S:passive:48:96 B:B:passive:48:48"),
    ("ne555", "Timer:NE555P", "1:GND:power_in:-112:-96 2:TRIG:input:-112:-32 3:OUT:output:-112:32 4:RESET:input:-112:96 5:CTRL:passive:112:96 6:THRES:input:112:32 7:DISCH:open_collector:112:-32 "
                                 "8:VCC:power_in:112:-96"),
) for name in names.split()}
OPAMPS = [[(number, pin, kind, (int(x), int(y))) for number, pin, kind, x, y in (p.split(":") for p in way.split())] for way in (
    "2:IN-:input:-32:48 3:IN+:input:-32:80 6:OUT:output:32:64 7:V+:power_in:0:32 4:V-:power_in:0:96", "2:IN-:input:-32:-16 3:IN+:input:-32:16 6:OUT:output:32:0 7:V+:power_in:0:-32 4:V-:power_in:0:32")]
IDEAL = {"current", "bv", "bi", "bi2", "e", "e2", "f", "g", "g2", "h", "sw", "csw", "tline", "ltline", "load", "load2"}       # only a computer has these


def spun(x, y, way):
    """Where a point of a symbol lies on the sheet, seen from the place of the symbol. way: R90, or M90 if it is also mirrored"""
    for _ in range(int(way[1:]) // 90):
        x, y = -y, x
    return -x if way[0] == "M" else x, y


def ltspice(name, read):
    """name: of the file. read(name) -> the text of a file beside it, or None -> the netlist"""
    nets, parts, names, known, text = Groups(), [], [], {}, read(name) or ""
    if not re.match(r"\s*Version \d", text):
        raise wrong(name, "it doesn't begin as an .asc file of LTspice does")
    on = Sheet(nets)
    for line in text.splitlines():
        word, _, rest = line.strip().partition(" ")
        try:
            if word == "WIRE":
                ax, ay, bx, by = map(int, rest.split())
                on.wire((ax, ay), (bx, by))
            elif word == "FLAG":
                x, y, said = rest.split(None, 2)
                said = "GND" if said == "0" else said
                on.put((int(x), int(y)), ("name", said.upper()), along=True)
                names.append((said, ("", (int(x), int(y))), said == "GND"))
            elif word == "SYMBOL":
                symbol, x, y, way = rest.rsplit(None, 3)
                parts.append({"key": len(parts), "symbol": re.split(r"[\\/]+", symbol)[-1], "lib": symbol, "at": (int(x), int(y)), "way": way, "fields": {}, "fitted": True, "units": {1}, "about": "", "pins": []})
            elif word == "SYMATTR" and parts:
                field, _, said = rest.partition(" ")
                parts[-1]["fields"][field] = said.strip()
            elif word == "TEXT" and "!" in rest:
                known.update(parameters(rest.partition("!")[2].replace("\\n", "\n")))
        except ValueError:
            raise wrong(name, "this line isn't one of LTspice: %s" % line[:80])

    def places(row, pins):
        return [(row["at"][0] + dx, row["at"][1] + dy) for *_, spot in pins for dx, dy in [spun(*spot, row["way"])]]
    strange, beside = [], {}
    for row in parts:
        kind, fields = row["symbol"].lower(), row["fields"]
        said = fields.get("Value", "") or fields.get("Value2", "")
        row.update(ref=fields.get("InstName", ""), value=filled(said, known))
        lib, ways = DRAWN.get(kind, (row["lib"], []))
        if not ways and kind not in beside:         # a symbol of the user beside the drawing
            beside[kind] = read(row["symbol"] + ".asy")
        own = beside.get(kind)
        if own:
            pins = [(re.search(r"SpiceOrder (\d+)", p), re.search(r"PinName (\S+)", p), p.split()) for p in re.split(r"(?m)^PIN ", own)[1:]]
            ways = [[(order[1] if order else str(i + 1), pin[1] if pin else "", "passive", (int(at[0]), int(at[1]))) for i, (order, pin, at) in enumerate(pins)]]
        elif not ways and re.match(r"opamps?[\\/]|(?:universal)?opamp\d?$", row["lib"], re.I):
            ways = [way for way in OPAMPS if all(at in on.points for at in places(row, way[:3]))]
            lib = "Amplifier_Operational:" + (row["value"] or row["symbol"])
        elif not ways and "555" in kind:            # the NE555 of LTspice under another name, if the wires end where its pins are
            ways = [way for way in DRAWN["ne555"][1] if sum(at in on.points for at in places(row, way)) > 5]
            lib = "Timer:" + row["symbol"] if ways else lib
        row["lib"] = lib
        met = next((way for way in ways if all(at in on.points for at in places(row, way))), ways[0] if ways else None)
        if met is None:
            strange.append(row)
            continue
        for (number, pin, type, spot), at in zip(met, places(row, met)):
            on.put(at, ("pin", row["key"], number))
            row["pins"].append({"number": number, "name": pin, "type": type, "unit": 1, "spot": spot, "node": ("pin", row["key"], number), "at": ("", at)})
    middles = {at for at in on.points for (ax, ay), (bx, by) in on.wires if at not in ((ax, ay), (bx, by)) and (ax == bx == at[0] and min(ay, by) < at[1] < max(ay, by) or ay == by == at[1] and min(ax, bx) < at[0] < max(ax, bx))}
    for x, y in sorted(at for at, n in on.points.items() if n == 1 and at not in middles) if strange else ():        # a wire that ends at nothing ends at a pin of a symbol that nobody here knows
        row = min(strange, key=lambda row: abs(row["at"][0] - x) + abs(row["at"][1] - y))
        if abs(row["at"][0] - x) + abs(row["at"][1] - y) <= 400 and not (x, y) in {at for p in parts for q in p["pins"] for at in [q["at"][1]]}:
            number = str(len(row["pins"]) + 1)
            on.nets.join(("", (x, y)), ("pin", row["key"], number))
            row["pins"].append({"number": number, "name": "P" + number, "type": "guessed", "unit": 1, "spot": (x, y), "node": ("pin", row["key"], number), "at": ("", (x, y))})
    on.join([*on.points])                           # LTspice cuts a wire wherever something is joined to it, so what touches one in a file of another program is meant to be joined
    return netlist("LTspice", "", parts, nets, names)


def parameters(text):
    """.param Vac=325 R=10k -> {"vac": "325", "r": "10k"}"""
    return {k.lower(): v for order in re.findall(r"(?im)\.param\b(.*)$", text) for k, v in re.findall(r"(\w+)\s*=?\s*(\{[^}]*\}|[^\s={}]+)", order)}


def filled(text, known):
    """With the values of these parameters where the text has {Vac}"""
    return re.sub(r"\{\s*(\w+)\s*\}", lambda m: known.get(m[1].lower(), m[0]), text)


# ---- SPICE ---------------------------------------------------------------------------------

ELEMENTS = {"R": ("Device:R", "1 2"), "C": ("Device:C", "1 2"), "L": ("Device:L", "1 2"), "D": ("Device:D", "A K"), "Q": ("Device:Q", "C B E"), "M": ("Device:Q_MOS", "D G S"), "V": ("Simulation_SPICE:VDC", "+ -")}


def spice(name, read):
    """A netlist: one line for each part, with the nets at its pins and its value, R1 VCC DIS 1k. Of a chip, X, each leg has its net, from leg 1 on, and may have a name, too: XU1 GND:0 TRIG:TC OUT:Q ... NE555.
    An agent also writes down what it has seen in a picture like this."""
    nets, parts, names, inside, text = Groups(), [], [], False, re.sub(r"\r?\n\+", " ", read(name))
    models = {model.lower(): kind for model, kind in re.findall(r"(?im)^\s*\.model\s+(\S+)\s+([^\s(]+)", text)}          # mostly they stand at the end
    title, *lines = filled(text, parameters(text)).splitlines() or [""]
    if re.match(r"\s*(?:[RCLDQMVXF]\d+\s|X\w+\s+\S+:\S)", title, re.I):        # the first line is the title, but people forget that
        title, lines = "", [title, *lines]
    for line in lines:
        said = re.sub(r'("[^"]*")|;.*', r"\1", line)                                       # a comment begins with ; but not inside of quotes
        if said.count('"') % 2 and said[:1] != "*":
            raise wrong(name, 'a " is missing in this line: %s' % line.strip()[:80])
        found = re.findall(r"(?:[^\s()\"]|\"[^\"]*\")+(?:\s*\([^)]*\))?", said)       # PULSE(0 5 1m) is one word, and so is name="Soil sensor"
        isSetting = lambda word: "=" in word and (found[0][:1] not in "Vv" or re.match(r"(?i)(?:name|note)=", word))        # of a source all the rest is its value: DC=5, PWL file=x.txt
        given, found = {k.lower(): v.strip('"') for w in found if isSetting(w) for k, _, v in [w.partition("=")]}, [w.strip('"') for w in found if not isSetting(w)]
        order = found[0].lower() if found else "*"
        if order == ".end":
            break
        if order in (".subckt", ".ends"):           # what is inside of a chip
            inside = order == ".subckt"
        if order[0] in "*." or inside:
            continue
        letter, ref = found[0][0].upper(), found[0]
        lib, pins = ELEMENTS.get(letter, (None, ""))
        ends, said = (found[1:1 + len(pins.split())], found[1 + len(pins.split()):]) if lib else (found[1:-1], found[-1:])
        if letter == "M" and said[1:]:              # a fourth net is that of its body
            pins, ends, said = pins + " B", [*ends, said[0]], said[1:]
        if len(ends) < max(len(pins.split()), 1 if ":" in "".join(ends) else 2) or not ends or not said and letter != "V":
            raise wrong(name, "this line needs the nets at all pins and then a value: %s" % line.strip()[:80])
        if letter == "X" and ":" in "".join(ends) and ":" not in ends[-1]:       # else a word of a longer name would pass as the part, and the others as its pins
            raise wrong(name, "between the pins, each as name:net, and the type at the end is the word %s. A name of several words goes into quotes, such as name=\"Soil sensor\": %s" % (ends[-1][:40], line.strip()[:80]))
        value = " ".join(said)
        if letter == "C" and re.search("electrolyt|polar|tantal", value, re.I):
            lib = "Device:C_Polarized"
        ref = ref[1:] if letter == "X" and ref[1:2].isalpha() else ref
        kind = value.lower() if not lib and value.lower() in TYPES else None           # a part that Hardwire knows, by its type
        own = bool(kind and TYPES[kind].get("own"))    # module, chip and board: the line says all that there is to know about it
        named = kind == "module" or bool(kind) and TYPES[kind]["kind"] == "board"              # 7 at an Uno is D7, wherever it stands in the line. At a chip it is leg 7
        ends = [end.rpartition(":")[::2] for end in ends]
        legs = {str(int(pin)): net for pin, net in ends if pin.isdigit()} if not lib and not named and (kind or all(pin.isdigit() for pin, _ in ends)) else {}
        others = (str(n) for n in itertools.count(1) if str(n) not in legs)                     # the rest is counted from leg 1 on
        row = {"key": len(parts), "ref": ref, "symbol": letter, "value": given.get("name", "") if own else given.pop("value", "" if kind else value), "lib": lib or "SPICE:" + value, "about": models.get(value.lower(), ""), "fitted": True, "units": {1}, "pins": [],
               "fields": {**given, **({"Type": kind, "Hardwire": ref} if kind else {})}}
        for i, (pin, net) in enumerate(ends):
            number, pin = (pins.split()[i], pins.split()[i]) if lib else (str(int(pin)), pin) if legs and pin.isdigit() else (next(others), pin)
            if legs.get(number, net) != net:
                raise wrong(name, "leg %s is on two nets, %s and %s: %s" % (number, net, legs[number], line.strip()[:80]))
            net = "GND" if net == "0" else net
            row["pins"].append({"number": number, "name": "" if pin.isdigit() and kind and not named else pin, "type": "passive" if lib else "power_out" if kind == "board" and is_rail(pin) and volts(pin) else
                                "power_in" if GROUND.fullmatch(pin) or is_rail(pin) else "io" if kind == "board" else "passive", "unit": 1, "spot": (0, i), "node": ("pin", row["key"], i)})
            nets.join(("pin", row["key"], i), ("name", net.upper()))
            names.append((net, ("name", net.upper()), net == "GND"))
        parts.append(row)
    return netlist("SPICE", re.sub(r"(?i)^[\s*]*(?:\.title\s)?\s*", "", title), parts, nets, names)


# ---- From symbols to parts -----------------------------------------------------------------

UNITS = {"p": 1e-12, "n": 1e-9, "u": 1e-6, "\u00b5": 1e-6, "\u03bc": 1e-6, "m": 1e-3, "": 1, "r": 1, "k": 1e3, "meg": 1e6, "g": 1e9}
OHMS, FARADS = ((1e6, "M"), (1e3, "k"), (1, "")), ((1e-6, "uF"), (1e-9, "nF"), (1e-12, "pF"))
GROUND = re.compile(r"0|0V|(?:\w+[-_])?[ADPS]?GND(?:[ADPS]|REF|PWR|\d)*(?:[-_ (].*)?|VSS\w*|Earth\w*", re.I)
POWER = re.compile(r"\+.+|(?:\w+_)?V?\d+(?:\.\d+)?V\d*(?:_\w+)?|V(?:CC|DD|BUS|BAT|IN|SYS|S|MOT|M)(?:[-_ ]?\w{1,5})?|V\+|BATT?\+?", re.I)
# Words that make a signal of such a name: 3V3_EN switches 3.3 V on, VBUS_SENSE measures it and VSYNC belongs to a camera. And TXD_3V3 sends with 3.3 V, but 3V3_TX feeds a transmitter
CONTROL = re.compile(r"N?EN(?:ABLE)?\d?|ON|OFF|PG(?:OOD)?|GOOD|OK|FLT|FAULT|FB|DIV|SENSE|SNS|MEAS|MON|DET(?:ECT)?|SEL|CTRL|REF|LOW|OC|V\w*(?:SENSE|SNS|MEAS|MON|DET|DIV|REF|SET|SYNC|MID|FB)\w*|V\w+EN|VSPI|V(?:BATT?|BUS|IN|SYS)_ADC\d?", re.I)
SENDS = re.compile(r"[RT]XD?\d?|SDA|SCL|SCK|[MS]?CLK|MOSI|MISO|SD[IO]|CS|INT|IRQ|N?RST|N?RESET|PWM|SIG(?:NAL)?|DATA|DIN|DOUT|TRIG|ECHO|BTN|KEY|(?:GPIO|GP|IO|D|A)\d+", re.I)
NEGATIVE = re.compile(r"-(?:V(?!IN|OUT|REF|FB|SENSE)[A-Z]{0,3}|\d+(?:[.,]\d+)?V?\w*)|VEE\w*|V(?:CC|DD|S)?-|VNEG\w*|\w+_NEG", re.I)            # -12V, -VCC and VEE, but not -IN of a comparator
SMD = re.compile(r"SO(?:IC|T|P|N)?-|QF[NP]|BGA|SMD|_\d{4}_\d{4}Metric|TSSOP|LGA|DFN|WLCSP")             # cases that go into no breadboard
ROLES = {"input": "in", "output": "out", "tri_state": "out", "no_connect": "none", "io": "io"}         # the others are contact: nobody can say what such a pin does
ALSO = {"VDD": "VCC", "VDDIO": "VCC", "VIN": "VCC", "V+": "VCC", "+": "VCC", "VSS": "GND", "V-": "GND", "-": "GND", "SDI": "SDA", "SCK": "SCL", "SCLK": "SCL", "DATA": "SDA", "CLK": "SCL", "RESET": "RST", "CHIP_PU": "EN", "V5": "5V"}
# What makers of boards add to the name of a pin in their symbols: GPIO26_ADC0, 3V3_OUT, GND_3. And for a Raspberry Pi many people write BCM17 for GPIO17
LONGER = [(re.compile(long, re.I), short) for long, short in ((r"((?:GPIO|GP|IO|[AD]|P[A-K])\d+)_.+", r"\1"), (r"(?:.+_)?(?:BCM|GPI[XO]?)(\d+)(?:_.+)?", r"GPIO\1"), (r"(?:[ADPS]|USB_)?GND[-_@.]?\d*", "GND"), (r"\+?(\d+V\d*|V(?:CC|IN|BUS|SYS))(?:_OUT|[_@.]\d+)", r"\1"))]
# And to the name of a board: how its symbol is soldered or how many pins it shows, and a version with the same pins
SAME_BOARD = re.compile(r"\bv\d+(?:\.[\dx]+)*\b|[- ](?:SM[DT]|DIP|THT|debug|extensive|R2|symbol)\b", re.I)
# The pins of a socket for USB, and those of a regulator or a converter. Its output is where others get their power from
USB = re.compile(r"(V_?BUS\d?|\+?5V)|GND\d?|D[-+PMN]\d?|DATA[-+]|ID|CC\d?|SBU\d?|[TR]X\d?[-+PN]\d?|SH\w*|NC\d?|EP", re.I)
REGULATOR = re.compile(r"(V?OUT\+?|VO|OUTPUT|TAB)|V?IN[-+]?|VI|INPUT|V?OUT-|GND\d?|COM|ADJ(?:UST)?|FB|EN|SHDN|BYP|NC\d?", re.I)
NOT_FITTED = re.compile(r"(?<![a-z])(?:DNP|DNF|DNI|DNM|no[- _]?pop|not[ _]fitted|do[ _]not[ _](?:populate|fit|place|mount|install|stuff))(?![a-z])", re.I)
FUSED = re.compile(r".*(?:FUSED?|[_\dV]F|OUT|PROT(?:ECTED)?)", re.I)       # what the far side of a fuse is called
MOST_VOLTS = 60                                     # more is dangerous to touch, and no breadboard is made for it
# Mains, as people write it at a wire and as the pins of parts are called that are made for it. L and N mean that only together, and LINE alone is also what an audio device has
MAINS = re.compile(r"(?:V?AC(?:_IN)?[/(_ -]|MAINS[_ -]?)(?:L|N|LINE|LIVE|NEUT(?:RAL)?)\)?\d?|MAINS|PRI_(?:HI|LO|MID)|[+-]V\(CAP\)", re.I)
LIVE, NEUTRAL = re.compile("L|LINE|LIVE|PHASE", re.I), re.compile("N|NEUT(?:RAL)?", re.I)
OUTLET = re.compile(r"(?=.*(?:mains|ac|\d\s*V))(?:mains|ac)?[\W_]*(?:(?:\d+\s*(?:-|to)\s*)?(\d+)\s*V)?[\W_]*(?:ac|mains)?[\W_]*(?:in(?:put|let)?)?", re.I)           # what people call a plug for it: Mains, AC IN, 230V, 100-240 VAC
# Regulators in a TO-220 case: a 78xx gives the volts in its number, an LD1117V33 3.3 V, and an LM317 what its resistors say. The others with these numbers are in cases that are no TO-220
REGULATORS = re.compile(r"(?<![A-Z0-9])(?:(?:LM|L|MC|KA|UA)?78(?P<usual>05|06|08|09|1[0258]|24)|(?:LD1117V|LM1117T-?)(?P<low>\d\.?\d)|(?P<free>LM ?317))(?![LM\d])", re.I)
SOCKET = re.compile(r"(?:barrel|dc|power)[-_ ]?(?:power[-_ ]?)?jack|jack[-_ ]?dc", re.I)             # where the plug of a power supply goes in
CASES = re.compile(r"TO-?(?:3(?!\d)|39|92|252|263)|D2?PAK|SOT|SOIC|SO-?8|SMD", re.I)
TRIMMER = re.compile(r"trim|32(?:66|9[69])|33(?:62|86)|RM-?065|T73|TC33|GF063", re.I)          # what a symbol or a case calls one that is turned with a screwdriver. 3266, 3296 and 3299 are narrow and high
# The legs of a relay that changes one contact over: as the standard has them, and as KiCad numbers those of the blue ones
RELAYS = (({"11": "COM", "13": "COM", "12": "NC", "14": "NO", "A1": "COIL1", "A2": "COIL2"}, re.compile(r"relay|(?<![a-z])(?:srd|g5le|jqc)(?![a-z])", re.I)),
          ({"1": "COM", "2": "COIL2", "3": "NO", "4": "NC", "5": "COIL1"}, re.compile(r"(?<![a-z])(?:srd|g5le)(?![a-z])", re.I)))
NAMESAKES = {"lm317", "lm358", "74hc00", "74hc02", "74hc04", "74ahct125"}         # types whose name is also what everybody calls that part. In a netlist of somebody else it means no more than that
MODEL = "IN1+", "IN1-", "VCC", "GND", "OUT1"       # the nodes of an op-amp without names, in the order that the models of its makers have
# What is printed on other common transistors, and their legs as in the sizes of parts.json: from left to right, seen from the flat side, which is the one with the print
LEGS = (("NPN CBE", r"bc(?:5(?:4[6-9]|50|17)|33[78])|p2n2222"), ("PNP CBE", r"bc(?:5(?:5[6-9]|60|16)|32[78])|p2n2907"), ("NPN EBC", r"pn2222|2n(?:3903|4401|5551)|s?s90(?:13|14|18)|ss8050|mpsa(?:06|13|14|18|42)"),
        ("PNP EBC", r"(?:pn|2n)2907|2n(?:3905|4403|5401)|s?s901[25]|ss8550|mpsa(?:56|92)"), ("NPN ECB", r"(?:2s)?c(?:945|1815)|bc63[579]|bd13[579]"), ("PNP ECB", r"(?:2s)?a(?:733|1015)|bc6(?:36|38|40)|bd1(?:36|38|40)"))
PCH = re.compile(r"irf[a-z]{0,2}9\w+|irf(?:4905|5305|5210|6215)\w*|(?:fqp|ndp|ntd|spp|ipp|stp|mtp|rfp|fdn|fds)\w*\dp(?:\d\w*)?|ao(?:34(?:01|07|15)|44(?:03|07)|d4(?:03|09))\w*|si23(?:01|05|23)\w*|bss84\w*|bs250\w*|tp0610\w*|zvp\w+", re.I)       # MOSFETs that are P-channel, though only their number says so
ZENERS = (3.3, 3.6, 3.9, 4.3, 4.7, 5.1, 5.6, 6.2, 6.8, 7.5, 8.2, 9.1, 10, 11, 12, 13, 15, 16, 18, 20, 22, 24, 27, 30, 33, 36, 39, 43, 47, 51, 56, 62)            # volts of a 1N4728, a 1N4729 and so on
WORDS = {"L": "Inductor", "R": "Resistor", "C": "Capacitor", "D": "Diode", "Q": "Transistor", "R Potentiometer": "Potentiometer"}           # short names of symbols

# What the name of a symbol says. The whole name has to fit, with anything after an underscore. The first line that fits decides; without one the letter in front of the number of the part does.
KINDS = [(kind, re.compile(r"(?:%s)(?:_.*)?" % names, re.I)) for kind, names in (
    ("nothing", r"mountinghole|fiducial|testpoint|logo|sym|heatsink|housing|graphic"),
    ("gap", r"(?:solder)?jumper_\d_open"),
    ("wire", r"net-?tie|(?:solder)?jumper_\d_(?:bridged|closed)\d*"),
    ("bead", r"ferrite_?bead"),
    ("fuse", r"(?:poly|pico)?fuse(?:_?holder)?"),
    ("potentiometer", r"r_(?:potentiometer|pot|trim|variable)|pot(?:entiometer)?|trimpot"),
    ("led", r"led"),
    ("resistor", r"r(?:_(?:small|us|shunt))?|res(?:istor)?|thermistor|ntc|ptc"),
    ("capacitor", r"c|cp\d?|cap(?:acitor)?"),
    ("diode", r"d|diode|1n\d+\w*|bat\d+\w*"),
    ("transistor", r"q|p?2n\d+\w*|2s[abcdjk]\d+\w*|b(?:[cdfu]|ss?)\d+\w*|irl?[fz]\w*\d+\w*|irl\w*\d+\w*|ao\d+\w*|mmbt\w+|tip\d+\w*|s[89]0\d\d\w*"),
    ("button", r"sw_(?:push|mec|tactile)|push_?button|button|tact(?:ile)?"),
    ("switch", r"sw(?:_(?:spst|spdt|slide|toggle|rocker))?"),
    ("battery", r"battery|cell"),
    ("voltage", r"v(?:dc|sin|pulse|pwl|exp|trrandom|am|sffm)"),
    ("buzzer", r"buzzer"),
    ("motor", r"motor(?:_dc)?"),
    ("connector", r"conn|barrel_?jack|screw_?terminal|usb\w*|jack|pin_?header\w*|header\w*|terminal\w*"),
)]
PLUG = dict(KINDS)["connector"]
POLAR = {"led", "diode", "transistor", "potentiometer", "battery", "voltage", "buzzer", "motor", "switch"}       # whoever doesn't know their pins turns them around
# What protects others from too many volts. It is no plain diode, and many let a current through both ways
TVS = re.compile(r"(?<![a-z])tvs|trans(?:il|z?orb)|(?<![a-z])(?:SM[ABCDF]J|P[46](?:KE|SM[AB])|1\.5KE|TPD)\d|(?<![a-z])[A-Z]{0,3}ESDA?(?:\d|(?![a-z]))", re.I)
AMPS = re.compile(r"(?<![\d.,])(\d+(?:[.,]\d+)?) ?(m?)A(?![b-eg-su-z])", re.I)       # 500mA, and also T500mA and 2AT: letters for slow and fast
BLOWS = "Nothing says at how many amps it blows%s. The plan says 500mA until somebody corrects it"
LETTERS = {"R": ("resistor", 2), "C": ("capacitor", 2), "D": ("diode", 2), "LED": ("led", 2), "Q": ("transistor", 3), "T": ("transistor", 3), "BT": ("battery", 2), "BAT": ("battery", 2), "SW": ("button", 2), "S": ("button", 2), "BTN": ("button", 2),
           "F": ("fuse", 2), "FB": ("bead", 2), "RV": ("potentiometer", 3), "POT": ("potentiometer", 3), "BZ": ("buzzer", 2), "M": ("motor", 2), "J": ("connector", 0), "P": ("connector", 0), "CN": ("connector", 0), "X": ("connector", 0), "TP": ("nothing", 0)}


def amount(text, by="KiCad"):
    """4k7, 4.7 k\u03a9 or 0.1uF/16V as a number, or None if it doesn't begin with one. For LTspice and SPICE 1M is a thousandth."""
    m = re.match(r"\s*(\d+(?:[.,]\d+)?(?:e[+-]?\d+)?|[.,]\d+|(?=r\d))\s*(meg|[pnu\u00b5\u03bcmkrg]?)(\d*)", text, re.I)
    if not m:
        return None
    number, unit, rest = m[1].replace(",", "."), "meg" if m[2] == "M" and by == "KiCad" else m[2].lower(), m[3]
    return float(number + ("." + rest if rest and "." not in number else "") or 0) * UNITS[unit]


def spell(x, steps):
    """4700 -> 4.7k"""
    size, letters = next((step for step in steps if x >= step[0] * 0.9995), steps[-1])
    return ("%.3f" % (x / size)).rstrip("0").rstrip(".") + letters


def volts(text):
    """What the name of a net says: +3V3 is 3.3 V, and VBUS 5 V. None if it says nothing."""
    m = re.search(r"(?<![\d.])(\d+)(?:[.,](\d+))?V(\d*)", text, re.I) or re.fullmatch(r"\+(\d+)(?:[.,](\d+))?()", text)
    return float("%s.%s" % (m[1], m[2] or m[3] or 0)) if m else 5.0 if re.search("VBUS|USB", text, re.I) else None


def is_rail(name):
    """Does the name of a net or a pin say that power comes over it? So do +5V, VBAT and PI_5V"""
    words = [word for word in re.split(r"[\W_]+", name) if word]
    first = next((i for i, word in enumerate(words) if POWER.fullmatch(word)), len(words))
    return bool(POWER.fullmatch(name)) and not any(map(CONTROL.fullmatch, [name, *words])) and not any(map(SENDS.fullmatch, words[:first]))


FORMULA = re.compile(r"\s*V\s*=\s*([-+]?\.?\d[\d.]*[a-z]*)\s*(\*\s*sin\(.*\))?\s*", re.I)            # the only ones that say how many volts: V=5 and V=325*sin(2*pi*50*time)


def written(part):
    """The value of a source as SPICE writes it. KiCad has fields of its own for that: dc=0 ampl=325 f=50 is sine(0 325)"""
    own, value = part["fields"], FORMULA.sub(lambda m: "sine(0 %s)" % m[1] if m[2] else m[1], part["value"])
    given = {key.lower(): word.strip('"') for key, word in re.findall(r'(\w+)=("[^"]*"|\S+)', own.get("Sim.Params", "").replace('\\"', '"'))}
    forms = (("model", "{model}"), ("pwl", "pwl({pwl})"), ("y1", "pulse({y1} {y2})"), ("ampl", "sine({dc} {ampl})"), ("dc", "{dc}"))
    form = next((form for key, form in forms if key in given), "").format_map({"dc": "0", "y2": "0", **given})
    return " ".join(filter(None, (own.get("Spice_Model"), form, value, own.get("Value2", "") if own.get("Value") else "", "ac %s" % given["ac"] if "ac" in given else "")))          # LTspice has AC 1 in its second one


def source(text, by):
    """What a source gives: 5, DC 12 AC 1, SINE(0 325 50), PWL(0 0 1m 170) -> (its steady volts or None, its signal or None, (the least, the most volts that it reaches) or None if nobody can read that)"""
    def of(word):
        size = amount(word.lstrip("+-"), by)
        return -size if size and word.startswith("-") else size
    steady, small = (re.search(r"(?:%s)[\s(=]*([-+]?\.?\d\S*)" % begins, text, re.I) for begins in (r"^|\b(?:dc|volts)\b", r"\bac\b"))
    level, wave = steady and of(steady[1]), re.search(r"\b(pulse|sine?|exp|pwl|sffm|am|trrandom|trnoise)\b(.*)", text, re.I)
    swing, isOpen = small and of(small[1]) or 0, False
    reached = [v for v in (level, *((-swing, swing) if swing else ())) if v is not None]
    if wave:
        kind, rest = wave[1].lower(), wave[2]
        words = [of(word) for word in re.split(r"[\s,]+", " ".join(re.findall(r"\(([^()]*)\)", rest)).strip())]
        if kind == "pwl":                           # a time, its volts, the next time, and so on
            points, scale = words[1::2], re.search(r"value_scale_factor\s*=\s*(\S+)", rest, re.I)
            times = of(scale[1]) if scale else 1
            ends = [v * times for v in points] if len(words) % 2 == 0 and None not in (*points, times) else []
        elif kind[:2] == "tr" or len(words) < 2 or None in words[:2] or kind[:3] == "sin" and any(v and v < 0 for v in words[4:5]):           # noise, or a sine that grows
            ends = []
        else:
            one, two = words[:2]
            middle, far = (0, one * (abs(two) + 1)) if kind == "am" else (one, two)
            ends = [one, two] if kind in ("pulse", "exp") else [middle - far, middle + far]
        reached, isOpen = reached + ends, not ends and max(map(abs, reached), default=0) <= MOST_VOLTS
    signal = wave[0].strip() if wave else small[0].strip() if small and level is None else None                # only AC 1 is what somebody sends into an amplifier
    return level, signal, (min(reached), max(reached)) if reached and not isOpen else None


def climb(steps, net):
    """From this net on along the batteries and sources -> {each net that they join with it: (the least, the most volts that it is above it)}. steps: as rises() makes them"""
    found, way = {net: (0, 0)}, [net]
    for one in way:                                 # it grows on the way
        for other, low, high in steps[one]:
            if other not in found:
                found[other] = round(found[one][0] + low, 2), round(found[one][1] + high, 2)
                way.append(other)
    return found


def most(span):
    """How far from 0 V it gets"""
    return max(map(abs, span or (0,)))


def battery_volts(text):
    """How many volts a battery has that is called so: 9V, CR2032, 2xAA, 3S LiPo, or 12. None if nothing says it: 1000mAh only says how long it lasts. And 18650 is how large it is"""
    cell = next((v for words, v in ((r"life", 3.2), (r"li-?po|li-?ion|(?<!\d)(?:18650|21700|14500|16340)(?!\d)", 3.7), (r"cr\d{4}", 3), (r"(?<![a-z])(?:\d+ ?x ?)?a{2,4}(?![a-z])|lr\d\d", 1.5)) if re.search(words, text, re.I)), None)
    row = re.search(r"(?<!\d)(\d{1,2}) ?(?:x|s\b)", text, re.I)
    alone = re.fullmatch(r"\s*(\d{1,3}(?:[.,]\d+)?)\s*", text)
    return volts(re.sub(r"(\d) (?=V)", r"\1", text, flags=re.I)) or (round(cell * int(row[1] if row else 1), 2) if cell else float(alone[1].replace(",", ".")) if alone else None)


def zener(text):
    """How many volts such a diode holds, as people write it: BZX55C3V3, 1N4728A, 5V1, Zener 3.3 V. None: it is another diode, or nothing says it. SMAJ5.0A doesn't: that one begins at 6.4 V."""
    number = re.search(r"\b1N47(2[89]|[345]\d)(?!\d)", text, re.I)
    found = re.search(r"\b(?:BZ[A-Z]\d{2,3}-?[A-F]|ZMM|ZPD)(\d{1,2})(?:[V.](\d+))?(?!\d)", text, re.I) or re.search(r"zener|\bBZ[A-Z]\d|\bMM\w*Z\d", text, re.I) and re.search(r"(?<![A-Y\d.,])(\d+)(?:V(\d+)|(?:[.,](\d+))? ?V)(?![A-Z\d])", text, re.I)
    level = ZENERS[int(number[1]) - 28] if number else float("%s.%s" % (found[1], next(filter(None, found.groups()[1:]), 0))) if found else 0
    return level if 1 <= level <= MOST_VOLTS else None


def plain(pin):
    """The name of a pin in letters that a plan can have: ~{RESET}/PC6 -> RESET/PC6. Nothing for ~, which is KiCad's word for no name"""
    pin = re.sub(r"~|\{|\}", "", pin)
    pin = re.sub(r"[^A-Za-z0-9_+./-]+", "_", pin if re.fullmatch(r"[Pp]\d{1,2}\.\d{1,2}", pin) else pin.replace(".", "_")).strip("_/")
    while len(pin) > 16 and "/" in pin:
        pin = pin.rpartition("/")[0]
    return pin[:16]


def called(pin):
    """What the pin of a board or module may be called there: D0/RX -> D0/RX, D0, RX, and GPIO26_ADC0 -> GPIO26_ADC0, GPIO26"""
    pieces = [p for p in (p.strip("_") for p in re.split(r"[/\s(),]+", re.sub(r"~|\{|\}", "", pin))) if p]
    return list(dict.fromkeys([*pieces, *(p.lstrip("+") for p in pieces if p != "+"), *(long.sub(short, p) for p in pieces for long, short in LONGER if long.fullmatch(p)), *(ALSO[p.upper()] for p in pieces if p.upper() in ALSO)]))


def names_of(part, more=SAME_BOARD):
    """What a part is called, as its value and as its symbol, without what the makers of symbols add"""
    return [more.sub("", text.replace("_", " ")).strip() for text in (part["value"], part["lib"].rpartition(":")[2].rpartition("\\")[2])]


def model_of(part):
    """What is printed on a chip. Its value says it if that is such a number: a DRV134 that is drawn with the symbol of a TL072 is no TL072. Else its symbol does"""
    value, name = names_of(part)
    return value if " " not in value and len(re.findall(r"\d", value)) > 2 else "%s %s" % (value, name)


def relay_legs(part):
    """{number: pin} of a relay without a board that changes one contact over, or None"""
    numbers, said = {pin["number"] for pin in part["pins"]}, " ".join((*names_of(part), part["fields"].get("Footprint", "")))
    ends = lambda legs: [legs[number] for number in numbers]
    return None if any(pin["type"] == "guessed" for pin in part["pins"]) else next((legs for legs, called in RELAYS if numbers <= legs.keys() and {"COIL1", "COIL2"} <= {*ends(legs)} and len({*ends(legs)}) == len(numbers) > 2 and called.search(said)), None)


def boards_of(part, *others):
    """Which boards a part can be, by its value, by both of its names, and by its symbol. The value says more than the symbol: Pico 2 W. others: what else it can be called.
    A version can also be another board: an ESP32 DevKit V1 has 30 pins. Without it that is the name of a DevKitC, which comes next, because some call that one V1, too"""
    (value, name), (whole, all) = names_of(part), names_of(part, re.compile("(?!)"))
    return [*dict.fromkeys(id for text in dict.fromkeys((whole, value, *others, "%s %s" % (value, name), all, name)) for way in (text, re.sub(r"(?<=[a-z])(?=[A-Z]|\d{4})", " ", text)) for id in boards_named(way))]


@functools.lru_cache(1024)
def boards_named(text):
    """Which boards a part can be that is called so: a longer name without anything else in it, or just the short one, such as Pico. That alone says too little, but here its pins have to fit, too"""
    known, short = enricher.known_boards(text), re.sub(r"\W+", "-", text.lower())
    boards = {kind: t for kind, t in TYPES.items() if t["kind"] == "board" and not t.get("own")}
    return (*([short] if short in boards else [b["id"] for b, more, _ in known if len(known) == 1 and not more and b["id"] in boards]), *(kind for kind, t in boards.items() if "called" in t and re.search(t["called"], text.lower())))


def listed(things, most=6):
    things = [*dict.fromkeys(things)]
    return wiring.listed(things[:most] + ["%d more" % (len(things) - most)] * (len(things) > most))


def size_for(kind, used=()):
    """The size of a board that a schematic means, as a setting, if its sizes differ in their pins. A schematic can use all of them, so it is the one with the most: a micro:bit in a breakout.
    If none has more, it is the first one with those that are used: a NodeMCU only has the pin VU as a V3"""
    sizes = wiring.sizes_with_pins(kind)
    there = {size: Part({"id": "x", "type": kind, "size": size}, 0) for size in sizes}
    has = lambda size: all(any(map(there[size].pin, called(name))) for name in used)
    return {"size": max(sizes, key=lambda size: (sizes[size], has(size)))} if sizes else {}


def usual(row):
    """The same row with each setting that it leaves out"""
    t, row = TYPES[row["type"]], wiring.alike(row)
    return {**row, **{k: v for k in t.get("settings", {}) if k not in row and (v := wiring.usual(t, k, row.get("size"))) is not None}}


# In how far a breadboard isn't the schematic, for one part and for several
DIFFERS = {"wire": ("%s is only a wire", "%s are only wires"), "diode": ("%s is only a plain diode", "%s are only plain diodes"), "open": ("%s stays open", "%s stay open"), "gone": ("%s is left out", "%s are left out"), "guess": ("the pins of %s are a guess",),
           "ideal": ("%s exists only in a simulation", "%s exist only in a simulation"), "contacts": ("the contacts of %s are left out",), "sheet": ("the sheet %s is missing", "the sheets %s are missing"), "bus": ("what a bus joins is missing (%s)",)}


class Bill:
    """The parts of a netlist as parts of a wiring plan. rows: as in the plan. at: {(id, pin): net}. made: {key of the part in the schematic: id}. legs: {(that key, number of its pin): (id, pin)}. review: what somebody has to look at. plugged: ids of the parts that go into the
    breadboard. strange: those of parts that Hardwire only knows from the schematic. guessed: parts that are a board of which nothing says the version. out: {key: name} of what a breadboard doesn't need, such as a logo or a closed jumper. differs: {key: (a word of DIFFERS, name)} of what isn't as in the schematic. open: [(key or None, name or None, message)] of what stays in the plan as unresolved. across: {net: [it, and those that only a fuse
    keeps apart from it]}"""

    def __init__(self, drawn, folder=None):
        self.by, self.names, self.folder, self.same = drawn["by"], {net: [*some] for net, some in drawn["names"].items()}, folder, Groups()
        self.rows, self.at, self.legs, self.made, self.review, self.open, self.out, self.differs, self.plugged, self.strange, self.guessed, self.ids = [], {}, {}, {}, [], [], {}, {}, [], [], [], {"bb", "bb2", "bb3", "bb4"}
        for id, message in drawn["asked"]:
            key = next((part["key"] for part in drawn["parts"] if part["fields"].get("Hardwire") == id), None)
            if key is not None or not id:           # of a part that is gone, nothing is left to settle
                self.ask(id and {"ref": id, "key": key}, message)
        for file in drawn["missing"]:
            self.ask(None, "The sheet %s isn't here, so its parts are missing. Import the schematic together with all its sheets" % file)
            self.differs["sheet", file] = "sheet", file
        if drawn["buses"]:
            self.differs.update({("bus", name): ("bus", name) for name in drawn["buses"]})
            self.ask(None, "Hardwire doesn't follow a bus from sheet to sheet or from pin to pin, so what these join is missing: %s. Join those lines yourself" % listed(drawn["buses"]))
        for ref, number in drawn["double"]:
            self.ask({"ref": ref, "key": None}, "Its symbol has pin %s twice, on two nets. Only the first is here. Correct the symbol" % number)
        for ref, number in drawn["loose"]:
            self.tell(ref, "Its pin %s lies on a wire without a dot. %s doesn't join them, so here they aren't joined either" % (number, self.by))
        if drawn["dangling"]:
            self.tell(None, "%d wires end on another wire without a dot. %s doesn't join them, so here they aren't joined either" % (drawn["dangling"], self.by))
        parts = []
        for part in drawn["parts"]:
            part["kind"] = self.kind(part)
            if not part["fitted"] or part["kind"] in ("nothing", "gap") or NOT_FITTED.search(part["value"]):
                self.out[part["key"]] = part["ref"]
            elif part["kind"] not in ("wire", "bead") or not self.wire(part):
                parts.append(part)
        self.inside(parts)
        self.join_voltages(parts)
        strong = self.beyond(self.same.root(net) for net in drawn["power"])
        parts = self.safe(parts, strong)
        self.find_sources(parts)
        self.users = collections.Counter(self.same.root(pin["net"]) for part in parts for pin in part["pins"])
        self.levels(parts, strong)
        self.regulators = {part["key"]: found for part in parts if (found := self.regulated(part, parts))}
        self.inlets(parts)
        self.fed = self.beyond(self.net(pin) for part in parts for pin in part["pins"] if pin["type"] == "power_out" and part["kind"] != "connector" or part["kind"] in ("battery", "voltage") and pin["number"] == "1" and pin["name"] != "-")
        for part in parts:
            isGuessed = any(pin["type"] == "guessed" for pin in part["pins"])             # then nobody knows which leg is which
            if not (self.own(part) if self.is_own(part) else self.regulator(part) or self.relay(part) or not isGuessed and self.known(part) or part["kind"] and getattr(self, part["kind"])(part)):
                self.generic(part)
        self.supplies()

    # ---- What is what

    def kind(self, part):
        name, letter, own = part["lib"].rpartition(":")[2].rpartition("\\")[2], re.match(r"[A-Za-z]*", part["ref"])[0].upper(), part["fields"].get("Type")
        found = next((kind for kind, names in KINDS if names.fullmatch(name)), None)
        kind, pins = LETTERS.get(letter, (None, 0)) if self.by != "LTspice" or part["symbol"].lower() not in IDEAL else (None, 0)          # its F1 is a source that only a computer has
        kind = found or (kind if not pins or len(part["pins"]) == pins else None)
        if own in TYPES:                            # then the letter says nothing
            kind = {"fuse": "fuse", "battery": "battery", "supply": "battery"}[own] if own in ("fuse", "battery", "supply") else None if kind in ("wire", "bead", "fuse", "gap", "nothing") else kind
        elif len(part["pins"]) == 2 and kind in (None, "resistor") and re.search(r"(?<![a-z])(?:poly|pico)?fuse(?![a-z])" + r"|\bptc\b.*\d ?m?A\b" * (kind == "resistor"), "%s %s" % (name.replace("_", " "), part["value"]), re.I):
            return "fuse"                           # also one that somebody has drawn as a resistor
        if kind == "fuse" and len(part["pins"]) != 2 or kind in POLAR and any(pin["type"] == "guessed" for pin in part["pins"]):
            return None
        if FORMULA.fullmatch(part["value"]) and len(part["pins"]) == 2:
            kind = "voltage"                        # any other formula exists only in a simulation
        size = amount(part["value"], self.by)        # less than a milliohm is a wire, and with a source of 0 V LTspice measures a current
        return "wire" if kind == "resistor" and size is not None and size < 1e-3 or kind == "voltage" and self.by != "KiCad" and source(written(part), self.by) == (0, None, (0, 0)) else kind

    def tell(self, ref, message):
        self.review.append({**({"part": ref} if ref else {}), "message": message})

    def ask(self, part, message):
        """Like tell(), for what the plan assumes although nobody has said it, and for what it lacks. That stays in the plan as unresolved until somebody has settled it"""
        part = part or {"ref": None, "key": None}
        self.tell(part["ref"], message)
        self.review[-1]["unresolved"] = True
        self.open.append((part["key"], part["ref"], message))

    def net(self, pin):
        return self.same.root(pin["net"])

    def wire(self, part):
        """A part that only joins what is at its ends: a closed jumper, 0 ohms, or a bead, which on a breadboard does no more than that"""
        bridged = re.search(r"bridged(\d+)", part["lib"], re.I)
        ends = [pin for pin in part["pins"] if not bridged or pin["number"] in bridged[1]]
        if len(ends) < 2:
            return False
        says = {("ground" if GROUND.fullmatch(name) else volts(name) or "power") for pin in ends for name in self.names.get(self.net(pin), ()) if GROUND.fullmatch(name) or is_rail(name)}
        if len(says) > 1:                           # two such bridges are a choice, and only one of them gets soldered
            self.ask(part, "%s would join %s. It stays open here. Look up whether it belongs there" % (self.title(part), listed([self.names[self.net(pin)][0] for pin in ends])))
            self.differs[part["key"]] = "open", part["ref"]
            return True
        for pin in ends[1:]:
            self.join(self.net(pin), self.net(ends[0]))
        message = "%s is a plain wire on the breadboard" % self.title(part)
        if part["kind"] == "bead":
            self.ask(part, message)
            self.differs[part["key"]] = "wire", part["ref"]
        else:
            self.tell(part["ref"], message)
            self.out[part["key"]] = part["ref"]
        return True

    def join(self, a, b):
        """These two nets are one from now on, with the names of both"""
        self.same.join(a, b)
        if a != b and a in self.names:
            self.names.setdefault(b, []).extend(self.names.pop(a))

    def join_voltages(self, parts):
        """A fuse keeps its two nets apart, but both have the same voltage until it blows. So for each question about that, a net also has the names of those behind its fuses. Unless one of them is
        ground and another one power: that stays as it is drawn, and the check finds the short circuit"""
        ends, groups, self.across, self.drawn = [[*map(self.net, part["pins"])] for part in parts if part["kind"] == "fuse" and len(part["pins"]) == 2], Groups(), {}, dict(self.names)
        for a, b in ends:
            groups.join(a, b)
        for net in dict.fromkeys(itertools.chain(*ends)):
            self.across.setdefault(groups.root(net), []).append(net)
        self.across = {net: some for some in self.across.values() for net in some}
        for net, some in self.across.items():
            names = [*dict.fromkeys(name for other in (net, *some) for name in self.drawn.get(other, ()))]
            if names and not (any(map(GROUND.fullmatch, names)) and any(map(is_rail, names))):
                self.names[net] = names

    def beyond(self, nets):
        """These nets, and those behind their fuses"""
        return {other for net in nets for other in self.across.get(net, (net,))}

    def inside(self, parts):
        """Two pins in the symbol of a board can be one inside of it, such as SDA and A4 of an Uno, or all GND of a Pico. Then the board joins what the schematic leads to each of them. But never two
        supplies, if they aren't the same for sure: that can be a mistake, and known() says so"""
        users = collections.Counter(self.net(pin) for part in parts for pin in part["pins"])
        level = lambda net: next((0 if GROUND.fullmatch(name) else volts(name) or name for name in self.names.get(net, ()) if GROUND.fullmatch(name) or is_rail(name)), None)
        for part in parts:
            used = [pin for pin in part["pins"] if pin["type"] != "no_connect" and (users[self.net(pin)] > 1 or level(self.net(pin)) is not None)]
            for kind in boards_of(part) if len(used) > 1 and part["kind"] is None else ():
                there, at = Part(usual({"id": part["ref"], "type": kind}), 0), collections.defaultdict(dict)
                for pin in used:
                    at[next((found for word in called(pin["name"]) if (found := there.pin(word))), None)][self.net(pin)] = plain(pin["name"])
                if None in at:                      # it has a pin that this board doesn't have
                    continue
                for own, nets in at.items():
                    if len(nets) > 1 and len({level(net) for net in nets} - {None}) < 2:
                        first, *others = nets
                        for net in others:
                            self.join(net, first)
                        self.tell(part["ref"], "%s are one pin inside, so what is connected to them is one net" % listed(dict.fromkeys(nets.values())) if len(set(nets.values())) > 1 else "Its symbol has %s %d times on different nets. Inside it is one pin, so these are one net" % (nets[first], len(nets)))
                break

    def title(self, part):
        """What people call it: its value, or else the name of its symbol"""
        name = part["lib"].rpartition(":")[2].rpartition("\\")[2].replace("_", " ")
        name, said = WORDS.get(name, name), re.sub(r"[\x00-\x1f]+", " ", part["value"]).strip()
        if said != name and "Hardwire" not in part["fields"] and re.fullmatch(r"[\d.,]+ ?[^\W\d]{0,3}\d?", said):        # 10k alone says nothing, but in a file from Hardwire 4511 is the whole name
            said = "%s %s" % (name, said)
        return (said if re.search(r"[A-Za-z]{2}|\d", said) and said.lower() != name.lower() else name)[:120] or part["ref"]

    def safe(self, parts, strong):
        """The parts that may go onto a breadboard, so none with a pin at mains or at more than 60 V. Of a relay module only the contacts stay open, because its other side has no connection to them"""
        live, rest, out, relay = self.live(parts, strong), [], [], Part({"id": "x", "type": "relay"}, 0)
        called, self.danger, self.hot = {}, "", set()
        for part in parts:
            hot = [live[self.net(pin)] for pin in part["pins"] if self.net(pin) in live]
            called.update(dict.fromkeys(hot))
            self.hot.update([part["key"]] * bool(hot))
            bare = hot and (relay_legs(part) or part["fields"].get("Type") == "bare-relay" and {pin["number"]: pin["name"] for pin in part["pins"]})
            if bare:
                part["pins"] = [pin for pin in part["pins"] if self.net(pin) not in live and bare[pin["number"]].startswith("COIL")]
            if bare and part["pins"]:
                part["bare"] = bare
                out.append("the contacts of %s" % part["ref"])
                self.differs[part["key"]] = "contacts", part["ref"]
            elif hot and (part["fields"].get("Type") == "relay" or re.search(relay.type["called"], "%s %s" % (part["value"], part["lib"].replace("_", " ")), re.I)):
                part["pins"] = [pin for pin in part["pins"] if self.net(pin) not in live and relay.roles.get(relay.pin(pin["name"])) != "contact"]
                out.append("the contacts of %s" % part["ref"])
                self.differs[part["key"]] = "contacts", part["ref"]
            elif hot:
                out.append(part["ref"])
                continue
            rest.append(part)
        if out:
            self.danger = "%s can kill you: that is mains, or more than %d V. No breadboard is made for it, so what is connected there isn't in the plan: %s" % (listed(called), MOST_VOLTS, listed(out, 12))
            self.ask(None, self.danger)
        return rest

    def find_sources(self, parts):
        """Who gives power. A netlist doesn't say that it comes out of a USB socket and out of a regulator, and many symbols don't either. plugs: the keys of such sockets. makers: those of regulators, which need some themselves"""
        self.plugs, self.makers = set(), set()
        for part in parts:
            if not TYPES.get(part["fields"].get("Type"), {"own": True}).get("own"):
                continue                            # one that Hardwire knows
            names = [plain(pin["name"]) for pin in part["pins"]]
            said = " ".join(names).upper()
            for known, keys, fits in ((USB, self.plugs, re.search(r"V_?BUS|5V.*D[-+PMN]|D[-+PMN].*5V", said)), (REGULATOR, self.makers, re.search(r"\bV?I(?:N|NPUT)?\b", said) and len(names) < 9)):
                found = [known.fullmatch(name) for name in names]
                if fits and all(found) and any(m[1] for m in found):
                    keys.add(part["key"])
                    for pin, m in zip(part["pins"], found):
                        pin["type"] = "power_out" if m[1] else pin["type"]

    def ends(self, part):
        """Plus and minus of a battery or a source, or the two ends of a fuse. None for any other part"""
        return self.sides(part, ("+", "1"), ("-", "2")) if part["kind"] in ("battery", "voltage") else part["pins"] if part["kind"] == "fuse" and len(part["pins"]) == 2 else None

    def rises(self, parts, signals=True):
        """How many volts the nets have that batteries, sources and fuses join, added up along them -> ({net: [(another net, the least, the most volts that it is above this one)]}, [{net: (the least, the most)}, ...]). A signal reaches everything between
        two values, and a steady source has the same one twice. In the first of these groups ground has 0 V, and in each other one the lowest net. signals: also those that change, and sources that nobody can read, which give at least nothing"""
        ground, steps = [net for net, some in self.names.items() if any(map(GROUND.fullmatch, some))], collections.defaultdict(list)
        joins = [(net, ground[0], 0, 0) for net in ground]
        for part in parts:
            ends = self.ends(part)
            level, wave, span = self.says(part) if ends and part["kind"] != "fuse" else (None, None, None)
            if ends and (signals or part["kind"] == "fuse" or level and not wave):
                joins.append((*map(self.net, ends), *((span or (0, 0)) if signals else (level or 0, level or 0))))
        for plus, minus, low, high in joins:
            steps[minus].append((plus, low, high))
            steps[plus].append((minus, -high, -low))
        groups = []
        for net in [*steps]:
            if not any(net in group for group in groups):
                group = climb(steps, net)
                groups.append(group if net in ground else climb(steps, min(group, key=group.get)))
        return steps, groups

    def live(self, parts, strong):
        """The nets with mains or more than 60 V -> {net: what it is called}. Their own names say it, or a source, a plug or the pins of a part on them"""
        found, names = {}, [(name, net) for net, some in self.names.items() for name in some]

        def look(names):
            isPair = all(any(kind.fullmatch(name) for name, _ in names) for kind in (LIVE, NEUTRAL))
            return [(name, net) for name, net in names if MAINS.fullmatch(name) or isPair and (LIVE.fullmatch(name) or NEUTRAL.fullmatch(name)) or (volts(name) or 0) > MOST_VOLTS]
        for name, net in look(names) + [(name, net) for name, net in names if net in strong and name.upper() in ("AC", "HT", "LINE", "NEUT", "VAC")]:
            found.setdefault(net, name)
        for part in parts:
            pins, value = [(plain(pin["name"]), self.net(pin)) for pin in part["pins"]], part["value"]
            isBridge = all(re.fullmatch(r"AC\d?|~|[+-]?", name, re.I) for name, _ in pins)                # of diodes, and that is mostly for a few volts
            for name, net in look(pins) + [(name, net) for name, net in pins if name.upper() == "AC" and not isBridge]:
                found.setdefault(net, "%s of %s" % (name, part["ref"]))
            level, hot = 0, dict.fromkeys(net for _, net in pins if not any(map(GROUND.fullmatch, self.names.get(net, ()))))              # not the earth of a plug
            if part["kind"] == "voltage":            # also a signal. What several give together comes below
                level = most(self.says(part)[2])
            elif part["kind"] == "connector" and (says := OUTLET.fullmatch(value.strip())) and (len(hot) > 1 or value.strip().upper() != "AC"):              # 300V 16A is only what it could take. And AC with one side on ground is a sound without its DC
                level = float(says[1] or 230)
            for net in hot if level > MOST_VOLTS else ():
                found.setdefault(net, self.names.get(net, [part["ref"]])[0])
        title = {self.net(pin): "%s of %s" % (sign, part["ref"]) for part in parts for sign, pin in zip("12" if part["kind"] == "fuse" else "+-", self.ends(part) or ())}
        title.update({net: some[0] for net, some in self.names.items()})
        said = {net: -level if NEGATIVE.fullmatch(name) else level for net, some in self.names.items() for name in some if (is_rail(name) or NEGATIVE.fullmatch(name)) and (level := volts(name))}
        (steps, groups), far, self.reach = self.rises(parts), {net: abs(level) for net, level in said.items()}, {}            # far: how far from ground each net gets. reach: from where to where
        isGrounded = lambda group: any(GROUND.fullmatch(name) for net in group for name in self.names.get(net, ()))
        for group in sorted(groups, key=lambda group: 0 if isGrounded(group) else 1 if said.keys() & group.keys() else 2):           # first those whose volts are known
            under = 0
            if not isGrounded(group) and said.keys() & group.keys():             # a +48V that something else feeds
                named = next(net for net in group if net in said)
                group = {net: (low + said[named], high + said[named]) for net, (low, high) in climb(steps, named).items()}
            elif not isGrounded(group):             # it can stand on any of the others, also over a resistor
                under = max((level for net, level in far.items() if net not in found), default=0)
            hot = {net: "%s with up to %g V" % (title[net], most(span) + under) for net, span in group.items() if most(span) + under > MOST_VOLTS}
            calm = {net: span for net, span in group.items() if net not in hot and net not in found}
            if not under:
                self.reach.update(calm)
                far.update({net: most(span) for net, span in calm.items()})
            above, below = [net for net, (_, high) in calm.items() if high > 0], [net for net, (low, _) in calm.items() if low < 0]
            for net in above if below else ():      # and from one above ground to one below it
                for other, (low, _) in climb(steps, net).items():
                    if other in below and -low > MOST_VOLTS:
                        hot[net] = hot[other] = "%s and %s with up to %g V between them" % (title[net], title[other], -low)
            for net, name in hot.items():
                found.setdefault(net, name)
        return {**{other: name for net, name in found.items() for other in self.across.get(net, ())}, **found}          # a fuse doesn't make it less dangerous

    def says(self, part):
        """What a battery or a source says about its volts, as source() gives it. If VCC begins with PWL(0 0 10m 12), somebody switches a supply on, and it gives what it reaches"""
        own, steady = part["fields"].get("Type"), lambda level: (level, None, level and (level, level))
        if own in ("battery", "supply"):
            with contextlib.suppress(ValueError):
                return steady(float(part["fields"].get("volts") or usual({"type": own, "name": "", **{key: part["fields"][key] for key in ("size", "name") if part["fields"].get(key)}}).get("volts") or 0) or None)
        if part["kind"] == "battery":
            return steady(battery_volts(part["value"]))
        level, wave, span = source(written(part), self.by)
        if not wave and self.by == "KiCad" and part["lib"].rpartition(":")[2].upper() not in ("VDC", "V"):
            wave = part["value"] or part["lib"]
        if wave and most(span) >= 1 and re.match("pwl|pulse|exp", wave, re.I) and any(is_rail(name) and not re.match("V(?:IN|S(?!YS)|M)", name, re.I) for name in self.names.get(self.net(part["pins"][0]), ())):
            return steady(max(span, key=lambda level: (abs(level), level)))              # but Vin is also what people call a signal
        return level, wave, span

    def levels(self, parts, strong):
        """Which nets are ground, and which of them carry power with how many volts, as far as their names say it"""
        names = self.names
        self.ground = {net: True for net, some in names.items() if any(map(GROUND.fullmatch, some))}            # not a set: the same file has to give the same plan each time
        feeds = [(part, *map(self.net, ends)) for part in parts if part["kind"] in ("battery", "voltage") for ends in [self.sides(part, ("+", "1"), ("-", "2"))] if ends]
        if not self.ground:                         # then it is the lower end of what feeds the circuit
            self.ground = {minus: True for _, _, minus in feeds[:1]}
        self.above = {net: level for group in self.rises(parts, False)[1] if any(net in self.ground for net in group) for net, (level, _) in group.items()}
        weak = {minus if plus in self.ground else plus for part, plus, minus in feeds if self.says(part)[1]} | {net for net, level in self.above.items() if level < 1}              # a signal, or a few mV: no supply, also if the net is called Vin
        self.power = {net: next((v for name in some if (v := volts(name))), None) for net, some in names.items()
                      if net not in self.ground and net not in weak and not any(map(NEGATIVE.fullmatch, some)) and (net in strong or any(map(is_rail, some)))}
        self.minus = {net: next(filter(NEGATIVE.fullmatch, some)) for net, some in names.items() if net not in self.ground and any(map(NEGATIVE.fullmatch, some))}
        self.made = {self.net(pin): part["ref"] for part in parts for pin in part["pins"] if pin["type"] in ("power_out", "output")}             # who gives a voltage below ground, such as a charge pump
        self.called = {net: some[0] for net, some in names.items()}
        self.shorts = []
        for some in self.drawn.values():
            zero = [name for name in some if GROUND.fullmatch(name)]
            plus = [name for name in some if name not in zero and is_rail(name)]
            if zero and plus or len({*map(volts, plus)} - {None}) > 1:
                self.shorts.append("a short circuit in the schematic: %s are one net there" % listed(zero + plus))
        for part, plus, _ in feeds:
            for net in self.across.get(plus, (plus,)) if self.above.get(plus, 0) >= 1 else ():
                if net not in self.ground and not self.power.get(net):
                    self.power[net] = self.above[plus]
                    self.called.setdefault(net, part["ref"])

    def inlets(self, parts):
        """What comes in through the socket of a power supply, or through any connector on the way to a regulator, is power, also if its net has no name"""
        self.needs = {self.net(ends["IN"]): Part(usual({"id": "x", **row}), 0).type["takes"][0] for row, ends, _ in self.regulators.values()}         # net -> volts
        ways = [(self.net(k), [self.net(a)], 1) for part in parts if part["kind"] == "diode" for ends in [self.sides(part, ("A", "+", "2"), ("K", "C", "-", "1"))] if ends for a, k in [ends]]
        ways += [(net, nets, 0) for part in parts if part["kind"] in ("switch", "button") for nets in [[*map(self.net, part["pins"])]] for net in nets]
        for net, before, lost in ways * 2:          # also in front of a switch and a diode, which loses a little
            for other in before if net in self.needs else ():
                if other not in self.ground:
                    self.needs.setdefault(other, self.needs[net] + lost)
        for part in parts:
            nets = [self.net(pin) for pin in part["pins"] if pin["number"] != "3"]              # that is the switch in such a socket
            isSocket = SOCKET.search(" ".join((part["value"], part["lib"].rpartition(":")[2], part["fields"].get("Footprint", "").rpartition(":")[2])))
            if part["kind"] == "connector" and {*nets} & self.ground.keys():
                for net in {*nets} - self.ground.keys() - self.power.keys() - self.minus.keys():
                    if self.users[net] > 1 and (isSocket and len({*nets}) == 2 or net in self.needs):
                        self.power[net] = volts(part["value"])
                        self.called.setdefault(net, "What comes in at %s" % part["ref"])

    def is_spare(self, net, other):
        """Only one pin of a board is on this net, and inside the board it is the same pin as the one on the net other. Is nothing lost without it? A second GND at +5V, or 12 V at a second 5V pin, would be"""
        if net in self.ground or net in self.power and other in self.ground:
            return self.users[net] < 2 and net in self.ground and other in self.ground
        return self.users[net] < 2 and self.power.get(net) in (None, self.power.get(other))

    def add(self, part, row, legs, plugged=True):
        """legs: (pin of the plan, pin of the schematic) for each that is used. Several of the schematic can be one of the plan, such as all GND of a board"""
        ref = row.pop("id", None) or re.sub(r"\W+", "_", part["ref"], flags=re.A).strip("_")
        ref = (ref if ref[:1].isalpha() else "U" + ref)[:28] or "U"
        id = next(id for n in itertools.count(1) for id in [ref if n == 1 else "%s_%d" % (ref, n)] if id.lower() not in self.ids)
        self.ids.add(id.lower())
        if id != ref and re.search(r"\d$", ref) and any(row["id"].lower() == ref.lower() for row in self.rows):
            self.tell(id, "Two parts are called %s, so the second one is %s here. Look at both of them" % (ref, id))
        said = {key: text for key in ("name", "note") if self.by == "SPICE" and (text := part.get("fields", {}).get(key))}
        self.rows.append({"id": id, **row, **said})
        if plugged:
            self.plugged.append(id)
        return self.place(part, id, legs)

    def place(self, part, id, legs):
        """This part of the schematic is that one of the plan"""
        self.made[part["key"]] = id
        for own, pin in legs:
            self.at[id, own] = self.net(pin)
            self.legs[part["key"], pin["number"]] = id, own
        return True

    def other_half(self, part, there, legs):
        """The board that is there already, if somebody has drawn it as two symbols, U1A and U1B, one for each of its rows of pins: its id, or None"""
        ref, half = re.fullmatch(r"(.*\d)[A-D]", part["ref"]), len(part["pins"]) <= 0.6 * len(there.places)
        ids = [row["id"] for row in self.rows if ref and half and there.kind == "board" and row["type"] == there.row["type"] and re.fullmatch(re.escape(ref[1]) + "[A-D]", row["id"])]
        return next((id for id in ids if all(self.at.get((id, own), self.net(pin)) == self.net(pin) for own, pin in legs)), None)

    def sides(self, part, *names):
        """The pins with these names, each as what it may be called or its number: ("A", "+", "2"). None if they aren't all there, or there are more"""
        pins = {**{pin["number"]: pin for pin in part["pins"]}, **{pin["name"].upper(): pin for pin in part["pins"] if pin["name"] not in ("", "~")}}
        found = [next((pins[name] for name in some if name in pins), None) for some in names]
        return found if None not in found and len({id(pin) for pin in found}) == len(part["pins"]) == len(names) else None

    # ---- One kind after the other. Each says whether it could do it

    def is_own(self, part):
        """Has Hardwire itself put it into the schematic, or an agent as one of its types? LM358 in a netlist only is if its pins are those of the type"""
        fields = part["fields"]
        kind = fields.get("Type")
        if kind not in TYPES or not re.fullmatch(r"[A-Za-z][\w-]{0,31}", fields.get("Hardwire", "")):
            return False
        if self.by != "SPICE" or kind not in NAMESAKES:
            return True
        there, numbers = Part({"id": "x", "type": kind, "volts": 5}, 0), [pin["number"] for pin in part["pins"]]
        fits = "volts" in fields if kind == "lm317" else all(there.pin(pin["name"] or pin["number"]) for pin in part["pins"]) and (any(pin["name"] for pin in part["pins"]) or len(numbers) == len(there.roles) or numbers != [str(i + 1) for i in range(len(numbers))])
        if not fits:
            del fields["Type"], fields["Hardwire"]
        return fits

    def own(self, part):
        """A part that Hardwire itself has put into the schematic, with its id and its settings"""
        fields, kind = part["fields"], part["fields"]["Type"]
        t, row = TYPES[kind], {"id": fields["Hardwire"], "type": kind, **size_for(kind)}
        rules = wiring.SCHEMA["$defs"]["part"]["properties"]
        for key in t.get("settings", {}):
            said = part["value"] if key == "value" else fields.get(key, "")
            if said and (key != "sim" or self.folder and wiring.local_file(self.folder, said)):
                if rules[key].get("type") in ("integer", "number"):
                    with contextlib.suppress(ValueError):
                        said = (int if rules[key]["type"] == "integer" else float)(said)
                row[key] = said
        if fields.get("Name"):
            row["name"] = fields["Name"]
        if kind == "fuse" and "value" not in row:
            self.ask(part, BLOWS % "")
        if t.get("own"):
            return self.generic(part, row)
        there, legs, nets = Part(usual(row), 0), [], {}
        order = [*dict.fromkeys(split(pin)[0] for pin in there.places)]
        for i, pin in sorted(enumerate(part["pins"]), key=lambda one: self.users[self.net(one[1])] < 2):          # the used ones first
            if pin["type"] != "no_connect":
                own = there.pin(pin["name"]) if pin["name"] else there.pin(pin["number"]) or next(iter(order[int(pin["number"]) - 1 if pin["number"].isdigit() else i:]), None)
                if own is None:
                    words, some = there.unknown(pin["name"] or pin["number"])
                    raise wrong(part["ref"], words if len(some) < 3 else "%s has no pin %s. It has %s" % (kind, pin["name"] or pin["number"], listed(some, 40)))
                own = split(own)[0]
                if nets.setdefault(own, self.net(pin)) == self.net(pin):
                    legs.append((own, pin))
                elif not self.is_spare(self.net(pin), nets[own]):
                    self.ask(part, "Its pins called %s are on two nets, but inside the part they are one. Only the first is here" % own)
        return self.add(part, row, legs, self.fits(row))

    def fits(self, row):
        """Is it a part that people put into a breadboard, and not one that lies beside it?"""
        there = Part(usual({"id": "x", **row}), 0)
        return "dip" in there.type or there.kind == "small" and len(there.places) == 2 or there.kind in ("small", "light", "input", "output", "sensor") and not there.type.get("outside") and bool(there.size) and max(there.size) <= 13 and all(there.places.values())

    def is_header(self, part):
        """Has a connector its grounds and supplies just where a Raspberry Pi has them? Then it is that one, also if the schematic only calls it GPIO or J1."""
        there = next(Part({"id": "x", "type": kind}, 0) for kind, t in TYPES.items() if "numbers" in t)
        own = lambda pin: split(there.numbers.get(pin["number"], ""))[0]
        fits = [own(pin) == "GND" if net in self.ground else there.gives.get(own(pin), 0) in (self.power[net], self.power[net] or 5) for pin in part["pins"] for net in [self.net(pin)] if net in self.ground or net in self.power]
        return len(part["pins"]) == len(there.numbers) and len(fits) > 2 and all(fits)

    def known(self, part):
        """A board or module that Hardwire has in 3D, if each of its pins that the schematic uses is there"""
        few = len(part["pins"]) < 3                             # such as an LED. But if it has the name of a board, and its pins have names of pins there, it is that board
        if part["kind"] and part["kind"] != "connector" or few and not all(pin["name"] for pin in part["pins"]):
            return False
        value, name = names_of(part)
        said, model = value if name == value else "%s %s" % (value, name), model_of(part)
        if part["kind"] == "connector" and self.is_header(part) and not re.search(r"raspberry|\br?pi(?![a-z])", said, re.I):
            said = "Raspberry Pi"
        boards = sorted(boards_of(part, said), key=lambda kind: len(part["pins"]) > len(Part({"id": "x", "type": kind}, 0).places))         # an ESP32 DevKit V1 with 38 pins is a DevKitC
        fed = self.ground.keys() | self.power.keys() | self.minus.keys()        # a power supply may still come to these
        used, missing = [pin for pin in part["pins"] if (self.users[self.net(pin)] > 1 or self.net(pin) in fed) and pin["type"] != "no_connect"], []
        smd = SMD.search(part["fields"].get("Footprint", ""))
        isPlain = PLUG.fullmatch(name.replace(" ", "_")) and all(re.fullmatch(r"Pin_\d+", pin["name"]) for pin in part["pins"])           # then its name only says where it leads
        for kind in [*boards, *(kind for kind, t in TYPES.items() if not few and t["kind"] in ("display", "sensor", "output", "power", "light", "small", "module") and "called" in t and not t.get("loses") and re.search(t["called"], (model if "dip" in t else said).lower()))]:             # regulators have a method of their own
            isBoard = TYPES[kind]["kind"] == "board"                       # which of several chips it is, or which version of a board. That can also be in its footprint: NodeMCU-LoLinV3
            row = wiring.alike({"type": kind, "name": " ".join((part["value"], part["lib"], part["fields"].get("Footprint", ""))).replace("_", " ") if isBoard else model})
            isSaid = "size" in row
            row = {"type": kind, **size_for(kind, [pin["name"] for pin in used]), **({"size": row["size"], **({} if isBoard or row["size"].lower() in model.lower() else {"name": model})} if isSaid else {})}
            there, legs, nets = Part(usual({"id": part["ref"], **row}), 0), [], {}
            chip = "dip" in there.type
            if kind == "lm358" and self.by == "SPICE" and len(part["pins"]) == len(MODEL) and not any(pin["name"] for pin in part["pins"]):
                for pin, own in zip(part["pins"], MODEL):
                    pin["name"] = own
                self.ask(part, "Its five nodes are taken in the order that the models of its makers have: IN+, IN-, V+, V- and OUT. Check that")
            named = chip and self.by != "KiCad" and all(pin["name"] and there.pin(pin["name"]) for pin in part["pins"])         # then a netlist can leave out what nothing uses. KiCad only has the units that somebody has drawn
            if chip and len(part["pins"]) != len(there.roles) and (len(part["pins"]) > len(there.roles) or not named and self.by != "KiCad") or isPlain and not (there.numbers and len(part["pins"]) in (26, 40)):
                continue
            for pin in used:
                names = [found for word in called(pin["name"].removesuffix("_" + pin["number"])) if (found := there.pin(word))]           # some symbols end a name that occurs several times like that
                if chip and pin["name"] in ("+", "-"):           # two inputs of an op-amp, and not its supply
                    names = [own for own in there.roles if own[-1] == pin["name"]]
                if not names and len(part["pins"]) in (26, 40) and pin["number"] in there.numbers:         # a plain connector says no more. The first models had only 26 pins, and these are the same
                    names = [split(there.numbers[pin["number"]])[0]]
                own = there.pin(pin["name"]) if named else there.pin(pin["number"]) if chip else next((found for found in names if nets.get(found, self.net(pin)) == self.net(pin)), None)
                if own is None and names and self.is_spare(self.net(pin), nets.get(names[0])):
                    continue                                    # another 5V or GND of the board, and it leads nowhere
                if own is None and there.numbers and pin["name"].isdigit():
                    words = there.unknown(pin["name"])[0]
                    if self.by == "SPICE":
                        raise wrong(part["ref"], words)
                    self.tell(part["ref"], "%s. Until then it is here as its symbol shows it" % words)
                    return self.generic(part, isTold=True)
                if own is None or chip and names and own not in names:
                    said, twins = plain(pin["name"]) or pin["number"], [plain(other["name"]) for found, other in legs if found in names]
                    if there.kind == "board":
                        missing.append((there.type["name"], "%s, which is one pin there, leads to different nets here" % " or ".join(dict.fromkeys([twins[0], said])) if twins else "without the pin " + said))
                    break
                nets[own] = self.net(pin)
                legs.append((own, pin))
            else:
                if chip and smd:
                    self.tell(part["ref"], "%s is drawn as %s. Take it in its DIP case, which has the same legs and goes into a breadboard" % (self.title(part), smd.string.rpartition(":")[2]))
                elif self.by == "KiCad" and not chip and there.kind not in ("board", "breadboard") and len(part["pins"]) != len(there.roles):
                    self.tell(part["ref"], "Taken as the module %s. Check that yours has the same pins" % there.type["name"])
                if there.numbers and not re.search(r"pi[ -]?(?:\d(?!\d)|zero)", said, re.I):
                    self.tell(part["ref"], "Taken as a %s. The header of all others is the same. Only the 3D view and a printed case need the right one" % there.type["name"])
                if (sizes := wiring.sizes_with_pins(kind)) and not isSaid:
                    self.tell(part["ref"], "Taken as a %s with size %s%s" % (there.type["name"], row["size"], ", which has all of its pins" if len({*sizes.values()}) > 1 else
                              ". It is also made as %s, with its pins in other places. Look which one you have" % listed([size for size in sizes if size != row["size"]])))
                elif isBoard and not isSaid:
                    self.guessed.append(part)
                if id := self.other_half(part, there, legs):
                    self.tell(part["ref"], "It is the other half of %s in the schematic, so both are one %s here" % (id, there.type["name"]))
                    return self.place(part, id, legs)
                return self.add(part, row, legs, self.fits(row))
        if missing:
            self.tell(part["ref"], "%s is in Hardwire, but %s. So it is here as its symbol shows it" % missing[0])
            return self.generic(part, isTold=True)              # and not as the power supply that a connector with two such pins can be
        return False

    def regulator(self, part):
        """One in the case that goes into a breadboard"""
        row, ends, isSure = self.regulators.get(part["key"]) or (None, None, None)
        if row and not isSure:
            self.ask(part, "Its two resistors don't say how many volts it gives. Taken as %g V. Correct it before you build this" % row["volts"])
        return bool(row) and self.add(part, row, ends.items(), self.fits(row))

    def regulated(self, part, parts):
        """Is it one of these regulators? -> (its row, {its pin: that of the symbol}, does the schematic say how many volts it gives), or None"""
        found = REGULATORS.search(model_of(part))
        if not found or len(part["pins"]) != 3 or CASES.search("%s %s" % (names_of(part)[1], part["fields"].get("Footprint", "").rpartition(":")[2])):
            return None
        there = Part({"id": part["ref"], "type": "lm317" if found["free"] else "regulator", "volts": 5}, 0)
        ends = {own: pin for pin in part["pins"] for own in [next(filter(None, map(there.pin, called(pin["name"]))), None)]}
        if ends.keys() != there.roles.keys():
            return None
        if not found["free"]:
            level = float(found["usual"] or "%s.%s" % (found["low"][0], found["low"][-1]))
            size = next((size for size, volts in there.type["settings"]["volts"]["default"].items() if volts == level and size.startswith("LD") == bool(found["low"])), None)
            return {"type": "regulator", **({"size": size} if size else {"size": "GND OUT IN" if found["low"] else "IN GND OUT", "name": found[0]}), "volts": level}, ends, True
        out, adjust = self.net(ends["OUT"]), self.net(ends["ADJ"])
        ohms = lambda fits: [amount(one["value"], self.by) or 0 for one in parts if one["kind"] in ("resistor", "potentiometer") for nets in [{self.net(pin) for pin in one["pins"]}] if adjust in nets and fits(nets)]
        up, down = ohms(lambda nets: out in nets), ohms(lambda nets: nets & self.ground.keys())
        level = 1.25 * (1 + 1 / sum(1 / ohm for ohm in down) * sum(1 / ohm for ohm in up)) if up and down and all(up + down) else self.power.get(out)
        isSure = bool(level) and 1.25 <= level <= 37
        return {"type": "lm317", "volts": round(level, 2) if isSure else 5}, ends, isSure

    def relay(self, part):
        """One without a board"""
        legs, said = part.get("bare") or relay_legs(part), " ".join(names_of(part))
        if not legs or re.search(r"\d ?V ?AC", said, re.I):
            return False
        ends = {legs[pin["number"]]: pin for pin in part["pins"]}
        level = volts(said) or next((float(n) for n in re.findall(r"DC ?(\d+)", said, re.I)), None)
        if not level:
            level = next(filter(None, (self.power.get(self.net(ends[end])) for end in ("COIL1", "COIL2"))), None)
            self.ask(part, "Nothing says for how many volts its coil is. Taken as %g V%s. Look it up" % (level or 5, ", which is what it gets" if level else ""))
        return self.add(part, {"type": "bare-relay", "volts": level or 5}, ends.items(), False)

    def resistor(self, part):
        ends = self.sides(part, ("1",), ("2",)) or len(part["pins"]) == 2 and part["pins"]
        if not ends:
            return False
        ohm, said = amount(part["value"], self.by), part["value"]
        if ohm is not None and self.by != "KiCad" and re.match(r"\s*[\d.]+ ?m(?!eg)", said, re.I):
            ohm *= 1e9
            self.tell(part["ref"], "%s is %g thousandths of an ohm in LTspice and SPICE, where a million is Meg. Taken as %s ohms. Check it" % (said, ohm / 1e6, spell(ohm, OHMS)))
        if ohm is None:
            self.ask(part, "Its value can't be read: %s. The plan says 220 ohms until somebody corrects it" % (said or "there is none"))
        name = part["lib"].rpartition(":")[2]
        return self.add(part, {"type": "resistor", "value": spell(ohm or 220, OHMS), **({"name": ("%s %s" % (name.replace("_", " "), said))[:120]} if re.match("therm|ntc|ptc", name, re.I) else {})}, zip("12", ends))

    def capacitor(self, part):
        ends = self.sides(part, ("+", "1"), ("-", "2"))
        if not ends:
            return False
        said, farad = part["value"], amount(part["value"], self.by)
        code, bare = re.fullmatch(r"\s*(\d\d)(\d)[JKMZ]?\s*", said), re.fullmatch(r"\s*[\d.,]+\s*(?:/.*)?", said)
        if code:
            farad = int(code[1]) * 10 ** int(code[2]) * 1e-12
            self.tell(part["ref"], "%s without a unit is taken as the code that is printed on it: %s" % (said, spell(farad, FARADS)))
        elif bare and farad:
            farad *= 1e-6
            self.tell(part["ref"], "%s has no unit. Taken as %s" % (said, spell(farad, FARADS)))
        elif not farad or not 1e-12 <= farad <= 1:
            farad = None
            self.ask(part, "Its value can't be read: %s. Look it up before you put one in" % (said or "there is none"))
        marked = re.search(r"polar|^cp", part["lib"].rpartition(":")[2], re.I) or any(pin["name"] == "+" for pin in part["pins"])
        value = {"value": spell(farad, FARADS)} if farad else {}
        if marked:
            return self.add(part, {"type": "capacitor", **value}, zip("+-", ends))
        if (farad or 0) >= 9.9e-6:
            message = "Its symbol has no plus, so it is here as a ceramic one, which works either way round. With %s yours may be an electrolytic one. Then the side with the stripe goes to %s" % (
                value["value"], "ground" if {*map(self.net, ends)} & self.ground.keys() else "the lower voltage")
            if self.by == "KiCad":                  # which has another symbol for those with a plus, so nothing is assumed here
                self.tell(part["ref"], message)
            else:
                self.ask(part, message)
        return self.add(part, {"type": "capacitor-ceramic", **value}, zip("12", ends))

    def led(self, part):
        said = "%s %s" % (part["value"], part["lib"])
        color = next((c for c in TYPES["led"]["settings"]["color"] for word in (c, *{"yellow": ["amber"]}.get(c, ())) if re.search(r"(?<![a-z])%s(?![a-z])" % word, said, re.I)), None)
        ends = self.sides(part, ("A", "+", "2"), ("K", "C", "-", "1"))
        if ends:
            return self.add(part, {"type": "led", **({"color": color} if color else {})}, zip("AC", ends))
        some = {re.sub(r"(?<=.)[AK]$", "", pin["name"].upper()): pin for pin in part["pins"]}
        common = next((key for key in ("K", "C", "COM", "A") if key in some), None)
        if len(part["pins"]) != 4 or set(some) != {"R", "G", "B", common}:
            return False
        return self.add(part, {"type": "rgb-led", "common": "anode" if common == "A" else "cathode"}, [("COM", some[common]), *((c, some[c]) for c in "RGB")])

    def diode(self, part):
        if re.search(r"\bled\b", ("%s %s" % (part["value"], part["lib"])).replace("_", " "), re.I):
            return self.led(part)
        ends, name, said = self.sides(part, ("A", "+", "2"), ("K", "C", "-", "1")), self.title(part), "%s %s" % (part["value"], part["lib"])
        if not ends or TVS.search(said):            # the latter keeps the legs of its symbol
            return False
        if holds := zener(said):
            return self.add(part, {"type": "zener", "volts": holds, **({"name": name} if re.match(r"BZ|1N|MM|Z[A-DF-Z]", name, re.I) else {})}, zip("AK", ends))
        if re.search("zener", said, re.I):
            self.ask(part, "%s is drawn as a zener diode, but nothing says for how many volts. So it is a plain diode here, which holds none. Look it up, and make it the type zener with its volts" % name)
            self.differs[part["key"]] = "diode", part["ref"]
        row = {"type": "diode", "name": name}
        if "size" not in wiring.alike(row) and not re.search(r"scho|diodesch|\b(?:MBR|BAT\d|B58\d|S[BKS]\d|PMEG|PDS\d)", said, re.I):         # a plain symbol mostly means a silicon diode
            row = {"type": "diode", "size": "1N4007", **({"name": name} if re.search(r"\d", name) else {})}
        return self.add(part, row, zip("AK", ends))

    def fuse(self, part):
        """It stays a part, because a wire in its place protects nothing"""
        said, m = part["value"].strip(), AMPS.search(part["value"])
        amps = m and float(m[1].replace(",", ".")) * (1e-3 if m[2] else 1)
        if not amps:
            self.ask(part, BLOWS % (": " + said if re.search(r"\d", said) else ""))
        size = "polyfuse" if re.search(r"poly|ptc|resett|hold|trip|rxef|mf-\w", "%s %s" % (said, part["lib"]), re.I) else "glass"
        return self.add(part, {"type": "fuse", "size": size, "value": spell(amps or 0.5, ((1, "A"), (1e-3, "mA"))), **({"name": said[:120]} if re.search(r"\d", said) and not AMPS.fullmatch(said) else {})}, zip("12", part["pins"]))

    def transistor(self, part):
        """The letters of its legs are in their order from left to right, seen from the flat side. That is how they are numbered, too"""
        pins = {pin["name"].upper(): pin for pin in part["pins"]}
        if set(pins) == set("CE") and re.search("photo|tept|bpw", "%s %s" % (part["lib"], part["value"]), re.I):
            return self.add(part, {"type": "phototransistor"}, pins.items())
        if self.by != "KiCad" and set("GDS") <= set(pins) <= set("GDSB"):          # there they stand in another order than its legs
            order = next((order for order, print_ in (("SGD", r"2n700\d"), ("DGS", "bs(?:170|250)")) if re.match(print_, part["value"].strip(), re.I)), "GDS")
            for i, letter in enumerate(order + "B" * ("B" in pins)):
                pins[letter]["number"] = str(i + 1)
        if set(pins) == set("GDSB"):
            if self.net(pins["B"]) != self.net(pins["S"]):
                self.ask(part, "Its body B is on %s, not at its source S. In one with three legs the two are joined inside, so here it has a fourth leg. Correct the schematic if that is a mistake. Else take one whose body has a leg of its own, such as in a CD4007"
                          % self.called.get(self.net(pins["B"]), "a net of its own"))
                return self.generic(part, {"type": "module", "name": self.title(part)}, isTold=True)
            part["pins"].remove(pins["B"])
        said, pins = " ".join((part["lib"], part["value"], part["about"])), {pin["name"].upper(): pin for pin in part["pins"]}
        way = next((way for way, words in (("NPN", "npn"), ("PNP", "pnp"), ("N", r"nmos|n-?(?:channel|mos)|nch"), ("P", r"pmos|p-?(?:channel|mos)|pch")) if re.search(r"(?<![a-z])(?:%s)" % words, said, re.I)), None)
        legs = "".join(pin["name"].upper() for pin in sorted(part["pins"], key=lambda pin: pin["number"])) if all(pin["number"].isdigit() for pin in part["pins"]) else None
        name = self.title(part)
        if way is None and PCH.match(part["value"].strip()):
            way = "P"
        if set(pins) == set("EBC"):
            sizes = TYPES["transistor"]["settings"]["size"]
            size = next((size for size in sizes if re.match(size + r"(?!\d)", part["value"].strip(), re.I) or re.search(r":%s(?!\d)" % size, part["lib"], re.I)), None)
            known = size or next((size for size, print_ in LEGS if re.match(r"(?:%s)(?!\d)" % print_, part["value"].strip(), re.I)), None)
            if size is None:
                size = known or "%s %s" % (way or "NPN", legs or "EBC")
                if size not in sizes:
                    return False
            order, is_ = "".join(Part({"id": "x", "type": "transistor", "size": size}, 0).places), "NPN" if TYPES["transistor"]["higher"][size][0] == "C" else "PNP"
            if way not in (None, is_):
                self.ask(part, "%s is %s, but the schematic shows %s. Here it is %s. Check which one belongs there" % (name, is_, way, is_))
            if legs not in (None, order) or not known:
                self.ask(part, "%s: check its legs in the datasheet. Here they are %s from left to right, seen from its flat side%s%s" % (
                    name, " ".join(order), ", and in the schematic %s" % " ".join(legs) if legs not in (None, order) else "", "" if way or known else ". Nothing says that it is NPN, so check that, too"))
            return self.add(part, {"type": "transistor", "size": size, **({"name": name} if " " in size else {})}, pins.items())
        if set(pins) == set("GDS") and way in ("N", None) and legs in (None, "GDS") and not re.search(r"2n7000|bs170|bss|TO-92|SOT", said + part["fields"].get("Footprint", ""), re.I):
            size = next((size for size in TYPES["mosfet"]["settings"]["size"] if size.lower() in said.lower()), "N GDS")
            if " " in size:
                self.ask(part, "%s: check its legs in the datasheet. Here they are G D S from left to right, as with nearly all N-channel ones in a TO-220 case" % name)
            return self.add(part, {"type": "mosfet", "size": size, **({"name": name} if " " in size else {})}, pins.items())
        return False

    def button(self, part):
        """Its two sides. With four legs, two of them are one side"""
        pins = part["pins"]
        nets = [*dict.fromkeys(self.net(pin) for pin in pins if self.users[self.net(pin)] > 1)] if len(pins) == 4 else []
        legs = [("12"[nets.index(self.net(pin))], pin) for pin in pins if self.net(pin) in nets] if len(nets) == 2 else zip("12", pins) if len(pins) == 2 else None
        return legs is not None and self.add(part, {"type": "button"}, legs)

    def switch(self, part):
        pins = part["pins"]
        if self.by == "LTspice" or len(pins) not in (2, 3):
            return False
        if len(pins) == 2:
            return self.add(part, {"type": "switch", "name": self.title(part)}, zip(("COM", "1"), pins))
        sides = collections.Counter(pin["spot"][0] for pin in pins)         # the one that is alone on its side is joined to one of the other two
        common = [pin for pin in pins if sides[pin["spot"][0]] == 1]
        if len(common) != 1 or len(sides) != 2:
            return False
        others = [pin for pin in pins if pin is not common[0]]
        return self.add(part, {"type": "switch", "name": self.title(part)}, zip(("COM", "1", "2"), common + others))

    def potentiometer(self, part):
        """A knob or a trimmer, wherever it stands. Its leg 1 is GND in the plan and leg 3 VCC, and the other way round if only leg 3 is at ground"""
        ends = self.sides(part, ("1",), ("2",), ("3",))
        if not ends:
            return False
        low, wiper, high = reversed(ends) if self.net(ends[2]) in self.ground and self.net(ends[0]) not in self.ground else ends
        ohm, said = amount(part["value"], self.by), "%s %s" % (part["lib"].rpartition(":")[2], part["fields"].get("Footprint", "").rpartition(":")[2])
        row = {"type": "trimmer", "size": "3296W" if re.search("32(?:66|9[69])", said) else "3362P"} if TRIMMER.search(said) else {"type": "potentiometer"}
        return self.add(part, {**row, **({"value": spell(ohm, OHMS)} if ohm else {})}, [("GND", low), ("OUT", wiper), ("VCC", high)], self.fits(row))

    def source(self, part, kind, level, name=None):
        """A battery or a power supply, if it stands on ground or on another one, or hangs below them. Else nobody knows how high it is"""
        ends = self.sides(part, ("+", "1"), ("-", "2"))
        nets = {*map(self.net, ends or ())}
        return len(nets - self.ground.keys()) > 0 and bool(nets & self.ground.keys() or nets <= self.above.keys()) and self.add(part, {"type": kind, "volts": level, **(name or {})}, zip("+-", ends), False)

    def battery(self, part):
        said = "%s %s" % (part["value"], " ".join(self.called.get(self.net(pin), "") for pin in part["pins"][:1]))
        level = battery_volts(part["value"]) or volts(said)
        if not level or not 1 <= level <= MOST_VOLTS:
            level = 3.7
            self.ask(part, "It doesn't say how many volts it has. Taken as 3.7 V. Correct it before you build this")
        size = "9V" if level == 9 else "18650" if "18650" in said else "LiPo" if re.search(r"li-?po|li-?ion", said, re.I) else "pack"
        return self.source(part, "battery", level, {"size": size})

    def voltage(self, part):
        """A source that a simulation draws: a power supply, a signal, or nothing at all"""
        said, ends = part["value"], self.sides(part, ("+", "1"), ("-", "2"))
        if not ends:
            return False
        level, wave, span = self.says(part)
        if wave:
            grounded, high = self.net(ends[1]) in self.ground, most(self.reach.get(self.net(ends[0]), span) if span else None)
            words = "It is a signal: %s. %sHere it is two contacts, for a pin of your board or a signal generator"
            if span:
                self.tell(part["ref"], words % (wave, "It stands on another source, so it reaches %g V. " % high if high > most(span) else ""))
            else:
                self.ask(part, words % (wave, "Nothing says how many volts it reaches, and with more than %d V it can kill you. " % MOST_VOLTS))
            return self.add(part, {"type": "module", "name": ("Signal %s" % wave)[:120], "pins": ["OUT out" if high >= 0.8 else "OUT contact", "GND ground" if grounded else "REF contact"], **({"logic": min(high, 24)} if high >= 0.8 else {})},
                            zip(("OUT", "GND" if grounded else "REF"), ends), False)
        if begins := source(written(part), self.by)[1]:
            self.tell(part["ref"], "The simulation switches it on: %s. Here it is a supply of %g V" % (begins, level))
        if level is None:
            self.ask(part, "It doesn't say how many volts it gives%s. Taken as 5 V. Correct it before you build this" % (": " + said if said else ""))
            level = 5
        if level < 0:
            ends.reverse()
            level = -level
        if level >= 1 and self.source({**part, "pins": [{**pin, "name": sign} for pin, sign in zip(ends, "+-")]}, "supply", level):
            return True
        self.tell(part["ref"], "A source of %g V %s. Hardwire can show it, but not check it" % (level, "that doesn't stand on ground" if level >= 1 else "is very low"))
        return self.add(part, {"type": "module", "name": "Supply %g V" % level, "pins": ["+ contact", "- contact"]}, zip("+-", ends), False)

    def buzzer(self, part):
        ends = self.sides(part, ("+", "1"), ("-", "2"))
        return bool(ends) and self.net(ends[1]) in self.ground and self.add(part, {"type": "buzzer"}, zip("+-", ends), self.fits({"type": "buzzer"}))

    def motor(self, part):
        ends = self.sides(part, ("+", "1"), ("-", "2"))
        return bool(ends) and self.add(part, {"type": "dc-motor"}, zip("+-", ends), False)

    def connector(self, part):
        """A socket with nothing but power is where the power comes from"""
        nets = {self.net(pin) for pin in part["pins"] if self.users[self.net(pin)] > 1}
        plus, minus = nets & self.power.keys(), nets & self.ground.keys()
        others = {self.net(pin) for pin in part["pins"]} - nets
        if len(nets) != 2 or not plus or not minus or plus & self.fed or others & self.names.keys():          # one after a regulator is where power goes out, and with signals or other voltages it is a bus
            return False
        self.fed |= self.beyond(plus)
        if not PLUG.fullmatch(part["lib"].rpartition(":")[2].rpartition("\\")[2]) and not SOCKET.search(part["lib"]):
            self.ask(part, "Nothing but power and ground goes to it, so it is here as the power supply of the circuit. Correct that if it is something that needs power")
        level = self.power[min(plus)] if len(plus) == 1 and len(minus) == 1 else None
        if level is None or not 1 <= level <= MOST_VOLTS:
            level = self.usual(plus)
            self.ask(part, "Power comes in here, but the schematic doesn't say how many volts. Taken as %g V. Correct it before you build this" % level)
        return self.add(part, {"type": "supply", "name": self.title(part), "volts": level}, [("+" if self.net(pin) in plus else "-", pin) for pin in part["pins"] if self.net(pin) in nets], False)

    def generic(self, part, row=None, isTold=False):
        """Any other part, with the legs that its symbol has. isTold: there is a note already that says why"""
        pins = sorted(part["pins"], key=lambda pin: [(0, int(w), "") if w.isdigit() else (1, 0, w) for w in re.findall(r"\d+|\D+", pin["number"])])
        if not pins:
            self.ask(part, "%s has no pins that Hardwire can find, so it is left out%s" % (self.title(part), ". Put its symbol, %s.asy, beside the schematic and import it again" % part["symbol"] if self.by == "LTspice" else ". The file doesn't have its symbol in itself, %s" % part["lib"] if not part["pins"] else ""))
            return True
        most = wiring.SCHEMA["$defs"]["part"]["properties"]["pins"]["maxItems"]
        if len(pins) > most:
            self.ask(part, "%s has %d pins, and Hardwire shows %d at most, so it is left out. Use a development board with this chip" % (self.title(part), len(pins), most))
            return True
        numbers, several = [int(pin["number"]) for pin in pins if pin["number"].isdigit()], len(part["units"]) > 1
        spare, first = set(), {}
        for pin in sorted(pins, key=lambda pin: self.users[self.net(pin)] < 2) if self.by == "SPICE" else ():
            if (same := first.setdefault(pin["name"].upper() or pin["number"], pin)) is not pin and self.is_spare(self.net(pin), self.net(same)):
                spare.add(pin["number"])            # a netlist names each leg, also the other GND of a board, which nothing uses. Inside it is the same pin
        pins = [{**first[pin["name"].upper()], "number": pin["number"]} if pin["number"] in spare else pin for pin in pins]
        names, seen = {}, collections.defaultdict(set)
        for pin in pins:
            name = plain(pin["name"])
            if several and pin["unit"] and pin["type"] != "power_in":
                name = "%d%s" % (pin["unit"], {"+": "IN+", "-": "IN-", "": "OUT" if pin["type"] == "output" else "IN" + pin["number"]}.get(name, name))
            name = {"+": "IN+", "-": "IN-"}.get(name, name) if len(pins) > 2 and pin["type"] == "input" else name or ("OUT" if pin["type"] == "output" and len(pins) > 2 else pin["number"])
            names[pin["number"]] = name = name if re.match(r"[\w+-]", name, re.A) else pin["number"]
            role = self.role(part, pin, name)
            seen[name].add((role != "none" and self.net(pin), role))
        outputs = {name for name, some in seen.items() if len({net for net, _ in some}) == 1 and {role for _, role in some} == {"supply", "contact"}}             # one pin with several legs: a symbol calls the first power_out and the others passive
        lines, nets = {}, {}
        for pin in pins:
            name = names[pin["number"]]
            if len(seen[name]) > 1 and name not in outputs:             # pins with the same name would be one pin
                name = "%s_%s" % (name[:15 - len(pin["number"])], pin["number"])
            lines[pin["number"]] = "%s %s" % (name, "supply" if name in outputs else self.role(part, pin, name))
            nets[pin["number"]] = name, pin
        given = {nets[pin["number"]][0]: level for pin in pins if self.role(part, pin, nets[pin["number"]][0]) == "supply" for level in [self.gives(part, pin)]}
        print_ = part["fields"].get("Footprint", "")
        wide, title = re.search(r"DIP-?\d+.*?W(\d+(?:\.\d+)?)mm", print_, re.I), self.title(part)
        row = row or {"type": "chip", "name": title}
        row.update(name=title, **({"gives": given} if given else {}))
        if takes := not given and re.search(r"(?<![\d.])(\d(?:\.\d+)?)\s?V?\s?(?:-|to|\.\.)\s?(\d(?:\.\d+)?)\s?V\b", part["about"]):
            row["takes"] = [float(takes[1]), float(takes[2])]
        if guessed := any(pin["type"] == "guessed" for pin in pins):
            self.differs[part["key"]] = "ideal" if self.by == "LTspice" and part["symbol"].lower() in IDEAL else "guess", part["ref"]
        whole = self.by != "SPICE" or not numbers or max(numbers) <= len(pins)                  # else there are legs that the netlist leaves out
        single = row["type"] == "module" or whole and len(pins) <= 3 or part["kind"] == "connector" and not re.search(r"0[2-9]x", part["lib"])
        if self.by == "SPICE":                       # no chip has an odd number of legs, and one with power has at least six. So it is a module, with one row of pins
            single = single or whole and "Type" not in part["fields"] and (len(pins) % 2 == 1 or len(pins) < 6 and all(any(map(words.fullmatch, names.values())) for words in (GROUND, POWER)))
            for key in ("logic", "max", "ma", "takes"):
                said = part["fields"].get(key)
                m = said and re.fullmatch(r"(\d+(?:\.\d+)?) ?(m?[AV])?(?: ?(?:-|to|\.\.) ?(\d+(?:\.\d+)?) ?V?)?", re.sub(r"(?i)(\d)V(\d)", r"\1.\2", said).strip(), re.I)
                if m:
                    low = float(m[1])
                    row[key] = low * 1e3 if key == "ma" and m[2] in ("A", "a") else low if key != "takes" else sorted((low, float(m[3]))) if m[3] else [round(low * 0.9, 2), round(low * 1.1, 2)]
                elif said:
                    self.tell(part["ref"], "%s=%s can't be read, so the check doesn't know it. Write it like %s" % (key, said, {"takes": "takes=3-5.5", "ma": "ma=20"}.get(key, key + "=3.3")))
        if single or not numbers or len(numbers) < len(pins) or min(numbers) < 1 or max(numbers) > 64:           # one row, in the order of its numbers
            order = [*lines]
            row["type"] = "module" if row["type"] == "chip" else row["type"]
        else:                                       # two rows, counted around
            order = [str(n) for n in range(1, max(numbers) + max(numbers) % 2 + 1)]
        empty = "- none" if any(line.startswith("NC ") and line != "NC none" for line in lines.values()) else "NC none"        # NC is also a contact of a relay
        row["pins"] = [lines.get(number, empty) for number in order]
        if row["type"] == "module" and "mm" not in row and len(order) <= 12 and "Type" not in part["fields"]:
            row["mm"] = [round(max(len(order) * PITCH + 0.5, 5), 2), 4.6 if len(order) == 3 else 3.4, 10]
        elif wide and row["type"] == "chip":
            row["mm"] = [round(float(wide[1]) + PITCH, 2), round(len(order) / 2 * PITCH, 2), 4]
        names, total, turn = [line.split()[0] for line in row["pins"]], collections.Counter(line.split()[0] for line in row["pins"]), collections.Counter()
        legs = []
        for number, name in zip(order, names):      # as wiring.places() calls them
            turn[name] += 1
            if number in nets and number not in spare and self.role(part, nets[number][1], name) != "none":
                legs.append(("%s.%d" % (name, turn[name]) if total[name] > 1 else name, nets[number][1]))
        with contextlib.suppress(ValueError, TypeError, LookupError, AttributeError):           # Hardwire wrote this field itself, unless somebody has changed the pins since
            was = json.loads(part["fields"].get("Part", ""))
            if isinstance(was, dict) and isinstance(was.get("pins"), list) and [line.split()[0] for line in was["pins"]] == names:
                row.update({key: was[key] for key in was.keys() & wiring.OWN})
        plugged = row["type"] == "chip" and len(order) <= 40 or row["type"] == "module" and "mm" in row
        isNew = "Type" not in part["fields"] or self.by == "SPICE"
        if isNew and not isTold:
            self.doubts(part, row, guessed, print_, plugged)
        self.add(part, row, legs, plugged and not (part["kind"] == "connector" and row["type"] == "chip"))
        self.strange += [self.rows[-1]["id"]] * isNew
        return True

    def doubts(self, part, row, guessed, print_, plugged):
        """What the symbol alone doesn't tell about a part that Hardwire doesn't know"""
        title, kind = self.title(part), part["lib"].rpartition(":")[2].rpartition("\\")[2]
        if self.by == "LTspice" and part["symbol"].lower() in IDEAL:
            self.ask(part, "%s exists only in a simulation. Say what it stands for, such as a transistor, a button or a pin of your board" % kind)
        elif guessed:
            self.ask(part, "Unknown symbol %s. Its pins are where wires end, so they are called P1, P2 and so on. Look them up in the schematic and name them" % kind)
        elif self.by == "SPICE":
            self.tell(part["ref"], "%s isn't a part that Hardwire knows. Its pins are here in this order: %s. Compare that with yours" % (title, listed([line.split()[0] for line in row["pins"]], 12)))
        elif self.by == "LTspice" and part["symbol"].lower() in DRAWN:
            return                                  # its legs are known
        elif re.search(r"amplifier_operational", part["lib"], re.I) and self.by == "LTspice":
            self.ask(part, "%s has the legs that most single op-amps have in DIP-8. LTspice doesn't know them, so check the datasheet" % title)
        elif SMD.search(print_):
            self.ask(part, "%s is drawn as %s, which doesn't go into a breadboard. Use its DIP version or an adapter, and check the order of its legs" % (title, print_.rpartition(":")[2]))
        elif not plugged:
            self.ask(part, "%s has too many legs for a breadboard, so it lies beside it. Use a development board or an adapter" % title)
        elif not re.search(r"DIP|TO-?\d+|PinHeader|PinSocket|THT", print_, re.I) and part["kind"] != "connector":
            self.tell(part["ref"], "%s isn't a part that Hardwire knows. It has the legs of its symbol, %s. Check them in the datasheet" % (title, kind))

    def gives(self, part, pin):
        """How many volts a pin gives: what its net is called, or what the name of a regulator says"""
        said = self.title(part)
        fixed = re.search(r"(?<!\d)78[LMST]?[A-Z]{0,2}(\d\d)|[-_](\d)[.V](\d)|[-_ ](33|50|18|25)(?!\d)", said, re.I)
        known = fixed and (3.3 if fixed[1] == "33" else float(fixed[1]) if fixed[1] else float("%s.%s" % (fixed[2], fixed[3])) if fixed[2] else int(fixed[4]) / 10)
        level = self.power.get(self.net(pin)) or known or POWER.fullmatch(pin["name"]) and volts(pin["name"])
        if not level and part["key"] in self.makers and self.net(pin) in self.power:
            level = self.power[self.net(pin)] = self.usual([self.net(pin)])
            self.ask(part, "It gives %s its power, but nothing says how many volts. Taken as %g V. Correct it before you build this" % (self.called[self.net(pin)], level))
        return level if level and 0.5 <= level <= MOST_VOLTS else None

    def role(self, part, pin, name):
        net, kind = self.net(pin), pin["type"]
        if kind == "no_connect" or pin["crossed"] and self.users[net] < 2 and kind not in ("power_in",):
            return "none"
        if kind == "power_in":
            return "ground" if net in self.ground else "power" if net in self.power else "contact" if self.users[net] > 1 else "ground" if GROUND.fullmatch(name) else "power" if POWER.fullmatch(name) else "contact"
        if kind == "power_out":
            return "supply" if self.gives(part, pin) else "contact"
        if name.upper() in ("SDA", "SCL") and self.users[net] > 1:
            return "i2c-" + name.lower()
        return ROLES.get(kind, "contact")

    def usual(self, nets):
        """How many volts such a net mostly has if nothing says it: enough for the regulators on it, one cell of a LiPo at VBAT, else 5"""
        need = max((self.needs.get(net, 0) for net in self.beyond(nets)), default=0)
        if need:
            return next((v for v in (5, 9, 12, 15, 18, 24) if v >= need), 30)
        return 3.7 if any(re.search(r"BATT?(?:ERY)?(?![a-z]{2})|LIPO|LI-?ION", name, re.I) for net in nets for name in self.names.get(net, ())) else 5

    def supplies(self):
        """Power that the schematic only names, such as +5V, has to come from somewhere"""
        roles, total = {row["id"]: Part(usual(row), 0).roles for row in self.rows}, collections.Counter(self.at.values())
        gives, pins, ways = [(id, net) for (id, pin), net in self.at.items() if roles[id].get(split(pin)[0]) == "supply"], collections.defaultdict(dict), collections.defaultdict(list)
        for (id, pin), net in self.at.items():
            pins[id][split(pin)[0]] = net
        lowest = {net for id, own in pins.items() for pin, net in own.items() if roles[id].get(pin) == "ground" or NEGATIVE.fullmatch(pin) or re.match("VSS", pin, re.I)}
        for row in self.rows:                       # where power goes on to: over a closed contact, and over a diode from A to K
            for a, b in [*TYPES[row["type"]].get("closes", ()), ("A", "K")] if row["type"] in ("switch", "button", "fuse", "diode") else ():
                if a in pins[row["id"]] and b in pins[row["id"]]:
                    a, b = pins[row["id"]][a], pins[row["id"]][b]
                    ways[a].append((b, row["id"]))
                    ways[b] += [(a, row["id"])] * (row["type"] != "diode")

        def reached(nets, diodes=False):
            """These nets, and those that get their power from there. diodes: also over these. Beside a regulator one often leads back from its output to its input"""
            found, seen = [(net, None) for net in nets], {*nets}
            for net, by in found:                   # it grows on the way. Nothing passes a switch from one of its throws to the other
                for other, id in ways[net]:
                    if id != by and other not in seen and (diodes or "K" not in pins[id]):
                        seen.add(other)
                        found.append((other, id))
            return seen
        first = {row["id"] for row in self.rows if row["type"] in ("battery", "supply") or TYPES[row["type"]]["kind"] == "board"} | {self.made.get(key) for key in self.plugs}
        fed = reached([net for id, net in gives if id in first], True) | reached([net for _, net in gives])
        grounds = sorted((net for net in self.ground if total[net]), key=lambda net: -total[net])
        rails = {net: reached([net], True) for net in self.power if total[net] and net not in fed}         # and what gets its power from there
        for net in rails if grounds else ():
            if net in fed:
                continue
            net = min((other for other, some in rails.items() if net in some and other not in fed), key=lambda net: (sum(net in some for some in rails.values()), bool(FUSED.fullmatch(next(iter(self.drawn.get(net, ())), ""))), total[net]))        # the first one on the way
            fed |= rails[net]
            level, name = self.power[net], self.called[net]
            if level is None or not 1 <= level <= MOST_VOLTS:
                level = self.usual([net])
                self.ask({"ref": None, "key": name}, "%s has no source in the schematic, and its name doesn't say how many volts it is. Taken as %g V. Correct it before you build this" % (name, level))
            self.add({"ref": "PSU", "key": name}, {"type": "supply", "name": ("Power supply for %s" % name)[:120], "volts": level}, [("+", {"net": net, "number": "+"}), ("-", {"net": grounds[0], "number": "-"})], False)
        cells = {row["id"] for row in self.rows if row["type"] in ("battery", "supply")}
        fed = reached([net for (id, pin), net in self.at.items() if id in cells])
        for net, name in self.minus.items() if grounds else ():
            if not total[net] or net in fed:
                continue
            level = volts(re.sub("^-", "+", name))
            if net in self.made:
                self.tell(None, "%s is below ground and comes from %s. Hardwire doesn't check what that gives" % (name, self.made[net]))
            elif level or net in lowest or re.search("VEE|NEG", name, re.I):        # V- is also what people call an input
                fed |= reached([net])
                if level is None or not 1 <= level <= MOST_VOLTS:
                    twin = {"VEE": "VCC", "V-": "V+"}.get(name.upper(), "+" + name[1:].upper())
                    level = next(filter(None, [v for other, v in self.power.items() if twin in map(str.upper, self.names.get(other, ()))] + [*self.power.values()]), 5)
                    self.ask({"ref": None, "key": name}, "%s is below ground and has no source in the schematic, and its name doesn't say by how many volts. Taken as %g V. Correct it before you build this" % (name, level))
                self.add({"ref": "PSU", "key": name}, {"type": "supply", "name": ("Power supply for %s" % name)[:120], "volts": level}, [("+", {"net": grounds[0], "number": "+"}), ("-", {"net": net, "number": "-"})], False)
            else:
                self.tell(None, "%s could be a supply below ground, but the schematic has no source for it. If it is one, add a power supply whose + is on ground" % name)
        grounds = [net for i, net in enumerate(grounds) if not self.beyond(grounds[:i]) & {net}]
        if grounds[1:]:
            self.tell(None, "%s aren't joined in the schematic, so they aren't joined here. Most circuits need them joined at one place" % listed([self.called.get(net, "two grounds") for net in grounds]))
        elif not grounds:
            self.tell(None, "The schematic has no ground. Hardwire checks voltages only against one, so name it GND")


# ---- From parts to holes -------------------------------------------------------------------

def leg(part, pin):
    """Both legs on one side of a button are one inside it. Of a chip each leg wants its own wire."""
    return part.id, pin if "own" in part.type else split(pin)[0]


ROWS = [i for i, letter in enumerate(COLUMN) if letter != " "]
WIRE, SHORT = 10, 7                                 # what a wire costs, and a short one to the rail. All else costs less, such as distance and covered holes
Stand = collections.namedtuple("Stand", "turn row legs hides boxes span")       # legs and hides: {(column, half): holes as bits}


def stands(part, nets):
    """How a part can stand in a breadboard, with its first leg in column 0 -> [({(column, half): (net, its legs there)}, its first and last column, [Stand])]. All of one entry use the same strips,
    in other rows."""
    spots = [(pin, at) for pin, at in part.places.items() if at and pin not in part.screws]
    (x0, y0), groups = spots[0][1], {}
    for turn in (270,) if "dip" in part.type else (0, 90, 180, 270):
        def spin(x, y, w=0, d=0):
            for _ in range(turn // 90):
                x, y, w, d = -y, x, d, w
            return x, y, w, d
        steps = [(pin, *(v / PITCH for v in spin(x - x0, y - y0)[:2])) for pin, (x, y) in spots]
        if any(abs(v - round(v)) > 0.2 for _, *at in steps for v in at):
            continue
        for row in ROWS:
            legs, used, hides = [(pin, round(dx), row + round(dy)) for pin, dx, dy in steps], collections.defaultdict(set), collections.Counter()
            for pin, column, r in legs:
                used[column, r > 5].add(split(pin)[0])
            if any(r not in ROWS for *_, r in legs) or any(len(pins) > 1 for pins in used.values()):
                continue                            # a leg in the gap, or a strip that would join two of them
            at = {key: sum(1 << r % 7 for _, column, r in legs if (column, r > 5) == key) for key in used}
            boxes = [(x, y + row * PITCH, w, d) for x, y, w, d in (spin(x - x0, y - y0, w, d) for x, y, w, d in part.covers)]
            for x, y, w, d in boxes:
                for column in range(math.ceil((x - w - 0.6) / PITCH), math.floor((x + w + 0.6) / PITCH) + 1):
                    for r in ROWS:
                        if not clear((column * PITCH, r * PITCH), x, y, w, d):
                            hides[column, r > 5] |= 1 << r % 7
            for key, bits in at.items():
                hides[key] |= bits
            span = range(math.floor(min(x - w for x, _, w, _ in boxes) / PITCH) - 1, math.ceil(max(x + w for x, _, w, _ in boxes) / PITCH) + 2)
            strips = {key: (nets.get(leg(part, pin), ("open", part.id, pin)), frozenset({leg(part, pin)})) for pin, column, r in legs for key in [(column, r > 5)]}
            groups.setdefault(tuple(strips.items()), (strips, []))[1].append(Stand(turn, row, at, dict(hides), boxes, span))
    return [(strips, min(c for c, _ in strips), max(c for c, _ in strips), some) for strips, some in groups.values()]


class Bench:
    """Breadboards with parts in them. A strip is (breadboard, column, is it in the lower half), and carries one net only. A leg in a strip of its own net needs no wire, so each part goes where that
    happens most often."""

    def __init__(self, bill, kind, count, stands):
        self.bill, self.stands, self.users = bill, stands, bill.users
        self.breads = [Part({"id": "bb%s" % (n + 1 if n else ""), "type": kind}, 0) for n in range(count)]
        self.columns, self.deep = TYPES[kind]["columns"], TYPES[kind]["mm"][1] + 15
        self.nets, self.strips, self.legs = {}, collections.defaultdict(dict), collections.defaultdict(set)        # strip -> its net, and the other way round; strip -> the legs in it
        self.over, self.free = collections.defaultdict(dict), collections.defaultdict(lambda: 31)                 # strip -> {part: the holes it takes there}, and the open holes, as bits
        self.near, self.put = collections.defaultdict(dict), {}                # (breadboard, column) -> {part: its boxes}; part -> its place

    def cover(self, strip, id, bits):
        """This part takes these holes now, or none any more"""
        self.over[strip][id] = bits
        self.free[strip] = 31
        for taken in self.over[strip].values():
            self.free[strip] &= ~taken

    def place(self, id, bread, column, strips, stand):
        self.put[id] = bread, column, strips, stand
        for (c, half), (net, legs) in strips.items():
            strip = bread, column + c, half
            self.nets[strip] = net
            self.strips[net][strip] = True
            self.legs[strip] |= legs
        for (c, half), bits in stand.hides.items():
            self.cover((bread, column + c, half), id, bits)
        boxes = [(x + column * PITCH, *rest) for x, *rest in stand.boxes]
        for c in stand.span:
            self.near[bread, column + c][id] = boxes

    def lift(self, id):
        bread, column, strips, stand = self.put.pop(id)
        for (c, half), (net, legs) in strips.items():
            strip = bread, column + c, half
            self.legs[strip] -= legs
            if not self.legs[strip]:
                del self.nets[strip], self.strips[net][strip]
        for c, half in stand.hides:
            self.cover((bread, column + c, half), id, 0)
        for c in stand.span:
            del self.near[bread, column + c][id]

    def prices(self, net):
        """What a leg of this net costs in each strip: nothing beside another one of it, else a wire -> {(breadboard, half): [of each column]}, with None where another net is"""
        out, short = {}, net in self.bill.rails
        for bread in range(len(self.breads)):
            for half in (False, True):
                away = [(c, 3 * (h != half) + 40 * (b != bread)) for b, c, h in self.strips[net]]
                row = out[bread, half] = []
                for column in range(self.columns + 1):
                    there = self.nets.get((bread, column, half))
                    far = min([abs(column - c) + more for c, more in away], default=0) if there is None else 0
                    row.append(None if there not in (None, net) else 0 if there == net or self.users[net] < 2 else SHORT + 0.05 * far if short else WIRE + 0.25 * far if away else 0)
        return out

    def room(self, bread, column, strips, stand):
        """What it costs in this row, or None if something is in the way or a strip would have no open hole left for its wire"""
        for (c, half), bits in stand.legs.items():
            if bits & ~self.free[bread, column + c, half]:
                return None
        close, boxes = set(), [(x + column * PITCH, *rest) for x, *rest in stand.boxes]
        for c in stand.span:
            for other, theirs in self.near[bread, column + c].items():
                if other not in close and not all(apart(a, b, PITCH / 2) for a in boxes for b in theirs):
                    if not all(apart(a, b, 0.1) for a in boxes for b in theirs):
                        return None
                    close.add(other)
        cost = len(close)
        for (c, half), bits in stand.hides.items():
            strip = bread, column + c, half
            free = self.free[strip]
            if not free & bits or not 1 <= strip[1] <= self.columns:
                continue
            net, legs = strips.get((c, half), (self.nets.get(strip), frozenset()))
            if net is not None and len(legs | self.legs[strip]) < self.users[net]:
                left = (free & ~bits).bit_count()
                if not left:
                    return None
                cost += 0.5 * (free & bits).bit_count() + 2 * (left < 2)
            else:
                cost += 0.1 * (free & bits).bit_count()
        return cost

    def settle(self, id):
        """Put the part where it costs least -> is there any place for it?"""
        found, best = [], None
        prices = {net: self.prices(net) for net in dict.fromkeys(net for net, _ in self.stands[id][0][0].values())}
        for n, (strips, first, last, _) in enumerate(self.stands[id]):
            for bread in range(len(self.breads)):
                rows = [(c, prices[net][bread, half]) for (c, half), (net, _) in strips.items()]
                for column in range(1 - first, self.columns - last + 1):
                    some = [row[column + c] for c, row in rows]
                    if None not in some:
                        found.append((sum(some) + 0.01 * abs(column - self.columns / 2), n, bread, column))
        alone = all(self.users[net] < 2 for net in prices)
        for cost, n, bread, column in sorted(found):
            if best and (cost >= best[0] or alone):
                break                               # a row can only add to it, and a part without wires may be anywhere
            strips, _, _, some = self.stands[id][n]
            for stand in some:
                more = self.room(bread, column, strips, stand)
                if more is not None and (best is None or cost + more < best[0]):
                    best = cost + more, bread, column, strips, stand
        if best:
            self.place(id, *best[1:])
        return best is not None

    def seat(self, chips):
        """The chips in a row over the gap, with room between them -> do they fit?"""
        lines, wide = [[]], {id: self.stands[id][0][2] - self.stands[id][0][1] + 1 for id in chips}
        for id in chips:
            if sum(wide[other] + 3 for other in lines[-1]) + wide[id] + 6 > self.columns and lines[-1]:
                lines.append([])
            lines[-1].append(id)
        for bread, line in enumerate(lines):
            gap = min(8, (self.columns - sum(wide[id] for id in line)) // (len(line) + 1))
            column = 1 + (self.columns - sum(wide[id] for id in line) - gap * (len(line) - 1)) // 2
            if column < 1 or bread >= len(self.breads):
                return False
            for id in line:
                strips, first, _, some = self.stands[id][0]
                self.place(id, bread, column - first, strips, some[0])
                column += wide[id] + gap
        return True

    def fill(self, chance):
        """Put everything in. chance decides among equals, so that several tries differ -> are all in, with all their wires?"""
        chips = [id for id in self.stands if "dip" in self.bill.parts[id].type]
        rest = [id for id in self.stands if id not in chips]
        chance.shuffle(chips)
        if not self.seat(chips):
            return False
        nets = {id: {net for net, _ in self.stands[id][0][0].values() if self.users[net] > 1} for id in rest}
        order = []
        while rest:
            order.append(max(rest, key=lambda id: sum(1 if net in self.bill.rails else 3 for net in nets[id] if self.strips[net]) + 0.2 * len(nets[id]) + chance.random()))
            rest.remove(order[-1])
            if not self.settle(order[-1]):
                return False
        for _ in range(3):                          # who came first chose without knowing the others
            before = dict(self.put)
            for id in order:
                self.lift(id)
                if not self.settle(id):             # others have come closer since, so now it only fits where it was
                    self.place(id, *before[id])
            if before == self.put:
                break
        return self.connect()

    # ---- Wires

    def holes(self, strip):
        """The open holes of a strip: [(breadboard, its place, x, y)], where y goes on over all breadboards"""
        bread, column, half = strip
        names = ["%d%s.%s" % (column, "tb"[half], COLUMN[r + 7 * half]) for r in range(5) if self.free[strip] >> r & 1]
        return [(bread, name, x, y + bread * self.deep) for name in names for x, y in [self.breads[bread].places[name]]]

    def far(self, a, b):
        """From hole to hole in mm. A wire from a part beside the breadboard goes to the hole that is nearest to the edge"""
        if a[2] is None or b[2] is None:
            bread, _, x, y = b if a[2] is None else a
            return 30 + (0 if x is None else min(y - bread * self.deep, (bread + 1) * self.deep - 15 - y))
        return math.hypot(a[2] - b[2], a[3] - b[3])

    def join(self, sort, a, b):
        """A wire between two places, each a list of open holes: the two holes that are nearest to each other"""
        length, s, t = min(((self.far(s, t), s, t) for s in a for t in b), key=lambda it: it[0])
        a.remove(s)
        b.remove(t)
        if t[2] is None and self.bill.parts[t[0]].kind in ("board", "power"):           # a wire begins at what gives
            s, t = t, s
        self.wires.append((sort, max(v[2] or 0 for v in (s, t)), *("%s:%s" % (v[0] if v[2] is None else self.breads[v[0]].id, v[1]) for v in (s, t))))
        self.cost += WIRE + 0.05 * length

    def tree(self, some, sort=2):
        """Join these places with as few wires as there can be. A pin of a part beside the breadboard takes one wire only -> are there enough holes?"""
        if len(some) < 2:
            return True                             # all in one strip, which may be full
        while sum(map(len, some)) < 2 * (len(some) - 1):        # not enough, so they meet in a strip of their own
            columns = [hole[2] for place in some for hole in place if hole[2] is not None]
            middle = sum(columns) / len(columns) if columns else self.breads[0].size[0] / 2
            free = [(abs(self.breads[bread].places["%dt.%s" % (column, COLUMN[0])][0] - middle) + 50 * bread, bread, column, half) for bread in range(len(self.breads)) for column in range(1, self.columns + 1)
                    for half in (False, True) if (bread, column, half) not in self.nets and self.free[bread, column, half].bit_count() > 2]
            if not free:
                return False
            strip = min(free)[1:]
            self.nets[strip] = "hub"
            some.append(self.holes(strip))
        if not all(some):
            return False
        some.sort(key=len, reverse=True)
        inside, rest = [some[0]], some[1:]
        while rest:                                 # those with more than one hole first, because others can go on from there
            next = [place for place in rest if len(place) > 1] or rest
            a, b = min(((a, b) for a in inside if a for b in next), key=lambda ab: min(self.far(s, t) for s in ab[0] for t in ab[1]))
            outside = [v[0] for place in (a, b) for v in place if v[2] is None]
            inside.append(b)
            rest = [place for place in rest if place is not b]
            self.join(max([sort] + [3 + (self.bill.parts[id].kind == "power") for id in outside]), a, b)
        return True

    def connect(self):
        """The wires that are still missing, as [(which come first, how far right, end, end)] -> is there a hole for each of them?"""
        self.wires, self.cost, inside, places = [], 0, Groups(), collections.defaultdict(dict)
        for bread, column, strips, _ in self.put.values():
            for (c, half), (_, legs) in strips.items():
                for leg in legs:
                    inside.join(leg, (bread, column + c, half))
        for strip, net in sorted(self.nets.items()):
            if self.users[net] > 1:
                places[net].setdefault(inside.root(strip), []).append(strip)
        for (id, pin), net in self.bill.at.items():
            if id not in self.put and self.users[net] > 1:
                places[net][id, pin] = [(id, pin)]
        rails = self.rails(places)
        for net, some in places.items():
            some = [(key, [(*key, None, None)] if key in self.bill.at and key[0] not in self.put else [hole for strip in strips for hole in self.holes(strip)], strips) for key, strips in some.items()]
            if net not in rails or len(some) < 3:
                if not self.tree([holes for _, holes, _ in some]):
                    return False
                continue
            lines, goes = {}, {}
            outside = [key for key, holes, _ in some if holes and holes[0][2] is None]
            for key, holes, strips in some:
                if key not in outside:
                    if not holes:
                        return False
                    bread, _, half = strips[0]
                    goes[key] = next(((bread, h) for h in (half, not half) if h in rails[net]))
            count = collections.Counter(goes.values())
            for key, (bread, half) in goes.items():         # a wire across costs less than one and another between both rails
                if count[bread, half] == 1 and count[bread, not half] > 0:
                    goes[key] = bread, not half
                    count.update({(bread, half): -1, (bread, not half): 1})
            used = sorted({*goes.values()}) or [(0, rails[net][0])]
            for bread, half in used:
                name = "tb"[half] + ("n" if net in self.bill.ground else "p")
                lines[bread, half] = [(bread, hole, x, y + bread * self.deep) for hole, (x, y) in self.breads[bread].places.items() if split(hole)[0] == name]
            for a, b in zip(used, used[1:]):        # at the right end, where it is in nobody's way
                ends = [max(lines[line], key=lambda hole: hole[2]) for line in (a, b)]
                self.join(0, lines[a], lines[b]) if a[0] != b[0] else self.link(lines[a], lines[b], *ends)
            for key, holes, _ in some:
                line = next((lines[at] for at in ([goes[key]] if key in goes else used) if lines[at]), None)
                if line is None:
                    return False                    # the rail is full
                if key in goes:
                    self.join(1, line, holes)
                else:
                    self.link(line, holes, min(line, key=lambda hole: hole[2]), holes[0], 3 + (self.bill.parts[key[0]].kind == "power"))
        return True

    def link(self, a, b, s, t, sort=0):
        """A wire between just these two holes"""
        one, other = [s], [t]
        self.join(sort, one, other)
        a.remove(s)
        b.remove(t)

    def rails(self, places):
        """Which net gets which rails -> {net: [halves]}. Ground has one in both. The plus that is used most has them too, unless a second one needs it"""
        power = sorted((net for net in self.bill.rails if net not in self.bill.ground and len(places[net]) > 2), key=lambda net: -len(places[net]))[:2]
        out = {net: [False, True] for net in self.bill.rails if net in self.bill.ground}
        if len(power) == 1:
            out[power[0]] = [False, True]
        elif power:
            low = [sum(1 if strips[0][2] else -1 for strips in places[net].values() if len(strips[0]) == 3) for net in power]
            out.update({power[0]: [low[0] > low[1]], power[1]: [low[0] <= low[1]]})
        return out


def layout(bill):
    """The best of some tries on the smallest breadboard that has room for all of it -> Bench"""
    bill.parts = {row["id"]: Part(usual(row), i) for i, row in enumerate(bill.rows)}
    bill.users = collections.Counter()
    some = {id: stands(bill.parts[id], bill.at) for id in bill.plugged}
    some = {id: ways for id, ways in some.items() if ways}
    legs = collections.Counter((id, split(pin)[0]) for id, pin in bill.at)
    bill.at = {(id, pin if id in some or legs[id, split(pin)[0]] == 1 else split(pin)[0]): net for (id, pin), net in bill.at.items()}            # pins of a board that have the same name are one, and need one wire
    for ways in some.values():
        bill.users.update(net for net, _ in {*ways[0][0].values()})
    bill.users.update(net for (id, _), net in bill.at.items() if id not in some)
    grounds, plus = [sorted((net for net in nets if bill.users[net] > 2), key=lambda net: -bill.users[net]) for nets in (bill.ground, bill.power)]
    bill.rails = [*grounds[:1], *plus[:2]]
    kinds = [kind for _, kind in sorted((t["columns"], kind) for kind, t in TYPES.items() if "rails" in t)]
    for kind, count in [(kind, 1) for kind in kinds] + [(kinds[-1], count) for count in (2, 3, 4)]:
        tries = [Bench(bill, kind, count, some) for _ in range(12 if len(some) < 25 else 5)]
        done = [bench for n, bench in enumerate(tries) if bench.fill(random.Random(n))]
        if done:
            return min(done, key=lambda bench: bench.cost)
    raise Refused("not_possible", "This is too much for four breadboards. Import one part of the circuit at a time.", 409)


# ---- The plan ------------------------------------------------------------------------------

ONES = {"resistor": "resistor", "fuse": "fuse", "capacitor": "capacitor", "capacitor-ceramic": "capacitor", "diode": "diode", "zener": "diode", "led": "LED", "rgb-led": "RGB LED", "button": "button", "switch": "switch", "chip": "chip", "ne555": "chip", "74hc595": "chip", "lm358": "chip", "74hc00": "chip", "74hc02": "chip", "74hc04": "chip", "74ahct125": "chip",
        "transistor": "transistor", "mosfet": "MOSFET", "supply": "power supply", "battery": "battery", "regulator": "voltage regulator", "lm317": "voltage regulator", "potentiometer": "potentiometer", "trimmer": "trimmer", "bare-relay": "relay", "buzzer": "buzzer", "dc-motor": "motor"}


def count(n, one):
    """2, battery -> 2 batteries"""
    return "%d %s" % (n, one if n == 1 else re.sub("y$", "ie", one) + "s" if one[-2:] != "ch" else one + "es")


def read_any(name, read):
    """The netlist of a file, which its first words tell apart, because the name of an attached file is another one"""
    text = read(name)
    if text is None:
        raise Refused("not_found", "There is no file %s." % name, 404)
    netlisted = re.search(r"\.(?:cir|ckt|net|sp|spice)$", name, re.I) and not text.lstrip().startswith("(")
    reader = kicad if re.match(r"\s*\(kicad_sch\b", text) else ltspice if re.match(r"\s*Version \d", text) else spice if netlisted else None
    if reader is None:
        raise wrong(name, "it is one of KiCad 5 or older. Open it in a newer KiCad and save it" if text.startswith("EESchema") else
                    "it is neither a .kicad_sch file of KiCad, nor an .asc file of LTspice, nor a netlist for SPICE (.cir). Of a picture, look at it and follow the skill schematic-to-breadboard")
    try:
        return reader(name, read)
    except (ValueError, LookupError, TypeError, AttributeError, OverflowError) as e:           # somebody else wrote this file, so anything can be missing in it
        raise wrong(name, "something in it isn't as the program writes it (%s)" % str(e)[:80])


def copper(plan):
    """What a finished plan really joins, through the strips of its breadboards and its wires, and nothing that Bench believes -> (Groups of legs, its parts)"""
    joined, parts = Groups(), {row["id"]: Part(row, i) for i, row in enumerate(plan["parts"])}
    for part in parts.values():
        bread = part.row.get("on", "").partition(":")[0]
        for pin, hole in part.holes(parts[bread]).items() if bread else ():
            joined.join(leg(part, pin), (bread, split(hole)[0]))
    for wire in plan["wires"]:
        joined.join(wiring.node(wire["from"]), wiring.node(wire["to"]))
    return joined, parts


def equivalence(plan, drawn, bill):
    """Is the breadboard the circuit that the schematic is? Worked out from the finished plan on one side and from the file on the other, not from what lies between them. It says nothing about a picture from
    which somebody has read that schematic -> {ok, missing_connections, unintended_joins, shorts, pin_mismatches, differences}"""
    joined, parts = copper(plan)
    nets, groups, lost = collections.defaultdict(dict), collections.defaultdict(dict), ["%s.%s" % one for one in drawn["double"]]
    there = {key for key, _ in bill.legs}
    users = collections.Counter(bill.net(pin) for part in drawn["parts"] if part["key"] in there for pin in part["pins"])
    for part in drawn["parts"]:
        pins = [(pin, bill.net(pin), "%s.%s" % (part["ref"], plain(pin["name"]) or pin["number"])) for pin in part["pins"]] if part["key"] in there else []
        placed = [({*called(pin["name"])}, net) for pin, net, _ in pins if (part["key"], pin["number"]) in bill.legs]
        for pin, net, said in pins:
            if (part["key"], pin["number"]) in bill.legs:
                id, own = bill.legs[part["key"], pin["number"]]
                group = joined.root(leg(parts[id], own) if "on" in parts[id].row else (id, split(own)[0]))
                nets[net].setdefault(group, []).append(said)
                groups[group].setdefault(net, []).append(said)
            elif pin["type"] != "no_connect" and (users[net] > 1 or (net in bill.power or net in bill.ground) and not any(names & {*called(pin["name"])} and bill.is_spare(net, other) for names, other in placed)):
                lost.append(said)                   # also what is alone at +5V, because that leads to a power supply
    bill.differs.update({part["key"]: ("gone", part["ref"]) for part in drawn["parts"] if bill.made.get(part["key"]) not in parts and part["key"] not in bill.out.keys() | bill.differs.keys()})
    differs = collections.defaultdict(list)
    for what, ref in bill.differs.values():
        differs[what].append(ref)
    report = {"missing_connections": [{"net": bill.called.get(net), "apart": [*some.values()]} for net, some in nets.items() if len(some) > 1],
              "unintended_joins": [{"nets": [bill.called.get(net) for net in some], "pins": [*some.values()]} for some in groups.values() if len(some) > 1],
              "shorts": bill.shorts + [p["message"] for p in wiring.Circuit(plan).shorts if p["level"] != "warning"], "pin_mismatches": lost,
              "differences": [DIFFERS[what][-1 if {*refs[1:]} - {refs[0]} else 0] % listed(refs, 12) for what, refs in differs.items()]}
    return {"ok": not any(report.values()), **report}


def unresolved(bill):
    """What the plan assumes although nobody has said it, and what it lacks -> [{part?, message}] for the plan itself, so that whoever opens it later hears of it, too. Each difference is among them"""
    found, told = [], {key for key, _, _ in bill.open} | bill.hot | {key for key in bill.differs if isinstance(key, tuple)}                # a sheet or a bus
    for key, ref, message in [*bill.open, *((key, None, DIFFERS[what][0] % ref) for key, (what, ref) in bill.differs.items() if key not in told)]:
        id = bill.made.get(key)
        found.append({"part": id, "message": message[:1000]} if id else {"message": ("%s: %s" % (ref, message) if ref else message)[:1000]})
    return found


def unchecked(plan, bill):
    """Which voltages reach parts that Hardwire only knows from the schematic, and nothing there says whether they can take them -> {volts: [id, ...]}, the highest one of each part"""
    c, found = wiring.Circuit(plan), collections.defaultdict(list)

    def reaches(n):
        role, t = c.role(n), c.parts[n[0]].type
        if role in ("ground", "supply", "out", "none") or c.limit(n) or role == "power" and "takes" in t:        # the wiring check knows these
            return 0
        got, fine = c.arrives(n), t.get("max") or "takes" in t and c.logic(n) or 0         # its signals can be as high as what it runs on
        return got[0] if got and got[0] > fine + 0.05 else 0
    for id in bill.strange:
        if volts := max((reaches((id, split(pin)[0])) for other, pin in bill.at if other == id), default=0):
            found[round(volts, 2)].append(id)
    return found


def verdict(problems, review):
    """What the check has found and what is left to do, in words -> [sentence, ...]"""
    errors, first = sum(p["level"] != "warning" for p in problems), sum("unresolved" in item for item in review)
    found = [count(n, one) for n, one in ((errors, "mistake"), (len(problems) - errors, "warning")) if n]
    words = ["%s %s%s" % (verb, "one" if n == 1 else n, noun) for verb, n, noun in (("settle", first, " thing" + "s" * (first > 1)), ("look at", len(review) - first, " more" if first else " thing" + "s" * (len(review) > 1))) if n]
    return ["The wiring check finds %s." % (" and ".join(found) or "no mistake")] + ["%s before you build it." % " and ".join(words).capitalize()] * bool(words)


def plan(name, read, folder=None):
    """The schematic in this file as a wiring plan. read(name) -> the text of a file beside it, or None -> {wiring, summary, equivalence, review_items, problems}"""
    drawn = read_any(name, read)
    bill, most = Bill(drawn, folder), wiring.SCHEMA["properties"]["parts"]["maxItems"] - 4
    if not bill.rows:
        raise Refused("not_possible", "Hardwire makes no plan for %s. %s." % (name, bill.danger), 409) if bill.danger else wrong(name, "there are no parts in it")
    if len(bill.rows) > most:
        raise Refused("not_possible", "%s has %d parts, and a wiring plan takes %d. Import one sheet of it at a time." % (name, len(bill.rows), most), 409)
    bench = layout(bill)
    order = {"board": 0, "power": 2}                # beside the breadboard: first the board, and the power at the very end
    rows, beside = {row["id"]: row for row in bill.rows}, sorted((row for row in bill.rows if row["id"] not in bench.put), key=lambda row: order.get(bill.parts[row["id"]].kind, 1))
    for id, (bread, column, _, stand) in bench.put.items():
        rows[id].update({"on": "%s:%d%s.%s" % (bench.breads[bread].id, column, "tb"[stand.row > 5], COLUMN[stand.row]), **({"turn": stand.turn} if stand.turn else {})})
    rail = lambda end: re.sub(r"(:[tb][pn])\.\d+$", r"\1", end)               # its holes have no numbers on a real one, so the page takes the one that is nearest to the part beside the breadboard
    wires = [{"from": a, "to": b} if sort < 3 else {"from": rail(a), "to": rail(b)} for sort, _, a, b in sorted(bench.wires)]
    used = {end.partition(":")[0] for wire in wires for end in wire.values()} | {rows[id]["on"].partition(":")[0] for id in bench.put}
    made = {"schema": wiring.SCHEMA["$id"], "title": (re.sub(r"[\x00-\x1f]+", " ", drawn["title"]).strip() or pathlib.PurePath(name).stem)[:120],
            "parts": [*({"id": bread.id, "type": bread.row["type"]} for bread in bench.breads if bread.id in used),
                      *(rows[id] for id in sorted(bench.put, key=lambda id: (bench.put[id][0], "dip" not in bill.parts[id].type, bench.put[id][1]))), *beside], "wires": wires}
    whole, found = wiring.complete(made, folder)
    if whole is None:
        where = [re.sub(r"^parts\.(\d+)\.", lambda m: "%s of " % p["field"].partition(m[0])[2] + made["parts"][int(m[1])]["id"] + "\0", p["field"]).partition("\0")[0] for p in found[:3]]         # note of K1, not parts.6.note
        raise Refused("wrong_file", "%s doesn't become a wiring plan: %s" % (name, "; ".join("%s %s" % (at, p["message"]) for at, p in zip(where, found))), problems=found)
    same = equivalence(whole, drawn, bill)
    if same["missing_connections"] or same["unintended_joins"]:
        raise RuntimeError("the breadboard isn't the circuit of %s: %s" % (name, same))
    problems = [wiring.problem("(schematic)", message) for message in bill.shorts] + wiring.check(whole)
    known, guessed = {p["message"] for p in problems}, {bill.made[part["key"]]: part for part in reversed(bill.guessed)}            # one for both halves of a board
    for row, size in ((row, size) for row in whole["parts"] if row["id"] in guessed for size in TYPES[row["type"]].get("settings", {}).get("size", ())):
        other = {**whole, "parts": [{**one, "size": size} if one is row else one for one in whole["parts"]]}            # a D1 mini with USB-C has no diode at 5V, and the one with Micro-USB has
        if more := [p["message"] for p in wiring.check(other) if p["message"] not in known]:
            bill.ask(guessed[row["id"]], "Taken as a %s with size %s, because nothing says which one it is. If yours has size %s: %s" % (TYPES[row["type"]]["name"], row["size"], size, ". ".join(more)))
    if some := unchecked(whole, bill):
        bill.tell(None, "Hardwire doesn't know %s. Look it up before you connect the power" % wiring.listed(["whether %s can take %g V" % (listed(ids, 12), volts) for volts, ids in sorted(some.items(), reverse=True)]))
    if left := unresolved(bill):                    # only now, because the problems are about the circuit itself
        made["unresolved"] = left
    kinds = collections.Counter(ONES.get(row["type"], "board" if bill.parts[row["id"]].kind == "board" else "module") for row in bill.rows)
    there = [bread for bread in bench.breads if bread.id in used]
    source, other = "netlist" if drawn["by"] == "SPICE" else "schematic", [*same["differences"], *(["%s %s no leg there" % (listed(same["pin_mismatches"]), "have" if same["pin_mismatches"][1:] else "has")] if same["pin_mismatches"] else [])]
    summary = ["From %s: %s%s, with %s." % (drawn["by"], wiring.listed([count(n, one) for one, n in kinds.items()]),
                                                " on %s of %d columns" % ("a breadboard" if len(there) == 1 else "%d breadboards" % len(there), bench.columns) if there else "", count(len(wires), "wire")),
               "Not everything is as in the %s: %s. The rest is joined exactly as it is there." % (source, "; ".join(other)) if other else "The breadboard joins exactly what the %s joins." % source]
    if bill.out:
        summary.append("Not on it: %s." % listed(bill.out.values(), 12))
    summary += verdict(problems, bill.review)
    return {"wiring": made, "summary": " ".join(summary), "equivalence": same, "review_items": bill.review, "problems": problems}


# ---- The ways in ---------------------------------------------------------------------------

def keep(folder, name, read):
    """The plan of this schematic becomes the one in the folder"""
    made, path = plan(name, read, folder), pathlib.Path(folder) / wiring.FILE
    with wiring.LOCK:
        wiring.save(path, {"plan": made["wiring"]})
    return {"path": str(path), **made}


def import_file(call):
    """The verb wiring with import_file: a schematic or a shared build guide in the folder of the chat, or one that the user has attached"""
    if call.args.keys() - {"import_file", "device"}:
        raise Refused("invalid_arguments", "import_file makes the whole plan, so send it alone and change the plan afterwards.", problems=[wiring.problem("import_file", "goes without other arguments")])
    path, name = call.path(call.args["import_file"]), pathlib.PurePath(call.args["import_file"]).name
    here = path.is_relative_to(call.folder)
    if name.lower().endswith((".html", ".htm")):
        from . import guide
        if not path.is_file():
            raise Refused("not_found", "There is no file %s." % name, 404)
        if path.stat().st_size > MAX_FILE:
            raise Refused("too_large", "%s is too large for a build guide. The most is %d MB." % (name, MAX_FILE >> 20), 413)
        return guide.take(call.folder, name, path.read_bytes())

    def read(wanted):                               # call.path() refuses what leads out of the folder, also if a sheet names it
        file = path if wanted == name else call.path(str(path.parent / wanted) if here else wanted)
        if not file.is_file():
            return None
        if file.stat().st_size > LARGEST:
            raise Refused("too_large", "%s is too large for a schematic. The most is %d MB." % (wanted, LARGEST >> 20), 413)
        return words(file.read_bytes())
    return keep(call.folder, name, read)


def imported(request):
    """What the user has picked or dropped on the page: a schematic, perhaps with its other sheets or symbols"""
    body, texts = request.body, {}
    folder = request.app.chat(body["session"]).row["cwd"]
    for i, file in enumerate(body["files"]):
        try:
            texts[file["name"]] = words(base64.b64decode(file["data"], validate=True))
        except binascii.Error:
            raise Refused("invalid_arguments", "%s didn't arrive in one piece." % file["name"], problems=[wiring.problem("files.%d.data" % i, "isn't base64")])
    last = lambda path: pathlib.PureWindowsPath(path).name           # sheets may lie in folders, of which a page knows nothing
    below = {last(file) for text in texts.values() for file in re.findall(r'"Sheet ?file"\s+"([^"]+)"', text)}
    tops = [name for name in texts if name not in below and not name.lower().endswith(".asy")] or [*texts][:1]
    if tops[1:]:
        raise Refused("invalid_arguments", "%s are separate schematics. Import one at a time, together with its own sheets." % listed(tops))
    if not body.get("replace") and (pathlib.Path(folder) / wiring.FILE).exists():
        raise Refused("exists", "This chat has a wiring plan already. The schematic would replace it.", 409)
    return keep(folder, tops[0], lambda wanted: texts.get(wanted) or texts.get(last(wanted)))


ROUTES = {"POST /api/wiring/import": imported}
