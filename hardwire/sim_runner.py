"""Virtual boards. The real firmware runs on an emulated chip: in the open page (avr8js, rp2350js, our own engine), in QEMU or in Renode.

A virtual board belongs to one chat. The one in the page answers the operations listed under sim_ops in the contract; QEMU and
Renode run here and offer serial output and a look at the registers.

Copyright (c) 2026 Keven Crick. SPDX-License-Identifier: MIT"""
from __future__ import annotations

import base64
import collections
import contextlib
import json
import os
import pathlib
import queue
import re
import secrets
import socket
import subprocess
import tempfile
import threading
import time

from . import adapters, boards, programs, wiring
from .contract import Refused
from .serial_port import Tail


class InPage:
    """The chip runs in the browser. Each operation is a message to the page and its answer."""
    about = ("It runs in the Hardwire page, which has to be open. Each flash and each change of the wiring starts it with an empty memory: what Preferences, EEPROM or "
             "LittleFS have stored is gone then. A reset keeps it, and on a real board it stays.")

    def __init__(self, sims, chat, board):
        self.sims, self.chat, self.board, self.open, self.looked, self.artifact, self.error = sims, chat, board, True, 0, None, None

    def do(self, op, **args):
        page = next(reversed(self.chat.pages), None)
        if page is None:
            raise Refused("no_page", "The virtual %s runs in the Hardwire page, and no page has this chat open." % self.board["name"], 409)
        id, box = secrets.token_hex(4), queue.SimpleQueue()
        self.sims.waiting[id] = box
        try:
            page.send({"t": "sim", "id": id, "session": self.chat.id, "device": "sim:" + self.board["id"], "op": op, "args": args})
            answer = box.get(timeout=10)
        except queue.Empty:
            raise Refused("no_answer", "The page did not answer within 10 seconds. A browser slows down pages in the background: bring it to the front.", 409)
        finally:
            del self.sims.waiting[id]
        if "error" in answer:
            raise Refused("sim", answer["error"], 409)
        return answer.get("result") or {}

    def load(self, artifact):
        self.do("load", url=artifact["url"], name=artifact["name"], format=artifact["format"])
        self.artifact, self.looked = artifact, 0

    def reset(self):
        self.do("reset")
        self.looked = 0

    def since(self, n):
        r = self.do("serial_read", since=n)
        self.error = r.get("stopped")
        self.open = self.error is None
        return base64.b64decode(r["data"]), r["next"]

    def wait(self, n, seconds):
        time.sleep(min(0.25, seconds))

    def write(self, data):
        self.do("serial_write", data=base64.b64encode(data).decode())

    def debug(self, action, address=None, count=1, value=None):
        asked = {"address": address, "count": count, "value": value}
        return self.do("debug", action=action, **{k: v for k, v in asked.items() if v is not None})


class Here(Tail):
    """An emulator program on this computer."""

    def __init__(self, sims, chat, board):
        super().__init__()
        self.app, self.chat, self.board, self.p, self.reader, self.artifact, self.error = sims.app, chat, board, None, None, None, None

    def do(self, op, **args):
        raise Refused("not_possible", "The virtual %s runs in %s, which shows no pins, buttons or screens here. Use monitor and debug." % (self.board["name"], self.name), 409)

    def state(self):
        return {"t": "sim_state", "device": "sim:" + self.board["id"], "session": self.chat.id, "running": self.p is not None, "artifact": self.artifact and self.artifact["id"], "error": self.error}

    def load(self, artifact):
        self.off()
        self.artifact, self.error, self.open, self.looked = artifact, None, True, self.total
        try:
            listen = self.start(artifact)
        except BaseException:
            self.off()
            raise
        self.app.send(self.state())                 # before the first output, because a page empties its log for a new program
        self.reader = threading.Thread(target=listen, daemon=True)
        self.reader.start()

    def launch(self, argv, **pipes):
        """Start the emulator program. From here on off() can end it, also while it is still starting."""
        self.p = p = programs.start(argv, stdout=subprocess.PIPE, stderr=subprocess.STDOUT, **pipes)
        self.watcher = threading.Thread(target=self._watch, args=(p, self.used), daemon=True)
        self.watcher.start()
        return p

    def reset(self):
        if self.artifact is None:
            raise Refused("no_firmware", "Nothing runs on this virtual board yet. Flash an image first.", 409)
        if self.p is None:                          # it was switched off, or ended
            return self.load(self.artifact)
        self.looked = self.total
        self.restart()

    def restart(self):
        self.load(self.artifact)

    def file(self, data=b""):
        """A file for the emulator, which is deleted when the emulator ends."""
        fd, name = tempfile.mkstemp(prefix="running-", dir=self.app.folder / "artifacts")
        with os.fdopen(fd, "wb") as f:
            f.write(data)
        self.used = pathlib.Path(name)
        return self.used

    def hear(self, data):
        self.add(data)
        self.app.serial("sim:" + self.board["id"], self.chat.id, data)

    def _watch(self, p, file):
        said = self.last_words(p)
        p.wait()
        with contextlib.suppress(OSError):          # on Windows it may still be open
            file.unlink()
        if self.p is p:                             # it ended by itself
            self.p, self.open = None, False
            self.error = "%s ended with code %d. %s" % (self.name, p.returncode, said)
            self.app.send(self.state())

    def last_words(self, p):
        with p.stdout:
            return " ".join(x.decode(errors="replace").strip() for x in collections.deque(p.stdout, 8))

    def off(self):
        p, self.p = self.p, None
        if p:
            programs.stop(p)
            if self.reader:
                self.reader.join()                  # its last words still belong to it
            self.app.send(self.state())


