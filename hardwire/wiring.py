"""The wiring plan: what is wired to what, and what is wrong with it.

The plan is the file wiring.json in the project folder. contracts/wiring.schema.json says what can be in it, and
static/parts.json what the parts are. complete() fills in what a plan leaves open: every setting gets its value and every pin
its own name. Circuit then looks at it as a circuit, and each rule below it finds one kind of mistake.

Copyright (c) 2026 Keven Crick. SPDX-License-Identifier: MIT"""
from __future__ import annotations

import base64
import bisect
import collections
import contextlib
import functools
import heapq
import itertools
import json
import math
import pathlib
import queue
import re
import secrets
import subprocess
import sys
import tempfile
import threading
import unicodedata

from . import adapters, bench, facts, probe, programs, stl_mesh
from .contract import File, Refused
from .media import write_private
from .schema import follow, problems as misfits

HERE = pathlib.Path(__file__).parent
SCHEMA = json.loads((HERE / "contracts" / "wiring.schema.json").read_text(encoding="utf-8"))
TYPES = json.loads((HERE / "static" / "parts.json").read_text(encoding="utf-8"))["types"]
TYPES = {name: {k: v for k, v in {**TYPES[t["like"]], **t}.items() if v is not None} if "like" in t else t for name, t in TYPES.items()}
PART = SCHEMA["$defs"]["part"]["properties"]
MOST_VOLTS = PART["volts"]["maximum"]                # more is dangerous to touch, and no breadboard is made for it

FILE = "wiring.json"
EVERY = {"id", "type", "name", "note", "item", "on", "at", "turn", "model", "avg_ma", "sleep_ma", "duty", "cable_mm"}  # fields that any part can have
OWN = {"pins", "qwiic", "takes", "gives", "ma", "logic", "max", "pullups", "mm"}     # what a module or board brings along itself
QWIIC = {"QWIIC_GND": "ground", "QWIIC_3V3": "power", "QWIIC_SDA": "i2c-sda", "QWIIC_SCL": "i2c-scl"}       # the contacts of a socket for a Qwiic or STEMMA QT cable in their order, and what they do for a part that isn't a board
LOCK = threading.Lock()                                                    # several agents can change the plan of one folder
OPEN = threading.Lock()                                                    # Windows can't replace a file while somebody has it open
PITCH = 2.54
MOUTH = 0.45                                                               # mm from the edge of a part to the mouth of its socket for a Qwiic cable, as on the boards of Adafruit and SparkFun
PLUG = 13, 30                                                              # mm that the plug of a USB cable needs in front of its socket: across, and along with the start of the cable
SIDES = {"far": (0, -1, 270), "near": (0, 1, 90), "left": (-1, 0, 0), "right": (1, 0, 180)}      # which way a side of a part is, and the turn that brings it to the left
CLOSED = 0.01                                                              # ohms of a closed contact
RAIL = re.compile(r"[ADPS]?GND\w*|V(?:CC|DD|SS|EE|IN|BAT|SYS|BUS)\w*[+-]?|(?:V|B|BAT)[+-]|BAT", re.I)        # what makers call a pin for a supply or a ground
PULL = 1e4                                                                 # ohms. As hard as this a board can pull the pins that decide how it starts. Some do it with 10k or 12k, and on others there is only the 45k in the chip
DROP = TYPES["diode"]["drops"]["1N5817"]                                    # of a Schottky diode
GLOWS = 1.8                                                                # volts that a red LED takes, and any other more
CALM = {"resistor", "capacitor", "capacitor-ceramic", "button", "switch", "zener", "fuse"}        # they bring no voltage of their own
PASSIVE = CALM - {"button", "switch"} | {"diode"}                           # and nobody operates these
HEAT = 1.5                                                                 # W that a TO-220 can take without a heat sink: 50 degrees hotter for each, as the datasheets have it, and 125 at most
ADJUST = 1.25                                                              # V between OUT and ADJ of an LM317
WATTS = (0.5, 1, 2, 3, 5, 10, 25, 50, 100)                                 # for which resistors are sold, above the usual quarter of one
STARTS = 400                                                               # mA that a small motor takes at least, until it turns
STEPS = 1, 1.2, 1.5, 1.8, 2.2, 2.7, 3.3, 3.9, 4.7, 5.6, 6.8, 8.2, 10       # the resistors that one can buy, and the same times 10, 100 and so on
FINE = *STEPS, 1.1, 1.3, 1.6, 2, 2.4, 3, 3.6, 4.3, 5.1, 6.2, 7.5, 9.1       # twice as many of them, as in a large assortment
# What follows is as in static/js/sim/analog-mna.js, so that the virtual board says the same about an LED
GLOW = {"orange": 2, "yellow": 2, "green": 2.2, "blue": 3.1, "white": 3.1}  # volts at 10 mA
INSIDE, PIN, TOO_MUCH = 15, 35, 0.025                                      # ohms in an LED, and of a pin that is high or low; amperes that ruin an LED
DIODES = {"1N5817": (0.1, (0.39, 1, 0.027)), "1N4148": (0.7, (0.733, 0.01, 0.05)), "1N4007": (0.035, (0.92, 1, 0.048))}              # ohms, and the curve of a Link
BEND = 0.0517                                                              # volts that an LED takes more with 2.7 times the current. All of these are as in js/sim/analog-mna.js
COLUMN = "jihgf  edcba"                                                    # one column of a breadboard from above, with its gap. Where column 1 is on the left, row a is at the bottom
MODELS = {".glb": "model/gltf-binary", ".gltf": "model/gltf+json", ".stl": "model/stl", ".bin": "application/octet-stream",
          ".png": "image/png", ".jpg": "image/jpeg", ".jpeg": "image/jpeg", ".webp": "image/webp"}
LARGEST_MODEL = 50_000_000                          # bytes
SIMS = {".js": "text/javascript; charset=utf-8", ".mjs": "text/javascript; charset=utf-8"}
LARGEST_SIM = 1_000_000                             # bytes
CASE = HERE / "static" / "enclosure_cli.mjs"        # makes the printed case without a page
NODE = 22, 7                                        # the oldest Node.js that can. Before that it doesn't take our .js files for modules
PATIENCE = 120                                      # seconds that a page has for it. One takes a second or two of work, and on a busy computer much longer
ASKED = {}                                          # {id: the queue that waits for what a page makes}
PRINTING = HERE / "skills" / "print3d-enclosure"    # its scripts check it and draw it
SIGNED = b"Hardwire case, "                         # how an .stl file of it begins, see printFile() in enclosure.js
BATTERY_EFFICIENCY = 0.85
BATTERY_NOTE = "Rough estimate only; real battery life depends on temperature, regulator quiescent draw, and battery discharge curve."


def problem(field, message, level="error", accepted=None):
    return {"field": field, "message": message, "level": level, **({"accepted": accepted} if accepted else {})}


def elsewhere(path):
    """Does this path begin somewhere else than in the project folder? On Windows C:x does, and \\\\host\\share even asks another computer."""
    return path.startswith(("/", "\\")) or pathlib.PureWindowsPath(path).drive != ""


def outside(path):
    """Does this path lead out of the project folder?"""
    return elsewhere(path) or ".." in re.split(r"[/\\]", path)


def local_file(folder, wanted, kinds=None):
    """Where a file that a plan names really is, links included, or None if that is outside the project folder. With kinds, it must be there and be one of them."""
    try:
        if not (elsewhere if kinds is MODELS else outside)(wanted):     # before anything looks there. A .gltf may name its textures with ..
            folder = pathlib.Path(folder).resolve()
            path = (folder / wanted).resolve()                          # what is still a link after this leads to itself
            if path.is_relative_to(folder) and not path.is_symlink() and (kinds is None or path.suffix.lower() in kinds and path.is_file()):
                return path
    except (OSError, RuntimeError, ValueError):     # too long for a name, a link to itself, a NUL in it
        pass
    return None


# ---- Parts and pins ------------------------------------------------------------------------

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


PRINT = re.compile(r"(?![a-z]\d\d?$)(?=.*\d\d)[\w-]+", re.I)          # BC548, but not D12, as isPrint() in static/netlist.js

# ---- What the name of a part says ----------------------------------------------------------
# Often nobody gives more than that. All of this reads a name that plainly() has gone over. With re.A a word ends before other letters, too, so there is a 12V in 12V电源

ANY, N = re.I | re.A, r"\d+(?:[.,]\d+)?"
PLAIN = str.maketrans({**dict.fromkeys("\u2010\u2011\u2012\u2013\u2014\u2212", "-"), **dict.fromkeys("\u00d7*", " x "), "_": " ", "\u2044": "/", "\u301c": "~"})
# Quantities without a space between them, such as 12V7Ah, 12 V7Ah, AC220V50/60Hz12V5A, 470uF25V, 12Vto5V and Battery12V7Ah. But 3V3 is one, CH32V307 a chip, and 328 V2 none
ROW = re.compile(r"(?:(?<!\w)|(?<=(?<!\w)[AD]C)|(?<=[a-z][a-z])(?=(?!32)\d+(?:\.\d+)?V))(?:(?:\d+(?:\.\d+)?(?: (?=k?V(?:[AD]C)?(?![a-z])))?k?V(?:AC|DC|rms|max|min|in|out)?|\d+/\d+Hz|\d+(?:[.,]\d+)?(?:m?Ah?|k?Wh?|Hz|[pnum\u03bc]?F|S(?![a-z])))(?:to)?){2,}", ANY)
NOT = r"(?<!non[ -])(?<!no )(?<!not )(?<!without )"
OTHERWISE = re.compile(r" ?(?:[/|]|(?<!\w)or(?!\w)|或) ?", ANY)
# What can be printed on a transistor, a diode, a regulator or a chip. With only two digits it is that in these families. FAN12 and GPIO12 look the same
FAMILY = re.compile(r"(?<!\w)(?:(?:2N|2S[A-K]|TIP|KSP|MJE?|MPF|MPS[A-Z]?|ZTX|MM[BD]T[A-Z]?|PZT[A-Z]?|B(?!US)[CDFSU][A-Z]?|IR[FL][A-Z]{0,3}|LM|CD)[ -]?|V[NP]|L[DEF]|KF|BA[STVW]|BY[VW]|S[SKB])\d\d\w*(?:[.-]\w+)*", ANY)
NO_NUMBER = re.compile(r"""(?:%s[VAW]?-)?(?:\d{1,3}A|\d+m?Ah|%s(?:[mun\u03bcpk]A|[mun\u03bcpk]?(?:[VWFH]|Hz|Ohms?|\u03a9|m|s)|rpm|baud|bps)(?:AC|DC)?)|\d{1,3}(?:[.,]\d+)?[munpkRx]|\d+V\d+(?:[.,]\d+)?m?A|\d+[VRKA]\d+|[A-Z]+\d\d?(?:\.\d+)?(?:m?[AVW]|[cm]m)
                       |\d+x\d+(?:x\d+)?(?:mm)?|(?:Q|TR?|VT|U|IC|REG|VR|M)\d{1,3}[A-D]?|Q\d+|P\d\.\d+|(?:TO|DO|SOT|SOD|SOIC|SOP|SO|DIP|SIP)-?\d+[A-Z]{0,3}|RS-?(?:232|422|485)""" % (N, N), ANY | re.X)           # 500mA, 3V3, FAN12V, Q101, TO-220
