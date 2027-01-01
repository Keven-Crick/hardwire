"""Schematics on their way to a breadboard: what Hardwire reads in a file of KiCad, LTspice or SPICE, what it makes of that, and what it refuses.

    python3 tests/test_schematic.py

The schematics are drawn here, in the format that these programs document. It needs Node.js for our own KiCad export.

Copyright (c) 2026 Keven Crick. SPDX-License-Identifier: MIT"""
from __future__ import annotations

import base64
import contextlib
import io
import json
import pathlib
import re
import subprocess
import sys
import tempfile
import unittest

ROOT = pathlib.Path(__file__).resolve().parent.parent
sys.path[:0] = [str(ROOT), str(ROOT / "tests")]

import test_core                        # noqa: E402
from hardwire import schematic, skills, wiring          # noqa: E402
from hardwire.contract import Refused   # noqa: E402
from hardwire.server import App         # noqa: E402

# name: [(number, name, type, x, y)] of its pins, with y up as in KiCad's libraries
SYMBOLS = {
    "Device:R": [(1, "~", "passive", 0, 3.81), (2, "~", "passive", 0, -3.81)],
    "Device:C": [(1, "~", "passive", 0, 3.81), (2, "~", "passive", 0, -3.81)],
    "Device:C_Polarized": [(1, "~", "passive", 0, 3.81), (2, "~", "passive", 0, -3.81)],
    "Device:LED": [(1, "K", "passive", -3.81, 0), (2, "A", "passive", 3.81, 0)],
    "Device:Fuse": [(1, "~", "passive", 0, 3.81), (2, "~", "passive", 0, -3.81)],
    "Timer:NE555P": [(1, "GND", "power_in", 0, -10.16), (2, "TR", "input", -12.7, 5.08), (3, "Q", "output", 12.7, 5.08), (4, "R", "input", -12.7, -5.08),
                     (5, "CV", "input", -12.7, 0), (6, "THR", "input", 12.7, -5.08), (7, "DIS", "input", 12.7, 0), (8, "VCC", "power_in", 0, 10.16)],
    "MCU_Module:Seeed_XIAO_ESP32C3": [(1, "D0", "bidirectional", -7.62, 2.54), (2, "GND", "power_in", 0, -5.08), (3, "3V3", "power_out", 0, 5.08)],
    "Sensor:XY7": [(1, "VDD", "power_in", -5.08, 2.54), (2, "OUT", "output", 5.08, 2.54), (3, "GND", "power_in", -5.08, -2.54), (4, "NC", "no_connect", 5.08, -2.54)],
    "Logic:HIDDEN": [(1, "A", "input", -5.08, 0), (2, "Y", "output", 5.08, 0), (7, "GND", "power_in hidden", 0, -5.08), (14, "VCC", "power_in hidden", 0, 5.08)],
    "power:VCC": [(1, "VCC", "power_in", 0, 0)],
    "power:GND": [(1, "GND", "power_in", 0, 0)],
}


class Drawing:
    """A sheet of KiCad"""

    def __init__(self, id="1"):
        self.id, self.items, self.used, self.count = id, [], {}, 0

    def part(self, lib, ref, value, x, y, turn=0, mirror="", more="", print_="", has_symbol=True):
        self.used[lib] = has_symbol
        self.items.append('(symbol (lib_id "%s") (at %s %s %d) %s (unit 1) (dnp no) (uuid "s%d") (property "Reference" "%s" (at 0 0 0)) (property "Value" "%s" (at 0 0 0)) (property "Footprint" "%s" (at 0 0 0)) %s '
                          '(instances (project "t" (path "/%s" (reference "%s") (unit 1)))))' % (lib, x, y, turn, mirror and "(mirror %s)" % mirror, len(self.items), ref, value, print_, more, self.id, ref))

    def power(self, name, *places):
        for x, y in places:
            self.count += 1
            self.part("power:GND" if name == "GND" else "power:VCC", "#PWR%d" % self.count, name, x, y)

    def wire(self, *points):
        self.items += ['(wire (pts (xy %s %s) (xy %s %s)))' % (*a, *b) for a, b in zip(points, points[1:])]

    def label(self, text, *places, kind="label"):
        self.items += ['(%s "%s" (at %s %s 0))' % (kind, text, x, y) for x, y in places]

    def dot(self, x, y):
        self.items.append("(junction (at %s %s))" % (x, y))

    def text(self):
        libs = []
        for lib in (lib for lib, there in self.used.items() if there):
            name = lib.partition(":")[2]
            pins = " ".join('(pin %s line (at %s %s 0) (length 2.54) %s (name "%s") (number "%s"))' % (kind.split()[0], x, y, "(hide yes)" * ("hidden" in kind), pin, number) for number, pin, kind, x, y in SYMBOLS[lib])
            libs.append('(symbol "%s" %s (property "Value" "%s" (at 0 0 0)) (symbol "%s_1_1" %s))' % (lib, "(power)" * lib.startswith("power:"), name, name, pins))
        return '(kicad_sch (version 20231120) (generator "eeschema") (uuid "%s") (paper "A4") (title_block (title "NE555 blinker")) (lib_symbols %s)\n%s\n(sheet_instances (path "/" (page "1"))))' % (
            self.id, " ".join(libs), "\n".join(self.items))


