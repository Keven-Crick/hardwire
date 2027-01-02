"""The catalogue static/parts.json, and a part of a plan with all that its type says about it: what its pins do, where they
are, and how it lies on a breadboard.

Copyright (c) 2026 Keven Crick. SPDX-License-Identifier: MIT"""
from __future__ import annotations

import bisect
import collections
import functools
import itertools
import json
import math
import pathlib
import re

HERE = pathlib.Path(__file__).parent
SCHEMA = json.loads((HERE / "contracts" / "wiring.schema.json").read_text(encoding="utf-8"))
TYPES = json.loads((HERE / "static" / "parts.json").read_text(encoding="utf-8"))["types"]
TYPES = {name: {k: v for k, v in {**TYPES[t["like"]], **t}.items() if v is not None} if "like" in t else t for name, t in TYPES.items()}
PART = SCHEMA["$defs"]["part"]["properties"]
MOST_VOLTS = PART["volts"]["maximum"]                # more is dangerous to touch, and no breadboard is made for it
OWN = {"pins", "qwiic", "takes", "gives", "ma", "logic", "max", "pullups", "mm"}     # what a module or board brings along itself
QWIIC = {"QWIIC_GND": "ground", "QWIIC_3V3": "power", "QWIIC_SDA": "i2c-sda", "QWIIC_SCL": "i2c-scl"}       # the contacts of a socket for a Qwiic or STEMMA QT cable in their order, and what they do for a part that isn't a board
PITCH = 2.54
MOUTH = 0.45                                                               # mm from the edge of a part to the mouth of its socket for a Qwiic cable, as on the boards of Adafruit and SparkFun
PLUG = 13, 30                                                              # mm that the plug of a USB cable needs in front of its socket: across, and along with the start of the cable
SIDES = {"far": (0, -1, 270), "near": (0, 1, 90), "left": (-1, 0, 0), "right": (1, 0, 180)}      # which way a side of a part is, and the turn that brings it to the left
COLUMN = "jihgf  edcba"                                                    # one column of a breadboard from above, with its gap. Where column 1 is on the left, row a is at the bottom


def listed(words):
    """[a, b, c] -> a, b and c"""
    return ", ".join(words[:-1]) + " and " + words[-1] if len(words) > 1 else words[0]


def split(pin):
    """GND.2 -> (GND, 2). Only a number or the letter of a hole is a place, so 3.3V stays whole. P0.13 does too: pin 13 of port 0."""
    found = re.fullmatch(r"(?![Pp]\d{1,2}\.\d{1,2}$)(.+)\.(\d{1,2}|[a-j])", pin)
    return found.groups() if found else (pin, "")


def real_row(hole):
    """bb:12t.a -> bb:12t.j. Up to version 1.2 Hardwire had the rows of a breadboard the wrong way round, as in a mirror. Their letters are in the other half today, so older plans can still be read."""
    return re.sub(r"(?<=\dt\.)[a-e]$|(?<=\db\.)[f-j]$", lambda m: "jihgfedcba"["abcdefghij".index(m[0])], hole)


def sized(t, value, size):
    """What the type says for this size, if that makes a difference. Without a size, for the first one"""
    return value.get(size or t["settings"]["size"][0]) if isinstance(value, dict) else value


def size_of(t, size):
    """[width, depth] in mm, or None if that depends on the number of pixels"""
    mm = t.get("mm")
    if mm or not t.get("own"):
        return (sized(t, mm, size) or ())[:2] or None      # some also say how high they are
    n = len(t["pins"])
    half = (n + 1) // 2 * PITCH
    return [17.78 if n >= 24 else 10.16, half] if "dip" in t else [25.4, half + 8] if t["kind"] == "board" else [max(n * PITCH + 3, 25.4), 17.78] if t.get("qwiic") else [max(n * PITCH + 3, 14), 16]


