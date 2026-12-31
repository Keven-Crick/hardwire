"""What is plugged in, and which build and flash programs this computer has.

Looking at USB opens no port and sends nothing to a board.

Copyright (c) 2026 Keven Crick. SPDX-License-Identifier: MIT"""
from __future__ import annotations

import concurrent.futures
import contextlib
import functools
import glob
import hashlib
import json
import os
import pathlib
import platform
import plistlib
import re
import shutil
import subprocess
import sys
import tempfile
import threading
import time
import traceback

from . import boards, programs, serial_port
from .contract import Refused
from .store import lock

SAME_BOARD = 15                                     # seconds in which a board may come back in another mode and is still itself
LOCKS = pathlib.Path(tempfile.gettempdir())         # where every Hardwire of this user finds the locks of the boards, whatever folder it keeps its data in
OTHERS = pathlib.Path("~/.hardwire/board-locks.json")       # and which locks other programs have for them, see shared()

# Arduino's own builds are one file each. This puts it where locate() finds it, for this user only, so nobody has to be administrator.
BUILDS = {("linux", "x86_64"): "Linux_64bit", ("linux", "aarch64"): "Linux_ARM64", ("linux", "armv7l"): "Linux_ARMv7", ("linux", "armv6l"): "Linux_ARMv6",
          ("darwin", "arm64"): "macOS_ARM64", ("darwin", "x86_64"): "macOS_64bit"}
BUILD = BUILDS.get((sys.platform, platform.machine()))
if BUILD:
    ARDUINO_CLI = "mkdir -p ~/.local/bin && curl -fsSL https://downloads.arduino.cc/arduino-cli/arduino-cli_latest_%s.tar.gz | tar xz -C ~/.local/bin arduino-cli" % BUILD
else:
    # winget: without a source it asks the Microsoft Store as well, and if that doesn't answer it installs nothing
    ARDUINO_CLI = "winget install --source winget ArduinoSA.CLI" if os.name == "nt" else "https://arduino.github.io/arduino-cli/latest/installation/"

# name: (programs, arguments that print the version, how to get it)
TOOLS = {
    "arduino-cli": (["arduino-cli"], ["version"], ARDUINO_CLI),
    "platformio": (["pio", "platformio"], ["--version"], "uv tool install platformio"),
    "esp-idf": (["idf.py"], ["--version"], "https://docs.espressif.com/projects/esp-idf/ (then start Hardwire from a terminal where its export script ran)"),
    "pico-sdk": (["arm-none-eabi-gcc"], ["-dumpversion"], "https://github.com/raspberrypi/pico-sdk (set PICO_SDK_PATH; needs cmake, arm-none-eabi-gcc and, on Windows, ninja)"),
    "esptool": (["esptool", "esptool.py"], ["version"], "uv tool install esptool"),
    "avrdude": (["avrdude"], ["-?"], "https://github.com/avrdudes/avrdude"),
    "picotool": (["picotool"], ["version"], "https://github.com/raspberrypi/picotool"),
    "dfu-util": (["dfu-util"], ["--version"], "https://dfu-util.sourceforge.net"),
    "st-flash": (["st-flash"], ["--version"], "https://github.com/stlink-org/stlink"),
    "probe-rs": (["probe-rs"], ["--version"], "https://probe.rs/docs/getting-started/installation/"),
    "STM32_Programmer_CLI": (["STM32_Programmer_CLI", "stm32_programmer_cli"], ["--version"], "https://www.st.com/en/development-tools/stm32cubeprog.html"),
    "openocd": (["openocd"], ["--version"], "https://openocd.org"),
    "teensy_loader_cli": (["teensy_loader_cli"], None, "https://github.com/PaulStoffregen/teensy_loader_cli"),
    "wlink": (["wlink"], ["--version"], "https://github.com/ch32-rs/wlink"),
    "minichlink": (["minichlink"], None, "https://github.com/cnlohr/ch32fun"),
    "qemu-system-xtensa": (["qemu-system-xtensa"], ["--version"], "https://github.com/espressif/qemu/releases"),
    "qemu-system-riscv32": (["qemu-system-riscv32"], ["--version"], "https://github.com/espressif/qemu/releases"),
    "renode": (["renode"], ["--version"], "https://github.com/renode/renode/releases"),
    "sculta": (["sculta-mcp"], None, "https://github.com/wrong-nebula/sculta (makes 3D parts, such as a case for a board)"),
}
# 3D slicers. id: (name, programs, its Flatpaks, apps on macOS, where the installers for Windows put it, how it slices in a terminal)
PRUSA = "--load config.ini --export-gcode --output case.gcode case.3mf"
BAMBU = '--load-settings "machine.json;process.json" --load-filaments filament.json --slice 0 --export-3mf sliced.3mf case.3mf'
SLICERS = {
    "orca": ("OrcaSlicer", ["orca-slicer", "orcaslicer"], ["com.orcaslicer.OrcaSlicer", "io.github.softfever.OrcaSlicer"], ["OrcaSlicer"], ["OrcaSlicer/orca-slicer.exe"], BAMBU),
    "bambu": ("Bambu Studio", ["bambu-studio"], ["com.bambulab.BambuStudio"], ["BambuStudio"], ["Bambu Studio/bambu-studio.exe"], BAMBU),
    "prusa": ("PrusaSlicer", ["prusa-slicer", "prusaslicer"], ["com.prusa3d.PrusaSlicer"], ["PrusaSlicer", "Original Prusa Drivers/PrusaSlicer"], ["Prusa3D/PrusaSlicer/prusa-slicer.exe"], PRUSA),
    "cura": ("UltiMaker Cura", ["cura"], ["com.ultimaker.cura"], ["UltiMaker Cura", "Cura"], ["UltiMaker Cura*/UltiMaker-Cura.exe", "Ultimaker Cura*/Cura.exe"], None),
    "super": ("SuperSlicer", ["superslicer"], [], ["SuperSlicer"], ["SuperSlicer*/superslicer.exe"], PRUSA),
}
# the same for a program that makes 3D parts
CAD = {"openscad": ("OpenSCAD", ["openscad"], ["org.openscad.OpenSCAD"], ["OpenSCAD"], ["OpenSCAD*/openscad.exe"], "-o part.stl part.scad")}
APPS, FLATPAKS = ["/Applications/", "~/Applications/"], ["/var/lib/flatpak/app/", "~/.local/share/flatpak/app/"]
PLATFORMIO = "~/.platformio"
ARDUINO = {"darwin": "~/Library/Arduino15", "win32": "~/AppData/Local/Arduino15"}.get(sys.platform, "~/.arduino15")


