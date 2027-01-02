"""Which of the user's parts can be the one that a plan needs. The build guide asks that for its shopping list, and a parts list that was saved from it asks it again whenever somebody looks at it. So both say the same.

need: what the build guide knows about a line, as part_needed in contracts/inventory-api.json. part: a row of the table parts, see inventory.py.

Copyright (c) 2026 Keven Crick. SPDX-License-Identifier: MIT"""
from __future__ import annotations

import functools
import json
import re

from . import drawings, enricher, facts, names
from .catalogue import TYPES, is_family, usual

COLORS = re.compile(r"(?<![a-z0-9])(%s)(?![a-z0-9])" % "|".join([*TYPES["led"]["settings"]["color"], "amber", "pink", "purple", "violet", "cyan", "uv", "ultraviolet", "ir", "infrared"]), re.I)

# The cases of surface-mount parts, as makers and shops write them, with the sizes of resistors and LEDs at the end. Such a part has no legs, so it goes into no breadboard.
NO_LEGS = re.compile(r"(?<![a-z0-9])(?<!non[ -])(?<!not[ -])(?<!no[ -])(?:sm[dt]|surface[ -]?mount|t?so[dt](?![a-z])|sm[abcf]f?(?![a-z])|do-?21\d|(?:mini|micro)?-?melf|ll-?34|d[2\u00b2]?-?pak|to-?(?:236|243|252|26[13]|277)|sc-?(?:59|70|75|8[89])"
                     r"|(?:mini)?so-?\d|[a-z]*(?:soic|sop|[dq]fn|plcc)(?![a-z]))|(?<!\d)(?:0201|0402|0603|0805|1206|1210|2010|2512|2835|3528|5050)(?!\d)", re.I)
CASE = re.compile(r"package|case|footprint|mounting|geh\u00e4use", re.I)          # an order has a column for it

# How makers go on after the number of a part with legs: how it was sorted, as in BC547B and BC33725, and then how it is packed, as in 2N3904BU, 1N4007RLG and IRLZ44NPBF. We took that from the order codes of 670 diodes
# and transistors. Those of regulators in a TO-220 are from the data sheets of ST, onsemi, Fairchild and TI: L7805CV, MC7805ABTG, KA7805ETU, UA7805CKCS. With anything else it is another part.
SORTED = r"(?:[a-d]|16|25|40)?(?:b[uk]|tap|t[afr]r?|[rz]l\w*|f*g|gp|pb?f)?"
REGULATED = r"(?:a?e?[bc]?(?:v|p|tg?|kc[st](?:e3)?)?|a?etu)"
# And how they go on if it is made for circuit boards: 1N4148W and 1N5819HW, IRLZ44NS, and L7805CDT, MC7805BD2TG, UA7805CKTTR, LM7805MP and KA7805ERTF
FLAT = {"diode": r"h?w\w*", "mosfet": r"s(?:t[rl]\w*|pbf)?", "regulator": r"(?:a?e?[bc]?(?:d2?t|ktt|dcy|rt[fm])\w*|mpx?|sx?)"}


# What makers call the end of a Qwiic cable that has no plug. And those with another plug there, which goes into no such socket
LOOSE, OTHER_PLUG = re.compile(r"male|jumper|header|dupont|breadboard|loose|bare", re.I), re.compile(r"grove|\bph\b", re.I)


def number_of(query, endings):
    """This number in a name, with nothing behind it but one of these endings"""
    return re.compile(r"(?<![a-z0-9])%s%s(?![a-z0-9])" % ("[ _-]?".join(re.findall(r"\d+|[a-z]+", query, re.I)), endings), re.I)


@functools.cache
def volts_of(kind, name):
    """The volts that its name says a part of this type has: [12], [(0, 30)] for an adjustable supply, or ["9 V AC"]. [] if it doesn't say so"""
    if kind in ("supply", "battery"):
        return names.gives(name)
    if kind not in ("regulator", "zener", "bare-relay"):          # an LM317 is set to them, and a charger only passes them on
        return []
    row = names.alike({"type": kind, "name": names.plainly(name)})
    if volts := "size" in row and usual(TYPES[kind], "volts", row["size"]):
        return [volts]                                                # an L7812
    some, _, isSure = names.heard(row).get("volts", ([], [], False))
    return [one for one in some if isSure and not isinstance(one, str)]


@functools.cache
def values_of(kind, name):
    """What its name says about the value of a part of this type: ["10k"], ["500mA"], or both ends of an assortment"""
    return names.values_in(kind, names.plainly(facts.head(name))) if "value" in TYPES.get(kind, {}).get("settings", {}) else []


def searches(need):
    """What to search for, the best first. 0.5A is 500mA and 4k7 is 4.7k, but no search for words knows that. So at the end come all parts of this type"""
    byValue = need.get("value") or need.get("type") == "zener"
    return [*need["queries"], *([TYPES[need["type"]]["name"]] if byValue and need.get("type") in TYPES else [])]


