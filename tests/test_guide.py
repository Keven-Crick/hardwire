#!/usr/bin/env python3
"""A build guide as one file: what goes into it, and the way back. python3 tests/test_guide.py needs no board and no network, and Node.js for the packer, see test_guide.mjs."""
import base64
import contextlib
import io
import json
import pathlib
import re
import struct
import subprocess
import sys
import tempfile
import unittest
from unittest import mock

ROOT = pathlib.Path(__file__).resolve().parents[1]
sys.path[:0] = [str(ROOT), str(ROOT / "tests")]
import test_core  # noqa: E402
from hardwire import guide, headless_render, schematic, wiring  # noqa: E402
from hardwire.contract import Refused  # noqa: E402
from hardwire.server import App  # noqa: E402

LAMP = "* Lamp & </script>\nV1 VCC 0 5\nF1 VCC B FUSE\nR1 B A 330\nD1 A 0 LED red\n"                # nobody says at how many amps its fuse blows
STL = b"a box".ljust(80) + struct.pack("<I", 2) + b"".join(struct.pack("<12fH", 0, 0, 1, *corners, 0) for corners in ((0, 0, 0, 10, 0, 0, 0, 20, 5), (10, 0, 0, 10, 20, 5, 0, 20, 5)))


def lamp(**more):
    """What the page would put into a file for this lamp"""
    plan = schematic.plan("lamp.cir", lambda _: LAMP)["wiring"]
    plan["parts"].append({"id": "gas", "type": "module", "name": "MQ-2", "pins": ["VCC power", "GND ground"], "model": "./models/Kevin's #1 (50%).stl", "item": 7})
    address = lambda data: "data:model/stl;base64," + base64.b64encode(data).decode()
    return {"format": "hardwire-guide", "version": 1, "id": "0123456789abcdef", "made_with": "1.3.0", "wiring": plan, "catalog": {"types": {}}, "steps": [], "bom": [], "review": {"problems": []},
            "assets": {"pictures": {}, "files": {"models/Kevin's #1 (50%).stl": address(STL)}}, **more}


def file(data, around=(b"<p>", b"</p>")):
    return around[0] + guide.OPENS + json.dumps(data).replace("<", "\\u003c").encode() + guide.CLOSES + around[1]