def locate(*names):
    """Path of the first of these programs that is there: on the PATH, or where uv, Grok Build, Arduino, PlatformIO, ESP-IDF and ST put theirs."""
    programs.look_around()
    exe = ".exe" if os.name == "nt" else ""
    arduino, pio, cube = os.environ.get("ARDUINO_DIRECTORIES_DATA") or ARDUINO, os.environ.get("PLATFORMIO_CORE_DIR") or PLATFORMIO, "/STMicroelectronics/STM32Cube/STM32CubeProgrammer/"
    places = ["~/.local/bin/", "~/.grok/bin/", arduino + "/packages/*/tools/*/*/", arduino + "/packages/*/tools/*/*/bin/", pio + "/penv/bin/", pio + "/penv/Scripts/", pio + "/packages/*/bin/", "~/.espressif/tools/*/*/*/bin/",
              os.environ.get("ProgramFiles", "~") + cube + "bin/", "/Applications" + cube + "*.app/Contents/*/bin/"]
    for name in names:
        found = shutil.which(name)
        if found:
            return found
        if name in ("sculta", "sculta-mcp") and (local := os.environ.get("LOCALAPPDATA")):
            if native := shutil.which(name, path=os.path.join(local, "sculta", "bin")):
                return native
        for place in places:
            there = sorted(p for p in glob.glob(os.path.expanduser(place) + name + exe) if os.path.isfile(p) and os.access(p, os.X_OK))
            if there:
                return there[-1]
    return None


def slicers(system=sys.platform):
    """The slicers on this computer -> [{id, name, path, start, cli}]. start: the command that opens a file, with {} in place of its path. cli: how to slice in a terminal, for an agent."""
    return installed(SLICERS, system)


