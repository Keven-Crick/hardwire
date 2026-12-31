"""How each build and flash program is called, and what a firmware image must look like.

A new flash program is one function in FLASH that returns its argument list.

Copyright (c) 2026 Keven Crick. SPDX-License-Identifier: MIT"""
from __future__ import annotations

import bisect
import collections
import configparser
import contextlib
import hashlib
import itertools
import os
import pathlib
import re
import shlex
import shutil
import struct
import subprocess
import tempfile
import threading
import time

from . import boards, probe, programs
from .contract import Refused

KEEP_LOGS = 100
MAC = re.compile(r"\b(?:[0-9a-f]{2}:){5,7}[0-9a-f]{2}\b", re.I)      # esptool prints the address of the chip; it stays private
ERRORS = [re.compile(p, re.I) for p in (r"\berror:|^CMake Error at", r"undefined reference|fatal|not found|No such file|FAILED|\berror\b")]      # the most telling first


def build_diagnostics(lines, first):
    """Keep distinct compiler errors and notes lost before the tail of a long build log."""
    seen = {first, *lines[-12:]}
    found = []
    for line in lines[:-12]:
        if line not in seen and re.search(r"\b(?:error:|note:|undefined reference to\b)", line, re.I):
            seen.add(line)
            found.append(line[:300])
            if len(found) == 6:
                break
    return found or None


def run(call, argv, what, cwd=None, env=None):
    """Run a program to its end. The page sees its output, and all of it goes to a log file -> its lines"""
    folder = call.app.folder / "logs"
    for old in sorted(folder.iterdir(), key=lambda p: p.stat().st_mtime)[:-KEEP_LOGS]:
        old.unlink(missing_ok=True)                 # two verbs may tidy up at the same moment
    log, lines, rest = folder / ("%s %s.txt" % (time.strftime("%Y-%m-%d %H%M%S"), call.row["id"])), [], ""
    p = programs.start(argv, cwd=cwd, env=env or programs.environment(), stdin=subprocess.DEVNULL, stdout=subprocess.PIPE, stderr=subprocess.STDOUT)
    call.on_stop(lambda: programs.stop(p))
    with p.stdout, open(log, "w", encoding="utf-8") as out:
        out.write("$ %s\n" % " ".join(argv))
        while chunk := os.read(p.stdout.fileno(), 65536):
            *new, rest = re.split(r"[\r\n]+", rest + chunk.decode(errors="replace"))
            for line in (MAC.sub("(hidden)", x) for x in new if x.strip()):
                percent = re.search(r"(\d{1,3})(?:\.\d+)?\s?%", line)
                call.say(line, min(100, int(percent[1])) if percent else None)
                lines.append(line)
                out.write(line + "\n")
        if rest.strip():
            lines.append(MAC.sub("(hidden)", rest))
            out.write(lines[-1] + "\n")
    code = p.wait()
    call.on_stop(None)
    if code or call.stopped.is_set():
        if any("bad cpu type" in x.lower() for x in lines):         # Arduino's compiler for the Uno, on a new Mac
            raise Refused("tool_missing", "This needs a program that is made for Macs with an Intel processor. It runs here too, once Apple's Rosetta is installed. The user has to do that, "
                          "because Apple asks them to accept a licence.", 409,
                          get="softwareupdate --install-rosetta", log=str(log))
        lines = lines or ["%s ended with code %d and said nothing." % (argv[0], code)]
        at = next((i for e in ERRORS for i, x in enumerate(lines) if e.search(x)), -1)
        first = lines[at]
        if first.startswith("CMake Error at"):      # the reason is in the indented lines below
            first += " " + " ".join(x.strip() for x in itertools.takewhile(lambda x: x.startswith("  "), lines[at + 1:]))
        raise Refused(what, first.strip()[:600], 409, last_lines=[x[:300] for x in lines[-12:]], log=str(log),
                      diagnostics=build_diagnostics(lines, lines[at]) if what == "build_failed" else None)
    return lines


# building: f(call, folder, out, board) -> (image as bytes, path of the ELF file, offset or None for the usual one, what the program said)

MEMORY = re.compile(r"^(Sketch uses|Global variables use|Low memory|RAM: |Flash: )|\bbinary size 0x")

def framework(folder):
    """What the project in this folder is built with. None: there is no project in it"""
    if os.path.isfile(folder / "platformio.ini"):   # unlike pathlib's, these say no if the folder can't be read
        return "platformio"
    if os.path.isfile(folder / "CMakeLists.txt"):
        text = (folder / "CMakeLists.txt").read_text(errors="replace")
        return "pico-sdk" if "pico_sdk" in text or "PICO_SDK" in text else "esp-idf"
    return "arduino" if any(folder.glob("*.ino")) else None


def newest(folder, *patterns):
    """The latest file for the first pattern that matches at all."""
    for pattern in patterns:
        found = sorted(folder.rglob(pattern), key=lambda p: p.stat().st_mtime)
        if found:
            return found[-1]
    raise Refused("build_failed", "The build ended well but left no %s in %s." % (" or ".join(patterns), folder), 409)


def arduino(call, folder, out, board):
    how = board["build"]["arduino"]
    package, cli = ":".join(how["fqbn"].split(":")[:2]), call.app.devices.tool("arduino-cli")
    if call.args.get("libraries"):
        run(call, [cli, "lib", "install", "--no-color", *call.args["libraries"]], "library_failed")
    argv = [cli, "compile", "--no-color", "--fqbn", how["fqbn"], "--build-path", str(out / "work"), "--output-dir", str(out / "image"), str(folder)]
    try:
        said = run(call, argv, "build_failed")
    except Refused as e:
        if "platform not installed" in e.error["message"].lower() or "not found: platform" in e.error["message"].lower():
            index = ["--additional-urls", how["index"]] if "index" in how else []
            named = "arduino-cli" if shutil.which("arduino-cli") else shlex.quote(cli)          # it may be in a folder that isn't on the PATH
            # On Windows some cores go on with installers for USB drivers, which wait for an administrator behind the other windows. Windows 10 and later have these drivers
            quiet = ["--skip-post-install"] if os.name == "nt" else []
            raise Refused("tool_missing", "The Arduino core %s is not installed. Some cores take several GB." % package, 409, get=" ".join([named, "core install", package, *index, *quiet]))
        raise
    kinds = {"hex": ["*.ino.hex"], "uf2": ["*.uf2", "*.ino.hex"], "bin": ["*.merged.bin", "*.ino.bin"]}[board["image"]["format"]]
    image = newest(out / "image", *kinds)
    only_app = "esp_chip_id" in board["image"] and not image.name.endswith(".merged.bin")       # from an old version of the core
    return image.read_bytes(), newest(out / "image", "*.elf"), "0x10000" if only_app else None, said