COUNTS = re.compile(r"(?!(?:RES|CAP|[RC])[_-]?\d\d0$)[A-Z]+[_-]?[1-9]\d\d", ANY)          # an id such as q101 or pot_123. But r330 and cap_470 say how much
ORDER = re.compile(r"[A-Z]+(?: [A-Z]+)+")           # NPN EBC: the size of any other one is the order of its legs
CHANNEL = {"P": re.compile(r"%s(?<!\w)(?:PNP|P[ -]?(?:ch(?:annel)?|MOS(?:FET)?))(?!\w)" % NOT, ANY), "N": re.compile(r"%s(?<!\w)(?:NPN|N[ -]?(?:ch(?:annel)?|MOS(?:FET)?))(?!\w)" % NOT, ANY)}

GIVES = ("battery", "supply", "regulator", "bare-relay", "zener", "lm317")         # their volts are what people call them by
COILS = (3, 3.3, 5, 6, 9, 12, 18, 24, 48)           # volts of relays. 30VDC and 250VAC are what their contacts can take
WROTE = {"battery": ("volts", 5), "fuse": ("value", "500mA")}         # by themselves, versions 1.2 and 1.3 saved these in a plan. So nobody has to have chosen them
# DC12V, EU220V and 2x12V. But ATtiny85V and CH32V are chips, and G5V-1 is a relay
GLUED = re.compile(r"(?<!\w)(AC|DC|PSU|BAT|LiPo|V?IN(?:PUT)?|V?OUT(?:PUT)?|\d\d? ?x|[a-z]{2,}(?<!tiny)(?<!mega)(?=(?!32)\d{1,3}(?:[.,]\d+)?k?V(?!\d))) ?(?=\d)", ANY)
VOLT, SIGN = "k?V", r"k?V(?:olt(?:s|ios)?)?"
# A number with a V behind it, whatever comes next. But 100VA are no volts, and neither are 328 V2 and 1117V33
VOLTS = re.compile(r"(?<!\w)(?<!\d[.,])(?:%s)" % "|".join((
    r"(?=\dV|\d+V\d(?!\d))(\d{1,3})V(\d\d?)(?=(?:AC|DC)?(?!\w| m?A(?!\w)))",            # 3V3, 1V25
    r"(%s)[ -]%s(?=(?:AC|DC|rms|eff|pp|max|min|in|out)?(?!\w)|x ?\d|%s ?m?A(?!\w))" % (N, SIGN, N),            # 3.3 V, 12-volt
    r"(%s)%s(?!A[rh]?(?![a-z]))(?=\D|$|(?<!\d{4}V)\d)" % (N, SIGN))), ANY)            # 12V, 12VDC, 230Vrms, 12VAdapter
JUST = re.compile(r"(?<![\w.,-])V? ?(\d\d[05]?|9|3[.,]3)(?![\w.,-]| ?(?:%|x|[mk]?[AW]|m?Ah|k?Wh|k?Hz|[cm]?m|Watts?|LEDs?)(?!\w))", ANY)          # PSU 12 and V12: can be volts, or the twelfth one
WALL = re.compile(r"(?<!\w)(?:(AC[ :]*){0}(?!\w|[.,]\d| ?[-/~] ?\d| ?(?:{1}|m?A|k?W|VA|Hz)(?!\w))|(?<!\d )V ?{0}(?!\w|[.,]\d))".format(r"((?:\d{2,3} ?[-/~] ?)?(?:1[0-3]\d|2[0-6]\d))", SIGN), ANY)          # AC110-240, without any V, and V220
# What stands around such volts: input 12V and AC 230V, 230V~ and 12VDC, 12V in and 5V output. And between two of them: 12V -> 5V, 12V to 5V, 0V-30V, 5V or 12V
GOES_IN, COMES_OUT = r"(?:INPUTS?|PRIMARY)(?!\w)|输入|\(IN(?:PUTS?)?\)", r"(?:V?OUT(?:PUTS?)?|SECONDARY|(?:GIV|PROVID|DELIVER|PRODUC|GENERAT)(?:E?S|ING))(?!\w)|输出|\(V?OUT(?:PUTS?)?\)"
BEFORE = re.compile(r"(?:(?:(?P<into>(?<![\w-])(?:V ?IN|IN|FROM)(?!\w)|(?<![\w-])(?:%s))|(?P<out>(?<![\w-])(?:%s)))(?: (?:voltage|range|of))*[ :=(]*)?(?:(?P<ac>(?<!\w)AC)|(?P<dc>(?<!\w)(?<!AC[-/ ])DC))?[ :]*$" % (GOES_IN, COMES_OUT), ANY)
KIND = re.compile(r"(?: ?(?:(?P<ac>AC(?!\w)(?! ?(?:[-/]|to) ?DC(?!\w))|~(?! ?-?%s[ -]?V))|(?P<dc>DC(?!\w))))?" % N, ANY)
WAY = re.compile(r"(?: ?(?:(?P<into>%s|IN(?!\w)(?= ?(?:$|[^\w\s-]|- |\d|V?OUT|AND|OR)))|(?P<out>%s)))?" % (GOES_IN, COMES_OUT), ANY)
# In 220V output 12V, the output are the 12V. But not in 5V output 12V input, where the 12V have a word of their own
NEXT = re.compile(r"(?: (?:voltage|range|of))*[ :=(+\u00b1-]*(?:[AD]C ?)?{0}[ -]?k?V(?:olts?)?+(?!(?: ?(?:[-/~&]|or|and|to) ?{0} ?k?V(?:olts?)?)*(?: ?[AD]C|~)? ?(?:IN(?!\w)|{1}|{2}))".format(N, GOES_IN, COMES_OUT), ANY)
GIVEN = re.compile(r"(?<![a-z])(?:%s)" % COMES_OUT, ANY)
LINK = re.compile(r" ?(?:AC|DC)? ?(?:(?P<into>->|=>|\u2192|转)|(?P<to>to|到|至)|(?P<up>-|~|\.\.+)|(?P<list>[/&]|or|and|或)) ?(?:AC|DC|USB(?:-C)?|V?OUT(?:PUTS?)?:?|输出)? ?", ANY)
ADJUSTABLE = re.compile(r"(?<![a-z])(?:lab|bench|adjustable|variable)(?![a-z])|可调", ANY)
CONVERTS = re.compile(r"(?<![a-z])(?:boost|buck|step|dc[ /-]?dc|convert\w*)(?![a-z])|[升降]压", ANY)            # is that what goes in, or what comes out?
INVERTS = re.compile(r"(?<![a-z])(?:inverter|generator|(?-i:UPS)|power ?(?:station|bank))(?![a-z])|逆变", ANY)              # of these 110V/220V come out

CELLS = re.compile(r"(?<!\w)(?:Ni-?(?:MH|Cd)|lead[ -]?acid|AGM|SLA|(?:coin|button)[ -]?cell|(?:car|truck|boat|bike|motorcycle|scooter|drill|laptop|UPS)[ -](?:battery|akku))(?!\w)", ANY)          # how many volts they have depends on how many cells are in them
BLOCK = r"(?<!\w)(?:pp3|6lr61|6l?f22)(?!\w)"          # other names of a 9V battery
# The volts of one cell: by what it is made of, and by its size. 2x18650, 4 AA and AA x 4 also say how many there are, and so do 3S and 3 cells
MADE_OF = (3.2, r"li-?fe-?po\w*|lfp|(?-i:LiFe)(?!\w)"), (1.2, r"ni-?(?:mh|cd)"), (3.7, "li-?po|li-?ion")
SIZED = ((3.7, r"(?<!\d)(?:14500|14650|16340|17500|18350|18500|18650|20700|21700|26650)(?!\d)"), (3, r"cr-?\d{3,4}"), (1.5, r"(?<![a-wyz])a{2,4}s?(?!\w)|(?<![a-z])lr-?\d{1,2}(?!\d)|(?<![\w-])[cd][ -]?cells?(?!\w)"),
         (9, BLOCK), (6, r"(?<!\w)(?:lantern|4r25|2cr5|cr-?p2)(?!\w)"), (4.5, r"(?<!\w)3r12(?!\w)"))
COUNTED = r"(?:(?<!\w)(?<!\d[.,])(\d\d?) ?[x节]%s ?)?(?:%s)(?: ?x ?(\d\d?)(?![\w.,]| ?[cm]m))?"
IN_A_ROW = re.compile(r"(?<!\w)(?<!\d[.,])(\d\d?)(?:S(?:\d+P)?(?!\w)|[ -]?cells?(?!\w)|串)", ANY)