def cad(system=sys.platform):
    """What can make a part of any shape on this computer, and how -> a line about each, for an agent"""
    python, uv = locate("python3", "python"), locate("uv")
    if system == "darwin" and python == "/usr/bin/python3":        # Apple's own is too old for build123d, and without the developer tools it opens a window that offers them
        python = None
    if has := python and build123d(python):
        first = 'build123d %s is on this computer. In a terminal: "%s" part.py' % (has, python)
    else:
        first = 'build123d needs only uv, which %s. In a terminal: "%s" run --python 3.13 --with build123d part.py. The first time this downloads the library, about 650 MB on the disk.' % (
            "is on this computer" if uv else "installs without an administrator: https://docs.astral.sh/uv/", uv or "uv")
    others = [first, *("%(name)s is on this computer. %(cli)s" % row for row in installed(CAD, system))]
    cli, bridge = locate("sculta", "sculta-3d"), locate("sculta-mcp")
    if cli or bridge:
        how = ['Sculta:']
        if bridge:
            how.append('find("sculta") works without a terminal.')
        if cli:
            how.append('In a terminal: "%s" eval part.sculta -o part.stl' % cli)
        return [" ".join(how), *others]
    install = ("irm https://raw.githubusercontent.com/wrong-nebula/sculta/main/scripts/install.ps1 | iex" if system == "win32" else
               "curl -fsSL https://raw.githubusercontent.com/wrong-nebula/sculta/main/scripts/install.sh | sh")
    node = " Or with Node 18+: npx -y sculta-3d" if locate("npx") else ""
    return [*others, "Sculta is optional. Ask before downloading. To install: " + install + node]


@functools.cache
def build123d(python):
    """Its version, if this Python has it. It only looks, because to import it takes seconds."""
    try:
        ran = subprocess.run([python, "-c", "import importlib.metadata as m; print(m.version('build123d'))"], stdin=subprocess.DEVNULL, capture_output=True, text=True, timeout=30, env=programs.environment())
    except (OSError, subprocess.TimeoutExpired):
        return None
    return None if ran.returncode else ran.stdout.strip()


def installed(table, system):
    """The programs of a table like SLICERS that are on this computer, as slicers() gives them"""
    def version_in(path):
        """Many have it in the name of their file or folder, and 5.14.1 is newer than 5.9.0."""
        return [int(n) for n in (re.findall(r"\d+(?:\.\d+)+", path) or ["0"])[-1].split(".")]

    def newest(folders, names):
        """The newest one in the first of these folders that has any"""
        return next((os.path.normpath(max(found, key=version_in)) for name in names for folder in folders if folder and (found := glob.glob(glob.escape(os.path.expanduser(folder)) + name))), None)

    def appimage(name):
        plain = lambda text: re.sub("[^a-z]", "", os.path.basename(text).lower())
        files = [p for folder in ("~/Applications/", "~/.local/bin/") for p in glob.glob(glob.escape(os.path.expanduser(folder)) + "*")]
        return max((p for p in files if p.lower().endswith(".appimage") and plain(p).startswith(plain(name)) and os.path.isfile(p) and os.access(p, os.X_OK)), key=version_in, default=None)
    local, rows = os.environ.get("LOCALAPPDATA"), []
    folders = [p + "/" for p in (os.environ.get("ProgramFiles"), local and local + "/Programs", local) if p]
    for id, (name, commands, flatpaks, apps, installers, how) in table.items():
        if path := system == "darwin" and newest(APPS, [app + ".app" for app in apps]):
            start, cli = ["open", "-a", path, "--", "{}"], '"%s/Contents/MacOS/%s"' % (path, pathlib.Path(path).stem)
        elif path := locate(*commands) or (newest(folders, installers) if system == "win32" else appimage(name)):
            start, cli = [path, "{}"], '"%s"' % path
        elif path := system == "linux" and shutil.which("flatpak") and newest(FLATPAKS, flatpaks):
            path = os.path.basename(path)           # it sees only some folders of the user. What stands between @@ is passed in
            start, cli = ["flatpak", "run", "--file-forwarding", path, "@@", "{}", "@@"], "flatpak run " + path
        else:
            continue
        rows.append({"id": id, "name": name, "path": path, "start": start, "cli": "In a terminal: %s %s" % (cli, how) if how else "It can't slice from a terminal."})
    return rows


def version(path, arguments):
    if arguments is None:
        return None
    try:
        out = subprocess.run([path, *arguments], stdin=subprocess.DEVNULL, stdout=subprocess.PIPE, stderr=subprocess.STDOUT, timeout=30, env=programs.environment()).stdout.decode(errors="replace")
    except (OSError, subprocess.TimeoutExpired):
        return None
    m = re.search(r"\d+(\.\d+)+", out)
    return m[0] if m else None


