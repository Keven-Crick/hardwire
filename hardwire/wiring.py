"""The wiring plan: what is wired to what.

The plan is the file wiring.json in the project folder. contracts/wiring.schema.json says what can be in it, and
static/parts.json what the parts are, see catalogue.py. complete() fills in what a plan leaves open: every setting gets its
value, see names.py, and every pin its own name. Then circuit.py looks at it as a circuit, and each rule in checks.py finds one
kind of mistake.

Copyright (c) 2026 Keven Crick. SPDX-License-Identifier: MIT"""
from __future__ import annotations

import collections
import json
import math
import pathlib
import re
import threading

from . import stl_mesh                              # and below: what this file needs, and a few that others ask for as wiring.X
from .case import ASKED, case_file, case_made, case_maker, nodejs, printed_case
from .catalogue import COLUMN, MOST_VOLTS, OWN, PITCH, QWIIC, SCHEMA, TYPES, Part, apart, clear, has_qwiic, is_family, listed, real_row, sizes_with_pins, split, usual
from .checks import check, most_ma
from .circuit import CLOSED, GLOW, Circuit, Groups, node, ohms
from .contract import File, Refused
from .files import LARGEST_MODEL, LARGEST_SIM, MODELS, SIMS, local_file, outside, own_file
from .media import write_private
from .names import AMPERES, AMPS, FARADS, OHMS, PRINT, WORDS, alike, amount, battery_volts, chip_of, filled, gives, heard, plainly, size_named, spell, values_in, volts_in, watts_in
from .schema import follow, problem, problems as misfits

FILE = "wiring.json"
EVERY = {"id", "type", "name", "note", "item", "on", "at", "turn", "model", "avg_ma", "sleep_ma", "duty", "cable_mm"}  # fields that any part can have
LOCK = threading.Lock()                                                    # several agents can change the plan of one folder
OPEN = threading.Lock()                                                    # Windows can't replace a file while somebody has it open
BATTERY_EFFICIENCY = 0.85
BATTERY_NOTE = "Rough estimate only; real battery life depends on temperature, regulator quiescent draw, and battery discharge curve."