def blinker(turn=270, resistor=True):
    """turn: of the LED. 90 is the wrong way round"""
    s = Drawing()
    s.part("Timer:NE555P", "U1", "NE555P", 101.6, 101.6, print_="Package_DIP:DIP-8_W7.62mm")
    s.power("+5V", (101.6, 91.44), (152.4, 76.2), (88.9, 106.68))
    s.power("GND", (101.6, 111.76), (152.4, 124.46), (78.74, 109.22), (127, 81.28))
    s.part("Device:R", "R1", "1k", 152.4, 80.01)
    s.wire((152.4, 83.82), (152.4, 101.6), (114.3, 101.6))
    s.part("Device:R", "R2", "47k", 152.4, 105.41)
    s.wire((152.4, 109.22), (152.4, 116.84), (127, 116.84), (127, 106.68), (114.3, 106.68))
    s.label("TIMING", (127, 111.76), (88.9, 96.52))             # the first one in the middle of a wire
    s.part("Device:C_Polarized", "C1", "10uF", 152.4, 120.65)
    s.part("Device:C", "C2", "10nF", 78.74, 105.41)
    s.wire((88.9, 101.6), (78.74, 101.6))
    if resistor:
        s.part("Device:R", "R3", "330", 127, 92.71)
        s.wire((114.3, 96.52), (127, 96.52))
    else:
        s.wire((114.3, 96.52), (127, 96.52), (127, 88.9))
    s.part("Device:LED", "D1", "Red", 127, 85.09, turn)
    return s


ASC = """Version 4
SHEET 1 1200 900
FLAG 288 104 0
FLAG 512 104 VCC
FLAG 288 296 VCC
FLAG 512 168 DIS
FLAG 512 232 TC
FLAG 288 168 TC
FLAG 616 16 VCC
FLAG 616 96 DIS
WIRE 616 116 616 96
FLAG 616 196 TC
WIRE 716 196 616 196
FLAG 716 260 0
WIRE 552 296 512 296
WIRE 552 320 552 296
FLAG 552 384 0
WIRE 200 232 288 232
WIRE 200 264 200 232
WIRE 200 400 200 344
FLAG 200 464 0
FLAG 0 16 VCC
FLAG 0 96 0
SYMBOL Misc\\\\NE555 400 200 R0
SYMATTR InstName U1
SYMBOL res 600 0 R0
SYMATTR InstName R1
SYMATTR Value 1k
SYMBOL res 600 100 R0
SYMATTR InstName R2
SYMATTR Value {timing}
SYMBOL polcap 700 196 R0
SYMATTR InstName C1
SYMATTR Value 10\u00b5
SYMBOL cap 536 320 R0
SYMATTR InstName C2
SYMATTR Value 10n
SYMBOL res 184 248 R0
SYMATTR InstName R3
SYMATTR Value 330
SYMBOL LED 184 400 R0
SYMATTR InstName D1
SYMATTR Value Red
SYMBOL voltage 0 0 R0
SYMATTR InstName V1
SYMATTR Value 5
TEXT 0 500 Left 2 !.tran 5\\n.param timing=47k
"""

