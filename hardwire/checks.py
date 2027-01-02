"""What is wrong with a wiring plan. Each rule takes a circuit and yields problems, and check() asks them all.

Copyright (c) 2026 Keven Crick. SPDX-License-Identifier: MIT"""
from __future__ import annotations

import collections
import itertools
import math
import re

from .catalogue import QWIIC, Part, clear, listed, sized, split
from .circuit import CLOSED, DROP, HEARS, PIN, TOO_MUCH, Circuit, Driven, Unplugged, name, node, ohms
from .names import FINE, STEPS, amount, amps_in, most_from, plainly, size_named, watts_in, withstands, words_of
from .schema import problem

HEAT = 1.5                                                                 # W that a TO-220 can take without a heat sink: 50 degrees hotter for each, as the datasheets have it, and 125 at most
ADJUST = 1.25                                                              # V between OUT and ADJ of an LM317
WATTS = (0.5, 1, 2, 3, 5, 10, 25, 50, 100)                                 # for which resistors are sold, above the usual quarter of one
TAKES = (6.3, 10, 16, 25, 35, 50, 63, 100, 160, 200, 250, 400, 450)        # V for which capacitors are sold
STARTS = 400                                                               # mA that a small motor takes at least, until it turns
CONTACTS = {"button": "buttons", "switch": "slide switches", "relay": "relays", "bare-relay": "relays"}            # parts whose contacts carry only so much, and what one calls several of them
# mA that all pins of the chip on a board may give together, and as many that they may take, as the datasheets have it. Of an ESP32 it is so much that nobody gets there. A chip that is a part of its own has it in parts.json
TOGETHER = {"RP2040": 50, "RP2350": 100, "RA4M1": 60, "ATtiny85": 60, "STM32G4": 100, "STM32L4": 100, "STM32F411": 120}
VARIES = 0.3                                                               # volts that a usual LED needs more or less than glow() says. Red digits have 1.8 to 2 V at 10 mA, and it counts with 1.8
BUSES = {"i2c": {"i2c-sda": "sda", "i2c-scl": "scl"}, "spi": {"spi-sck": "sck", "spi-mosi": "mosi", "spi-miso": "miso"},
         "uart": {"uart-rx": "tx", "uart-tx": "rx"}, "i2s": {"i2s-sck": "sck", "i2s-ws": "ws"}}       # what a part receives, the board sends
SHARED = ("i2c-sda", "i2c-scl", "spi-sck", "spi-mosi", "spi-miso", "i2s-sck", "i2s-ws")


def resistor(least):
    """The smallest one that people can buy with so many ohms or more: 1740 -> 1.8k"""
    ten = 10 ** math.floor(math.log10(least))
    fits = next(step * ten for step in STEPS if step * ten > 0.999 * least)
    return "%gk" % (fits / 1000) if fits >= 1000 else "%g ohms" % fits


def said(ohms):
    """1500 -> 1.5k"""
    return "%.3gk" % (ohms / 1000) if ohms >= 1000 else "%.3g ohms" % ohms


def nearest(ohms):
    """The resistor that comes closest, of those with 5 %: 1488 -> 1.5k"""
    return said(min((step * 10 ** n for step in FINE for n in range(7)), key=lambda one: abs(math.log(one / max(ohms, 1)))))


def unsettled(c):
    """What an import had to assume, or couldn't take over. It stays in the plan until somebody has settled it"""
    for i, row in enumerate(c.plan.get("unresolved", ())):
        part = c.parts.get(row.get("part"))
        yield problem(part.field if part else "unresolved.%d" % i, "%s: %s" % (part.id, row["message"]) if part else row["message"], "warning")


def plugged(c):
    """No two pins of a part in one strip of a breadboard"""
    for part in c.parts.values():
        if part.clash:
            words, fits = part.fits(c.parts[part.row["on"].partition(":")[0]], c.parts, c.plan["wires"])
            pins = "; ".join(listed(pins) for pins in part.clash)
            yield problem(part.field + ".on", "%s of %s share a strip of the breadboard, which joins them. %s" % (pins, part.id, words), accepted=fits)


def protection(c, part):
    """The pin of a charger that the - of this battery belongs to, because its + is at a contact of that charger, or None. From there the charger can cut the battery off from ground."""
    ends = [c.nets.root((part.id, pin)) for pin, role in part.roles.items() if role == "supply"]
    return next(((id, a) for end in ends for id, pin in c.net.get(end, ()) if c.parts[id].kind == "power" and c.role((id, pin)) == "contact" for a, b in c.parts[id].type.get("closes", ()) if c.parts[id].roles[b] == "ground"), None)


def beside(c, part):
    """The contact or pad of a board that the - of this battery belongs to, because its + is at the one beside it, or None. Both of its wires are in one plug."""
    ends = {c.nets.root((part.id, pin)) for pin, role in part.roles.items() if role == "supply"}
    return next(((p.id, pin) for p in c.parts.values() for pin in p.type.get("same", ()) if pin[-1] == "-" and c.nets.root((p.id, pin[:-1] + "+")) in ends), None)


def connected(c):
    """Ground, power and the other pins that a part can't do without"""
    board = next((p for p in c.parts.values() if p.kind == "board"), None)
    home, told = board and next(((board.id, pin) for pin, role in board.roles.items() if role == "ground"), None), set()
    islands = c.islands(home) if home else ()
    for part in c.parts.values():
        wired = [pin for pin in part.roles if (part.id, pin) in c.field]
        inlet = [pin for pin, role in part.roles.items() if role == "power"]
        if wired and inlet and part.kind == "board" and not {"usb", "supply", "own"} & part.type.keys() and not {*inlet} & {*wired}:
            yield problem(part.field, "%s has no USB socket, and nothing gives it power. Wire a supply to %s of it, unless it sits on its programmer board" % (part.id, listed(inlet)), "warning")
        needs = part.type.get("needs") or [pin for pin, role in part.roles.items() if role in ("ground", "power", "i2c-sda", "i2c-scl") and pin not in part.type.get("same", ())]           # or its twin inside the part
        if part is board or part.kind == "breadboard" or part.clash:
            continue
        if not wired:
            if set(part.roles.values()) - {"none"}:             # a printed case or a stand has nothing to wire
                yield problem(part.field, "%s isn't wired to anything yet" % part.id, "warning")
            continue
        if part.kind == "board":
            needs = ["GND"] if "GND" in part.roles else []
        if "track" in part.type and "OUT" in wired and wired[1:]:
            yield from turnable(c, part)
            continue
        ends = {c.nets.root((part.id, pin)) for pin in needs}
        if len(ends) < len(needs) and all(part.roles[pin] in ("contact", "anode", "cathode") for pin in needs):
            yield problem(part.field, "%s are joined, so %s does nothing" % (name(*((part.id, pin) for pin in needs)), part.id))
            continue
        for pin in needs:
            role, n = part.roles[pin], (part.id, pin)
            guard = protection(c, part) if role == "ground" else None
            if guard:
                if c.nets.root(n) != c.nets.root(guard):
                    yield problem(c.field.get(n, part.field), "%s belongs to %s, not to ground. Only from there can %s cut the battery off when it is empty or in a short circuit" % (name(n), name(guard), guard[0]))
            elif role == "ground" and home and n not in c.feet and c.closed.root(c.nets.root(n)) != c.closed.root(c.nets.root(home)):
                if c.nets.root(n) in told or c.nets.root(n) in islands:         # the same missing wire, or one that nobody misses
                    continue
                told.add(c.nets.root(n))
                yield problem(c.field.get(n, part.field), "%s has no common ground with %s. Wire %s to %s" % (part.id, board.id, name(n), name(beside(c, part) or home)))
            elif pin not in wired and role == "power" and not (part.type.get("own") and any(part.roles[other] == "power" for other in wired)):          # of a part that nobody here knows, one of several may be enough
                yield problem(part.field, "%s has no power. Wire its %s to a supply" % (part.id, pin))
            elif pin not in wired and role != "ground":
                yield problem(part.field, "%s isn't connected" % name(n), "warning")
        for a, b in part.type.get("closes", ()) if part.kind == "power" else ():
            if part.roles[b] == "ground" and (part.id, a) in c.field and c.nets.root((part.id, a)) == c.nets.root((part.id, b)):
                yield problem(c.field[part.id, a], "%s are joined, so %s can't cut the battery off when it is empty or in a short circuit. Wire - of the battery to %s only" % (name((part.id, a), (part.id, b)), part.id, a))
        for n, role in (((part.id, pin), role) for pin, role in part.roles.items() if c.level((part.id, pin))):
            if n[1] in part.type.get("floats", ()):
                yield problem(c.field[n], "%s is wired to %s, but it is an output with a voltage of its own. Wire it to the loudspeaker only" % (name(n), name(c.level(n)[1])))
            elif role in SHARED:
                yield problem(c.field[n], "%s is wired to %s, so nothing can be sent over it. Wire it to a pin that the program controls" % (name(n), name(c.level(n)[1])))


def turnable(c, part):
    """A potentiometer is a resistor with a tap. Nothing may be shorted when it is turned all the way, and a pin that measures needs both of its ends"""
    ends, out = [(part.id, pin) for pin in ("GND", "VCC")], (part.id, "OUT")
    others = [n for n in c.net[c.nets.root(out)] if n != out and c.parts[n[0]].kind != "breadboard"]
    reads = next(iter(c.with_role(others, "io")), None)
    short = c.shorted(part.id, "GND", "OUT") or c.shorted(part.id, "VCC", "OUT")
    if short:
        end, tap, through = short
        yield problem(c.field[out], "Turned all the way, %s joins %s and %s%s: a short circuit that burns it. Put 1k between %s and %s" % (part.id, name(end), name(tap), " through %s" % listed(through) if through else "", name(out), name(tap)))
        return
    low, high = (c.level(n) for n in ends)
    loose = [n for n in ends if n not in c.field]
    if loose and others == [reads]:             # with a resistor or a capacitor there, one end is enough
        other = c.arrives(next(n for n in ends if n not in loose), path=(part.id,))
        yield problem(part.field, "%s isn't connected, so %s reads the same wherever %s stands. Wire it to %s" % (name(loose[0]), name(reads), part.id, "ground" if other and other[0] else "the supply of %s" % reads[0]))
    elif reads and low and high and low[0] == high[0]:
        yield problem(part.field, "Both ends of %s are at %g V, so %s reads the same wherever it stands. Wire one of them to %s" % (part.id, low[0], name(reads), "ground" if low[0] else "the supply of %s" % reads[0]))


