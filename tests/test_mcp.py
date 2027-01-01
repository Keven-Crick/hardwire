"""hardwire mcp, as a program of somebody else uses it: over stdin and stdout, over HTTP, and beside a Hardwire that has a page.

    python3 tests/test_mcp.py

Every `hardwire mcp` here is a process of its own.

Copyright (c) 2026 Keven Crick. SPDX-License-Identifier: MIT"""
from __future__ import annotations

import base64
import contextlib
import hashlib
import http.client
import json
import os
import pathlib
import shutil
import signal
import struct
import subprocess
import sys
import tempfile
import threading
import time
import unittest
import zipfile
import zlib
from unittest import mock

ROOT = pathlib.Path(__file__).resolve().parent.parent
sys.path.insert(0, str(ROOT))

from hardwire import enricher, headless_render, mcp_server, probe      # noqa: E402
from hardwire.contract import Refused   # noqa: E402
from hardwire.server import App, Guest  # noqa: E402
from hardwire.store import Store        # noqa: E402

EXAMPLES = ROOT / "examples"
TOOLS = 2357, "b98f242003cb50d4132c5f5762ad90f70d2cc259ce09478e2861848167f0576f"        # what a model pays for at every start. Whoever changes it does so on purpose
TOKEN = "a-token-for-this-test-0123456789"
HELLO = {"protocolVersion": "2025-11-25", "capabilities": {}, "clientInfo": {"name": "claude-code", "title": "Claude Code", "version": "2"}}


def pixels(png):
    """A PNG that can be read to its end -> (width, height, how many colours are in it)"""
    assert png[:8] == b"\x89PNG\r\n\x1a\n", png[:20]
    at, parts = 8, {}
    while at < len(png):
        size, kind = struct.unpack_from(">I4s", png, at)
        data = png[at + 8:at + 8 + size]
        assert struct.unpack_from(">I", png, at + 8 + size)[0] == zlib.crc32(kind + data), kind
        parts[kind] = parts.get(kind, b"") + data
        at += 12 + size
    wide, high = struct.unpack_from(">II", parts[b"IHDR"])
    rows = zlib.decompress(parts[b"IDAT"])
    assert len(rows) == high * (wide + 1), (len(rows), wide, high)
    return wide, high, len(set(rows))


class Client:
    """A program that has started `hardwire mcp` and talks with it. Whatever comes on stdout has to be a message."""

    def __init__(self, *options, **env):
        self.p = subprocess.Popen([sys.executable, "-B", "-m", "hardwire", "mcp", *map(str, options)], cwd=ROOT, stdin=subprocess.PIPE, stdout=subprocess.PIPE, stderr=subprocess.PIPE, env={**os.environ, **env})
        self.said, self.count, self.listens = [], 0, "--http" in options
        self.listener = threading.Thread(target=lambda: self.said.extend(self.p.stderr), daemon=True)
        self.listener.start()

    def send(self, method, params=None, **more):
        self.p.stdin.write(json.dumps({"jsonrpc": "2.0", "method": method, **({} if params is None else {"params": params}), **more}).encode() + b"\n")
        self.p.stdin.flush()

    def read(self):
        line = self.p.stdout.readline()
        assert line, b"".join(self.said).decode()
        return json.loads(line)

    def ask(self, method, params=None):
        self.count += 1
        self.send(method, params, id=self.count)
        answer = self.read()
        assert answer["id"] == self.count, answer
        return answer.get("result") or answer["error"]

    def tool(self, tool, /, **arguments):
        """-> (whether it failed, its content)"""
        r = self.ask("tools/call", {"name": tool, "arguments": arguments})
        return r["isError"], r["content"]

    def run(self, name, /, **arguments):
        """-> (images, the rest as JSON)"""
        failed, content = self.tool("run", name=name, arguments=arguments)
        assert not failed, content
        return [c for c in content if c["type"] == "image"], json.loads(content[-1]["text"])

    def refused(self, name, /, **arguments):
        failed, content = self.tool("run", name=name, arguments=arguments)
        assert failed, str(content)[:300]
        return json.loads(content[0]["text"])["error"]

    def end(self):
        with contextlib.suppress(OSError):
            self.p.stdin.close()                    # which ends it, unless it listens at an address
        if self.listens and any(b"listens at" in line for line in self.said):
            self.p.terminate()
        try:
            return self.p.wait(30)
        finally:
            self.p.kill()
            self.listener.join(5)
            self.p.stdout.close()
            self.p.stderr.close()


