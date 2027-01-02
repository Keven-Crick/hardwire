"""A wiring plan as a circuit: what is joined, how many volts are where, which ways a current can take, and how much goes
through them.

Copyright (c) 2026 Keven Crick. SPDX-License-Identifier: MIT"""
from __future__ import annotations

import collections
import functools
import heapq
import itertools
import math
import re

from .catalogue import TYPES, Part, listed, sized, split
from .schema import problem

CLOSED = 0.01                                                              # ohms of a closed contact
RAIL = re.compile(r"[ADPS]?GND\w*|V(?:CC|DD|SS|EE|IN|BAT|SYS|BUS)\w*[+-]?|(?:V|B|BAT)[+-]|BAT", re.I)        # what makers call a pin for a supply or a ground
PULL = 1e4                                                                 # ohms. As hard as this a board can pull the pins that decide how it starts. Some do it with 10k or 12k, and on others there is only the 45k in the chip
DROP = TYPES["diode"]["drops"]["1N5817"]                                    # of a Schottky diode
GLOWS = 1.8                                                                # volts that a red LED takes, and any other more
CALM = {"resistor", "capacitor", "capacitor-ceramic", "button", "switch", "zener", "fuse"}        # they bring no voltage of their own
PASSIVE = CALM - {"button", "switch"} | {"diode"}                           # and nobody operates these
# What follows is as in static/js/sim/analog-mna.js, so that the virtual board says the same about an LED
GLOW = {"orange": 2, "yellow": 2, "green": 2.2, "blue": 3.1, "white": 3.1}  # volts at 10 mA
INSIDE, PIN, TOO_MUCH = 15, 35, 0.025                                      # ohms in an LED, and of a pin that is high or low; amperes that ruin an LED
DIODES = {"1N5817": (0.1, (0.39, 1, 0.027)), "1N4148": (0.7, (0.733, 0.01, 0.05)), "1N4007": (0.035, (0.92, 1, 0.048))}              # ohms, and the curve of a Link
BEND = 0.0517                                                              # volts that an LED takes more with 2.7 times the current. All of these are as in js/sim/analog-mna.js
# What a signal is called at a module or a chip that only the plan knows. Its other pins can be contacts of a relay or the outputs of a motor driver, and these take what they switch
SIGNAL = re.compile(r"(?:U?[RT]XD?|SDA|SCL|SDI|SDO|SCK|[BMS]?CLK|MOSI|MISO|N?CS|N?SS|CE|DC|DIN?|DOUT?|DQ|DATA|SIG(?:NAL)?|INT|IRQ|N?RST|N?RESET|PWM|TRIG|ECHO|EN|ENABLE|IN|LRC?K?|WS|D(?=\d)|GPIO|IO)[-_]?\d{0,2}", re.I)
SENDS = ("out", "analog", "uart-tx", "spi-miso", "io")              # puts a voltage on its net by itself
HEARS = ("in", "i2c-sda", "i2c-scl", "spi-sck", "spi-mosi", "spi-cs", "uart-rx", "i2s-sck", "i2s-ws")         # takes a signal


def node(end):
    """mcu:GND.2 -> (mcu, GND): the pin as the circuit sees it."""
    id, _, pin = end.partition(":")
    return id, split(pin)[0]


def name(*nodes):
    """GP4 and GP5 of mcu"""
    pins = {}
    for id, pin in nodes:
        pins.setdefault(id, []).append(pin)
    return listed(["%s of %s" % (listed(p), id) for id, p in pins.items()])


def ohms(value):
    """4.7k -> 4700. 0 if that is no resistance."""
    number, unit = re.fullmatch(r"([\d.]+)([a-zA-Z]*)", value).groups()
    return float(number) * {"": 1, "r": 1, "k": 1e3, "m": 1e6}.get(unit.lower(), 0)


def bend(volts):
    """How many volts more a zener diode takes with 2.7 times the current. Below 5 V that is a good deal"""
    return 0.05 + 0.35 / (1 + math.exp(4 * (volts - 5.1)))


def zener(volts, amps):
    """What such a diode holds with this current: its volts with 5 mA, and more with more. The formula is that of analog-mna.js"""
    return volts + bend(volts) * math.log(amps / 0.005) + 5 * (amps - 0.005)


def glow(part, plus, minus):
    """How many volts an LED takes between these two of its pins"""
    return GLOW.get("blue" if part.row["type"] == "rgb-led" and {plus, minus} & {"G", "B"} else part.row.get("color"), GLOWS)          # the green one in an RGB LED is made like the blue one


class Groups:
    """Things that belong together, joined pair by pair, and how many volts lie between them"""

    def __init__(self):
        self.up, self.over = {}, {}                             # one of a group -> the next one on the way to the one that stands for all of it, and how many volts it is above that

    def root(self, a):
        while a in self.up:
            a = self.up[a]
        return a

    def above(self, a):
        """How many volts it is above the one that stands for its group"""
        volts = 0
        while a in self.up:
            volts, a = volts + self.over.get(a, 0), self.up[a]
        return volts

    def join(self, a, b, volts=0):
        """volts: how far b is above a. Two of one group stay as they are"""
        top, other = self.root(a), self.root(b)
        if top != other:
            if volts or self.over:
                self.over[top] = self.above(b) - self.above(a) - volts
            self.up[top] = other


# What lets a current through. key: (its part, a pin, another one). high, low: the nets there. curve: of an LED or a diode, which lead from high to low only: (volts, with so many amperes, how many more with 2.7 times that). stands: (its part, how that has to stand)
Link = collections.namedtuple("Link", "key high low ohms curve stands")
# A way for a current through the link with this key, from a supply or a pin to another one. leds, behind: the keys of the LEDs and the resistors on it. volts: what the LEDs take. left: what is left for resistors. ohms: what these have. alone: about how many mA that makes if nothing else takes any. needs: what has to be so: {(a pin, is it high) or (a part, how it stands), ...}
Row = collections.namedtuple("Row", "key leds behind volts left ohms alone needs")
# What is on at once. rows: a Row for each LED that is. ma: {a key: how many mA go there from high to low, less than 0 if they go the other way}. pins: {a pin: mA}. state: what is so, as needs of a Row
Scene = collections.namedtuple("Scene", "rows ma pins state")
# What a supply gives through resistors, LEDs and diodes. ma: in all. lights: how much of that goes through LEDs. rows: a Row for each of these. ids: of all parts that it goes through, the first one first
Load = collections.namedtuple("Load", "ma lights rows ids")