def supplied(c):
    """The right voltage at each power pin, and not more current than the supply can give"""
    draw, unknown, fed = collections.defaultdict(list), collections.defaultdict(list), collections.defaultdict(dict)     # supply -> [(mA, part)], [part]; part -> {a supply: its power pins there}
    for part in c.parts.values():
        for pin in (pin for pin, role in part.roles.items() if role == "power" and (part.id, pin) in c.field):
            n, takes, (low, high) = (part.id, pin), part.type.get("takes"), needs(part, pin)
            level, field, foot = c.powered(n), c.field[n], c.foot(part.id)
            if level and foot:                      # what counts is how far it is above its own ground
                level = (round(level[0] - foot, 3), level[1])
            if level is None:
                why = next((". %s is the wrong way round: a current goes from A to K only" % id for id, end in c.net[c.nets.root(n)] if end == "A" and c.parts[id].drops and c.powered((id, "K"))), "")
                why = why or next((". %s %s" % (name((id, end)), said) for id, end in c.net[c.nets.root(n)] if (said := c.parts[id].type.get("other", {}).get(end, "")).startswith("gives no voltage")), "")          # the pin VUSB of a Nano 33
                yield problem(field, "%s isn't connected to a supply%s" % (name(n), why), "warning" if part.kind == "input" else "error")
            elif level[0] <= 0:
                yield problem(field, "%s is wired to %s" % (name(n), "%s, which is at %g V. Power is the wrong way round, and that can destroy it" % (name(level[1]), level[0] + foot) if level[0] else "ground. Power is the wrong way round"))
            elif level[0] > high + 0.05:
                yield problem(field, "%s gets %g V and takes %g V at most. That can destroy it" % (name(n), level[0], high))
            elif level[0] < low - 0.05:
                yield problem(field, "%s gets %g V and needs at least %g V%s" % (name(n), level[0], low, c.place_for(part.id, *level) if part.kind == "board" else ""), "warning")
            elif c.role(level[1]) == "ground":          # it lies between ground and a supply below that
                continue
            elif c.role(level[1]) != "supply":
                yield problem(field, "%s gets its power from %s, a signal pin. That is enough for a few mA only" % (name(n), name(level[1])), "warning")
            elif pin in part.type.get("charges", ()) and not any((part.id, other) in c.field for other in takes if other != pin):
                yield problem(field, "%s only charges the battery of %s, and the plan has none there. Wire one to %s" % (name(n), part.id, name(*((part.id, other) for other in takes if other != pin))), "warning")
            elif pin not in part.aside:                 # what a board passes on comes neither from the battery of its clock nor from what only charges another one
                fed[part.id].setdefault(level[1], []).append(pin)
                ma = most_ma(part)
                if ma is None:
                    if part is not c.parts[level[1][0]] and part not in unknown[level[1]]:
                        unknown[level[1]].append(part)
                elif (ma, part) not in draw[level[1]] if "own" in part.type else pin == next(p for p, role in part.roles.items() if role == "power"):
                    draw[level[1]].append((ma, part))
            usb = part.type.get("from_usb", {}).get(pin, 0)
            if level and low - 0.05 <= level[0] < usb and c.closed.root(c.nets.root(n)) == c.closed.root(c.nets.root(level[1])):        # not behind a diode
                source = c.parts[level[1][0]]
                harm = " It charges a battery without any control: a LiPo can catch fire, and other cells can leak." if source.kind == "power" and source.row["type"] != "supply" else ""
                diode = "Put a Schottky diode (type diode) in between, K at %s. Or never" % name(n) if level[0] - DROP >= low - 0.05 else "Never"
                yield problem(field, "While USB is plugged in, %s has %g V, and that flows back into %s.%s %s plug in USB while %s is connected" % (name(n), usb, name(level[1]), harm, diode, source.id), "warning")
        if "links" in part.type and (c.level((part.id, "LV")) or [0])[0] > (c.level((part.id, "HV")) or [99])[0]:
            yield problem(part.field, "LV of %s must get the lower voltage and HV the higher one" % part.id)

    loads = c.drawn
    at = lambda id, pins: {c.nets.root((id, pin)) for pin in pins if (id, pin) in c.field}
    grounds = {id: at(id, [pin for pin, role in part.roles.items() if role == "ground"]) for id, part in c.parts.items()}

    def each_way(source, known):
        """For each way that the switches can stand those of [(mA, part), ...] on this supply that get power then: [(the keys of the links that are open, [(mA, part), ...]), ...]"""
        high, low = c.poles(source)
        for shut in c.stands:
            plus, minus = c.poles(source, shut) if shut else (high, low)
            isOff = lambda id: at(id, fed[id].get(source, ())) & (high - plus) or grounds[id] & (low - minus)
            yield shut, [(ma, part) for ma, part in known if not part or not isOff(part.id)]
    at_once = lambda source, known: max((some for _, some in each_way(source, known)), key=lambda some: sum(ma for ma, _ in some))               # those that take the most together

    def made(board):
        """The pins where this board gives something while it runs from a battery or another supply, not from USB"""
        return [(board.id, pin) for pin in board.gives if board.roles.get(pin) == "supply" and board.type.get("without_usb", {}).get(pin, pin)]

    def behind(source, been=()):
        """All that hangs on this supply, as (mA, part), and the parts of which nobody knows it. What a regulator gives it also takes, and so does a board with what hangs on its pins. Resistors, LEDs and diodes count as one, without a part"""
        known, un = [(loads[source].ma, None)] if source in loads else [], [*unknown.get(source, ())]
        for ma, part in draw.get(source, ()):                   # asking mustn't add an entry, or the order of the messages changes
            more, others = behind((part.id, "OUT"), (*been, source)) if part.type.get("loses") and source not in been else ((), ())
            known.append((ma + sum(each for each, _ in at_once((part.id, "OUT"), more)), part))
            un += others
        for board in (part for part in unknown.get(source, ()) if part.kind == "board" and source not in been):
            share = lambda pin: 1 if "linear" in board.type else min(1, board.gives[pin] / c.parts[source[0]].gives[source[1]])             # a converter takes less with more volts
            passed = sum(ma * share(out[1]) for out in made(board) for ma, _ in at_once(out, behind(out, (*been, source))[0]))
            known += [(passed, board)] * bool(passed)
        return known, un

    for board in (part for part in c.parts.values() if "linear" in part.type):
        (inlet, watts), = board.type["linear"].items()
        comes, known = c.powered((board.id, inlet)), [(ma, part, out) for out in made(board) for ma, part in at_once(out, behind(out)[0])]
        total, makes = sum(ma for ma, *_ in known), max(board.gives[pin] for _, pin in made(board))
        most = lambda volts: min([1e3 * watts / max(volts - makes, 0.01), *[ma for up_to, ma in board.type.get("lets_in", {}).get(inlet, ()) if volts <= up_to][:1]])
        if comes and comes[1][0] != board.id and total > most(comes[0]):
            ma, part, out = max(known, key=lambda one: one[0])
            who, one = (part.id, True) if part else eased(c, loads[out], 0)[:2]
            fewer = next((volts for volts in (9, 7.5, 6, 5) if needs(board, inlet)[0] <= volts < comes[0] and total <= most(volts)), None)
            yield problem(board.field, "The regulator of %s gets too hot: with %g V at %s it can pass on %d mA, but up to %d mA are needed, %d of them for %s. That would be %.2g W of heat. %s %s a supply of %s own and join the grounds"
                          % (board.id, comes[0], inlet, most(comes[0]) // 10 * 10, round(total), round(ma), who, (comes[0] - makes) * total / 1e3, "Feed %s with %g V, or give" % (inlet, fewer) if fewer else "Give", who, "its" if one else "their"), "warning")

    taken = {}
    for source in dict.fromkeys((*draw, *unknown, *loads)):
        giver, (known, un) = c.parts[source[0]], behind(source)
        taken[source] = [(shut, {part.id: ma for ma, part in some if part}) for shut, some in each_way(source, known)]
        known = at_once(source, known)
        gives = giver.type["gives"][source[1]]
        if giver.type.get("loses"):
            gives, comes, total = [gives[0], giver.carries or gives[1]], c.powered((giver.id, "IN")), sum(ma for ma, _ in known)
            lost = comes[0] - giver.gives["OUT"] if comes else 0
            if lost * total / 1000 > HEAT + 0.05:
                yield problem(giver.field, "%s has to turn up to %.2g W into heat, because %.2g V are lost in it with up to %d mA. Without a heat sink it can take about %g W, and then it switches itself off. Feed it with fewer volts, or take a step-down converter"
                              % (giver.id, lost * total / 1000, lost, round(total), HEAT), "warning")
        if isinstance(gives, list) and giver.kind == "board" and un:                # a supply of its own is the way out of this
            yield problem(un[0].field, "Hardwire doesn't know how much current %s can draw, and %s can give only %d mA. Look it up in the datasheet%s, or use another supply"
                          % (listed([part.id for part in un]), name(source), gives[1], " and put it into the plan as ma" * all("own" in part.type for part in un)), "warning")
        if isinstance(gives, list) and known:
            total, (most, part) = sum(ma for ma, _ in known), max(known, key=lambda p: p[0])
            own = {"supply": "supplies", "battery": "batteries"}.get(giver.row["type"])          # one that somebody can take a larger one of
            said, why = most_from(giver.row, giver.gives.get(source[1])) if own else (None, "")
            limit = said or gives[1]
            left = limit - total + most
            if total - 0.2 * (source in loads and loads[source].lights) > limit:            # what an LED takes is an estimate
                who, one, field, ways, note = ("what %s passes on" % part.id if part.kind == "board" else part.id, True, part.field, [], "") if part else (*eased(c, loads[source], left), "")
                if part and part.type.get("ma_each") and left > 0.05 * most:
                    ways = ["keep its brightness below %d %% in code" % (100 * left / most)]
                if part and "own" in part.type and len(fed[part.id]) > 1:
                    note = ". If only the logic of %s runs on this pin, its share is much smaller, but everything on the pin together must stay under %d mA" % (part.id, limit)
                amps, volts = math.ceil(total / 1e3), giver.gives.get(source[1])
                larger = "a %s for %d A or more, with %dA in its name" % (giver.row["type"], amps, amps) if not why else "%d AA cells in a row instead" % round(volts / 1.5) if total <= 1000 else "a LiPo instead, or NiMH cells with NiMH in the name"
                ways.append("take " * (not ways or part is not None) + larger if own else "give %s a supply of %s own and join the grounds" % (("it", "its") if one else ("them", "their")))
                how = ", or ".join(ways)
                can = "%s can give %d mA%s" % (name(source), limit, why and ", as " + why) if said or not own else "Most %s like %s give %d mA at most" % (own, giver.id, limit)
                yield problem(field, "%s, but up to %d mA are needed, %d of them for %s. %s%s" % (can, round(total), round(most), who, how[0].upper() + how[1:], note), "warning")
    yield from lined(c, taken, fed, at, grounds)


def allowed(part):
    """(how many mA a contact, a fuse or a diode lets through at most, or None if nobody knows, do its name, its id or what is printed on it say so)"""
    row, name = part.row, plainly(part.row.get("name", ""))
    said = [amount(row["value"])] if row["type"] == "fuse" else amps_in(name) or amps_in(part.id)
    if said or not part.drops:
        return (1e3 * max(said), True) if said else (part.carries, False)
    number = next((one for one in part.type["carries"] if re.match(one + r"(?!\d)", size_named(row), re.I)), None)
    return part.type["carries"].get(number) if number and (number.lower() in name.lower() or not re.search(r"\d", name)) else None, True             # of an SS34 nobody here knows it


def lined(c, taken, fed, at, grounds):
    """No button, switch, relay, fuse or diode in the line of a supply has to let more through than it can. taken: {a supply pin: [(the keys of the links that are open, {the id of a part: how many mA it takes there then}), ...] for each way that the switches can stand}. fed: {that id: {the supply pin: its power pins there}}. at(id, pins): the nets of these pins. grounds: {an id: the nets of its grounds}"""
    movers = {id: at(id, [pin for pin in part.roles if pin in ("+", "-") or pin.startswith("COIL")]) for id, part in c.parts.items() if part.row["type"] == "dc-motor" or "coil" in part.type}
    for part in (part for part in c.parts.values() if part.row["type"] in CONTACTS or part.row["type"] == "fuse" or part.drops):
        (most, isSaid), (need, loads, load) = allowed(part), (0, {}, None)
        for source, (shut, takes), (plus, minus) in ((source, one, way) for source in c.supplies if most for one in taken.get(source) or [(shut, {}) for shut in c.stands] for way in c.past(part, source, one[0]) if any(way)):
            high, low = c.poles(source, shut)
            some = {id: ma for id, ma in takes.items() if at(id, fed[id][source]) <= plus or grounds[id] and grounds[id] <= minus}
            some.update({id: STARTS if c.parts[id].row["type"] == "dc-motor" else most_ma(c.parts[id]) for id, ends in movers.items() if ends & plus and ends & low or ends & minus and ends & high})             # its other end has to get to the other pole
            rest = c.heaviest([*plus, *minus], lambda ma: max(-sum(c.into(net, ma, part.id) for net in plus), sum(c.into(net, ma, part.id) for net in minus)))
            need, loads, load = max((need, loads, load), (sum(some.values()) + rest.ma - 0.2 * rest.lights, some, rest), key=lambda one: one[0])            # what an LED takes is an estimate
        if most and need > most:
            need, takes, ways = burden(c, loads, load, most)
            amps, kind = math.ceil(round(need) / 1e3), part.row["type"]
            if kind == "button":
                fix = "Let a MOSFET such as an IRLZ44N switch that, and %s only the MOSFET" % part.id
            elif kind == "fuse":
                fix = "Take one with %dA instead" % amps
            elif kind == "diode":
                isLike = lambda one: one == "1N5817" or one in part.type["alike"]["1N5817"].split()               # a Schottky diode
                better = [(ma, one) for one, ma in part.type["carries"].items() if ma >= 1.25 * need and isLike(one) == (part.drops < 0.5)]
                fix = "Take a %s instead" % max(one for ma, one in better if ma == min(better)[0]) if better else "Take one for %d A or more, with %dA in its name" % (amps, amps)
            else:
                fix = "Take one for %d A or more, with %dA in its name" % (amps, amps)
            lets = "%s opens above %d mA" if kind == "fuse" else "%s carries %d mA at most" if isSaid else "Most " + CONTACTS[kind] + " like %s carry %d mA at most"
            yield problem(part.field, "%s, but %s. %s%s" % (lets % (part.id, most), takes, fix, "".join(", or " + way for way in ways)), "warning")


def burden(c, loads, load, most):
    """What is too much for a part that carries so many mA: (how many mA that are, what takes them, in words, [a way to need fewer])"""
    need = sum(loads.values())
    who, one, _, ways = eased(c, load, most - need) if need <= most or load.ma > 0.1 * need else ("", True, "", [])             # a small LED beside a motor isn't what takes too much
    need += load.ma * bool(who)
    some = [*("what %s passes on" % id if c.parts[id].kind == "board" else id for id in sorted(loads)), *filter(None, [who])]
    only = c.parts[next(iter(loads))] if len(some) == len(loads) == 1 else None                 # the one module or motor that takes it all
    takes = "%s may take about %d or more when it starts. That is an estimate for a small motor, and its stall current says it exactly" % (only.id, STARTS) if only and only.row["type"] == "dc-motor" else "%s %s up to %d" % (listed(some), "takes" if one and not some[1:] else "take", round(need))
    if only and "ma_each" in only.type and most > 0.05 * need:
        ways = ["keep its brightness below %d %% in code" % (100 * most / need)]
    return need, takes, ways


def eased(c, load, left):
    """What takes a Load, and how no more than so many mA are left of it: (its names, is it only one, its first field, [a way to do it])"""
    some = [c.parts[id] for id in load.ids if "closes" not in c.parts[id].type] or [c.parts[id] for id in load.ids]
    resistors = [part for part in some if part.row["type"] == "resistor"]
    ids, sizes = [part.id for part in resistors or some], list(dict.fromkeys(part.row["value"] for part in resistors))
    who, one = called(c, load.rows) if 2 * load.lights > load.ma else (listed(ids), len(ids) == 1)
    times = 1.03 * load.ma / max(left, 1e-3)               # a little more, because contacts and LEDs have some ohms, too, and these stay
    way = "take %s or more instead of %s" % (resistor(times * ohms(sizes[0])), sizes[0]) if len(sizes) == 1 else "take resistors with %.2g times as many ohms" % (math.ceil(10 * times) / 10)
    return who, one, c.parts[ids[0]].field, [way] * bool(sizes and times < 20)


def unplugged(c):
    """What hangs at a pin that has its 5 V from USB, at a board that also runs from a battery or another supply. Without the cable it gets nothing, or too little"""
    for board in c.parts.values():
        bare = Unplugged(c, board) if any((board.id, pin) in c.field for pin in board.type.get("without_usb", ())) else None
        if not bare or not bare.source:
            continue
        source, lost = bare.source[1], collections.defaultdict(dict)          # (the pin of the board, the volts that are left) -> {a part: the least that it needs}
        for part in c.parts.values():
            feeds, switched = [pin for pin, role in part.roles.items() if role == "power"], {pin for pair in part.type.get("closes", ()) for pin in pair}
            if part.kind == "power" or part.id in (board.id, source[0]) or not feeds and part.kind in ("board", "breadboard", "small", "input"):          # a charger may wait for USB
                continue
            for pin in feeds or [pin for pin, role in part.roles.items() if role in ("anode", "in", "contact") and pin not in switched]:
                was, now = ((of.powered if feeds else of.arrives)((part.id, pin)) for of in (c, bare))
                least, left = needs(part, pin)[0], max(now[0], 0) if now else 0
                if (part.id, pin) in c.field and was and was[1] in bare.usb and (not left or left < least - 0.05 <= was[0]):
                    lost[was[1], left].setdefault(part, least)
        for (pin, left), some in lost.items():
            who, usb, s = listed([part.id for part in some]), c.level(pin)[0], "s" * (len(some) == 1)
            places = [((board.id, other), volts, board.type["gives"][other]) for other, volts in board.gives.items() if board.roles[other] == "supply" and (board.id, other) not in bare.usb] + [(source, c.level(source)[0], None)]
            instead = next((n for n, volts, gives in places if all(runs_on(c, part, volts, usb) for part in some) and sum(most_ma(part) or 0 for part in some) <= (gives[1] if isinstance(gives, list) else math.inf)), None)
            yield problem(c.field[pin], "%s has %g V only while USB is plugged in, so %s get%s %s when %s runs from %s%s. %s instead" % (
                name(pin), usb, who, s, "only %.3g V" % left if left else "nothing", board.id, source[0], ", and need%s at least %g" % (s, max(some.values())) if left else "",
                "Use %s" % name(instead) if instead else "Give %s %g V from a converter behind %s" % (who, usb, source[0])), "warning")


def needs(part, pin):
    """[the lowest volts, the highest] that this power pin takes"""
    takes = part.type.get("takes")
    return (takes.get(pin) if isinstance(takes, dict) else takes) or (0, 99)


def runs_on(c, part, volts, usb):
    """Does a part that gets the volts of USB also run on these? An LED needs one more than it takes itself, or its resistor lets hardly anything through. Of a motor nobody knows it"""
    feeds = [needs(part, pin) for pin, role in part.roles.items() if role == "power" and (part.id, pin) in c.field]
    if feeds:
        return all(low - 0.05 <= volts <= high for low, high in feeds)
    return abs(usb - volts) < DROP or "anode" in part.roles.values() and volts < usb and any(row.left - (usb - volts) > 1 for row in c.lit if row.key[0] == part.id)


def pixels(row):
    if "count" in row:
        return row["count"]
    w, h = row["size"].split("x")
    return int(w) * int(h)


def most_ma(part):
    """The most current that a part draws, in mA, or None if nobody knows"""
    return part.type["ma_each"] * pixels(part.row) if "ma_each" in part.type else part.type.get("ma")


def rail(limit):
    """The usual supply voltage for parts that share wires with a pin with this limit"""
    return next((v for v in (5, 3.3) if v <= limit + 0.05), 1.8)


def voltages(c):
    """No pin gets more volts than it can take, and signals are high enough to count"""
    hot = collections.defaultdict(list)             # (power pin that gets too many volts for its neighbours, volts) -> what it harms
    weak = collections.defaultdict(list)            # (part, what it runs on, board, volts of its high signals) -> the pins that get these
    for n, field in c.field.items():
        part, limit, got = c.parts[n[0]], c.limit(n), c.arrives(n)
        if limit and got and got[0] > limit + 0.05:
            volts, source, how, r = got
            other, here = c.parts[source[0]], how in ("sends it", "is pulled up to it")
            links = [low for low, high in other.type.get("links", ()) if high == source[1]]
            follows = here and not links and other.kind != "board" and "logic" not in other.type and not c.bridges(source) and c.feed(source)     # as high as what it runs on
            if follows and other.type.get("takes", (0,))[0] <= rail(limit):
                hot[follows, volts].append((n, limit))
                continue
            if c.bridges(source):
                fix = "Take that wire out, because this output is for a motor or a loudspeaker"
            elif c.role(source) == "supply":
                lower = [pin for pin, v in other.gives.items() if v + c.foot(other.id) <= limit]
                last = c.parts.get(how.rpartition(" ")[2])
                fix = "Use %s instead" % name((other.id, lower[0])) if lower else "Feed %s from %g V instead" % (last.id, rail(limit)) if last and "track" in last.type else "Take that wire out"
            else:
                fix = "Wire it to %s instead" % links[0] if links else "Put two resistors in between that divide the voltage" if c.role(source) == "analog" or other.row["type"] == "lm358" else "Put a level-shifter in between"
            held = r >= 1 and c.held(c.nets.root(n))
            if held and (free := c.arrives(n, path=held[1])[0]) > volts:                     # there is a zener diode, but not a good one
                ids, fits = " and ".join(held[1]), next((v for v in (5.1, 3.3) if v < limit), None)
                if held[0] <= limit:
                    fix = "With so much current %s can't hold it any lower. Use a larger resistor, such as %s" % (ids, resistor((free - held[0]) / 0.005))
                elif fits:
                    fix = "%s %s it there. Take a zener diode of %g V instead" % (ids, "hold" if held[1][1:] else "holds", fits)
            weak_pull = how == "is pulled up to it" and other.kind == "board"             # by 10k that are soldered to the board: too much for the datasheet, but hardly any current
            yield problem(c.field[source] if here else field, "%.3g V reaches %s, which can take %s: %s %s. %s" % (volts, name(n), c.can_take(n), name(source), how, fix), "warning" if weak_pull else "error")
        supply = c.logic(n)
        if supply and got and got[2] == "sends it" and c.role(n) in HEARS and c.role(got[1]) == "io" and got[0] < 0.6 * supply - 0.05:
            weak[part.id, supply, got[1][0], got[0]].append(n)
        elif c.role(n) == "in" and "high" in part.type and supply and got and 0 < got[0] < part.type["high"] * supply - 0.05:
            yield problem(field, "%s wants %.2g V or more for a high signal at %g V and gets %.3g V. It often works; if it flickers, put a 74AHCT125 in between or power %s from 3.3 V"
                          % (name(n), part.type["high"] * supply, supply, got[0], part.id), "warning")
    for (id, supply, board, volts), pins in weak.items():
        yield problem(c.field[pins[0]], "%s runs on %g V, but a high signal from %s has only %g V. That is too low for %s. Put a level-shifter in between" % (id, supply, board, volts, name(*pins)), "warning")
    for (feed, volts), harmed in hot.items():
        pins, limits = zip(*harmed)
        gives, other = c.parts[pins[0][0]].gives.values(), ". %s gives no such voltage, so put a regulator in between" % pins[0][0]
        yield problem(c.field[feed], "%s runs on %g V and puts that on %s, which can take %s. Power it from %g V instead%s"
                      % (feed[0], volts, name(*pins), c.can_take(min(pins, key=c.limit)), rail(min(limits)), other if gives and min(gives) > min(limits) else ""))
    for n in c.field if c.below else ():
        got = "ground" in c.parts[n[0]].roles.values() and c.limit(n) and c.below.arrives(n)          # a transistor only counts from its own E or S
        if got and -got[0] < c.foot(n[0]) - 0.35 and not any(p.drops and c.nets.root((p.id, "K")) == c.nets.root(n) and (c.level((p.id, "A")) or [-1])[0] >= 0 for p in c.parts.values()):           # a diode from ground holds it
            yield problem(c.field[n], "%s can get down to %.3g V: %s %s. It takes no less than %g V, and that can destroy it. Put %sa Schottky diode (type diode) there, with its K at %s and its A at ground"
                          % (name(n), -got[0], name(got[1]), got[2], c.foot(n[0]), "10k in between, and " if got[3] < 1000 else "", name(n)))
    told = []
    for part in c.parts.values():
        for a, b in part.type.get("closes", ()) if part.row["type"] != "fuse" else ():
            plus, minus, through = c.shorted(part.id, a, b) or (None, None, ())
            if plus and {part.id, *through} not in told and not any("track" in c.parts[id].type for id in through):        # a potentiometer among them says it itself, see turnable()
                told.append({part.id, *through})
                others = [id for id in through if c.parts[id].row["type"] != "fuse"]
                yield problem(part.field, "%s joins %s and %s when %s: a short circuit" % (part.id, name(plus), name(minus), "%s close" % listed(["it", *others]) if others else "it closes"))


# What the lines of an SPI bus are called at a part that nobody here knows, and the one that selects it
SPI = {"sck": "S?CL?K", "mosi": "MOSI|COPI|SDI|DIN?|SI", "miso": "MISO|CIPO|SDO|DO(?:UT)?|SO", "cs": "N?S?CSN?|N?SSN?|CSB|CE|LE|LOAD"}


def spi_line(c, n):
    """Which line of an SPI bus this pin is: sck, mosi or miso, which several chips share. Its role says it, or its name if the part has all that such a bus needs. Two sensors with DO have not"""
    part, role = c.parts[n[0]], c.role(n)
    if not part.type.get("own") or role.startswith("spi-"):
        return role[4:] if role in ("spi-sck", "spi-mosi", "spi-miso") else None
    lines = {pin: next((line for line, words in SPI.items() if re.fullmatch(r"(?:SPI_?)?(?:%s)(?:_\d+)?" % words, pin, re.I)), None) for pin in part.roles}
    return lines[n[1]] if lines[n[1]] != "cs" and {"sck", "cs"} <= {*lines.values()} and {"mosi", "miso"} & {*lines.values()} else None


def enable(c, out):
    """The pin of a chip that switches this output of it off while it is high, such as 1OE for 1Y, or None. QHS of a 74HC595, which feeds the next one, always stays on"""
    part = c.parts[out[0]]
    return next(((part.id, pin) for pin in (out[1][0] + "OE", "OE") if pin in part.roles and not part.type.get("own") and out[1] != "QHS"), None)


def enabled(c):
    """An output that somebody uses is switched on"""
    off = collections.defaultdict(list)
    for out in (n for n in c.field if c.role(n) == "out"):
        pin = enable(c, out)
        if pin in c.field and (c.level(pin) or [0])[0]:
            off[pin].append(out)
    for pin, outs in off.items():
        yield problem(c.field[pin], "%s is always high, and that switches %s off. Join it with ground instead" % (name(pin), name(*outs)), "warning")


def sharing(c):
    """One user for each pin of the board, except on a bus, and no two outputs on one wire"""
    for nodes in c.net.values():
        outs = [n for n in c.with_role(nodes, "out") if c.parts[n[0]].carries]           # of a chip that pulls up as hard as it pulls down
        level = outs and c.level(outs[0])
        if level:
            yield problem(c.field[outs[0]], "%s is an output and is wired to %s. Each time it goes %s that is a short circuit, which can destroy %s. Leave an output open if nothing needs it" % (name(outs[0]), name(level[1]), "low" if level[0] else "high", outs[0][0]))
        for sda in c.with_role(nodes, "i2c-sda") if outs else ():
            yield problem(c.field[sda], "%s only sends, and SDA goes both ways. So %s can never answer. Put a level-shifter there instead" % (name(outs[0]), sda[0]))
        for n in outs[1:]:
            if all(pin in c.field and (c.level(pin) or [1])[0] for pin in (enable(c, outs[0]), enable(c, n))):        # they take turns, and the program says whose it is
                continue
            sees = [{c.nets.root(m) for m in inputs(c, one)} for one in (outs[0], n)]                # two gates of a chip that do the same may help each other
            if n[0] != outs[0][0] or not sees[0] or sees[0] != sees[1]:
                yield problem(c.field[n], "%s and %s are joined. If one is high while the other is low, both can burn out" % (name(outs[0]), name(n)))
        pins = c.with_role(nodes, "io")
        level = pins and c.level(pins[0])
        if level and level[0] <= (c.limit(pins[0]) or 99):      # else it is in voltages() already
            stuck = next((pin for pin in pins if c.held_back(pin) == []), None)          # with 1k in between the board wouldn't start either
            pin, why = (stuck, "It " + c.parts[stuck[0]].type["careful"][stuck[1]]) if stuck else (pins[0], "If the program drives it the other way it can burn out. Put 1k in between")
            yield problem(c.field[pin], "%s is wired straight to %s. %s" % (name(pin), name(level[1]), why), "warning")          # on another pin such a wire is no better
        for n in pins[1:]:
            if n[0] == pins[0][0]:
                yield problem(c.field[n], "%s and %s are joined. If one is high while the other is low, both can burn out" % (name(pins[0]), name(n)))
    for nodes in c.signal.values():
        pins, users = c.with_role(nodes, "io"), [n for n in c.users(nodes) if not (c.role(n) == "contact" and c.parts[n[0]].type.get("own"))]          # nobody knows what is in a socket. It can be one more for the same bus
        for n in users[1:] if pins else ():
            first = users[0]
            sides = {bool((c.level((m[0], pin)) or [0])[0]) for m in (first, n) for pin in [c.parts[m[0]].type.get("pair")] if pin}       # of two microphones: left, right or both
            on_purpose = c.role(n) in SHARED and c.role(n) == c.role(first) or spi_line(c, n) and spi_line(c, n) == spi_line(c, first) or n[1] == first[1] and (c.role(n) in ("in", "anode", "cathode") or len(sides) == 2)
            if n[0] != first[0] and not on_purpose:
                yield problem(c.field[n], "%s is already used by %s. Give %s a pin of its own" % (name(pins[0]), name(first), name(n)), "warning" if c.role(n) == c.role(first) == "contact" else "error", free(c, pins[0][0]))


def free(c, board, among=None):
    part = c.parts[board]
    skip = set(part.type.get("careful", ())) | set(part.type.get("input_only", ()))
    return [pin for pin in (part.roles if among is None else among) if part.roles[pin] == "io" and (board, pin) not in c.field and pin not in skip and pin not in part.type.get("same", ()) and not pin.startswith("QWIIC")][:16]


def settable(part):
    """The I2C addresses that a pin, a jumper or a resistor on this part chooses from. Any other one belongs to another version of it"""
    known, versions = part.type.get("settings", {}).get("address", ()), part.type.get("versions") or {}
    return versions.get(part.row.get("size")) or next((some for some in versions.values() if part.row.get("address") in some), known)


def kept_off(c, ids):
    """Which of these parts the program can keep off, each at a pin of its own, while it gives another one a new address"""
    pins = {id: c.board_pin((id, c.parts[id].type["renames"])) for id in ids if c.parts[id].type.get("renames")}
    return {id for id, pin in pins.items() if pin and [*pins.values()].count(pin) == 1}


def another_address(c, nodes, id, other, taken):
    """What helps if this part has the same I2C address as another one, or as a chip of the board itself: (the id of the part to change, how, the addresses that are left for it)"""
    both, board = [c.parts[one] for one in (id, other) if one in c.parts], next((n[0] for n in c.with_role(nodes, "io")), None)
    left = {part.id: some for part in both if (some := [a for a in settable(part) if a.lower() not in taken])}
    if left:
        one = next(iter(left))
        return one, "Change one of them" if len(left) > 1 else "Give %s another one%s" % (one, "" if both[1:] else ", or other pins"), left[one]
    if both[1:] and all(part.type.get("renames") for part in both):
        return id, "Wire %s of %s to a pin of its own on %s. Then the program can give %s another one while %s is off" % (both[0].type["renames"], id, board or "the board", other, id), []
    if not all(map(settable, both)):                            # a part of the user's own. Nobody here knows it
        why = "%s, if it has a jumper for that. Else" % ("Change one of them" if both[1:] else "Give %s another one" % id)
    elif settable(both[0])[1:]:
        why = "All others that %s can have are taken, so" % id
    else:
        versions = {} if "size" in both[0].row else both[0].type.get("versions") or {}
        more = ["%s has %s" % (name, *some) for name, some in versions.items() if both[0].row["address"] not in some]
        why = "It is fixed in %s%s, so" % (id, " (%s)" % listed(more) if more else "")
    isOnly = board and len(c.parts[board].type.get("i2c") or ()) == 1             # without a list any pins will do
    return id, "%s %sput an I2C multiplexer such as a TCA9548A in between" % (why, "" if isOnly else "give %s other pins, if %s has a second I2C bus, or " % (id, board or "the board")), []


def buses(c):
    """I2C, SPI and serial on pins that can do it, the right way round, with pull-ups and without two equal addresses"""
    for nodes in c.signal.values():
        sda, scl = c.with_role(nodes, "i2c-sda"), c.with_role(nodes, "i2c-scl")
        if sda and scl:
            yield problem(c.field[(scl or sda)[-1]], "%s and %s are on the same wire. SDA goes to SDA and SCL to SCL" % (name(sda[0]), name(scl[0])))
        elif (sda or scl) and c.with_role(nodes, "io"):
            line, pulled = (sda or scl)[0], [n for n in nodes if n[1] in c.parts[n[0]].type.get("pullups", ())]
            if not pulled and not any((c.level(other) or [0])[0] for n in nodes for _, other, r, _ in c.ways.get(c.nets.root(n), ()) if r != CLOSED):
                yield problem(c.field[line], "%s has no pull-up. Put a 4.7k resistor from %s to %g V" % (name(line), line[1], c.logic(line) or 3.3), "warning")
        seen = {a.lower(): "%s's %s" % (id, what) for id, pin in nodes for a, what in (c.parts[id].type.get("on_i2c") or {}).get(pin, {}).items()}          # chips of the board itself
        taken = {*seen, *(c.parts[id].row.get("address", "").lower() for id, _ in sda)}
        quiet = kept_off(c, [id for id, _ in sda])
        for id, _ in sda:
            part, address = c.parts[id], c.parts[id].row.get("address")
            if address and part.type.get("versions") and address not in settable(part):
                yield problem(part.field, "%s can't have the I2C address %s. One with %s dots always has %s" % (id, address, part.row["size"], listed(settable(part))), "warning", accepted=settable(part))
            other = seen.setdefault(address.lower(), id) if address else id
            if other == id or part.type.get("renames") and other in c.parts and c.parts[other].type.get("renames") and {id, other} & quiet:
                seen.update({address.lower(): id} if other in quiet else {})                # the one that the program can't keep off is there first
                continue
            changed, advice, left = another_address(c, nodes, id, other, taken)
            yield problem(c.parts[changed].field, "%s and %s both have the I2C address %s, so neither can be reached. %s" % (other, id, address, advice), "warning" if other.endswith(")") else "error", accepted=left or None)
    told = set()
    for part in c.parts.values():
        for bus, keys in BUSES.items():
            used = {keys[role]: c.board_pin((part.id, pin)) for pin, role in part.roles.items() if role in keys}
            used = {key: n for key, n in used.items() if n}
            if part.kind == "board" or not used:
                continue
            first = next(iter(used.values()))
            options, pins = c.parts[first[0]].type.get(bus), {key: n[1] for key, n in used.items()}
            if not options or any(all(pin in o[key] for key, pin in pins.items()) for o in options) or (first[0], str(pins)) in told:
                continue
            told.add((first[0], str(pins)))
            other = {"sda": "scl", "scl": "sda", "tx": "rx", "rx": "tx", "sck": "ws", "ws": "sck"}
            mine = [(part.id, pin) for pin, role in part.roles.items() if role in keys and (part.id, pin) in c.field]
            field = c.field[mine[0]]
            lists, wrong = {tuple(o[key]) for o in options for key in pins}, [pin for key, pin in pins.items() if not any(pin in o[key] for o in options)] or [*pins.values()]
            right = ("%s on any of %s" % (" and ".join(map(str.upper, pins)), listed(*lists)) if len(pins) > 1 and len(lists) == 1 else
                     "; ".join(" and ".join("%s on %s" % (key.upper(), " or ".join(o[key])) for key in pins) for o in options))
            if bus != "spi" and any(all(pin in o[other[key]] for key, pin in pins.items()) for o in options):
                yield problem(field, "%s %s: %s has %s" % (name(*mine), "are swapped" if len(mine) > 1 else "is on the wrong pin", first[0], right))
            elif bus != "uart":
                yield problem(field, "%s can't do %s by itself on %s. It has %s" % (first[0], bus.upper(), listed(wrong), right), "warning")


def choice(c):
    """Pins of the board that can do what they are used for"""
    for nodes in c.signal.values():
        for pin in (n for n in c.with_role(nodes, "out") if c.parts[n[0]].carries):
            for n in (n for n in c.users(nodes) if "driver" in c.parts[n[0]].type):
                yield problem(c.field[n], "%s gives %d mA at most, which is far too weak for %s. Put a %s in between" % (name(pin), c.parts[pin[0]].carries, n[0], c.parts[n[0]].type["driver"]))
        for pin in c.with_role(nodes, "io"):
            t, users, (_, most, harm) = c.parts[pin[0]].type, c.users(nodes), strength(c, pin)
            for n in users:
                role, takes = c.role(n), most_ma(c.parts[n[0]]) or 0
                if role == "analog" and pin[1] not in t.get("analog", [pin[1]]):
                    yield problem(c.field[n], "%s gives a voltage, but %s can't measure one%s" % (name(n), name(pin), "" if t["analog"] else ", and no other pin there can. Put an ADS1115 in between"), accepted=free(c, pin[0], t["analog"]))
                elif pin[1] in t.get("input_only", ()) and role not in ("analog", "out", "uart-tx", "spi-miso", "contact"):
                    yield problem(c.field[n], "%s can only be an input, but %s needs a signal from it" % (name(pin), name(n)), accepted=free(c, pin[0]))
                elif "driver" in c.parts[n[0]].type:
                    yield problem(c.field[n], "%s is far too weak for %s and can burn out. Put a %s in between" % (name(pin), n[0], c.parts[n[0]].type["driver"]))
                elif role == "in" and "power" not in c.parts[n[0]].roles.values() and c.nets.root(n) == c.nets.root(pin) and takes / (1 + PIN * takes / 1e3 / (c.logic(pin) or 5)) > most:          # a buzzer lives on this pin alone, behind the ohms in there
                    yield problem(c.field[n], "%s takes up to %d mA, and %s. Put a transistor in between" % (n[0], takes, harm(pin)), "warning")
            back = c.held_back(pin)
            if back:
                yield problem(c.field[pin], "%s %s. Here %s %s it %s" % (name(pin), t["careful"][pin[1]], listed(back), "pull" if back[1:] else "pulls", "low" if t["at_start"][pin[1]] == "high" else "high"), "warning", accepted=free(c, pin[0]))
            elif pin[1] in t.get("careful", ()) and (users or any(net in c.supply_nets and net not in c.levels for _, net, _, _ in c.ways.get(c.nets.root(pin), ()))):          # or it measures a supply, and nobody knows its volts
                yield problem(c.field[next(iter(users), pin)], "%s %s" % (name(pin), t["careful"][pin[1]]), "warning")
    for part in c.parts.values():                               # a supply with a catch, such as one that the program has to switch on, or an input that looks like a supply or a ground
        for pin in part.type.get("careful", ()):
            if part.roles.get(pin) in ("supply", "in") and (part.id, pin) in c.field:
                yield problem(c.field[part.id, pin], "%s %s" % (name((part.id, pin)), part.type["careful"][pin]), "warning")


def one_way(c):
    """What only works one way round, and the other way breaks itself or something else: an electrolytic capacitor, a transistor, and a diode straight from plus to ground"""
    for part in c.parts.values():
        ends = [(part.id, pin) for pin in part.higher]
        against = part.row["type"] == "zener" and not c.level(ends[1]) and any(m != ends[1] and m[1] == "A" and c.parts[m[0]].row["type"] == "zener" for m in c.net.get(c.nets.root(ends[1]), ()))        # of such a pair one is always turned
        if ends and not against and all(n in c.field for n in ends) and c.nets.root(ends[0]) != c.nets.root(ends[1]):
            a, b = ends
            high, low = (c.arrives(n, path=(part.id,)) for n in ends)
            steady = high and c.role(high[1]) in ("supply", "ground")                # a signal can be low, too
            least = high[0] if steady else c.foot(high[1][0]) if high else 0
            known = c.level(a) or c.level(b) or steady and all(map(c.rests, ends))      # one end is on a supply or ground, or both get there through resistors
            unsure = not c.level(b) and any(c.role(m) == "contact" and c.parts[m[0]].type.get("own") for m in c.net.get(c.nets.root(b), ()))         # a part that nobody knows can hold it below ground, such as a minus supply
            if known and low and low[0] > least + 0.05 and not unsure:
                there = "%s%.3g V (%s)" % ("" if steady else "at times ", least, name(high[1])) if high else "nothing"
                yield problem(part.field, "%s is the wrong way round: its %s gets %.3g V (%s), and its %s %s. %s" % (part.id, b[1], low[0], name(low[1]), a[1], there, part.type["harm"]))
            elif part.row["type"] == "capacitor" and (c.base(a, "NPN") or c.base(b, "PNP")):        # a base stays within 0.8 V of its E, whatever pulls at it
                (id, volts), top = c.base(a, "NPN") or c.base(b, "PNP"), bool(c.base(a, "NPN"))
                far = c.arrives(b if top else a, path=(part.id,), idle=True) or (0, None)
                if top and far[0] > volts + 1.5 or not top and far[0] < volts - 1.5:
                    yield problem(part.field, "%s is the wrong way round: its %s is at B of %s and stays near %.3g V, and its %s gets %.3g V at times. %s" % (part.id, a[1] if top else b[1], id, volts, b[1] if top else a[1], far[0], part.type["harm"]))
            elif c.fixed(a) and least == 0 and not c.fixed(b) and not (low and low[0] < 0) and not ("closes" in part.type and c.leads_below(b)):
                yield problem(part.field, "%s is the wrong way round, unless its %s gets less than 0 V: its %s is on %s. %s" % (part.id, b[1], a[1], name(c.level(a)[1]), part.type["harm"]), "error" if "closes" in part.type else "warning")
        if part.drops and (part.id, "A") in c.field:
            plus, ground = c.arrives((part.id, "A")), next((pin for volts, pin, _ in c.rails(c.nets.root((part.id, "K"))) if not volts), None)
            if plus and ground and plus[0] > part.drops and plus[3] < 1 and c.role(plus[1]) == "supply":
                yield problem(part.field, "a short circuit: the current from %s goes through %s from A to K and on to %s, with nothing in between. This can destroy the board. If %s is there to protect something, turn it around: K, the end with the ring, belongs to plus"
                              % (name(plus[1]), part.id, name(ground), part.id))


def switches(c, part):
    """What this transistor switches: ({a module, a motor or a relay: how many mA it takes at most}, a Load of what goes through resistors, LEDs and diodes, its ends that no supply and no ground holds)"""
    ends = [(part.id, pin) for pin in ("CE" if "C" in part.roles else "DS") if (part.id, pin) in c.field and not c.fixed((part.id, pin))]
    nets = [c.nets.root(end) for end in ends]
    behind = [c.parts[m[0]] for net in nets for m in c.net[net] if c.role(m) in ("power", "ground") or c.parts[m[0]].row["type"] == "dc-motor" or "coil" in c.parts[m[0]].type and m[1].startswith("COIL")]
    load = c.heaviest(nets, lambda ma: max((abs(c.into(net, ma, part.id)) for net in nets), default=0))
    return {one.id: STARTS if one.row["type"] == "dc-motor" else most_ma(one) or 0 for one in behind}, load, ends


def feeds(c, part, other):
    """Is this the first transistor of a pair, which takes no more than the base of the other one? In a Darlington pair both are of one type, and in a Sziklai pair one is NPN and one PNP"""
    at, (base, far) = lambda one, pin: c.nets.root((one.id, pin)), "EC" if part.higher == other.higher else "CE"
    return part is not other and at(part, base) == at(other, "B") and at(part, far) == at(other, "C")


def carried(c):
    """No transistor switches more than it can carry"""
    every = [part for part in c.parts.values() if part.row["type"] == "transistor"]
    for part in (part for part in every if part.carries and not any(feeds(c, part, other) for other in every)):
        loads, load, ends = switches(c, part)
        need = sum(loads.values())
        if need + load.ma - 0.2 * load.lights <= part.carries:  # what an LED takes is an estimate
            continue
        need, takes, ways = burden(c, loads, load, part.carries)
        better = [size for size, ma in part.type["carries"].items() if ma >= 1.25 * need and sized(part.type, part.type["higher"], size) == part.higher]
        better += ["a MOSFET such as an IRLZ44N"] if part.higher[0] == "C" and (part.id, "C") in ends else [] if better else ["a MOSFET such as an IRLZ44N between its minus and ground"]
        yield problem(part.field, "%s carries %d mA at most, but %s. Take %s instead%s" % (part.id, part.carries, takes, " or ".join(filter(None, (", ".join(better[:-1]), better[-1]))), "".join(", or " + way for way in ways)), "warning")


def opened(c):
    """Enough gets to the base of each transistor for what it switches. Only what surely is too little gets a warning: of each type some amplify two or three times as much as others, and this goes by the best ones"""
    on, motors = Driven(c), [id for id, one in c.parts.items() if one.row["type"] == "dc-motor"]
    for part in (p for p in c.parts.values() if p.amplifies and (p.id, "B") in c.field and c.fixed((p.id, "E")) and c.nets.root((p.id, "B")) in on.bases):
        loads, load, _ = switches(c, part)
        need = sum(loads.values()) + load.ma
        least = need - 0.2 * load.lights - sum(ma / 2 for id, ma in loads.items() if id in motors)               # how much an LED and a motor take is an estimate
        got = on.fed(part.id) if 0 < least <= part.carries else None                     # above that carried() says it
        if not got or not got[3] or least <= part.amplifies * max(got[0], 0):
            continue
        ma, lost, away, (best, *more) = got
        pins, resistors = [n for n, _ in best.needs if isinstance(n, tuple)], [one for one in c.parts.values() if (one.id, "1", "2") in best.behind]
        others = [id for id in c.parts if any((id, "1", "2") in row.behind for row in more)]
        most, inside = min([20, *(0.8 * strength(c, n, exact=True)[0] for n in pins)]) if pins else math.inf, PIN * bool(pins)            # mA that the pin should give at most

        def base(lost):
            """The resistor with which enough gets to the base while so many mA go away from there. None if a pin can't give that much, or if there aren't enough volts"""
            mine = min(need / 20, 10 if pins else math.inf, most - lost)             # mA. With a twentieth next to nothing is lost in the transistor, and no pin has to give much
            fits = 1e3 * best.left / (mine + lost) - inside
            size = resistor(fits) if fits >= 1 else ""
            return size if size and need <= min(40 * mine, 50 * (1e3 * best.left / (ohms(size.split()[0]) + inside) - lost)) else None
        through, some = listed(list(dict.fromkeys([*(one.id for one in resistors), *others])) or [best.key[0]]), [id for id, takes in sorted(loads.items()) if takes] + ([eased(c, load, 1)[0]] if load.ma > 0.1 * need else [])
        takes = "may take about %d when it starts" % STARTS if len(some) == 1 and some[0] in motors else "take%s up to %d" % ("s" * (len(some) == 1 and " and " not in some[0]), round(need))
        says = lambda number: "%g" % float("%.2g" % number)
        if ma > 0:
            why = "lets no more than %s mA through, but %s %s. Only %s mA get to its base through %s, and a %s makes %d times as much of that at most" % (says(part.amplifies * ma), listed(some), takes, says(ma), through, part.row["size"], part.amplifies)
        else:
            why = "never opens, and %s %s. What comes through %s goes on through %s, so nothing gets to its base" % (listed(some), takes, through, listed(away))
        usual = 0.07 * len(away)                    # mA that 10k each would lead away
        steps = ["10k instead of %s for %s" % (c.parts[id].row["value"], id) for id in away if c.parts[id].row["type"] == "resistor"] if base(usual) and not base(lost) else []                # so much goes through these that the rest is too little
        size = base(usual if steps else lost)
        if not size:
            steps = ["a MOSFET such as an IRLZ44N%s instead" % (" between its minus and ground" * (part.higher[0] != "C"))]
        elif not steps or least > part.amplifies * (best.alone - usual):
            steps.append("%s instead of %s%s" % (size, resistors[0].row["value"], " for %s" % resistors[0].id * bool(more or away)) if len(resistors) == 1 else "less there, %s in all" % size)
        yield problem((resistors or [part])[0].field, "%s %s. Take %s" % (part.id, why, ", and ".join(steps)), "warning")


def gated(c):
    """A board opens each MOSFET that it has to. Many of them need 10 V at the gate: with 3.3 V some stay closed, and with 5 V some open only in part. That is enough for half an amp"""
    for part in (p for p in c.parts.values() if p.row["type"] == "mosfet" and c.fixed((p.id, "S"))):
        said = (part.row.get("name", ""), part.id, part.row.get("size", ""))             # what is printed on it. Its size can be only the order of its legs
        needs = next((volts for text in map(plainly, said) for number, volts in part.type["gate"].items() if re.search(r"(?<![a-z0-9])%s(?!\d)" % number, text, re.I)), 0)
        got = c.arrives((part.id, "G")) if (part.id, "G") in c.field else None
        volts = round(got[0] - c.level((part.id, "S"))[0], 3) if got else 0
        loads, load, _ = switches(c, part)
        if 0 < volts < 0.7 * needs and needs > 5 and (volts < 4.5 or sum(loads.values()) + load.ma > 500):
            yield problem(part.field, "%s needs %g V at its gate to open, and gets %.3g V (%s). %s. Take an IRLZ44N instead" % (
                part.id, needs, volts, name(got[1]), "With that it can stay closed" if volts < 4.5 else "With that it may open only in part and get hot"), "warning")


def withstood(c):
    """No capacitor gets more volts than it is for, as its name says, or its id"""
    for part in (p for p in c.parts.values() if p.row["type"] in ("capacitor", "capacitor-ceramic")):
        most, ends, got = withstands(part.row.get("name", ""), words_of(part.row)), [(part.id, pin) for pin in part.roles], []
        for high, low in (ends, ends[::-1]) if most else ():
            if high in c.field and low in c.field and c.fixed(low) and (top := c.arrives(high, path=(part.id,))):
                isTimed = any(c.parts[id].row["type"] == "ne555" and pin == "THRES" for id, pin in c.net[c.nets.root(high)])                # the chip empties it each time it has two thirds of the supply
                got.append((round(top[0] * (2 / 3 if isTimed else 1) - c.level(low)[0], 3), top[1]))
        volts, source = max(got, key=lambda one: one[0], default=(0, None))
        if got and volts > 1.02 * most:
            size = next((size for size in TAKES if size >= 1.25 * volts), None)                 # with a quarter more than it gets it lives long
            yield problem(part.field, "%s gets %.3g V (%s) and can take %g%s. Take one for %s" % (
                part.id, volts, name(source), most, ". An electrolytic capacitor can burst that way" if part.higher else "", "%g V or more, with %gV in its name" % (size, size) if size else "more volts"), "error" if part.higher else "warning")


def zeners(c):
    """A resistor in front of each zener diode, and not too small a one"""
    for part in (p for p in c.parts.values() if p.row["type"] == "zener"):
        net = c.nets.root((part.id, "K"))
        held = c.held(net)
        if not held or held[1][0] != part.id:                   # another one does it
            continue
        seen = next((n for n in c.net.get(net, ()) if c.role(n).startswith("i2c")), (part.id, "K"))      # the lines of I2C a board only ever pulls low
        got = c.arrives(seen, path=held[1])
        over = got[0] - held[0] if got else 0
        if over < 0.05:                                         # it has nothing to do
            continue
        fits = resistor(over / 0.005)                           # with 5 mA, as its datasheet has it
        if got[3] < 1:
            yield problem(part.field, "%s has no resistor between its K and %s. It can't hold %.3g V at %.3g V, gets hot and burns out. Put %s in between" % (part.id, name(got[1]), got[0], held[0], fits))
        elif part.row["volts"] * over / got[3] > 0.5:
            yield problem(part.field, "%s would get %.2g W, and many zener diodes take only 0.5 W: %s %s. Use a larger resistor there, such as %s" % (part.id, part.row["volts"] * over / got[3], name(got[1]), got[2], fits), "warning")


def regulated(c):
    """An LM317 gives what its two resistors say, and some regulators need a capacitor"""
    for part in (p for p in c.parts.values() if p.type.get("loses")):
        out, adjust = (c.nets.root((part.id, pin)) for pin in ("OUT", "ADJ"))
        needs = sized(part.type, part.type.get("steady"), part.row.get("size"))
        if needs and not any(c.parts[id].row["type"].startswith("capacitor") for id, _ in c.net.get(out, ())):
            yield problem(part.field, "%s has no capacitor at OUT. It needs %s from there to ground, close to its legs, or its voltage can swing" % (part.id, needs), "warning")
        if "ADJ" not in part.roles or (part.id, "ADJ") not in c.field:
            continue
        volts, isGround = part.row["volts"], lambda net: net != out and c.levels.get(net, (1,))[0] == 0
        up, down = c.between(adjust, lambda net: net == out), (0, 0) if isGround(adjust) else c.between(adjust, isGround)
        if not up:
            yield problem(part.field, "%s has no resistor from OUT to ADJ. Without it nothing holds its voltage. Put 240 ohms there" % part.id)
        elif not down:
            yield problem(part.field, "%s has no resistor from ADJ to ground, so nearly all that comes in goes out again. Put %s there for %g V" % (part.id, nearest((volts / ADJUST - 1) * up[1]), volts))
        else:
            (least, most), comes = (ADJUST * (1 + ohms / up[1]) for ohms in down), c.powered((part.id, "IN"))
            if most > least:                        # somebody can turn it
                most = min(most, comes[0] - part.type["loses"][0]) if comes else most
                if abs(most / volts - 1) > 0.055:
                    yield problem(part.field, "Turned up all the way, %s gives %.3g V, and the plan says %g V. Write %.3g as its volts, so that the check sees what everything on it has to take" % (part.id, most, volts, most), "warning")
            elif abs(most / volts - 1) > 0.055:
                yield problem(part.field, "%s gives %.3g V and not %g V: that follows from %s between OUT and ADJ and %s between ADJ and ground. Take %s for the second one, or write %.3g as its volts"
                              % (part.id, most, volts, said(up[1]), said(down[1]), nearest((volts / ADJUST - 1) * up[1]), most))


def seeing(c):
    """A phototransistor has a resistor, which turns its current into volts and limits it. And it takes 6 V at most"""
    for part in (p for p in c.parts.values() if p.row["type"] == "phototransistor"):
        ends = [(part.id, pin) for pin in "CE"]
        if not all(n in c.field for n in ends):
            continue
        plus, minus = (c.arrives(n, path=(part.id,)) for n in ends)
        if plus and plus[0] > 6.05 and c.role(plus[1]) == "supply":
            yield problem(part.field, "%s gets up to %.2g V (%s) and takes 6 V at most. Feed it with 5 V or less" % (part.id, plus[0], name(plus[1])))
        pin = next((n for n in c.net.get(c.nets.root(ends[1]), ()) if c.role(n) == "io"), None)
        if plus and minus and max(plus[3], minus[3]) < 1 and plus[0] > minus[0] and (c.role(plus[1]), c.role(minus[1])) == ("supply", "ground"):
            yield problem(part.field, "%s has no resistor between plus and ground. So nobody can measure anything, and in the sun it lets too much through. Put 10k between its E and ground" % part.id, "warning")
        elif pin and not any(r != CLOSED for id, _, r, _ in c.ways.get(c.nets.root(ends[1]), ())) and not c.knobs.get(c.nets.root(ends[1])):
            yield problem(part.field, "Nothing leads from E of %s to ground, so %s stays high, whatever the light is. Put 10k between %s and ground" % (part.id, name(pin), name(ends[1])), "warning")


def coils(c):
    """The coil of a bare relay gets the volts that it is made for. And a diode beside it, or beside a motor, takes what these give back when a transistor switches them off"""
    for part in (p for p in c.parts.values() if "coil" in p.type or p.row["type"] == "dc-motor"):
        isRelay = "coil" in part.type
        ends = [(part.id, pin) for pin in (("COIL1", "COIL2") if isRelay else "+-")]
        if not all(n in c.field for n in ends):
            continue
        nets, volts = {c.nets.root(n) for n in ends}, part.row["volts"] if isRelay else 0
        high = max((c.level(n)[0] for n in ends if c.level(n)), default=0) if isRelay else 0
        if high > 1.2 * volts + 0.05:
            yield problem(part.field, "The coil of %s gets %g V and takes %.2g V at most. Take a relay for %g V" % (part.id, high, 1.2 * volts, high))
        elif 0 < high < 0.75 * volts:
            yield problem(part.field, "The coil of %s gets %g V and needs at least %.2g V to switch" % (part.id, high, 0.75 * volts), "warning")
        by = [id for net in nets for id, pin in c.net.get(net, ()) if c.parts[id].row["type"] in ("transistor", "mosfet") and pin in "CD"]       # at E or S the transistor itself takes it
        if len(by) == 1 and not any(p.drops and {c.nets.root((p.id, "A")), c.nets.root((p.id, "K"))} == nets for p in c.parts.values()):           # with one at each end it is a bridge, and its diodes are elsewhere
            own, there = ("its coil", "the coil") if isRelay else ("it", "it")
            yield problem(part.field, "%s has no diode beside %s. Each time %s switches it off, %s gives a spike that can destroy %s. Put a 1N4007 there, from one end of %s to the other, K at plus" % (part.id, own, by[0], there, by[0], "the coil" if isRelay else "the motor"), "warning")


def inputs(c, out):
    """What the op-amp or the gate with this output looks at: its inputs, which have the same number in their names"""
    return [(out[0], pin) for pin in c.parts[out[0]].type.get("listens", ()) if re.search(r"\d", pin)[0] == re.search(r"\d", out[1])[0]]


def listening(c):
    """All inputs of each op-amp and each gate that somebody uses lead somewhere, and also while a button is open something decides what is there. And those of an op-amp are as far above its GND as they have to be"""
    low = collections.defaultdict(list)             # (op-amp, the most volts that get to its input, is that always the same) -> the inputs for which it is too little
    for out in (n for n in c.field if c.role(n) == "out" and "listens" in c.parts[n[0]].type):
        ins, part = inputs(c, out), c.parts[out[0]]
        loose = [n for n in ins if n not in c.field]
        if loose:
            yield problem(part.field, "%s %s connected, so nobody knows what %s gives" % (name(*loose), "isn't" if len(loose) == 1 else "aren't", name(out)), "warning")
        for n in (n for n in ins if n not in loose):
            net, got = c.nets.root(n), c.arrives(n)
            ways = collections.Counter(id for id, other, _, _ in c.ways.get(net, ()) if c.parts[id].row["type"] in ("button", "switch") and c.arrives(n, other, {net}, (id,)))
            if got and ways and max(ways.values()) < 2 and not c.arrives(n, path=(*ways,)):       # with both of its ends wired, a switch is always at one of them
                yield problem(c.field[n], "While %s is open, nothing decides what is at %s, so nobody knows what %s gives. Put 10k between %s and %s of %s"
                              % (" and ".join(ways), name(n), name(out), name(n), "GND" if got[0] else "VCC", part.id), "warning")
            isUsed = any(id != part.id and c.parts[id].kind != "breadboard" for id, _ in c.net[c.nets.root(out)])           # of one that isn't, OUT only leads back to its own input
            if got and part.hears_from and isUsed and got[0] < c.foot(part.id) + part.hears_from - 0.05 and c.fixed((part.id, "GND")) and c.rests(n, sent=True):
                low[part.id, got[0], c.rests(n)].append(n)
    for (id, volts, isSteady), pins in low.items():
        foot = c.foot(id)
        yield problem(c.field[pins[0]], "%s %s %.3g V%s, but the inputs of an op-amp like %s have to be at least %g V above its GND%s. Take an LM358 instead, or wire GND of %s to %s%s"
                      % (name(*pins), "get" if pins[1:] else "gets", volts, "" if isSteady else " at most", c.parts[id].row["size"], c.parts[id].hears_from, ", which is at %g V" % foot if foot else "", id, "a lower supply" if foot else "a supply below ground, such as a second battery",
                         "" if volts or any(pin.endswith("-") for _, pin in pins) else ". For sound it is enough to lift %s to half of its supply with two resistors of 10k" % name(*pins)), "warning")


def contrast(c):
    """A character display shows nothing with more than about 1 V at V0. Resistors inside, 7.5k together, lead from there to its supply, as analog-mna.js has it"""
    for part in (p for p in c.parts.values() if "V0" in p.roles and p.type.get("chip") == "HD44780"):
        n, supply = (part.id, "V0"), c.powered((part.id, "VDD"))
        if n not in c.field or not supply:
            continue
        down = (0, 0) if c.level(n) and not c.level(n)[0] else c.between(c.nets.root(n), lambda net: c.levels.get(net, (1,))[0] == 0)
        least = c.level(n)[0] if c.level(n) else supply[0] * down[0] / (down[0] + 7500) if down else 0
        if least > max(supply[0] - 3.8, 0):
            yield problem(c.field[n], "%s gets %.2g V, so nothing can be seen on %s. It needs about 0.5 V. Put 1k between %s and ground, and nothing else there" % (name(n), least, part.id, name(n)), "warning")


def lamps(c):
    """A resistor at the base of each transistor, and plus at the anode of each LED"""
    for part in c.parts.values():
        wrong = None                                # the pin that is on the wrong side
        least = -max((got[0] for pin, role in part.roles.items() if role == "cathode" and (part.id, pin) in c.field and (got := c.below.arrives((part.id, pin)))), default=0) if c.below else 0         # how far down the other side can get
        base, emitter = ((n in c.field and c.arrives(n, path=(part.id, *c.half_open))) or None for n in ((part.id, "B"), (part.id, "E"))) if part.row["type"] == "transistor" else (None, None)         # not through itself, because E only follows B
        plus, minus = (base, emitter) if part.higher[:1] == ["C"] else (emitter, base)                # into the B of an NPN, and out of that of a PNP
        if base and emitter and max(base[3], emitter[3]) < 1 and plus[0] - (c.foot(minus[1][0]) if c.role(minus[1]) in ("io", "out", "analog") else minus[0]) > 0.7:        # a signal can get down to ground
            yield problem(part.field, "%s has no resistor between its B and %s, so too much current goes through B and E. That can destroy %s and %s. Put 1k in between" % (part.id, name(base[1]), part.id, base[1][0]), "warning")
        for n in ((part.id, pin) for pin, role in part.roles.items() if role in ("anode", "cathode")):
            got, role = n in c.field and c.arrives(n), c.role(n)
            if got and c.rests(n) and (got[0] <= min(0, least) if role == "anode" else got[0] > 0 and c.role(got[1]) == "supply" and all(volts > 0 for volts, *_ in c.rails(c.nets.root(n)))):        # a pull-up at a pin that pulls low is fine, and so is a part that nobody knows at the other side
                wrong = wrong or n
        if wrong and not any(row.key[0] == part.id for row in c.lit):               # a button beside an LED brings plus to its cathode, but it can light up
            yield problem(c.field[wrong], "%s is the wrong way round: its %s goes to %s" % (part.id, wrong[1], "plus" if c.role(wrong) == "anode" else "ground"))


def strength(c, n, exact=False):
    """How many mA a pin may give or take: (the fewest that somebody names, from how many on it is too much, a function that says so about one or more pins like this). What an LED or a buzzer takes is an estimate, so there it is a quarter more. exact: what goes through a resistor isn't. Of a part of the user's own nobody knows it, an NE555 gives 200, and an output for a motor a lot more"""
    part, (least, most) = c.parts[n[0]], c.parts[n[0]].pin_ma
    if part.type.get("own") or part.row["type"] == "ne555" or c.bridges(n):
        return math.inf, math.inf, None
    if most < math.inf:
        return least, most if exact else 1.25 * most, lambda *pins: "%s may give %d at most%s" % (name(*pins), most, " each" * (len(pins) > 1))
    return least, 1e3 * TOO_MUCH, lambda *pins: "that is too much for " + name(*pins)


def called(c, rows):
    """The LEDs in these rows as people call them, in the order of the plan, and if it is only one. Of an RGB LED or a digit the pins, if not all that are wired are meant"""
    keys = [key for key in c.leds if any(key in row.leds for row in rows)]
    whole = [id for id in dict.fromkeys(id for id, *_ in keys) if all(row.key in keys for row in c.lit if row.key[0] == id)]
    pins = [(id, minus if plus == "COM" or c.parts[id].row.get("common") == "anode" else plus) for id, plus, minus in keys if id not in whole]
    return listed(whole + ([name(*pins)] if pins else [])), len(whole) + len(pins) == 1


# What pins give or take. pins: {each of them: mA}. rows: a Row for each LED there. lights: how many of the mA go through these. others: the ids of more resistors there. most: no more than so many mA should it be
Limit = collections.namedtuple("Limit", "pins total rows lights others most")


def limited(c, pins, rows, flows, most):
    """A Limit for these pins. flows: {a key: mA}, what goes through all that is on with them"""
    total, known, nets = sum(pins.values()), frozenset().union(*(row.behind for row in rows)), {*map(c.nets.root, pins)}
    others = [id for (id, *_), ma in flows.items() if c.parts[id].row["type"] == "resistor" and (id, "1", "2") not in known and abs(ma) > 0.01 * total and nets & {c.nets.root((id, pin)) for pin in "12"}]
    return Limit(pins, total, rows, sum(flows[leds[0]] for leds in {row.leds for row in rows}), others, most)


def crowds(c):
    """What all pins of a chip give or take together, if somebody names the limit for that, and for all that surely is on at once: [(its part, do they give it, a Limit), ...]. The segments of a digit are on at once. Of LEDs at different pins nobody knows it"""
    on, found = collections.defaultdict(lambda: ({}, {})), []               # what is so -> {a pin: mA}, {a key: mA}
    for scene in c.scenes:
        on[scene.state][0].update(scene.pins)
        on[scene.state][1].update(scene.ma)
    limits = {id: limit for id, part in c.parts.items() if (limit := part.together or next((ma for chip, ma in TOGETHER.items() if part.type.get("chip", "").startswith(chip)), None))}
    for (state, (given, flows)), (id, most), high in itertools.product(on.items(), limits.items(), (True, False)):
        pins = {n: ma for n, ma in given.items() if n[0] == id and (n, high) in state}
        if len(pins) > 1:
            found.append((id, high, limited(c, pins, [row for row in c.lit if row.needs <= state and {*pins} & {*dict(row.needs)}], flows, most)))
    return found


def unsure(rows):
    """By which share the mA through these rows can be more or less, because a real LED doesn't take just as many volts as it says here"""
    return max(VARIES * len(row.leds) / max(row.left, 0.01) for row in rows)


def larger(ways, ma):
    """With so many ohms in each no more than so many mA go through all of these ways together. Those that have more already keep them. 0 if nothing has to change. ways: [(volts, ohms), ...]"""
    size, kept = math.inf, []
    while (now := [one for one in ways if one[1] >= size]) != kept or size == math.inf:
        kept = now
        size = sum(volts for volts, size in ways if (volts, size) not in kept) / (ma / 1e3 - sum(volts / size for volts, size in kept))
    return size


def advised(field, words, *sizes):
    """A warning about too much current that suggests resistors. words: with {} for each of them, or none if something else says it already. sizes: (the ids of those that get it, how many ohms they have to have at least), ... settled() puts them in"""
    return {**problem(field, words, "warning"), "sizes": sizes}


def settled(found):
    """The same findings with the sizes that they suggest. Each limit only knows itself, but more ohms never break another one. So each resistor gets the most that anything asks for, and who follows one of them has done enough for all"""
    need, before = collections.defaultdict(float), None
    while need != before:                                       # two that one sentence gives the same size can each be in another one, too
        before = {**need}
        for ids, least in (one for p in found for one in p.get("sizes", ())):
            need.update(dict.fromkeys(ids, max([least, *(need[id] for id in ids)])))
    size = lambda ids, least: "220 to 470 ohms" if isinstance(ids[0], tuple) and need[ids[0]] <= 220 else resistor(max([least, *(need[id] for id in ids)]))               # a key of an LED stands for a resistor that isn't there yet
    return [problem(p["field"], p["message"].format(*(size(*one) for one in p["sizes"])), p["level"]) if "sizes" in p else p for p in found if p["message"]]


def resistors(rows):
    """The ids of all in these rows. For a row without any the key of its LED, or as one word if something else has some ohms there, such as a potentiometer"""
    return list(dict.fromkeys(one for row in rows for one in ([id for id, *_ in sorted(row.behind)] or [row.key if row.ohms < 1 else ":".join(row.key)])))


def needed(c, one, more=0):
    """What a Limit asks for: (the Rows whose resistor is too small, the size for these, how many ohms the others there need, or 0). more: volts that an LED can need less"""
    left = one.most - max(0, one.total - one.lights)
    isCrowded = left <= 0.5 * one.most                          # the other resistors take more than half. Then a tenth has to be enough for them, with the full volts of the pin at each
    ways = {row.behind or row.key: (row.left + more * len(row.leds), row.ohms) for row in sorted(one.rows, key=lambda row: row.left)}
    size = larger([*ways.values()], 0.9 * one.most if isCrowded else left)
    return [row for row in one.rows if row.ohms < size], size, isCrowded and 1e4 * len(one.others) * c.logic(next(iter(one.pins))) / one.most


def mended(c, one, small, size, more, also=""):
    """What helps there: (the words, the sizes for them)"""
    steps = [("take {} or more for " + listed(one.others), (one.others, more))] if more else []
    if small:
        who, isOne = called(c, small)
        where = "with " + who if len(small) < len(one.rows) else "instead of %.3g ohms" % small[0].ohms if len({row.behind for row in small}) == 1 else "with each" + (" of the LEDs" if one.others else " of its LEDs" * (isOne or len({row.key[0] for row in small}) == 1))
        steps.append(("put {} in series " + where + also, (resistors(small), size)))
    return ", and ".join(words for words, _ in steps), *(sizes for _, sizes in steps)


def shining(c):
    """A resistor for each LED, and not too much current through any of them, out of a pin or out of all pins together"""
    found, single, told, ruins, many = {}, {}, set(), 1e3 * TOO_MUCH, collections.Counter(id for id, *_ in c.leds)
    # found: what is wrong -> (how much, the Rows of the LEDs, the words, what to put there, the sizes for that). single: where only the one resistor of some LEDs is too small, (the pin that gives too much, or None, the key of an LED) -> (mA, the Rows, what says the harm, other resistors at that pin, the size that these need, or 0, and that of the LEDs)
    # told: the keys of the LEDs that something is said about

    def say(where, key, much, rows, *more):
        """Of the same thing in several scenes only the worst"""
        told.update(led for row in rows for led in row.leds)
        if much > where.get(key, (-1,))[0]:
            where[key] = much, rows, *more
    for rows, ma, pins, _ in c.scenes:
        limits = {n: strength(c, n) for n in pins}              # LEDs that need fewer volts than usual ones take more, so a resistor has to keep them a fifth below the limit. And it doesn't count on the ohms of a pin and an LED, which are estimates
        over = [(n, [row for row in rows if n in dict(row.needs) and ma[row.key] > 0.01 * pins[n]]) for n, (_, limit, _) in limits.items() if pins[n] > limit]
        weak = {tuple(row.key for row in some): limited(c, {n: pins[n]}, some, ma, min(20, 0.8 * limits[n][0])) for n, some in reversed(over) if sum(ma[leds[0]] for leds in {row.leds for row in some}) > 0.5 * pins[n]}              # of two pins for the same LEDs the first one
        bare = [row for row in rows if row.ohms < 1 and (not row.leds[1:] or ma[row.key] > ruins or weak)]          # enough of them in a row take all the volts themselves
        bright = collections.defaultdict(list)
        for row in rows:
            if row in bare or ma[row.key] > ruins and row.ohms >= 1:
                bright[row.behind or row.key].append(row)
        for some in bright.values():
            volts, most = max(row.left for row in some), max(ma[row.key] for row in some)
            share = max(1, min((ma[key] for key in some[0].behind), default=0) / max(most, 1e-9))              # so many of them share what comes through their resistor
            size = max(1, 1e3 * volts / min([20 * share, 200 / max(volts, 1), *(0.8 * least for least, *_ in limits.values())]))           # ohms. A usual resistor can take a quarter of a watt
            for row in some if some[0] not in bare else ():
                say(single, (None, row.key), max(ma[row.key], ruins + 1), [row], lambda: "more than %d ruins a usual LED" % ruins, [], 0, size)
            if some[0] in bare:
                who = called(c, some)[0] if some[0].leds[1:] else ""
                say(found, ("bare", who or some[0].key[0]), 0, some, ("%s have no resistor in their row, so they" % who if who else "%s has no resistor from %s to %s, so it" % some[0].key) + " can draw excessive current", "put {} in series", (resistors(some), size))
        for one in weak.values():
            (small, size, more), (n,), first, (who, isOne) = needed(c, one), one.pins, one.rows[0], called(c, one.rows)
            others = one.others if one.total > 1.05 * one.lights else []
            if bright:                                          # that is said already, and its size has to be enough for this pin, too
                yield advised("", "", (resistors(small), size), (one.others, more))
            elif all(row.behind == first.behind for row in one.rows):
                say(single, (n, first.key), one.total, one.rows, limits[n][2], others, more, size * bool(small))
            else:
                shared = next((i for i in (1, 2) if all((row.key[0], row.key[i]) == (first.key[0], first.key[i]) for row in one.rows)), None)            # the LEDs are in one part and have this pin in common, as in a digit
                isSeveral = shared and len({key[shared] for key in c.leds if key[0] == first.key[0]}) > 1
                also = ", or a transistor between %s and %s%s" % (name((first.key[0], first.key[shared])), name(n), ", and so for each digit" * isSeveral) if shared else ", or give them pins of their own"
                say(found, first.key[0] if shared else n, one.total, one.rows, "%s get%s about %d mA%s, and %s" % (
                    listed([who, *others]), "s" * (isOne and not others), round(float("%.2g" % one.total)), " together" * (not isOne or bool(others)), limits[n][2](n)), *mended(c, one, small, size, more, also))
    groups = collections.defaultdict(list)
    for (n, key), (much, rows, harm, others, more, size) in single.items():
        if not n or not all((None, row.key) in single for row in rows):             # else what is enough for each of these LEDs is enough for their pin, too
            groups[(not n, key[0], rows[0].ohms, bool(others), bool(more)) if many[key[0]] > 1 else (n, rows[0].behind)].append((much, rows, harm, n, others, more, size))            # one message for the LEDs of one part with the same resistors
    for some in groups.values():
        rows, others, at = [row for _, rows, *_ in some for row in rows], [*dict.fromkeys(id for *_, ids, _, _ in some for id in ids)], dict.fromkeys(n for _, _, _, n, *_ in some if n)
        (who, isOne), much, (more, size) = called(c, rows), round(float("%.2g" % max(ma for ma, *_ in some))), (max(one[i] for one in some) for i in (-2, -1))
        isPart, isEach = len(some) > 1 and many[rows[0].key[0]] > 1 and all(len(rows) == 1 for _, rows, *_ in some), len({row.behind for row in rows}) > 1             # several LEDs of one part, and not several digits
        how = " together" + " at each pin" * (len(at) > 1) if others else "" if isOne else " each" if isPart or not at else " together" * (len({row.leds for row in rows}) > 1)
        where = " with each" * isEach + (" of the LEDs" if isEach else " with " + who) * bool(others)
        steps = (["take {} or more for " + listed(others)] if more else []) + ["put {} in series%s instead of %.3g ohms" % (where, rows[0].ohms)] * bool(size)
        say(found, (next(iter(at), None), rows[0].key), much, rows, "%s get%s %sabout %d mA%s, and %s" % (
            listed(["Each LED of " * (isPart and isOne) + who, *others]), "s" * (isOne and not others), "up to " * isPart, much, how, some[0][2](*at)), ", and ".join(steps), *[(others, more)] * bool(more), *[(resistors(rows), size)] * bool(size))
    for id, high, one in crowds(c):
        (small, size, more), (who, isOne), share = needed(c, one, VARIES), called(c, one.rows), unsure(one.rows)
        others = one.others if one.total > 1.05 * one.lights else []
        if one.total + share * one.lights > one.most:
            yield advised("", "", (resistors(small), size))          # what is said about one of these has to be enough for this, too
        lost = bool(more) * PIN * (one.total - one.lights) / len(one.pins) / 1e3            # V in each pin for the other resistors. Without these the LEDs get more
        lights = one.lights / max(0.1, 1 - lost / min(max(row.left, 0.01) for row in one.rows))
        if {row.key for row in small} <= told or more and lights * (1 - share) <= 0.9 * one.most:               # what is said above is enough for this, too, or the others are
            small = []
        if one.total - share * one.lights > one.most and (more or small):
            say(found, frozenset(row.behind for row in one.rows), one.total, one.rows, "%s get%s about %d mA %s %d pins of %s, and all its pins together may %s %d at most" % (
                listed([who, *others]), "s" * (isOne and not others), round(float("%.2g" % one.total)), "from" if high else "that go into", len(one.pins), id, "give" if high else "take", one.most), *mended(c, one, small, size, more))
    yield from (advised(c.parts[rows[0].leds[0][0]].field, "%s. %s" % (words, fix[0].upper() + fix[1:]), *sizes) for _, rows, words, fix, *sizes in found.values())


def loaded(c):
    """No pin of a board gives or takes too much through resistors and diodes. If most of it goes through LEDs, shining() says so"""
    c = Driven(c)
    for n in [n for n in c.field if c.parts[n[0]].kind == "board" and c.role(n) == "io" and not c.level(n)]:
        (least, most, harm), (links, ends, drives), worst = strength(c, n, exact=True), c.load(n), None
        for high in (True, False) if links and most < math.inf else ():
            ma, pins = c.currents({(n, high)}, next(iter(links.values())))
            lights = sum(ma[leds[0]] for leds in {row.leds for row in c.lit if row.needs <= {(n, high)} and row.key in ma})
            if pins[n] > max(most, 2 * lights):
                worst, most = (high, ma), pins[n]
        if not worst:
            continue
        (high, ma), here = worst, c.nets.root(n)
        volts = max(abs(c.pushes(n, high) - end) for end in ends)
        need, has = 1e3 * volts / min(20, least), 1e3 * volts / most - PIN          # ohms. What it suggests doesn't count on those in the pin
        first = list(dict.fromkeys(key[0] for key, one in links.items() if here in (one.high, one.low) and abs(ma.get(key, 0)) > 0.01 * most))
        sizes = [c.parts[id].row["value"] for id in first if c.parts[id].row["type"] == "resistor"]
        if len(sizes) < len(first):
            fix, least = "Put {} in series", need - has
        elif sizes[1:]:
            least = larger([(volts, ohms(size)) for size in sizes], min(20, least))
            small = [id for id, size in zip(first, sizes) if ohms(size) < least]
            fix = "Take ones with {} or more" if small == first else "Take {} or more for " + listed(small)
        else:
            fix, least = "Take {} or more instead of " + sizes[0], ohms(sizes[0]) + need - has
        yield advised(c.parts[first[0]].field, "%s about %d mA through%s while %s is %s, and %s. %s%s" % (
            listed(first) + (" let" if first[1:] else " lets"), round(float("%.2g" % most)), " together" * bool(first[1:]), name(n), "high" if high else "low", harm(n), fix, "" if drives else ", or put a transistor in between"), (small if sizes[1:] and len(sizes) == len(first) else first if len(sizes) == len(first) else [c.parts[first[0]].id + "'s"], least))


def starved(c):
    """No LED takes the current from the others on the same resistor, because it needs fewer volts"""
    found, usual = {}, {row.key: row for row in c.lit}
    for rows, ma, *_ in c.scenes:
        dim = collections.defaultdict(list)                     # the one that takes it -> those that get less than a third, of that and of what they would get alone
        for row in rows:
            rivals = [other for other in rows if other.behind & row.behind and other.volts < row.volts - 0.01 and ma[other.key] > 3 * ma[row.key]]
            if rivals and row == usual[row.key] and ma[row.key] < row.alone / 3:
                dim[max(rivals, key=lambda other: ma[other.key])].append(row)
        for first, some in dim.items():
            (who, one), (top, _), got = called(c, some), called(c, [first]), max(ma[row.key] for row in some)
            what = "stay%s dark while %s is on" % ("s" * one, top) if got < 1e-3 else "get%s only about %.2g mA while %s gets %s" % ("s" * one, got, top, ("%.0f" if ma[first.key] >= 1 else "%.2g") % ma[first.key])
            need = "%s needs" % who if one else "the others need" + " together" * bool(some[0].leds[1:])
            found.setdefault(who, problem(c.parts[some[0].leds[0][0]].field, "%s %s. They share a resistor, %s takes only %.2g V, and %s %.2g. Give each of them a resistor of its own" % (who, what, top, first.volts, need, min(row.volts for row in some)), "warning"))
    yield from found.values()


def hot(c):
    """No resistor turns more into heat than it can take for long. That is a quarter of a watt, unless its name says more. Most buttons are pressed for a moment only, so it says if somebody has to hold one down for that"""
    levels, (timers, buttons) = [volts for volts, _ in c.levels.values()], ({id for id, part in c.parts.items() if part.row["type"] == kind} for kind in ("ne555", "button"))
    still = {*c.half_open, *timers}
    bright = {key for scene in c.scenes for key, ma in scene.ma.items() if key in c.leds and ma > 1e3 * TOO_MUCH}               # shining() says that already, and what it suggests stays cool
    for part in (part for part in c.parts.values() if part.row["type"] == "resistor"):
        (link,), said = c.linked(part), watts_in(part.row.get("name", ""))
        most = said or 0.25
        if not levels or (max(levels) - min(levels)) ** 2 < 1.1 * most * link.ohms:
            continue
        watts, row = 0, None
        for shut in [still | buttons] + [still] * bool(buttons):                  # first with all buttons up
            if watts < 1.1 * most:
                rows = [row for one in (link, link._replace(high=link.low, low=link.high)) for row in c.rows(one, shut) if not any(isinstance(n, tuple) for n, _ in row.needs)]
                most_first = sorted(rows, key=lambda row: -row.alone)[:4]
                watts, row = max(((c.currents(row.needs, link)[0][link.key] ** 2 * link.ohms / 1e6, row) for row in most_first), key=lambda one: one[0], default=(0, None))
        if watts < 1.1 * most or bright & {*row.leds}:
            continue
        closed = [id for id in c.parts if id in dict(row.needs) and "closes" in c.parts[id].type]
        on, held = [id for id in closed if id not in buttons], [id for id in closed if id in buttons]
        when = " and ".join(words % listed(ids) for words, ids in (("%s are on" if on[1:] else "%s is on", on), ("somebody holds %s down", held)) if ids)
        larger = next(("%g" % size for size in WATTS if size > 1.6 * watts), None)
        fixes = ["one for %s W, with %sW in its name" % (larger, larger)] * bool(larger) + ["one with %s or more" % resistor(row.left ** 2 / (0.8 * most))] * (row.ohms < 1)
        yield problem(part.field, "%s turns about %g W into heat%s, and %s. Take %s" % (
            part.id, float("%.2g" % watts), when and " while " + when, "its name says %g W" % said if said else "most resistors can take only a quarter of a watt", ", or ".join(fixes) or "several that share it"), "warning")


def crowded(c):
    """A pin takes one wire, and a strip of a breadboard one in each open hole. More of them need a strip of their own."""
    room, easy, uses = collections.Counter(), collections.Counter(), collections.defaultdict(list)       # place -> how many wires it takes, and how many of them not in front of a USB socket; the places that a wire can choose from -> [(its number, this end, the other end)]
    for part in c.parts.values():
        if part.kind == "breadboard":
            holes, _, _, cables = part.open(c.parts.values())
            room.update((part.id, strip) for _, strip, _ in holes)
            easy.update((part.id, strip) for _, strip, at in holes if all(clear(at, *box) for box in cables))
        else:
            room.update((part.id, pin) for pin, at in part.places.items() if at and ("on" not in part.row or pin in part.screws))

    def home(end):
        """The places for a wire to this end: its pins, or the strips they are plugged into. None for a solder pad, which takes any number."""
        id, _, pin = end.partition(":")
        part = c.parts[id]
        if part.kind == "breadboard":
            return frozenset([(id, split(pin)[0])])
        bread = part.row.get("on", "").partition(":")[0]
        holes = part.holes(c.parts[bread]) if bread else {}
        return frozenset((bread, split(holes[p])[0]) if p in holes else (id, p) for p, at in part.places.items() if at and split(p)[0] == split(pin)[0])

    for i, wire in enumerate(c.plan["wires"]):
        for end, other in ((wire["from"], wire["to"]), (wire["to"], wire["from"])):
            uses[home(end)].append((i, end, other))
    uses.pop(frozenset(), None)
    plugged = {id: max(([(i, node(other)[0]) for i, _, other in some] for places, some in uses.items() if places <= {(id, pin) for pin in part.places if split(pin)[0] in QWIIC}), key=len, default=[]) for id, part in c.parts.items() if part.qwiics}           # part -> what is at the other end of each of its Qwiic cables
    spare = {id: c.parts[id].qwiics - len(some) for id, some in plugged.items()}
    for id, some in plugged.items():                        # each part with two sockets passes the bus on, so those come first
        keep, steps = c.parts[id].qwiics, []
        row = sorted(some, key=lambda one: (c.parts[one[1]].kind != "board", -spare.get(one[1], 0))) if spare[id] < 0 else ()
        for k, (_, far) in enumerate(row[keep:], keep):
            host = next((other for _, other in row[:k] if spare.get(other, 0) > 0), None)
            if host:
                steps.append("%s into %s" % (far, host))
                spare[host] -= 1
        if steps and len(steps) == len(row) - keep:
            yield problem("wires.%d" % some[keep][0], "%s has %d socket%s for a Qwiic cable, and %d cables. A part with two sockets passes the bus on, so plug %s instead" % (id, keep, "s" * (keep > 1), len(row), listed(steps)), "warning")
            uses = collections.defaultdict(list, {places: wires for places, wires in uses.items() if not places & {(id, pin) for pin in c.parts[id].places if split(pin)[0] in QWIIC}})
    full, shut = [], collections.defaultdict(list)                          # too many wires; no open hole at all
    for places in uses:
        wires, fit = sorted(wire for p, some in uses.items() if p <= places for wire in some), sum(room[p] for p in places)
        n = node(uses[places][0][1])
        if not fit:
            shut[n[0]].append((wires[0][0], n))
        elif len(wires) > fit:
            full.append((places, wires, fit, n, "%s has %d wires but room for %d%s" % (name(n), len(wires), fit, " beside it" if "on" in c.parts[n[0]].row else "")))
    for id, found in shut.items():
        part, field, words, fits = c.parts[id], "wires.%d" % found[0][0], "Take another strip", None
        if part.kind != "breadboard":
            field, (words, fits) = part.field + ".on", part.fits(c.parts[part.row["on"].partition(":")[0]], c.parts, c.plan["wires"])
        yield problem(field, "There is no open hole for a wire at %s. %s" % (name(*[n for _, n in found[:6]]), words), "warning", accepted=fits)
    if not full:
        return
    places, wires, fit, n, _ = full[0]
    start, ends = "%s:%s" % n, {other: home(other) for _, _, other in wires}
    there = min((p for p in c.parts.values() if p.kind == "breadboard"), key=lambda p: p.id not in {id for id, _ in places}, default=None)
    bread = there or Part({"id": "bb", "type": "breadboard"}, 0)
    if not there:
        room.update((bread.id, strip) for _, strip, _ in bread.open([])[0])
        easy = room

    def short(strip, room=room):
        """How many holes are missing if all of these wires meet in this strip"""
        here = frozenset([(bread.id, strip)])
        inside = list(ends.values()).count(here)                            # they need no wire of their own any more
        return max(0, len(uses.get(here, ())) - inside + 1 + len(ends) - inside - room[bread.id, strip])

    level, root, net = c.level(n), c.nets.root(n), lambda strip: c.nets.root((bread.id, strip))
    rails = (("tp", "bp") if level[0] else ("tn", "bn")) if level and "rails" in bread.type else ()      # a supply gets a rail
    strips = [*rails, *("%d%s" % (i + 1, half) for half in "tb" for i in range(bread.type["columns"]))]
    free = [s for s in strips if (bread.id, s) not in places and (net(s) == root or not c.net.get(net(s)))]
    said = listed([text for *_, text in full[:4]])
    if not free:
        yield problem("wires.%d" % wires[0][0], "%s. %s has no free strip to share, so add another breadboard" % (said, bread.id), "warning")
        return
    strip = min(free, key=lambda s: (short(s), short(s, easy), net(s) != root))        # with enough room, then not in front of a USB socket, then one that this pin is wired to already
    stay = fit - 1 if short(strip) else 0                                   # too many for one strip: those that have room stay
    new = "%s:%s" % (bread.id, strip)
    steps = ["%s to %s" % (start, end) for end in [*ends][:stay]] + ["%s to %s" % (start, new)] + ["%s to %s" % (new, end) for end in [*ends][stay:] if ends[end] != {(bread.id, strip)}]
    yield problem("wires.%d" % wires[0][0], "%s. %s one wire from %s to %s and the others from there, such as %s"
                  % (said, "Lead" if there else "Add a breadboard called bb. Lead", "each" if len(full) > 1 else "it", bread.id, ", ".join(steps)), "warning")


def check(plan):
    """What is wrong with a complete plan, as a circuit. Errors first."""
    c = Circuit(plan)
    found = [*unsettled(c), *plugged(c)] + c.shorts + [p for rule in (connected, supplied, unplugged, voltages, sharing, buses, choice, one_way, carried, opened, gated, withstood, zeners, regulated, listening, enabled, seeing, coils, contrast, lamps, shining, loaded, starved, hot, crowded) for p in rule(c)]
    return sorted(as_wired(c, settled(found)), key=lambda p: p["level"] == "warning")


def as_wired(c, found):
    """The same with the names that the plan has. Two contacts of a board can be one pin for the circuit, such as D4 and A4 of a small Nucleo, and who has wired the one has nothing at the other"""
    names = collections.defaultdict(dict)                       # such a pin -> what the plan calls it
    for end in (wire[k] for wire in c.plan["wires"] for k in ("from", "to")):
        names[c.chip_pin(end)][node(end)[1]] = None
    for (id, pin), used in names.items():
        other = [one for one in used if one != pin]
        if other and pin not in used:
            words, said = r"(?<![\w.])%s(?=(?:(?:, | and )[\w.]+)* of %s(?![\w-]))" % (re.escape(pin), re.escape(id)), other[0]
        elif other and c.parts[id].kind == "board":
            words, said = r"(?<![\w.])%s of %s(?![\w-])" % (re.escape(pin), re.escape(id)), "%s of %s (joined with %s)" % (pin, id, listed(other))
        else:
            continue
        found = [{**p, "message": re.sub(words, said, p["message"])} for p in found]
    return found