def platformio(call, folder, out, board):
    pio, wanted = call.app.devices.tool("platformio"), board["build"]["platformio"]["board"]
    ini = configparser.ConfigParser(interpolation=None, strict=False)
    ini.read(folder / "platformio.ini", encoding="utf-8")
    names = {s[4:]: ini[s].get("board") for s in ini.sections() if s.startswith("env:")}
    env = next((n for n, b in names.items() if b == wanted), None)
    if env is None:
        raise Refused("no_project", "platformio.ini has no environment for this board. Add one with board = %s and platform = %s." % (wanted, board["build"]["platformio"]["platform"]),
                      problems=[{"field": "board", "message": "is not in platformio.ini", "accepted": names}])
    said = run(call, [pio, "run", "--project-dir", str(folder), "--environment", env], "build_failed")
    made = folder / ".pio" / "build" / env
    image = newest(made, "firmware." + board["image"]["format"], *(["firmware.hex"] if board["image"]["format"] == "uf2" else []))
    data = image.read_bytes()
    if "esp_chip_id" in board["image"]:             # PlatformIO leaves the pieces; one image for the whole flash is easier to handle
        start = next(m["address"] for m in board["flash"] if m["with"] == "esptool")
        pieces = {int(start, 16): made / "bootloader.bin", 0x8000: made / "partitions.bin", 0x10000: image}
        first_app = next(iter(pathlib.Path(os.path.expanduser(os.environ.get("PLATFORMIO_CORE_DIR") or probe.PLATFORMIO), "packages").glob("framework-arduinoespressif32*/tools/partitions/boot_app0.bin")), None)
        if first_app:
            pieces[0xE000] = first_app
        data = bytearray()
        for at, piece in sorted(pieces.items()):
            data += b"\xff" * (at - len(data)) + piece.read_bytes()
    return bytes(data), newest(made, "firmware.elf"), None, said


def esp_idf(call, folder, out, board):
    target, config = board["build"]["esp-idf"]["target"], folder / "sdkconfig"
    # What the user chose in menuconfig counts. Without that, or if it is for another chip, the settings lie beside the build, so that the folder
    # stays as it is. ESP-IDF makes them from sdkconfig.defaults only if they aren't there yet.
    if not config.exists() or 'CONFIG_IDF_TARGET="%s"' % target not in config.read_text(encoding="utf-8", errors="replace"):
        config, source = out / "sdkconfig", out / "defaults"
        defaults = b"\n".join(p.read_bytes() for p in sorted(folder.glob("sdkconfig.defaults*")))
        if not source.exists() or source.read_bytes() != defaults:
            config.unlink(missing_ok=True)
            source.write_bytes(defaults)
    idf = [call.app.devices.tool("esp-idf"), "-B", str(out), "-DSDKCONFIG=%s" % config, "-DIDF_TARGET=" + target]
    said = run(call, [*idf, "build"], "build_failed", cwd=folder)
    run(call, [*idf, "merge-bin", "-o", "merged.bin"], "build_failed", cwd=folder)
    return (out / "merged.bin").read_bytes(), max(out.glob("*.elf"), key=lambda p: p.stat().st_mtime), None, said


def pico_sdk(call, folder, out, board):
    compiler = pathlib.Path(call.app.devices.tool("pico-sdk"))
    run(call, ["cmake", *(["-G", "Ninja"] if os.name == "nt" else []), "-S", str(folder), "-B", str(out), "-DPICO_BOARD=" + board["build"]["pico-sdk"]["board"],
               "-DPICO_TOOLCHAIN_PATH=%s" % compiler.parent], "build_failed")
    said = run(call, ["cmake", "--build", str(out), "--parallel", str(os.cpu_count() or 1)], "build_failed")
    return newest(out, "*.uf2").read_bytes(), newest(out, "*.elf"), None, said


BUILD = {"arduino": arduino, "platformio": platformio, "esp-idf": esp_idf, "pico-sdk": pico_sdk}
turns = collections.defaultdict(threading.Lock)     # two agents may build the same project at the same time


def build(call, folder, board, kind=None):
    """-> (the artifact, what the program said about flash and RAM)"""
    kind = kind or framework(folder)
    if kind not in board["build"]:
        raise Refused("not_possible", "%s can't be built with %s." % (board["name"], kind), problems=[{"field": "framework", "message": "does not fit the board", "accepted": list(board["build"])}])
    if call.args.get("libraries") and kind != "arduino":
        raise Refused("invalid_arguments", "libraries is only for Arduino sketches. A PlatformIO project names them in platformio.ini, as lib_deps.", problems=[{"field": "libraries", "message": "does not fit a %s project" % kind}])
    out = call.app.folder / "build" / hashlib.sha256(("%s %s %s" % (folder, board["id"], kind)).encode()).hexdigest()[:16]
    out.mkdir(parents=True, exist_ok=True)
    with turns[out]:
        data, elf, offset, said = BUILD[kind](call, folder, out, board)
        format = board["image"]["format"]
        if format == "uf2" and data[:1] == b":":
            data = to_uf2(hex_ranges(data), int(board["image"]["uf2_family"][0], 16))
        if format == "bin":
            offset = offset or board["image"]["offset"]
            data = data.rstrip(b"\xff") + b"\xff" * 16    # the Arduino core fills an ESP32 image up to the size of the flash
        check(data, format, board)
        return call.app.store.add_artifact(data, "%s-%s.%s" % (folder.name, board["id"], format), board["chip"], format, offset, elf), [x for x in said if MEMORY.search(x)]


def take(app, data, name, board=None, offset=None):
    """Keep an image that somebody brought along -> the artifact"""
    path, elf = pathlib.PurePath(name), None
    format = path.suffix.lower().removeprefix(".")
    if data[:4] == ELF and not (format == "bin" and offset):       # Rust gives an ELF file no ending, Keil calls it .axf. A .bin with an offset goes there as it is
        format = "elf"
    if format not in ("bin", "hex", "uf2", "elf"):
        raise Refused("wrong_image", "%s is not a .bin, .hex, .uf2 or .elf file." % name)
    if board is None and format == "uf2":
        families = uf2_families(data)
        board = next((b for b in boards.all().values() if families & {int(f, 16) for f in b["image"].get("uf2_family", [])}), None)
    if board is None:
        raise Refused("which_board", "%s .%s file doesn't say which chip it is for. Say which board." % ("An" if format == "elf" else "A", format), problems=[{"field": "board", "message": "is missing"}])
    if format == "elf":
        if offset is not None:
            raise Refused("invalid_arguments", "An .elf file says itself where everything goes. Leave out offset.", problems=[{"field": "offset", "message": "is only for a .bin"}])
        elf, (data, format, offset) = data, from_elf(data, board)
        name = "%s.%s" % (path.stem, format)
    check(data, format, board, offset)
    if format == "bin" and offset is None:
        only_app = "esp_chip_id" in board["image"] and data[32:36] == b"\x32\x54\xcd\xab"      # the mark of an app without its boot loader
        offset = "0x10000" if only_app else board["image"].get("offset", "0x0")
    return app.store.add_artifact(data, name, board["chip"], format, offset if format == "bin" else None, elf)