def rows_of(t, size):
    """Its rows of pins, as in parts.json, or None. Where those of the user's own parts are nobody knows, so a module gets one row of pins, a board and a chip get two, and sockets for a Qwiic cable are at the sides of a module and at the near edge of a board"""
    rows = sized(t, t.get("rows"), size)
    if rows is None and t.get("own"):
        names = [split(pin.split()[0])[0] for pin in t["pins"]]
        half = (len(names) + 1) // 2 if t["kind"] == "board" or "dip" in t else len(names)
        w, d = size_of(t, size)
        across, long = int((w - PITCH) / PITCH + 0.5) * PITCH, (half - 1) * PITCH
        right = names[:half - 1:-1] if "dip" in t else names[half:]
        rows = [[(w - long) / 2, 1.7, "right", " ".join(names)]] * bool(names) if half == len(names) else [
            [(w - across) / 2, (d - long) / 2, "down", " ".join(names[:half])], [(w + across) / 2, (d - long) / 2, "down", " ".join(right)]]
        many, there = t.get("qwiic", 0), " ".join(QWIIC)
        rows += [[w * (i + 1) / (many + 1) - 1.5, d - MOUTH, "right", there, 1, "qwiic"] for i in range(many)] if t["kind"] == "board" else [
            [MOUTH, d / 2 - 1.5, "down", there, 1, "qwiic"], [w - MOUTH, d / 2 - 1.5, "down", " ".join(reversed(QWIIC)), 1, "qwiic"]][:many]
    return rows


def has_qwiic(t):
    """Has this type of the catalogue a socket for a Qwiic cable?"""
    return not t.get("own") and any(row[5:] == ["qwiic"] for row in rows_of(t, None) or ())


def numbered(rows):
    """[(pin, its place in its row, [x, y, way, names, pitch, kind]), ...]. Pins that share a name get numbers, in the order of the rows"""
    rows = [[*row, *(PITCH, "")[len(row) - 4:]] for row in rows]
    spots = [(name, i, row) for row in rows for i, name in enumerate(row[3].split())]
    total, seen = collections.Counter(name for name, *_ in spots), collections.Counter()
    for name, i, row in spots:
        seen[name] += 1
        yield "%s.%d" % (name, seen[name]) if total[name] > 1 else name, i, row