class Guide(unittest.TestCase):
    def setUp(self):
        self.folder = pathlib.Path(self.enterContext(tempfile.TemporaryDirectory())).resolve()

    def there(self):
        return {path.relative_to(self.folder).as_posix(): path.read_bytes() for path in self.folder.rglob("*") if path.is_file()}

    def test_way_back(self):
        """The plan comes back as it was, from a file that our packer has made. With what is unresolved in it, without what only concerns the other user, and with its files in a folder of their own"""
        made, whole = self.folder / "lamp.hardwire.html", lamp(firmware=[{"name": "src/main.cpp", "text": "// </script>\nint x;\n"}], schematic=[{"name": "lamp.cir", "text": LAMP}])
        (self.folder / "guide.json").write_text(json.dumps(whole), encoding="utf-8")
        subprocess.run(["node", str(ROOT / "tests" / "test_guide.mjs"), str(self.folder / "guide.json"), str(made)], check=True, stdout=subprocess.DEVNULL)
        data = made.read_bytes()
        for path in (made, self.folder / "guide.json"):
            path.unlink()
        r = guide.take(self.folder, "lamp.hardwire.html", data)
        self.assertEqual(set(self.there()), {"wiring.json", "lamp-script-guide/src/main.cpp", "lamp-script-guide/lamp.cir", "lamp-script-guide/models/Kevin's #1 (50%).stl"})
        self.assertEqual(self.there()["lamp-script-guide/src/main.cpp"], b"// </script>\nint x;\n")
        plan, problems = wiring.read(self.folder / wiring.FILE)
        self.assertEqual(r["wiring"], plan)
        self.assertEqual(next(({k: v for k, v in p.items() if k in ("item", "model")}, p["model_mm"]["size"]) for p in plan["parts"] if p["id"] == "gas"), ({"model": "lamp-script-guide/models/Kevin's #1 (50%).stl"}, [10, 20, 5]))
        before, _ = wiring.complete(whole["wiring"])
        plain = lambda some: [{k: v for k, v in row.items() if k not in ("item", "model", "model_mm")} for row in some["parts"]]
        self.assertEqual((plain(plan), plan["wires"], plan["title"], plan["unresolved"]), (plain(before), before["wires"], before["title"], before["unresolved"]))
        self.assertEqual(sorted(p["message"] for p in problems), sorted(p["message"] for p in wiring.check(before)))
        self.assertEqual([item.get("unresolved", False) for item in r["review_items"]], [True, False, False])
        self.assertIn("Somebody else wrote it, so read it", r["review_items"][1]["message"])
        self.assertNotIn("blows", str(r["problems"]))            # that is open, and no mistake in the circuit
        guide.take(self.folder, "again.html", data)               # a second time it replaces nothing of the first
        self.assertIn("lamp-script-guide-2/src/main.cpp", self.there())

    def test_what_goes_in_comes_back(self):
        """Under the same name, also if that ends in capital letters. A file that wouldn't come back isn't offered: with it nobody could open the whole guide in Hardwire"""
        project, taken = self.folder / "project", self.folder / "taken"
        texts = {"Blink.CPP": "int x;\n", "LAMP.CIR": LAMP, "Old.Ino": "int y;\n", "start.S": "nop\n"}
        for name, text in {**texts, "large.h": "/" * 1000001, "%s/%s.c" % ("a" * 150, "b" * 50): "int z;\n", "run.SH": "reboot\n"}.items():
            (project / name).parent.mkdir(parents=True, exist_ok=True)
            (project / name).write_text(text, encoding="utf-8")
        taken.mkdir()
        offered = {what: [{k: row[k] for k in ("name", "text")} for row in guide.gathered(project, what)] for what in ("firmware", "schematic")}
        whole = lamp(**offered)
        whole["assets"]["files"].update({"tex/Wood" + ending.upper(): "data:image/png;base64,AAAA" for ending in wiring.MODELS})       # what the page can get for a .gltf
        guide.take(taken, "x.html", file(whole))
        home = taken / "lamp-script-guide"
        there = {path.relative_to(home).as_posix(): path for path in home.rglob("*") if path.is_file()}
        self.assertEqual(set(there), {*texts, *whole["assets"]["files"]})
        self.assertEqual({name: there[name].read_text(encoding="utf-8") for name in texts}, texts)

    def test_case(self):
        """The case that somebody has drawn comes along, or the plan is without one"""
        whole = lamp()
        whole["wiring"]["enclosure"] = {"base": "base.stl", "parts": {"gas": [0, 0, 3]}, "pieces": {"knob": {"file": "knob.stl"}}, "wall": 3}
        guide.take(self.folder, "x.html", file(whole))
        self.assertEqual(json.loads((self.folder / wiring.FILE).read_text())["enclosure"], {})
        whole["assets"]["files"].update({"base.stl": whole["assets"]["files"]["models/Kevin's #1 (50%).stl"], "knob.stl": whole["assets"]["files"]["models/Kevin's #1 (50%).stl"]})
        guide.take(self.folder, "x.html", file(whole))
        case = json.loads((self.folder / wiring.FILE).read_text())["enclosure"]
        self.assertEqual((case["base"], case["pieces"]["knob"]["file"], case["wall"]), ("lamp-script-guide-2/base.stl", "lamp-script-guide-2/knob.stl", 3))

    def test_files_of_others(self):
        """Only the one block counts, whatever stands around it. What isn't exactly as it should be is refused, and then nothing is written at all"""
        good, text = lamp(), json.dumps(lamp()).replace("<", "\\u003c").encode()
        loud = (b"<script>alert(1)</script><script type='application/json' id='hardwire-guide'>{}</script>", b"<img src=x onerror=alert(1)>\xff\xfe")
        self.assertEqual(guide.read("x", file(good, loud)), good)
        program = lambda name, text="int x;": file(lamp(firmware=[{"name": name, "text": text}]))
        model = lambda name, data="data:model/stl;base64,AAAA": file(lamp(assets={"pictures": {}, "files": {name: data}}))
        plan = lambda change: file((lambda it: (change(it["wiring"]), it)[1])(lamp()))
        cases = {
            "none in it": (b"", b"<html></html>", text),
            "more than one": (file(good) + file(good), file(good, (guide.OPENS, b""))),
            "is damaged": (file(good)[:-20], guide.OPENS + text[:-9] + guide.CLOSES, guide.OPENS + text.replace(b'"version": 1', b'"version": NaN') + guide.CLOSES, guide.OPENS + b'{"format": "x", ' + text[1:] + guide.CLOSES,
                           guide.OPENS + b"[" * 200000 + guide.CLOSES, guide.OPENS + b"\xff" + guide.CLOSES, guide.OPENS + b"9" * 5000 + guide.CLOSES, model("a.stl", "data:model/stl;base64,AAA"), program("a.c", "\ud800"), plan(lambda it: it.update(title="\ud800"))),
            "has more than 200 entries": (file(lamp(assets={"pictures": {}, "files": {"%d.stl" % i: "data:model/stl;base64," for i in range(201)}})),),
            "must be": (guide.OPENS + b"[]" + guide.CLOSES, file(lamp(format="other")), file(lamp(version=2)), file(lamp(wiring=[]))),
            "is not a known field": (file(lamp(script="alert(1)")), plan(lambda it: it.update(run="x"))),
            "does not have the right form": (program("platformio.ini"), program("extra.sh"), program("run.js"), model("a.js"), model("a.stl", "https://example.com/a.stl"), plan(lambda it: it["parts"][0].update(id="<b>"))),
            "no file of it can be called": tuple(map(program, ("../x.c", "/x.c", "a/../../x.c", "C:x.c", "a\\x.c", ".git/x.c", "a/.x.c", "con.c", "a/NUL.h", "a /x.c", "a\n.c", "a//x.c", "what?.c", "a\u200b.c", "/".join("abcdefghi") + ".c", "\u202ecpp.c"))) + (model("../../x.stl"), file(lamp(firmware=[{"name": n, "text": ""} for n in ("a.c", "A.c")]))),
            "is not a known part": (plan(lambda it: it["parts"][0].update(type="warp-drive")),),
            "Update Hardwire": (file(lamp(made_with="99.0.0", version=2)), file((lambda it: (it["wiring"]["parts"][0].update(type="warp-drive"), it)[1])(lamp(made_with="99.0.0")))),
            "can't be used": (model("models/Kevin's #1 (50%).stl"),),                                # no such model can be measured, and by then its folder was there
        }
        for why, some in cases.items():
            for i, data in enumerate(some):
                with self.subTest(why, number=i), self.assertRaises(Refused) as e:
                    guide.take(self.folder, "x.html", data)
                self.assertIn(why, "%s %s" % (e.exception, e.exception.error.get("problems")), i)
                self.assertEqual([*self.folder.iterdir()], [], (why, i))
        whole = lamp()
        whole["wiring"]["parts"][-1].update(sim="evil.js", address="0x20", pins=["VCC power", "GND ground", "SDA i2c-sda", "SCL i2c-scl"])
        (self.folder / "evil.js").write_text("")                 # even if there is such a file
        guide.take(self.folder, "x.html", file(whole))
        self.assertNotIn("evil", (self.folder / wiring.FILE).read_text())

    def test_discreet(self):
        """Passwords, keys and names of networks go, and the program stays one. What only sounds like them stays as it is, or it wouldn't work for anybody else. All of these are as people write them"""
        gone = """const char* ssid = "***";|#define STAPSK "***"|const char* passwordAP = "***";|char auth[] = "***";|char pin[] = "***";|#define AIO_KEY "***"|config['wifi_pw'] = '***'|c = {'ssid': '***', 'password': '***', 'pin': 4}
            WiFi.begin("***", "***");|WiFi.begin(ssid.c_str(), "***");|Blynk.begin(auth, "***", "***");|wlan.connect('***', '***')|WiFi.softAP("Lamp", "***");|wm.autoConnect("Setup", "***");|client.connect("id", "***", "***");
            strcpy(config.password, "***");|if (password == "***") open();|if (server.arg("pass") == "***") open();|prefs.putString("password", "***");|http.addHeader("X-API-Key", "***");|server.authenticate("***", "***")
            esp_now_set_pmk((uint8_t *)"***");|WiFiManagerParameter pw("pw", "Password", "***", 32);|const char* tokens[] = {"***", "***"};|char* ssid = "***", *psk = "***";|String key = "***";|// WiFi password: ***|// char* ssid = "***";"""
        for line in re.split(r"\||\n\s*", gone):
            with self.subTest(line):
                real = iter(("4711", "") if "pin[]" in line else ("Get Your Own WiFi", "Enter2024!") if line[0] == "W" else ("hunter2hunter2", "Home 24"))
                self.assertEqual(guide.discreet("int a;\n" + re.sub(r"\*\*\*", lambda _: next(real), line)), ("int a;\n" + line, [2]))
        for text, left in {
            'get("https://x.org/hook?api_key=myrealkey1&mode=1");': 'get("https://x.org/hook?api_key=***&mode=1");', 'get("http://bob:pw@10.0.0.2/");': 'get("http://***@10.0.0.2/");', r'say("AT+CWJAP=\"Home\",\"hunter2\"");': 'say("AT+CWJAP=***");',
            r'post("{\"ssid\":\"Home\",\"on\":1}");': r'post("{\"ssid\":\"***\",\"on\":1}");', 'f("AIzaSyA1234567890abcdefghijklmnopqrstuvw");': 'f("***");', 'f("/hooks/Yx8kQ2mPz7LrT4vWn9BcD3fGh6JsA1eU");': 'f("/hooks/***");',
            'char* password =\n  "hunter2";': 'char* password =\n  "***";', 'WiFi.begin(\n  "Home", // 2.4 GHz\n  "hunter2"\n);': 'WiFi.begin(\n  "***", // 2.4 GHz\n  "***"\n);',
            r'k = "-----BEGIN PRIVATE KEY-----\nMIIEpAIBAAKC\nAQ==\n-----END PRIVATE KEY-----";': r'k = "-----BEGIN PRIVATE KEY-----\n***\n***\n-----END PRIVATE KEY-----";',
            'const uint8_t APPSKEY[8] PROGMEM = { 0x2B, 0x7E, 0x15, 0x16,\n 40, 0xAE, 0xD2, 0xA6 };': 'const uint8_t APPSKEY[8] PROGMEM = { 0x00, 0x00, 0x00, 0x00,\n 0x00, 0x00, 0x00, 0x00 };',
        }.items():
            with self.subTest(text):
                self.assertEqual(guide.discreet(text), (left, [i for i, (a, b) in enumerate(zip(text.split("\n"), left.split("\n")), 1) if a != b]))
        for line in re.split(r"\n\s*", r"""Serial.print("Password: ");
            Serial.println(password.length() > 0 ? "set" : "none");
            #include "OpenWeatherMapOneCall2.h"
            char* ssid = "your_ssid", *password = "", *pass = "REPLACE_WITH_YOUR_PASSWORD", *token = "YourAuthToken";
            password = getenv("CIRCUITPY_WIFI_PASSWORD") + Serial.readStringUntil('\n')
            wifi.radio.connect(secrets["ssid"], secrets["password"])
            Adafruit_MQTT_Publish light = Adafruit_MQTT_Publish(&mqtt, AIO_USERNAME "/feeds/light");
            radio.startTransmit("Hello World!"); play("spotify:track:4uLU6hMCjMI75M1A2tKUQC"); if (currentKey == "windSpeed80m") take(); compass.begin("HMC5883"); wifiClient.connect("api.example.org", 80);
            http.addHeader("Authorization", "Bearer " + token); sprintf(token, "Bearer %s", x);
            raw = ssid.encode("utf-8") + bytes(password, "utf-8")
            if (token == "LED" || strcmp(token, "OFF") == 0) led();
            const char* menu[] = {"SSID", "IP", "Exit"}; const char* ssidPath = "/ssid.txt";
            client.connect("lamp", "status/lamp", 1, true, "offline");
            #define SSID_UUID "4fafc201-1fb5-459e-8fcc-c5c9c331914b"
            char table[] = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/"; byte token_pins[] = {2, 3, 4};
            const char* ca = "-----BEGIN CERTIFICATE-----\nMQswCQYDVQQGEwJVUzEVMBMGA1UEChMMRGlnaUNlcnQgSW5jMRkwFwYDVQQLExB3\n-----END CERTIFICATE-----";"""):
            with self.subTest(line):
                self.assertEqual(guide.discreet(line), (line, []))

    def test_page_and_agent(self):
        """The two ways in, on a running copy of Hardwire, and what it offers for the way out"""
        project = self.folder / "project"
        for name, text in {"src/secrets.h": '#define PLACE "Berlin"\n', "src/main.cpp": 'char* password = "hunter2";\n// %s/x\n' % pathlib.Path.home(), "lib/other/other.cpp": "int y;", ".pio/build/z.cpp": "int z;", "lamp.cir": LAMP, "notes.txt": "mine"}.items():
            (project / name).parent.mkdir(parents=True, exist_ok=True)
            (project / name).write_text(text, encoding="utf-8")
        (project / "src" / "link.cpp").symlink_to(self.folder / "outside.cpp")
        self.enterContext(contextlib.redirect_stdout(io.StringIO()))
        app = App(self.folder / "data")
        app.start()
        page = test_core.Page(app)
        self.addCleanup(lambda: (app.close(), page.read.close(), page.sock.close()))
        page.do("PUT", "/api/agents/local", {"base_url": "http://127.0.0.1:9", "api_key": test_core.KEY})
        session = page.do("POST", "/api/sessions", {"cwd": str(project), "agent": "local"})["id"]
        page.send("open", session=session, after_seq=0)
        self.assertEqual(page.do("GET", "/api/wiring/guide?session=" + session), {"program": [{"name": "src/main.cpp", "text": 'char* password = "***";\n// ~/x\n', "hidden": [1]}, {"name": "src/secrets.h", "text": '#define PLACE "***"\n', "hidden": [1]}], "schematic": [{"name": "lamp.cir", "text": LAMP, "hidden": []}]})

        plan = schematic.plan("lamp.cir", lambda _: LAMP)["wiring"]                  # the page sends the one that goes into the file
        with mock.patch.object(headless_render, "browser", lambda: None):
            r = page.do("POST", "/api/wiring/guide/picture?session=" + session, {"plan": plan})
        self.assertEqual((r["view"], base64.b64decode(r["png"])[:8]), ("diagram", b"\x89PNG\r\n\x1a\n"))

        def send(data, more=""):
            status, _, answer = page.ask("POST", "/api/wiring/guide?session=%s&name=x.hardwire.html%s" % (session, more), data)
            return status, json.loads(answer)
        status, r = send(file(lamp()))
        self.assertEqual((status, r["review_items"][0]["part"]), (200, "F1"))
        page.wait(lambda m: m["t"] == "wiring" and m["session"] == session and m["wiring"] and any("blows" in p["message"] for p in m["problems"]))
        before = (project / wiring.FILE).read_bytes()
        self.assertEqual((send(file(lamp()))[1]["error"]["code"], send(b"<p>", "&replace=1")[1]["error"]["code"], (project / wiring.FILE).read_bytes()), ("exists", "wrong_file", before))
        self.assertEqual(send(file(lamp()), "&replace=1")[0], 200)
        (project / "shared.hardwire.html").write_bytes(file(lamp()))
        r = page.run("wiring", {"import_file": "shared.hardwire.html"}, session)
        self.assertEqual((r["path"], "saved with Hardwire 1.3.0" in r["summary"]), (str(project / wiring.FILE), True))
        self.assertIn("outside the folder", page.run("wiring", {"import_file": "../x.hardwire.html"}, session)["message"])


if __name__ == "__main__":
    unittest.main()
