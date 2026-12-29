"""Finds a crash in serial output and says where in the program it happened.

Copyright (c) 2026 Keven Crick. SPDX-License-Identifier: MIT"""
from __future__ import annotations

import os
import pathlib
import re
import subprocess
import sys
import tempfile

from . import probe

SCRIPTS = pathlib.Path(__file__).parent / "skills" / "bare-metal"

# what a crash looks like, and what it means; the first one that is found counts
SIGNS = [(re.compile(pattern, re.M), meaning) for pattern, meaning in (
    (r"assert failed: (.+)", "a check in the program failed: %s"),
    (r"stack overflow in task (\S+)", "the task %s needs a bigger stack"),
    (r"Stack smashing protect failure", "something was written past the end of an array on the stack"),
    (r"abort\(\) was called at PC (0x[0-9a-f]+)", "the program called abort() at %s"),
    (r"Guru Meditation Error: Core\s+\d+ panic'ed \(([^)]+)\)", "the processor stopped: %s"),
    (r"Task watchdog got triggered", "a task ran for seconds without letting the others run"),
    (r"Brownout detector was triggered", "the supply voltage dropped too low; try another cable or USB port"),
    (r"\*{3,} HARD FAULT \*{3,}\nReason: (.+)", "the processor stopped: %s"),        # from hardfault.c, see skills/bare-metal/project.py
    (r"\*{3,} (.*FAULT) \*{3,}", "the processor stopped: %s"),
    (r"Traceback \(most recent call last\):\n(?:[ \t].*\n)*(\S.*)", "the Python program stopped: %s"),
    (r"^Panic (\S+:\d+ .*Assertion '.*' failed)", "a check in the program failed: %s"),              # from here on ESP8266
    (r"^Unhandled C\+\+ exception: (.+)", "the program didn't catch a C++ exception: %s"),
    (r"^Abort called", "the program called abort()"),
    (r"^Soft WDT reset", "a watchdog restarted the chip: the program ran for seconds without delay() or yield()"),
    (r"^Exception \(28\):", "the processor stopped: the program read from an address where there is nothing"),
    (r"^Exception \(29\):", "the processor stopped: the program wrote to an address where there is nothing"),
    (r"^Exception \((\d+)\):", "the processor stopped with exception %s"),
    (r"^rst:0x\w+ \((TG\dWDT\w*)\)", "a watchdog restarted the chip (%s): the program hung, or it overwrote its own memory"),
)]
PLACES = re.compile(r"^Backtrace:(.+)$|^MEPC\s*:\s*(0x[0-9a-f]{8})(?:\s+RA\s*:\s*(0x[0-9a-f]{8}))?|\(r15/pc\):\s*(0x[0-9a-f]{8})|r14/lr:?\s*(0x[0-9a-f]{8})|abort\(\) was called at PC (0x[0-9a-f]+)|^epc1=(0x[0-9a-f]{8})", re.M)
RETURNS = (3, 5)                                    # groups of PLACES that say where a function returns to: just behind the call
ADDR2LINE = {"xtensa": ["xtensa-esp-elf-addr2line", "xtensa-esp32-elf-addr2line", "xtensa-esp32s3-elf-addr2line", "xtensa-lx106-elf-addr2line"], "riscv32": ["riscv32-esp-elf-addr2line", "riscv-none-elf-addr2line"],
             "arm": ["arm-none-eabi-addr2line"], "avr": ["avr-addr2line"]}


def explain(text, arch, elf):
    """-> {reason, where: [function at file:line, ...]} or None. Without the ELF file of the program, where has addresses."""
    text = text.replace("\r", "")
    hit, meaning = next(((m, meaning) for sign, meaning in SIGNS if (m := sign.search(text))), (None, None))
    if hit is None:
        return None
    addresses, pc = [], re.search(r"^PC\s*:\s*(0x[0-9a-f]{8})", text[hit.start():], re.M)
    exact = {int(pc[1], 16) - 3: pc[1]} if pc else {}           # ESP-IDF takes 3 from every address of a backtrace, even from the first
    for m in PLACES.finditer(text, max(0, hit.start() - 200)):
        for i, group in enumerate(m.groups(), 1):
            for a in re.findall(r"(0x[0-9a-f]{8})(?::0x[0-9a-f]{8})?", group or ""):
                a = "0x%08x" % ((int(a, 16) & ~1) - 2) if i in RETURNS and int(a, 16) > 2 else exact.get(int(a, 16), a)
                if a not in addresses:
                    addresses.append(a)
    tool = elf and addresses and probe.locate(*ADDR2LINE.get(arch, []))
    where = addresses
    if tool:
        out = subprocess.run([tool, "-pfiaC", "-e", str(elf), *addresses], stdout=subprocess.PIPE, text=True, errors="replace", timeout=30).stdout
        where = [re.sub(r"^0x[0-9a-f]+: ", "", line.strip()) for line in out.splitlines()]
        where = [re.sub(r"(\S*[/\\])([^/\\]+:\d+)", lambda m: m[0] if os.path.exists(m[0].rsplit(":", 1)[0]) else m[2], line) for line in where if not line.startswith("?? ")]
    if elf and "Stack memory:" in text:
        where = from_stack(text[hit.start():], elf) or where
    return {"reason": meaning % hit.groups() if hit.groups() else meaning, "where": [re.sub(r" \(discriminator \d+\)", "", line) for line in where[:12]]}


def from_stack(text, elf):
    """RISC-V chips print their stack instead of a backtrace. A script of ours finds the calls in it."""
    fd, name = tempfile.mkstemp(suffix=".txt")
    try:
        with os.fdopen(fd, "w", encoding="utf-8") as f:
            f.write(text)
        out = subprocess.run([sys.executable, str(SCRIPTS / "elf.py"), "stack", str(elf), name], stdout=subprocess.PIPE, text=True, errors="replace", timeout=60)
        return [] if out.returncode else [line.strip() for line in out.stdout.splitlines()[1:]]     # the first line explains the list
    finally:
        os.unlink(name)