def complete(data, folder=None):
    """-> (the plan with nothing left open, or None; what is wrong with it)"""
    found = misfits(data, SCHEMA)
    if found:
        return None, [{**p, "level": "error"} for p in found]
    parts, rows, wires, broken, seen, assumed = {}, [], [], set(), set(), []
    measured = {}

    for i, row in enumerate(data["parts"]):
        row = {**row, "on": real_row(row["on"])} if "on" in row else row
        field, t = "parts.%d." % i, TYPES.get(row["type"])
        before = len(found)
        if row["id"].lower() in map(str.lower, [*parts, *broken]):         # who presses button A doesn't want to look at the letter
            found.append(problem(field + "id", "%s is the id of another part" % row["id"]))
        if t is None:
            found.append(problem(field + "type", "is not a known part. For anything else use module, chip or board, with name and pins", accepted=list(TYPES)))
        else:
            row, doubts = filled(row)
            t = TYPES[row["type"]]                  # a supply can be a battery
            settings = t.get("settings", {})
            for key in row:
                if key not in EVERY and key not in settings and not (t.get("own") and key in OWN) and not (key == "mm" and "columns" in t):
                    found.append(problem(field + key, "%s has no such setting" % row["type"], accepted=list(settings) or None))
                elif isinstance(settings.get(key), list) and row[key] not in settings[key]:
                    found.append(problem(field + key, "is not a value for %s" % row["type"], accepted=settings[key]))
            if t.get("own"):
                found += [problem(field + key, "is missing. A %s needs it" % row["type"]) for key in ("name", "pins") if not row.get(key) and not (key == "pins" and "qwiic" in row and row["type"] == "module")]
                if "qwiic" in row and "dip" in t:
                    found.append(problem(field + "qwiic", "is for a module or a board. A chip has no such socket"))
                roles, gives = {}, {split(pin)[0]: volts for pin, volts in row.get("gives", {}).items()}
                for k, (pin, role) in enumerate(map(str.split, row.get("pins", ()))):
                    if "qwiic" in row and split(pin)[0] in QWIIC:
                        found.append(problem(field + "pins.%d" % k, "comes along with qwiic, so leave it out here"))
                    if pin in roles and re.fullmatch(r"[Pp]\d{1,2}", pin):
                        found.append(problem(field + "pins.%d" % k, "%s is there twice, and its second pin would be called %s.2, like pin 2 of a port. Give it another name" % (pin, pin)))
                    if roles.setdefault(split(pin)[0], role) != role:
                        found.append(problem(field + "pins.%d" % k, "%s can't be %s and %s. Pins with the same name are one pin inside the part" % (pin, roles[split(pin)[0]], role)))
                found += [problem(field + "gives", "must say how many volts %s gives, because it is a supply" % pin) for pin, role in roles.items() if role == "supply" and pin not in gives]
                row = {**row, "gives": gives} if gives else row
                if "sim" in row:
                    sim = row["sim"]
                    if outside(sim) or (folder is not None and not local_file(folder, sim)):
                        found.append(problem(field + "sim", "must be a file in the project folder"))
                    if not row.get("address"):
                        found.append(problem(field + "address", "is needed for a simulated I2C part, such as 0x6B"))
                    if not {"i2c-sda", "i2c-scl"} <= set(roles.values()) and "qwiic" not in row:
                        found.append(problem(field + "pins", "a simulated I2C part needs i2c-sda and i2c-scl pins"))
            name = row.get("model", "")
            if outside(name):
                found.append(problem(field + "model", "must be a file in the project folder"))
            elif folder is not None and name.endswith(".stl"):
                path = local_file(folder, name, (".stl",))
                try:
                    if not path:
                        raise ValueError("choose an STL file in the project folder")
                    if path not in measured:
                        measured[path] = stl_mesh.part_box(path)
                    row = {**row, "model_mm": measured[path]}
                except (OSError, ValueError) as e:
                    found.append(problem(field + "model", "%s can't be used: %s" % (name, e.strerror if isinstance(e, OSError) else e)))
            assumed += [{"part": row["id"], "message": doubt} for doubt in doubts]
            if row["type"] == "resistor" and not ohms(row["value"]):
                found.append(problem(field + "value", "must be a resistance, such as 220 or 4.7k. One of 0 ohms is a wire: leave it out and join its two ends"))
            if row["type"] == "fuse" and not re.fullmatch(r"[\d.]+m?A", row["value"], re.I):
                found.append(problem(field + "value", "must be a current, such as 500mA or 2A"))
            if "columns" in t and "mm" in row and (len(row["mm"]) < 3 or min(row["mm"]) < 0.5):
                found.append(problem(field + "mm", "needs all three: width, depth and thickness of the board with holes that it becomes, such as [13, 29, 1.6]"))
            if "volts" in settings and "volts" not in row and len(found) == before:
                what = {"zener": "A zener diode", "lm317": "An LM317", "regulator": "Any other regulator"}.get(row["type"]) or "A " + row["size"]
                found.append(problem(field + "volts", "is missing. %s has no usual voltage" % what))
            elif t.get("loses") and len(found) == before and "size" in row and row["volts"] != (always := usual(t, "volts", row["size"]) or row["volts"]):
                fits = next((size for size, volts in settings["volts"]["default"].items() if volts == row["volts"]), "IN GND OUT or GND OUT IN")
                found.append(problem(field + "size", "An %s always gives %g V. For %g V its size is %s" % (row["size"], always, row["volts"], fits), accepted=settings["size"]))
            if row["type"] == "battery" and "mm" in row:
                *flat, high = row["mm"]
                row = {**row, "mm": [*sorted(flat), high]}              # its wires come out at a short side
                if len(flat) < 2 or min(row["mm"]) < 1:
                    found.append(problem(field + "mm", "needs all three: width, depth and height, such as [34, 54, 10]"))
        if len(found) > before:
            broken.add(row["id"])
        else:
            parts[row["id"]] = Part(row, i)
            rows.append(row)

    case = data.get("enclosure", {})
    if case.keys() & {"base", "lid", "high", "parts"} and not case.keys() >= {"base", "parts"}:
        found.append(problem("enclosure", "a case of your own needs base, its .stl file, and parts, which says where the board lies in it, such as {\"mcu\": [0, 0, 3.6]}"))
    found += [problem("enclosure." + key, "must be a file in the project folder") for key in ("base", "lid") if outside(case.get(key, ""))]
    pieces = case.get("pieces", {})
    if pieces and "base" not in case:
        found.append(problem("enclosure.pieces", "are for a case of your own, so they need base and parts"))
    found += [problem("enclosure.pieces.%s.file" % name, "must be a file in the project folder") for name, piece in pieces.items() if outside(piece["file"])]
    found += [problem("enclosure.pieces." + name, "is the name of something else. Choose another one") for name in pieces if name in ("base", "lid", "both")]
    found += [problem("enclosure.pieces.%s.%s" % (name, key), "there is no part called %s" % piece[key], accepted=list(parts))
              for name, piece in pieces.items() for key in ("press", "light") if key in piece and piece[key] not in parts and piece[key] not in broken]
    found += [problem("enclosure.parts." + id, "there is no part called %s" % id, accepted=list(parts)) for id in case.get("parts", {}) if id not in parts and id not in broken]
    found += [problem("enclosure.outside.%d.part" % i, "there is no part called %s that could be in the case" % row["part"], accepted=[id for id, p in parts.items() if p.kind != "breadboard"])
              for i, row in enumerate(case.get("outside", ())) if row["part"] not in broken and (row["part"] not in parts or parts[row["part"]].kind == "breadboard")]
    names, bays = {id.lower() for id in (*parts, *broken)}, [row["id"] for row in case.get("bays", ())]
    for kind, i, row in ((kind, i, row) for kind in ("bays", "pockets", "cutouts") for i, row in enumerate(case.get(kind, ()))):
        field, known = "enclosure.%s.%d." % (kind, i), [*parts, *(bays if kind != "bays" else ())]
        if row["id"].lower() in names:
            found.append(problem(field + "id", "%s is the id of something else in this plan" % row["id"]))
        names.add(row["id"].lower())
        if "part" in row and row["part"] not in known and row["part"] not in broken:
            found.append(problem(field + "part", "there is no part%s called %s" % (" or bay" * (kind != "bays"), row["part"]), accepted=known))
        if "cable" in row and row["cable"]["part"] not in parts and row["cable"]["part"] not in broken:
            found.append(problem(field + "cable.part", "there is no part called %s" % row["cable"]["part"], accepted=[*parts]))
        if kind == "cutouts" and row.keys() & {"w", "h", "diameter"} not in ({"w", "h"}, {"diameter"}):
            found.append(problem(field + "w", "needs w and h, or only diameter"))
        if "z" in row and row["face"] in ("base", "lid"):
            found.append(problem(field + "z", "goes only with an opening in a side"))

    bat = data.get("battery")
    if bat is not None:
        if bat["mah"] <= 0:
            found.append(problem("battery.mah", "must be greater than 0"))
        if "efficiency" in bat and bat["efficiency"] <= 0:
            found.append(problem("battery.efficiency", "must be greater than 0"))

    taken = {}
    for part in sorted(parts.values(), key=lambda p: -math.prod(p.size or ())):     # the largest first, because it needs the most room
        if "on" not in part.row:
            continue
        id, _, hole = part.row["on"].partition(":")
        if id in broken:
            continue
        if id not in parts or parts[id].kind != "breadboard":
            found.append(problem(part.field + ".on", "%s is not a breadboard of this plan" % id, accepted=[p.id for p in parts.values() if p.kind == "breadboard"]))
            continue
        holes = part.holes(parts[id])
        if holes is None:
            words, fits = part.fits(parts[id], parts, data["wires"])
            best = not hole and next((f for f in fits if f["turn"] == part.row.get("turn", f["turn"])), None)
            if best:                                            # on: "bb" says only which breadboard
                part.row.update({k: v for k, v in best.items() if v})
                holes = part.holes(parts[id])
            else:
                found.append(problem(part.field + ".on", ("%s doesn't fit there. " % part.id if fits else "") + words, accepted=fits))
        for pin, hole in (holes or {}).items():
            if taken.setdefault((id, hole), part.id) != part.id:
                found.append(problem(part.field + ".on", "%s would be in hole %s, where %s already is" % (pin, hole, taken[id, hole])))
                break

    for i, wire in enumerate(data["wires"]):
        ends = {}
        for key in ("from", "to"):
            id, _, pin = wire[key].partition(":")
            if id in parts:
                own = parts[id].pin(pin)
                if own:
                    ends[key] = "%s:%s" % (id, own)
                else:
                    words, some = parts[id].unknown(pin)
                    found.append(problem("wires.%d.%s" % (i, key), words, accepted=some))
            elif id not in broken:
                found.append(problem("wires.%d.%s" % (i, key), "there is no part called %s" % id, accepted=list(parts)))
        if len(ends) == 2:
            sockets = [end for end in ends.values() if node(end)[1] == "QWIIC"]
            if node(ends["from"]) == node(ends["to"]):
                found.append(problem("wires.%d" % i, "both ends are the same pin"))
            elif len(sockets) == 1:
                found.append(problem("wires.%d" % i, "%s is a whole socket, and the other end isn't one. For a cable with loose ends wire each of its contacts: %s" % (sockets[0], listed([*QWIIC]))))
            elif frozenset(ends.values()) in seen:
                found.append(problem("wires.%d" % i, "this wire is there twice"))
            seen.add(frozenset(ends.values()))
            whole = {key: value for key, value in wire.items() if key != "color"}                # a cable with two plugs is its four wires
            wires += [{**whole, **{key: end.replace(":QWIIC", ":" + contact) for key, end in ends.items()}} for contact in QWIIC] if len(sockets) == 2 else [{**wire, **ends}]
    wires = in_sockets(parts, wires)
    left = [row for row in data.get("unresolved", ()) if row.get("part") in (None, *parts)]             # of a part that is gone, nothing is left to settle
    left += [row for row in assumed if row not in left]
    return (None if found else {**{k: v for k, v in data.items() if k != "unresolved"}, **({"unresolved": left} if left else {}), "parts": rows, "wires": wires}), found