CIR = """* NE555 blinker
V1 VCC 0 5
XU1 0 TC OUT VCC CV TC
+ DIS VCC NE555
R1 VCC DIS 1k
R2 DIS TC 47k
C1 TC 0 10uF electrolytic
C2 CV 0 10nF
R3 OUT A 330
D1 A 0 LED red
.end
"""


def made(text, name="blinker.kicad_sch", **others):
    files = {name: text, **{k.replace("_", ".", 1): v for k, v in others.items()}}
    return schematic.plan(name, files.get)


def nets(plan):
    """What a plan joins, worked out by the checks of Hardwire: {the parts on each net, with the pin of those where it matters}"""
    c = wiring.Circuit(wiring.complete(plan)[0])
    some = [sorted(id + ("." + pin if c.parts[id].row["type"] not in ("resistor", "capacitor-ceramic") else "") for id, pin in net if c.parts[id].kind not in ("breadboard", "power")) for net in c.net.values()]
    return sorted(net for net in some if net[1:])


BLINKER = [["C1.+", "R2", "U1.THRES", "U1.TRIG"], ["C1.-", "C2", "D1.C", "U1.GND"], ["C2", "U1.CONT"], ["D1.A", "R3"], ["R1", "R2", "U1.DISCH"], ["R1", "U1.RESET", "U1.VCC"], ["R3", "U1.OUT"]]