class Circuit:
    """A complete plan as a circuit. A net is all pins that copper joins. A signal goes on through resistors and level shifters."""

    def __init__(self, plan):
        self.plan, self.parts = plan, {row["id"]: Part(row, i) for i, row in enumerate(plan["parts"])}
        self.nets, self.signals = Groups(), Groups()
        self.levels, self.field, self.shorts, self.apart = {}, {}, [], []       # net -> (volts, the pin it comes from); pin -> its first wire; findings; the pairs of pins that are wired and must not be joined
        copper = []                                             # what joins two pins, and its field
        for part in self.parts.values():
            if "on" in part.row:
                bread = part.row["on"].partition(":")[0]
                holes = part.holes(self.parts[bread])
                part.clash = part.joined(holes)
                copper += [(self.chip_pin("%s:%s" % (part.id, pin)), (bread, split(hole)[0]), part.field + ".on") for pin, hole in holes.items()]
        copper += [(self.chip_pin(wire["from"]), self.chip_pin(wire["to"]), "wires.%d" % i) for i, wire in enumerate(plan["wires"])]
        self.fed_from_outside(copper)
        self.feet = self.standing(copper)
        for part in self.parts.values():
            for pin, role in part.roles.items():
                if role == "ground" or role == "supply" and pin in part.gives:
                    self.levels[part.id, pin] = (round(part.gives[pin] + self.foot(part.id), 3) if role == "supply" else self.feet.get((part.id, pin), 0), (part.id, pin))
        for a, b, field in copper:
            self.field.setdefault(a, field)
            self.field.setdefault(b, field)
        for part in self.parts.values():                        # before the wires, so that a short circuit is at the one that makes it
            for pin, other in part.type.get("same", {}).items():
                if (part.id, pin) in self.field:
                    self.join((part.id, pin), (part.id, other), self.field[part.id, pin])
        for pair in copper:
            self.join(*pair)
        fuses = [(part, *((part.id, pin) for pin in "12")) for part in self.parts.values() if part.row["type"] == "fuse"]
        for _, a, b in fuses * len(fuses):          # until it blows, what is on one side of a fuse is on the other one, too, also through several in a row. But they stay two nets
            self.levels.update({self.nets.root(n): level for n, level in ((a, self.level(b)), (b, self.level(a))) if level and not self.level(n)})
        for part, a, b in fuses:
            self.meet(a, b, part.field, part.id)

        self.supply_nets = {self.nets.root((part.id, pin)) for part in self.parts.values() for pin, role in part.roles.items() if (part.id, pin) in self.field and (role in ("power", "supply") or role == "contact" and "own" in part.type and RAIL.fullmatch(pin))}          # also if nobody knows its volts
        for part in self.parts.values():
            for a, b in part.type.get("links", []) + [["1", "2"]] * (part.row["type"] in ("resistor", "fuse")):
                a, b = (part.id, a), (part.id, b)
                if "links" in part.type or not any(self.level(n) or self.nets.root(n) in self.supply_nets for n in (a, b)):          # a resistor to a supply is a pull-up, or measures it
                    self.signals.join(self.nets.root(a), self.nets.root(b))
        self.links, self.leds = collections.defaultdict(list), {}                           # net -> [what lets a current through there]; the key of an LED -> its link
        self.ways, self.zeners, self.lights = (collections.defaultdict(list) for _ in range(3))               # the same in short: net -> [(part, other net, ohms, volts that are lost)], also through a zener diode, and through an LED
        self.closed, self.power = Groups(), {}                  # nets that closed contacts join
        self.knobs = collections.defaultdict(list)              # net -> [(part, one end, the tap, the other end, ohms)], for each potentiometer on it
        steady = {self.nets.root((part.id, "ADJ")) for part in self.parts.values() if "ADJ" in part.roles}            # an LM317 keeps 1.25 V between there and OUT
        for part in self.parts.values():
            isLED = "anode" in part.roles.values()
            for link in self.linked(part):
                if link.high != link.low and not {link.high, link.low} & steady:
                    self.links[link.high].append(link)
                    self.links[link.low].append(link)
                    if isLED:
                        self.leds[link.key] = link
                if link.curve:                                  # nothing comes back to high
                    (self.zeners if part.row["type"] == "zener" else self.lights if isLED else self.ways)[link.low].append((part.id, link.high, CLOSED, part.drops or link.curve[0]))
                elif "track" not in part.type:
                    self.ways[link.high].append((part.id, link.low, link.ohms, 0))
                    self.ways[link.low].append((part.id, link.high, link.ohms, 0))
                if "closes" in part.type:
                    self.closed.join(link.high, link.low)
            if "track" in part.type:
                track = [self.nets.root((part.id, pin)) for pin in part.type["track"]]
                for net in dict.fromkeys(track):
                    self.knobs[net].append((part.id, *track, ohms(part.row["value"])))
        self.net, self.signal = collections.defaultdict(list), collections.defaultdict(list)
        for n in self.field:
            self.net[self.nets.root(n)].append(n)
            self.signal[self.signals.root(self.nets.root(n))].append(n)
        # a pin that is only plugged into a breadboard, with nothing else in its strip, isn't wired yet
        self.field = {n: field for n, field in self.field.items() if any(m != n and self.parts[m[0]].kind != "breadboard" for m in self.net[self.nets.root(n)])}

    def linked(self, part):
        """All that lets a current through this part: [Link, ...]. A switch has one for each way that it can stand, and a potentiometer stands at the one or the other end"""
        kind, size = part.row["type"], ohms(part.row.get("value", "0")) if part.row["type"] == "resistor" or "track" in part.type else 0
        plus, minus = ([pin for pin, role in part.roles.items() if role == side] for side in ("anode", "cathode"))
        some = [(a, b, INSIDE, (glow(part, a, b), 0.01, BEND), None) for a, b in itertools.product(plus, minus)]
        some += [(a, b, CLOSED, None, None if kind == "fuse" else i) for i, (a, b) in enumerate(part.type.get("closes", ()))]
        if kind == "resistor":
            some = [("1", "2", size, None, None)]
        elif part.drops:
            some = [("A", "K", *sized(part.type, DIODES, part.row.get("size")), None)]
        elif kind == "zener":                                   # from A to K it is a diode like any other
            some = [("A", "K", CLOSED, (0.7, 0.01, BEND), None), ("K", "A", 5, (part.row["volts"], 0.005, bend(part.row["volts"])), None)]
        elif "track" in part.type:
            low, tap, high = part.type["track"]
            some = [(low, tap, CLOSED, None, 0), (tap, high, size, None, 0), (low, tap, size, None, 1), (tap, high, CLOSED, None, 1)]
        return [Link((part.id, a, b), *(self.nets.root((part.id, pin)) for pin in (a, b)), max(r, CLOSED), curve, None if stands is None else (part.id, stands)) for a, b, r, curve, stands in some]

    def fed_from_outside(self, copper):
        """A pin that gives the 5 V of USB and takes a supply as well, such as VIN of an ESP32 DevKit V1, is a power pin like any other if another supply comes to it, also through contacts or a diode"""
        both = [(part, pin) for part in self.parts.values() if isinstance(part.type.get("takes"), dict) for pin in part.gives.keys() & part.type["takes"].keys()]
        nets, diodes = Groups(), [part.id for part in self.parts.values() if part.drops]
        for a, b in [pair for *pair, _ in copper] + [((part.id, a), (part.id, b)) for part in self.parts.values() for a, b in part.type.get("closes", ())] if both else ():
            nets.join(a, b)
        for part, pin in both:
            near = [nets.root((part.id, pin))]
            for net in near:                        # and on to what is behind a diode
                near += {nets.root((id, "A")) for id in diodes if nets.root((id, "K")) == net} - {*near}
            if any((role == "supply" or other.row["type"] in ("battery", "supply")) and nets.root((other.id, its)) in near for other in self.parts.values() if other is not part for its, role in other.roles.items()):        # or its minus, if it is the wrong way round
                part.roles[pin] = "power"

    def standing(self, copper):
        """A battery or a power supply only says how many volts lie between its two ends. So two in a row add up, and one whose plus is on ground gives volts below it -> {a minus or a ground: the volts there}.
        0 V is the ground of a board. Without one it is that of a part that gives a voltage, or of any other but a chip, whose ground can be on such a supply. Else it is the minus where the most pins meet, and the lowest of these"""
        cells = {id: part for id, part in self.parts.items() if part.row["type"] in ("battery", "supply")}
        if not cells:
            return {}
        ends = [(id, "-") for id in cells] + [(id, pin) for id, part in self.parts.items() if id not in cells for pin, role in part.roles.items() if role == "ground"]
        nets, wired, feet, groups = Groups(), {n for *pair, _ in copper for n in pair}, {}, collections.defaultdict(list)
        for a, b in [pair for *pair, _ in copper] + [((id, a), (id, b)) for id, part in self.parts.items() for a, b in part.type.get("same", {}).items()]:
            nets.join(a, b)
        meet = collections.Counter(nets.root(n) for n in wired if self.parts[n[0]].kind != "breadboard")
        meet = {n: meet[nets.root(n)] for n in ends}
        for id, part in cells.items():
            nets.join((id, "-"), (id, "+"), part.gives["+"])
        contacts = [((id, a), (id, b)) for id, part in self.parts.items() if part.row["type"] in ("switch", "button", "fuse") for a, b in part.type["closes"] if {(id, a), (id, b)} <= wired]
        lows, moved = {nets.root((id, "-")) for id in cells}, set()
        for a, b in sorted(contacts, key=lambda pair: not lows & {*map(nets.root, pair)}):        # closed, where nothing else says how high a battery stands. Of a switch only one side
            if a[0] not in moved and nets.root(a) != nets.root(b):
                moved.add(a[0])
                nets.join(a, b)
        for n in ends:
            groups[nets.root(n)].append(n)
        isBoard = lambda n: self.parts[n[0]].kind == "board"
        rank = lambda n: 0 if n[0] in cells else 3 if isBoard(n) else 2 if self.parts[n[0]].gives else int("dip" not in self.parts[n[0]].type)
        for group in groups.values():
            zero = max(group, key=lambda n: (rank(n), meet[n], -nets.above(n)))
            for n in group if any(id in cells for id, _ in group) else ():
                volts = round(nets.above(n) - nets.above(zero), 3)
                if n[0] in cells and (volts or isBoard(zero)) or volts < 0 and not isBoard(n):
                    feet[n] = volts
        return feet

    def join(self, a, b, field):
        self.field.setdefault(a, field)
        self.field.setdefault(b, field)
        gives = lambda volts, n: self.role(n) == "supply" if volts > 0 else self.parts[n[0]].kind == "power" if volts else (self.role(n) == "ground") + (self.parts[n[0]].kind == "board")
        level = max(filter(None, (self.level(a), self.level(b))), key=lambda level: gives(*level), default=None)        # of two with the same volts the one that they come from
        if self.meet(a, b, field):
            self.nets.join(a, b)
            if level:
                self.levels[self.nets.root(a)] = level
        else:
            self.apart.append((a, b))

    def meet(self, a, b, field, fuse=""):
        """May something join the nets of these two pins? If that is wrong, shorts gets to know it. fuse: the one that does it"""
        la, lb = self.level(a), self.level(b)
        if la and lb and la[0] != lb[0]:
            low, high = sorted((la, lb))
            zero, hot = (low, high) if high[0] else (high, low)
            self.shorts.append(problem(field, ("a short circuit%s: %s (%g V) meets %s, which is ground. This can destroy the board" % (fuse and " through " + fuse, name(hot[1]), hot[0], name(zero[1])))
                                       if zero[0] == 0 else "%s two different voltages: %s (%g V) and %s (%g V)%s" % ((fuse + " joins").strip(), name(high[1]), high[0], name(low[1]), low[0], self.way_out(low, high))))
            return False
        if la and lb and la[0] and la[1][0] != lb[1][0] and self.role(la[1]) == self.role(lb[1]) == "supply":            # not the minus of a battery that stands on another one
            self.shorts.append(problem(field, "%s two supplies: %s and %s. Never have both switched on%s" % ((fuse + " joins").strip(), name(la[1]), name(lb[1]), self.way_out(la, lb)), "warning"))
        return True

    def place_for(self, id, volts, source):
        """The pin of this board that takes what the supply of another part gives, behind a diode if USB feeds it with more: a sentence, or nothing. A signal pin feeds no board, and no board feeds itself"""
        t, isSupply = self.parts[id].type, self.role(source) == "supply" and source[0] != id
        for pin, (low, high) in t["takes"].items() if isSupply and isinstance(t.get("takes"), dict) else ():
            behind = volts < t.get("from_usb", {}).get(pin, 0)
            if low <= volts - DROP * behind and volts <= high and pin not in self.parts[id].aside:
                return (". Wire %s to A of a Schottky diode (type diode), and K of that to %s" if behind else ". Wire %s to %s instead") % (name(source), name((id, pin)))
        return ""

    def way_out(self, *sources):
        """What to do instead of joining two sources, each as (volts, pin), if one of them is a board: a sentence, or nothing"""
        boards = [source for source in sources if self.parts[source[1][0]].kind == "board"]
        if len(boards) != 1:
            return ""
        (own, pin), (volts, other) = boards[0], next(source for source in sources if source is not boards[0])
        id, board = pin[0], self.parts[pin[0]].type
        place, left = self.place_for(id, volts, other), volts - DROP     # behind a diode
        if place:
            return place
        convert = "Put a converter to %g V in between" % own
        if volts > own:
            return ". " + convert
        if volts == own or left < 3.3:                              # below that it is no battery that a board could run on
            return ""
        diode = " or, if the regulator of %s still works with %.2g V, a Schottky diode (type diode), A at %s and K at %s" % (id, left, name(other), name(pin))
        return ". With USB plugged in, its %g V would flow back into %s. %s%s" % (own, other[0], convert, diode if board.get("logic", 5) < left else "")

    def islands(self, home):
        """The nets that meet the board, whose ground is home, only at the contacts of a relay. They are a circuit of their own, and need no common ground with it."""
        circuits, switched = Groups(), []
        for part in self.parts.values():
            contacts = {pin for pair in part.type["closes"] for pin in pair} if "isolates" in part.type else ()
            nets = {yes: [self.nets.root((part.id, pin)) for pin in part.roles if ((part.id, pin) in self.field or (part.id, pin) == home) and (pin in contacts) == yes] for yes in (True, False)}
            for some in nets.values() if part.kind != "breadboard" else ():         # its strips have nothing to do with each other
                for a, b in zip(some, some[1:]):
                    circuits.join(a, b)
            switched += nets[True]
        behind = {circuits.root(net) for net in switched} - {circuits.root(self.nets.root(home))}
        return {net for net in self.net if circuits.root(net) in behind}

    def level(self, n):
        """(volts, the pin they come from) if a supply or ground is on the net of this pin, else None"""
        return self.levels.get(self.nets.root(n))

    def fixed(self, n):
        """Does a supply or the ground of a board or a supply decide what is on the net of this pin? The GND of a pump alone is no ground yet."""
        return bool(self.level(n)) and bool(self.level(n)[0] or any(self.role(m) == "ground" and self.parts[m[0]].kind in ("board", "power") for m in self.net.get(self.nets.root(n), ())))

    def rails(self, net, id=None):
        """[(volts, the pin they come from, ((part, net), ...) on the way)] for each supply and ground that is on this net, or gets there when contacts close, the nearest first.
        A potentiometer that is turned all the way is such a contact, too. id: the part that asks. Its own contacts don't count"""
        found, ways, been = [], [((id, net),)], {net}
        for way in ways:                                        # it grows on the way
            at = way[-1][1]
            if at in self.levels:                               # a supply or ground decides alone
                found.append((*self.levels[at], way))
                continue
            near = [(part, other) for part, other, r, lost in self.ways.get(at, ()) if r == CLOSED and not lost]
            near += [(part, other) for part, low, tap, high, _ in self.knobs.get(at, ()) for other in ((low, high) if at == tap else (tap,))]
            for part, other in near:
                if other not in been and all(part != passed for passed, _ in way):      # nobody gets from one side of a switch to the other
                    ways.append((*way, (part, other)))
                    been |= {other} - self.levels.keys()
        return found

    def shorted(self, id, a, b):
        """Two different voltages that meet where this part joins its pins a and b, with nothing in between: (the pin that one comes from, that of the other one, the parts that let them through on the way), or None"""
        for (volts, pin, way), (other, far, back) in itertools.product(*(self.rails(self.nets.root((id, end)), id) for end in (a, b))):
            passed = [part for part, _ in (*way[1:], *back[1:])]
            driven = [self.parts[part].row["type"] for part in (id, *passed) if self.parts[part].kind != "input" and self.parts[part].row["type"] != "fuse"]
            # Two that the circuit itself opens and closes can take turns, and a phototransistor never closes all the way. Ways with a net in common are one way, such as both throws of a switch
            if volts != other and not driven[1:] and driven != ["phototransistor"] and not {net for _, net in way} & {net for _, net in back}:
                return pin, far, passed
        return None

    def role(self, n):
        return self.parts[n[0]].roles[n[1]]

    def with_role(self, nodes, *roles):
        return [n for n in nodes if self.role(n) in roles]

    def users(self, nodes):
        """The pins that make use of a signal. Resistors, shifters and breadboards only pass it on, and an op-amp or a gate only looks at it."""
        return [n for n in nodes if self.parts[n[0]].kind not in ("board", "small", "breadboard") and self.role(n) not in ("power", "ground", "supply", "none") and n[1] not in self.parts[n[0]].type.get("listens", ()) and ("track" not in self.parts[n[0]].type or self.divides(n))]

    def divides(self, n):
        """Does this pin of a potentiometer give a voltage of its own? Only its tap does, and only if something comes to both ends. Else it is no more than a resistor"""
        low, tap, high = self.parts[n[0]].type["track"]
        return n[1] == tap and all((n[0], end) in self.field and self.arrives((n[0], end), path=(n[0],)) for end in (low, high))

    def chip_pin(self, end):
        """The pin that this end of a wire is at. SDA of a Feather and QWIIC_SDA in its socket are one pin of the chip, and so are all such pairs of a sensor"""
        id, pin = node(end)
        part = self.parts[id]
        return id, part.type["same"][pin] if (part.roles.get(pin) == "io" or part.kind != "board") and pin in part.type.get("same", ()) else pin

    def board_pin(self, n):
        """The pin of a board that this pin is connected to, or None"""
        return next(iter(self.with_role(self.signal[self.signals.root(self.nets.root(n))], "io")), None) if n in self.field else None

    @functools.cached_property
    def below(self):
        """This circuit upside down, or None if nothing in it is below ground"""
        return Below(self) if min(self.feet.values(), default=0) < 0 else None

    @functools.cached_property
    def half_open(self):
        """The ids of the transistors that never close all the way. One does if a pin switches it, also through another one that does, and if nothing but contacts is between its E or S and a supply or ground. In an amplifier it never does, and with the load at E or S it only follows its base"""
        legs = {id: "BEC" if "B" in part.roles else "GSD" for id, part in self.parts.items() if part.row["type"] in ("transistor", "mosfet")}
        open = [*legs, *(id for id, part in self.parts.items() if part.row["type"] == "phototransistor")]

        def closes(id):
            by = self.signal.get(self.signals.root(self.nets.root((id, legs[id][0]))), ())
            held = any(self.role(n) in ("io", "out") or n[0] in legs and n[0] not in open and n[1] == legs[n[0]][2] for n in by) and self.arrives((id, legs[id][1]), path=(*open,))
            return held and held[3] < 1 and self.role(held[1]) in ("supply", "ground")
        while closed := [id for id in open if id in legs and closes(id)]:           # with each one that does, the next one can
            open = [id for id in open if id not in closed]
        return open

    def pushes(self, n, high):
        """The volts that a pin gives while it is high, or low. An NE555 loses 1.4 V"""
        return self.logic(n) - 1.4 * (self.parts[n[0]].row["type"] == "ne555") if high else self.foot(n[0])

    def ends(self, net, down, shut, but):
        """Where a current can come from that gets to this net, or go to from there if down: [(volts, ohms, what has to be so, ((a key, the net behind it), ...) on the way), ...] for each supply, ground and pin. Of several ways it takes the one that costs the fewest volts. shut: parts that let nothing through. but: nets that it can't pass"""
        heap, been, found = [(0, 0, net, frozenset(), ())], collections.defaultdict(list, {net: [frozenset()] for net in but}), []
        while heap:
            lost, r, at, needs, way = heapq.heappop(heap)
            if len(been[at]) > 7 or any(before <= needs for before in been[at]):            # there is a better way, which needs no more. Eight to one net are enough: with many switches in a row there would be thousands
                continue
            been[at].append(needs)
            if at in self.levels:                               # a supply or ground decides alone
                found.append((self.levels[at][0] + (lost if down else -lost), r, needs, way))
                continue
            found += [(self.pushes(n, not down) + (lost if down else -lost), r, needs | {(n, not down)}, way) for n in self.net.get(at, ()) if (self.role(n) in SENDS or self.bridges(n)) and self.logic(n)]
            for link in self.links.get(at, ()):
                if link.key[0] not in shut and not (link.curve and at != (link.high if down else link.low)):
                    volts, size = (lost + link.curve[0], r) if link.curve else (lost, r + link.ohms)
                    other = link.low if at == link.high else link.high
                    heapq.heappush(heap, (volts, size, other, needs | {link.stands} - {None}, (*way, (link.key, other))))
        return found

    def rows(self, link, shut=()):
        """All ways on which a current can go through this link from high to low: [Row, ...]"""
        found = []
        for top, r, high, before in self.ends(link.high, False, shut, {link.low}):
            for bottom, more, low, after in self.ends(link.low, True, shut, {link.high, *(net for _, net in before)}):
                keys, needs = [*(key for key, _ in reversed(before)), link.key, *(key for key, _ in after)], (high | low | {link.stands}) - {None}
                leds, left, rest = tuple(key for key in keys if key in self.leds), top - bottom - (link.curve[0] if link.curve else 0), 0 if link.curve else link.ohms
                if left > -0.5 * len(leds) and len(dict(needs)) == len(needs):           # with half a volt less an LED gets a hundredth of a mA. And nothing stands in two ways at once
                    behind, volts = frozenset(key for key in keys if self.parts[key[0]].row["type"] == "resistor"), sum(self.leds[key].curve[0] for key in leds)
                    found.append(Row(link.key, leds, behind, volts, left, r + more, 1e3 * left / (r + more + rest + INSIDE + PIN * any(isinstance(n, tuple) for n, _ in needs)), needs))
        return found

    @functools.cached_property
    def lit(self):
        """The ways for a current through each LED, in the order of the plan. Of each the one that lets most through is the last"""
        return [row for link in self.leds.values() for row in sorted(self.rows(link), key=lambda row: row.alone)]

    def currents(self, state, link):
        """How many mA go through all that hangs together with this link, and through the pins there, while this is so and nothing else: (ma, pins) of a Scene. state: as needs of a Row.
        It is nodal analysis with Newton's method, as in js/sim/analog-mna.js: each LED and each diode counts as a voltage with a resistor, which are right for the current that came out before"""
        nets, links = [link.high, link.low], {link.key: link}
        for net in nets:                                        # it grows on the way
            for one in self.links.get(net, ()) if net not in self.levels else ():
                if not one.stands or one.stands in state:
                    links[one.key] = one
                    nets += [end for end in (one.high, one.low) if end not in nets]
        at = {net: i for i, net in enumerate(nets)}
        held = {n: (at[self.nets.root(n)], self.pushes(n, high), CLOSED if self.bridges(n) else PIN) for n, high in state if isinstance(n, tuple) and self.nets.root(n) in at}
        fixed = [*held.values(), *((at[net], self.levels[net][0], 1e-9) for net in nets if net in self.levels)]

        def reached(down):
            """The nets that a current can get to from a supply or a pin, or from which it can get to one if not down"""
            found = [nets[i] for i, *_ in fixed]
            for net in found:
                for one in self.links.get(net, ()):
                    if one.key in links and not (one.curve and net != (one.high if down else one.low)):
                        found += [end for end in (one.high, one.low) if end not in found]
            return {*found}
        fed, drained = reached(True), reached(False)            # most LEDs of a matrix are off, and without them it takes a tenth of the time
        links = {key: one for key, one in links.items() if not one.curve or one.high in fed and one.low in drained}
        amps = dict.fromkeys(links, 0.01)
        for _ in range(99):
            rows, bent = [[1e-12 * (i == k) for k in range(len(nets) + 1)] for i in range(len(nets))], {}              # so a net that nothing holds gets an answer, too
            for i, volts, r in fixed:
                rows[i][i] += 1 / r
                rows[i][-1] += volts / r
            for key, one in links.items():
                a, b, r, lost = at[one.high], at[one.low], one.ohms, 0
                if one.curve:
                    volts, usual, more = one.curve
                    r, lost = r + more / amps[key], volts + more * (math.log(amps[key] / usual) - 1) - r * usual
                bent[key] = a, b, r, lost
                for i, k, volts in (a, b, lost), (b, a, -lost):
                    rows[i][i] += 1 / r
                    rows[i][k] -= 1 / r
                    rows[i][-1] += volts / r
            for i, row in enumerate(rows):                      # Gauss and Jordan
                row[:] = [x / row[i] for x in row]
                for other in rows:
                    if other is not row and other[i]:
                        other[:] = [x - other[i] * y for x, y in zip(other, row)]
            was, amps = amps, {key: (rows[a][-1] - rows[b][-1] - lost) / r for key, (a, b, r, lost) in bent.items()}
            amps.update({key: max(amps[key], 0.1 * was[key], 1e-12) for key, one in links.items() if one.curve})          # nothing goes back through an LED
            if all(abs(amps[key] - was[key]) < 1e-4 * abs(was[key]) + 1e-9 for key in amps):
                break
        return {key: 1e3 * one for key, one in amps.items()}, {n: 1e3 * abs(volts - rows[i][-1]) / r for n, (i, volts, r) in held.items()}

    @functools.cached_property
    def scenes(self):
        """What is on at once, for each pin and each transistor that LEDs hang at: [Scene, ...]. Of LEDs at different pins or transistors nobody knows if they ever are. But those in one part that share a pin of it are, such as the colours of an RGB LED. Behind a transistor that never closes all the way it says 0 mA, because how much that lets through isn't worked out here"""
        best = {row.key: row for row in self.lit}
        asked, found, seen = [(row.needs, row.key) for row in (*best.values(), *self.lit)], [], set()
        for id in dict.fromkeys(id for id, *_ in best):
            for pin in min((dict.fromkeys(key[i] for key in best if key[0] == id) for i in (2, 1)), key=len):            # its cathodes or its anodes, whatever it has fewer of
                rows = [row for row in best.values() if row.key[0] == id and pin in row.key[1:]]
                state = frozenset().union(*(row.needs for row in rows))
                asked += [(state, row.key) for row in self.lit if row.needs <= state] * (len(dict(state)) == len(state))
        for state, key in asked:
            if (state, key) not in seen:
                ma, pins = self.currents(state, self.leds[key])
                rows = {row.key: row for row in self.lit if row.needs <= state and row.key in ma}
                seen |= {(state, key) for key in rows}
                if {id for id, _ in state} & {*self.half_open}:
                    ma, pins = dict.fromkeys(ma, 0), {}
                found.append(Scene([*rows.values()], ma, pins, state))
        return found

    @functools.cached_property
    def flows(self):
        """What goes through resistors, LEDs and diodes: {what is so, as needs of a Row: {a key: mA, as in a Scene}}. First what always flows, and then that together with what a pin, a contact or a transistor switches on. Of two of them nobody knows if they are ever on together.
        What gets far too much, such as an LED without a resistor or anything in a short circuit, counts as nothing: that is wrong in itself, and other rules say so"""
        flows, scenes, on = collections.defaultdict(dict, {frozenset(): {}}), self.scenes, Driven(self)
        ruins = lambda key: 1e3 * TOO_MUCH if key in self.leds else 10 * self.parts[key[0]].carries if self.parts[key[0]].drops else 200 if self.parts[key[0]].row["type"] == "zener" else 3e4
        settle = lambda state, ma: flows[state].update(dict.fromkeys(ma, 0) if any(abs(one) > ruins(key) for key, one in ma.items()) else ma)

        def ask(state, link):
            if link.key not in flows[state]:
                settle(state, {link.key: 0, **on.currents(state, link)[0]})
        for link in (link for nets in self.supplies.values() for net in nets for link in self.links.get(net, ()) if not link.stands and "closes" not in self.parts[link.key[0]].type):              # what is behind a fuse has the same volts, or that is a short circuit
            ask(frozenset(), link)
        for scene in scenes:
            settle(scene.state, scene.ma)
        for state, row in itertools.product([*flows], self.lit):                    # what has only the supply in common, such as the segments of a digit
            if row.needs and row.needs <= state:
                ask(state, self.leds[row.key])
        volts, still = [0, *(volts for volts, _ in self.levels.values())], {*self.half_open, *(id for id, part in self.parts.items() if part.row["type"] == "ne555")}
        gives = [self.parts[id].type["gives"][pin] for id, pin in self.supplies]
        little = min([*(most for _, most in filter(lambda one: isinstance(one, list), gives)), *(part.carries for part in self.parts.values() if part.carries)], default=math.inf) / 20
        for link in (self.linked(part)[0] for part in self.parts.values() if part.row["type"] == "resistor"):
            for row in (row for one in (link, link._replace(high=link.low, low=link.high)) for row in on.rows(one, still)) if 1e3 * (max(volts) - min(volts)) > little * link.ohms else ():
                if row.needs and not any(isinstance(n, tuple) for n, _ in row.needs):
                    ask(row.needs, link)
        return {state: {**flows[frozenset()], **ma} for state, ma in flows.items()}

    @functools.cached_property
    def supplies(self):
        """{a supply pin: [the nets that have its volts, ...]}, also behind a fuse. Nothing that lies below ground"""
        found = collections.defaultdict(list)
        for net, (volts, n) in self.levels.items():
            if volts > 0 and self.role(n) == "supply":
                found[n].append(net)
        return found

    @functools.cached_property
    def drawn(self):
        """What goes out of each supply pin through resistors, LEDs and diodes: {the pin: a Load}"""
        loads = {n: self.heaviest(nets, lambda ma, nets=nets: -sum(self.into(net, ma) for net in nets)) for n, nets in self.supplies.items()}
        return {n: load for n, load in loads.items() if load.ids}

    def into(self, net, ma, but=None):
        """How many mA of such a flow come into this net. but: a part that doesn't count"""
        return sum(ma.get(key, 0) * (1 if link.low == net else -1) for key, link in {link.key: link for link in self.links.get(net, ())}.items() if key[0] != but)

    def heaviest(self, nets, count):
        """The Load of that flow where the most goes through, and what takes it, from these nets on. count: how much of {a key: mA} that is"""
        state, ma = max(self.flows.items(), key=lambda flow: count(flow[1]))
        total, ways, near = count(ma), {}, [*nets]
        most = max((abs(ma.get(link.key, 0)) for net in nets for link in self.links.get(net, ())), default=0)
        for net in near if total > 0.01 else ():                # it grows on the way
            for link in self.links.get(net, ()):
                if abs(ma.get(link.key, 0)) > 0.01 * most and link.key not in ways:
                    ways[link.key] = link
                    near += [end for end in (link.high, link.low) if end not in near and end not in self.levels]
        rows = [row for row in self.lit if row.needs <= state and row.key in ways]
        return Load(total, sum(ma[leds[0]] for leds in {row.leds for row in rows}), rows, list(dict.fromkeys(id for id, *_ in ways)))

    def reach(self, nets, along, shut=()):
        """All nets that these are joined with by contacts that are closed, fuses, diodes and a few ohms. along: from plus on, the way that the current goes. Else from ground back. shut: the keys of links that let nothing through"""
        found = [*nets]
        for net in found:                                       # it grows on the way
            for link in self.links.get(net, ()):
                other, part = link.low if net == link.high else link.high, self.parts[link.key[0]]
                isBlocked = link.key in shut or link.ohms > 10 or part.row["type"] == "zener" or "track" in part.type or link.curve and net != (link.high if along else link.low)
                if not isBlocked and other not in found and (other not in self.levels or (self.levels[other][0] > 0) == along):
                    found.append(other)
        return found

    def poles(self, source, shut=()):
        """(the nets that get plus from this supply pin, those whose current goes back to its ground)"""
        ground = {self.nets.root((source[0], pin)) for pin, role in self.parts[source[0]].roles.items() if role == "ground"}
        return {*self.reach([self.nets.root(source)], True, shut)}, {*self.reach(ground, False, shut)}

    def past(self, part, source, shut=frozenset()):
        """What only this part joins with a supply pin, for each way that it can stand: [(the nets that get their plus through it, those whose current goes back through it), ...]"""
        keys = {link.key: None for link in self.linked(part)}
        high, low = self.poles(source, shut | keys.keys())
        return [(plus - high, minus - low) for plus, minus in (self.poles(source, shut | keys.keys() - {key}) for key in keys)]

    @functools.cached_property
    def stands(self):
        """For each way that all changeover switches and relays can stand together the keys of the links that are open then. What hangs on one side of a switch is never on together with the other side. With more than four of them nobody looks at each way, and nothing counts as open"""
        both = [[link.key for link in self.linked(part)] for part in self.parts.values() if len(part.type.get("closes", ())) > 1 and all((part.id, pin) in self.field for pair in part.type["closes"] for pin in pair)]
        return [frozenset(key for keys, on in zip(both, some) for key in keys if key != on) for some in itertools.product(*both)] if len(both) < 5 else [frozenset()]

    def foot(self, id):
        """At how many volts a part has its ground. Less than 0 for an op-amp with a supply below ground"""
        return min((self.feet.get((id, pin), 0) for pin, role in self.parts[id].roles.items() if role == "ground"), default=0)

    def feed(self, n):
        """The power pin that sets how high the signals at this pin are, or None"""
        feeds = [pin for pin, role in self.parts[n[0]].roles.items() if role == "power"]
        return (n[0], next((pin for pin in feeds if n[1].startswith(pin)), feeds[0])) if feeds else None     # HV1 belongs to HV

    def bridges(self, n):
        """Is this an output of an H-bridge, for a motor or a speaker? It has the volts of its supply, whatever the signals of this part have"""
        return self.role(n) == "contact" and "bridge" in self.parts[n[0]].type

    def logic(self, n):
        """Voltage of a high signal at this pin, or None while its part has no power."""
        part, feed = self.parts[n[0]], self.feed(n)
        if self.bridges(n):
            feed = n[0], part.type["bridge"]
        elif "logic" in part.type or n[1] in part.type.get("levels", ()):
            return part.type.get("levels", {}).get(n[1]) or part.type["logic"]
        return (feed and self.powered(feed) or [None])[0]

    def powered(self, n):
        """(volts, the pin they come from) at a power pin, also behind a switch, a resistor or a diode, or None"""
        if n not in self.power:
            self.power[n] = None                                # for as long as it takes, in case two parts feed each other
            level = self.level(n)
            got = level or self.arrives(n)
            if level or got and (self.role(got[1]) == "supply" or got[2] == "sends it"):               # only ground behind a resistor or a contact means no power, and not the wrong way round
                self.power[n] = got[:2]
        return self.power[n]

    def limit(self, n):
        """The most volts that this pin can take, or None"""
        part, role = self.parts[n[0]], self.role(n)
        if role == "io" or role == "contact" and "logic" in part.type and part.type.get("own") and SIGNAL.fullmatch(n[1]):
            return 5.5 if n[1] in part.type.get("tolerant", ()) and not self.measures(n) else part.type["levels"][n[1]] + 0.3 if n[1] in part.type.get("levels", ()) else part.type.get("max")
        most = (part.type["levels"][n[1]] + 0.3 if n[1] in part.type.get("levels", ()) else part.type.get("max")) if role in HEARS else None
        return min(most, (self.logic(n) or most) + 0.5) if most and "high" in part.type else most                # above its own supply, a logic chip lets the current in

    def measures(self, n):
        """Is this pin of a board there to measure a voltage? It is, if that comes from an analog output, a knob or a phototransistor, or if resistors divide one that stays. A button can lead 5 V of the board to a pin over such resistors, too, and that is only high or low.
        ST: a pin that takes 5 V is joined with the supply of the chip over a diode while it measures, and then it takes no more than that"""
        if n[1] not in self.parts[n[0]].type.get("analog", ()):
            return False
        net, nodes = self.nets.root(n), self.signal[self.signals.root(self.nets.root(n))]
        if self.with_role(nodes, "analog") or any(self.parts[id].row["type"] == "phototransistor" for id, _ in nodes):
            return True
        got, side = self.arrives(n), lambda sign: lambda net: net in self.levels and bool(self.levels[net][0]) == sign
        return bool(got and self.level(got[1]) and self.between(net, side(False)) and (got[1][0] != n[0] or self.between(net, side(True))))

    def can_take(self, n):
        """The same as limit() in words"""
        return "%g V%s" % (self.limit(n), " while it measures" * (n[1] in self.parts[n[0]].type.get("tolerant", ()) and self.measures(n)))

    def drives(self, n, net):
        """[(volts, pin, what it does, ohms)] for each pin on this net that puts a voltage on it by itself, as pin n sees it"""
        out = [(*self.levels[net], "is wired to it", 0)] if net in self.levels else []
        for m in self.net.get(net, ()):
            role = self.role(m)
            # the lines of I2C are only ever pulled low, so a board doesn't put its own voltage on them
            sends = role in SENDS and not (role == "io" and self.role(n).startswith("i2c")) or self.bridges(m)
            if m != n and (sends or m[1] in self.parts[m[0]].type.get("pullups", ())) and self.logic(m):
                out.append((self.logic(m), m, "sends it" if sends else "is pulled up to it", 0 if sends else 1e4))
        return out

    def arrives(self, n, net=None, been=None, path=(), idle=False):
        """The most that the rest of the circuit can put on the net of pin n: (volts, the pin they come from, how they get here, ohms on the way),
        or None. Resistors divide a voltage, and a zener diode holds what comes through them. A contact counts as closed if that makes it higher, and so does a diode. idle: while no transistor lets anything through, and also what comes through an LED."""
        net, been = net or self.nets.root(n), set() if been is None else been
        if net in self.levels and path:
            return (*self.levels[net], "is wired to it", 0)     # a supply or ground decides alone
        direct = max(self.drives(n, net), default=None)
        if net in self.levels:
            return direct
        been.add(net)
        far, turns = [], [self.turned(n, net, been, path, idle, *knob) for knob in self.knobs.get(net, ()) if knob[0] not in path]
        ways = [way for way in self.ways.get(net, ()) if not (idle and self.parts[way[0]].row["type"] == "transistor")] + self.zeners.get(net, []) + idle * self.lights.get(net, [])
        for id, other, r, lost in ways:                         # a relay or switch can't be passed from one side to the other
            got = other not in been and id not in path and self.arrives(n, other, been, (*path, id), idle)
            if got and (got[0] > lost or not lost):
                how = "%s and %s" % (got[2], id) if "through" in got[2] else "comes through %s" % id
                far.append((r == CLOSED, round(lost - got[0], 3), r + got[3], got[1], how))
        got = max(filter(None, (direct, highest(far, turns))), key=lambda got: got[0], default=None)       # the direct one if they are equal
        held = got and got[3] >= 1 and self.held(net, path)                                 # against a supply it can do nothing
        if not held or got[0] <= held[0]:
            return got
        low, high = 0.005, (got[0] - held[0]) / got[3]
        while high > 1.001 * low:                               # how many amps the resistors let through
            amps = (low + high) / 2
            low, high = (amps, high) if self.held(net, path, amps)[0] + amps * got[3] < got[0] else (low, amps)
        return (round(self.held(net, path, low)[0], 2), *got[1:])

    def turned(self, n, net, been, path, idle, id, low, tap, high, r):
        """What comes to this net through a potentiometer, for its tap at the one end and at the other: [[a way as in arrives(), ...], [...]]"""
        got = {other: self.arrives(n, other, been, (*path, id), idle) for other in dict.fromkeys((tap, low, high)) if other != net and other not in been}
        way = lambda some, more: (False, -some[0], max(some[3], CLOSED) + more, some[1], "%s and %s" % (some[2], id) if "through" in some[2] else "comes through %s" % id)
        found = []
        for end, away in ((low, high), (high, low)):
            near = [got[other] for other in dict.fromkeys((tap, end)) if got.get(other)]             # these are one net then, and the whole resistor lies between them and the other end
            if net in (tap, end):
                found.append([way(some, 0) for some in near] + [way(got[away], r) for _ in (1,) if got.get(away) and away not in (tap, end)])
            else:
                found.append([way(some, r) for some in [mixed([(False, -some[0], max(some[3], CLOSED), some[1], some[2]) for some in near])] if some])
        return found

    def between(self, net, ends, been=()):
        """[least, most] ohms from this net to those where ends(net) is true, through resistors and potentiometers, side by side and one behind the other. None if there is no way"""
        ways = [(other, r, r) for id, other, r, _ in self.ways.get(net, ()) if self.parts[id].row["type"] == "resistor"]
        ways += [(other, 0, size) for id, *track, size in self.knobs.get(net, ()) for other in dict.fromkeys(track) if other != net]
        found = []
        for other, least, most in ways:
            rest = (0, 0) if ends(other) else self.between(other, ends, (*been, net)) if other not in self.levels and other not in been else None
            if rest:
                found.append((least + rest[0], most + rest[1]))
        return [1 / sum(1 / max(way[i], CLOSED) for way in found) for i in (0, 1)] if found else None

    def held(self, net, but=(), amps=0.005):
        """How high this net can get until zener diodes lead the rest to ground: (volts, their ids), or None. In a row they add up. but: these don't count. amps: what goes through them"""
        ways, been = sorted((0, at, ()) for at, (volts, _) in self.levels.items() if not volts) if net in self.zeners else [], set()
        while ways:
            volts, at, ids = heapq.heappop(ways)                # the lowest first
            if at == net:
                return (volts, ids) if ids else None
            if at not in been and not (ids and at in self.levels):
                been.add(at)
                for id, other, _, lost in self.zeners.get(at, ()):
                    if id not in but:
                        heapq.heappush(ways, (volts + (zener(lost, amps) if lost >= 1 else lost), other, (id, *ids)))
        return None

    def rests(self, n, sent=False):
        """Is there nothing but resistors, switches and diodes between pin n and the supplies and ground? Then what arrives() says is the voltage that stays there.
        A signal changes it, and so does a transistor, a chip, a light or a motor, but nothing that only listens. sent: signals are fine, too, as long as arrives() knows how high they get"""
        calm = lambda id, pin: (id == n[0] or self.parts[id].kind == "breadboard" or self.parts[id].row["type"] in CALM or "track" in self.parts[id].type or self.parts[id].drops and pin == "K"
                                or pin in self.parts[id].type.get("listens", ()) or sent and self.role((id, pin)) != "contact" and self.logic((id, pin)))
        nets = [self.nets.root(n)]
        for net in nets:                                        # it grows on the way
            if net not in self.levels:
                if not all(calm(*m) for m in self.net.get(net, ())):
                    return False
                nets += [other for other in (*(way[1] for way in (*self.ways.get(net, ()), *self.zeners.get(net, ()))), *(end for _, *track, _ in self.knobs.get(net, ()) for end in track)) if other not in nets]
        return True

    def leads_below(self, n):
        """Does anything lead from pin n to a supply below ground, also through a transistor, a motor or a part that nobody knows? Then it can get below 0 V. Its own part doesn't count, and no board is below ground"""
        nets = [self.nets.root(n)]
        for net in nets if self.below else ():                  # it grows on the way
            if net not in self.levels:
                near = {id for id, _ in self.net.get(net, ()) if id != n[0] and self.parts[id].kind not in ("board", "breadboard")}
                nets += {self.nets.root((id, pin)) for id in near for pin in self.parts[id].roles} - {*nets}
        return any(self.levels[net][0] < 0 for net in nets if net in self.levels)

    def base(self, n, type):
        """The transistor of this type whose B is on the net of pin n, and the volts at its E, if that is on a supply or ground: (its id, volts), or None"""
        bases = [id for id, pin in self.net.get(self.nets.root(n), ()) if pin == "B" and self.parts[id].row["type"] == "transistor" and self.parts[id].higher[0] == ("C" if type == "NPN" else "E")]
        return next(((id, self.level((id, "E"))[0]) for id in bases if self.level((id, "E"))), None)


    def held_back(self, n):
        """What keeps this pin of a board from the level that it needs while the board starts, when nothing drives it yet: the ids of the resistors that lead it the other way, and of the transistor whose B they end at.
        [] if a wire alone does that. None if nothing does, if the pull of the board wins, or if nobody knows, because an output, a module or a supply behind a contact or a diode can hold the pin where it has to be"""
        t = self.parts[n[0]].type
        want, plus = t.get("at_start", {}).get(n[1]), 0.75 * t.get("logic", 0)              # a pin is surely high above three quarters of the supply, and low below one
        ends, been = {}, set()                                  # low or high -> (ohms, ids) of the shortest way there through resistors alone
        ways = [(0, (), self.nets.root(n), True)] if want else []
        while ways:
            ohms, ids, at, isSure = heapq.heappop(ways)
            if (at, isSure) in been:
                continue
            been.add((at, isSure))
            if at in self.levels:
                level = "low" if self.levels[at][0] <= 0 else "high" if self.levels[at][0] >= plus else None
                if isSure:
                    ends.setdefault(level, (ohms, ids))
                elif level == want:
                    return None
                continue
            if any(self.role(m) in SENDS or self.role(m) == "contact" and self.parts[m[0]].type.get("own") for m in self.net.get(at, ()) if m[0] != n[0]):
                return None
            low, high = self.base(at, "NPN"), self.base(at, "PNP")              # a base stays near its E
            if isSure and (low and low[1] <= 0 or high and high[1] >= plus):
                ends.setdefault("low" if low else "high", (ohms, (*ids, (low or high)[0])))
            for id, other, r, _ in self.ways.get(at, ()):
                heapq.heappush(ways, (ohms + r, (*ids, id), other, isSure and self.parts[id].row["type"] == "resistor"))
        against, along = ends.get("low" if want == "high" else "high"), ends.get(want)
        return [*against[1]] if against and against[0] < 3 / (1 / PULL + (1 / max(along[0], CLOSED) if along else 0)) else None