class Qemu(Here):
    """Espressif's QEMU. It connects to us, for its serial port and for its control channel (QMP)."""
    name, about = "QEMU", (
        "It runs in QEMU: processor, memory, timers, flash and the serial port. No Wi-Fi, no Bluetooth, no pins and no screen. An input never changes, interrupts "
        "from pins never come, and I2C finds no part. Wi-Fi, Bluetooth, analogRead, rgbLedWrite and sleep crash the program or never return, and on most chips a "
        "program with analogRead in it doesn't even start. Leave them out of a test build, and tell the user. The watchdogs are off, so a program that hangs just "
        "goes silent.")

    def start(self, artifact):
        """-> what passes the program's output on until it ends"""
        image, offset = self.app.store.image(artifact["id"]), int(artifact["offset"], 16)
        at, head = adapters.first_program(image)
        start = next(how["address"] for how in self.board["flash"] if how["with"] == "esptool")
        if at is None or offset + at != int(start, 16):
            raise Refused("wrong_image", "A virtual board starts with an empty flash. So the image needs a boot loader, or a program in its place, at %s." % start)
        built_for = 1 << 20 + (head[3] >> 4)        # with less flash, the program doesn't start
        # The next power of two. A board with more than 8 MB gets that much only if the program was built for it: from 16 MB on, QEMU has a flash
        # chip of another make, and with it Arduino's sketches for the C5, C6, H2 and P4 stop before setup().
        size = 1 << (max(min(self.board["flash_kb"] * 1024, 8 << 20), built_for, offset + len(image)) - 1).bit_length()
        if size > 16 << 20:
            raise Refused("wrong_image", "This image is for a board with %d MB of flash. QEMU can do 16 MB at most." % (size >> 20))
        tool = self.app.devices.tool("qemu-system-" + self.board["arch"])
        path, machine = self.file((b"\xff" * offset + image).ljust(size, b"\xff")), self.board["sim"]["machine"]
        with socket.create_server(("127.0.0.1", 0)) as serial, socket.create_server(("127.0.0.1", 0)) as control:
            # The watchdogs are off, as in Espressif's own idf.py: the emulator is not exact enough in time, and they would go off at random.
            p = self.launch([tool, "-machine", machine, "-global", "driver=timer.%s.timg,property=wdt_disable,value=true" % machine, "-display", "none", "-monitor", "none", "-drive", "file=%s,if=mtd,format=raw" % str(path).replace(",", ",,"),
                             "-chardev", "socket,id=serial,host=127.0.0.1,port=%d" % serial.getsockname()[1], "-serial", "chardev:serial",
                             "-chardev", "socket,id=control,host=127.0.0.1,port=%d" % control.getsockname()[1], "-mon", "chardev=control,mode=control"], stdin=subprocess.DEVNULL)
            self.wire, self.control = self._connected(serial, p), self._connected(control, p).makefile("rw")
        self.control.readline()                     # its greeting
        self.turn = threading.Lock()
        self.tell("qmp_capabilities")
        return self._listen

    def _connected(self, server, p):
        """Wait until QEMU has connected -> the socket. If it ends instead, it has said why."""
        server.settimeout(0.5)
        while p.poll() is None:
            with contextlib.suppress(TimeoutError):
                return server.accept()[0]
        self.watcher.join()
        raise Refused("cannot_start", self.error or "QEMU was switched off while it was starting.", 409)

    def _listen(self):
        with self.wire as wire:
            while data := self._receive(wire):
                self.hear(data)

    @staticmethod
    def _receive(wire):
        try:
            return wire.recv(65536)
        except OSError:
            return b""

    def restart(self):
        self.tell("system_reset")                   # the flash keeps what the program stored there
        self.tell("cont")

    def write(self, data):
        self.wire.sendall(data)

    def tell(self, command, **args):
        with self.turn:
            self.control.write(json.dumps({"execute": command, "arguments": args}) + "\n")
            self.control.flush()
            while True:
                answer = json.loads(self.control.readline() or '{"error": {"desc": "QEMU has ended"}}')
                if "error" in answer:
                    raise Refused("sim", "QEMU: %s" % answer["error"]["desc"], 409)
                if "return" in answer:              # anything else is an event
                    return answer["return"]

    def debug(self, action, address=None, count=1, value=None):
        if action in ("halt", "resume"):
            self.tell({"halt": "stop", "resume": "cont"}[action])
            return {"halted": action == "halt"}
        if action == "registers":
            text = self.tell("human-monitor-command", **{"command-line": "info registers"})
            return {"registers": dict(re.findall(r"(\w+(?:/\w+)?)\s*[= ]\s*([0-9a-f]{8})\b", text))}
        if action == "read":
            text = self.tell("human-monitor-command", **{"command-line": "xp /%dxw %s" % (count, address)})
            return {"words": re.findall(r"0x[0-9a-f]{8}\b", re.sub(r"(?m)^[0-9a-f]+:", "", text))}
        raise Refused("not_possible", "With QEMU, debug can halt, resume, read registers and read memory.", 409)