# USB, one function per system -> [{vid, pid, product, serial, place, ports, disks}]; place is the physical USB socket

def linux():
    def text(path):
        try:
            return path.read_text(errors="replace").strip()
        except OSError:
            return ""

    def ready(port):
        """The system makes a port first and lets the user in a moment later. Until then the board has none."""
        try:
            return os.access(port, os.R_OK | os.W_OK) or time.time() - os.stat(port).st_ctime > 1
        except OSError:
            return False
    for d in pathlib.Path("/sys/bus/usb/devices").glob("*-*"):
        if ":" not in d.name and text(d / "bDeviceClass") != "09":
            ports = ["/dev/" + p.name for pattern in ("tty/tty*", "ttyUSB*") for p in d.glob("%s:*/%s" % (d.name, pattern))]
            disks = [p.name for p in d.glob(d.name + ":*/host*/target*/*/block/*")]
            yield {"vid": text(d / "idVendor"), "pid": text(d / "idProduct"), "product": text(d / "product"), "serial": text(d / "serial"), "place": d.name,
                   "ports": sorted(filter(ready, ports)), "disks": ["/dev/" + p for p in disks]}


def macos():
    out = subprocess.run(["ioreg", "-r", "-c", "IOUSBHostDevice", "-l", "-a"], stdout=subprocess.PIPE, timeout=20).stdout
    found = []

    def walk(node, device):
        if node.get("IOObjectClass") == "IOUSBHostDevice" and "idVendor" in node:
            device = {"vid": "%04x" % node["idVendor"], "pid": "%04x" % node["idProduct"], "product": str(node.get("USB Product Name") or node.get("kUSBProductString") or ""),
                      "serial": str(node.get("USB Serial Number") or node.get("kUSBSerialNumberString") or ""), "place": str(node.get("locationID")), "ports": [], "disks": []}
            found.append(device)
        if device and "IOCalloutDevice" in node:
            device["ports"].append(node["IOCalloutDevice"])
        if device and node.get("IOObjectClass") == "IOMedia":
            device["disks"].append("/dev/" + node["BSD Name"])
        for child in node.get("IORegistryEntryChildren", []):
            walk(child, device)
    for node in plistlib.loads(out) if out.strip() else []:
        walk(node, None)
    return found


def windows():
    from serial.tools import list_ports             # a dependency on Windows, see pyproject.toml
    for p in list_ports.comports():
        if p.vid is not None:
            yield {"vid": "%04x" % p.vid, "pid": "%04x" % p.pid, "product": p.product or p.description or "", "serial": p.serial_number or "", "place": p.location or p.device, "ports": [p.device], "disks": []}
    for letter in "DEFGHIJKLMNOPQRSTUVWXYZ":        # a Pico in its boot loader has no serial port, only a drive
        with contextlib.suppress(OSError):          # there is none, or it has just left
            rp2350 = "RP2350" in pathlib.Path(letter + ":\\INFO_UF2.TXT").read_text(errors="replace")
            yield {"vid": "2e8a", "pid": "000f" if rp2350 else "0003", "product": "RP2350 Boot" if rp2350 else "RP2 Boot", "serial": "", "place": letter, "ports": [], "disks": [letter + ":"]}


scan = {"darwin": macos, "win32": windows}.get(sys.platform, linux)


def mounted(disks):
    """The folder where a UF2 drive is mounted, or None."""
    if not disks:
        return None
    if os.name == "nt":
        places = [d + "\\" for d in disks]
    else:
        if sys.platform == "darwin":
            rows = re.findall(r"^(/dev/\S+) on (.+) \(", subprocess.run(["mount"], stdout=subprocess.PIPE, text=True, timeout=20).stdout, re.M)
        else:
            lines = pathlib.Path("/proc/mounts").read_text(errors="surrogateescape").splitlines()
            rows = [(disk, re.sub(r"\\([0-7]{3})", lambda m: chr(int(m[1], 8)), place)) for disk, place, *_ in map(str.split, lines)]       # \040 is a space
        places = [place for disk, place in rows if disk.startswith(tuple(disks))]
    return next((p for p in places if os.path.exists(os.path.join(p, "INFO_UF2.TXT"))), None)


