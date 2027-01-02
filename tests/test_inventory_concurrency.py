"""The inventory under load, and what it must never do. Run: python3 -m unittest tests.test_inventory_concurrency -v

Copyright (c) 2026 Keven Crick. SPDX-License-Identifier: MIT"""
import concurrent.futures
import contextlib
import io
import itertools
import json
import os
import pathlib
import shutil
import socket
import sqlite3
import struct
import subprocess
import sys
import tempfile
import threading
import time
import types
import unittest
import zipfile
import zlib
from unittest import mock

REPO = pathlib.Path(__file__).resolve().parent.parent
sys.path.insert(0, str(REPO))

from hardwire import boards, contract, drawings, enricher, facts, inventory, media, schema, wiring  # noqa: E402
from hardwire.contract import Refused  # noqa: E402
from hardwire.wiring import TYPES  # noqa: E402

CONTRACT, _ = contract.load()
LOOK_UP = enricher.look_up          # the real one; the tests replace it
WORKERS, ROUNDS, LISTS, OTHERS = 50, 20, 10, 1000


def png(n):
    """A real picture of one pixel, a different one for each n"""
    def chunk(kind, data):
        return struct.pack(">I", len(data)) + kind + data + struct.pack(">I", zlib.crc32(kind + data))
    return b"\x89PNG\r\n\x1a\n" + chunk(b"IHDR", struct.pack(">2I5B", 1, 1, 8, 2, 0, 0, 0)) + chunk(b"IDAT", zlib.compress(b"\0" + n.to_bytes(3, "big"))) + chunk(b"IEND", b"")


def pdf(*rows):
    """A page with these rows, each [(x, text), ...], as an invoice program writes it: compressed, and with its own numbers for the letters"""
    letters = sorted({c for row in rows for _, text in row for c in text})
    code = {c: "%02x" % (i + 1) for i, c in enumerate(letters)}
    drawn = "".join("BT /F1 10 Tf 1 0 0 1 %d %d Tm <%s> Tj ET\n" % (x, 700 - 20 * y, "".join(code[c] for c in text)) for y, row in enumerate(rows) for x, text in row)
    names = "%d beginbfchar\n%s\nendbfchar" % (len(letters), "\n".join("<%s> <%04x>" % (code[c], ord(c)) for c in letters))
    objects = [b"<</Type/Catalog/Pages 2 0 R>>", b"<</Type/Pages/Kids[3 0 R]/Count 1>>", b"<</Type/Page/Parent 2 0 R/MediaBox[0 0 595 842]/Contents 4 0 R/Resources<</Font<</F1 5 0 R>>>>>>"]
    for head, data in ((b"", drawn), (b"", names)):
        packed = zlib.compress(data.encode())
        objects.append(b"<</Filter/FlateDecode/Length %d%s>>stream\n%s\nendstream" % (len(packed), head, packed))
    objects.insert(4, b"<</Type/Font/Subtype/TrueType/BaseFont/X/FirstChar 1/LastChar %d/Widths[%s]/ToUnicode 6 0 R>>" % (len(letters), b" ".join([b"500"] * len(letters))))
    return b"%PDF-1.7\n" + b"".join(b"%d 0 obj%s endobj\n" % (i + 1, o) for i, o in enumerate(objects)) + b"trailer<</Root 1 0 R>>\n%%EOF"


class App:
    """As much of the server as the inventory uses"""

    def __init__(self, folder, look_up=True):
        self.folder, self.media, self.told, self.look_up = pathlib.Path(folder), media.Media(pathlib.Path(folder)), [], look_up
        inventory.start(self)

    def settings(self):
        return {"look_up": self.look_up}

    def send(self, message):
        wrong = schema.problems(message, CONTRACT["ws"]["from_server"][message["t"]], CONTRACT)
        assert not wrong, wrong
        self.told.append(message)

    def path(self, text, attached=True):
        return self.media.find(text.removeprefix("/api/attachments/"))["path"] if text.startswith("/api/") else self.folder / text

    def run(self, verb, /, **args):
        """Like the server: the arguments go through the contract, and the answer has to fit into JSON."""
        wrong = schema.problems(args, CONTRACT["verbs"][verb]["arguments"], CONTRACT)
        assert not wrong, wrong
        call = types.SimpleNamespace(app=self, args=args, by="agent", session={"id": "chat-1"}, folder=self.folder, path=self.path, say=lambda *_: None, tell=lambda **_: None, on_stop=lambda _: None, last_step=lambda: True)
        return json.loads(json.dumps(inventory.VERBS[verb](call)))


def another_process(folder):
    app = App(folder, look_up=False)
    for i in range(OTHERS):
        app.run("inventory_upsert", parts=[{"name": "Shared 10k resistor", "add": 1}, {"name": "Far part %d" % i, "specs": {"from": "another process"}}])