class Renode(Here):
    """Renode takes its commands on stdin. The firmware's serial output goes to a file that we follow, so no port is opened."""
    name, about = "Renode", "It runs in Renode, slower than a real board, so give monitor more seconds. Processor, memory, timers and the serial port work. pins and screenshot don't."

    def start(self, artifact):
        tool, sim = self.app.devices.tool("renode"), self.board["sim"]
        image = self.app.folder / "artifacts" / artifact["id"]
        out = self.file()
        out.unlink()                                # Renode makes it itself, and would keep the old one under another name
        load = {"hex": "sysbus LoadHEX @%s", "uf2": "sysbus LoadUF2 @%s"}.get(artifact["format"], "sysbus LoadBinary @%s " + (artifact["offset"] or "0x0")) % str(image).replace(" ", "\\ ")
        self.uart = "sysbus." + sim["uart"]
        p = self.launch([tool, "--console", "--disable-gui", "--plain", "--hide-log"], stdin=subprocess.PIPE)
        self.stdin, self.answers = p.stdin, p.stdout
        self.turn = threading.Lock()
        for command in ("mach create", "machine LoadPlatformDescription @platforms/%s.repl" % sim["machine"], self.uart + " CreateFileBackend @%s true" % str(out).replace(" ", "\\ "), load,
                        "sysbus.cpu VectorTableOffset " + self.board["image"]["offset"], "start"):
            self.tell(command)
        return lambda: self._follow(p, out)

    def tell(self, command):
        """-> what Renode answers. echo marks where the answer ends."""
        with self.turn:
            mark, said = secrets.token_hex(6), []
            try:
                self.stdin.write(("%s\necho \"%s\"\n" % (command, mark)).encode())
                self.stdin.flush()
            except OSError:
                raise Refused("cannot_start", "Renode has ended.", 409)
            for line in self.answers:
                text = line.decode(errors="replace").strip()        # its lines end with \n\r
                if text == mark:
                    break
                if mark not in text and not text.endswith(command):
                    said.append(text)
            wrong = next((x for x in said if re.search(r"error|could not|No such command", x, re.I)), None)
            if wrong:
                raise Refused("sim", "Renode: %s" % wrong, 409, last_lines=said[-8:])
            return said

    def _follow(self, p, out):
        with open(out, "rb") as f:
            while p.poll() is None:
                data = f.read()
                if data:
                    self.hear(data)
                else:
                    time.sleep(0.05)

    def last_words(self, p):
        return ""                                   # its output is read in tell

    def write(self, data):
        for byte in data:
            self.tell("%s WriteChar 0x%02x" % (self.uart, byte))

    def debug(self, action, address=None, count=1, value=None):
        if action in ("halt", "resume"):
            self.tell({"halt": "pause", "resume": "start"}[action])
            return {"halted": action == "halt"}
        if action == "registers":
            names = ["r%d" % n for n in range(13)] + ["sp", "lr", "pc"]
            return {"registers": {name: self._number("sysbus.cpu GetRegister %d" % n) for n, name in enumerate(names)}}
        if action == "read":
            return {"words": [self._number("sysbus ReadDoubleWord 0x%x" % (int(address, 16) + 4 * i)) for i in range(count)]}
        if action == "write":
            self.tell("sysbus WriteDoubleWord %s %s" % (address, value))
            return {}
        self.tell("sysbus.cpu Step 1")
        return {"halted": True}

    def _number(self, command):
        return next((x.strip() for x in self.tell(command) if x.strip().startswith("0x")), None)