def alone(place):
    """Until this file is closed or the program ends, no other Hardwire on this computer can use the board in that USB socket. The lock of its serial port isn't enough: the port is closed while a program
    such as esptool works with the board, it can come back with another name, and some boards have none."""
    user = getattr(os, "getuid", int)()             # on Windows each has a folder of his own for such files
    return lock(LOCKS / re.sub(r"[^\w.-]", "_", "hardwire-%d-usb-%s.lock" % (user, place)), "Another Hardwire on this computer is using that board right now.")


def shared(row, serial):
    """-> the files with which other programs lock this board, if the user has said so in OTHERS: {"*": ["/var/lock/board-{serial}.lock"]}. In place of * there can be the USB serial number or the USB id
    of a board. What the program that has started Hardwire has locked itself is not among them."""
    def plain(text):
        return re.sub(r"\W", "", text).lower()
    known = {"serial": plain(serial), "port": os.path.basename(row["port"] or "")}
    missing = ["{%s}" % name for name, value in known.items() if not value]     # not every board has a number, and some have no port right now
    try:
        rules = {plain(key) or "*": files for key, files in json.loads(OTHERS.expanduser().read_text(encoding="utf-8")).items()}
        files = next((rules[key] for key in (known["serial"], row["vid"] + row["pid"], "*") if key in rules), [])
        files = [file.format(**known) for file in files if not any(name in file for name in missing)]
        if not all(map(os.path.isabs, files)):
            raise ValueError("%s is not a list of full paths" % files)
    except FileNotFoundError:
        return []
    except (OSError, ValueError, TypeError, AttributeError, LookupError) as e:      # not to know who uses it is not the same as nobody
        raise Refused("unreadable", "Hardwire leaves that board alone, because it can't read in %s who else uses it: %s" % (OTHERS, e), 409)
    return [file for file in files if file not in os.environ.get("HARDWIRE_LOCKED", "").split(os.pathsep)]