class Schematic(unittest.TestCase):
    def test_blinker(self):
        """The same circuit from all three programs stands on the breadboard, chip over the gap, each leg and each wire in a hole of its own"""
        for name, text in (("blinker.kicad_sch", blinker().text()), ("blinker.asc", ASC), ("blinker.cir", CIR)):
            with self.subTest(name):
                r = made(text, name)
                self.assertEqual((r["problems"], r["review_items"]), ([], []))
                self.assertEqual(r["equivalence"], {"ok": True, "missing_connections": [], "unintended_joins": [], "shorts": [], "pin_mismatches": []})
                self.assertEqual(nets(r["wiring"]), BLINKER)
                plan, _ = wiring.complete(r["wiring"])
                parts = {row["id"]: wiring.Part(row, i) for i, row in enumerate(plan["parts"])}
                self.assertEqual({id: parts[id].row.get("value") for id in ("R1", "R2", "R3", "C1", "C2")}, {"R1": "1k", "R2": "47k", "R3": "330", "C1": "10uF", "C2": "10nF"})
                self.assertEqual((parts["U1"].row["type"], parts["C1"].row["type"], parts["D1"].row["color"]), ("ne555", "capacitor", "red"))
                chip = parts["U1"].holes(parts["bb"])
                self.assertEqual({pin: hole[-1] for pin, hole in chip.items()}, {**dict.fromkeys(("GND", "TRIG", "OUT", "RESET"), "e"), **dict.fromkeys(("VCC", "DISCH", "THRES", "CONT"), "f")})
                legs = [hole for part in parts.values() if "on" in part.row for hole in part.holes(parts["bb"]).values()]
                ends = [end.partition(":")[2] for wire in plan["wires"] for end in (wire["from"], wire["to"]) if re.match(r"bb:\d", end)]
                self.assertEqual(len({*legs, *ends}), len(legs + ends))
                self.assertTrue(all(re.fullmatch(r"\d+[tb]\.[a-j]", end) for end in ends), ends)
                self.assertIn("V1" if "V1" in parts else "PSU", plan["wires"][-1]["from"] + plan["wires"][-1]["to"])           # power comes last
                self.assertEqual(made(text, name), r)                                # the same file, the same plan
        self.assertLess(len(r["wiring"]["wires"]), 13)

    def test_kicad_joins(self):
        """What touches what, as kicad-cli 10.0.9 answers for these sheets"""
        def joined(build, **below):
            s = Drawing()
            for i in range(4):
                s.part("Device:R", "R%d" % (i + 1), "1k", 50.8 + 25.4 * i, 54.61)            # upper ends at y 50.8
            build(s)
            drawn = schematic.kicad("a", {"a": s.text(), **below}.get)
            groups = {}
            for part in drawn["parts"]:
                for pin in part["pins"]:
                    groups.setdefault(pin["net"], []).append(part["ref"] + "." + pin["number"])
            return sorted(g for g in groups.values() if g[1:]), drawn["loose"] or drawn["dangling"]
        bridge = lambda s: s.wire((50.8, 50.8), (50.8, 38.1), (101.6, 38.1), (101.6, 50.8))
        for name, build, wanted, odd in (
            ("a line that ends at another one without a dot", lambda s: (bridge(s), s.wire((76.2, 50.8), (76.2, 38.1))), [["R1.1", "R3.1"]], 1),
            ("with a dot", lambda s: (bridge(s), s.wire((76.2, 50.8), (76.2, 38.1)), s.dot(76.2, 38.1)), [["R1.1", "R2.1", "R3.1"]], 0),
            ("two lines that cross", lambda s: (bridge(s), s.wire((76.2, 50.8), (76.2, 30.48), (127, 30.48), (127, 50.8))), [["R1.1", "R3.1"], ["R2.1", "R4.1"]], 0),
            ("a pin in the middle of a line", lambda s: s.wire((50.8, 50.8), (101.6, 50.8)), [["R1.1", "R3.1"]], [("R2", "1")]),
            ("a name in the middle of a line", lambda s: (bridge(s), s.label("x", (76.2, 38.1), (127, 50.8))), [["R1.1", "R3.1", "R4.1"]], 0),
            ("power by its name", lambda s: (s.power("+5V", (50.8, 50.8), (76.2, 50.8)), s.label("+5V", (101.6, 50.8)), s.power("VCC", (127, 50.8))), [["R1.1", "R2.1", "R3.1"]], 0),
            ("hidden pins for power", lambda s: (s.part("Logic:HIDDEN", "U1", "X", 50.8, 101.6), s.power("VCC", (50.8, 50.8)), s.power("GND", (76.2, 50.8))), [["R1.1", "U1.14"], ["R2.1", "U1.7"]], 0),
        ):
            with self.subTest(name):
                self.assertEqual(joined(build), (wanted, odd))
        where = [schematic.turned(25400, 50800, turn, mirror) for mirror in ("", "x", "y") for turn in (0, 90, 180, 270)]
        self.assertEqual([(x // 12700, y // 12700) for x, y in where], [(2, -4), (-4, -2), (-2, 4), (4, 2), (2, 4), (-4, 2), (-2, -4), (4, -2), (-2, -4), (4, -2), (2, 4), (-4, 2)])

        below = Drawing("2")
        below.part("Device:R", "R9", "1k", 50.8, 54.61)
        below.label("IN", (50.8, 50.8), kind="hierarchical_label")
        below.label("x", (50.8, 58.42))             # another net than x above
        box = lambda s: (s.items.append('(sheet (at 101.6 88.9) (size 25.4 25.4) (uuid "b") (property "Sheetname" "b" (at 0 0 0)) (property "Sheetfile" "b" (at 0 0 0)) (pin "IN" input (at 101.6 101.6 180)))'),
                         s.wire((50.8, 50.8), (45.72, 50.8), (45.72, 101.6), (101.6, 101.6)), s.label("x", (76.2, 50.8)))
        self.assertEqual(joined(box, b=below.text()), ([["R1.1", "R9.1"]], 0))

    def test_own_export(self):
        """What Hardwire saves for KiCad comes back as it was: each part with its settings, and nothing new is wrong with it"""
        custom = {"schema": "hardwire-wiring/1", "parts": [
            {"id": "mcu", "type": "esp32-c3-supermini"}, {"id": "bb", "type": "breadboard"}, {"id": "q", "type": "transistor", "size": "PNP EBC", "name": "2N5401", "on": "bb"},
            {"id": "gas", "type": "module", "name": "MQ-2 \"gas\"", "pins": ["VCC power", "GND ground", "DO out", "AO analog", "NC none", "NC none"], "takes": [4.5, 5.5], "ma": 150, "mm": [32, 20, 22]},
            {"id": "io", "type": "chip", "name": "PCF8574", "pins": ["A0 in", "P0 io", "P1 io", "GND ground", "P2 io", "SCL i2c-scl", "SDA i2c-sda", "VCC power"], "address": "0x20", "on": "bb"},
            {"id": "r", "type": "resistor", "value": "1k", "on": "bb"}, {"id": "z", "type": "zener", "volts": 3.3, "on": "bb"}, {"id": "d", "type": "diode", "name": "1N4448", "on": "bb"}],
            "wires": [{"from": a, "to": b} for a, b in (("mcu:5V", "gas:VCC"), ("bb:tn", "gas:GND"), ("mcu:3V3", "bb:tp"), ("bb:tp", "io:VCC"), ("bb:tn", "io:GND"), ("bb:tn", "io:A0"), ("mcu:GND", "bb:tn"), ("mcu:GPIO6", "io:SDA"),
                                                        ("mcu:GPIO7", "io:SCL"), ("r:1", "gas:AO"), ("mcu:GPIO2", "r:2"), ("z:K", "r:2"), ("bb:tn", "z:A"), ("gas:DO", "d:A"), ("mcu:GPIO3", "d:K"), ("q:E", "bb:tp"), ("q:B", "io:P0"))]}
        for name, raw in (("egg-watch", json.loads((ROOT / "examples/what-i-own/egg-watch/wiring.json").read_bytes())), ("custom", custom)):
            with self.subTest(name):
                plan, found = wiring.complete(raw)
                self.assertEqual(found, [])
                script = "import { exportKiCad } from './hardwire/static/kicad.js'; let t = ''; process.stdin.on('data', (d) => (t += d)).on('end', () => process.stdout.write(exportKiCad(JSON.parse(t)).schematic));"
                text = subprocess.run(["node", "--input-type=module", "-e", script], input=json.dumps(plan), text=True, encoding="utf-8", capture_output=True, check=True, cwd=ROOT).stdout
                r = made(text)
                back, _ = wiring.complete(r["wiring"])
                plain = lambda some: {p["id"]: {k: v for k, v in p.items() if k not in ("on", "turn", "at")} for p in some["parts"] if "columns" not in wiring.TYPES[p["type"]]}
                self.assertEqual(plain(back), plain(plan))
                self.assertEqual(nets(r["wiring"]), nets(raw))
                self.assertEqual(sorted(p["message"] for p in r["problems"]), sorted(p["message"] for p in wiring.check(plan)))
                self.assertEqual((r["equivalence"]["ok"], r["review_items"]), (True, []))

    def test_broken_circuits(self):
        """A mistake in the drawing is still there on the breadboard, and Hardwire says so"""
        said = lambda s: [(p["level"], p["message"]) for p in made(s.text())["problems"]]
        self.assertEqual(said(blinker(turn=90)), [("error", "D1 is the wrong way round: its A goes to plus")])
        self.assertIn("D1 has no resistor", said(blinker(resistor=False))[0][1])
        s = Drawing()
        s.part("MCU_Module:Seeed_XIAO_ESP32C3", "U1", "XIAO ESP32C3", 101.6, 101.6)
        s.power("GND", (101.6, 106.68))
        s.part("Device:R", "R1", "1k", 93.98, 95.25)
        s.power("+5V", (93.98, 91.44))
        level, message = said(s)[0]
        self.assertEqual(level, "error")
        self.assertRegex(message, r"^5 V reaches D0 of U1, which can take 3\.6 V")
        s = blinker()
        s.power("GND", (152.4, 76.2))               # where +5V is
        r = made(s.text())
        self.assertFalse(r["equivalence"]["ok"])
        self.assertIn("short circuit", r["equivalence"]["shorts"][0])

    def test_review(self):
        """Nothing is made up in silence: what the file doesn't say is named"""
        s = blinker()
        s.part("Sensor:XY7", "U2", "XY7000", 200, 101.6, print_="Package_TO_SOT_SMD:SOT-23-5", more='(property "Part" "42" (at 0 0 0))')
        s.part("Nowhere:GONE", "U3", "GONE", 250, 101.6, has_symbol=False)
        s.part("Device:R", "R4", "RSET", 205.08, 95.25)
        s.part("Device:C", "C3", "100uF", 230, 95.25)
        s.part("Device:Fuse", "F1", "500mA", 205.08, 87.63)
        s.part("Device:R", "R5", "DNP", 240, 95.25)
        s.power("VIN", (194.92, 99.06), (205.08, 83.82), (230, 91.44))
        s.power("GND", (194.92, 104.14), (230, 99.06))
        s.label("D[0..7]", (260, 50), kind="global_label")
        r = made(s.text())
        self.assertEqual(r["equivalence"]["ok"], True)
        items = {item.get("part", "") + " " + item["message"] for item in r["review_items"]}
        for wanted in ("U2 .*SOT-23-5, which doesn't go into a breadboard", "U3 .*left out.*Nowhere:GONE", "R4 Its value can't be read: RSET", "C3 Its symbol has no plus", "F1 .*plain wire", r" VIN has no source", r" .*bus.*D\[0\.\.7\]"):
            self.assertTrue(any(re.match(wanted, item) for item in items), (wanted, items))
        self.assertEqual(len(items), 7, items)
        self.assertRegex(r["summary"], r"Not on it: F1, R5 and U3\.|Not on it: R5, F1 and U3\.")

        r = made("R1 VCC N1 1M\nQ1 N1 B 0 BC547B\nD1 VCC N2 1N4148\nR2 N2 0 1k\nXU1 O1:A I-:A I+:B GND:0 P5:N5 P6:N6 O2:N7 VCC:VCC LM358\nV1 VCC 0 9\n", "x.net")
        self.assertEqual([item["part"] for item in r["review_items"]], ["R1", "U1"])
        parts = {p["id"]: p for p in r["wiring"]["parts"]}
        self.assertTrue(r["equivalence"]["ok"])                                          # a 1N4148 is shorter than other diodes
        self.assertEqual((parts["R1"]["value"], parts["Q1"]["size"], parts["U1"]["type"], parts["V1"]["volts"]), ("1M", "BC547", "chip", 9))

    def test_tight(self):
        """Strips that are full, and nets that need more wires than a strip has holes"""
        dice = "* dice\nV1 VCC 0 9\n" + "".join("R%d VCC N%d 330\nD%d N%d C%d LED red\nD%d N%d C%d LED red\nQ%d C%d B%d 0 2N3904\nR2%d IN B%d 10k\n" % (i, i, i, i, i, i + 10, i, i, i, i, i, i, i) for i in range(1, 5)) + "XS1 IN VCC button\n"
        star = "* star\nXMCU GND:0 D0:S xiao-esp32-c3\n" + "".join("XP%d GND:0 OUT:S VCC:V potentiometer\n" % i for i in range(7))
        for text, parts in ((dice, 23), (star, 9)):
            r = made(text, "x.cir")
            self.assertEqual((r["equivalence"]["ok"], r["review_items"]), (True, []))
            self.assertEqual(len(r["wiring"]["parts"]), parts)
            self.assertFalse([p for p in r["problems"] if "room for" in p["message"] or "no open hole" in p["message"]])

    def test_skill(self):
        """The netlists in the skill are ones that an agent copies"""
        text = skills.open_skill("schematic-to-breadboard", "netlist")
        some = re.findall(r"```\n(.*?)```", text, re.S)
        self.assertEqual(len(some), 2)
        for example, parts in zip(some, (8, 5)):
            r = made(example, "circuit.cir")
            self.assertEqual((len([p for p in r["wiring"]["parts"] if p["type"] != "breadboard"]), r["equivalence"]["ok"], r["review_items"]), (parts, True, []))
            self.assertEqual([p for p in r["problems"] if p["level"] != "warning"], [])

    def test_refused(self):
        good, loop = blinker().text(), Drawing()
        loop.items.append('(sheet (at 0 0) (size 10 10) (uuid "b") (property "Sheetfile" "a.kicad_sch" (at 0 0 0)))')
        many = "* many\n" + "".join("R%d A%d 0 1k\n" % (i, i) for i in range(90))
        for name, text, why in (("a.cir", "* t\nXV1 +:VCC -:0 supply volts=notnum\n", "doesn't become a wiring plan"), ("a.kicad_sch", good[:3000], "isn't a whole"), ("a.kicad_sch", good.replace("(at 101.6 101.6 0)", "(at here)"), "isn't as the program writes it"), ("a.kicad_sch", "\x89PNG\r\n", "neither"),
                                ("a.kicad_sch", "EESchema Schematic File Version 4", "KiCad 5"), ("a.kicad_sch", "(kicad_sch (version 20231120))", "no parts"), ("a.kicad_sch", loop.text(), "itself inside"),
                                ("a.asc", "Version 4\nWIRE 1 2 x 4", "isn't one of LTspice"), ("a.cir", "* t\nR1 A 1k", "needs the nets"), ("a.cir", "* t\nXD GND:0 FOO:1 ssd1306", "has no pin FOO"), ("a.cir", many, "90 parts")):
            with self.subTest(why), self.assertRaisesRegex(Refused, why):
                made(text, name)


class Live(unittest.TestCase):
    """The two ways in, on a running copy of Hardwire"""

    def setUp(self):
        self.tmp = pathlib.Path(self.enterContext(tempfile.TemporaryDirectory())).resolve()
        self.project = self.tmp / "project"
        self.project.mkdir()
        self.enterContext(contextlib.redirect_stdout(io.StringIO()))
        self.app = App(self.tmp / "data")
        self.app.start()
        self.page = test_core.Page(self.app)
        self.addCleanup(lambda: (self.app.close(), self.page.read.close(), self.page.sock.close()))
        self.page.do("PUT", "/api/agents/local", {"base_url": "http://127.0.0.1:9", "api_key": test_core.KEY})
        self.session = self.page.do("POST", "/api/sessions", {"cwd": str(self.project), "agent": "local"})["id"]
        self.page.send("open", session=self.session, after_seq=0)

    def post(self, *files, **more):
        files = [{"name": name, "data": base64.b64encode(data).decode()} for name, data in files]
        status, _, data = self.page.ask("POST", "/api/wiring/import", {"session": self.session, "files": files, **more})
        return status, json.loads(data)

    def test_page(self):
        status, r = self.post(("blinker.kicad_sch", blinker().text().encode()))
        self.assertEqual((status, r["equivalence"]["ok"]), (200, True))
        saved = self.project / "wiring.json"
        self.assertEqual(json.loads(saved.read_bytes())["wires"], r["wiring"]["wires"])
        self.page.wait(lambda m: m["t"] == "wiring" and m["session"] == self.session and m["wiring"] and len(m["wiring"]["parts"]) == 9)
        before = saved.read_bytes()
        status, r = self.post(("blinker.asc", ASC.encode("utf-16")))
        self.assertEqual((status, r["error"]["code"], saved.read_bytes()), (409, "exists", before))
        self.assertEqual(self.post(("blinker.asc", ASC.encode("cp1252")), replace=True)[0], 200)
        self.assertNotEqual(saved.read_bytes(), before)
        before = saved.read_bytes()
        status, r = self.post(("broken.kicad_sch", b"(kicad_sch (version"), replace=True)
        self.assertEqual((status, r["error"]["code"], saved.read_bytes()), (400, "wrong_file", before))

    def test_verb(self):
        run = lambda name: self.page.run("wiring", {"import_file": name}, self.session)
        (self.project / "drawings").mkdir()
        (self.project / "drawings" / "blinker.cir").write_text(CIR)
        r = run("drawings/blinker.cir")
        self.assertEqual((r["problems"], r["equivalence"]["ok"], r["path"]), ([], True, str(self.project / "wiring.json")))
        before = (self.project / "wiring.json").read_bytes()
        outside = self.tmp / "secret.kicad_sch"
        outside.write_text(blinker().text())
        (self.project / "link.kicad_sch").symlink_to(outside)
        s = blinker()
        s.items.append('(sheet (at 0 0) (size 10 10) (uuid "b") (property "Sheetfile" "../secret.kicad_sch" (at 0 0 0)))')
        (self.project / "up.kicad_sch").write_text(s.text())
        for name in ("../secret.kicad_sch", str(outside), "link.kicad_sch", "up.kicad_sch"):
            with self.subTest(name):
                self.assertIn("is outside the folder of this chat", run(name)["message"])
        self.assertEqual(run("nothing.kicad_sch")["code"], "not_found")
        self.assertEqual((self.project / "wiring.json").read_bytes(), before)


if __name__ == "__main__":
    unittest.main()