RUNNERS = {"browser": InPage, "qemu": Qemu, "renode": Renode}
NOT_IN_PAGE = (" Wi-Fi and ESP-NOW work inside the page, without the Internet. A program joins a network, or opens one, once the user has typed the same name and password into the panel "
               "Virtual Wi-Fi on the Virtual Screen, so use test values and tell the user which. Bluetooth stops the program. Camera, displays on an RGB bus, touch pins, SD card on SDMMC and USB as "
               "a device are missing, and a program that waits for one of them hangs or restarts.")     # an ESP32
NOT_IN_PAGE_C6 = (" Wi-Fi, Bluetooth, Thread and Zigbee are not simulated here: a program that switches on a radio stops with a message. I2S, MCPWM, LP core, SD card on SDMMC and USB as "
                  "a device are also missing, and a program that waits for one of them hangs or restarts.")     # ESP32-C6


class Sims:
    def __init__(self, app):
        self.app, self.waiting, self.boards = app, {}, {}      # waiting: question to the page -> box; boards: (chat, board) -> virtual board
        for left in (app.folder / "artifacts").glob("running-*"):      # Hardwire was killed the last time
            left.unlink()

    def get(self, chat, board):
        if not board.get("sim"):
            raise Refused("not_possible", "There is no virtual %s." % board["name"], problems=[{"field": "device", "message": "has no virtual version", "accepted": ["sim:" + b["id"] for b in boards.all().values() if b.get("sim")]}])
        if chat is None:
            raise Refused("invalid_arguments", "A virtual board belongs to a chat. Start one first.")
        key = (chat.id, board["id"])
        if key not in self.boards:
            self.boards[key] = RUNNERS[board["sim"]["runner"]](self, chat, board)
        return self.boards[key]

    def of(self, chat):
        """Those that run here, for a page that opens the chat."""
        return [s for (id, _), s in list(self.boards.items()) if id == chat.id and isinstance(s, Here)]

    def about(self, board):
        runner = RUNNERS[board["sim"]["runner"]]
        if runner is InPage and "esp_chip_id" in board["image"]:
            return runner.about + (NOT_IN_PAGE_C6 if board["image"]["esp_chip_id"] == 13 else NOT_IN_PAGE)
        return runner.about

    def available(self, board):
        runner = board["sim"]["runner"]
        if runner == "browser":
            return {"available": True, "get": None}
        name = "renode" if runner == "renode" else "qemu-system-" + board["arch"]
        tool = next(t for t in self.app.devices.tools() if t["name"] == name)
        return {"available": tool["path"] is not None, "get": None if tool["path"] else tool["get"]}

    def parts(self, board, chat):
        """What is wired to the virtual board: what the chat's wiring plan says, else what the board file says."""
        plan = self.app.plan(chat)[0] if chat else None
        return wiring.parts(plan) if plan else board["sim"].get("parts", {})

    def answer(self, id, reply):
        box = self.waiting.get(id)
        if box:
            box.put(reply)

    def off(self, chat=None):
        for key, s in list(self.boards.items()):
            if chat is None or key[0] == chat.id:
                del self.boards[key]
                if isinstance(s, Here):
                    s.off()