# How people write the value of a part: 10k, 4k7, 330 ohm, B10K and 1M, and 100nF, 100n, 4u7 and 1F, and 500mA, T500mA and 2AT, with letters for slow and fast
OHM, FARAD, AMP = r"(?: ?(?:(?:[kKM]|[Mm]eg)(?:[ -]?(?:[Oo]hms?|\u03a9))?|[Oo]hms?|OHMS?|\u03a9)|[RrE])", r"(?:[pnu\u03bc]F?|m?F)", r"m?A(?:mps?)?(?!\w)"
OHMS_IN = re.compile(r"(?<!\w)(?<!\d[.,])[ABC]?(%s%s|\d+[kKMRr]\d+)[ABC]?(?!\w)" % (N, OHM), re.A)
FARADS_IN = re.compile(r"(?<!\w)(?<!\d[.,])((?:%s|[.,]\d+) ?%s|\d+[pnu]\d+F?)(?!\w)" % (N, FARAD), ANY)
AMPS = re.compile(r"(?<![\d.,])(%s(?: (?=m?A(?:mps?)?(?![a-z])))?m?A)(?:mps?|[TF])?(?![a-z])" % N, re.I)          # but not 1 at the battery
TRIPS = re.compile(r"(?<!\w)I?trips?(?: (?:at|current))?[ :=]*%s ?m?A(?!\w)|%s ?m?A[ -]?trips?(?!\w)" % (N, N), ANY)         # what a polyfuse is called by is what it holds
PRINTED = re.compile(r"(?<!\w)(?<!\d[.,])[PWAB]?(\d\d)([1-6])(?:LF|[JKMZ])?(?!\w|[.,]\d)", ANY)              # 104 on a ceramic capacitor or a trimmer is 10 with four zeros
BARE = re.compile(r"(?<!\w)(?<!\d[.,])([1-9]\d0{1,4})(?!\w|[.,]\d| ?(?:%|[mk]?[AVW]|k?Hz|[cm]?m)(?!\w))", ANY)
UNITS = {"p": 1e-12, "n": 1e-9, "u": 1e-6, "\u00b5": 1e-6, "\u03bc": 1e-6, "m": 1e-3, "": 1, "r": 1, "k": 1e3, "meg": 1e6, "g": 1e9}
OHMS, FARADS, AMPERES = ((1e6, "M"), (1e3, "k"), (1, "")), ((1e-6, "uF"), (1e-9, "nF"), (1e-12, "pF")), ((1, "A"), (1e-3, "mA"))

# 60 LEDs, 12x WS2812B and Ring 24 say how many there are. 60 LEDs/m, 2 x 8 LEDs and 2x LED strip don't
PIXEL = r"(?: ?x)?(?: ?(?:5050|3535))?(?: ?(?:WS28\d\dB?|SK68\d\d)(?!\w)|(?: ?(?:WS28\d\dB?|SK68\d\d))?(?: ?(?:5050|3535))?[ -]?(?:RGBW? )?(?:LEDs?|pixels?|px|bit|pcs)(?!\w)|[灯颗])"
PIXELS = re.compile(r"(?<!\w)(?<!\d[.,])(?!5050|3535|3528|2020)(\d{1,4})%s" % PIXEL, ANY)
RINGS = re.compile(r"(?:ring|stick|strip)(?: of)? ((?:[89]|[1-9]\d{1,3})(?:(?:/| or | and )(?:[89]|[1-9]\d{1,3}))*)(?![\w.,/-]|[ -]?(?:V|A|W|[cm]?m|x|LEDs?|pixels?|px|bit|RGBW?)(?!\w))", ANY)
DENSE = re.compile(r"(?<!\w)(\d{2,3}) ?(?:LEDs?|pixels?|px|[灯颗])? ?(?:(?:/|per) ?m(?:et(?:er|re))?(?!\w)|[/每]米)", ANY)
TIMES = re.compile(r"(?<!\w)(\d{1,3}) ?x ?((?!5050|3535|3528|2020)\d{1,4}) ?(?:LEDs?|pixels?|px)(?!\w)", ANY)
PIECES = re.compile(r"(?<!\w)([2-7]) ?x (?=(?:[\w-]+ ){0,3}(?:strip|ring|stick|matrix|panel)s?(?!\w))", ANY)

# What else people call a value that a plan can have
WORDS = {"yellow": "yellow|amber", "anode": "anode|(?-i:CA)", "cathode": "cathode|(?-i:CC)",
         **{one: r"active[ -]?(?:(?:low|high)/)?%s|%s(?:/(?:low|high))?[ -]?(?:active|(?:level[ -]?)?trigger(?:ed)?)" % (one, one) for one in ("low", "high")}}
CHINESE = {"anode": "|共阳", "cathode": "|共阴", "low": "|低电平", "high": "|高电平"}
UNKNOWN = "Hardwire doesn't know the %s. Until somebody corrects it, the plan goes by the size %s, with its %s and limits. %s"
SAYS = "Its name says %s, but the plan has %s until somebody corrects it"
WHICH = "Its name says %s. The plan has %s until somebody says which one it is"
ALSO = "Its name also says %s. The plan has %s and takes that for what goes in or for another part, until somebody corrects it"
KILLS = "Its name says %s. More than %d V can kill you, and no breadboard is made for it. The plan has %s until somebody corrects it"


def plainly(name):
    """The same name with plain spaces and hyphens and an x, because people and agents also write 0\u201130\u202fV, 4\u00d7AA or 12V_5V. With a V for the volts of 12В and 12伏, with a space in 12V7Ah, and without a 1x in front, which only counts the part"""
    name = re.sub(r"(?<=\d)( ?)(?:В|(?<! )в|[Вв]ольт[а-я]*|伏特?)(?![а-яА-Я])", r"\1V", " ".join(unicodedata.normalize("NFKC", name).translate(PLAIN).split()))
    return re.sub(r"(?<![\w.,])1 ?x ?(?=\w)", "", ROW.sub(lambda m: " " * name[:m.start()][-1:].isalpha() + re.sub(r"(?<=\D)(?<![.,/])(?=\d)", " ", m[0]), name), flags=ANY)


def words_of(row):
    """The id of a part as people would write that: psu 12v for psu12v, r 330 for r330, and red Led 1 for redLed1. But what is printed on a part stays together, such as CR2032. And q101, pot_123 or a supply called p12 only count, which says nothing"""
    id = row.get("id", "")
    if re.fullmatch(r"[A-UW-Z][_-]?\d{1,3}", id, ANY) if {"volts", "count"} & TYPES[row["type"]].get("settings", {}).keys() else COUNTS.fullmatch(id) and not FAMILY.fullmatch(id):
        return ""
    return re.sub(r"(?<![A-Za-z\d])([A-Za-z]+(?=\d{1,2}(?!\d)|\d+(?:[A-Za-z]|_[Vv]))|[RrCc](?=\d+0(?!\d)))(?=\d)", r"\1 ", re.sub(r"(?<=[a-z])(?<!Li)(?=[A-Z][a-z])", " ", id))


def plain(x):
    """12.0 -> 12"""
    return int(x) if x == int(x) else x


def decimal(text):
    """4,7 -> 4.7, but 1,000 -> 1000"""
    return re.sub(r"^([1-9]\d?\d?),(?=\d{3}$)", r"\1", text).replace(",", ".")


def amount(text, by="KiCad"):
    """4k7, 4.7 k\u03a9 or 0.1uF/16V as a number, or None if it doesn't begin with one. For LTspice and SPICE 1M is a thousandth."""
    m = re.match(r"\s*(\d+(?:[.,]\d+)?(?:e[+-]?\d+)?|[.,]\d+|(?=r\d))(?:\s*(meg|[pnu\u00b5\u03bcmkrg])(\d*))?", text, re.I)          # 220 1% are 220, and not 220.1
    if not m:
        return None
    number, unit, rest = decimal(m[1]), "meg" if m[2] == "M" and by == "KiCad" else (m[2] or "").lower(), m[3]
    return float(number + ("." + rest if rest and "." not in number else "") or 0) * UNITS[unit]


def spell(x, steps):
    """4700 -> 4.7k"""
    size, letters = next((step for step in steps if x >= step[0] * 0.9995), steps[-1])
    return ("%.3f" % (x / size)).rstrip("0").rstrip(".") + letters


def spread(name, unit):
    """The same name with its unit at each number that shares one: 5V or 12V for 5 or 12V, and 10k-20k for 10-20k. A range goes up, so in S-120-12V the 120 are something else"""
    gap, after, row = (" ?", "[ -]?", r"|(?<=(?<![\w.,-])\d\d), ") if unit == VOLT else ("", " ?", "")           # 3 - 12-volt, and 12, 24V. But LED 12, 330R is one with 330
    shared = re.compile(r"(?<!\w)(?<!\d[.,])({0})({1}(?:[-~/&]|\.\.+){1}| (?:to|or|and) | ?[或到至、] ?|, (?={0}{2}(?:{3})(?: ?[/&]| (?:or|and) )){4})(?=({0}){2}({3}))".format(N, gap, after, unit, row), ANY)
    whole = lambda m: m[0] if re.search("[-~.]", m[2]) and float(decimal(m[1])) >= float(decimal(m[3])) else m[1] + m[4] + m[2]
    while (more := shared.sub(whole, name)) != name:
        name = more
    return name


def near(a, b):
    """Are these the same volts for somebody who gives a name? A LiPo of 3.7 V has 4.2 V when it is full"""
    return math.isclose(a, b, rel_tol=0.15)


def meets(one, volts, share=0.15):
    """Does this that a name says fit to so many volts? A range does if they are in it and it is narrow, as the 3.0-4.2V of a LiPo. A text never does"""
    low, high = one if isinstance(one, tuple) else (one, one)
    return not isinstance(one, str) and high <= 2 * low and (math.isclose(low, volts, rel_tol=share) or math.isclose(high, volts, rel_tol=share) or low <= volts <= high)


def distinct(some):
    """The same without what was there already: 12V, 13.8V are a battery of 12 V"""
    return [one for i, one in enumerate(some) if one not in some[:i] and (isinstance(one, (str, tuple)) or not any(near(one, other) for other in some[:i] if not isinstance(other, (str, tuple))))]


def volts_said(one):
    """12 V, 0 to 30 V, or the text that it is"""
    return one if isinstance(one, str) else "%g to %g V" % one if isinstance(one, tuple) else "%g V" % one