class Below(Circuit):
    """A circuit upside down: each of its voltages is the negative one. So arrives() says how far below ground a pin can get"""

    def __init__(self, c):
        self.__dict__.update(c.__dict__)
        self.levels = {net: (-volts, pin) for net, (volts, pin) in c.levels.items()}
        self.ways = {net: [way for way in ways if not way[3]] for net, ways in c.ways.items()}          # not through diodes
        self.zeners, self.lights = {}, {}

    def drives(self, n, net):
        out = [(*self.levels[net], "is wired to it", 0)] if net in self.levels else []
        return out + [(-self.foot(m[0]), m, "pulls it down", 0) for m in self.net.get(net, ()) if m != n and self.foot(m[0]) < 0 and self.role(m) in ("out", "analog", "uart-tx", "spi-miso", "i2c-sda", "i2c-scl")]


class Unplugged(Circuit):
    """The circuit while no USB cable is in this board. usb: its pins that have their volts from there. Now they give nothing, or what comes in at another pin of the board. source: (volts, the pin) that the board runs from now, or None"""

    def __init__(self, c, board):
        self.__dict__.update(c.__dict__)
        self.usb = {(board.id, pin): other for pin, other in board.type["without_usb"].items() if board.roles.get(pin) == "supply"}
        self.power, self.levels = {}, {net: level for net, level in c.levels.items() if level[1] not in self.usb}
        socket = lambda m: c.role(m) == "contact" and c.parts[m[0]].type.get("own")                # nobody here knows what comes in there
        for n, other in self.usb.items():
            beside = next(((c.level(n)[0], m) for m in c.net.get(c.nets.root(n), ()) if m not in self.usb and (c.role(m) == "supply" or socket(m))), None)            # another supply at the same pin
            level = beside or other and self.powered((board.id, other))
            self.levels.update({net: level for net, (_, source) in c.levels.items() if level and source == n})
        inlets = [(board.id, pin) for pin in board.type["takes"] if pin not in board.aside]
        self.source = next((got for got in map(self.powered, inlets) if got and got[0] > 0 and got[1][0] != board.id), None)