# images

def hex_ranges(data):
    """Read an Intel HEX file, checking every line -> [(first address, bytes)]"""
    base, runs = 0, []
    for n, line in enumerate(data.decode("ascii", "replace").split(), 1):
        try:
            raw = bytes.fromhex(line[1:]) if line[0] == ":" else b""
        except ValueError:
            raw = b""
        if len(raw) < 5 or raw[0] != len(raw) - 5 or sum(raw) & 0xFF:
            raise Refused("wrong_image", "Line %d of the .hex file is damaged." % n)
        address, kind, body = int.from_bytes(raw[1:3], "big"), raw[3], raw[4:-1]
        if kind == 0:
            if runs and runs[-1][0] + len(runs[-1][1]) == base + address:
                runs[-1][1].extend(body)
            else:
                runs.append((base + address, bytearray(body)))
        elif kind == 1:
            return runs
        elif kind in (2, 4):
            base = int.from_bytes(body, "big") << (4 if kind == 2 else 16)
        elif kind > 5:                              # what follows for the V2 is in records that no other program knows, so only the part for the V1 would get flashed
            raise Refused("wrong_image", "This .hex file is for two boards at once, the micro:bit V1 and V2 (Universal Hex). Copy it to the drive MICROBIT instead of flashing it.")
    raise Refused("wrong_image", "The .hex file has no end. It was cut off.")


def to_hex(runs):
    """The reverse of hex_ranges. No line crosses a multiple of 64 KB, because programs don't agree on what that means."""
    lines, upper = [], 0

    def line(kind, address, body):
        raw = struct.pack(">BHB", len(body), address, kind) + body
        lines.append(":%s%02X\r\n" % (raw.hex().upper(), -sum(raw) & 0xFF))
    for start, data in runs:
        at, end = start, start + len(data)
        while at < end:
            if at >> 16 != upper:
                upper = at >> 16
                line(4, 0, struct.pack(">H", upper))
            stop = min(at + 16, end, (upper + 1) << 16)
            line(0, at & 0xFFFF, bytes(data[at - start:stop - start]))
            at = stop
    line(1, 0, b"")
    return "".join(lines).encode()


def to_uf2(runs, family):
    """For boards that take a .uf2 but whose build leaves only a .hex, and for .elf files."""
    pages, out = {}, bytearray()
    for start, data in runs:
        at = start
        while at < start + len(data):
            skip = at % 256
            piece = data[at - start:at - start + 256 - skip]
            pages.setdefault(at - skip, bytearray(b"\xff" * 256))[skip:skip + len(piece)] = piece
            at += len(piece)
    for n, (address, page) in enumerate(sorted(pages.items())):
        out += struct.pack("<8I", 0x0A324655, 0x9E5D5157, 0x2000, address, 256, n, len(pages), family) + bytes(page).ljust(476, b"\0") + struct.pack("<I", 0x0AB16F30)
    return bytes(out)


# ELF files, as a linker makes them: the program in parts, each with its address

ELF = b"\x7fELF"
ARCHS = {40: "arm", 83: "avr", 94: "xtensa", 243: "riscv32"}          # their number in the file, and their name in the board files
SPOKEN = {"arm": "an Arm", "avr": "an AVR", "riscv32": "a RISC-V", "xtensa": "an Xtensa"}
FLASH_AT = {"rp2040": 0x10000000, "rp2350": 0x10000000, "imxrt1062": 0x60000000}       # for boards that take no .bin. The flash of the others is at 0
RP2350_RISCV = 0xE48BFF5A                           # the RP2350 has Arm and RISC-V processors, and the family in a .uf2 says which of them start
FOR_RP2350 = re.compile(rb"\xd3\xde\xff\xff\x42\x01.[\x10-\x17\x90-\x97]", re.S)        # the block that this chip looks for in the first 4 KB. It names the chip, too
AVR_NOTE = re.compile(rb"\x04\0{3}.{4}\x01\0{3}AVR\0.{32}\0([a-z0-9]+)\0", re.S)       # here avr-gcc says which chip it was for
ESP_RAM = {"esp32": [(0x3FFAE000, 0x40000000), (0x40070000, 0x400C0000)], "esp32-s2": [(0x3FFB0000, 0x40000000), (0x40020000, 0x40070000)],
           "esp32-s3": [(0x3FC88000, 0x3FD00000), (0x40370000, 0x403E0000)], "esp32-c2": [(0x3FCA0000, 0x3FCE0000), (0x4037C000, 0x403C0000)],
           "esp32-c3": [(0x3FC80000, 0x3FCE0000), (0x4037C000, 0x403E0000)], "esp32-c5": [(0x40800000, 0x40860000)], "esp32-c6": [(0x40800000, 0x40880000)],
           "esp32-c61": [(0x40800000, 0x40860000)], "esp32-h2": [(0x40800000, 0x40850000)], "esp32-h4": [(0x40810000, 0x40860000)],
           "esp32-p4": [(0x4FF00000, 0x4FFC0000)], "esp32-s31": [(0x2F000000, 0x2F080000)]}      # as in esptool, and for the H2 and the P4 as in their manuals
BESIDE = {"avr": (0x810000, 0x860000), "ra4m1": (0x01010018, 0x01010038)}      # EEPROM, fuses, lock bits and signature of an AVR, and the ID code of an RA4M1


def elf_meta(data):
    """What the head of an ELF file says -> {arch, entry, parts, sections}: the processor, where the program begins, and its two tables, each as the places
    of its rows. Refuses anything that isn't a finished program for a microcontroller."""
    wrong = lambda text: Refused("wrong_image", text)
    if data[:4] != ELF:
        raise wrong("This is not an .elf file.")
    if len(data) < 52:
        raise wrong("The .elf file is cut off.")
    if data[4] == 2:
        raise wrong("This .elf file is for a 64-bit processor, such as that of a computer. No board has one.")
    if data[5] == 2:
        raise wrong("This .elf file is for a processor that puts the highest byte of a number first (big-endian). No board has one.")
    kind, machine, _, entry, parts, sections, _, _, step, count, width, rows, _ = struct.unpack_from("<HHIIIIIHHHHHH", data, 16)
    if data[4:6] != b"\1\1" or count and step != 32 or rows and width != 40:
        raise wrong("The .elf file is damaged.")
    if kind != 2:
        raise wrong("This .elf file is not a finished program. A linker still has to make one out of it.")
    if machine not in ARCHS:
        raise wrong("This .elf file is for a processor that no board has (number %d)." % machine)
    if max(parts + count * 32, sections + rows * 40) > len(data):
        raise wrong("The .elf file is cut off.")
    return {"arch": ARCHS[machine], "entry": entry, "parts": range(parts, parts + count * 32, 32), "sections": range(sections, sections + rows * 40, 40)}