class Devices:
    def __init__(self, app):
        self.app, self.lock, self.rows = app, threading.RLock(), {}
        self.left, self.places, self.serials = {}, {}, {}       # by id: (row, when it left); USB socket; USB serial number
        self.busy, self.ports, self.debuggers = {}, {}, {}      # by id: (verb at work, its thread); open Port; adapters.Debugger, while debug has stopped the chip
        self.known, self.running = app.store.get("boards", {}), app.store.get("running", {})       # by id: board; image flashed last
        self.held = {}                                          # by id: the locks of a board that we use
        self.stop = threading.Event()
        self.found_tools, self.tools_turn = None, threading.Lock()

    # programs

    def tools(self, again=False):
        with self.tools_turn:
            if again or self.found_tools is None:
                old = {t["path"]: t["version"] for t in self.found_tools or []}

                def look(name):
                    path = locate(*TOOLS[name][0])
                    if name == "pico-sdk" and not (os.environ.get("PICO_SDK_PATH") and shutil.which("cmake")):
                        path = None
                    return {"name": name, "path": path, "version": path and (old.get(path) or version(path, TOOLS[name][1])), "get": TOOLS[name][2]}
                with concurrent.futures.ThreadPoolExecutor(8) as pool:
                    self.found_tools = list(pool.map(look, TOOLS))
            return self.found_tools

    def tool(self, name):
        """-> path, or an error that says how to get it"""
        t = next(t for t in self.tools() if t["name"] == name)
        if not t["path"]:
            t = next(t for t in self.tools(again=True) if t["name"] == name)
        if not t["path"]:
            raise Refused("tool_missing", "%s is not installed on this computer." % name, 409, get=t["get"])
        return t["path"]

    # boards on USB

    def watch(self):
        said = None
        while not self.stop.wait(1):
            try:
                self.look()
            except Exception as e:                  # in a second it looks again. A board that comes then should still be seen
                if repr(e) != said:
                    said = repr(e)
                    traceback.print_exc()

    def look(self):
        """Compare what is plugged in with what we knew."""
        with self.lock:
            now, rows = time.monotonic(), {}
            before = {**{i: row for i, (row, at) in self.left.items() if now - at < SAME_BOARD}, **self.rows}
            found, sockets = list(scan()), {self.places[i] for i in before}
            serials = [(d["vid"], d["pid"], d["serial"]) for d in found]
            for d in sorted(found, key=lambda d: d["place"] not in sockets):       # known ones first, so that a new one never gets the id of another
                says = boards.match(d["vid"], d["pid"], bool(d["ports"]))
                if says["confidence"] == "none" and says["mode"] != "probe" and not d["ports"]:
                    continue
                id = next((i for i, row in before.items() if i not in rows and self._same(i, row, d, says)), None)
                if id is None:
                    id, socket = ("usb-" + hashlib.sha256((key % d).encode()).hexdigest()[:8] for key in ("%(vid)s:%(pid)s %(serial)s", "%(vid)s:%(pid)s at %(place)s"))
                    if not d["serial"] or serials.count((d["vid"], d["pid"], d["serial"])) > 1 or id in rows:      # cheap ones all have the same number, such as 0001
                        id = socket
                if self.known.get(id) in boards.all():
                    b = boards.get(self.known[id])
                    says.update(chip=b["chip"], board=b["id"], confidence="exact", candidates=[b["id"]])
                elif says["board"] is None and before.get(id, {}).get("board"):         # in its boot loader it doesn't say any more which board it is
                    says.update({k: before[id][k] for k in ("chip", "board", "confidence", "candidates")})
                port = self.ports.get(id)
                rows[id] = {"id": id, "port": next(iter(d["ports"]), None), "mount": mounted(d["disks"]), "vid": d["vid"], "pid": d["pid"], "product": d["product"], **says,
                            "busy": self.busy.get(id, (None,))[0], "serial": {"open": port is not None, "baud": port.baud if port else self.app.settings()["baud"]}}
                self.places[id], self.serials[id] = d["place"], d["serial"]
            self.left = {i: (row, self.left[i][1] if i in self.left else now) for i, row in before.items() if i not in rows}
            for i in list(self.debuggers):
                if i not in rows:                   # unplugged
                    threading.Thread(target=self.let_go, args=(i,), daemon=True).start()
            changed, self.rows = rows != self.rows, rows
            if changed:
                self.app.send({"t": "devices", "devices": self.list()})

    def _same(self, id, row, d, says):
        """Is this the board we called id? In another mode it has other USB ids, but the same socket, and the same chip or number."""
        if self.places[id] != d["place"]:
            return False
        was, now = (re.sub(r"\W", "", serial).lower() for serial in (self.serials[id], d["serial"]))        # the chip writes its MAC address with colons, many programs without
        if (row["vid"], row["pid"]) == (d["vid"], d["pid"]):
            return was == now
        return row["chip"] is not None and row["chip"] == says["chip"] or was == now != ""

    def list(self):
        return list(self.rows.values())

    def get(self, id):
        if id not in self.rows:
            raise Refused("not_found", "That board is not plugged in." if id and id.startswith("usb-") else "There is no device %r." % id, 404,
                          problems=[{"field": "device", "message": "is not plugged in", "accepted": [*self.rows, "sim:<board>"]}])
        return self.rows[id]

    def apart(self, id, program, told=True):
        """For a program that looks for a board itself and takes the first one that fits -> the USB serial number of this one if another one is plugged in, else None.
        told: whether the program can be given that number. An error if it could take the wrong one."""
        row, number = self.get(id), self.serials[id]
        others = {i: r for i, r in self.rows.items() if i != id and ((r["vid"], r["pid"]) == (row["vid"], row["pid"]) or r["mode"] == row["mode"] == "probe")}
        if others and told and number not in [self.serials[i] for i in others] and re.fullmatch(r"[\w:.-]+", number):       # it comes from the device and goes into a command, so only a plain one
            return number
        if any(r["vid"] == row["vid"] for r in others.values()):
            raise Refused("which_board", "Another board of this kind is plugged in, and %s could take that one instead. Unplug the other one first." % program, 409)
        return None

    def board(self, id):
        """-> the board file of a device, or an error that says how to settle it"""
        row = self.get(id)
        if row["board"] is None:
            then = "Ask the chip with probe. That can restart the board." if row["port"] else "Ask the user, then say it with probe and board."
            raise Refused("which_board", "The USB id of %s says nothing about the board behind it. %s" % (row["product"] or id, then), 409,
                          problems=[{"field": "board", "message": "is not known", "accepted": row["candidates"] or "any board id"}], fix={"name": "probe", "arguments": {"device": id}} if row["port"] else None)
        return boards.get(row["board"])

    def remember(self, id, board):
        self.get(id)
        with self.lock:
            self.known = {**{k: v for k, v in self.known.items() if k != id}, **({id: boards.get(board)["id"]} if board else {})}
            self.app.store.put("boards", self.known)
        self.look()
        return self.get(id)

    @contextlib.contextmanager
    def use(self, id, verb):
        """Only one verb at a time may use a board. Its serial port belongs to that verb, too."""
        with self.lock:
            row = self.get(id)
            self._free(id)
            self._take(id)
            self.busy[id] = verb, threading.get_ident()
        try:
            if verb != "debug":
                self.let_go(id)
            self.look()
            yield row
        finally:
            del self.busy[id]
            self._leave(id)
            self.look()

    def _take(self, id):
        """An error if another Hardwire is using this board, or another program that locks it. Else none can until _leave()."""
        with self.lock, contextlib.ExitStack() as locks:
            if id in self.held:
                return
            locks.enter_context(alone(self.places[id]))
            for file in shared(self.rows[id], self.serials[id]):
                try:
                    locks.enter_context(lock(file, "Another program on this computer is using that board right now. It has locked %s." % file))
                except OSError as e:
                    raise Refused("not_possible", "Hardwire leaves that board alone, because it can't lock it as other programs do: %s" % e, 409)
            self.held[id] = locks.pop_all()

    def _leave(self, id):
        """A verb at work still needs the board, and so does OpenOCD as long as debug has stopped the chip."""
        with self.lock:
            if id in self.held and id not in self.busy and id not in self.debuggers:
                self.held.pop(id).close()

    def _free(self, id, me=None):
        """An error if a verb is using this board, unless it runs in the thread me"""
        verb, thread = self.busy.get(id, (None, me))
        if thread != me:
            raise Refused("busy", "%s is using that board right now." % verb, 409)

    def let_go(self, id):
        """If debug has stopped the chip, it goes on."""
        if debugger := self.debuggers.pop(id, None):
            debugger.end()
            self._leave(id)

    def back(self, id, end, stopped):
        """Wait for a board that has left USB, until the time end. Many do that while they sleep, and for a moment when they restart -> is it there again?"""
        while True:
            self.look()
            if (self.rows.get(id) or {}).get("port"):
                return True
            if time.monotonic() >= end or stopped.wait(0.1):
                return False

    def settle(self, row):
        """esptool restarts the chip when it is done. If the USB port comes from the program, it goes away then, and comes back a moment later."""
        if boards.own_usb(row):
            with contextlib.suppress(Refused):
                self.wait_for(row["id"], boards.own_usb, 5, "come back")

    def wait_for(self, id, right, seconds, what):
        """Wait until the board is back and right(row) is true: after a restart USB devices leave and return."""
        end = time.monotonic() + seconds
        while time.monotonic() < end:
            self.look()
            row = self.rows.get(id)
            if row and right(row):
                return row
            time.sleep(0.2)
        raise Refused("no_answer", "The board did not %s within %d seconds." % (what, seconds), 409)

    # serial ports

    def enter_bootloader(self, id):
        row = self.get(id)
        how = "touch1200" if boards.own_usb(row) else self.board(id).get("serial", {}).get("bootloader")
        if how == "touch1200" and row["port"]:
            self.close(id)
            serial_port.touch(row["port"])
        elif how == "rts-dtr":
            self.open(id).bootloader(own_usb=(row["vid"], row["pid"]) == ("303a", "1001"))
        else:
            raise Refused("not_possible", "Hardwire can't restart this board into its boot loader. Hold its boot button while you plug it in or press reset.", 409)

    def open(self, id, baud=None):
        with self.lock:
            row, port = self.get(id), self.ports.get(id)
            self._free(id, threading.get_ident())
            if port and port.open and baud in (None, port.baud):
                return port
            if not row["port"]:
                raise Refused("no_port", "This board has no serial port right now.", 409)
            if port:
                self.close(id)
            baud = baud or (boards.get(row["board"]).get("baud") if row["board"] else None) or self.app.settings()["baud"]
            self._take(id)                          # from then on the port has a lock of its own
            try:
                port = self.ports[id] = serial_port.Port(row["port"], baud, lambda data: self.app.serial(id, None, data), lambda: self.lost(id))
            finally:
                self._leave(id)
        self.look()
        return port

    def lost(self, id):
        self.ports.pop(id, None)

    def flashed(self, id, artifact):
        with self.lock:
            self.running = {**self.running, id: artifact}
            self.app.store.put("running", self.running)

    def close(self, id):
        with self.lock:
            self._free(id, threading.get_ident())
            port = self.ports.pop(id, None)
        if port:
            port.close()
            self.look()