def volts_in(name):
    """-> (the volts that a part of this name gives, those that go into it, and which of both no plan can have): ([12], [], []) for a 12V adapter, ([12, 72], [], ["72 V"]) for 12V or 72V, ([(0, 30)], [], []) for 0-30V, ([5], [12], []) for 12V to 5V, and ([12], ["230 V AC"], ["230 V AC"]) for AC 230V to DC 12V.
    The words only decide between the first two. A text stands for what no plan can have, such as 2 x 12 V"""
    name, some, first, end = spread(GLUED.sub(r"\1 ", WALL.sub(r"\1\2\3V", name)), VOLT), [], 0, 0                 # first: where the last list begins, as in 12V/24V to 5V
    inverts = INVERTS.search(name) is not None
    ends = lambda one: one["is"] if isinstance(one["is"], tuple) else (one["is"],)
    is_mains = lambda one: not (one["dc"] or one["out"] or inverts) and all(not isinstance(volts, str) and (85 <= volts <= 130 or 180 <= volts <= 265) for volts in ends(one))
    for m in VOLTS.finditer(name):
        ahead, before, volts = name[:m.start()], name[end:m.start()], plain(float("%s.%s" % m.group(1, 2)) if m[1] else float(decimal(m[3] or m[4])) * (1000 if "kv" in m[0].lower() else 1))
        told, kind = BEFORE.search(before), KIND.match(name, m.end())
        way = None if told["into"] or told["out"] else WAY.match(name, kind.end())           # either input 12V, output 5V or 12V in, 5V out
        if way and way["out"] and NEXT.match(name, way.end()):
            way = None
        end, out = (way or kind).end(), bool(told["out"] or way and way["out"])
        into = told["into"] or way and way["into"] and (not re.match(r" ?\d", name[end:]) or GIVEN.search(name))             # 5V input 12V: nobody knows which one of them that is about
        one = {"is": volts, "ac": bool(told["ac"] or kind["ac"]), "dc": bool(told["dc"] or kind["dc"]), "out": out, "most": volts, "end": kind.end(), "shares": bool(told["into"] or told["out"] or told["ac"])}
        one["in"] = bool(into) or one["ac"] and not (out or inverts)
        last = link = None
        if times := re.search(r"(?<!\w)(\d\d?) ?x ?$", before, ANY) or re.match(r" ?x ?(\d\d?)(?![\w.,]| ?[AW](?!\w))", name[m.end():], ANY):
            one["is"] = "%s x %g V" % (times[1], volts)
        elif re.search(r"(?:\u00b1|\+ ?/? ?-)\)? ?$", ahead):
            one["is"] = "\u00b1%g V" % volts
        elif re.search(r"(?:^|[\s(/,])-$", ahead):
            one["is"] = -volts
        elif some and (link := LINK.fullmatch(before)):
            last, link = some[-1], link.lastgroup
        elif some and before == " " and is_mains(one) and is_mains(some[-1]):             # 110V 220V are 110V/220V
            last, link = some[-1], "list"
        up = link and isinstance(last["is"], (int, float)) and 0 <= last["is"] < volts
        if link == "into" or link == "to" and (not up or out or CONVERTS.search(name)) or link == "up" and not up and CONVERTS.search(name):
            for other in some[first:]:              # 12V to 5V: so that goes in
                other["in"] = True
            one.update({"in": bool(into), "out": not into, "shares": True})
            first = len(some)
        elif link in ("to", "up") and up:           # 0-30V, and also 5V to 12V: nobody knows whether that is made of it
            last.update({"is": (last["is"], volts), "most": volts, "end": one["end"], **{key: last[key] or one[key] for key in ("in", "out", "ac", "dc")}})
            last["in"] = last["in"] and not last["out"]
            continue
        elif link == "list":                        # what is said about one of them is so for all: 110V/220V AC, input 12V or 24V
            one.update({"in": last["in"], **{key: one[key] or last[key] for key in ("out", "ac", "shares")}} if last["shares"] and not (out or into and last["out"]) else {})
            for other in some[first:] if one["in"] else ():
                other.update({} if other["out"] or one["ac"] and other["dc"] else {"in": True, "ac": one["ac"]})
        else:
            first = len(some)
        either = re.search(r"(?:(?<!\w)or|或) ?$", before, ANY) is not None
        one.update({"list": first, "or": either, "row": some[-1]["row"] if some and (either or link == "list" or re.fullmatch(r" ?[,;|+、] ?", name[some[-1]["end"]:m.start()])) else len(some)})
        some.append(one)
    from_a_wall = lambda these: all(map(is_mains, these)) and len({volts for one in these for volts in ends(one)}) > 1          # 100-240V, 115/230V
    for one in some:                                # in 12V, 110V, 220V and in 12V or 100-240V they are a choice, but not in 12V supply, 110V or 220V
        beside, row = ([other for other in some if other[key] == one[key]] for key in ("list", "row"))
        isWall = from_a_wall(row) or from_a_wall(beside) and not any(other["or"] for other in beside)
        if isWall or is_mains(one) and len(row) == 1 and not all(map(is_mains, some)) and not CONVERTS.search(name):            # 12V supply 230V
            one.update({"in": True, "ac": one["ac"] or isWall})
    shown = lambda these: [volts_said(one["is"]) + " AC" if one["ac"] else one["is"] for one in these if one["is"] != 0]
    gives, takes = (shown(one for one in some if one["in"] == goes_in) for goes_in in (False, True))
    never = distinct(shown(one for one in some if one["ac"] or one["most"] > MOST_VOLTS))
    return distinct([-volts for volts in gives] if all(isinstance(volts, (int, float)) and volts < 0 for volts in gives) else gives), distinct(takes), list(map(volts_said, never))


def cells_in(text):
    """[(the volts of one cell, how many are in a row, or 0 if it doesn't say so)]: [(1.5, 4)] for 4xAA, [(3.7, 2), (3.7, 3)] for 2S or 3S LiPo, and [(1.5, 4), (3.7, 0)] for LiPo or 4xAA"""
    text = spread(text, r"(?:S(?:\d+P)?|[ -]?cells?|x? ?a{2,4})(?!\w)")
    made, sized = ([(volts, int(m[1] or m[2] or 0)) for volts, words in kinds for m in re.finditer(COUNTED % (maybe, words), text, ANY)] for kinds, maybe in ((MADE_OF, ""), (SIZED, "?")))
    found = [(next((one for one, _ in made if near(one, volts) or (one, volts) == (1.2, 1.5)), volts), count) for volts, count in sized]             # an AA made of NiMH has 1.2 V
    for volts, count in made:
        same = [i for i, (one, _) in enumerate(found) if near(one, volts)]
        if not same:
            found.append((volts, count))
        elif count and not found[same[0]][1]:       # 2x LiPo 18650
            found[same[0]] = volts, count
    if not any(count for _, count in found):
        found = [((found or [(3.7, 0)])[0][0], int(count)) for count in IN_A_ROW.findall(text)] or found
    return [cell for cell in found if sized or cell != (1.2, 0)]                # nobody knows how many are in a NiMH


def battery_volts(text):
    """How many volts a battery has that is called so, as volts_in() says it: [9] for 9V, [3] for CR2032, [6] for 4xAA or AA x 4, [11.1] for 3S LiPo, [12] for 12. [] if nothing says it: 1000mAh only says how long it lasts. And 18650 is how large it is"""
    text = plainly(text)
    if re.fullmatch(r"\d{1,3}(?:[.,]\d+)?", text):
        return [plain(float(decimal(text)))]
    said, cells = volts_in(text)[0], cells_in(text)
    said = [one for one in said if not any(count and meets(one, volts) for volts, count in cells)]              # 3S 18650 3.7V: that is what each of them has
    wholes, single = [plain(round(volts * count, 2)) for volts, count in cells if count], [volts for volts, count in cells if not count]
    if not OTHERWISE.search(text):                  # an AA holder, 4xAA: these are the same ones
        single = [volts for volts in single if volts not in [each for each, count in cells if count]]
    if wholes:                                      # 4xAA with 4.8 V are NiMH
        closest = lambda whole: next((one for one in said if not isinstance(one, (str, tuple)) and meets(one, whole, 0.25)), whole)
        return distinct([*map(closest, wholes), *(one for one in said if not any(meets(one, whole, 0.25) for whole in wholes)), *single])
    if single and all(meets(one, volts) for one in said for volts in single):
        return distinct(single)                     # a LiPo with 4.2 V is a full one of 3.7
    ways = re.split(r" or | ?或 ?", spread(text, VOLT), flags=ANY) if single else ()
    return distinct([volts for way in ways for volts in battery_volts(way)] if len(ways) > 1 else said)               # 9V or AA


def values_in(kind, name):
    """What a name says about the value of such a part, as a plan writes it: ["10k"] for a Pull-up 10k, ["100nF"] for a ceramic capacitor called 104, and ["330"] for a Resistor 330"""
    pattern, unit, steps, one = (AMPS, AMP, AMPERES, 1) if kind == "fuse" else (FARADS_IN, FARAD, FARADS, 1e-6) if kind.startswith("capacitor") else (OHMS_IN, OHM, OHMS, 1)
    some = [amount(word) for word in pattern.findall(spread(TRIPS.sub("", name) if kind == "fuse" else name, unit))]
    if not some and kind in ("capacitor-ceramic", "potentiometer", "trimmer"):
        some = [int(a) * 10 ** int(b) * (1e-12 if steps is FARADS else 1) for a, b in PRINTED.findall(name)]
    elif not some and kind in ("capacitor", "resistor"):                  # if one can buy such a one: that is so for 330, but not for a 3950 of a thermistor
        some = [int(word) * one for word in BARE.findall(name) if int(word[:2]) / 10 in FINE]
        if kind == "resistor" and not some:         # a name that is nothing but 47, 4.7 or 22 1%
            some = [float(decimal(word)) for word in re.findall(r"^(\d+[.,]\d+|[1-9]\d)(?= ?(?:\(?[\d.,/]+ ?(?:%|W)|$))", name)]
    return list(dict.fromkeys(spell(x, steps) for x in some))


def number_in(name):
    """What can be the number of a transistor, a regulator or a chip in this name, such as TIP42C, BD 139 or 7905, or None"""
    name = re.sub(r"(?<=\d) (?=(?:m?[AVW]|k?Hz|rpm|[cm]?m|Ohms?)(?!\w))", "", facts.head(name), flags=ANY)            # 1500 mA is one word
    for word in re.findall(r"\w+(?:[.-]\w+)*", name if not (found := FAMILY.search(name)) else "", ANY):
        isLong = sum(map(str.isdigit, word)) > 2 and any(map(str.isalpha, word)) or re.fullmatch(r"\d{4}(?:-[\d.]+)?|130\d\d|[A-Z]{2,}\d\d[A-Z]+", word, re.I)
        if isLong and not NO_NUMBER.fullmatch(word) and not facts.chip(word):
            return word
    return found and found[0]


def spelled(size):
    """This size as people write it, as a pattern: BC547 or BC 547, 128x64 or 128 x 64, 4xAA or 4 AA, USB-C or USB C"""
    words = re.findall(r"\d+|[A-Za-z]+|[^\w -]+", re.sub(r"(?<=[\dA-Z])x(?=[\dA-Z])", " x ", size))
    return "[ -]?".join("x" + "?" * after.isalpha() if word == "x" else word for word, after in zip(words, [*words[1:], ""]))


