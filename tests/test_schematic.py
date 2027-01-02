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
    "Logic:NC": [(1, "DNC", "no_connect", -5.08, 0), (2, "DNC", "no_connect", -5.08, 0), (3, "A", "input", 5.08, 0)],
    "Connector:Conn_01x02": [(1, "Pin_1", "passive", -5.08, 2.54), (2, "Pin_2", "passive", -5.08, 0)],
    "Jumper:SolderJumper_2_Bridged": [(1, "A", "passive", 0, 3.81), (2, "B", "passive", 0, -3.81)],
    "Device:FerriteBead": [(1, "~", "passive", 0, 3.81), (2, "~", "passive", 0, -3.81)],
    "Device:D_TVS": [(1, "A1", "passive", 0, 3.81), (2, "A2", "passive", 0, -3.81)],
    "Connector:Raspberry_Pi_4": [(1, "3V3", "power_out", -7.62, 10.16), (6, "GND", "power_out", -7.62, -10.16), (9, "GND", "passive", -5.08, -10.16), (11, "GPIO17/SPI1_~{CE1}", "bidirectional", 10.16, 0)],
    "Connector_Generic:Conn_02x20_Odd_Even": [(i, "Pin_%d" % i, "passive", 7.62 - 12.7 * (i % 2), 22.86 - 2.54 * ((i - 1) // 2)) for i in range(1, 41)],
    "Connector:Barrel_Jack": [(1, "~", "passive", 7.62, 2.54), (2, "~", "passive", 7.62, -2.54)],
    "Device:D": [(1, "K", "passive", -3.81, 0), (2, "A", "passive", 3.81, 0)],
    "Regulator_Linear:L7805": [(1, "IN", "power_in", -7.62, 0), (2, "GND", "power_in", 0, -7.62), (3, "OUT", "power_out", 7.62, 0)],
    "Amplifier_Operational:TL072": [(1, "~", "output", 7.62, 0), (2, "-", "input", -7.62, -2.54), (3, "+", "input", -7.62, 2.54), (4, "V-", "power_in", -2.54, -7.62), (8, "V+", "power_in", -2.54, 7.62)],
    "Device:Q_Photo_NPN": [(1, "C", "passive", 2.54, 5.08), (2, "E", "passive", 2.54, -5.08)],
    "Relay:Relay_SPDT": [(11, "~", "passive", 5.08, -7.62), (12, "~", "passive", 2.54, 7.62), (14, "~", "passive", 7.62, 7.62), ("A1", "~", "passive", -5.08, 7.62), ("A2", "~", "passive", -5.08, -7.62)],
    "Device:R_Potentiometer_Trim": [(1, "1", "passive", 0, 3.81), (2, "2", "passive", 3.81, 0), (3, "3", "passive", 0, -3.81)],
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


def exported(plan):
    script = "import { exportKiCad } from './hardwire/static/kicad.js'; let t = ''; process.stdin.on('data', (d) => (t += d)).on('end', () => process.stdout.write(exportKiCad(JSON.parse(t)).schematic));"
    return subprocess.run(["node", "--input-type=module", "-e", script], input=json.dumps(plan), text=True, encoding="utf-8", capture_output=True, check=True, cwd=ROOT).stdout


BLINKER = [["C1.+", "R2", "U1.THRES", "U1.TRIG"], ["C1.-", "C2", "D1.C", "U1.GND"], ["C2", "U1.CONT"], ["D1.A", "R3"], ["R1", "R2", "U1.DISCH"], ["R1", "U1.RESET", "U1.VCC"], ["R3", "U1.OUT"]]


class Schematic(unittest.TestCase):
    def test_blinker(self):
        """The same circuit from all three programs stands on the breadboard, chip over the gap, each leg and each wire in a hole of its own"""
        for name, text in (("blinker.kicad_sch", blinker().text()), ("blinker.asc", ASC), ("blinker.cir", CIR)):
            with self.subTest(name):
                r = made(text, name)
                self.assertEqual((r["problems"], r["review_items"]), ([], []))
                self.assertEqual(r["equivalence"], {"ok": True, "missing_connections": [], "unintended_joins": [], "shorts": [], "pin_mismatches": [], "differences": []})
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
        for text, name, watts in ((blinker().text().replace('"47k"', '"47k 1W"').replace('"10uF"', '"10u/25V X7R"'), "x.kicad_sch", "1W"), (ASC.replace("Value 10\u00b5\n", "Value 10\u00b5\nSYMATTR SpiceLine V=25 Irms=0 Rser=0.1\n"), "x.asc", None)):
            strong = made(text, name)["wiring"]["parts"]                        # the watts of a resistor and the volts of a capacitor stay with them
            self.assertEqual({row["id"]: row.get("name") for row in strong if row["id"] in ("R1", "R2", "C1", "C2")}, {"R1": None, "R2": watts, "C1": "25V", "C2": None}, name)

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
            ("a line to a pin that isn't to be connected, and two such pins at one place", lambda s: (s.part("Logic:NC", "U1", "X", 50.8, 101.6), s.wire((50.8, 50.8), (40.64, 50.8), (40.64, 101.6), (45.72, 101.6))), [], 0),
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
        """What Hardwire saves for KiCad comes back as it was: each part with its settings, what nobody has settled yet, and nothing new is wrong with it"""
        custom = {"schema": "hardwire-wiring/1", "parts": [
            {"id": "mcu", "type": "esp32-c3-supermini"}, {"id": "bb", "type": "breadboard"}, {"id": "q", "type": "transistor", "size": "PNP EBC", "name": "2N5401", "on": "bb"},
            {"id": "gas", "type": "module", "name": "MQ-2 \"gas\"", "pins": ["VCC power", "GND ground", "DO out", "AO analog", "NC none", "NC none"], "takes": [4.5, 5.5], "ma": 150, "mm": [32, 20, 22]},
            {"id": "io", "type": "chip", "name": "PCF8574", "pins": ["A0 in", "P0 io", "P1 io", "GND ground", "P2 io", "SCL i2c-scl", "SDA i2c-sda", "VCC power"], "address": "0x20", "on": "bb"},
            {"id": "r", "type": "resistor", "value": "1k", "on": "bb"}, {"id": "z", "type": "zener", "volts": 3.3, "on": "bb"}, {"id": "d", "type": "diode", "name": "1N4448", "on": "bb"},
            {"id": "up", "type": "module", "name": "4056", "pins": ["IN power", "GND ground", "VOUT supply", "VOUT supply"], "gives": {"VOUT": 12}}, {"id": "load", "type": "resistor", "value": "10k", "on": "bb"}, {"id": "f", "type": "fuse", "on": "bb"}],
            "unresolved": [{"part": "f", "message": "Nothing says at how many amps it blows"}, {"part": "bb", "message": "Look whether its rails are split in the middle"}, {"message": "The sheet \"power \\ 2\" isn't here, and nobody knows what ${VALUE} of it would be. Import the schematic together with all its sheets before anybody builds this on a breadboard"}],
            "wires": [{"from": a, "to": b} for a, b in (("mcu:5V", "gas:VCC"), ("bb:tn", "gas:GND"), ("mcu:3V3", "bb:tp"), ("bb:tp", "io:VCC"), ("bb:tn", "io:GND"), ("bb:tn", "io:A0"), ("mcu:GND", "bb:tn"), ("mcu:GPIO6", "io:SDA"),
                                                        ("mcu:GPIO7", "io:SCL"), ("r:1", "gas:AO"), ("mcu:GPIO2", "r:2"), ("z:K", "r:2"), ("bb:tn", "z:A"), ("gas:DO", "d:A"), ("bb:tp", "f:1"), ("f:2", "up:IN"), ("bb:tn", "up:GND"), ("up:VOUT.2", "load:1"), ("load:2", "bb:tn"), ("mcu:GPIO3", "d:K"), ("q:E", "bb:tp"), ("q:B", "io:P0"))]}
        for name, raw in (("egg-watch", json.loads((ROOT / "examples/what-i-own/egg-watch/wiring.json").read_bytes())), ("custom", custom)):
            with self.subTest(name):
                plan, found = wiring.complete(raw)
                self.assertEqual(found, [])
                r = made(exported(plan))
                back, _ = wiring.complete(r["wiring"])
                plain = lambda some: {p["id"]: {k: v for k, v in p.items() if k not in ("on", "turn", "at")} for p in some["parts"] if "columns" not in wiring.TYPES[p["type"]]}
                self.assertEqual(plain(back), plain(plan))
                self.assertEqual(nets(r["wiring"]), nets(raw))
                self.assertEqual(sorted(p["message"] for p in r["problems"]), sorted(p["message"] for p in wiring.check({k: v for k, v in plan.items() if k != "unresolved"})))
                said = [{"message": "bb: " + row["message"]} if row.get("part") == "bb" else row for row in raw.get("unresolved", [])]             # a breadboard isn't in the schematic
                self.assertEqual((r["equivalence"]["ok"], back.get("unresolved", [])), (True, said))
                self.assertEqual(r["review_items"], [{**row, "unresolved": True} for row in said])
        row = ["mcu", "sht", "co2"]                           # a row of Qwiic cables. On a breadboard each pin gets one wire, although it is in the header and in both sockets
        plan, found = wiring.complete({"schema": "hardwire-wiring/1", "parts": [{"id": "mcu", "type": "feather-rp2040"}, {"id": "sht", "type": "sht40-stemma-qt"}, {"id": "co2", "type": "module", "name": "SparkFun SCD41", "address": "0x62", "ma": 20, "qwiic": 2, "mm": [25.4, 25.4, 7]}],
                                       "wires": [{"from": a + ":QWIIC", "to": b + ":QWIIC"} for a, b in zip(row, row[1:])]})
        r = made(exported(plan))
        self.assertEqual((found, r["problems"], plain(wiring.complete(r["wiring"])[0])), ([], [], plain(plan)))
        self.assertEqual(sorted(wire[end].partition(".")[0] for wire in r["wiring"]["wires"] for end in ("from", "to") if not wire[end].startswith("bb")), sorted(["%s:%s" % (id, pin) for id, pins in zip(row, ("GND 3V3 SDA SCL", "GND VIN SDA SCL", "QWIIC_GND QWIIC_3V3 QWIIC_SDA QWIIC_SCL")) for pin in pins.split()]))

    def test_a_raspberry_pi(self):
        """Its header is known by its name, or by where a plain connector with 40 pins has ground and power. A number alone could also be that of a GPIO, so that is a question. Saved for KiCad, each pin has its number in the header"""
        def sheet(lib, value, used):
            s = Drawing()
            s.part(lib, "J1", value, 101.6, 101.6)
            for number, _, _, x, y in SYMBOLS[lib]:
                if number in used:
                    (s.label if used[number] == "LAMP" else s.power)(used[number], (101.6 + x, 101.6 - y))
            s.part("Device:R", "R1", "330", 200, 100)
            s.label("LAMP", (200, 96.19))
            s.label("A", (200, 103.81), (223.81, 100))
            s.part("Device:LED", "D1", "Red", 220, 100)
            s.power("GND", (216.19, 100))
            return made(s.text())
        plain = "Connector_Generic:Conn_02x20_Odd_Even"
        for lib, value, used, type, pin in (("Connector:Raspberry_Pi_4", "Raspberry_Pi_4", {1: "+3V3", 9: "GND", 11: "LAMP"}, "raspberry-pi-4", "GPIO17"), (plain, "RPi 5 GPIO", {6: "GND", 11: "LAMP"}, "raspberry-pi-5", "GPIO17"), (plain, "Pi_40pin", {6: "GND", 11: "LAMP"}, "raspberry-pi-4", "GPIO17"),
                                            (plain, "GPIO", {1: "+3V3", 2: "+5V", 6: "GND", 11: "LAMP"}, "raspberry-pi-4", "GPIO17"), (plain, "GPIO", {1: "+5V", 2: "+3V3", 6: "GND", 11: "LAMP"}, "chip", "Pin_11")):
            with self.subTest(value, used=used):
                r = sheet(lib, value, used)
                self.assertEqual(next(p["type"] for p in r["wiring"]["parts"] if p["id"] == "J1"), type)
                self.assertIn(["J1." + pin, "R1"], nets(r["wiring"]))
                self.assertEqual((r["equivalence"]["ok"], [p for p in r["problems"] if p["level"] == "error"]), (True, []))
        lamp = "* lamp\n%s\nR1 LAMP A 330\nD1 A 0 LED red\n"
        r = made(lamp % "XPI PIN6:0 PIN11:LAMP raspberry-pi-4", "x.cir")
        self.assertIn(["PI.GPIO17", "R1"], nets(r["wiring"]))
        with self.assertRaisesRegex(Refused, "11 isn't clear for PI. Write GPIO11 or PIN11 for the one with that number in its header, which is GPIO17"):
            made(lamp % "XPI GND:0 11:LAMP raspberry-pi-4", "x.cir")
        for name in ("Pi_40pin", "Raspberry_Pi", "RPI-GPIO"):                # by any of its names, and with two pins it isn't checked less
            self.assertIn("5 V reaches GPIO17 of PI", str(made("* too much\nV1 S 0 5\nR1 S 0 10k\nXPI PIN6:0 PIN11:S %s\n" % name, "x.cir")["problems"]))
        files = {"x.asc": "Version 4\nSHEET 1 800 600\nFLAG 0 16 S\nFLAG 0 96 0\nFLAG 256 96 0\nFLAG 256 176 S\nSYMBOL voltage 0 0 R0\nSYMATTR InstName V1\nSYMATTR Value 5\nSYMBOL Pi_40pin 256 0 R0\nSYMATTR InstName PI\nSYMATTR Value Pi_40pin\n",
                 "Pi_40pin.asy": "Version 4\nSymbolType CELL\nPIN 0 96 LEFT 0\nPINATTR PinName GND\nPINATTR SpiceOrder 1\nPIN 0 176 LEFT 0\nPINATTR PinName GPIO17\nPINATTR SpiceOrder 2\n"}
        self.assertIn("5 V reaches GPIO17 of PI", str(schematic.plan("x.asc", files.get)["problems"]))             # nor in LTspice, where its symbol can be that small
        plan, _ = wiring.complete(r["wiring"])
        part = next(part for part in schematic.kicad("x", {"x": exported(plan)}.get)["parts"] if part["fields"].get("Hardwire") == "PI")
        self.assertEqual({pin["number"]: pin["name"] for pin in part["pins"]}, {number: wiring.split(pin)[0] for number, pin in wiring.Part({"id": "x", "type": "raspberry-pi-4"}, 0).numbers.items()})

    def test_no_voltage_gets_lost(self):
        """Each pin with +5V or another voltage at it has that on the breadboard, too, or somebody hears of it. Such a pin can be alone there, because often a schematic only names its power supply"""
        def sheet(name, *pins, lib="My:Part", load=False):
            SYMBOLS[lib] = [(number, pin, "passive", 2.54 * i, 2.54 * (i % 2)) for i, (number, pin, _) in enumerate(pins)]
            s = Drawing()
            s.part(lib, "J1", name, 101.6, 101.6)
            for (_, _, net), (_, _, _, x, y) in zip(pins, SYMBOLS[lib]):
                (s.power if net[0] in "+G" else s.label)(net, (101.6 + x, 101.6 - y))
            if load:
                s.part("Device:R", "R1", "1k", 200, 100)
                s.power("+5V", (200, 96.19))
                s.power("GND", (200, 103.81))
            return s.text(), "x.kicad_sch"
        gnd, unknown = (6, "GND", "GND"), "doesn't know whether J1 can take 5 V"
        for what, (text, name), volts, said, lost in (
            ("a number that can be two pins", sheet("Pi_40pin", gnd, (11, "11", "+5V")), {"GND": 0, "11": 5}, ("11 isn't clear for J1. Write GPIO11 or PIN11", unknown), []),
            ("a pin that the board doesn't have", sheet("Raspberry_Pi", gnd, (11, "FOO", "+5V"), lib="My:Raspberry_Pi"), {"GND": 0, "FOO": 5}, ("without the pin FOO", unknown), []),
            ("a part that Hardwire doesn't know", sheet("Wobbler", gnd, (1, "IN", "+5V")), {"GND": 0, "IN": 5}, (unknown,), []),
            ("a name without a plus", sheet("Wobbler", gnd, (1, "IN", "V3V3")), {"GND": 0, "IN": 3.3}, ("doesn't know whether J1 can take 3.3 V",), []),
            ("a second GND", sheet("Arduino_Uno", gnd, (7, "GND", "+5V")), {"GND_6": 0, "GND_7": 5}, ("GND, which is one pin there, leads to different nets here", unknown), []),
            ("a second GND, with numbers as Eagle has them", sheet("Wobbler", ("P$6", "GND", "GND"), ("P$7", "GND", "+5V")), {"GND_P_6": 0, "GND_P_7": 5}, (unknown,), []),
            ("a second GND in a netlist", ("* t\nXJ1 GND:0 GND:+5V uno\nR1 +5V 0 1k\n", "x.cir"), {"GND": 0}, ("Its pins called GND are on two nets",), ["J1.GND"]),
            ("a plug with two voltages", sheet("Conn_01x03", (1, "Pin_1", "+5V"), (2, "Pin_2", "GND"), (3, "Pin_3", "+12V"), lib="Connector:Conn_01x03", load=True), {"Pin_1": 5, "Pin_2": 0, "Pin_3": 12}, (), []),
        ):
            with self.subTest(what):
                r = made(text, name)
                c = wiring.Circuit(wiring.complete(r["wiring"])[0])
                self.assertEqual({pin: level[0] for net in c.net.values() for id, pin in net if id == "J1" and (level := c.level((id, pin)))}, volts)
                for words in said:
                    self.assertIn(words, str([item["message"] for item in r["review_items"]]))
                self.assertEqual((r["equivalence"]["ok"], r["equivalence"]["pin_mismatches"]), (not lost, lost))

    def test_mains_stays_off_the_breadboard(self):
        """No part with a pin at mains or at more than 60 V gets into a plan. The names of the wires say it, or the pins of a part, a plug or a source. The rest of the circuit is there, and what only sounds like that, too"""
        def sheet(wires, pins=("1", "2"), plug="Conn_01x02", strong=False):
            SYMBOLS["My:Converter"] = [(1, pins[0], "power_in", -7.62, 2.54), (2, pins[1], "power_in", -7.62, 0), (3, "-Vo", "power_out", 7.62, 0), (4, "+Vo", "power_out", 7.62, 2.54)]
            s = Drawing()
            s.part("My:Converter", "PS1", "PM01", 101.6, 101.6)
            s.part("Connector:Conn_01x02", "J1", plug, 50.8, 101.6)
            for net, y in zip(wires, (99.06, 101.6)):
                (s.power if strong else s.label)(net, (93.98, y), (45.72, y))
            s.part("Device:R", "R1", "330", 200, 100)
            s.part("Device:LED", "D1", "Red", 220, 100)
            s.label("A", (200, 103.81), (223.81, 100))
            s.power("+5V", (109.22, 99.06), (200, 96.19))
            s.power("GND", (109.22, 101.6), (216.19, 100))
            return made(s.text())
        for live, how in ((True, dict(wires=("LINE", "NEUT"), strong=True)), (True, dict(wires=("L", "N"))), (True, dict(wires=("a", "b"), pins=("AC/L", "AC/N"))), (True, dict(wires=("a", "b"), plug="230V AC")), (True, dict(wires=("+170V", "b"))),
                          (False, dict(wires=("LINE", "NEUTRAL_LED"), plug="300V 16A")), (False, dict(wires=("in", "GND"), plug="AC")), (True, dict(wires=("in", "b"), plug="AC")), (False, dict(wires=("a", "b"), pins=("ACP", "ACN"), plug="12V AC"))):
            with self.subTest(**how):
                r = sheet(**how)
                there = {p["id"]: p["type"] for p in r["wiring"]["parts"] if p["type"] != "breadboard"}
                self.assertEqual({"PS1", "J1"} & there.keys(), set() if live else {"PS1", "J1"})
                self.assertEqual(there.get("PSU"), "supply" if live else None)              # without its converter the rest gets another one
                self.assertEqual("can kill you" in str(r["review_items"]), live)
                self.assertEqual(({"R1", "D1"} <= there.keys(), r["equivalence"]["ok"], r["equivalence"]["differences"]), (True, not live, ["PS1 and J1 are left out"] * live))
        def fed(source, extra=""):
            r = made("* t\nV1 X 0 %s\nR1 X A 47k\nV2 VCC 0 5\nR2 VCC A 1k\nD1 A 0 LED red\n%s" % (source, extra), "x.cir")
            return {p["id"] for p in r["wiring"]["parts"]} - {"bb"}, str(r["review_items"])
        for source in ("170", "DC -170", "DC=170", "AC 230", ".17k", "SINE(0 325 50)", "DC 0 AC 1 SIN(0,325,50)", "SINE(100 -80 1k)", "PULSE(-170 0)", "EXP(0 170 1u)", "SFFM(40 40 1k)", "PWL(0 0 +1m -170)", "PWL REPEAT FOREVER (0 0 1m 170) ENDREPEAT", "PWL VALUE_SCALE_FACTOR=170 (0 0 1 1)"):
            self.assertGreater(schematic.most(schematic.source(source, "SPICE")[2]), 60, source)
        for value, says in (("V=5", (5, None, (5, 5))), ("V=325*sin(2*pi*50*time)", (None, "sine(0 325)", (-325, 325))), ("V=100*V(in)", None)):          # the last one is an amplifier
            part = {"value": value, "fields": {}}
            self.assertEqual(schematic.source(schematic.written(part), "LTspice") if schematic.FORMULA.fullmatch(value) else None, says, value)
        for net, source, given in (("Vin", "5 SINE(0 1 1k)", {}), ("Vin", "12m", {}), ("Vin", "AC 1", {}), ("Vin", "PULSE(0 5 0 1n 1n 1m 2m)", {}), ("VCC", "PWL(0 0 10m 12)", {"V1": 12})):             # a signal, and so little, get no power supply beside them
            r = made("* t\nV1 %s 0 %s\nR1 %s A 1k\nV2 5V 0 5\nR2 5V A 1k\nD1 A 0 LED red\n" % (net, source, net), "x.cir")              # but a VCC that begins at 0 is one that somebody switches on
            self.assertEqual({p["id"]: p["volts"] for p in r["wiring"]["parts"] if p["type"] == "supply"}, {**given, "V2": 5}, source)
        for source, span in (("5", (5, 5)), ("-5", (-5, -5)), ("PWL(0 0 200 5)", (0, 5)), ("SINE(2 5 1k)", (-3, 7)), ("PULSE(-1 5 0 1n 1n 1m 2m)", (-1, 5)), ("AM(2 3 1k 1)", (-8, 8)), ("DC 9 SINE(0 5 1k)", (-5, 9)), ("SINE(0 {Vp} 50)", None), ("SINE(0 5 50 0 -9)", None)):
            self.assertEqual(schematic.source(source, "SPICE")[2], span, source)            # 200 is a time. What nobody can read isn't safe, and neither is a sine that grows
        for source, extra, live, words in (("170", "", True, "'X can kill you: that is mains"), ("PWL(0 0 1m 170)", "", True, "'X can kill you: that is mains"), ("SINE(0 {Vp} 50)", ".param Vp=325\n", True, "'X can kill you: that is mains"),
                                           ("PWL file=mains.txt", "", False, "with more than 60 V it can kill you"), ("PWL(0 0 1m 5)", "", False, "two contacts")):
            there, said = fed(source, extra)
            self.assertEqual((there, words in said.replace('"', "'")), ({"V2", "R2", "D1"} | (set() if live else {"V1", "R1"}), True), source)           # what has 5 V stays
        for value, live in (("SINE(0 {Vp} 50)", True), ("PWL(0 0 1m 170)", True), ("SINE(0 {Vlow} 50)", False)):
            r = made(ASC.replace("SYMATTR InstName V1\nSYMATTR Value 5\n", "SYMATTR InstName V1\nSYMATTR Value 5\nFLAG 200 616 X\nFLAG 200 696 0\nSYMBOL voltage 200 600 R0\nSYMATTR InstName V2\nSYMATTR Value %s\n" % value) + "TEXT 0 540 Left 2 !.param Vp=325 Vlow=5\n", "x.asc")
            self.assertEqual("V2" not in {p["id"] for p in r["wiring"]["parts"]}, live, value)
        for name, level in {"18650": 3.7, "2x18650": 7.4, "3S LiPo": 11.1, "CR2032": 3, "2xAA": 3, "9 V": 9, "12": 12, "LiPo 1000mAh": 3.7, "1000mAh": None, "100V": 100}.items():              # 18650 is a size, and more than 60 V only looks like it
            self.assertEqual(next(iter(schematic.battery_volts(name)), None), level, name)
        SYMBOLS["Device:Battery_Cell"] = [(1, "+", "passive", 0, 5.08), (2, "-", "passive", 0, -2.54)]
        s = blinker()
        s.part("Device:Battery_Cell", "BT1", "18650", 200, 100)
        s.label("VBAT", (200, 94.92))
        s.power("GND", (200, 102.54))
        bill = schematic.Bill(schematic.read_any("x.kicad_sch", {"x.kicad_sch": s.text()}.get))
        self.assertEqual(([row["volts"] for row in bill.rows if row["id"] == "BT1"], sorted(bill.power.values()), bill.review), ([3.7], [3.7, 5], []))
        SYMBOLS["Simulation_SPICE:VSIN"] = [(1, "+", "passive", 0, 5.08), (2, "-", "passive", 0, -5.08)]
        for field, text, live in (("Sim.Params", "dc=0 ampl=325 f=50 ac=1", True), ("Sim.Params", 'pwl=\\"0 0 1m 170\\"', True), ("Spice_Model", "sin(0 325 50)", True), ("Sim.Params", "dc=0 ampl=5 f=1k", False)):           # KiCad calls each of them VSIN
            s = blinker()
            s.part("Simulation_SPICE:VSIN", "V1", "VSIN", 200, 100, more='(property "%s" "%s" (at 0 0 0))' % (field, text))
            s.label("X", (200, 94.92))
            s.power("GND", (200, 105.08))
            r = made(s.text())
            self.assertEqual(("V1" not in {p["id"] for p in r["wiring"]["parts"]}, "can kill you: that is mains" in str(r["review_items"])), (live, live), text)
        r = made("* a lamp\nXMCU 5V:V GND:0 D7:SIG uno\nXK1 VCC:V GND:0 IN:SIG COM:LINE NO:LAMP NC:NC1 relay\nXH1 A:LAMP B:NEUT lamp\n", "x.cir")
        self.assertEqual({p["id"] for p in r["wiring"]["parts"] if p["type"] != "breadboard"}, {"MCU", "K1"})               # its contacts are apart from its other side
        self.assertEqual({end for wire in r["wiring"]["wires"] for end in wire.values() if end.startswith("K1:")}, {"K1:VCC", "K1:GND", "K1:IN"})
        self.assertIn("isn't in the plan: the contacts of K1 and H1", str(r["review_items"]))
        with self.assertRaisesRegex(Refused, "makes no plan for x.cir. L and N can kill you"):
            made("* t\nV1 L N 230VAC\nR1 L A 47k\nD1 A N LED red\n", "x.cir")

    def test_batteries_in_a_row(self):
        """Their volts add up. The plus of the last one gets no power supply beside it, and the check knows how much it has"""
        timer = "* row\nV1 A 0 %d\nV2 B A %d\nXU1 GND:0 TRIG:T OUT:OUT RESET:B CONT:C THRES:T DISCH:D VCC:B NE555\nR1 A L 1k\nD1 L 0 LED red\n"
        for volts, given, said in ((9, {"V1": 9, "V2": 9}, "gets 18 V and takes 16 V at most"), (50, {"V1": 50}, "can kill you")):
            r = made(timer % (volts, volts), "x.cir")
            self.assertEqual({p["id"]: p.get("volts") or p.get("gives") for p in r["wiring"]["parts"] if p["id"][:1] in "VP"}, given)
            self.assertIn(said, str(r["problems"] + r["review_items"]))
        r = made("* by their type\nXB1 +:A -:M battery size=9V\nXB2 -:0 +:M battery volts=6\nR1 A L 1k\nD1 L 0 LED red\n", "x.cir")
        c = wiring.Circuit(wiring.complete(r["wiring"])[0])
        self.assertEqual(([c.level((id, "+"))[0] for id in ("B1", "B2")], r["problems"]), ([15, 6], []))
        amp = "* an amplifier\n%s\nV3 IN 0 1\nR1 IN A 10k\nR2 A OUT 22k\nXU1 0 A VCC VEE OUT TL072\nR3 OUT L 1k\nD1 0 L LED red\n"
        for text, given in ((amp % "V1 VCC 0 12\nV2 0 VEE 12", {"V1": 12, "V2": 12}), (amp % "V1 VCC 0 12\nV2 VEE 0 -12", {"V1": 12, "V2": 12}), (amp % "V1 VCC 0 12", {"V1": 12, "PSU": 12}),
                            ((amp % "R4 VCC 0 10k").replace("VCC", "+12V").replace("VEE", "-12V"), {"PSU": 12, "PSU_2": 12})):           # below ground: a source either way round, or only the name of a net
            r = made(text, "x.cir")
            self.assertEqual(({p["id"]: p["volts"] for p in r["wiring"]["parts"] if p["type"] == "supply" and p["id"] != "V3"}, r["problems"]), (given, []))
            c = wiring.Circuit(wiring.complete(r["wiring"])[0])
            self.assertEqual([c.level(("U1", pin))[0] for pin in ("VCC", "GND")], [12, -12])

    def test_sources_add_up(self):
        """A signal is anywhere between its lowest and its highest volts, and what it stands on comes on top. What gets more than 60 V away from ground, or from something on the other side of it, stays off the breadboard. The rest hears of all its volts"""
        for what, text, out, said in (
            ("a pulse on 30 V", "V1 A 0 30\nV2 B A PULSE(0 40)\n", "RB V2", "B with up to 70 V can kill you"),
            ("a sine on 30 V", "V1 A 0 30\nV2 B A SINE(0 40 50)\n", "RB V2", "B with up to 70 V can kill you"),
            ("30 V on a sine", "V1 A 0 SINE(0 40 50)\nV2 B A 30\n", "RB V2", "B with up to 70 V can kill you"),
            ("below ground", "V1 A 0 -30\nV2 A B PULSE(0 40)\n", "RB V2", "B with up to 70 V can kill you"),
            ("with a resistor in between", "V1 A 0 30\nR4 A M 1k\nV2 B M PULSE(0 40)\n", "RB V2", "B with up to 70 V can kill you"),
            ("with a fuse in between", "V1 A 0 30\nF1 A M 500mA\nV2 B M PULSE(0 40)\n", "RB V2", "B with up to 70 V can kill you"),
            ("on a rail that only has a name", "R4 +48V A 1k\nV2 B +48V PULSE(0 20)\n", "RB V2", "B with up to 68 V can kill you"),
            ("two signals, each on its own side", "V1 A 0 SINE(0 40 50)\nV2 B 0 SINE(0 40 60)\n", "RA RB V1 V2", "with up to 80 V between them can kill you"),
            ("one that nobody can read gives at least nothing", "V1 A 0 40\nV2 M A SINE(0 {Vp} 50)\nV3 B M 30\n", "RB V3", "B with up to 70 V can kill you"),
            ("a sine alone is never more than 40 V from ground", "V1 A 0 SINE(0 40 50)\nV2 B A 5\n", "", ""),
            ("20 V on 30 V", "V1 A 0 30\nV2 B A PULSE(0 20)\n", "", "It stands on another source, so it reaches 50 V"),
            ("what has 12 V stays beside mains", "V1 A 0 -170\nV2 B 0 12\n", "RA V1", "'A can kill you"),
        ):
            r = made("* t\n%sRA A 0 10k\nRB B 0 10k\nV9 VCC 0 5\nR9 VCC L 1k\nD9 L 0 LED red\n" % text, "x.cir")
            self.assertEqual(" ".join(sorted({line.split()[0] for line in (text + "RA\nRB").splitlines()} - {p["id"] for p in r["wiring"]["parts"]})), out, what)
            self.assertIn(said, str(r["review_items"]).replace('"', "'"), what)
            self.assertEqual(("can kill you" in str(r["review_items"]), r["equivalence"]["ok"]), (bool(out), not out), what)
        r = made("* 3 V on 10 V\nV1 A 0 10\nV2 B A PULSE(0 3)\nXU1 GND:0 D2:B uno\n", "x.cir")
        self.assertIn("13 V reaches D2 of U1", str(r["problems"]))
        r = made("* the 1 V is only for an analysis\nV1 A 0 12 AC 1\nV2 B A 6\nR1 B L 1k\nD1 L 0 LED red\n", "x.cir")
        self.assertEqual(({p["id"]: p.get("volts") or p.get("gives") for p in r["wiring"]["parts"] if p["id"][0] in "VP"}, r["problems"]), ({"V1": 12, "V2": 6}, []))
        SYMBOLS["Simulation_SPICE:VSIN"] = [(1, "+", "passive", 0, 5.08), (2, "-", "passive", 0, -5.08)]
        s = blinker()                               # here no wire between mains and the resistor has a name
        s.part("Simulation_SPICE:VSIN", "V1", "VSIN", 200, 100, more='(property "Spice_Model" "sin(0 325 50)" (at 0 0 0))')
        s.part("Device:Fuse", "F9", "2A", 200, 91.11)
        s.part("Device:R", "R9", "10k", 200, 83.49)
        s.power("GND", (200, 105.08), (200, 79.68))
        self.assertFalse({"V1", "F9", "R9"} & {p["id"] for p in made(s.text())["wiring"]["parts"]})

    def test_what_nobody_said_stays_in_the_plan(self):
        """Saved and opened again, a fuse that nobody has rated still isn't one for 500 mA. Somebody settles that with a value, by taking it out or by saying so, and not by moving it"""
        rated, mark = "* t\nV1 VCC 0 5\nF1 VCC B 500mA\nR1 B A 330\nD1 A 0 LED red\n", "F1: Nothing says at how many amps it blows"
        with tempfile.TemporaryDirectory() as folder:
            path = pathlib.Path(folder, wiring.FILE)
            for text, left in ((rated, False), (rated.replace("500mA", "FUSE"), True)):
                self.assertEqual(schematic.keep(folder, "x.cir", lambda _: text)["problems"], [])            # what is open isn't wrong
                row = next(p for p in json.loads(path.read_bytes())["parts"] if p["id"] == "F1")
                self.assertEqual(("on" in row, [(p["level"], p["message"][:len(mark)]) for p in wiring.look(path)[2]]), (True, [("warning", mark)] * left))
            saved = path.read_bytes()
            for change, left in (({"title": "Lamp"}, True), ({"add": {"parts": [{**row, "note": "at the edge"}]}}, True), ({"add": {"parts": [{**row, "value": "2A"}]}}, False),
                                 ({"add": {"parts": [{**row, "value": "500mA"}]}}, False), ({"remove": ["F1"]}, False), ({"unresolved": None}, False)):
                path.write_bytes(saved)
                wiring.save(path, change)
                self.assertEqual((mark in str(wiring.look(path)[2]), "unresolved" in json.loads(path.read_bytes())), (left, left), change)
        bead = blinker()
        bead.part("Device:FerriteBead", "FB1", "600R", 200, 100)
        bead.power("+5V", (200, 96.19), (200, 103.81))
        for text, name, part, words in (("* t\nV1 VCC 0 5\nR1 VCC D 1k\nR2 G 0 10k\nM1 D G 0 VCC IRLZ44N\n", "x.cir", "M1", "Its body B is on VCC"), ("* t\nR1 VBAT A 1k\nD1 A 0 LED red\n", "x.cir", "PSU", "Taken as 3.7 V"),
                                        (rated + "V2 L1 0 SINE(0 325 50)\nR2 L1 0 10k\n", "x.cir", None, "L1 can kill you"), (rated + "C1 B 0 100uF\n", "x.cir", "C1", "Its symbol has no plus"), (bead.text(), "x.kicad_sch", None, "600R is a plain wire")):
            r = made(text, name)
            self.assertEqual([(row.get("part"), words in row["message"]) for row in r["wiring"]["unresolved"]], [(part, True)], words)
            self.assertEqual([words in item["message"] for item in r["review_items"] if item.get("unresolved")], [True], words)
        plain = blinker()                           # in KiCad the symbol itself says that it has no plus
        plain.part("Device:C", "C9", "100uF", 200, 100)
        plain.power("+5V", (200, 96.19))
        plain.power("GND", (200, 103.81))
        r = made(plain.text())
        self.assertEqual(("Its symbol has no plus" in str(r["review_items"]), "unresolved" in r["wiring"]), (True, False))

    def test_a_signal_is_no_power_supply(self):
        """A name with a voltage in it can also be a signal. That gets no power supply, and no false mistake because of one"""
        for names, isRail in (("+5V 3V3 V3V3 VCC VCC_3V3_RPI PI_5V VCC_TX VSYS VM VMOT VBAT VSENSOR VDD_IO VCC_IO2 +5V_SW EXT_5V +12V_IO 3V3_ADC", True),
                              ("3V3_EN EN_5V VBUSEN RXD_IN_3V3 TX_5V SDA_5V VBUS_SENSE VSENSE VBAT_ADC VIN_MON VSYNC VMID VREF_2V5 5V_PG VBUS_DET 5V_FB GPIO4_3V3 VSPI_CS", False)):
            for name in names.split():
                self.assertIs(schematic.is_rail(name), isRail, name)
        r = made("* camera\nXMCU GND:0 3V3:V33 GPIO4:VSYNC esp32-devkitc\nXCAM 3V3:V33 GND:0 VSYNC:VSYNC module name=OV7670\n", "x.cir")
        self.assertEqual(({p["id"] for p in r["wiring"]["parts"]} - {"bb"}, r["problems"]), ({"MCU", "CAM"}, []))
        for name, level in (("VBAT", 3.7), ("VMOT", 5)):              # of which nobody says how many volts it has
            r = made("* lamp\nR1 %s A 330\nD1 A 0 LED red\n" % name, "x.cir")
            self.assertEqual(([p["volts"] for p in r["wiring"]["parts"] if p["type"] == "supply"], "Taken as %g V" % level in str(r["review_items"])), ([level], True))

    def test_a_fuse_stays_a_part(self):
        """A wire in its place would protect nothing. So it keeps its two nets, and both have the same voltage: no second power supply comes behind it, and mains is on both of its sides"""
        lit = "R1 VCC A 1k\nD1 A 0 LED red\n"
        for value, size, amps, name, note in (("500mA", "glass", "500mA", None, None), ("Polyfuse-1.1A", "polyfuse", "1.1A", "Polyfuse-1.1A", None), ("T2A", "glass", "2A", "T2A", None), ("RXEF050", "polyfuse", "500mA", "RXEF050", "at how many amps it blows: RXEF050")):
            r = made("* t\nV1 VIN 0 12\nF1 VIN VCC %s\n%s" % (value, lit), "x.cir")
            parts, c = {p["id"]: p for p in r["wiring"]["parts"]}, wiring.Circuit(wiring.complete(r["wiring"])[0])
            self.assertEqual([parts["F1"].get(key) for key in ("type", "size", "value", "name")], ["fuse", size, amps, name], value)
            self.assertEqual((r["problems"], r["equivalence"]["ok"], note or "[]"), ([], True, note if note and note in str(r["review_items"]) else str(r["review_items"])), value)
            self.assertEqual((c.nets.root(("F1", "1")) == c.nets.root(("F1", "2")), c.level(("R1", "1")), {id for id, p in parts.items() if p["type"] == "supply"}), (False, (12, ("V1", "+")), {"V1"}), value)

        def sheet(lib, value, plug="Conn_01x02", net="+12V"):
            s = Drawing()                           # a plug, this part, and behind it an LED
            s.part("Connector:Conn_01x02", "J1", plug, 50.8, 101.6)
            s.part(lib, "F1" if "Fuse" in lib else "X1", value, 45.72, 95.25)
            s.part("Device:R", "R1", "1k", 200, 100)
            s.part("Device:LED", "D1", "Red", 220, 100)
            s.label("A", (200, 103.81), (223.81, 100))
            s.power(net, (45.72, 91.44), (200, 96.19))
            s.power("GND", (45.72, 101.6), (216.19, 100))
            r = made(s.text())
            return r, {p["id"]: (p["type"], p.get("volts")) for p in r["wiring"]["parts"] if p["type"] != "breadboard"}
        rest = {"R1": ("resistor", None), "D1": ("led", None)}
        for lib, value, there, ok in (("Device:Fuse", "2A", {"F1": ("fuse", None)}, True), ("Device:R", "Fuse 2A", {"X1": ("fuse", None)}, True), ("Jumper:SolderJumper_2_Bridged", "", {}, True), ("Device:FerriteBead", "600R", {}, False)):
            r, parts = sheet(lib, value)
            self.assertEqual((parts, r["equivalence"]["ok"], r["problems"]), ({**rest, **there, "J1": ("supply", 12)}, ok, []), lib)
            self.assertEqual("Not everything is as in the schematic: X1 is only a wire." in r["summary"], not ok, lib)          # nobody says "exactly" then
        for net, plug in (("LINE", "Conn_01x02"), ("+12V", "230V AC")):
            r, parts = sheet("Device:Fuse", "2A", plug, net)
            self.assertFalse({"J1", "F1"} & parts.keys(), (net, plug))
            self.assertIn("can kill you", str(r["review_items"]))
        r, parts = sheet("Device:D_TVS", "SMAJ12CA")          # no plain diode, and it lets a current through both ways
        self.assertEqual(next(p["pins"] for p in r["wiring"]["parts"] if p["id"] == "X1"), ["A1 contact", "A2 contact"])
        r = made(ASC.replace("SYMBOL res 184 248 R0\nSYMATTR InstName R3\nSYMATTR Value 330", "SYMBOL f 200 248 R0\nSYMATTR InstName F1\nSYMATTR Value V1 2"), "x.asc")
        self.assertEqual((next(p["type"] for p in r["wiring"]["parts"] if p["id"] == "F1"), r["equivalence"]["differences"]), ("module", ["F1 exists only in a simulation"]))           # in LTspice F is a source that follows a current
        for at, kind in (("400 200", "ne555"), ("416 200", "chip")):                # drawn like the NE555 of LTspice, and with pins that nobody knows: where its wires end says nothing about the numbers of its legs
            r = made(ASC.replace("NE555 400 200", "LM555 " + at), "x.asc")
            self.assertEqual((next(p["type"] for p in r["wiring"]["parts"] if p["id"] == "U1"), r["problems"], "Unknown symbol LM555" in str(r["wiring"].get("unresolved"))), (kind, [], kind == "chip"))

    def test_where_the_power_comes_from(self):
        """A socket for USB and a regulator give power, though a netlist only names their pins. From there it goes on through a switch, a fuse and a diode, so no other power supply stands beside them"""
        lit = "R1 VCC A 1k\nD1 A 0 LED red\n"
        for what, text, given, at in (
            ("a socket, and behind it a switch, a fuse and a regulator", "XJ1 VBUS:VBUS D-:NC1 D+:NC2 GND:0 usb\nXS1 COM:VBUS 1:SW 2:NC3 switch\nF1 SW VCC 500mA\nXU1 GND:0 OUT:3V3 IN:VCC AMS1117\n", {"J1": {"VBUS": 5}, "U1": {"OUT": 3.3}}, "J1.VBUS S1.COM"),
            ("a battery before a diode", "V1 VBAT 0 9\nD9 VBAT VCC 1N5817\n", {"V1": 9}, "D9.A V1.+"),
            ("two names, and only a diode in between", "D9 VIN VCC 1N5817\n", {"PSU": 5}, "D9.A PSU.+"),
            ("a regulator with a diode back to its input", "XU1 IN:VIN GND:0 OUT:VCC LM7805\nD9 VCC VIN 1N4001\n", {"U1": 5, "PSU": 9}, "D9.K PSU.+ U1.IN"),
            ("a header with one pin", "V1 VCC 0 5\nXJP1 1:VCC header\n", {"V1": 5}, "JP1.1 R1.1 V1.+"),
            ("a charger, and the minus of its battery", "XU1 IN+:+5V IN-:0 BAT+:BAT_POS BAT-:BAT_NEG OUT+:VCC OUT-:0 tp4056\nXJ1 1:BAT_POS 2:BAT_NEG header\n", {"PSU": 5}, "J1.2 U1.BAT-"),             # no supply below ground
        ):
            r = made("* t\n" + text + lit, "x.cir")
            c = wiring.Circuit(wiring.complete(r["wiring"])[0])
            self.assertEqual(({p["id"]: p.get("volts") or p.get("gives") for p in r["wiring"]["parts"] if "volts" in p or "gives" in p}, r["problems"]), (given, []), what)
            self.assertIn(at.split(), [sorted(".".join(n) for n in net if c.parts[n[0]].kind != "breadboard") for net in c.net.values()], what)
        r = made("* volume\nV1 VCC 0 9\nR1 VCC IN 10k\nC1 IN P 100nF\nXRV1 GND:0 VCC:P OUT:W potentiometer value=10k\nR2 W 0 1k\n", "x.cir")
        c = wiring.Circuit(wiring.complete(r["wiring"])[0])
        there = [c.nets.root(("RV1", pin)) == c.nets.root(end) for pin, end in (("GND", ("V1", "-")), ("OUT", ("R2", "1")), ("VCC", ("C1", "2")))]
        self.assertEqual((r["problems"], c.parts["RV1"].row["type"], there), ([], "potentiometer", [True] * 3))         # for a sound it needs no supply

    def test_the_body_of_a_mosfet(self):
        """With a fourth net its body has one. At the source it is a part with three legs, and anywhere else it isn't"""
        drawn = lambda *nets, name="IRLZ44N": made("* t\nV1 VCC 0 5\nR1 VCC D 1k\nR2 G 0 10k\nM1 %s %s\n" % (" ".join(nets), name), "x.cir")
        part = lambda r: next(p for p in r["wiring"]["parts"] if p["id"] == "M1")
        three, other = drawn("D", "G", "0"), drawn("D", "G", "0", "VCC")
        for body in ("0", "GND", "gnd"):
            self.assertEqual(drawn("D", "G", "0", body), three)
        self.assertEqual((part(three)["type"], three["equivalence"]["ok"], three["review_items"]), ("mosfet", True, []))
        self.assertEqual((part(other)["type"], part(other)["pins"]), ("module", ["G contact", "D contact", "S contact", "B contact"]))
        self.assertIn(["M1.B", "R1"], nets(other["wiring"]))
        self.assertIn("Its body B is on VCC, not at its source S", str(other["review_items"]))
        symbol = "SYMBOL nmos4 1000 0 R0\nSYMATTR InstName M1\nFLAG 1048 0 DIS\nFLAG 1000 80 TC\nFLAG 1048 96 0\nFLAG 1048 48 %s\n"
        self.assertEqual([part(made(ASC + symbol % body, "x.asc"))["type"] for body in ("0", "TC")], ["mosfet", "module"])         # LTspice draws it with four pins, too
        r = drawn("D", "G", "VCC", "VCC", name="IRF9540")     # a P-channel one, whose source is at plus
        self.assertEqual((part(r)["pins"], r["problems"]), (["G contact", "D contact", "S contact"], []))

    def test_a_board_joins_its_own_pins(self):
        """An Uno has SDA and A4 in two places, and inside they are one. So what a shield leads to both of them is one net, and it is still an Uno. Sockets on one pin are no mistake, because nobody knows what is in them"""
        SYMBOLS["My:Arduino_UNO_R3"] = [(9, "SDA/A4", "bidirectional", 0, 0), (31, "SDA/A4", "bidirectional", 5.08, 0), (6, "GND", "power_in", 10.16, 0), (7, "GND", "power_in", 15.24, 0)]
        SYMBOLS["My:Socket"] = [(1, "SDA", "bidirectional", 0, 0), (2, "GPIO", "bidirectional", 5.08, 0), (3, "GND", "passive", 10.16, 0)]
        s = Drawing()
        s.part("My:Arduino_UNO_R3", "A1", "Arduino_UNO_R3", 101.6, 101.6)
        s.part("My:Socket", "J1", "I2C", 101.6, 50.8)
        s.label("SDA", (101.6, 101.6), (101.6, 50.8))
        s.label("A4", (106.68, 101.6), (106.68, 50.8))
        s.power("GND", (111.76, 101.6), (111.76, 50.8))
        s.power("GNDA", (116.84, 101.6))
        r = made(s.text())
        self.assertEqual((next(p["type"] for p in r["wiring"]["parts"] if p["id"] == "A1"), nets(r["wiring"])[0]), ("uno", ["A1.A4", "J1.GPIO", "J1.SDA"]))
        self.assertIn("Its symbol has SDA/A4 2 times on different nets. Inside it is one pin, so these are one net", str(r["review_items"]))
        self.assertEqual((r["equivalence"]["ok"], [p["message"] for p in r["problems"] if p["level"] == "error"]), (True, []))

    def test_regulators(self):
        """The number on one says how many volts it gives, and of an LM317 its two resistors say it. One that doesn't go into a breadboard is no such part"""
        for name, pins, want in (("LM7812", "VI:IN GND:0 VO:OUT", {"type": "regulator", "size": "L7812", "volts": 12}), ("L7808CV", "IN:IN GND:0 OUT:OUT", {"type": "regulator", "size": "IN GND OUT", "volts": 8, "name": "L7808"}),
                                 ("LM317", "VI:IN ADJ:A VO:OUT", {"type": "lm317", "volts": 9.06}), ("78L05", "VI:IN GND:0 VO:OUT", {"type": "module", "name": "78L05"})):
            r = made("* t\nV1 IN 0 18\nXU1 %s %s\nR1 OUT A 240\nR2 A 0 1.5k\n" % (pins, name), "x.cir")
            row = next(p for p in r["wiring"]["parts"] if p["id"] == "U1")
            self.assertEqual(({key: row.get(key) for key in want}, [p for p in r["problems"] if p["level"] == "error"]), (want, []), name)

    def test_op_amps_and_gates(self):
        """What is printed on a chip says which one it is. A netlist has the five nodes of an op-amp in the order of its makers' models, or it names the legs, and then it can leave some out"""
        for name, pins, want, legs in (("LM358", "IN FB VCC 0 OUT", ("lm358", "LM358"), "IN1+ IN1- OUT1"), ("LM358", "1:OUT 2:FB 3:IN 4:0 8:VCC", ("lm358", None), "IN1+ IN1- OUT1"), ("TL072CP", "IN+:IN IN-:FB V+:VCC V-:0 OUT:OUT", ("lm358", "TL072"), "IN1+ IN1- OUT1"),
                                       ("SN74HC02N", "1:OUT 2:FB 3:IN 7:0 14:VCC", ("74hc02", "74HC02"), "1B 1A 1Y"), ("74HC08", "1A:FB 1B:IN 1Y:OUT GND:0 VCC:VCC", ("74hc00", "74HC08"), "1B 1A 1Y"), ("SN74AHCT125N", "1:0 2:IN 3:OUT 4:0 5:FB 7:0 14:VCC", ("74ahct125", "74AHCT125"), "1A 2A 1Y"),
                                       ("74HC00", "A1:FB B1:IN Y1:OUT GND:0 VCC:VCC", ("module", None), "B1 A1 Y1")):
            r = made("* t\nV1 VCC 0 %d\nR1 IN VCC 100k\nR2 FB 0 1k\nR3 OUT FB 10k\nXU1 %s %s\n" % (5 if "74" in name else 12, pins, name), "x.cir")
            row, c = next(p for p in r["wiring"]["parts"] if p["id"] == "U1"), wiring.Circuit(r["wiring"])
            there = [c.nets.root(("U1", leg)) == c.nets.root((id, "1")) for leg, id in zip(legs.split(), ("R1", "R2", "R3"))]
            self.assertEqual(((row["type"], row.get("size")), there, r["equivalence"]["ok"], [p for p in r["problems"] if p["level"] == "error"]), (want, [True] * 3, True, []), "%s %s" % (name, pins))

    def test_parts_that_are_drawn(self):
        """Power that comes in through a jack, a regulator behind a diode, a relay, a trimmer and an op-amp of which only one half is drawn. A chip with the symbol of another one is what its value says"""
        s = Drawing()
        s.part("Connector:Barrel_Jack", "J1", "Barrel_Jack", 50.8, 50.8)
        s.part("Device:D", "D1", "1N4007", 62.23, 48.26, 180)
        s.part("Regulator_Linear:L7805", "U1", "L7805", 73.66, 48.26, print_="Package_TO_SOT_THT:TO-220-3_Vertical")
        s.part("Relay:Relay_SPDT", "K1", "SRD-05VDC-SL-C", 101.6, 101.6)
        s.part("Device:R", "R1", "1k", 109.22, 90.17)
        s.part("Device:R_Potentiometer_Trim", "RV1", "10k", 127, 127, print_="Potentiometer_THT:Potentiometer_Bourns_3296W_Vertical")
        s.part("Device:Q_Photo_NPN", "Q1", "Q_Photo_NPN", 175.26, 101.6)
        s.part("Device:R", "R2", "10k", 177.8, 110.49)
        s.part("Amplifier_Operational:TL072", "U2", "LM358", 152.4, 50.8)
        s.part("Amplifier_Operational:TL072", "U3", "DRV134", 190.5, 50.8)
        s.power("GND", (58.42, 53.34), (73.66, 55.88), (96.52, 109.22), (109.22, 86.36), (127, 130.81), (149.86, 58.42), (187.96, 58.42), (177.8, 114.3))
        s.power("+5V", (81.28, 48.26), (96.52, 93.98), (106.68, 109.22), (127, 123.19), (149.86, 43.18), (187.96, 43.18), (177.8, 96.52))
        s.label("SET", (130.81, 127), (144.78, 48.26))
        s.label("OUT", (160.02, 50.8), (144.78, 53.34), (182.88, 48.26))
        r = made(s.text())
        parts, c = {p["id"]: p for p in r["wiring"]["parts"]}, wiring.Circuit(r["wiring"])
        self.assertEqual({id: (parts[id]["type"], parts[id].get("size"), parts[id].get("volts")) for id in ("J1", "U1", "K1", "RV1", "U2", "Q1")},
                         {"J1": ("supply", None, 9), "U1": ("regulator", "L7805", 5), "K1": ("bare-relay", None, 5), "RV1": ("trimmer", "3296W", None), "U2": ("lm358", "LM358", None), "Q1": ("phototransistor", None, None)})
        self.assertEqual((parts["U3"]["name"], parts["U3"]["type"] in ("chip", "module")), ("DRV134", True))
        for a, b in ((("U2", "IN1+"), ("RV1", "OUT")), (("U2", "IN1-"), ("U2", "OUT1")), (("K1", "NO"), ("R1", "2")), (("K1", "COIL1"), ("K1", "COM"))):
            self.assertEqual(c.nets.root(a), c.nets.root(b), (a, b))
        self.assertIn("Power comes in here, but the schematic doesn't say how many volts. Taken as 9 V", str(r["review_items"]))
        self.assertEqual((r["equivalence"]["ok"], [p["message"] for p in r["problems"] if p["level"] == "error"]), (True, []))

    def test_symbols_of_the_makers(self):
        """KiCad, Espressif and Seeed call a board or a pin a little longer than what is printed on it. It is that board all the same, so its pins are checked. The value says more than the symbol"""
        for symbol, value, type, gnd, pin, own in (
            ("RaspberryPi_Pico", "RaspberryPi_Pico", "pico", "GND", "GPIO26_ADC0", "GP26"), ("RaspberryPi_Pico", "Pico 2 W", "pico2-w", "AGND", "GPIO0", "GP0"), ("Pico-W", "Pico-W", "pico-w", "GND_3", "GPIO28_ADC2", "GP28"),
            ("RPi_GPIO", "GPIO", "raspberry-pi-4", "GND", "BCM18_PCM_C", "GPIO18"), ("Pi40", "Raspberry Pi", "raspberry-pi-4", "GND", "GPIO17", "GPIO17"), ("XIAO-ESP32-S3-SMD", "XIAO-ESP32-S3-SMD", "xiao-esp32-s3", "GND", "D0/GPIO1_A0", "D0"),
            ("ESP32-S3-DevKitC", "ESP32-S3-DevKitC", "esp32-s3-devkitc-1", "GND", "GPIO4/ADC1_CH3", "GPIO4"), ("Arduino_UNO_R2", "Arduino_UNO_R2", "uno", "GND", "D7", "D7"), ("Arduino_Nano_Every", "Arduino_Nano_Every", "nano-every", "GND", "RX1", "D0"), ("Arduino_Nano_R4", "Arduino_Nano_R4", "nano-r4", "GND", "D13/SCK", "D13"),
            ("Arduino_Nano_RP2040_Connect", "Arduino_Nano_RP2040_Connect", "nano-rp2040-connect", "GND", "D0/RX", "RX"), ("XIAO-SAMD21-SMD", "XIAO-SAMD21-SMD", "xiao-samd21", "GND", "D10", "D10"), ("XIAO-SAMD21-Plus-SMD", "XIAO-SAMD21-Plus-SMD", None, "GND", "D10", "D10"),           # a Plus is another board
            ("113991254", "113991254", "xiao-esp32-c6", "GND", "TX/D6", "D6"), ("ESP32-DEVKITC-32E", "ESP32-DEVKITC-32E", "esp32-devkitc", "GND_1", "SENSOR_VP_2", "GPIO36"),         # by their order numbers, and with the number of the pin behind its name
            ("ESP32_DEVKITV1", "ESP32 DevKit V1", "esp32-devkit-v1", "GND", "D13", "GPIO13"), ("ESP32-DEVKIT-V1-30Pin", "ESP32-DEVKIT-V1-30Pin", "esp32-devkit-v1", "GND", "SENS-VN_GPIx39_ADC1-CH3", "GPIO39"),         # here a version is another board
            ("NodeMCU_1.0_(ESP-12E)", "NodeMCU_1.0_(ESP-12E)", "nodemcu", "GND", "D6(GPIO12)", "D6"), ("WEMOS_D1_mini", "WEMOS_D1_mini", "d1-mini", "GND", "SCK/D5", "D5"), ("D1_mini_Pro", "D1_mini_Pro", None, "GND", "D5", "D5"),
            ("ESP32-CAM", "ESP32-CAM", "esp32-cam", ".GND", "IO3/U0R", "GPIO3"), ("ESP32-Cam_AI-Thinker_Model", "ESP32-Cam AI-Thinker Model", "esp32-cam", "GND", "IO04", "GPIO4"),
            ("BBC_microbit", "micro:bit", "microbit-v2", "GND_22", "P8", "P8"),                             # with all of its pins, so in a breakout
            ("ESP32-DevKit-V1", "ESP32-DevKit-V1", "esp32-devkitc", "GND", "GPIO0", "GPIO0"),                 # and that one doesn't have this pin
        ):
            with self.subTest(symbol, value=value):
                SYMBOLS["My:" + symbol] = [(1, gnd, "power_in", 0, 0), (2, pin, "bidirectional", 5.08, 0), (3, "5V", "power_out", 7.62, 0)]
                s = Drawing()
                s.part("My:" + symbol, "A1", value, 101.6, 101.6)
                s.power("GND", (101.6, 101.6))
                s.power("+12V", (106.68, 101.6))
                r = made(s.text())
                self.assertEqual(next(p["type"] for p in r["wiring"]["parts"] if p["id"] == "A1"), type or "module")
                self.assertEqual("12 V reaches %s of A1" % own in str(r["problems"]), bool(type))
        for value, foot, plus, size in (("NodeMCU V3", "", "3V3", "V3"), ("NodeMCU", "ESP8266:NodeMCU-LoLinV3", "3V3", "V3"), ("NodeMCU", "", "VU", "V3"), ("NodeMCU", "", "3V3", "V2")):         # its name or its footprint says which version it is, or a pin that only one has
            SYMBOLS["My:Node"] = [(1, "GND", "power_in", 0, 0), (2, plus, "power_out", 5.08, 0)]
            s = Drawing()
            s.part("My:Node", "U1", value, 101.6, 101.6, print_=foot)
            s.power("GND", (101.6, 101.6))
            s.power("+5V" if plus == "VU" else "+3V3", (106.68, 101.6))
            self.assertEqual([(p["type"], p.get("size")) for p in made(s.text())["wiring"]["parts"] if p["id"] == "U1"], [("nodemcu", size)], (value, foot, plus))
        flows = "5V of U1 has 5.25 V, and that flows back into + of J1"
        for value, foot, size, warns, asks in (("D1 mini USB-C", "", "USB-C", 1, 0), ("WEMOS_D1_mini", "D1_mini_USB-C", "USB-C", 1, 0), ("D1 mini Micro-USB", "", "Micro-USB", 0, 0), ("WEMOS_D1_mini", "", None, 0, 1)):         # only the one with USB-C has no diode at 5V. If nothing says which one it is, that stays open
            SYMBOLS["My:D1"] = [(1, "GND", "power_in", 0, 0), (2, "5V", "power_in", 5.08, 0)]
            s = Drawing()
            s.part("My:D1", "U1", value, 101.6, 101.6, print_=foot)
            s.part("Connector:Barrel_Jack", "J1", "5V DC", 50.8, 50.8)
            s.power("GND", (101.6, 101.6), (58.42, 53.34))
            s.power("+5V", (106.68, 101.6), (58.42, 48.26))
            r = made(s.text())
            self.assertEqual((next(p.get("size") for p in r["wiring"]["parts"] if p["id"] == "U1"), str(r["problems"]).count(flows), str(r["wiring"].get("unresolved")).count(flows)), (size, warns, asks), (value, foot))
        SYMBOLS["My:Left"], SYMBOLS["My:Right"] = [(1, "D0", "passive", 0, 0), (2, "D1", "passive", 5.08, 0)], [(1, "GND", "passive", 0, 0), (2, "3V3", "passive", 5.08, 0)]
        s = Drawing()                               # a board as two symbols, one for each row of its pins, is one board all the same
        s.part("My:Left", "U1A", "XIAO ESP32-C6 (left)", 101.6, 101.6)
        s.part("My:Right", "U1B", "XIAO ESP32-C6 (right)", 127, 101.6)
        s.part("Device:R", "R1", "10k", 114.3, 101.6)
        s.wire((101.6, 101.6), (114.3, 97.79))
        s.wire((114.3, 105.41), (127, 101.6))
        r = made(s.text())
        c = wiring.Circuit(wiring.complete(r["wiring"])[0])
        self.assertEqual(([p["id"] for p in r["wiring"]["parts"] if p["type"] == "xiao-esp32-c6"], [c.nets.root(("R1", leg)) == c.nets.root(("U1A", pin)) for leg, pin in (("1", "D0"), ("2", "GND"))], r["equivalence"]["ok"]), (["U1A"], [True, True], True))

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
        self.assertEqual((r["equivalence"]["ok"], r["equivalence"]["differences"]), (False, ["what a bus joins is missing (D[0..7])", "U3 is left out"]))
        items = {item.get("part", "") + " " + item["message"] for item in r["review_items"]}
        for wanted in ("U2 .*SOT-23-5, which doesn't go into a breadboard", "U3 .*left out.*Nowhere:GONE", "R4 Its value can't be read: RSET", "C3 Its symbol has no plus", r" VIN has no source", r" .*bus.*D\[0\.\.7\]",
                       r" Hardwire doesn't know whether U2 can take 5 V\. Look it up"):
            self.assertTrue(any(re.match(wanted, item) for item in items), (wanted, items))
        self.assertEqual(len(items), 7, items)
        self.assertIn("Not on it: R5.", r["summary"])

        r = made("R1 VCC N1 1M\nQ1 N1 B 0 BC547B\nD1 VCC N2 1N4148\nR2 N2 0 1k\nXU1 O1:A I-:A I+:B GND:0 P5:N5 P6:N6 O2:N7 VCC:VCC LM393\nV1 VCC 0 9\n", "x.net")
        self.assertEqual([item.get("part") for item in r["review_items"]], ["R1", "U1", None])
        parts = {p["id"]: p for p in r["wiring"]["parts"]}
        self.assertTrue(r["equivalence"]["ok"])
        self.assertEqual((parts["R1"]["value"], parts["Q1"]["size"], parts["U1"]["type"], parts["V1"]["volts"]), ("1M", "BC547", "chip", 9))

    def test_from_a_picture(self):
        """What people draw, as an agent writes it down: two parts with one name, a bare relay, modules and boards that Hardwire doesn't know"""
        r = made("* two C1\nV1 VCC 0 9\nR1 VCC TC 10k\nC1 TC 0 10uF electrolytic\nC1 CV 0 10nF\nXU1 GND:0 TRIG:TC OUT:OUT RESET:VCC CONT:CV THRES:TC DISCH:NC1 VCC:VCC NE555\n", "x.cir")
        self.assertEqual(nets(r["wiring"])[:3], [["C1.+", "R1", "U1.THRES", "U1.TRIG"], ["C1.-", "C1_2", "U1.GND"], ["C1_2", "U1.CONT"]])
        self.assertEqual([item["part"] for item in r["review_items"]], ["C1_2"])

        r = made("* relay\nV1 VCC 0 9\nQ1 COL B 0 2N2222\nR1 VCC B 1k\nD1 COL VCC 1N4002\nXK1 COIL1:VCC COIL2:COL COM:X1 NO:X2 NC:X3 9V-relay\n", "x.cir")
        self.assertIn(["D1.K", "K1.COIL1", "R1"], nets(r["wiring"]))

        r = made("* legs\nV1 VCC 0 9\nR1 VCC B 1k\nQ1 VCC B 0 BC548B\nQ2 0 B VCC BC558\nQ3 VCC B 0 C1815\nQ4 VCC B 0 2SC9999\n", "x.cir")
        self.assertEqual({p["id"]: (p["size"], p["name"]) for p in r["wiring"]["parts"] if p["type"] == "transistor"},
                         {"Q1": ("NPN CBE", "BC548B"), "Q2": ("PNP CBE", "BC558"), "Q3": ("NPN ECB", "C1815"), "Q4": ("NPN EBC", "2SC9999")})
        self.assertEqual([item["part"] for item in r["review_items"]], ["Q4"])         # of this one nobody knows the legs
        r = made("* models at the end\nV1 VCC 0 9\nR1 VCC B 1k\nR2 B 0 1k\nQ1 0 B VCC QP\nQ2 0 B VCC BC558\n.model QP PNP(Bf=100)\n.model BC558 NPN\n", "x.cir")
        self.assertEqual({p["id"]: p["size"] for p in r["wiring"]["parts"] if p["type"] == "transistor"}, {"Q1": "PNP EBC", "Q2": "PNP CBE"})
        self.assertRegex(next(item["message"] for item in r["review_items"] if item["part"] == "Q2"), "BC558 is PNP, but the schematic shows NPN")

        r = made('* notes\nV1 VCC 0 9 ; the supply\nR1 VCC A 1k\nXU1 GND:0 TRIG:A OUT:Q RESET:VCC CONT:C THRES:A DISCH:D VCC:VCC NE555 name=Timer note="Not named in the drawing; taken as a 555 (by its legs)"\n', "x.cir")
        self.assertEqual([(p["type"], p.get("name"), p.get("note")) for p in r["wiring"]["parts"] if p["id"] == "U1"], [("ne555", "Timer", "Not named in the drawing; taken as a 555 (by its legs)")])

        r = made("* digits\nXU1 GND:0 7:LAMP uno\nR1 LAMP A 330\nD1 A 0 LED red\n", "x.cir")
        self.assertIn(["R1", "U1.D7"], nets(r["wiring"]))                 # and not D2, because it is the second one in its line
        timer = "* legs\nV1 VCC 0 5\nR1 OUT A 330\nD1 A 0 LED red\nXU1 %s:OUT 8:VCC 1:0 %s\n"
        for name, kind, out in (("ne555", "ne555", "U1.OUT"), ("LM393", "chip", "U1.3")):              # a number is that of a leg, in any order, and also if others are missing
            r = made(timer % (3, name), "x.cir")
            self.assertEqual(next(p["type"] for p in r["wiring"]["parts"] if p["id"] == "U1"), kind)
            self.assertIn(sorted(["R1", out]), nets(r["wiring"]))
        with self.assertRaisesRegex(Refused, "leg 1 is on two nets, OUT and 0"):
            made(timer % (1, "ne555"), "x.cir")
        r = made("* dimmer\nV1 VCC 0 9\nXVR1 GND:N OUT:VCC VCC:VCC potentiometer value=10k\nR1 N 0 1k\n", "x.cir")
        self.assertEqual(r["problems"], [])         # a variable resistor needs no supply
        r = made("* knob\nXU1 3V3:V GND:0 A0:P uno\nXRV1 GND:0 OUT:P VCC:NC1 potentiometer value=10k\n", "x.cir")
        self.assertIn("VCC of RV1 isn't connected, so A0 of U1 reads the same", r["problems"][0]["message"])               # but at a pin of a board it is a knob, and one of its legs has been forgotten

        r = made("* limits\nV1 V5 0 5\nR1 V5 A 1k\n" + "".join("XS%d VCC:V5 GND:0 OUT:A module %s\n" % (i, said) for i, said in enumerate(("takes=3V3-5V", "takes=3..5.5 ma=0.5A", "takes=5", "logic=1.2.3"))), "x.cir")
        parts = {p["id"]: p for p in r["wiring"]["parts"]}
        self.assertEqual([parts["S%d" % i].get("takes") for i in range(4)] + [parts["S1"]["ma"], parts["S3"].get("logic")], [[3.3, 5], [3, 5.5], [4.5, 5.5], None, 500, None])
        self.assertIn("logic=1.2.3 can't be read", str(r["review_items"]))
        lit = "* a button for 12 V at a board\nV1 V12 0 12\nXS1 V12 N button\nR1 N SIG 2.4k\nXPI GPIO17:SIG GND:0 board logic=3.3\n"
        self.assertIn("12 V reaches GPIO17", str(made(lit, "x.cir")["problems"]))
        r = made(lit + "D1 0 SIG BZX55C3V3\n", "x.cir")           # with a zener diode that is right
        self.assertEqual((r["problems"], [(p["type"], p["volts"], p["name"]) for p in r["wiring"]["parts"] if p["id"] == "D1"]), ([], [("zener", 3.3, "BZX55C3V3")]))
        r = made(lit + "D1 0 SIG 1N5226B-zener\n", "x.cir")      # whose volts are only in its datasheet
        self.assertIn("nothing says for how many volts", str(r["review_items"]))
        r = made("* diodes\nV1 V 0 5\nR1 V A 1k\nD1 A 0 D\nD2 A 0 1N4003\nD3 A 0 UF4004\nD4 A 0 SS34\nD5 A 0 Schottky\n", "x.cir")
        self.assertEqual({p["id"]: (p.get("size"), p.get("name")) for p in r["wiring"]["parts"] if p["type"] == "diode"},
                         {"D1": ("1N4007", None), "D2": (None, "1N4003"), "D3": ("1N4007", "UF4004"), "D4": ("1N5817", "SS34"), "D5": (None, "Schottky")})         # without a size the type knows it from the name
        r = made("* lamps\nV1 VCC 0 5\nR1 VCC A 1k\nD1 A 0 LED Amber\nR2 VCC B 1k\nD2 B 0 LED green\n", "x.cir")
        self.assertEqual({p["id"]: p["color"] for p in r["wiring"]["parts"] if p["type"] == "led"}, {"D1": "yellow", "D2": "green"})
        for name, volts in {"BZX84-C12,215": 12, "BZX84C6V2L": 6.2, "1N4733A": 5.1, "3V6 Device:D_Zener": 3.6, "Zener 0.5W 5,1 V": 5.1, "MMSZ3V3": 3.3, "ZPD5.1": 5.1, "SMAJ5.0A Device:D_Zener": None, "Zener 500mW": None, "1N4148": None, "1N4759A": None}.items():
            self.assertEqual(schematic.zener(name), volts, name)

        r = made("* data lines\nXB1 5V:V GND:0 USB_D+:A GPIO1:B board logic=3.3\nR1 A 0 1k\nR2 B V 1k\n", "x.cir")
        self.assertEqual(next(p for p in r["wiring"]["parts"] if p["id"] == "B1")["pins"], ["5V supply", "GND ground", "USB_D+ io", "GPIO1 io"])

        r = made("* 5 V at a pin for 3.3 V\nV1 V5 0 5\nXPI 3V3:V33 GND:NC1 GPIO17:SIG GND:0 GND:NC2 board name=\"Raspberry Pi\" logic=3.3 note=\"Not in the drawing\"\nR1 V5 SIG 1k\nXS1 VCC:V5 GND:0 OUT:SIG module name=Sensor takes=4.5-5.5 ma=20\nXS2 GND:0 3V3:V33 SCL:A SDA:B HTU21D\nXQ1 C:V33 E:A \"NPN phototransistor\"\n", "x.cir")
        parts = {p["id"]: p for p in r["wiring"]["parts"]}
        self.assertEqual(parts["PI"], {"id": "PI", "type": "board", "name": "Raspberry Pi", "logic": 3.3, "gives": {"3V3": 3.3}, "note": "Not in the drawing", "pins": ["3V3 supply", "GND ground", "GPIO17 io", "GND ground", "GND ground", "NC none"]})
        self.assertEqual((parts["Q1"]["name"], [id for id in ("PI", "S1", "Q1") if "on" in parts[id]]), ("NPN phototransistor", ["Q1"]))        # bare legs go into the breadboard
        self.assertIn("PI:GND.2", [end for wire in r["wiring"]["wires"] for end in wire.values()])           # the one of its three GND that is drawn
        self.assertEqual((parts["S1"]["name"], parts["S1"]["takes"], parts["S1"]["ma"], parts["S2"]["type"]), ("Sensor", [4.5, 5.5], 20, "module"))
        self.assertRegex(" ".join(p["message"] for p in r["problems"] if p["level"] == "error"), r"5 V reaches GPIO17 of PI, which can take 3\.6 V")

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
        self.assertEqual(len(some), 4)
        for example, parts, unknown in zip(some, (8, 7, 4, 4), (0, 0, 1, 2)):
            r = made(example, "circuit.cir")
            self.assertEqual((len([p for p in r["wiring"]["parts"] if p["type"] != "breadboard"]), r["equivalence"]["ok"], len(r["review_items"])), (parts, True, unknown))
            self.assertEqual([p for p in r["problems"] if p["level"] != "warning"], [])

    def test_refused(self):
        good, loop = blinker().text(), Drawing()
        loop.items.append('(sheet (at 0 0) (size 10 10) (uuid "b") (property "Sheetfile" "a.kicad_sch" (at 0 0 0)))')
        many = "* many\n" + "".join("R%d A%d 0 1k\n" % (i, i) for i in range(90))
        for name, text, why in (("a.cir", "* t\nXV1 +:VCC -:0 supply volts=notnum\n", "doesn't become a wiring plan"), ("a.kicad_sch", good[:3000], "isn't a whole"), ("a.kicad_sch", good.replace("(at 101.6 101.6 0)", "(at here)"), "isn't as the program writes it"), ("a.kicad_sch", "\x89PNG\r\n", "neither"),
                                ("a.kicad_sch", "EESchema Schematic File Version 4", "KiCad 5"), ("a.kicad_sch", "(kicad_sch (version 20231120))", "no parts"), ("a.kicad_sch", loop.text(), "itself inside"),
                                ("a.asc", "Version 4\nWIRE 1 2 x 4", "isn't one of LTspice"), ("a.cir", "* t\nR1 A 1k", "needs the nets"), ("a.cir", "* t\nXD GND:0 FOO:1 ssd1306", "has no pin FOO"), ("a.cir", "* t\nXQ C:1 E:0 NPN phototransistor", "is the word NPN"), ("a.cir", '* t\nR1 A 0 1k note="5; off', "is missing in this line"), ("a.cir", '* t\nR7 A 0 1k note="%s"' % ("long " * 30), "note of R7 is longer than 120"), ("a.cir", many, "90 parts")):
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
        (self.project / "fuse.cir").write_text("* t\nV1 VCC 0 5\nF1 VCC B FUSE\nR1 B A 330\nD1 A 0 LED red\n")
        self.assertEqual([row["part"] for row in run("fuse.cir")["wiring"]["unresolved"]], ["F1"])
        self.assertEqual(len(self.page.run("wiring", {}, self.session)["problems"]), 1)
        self.assertEqual(self.page.run("wiring", {"unresolved": None}, self.session)["problems"], [])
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
