"""What the name of a part says about its settings: its volts, its value, its size, how many LEDs or cells it has. Often nobody
gives more than a name. The plan, the parts that somebody owns, schematics and the look-up in shops all ask here. Two other
kinds of text have rules of their own: what a net is called, see volts() in schematic.py, and what the description of a product
says about its supply, see supply() in facts.py.

All of it reads a name that plainly() has gone over. With re.A a word ends before other letters, too, so there is a 12V in
12V电源.

Copyright (c) 2026 Keven Crick. SPDX-License-Identifier: MIT"""
from __future__ import annotations

import collections
import functools
import math
import re
import unicodedata

from . import facts
from .catalogue import MOST_VOLTS, PART, SCHEMA, TYPES, is_family, listed, sized, usual
from .schema import problems as misfits

STEPS = 1, 1.2, 1.5, 1.8, 2.2, 2.7, 3.3, 3.9, 4.7, 5.6, 6.8, 8.2, 10       # the resistors that one can buy, and the same times 10, 100 and so on
FINE = *STEPS, 1.1, 1.3, 1.6, 2, 2.4, 3, 3.6, 4.3, 5.1, 6.2, 7.5, 9.1       # twice as many of them, as in a large assortment
PRINT = re.compile(r"(?![a-z]\d\d?$)(?=.*\d\d)[\w-]+", re.I)          # BC548, but not D12, as isPrint() in static/netlist.js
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
BEFORE = re.compile(r"(?:(?P<of>(?<!\w)AC|(?<!\w)(?<!AC[-/ ])DC) OUT(?:PUTS?)?(?: voltage)?[ ,:=(]*|(?:(?:(?P<into>(?<![\w-])(?:V ?IN|IN|FROM)(?!\w)|(?<![\w-])(?:%s))|(?P<out>(?<![\w-])(?:%s)))(?: (?:voltage|range|of))*[ :=(]*)?(?:(?P<ac>(?<!\w)AC)|(?P<dc>(?<!\w)(?<!AC[-/ ])DC))?[ :]*)$" % (GOES_IN, COMES_OUT), ANY)
KIND = re.compile(r"(?: ?(?:(?P<ac>AC(?!\w)(?! ?(?:[-/]|to) ?DC(?!\w))|~(?! ?-?%s[ -]?V))|(?P<dc>DC(?!\w))))?" % N, ANY)
WAY = re.compile(r"(?: ?(?:(?P<into>%s|IN(?!\w)(?= ?(?:$|[^\w\s-]|- |\d|V?OUT|AND|OR)))|(?P<out>%s)))?" % (GOES_IN, COMES_OUT), ANY)
# In 220V output 12V, the output are the 12V. But not in 5V output 12V input, where the 12V have a word of their own
NEXT = re.compile(r"(?: (?:voltage|range|of))*[ :=(+\u00b1-]*(?:[AD]C ?)?{0}[ -]?k?V(?:olts?)?+(?!(?: ?(?:[-/~&]|or|and|to) ?{0} ?k?V(?:olts?)?)*(?: ?[AD]C|~)? ?(?:IN(?!\w)|{1}|{2}))".format(N, GOES_IN, COMES_OUT), ANY)
GIVEN = re.compile(r"(?<![a-z])(?:%s)" % COMES_OUT, ANY)
LINK = re.compile(r" ?(?:AC|DC)? ?(?:(?P<into>->|=>|\u2192|转)|(?P<to>to|到|至)|(?P<up>-|~|\.\.+)|(?P<list>[/&]|or|and|或)) ?(?:AC|DC|USB(?:-C)?|V?OUT(?:PUTS?)?:?|输出)? ?", ANY)
ADJUSTABLE = re.compile(r"(?<![a-z])(?:lab|bench|adjustable|variable)(?![a-z])|可调", ANY)
CONVERTS = re.compile(r"(?<![a-z])(?:boost|buck|step|dc[ /-]?dc|convert\w*)(?![a-z])|[升降]压", ANY)            # is that what goes in, or what comes out?
# MAX output 28V, up to 28V output, output 28V max and min output 5V: it can be set to others. But not output 12V max 2A
LIMIT = re.compile(r"{0}(?: ?(?:{1}))?(?: (?:voltage|of))*[ :=()]*{2} ?V|{2} ?V(?:olts?)?(?: ?DC)?(?: ?(?:{1}))? ?\(?{0}(?!\.? ?\d)".format(r"(?:(?<![a-z])(?:m(?:ax|in)(?:imum|\.)?|up to)(?![a-z])|最大|[<\u2264])", COMES_OUT, N), ANY)
ONLY_DOWN = re.compile(r"(?!.*(?:boost|step[ -]?up|升)).*(?:(?<![a-z])(?:buck|step[ -]?down)(?![a-z])|降压)", ANY)             # it never makes 35 V of 1.25
AC_TO_AC = re.compile(r"(?<!\w)AC ?(?:[-/]|->|\u2192|to) ?AC(?!\w)", ANY)                # what is called so gives AC, wherever its volts stand in the name
AC_OUT = re.compile(r"(?<!\w)(?<!V )AC OUT(?:PUTS?)?(?!\w)(?!\W*\d[\d.,/ -]*V)", ANY)                # so does a 12V supply with AC output. But in 230V AC output, 12V that is only said about the 230
ADAPTS = re.compile(r"(?<= AC)[ -](?:(?:power|supply|wall|mains|plug|travel|switching|usb)[ -])*(?:adapt[eo]r|charger)", ANY)                # most of those that are called 12V AC adapter give DC, and AC is what they are plugged into
# What it withstands: 1kV isolation, isolation voltage 1500V. But 600V isolation 4kV has 600 V as well, and a 1000V isolation transformer or a 1000V isolated output gives them
ISOLATION = re.compile(r"(?:rms)?[ -]?(?:galvanic )?isolat(?:(?P<sure>ion)(?! transformer|(?: (?:voltage|rating|test|of))*[ :=(]*(?:\d{3}|\d[\d.,]* ?k))|ed(?![^\d,;|/]*(?<![a-z])out))", ANY)
ISOLATION_OF = re.compile(r"(?P<sure>isolation)(?: (?:voltage|rating|test|of))*[ :=(]*$", ANY)
INVERTER = re.compile(r"(?<![a-z])inverter(?![a-z])|逆变", ANY)
# AC power supply and AC transformer, but not AC power supply adapter, 230V AC power supply and AC/DC power supply
AC_SUPPLY = re.compile(r"(?<!\w)(?<!V )(?<![-/])AC (?:(?:variable|adjustable|regulated|stabili[sz]ed|isolated|bench|lab|linear|power) )*(?:supply|source|transformer)(?!\w| (?:adapt[eo]r|charger))", ANY)
INVERTS = re.compile(r"(?<![a-z])(?:inverter|generator|(?-i:UPS)|power ?(?:station|bank))(?![a-z])|逆变", ANY)              # of these 110V/220V come out