def in_sockets(parts, wires):
    """The same wires, each with the number of its socket where a part has two for a Qwiic cable and the plan leaves open which one. The wires of a cable stay together: all from the same part, and those with loose ends also if they come from several"""
    wires = [*map(dict, wires)]
    for part in parts.values():
        sockets, cables = [{} for _ in range(part.qwiics)], collections.defaultdict(list)           # {contact: (the part at the other end, is it in a socket, too)}; such an end -> its wires here
        for wire, key, other in ((wire, *keys) for wire in wires for keys in (("from", "to"), ("to", "from"))) if part.qwiics > 1 else ():
            (id, pin), (far, its), place = node(wire[key]), node(wire[other]), split(wire[key])[1]
            if id == part.id and pin in QWIIC and place:
                sockets[int(place) - 1][pin] = far, its in QWIIC
            elif id == part.id and pin in QWIIC:
                cables[far, its in QWIIC].append((wire, key, pin))
        for end, some in cables.items():
            fits = [i for i, used in enumerate(sockets) if not used.keys() & {pin for *_, pin in some} and all(there == end or not (there[1] or end[1]) for there in used.values())]
            for wire, key, pin in some if fits else ():
                i = min(fits, key=lambda i: end not in sockets[i].values())
                if pin not in sockets[i]:
                    wire[key], sockets[i][pin] = "%s:%s.%d" % (part.id, pin, i + 1), end
    return wires