def sizes_in(row):
    """The sizes that its name says, the first one first: a BC547B is a BC547, a diode called 1N4003 is like a 1N4007, and 8x32 is a 32x8. A 2x18650 is no 18650 as well"""
    t, name = TYPES[row["type"]], plainly(row.get("name", ""))
    others, settings = t.get("alike", {}), t.get("settings", {})
    sizes = [size for size in settings.get("size", ()) if "volts" not in settings or "volts" in row or usual(t, "volts", size) is not None]            # of a pack nobody knows the volts

    def spans(way, end=r"(?!\d)"):
        return [m.span() for m in re.finditer(r"(?<![A-Z\d])%s(?:[A-Z]{1,2}(?=74))?%s%s" % (NOT, spelled(way), end), name, re.I)]
    found = {size: [*spans(size, r"(?!\d)" if re.search(r"\d\d", size) else r"(?![A-Z\d])"), *(span for other in others.get(size, "").split() for span in spans(other))] for size in sizes}               # BC547B, but not AAA
    for size in sizes:
        turned = re.sub(r"^(\d+)x(\w+)$", r"\2x\1", size)
        found[size] += [(a, b) for a, b in spans(turned) if not any(c <= a and b <= d for some in found.values() for c, d in some)] if turned != size else []
    begins = {size: [a for a, b in some if not any(c <= a and b <= d and d - c > b - a for more in found.values() for c, d in more)] for size, some in found.items()}
    said = sorted((size for size in sizes if begins[size]), key=lambda size: begins[size][0])
    return [size for size in said if not ORDER.fullmatch(size)] or said             # what a BC547 (NPN EBC) says about its legs is for against()


def alike(row):
    """The same row, with its size if only its name says that"""
    sizes = sizes_in(row) if "size" not in row else ()
    return {**row, "size": sizes[0]} if sizes else row


def is_numbered(t):
    """Is the size of such a part what is printed on it, such as 2N3904?"""
    size = t.get("settings", {}).get("size", ("",))[0]
    return PRINT.fullmatch(size) is not None and not re.match(r"\d+x", size)


def guessed(row):
    """The same row with a size, if nobody gives one and the name says nothing that Hardwire knows -> (that, what somebody has to look at because of it)"""
    kind, t, name = row["type"], TYPES[row["type"]], facts.head(row.get("name", ""))
    sizes = t.get("settings", {}).get("size", ())
    if "size" in row or "volts" in row or not sizes:
        return row, []
    size = next((size for size in sizes if size.startswith("PNP") and re.search(r"%s(?<!\w)PNP(?!\w)" % NOT, name, ANY)), sizes[0])
    row = {**row, "size": size}
    if re.fullmatch(r"\d+(?:x\d+|mm)", size):       # a display of 72x40, a button of 16mm
        other = re.search(r"(?<!\w)(?<!\d[.,])(\d{1,3} ?x ?\d{1,3})(?!\w| ?(?:[cm]m|inch|dots?)(?!\w))" if "x" in size else r"(?<!\w)(?<!\d[.,])(%s ?mm)(?!\w)" % N, name, ANY)
        return row, [SAYS % (other[1].replace(" ", ""), size)] if other else []
    number = (found := CELLS.search(name)) and found[0] if kind == "battery" else number_in(name) if is_numbered(t) else None
    order = next(filter(ORDER.fullmatch, sizes), None)
    other = "Any other battery has the size pack, with its volts" if kind == "battery" else "The size of any other one is the order of its legs, such as %s" % order if order else "Any other chip has the type chip, with its own pins" if is_family(t) else "Any other one gets the size that is most like it"
    return row, [UNKNOWN % (number, size, {"battery": "volts", "diode": "volts", "regulator": "legs, volts"}.get(kind, "legs"), other)] if number else []


def against(row):
    """What the name of a transistor, a MOSFET or a regulator says about its legs that isn't so for its size: [("PNP", "an NPN")] for a BC547 PNP, and [("the legs B C E", "E B C")] for a Q_NPN_BCE"""
    t, name = TYPES[row["type"]], row.get("name", "")
    if not any(map(ORDER.fullmatch, t.get("settings", {}).get("size", ()))):
        return []
    found, legs, isP = [], sized(t, t["rows"], row["size"])[0][3], sized(t, t.get("higher"), row["size"]) == ["E", "C"]
    said, own = (CHANNEL[one].search(name) for one in ("NP" if isP else "PN"))
    if said and "higher" in t:              # NPN or PNP, or N-channel or P-channel
        found.append((listed([one[0] for one in (own, said) if one]), ("a PNP" if isP else "an NPN") if row["type"] == "transistor" else "an N-channel one"))
    order = re.search(r"(?<!\w)({0})[ /-]?({0})[ /-]?({0})(?!\w)".format("|".join(t["pins"])), name, ANY)
    order = " ".join(order.groups()).upper() if order else legs
    if order != legs and len({*order.split()}) == 3:
        found.append(("the legs " + order, legs))
    return found


def heard(row):
    """{setting: (what its name says about it, what else makes it uncertain, can a plan take it from there?)} for each one that the plan leaves out: {"value": (["10k"], [], True)} for a Pull-up 10k, {"volts": ([60], ["that it is adjustable"], True)} for a 60V bench supply, and {"volts": ([12], [], False)} for a Supply for the 12V pump. The size has its own rules"""
    kind, whole, says = row["type"], row.get("name", ""), {}
    name = facts.head(whole)
    for key, rule in TYPES[kind].get("settings", {}).items() if name else ():
        some, hints, isSure = [], [], True
        if key == "size" or key in row and WROTE.get(kind) != (key, row[key]):
            continue
        if key == "value":
            some = values_in(kind, name)
        elif key == "count":
            hints = ["%s LEDs per metre" % one for one in DENSE.findall(name)] or ["%s x %s LEDs" % one for one in TIMES.findall(name)] or ["that there are %s of them" % one for one in PIECES.findall(name)]
            some = [] if hints else list(dict.fromkeys(map(int, [*PIXELS.findall(spread(name, PIXEL)), *(one for some in RINGS.findall(name) for one in re.findall(r"\d+", some))])))
        elif key == "volts" and kind in GIVES:
            some, takes, _ = volts_in(name)
            just = [] if some or takes else JUST.findall(name)
            if kind == "battery":
                some = battery_volts(name) or ["that it is a %s" % found[0] for found in CELLS.finditer(name) if key in row][:1]
                some, hints, isSure = some or takes, [] if some else just, bool(some)
            elif kind == "bare-relay":
                some = [one for one in some if all(volts in COILS for volts in (one if isinstance(one, tuple) else (one,)))]
            elif kind == "supply":                  # Buck from 12V only says what goes in
                some, isSure = some or takes, bool(some) and not (CONVERTS.search(name) and not takes)
                number = not some and number_in(name)
                hints = (["that it is a %s" % number] if number else just) + ["that it is adjustable"] * bool(ADJUSTABLE.search(name))
        elif isinstance(rule, list):
            some = [one for one in rule if re.search(r"%s(?:(?<!\w)(?:%s)(?!\w)%s)" % (NOT, WORDS.get(one, one), CHINESE.get(one, "")), name, ANY)]
        if not some and not hints and name != whole and (key == "volts" and kind in ("battery", "supply", "regulator") or kind == "fuse"):           # what it is for tells something, too
            some, isSure = [one for one in volts_in(whole)[0] if not isinstance(one, str)] if key == "volts" else values_in(kind, whole), False
        if some or hints:
            says[key] = some, hints, isSure
    return says


def filled(row):
    """-> (the same row with each setting that it leaves out, what somebody has to look at because of it). What the name says counts, if that is one thing and a plan can have it. Else it is what is usual, and somebody has to look at it unless that fits to all that the name says.
    Most parts have no name, only an id. If that says something, it counts as well, so lipo_3s called LiPo battery has 11.1 V, and psu_12v called 5V supply is a question"""
    given, texts = row, [plainly(words_of(row)), plainly(row.get("name", ""))]
    row = {**row, "name": texts[0]}
    if texts[1]:
        row["name"] = " ".join(texts) if sizes_in(row) or heard(row) or guessed(row)[1] else texts[1]
    sizes = sizes_in(row) if "size" not in row and row["type"] != "battery" else []
    row, doubts = guessed(alike(as_battery(row)))
    t, says, had = TYPES[row["type"]], heard(row), row
    settings = t.get("settings", {})

    def can(key, one):                              # 0 ohms are a wire. And one of 3.3 V can be any of several regulators, each with other legs
        return one != "0" and (key, row["type"]) != ("volts", "regulator") and (one in settings[key] if isinstance(settings[key], list) else not misfits(one, PART[key], SCHEMA))

    def fits(key, one):                             # a supply of 0-30V is adjustable. And a battery of 3.0-4.2V has 3.7
        ends = one if isinstance(one, tuple) and row["type"] != "battery" else [one]
        return all(meets(end, row[key]) for end in ends) if key == "volts" else one == row[key]
    show = lambda key, one: volts_said(one) if key == "volts" else one if isinstance(one, str) else "%d LEDs" % one
    row = {**row, **{key: some[0] for key, (some, hints, isSure) in says.items() if key not in row and isSure and len(some) == 1 and not hints and can(key, some[0])}}
    row = {**row, **{k: v for k in settings if k not in row and (v := usual(t, k, row.get("size"))) is not None}}
    if "size" in row and "size" not in given:
        if sizes and is_numbered(t):                # BC547 or TIP31C: Hardwire doesn't know the second one
            sizes += [number for way in OTHERWISE.split(row["name"]) if (number := number_in(way)) and not sizes_in({**row, "name": way})]
        doubts += [WHICH % (listed(sizes), sizes[0])] if len(sizes) > 1 else []
        doubts += [SAYS % pair for pair in against(row)]
    for key, (some, hints, _) in says.items():
        fit = [fits(key, one) for one in some] if key in row else []
        isSettled = key in had or key == "volts" and "size" in given                  # somebody can have chosen it
        if key == "color" or key not in row or (any(fit) if isSettled else some and all(fit)):
            continue                                # which color it has changes nothing
        said, has = listed([show(key, one) for one in [*some, *hints]]), show(key, row[key])
        most = max((float(number) for number in re.findall(r"([\d.]+(?:e\+\d+)?)(?= V)", said)), default=0)
        doubts.append(KILLS % (said, MOST_VOLTS, has) if most > MOST_VOLTS else (WHICH if any(fit) else SAYS) % (said, has))
    if row["type"] in ("battery", "supply", "regulator") and "volts" in row and "volts" not in given:
        # Whatever the words around them are: AC and more than 60 V are never left out without a word
        also = [one for one in distinct([one for text in texts for one in volts_in(text)[2]]) if not re.search(r"(?<![\d.])" + re.escape(one.removesuffix(" AC").strip("-")), " ".join(doubts))]
        doubts += [ALSO % (listed(also), volts_said(row["volts"]))] if also else []
    return {**{key: value for key, value in row.items() if key != "name"}, **({"name": given["name"]} if "name" in given else {})}, doubts