CELLS = re.compile(r"(?<!\w)(?:Ni-?(?:MH|Cd)|lead[ -]?acid|AGM|SLA|(?:coin|button)[ -]?cell|(?:car|truck|boat|bike|motorcycle|scooter|drill|laptop|UPS)[ -](?:battery|akku))(?!\w)", ANY)          # how many volts they have depends on how many cells are in them
# The volts of one cell, how it is written, what the catalogue calls a battery of such cells, if it has a size for them, and how many mA they give at most, if that is little: the largest current for which a maker still shows a curve (Duracell MN1604, Energizer X91 and X92), and for a coin cell what one allows for a moment (EEMB). First by how large they are, then by what they are made of. 2x18650, 4 AA and AA x 4 also say how many there are, and so do 3S and 3 cells
SIZED = ((3.7, r"(?<!\d)(?:18650|21700)(?!\d)", "18650", None), (3.7, r"(?<!\d)(?:14500|14650|16340|17500|18350|18500|20700|26650)(?!\d)", None, None), (1.5, r"(?<![a-wyz])aas?(?!\w)", "AA", (1000, "AA cells do")), (1.5, r"(?<![a-wyz])a{3,4}s?(?!\w)", None, (1000, "AAA cells do")),
         (1.5, r"(?<![a-z])lr-?\d{1,2}(?!\d)|(?<![\w-])[cd][ -]?cells?(?!\w)", None, None),
         (9, r"(?<!\w)(?:pp3|6lr61|6l?f22)(?!\w)", "9V", (250, "a 9V block does")), (3, r"cr[ -]?\d{4}(?!\d)", None, (15, "a coin cell does for a moment")), (3, r"cr[ -]?(?:\d{3}|\d{5})(?!\d)", None, None), (6, r"(?<!\w)(?:lantern|4r25|2cr5|cr-?p2)(?!\w)", None, None), (4.5, r"(?<!\w)3r12(?!\w)", None, None))