def power(plan):
    """Average power budget and optional battery-life estimate for a complete plan, or None if not requested. No estimate while the current of a part is unknown."""
    if "battery" not in plan and not any(row.keys() & {"avg_ma", "sleep_ma", "duty"} for row in plan["parts"]):
        return None
    breakdown, missing, raw_total = {}, [], 0.0
    tenths = lambda ma: round(ma, 1) or float("%.1g" % ma)              # only for what is worked out, not for what the plan says. A board that sleeps needs little, but not 0
    for i, row in enumerate(plan["parts"]):
        part = Part(row, i)
        peak = most_ma(part)
        has_avg, has_sleep = "avg_ma" in row, "sleep_ma" in row
        if has_avg or has_sleep:
            duty = float(row.get("duty", 1.0))
            sleep = float(row.get("sleep_ma", 0.0))
            if has_avg:
                active, source = float(row["avg_ma"]), None
            elif duty == 0.0:
                active, source = 0.0, None
            elif peak is not None:
                active, source = float(peak), "peak_ma"
            else:
                missing.append(part.id)
                continue
            effective = duty * active + (1.0 - duty) * sleep
            raw_total += effective
            breakdown[part.id] = {"avg_ma": active, "sleep_ma": sleep, "duty": duty, "effective_ma": tenths(effective), **({"source": source} if source else {})}
        elif peak is not None:
            duty = float(row.get("duty", 1.0))
            active = float(peak)
            effective = duty * active
            raw_total += effective
            breakdown[part.id] = {"avg_ma": active, "sleep_ma": 0.0, "duty": duty, "effective_ma": tenths(effective), "source": "peak_ma"}
        elif part.kind == "board" or (part.kind not in ("breadboard", "small", "power") and "power" in part.roles.values()):
            missing.append(part.id)
    out = {"parts": breakdown, "total_avg_ma": tenths(raw_total)}
    if "battery" in plan:
        mah = float(plan["battery"]["mah"])
        efficiency = float(plan["battery"].get("efficiency", BATTERY_EFFICIENCY))
        usable = mah * efficiency
        out["battery"] = {"mah": mah, "efficiency": efficiency, "usable_mah": round(usable, 1)}
        hours = usable / raw_total if raw_total > 0 and not missing else None
        out["estimated_hours"], out["estimated_days"] = (float("%.2g" % hours), float("%.2g" % (hours / 24))) if hours else (None, None)     # two digits are all that such an estimate is good for
    if missing:
        out["missing"] = missing
    note = BATTERY_NOTE
    if missing:
        what = listed(missing)
        note += " Not included (no avg_ma or ma): %s." % what
        if "battery" in plan:
            note += " Set avg_ma on %s in wiring.json to estimate battery life." % what
    out["note"] = note
    return out