def misfit(need, part, query=None):
    """Why this part of the user's can't be the one that a plan needs, in words that go on after Yours, or None. query: the one of searches() that has found it. It also finds what only begins like that.
    Without a query, somebody has chosen it. Then it counts, whatever it is, unless its name says that it can't do the same."""
    kind, name, pack = need.get("type"), part["name"], facts.is_pack(part["name"])
    t, watts = TYPES.get(kind, {}), names.watts_in(name)           # a cable has no type
    isAny = query and query not in need["queries"]                 # the search was for all of this type, so the name has to say that it is the right one
    if need.get("watts") and (watts or query is not None) and (watts or 0) < need["watts"]:          # it would get too hot
        return "only takes %g W" % watts if watts else "doesn't say how many watts it takes"
    volts, said = need.get("volts"), volts_of(kind, name)
    some = [one if isinstance(one, tuple) else (one, one) for one in said if not isinstance(one, str)]
    if volts and said and not some:            # a plan needs DC
        return "gives %s" % said[0]
    if volts and (some or isAny) and not any(low - 0.15 * volts <= volts <= high + 0.15 * volts for low, high in some):          # as with meets() in names.py, they only have to be about the same
        return "has %s V" % ", ".join("%g" % low if low == high else "%g to %g" % (low, high) for low, high in some) if some else "doesn't say how many volts it has"
    values = values_of(kind, name) if need.get("value") else []
    if need.get("value") and need["value"] not in values and (isAny or values and not (pack and len(values) > 1)):
        return "has " + " and ".join(values) if values else "doesn't say its value"
    queries = [one for one in need["queries"] if t.get("kind") == "small" and names.PRINT.fullmatch(one)]
    if t and not t.get("solder") and (t.get("dip") or t["kind"] in ("small", "light", "input")):          # else it comes on a board of its own, and that can say SMD
        case = " ".join([name, *(str(words) for what, words in json.loads(part["specs_json"]).items() if CASE.search(what))])
        if NO_LEGS.search(case) or kind in FLAT and any(number_of(one, FLAT[kind]).search(name) for one in queries):
            return "has no legs"
    if query is None:
        return None

    # Its picture says what a thing is: a ring of 16 LEDs is no LED. But a kit can have other kinds of parts in it, too, and no picture says what a module of your own is
    picture, drawn = drawings.drawing(name), drawings.kind(name)
    isOther = drawn and TYPES[drawn]["name"] != t.get("name") and not t.get("own") and not (pack and TYPES[drawn]["kind"] != t.get("kind"))
    isOther = isOther or t and query and enricher.is_only_for(name, drawings.called(kind) if query == t["name"] else query)
    # The search also finds AAA for AA, and a button cell for a button
    isOther = isOther or kind == "battery" and re.search(r"AA\b", query) and not re.search(r"(?<![^\W_])(?:\d ?x ?)?AA(?![^\W_])", name, re.I) or kind == "button" and re.search(r"button (?:cell|batter)", name, re.I)
    # That of a chip has its number. Without one it is a module with such a chip on it, or a kit
    isOther = isOther or is_family(t) and picture != need.get("drawing") and (picture or not pack)
    if t.get("kind") == "board" and not t.get("own"):        # only the board itself has its picture. A shield, a case or a book for it has its name, too
        isOther = isOther or drawn != kind
        # Some come in versions with their pins in other places. If the name of yours doesn't say which one it is, nobody knows
        isOther = isOther or t.get("looks") and not isinstance(t.get("rows"), list) and picture != need.get("drawing") and "size" in names.alike({"type": kind, "name": names.plainly(name)})
    if query in queries:
        isOther = isOther or not number_of(query, REGULATED if t.get("loses") else SORTED).search(name)
    isOther = isOther or query.isdecimal() and drawn != kind          # 7805 alone could be anything
    if need.get("plugs"):                                     # a Qwiic cable with one plug can't join two sockets
        isOther = isOther or OTHER_PLUG.search(name) or bool(LOOSE.search(name)) != (need["plugs"] == 1)
    colors = colors_of(name) if kind == "led" else []
    return "is another part" if isOther or colors and color_of(need) not in ["", *colors] else None


def colors_of(name):
    return [color.lower() for color in COLORS.findall(name)]


def color_of(need):
    """The colour of an LED. If nobody has said one, that of its picture"""
    return (need.get("color") or (re.fullmatch(r"/static/parts/led-([a-z]+)\.webp", need.get("drawing") or "") or ["", ""])[1]).lower()


def usable(need, parts, query):
    """Those of the parts that a search has found which fit, the best first"""
    good = lambda p: (drawings.kind(p["name"]) == need.get("type")) + 2 * (need.get("type") == "led" and color_of(need) in colors_of(p["name"]))
    return sorted((p for p in parts if p["status"] != "broken" and not misfit(need, p, query)), key=good, reverse=True)