MADE_OF = (3.2, r"li-?fe-?po\w*|lfp|(?-i:LiFe)(?!\w)", "LiPo", None), (1.2, r"ni-?(?:mh|cd)", None, None), (3.7, r"li-?po", "LiPo", None), (3.7, r"li-?ion", None, None)
# volts: of one cell. count: how many are in a row, or 0 if nobody says so. size: what the catalogue calls a battery of them, or None. most: (how many mA they give at most, the words for that), or None
Cell = collections.namedtuple("Cell", "volts count size most")
COUNTED = r"(?:(?<!\w)(?<!\d[.,])(\d\d?) ?[x节]%s ?)?(?:%s)(?: ?x ?(\d\d?)(?![\w.,]| ?[cm]m))?"
IN_A_ROW = re.compile(r"(?<!\w)(?<!\d[.,])(\d\d?)(?:S(?:\d+P)?(?!\w)|[ -]?cells?(?!\w)|串)", ANY)

# What its maker calls a zener diode says its volts: a BZX55C5V1, a ZMM5V1, a MM3Z5V1 and a 1N4733A have 5.1
ZENER = re.compile(r"\b(?:1N47(2[89]|[345]\d)(?!\d)|(?:BZ[A-Z]\d{2,3}-?[A-F]|ZMM|ZPD)(\d{1,2})(?:[V.](\d+))?(?!\d)|MM\w?Z(\d{1,2})V(\d+)(?!\d))", re.I)
ZENERS = (3.3, 3.6, 3.9, 4.3, 4.7, 5.1, 5.6, 6.2, 6.8, 7.5, 8.2, 9.1, 10, 11, 12, 13, 15, 16, 18, 20, 22, 24, 27, 30, 33, 36, 39, 43, 47, 51, 56, 62)            # of a 1N4728, a 1N4729 and so on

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


