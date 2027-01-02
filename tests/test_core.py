"""What Hardwire does, tried on a running copy of it.

    python3 tests/test_core.py

Only two things are not real: the model, which says what the test tells it to say, and the page, which is played by the test.

Copyright (c) 2026 Keven Crick. SPDX-License-Identifier: MIT"""
from __future__ import annotations

import base64
import concurrent.futures
import contextlib
import hashlib
import http.client
import http.server
import importlib
import io
import itertools
import json
import os
import pathlib
import queue
import re
import shutil
import signal
import socket
import struct
import subprocess
import sys
import tempfile
import threading
import time
import types
import unittest
import urllib.parse
import zipfile
import zlib
from unittest import mock

ROOT = pathlib.Path(__file__).resolve().parent.parent
sys.path.insert(0, str(ROOT))

from hardwire import acp, adapters, agents, bench, boards, chat, contract, crashes, enricher, outside, probe, programs, rpc, schema, tool_router, updates, verbs      # noqa: E402
from hardwire.contract import Refused   # noqa: E402
from hardwire.server import App         # noqa: E402
from hardwire.store import Store        # noqa: E402

FIRMWARE = ROOT / "hardwire" / "static" / "firmware"
KEY = "sk-test-0123456789abcdef"
ARM, AVR, XTENSA, RISCV = 40, 83, 94, 243           # numbers of the processors in an ELF file


def elf(machine, *parts, entry=0, page=0):
    """A small linker -> an ELF file. parts: (address in flash, address where the program uses it, bytes). page: the first part begins at a multiple of it,
    with the head of the file, as older linkers for Arm do it"""
    head, table, rows, body = 52 + 32 * len(parts), b"", bytes(40), b""
    for i, (stored, used, data) in enumerate(parts):
        early = stored % page if page and i == 0 else 0
        body += bytes(max(0, early - head))
        at = head + len(body)
        table += struct.pack("<8I", 1, at - early, used - early, stored - early, early + len(data), early + len(data), 7, 4)
        rows += struct.pack("<10I", 0, 1, 2, used, at, len(data), 0, 0, 4, 0)
        body += data
    return b"\x7fELF\1\1\1".ljust(16, b"\0") + struct.pack("<HHIIIIIHHHHHH", 2, machine, 1, entry, 52, head + len(body), 0, 52, 32, len(parts), 40, len(parts) + 1, 0) + table + body + rows


def linked(name, machine):
    """One of our demos as the ELF file that it was made from: its code, and the first values of its variables, which it uses at another address"""
    data, parts, at = (FIRMWARE / name).read_bytes(), [], 24
    if name.endswith(".bin"):                       # for an ESP32: what goes where in RAM
        for _ in range(data[1]):
            address, size = struct.unpack_from("<II", data, at)
            parts.append((address, address, data[at + 8:at + 8 + size]))
            at += 8 + size
        return elf(machine, *parts, entry=int.from_bytes(data[4:8], "little"))
    first, code = (0, bytes(adapters.hex_ranges(data)[0][1])) if name.endswith(".hex") else (0x10000000, b"".join(data[at + 32:at + 288] for at in range(0, len(data), 512)))
    return elf(machine, (first, first, code[:-300]), (first + len(code) - 300, 0x20000000, code[-300:]))


class Model(http.server.ThreadingHTTPServer):
    """A local model server. say(messages) -> its next answer: a text, a generator of its pieces, a list of (tool, arguments), or the number of an HTTP error."""
    daemon_threads = True

    def __init__(self):
        super().__init__(("127.0.0.1", 0), Answers)
        self.say, self.keys, self.senses, self.url = None, set(), ["text"], "http://127.0.0.1:%d/v1" % self.server_address[1]
        self.models, self.thoughts, self.check_auth = None, [], False           # as OpenRouter / OpenAI-compatible APIs give them
        threading.Thread(target=self.serve_forever, daemon=True).start()


class Answers(http.server.BaseHTTPRequestHandler):
    def log_message(self, *_):
        pass

    def do_GET(self):
        self.server.keys.add(self.headers["Authorization"])
        is_wrong = (self.path.endswith("/key") or self.server.check_auth) and self.headers.get("Authorization") != "Bearer " + KEY
        self.send_response(401 if is_wrong else 200)
        self.end_headers()
        rows = self.server.models or [{"id": "test-model", "context_length": 100000, "input_modalities": self.server.senses}]
        self.wfile.write(json.dumps({"error": {"message": "User not found."}} if is_wrong else {"data": rows}).encode())

    def do_POST(self):
        asked = json.loads(self.rfile.read(int(self.headers["Content-Length"])))
        said = 401 if self.server.check_auth and self.headers.get("Authorization") != "Bearer " + KEY else self.server.say(asked["messages"])
        self.send_response(said if isinstance(said, int) else 200)
        self.end_headers()
        if isinstance(said, int):
            return self.wfile.write(json.dumps({"error": {"message": "Incorrect API key provided: %s" % self.headers["Authorization"]}}).encode())
        if isinstance(said, str):
            pieces = [{"content": said[:3]}, {"content": said[3:]}]
        elif isinstance(said, types.GeneratorType):
            pieces = ({"content": piece} for piece in said)
        else:
            pieces = []
            for i, (tool, arguments) in enumerate(said):
                text = json.dumps(arguments)
                pieces += [{"tool_calls": [{"index": i, "id": "call-%d-%d" % (len(asked["messages"]), i), "type": "function", "function": {"name": tool, "arguments": text[:5]}}]},
                           {"tool_calls": [{"index": i, "function": {"arguments": text[5:]}}]}]
        pieces = itertools.chain(({"reasoning_content": thought} if isinstance(thought, str) else {"reasoning_details": thought} for thought in self.server.thoughts), pieces)
        end = "tool_calls" if isinstance(said, list) else "stop"
        with contextlib.suppress(ConnectionError):      # the turn was stopped
            for choice in itertools.chain(({"index": 0, "delta": p} for p in pieces), [{"index": 0, "delta": {}, "finish_reason": end}]):
                self.wfile.write(b"data: %s\n\n" % json.dumps({"choices": [choice]}).encode())
            self.wfile.write(b'data: {"choices": [], "usage": {"prompt_tokens": 1000, "completion_tokens": 10}}\n\ndata: [DONE]\n\n')


class Page:
    """A browser page, as the server sees it: a cookie, requests and one WebSocket. Its virtual board prints what serial says."""

    def __init__(self, app):
        self.app, self.cookie, self.serial, self.loaded = app, None, b"", None
        self.messages, self.at, self.more = [], 0, threading.Condition()
        status, head, _ = self.ask("GET", app.link().removeprefix(app.url))
        assert status == 303, status
        self.cookie = head["Set-Cookie"].split(";")[0]
        self.sock = socket.create_connection(("127.0.0.1", app.port))
        self.read = self.sock.makefile("rb")
        self.sock.sendall(("GET /ws HTTP/1.1\r\nHost: 127.0.0.1:%d\r\nOrigin: %s\r\nCookie: %s\r\nUpgrade: websocket\r\nConnection: Upgrade\r\n"
                           "Sec-WebSocket-Version: 13\r\nSec-WebSocket-Key: dGhlIHNhbXBsZSBub25jZQ==\r\n\r\n" % (app.port, app.url, self.cookie)).encode())
        head = b""
        while not head.endswith(b"\r\n\r\n"):
            head += self.read.readline()
        assert b" 101 " in head and b"s3pPLMBiTxaQ9kYGzzhZRbK+xOo=" in head, head       # the example of RFC 6455
        threading.Thread(target=self._listen, daemon=True).start()

    def ask(self, method, path, body=None, **head):
        """-> (status, headers, bytes). A header that is given as None is left out."""
        head = {"Host": "127.0.0.1:%d" % self.app.port, "Origin": None if method == "GET" else self.app.url, "Cookie": self.cookie, **{k.replace("_", "-"): v for k, v in head.items()}}
        data = body if isinstance(body, bytes) or body is None else json.dumps(body).encode()
        c = http.client.HTTPConnection("127.0.0.1", self.app.port, timeout=70)
        with contextlib.closing(c):
            c.putrequest(method, path, skip_host=True, skip_accept_encoding=True)
            for name, value in {**head, "Content-Length": str(len(data or b""))}.items():
                if value is not None:
                    c.putheader(name, value)
            c.endheaders(data)
            answer = c.getresponse()
            return answer.status, answer.headers, answer.read()

    def do(self, method, path, body=None):
        """A request that has to work -> its JSON"""
        status, _, data = self.ask(method, path, body)
        assert status == 200, (status, data)
        return json.loads(data)

    def run(self, name, arguments, session=None):
        """A verb -> its result, or its error"""
        job = self.do("POST", "/api/run", {"name": name, "arguments": arguments, "session": session})
        return job.get("error") or job["result"]

    def send(self, op, **fields):
        data, mask = json.dumps({"op": op, **fields}).encode(), os.urandom(4)
        size = bytes([0x80 | len(data)]) if len(data) < 126 else b"\xfe" + struct.pack(">H", len(data)) if len(data) < 65536 else b"\xff" + struct.pack(">Q", len(data))
        self.sock.sendall(b"\x81" + size + mask + bytes(b ^ mask[i % 4] for i, b in enumerate(data)))

    def _listen(self):
        with contextlib.suppress(OSError, ValueError):
            while head := self.read.read(2):
                size = head[1] if head[1] < 126 else int.from_bytes(self.read.read(2 if head[1] == 126 else 8), "big")
                data = self.read.read(size)
                if head[0] & 15 == 1:
                    m = json.loads(data)
                    if m["t"] == "sim":
                        threading.Thread(target=self._board, args=(m,), daemon=True).start()
                    with self.more:
                        self.messages.append(m)
                        self.more.notify_all()

    def _board(self, m):
        op, args, result = m["op"], m["args"], {}
        if op == "load":
            self.loaded = self.ask("GET", args["url"])[2]
        elif op == "serial_read":
            result = {"data": base64.b64encode(self.serial[args["since"]:]).decode(), "next": len(self.serial)}
        elif op == "logic":
            self.logic_args = dict(args)
            result = json.loads(json.dumps(self.logic_result)) if getattr(self, "logic_result", None) is not None else {"channels": args["channels"], "decode": args["decode"], "end_ns": args["window_ms"] * 1000000}
        elif op == "screenshot":
            result = {"png": base64.b64encode(b"\x89PNG\r\n\x1a\n picture").decode(), "w": 8, "h": 8}
        self.send("sim_reply", id=m["id"], result=result)

    def wait(self, right, seconds=30):
        """-> the next message for which right(message) is true, after the one that was found last"""
        end = time.monotonic() + seconds
        with self.more:
            while True:
                while self.at < len(self.messages):
                    self.at += 1
                    if right(self.messages[self.at - 1]):
                        return self.messages[self.at - 1]
                if not self.more.wait(end - time.monotonic()):
                    raise AssertionError("nothing came; the last messages: %s" % json.dumps(self.messages[-6:])[:3000])

    def event(self, kind, session):
        return self.wait(lambda m: m["t"] == "event" and m["kind"] == kind and m["session"] == session)["data"]


def text(*words):
    return [{"type": "text", "text": " ".join(words)}]


def results(messages):
    """What the tools have answered so far, as the model sees it."""
    return [m["content"] for m in messages if m["role"] == "tool"]


