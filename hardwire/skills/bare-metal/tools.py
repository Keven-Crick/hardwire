"""Where the compilers and their helpers are on this computer: on the PATH, or in the folders of Arduino, PlatformIO and ESP-IDF.

    tools.py CHIP       for example: tools.py esp32-s3

Copyright (c) 2026 Keven Crick. SPDX-License-Identifier: MIT"""
import glob
import os
import pathlib
import re
import signal
import subprocess
import sys

sys.path.insert(0, str(pathlib.Path(__file__).resolve().parents[3]))
from hardwire.probe import ARDUINO, locate

sys.stdout.reconfigure(line_buffering=True)         # so that an error comes out after the lines before it
if hasattr(signal, "SIGPIPE"):
    signal.signal(signal.SIGPIPE, signal.SIG_DFL)   # so that "| head" ends a script quietly

# the first pattern that fits the chip counts
PREFIXES = [(r"at(mega|tiny)|avr|uno|nano", ["avr-"]), (r"esp32-?s3", ["xtensa-esp32s3-elf-"]), (r"esp32-?s2", ["xtensa-esp32s2-elf-"]), (r"esp32$", ["xtensa-esp32-elf-"]),
            (r"esp32", ["riscv32-esp-elf-"]), (r"ch32v|riscv|gd32vf", ["riscv-none-elf-", "riscv-none-embed-", "riscv32-unknown-elf-", "riscv64-unknown-elf-", "riscv32-esp-elf-"]),
            (r"", ["arm-none-eabi-"])]
NAMES = ("gcc", "objdump", "objcopy", "nm", "size", "addr2line", "c++filt", "gdb")


def usage(doc, wrong=None):
    """Show how a script is called. wrong says why it could not do what it was asked."""
    print(doc.split("\n\nCopyright")[0])
    sys.exit(wrong and "\n" + wrong)


def tool(chip, name):
    """-> path or None"""
    return locate(*(p + name for p in next(found for pattern, found in PREFIXES if re.match(pattern, chip.lower()))))


def need(chip, name):
    return tool(chip, name) or sys.exit("There is no %s for the %s on this computer. It comes with the Arduino core, PlatformIO platform or SDK of the chip." % (name, chip))


def compiler(chip, flags):
    """-> (path of gcc, whether it has the libraries for this chip). There can be several for Arm, and the one that comes with the cores for
    the Raspberry Pi chips has no libraries for a Cortex-M4."""
    first = need(chip, "gcc")
    name, arduino = pathlib.Path(first).name, os.environ.get("ARDUINO_DIRECTORIES_DATA") or ARDUINO
    more = (p for place in (arduino + "/packages/*/tools/*/*/bin/", "~/.platformio/packages/*/bin/") for p in sorted(glob.glob(os.path.expanduser(place) + name), reverse=True))
    for path in (first, *more):
        library = subprocess.run([path, *flags, "-print-libgcc-file-name"], stdout=subprocess.PIPE, stderr=subprocess.DEVNULL, text=True).stdout.strip()
        if os.path.isabs(library) and os.path.exists(library):
            return path, True
    return first, False


def file_path(text):
    path = pathlib.Path(text)
    return path if path.is_file() else sys.exit("There is no file %s." % text)


def elf_path(text):
    """An ELF file, or the id of an artifact that Hardwire's build returned."""
    if not re.fullmatch(r"[0-9a-f]{12}", text):
        return file_path(text)
    kept = pathlib.Path(os.environ.get("HARDWIRE_HOME") or "~/.hardwire").expanduser() / "artifacts" / (text + ".elf")
    return kept if kept.is_file() else sys.exit("There is no ELF file for the artifact %s. Build it again." % text)


if __name__ == "__main__":
    if len(sys.argv) != 2:
        usage(__doc__)
    for name in NAMES:
        print("%-10s %s" % (name, tool(sys.argv[1], name) or "not found"))