def elf_ranges(data):
    """The parts of a program that have to be stored -> [(first address, bytes)], sorted. For variables that is the address in flash where their first
    values are. The program itself copies them to RAM. A part without bytes is RAM that it only clears."""
    head, view, found = elf_meta(data), memoryview(data), []        # no copies: a bad file can name the same bytes 65535 times
    rows = (struct.unpack_from("<6I", data, at) for at in head["sections"])
    sections = sorted(at for _, kind, flags, _, at, size in rows if flags & 2 and kind != 8 and size)         # where in the file those are that go into the memory of the chip
    for row in head["parts"]:
        kind, at, used, stored, size, room = struct.unpack_from("<6I", data, row)
        if kind != 1 or not size:
            continue
        if at + size > len(data):
            raise Refused("wrong_image", "The .elf file is cut off.")
        if size > room or max(stored + size, used + room) > 1 << 32:
            raise Refused("wrong_image", "The .elf file is damaged: a part of it doesn't fit into its place.")
        skip = 0
        if at < 52 or at <= head["parts"].start < at + size:
            # Many linkers for Arm begin the first part with the head of the file itself, up to 64 KB before the program, where the chip may have a boot loader.
            if not sections:
                raise Refused("wrong_image", "This .elf file doesn't say where its program begins: its table of sections was removed. Use the file from before that.")
            first = bisect.bisect_left(sections, at)
            skip = sections[first] - at if first < len(sections) else size
        if skip < size:
            found.append((stored + skip, view[at + skip:at + size]))
    return sorted(found, key=lambda p: p[0])


def flash_at(board):
    """-> (where the flash of this board begins, where its programs begin). In between is a boot loader, if it has one"""
    first = int(board["image"]["offset"], 16) if "offset" in board["image"] else FLASH_AT.get(board["chip"], 0)
    return first - first % (1 << (board["flash_kb"] * 1024 - 1).bit_length()), first           # memory begins at a multiple of its size, rounded up to a power of 2


def from_elf(data, board):
    """Make what this board takes out of an ELF file -> (image, format, offset or None). Refuses what the chip could not start."""
    head, want, chip, name = elf_meta(data), board["image"], board["chip"], board["name"]
    wrong, arch = lambda text, *values: Refused("wrong_image", text % values), head["arch"]
    families = [int(f, 16) for f in want.get("uf2_family", [])]
    family = RP2350_RISCV if arch == "riscv32" and RP2350_RISCV in families else families[0] if families else None
    if arch != board["arch"] and family != RP2350_RISCV:
        raise wrong("This .elf file is for %s processor, but %s has %s one.", SPOKEN[arch], name, SPOKEN[board["arch"]])
    parts, espressif = elf_ranges(data), arch == "xtensa" or "esp_chip_id" in want
    if not parts:
        raise wrong("There is no program in this .elf file.")
    if espressif and not all(any(a <= at and at + len(part) <= b for a, b in ESP_RAM.get(chip, [])) for at, part in parts):
        raise wrong("An .elf file is only a part of what %s needs to start. " + (
            "The boot loader and the table of partitions are not in it. Flash the project folder, or an image that has all three, such as the .merged.bin that Arduino leaves next to it."
            if "esp_chip_id" in want else "The boot loader is not in it. Flash the project folder, or the .bin that the build leaves next to it."), name)
    if chip.startswith("ch32"):                     # it shows its flash at 0, too. Linker scripts use one or the other, a .uf2 the lower one and a .bin the upper one
        low, high = 0x08000000, 0x10000000
        parts = [(at - low if low <= at < high else at, part) if want["format"] == "uf2" else (at + low if at < low else at, part) for at, part in parts]
        parts.sort(key=lambda p: p[0])
    for (a, part), (b, _) in itertools.pairwise(parts):
        if a + len(part) > b:
            raise wrong("The .elf file is damaged: two parts of it are for the same address, 0x%08x.", b)
    if espressif:
        if len(parts) > 16 or not any(at <= head["entry"] < at + len(part) for at, part in parts):
            raise wrong("%s can't start this .elf file. Its boot ROM loads 16 parts at most, and the program has to begin in one of them.", name)
        return esp_image(head["entry"], parts, board), "bin", next(how["address"] for how in board["flash"] if how["with"] == "esptool")

    begins, (base, first) = parts[0][0], flash_at(board)
    boot = {"nrf52840": 0x1000, "ch32x035": 0x4000}.get(chip, 0) if want["format"] == "uf2" else 0        # that much has its boot loader, or more, depending on the version
    if begins < boot or not boot and begins != first:
        raise wrong("This program begins at the address 0x%08x, but on %s programs begin %s 0x%08x.", begins, name, "behind" if boot else "at", boot or first)
    said, plain = arch == "avr" and AVR_NOTE.search(data), lambda chip: re.sub(r"[a-z]+$", "", chip)          # the letters at the end are for variants, such as the P of an ATmega328P
    if said and plain(said[1].decode()) != plain(chip):
        raise wrong("This .elf file is for the %s, but %s has the %s.", said[1].decode(), name, chip)
    low, high = BESIDE.get(arch) or BESIDE.get(chip, (0, 0))        # what isn't in flash stays as it is. An upload from Arduino leaves it alone, too
    parts, end = [p for p in parts if not low <= p[0] < high], base + board["flash_kb"] * 1024
    for at, part in parts:
        if at + len(part) > end:
            raise wrong("This .elf file has something for the address 0x%08x, but the flash of %s ends at 0x%08x.", at + len(part) - 1, name, end)
    start = begins & ~4095
    image = bytearray(b"\xff" * (parts[-1][0] + len(parts[-1][1]) - start))
    for at, part in parts:
        image[at - start:at - start + len(part)] = part
    if chip in ("rp2040", "rp2350") and bool(FOR_RP2350.search(image[:4096])) != (chip == "rp2350"):
        raise wrong("This .elf file is for the %s, but %s has the %s.", "rp2040" if chip == "rp2350" else "rp2350", name, chip)
    if chip == "rp2040" and boot_sum(image[:252]) != image[252:256]:
        raise wrong("%s would not start with this .elf file. The RP2040 first looks for a checksum at the end of the first 256 bytes, and it is missing or wrong. If the build made a .uf2 file too, use that.", name)
    if want["format"] == "hex":
        return to_hex(parts), "hex", None
    if want["format"] == "bin":
        return bytes(image[begins - start:]), "bin", want["offset"]
    # The boot ROM of the RP2040 counts pages to know when to erase the next sector, so of each sector that is used, all pages go in.
    sectors = sorted({n for at, part in parts for n in range(at - start >> 12, (at - start + len(part) - 1 >> 12) + 1)})
    return to_uf2([(start + (n << 12), image[n << 12:n + 1 << 12]) for n in sectors], family), "uf2", None