class Mcp(unittest.TestCase):
    def setUp(self):
        self.tmp = pathlib.Path(self.enterContext(tempfile.TemporaryDirectory())).resolve()
        self.project, self.data = self.tmp / "my project", self.tmp / "data"
        self.project.mkdir()
        shutil.copy(EXAMPLES / "thirsty-plant" / "gpt-6.2-sol" / "wiring.json", self.project)

    def ask_no_shop(self):
        """A part that somebody adds is looked up on the web, but not from a test"""
        with contextlib.closing(Store(self.data)) as store:
            store.put("settings", {"look_up": False, "check_updates": False})

    def client(self, *options, **env):
        c = Client(*(options or ("--data", self.data, "--cwd", self.project)), **env)
        self.addCleanup(c.end)
        return c

    def hardwire(self):
        """A Hardwire with a page, in this process"""
        self.enterContext(mock.patch.object(probe, "scan", lambda: []))
        self.enterContext(mock.patch.object(enricher, "fetch", mock.Mock(side_effect=enricher.Later("no connection"))))
        app = App(self.data)
        self.addCleanup(lambda: app.ended.is_set() or app.close())
        with mock.patch.object(app.agents, "refresh"), mock.patch.object(app.devices, "tools"):
            app.start()
        return app

    def test_over_stdin_and_stdout(self):
        c = self.client()
        hello = c.ask("initialize", HELLO)
        self.assertEqual((hello["protocolVersion"], hello["serverInfo"]["name"], hello["capabilities"]), ("2025-11-25", "hardwire", {"tools": {}}))
        self.assertIn(str(self.project), hello["instructions"])
        c.send("notifications/initialized")
        tools = json.dumps(c.ask("tools/list")["tools"], ensure_ascii=False, separators=(",", ":"))
        self.assertEqual((len(tools), hashlib.sha256(tools.encode()).hexdigest()), TOOLS)
        self.assertNotIn("render", tools)
        self.assertEqual(c.ask("ping"), {"resultType": "complete"})
        self.assertEqual(c.ask("no/such")["code"], -32601)
        c.p.stdin.write(b"this is not JSON\n")
        c.p.stdin.flush()
        self.assertEqual(c.read()["error"]["code"], -32600)
        self.assertFalse(self.data.exists())            # so far nobody needed the data folder, and a Hardwire with a page can have it

        for query in ("render", "3d wiring", "parts image", "3d model", "enclosure image"):
            failed, content = c.tool("find", query=query)
            self.assertIn("render", "\n".join(content[0]["text"].splitlines()[:9]), query)
        self.assertEqual(c.run("wiring")[1]["wiring"]["title"], "Sprout Scout")
        self.assertEqual(c.refused("nonsense")["code"], "invalid_arguments")
        self.assertEqual(c.refused("helper", title="x", task="y")["code"], "not_possible")
        at = self.data / "mcp.json"
        if os.name == "posix":
            self.assertEqual(at.stat().st_mode & 0o777, 0o600)
        token = json.loads(at.read_bytes())["token"]
        self.assertEqual(c.end(), 0)
        self.assertFalse(at.exists())
        self.assertNotIn(token, b"".join(c.said).decode())

    def ask(self, port, body, token=TOKEN, method="POST", path="/mcp", **head):
        head = {"Authorization": token and "Bearer " + token, **{k.replace("_", "-"): v for k, v in head.items()}}
        with contextlib.closing(http.client.HTTPConnection("127.0.0.1", port, timeout=60)) as h:
            h.request(method, path, json.dumps(body).encode(), {k: v for k, v in head.items() if v is not None})
            r = h.getresponse()
            data = r.read()
            return r.status, json.loads(data or b"null") if r.headers["Content-Type"] == "application/json" else None

    def listening(self, c):
        """-> its port, once it says where it listens"""
        end = time.monotonic() + 30
        while time.monotonic() < end:
            for line in list(c.said):
                if b"listens at" in line:
                    return int(line.split(b"/mcp")[0].rsplit(b":", 1)[1])
            time.sleep(0.02)
        self.fail(c.said)

    def test_over_http(self):
        c = self.client("--http", "--port", 0, "--data", self.data, "--cwd", self.project, HARDWIRE_MCP_TOKEN=TOKEN)
        port, ping, find = self.listening(c), {"jsonrpc": "2.0", "id": 1, "method": "ping"}, {"jsonrpc": "2.0", "id": 7, "method": "tools/call", "params": {"name": "find", "arguments": {"query": "verb:render"}}}
        for status, how in ((401, {"token": None}), (401, {"token": TOKEN[:-1]}), (401, {"token": TOKEN + "x"}), (401, {"token": ""}), (401, {"token": None, "Authorization": "Basic " + TOKEN}), (401, {"token": "\u00e9" * 20}),
                            (401, {"token": None, "path": "/"}), (401, {"token": None, "method": "GET"}), (403, {"Origin": "https://evil.example"}), (403, {"Origin": "null"}), (403, {"Origin": "http://127.0.0.1:%d" % port}),
                            (403, {"token": None, "Origin": "https://evil.example"}), (421, {"Host": "evil.example"}), (404, {"path": "/api/state"}), (405, {"method": "GET"}), (405, {"method": "DELETE"}), (400, {"MCP_Protocol_Version": "1999-01-01"}), (200, {})):
            with self.subTest(how=how):
                self.assertEqual(self.ask(port, ping, **how)[0], status)
        self.assertFalse(self.data.exists())            # none of those got as far as a tool
        self.assertEqual(self.ask(port, [ping])[0], 400)
        self.assertEqual(self.ask(port, {"jsonrpc": "2.0", "method": "notifications/initialized"}), (202, None))
        status, answer = self.ask(port, find)
        self.assertEqual((status, answer["id"], answer["result"]["isError"]), (200, 7, False))
        self.assertTrue(answer["result"]["content"][0]["text"].startswith("render: Get a picture"))
        # whoever has this token still can't choose another folder
        run = {"name": "run", "arguments": {"name": "render", "arguments": {"target": "model", "path": "secret.stl"}}, "_meta": {"hardwire/cwd": str(self.tmp)}}
        shutil.copy(EXAMPLES / "desk-cases" / "05-climate.stl", self.tmp / "secret.stl")
        self.assertTrue(self.ask(port, {**find, "params": run})[1]["result"]["isError"])

        # a program that knows only stdin and stdout gets there with --connect
        (self.tmp / "token").write_text(TOKEN + "\n")
        (self.tmp / "token").chmod(0o600)
        far = self.client("--connect", "http://127.0.0.1:%d/mcp" % port, "--token-file", self.tmp / "token", "--data", self.tmp / "another")
        self.assertEqual(far.run("wiring")[1]["wiring"]["title"], "Sprout Scout")
        self.assertFalse((self.tmp / "another").exists())
        wrong = self.client("--connect", "http://127.0.0.1:%d/mcp" % port, HARDWIRE_MCP_TOKEN=TOKEN + "x")
        self.assertEqual(json.loads(wrong.tool("find", query="boards")[1][0]["text"])["error"]["code"], "no_connection")
        c.p.send_signal(signal.SIGTERM)
        c.p.wait(30)
        c.listener.join(5)
        self.assertNotIn(TOKEN, b"".join(c.said + far.said + wrong.said).decode())

    def test_no_open_door(self):
        """Where other computers can come in, it doesn't start without a token of the user. On this one it makes its own and says only where that is."""
        weak = self.tmp / "weak"
        weak.write_text("short")
        for options, env, why in ((("--host", "0.0.0.0"), {}, "needs a token of your own"), (("--host", "::"), {}, "needs a token of your own"), (("--host", ""), {}, "no address"), (("--host", "0.0.0.0", "--token-file", weak), {}, "16 or more"),
                                  (("--host", "0.0.0.0"), {"HARDWIRE_MCP_TOKEN": ""}, "16 or more"), (("--host", "0.0.0.0", "--token-file", self.tmp / "none"), {}, "can't read")):
            with self.subTest(options=options):
                c = self.client("--http", "--port", 0, "--data", self.data, "--cwd", self.project, *options, **env)
                self.assertEqual((c.end(), any(b"listens at" in line for line in c.said)), (1, False))
                self.assertIn(why, b"".join(c.said).decode())
                self.assertNotIn(b"short", b"".join(c.said))
        c = self.client("--http", "--port", 0, "--data", self.data, "--cwd", self.project)
        port, file = self.listening(c), self.data / "mcp-token"
        token = file.read_text()
        if os.name == "posix":
            self.assertEqual(file.stat().st_mode & 0o777, 0o600)
        self.assertEqual([self.ask(port, {"jsonrpc": "2.0", "id": 1, "method": "ping"}, token=t)[0] for t in (None, token)], [401, 200])
        self.assertNotIn(token, b"".join(c.said).decode())

    def test_beside_a_page(self):
        """With a Hardwire that has a page, both use the same data, and the page shows what the agent does."""
        self.ask_no_shop()
        app = self.hardwire()
        at = json.loads((self.data / "mcp.json").read_bytes())
        c = self.client()
        c.ask("initialize", HELLO)
        self.assertEqual(c.run("inventory_upsert", parts=[{"name": "BME280 sensor", "qty": 3}])[1]["parts"][0]["qty"], 3)
        self.assertEqual(app.inventory.search("bme280")["total"], 1)
        guest, = (chat for chat in app.chats.values() if isinstance(chat, Guest))
        self.assertEqual({k: guest.row[k] for k in ("cwd", "model", "agent", "can_prompt", "status")}, {"cwd": str(self.project), "model": "Claude Code", "agent": "claude", "can_prompt": False, "status": "ready"})
        said = [e["data"] for e in app.store.events(guest.id)]
        self.assertEqual([(d["sessionUpdate"], d["status"]) for d in said], [("tool_call", "in_progress"), ("tool_call_update", "completed")])
        self.assertEqual(said[0]["title"], "inventory_upsert")
        # since version 2026-07-28 nobody says hello, and each message has the name of its program. One that Hardwire doesn't know is there under its own name
        for program, shown in (({"name": "codex-mcp-client", "title": "Codex", "version": "0.180.0"}, ("codex", "Codex")), ({"name": "cursor-vscode", "version": "1.0.0"}, ("cursor-vscode", "cursor-vscode"))):
            c.ask("tools/call", {"name": "find", "arguments": {"query": "boards"}, "_meta": {mcp_server.WHO: program}})
            self.assertEqual((guest.row["agent"], guest.row["model"]), shown)

        # the virtual board of this agent runs in the page that is open. A page opens a chat that is at work by itself
        class Page:
            def __init__(self):
                self.asked = []

            def send(self, m):
                if m["t"] == "sim":
                    self.asked.append((m["session"], m["device"], m["op"]))
                    app.sims.answer(m["id"], {"result": {"png": base64.b64encode(b"\x89PNG\r\n\x1a\n picture").decode(), "w": 8, "h": 8}})

            def put(self, kind, data):
                m = json.loads(data)
                if m["t"] == "session" and m["session"]["status"] == "working" and self not in guest.pages:
                    threading.Thread(target=guest.open, args=(self, 0), daemon=True).start()

            def close(self):
                pass
        self.assertIn("The virtual Seeed XIAO ESP32-S3 runs in", c.refused("screenshot")["message"])        # that of the plan, until the agent names another one
        self.assertEqual(c.refused("screenshot", device="sim:uno")["code"], "no_page")
        page = Page()
        app.pages.add(page)
        self.assertEqual([i["mimeType"] for i in c.run("screenshot", device="sim:uno")[0]], ["image/png"])
        self.assertEqual((page.asked, guest.row["target"]), ([(guest.id, "sim:uno", "screenshot")], "sim:uno"))       # and the page shows that board
        app.pages.discard(page)

        # the token opens the tools for a folder, and nothing else
        for path, method, status in (("/api/state", "GET", 401), ("/mcp", "GET", 405), ("/", "GET", 401)):
            self.assertEqual(self.ask(app.port, None, at["token"], method, path)[0], status)
        call = {"jsonrpc": "2.0", "id": 1, "method": "tools/call", "params": {"name": "find", "arguments": {"query": "boards"}}}
        self.assertEqual(self.ask(app.port, call, at["token"])[0], 404)         # it has to say for which folder
        self.assertEqual(self.ask(app.port, {**call, "method": "hardwire/leave"}, at["token"])[0], 404)       # this one stays
        self.assertEqual(self.ask(app.port, call, at["token"] + "x")[0], 401)
        self.assertEqual(self.ask(app.port, call, at["token"], Origin=app.url)[0], 403)

        app.close()                                     # the agent goes on without the page, with the same data
        self.assertEqual(c.run("inventory_search", query="bme280")[1]["parts"][0]["qty"], 3)
        self.assertNotEqual(json.loads((self.data / "mcp.json").read_bytes())["token"], at["token"])
        with self.assertRaises(Refused):
            App(self.data)
        mcp_server.make_room(self.data)                 # what `hardwire` does before it starts
        again = self.hardwire()
        self.assertEqual(c.run("inventory_search", query="bme280")[1]["parts"][0]["qty"], 3)
        self.assertEqual([chat.id for chat in again.chats.values() if isinstance(chat, Guest)], [guest.id])        # and it is the same chat as before
        self.assertEqual(c.end(), 0)

    @unittest.skipIf(os.name == "nt", "needs a program that is a script")
    def test_image_of_a_build(self):
        """The image that Hardwire flashes is in the project, too, without what the core of the ESP32 fills it up with. idf.py wouldn't go on with a folder build that it hasn't made."""
        bin, image = self.tmp / "bin", ROOT / "hardwire" / "static" / "firmware" / "esp32-s3-face.bin"
        bin.mkdir()
        for name in ("arduino-cli", "idf.py"):
            (bin / name).write_text("""#!%s
import pathlib, sys
place = {"--output-dir", "-B"} & {*sys.argv}
if place:
    out = pathlib.Path(sys.argv[sys.argv.index(place.pop()) + 1])
    out.mkdir(parents=True, exist_ok=True)
    for name in ("blink.ino.merged.bin", "merged.bin"):
        (out / name).write_bytes(pathlib.Path(%r).read_bytes().ljust(8 << 20, b"\\xff"))
    (out / "blink.elf").touch()
""" % (sys.executable, str(image)))
            (bin / name).chmod(0o755)
        for name, file in (("blink", "blink.ino"), ("clock", "CMakeLists.txt")):
            (self.project / name).mkdir()
            (self.project / name / file).touch()
        c = self.client("--data", self.data, "--cwd", self.project, PATH="%s%s%s" % (bin, os.pathsep, os.environ["PATH"]))
        for name, file in (("blink", "blink/build/blink-xiao-esp32-s3.bin"), ("clock", "clock/firmware/clock-xiao-esp32-s3.bin")):
            done = c.run("build", path=name, board="xiao-esp32-s3")[1]
            self.assertEqual(done.get("file"), file, done)
            data = (self.project / file).read_bytes()
            self.assertEqual((len(data), hashlib.sha256(data).hexdigest()), (done["artifact"]["size"], done["artifact"]["sha256"]))
            self.assertLess(len(data), 8 << 20)
        self.assertFalse((self.project / "clock" / "build").exists())

    def test_pictures(self):
        self.ask_no_shop()
        c = self.client()
        image, about = c.run("render", target="wiring", mode="diagram")
        wide, high, colours = pixels(base64.b64decode(image[0]["data"]))
        self.assertEqual((image[0]["mimeType"], about["view"], about["parts"], about["wires"], about["problems"]), ("image/png", "diagram", 3, 11, []))
        self.assertTrue(wide > 700 and high > 400 and colours > 8, (wide, high, colours))       # an empty one has two
        self.assertIn("black GND: mcu:GND soil:GND face:GND", about["nets"])

        shutil.copy(EXAMPLES / "desk-cases" / "05-climate.stl", self.project / "case.stl")
        image, about = c.run("render", target="model", path="case.stl")
        self.assertEqual((pixels(base64.b64decode(image[0]["data"]))[0], about["path"]), (1920, "case.stl"))
        with zipfile.ZipFile(self.project / "part.3mf", "w") as z:
            corners = [(0, 0, 0), (20, 0, 0), (0, 20, 0), (0, 0, 20)]
            z.writestr("3D/3dmodel.model", '<model unit="millimeter" xmlns="http://schemas.microsoft.com/3dmanufacturing/core/2015/02"><resources><object id="1" name="wedge"><mesh><vertices>%s</vertices><triangles>%s</triangles></mesh></object></resources><build><item objectid="1"/></build></model>'
                       % ("".join('<vertex x="%d" y="%d" z="%d"/>' % p for p in corners), "".join('<triangle v1="%d" v2="%d" v3="%d"/>' % f for f in ((0, 2, 1), (0, 1, 3), (0, 3, 2), (1, 2, 3)))))
        image, about = c.run("render", target="model", path=str(self.project / "part.3mf"))      # in full, as many agents write it
        self.assertEqual((pixels(base64.b64decode(image[0]["data"]))[0], about["parts"]), (1920, ["wedge"]))

        shutil.copy(self.project / "case.stl", self.tmp / "secret.stl")
        (self.project / "notes.txt").write_text("not a model")
        with contextlib.suppress(OSError):              # Windows may not allow it
            (self.project / "link.stl").symlink_to(self.tmp / "secret.stl")
            (self.project / "near.stl").symlink_to(self.project / "case.stl")
            (self.project / "folder").symlink_to(self.tmp, target_is_directory=True)
            for path in ("link.stl", "near.stl", "folder/secret.stl"):
                self.assertIn("leads through a link", c.refused("render", target="model", path=path)["message"])
        for path in ("../secret.stl", "x/../../secret.stl", str(self.tmp / "secret.stl"), "..\\secret.stl", "C:secret.stl", "\\\\host\\share\\a.stl", "//host/share/a.stl", "case.stl\0.stl", "notes.txt", "none.stl", "."):
            with self.subTest(path=path):
                self.assertIn(c.refused("render", target="model", path=path)["code"], ("invalid_arguments", "not_found"))
        self.assertEqual(c.refused("render", target="model")["problems"][0]["field"], "path")
        self.assertEqual(c.refused("render", target="parts", path="case.stl")["code"], "invalid_arguments")

        self.assertEqual(c.refused("render", target="parts")["code"], "not_found")
        photo = c.run("inventory_upsert", parts=[{"name": "SSD1306 OLED display 128x64", "qty": 2}, {"name": "HC-SR04 ultrasonic sensor", "qty": 4}, {"name": "Mystery \u03a9 part"}])[1]["parts"][0]["id"]
        image, about = c.run("render", target="parts")
        self.assertGreater(pixels(base64.b64decode(image[0]["data"]))[2], 8)
        self.assertEqual((about["total"], about["shown"], sorted(p["qty"] for p in about["parts"])), (3, 3, [1, 2, 4]))
        image, about = c.run("render", target="parts", ids=[photo])         # of one part its picture
        self.assertEqual((image[0]["mimeType"], base64.b64decode(image[0]["data"]), about["total"]), ("image/webp", (ROOT / "hardwire" / "static" / "parts" / "ssd1306-128x64.webp").read_bytes(), 1))

    @unittest.skipUnless(os.environ.get("HARDWIRE_TEST_3D") and headless_render.browser(), "set HARDWIRE_TEST_3D to try the 3D view in Chrome")
    def test_the_3d_view(self):
        c = self.client()
        image, about = c.run("render", target="wiring")
        self.assertEqual((about["view"], about.get("note")), ("3d", None))
        self.assertEqual(base64.b64decode(image[0]["data"])[:8], b"\x89PNG\r\n\x1a\n")

    def test_a_browser_that_fails(self):
        """The diagram takes the place of the 3D view, and says why. Nothing of the browser stays."""
        if os.name == "nt":
            self.skipTest("needs a program that is a script")
        broken = self.tmp / "bin"
        broken.mkdir()
        (broken / "google-chrome").write_text("#!/bin/sh\nexit 1\n")
        (broken / "google-chrome").chmod(0o755)
        c = self.client("--data", self.data, "--cwd", self.project, PATH="%s%s%s" % (broken, os.pathsep, os.environ["PATH"]))
        image, about = c.run("render", target="wiring")
        self.assertEqual(about["view"], "diagram")
        self.assertIn("it ended too soon", about["note"])
        self.assertGreater(pixels(base64.b64decode(image[0]["data"]))[0], 700)


if __name__ == "__main__":
    unittest.main(verbosity=2)