def read_volts(name, isSupply=False):
    """What a name says about each of its volts: {"is": 12, "most": 12, "ac": does it say AC, "dc": or DC, "out": that they come out, "in": do they go in}. isSupply: no wall has 12 V AC, so that is what a supply gives, unless its name says that it goes in"""
    name, some, first, end = spread(GLUED.sub(r"\1 ", WALL.sub(r"\1\2\3V", name)), VOLT), [], 0, 0                 # first: where the last list begins, as in 12V/24V to 5V
    inverts, isAC = INVERTS.search(name) is not None, bool(AC_TO_AC.search(name) or isSupply and AC_OUT.search(name))
    ends = lambda one: one["is"] if isinstance(one["is"], tuple) else (one["is"],)
    is_mains = lambda one: not (one["dc"] or one["out"] or inverts) and all(not isinstance(volts, str) and (85 <= volts <= 130 or 180 <= volts <= 265) for volts in ends(one))
    for m in VOLTS.finditer(name):
        ahead, before, volts = name[:m.start()], name[end:m.start()], plain(float("%s.%s" % m.group(1, 2)) if m[1] else float(decimal(m[3] or m[4])) * (1000 if "kv" in m[0].lower() else 1))
        told, kind = BEFORE.search(before), KIND.match(name, m.end())
        of = (told["of"] or "").upper()             # AC output: 12V
        way = None if told["into"] or told["out"] or of else WAY.match(name, kind.end())           # either input 12V, output 5V or 12V in, 5V out
        if way and way["out"] and NEXT.match(name, way.end()):
            way = None
        end, out = (way or kind).end(), bool(told["out"] or of or way and way["out"])
        into = told["into"] or way and way["into"] and (not re.match(r" ?\d", name[end:]) or GIVEN.search(name))             # 5V input 12V: nobody knows which one of them that is about
        one = {"is": volts, "ac": bool(told["ac"] or kind["ac"] or (isAC or of == "AC") and not (told["dc"] or kind["dc"])), "dc": bool(told["dc"] or kind["dc"] or of == "DC"), "out": out, "into": bool(into or not isAC and ADAPTS.match(name, kind.end())), "most": volts, "end": kind.end(), "shares": bool(told["into"] or told["out"] or told["ac"]), "said": bool(told["out"] or of or told["into"] and told["into"].lower() != "from")}
        one["in"] = bool(into) or one["ac"] and not (out or inverts)
        one["withstands"] = volts >= 500 and (ISOLATION_OF.search(before) or ISOLATION.match(name, kind.end()))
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
        # input 4.5V to 40V, output 1.25V to 37V: each word is about both. But 5V to 12V output can be what goes in and what comes out
        isRange = up and (last["said"] and not out or ONLY_DOWN.match(name) or any(one["into"] and one["is"] != last["is"] for one in some[:first]))
        if link == "into" or link == "to" and (not up or told["out"] or CONVERTS.search(name) and not isRange) or link == "up" and not up and CONVERTS.search(name):
            for other in some[first:]:              # 12V to 5V: so that goes in
                other["in"] = True
            one.update({"in": bool(into), "out": not into, "shares": True})
            first = len(some)
        elif link in ("to", "up") and up:           # 0-30V, and also 5V to 12V: nobody knows whether that is made of it
            last.update({"is": (last["is"], volts), "most": volts, "end": one["end"], **{key: last[key] or one[key] for key in ("in", "into", "out", "ac", "dc")}})
            last["in"] = last["in"] and not last["out"]
            continue
        elif link == "list":                        # what is said about one of them is so for all: 110V/220V AC, input 12V or 24V
            one.update({"in": last["in"], **{key: one[key] or last[key] for key in ("into", "out", "ac", "shares")}} if last["shares"] and not (out or into and last["out"]) else {})
            for other in some[first:]:
                if one["in"]:
                    other.update({} if other["out"] or one["ac"] and other["dc"] else {"in": True, "into": one["into"], "ac": one["ac"]})
                elif one["ac"] and not other["dc"] and (other["most"] > MOST_VOLTS) == (volts > MOST_VOLTS):             # 12V/24V AC output. But the 12 of 12V/230V AC output can be DC
                    other.update({"ac": True, "out": True})
        else:
            first = len(some)
        either = re.search(r"(?:(?<!\w)or|或) ?$", before, ANY) is not None
        one.update({"list": first, "or": either, "row": some[-1]["row"] if some and (either or link == "list" or re.fullmatch(r" ?[,;|+、] ?", name[some[-1]["end"]:m.start()])) else len(some)})
        some.append(one)
    rest = [one for one in some if one["out"] or not one["withstands"]]
    isSaid = any(one["in"] for one in rest) and any(one["out"] for one in rest)             # a 1000V isolated supply can give 1000 V, unless its name says what goes in and what comes out
    some = [one for one in some if one in rest or not (isSaid or one["withstands"]["sure"] and any(not other["in"] for other in rest))]
    from_a_wall = lambda these: all(map(is_mains, these)) and len({volts for one in these for volts in ends(one)}) > 1          # 100-240V, 115/230V
    for one in some:                                # in 12V, 110V, 220V and in 12V or 100-240V they are a choice, but not in 12V supply, 110V or 220V
        beside, row = ([other for other in some if other[key] == one[key]] for key in ("list", "row"))
        isWall = from_a_wall(row) or from_a_wall(beside) and not any(other["or"] for other in beside)
        if isWall or is_mains(one) and len(row) == 1 and not all(map(is_mains, some)) and not CONVERTS.search(name):            # 12V supply 230V
            one.update({"in": True, "ac": one["ac"] or isWall})
    if isSupply and all(one["in"] for one in some):
        for one in some:
            one["in"] = one["into"] or not one["ac"] or one["most"] > MOST_VOLTS
    return some