@functools.cache
def gives(name):
    """The volts of a supply or a battery that is called so: [12], [5, 9, 12] for one with a switch, and [(0, 30)] for an adjustable one. [] if its name doesn't say them. Cells made of NiMH have 1.2 V and go where others of 1.5 V go, so that is (1.2, 1.5)"""
    name = plainly(name)
    if CALLED_BATTERY.match(name) or CELLS.search(name):
        isMixed = any(volts == 1.2 for volts, _ in cells_in(name))
        return [(one, plain(round(one * 1.25, 2))) if isMixed and not isinstance(one, tuple) else one for one in battery_volts(facts.head(name)) if not isinstance(one, str)]
    some, _, isSure = heard({"type": "supply", "name": name}).get("volts", ([], [], False))
    return [(0, one) if ADJUSTABLE.search(name) and not isinstance(one, tuple) else one for one in some if isSure and not isinstance(one, str)]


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
        self.drops, self.carries, self.hears_from = (sized(t, t.get(what), size) for what in ("drops", "carries", "hears_from"))        # volts, of a diode. mA, of a transistor. Volts, of an op-amp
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


def size_named(row):
    """The size of a part as people should read it, as sizeNamed() in static/netlist.js. Of a chip, a transistor or a diode that is what is printed on it: a 1N4003 is like a 1N4007, but it isn't one"""
    t, name, size = TYPES[row["type"]], row.get("name", ""), row.get("size")
    if t["kind"] != "small" and not is_family(t) or not re.fullmatch(r"\S*\d\S*", size or ""):
        return size
    numbers = "|".join(one for one in (size, *t.get("alike", {}).get(size, "").split()) if re.search(r"\d", one))
    found = PRINT.fullmatch(name) or re.search(r"(?<![a-z0-9])(?:%s)(?!\d)\w*" % numbers, name, re.I)
    return found[0] if found else size


def chip_of(row):
    """The chip of a part, or None"""
    return size_named(row) if is_family(TYPES[row["type"]]) else TYPES[row["type"]].get("chip")


CALLED_BATTERY = re.compile(r"^(?!.*solar).*(batt?er|akku|18650|21700|(^|[^a-z])(li-?(po|ion|fepo)|(batt?|cells?|aaa?)(?![a-z])))", re.I)


def battery_size(said, volts):
    """The size of a battery that is called so and has so many volts. Any other one is a pack"""
    cells = re.search(r"(\d*) ?[x\u00d7]? ?(?<!a)aa(?![a-z])", said)
    if cells:
        return {1: "AA", 2: "2xAA", 3: "3xAA", 4: "4xAA"}.get(int(cells[1] or round(volts / 1.5)), "pack")
    if re.search("18650|21700", said):
        return "18650" if volts < 5 else "2x18650" if volts < 9 else "pack"
    return "9V" if re.search(r"(?<!\d)9 ?v|" + BLOCK, said) and volts < 10 else "LiPo" if re.search("li-?(po|fepo)", said) or 3.6 < volts < 3.9 else "pack"


def as_battery(row):
    """A battery with the size and the volts that its name says. And a power supply that is called a battery, as the battery that it is: plans had no other way to say it before there was a type for that. Any other part stays as it is."""
    isSupply, said = row["type"] == "supply", ("%s %s" % (row.get("id", ""), row.get("name", ""))).lower()
    if not (CALLED_BATTERY.match(said) or "volts" not in row and CELLS.search(said) if isSupply else row["type"] == "battery" and "name" in row and "size" not in row):
        return row
    row, name = {**row, "type": "battery"}, facts.head(row.get("name") or row.get("id", ""))
    if "volts" in row:
        if isSupply or CELLS.search(name) or cells_in(name) or number_in(name):
            return {**row, "size": battery_size(said if isSupply else name.lower(), row["volts"])}
        # An older file leaves the size LiPo out, so that is one unless its name says another kind, such as a pack, or no LiPo has such volts: 6 are four AA, and 9 a block
        known = () if sizes_in(row) else TYPES["battery"]["settings"]["volts"]["default"].items()
        size = next((size for size, volts in known if volts == row["volts"] and "18650" not in size), None)
        return {**row, "size": size} if size else row
    some = battery_volts(name)
    if isSupply and (all(meets(one, 5) for one in some) if some else not CELLS.search(name) and not volts_in(row.get("name", ""))[0]):
        some = [5]                                  # as any other supply
    if len(some) != 1 or misfits(some[0], PART["volts"], SCHEMA):               # filled() says so
        return row
    return {**row, "size": battery_size(name.lower(), some[0]), "volts": some[0]}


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


# ---- The circuit ---------------------------------------------------------------------------

def node(end):
    """mcu:GND.2 -> (mcu, GND): the pin as the circuit sees it."""
    id, _, pin = end.partition(":")
    return id, split(pin)[0]


def listed(words):
    """[a, b, c] -> a, b and c"""
    return ", ".join(words[:-1]) + " and " + words[-1] if len(words) > 1 else words[0]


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


def bend(volts):
    """How many volts more a zener diode takes with 2.7 times the current. Below 5 V that is a good deal"""
    return 0.05 + 0.35 / (1 + math.exp(4 * (volts - 5.1)))


def zener(volts, amps):
    """What such a diode holds with this current: its volts with 5 mA, and more with more. The formula is that of analog-mna.js"""
    return volts + bend(volts) * math.log(amps / 0.005) + 5 * (amps - 0.005)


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
        """The pin of this board that takes what a source gives, behind a diode if USB feeds it with more: a sentence, or nothing"""
        t = self.parts[id].type
        for pin, (low, high) in t["takes"].items() if isinstance(t.get("takes"), dict) else ():
            behind = volts < t.get("from_usb", {}).get(pin, 0)
            if low <= volts - DROP * behind and volts <= high and high > 4 and pin not in t.get("charges", ()):      # up to 3.6 V it is for the clock of the chip only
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
        """How many mA go through all that hangs together with this link, and through the pins there, while this is so and nothing else: ({a key: mA}, {a pin: mA}). state: as needs of a Row.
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
        return {key: 1e3 * abs(one) for key, one in amps.items()}, {n: 1e3 * abs(volts - rows[i][-1]) / r for n, (i, volts, r) in held.items()}

    @functools.cached_property
    def scenes(self):
        """What is on at once, for each pin and each transistor that LEDs hang at: [(a Row for each LED that is on then, {a key: mA}, {a pin: mA}), ...]. Of LEDs at different pins or transistors nobody knows if they ever are. But those in one part that share a pin of it are, such as the colours of an RGB LED. Behind a transistor that never closes all the way it says 0 mA, because how much that lets through isn't worked out here"""
        best = {row.key: row for row in self.lit}
        asked, found, seen = [(row.needs, row.key) for row in (*best.values(), *self.lit)], [], set()
        for id in dict.fromkeys(id for id, *_ in best):
            for pin in min((dict.fromkeys(key[i] for key in best if key[0] == id) for i in (2, 1)), key=len):            # its cathodes or its anodes, whatever it has fewer of
                rows = [row for row in best.values() if row.key[0] == id and pin in row.key[1:]]
                state = frozenset().union(*(row.needs for row in rows))
                asked += [(state, rows[0].key)] * (len(dict(state)) == len(state))
        for state, key in asked:
            if (state, key) not in seen:
                ma, pins = self.currents(state, self.leds[key])
                rows = {row.key: row for row in self.lit if row.needs <= state and row.key in ma}
                seen |= {(state, key) for key in rows}
                if {id for id, _ in state} & {*self.half_open}:
                    ma, pins = dict.fromkeys(ma, 0), {}
                found.append(([*rows.values()], ma, pins))
        return found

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
        inlets = [(board.id, pin) for pin in board.type["takes"] if pin not in board.type.get("charges", ())]
        self.source = next((got for got in map(self.powered, inlets) if got and got[0] > 0 and got[1][0] != board.id), None)


class Driven(Circuit):
    """The circuit while its transistors are on: the B of each one is 0.7 V away from its E then. bases: {the net of such a B: the volts there}"""

    def __init__(self, c):
        self.__dict__.update(c.__dict__)
        some = [(c.nets.root((id, "B")), part, c.level((id, "E"))) for id, part in c.parts.items() if part.row["type"] == "transistor" and c.level((id, "E")) and not c.level((id, "B"))]
        self.bases = {net: (level[0] + (0.7 if part.higher[0] == "C" else -0.7), (part.id, "B")) for net, part, level in some}
        self.levels = {**c.levels, **self.bases}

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


# ---- Rules. Each takes a circuit and yields problems ---------------------------------------

BUSES = {"i2c": {"i2c-sda": "sda", "i2c-scl": "scl"}, "spi": {"spi-sck": "sck", "spi-mosi": "mosi", "spi-miso": "miso"},
         "uart": {"uart-rx": "tx", "uart-tx": "rx"}, "i2s": {"i2s-sck": "sck", "i2s-ws": "ws"}}       # what a part receives, the board sends
