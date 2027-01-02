"""The wiring plan: python3 -B tests/test_wiring.py

Each fault is checked together with the same circuit done right, which has to be free of problems. So a check that always
complains fails here just like one that never does.

Copyright (c) 2026 Keven Crick. SPDX-License-Identifier: MIT"""
import base64
import collections
import concurrent.futures
import contextlib
import copy
import csv
import importlib.util
import io
import itertools
import json
import math
import os
import pathlib
import re
import shutil
import struct
import subprocess
import sys
import tempfile
import threading
import types
import unittest
import xml.etree.ElementTree as ElementTree
import zipfile
import zlib
from unittest import mock

ROOT = pathlib.Path(__file__).resolve().parent.parent
sys.path.insert(0, str(ROOT))

from hardwire import bench, case, contract, drawings, facts, headless_render, matching, names, schema, skills, tool_router, wiring  # noqa: E402
from hardwire.contract import Refused  # noqa: E402

PICO, UNO, PI = {"id": "mcu", "type": "pico"}, {"id": "mcu", "type": "uno"}, {"id": "mcu", "type": "raspberry-pi-4"}
OLED, AIR = {"id": "oled", "type": "ssd1306"}, {"id": "air", "type": "bme280"}
I2C = ["mcu:3V3 oled:VCC", "mcu:GND oled:GND", "mcu:GP4 oled:SDA", "mcu:GP5 oled:SCL"]
BUS = ["mcu:3V3 bb:tp", "mcu:GND bb:tn", "bb:tp oled:VCC", "bb:tn oled:GND", "mcu:GP4 oled:SDA", "mcu:GP5 oled:SCL", "bb:tp air:VIN", "bb:tn air:GND", "oled:SDA air:SDA", "oled:SCL air:SCL"]
SENSOR = {"id": "far", "type": "module", "name": "Distance sensor", "takes": [4.5, 5.5], "ma": 15, "pins": ["VCC power", "TRIG in", "ECHO out", "GND ground"]}
FAR = ["mcu:VBUS far:VCC", "mcu:GND far:GND", "mcu:GP3 far:TRIG"]
OWN = {"id": "mcu", "type": "board", "name": "Board of my own", "logic": 3.3, "pins": ["IO1 io", "IO2 io", "GND ground"]}
GAUGE = {"id": "g", "type": "module", "name": "Gauge", "logic": 5, "ma": 5, "pins": ["VCC power", "OUT out", "GND ground"]}
BOOST = {"id": "up", "type": "module", "name": "Boost converter", "gives": {"OUT": 12}, "ma": 100, "pins": ["IN power", "GND ground", "GND ground", "OUT supply"]}
LED, R, R2 = {"id": "led", "type": "led"}, {"id": "r", "type": "resistor", "value": "1k"}, {"id": "r2", "type": "resistor", "value": "2k"}
BUTTON, SWITCH, BREAD = {"id": "b", "type": "button"}, {"id": "s", "type": "switch"}, {"id": "bb", "type": "breadboard"}
SWITCHED = ["mcu:VBUS s:COM", "s:1 far:VCC", "mcu:GND far:GND", "mcu:GP3 far:TRIG"]
TWO = ["mcu:GND oled:GND", "mcu:A4 oled:SDA", "mcu:A5 oled:SCL", "mcu:3V3 air:VCC", "mcu:GND air:GND", "oled:SDA air:SDA", "oled:SCL air:SCL"]
STRIP = {"id": "strip", "type": "neopixel-strip", "count": 4}
TANK, PUMP = [{"id": "rel", "type": "relay"}, {"id": "psu", "type": "supply"}], {"id": "pump", "type": "module", "name": "Pump", "takes": [3, 6], "ma": 300, "pins": ["+ power", "- ground"]}
CHARGER, CELL = {"id": "chg", "type": "tp4056"}, {"id": "cell", "type": "battery"}
MINI_C3, DIODE = {"id": "mcu", "type": "esp32-c3-supermini"}, {"id": "d", "type": "diode"}
CHARGED = ["chg:OUT+ d:A", "d:K mcu:VSYS", "chg:OUT- mcu:GND", "cell:+ chg:BAT+", "cell:- chg:BAT-"]
GUARDED = ["cell:+ s:COM", "s:1 d:A", "d:K mcu:VSYS", "cell:- mcu:GND"]                                # nothing of what USB gives comes back to the battery
MKR, IN_SOCKET = {"id": "mcu", "type": "mkr-wifi-1010"}, ["cell:+ mcu:BAT+", "cell:- mcu:BAT-"]             # a board with a socket for a battery
FILL = ["mcu:VBUS rel:VCC", "mcu:GND rel:GND", "mcu:GP15 rel:IN", "psu:+ rel:COM"]
CHIP = {"id": "timer", "type": "chip", "name": "NE555", "ma": 6, "on": "bb:9b.e", "turn": 270, "pins": ["1 ground", "2 in", "3 out", "4 in", "5 none", "6 in", "7 out", "8 power"]}
PORTS = {"id": "mcu", "type": "board", "name": "Board with ports", "logic": 3.3, "gives": {"VDD": 3.3}, "pins": ["P0.13 io", "P0.26 io", "P0.27 io", "P0.26 io", "P1.2 io", "OUT.A io", "P0.a io", "VDD supply", "GND.1 ground", "GND.2 ground"]}
CARD, LDO = {"id": "mcu", "type": "m5stack-cardputer-adv"}, {"id": "ldo", "type": "module", "name": "3.3 V regulator", "ma": 1, "gives": {"OUT": 3.3}, "pins": ["IN power", "GND ground", "OUT supply"]}
RADIO = {"id": "radio", "type": "module", "name": "LoRa module", "takes": [3, 3.6], "ma": 120, "pins": ["GND ground", "VCC power", "SCK spi-sck", "MOSI spi-mosi", "MISO spi-miso", "NSS in", "BUSY out", "RST in", "INT out"]}
ATOM, UNIT = {"id": "mcu", "type": "m5stack-atoms3"}, {"id": "unit", "type": "module", "name": "ToF unit", "takes": [4.5, 5.5], "logic": 3.3, "ma": 40, "pins": ["GND ground", "5V power", "SDA i2c-sda", "SCL i2c-scl"]}
WIDE, MINI = {"id": "mcu", "type": "esp32-c6-devkitc-1", "on": "bb"}, {**BREAD, "type": "breadboard-mini"}    # this board leaves one open hole beside each pin
XIAO = {"id": "mcu", "type": "xiao-esp32-c6", "on": "bb:12b.d", "turn": 270}                              # its USB socket points at the free strips on the left
BUTTONS = [{**BUTTON, "id": "b%d" % i} for i in range(7)]
MIC, AMP, SPEAKER = {"id": "mic", "type": "inmp441"}, {"id": "amp", "type": "max98357a"}, {"id": "voice", "type": "speaker"}
BRIDGE = ["psu:+ drv:VM", "psu:- mcu:GND", "mcu:GND drv:GND", "mcu:GP2 drv:AIN1"]
SOUND = ["mcu:VBUS amp:VIN", "mcu:GND amp:GND", "mcu:GP10 amp:BCLK", "mcu:GP11 amp:LRC", "mcu:GP12 amp:DIN", "amp:+ voice:+", "amp:- voice:-"]
EARS, EAR = [MIC, {**MIC, "id": "two"}], ["mcu:3V3 mic:VDD", "mcu:GND mic:GND", "mcu:GP10 mic:SCK", "mcu:GP11 mic:WS", "mcu:GP12 mic:SD"]
STEREO = EAR + [w.replace("mic:", "two:") for w in EAR] + ["mcu:GND mic:LR"]
H4 = {"id": "mcu", "type": "esp32-h4-devkitc-1"}                                                           # its pins work at 1.8 V
TIMER = ["mcu:5V timer:8", "mcu:GND timer:1", "mcu:D2 timer:3", "timer:2 timer:6"]
FULL, CAN, DISC = {**BREAD, "type": "breadboard-full"}, {"id": "c", "type": "capacitor"}, {"id": "k", "type": "capacitor-ceramic"}
NPN, GATE, FAN = {"id": "q", "type": "transistor", "size": "2N2222"}, {"id": "q", "type": "mosfet"}, {"id": "fan", "type": "dc-motor"}
DRIVEN = ["mcu:GP2 r:1", "r:2 q:B", "q:E mcu:GND", "q:C fan:-", "fan:+ mcu:VBUS", "d:A q:C", "d:K mcu:VBUS"]                 # a transistor that switches a motor, with a diode beside that
PUMPED = ["mcu:GP2 q:G", "r:1 q:G", "r:2 mcu:GND", "q:S psu:-", "psu:- mcu:GND", "pump:- q:D", "pump:+ psu:+"]                    # a MOSFET that switches a pump with a supply of its own
BLINK = [{"id": "psu", "type": "supply", "volts": 9}, {"id": "t", "type": "ne555"}, {**R, "value": "10k"}, {**R2, "value": "68k"}, {**R, "id": "r3", "value": "470"}, CAN, DISC, LED]
BLINKS = ["psu:+ t:VCC", "psu:- t:GND", "t:RESET t:VCC", "r:1 t:VCC", "r:2 t:DISCH", "r2:1 t:DISCH", "r2:2 t:THRES", "t:2 t:6", "c:+ t:THRES", "c:- t:GND", "k:1 t:CONT", "k:2 t:GND", "t:OUT r3:1", "r3:2 led:A", "led:C t:GND"]
ROW = [LED, {**LED, "id": "two"}, {**LED, "id": "three"}]
DIGIT, SEGMENTS = {"id": "d", "type": "7seg-1"}, [{**R, "id": "r%s" % segment, "value": "220"} for segment in "ABCDEFG"]
SEGMENTED = [wire for i, segment in enumerate("ABCDEFG", 2) for wire in ("mcu:D%d r%s:1" % (i, segment), "r%s:2 d:%s" % (segment, segment))]
in_row = lambda plus, leds, minus: ["%s %s" % ends for ends in zip([plus, *(one["id"] + ":C" for one in leds)], [*(one["id"] + ":A" for one in leds), minus])]
TWINS = [BLINK[0], NPN, {**NPN, "id": "p"}, CAN, {**CAN, "id": "e"}, LED, {**LED, "id": "two"}, *({**R, "id": id} for id in ("r", "r2", "r3", "r4"))]                 # they blink in turn: each switches the other one off through a capacitor
TWIN = ["psu:+ r:1", "r:2 led:A", "led:C q:C", "c:+ q:C", "c:- p:B", "psu:+ r2:1", "r2:2 p:B", "p:E psu:-", "psu:+ r3:1", "r3:2 two:A", "two:C p:C", "e:+ p:C", "e:- q:B", "psu:+ r4:1", "r4:2 q:B", "q:E psu:-"]
swapped = lambda wires, a, b: [" ".join({a: b, b: a}.get(end, end) for end in wire.split()) for wire in wires]
TURNED = swapped(swapped(TWIN, "c:+", "c:-"), "e:+", "e:-")
PNP_TWINS = [{**part, "size": "2N3906"} if part["type"] == "transistor" else part for part in TWINS]                                  # with these everything is the other way round
HELD = [PICO, {"id": "psu", "type": "supply", "volts": 12}, {**R, "value": "2.4k"}, {"id": "z", "type": "zener", "volts": 3.3}]             # a zener diode keeps what is left of 12 V away from a pin
ON_PI = ["mcu:PIN2 far:VCC", "mcu:PIN6 far:GND", "mcu:PIN16 far:TRIG"]                                    # by the numbers of its header
PI_EAR = ["mcu:3V3 mic:VDD", "mcu:GND mic:GND", "mcu:GPIO18 mic:SCK", "mcu:GPIO19 mic:WS", "mcu:GPIO20 mic:SD", "mcu:GND mic:LR"]
REG, LOW, ADJ = {"id": "reg", "type": "regulator"}, {"id": "reg", "type": "regulator", "size": "LD1117V33"}, {"id": "reg", "type": "lm317", "volts": 9}
FROM = lambda volts: {"id": "psu", "type": "supply", "volts": volts}
NUCLEO = {"id": "mcu", "type": "nucleo-f411re"}
SMALL32 = {"id": "mcu", "type": "nucleo-l432kc"}                         # on it D4 is joined with A4, and D5 with A5
AT_A4 = ["mcu:3V3 air:VCC", "mcu:GND air:GND", "mcu:A4 air:SDA", "mcu:A5 air:SCL"]
BLACK, LIGHT, HALVED = {"id": "mcu", "type": "blackpill"}, {"id": "sun", "type": "light-sensor"}, ["psu:- mcu:GND", "psu:+ s:COM", "s:1 r:1", "r:2 mcu:PA1", "mcu:PA1 r2:1", "r2:2 mcu:GND"]
FEEDS, SETS = ["psu:+ reg:IN", "psu:- reg:GND", "reg:OUT pump:+", "reg:GND pump:-"], ["psu:+ reg:IN", "r:1 reg:OUT", "r:2 reg:ADJ", "r2:1 reg:ADJ", "r2:2 psu:-"]
KNOB = {"id": "pot", "type": "potentiometer", "value": "5k"}
RELAY = {"id": "k", "type": "bare-relay"}
COILED = ["mcu:5V k:COIL1", "k:COIL2 q:C", "q:E mcu:GND", "mcu:D7 r:1", "r:2 q:B", "d:K k:COIL1", "d:A k:COIL2"]                      # a transistor that switches it, and a diode
EYE = {"id": "eye", "type": "phototransistor"}
ANDS = {"id": "g", "type": "74hc00", "size": "74HC08"}
GATED = ["mcu:5V g:VCC", "mcu:GND g:GND", "mcu:D2 g:1A", "mcu:D3 g:1B", "mcu:D2 g:2A", "mcu:D3 g:2B", "g:1Y r:1", "r:2 led:A", "led:C mcu:GND"]         # two gates at the same pins
REGISTER, REGISTERED = {"id": "sr", "type": "74hc595"}, ["mcu:5V sr:VCC", "mcu:GND sr:GND", "mcu:5V sr:SRCLR", "mcu:GND sr:OE", "mcu:D2 sr:SER", "mcu:D3 sr:SRCLK", "mcu:D4 sr:RCLK", *(re.sub(r"mcu:D\d r(.)", r"sr:Q\1 r\1", wire) for wire in SEGMENTED)]          # a digit at seven outputs of a chip
SHIFT, RING = {"id": "ls", "type": "74ahct125"}, {"id": "ring", "type": "neopixel-ring", "count": 8}
SHIFTED = ["mcu:VBUS ls:VCC", "mcu:GND ls:GND", "mcu:VBUS ring:VCC", "mcu:GND ring:GND", "mcu:GP2 ls:1A", "mcu:GND ls:1OE", "ls:1Y ring:DIN"]                         # 3.3 V from a Pico become 5 V for a ring
QWIIC = ["mcu:QWIIC_3V3 air:VIN", "mcu:QWIIC_GND air:GND", "mcu:QWIIC_SDA air:SDA", "mcu:QWIIC_SCL air:SCL"]
R4, SHT, SCREEN, CO2 = {"id": "mcu", "type": "uno-r4-wifi"}, {"id": "sht", "type": "sht40-stemma-qt"}, {"id": "oled", "type": "ssd1306-stemma-qt"}, {"id": "co2", "type": "module", "name": "SparkFun SCD41", "address": "0x62", "ma": 20, "qwiic": 2}
SMALL, INDOOR = {"id": "small", "type": "ssd1306-small-stemma-qt"}, {"id": "air", "type": "bme280-stemma-qt"}            # this display has only one socket
PLUS = {"id": "mcu", "type": "board", "name": "Board with a socket", "logic": 3.3, "gives": {"3V3": 3.3}, "pins": ["3V3 supply", "GND ground", "SDA io", "SCL io", "D5 io"], "qwiic": 1}
chain = lambda *row: ["%s:QWIIC %s:QWIIC" % pair for pair in zip(row, row[1:])]                         # from one to the next
loose = lambda id, plus="mcu:5V", ground="mcu:GND": [plus + " %s:QWIIC_3V3" % id, ground + " %s:QWIIC_GND" % id, "mcu:A4 %s:QWIIC_SDA" % id, "mcu:A5 %s:QWIIC_SCL" % id]            # a cable with a plug at one end only
NINES, DOIT = [{"id": id, "type": "battery", "size": "9V"} for id in ("b1", "b2")], {"id": "mcu", "type": "esp32-devkit-v1"}
SPLIT = ["mcu:GND bb:tn", "b1:- bb:tn", "b2:+ bb:tn", "b1:+ bb:tp", "b2:- bb:bn", "bb:tp amp:VCC", "bb:bn amp:GND", "bb:tn amp:IN1+", "amp:OUT1 bb:30t", "bb:30t amp:IN1-", "bb:30t r:1"]              # one gives 9 V above ground and the other one 9 V below it
OPAMP, WARM = {"id": "amp", "type": "lm358"}, {"id": "t", "type": "tmp36"}
SINGLE = [*(w.replace("bb:bn", "bb:tn") for w in SPLIT if "b2" not in w), "r:2 bb:tn"]              # the same op-amp with one battery
TIMES = ["mcu:5V amp:VCC", "mcu:GND amp:GND", "mcu:5V t:VCC", "mcu:GND t:GND", "t:OUT amp:IN1+", "t:OUT mcu:A1", "amp:OUT1 mcu:A0", "amp:OUT1 r:1", "r:2 amp:IN1-", "r2:1 amp:IN1-", "r2:2 mcu:GND"]              # an amplifier
BIAS = [UNO, OPAMP, CAN, *({"id": id, "type": "resistor", "value": "10k"} for id in ("r", "r2", "r3"))]
BIASED = ["mcu:5V amp:VCC", "mcu:GND amp:GND", "mcu:5V r:1", "r:2 amp:IN1+", "r2:1 amp:IN1+", "r2:2 mcu:GND", "c:+ amp:IN1+", "c:- r3:1", "r3:2 mcu:GND", "amp:OUT1 amp:IN1-", "amp:OUT1 mcu:A0"]              # it follows a signal that stands at half of its supply
MUX = {"id": "mux", "type": "module", "name": "TCA9548A", "address": "0x70", "takes": [3, 5], "ma": 1, "pullups": ["SDA", "SCL"], "pins": ["VIN power", "GND ground", "SDA i2c-sda", "SCL i2c-scl", "SD0 contact", "SC0 contact", "SD1 contact", "SC1 contact"]}
ON_BUS = lambda *ids, sda="mcu:GP4", scl="mcu:GP5": [wire for id in ids for wire in ("mcu:3V3 %s:VIN" % id, "mcu:GND %s:GND" % id, "%s %s:SDA" % (sda, id), "%s %s:SCL" % (scl, id))]
CHIPS = [{"id": id, "type": "module", "name": id, "ma": 20, "pins": ["VCC power", "GND ground", *pins]} for id, *pins in (("lan", "SCLK in", "MOSI in", "MISO out", "CS in"), ("radio", "SCK in", "SDI in", "SDO out", "CSN in"), ("wet", "DO out"), ("hot", "DO out"))]
PLUG = {"id": "j", "type": "module", "name": "Conn 01x02", "pins": ["1 contact", "2 contact"]}
FED = lambda *ids: ["mcu:%s %s:%s" % (own, id, pin) for id in ids for own, pin in (("3V3", "VCC"), ("GND", "GND"))]
FUSED = [UNO, {"id": "psu", "type": "supply", "volts": 12}, {"id": "f", "type": "fuse", "value": "1A"}, {"id": "f2", "type": "fuse", "size": "polyfuse"}]           # for every check a fuse is a wire, also two in a row
BEHIND = [{"id": "psu", "type": "supply", "volts": 9}, {"id": "reg", "type": "module", "name": "LM317", "pins": ["ADJ contact", "OUT contact", "IN contact"]}, R, R2, LED]             # nobody here knows what its OUT gives
HOLDS = ["psu:- mcu:GND", "psu:+ r:1", "r:2 mcu:GP26", "z:K mcu:GP26", "z:A mcu:GND"]

# what is wrong: (parts, wires, field, words of the message), and the same done right: (parts, wires)
GYRO = {"id": "imu", "type": "module", "name": "Motion sensor", "ma": 1, "pins": ["VCC power", "GND ground", "SDA i2c-sda", "SCL i2c-scl"]}
ON_SDA = ["mcu:3V3 imu:VCC", "mcu:GND imu:GND", "mcu:SDA imu:SDA", "mcu:SCL imu:SCL"]
ON_A4 = [*ON_SDA[:2], "mcu:A4 imu:SDA", "mcu:A5 imu:SCL"]
FAULTS = {
    "5 V on a 3.3 V pin": (([PICO], ["mcu:VBUS mcu:GP4"], "wires.0", "5 V reaches GP4"), ([UNO, BUTTON], ["mcu:D2 b:1", "mcu:5V b:2"])),
    "5 V on the lines of a Qwiic socket, on a board whose other pins take it": (([{"id": "mcu", "type": "uno-r4-wifi"}, {"id": "lcd", "type": "lcd1602-i2c"}], ["mcu:5V lcd:VCC", "mcu:GND lcd:GND", "mcu:QWIIC_SDA lcd:SDA", "mcu:QWIIC_SCL lcd:SCL"], "wires.2", "5 V reaches QWIIC_SDA of mcu, which can take 3.6 V"),
                                                                              ([{"id": "mcu", "type": "uno-r4-wifi"}, {"id": "lcd", "type": "lcd1602-i2c"}], ["mcu:5V lcd:VCC", "mcu:GND lcd:GND", "mcu:A4 lcd:SDA", "mcu:A5 lcd:SCL"])),
    "one address in the Qwiic socket of a Feather and beside it": (([{"id": "mcu", "type": "feather-rp2040"}, AIR, {**AIR, "id": "b"}], [*QWIIC, "mcu:3V3 b:VIN", "mcu:GND b:GND", "mcu:SDA b:SDA", "mcu:SCL b:SCL"], "parts.2", "air and b both have the I2C address 0x76"),        # the same pins
                                                                 ([{"id": "mcu", "type": "nano-r4"}, AIR, {**AIR, "id": "b"}], [*QWIIC, "mcu:3V3 b:VIN", "mcu:GND b:GND", "mcu:A4 b:SDA", "mcu:A5 b:SCL"])),           # two buses
    "one address twice in a row of Qwiic cables": (([R4, INDOOR, {"id": "b", "type": "bmp280-stemma-qt"}], chain("mcu", "air", "b"), "parts.2", "air and b both have the I2C address 0x77"), ([R4, INDOOR, {"id": "b", "type": "bmp280-stemma-qt", "address": "0x76"}], chain("mcu", "air", "b"))),
    "5 V at a board of SparkFun, which has the same socket": (([UNO, {**INDOOR, "type": "bme280-qwiic"}], loose("air"), "wires.0", "gets 5 V and takes 3.6 V at most"), ([UNO, INDOOR], loose("air"))),
    "5 V at a module with such a socket that nobody here knows": (([UNO, CO2], loose("co2"), "wires.0", "QWIIC_3V3 of co2 gets 5 V and takes 3.6 V at most"), ([UNO, {**CO2, "name": "Adafruit SCD41"}], loose("co2"))),
    "5 V at the end of a row": (([UNO, SHT, CO2], [*loose("sht"), *chain("sht", "co2")], "wires.5", "QWIIC_3V3 of co2 gets 5 V"), ([UNO, SHT, CO2], [*loose("sht", "mcu:3V3"), *chain("sht", "co2")])),
    "5 V at the pin for the address, which leads to the chip": (([UNO, BREAD, INDOOR], [*loose("air", "bb:tp"), "mcu:5V bb:tp", "bb:tp air:SDO"], "wires.5", "5 V reaches SDO of air, which can take 3.6 V"), ([UNO, BREAD, {**INDOOR, "address": "0x76"}], [*loose("air", ground="bb:tn"), "mcu:GND bb:tn", "bb:tn air:SDO"])),
    "12 V through a fuse": ((FUSED, ["psu:+ f:1", "f:2 f2:1", "f2:2 mcu:D2", "psu:- mcu:GND"], "wires.2", "12 V reaches D2 of mcu"), (FUSED, ["psu:+ f:1", "f:2 f2:1", "f2:2 mcu:VIN", "psu:- mcu:GND"])),
    "a fuse between two voltages": ((FUSED[:3], ["psu:+ f:1", "f:2 mcu:5V", "psu:- mcu:GND"], "parts.2", "f joins two different voltages: + of psu (12 V) and 5V of mcu (5 V). Wire + of psu to VIN of mcu instead"), (FUSED[:3], ["psu:+ mcu:VIN", "psu:- f:1", "f:2 mcu:GND"])),
    "a fuse from plus to ground": ((FUSED[:3], ["psu:+ f:1", "f:2 mcu:GND", "psu:- mcu:GND"], "parts.2", "a short circuit through f: + of psu (12 V) meets"), (FUSED[:3], ["psu:+ f:1", "f:2 mcu:VIN", "psu:- mcu:GND"])),
    "an LED the wrong way round behind a part that nobody knows": ((BEHIND, ["psu:+ reg:IN", "reg:OUT r:1", "r:2 led:C", "led:A psu:-", "reg:OUT r2:1", "r2:2 psu:-"], "wires.3", "led is the wrong way round: its A goes to plus"),
                                                                   (BEHIND, ["psu:+ reg:IN", "reg:OUT r:1", "r:2 led:A", "led:C psu:-", "reg:OUT r2:1", "r2:2 psu:-"])),
    "5 V through a button": (([PICO, BUTTON], ["mcu:GP4 b:1", "mcu:VBUS b:2"], "wires.0", "comes through b"), ([PICO, BUTTON], ["mcu:GP4 b:1", "mcu:3V3 b:2"])),
    "5 V pull-up at a button": (([PICO, BUTTON, R], ["mcu:VBUS r:1", "r:2 mcu:GP4", "mcu:GP4 b:1", "b:2 mcu:GND"], "wires.1", "5 V reaches GP4"), ([PICO, BUTTON, R], ["mcu:3V3 r:1", "r:2 mcu:GP4", "mcu:GP4 b:1", "b:2 mcu:GND"])),
    "5 V from a sensor": (([PICO, SENSOR], FAR + ["far:ECHO mcu:GP2"], "wires.3", "5 V reaches GP2"),
                          ([PICO, SENSOR, R, R2], FAR + ["far:ECHO r:1", "r:2 mcu:GP2", "mcu:GP2 r2:1", "r2:2 mcu:GND"])),
    "5 V from a sensor through a switch": (([PICO, SENSOR, SWITCH], FAR + ["far:ECHO s:COM", "s:1 mcu:GP2"], "wires.4", "ECHO of far comes through s"),
                                           ([PICO, {**SENSOR, "logic": 3.3}, SWITCH], FAR + ["far:ECHO s:COM", "s:1 mcu:GP2"])),
    "5 V from a knob at a pin that only takes it while it doesn't measure": (([BLACK, KNOB], ["mcu:5V pot:VCC", "mcu:GND pot:GND", "pot:OUT mcu:PA1"], "wires.2", "5 V reaches PA1 of mcu, which can take 3.6 V while it measures: 5V of mcu comes through pot. Use 3V3 of mcu instead"),
                                                                             ([BLACK, KNOB], ["mcu:3V3 pot:VCC", "mcu:GND pot:GND", "pot:OUT mcu:PA1"])),
    "the same from a light sensor": (([BLACK, LIGHT], ["mcu:5V sun:VCC", "mcu:GND sun:GND", "sun:OUT mcu:PA1"], "wires.0", "sun runs on 5 V and puts that on PA1 of mcu, which can take 3.6 V while it measures. Power it from 3.3 V instead"), ([BLACK, LIGHT], ["mcu:3V3 sun:VCC", "mcu:GND sun:GND", "sun:OUT mcu:PA1"])),
    "the same from a phototransistor": (([BLACK, {"id": "q", "type": "phototransistor"}, {**R, "value": "10k"}], ["mcu:5V q:C", "q:E mcu:PA1", "q:E r:1", "r:2 mcu:GND"], "wires.1", "5 V reaches PA1 of mcu, which can take 3.6 V while it measures"), ([BLACK, {"id": "q", "type": "phototransistor"}, {**R, "value": "10k"}], ["mcu:3V3 q:C", "q:E mcu:PA1", "q:E r:1", "r:2 mcu:GND"])),
    "the same from a battery behind its switch, over two resistors": (([BLACK, FROM(8.4), SWITCH, {**R, "value": "10k"}, {**R2, "value": "10k"}], HALVED, "wires.3", "4.2 V reaches PA1 of mcu, which can take 3.6 V while it measures"), ([BLACK, FROM(8.4), SWITCH, {**R, "value": "22k"}, {**R2, "value": "10k"}], HALVED)),
    "the same at a pin with a D in its name": (([NUCLEO, FROM(8.4), SWITCH, {**R, "value": "10k"}, {**R2, "value": "10k"}], [wire.replace("PA1", "D11") for wire in HALVED], "wires.3", "4.2 V reaches D11 of mcu, which can take 3.6 V while it measures"), ([NUCLEO, KNOB], ["mcu:3V3 pot:VCC", "mcu:GND pot:GND", "pot:OUT mcu:D11"])),
    "5 V at a contact that is joined with one that doesn't take it": (([SMALL32, SENSOR], ["mcu:5V far:VCC", "mcu:GND far:GND", "mcu:D9 far:TRIG", "far:ECHO mcu:D4"], "wires.3", "5 V reaches D4 of mcu, which can take 3.6 V"), ([SMALL32, SENSOR], ["mcu:5V far:VCC", "mcu:GND far:GND", "mcu:D9 far:TRIG", "far:ECHO mcu:D5"])),
    "two contacts of a board that are one pin": (([SMALL32, AIR, BUTTON], [*AT_A4, "mcu:D4 b:1", "b:2 mcu:GND"], "wires.4", "A4 of mcu (joined with D4) is already used by SDA of air"), ([SMALL32, AIR, BUTTON], [*AT_A4, "mcu:D6 b:1", "b:2 mcu:GND"])),
    "5 V from a sensor behind a power switch": (([PICO, SENSOR, SWITCH], SWITCHED + ["far:ECHO mcu:GP2"], "wires.4", "5 V reaches GP2"),
                                                ([PICO, SENSOR, SWITCH, R, R2], SWITCHED + ["far:ECHO r:1", "r:2 mcu:GP2", "mcu:GP2 r2:1", "r2:2 mcu:GND"])),
    "5 V through two resistors in a row": (([PICO, R, R2], ["mcu:VBUS r:1", "r:2 r2:1", "r2:2 mcu:GP4"], "wires.2", "comes through r and r2"), ([PICO, R, R2], ["mcu:3V3 r:1", "r:2 r2:1", "r2:2 mcu:GP4"])),
    "5 V through a resistor beside 3.3 V": (([PICO, OLED, R], I2C + ["mcu:VBUS r:1", "r:2 oled:SDA"], "wires.2", "5 V reaches GP4"), ([PICO, OLED, R], I2C + ["mcu:3V3 r:1", "r:2 oled:SDA"])),
    "5 V from a part without power": (([PICO, GAUGE], ["g:OUT mcu:GP2", "g:GND mcu:GND"], "wires.0", "5 V reaches GP2"), ([PICO, {**GAUGE, "logic": 3.3}], ["g:OUT mcu:GP2", "g:GND mcu:GND", "g:VCC mcu:VBUS"])),
    "5 V on a board that isn't in the catalogue": (([OWN, {"id": "psu", "type": "supply"}], ["psu:- mcu:GND", "psu:+ mcu:IO1"], "wires.1", "5 V reaches IO1"),
                                                   ([OWN, {"id": "psu", "type": "supply", "volts": 3.3}, R], ["psu:- mcu:GND", "psu:+ r:1", "r:2 mcu:IO1"])),
    "12 V from a converter": (([PICO, BOOST], ["mcu:VBUS up:IN", "mcu:GND up:GND.1", "up:OUT mcu:GP2"], "wires.2", "12 V reaches GP2 of mcu, which can take 3.6 V: OUT of up is wired to it"),
                              ([PICO, BOOST, {**R, "value": "10k"}, {**R, "id": "r2", "value": "2.2k"}], ["mcu:VBUS up:IN", "mcu:GND up:GND.1", "up:OUT r:1", "r:2 mcu:GP2", "mcu:GP2 r2:1", "r2:2 up:GND.2"])),
    "5 V from pull-ups": (([PICO, OLED], ["mcu:VBUS oled:VCC"] + I2C[1:], "wires.0", "puts that on GP4 and GP5 of mcu"), ([PICO, OLED], I2C)),
    "5 V from pull-ups, and the board gives no 3.3 V": (([CARD, OLED], ["mcu:5VOUT oled:VCC", "mcu:GND oled:GND", "mcu:SDA oled:SDA", "mcu:SCL oled:SCL"], "wires.0", "mcu gives no such voltage, so put a regulator in between"),
                                                       ([CARD, OLED, LDO], ["mcu:5VOUT ldo:IN", "mcu:GND ldo:GND", "ldo:OUT oled:VCC", "ldo:GND oled:GND", "mcu:SDA oled:SDA", "mcu:SCL oled:SCL"])),
    "an output for a motor at a pin": (([PICO, {"id": "drv", "type": "drv8833"}, {"id": "psu", "type": "supply", "volts": 9}], BRIDGE + ["drv:AOUT1 mcu:GP5"], "wires.4", "9 V reaches GP5 of mcu, which can take 3.6 V: AOUT1 of drv sends it. Take that wire out"),
                                       ([PICO, {"id": "drv", "type": "drv8833"}, {"id": "psu", "type": "supply", "volts": 9}, {"id": "m", "type": "dc-motor"}], BRIDGE + ["drv:AOUT1 m:+", "drv:AOUT2 m:-"])),
    "5 V from pull-ups on another sensor": (([UNO, OLED, {**AIR, "type": "bme280-6pin"}], ["mcu:5V oled:VCC"] + TWO, "wires.0", "puts that on SDA and SCL of air"), ([UNO, OLED, {**AIR, "type": "bme280-6pin"}], ["mcu:3V3 oled:VCC"] + TWO)),
    "3.3 V from pull-ups on a board that works at 1.8 V": (([H4, OLED], ["mcu:3V3 oled:VCC", "mcu:GND oled:GND", "mcu:GPIO26 oled:SDA", "mcu:GPIO27 oled:SCL"], "wires.2", "3.3 V reaches GPIO26 of mcu, which can take 2.1 V"),
                                                           ([H4, {**AIR, "type": "bme280-6pin"}], ["mcu:VIO air:VCC", "mcu:GND air:GND", "mcu:GPIO26 air:SDA", "mcu:GPIO27 air:SCL"])),
    "two microphones on the same channel": (([PICO, *EARS], STEREO + ["mcu:GND two:LR"], "wires.9", "GP12 of mcu is already used by SD of mic"), ([PICO, *EARS], STEREO + ["mcu:3V3 two:LR"])),
    "power to ground at the second 3.3 V of a board": (([{"id": "mcu", "type": "feather-rp2040"}, AIR], [*QWIIC, "mcu:QWIIC_3V3 air:GND"], "wires.4", "short circuit"), ([{"id": "mcu", "type": "feather-rp2040"}, AIR], QWIIC)),          # and not at the cable
    "power to ground": (([UNO, BREAD], ["mcu:5V bb:3t.j", "mcu:GND bb:3t.i"], "wires.1", "short circuit"), ([UNO, BREAD], ["mcu:5V bb:3t.j", "mcu:GND bb:4t.i"])),
    "one pin for two": (([PICO, BUTTON, LED, R], ["mcu:GP6 b:1", "mcu:GND b:2", "mcu:GP6 r:1", "r:2 led:A", "led:C mcu:GND"], "wires.3", "GP6 of mcu is already used by 1 of b"),
                        ([PICO, BUTTON, LED, R], ["mcu:GP6 b:1", "mcu:GND b:2", "mcu:GP7 r:1", "r:2 led:A", "led:C mcu:GND"])),
    "one pin for two outputs, but not on an SPI bus": (([PICO, PLUG, *CHIPS[2:]], [*FED("wet", "hot"), "mcu:GP5 j:1", "mcu:GP5 wet:DO", "mcu:GP5 hot:DO"], "wires.6", "GP5 of mcu is already used by DO of wet"),
                                                       ([PICO, *CHIPS[:2]], FED("lan", "radio") + ["mcu:GP18 lan:SCLK", "mcu:GP18 radio:SCK", "mcu:GP19 lan:MOSI", "mcu:GP19 radio:SDI", "mcu:GP16 lan:MISO", "mcu:GP16 radio:SDO", "mcu:GP17 lan:CS", "mcu:GP15 radio:CSN"])),
    "too many volts for a regulator": (([FROM(24), LOW, CAN, PUMP], FEEDS + ["c:+ reg:OUT", "c:- reg:GND"], "wires.0", "IN of reg gets 24 V and takes 15 V at most"), ([FROM(5), LOW, CAN, PUMP], FEEDS + ["c:+ reg:OUT", "c:- reg:GND"])),
    "an LM317 with the wrong resistor": (([FROM(12), ADJ, {**R, "value": "240"}, {**R2, "value": "680"}], SETS, "parts.1", "reg gives 4.79 V and not 9 V: that follows from 240 ohms between OUT and ADJ and 680 ohms between ADJ and ground. Take 1.5k"),
                                         ([FROM(12), ADJ, {**R, "value": "240"}, {**R2, "value": "1.5k"}], SETS)),
    "an LM317 with only one resistor": (([FROM(12), ADJ, {**R, "value": "240"}, {**R2, "value": "1.5k"}], SETS[:3] + ["r2:1 reg:OUT", "r2:2 psu:-"], "parts.1", "reg has no resistor from ADJ to ground, so nearly all that comes in goes out again. Put 1.5k there"),
                                        ([FROM(12), ADJ, {**R, "value": "240"}, {**KNOB, "type": "trimmer"}], SETS[:3] + ["pot:OUT reg:ADJ", "pot:GND psu:-"])),                # one that is turned has only two wires there
    "a bare relay at a pin": (([UNO, RELAY], ["mcu:D7 k:COIL1", "k:COIL2 mcu:GND"], "wires.0", "D7 of mcu is far too weak for k"), ([UNO, RELAY, NPN, R, DIODE], COILED)),
    "too many volts for a relay": (([UNO, FROM(12), RELAY, NPN, R, DIODE], ["psu:+ k:COIL1", "psu:- mcu:GND", *COILED[1:]], "parts.2", "The coil of k gets 12 V and takes 6 V at most"),
                                   ([UNO, FROM(12), {**RELAY, "volts": 12}, NPN, R, DIODE], ["psu:+ k:COIL1", "psu:- mcu:GND", *COILED[1:]])),
    "too many volts for an op-amp": (([FROM(9), {**OPAMP, "size": "MCP6002"}], ["psu:+ amp:VCC", "psu:- amp:GND"], "wires.0", "VCC of amp gets 9 V and takes 6 V at most"), ([UNO, OPAMP, WARM, R, R2], TIMES)),                # its input is no second user of A1
    "5 V at a signal of a module for 3.3 V": (([UNO, {**RADIO, "id": "rel", "takes": [4.5, 5.5], "logic": 3.3, "pins": ["VCC power", "GND ground", "IN1 contact", "COM contact"]}, FROM(12)], ["mcu:5V rel:VCC", "mcu:GND rel:GND", "mcu:D2 rel:IN1", "psu:- mcu:GND"], "wires.2", "5 V reaches IN1 of rel, which can take 3.6 V"),
                                              ([PICO, {**RADIO, "id": "rel", "takes": [4.5, 5.5], "logic": 3.3, "pins": ["VCC power", "GND ground", "IN1 contact", "COM contact"]}, FROM(12)], ["mcu:VBUS rel:VCC", "mcu:GND rel:GND", "mcu:GP2 rel:IN1", "psu:- mcu:GND", "psu:+ rel:COM"])),            # its contact takes what it switches
    "two outputs on one wire": (([UNO, ANDS, R, LED], [*GATED, "mcu:D4 g:3A", "mcu:D3 g:3B", "g:3Y g:1Y"], "wires.11", "1Y of g and 3Y of g are joined"), ([UNO, ANDS, R, LED], [*GATED, "g:2Y g:1Y"])),                # two that do the same help each other
    "an output at ground": (([UNO, ANDS, R, LED], [*GATED, "mcu:GND g:4Y"], "wires.9", "4Y of g is an output and is wired to GND of mcu"), ([UNO, ANDS, R, LED], [*GATED, "mcu:GND g:4A", "mcu:GND g:4B"])),
    "I2C through a chip that only sends": (([PICO, SHIFT, OLED], [*SHIFTED[:2], "mcu:VBUS oled:VCC", "mcu:GND oled:GND", "mcu:GP4 ls:1A", "mcu:GND ls:1OE", "ls:1Y oled:SDA", "mcu:GP5 oled:SCL"], "wires.6", "1Y of ls only sends, and SDA goes both ways. So oled can never answer"), ([PICO, SHIFT, RING], SHIFTED)),
    "two outputs that are always on": (([PICO, SHIFT, RING], [*SHIFTED, "mcu:GP3 ls:2A", "mcu:GP5 ls:2OE", "ls:2Y ring:DIN"], "wires.9", "1Y of ls and 2Y of ls are joined"), ([PICO, SHIFT, RING], [*SHIFTED[:5], "mcu:GP4 ls:1OE", SHIFTED[6], "mcu:GP3 ls:2A", "mcu:GP5 ls:2OE", "ls:2Y ring:DIN"])),                # with an OE each they can take turns
    "a phototransistor the wrong way round": (([UNO, EYE, R], ["mcu:5V eye:E", "eye:C mcu:A0", "r:1 eye:C", "r:2 mcu:GND"], "parts.1", "eye is the wrong way round: its E gets 5 V"), ([UNO, EYE, R], ["mcu:5V r:1", "r:2 eye:C", "eye:C mcu:A0", "eye:E mcu:GND"])),
    "a knob with one end left out": (([UNO, KNOB], ["mcu:5V pot:VCC", "pot:OUT mcu:A0"], "parts.1", "GND of pot isn't connected, so A0 of mcu reads the same wherever pot stands. Wire it to ground"), ([UNO, KNOB, R], ["mcu:5V r:1", "r:2 mcu:A0", "pot:OUT mcu:A0", "pot:GND mcu:GND"])),          # below a resistor one end is enough
    "a knob with its tap at ground": (([UNO, KNOB], ["mcu:5V pot:VCC", "mcu:GND pot:GND", "pot:OUT mcu:GND"], "wires.2", "Turned all the way, pot joins 5V of mcu and GND of mcu: a short circuit"), ([UNO, KNOB], ["mcu:GND pot:VCC", "mcu:5V pot:GND", "pot:OUT mcu:A0"])),          # the other way round it only turns the other way
    "a knob with its tap at ground behind switches": (([UNO, KNOB, SWITCH, BUTTON], ["mcu:5V s:COM", "s:1 pot:VCC", "pot:OUT b:1", "b:2 mcu:GND"], "wires.2", "Turned all the way, pot joins 5V of mcu and GND of mcu through s and b: a short circuit"),
                                                      ([UNO, BREAD, KNOB, SWITCH, R], ["mcu:5V s:1", "mcu:GND bb:tn", "bb:tn s:2", "s:COM bb:9t", "bb:9t pot:VCC", "bb:9t pot:OUT", "pot:GND r:1", "r:2 bb:tn"])),          # a switch is never at both sides
    "9 V at a pin that gives the 5 V of USB without it": (([DOIT, NINES[0], SENSOR], ["b1:+ mcu:VIN", "b1:- mcu:GND", "mcu:VIN far:VCC", "far:GND mcu:GND", "mcu:D13 far:TRIG"], "wires.2", "VCC of far gets 9 V and takes 5.5 V at most"),
                                                         ([DOIT, SENSOR], ["mcu:VIN far:VCC", "far:GND mcu:GND", "mcu:D13 far:TRIG"])),
    "two batteries in a row": (([UNO, *NINES], ["b1:- mcu:GND", "b1:+ b2:-", "b2:+ mcu:VIN"], "wires.2", "VIN of mcu gets 18 V and takes 12 V at most"), ([UNO, *NINES, R, LED], ["b1:- mcu:GND", "b1:+ b2:-", "b2:+ r:1", "r:2 led:A", "led:C mcu:GND"])),
    "less than 0 V at a pin": (([UNO, BREAD, *NINES, {**OPAMP, "size": "TL072", "on": "bb"}, {**R, "value": "10k"}], [*SPLIT, "r:2 mcu:A0"], "wires.11", "A0 of mcu can get down to -9 V: OUT1 of amp comes through r. It takes no less than 0 V, and that can destroy it. Put a Schottky diode"),
                               ([UNO, BREAD, *NINES, {**OPAMP, "size": "TL072", "on": "bb"}, {**R, "value": "18k"}, {**R2, "value": "10k"}, {**R, "id": "r3", "value": "22k"}], [*SPLIT, "r:2 bb:25t", "bb:25t mcu:A0", "r2:1 bb:25t", "r2:2 mcu:5V", "r3:1 bb:25t", "r3:2 bb:tn"])),         # three resistors make 0 to 5 V out of that
    "too many volts at a knob": (([PICO, KNOB, {**R, "value": "1k"}], ["mcu:VBUS r:1", "r:2 pot:VCC", "mcu:GND pot:GND", "pot:OUT mcu:GP26"], "wires.3", "4.17 V reaches GP26 of mcu, which can take 3.6 V: VBUS of mcu comes through r and pot"), ([PICO, KNOB, {**R, "value": "4.7k"}], ["mcu:VBUS r:1", "r:2 pot:VCC", "mcu:GND pot:GND", "pot:OUT mcu:GP26"])),
    "a motor at a pin": (([UNO, FAN], ["mcu:D7 fan:+", "fan:- mcu:GND"], "wires.0", "D7 of mcu is far too weak for fan and can burn out. Put a DRV8833 or a transistor with a diode in between"), ([PICO, NPN, FAN, DIODE, R], DRIVEN)),
    "a relay at an output of a chip": (([UNO, ANDS, RELAY], [*GATED[:4], "g:1Y k:COIL1", "k:COIL2 mcu:GND"], "wires.4", "1Y of g gives 25 mA at most, which is far too weak for k"), ([UNO, ANDS, RELAY, NPN, R, DIODE], [*GATED[:4], *(w.replace("mcu:D7", "g:1Y") for w in COILED)])),
    "5 V at a chip that runs on 3.3 V": (([UNO, ANDS, R, LED], ["mcu:3V3 g:VCC", *GATED[1:]], "wires.2", "5 V reaches 1A of g, which can take 3.8 V"), ([PICO, ANDS, R, LED], [w.replace("5V", "3V3").replace("mcu:D", "mcu:GP") for w in GATED])),
    "no common ground": (([PICO, OLED], I2C[:1] + I2C[2:], "parts.1", "no common ground"), ([PICO, OLED], I2C)),
    "no common ground behind a relay": (([PICO, *TANK, {**SENSOR, "logic": 3.3}], FILL + ["rel:NO far:VCC", "far:GND psu:-", "far:ECHO mcu:GP2"], "wires.5", "no common ground"),
                                        ([PICO, *TANK, PUMP], FILL + ["rel:NO pump:+", "pump:- psu:-"])),                                       # what it switches has a circuit of its own
    "a battery that goes around the protection of its charger": (([PICO, CHARGER, CELL, DIODE], CHARGED[:4] + ["cell:- mcu:GND"], "wires.4", "- of cell belongs to BAT- of chg, not to ground"), ([PICO, CHARGER, CELL, DIODE], CHARGED)),
    "a charger whose protection is bridged": (([PICO, CHARGER, CELL, DIODE], CHARGED + ["cell:- mcu:GND"], "wires.4", "BAT- and OUT- of chg are joined"), ([PICO, CHARGER, CELL, DIODE], CHARGED)),
    "a battery at the 5 V that come from USB": (([MINI_C3, CHARGER], ["chg:OUT+ mcu:5V", "chg:OUT- mcu:GND"], "wires.0", "still works with 3.4 V, a Schottky diode (type diode), A at OUT+ of chg and K at 5V of mcu"), ([MINI_C3, CHARGER, DIODE], ["chg:OUT+ d:A", "d:K mcu:5V", "chg:OUT- mcu:GND"])),
    "a battery beside the pin for it": (([PICO, CHARGER], ["chg:OUT+ mcu:VBUS", "chg:OUT- mcu:GND"], "wires.0", "Wire OUT+ of chg to A of a Schottky diode (type diode), and K of that to VSYS of mcu"), ([PICO, CHARGER, DIODE], CHARGED[:3])),
    "a diode the wrong way round": (([PICO, CELL, DIODE], ["cell:+ d:K", "d:A mcu:VSYS", "cell:- mcu:GND"], "wires.1", "d is the wrong way round"), ([PICO, CELL, SWITCH, DIODE], GUARDED)),
    "a battery at the 5 V of a board with a charger": (([BREAD, XIAO, CELL], ["cell:+ mcu:5V", "cell:- mcu:GND"], "wires.0", "Wire + of cell to BAT+ of mcu instead"), ([BREAD, XIAO, CELL], IN_SOCKET)),       # pads on its back
    "a battery the wrong way round in its socket": (([MKR, CELL], ["cell:+ mcu:BAT-", "cell:- mcu:BAT+"], "wires.1", "BAT+ of mcu is wired to - of cell, which is at -3.7 V. Power is the wrong way round, and that can destroy it"), ([MKR, CELL], IN_SOCKET)),
    "one of the two wires in the plug of a battery": (([MKR, CELL], IN_SOCKET[:1], "parts.1", "Wire - of cell to BAT- of mcu"), ([MKR, CELL], IN_SOCKET)),
    "12 V on a pin that gives 5 V": (([MINI_C3, {**CELL, "volts": 12}], ["cell:+ mcu:5V", "cell:- mcu:GND"], "wires.0", "(5 V). Put a converter to 5 V in between"), ([UNO, {**CELL, "volts": 12}], ["cell:+ mcu:VIN", "cell:- mcu:GND"])),
    "SDA and SCL swapped": (([PICO, OLED], I2C[:2] + ["mcu:GP5 oled:SDA", "mcu:GP4 oled:SCL"], "wires.3", "are swapped"), ([PICO, OLED], I2C)),
    "two equal addresses": (([PICO, OLED, {**OLED, "id": "two"}], I2C + [w.replace("oled", "two") for w in I2C], "parts.2", "address 0x3C"),
                            ([PICO, OLED, {**OLED, "id": "two", "address": "0x3D"}], I2C + [w.replace("oled", "two") for w in I2C])),
    "two addresses that nothing on the parts can change": (([PICO, SHT, {**SHT, "id": "b"}], ON_BUS("sht", "b"), "parts.2", "sht and b both have the I2C address 0x44, so neither can be reached. It is fixed in b, so give b other pins, if mcu has a second I2C bus, or put an I2C multiplexer such as a TCA9548A in between"),
                                                           ([PICO, MUX, SHT, {**SHT, "id": "b"}], [*ON_BUS("mux"), *ON_BUS("sht", sda="mux:SD0", scl="mux:SC0"), *ON_BUS("b", sda="mux:SD1", scl="mux:SC1")])),
    "two addresses that belong to the version of the chip": (([PICO, {"id": "a", "type": "sht40"}, {"id": "b", "type": "sht40"}], ON_BUS("a", "b"), "parts.2", "It is fixed in b (SHT40-BD1B has 0x45 and SHT40-CD1B has 0x46), so give b other pins"),
                                                             ([PICO, {"id": "a", "type": "sht40"}, {"id": "b", "type": "sht40"}], [*ON_BUS("a"), *ON_BUS("b", sda="mcu:GP6", scl="mcu:GP7")])),
    "two addresses that the program can change": (([PICO, {"id": "a", "type": "vl53l0x"}, {"id": "b", "type": "vl53l0x"}], ON_BUS("a", "b"), "parts.2", "Wire XSHUT of b to a pin of its own on mcu. Then the program can give a another one while b is off"),
                                                  ([PICO, {"id": "a", "type": "vl53l0x"}, {"id": "b", "type": "vl53l0x"}], [*ON_BUS("a", "b"), "mcu:GP6 b:XSHUT"])),
    "the address of a chip on the board": (([{"id": "mcu", "type": "nano-rp2040-connect"}, {**GYRO, "address": "0x6A"}], ON_A4, "parts.1", "mcu's motion sensor and imu both have the I2C address 0x6A, so neither can be reached. Give imu another one, if it has a jumper for that. Else give imu other pins"),
                                           ([{"id": "mcu", "type": "nano-rp2040-connect"}, {**GYRO, "address": "0x6B"}], ON_A4)),
    "LED backwards": (([PICO, LED, R], ["mcu:GP6 led:C", "led:A r:1", "r:2 mcu:GND"], "wires.1", "wrong way round"), ([PICO, LED, R], ["mcu:GP6 led:A", "led:C r:1", "r:2 mcu:GND"])),
    "loudspeaker straight on a pin": (([PICO, SPEAKER], ["mcu:GP2 voice:+", "mcu:GND voice:-"], "wires.0", "Put a max98357a in between"), ([PICO, AMP, SPEAKER], SOUND)),
    "loudspeaker on ground": (([PICO, AMP, SPEAKER], SOUND + ["voice:- mcu:GND"], "wires.6", "- of amp is wired to GND of mcu"),
                              ([PICO, AMP, SPEAKER, MIC], SOUND + ["amp:LRC mic:WS", "amp:BCLK mic:SCK", "mcu:GP13 mic:SD", "mcu:3V3 mic:VDD", "mcu:GND mic:GND", "mcu:GND mic:LR"])),     # they share the clocks
    "supply on a data line": (([PICO, OLED], I2C[:2] + ["mcu:3V3 oled:SDA", "mcu:GP5 oled:SCL"], "wires.2", "nothing can be sent"), ([PICO, OLED], I2C)),
    "button along the strips": (([BREAD, PICO, {**BUTTON, "on": "bb:10t.j"}], ["mcu:GP4 b:1", "mcu:GND b:2"], "parts.2.on", "1 and 2 of b share a strip"),
                                ([BREAD, PICO, {**BUTTON, "on": "bb:10t.f", "turn": 90}], ["mcu:GP4 b:1", "mcu:GND b:2"])),
    "chip in one half of the breadboard": (([BREAD, UNO, {**CHIP, "on": "bb:9b.a"}], TIMER, "parts.2.on", "1 and 8; 2 and 7; 3 and 6; 4 and 5 of timer share a strip"), ([BREAD, UNO, CHIP], TIMER)),
    "button that is bridged": (([PICO, BUTTON], ["mcu:GND b:1", "mcu:GND b:2"], "parts.1", "b does nothing"), ([PICO, BUTTON], ["mcu:GP4 b:1", "mcu:GND b:2"])),
    "an electrolytic capacitor the wrong way round": (([UNO, CAN], ["mcu:5V c:-", "mcu:GND c:+"], "parts.1", "c is the wrong way round: its - gets 5 V (5V of mcu), and its + 0 V (GND of mcu). An electrolytic capacitor can burst"),
                                                        ([UNO, CAN, DISC, {**DISC, "id": "l"}], ["mcu:5V c:+", "mcu:GND c:-", "mcu:5V k:1", "mcu:GND k:2", "mcu:5V l:2", "mcu:GND l:1"])),        # a ceramic one works either way
    "a capacitor for too few volts": (([FROM(24), DIODE, {"id": "c", "type": "capacitor", "name": "470uF 16V"}], ["psu:+ d:A", "d:K c:+", "c:- psu:-"], "parts.2", "c gets 23.7 V (+ of psu) and can take 16. An electrolytic capacitor can burst that way. Take one for 35 V or more, with 35V in its name"),
                                      ([FROM(24), DIODE, {"id": "c", "type": "capacitor", "name": "470uF 35V"}], ["psu:+ d:A", "d:K c:+", "c:- psu:-"])),
    "the capacitor of an NE555, which gets two thirds of the supply": tuple(([{**part, "volts": volts} if part["id"] == "psu" else {**part, "name": "10uF 6.3V"} if part["id"] == "c" else part for part in BLINK], BLINKS, *says)
                                                                            for volts, *says in ((12, "parts.5", "c gets 8 V (+ of psu) and can take 6.3"), (9,))),
    "an electrolytic capacitor the wrong way round behind a resistor": ((BLINK, swapped(BLINKS, "c:+", "c:-"), "parts.5", "its - gets 9 V (+ of psu)"), (BLINK, BLINKS)),
    "an electrolytic capacitor the wrong way round between two resistors": (([BLINK[0], CAN, R, R2], ["psu:+ r:1", "r:2 c:-", "psu:- r2:1", "r2:2 c:+"], "parts.1", "c is the wrong way round: its - gets 9 V (+ of psu), and its + 0 V (- of psu)"), (TWINS, TWIN)),       # what a transistor does there doesn't stay
    "an electrolytic capacitor the wrong way round at an op-amp": ((BIAS, swapped(BIASED, "c:+", "c:-"), "parts.2", "c is the wrong way round: its - gets 2.5 V (5V of mcu), and its + 0 V (GND of mcu)"), (BIAS, BIASED)),         # an input only listens
    "an electrolytic capacitor the wrong way round at a base": ((TWINS, TURNED, "parts.3", "c is the wrong way round: its + is at B of p and stays near 0 V, and its - gets 7.2 V at times"),
                                                                (PNP_TWINS, swapped(swapped(swapped(TURNED, "psu:+", "psu:-"), "led:A", "led:C"), "two:A", "two:C"))),
    "an electrolytic capacitor between 5 V and a signal": (([UNO, CAN], ["mcu:5V c:-", "mcu:D2 c:+"], "parts.1", "and its + at times 0 V (D2 of mcu)"), ([UNO, CAN], ["mcu:5V c:+", "mcu:3V3 c:-"])),
    "a diode from plus to ground": (([UNO, DIODE], ["mcu:5V d:A", "d:K mcu:GND"], "parts.1", "a short circuit: the current from 5V of mcu goes through d from A to K and on to GND of mcu"), ([UNO, DIODE], ["mcu:5V d:K", "d:A mcu:GND"])),
    "a zener diode for too many volts": (([*HELD[:3], {**HELD[3], "volts": 5.1}], HOLDS, "wires.2", "5.1 V reaches GP26 of mcu, which can take 3.6 V: + of psu comes through r. z holds it there. Take a zener diode of 3.3 V instead"), (HELD, HOLDS)),
    "a zener diode with more current than it can hold": (([*HELD[:2], {**R, "value": "470"}, HELD[3]], HOLDS, "wires.2", "3.86 V reaches GP26 of mcu, which can take 3.6 V: + of psu comes through r. With so much current z can't hold it any lower. Use a larger resistor, such as 1.8k"),
                                                         ([*HELD[:2], R, HELD[3]], HOLDS)),
    "a zener diode the wrong way round": ((HELD, swapped(HOLDS, "z:A", "z:K"), "parts.3", "z is the wrong way round: its A gets 12 V (+ of psu), and its K 0 V"),
                                           ([UNO, *HELD[1:], {**HELD[3], "id": "y"}], [*HOLDS[:2], "r:2 mcu:A0", "z:K mcu:A0", "z:A y:A", "y:K mcu:GND"])),         # of two against each other one is always turned
    "a zener diode without a resistor": (([UNO, HELD[3]], ["mcu:5V z:K", "z:A mcu:GND"], "parts.1", "z has no resistor between its K and 5V of mcu. It can't hold 5 V at 3.3 V, gets hot and burns out. Put 390 ohms in between"),
                                          ([UNO, {**AIR, "type": "bme280-6pin"}, *HELD[2:]], ["mcu:3V3 air:VCC", "mcu:GND air:GND", "mcu:A4 air:SDA", "mcu:A5 air:SCL", "mcu:5V r:1", "r:2 air:SDA", "z:K air:SDA", "z:A mcu:GND"])),         # a board only ever pulls that line low
    "a diode beside a motor the wrong way round": (([PICO, NPN, FAN, DIODE, R], swapped(DRIVEN, "d:A", "d:K"), "parts.3", "a short circuit"), ([PICO, NPN, FAN, DIODE, R], DRIVEN)),
    "a transistor with nothing to switch": (([PICO, NPN, R], [*DRIVEN[:3], "q:C mcu:VBUS"], "parts.1", "q joins VBUS of mcu and GND of mcu when it closes: a short circuit"), ([PICO, NPN, R, FAN, DIODE], DRIVEN)),
    "C and E swapped beside a supply below ground": (([PICO, *NINES, NPN, FAN, R, R2], ["b1:- mcu:GND", "b2:+ mcu:GND", "b2:- r2:1", "r2:2 mcu:GND", "b1:+ fan:+", "fan:- q:E", "q:C mcu:GND", "mcu:GP2 r:1", "r:2 q:B"], "parts.3", "q is the wrong way round"),
                                                     ([PICO, NINES[1], NPN, {**NPN, "id": "p"}, R, R2, {**R, "id": "r3"}], ["b2:+ mcu:GND", "q:C mcu:GND", "mcu:GND r:1", "r:2 q:B", "q:E p:B", "mcu:GND r3:1", "r3:2 p:C", "p:E r2:1", "r2:2 b2:-"])),      # one that has its E below ground
    "C and E swapped": (([PICO, NPN, FAN, R], swapped(DRIVEN[:5], "q:C", "q:E"), "parts.1", "q is the wrong way round"), ([PICO, {**NPN, "size": "BC327"}, FAN, R, DIODE], [*DRIVEN[:2], "q:E mcu:3V3", "q:C fan:+", "fan:- mcu:GND", "d:K fan:+", "d:A fan:-"])),        # a PNP one is at plus
    "D and S swapped": (([PICO, GATE, TANK[1], PUMP, R], swapped(PUMPED, "q:D", "q:S"), "parts.1", "the current goes through it all the time"), ([PICO, GATE, TANK[1], PUMP, R], PUMPED)),
    "no common ground behind a MOSFET": (([PICO, GATE, TANK[1], PUMP, R], [w.replace("mcu:GND", "q:S") for w in PUMPED if w != "psu:- mcu:GND"], "wires.3", "psu has no common ground with mcu"), ([PICO, GATE, TANK[1], PUMP, R], PUMPED)),
    "a switch and a button from plus to ground": (([UNO, SWITCH, BUTTON], ["mcu:5V s:COM", "s:2 b:1", "b:2 mcu:GND"], "parts.1", "s joins 5V of mcu and GND of mcu when it and b close: a short circuit"),
                                                  ([UNO, NPN, {**NPN, "id": "p", "size": "2N3906"}, R, R2], ["mcu:5V p:E", "p:C q:C", "q:E mcu:GND", "mcu:D3 r:1", "r:2 q:B", "mcu:D4 r2:1", "r2:2 p:B"])),          # two transistors can take turns
    "a timer that joins plus and ground": ((BLINK, [*BLINKS, "t:DISCH psu:+"], "parts.1", "t joins + of psu and - of psu when it closes"), (BLINK, BLINKS)),
    "knob on a digital pin": (([PICO, {"id": "k", "type": "potentiometer"}], ["mcu:3V3 k:VCC", "mcu:GND k:GND", "mcu:GP3 k:OUT"], "wires.2", "can't measure"),
                              ([PICO, {"id": "k", "type": "potentiometer"}], ["mcu:3V3 k:VCC", "mcu:GND k:GND", "mcu:GP26 k:OUT"])),
    "5 V from a sensor on a Raspberry Pi": (([PI, SENSOR], [*ON_PI, "far:ECHO mcu:PIN18"], "wires.3", "5 V reaches GPIO24 of mcu, which can take 3.6 V"), ([PI, SENSOR, R, R2], [*ON_PI, "far:ECHO r:1", "r:2 mcu:PIN18", "mcu:PIN18 r2:1", "r2:2 mcu:PIN9"])),
    "a number that could be two pins of a Raspberry Pi": (([PI, BUTTON], ["mcu:17 b:1", "mcu:GND b:2"], "wires.0.from", "Write GPIO17 or PIN17 for the one with that number in its header, which is 3V3"), ([PI, BUTTON], ["mcu:PIN11 b:1", "mcu:GND b:2"])),
    "a knob on a Raspberry Pi, which measures no voltage": (([PI, {"id": "k", "type": "potentiometer"}], ["mcu:3V3 k:VCC", "mcu:GND k:GND", "mcu:GPIO17 k:OUT"], "wires.2", "and no other pin there can. Put an ADS1115 in between"),
                                                             ([PI, {"id": "k", "type": "potentiometer"}, {"id": "adc", "type": "ads1115"}], ["mcu:PIN1 k:VCC", "mcu:PIN6 k:GND", "adc:A0 k:OUT", "mcu:PIN17 adc:VDD", "mcu:PIN9 adc:GND", "mcu:SDA adc:SDA", "mcu:SCL adc:SCL"])),
    "the two clocks of a microphone swapped on a Raspberry Pi": (([PI, MIC], swapped(PI_EAR, "mcu:GPIO18", "mcu:GPIO19"), "wires.2", "SCK and WS of mic are swapped: mcu has SCK on GPIO18 and WS on GPIO19"), ([PI, MIC], PI_EAR)),
    "a 5 V part at the pin of a Nano that gives none": (([{"id": "mcu", "type": "nano-rp2040-connect"}, SENSOR], ["mcu:5V far:VCC", "mcu:GND far:GND"], "wires.0", "VCC of far isn't connected to a supply. VUSB of mcu gives no voltage until you close the solder jumper VUSB"), ([{"id": "mcu", "type": "nano-rp2040-connect"}, SENSOR, {"id": "psu", "type": "supply"}], ["psu:+ far:VCC", "psu:- far:GND", "mcu:GND far:GND"])),
}
CAM = {"id": "mcu", "type": "esp32-cam"}
FTDI = {"id": "ftdi", "type": "module", "name": "USB to serial", "logic": 3.3, "ma": 0, "gives": {"5V": 5}, "pins": ["5V supply", "GND ground", "TXD uart-tx", "RXD uart-rx"]}
UPLOAD = ["ftdi:5V mcu:5V", "ftdi:GND mcu:GND", "ftdi:TXD mcu:U0R", "ftdi:RXD mcu:U0T"]
WARNINGS = {
    "two Qwiic cables for one socket": ([R4, SHT, SCREEN], [*chain("mcu", "sht"), *chain("mcu", "oled")], "wires.4", "mcu has 1 socket for a Qwiic cable, and 2 cables. A part with two sockets passes the bus on, so plug oled into sht instead"),
    "three cables for the two sockets of a sensor": ([R4, SHT, SCREEN, CO2], [*chain("mcu", "sht", "oled"), *chain("sht", "co2")], "wires.8", "sht has 2 sockets for a Qwiic cable, and 3 cables. A part with two sockets passes the bus on, so plug co2 into oled instead"),
    "a board without a USB socket that nothing feeds": ([CAM, BUTTON], ["mcu:GPIO13 b:1", "b:2 mcu:GND"], "parts.0", "mcu has no USB socket, and nothing gives it power. Wire a supply to 5V of it"),
    "a battery that nobody knows at a pin that has to be low": ([CAM, {"id": "psu", "type": "supply"}, {**R, "value": "2M"}, {**R2, "value": "1M"}, {**PLUG, "pins": ["BAT+ contact", "BAT- contact"]}],
                                                                 ["psu:+ mcu:5V", "psu:- mcu:GND", "mcu:GPIO12 r:1", "r:2 j:BAT+", "mcu:GPIO12 r2:1", "r2:2 j:BAT-"], "wires.2", "GPIO12 of mcu must be low at power-up"),
    "a transistor without a resistor whose E gets to ground through a switch": ([UNO, FROM(12), NPN, R, SWITCH], ["psu:- mcu:GND", "mcu:D3 q:B", "q:E s:COM", "s:1 psu:-", "psu:+ r:1", "r:2 q:C"], "parts.2", "q has no resistor between its B and D3 of mcu"),
    "a PNP right behind an NPN": ([UNO, FROM(12), NPN, R, {**NPN, "id": "p", "size": "2N3906"}, R2], ["psu:- mcu:GND", "mcu:D3 r:1", "r:2 q:B", "q:E psu:-", "q:C p:B", "p:E psu:+", "p:C r2:1", "r2:2 psu:-"], "parts.4", "p has no resistor between its B and GND of mcu"),
    "a resistor that gets too hot behind a transistor that another one switches": ([UNO, FROM(12), NPN, {**NPN, "id": "p", "size": "2N3906"}, *({**R, "id": id} for id in ("r", "r2", "r3")), {**R, "id": "load", "value": "100"}],
                                                                                  ["psu:- mcu:GND", "mcu:D3 r:1", "r:2 q:B", "q:E psu:-", "q:C r2:1", "r2:2 p:B", "psu:+ r3:1", "r3:2 p:B", "p:E psu:+", "p:C load:1", "load:2 psu:-"], "parts.7", "load turns about 1.4 W into heat while p is on"),
    "LEDs in a row at two transistors in a row": ([UNO, FROM(12), *ROW, NPN, {**NPN, "id": "p"}, R, R2], ["psu:- mcu:GND", "mcu:D3 r:1", "r:2 q:B", "mcu:D4 r2:1", "r2:2 p:B", "p:E psu:-", "q:E p:C", *in_row("psu:+", ROW, "q:C")], "parts.2", "led, two and three have no resistor in their row"),
    "a base right at an analog signal, which can get as low as the base of a PNP must not": ([{"id": "psu", "type": "supply"}, {"id": "wave", "type": "module", "name": "Signal", "pins": ["OUT analog", "GND ground"], "logic": 5}, {**NPN, "size": "2N3906"}, R],
                                                                                            ["psu:+ q:E", "wave:OUT q:B", "q:C r:1", "r:2 psu:-", "wave:GND psu:-"], "parts.2", "q has no resistor between its B and OUT of wave"),
    "a resistor that gets too hot": ([{"id": "psu", "type": "supply", "volts": 24}, {**R, "name": "1/2W"}], ["psu:+ r:1", "r:2 psu:-"], "parts.1", "r turns about 0.58 W into heat, and its name says 0.5 W. Take one for 1 W, with 1W in its name"),
    "a resistor that gets too hot and shares its volts with another one": ([FROM(9), {**R, "value": "0.75"}, {**R2, "value": "0.78", "name": "50W"}], ["psu:+ r:1", "r:2 r2:1", "r2:2 psu:-"], "parts.1", "r turns about 26 W into heat, and most resistors can take only a quarter of a watt. Take one for 50 W, with 50W in its name, or one with 470 ohms or more"),
    "a resistor that gets too hot while a pin has its transistor on": ([UNO, {"id": "psu", "type": "supply", "volts": 12}, NPN, R, {**R2, "value": "100"}], ["mcu:D3 r:1", "r:2 q:B", "q:E psu:-", "mcu:GND psu:-", "psu:+ r2:1", "r2:2 q:C"], "parts.4", "r2 turns about 1.4 W into heat while q is on"),
    "a resistor that gets too hot while somebody holds a button down": ([UNO, {**R, "value": "22"}, BUTTON], ["mcu:5V r:1", "r:2 b:1", "b:2 mcu:GND"], "parts.1", "r turns about 1.1 W into heat while somebody holds b down, and most resistors can take only a quarter of a watt. Take one for 2 W, with 2W in its name, or one with 150 ohms or more"),
    "an LED that gets more than the pin may give": ([{"id": "mcu", "type": "nano-r4"}, LED, {**R, "value": "220"}], ["mcu:D3 r:1", "r:2 led:A", "led:C mcu:GND"], "parts.1", "led gets about 12 mA, and D3 of mcu may give 8 at most. Put 1k in series"),
    "a resistor without an LED that takes too much from the pin": ([UNO, {**R, "value": "180"}], ["mcu:D3 r:1", "r:2 mcu:GND"], "parts.1", "r lets about 23 mA through while D3 of mcu is high, and D3 of mcu may give 20 at most. Take 270 ohms or more instead of 180, or put a transistor in between"),
    "resistors that only together take too much from the pin": ([UNO, {**R, "value": "220"}, {**R2, "value": "220"}], ["mcu:D3 r:1", "r:2 mcu:GND", "mcu:D3 r2:1", "r2:2 mcu:GND"], "parts.1", "r and r2 let about 34 mA through together while D3 of mcu is high, and D3 of mcu may give 20 at most. Take ones with 560 ohms or more"),
    "a resistor beside an LED that takes too much from the pin": ([UNO, {**R, "value": "47"}, {**R2, "value": "100k"}, LED], ["mcu:D3 r:1", "r:2 mcu:GND", "mcu:D3 r2:1", "r2:2 led:A", "led:C mcu:GND"], "parts.1", "r lets about 61 mA through while D3 of mcu is high"),
    "a base that takes too much from the pin": ([UNO, {**NPN, "size": "2N3906"}, {**R, "value": "100"}, R2], ["mcu:D3 r:1", "r:2 q:B", "q:E mcu:5V", "q:C r2:1", "r2:2 mcu:GND"], "parts.2", "r lets about 32 mA through while D3 of mcu is low, and D3 of mcu may give 20 at most. Take 220 ohms or more instead of 100"),
    "a diode that leads a pin to ground": ([UNO, DIODE], ["mcu:D3 d:A", "d:K mcu:GND"], "parts.1", "Put 270 ohms in series"),
    "a buzzer that takes more than the pin may give": ([{"id": "mcu", "type": "d1-mini"}, {"id": "b", "type": "buzzer"}], ["mcu:D5 b:+", "mcu:GND b:-"], "wires.0", "b takes up to 30 mA, and D5 of mcu may give 12 at most. Put a transistor in between"),
    "a resistor that takes too much from a supply pin": ([UNO, {**R, "value": "33", "name": "1W"}], ["mcu:3V3 r:1", "r:2 mcu:GND"], "parts.1", "3V3 of mcu can give 50 mA, but up to 100 mA are needed, 100 of them for r. Take 68 ohms or more instead of 33, or give it a supply of its own and join the grounds"),
    "a heater behind a transistor that takes too much from a supply pin": ([UNO, GATE, {**R, "value": "4.7", "name": "10W"}], ["mcu:D3 q:G", "mcu:5V r:1", "r:2 q:D", "q:S mcu:GND"], "parts.2", "5V of mcu can give 450 mA, but up to 1062 mA are needed, 1062 of them for r. Take 12 ohms or more instead of 4.7"),
    "a digit and a module that only together take too much from a supply pin": ([UNO, {**DIGIT, "common": "anode"}, *SEGMENTS, {**PUMP, "ma": 20}], [*SEGMENTED, "mcu:3V3 d:COM", "mcu:3V3 pump:+", "pump:- mcu:GND"], "parts.2", "3V3 of mcu can give 50 mA, but up to 63 mA are needed, 43 of them for d. Take 330 ohms or more instead of 220"),
    "a power supply whose name says that it gives less": ([{**FROM(5), "name": "5V 1A adapter"}, {**PUMP, "ma": 1500}], ["psu:+ pump:+", "psu:- pump:-"], "parts.1", "+ of psu can give 1000 mA, but up to 1500 mA are needed, 1500 of them for pump. Take a supply for 2 A or more, with 2A in its name"),
    "a 9V block that has to give too much": ([{**CELL, "size": "9V"}, {**PUMP, "ma": 400, "takes": [4, 12]}], ["cell:+ pump:+", "cell:- pump:-"], "parts.1", "+ of cell can give 250 mA, as a 9V block does, but up to 400 mA are needed, 400 of them for pump. Take 6 AA cells in a row instead"),
    "a power supply that has to give too much through a board": ([UNO, {**FROM(9), "name": "9V 300mA adapter"}, {**PUMP, "ma": 400}], ["psu:+ mcu:VIN", "psu:- mcu:GND", "mcu:5V pump:+", "mcu:GND pump:-"], "parts.0", "+ of psu can give 300 mA, but up to 400 mA are needed, 400 of them for what mcu passes on. Take a supply for 1 A or more, with 1A in its name"),
    "a coin cell that has to give too much": ([{**CELL, "name": "CR2032"}, {**PUMP, "ma": 200, "takes": [2, 6]}], ["cell:+ pump:+", "cell:- pump:-"], "parts.1", "+ of cell can give 15 mA, as a coin cell does for a moment, but up to 200 mA are needed, 200 of them for pump. Take 2 AA cells in a row instead"),
    "AA cells that have to give too much": ([{**CELL, "size": "4xAA"}, {**PUMP, "ma": 1500}], ["cell:+ pump:+", "cell:- pump:-"], "parts.1", "+ of cell can give 1000 mA, as AA cells do, but up to 1500 mA are needed, 1500 of them for pump. Take a LiPo instead, or NiMH cells with NiMH in the name"),
    "a power supply that nobody has said a current of": ([FROM(12), {**R, "value": "4", "name": "50W"}], ["psu:+ r:1", "r:2 psu:-"], "parts.1", "Most supplies like psu give 2000 mA at most, but up to 3000 mA are needed, 3000 of them for r. Take 6.8 ohms or more instead of 4, or a supply for 3 A or more, with 3A in its name"),
    "a coil that takes too much from a pin of a board without a limit of its own": ([PICO, {"id": "k", "type": "module", "name": "Relay coil", "ma": 70, "pins": ["+ in", "- ground"]}], ["mcu:GP2 k:+", "k:- mcu:GND"], "wires.0", "k takes up to 70 mA, and that is too much for GP2 of mcu. Put a transistor in between"),
    "a pin that the board comes with at ground": ([SMALL32, SENSOR], ["mcu:5V far:VCC", "mcu:GND far:GND", "mcu:D2 far:TRIG", "far:ECHO mcu:D12"], "wires.2", "D2 of mcu is joined with GND by a jumper that the board comes with. Pull that off first"),
    "the wire that an upload needs": ([CAM, FTDI], [*UPLOAD, "mcu:IO0 mcu:GND"], "wires.4", "Lead it to ground only for an upload, and leave it open afterwards"),
    "a reset that looks like a ground": ([CAM, {"id": "psu", "type": "supply"}, BUTTON], ["psu:+ mcu:5V", "psu:- mcu:GND", "mcu:GPIO13 b:1", "b:2 mcu:GND/R"], "wires.3", "GND/R of mcu is the reset on newer boards"),
    "an address that no display of this size has": ([PICO, {**OLED, "size": "128x32", "address": "0x3D"}], I2C, "parts.1", "oled can't have the I2C address 0x3D. One with 128x32 dots always has 0x3C"),
    "the address of a chip that only some of these boards have": ([{"id": "mcu", "type": "lilygo-t-display-s3", "size": "touch"}, {**GYRO, "address": "0x15"}], ON_SDA, "parts.1", "mcu's touch panel (if it is a CST816) and imu both have"),
    "a battery at a pin for 5 V, beside a socket for it": ([{**MKR, "type": "waveshare-s3-amoled-1-43"}, CELL], ["cell:+ mcu:5V", "cell:- mcu:GND"], "wires.0", "needs at least 4.5 V. Wire + of cell to BAT+ of mcu instead"),
    "a battery where the board gives its voltage": ([{**MKR, "type": "waveshare-p4-touch-lcd-7b"}, CELL], ["cell:+ mcu:BAT", "cell:- mcu:GND"], "wires.0", "Wire + of cell to BAT+ of mcu instead"),
    "a battery that USB would charge": ([PICO, CELL, SWITCH], ["cell:+ s:COM", "s:1 mcu:VSYS", "cell:- mcu:GND"], "wires.1", "has 4.7 V, and that flows back into + of cell. It charges a battery without any control"),
    "an LED at the 5 V of USB, while the board also runs from a battery": ([{**MKR, "type": "xiao-nrf54l15"}, CELL, {**R, "value": "330"}, LED], [*IN_SOCKET, "mcu:5V r:1", "r:2 led:A", "led:C mcu:GND"], "wires.2", "5V of mcu has 5 V only while USB is plugged in, so led gets nothing when mcu runs from cell. Use 3V3 of mcu instead"),
    "a sensor for 5 V at a pin that only has those of the battery then": ([{**MKR, "type": "lilygo-t-display-s3"}, CELL, SENSOR], [*IN_SOCKET, "mcu:5V far:VCC", "mcu:GND far:GND"], "wires.2", "so far gets only 3.7 V when mcu runs from cell, and needs at least 4.5. Give far 5 V from a converter behind cell instead"),
    "a battery that USB would charge, with too little left behind a diode": ([{**MKR, "type": "esp32-h2-devkitm-1"}, {**CELL, "size": "2xAA"}], ["cell:+ mcu:VBAT", "cell:- mcu:GND"], "wires.0", "can leak. Never plug in USB while cell is connected"),
    "I2C without pull-ups": ([PICO, {"id": "x", "type": "module", "name": "Bare sensor", "takes": [1.8, 3.6], "pins": ["VCC power", "GND ground", "SDA i2c-sda", "SCL i2c-scl"]}],
                             [w.replace("oled", "x") for w in I2C], "wires.2", "no pull-up"),
    "LED without a resistor": ([PICO, LED, {**LED, "id": "good"}, R], ["mcu:GP6 led:A", "led:C mcu:GND", "mcu:GP7 good:A", "good:C r:1", "r:2 mcu:GND"], "parts.1", "no resistor"),
    "LED with a resistor that is far too small": ([BLINK[0], LED, {**R, "value": "33"}], ["psu:+ r:1", "r:2 led:A", "led:C psu:-"], "parts.1", "led gets about 150 mA, and more than 25 ruins a usual LED. Put 390 ohms in series instead of 33"),
    "LEDs in a row without a resistor": ([FROM(12), *ROW], in_row("psu:+", ROW, "psu:-"), "parts.1", "led, two and three have no resistor in their row, so they can draw excessive current. Put 330 ohms in series"),
    "LEDs in a row with a resistor that is too small for the pin": ([{"id": "mcu", "type": "nano-r4"}, *ROW[:2], {**R, "value": "47"}], ["mcu:D3 r:1", *in_row("r:2", ROW[:2], "mcu:GND")], "parts.1", "led and two get about 15 mA, and D3 of mcu may give 8 at most. Put 470 ohms in series instead of 47"),
    "LEDs side by side with a resistor that is too small for both": ([FROM(9), {**R, "value": "100"}, *ROW[:2]], ["psu:+ r:1", *in_row("r:2", ROW[:1], "psu:-"), *in_row("r:2", ROW[1:2], "psu:-")], "parts.2", "led and two get about 34 mA each, and more than 25 ruins a usual LED. Put 270 ohms in series instead of 100"),
    "LEDs side by side that take too much from one pin": ([UNO, {**R, "value": "47"}, *ROW[:2]], ["mcu:D3 r:1", *in_row("r:2", ROW[:1], "mcu:GND"), *in_row("r:2", ROW[1:2], "mcu:GND")], "parts.2", "led and two get about 37 mA together, and D3 of mcu may give 20 at most. Put 220 ohms in series instead of 47"),
    "LEDs side by side that only together take too much from a pin": ([{**UNO, "type": "nano-r4"}, {**R, "value": "287"}, *ROW[:2]], ["mcu:D3 r:1", *in_row("r:2", ROW[:1], "mcu:GND"), *in_row("r:2", ROW[1:2], "mcu:GND")], "parts.2", "led and two get about 10 mA together, and D3 of mcu may give 8 at most. Put 1k in series instead of 287"),
    "LEDs at one pin, each with a resistor that is fine for it alone": ([UNO, *({**R, "id": "r%d" % i, "value": "220"} for i in range(3)), *ROW], [wire for i, one in enumerate(ROW) for wire in ("mcu:D3 r%d:1" % i, *in_row("r%d:2" % i, [one], "mcu:GND"))], "parts.4", "led, two and three get about 30 mA together, and D3 of mcu may give 20 at most. Put 680 ohms in series with each, or give them pins of their own"),
    "LEDs at one pin, each with a resistor of its own behind a small one for all": ([UNO, {**R, "id": "all", "value": "10"}, *({**R, "id": "r%d" % i, "value": "220"} for i in range(3)), *ROW], ["mcu:D3 all:1", *(wire for i, one in enumerate(ROW) for wire in ("all:2 r%d:1" % i, *in_row("r%d:2" % i, [one], "mcu:GND")))], "parts.5", "led, two and three get about 27 mA together, and D3 of mcu may give 20 at most. Put 680 ohms in series with each, or give them pins of their own"),
    "a digit that leads to one pin": ([UNO, DIGIT, *SEGMENTS], [*SEGMENTED, "d:COM mcu:D10"], "parts.1", "d gets about 46 mA, and D10 of mcu may give 20 at most. Put 1.5k in series with each of its LEDs, or a transistor between COM of d and D10 of mcu"),
    "a common-anode 4-digit display named D1 on one pin per digit": ([UNO, {"id": "D1", "type": "7seg-4", "common": "anode"}, *SEGMENTS], [w.replace("d:", "D1:") for w in SEGMENTED] + ["D1:D1 mcu:D10", "D1:D2 mcu:D11"], "parts.1", "A, B, C, D, E, F and G of D1 get about 46 mA together, and D10 of mcu may give 20 at most. Put 1.5k in series with each of its LEDs, or a transistor between D1 of D1 and D10 of mcu, and so for each digit"),
    "green LED beside a red one on the same resistor": ([FROM(9), {**R, "value": "270"}, LED, {**LED, "id": "two", "color": "green"}], ["psu:+ r:1", *in_row("r:2", ROW[:1], "psu:-"), *in_row("r:2", ROW[1:2], "psu:-")], "parts.3", "two gets only about 3 mA while led gets 23. They share a resistor, led takes only 1.8 V, and two needs 2.2. Give each of them a resistor of its own"),
    "yellow LED beside a red one on a large resistor": ([FROM(5), {**R, "value": "10k"}, LED, {**LED, "id": "two", "color": "yellow"}], ["psu:+ r:1", *in_row("r:2", ROW[:1], "psu:-"), *in_row("r:2", ROW[1:2], "psu:-")], "parts.3", "two gets only about 0.0079 mA while led gets 0.34. They share a resistor, led takes only 1.8 V, and two needs 2. Give each of them a resistor of its own"),
    "blue LED beside a red one on the same resistor": ([UNO, {**R, "value": "220"}, LED, {**LED, "id": "two", "color": "blue"}], ["mcu:5V r:1", *in_row("r:2", ROW[:1], "mcu:GND"), *in_row("r:2", ROW[1:2], "mcu:GND")], "parts.3", "two stays dark while led is on. They share a resistor, led takes only 1.8 V, and two needs 3.1. Give each of them a resistor of its own"),
    "RGB LED with one resistor for all of its colours": ([UNO, {"id": "rgb", "type": "rgb-led"}, {**R, "value": "220"}], ["mcu:D9 rgb:R", "mcu:D10 rgb:G", "mcu:D11 rgb:B", "rgb:COM r:1", "r:2 mcu:GND"], "parts.1", "G and B of rgb stay dark while R of rgb is on. They share a resistor, R of rgb takes only 1.8 V, and the others need 3.1. Give each of them a resistor of its own"),
    "LED at a pin that pulls it low, with a resistor that is too small": ([UNO, LED, {**R, "value": "47"}], ["mcu:5V r:1", "r:2 led:A", "led:C mcu:D2"], "parts.1", "led gets about 34 mA"),
    "LEDs in a row at a pin that pulls them low, with a resistor that is too small": ([{"id": "mcu", "type": "nano-r4"}, *ROW[:2], {**R, "value": "47"}], ["mcu:5V r:1", *in_row("r:2", ROW[:2], "mcu:D3")], "parts.1", "led and two get about 15 mA, and D3 of mcu may give 8 at most. Put 470 ohms in series instead of 47"),
    "LED behind a button without a resistor": ([PICO, BUTTON, LED], ["mcu:3V3 b:1", "b:2 led:A", "led:C mcu:GND"], "parts.2", "no resistor"),
    "LED at a transistor without a resistor": ([PICO, NPN, R, LED], [*DRIVEN[:3], "mcu:3V3 led:A", "led:C q:C"], "parts.3", "led has no resistor"),
    "a transistor that is too small for a pump": ([PICO, {**NPN, "size": "2N3904"}, TANK[1], PUMP, R], ["psu:- mcu:GND", *DRIVEN[:2], "q:E psu:-", "pump:- q:C", "pump:+ psu:+"], "parts.1", "q carries 200 mA at most, but pump takes up to 300. Take 2N2222, BC337, S8050 or a MOSFET such as an IRLZ44N instead"),
    "a transistor that is too small for a motor": ([PICO, {**NPN, "size": "2N3906"}, FAN, R], [*DRIVEN[:2], "q:E mcu:3V3", "q:C fan:+", "fan:- mcu:GND"], "parts.1", "but fan may take about 400 or more when it starts. That is an estimate for a small motor, and its stall current says it exactly. Take BC327 or S8550 instead"),
    "a transistor that is too small for a ring of LEDs": ([PICO, NPN, {**STRIP, "count": 16}, R], [*DRIVEN[:2], "q:E mcu:GND", "strip:GND q:C", "strip:VCC mcu:VBUS", "strip:DIN mcu:GP3"], "parts.1", "or keep its brightness below 62 % in code"),
    "a transistor that is too small for a heater": ([UNO, {**NPN, "size": "BC547"}, R, {**R2, "value": "33", "name": "1W"}], ["mcu:D3 r:1", "r:2 q:B", "q:E mcu:GND", "mcu:5V r2:1", "r2:2 q:C"], "parts.1", "q carries 100 mA at most, but r2 takes up to 151. Take 2N3904, 2N2222, BC337, S8050 or a MOSFET such as an IRLZ44N instead, or take 56 ohms or more instead of 33"),
    "a transistor that is too small for a digit": ([UNO, {**NPN, "size": "BC547"}, R, DIGIT, *({**one, "value": "120"} for one in SEGMENTS)], [*SEGMENTED, "d:COM q:C", "q:E mcu:GND", "mcu:D10 r:1", "r:2 q:B"], "parts.1", "q carries 100 mA at most, but d takes up to 136. Take 2N3904"),
    "a transistor without a resistor": ([PICO, NPN, FAN], ["mcu:GP2 q:B", *DRIVEN[2:5]], "parts.1", "q has no resistor between its B and GP2 of mcu"),
    "a zener diode with too small a resistor": ([HELD[1], {**R, "value": "47"}, {**HELD[3], "volts": 9.1}], ["psu:+ r:1", "r:2 z:K", "z:A psu:-"], "parts.2", "z would get 0.56 W, and many zener diodes take only 0.5 W: + of psu comes through r. Use a larger resistor there, such as 680 ohms"),
    "a digit whose resistors are all too small": ([UNO, DIGIT, *({**one, "value": "47"} for one in SEGMENTS)], [*SEGMENTED, "d:COM mcu:GND"], "parts.1", "Each LED of d gets up to about 34 mA, and more than 25 ruins a usual LED. Put 220 ohms in series with each instead of 47 ohms"),
    "a digit with one resistor that is too small": ([UNO, DIGIT, *({**one, "value": "47"} if one["id"] == "rA" else one for one in SEGMENTS)], [*SEGMENTED, "d:COM mcu:GND"], "parts.1", "A of d gets about 34 mA, and more than 25 ruins a usual LED. Put 220 ohms in series instead of 47 ohms"),
    "an RGB LED whose three resistors are too small": ([UNO, {"id": "rgb", "type": "rgb-led"}, *({**R, "id": "r" + one, "value": "10"} for one in "RGB")], [*("mcu:D%d r%s:1" % (i, one) for i, one in enumerate("RGB", 9)), *("r%s:2 rgb:%s" % (one, one) for one in "RGB"), "rgb:COM mcu:GND"], "parts.1", "Each LED of rgb gets up to about 54 mA, and more than 25 ruins a usual LED. Put 220 ohms in series with each instead of 10 ohms"),
    "an LED without a resistor that follows the base of a transistor": ([UNO, FROM(5), NPN, LED], ["psu:- mcu:GND", "psu:+ q:C", "mcu:D3 q:B", "q:E led:A", "led:C psu:-"], "parts.3", "led has no resistor from A to C, so it can draw excessive current. Put 220 to 470 ohms in series"),
    "an LED that only a knob keeps from too much": ([UNO, SWITCH, {**KNOB, "value": "100"}, {**R, "value": "1k"}, LED], ["mcu:5V s:COM", "s:1 pot:VCC", "pot:GND led:A", "s:2 r:1", "r:2 led:A", "led:C mcu:GND"], "parts.4", "led gets about 29 mA, and more than 25 ruins a usual LED. Put 180 ohms in series instead of 100 ohms"),
    "an LED at a pin that also feeds another resistor": ([UNO, {**R, "value": "150"}, {**R2, "value": "390"}, LED], ["mcu:D2 r:1", "r:2 led:A", "led:C mcu:GND", "mcu:D2 r2:1", "r2:2 mcu:GND"], "parts.3", "led and r2 get about 25 mA together, and D2 of mcu may give 20 at most. Take 3.3k or more for r2, and put 270 ohms in series with led instead of 150 ohms"),
    "an RGB LED with one resistor for all that is too small": ([UNO, {"id": "rgb", "type": "rgb-led"}, {**R, "value": "10"}], ["mcu:D9 rgb:R", "mcu:D10 rgb:G", "mcu:D11 rgb:B", "rgb:COM r:1", "r:2 mcu:GND"], "parts.1", "Each LED of rgb gets up to about 54 mA, and more than 25 ruins a usual LED. Put 220 ohms in series instead of 10 ohms"),
    "a digit that takes more than all pins of a board together may give": ([PICO, DIGIT, *({**one, "value": "68"} for one in SEGMENTS)], [*(wire.replace("mcu:D", "mcu:GP") for wire in SEGMENTED), "d:COM mcu:GND"], "parts.1", "d gets about 97 mA from 7 pins of mcu, and all its pins together may give 50 at most. Put 270 ohms in series with each of its LEDs"),
    "a digit that gives more than all pins of a board together may take": ([PICO, {**DIGIT, "common": "anode"}, *({**one, "value": "68"} for one in SEGMENTS)], [*(wire.replace("mcu:D", "mcu:GP") for wire in SEGMENTED), "d:COM mcu:3V3"], "parts.1", "d gets about 97 mA that go into 7 pins of mcu, and all its pins together may take 50 at most"),
    "a digit that takes more than all outputs of a shift register together may give": ([UNO, REGISTER, DIGIT, *SEGMENTS], [*REGISTERED, "d:COM mcu:GND"], "parts.2", "d gets about 87 mA from 7 pins of sr, and all its pins together may give 70 at most. Put 390 ohms in series with each of its LEDs"),
    "a digit that gives more than all outputs of a shift register together may take": ([UNO, REGISTER, {**DIGIT, "common": "anode"}, *SEGMENTS], [*REGISTERED, "d:COM mcu:5V"], "parts.2", "d gets about 87 mA that go into 7 pins of sr, and all its pins together may take 70 at most. Put 390 ohms in series with each of its LEDs"),
    "a MOSFET that a Pico can't open": ([PICO, {**GATE, "name": "IRF520"}, TANK[1], PUMP, {**R, "value": "10k"}], PUMPED, "parts.1", "q needs 10 V at its gate to open, and gets 3.3 V (GP2 of mcu). With that it can stay closed. Take an IRLZ44N instead"),
    "a MOSFET that an Uno opens only in part": ([UNO, {**GATE, "name": "IRFZ44N", "size": "N GDS"}, TANK[1], {**PUMP, "ma": 1500}, {**R, "value": "10k"}], [wire.replace("GP2", "D3") for wire in PUMPED], "parts.1", "q needs 10 V at its gate to open, and gets 5 V (D3 of mcu). With that it may open only in part and get hot"),
    "a small button that switches a pump": ([FROM(5), BUTTON, PUMP], ["psu:+ b:1", "b:2 pump:+", "pump:- psu:-"], "parts.1", "Most buttons like b carry 50 mA at most, but pump takes up to 300. Let a MOSFET such as an IRLZ44N switch that, and b only the MOSFET"),
    "a fuse in front of a switch with too much on one of its sides": ([FROM(5), {"id": "f", "type": "fuse"}, {**SWITCH, "name": "Switch 2A"}, {**PUMP, "ma": 400}, {**PUMP, "id": "p", "ma": 700}], ["psu:+ f:1", "f:2 s:COM", "s:1 pump:+", "s:2 p:+", "pump:- psu:-", "p:- psu:-"], "parts.1", "f opens above 500 mA, but p takes up to 700. Take one with 1A instead"),
    "a ceramic capacitor for too few volts, as its id says": ([FROM(12), {"id": "c_16v", "type": "capacitor-ceramic"}, {**FROM(12), "id": "neg"}, UNO], ["psu:- mcu:GND", "neg:+ mcu:GND", "neg:- c_16v:1", "c_16v:2 psu:+"], "parts.1", "c_16v gets 24 V (+ of psu) and can take 16. Take one for 35 V or more, with 35V in its name"),
    "a button in the ground line of a motor": ([CELL, BUTTON, {"id": "fan", "type": "dc-motor"}], ["cell:+ fan:+", "fan:- b:1", "b:2 cell:-"], "parts.1", "Most buttons like b carry 50 mA at most, but fan may take about 400 or more when it starts"),
    "a slide switch in front of a board that feeds a strip": ([UNO, {"id": "psu", "type": "supply", "volts": 7.5, "name": "7.5V 4A"}, SWITCH, {**STRIP, "count": 10}], ["psu:+ s:COM", "s:1 mcu:VIN", "psu:- mcu:GND", "mcu:5V strip:VCC", "mcu:GND strip:GND", "mcu:D6 strip:DIN"], "parts.2", "what mcu passes on takes up to 600. Take one for 1 A or more, with 1A in its name"),
    "a transistor that is too small for a pump and feeds the base of another one": ([PICO, {**NPN, "size": "2N3904"}, {**NPN, "id": "p"}, TANK[1], PUMP, FAN, R], ["psu:- mcu:GND", *DRIVEN[:2], "q:E p:B", "p:E psu:-", "pump:- q:C", "pump:+ psu:+", "fan:- p:C", "fan:+ psu:+"], "parts.1", "q carries 200 mA at most, but pump takes up to 300"),
    "a base resistor that is too large for a pump": ([PICO, NPN, TANK[1], PUMP, {**R, "value": "10k"}], ["psu:- mcu:GND", *DRIVEN[:2], "q:E psu:-", "pump:- q:C", "pump:+ psu:+"], "parts.4", "q lets no more than 78 mA through, but pump takes up to 300. Only 0.26 mA get to its base through r, and a 2N2222 makes 300 times as much of that at most. Take 270 ohms instead of 10k"),
    "a base resistor and a pull-down that are swapped": ([PICO, NPN, TANK[1], PUMP, {**R, "value": "10k"}, {**R2, "value": "1k"}], ["psu:- mcu:GND", *DRIVEN[:2], "r2:1 q:B", "r2:2 mcu:GND", "q:E psu:-", "pump:- q:C", "pump:+ psu:+"], "parts.4", "q never opens, and pump takes up to 300. What comes through r goes on through r2, so nothing gets to its base. Take 220 ohms instead of 10k for r"),
    "a pin that is too weak for the base of a transistor": ([R4, NPN, TANK[1], PUMP, {**R, "value": "10k"}], ["psu:- mcu:GND", "mcu:D3 r:1", "r:2 q:B", "q:E psu:-", "pump:- q:C", "pump:+ psu:+"], "parts.4", "and a 2N2222 makes 300 times as much of that at most. Take a MOSFET such as an IRLZ44N instead"),
    "too few volts for a regulator": ([FROM(6), REG, PUMP], FEEDS, "wires.0", "IN of reg gets 6 V and needs at least 7 V"),
    "too much heat in a regulator": ([FROM(12), REG, PUMP], FEEDS, "parts.1", "reg has to turn up to 2.1 W into heat, because 7 V are lost in it with up to 300 mA"),
    "too much heat in the regulator of a board": ([UNO, FROM(12), {**PUMP, "ma": 400}], ["psu:+ mcu:VIN", "psu:- mcu:GND", "mcu:5V pump:+", "mcu:GND pump:-"], "parts.0", "The regulator of mcu gets too hot: with 12 V at VIN it can pass on 250 mA, but up to 400 mA are needed, 400 of them for pump. That would be 2.8 W of heat. Feed VIN with 9 V, or give pump a supply of its own and join the grounds"),
    "more than ST lets in at VIN with so many volts": ([NUCLEO, FROM(10), {**PUMP, "ma": 280}], ["psu:+ mcu:VIN", "psu:- mcu:GND", "mcu:5V pump:+", "mcu:GND pump:-"], "parts.0", "The regulator of mcu gets too hot: with 10 V at VIN it can pass on 250 mA, but up to 280 mA are needed, 280 of them for pump"),
    "more behind a regulator than its supply gives": ([UNO, LOW, CAN, {**PUMP, "ma": 600}], ["mcu:5V reg:IN", "mcu:GND reg:GND", *FEEDS[2:], "c:+ reg:OUT", "c:- reg:GND"], "parts.1", "5V of mcu can give 450 mA, but up to 608 mA are needed"),
    "a bare relay without a diode": ([UNO, RELAY, NPN, R], COILED[:5], "parts.1", "k has no diode beside its coil. Each time q switches it off, the coil gives a spike that can destroy q"),
    "a phototransistor without a resistor": ([UNO, EYE], ["mcu:5V eye:C", "eye:E mcu:A0"], "parts.1", "Nothing leads from E of eye to ground, so A0 of mcu stays high, whatever the light is"),
    "a motor without a diode": ([PICO, NPN, FAN, R], DRIVEN[:5], "parts.2", "fan has no diode beside it. Each time q switches it off, it gives a spike that can destroy q"),
    "too few volts for a relay": ([UNO, {**RELAY, "volts": 12}, NPN, R, DIODE], COILED, "parts.1", "The coil of k gets 5 V and needs at least 9 V to switch"),
    "a character display with too much at V0": ([UNO, {"id": "lcd", "type": "lcd1602"}, {**R, "value": "10k"}], ["mcu:5V lcd:VDD", "mcu:GND lcd:VSS", "lcd:V0 r:1", "r:2 mcu:GND"], "wires.2", "V0 of lcd gets 2.9 V, so nothing can be seen on lcd. It needs about 0.5 V. Put 1k between V0 of lcd and ground"),
    "a button at a gate without a resistor": ([UNO, ANDS, BUTTON, R, LED], [*GATED[:2], "mcu:D2 g:1A", "b:1 g:1B", "b:2 mcu:GND", *GATED[6:]], "wires.3", "While b is open, nothing decides what is at 1B of g, so nobody knows what 1Y of g gives. Put 10k between 1B of g and VCC of g"),
    "an op-amp with its input at ground": ([UNO, BREAD, NINES[0], {**OPAMP, "size": "TL072", "on": "bb"}, R], SINGLE, "parts.3", "IN1+ of amp gets 0 V, but the inputs of an op-amp like TL072 have to be at least 4 V above its GND. Take an LM358 instead"),
    "an op-amp that wants more than a board gives": ([PICO, BREAD, NINES[0], {**OPAMP, "size": "TL072", "on": "bb"}, R], [*(w.replace("bb:tn amp:IN1+", "mcu:GP4 amp:IN1+") for w in SINGLE)], "parts.3", "IN1+ of amp gets 3.3 V at most"),
    "a supply at a board that has nothing between that pin and USB": ([{"id": "mcu", "type": "d1-mini", "size": "USB-C"}, {"id": "psu", "type": "supply"}], ["psu:+ mcu:5V", "psu:- mcu:GND"], "wires.0", "While USB is plugged in, 5V of mcu has 5.25 V, and that flows back into + of psu"),
    "a resistor that keeps a board from starting": ([{"id": "mcu", "type": "d1-mini"}, {**R, "value": "10k"}], ["mcu:D3 r:1", "r:2 mcu:GND"], "wires.0", "D3 of mcu must be high or open at power-up, or the loader starts instead of your program. Here r pulls it low"),
    "one that pulls the other way": ([{"id": "mcu", "type": "esp32-devkitc"}, {**R, "value": "4.7k"}], ["mcu:GPIO12 r:1", "r:2 mcu:3V3"], "wires.0", "GPIO12 of mcu must be low at power-up, or the board doesn't start. Here r pulls it high"),
    "a transistor at such a pin": ([{"id": "mcu", "type": "d1-mini"}, {**R, "value": "1k"}, NPN, {**LED, "id": "far"}, R2], ["mcu:D4 r:1", "r:2 q:B", "q:E mcu:GND", "mcu:3V3 r2:1", "r2:2 far:A", "far:C q:C"], "wires.0", "or the board doesn't start. Here r and q pull it low"),
    "such a pin that is wired to the wrong side": ([{"id": "mcu", "type": "nodemcu"}], ["mcu:D8 mcu:3V3"], "wires.0", "D8 of mcu is wired straight to 3V3 of mcu. It must be low or open at power-up, or the board doesn't start"),
    "I2C at the pin of an ESP8266 that can't do it": ([{"id": "mcu", "type": "d1-mini"}, OLED], ["mcu:3V3 oled:VCC", "mcu:GND oled:GND", "mcu:D0 oled:SDA", "mcu:D1 oled:SCL"], "wires.3", "mcu can't do I2C by itself on D0. It has SCL and SDA on any of D2, D1, D5,"),
    "an op-amp that needs more volts": ([UNO, {**OPAMP, "size": "TL072"}, WARM, R, R2], TIMES, "wires.0", "VCC of amp gets 5 V and needs at least 8 V"),
    "a second supply pin that is open": ([UNO, {**RADIO, "pins": [*RADIO["pins"], "VBAT power"]}], ["mcu:3V3 radio:VCC", "mcu:GND radio:GND"], "parts.1", "VBAT of radio isn't connected"),
    "an output that is switched off": ([PICO, SHIFT, RING], [*SHIFTED[:5], "mcu:VBUS ls:1OE", SHIFTED[6]], "wires.5", "1OE of ls is always high, and that switches 1Y of ls off. Join it with ground instead"),
    "an op-amp with only one input": ([UNO, OPAMP, WARM], TIMES[:7], "parts.1", "IN1- of amp isn't connected, so nobody knows what OUT1 of amp gives"),
    "a regulator that needs a capacitor": ([FROM(5), LOW, PUMP], FEEDS, "parts.1", "reg has no capacitor at OUT. It needs 10uF from there to ground"),
    "a knob that turns an LM317 higher than the plan says": ([FROM(12), {**ADJ, "volts": 5}, {**R, "value": "240"}, KNOB], SETS[:3] + ["pot:OUT reg:ADJ", "pot:GND psu:-"], "parts.1", "Turned up all the way, reg gives 9 V, and the plan says 5 V"),
    "plus of a capacitor on ground, and its minus at a minus supply": ([{"id": "psu", "type": "supply", "volts": 12}, CAN, R, {"id": "low", "type": "module", "name": "Supply 12 V", "pins": ["+ contact", "- contact"]}],
                                                                     ["psu:- c:+", "psu:- low:+", "low:- c:-", "psu:+ r:1", "r:2 c:-"], "parts.1", "c is the wrong way round, unless its - gets less than 0 V"),              # turned around it would burst
    "plus of a capacitor on ground, and who knows what at its minus": ([UNO, CAN, SPEAKER], ["mcu:GND c:+", "c:- voice:+"], "parts.1", "c is the wrong way round, unless its - gets less than 0 V"),
    "one colour without a resistor": ([PICO, {"id": "rgb", "type": "rgb-led"}, R, R2], ["mcu:GP6 r:1", "r:2 rgb:R", "mcu:GP7 r2:1", "r2:2 rgb:G", "mcu:GP8 rgb:B", "rgb:COM mcu:GND"], "parts.1", "no resistor from B to COM"),
    "3.3 V data for 5 V pixels": ([PICO, STRIP, R], ["mcu:VBUS strip:VCC", "mcu:GND strip:GND", "mcu:GP2 r:1", "r:2 strip:DIN"], "wires.3", "wants 3.5 V or more"),
    "1.8 V signals for a display on 3.3 V": ([H4, {"id": "tft", "type": "st7735"}], ["mcu:3V3 tft:VCC", "mcu:GND tft:GND", "mcu:GPIO26 tft:SCK", "mcu:GPIO27 tft:MOSI"], "wires.2", "has only 1.8 V. That is too low for SCK and MOSI of tft"),
    "a supply that the program has to switch on": ([{**PICO, "type": "heltec-lora32-v3"}, AIR], ["mcu:Ve air:VIN", "mcu:GND air:GND", "mcu:41 air:SDA", "mcu:42 air:SCL"], "wires.0", "Ve of mcu has no voltage until the program holds GPIO36 low"),
    "a solar panel without a battery": ([{**PICO, "type": "heltec-lora32-v4"}, {"id": "sun", "type": "supply"}], ["sun:+ mcu:SOL+", "sun:- mcu:SOL-"], "wires.0", "only charges the battery of mcu, and the plan has none there. Wire one to BAT+ of mcu"),
    "5 V from the pull-ups of a board": ([{**UNO, "type": "mega"}, {**AIR, "type": "bme280-6pin"}], ["mcu:3V3 air:VCC", "mcu:GND air:GND", "mcu:D20 air:SDA", "mcu:D21 air:SCL"], "wires.2", "5 V reaches SDA of air, which can take 3.6 V: D20 of mcu is pulled up to it. Put a level-shifter in between"),
    "power from a signal pin": ([PICO, AIR], ["mcu:GP2 air:VIN", "mcu:GND air:GND", "mcu:GP4 air:SDA", "mcu:GP5 air:SCL"], "wires.0", "from GP2 of mcu, a signal pin"),
    "no open hole beside a pin": ([BREAD, {**PICO, "on": "bb:20t.j", "turn": 90}, OLED], I2C, "parts.1.on", "no open hole for a wire at GP4 and GP5 of mcu. It fits for example at bb:1b.c with turn 270"),
    "more wires than open holes, one of them named by its strip": ([BREAD, {**WIDE, "on": "bb:1b.b", "turn": 270}, *BUTTONS[:5]], ["mcu:GND b0:1", "mcu:GND b1:1", "mcu:GND b2:1", "mcu:GND b3:1", "bb:1t b4:1"], "wires.0", "GND of mcu has 5 wires but room for 4 beside it"),
    "more wires than open holes beside a bare leg": ([BREAD, {"id": "rgb", "type": "rgb-led", "on": "bb"}, *BUTTONS[:5]], ["rgb:R b%d:1" % i for i in range(5)], "wires.0", "R of rgb has 5 wires but room for 4 beside it"),
    "more wires than open holes, three of them under a radio module": ([BREAD, {**WIDE, "on": "bb:19t.i", "turn": 90}, *BUTTONS[:3]], ["bb:22t b%d:1" % i for i in range(3)], "wires.0", "22t of bb has 3 wires but room for 2"),
    "strips in front of a USB socket come last": ([BREAD, XIAO, *BUTTONS[:4]], ["mcu:D0 b%d:1" % i for i in range(4)], "wires.0", "such as mcu:D0 to bb:20t,"),
    "no strip left to share": ([MINI, {**CHIP, "on": "bb", "pins": ["%d io" % i for i in range(34)]}, *BUTTONS[:5]], ["timer:3 b%d:1" % i for i in range(5)], "wires.0", "room for 3 beside it. bb has no free strip to share"),
    "more wires than a pin can take": ([PICO, OLED, AIR], I2C + ["mcu:3V3 air:VIN", "mcu:GND air:GND", "mcu:GP4 air:SDA", "mcu:GP5 air:SCL"], "wires.0", "3V3 of mcu has 2 wires but room for 1"),
    "more current than the pin gives": ([UNO, {"id": "ring", "type": "neopixel-ring", "count": 24}], ["mcu:5V ring:VCC", "mcu:GND ring:GND", "mcu:D6 ring:DIN"], "parts.1", "1440 mA"),
    "a second board, whose current isn't in the catalogue": ([UNO, {**PICO, "id": "two"}], ["mcu:5V two:VSYS", "mcu:GND two:GND"], "parts.1", "Look it up in the datasheet, or use another supply"),
}


# A face well away from the origin. Even the binary file starts with 'solid'.
BINARY = struct.pack("<80sI12fH", b"solid", 1, 0, 0, 0, -4, 3, -7, 38.25, 5, 14, 0, 35, 1, 0)
ASCII = b"solid x\nfacet normal 0 0 0\nouter loop\nvertex -4 3 -7\nvertex 38.25 5 14\nvertex 0 3.5e1 1\nendloop\nendfacet\nendsolid x"


def plan(parts, wires):
    return {"schema": "hardwire-wiring/1", "parts": parts, "wires": [dict(zip(("from", "to"), w.split())) for w in wires]}


def look(parts, wires):
    done, found = wiring.complete(plan(parts, wires))
    return wiring.check(done) if done else found


def agent(test, folder, pages=(), **desk):
    """-> f(arguments): what an agent gets for them from the verb, in a chat with this project folder -> (pictures, answer). pages: those that are open. desk: what the user has entered under My Bench"""
    home, whole = pathlib.Path(test.enterContext(tempfile.TemporaryDirectory())), contract.load()[0]
    (home / "logs").mkdir()
    app = types.SimpleNamespace(folder=home, pages=pages, settings=lambda: {"bench": desk}, send=lambda message: None, outside={}, media=types.SimpleNamespace(find=None), agents=types.SimpleNamespace(rows={}))
    chat = types.SimpleNamespace(id="s1", pages={}, row={"cwd": str(folder), "target": None, "agent": "codex"}, turn=1, lock=threading.Lock(), stopping=False, heard=lambda job: None, has_read=lambda job, turn: True)
    app.jobs = tool_router.Jobs(app, {**whole, "verbs": {name: whole["verbs"][name] for name in ("wiring", "wait")}}, wiring.VERBS)

    def run(**arguments):
        call = {"name": "wiring", "arguments": arguments}
        while call:                                 # on a slow computer it comes back before the case is ready
            *pictures, answer = app.jobs.call(chat, "run", call)
            answer = json.loads(answer["text"])
            call = answer.get("next")
        return pictures, answer
    return run


def crossings(faces, axis, *at):
    """Where a straight line along an axis goes through a surface. at: its place on the other two"""
    i, j = (k for k in range(3) if k != axis)
    twice, found = lambda p, q, r: (q[i] - p[i]) * (r[j] - p[j]) - (q[j] - p[j]) * (r[i] - p[i]), set()
    line = {i: at[0], j: at[1]}
    for a, b, c in faces:
        shares = twice(b, c, line), twice(c, a, line), twice(a, b, line)
        if twice(a, b, c) and (min(shares) >= 0 or max(shares) <= 0):
            found.add(round(sum(share * p[axis] for share, p in zip(shares, (a, b, c))) / sum(shares), 2) + 0.0)
    return sorted(found)


class Checks(unittest.TestCase):
    def finds(self, parts, wires, field, words, level):
        found = look(parts, wires)
        self.assertTrue(any(p["field"].startswith(field) and words in p["message"] and p["level"] == level for p in found), found)
        self.assertEqual(len({(p["field"], p["message"]) for p in found}), len(found), found)           # and nobody hears the same twice

    def test_faults(self):
        for title, (wrong, right) in FAULTS.items():
            with self.subTest(title):
                self.finds(*wrong, "error")
                self.assertEqual([p for p in look(*right) if "room for" not in p["message"]], [])     # drawn without a breadboard, to keep them short
                done, _ = wiring.complete(plan(*wrong[:2]))
                marked = [net.pins for net in headless_render.nets(done)[1] if net.kind == "error"] if done else []            # the drawn plan shows each short circuit, but that through a fuse, which is no wire
                self.assertEqual(len(marked), sum(p["level"] == "error" and p["field"].endswith(".on") + p["field"].startswith("wires") for p in wiring.Circuit(done).shorts) if done else 0)
                if done:
                    png = headless_render.diagram(done, [])[0]                # without any words, so what is red there is the mark
                    self.assertEqual(headless_render.NUMBER["error"] in zlib.decompress(png[png.index(b"IDAT") + 4:-16]), bool(marked))
                if title.startswith("power to ground"):
                    self.assertEqual(marked, [[("mcu", "QWIIC_3V3"), ("air", "GND")]] if "second" in title else [[("mcu", "GND"), ("mcu", "5V")]])                  # no breadboard is drawn. What is on the strip stands for it

    def test_warnings(self):
        for title, case in WARNINGS.items():
            with self.subTest(title):
                self.finds(*case, "warning")
        for parts, wires in (*(WARNINGS[title][:2] for title in ("a digit whose resistors are all too small", "an RGB LED with one resistor for all that is too small", "a common-anode 4-digit display named D1 on one pin per digit")),
                             ([PICO, DIGIT], [*("mcu:GP%d d:%s" % (i, segment) for i, segment in enumerate("ABCDEFG", 2)), "d:COM mcu:GND"])):
            self.assertEqual(len([p for p in look(parts, wires) if "room for" not in p["message"]]), 1)             # one for the whole part
        for source, more in (("psu:+", ". Wire + of psu to 3V3 of mcu instead"), ("mcu:GPIO14", ""), ("mcu:3V3", "")):                # only the supply of another part can go to another pin
            self.assertEqual([p["message"] for p in look([CAM, FROM(3.3)], [source + " mcu:5V", "psu:- mcu:GND"]) if p["field"] == "wires.0"], ["5V of mcu gets 3.3 V and needs at least 4.6 V" + more], source)
        found = look([FROM(9), {**R, "value": "100"}, LED, {**LED, "id": "two", "color": "blue"}], ["psu:+ r:1", *in_row("r:2", ROW[:1], "psu:-"), *in_row("r:2", ROW[1:2], "psu:-")])
        self.assertEqual([p["message"].partition(",")[0] for p in found if "room for" not in p["message"]], ["led gets about 63 mA", "two gets only about 0.065 mA while led gets 63. They share a resistor"])            # nobody says that the dark one gets too much

    def test_what_it_suggests_works(self):
        """Whoever follows a suggestion, another pin, address or place, doesn't run into the next finding"""
        says = lambda done: {(p["field"], p["message"]) for p in wiring.check(done) if "room for" not in p["message"]}
        for title, (parts, wires, *_) in [*((title, wrong) for title, (wrong, _) in FAULTS.items()), *WARNINGS.items()]:
            done, _ = wiring.complete(plan(parts, wires))
            for p in wiring.check(done) if done else ():
                kind, i = p["field"].split(".")[:2]
                for other in p.get("accepted", ())[::5]:
                    tried = copy.deepcopy(done)
                    row = tried[kind][int(i)]
                    if kind == "parts":
                        row.update(other if isinstance(other, dict) else {"address": other})
                    else:                                   # unless a resistor or a breadboard is between the board and this wire
                        row.update(next(({end: "mcu:" + other} for end in ("to", "from") if row[end].startswith("mcu:")), {}))
                    with self.subTest(title, suggestion=other):
                        self.assertEqual(says(tried) - says(done), set())
        for some in itertools.chain(*(itertools.permutations([SHT, SMALL, CO2, INDOOR], many) for many in (2, 3, 4))):              # all at the one socket of the board: who follows that gets a row
            star = look([R4, *some], [wire for part in some for wire in chain("mcu", part["id"])])
            into = dict(re.findall(r"(\w+) into (\w+)", star[0]["message"]))
            with self.subTest([part["id"] for part in some]):
                self.assertEqual((len(star), look([R4, *some], [wire for part in some for wire in chain(into.get(part["id"], "mcu"), part["id"])])), (1, []))
        boards = ((5, 20, "uno"), (5, 10, "leonardo"), (3.3, 7, "zero"), (5, 4, "nano-r4"), (3.3, 12, "d1-mini"), (3.3, 4, "teensy40"), (3.3, 16, "raspberry-pi-4"))             # the lowest limit that any maker names
        for volts, most, source, plus, minus in (*((volts, 20, {"id": "psu", "type": "supply", "volts": volts}, "psu:+", "psu:-") for volts in (5, 9, 12, 24)), *((volts, most, {"id": "mcu", "type": board}, "mcu:GPIO5" if "pi" in board else "mcu:D5", "mcu:GND") for volts, most, board in boards)):
            for (color, own), many, (small, beside) in itertools.product((("red", 1.8), *((color, wiring.GLOW[color]) for color in ("green", "blue", "white"))), (1, 2, 3), ((None, 1), ("10", 1), ("10", 2))):
                rows = [[{**one, "id": one["id"] + "x" * i, "color": color} for one in ROW[:many]] for i in range(beside)]            # two of them side by side share the current
                behind = lambda value: [p for p in look([source, *itertools.chain(*rows), {**R, "value": value}], [plus + " r:1", *(wire for row in rows for wire in in_row("r:2", row, minus))]) if "room for" not in p["message"]]
                found = behind(small) if small else look([source, *rows[0]], in_row(plus, rows[0], minus))
                values = [value for p in found for value in re.findall(r"[\d.]+k?(?= to | ohms in| in series)", p["message"])]
                with self.subTest(source, color=color, many=many, small=small, beside=beside):
                    self.assertEqual((len(found), bool(values)), (1, True) if volts - many * own > 2 else (len(values[:1]), bool(values)))         # else they take nearly all of it themselves
                    for value in values:
                        self.assertEqual(behind(value), [])
                        self.assertLessEqual(1000 * (volts - many * own) / wiring.ohms(value), most * (beside if source["id"] == "psu" else 1))
        for (volts, most, board), many, small in itertools.product(boards, (4, 8), (None, "10")):           # several at one pin, each over a resistor that would be fine for it alone. Or all of them behind one more
            pin, all_of_them = "mcu:GPIO5" if "pi" in board else "mcu:D5", [({**R, "id": "r%d" % i}, {**LED, "id": "led%d" % i}) for i in range(many)]
            first = [{**R, "id": "all", "value": small}] if small else []
            lights = lambda value: [p for p in look([{"id": "mcu", "type": board}, *first, *({**r, "value": value} for r, _ in all_of_them), *(one for _, one in all_of_them)], [pin + " all:1"] * bool(small) + [wire for r, one in all_of_them for wire in ("%s %s:1" % ("all:2" if small else pin, r["id"]), *in_row(r["id"] + ":2", [one], "mcu:GND"))]) if "room for" not in p["message"]]
            with self.subTest(board, many=many, small=small):
                found, = lights("%d" % (1.3 * 1000 * (volts - 1.8) / most))
                value, = re.findall(r"[\d.]+k?(?=(?: ohms)? in series with each)", found["message"])
                self.assertEqual(lights(value), [])
                self.assertLessEqual(many * 1000 * (volts - 1.8) / wiring.ohms(value), most)
        for (volts, most, board), many, rail in itertools.product(boards, (1, 2, 3), ("GND", "3V3")):         # and without an LED
            pin = "mcu:GPIO5" if "pi" in board else "mcu:D5"
            load = lambda value: [p for p in look([{"id": "mcu", "type": board}, *({**R, "id": "r%d" % i, "value": value} for i in range(many))], [wire for i in range(many) for wire in ("%s r%d:1" % (pin, i), "r%d:2 mcu:%s" % (i, rail))]) if "room for" not in p["message"]]
            with self.subTest(board, many=many, rail=rail):
                edge = many * (1000 * (volts if rail == "GND" else 3.3) / (8 if board == "nano-r4" else most) - 35)            # with so many ohms it gives just what the maker of the board allows
                self.assertEqual([len(load("%d" % (share * edge))) for share in (0.96, 1.04)], [1, 0])
                found, = load("10")
                value, = re.findall(r"Take (?:ones with )?([\d.]+k?)(?: ohms)? or more", found["message"])
                self.assertEqual(load(value), [])
                self.assertLessEqual(many * 1000 * (volts if rail == "GND" else 3.3) / wiring.ohms(value), most)
        through = [UNO, FROM(12), {**NPN, "size": "BC547"}, {**R, "id": "base"}], ["mcu:GND psu:-", "mcu:D3 base:1", "base:2 q:B", "q:E psu:-"]
        for (most, volts, parts, wires, plus, minus), many in itertools.product(((50, 3.3, [UNO], [], "mcu:3V3", "mcu:GND"), (450, 5, [UNO, {**BUTTON, "name": "Button 5A"}], ["mcu:5V b:1"], "b:2", "mcu:GND"),               # at a supply pin, also behind a button,
                                                                                 (3000, 12, [{**FROM(12), "name": "12V 3A"}], [], "psu:+", "psu:-"), (100, 12, *through, "psu:+", "q:C")), (1, 3)):       # and through a transistor
            load = lambda value: [p for p in look([*parts, *({**R, "id": "r%d" % i, "value": value, "name": "200W"} for i in range(many))], [*wires, *(wire for i in range(many) for wire in ("%s r%d:1" % (plus, i), "r%d:2 %s" % (i, minus)))]) if "room for" not in p["message"]]
            with self.subTest(plus, most=most, many=many):
                edge = many * 1000 * volts / most               # with so many ohms it is just what the pin gives, or the transistor carries
                self.assertEqual([len(load("%.3g" % (share * edge))) for share in (0.96, 1.04)], [1, 0])
                value, = re.findall(r"ake ([\d.]+k?)(?: ohms)? or more", load("%.3g" % (edge / 10))[0]["message"])
                self.assertEqual(load(value), [])
        for chip, common, color, isShared, isAtPin in itertools.product(("uno", "pico", "nano-rp2040-connect", "pico2", "74hc595"), ("cathode", "anode"), ("red", "green"), (False, True), (False, True)):            # a digit at seven pins, with a resistor for each segment or one for all, and the pin that they share at a supply or at one more pin
            isPart = chip == REGISTER["type"]
            pin, rail = "mcu:GP" if "pico" in chip else "mcu:D", "mcu:GND" if common == "cathode" else "mcu:5V" if chip == "uno" or isPart else "mcu:3V3"
            if isAtPin and not isPart:
                rail = pin + "10"
            wires = REGISTERED if isPart else [wire.replace("mcu:D", pin) for wire in SEGMENTED]
            at = [wire.split()[0] for wire in wires if re.search(r" r.:1$", wire)]
            wires = [*(re.sub(r" r.:1$", " d:" + wire[-3], wire) for wire in wires if " d:" not in wire), "d:COM r:1", "r:2 " + rail] if isShared else [*wires, "d:COM " + rail]

            def digit(value, beside):
                more = [{**R, "id": "p%d" % i, "value": beside} for i in range(7) if beside]
                parts = [{"id": "mcu", "type": "uno" if isPart else chip}, *[REGISTER] * isPart, {**DIGIT, "common": common, "color": color}, *({**one, "value": value} for one in ([R] if isShared else SEGMENTS)), *more]
                return [p["message"] for p in look(parts, [*wires, *(wire for one, pin in zip(more, at) for wire in ("%s %s:1" % (pin, one["id"]), "%s:2 %s" % (one["id"], rail)))]) if "room for" not in p["message"]]
            for value, beside in (("47", ""),) * (not isPart) if isAtPin else (*((value, "") for value in ("10", "47", "100", "220")), *((value, "330") for value in ("68", "220") if chip in ("pico", REGISTER["type"]))):
                with self.subTest(chip, common=common, color=color, isShared=isShared, isAtPin=isAtPin, value=value, beside=beside):
                    found = digit(value, beside)
                    sizes = [{*re.findall(words % r"([\d.]+k?)(?: ohms)?", " ".join(found))} or {old} for words, old in (("ut %s in series", value), ("ake %s or more for p0", beside))]
                    self.assertEqual((len(found[1 + (isAtPin or bool(beside)):]), [*map(len, sizes)], digit(*map(min, sizes))), (0, [1, 1], []))            # one size for each resistor, and it is enough, also with another one at each pin
        self.assertEqual([p for p in look([UNO, BUTTON, {"id": "fan", "type": "dc-motor"}], ["fan:- b:1", "b:2 mcu:GND"]) if "carry" in p["message"]], [])                 # nothing feeds this motor yet
        kinds = ((BUTTON, 50), (SWITCH, 500), ({**TANK[0], "type": "bare-relay"}, 10000), ({"id": "f", "type": "fuse", "value": "1A"}, 1000), ({**DIODE, "size": "1N4148"}, 300), ({**DIODE, "name": "1N5822"}, 3000), ({**SWITCH, "name": "Rocker switch 6A"}, 6000))
        for (part, most), isGround in itertools.product(kinds, (False, True)):              # what a part in the line of a supply carries, also in that to ground and behind a fuse. And with what it suggests it is enough
            a, b = {"switch": ("COM", "1"), "bare-relay": ("COM", "NO"), "diode": ("A", "K")}.get(part["type"], ("1", "2"))
            ends = ["%s:%s" % (part["id"], pin) for pin in (a, b)]
            wires = ["psu:+ big:1", *(["big:2 pump:+", "pump:- " + ends[0], ends[1] + " psu:-"] if isGround else ["big:2 " + ends[0], ends[1] + " pump:+", "pump:- psu:-"])]
            load = lambda ma, **more: [p for p in look([{**FROM(5), "name": "5V 99A"}, {"id": "big", "type": "fuse", "value": "99A"}, {**part, **more}, {**PUMP, "ma": ma}], wires) if " mA" in p["message"]]
            with self.subTest(part, isGround=isGround):
                self.assertEqual([len(load(round(share * most))) for share in (1, 1.02)], [0, 1])
                said = load(round(1.02 * most))[0]["message"]
                size = re.search(r"with (\d+A)|Take a (1N\d+) instead", said)
                self.assertEqual((bool(size), load(round(1.02 * most), **({"value" if part["type"] == "fuse" else "name": size[1] or size[2]} if size else {}))), (part is not BUTTON, [] if size else load(round(1.02 * most))))
        for (_, most, board), (size, ma) in itertools.product(boards, (("2N2222", 300), ("2N3904", 80), ("BC547", 50), ("BC327", 200), ("S8550", 30))):            # a base resistor: with the one that it suggests the transistor opens, and the pin can take it
            pin, isPNP = "mcu:GPIO5" if "pi" in board else "mcu:D5", size in ("BC327", "S8550")
            load = lambda value, low="": [p for p in look([{"id": "mcu", "type": board}, {**NPN, "size": size}, {**R, "value": value}, {**PUMP, "ma": ma}, *[{**R2, "value": low}] * bool(low)], [pin + " r:1", "r:2 q:B", *(["q:E mcu:3V3", "q:C pump:+", "pump:- mcu:GND"] if isPNP else ["q:E mcu:GND", "q:C pump:-", "pump:+ mcu:5V"]),
                                                   *["r2:1 q:B", "r2:2 mcu:3V3" if isPNP else "r2:2 mcu:GND"] * bool(low)]) if re.search(" mA|opens", p["message"])]
            with self.subTest(board, size=size, ma=ma):
                edge = 1000 * wiring.TYPES["transistor"]["amplifies"][size] * ((3.3 if isPNP else wiring.TYPES[board]["logic"]) - 0.7) / ma - 35
                if not any(" can give " in p["message"] for p in load("1k")):                # the supply pin is another matter
                    self.assertEqual([len(load("%d" % (share * edge))) for share in (0.96, 1.04)], [0, 1])
                    value = re.findall(r"Take ([\d.]+k?)(?: ohms)? instead of", load("%d" % (1.04 * edge))[0]["message"])
                    self.assertEqual(bool(value), "MOSFET" not in load("%d" % (1.04 * edge))[0]["message"])
                    self.assertEqual([p for one in value for p in load(one)], [])
                    for sizes in ({"r": value, "r2": low} for value, low in itertools.product(("56", "100k"), ("33", "220"))):             # with another one from the base to E nobody is sent in circles
                        for _ in range(2):
                            sizes.update({id or "r": new for p in load(*sizes.values()) for new, id in re.findall(r"([\d.]+k?)(?: ohms)?(?: or more)? instead of [\d.]+k?(?: for (r2?))?", p["message"])})
                        self.assertEqual([p["message"] for p in load(*sizes.values()) if "MOSFET" not in p["message"]], [], sizes)
        for kind, t in wiring.TYPES.items():                # with too many volts the regulator of a board gets too hot, and with those that it suggests it doesn't
            for (inlet, watts), comes in itertools.product(t.get("linear", {}).items(), (10, 12)):
                out, made = ("5V", 5) if "5V" in t["gives"] else ("3V3", 3.3)
                edge = min([1000 * watts / (comes - made), *[ma for up_to, ma in t.get("lets_in", {}).get(inlet, ()) if comes <= up_to][:1]])
                load = lambda volts, ma: [p for p in look([{"id": "mcu", "type": kind}, FROM(volts), {"id": "far", "type": "module", "name": "Servo", "ma": ma, "takes": [3, 6], "pins": ["+ power", "- ground"]}],
                                                          ["psu:+ mcu:" + inlet, "psu:- mcu:GND", "mcu:%s far:+" % out, "mcu:GND far:-"]) if "too hot" in p["message"]]
                with self.subTest(kind, inlet=inlet, comes=comes):
                    self.assertEqual([len(load(comes, round(share * edge))) for share in (0.96, 1.05)], [0, 1])
                    volts, = re.findall(r"Feed \w+ with ([\d.]+) V", load(comes, round(1.05 * edge))[0]["message"])
                    self.assertEqual(load(float(volts), round(1.05 * edge)), [])
        alike = {str([t[what] for what in ("gives", "takes", "without_usb")]): (kind, t) for kind, t in wiring.TYPES.items() if "without_usb" in t}
        for kind, t in alike.values():                      # a part that has its volts from USB, while the board also gets power at another pin
            (pin, other), = t["without_usb"].items()
            for inlet, least in itertools.product(t["takes"].keys() - {pin, *t.get("charges", ())}, [volts for volts in (3, 3.3, 4.5) if volts <= t["gives"][pin][0]]):
                volts, board = 3 if kind == "microbit-v2" else min(6, t["takes"][inlet][1]), {"id": "mcu", "type": kind, **({"size": "V3"} if kind == "nodemcu" else {})}
                fed = lambda at, *more: [p["message"] for p in look([board, {**SENSOR, "takes": [least, 5.5]}, *more], [*(["psu:+ mcu:" + inlet, "psu:- mcu:GND"] if more else []), at + " far:VCC", "far:GND mcu:GND"]) if "only while USB" in p["message"] or p["level"] == "error"]
                with self.subTest(kind, fed=inlet, least=least):
                    found = fed("mcu:" + pin, FROM(volts))
                    self.assertEqual((len(found), fed("mcu:" + pin)), (other != inlet or volts < least - 0.05, []))              # nothing with USB alone
                    for of, id in re.findall(r"Use (\S+) of (\w+) instead", str(found)):
                        self.assertEqual(fed("%s:%s" % (id, of), FROM(volts)), [])
        for value, parts, wires in (("1k", [LED], ["psu:+ r:1", "r:2 led:A", "led:C psu:-"]), ("100", [], ["psu:+ r:1", "r:2 psu:-"]), ("100", [SWITCH], ["psu:+ r:1", "r:2 s:COM", "s:1 psu:-"]), ("100", [{**BUTTON, "name": "Button 5A"}], ["psu:+ r:1", "r:2 b:1", "b:2 psu:-"])):
            hot = lambda **more: look([{"id": "psu", "type": "supply", "volts": 24}, {**R, "value": value, **more}, *parts], wires)
            (watts, larger), = re.findall(r"Take one for [\d.]+ W, with ([\d.]+W) in its name, or one with ([\d.]+k?)(?: ohms)? or more", hot()[0]["message"])
            self.assertEqual((hot(name=watts), hot(value=larger)), ([], []))

    @unittest.skipUnless(shutil.which("node"), "needs Node.js")
    def test_currents_are_those_of_the_virtual_board(self):
        """The check and the virtual board each work out what goes through an LED, with the same numbers and the same method. Here with the same plans, where no formula for one way of wiring would do"""
        ohms, led = lambda id, value: {"id": id, "type": "resistor", "value": value}, lambda id, color="red": {"id": id, "type": "led", "color": color}
        plans = [plan([UNO, *parts], wires) for parts, wires in (
            ([ohms("all", "10"), ohms("a", "220"), ohms("b", "220"), led("x"), led("y")], ["mcu:D3 all:1", "all:2 a:1", "all:2 b:1", "a:2 x:A", "b:2 y:A", "x:C mcu:GND", "y:C mcu:GND"]),
            ([ohms("all", "220"), led("x"), led("y", "green"), led("z", "yellow")], ["mcu:5V all:1", *(wire for id in "xyz" for wire in ("all:2 %s:A" % id, "%s:C mcu:D4" % id))]),              # side by side
            ([ohms("all", "47"), ohms("a", "100"), ohms("b", "150"), led("x"), led("y", "orange"), led("z", "blue")], ["mcu:D3 all:1", "all:2 a:1", "all:2 b:1", "a:2 x:A", "a:2 y:A", "b:2 z:A", *("%s:C mcu:GND" % id for id in "xyz")]),              # two groups in one
            ([ohms("all", "100"), led("x"), led("y"), led("z", "white")], ["mcu:5V all:1", "all:2 x:A", "x:C y:A", "all:2 z:A", "y:C mcu:GND", "z:C mcu:GND"]),                               # a row beside one
            ([ohms("a", "220"), ohms("b", "1k"), ohms("c", "1k"), ohms("d", "100"), led("x")], ["mcu:5V a:1", "a:2 x:A", "x:A b:1", "b:2 mcu:GND", "mcu:5V c:1", "c:2 x:C", "x:C d:1", "d:2 mcu:GND"]),             # a bridge
            ([ohms("all", "150"), {"id": "dd", "type": "diode", "size": "1N4148"}, led("x")], ["mcu:D3 all:1", "all:2 dd:A", "dd:K x:A", "x:C mcu:GND"]),
            ([ohms("all", "220"), {"id": "x", "type": "rgb-led"}], ["mcu:D9 x:R", "mcu:D10 x:G", "mcu:D11 x:B", "x:COM all:1", "all:2 mcu:GND"]))]
        here = []
        for one in plans:
            c = wiring.Circuit(wiring.complete(one)[0])
            rows, ma, pins, _ = max(c.scenes, key=lambda scene: len(scene[0]))                           # with the most LEDs on
            here.append(({pin: high for (_, pin), high in frozenset().union(*(row.needs for row in rows))}, {**{"%s:%s" % (id, minus if plus == "COM" else plus): ma[id, plus, minus] for id, plus, minus in c.leds}, **{"mcu:" + pin: one for (_, pin), one in pins.items()}}))
        script = """import { readFileSync } from 'node:fs'; import { circuitOf } from %s; import { AnalogCircuit } from %s;
            console.log(JSON.stringify(JSON.parse(readFileSync(0, 'utf8')).map(([plan, [drive]]) => { const c = new AnalogCircuit(circuitOf(plan, 'uno')); for (const pin in drive) c.drive(pin, drive[pin]); const { branches } = c.solve();
              return Object.fromEntries(Object.entries(branches).flatMap(([id, { pins, i_ma }]) => [[id, Math.abs(i_ma)], ...Object.entries(pins ?? {}).map(([pin, ma]) => [`${id}:${pin}`, Math.abs(ma)])])); })));""" % tuple(json.dumps((ROOT / "hardwire" / "static" / "js" / path).as_uri()) for path in ("plan.js", "sim/analog-mna.js"))
        ran = subprocess.run(["node", "--input-type=module", "-e", script], input=json.dumps([*zip(plans, here)]), capture_output=True, text=True)
        self.assertEqual(ran.returncode, 0, ran.stderr)
        for one, (pins, ma), there in zip(plans, here, json.loads(ran.stdout), strict=True):
            for what, mine in ma.items():
                with self.subTest([part["id"] for part in one["parts"]], pins=pins, what=what):
                    self.assertAlmostEqual(mine, there[what], delta=0.01 * there[what] + 0.001)

    def test_no_false_alarms(self):
        self.assertEqual(look([BREAD, PICO, {**OLED, "on": "bb:3b.a"}, {**AIR, "on": "bb:12t.j"}], BUS), [])     # two parts share a bus
        self.assertEqual(look([BREAD, {**PICO, "on": "bb:20t.h", "turn": 90}, OLED], I2C), [])           # plugged in, most pins unused
        self.assertEqual(look([PICO, OLED, {"id": "box", "type": "module", "name": "Printed case", "pins": ["- none"], "model": "case.glb"}], I2C), [])       # nothing to wire
        for parts, wires in (*(([{"id": "mcu", "type": board}, SENSOR], ["mcu:5V far:VCC", "mcu:GND far:GND", "mcu:%s far:TRIG" % out, "far:ECHO mcu:" + pin]) for board, out, pin in (("blackpill", "PB4", "PA1"), ("nucleo-f411re", "D4", "D11"))),              # 5 V, and only high or low
                             ([BLACK, BUTTON, {**R, "value": "1k"}, {**R2, "value": "10k"}], ["mcu:5V b:1", "b:2 r:1", "r:2 mcu:PA1", "mcu:PA1 r2:1", "r2:2 mcu:GND"]),
                             ([BREAD, {**SMALL32, "on": "bb"}, AIR], [*AT_A4[:2], "mcu:D4 air:SDA", "mcu:D5 air:SCL"]),              # plugged in with both contacts of a pin
                             ([PICO, WARM], ["mcu:VBUS t:VCC", "mcu:GND t:GND", "t:OUT mcu:GP26"]),                         # a TMP36 never gives more than 2 V
                             ([PICO, *BUTTONS[:2], DIODE, {**DIODE, "id": "e"}], ["mcu:3V3 b0:1", "b0:2 d:A", "d:K mcu:GP4", "mcu:3V3 b1:1", "b1:2 e:A", "e:K mcu:GP4"]),          # two buttons for one pin
                             ([BLINK[0], LED, R, {**R2, "value": "47k"}, {"id": "chg", "type": "module", "name": "Charger", "pins": ["VCC power", "GND ground", "STAT in"]}],
                              ["psu:+ r:1", "r:2 led:A", "led:C chg:STAT", "psu:+ r2:1", "r2:2 chg:STAT", "psu:+ chg:VCC", "psu:- chg:GND"]),      # a status pin that pulls low, with a pull-up
                             ([UNO, BREAD, NINES[0], {**OPAMP, "on": "bb"}, R], SINGLE),                                                   # an LM358 hears what is at its GND
                             *(([{"id": "mcu", "type": "d1-mini"}, {**R, "value": ohms}], ["mcu:%s r:1" % pin, "r:2 mcu:%s" % to]) for ohms, pin, to in (("47k", "D3", "GND"), ("1k", "D3", "3V3"), ("1k", "D8", "GND"), ("1k", "D5", "GND"))),      # too weak to keep the board from starting, the right way, and a pin that doesn't decide that
                             *(([{"id": "mcu", "type": "d1-mini"}, {**R, "value": "18k"}, {**R2, "value": "10k"}, DIODE, source], ["mcu:D3 r:1", "r:2 mcu:GND", "mcu:D3 r2:1", "r2:2 d:K", "d:A %s" % plus, "%s mcu:GND" % minus])
                               for source, plus, minus in (({"id": "psu", "type": "supply"}, "psu:+", "psu:-"), ({"id": "x", "type": "module", "name": "Terminal", "pins": ["1 contact", "2 ground"]}, "x:1", "x:2"))),      # two resistors that measure a supply hold the pin high, also if nobody knows its volts
                             ([{"id": "mcu", "type": "lilygo-t-display-s3", "size": "basic"}, {**GYRO, "address": "0x15"}], ON_SDA),                 # without a touch panel nothing else is there
                             ([{"id": "mcu", "type": "m5stack-cardputer-adv"}, {**GYRO, "address": "0x18"}], ["mcu:5V.1 imu:VCC", *ON_SDA[1:2], "mcu:GPIO2 imu:SDA", "mcu:GPIO1 imu:SCL"]),          # its sound chip is on other pins
                             *(([{"id": "mcu", "type": "nano-r4"}, LED, {**R, "value": ohms}], ["mcu:5V led:A", "led:C r:1", "r:2 mcu:%s" % pin]) for ohms, pin in (("470", "D3"), ("150", "GND"))),            # less than the pin may take, and no pin at all
                             *(([UNO, {"id": "psu", "type": "supply", "volts": 12}, NPN, {**R, "value": base}, {**R2, "value": load}], [by + " r:1", "r:2 q:B", "q:%s psu:%s" % rail, "mcu:GND psu:-", "psu:%s r2:1" % ("-" if rail[1] == "+" else "+"), "r2:2 q:%s" % ("E" if rail[0] == "C" else "C")])
                               for base, load, by, rail in (("1k", "330", "mcu:D3", ("C", "+")), ("100k", "330", "psu:+", ("E", "-")))),                       # with the load at E it only follows the pin, and in an amplifier it never closes
                             *(([UNO, FROM(12), NPN, FAN, DIODE, *pair], ["psu:- mcu:GND", "mcu:D3 q:B", "psu:+ q:C", "q:E fan:+", "fan:- psu:-", "d:A psu:-", "d:K fan:+", *more]) for pair, more in (([], []), ([{**NPN, "id": "p", "size": "BC327"}], ["q:B p:B", "p:E q:E", "p:C psu:-"]))),    # E follows B, so the base takes next to nothing, also in a push-pull pair
                             ([FROM(12), *({**NPN, "id": id, "size": "2N3906"} for id in "qp"), {**R, "value": "10k"}, R2], ["psu:+ q:E", "psu:+ p:E", "q:B p:B", "q:B q:C", "q:C r:1", "r:2 psu:-", "p:C r2:1", "r2:2 psu:-"]),      # a current mirror, which never closes
                             ([UNO, {**R, "value": "220"}, *({**one, "color": color} for one, color in zip(ROW, ("red", "yellow", "green")))], [*("mcu:D%d %s:A" % (i, one["id"]) for i, one in enumerate(ROW, 2)), *(one["id"] + ":C r:1" for one in ROW), "r:2 mcu:GND"]),       # a traffic light, where one is on at a time
                             ([UNO, {**R, "id": "all", "value": "100"}, *({**R, "id": "r%d" % i, "value": "220"} for i in range(3)), *ROW], ["mcu:D3 all:1", *(wire for i, one in enumerate(ROW) for wire in ("all:2 r%d:1" % i, *in_row("r%d:2" % i, [one], "mcu:GND")))]),              # 16 mA in all
                             *(([FROM(12), *ROW[:many], NPN, {**R, "value": "220" if many == 1 else "47"}, R2, *more], [*in_row("psu:+", ROW[:many], "q:C"), "q:E r:1", "r:2 psu:-", "psu:+ r2:1", "r2:2 q:B", *wires]) for many, more, wires in (           # always 15 to 20 mA, whatever the supply has
                                 (1, [{"id": "z", "type": "zener", "volts": 5.1}], ["z:K q:B", "z:A psu:-"]), (2, [{**NPN, "id": "p"}], ["p:C q:B", "p:B q:E", "p:E psu:-"]))),
                             ([UNO, {**R, "value": "220"}, LED, BUTTON], [*in_row("mcu:5V", [LED], "r:1"), "r:2 mcu:GND", "led:A b:1", "led:C b:2"]),            # a button that puts it out
                             ([UNO, SWITCH, {**R, "value": "220"}, LED, {**LED, "id": "two", "color": "blue"}], ["mcu:5V r:1", "r:2 s:COM", *in_row("s:1", ROW[:1], "mcu:GND"), *in_row("s:2", ROW[1:2], "mcu:GND")]),          # a switch for red or blue
                             ([UNO, *({**R, "id": "r%d" % i, "value": "150"} for i in range(3)), *({**LED, "id": "l%d%d" % (i, k)} for i in range(3) for k in range(3))], [*("mcu:D%d r%d:1" % (i + 2, i) for i in range(3)), *(wire for i in range(3) for k in range(3) for wire in ("r%d:2 l%d%d:A" % (i, i, k), "l%d%d:C mcu:D%d" % (i, k, k + 8)))]),             # a matrix
                             *(([UNO, {**R, "value": "100"}, *more], ["mcu:A0 r:1", *wires]) for more, wires in (                             # these pins only listen: to a button,
                                 ([BUTTON], ["r:2 b:1", "b:2 mcu:GND"]), ([BUTTON], ["r:2 mcu:5V", "mcu:A0 b:1", "b:2 mcu:GND"]), ([{**R2, "value": "100"}], ["r:2 mcu:5V", "mcu:A0 r2:1", "r2:2 mcu:GND"]),        # or to what two resistors make of a supply
                                 ([{**R2, "value": "10k"}, GATE, FAN, FROM(12), DIODE], ["r:2 mcu:GND", "mcu:D3 q:G", "r2:1 q:G", "r2:2 mcu:GND", "q:S mcu:A0", "q:D fan:-", "fan:+ psu:+", "psu:- mcu:GND", "d:A q:D", "d:K psu:+"]))),       # or to the current of a motor
                             ([UNO, DIGIT, *SEGMENTS, R, NPN], [*SEGMENTED, "d:COM q:C", "q:E mcu:GND", "mcu:D10 r:1", "r:2 q:B"]),            # a digit over a transistor
                             ([UNO, {**R, "value": "150"}, *ROW[:2], *({**one, "id": one["id"] + name} for name in "ab" for one in (R, NPN))], ["mcu:D3 r:1", *(wire for name, one, pin in zip("ab", ROW, ("D8", "D9")) for wire in (*in_row("r:2", [one], "q%s:C" % name), "q%s:E mcu:GND" % name, "mcu:%s r%s:1" % (pin, name), "r%s:2 q%s:B" % (name, name)))]),            # two digits that take turns
                             ([UNO, {"id": "uln", "type": "chip", "name": "ULN2803A", "pins": ["IN1 in", "OUT1 out", "GND ground", "COM power"], "takes": [0, 50], "ma": 1}, {**R, "value": "82"}, *ROW[:2]],
                              ["mcu:D3 uln:IN1", "uln:GND mcu:GND", "uln:COM mcu:5V", "mcu:5V r:1", *in_row("r:2", ROW[:1], "uln:OUT1"), *in_row("r:2", ROW[1:2], "uln:OUT1")]),          # 27 mA. Nobody here knows what a chip of the user's own can take
                             ([FROM(9), R, {**R2, "value": "220"}, *ROW], ["psu:+ r2:1", *in_row("r2:2", ROW[:1], "psu:-"), *in_row("r2:2", ROW[1:2], "psu:-"), "psu:+ r:1", *in_row("r:2", ROW[2:], "psu:-")]),     # each of the two gets half of 32 mA
                             ([FROM(12), *({**one, "color": "white"} for one in ROW), {**R, "value": "150"}], ["psu:+ r:1", *in_row("r:2", ROW, "psu:-")]),                # white ones take 9 V of it, and red ones would take 5
                             *(([{"id": "mcu", "type": board}, *some], wires) for board in ("uno-r4-wifi", "nano-r4", "feather-rp2040", "feather-esp32-s3", "lilygo-t-display-s3") for some, wires in (([AIR], QWIIC), ([SHT, SCREEN, CO2], chain("mcu", "sht", "oled", "co2")))),
                             ([PLUS, SHT, INDOOR], chain("mcu", "sht", "air")),
                             ([UNO, SHT, SCREEN], [*loose("sht"), *chain("sht", "oled")]),                     # an Uno R3 has no such socket, and these take 5 V
                             ([BREAD, {**PICO, "on": "bb"}, {**SHT, "on": "bb"}, SCREEN], [*(wire.replace("oled:VCC", "sht:VIN").replace("oled:", "sht:") for wire in I2C), *chain("sht", "oled")]),          # one in a breadboard, and the next at its socket
                             ([R4, {"id": "adc", "type": "ads1115-stemma-qt"}, KNOB], [*chain("mcu", "adc"), "adc:AVDD pot:VCC", "adc:AGND pot:GND", "adc:A0 pot:OUT"]),
                             ([BREAD, {"id": "mcu", "type": "nano-r4", "on": "bb"}, {**AIR, "on": "bb"}], QWIIC),                                 # the socket stays out of the breadboard
                             ([UNO, {"id": "b", "type": "buzzer"}], ["mcu:D8 b:+", "mcu:GND b:-"]),                                         # its chip may give 40 mA
                             ([CAM, FTDI], UPLOAD),                                                                                        # where its programs come in
                             ([CAM, {"id": "psu", "type": "supply", "volts": 3.3}], ["psu:+ mcu:3V3", "psu:- mcu:GND"]),                       # or fed past its regulator
                             ([PICO, PLUG, {**PLUG, "id": "j2"}], ["mcu:GP4 j:1", "mcu:GP5 j:2", "mcu:GP4 j2:1", "mcu:GP5 j2:2"]),                 # two sockets for one bus
                             ([PICO, {**R, "value": "2M"}, {**R2, "value": "1M"}, {**PLUG, "id": "cell", "pins": ["P contact", "N contact"]}, {"id": "ldo", "type": "chip", "name": "REF35250", "pins": ["VIN contact", "EN in"]}, {"id": "chg", "type": "chip", "name": "CN3065", "pins": ["BAT contact", "FB in", "GND contact"]}],
                              ["mcu:GP26 r:1", "r:2 cell:P", "mcu:GP26 r2:1", "r2:2 cell:N", "ldo:VIN cell:P", "ldo:EN cell:P", "chg:BAT cell:P", "chg:FB cell:P", "chg:GND cell:N"]),          # two resistors that measure a battery behind its protection
                             *(([{**MKR, "type": kind}, CELL, SENSOR, *more], [*IN_SOCKET, *wires, "far:GND mcu:GND"]) for kind, more, wires in (                            # 5 V beside a battery, also without USB:
                                 ("waveshare-p4-touch-lcd-7b", [], ["mcu:5V far:VCC"]),                                                     # from a converter on the board
                                 ("xiao-nrf54l15", [FROM(5)], ["psu:- mcu:GND", "psu:+ mcu:5V", "mcu:5V far:VCC"]),                           # from a supply at the same pin
                                 ("xiao-esp32-c6", [PLUG], ["j:1 mcu:5V", "j:2 mcu:GND", "mcu:5V far:VCC"]),                                  # or from a socket, for all that anybody knows
                                 ("xiao-esp32-c6", [FROM(5), DIODE, {**DIODE, "id": "d2"}], ["psu:- mcu:GND", "psu:+ d:A", "d:K far:VCC", "mcu:5V d2:A", "d2:K far:VCC"]))),         # or from there as soon as USB is gone
                             ([PICO], ["mcu:VBUS mcu:VSYS"]),                                                                              # a board that gives itself power
                             ([UNO, STRIP, SWITCH], ["mcu:5V s:COM", "s:1 strip:VCC", "mcu:GND strip:GND", "mcu:D6 strip:DIN"]),            # a switch in the power line
                             ([UNO, STRIP, SWITCH], ["mcu:5V strip:VCC", "strip:GND s:COM", "s:1 mcu:GND", "mcu:D6 strip:DIN"]),            # and in the ground line
                             ([UNO, LED, {**R, "value": "100"}], ["mcu:D2 r:1", "r:2 led:A", "led:C mcu:GND"]),                             # the pin takes a part of the 5 V
                             ([UNO, *ROW, *({**R, "id": "r%d" % i, "value": "100"} for i in range(3))], [wire for i, one in enumerate(ROW) for wire in ("mcu:3V3 r%d:1" % i, *in_row("r%d:2" % i, [one], "mcu:GND"))]),          # 43 of the 50 mA that this pin gives
                             *(([board, {**CELL, "size": "9V"}, {**PUMP, "ma": ma}], ["cell:+ mcu:VIN", "cell:- mcu:GND", "mcu:5V pump:+", "mcu:GND pump:-"]) for board, ma in ((UNO, 200), (R4, 400))),        # a converter makes 400 mA with 5 V out of 222 with 9
                             ([{**CELL, "size": "4xAA", "name": "4xAA NiMH"}, {**PUMP, "ma": 1500}], ["cell:+ pump:+", "cell:- pump:-"]),
                             *(([board, {**CELL, "name": "CR2032"}, {**PUMP, "ma": 100}], ["cell:+ mcu:" + pin, "cell:- mcu:GND", "mcu:%s pump:+" % out, "mcu:GND pump:-"]) for board, pin, out in ((R4, "VRTC", "5V"), (BLACK, "VBAT", "3V3"))),              # that one only keeps the clock running
                             ([{"id": "mcu", "type": "heltec-lora32-v4"}, CELL, {**FROM(5), "name": "Solar panel 5V 1W"}, {**PUMP, "ma": 400}], ["cell:+ mcu:BAT+", "cell:- mcu:BAT-", "psu:+ mcu:SOL+", "psu:- mcu:SOL-", "mcu:3V3 pump:+", "mcu:GND pump:-"]),              # and that one only charges the battery
                             ([PICO, DIGIT, *SEGMENTS], [*(wire.replace("mcu:D", "mcu:GP") for wire in SEGMENTED), "d:COM mcu:GND"]),             # 38 of the 50 mA that all pins of a Pico may give together
                             ([UNO, REGISTER, DIGIT, *({**one, "value": "270"} for one in SEGMENTS)], [*REGISTERED, "d:COM mcu:GND"]),                 # about 74 of 70 mA, but a digit that needs 2 V takes less
                             ([PICO, *({**LED, "id": "l%d" % i} for i in range(7)), *({**R, "id": "r%d" % i, "value": "68"} for i in range(7))], [wire for i in range(7) for wire in ("mcu:GP%d r%d:1" % (i + 2, i), "r%d:2 l%d:A" % (i, i), "l%d:C mcu:GND" % i)]),              # nobody knows if they are ever on together
                             *(([PICO, TANK[1], NPN, {**NPN, "id": "p", "size": size}, {**R, "value": "100k"}, PUMP], ["psu:- mcu:GND", *DRIVEN[:2], "q:E p:B", "p:E psu:-", "q:C pump:-", "p:C pump:-", "pump:+ psu:+"]) for size in ("2N2222", "BC337")),         # two in a row amplify a lot
                             ([UNO, TANK[1], {**NPN, "size": "BC547"}, {**NPN, "id": "p", "size": "BC327"}, R, PUMP], ["psu:- mcu:GND", "mcu:D3 r:1", "r:2 q:B", "q:C p:B", "p:E psu:+", "q:E pump:+", "p:C pump:+", "pump:- psu:-"]),             # and so do an NPN and a PNP one. The first one only takes what the base of the other one does
                             ([UNO, RELAY, NPN, {**R, "value": "10k"}, DIODE], COILED),                                                        # 0.43 mA are enough for 72
                             ([R4, FROM(12), {**PUMP, "ma": 400}], ["psu:+ mcu:VIN", "psu:- mcu:GND", "mcu:5V pump:+", "mcu:GND pump:-"]),                      # a converter makes its 5 V, and that loses next to nothing
                             ([UNO, {**GATE, "name": "IRF520"}, TANK[1], PUMP, {**R, "value": "10k"}], [wire.replace("GP2", "D3") for wire in PUMPED]),                       # with 5 V it opens far enough for 300 mA
                             ([UNO, FROM(12), {**GATE, "name": "IRF520"}, {**NPN, "id": "p"}, {**R, "value": "1k"}, {**R2, "value": "10k"}, {**PUMP, "ma": 1500, "takes": [3, 13]}],               # and a transistor brings the 12 V of a supply to its gate
                              ["psu:- mcu:GND", "mcu:D3 r:1", "r:2 p:B", "p:E psu:-", "p:C q:G", "r2:1 psu:+", "r2:2 q:G", "q:S psu:-", "q:D pump:-", "pump:+ psu:+"]),
                             *(([{**FROM(5), "name": "5V 5A"}, SWITCH, *parts], ["psu:+ s:COM", "s:1 pump:+", "pump:- psu:-", *wires]) for parts, wires in (
                                 ([{**SWITCH, "id": "t"}, {**PUMP, "ma": 800}], ["psu:+ t:COM", "t:1 pump:+"]),                                         # two side by side share what the pump takes
                                 ([{**PUMP, "ma": 400}, {**PUMP, "id": "p", "ma": 400}], ["s:2 p:+", "p:- psu:-"]))),                                     # and these two are never on together,
                             *(([{**FROM(5), "name": "5V 500mA"}, {"id": "f", "type": "fuse"}, SWITCH, {**PUMP, "ma": 400}, {**PUMP, "id": "p", "ma": 400}], ["psu:+ f:1", *wires]) for wires in (              # which a fuse in front and the supply know, too,
                                 ["f:2 s:COM", "s:1 pump:+", "s:2 p:+", "pump:- psu:-", "p:- psu:-"], ["f:2 pump:+", "f:2 p:+", "pump:- s:1", "p:- s:2", "s:COM psu:-"])),                     # also with the switch in the ground line,
                             ([FROM(12), {"id": "c_12v", "type": "capacitor-ceramic"}, {**FROM(12), "id": "neg"}, UNO], ["psu:- mcu:GND", "neg:+ mcu:GND", "neg:- c_12v:1", "c_12v:2 psu:+"]),                     # none is sold for 12 V, so that is the supply it belongs to
                             ([UNO, SWITCH, PUMP, {**PUMP, "id": "p"}], ["mcu:5V s:COM", "s:1 pump:+", "s:2 p:+", "pump:- mcu:GND", "p:- mcu:GND"]),                      # and a board
                             ([UNO, {"id": "psu", "type": "supply", "name": "5V 20A"}, {**STRIP, "count": 300}], ["psu:+ strip:VCC", "psu:- strip:GND", "mcu:GND psu:-", "mcu:D6 strip:DIN"]),               # its name says that it gives enough
                             ([UNO, {"id": "rgb", "type": "rgb-led"}, {**R, "value": "150"}, {**R2, "value": "100"}], ["mcu:5V r:1", "r:2 rgb:R", "mcu:5V r2:1", "r2:2 rgb:B", "rgb:COM mcu:GND"]),           # blue takes more of it than red
                             ([{**part, "value": "220"} if part["id"] == "r3" else part for part in BLINK], BLINKS),                         # an NE555 loses 1.4 V
                             ([PICO, LED, BUTTON, R], ["mcu:3V3 r:1", "r:2 b:1", "b:2 led:A", "led:C mcu:GND"]),                            # an LED that a button switches
                             ([PICO, {**SENSOR, "takes": [3, 5.5]}, R], ["mcu:3V3 r:1", "r:2 far:VCC", "mcu:GND far:GND", "mcu:GP3 far:TRIG", "far:ECHO mcu:GP2"]),      # power through a resistor
                             ([PICO, R, {**R, "id": "r1"}, {**R2, "value": "3.3k"}], ["mcu:VBUS r:1", "r:2 r1:1", "r1:2 mcu:GP4", "mcu:GP4 r2:1", "r2:2 mcu:GND"])):     # 3.1 V from a divider of three
            self.assertEqual([p for p in look(parts, wires) if "room for" not in p["message"]], [])
        self.assertEqual(look([PORTS, OLED, BUTTON], ["mcu:VDD oled:VCC", "mcu:GND oled:GND", "mcu:P0.26 oled:SDA", "mcu:P0.27 oled:SCL", "mcu:P0.13 b:1", "mcu:GND b:2"]), [])     # P0.13 isn't the 13th pin called P0
        self.assertNotIn("belongs to", str(look([PICO, CHARGER, CELL, DIODE, {**CELL, "id": "sun"}], CHARGED + ["sun:+ chg:OUT+", "sun:- mcu:GND"])))      # another source beside a charger is no battery of its own
        self.assertNotIn("only while USB", str(look([PICO, CHARGER, CELL, DIODE], CHARGED + ["mcu:VBUS chg:IN+", "mcu:GND chg:IN-"])))             # a charger has to wait for USB
        for board_type, pin in (("feather-nrf52840", "BAT"), ("waveshare-s3-amoled-1-43", "VBAT"), ("waveshare-s3-amoled-2-41", "VBAT")):    # one line with the socket: it takes a battery as well, or gives what is in there
            board = {**MKR, "type": board_type}
            self.assertEqual(look([board, CELL], ["cell:+ mcu:%s" % pin, "cell:- mcu:GND"]) + look([board, CELL, PUMP], IN_SOCKET + ["mcu:%s pump:+" % pin, "mcu:GND pump:-"]), [])
        begun = look([BREAD, {**R, "on": "bb:5t.j"}, {**LED, "on": "bb:20t.j"}], [])                      # parts first, wires later
        self.assertEqual([(p["field"], p["level"]) for p in begun], [("parts.1", "warning"), ("parts.2", "warning")])

    def test_a_current_that_nobody_has_said(self):
        """Four servos are far too much for the 5V pin of an Uno. They aren't in the catalogue, so the plan has to say what they draw. A supply of their own is right either way."""
        servo = {"type": "module", "name": "Servo", "takes": [4.8, 7.2], "pins": ["VCC power", "GND ground", "SIG in"]}
        for said, supply, words in (({}, "mcu:5V", "doesn't know how much current s0, s1, s2 and s3 can draw, and 5V of mcu can give only 450 mA"), ({"ma": 500}, "mcu:5V", "up to 2000 mA are needed"),
                                    ({"ma": 50}, "mcu:5V", None), ({"ma": 0}, "mcu:5V", None), ({}, "psu:+", None)):
            with self.subTest(said=said, supply=supply):
                found = look([UNO, {"id": "psu", "type": "supply"}, *({**servo, **said, "id": "s%d" % i} for i in range(4))],
                             ["mcu:GND psu:-"] + [w for i in range(4) for w in ("%s s%d:VCC" % (supply, i), "mcu:GND s%d:GND" % i, "mcu:D%d s%d:SIG" % (i + 3, i))])
                about = [p["message"] for p in found if " mA" in p["message"]]
                self.assertEqual(len(about), bool(words), about)
                self.assertIn(words or "", "".join(about))
        # a part with two power pins warns whichever pin sits on a board's rail, deduplicated per rail, without double-counting known ma
        driver = {"id": "drv", "type": "module", "name": "Motor driver", "pins": ["VCC power", "VM power", "GND ground", "IN in"]}
        common = ["mcu:GND psu:-", "mcu:GND drv:GND", "mcu:D6 drv:IN"]
        for pins, feed, want in ((["VCC power", "VM power", "GND ground", "IN in"], ["psu:+ drv:VCC", "mcu:5V drv:VM"], ["current drv can draw, and 5V of mcu can give only 450 mA"]),
                                 (["VM power", "VCC power", "GND ground", "IN in"], ["psu:+ drv:VCC", "mcu:5V drv:VM"], ["current drv can draw, and 5V of mcu can give only 450 mA"]),
                                 (["VCC power", "VM power", "GND ground", "IN in"], ["mcu:5V drv:VCC", "mcu:5V drv:VM"], ["current drv can draw, and 5V of mcu can give only 450 mA"]),
                                 (["VCC power", "VM power", "GND ground", "IN in"], ["mcu:3V3 drv:VCC", "mcu:5V drv:VM"], ["3V3 of mcu", "5V of mcu"])):
            with self.subTest(pins=pins[:2], feed=feed):
                about = [p["message"] for p in look([UNO, {"id": "psu", "type": "supply"}, {**driver, "pins": pins}], [*feed, *common]) if " mA" in p["message"]]
                self.assertEqual(len(about), len(want), about)
                for text, got in zip(want, about):
                    self.assertIn(text, got)
                    self.assertNotIn("drv and drv", got)
        # known whole-part ma on a two-power-pin part is still counted once per rail, independent of pin declaration order
        known_two_pin = look([UNO, {**driver, "ma": 300}], ["mcu:5V drv:VCC", "mcu:5V drv:VM", "mcu:GND drv:GND", "mcu:D6 drv:IN"])
        self.assertEqual([p for p in known_two_pin if p["level"] == "error" or " mA" in p["message"]], [])
        for pins in (["VCC power", "VM power", "GND ground", "IN in"], ["VM power", "VCC power", "GND ground", "IN in"]):
            for ma, want in ((300, None), (900, "5V of mcu can give 450 mA, but up to 900 mA are needed")):
                with self.subTest(pins=pins[:2], ma=ma):
                    found = look([UNO, {"id": "psu", "type": "supply"}, {**driver, "pins": pins, "ma": ma}], ["psu:+ drv:VCC", "mcu:5V drv:VM", *common])
                    self.assertFalse([p for p in found if p["level"] == "error"], found)
                    about = [p["message"] for p in found if " mA" in p["message"]]
                    self.assertEqual(len(about), bool(want), about)
                    if want:
                        self.assertIn(want, about[0])
                        self.assertIn("If only the logic of drv runs on this pin, its share is much smaller, but everything on the pin together must stay under 450 mA", about[0])
        # every case, worked out a second way: a part of the user's own draws its ma from each rail that it hangs on, one of the catalogue only from that of its first power pin
        limits, catalogue = {"5V": 450, "3V3": 50}, {"kind": "chip", "name": "Motor driver", "mm": [20, 12], "rows": [[2.5, 2.5, "right", "VCC VM GND IN"]]}
        feeds = {"one rail": ("mcu:5V", "mcu:5V"), "two rails": ("mcu:3V3", "mcu:5V"), "a rail and a supply": ("psu:+", "mcu:5V")}
        for own, order, feed, others, ma in itertools.product((True, False), ("VCC VM", "VM VCC"), feeds, ((100,), (250, 250)), (None, 0, 300, 900)):        # with 2 x 250 mA, the pin gives too much already
            said, on = {} if ma is None else {"ma": ma}, dict(zip(("VCC", "VM"), feeds[feed]))
            roles = {**dict.fromkeys(order.split(), "power"), "GND": "ground", "IN": "in"}
            part = {**driver, "pins": [" ".join(pin) for pin in roles.items()], **said} if own else {"id": "drv", "type": "drv8833"}
            fans = [{"id": "fan%d" % i, "type": "module", "name": "Fan", "ma": n, "pins": ["VCC power", "GND ground"]} for i, n in enumerate(others)]
            counts, want = [on[pin].partition(":")[2] for pin in order.split()[:None if own or ma is None else 1]], []
            for rail, limit in limits.items():
                draws = [(fan["ma"], fan["id"]) for fan in fans if rail == "5V"] + [(ma, "drv")] * (ma is not None and rail in counts)
                if ma is None and rail in counts:
                    want.append("Hardwire doesn't know how much current drv can draw, and %s of mcu can give only %d mA. Look it up in the datasheet%s, or use another supply" % (rail, limit, " and put it into the plan as ma" * own))
                if (total := sum(n for n, _ in draws)) > limit:
                    most, who = max(draws, key=lambda one: one[0])
                    want.append("%s of mcu can give %d mA, but up to %d mA are needed, %d of them for %s. Give it a supply of its own and join the grounds%s" % (
                        rail, limit, total, most, who, ". If only the logic of drv runs on this pin, its share is much smaller, but everything on the pin together must stay under %d mA" % limit if who == "drv" and own and feed != "one rail" else ""))
            with self.subTest(own=own, order=order, feed=feed, others=others, ma=ma), mock.patch.dict(wiring.TYPES, {"drv8833": {**catalogue, "pins": roles, **said}}):
                found = look([UNO, {"id": "psu", "type": "supply"}, *fans, part], ["%s drv:%s" % (on[pin], pin) for pin in on] + common + [w for fan in fans for w in ("mcu:5V %s:VCC" % fan["id"], "mcu:GND %s:GND" % fan["id"])])
                self.assertCountEqual([p["message"] for p in found if " mA" in p["message"]], want)

    def test_advice_for_a_crowded_pin_mends_it(self):
        parts, wires = WARNINGS["more wires than a pin can take"][:2]
        for parts, wires, lead in ((parts, wires, "mcu:3V3 bb:tp"), ([*parts, BREAD], wires, "mcu:3V3 bb:tp"),
                                   ([BREAD, WIDE, OLED, AIR], [w.replace("GP4", "GPIO23").replace("GP5", "GPIO22") for w in wires], "mcu:3V3 bb:tp"),
                                   ([MINI, PICO, *BUTTONS], ["mcu:GND bb:1t"] + ["bb:1t b%d:1" % i for i in range(7)] + ["mcu:GP%d b%d:2" % (i, i) for i in range(7)], "bb:1t bb:2t")):       # a strip has five holes
            rounds = 0
            while crowded := [p["message"] for p in look(parts, wires) if "room for" in p["message"]]:
                rounds += 1
                self.assertLess(rounds, 9, crowded)
                steps = re.findall(r"(\S+) to ([^\s,]+)", crowded[0].partition("such as ")[2])
                parts = [*parts, BREAD] if "Add a breadboard" in crowded[0] else parts
                wires = [w for w in wires if steps[0][0] not in w.split()] + [" ".join(step) for step in steps]
            self.assertIn(lead, wires)
            self.assertEqual(look(parts, wires), [])

    def test_finds_free_places_on_a_breadboard(self):
        loose = [{**part, "on": "bb"} for part in (OLED, {**OLED, "id": "two", "address": "0x3D"}, AIR, {"id": "k", "type": "potentiometer"}, BUTTON, LED, R, {**CHIP, "pins": ["1 ground", "2 in", "3 out", "4 power"]})]
        wires = BUS + ["bb:tp two:VCC", "bb:tn two:GND", "oled:SDA two:SDA", "oled:SCL two:SCL", "bb:tp k:VCC", "bb:tn k:GND", "k:OUT mcu:GP26", "b:1 mcu:GP15", "b:2 bb:tn",
                       "mcu:GP16 r:1", "r:2 led:A", "led:C bb:tn", "bb:tn timer:1", "bb:tp timer:4", "mcu:GP17 bb:1t.h", "bb:1t.g timer:2"]
        done, _ = wiring.complete(plan([PICO, *loose, BREAD], wires))
        self.assertEqual(wiring.check(done), [])                        # so no two of them share a strip, and none is in one that a wire uses
        self.assertEqual(wiring.complete(done)[0], done)                # the places are written down
        lies = [wiring.Part(row, 0).body(wiring.Part(BREAD, 0), row["on"][3:], row.get("turn", 0)) for row in done["parts"] if "on" in row]
        for i, (x, y, w, d) in enumerate(lies):
            self.assertFalse([other for other in lies[:i] if abs(x - other[0]) < w + other[2] and abs(y - other[1]) < d + other[3]])
        for part, words in (({**OLED, "on": "bb", "turn": 90}, "doesn't fit there. It fits for example at bb:3b.a with turn 0"), ({**UNO, "on": "bb"}, "has no free place for mcu"),
                            ({"id": "mcu", "type": "lilygo-t-display-s3", "size": "touch", "on": "bb"}, "has no free place for mcu")):         # its glass covers the last hole beside each pin
            self.assertIn(words, wiring.complete(plan([BREAD, part], []))[1][0]["message"])

    def test_rows_are_named_as_on_a_real_breadboard(self):
        """With column 1 on the left, a is the lowest row and j the highest. So a chip with its notch on the left has pin 1 in row e. Up to version 1.2 all of that was in a mirror: such a plan is read as it was meant."""
        for kind, columns, rail in (("breadboard-mini", 17, 0), ("breadboard", 30, 25), ("breadboard-full", 63, 50)):
            bread = wiring.Part({**BREAD, "type": kind}, 0)
            ends = [bread.places["%d%s" % (column, row)] for column, row in ((1, "t.j"), (columns, "b.a"))]
            self.assertEqual([round(a + b, 2) for a, b in zip(*ends)], [round(n, 1) for n in bread.size])                # the holes are in the middle of it
            self.assertLess(bread.places["1t.j"][1], bread.places["1b.a"][1])
            self.assertEqual(len(bread.places), 10 * columns + 4 * rail)
        chip, older = wiring.Part(CHIP, 0), plan([BREAD, UNO, {**CHIP, "on": "bb:9b.f"}, {**R, "on": "bb:20t.a"}], [*TIMER, "mcu:D3 bb:20t.b"])
        self.assertEqual({pin: hole for pin, hole in chip.holes(bread).items() if pin in "1458"}, {"1": "9b.e", "4": "12b.e", "5": "12t.f", "8": "9t.f"})
        today = plan([BREAD, UNO, CHIP, {**R, "on": "bb:20t.j"}], [*TIMER, "mcu:D3 bb:20t.i"])
        self.assertEqual(wiring.complete(older), wiring.complete(today))

    def test_chips_lie_across_the_gap(self):
        """Each of its two rows of legs is in a half of its own, with the notch on the left and pin 1 in row e"""
        for bread, chip in itertools.product((BREAD, FULL), (*({**CHIP, "on": "bb", "turn": 0, "pins": ["%d io" % (i + 1) for i in range(n)]} for n in (8, 14, 16)), {"id": "timer", "type": "ne555", "on": "bb"}, {"id": "timer", "type": "74hc595", "on": "bb"})):
            with self.subTest(bread["type"], chip=chip):
                chip.pop("turn", None)
                done, _ = wiring.complete(plan([bread, chip], []))
                part = wiring.Part(done["parts"][1], 1)
                holes, n = list(part.holes(wiring.Part(bread, 0)).values()), len(part.places)
                self.assertEqual((part.row["turn"], [hole[-3:] for hole in holes]), (270, ["b.e"] * (n // 2) + ["t.f"] * (n // 2)))
                self.assertEqual(part.joined(part.holes(wiring.Part(bread, 0))), [])

    def test_the_same_on_a_full_breadboard(self):
        """With all in it that has legs for it, each mistake is still found, and the same circuit done right has none"""
        beside = {"uno", "supply", "battery", "tp4056", "dc-motor", "speaker"}
        plugged = lambda parts: [FULL, *(part if part["type"] in beside else {**part, "on": "bb"} for part in parts if part["type"] != "breadboard")]
        for title in ("LED backwards", "5 V from a sensor", "a battery beside the pin for it", "an electrolytic capacitor the wrong way round", "an electrolytic capacitor the wrong way round behind a resistor", "a diode beside a motor the wrong way round",
                      "a transistor with nothing to switch", "C and E swapped", "D and S swapped", "a timer that joins plus and ground"):
            with self.subTest(title):
                (parts, wires, _, words), right = FAULTS[title]
                self.assertIn(words, str([p["message"] for p in look(plugged(parts), wires) if p["level"] == "error"]))
                self.assertEqual([p for p in look(plugged(right[0]), right[1]) if "room for" not in p["message"]], [])
        for title in ("LED without a resistor", "a transistor without a resistor", "a battery that USB would charge"):
            with self.subTest(title):
                parts, wires, _, words = WARNINGS[title]
                self.assertIn(words, str(look(plugged(parts), wires)))
        self.assertIn("VCC of t isn't connected to a supply", str(look(plugged(BLINK), BLINKS[1:])))
        self.assertIn("1 and 8; 2 and 7; 3 and 6; 4 and 5 of timer share a strip", str(look([FULL, UNO, {**CHIP, "on": "bb:60t.j", "turn": 90}], TIMER)))
        many = [PICO, {"id": "out", "type": "74hc595"}, {"id": "t", "type": "ne555"}, NPN, {**GATE, "id": "m"}, CAN, DISC, DIODE, BUTTON, OLED, *({**R, "id": "r%d" % i} for i in range(4)), *({**LED, "id": "l%d" % i} for i in range(4))]
        self.assertEqual({p["on"][:3] for p in wiring.complete(plan(plugged(many), []))[0]["parts"][1:]}, {"bb:"})                 # all of that fits on one

    @unittest.skipUnless(shutil.which("node"), "needs Node.js")
    def test_keeps_the_usb_plug_clear(self):
        """A board on a breadboard needs room for its USB cable. No part and no wire goes there if there is another place, neither in catalogue.py nor on the page."""
        bread, full = wiring.Part(BREAD, 0), lambda parts, wires: wiring.complete(plan([BREAD, *parts], wires))[0]
        plans = [full([XIAO, {**R, "on": "bb:6t.f"}, {**BUTTONS[3], "on": "bb"}, *BUTTONS[:3]], ["r:1 mcu:D1", "bb:5t b0:1", "bb:5t b1:1", "bb:5t b2:1"]),
                 full([{**WIDE, "on": "bb:19t.i", "turn": 90}], ["bb:22t bb:22b"]),                      # the radio module covers three holes of each of these strips
                 full([{**PICO, "on": "bb"}, {**LED, "on": "bb:2t.f"}], []),                                       # no place on the left, so its socket has to point to the right
                 full([{"id": "mcu", "type": "nano", "on": "bb:1b.d", "turn": 270}, *BUTTONS[:5]], ["bb:12t b0:1", "mcu:GND.1 b1:1", "mcu:GND.1 b2:1", "mcu:GND.1 b3:1", "bb:14b b4:1"])]
                                                                                                  # GND is in 14b and 12t, five open holes for five wires. The last one in 14b is for the wire that names 14b
        for kind, t in wiring.TYPES.items():
            if t["kind"] == "board" and not t.get("own"):
                board = {"id": "mcu", "type": kind, "on": "bb"}
                pins = [pin for pin, role in wiring.Part(board, 0).roles.items() if role == "io"][:7]
                done = full([board, *BUTTONS], ["mcu:%s b%d:1" % (pin, i) for i, pin in enumerate(pins)])
                plans += [done] if done else []                                  # the others are too big for a breadboard
        script = """import { readFileSync } from 'node:fs'; import { arrange, plugs } from %s;
            console.log(JSON.stringify(JSON.parse(readFileSync(0, 'utf8')).map((plan) => { const desk = arrange(plan); return { desk: [...desk].map(([id, o]) => [id, o.x, o.y, o.w / 2, o.d / 2]),
              holes: plugs(plan, desk).flat().filter((s) => s.part === 'bb').map((s) => s.pin) }; })))""" % json.dumps((ROOT / "hardwire" / "static" / "netlist.js").as_uri())
        pages = json.loads(subprocess.run(["node", "--input-type=module", "-e", script], input=json.dumps(plans), capture_output=True, text=True, check=True).stdout)
        self.assertGreater(len(plans), 20)
        for i, (one, page) in enumerate(zip(plans, pages)):
            holes, _, _, cables = bread.open([wiring.Part(row, 0) for row in one["parts"]])
            easy = lambda at: all(wiring.clear(at, *box) for box in cables)
            with self.subTest(one["parts"]):
                self.assertTrue(cables)
                self.assertTrue(i < 2 or all(map(easy, bread.places.values())))               # Hardwire found the place, so the plug sticks out over the edge
                self.assertTrue(i < 3 or all(x < 0 for x, _, _, _ in cables))                 # over the left one, if that is free
                self.assertLessEqual(set(page["holes"]), {hole for hole, _, at in holes if easy(at)})
                self.assertEqual(len(set(page["holes"])), len(page["holes"]))                     # one wire in each hole
                (_, x0, y0, w0, d0), *others = page["desk"]
                for id, x, y, w, d in others:
                    self.assertTrue(id in ("mcu", "r") or all(wiring.apart((x - x0 + w0, y - y0 + d0, w, d), box, -0.01) for box in cables), id)

    def test_finds_types_by_ordinary_words(self):
        found = wiring.explain(["OLED", "knob", "button"])["types"]
        self.assertLessEqual({"ssd1306", "potentiometer", "button"}, {kind for kind, card in found.items() if "pins" in card})
        self.assertEqual(wiring.explain(["display"])["types"]["ssd1306"], "OLED display")      # too many for all details
        self.assertLessEqual({"battery", "tp4056"}, set(wiring.explain(["lipo"])["types"]))              # by its size
        some = wiring.explain(["soil", "warp drive"])                   # what it knows comes, whatever else was asked for
        self.assertIn("soil-moisture", some["types"])
        self.assertIn("warp drive", some["unknown"])
        with self.assertRaises(Refused):
            wiring.explain(["warp drive"])

    def test_only_known_parts_pins_and_places(self):
        for parts, wires, field, accepted in (
                ([PICO, OLED], ["mcu:GP99 oled:SDA"], "wires.0.from", "GP4"),
                ([PICO], ["mcu:GP4 oled:SDA"], "wires.0.to", "mcu"),
                ([{"id": "mcu", "type": "arduino"}], [], "parts.0.type", "uno"),
                ([{**OLED, "size": "64x64"}], [], "parts.0.size", "128x32"),
                ([{**SHT, "address": "0x45"}], [], "parts.0.address", "0x44"),
                ([BREAD, {**PICO, "on": "bb:5t.h"}], [], "parts.1.on", {"on": "bb:30t.h", "turn": 90})):
            done, found = wiring.complete(plan(parts, wires))
            self.assertIsNone(done)
            self.assertEqual([p["field"] for p in found], [field])
            self.assertIn(accepted, found[0]["accepted"])
        for part, more, wires in (({**CHIP, "on": "bb:9b.a"}, [], []), ({**PICO, "on": "bb:20t.j", "turn": 90}, [OLED], I2C)):     # a place it suggests has to work
            tried = [[p for p in look([BREAD, {**part, **place}, *more], wires) if more or p["level"] == "error"] for place in look([BREAD, part, *more], wires)[0]["accepted"]]
            self.assertEqual(tried, [[], []])
        for more, unused in (([], ["0x3D"]), ([("two", "0x3D")], None)):                 # and an address has to be free, in whatever order the parts are. The display of this board has 0x3C
            rows = [{**OLED, "id": id, "address": address} for id, address in [("oled", "0x3C"), *more]]
            wires = ["mcu:%s %s:%s" % (pin, row["id"], own) for row in rows for pin, own in (("3V3", "VCC"), ("GND", "GND"), ("GPIO17", "SDA"), ("GPIO18", "SCL"))]
            for some in (rows, rows[::-1]):
                self.assertEqual([(p.get("accepted"), " can have are taken, so give " in p["message"]) for p in look([{"id": "mcu", "type": "heltec-lora32-v4"}, *some], wires) if "I2C address" in p["message"]], [(unused, not unused)])
        for kind, address, last in (("lcd1602-i2c", "0x27", "0x20"), ("lcd1602-i2c", "0x3F", "0x38"), ("ads1115", "0x48", "0x4B")):            # a jumper changes the last digits only. The others belong to another chip
            both = [{"id": id, "type": kind, "address": address} for id in ("a", "b")]
            self.assertEqual([p["accepted"][-1] for p in look([UNO, *both], [wire.replace("3V3", "5V").replace("VIN", "VCC" if "lcd" in kind else "VDD") for wire in ON_BUS("a", "b", sda="mcu:A4", scl="mcu:A5")]) if "I2C address" in p["message"]], [last])
        for kept, clashes in (("", 2), ("a", 1), ("ac", 0), ("abc", 0)):                      # of three with the same address that the program changes, it has to keep two off
            three = look([PICO, *({"id": id, "type": "vl53l0x"} for id in "abc")], [*ON_BUS(*"abc"), *("mcu:GP%d %s:XSHUT" % pin for pin in enumerate(kept, 10))])
            self.assertEqual(sum("I2C address" in p["message"] for p in three), clashes)
        for parts, wires, words in (([UNO, SHT], chain("mcu", "sht"), "mcu has no socket for a Qwiic cable. Take a cable with loose ends"), ([R4, {"id": "p", "type": "bmp280"}], chain("mcu", "p"), "If this one has, its type is bmp280-stemma-qt"), ([R4, GYRO], chain("mcu", "imu"), "With qwiic it says how many it has"),
                                    ([R4, SHT], ["mcu:QWIIC sht:SDA"], "mcu:QWIIC is a whole socket, and the other end isn't one"), ([R4, SHT], ["mcu:QWIIC.2 sht:QWIIC"], "mcu has no pin QWIIC.2"), ([{**CO2, "pins": ["QWIIC_SDA i2c-sda"]}], [], "comes along with qwiic"), ([{**CO2, "type": "chip", "pins": ["1 in"]}], [], "A chip has no such socket"),
                                    ([BREAD, {**CO2, "on": "bb"}], [], "Nothing of co2 goes into a breadboard"), ([{"id": "x", "type": "module", "name": "Bare", "pins": []}], [], "is missing. A module needs it")):
            self.assertIn(words, str(wiring.complete(plan(parts, wires))))
        node = {"id": "mcu", "type": "nodemcu"}                                                     # in Arduino code a plain 5 is GPIO5, and that is not D5. Only one version has the pin VU, and that one covers a whole breadboard
        self.assertIn("5 isn't clear for mcu. Write D5 or GPIO5, which is D1 there", str(wiring.complete(plan([node, BUTTON], ["mcu:5 b:1"]))))
        self.assertIn("13 isn't clear for mcu. Write D13 or GPIO13, which is A5 there", str(wiring.complete(plan([{"id": "mcu", "type": "nano-rp2040-connect"}, BUTTON], ["mcu:13 b:1"]))))
        self.assertIn("has no pin VU with size V2. With size V3 it has", str(wiring.complete(plan([node, BUTTON], ["mcu:VU b:1"]))))
        self.assertIn("mcu is as wide as bb", str(wiring.complete(plan([BREAD, {**node, "size": "V3", "on": "bb"}], []))))
        self.assertEqual(look([BREAD, {**node, "on": "bb"}, BUTTON], ["mcu:GPIO14 b:1", "mcu:GND b:2"]), [])
        micro = {"id": "mcu", "type": "microbit-v2"}                                              # its five rings take crocodile clips. In a breakout it has all of its pins, and goes into a breadboard
        self.assertIn("has no pin P8 with size crocodile clips. With size breakout it has", str(wiring.complete(plan([micro, BUTTON], ["mcu:P8 b:1"]))))
        self.assertIn("With size breakout it goes into one", str(wiring.complete(plan([BREAD, {**micro, "on": "bb"}], []))))
        self.assertEqual(look([BREAD, {**micro, "size": "breakout", "on": "bb"}, BUTTON], ["mcu:P8 b:1", "mcu:GND b:2"]), [])
        for data in ({}, [], {**plan([PICO], []), "extra": 1}, {**plan([PICO], []), "schema": "hardwire-wiring/2"}):
            self.assertIsNone(wiring.complete(data)[0])
        for path in ("../../secret.glb", "/secret.glb", "C:secret.glb", "C:\\secret.glb", "\\\\host\\share\\secret.glb"):
            self.assertIsNone(wiring.complete(plan([{**OLED, "model": path}], []))[0], path)
        self.assertIsNone(wiring.complete({**plan([PICO], []), "enclosure": {"wall": float("nan")}})[0])
        for value in ("0", "0k", "100uF"):
            self.assertIn("must be a resistance", str(wiring.complete(plan([{**R, "value": value}], []))), value)
        self.assertIn("SIG.2 can't be in and out", str(wiring.complete(plan([{"id": "x", "type": "module", "name": "Both", "pins": ["SIG.1 in", "SIG.2 out"]}], []))))
        self.assertIn("P1 is there twice", str(wiring.complete(plan([{"id": "x", "type": "module", "name": "Twin", "pins": ["P1 io", "P1 io"]}], []))))
        self.assertIn("how many volts OUT gives", str(wiring.complete(plan([{"id": "x", "type": "module", "name": "Charger", "pins": ["OUT supply", "GND ground"]}], []))))

    def test_completes_names_and_settings(self):
        done, _ = wiring.complete(plan([{"id": "mcu", "type": "esp32-s3-devkitc-1"}, OLED], ["mcu:8 oled:SDA", "mcu:IO9 oled:SCL", "mcu:gnd oled:GND"]))
        self.assertEqual([w["from"] for w in done["wires"]], ["mcu:GPIO8", "mcu:GPIO9", "mcu:GND"])
        self.assertEqual(done["parts"][1], {**OLED, "size": "128x64", "color": "white", "address": "0x3C"})
        self.assertEqual(wiring.parts(done), {"oled": "SSD1306 128x64 white, I2C 0x3C: SCL GPIO9, SDA GPIO8"})
        for wires, ends in ((chain("mcu", "sht", "oled"), ["mcu", "sht.1", "sht.2", "oled.1"]), (["mcu:QWIIC sht:QWIIC.2", "oled:QWIIC sht:QWIIC"], ["mcu", "sht.2", "oled.1", "sht.1"]),          # a cable is its four wires, and all of them go into one socket
                            ([wire.replace("QWIIC", contact) for contact in ("QWIIC_SDA", "QWIIC_GND", "QWIIC_SCL", "QWIIC_3V3") for wire in chain("oled", "sht", "mcu")], ["oled.1", "sht.1", "sht.2", "mcu"])):
            done = wiring.complete(plan([R4, SHT, SCREEN], wires))[0]["wires"]
            self.assertEqual({tuple(re.sub(r":QWIIC_\w+", "", wire[end]) for end in ("from", "to")) for wire in done}, {tuple(ends[:2]), tuple(ends[2:])})
            self.assertEqual(sorted(("QWIIC" + re.search(r"_\w+", wire[end])[0]) for wire in done for end in ("from", "to")), sorted([*wiring.QWIIC] * 4))
        split = wiring.complete(plan([UNO, BREAD, SHT, AIR], ["bb:tp sht:QWIIC_3V3", "sht:QWIIC_3V3 air:VIN", "mcu:A4 sht:QWIIC_SDA", "sht:QWIIC_SDA air:SDA", "bb:tn sht:QWIIC_GND"]))[0]           # with loose ends, too, also if they lead to several parts
        self.assertEqual([wire[end].partition(":")[2] for wire in split["wires"] for end in ("from", "to") if wire[end].startswith("sht")], ["QWIIC_3V3.1", "QWIIC_3V3.2", "QWIIC_SDA.1", "QWIIC_SDA.2", "QWIIC_GND.1"])
        stick = wiring.Part({"id": "mcu", "type": "m5stack-stickc-plus2"}, 0)                  # two pins of its chip share one contact, and two contacts are called 5V
        self.assertEqual([stick.pin(name) for name in ("G36", "25", "G36/G25", "5V_IN", "5V_OUT")], ["GPIO25", "GPIO25", "GPIO25", "VIN", "5V"])

    def test_batteries(self):
        """Each kind has its own voltage. An older plan could only call a power supply a battery. That is read as one, and says only what its name and its voltage prove. The file keeps what isn't usual."""
        for row, size, volts in (({"size": "3xAA"}, "3xAA", 4.5), ({"size": "9V", "volts": 8.4}, "9V", 8.4), ({"volts": 9}, "9V", 9), ({"volts": 6, "name": "Under the lid"}, "4xAA", 6), ({"volts": 9, "name": "Custom pack"}, "pack", 9), ({"volts": 6, "name": "4R25 lantern battery"}, "pack", 6), ({"name": "4 D cells"}, "pack", 6), ({"name": "PP3"}, "9V", 9), ({"volts": 9, "name": "9V LiPo"}, "9V", 9), ({"name": "4 AAs"}, "4xAA", 6), ({"volts": 4.8, "name": "AA NiMH"}, "4xAA", 4.8), ({"volts": 6, "name": "AA or 18650"}, "4xAA", 6), ({"volts": 3.7, "name": "AA or 18650"}, "18650", 3.7), ({"name": "4S LFP"}, "LiPo", 12.8), ({"volts": 7.4}, "LiPo", 7.4), ({"volts": 9, "size": "LiPo"}, "LiPo", 9), ({"type": "supply", "volts": 3.7}, "LiPo", 3.7), ({"type": "supply", "name": "4xAA NiMH", "volts": 4.8}, "4xAA", 4.8),
                                 ({"type": "supply", "name": "3 AAA cells", "volts": 4.5}, "pack", 4.5), ({"type": "supply", "name": "2S LiPo", "volts": 7.4}, "LiPo", 7.4), ({"type": "supply", "name": "18650 x 2", "volts": 7.4}, "2x18650", 7.4), ({"type": "supply"}, "pack", 5)):
            with self.subTest(row):
                done, _ = wiring.complete(plan([{**CELL, **row}], []))
                self.assertEqual({k: done["parts"][0][k] for k in ("type", "size", "volts")}, {"type": "battery", "size": size, "volts": volts})
                self.assertEqual(wiring.complete(json.loads(wiring.text(done)))[0], done)
        for name, most in {"PP3": 250, "9V LiPo 600mAh": None, "CR2032": 15, "CR 2450": 15, "CR123A": None, "3 AAA": 1000, "4xAA NiMH": None, "4xAA 2A": 2000, "12V 7Ah lead acid": None, "18650": None}.items():              # mA, if somebody says it or its maker does
            self.assertEqual(names.most_from({"type": "battery", "name": name}, 9)[0], most, name)
        for part in ({"id": "psu", "type": "supply"}, {"id": "sun", "type": "supply", "name": "Solar cell"}):
            self.assertEqual(wiring.complete(plan([part], []))[0]["parts"][0]["type"], "supply")
        self.assertEqual(wiring.complete(plan([{**CELL, "mm": [62, 34, 5]}], []))[0]["parts"][0]["mm"], [34, 62, 5])                      # its wires are at a short side
        for row, field in (({"mm": [34, 62]}, "mm"), ({"size": "pack"}, "volts"), ({"type": "zener"}, "volts"), ({"type": "fuse", "value": "500"}, "value"), ({"type": "lm317"}, "volts"), ({"type": "regulator", "volts": 9}, "size"), ({"size": "lipo"}, "size")):
            self.assertEqual([p["field"] for p in wiring.complete(plan([{**CELL, **row}], []))[1]], ["parts.0." + field])

    def test_catalogue(self):
        header = "3V3 5V GPIO2 5V GPIO3 GND GPIO4 GPIO14 GND GPIO15 GPIO17 GPIO18 GPIO27 GND GPIO22 GPIO23 3V3 GPIO24 GPIO10 GND GPIO9 GPIO25 GPIO11 GPIO8 GND GPIO7 GPIO0 GPIO1 GPIO5 GND GPIO6 GPIO12 GPIO13 GND GPIO19 GPIO16 GPIO26 GPIO20 GND GPIO21"
        counted = {kind: " ".join(wiring.split(pin)[0] for pin in wiring.Part({"id": "x", "type": kind}, 0).numbers.values()) for kind, t in wiring.TYPES.items() if "numbers" in t}
        self.assertEqual(counted, dict.fromkeys(("raspberry-pi-3", "raspberry-pi-4", "raspberry-pi-5", "raspberry-pi-zero-2-w"), header))        # from pin 1 to 40, as in the symbol of KiCad
        for kind, t in wiring.TYPES.items():
            with self.subTest(kind):
                self.assertTrue(wiring.card(kind))
                if t.get("own"):
                    continue
                for size in t.get("settings", {}).get("size", [None]):
                    part = wiring.Part({"id": "x", "type": kind, **({"size": size} if size else {})}, 0)
                    self.assertEqual({wiring.split(pin)[0] for pin in part.places}, set(part.roles))
                    labels = t.get("labels", {})
                    self.assertLessEqual(set(labels.get(size, labels)), {*part.places, *part.roles})
                    self.assertLessEqual(set(part.type.get("on_i2c") or ()), set(part.roles))
                named = [*t.get("also", {}).values(), *t.get("notes", ()), *t.get("careful", ()), *t.get("pullups", ()), *t.get("needs", ()), *t.get("analog", ()), *t.get("tolerant", ()), *t.get("gives", ())]
                named += [pin for bus in ("i2c", "spi", "uart") for lines in t.get(bus, ()) for pins in lines.values() for pin in pins] + [*t.get("same", {}), *t.get("same", {}).values()]
                self.assertTrue(all(0 < x < part.size[0] and 0 < y < part.size[1] for x, y in t.get("pads", {}).values()))
                self.assertLessEqual(set(t.get("at_start", ())), set(t.get("careful", ())))
                self.assertLessEqual(set(named), set(part.roles))

    def test_example(self):
        done, found = wiring.read(ROOT / "examples" / "desk-station" / "wiring.json")
        self.assertEqual((len(done["parts"]), [p["level"] for p in found]), (8, ["warning", "warning"]))
        self.assertEqual(wiring.read(ROOT / "examples" / "pocket-synth" / "wiring.json")[1], [])

    def test_diodes(self):
        """Each kind loses its own volts. A plan that says no more than 1N4003 means one that is like a 1N4007. But the legs of all are equally far apart: a plan that version 1.2 has saved only has the name, and its wires go to where they were."""
        for more, size, volts in (({}, "1N5817", 4.7), ({"name": "1N4003"}, "1N4007", 4.3), ({"name": "1n4148W"}, "1N4148", 4.3), ({"name": "Schottky 1N5819"}, "1N5817", 4.7), ({"name": "Beside the relay"}, "1N5817", 4.7), ({"name": "1N4003", "size": "1N5817"}, "1N5817", 4.7)):
            with self.subTest(more):
                done, found = wiring.complete(plan([UNO, {**DIODE, **more}], ["mcu:5V d:A"]))
                self.assertEqual((found, done["parts"][1]["size"], round(wiring.Circuit(done).arrives(("d", "K"))[0], 2)), ([], size, volts))
                self.assertEqual(wiring.complete(json.loads(wiring.text(done)))[0], done)
        for more in ({}, {"name": "1N4148"}, {"name": "1N4003"}, {"type": "zener", "volts": 3.3}):
            bread, diode = wiring.complete(plan([{"id": "bb", "type": "breadboard"}, {**DIODE, "on": "bb:3t.j", **more}], []))[0]["parts"]
            self.assertEqual(wiring.Part(diode, 1).holes(wiring.Part(bread, 0)), {"A": "3t.j", "K": "7t.j"}, more)

    def test_the_name_says_which_one(self):
        """An agent often writes no more than a name. A BC547B isn't the 2N3904 that stands first among the sizes: its legs are the other way round. And a 10k has no 220 ohms, and a 3S LiPo no 3.7 V. If nobody knows the name, or it says two things, or one that a plan can't have, the plan says what it assumes: here with a question mark"""
        for kind, cases in {
            "transistor": {"BC547": "BC547B; BC 547B; BC\u2011547; BC547三极管", "2N3906": "Pump, 2N3906", "2N2222": "2N-2222A", "PNP EBC": "PNP high side", "2N3904": "Q101; FAN12; Fan 12V; Pump 500 mA; GPIO12; Switch for the ESP32-C3; NPN, TO-220; Bus 24V; 2N3904 (NPN EBC); NPN (not PNP)", "PNP ECB": "Q_PNP_ECB",
                           "BC547?": "BC547 or 2N3906; BC547/BC557; BC547 or TIP31C; BC547 (NPN EBC); BC547 PNP; BC547 (NPN or PNP)", "2N3904?": "Q_NPN_BCE; TIP42C; TIP 31C; BD 139; MPSA06; 2SC1815; C945; 13003; D44H11"},
            "mosfet": {"IRLZ44N": "LED strip 12V; U3", "N GDS": "IRF540N; IRFZ44N", "IRLZ44N?": "BUZ11; 30N06; IRLZ44N or IRF520; P-channel MOSFET; N-channel or P-channel MOSFET"}, "74hc00": {"74HC08": "SN74HC08N", "74HC00?": "CD4011BE; 74HC00 or 74HC08"}, "lm358": {"TL072": "TL 072", "LM358": "Preamp 12V; IC12", "LM358?": "LM833N"},
            "regulator": {"LD1117V33 3.3": "LD1117V33", "L7812 12": "LM7812", "L7805 5": "12V to 5V; Main 5V, 1.5A; 5V, 7-35V input; Regulator (7-35V in); 5V, input 7V to 35V", "L7805 5?": "5V/3.3V; L7805 or L7812; L7805 or AMS1117; AMS1117-3.3; 7905; LF33CV; 3V3; 12V to 3.3V; LDO for 3V3"},
            "battery": {"4xAA 6": "4xAA; Holder, 4 AA; AA x 4; AA holder, 4 cells; 4\u00d7AA; 4AA holder; 4节AA电池", "4xAA 6?": "4xAA or 3xAA; 3-4 AA", "9V 9?": "9V or 12V battery; 9V or AA battery", "18650 3.7?": "18650 or CR123A", "LiPo 3.2": "LiFePO4 3.2V",
                        "4xAA 4.8": "4xAA NiMH; 4xAA 4.8V", "pack 7.4": "Battery 7.4V (8.4V full)", "2x18650 7.4": "2 x 18650; 18650 x 2; 2x 18650 3.7V; 2S2P 18650", "18650 3.7": "18650", "9V 9": "9 V block", "LiPo 7.4": "2S LiPo; LiPo 7.4V; LiPo/2S/7.4V", "LiPo 11.1": "3S LiPo; 3S Li\u2011Po; 3S LiPo (9V-12.6V); 11.1V2200mAh LiPo; 11.1 V2200mAh LiPo",
                        "LiPo 3.7": "LiPo 1S; LiPo 3.7V, 4.2V max; LiPo 3.0-4.2V; LiPo 5x30x40mm; Akku; Long life battery; Battery with a JST lead; Battery for the button cell", "pack 11.1": "3S 18650 pack", "pack 12": "12V lead acid; 12 volt battery; 8xAA; 12V7Ah; 12 V7Ah; 12V7.2Ah lead acid", "LiPo 12": "12V100Ah LiFePO4", "pack 3": "CR2032", "pack 4.5": "3 x AAA",
                        "LiPo 12.8": "4S LiFePO4", "LiPo 3.7?": "2S or 3S LiPo; 2-3S LiPo; LiPo or 4xAA; LiPo 3.7V or 7.4V; LiPo 7.4V or 11.1V; 2x 3.7V LiPo; Battery 12V or 72V; NiMH; car battery; coin cell; 12V/24V battery; Battery 72V; Battery for the 12V pump"},
            "supply": {"12": "12V adapter; 12V2A; Boost converter, 12V output; Converter, input 5V to 12V output; Converter from 5V to 12V; 5V input, 5V to 12V boost converter; Supply, input 5V to output 12V; DC-DC converter, output: 12V, 3000VAC isolation; 12V supply, 4kV isolation; 12V supply, 4 kV galvanic isolation; 12V supply, 1500Vrms isolation; 12V supply, isolation voltage 1500V; 1000 VDC isolated converter, 24V input, 12V output; PoE power: 48 V in, isolated 12 V out; Inverter generator with 12V DC output; PSU12V; 5V to 12V boost converter; 12V 5A (60W) supply; 12V/13.8V; S-120-12V; 12\u202fV adapter; 12\u2011V adapter; 12V电源; 12伏电源; Блок питания 12В; 1x 12V adapter; 12V60W adapter; 12 V60W adapter; 5A12V PSU; Netzteil12V2A; 24VDCto12VDC; 24Vin 12Vout; 12V transformer 100VA; 12V supply V2; -12V",
                       "12?": "Adapter 100-240V 12V 2A; AC 230V to DC 12V adapter; 12V DC adapter, 100-240V AC input; 110V/220V AC adapter 12V; Input: 100-240V~50/60Hz, output: 12V 1A; 12V 30A power supply 110V 220V input; 12V adapter (110V or 220V); 12V supply, 110V, 220V; AC-DC 110V 220V 12V 5A; 110V/220V output 12V; 12V output 230V AC input; 230V AC primary, 12V secondary; 12V adapter for 220V outlets; 12V supply with 220V AC outlet; 12V 5A PSU 230V AC; mains adapter 230V 12V; AC220V50Hz12V5A; 12V PSU AC110-240", "24?": "24V power supply 115/230V", "54": "54V DC adapter", "2.5": "2V5 Vref supply; 2V5 supply",
                       "5": "USB charger; PSU 2; 5V 2A; 5V 3A USB-C supply; 12V to 5V; 12 to 5V; 5V supply, input 7-12V; 5V supply, input 7V to 35V; 5V (input 12V); 12V in, 5V out; in 12V out 5V; 5V output 12V input; 12V->5V; 12V转5V; DC 12V/24V to 5V converter; 8V-36V to 5V converter; 5V bench supply; 4.5-5.5V; Supply 2; Power bank 10000mAh; CH32V203 board supply; CH32V307VCT6 supply; Supply for the ATtiny85V",
                       "5?": "AC-AC adapter 9V; AC/AC power supply 12V 2A; AC output: 12V; 12V supply with AC output; Step-up module, MAX output 28V 2A; Boost converter, up to 28V output; Boost converter, output voltage: 28V max; Boost converter, min output 9V; Boost converter, output 5V to 35V; Boost module, input 3V to 32V, output 5V to 35V; Boost module, 3V to 32V input, 5V to 35V output; Step-down converter 1.25V to 35V output; Supply 3V to 12V output; 12V car inverter; Power inverter 300W; 5V EL wire inverter; AC to AC adapter 24V; 110V/220V AC to 5V DC 2A; 5V/12V DC adapter; 12V/5V DC adapter; 5/12V; 3.3V/5V breadboard supply; 9V or 12V adapter; 24V/48V PSU; 0-30V bench supply; adapter 3-12V adjustable; 2 x 12V; 12V x 2; 5V to 12V supply; 12 to 24-volt; 230V to 12V/24V AC; 3V-12V; 3~12V; 12~24-volt; 5 或 12V; 0\u201130\u202fV; 3, 5 or 12V; \u00b112V; 5V and \u00b112V; +12V/-12V; 5V input 12V; 12V AC adapter; 可调电源; 60V bench supply; 120V DC; 230VAC; Lab supply; 0-30V; Buck from 12V; LRS-350-24; PSU 12; V12; 3.3; Power for the 12V pump",
                       "4xAA 6": "4xAA battery", "9V 9": "9V battery", "LiPo 3.7": "LiPo battery", "pack 12": "12V lead acid battery", "pack 12?": "12V battery with 220V AC outlets", "pack 5": "Battery; Battery bank 5V", "LiPo 3.7?": "NiMH pack; car battery; Battery for the 12V pump"},
            "bare-relay": {"12": "SRD-12VDC-SL-C; 12V relay, 10A AC output; HK4100F-DC12V-SHG; G5V-1 12VDC", "5": "SRD-05VDC-SL-C; 10A 250VAC 30VDC; Relay for the 12V pump", "5?": "5V/12V relay; 5-12V relay"}, "lm317": {"5": "LM317 12V to 5V"}, "zener": {"5.1": "5V1; 1N4733A; BZX55C5V1; MM3Z5V1; 1N4733A 5V", "12": "BZX85-C12; 12V 1N4742"}, "tp4056": {"3.7": "5V charger"},
            "resistor": {"10k": "10k; Pull-up 10k, 1%; R_10k; Resistor 1 - 10k; 10\u202fk\u03a9; 10k电阻; 1x 10k", "1k": "1,000 ohm", "4.7k": "4k7; 4.7 kOhm", "330": "330 ohm; Resistor 330; 330r", "47": "47; 47 1%", "220": "Pull-up for the 10k pot; NTC 3950; Row 12; LED 1 R", "220?": "10k/20k divider; 10-20k; 220 or 330 ohm; 0R"}, "trimmer": {"3296W 100k": "3296W-1-104", "3362P 10k": "Contrast", "3362P 10k?": "3386P"},
            "potentiometer": {"100k": "B100K; 100kA", "10k": "Volume", "10k?": "10k or 100k"}, "capacitor": {"10uF": "10 uF 25V", "470uF": "Elko 470; 470uF25V", "1000uF": "Elko; 1,000\u00b5F 16V", "1000uF?": "100-470uF"}, "capacitor-ceramic": {"10nF": "103; 10n", "4.7pF": "4p7", "100nF": "104; Close to the chip"},
            "fuse": {"glass 10A": "10A 250V", "glass 5A": "5 amp", "glass 2A": "2AT; 2\u202fA fuse", "polyfuse 1.1A": "PTC 1.1A hold, 2.2A trip", "glass 500mA": "Fuse 1 at the battery; T500mA", "glass 500mA?": "1A or 2A; 500mA or 10A; 1/2A; Fuse for the 2A motor"}, "relay": {"high": "Active high; High level trigger; 高电平触发", "low": "High power relay", "low?": "High/low level trigger"},
            "rgb-led": {"anode": "RGB LED, common anode; RGB LED CA; 共阳RGB LED", "cathode": "RGB LED; Common cathode (not anode)", "cathode?": "Common anode or common cathode"}, "7seg-1": {"anode blue": "Common anode, blue"}, "led": {"green": "Green LED", "yellow": "Amber", "red": "Status; Blue/green"}, "bme280": {"0x77": "BME280 0x77", "0x76?": "BME280 0x76/0x77"},
            "neopixel-strip": {"60": "60 LEDs; Strip, 60 pcs; 60灯", "8": "Strip 1; 1x WS2812B LED strip", "8?": "60 LEDs/m; 30 or 60 LEDs; 2 x 8 LEDs; Strip 30 or 60; 2x WS2812B LED strip"}, "neopixel-ring": {"24": "Ring 24; Ring, 24 \u00d7 WS2812B", "16": "NeoPixel Ring - 16 x 5050 RGB LED", "16?": "45 LEDs; Ring 12 or 16"}, "neopixel-matrix": {"32x8": "8x32", "8x8?": "16x32; 8x8 or 16x16"},
            "ssd1306": {"128x32 white 0x3C": "OLED 128 x 32; OLED 128\u202f\u00d7\u202f32", "128x64 white 0x3C": "OLED 27x27mm", "128x64 white 0x3C?": "OLED 72x40; OLED 128x64 or 128x32"}, "button": {"12mm black": "Start, 12 mm; 12x12 button", "6mm black": "6x6x5mm", "6mm black?": "16mm push button"}, "d1-mini": {"USB-C": "D1 mini, USB C; D1 mini USB\u2011C"}, "nodemcu": {"V2": "NodeMCU V2, not V3", "V2?": "NodeMCU V2/V3"},
            "diode": {"1N4007": "1N4001 / 1N4007", "1N4007?": "1N4007 or 1N4148", "1N5817": "Flyback diode; Schottky", "1N5817?": "1N4733A; BAT54; SS14"},
        }.items():
            for has, name in ((has, name) for has, names in cases.items() for name in names.split("; ")):
                with self.subTest(name, type=kind):
                    done, found = wiring.complete(plan([{"id": "x", "type": kind, "name": name}], []))
                    part = done["parts"][0]
                    self.assertEqual((found, part["name"], " ".join(str(part[key]) for key in wiring.TYPES[part["type"]]["settings"] if key in part) + "?" * bool(done.get("unresolved"))), ([], name, has))
                    self.assertEqual(wiring.complete(json.loads(wiring.text(done)))[0], done)
        for kind, names in {"supply": "120V DC; 230VAC; 1000V isolated supply; 12V input, 1000V isolated supply; 5V output and 1000V isolated; 5V input, 12V output, 1000V isolated output; Output 5V and 1000V isolated, input 12V; 12V 600V isolation 4kV; 600V isolation transformer 12V; DC supply, 12V or 72V; 12V/72V DC supply; 0-72V DC bench supply; 12V, 24V or 120V DC supply; 120, 24 or 12V; 12V/110V/220V; 12V, 110V or 220V; 12V or 100-240V; 12V, 110V, 220V; 12V supply or 110V/220V; 12V 110V/220V inverter; Inverter DC 12V AC 220V; 12V supply with 220V AC output 300W; 12V supply, outputs: 110-240V AC; 12V supply giving 110V/220V; 12V UPS 110V/220V; 12V output 220V AC; 12Vto220V; Charger 72V20Ah; Блок питания 220В; 48V-72V; 1,000V; 5 kV", "battery": "Battery 72V; Battery 12V or 72V; 2-400V"}.items():
            for name in names.split("; "):
                with self.subTest(name, danger=True):
                    done, _ = wiring.complete(plan([{"id": "x", "type": kind, "name": name}], []))
                    self.assertIn("More than 60 V can kill you", done["unresolved"][0]["message"])
                    self.assertEqual(wiring.complete(json.loads(wiring.text(done)))[0], done)
        for name, words in (("LiPo 7.4V or 11.1V", "says 7.4 V and 11.1 V, but the plan has 3.7 V"), ("9V or AA", "says 9 V and 1.5 V. The plan has 9 V until somebody says which")):
            self.assertIn(words, wiring.complete(plan([{"id": "x", "type": "battery", "name": name}], []))[0]["unresolved"][0]["message"])
        for kind, name in (("zener", "3V3/5V1"), ("lm317", "LM317 1.25V to 37V")):
            self.assertEqual(wiring.complete(plan([{"id": "x", "type": kind, "name": name}], []))[1][0]["field"], "parts.0.volts")                # these have no usual voltage
        for more in ({"type": "transistor", "name": "TIP42C", "size": "PNP ECB"}, {"type": "transistor", "name": "BC547", "size": "2N3904"}, {"type": "supply", "name": "12V adapter", "volts": 5}, {"type": "battery", "name": "NiMH", "size": "pack", "volts": 7.2},
                     {"type": "battery", "name": "3S LiPo", "volts": 3.7}, {"type": "battery", "name": "4xAA", "volts": 4.8}, {"type": "battery", "name": "Battery", "volts": 5}, {"type": "resistor", "name": "10k", "value": "220"}, {"type": "rgb-led", "name": "Common anode", "common": "cathode"},
                     {"type": "fuse", "name": "500mA or 10A", "value": "500mA"}, {"type": "battery", "name": "Battery with 5V/9V output", "volts": 5}, {"type": "battery", "name": "9V or 12V battery", "size": "9V"}, {"type": "supply", "name": "12V or 72V", "volts": 12}):
            with self.subTest(more):                # what somebody has said counts, also after the plan was saved
                done, _ = wiring.complete(json.loads(wiring.text(wiring.complete(plan([{"id": "x", **more}], []))[0])))
                self.assertEqual(({k: done["parts"][0][k] for k in more}, done.get("unresolved")), (more, None))
        for name, value in (("Pull-up", None), ("Pull-up 10k", "10k"), ("1k or 10k", "220")):            # a guess isn't saved like something that somebody has chosen, unless the plan says so
            done, _ = wiring.complete(plan([{"id": "x", "type": "resistor", "name": name}], []))
            self.assertEqual(json.loads(wiring.text(done))["parts"][0].get("value"), value)
        for kind, name, key, value in (("battery", "3S LiPo", "volts", 5), ("battery", "4xAA battery", "volts", 5), ("battery", "12V lead acid battery", "volts", 5), ("battery", "Car battery", "volts", 5), ("fuse", "10A", "value", "500mA")):
            with self.subTest(name, saved_by="1.2 or 1.3"):           # which wrote these by themselves. They stay, but not without a word
                done, _ = wiring.complete(plan([{"id": "x", "type": kind, "name": name, key: value}], []))
                self.assertEqual((done["parts"][0][key], len(done["unresolved"])), (value, 1))
                self.assertEqual(wiring.complete(json.loads(wiring.text(done)))[0], done)

    def test_what_an_id_says(self):
        """Most parts of a plan have no name, so what their id says counts: a psu_12v gives 12 V, and a q1_bc547 has the legs of a BC547. An id can't begin with a digit, so v12 can be 12 V or the twelfth one, and the plan asks. It also asks if name and id say different things"""
        for kind, cases in {"supply": {"12": "psu_12v psu12v mainSupply12V", "5": "psu psu2 p12 usb", "5?": "psu12 v12 psu_5v_12v mains_230v mains_220"}, "resistor": {"10k": "r_10k r10k r1_10k", "4.7k": "r4k7", "330": "r330", "220": "r1 r22 r_led"},
                            "battery": {"LiPo 11.1": "lipo_3s lipo3s LiPo3S", "pack 12": "bat_12v", "pack 3": "cr2032", "LiPo 3.7": "bat bat1", "LiPo 3.7?": "bat_12 bat_72v"}, "capacitor": {"470uF": "c_470uf c470uf c470", "1000uF": "c1"}, "potentiometer": {"10k": "p123 pot_104 pot1", "100k": "pot_100k"}, "diode": {"1N5817": "d1 d101", "1N4148": "d1_1n4148"}, "fuse": {"glass 10A": "fuse_10a"},
                            "led": {"green": "led_green green", "red": "led1"}, "transistor": {"BC547": "q1_bc547 bc547", "2N3904": "q1 q101", "2N3904?": "q1_tip120"}}.items():
            for has, id in ((has, id) for has, ids in cases.items() for id in ids.split()):
                with self.subTest(id, type=kind):
                    done, found = wiring.complete(plan([{"id": id, "type": kind}], []))
                    part = done["parts"][0]
                    self.assertEqual((found, "name" in part, " ".join(str(part[key]) for key in wiring.TYPES[kind]["settings"] if key in part) + "?" * bool(done.get("unresolved"))), ([], False, has))
                    self.assertEqual(wiring.complete(json.loads(wiring.text(done)))[0], done)
        for row, most in (({"id": "psu_5v_10a"}, 10000), ({"id": "psu_12v_60w"}, 12000), ({"id": "psu_5v_10a", "name": "5V 2A"}, 2000), ({"id": "psu2"}, None)):              # how many mA a supply of 5 V gives. Its name comes first
            self.assertEqual(names.most_from({"type": "supply", **row}, 5)[0], most, row)
        for more, volts, asks in (({"name": "Main supply"}, 12, False), ({"name": "12V adapter"}, 12, False), ({"name": "9V adapter"}, 5, True), ({"volts": 5}, 5, False), ({"id": "lipo_3s", "type": "battery", "name": "LiPo battery"}, 11.1, False),
                                  ({"id": "lipo", "type": "battery", "name": "3S LiPo"}, 11.1, False), ({"id": "bat_aa", "type": "battery", "name": "4xAA holder"}, 6, False)):              # 5 V are what is usual, but one of them has been chosen
            done, _ = wiring.complete(plan([{"id": "psu_12v", "type": "supply", **more}], []))
            with self.subTest(more):
                self.assertEqual((done["parts"][0]["volts"], "unresolved" in done, wiring.complete(json.loads(wiring.text(done)))[0]), (volts, asks, done))

    def test_high_volts_are_never_left_out(self):
        """Whatever the words around them are, and also if nobody knows them: what the name of a supply says above 60 V, or in AC, is in a note, unless the plan has the volts of that part"""
        high = {"220V AC": 220, "AC220V50Hz": 220, "110V/220V": 220, "100-240V": 240, "230Vrms": 230, "220Vout": 220, "72V20Ah": 72, "0.4kV": 400, "220В": 220, "24V AC": 24, "72 V20Ah": 72, "220 VAC50Hz": 220}
        for kind, usual in (("supply", 5), ("battery", 3.7), ("regulator", 5)):
            for text, volts in high.items():
                for word in (" ", " input ", " output ", " from ", " to ", " for ", " with ", " zorb ", " outlets ", " (", ", ", "; ", "/", " or ", "或", "转", ""):
                    for name in (text + word + "12V", "12V" + word + text, *(w + word + text for w in ("12V supply", "Supply") if word)):
                        with self.subTest(name, type=kind):
                            done, _ = wiring.complete(plan([{"id": "x", "type": kind, "name": name}], []))
                            self.assertRegex(" ".join(r["message"] for r in done.get("unresolved", ())), r"\b%d V" % volts)
                            self.assertIn(done["parts"][0]["volts"], (12, usual))
        also = "Its name also says 220 V. The plan has 12 V and takes that for what goes in or for another part, until somebody corrects it"
        for more, notes in ({"id": "mains_220v", "name": "12V adapter"}, [also]), ({"name": "12V adapter V220"}, [also]), ({"name": "12V supply featuring 110V/220V"}, ["Its name also says 110 V AC and 220 V AC. The plan has 12 V and takes that for what goes in or for another part, until somebody corrects it"]), ({"name": "12V supply 220V AC", "volts": 12}, []):
            done, _ = wiring.complete(plan([{"id": "x", "type": "supply", **more}], []))
            self.assertEqual([r["message"] for r in done.get("unresolved", ())], notes)

    def test_plans_of_the_demos(self):
        """The page reads them by itself, so they leave no setting to the server."""
        for path in sorted((ROOT / "hardwire" / "static" / "benches").glob("*.json")):
            with self.subTest(path.name):
                plan, found = wiring.read(path)
                self.assertEqual((plan["parts"], found), (json.loads(path.read_text())["parts"], []))

    @unittest.skipUnless(shutil.which("node"), "needs Node.js")
    def test_page_sees_the_same_pins_and_nets(self):
        """netlist.js draws what checks.py checks, so both have to agree on where a pin is and what it is joined to. And no two pins lie on each other in 3D, else nobody can see the wires there. A pin without a place for its wire would take the whole view with it."""
        rows = [{"id": "x", "type": kind, **({"size": size} if size else {}), **({"count": 16} if "count" in t.get("settings", {}) else {}), **({"volts": 12} if "volts" in t.get("settings", {}) and wiring.usual(t, "volts", size) is None else {})}
                for kind, t in wiring.TYPES.items() if not t.get("own") for size in t.get("settings", {}).get("size", [None])]
        rows += [{**own, "id": "x"} for own in (SENSOR, OWN, PORTS, CHIP, {**CHIP, "mm": [19.05, 30]}, {**OWN, "mm": [19.05, 30]}, {**OWN, "mm": [19.05, 30, 12]}, CO2, {**CO2, "name": "Adafruit SCD41", "qwiic": 1, "pins": [*GYRO["pins"], "RDY out"]}, PLUS, {**OWN, "qwiic": 2})]
        whole = [wiring.complete(plan([{key: value for key, value in row.items() if key not in ("on", "turn")}], []))[0]["parts"][0] for row in rows]       # with all their settings, as the 3D view gets them
        # JavaScript would put pins that are numbers first and in order, if it could
        odd = {**CHIP, "id": "odd", "type": "board", "mm": [10.16, 10], "on": "bb:20t.f", "turn": 90, "pins": ["IN in", "4 in", "3 out", "GND ground", "2 in", "1 in"]}
        # four wires in the port of this board, and then four at its back. The first has a colour that the plan chose
        port = wiring.complete(plan([ATOM, UNIT, AIR], ["mcu:5V unit:5V", "mcu:GND unit:GND", "mcu:G2 unit:SDA", "mcu:G1 unit:SCL", "mcu:3V3 air:VIN", "mcu:GND air:GND", "mcu:G38 air:SDA", "mcu:G39 air:SCL"]))[0]
        port["wires"][0]["color"] = "brown"
        radio = wiring.complete(plan([PICO, RADIO], ["mcu:3V3 radio:VCC", "mcu:GND radio:GND", "mcu:GP18 radio:SCK", "mcu:GP19 radio:MOSI", "mcu:GP16 radio:MISO", "mcu:GP17 radio:NSS", "mcu:GP20 radio:BUSY", "mcu:GP21 radio:RST", "mcu:GP22 radio:INT"]))[0]
        plans = [port, radio, wiring.read(ROOT / "examples" / "desk-station" / "wiring.json")[0], wiring.complete(plan([BREAD, UNO, CHIP, odd], TIMER + ["mcu:D3 odd:4", "mcu:D4 odd:3", "mcu:D5 odd:2", "mcu:D6 odd:1", "mcu:GND odd:GND"]))[0],
                 wiring.complete(plan([BREAD, PICO, {**AMP, "on": "bb"}, SPEAKER], SOUND))[0],              # its screw terminals stay out of the breadboard
                 wiring.complete(plan([BREAD, XIAO, CELL], IN_SOCKET))[0],                                  # and so do pads. One of them is GND
                 wiring.complete(plan([BREAD, {"id": "mcu", "type": "waveshare-rp2040-zero", "on": "bb"}, BUTTON], ["mcu:GP9 b:1", "mcu:GND b:2"]))[0],        # and a row across the end of a board
                 wiring.complete(plan([BREAD, {**MKR, "type": "lilygo-t-display-s3", "on": "bb"}, CELL, SWITCH], ["cell:+ s:COM", "s:1 mcu:BAT+", "cell:- mcu:BAT-"]))[0],         # and the socket for a battery
                 wiring.complete(plan(FUSED, ["psu:+ f:1", "f:2 f2:1", "f2:2 mcu:VIN", "psu:- mcu:GND"]))[0],
                 wiring.complete(plan([UNO, BREAD, *NINES, {**NINES[0], "id": "b3"}, {**OPAMP, "size": "TL072", "on": "bb"}, R, SWITCH, *FUSED[2:3], REG], [*SPLIT, "bb:tp s:COM", "s:1 f:1", "f:2 b3:-", "b3:+ r:2", "bb:bn reg:GND", "bb:tn reg:IN", "reg:OUT r:2"]))[0],          # 9 V more behind a switch and a fuse, and a regulator that stands below ground
                 wiring.complete(plan([PICO, DIODE, R, BUTTON], ["mcu:GP2 d:A", "d:K r:1", "r:2 b:1", "b:2 mcu:GND"]))[0],          # one signal, also behind a diode
                 wiring.complete(plan([DOIT, NINES[0], SWITCH, DIODE], ["b1:+ s:COM", "s:1 d:A", "d:K mcu:VIN", "b1:- mcu:GND", "mcu:3V3 mcu:EN"]))[0],            # VIN takes that, and gives nothing any more
                 *(wiring.complete(plan([{"id": "mcu", "type": board}, AIR], QWIIC))[0] for board in ("uno-r4-wifi", "feather-rp2040")),             # a socket with 3.3 V on a board with 5 V, and one with the same pins as SDA and SCL
                 *(wiring.complete(plan([board, *some], chain("mcu", *(part["id"] for part in some))))[0] for board, some in ((R4, [SHT, SCREEN, CO2]), ({"id": "mcu", "type": "feather-rp2040"}, [CO2, SMALL]), (PLUS, [INDOOR, SHT]))),
                 wiring.complete(plan([UNO, SHT, {"id": "imu", "type": "mpu6050-stemma-qt"}], [*loose("sht"), *chain("sht", "imu"), "mcu:D2 imu:INT"]))[0],
                 wiring.complete(plan([PICO, CELL, SWITCH, DIODE], GUARDED))[0]]
        script = """import { chipOf, Circuit, describe, numberOf, places, plugs, sizeNamed, sizeOf, TYPES, wattsIn } from %s; const { rows, named, whole, plans, watts } = JSON.parse(process.argv[1]);
            const ink = new Proxy({}, { get: (o, key) => o[key] ?? (() => ({ addColorStop() {} })), set: (o, key, value) => ((o[key] = value), true) });
            globalThis.document = { createElement: () => ({ getContext: () => ink }) };
            const { Model } = await import(%s), { BENCHES } = await import(%s);
            const rolesOf = (r) => new Circuit({ parts: [r], wires: [] }).parts.get(r.id).roles;
            const dead = Object.entries(BENCHES).map(([id, b]) => [id, [...rolesOf({ id: 'x', type: b.type ?? id })].filter(([pin, role]) => role === 'io' && !b.pins.includes(TYPES[b.type ?? id].same?.[pin] ?? pin)).map(([pin]) => pin).join(' ')]);
            const bare = whole.flatMap((r) => [[], [true], [false, true]].flatMap((how) => { // on the desk, in a breadboard and in a case
              const there = new Set(new Model(r, ...how).pins.filter(({ x, y, up, way }) => [x, y, up, ...way].every(Number.isFinite)).map(({ pin }) => pin));
              return places(r).filter(({ pin }) => !there.has(pin)).map(({ pin }) => `${pin} of ${r.type}, ${how}`);
            }));
            const long = (a, b) => Math.hypot(a.x - b.x, a.y - b.y, (a.up ?? 0) - (b.up ?? 0)); // the sockets of some boards lie above each other
            const close = whole.flatMap((r) => {
              const [{ pins }, there] = [new Model(r), new Map(places(r).filter((p) => p.x !== undefined).map((p) => [p.pin, p]))];
              return pins.flatMap((a, i) => pins.slice(i + 1).filter((b) => there.has(a.pin) && there.has(b.pin) && long(a, b) < Math.min(2.54, long(there.get(a.pin), there.get(b.pin))) - 0.05).map((b) => `${a.pin} and ${b.pin} of ${r.type}`));
            });
            console.log(JSON.stringify({ close, bare, watts: watts.map((name) => wattsIn(name) ?? null), names: [...rows, ...named].map((r) => [chipOf(r) ?? null, sizeNamed(r) ?? null]), dead: Object.fromEntries(dead.filter(([, pins]) => pins)), colors: plans.map((plan) => describe(plan, plugs(plan)).map(({ color }) => color)),
              cables: rows.flatMap((r) => places(r).filter((p) => p.color).map((p) => `${p.pin.split('.')[0]} ${p.color}`)), sizes: rows.map((r) => sizeOf(r)), numbers: rows.map((r) => places(r).map((p) => numberOf(r, p.pin) ?? 0)), places: rows.map((r) => places(r).map((p) => [p.pin, p.x ?? null, p.y ?? null])), roles: rows.map((r) => Object.fromEntries(rolesOf(r))),
              nets: plans.map((plan) => { const c = new Circuit(plan); return plan.wires.map((w) => [c.net(w.from).toSorted(), c.level(w.from)?.volts ?? null]) }) }))""" % tuple(json.dumps((ROOT / "hardwire" / "static" / name).as_uri()) for name in ("netlist.js", "parts3d.js", "js/sim/bench.js"))
        named = [{"type": "lm358", "size": "TL072", **more} for more in ({}, {"name": "TL082CP"}, {"name": "Preamp"})] + [{"type": "transistor", "size": "BC547", "name": "BC547B"}, {"type": "diode", "size": "1N4007", "name": "1N4003 flyback diode"}]
        watts = ["5W", "1/4 W", "250mW", "0,5 W", "10k 1.5W", "1/2 Watt", "2W\u7535\u963b", "10k", "5W2", "W", "1/0W", "0W"]
        page = json.loads(subprocess.run(["node", "--input-type=module", "-e", script, json.dumps({"rows": rows, "named": named, "whole": whole, "plans": plans, "watts": watts})], capture_output=True, text=True, check=True).stdout)
        self.assertEqual(page["bare"], [])
        self.assertEqual([page["watts"], list(map(wiring.watts_in, watts))], [[5, 0.25, 0.25, 0.5, 1.5, 0.5, 2, None, None, None, None, None]] * 2)
        self.assertEqual(page["names"], [[wiring.chip_of(row), wiring.size_named(row)] for row in [*rows, *named]])
        self.assertEqual([wiring.chip_of(row) or wiring.size_named(row) for row in named], ["TL072", "TL082CP", "TL072", "BC547B", "1N4003"])           # what is printed on it, and not the one that it is like
        self.assertEqual((page["close"], page["colors"][-1]), ([], ["red", "red", "red", "black"]))            # plus of a battery stays red behind a switch and a diode
        self.assertEqual(page["colors"][0], ["brown", "black", "yellow", "white", "orange", "black", "blue", "yellow"])   # in the cable SDA is yellow and SCL white. Elsewhere SDA is blue and SCL yellow
        self.assertEqual(page["colors"][1], ["red", "black", "yellow", "green", "white", "blue", "gray", "brown", "purple"])   # no two wires to the same part look the same
        self.assertEqual(set(page["cables"]), {"GND black", "5V red", "GPIO2 yellow", "GPIO1 white", "GPIO9 yellow", "GPIO8 white", "GPIO17 yellow", "GPIO18 white", "GPIO10 white", "GPIO32 yellow", "GPIO33 white",       # from the maker's pin tables
                                               "QWIIC_GND black", "QWIIC_3V3 red", "QWIIC_SDA blue", "QWIIC_SCL yellow"})              # from sparkfun.com/qwiic
        flash = "GPIO9 GPIO10 GPIO11 GPIO8 GPIO7 GPIO6"                                            # a virtual board has its pins from the catalogue, too. Its chip knows all but these
        self.assertEqual(page["dead"], {"nano": "A6 A7", "nano-rp2040-connect": "A6 A7", "esp32": flash, "esp32-devkitc": flash, "waveshare-s3-amoled-2-41": "EXIO7 EXIO6 EXIO5"})
        for row, size, places, roles, numbers in zip(rows, page["sizes"], page["places"], page["roles"], page["numbers"]):
            part = wiring.Part(row, 0)
            self.assertEqual({str(number): pin for number, (pin, _, _) in zip(numbers, places) if number}, part.numbers)
            self.assertEqual(part.size or size, size, row)
            self.assertEqual([pin for pin, _, _ in places], list(part.places), row)
            self.assertEqual([x is not None and (round(x, 4), round(y, 4)) for _, x, y in places], [bool(spot) and (round(spot[0], 4), round(spot[1], 4)) for spot in part.places.values()], row)
            self.assertEqual(roles, part.roles)
        for one, nets, colors in zip(plans, page["nets"], page["colors"]):
            c = wiring.Circuit(one)
            drawn = headless_render.colours(c)                                                     # an agent gets a picture that Python draws. Its wires look the same
            self.assertEqual(colors, [drawn[c.nets.root(c.chip_pin(wire["from"]))] for wire in one["wires"]])
            self.assertEqual(any(net.kind == "error" for net in headless_render.nets(one)[1]), bool(c.shorts))       # and only a short circuit looks like one
            for wire, (net, volts) in zip(one["wires"], nets):
                n = c.chip_pin(wire["from"])
                self.assertEqual(sorted({"%s:%s" % c.chip_pin(m) for m in net}), sorted("%s:%s" % m for m in c.net[c.nets.root(n)]))
                self.assertEqual(volts, (c.level(n) or [None])[0])


    @unittest.skipUnless(shutil.which("node"), "needs Node.js")
    def test_case_can_be_printed(self):
        """The .stl file for every board and for some builds: one closed surface without gaps, nothing hangs in the air, and no part takes the place of another or of a wall."""
        spec = importlib.util.spec_from_file_location("stl", ROOT / "hardwire" / "skills" / "print3d-enclosure" / "stl.py")
        stl = importlib.util.module_from_spec(spec)
        spec.loader.exec_module(stl)
        builds = {kind: [{"id": "mcu", "type": kind}] for kind, t in wiring.TYPES.items() if t["kind"] == "board" and not t.get("cased")}
        builds["board"] = [OWN, SENSOR, {key: value for key, value in CHIP.items() if key != "on"}]
        builds["a keychain"] = [{**XIAO, "on": "bb"}, BREAD, OLED, BUTTON, MIC, AMP, SPEAKER]
        builds["without a board"] = [{**OLED, "size": "128x32"}, SWITCH]
        builds["with a battery and small screws"] = [PICO, {"id": "face", "type": "gc9a01"}, {**BUTTON, "size": "12mm"}, {"id": "k", "type": "potentiometer"}]
        builds["with thick walls and no inserts"] = [UNO, {"id": "lcd", "type": "lcd1602-i2c"}, {"id": "ring", "type": "neopixel-ring"}, LED, {"id": "bz", "type": "buzzer"}]
        builds["with two cables"] = [{**XIAO, "on": "bb"}, BREAD, OLED, *({"id": id, "type": "soil-moisture"} for id in ("basil", "mint"))]
        builds["with small screws through a board that is turned"] = [{"id": "mcu", "type": "cyd"}]
        builds["with a relay and a power supply"] = [PICO, {"id": "vent", "type": "relay"}, {"id": "psu", "type": "supply", "volts": 12}]
        builds["with a relay for a motor and a battery"] = [PICO, {"id": "vent", "type": "relay"}, {"id": "fan", "type": "dc-motor"}, {"id": "bat", "type": "supply", "volts": 7.4}]
        builds["with a pump and a strip outside"] = [PICO, {**PUMP, "mm": [45, 30, 25]}, {**STRIP, "count": 30}]
        CHARGER = {"id": "chg", "type": "tp4056"}
        builds["with a charger and its battery"] = [{"id": "mcu", "type": "esp32-c3-supermini"}, CHARGER]
        builds["with a charger, a display and a cable, but no place for a battery"] = [PICO, CHARGER, OLED, {"id": "basil", "type": "soil-moisture"}]
        builds["with a battery on the back of its board"] = [{"id": "mcu", "type": "xiao-esp32-s3"}, CELL, SWITCH]
        builds["with a battery in the socket of its board"] = [MKR, CELL]
        builds["with a cable in the socket of its board"] = [{"id": "mcu", "type": "cyd"}, AIR]
        builds["with a Qwiic cable in the socket of its board"] = [{"id": "mcu", "type": "uno-r4-wifi"}, AIR]
        builds["with a row of Qwiic cables"] = [R4, SHT, SCREEN, {**CO2, "mm": [25.4, 25.4, 7]}]
        builds["with two USB sockets side by side"] = [{"id": "mcu", "type": "cyd", "size": "2 USB sockets"}]
        wires = {"with a Qwiic cable in the socket of its board": QWIIC, "with a row of Qwiic cables": chain("mcu", "sht", "oled", "co2"), "with a relay for a motor and a battery": ["bat:+ vent:COM", "vent:NO fan:+", "fan:- bat:-"], "with a battery in the socket of its board": IN_SOCKET, "with a cable in the socket of its board": ["mcu:3V3 air:VIN", "mcu:GND air:GND", "mcu:GPIO27 air:SDA", "mcu:GPIO22 air:SCL"],
                 "with a battery on the back of its board": ["cell:+ s:COM", "s:1 mcu:BAT+", "cell:- mcu:BAT-"]}
        cables = {"with two cables": ["basil", "mint"], "with a relay and a power supply": ["vent", "psu"], "with a relay for a motor and a battery": ["fan"], "with a pump and a strip outside": ["pump", "strip"],
                  "with a charger, a display and a cable, but no place for a battery": ["basil"]}
        wishes = {"with a battery and small screws": {"space": [30, 40, 6], "screws": "M2", "ring": True}, "with thick walls and no inserts": {"wall": 4, "room": 0.6, "inserts": False}, "with small screws through a board that is turned": {"screws": "M2", "inserts": False},
                  "with a pump and a strip outside": {"outside": [{"part": "pump", "cable": 5}, {"part": "strip"}]}, "with a charger and its battery": {"bays": [{"id": "battery", "w": 34.5, "d": 56, "h": 10.3}]},
                  **{name: {"bays": [{"id": "battery", "w": 20, "d": 30, "h": 6}]} for name in ("with a battery on the back of its board", "with a battery in the socket of its board")}}
        plans = {name: wiring.complete({**plan(parts, wires.get(name, [])), "title": name, "enclosure": wishes.get(name, {})})[0] for name, parts in builds.items()}
        script = """import { readFileSync, writeFileSync } from 'node:fs';
            const [parts3d, enclosure, folder] = process.argv.slice(1);
            // as much of a page as the models need while nobody looks at them
            const ink = new Proxy({}, { get: (o, key) => o[key] ?? (() => ({ addColorStop() {} })), set: (o, key, value) => ((o[key] = value), true) });
            globalThis.document = { createElement: () => ({ getContext: () => ink }) };
            const { Model } = await import(parts3d);
            const { checked, fit, given, partsInside, printFile, wishes } = await import(enclosure);
            const { boxOf, surfaceIn } = await import(new URL('solid.js', enclosure));
            const apart = ({ base, lid }) => boxOf(lid).map((n, i) => n - boxOf(base)[i % 3]);
            const out = {};
            for (const [name, plan] of Object.entries(JSON.parse(readFileSync(0, 'utf8')))) {
              const shapes = partsInside(plan).map((part) => new Model(part, false, true).shape);
              const made = fit(shapes, wishes(plan));
              writeFileSync(`${folder}/${name}.stl`, new Uint8Array(printFile(made, name)));
              // the same case as if an agent had made it: from the files that go to the printer, with a lid that has to be turned over
              const again = name === 'a keychain' && given(shapes, { parts: Object.fromEntries(shapes.map(({ id }) => [id, [0, 0, 4]])), high: made.size[2] }, Object.fromEntries(['base', 'lid'].map((which) => [which, surfaceIn(printFile(made, name, which))])));
              const all = [...made.places].flatMap(([id, place]) => place.boxes().map((box) => [id, ...box]));
              const [w, d] = made.room;
              const { mounting, issues } = checked(made);
              out[name] = {
                mounting,
                size: made.size, off: again ? Math.max(...apart(made).map((n, i) => Math.abs(n - apart(again)[i])), ...again.size.map((n, i) => (i < 2 ? 0 : Math.abs(n - made.size[i])))) : 0, clash: all.flatMap(([a, x0, y0, x1, y1, z0, z1], i) => all.slice(i + 1).filter(([b, u0, v0, u1, v1, s0, s1]) => a !== b && x0 < u1 && u0 < x1 && y0 < v1 && v0 < y1 && z0 < s1 && s0 < z1).map(([b]) => `${a} in ${b}`)),
                wrong: issues.filter(({ level }) => level === 'error').map(({ message }) => message), exits: [...made.exits.keys()], inside: [...made.places.keys()], missing: made.missing, sockets: made.gates.filter(({ kind }) => kind === 'c').map(({ at, height }) => [at[0], height]), pads: wishes(plan).pads.map(([id, ...at]) => made.places.get(id).at(...at)).map(([x, y]) => [x - boxOf(made.base)[0], boxOf(made.base)[1] - y]), outside: all.filter(([, x0, y0, x1, y1, z0]) => x0 < 0 || y0 < 0 || x1 > w || y1 > d + (name === 'digispark' ? 1.01 : 0) || z0 < 2).map(([id]) => id),
              };
            }
            console.log(JSON.stringify(out));"""
        with tempfile.TemporaryDirectory() as folder:
            static = ROOT / "hardwire" / "static"
            for name, data, part in (("binary", BINARY, SENSOR), ("text", ASCII, OLED)):
                (pathlib.Path(folder) / "part.stl").write_bytes(data)
                plans[name], problems = wiring.complete(plan([{**part, "model": "part.stl"}], []), folder)
                self.assertEqual(problems, [])
            done = subprocess.run(["node", "--input-type=module", "-e", script, (static / "parts3d.js").as_uri(), (static / "enclosure.js").as_uri(), folder], input=json.dumps(plans), capture_output=True, text=True)
            self.assertEqual(done.returncode, 0, done.stderr)
            cases = json.loads(done.stdout)
            for what, board in (("a battery", "mkr-wifi-1010"), ("a cable", "cyd"), ("a Qwiic cable", "uno-r4-wifi")):
                self.assertGreater(sum(cases["with %s in the socket of its board" % what]["size"][:2]), sum(cases[board]["size"][:2]) + 3)      # its plug sticks out there
            for name, made in cases.items():
                with self.subTest(name):
                    faces = stl.triangles((pathlib.Path(folder) / (name + ".stl")).read_bytes())
                    size, state, *more = stl.report(faces)
                    self.assertEqual((state[:7], more, made["clash"], made["outside"], made["wrong"]), ("Closed.", [], [], [], []))
                    self.assertEqual(made["mounting"], "board-holes" if name in ("hosyond-es3c35p", "with small screws through a board that is turned") else "corners")
                    self.assertLess(made["off"], 0.05)
                    if name in ("binary", "text"):
                        self.assertTrue(all(room > side for room, side in zip(made["size"], [42.25, 32, 21])), made)
                    self.assertEqual((made["exits"], made["missing"]), (cables.get(name, []), ["bat"] if "motor and a battery" in name else ["chg"] if "no place" in name else []))         # a hole for every cable, and a word about what has no place
                    self.assertLessEqual({*made["exits"]} & {*made["inside"]}, {"vent"})                    # only the relay is in the case and has a cable that leaves it
                    self.assertEqual([crossings(faces, 2, x, y) for x, y in made["pads"]], [[0, 2]] * 2 * ("on the back" in name))        # below the pads that have a wire there is only the floor
                    if name == "with a charger and its battery":                                       # a USB-C plug gets into both sockets
                        self.assertEqual(len(made["sockets"]), 2)
                        for x, up in made["sockets"]:
                            tip = [at for beside in (-4, 0, 4) for at in crossings(faces, 1, 2.4 + x + beside, up - 1)]
                            self.assertEqual([at for at in tip if not 20 < -at < made["size"][1] - 20], [])                           # nothing is in the way of its metal tip. The walls around the battery are far behind both sockets
                            sleeve = [at for beside, below in ((-5.6, 2), (0, 3), (5.6, 2)) for at in crossings(faces, 1, 2.4 + x + beside, up - below)]
                            self.assertEqual([at for at in sleeve if not 3.6 < -at < made["size"][1] - 3.6], [])                   # nor of what you hold it by, on the way through either wall
                    wide, _, high = map(float, re.search(r", ([\d.]+) x ([\d.]+) x ([\d.]+) mm, from \(0\.00, -[\d.]+, 0\.00\)$", size).groups())
                    self.assertTrue(wide > 2 * made["size"][0] + 7.9 and high < made["size"][2], size)      # base and lid side by side, both on the bed
                    self.assertGreater(float(state.split()[1]), 3)                                       # cubic centimetres


    @unittest.skipUnless(shutil.which("node"), "needs Node.js")
    def test_what_a_printer_can_span(self):
        """A flat ceiling is fine if every line of plastic in it goes from one wall to another one, at most 6 mm away. A ledge, a ring around a hole and anything wider hang in the air."""
        spec = importlib.util.spec_from_file_location("stl", ROOT / "hardwire" / "skills" / "print3d-enclosure" / "stl.py")
        stl = importlib.util.module_from_spec(spec)
        spec.loader.exec_module(stl)
        done = subprocess.run(["node", "--input-type=module", "-e", """
            const { Body, circle, rect } = await import(process.argv[1]);
            const [block, turned] = [() => new Body().add([rect(0, 0, 30, 12)], 0, 10), [[10, -5], [15, -5], [22, 17], [17, 17]]];
            const hole = () => block().cut([circle(15, 6, 3)], -1, 3);
            console.log(JSON.stringify(Object.entries({
              'a slot': block().cut([rect(5, 4, 25, 9)], -1, 5), 'a tunnel at an angle': block().cut([turned], -1, 5), 'the seat of a screw': hole().cut([rect(13.2, 3.2, 16.8, 8.8)], 3, 3.3).cut([rect(13.2, 4.2, 16.8, 7.8)], 3, 11),
              'a wide tunnel': block().cut([rect(5, -1, 12, 13)], -1, 5), 'a ledge': block().cut([rect(27, -1, 31, 13)], -1, 5), 'a ring': hole().cut([circle(15, 6, 1.8)], -1, 11),
            }).map(([name, body]) => [name, body.mesh()])));""", (ROOT / "hardwire" / "static" / "solid.js").as_uri()], capture_output=True, text=True)
        self.assertEqual(done.returncode, 0, done.stderr)
        hanging = {}
        for name, mesh in json.loads(done.stdout):
            points = [(x, -y, z) for x, y, z in zip(mesh[::3], mesh[1::3], mesh[2::3])]                  # there y points towards you, and in a file away from you
            hanging[name] = [int(line.split()[0]) for line in stl.report(stl.exact(list(zip(points[::3], points[1::3], points[2::3])))) if " hang out " in line]
        self.assertEqual(hanging, {"a slot": [], "a tunnel at an angle": [], "the seat of a screw": [], "a wide tunnel": [84], "a ledge": [36], "a ring": [18]})

    @unittest.skipUnless(shutil.which("node"), "needs Node.js")
    def test_case_for_the_users_printer(self):
        """The .3mf file has the faces of the .stl file, as two closed objects that lie flat on the bed, beside each other. The nozzle and the filament decide how thick the walls are and how much air there
        is, and the bed how the two lie. Without any of that the case is as it always was."""
        spec = importlib.util.spec_from_file_location("stl", ROOT / "hardwire" / "skills" / "print3d-enclosure" / "stl.py")
        stl = importlib.util.module_from_spec(spec)
        spec.loader.exec_module(stl)
        done = wiring.complete({**plan([PICO, OLED, BUTTON, {"id": "k", "type": "potentiometer"}], []), "title": "Radio <3 & \u266b", "enclosure": {"screw_head": "cap"}})[0]
        # what the user has, and then: thickness of the walls, gap of the lid, air around a part, and how base and lid lie. Of the last two beds one has no room for both, and one is too low for the lid
        benches = [({}, 2.4, 0.2, 0.4, "unknown"), ({"nozzle_mm": 0.4, "filament": "PETG", "bed_mm": [256, 256, 256]}, 2.4, 0.25, 0.4, "beside"), ({"nozzle_mm": 0.8, "filament": "TPU", "bed_mm": [90, 150, 200]}, 4, 0.45, 0.6, "behind"),
                   ({"nozzle_mm": 0.6, "filament": "ABS", "bed_mm": [140, 50, 200]}, 3, 0.35, 0.55, "turned"), ({"filament": "ASA", "bed_mm": [60, 60, 180]}, 2.4, 0.3, 0.5, "no room"), ({"bed_mm": [256, 256, 10]}, 2.4, 0.2, 0.4, "no room")]
        script = """import { writeFileSync } from 'node:fs';
            const [parts3d, enclosure, folder, plan, benches] = process.argv.slice(1);
            const ink = new Proxy({}, { get: (o, key) => o[key] ?? (() => ({ addColorStop() {} })), set: (o, key, value) => ((o[key] = value), true) });
            globalThis.document = { createElement: () => ({ getContext: () => ink }) };
            const { Model } = await import(parts3d);
            const { fit, onBed, partsInside, printFile, wishes } = await import(enclosure);
            const shapes = partsInside(JSON.parse(plan)).map((part) => new Model(part, false, true).shape);
            console.log(JSON.stringify(JSON.parse(benches).map((bench, i) => {
              const made = fit(shapes, { ...wishes(JSON.parse(plan)), bench });
              const [title, bed] = [JSON.parse(plan).title, bench.bed_mm];
              for (const format of ['stl', '3mf']) writeFileSync(`${folder}/${i}.${format}`, new Uint8Array(printFile(made, title, 'both', format, bed)));
              const all = [...made.places].flatMap(([id, place]) => place.boxes().map((box) => [id, ...box]));
              const clash = all.flatMap(([a, x0, y0, x1, y1, z0, z1], i) => all.slice(i + 1).filter(([b, u0, v0, u1, v1, s0, s1]) => a !== b && x0 < u1 && u0 < x1 && y0 < v1 && v0 < y1 && z0 < s1 && s0 < z1));
              return { wall: made.wall, lid: made.loose, room: made.air, fits: onBed(made, 'both', bed).fits, alone: ['base', 'lid'].map((which) => onBed(made, which, bed).fits), clash, screw: made.screws.at[0] };
            })));"""
        core = "{http://schemas.microsoft.com/3dmanufacturing/core/2015/02}"
        with tempfile.TemporaryDirectory() as folder:
            static, folder = ROOT / "hardwire" / "static", pathlib.Path(folder)
            ran = subprocess.run(["node", "--input-type=module", "-e", script, (static / "parts3d.js").as_uri(), (static / "enclosure.js").as_uri(), str(folder), json.dumps(done), json.dumps([b for b, *_ in benches])], capture_output=True, text=True)
            self.assertEqual(ran.returncode, 0, ran.stderr)
            for i, (made, (bench, wall, lid, room, way)) in enumerate(zip(json.loads(ran.stdout), benches)):
                with self.subTest(bench):
                    self.assertEqual([round(made[k], 6) for k in ("wall", "lid", "room")] + [made["fits"], made["clash"]], [wall, lid, room, {"unknown": None, "no room": False}.get(way, True), []])
                    with zipfile.ZipFile(folder / ("%d.3mf" % i)) as z:
                        self.assertEqual((z.testzip(), z.namelist()), (None, ["[Content_Types].xml", "_rels/.rels", "3D/3dmodel.model"]))
                        types_, links, model = [ElementTree.fromstring(z.read(name)) for name in z.namelist()]
                    self.assertEqual((links[0].get("Target"), {t.get("Extension") for t in types_}), ("/3D/3dmodel.model", {"rels", "model"}))
                    self.assertEqual((model.tag, model.get("unit"), model.find(core + "metadata").text), (core + "model", "millimeter", done["title"]))
                    bodies = model.findall("%sresources/%sobject" % (core, core))
                    self.assertEqual([(b.get("id"), b.get("name"), b.get("type")) for b in bodies], [("1", "base", "model"), ("2", "lid", "model")])
                    self.assertEqual([item.attrib for item in model.find(core + "build")], [{"objectid": "1"}, {"objectid": "2"}])
                    faces, boxes = [], []
                    for body in bodies:
                        corners = [tuple(float(v.get(k)) for k in "xyz") for v in body.iter(core + "vertex")]
                        turns = [tuple(int(t.get(k)) for k in ("v1", "v2", "v3")) for t in body.iter(core + "triangle")]
                        self.assertEqual(({n for t in turns for n in t}, len(set(corners))), (set(range(len(corners))), len(corners)))
                        edges = collections.Counter((t[k], t[(k + 1) % 3]) for t in turns for k in range(3))
                        self.assertEqual(([e for e, n in edges.items() if n != 1 or edges[e[::-1]] != 1]), [])         # each edge has two faces, which go along it in opposite ways
                        own = [tuple(corners[n] for n in t) for t in turns]
                        self.assertRegex(list(stl.report(own))[1], r"^Closed\. (?!0\.0)")                          # and its volume isn't below 0
                        boxes.append([f(c[k] for c in corners) for f in (min, max) for k in range(3)])
                        axis = int(way == "turned")
                        one, other = crossings(own, axis, (boxes[-1][1 - axis] + boxes[-1][4 - axis]) / 2, boxes[-1][5] - 0.5)[:2]
                        self.assertGreaterEqual(other - one, 2 * bench.get("nozzle_mm", 0.4) - 0.01)     # near its upper edge is the rim, or what goes around it. A slicer puts a line on either side of that
                        faces += own
                    (x0, y0, z0, x1, y1, z1), (u0, v0, w0, u1, v1, w1) = boxes
                    right, down = (n + wall for n in made["screw"])                                                  # the screw at the far left, from the corner of the base
                    x, y = (x0 + down, y0 + right) if way == "turned" else (x0 + right, y1 - down)
                    one, other = [at for at in crossings(faces, 0, y, 2.6) if at > x][:2]                            # above the floor there is a wall beside its head
                    self.assertGreaterEqual(other - one, 2 * bench.get("nozzle_mm", 0.4) - 0.03)                     # thinner than that, a slicer leaves it out or presses two lines into the room for one
                    self.assertEqual((z0, w0, x1 - x0 > y1 - y0), (0, 0, way == "turned"))                           # this case is deeper than it is wide
                    self.assertAlmostEqual(y0 - v1 if way == "behind" else u0 - x1, 8, 3)                             # room between them
                    low, high = [min(a, b) for a, b in zip(boxes[0][:3], boxes[1][:3])], [max(a, b) for a, b in zip(boxes[0][3:], boxes[1][3:])]
                    if made["fits"]:
                        self.assertTrue(all(abs(l + h - side) < 0.001 and l >= 0 for l, h, side in zip(low[:2], high[:2], bench["bed_mm"])), (low, high))        # in the middle of the bed
                    else:
                        self.assertEqual(low[:2], [10, 10])
                    flat = stl.triangles((folder / ("%d.stl" % i)).read_bytes())
                    off = [low[k] - min(c[k] for f in flat for c in f) for k in range(3)]
                    self.assertEqual(len(faces), len(flat))
                    self.assertLess(max(abs(c[k] - d[k] - off[k]) for f, g in zip(faces, flat) for c, d in zip(f, g) for k in range(3)), 0.0003)
            self.assertEqual([made["alone"] for made in json.loads(ran.stdout)][-2:], [[True, True], [True, False]])

    @unittest.skipUnless(shutil.which("node"), "needs Node.js")
    def test_wires_in_a_case(self):
        """No wire in a case goes through a part, a wall or the lid, neither closed nor open. If there is no way for one, it is only a dashed guide, and says so. That goes for a case that an agent made, too, wherever
        its parts are. A battery fills its bay, which is as large as it says itself or else as the plan says, and its wires end where the plan leads them. If the plan has none, it is that of the charger."""
        plans = {name: json.loads((ROOT / "examples" / name / "wiring.json").read_text(encoding="utf-8")) for name in ("pocket-synth", "desk-station", "thirsty-plant/gemini-4-neon")}
        plans["a strip outside"] = {**plan([PICO, {**STRIP, "count": 30}], ["mcu:VBUS strip:VCC", "mcu:GND strip:GND", "mcu:GP2 strip:DIN"]), "enclosure": {"outside": [{"part": "strip"}]}}   # with pins at both ends
        plans["a battery behind a switch"] = {**plan([XIAO, BREAD, CELL, SWITCH], ["cell:+ s:COM", "s:1 mcu:BAT+", "cell:- mcu:BAT-"]), "enclosure": {"bays": [{"id": "battery", "w": 30, "d": 20, "h": 6}]}}     # to a pad on the back of the board
        plans["a battery in its socket"] = plan([MKR, {**CELL, "mm": [34, 62, 5]}], IN_SOCKET)         # a pin GND of this board is nearer
        plans["a battery close below its board"] = plan([{**MKR, "type": "waveshare-p4-touch-lcd-4-3"}, {**CELL, "mm": [30, 35, 5]}], IN_SOCKET)        # the gap between them is narrower than the steps in which the wires look for a way
        plans["a battery higher than all the rest"] = plan([UNO, {**CELL, "size": "pack", "volts": 12, "mm": [40, 70, 20]}], ["cell:+ mcu:VIN", "cell:- mcu:GND"])
        plans["a socket that opens downwards"] = plan([{**MKR, "type": "waveshare-s3-amoled-2-41"}, AIR, BUTTON], ["mcu:3V3 air:VIN", "mcu:GND air:GND", "mcu:GPIO47 air:SDA", "mcu:GPIO48 air:SCL", "mcu:GPIO46 b:1", "mcu:GND b:2"])
        plans["a charger"] = {**plan([PICO, CHARGER], ["chg:OUT+ mcu:VSYS", "chg:OUT- mcu:GND"]), "enclosure": {"bays": [{"id": "battery", "w": 34, "d": 56, "h": 10}]}}                 # as wide as the case, so its wires go over it
        plans = {name: wiring.complete(data)[0] for name, data in {**plans, "two rooms": plan([PICO, OLED], I2C)}.items()}
        script = """const [at, plans] = process.argv.slice(1);
            const ink = new Proxy({}, { get: (o, key) => o[key] ?? (() => ({ addColorStop() {} })), set: (o, key, value) => ((o[key] = value), true) });
            Object.assign(globalThis, { document: { createElement: () => ({ getContext: () => ink }) }, matchMedia: () => ({ matches: true }) });
            const [{ Desk }, { fit, given, wishes }, { Body, rect }, { Box3, Group, Raycaster, Vector3 }] = await Promise.all(['workbench3d', 'enclosure', 'solid', 'vendor/three'].map((name) => import(`${at}/${name}.js`)));
            // the 3D view with a plan in its case, but without a page
            const encased = (plan, shell = (shapes) => fit(shapes, wishes(plan))) => {
              const desk = Object.assign(Object.create(Desk.prototype), { plan, placed: new Map(), models: new Map(), wires: [], tips: {}, coats: {}, scene: new Group(), light() {} });
              desk.fill(shell);
              desk.case.clear(true); // both sides of its walls count
              desk.solder();
              return desk;
            };
            // what a line goes through that is not within 2.5 mm of one of its ends
            const hits = (desk, points) => {
              desk.case.group.updateMatrixWorld(true);
              const boxes = [...desk.placed.values()].flatMap(({ part, bulk, rest }) => bulk.map(([x0, y0, low, x1, y1, high]) => [part.id, new Box3(new Vector3(x0, low, y0), new Vector3(x1, high, y1)).applyMatrix4(rest)]));
              return points.slice(1).flatMap((to, i) => {
                const from = points[i];
                if ([from, to].some((p) => Math.min(p.distanceTo(points[0]), p.distanceTo(points.at(-1))) < 2.5)) return [];
                const ray = new Raycaster(from, to.clone().sub(from).normalize(), 0, from.distanceTo(to));
                const found = boxes.filter(([, box]) => box.containsPoint(from) || ray.ray.intersectBox(box, new Vector3())?.distanceTo(from) < ray.far).map(([id]) => id);
                return ray.intersectObjects(desk.case.bodies).length ? [...found, 'case'] : found;
              });
            };
            // the middle of a wire as it is drawn
            const drawn = ({ mesh: { geometry: { attributes: { position }, userData: { rings } } } }) => {
              const sides = position.count / (rings + 1);
              return Array.from({ length: rings + 1 }, (_, i) => Array.from({ length: sides }, (_, k) => new Vector3().fromBufferAttribute(position, i * sides + k)).reduce((sum, p) => sum.add(p)).divideScalar(sides));
            };
            const cells = (desk) => [...desk.placed.values()].filter(({ part, boxed }) => boxed && part.type === 'battery').map(({ part: { id }, body }) => {
              const ends = desk.wires.map(({ from, to }) => [from, to]).filter((pair) => pair.some((end) => end.startsWith(`${id}:`)));
              return [id, body.getSize(new Vector3()).toArray().map(Math.round), ends.map((pair) => pair.toSorted().join(' ')).sort()];
            });
            const look = (desk) => {
              const [guides, wires] = [true, false].map((yes) => desk.wires.filter((wire) => !!wire.isGuide === yes));
              return { through: wires.flatMap((wire) => hits(desk, drawn(wire)).map((what) => `${wire.id}: ${what}`)), guides: guides.length, said: desk.wires.filter((wire) => /dashed/.test(wire.note)).length, wires: desk.wires.length, cells: cells(desk), stems: desk.wires.every(({ ends }) => ends.every(({ point, leaves }) => leaves.distanceTo(point) > 0.8)) };
            };
            const { 'two rooms': rooms, ...builds } = JSON.parse(plans);
            const out = {};
            for (const [name, plan] of Object.entries(builds)) {
              const desk = encased(plan);
              out[name] = look(desk);
              desk.openTo(1);
              out[`${name}, open`] = look(desk);
            }
            // cases that an agent made, with a wall between the two parts. There can be a hole in that wall, a floor that is thicker than the pins are high, and parts under the case or a metre apart
            const box = (floor, hole) => {
              const base = new Body().add([rect(0, 0, 100, 60)], 0, 30).cut([rect(2, 2, 49, 58)], floor, 31).cut([rect(51, 2, 98, 58)], floor, 31);
              return (hole ? base.cut([rect(48, 20, 52, 40)], 14, 24) : base).mesh();
            };
            const lid = new Body().add([rect(0, 0, 100, 60)], 30, 32).mesh();
            for (const [name, base, mcu, oled] of [['two rooms', box(2), [25, -30, 5], [75, -30, 5]], ['two rooms with a hole', box(2, true), [25, -30, 5], [75, -30, 5]], ['pins in the floor', box(20), [25, -30, 5], [75, -30, 5]],
              ['under the case', box(2), [25, -30, -45], [75, -30, -45]], ['a metre apart', box(2), [-500, -500, 0], [500, 500, 500]]]) {
              const desk = encased(rooms, (shapes) => given(shapes, { parts: { mcu, oled } }, { base, lid }));
              out[name] = look(desk);
              if (name.startsWith('two')) out[name].straight = desk.wires.every(({ ends: [a, b] }) => hits(desk, Array.from({ length: 41 }, (_, i) => a.leaves.clone().lerp(b.leaves, i / 40))).includes('case'));
              desk.openTo(1);
            }
            console.log(JSON.stringify(out));"""
        ran = subprocess.run(["node", "--input-type=module", "-e", script, (ROOT / "hardwire" / "static").as_uri(), json.dumps(plans)], capture_output=True, text=True)
        self.assertEqual(ran.returncode, 0, ran.stderr)
        seen = json.loads(ran.stdout)
        self.assertEqual([one.pop("straight") for name, one in seen.items() if name.startswith("two rooms")], [True, True])     # a straight line goes through that wall, and is found out
        for name, one in seen.items():
            with self.subTest(name):
                guides = 4 if name in ("two rooms", "pins in the floor", "under the case", "a metre apart") else 0
                many = {"pocket-synth": 17, "desk-station": 27, "thirsty-plant/gemini-4-neon": 15, "a strip outside": 3, "a battery behind a switch": 3, "a battery in its socket": 2, "a battery close below its board": 2, "a battery higher than all the rest": 2, "a socket that opens downwards": 6}
                cells = {"a battery behind a switch": [["cell", [30, 6, 20], ["cell:+ s:COM", "cell:- mcu:BAT-"]]], "a battery in its socket": [["cell", [62, 5, 34], ["cell:+ mcu:BAT+", "cell:- mcu:BAT-"]]],
                         "a battery close below its board": [["cell", [35, 5, 30], ["cell:+ mcu:BAT+", "cell:- mcu:BAT-"]]],
                         "a battery higher than all the rest": [["cell", [40, 20, 70], ["cell:+ mcu:VIN", "cell:- mcu:GND.2"]]],
                         "a charger": [["battery", [34, 10, 56], ["battery:+ chg:BAT+", "battery:- chg:BAT-"]]]}
                self.assertEqual(one, {"through": [], "guides": guides, "said": guides, "stems": True, "wires": many.get(name.split(",")[0], 4), "cells": cells.get(name.split(",")[0], [])})

    def test_pieces_of_a_case(self):
        """More pieces than base and lid: each file stays in the project folder, none takes the name of another, and what a cap presses is there."""
        case = {"base": "base.stl", "parts": {"mcu": [0, 0, 3]}, "pieces": {"cap": {"file": "cap.stl", "press": "mcu", "over": True}, "speaker": {"file": "speaker.stl", "inside": True}}}
        self.assertEqual(wiring.complete({**plan([OWN], []), "enclosure": case})[1], [])
        for pieces, field in (({"cap": {"file": "../cap.stl"}}, "enclosure.pieces.cap.file"), ({"cap": {"file": "cap.stl", "press": "btn"}}, "enclosure.pieces.cap.press"), ({"lid": {"file": "cap.stl"}}, "enclosure.pieces.lid")):
            with self.subTest(field):
                self.assertEqual([one["field"] for one in wiring.complete({**plan([OWN], []), "enclosure": {**case, "pieces": pieces}})[1]], [field])
        self.assertIn("enclosure.pieces", [one["field"] for one in wiring.complete({**plan([OWN], []), "enclosure": {"pieces": case["pieces"]}})[1]])

    @unittest.skipUnless(shutil.which("node"), "needs Node.js")
    def test_pieces_are_printed_and_follow_their_parts(self):
        """Each printed piece lies on the bed beside the others. A cap goes down with its button and lets its lamp through. A foot makes the device higher, and what isn't printed doesn't count."""
        script = """const [at] = process.argv.slice(1);
            const [{ Case }, { given, gramsOf, onBed, printFile }, { Body, rect }] = await Promise.all(['case3d', 'enclosure', 'solid'].map((name) => import(`${at}/${name}.js`)));
            const block = (from, to, wide = 20) => new Body().add([rect(0, 0, wide, 20)], from, to).mesh();
            const wish = { parts: {}, pieces: { cap: { press: 'btn', light: 'led', over: true }, foot: {}, speaker: { inside: true } } };
            const fit = given([], wish, { base: block(0, 10), lid: block(10, 12), more: { cap: block(12, 15), foot: block(-2, 0), speaker: block(2, 5) } });
            const places = ({ bodies, size, fits }) => ({ names: bodies.map(({ name }) => name), at: new Set(bodies.map(({ x, y }) => `${x} ${y}`)).size, size, fits });
            const desk = new Case([], fit);
            const cap = desk.bodies[2];
            const now = (state) => [desk.update((id) => state[id]), cap.position.y, cap.material.emissiveIntensity];
            const on = { btn: { pressed: true }, led: { level: 0.5, color: '#ff0000' } };
            console.log(JSON.stringify({ size: fit.size, all: places(onBed(fit, 'both', [60, 60, 50])), one: places(onBed(fit, 'cap', [60, 60, 50])), small: onBed(fit, 'both', [30, 30, 50]).fits,
              grams: +(gramsOf(fit) / gramsOf({ base: block(0, 17) })).toFixed(3), title: Buffer.from(printFile(fit, 'X')).toString('latin1', 0, 50), steps: [now({}), now(on), now(on), now({})], id: cap.userData.part }));"""
        ran = subprocess.run(["node", "--input-type=module", "-e", script, (ROOT / "hardwire" / "static").as_uri()], capture_output=True, text=True)
        self.assertEqual(ran.returncode, 0, ran.stderr)
        said = json.loads(ran.stdout)
        self.assertEqual(said["steps"][0][1:], [0, 0])
        self.assertEqual(said["steps"][1:], [[True, -0.5, 0.5], [False, -0.5, 0.5], [True, 0, 0]])
        self.assertEqual((said["size"], said["id"], said["small"], said["grams"]), ([20, 20, 17], "btn", False, 1))
        self.assertEqual((said["all"]["names"], said["all"]["at"], said["all"]["fits"], said["one"]["names"]), (["base", "lid", "cap", "foot"], 4, True, ["cap"]))
        self.assertTrue(said["title"].startswith("Hardwire case, base and lid and cap and foot"), said["title"])

    @unittest.skipUnless(shutil.which("node"), "needs Node.js")
    def test_what_has_no_board_doesnt_slide_in_the_lid(self):
        """A strip of LEDs is thinner than what held it, and the body of a TMP36 lies beside the middle of its legs. Each of them moves by less than 0.7 mm to any side, and where a wire leaves its pad there is no plastic but the wall of the case."""
        strip = {"id": "x", "type": "neopixel-strip"}
        kinds = [{"id": "x", "type": "tmp36"}, {**strip, "count": 1}, {**strip, "count": 8}, {**strip, "count": 30}, {"id": "x", "type": "neopixel-matrix", "size": "32x8"}]
        script = """await import(process.argv[1]); // it has as much of a page as the models need
            const [{ Model }, { checked, fit, partsInside, wishes }] = await Promise.all(process.argv.slice(2, 4).map((file) => import(file)));
            console.log(JSON.stringify(JSON.parse(process.argv[4]).map((plan) => {
              const made = fit(partsInside(plan).map((part) => new Model(part, false, true).shape), { ...wishes(plan), bench: {} });
              const [x, own] = [made.places.get('x'), made.rooms.filter(({ id, open, shell }) => id === 'x' && !open && !shell)];
              const hits = (boxes) => checked({ ...made, screws: null, lost: [], gates: [], rooms: boxes.map((box) => ({ ...own[0], box })) }).issues.some(({ check }) => check === 'interference');
              const moved = ([dx, dy]) => own.map(({ box: [a, b, c, d, low, high] }) => [a + dx, b + dy, c + dx, d + dy, low, high]);
              const wires = x.part.joints.filter(([u]) => u < 4).map(([u, v]) => x.area([u - 4, v - 0.75, u, v + 0.75])).map(([a, b, c, d]) => [Math.max(0, a), b, c, d, x.z + 0.1, x.z + 1.5]);
              return [[0, 0], [-0.7, 0], [0.7, 0], [0, -0.7], [0, 0.7]].map((by) => hits(moved(by))).concat(wires.length, hits(wires));
            })));"""
        files = [(ROOT / "hardwire" / "static" / name).as_uri() for name in ("enclosure_job.js", "parts3d.js", "enclosure.js")]
        ran = subprocess.run(["node", "--input-type=module", "-e", script, *files, json.dumps([wiring.complete(plan([PICO, kind], []))[0] for kind in kinds])], capture_output=True, text=True, check=True)
        for kind, (rests, *stopped, wires, blocked) in zip(kinds, json.loads(ran.stdout), strict=True):
            with self.subTest(kind):
                self.assertEqual((rests, stopped, wires, blocked), (False, [True] * 4, 3 if "neopixel" in kind["type"] else 0, False))

    @unittest.skipUnless(shutil.which("node"), "needs Node.js")
    def test_shopping_list(self):
        """What you need, to paste into a chat or a spreadsheet. A name can't break the table, and none is run as a formula. What is there of it says the Hardware Explorer, as for a parts list"""
        said = [({"have": 2, "qty_needed": 1}, "You have it"), ({"have": 1, "qty_needed": 3}, "You have 1"), ({"have": 0, "qty_needed": 1}, "To buy"), ({"have": 1, "qty_needed": 9, "pack": True}, "You have some"), ({"have": 0, "qty_needed": 1, "ordered": 1}, "Ordered"),
                ({"have": 0, "qty_needed": 1, "in_use": 1}, "In use"), ({"have": 0, "qty_needed": 1, "wrong": "only takes 0.25 W"}, "Yours only takes 0.25 W")]
        lines = [*({"name": "Resistor", "title": "Resistor 10k", "detail": "10k: Pull-up", "count": mine["qty_needed"], "queries": ["Resistor 10k"], "need": {"type": "resistor", "value": "10k", "watts": False}, "item": 7, "mine": mine} for mine, _ in said),
                 {"name": "=HYPERLINK(1)", "detail": 'a|b\n<i>, "5 %"', "count": 1, "queries": ["x"], "mine": {}}, {"name": "Stand", "count": 1, "printed": True}, {"name": "Jumper wires", "detail": "4 pin to socket", "count": 4, "queries": ["jumper wire"], "packs": True, "mine": {"have": 1, "qty_needed": 1}}]
        script = "const { partsList, shoppingList } = await import(process.argv[1]); const lines = JSON.parse(process.argv[2]); console.log(JSON.stringify([shoppingList('Clock', lines), shoppingList(undefined, [{ name: 'Pico', count: 1 }]), partsList(lines)]))"
        ran = subprocess.run(["node", "--input-type=module", "-e", script, (ROOT / "hardwire" / "static" / "build_guide.js").as_uri(), json.dumps(lines)], capture_output=True, text=True, check=True)
        full, bare, saved = json.loads(ran.stdout)
        self.assertEqual(full["markdown"], "# Shopping list for Clock\n\n| Qty | Part | Details | Yours |\n|---:|---|---|---|\n" + "".join("| %d | Resistor | 10k: Pull-up | %s |\n" % (mine["qty_needed"], yours) for mine, yours in said) +
                                           "| 1 | =HYPERLINK(1) | a\\|b &lt;i>, \"5 %\" | To buy |\n| 1 | Stand |  | To print |\n| 4 | Jumper wires | 4 pin to socket | You have some |\n")
        self.assertEqual(list(csv.reader(full["csv"].splitlines()))[len(said):], [["1", "Resistor", "10k: Pull-up", "Yours only takes 0.25 W"], ["1", "'=HYPERLINK(1)", 'a|b <i>, "5 %"', "To buy"], ["1", "Stand", "", "To print"],
                                                                                  ["4", "Jumper wires", "4 pin to socket", "You have some"]])
        self.assertEqual(bare, {"markdown": "# Shopping list\n\n| Qty | Part | Details |\n|---:|---|---|\n| 1 | Pico |  |\n", "csv": "Qty,Part,Details\r\n1,Pico,\r\n"})        # nobody knows yet what is there
        self.assertEqual(saved[len(said) - 1:], [{"name": "Resistor 10k", "qty_needed": 1, "notes": "10k: Pull-up", "part": 7, "need": {"type": "resistor", "value": "10k", "queries": ["Resistor 10k"]}}, {"name": "=HYPERLINK(1)", "qty_needed": 1, "notes": 'a|b\n<i>, "5 %"', "need": {"queries": ["x"]}},
                                                 {"name": "Jumper wires", "qty_needed": 1, "notes": "4 of them: 4 pin to socket", "need": {"queries": ["jumper wire"], "packs": True}}])          # one pack is enough

    @unittest.skipUnless(shutil.which("node"), "needs Node.js")
    def test_a_saved_list_says_which_one(self):
        """Who takes it to a shop has to know that it is a fuse of 500 mA. The note only says what the name doesn't"""
        rows = [({"type": "resistor", "value": "220"}, "Resistor 220", None), ({"type": "resistor", "value": "100", "name": "2W"}, "Resistor 100, 2 W", None), ({"type": "fuse", "value": "500mA"}, "Fuse 500mA", "glass"), ({"type": "led", "color": "red"}, "LED red", None), ({"type": "diode", "size": "1N4007"}, "Diode 1N4007", None),
                ({"type": "regulator", "size": "IN GND OUT", "volts": 3.3}, "Voltage regulator, 3.3 V", "IN GND OUT"), ({"type": "supply", "volts": 12}, "Power supply, 12 V", None), ({"type": "battery", "size": "LiPo"}, "LiPo battery, 3.7 V", None), ({"type": "battery", "size": "pack", "volts": 12, "name": "Battery 1200mAh"}, "Battery 1200mAh, 12 V", "pack"),
                ({"type": "battery", "size": "18650"}, "18650 battery", "3.7 V"), ({"type": "ssd1306"}, "OLED display SSD1306", "128x64, white, I2C 0x3C"), ({"type": "bme280"}, "BME280 climate sensor", "I2C 0x76")]
        done, _ = wiring.complete(plan([{"id": "p%d" % i, **part} for i, (part, *_) in enumerate(rows)], []))
        script = "const { lineFor, partsList } = await import(process.argv[1]); console.log(JSON.stringify(partsList(JSON.parse(process.argv[2]).parts.map((part) => lineFor(part)))))"
        ran = subprocess.run(["node", "--input-type=module", "-e", script, (ROOT / "hardwire" / "static" / "build_guide.js").as_uri(), json.dumps(done)], capture_output=True, text=True, check=True)
        self.assertEqual([(line["name"], line.get("notes")) for line in json.loads(ran.stdout)], [(name, notes) for _, name, notes in rows])

    BOARD = {"schema": "hardwire-wiring/1", "title": "Soldered", "parts": [{"id": "mcu", "type": "waveshare-s3-lcd-1-85"}, {"id": "small", "type": "breadboard-mini", "mm": [13, 29, 1.6]}, {"id": "btn", "type": "button"}, {"id": "r", "type": "resistor", "value": "220"}, {"id": "led", "type": "led"}],
             "wires": [{"from": "mcu:GND", "to": "small:1t"}, {"from": "mcu:GPIO43", "to": "small:5t"}, {"from": "mcu:GPIO44", "to": "small:9t"}, {"from": "small:9t", "to": "btn:1"}, {"from": "small:1t", "to": "btn:2"}, {"from": "small:5t", "to": "r:1"}, {"from": "r:2", "to": "led:A"}, {"from": "small:1t", "to": "led:C"}],
             "enclosure": {"base": "base.stl", "parts": {"mcu": [0, 0, 0], "small": [40, 0, 3], "btn": [40, 0, 5], "led": [40, 8, 5]}}}

    def test_a_breadboard_becomes_a_board_with_holes(self):
        """Its mm says how large that is, and needs all three. Without it, a breadboard stays one in a case too."""
        self.assertEqual(wiring.complete(self.BOARD)[1], [])
        for mm, wrong in ((None, []), ([13, 29], ["parts.1.mm"])):
            part = {key: value for key, value in {**self.BOARD["parts"][1], "mm": mm}.items() if value}
            with self.subTest(mm=mm):
                self.assertEqual(wrong, [one["field"] for one in wiring.complete({**self.BOARD, "parts": [self.BOARD["parts"][0], part, *self.BOARD["parts"][2:]]})[1]])

    @unittest.skipUnless(shutil.which("node"), "needs Node.js")
    def test_what_is_soldered_to_a_board_needs_no_wire(self):
        """Only the cable of the board is left: one wire for each pin, also for the light behind its resistor. All come from one socket, though another ground is nearer.
        A Qwiic cable keeps its four wires, too, with the same pins nearer beside it, and also if they went over a breadboard, which isn't there any more. In a row of them the header of a sensor needs no wire to its own sockets, and where a cable ends there is room for its plug."""
        script = """const [at, plan] = process.argv.slice(1);
            const [{ soldered, wishes }, { places }] = await Promise.all(['enclosure', 'netlist'].map((name) => import(`${at}/${name}.js`)));
            const pin = (part, pin, x) => ({ part, pin, x, y: 0, z: 0 });
            const socket = (row, ...rest) => ({ ...pin('mcu', ...rest), row });
            const pins = [socket(1, 'GND', 30), socket(2, 'GND.2', 0), socket(2, 'GPIO43', 1), socket(2, 'GPIO44', 2), pin('small', '1t', 40), pin('small', '5t', 41), pin('small', '9t', 42), pin('btn', '1', 39), pin('btn', '2', 39), pin('led', 'A', 38), pin('led', 'C', 38)];
            const names = (wires) => wires.map((ends) => ends.map(({ part, pin }) => `${part}:${pin}`).join(' ')).sort();
            const beside = [pin('mcu', '3V3', 30), pin('mcu', 'GND.1', 31), socket(5, 'QWIIC_GND', 0), socket(5, 'QWIIC_3V3', 1), socket(5, 'QWIIC_SDA', 2), socket(5, 'QWIIC_SCL', 3), ...['VIN', 'GND', 'SDA', 'SCL'].map((name, i) => pin('air', name, 40 + i)), pin('oled', 'VCC', 20), pin('oled', 'GND', 21)];
            console.log(JSON.stringify([names(soldered(JSON.parse(plan), pins, new Map([['btn', 'small'], ['led', 'small']]))), ...JSON.parse(more).map((one) => names(soldered(one, beside.filter((at) => one.parts.some(({ id }) => id === at.part))))), ...JSON.parse(row).flatMap((one) => {
              const wires = soldered(one, one.parts.flatMap((part, i) => places(part).map(({ pin, x, y, row, cable }) => ({ part: part.id, pin, x: x - 70 * i, y, z: 0, row: cable && row }))));
              return [names(wires), [...new Set(wires.flat().filter(({ row }) => row !== undefined).map(({ part, row }) => `${part}, ${row}`))].sort(), wishes(one).plugged.sort()];
            })]));"""
        script, mcu, both = script.replace("[at, plan]", "[at, plan, more, row]"), {"id": "mcu", "type": "uno-r4-wifi"}, ["mcu:3V3 oled:VCC", "mcu:GND oled:GND"]
        row = wiring.complete(plan([mcu, SHT, SCREEN], chain("mcu", "sht", "oled")))[0]
        more = [wiring.complete(plan(parts, wires))[0] for parts, wires in (([mcu, AIR], QWIIC), ([mcu, AIR, OLED], [*QWIIC, *both]), ([mcu, BREAD, AIR], ["mcu:QWIIC_3V3 bb:1t", "bb:1t air:VIN", "mcu:QWIIC_GND bb:2t", "bb:2t air:GND", *QWIIC[2:]]))]
        ran = subprocess.run(["node", "--input-type=module", "-e", script, (ROOT / "hardwire" / "static").as_uri(), json.dumps(self.BOARD), json.dumps(more), json.dumps([row])], capture_output=True, text=True)
        self.assertEqual(ran.returncode, 0, ran.stderr)
        cable = sorted(["mcu:QWIIC_3V3 air:VIN", "mcu:QWIIC_GND air:GND", "mcu:QWIIC_SDA air:SDA", "mcu:QWIIC_SCL air:SCL"])
        *known, found, used, roomy = json.loads(ran.stdout)
        self.assertEqual(known, [["mcu:GND.2 small:1t", "mcu:GPIO43 small:5t", "mcu:GPIO44 small:9t"], cable, sorted([*cable, "mcu:3V3 oled:VCC", "mcu:GND.1 oled:GND"]), cable])
        self.assertEqual((found, used), (sorted("%(from)s %(to)s" % wire for wire in row["wires"]), roomy))

    @unittest.skipUnless(shutil.which("node"), "needs Node.js")
    def test_a_board_with_holes_goes_into_the_case_with_all_that_is_on_it(self):
        """As one piece: its parts lie as they do on the breadboard, each that somebody sees or presses below an opening, and the USB socket of a board at a wall. Without mm, a breadboard stays out of the case."""
        on = lambda bread, *parts: [{**part, "on": "bb"} for part in parts] + [{"id": "bb", **bread}]
        btn, led, r = {"id": "btn", "type": "button", "size": "12mm"}, {"id": "led", "type": "led"}, {"id": "r", "type": "resistor", "value": "220"}
        oled, pico = {"id": "oled", "type": "ssd1306"}, {"id": "mcu", "type": "pico"}
        small, light = {"type": "breadboard-mini", "mm": [36, 30, 1.6]}, ["mcu:GP3 btn:1", "mcu:GND btn:2", "mcu:GP4 r:1", "r:2 led:A", "mcu:GND led:C"]
        screen = ["mcu:GND oled:GND", "mcu:3V3 oled:VCC", "mcu:GP4 oled:SDA", "mcu:GP5 oled:SCL"]
        plans = {
            "small": plan([pico, *on(small, btn, led, r)], light),
            "bare": plan([pico, *on({"type": "breadboard-mini"}, btn, led, r)], light),
            "tiny": plan([pico, *on({**small, "mm": [10, 10, 1.6]}, btn, led, r)], light),
            "whole": plan(on({"type": "breadboard", "mm": [74, 44, 1.6]}, pico, oled, {"id": "btn", "type": "button"}), [*screen, "mcu:GP9 btn:1", "mcu:GND btn:2"]),
        }
        plans = {name: wiring.complete(data)[0] for name, data in plans.items()}
        script = """const [at, plans] = process.argv.slice(1);
            const ink = new Proxy({}, { get: (o, key) => o[key] ?? (() => ({ addColorStop() {} })), set: (o, key, value) => ((o[key] = value), true) });
            globalThis.document = { createElement: () => ({ getContext: () => ink }) };
            const [{ Model }, { checked, fit, partsInside, wishes }, { arrange }] = await Promise.all(['parts3d', 'enclosure', 'netlist'].map((name) => import(`${at}/${name}.js`)));
            // how many surfaces of a mesh are above or below a place
            const walls = (mesh, x, y) => {
              let n = 0;
              for (let i = 0; i < mesh.length; i += 9) {
                const side = [0, 3, 6].map((a) => [mesh[i + a] - x, mesh[i + a + 1] - y, mesh[i + ((a + 3) % 9)] - x, mesh[i + ((a + 3) % 9) + 1] - y]).map(([a, b, c, d]) => Math.sign(a * d - b * c));
                n += Math.abs(side[0] + side[1] + side[2]) === 3;
              }
              return n;
            };
            const out = {};
            for (const [name, plan] of Object.entries(JSON.parse(plans))) {
              const made = fit(partsInside(plan).map((part) => new Model(part, false, true).shape), wishes(plan));
              const [places, desk, { checks, issues }] = [made.places, arrange(plan), checked(made)];
              const apart = (where, a, b) => Math.hypot(where.get(a).x - where.get(b).x, where.get(a).y - where.get(b).y);
              const open = [...places.values()].filter(({ part }) => part.front.length).filter((p) => !walls(made.lid, ...p.at(p.part.front[0].x + 0.03, p.part.front[0].y + 0.02))).map(({ part }) => part.id);
              const pairs = plan.parts.filter(({ on }) => on).map(({ id }) => id).flatMap((a, i, all) => all.slice(i + 1).map((b) => [a, b]));
              out[name] = { inside: [...places.keys()].sort(), open: open.sort(), checks, issues: issues.map(({ message }) => message), moved: places.has('bb') ? Math.max(...pairs.map(([a, b]) => Math.abs(apart(places, a, b) - apart(desk, a, b)))) : null,
                above: places.has('bb') ? plan.parts.filter(({ on }) => on).every(({ id }) => places.get(id).z > places.get('bb').z + 1.59) : null, usb: made.gates.filter(({ kind }) => kind).map(({ away, most }) => away <= most) };
            }
            console.log(JSON.stringify(out));"""
        ran = subprocess.run(["node", "--input-type=module", "-e", script, (ROOT / "hardwire" / "static").as_uri(), json.dumps(plans)], capture_output=True, text=True)
        self.assertEqual(ran.returncode, 0, ran.stderr)
        made = json.loads(ran.stdout)
        for name in ("small", "whole"):
            with self.subTest(name):
                self.assertEqual(sorted(part["id"] for part in plans[name]["parts"]), made[name]["inside"])
                self.assertEqual(["btn", "led"] if name == "small" else ["btn", "oled"], made[name]["open"])
                self.assertLess(made[name]["moved"], 0.01)
                self.assertTrue(made[name]["above"])
                self.assertEqual([True], made[name]["usb"])
                self.assertEqual("ok", made[name]["checks"]["interference"], made[name]["issues"])
        self.assertEqual([], made["small"]["issues"])
        self.assertTrue(any("btn ends" in said for said in made["whole"]["issues"]), made["whole"]["issues"])                     # the display is higher
        self.assertEqual(["btn", "led", "mcu", "r"], made["bare"]["inside"])
        self.assertTrue(any("needs a board of at least" in said for said in made["tiny"]["issues"]), made["tiny"]["issues"])

    @unittest.skipUnless(shutil.which("node"), "needs Node.js")
    def test_shopping_list_of_a_printed_case(self):
        """The screws, inserts, wire and glue that a case needs besides, with the numbers that an agent gets for the same case. Each is only there if this case needs it."""
        amoled, cell = {"id": "mcu", "type": "waveshare-s3-amoled-1-75"}, {**CELL, "size": "LiPo", "mm": [34, 50, 6]}
        wanted = [({**plan([PICO, OLED, BUTTON, {"id": "arm", "type": "sg90"}], [*I2C, "mcu:GP3 b:1", "mcu:GND b:2", "mcu:VBUS arm:VCC", "mcu:GND arm:GND", "mcu:GP6 arm:SIG"]), "enclosure": {}},
                   ["Printed case", "Countersunk screw, M3 × %(length)d", "Heat-set insert, M3 × %(insert)d", "Thin stranded wire", "Heat-shrink tubing", "Hot glue", "Cable tie"]),
                  ({**plan([amoled, AIR], ["mcu:3V3 air:VIN", "mcu:GND air:GND", "mcu:GPIO17 air:SDA", "mcu:GPIO18 air:SCL"]), "enclosure": {"screw_head": "cap", "inserts": False}},       # its wires go into a socket on its back
                   ["Printed case", "Cap head screw, M3 × %(length)d", "Solid wire, 0.5 to 0.6 mm", "Heat-shrink tubing", "Hot glue"]),
                  ({**plan([{"id": "mcu", "type": "feather-esp32-s3"}, cell], ["cell:+ mcu:BAT+", "cell:- mcu:BAT-"]), "enclosure": {}},        # the battery only has to be plugged in
                   ["Printed case", "Countersunk screw, M3 × %(length)d", "Heat-set insert, M3 × %(insert)d", "Insulating tape"]),
                  ({**self.BOARD, "enclosure": {}},            # its breadboard becomes a board with holes
                   ["Printed case", "Countersunk screw, M3 × %(length)d", "Heat-set insert, M3 × %(insert)d", "Board with holes (perfboard), 13 × 29 mm", "Thin stranded wire", "Heat-shrink tubing", "Hot glue"])]
        script = """const [{ caseFor, extrasFor }, { linesForCase }] = await Promise.all(process.argv.slice(1, 3).map((file) => import(file)));
            const bench = { filament: 'PETG' };
            console.log(JSON.stringify(JSON.parse(process.argv[3]).map((plan) => [caseFor({ plan, bench, format: 'stl' }).about, linesForCase(plan, extrasFor({ plan, bench }))])));"""
        files = [(ROOT / "hardwire" / "static" / name).as_uri() for name in ("enclosure_job.js", "build_guide.js")]
        ran = subprocess.run(["node", "--input-type=module", "-e", script, *files, json.dumps([wiring.complete(p)[0] for p, _ in wanted])], capture_output=True, text=True, check=True)
        for (about, lines), (_, names) in zip(json.loads(ran.stdout), wanted, strict=True):
            with self.subTest(names[1]):
                self.assertEqual([line["name"] for line in lines], [name % about["screws"] if "%" in name else name for name in names])
                self.assertEqual((lines[0]["detail"], lines[1]["count"]), ("%d × %d × %d mm, about %d g of PETG" % (*(int(mm + 0.5) for mm in about["size"]), about["grams"]), about["screws"]["count"]))
        self.assertEqual([next((line["count"] for line in lines if "wire" in line["name"]), 0) for _, lines in json.loads(ran.stdout)], [6, 4, 0, 5])             # the servo and the battery bring theirs along
        glue, tie = (next(line for line in json.loads(ran.stdout)[0][1] if line["name"] == name) for name in ("Hot glue", "Cable tie"))
        self.assertEqual([line["detail"].rpartition(part)[1:] for line, part in ((glue, "OLED display, Button"), (tie, "SG90 micro servo"))], [("OLED display, Button", ""), ("SG90 micro servo", ", so that nobody can pull it out")])

    @unittest.skipUnless(shutil.which("node"), "needs Node.js")
    def test_notes_about_a_board(self):
        """Without its antenna the radio of a LoRa board can break, so whoever builds reads that above the first wire, and before what there is to say about the breadboard. What only matters for the plan or the program is for the agent, which hears both"""
        lora, usb = {"id": "mcu", "type": "heltec-lora32-v4"}, "Unplug the USB cable first, and leave it out until the last wire is in."
        builds = [[UNO], [lora], [{**lora, "name": "Sender", "note": "In the garden"}, {**lora, "id": "two", "name": "Receiver"}, {"id": "bb", "type": "breadboard-full"}], [{"id": "mcu", "type": "digispark"}]]
        script = "const { beforeWires } = await import(process.argv[1]); console.log(JSON.stringify(JSON.parse(process.argv[2]).map((parts) => beforeWires({ parts, wires: [] }))))"
        ran = subprocess.run(["node", "--input-type=module", "-e", script, (ROOT / "hardwire" / "static" / "build_guide.js").as_uri(), json.dumps(builds)], capture_output=True, text=True, check=True)
        card = wiring.card("heltec-lora32-v4")
        antenna, *others = card["about"]
        shape, *more = wiring.card("digispark")["about"]                                        # its USB plug is part of it, so there is no cable
        self.assertEqual(json.loads(ran.stdout), [[usb], [usb, "Heltec WiFi LoRa 32 V4: " + antenna, *others], [usb, "Sender: In the garden", antenna, *others, "Receiver: " + antenna, *wiring.TYPES["breadboard-full"]["about"]],
                                                  ["Pull Digispark (ATtiny85) out of the USB socket first, and leave it out until the last wire is in.", "Digispark (ATtiny85): " + shape, *more]])
        self.assertEqual(("Connect the LoRa antenna before the radio sends" in antenna, any("SPI.begin()" in line for line in card["planning"]), "planning" in wiring.card("nano-33-iot")), (True, True, False))

    @unittest.skipUnless(shutil.which("node"), "needs Node.js")
    def test_notes_about_each_part(self):
        """What protects a part is said with its first wire, also if the guide lists that wire under another part: a motor can have all of its wires at its driver, and a charger at its battery. And a motor gets the volts of the supply of that driver, not those of its signals.
        What the card of a board says about an inlet stands beside the wire that feeds it, and beside none if the board gives its 5 V to others there"""
        done, _ = wiring.complete(plan([UNO, {"id": "motor", "type": "dc-motor"}, {"id": "driver", "type": "drv8833"}, {"id": "charger", "type": "tp4056"}, {"id": "cell", "type": "battery"}],
                                       ["cell:+ charger:BAT+", "cell:- charger:BAT-", "driver:AOUT1 motor:+", "driver:AOUT2 motor:-", "mcu:5V driver:VM", "mcu:GND driver:GND"]))
        script = "const [{ buildSteps }, { describe }] = await Promise.all(process.argv.slice(1, 3).map((file) => import(file))); const plan = JSON.parse(process.argv[3]); " \
                 "console.log(JSON.stringify(buildSteps(plan, describe(plan)).map(({ owner, meets, wire }) => [owner, meets.map(({ id }) => id).join(' '), wire.carries, wire.volts ?? null])))"
        ran = subprocess.run(["node", "--input-type=module", "-e", script, *((ROOT / "hardwire" / "static" / name).as_uri() for name in ("build_guide.js", "netlist.js")), json.dumps(done)], capture_output=True, text=True, check=True)
        script = script.replace("[owner, meets.map(({ id }) => id).join(' '), wire.carries, wire.volts ?? null]", "[owner, meets.length, wires.length, phase]").replace("({ owner, meets, wire })", "({ owner, meets, wires, phase })")
        row, _ = wiring.complete(plan([R4, SHT, SCREEN, LED, R], ["mcu:D5 r:1", "r:2 led:A", "led:C mcu:GND", *chain("mcu", "sht", "oled")]))
        steps = json.loads(subprocess.run(["node", "--input-type=module", "-e", script, *((ROOT / "hardwire" / "static" / name).as_uri() for name in ("build_guide.js", "netlist.js")), json.dumps(row)], capture_output=True, text=True, check=True).stdout)
        self.assertEqual(steps, [["led", 1, 1, "power"], ["sht", 1, 4, "signal"], ["oled", 1, 4, "signal"], ["r", 1, 1, "signal"], ["r", 0, 1, "signal"]])         # a cable with two plugs is one step
        plans = [wiring.complete(plan([{"id": "mcu", "type": "d1-mini"}, *parts], wires))[0] for parts, wires in (([FROM(5), SWITCH], ["psu:+ s:COM", "s:1 mcu:5V", "psu:- mcu:GND"]), ([SENSOR], ["mcu:5V far:VCC", "mcu:GND far:GND"]))]
        script = "const { describe } = await import(process.argv[1]); console.log(JSON.stringify(JSON.parse(process.argv[2]).map((plan) => describe(plan).map(({ note }) => note ?? null))))"
        notes = json.loads(subprocess.run(["node", "--input-type=module", "-e", script, (ROOT / "hardwire" / "static" / "netlist.js").as_uri(), json.dumps(plans)], capture_output=True, text=True, check=True).stdout)
        self.assertEqual(notes, [[None, wiring.TYPES["d1-mini"]["notes"]["5V"], None], [None, None]])
        self.assertEqual(json.loads(ran.stdout), [["driver", "driver", "power", 5], ["driver", "", "ground", 0], ["driver", "motor", "DC motor (N20)", 5], ["driver", "", "DC motor (N20)", 5], ["cell", "cell charger", "power", 3.7], ["cell", "", "ground", 0]])

    @unittest.skipUnless(shutil.which("node"), "needs Node.js")
    def test_what_is_yours(self):
        """A search for an LED also finds a ring of 16 LEDs. The build guide doesn't take that for the LED, unless somebody has chosen it. Nor does it look for a 1N4001 if the plan needs a 1N4007, which withstands 1000 V and not 50.
        And a 1N4148W has no legs: what goes onto a circuit board doesn't count for a breadboard, whoever has chosen it. Four gates that do AND are not the same as four that do NAND, although one type stands for both.
        Nor is a supply of 48 V one of 12 V. But one that says nothing of its volts can be, an adjustable one can give them, and AA cells of 1.2 V are those that one can charge."""
        ring, led, lamp, kit, amp, air = "NeoPixel ring, 16 LEDs", "LED, green", "LEDs out of an old lamp", "LED and resistor assortment", "MAX98357A amplifier", "BME280 sensor"
        red, generic, multi = "LED 5 mm red", "5 mm LED assortment", "LED 5 mm kit (red, green, yellow)"
        cases = [({"type": "led"}, [ring], None), ({"type": "led"}, [ring, led], led), ({"type": "led", "item": 1}, [ring], ring),
                 ({"type": "led"}, [lamp], lamp), ({"type": "module"}, [amp], amp), ({"type": "bme280-6pin"}, [air], air),           # their pictures don't say that they are something else
                 ({"type": "resistor"}, [kit], kit), ({"type": "rgb-led"}, [kit], None), ({}, ["Arduino Uno R3"], None),              # the last one is a cable, and a note on the Uno has the word
                 ({"type": "led", "color": "red"}, [red], red), ({"type": "led", "color": "green"}, [red], None), ({"type": "led", "color": "yellow"}, [red], None),
                 ({"type": "led", "drawing": "/static/parts/led-green.webp"}, [red], None), ({"type": "led", "color": "green"}, [red, led], led),
                 ({"type": "led", "color": "green"}, [generic], generic), ({"type": "led", "color": "green"}, [generic, led], led),
                 ({"type": "led", "color": "green"}, [multi], multi), ({"type": "led", "color": "blue"}, [multi], None), ({"type": "led", "color": "green", "item": 1}, [red], red),
                 ({"type": "led", "color": "green"}, ["LED 5mm ultraviolet"], None), ({"type": "led", "color": "green"}, ["LED_red"], None),
                 ({"type": "led", "color": "", "drawing": "/static/parts/led-green.webp"}, [red], None),
                 ({"type": "resistor", "watts": 2}, ["Resistor kit 1/4W", "Resistor 10k", "Resistor 10k 3 W"], "Resistor 10k 3 W"), ({"type": "resistor", "watts": 2}, ["Resistor kit", "Resistor 10k 1W"], None),
                 ({"type": "led", "color": "red"}, ["LED red 0603", red], red), ({"type": "resistor"}, ["Resistor 10k, 0805"], None), ({"type": "ne555"}, ["NE555DR SOIC-8"], None), ({"type": "neopixel-strip"}, ["WS2812B strip, 5050 SMD"], "WS2812B strip, 5050 SMD")]
        flat, tube, strip = "1N4148W SOD-123 diode", "1N4148 diode", "1N4148W"              # below, what the search was for comes first. It finds all of them
        codes = [("LM7805", "regulator", ["LM7805 voltage regulator"], "LM7805 voltage regulator"), ("7805", "regulator", ["Buck converter 5V, like a 7805", "7805 voltage regulator"], "7805 voltage regulator"),
                 *((re.match(r"[A-Z]+78\d\d|LD1117V33", name)[0], "regulator", [name], name) for name in ("L7805CV", "L7812ABV-DG", "L7805CP", "MC7805CTG", "MC7805ABTG", "UA7805CKCS", "LM7805CT/NOPB", "KA7805ETU", "LD1117V33C")),
                 *((re.match(r"[A-Z]+78\d\d", name)[0], "regulator", [name], None) for name in ("L7805CDT-TR", "L7805ABD2T-TR", "MC7805BDTG", "MC7805CD2TR4G", "UA7805CKTTR", "LM7805MP/NOPB", "LM7805SX/NOPB")), ("1N4148", "diode", [flat], None), ("1N4148", "diode", [tube], tube), ("1N4148", "diode", [strip, tube], tube), ("1N4007", "diode", ["1N4007RLG"], "1N4007RLG"), ("BC547", "transistor", ["BC 547B"], "BC 547B"), ("2N3904", "transistor", ["2N3904BU TRANS NPN TO92-3"], "2N3904BU TRANS NPN TO92-3"),
                 ("S8050", "transistor", ["S8050 J3Y SOT-23"], None), ("IRLZ44N", "mosfet", ["IRLZ44NS", "IRLZ44NPBF"], "IRLZ44NPBF"), ("1N5819", "diode", [("1N5819 Schottky diode", {"Package": "SMA"})], None), ("1N5819", "diode", [("1N5819 Schottky diode", {"Package": "DO-41", "Manufacturer": "SMC"})], "1N5819 Schottky diode")]
        cases += [({"type": kind, "query": query}, names, right) for query, kind, names, right in codes] + [({"type": "diode", "query": "1N4148", "item": 1}, [flat], None)]
        cases += [({"type": kind, "drawing": "/static/parts/%s-%s.webp" % (kind, chip)}, [name], right) for kind, chip, name, right in (
            ("lm358", "TL072", "TL082CP", None), ("lm358", "TL072", "LM358N dual op-amp", None), ("lm358", "TL072", "TL072CP", "TL072CP"), ("lm358", "TL072", "TL072CDR SOIC-8", None), ("lm358", "LM358", "LM358 amplifier module", None),
            ("lm358", "TL072", "Op-amp kit: LM358, TL072, NE5532", "Op-amp kit: LM358, TL072, NE5532"), ("74hc00", "74HC08", "SN74HC00N", None), ("74hc00", "74HC08", "SN74HC08N", "SN74HC08N"))]
        cases += [({"type": "lm358", "drawing": None}, ["TL082CP"], "TL082CP")]               # the plan wants a TL082. Of that there is no picture, because the one of a TL072 has its number on it
        cases += [({"type": kind, "drawing": "/static/parts/%s.webp" % pic}, names, right) for kind, pic, names, right in (                  # a V3 has its pins in other places than a V2. And a shield or a case for a board is none
            ("nodemcu", "nodemcu-V2", ["NodeMCU Lolin V3"], None), ("nodemcu", "nodemcu-V3", ["NodeMCU V2 Amica", "NodeMCU Lolin V3"], "NodeMCU Lolin V3"), ("nodemcu", "nodemcu-V3", ["NodeMCU ESP8266"], "NodeMCU ESP8266"),
            ("d1-mini", "d1-mini", ["D1 mini Relay Shield"], None), ("d1-mini", "d1-mini", ["Case for a D1 mini", "WeMos D1 mini"], "WeMos D1 mini"), ("uno", "uno", ["Arduino Uno proto shield"], None),
            ("heltec-lora32-v3", "heltec-lora32-v3", ["Heltec WiFi LoRa 32 V3 with case"], "Heltec WiFi LoRa 32 V3 with case"))]
        cases += [({"type": kind, "volts": volts, "query": kind}, names, right) for kind, volts, names, right in (
            ("supply", 12, ["Power supply 48V"], None), ("supply", 12, ["Power supply 48V", "Power supply, AC 100-240V to DC 12V"], "Power supply, AC 100-240V to DC 12V"), ("supply", 12, ["Lab power supply 30V 10A"], "Lab power supply 30V 10A"), ("supply", 12, ["Power supply"], "Power supply"),
            ("supply", 5, ["USB power supply 5.1V"], "USB power supply 5.1V"), ("battery", 3.7, ["3S LiPo battery"], None), ("battery", 3.7, ["LiPo battery 1000mAh"], "LiPo battery 1000mAh"), ("battery", 1.5, ["AA battery NiMH 1.2V"], "AA battery NiMH 1.2V"), ("battery", 9, ["Battery"], "Battery"))]
        named = [(line, [n if isinstance(n, tuple) else (n, {}) for n in names]) for line, names, _ in cases]
        def found(line, parts):
            need, rows = {"queries": [line["query"]] if "query" in line else [], **{k: v for k, v in line.items() if k not in ("query", "item")}}, [{"name": n, "status": "in_stock", "specs_json": json.dumps(specs)} for n, specs in parts]
            return [one["name"] for one in rows if not matching.misfit(need, one)] if "item" in line else [one["name"] for one in matching.usable(need, rows, line.get("query", ""))]
        prints = [({"type": "diode", "size": "1N4007"}, ["1N4007"]), ({"type": "diode", "size": "1N4007", "name": "1N4001"}, ["1N4001"]), ({"type": "diode", "size": "1N4007", "name": "1N4001 flyback diode"}, ["1N4001"]),
                  ({"type": "transistor", "size": "BC547", "name": "BC547B"}, ["BC547B", "BC547"]), ({"type": "transistor", "size": "NPN CBE", "name": "BC548"}, ["BC548"]), ({"type": "transistor", "size": "NPN CBE", "name": "Pump"}, ["BC547", "BC337", "NPN Transistor"]),
                  ({"type": "zener", "volts": 3.3, "name": "BZX55C3V3"}, ["BZX55C3V3"]), ({"type": "resistor", "value": "10k", "name": "10k"}, None), ({"type": "lm358", "size": "TL072", "name": "TL072CP"}, ["TL072CP", "TL072"]),
                  ({"type": "74hc00", "size": "74HC08"}, ["74HC08", "SN74HC08", "CD74HC08", "MC74HC08", "MM74HC08", "TC74HC08", "M74HC08"]), ({"type": "regulator", "size": "L7805"}, ["L7805", "LM7805", "MC7805", "KA7805", "UA7805", "7805"]),
                  ({"type": "regulator", "size": "IN GND OUT", "volts": 3.3}, []), ({"type": "regulator", "size": "GND OUT IN", "volts": 3.3}, ["LD1117V33"])]           # an L7805 has its legs in the same order, but it gives 5 V
        drawn = [({"type": "lm358", "size": "TL072", "name": "TL072CP"}, "lm358-TL072"), ({"type": "lm358", "size": "TL072", "name": "TL082CP"}, None), ({"type": "ne555", "name": "TLC555"}, None), ({"type": "ne555", "name": "Tone"}, "ne555")]            # the same rule as in drawings.py
        self.assertEqual([next(iter(found(line, parts)), None) for line, parts in named], [right for _, _, right in cases])
        script = "const { drawingOf, printsOf } = await import(process.argv[1]); const [parts, drawn] = JSON.parse(process.argv[2]); console.log(JSON.stringify([parts.map(printsOf), drawn.map(drawingOf)]))"
        ran = subprocess.run(["node", "--input-type=module", "-e", script, (ROOT / "hardwire" / "static" / "netlist.js").as_uri(), json.dumps([[part for part, _ in prints], [part for part, _ in drawn]])], capture_output=True, text=True, check=True)
        self.assertEqual(json.loads(ran.stdout), [[right for _, right in prints], [right and "/static/parts/%s.webp" % right for _, right in drawn]])


class OwnShape(unittest.TestCase):
    """A part that an agent designs itself, on its way to the printer: the example in plain Python from the skill print3d-enclosure, and the three scripts of that skill."""

    def setUp(self):
        self.tools = ROOT / "hardwire" / "skills" / "print3d-enclosure"
        sys.path.append(str(self.tools))
        self.addCleanup(sys.path.remove, str(self.tools))
        self.folder = pathlib.Path(self.enterContext(tempfile.TemporaryDirectory()))
        example = re.findall(r"```python\n(.*?)```", skills.open_skill("print3d-enclosure", "build123d"), re.S)[-1]
        subprocess.run([sys.executable, "-c", example], cwd=self.folder, check=True)

    def script(self, name, *args):
        done = subprocess.run([sys.executable, "-B", self.tools / (name + ".py"), *args], cwd=self.folder, capture_output=True, encoding="utf-8", timeout=60, env={**os.environ, "PYTHONIOENCODING": "cp1252"})       # as on Windows
        return done.returncode, done.stdout + done.stderr

    def save(self, name, faces):
        (self.folder / name).write_bytes(bytes(80) + struct.pack("<I", len(faces)) + b"".join(struct.pack("<12fH", 0, 0, 0, *(v for p in f for v in p), 0) for f in faces))

    def model(self, name, text):
        with zipfile.ZipFile(self.folder / name, "w") as z:
            z.writestr("3D/3dmodel.model", text)

    def pixels(self, name):
        """-> the rows of a picture. Each pixel is the number of its colour"""
        data = (self.folder / name).read_bytes()
        self.assertEqual(data[:8], b"\x89PNG\r\n\x1a\n")
        wide, dots = struct.unpack_from(">I", data, 16)[0], zlib.decompress(data[data.index(b"IDAT") + 4:-16])
        return [dots[k + 1:k + 1 + wide] for k in range(0, len(dots), wide + 1)]

    def test_sculta_case(self):
        from hardwire import probe
        cli = probe.locate("sculta")
        if not cli:
            self.skipTest("needs Sculta")
        recipe = skills.open_skill("print3d-enclosure", "sculta")
        for name, code in zip(("base", "lid"), re.findall(r"```sculta\n(.*?)```", recipe, re.S), strict=True):
            for command in ([cli, "lint", "-"], [cli, "eval", "-", "-o", name + ".stl"]):
                result = subprocess.run(command, input=code, text=True, cwd=self.folder, capture_output=True, timeout=30)
                self.assertEqual(result.returncode, 0, result.stderr)
            self.assertIn("WT=ok", result.stdout)
            status, report = self.script("stl", name + ".stl", "--strict", "--bed=220x220x250")
            self.assertEqual(status, 0, report)

    def test_from_the_example_to_the_slicer(self):
        """The tray and its lid pass the check, become one .3mf file that Hardwire would hand to a slicer, and are drawn from all sides and cut open."""
        import render
        import stl
        code, said = self.script("stl", "base.stl", "lid.stl", "--bed=35x45x18", "--strict")              # there is room for them after a quarter turn
        self.assertEqual((code, said.count("\nClosed. "), len(said.splitlines())), (0, 2, 6), said)
        base, lid = [stl.parts(self.folder / name)[0][1] for name in ("base.stl", "lid.stl")]
        self.save("\u84cb & 2.stl", [[(x, y, z + 7) for x, y, z in f] for f in lid])                         # it comes down to the bed, and keeps its name
        pack = lambda: (*self.script("pack3mf", "base.stl", "\u84cb & 2.stl", "--out=case.3mf", "--bed=120x60"), (self.folder / "case.3mf").read_bytes())
        code, said, packed = pack()
        self.assertEqual((code, pack()[2]), (0, packed), said)                                              # the same parts give the same file
        self.assertIsNone(bench.check(packed))
        self.assertEqual([(name, *stl.box(faces), list(stl.report(faces))[1][:7]) for name, faces in stl.parts(self.folder / "case.3mf")],
                         [("base", [11.2, 12.6, 0], [44.8, 34.8, 18], "Closed."), ("\u84cb & 2", [64, 12.6, 0], [44.8, 34.8, 6], "Closed.")])       # in the middle of the bed, 8 mm apart

        self.save("both.stl", base + [[(x + 50, y, z) for x, y, z in f] for f in lid])                      # beside each other in one body, as Hardwire's own .stl file has them
        for name in ("case.3mf", "both.stl"):
            with self.subTest(name):
                code, said = self.script("render", name, "--out=case.png")
                self.assertEqual(code, 0, said)
                rows, wide, high = self.pixels("case.png"), render.WIDE, render.HIGH
                self.assertEqual((len(rows[0]), len(rows)), (5 * wide, 2 * (render.TITLE + 2 * high)))
                views = [collections.Counter(b"".join(row[x:x + wide] for row in rows[top + render.TITLE + y:][:high])) for top in (0, len(rows) // 2) for y in (0, high) for x in range(0, 5 * wide, wide)]
                self.assertEqual([view[render.ORANGE] > 0 for view in views], [view.startswith("CUT") for view in render.VIEWS] * 2)
                self.assertGreater(min(sum(n for colour, n in view.items() if colour == render.ORANGE or colour >= render.SHADE) for view in views), 1000)
                self.assertEqual(sum(view[render.RED] for view in views), 0)
                scale = (wide - render.LEFT - render.RIGHT) / 44.8                                          # pixels in a mm
                self.assertAlmostEqual(views[9][render.ORANGE] / scale ** 2 / (44.8 * 34.8 - 40 * 30 - 13 * 2.4), 1, delta=0.08)      # the walls of the tray, without the opening for USB

    @unittest.skipUnless(shutil.which("node"), "needs Node.js")
    def test_own_case_around_a_board(self):
        """The example with a board in it. If that lies 2.8 mm further towards you it is in the wall, and the check says so. What the slicer gets is closed either way."""
        ask = agent(self, self.folder)
        for y, found in ((13.3, []), (10.5, [("interference", "enclosure.parts.mcu", "base goes through mcu")])):
            case = {"base": "base.stl", "lid": "lid.stl", "high": 20.4, "parts": {"mcu": [22.4, y, 6, 180]}}
            pictures, answer = ask(plan=plan([{"id": "mcu", "type": "xiao-esp32-s3"}], []), enclosure=case, enclosure_preview=False)
            self.assertEqual((pictures, [(p["check"], p["field"], p["message"].partition(".")[0]) for p in answer["enclosure"]["issues"]]), ([], found))
            self.assertEqual((answer["enclosure"]["size"], answer["enclosure"]["checks"]["closed"]), ([44.8, 34.8, 20.4], "ok"))

    def test_triangles_without_area(self):
        """One that is only a point can lie anywhere, here below the part and beside it. The part keeps its size, and stands on the bed and in the picture as without it. Two that are only a line
        are no body either, so they get no picture."""
        import stl
        base, line = stl.parts(self.folder / "base.stl")[0][1], ((-90, 90, 0), (-80, 90, 0), (-70, 90, 0))
        for name, more in (("stray", [((-90, 90, -40),) * 3]), ("line", [line, line[::-1]])):
            (self.folder / name).mkdir()
            self.save(name + "/base.stl", [*base, *more])
        made = []
        for path in ("base.stl", "stray/base.stl"):
            self.assertIn(", 44.80 x 34.80 x 18.00 mm, from (0.00, 0.00, 0.00)", self.script("stl", path)[1])
            for script, name in (("pack3mf", "one.3mf"), ("render", "one.png")):
                (self.folder / name).unlink(missing_ok=True)
                self.assertEqual(self.script(script, path, "--out=" + name)[0], 0)
                made.append((self.folder / name).read_bytes())
        self.assertEqual(made[:2], made[2:])
        self.script("render", "line/base.stl", "--out=line.png")
        self.assertEqual((self.folder / "line.png").read_bytes(), made[1])

    def test_files_of_others(self):
        """An .stl file as text, as OpenSCAD writes it, and a .3mf file in inches with a part that is put together from others, which are mirrored"""
        import stl
        base = stl.parts(self.folder / "base.stl")[0][1]
        (self.folder / "text.stl").write_text("solid x\n%s\nendsolid" % "\n".join("facet normal 0 0 0\nouter loop\n%s\nendloop\nendfacet" % "\n".join("vertex %r %r %r" % p for p in f) for f in base))
        self.assertEqual(stl.parts(self.folder / "text.stl"), [("text", base)])
        self.script("pack3mf", "base.stl", "--out=case.3mf", "--bed=44.8x34.8")
        text = zipfile.ZipFile(self.folder / "case.3mf").read("3D/3dmodel.model").decode().replace("millimeter", "inch").replace('<item objectid="1"/>', '<item objectid="2" transform="0.5 0 0 0 0.5 0 0 0 0.5 1 1 0"/>')
        self.model("inch.3mf", text.replace("</resources>", '<object id="2" name="pair&#10;Closed."><components><component objectid="1" transform="-1 0 0 0 1 0 0 0 1 90 0 0"/><component objectid="1" transform="-1 0 0 0 1 0 0 0 1 -5 0 0"/></components></object></resources>'))
        (name, faces), = stl.parts(self.folder / "inch.3mf")
        low, size = stl.box(faces)
        self.assertEqual((name, [round(n / 25.4, 3) for n in (*low, *size)], list(stl.report(faces))[1][:7]), ("pair Closed.", [-23.9, 1, 0, 69.9, 17.4, 9], "Closed."))

    def test_what_cant_be_printed(self):
        """Each script ends with an error and writes nothing. A surface that is only open or turned can be looked at, and what is wrong with it is red."""
        import render
        import stl
        base = stl.parts(self.folder / "base.stl")[0][1]
        self.save("open.stl", base[1:])
        self.save("turned.stl", [f[::-1] for f in base])
        (self.folder / "half.stl").write_bytes((self.folder / "base.stl").read_bytes()[:3000])
        (self.folder / "empty.stl").touch()
        self.script("pack3mf", "base.stl", "--out=case.3mf")
        with zipfile.ZipFile(self.folder / "case.3mf", "a") as z:                                          # a slicer has saved its settings in it, so it stays as it is
            text = z.read("3D/3dmodel.model").decode()
            z.writestr("Metadata/project_settings.config", "{}")
        self.model("entities.3mf", text.replace("<model", '<!DOCTYPE model [<!ENTITY a "b">]><model'))
        self.model("cut.3mf", text[:3000])
        self.model("index.3mf", text.replace('v3="', 'v3="9999'))
        with zipfile.ZipFile(self.folder / "packed.3mf", "w", zipfile.ZIP_BZIP2) as z:
            z.writestr("3D/3dmodel.model", text)
        self.save("point.stl", [((5, 5, 5),) * 3])
        self.save("far.stl", [[[n * 1e30 for n in p] for p in f] for f in base])
        # a few lines that ask for millions of triangles, or for the same work again and again: each object is made of four times the one before
        group = lambda id, *parts: '<object id="%d"><components>%s</components></object>' % (id, "".join('<component objectid="%d"/>' % part for part in parts))
        whole = lambda text, *groups: text.replace("</resources>", "".join(groups) + "</resources>").replace('<item objectid="1"/>', '<item objectid="2"/>')
        tower = lambda text, high: whole(text, *(group(n, *[n + 1 if n < high else 1] * 4) for n in range(2, high + 1)))
        self.model("tower.3mf", tower(text, 8))
        self.model("hollow.3mf", tower(re.sub("<triangles>.*</triangles>", "", text, flags=re.S), 40))
        self.model("ring.3mf", whole(text, group(2, 3), group(3, 2)))
        self.model("plates.3mf", text.replace('<item objectid="1"/>', '<item objectid="1"/>' * (stl.PARTS + 1)))
        before = {p.name: p.read_bytes() for p in self.folder.iterdir()}
        for script, args, why in (("stl", ["base.stl", "--bed=35x45x17", "--strict"], "TOO LARGE"), ("stl", ["base.stl", "--bed=44x44", "--strict"], "TOO LARGE"), ("pack3mf", ["base.stl", "lid.stl", "--out=new", "--bed=60x60"], "no room for all"),
                                  ("pack3mf", ["base.stl", "--out=case.3mf"], "Choose another name"),
                                  ("stl", ["base.stl", "--bed=infx220"], "invalid"),
                                  *(("pack3mf", ["base.stl", "lid.stl", "--out=new", odd], "invalid") for odd in ("--gap=nan", "--gap=inf", "--gap=-50", "--gap=1e300", "--bed=infx220", "--bed=nanx220", "--bed=1e300x220", "--bed=0x220")),
                                  *(("stl", [name], why) for name, why in (("tower.3mf", "more than 2000000 triangles"), ("hollow.3mf", "no whole surface"), ("ring.3mf", "made of itself"), ("plates.3mf", "wants 1001 parts"), ("packed.3mf", "no .3mf file is"))),
                                  *((script, [name, more], why) for script, more in (("stl", "--strict"), ("pack3mf", "--out=new"), ("render", "--out=new"))
                                    for name, why in (("open.stl", "NOT CLOSED: 3 edges"), ("turned.stl", "INSIDE OUT"), ("half.stl", "can't be read"), ("empty.stl", "can't be read"), ("entities.3mf", "a document type"), ("cut.3mf", "can't be read"),
                                                      ("index.3mf", "can't be read"), ("none.stl", "No such file"), ("point.stl", "no whole surface"), ("far.stl", "1 km away")) if script != "render" or not why[1].isupper())):
            with self.subTest(args, script=script):
                code, said = self.script(script, *args)
                self.assertEqual((code, why in said, "Traceback" in said), (2 if why == "invalid" else 1, True, False), said[-2000:])
        self.assertEqual({p.name: p.read_bytes() for p in self.folder.iterdir()}, before)
        with zipfile.ZipFile(self.folder / "two.3mf", "w") as z:                                           # its two models count together
            z.writestr("3D/3dmodel.model", whole(text, group(2, 1)).replace('<component objectid', '<component xmlns:p="x" p:path="/3D/other.model" objectid'))
            z.writestr("3D/other.model", text)
        self.assertEqual(stl.parts(self.folder / "two.3mf")[0][1], stl.parts(self.folder / "case.3mf")[0][1])
        with mock.patch.object(stl, "LARGEST", 2 * len(text)), self.assertRaisesRegex(SystemExit, "unpacks to more than"):
            stl.parts(self.folder / "two.3mf")
        for name in ("open.stl", "turned.stl"):
            self.assertEqual((self.script("stl", name)[0], self.script("render", name, "--out=wrong.png")[0]), (0, 0))
            self.assertIn(render.RED, b"".join(self.pixels("wrong.png")), name)


class Verb(unittest.TestCase):
    def setUp(self):
        temporary = tempfile.TemporaryDirectory()
        self.addCleanup(temporary.cleanup)
        self.folder = pathlib.Path(temporary.name) / "project"
        self.folder.mkdir()
        self.file = self.folder / "wiring.json"

    def run_verb(self, **args):
        return wiring.wiring(types.SimpleNamespace(args=args, folder=str(self.folder)))

    def test_builds_a_plan_step_by_step(self):
        self.assertEqual(wiring.read(self.file), (None, []))
        first = plan([PICO, OLED], I2C[:3])
        self.run_verb(title="Clock", add={"parts": first["parts"], "wires": first["wires"]})
        self.assertIn("SCL of oled isn't connected", str(self.run_verb()["problems"]))
        answer = self.run_verb(add={"wires": [{"from": "mcu:5", "to": "oled:SCL"}]})
        self.assertEqual((answer["problems"], answer["parts"]), ([], {"oled": "SSD1306 128x64 white, I2C 0x3C: SCL GP5, SDA GP4"}))
        self.assertEqual(json.loads(self.file.read_text())["parts"], [PICO, OLED])     # defaults stay out of the file
        self.run_verb(remove=["oled"])
        self.assertEqual(json.loads(self.file.read_text())["wires"], [])
        cable = {"from": "sht:QWIIC", "to": "co2:QWIIC"}                                      # it comes and goes as a whole
        self.run_verb(add={"parts": [SHT, CO2], "wires": [cable]})
        self.assertEqual(len(json.loads(self.file.read_text())["wires"]), 4)
        self.run_verb(remove=["sht:QWIIC-co2:QWIIC"])
        self.assertEqual(json.loads(self.file.read_text())["wires"], [])
        self.run_verb(remove=["sht", "co2"])
        for change, left in (({"wall": 3, "ring": True}, {"wall": 3, "ring": True}), ({"wall": None}, {"ring": True}), ({"ring": None}, {}), (None, None), ({}, {})):       # its case. An empty one still says that there is one
            self.run_verb(enclosure=change)
            self.assertEqual(json.loads(self.file.read_text()).get("enclosure"), left)
        self.run_verb(add={"parts": [OLED]}, enclosure={"outside": [{"part": "mcu"}, {"part": "oled"}]})
        self.run_verb(remove=["oled"])                                                 # then it isn't outside either
        self.assertEqual(json.loads(self.file.read_text())["enclosure"], {"outside": [{"part": "mcu"}]})

    def test_agents_that_change_it_at_the_same_time(self):
        with concurrent.futures.ThreadPoolExecutor(16) as pool:
            list(pool.map(lambda i: self.run_verb(add={"parts": [{**LED, "id": "led%d" % i}]}), range(16)))
        self.assertEqual(sorted(p["id"] for p in json.loads(self.file.read_text())["parts"]), sorted("led%d" % i for i in range(16)))

    def test_a_refused_change_leaves_the_file_alone(self):
        self.run_verb(plan=plan([PICO, OLED], I2C))
        before = self.file.read_bytes()
        for args, field in ((dict(add={"wires": [{"from": "mcu:GP99", "to": "oled:SDA"}]}), "add.wires.0.from"), (dict(remove=["tft"]), "remove.0"), (dict(plan={"parts": []}), "schema"), (dict(enclosure={"wall": 0.1}), "enclosure.wall"),
                            (dict(enclosure={"base": "base.stl"}), "enclosure"), (dict(enclosure={"base": "../base.stl", "parts": {"mcu": [0, 0, 3.6]}}), "enclosure.base"), (dict(enclosure={"base": "base.stl", "parts": {"cpu": [0, 0, 3.6]}}), "enclosure.parts.cpu"),
                            (dict(enclosure={"bays": [{"id": "OLED", "w": 30, "d": 40, "h": 6}]}), "enclosure.bays.0.id"), (dict(enclosure={"pockets": [{"id": "magnet", "diameter": 8, "depth": 3, "part": "cpu"}]}), "enclosure.pockets.0.part"),
                            (dict(enclosure={"cutouts": [{"id": "key", "face": "left", "w": 4}]}), "enclosure.cutouts.0.w"), (dict(enclosure={"cutouts": [{"id": "key", "face": "base", "diameter": 4, "z": 4}]}), "enclosure.cutouts.0.z"), (dict(enclosure={"outside": [{"part": "cpu"}]}), "enclosure.outside.0.part")):
            with self.assertRaises(Refused) as caught:
                self.run_verb(**args)
            self.assertIn(field, [p["field"] for p in caught.exception.error["problems"]])
        self.assertEqual(self.file.read_bytes(), before)
        self.assertEqual([p.name for p in self.folder.iterdir()], ["wiring.json"])
        self.file.write_text("{ not json")
        self.assertEqual((wiring.read(self.file)[0], wiring.read(self.file)[1][0]["level"]), (None, "error"))

    def test_local_stl(self):
        path = self.folder / "part.stl"
        part = {**SENSOR, "model": path.name}
        box = {"min": [-4, 3, -7], "max": [38.25, 35, 14], "size": [42.25, 32, 21]}
        for data, row in ((BINARY, part), (ASCII, {**part, "mm": [20, 12]})):
            path.write_bytes(data)
            self.assertEqual(self.run_verb(plan=plan([row], []))["model_mm"], {"far": box})
            self.assertEqual(self.run_verb()["model_mm"], {"far": box})
            self.assertEqual(json.loads(self.file.read_text())["parts"], [row])  # never save a measurement as a setting
        before = self.file.read_bytes()
        bad = {"missing": None, "short": BINARY[:80], "cut": BINARY[:-1], "none": bytes(84), "empty": b"solid x\nendsolid x",
               "broken": ASCII.replace(b"endfacet", b""), "nan": BINARY[:96] + struct.pack("<f", float("nan")) + BINARY[100:],
               "infinite": ASCII.replace(b"38.25", b"1e999"), "flat": ASCII.replace(b" 5 14", b" 5 -7").replace(b"e1 1", b"e1 -7"),
               "wide": ASCII.replace(b"38.25", b"1000"), "many": bytes(80) + struct.pack("<I", 500001), "large": b""}
        for name, data in bad.items():
            if data is not None:
                file = self.folder / (name + ".stl")
                with file.open("wb") as f:
                    f.write(data)
                    if name in ("many", "large"):
                        f.truncate(84 + 50 * 500001 if name == "many" else (24 << 20) + 1)
        (self.folder.parent / "escape.stl").write_bytes(BINARY)
        with contextlib.suppress(OSError):
            (self.folder / "link.stl").symlink_to("../escape.stl")
        for name in [*bad, "../escape", "link"]:
            with self.subTest(name):
                with self.assertRaises(Refused) as caught:
                    self.run_verb(add={"parts": [{**part, "model": name + ".stl"}]})
                self.assertEqual(caught.exception.error["problems"][0]["field"], "add.parts.0.model")
        self.assertEqual(self.file.read_bytes(), before)
        path.write_bytes(b"")
        self.assertIsNone(wiring.read(self.file)[0])

    @unittest.skipUnless(shutil.which("node"), "needs Node.js")
    def test_an_agent_makes_a_case_without_the_page(self):
        """A handheld whose screen fills its front: a battery and a loudspeaker lie below the board, and the back has a pocket for a magnet, slots for the sound and a thin place that an LED shines through. The agent
        looks at it, mends what the checks find, and saves it for the slicer."""
        tools = ROOT / "hardwire" / "skills" / "print3d-enclosure"
        spec = importlib.util.spec_from_file_location("stl", tools / "stl.py")
        stl = importlib.util.module_from_spec(spec)
        spec.loader.exec_module(stl)
        ask, file = agent(self, self.folder, filament="PETG", bed_mm=[256, 256, 256]), self.folder.resolve() / "prints" / "remote.3mf"
        battery, speaker = {"id": "battery", "w": 34, "d": 54, "h": 10}, {"id": "speaker", "w": 20, "d": 30, "h": 5, "vent": True}
        case = {"screw_length": 25, "bays": [battery, {**speaker, "at": [0, 0]}], "pockets": [{"id": "magnet", "diameter": 8, "depth": 3}],
                "cutouts": [{"id": "boot", "face": "right", "part": "mcu", "at": [54.5, 30], "w": 5, "h": 4}, {"id": "glow", "face": "base", "at": [-22, 42], "diameter": 5, "floor": 0.4}]}
        (picture,), answer = ask(plan=plan([{"id": "mcu", "type": "hosyond-es3c35p"}], []), enclosure=case, enclosure_preview=True)
        drawn, about = base64.b64decode(picture["data"]), answer["enclosure"]
        self.assertEqual((picture["mimeType"], drawn[:8], struct.unpack(">2I", drawn[16:24])), ("image/png", b"\x89PNG\r\n\x1a\n", (1920, 1404)))      # ten views of each half
        self.assertEqual([(p["check"], p["field"], p["level"], p.get("accepted")) for p in about["issues"]],
                         [("interference", "enclosure.bays.0", "error", None), ("screws", "enclosure.screw_length", "error", [18, 20, 22])], about)        # in 23.2 mm of hole
        self.assertEqual(about["checks"], {"interference": "error", "height": "ok", "plugs": "ok", "screws": "error", "bed": "ok", "closed": "ok", "overhang": "ok"})
        self.assertFalse(file.parent.exists())

        pictures, answer = ask(enclosure={"screw_length": 18, "bays": [battery, speaker]}, enclosure_export="prints/remote.3mf")
        about = answer["enclosure"]
        self.assertEqual((pictures, about["file"], about["issues"], set(about["checks"].values()), about["filament"], about["screws"]["length"]), ([], str(file), [], {"ok"}, "PETG", 18))
        said = subprocess.run([sys.executable, "-B", tools / "stl.py", file, "--strict", "--bed=256x256x256"], capture_output=True, text=True)
        self.assertEqual((said.returncode, said.stdout.count("\nClosed. ")), (0, 2), said)
        base = dict(stl.parts(file))["base"]
        (x, y, _), (w, d, _) = stl.box(base)
        where = {id: (x + w / 2 + right, y + d / 2 - near, up) for id, (right, near, up) in about["places"].items()}        # in the file y points away from you
        self.assertEqual({id: crossings(base, 2, *where[id][:2]) for id in ("battery", "magnet", "glow", "speaker")}, {"battery": [0, 2], "magnet": [0, 0.8], "glow": [0, 0.4], "speaker": []})       # plastic from there to there
        self.assertEqual(about["size"], [75.3, 109.8, 24])                                           # as wide and long as without them, and the battery isn't below the USB socket, so it is no thicker than it has to be
        self.assertEqual((about["mounting"], "glow" in about["mounting_reason"]), ("corners", True))   # that thin place is where a screw through the board would be, so this case stays as it was
        self.assertEqual([len(crossings(base, 0, where["boot"][1] + by, where["boot"][2] + 0.5)) for by in (0, 6)], [2, 4])     # both sides of the left wall, and of the right one only beside the key

        before = file.read_bytes()
        ask(enclosure_export="prints/remote.3mf")                                                    # it replaces what was saved from here
        self.assertEqual(file.read_bytes(), before)
        outside = self.folder.parent / "outside"
        outside.mkdir()
        (self.folder / "mine.stl").write_bytes(BINARY)
        with contextlib.suppress(OSError):                  # Windows may not allow it
            (self.folder / "link").symlink_to(outside, target_is_directory=True)
        for name in ("mine.stl", "../case.3mf", "prints/../../case.3mf", str(outside / "case.3mf"), "C:case.3mf", "case.gcode", *(["link/case.3mf"] if (self.folder / "link").is_symlink() else [])):
            with self.subTest(name), self.assertRaises(Refused):
                ask(enclosure_export=name)
        self.assertEqual(((self.folder / "mine.stl").read_bytes(), [*outside.iterdir()], [p.name for p in self.folder.parent.glob("*.3mf")]), (BINARY, [], []))

    @unittest.skipUnless(shutil.which("node"), "needs Node.js")
    def test_screws_through_the_holes_of_a_board(self):
        """A handheld that is hardly larger than its board: the four screws go through the holes of that and hold it, in inserts as wide as the user's. Its whole picture can be seen, its microphone hears, and a USB plug goes all the way in.
        Where the screws can't go there, the case has a post in each corner and says why, and whoever insists on them hears what to change."""
        tools = ROOT / "hardwire" / "skills" / "print3d-enclosure"
        spec = importlib.util.spec_from_file_location("stl", tools / "stl.py")
        stl = importlib.util.module_from_spec(spec)
        spec.loader.exec_module(stl)
        ask = agent(self, self.folder, filament="PETG")
        look = lambda kind, **case: ask(plan={**plan([{"id": "mcu", "type": kind}], []), "enclosure": case}, enclosure_export="case.3mf")[1]["enclosure"]
        remote = "hosyond-es3c35p"
        bays = [{"id": "battery", "w": 34, "d": 54, "h": 10}, {"id": "speaker", "w": 20, "d": 30, "h": 11.5, "vent": True}]
        about = look(remote, bays=bays, pockets=[{"id": "magnet", "diameter": 14.1, "depth": 3}], inserts=4)
        self.assertEqual((about["size"], about["mounting"], about["issues"], about["screws"]), ([60.3, 109.8, 24.5], "board-holes", [], {"count": 4, "thread": "M3", "head": "countersunk", "length": 22, "insert": 5, "insert_width": 4, "sunk": 0}))
        self.assertEqual({check: state for check, state in about["checks"].items() if state != "ok"}, {"bed": "unknown"})
        halves, (right, near, up), (wide, deep) = dict(stl.parts(about["file"])), about["places"]["mcu"], wiring.TYPES[remote]["mm"]
        for half, way, by, hole, post in (("base", 1, 2.5, [], [0.7, up]), ("lid", -1, 1.95, [0, 0.8], [0, 7.3])):      # plastic from there to there: in the middle of a screw, and so far beside that. The board lies between the two posts
            (left, low, _), (w, d, _) = stl.box(halves[half])
            at = lambda x, y: (left + w / 2 + way * (right + x - wide / 2), low + d / 2 - near - (y - deep / 2))        # a place on the board. In the file y points away from you, and the lid lies on its face
            for x, y, _ in wiring.TYPES[remote]["holes"]:   # where the maker has drilled them
                self.assertEqual([crossings(halves[half], 2, *at(x + beside, y)) for beside in (0, by)], [hole, post], (half, x, y))
            if half == "base":      # beside the USB socket nothing stops the plug, so on the way through the case there is only the far wall
                self.assertEqual(crossings(halves[half], 1, at(wide / 2 + 5.6, 0)[0], up - 2), [round(low + d - 2.4, 2), round(low + d, 2)])
            else:
                self.assertEqual(crossings(halves[half], 2, *at(44.7, 3.9)), [])       # the hole of its microphone
                self.assertEqual([crossings(halves[half], 2, *at(wide / 2, y)) for y in (11.4, 84.8)], [[], []])     # the first and the last row of its picture, where the maker's drawing has them

        about = look(remote, bays=bays, inserts=4, screw_head="cap", screw_length=16)                 # it counts from below the head, which lies so deep that enough of the thread is in the insert
        self.assertEqual((about["size"], about["issues"], about["screws"]["head"], about["screws"]["sunk"], about["checks"]["overhang"]), ([60.3, 109.8, 24.5], [], "cap", 1, "ok"))
        base, (right, near, up) = dict(stl.parts(about["file"]))["base"], about["places"]["mcu"]
        (left, low, _), (w, d, _) = stl.box(base)
        for x, y, _ in wiring.TYPES[remote]["holes"]:
            x, y = left + w / 2 + right + x - wide / 2, low + d / 2 - near - y + deep / 2
            self.assertEqual([crossings(base, 2, x + a, y + b) for a, b in ((0, 0), (2.5, 0), (0, 2.5))], [[], [4.2, up], [4.5, up]])        # the head lies flat on both sides of a slot, which closes one step higher
        issues = look(remote, mounting="board-holes", screw_head="cap", screw_length=14)["issues"]    # a countersunk one of that length fits, because its head is a part of it
        self.assertEqual([(p["check"], p["field"], p["accepted"]) for p in issues], [("screws", "enclosure.screw_length", [10, 12])])

        issues = look(remote, mounting="board-holes", screw_length=16)["issues"]                     # they would come out at the front
        self.assertEqual([(p["check"], p["field"], p["accepted"]) for p in issues], [("screws", "enclosure.screw_length", [14])])
        about = look(remote, mounting="corners")
        self.assertEqual((about["size"][0], about["mounting"], about.get("mounting_reason"), about["issues"]), (75.3, "corners", None, []))
        self.assertEqual(look(remote, wall=1.6)["size"][0], 59.2)                                    # walls of 1.85: thinner ones have no room for the rim
        for kind, why, field, accepted, insisted in (("pico", "M3 doesn\u2019t go through the holes of mcu: they are 2.1 mm wide, and it needs 3.1", "enclosure.screws", ["M2"], "board-holes"),
                                                     ("cyd", "The parts on mcu and the screw at the far left are in each other\u2019s way", "enclosure.mounting", None, "board-holes"),
                                                     ("uno", "mcu doesn\u2019t have four screw holes that form a rectangle at its corners", "enclosure.mounting", ["auto", "corners"], "corners")):
            with self.subTest(kind):
                about = look(kind)
                self.assertEqual((about["mounting"], about["issues"], why in about["mounting_reason"]), ("corners", [], True), about)
                about = look(kind, mounting="board-holes")
                first = about["issues"][0]
                self.assertEqual((about["mounting"], first["check"], first["level"], first["field"], first.get("accepted"), why in first["message"]), (insisted, "screws", "error", field, accepted, True), about)

    @unittest.skipUnless(shutil.which("node"), "needs Node.js")
    def test_a_display_is_level_with_the_front(self):
        """With flush all of its glass goes through the lid, which ends 0.2 mm above that. The inserts are so short that 0.8 mm of plastic stay in front of them. If its maker isn't sure how high it is, the agent hears that it has to be
        measured. The opening has the shape of the glass. If a plug is in the way, or no board has a display, the case is the usual one, and the agent hears why. Without flush the lid goes around the glass where the base ends below it."""
        spec = importlib.util.spec_from_file_location("stl", ROOT / "hardwire" / "skills" / "print3d-enclosure" / "stl.py")
        stl = importlib.util.module_from_spec(spec)
        spec.loader.exec_module(stl)
        ask, remote = agent(self, self.folder, filament="PETG"), "hosyond-es3c35p"
        look = lambda kind, **case: ask(plan={**plan([{"id": "mcu", "type": kind}], []), "enclosure": case}, enclosure_export="case.3mf")[1]["enclosure"]
        for glass, given, words in ((3.7, 3.7, []), (4.2, 4.2, []), (3.7, True, ["3.7 and 4.2 mm"])):
            with self.subTest(given):
                about = look(remote, flush=given, inserts=4)
                (right, near, up), (wide, deep), lid = about["places"]["mcu"], wiring.TYPES[remote]["mm"], dict(stl.parts(about["file"]))["lid"]
                self.assertEqual((about["mounting"], about["screws"]["insert"], round(about["size"][2] - up, 2)), ("board-holes", 3, round(1.6 + glass + 0.2, 2)))
                self.assertEqual([(p["level"], p["field"], word in p["message"]) for p, word in zip(about["issues"], words, strict=True)], [("warning", "enclosure.flush", True)] * len(words))
                (left, low, _), (w, d, _) = stl.box(lid)
                through = lambda x, y: crossings(lid, 2, left + w / 2 - (right + x - wide / 2), low + d / 2 - near - (y - deep / 2))        # a place on the board. The lid lies on its face
                self.assertEqual([through(x, y) for x in (-0.2, 27, 54.7) for y in (9.05, 50, 92.45)], [[]] * 9)     # its glass is 54.5 x 83, and in the maker's drawing it begins 9.25 from the far end
                self.assertEqual([through(27, y) for y in (8.7, 92.8)], [[0, 2]] * 2)
                self.assertEqual([through(x, y) for x, y, _ in wiring.TYPES[remote]["holes"]], [[0, 0.8]] * 4)
        kind = "waveshare-s3-lcd-1-85"                                # round, but wider towards its USB socket. How far its glass reaches from the middle in some directions is from the maker's 3D model
        about = look(kind, flush=True)
        (right, near, _), (wide, deep), lid = about["places"]["mcu"], wiring.TYPES[kind]["mm"], dict(stl.parts(about["file"]))["lid"]
        (left, low, _), (w, d, _) = stl.box(lid)
        for angle, reach in ((-90, 23.98), (0, 24.04), (48, 24.81), (66, 25.83), (90, 26.5)):
            x, y = math.cos(math.radians(angle)), math.sin(math.radians(angle))
            through = [crossings(lid, 2, left + w / 2 - (right + 24.04 + r * x - wide / 2), low + d / 2 - near - (23.98 + r * y - deep / 2)) for r in (reach + 0.1, reach + 0.8)]
            self.assertEqual([line[:1] for line in through], [[], [0]], angle)
        # without flush: [how wide the glass is, how far from the far side of the board] where the lid holds it, a round one in its middle and the other beside a corner
        for kind, across, row, deep in (("waveshare-s3-amoled-1-43", 46, 23, 46), (kind, 48.08, 23.98, deep), ("waveshare-s3-amoled-2-41", 61.56, 2, 44.72)):
            about = look(kind)
            (right, near, _), lid = about["places"]["mcu"], dict(stl.parts(about["file"]))["lid"]
            if "turned" in about:                                     # its USB socket is at a long side, so it lies turned in the file
                right, near = -near, right
            (left, low, _), (w, d, _) = stl.box(lid)
            beside = [x - left - w / 2 + right for x in crossings(lid, 0, low + d / 2 - near - (row - deep / 2), 3.5)]
            self.assertTrue(all(0.2 < min(side * x for x in beside if side * x > 0) - across / 2 < 0.7 for side in (-1, 1)), (kind, beside))
        # from the back of the circuit board to the front of the glass, in the maker's 3D models, drawings and photos. A lid that reaches into a display can't be closed. So where they have two heights, it is made
        # for the higher one, and with flush the agent hears about both, as above the front of the circuit board and to 0.1 mm
        for kind, deep, *both in (("c6-lcd-1-47", 5.1), ("p4-touch-lcd-4-3", 7.65, "6 and 5.5 mm"), ("p4-touch-lcd-7b", 8.8), ("s3-amoled-1-43", 6.2), ("s3-amoled-1-75", 7.65, "6.5 and 5.7 mm"), ("s3-amoled-2-41", 6), ("s3-lcd-1-85", 4.5)):
            with self.subTest(kind):
                usual, flush = (look("waveshare-" + kind, flush=given) for given in (False, True))
                behind, level = (about["size"][2] - about["places"]["mcu"][2] for about in (usual, flush))
                self.assertAlmostEqual(level, deep + 0.2, delta=0.06)
                self.assertGreater(behind, deep + 2.9)                                                # 2 mm of lid, and 1 mm of air
                self.assertEqual([found for p in flush["issues"] for found in re.findall("two heights .*?: (.*? mm)", p["message"])], both)
        # one glass is larger than its board, and below the picture it has a circle that is a touch key. The opening leaves that free, too, and the lid lies over the rest. Sizes are from LilyGO's 3D model
        kind = "lilygo-t-display-s3"
        about = ask(plan=plan([{"id": "mcu", "type": kind, "size": "touch"}], []), enclosure_export="case.3mf")[1]["enclosure"]
        (right, near, up), (wide, deep), lid = about["places"]["mcu"], wiring.TYPES[kind]["mm"], dict(stl.parts(about["file"]))["lid"]
        (left, low, _), (w, d, _) = stl.box(lid)
        over = lambda x, y: crossings(lid, 2, left + w / 2 - (right + x - wide / 2), low + d / 2 - near - (y - deep / 2))            # what of the lid lies over a place on the board
        self.assertEqual((about["issues"], [over(12.75, y) for y in (6, 48, 52.5, 55)]), ([], [[]] * 4))
        self.assertTrue(all(over(x, y) for x, y in ((-3, 29), (28.5, 29), (12.75, 2), (12.75, 57.5))))
        self.assertGreater(about["size"][2] - up, 1.2 + 6.58 + 2.9)
        for kind, why in (("lilygo-t-display-s3", "USB-C socket"), ("pico", "no board with one")):
            with self.subTest(kind):
                usual, about = look(kind), look(kind, flush=True)
                self.assertEqual((about["size"], [(p["level"], p["field"], why in p["message"]) for p in about["issues"]]), (usual["size"], [("error", "enclosure.flush", True)]))

    @unittest.skipUnless(shutil.which("node"), "needs Node.js")
    def test_a_board_on_battery_can_be_switched_on(self):
        """Some boards run from a battery only after a press on a button at their edge. Then the case has an opening from there to the outside, and the agent hears if something lies in the way. On the 1.75 that
        button is across from the USB socket, where the other parts usually lie"""
        spec = importlib.util.spec_from_file_location("stl", ROOT / "hardwire" / "skills" / "print3d-enclosure" / "stl.py")
        stl = importlib.util.module_from_spec(spec)
        spec.loader.exec_module(stl)
        ask, cell = agent(self, self.folder, filament="PETG"), {**CELL, "mm": [30, 40, 5]}
        aside, across = ({"id": "mcu", "type": "waveshare-s3-" + kind} for kind in ("lcd-1-85", "amoled-1-75"))         # where the button is, seen from the USB socket
        beside = {"id": "radio", "w": 6, "d": 20, "h": 9, "part": "mcu", "at": [52, 14]}
        sensor = ["mcu:3V3 air:VCC", "mcu:GND air:GND", "mcu:GPIO17 air:SDA", "mcu:GPIO18 air:SCL"]
        for parts, wires, case, closed, hears in (([aside, cell], IN_SOCKET, {}, False, False), ([aside], [], {}, True, False), ([aside, cell], IN_SOCKET, {"bays": [beside]}, False, True), ([across, cell, AIR], IN_SOCKET + sensor, {}, False, False)):
            with self.subTest(parts=parts, case=case):
                about = ask(plan={**plan(parts, wires), "enclosure": case}, enclosure_export="case.3mf")[1]["enclosure"]
                (right, near, up), base = about["places"]["mcu"], dict(stl.parts(about["file"]))["base"]
                (left, low, _), (w, d, _) = stl.box(base)
                (x, y, _, z, _), (wide, deep) = wiring.TYPES[parts[0]["type"]]["buttons"]["PWR"], wiring.TYPES[parts[0]["type"]]["mm"]
                # what one presses, and the way that it looks: to the right as one sees the case, which can lie turned in its file
                (u, v), (i, j) = (((a, b), (-b, a), (-a, -b), (b, -a))[about.get("turned", 0) // 90] for a, b in ((right + x - wide / 2, near + y - deep / 2), (1, 0)))
                face, axis = (left + w / 2 + u, low + d / 2 - v), 0 if i else 1
                wall = [at for at in crossings(base, axis, face[1 - axis], up + z - 1.5) if (at - face[axis]) * (i or -j) > 0]
                self.assertEqual(bool(wall), closed)
                self.assertEqual(["PWR of mcu" in p["message"] and p["level"] for p in about["issues"] if p["check"] == "plugs"], ["warning"] * hears)

    @unittest.skipUnless(shutil.which("node"), "needs Node.js")
    def test_a_finger_reaches_the_sd_card(self):
        """With sd a notch goes through wall and floor, up to the slot on the back of a board, and the battery below it stays out of the way. To a slot on the front there is a window in the wall. Without sd both are
        closed. If a card goes in far behind the edge of its board, nobody gets there, and the agent hears that."""
        spec = importlib.util.spec_from_file_location("stl", ROOT / "hardwire" / "skills" / "print3d-enclosure" / "stl.py")
        stl = importlib.util.module_from_spec(spec)
        spec.loader.exec_module(stl)
        ask, battery = agent(self, self.folder), {"id": "battery", "w": 34, "d": 52, "h": 6}
        look = lambda kind, **case: ask(plan={**plan([{"id": "mcu", "type": kind}], []), "enclosure": case}, enclosure_export="case.3mf")[1]["enclosure"]
        # way: -1 if the board lies the other way round than on the desk, because its USB socket has to be at the near wall
        for kind, way, wanted, *bays in (("cyd", 1, True, battery), ("cyd", 1, False, battery), ("teensy41", -1, True), ("teensy41", -1, False)):
            with self.subTest(kind, sd=wanted):
                about = look(kind, sd=wanted, bays=bays)
                (right, near, up), base = about["places"]["mcu"], dict(stl.parts(about["file"]))["base"]
                (left, low, _), (w, d, _), (wide, deep), (x, y, side, high) = *stl.box(base), wiring.TYPES[kind]["mm"], wiring.TYPES[kind]["sd"]
                self.assertEqual((side, about["issues"]), ("near", []))
                turn = lambda a, b: ((a, b), (-b, a), (-a, -b), (b, -a))[about.get("turned", 0) // 90]          # from what one sees to how the case lies in its file
                found = []
                for across in (-5.5, 0, 5.5):                         # a card is 11 mm wide
                    u, v = turn(right + way * (x + across - wide / 2), near + way * (y - deep / 2))
                    i, j = turn(0, way)                              # out of the case
                    X, Y = left + w / 2 + u, low + d / 2 - v
                    if high < 0:
                        found += [at for out in (0.5, 5, 9) for at in crossings(base, 2, X + i * out, Y - j * out) if at < up + high]
                    else:
                        found += [at for at in crossings(base, 0 if i else 1, Y if i else X, up + high) if (at - (X if i else Y)) * (i or -j) > 0]
                self.assertEqual(not found, wanted)
        about = look("waveshare-c6-lcd-1-47", sd=True)
        self.assertEqual([(p["level"], p["field"], "has to be opened" in p["message"]) for p in about["issues"]], [("error", "enclosure.sd", True)])

    @unittest.skipUnless(shutil.which("node"), "needs Node.js")
    def test_a_distance_sensor_looks_out_of_its_case(self):
        """It measures what is in front of the case, and not the lid. The two eyes of an HC-SR04 go through that and end level with it, and the laser of a VL53L0X has a hole."""
        spec = importlib.util.spec_from_file_location("stl", ROOT / "hardwire" / "skills" / "print3d-enclosure" / "stl.py")
        stl = importlib.util.module_from_spec(spec)
        spec.loader.exec_module(stl)
        about = agent(self, self.folder)(plan=plan([PICO, {"id": "far", "type": "hcsr04"}, {"id": "near", "type": "vl53l0x"}], []), enclosure_export="case.3mf")[1]["enclosure"]
        self.assertEqual((about["issues"], {check for check, state in about["checks"].items() if state != "ok"}), ([], {"bed"}))
        lid = dict(stl.parts(about["file"]))["lid"]
        (left, low, _), (w, d, _) = stl.box(lid)
        for id, eyes, shut in (("far", ((9.5, 10), (35.5, 10)), (22.5, 10)), ("near", ((10.95, 7.4), (13.95, 7.4)), (19.5, 9))):
            (right, near, up), (wide, deep) = about["places"][id], wiring.TYPES[{"far": "hcsr04", "near": "vl53l0x"}[id]]["mm"]
            through = lambda x, y: crossings(lid, 2, left + w / 2 - (right + x - wide / 2), low + d / 2 - near - (y - deep / 2))        # a place on the sensor. The lid lies on its face
            self.assertEqual([through(*eye) for eye in eyes] + [through(*shut)], [[], [], [0, 2]], id)
            self.assertEqual(id == "far", abs(up + 1.6 + 12 - about["size"][2]) < 0.5)               # its eyes are 12 mm high, on a board of 1.6

    @unittest.skipUnless(shutil.which("node"), "needs Node.js")
    def test_a_board_stands_on_its_screws(self):
        """Where small parts cover the back of a board, a post could stand on one of them. So in its case it stands on its threaded spacers, or as the Heltec on the heads of the four screws that hold its display. Three
        are enough, as on the round one, if the middle of the board lies between them. The far corners of the Heltec are cut off, and the fence at the far end is where the board has an edge. A small battery below
        it stays off its antenna."""
        spec = importlib.util.spec_from_file_location("stl", ROOT / "hardwire" / "skills" / "print3d-enclosure" / "stl.py")
        stl = importlib.util.module_from_spec(spec)
        spec.loader.exec_module(stl)
        ask, board = agent(self, self.folder), {"id": "mcu", "type": "heltec-lora32-v3"}
        behind = {"bays": [{"id": "battery", "w": 34, "d": 52, "h": 6, "at": [0, -35]}]}
        top = lambda x, y: crossings(base, 2, left + w / 2 + right + x - wide / 2, low + d / 2 - near - (y - deep / 2))[-1]        # how high the base is below a place on the board, or beside it
        for kind, case, spots, high, bare in (("waveshare-c6-lcd-1-47", {}, [(3.52, 1.97), (16.8, 1.97), (2, 33.97), (18.32, 33.97)], 2.5, [(4.1, 21.1)]),
                                              ("waveshare-s3-lcd-1-85", {}, [(39.77, 9.88), (39.77, 38.88), (2.77, 23.98)], 4, [(12.2, 38.1)]),
                                              (board["type"], behind, [(x, y) for x in (5.7, 19.7) for y in (5.71, 34.91)], 1.3, [(1.6, 1.6)])):
            about = ask(plan={**plan([{**board, "type": kind}], []), "enclosure": case}, enclosure_export="case.3mf")[1]["enclosure"]
            (right, near, up), (wide, deep), base = about["places"]["mcu"], wiring.TYPES[kind]["mm"], dict(stl.parts(about["file"]))["base"]
            (left, low, _), (w, d, _) = stl.box(base)
            self.assertEqual(({top(x, y) for x, y in spots}, {top(x, y) for x, y in bare}), ({round(up - high, 2)}, {2}), kind)        # only the floor is below a resistor, and where there is no board
        self.assertEqual(top(12.7, 46.91), round(up - 3.6, 2))                                             # the end with the USB socket stands on that for the battery, which is 3.4 mm high
        self.assertEqual([top(x, -1.1) > up for x in (1.6, 10, 15.4, 23.8)], [False, True, True, False])       # a fence right behind the edge
        about = ask(plan=plan([board, {**CELL, "mm": [20, 30, 4]}], IN_SOCKET), enclosure_preview=True)[1]["enclosure"]
        self.assertEqual((about["size"][1] < 62, [p for p in about["issues"] if "antenna" in p["message"]]), (True, []))
        beyond = lambda *more: (lambda about: about["size"][1] / 2 - about["places"]["mcu"][1])(ask(plan=plan([{**board, "type": "heltec-lora32-v4"}, *more], IN_SOCKET if more else []), enclosure_preview=True)[1]["enclosure"])
        self.assertAlmostEqual(beyond({**CELL, "mm": [20, 30, 4]}) - beyond(), 0.5, 1)                     # the plug of this one points at the wall with the USB socket, and its wires turn there

    @unittest.skipUnless(shutil.which("node"), "needs Node.js")
    def test_a_battery_lies_below_its_board(self):
        """Nobody sees it below a screen. So it may also lie crosswise and stick out, if the case gets smaller that way than with the battery behind the board. Posts still carry the board then. Where nothing but the
        battery would be below a board, it stays behind that. So it does behind one without a screen if the case would take more room, two posts would have to carry the board, or a magnet would lose its place."""
        ask, magnet = agent(self, self.folder), {"pockets": [{"id": "magnet", "diameter": 8, "depth": 3}]}
        for kind, mm, is_below, most, *more in (("heltec-lora32-v4", [34, 52, 6], True, [60, 60, 23]), ("lilygo-t-display-s3", [34, 52, 6], True, [60, 70, 21]), ("heltec-lora32-v4", [20, 30, 4], True, [47, 60, 19]),
                                                ("waveshare-p4-touch-lcd-4-3", [34, 52, 6], True, [121, 88, 22]), ("waveshare-c6-lcd-1-47", [34, 52, 6], False, [44, 114, 16]),
                                                ("feather-esp32-s3", [34, 52, 6], True, [60, 59, 21]), ("feather-esp32-s3", [34, 52, 6], False, [49, 129, 15], magnet), ("pico", [30, 35, 5], True, [42, 60, 20]),
                                                ("pico", [34, 50, 10], False, [42, 120, 15]), ("nano-esp32", [30, 35, 5], False, [39, 104, 15])):
            with self.subTest(kind, mm=mm, more=more):
                battery = dict(zip(("id", "w", "d", "h"), ("battery", *mm)))
                about = ask(plan={**plan([{"id": "mcu", "type": kind}], []), "enclosure": {"bays": [battery], **(more[0] if more else {})}}, enclosure_export="case.3mf")[1]["enclosure"]
                (x, y, up), (u, v, _) = about["places"]["mcu"], about["places"]["battery"]
                self.assertEqual((abs(x - u) < 20 and abs(y - v) < 20 and up >= 2 + mm[2] + 2, about["issues"]), (is_below, []))      # 2 mm for the floor, and 2 for wires between the battery and the board
                self.assertTrue(all(size <= high for size, high in zip(about["size"], most)), about["size"])

    @unittest.skipUnless(shutil.which("node"), "needs Node.js")
    def test_a_cable_gets_to_its_plug(self):
        """A loudspeaker with 50 mm of cable lay at the far end of a real case, 58 mm from its socket. Beside that it was fine. A battery counts from its middle as well, and to the farther one of its two contacts."""
        ask, board = agent(self, self.folder), {"id": "mcu", "type": "hosyond-es3c35p"}
        speaker = lambda y, part="mcu": {"bays": [{"id": "speaker", "part": "mcu", "at": [27.25, y], "w": 40, "d": 28, "h": 12.5, "vent": True, "cable": {"mm": 50, "part": part, "at": [51.9, 74.4]}}]}
        cell = lambda long: {**CELL, "mm": [34, 52, 6], "cable_mm": long}
        for parts, wires, case, field, words in (([board], [], speaker(21.75), "enclosure.bays.0.cable", "to its plug on mcu it is 58.1 mm"), ([board], [], speaker(79.6), "", ""),
                                                 ([{**MKR, "type": "feather-esp32-s3"}, cell(20)], IN_SOCKET, {}, "parts.1.cable_mm", "to BAT- of mcu it is"), ([{**MKR, "type": "feather-esp32-s3"}, cell(30)], IN_SOCKET, {}, "", "")):
            with self.subTest(field, case=case):
                about = ask(plan={**plan(parts, wires), "enclosure": case}, enclosure_export="case.3mf")[1]["enclosure"]
                self.assertEqual(([(it["field"], it["level"]) for it in about["issues"]], about["checks"]["plugs"]), ([(field, "warning")] if field else [], "warning" if field else "ok"))
                self.assertIn(words, str(about["issues"]))
        self.assertEqual(wiring.complete({**plan([board], []), "enclosure": speaker(79.6, "mpu")})[1][0]["accepted"], ["mcu"])

    @unittest.skipUnless(shutil.which("node"), "needs Node.js")
    def test_the_opening_for_a_plug_is_as_high_as_its_socket(self):
        """A case holds the board from below, and its USB socket lies on top of it. So the opening also depends on how thick the board is. Both are from the makers' 3D models, with the middle of the socket above
        the underside of the board. And it is so deep that the plug gets all the way in, also when that pushes the board back."""
        spec = importlib.util.spec_from_file_location("stl", ROOT / "hardwire" / "skills" / "print3d-enclosure" / "stl.py")
        stl = importlib.util.module_from_spec(spec)
        spec.loader.exec_module(stl)
        ask = agent(self, self.folder)
        for kind, middle, half in (("pico", 1 + 1.26, 4.5), ("xiao-esp32-s3", 1.25 + 1.61, 3.6), ("lilygo-t-display-s3", 1.2 + 1.58, 3.6), ("heltec-lora32-v3", 1.12 + 1.65, 3.6), ("feather-esp32-s3", 1.57 + 1.62, 3.6)):
            with self.subTest(kind):
                about = ask(plan=plan([{"id": "mcu", "type": kind}], []), enclosure_export="case.3mf")[1]["enclosure"]
                (right, _, up), base = about["places"]["mcu"], dict(stl.parts(about["file"]))["base"]
                (left, low, _), (w, _, _) = stl.box(base)
                edge = crossings(base, 2, left + w / 2 + right, low + 1)[-1]                          # of the opening, in the middle of the near wall. The plug with its sleeve gets in there
                self.assertAlmostEqual(edge + half - up, middle, delta=0.2)
        for kind in ("xiao-esp32-s3", "nano-esp32", "waveshare-s3-zero"):
            with self.subTest(kind, pushed="back"):
                about = ask(plan=plan([{"id": "mcu", "type": kind}], []), enclosure_export="case.3mf")[1]["enclosure"]
                (right, near, up), base, (wide, deep) = about["places"]["mcu"], dict(stl.parts(about["file"]))["base"], wiring.TYPES[kind]["mm"]
                (left, low, _), (w, d, _) = stl.box(base)
                middle, far, out = left + w / 2 + right, low + d / 2 - near + deep / 2, abs(wiring.TYPES[kind]["usb_at"][0][2] - deep / 2) - deep / 2     # out: how far the socket sticks out of the board
                play = next(at for at in crossings(base, 1, middle - wide / 2 + 2, up + 0.5) if at > far) - far
                stop = far - deep - out - crossings(base, 1, middle + 5.6, up + 1)[0]                  # how far before the socket the wall holds the sleeve back
                self.assertLess(play + stop, 0.45)                                                    # a USB-C plug is that much longer than its socket is deep
        # This one has sockets at both ends, so it lies turned by 180 degrees, and two of them end 0.3 mm deep in the far wall. From there on a sleeve has to fit through that, which is wider than the socket
        about = ask(plan=plan([{"id": "mcu", "type": "ch32v203-evt"}], []), enclosure_export="case.3mf")[1]["enclosure"]
        (right, near, up), base, (wide, deep) = about["places"]["mcu"], dict(stl.parts(about["file"]))["base"], wiring.TYPES["ch32v203-evt"]["mm"]
        (left, low, _), (w, d, _) = stl.box(base)
        for (kind, x, y, side), half in zip(wiring.TYPES["ch32v203-evt"]["usb_at"][1:], (8, 6.2), strict=True):
            with self.subTest(kind):
                mouth = low + d / 2 - near + y - deep / 2
                beside = [crossings(base, 1, left + w / 2 + right - (x - wide / 2) + way * half, up + 3) for way in (-1, 1)]
                self.assertEqual((side, [[at for at in line if at > mouth] for line in beside]), ("near", [[], []]))
        # The USB plug of this one is part of it. So the board goes into the wall up to the last 1.2 mm, which hold it, and only the plug through that. A socket needs 6.4 mm of it, also when it pushes the board back
        for wall in ({}, {"wall": 4}):
            with self.subTest("digispark", **wall):
                about = ask(plan={**plan([{"id": "mcu", "type": "digispark"}], []), "enclosure": wall}, enclosure_export="case.3mf")[1]["enclosure"]
                (right, near, up), base, deep, tip = about["places"]["mcu"], dict(stl.parts(about["file"]))["base"], wiring.TYPES["digispark"]["mm"][1], -wiring.TYPES["digispark"]["usb_at"][0][2]
                (left, low, _), (w, d, _) = stl.box(base)
                edge = low + d / 2 - near - deep / 2                                                # of the board, towards the near wall
                before = [[at for at in crossings(base, 1, left + w / 2 + right + aside, up + 0.3) if at < edge + 2] for aside in (-9.4, -6.6, -6, 0, 6, 6.6, 9.4)]
                self.assertEqual(([[round(at - low, 1) for at in one] for one in before], about["issues"]), ([[0, 1.2], [0, 1.2], [], [], [], [0, 1.2], [0, 1.2]], []))
                self.assertGreater(low - edge + tip - 0.4, 6.4)
        # One version of this board has two sockets on its back, so close together that their openings become one. The other has a single socket between them, and there the wall stays closed where the first of the two is
        for size, mouths, shut in (("1 USB socket", (33.8,), 26), ("2 USB sockets", (26.9, 36.7), 18)):
            with self.subTest("cyd", size=size):
                about = ask(plan=plan([{"id": "mcu", "type": "cyd", "size": size}], []), enclosure_export="case.3mf")[1]["enclosure"]
                (right, near, up), base = about["places"]["mcu"], dict(stl.parts(about["file"]))["base"]
                (left, low, _), (w, d, _) = stl.box(base)
                wall = lambda y: [at for at in crossings(base, 1, left + w / 2 + right + 25 - y, up - 2.2) if at < low + d / 2 - near - 43.9]        # in front of a place at its right edge, which looks to the near wall
                self.assertEqual(([wall(y + aside) for y in mouths for aside in (-3.4, 0, 3.4)], about["issues"]), ([[]] * 3 * len(mouths), []))         # two cables at once would not fit, but nobody needs both
                self.assertTrue(wall(shut))

    @unittest.skipUnless(shutil.which("node"), "needs Node.js")
    def test_what_hangs_from_a_board_stays_clear_of_a_battery(self):
        """What is on the back of a board is as high as its maker says. That much higher the board lies above a battery below it, and above the floor of its case. The battery also gets a tenth of its own height, or
        half a mm, because it gets thicker with age. A flat part above a loudspeaker costs nothing, because wires go around it. The long pins of ST's boards also point down, and the ends of a power jack are
        sharp."""
        ask = agent(self, self.folder)
        battery = {"id": "battery", "part": "mcu", "w": 34, "d": 54, "h": 10}
        small, speaker = {**battery, "w": 20, "d": 30, "h": 5}, {"id": "speaker", "part": "mcu", "at": [27, 21], "w": 20, "d": 30, "h": 5, "vent": True}
        for kind, what, height, *bays in (("hosyond-es3c35p", "the connector of the display", 2 + 10 + 1 + 1.99, {**battery, "at": [27, 66]}),
                                          ("hosyond-es3c35p", "the socket for a loudspeaker", 2 + 10 + 1 + 4.7, {**battery, "at": [36, 66]}),
                                          ("hosyond-es3c35p", "that with its plug", 2 + 10 + 1 + 8.5, {**battery, "at": [36, 66]}, speaker),
                                          ("hosyond-es3c35p", "wires beside the holder of the SD card", 2 + 12.5 + 2, {**speaker, "h": 12.5}),
                                          ("cyd", "the radio module", 2 + 5 + 0.5 + 3.1, {**small, "at": [19, 25]}), ("lilygo-t-display-s3", "the socket for a battery, above the floor", 2 + 0.6 + 3.5),
                                          ("nucleo-f411re", "pins that go through the board", 2 + 0.6 + 8), ("stm32f4-discovery", "pins that only point down", 2 + 0.6 + 9.55), ("nrf52840-dk", "the holder for a coin cell", 2 + 0.6 + 5.2),
                                          ("uno", "where its power jack is soldered", 2 + 10 + 1 + 2.4, {**battery, "at": [28, 27]}),
                                          ("waveshare-s3-amoled-2-41", "wires below a board that is smaller than its display", 2 + 5 + 2, {**small, "at": [15, 36], "w": 10})):
            with self.subTest(what):
                about = ask(plan={**plan([{"id": "mcu", "type": kind}], []), "enclosure": {"bays": bays}}, enclosure_export="case.3mf")[1]["enclosure"]
                self.assertEqual((about["places"]["mcu"][2], about["issues"]), (round(height, 2), []))

    @unittest.skipUnless(shutil.which("node"), "needs Node.js")
    def test_metal_stays_away_from_the_antenna(self):
        """A battery, a loudspeaker or a magnet there costs range. Below a board they keep out of the area of its antenna, and behind it they are 10 mm away from that. If the plan puts one there, the agent hears
        about it."""
        ask = agent(self, self.folder)
        look = lambda kind, **case: ask(plan={**plan([{"id": "mcu", "type": kind}], []), "enclosure": case}, enclosure_export="case.3mf")[1]["enclosure"]
        battery, speaker = {"id": "battery", "w": 34, "d": 54, "h": 10}, {"id": "speaker", "w": 20, "d": 30, "h": 5, "vent": True}
        near = lambda about, id: about["places"][id][1]                                              # how far towards you its middle is
        about = look("hosyond-es3c35p", bays=[battery, speaker])
        ends = near(about, "mcu") - 101.5 / 2 + 6                                                    # in the maker's drawing the antenna reaches 6 mm from the far edge
        self.assertEqual(([bay["id"] for bay in (battery, speaker) if near(about, bay["id"]) - bay["d"] / 2 < ends], about["issues"]), ([], []))
        for bay, least, most in ((battery, 6.35 + 34 / 2, 40), ({**battery, "w": 50, "d": 60, "h": 6}, -99, -10 - 60 / 2)):       # one lies crosswise below the board, and one behind it
            about = look("esp32-devkitc", bays=[bay])
            far = near(about, "mcu") - 48.3 / 2 - 6.35                                               # there its module ends, which sticks out over the edge as far as its antenna goes
            self.assertTrue(least <= near(about, "battery") - far <= most, about["places"])
            self.assertEqual(about["issues"], [])
        issues = look("hosyond-es3c35p", bays=[{**battery, "part": "mcu", "at": [27, 28]}])["issues"]
        self.assertEqual([(p["check"], p["field"], p["level"], "antenna of mcu" in p["message"]) for p in issues], [("interference", "enclosure.bays.0", "warning", True)])
        for at, warned in (([12.7, 28], False), ([-14, 28], True)):                                    # its antenna is on top of the display, so the board itself keeps a battery below it away
            issues = look("heltec-lora32-v4", bays=[{"id": "battery", "w": 20, "d": 30, "h": 4, "part": "mcu", "at": at}])["issues"]
            self.assertEqual(any("mm away from the antenna of mcu" in p["message"] for p in issues), warned, at)

    @unittest.skipUnless(shutil.which("node"), "needs Node.js")
    def test_the_page_makes_a_case_where_there_is_no_node(self):
        """An open page makes it with the same code, so an agent gets the same answer and the same file, to the last byte. Its worker runs in Node.js here"""
        test, whole, pages = self, contract.load()[0], set()
        script = """import { readFileSync, writeFileSync } from 'node:fs';
            const [worker, folder, out] = process.argv.slice(1);
            const file = (url) => new Response(readFileSync(`${folder}/${new URL(url, 'http://x').searchParams.get('path')}`));
            const fetch = async (url, { body } = {}) => (body ? writeFileSync(out, new Uint8Array(await body.arrayBuffer())) : file(url));
            Object.assign(globalThis, { onmessage: null, close() {}, fetch });
            await import(worker);
            await globalThis.onmessage({ data: JSON.parse(readFileSync(0, 'utf8')) });"""

        class Page:
            def send(self, message):
                test.assertEqual(schema.problems(message, whole["ws"]["from_server"]["case"], whole), [])
                out = test.folder.parent / "answer"
                subprocess.run(["node", "--input-type=module", "-e", script, (ROOT / "hardwire" / "static" / "enclosure_worker.js").as_uri(), str(test.folder), str(out)], input=json.dumps(message), text=True, check=True)
                wiring.ROUTES["POST /api/wiring/case/{id}"](types.SimpleNamespace(params={"id": message["id"]}, data=self.says(out.read_bytes())))

            def says(self, answer):
                return answer
        ask, node = agent(self, self.folder, pages, filament="PETG"), agent(self, self.folder, filament="PETG")
        pages.add(Page())

        def page(**arguments):
            with mock.patch.object(case, "nodejs", lambda: None):
                return ask(**arguments)[1]

        def both(name, **change):
            """First the page and then Node.js -> what there is to say about the case"""
            mine = page(enclosure_export=name, **change)["enclosure"]
            data = pathlib.Path(mine["file"]).read_bytes()
            self.assertEqual((mine, data), (node(enclosure_export=name)[1]["enclosure"], pathlib.Path(mine["file"]).read_bytes()))
            return mine
        about = both("case.3mf", plan=plan([{"id": "mcu", "type": "xiao-esp32-s3"}], []), enclosure={"pockets": [{"id": "magnet", "diameter": 8, "depth": 3}]})
        self.assertEqual((about["filament"], about["checks"]["closed"], set(about["places"])), ("PETG", "ok", {"mcu", "magnet"}))
        both("whole.stl")
        both("mine.3mf", enclosure={"pockets": None, "base": "whole.stl", "parts": {"mcu": [0, 0, 3.6]}})        # one that an agent has drawn

        def refused(code, **arguments):
            files = lambda: {path: path.read_bytes() for path in self.folder.iterdir()}
            before = files()
            with self.assertRaises(Refused) as caught:
                page(**arguments)
            self.assertEqual((caught.exception.error["code"], files()), (code, before))
            return caught.exception.error["message"]
        for code, says in (("wrong_file", lambda answer: answer.replace(b"3D/3dmodel.model", b"3D/something.gcd")), ("case_failed", lambda answer: b'{"error": "No part of this plan goes into a case"}\n')):
            with self.subTest(code), mock.patch.object(Page, "says", lambda self, answer: says(answer)):
                refused(code, enclosure_export="new.3mf")
        said = refused("not_possible", plan=plan([ATOM], []), enclosure_preview=True)
        self.assertIn("M5Stack AtomS3 is sold in a case of its own", said)
        with mock.patch.object(Page, "send", lambda self, message: pages.clear()):          # the user closes it
            refused("no_page", enclosure_export="new.3mf")
        refused("no_page", title="Not saved", enclosure_preview=True)                        # none is open
        self.assertEqual(wiring.ASKED, {})

    def test_only_a_new_node_makes_a_case(self):
        for said, is_new in (("v20.19.0", False), ("v22.6.0", False), ("v22.7.0", True), ("v24.0.0", True), ("", False)):
            with self.subTest(said), mock.patch.object(case.probe, "locate", lambda name: name), mock.patch.object(case.subprocess, "run", lambda *a, **k: types.SimpleNamespace(stdout=said)):
                self.assertEqual(wiring.nodejs(), "node" if is_new else None)

    @unittest.skipUnless(shutil.which("node"), "needs Node.js")
    def test_a_case_has_room_for_a_part_of_the_users_own(self):
        """Only the plan can say how high it is. If it doesn't, the case is made for a flat board, and the agent hears that."""
        spec = importlib.util.spec_from_file_location("stl", ROOT / "hardwire" / "skills" / "print3d-enclosure" / "stl.py")
        stl = importlib.util.module_from_spec(spec)
        spec.loader.exec_module(stl)
        ask, room = agent(self, self.folder), {}
        for kind in ("module", "chip", "board"):
            for mm in ([43, 21], [43, 21, 14]):
                own = {**BOOST, "type": kind, "mm": mm}
                _, answer = ask(plan=plan([PICO, own], ["mcu:VBUS up:IN", "mcu:GND up:GND"]), enclosure_export="case.3mf")
                about, lid = answer["enclosure"], dict(stl.parts(self.folder / "case.3mf"))["lid"]
                (x, y, _), (w, d, _) = stl.box(lid)
                right, near, up = about["places"]["up"]
                _, roof = crossings(lid, 2, x + w / 2 - right, y + d / 2 - near)[:2]                 # the lid lies on its outside, turned over from left to right
                room[kind, len(mm)] = about["size"][2] - roof - up
                self.assertEqual([(p["check"], p["level"], "how high up is" in p["message"]) for p in about["issues"]], [("height", "warning", True)] if len(mm) == 2 else [], about)
                self.assertEqual(json.loads((self.folder / "wiring.json").read_text(encoding="utf-8"))["parts"][1]["mm"], mm)
        for kind in ("module", "chip", "board"):
            self.assertLess(room[kind, 2], 14)
            self.assertGreaterEqual(room[kind, 3], 14)
            self.assertLess(room[kind, 3], 16)
        (self.folder / "own.stl").write_bytes(BINARY)                                               # says how high it is by itself
        _, answer = ask(plan=plan([PICO, {**BOOST, "model": "own.stl"}], ["mcu:VBUS up:IN", "mcu:GND up:GND"]), enclosure_preview=False)
        self.assertEqual(answer["enclosure"]["issues"], [])

    def test_serves_models_from_the_project_folder_only(self):
        (self.folder / "case.glb").write_bytes(b"glTF")
        (self.folder / "notes.txt").write_text("private")
        (self.folder.parent / "outside.glb").write_bytes(b"glTF")
        with contextlib.suppress(OSError):              # Windows may not allow it
            (self.folder / "link.glb").symlink_to(self.folder.parent / "outside.glb")
            (self.folder / "loop.glb").symlink_to("loop.glb")
        app = types.SimpleNamespace(chat=lambda id: types.SimpleNamespace(row={"cwd": str(self.folder)}))

        def get(path):
            return wiring.ROUTES["GET /api/wiring/file"](types.SimpleNamespace(app=app, query={"session": "s1", "path": path}))

        self.assertEqual(get("case.glb").source.read_bytes(), b"glTF")
        self.assertEqual(get("parts/../case.glb").source.read_bytes(), b"glTF")         # a .gltf can name its textures like this
        for path in ("notes.txt", "../outside.glb", str(self.folder.parent / "outside.glb"), "link.glb", "loop.glb", "none.glb", "a\0.glb", "a" * 300 + ".glb", "", "C:case.glb", "\\\\host\\share\\case.glb"):
            with self.subTest(path), self.assertRaises(Refused):
                get(path)
        with open(self.folder / "case.glb", "ab") as large:
            large.truncate(wiring.LARGEST_MODEL + 1)
        with self.assertRaisesRegex(Refused, "case.glb is larger than 50 MB"):
            get("case.glb")

    def test_power_budget_and_battery_life(self):
        """Average/sleep current, duty cycle, and battery-life math stay backward-compatible and fail closed on invalid inputs."""
        # Existing plans without avg_ma/sleep_ma/duty or battery produce no power block and keep peak ma checks intact.
        plain = self.run_verb(plan=plan([PICO, OLED], I2C))
        self.assertEqual(plain["problems"], [])
        self.assertNotIn("power", plain)
        self.assertNotIn("power", self.run_verb())

        # Peak ma safety check remains independent of avg_ma (a 500 mA peak / 10 mA avg load still warns on Uno 5V).
        spiky = {**SENSOR, "id": "pump", "ma": 500, "avg_ma": 10, "duty": 0.05}
        spiky_ans = self.run_verb(plan=plan([UNO, spiky], ["mcu:5V pump:VCC", "mcu:GND pump:GND", "mcu:D3 pump:TRIG"]))
        self.assertTrue(any("500 mA are needed" in p["message"] for p in spiky_ans["problems"]), spiky_ans["problems"])
        self.assertEqual(spiky_ans["power"]["parts"]["pump"]["effective_ma"], 0.5)

        # Real air-quality build: XIAO ESP32-S3 (duty-cycled) + SEN66 (90 mA avg) + SEN0466 (5 mA avg) on 2000 mAh battery.
        mcu = {"id": "mcu", "type": "xiao-esp32-s3", "avg_ma": 45, "sleep_ma": 0.05, "duty": 0.1}
        sen66 = {"id": "sen66", "type": "module", "name": "Sensirion SEN66", "address": "0x6B", "takes": [3.15, 3.45],
                 "ma": 110, "avg_ma": 90, "pullups": ["SDA", "SCL"], "pins": ["VDD power", "GND ground", "SDA i2c-sda", "SCL i2c-scl"]}
        sen0466 = {"id": "sen0466", "type": "module", "name": "DFRobot SEN0466", "address": "0x74", "takes": [3.3, 5.5],
                   "ma": 5, "avg_ma": 5, "pullups": ["SDA", "SCL"], "pins": ["VCC power", "GND ground", "SDA i2c-sda", "SCL i2c-scl"]}
        wires = ["mcu:3V3 bb:tp", "mcu:GND bb:tn", "bb:tp sen66:VDD", "bb:tn sen66:GND", "bb:tp sen0466:VCC", "bb:tn sen0466:GND",
                 "mcu:D4 bb:1t", "bb:1t sen66:SDA", "bb:1t sen0466:SDA", "mcu:D5 bb:2t", "bb:2t sen66:SCL", "bb:2t sen0466:SCL"]
        aq_plan = {**plan([BREAD, mcu, sen66, sen0466], wires), "battery": {"mah": 2000}}
        res = self.run_verb(plan=aq_plan)
        self.assertEqual(res["problems"], [])
        pwr = res["power"]
        self.assertEqual((pwr["parts"]["mcu"]["effective_ma"], pwr["parts"]["mcu"]["sleep_ma"]), (4.5, 0.05))     # what the plan says isn't rounded
        self.assertEqual(pwr["parts"]["sen66"]["effective_ma"], 90.0)
        self.assertEqual(pwr["parts"]["sen0466"]["effective_ma"], 5.0)
        self.assertEqual(pwr["total_avg_ma"], 99.5)
        self.assertEqual(pwr["battery"], {"mah": 2000.0, "efficiency": 0.85, "usable_mah": 1700.0})
        self.assertEqual(pwr["estimated_hours"], 17)
        self.assertEqual(pwr["estimated_days"], 0.71)
        self.assertNotIn("missing", pwr)
        for word in ("temperature", "regulator", "discharge"):
            self.assertIn(word, pwr["note"].lower())

        # Duty-cycling SEN66 (10% active, 0.1 mA sleep) + custom efficiency 0.9 via battery verb arg.
        res2 = self.run_verb(add={"parts": [{**sen66, "sleep_ma": 0.1, "duty": 0.1}]}, battery={"mah": 2000, "efficiency": 0.9})
        pwr2 = res2["power"]
        self.assertEqual(pwr2["parts"]["sen66"]["effective_ma"], 9.1)
        self.assertEqual(pwr2["total_avg_ma"], 18.6)
        self.assertEqual(pwr2["estimated_hours"], 97)
        self.assertEqual(pwr2["estimated_days"], 4)

        # Removing battery keeps avg_ma summary without runtime fields; zero total draw never divides by zero.
        no_bat = self.run_verb(battery=None)
        self.assertNotIn("battery", no_bat["power"])
        self.assertNotIn("estimated_hours", no_bat["power"])
        zero_draw = self.run_verb(plan={**plan([{"id": "mcu", "type": "pico", "avg_ma": 0}], []), "battery": {"mah": 1000}})
        self.assertEqual(zero_draw["power"]["total_avg_ma"], 0.0)
        self.assertIsNone(zero_draw["power"]["estimated_hours"])
        self.assertIsNone(zero_draw["power"]["estimated_days"])
        asleep = self.run_verb(plan={**plan([{"id": "mcu", "type": "pico", "avg_ma": 20, "sleep_ma": 0.01, "duty": 0.001}], []), "battery": {"mah": 2000}})["power"]
        self.assertEqual((asleep["total_avg_ma"], asleep["estimated_hours"], asleep["estimated_days"]), (0.03, 57000, 2400))     # little, but not 0.0

        # Missing avg_ma/ma on a board is disclosed honestly while built-in peak ma fallback is tagged. The 1 mA of the sensor alone would last 1700 hours, so there is no estimate.
        partial = self.run_verb(plan={**plan([PICO, AIR], [w.replace("oled", "air").replace("VCC", "VIN") for w in I2C]), "battery": {"mah": 2000}})
        self.assertEqual(partial["power"]["missing"], ["mcu"])
        self.assertEqual(partial["power"]["parts"]["air"]["source"], "peak_ma")
        self.assertEqual((partial["power"]["estimated_hours"], partial["power"]["estimated_days"]), (None, None))
        self.assertIn("Set avg_ma on mcu in wiring.json to estimate battery life.", partial["power"]["note"])

        # Fail-closed rejections: negative currents, duty out of [0, 1], mah <= 0, efficiency out of (0, 1], NaN/Inf.
        before = self.file.read_bytes()
        bad_cases = [
            (dict(plan=plan([{**mcu, "avg_ma": -1}], [])), "parts.0.avg_ma"),
            (dict(plan=plan([{**mcu, "sleep_ma": -0.1}], [])), "parts.0.sleep_ma"),
            (dict(plan=plan([{**mcu, "duty": -0.01}], [])), "parts.0.duty"),
            (dict(plan=plan([{**mcu, "duty": 1.01}], [])), "parts.0.duty"),
            (dict(plan=plan([{**mcu, "avg_ma": float("nan")}], [])), "parts.0.avg_ma"),
            (dict(plan=plan([{**mcu, "avg_ma": float("inf")}], [])), "parts.0.avg_ma"),
            (dict(plan={**plan([mcu], []), "battery": {"mah": 0}}), "battery.mah"),
            (dict(plan={**plan([mcu], []), "battery": {"mah": -500}}), "battery.mah"),
            (dict(plan={**plan([mcu], []), "battery": {"mah": 2000, "efficiency": 0}}), "battery.efficiency"),
            (dict(plan={**plan([mcu], []), "battery": {"mah": 2000, "efficiency": -0.5}}), "battery.efficiency"),
            (dict(plan={**plan([mcu], []), "battery": {"mah": 2000, "efficiency": 1.2}}), "battery.efficiency"),
        ]
        for args, field in bad_cases:
            with self.subTest(field=field, args=args), self.assertRaises(Refused) as caught:
                self.run_verb(**args)
            self.assertIn(field, [p["field"] for p in caught.exception.error["problems"]])
        self.assertEqual(self.file.read_bytes(), before)

    def test_custom_i2c_sim_and_path_containment(self):
        """Project-local custom I2C sim files are validated in wiring.py and served strictly inside the project folder."""
        sim_dir = self.folder / "sim"
        sim_dir.mkdir()
        (sim_dir / "sen66.js").write_text("export default () => ({ write() {}, read() { return [0]; } });\n", encoding="utf-8")
        (sim_dir / "sen0466.mjs").write_text("export default () => ({ write() {}, read() { return [0]; } });\n", encoding="utf-8")
        (sim_dir / "notes.txt").write_text("not js", encoding="utf-8")
        (sim_dir / "dir.js").mkdir()
        (self.folder.parent / "outside.js").write_text("export default () => ({});\n", encoding="utf-8")
        with contextlib.suppress(OSError):
            (sim_dir / "escape.js").symlink_to(self.folder.parent / "outside.js")
            (sim_dir / "loop.js").symlink_to("loop.js")
            (self.folder / "escape_dir").symlink_to(self.folder.parent)

        sen66 = {"id": "sen66", "type": "module", "name": "Sensirion SEN66", "address": "0x6B", "sim": "sim/sen66.js",
                 "takes": [3.15, 3.45], "ma": 110, "pullups": ["SDA", "SCL"], "pins": ["VDD power", "GND ground", "SDA i2c-sda", "SCL i2c-scl"]}
        ok = self.run_verb(plan=plan([PICO, sen66], ["mcu:3V3 sen66:VDD", "mcu:GND sen66:GND", "mcu:GP4 sen66:SDA", "mcu:GP5 sen66:SCL"]))
        self.assertEqual(ok["problems"], [])

        # Case-insensitive duplicate I2C address detection catches 0x6b vs 0x6B.
        dup = {**sen66, "id": "dup", "address": "0x6b"}
        dup_plan = plan([BREAD, PICO, sen66, dup],
                        ["mcu:3V3 bb:tp", "mcu:GND bb:tn", "bb:tp sen66:VDD", "bb:tn sen66:GND", "bb:tp dup:VDD", "bb:tn dup:GND",
                         "mcu:GP4 bb:1t", "bb:1t sen66:SDA", "bb:1t dup:SDA", "mcu:GP5 bb:2t", "bb:2t sen66:SCL", "bb:2t dup:SCL"])
        done, errs = wiring.complete(dup_plan, self.folder)
        self.assertEqual(errs, [])
        self.assertTrue(any("I2C address" in p["message"] for p in wiring.check(done)))

        # Fail-closed validation in complete(): missing address, missing I2C pins, wrong part type, traversal & escaping symlinks.
        bad_parts = [
            ({k: v for k, v in sen66.items() if k != "address"}, "parts.1.address"),
            ({**sen66, "pins": ["VDD power", "GND ground", "OUT out"]}, "parts.1.pins"),
            ({**AIR, "sim": "sim/sen66.js"}, "parts.1.sim"),
            ({**sen66, "sim": "../outside.js"}, "parts.1.sim"),
            ({**sen66, "sim": "sim/../../outside.js"}, "parts.1.sim"),
            ({**sen66, "sim": "/etc/passwd.js"}, "parts.1.sim"),
            ({**sen66, "sim": "C:sen66.js"}, "parts.1.sim"),
            ({**sen66, "sim": "\\\\host\\share\\sen66.js"}, "parts.1.sim"),
            ({**sen66, "sim": "sim/notes.txt"}, "parts.1.sim"),
        ]
        if (sim_dir / "escape.js").is_symlink():
            bad_parts += [
                ({**sen66, "sim": "sim/escape.js"}, "parts.1.sim"),
                ({**sen66, "sim": "sim/loop.js"}, "parts.1.sim"),
                ({**sen66, "sim": "escape_dir/outside.js"}, "parts.1.sim"),
            ]
        for bad_part, field in bad_parts:
            with self.subTest(field=field, sim=bad_part.get("sim")):
                _, found = wiring.complete(plan([PICO, bad_part], []), self.folder)
                self.assertIn(field, [p["field"] for p in found], found)

        # GET /api/wiring/sim serves valid project-local .js/.mjs and refuses traversal, symlinks, non-JS, dirs, and >1 MB files.
        app = types.SimpleNamespace(chat=lambda id: types.SimpleNamespace(row={"cwd": str(self.folder)}))
        get_sim = lambda path: wiring.ROUTES["GET /api/wiring/sim"](types.SimpleNamespace(app=app, query={"session": "s1", "path": path}))
        served_js = get_sim("sim/sen66.js")
        self.assertEqual(served_js.type, "text/javascript; charset=utf-8")
        self.assertIn(b"export default", served_js.source.read_bytes())
        self.assertEqual(get_sim("sim/sen0466.mjs").type, "text/javascript; charset=utf-8")

        for bad_path in ("", "sim/notes.txt", "sim/dir.js", "sim/missing.js", "../outside.js", "sim/../../outside.js", "sim/../sim/sen66.js",
                         str(self.folder.parent / "outside.js"), "sim/escape.js", "sim/loop.js", "escape_dir/outside.js",
                         "sim/a\0.js", "a" * 300 + ".js", "C:sen66.js", "\\\\host\\share\\sen66.js"):
            with self.subTest(path=bad_path), self.assertRaises(Refused) as caught:
                get_sim(bad_path)
            self.assertEqual(caught.exception.status, 404)

        huge = sim_dir / "huge.js"
        with huge.open("wb") as f:
            f.truncate(wiring.LARGEST_SIM + 1)
        with self.assertRaisesRegex(Refused, "larger than 1 MB") as caught:
            get_sim("sim/huge.js")
        self.assertEqual(caught.exception.status, 413)

    def test_rover_parts_and_wiring(self):
        """ESP32-C3 SuperMini + TP4056 + DRV8833 + two N20 DC motors validate cleanly on a breadboard with zero false level-shifter warnings."""
        rover = plan(
            [BREAD, {"id": "mcu", "type": "esp32-c3-supermini", "on": "bb"}, {"id": "drv", "type": "drv8833", "on": "bb"},
             {"id": "ml", "type": "dc-motor"}, {"id": "mr", "type": "dc-motor"}, {"id": "chg", "type": "tp4056"}],
            ["chg:OUT+ drv:VM", "chg:OUT- bb:tn", "bb:tn drv:GND", "bb:tn mcu:GND",
             "mcu:GPIO3 drv:AIN1", "mcu:GPIO4 drv:AIN2", "mcu:GPIO5 drv:BIN1", "mcu:GPIO6 drv:BIN2", "mcu:GPIO7 drv:nSLEEP",
             "drv:AOUT1 ml:M+", "drv:AOUT2 ml:M-", "drv:BOUT1 mr:+", "drv:BOUT2 mr:-"],
        )
        done, errors = wiring.complete(rover)
        self.assertEqual(errors, [])
        self.assertEqual(wiring.check(done), [])
        # 2S LiPo (7.4 V) on DRV8833 VM with 3.3 V SuperMini logic still produces zero false level-shifter warnings (DRV8833 VIH >= 2.0 V).
        high_v = plan(
            [BREAD, {"id": "mcu", "type": "esp32-c3-supermini", "on": "bb"}, {"id": "drv", "type": "drv8833", "on": "bb"}, {"id": "ml", "type": "dc-motor"}, {"id": "bat", "type": "supply", "volts": 7.4}],
            ["bat:+ drv:VM", "bat:- bb:tn", "bb:tn drv:GND", "bb:tn mcu:GND", "mcu:GPIO3 drv:AIN1", "mcu:GPIO4 drv:AIN2", "drv:AOUT1 ml:+", "drv:AOUT2 ml:-"],
        )
        done_hv, errs_hv = wiring.complete(high_v)
        self.assertEqual(errs_hv, [])
        self.assertEqual(wiring.check(done_hv), [])


if __name__ == "__main__":
    unittest.main()