def volts_in(name, isSupply=False):
    """-> (the volts that a part of this name gives, those that go into it, and which of both no plan can have): ([12], [], []) for a 12V adapter, ([12, 72], [], ["72 V"]) for 12V or 72V, ([(0, 30)], [], []) for 0-30V, ([5], [12], []) for 12V to 5V, and ([12], ["230 V AC"], ["230 V AC"]) for AC 230V to DC 12V.
    The words only decide between the first two. A text stands for what no plan can have, such as 2 x 12 V. isSupply: as for read_volts()"""
    some = read_volts(name, isSupply)
    shown = lambda these: [volts_said(one["is"]) + " AC" if one["ac"] else one["is"] for one in these if one["is"] != 0]
    gives, takes = (shown(one for one in some if one["in"] == goes_in) for goes_in in (False, True))
    never = distinct(shown(one for one in some if one["ac"] or one["most"] > MOST_VOLTS))
    return distinct([-volts for volts in gives] if all(isinstance(volts, (int, float)) and volts < 0 for volts in gives) else gives), distinct(takes), list(map(volts_said, never))


def cells_in(text):
    """The cells of a battery that is called so, a Cell for each kind: 4 of 1.5 V for 4xAA, 2 and 3 of 3.7 V for 2S or 3S LiPo, and both 4 of 1.5 V and some of 3.7 V for LiPo or 4xAA"""
    text = spread(text, r"(?:S(?:\d+P)?|[ -]?cells?|x? ?a{2,4})(?!\w)")
    made, sized = ([Cell(volts, int(m[1] or m[2] or 0), size, most) for volts, words, size, most in kinds for m in re.finditer(COUNTED % (maybe, words), text, ANY)] for kinds, maybe in ((MADE_OF, ""), (SIZED, "?")))
    found = [next((cell._replace(volts=one.volts, most=None) for one in made if near(one.volts, cell.volts) or (one.volts, cell.volts) == (1.2, 1.5)), cell) for cell in sized]             # an AA made of NiMH has 1.2 V, and gives more
    for cell in made:
        same = next((i for i, one in enumerate(found) if near(one.volts, cell.volts)), None)
        if same is None:
            found.append(cell)
        elif cell.count and not found[same].count:          # 2x LiPo 18650
            found[same] = cell._replace(size=found[same].size, most=found[same].most)
    if not any(cell.count for cell in found):
        found = [(found or [Cell(3.7, 0, None, None)])[0]._replace(count=int(count)) for count in IN_A_ROW.findall(text)] or found
    return [cell for cell in found if sized or cell[:2] != (1.2, 0)]            # nobody knows how many are in a NiMH


def battery_volts(text):
    """How many volts a battery has that is called so, as volts_in() says it: [9] for 9V, [3] for CR2032, [6] for 4xAA or AA x 4, [11.1] for 3S LiPo, [12] for 12. [] if nothing says it: 1000mAh only says how long it lasts. And 18650 is how large it is"""
    text = plainly(text)
    if re.fullmatch(r"\d{1,3}(?:[.,]\d+)?", text):
        return [plain(float(decimal(text)))]
    said, cells = volts_in(text)[0], cells_in(text)
    said = [one for one in said if not any(cell.count and meets(one, cell.volts) for cell in cells)]              # 3S 18650 3.7V: that is what each of them has
    wholes, single = [plain(round(cell.volts * cell.count, 2)) for cell in cells if cell.count], [cell.volts for cell in cells if not cell.count]
    if not OTHERWISE.search(text):                  # an AA holder, 4xAA: these are the same ones
        single = [volts for volts in single if volts not in [cell.volts for cell in cells if cell.count]]
    if wholes:                                      # 4xAA with 4.8 V are NiMH
        closest = lambda whole: next((one for one in said if not isinstance(one, (str, tuple)) and meets(one, whole, 0.25)), whole)
        return distinct([*map(closest, wholes), *(one for one in said if not any(meets(one, whole, 0.25) for whole in wholes)), *single])
    if single and all(meets(one, volts) for one in said for volts in single):
        return distinct(single)                     # a LiPo with 4.2 V is a full one of 3.7
    ways = re.split(r" or | ?或 ?", spread(text, VOLT), flags=ANY) if single else ()
    return distinct([volts for way in ways for volts in battery_volts(way)] if len(ways) > 1 else said)               # 9V or AA