SHARED = ("i2c-sda", "i2c-scl", "spi-sck", "spi-mosi", "spi-miso", "i2s-sck", "i2s-ws")
# What a signal is called at a module or a chip that only the plan knows. Its other pins can be contacts of a relay or the outputs of a motor driver, and these take what they switch
SIGNAL = re.compile(r"(?:U?[RT]XD?|SDA|SCL|SDI|SDO|SCK|[BMS]?CLK|MOSI|MISO|N?CS|N?SS|CE|DC|DIN?|DOUT?|DQ|DATA|SIG(?:NAL)?|INT|IRQ|N?RST|N?RESET|PWM|TRIG|ECHO|EN|ENABLE|IN|LRC?K?|WS|D(?=\d)|GPIO|IO)[-_]?\d{0,2}", re.I)
SENDS = ("out", "analog", "uart-tx", "spi-miso", "io")              # puts a voltage on its net by itself
HEARS = ("in", "i2c-sda", "i2c-scl", "spi-sck", "spi-mosi", "spi-cs", "uart-rx", "i2s-sck", "i2s-ws")         # takes a signal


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
    draw, unknown, fed = collections.defaultdict(list), collections.defaultdict(list), collections.defaultdict(set)     # supply -> [(mA, part)], [part]; part -> supplies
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
            else:
                fed[part.id].add(level[1])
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

    def behind(source, been=()):
        """All that hangs on this supply, as (mA, part), and the parts of which nobody knows it. What a regulator gives it also takes"""
        known, un = [], [*unknown[source]]
        for ma, part in draw[source]:
            more, others = behind((part.id, "OUT"), (*been, source)) if part.type.get("loses") and source not in been else ((), ())
            known.append((ma + sum(each for each, _ in more), part))
            un += others
        return known, un

    for source in dict.fromkeys((*draw, *unknown)):
        giver, (known, un) = c.parts[source[0]], behind(source)
        gives = giver.type["gives"][source[1]]
        if giver.type.get("loses"):
            gives, comes, total = [gives[0], giver.carries or gives[1]], c.powered((giver.id, "IN")), sum(ma for ma, _ in known)
            lost = comes[0] - giver.gives["OUT"] if comes else 0
            if lost * total / 1000 > HEAT + 0.05:
                yield problem(giver.field, "%s has to turn up to %.2g W into heat, because %.2g V are lost in it with up to %d mA. Without a heat sink it can take about %g W, and then it switches itself off. Feed it with fewer volts, or take a step-down converter"
                              % (giver.id, lost * total / 1000, lost, total, HEAT), "warning")
        if isinstance(gives, list) and giver.kind == "board" and un:                # a supply of its own is the way out of this
            yield problem(un[0].field, "Hardwire doesn't know how much current %s can draw, and %s can give only %d mA. Look it up in the datasheet%s, or use another supply"
                          % (listed([part.id for part in un]), name(source), gives[1], " and put it into the plan as ma" * all("own" in part.type for part in un)), "warning")
        if isinstance(gives, list) and known:
            total, (most, part) = sum(ma for ma, _ in known), max(known, key=lambda p: p[0])
            if total > gives[1]:
                share = 100 * (gives[1] - total + most) / most
                how = "Keep its brightness below %d %% in code, or give" % share if part.type.get("ma_each") and share > 5 else "Give"
                note = ". If only the logic of %s runs on this pin, its share is much smaller, but everything on the pin together must stay under %d mA" % (part.id, gives[1]) if "own" in part.type and len(fed[part.id]) > 1 else ""
                yield problem(part.field, "%s can give %d mA, but up to %d mA are needed, %d of them for %s. %s it a supply of its own and join the grounds%s"
                              % (name(source), gives[1], total, most, part.id, how, note), "warning")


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
            t, users = c.parts[pin[0]].type, c.users(nodes)
            for n in users:
                role, takes = c.role(n), most_ma(c.parts[n[0]]) or 0
                if role == "analog" and pin[1] not in t.get("analog", [pin[1]]):
                    yield problem(c.field[n], "%s gives a voltage, but %s can't measure one%s" % (name(n), name(pin), "" if t["analog"] else ", and no other pin there can. Put an ADS1115 in between"), accepted=free(c, pin[0], t["analog"]))
                elif pin[1] in t.get("input_only", ()) and role not in ("analog", "out", "uart-tx", "spi-miso", "contact"):
                    yield problem(c.field[n], "%s can only be an input, but %s needs a signal from it" % (name(pin), name(n)), accepted=free(c, pin[0]))
                elif "driver" in c.parts[n[0]].type:
                    yield problem(c.field[n], "%s is far too weak for %s and can burn out. Put a %s in between" % (name(pin), n[0], c.parts[n[0]].type["driver"]))
                elif role == "in" and "power" not in c.parts[n[0]].roles.values() and c.nets.root(n) == c.nets.root(pin) and takes / (1 + PIN * takes / 1e3 / (c.logic(pin) or 5)) > 1.25 * c.parts[pin[0]].pin_ma[1]:          # a buzzer lives on this pin alone, behind the ohms in there
                    yield problem(c.field[n], "%s takes up to %d mA, and %s may give %d at most. Put a transistor in between" % (n[0], takes, name(pin), c.parts[pin[0]].pin_ma[1]), "warning")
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


def carried(c):
    """No transistor switches more than it can carry"""
    for part in (p for p in c.parts.values() if p.carries):
        ends = [(part.id, pin) for pin in "CE" if (part.id, pin) in c.field and not c.fixed((part.id, pin))]
        behind = {m[0]: c.parts[m[0]] for end in ends for m in c.net[c.nets.root(end)] if c.role(m) in ("power", "ground") or c.parts[m[0]].row["type"] == "dc-motor" or "coil" in c.parts[m[0]].type and m[1].startswith("COIL")}
        loads = {id: STARTS if one.row["type"] == "dc-motor" else most_ma(one) or 0 for id, one in behind.items()}
        need = sum(loads.values())
        if need <= part.carries:
            continue
        most = max(loads, key=loads.get)
        takes = "%s may take about %d or more when it starts. That is an estimate for a small motor, and its stall current says it exactly" % (most, STARTS) if len(loads) == 1 and behind[most].row["type"] == "dc-motor" else "%s %s up to %d" % (listed(sorted(loads)), "take" if loads.keys() - {most} else "takes", need)
        better = [size for size, ma in part.type["carries"].items() if ma >= 1.25 * need and sized(part.type, part.type["higher"], size) == part.higher]
        better += ["a MOSFET such as an IRLZ44N"] if part.higher[0] == "C" and (part.id, "C") in ends else [] if better else ["a MOSFET such as an IRLZ44N between its minus and ground"]
        dim = ", or keep its brightness below %d %% in code" % (100 * part.carries / need) if "ma_each" in behind[most].type and len(loads) == 1 and part.carries > 0.05 * need else ""
        yield problem(part.field, "%s carries %d mA at most, but %s. Take %s instead%s" % (part.id, part.carries, takes, " or ".join(filter(None, (", ".join(better[:-1]), better[-1]))), dim), "warning")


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


def glow(part, plus, minus):
    """How many volts an LED takes between these two of its pins"""
    return GLOW.get("blue" if part.row["type"] == "rgb-led" and {plus, minus} & {"G", "B"} else part.row.get("color"), GLOWS)          # the green one in an RGB LED is made like the blue one


def strength(c, n):
    """How many mA a pin may give or take: (the fewest that somebody names, from how many on it is too much, what to say then). Of a part of the user's own nobody knows it, an NE555 gives 200, and an output for a motor a lot more"""
    part, (least, most) = c.parts[n[0]], c.parts[n[0]].pin_ma
    if part.type.get("own") or part.row["type"] == "ne555" or c.bridges(n):
        return math.inf, math.inf, ""
    return (least, 1.25 * most, "%s may give %d at most" % (name(n), most)) if most < math.inf else (least, 1e3 * TOO_MUCH, "that is too much for " + name(n))


def called(c, rows):
    """The LEDs in these rows as people call them, in the order of the plan, and if it is only one. Of an RGB LED or a digit the pins, if not all that are wired are meant"""
    keys = [key for key in c.leds if any(key in row.leds for row in rows)]
    whole = [id for id in dict.fromkeys(id for id, *_ in keys) if all(row.key in keys for row in c.lit if row.key[0] == id)]
    pins = [(id, minus if plus == "COM" or c.parts[id].row.get("common") == "anode" else plus) for id, plus, minus in keys if id not in whole]
    return listed(whole + ([name(*pins)] if pins else [])), len(whole) + len(pins) == 1


def shining(c):
    """A resistor for each LED, and not too much current through any of them or out of a pin"""
    found, ruins = {}, 1e3 * TOO_MUCH
    fits = lambda volts, ma: max(1, 1e3 * volts / min(ma, 200 / max(volts, 1)))             # ohms. A usual resistor can take a quarter of a watt

    def say(key, much, row, words):
        """Of the same thing in several scenes only the worst"""
        if much > found.get(key, (-1,))[0]:
            found[key] = much, problem(c.parts[row.leds[0][0]].field, words, "warning")
    for rows, ma, pins in c.scenes:
        limits = [(n, *strength(c, n)) for n in pins]
        over = [(n, harm, [row for row in rows if n in dict(row.needs) and ma[row.key] > 0.01 * pins[n]]) for n, _, limit, harm in limits if pins[n] > limit]
        weak = next(((n, harm, some) for n, harm, some in over if some and sum(ma[leds[0]] for leds in {row.leds for row in some}) > 0.5 * pins[n]), None)
        most = min([20, *(0.8 * least for _, least, *_ in limits)]) if pins else math.inf            # mA. A fifth below the limit, because a real LED can need fewer volts than this one. And it doesn't count on the ohms of a pin and an LED, which are estimates
        bare = [row for row in rows if row.ohms < 1 and (not row.leds[1:] or ma[row.key] > ruins or weak)]          # enough of them in a row take all the volts themselves
        for row in bare:
            who, least = called(c, [row])[0], fits(row.left, min(20, most))
            what = "%s have no resistor in their row, so they" % who if row.leds[1:] else "%s has no resistor from %s to %s, so it" % row.key
            say(("bare", who if row.leds[1:] else row.key[0]), 0, row, "%s can draw excessive current. Put %s in series" % (what, "220 to 470 ohms" if least <= 220 else resistor(least)))
        bright = collections.defaultdict(list)
        for row in rows:
            if row.ohms >= 1 and ma[row.key] > ruins:
                bright[row.behind].append(row)
        wrong = [(some, max(ma[row.key] for row in some), " each", "more than %d ruins a usual LED" % ruins) for some in bright.values()]
        if weak and not bare and not wrong:
            wrong = [(weak[2], pins[weak[0]], " together", weak[1])]
        for some, much, how, why in wrong:
            (who, one), first, left = called(c, some), some[0], {row.leds: row.left for row in some}
            shared = next((i for i in (1, 2) if how == " together" and all((row.key[0], row.key[i]) == (first.key[0], first.key[i]) for row in some[1:])), None) if some[1:] else None            # the LEDs are in one part and have this pin in common, as in a digit
            if all(row.behind == first.behind for row in some):
                share = max(1, min((ma[key] for key in first.behind), default=much) / much)             # so many of them share what comes through
                fix = "%s in series instead of %.3g ohms" % (resistor(fits(max(left.values()), min(20 * share, most))), first.ohms)
            else:
                fix = resistor(1e3 * sum(left.values()) / most) + " in series with each"
                if shared:
                    others = len({key[shared] for key in c.leds if key[0] == first.key[0]}) > 1
                    fix += " of its LEDs, or a transistor between %s and %s%s" % (name((first.key[0], first.key[shared])), name(weak[0]), ", and so for each digit" * others)
                else:
                    fix += ", or give them pins of their own"
            say((how, who if how == " each" else first.key[0] if shared else weak[0]), much, first, "%s get%s about %d mA%s, and %s. Put %s" % (who, "s" * one, round(float("%.2g" % much)), how * (not one and (how == " each" or len(left) > 1)), why, fix))
    yield from (one for _, one in found.values())