def load(path):
    """-> (what is in the file, or None; problems)"""
    try:
        with OPEN:
            words = pathlib.Path(path).read_text(encoding="utf-8")
        return json.loads(words), []
    except FileNotFoundError:
        return None, []
    except (OSError, ValueError, RecursionError) as e:
        return None, [problem("(whole file)", "can't be read: %s" % e)]


def look(path):
    """-> (what is in the file, the complete plan or None, problems). A mistake in the circuit leaves the plan usable, one in the file doesn't."""
    data, found = load(path)
    plan, found = (None, found) if data is None else complete(data, pathlib.Path(path).parent)
    return data, plan, check(plan) if plan else found


def read(path):
    """-> (the complete plan or None, problems)"""
    return look(path)[1:]


def parts(plan):
    """-> {part id: what it is and where it is wired}, such as {oled: SSD1306 128x64, I2C 0x3C: SCL A5, SDA A4}"""
    c, out = Circuit(plan), {}
    for part in c.parts.values():
        row, where = part.row, []
        if part.kind in ("board", "breadboard", "small", "power"):
            continue
        for pin, role in part.roles.items():
            n = c.board_pin((part.id, pin))
            if n and role not in ("power", "ground"):
                where.append("%s %s" % (pin, n[1]))
        what = [" ".join(str(x) for x in dict.fromkeys((chip_of(row) or row.get("name") or part.type["name"], size_named(row), row.get("color"))) if x)]
        what += ["%d pixels" % row["count"]] if "count" in row else []
        what += ["I2C %s" % row["address"]] if "address" in row else []
        out[part.id] = ", ".join(what) + (": " + ", ".join(where) if where else "")
    return out


SAME = {"screen": "display", "color": "colour", "epaper": "paper", "eink": "paper", "ink": "paper", "mic": "microphone", "enclosure": "case", "housing": "case"}


def either(word):
    """A pattern for a word that somebody looks for, for one of them if it means several, and for what the cards call it"""
    one = word[:-1] if len(word) > 4 and word[-1] == "s" != word[-2] else word
    return "(?:%s)" % "|".join(map(re.escape, dict.fromkeys((one, SAME.get(one.lower().replace("-", ""), one)))))


def named(words):
    """The types with all these words in their name or their sizes, else in what their card says. If none has a word that begins like that, any part of a name will do: oled is not AMOLED,
    but pixel is NeoPixel."""
    names = {kind: " ".join([kind, t["name"], t.get("chip", ""), *t.get("settings", {}).get("size", ()), *t.get("alike", {}).values(), "Qwiic STEMMA QT" * has_qwiic(t)]) for kind, t in TYPES.items()}
    cards = {kind: " ".join([*t.get("about", ()), *(t.get("planning") or ())]) for kind, t in TYPES.items()}
    fits = lambda texts, start: [kind for kind, text in texts.items() if all(re.search(start + either(w), text, re.I) for w in words.split())]
    return fits(names, r"\b") or fits(names, "") or fits(cards, r"\b")