def zener_volts(name):
    """How many volts a zener diode with such a number holds, or None if there is none in this name"""
    m = ZENER.search(name)
    volts = m and (ZENERS[int(m[1]) - 28] if m[1] else float("%s.%s" % ((m[2] or m[4]), m[3] or m[5] or 0)))
    return plain(volts) if volts and 1 <= volts <= MOST_VOLTS else None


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
    return [size for size in said if not ORDER.fullmatch(size) or any(map(spans, others.get(size, "").split()))] or said             # what a BC547 (NPN EBC) says about its legs is for against(). But an IRF520 is a type of its own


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
            some, takes, _ = volts_in(name, kind == "supply")
            just = [] if some or takes else JUST.findall(name)
            if kind == "battery":
                some = battery_volts(name) or ["that it is a %s" % found[0] for found in CELLS.finditer(name) if key in row][:1]
                some, hints, isSure = some or takes, [] if some else just, bool(some)
            elif kind == "zener" and (number := zener_volts(name)):
                some = distinct([number, *some])
            elif kind == "bare-relay":
                some = [one for one in some if all(volts in COILS for volts in (one if isinstance(one, tuple) else (one,)))]
            elif kind == "supply":                  # Buck from 12V only says what goes in, and Buck 12V nothing at all. But Buck with 12V output does
                out = [one for one in read_volts(name, True) if one["out"]]
                some, isSure = some or takes, bool(some) and bool(takes or not CONVERTS.search(name) or not LIMIT.search(name) and {one["is"] for one in out}.issuperset(some))
                number = not some and number_in(name)
                hints = (["that it is a %s" % number] if number else just) + ["that it is adjustable"] * bool(ADJUSTABLE.search(name))
                if INVERTER.search(name) and not any(one["dc"] for one in out):
                    some = [one for one in some if isinstance(one, str) or max(one if isinstance(one, tuple) else [one]) > MOST_VOLTS]            # the 12 V go in, so they can't be what the plan has
                    hints.append("that it is an inverter, and most of those give AC")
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
    """The volts of a supply or a battery that is called so: [12], [5, 9, 12] for one with a switch, [(0, 30)] for an adjustable one, and ["9 V AC"] for one that no plan can use. [] if its name doesn't say them, or only those of the socket in the wall. Cells made of NiMH have 1.2 V and go where others of 1.5 V go, so that is (1.2, 1.5).
    What can also give AC or more than 60 V only counts for the volts that its name calls DC"""
    name = plainly(name)
    head, isBattery = facts.head(name), CALLED_BATTERY.match(name) or CELLS.search(name)
    some, _, isSure = (battery_volts(head), [], True) if isBattery else heard({"type": "supply", "name": name}).get("volts", ([], [], False))
    some = [one for one in some if isSure and not isinstance(one, str)]
    out, isInverter = [one for one in read_volts(head, True) if not one["in"]], INVERTER.search(head)
    told = [one for one in out if one["out"]] or out            # with 3.3V output, the 1000 V of its isolation are none that it gives
    risky = [one for one in told if one["ac"] or one["most"] > MOST_VOLTS]
    if risky or isInverter or AC_SUPPLY.search(head):
        sure = [one["is"] for one in out if one["dc"] and one["most"] <= MOST_VOLTS and (one["out"] or not isInverter)]            # DC 12V is what goes into an inverter
        some = [one for one in some if one in sure]
        if not some:
            return ["AC"] if isInverter or not risky else [volts_said(one["is"]) + " AC" * one["ac"] for one in risky]
    if isBattery and any(cell.volts == 1.2 for cell in cells_in(name)):
        return [one if isinstance(one, tuple) else (one, plain(round(one * 1.25, 2))) for one in some]
    return [(0, one) if not isBattery and ADJUSTABLE.search(name) and not isinstance(one, tuple) else one for one in some]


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


def battery_size(text, volts):
    """The size of a battery that is called so and has so many volts. Any other one is a pack. Of AA or 18650 it is the one that makes these volts"""
    missing = lambda cell: abs(volts / cell.volts - (cell.count or round(volts / cell.volts)))
    cell = min((cell for cell in cells_in(text) if cell.size), key=missing, default=Cell(0, 0, None, None))
    if cell.size == "AA":
        return {1: "AA", 2: "2xAA", 3: "3xAA", 4: "4xAA"}.get(cell.count or round(volts / cell.volts), "pack")
    if cell.size == "18650":
        return "18650" if volts < 5 else "2x18650" if volts < 9 else "pack"
    if volts < 10 and (cell.size == "9V" or re.search(r"(?<!\d)9 ?v", text, ANY)):          # also a 9V LiPo: that one is a block, too
        return "9V"
    return "LiPo" if cell.size == "LiPo" or 3.6 < volts < 3.9 else "pack"