def loaded(c):
    """No pin of a board gives or takes too much through resistors and diodes. If most of it goes through LEDs, shining() says so"""
    c = Driven(c)
    for n in [n for n in c.field if c.parts[n[0]].kind == "board" and c.role(n) == "io" and not c.level(n)]:
        (least, most, harm), (links, ends, drives), worst = strength(c, n), c.load(n), None
        most = min(most, c.parts[n[0]].pin_ma[1])               # what a resistor lets through is no estimate, as it is with an LED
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
        first = list(dict.fromkeys(key[0] for key, one in links.items() if here in (one.high, one.low) and ma.get(key, 0) > 0.01 * most))
        sizes = [c.parts[id].row["value"] for id in first if c.parts[id].row["type"] == "resistor"]
        if len(sizes) < len(first):
            fix = "Put %s in series" % resistor(need - has)
        elif sizes[1:]:
            fix = "Take ones with %s or more" % resistor(len(sizes) * need)
        else:
            fix = "Take %s or more instead of %s" % (resistor(ohms(sizes[0]) + need - has), sizes[0])
        yield problem(c.parts[first[0]].field, "%s about %d mA through%s while %s is %s, and %s. %s%s" % (
            listed(first) + (" let" if first[1:] else " lets"), round(float("%.2g" % most)), " together" * bool(first[1:]), name(n), "high" if high else "low", harm, fix, "" if drives else ", or put a transistor in between"), "warning")


def starved(c):
    """No LED takes the current from the others on the same resistor, because it needs fewer volts"""
    found, usual = {}, {row.key: row for row in c.lit}
    for rows, ma, _ in c.scenes:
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


def watts_in(name):
    """How many watts a part of this name takes, such as 5W, 1/4 W or 250mW, or None"""
    m = re.search(r"(?<![\w.,/])(\d+)(?:/([1-9]\d*)|[.,](\d+))? ?(m?)W(?:atts?)?(?!\w)", name, re.I | re.A)
    return m and float("%s.%s" % (m[1], m[3] or 0)) / float(m[2] or 1) / (1000 if m[4] else 1) or None


def hot(c):
    """No resistor turns more into heat than it can take for long. That is a quarter of a watt, unless its name says more. Most buttons are pressed for a moment only, so it says if somebody has to hold one down for that"""
    levels, (timers, buttons) = [volts for volts, _ in c.levels.values()], ({id for id, part in c.parts.items() if part.row["type"] == kind} for kind in ("ne555", "button"))
    still = {*c.half_open, *timers}
    bright = {key for _, ma, _ in c.scenes for key in ma if key in c.leds and ma[key] > 1e3 * TOO_MUCH}               # shining() says that already, and what it suggests stays cool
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
    found = [*unsettled(c), *plugged(c)] + c.shorts + [p for rule in (connected, supplied, unplugged, voltages, sharing, buses, choice, one_way, carried, zeners, regulated, listening, enabled, seeing, coils, contrast, lamps, shining, loaded, starved, hot, crowded) for p in rule(c)]
    return sorted(as_wired(c, found), key=lambda p: p["level"] == "warning")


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


# ---- For the rest of Hardwire --------------------------------------------------------------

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


def own_file(folder, wanted, kinds, largest, what):
    """Where a file is that a plan names. It has to be in the project folder and not too large."""
    path = local_file(folder, wanted, kinds)
    try:
        size = path.stat().st_size if path else None
    except OSError:
        size = None
    if size is None:
        raise Refused("not_found", "There is no %s %s in the folder of this chat." % (what, wanted[:200]), 404)
    if size > largest:
        raise Refused("too_large", "%s is larger than %d MB." % (wanted, largest / 1e6), 413)
    return path


def case_file(folder, wanted):
    """Where a case goes that an agent saves. It replaces one that was saved from here. Anything else stays, such as a model of the user, or a case with the settings of a slicer in it."""
    path = local_file(folder, wanted)
    if path is None:
        raise Refused("invalid_arguments", "%s is outside the folder of this chat." % wanted, problems=[problem("enclosure_export", "must be a file in the project folder")])
    try:
        with path.open("rb") as file:
            ours = file.read(len(SIGNED)) == SIGNED or bench.ours(path)
    except FileNotFoundError:
        ours = True
    except OSError as e:                            # a folder of that name, or no right to read it
        raise Refused("not_possible", "Can't replace %s: %s" % (path, e.strerror), 409)
    if not ours:
        raise Refused("exists", "%s is there already, and it isn't a case that was saved from here. Choose another name." % path, 409, problems=[problem("enclosure_export", "exists already")])
    return path


def nodejs():
    """A Node.js that is new enough, or None"""
    path = probe.locate("node")
    with contextlib.suppress(OSError, subprocess.SubprocessError):
        said = path and subprocess.run([path, "--version"], stdin=subprocess.DEVNULL, capture_output=True, text=True, timeout=30, env=programs.environment()).stdout
        if said and tuple(map(int, re.findall(r"\d+", said)[:2])) >= NODE:
            return path
    return None


def case_maker(call):
    """Who makes the case for an agent: Node.js, or an open page where there is none. Both run the same code -> f(call, plan, files, made), which puts it into the file made -> what there is to say about it"""
    if node := nodejs():
        return functools.partial(case_in_node, node)
    pages = [*call.app.pages, *call.chat.pages]     # any will do. Best is the one that has opened this chat last, because the user looks at it
    if not pages:
        raise Refused("no_page", "The Hardwire page makes the case, and none is open. Ask the user to open it, then do this again. With Node.js %d.%d or newer on this computer it works without the page." % NODE, 409,
                      get="https://nodejs.org")
    return functools.partial(case_in_page, pages[-1])


def case_in_node(node, call, plan, files, made):
    job, report = made.with_name("job.json"), made.with_name("report.json")
    job.write_text(json.dumps({"plan": plan, "bench": call.app.settings()["bench"], "files": files, "out": str(made), "report": str(report)}, default=str), encoding="utf-8")
    adapters.run(call, [node, "--no-warnings", str(CASE), str(job)], "case_failed")
    return json.loads(report.read_text(encoding="utf-8"))


def case_in_page(page, call, plan, files, made):
    id, box = secrets.token_hex(8), queue.SimpleQueue()
    ASKED[id] = box
    call.on_stop(lambda: box.put(({"error": "It was stopped."}, b"")))
    try:
        page.send({"t": "case", "id": id, "session": call.chat.id, "plan": plan, "bench": call.app.settings()["bench"], "files": {**{key: plan["enclosure"][key] for key in ("base", "lid") if key in files}, "more": {name: plan["enclosure"]["pieces"][name]["file"] for name in files.get("more", {})}}, "format": made.suffix[1:]})
        for _ in range(PATIENCE):
            with contextlib.suppress(queue.Empty):
                head, data = box.get(timeout=1)
                break
            if page not in call.app.pages:
                raise Refused("no_page", "The page was closed before the case was ready. Do this again once it is open.", 409)
        else:
            raise Refused("no_answer", "The page has not made the case within %d seconds. A browser slows down pages in the background: bring it to the front." % PATIENCE, 409)
    finally:
        call.on_stop(None)
        del ASKED[id]
    if "error" in head:
        raise Refused("case_failed", head["error"], 409)
    if made.suffix == ".3mf":
        bench.check(data)                           # what comes from a page is a plain case, or it isn't kept
    elif not data.startswith(SIGNED):
        raise Refused("wrong_file", "This is not an .stl file of a case.")
    made.write_bytes(data)
    return head["about"]


def case_made(request):
    """The answer of a page: one line of JSON, and after it the file"""
    box = ASKED.get(request.params["id"])
    if box is None:
        raise Refused("not_found", "Nobody waits for this case any more.", 404)
    head, _, data = request.data.partition(b"\n")
    box.put((json.loads(head), data))


def printed_case(call, plan, make):
    """make: see case_maker() -> {enclosure: what there is to say about the case, png: a picture, if an agent wants to look at it}, or None if the user has stopped it"""
    wanted, own, which = call.args.get("enclosure_export"), plan.get("enclosure", {}), ""
    files = {key: own_file(call.folder, own[key], (".stl",), LARGEST_MODEL, "3D model") for key in ("base", "lid") if key in own}
    if "base" in own:
        files["more"] = {name: own_file(call.folder, piece["file"], (".stl",), LARGEST_MODEL, "3D model") for name, piece in own.get("pieces", {}).items()}
    call.tell(stoppable=True)                       # until something gets written
    with tempfile.TemporaryDirectory() as lent:
        made, drawn = [pathlib.Path(lent) / name for name in ("case" + (pathlib.Path(wanted).suffix if wanted else ".3mf"), "case.png")]
        about = make(call, plan, files, made)
        told = adapters.run(call, [sys.executable, str(PRINTING / "stl.py"), str(made)], "case_failed")
        if call.args.get("enclosure_preview"):
            adapters.run(call, [sys.executable, str(PRINTING / "render.py"), str(made), "--out=%s" % drawn], "case_failed")
        data, picture = made.read_bytes(), drawn.read_bytes() if drawn.exists() else None
    about["checks"].update(closed="ok", overhang="ok")
    for line in told:
        if line.startswith(str(made)):              # here begins what it says about the next part
            which = line[len(str(made)):].strip(", :") or "the case"
        check, level = ("closed", "error") if re.match("[A-Z ]+: ", line) else ("overhang", "warning") if " hang out " in line else (None, "")
        if check:
            about["checks"][check] = level
            about["issues"].append({"check": check, **problem("enclosure", "%s: %s" % (which, line), level)})
    about["issues"].sort(key=lambda p: p["level"] == "warning")
    if not call.last_step():
        return None
    if wanted:
        path = case_file(call.folder, wanted)       # once more, because by now a link can be there that leads out of the folder
        try:
            path.parent.mkdir(parents=True, exist_ok=True)
            write_private(path, data)
        except OSError as e:
            raise Refused("not_possible", "Can't write %s: %s" % (path, e.strerror), 409)
        about = {"file": str(path), **about}
    return {"enclosure": about, **({"png": base64.b64encode(picture).decode()} if picture else {})}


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