class Driven(Circuit):
    """The circuit while its transistors are on: the B of each one is 0.7 V away from its E then. bases: {the net of such a B: the volts there}"""

    def __init__(self, c):
        self.__dict__.update(c.__dict__)
        some = [(c.nets.root((id, "B")), part, c.level((id, "E"))) for id, part in c.parts.items() if part.row["type"] == "transistor" and c.level((id, "E")) and not c.level((id, "B"))]
        self.bases = {net: (level[0] + (0.7 if part.higher[0] == "C" else -0.7), (part.id, "B")) for net, part, level in some}
        self.levels = {**c.levels, **self.bases}

    def fed(self, id):
        """The most that gets to the base of this transistor through resistors, or out of it in a PNP, with every pin and every contact on that helps: (mA, how many mA of it others lead away, the ids of these, [a Row for each way, the best one first]).
        None if nobody knows it, because something else is there as well, such as the output of a chip, a capacitor or another transistor that leads on to a load"""
        base, isNPN, nets = self.nets.root((id, "B")), self.parts[id].higher[0] == "C", [self.nets.root((id, "B"))]

        def known(m):
            part, role = self.parts[m[0]], self.role(m)
            if part.row["type"] in ("transistor", "mosfet", "capacitor", "capacitor-ceramic"):          # each other end of it is at a supply or ground
                return m[1] in "BG" or all(self.fixed((part.id, pin)) for pin in part.roles if pin not in "BG" and self.nets.root((part.id, pin)) != self.nets.root(m))
            return part.kind == "breadboard" or part.row["type"] in CALM | PASSIVE or "track" in part.type or role in ("anode", "cathode", *HEARS) or role in SENDS and bool(self.logic(m))
        for net in nets:                                        # it grows on the way
            if net != base and net in self.levels:
                if not self.fixed(net):
                    return None
            elif not all(map(known, self.net.get(net, ()))):
                return None
            else:
                nets += [end for link in self.links.get(net, ()) for end in (link.high, link.low) if end not in nets]
        ways = []
        for link in self.links.get(base, ()):
            isTurned = (link.low if isNPN else link.high) != base
            rows = self.rows(link._replace(high=link.low, low=link.high) if isTurned else link) if not (isTurned and link.curve) else ()
            ways += [max(rows, key=lambda row: row.alone)] if rows else []
        ways.sort(key=lambda row: -row.alone)
        together, best = frozenset().union(*(row.needs for row in ways)), (-math.inf, 0, [], ways)
        for state in [together] if len(dict(together)) == len(together) else [row.needs for row in ways]:                # a switch can't stand in two ways
            flows = {link.key: self.into(base, {link.key: self.currents(state, link)[0].get(link.key, 0)}) * (1 if isNPN else -1) for link in self.links.get(base, ()) if not link.stands or link.stands in state}
            away = {key[0]: -ma for key, ma in flows.items() if ma < 0}
            best = max(best, (sum(flows.values()), sum(away.values()), [*away], ways), key=lambda one: one[0])
        return best

    def load(self, n):
        """What always lets a current through between pin n and the supplies, ground and bases: ({a key: a link}, [the volts at each end], does the pin surely drive it?). Nothing if the pin only listens, because something else sends to it, somebody operates a contact there, or it lies between a supply and ground"""
        nets, links = [self.nets.root(n)], {}
        for net in nets:                                        # it grows on the way
            for one in self.links.get(net, ()) if net not in self.levels else ():
                if not one.stands:
                    links[one.key] = one
                    nets += [end for end in (one.high, one.low) if end not in nets]
        ends = [self.levels[net][0] for net in nets if net in self.levels]
        drives = any(net in self.bases for net in nets) or any(key in self.leds for key in links)
        plain = lambda m: self.role(m) not in SENDS and (self.role(m) != "contact" or self.parts[m[0]].kind == "breadboard" or self.parts[m[0]].row["type"] in PASSIVE)
        if not ends or min(ends) <= 0 < max(ends) and not drives or not all(plain(m) for net in nets if net not in self.levels for m in self.net.get(net, ()) if m != n):
            return {}, [], False
        return links, ends, drives