def as_battery(row):
    """A battery with the size and the volts that its name says. And a power supply that is called a battery, as the battery that it is: plans had no other way to say it before there was a type for that. Any other part stays as it is."""
    isSupply, said = row["type"] == "supply", "%s %s" % (row.get("id", ""), row.get("name", ""))
    if not (CALLED_BATTERY.match(said) or "volts" not in row and CELLS.search(said) if isSupply else row["type"] == "battery" and "name" in row and "size" not in row):
        return row
    row, name = {**row, "type": "battery"}, facts.head(row.get("name") or row.get("id", ""))
    if "volts" in row:
        if isSupply or CELLS.search(name) or cells_in(name) or number_in(name):
            return {**row, "size": battery_size(said if isSupply else name, row["volts"])}
        # An older file leaves the size LiPo out, so that is one unless its name says another kind, such as a pack, or no LiPo has such volts: 6 are four AA, and 9 a block
        known = () if sizes_in(row) else TYPES["battery"]["settings"]["volts"]["default"].items()
        size = next((size for size, volts in known if volts == row["volts"] and "18650" not in size), None)
        return {**row, "size": size} if size else row
    some = battery_volts(name)
    if isSupply and (all(meets(one, 5) for one in some) if some else not CELLS.search(name) and not volts_in(row.get("name", ""))[0]):
        some = [5]                                  # as any other supply
    if len(some) != 1 or misfits(some[0], PART["volts"], SCHEMA):               # filled() says so
        return row
    return {**row, "size": battery_size(name, some[0]), "volts": some[0]}


def amps_in(text):
    """[how many A each number with such a unit says, ...]: [0.5, 10] for 500mA or 10A. But not 123 of a CR123A"""
    return [amount(m[1]) for m in AMPS.finditer(spread(text, AMP)) if not m.string[:m.start()][-1:].isalpha()]


def most_from(row, volts):
    """(how many mA this supply or battery can give, why if nobody has written it): (2000, "") for one called 5V 2A or with the id psu_5v_2a, (5000, "") for 12V 60W, and (250, "a 9V block does") for one of these. The most if it says several, as a charger does. (None, "") if nobody knows"""
    texts, size = [facts.head(plainly(text)) for text in (row.get("name", ""), words_of(row))], row.get("size", "")
    for text in texts:                              # what the name says comes first
        amps, watts = amps_in(text), watts_in(text)
        if amps or watts and volts:
            return 1e3 * max(amps) if amps else 1e3 * watts / volts, ""
    text = " ".join(texts)
    isStrong = any(re.search(words, text, ANY) for _, words, *_ in MADE_OF)              # also a 9V block made of LiPo
    cells = cells_in("%s %s" % (text, "PP3" if size == "9V" else size)) if row["type"] == "battery" and not isStrong else ()
    return next((cell.most for cell in cells if cell.most), (None, ""))


def watts_in(name):
    """How many watts a part of this name takes, such as 5W, 1/4 W or 250mW, or None"""
    m = re.search(r"(?<![\w.,/])(\d+)(?:/([1-9]\d*)|[.,](\d+))? ?(m?)W(?:atts?)?(?!\w)", name, re.I | re.A)
    return m and float("%s.%s" % (m[1], m[3] or 0)) / float(m[2] or 1) / (1000 if m[4] else 1) or None


# V for which capacitors are sold, by the datasheets of Nichicon, KEMET and WIMA. With 2.7 and 5.5 a supercapacitor, by those of Kyocera AVX
RATED = (2.5, 2.7, 4, 5.5, 6.3, 10, 16, 20, 25, 35, 50, 63, 100, 160, 200, 250, 315, 350, 400, 450, 630, 1000)


def withstands(*texts):
    """For how many volts a capacitor is that is called so, or None: 16 for 470uF 16V. None is sold for 5 or 12 V, so these only say where it belongs, as in c_12v. And of two different ones nobody knows which is meant"""
    said = {volts for text in texts for volts in volts_in(plainly(text))[0] if volts in RATED}
    return said.pop() if len(said) == 1 else None