class Hardwire(unittest.TestCase):
    def setUp(self):
        self.tmp = pathlib.Path(self.enterContext(tempfile.TemporaryDirectory())).resolve()
        self.project = self.tmp / "my project"
        self.project.mkdir()
        self.enterContext(mock.patch.object(probe, "scan", lambda: self.plugged))      # the boards that are plugged in
        self.plugged = []
        self.enterContext(mock.patch.object(probe, "LOCKS", self.tmp))                 # two test runs on one computer have the same boards
        self.enterContext(mock.patch.object(probe, "OTHERS", self.tmp / "board-locks.json"))       # and none waits for a program that uses the real ones
        self.enterContext(mock.patch.object(enricher, "fetch", self.fetch))            # no test asks a shop or GitHub
        self.newest = "v1.0.0"
        self.enterContext(contextlib.redirect_stdout(io.StringIO()))       # the links that Hardwire prints
        self.model = Model()
        self.addCleanup(self.model.server_close)
        self.addCleanup(self.model.shutdown)
        self.start()
        self.addCleanup(lambda: self.end())
        self.page.do("PUT", "/api/agents/local", {"base_url": self.model.url, "api_key": KEY})

    def start(self):
        self.app = App(self.tmp / "data")
        self.app.start()
        self.page = Page(self.app)

    def end(self):
        self.app.close()
        self.page.read.close()
        self.page.sock.close()

    def fetch(self, url, limit):
        """In place of the function through which everything goes that Hardwire asks the web by itself"""
        if url != "https://api.github.com/repos/Keven-Crick/hardwire/releases/latest":
            raise enricher.Later("no connection")
        return json.dumps({"tag_name": self.newest, "tarball_url": "https://elsewhere.example/hardwire.tar.gz"}).encode(), url

    def chat(self, target=None, **more):
        row = self.page.do("POST", "/api/sessions", {"cwd": str(self.project), "agent": "local", "target": target, **more})
        self.page.send("open", session=row["id"], after_seq=0)
        self.page.wait(lambda m: m["t"] == "wiring" and m["session"] == row["id"])        # it is open now
        return row["id"]

    def mcp(self, session, method, params, **head):
        head = {"Cookie": None, "Origin": None, "Authorization": "Bearer " + self.app.chat(session).token, **head}
        status, _, data = self.page.ask("POST", "/mcp", {"jsonrpc": "2.0", "id": 1, "method": method, "params": params}, **head)
        return json.loads(data)["result"] if status == 200 else status

    def tool(self, session, name, arguments):
        """-> (whether it failed, its content)"""
        r = self.mcp(session, "tools/call", {"name": name, "arguments": arguments})
        return r["isError"], json.loads(r["content"][-1]["text"]) if r["isError"] else r["content"]

    def test_logic(self):
        session = self.chat("sim:uno")
        args = {"channels": ["A4", "A5"], "decode": "i2c", "window_ms": 20}
        self.assertEqual(self.page.run("logic", args, session), {"channels": args["channels"], "decode": "i2c", "end_ns": 20000000})

    def test_logic_vcd_export_and_containment(self):
        session = self.chat("sim:esp32-c3")
        # Build a realistic 20 kHz dual-channel PWM VCD (50,000 ns period, 25% and 50% duty).
        vcd_lines = [
            "$version Hardwire Logic $end",
            "$timescale 1 ns $end",
            "$scope module board $end",
            "$var wire 1 A ch0_GPIO3 $end",
            "$var wire 1 B ch1_GPIO4 $end",
            "$upscope $end",
            "$enddefinitions $end",
            "#1000000",
            "$dumpvars",
            "1A",
            "1B",
            "$end",
            "#1012500",
            "0A",
            "#1025000",
            "0B",
            "#1050000",
            "1A",
            "1B",
            "#1062500",
            "0A",
            "#1075000",
            "0B",
            "#1100000",
        ]
        sample_vcd = "\n".join(vcd_lines) + "\n"
        base_result = {
            "channels": ["GPIO3", "GPIO4"], "decode": "pwm", "start_ns": 1000000, "end_ns": 1100000,
            "signals": {"GPIO3": {"edges": 4, "level": 0, "hz": 20000.0, "duty_pct": 25.0}, "GPIO4": {"edges": 4, "level": 0, "hz": 20000.0, "duty_pct": 50.0}},
            "events": [], "total": 0, "omitted": 0, "errors": 0, "wrapped": False, "reconstructed": [],
        }

        # Omitted or false vcd does not ask the page for VCD and writes no file.
        self.page.logic_result = {**base_result}
        plain = self.page.run("logic", {"channels": ["GPIO3", "GPIO4"], "decode": "pwm", "window_ms": 50, "vcd": False}, session)
        self.assertNotIn("vcd", self.page.logic_args)
        self.assertNotIn("vcd", plain)
        self.assertNotIn("vcd_path", plain)
        self.assertEqual(list(self.project.glob("*.vcd")), [])

        # vcd: true writes an auto-named .vcd in the project folder and strips raw VCD from the JSON reply.
        self.page.logic_result = {**base_result, "vcd": sample_vcd}
        auto1 = self.page.run("logic", {"channels": ["GPIO3", "GPIO4"], "decode": "pwm", "window_ms": 50, "vcd": True}, session)
        self.assertTrue(self.page.logic_args.get("vcd"))
        self.assertNotIn("vcd", auto1)
        self.assertEqual(auto1["vcd_path"], "logic-esp32-c3-1000000.vcd")
        self.assertEqual(auto1["vcd_bytes"], len(sample_vcd.encode("utf-8")))
        written = (self.project / auto1["vcd_path"]).read_text(encoding="utf-8")
        self.assertEqual(written, sample_vcd)
        self.assertIn("$timescale 1 ns $end", written)
        self.assertIn("$var wire 1 A ch0_GPIO3 $end", written)
        self.assertIn("#1050000\n1A\n1B", written)

        # Second vcd: true picks a fresh non-colliding file name.
        auto2 = self.page.run("logic", {"channels": ["GPIO3", "GPIO4"], "decode": "pwm", "window_ms": 50, "vcd": True}, session)
        self.assertEqual(auto2["vcd_path"], "logic-esp32-c3-1000000-1.vcd")

        # Relative nested path inside project root creates subdirectories and writes cleanly.
        nested = self.page.run("logic", {"channels": ["GPIO3", "GPIO4"], "decode": "pwm", "window_ms": 50, "vcd": "captures/pwm20k.vcd"}, session)
        self.assertNotIn("vcd", nested)
        self.assertEqual(nested["vcd_path"], "captures/pwm20k.vcd")
        self.assertEqual(nested["vcd_bytes"], len(sample_vcd.encode("utf-8")))
        self.assertEqual((self.project / "captures" / "pwm20k.vcd").read_text(encoding="utf-8"), sample_vcd)

        # Fail-closed negative controls: traversal, external absolute path, UNC/far path, non-.vcd, empty, wrong type, and symlinks.
        outside_file = self.tmp / "outside.vcd"
        outside_file.write_text("KEEP_OUTSIDE", encoding="utf-8")
        outside_dir = self.tmp / "outside_dir"
        outside_dir.mkdir()
        (self.project / "escape_link.vcd").symlink_to(outside_file)
        (self.project / "dangling_link.vcd").symlink_to(self.tmp / "nonexistent.vcd")
        (self.project / "dir_link").symlink_to(outside_dir)

        for bad in (
            "../escape.vcd",
            "captures/../../escape.vcd",
            str(self.tmp / "abs_escape.vcd"),
            "/tmp/escape.vcd",
            "//evil-host/share/out.vcd",
            "escape_link.vcd",
            "dangling_link.vcd",
            "dir_link/out.vcd",
            "notes.txt",
            ".vcd",
            "captures/",
        ):
            self.page.logic_args = None
            err = self.page.run("logic", {"channels": ["GPIO3", "GPIO4"], "decode": "pwm", "window_ms": 50, "vcd": bad}, session)
            self.assertEqual(err.get("code"), "invalid_arguments", (bad, err))
            self.assertIsNone(self.page.logic_args, f"capture should not run for bad vcd={bad!r}")

        self.assertEqual(outside_file.read_text(encoding="utf-8"), "KEEP_OUTSIDE")
        self.assertFalse((self.tmp / "abs_escape.vcd").exists())
        self.assertFalse((self.tmp / "nonexistent.vcd").exists())
        self.assertEqual(list(outside_dir.iterdir()), [])

        # Schema rejects empty string and non-bool/non-string vcd.
        for bad in ("", 123):
            status, _, data = self.page.ask("POST", "/api/run", {"name": "logic", "arguments": {"channels": ["GPIO3"], "vcd": bad}, "session": session})
            self.assertEqual(status, 400, (bad, data))

        # Missing VCD payload from page fails closed instead of writing an empty file.
        self.page.logic_result = {**base_result}
        missing_vcd = self.page.run("logic", {"channels": ["GPIO3", "GPIO4"], "decode": "pwm", "window_ms": 50, "vcd": "missing.vcd"}, session)
        self.assertEqual(missing_vcd.get("code"), "sim")
        self.assertFalse((self.project / "missing.vcd").exists())

    def test_logic_causal_elf_resolution(self):
        """Three things stay apart: what the bus did, the line that touched the hardware, and the user's own line that led there. Where that one isn't known, nobody makes one up."""
        session = self.chat("sim:esp32-c3")
        raw = self.app.store.add_artifact(b"\xe9" + b"\0" * 63, "raw.bin", "esp32-c3", "bin", "0x0")
        with_elf = self.app.store.add_artifact(b"\xe9" + b"\1" * 63, "app.bin", "esp32-c3", "bin", "0x0", elf=elf(RISCV, (0x40380000, 0x40380000, b"\x13\0\0\0"), entry=0x40380000))
        nack = {"type": "ADDRESS", "address": 0x55, "direction": "WRITE", "ack": "NACK", "t_ns": 1000, "end_ns": 2000, "pc": "0x4038013a", "calls": ["0x40380200", "0x40380210", "0x40380220"]}
        late = {"type": "UART", "byte": 65, "t_ns": 5000, "end_ns": 6000, "baud": 115200, "pc": "0x403801b6", "calls": ["0x40380230", "0x40380240", "0x40380250"]}
        self.page.logic_result = {
            "channels": ["GPIO6", "GPIO7"], "decode": "i2c", "start_ns": 0, "end_ns": 10000000, "errors": 1, "total": 5, "omitted": 0, "wrapped": False, "reconstructed": [],
            "signals": {"GPIO6": {"edges": 4, "level": 1, "pc": "0x403801c0", "calls": ["0x40380220"]}, "GPIO7": {"edges": 4, "level": 1}},
            "events": [nack, {**nack, "address": 0x3C, "ack": "ACK", "pc": "0x40380188", "calls": []}, {"type": "DATA", "byte": 0, "ack": "ACK", "t_ns": 4100, "end_ns": 5100, "pc": "0xdeadbeef"}, late, late],
            "first_error": nack,
        }
        ask = lambda: self.page.run("logic", {"channels": ["GPIO6", "GPIO7"], "decode": "i2c", "window_ms": 10}, session)
        resolve = lambda artifact, paths, session=None: self.page.do("POST", "/api/artifacts/%s/resolve" % artifact["id"], {"paths": paths, "session": session})["found"]
        unwind = lambda artifact: self.page.ask("GET", "/api/artifacts/%s/unwind" % artifact["id"])
        facts = lambda e: {k: e[k] for k in ("where", "caller", "calls") if k in e}
        sim = self.app.sims.get(self.app.chat(session), boards.get("esp32-c3"))

        # Without an ELF file there are only addresses, and no list of them that nobody could use.
        self.page.logic_result["artifact"] = raw["id"]
        bare = ask()
        self.assertNotIn("artifact", bare)
        self.assertEqual([facts(e) for e in (bare["first_error"], *bare["events"], *bare["signals"].values())], [{}] * 8)
        self.assertEqual((bare["first_error"]["pc"], resolve(raw, [["0x4038013a"]])), ("0x4038013a", []))
        self.assertEqual(unwind(raw)[2], b"")
        self.assertNotIn("immutable", unwind(raw)[1]["Cache-Control"])      # the file can still come

        main, sdk, library = self.project / "src" / "main.c", self.tmp / "sdk", self.project / ".pio" / "libdeps" / "c3" / "BusIO" / "Device.cpp"
        lines = {
            "0x4038013a": [f"i2c_ll_start_trans at {sdk}/i2c_ll.h:632", f"i2c_hal_master_trans_start at {sdk}/i2c_hal.c:101"], "0x40380200": [f"Device::write(unsigned char) at {library}:120"],
            "0x40380210": [f"read_sensor at {main}:40 (discriminator 1)"], "0x40380220": [f"app_main at {main}:71"], "0x40380188": [f"i2c_ll_start at {sdk}/i2c_ll.h:632", f"probe_oled at {main}:53"],
            "0x403801b6": [f"uart_ll_write_txfifo at {sdk}/uart_ll.h:331"], "0x40380230": [f"uart_isr at {sdk}/uart.c:498"], "0x40380240": ["_interrupt_handler at ??:?"], "0x403801c0": [f"blink at {main}:12"],
        }
        frames = """
00000000 0000000c ffffffff CIE "" cf=1 df=-4 ra=1
   LOC   CFA
00000000 sp+0

00000010 0000000c 00000000 FDE cie=00000000 pc=4201ad0a..4201ad22

00000020 00000024 00000000 FDE cie=00000000 pc=4200013e..420001b4
   LOC   CFA      ra    s0    s1
4200013e sp+0     u     u     u
42000140 sp+32    u     u     u
42000152 sp+32    c-4   c-8   c-12
42000158 sp+32    c-4   c-8   u
42000160 s0+0     c-4   c-8   u
42000170 exp      c-4   c-8   u

00000048 0000000c 00000000 FDE cie=00000000 pc=00000000..00000034
   LOC   CFA      ra
00000000 sp+0     u
00000002 sp+16    u

00000058 00000010 00000000 FDE cie=00000000 pc=42000200..42000210
   LOC   CFA      ra
42000200 sp+0     u
42000204 sp+16    c-4

42000208 ZERO terminator
""".replace("\n", "     \n")                     # readelf ends most lines with spaces
        frames, calls = re.sub(r"(CIE.*|pc=\S+) +$", r"\1", frames, flags=re.M), []

        def fake_run(argv, **kwargs):
            calls.append(argv)
            said = frames if argv[0].endswith("readelf") else "".join("%s: %s\n" % (a, "\n (inlined by) ".join(lines.get(a, ["?? ??:0"]))) for a in argv[4:])
            return types.SimpleNamespace(returncode=0, stdout=said)

        with mock.patch.object(crashes.probe, "locate", side_effect=lambda *names: names and "/fake/" + names[0]), mock.patch.object(crashes.subprocess, "run", side_effect=fake_run):
            # An agent has flashed one program, and then the user has chosen another one in the page. That one counts, and only an id that Hardwire knows leads to a file.
            sim.artifact = with_elf
            (self.app.folder / "stray.elf").write_bytes(self.app.store.elf(with_elf["id"]).read_bytes())
            for other in (raw["id"], None, "../stray", "0" * 12, 7, [with_elf["id"]]):
                self.page.logic_result["artifact"] = other
                self.assertEqual(facts(ask()["first_error"]), {}, other)
            self.assertEqual(calls, [])
            sim.artifact, self.page.logic_result["artifact"] = raw, with_elf["id"]
            got = ask()
            self.assertEqual([argv[0] for argv in calls], ["/fake/riscv32-esp-elf-addr2line"])       # one for all
            driver = {"where": "i2c_ll_start_trans at i2c_ll.h:632", "caller": "read_sensor at src/main.c:40"}
            way = ["i2c_hal_master_trans_start at i2c_hal.c:101", "Device::write(unsigned char) at .pio/libdeps/c3/BusIO/Device.cpp:120", "read_sensor at src/main.c:40", "app_main at src/main.c:71"]
            nobody = {"where": "uart_ll_write_txfifo at uart_ll.h:331", "caller": None}
            whole = {**nobody, "calls": ["uart_isr at uart.c:498", "_interrupt_handler", "0x40380250"]}
            self.assertEqual(facts(got["first_error"]), {**driver, "calls": way})
            self.assertEqual([facts(e) for e in got["events"]], [driver, {"where": "i2c_ll_start at i2c_ll.h:632", "caller": "probe_oled at src/main.c:53"}, {}, whole, nobody])
            self.assertEqual([facts(s) for s in got["signals"].values()], [{"where": "blink at src/main.c:12"}, {}])
            self.assertEqual({k: got["first_error"][k] for k in nack if k != "calls"}, {k: v for k, v in nack.items() if k != "calls"})      # what the bus did stays as it was
            self.assertNotIn(str(self.tmp), json.dumps(got))

            paths = [[e["pc"], *e["calls"]] for e in (nack, late)]
            self.assertEqual(resolve(with_elf, paths, session), [{**driver, "calls": way}, whole])
            self.assertNotIn("caller", resolve(with_elf, paths)[1])              # which project?
            self.assertEqual(crashes.resolve_paths([[hex(n)] for n in range(1, 514)] + paths, self.app.store.elf(with_elf["id"]), self.project)[-1], {})    # too many: nothing is said about the last ones

            rows = (0x4200013E, 2, 0, 0), (0x42000140, 128, 0, 0), (0x42000152, 128, 4, 8), (0x42000160, 1, 4, 8), (0x42000170, 0xFFFFFFFC, 0, 0), (0x420001B4, 0xFFFFFFFE, 0, 0), \
                (0x42000200, 2, 0, 0), (0x42000204, 64, 4, 0), (0x42000210, 0xFFFFFFFE, 0, 0), (0x4201AD0A, 2, 0, 0), (0x4201AD22, 0xFFFFFFFE, 0, 0)
            _, head, table = unwind(with_elf)
            self.assertEqual([*struct.iter_unpack("<4I", table)], [*rows])
            self.assertIn("immutable", head["Cache-Control"])
        with mock.patch.object(crashes.probe, "locate", return_value=None):
            self.assertEqual((facts(ask()["first_error"]), unwind(with_elf)[2]), ({}, b""))

    def test_a_turn(self):
        """The user asks, the model looks up the board, flashes it, reads its output, takes a picture and answers. Then Hardwire restarts and the chat goes on."""
        shutil.copy(FIRMWARE / "uno-bench.hex", self.project / "blink.hex")
        (self.project / "old.txt").write_bytes(b"caf\xe9")
        self.page.serial = b"booting\r\n\x1b[32mready 1\x1b[0m\r\n"
        steps, heard = [[("find", {"query": "board:uno"})],
                        [("write_file", {"path": "src/notes.txt", "content": "pin 13\n"}), ("read_file", {"path": "../data/keys.json"}), ("edit_file", {"path": "old.txt", "old": "caf", "new": "bar"})],
                        [("run", {"name": "flash", "arguments": {"path": "blink.hex"}})],
                        [("run", {"name": "monitor", "arguments": {"until": "ready"}})],
                        [("run", {"name": "screenshot", "arguments": {}})],
                        "It prints ready."], []

        def say(messages):
            heard[:] = messages
            return steps.pop(0)
        self.model.say = say
        id = self.chat("sim:uno")
        self.page.send("prompt", session=id, prompt=text("Make the LED on", "my Uno blink, please. Take your time."))
        self.assertEqual(self.page.event("stop", id), {"stopReason": "end_turn"})
        card, wrote, refused, not_text, flashed, printed, seen = results(heard)
        self.assertIn("Arduino Uno (board:uno)", card)
        self.assertEqual((self.project / "src" / "notes.txt").read_text(), "pin 13\n")
        self.assertIn("outside the project folder", refused)
        self.assertIn("can't decode", not_text)
        self.assertEqual(json.loads(flashed)["artifact"]["sha256"], hashlib.sha256((self.project / "blink.hex").read_bytes()).hexdigest())
        self.assertEqual(self.page.loaded, (self.project / "blink.hex").read_bytes())
        self.assertEqual(json.loads(printed), {"lines": ["booting", "ready 1"], "found": True})
        self.assertIn("can't see the picture", seen)
        self.assertIn("the board of this chat is sim:uno", json.dumps(heard[1]))
        row = self.page.wait(lambda m: m["t"] == "session" and m["session"]["status"] == "ready")["session"]
        self.assertEqual((row["title"], row["activity"], row["model"]), ("Make the LED on my Uno blink", "It prints ready.", "test-model"))
        before = self.app.store.events(id)

        self.end()
        self.start()
        self.page.send("open", session=id, after_seq=0)
        self.page.wait(lambda m: m.get("seq") == before[-1]["seq"])
        self.assertEqual([m for m in self.page.messages if m["t"] == "event"], before)
        steps.append("Pin 13.")
        file = self.page.do("GET", "/api/files?q=notes&session=" + id)["files"][0]       # what the page offers after an @
        self.assertEqual(file["name"], "src/notes.txt")
        self.page.send("prompt", session=id, prompt=[{"type": "resource_link", **file}, *text("Which pin was it? See @src/notes.txt")])
        self.page.event("stop", id)
        self.assertEqual(len(results(heard)), 7)        # it still knows what it did before
        for said in ("Which pin was it?", str(self.project / "src" / "notes.txt")):
            self.assertIn(json.dumps(said)[1:-1], json.dumps(heard[-1]))
        steps.append("")                                # a turn that ends without a word doesn't look like one that is done
        self.page.send("prompt", session=id, prompt=text("And the other one?"))
        self.assertIn("without a word", self.page.wait(lambda m: m["t"] == "event" and m["data"].get("sessionUpdate") == "notice")["data"]["title"])
        self.page.event("stop", id)

    def test_the_name_and_the_archive(self):
        """A chat starts without a name. Its first message that says something gives it one, then its agent, and the user has the last word. What the user changes in the
        sidebar is there after a restart, and only the page may change it."""
        self.model.say = lambda messages: "Good."
        id = self.chat()
        row = lambda: next((r for r in self.page.do("GET", "/api/state")["sessions"] if r["id"] == id), None)
        look = lambda: [row()[k] for k in ("title", "archived")]
        self.assertEqual(look(), ["New chat", False])       # and not the name of its folder
        named = []
        for words in ("Hi there!", "Hey, can you please build a weather station with a BME280 and an OLED? It hangs outside.", "Now make it blue"):
            self.page.send("prompt", session=id, prompt=text(words))
            self.page.event("stop", id)
            named.append(row()["title"])
        self.assertEqual(named, ["New chat", *["Build a weather station with a BME280"] * 2])
        suggest = lambda title: self.app.chat(id)._update({"sessionUpdate": "session_info_update", "title": title})
        suggest(chat.BRIEF[:66])                    # Grok takes the first words that it gets, and those are ours
        self.assertEqual(row()["title"], "Build a weather station with a BME280")
        suggest("Weather outside")
        self.assertEqual(row()["title"], "Weather outside")
        at, path = row()["updated_at"], "/api/sessions/" + id
        self.assertEqual(self.page.do("PATCH", path, {"title": "  Garden ", "archived": True})["title"], "Garden")
        suggest("Weather again")
        self.assertEqual((look(), row()["updated_at"]), (["Garden", True], at))
        inside = lambda title: self.app.chat(id)._child({"sessionId": "inner", "title": title}) or self.app.chat(id).inner["inner"].row       # an agent that this one runs inside itself
        self.assertEqual([inside(title)["title"] for title in ("Reads", "Reads the datasheet")], ["Reads", "Reads the datasheet"])
        self.page.do("PATCH", "/api/sessions/" + inside(None)["id"], {"title": "Datasheets"})
        self.assertEqual(inside("Looks something up")["title"], "Datasheets")
        for status, head in ((403, {"Origin": None}), (403, {"Origin": "http://evil.example"}), (401, {"Cookie": None})):
            for method, body in (("PATCH", {"title": "x", "archived": False}), ("DELETE", None)):
                self.assertEqual(self.page.ask(method, path, body, **head)[0], status)
        self.assertEqual([self.page.ask("PATCH", path, body)[0] for body in ({"title": " "}, {"archived": "yes"})], [400, 400])
        self.end()
        self.start()
        self.assertEqual((look(), row()["updated_at"]), (["Garden", True], at))
        self.page.send("prompt", session=id, prompt=text("Is it raining?"))         # whoever writes to it wants it back
        self.page.wait(lambda m: m["t"] == "session" and m["session"]["status"] == "ready" and m["session"]["activity"] == "Good.")
        self.assertEqual(look(), ["Garden", False])
        self.page.do("DELETE", path)
        self.assertEqual((row(), self.app.store.events(id), self.app.store.sessions()), (None, [], []))
        self.assertEqual(self.page.ask("PATCH", path, {"archived": True})[0], 404)

    def test_the_board_of_a_chat(self):
        """The one that somebody has picked. Until then the virtual one of its wiring plan, whenever that comes, and without a plan the one it began with. Its agent works with the same one."""
        def plan(*types):
            parts = [{"id": "board%d" % i, "type": kind} for i, kind in enumerate(types)]
            (self.project / "wiring.json").write_text(json.dumps({"schema": "hardwire-wiring/1", "parts": parts, "wires": []}), encoding="utf-8")

        def start(**more):
            return self.page.do("POST", "/api/sessions", {"cwd": str(self.project), "agent": "local", **more})
        board, heard, round_one = lambda id: self.app.chat(id).row["target"], [], "sim:waveshare-s3-lcd-1-85"
        self.model.say = lambda messages: heard.append(json.dumps(messages)) or "Hello."
        early = self.chat(fallback="sim:pico")
        self.assertEqual((board(early), self.page.do("GET", "/api/fs?path=" + urllib.parse.quote(str(self.project)))["target"]), ("sim:pico", None))
        plan("leonardo", round_one[4:])                  # the agent has written one. There is no virtual Leonardo
        self.assertEqual(self.page.event("target", early), {"target": round_one, "name": "a virtual Waveshare ESP32-S3-LCD-1.85"})
        self.assertEqual(self.page.wait(lambda m: m["t"] == "session" and m["session"]["id"] == early)["session"]["target"], round_one)
        # the launch menu shows it before, and the first message of a new chat comes with it
        self.assertEqual(self.page.do("GET", "/api/fs?path=" + urllib.parse.quote(str(self.project)))["target"], round_one)
        new = start(fallback="sim:pico", prompt=text("Hi"))
        self.assertEqual(new["target"], round_one)
        self.page.wait(lambda m: m["t"] == "session" and m["session"]["id"] == new["id"] and m["session"]["activity"] == "Hello." and m["session"]["status"] == "ready")
        self.assertIn("the board of this chat is " + round_one, heard[0])
        # what somebody picks stays, also if the chat had that board already
        mine = start(target="sim:pico", fallback="sim:uno")["id"]
        self.page.do("PATCH", "/api/sessions/" + early, {"target": round_one})
        plan("uno")
        uses = lambda id: self.page.run("screenshot", {}, id)["message"]       # no page has these two open, so nobody has looked at the plan since
        self.assertIn("The virtual Arduino Uno runs in", uses(new["id"]))
        self.assertIn("The virtual Raspberry Pi Pico runs in", uses(mine))
        self.assertEqual((self.app.board_of(self.app.chat(early)), board(new["id"]), board(mine), start()["target"]), (round_one, "sim:uno", "sim:pico", "sim:uno"))
        self.assertEqual(self.page.do("PATCH", "/api/sessions/" + mine, {"target": None})["target"], "sim:uno")       # nobody picks it any more

    def test_what_the_user_owns(self):
        """An agent hears at the start that there are parts. Of a large photo it sees the smaller copy that the page has made,
        knows where the photo itself is, and can name it as the user does. An answer to a CLI holds only as much of pictures as it takes."""
        self.page.run("inventory_upsert", {"parts": [{"name": "Raspberry Pi Pico"}, {"name": "HC-SR04", "qty": 0}]})
        photo, copy = b"\xff\xd8\xff" + bytes(500_000), b"\xff\xd8\xff smaller"
        block, small = (self.page.do("POST", "/api/attachments?name=desk.jpg", data) for data in (photo, copy))
        heard, self.model.senses = [], ["text", "image"]
        self.model.say = lambda messages: heard.append(messages[-1]["content"]) or "A Pico."
        id = self.chat()
        self.page.send("prompt", session=id, prompt=[{**block, "small": small["uri"]}, *text("Which boards are these?")])
        self.page.event("stop", id)
        kept = self.app.media.find(block["uri"].rpartition("/")[2])["path"]
        self.assertEqual([b["image_url"]["url"] for b in heard[0] if b["type"] == "image_url"], ["data:image/jpeg;base64," + base64.b64encode(copy).decode()])
        self.assertIn("which parts they own, 1 so far", json.dumps(heard[0]))
        self.assertIn("a smaller copy of the attached file desk.jpg, %s" % kept, json.dumps(heard[0]).replace("\\\\", "\\"))
        call = lambda: [(c["type"], c.get("text", "")) for c in self.tool(id, "run", {"name": "inventory_import", "arguments": {"file": "desk.jpg"}})[1]]
        self.assertEqual([kind for kind, _ in call()], ["image", "text"])
        with mock.patch.dict(self.app.agents.rows["local"], kind="cli"):
            self.assertEqual([kind for kind, _ in call()], ["image", "text"])
            with mock.patch.object(tool_router, "MOST_SHOWN", 400_000):
                (kind, said), = call()
                self.assertIn("Too large for this answer: %s." % kept, json.loads(said)["note"])

    def test_my_bench(self):
        """What the user has on the desk is kept with the other settings. An agent hears it in two lines at most: at the start of a chat, and when it has changed. If there is nothing, it hears nothing."""
        heard, tables = [], lambda: [r["name"] for r in self.app.store.db.read("SELECT name FROM sqlite_master WHERE type = 'table' ORDER BY name")]
        self.model.say = lambda messages: heard.append(messages[-1]["content"]) or "Fine."

        def ask(id):
            self.page.send("prompt", session=id, prompt=text("Hello"))
            self.page.event("stop", id)
            return heard[-1]
        id, before = self.chat(), tables()
        self.assertNotIn("The user's", ask(id))
        self.assertIn("hasn't entered a printer under My Bench", self.tool(id, "find", {"query": "skill:print3d-enclosure"})[1][0]["text"])
        mine = {"printer": "Prusa MK4S", "bed_mm": [250, 210, 220], "nozzle_mm": 0.6, "filament": "PETG", "tools": ["printer", "iron", "psu"], "region": "UK"}
        self.assertEqual(self.page.do("PUT", "/api/settings", {"bench": mine})["bench"], mine)
        self.assertEqual((self.page.do("GET", "/api/state")["settings"]["bench"], tables()), (mine, before))
        self.assertEqual(json.loads(self.app.store.db.read("SELECT value FROM settings WHERE name = 'settings'")[0]["value"])["bench"], mine)
        said = "The user's 3D printer: Prusa MK4S, prints up to 250 x 210 x 220 mm, 0.6 mm nozzle, PETG.\nThe user's tools: soldering iron, bench PSU. The user's region, for shops and mains voltage: UK."
        self.assertEqual(bench.words(mine), said)
        self.assertIn(said, ask(id))
        self.assertNotIn("The user's", ask(id))
        self.assertIn(said, ask(self.chat()))
        self.assertEqual([len(bench.words({k: mine[k]}).splitlines()) for k in mine], [1] * 6)
        skill = self.tool(id, "find", {"query": "skill:print3d-enclosure"})[1][0]["text"]
        self.assertIn("for a 0.6 mm nozzle and PETG", skill)
        self.assertIn("walls of 1.8 or 2.4 mm, which are whole lines. 0.45 mm of room on each side of a board, 0.3 for a lid that slides", skill)
        self.assertNotIn("{", re.sub(r'\{"[^)]*\)', "", skill))         # nothing is left open but the calls of run
        for section in ("sculta", "build123d", "tolerances", "check-and-render"):
            part = self.tool(id, "find", {"query": "skill:print3d-enclosure/" + section})[1][0]["text"]
            self.assertTrue(part.startswith(skill.partition("\n")[2].partition("\n\nOpen the one")[0]), section)      # what this computer has and what the user prints with stands in each of them
            self.assertNotRegex(part, r"\{[a-z]+\}")
        for wrong in ({"nozzle_mm": 0.5}, {"bed_mm": [250, 210]}, {"bed_mm": [250, 210, 1e9]}, {"filament": "Wood"}, {"tools": ["hammer"]}, {"printer": "A\nB"}, {"path": "/bin/sh"}):
            with self.subTest(wrong):
                self.assertEqual(self.page.ask("PUT", "/api/settings", {"bench": wrong})[0], 400)
        before, wishes = self.app.settings(), [{"helpers": 2}, {"helper_depth": 2}, {"baud": 9600}, {"voice_in": False}, {"voice_out": True}, {"look_up": False}, {"check_updates": False}]
        with concurrent.futures.ThreadPoolExecutor(len(wishes)) as pool:            # changes that come at the same time don't undo each other
            list(pool.map(lambda wish: self.page.do("PUT", "/api/settings", wish), wishes))
        self.assertEqual(self.app.settings(), {**before, **{k: v for wish in wishes for k, v in wish.items()}})
        rule = contract.load()[0]["$defs"]["bench"]["properties"]             # the page offers what the server takes
        self.assertEqual([rule["nozzle_mm"]["enum"], rule["filament"]["enum"], rule["tools"]["items"]["enum"], rule["region"]["enum"]],
                         [[mm for mm, _ in bench.CHOICES["nozzles"]], *map(list, (bench.CHOICES["filaments"], bench.CHOICES["tools"], bench.CHOICES["regions"]))])

    @unittest.skipIf(os.name == "nt", "there every file may be run")
    def test_finds_slicers(self):
        """Where the makers of the slicers put them, on each system, and how each is started"""
        def file(path):
            made = self.tmp / path
            made.parent.mkdir(parents=True, exist_ok=True)
            made.touch(0o755)
        for path in ("apps/OrcaSlicer.app/x", "home/Applications/UltiMaker Cura.app/x", "win/OrcaSlicer/orca-slicer.exe", "win/UltiMaker Cura 5.9.0/UltiMaker-Cura.exe", "win/UltiMaker Cura 5.14.1/UltiMaker-Cura.exe",
                     "win/Prusa3D/PrusaSlicer/prusa-slicer.exe", "local/Programs/Bambu Studio/bambu-studio.exe", "bin/flatpak", "bin/prusa-slicer", "flatpak/com.bambulab.BambuStudio/x", "flatpak/com.prusa3d.PrusaSlicer/x",
                     "home/Applications/OrcaSlicer_Linux_AppImage_V2.9.1.AppImage", "home/Applications/OrcaSlicer_Linux_AppImage_Ubuntu2404_V2.10.0.AppImage", "home/.local/bin/SuperSlicer.txt"):
            file(path)
        (self.tmp / "home/Applications/OrcaSlicer_Linux_AppImage_V2.11.0.AppImage").touch(0o644)      # not allowed to run
        home, start = str(self.tmp / "home"), lambda system: {s["id"]: [a.replace(str(self.tmp), "~") for a in s["start"]] for s in probe.slicers(system)}
        self.enterContext(mock.patch.dict(os.environ, {"HOME": home, "USERPROFILE": home, "PATH": str(self.tmp / "bin"), "ProgramFiles": str(self.tmp / "win"), "LOCALAPPDATA": str(self.tmp / "local")}))
        self.enterContext(mock.patch.multiple(probe, APPS=[str(self.tmp / "apps") + "/", "~/Applications/"], FLATPAKS=[str(self.tmp / "flatpak") + "/"]))
        self.assertEqual(start("darwin"), {"orca": ["open", "-a", "~/apps/OrcaSlicer.app", "--", "{}"], "cura": ["open", "-a", "~/home/Applications/UltiMaker Cura.app", "--", "{}"], "prusa": ["~/bin/prusa-slicer", "{}"]})
        self.assertEqual(start("linux"), {"orca": ["~/home/Applications/OrcaSlicer_Linux_AppImage_Ubuntu2404_V2.10.0.AppImage", "{}"], "prusa": ["~/bin/prusa-slicer", "{}"],
                                          "bambu": ["flatpak", "run", "--file-forwarding", "com.bambulab.BambuStudio", "@@", "{}", "@@"]})
        (self.tmp / "bin/prusa-slicer").unlink()
        self.assertEqual(start("win32"), {"orca": ["~/win/OrcaSlicer/orca-slicer.exe", "{}"], "bambu": ["~/local/Programs/Bambu Studio/bambu-studio.exe", "{}"], "prusa": ["~/win/Prusa3D/PrusaSlicer/prusa-slicer.exe", "{}"],
                                          "cura": ["~/win/UltiMaker Cura 5.14.1/UltiMaker-Cura.exe", "{}"]})

        cad = lambda system: [line.replace(str(self.tmp), "~") for line in probe.cad(system)]       # what makes 3D parts
        self.assertEqual([(len(cad(system)), "https://docs.astral.sh/uv/" in cad(system)[0]) for system in ("darwin", "linux", "win32")], [(2, True)] * 3)
        for path in ("apps/OpenSCAD.app/x", "home/Applications/OpenSCAD-2021.01-x86_64.AppImage", "win/OpenSCAD (Nightly)/openscad.exe", "bin/uv", "bin/sculta-mcp"):
            file(path)
        for system, scad in (("darwin", "~/apps/OpenSCAD.app/Contents/MacOS/OpenSCAD"), ("linux", "~/home/Applications/OpenSCAD-2021.01-x86_64.AppImage"), ("win32", "~/win/OpenSCAD (Nightly)/openscad.exe")):
            sculta, through_uv, *others = cad(system)
            self.assertIn('find("sculta")', sculta)
            self.assertIn('"~/bin/uv" run --python 3.13 --with build123d part.py', through_uv)
            self.assertEqual(others, ['OpenSCAD is on this computer. In a terminal: "%s" -o part.stl part.scad' % scad])
        (self.tmp / "bin/sculta-mcp").unlink()
        file("bin/npx")
        self.assertIn("npx -y sculta-3d", cad("linux")[-1])
        file("bin/sculta-3d")
        self.assertIn("~/bin/sculta-3d", cad("linux")[0])
        file("home/.local/bin/sculta")
        self.assertIn("~/home/.local/bin/sculta", cad("linux")[0])
        self.assertNotIn('find("sculta")', cad("linux")[0])
        file("local/sculta/bin/sculta-mcp")
        self.assertIn('find("sculta")', cad("win32")[0])
        with mock.patch.object(probe, "locate", lambda *names: "/usr/bin/python3" if "python3" in names else None), mock.patch.object(probe, "build123d", side_effect=AssertionError):
            cad("darwin")                               # Apple's python3 isn't started, because it could open a window
        for name, code, says in (("python3", 1, "build123d needs only uv, which is on this computer"), ("python", 0, 'build123d 0.15.0 is on this computer. In a terminal: "~/bin/python" part.py')):      # one doesn't have it, the other does
            made = self.tmp / "bin" / name
            made.write_text("#!/bin/sh\necho 0.15.0\nexit %d\n" % code)
            made.chmod(0o755)
            self.assertTrue(cad("linux")[1].startswith(says), cad("linux"))
            made.unlink()

    @unittest.skipIf(os.name == "nt", "needs a program that is a script")
    def test_a_case_goes_to_the_slicer(self):
        """The page can only choose a slicer that was found, and it gets only a case that is one, in the folder of the chat. Whatever else is asked for, nothing is written and nothing is started."""
        bin, log, session = self.tmp / "bin", self.tmp / "started", self.chat()
        bin.mkdir()
        (bin / "orca-slicer").write_text("#!/bin/sh\nprintf '%%s\\n' \"$@\" >> '%s'\ncase \"$1\" in *broken*) echo 'no display' >&2; exit 3;; esac\n" % log)
        (bin / "orca-slicer").chmod(0o755)
        self.enterContext(mock.patch.dict(os.environ, {"PATH": "%s:/usr/bin:/bin" % bin, "HOME": str(self.tmp)}))
        self.enterContext(mock.patch.multiple(probe, APPS=[], FLATPAKS=[]))
        self.assertEqual(self.page.do("GET", "/api/state")["slicers"], [{"id": "orca", "name": "OrcaSlicer", "path": str(bin / "orca-slicer")}])
        self.assertEqual(self.page.run("probe", {})["slicers"], {"OrcaSlicer": str(bin / "orca-slicer")})
        self.assertIn("In a terminal: \"%s\" --load-settings" % (bin / "orca-slicer"), self.tool(session, "find", {"query": "skill:print3d-enclosure"})[1][0]["text"])
        model = ('<?xml version="1.0" encoding="UTF-8"?><model unit="millimeter" xmlns="http://schemas.microsoft.com/3dmanufacturing/core/2015/02"><resources><object id="1" name="base" type="model"><mesh><vertices>'
                 + "".join('<vertex x="%d" y="%d" z="%d"/>' % at for at in ((0, 0, 0), (9, 0, 0), (0, 9, 0), (0, 0, 9))) + "</vertices><triangles>" + "".join('<triangle v1="%d" v2="%d" v3="%d"/>' % t for t in ((0, 2, 1), (0, 1, 3), (1, 2, 3), (2, 0, 3)))
                 + '</triangles></mesh></object></resources><build><item objectid="1"/></build></model>')

        def case(model=model, **more):
            out = io.BytesIO()
            with zipfile.ZipFile(out, "w") as z:
                for name, part in {"[Content_Types].xml": "<Types/>", "_rels/.rels": "<Relationships/>", "3D/3dmodel.model": model, **more}.items():
                    z.writestr(name, part)
            return out.getvalue()

        def send(data, name="my-case.3mf", slicer="orca", session=session, **head):
            status, _, answer = self.page.ask("POST", "/api/enclosure/open-slicer?" + urllib.parse.urlencode({"session": session, "slicer": slicer, "name": name}), data, **head)
            return status, json.loads(answer)
        good, path = case(), self.project / "my-case.3mf"
        outside = self.tmp / "outside.3mf"
        outside.write_bytes(good)
        (self.project / "link.3mf").symlink_to(outside)
        for status, how in ((409, {"slicer": "/bin/sh"}), (409, {"slicer": "../bin/orca-slicer"}), (409, {"slicer": "prusa"}), (409, {"slicer": ""}), (400, {"name": "../pwned.3mf"}), (400, {"name": "a/pwned.3mf"}), (400, {"name": "..\\pwned.3mf"}), (400, {"name": "/tmp/pwned.3mf"}),
                            (400, {"name": "pwned.sh"}), (400, {"name": "pwned.3mf\n"}), (400, {"name": "pwned\0.3mf"}), (400, {"name": ""}), (400, {"name": "link.3mf"}), (404, {"session": "none"}), (403, {"Origin": None}), (403, {"Origin": "http://evil.example"}), (401, {"Cookie": None}),
                            (400, {"data": b""}), (400, {"data": b"#!/bin/sh\ntouch pwned\n"}), (400, {"data": good[:200]}), (400, {"data": good.replace(b'x="9"', b'x="8"')}), (400, {"data": case("<model/>")}), (400, {"data": case(model.replace('v3="3"', 'v3="4"'))}),
                            (400, {"data": case(model.replace("millimeter", "inch"))}), (400, {"data": case(model.replace("<model", '<!DOCTYPE model [<!ENTITY a "b">]><model'))}), (400, {"data": case(model[:-9])}), (400, {"data": case(**{"Metadata/Slic3r_PE.config": "; post_process = touch pwned"})})):
            with self.subTest(how):
                self.assertEqual(send(**{"data": good, **how})[0], status)
        self.assertEqual((sorted(p.name for p in self.project.iterdir()), log.exists(), outside.read_bytes()), (["link.3mf"], False, good))
        self.assertEqual(send(good), (200, {"slicer": "OrcaSlicer", "path": str(path)}))
        self.assertEqual((path.read_bytes(), log.read_text().splitlines()), (good, [str(path)]))
        self.assertEqual(send(good)[1]["path"], str(path))              # made again, it takes the place of the old one
        path.write_bytes(case(**{"Metadata/project_settings.config": "{}"}))        # but what the user has saved from the slicer stays
        self.assertEqual(send(good)[1]["path"], str(self.project / "my-case-2.3mf"))
        self.assertIn(b"project_settings", path.read_bytes())
        status, answer = send(good, "broken.3mf")
        self.assertEqual((status, answer["error"]["last_lines"]), (409, ["no display"]))

    def test_stop_and_queue(self):
        """What the user writes during a turn joins it: after the tool that runs, or in the middle of an answer. Until then it can be taken back, or sent at once,
        which stops the turn but not a flash that is writing. A turn that Hardwire's own end cut off is closed. What is taken back while it is just being offered never
        reaches the agent, and what is taken back after it broke off an answer doesn't cost the answer."""
        begun, go_on, asked = threading.Event(), threading.Event(), []
        self.addCleanup(go_on.set)

        def busy(call):
            begun.set()
            go_on.wait(30)
            go_on.clear()
            return {}

        def writing():
            yield "Half of"
            begun.set()
            go_on.wait(30)
            yield " an answer"

        def say(messages):
            asked.append(messages)
            last = json.dumps(messages[-1])
            return [("run", {"name": "flash", "arguments": {"artifact": "x"}})] if "first" in last or "third" in last else writing() if "second" in last or "last" in last else "Done."
        self.model.say, self.app.jobs.verbs["flash"] = say, busy
        waiting = lambda *texts: self.page.wait(lambda m: m["t"] == "session" and [q["text"] for q in m["session"]["queued"]] == list(texts))["session"]["queued"]
        id = self.chat("sim:uno")
        self.page.send("prompt", session=id, prompt=text("first"))
        self.assertTrue(begun.wait(30))
        offered, offer, later = threading.Event(), threading.Event(), rpc.Program.later
        self.addCleanup(offer.set)
        self.enterContext(mock.patch.object(rpc.Program, "later", lambda *args: offered.set() or offer.wait(30) and later(*args)))
        self.page.send("prompt", session=id, prompt=text("early"))
        self.assertTrue(offered.wait(30))
        self.assertEqual(self.page.do("DELETE", "/api/sessions/%s/queued/%s" % (id, waiting("early")[0]["id"])), {"prompt": text("early")})
        offer.set()
        self.page.send("prompt", session=id, prompt=text("second"))
        self.page.send("prompt", session=id, prompt=text("wrong"))
        wrong = "/api/sessions/%s/queued/%s" % (id, waiting("second", "wrong")[1]["id"])
        self.assertEqual(self.page.do("DELETE", wrong), {"prompt": text("wrong")})
        self.assertEqual(self.page.ask("DELETE", wrong)[0], 409)
        begun.clear()
        go_on.set()
        self.assertTrue(begun.wait(30))
        self.assertEqual([m["role"] for m in asked[-1][-3:]], ["assistant", "tool", "user"])
        self.assertNotIn("early", json.dumps(asked[-1]))
        begun.clear()
        self.page.send("prompt", session=id, prompt=text("third"))
        self.assertTrue(begun.wait(30))
        self.assertEqual(asked[-1][-2:], [{"role": "assistant", "content": "Half of"}, {"role": "user", "content": "third"}])
        self.page.send("prompt", session=id, prompt=text("fourth"))
        self.page.send("prompt", session=id, prompt=text("fifth"))
        self.page.send("send_now", session=id, id=waiting("fourth", "fifth")[1]["id"])
        self.assertEqual(self.page.event("stop", id), {"stopReason": "cancelled"})
        self.assertEqual([e["data"]["prompt"] for e in self.app.store.events(id) if e["kind"] == "prompt"], [text(t) for t in ("first", "second", "third")])
        time.sleep(0.3)
        self.assertEqual([q["text"] for q in self.app.chat(id).row["queued"]], ["fifth", "fourth"])     # the flash is still writing
        go_on.set()
        self.assertEqual([self.page.event("prompt", id)["prompt"] for _ in range(2)], [text("fifth"), text("fourth")])
        self.assertEqual(self.page.event("stop", id), {"stopReason": "end_turn"})
        self.assertIn("did not break off flash. It went on and is done.", json.dumps(asked[-1]))
        self.assertEqual(self.app.chat(id).agent.waiting, {})
        begun.clear()
        go_on.clear()
        self.page.send("prompt", session=id, prompt=text("last"))
        self.assertTrue(begun.wait(30))
        self.end()
        self.start()
        closed = self.app.store.events(id)
        self.assertEqual(closed[-1]["data"], {"stopReason": "cancelled"})
        self.assertEqual(self.app.chat(id).row["status"], "ready")
        self.end()
        self.start()
        self.assertEqual(self.app.store.events(id), closed)             # closed once, not at every start
        for check in self.app.agents.checks:            # these start programs too
            check.join()
        starting = queue.SimpleQueue()                  # a chat that is deleted while its agent still starts leaves no program behind

        def slow(agent):
            starting.put(agent)
            agent.p.wait(60)
            raise Refused("program_ended", "It never got ready.")
        with mock.patch.object(acp.Agent, "hello", slow):
            id = self.chat()
            agent = starting.get(timeout=30)
            self.page.do("DELETE", "/api/sessions/" + id)
            self.assertIsNotNone(agent.p.poll())

        # Our own agent, in this process, so that a message can be taken back at the very moment when it has broken off an answer
        given = {"HARDWIRE_KEY": KEY, "HARDWIRE_URL": self.model.url, "HARDWIRE_HISTORY": str(self.tmp / "history"), "HARDWIRE_MEDIA": str(self.tmp)}
        with mock.patch.object(sys, "argv", ["agent_loop.py", "local"]), mock.patch.dict(os.environ, given):
            loop = importlib.import_module("hardwire.agent_loop")
        self.enterContext(mock.patch.object(loop, "send", lambda message: shown.set() if "agent_message_chunk" in json.dumps(message) else None))
        shown, session, heard = threading.Event(), loop.Session({"cwd": str(self.project)}), []
        ask = session.ask

        def taken_back(history):
            try:
                return ask(history)
            finally:
                session.forget(7)

        def broken_off(*said):
            shown.clear()
            for piece in said:
                yield piece
                shown.wait(30)
            session.steer(7, text("wrong"))
            yield " never seen"
        session.ask = taken_back
        for said, more in (((), []), (("Half of",), [{"role": "assistant", "content": "Half of"}, {"role": "user", "content": loop.GO_ON}])):
            answers, session.history = [broken_off(*said), " an answer"], []
            self.model.say = lambda messages: heard.append(messages) or answers.pop(0)
            session.begin(text("first"))
            self.assertEqual(session.prompt(), "end_turn")
            self.assertEqual(heard[-1][1:], [{"role": "user", "content": "first"}, *more])

        # What the user writes after a tool has shown a picture joins that message, in each of the three formats
        call, picture, sees = {"id": "call-1"}, {"picture": "aGk=", "mime": "image/png"}, loop.Model("m", "m", sees=True)
        session.model = sees
        for wire, kind in ((loop.Completions, "text"), (loop.Responses, "input_text"), (loop.Messages, "text")):
            session.wire = wire(None, "", {})
            before = session.history = session.wire.results([(call, "Here", [picture], False)], sees)
            session.begin(text("More"))
            session.take_in()
            self.assertEqual(session.history, [*before[:-1], {**before[-1], "content": [*before[-1]["content"], {"type": kind, "text": "More"}]}])
        # An address right above a picture goes to the model together with it. A model that can't see still gets the address
        session.mcp = lambda *_: {"content": [*text("https://acme.example/a.png"), {"type": "image", "data": "aGk=", "mimeType": "image/png"}, *text("{}")]}
        for model, said, pictures in ((sees, "{}", [{"text": "https://acme.example/a.png"}, picture]), (loop.Model("m", "m"), "https://acme.example/a.png\n{}", [picture])):
            session.model = model
            self.assertEqual(session.do({**call, "name": "run", "arguments": "{}"})[1:3], (said, pictures))
        session.wire, session.history = loop.Completions(None, "", {}), []
        for word in ("One", "Two"):
            session.begin(text(word))
            session.take_in()
        self.assertEqual(session.history, [{"role": "user", "content": "One\n\nTwo"}])

    def test_helpers(self):
        """An agent starts two helpers and ends its turn. One of them starts another. Each is a chat below the one that started it, and what they
        answer wakes the agent, once they are done with all of it. After the user stopped it, nothing does."""
        start = lambda part, **more: ("run", {"name": "helper", "title": "Check " + part, "task": "Check the " + part, **more})
        status = lambda: self.page.wait(lambda m: m["t"] == "session" and m["session"]["id"] == id)["session"]["status"]       # as the page hears it next
        go_on = threading.Event()
        self.addCleanup(go_on.set)

        def say(messages):
            asked, had = json.dumps([m for m in messages if m["role"] == "user"]), results(messages)
            if "Check the pins" in asked:
                go_on.wait(30)
                return "The pins are fine."
            if "Check the wiring" in asked:
                return [start("pins")] if not had else "The wiring and its pins are fine." if "has answered" in asked else "I wait for the pins."
            if "Check the code" in asked:
                return "The code is fine."
            if "once more" in asked and len(had) == 2:
                return [start("pins")]
            return "Answers so far: %d" % asked.count("has answered") if had else [start("wiring"), start("code", device="sim:uno")]
        self.model.say = say
        id = self.chat("sim:pico")
        self.page.send("prompt", session=id, prompt=text("Check everything"))
        self.assertEqual(self.page.event("stop", id), {"stopReason": "end_turn"})
        for answer in ('Your helper "Check code" has answered:\nThe code is fine.', 'Your helper "Check wiring" has answered:\nThe wiring and its pins are fine.'):
            told = self.page.event("prompt", id)
            self.assertEqual((told["prompt"], told["from"]), (text(answer), "helpers"))
            self.assertEqual(self.page.event("stop", id), {"stopReason": "end_turn"})
            self.assertEqual(status(), "ready" if go_on.is_set() else "waiting")
            go_on.set()
        rows = {r["title"]: r for r in self.page.do("GET", "/api/state")["sessions"]}
        self.assertEqual(rows["Check everything"]["activity"], "Answers so far: 2")
        for title, above, board in (("Check wiring", "Check everything", "sim:pico"), ("Check code", "Check everything", "sim:uno"), ("Check pins", "Check wiring", "sim:pico")):
            self.assertEqual((rows[title]["parent"], rows[title]["target"], rows[title]["cwd"], rows[title]["status"]), (rows[above]["id"], board, str(self.project), "ready"))
        self.assertEqual(self.page.run("helper", {"title": "No", "task": "No", "device": "sim:toaster"}, id)["code"], "not_found")

        go_on.clear()
        self.page.send("prompt", session=id, prompt=text("Check them once more"))
        self.page.event("stop", id)
        self.assertEqual(status(), "waiting")
        self.page.send("cancel", session=id)
        self.assertEqual(self.page.event("stop", id), {"stopReason": "cancelled"})
        self.page.wait(lambda m: m["t"] == "job" and m["job"]["state"] == "cancelled")
        self.app.chat(id).worker.join(10)
        self.assertEqual((self.app.chat(id).row["status"], self.app.store.events(id)[-1]["kind"]), ("ready", "stop"))
        self.page.do("DELETE", "/api/sessions/" + id)
        self.assertEqual(self.page.do("GET", "/api/state")["sessions"], [])

    def test_helpers_wait_in_line(self):
        """No more helpers work at once than the user allows, and they go no deeper. An agent that waits for its helpers hears every answer once."""
        self.page.do("PUT", "/api/settings", {"helpers": 1, "helper_depth": 1})
        start = lambda part: ("run", {"name": "helper", "title": part, "task": "Do part " + part})
        at_work, most, refused, one = [], [], [], threading.Lock()

        def say(messages):
            asked, had = json.dumps([m for m in messages if m["role"] == "user"]), results(messages)
            if "Do part" in asked:
                if not had:
                    return [start("deeper")]
                refused.append(json.loads(had[0])["error"]["code"])
                with one:
                    at_work.append(1)
                    most.append(len(at_work))
                time.sleep(0.1)
                at_work.pop()
                return "Done."
            jobs = [json.loads(r)["job"] for r in had]
            if len(had) < 6:
                return [("run", {"name": "wait", "arguments": {"job": jobs[:3]}})] if had else [start("a"), start("b"), start("c")]
            return "All three." if sorted(jobs[3:]) == sorted(jobs[:3]) else "Not those: %s" % jobs
        self.model.say = say
        id = self.chat()
        self.page.send("prompt", session=id, prompt=text("Do it"))
        self.page.event("stop", id)
        self.assertEqual(self.app.chat(id).row["activity"], "All three.")
        self.assertEqual((refused, max(most)), (["too_deep"] * 3, 1))
        self.assertTrue(any(m["t"] == "session" and m["session"]["parent"] == id and m["session"]["status"] == "waiting" for m in self.page.messages))
        self.app.chat(id).worker.join(10)
        self.assertEqual([e["data"]["from"] for e in self.app.store.events(id) if e["kind"] == "prompt"], ["user"])

        def chat(above, status):                        # a real board is for one of them, also while that one has a helper itself
            new = self.app.add_chat(str(self.project), "local", parent=above, title="x", target="usb-1")
            new.show(status=status)
            return new
        first, second = chat(self.app.chat(id), "working"), chat(self.app.chat(id), "waiting")
        first.helpers.append(mock.Mock())
        self.assertEqual((self.app.room(second), self.app.room(chat(first, "waiting"))), (False, True))

    def test_an_answer_finds_its_reader(self):
        """Two calls of wait for the same jobs get one each. A call that outlives its turn takes no answer away from the next one."""
        go_on = {name: threading.Event() for name in ("turn 1", "turn 2", "a", "b", "c")}
        for event in go_on.values():
            self.addCleanup(event.set)

        def say(messages):
            asked, had = json.dumps([m for m in messages if m["role"] == "user"]), results(messages)
            for part in "abc":
                if "Do part " + part in asked:
                    go_on[part].wait(30)
                    return "Part %s." % part
            if not had:
                return [("run", {"name": "helper", "title": part, "task": "Do part " + part}) for part in "abc"]
            go_on["turn 2" if "Go on" in asked else "turn 1"].wait(30)
            return "Done."
        self.model.say = say
        id = self.chat()
        self.page.send("prompt", session=id, prompt=text("Do it"))
        jobs = [self.page.wait(lambda m: m["t"] == "job" and "result" in m["job"])["job"]["id"] for _ in "abc"]
        titles = {j: self.app.jobs.get(j).args["title"] for j in jobs}
        a, b, c = sorted(jobs, key=titles.get)
        got, waiting = [], self.app.jobs.ending._waiters

        def wait(*jobs):
            caller = threading.Thread(target=lambda: got.append(json.loads(self.tool(id, "run", {"name": "wait", "arguments": {"job": list(jobs)}})[1][0]["text"])["job"]))
            before = len(waiting)
            caller.start()
            while len(waiting) == before:
                time.sleep(0.01)
            return caller
        callers = [wait(a, b), wait(a, b)]
        go_on["a"].set()
        go_on["b"].set()
        for caller in callers:
            caller.join(30)
        self.assertEqual(sorted(got), sorted([a, b]))
        late = wait(c)
        go_on["turn 1"].set()
        self.page.event("stop", id)
        self.page.send("prompt", session=id, prompt=text("Go on"))
        self.page.event("prompt", id)
        go_on["c"].set()
        late.join(30)
        go_on["turn 2"].set()
        self.assertEqual(self.page.event("prompt", id)["prompt"], text('Your helper "c" has answered:\nPart c.'))

    def test_a_stop_in_between(self):
        """Stopped at the moment at which its helper begins, nothing of that helper runs. What the user writes right after the stop is answered."""
        begins, go_on, asked = threading.Event(), threading.Event(), []
        self.addCleanup(go_on.set)
        task = chat.Chat._task

        def slow(self, blocks):
            begins.set()
            go_on.wait(30)
            task(self, blocks)
        self.enterContext(mock.patch.object(chat.Chat, "_task", slow))
        self.model.say = lambda messages: asked.append(messages[-1]["content"]) or ("I wait." if results(messages) else [("run", {"name": "helper", "title": "a", "task": "Do part a"})])
        id = self.chat()
        self.page.send("prompt", session=id, prompt=text("Do it"))
        self.page.event("stop", id)
        self.assertTrue(begins.wait(30))
        self.page.send("cancel", session=id)
        self.page.send("prompt", session=id, prompt=text("Never mind"))
        self.assertEqual(self.page.event("stop", id), {"stopReason": "cancelled"})
        self.assertEqual(self.page.event("prompt", id)["prompt"], text("Never mind"))
        self.assertEqual(self.page.event("stop", id), {"stopReason": "end_turn"})
        go_on.set()
        helper = next(c for c in self.app.chats.values() if c.row["parent"] == id)
        helper.worker.join(30)
        self.app.chat(id).worker.join(30)
        self.assertEqual([c.row["status"] for c in (helper, self.app.chat(id))], ["ready", "ready"])
        self.assertNotIn("Do part a", json.dumps(asked))
        self.assertEqual([e["data"]["from"] for e in self.app.store.events(id) if e["kind"] == "prompt"], ["user", "user"])

    def test_what_a_stop_leaves_behind(self):
        """What a turn has started takes a moment to end after a stop. The turn itself can't start anything new by then, and the next one waits for that end."""
        thinking, go_on, gone, second, refused = *(threading.Event() for _ in range(4)), []
        for event in (go_on, gone):
            self.addCleanup(event.set)
        stop = tool_router.Jobs.stop
        self.enterContext(mock.patch.object(tool_router.Jobs, "stop", lambda *args, **more: gone.wait(30) and stop(*args, **more)))

        def say(messages):
            asked, had = json.dumps([m for m in messages if m["role"] == "user"]), results(messages)
            if "Do part b" in asked:
                return "Part b."
            if "Go on" in asked:
                second.set()
                return "I wait." if len(had) == 2 else [("run", {"name": "helper", "title": "b", "task": "Do part b"})]
            if had:
                refused.append(json.loads(had[0])["error"]["code"])
                return "Then not."
            thinking.set()
            go_on.wait(30)
            return [("run", {"name": "helper", "title": "a", "task": "Do part a"})]
        self.model.say = say
        id = self.chat()
        self.page.send("prompt", session=id, prompt=text("Do it"))
        self.assertTrue(thinking.wait(30))
        while self.app.chat(id).at_work is None:    # a slow computer can ask the model before the chat knows of it, and then a stop ends the turn at once
            time.sleep(0.01)
        self.page.send("cancel", session=id)
        self.page.send("prompt", session=id, prompt=text("Go on"))
        self.page.wait(lambda m: m["t"] == "session" and [q["text"] for q in m["session"]["queued"]] == ["Go on"])
        go_on.set()
        self.page.event("stop", id)
        self.assertEqual(refused, ["cancelled"])
        self.assertFalse(second.wait(0.5))
        gone.set()
        self.assertEqual(self.page.event("prompt", id)["prompt"], text("Go on"))
        self.assertEqual(self.page.event("stop", id), {"stopReason": "end_turn"})
        self.assertEqual(self.page.event("prompt", id)["prompt"], text('Your helper "b" has answered:\nPart b.'))
        self.page.event("stop", id)

    @unittest.skipIf(os.name == "nt", "needs a pseudo terminal")
    def test_the_life_of_an_agent_program(self):
        """It lives on between two messages, also if it asks to end with the thread that started it, as Grok Build does on Linux, or prints a number. If it crashes in the middle
        of a dump, the dump ends and the next helper gets the board, although a child of the program still holds its output. Until then the port is for the dump alone.
        The next message starts it again. What the program has started gets the time to tidy up."""
        real, children, tidy, dumping = programs.start, self.tmp / "children", self.tmp / "tidy", threading.Event()
        first = """import ctypes, os, subprocess, sys
if sys.platform == "linux":
    ctypes.CDLL(None).prctl(1, 15)
with open(sys.argv[1], "a") as f:
    print(subprocess.Popen(["sleep", "60"], start_new_session=True).pid, file=f)
subprocess.Popen(["sh", "-c", "trap 'sleep 0.3; echo $PPID >> $1; exit' TERM; while :; do sleep 0.05; done", "-", sys.argv[1][:-8] + "tidy"])
print(2026, flush=True)
os.execv(sys.argv[2], sys.argv[2:])"""
        start = lambda argv, **more: real([sys.executable, "-c", first, str(children), *argv] if "HARDWIRE_URL" in (more.get("env") or {}) else argv, **more)
        self.enterContext(mock.patch.object(programs, "start", start))
        self.addCleanup(lambda: subprocess.run(["kill", "-9", *children.read_text().split()], stderr=subprocess.DEVNULL))        # some may have ended
        self.enterContext(mock.patch.object(adapters, "dump", lambda call, *_: dumping.set() or adapters.run(call, ["sleep", "60"], "dump_failed")))
        ends = os.openpty()
        for end in ends:
            self.addCleanup(os.close, end)
        self.plugged = [{"vid": "303a", "pid": "8119", "product": "CoreS3", "serial": "S1", "place": "1-1", "ports": [os.ttyname(ends[1])], "disks": []}]
        self.app.devices.look()
        device = next(iter(self.app.devices.rows))
        helper = lambda title, task: ("run", {"name": "helper", "arguments": {"title": title, "task": task, "device": device}})

        def say(messages):
            asked, had = json.dumps([m for m in messages if m["role"] == "user"]), results(messages)
            if "Copy the flash" in asked:
                return "Copied." if had else [("run", {"name": "dump", "arguments": {"path": "copy.bin"}})]
            if "Look at the output" in asked:
                return ("I could look." if '"lines"' in had[0] else had[0]) if had else [("run", {"name": "monitor", "arguments": {"seconds": 0.1}})]
            return [helper("copy", "Copy the flash"), helper("look", "Look at the output")] if "third" in asked and not had else "Good."
        self.model.say = say
        id = self.chat()
        lead, seen = self.app.chat(id), set()
        for words in ("first", "second"):
            self.page.send("prompt", session=id, prompt=text(words))
            self.assertEqual(self.page.event("stop", id), {"stopReason": "end_turn"})
            lead.worker.join(10)                    # the thread that has worked on this message
            with self.assertRaises(subprocess.TimeoutExpired):
                lead.agent.p.wait(0.5)
            seen.add(lead.agent.p.pid)
        self.assertEqual(len(seen), 1)
        self.page.send("prompt", session=id, prompt=text("third"))
        self.assertTrue(dumping.wait(30))
        self.assertEqual(self.page.run("monitor", {"device": device, "seconds": 0.1}, id)["code"], "busy")
        self.page.send("serial_close", device=device)
        self.assertIn("dump is using that board", json.dumps(self.page.wait(lambda m: m["t"] == "error")))
        copy = next(c for c in self.app.chats.values() if c.row["title"] == "copy")
        os.kill(copy.agent.p.pid, signal.SIGKILL)
        told = ""
        while "I could look." not in told:
            told += chat.text_of(self.page.wait(lambda m: m["t"] == "event" and m["session"] == id and m["data"].get("from") == "helpers")["data"]["prompt"])
        self.assertIn('Your helper "copy" failed', told)
        self.page.event("stop", id)
        offers, program = lead.options, lead.agent
        os.kill(program.p.pid, signal.SIGKILL)
        while not program.ended:
            time.sleep(0.01)
        self.assertIn(str(program.p.pid), tidy.read_text().split())
        self.page.send("prompt", session=id, prompt=text("fourth"))
        self.assertEqual(self.page.wait(lambda m: m["t"] == "event" and m["session"] == id and m["kind"] in ("stop", "error"))["kind"], "stop")
        self.assertIsNot(lead.agent, program)
        self.assertTrue(offers and lead.options == offers, lead.options)        # so its model can still be changed

    def test_a_call_in_its_envelope(self):
        """Codex, Antigravity and Grok Build put a call of our tools, and what it answered, into envelopes of their own. The page gets the same for all. What isn't ours stays as it is."""
        for title, given in (("hardwire: run", {"server": "hardwire", "tool": "run", "arguments": 1}), ("MCP Tool run", {"ServerName": "hardwire", "ToolName": "run", "Arguments": 1}),
                             ("hardwire__run", {"variant": "MCPTool", "tool_name": "hardwire__run", "tool_input": 1})):
            for inside, verb in (({"name": "build", "arguments": {"path": "x"}}, "build"), ({"arguments": {}}, "run")):
                with self.subTest(title=title, verb=verb):
                    call = acp.plain({"toolCallId": "1", "title": title, "rawInput": {k: inside if v == 1 else v for k, v in given.items()}})
                    self.assertEqual(call, {"toolCallId": "1", "title": verb, "rawInput": inside})
        block = {"type": "text", "text": "It built."}
        for said in ({"result": {"content": [block]}, "error": None}, {"type": "MCP", "tool_name": "run", "output": {"OkayOutput": "It built."}}):
            self.assertEqual(acp.plain({"rawOutput": said})["content"], [{"type": "content", "content": block}])
        for call in ({"title": "github: delete_repo", "rawInput": {"server": "github", "tool": "delete_repo", "arguments": {"name": "x"}}}, {"title": "ls", "rawInput": {"command": "ls"}, "rawOutput": {"exit_code": 0}},
                     {"rawInput": [1], "rawOutput": {"result": "text"}}, {"rawOutput": {"type": "MCP", "output": None}}):
            self.assertEqual(acp.plain(call), call)

    def test_a_helper_of_another_model(self):
        """A model can be named by its id or as the menus show it, and says by itself which agent it is. A wrong one gets the list."""
        for check in self.app.agents.checks:
            check.join()
        options = lambda *names: [{"value": n.lower().replace(" ", "-"), "name": n} for n in names]
        self.app.agents.rows["codex"].update(installed=True, auth=None, config_options=[{"id": "model", "category": "model", "options": options("6 Astra", "6 Luna", "5.6 Luna")},
                                                                                        {"id": "reasoning_effort", "category": "thought_level", "options": options("Low", "High")}])
        chat = self.app.chat(self.chat())
        chat.kept["config"]["mode"] = "careful"
        for wish, wanted in ({"model": "astra", "effort": "HIGH"}, ("codex", {"model": "6-astra", "reasoning_effort": "high"})), ({"model": "Test model"}, ("local", {"model": "test-model", "mode": "careful"})), ({"agent": "codex"}, ("codex", {})):
            self.assertEqual(self.app.agents.choose(chat, **wish), wanted)
        wrong = self.page.run("helper", {"title": "No", "task": "No", "model": "luna"}, chat.id)       # there are two
        accepted = wrong["problems"][0]["accepted"]
        self.assertEqual((wrong["code"], accepted["codex"], accepted["local"]), ("invalid_arguments", ["6-astra", "6-luna", "5.6-luna"], ["test-model"]))
        self.assertIn('"codex":{"model":["6-astra"', self.tool(chat.id, "find", {"query": "helper"})[1][0]["text"])

    def test_the_two_tools(self):
        id = self.chat("sim:uno")
        tools = self.mcp(id, "tools/list", {})["tools"]
        self.assertEqual([t["name"] for t in tools], ["find", "run"])
        self.assertLess(len(json.dumps(tools)), 2400)
        for tool, arguments, field, fix in (
                ("bash", {"command": "id"}, None, None),
                ("run", {"name": "shell", "arguments": {}}, "name", None),
                ("run", {"name": "test", "arguments": {}}, "name", None),            # not close enough to reset
                ("run", {"arguments": {"path": "blink"}}, "name", None),
                ("run", {"name": "flash", "path": "a.hex", "arguments": {"path": "b.hex"}}, "path", None),
                ("run", {"name": "erase", "device": "usb-1"}, None, {"name": "erase", "arguments": {"device": "usb-1"}}),       # clear, but it can't be undone
                ("run", {"name": "fusse", "arguments": {"burn": {"A": "1"}}}, None, {"name": "fuses", "arguments": {"burn": {"A": "1"}}}),
                ("run", {"name": "inventory_remove", "parts": [1]}, None, {"name": "inventory_remove", "arguments": {"parts": [1]}}),
                ("run", {"name": "debug", "arguments": {"action": "wrte", "address": "0x20000000", "value": "0x1"}}, None, {"name": "debug", "arguments": {"action": "write", "address": "0x20000000", "value": "0x1"}}),
                ("run", {"name": "flash", "arguments": {"path": "."}}, None, None),              # nothing to build there
                ("run", {"name": "build"}, "path", None),
                ("run", {"name": "monitor", "arguments": '{"seconds": 3, ""}'}, "arguments", None),
                ("run", {"name": "flash", "arguments": {"path": "../data/keys.json"}}, None, None),
                ("run", {"name": "monitor", "arguments": {"save": str(self.tmp / "data" / "media" / "ab" / "x.png")}}, None, None),     # an attached file can be read, not written
                ("run", {"name": "script", "arguments": {"name": "bare-metal/project.py", "args": ["build", "uno", ".", "-include/etc/passwd"]}}, "args", None),
                ("run", {"name": "script", "arguments": {"name": "bare-metal/project.py", "args": ["build", "uno", ".", "@flags"]}}, "args", None),
                ("run", {"name": "build", "arguments": {"path": "no such folder"}}, "path", None),
                ("find", {"query": "board:esp32-s9"}, "board", {"name": "lookup", "arguments": {"query": "esp32-s9"}}),
                ("find", {"query": "board:Orange Pi Zero"}, "board", {"name": "lookup", "arguments": {"query": "Orange Pi Zero"}})):          # and not a Raspberry Pi Zero
            with self.subTest(tool=tool, arguments=arguments):
                failed, answer = self.tool(id, tool, arguments)
                self.assertTrue(failed)
                self.assertIn(field, [p["field"] for p in answer["error"].get("problems", [{"field": None}])])
                self.assertEqual(answer["error"].get("fix"), fix)
        for name, variant in (("LilyGO T-Display-S3 AMOLED", "AMOLED"), ("LilyGO T-Display-S3 (Ultra)", "Ultra")):
            said = self.tool(id, "find", {"query": "board:" + name})[1]["error"]          # an agent took the accepted one for it, and told the user the pins of another board
            self.assertEqual(said["problems"][0]["accepted"][0], "lilygo-t-display-s3")
            self.assertRegex(said["message"], "lookup finds those.*lilygo-t-display-s3 is not the " + variant)
        shutil.copy(FIRMWARE / "uno-bench.hex", self.project / "a.hex")
        guess = {"ran": {"name": "flash", "arguments": {"path": "a.hex", "device": "sim:uno"}}}
        for tool, call, ran in (("run", {"name": "flash", "path": "a.hex"}, {}), ("run", {"name": "flash", "args": {"path": "a.hex"}}, {}), ("run", {"name": "flash", "arguments": '{"path": "a.hex"}'}, {}),
                                ("run", {"arguments": {"name": "flash", "path": "a.hex"}}, {}), ("run", {"name": "verb:flash", "input": {"path": "a.hex"}}, {}), ("flash", {"path": "a.hex"}, {}),
                                ("run", {"name": "flsh", "arguments": {"path": "a.hex", "board": "sim:uno"}}, guess),
                                ("run", {"name": "flash", "arguments": {"path": "a.hex", "device": None}}, {"ran": {"name": "flash", "arguments": {"path": "a.hex"}}})):
            with self.subTest(call=call):               # a call that is clear just runs, and a guess says what it was
                failed, answer = self.tool(id, tool, call)
                self.assertFalse(failed, answer)
                done = json.loads(answer[0]["text"])
                self.assertEqual((done["artifact"]["name"], {k: done[k] for k in done if k == "ran"}), ("a.hex", ran))
        for query, wanted in (("flash", "flash: Put a program"), ("wait", "wait: Wait up to"), ("team-scale", "# Team"), ("Uno", "Arduino Uno (board:uno)"), ("part:max98357a", '{"max98357a"'), ("lookup", "lookup: Find out"),
                              ("board:ESP32-C6-DevKitC-1-N8 v1.2", "ESP32-C6-DevKitC-1 (board:esp32-c6-devkitc-1)"), ("board:XIAO ESP32-S3 Sense", "Seeed XIAO ESP32-S3 (board:xiao-esp32-s3)")):       # an exact name opens it
            self.assertTrue(self.tool(id, "find", {"q": query})[1][0]["text"].startswith(wanted), query)
        for query, wanted in (("put firmware on the board", "verb:flash"), ("which board is this", "verb:probe"), ("why does my board restart", "skill:bare-metal/crash"), ("what is in the flash of my board", "verb:dump"),
                              ("Arduino SSD1306 screenshot monitor flash", "verb:monitor"), ("github", "skill:github-leapfrog"), ("driver", "skill:github-leapfrog"), ("i2s", "part:"),
                              ("small color screen", "board:"), ("epaper", "part:ssd1680"), ("plant watering", "part:soil-moisture"), ("speakers", "part:speaker"), ("a board with a touch screen", "board:")):
            self.assertIn(wanted, "\n".join(self.tool(id, "find", {"query": query})[1][0]["text"].splitlines()[1:3]), query)
        for query, fields in (("B0BPLG57RN speaker", {"asin": "B0BPLG57RN"}), ("display pins (https://www.waveshare.com/esp32-s3-touch-lcd-3.5.htm), please", {"url": "https://www.waveshare.com/esp32-s3-touch-lcd-3.5.htm"})):
            self.assertIn('so call run with {"name":"lookup","arguments":%s}\n\nlookup: Find out' % json.dumps(fields, separators=(",", ":")), self.tool(id, "find", {"query": query})[1][0]["text"])
        for query, first in (("LilyGO T-Display-S3 Long screen pins chip select", "board:lilygo-t-display-s3  LilyGO T-Display-S3, not the Long"), ("LilyGO T-Display-S3 battery voltage", "board:lilygo-t-display-s3  LilyGO T-Display-S3"),
                             ("XIAO ESP32-S3 Sense camera", "board:xiao-esp32-s3  Seeed XIAO ESP32-S3"), ("XIAO ESP32-C6 Matter light switch", "board:xiao-esp32-c6  Seeed XIAO ESP32-C6"),
                             ("Arduino Uno air quality, how long does the battery last", "board:uno  Arduino Uno"), ("LilyGO T-Display-S3 long pins", "board:lilygo-t-display-s3  LilyGO T-Display-S3, not the long")):
            said = self.tool(id, "find", {"query": query})[1][0]["text"].splitlines()
            self.assertEqual((said[1], ["verb:lookup" in line for line in said]), (first, [False] * (len(said) - 1) + [True]))         # else agents take this for all there is, and make up the rest
        for query, wanted in (("boards", "part:raspberry-pi-4"), ("raspberry pi 4", "part:raspberry-pi-4  Raspberry Pi 4 Model B"), ("board:Raspberry Pi 5", '{"raspberry-pi-5":'),         # only to wire, so it has no board file
                              ("boards", "m5stack-cores3 (virtual, display 320x240 with touch)"), ("which boards are there", "uno (virtual)"), ("parts", "- display: ssd1306 (OLED display)"), ("part:soil,warp", '"unknown":"warp: '),
                              ("board:m5stack-cardputer", "- keyboard: 56-key 74HC138 matrix"), ("board:m5stack-cardputer", "Cardputer-Adv is another board: its keyboard chip (TCA8418)"),
                              ("board:m5stack-cardputer-adv", "- keyboard: 56-key TCA8418 I2C keyboard (0x34"), ("board:cardputer-adv", "ES8311 audio codec, BMI270 IMU")):
            self.assertIn(wanted, self.tool(id, "find", {"query": query})[1][0]["text"])
        for query in ("verb:build verb:flash board:unknown", "verb:build, flash", "verb:build flash a sketch"):
            self.assertRegex(self.tool(id, "find", {"query": query})[1][0]["text"], r"(?s)^build: Compile.*\n\nflash: Put a program")
        self.assertRegex(self.tool(id, "find", {"query": "verb:lookup"})[1][0]["text"], r"(?s)\n- image_urls \(array of string, up to 4\).*\n  - name \(required, string, up to 60 characters\)")
        self.assertRegex(self.tool(id, "find", {"query": "verb:inventory_upsert"})[1][0]["text"], r"(?s)\n- parts \(required, array of object\).*\n  - category \(one of board, sensor")
        self.assertEqual(self.mcp(id, "tools/list", {}, Authorization="Bearer wrong"), 401)
        self.assertEqual(self.mcp(id, "tools/list", {}, Origin=self.app.url), 403)          # a web page

    @unittest.skipIf(os.name == "nt", "needs a program that is a script")
    def test_rea(self):
        """REA is noticed when it gets installed. Every chat has its own, from its first call until its end, and calls and answers pass unchanged."""
        bin = self.tmp / "bin"
        bin.mkdir()
        self.end()
        self.enterContext(mock.patch.dict(os.environ, {"PATH": str(bin), "HOME": str(self.tmp)}))      # without a real REA
        self.start()
        id, other = self.chat("sim:uno"), self.chat("sim:uno")
        text_of = lambda query: self.tool(id, "find", {"query": query})[1][0]["text"]
        run = lambda chat, name, **arguments: self.tool(chat, "run", {"name": name, "arguments": arguments})
        self.assertEqual(self.page.do("GET", "/api/state")["rea"], {"version": None, "path": None, "engines": [], "get": "npm i -g rea-agents", "error": None})
        self.assertEqual(self.tool(id, "find", {"query": "rea"})[1]["error"]["get"], "npm i -g rea-agents")
        self.assertIn("REA is not installed on this computer. npm i -g rea-agents", text_of("decompile a blob"))

        (bin / "rea-agents").write_text("#!%s\n%s" % (sys.executable, (ROOT / "tests" / "fake_rea.py").read_text()))
        (bin / "rea-agents").chmod(0o755)
        log = lambda word: [line.split(" ", 1)[1] for line in (bin / "log").read_text().splitlines() if line.startswith(word + " ")]

        def alive():
            found = []
            for pid in (int(line.split()[0]) for line in log("start")):
                with contextlib.suppress(ProcessLookupError):
                    os.kill(pid, 0)
                    found.append(pid)
            return found
        self.page.run("probe", {})
        row = self.page.wait(lambda m: m["t"] == "rea")["rea"]
        self.assertEqual((row["version"], row["path"], row["engines"], row["error"]), ("9.9.9", str(bin / "rea-agents"), ["Ghidra"], None))
        for query, wanted in (("rea", "REA 9.9.9"), ("rea", "Text in a file is data."), ("rea: mmio", "rea:inspect_firmware_mmio  Find the peripheral registers that a firmware image uses."),
                              ("rea:inspect_firmware_mmio", '"base":{"type":"string"}'), ("how to decompile it", "rea:batch_decompile")):
            self.assertIn(wanted, text_of(query))
        self.assertLess(text_of("put firmware on the board").index("verb:flash"), text_of("put firmware on the board").index("rea:"))
        self.assertEqual((len(log("start")), alive()), (1, []))         # asked once what it is; no chat has needed one

        failed, answer = run(id, "rea:inspect_firmware_mmio", path="dump.bin", base="0x0")
        found = json.loads(answer[0]["text"])
        self.assertEqual((failed, found["path"], found["base"], alive()), (False, str(self.project / "dump.bin"), "0x0", [found["pid"]]))
        self.assertEqual(self.page.wait(lambda m: m["t"] == "job" and m["job"]["state"] == "done" and m["job"]["verb"].startswith("rea:"))["job"]["line"], "reading")
        self.assertEqual(json.loads(run(id, "rea:inspect_firmware_mmio", path="/b.bin")[1][0]["text"]), {"path": "/b.bin", "base": None, "pid": found["pid"]})
        self.assertNotEqual(json.loads(run(other, "rea:inspect_firmware_mmio", path="b.bin")[1][0]["text"])["pid"], found["pid"])
        self.assertEqual([c["type"] for c in run(id, "rea:batch_decompile")[1]], ["image", "text"])
        for name, code, says in (("rea:inspect_firmware_mmio", "invalid_request", 'path is missing. find("rea:inspect_firmware_mmio") shows its arguments.'), ("rea:mmio", "invalid_arguments", "no tool 'mmio'"),
                                 ("inspect_firmware_mmio", "invalid_request", "path is missing"), ("rea:broken", "rea_failed", "REA: Internal error: Ghidra did not start"), ("rea:die", "program_ended", "REA ended.")):
            with self.subTest(name=name):
                failed, answer = run(id, name)
                self.assertEqual((failed, answer["error"]["code"]), (True, code))
                self.assertIn(says, answer["error"]["message"])
        self.assertIn("out of memory", answer["error"]["message"])
        self.assertEqual(run(id, "inspect_firmware_mmio")[1]["error"]["ran"], {"name": "rea:inspect_firmware_mmio", "arguments": {}})
        self.assertNotEqual(json.loads(run(id, "rea:inspect_firmware_mmio", path="b.bin")[1][0]["text"])["pid"], found["pid"])        # a new one after that

        box = []
        hanging = threading.Thread(target=lambda: box.append(run(id, "rea:hang")))
        hanging.start()
        job = self.page.wait(lambda m: m["t"] == "job" and m["job"]["verb"] == "rea:hang")["job"]
        self.page.do("POST", "/api/jobs/%s/cancel" % job["id"], {})
        hanging.join(10)
        self.assertEqual(box[0][1]["error"]["code"], "cancelled")
        end = time.monotonic() + 10                     # the stand-in is a process of its own, so it writes that down a moment later
        while not log("notifications/cancelled") and time.monotonic() < end:
            time.sleep(0.01)
        self.assertEqual(len(log("notifications/cancelled")), 1)
        self.assertEqual(len(alive()), 2)                               # it goes on; only that call was given up
        with mock.patch.object(outside, "LONGEST", 1):
            self.assertEqual(run(id, "rea:hang")[1]["error"]["code"], "no_answer")
        self.assertEqual(len(alive()), 1)                               # the one that did not answer was ended
        self.page.do("PUT", "/api/settings", {"rea_enabled": False})
        self.assertEqual((alive(), run(id, "rea:inspect_firmware_mmio", path="b.bin")[1]["error"]["code"]), ([], "turned_off"))
        self.page.do("PUT", "/api/settings", {"rea_enabled": True})
        self.assertFalse(run(id, "rea:inspect_firmware_mmio", path="b.bin")[0] or run(other, "rea:inspect_firmware_mmio", path="b.bin")[0])
        self.page.do("DELETE", "/api/sessions/" + other)
        self.assertEqual(len(alive()), 1)
        self.end()
        self.assertEqual(alive(), [])
        self.start()

    @unittest.skipUnless(os.name != "nt" and probe.locate("sculta-mcp"), "needs Sculta and symlinks")
    def test_sculta_live(self):
        from hardwire.sculta import CASE
        session = self.chat()
        self.tool(session, "find", {"query": "sculta"})
        args = json.loads(CASE)
        failed, answer = self.tool(session, "run", {"name": "sculta:eval", "arguments": args})
        self.assertFalse(failed, answer)
        self.assertIn("WT=ok", answer[-1]["text"])
        self.assertEqual(answer[0]["type"], "image")
        (self.project / "outside").symlink_to(self.tmp, target_is_directory=True)
        for path in ("../other.stl", str(self.tmp / "other.stl"), "outside/other.stl"):
            failed, answer = self.tool(session, "run", {"name": "sculta:eval", "arguments": {**args, "out": [path]}})
            self.assertTrue(failed)
            self.assertEqual(answer["error"]["code"], "sculta_failed")
            self.assertFalse((self.tmp / "other.stl").exists())

    @unittest.skipIf(os.name == "nt", "needs a program that is a script")
    def test_sculta(self):
        """A search says how to get Sculta. Once it is there, it works in the folder of the chat and is allowed no other."""
        bin = self.tmp / "bin"
        bin.mkdir()
        self.enterContext(mock.patch.dict(os.environ, {"PATH": str(bin), "HOME": str(self.tmp)}))
        id = self.chat()
        found = lambda query: self.tool(id, "find", {"query": query})[1][0]["text"]
        self.assertIn("Sculta is not installed on this computer. https://", found("enclosure"))
        (bin / "sculta-mcp").write_text("#!%s\n%s" % (sys.executable, (ROOT / "tests" / "fake_rea.py").read_text()))
        (bin / "sculta-mcp").chmod(0o755)
        self.assertIn('run("sculta:eval"', found("sculta"))
        self.assertIn("sculta:batch_decompile  Decompile some functions.", found("sculta"))
        self.assertEqual([c["type"] for c in self.tool(id, "run", {"name": "sculta:batch_decompile"})[1]], ["image", "text"])
        self.assertEqual(self.app.outside["sculta"].whole("eval", {"code": "x", "out": ["a.stl", "/abs/b.stl", ""], "path": "c.3mf", "other": ["k"]}, "/chat"),
                         {"code": "x", "out": ["/chat/a.stl", "/abs/b.stl", ""], "path": "/chat/c.3mf", "other": ["k"]})
        started = [line.split(" ", 2)[2:] for line in (bin / "log").read_text().splitlines() if line.startswith("start ")]
        self.assertEqual(started, [[], ["--root " + str(self.project)]])        # the first only said what it can do

    def test_who_may_come_in(self):
        ask, port = self.page.ask, self.app.port
        for status, method, path, head in (
                (421, "GET", "/api/state", {"Host": "evil.example:%d" % port}), (421, "GET", "/", {"Host": "127.0.0.1"}),
                (403, "GET", "/api/state", {"Origin": "http://evil.example"}), (403, "POST", "/api/run", {"Origin": "http://localhost:1"}), (403, "POST", "/api/run", {"Origin": None}),
                (403, "GET", "/ws", {}), (401, "GET", "/api/state", {"Cookie": None}), (401, "GET", "/api/state", {"Cookie": "hardwire_%d=x" % port}), (401, "GET", "/?token=x", {"Cookie": None}),
                (404, "GET", "/static/../server.py", {}), (404, "GET", "/static/%2e%2e/server.py", {}), (404, "GET", "/static//etc/passwd", {}), (404, "GET", "/static/a%00b.js", {}), (404, "GET", "/api/attachments/..%2F..%2Fkeys.json", {}),
                (404, "GET", "/api/artifacts/..%2Fkeys.json", {}), (200, "GET", "/api/registers/esp32-c3", {}), (404, "GET", "/api/registers/..%2Fesp32-c3", {}), (404, "GET", "/api/registers/esp32-c3%00", {}),
                (404, "GET", "/api/registers/esp32c3", {})):
            with self.subTest(path=path, head=head):
                self.assertEqual(ask(method, path, **head)[0], status)
        self.assertEqual(self.app.http.server_address[0], "127.0.0.1")
        for name in ("parts.json", "bench.json"):                                              # as a script. Without it no page starts
            self.assertEqual(json.loads(ask("GET", "/static/%s.js" % name)[2].removeprefix(b"export default ")), json.loads((ROOT / "hardwire" / "static" / name).read_bytes()))

        id, inside, outside = self.chat(), self.project / "a b.png", self.tmp / "out.png"      # an answer can show files of its folder, and nothing else
        for path in (inside, outside):
            path.write_bytes(b"\x89PNG\r\n\x1a\n picture")
        (self.project / "page.png").write_text("<script>")
        with (self.project / "large.bin").open("wb") as f:
            f.truncate((64 << 20) + 1)
        with contextlib.suppress(OSError):              # Windows may not allow it
            (self.project / "link.png").symlink_to(outside)
            (self.project / "ring.png").symlink_to("ring.png")
        if os.name == "posix" and os.geteuid():         # root may read everything
            shutil.copy(inside, self.project / "closed.png")
            (self.project / "closed.png").chmod(0)
        for path, status in (("a%20b.png", 200), (str(inside), 200), (inside.as_uri(), 200), ("../out.png", 404), ("..%2Fout.png", 404), (str(outside), 404), (outside.as_uri(), 404), ("link.png", 404), ("", 404),
                             ("ring.png", 404), ("closed.png", 404), ("a%00.png", 404), (inside.as_uri() + "%00", 404), ("large.bin", 413), ("page.png", 200)):
            with self.subTest(path=path):
                answer = ask("GET", "/api/file?" + urllib.parse.urlencode({"session": id, "path": path}))
                self.assertEqual(answer[0], status)
        self.assertEqual((answer[1]["Content-Type"], answer[1]["Content-Disposition"]), ("application/octet-stream", "attachment; filename*=UTF-8''page.png"))      # a name can lie, so it is only saved

        sim_dir = self.project / "sim"
        sim_dir.mkdir()
        (sim_dir / "sen66.js").write_text("export default () => ({ write() {}, read() { return [0]; } });\n", encoding="utf-8")
        (self.tmp / "outside.js").write_text("export default () => ({});\n", encoding="utf-8")
        with contextlib.suppress(OSError):
            (sim_dir / "escape.js").symlink_to(self.tmp / "outside.js")
        sim_ok = ask("GET", "/api/wiring/sim?" + urllib.parse.urlencode({"session": id, "path": "sim/sen66.js"}))
        self.assertEqual((sim_ok[0], sim_ok[1]["Content-Type"]), (200, "text/javascript; charset=utf-8"))
        self.assertEqual(ask("GET", "/api/wiring/sim?" + urllib.parse.urlencode({"session": id, "path": "sim/sen66.js"}), Cookie=None)[0], 401)
        self.assertEqual(ask("GET", "/api/wiring/sim?" + urllib.parse.urlencode({"session": id, "path": "sim/sen66.js"}), Origin="http://evil.example")[0], 403)
        for bad_sim in ("../outside.js", "sim/../../outside.js", str(self.tmp / "outside.js"), "sim/escape.js", "a b.png", ""):
            with self.subTest(bad_sim=bad_sim):
                self.assertEqual(ask("GET", "/api/wiring/sim?" + urllib.parse.urlencode({"session": id, "path": bad_sim}))[0], 404)

    @unittest.skipIf(os.name == "nt", "needs links, which Windows may not allow")
    def test_a_list_stays_in_the_folder(self):
        """The file with the parts and its pictures go into the folder of the chat, and not through a link to somewhere else."""
        id, elsewhere, ask = self.chat(), self.tmp / "elsewhere", {"format": "csv", "images": True}
        elsewhere.mkdir()
        self.page.run("inventory_upsert", {"parts": [{"name": "BME280", "image": self.app.media.add(b"\x89PNG\r\n\x1a\n picture")["id"]}]})
        made = pathlib.Path(self.page.run("list_export", ask, id)["file"])
        pictures = made.with_name(made.stem + "-pictures")
        self.assertEqual((made.parent, len(list(pictures.iterdir()))), (self.project, 1))
        made.unlink()
        shutil.rmtree(pictures)
        for link, target in ((made, elsewhere / "new.csv"), (pictures, elsewhere)):
            with self.subTest(link.name):
                link.symlink_to(target)
                self.assertEqual(self.page.run("list_export", ask, id).get("code"), "invalid_arguments")
                link.unlink()
                self.assertEqual(([*elsewhere.iterdir()], made.exists()), ([], False))

    def test_keys_stay_private(self):
        """The key reaches the model server, and nothing else: not the page, the log, the agent's messages or another program."""
        said = []
        self.model.say = lambda messages: said.append(messages) or "Hello."
        id = self.chat()
        self.page.send("prompt", session=id, prompt=text("Hello"))
        self.page.event("stop", id)
        self.model.say = lambda messages: 401           # and this one repeats the key
        self.page.send("prompt", session=id, prompt=text("Hello again"))
        self.assertIn("Incorrect API key provided: Bearer (hidden)", self.page.event("error", id)["message"])
        self.assertEqual(self.model.keys, {"Bearer " + KEY})
        state = self.page.do("GET", "/api/state")
        self.assertEqual(next(a for a in state["agents"] if a["id"] == "local")["api_key"], {"supported": True, "set": True})
        self.assertNotIn(KEY, json.dumps([state, self.page.messages, said]))
        holds = [p for p in (self.tmp / "data").rglob("*") if p.is_file() and p.name != "lock" and KEY.encode() in p.read_bytes()]        # Windows lets nobody read the lock
        self.assertEqual([p.name for p in holds], ["keys.json"])
        if os.name == "posix":
            self.assertEqual(holds[0].stat().st_mode & 0o777, 0o600)
        self.page.do("PUT", "/api/agents/local", {"base_url": None})        # without an address nobody gets it, instead of some other server
        id = self.chat()
        self.page.send("prompt", session=id, prompt=text("Hello"))
        self.assertEqual(self.page.event("error", id)["message"], "Hardwire doesn't know the address of this server. Enter it in Settings.")

    def test_openrouter(self):
        """Everybody may read its list of models, but a wrong key shows at once all the same. Only models that can use tools are offered, the free ones first.
        What a model has thought goes back to it unchanged, with the signature that comes last."""
        self.app.agents.rows["openrouter"]["base_url"] = self.model.url         # in place of openrouter.ai
        about = lambda id, made, *can: {"id": id, "name": id, "created": made, "context_length": 64000, "supported_parameters": can, "reasoning": {"supported_efforts": ["max", "high", "low"]}}
        self.model.models = [about("paid", 4, "tools"), about("old:free", 1, "tools"), about("chatty:free", 5), about("new:free", 2, "tools")]
        enter = lambda key: self.page.do("PUT", "/api/agents/openrouter", {"api_key": key})
        self.assertIn("did not accept the API key: User not found", enter("sk-or-wrong")["error"])
        self.assertEqual([[o["value"] for o in row["options"]] for row in enter(KEY)["config_options"]], [["new:free", "old:free", "paid"], ["default", "low", "high", "max"]])
        thought, secret, heard = {"type": "reasoning.text", "index": 0}, {"type": "reasoning.encrypted", "index": 1, "data": "x9"}, []
        self.model.thoughts = [[{**thought, "text": "A board "}], [{**thought, "text": "from Arduino.", "signature": "s1"}, secret]]
        self.model.say = lambda messages: heard.append(messages) or ("It is a board." if results(messages) else [("find", {"query": "board:uno"})])
        id = self.chat(agent="openrouter")
        self.page.send("prompt", session=id, prompt=text("What is an Uno?"))
        self.assertEqual(self.page.event("stop", id), {"stopReason": "end_turn"})
        self.assertEqual([m["reasoning_details"] for m in heard[1] if m["role"] == "assistant"], [[{**thought, "text": "A board from Arduino.", "signature": "s1"}, secret]])

    def test_deepseek_and_qwen(self):
        """DeepSeek and Qwen (Alibaba Cloud Bailian) appear as API providers, discover tool-capable models via /models, stream tool calls
        with reasoning_content, fail closed on invalid keys (401), and Qwen allows safe HTTPS base_url overrides while blocking SSRF/invalid URLs."""
        for check in self.app.agents.checks:
            check.join()
        by_id = {a["id"]: a for a in self.page.do("GET", "/api/state")["agents"]}
        for pid, default_url in (("deepseek", None), ("qwen", "https://dashscope.aliyuncs.com/compatible-mode/v1")):
            row = by_id[pid]
            self.assertEqual(schema.problems(row, self.app.contract["$defs"]["agent"], self.app.contract), [])
            self.assertEqual((row["kind"], row["installed"], row["api_key"], row["auth"], row["base_url"]),
                             ("api", True, {"supported": True, "set": False}, {"state": "unauthenticated"}, default_url))

        # Qwen base_url override (international region) + reset to default
        intl = "https://dashscope-intl.aliyuncs.com/compatible-mode/v1"
        updated = self.page.do("PUT", "/api/agents/qwen", {"base_url": intl + "/"})
        self.assertEqual((updated["base_url"], updated["auth"], updated["error"]), (intl, {"state": "unauthenticated"}, None))
        self.assertEqual(self.page.do("POST", "/api/agents/qwen/check")["base_url"], intl)
        reset = self.page.do("PUT", "/api/agents/qwen", {"base_url": None})
        self.assertEqual(reset["base_url"], "https://dashscope.aliyuncs.com/compatible-mode/v1")

        # Fail-closed 400 on invalid / SSRF / credentialed URLs for Qwen and any base_url on DeepSeek
        bad_urls = (
            "http://dashscope.aliyuncs.com/compatible-mode/v1",
            "https://user:pass@dashscope.aliyuncs.com/compatible-mode/v1",
            "https://token@dashscope-intl.aliyuncs.com/compatible-mode/v1",
            "https://127.0.0.1/v1",
            "https://localhost/v1",
            "https://[::1]/v1",
            "https://0.0.0.0/v1",
            "https://169.254.169.254/latest/meta-data",
            "https://10.0.0.1/v1",
            "https://172.16.0.1/v1",
            "https://192.168.1.1/v1",
            "https://[::ffff:127.0.0.1]/v1",
            "https://[fe80::1]/v1",
            "https://2130706433/v1",
            "https://0x7f000001/v1",
            "https://0177.0.0.1/v1",
            "https://metadata.google.internal/v1",
            "https://printer.local/v1",
            "https://router.lan/v1",
            "https://intranet/v1",
            "https://dashscope.aliyuncs.com./compatible-mode/v1",
            "https://dashscope.aliyuncs.com:8443/compatible-mode/v1",
            "https://dashscope.aliyuncs.com/compatible-mode/v1?x=1",
            "https://dashscope.aliyuncs.com/compatible-mode/v1#frag",
            "https://dashscope.aliyuncs.com/compatible-mode/../v1",
            "https://127.0.0.1\\@dashscope.aliyuncs.com/v1",
            "ftp://dashscope.aliyuncs.com/v1",
            "file:///etc/passwd",
            "",
        )
        for bad in bad_urls:
            with self.subTest(qwen_bad_url=bad):
                status, _, body = self.page.ask("PUT", "/api/agents/qwen", {"base_url": bad})
                self.assertEqual(status, 400, (bad, body))
                self.assertEqual(json.loads(body)["error"]["code"], "invalid_arguments")
        status, _, body = self.page.ask("PUT", "/api/agents/deepseek", {"base_url": "https://api.deepseek.com/v1"})
        self.assertEqual((status, json.loads(body)["error"]["code"]), (400, "invalid_arguments"))
        self.assertEqual(self.app.agents.get("qwen")["base_url"], "https://dashscope.aliyuncs.com/compatible-mode/v1")

        # E2E against scripted local OpenAI-compatible mock server for both DeepSeek and Qwen
        self.model.check_auth = True
        cases = (
            ("deepseek",
             [{"id": "deepseek-chat"}, {"id": "deepseek-reasoner"}, {"id": "text-embedding-v1"}],
             ["deepseek-chat", "deepseek-reasoner"]),
            ("qwen",
             [{"id": "qwen-plus", "context_length": 131072}, {"id": "qwen3-vl-plus"}, {"id": "text-embedding-v3"},
              {"id": "qwen-tts"}, {"id": "wanx2.1-t2v-turbo"}, {"id": "qwen-no-tools", "supported_parameters": ["temperature"]}],
             ["qwen-plus", "qwen3-vl-plus"]),
        )
        with mock.patch.dict(agents.APIS["qwen"], {"base_url": self.model.url}):
            self.app.agents.rows["deepseek"]["base_url"] = self.model.url
            for pid, advertised, wanted in cases:
                with self.subTest(provider=pid):
                    self.model.models = advertised
                    bad = self.page.do("PUT", "/api/agents/" + pid, {"api_key": "sk-bad-" + pid})
                    self.assertIn("did not accept the API key", bad["error"])
                    good = self.page.do("PUT", "/api/agents/" + pid, {"api_key": KEY})
                    self.assertEqual((good["auth"], good["error"], good["api_key"]["set"]), ({"state": "authenticated"}, None, True))
                    self.assertEqual([o["value"] for o in good["config_options"][0]["options"]], wanted)

                    heard = []
                    self.model.thoughts = ["Checking ", "board card."]
                    self.model.say = lambda messages, h=heard: h.append(messages) or ("It is an Uno." if results(messages) else [("find", {"query": "board:uno"})])
                    cid = self.chat(agent=pid)
                    self.page.send("prompt", session=cid, prompt=text("What is an Uno?"))
                    self.assertEqual(self.page.event("stop", cid), {"stopReason": "end_turn"})
                    self.assertEqual(len(heard), 2)
                    self.assertIn("Arduino Uno", results(heard[1])[0])
                    self.assertEqual([m.get("reasoning_content") for m in heard[1] if m["role"] == "assistant"], ["Checking board card."])

                    # Runtime 401 redacts the key cleanly fail-closed
                    self.model.say = lambda messages: 401
                    self.page.send("prompt", session=cid, prompt=text("Check again"))
                    err = self.page.event("error", cid)["message"]
                    self.assertIn("Bearer (hidden)", err)
                    self.assertNotIn(KEY, err)

                    # Clearing the key returns auth to unauthenticated
                    cleared = self.page.do("PUT", "/api/agents/" + pid, {"api_key": None})
                    self.assertEqual((cleared["auth"], cleared["api_key"]["set"]), ({"state": "unauthenticated"}, False))
                    thoughts = "".join(m["data"]["content"]["text"] for m in self.page.messages if m["t"] == "event" and m["session"] == cid and m["kind"] == "acp" and m["data"].get("sessionUpdate") == "agent_thought_chunk")
                    self.assertEqual(thoughts, "Checking board card." * 2)

            # Verify a saved base_url override routes live agent_loop.py qwen traffic to the override server
            alt = Model()
            self.addCleanup(alt.server_close)
            self.addCleanup(alt.shutdown)
            alt.check_auth = True
            alt.models = [{"id": "qwen3-coder-plus"}]
            self.app.store.put("place qwen", alt.url)
            try:
                via_alt = self.page.do("PUT", "/api/agents/qwen", {"api_key": KEY})
                self.assertEqual((via_alt["base_url"], [o["value"] for o in via_alt["config_options"][0]["options"]]), (alt.url, ["qwen3-coder-plus"]))
            finally:
                self.page.do("PUT", "/api/agents/qwen", {"base_url": None, "api_key": None})

    def test_a_crash(self):
        """monitor says what a crash means and where it was. RA is where the function returns to, so the call is just before it."""
        self.page.serial = (b"counting\r\nGuru Meditation Error: Core  0 panic'ed (Store access fault). Exception was unhandled.\r\n\r\nCore  0 register dump:\r\n"
                            b"MEPC    : 0x42000122  RA      : 0x42000148  SP      : 0x3fc9a2e0  GP      : 0x3fc91c00  \r\n")
        crash = self.page.run("monitor", {"seconds": 0.5}, self.chat("sim:uno"))["crash"]
        self.assertEqual(crash, {"reason": "the processor stopped: Store access fault", "where": ["0x42000122", "0x42000146"]})
        for words, reason, where in (           # from an ESP32-S3: a call to NULL, and a full stack while the other core was printing, too
                ("Guru Meditation Error: Core  1 panic'ed (InstrFetchProhibited). Exception was unhandled.\n\nCore  1 register dump:\nPC      : 0x00000000  PS      : 0x00060230  A0      : 0x820029ec  \n"
                 "A6      : 0x3fcebe38  A7      : 0x3fc98a8c  A8      : 0x820023e5  A9      : 0x3fcebda0  \n\nBacktrace: 0xfffffffd:0x3fcebdc0 0x420029e9:0x3fcebe00\n",
                 "the processor stopped: InstrFetchProhibited", ["0x420023e2", "0xfffffffd", "0x420029e9"]),
                ("E (685108) task_wdt: esp_task_wdt_reset(707): tGausrku  nMoetd iftoautnido\nn\n Error: Core  1 panic'ed (Unhandled debug exception). \nDebug exception reason: Stack canary watchpoint "
                 "triggered (loopTask) \nCore  1 register dump:\nPC      : 0x4202751f  PS      : 0x00060236  \n\nBacktrace: 0x4202751c:0x3fce6f50 0x42002145:0x3fce6f70\n",
                 "the task loopTask needs a bigger stack", ["0x4202751f", "0x42002145"]),
                ("Guru Meditation Error: Core  0 panic'ed (Stack protection fault). \n\nDetected in task \"digger\" at 0x42000030\nStack pointer: 0x3fc94540\nStack bounds: 0x3fc9458c - 0x3fc94f80\n\n"      # an ESP32-C3
                 "Core  0 register dump:\nMEPC    : 0x42000048  RA      : 0x42000060  SP      : 0x3fc94540  \n", "the task digger needs a bigger stack", ["0x42000048", "0x4200005e"])):
            self.assertEqual(crashes.explain(words, "xtensa", None), {"reason": reason, "where": where})
        # A RISC-V chip prints a piece of its stack instead. 0x42000250 is a leftover there. check() has a frame of 16 bytes, work() one of 32, and the function from 0x42000300 on says nothing
        table = struct.pack("<16I", 0x42000100, 16 * 4 + 2, 4, 0, 0x42000200, 32 * 4 + 2, 4, 0, 0x42000300, 0xFFFFFFFE, 0, 0, 0x42000400, 0xFFFFFFFE, 0, 0)
        stack = [0x42000250, 0, 0, 0x42000210, 0x42000250, 0, 0, 0, 0, 0, 0, 0x42000330, 7, 0x42000220, 0, 0]
        said = lambda pc, ra, words: "MEPC    : 0x%08x  RA      : 0x%08x  SP      : 0x3fc90000  \nS0/FP   : 0x00000000  \n\nStack memory:\n%s" % (
            pc, ra, "".join("%08x: %s \n" % (0x3FC90000 + i * 4, " ".join("0x%08x" % w for w in words[i:i + 8])) for i in range(0, len(words), 8)))
        for notes, text, certain, guessed in (
                (table, said(0x42000110, 0x42000120, stack), [0x42000110, 0x4200020F, 0x4200032F], [0x4200021F]),
                (b"", said(0x42000110, 0x42000120, stack), [0x42000110], [0x4200011F, 0x4200024F, 0x4200020F, 0x4200032F, 0x4200021F]),          # a program without notes of the compiler
                (table, said(0x42000110, 0x42000120, [*stack[:3], 0x78787878, *stack[4:]]), [0x42000110], [0x4200024F, 0x4200021F]),        # it has overwritten its way back
                (table, said(0, 0x42000330, stack[-4:]), [0, 0x4200032F], [0x4200021F]),                # a call to NULL: only the register says from where
                (table, said(0x42000110, 0x42000210, [0]), [0x42000110, 0x4200020F], []),               # so big an array that the way back isn't in the piece
                (table, said(0x42000110, 0x42000120, [0]), [0x42000110], []),                           # the same, but the register has the way back of another call by now
                (table, said(0x42000110, 0x42000120, []) + said(0x42000110, 0x42000120, stack), [0x42000110], [])):          # this stack belongs to the next crash
            calls, sure = crashes.way_back(notes, text, {0x42000120, 0x42000210, 0x42000220, 0x42000250, 0x42000330}.__contains__)
            self.assertEqual([list(map(hex, part)) for part in (calls[:sure], calls[sure:])], [list(map(hex, part)) for part in (certain, guessed)])
        if os.name != "nt":                         # there a script can't take the place of a program
            bin, program = self.tmp / "bin", self.tmp / "program.elf"
            bin.mkdir()
            (bin / "riscv32-esp-elf-addr2line").write_text("#!%s\nimport sys\nfor a in sys.argv[4:]:\n    print('0x%%08x: f at a.c:%%d' %% (int(a, 16), int(a, 16) & 255))\n" % sys.executable)
            (bin / "riscv32-esp-elf-addr2line").chmod(0o755)
            program.write_bytes(elf(RISCV, (0x42000000, 0x42000000, struct.pack("<I", 0xEF) * 64)))      # nothing but calls, and no notes of the compiler
            self.enterContext(mock.patch.dict(os.environ, {"PATH": "%s:%s" % (bin, os.environ["PATH"])}))
            crash = crashes.explain("Core  0 panic'ed (Load access fault). Exception was unhandled.\n" + said(0x42000010, 0x42000020, [0, 0x42000030]), "riscv32", program)
            self.assertEqual(crash["where"], ["f at a.c:16", "possibly f at a.c:31", "possibly f at a.c:47"])

    @unittest.skipIf(os.name == "nt", "needs a program that is a script")
    def test_a_new_version(self):
        """GitHub only says the number. The new version has to start here before it takes the place of this one, and not while a board is being written."""
        uv, said, source = self.tmp / "uv", self.tmp / "said", "https://github.com/Keven-Crick/hardwire/archive/refs/tags/v9.0.0.tar.gz"
        uv.write_text("#!/bin/sh\nprintf '%%s\\n' \"$@\" > '%s'\necho 9.0.0\n" % said)          # whatever it is asked for, it starts version 9.0.0
        uv.chmod(0o755)
        self.enterContext(mock.patch.object(updates, "uv", lambda: str(uv)))

        def refused(way="update"):
            status, _, answer = self.page.ask("POST", "/api/" + way, {})
            return status, json.loads(answer)["error"]["message"]
        for self.newest, status, why in (("v9.0.0; touch pwned", 404, "no version number"), ("../../../x/y/archive/refs/tags/v9.0.0", 404, "no version number"), (None, 404, "no version number"),
                                         ("v0.9.9", 409, "is the latest version"), ("v9.0.1", 409, "doesn't start on this computer, so nothing was changed")):
            with self.subTest(self.newest):
                self.assertEqual(refused()[0], status)
                self.assertIn(why, refused()[1])
        self.newest = "v9.0.0"
        self.plugged = [{"vid": "303a", "pid": "8119", "product": "CoreS3", "serial": "S3", "place": "1-1", "ports": ["/dev/ttyNONE"], "disks": []}]
        self.app.devices.look()
        device = self.page.wait(lambda m: m["t"] == "devices" and m["devices"])["devices"][0]["id"]
        begun, written = threading.Event(), threading.Event()

        def flash(call):
            call.last_step()
            begun.set()
            written.wait(20)
        with mock.patch.dict(self.app.jobs.verbs, {"flash": flash}):
            flashing = threading.Thread(target=self.page.run, args=("flash", {"device": device, "path": "a.bin"}))
            flashing.start()
            self.assertTrue(begun.wait(10))
            self.assertEqual([refused(way) for way in ("update", "restart", "stop")], [(409, "flash is at work on M5Stack CoreS3 on /dev/ttyNONE and can't be stopped safely. Try again when it has finished.")] * 3)
            written.set()
            flashing.join(10)
        self.assertFalse(self.app.leaving.is_set())
        self.assertEqual(self.page.do("POST", "/api/update", {}), {"port": self.app.port})
        self.assertTrue(self.app.leaving.wait(10))      # not before the answer is out
        self.assertEqual(said.read_text().splitlines(), ["tool", "run", "--from", source, "hardwire", "--version"])
        self.assertEqual(self.app.next, {"install": [str(uv), "tool", "install", "--offline", "--force", source]})

    @unittest.skipIf(os.name == "nt", "there it has a window of its own")
    def test_an_update_in_the_terminal(self):
        """Nobody can start Hardwire before it is over. If the new version can't take the place of the old one, the command says so with its exit code."""
        folder = self.tmp / "own"
        folder.mkdir()
        with (folder / "try").open("w") as out:
            code = """import sys
from hardwire import __main__, store, updates
def try_out(version):
    try:
        store.lock(updates.pathlib.Path(sys.argv[1], "lock"))
    except updates.Refused as e:
        print(e.error["code"], flush=True)
    return [sys.executable, "-c", "import fcntl, sys; f = open(sys.argv[1]); fcntl.flock(f, fcntl.LOCK_EX | fcntl.LOCK_NB)", sys.argv[1] + "/lock"]
updates.latest, updates.try_out = lambda: "9.0.0", try_out
__main__.update(sys.argv[1])"""
            ended = subprocess.run([sys.executable, "-c", code, str(folder)], cwd=ROOT, stdin=subprocess.DEVNULL, stdout=out, stderr=subprocess.PIPE, text=True)
        self.assertEqual((ended.returncode, "BlockingIOError" in ended.stderr, (folder / "try").read_text()), (1, True, "Getting Hardwire 9.0.0 ...\nbusy\n"), ended.stderr)

    @unittest.skipIf(os.name == "nt", "there the next one has a window of its own")
    def test_it_starts_again(self):
        """Restarted in the page, Hardwire stays in its terminal, moves to the port that the user has chosen, and lets the open page in, also after the next restart.
        It doesn't go to a port that another program has. Stopped, it ends."""
        with contextlib.closing(Store(self.tmp / "own")) as store:
            store.put("settings", {"check_updates": False})
        p = self.enterContext(subprocess.Popen([sys.executable, "-m", "hardwire", "--data", str(self.tmp / "own"), "--port", "0", "--no-open"], cwd=ROOT, stdout=subprocess.PIPE, text=True))
        self.addCleanup(p.kill)
        link = lambda: next(line for line in p.stdout if "token=" in line).split()[-1]
        first = link()
        at = types.SimpleNamespace(link=lambda: first, url=first.partition("/?")[0], port=urllib.parse.urlsplit(first).port)
        page = Page(at)
        with socket.create_server(("127.0.0.1", 0)) as free:
            port = free.getsockname()[1]
        page.do("PUT", "/api/settings", {"port": port})
        self.assertEqual(page.do("POST", "/api/restart", {}), {"port": port})
        next(line for line in p.stdout if "Starting again" in line)
        at.url, at.port = link().partition("/?")[0], port
        self.assertEqual((at.url, page.do("GET", "/api/state")["settings"]["port"]), ("http://127.0.0.1:%d" % port, port))
        self.assertEqual(page.ask("GET", "/api/state", Cookie=None)[0], 401)
        page.cookie = page.ask("GET", "/")[1]["Set-Cookie"].split(";")[0]        # as a browser does. The old one has the old port in its name
        with socket.create_server(("127.0.0.1", 0)) as other:
            page.do("PUT", "/api/settings", {"port": other.getsockname()[1]})
            self.assertEqual(page.ask("POST", "/api/restart", {})[0], 409)
        page.do("PUT", "/api/settings", {"port": port})
        self.assertEqual(page.do("POST", "/api/restart", {}), {"port": port})
        link()
        self.assertEqual(page.ask("GET", "/api/state")[0], 200)
        page.do("POST", "/api/stop", {})
        self.assertEqual(p.wait(30), 0)
        page.read.close()
        page.sock.close()

    def test_waveshare_amoled(self):
        for name in ("esp32-s3-touch-amoled-2.41", "s3 amoled 2.41", "Waveshare AMOLED 2.41"):
            self.assertEqual(boards.find(name)["id"], "waveshare-s3-amoled-2-41")
        for name in ("esp32-s3-touch-amoled-1.43", "s3 amoled 1.43", "Waveshare AMOLED 1.43-B"):
            self.assertEqual(boards.find(name)["id"], "waveshare-s3-amoled-1-43")
        for name in ("esp32-s3-touch-amoled-1.75c", "s3 amoled 1.75c", "Waveshare AMOLED 1.75C", "amoled 1.75c"):
            self.assertEqual(boards.find(name)["id"], "waveshare-s3-amoled-1-75c")
        for name in ("esp32-s3-touch-amoled-1.75", "s3 amoled 1.75", "Waveshare AMOLED 1.75", "amoled 1.75", "Waveshare AMOLED 1.75-B"):
            self.assertEqual(boards.find(name)["id"], "waveshare-s3-amoled-1-75")
        self.assertEqual(boards.find("s3 amoled 1.8")["id"], "waveshare-s3-amoled-1-8")
        chat = self.chat()
        card_c = self.tool(chat, "find", {"query": "board:waveshare-s3-amoled-1-75c"})[1][0]["text"]
        self.assertIn("32768 KB flash", card_c)
        self.assertIn("CST9217", card_c)
        self.assertIn("sim:waveshare-s3-amoled-1-75c", card_c)
        card_p = self.tool(chat, "find", {"query": "board:waveshare-s3-amoled-1-75"})[1][0]["text"]
        self.assertIn("16384 KB flash", card_p)
        self.assertIn("TCA9554", card_p)
        self.assertIn("sim:waveshare-s3-amoled-1-75", card_p)

    def test_esp32_c3_supermini(self):
        for name in ("esp32-c3-supermini", "esp32-c3 supermini", "c3 supermini", "c3 super mini", "nologo esp32c3 super mini"):
            self.assertEqual(boards.find(name)["id"], "esp32-c3-supermini")
        chat = self.chat()
        card = self.tool(chat, "find", {"query": "board:esp32-c3-supermini"})[1][0]["text"]
        self.assertIn("4096 KB flash", card)
        self.assertIn("nologo_esp32c3_super_mini", card)
        self.assertIn("sim:esp32-c3-supermini", card)
        self.assertIn("GPIO8", card)

    def test_boards(self):
        self.assertGreater(len(boards.all()), 40)
        chat = self.chat()
        for name in ("stm32u5", "nucleo-u575zi-q", "b-u585i-iot02a"):
            card = self.tool(chat, "find", {"query": "board:" + name})[1][0]["text"]
            self.assertIn("STMicroelectronics:stm32:", card)
            self.assertIn("STM32_Programmer_CLI", card)
        # With the settings for an Espressif chip in general, Serial prints to its pins. With those for a certain board, or with CDCOnBoot, it is the USB port. No card may say both
        for name, to_pins in (("esp32-s3", True), ("esp32-s3-devkitc-1", True), ("esp32-c5-devkitc-1", True), ("xiao-esp32-s3", False), ("waveshare-s3-amoled-1-43", False), ("waveshare-c6-lcd-1-47", False)):
            card = self.tool(chat, "find", {"query": "board:" + name})[1][0]["text"]
            self.assertEqual(("Serial prints to GPIO" in card, "Serial is the USB port" in card), (to_pins, not to_pins), name)
        for vid, pid, port, mode, chip, board in (
                ("2341", "0043", True, "app", "atmega328p", "uno"), ("2341", "0042", True, "app", "atmega2560", "mega"), ("2341", "0036", True, "bootloader", "atmega32u4", "leonardo"),
                ("2e8a", "0003", False, "bootloader", "rp2040", "rp2040"), ("2e8a", "000f", False, "bootloader", "rp2350", "rp2350"), ("2e8a", "000f", True, "app", "rp2350", "rp2350"),
                ("303a", "8119", True, "app", "esp32-s3", "m5stack-cores3"), ("16c0", "0478", False, "bootloader", None, None), ("0483", "374b", True, "probe", None, None),
                ("303a", "1001", True, "app", None, None), ("1a86", "7523", True, "app", None, None), ("ffff", "0001", True, "app", None, None)):
            with self.subTest(usb=vid + ":" + pid, port=port):
                says = boards.match(vid, pid, port)
                self.assertEqual((says["mode"], says["chip"], says["board"]), (mode, chip, board))
        self.assertIn("esp32-c6", boards.match("303a", "1001", True)["candidates"])
        self.assertIn("cyd", boards.match("1a86", "7523", True)["candidates"])
        # Cheap boards all have the same serial number. Each stays itself while others come and go, or the wrong one would be flashed
        one, two = ({"vid": "10c4", "pid": "ea60", "product": "CP2102", "serial": "0001", "place": place, "ports": [place], "disks": []} for place in ("1-1", "1-2"))

        def plug(*found):
            self.plugged = found
            self.app.devices.look()
            return {row["port"]: row["id"] for row in self.app.devices.list()}
        first, both = plug(one), plug(two, one)
        self.assertEqual((len(set(both.values())), both["1-1"]), (2, first["1-1"]))
        self.assertEqual((plug(two), plug(one, two)), ({"1-2": both["1-2"]}, both))
        with self.assertRaises(Refused):
            boards.find("esp32-s9")
        own = {**json.loads((ROOT / "hardwire" / "boards" / "rp2040.json").read_text()), "id": "my-chip", "boards": [], "flash": [{"with": "sh -c"}]}
        (self.tmp / "data" / "boards" / "my-chip.json").write_text(json.dumps(own))
        with self.assertRaisesRegex(Refused, "flash.0.with is not one of the accepted values"):      # a board file can't bring its own commands
            boards.read(self.tmp / "data" / "boards" / "my-chip.json")

    def test_wrong_images(self):
        """An image that is damaged, changed, too big or for another chip never reaches a board."""
        good, uf2, id = (FIRMWARE / "uno-bench.hex").read_bytes(), (FIRMWARE / "pico-bench.uf2").read_bytes(), self.chat("sim:uno")
        esp = lambda chip: b"\xe9\x01\x02\x20" + bytes(8) + struct.pack("<H", chip) + bytes(1010)
        qemu = next(b for b in boards.all().values() if (b.get("sim") or {}).get("runner") == "qemu" and b["flash"][0].get("address") == "0x0")       # it can't take everything that the page can
        there = "sim:" + qemu["id"]
        uno, pico, mega = linked("uno-bench.hex", AVR), linked("pico-bench.uf2", ARM), b"\4\0\0\0\x2d\0\0\0\1\0\0\0AVR\0" + bytes(32) + b"\0atmega2560\0"          # what avr-gcc notes about the chip
        for name, data, device, code, why in (
                ("cut.hex", good[:-20], "sim:uno", "wrong_image", "cut off|damaged"), ("bad.hex", good.replace(b"0C94", b"0C95", 1), "sim:uno", "wrong_image", "Line 1 of the .hex file is damaged"),
                ("mega.hex", b":020000040001F9\n:0400000001020304F2\n:00000001FF\n", "sim:uno", "wrong_image", "more flash"), ("pico.uf2", uf2, "sim:uno", "wrong_image", "takes .hex files"),
                ("rp2350.uf2", uf2.replace(struct.pack("<I", 0xE48BFF56), struct.pack("<I", 0xE48BFF59)), "sim:pico", "wrong_image", "another chip"), ("cut.uf2", uf2[:-1], "sim:pico", "wrong_image", "cut off"),
                ("c3.bin", esp(5), "sim:esp32-s3", "wrong_image", "another chip than the esp32-s3"), ("c3_on_c6.bin", esp(5), "sim:esp32-c6", "wrong_image", "another chip than the esp32-c6"), ("text.bin", b"hello" * 999, "sim:esp32-s3", "wrong_image", "not an image"),
                ("short.bin", b"\xe9", "sim:esp32-s3", "wrong_image", "not an image"), ("large.bin", b"\xe9\x01\x02\x50" + esp(qemu["image"]["esp_chip_id"])[4:], there, "wrong_image", "with 32 MB"), ("photo.png", b"x", "sim:uno", "wrong_image", "not a .bin"),
                ("cut.elf", uno[:-1], "sim:uno", "wrong_image", "cut off"), ("pc.elf", uno[:4] + b"\2" + uno[5:], "sim:uno", "wrong_image", "64-bit"), ("uno.elf", uno, "sim:pico", "wrong_image", "for an AVR processor"),
                ("mega.elf", uno + mega, "sim:uno", "wrong_image", "for the atmega2560"), ("pico2.elf", linked("pico2-bench.uf2", ARM), "sim:pico", "wrong_image", "for the rp2350"), ("sum.elf", pico[:300] + b"\1" + pico[301:], "sim:pico", "wrong_image", "checksum"),
                ("stm32.elf", elf(ARM, (0x08000000, 0x08000000, b"code")), "sim:pico", "wrong_image", "begins at the address 0x08000000"), ("far.elf", elf(AVR, (0, 0, b"code"), (0x700000, 0x700000, b"far away")), "sim:uno", "wrong_image", "ends at 0x00008000"),
                ("twice.elf", elf(AVR, (0, 0, b"code"), (3, 3, b"code")), "sim:uno", "wrong_image", "same address"), ("app.elf", elf(RISCV, (0x42000020, 0x42000020, b"code")), "sim:esp32-c3", "wrong_image", "table of partitions")):
            with self.subTest(name=name):
                (self.project / name).write_bytes(data)
                error = self.page.run("flash", {"device": device, "path": name}, id)
                self.assertEqual(error.get("code"), code, error)
                self.assertRegex(error["message"], why)
        (self.project / "settings.bin").write_bytes(b"\x02" + b"\xff" * 4095)
        self.assertRegex(self.page.run("flash", {"device": there, "path": "settings.bin", "offset": "0x9000"}, id)["message"], "starts with an empty flash")
        (self.project / "good.hex").write_bytes(good)
        artifact = self.page.run("flash", {"path": "good.hex"}, id)["artifact"]
        self.assertEqual(self.page.loaded, good)
        self.page.loaded = None
        self.assertEqual(self.page.run("flash", {"device": "sim:pico", "artifact": artifact["id"]}, id)["code"], "wrong_image")
        (self.tmp / "data" / "artifacts" / artifact["id"]).write_bytes(good + b"\n")
        self.assertEqual(self.page.run("flash", {"artifact": artifact["id"]}, id)["code"], "damaged")
        self.assertIsNone(self.page.loaded)

    def test_an_elf_file(self):
        """The .elf file of a program becomes the very image that ships, for each kind of processor, and stays with it to explain a crash. Nothing goes where a boot loader is."""
        plain, id = lambda data: adapters.hex_ranges(data) if data[:1] == b":" else data, self.chat("sim:uno")
        for board, name, machine in (("pico", "pico-bench.uf2", ARM), ("pico2", "pico2-bench.uf2", ARM), ("esp32-c3", "esp32-c3-face.bin", RISCV), ("esp32-c6", "esp32-c6-face.bin", RISCV), ("esp32-s3", "esp32-s3-face.bin", XTENSA), ("uno", "uno-bench.hex", AVR)):
            with self.subTest(board=board):
                file, ships = linked(name, machine), (FIRMWARE / name).read_bytes()
                artifact = json.loads(self.page.ask("POST", "/api/artifacts?name=demo.elf&board=" + board, file)[2])
                self.assertEqual(artifact.get("name"), "demo" + name[-4:], artifact)        # the page goes by the ending
                self.assertEqual(plain(self.page.ask("GET", artifact["url"])[2]), plain(ships))
                self.assertEqual(self.app.store.elf(artifact["id"]).read_bytes(), file)
        (self.project / "demo").write_bytes(file)   # Rust gives them no ending
        self.assertEqual(self.page.run("flash", {"path": "demo"}, id)["artifact"]["name"], "demo.hex")
        self.assertEqual(plain(self.page.loaded), plain(ships))
        code, values = bytes(range(256)) * 20, b"first values"
        parts = lambda at: [(at, at, code), (at + len(code), 0x20000000, values)]
        for board, file, offset in (("samd21", elf(ARM, *parts(0x2000), page=0x10000), "0x2000"), ("ra4m1", elf(ARM, *parts(0x4000), (0x01010018, 0x01010018, b"the ID of the chip")), "0x4000"),
                                    ("ch32v003", elf(RISCV, *parts(0)), "0x08000000"),         # this one has its flash at both addresses
                                    ("stm32wb07", elf(ARM, *parts(0x10040000)), "0x10040000")):        # and this one not where other STM32 have it
            with self.subTest(board=board):
                self.assertEqual(adapters.from_elf(file, boards.get(board)), (code + values, "bin", offset))
        u5 = boards.get("stm32u575")
        image, kind, offset = adapters.from_elf(elf(ARM, *parts(0x08000000)), u5)
        self.assertEqual((image, kind, offset), (code + values, "bin", "0x08000000"))
        adapters.check(image, kind, u5, offset)
        with self.assertRaises(Refused):
            adapters.from_elf(elf(RISCV, *parts(0x08000000)), u5)
        for board, at, end in (("samd21", 0x2000, 0x40000), ("stm32wb07", 0x10040000, 0x10080000), ("stm32u575", 0x08000000, 0x08200000)):           # behind a boot loader, there is less room
            with self.subTest(end=board), self.assertRaisesRegex(Refused, "ends at 0x%08x" % end):
                adapters.from_elf(elf(ARM, *parts(at), (end - 1, end - 1, b"no")), boards.get(board))
        for at in (0x4000, 0x08004000):             # and this one has a boot loader that takes a .uf2 for the lower one
            image = adapters.from_elf(elf(RISCV, *parts(at)), boards.get("xiao-ch32x035"))[0]
            self.assertEqual((adapters.uf2_families(image), struct.unpack_from("<I", image, 12)[0], image[32:288]), ({0x699B62EC}, 0x4000, code[:256]))
        image = adapters.from_elf(elf(RISCV, (0x10000000, 0x10000000, bytes.fromhex("d3deffff42010111")), (0x10003010, 0x20000000, values)), boards.get("pico2"))[0]
        self.assertEqual((adapters.uf2_families(image), len(image) // 512), ({0xE48BFF5A}, 17))         # for its RISC-V processors. Its boot ROM wants whole sectors, up to the last page

    @unittest.skipIf(os.name == "nt", "needs a program that is a script")
    def test_a_copy_goes_back(self):
        """What was on a board can be put back exactly, all of it or a part, also if the board has more flash than its file says."""
        bin, chip = self.tmp / "bin", self.tmp / "chip"                 # chip: the flash memory of the board
        bin.mkdir()
        (bin / "esptool").write_text("""#!%s
import pathlib, sys
chip, args = pathlib.Path(%r), sys.argv[1:]
if args == ["version"]:
    sys.exit(print("5.7.0"))
while args[0].startswith("--"):
    del args[:2]
data = bytearray(chip.read_bytes())
if args[0] == "read-flash":
    at = int(args[1], 16)
    pathlib.Path(args[3]).write_bytes(data[at:len(data) if args[2] == "ALL" else at + int(args[2])])
elif args[0] == "flash-id":
    print("Chip type:          ESP32-S3 (QFN56) (revision v0.2)")
elif args[0] == "erase-flash":
    data = bytes([255]) * len(data)
elif args[0] == "write-flash":
    for at, file in zip(args[1::2], args[2::2]):
        part = pathlib.Path(file).read_bytes()
        data[int(at, 16):int(at, 16) + len(part)] = part
chip.write_bytes(data)
""" % (sys.executable, str(chip)))
        (bin / "esptool").chmod(0o755)
        self.enterContext(mock.patch.dict(os.environ, {"PATH": "%s:%s" % (bin, os.environ["PATH"])}))
        self.enterContext(mock.patch.object(self.app.devices, "open", lambda device: mock.Mock()))         # its serial port
        self.app.devices.tools(again=True)
        self.plugged = [{"vid": "303a", "pid": "1001", "product": "USB JTAG/serial debug unit", "serial": "S3", "place": "1-1", "ports": ["/dev/ttyNONE"], "disks": []}]
        self.app.devices.look()
        device = self.page.wait(lambda m: m["t"] == "devices" and m["devices"])["devices"][0]["id"]
        id, program = self.chat(device), lambda size: b"\xe9\x01\x02\x20" + bytes(8) + struct.pack("<H", 9) + bytes(2) + b"P" * size
        before = bytearray(b"\xff" * (8 << 20))
        for at, what in ((0, program(9000)), (0x9000, b"settings"), (5 << 20, b"files")):       # the board file says 4 MB
            before[at:at + len(what)] = what
        chip.write_bytes(before)
        unsure = self.page.run("dump", {"path": "all.bin"}, id)         # five chips have this USB id, and the error says how to find out
        self.assertEqual((unsure["code"], self.page.run(unsure["fix"]["name"], unsure["fix"]["arguments"], id)["device"]["board"]), ("which_board", "esp32-s3"))
        for chosen, board in (("xiao-esp32-c3", "esp32-s3"), ("waveshare-s3-amoled-1-8", "waveshare-s3-amoled-1-8")):       # what somebody chose stays, if the chip fits
            self.page.run("probe", {"device": device, "board": chosen}, id)
            self.assertEqual(self.page.run("probe", {"device": device}, id)["device"]["board"], board)
        self.assertEqual(self.page.run("dump", {"path": "all.bin"}, id)["sha256"], hashlib.sha256(before).hexdigest())
        self.assertEqual(self.page.run("dump", {"path": "part.bin", "offset": "0x9000", "size": 4096}, id)["size"], 4096)
        (self.project / "new.bin").write_bytes(program(70000))
        self.page.run("flash", {"path": "new.bin"}, id)
        self.assertNotEqual(chip.read_bytes(), before)
        self.page.run("erase", {"device": device}, id)
        self.assertEqual(self.page.run("flash", {"path": "all.bin"}, id).get("with"), "esptool")
        self.assertEqual(chip.read_bytes(), before)
        chip.write_bytes(before[:0x9000] + b"\xff" * 4096 + before[0xA000:])
        self.assertEqual(self.page.run("flash", {"path": "part.bin", "offset": "0x9000"}, id).get("with"), "esptool")
        self.assertEqual(chip.read_bytes(), before)
        self.assertEqual(self.page.run("flash", {"path": "part.bin"}, id)["code"], "wrong_image")      # at the start only a program makes sense
        for said, board in (("ESP32-D0WD-V3 (revision v3.1)", "esp32"), ("ESP32-U4WDH (revision v3.0)", "esp32"), ("ESP32-PICO-D4 (revision v1.1)", "esp32"), ("ESP8684H (QFN24) (revision v1.2)", "esp32-c2"),
                            ("ESP32-C6FH4 (QFN32) (revision v0.2)", "esp32-c6"), ("ESP32-P4 (revision v1.3)", "esp32-p4-v1"), ("ESP32-P4 (revision v3.1)", "esp32-p4")):
            with self.subTest(said=said), mock.patch.object(adapters, "run", return_value=["Chip type:          " + said]):
                self.assertEqual(self.page.run("probe", {"device": device}, id)["device"]["board"], board)

    def test_esptool_bridge_read_baud_and_pio_penv(self):
        """CP210x/CH34x bridges default to 115200 on esptool read-flash, the chip's own USB port to 2000000; locate() finds PlatformIO penv tools."""
        for vid, how, want in (
            ("10c4", {"chip": "esp32"}, "115200"),
            ("1a86", {"chip": "esp32"}, "115200"),
            ("303a", {"chip": "esp32s3"}, "2000000"),
            ("0403", {"chip": "esp32"}, "460800"),
            ("10c4", {"chip": "esp32", "baud": 230400}, "230400"),
        ):
            argv = adapters.READ["esptool"]("esptool", "5.6.0", how, {"port": "/dev/ttyUSB0", "vid": vid, "pid": "1001"}, "out.bin", None, None)
            self.assertEqual(argv[argv.index("--baud") + 1], want, (vid, how))
        home = self.tmp / "empty_home"
        pio_home = self.tmp / "pio_home"
        penv_bin = pio_home / "penv" / ("Scripts" if os.name == "nt" else "bin")
        penv_bin.mkdir(parents=True)
        exe = ".exe" if os.name == "nt" else ""
        for tool in ("pio", "esptool"):
            t = penv_bin / (tool + exe)
            t.write_text("#!/bin/sh\n", encoding="utf-8")
            t.chmod(0o755)
        env = {"HOME": str(home), "USERPROFILE": str(home), "PATH": "", "ARDUINO_DIRECTORIES_DATA": str(home / "no_arduino"), "PLATFORMIO_CORE_DIR": str(pio_home)}
        with mock.patch.dict(os.environ, env, clear=False), mock.patch.object(shutil, "which", return_value=None):
            self.assertEqual(probe.locate("pio", "platformio"), str(penv_bin / ("pio" + exe)))
            self.assertEqual(probe.locate("esptool", "esptool.py"), str(penv_bin / ("esptool" + exe)))

    @unittest.skipIf(os.name == "nt", "needs a program that is a script")
    def test_a_copy_goes_back_through_a_probe(self):
        """The same for a chip on an ST-Link, whose flash doesn't begin at 0. Nothing outside of its flash is read or written."""
        bin, chip = self.tmp / "bin", self.tmp / "chip"
        bin.mkdir()
        (bin / "STM32_Programmer_CLI").write_text("""#!%s
import pathlib, sys
chip, args = pathlib.Path(%r), sys.argv[1:]
if args == ["--version"]:
    sys.exit(print("STM32CubeProgrammer v2.23.0"))
data = bytearray(chip.read_bytes())
place = lambda at, size: slice(int(at, 16) - 0x10040000, int(at, 16) - 0x10040000 + size) if 0x10040000 <= int(at, 16) <= 0x10080000 - size else sys.exit("Error: no flash there")
assert args[:3] == ["-c", "port=SWD", "mode=hwRstPulse"]
if args[3] == "-r":
    pathlib.Path(args[6]).write_bytes(data[place(args[4], int(args[5]))])
elif args[3] == "-w" and args[6:] == ["-v", "-rst"]:
    part = pathlib.Path(args[4]).read_bytes()
    data[place(args[5], len(part))] = part
elif args[3:] == ["-e", "all"]:
    data = bytes([255]) * len(data)
else:
    assert args[3:] == ["-rst"]
chip.write_bytes(data)
""" % (sys.executable, str(chip)))
        (bin / "STM32_Programmer_CLI").chmod(0o755)
        self.enterContext(mock.patch.dict(os.environ, {"PATH": "%s:%s" % (bin, os.environ["PATH"])}))
        self.app.devices.tools(again=True)
        self.plugged = [{"vid": "0483", "pid": "374f", "product": "STLINK-V3", "serial": "W", "place": "1-1", "ports": [], "disks": []}]
        self.app.devices.look()
        device = self.page.wait(lambda m: m["t"] == "devices" and m["devices"])["devices"][0]["id"]
        self.page.run("probe", {"device": device, "board": "stm32wb07"})
        id, before = self.chat(device), (b"program" * 9000).ljust(252 << 10, b"\xff") + b"pairings" * 512
        chip.write_bytes(before)
        self.assertEqual(self.page.run("dump", {"path": "all.bin"}, id).get("sha256"), hashlib.sha256(before).hexdigest())
        self.assertEqual(self.page.run("dump", {"path": "part.bin", "offset": "0x1007f000"}, id).get("size"), 4096)
        self.page.run("erase", {"device": device}, id)
        self.assertEqual(chip.read_bytes(), b"\xff" * len(before))
        self.assertEqual(self.page.run("flash", {"path": "all.bin"}, id).get("with"), "STM32_Programmer_CLI")
        self.assertEqual(chip.read_bytes(), before)
        self.assertEqual(self.page.run("reset", {}, id).get("into"), "app")
        # with probe-rs installed alongside STM32CubeProgrammer, explicit "with" picks probe-rs for flash, erase and reset
        seen = self.tmp / "probe_rs.log"
        (bin / "probe-rs").write_text("""#!%s
import pathlib, sys
args = sys.argv[1:]
if args == ["--version"]:
    sys.exit(print("probe-rs 0.32.0"))
with pathlib.Path(%r).open("a") as f:
    f.write(" ".join(args) + "\\n")
""" % (sys.executable, str(seen)))
        (bin / "probe-rs").chmod(0o755)
        self.app.devices.tools(again=True)
        self.assertEqual(self.page.run("flash", {"path": "all.bin"}, id).get("with"), "STM32_Programmer_CLI")
        self.assertEqual(self.page.run("flash", {"path": "all.bin", "with": "probe-rs"}, id).get("with"), "probe-rs")
        self.assertEqual(self.page.run("erase", {"device": device, "with": "probe-rs"}, id).get("with"), "probe-rs")
        self.assertEqual(self.page.run("reset", {"with": "probe-rs"}, id).get("with"), "probe-rs")
        lines = seen.read_text().splitlines()
        self.assertTrue(any(l.startswith("download --chip STM32WB07CC --binary-format bin --base-address 0x10040000 ") for l in lines), lines)
        self.assertIn("erase --chip STM32WB07CC", lines)
        self.assertGreaterEqual(lines.count("reset --chip STM32WB07CC"), 2)
        for verb, args, code in (("dump", {"path": "other.bin", "with": "probe-rs"}, "not_possible"),
                                 ("flash", {"path": "all.bin", "with": "esptool"}, "not_possible"),
                                 ("flash", {"path": "all.bin", "with": "st-flash"}, "tool_missing")):
            out = self.page.run(verb, args, id)
            self.assertEqual(out.get("code"), code, (verb, args, out))
        sim_id = self.chat("sim:uno")
        self.assertEqual(self.page.run("reset", {"with": "probe-rs"}, sim_id).get("code"), "not_possible")

    @unittest.skipIf(os.name == "nt", "needs a program that is a script")
    def test_the_right_one_of_two_boards(self):
        """OpenOCD and the programs for debug probes look for a board themselves and take the first one that fits. They have to hear which one is meant."""
        seen, path = self.tmp / "seen.log", os.environ["PATH"]
        self.enterContext(mock.patch.dict(os.environ))

        def install(version, *programs):
            bin = self.tmp / version
            bin.mkdir()
            for program in programs:
                (bin / program).write_text("""#!%s
import pathlib, sys
if sys.argv[1:] == ["--version"]:
    sys.exit(print("Version %s"))
pathlib.Path(%r).write_text("\\n".join(sys.argv[1:]))
while c := sys.stdin.read(1):
    if c == "\\x1a":
        print("\\n> 0 ", end=c, flush=True)
""" % (sys.executable, version, str(seen)))
                (bin / program).chmod(0o755)
            os.environ["PATH"] = "%s:%s" % (bin, path)
            self.app.devices.tools(again=True)

        def plug(*boards):
            self.plugged = [{"vid": usb[:4], "pid": usb[5:], "product": "", "serial": serial, "place": place, "ports": ["/dev/tty" + place], "disks": []} for usb, serial, place in boards]
            self.app.devices.look()
            return [next(i for i, at in self.app.devices.places.items() if at == place and i in self.app.devices.rows) for _, _, place in boards]

        def told(device, board, verb, **how):
            """-> what the program was told about which board is meant, or why it wasn't started"""
            seen.unlink(missing_ok=True)
            self.page.run("probe", {"device": device, "board": board})
            said = self.page.run(verb, {"device": device, **how})
            if "code" in said:
                return said["code"]
            words = seen.read_text().splitlines()
            return next((" ".join(words[i:i + 2]) if w in ("--serial", "--probe") else w for i, w in enumerate(words) if w.startswith(("adapter", "--serial", "--probe", "sn="))), None)
        halt = lambda device, board="xiao-esp32-s3": told(device, board, "debug", action="halt")
        one, two, cp2102, odd = ("303a:1001", "AA:01", "1-1"), ("303a:1001", "AA:02", "1-2"), ("10c4:ea60", "0001", "1-3"), ("303a:1001", "x [exec id]", "1-4")
        install("0.12.0", "openocd", "st-flash", "probe-rs", "STM32_Programmer_CLI", "wlink")
        first, second, bridge = plug(one, two, cp2102)
        self.assertEqual((halt(first), halt(second)), ("adapter serial AA:01", "adapter serial AA:02"))
        self.assertEqual(halt(bridge, "esp32-devkitc"), None)      # its debug probe is another USB device
        self.assertEqual([halt(d) for d in plug(two, cp2102)[:1]], [None])
        self.assertEqual([halt(d) for d in plug(odd, two)], ["which_board", "adapter serial AA:02"])       # what a board says about itself never gets into the script
        first, second = plug(("0483:374e", "S1", "2-1"), ("0483:374e", "S2", "2-2"))
        for program, words in (("st-flash", "--serial S2"), ("probe-rs", "--probe 0483:374e:S2"), ("STM32_Programmer_CLI", "sn=S2")):
            with self.subTest(program=program):
                self.assertEqual((told(second, "nucleo-u575zi-q", "reset", **{"with": program}), told(second, "nucleo-u575zi-q", "erase", **{"with": program})), (words, words))
        self.assertEqual([told(d, "ch32v203", "reset") for d in plug(("1a86:8010", "W1", "3-1"), ("0483:374e", "S2", "2-2"))[:1]], [None])
        self.assertEqual([told(d, "ch32v203", "reset") for d in plug(("1a86:8010", "W1", "3-1"), ("1a86:8010", "W2", "3-2"))], ["which_board"] * 2)      # not every version can be told
        install("0.11.0", "openocd")
        self.assertEqual([halt(d) for d in plug(one, two)], ["which_board"] * 2)
        self.assertEqual([halt(d) for d in plug(one)], [None])

    def plug_in(self, *said):
        """A XIAO ESP32-S3 that has already said something, without a chip -> its id, and both ends of its serial port"""
        chip, port = os.openpty()
        self.addCleanup(os.close, port)
        for words in said:
            os.write(chip, words)
        self.plugged = [{"vid": "303a", "pid": "1001", "product": "USB JTAG/serial debug unit", "serial": "S1", "place": "1-1", "ports": [os.ttyname(port)], "disks": []}]
        self.app.devices.look()
        return next(iter(self.app.devices.rows)), chip, port

    @unittest.skipIf(os.name == "nt", "needs a serial port without a board")
    def test_a_board_that_sleeps(self):
        """Many boards leave USB while they sleep. monitor waits and goes on with the new port. Nothing that came before the port was open is lost, and what the board
        has heard of itself, because Linux opens a new port with echo on, doesn't become a part of our next command."""
        device, chip, port = self.plug_in()
        self.page.run("probe", {"device": device, "board": "xiao-esp32-s3"})
        again = []

        def board():
            os.read(chip, 100)
            os.write(chip, b"good night\n")
            time.sleep(0.2)
            self.plugged = []
            os.close(chip)
            time.sleep(0.5)
            again.append(self.plug_in(b"awake\n", b"21 deg"))
        threading.Thread(target=board, daemon=True).start()
        said = self.page.run("monitor", {"device": device, "send": "sleep", "until": "21 deg", "seconds": 20})
        self.assertEqual((said.get("lines"), said.get("found")), (["good night", "awake", "21 deg"], True), said)
        self.assertIn("came back", said["note"])
        self.assertEqual(again[0][0], device)
        self.page.run("monitor", {"device": device, "send": "info", "seconds": 0.1})
        self.assertEqual(os.read(again[0][1], 100).replace(b"\r", b""), b"awake\n21 deg\ninfo\n")

    @unittest.skipUnless(os.path.isdir("/proc/self/fd"), "only Linux says who has a port open")
    def test_a_port_that_another_program_has_open(self):
        """Not every program locks a port. Beside one that doesn't, each would get only parts of what the board says. So monitor names it, and leaves the settings and the bytes of the port alone"""
        import termios
        device, chip, port = self.plug_in(b"hello\n")
        was = termios.tcgetattr(port)
        with subprocess.Popen([sys.executable, "-c", "import os, sys; os.open(sys.argv[1], os.O_RDWR | os.O_NOCTTY); print(flush=True); sys.stdin.read()", os.ttyname(port)], stdin=subprocess.PIPE, stdout=subprocess.PIPE) as other:
            other.stdout.readline()
            self.assertIn("(process %d) has it open" % other.pid, self.page.run("monitor", {"device": device, "seconds": 0.1})["message"])
            self.assertEqual(termios.tcgetattr(port), was)
            other.stdin.close()
        self.assertEqual(self.page.run("monitor", {"device": device, "seconds": 0.5})["lines"], ["hello"])

    @unittest.skipIf(os.name == "nt", "needs a serial port without a board")
    def test_debug_on_a_real_board(self):
        """OpenOCD stays as long as the chip is stopped, because only the one that has stopped it can let the program go on unharmed. Every other verb lets it go on first.
        A running chip is stopped just for the moment in which its memory is read. All that time no other Hardwire on this computer can use the board, and this one can't while another does.
        The same goes for any other program, if the user has said how that locks the board."""
        bin, did = self.tmp / "bin", self.tmp / "did"
        bin.mkdir()
        did.touch()
        (bin / "openocd").write_text("""#!%s
import re, sys
if sys.argv[1:] == ["--version"]:
    sys.exit(print("Open On-Chip Debugger 0.12.0"))
out, said, stopped = open(%r, "a", buffering=1), "", False
print("began", file=out)
while c := sys.stdin.read(1):
    said += c
    if c != "\\x1a":
        continue
    words, failed, answer = (re.findall(r"catch {(.*)} said]", said) or [said[:-1]])[0], 0, ""
    said = ""
    if words == "shutdown":
        sys.exit(print("ended", file=out))
    if words.startswith("mdw"):
        failed, answer = (0, "0x3fc00000: 0000002a 0000002b ") if stopped else (1, "")
    if words == "reg":
        answer = "(1) ra (/32)\\n(32) pc (/32)\\n(2034) dpc (/32): 0x42000001"
    if words.startswith("set all"):
        answer = "".join("\\n%%s (/32): 0x4200000%%d" %% (name, i) for i, name in enumerate(re.findall("foreach r {(.*?)}", words)[0].split(), 1))
    if words == "[target current] curstate":
        answer = "halted" if stopped else "running"
    elif not words.startswith("foreach"):
        print(words.split()[0], file=out)
    stopped = {"halt": True, "resume": False}.get(words, stopped)
    print("\\n> %%d %%s" %% (failed, answer), end=c, flush=True)
""" % (sys.executable, str(did)))
        (bin / "openocd").chmod(0o755)
        self.enterContext(mock.patch.dict(os.environ, {"PATH": "%s:%s" % (bin, os.environ["PATH"])}))
        self.app.devices.tools(again=True)
        device = self.plug_in()[0]
        self.page.run("probe", {"device": device, "board": "xiao-esp32-s3"})

        def debug(action, **how):
            """-> the answer, and what OpenOCD had to do for it"""
            did.write_text("")
            return self.page.run("debug", {"device": device, "action": action, **how}), did.read_text().split()

        def rival():
            """Another Hardwire, which wants the same board -> its process, and what it says. It keeps the board until its stdin is closed"""
            p = subprocess.Popen([sys.executable, "-c", """import pathlib, sys
from hardwire import probe
probe.LOCKS = pathlib.Path(sys.argv[1])
try:
    held = probe.alone("1-1")
except probe.Refused as e:
    sys.exit(print(e))
print("mine", flush=True)
sys.stdin.read()""", str(self.tmp)], cwd=ROOT, stdin=subprocess.PIPE, stdout=subprocess.PIPE, text=True)
            self.addCleanup(p.communicate)
            return p, p.stdout.readline().strip()
        taken = "Another Hardwire on this computer is using that board right now."
        read, words = {"action": "read", "address": "0x3fc00000", "count": 2}, {"words": ["0x0000002a", "0x0000002b"]}
        self.assertEqual(debug(**read), (words, ["began", "mdw", "halt", "mdw", "resume", "ended"]))
        self.assertEqual(debug("halt"), ({"halted": True}, ["began", "halt"]))
        self.assertEqual(rival()[1], taken)
        self.assertEqual(debug(**read), (words, ["mdw"]))
        self.assertIn("debug has stopped the chip", self.page.run("monitor", {"device": device, "seconds": 0.1})["note"])
        self.assertEqual(debug("registers")[0], {"registers": {"dpc": "0x42000001"}, "halted": True})
        self.assertEqual(debug("resume"), ({"halted": False}, ["resume", "ended"]))
        self.app.devices.close(device)
        other, said = rival()
        self.assertEqual(said, "mine")
        for verb, how in (("debug", {"action": "halt"}), ("monitor", {"seconds": 0.1})):
            answer = self.page.run(verb, {"device": device, **how})
            self.assertEqual((answer.get("code"), answer.get("message")), ("busy", taken))
        other.communicate()

        rules, theirs = self.tmp / "board-locks.json", self.tmp / "bench-s1.lock"
        rules.write_text(json.dumps({"*": [str(self.tmp / "bench-{serial}.lock")], "cafe:0001": [str(self.tmp / "another board.lock")]}))
        with probe.lock(theirs):                    # each time a file is opened it needs a lock of its own, so this is like another program
            for verb, how in (("debug", {"action": "halt"}), ("monitor", {"seconds": 0.1})):
                answer = self.page.run(verb, {"device": device, **how})
                self.assertEqual((answer.get("code"), str(theirs) in answer.get("message", "")), ("busy", True), answer)
            with mock.patch.dict(os.environ, {"HARDWIRE_LOCKED": os.pathsep.join(["/another", str(theirs)])}):         # it has started this Hardwire
                self.assertEqual(debug(**read)[0], words)
        self.assertEqual(debug("halt")[0], {"halted": True})
        with self.assertRaises(Refused):
            probe.lock(theirs, "The chip is stopped.")
        self.assertEqual(debug("resume")[0], {"halted": False})
        for wrong in ("{", '{"*": "/one.lock"}', '{"*": ["one.lock"]}', '{"*": ["/{board}.lock"]}'):
            rules.write_text(wrong)
            self.assertEqual(self.page.run("debug", {"device": device, "action": "halt"}).get("code"), "unreadable", wrong)
        rules.unlink()
        probe.lock(theirs).close()
        self.page.run("probe", {"device": device, "board": "xiao-esp32-c3"})      # on RISC-V OpenOCD lists all registers too, but only reads those that somebody names
        self.assertEqual(debug("registers")[0], {"registers": {"ra": "0x42000001", "pc": "0x42000002", "dpc": "0x42000003"}, "halted": True})
        debug("resume")
        debug("halt")
        tried = []

        def dump(*_):                               # its port is closed for a program such as esptool
            tried.append(rival()[1])
            raise Refused("dump_failed", "No chip.")
        with mock.patch.object(adapters, "dump", dump):
            self.page.run("dump", {"device": device, "path": "all.bin"}, self.chat(device))
        other, said = rival()
        self.assertEqual((tried, said), ([taken], "mine"))
        other.communicate()
        self.assertEqual(did.read_text().split(), ["began", "halt", "resume", "ended"])
        debug("halt")
        openocd, self.plugged = self.app.devices.debuggers[device].p, []
        self.app.devices.look()
        openocd.wait(10)

    def test_build_diagnostics(self):
        first = "a.cpp:1: error: bad argument"
        note = "a.h:2: note: expected a pointer"
        tail = ["b.cpp:3: error: another error"] + ["building"] * 11
        self.assertIsNone(adapters.build_diagnostics(tail, tail[0]))
        self.assertEqual(adapters.build_diagnostics([first, note, note, tail[0], "noise", *tail], first), [note])
        many = ["error: %d %s" % (i, "x" * 400) for i in range(20)]
        self.assertEqual(adapters.build_diagnostics(many + tail, first), [line[:300] for line in many[:6]])

    @unittest.skipIf(os.name == "nt", "needs a program that is a script")
    def test_platformio_rebuild(self):
        """The agent sees a note buried in the build log and can rebuild without flashing."""
        session = self.chat("sim:uno")
        for section in ("protocol", "test"):
            failed, content = self.tool(session, "find", {"query": "skill:sensor-driver/" + section})
            self.assertFalse(failed, content)
            self.assertIn("manufacturer", content[0]["text"])
        (self.project / "platformio.ini").write_text("[env:other]\nboard = esp32dev\n[env:bench]\nboard = uno\n")
        pio = self.tmp / "pio"
        pio.write_text("""#!%s
import pathlib, shutil, sys
assert sys.argv[1:3] == ["run", "--project-dir"] and sys.argv[4:] == ["--environment", "bench"]
folder = pathlib.Path(sys.argv[3])
if (folder / "main.cpp").read_text() == "broken":
    print("main.cpp:1: error: wrong type")
    print("sensor.h:4: note: expected int")
    for i in range(15):
        print("building", i)
    sys.exit(1)
out = folder / ".pio/build/bench"
out.mkdir(parents=True)
shutil.copy(%r, out / "firmware.hex")
(out / "firmware.elf").touch()
""" % (sys.executable, str(FIRMWARE / "uno-bench.hex")))
        pio.chmod(0o755)
        args = {"name": "build", "arguments": {"path": ".", "board": "uno"}}
        source = self.project / "main.cpp"
        with mock.patch.object(self.app.devices, "tool", return_value=str(pio)):
            source.write_text("broken")
            failed, reply = self.tool(session, "run", args)
            self.assertTrue(failed, reply)
            error = reply["error"]
            self.assertEqual(error["message"], "main.cpp:1: error: wrong type")
            self.assertEqual(error["diagnostics"], ["sensor.h:4: note: expected int"])
            self.assertEqual(error["last_lines"], ["building %d" % i for i in range(3, 15)])
            source.write_text("fixed")
            failed, reply = self.tool(session, "run", args)
            self.assertFalse(failed, reply)
            self.assertIn("artifact", json.loads(reply[-1]["text"]))
            self.assertIsNone(self.page.loaded)

    @unittest.skipIf(os.name == "nt", "needs a program that is a script")
    def test_from_source_to_board(self):
        """A project folder can be flashed at once, and what the compiler says comes back. Stopped while it still compiles, nothing gets on the board."""
        bin, sketch = self.tmp / "bin", self.project / "blink" / "blink.ino"
        bin.mkdir()
        sketch.parent.mkdir()
        (bin / "arduino-cli").write_text("""#!%s
import pathlib, shutil, sys, time
args, out = sys.argv[1:], pathlib.Path(sys.argv[sys.argv.index("--output-dir") + 1] if "--output-dir" in sys.argv else ".")
if args == ["version"]:
    sys.exit(print("arduino-cli  Version: 9.9.9"))
code = pathlib.Path(args[-1], "blink.ino").read_text()
if "slow" in code:
    print("compiling", flush=True)
    time.sleep(60)
if "broken" in code:
    sys.exit("blink.ino:1:1: error: 'broken' was not declared in this scope")
out.mkdir(parents=True, exist_ok=True)
shutil.copy(%r, out / "blink.ino.hex")
(out / "blink.ino.elf").touch()
print("Sketch uses 14774 bytes (45%%) of program storage space.")
""" % (sys.executable, str(FIRMWARE / "uno-bench.hex")))
        (bin / "arduino-cli").chmod(0o755)
        self.enterContext(mock.patch.dict(os.environ, {"PATH": "%s:%s" % (bin, os.environ["PATH"])}))
        self.app.devices.tools(again=True)
        id = self.chat("sim:uno")
        elsewhere = self.tmp / "elsewhere"
        elsewhere.mkdir()
        (elsewhere / "elsewhere.ino").touch()
        (self.project / "link").symlink_to(elsewhere)
        for path in ("blink", "blink/blink.ino", "."):         # . has only this project in it. The other one is not in the folder of the chat
            self.page.loaded = None
            sketch.write_text("void setup() {}")
            done = self.page.run("flash", {"path": path}, id)
            self.assertEqual((done["artifact"]["name"], done["memory"]), ("blink-uno.hex", ["Sketch uses 14774 bytes (45%) of program storage space."]))
            self.assertEqual(self.page.loaded, (FIRMWARE / "uno-bench.hex").read_bytes())
        real, pins = (row["build"]["arduino"]["fqbn"] for row in (boards.get("xiao-esp32-c5"), boards.get("xiao-esp32-c5")["sim"]))
        self.assertNotEqual(real, pins)                 # QEMU has no USB port, so there Serial goes to the pins
        for target, args, fqbn in (("sim:xiao-esp32-c5", {}, pins), ("sim:xiao-esp32-c5", {"board": "xiao-esp32-c5"}, pins), ("sim:uno", {"board": "xiao-esp32-c5"}, real)):
            with self.subTest(target=target, args=args), mock.patch.object(adapters, "build", return_value=({"id": "0"}, [])) as build:
                self.page.run("build", {"path": "blink", **args}, self.chat(target))
                self.assertEqual(build.call_args[0][2]["build"]["arduino"]["fqbn"], fqbn)
        (self.project / "other").mkdir()
        (self.project / "other" / "platformio.ini").touch()
        self.assertEqual(self.page.run("build", {"path": "."}, id)["problems"][0]["accepted"], ["blink", "other"])
        self.page.loaded = None
        sketch.write_text("broken")
        failed = self.page.run("flash", {"path": "blink"}, id)
        self.assertEqual((failed["code"], failed["message"]), ("build_failed", "blink.ino:1:1: error: 'broken' was not declared in this scope"))
        sketch.write_text("slow")
        flashing = threading.Thread(target=self.page.do, args=("POST", "/api/run", {"name": "flash", "arguments": {"path": "blink"}, "session": id}))
        flashing.start()
        job = self.page.wait(lambda m: m["t"] == "job" and m["job"]["line"] == "compiling")["job"]
        self.assertEqual(self.page.do("POST", "/api/jobs/%s/cancel" % job["id"], {})["state"], "cancelled")
        flashing.join(10)
        self.assertIsNone(self.page.loaded)
        sketch.write_text("void setup() {}")
        image, late = self.app.store.image, []

        def writes(artifact):                           # from here on, because half a flash is worse than a late stop
            late.extend([] if late else self.page.ask("POST", "/api/jobs/%s/cancel" % self.app.jobs.running()[0]["id"], {}))
            return image(artifact)
        with mock.patch.object(self.app.store, "image", writes):
            self.assertEqual(self.page.run("flash", {"path": "blink"}, id)["artifact"]["name"], "blink-uno.hex")
        self.assertEqual((late[0], json.loads(late[2])["error"]["code"]), (409, "not_possible"))
        self.assertIsNotNone(self.page.loaded)

    @unittest.skipIf(os.name == "nt", "needs a serial port without a board")
    def test_a_pico_that_runs(self):
        """A Pico with a program on it can be flashed without anybody touching it. At 1200 baud it leaves at once and comes back as a drive."""
        import fcntl
        import termios
        drive, image = self.tmp / "drive", (FIRMWARE / "pico-bench.uf2").read_bytes()
        drive.mkdir()
        (self.project / "new.uf2").write_bytes(image)
        ends = os.openpty()                             # a port without control lines: using them fails, as with a board that has just left
        for end in ends:
            self.addCleanup(os.close, end)
        pico = {"vid": "2e8a", "product": "Pico", "serial": "E6", "place": "1-1"}
        runs, waits = {**pico, "pid": "000a", "ports": [os.ttyname(ends[1])], "disks": []}, {**pico, "pid": "0003", "ports": [], "disks": ["/dev/none"]}

        def board():
            for hears, becomes in ((lambda: termios.tcgetattr(ends[1])[4] == termios.B1200, waits), (lambda: any(f.stat().st_size == len(image) for f in drive.iterdir()), runs)):
                while not hears():
                    time.sleep(0.01)
                self.plugged = [becomes]
        self.enterContext(mock.patch.object(probe, "mounted", lambda disks: str(drive) if disks else None))
        self.plugged = [runs]
        self.app.devices.look()
        device = self.page.wait(lambda m: m["t"] == "devices" and m["devices"])["devices"][0]["id"]
        id = self.chat(device)
        fcntl.flock(ends[1], fcntl.LOCK_EX)
        self.assertIn("Another program is using it", self.page.run("flash", {"path": "new.uf2"}, id)["message"])
        fcntl.flock(ends[1], fcntl.LOCK_UN)
        threading.Thread(target=board, daemon=True).start()
        done = self.page.run("flash", {"path": "new.uf2"}, id)
        self.assertEqual((done.get("with"), done.get("note")), ("uf2", None), done)
        self.assertEqual([f.read_bytes() for f in drive.iterdir()], [image])

    @unittest.skipIf(os.name == "nt", "needs a serial port without a board")
    def test_a_program_with_a_usb_port_of_its_own(self):
        """With a USB keyboard on it, an ESP32-S3 has another USB port than its own. At 1200 baud it goes to its boot loader, where esptool can work, and it stays the same device
        for us. OpenOCD would take another board, so it isn't started."""
        import termios
        bin, said = self.tmp / "bin", self.tmp / "said"
        bin.mkdir()
        for name in ("esptool", "openocd"):
            (bin / name).write_text("#!/bin/sh\ncase \"$1\" in version|--version) echo 5.7.0;; *) echo \"%s $*\" >> '%s'; echo 'Chip type: ESP32-S3 (QFN56) (revision v0.2)';; esac\n" % (name, said))
            (bin / name).chmod(0o755)
        self.enterContext(mock.patch.dict(os.environ, {"PATH": "%s:%s" % (bin, os.environ["PATH"])}))
        self.app.devices.tools(again=True)
        boot = {"vid": "303a", "pid": "1001", "product": "USB JTAG/serial debug unit", "serial": "AA:BB:CC:00:00:01", "place": "1-1", "ports": ["/dev/ttyBOOT"], "disks": []}
        for own in ({"vid": "2886", "pid": "0056", "product": "XIAO_ESP32S3"}, {"product": "ESP32S3_DEV"}, {"pid": "4001", "product": "Board in FS mode"}):       # the last one says nothing about the board
            with self.subTest(**own):
                ends = os.openpty()                 # a new one each time, because it keeps its 1200 baud
                for end in ends:
                    self.addCleanup(os.close, end)
                runs = {**boot, "serial": "AABBCC000001", "ports": [os.ttyname(ends[1])], **own}
                self.plugged = []
                self.app.devices.look()
                self.app.devices.left.clear()
                self.plugged = [runs]
                self.app.devices.look()
                said.write_text("")
                device, = self.app.devices.rows

                def board():
                    while termios.tcgetattr(ends[1])[4] != termios.B1200:
                        time.sleep(0.01)
                    self.plugged = [boot]
                    while "esptool" not in said.read_text():
                        time.sleep(0.01)
                    self.plugged = [runs]           # esptool has restarted it
                threading.Thread(target=board, daemon=True).start()
                self.assertEqual(self.page.run("probe", {"device": device})["device"]["chip"], "esp32-s3")
                self.assertEqual((said.read_text(), [*self.app.devices.rows]), ("esptool --port /dev/ttyBOOT flash-id\n", [device]))
                self.assertEqual((self.page.run("debug", {"device": device, "action": "halt"})["code"], "openocd" in said.read_text()), ("not_possible", False))
                board, self.plugged = self.app.devices.get(device)["board"], [boot]
                self.app.devices.look()
                self.assertEqual((self.app.devices.get(device)["board"], board is None), (board, False))      # we know it in its boot loader, too

    @unittest.skipIf(os.name == "nt", "needs programs that are shell scripts")
    def test_what_lasts_asks_first(self):
        """Burned fuses and an erased board can't be undone, so nothing happens unless the user says yes. Whatever stands in the arguments, no shell
        reads it."""
        tools, said = self.tmp / "bin; touch pwned", self.tmp / "said"
        tools.mkdir()
        said.touch()
        for name in ("esptool", "espefuse"):
            (tools / name).write_text("#!/bin/sh\nif [ \"$1\" = version ]; then echo 5.3.1; else printf '%%s\\n' \"$@\" >> '%s'; fi\n" % said)
            (tools / name).chmod(0o755)
        self.enterContext(mock.patch.dict(os.environ, {"PATH": "%s:%s" % (tools, os.environ["PATH"])}))
        self.app.devices.tools(again=True)
        self.plugged = [{"vid": "303a", "pid": "8119", "product": "CoreS3", "serial": "SECRET-SERIAL", "place": "1-1", "ports": ["/dev/ttyNONE"], "disks": []}]
        self.app.devices.look()
        device = self.page.wait(lambda m: m["t"] == "devices" and m["devices"])["devices"][0]
        self.assertEqual((device["board"], device["confidence"]), ("m5stack-cores3", "exact"))
        self.assertNotIn("SECRET", json.dumps(self.page.messages))
        self.enterContext(mock.patch.object(probe.serial_port, "touch", lambda port: self.plugged[0].update(pid="1001", product="USB JTAG/serial debug unit")))        # into its boot loader
        id = self.chat(device["id"])
        burn, erase = {"name": "fuses", "arguments": {"burn": {"DIS_USB_JTAG": "1"}}}, {"name": "erase", "arguments": {"device": device["id"]}}

        def ask(call, option, meanwhile=lambda: None):
            """The agent calls, the user answers -> the code of the error, if there is one"""
            box, before = [], said.read_text()
            asking = threading.Thread(target=lambda: box.append(self.tool(id, "run", call)))
            asking.start()
            question = self.page.event("permission", id)
            self.assertRegex(json.dumps(question), "never be undone|can't be undone")
            self.assertEqual(said.read_text(), before)
            meanwhile()
            self.page.send("permission", session=id, id=question["id"], optionId=option)
            asking.join(30)
            return box[0][1]["error"]["code"] if box[0][0] else None

        def exchange():
            self.plugged = [{**self.plugged[0], "serial": "ANOTHER"}]
        self.assertEqual([ask(call, option) for call in (burn, erase) for option in ("no", None)], ["declined"] * 4)
        self.assertEqual((ask(burn, "yes"), said.read_text().split()), (None, ["--chip", "esp32s3", "--port", "/dev/ttyNONE", "--do-not-confirm", "burn-efuse", "DIS_USB_JTAG", "1"]))
        self.assertEqual((ask(erase, "yes"), said.read_text().split()[-1]), (None, "erase-flash"))
        before = said.read_text()
        self.assertEqual((ask(burn, "yes", exchange), said.read_text()), ("changed", before))        # another board on the same port, while the question is open
        self.assertEqual(self.page.ask("POST", "/api/run", {"name": "fuses", "arguments": {"burn": {"A; touch pwned": "1"}}, "session": id})[0], 400)

    def test_an_stl_that_can_be_printed(self):
        """Hardwire says of any .stl whether its surface is closed, and what hangs in the air."""
        id, ends = self.chat(), [(x, y, z) for x in (0, 20) for y in (0, 10) for z in (0, 5)]
        sides = [(0, 1, 3, 2), (4, 6, 7, 5), (0, 4, 5, 1), (2, 3, 7, 6), (0, 2, 6, 4), (1, 5, 7, 3)]
        faces = [t for a, b, c, d in sides for t in ((a, b, c), (a, c, d))]
        plate = [(x - 3, y, z / 5 + 9) for x, y, z in ends]                      # wider than the box, and above it

        def look(name, *bodies):
            parts = [struct.pack("<12fH", 0, 0, 0, *(v for i in face for v in corners[i]), 0) for corners, body in bodies for face in body]
            (self.project / name).write_bytes(bytes(80) + struct.pack("<I", len(parts)) + b"".join(parts))
            return self.page.run("script", {"name": "print3d-enclosure/stl.py", "args": [name]}, id)["lines"][1:]
        self.assertEqual(look("box.stl", (ends, faces)), ["12 triangles, 20.00 x 10.00 x 5.00 mm, from (0.00, 0.00, 0.00)", "Closed. 1.00 cm3 of plastic if it is printed solid."])
        self.assertEqual(look("flat.stl", (ends, [*faces, (0, 0, 1)]))[1:], ["Closed. 1.00 cm3 of plastic if it is printed solid.", "Triangles without area: 1. A slicer leaves them out, so they do no harm."])
        self.assertIn("NOT CLOSED: 3 edges", look("open.stl", (ends, faces[1:]))[1])
        self.assertIn("INSIDE OUT", look("turned.stl", (ends, [face[::-1] for face in faces]))[1])
        self.assertIn("NOT ONE BODY: 18 edges", look("twice.stl", (ends, faces), (ends, faces))[1])
        self.assertIn("200 mm2 hang out by more than 45 degrees, the lowest at z = 9.00", look("plate.stl", (ends, faces), (plate, faces))[2])
        refused = self.page.run("script", {"name": "print3d-enclosure/stl.py", "args": ["box.stl", "open.stl", "--strict"]}, id)
        self.assertEqual((refused["code"], refused["message"]), ("script_failed", "Not ready to print: open.stl"))
        failed, answer = self.tool(id, "run", {"name": "script", "arguments": {"name": "print3d-enclosure/render.py", "args": ["box.stl", "--out=box.png"]}})        # an agent sees what it draws
        self.assertEqual((failed, [c["type"] for c in answer], base64.b64decode(answer[0].get("data", ""))), (False, ["image", "text"], (self.project / "box.png").read_bytes()))

    def test_scripts_stay_in_the_folder(self):
        """The script of a skill writes only into the folder of the chat, and only from there a picture comes back. Of an attached file it gets a copy."""
        id = self.chat()
        (self.project / "tiny.svd").write_text("<device><name>T</name><peripherals><peripheral><name>A</name><baseAddress>0x0</baseAddress><registers><register>"
                                               "<name>R</name><addressOffset>0x0</addressOffset></register></registers></peripheral></peripherals></device>")
        make = lambda *out: self.page.run("script", {"name": "bare-metal/svd2regs.py", "args": ["tiny.svd", "--chip", "tiny", "--source", "test", *out]}, id)
        make("--out=fine.json")
        made = (self.project / "fine.json").read_bytes()
        kept = self.app.media.find(self.app.media.add(made, "kept.json")["id"])["path"]
        for out in (["--out=" + str(self.tmp / "pwned=1.json")], ["--out=.."], ["--out", "../pwned"], ["--out=%s/pwned" % kept.parent], ["@pwned"], ["-o../pwned"]):
            with self.subTest(out=out):
                self.assertEqual(make(*out)["code"], "invalid_arguments")
        self.assertIn("lines", make("--source", "another", "--out=" + str(kept)))
        self.assertEqual(kept.read_bytes(), made)
        self.assertEqual(self.page.run("script", {"name": "bare-metal/elf.py", "args": ["$(touch pwned)", "; touch pwned"]}, id)["code"], "script_failed")
        self.assertEqual([p for top in (self.tmp, pathlib.Path.cwd()) for p in top.rglob("pwned*")], [])

        drawing, secret, late = lambda i: b"\x89PNG\r\n\x1a\n%d" % i, self.tmp / "secret.png", self.project / "late.png"
        files = {"fake.png": b"not a picture", "large.png": drawing(0).ljust(verbs.PICTURE + 1), **{"%d.png" % i: drawing(i) for i in range(10)}}
        for name, data in files.items():
            (self.project / name).write_bytes(data)
        secret.write_bytes(drawing(99))
        photo = self.app.media.add(drawing(98), "photo.png")
        seen = lambda *args: [self.app.media.find(i)["path"].read_bytes() for i in self.page.run("script", {"name": "bare-metal/tools.py", "args": args}, id).get("pictures", [])]
        for word in ("x=%s" % secret, "x=../secret.png", "--out=a=%s" % secret, "../secret.png", str(secret), "fake.png", "large.png", str(photo["path"]), "/api/attachments/" + photo["id"]):
            with self.subTest(word):
                self.assertEqual(seen(word), [])                # this script takes any word, and draws nothing
        with contextlib.suppress(OSError):              # Windows may not allow it
            (self.project / "link.png").symlink_to(secret)
            self.assertEqual([seen(word) for word in ("x=link.png", "link.png")], [[], []])
            with mock.patch.object(adapters, "run", lambda *_, **__: late.symlink_to(secret) or []):       # a link takes the place of the picture while the script runs
                self.assertEqual(seen("--out=late.png"), [])
            self.assertTrue(late.is_symlink())
        with mock.patch.object(adapters, "run", lambda *_, **__: []):         # each comes once and in order, but not more than eight
            self.assertEqual(seen("--out=0.png", "0.png", "./0.png", *("%d.png" % i for i in range(10))), [drawing(i) for i in range(8)])


FETCH = enricher.fetch              # the real one. Hardwire.setUp puts that of the test in its place


def packed(data, wbits):
    """As servers pack their answers. 31: gzip, 15: deflate, -15: deflate without its head"""
    z = zlib.compressobj(wbits=wbits)
    return z.compress(data) + z.flush()


def datasheet(*rows):
    """A PDF with these lines, each [(x, text), ...]. The size of its page is a tiny object right before an object stream, as in Espressif's datasheets"""
    drawn = "".join("BT /F1 10 Tf 1 0 0 1 %d %d Tm (%s) Tj ET\n" % (x, 700 - 20 * y, text) for y, row in enumerate(rows) for x, text in row).encode("cp1252")
    pages, page = b"<</Type/Pages/Kids[3 0 R]/Count 1>>", b"<</Type/Page/Parent 2 0 R/MediaBox 6 0 R/Contents 4 0 R/Resources<</Font<</F1 5 0 R>>>>>>"
    first = b"2 0 3 %d " % (len(pages) + 1)
    stream = lambda head, data: b"<<%s/Length %d>>stream\n%s\nendstream" % (head, len(data), data)
    objects = ((1, b"<</Type/Catalog/Pages 2 0 R>>"), (4, stream(b"", drawn)), (5, b"<</Type/Font/Subtype/Type1/BaseFont/Helvetica>>"), (6, b"[0 0 595 842]"),
               (7, stream(b"/Type/ObjStm/N 2/First %d" % len(first), first + pages + b" " + page)))
    return b"%PDF-1.7\n" + b"".join(b"%d 0 obj %s endobj\n" % o for o in objects) + b"trailer<</Root 1 0 R>>\n%%EOF"


class Lookup(unittest.TestCase):
    """The verb lookup, as an agent uses it. Only the connections are not real: pages says what each address answers. So redirects, packed answers and which addresses may be opened are
    tried too."""
    start, end, chat, mcp, tool = Hardwire.start, Hardwire.end, Hardwire.chat, Hardwire.mcp, Hardwire.tool
    BOARD = "https://acme.example/board"

    def setUp(self):
        test, real = self, socket.getaddrinfo
        self.pages, self.asked = {}, []

        class Connection:
            def __init__(self, host, places, timeout):
                self.host = host

            def request(self, method, path, headers):
                url = "https://" + self.host + path
                test.asked.append(url)
                self.answer = test.pages.get(url.partition("?")[0], (404, b""))

            def getresponse(self):
                status, data, *head = self.answer
                return types.SimpleNamespace(status=status, reason="", headers=dict(head), read1=io.BytesIO(data).read1)

            def close(self):
                pass
        self.enterContext(mock.patch.object(enricher, "Connection", Connection))
        self.enterContext(mock.patch.object(enricher, "PAUSE", 0))
        self.addCleanup(enricher.lately.clear)
        self.enterContext(mock.patch.object(enricher, "look_up", lambda *_: None))         # so that nothing is asked but what the agent wants
        self.enterContext(mock.patch.object(socket, "getaddrinfo", lambda host, *a, **k: real(host, *a, **k) if host[:1].isdigit() else [(2, 1, 6, "", ("10.0.0.7" if host == "inside.example" else "93.184.216.34", 443))]))
        Hardwire.setUp(self)
        self.id = self.chat()
        self.pages[self.BOARD] = 200, ("<html><head><title>Acme board</title></head><body><nav>Cable, length: 94 mm</nav><h2>Specification</h2><table><tr><td>Dimensions</td><td>21 x 17.8 mm</td></tr></table>"
                                       "<p>Hole spacing: 15 mm</p><p>%s</p><img src='/front.png'><img src='/board-size.png' alt='outline dimensions'><a href='/board.pdf'>Datasheet</a><a href='/ce-certificate.pdf'>CE</a>"
                                       "<h2>You may also like</h2><p>Case, size: 95 x 95 mm</p><h1>Acme board</h1></body></html>" % ("It does all that a board can do. " * 9)).encode()

    def fetch(self, url, limit, *seconds):
        if url.endswith("/releases/latest"):        # is there a new version? Hardwire asks that at its start
            raise enricher.Later("no connection")
        return FETCH(url, limit, *seconds)

    def look(self, **fields):
        """-> (what lookup answers, or its error; the pictures that come with it)"""
        failed, said = self.tool(self.id, "run", {"name": "lookup", "arguments": fields})
        return (said["error"], []) if failed else (json.loads(said[-1]["text"]), said[:-1])

    def shown(self, *pictures):
        """-> how these get to an agent, (address, kind, bytes) each: every address right above its picture"""
        return [block for url, mime, data in pictures for block in ({"type": "text", "text": url}, {"type": "image", "mimeType": mime, "data": base64.b64encode(data).decode()})]

    def test_it_is_there_when_somebody_looks_for_it(self):
        """The list that a model always sees doesn't grow by it."""
        self.assertNotIn("lookup", json.dumps(self.mcp(self.id, "tools/list", {})))
        for query in ("dimensions", "datasheet", "amazon", "step"):
            self.assertIn("verb:lookup", self.tool(self.id, "find", {"query": query})[1][0]["text"], query)
        self.assertIn("\n- datasheet_url (string)", self.tool(self.id, "find", {"query": "verb:lookup"})[1][0]["text"])

    def test_a_product_page(self):
        """Only what is about the product counts. Each size says where it is from, and of two that contradict each other both stay. What a copied address says about the user is not sent."""
        plain, photo = "https://www.amazon.com/dp/B0BPLG57RN", "https://m.media-amazon.com/images/I/"
        page = """<html><head><title>Amazon.com: Acme Speaker</title></head><body><div id="nav-main"><a href="/toaster.pdf">Datasheet</a> Toaster, size: 90 x 90 mm</div>
            <script>x = {'colorImages': {'initial': A.$.parseJSON('[{"hiRes":"%sA._SL1500_.jpg","thumb":"%sA._US40_.jpg","large":"%sA.jpg"},{"hiRes":null,"large":"%sB.jpg"}]')}, 'colorToAsin': {},
            "colorImages": {"square": [{"hiRes": "%sC.jpg"}]}, "dimensionValuesDisplayData" : {"B0BPLG57RN": ["4 pcs, rectangular"], "B0BZY3KGL5": ["6 pcs, square"]}}</script>
            <h1 id="title"><span id="productTitle"> Acme Speaker 3 W </span></h1><div id="featurebullets_feature_div"><ul><li>Size: 40 x 28 x 12 mm, with a cable</li></ul></div>
            <div id="sims-fbt"><h2>Frequently bought together</h2>Size: 91 x 91 mm</div><div id="productDetails_feature_div"><table><tr><th>Product Dimensions</th><td>1.57 x 1.1 x 0.6 inches</td></tr>
            <tr><th>Impedance</th><td>8 Ohm</td></tr></table><div class="comparison"><table><tr><th>Size</th><td>92 x 92 mm</td></tr></table></div><a href="https://acme.example/speaker.step">3D model</a></div>
            <div id="customerReviews">Size: 93 x 93 mm</div>%s</body></html>""" % (*[photo] * 5, "<p>Something else</p>" * 20)
        for name, wbits in (("gzip", 31), ("deflate", 15), ("deflate", -15)):
            with self.subTest(name, wbits=wbits):
                self.pages[plain] = 200, packed(page.encode(), wbits), ("Content-Encoding", name)
                enricher.lately.clear()
                self.asked.clear()
                said, _ = self.look(url="https://www.amazon.com/Acme-Speaker/dp/B0BPLG57RN/ref=sr_1_3?keywords=my+secret+robot&qid=17")
                self.assertEqual(self.asked[0], plain + "?th=1&psc=1")
                self.assertEqual({k: v for k, v in said["product"].items() if k != "says"}, {
                    "title": "Acme Speaker 3 W", "url": plain, "kind": "seller_listing", "variant": "4 pcs, rectangular", "other_variants": {"B0BZY3KGL5": "6 pcs, square"},
                    "specs": {"Product Dimensions": "1.57 x 1.1 x 0.6 inches", "Impedance": "8 Ohm"}, "documents": [{"what": "cad", "url": "https://acme.example/speaker.step", "text": "3D model"}],
                    "images": [{"url": photo + "A._SL1500_.jpg"}, {"url": photo + "B.jpg"}]})
                sizes = [{"name": "Product Dimensions", "value": "1.57 x 1.1 x 0.6 inches", "mm": [39.88, 27.94, 15.24]}, {"name": "Size", "value": "40 x 28 x 12 mm", "mm": [40.0, 28.0, 12.0]}]
                sizes = [{**s, "kind": "seller_listing", "source": plain} for s in sizes]
                self.assertEqual((said["sizes"], said["conflicts"]), (sizes, [{"name": "size", "values": [{k: v for k, v in s.items() if k != "name"} for s in sizes]}]))
        # The page stays known: an agent that then opens a picture of the product names it again
        self.asked.clear()
        self.pages[photo + "B.jpg"] = 200, b"\xff\xd8\xff a drawing"
        self.assertEqual(self.look(asin="B0BPLG57RN", image_urls=[photo + "B.jpg"], query="the drawing"), (said, self.shown((photo + "B.jpg", "image/jpeg", b"\xff\xd8\xff a drawing"))))
        self.assertEqual(self.asked, [photo + "B.jpg"])
        said, _ = self.look(url=self.BOARD)         # here the title comes last
        self.assertEqual([(s["name"], s["mm"]) for s in said["sizes"]], [("Dimensions", [21.0, 17.8]), ("Hole spacing", [15.0])])
        self.assertEqual(said["product"]["images"], [{"url": "https://acme.example/board-size.png", "shows": "outline dimensions"}, {"url": "https://acme.example/front.png"}])
        self.assertEqual([d["url"] for d in said["product"]["documents"]], ["https://acme.example/board.pdf"])
        self.assertNotIn("conflicts", said)

    def test_sizes_in_a_line(self):
        for line, name, mm in (("Product Dimensions: 25.2mm x 18.0mm x 4.6mm / 1.0\" x 0.7\" x 0.2\"", "Product Dimensions", [25.2, 18.0, 4.6]), ("Length (mm)\t25,5", "Length (mm)", [25.5]), ("Cable length: 40cm (15.75 inches)", "Cable length", [400.0]),
                               ("It has 4× 2.1 mm (± 0.05 mm) drilled mounting holes", "holes", [2.1]), ("• Package  2.5 mm × 2.5 mm × 0.93 mm metal lid", "Package", [2.5, 2.5, 0.93]), ("Antenna\tSize: 108 x 9.3mm, SMA", "Antenna Size", [108.0, 9.3]),
                               ("A case for a battery of 4 × 24 × 28 mm", None, [4.0, 24.0, 28.0]), ("Audio: 3.5mm jack", None, None), ("Display: 368 × 448 pixels", None, None), ("Stock: 8,965 in stock", None, None), ("Plug: JST-PH2.0mm-2 pin", None, None),
                               # as Amazon, the makers of displays and shops write it
                               ('Item Dimensions L x W x H\t2.05"L x 1.18"W x 0.59"H', "Item Dimensions L x W x H", [52.07, 29.97, 14.99]), ("Item Diameter\t6 millimeters", "Item Diameter", [6.0]), ("Module size\t54.50(W)x101.50(H)x10.00(D)\tmm", "Module size", [54.5, 101.5, 10.0]),
                               ("Display size: 30.60（H）x 40.80（V）mm", "Display size", [30.6, 40.8]), ("Panel Size: 26.70 × 19.26 × 1.45 (mm)", "Panel Size", [26.7, 19.26, 1.45]), ("Size: 27*40.5*4.5（±0.2）mm", "Size", [27.0, 40.5, 4.5]), ("Size: 12.7mmx27mm", "Size", [12.7, 27.0]),
                               ('Included Components\t1 x 3.5" screen, 1 x cable', None, None), ('1 x 3.5" screen', None, None),
                               ('Included Components: 1 x 3.5" screen, 1 x 6" cable', None, None), ('1 x 3.5"\tscreen', None, None),
                               ("Component dimensions: 5 × 10 mm", "Component dimensions", [5.0, 10.0]), ("1 × 10 mm", None, [1.0, 10.0]), ("The strip is 1 x 10 mm wide", None, [1.0, 10.0])):
            with self.subTest(line):
                found = enricher.sizes([line], "measured", "me")
                self.assertEqual([(f.get("name"), f["mm"]) for f in found], [(name, mm)] if mm else [])
        for one, other, both in (("1.57 x 0.79 inches", "40 x 20 mm", True), ("21 x 17.8 mm", "17.8 x 21 x 4 mm", True), ("21 x 17.8 mm", "21 x 17.5 mm", False), ("4 cm", "41 mm", True), ("4.0 cm", "41 mm", False), ("8 Ohm", "8 ohm", True)):
            self.assertEqual(enricher.agree(one, other), both, (one, other))

    def test_a_site_that_lets_no_programs_in(self):
        """It is told as it is, and what the other sources say still counts."""
        wall = b"<html><title>Amazon.com</title><body>Enter the characters you see below. Sorry, we just need to make sure you're not a robot."
        for name, *answer in (("wall", 200, wall), ("closed", 403, b""), ("busy", 503, b""), ("circle", 302, b"", ("Location", "https://shop.example/circle"))):
            self.pages["https://shop.example/" + name] = answer
            for field in ("url", "datasheet_url"):
                with self.subTest(name, field=field):
                    self.assertEqual(self.look(**{field: "https://shop.example/" + name})[0]["code"], "blocked_by_site")
        self.pages.update({"https://shop.example/bomb": (200, packed(bytes(40 << 20), 31), ("Content-Encoding", "gzip")), "https://shop.example/a.jpg": (200, b"\xff\xd8\xff a drawing")})
        self.assertEqual(self.look(url="https://shop.example/bomb")[0]["code"], "too_large")         # 40 KB that unpack to 40 MB
        said, seen = self.look(url="https://shop.example/wall", image_urls=["https://shop.example/a.jpg"])
        self.assertEqual(([(p["field"], p["code"]) for p in said["problems"]], seen), ([("url", "blocked_by_site")], self.shown(("https://shop.example/a.jpg", "image/jpeg", b"\xff\xd8\xff a drawing"))))

    def test_pictures_and_private_addresses(self):
        """An agent gets pictures as it gets a screenshot. Nothing leads into the home network, also not by a detour."""
        png, jpg = b"\x89PNG\r\n\x1a\n a drawing", b"\xff\xd8\xff a photo"
        self.pages.update({"https://cdn.example/a.png": (200, png), "https://cdn.example/b.jpg": (200, jpg), "https://cdn.example/moved.png": (302, b"", ("Location", "https://inside.example/a.png")), "https://inside.example/a.png": (200, png)})
        said, seen = self.look(image_urls=["https://cdn.example/a.png", "http://cdn.example/b.jpg", "https://cdn.example/moved.png"])
        self.assertEqual(seen, self.shown(("https://cdn.example/a.png", "image/png", png), ("https://cdn.example/b.jpg", "image/jpeg", jpg)))
        self.assertEqual([p["field"] for p in said["problems"]], ["image_urls.2"])
        with mock.patch.dict(self.app.agents.rows["local"], kind="cli"), mock.patch.object(tool_router, "MOST_SHOWN", len(png)):           # what doesn't fit still has its address
            said, seen = self.look(image_urls=["https://cdn.example/a.png", "https://cdn.example/b.jpg"])
        self.assertEqual(seen, self.shown(("https://cdn.example/a.png", "image/png", png)))
        self.assertIn("%s (https://cdn.example/b.jpg)." % self.app.media.add(jpg)["path"], said["note"])
        for address in ("https://127.0.0.1/a.png", "https://169.254.169.254/a.png", "https://inside.example/a.png"):
            for fields in ({"url": address}, {"datasheet_url": address}, {"image_urls": [address]}):
                with self.subTest(fields):
                    self.assertIn("is not on the public internet", self.look(**fields)[0]["message"])
        self.assertEqual({urllib.parse.urlsplit(url).hostname for url in self.asked}, {"cdn.example"})
        self.assertEqual(self.look(image_urls=["https://cdn.example/a.png"] * 5)[0]["code"], "invalid_arguments")

    def test_a_datasheet(self):
        """Its text is read without pdftotext, which most computers don't have. An agent finds the place of some words in it, and can read on from there."""
        url = "https://acme.example/module.pdf"
        self.pages[url] = 200, datasheet([(50, "Dimensions"), (200, "18 × 25.5 × 3.1 mm")], [(50, "Pin Definitions")], *([(50, "IO%d" % i), (150, "%d" % i), (250, "GPIO%d" % i)] for i in range(8)), *[[(50, "Nothing")]] * 9, [(50, "The mounting hole is plated")])
        with mock.patch.dict(os.environ, {"PATH": str(self.project)}):
            said, _ = self.look(datasheet_url=url)
            place, = self.look(datasheet_url=url, query="mounting holes")[0]["datasheet"]["passages"]
            more = self.tool(self.id, "run", {"name": "inventory_import", "arguments": {"file": said["datasheet"]["file"], "from": place["from"]}})[1]
        self.assertEqual(said["sizes"], [{"name": "Dimensions", "value": "18 × 25.5 × 3.1 mm", "mm": [18.0, 25.5, 3.1], "kind": "unverified_pdf", "source": url}])
        self.assertRegex(said["datasheet"]["passages"][0]["text"], r"Pin Definitions\nIO0 +0 +GPIO0\n")
        self.assertIn("The mounting hole is plated", place["text"])
        self.assertEqual(json.loads(more[-1]["text"])["text"], place["text"])
        self.assertEqual(self.look(datasheet_url=self.BOARD)[0]["code"], "not_a_pdf")
        self.assertEqual(self.look(url=url, query="mounting holes")[0]["document"], self.look(datasheet_url=url, query="mounting holes")[0]["datasheet"])
        self.assertNotIn("note", said["datasheet"])
        self.pages[url] = 200, datasheet([(50, "LCD_CS"), (120, "GPIO4")], *([(50, "R%d" % i), (120, "10K"), (200, "GND")] for i in range(1, 21)))
        self.assertIn("take no pins from here", self.look(url=url, query="LCD_CS")[0]["document"]["note"])

        sheet, id = "https://retailer.example/listing/dimensions.pdf", self.app.inventory.save([{"name": "Acme board"}])[0]["id"]      # a seller has written this one, and nobody can know that
        self.pages[sheet] = 200, datasheet([(50, "Dimensions"), (200, "21 x 18.4 mm")])
        said, _ = self.look(datasheet_url=sheet, part_id=id)
        part, = self.app.inventory.search(ids=[id])["parts"]
        self.assertEqual((said["datasheet"]["kind"], part["specs"], part["datasheet_url"], part["source_notes"]),
                         ("unverified_pdf", {"Dimensions": "21 x 18.4 mm (unverified_pdf)"}, sheet, "Dimensions 21 x 18.4 mm: unverified_pdf, " + sheet))
        said, _ = self.look(part_id=id, facts=[{"name": "Size", "value": "21 x 17.8 mm", "kind": "manufacturer_datasheet", "source": url}])        # an agent has seen that this one is the maker's
        self.assertEqual(said["saved"]["specs"], {"Dimensions": "21 x 18.4 mm (unverified_pdf) | 21 x 17.8 mm (manufacturer_datasheet)"})
        self.assertEqual([{v["kind"] for v in c["values"]} for c in said["conflicts"]], [{"unverified_pdf", "manufacturer_datasheet"}])

    def test_files_on_github(self):
        """Which pins a board has often stands only in a source file of its maker. A repository names such files, its own before those of a library, and from GitHub's page of a file comes the file."""
        project, files, raw = "https://github.com/acme/T-Board", "https://api.github.com/repos/acme/T-Board/git/trees/HEAD", "https://raw.githubusercontent.com/acme/T-Board/3deece8/pins_config.h"
        paths = ["README.md", "examples/Blink/pins_config.h", "examples/Radio-Pro/pins_config.h", "examples/Radio/pins_config.h", "lib/Other/Other_pins.h", "lib/Other/board.h", "schematic/T-Board 1.0.pdf", "schematic/T-Board.zip", "src/main.cpp", "src/radio.cpp"]
        code = "#pragma once\r\n#define LCD_CS 12\r\n%s#define LED 38\r\n" % ("// Nothing about this board\r\n" * 400)
        self.pages.update({project: (200, b"<!DOCTYPE html><html><head><title>GitHub - acme/T-Board</title></head><body><h1>T-Board</h1><p>%s</p></body></html>" % (b"This is how you start. " * 12)),
                           files: (200, json.dumps({"tree": [{"path": "pins", "type": "tree"}, *({"path": path, "type": "blob"} for path in paths)]}).encode()),
                           project + "/raw/HEAD/examples/Radio/pins_config.h": (302, b"", ("Location", raw)), raw: (200, code.encode())})
        said, _ = self.look(url=project, query="pins of the radio")
        own = [{"what": what, "url": project + "/blob/HEAD/" + path, **more} for what, path, more in (("pins", "examples/Radio/pins_config.h", {"text": "2 more with this name"}), ("pins", "lib/Other/Other_pins.h", {}), ("schematic", "schematic/T-Board%201.0.pdf", {}),
                                                                                                            ("file", "src/radio.cpp", {}))]
        self.assertEqual((said["product"]["documents"], self.asked), (own, [project, files + "?recursive=1"]))         # and no shop hears of it
        self.assertIn('"path": "schematic/T-Board 1.0.pdf"', self.look(url=files + "?recursive=1")[0]["document"]["passages"][0]["text"])        # the same address, as an agent sees it
        said = self.look(url=own[0]["url"])[0]["document"]
        start, = said["passages"]
        more = self.tool(self.id, "run", {"name": "inventory_import", "arguments": {"file": said["file"], "from": start["next"]}})[1]
        self.assertEqual((said["url"], start["text"] + json.loads(more[-1]["text"])["text"]), (raw, code.strip()))
        place, = self.look(url=own[0]["url"], query="LED")[0]["document"]["passages"]
        self.assertEqual((code[place["from"]:].count("Nothing"), "#define LED 38" in place["text"]), (2, True))
        self.assertIn("not in it", self.look(url=own[0]["url"], query="buzzer")[0]["document"]["note"])

    def test_it_stays_with_the_part(self):
        """What was found is there the next time, with where it is from. What the user has measured stands beside it, and a second look adds nothing. If the user has turned the look-up off, nothing is sent,
        but what somebody has measured can still be kept."""
        id = self.app.inventory.save([{"name": "Acme board", "specs": {"Colour": "red"}, "source_notes": "Box 3"}])[0]["id"]
        measured = {"name": "Size", "value": "21 x 18.4 mm", "kind": "measured", "source": "the user, with calipers"}
        for _ in range(2):
            self.look(url=self.BOARD, part_id=id)
            said, _ = self.look(part_id=id, facts=[measured])
            part, = self.app.inventory.search(ids=[id])["parts"]
            self.assertEqual(part["specs"], {"Colour": "red", "Dimensions": "21 x 17.8 mm (seller_listing) | 21 x 18.4 mm (measured)", "Hole spacing": "15 mm (seller_listing)"})
            self.assertEqual((part["url"], part["datasheet_url"]), (self.BOARD, "https://acme.example/board.pdf"))
            self.assertEqual(part["source_notes"].splitlines(), ["Box 3", "Dimensions 21 x 17.8 mm: seller_listing, " + self.BOARD, "Hole spacing 15 mm: seller_listing, " + self.BOARD, "Dimensions 21 x 18.4 mm: measured, the user, with calipers"])
            self.assertEqual([[(v["value"], v["kind"]) for v in c["values"]] for c in said["conflicts"]], [[("21 x 18.4 mm", "measured"), ("21 x 17.8 mm", "seller_listing")]])
        self.assertEqual([p["field"] for p in self.look(facts=[measured])[0]["problems"]], ["part_id"])
        self.page.do("PUT", "/api/settings", {"look_up": False})
        self.asked.clear()
        for fields in ({"url": self.BOARD}, {"asin": "B0BPLG57RN"}, {"query": "Acme board"}, {"datasheet_url": self.BOARD}, {"image_urls": ["https://acme.example/front.png"]}):
            with self.subTest(fields):
                self.assertEqual(self.look(**fields)[0]["code"], "turned_off")
        self.assertEqual(self.look(part_id=id, facts=[{**measured, "name": "Height", "value": "4 mm"}])[0]["saved"]["specs"], {"Height": "4 mm (measured)"})
        self.assertEqual(self.asked, [])

    def test_a_search(self):
        """The best comes first, and what a title lacks is told: often that is the variant. The pages of these shops let no programs in, so an address there is answered from the same search."""
        sold = (("Seeed XIAO ESP32S3", "21 x 17.5 mm"), ("Seeed XIAO ESP32S3 Sense", "21 x 17.5 x 15mm"), ("Seeed XIAO ESP32C3", "21 x 17.8 mm"), ("Toaster", "300 x 200 mm"))
        products = [{"title": title, "url": "/products/%s?_pos=1" % title.lower().replace(" ", "-"), "image": "https://cdn.shopify.com/a.jpg", "body": "<p>Dimensions: %s</p>" % size} for title, size in sold]
        self.pages.update({"https://thepihut.com/search/suggest.json": (200, json.dumps({"resources": {"results": {"products": products}}}).encode()), "https://shop.pimoroni.com/search/suggest.json": (429, b"")})
        id = self.app.inventory.save([{"name": "XIAO ESP32-S3 Sense"}])[0]["id"]
        said, _ = self.look(query="XIAO ESP32-S3 Sense dimensions mm")
        self.assertEqual([(c["title"], c["match"], c.get("missing"), c["sizes"][0]["mm"]) for c in said["candidates"]],
                         [("Seeed XIAO ESP32S3 Sense", "words", None, [21.0, 17.5, 15.0]), ("Seeed XIAO ESP32S3", "unsure", ["sense"], [21.0, 17.5])])
        self.assertEqual([p["id"] for p in said["yours"]], [id])
        self.assertIn("Pimoroni: shop.pimoroni.com asks to come back later (429).", [p["message"] for p in said["problems"]])
        self.assertFalse([url for url in self.asked if "dimensions" in url or "+mm" in url])          # a place hears the name of the part, and no more
        # The maker of a board has a project with its source files, and the variant with another name comes after it
        projects = [{"full_name": "acmeworksteam/" + name, "html_url": "https://github.com/acmeworksteam/" + name, "description": says} for name, says in (("T-Radio-S3B", "Acmeworks T-Radio S3 with a battery"), ("T-Radio-S3", None), ("T-Radio-S3-Long", None))]
        self.pages["https://api.github.com/search/repositories"] = 200, json.dumps({"items": projects}).encode()
        for query, first in (("Acmeworks T-Radio-S3 ESP32-S3 board LCD_CS", "T-Radio-S3"), ("Acmeworks T-Radio-S3 Long ESP32-S3 board LCD_CS", "T-Radio-S3-Long")):
            self.assertEqual(self.look(query=query)[0]["candidates"][0]["title"], "acmeworksteam/" + first)
        self.assertIn("https://api.github.com/search/repositories?q=t-radio-s3&per_page=30", self.asked)
        # A board that Hardwire knows is named with the documents of its maker, whether a shop has it or not. Something for a board isn't one
        for query, cards in (("Hosyond ES3C35P datasheet", ["board:hosyond-es3c35p"]), ("mechanical drawing for the Hosyond ES3C35P", ["board:hosyond-es3c35p"]), ("Hosyond ESP32-S3 Touchscreen Module, 3.5\" for Arduino", ["board:hosyond-es3c35p"]), ("Raspberry Pi Pico W", ["board:pico-w"]),
                             ("Hosyond 3.5 inch SPI TFT", []), ("case for Raspberry Pi Pico W", []), ("OLED compatible with Arduino UNO R3", []), ("ESP32-S3", [])):
            named = self.look(query=query)[0].get("boards", [])
            self.assertEqual([b["card"] for b in named], cards, query)
            self.assertEqual(any(url.endswith("Specification_V1.0.pdf") for b in named for url in b["documents"]), "Hosyond ES" in query, query)
        address = "https://thepihut.com/products/seeed-xiao-esp32s3-sense"
        said, _ = self.look(url=address)
        self.assertEqual((said["product"]["title"], said["product"]["url"], address in self.asked), ("Seeed XIAO ESP32S3 Sense", address, False))
        self.assertEqual([(b["card"], b.get("not_in_its_name")) for b in said["boards"]], [("board:xiao-esp32-s3", None)])          # its card describes the Sense, too
        for query, boards in (("T-Display S3 AMOLED LCD_CS GPIO pins github", [("board:lilygo-t-display-s3", ["AMOLED"])]), ("LilyGO T-Display-S3 mounting holes", [("board:lilygo-t-display-s3", None)]), ("Arduino UNO Proto Shield", []),
                              ("T-Display S3 (AMOLED)", [("board:lilygo-t-display-s3", ["AMOLED"])]), ("T-Display S3, AMOLED", [("board:lilygo-t-display-s3", ["AMOLED"])]), ("Arduino UNO (Proto Shield)", []),
                              ("Arduino Mega 2560 Proto Shield", []), ("Arduino Nano Matter", [("board:nano", ["Matter"])])):
            said, _ = self.look(query=query)
            self.assertEqual([(b["card"], b.get("not_in_its_name")) for b in said.get("boards", [])], boards, query)
            self.assertEqual("note" in said, not said["candidates"] and boards[:1] != [("board:lilygo-t-display-s3", None)], query)            # nothing fits, unless it is that board
        for title, *more in (("Hosyond ESP32-S3 Touchscreen Module, 3.5\" 320x480 IPS LCD EPS32 Display with WiFi", [], ""), ("T-Display S3 AMOLED (RM67162)", ["AMOLED"], "AMOLED"),           # that it has a display is no news, but which one is
                             ("T-Display S3 (1.9 inch) amoled", ["amoled"], "amoled"), ("Arduino Uno DFPlayer Mini", ["DFPlayer", "Mini"], ""), ("Heltec WiFi LoRa 32 V3 OLED", [], ""),
                             ("ESP32-DevKitC V4", [], ""), ("ESP32-C3 SuperMini Plus", ["Plus"], "Plus")):           # the card of the SuperMini says plus, too, but not as a name
            self.assertEqual([said[1:] for said in enricher.known_boards(title)], [tuple(more)], title)


if __name__ == "__main__":
    unittest.main(verbosity=2)