def places(t, size):
    """{pin: (x, y)} in mm, seen from above. Pins that share a name get numbers: GND.1, GND.2."""
    if "columns" in t:
        x, y = t["hole"]
        spots = {"%d%s.%s" % (c + 1, "t" if i < 5 else "b", letter): (x + c * PITCH, y + i * PITCH)
                 for c in range(t["columns"]) for i, letter in enumerate(COLUMN) if letter != " "}
        groups = (t["columns"] + 1) // 6                # of five holes each, with a gap between them, in the middle of the board
        for rail, ry in zip(("tp", "tn", "bp", "bn"), t.get("rails", ())):
            spots.update({"%s.%d" % (rail, i + 1): (x + ((t["columns"] + 1) / 2 - 3 * groups + i + i // 5) * PITCH, ry) for i in range(5 * groups)})
        return spots
    rows = rows_of(t, size)
    if rows is None:                                # soldered to wires, so it has no pins to plug in
        return dict.fromkeys(t["pins"])
    return {**{pin: (x + i * step * (way == "right"), y + i * step * (way == "down")) for pin, i, (x, y, way, _, step, _) in numbered(rows)}, **dict.fromkeys(t.get("pads", ()))}


def clear(at, x, y, w, d):
    """Is a hole far enough beside a body for a wire?"""
    return abs(at[0] - x) > w + 0.6 or abs(at[1] - y) > d + 0.6


def apart(a, b, gap):
    """Is there more than this gap between two boxes?"""
    return abs(a[0] - b[0]) > a[2] + b[2] + gap or abs(a[1] - b[1]) > a[3] + b[3] + gap


def boxes(t, w, d, size=None):
    """What a part covers: its own size, a radio module that sticks out, and a glass that is larger. And the room in front of its USB sockets. A box is (x and y of its middle, half its width and depth) in mm"""
    (across, along), (a, b) = PLUG, t.get("over", (0, 0))
    rooms = [((w / 2 if x is None else x), y, *SIDES[side][:2]) for _, x, y, side in sized(t, t.get("usb_at"), size) or ()]
    glass = [sized(t, t.get("glass"), size)]
    return ([(w / 2, d / 2, w / 2, d / 2)] + [(w / 2, -b / 2, a / 2, b / 2)] * (b > 0) + [((x0 + x1) / 2, (y0 + y1) / 2, (x1 - x0) / 2, (y1 - y0) / 2) for x0, y0, x1, y1 in filter(None, glass)],
            [(x + dx * along / 2, y + dy * along / 2, (along if dx else across) / 2, (along if dy else across) / 2) for x, y, dx, dy in rooms])


@functools.cache
def sizes_with_pins(kind):
    """{size: how many pins it has} of a board whose sizes differ in their pins. Else {}"""
    t = TYPES[kind]
    found = {size: places(t, size) for size in t.get("settings", {}).get("size", ())} if t["kind"] == "board" and isinstance(t.get("rows"), dict) else {}
    return {size: len(pins) for size, pins in found.items()} if len({*map(frozenset, found.values())}) > 1 else {}


def screws(t, size):
    """Pins that stay out of a breadboard: terminals on top of the part, rings for crocodile clips, the contacts of its socket for a battery or a Qwiic cable, and a row across its end"""
    return {pin for pin, _, row in numbered(rows_of(t, size) or ()) if row[5] in ("screws", "rings", "battery", "qwiic", "short")}


class Part:
    """A part of a plan, with all that its type says about it."""

    def __init__(self, row, index):
        self.id, self.row, self.field = row["id"], row, "parts.%d" % index
        self.type = t = {**TYPES[row["type"]], **(standard(row) if row.get("qwiic") else {}), **{k: v for k, v in row.items() if k in OWN}}
        self.kind = t["kind"]
        self.aside = (*t.get("charges", ()), *t.get("clock", ()))              # its power pins that a board doesn't run from
        self.gives = {pin: row.get("volts", v[0] if isinstance(v, list) else v) for pin, v in t.get("gives", {}).items()}
        size = row.get("size")
        self.size, self.places, self.clash, self.screws = size_of(t, size), places(t, size), [], screws(t, size)
        if t.get("loses"):                          # a regulator needs that much more than it gives
            least, most = sized(t, t["loses"], size)
            t["takes"] = [round(self.gives["OUT"] + least, 2), most]
        if "coil" in t:
            t["ma"] = round(1000 * t["coil"] / row.get("volts", 5))
        for what in ("takes", "from_usb", "ma", "on_i2c"):     # for each size. Or for each pin, and then they stay like that
            if isinstance(t.get(what), dict) and t[what].keys() <= {*t.get("settings", {}).get("size", ())}:
                t[what] = sized(t, t[what], size)
        self.qwiics = t.get("qwiic", 0) if t.get("own") else sum(split(pin)[0] == "QWIIC_GND" for pin in self.places)         # how many sockets for a Qwiic cable it has
        pins = [*self.places] if "numbers" in t else []
        self.numbers = {str(i): pin for i, pin in enumerate(itertools.chain(*zip(pins[:len(pins) // 2], pins[len(pins) // 2:])), 1)}              # of a header whose pins are counted across: {"11": "GPIO17"}
        self.higher, self.sockets = (sized(t, t.get(what), size) or () for what in ("higher", "usb_at"))
        self.drops, self.carries, self.together, self.amplifies, self.hears_from = (sized(t, t.get(what), size) for what in ("drops", "carries", "together", "amplifies", "hears_from"))         # volts, of a diode. mA, of a transistor, and of all outputs of a chip. How many times what gets to its base a transistor lets through. Volts, of an op-amp
        self.pin_ma = tuple(t["pin_ma"]) if isinstance(t.get("pin_ma"), list) else (t.get("pin_ma", math.inf),) * 2
        self.covers, self.cables = boxes(t, *self.size, size) if self.size else ([], [])
        if self.size and "model_mm" in row:
            w, d, _ = row["model_mm"]["size"]
            self.covers.append((self.size[0] / 2, self.size[1] / 2, w / 2, d / 2))
        if "logic" in t:
            t.setdefault("max", t["logic"] + 0.3)
        if "pins" in t:
            self.roles = {split(pin)[0]: role for pin, role in (map(str.split, t["pins"]) if t.get("own") else t["pins"].items())}
            if row.get("common") == "anode":
                self.roles = {pin: {"anode": "cathode", "cathode": "anode"}.get(role, role) for pin, role in self.roles.items()}
            if self.qwiics:
                self.plug_in()
        else:
            self.roles = {split(pin)[0]: self.guess(split(pin)[0]) for pin in self.places}
            self.gives = {pin: volts for pin, volts in self.gives.items() if pin in self.roles}            # only one size of a NodeMCU has the pin VU

    def plug_in(self):
        """Puts the contacts of its sockets for a Qwiic cable among its pins. Inside they are the same as those of its header for power, ground and I2C, if it has some"""
        t, roles, first = self.type, QWIIC, {role: pin for pin, role in reversed(self.roles.items())}
        twins = {contact: first.get(role) for contact, role in QWIIC.items()}
        if self.kind == "board":
            roles = {**QWIIC, "QWIIC_3V3": "supply", "QWIIC_SDA": "io", "QWIIC_SCL": "io"}
            twins.update({"QWIIC_3V3": next((pin for pin, volts in self.gives.items() if volts == 3.3), None), **{"QWIIC_" + pin: pin if pin in self.roles else None for pin in ("SDA", "SCL")}})
            if not twins["QWIIC_3V3"]:
                self.gives = t["gives"] = {**self.gives, "QWIIC_3V3": 3.3}
        self.roles.update(roles)
        t["same"] = {**{contact: pin for contact, pin in twins.items() if pin}, **(t.get("same") or {})}
        t.setdefault("pullups", [pin for pin, role in self.roles.items() if role in ("i2c-sda", "i2c-scl")])            # both makers put them on their boards

    def guess(self, pin):
        t = self.type
        pin = t.get("same", {}).get(pin, pin)
        if self.kind == "breadboard":
            return "contact"
        return {"GND": "ground", "NC": "none"}.get(pin) or ("supply" if pin in self.gives else "power" if pin in t.get("takes", ()) else
                                                            "in" if pin in t.get("other", ()) else "io")

    def pin(self, text):
        """The pin's own name for what people call it: 8, IO8 and SDA are GPIO8. None if there is no such pin. If the pins are counted, PIN11 is the eleventh, and 11 alone is none, because it could be GPIO11 as well."""
        base, place = split(real_row(text) if self.kind == "breadboard" else text)
        if self.numbers and re.fullmatch(r"(PIN)?\d+", base.upper()):
            return self.numbers.get(base.upper().partition("PIN")[2])
        also, number = self.type.get("also", {}), re.sub(r"^(GPIO|GP|IO|G|D)0*(?=\d)", "", base.upper())
        for name in (base, base.upper(), base.lower(), self.type.get("prefix", "") + number):
            name = also.get(name, name)
            if name in self.roles and self.roles[name] != "none":
                full = "%s.%s" % (name, place) if place else name
                return full if not place or full in self.places else None
        if base.upper() == "QWIIC" and self.qwiics and (not place or "QWIIC_GND." + place in self.places):
            return text.upper()                 # all four contacts of a socket, for a cable with two plugs
        return None

    def unknown(self, text):
        """What to say about a pin that isn't there, and what to choose from"""
        both = [name for name in (self.type.get("prefix", "") + text, "PIN" + text) if self.numbers and text.isdigit() and self.pin(name)]
        twins = ["D" + text, "GPIO" + text]
        if text.isdigit() and None not in (pins := [self.pin(name) for name in twins]) and pins[0] != pins[1]:
            return "%s isn't clear for %s. Write %s or %s, which is %s there" % (text, self.id, *twins, pins[1]), twins
        if re.match(r"QWIIC|STEMMA", text, re.I) and not self.qwiics:
            kin = [kind for kind, t in TYPES.items() if t.get("like") == self.row["type"] and self.kind != "board" and has_qwiic(t)]
            words = "With qwiic it says how many it has" if self.type.get("own") else "If this one has, its type is %s. Else take" % " or ".join(kin) if kin else "Take"
            return "%s has no socket for a Qwiic cable. %s%s" % (self.id, words, " a cable with loose ends, and wire %s of the other part to its pins" % listed([*QWIIC]) * (not self.type.get("own"))), kin or self.pins()
        if not both:
            other = self.other_size(lambda there: there.pin(text))
            return "%s has no pin %s%s" % (self.id, text, " with size %s. With size %s it has" % (self.row.get("size"), other) if other else ""), self.pins()
        ways = [name + " for the one with that number in its header, which is %s" % split(self.pin(name))[0] * name.startswith("PIN") for name in both]
        return "%s isn't clear for %s. Write %s" % (text, self.id, " or ".join(ways)), both

    def other_size(self, has):
        """Another size of this board of which that is true, if its sizes differ in their pins, as a micro:bit with crocodile clips and one in a breakout. Or None"""
        sizes = sizes_with_pins(self.row["type"])
        return next((size for size in sizes if size != self.row.get("size") and has(Part({**self.row, "size": size}, 0))), None)

    def pins(self):
        """What to choose from, for an error."""
        if self.kind == "breadboard":
            return ["1t to %dt" % self.type["columns"], "1b to %db" % self.type["columns"]] + ["tp", "tn", "bp", "bn"] * ("rails" in self.type)
        return ["QWIIC"] * bool(self.qwiics) + [pin for pin, role in self.roles.items() if role != "none"]

    def holes(self, bread, first=None, turn=None):
        """Which hole of the breadboard each pin is in: {GND: 3t.a}. None if the part doesn't fit there."""
        first = first or self.row["on"].partition(":")[2]
        turn = self.row.get("turn", 0) if turn is None else turn
        start = next(iter(self.places.values()), None)
        if start is None or self.kind == "breadboard" or first not in bread.places:
            return None
        column, line, holes = int(re.match(r"\d+", first)[0]), COLUMN.index(first[-1]), {}
        for pin, at in self.places.items():
            if not at or pin in self.screws:
                continue
            dx, dy = (at[0] - start[0]) / PITCH, (at[1] - start[1]) / PITCH
            for _ in range(turn // 90):
                dx, dy = -dy, dx
            c, i = column + round(dx), line + round(dy)
            if max(abs(dx - round(dx)), abs(dy - round(dy))) > 0.2 or not 1 <= c <= bread.type["columns"] or COLUMN[i:i + 1] in " " or i < 0:
                return None
            holes[pin] = "%d%s.%s" % (c, "t" if i < 5 else "b", COLUMN[i])
        return holes or None

    def joined(self, holes):
        """Pins that the breadboard would join, because they are in the same strip: [[1, 8], [2, 7]]"""
        strips = collections.defaultdict(list)
        for pin, hole in holes.items():
            strips[hole.partition(".")[0]].append(pin)
        shared = [list(dict.fromkeys(split(pin)[0] for pin in pins)) for pins in strips.values() if len(pins) > 1]
        return [names for names in shared if len(names) > 1]

    def body(self, bread, first, turn, box=None):
        """How the part lies on the breadboard, or a box of it: (x and y of its middle, half its width and depth) in mm"""
        (x0, y0), (x, y, w, d) = next(iter(self.places.values())), box or self.covers[0]
        x, y = x - x0, y - y0
        for _ in range(turn // 90):
            x, y, w, d = -y, x, d, w
        return bread.places[first][0] + x, bread.places[first][1] + y, w, d

    def open(self, parts):
        """Of a breadboard with these parts on it: the holes that take a wire, as [(hole, strip, where it is)], the holes with a pin in them, what the parts cover, and the room for their USB plugs"""
        on = [p for p in parts if p.row.get("on", "").startswith(self.id + ":") and p.holes(self)]
        bodies, cables = [[p.body(self, p.row["on"].partition(":")[2], p.row.get("turn", 0), box) for p in on for box in getattr(p, kind)] for kind in ("covers", "cables")]
        taken = {hole for p in on for hole in p.holes(self).values()}
        return [(hole, split(hole)[0], at) for hole, at in self.places.items() if hole not in taken and all(clear(at, *body) for body in bodies)], taken, bodies, cables

    def fits(self, bread, parts, wires):
        """Free places on the breadboard: for each way to turn the part the best one -> (in words, [{on, turn}]). There it shares no strip and
        lies over no other part, and a hole for a wire is left beside each pin, better several. A place in front of a USB socket comes last."""
        open, taken, bodies, cables = bread.open([p for p in parts.values() if p is not self])
        ends = [end.partition(":") for wire in wires for end in (wire["from"], wire["to"])]
        busy = {split(hole)[0] for hole in taken} | {split(bread.pin(pin) or pin)[0] for id, _, pin in ends if id == bread.id}
        strip_of, room = {hole: strip for hole, strip, _ in open}, collections.Counter(strip for _, strip, _ in open)
        row = sorted((at, hole) for hole, at in bread.places.items())           # from left to right, so that only what is near has to be looked at
        xs = [at[0] for at, _ in row]
        under = lambda box: (hole for at, hole in row[bisect.bisect_left(xs, box[0] - box[2] - 0.6):bisect.bisect_right(xs, box[0] + box[2] + 0.6)] if not clear(at, *box))
        used = busy & room.keys()                               # they have to keep an open hole too
        lines, middle, out = {y for _, y in bread.places.values()}, bread.size[0] / 2, []
        left, isWide = next((SIDES[side][2] for *_, side in self.sockets), None), False
        for turn in sorted((0, 270, 90, 180), key=lambda turn: turn != left):       # a board has its USB socket on the left, a chip its notch (270)
            found = []
            for first in bread.places:
                holes = first[0].isdigit() and self.holes(bread, first, turn)
                strips = {hole.partition(".")[0] for hole in holes.values()} if holes else busy
                isWide = isWide or bool(holes) and {"a", "j"} <= {hole[-1] for hole in holes.values()}
                if not holes or strips & busy or self.joined(holes):
                    continue
                mine, plugs = [[self.body(bread, first, turn, box) for box in some] for some in (self.covers, self.cables)]
                x, y, w, d = mine[0]
                lost = collections.Counter(strip_of[hole] for hole in {*holes.values(), *(hole for box in mine for hole in under(box))} if hole in strip_of)           # open holes that it covers or needs itself
                free = {strip: room[strip] - lost[strip] for strip in strips | (used & lost.keys())}
                if min(free.values()) > 0 and all(apart(a, b, PITCH) for a in mine for b in bodies):
                    tight = not all(apart(a, b, 0) for a in mine for b in cables) or any(True for box in plugs for _ in under(box))
                    # nothing in front of a USB socket, then many free holes, then not over the left or right edge, then few rows covered, then far left
                    found.append((tight, -min(free[strip] for strip in strips), abs(x - middle) + w > middle + 0.5, sum(abs(line - y) < d for line in lines), len(found), first))
            out += [(min(found)[0], {"on": "%s:%s" % (bread.id, min(found)[-1]), "turn": turn})] if found else []
        out = [place for _, place in sorted(out, key=lambda one: one[0])]
        if self.screws >= {pin for pin, at in self.places.items() if at}:
            other = self.other_size(lambda there: not there.screws >= there.places.keys())
            return "Nothing of %s goes into a breadboard. Leave on away, and it lies beside that%s" % (self.id, ". With size %s it goes into one" % other if other else ""), []
        if isWide and not out:
            return "%s is as wide as %s: its pins take the outer holes on both sides, and none beside them stays free. Leave on away, and it lies beside that" % (self.id, bread.id), []
        return ("It fits for example at " + ", or at ".join("%(on)s with turn %(turn)d" % f for f in out) if out else
                "%s has no free place for %s. Without on it lies beside the breadboard" % (bread.id, self.id)), out


def standard(row):
    """What is true of a module or a board of the user's own with sockets for a Qwiic cable, as long as the plan doesn't say it. Qwiic is the one of SparkFun, with 3.3 V. STEMMA QT of Adafruit has the same plug, but whatever has it must take 3 to 5 V"""
    volts = {} if row["type"] == "board" else {"takes": [3, 5]} if re.search(r"adafruit|stemma", row.get("name", ""), re.I) else {"takes": [3, 3.6], "logic": 3.3}
    return {"pins": [], **volts}


def usual(t, setting, size):
    """What a setting of this type is if the plan doesn't say it, or None"""
    rule = t["settings"][setting]
    value = rule[0] if isinstance(rule, list) else rule.get("default")
    return sized(t, value, size)


def is_family(t):
    """Does this type stand for several chips? Then the size of a part says which one it is: a TL072 is of the type lm358"""
    return t.get("chip") in t.get("settings", {}).get("size", ())