def listing():
    """All parts except boards, by kind, for an agent that has to choose some"""
    kinds = {}
    for kind, t in TYPES.items():
        kinds.setdefault(t["kind"], []).append("%s (%s)" % (kind, t["name"]))
    return "\n".join(["The parts that the 3D view and the virtual boards know. Open some with part:<type>,<type>. For anything else take a module.",
                      *("- %s: %s" % (kind, ", ".join(rows)) for kind, rows in kinds.items() if kind != "board")])


def explain(kinds):
    """What an agent needs to know before it uses these types. A word such as knob stands for all types that have it in their name, but if
    these are many, they come without details. Without any: which there are, and what a part, a wire and the case look like."""
    types, unknown = {}, []
    for word in kinds:
        fits = [word] if word in TYPES else named(word)
        types.update({kind: card(kind) if len(fits) < 5 else TYPES[kind]["name"] for kind in fits if kind not in types})
        unknown += [] if fits else [word]
    other = "%s: not in the catalogue. Take a module for it, with its name and its pins. What its outputs give can be set by hand on a virtual board" % listed(unknown) if unknown else None
    if unknown and not types:
        raise Refused("invalid_arguments", other, problems=[problem("about", "names no known part", accepted=list(TYPES))])
    if kinds:
        return {"types": types, **({"unknown": other} if unknown else {})}
    defs = SCHEMA["$defs"]
    case = SCHEMA["properties"]["enclosure"]
    bat = SCHEMA["properties"]["battery"]
    return {"types": {kind: t["name"] for kind, t in TYPES.items()}, "part": fields(EVERY), "wire": "%s from and to: %s" % (defs["wire"]["description"], defs["end"]["description"]),
            "enclosure": {"about": case["description"], **{k: meaning(v) for k, v in case["properties"].items()}},
            "battery": {"about": bat["description"], **{k: v["description"] for k, v in bat["properties"].items()}}}


def meaning(rule):
    """What a field of the case is for. For a list of things, that and what each of their fields is for"""
    inside = follow(rule.get("items", {}), SCHEMA).get("properties")
    return {"about": rule["description"], **{k: follow(v, SCHEMA)["description"] for k, v in inside.items()}} if inside else rule["description"]


def fields(names):
    return {k: v["description"] for k, v in SCHEMA["$defs"]["part"]["properties"].items() if k in names and "description" in v}


def card(kind):
    t = TYPES[kind]
    out = {"name": t["name"], **{k: t[k] for k in ("mm", "thick", "glass", "usb_at", "buttons", "starts", "sd", "holes", "pads", "plug", "plus", "settings", "takes", "from_usb", "charges", "gives", "logic", "levels", "max", "pin_ma", "needs", "versions", "i2c", "on_i2c", "spi", "i2s", "analog", "input_only", "careful", "supply", "about", "planning") if t.get(k) not in (None, {})}}
    if t.get("own"):
        pin = SCHEMA["$defs"]["own_pin"]
        return {**out, **fields(OWN | set(t.get("settings", ()))), "roles": "%s. %s" % (pin["pattern"].partition(" (")[2].rstrip(")$").replace("|", ", "), pin["description"])}
    if "columns" in t:
        out["pins"] = "%d columns. 1t is the upper half of column 1 with the holes 1t.j to 1t.f, and 1b the lower one with 1b.e to 1b.a. 1b.c is the hole that is called c1 on the board. bb:1t is any free hole there" % t["columns"]
        out["pins"] += ". tp and tn are the upper rails, bp and bn the lower ones" * ("rails" in t)
        return out
    part = Part({"id": "x", "type": kind, **{k: v[0] for k, v in t.get("settings", {}).items() if isinstance(v, list)}}, 0)
    roles = part.roles
    if part.qwiics:
        out["qwiic"] = "%d socket%s for a Qwiic or STEMMA QT cable. A wire from QWIIC to QWIIC of another part is a whole cable with two plugs%s" % (part.qwiics, "s" * (part.qwiics > 1), ". The next part is plugged into the second socket, and so on in a row" * (part.qwiics > 1))
    if part.numbers:
        out["numbers"] = "%s. %s" % (t["numbers"], ", ".join("%s %s" % (number, split(pin)[0]) for number, pin in part.numbers.items()))
    if t["kind"] == "board":
        by_role = lambda roles: {role: " ".join(pin for pin in roles if roles[pin] == role) for role in dict.fromkeys(roles.values())}
        return {**out, "pins": {size: by_role(Part({**part.row, "size": size}, 0).roles) for size in sizes_with_pins(kind)} or by_role(roles)}
    return {**out, "pins": {pin: role + (": " + t["notes"][pin] if pin in t.get("notes", ()) else "") for pin, role in roles.items()}}