class InventoryTest(unittest.TestCase):
    def setUp(self):
        self.folder = tempfile.mkdtemp(prefix="hardwire-test-")
        self.addCleanup(shutil.rmtree, self.folder)
        web = mock.patch.object(enricher, "look_up", lambda *_: None)      # no test asks a shop
        web.start()
        self.addCleanup(web.stop)
        self.app = App(self.folder)
        self.addCleanup(lambda: inventory.stop(self.app))

    def refused(self, code, verb, /, **args):
        with self.assertRaises(Refused) as caught:
            self.app.run(verb, **args)
        self.assertEqual(caught.exception.error["code"], code)
        return caught.exception.error

    def test_fifty_agents_at_once(self):
        app, db = self.app, self.app.inventory.db
        plans = [app.run("list_save", name="Project %d" % n)["list"]["id"] for n in range(LISTS)]
        slowest = []

        def agent(a):
            image = app.media.add(png(a), "photo.png")["id"]
            for r in range(ROUNDS):
                name = "Module A%dR%d" % (a, r)
                one, _ = app.run("inventory_upsert", parts=[{"name": name, "qty": r, "interfaces": ["I2C"], "image": image}, {"name": "shared 10K resistor", "add": 1}])["parts"]
                start = time.perf_counter()
                found = app.run("inventory_search", query=name.lower() + " i2c")
                slowest.append(time.perf_counter() - start)
                self.assertEqual([p["id"] for p in found["parts"]], [one["id"]])
                line, = app.run("list_save", list=plans[a % LISTS], items=[{"part": one["id"], "qty_needed": r + 1}])["list"]["items"]
                self.assertEqual((line["part"], line["have"], line["missing"]), (one["id"], r, 1))
                if r % 5 == 4:
                    app.run("inventory_remove", parts=[one["id"]])
                    self.assertEqual(app.run("inventory_search", query=name)["total"], 0)
        start = time.perf_counter()
        other = subprocess.Popen([sys.executable, __file__, "another process", self.folder], stderr=subprocess.PIPE, text=True)
        with concurrent.futures.ThreadPoolExecutor(WORKERS) as pool:
            for done in [pool.submit(agent, a) for a in range(WORKERS)]:
                done.result()               # raises what went wrong in a worker, such as "database is locked"
        self.assertEqual((other.communicate()[1], other.returncode), ("", 0))
        print("\n%d agents and another process: %.1f s, slowest search %.0f ms" % (WORKERS, time.perf_counter() - start, 1000 * max(slowest)))

        mine = WORKERS * ROUNDS * 4 // 5
        self.assertEqual(app.run("inventory_search")["total"], mine + OTHERS + 1)
        self.assertEqual(app.run("inventory_search", query="shared resistor")["parts"][0]["qty"], WORKERS * ROUNDS + OTHERS)
        self.assertEqual(app.run("inventory_search", query="another process")["total"], OTHERS)
        lines = [i for plan in plans for i in app.run("list_show", list=plan)["list"]["items"]]
        self.assertEqual((len(lines), sum(i["part"] is not None for i in lines)), (WORKERS * ROUNDS, mine))
        with db.write() as c:               # compares the search index with the table
            c.execute("INSERT INTO parts_fts (parts_fts, rank) VALUES ('integrity-check', 1)")
        self.assertEqual([tuple(r) for r in db.read("PRAGMA integrity_check")] + db.read("PRAGMA foreign_key_check"), [("ok",)])
        self.assertEqual({v for r in db.read("SELECT * FROM parts") for v in map(type, tuple(r))} - {int, str, type(None)}, set())      # no file in a row
        self.assertEqual(db.read("SELECT count(DISTINCT image_sha256) AS n FROM parts")[0]["n"], WORKERS)
        if os.name == "posix":
            self.assertEqual({p.stat().st_mode & 0o777 for p in (app.folder / "media").rglob("*.png")}, {0o600})

    def test_files_become_parts(self):
        sheet = io.BytesIO()
        with zipfile.ZipFile(sheet, "w", zipfile.ZIP_DEFLATED) as z:
            z.writestr("xl/workbook.xml", "<workbook/>")
            z.writestr("xl/sharedStrings.xml", '<sst xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"><si><t>Item</t></si><si><t>Qty</t></si><si><r><t>BME280 </t></r><r><t>sensor</t></r></si></sst>')
            z.writestr("xl/worksheets/sheet1.xml", '<worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"><sheetData><row><c r="B1" t="s"><v>0</v></c><c r="D1" t="s"><v>1</v></c></row>'
                       '<row><c r="B2" t="s"><v>2</v></c><c r="D2"><v>3.0</v></c></row></sheetData></worksheet>')
        letter = io.BytesIO()
        with zipfile.ZipFile(letter, "w") as z:             # the items are in a table inside a table, as in many templates
            items = "".join("<tr><tc><p><t>%s</t></p></tc><tc><p><t>%s</t></p></tc></tr>" % row for row in (("Item", "Qty"), ("SG90 servo", 2)))
            z.writestr("word/document.xml", "<body><tbl><tr><tc><p><t>Invoice 7</t></p><tbl>%s</tbl></tc></tr></tbl></body>" % items)
        for name, data, want in (
            ("letter.docx", letter.getvalue(), [("SG90 servo", 2)]),
            ("order.csv", b"Description;Order Qty.;Price\r\nBME280 sensor;3;4,95\r\nShipping;1;5,00\r\n", [("BME280 sensor", 3)]),
            ("stock.xlsx", sheet.getvalue(), [("BME280 sensor", 3)]),
            ("names.csv", "Item,Qty\nTIP120,2\nFeedthrough capacitor,1\nSummer 5V,3\nTip 0.85 mm,4\nTip,1\nTip 2.50,1\nFees,1\nSumme,1\n".encode(), [("TIP120", 2), ("Feedthrough capacitor", 1), ("Summer 5V", 3), ("Tip 0.85 mm", 4)]),     # a Summer is a buzzer in German
            ("project.csv", b"Part,Qty needed,On hand\nHeader 2x20,5,2\n", [("Header 2x20", 2)]),
            ("bom.csv", b"Part,Required\nToggle switch,4\n", [("Toggle switch", 4)]),
            ("quoted.csv", b'name,qty,notes\nUno,2,"a;b;c;d;e"\nNano,3,"d;e;f;g;h"', [("Uno", 2), ("Nano", 3)]),
            ("Rechnung.csv", "Rechnung 4711, 12.12.2026\nArtikel;Preis;Menge\nLED rot;0,10;20\nTaster;0,25;4\n".encode(), [("LED rot", 20), ("Taster", 4)]),
            ("my boxes.csv", b"box,What's in there,How many?,remarks\r\n2,relay module,3,one is flaky\r\n,DS18B20,2,\r\n", [("relay module", 3), ("DS18B20", 2)]),
            ("receipt.html", b"<script>var t='<table>'</script><table><tr><th>Product</th><th>Qty</th></tr><tr><td><a href='https://shop.example/1'>BME280 &amp; case</a></td><td>3</td></tr><tr><td>Total</td><td>3</td></tr></table>", [("BME280 & case", 3)]),
            ("box.md", "# Sensors\n- 3x BME280\n- HC-SR04\n".encode(), [("BME280", 3), ("HC-SR04", 1)]),
            ("order.html", b"<p>2 of: BME680 breakout $14.90<br>Sold by: a shop</p>", [("BME680 breakout", 2)]),
            ("till.txt", b"CORNER SHOP\n\nLED STRIP 1M\n   2 @ 4.99      9.98\nTOTAL 9.98\n", [("LED STRIP 1M", 2)]),
            # a long name goes around its numbers, and beside it so does the number of the shop, whose heading is in two lines as well
            ("narrow.pdf", pdf([(50, "Item")], [(110, "Description"), (330, "Qty"), (400, "Price")], [(50, "no.")], [(50, "EX-"), (110, "Round display")], [(335, "4"), (400, "$6.90")], [(50, "20"), (110, "with touch")],
                               [(50, "EX-")], [(110, "Coin cell"), (335, "8"), (400, "$0.90")], [(50, "21")]), [("Round display with touch", 4), ("Coin cell", 8)]),
            ("invoice.pdf", pdf([(50, "Invoice 7")], [(50, "Product"), (300, "Qty"), (400, "Price")], [(50, "10 kΩ resistor"), (300, "25"), (400, "$0.02")], [(50, "Shipping"), (400, "$5.00")]), [("10 kΩ resistor", 25)]),
            # the names of two lines are a picture, so nobody can read them. They must not get the one above
            ("pictures.pdf", pdf([(50, "Product"), (300, "Qty"), (400, "Price")], [(50, "Reed switch"), (300, "2"), (400, "$1.00")], [(300, "3"), (400, "$9.00")], [(300, "1"), (400, "$4.00")]), [("Reed switch", 2)]),
        ):
            with self.subTest(name), mock.patch.dict(os.environ, {"PATH": ""}):         # most computers have no pdftotext
                file = "/api/attachments/" + self.app.media.add(data, name)["id"]
                self.assertEqual([(p["name"], p["add"]) for p in self.app.run("inventory_import", file=file, name=name)["parts"]], want)
                self.app.run("inventory_import", file=file, name=name, add=True)
                self.refused("added_before", "inventory_import", file=file, name=name, add=True)       # an agent that tries again after a timeout
        for how in ({}, {"add": True, "again": True}):
            self.assertRegex(self.app.run("inventory_import", file=file, name=name, **how)["note"], "^2 lines with a quantity and a price have no name")
        self.app.run("inventory_upsert", parts=[{"name": "Reed switch", "add": -2}])
        self.assertEqual({p["name"]: p["qty"] for p in self.app.run("inventory_search")["parts"]}, {"BME280 sensor": 6, "BME280 & case": 3, "BME280": 3, "HC-SR04": 1, "10 kΩ resistor": 25, "SG90 servo": 2, "relay module": 3, "DS18B20": 2,
                                                                                                            "BME680 breakout": 2, "LED STRIP 1M": 2, "Uno": 2, "Nano": 3, "LED rot": 20, "Taster": 4, "Round display with touch": 4, "Coin cell": 8, "Reed switch": 2,
                                                                                                            "TIP120": 2, "Feedthrough capacitor": 1, "Summer 5V": 3, "Tip 0.85 mm": 4, "Header 2x20": 2, "Toggle switch": 4})

    def test_hostile_files_are_refused(self):
        def office(name, *pieces):
            packed = io.BytesIO()
            with zipfile.ZipFile(packed, "w", zipfile.ZIP_DEFLATED) as z:
                if name.startswith("xl/"):
                    z.writestr("xl/workbook.xml", "<workbook/>")
                with z.open(name, "w") as f:
                    for piece in pieces:
                        f.write(piece)
            return "/api/attachments/" + self.app.media.add(packed.getvalue(), "x.xlsx")["id"]
        bomb = office("xl/worksheets/sheet1.xml", *[b" " * (1 << 20)] * 40)
        self.assertLess(self.app.path(bomb).stat().st_size, 100_000)
        self.refused("too_large", "inventory_import", file=bomb)
        laughs = b'<!DOCTYPE s [<!ENTITY a "ha"><!ENTITY b "&a;&a;&a;">]><sst><si><t>&b;</t></si></sst>'
        self.refused("unreadable", "inventory_import", file=office("xl/sharedStrings.xml", laughs))
        snappy = b"\1\0A" + b"\xfe\1\0" * 600_000          # of a Pages file: it says that it has 1 byte, and repeats that 38 million times
        self.refused("unreadable", "inventory_import", file=office("Index/Document.iwa", b"\0" + len(snappy).to_bytes(3, "little"), snappy))
        slow = office("word/document.xml", b"<p>" * 500_000, b"</p>" * 500_000)         # paragraphs in paragraphs: 4 KB that take hours
        with mock.patch.object(inventory, "SECONDS", 2):
            self.refused("too_large", "inventory_import", file=slow)

    def test_the_look_up_stays_on_the_public_internet(self):
        public, connections = "93.184.216.34", []

        class Shop:
            """A shop that sends everyone to the addresses of a cloud"""

            def __init__(self, host, places, timeout):
                connections.append(places)

            def request(self, *_, **__):
                pass

            def getresponse(self):
                return types.SimpleNamespace(status=302, headers={"Location": "https://169.254.169.254/latest/meta-data/"})

            def close(self):
                pass
        with mock.patch.object(enricher, "Connection", Shop):
            for url in ("http://example.com/", "https://127.0.0.1/", "https://localhost/", "https://169.254.169.254/", "https://10.0.0.1/", "https://192.168.0.1/", "https://100.64.0.1/", "https://[::1]/",
                        "https://[::ffff:10.0.0.1]/", "https://[::ffff:0:127.0.0.1]/", "https://[::127.0.0.1]/", "https://[64:ff9b::a00:1]/", "https://2130706433/", "https://a:b@example.com/", "https://example.com:8443/", "file:///etc/passwd"):
                with self.subTest(url), self.assertRaises((Refused, enricher.Later) if url == "https://2130706433/" else Refused):        # Windows doesn't know this way to write 127.0.0.1
                    enricher.fetch(url, 1000)
            said = self.app.run("inventory_upsert", parts=[{"name": "BME280", "image_url": "https://[bad/a.png"}])         # the part is kept
            self.assertEqual([p["field"] for p in said["problems"]], ["parts.0.image_url"])
            self.assertEqual(connections, [])
            real = socket.getaddrinfo
            for places in ([public], [public, "10.0.0.1"]):         # a redirect, and a name that leads to both
                with mock.patch.object(socket, "getaddrinfo", lambda host, *a, **k: real(host, *a, **k) if host[0].isdigit() else [(2, 1, 6, "", (p, 443)) for p in places]), self.assertRaises(Refused):
                    enricher.fetch("https://shop.example/", 1000)
            self.assertEqual(connections, [[(2, 1, 6, "", (public, 443))]])

    def test_the_look_up_fills_only_what_is_empty(self):
        asked = []

        def shop(name, url, drawn):
            asked.append((name, url))
            if asked[-1] == ("SGP40", None):            # meanwhile the user pastes its product page
                self.app.run("inventory_upsert", parts=[{"name": "SGP40", "url": "https://mine.example/sgp40"}])
            return {"title": "%s, Shop" % name, "url": "https://shop.example/" + name, "images": ["https://shop.example/gone.png", "https://shop.example/%s.png" % name], "datasheet_url": "https://shop.example/%s.pdf" % name, "said": "", "interfaces": ["SPI"]}
        pictures = {"https://shop.example/%s.png" % n: self.app.media.add(png(i))["id"] for i, n in enumerate(("BME280", "BMP388"))}

        def picture_from(url, media):
            if url not in pictures:
                raise Refused("not_found", "404")
            return pictures[url]

        def part(id):
            for _ in range(200):
                p = self.app.run("inventory_search", ids=[id])["parts"][0]
                if p["enrichment_status"] != "wanted":
                    return p
                time.sleep(0.01)
        with mock.patch.object(enricher, "look_up", shop), mock.patch.object(enricher, "picture_from", picture_from):
            # an agent that fills in every option says false, and that doesn't turn anything off
            id = self.app.run("inventory_upsert", parts=[{"name": "BME280", "datasheet_url": "https://mine.example/d.pdf"}], look_up=False)["parts"][0]["id"]
            p = part(id)
            self.assertEqual((p["found_as"], p["image"], p["interfaces"], p["datasheet_url"]), ("BME280, Shop", pictures["https://shop.example/BME280.png"], ["SPI"], "https://mine.example/d.pdf"))
            self.app.run("inventory_upsert", parts=[{"id": id, "name": "BMP388", "interfaces": ["I2C"]}])         # it was another one
            p = part(id)
            self.assertEqual((p["found_as"], p["image"], p["interfaces"], p["datasheet_url"]), ("BMP388, Shop", pictures["https://shop.example/BMP388.png"], ["I2C"], "https://mine.example/d.pdf"))
            p = part(self.app.run("inventory_upsert", parts=[{"name": "SGP40"}])["parts"][0]["id"])
            self.assertEqual((p["found_as"], p["url"]), ("SGP40, Shop", "https://mine.example/sgp40"))
        self.assertEqual(asked, [("BME280", None), ("BMP388", None), ("SGP40", None), ("SGP40", "https://mine.example/sgp40")])     # not the page of the BME280 for the BMP388
        self.app.look_up = False
        self.app.run("inventory_upsert", parts=[{"id": id, "name": "BMP388 pressure sensor"}])          # still the same thing
        self.assertEqual(part(id)["image"], pictures["https://shop.example/BMP388.png"])
        self.app.run("inventory_upsert", parts=[{"id": id, "name": "SHT31"}])                           # another one, and nobody may be asked about it
        p = part(id)
        self.assertEqual((p["found_as"], p["image"], p["url"], p["interfaces"], p["datasheet_url"]), (None, None, None, ["I2C"], "https://mine.example/d.pdf"))

    def test_the_right_picture_or_none(self):
        """A wrong one is worse than none, and so is one of a chip with another number on it. The names are from real orders and the products from real shops."""
        for name, product, same in (
                ("Seeed Studio XIAO ESP32-C3", "Seeed XIAO ESP32C3", True), ("Arduino Uno", "Arduino Uno Rev3", True), ("HC-SR501 PIR motion sensor", "Motion Sensor Motion Detection Module HC-SR501 PIR Compatible with Arduino", True),
                ("Capacitive soil moisture sensor v1.2", "Grove - Light Sensor v1.2", False), ("NeoPixel ring, 16 × WS2812B", "Smart LED WS2812B Ring12", False), ("Raspberry Pi Pico 2 W", "Raspberry Pi Pico W", False),
                ("Fan 5VDC", "Pololu Basic SPDT Relay Carrier with 5VDC Relay (Assembled)", False), ("Power supply 9-12V", "802.3af PoE Output Data & Power Splitter - 5/9/12V", False), ("1N-4148 diode", "1N4148 Signal Diode", True),          # an amount is no number of a part
                ("SG90 servo", "SG90 servo bracket", False), ("SG90 servo bracket", "SG90 servo", False), ("18650 battery", "18650 battery holder", False), ("TP4056", "TP4056 battery charger", True), ("L298N motor driver", "L298N Dual H-Bridge Motor Driver Controller Board", True), ("LM2596 buck converter", "LM2596 DC-DC Buck Converter Power Supply Module", True), ("Slide potentiometer 10k", "Slide potentiometer 10k panel mount", True)):          # what is only for it
            with self.subTest(name, product=product):
                self.assertEqual(enricher.fit(name, product) > 0, same)
        for name, picture in {
                "6 × 6 mm tactile push button": "button-6mm-black", "Red push button 12mm": "button-12mm-red", "Push button with cap": "button-6mm-black", "Button cap red": None, "Potentiometer knob": None, "Knob 10k": "potentiometer", "BC547 heat sink": None, "L7805 with heat sink": "regulator", "5 V single-channel relay module": "relay", "Arduino Nano-compatible board": "nano", "Arduino Nano 33 IoT": "nano-33-iot",
                "LilyGO T-Display-S3 Touch": "lilygo-t-display-s3-touch", "T-Display-S3 1.9 inch, non-touch": "lilygo-t-display-s3-basic",
                "Seeed Studio XIAO ESP32-C3": "xiao-esp32-c3", "Green LED 5mm": "led-green", "OLED 0.91 inch 128x32 SSD1306": "ssd1306-128x32", "NeoPixel ring, 24 × WS2812B": "neopixel-ring-24", "220 Ω ¼ W resistor": "resistor",
                "LCD 1602 with I2C backpack": "lcd1602-i2c-blue", "Arduino Nano Every": "nano-every", "Arduino Nano R4 with headers": "nano-r4", "Digispark Kickstarter ATTINY85 USB development board": "digispark", "Pro Micro 5V": None, "Arduino Uno proto shield": None, "Button battery CR2032": None, "LiPo battery 3.7V 1200mAh JST PH connector": "battery-LiPo", "9V battery": "battery-9V", "LiPo battery connector": None, "LiPo fuel gauge MAX17048": None, "LED driver TLC5940": None, "Photoresistor 5mm": None,
                "2-channel relay module": None, "Ceramic capacitor 100nF": "capacitor-ceramic", "2N2222 NPN transistor": "transistor", "IRLZ44N logic level MOSFET": "mosfet", "LM358P dual op-amp DIP-8": "lm358-LM358", "SN74HC08N quad AND gate": "74hc00-74HC08", "74AHCT125 - Quad Level-Shifter (3V to 5V)": "74ahct125-74AHCT125", "SN74HCT125N": "74ahct125-74HCT125", "SN74HC125N": None, "SN74HC595N": "74hc595", "SN74HC595DR": None, "LM2904N": None, "TL082CP": None, "RC4558P dual op-amp": None, "TLC555CP": None, "NE555P": "ne555", "IC 555 timer": "ne555", "74HC 595 shift register": "74hc595", "1N4002": "diode-1N4007", "Phototransistor TEPT5600 5mm": "phototransistor", "IR phototransistor, black": None, "74HC14D SOIC-14": None, "SRD-05VDC-SL-C relay 5V": "bare-relay", "Solid state relay SSR-25DA": None, "Trimmer potentiometer 10k": "trimmer-3362P", "3296W-1-103 trimpot": "trimmer-3296W", "Trimmer capacitor 30pF": None, "LM358 microphone amplifier module": None, "MCP6002-I/P": "lm358-MCP6002", "L7805CV voltage regulator 5V": "regulator", "LM317T adjustable regulator": "lm317", "LM317 buck converter module": None, "Voltage regulator kit 7805 7809 7812": None, "IRF520 MOSFET driver module": None, "NE555 timer IC": "ne555", "Breadboard 830 points": "breadboard-full", "Breadboard": "breadboard", "Pico Display Pack": None, "Micro servo": "sg90", "SG90": "sg90", "MG996R servo": None, "ESP32-C3 Super Mini development board": "esp32-c3-supermini", "DRV8833 motor driver": "drv8833", "N20 DC motor": "dc-motor", "TP4056 LiPo charger": "tp4056", "1N5817 Schottky diodes (20 pcs)": "diode-1N5817", "1N4001 to 1N4007 diode kit": "diode-1N4007", "1N4148 diode": "diode-1N4148", "1N4148W SOD-123 diode": None, "BZX55C3V3": "zener", "Fuse 1A glass 5x20mm": "fuse-glass", "PTC resettable fuse 500mA": "fuse-polyfuse", "Polyfuse RXEF050": "fuse-polyfuse", "Blade fuse 10A": None, "Fuse holder 5x20mm": None, "Zener diode 5.1V 1N4733A": "zener", "BZT52C3V3 zener diode SOD-123": None,
                "Raspberry Pi 4 Model B 4GB": "raspberry-pi-4", "CanaKit Raspberry Pi 5 Starter Kit": "raspberry-pi-5", "Raspberry Pi Zero 2 WH": "raspberry-pi-zero-2-w", "Raspberry Pi 5 Active Cooler": None, "Raspberry Pi 4 Case": None, "Raspberry Pi Compute Module 4": None,
                "NodeMCU Lolin V3 ESP8266 CH340": "nodemcu-V3", "NodeMCU ESP-32S Development Board": "esp32-devkitc", "LOLIN D1 mini V4.0.0": "d1-mini", "WeMos D1 R2": None, "D1 mini Relay Shield": None,
                "Arduino® Nano ESP32 with headers": "nano-esp32", "STM32F103C8T6 Blue Pill": "bluepill", "M5Stack CoreS3 ESP32S3 IoT Development Kit": "m5stack-cores3", "Spare Pico W (soldered)": "pico-w",            # with their name goes much that is another thing
                "Pico GFX Pack": None, "Badger 2040 W (Pico W Aboard)": None, "Programming the Pico - Second Edition": None, "Official micro:bit Battery Pack": None, "M5Stack ATOMS3 Lite": None, "Arduino UNO Q": None, "Adafruit Feather RP2040 with USB Type A Host": None,
                "Raspberry Pi 5 Official 27W PSU": None, "Raspberry Pi 4 Model B (Power Supply)": None, "Raspberry Pi 5 (Official 27W USB-C Power Supply)": None, "Raspberry Pi 5 | Touch Display 2": None, "Arduino Uno - Power Supply": None, "Arduino Nano, servo tester": None,           # also in brackets or behind a comma or a dash
                "Raspberry Pi 5 (8GB)": "raspberry-pi-5", "Raspberry Pi 4 Model B 4 GB (incl. power supply)": "raspberry-pi-4", "Arduino Uno R3 (includes USB cable)": "uno", "Teensy 4.1 - No Ethernet": "teensy41",
                "Raspberry Pi 2, 3, 3B+ Blox Case - Black": None, "Raspberry Pi 3A+": None, "Learn Robotics with Raspberry Pi": None,
                "Raspberry Pi 5 (PSU included)": "raspberry-pi-5", "Arduino Uno R3 (USB cable included)": "uno", "ESP32 DevKitC (USB cable included)": "esp32-devkitc", "Raspberry Pi 5 (power supply not included)": "raspberry-pi-5", "Raspberry Pi 5 (Single Board Computer)": "raspberry-pi-5",           # titles of real orders say a lot more
                "Raspberry Pi 4 Model B (4GB RAM) - Single Board Computer": "raspberry-pi-4", "Raspberry Pi 4 Model B 2019 Quad Core 64 Bit WiFi Bluetooth (4GB)": "raspberry-pi-4", "ELEGOO UNO R3 Board ATmega328P with USB Cable(Arduino-Compatible) for Arduino": "uno",
                "Vilros Raspberry Pi 3 Kit with Clear Case and 2.5A Power Supply": "raspberry-pi-3", "Element14 Raspberry Pi 3 B+ Motherboard": "raspberry-pi-3", "ACEIRMC ESP8266 ESP-12 ESP-12F NodeMcu Mini D1 Module for WeMos Lua": "d1-mini", "Raspberry Pi Pico MicroPython Learning Kit (Pico Included)": "pico",
                "Arduino Uno Starter Kit (Uno not included)": None, "Maker Pi Pico Base Development Board - Raspberry Pi Pico Not Included": None, "SparkFun Micro:bit(not Included) Breakout (with Headers)": None, "Raspberry Pi 5 kit without the computer": None,           # but a word that nobody knows can make it another thing
                "CanaKit 3.5A Raspberry Pi 4 Power Supply (USB-C)": None, "Raspberry Pi 4 Model B 8GB KIT Power Supply Charger": None, "Kitronik micro:bit Inventors Kit": None, "Pico:ed V2 - RP2040 Development Board": None, "Raspberry Pi 3 A+ Computer Board": None,
                "Arduino Uno WiFi Rev2": None, "Arduino Uno + WiFi R3 ATmega328P + ESP8266": None, "3D Printer Kit, Ramps 1.4 + Mega 2560 + 5pcs A4988 Stepper Driver": None, "for Nano V3.0 Module ATmega328P 5V 16MHz CH340G Development Board": None,
                "AITRIP 2 Pieces ESP32-CAM WiFi Board ESP32-CAM-MB Micro USB to Serial Port CH340G with OV2640 2MP Camera Module": "esp32-cam", "Songhe ESP32-CAM WiFi + Bluetooth Development Board Module ESP32 with OV2640 2MP Camera Module (3pcs)": "esp32-cam", "1PCS ESP32-CAM-MB, ESP32-CAM WiFi Bluetooth Board ESP32-CAM-MB Micro USB to Serial Port CH340G": "esp32-cam",
                "ACROBOTIC ESP32-CAM USB Programmer ESP32 CAM": None, "FREENOVE ESP32-WROVER CAM Board (Compatible with Arduino IDE), Onboard Camera Wireless": None, "Geekstory ESP32-S2 Saola -1 Dev Kit ESP32-S2 WROVER Development Board": "esp32-s2-saola-1",
                "Arduino Nano mini USB": "nano", "Arduino Nano 33": None, "Arduino Uno MAX30102": None, "NodeMCU base board": None, "Arduino Mega2560 Rev3 (CH340G), 2 pcs": "mega",
                "Adafruit BME280 I2C or SPI Temperature Humidity Pressure Sensor - STEMMA QT": "bme280-stemma-qt", "SparkFun Atmospheric Sensor Breakout - BME280 (Qwiic)": "bme280-qwiic", "Adafruit Sensirion SHT41 Temperature & Humidity Sensor - STEMMA QT / Qwiic": "sht40-stemma-qt",          # with sockets for a cable they look different
                "Monochrome 0.96\" 128x64 OLED Graphic Display - STEMMA QT": "ssd1306-stemma-qt", "Monochrome 0.91\" 128x32 I2C OLED Display - STEMMA QT / Qwiic": "ssd1306-small-stemma-qt", "Monochrome 1.3\" 128x64 OLED graphic display - STEMMA QT / Qwiic": None, "SparkFun Qwiic OLED - (1.3in., 128x64)": None,
                "ADS1115 16-Bit ADC - 4 Channel with Programmable Gain Amplifier - STEMMA QT / Qwiic": "ads1115-stemma-qt", "STEMMA QT / Qwiic JST SH 4-pin Cable - 100mm Long": None, "Adafruit VL53L0X Time of Flight Distance Sensor - ~30 to 1000mm": "vl53l0x", "VL53L0X Time-of-Flight Distance Sensor ToF Laser Range Finder 940nm Laser Detect Module": "vl53l0x",
                "STM32 Nucleo-32 development board with STM32L432KC MCU, supports Arduino connectivity": "nucleo-l432kc", "Stmicroelectronics Dev Board, Arduino/mbed Nucleo - NUCLEO-L476RG": "nucleo-l476rg",            # ST names the chip
                "Nucleo-64": None, "STM32 Nucleo-64 Development Board with STM32F103RB MCU, Supports Arduino and ST Morpho connectivity": None, "STMicroelectronics NUCLEO-F446RE STM32F446RET6 MCU STM32F4 NUCLEO Supports Arduino": None,
                "Arduino Uno R3 with USB cable and power supply": "uno"}.items():
            with self.subTest(name):
                self.assertEqual(drawings.drawing(name), picture and "/static/parts/%s.webp" % picture)
        for name, b in ((name, b) for b in boards.all().values() if b["id"] != b["chip"] for name in (b["name"], *b["aliases"])):
            with self.subTest(name):
                is_drawn = drawings.drawing(name)
                self.assertEqual(bool(is_drawn), b["id"] in TYPES)
                self.assertTrue(not is_drawn or is_drawn.startswith("/static/parts/" + b["id"]))
                self.assertEqual({**enricher.of_name(name), "interfaces": None}, {"category": "board", "mcu_family": b["chip"], "interfaces": None})         # a Heltec LoRa 32 is no radio, and a Nano ESP32 has an ESP32-S3
        self.assertEqual([enricher.of_name(name) for name in ("Raspberry Pi 4 Model B (Power Supply)", "Arduino Uno charger", "Raspberry Pi 4 with power supply", "Raspberry Pi 5 (PSU included)", "Arduino Due Power Supply", "Heat sink (Raspberry Pi 4)", "USB cable (Arduino Uno)", "Adapter (Arduino Nano)", "Adafruit ESP32-S3 TFT Feather")],
                         [{"category": "power"}, {"category": "power"}, {"category": "board"}, {"category": "board"}, {"category": "power"}, {"category": "other"}, {"category": "wiring"}, {"category": "other"}, {"category": "board", "mcu_family": "esp32-s3"}])
        for category, names in {"chip": "TLC555CP SN74HC595N CD74HC4067E HEF4017BP LM2904N RC4558P MAX232N PC817 24LC256", "power": "TC4056A TP4056 LM2940CT-5.0 XL6009", "display": "MAX7219 HD44780"}.items():
            for name in names.split():
                with self.subTest(name):
                    self.assertEqual(facts.category(name), category)           # shops often give no more than this
        wanted = {"-".join([kind, *map(str, look)]) for kind, t in TYPES.items() if not t.get("own") for look in itertools.product(*(t["settings"][s] for s in t.get("looks", ())))}
        self.assertEqual({p.stem for p in (REPO / "hardwire" / "static" / "parts").glob("*.webp")}, wanted, "scripts/pictures.mjs makes them")
        busy = json.dumps({"error": {"info": "Search is currently too busy. Please try again later."}}).encode()           # Wikimedia says that with the status 200
        servo = json.dumps({"query": {"pages": [{"title": "Servo", "fullurl": "https://en.wikipedia.org/wiki/Servo", "thumbnail": {"source": "https://wiki.example/servo.jpg"}}]}}).encode()
        with mock.patch.object(enricher, "ask", lambda url, *_: (servo if "titles=Servo" in url else b'{"query": {}}' if "en.wikipedia" in url else busy, url)):
            self.assertEqual(enricher.in_wikipedia("Servo motor")["images"], ["https://wiki.example/servo.jpg"])
            for name in ("KY-040 rotary encoder", "MG996R servo"):
                with self.assertRaises(enricher.Later):         # and not "there is none", and no photo of just any servo
                    enricher.in_wikipedia(name)
        # Much else has the number of a part, too. Its title or a category says whether it is electronics, and the photo has to be of that number: an LM337 has other pins than an LM317
        pages = {"en": [("Boeing 777", "Twinjets"), ("2SB649", "Bipolar transistors")], "commons": [("File:Baden-Baden-B772-Lilienmattstr.jpg", "Houses in Lilienmattstra\u00dfe (Baden-Baden)"), ("File:Nokia B772 - LM358 on motherboard.jpg", "Integrated circuits|Disassembled Nokia B772"), ("File:SGS B772.jpg", "Bipolar transistors")]}
        photo = {"imageinfo": [{"thumburl": "https://wiki.example/b772.jpg", "mime": "image/jpeg", "descriptionurl": "https://wiki.example/b772"}], "thumbnail": {"source": "https://wiki.example/plane.jpg"}, "pageimage": "Plane.jpg", "fullurl": "https://wiki.example/777"}
        said = lambda url, *_: (json.dumps({"query": {"pages": [{**photo, "title": title, "index": i, "categories": [{"title": "Category:" + one} for one in category.split("|")]} for i, (title, category) in enumerate(pages[url.split("/")[2].split(".")[0]])]}}).encode(), url)
        with mock.patch.object(enricher, "ask", said):
            self.assertEqual(enricher.in_wikipedia("B772")["title"], "SGS B772.jpg, Wikimedia Commons")
            pages["commons"].pop()
            self.assertEqual([enricher.in_wikipedia(name) is None for name in ("Transistor B772", "Transistor")], [True, False])           # on the photo of any transistor is another number
            photo["pageimage"] = "B772_front.jpg"                  # the name of the picture can say it, too
            self.assertEqual(enricher.in_wikipedia("B772")["title"], "2SB649, Wikipedia")
            with mock.patch.object(enricher, "in_shops", lambda *_: None):
                self.assertEqual([LOOK_UP("B772", None, drawn) is None for drawn in (False, True)], [False, True])           # the picture of Hardwire is no worse
        product, asked = {"title": "KY-040 Rotary Encoder", "url": "/products/ky-040", "image": "https://shop.example/ky.jpg"}, []

        def shops(url, *_):         # one turns programs away, one answers with a page for people. The next one still gets asked
            asked.append(url)
            if len(asked) == 1:
                raise Refused("not_found", "403 Forbidden", 404)
            return b"<html>One moment, please" if len(asked) == 2 else json.dumps({"resources": {"results": {"products": [product]}}}).encode(), url
        with mock.patch.object(enricher, "ask", shops):
            self.assertEqual(enricher.in_shops("KY-040 rotary encoder", False)["images"], [product["image"]])
        titles = ["AMS1117 3.3V power supply module for Raspberry Pi", "12V 2A Power Supply with 2.1mm Barrel Jack", "Pololu Basic SPDT Relay Carrier with 5VDC Relay (Assembled)", "Small Lock-style Solenoid 6VDC @ 600mAh with 2-pin JST", "Small Lock-style Solenoid - 12VDC @ 350mAh with 2-pin JST", "DC Motor + Stepper FeatherWing", "Round display with GC9A01",
                  "24VAC Transformer", "Power supply 18VAC to 5VDC", "Level shifter 3.3V to 5V",
                  "MB102 Breadboard Power Supply Adapter Power Supply Module 3.3V/5V", "DC-DC Adjustable Voltage Step Down Module LM2596S", "TowerPro Servo Motor - MG996R (Metal Gear)", "Voltage Converter XL4015 DC-DC Step Down Module 5A 8V-36V to 1.25V-32V", "HT7333 module, 5V to 3.3V"]
        offer = json.dumps({"resources": {"results": {"products": [{"title": title, "url": "/products/%d" % i} for i, title in enumerate(titles)]}}}).encode()
        with mock.patch.object(enricher, "ask", lambda url, *_: (offer, url)):           # who follows the link buys that, so the volts have to be the same
            for name, right in {"Power supply 12V": 1, "Power supply 12 VDC, 3 A": 1, "Power supply 9V": None, "Power supply 9-12V": None, "Fan 5VDC": None, "Small lock-style solenoid 12 V": 4, "DC motor": None, "GC9A01": 6,
                                "Power supply 12VDC": 1, "12VAC power supply": None, "12V AC lock-style solenoid": None, "Transformer 24 VAC": 7, "Transformer 24V": None, "Power supply 18VAC": None, "Power supply 18V": None, "Level shifter 5V 3.3V": 9,
                                "AMS1117 5V power supply module": None, "AMS1117 5V regulator module": None, "AMS1117 3.3V power supply module": 0, "MB102 5V power supply module": 10, "LM2596 5V buck converter": 11, "MG996R 6V servo": 12, "XL4015 5V buck converter": 13, "HT7333 5V module": None, "HT7333 3.3V module": 14}.items():           # with a number only other volts count
                with self.subTest(name):
                    found = enricher.in_shops(name, drawings.drawing(name) is not None)
                    self.assertEqual(found and titles.index(found["title"].rpartition(", ")[0]), right)

    def test_turned_off_no_name_leaves(self):
        run, sent, asked, answered = self.app.run, [], threading.Event(), threading.Event()
        own = "https://mine.example/photo.png"

        def fetch(url, limit, seconds=15):
            """In place of the only function that opens a connection. The first shop takes its time."""
            sent.append(url)
            asked.set()
            answered.wait(10)
            if url == own:
                return png(3), url
            raise enricher.Later("no answer")

        def settled():
            for _ in range(1000):
                if not self.app.inventory.db.read("SELECT 1 FROM parts WHERE enrichment_status = 'wanted' UNION ALL SELECT 1 FROM part_list_items WHERE enrichment_status = 'wanted'"):
                    return
                time.sleep(0.01)
            self.fail("the look-up does not come to an end")
        with mock.patch.object(enricher, "look_up", LOOK_UP), mock.patch.object(enricher, "fetch", fetch), mock.patch.object(enricher, "PAUSE", 0):
            id = run("inventory_upsert", parts=[{"name": "BME280"}])["parts"][0]["id"]
            self.assertTrue(asked.wait(10))
            self.assertIn("bme280", sent[0])
            run("inventory_upsert", parts=[{"name": "SGP40"}])                  # waits for its turn
            self.app.look_up = False
            answered.set()                                                      # from here on: not even the next shop for the first one
            said = run("inventory_upsert", parts=[{"name": "BMP388", "url": "https://shop.example/bmp388", "image_url": own}, {"id": id, "name": "SCD41"}], look_up=True)
            self.assertEqual([p["field"] for p in said["problems"]], ["look_up"])
            run("list_save", name="Robot", items=[{"name": "VL53L0X"}])
            settled()
            self.assertEqual(sent[1:], [own])                                   # a picture that somebody gave the address of
            self.app.look_up = True                                             # on again, without a restart
            run("inventory_upsert", parts=[{"id": id}], look_up=True)
            settled()
            self.assertIn("scd41", " ".join(sent[2:]))

    def test_search_and_lists_find_the_same_thing(self):
        run = self.app.run
        run("inventory_upsert", parts=[
            {"name": "Adafruit BME280 I2C or SPI Temperature Humidity Pressure Sensor", "qty": 2, "voltage_v": "3.3-5"}, {"name": "ESP32-S3-DevKitC-1 N16R8"}, {"name": "DHT22", "voltage_v": "3.3-6"},
            {"name": "HC-SR04", "voltage_v": "5"}, {"name": "SG90 servo", "qty": 3, "status": "ordered"}, {"name": "1/4 W resistor, 10k", "qty": 100}])

        def names(**how):
            return [p["name"].split()[0] for p in run("inventory_search", **how)["parts"]]
        for query, want in (("esp32s3", "ESP32-S3-DevKitC-1"), ("ESP32-S3 DevKitC-1", "ESP32-S3-DevKitC-1"), ("Resistor 10k", "1/4"), ("dht 22", "DHT22"), ("hcsr04", "HC-SR04"), ("humidity sensors", "Adafruit"), ("280", "Adafruit")):
            with self.subTest(query):
                self.assertEqual(names(query=query), [want])
        self.assertEqual((names(voltage=3.3), names(interface="SPI"), names(category="actuator")), (["Adafruit", "DHT22"], ["Adafruit"], ["SG90"]))
        found = run("inventory_search", query="waterproof humidity sensor")
        self.assertEqual((found["total"], found["parts"], found["similar"][0]["name"][:15]), (0, [], "Adafruit BME280"))
        self.assertEqual(run("inventory_search", query='"unclosed (AND* NEAR')["total"], 0)        # not a query language

        items = run("list_save", name="Weather station", items=[{"name": n, "qty_needed": q} for n, q in (("BME280 module", 1), ("BME280 module", 2), ("SG90 servo", 4), ("10k resistor", 5), ("BMP388", 1), ("ESP32-S3 DevKitC-1", 1))])["list"]["items"]
        self.assertEqual([(i["have"], i["ordered"], i["missing"]) for i in items], [(2, 0, 0), (1, 0, 1), (0, 3, 1), (100, 0, 0), (0, 0, 1), (1, 0, 0)])
        run("inventory_upsert", parts=[{"name": "LED assortment, 100 pcs"}])
        leds, = run("inventory_search", query="assortment")["parts"]
        light = run("list_save", name="Traffic light", items=[{"name": "LED " + color, "qty_needed": 3, "part": leds["id"]} for color in ("red", "green")])["list"]       # nobody counts what is left in a pack
        self.assertEqual((leds["pack"], light["ready"], [(i["have"], i["missing"], i["pack"], i["drawing"]) for i in light["items"]]), (True, 2, [(1, 0, True, "/static/parts/led-%s.webp" % color) for color in ("red", "green")]))
        bought, = run("list_save", name="To buy", kind="shopping_list", items=[{"name": "BME280 module", "qty_needed": 1}])["list"]["items"]
        self.assertEqual((bought["have"], bought["missing"]), (2, 1))           # there are two, and one more is wanted
        wrong = self.refused("invalid_arguments", "inventory_upsert", parts=[{"name": "New"}, {"name": "DHT22", "add": -2}, {"id": 999}])
        self.assertEqual([p["field"] for p in wrong["problems"]], ["parts.1.add", "parts.2.id"])
        self.assertEqual(run("inventory_search", query="new")["total"], 0)           # all or nothing

    @unittest.skipUnless(shutil.which("node"), "needs Node.js")
    def test_the_guide_and_its_saved_list_say_the_same(self):
        """Which of the user's parts can be the one that a plan needs? Not one that would get too hot, has other volts, another value or no legs, whoever asks and whoever has chosen it. And what somebody buys later counts at once if it fits"""
        rows = (                # what the plan needs, and for each of the user's parts: does the plan name it, and what do both say then? None: it fits
            ({"type": "supply", "volts": 12}, (("Power supply 48V", False, ""), ("Power supply 48V", True, "has 48 V"), ("12V 2A power supply", False, None), ("Lab power supply 30V", False, None), ("Power supply", False, None),
                                                ("Power supply 12V AC", False, ""), ("AC/AC power supply 12V 2A", False, ""), ("AC-AC adapter 12V", True, "gives 12 V AC"), ("Power supply 230V AC", False, None),
                                                ("Power supply 120V AC output", False, ""), ("Power supply 120V AC output", True, "gives 120 V AC"), ("12V/24V AC output supply", True, "gives 12 V AC"), ("Power supply 24V AC input", True, None), ("12V AC adapter", True, None), ("AC-DC power supply 12V", False, None))),
            # a converter with a word for what comes out has those volts, and no others
            ({"type": "supply", "volts": 5}, (("Step-up power supply module, 12V output", False, ""), ("Step-up power supply module, 12V output", True, "has 12 V"), ("LM3671 3.3V Buck Converter Breakout - 3.3V Output 600mA Max", True, "has 3.3 V"),
                                               ("Step-down power supply module, output 5V", False, None), ("MT3608 step-up power supply module, MAX output 28V 2A", False, None), ("XL6009 step-up power supply module, input 3V to 32V, output 5V to 35V", False, None), ("Step-down power supply module 5V", False, None))),
            # an inverter gives AC, and what can also give AC or more than 60 V only counts for what it calls DC
            ({"type": "supply", "volts": 12}, (("Inverter power supply 12V to 220V 500W", False, ""), ("Inverter power supply 12V to 220V 500W", True, "gives AC"), ("Power inverter 300W 12V to 110V", True, "gives AC"), ("12V inverter 110V AC output", True, "gives AC"), ("12V car inverter 300W", True, "gives AC"),
                                                ("AC variable power supply 0-130V", False, ""), ("AC variable power supply 0-130V", True, "gives 0 to 130 V"), ("AC power supply 12V or 24V, transformer", False, ""), ("AC power supply 12V or 24V, transformer", True, "gives AC"),
                                                ("Power supply AC output: 120V or 12V", False, ""), ("Power supply AC output: 120V or 12V", True, "gives 120 V AC"), ("Power supply AC output 120V, 12V", False, ""), ("Power supply AC output 120V, 12V", True, "gives 120 V AC"),
                                                *((name, True, None) for name in ("12V DC power supply; 12V 2A Power Supply with 2.1mm Barrel Jack; AC/DC adapter 12V 2A; AC to DC 12V 5A power supply; AC 100-240V to DC 12V 2A adapter; AC adapter 12V 1A; 120V AC input power supply 12V; "
                                                                                  "Power supply, input 100-240V AC, output 12V DC; Mean Well LRS-50-12 12V; LED driver 12V 30W; AC 110V/220V to DC 12V switching power supply; 12V DC wall wart; Power station 230V AC output, 12V DC output; "
                                                                                  "Isolated converter, 1000 VDC isolated, 24V input, 12V output").split("; ")))),
            ({"type": "regulator", "size": "IN GND OUT", "volts": 3.3}, (("Voltage regulator L7812", True, "has 12 V"), ("Voltage regulator L7812", False, ""))), ({"type": "zener", "volts": 3.3}, (("Zener diode 12V", True, "has 12 V"),)),
            ({"type": "regulator", "size": "L7805"}, (("Voltage regulator L7805CDT-TR", False, ""), ("Voltage regulator L7805CDT-TR", True, "has no legs"), ("L7805CV", False, None), ("LM7805CT", False, None))),
            ({"type": "diode", "size": "1N4148"}, (("1N4148W", False, ""), ("1N4148W", True, "has no legs"), ("1N4148TR", False, None))), ({"type": "diode", "size": "1N4007"}, (("1N4001", False, ""), ("1N4001", True, None), ("1N4007S", True, None))),
            ({"type": "resistor", "value": "100"}, (("Resistor 100k", False, ""), ("Resistor 100k", True, "has 100k"), ("100 ohm resistor 1/4W", False, None), ("Resistor kit 10 ohm to 1M, 600 pcs", False, None), ("Resistor 100 0805", False, ""), ("Resistor 0.1 k\u03a9", False, None), ("Resistor", False, ""))),
            # what is sold for a part is none, but it can come with one. And 4xAA are four cells in a holder
            ({"type": "battery", "size": "18650"}, (("18650 battery holder", False, ""), ("Charger for 18650 battery", False, ""), ("18650 battery with holder", False, None))), ({"type": "battery", "size": "4xAA"}, (("4xAA battery holder", False, None), ("4xAAA battery holder", False, ""))),
            ({"type": "battery", "size": "LiPo"}, (("LiPo battery charger", False, ""), ("UPS module with LiPo battery", False, ""), ("LiPo battery 500mAh - JST connector", False, None))), ({"type": "breadboard"}, (("Breadboard power supply", False, ""), ("Breadboard with power supply", False, None))),
            ({"type": "button"}, (("Button cell CR2032", False, ""), ("Push button with cap", False, None))), ({"type": "potentiometer", "value": "10k"}, (("Potentiometer knob", False, ""), ("Knob 10k", False, None))),
            ({"type": "resistor", "value": "4.7k"}, (("Resistor 4K7 5%", False, None), ("Resistor 4R7", False, ""))), ({"type": "capacitor", "value": "10uF"}, (("Electrolytic capacitor 10\u00b5F 25V", False, None), ("Electrolytic capacitor 10nF", False, ""))),
            ({"type": "capacitor-ceramic", "value": "100nF"}, (("Ceramic capacitor 104", False, None), ("Ceramic capacitor 103", False, ""))), ({"type": "zener", "volts": 5.1}, (("Zener diode 5V1", False, None), ("Zener diode 12V", False, ""), ("Zener diode", False, ""))),
            ({"type": "resistor", "value": "100", "name": "2W"}, (("Resistor 100 ohms 1/4 W", True, "only takes 0.25 W"), ("Resistor 100 ohms 1/4 W", False, ""), ("Resistor 100 ohms", False, ""), ("Resistor 100 ohms", True, None), ("Resistor 100 ohms 3 W", False, None))),
            ({"type": "fuse", "value": "500mA"}, (("Fuse 10A", True, "has 10A"), ("Glass fuse 0.5A", True, None), ("Glass fuse 0.5A", False, None), ("Fuse", False, ""))), ({"type": "potentiometer", "value": "10k"}, (("Potentiometer 1M", False, ""), ("Potentiometer B10K", False, None))), ({"type": "led", "color": "red"}, (("LED green", False, ""), ("LED green", True, None))))
        plan, _ = wiring.complete({"schema": "hardwire-wiring/1", "parts": [{"id": "p%d" % i, **part} for i, (part, _) in enumerate(rows)], "wires": []})
        script = "const { lineFor, partsList } = await import(process.argv[1]); console.log(JSON.stringify(partsList(JSON.parse(process.argv[2]).parts.map((part) => lineFor(part)))))"
        ran = subprocess.run(["node", "--input-type=module", "-e", script, (REPO / "hardwire" / "static" / "build_guide.js").as_uri(), json.dumps(plan)], capture_output=True, text=True, check=True)
        photo = self.app.media.add(png(1), "photo.png")["id"]
        for item, (mine, chosen, wrong) in [(item, one) for item, (_, some) in zip(json.loads(ran.stdout), rows, strict=True) for one in some]:
            with self.subTest(item["name"], mine=mine, chosen=chosen):
                guide = lambda item: inventory.ROUTES["POST /api/inventory/count"](types.SimpleNamespace(app=self.app, body={"items": [item]}))["items"][0]
                part, = self.app.run("inventory_upsert", parts=[{"name": mine, "qty": 0, "category": "other"}])["parts"]
                item = {**item, "part": part["id"]} if chosen else item
                saved = self.app.run("list_save", name="Build", items=[item])["list"]
                self.assertEqual((saved["ready"], guide(item)["have"]), (0, 0))
                self.app.run("inventory_upsert", parts=[{"id": part["id"], "qty": 3, "url": "https://shop.example/it", "datasheet_url": "https://shop.example/it.pdf", "image": photo}])
                line, now = self.app.run("list_show", list=saved["id"])["list"]["items"][0], guide(item)
                # the one that can't be it doesn't say where to buy what is missing, nor how that looks
                self.assertEqual([(one["have"], one.get("wrong", ""), [what in one for what in ("url", "datasheet_url", "image")]) for one in (line, now)], [(3, "", [True] * 3) if wrong is None else (0, wrong, [False] * 3)] * 2)
                self.assertEqual(("need" in line, "need" in now, line.get("drawing")), (False, True, None if wrong is None else item["need"]["drawing"]))           # an agent has the plan
                if wrong == "only takes 0.25 W":            # then another one that fits takes its place
                    strong, = self.app.run("inventory_upsert", parts=[{"name": "Resistor 100 ohms 3 W", "qty": 2}])["parts"]
                    self.assertEqual([(one["part"], one["have"], one.get("wrong")) for one in (self.app.run("list_show", list=saved["id"])["list"]["items"][0], guide(item))], [(strong["id"], 2, None)] * 2)
                    self.app.run("inventory_remove", parts=[strong["id"]])
                self.app.run("inventory_remove", parts=[part["id"]])
                self.assertEqual(self.app.run("list_save", name="Again", items=[item])["list"]["items"][0]["part"], None)         # the plan doesn't know that it was deleted
        for plugs, right in ((2, "Qwiic Cable - 100mm"), (1, "Qwiic Cable - Breadboard Jumper (4-pin)")):           # two sockets need one with a plug at each end, and a usual sensor one with loose ends
            need, mine = {"name": "Qwiic cable", "need": {"queries": ["qwiic cable", "stemma qt cable"], "plugs": plugs}}, []
            for name in ("Qwiic Cable - 100mm", "Qwiic Cable - Breadboard Jumper (4-pin)", "Qwiic Cable - Grove Adapter", "STEMMA QT / Qwiic JST SH 4-pin to Premium Male Headers Cable", "STEMMA QT / Qwiic JST SH 4-pin Cable - 50mm"):
                part, = self.app.run("inventory_upsert", parts=[{"name": name, "qty": 1}])["parts"]
                mine += [name] * bool(self.app.run("list_save", name="Row", items=[need])["list"]["items"][0]["have"])
                self.app.run("inventory_remove", parts=[part["id"]])
            self.assertEqual((mine[0], len(mine)), (right, 2))
        odd, = self.app.run("list_save", name="Odd", items=[{"name": "Odd", "need": {"queries": ['"', "AND ("], "kits": ["(", "*"], "type": "no such type", "volts": -1, "color": "["}}])["list"]["items"]
        self.assertEqual((odd["have"], odd["missing"]), (0, 1))
        with self.assertRaises(AssertionError):             # only a picture of Hardwire, none of somebody who wants to know when the page shows it
            self.app.run("list_save", name="Odd", items=[{"name": "Odd", "need": {"queries": [], "drawing": "https://shop.example/static/parts/led.webp"}}])

    def test_a_list_from_an_older_version(self):
        """It stays as it is, and a line finds its part by the name. So does one of a build guide that somebody has given another name"""
        folder = pathlib.Path(tempfile.mkdtemp(prefix="hardwire-test-"))
        self.addCleanup(shutil.rmtree, folder)
        with contextlib.closing(sqlite3.connect(folder / "inventory.sqlite3")) as db:
            db.executescript(inventory.TABLES.replace(", need_json TEXT", "") + "INSERT INTO part_lists VALUES (1, 'Lamp', 'project_bom', '', 'user', NULL, 1, 1); INSERT INTO part_list_items (list_id, item_name, key, qty_needed) VALUES (1, 'Power supply', 'power supply', 1);")
        app = App(folder)
        self.addCleanup(lambda: inventory.stop(app))
        app.run("inventory_upsert", parts=[{"name": "Power supply 48V", "qty": 2}])
        self.assertEqual([(line["name"], line["have"]) for line in app.run("list_show", list=1)["list"]["items"]], [("Power supply", 2)])
        line, = app.run("list_save", list=1, items=[{"name": "Power supply, 12 V", "need": {"type": "supply", "volts": 12, "queries": ["Power supply"]}}])["list"]["items"]
        renamed, = app.run("list_save", list=1, items=[{"id": line["id"], "name": "Power supply 48V"}])["list"]["items"]
        self.assertEqual((line["have"], renamed["have"]), (0, 1))            # the first line takes the other one

    def test_exports_with_and_without_pictures(self):
        run, picture = self.app.run, png(7)
        image = self.app.media.add(picture)["id"]
        run("inventory_upsert", parts=[
            {"name": "BME280 <b>|sensor", "qty": 2, "voltage_v": "1.8-5", "interfaces": ["I2C", "SPI"], "specs": {"Range": "-40 to 85 °C"}, "pinout": {"VIN": "3 to 5 V"}, "image": image, "source_notes": "Box 3"},
            {"name": "=HYPERLINK(1)", "status": "broken", "url": "https://shop.example/a?b=1&c=2"},
            {"name": "Potentiometer 10k"}])   # no photo, but Hardwire has a picture of its own
        run("list_save", name="Robot", items=[{"name": "BME280"}, {"name": "Wheel", "qty_needed": 2}])
        for format in ("csv", "md", "html"):
            for images in (True, False):
                with self.subTest(format=format, images=images):
                    made = run("list_export", format=format, images=images)
                    text = pathlib.Path(made["file"]).read_text(encoding="utf-8-sig")
                    self.assertIn("°C", text)
                    self.assertEqual((made["images"], *("data:image/%s;base64," % kind in text for kind in ("png", "webp"))), (2 * (images and format != "html"), *[images and format == "html"] * 2))
                    self.assertEqual("<b>" in text, format == "csv")
                    if made["images"]:
                        path = next(self.app.folder.glob("my-parts-*-pictures/*.png"))
                        self.assertEqual(path.read_bytes(), picture)
                        self.assertIn(path.name, text)
                    self.assertIn("Wheel", pathlib.Path(run("list_export", list=1, format=format, images=images)["file"]).read_text(encoding="utf-8"))
                    r = types.SimpleNamespace(app=self.app, query={"format": format, "images": str(int(images))})
                    self.assertEqual(inventory.download_export(r).name.rpartition(".")[2], "zip" if images and format != "html" else format)
        # a list description stays one plain paragraph in Markdown, however it starts
        export = inventory.inventory_export
        rows = [{"id": 1, "name": "Wheel", "qty_needed": 2, "have": 0, "ordered": 0, "missing": 2, "checked": False}]
        def markdown(about):
            return export.to_markdown("Robot", "Shopping list", about, rows, {}, True)
        self.assertIn("\n\nParts for the bench. # Not a real heading \\[click](https://example.com)\n\n|", markdown("Parts for the bench.\n# Not a real heading\n[click](https://example.com)"))
        for about, kept in (("# Heading", "\\# Heading"), ("> quote", "\\> quote"), ("- item", "\\- item"), ("+ item", "\\+ item"), ("* item", "\\* item"),
                            ("1. item", "1\\. item"), ("2) item", "2\\) item"), ("Parts for the bench.", "Parts for the bench.")):
            with self.subTest(about=about):
                self.assertIn("\n\n" + kept + "\n\n|", markdown(about))
        self.assertEqual(markdown(" \n\t "), markdown(""))
        self.assertEqual(markdown(None), markdown(""))
        self.assertIn("&lt;script>alert(1)&lt;/script>", markdown("<script>alert(1)</script>"))
        self.assertIn("\\| a \\| b \\|", markdown("| a | b |"))
        self.assertIn("!\\[alt](https://example.com/x.png)", markdown("![alt](https://example.com/x.png)"))
        self.assertIn("<p># Heading</p>", export.to_html("Robot", "Shopping list", "# Heading", rows, {}, True))
        self.assertNotIn("# Heading", export.to_csv("Robot", "Shopping list", "# Heading", rows, {}, True))
        # a CSV can go into another Hardwire and nothing is lost
        with tempfile.TemporaryDirectory() as folder:
            other = App(folder)
            shutil.copy(next(self.app.folder.glob("my-parts-*.csv")), other.folder / "parts.csv")
            other.run("inventory_import", file="parts.csv", add=True)
            kept = ("name", "qty", "category", "status", "voltage_v", "interfaces", "specs", "pinout", "url")
            self.assertEqual(*[[[p[k] for k in kept] for p in a.run("inventory_search", full=True)["parts"]] for a in (self.app, other)])
            inventory.stop(other)

    @unittest.skipUnless(shutil.which("node"), "needs node")
    def test_the_page_is_valid_javascript(self):
        subprocess.run(["node", "--check", str(REPO / "hardwire" / "static" / "explorer.js")], check=True)


if __name__ == "__main__":
    if sys.argv[1:2] == ["another process"]:
        another_process(sys.argv[2])
    else:
        unittest.main()