def mixed(ways):
    """What several ways bring to one net: [(is it a contact, minus its volts, ohms, the pin they come from, how), ...] -> (volts, pin, how, ohms), or None"""
    volts, siemens, best = 0, 0, None
    for contact, minus, r, source, how in sorted(ways):         # resistors first, they are always there. Then contacts, the highest voltage first
        if contact and siemens and -minus <= volts:
            break                                               # better left open
        volts = (volts * siemens - minus / r) / (siemens + 1 / r)
        siemens += 1 / r
        best = min(best or (minus, source, how), (minus, source, how), key=lambda b: b[0])
    return (volts, *best[1:], 1 / siemens) if best else None


def highest(ways, turns):
    """The same with each potentiometer at the end that brings the most. turns: for each of them its ways at the one end and at the other. Which one is better depends on what comes out in all, so it looks again until nothing gets higher"""
    def best(level, strong):
        """strong: 1 or -1. Which of two equal ones, that with the fewest ohms or that with the most"""
        worth = lambda some: (round(sum((-minus - level) / r for _, minus, r, _, _ in some), 11), strong * sum(1 / way[2] for way in some))
        return mixed([*ways, *itertools.chain(*(max(both, key=worth) for both in turns))])
    got, level = None, 0
    while turns and (now := best(level, -1)) and (not got or now[0] > got[0] + 1e-9):
        got, level = now, now[0]
    last = best(level, 1)                                       # nobody gets more out of that, but it can be stronger
    return last if last and (not got or last[0] > level - 1e-9) else got