def text(plan):
    """The file: one line for each part and each wire, without the settings that have their default value. So nobody takes a guess for something that somebody has chosen, and a later version can read more in a name. But if they could be read in another way, or there is a doubt about them, they all stay"""
    rows = []
    for row in plan["parts"]:
        t, whole = TYPES[row["type"]], {k: v for k, v in row.items() if k != "model_mm"}
        short = {k: v for k, v in whole.items() if k not in t.get("settings", ()) or v != usual(t, k, row.get("size"))}
        rows.append(short if filled(short) == (whole, []) else whole)
    head = ["  %s: %s" % (json.dumps(k), json.dumps(v, ensure_ascii=False)) for k, v in plan.items() if k not in ("parts", "wires", "unresolved")]
    lists = ["  %s: [%s]" % (json.dumps(k), ",".join("\n    " + json.dumps(x, ensure_ascii=False) for x in v) + "\n  " * bool(v)) for k, v in (("unresolved", plan.get("unresolved")), ("parts", rows), ("wires", plan["wires"])) if v is not None]
    return "{\n%s\n}\n" % ",\n".join(head + lists)


def change(data, remove, add):
    """-> (the plan without what is in remove and with what is in add, {its fields: where they are in add}). A part that is there
    already is replaced."""
    parts, wires = list(data["parts"]), list(data["wires"])
    cables = {"%s-%s" % (w["from"], w["to"]): re.sub(r":QWIIC_\w+(\.\d)?", ":QWIIC", "%s-%s" % (w["from"], w["to"])) for w in wires if all(node(w[k])[1] in QWIIC for k in ("from", "to"))}          # its id -> that of its cable with two plugs
    ids = [p["id"] for p in parts] + ["%s-%s" % (w["from"], w["to"]) for w in wires] + [*dict.fromkeys(cables.values())]
    unknown = [problem("remove.%d" % i, "there is no part or wire called %s" % id, accepted=ids) for i, id in enumerate(remove) if id not in ids]
    if unknown:
        raise Refused("invalid_arguments", "Nothing was changed.", problems=unknown)
    parts = [p for p in parts if p["id"] not in remove]
    wires = [w for w in wires for id in ["%s-%s" % (w["from"], w["to"])] if not {id, cables.get(id), node(w["from"])[0], node(w["to"])[0]} & {*remove}]
    fields = {"wires.%d" % (len(wires) + i): "add.wires.%d" % i for i in range(len(add.get("wires", [])))}
    for i, new in enumerate(add.get("parts", [])):
        at = next((i for i, p in enumerate(parts) if p["id"] == new.get("id")), len(parts))
        parts[at:at + 1] = [new]
        fields["parts.%d" % at] = "add.parts.%d" % i
    case = data.get("enclosure", {})
    if "outside" in case:                           # what is gone lies nowhere
        data = {**data, "enclosure": {**case, "outside": [row for row in case["outside"] if any(p.get("id") == row["part"] for p in parts)]}}
    return {**data, "parts": parts, "wires": wires + add.get("wires", [])}, fields


MAKE = {"enclosure_preview", "enclosure_export"}      # the arguments that make a case


def printable(plan):
    """Refuses a plan whose board is sold in a case. One that the agent has drawn itself can go around the other parts."""
    board = next((TYPES[p["type"]]["name"] for p in plan["parts"] if TYPES[p["type"]].get("cased")), None)
    if board and "base" not in plan.get("enclosure", {}):
        raise Refused("not_possible", "%s is sold in a case of its own, so Hardwire makes none for this plan. Nothing was changed. Send it without enclosure_preview and enclosure_export. "
                      "If other parts need a case, draw one yourself and name it as enclosure.base." % board, 409)