def boot_sum(data):
    """The checksum that the boot ROM of the RP2040 wants to see (CRC-32/MPEG-2) -> 4 bytes"""
    crc = 0xFFFFFFFF
    for byte in data:
        crc ^= byte << 24
        for _ in range(8):
            crc = (crc << 1 ^ (0x04C11DB7 if crc >> 31 else 0)) & 0xFFFFFFFF
    return crc.to_bytes(4, "little")


def esp_image(entry, parts, board):
    """A program that uses only the RAM of an Espressif chip, as its boot ROM takes it in place of a boot loader: what to copy where, a checksum and
    a hash. Whatever runs from flash needs a boot loader."""
    size = max(board["flash_kb"] // 1024, 1).bit_length() - 1
    out = struct.pack("<4BIB3xHBHH4xB", 0xE9, len(parts), 2, size << 4, entry, 0xEE, board["image"]["esp_chip_id"], 0, 0, 0xFFFF, 1)       # 2: two lines (DIO), which every flash chip can do
    check = 0xEF
    for at, part in parts:
        body = bytes(part).ljust(len(part) + 3 & ~3, b"\0")
        out += struct.pack("<II", at, len(body)) + body
        for byte in body:
            check ^= byte
    out = out.ljust(len(out) // 16 * 16 + 15, b"\0") + bytes([check])
    return out + hashlib.sha256(out).digest()


def used_sectors(data):
    """The parts of a flash image that hold something -> [(offset, bytes)]. Skipping the empty ones keeps the settings that a
    program has stored in between."""
    runs, size = [], 4096
    for at in range(0, len(data), size):
        sector = data[at:at + size]
        if sector.strip(b"\xff"):
            if runs and runs[-1][0] + len(runs[-1][1]) == at:
                runs[-1][1].extend(sector)
            else:
                runs.append((at, bytearray(sector)))
    return runs


def first_program(data):
    """What comes first in a flash image for an Espressif chip -> (where it begins, its first 16 bytes), or (None, b"") if it isn't a program"""
    at, first = next(iter(used_sectors(data)), (None, b""))
    return (at, bytes(first[:16])) if len(first) >= 16 and first[0] == 0xE9 and 0 < first[1] <= 16 else (None, b"")       # 1 to 16 segments


def uf2_families(data):
    """Which chips a .uf2 file says it is for. Checks every block."""
    if len(data) % 512 or not data:
        raise Refused("wrong_image", "The .uf2 file is cut off.")
    families = set()
    for at in range(0, len(data), 512):
        one, two, flags = struct.unpack_from("<III", data, at)
        if (one, two) != (0x0A324655, 0x9E5D5157):
            raise Refused("wrong_image", "This is not a .uf2 file.")
        if flags & 0x2000:
            families.add(struct.unpack_from("<I", data, at + 28)[0])
    return families


def check(data, format, board, offset=None):
    """Refuse an image that is damaged, too big, or for another chip. offset: where a .bin goes, None for the start of the flash"""
    want, wrong = board["image"], lambda text: Refused("wrong_image", text)
    if format == "hex":
        runs = hex_ranges(data)
        size = sum(len(b) for _, b in runs)
        if board["arch"] == "avr" and runs and max(a + len(b) for a, b in runs) > board["flash_kb"] * 1024:
            raise wrong("This .hex file is for a chip with more flash than the %s." % board["chip"])
    elif format == "uf2":
        size, families = len(data) // 2, uf2_families(data)
        allowed = {int(f, 16) for f in want.get("uf2_family", [])}
        if allowed and not families & allowed:
            raise wrong("This .uf2 file is for another chip than the %s (family %s)." % (board["chip"], ", ".join("0x%08x" % f for f in sorted(families)) or "not given"))
    else:
        size = len(data.rstrip(b"\xff"))
        if "esp_chip_id" in want:
            _, head = first_program(data)
            if head:
                if int.from_bytes(head[12:14], "little") != want["esp_chip_id"]:
                    raise wrong("This image is for another chip than the %s." % board["chip"])
            elif offset is None or int(offset, 16) == int(want["offset"], 16):         # elsewhere it can be anything, such as settings or a file system
                raise wrong("This is not an image for an Espressif chip.")
    # Modules with the same Espressif chip have 2 to 32 MB. esptool looks at the chip and refuses what doesn't fit.
    if size > board["flash_kb"] * 1024 and "esp_chip_id" not in want:
        raise wrong("The image has %d KB, but the board only %d KB of flash." % (size // 1024, board["flash_kb"]))
    raw = {how["with"] for how in board["flash"]} & {"avrdude", "probe-rs"}         # these also write a .bin where a build leaves a .hex
    if format != want["format"] and not (format == "hex" and want["format"] == "bin" or format == "bin" and want["format"] == "hex" and raw):
        raise wrong("%s takes .%s files." % (board["name"], want["format"]))


# flashing: f(tool, version, how, row, image, folder) -> argument list. how is the entry in the board file, row the device,
# image is {path, format, offset, data}, folder an empty one for more files

def esptool(tool, version, how, row, image, folder):
    argv = [tool, "--chip", how["chip"], "--port", row["port"], "--baud", str(how.get("baud", 460800)), word(version, "write-flash")]
    for at, part in used_sectors(image["data"]):
        path = folder / ("%x.bin" % at)
        path.write_bytes(part)
        argv += ["0x%x" % (int(image["offset"], 16) + at), str(path)]
    return argv


def arduino_cli(tool, version, how, row, image, folder):
    return [tool, "upload", "--no-color", "--fqbn", how["fqbn"], "--port", row["port"], "--input-file", str(image["path"])]


def avrdude(tool, version, how, row, image, folder):
    argv = [tool, "-p", how["chip"], "-c", how["protocol"], "-P", row["port"], "-b", str(how["baud"]), "-D", "-U", "flash:w:%s:%s" % (image["path"], "r" if image["format"] == "bin" else "i")]
    return argv + avrdude_conf(tool)


def avrdude_conf(tool):
    conf = pathlib.Path(tool).parent.parent / "etc" / "avrdude.conf"        # the one from the Arduino folder needs to be told
    return ["-C", str(conf)] if conf.exists() else []


def picotool(tool, version, how, row, image, folder):
    return [tool, "load", "-x", "-f", str(image["path"])]


def dfu_util(tool, version, how, row, image, folder):
    return [tool, "-d", "%(vid)s:%(pid)s" % row, "-a", "0", *(["-s", how["address"] + ":leave"] if "address" in how else ["-Q"]), "-D", str(image["path"])]


def st_link(how):
    return ["--serial", how["number"]] if how.get("number") else []


def st_flash(tool, version, how, row, image, folder):
    return [tool, *st_link(how), "--reset", *(["--format", "ihex", "write", str(image["path"])] if image["format"] == "hex" else ["write", str(image["path"]), image["offset"]])]


def its_probe(how, row):
    return ["--probe", "%s:%s:%s" % (row["vid"], row["pid"], how["number"])] if how.get("number") else []


def probe_rs(tool, version, how, row, image, folder):
    return [tool, "download", "--chip", how["chip"], *its_probe(how, row), "--binary-format", image["format"], *(["--base-address", image["offset"]] if image["format"] == "bin" else []), str(image["path"])]


def cube(tool, how, *does):
    """STM32CubeProgrammer connects first, and then does the rest in this order."""
    return [tool, "-c", "port=SWD", *(["sn=" + how["number"]] if how.get("number") else []), *(["mode=" + how["mode"]] if "mode" in how else []), *does]


def cube_programmer(tool, version, how, row, image, folder):
    return cube(tool, how, "-w", str(image["path"]), *([image["offset"]] if image["format"] == "bin" else []), "-v", "-rst")


def teensy(tool, version, how, row, image, folder):
    return [tool, "--mcu=" + how["chip"], "-w", "-s", "-v", str(image["path"])]


def wlink(tool, version, how, row, image, folder):
    return [tool, "flash", *(["--address", image["offset"]] if image["format"] == "bin" else []), str(image["path"])]


def minichlink(tool, version, how, row, image, folder):
    return [tool, "-w", str(image["path"]), "flash", "-b"]


FLASH = {"esptool": esptool, "arduino-cli": arduino_cli, "avrdude": avrdude, "picotool": picotool, "dfu-util": dfu_util, "st-flash": st_flash, "probe-rs": probe_rs,
         "STM32_Programmer_CLI": cube_programmer, "teensy_loader_cli": teensy, "wlink": wlink, "minichlink": minichlink}
BY_PROBE = {"st-flash", "probe-rs", "STM32_Programmer_CLI", "wlink", "minichlink"}
BY_NUMBER = {"st-flash", "probe-rs", "STM32_Programmer_CLI"}      # those of them that take the serial number of the probe that is meant

# what else they can do: f(tool, version, how, row) -> argument list
ERASE = {"esptool": lambda tool, version, how, row: [tool, "--chip", how["chip"], "--port", row["port"], word(version, "erase-flash")],
         "picotool": lambda tool, version, how, row: [tool, "erase", "-a", "-f"],
         "st-flash": lambda tool, version, how, row: [tool, *st_link(how), "erase"],
         "probe-rs": lambda tool, version, how, row: [tool, "erase", "--chip", how["chip"], *its_probe(how, row)],
         "STM32_Programmer_CLI": lambda tool, version, how, row: cube(tool, how, "-e", "all"),
         "wlink": lambda tool, version, how, row: [tool, "erase"],
         "minichlink": lambda tool, version, how, row: [tool, "-E"]}
RESET = {"picotool": lambda tool, version, how, row: [tool, "reboot", "-f"],
         "st-flash": lambda tool, version, how, row: [tool, *st_link(how), "reset"],
         "probe-rs": lambda tool, version, how, row: [tool, "reset", "--chip", how["chip"], *its_probe(how, row)],
         "STM32_Programmer_CLI": lambda tool, version, how, row: cube(tool, how, "-rst"),
         "wlink": lambda tool, version, how, row: [tool, "reset"]}

def read_baud(how, row):
    """How fast esptool copies the flash. The chip's own USB port has no baud rate, but with an older esptool, such as 4.12, the chip sends every byte to its serial pins as well and waits for them."""
    vid, own_usb = (row.get("vid") or "").lower(), (row.get("vid"), row.get("pid")) == ("303a", "1001")
    return how.get("baud", 2000000 if own_usb else 115200 if vid in ("10c4", "1a86") else 460800)


# copying the flash into a file: f(tool, version, how, row, path, start, size) -> argument list; start and size are None for all of it
READ = {"esptool": lambda tool, version, how, row, path, start, size: [tool, "--chip", how["chip"], "--port", row["port"], "--baud", str(read_baud(how, row)), word(version, "read-flash"), hex(start or 0), str(size or "ALL"), path],
        "picotool": lambda tool, version, how, row, path, start, size: [tool, "save", *(["-a"] if start is None else ["-r", hex(start), hex(start + size)]), path, "-f"],
        "avrdude": lambda tool, version, how, row, path, start, size: [tool, "-p", how["chip"], "-c", how["protocol"], "-P", row["port"], "-b", str(how["baud"]), "-U", "flash:r:%s:i" % path, *avrdude_conf(tool)],
        "st-flash": lambda tool, version, how, row, path, start, size: [tool, *st_link(how), "read", path, hex(start), hex(size)],
        "STM32_Programmer_CLI": lambda tool, version, how, row, path, start, size: cube(tool, how, "-r", hex(start), str(size), path)}
START = {"picotool": 0x10000000}        # all chips that this program knows have their flash there. For the others, the board file says it


def word(version, command):
    """esptool writes its commands with - since version 5, and with _ before."""
    return command if int((version or "5").split(".")[0]) >= 5 else command.replace("-", "_")


def fits(how, row, board):
    """Can this way of flashing work with the device as it is plugged in, or after a restart into its boot loader?"""
    touch = bool(row["port"]) and board.get("serial", {}).get("bootloader") == "touch1200"
    if how["with"] in BY_PROBE:
        return row["mode"] == "probe"
    if row["mode"] == "probe":
        return False
    if how["with"] == "uf2":
        return bool(row["mount"]) or touch
    if how["with"] == "dfu-util":
        return row["mode"] == "bootloader" or touch
    return bool(row["port"]) or how["with"] in ("picotool", "teensy_loader_cli")


def choose(call, board, row, able):
    """able: names of the programs that can do it -> (the first entry of the board's flash list that fits and is installed, its program)"""
    possible = [m for m in board["flash"] if m["with"] in able]
    wanted = call.args.get("with")
    if wanted:
        selected = [m for m in possible if m["with"] == wanted]
        if not selected:
            raise Refused("not_possible", "%s can't do that for %s. Programs that can do it: %s." % (wanted, board["name"], ", ".join(m["with"] for m in possible) or "none"), 409)
        possible = selected
    ways = [m for m in possible if fits(m, row, board)]
    have = {t["name"]: t for t in call.app.devices.tools()}
    for m in ways:
        if m["with"] == "uf2" or have[m["with"]]["path"]:
            if m["with"] in BY_PROBE or m["with"] == "teensy_loader_cli":       # these look for the board themselves
                m = {**m, "number": call.app.devices.apart(row["id"], m["with"], m["with"] in BY_NUMBER)}
            return m, have.get(m["with"])
    if not ways:
        plugged = "through a debug probe" if row["mode"] == "probe" else "with the serial port %s" % row["port"] if row["port"] else "without a serial port"
        raise Refused("not_possible", "That doesn't work with %s as it is plugged in now, %s. Programs that can do it: %s." % (board["name"], plugged, ", ".join(m["with"] for m in possible) or "none"), 409)
    raise Refused("tool_missing", "This needs one of these programs: %s." % ", ".join(m["with"] for m in ways), 409, get=have[ways[0]["with"]]["get"])


def other(call, board, row, table):
    """Do what table (ERASE or RESET) is for -> the name of the program that did it"""
    how, tool = choose(call, board, row, table)
    run(call, table[how["with"]](tool["path"], tool["version"], how, listening(call, row, how)), "%s_failed" % call.row["verb"])
    return how["with"]


def listening(call, row, how):
    """Restart the board into its boot loader, if this way of doing it needs that -> its row then"""
    boot = {"uf2": lambda r: r["mount"], "dfu-util": lambda r: r["mode"] == "bootloader", "esptool": lambda r: r["port"] and not boards.own_usb(r)}.get(how["with"]) \
        or (how.get("protocol") == "avr109" and (lambda r: r["mode"] == "bootloader" and r["port"]))
    if not boot or boot(row):
        return row
    call.say("Restarting the board into its boot loader")
    call.app.devices.enter_bootloader(row["id"])
    try:
        return call.app.devices.wait_for(row["id"], boot, 10, "show up as a drive" if how["with"] == "uf2" else "show up as a boot loader")
    except Refused as e:
        if how["with"] != "esptool":
            raise
        raise Refused("no_answer", "%s Hold its boot button while you plug it in, then try again." % e, 409)


def dump(call, board, row, path, offset, size):
    """Copy the flash of a real board to path -> the name of the program that did it"""
    ending = "." + board["image"]["format"]
    if path.suffix != ending:
        raise Refused("invalid_arguments", "For %s the file has to end in %s." % (board["name"], ending), problems=[{"field": "path", "message": "does not end in " + ending}])
    how, tool = choose(call, board, row, READ)
    first, start = START.get(how["with"], flash_at(board)[0]), offset and int(offset, 16)
    if how["with"] == "avrdude" and (offset or size):
        raise Refused("not_possible", "avrdude reads the whole flash. Leave out offset and size.")
    if offset or size or how["with"] in ("st-flash", "STM32_Programmer_CLI"):
        start = first if start is None else start
        size = size or first + board["flash_kb"] * 1024 - start
        if size <= 0:
            raise Refused("invalid_arguments", "offset is behind the %d KB of flash that Hardwire knows of on %s. If this one has more, give size too." % (board["flash_kb"], board["name"]), problems=[{"field": "offset", "message": "is behind the end of the flash"}])
    try:
        run(call, READ[how["with"]](tool["path"], tool["version"], how, listening(call, row, how), str(path), start, size), "dump_failed")
    except BaseException:
        path.unlink(missing_ok=True)                # half a copy is worse than none
        raise
    return how["with"]


def flash(call, board, row, image):
    """Write image {data, format, offset} to a real board -> the name of the program that did it"""
    how, tool = choose(call, board, row, {*FLASH, "uf2"})
    if how["with"] == "arduino-cli":
        how = {**how, "fqbn": board["build"]["arduino"]["fqbn"]}
    try:
        row = listening(call, row, how)
    except Refused as e:                            # a computer without a desktop opens no drives. Then picotool, if the board has a second way
        if e.error["code"] != "no_answer" or how["with"] != "uf2" or len(board["flash"]) == 1 or call.args.get("with"):
            raise
        try:
            row = call.app.devices.get(row["id"])
            how, tool = choose(call, board, row, FLASH)
        except Refused as no:                       # neither way works, so say how to get the drive
            get = no.error.get("get")
            raise Refused("no_answer", "%s Hold its boot button while you plug it in, open its drive if the computer doesn't, and flash again.%s" % (e, " Or install picotool, which needs no drive." if get else ""), 409, get=get)
    with tempfile.TemporaryDirectory(prefix="hardwire-") as tmp:
        folder = pathlib.Path(tmp)
        path = folder / ("firmware." + image["format"])
        path.write_bytes(image["data"])
        if how["with"] == "uf2":
            call.say("Copying to %s" % row["mount"], 50)
            shutil.copyfile(path, os.path.join(row["mount"], path.name))
        else:
            run(call, FLASH[how["with"]](tool["path"], tool["version"], how, row, {**image, "path": path}, folder), "flash_failed")
            if how["with"] == "probe-rs":           # it leaves the chip halted
                run(call, RESET["probe-rs"](tool["path"], tool["version"], how, row), "flash_failed")
    return how["with"]


# looking inside a chip

# Nobody else can connect to OpenOCD, and we talk to it over stdin. Version 0.12.0 calls these commands gdb_port and so on, newer ones gdb port
PORTS = "foreach {who where} {gdb disabled telnet disabled tcl pipe} {if {[catch {$who port $where}]} {${who}_port $where}}"


class Debugger:
    """OpenOCD on a real chip. It has to stay as long as the chip is stopped: meanwhile it uses registers of the program for itself, and only before the chip goes on
    it puts back what was in them."""

    def __init__(self, call, board, device):
        devices, argv, which = call.app.devices, [call.app.devices.tool("openocd")], []
        row, inside = devices.get(device), any("builtin" in script for script in board["debug"]["openocd"])
        if inside and ((row["vid"], row["pid"]) != ("303a", "1001") or boards.own_usb(row)):         # OpenOCD would take another board
            raise Refused("not_possible", "debug needs the USB port that is built into the chip, and this isn't it. Either the program uses a USB port of its own, as a USB keyboard does, or the cable is in the other connector of the board.", 409)
        if inside or row["mode"] == "probe":        # else its debug probe is another USB device
            version = next(t["version"] for t in devices.tools() if t["name"] == "openocd") or "0"
            number = devices.apart(device, "OpenOCD", [int(n) for n in version.split(".")[:2]] >= [0, 12])
            which = ["adapter serial " + number] if number else []
        for script in board["debug"]["openocd"]:
            argv += ["-f", script]
        for command in (*which, PORTS, "init"):
            argv += ["-c", command]
        self.log = call.app.folder / "logs" / ("%s %s.txt" % (time.strftime("%Y-%m-%d %H%M%S"), call.row["id"]))
        self.log.write_text("$ %s\n" % MAC.sub("(hidden)", " ".join(argv)), encoding="utf-8")
        self.p = programs.start(argv, env=programs.environment(), stdin=subprocess.PIPE, stdout=subprocess.PIPE, stderr=subprocess.STDOUT)
        try:
            self.ask("foreach t [target names] {catch {$t arp_poll}}")          # until then it doesn't know whether the chip runs. A core that is off can't be asked
        except BaseException:
            programs.stop(self.p)
            raise

    def ask(self, words):
        """Give OpenOCD a command -> its answer"""
        said, late = bytearray(), threading.Timer(20, self.p.kill)
        late.start()
        try:
            with contextlib.suppress(OSError):          # it has ended. What it said before that is still there
                self.p.stdin.write(b'set failed [catch {%s} said]; set said "\\n> $failed $said"\x1a' % words.encode())
                self.p.stdin.flush()
            while not said.endswith(b"\x1a") and (byte := self.p.stdout.read(1)):
                said += byte
        finally:
            late.cancel()
        text = MAC.sub("(hidden)", said.decode(errors="replace").replace("\r", "").rstrip("\x1a"))
        with open(self.log, "a", encoding="utf-8") as out:
            out.write(text + "\n")
        _, end, answer = text.rpartition("\n> ")
        if end and answer.startswith("0"):
            return answer[2:]
        lines = [x for x in text.splitlines() if x.strip() and not x.startswith("> ")] or ["OpenOCD could not do this and gave no reason: %s" % words]
        why = next((x for x in lines if x.startswith("Error")), lines[-1])[:600]
        if "LIBUSB_ERROR_ACCESS" in text:
            rules = pathlib.Path(self.p.args[0]).resolve().parents[1] / "share/openocd/contrib/60-openocd.rules"
            why = "You may not use the debug port of this board. On Linux: sudo cp %s /etc/udev/rules.d/ && sudo udevadm control --reload-rules, then plug the board in again." % shlex.quote(str(rules) if rules.exists() else rules.name)
        raise Refused("debug_failed", why, 409, last_lines=[x[:300] for x in lines[-12:]], log=str(self.log))

    def stopped(self):
        return self.ask("[target current] curstate").strip() == "halted"

    def look(self, words):
        """Give it a command that reads or writes memory. Some chips allow that only while they are stopped. A running one gets stopped for that moment."""
        if not self.stopped():
            with contextlib.suppress(Refused):
                return self.ask(words)
            self.ask("halt")
            try:
                return self.ask(words)
            finally:
                self.ask("resume")
        return self.ask(words)

    def end(self):
        """Let the chip go on."""
        with contextlib.suppress(Refused):
            if self.stopped():
                self.ask("resume")
        try:
            self.p.communicate(b"shutdown\x1a", 3)
        except (OSError, ValueError, subprocess.TimeoutExpired):
            programs.stop(self.p)


# asking a chip what it is

SIGNATURES = {"1e950f": "atmega328p", "1e9514": "atmega328p", "1e9801": "atmega2560"}
ASK_AVR = [("arduino", 115200, {"atmega328p": "atmega328p"}), ("arduino", 57600, {"atmega328p": "nano-old"}), ("wiring", 115200, {"atmega2560": "mega"})]
ESP_SAYS = {"chip": r"(?:Chip type:|Chip is)\s*(.+)", "features": r"Features:\s*(.+)", "crystal": r"Crystal (?:frequency:|is)\s*(.+)", "flash": r"Detected flash size:\s*(.+)"}
ESP_NAMES = [(r"esp32-(\w\dwd|pico)", "esp32"), (r"esp8684", "esp32-c2"), (r"esp8(266|285)", "esp8266"), (r"esp32-p4 \(revision v[0-2]\.", "esp32-p4-v1")]        # ESP32-D0WD-V3 is an ordinary ESP32
VARIANTS = {"esp32-p4-v1", "nano-old"}                     # what identify() can tell apart although the chip has the same name


def identify(call, row):
    """-> (board id or None, what the chip said). Each question restarts the board."""
    if not row["port"] or row["mode"] == "probe":
        raise Refused("not_possible", "Only a board with a serial port can be asked. If you know which one it is, say it with probe and board.", 409)
    have, tried = {t["name"]: t for t in call.app.devices.tools()}, []
    ways = {m["with"] for id in row["candidates"] or boards.all() for m in boards.get(id)["flash"]}
    if "esptool" in ways and have["esptool"]["path"]:
        port = listening(call, row, {"with": "esptool"})["port"]
        try:
            text = "\n".join(run(call, [have["esptool"]["path"], "--port", port, word(have["esptool"]["version"], "flash-id")], "no_answer"))
            details = {name: m[1].strip() for name, pattern in ESP_SAYS.items() if (m := re.search(pattern, text))}
            said = details.get("chip", "").lower()
            id = next((id for name, id in ESP_NAMES if re.match(name, said)), None) or (re.match(r"esp32(-[a-z]\d+)?", said) or [None])[0]
            return id if id in boards.all() else None, details
        except Refused as e:
            tried.append("esptool said: %s" % e.error["message"])
    elif "esptool" in ways:
        tried.append("esptool is not installed")
    if "avrdude" in ways and have["avrdude"]["path"]:
        for protocol, baud, means in ASK_AVR:
            tool = have["avrdude"]["path"]
            argv = [tool, "-p", "m2560" if protocol == "wiring" else "m328p", "-c", protocol, "-P", row["port"], "-b", str(baud), *avrdude_conf(tool)]
            try:
                lines = run(call, argv, "no_answer")
            except Refused as e:
                lines = e.error["last_lines"]       # it also answers with an error if the chip is another one than we named
            said = re.search(r"signature = (?:0x)?([0-9a-f]{2}) ?([0-9a-f]{2}) ?([0-9a-f]{2})", "\n".join(lines), re.I)
            if said:
                chip = SIGNATURES.get("".join(said.groups()).lower())
                return means.get(chip), {"chip": chip or "signature %s" % " ".join(said.groups()), "boot loader": "%s, %d baud" % (protocol, baud)}
        tried.append("avrdude got no answer")
    elif "avrdude" in ways:
        tried.append("avrdude is not installed")
    raise Refused("no_answer", "The chip did not say what it is: %s. Choose the board on the page, or tell an agent which one it is." % "; ".join(tried or ["Hardwire has no question for this kind of board"]), 409,
                  problems=[{"field": "board", "message": "is not known. Ask the user, then give it here", "accepted": row["candidates"] or "any board id"}],
                  get=next((have[name]["get"] for name in ("esptool", "avrdude") if name in ways and not have[name]["path"]), None))