def save(path, args):
    """Change the file as the arguments say -> the new plan"""
    data, found = load(path)
    if "plan" in args:
        data = args["plan"]
    elif found:
        raise Refused("invalid_arguments", "%s can't be read. Fix it, or send a whole plan." % path, problems=found)
    data, sent = data or {"schema": SCHEMA["$id"], "parts": [], "wires": []}, {}
    if args.get("remove") or args.get("add"):
        raw, (data, found) = data, complete(data)
        if data is None:
            raise Refused("invalid_arguments", "The plan has mistakes. Fix them first, or send a whole plan.", problems=found)
        data, sent = change(data, args.get("remove", []), args.get("add", {}))
        was, new = ({row.get("id"): row for row in rows} for rows in (raw["parts"], args.get("add", {}).get("parts", [])))
        moved = lambda id: all(was.get(id, {}).get(k) == v for k, v in new[id].items() if k not in ("on", "turn", "note"))
        data = {**data, "unresolved": [row for row in data.get("unresolved", ()) if row.get("part") not in new or moved(row["part"])]}            # whoever gives a part other settings has settled what was assumed about it
    if "unresolved" in args:
        data = {**data, "unresolved": args["unresolved"] or []}
    if "title" in args:
        data = {**data, "title": args["title"]}
    if "enclosure" in args:
        case = args["enclosure"]
        data = {**{k: v for k, v in data.items() if k != "enclosure"}, **({} if case is None else {"enclosure": {k: v for k, v in {**data.get("enclosure", {}), **case}.items() if v is not None}})}
    if "battery" in args:
        bat = args["battery"]
        if bat is None:
            data = {k: v for k, v in data.items() if k != "battery"}
        else:
            merged = {k: v for k, v in {**data.get("battery", {}), **bat}.items() if v is not None}
            data = {**{k: v for k, v in data.items() if k != "battery"}, **({"battery": merged} if merged else {})}
    plan, found = complete(data, pathlib.Path(path).parent)
    if plan is None:
        for p in found:                             # name the fields as the caller sent them
            p["field"] = re.sub(r"^\w+\.\d+", lambda m: sent.get(m[0], m[0]), p["field"])
        raise Refused("invalid_arguments", "Nothing was changed, because the new plan has mistakes.", problems=found)
    if args.keys() & MAKE:
        printable(plan)
    try:
        with OPEN:
            write_private(path, text(plan).encode())
    except OSError as e:                            # a folder without the right to write, or another program that holds the file
        raise Refused("not_possible", "Can't write %s: %s" % (path, e.strerror), 409)
    return plan


def wiring(call):
    """The verb"""
    if "about" in call.args:
        return explain(call.args["about"])
    if not call.folder:
        raise Refused("no_folder", "The wiring plan is a file in a project folder. Open a chat first.")
    if "import_file" in call.args:                  # a schematic becomes the plan
        from . import schematic
        return schematic.import_file(call)
    path, make = pathlib.Path(call.folder) / FILE, None
    if call.args.keys() & MAKE:                     # what can't work is refused before anything changes
        make = case_maker(call)
        if "enclosure_export" in call.args:
            case_file(call.folder, call.args["enclosure_export"])
    if not call.args.keys() & {"plan", "add", "remove", "title", "enclosure", "battery", "unresolved"}:
        data, plan, found = look(path)
        if make and not plan:
            raise Refused("not_possible", "There is no plan yet to make a case for." if data is None and not found else "The plan has mistakes. Fix them first.", 409, problems=found or None)
        if make:
            printable(plan)
        result = {**({} if make else {"wiring": json.loads(text(plan)) if plan else data}), "problems": found}
    else:
        with LOCK:
            plan = save(path, call.args)
        result = {"parts": parts(plan), "wires": len(plan["wires"]), "problems": check(plan)}
    boxes = {p["id"]: p["model_mm"] for p in plan["parts"] if "model_mm" in p} if plan else {}
    budget = power(plan) if plan else None
    return {"path": str(path), **result, **({"model_mm": boxes} if boxes else {}), **({"power": budget} if budget else {}), **(make and printed_case(call, plan, make) or {})}


def served(request, kinds, largest, what):
    """A file that the plan of a chat names, or one that such a 3D model needs"""
    path = own_file(request.app.chat(request.query.get("session", "")).row["cwd"], request.query.get("path", ""), kinds, largest, what)
    return File(path, kinds[path.suffix.lower()])


VERBS = {"wiring": wiring}
ROUTES = {"POST /api/wiring/case/{id}": case_made,
          "GET /api/wiring/file": lambda request: served(request, MODELS, LARGEST_MODEL, "3D model"),
          "GET /api/wiring/sim": lambda request: served(request, SIMS, LARGEST_SIM, "simulator file")}
