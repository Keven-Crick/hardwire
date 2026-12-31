"""Finds a crash in serial output and says where in the program it happened.

Copyright (c) 2026 Keven Crick. SPDX-License-Identifier: MIT"""
from __future__ import annotations

import bisect
import os
import pathlib
import re
import struct
import subprocess
import sys
import tempfile

from . import probe

SCRIPTS = pathlib.Path(__file__).parent / "skills" / "bare-metal"

# what a crash looks like, and what it means; the first one that is found counts
SIGNS = [(re.compile(pattern, re.M), meaning) for pattern, meaning in (
    (r"assert failed: (.+)", "a check in the program failed: %s"),
    (r"stack overflow in task (\S+)", "the task %s needs a bigger stack"),
    (r"Stack canary watchpoint triggered \(([^)]*)\)", "the task %s needs a bigger stack"),
    (r'panic\'ed \(Stack protection fault\)[\s\S]*?Detected in task "([^"]+)"', "the task %s needs a bigger stack"),         # RISC-V chips that watch the stack pointer
    (r"Stack smashing protect failure", "something was written past the end of an array on the stack"),
    (r"abort\(\) was called at PC (0x[0-9a-f]+)", "the program called abort() at %s"),
    (r"Core\s+\d+ panic'ed \(Double exception\)", "the processor stopped: Double exception. Mostly a stack was full, because of a function that calls itself or a big array"),
    (r"Core\s+\d+ panic'ed \(([^)]+)\)", "the processor stopped: %s"),           # the other core can print into the words before it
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
HEX_PC = re.compile(r"^0x[0-9a-fA-F]{1,8}$")
ADDR_LINE = re.compile(r"^(0x[0-9a-fA-F]+):\s*(.*)$")
ELF_ARCH = {40: "arm", 83: "avr", 94: "xtensa", 243: "riscv32"}
MAX_ADDRESSES = 512                                 # that addr2line looks up in one go
FETCHED = re.compile(r"(^|/)(\.[^/]+|managed_components|libraries|esp-idf[^/]*|pico-sdk[^/]*)/")       # folders in a project whose code isn't the user's own
POINTERS = {"riscv32": ("sp", "s0"), "arm": ("r13", "r7")}       # how readelf calls the stack pointer and the frame pointer
UNKNOWN = 0xFFFFFFFC, 0, 0


def explain(text, arch, elf):
    """-> {reason, where: [function at file:line, ...]} or None. Without the ELF file of the program, where has addresses. A caller that isn't certain has possibly in front."""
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
    if lost := re.search(r"\(InstrFetchProhibited\)[\s\S]*?\bA8\s*:\s*0x8([0-9a-f]{7})", text[hit.start():]):      # Xtensa went to an address without a program, such as NULL. Only A8 says from where
        addresses.insert(0, "0x%08x" % (0x40000000 + int(lost[1], 16) - 3))
    tool = elf and addresses and probe.locate(*ADDR2LINE.get(arch, []))
    where = addresses
    if tool:
        out = subprocess.run([tool, "-pfiaC", "-e", str(elf), *addresses], stdout=subprocess.PIPE, text=True, errors="replace", timeout=30).stdout
        where = [line for line in (re.sub(r"^0x[0-9a-f]+: ", "", line.strip()) for line in out.splitlines()) if not line.startswith("?? ")]
    if elf and "MEPC" in text[hit.start():]:
        where = from_stack(text[hit.start():], elf) or where
    short = lambda line: re.sub(r"(\S*[/\\])([^/\\]+:\d+)", lambda m: m[0] if os.path.exists(m[0].rsplit(":", 1)[0]) else m[2], re.sub(r" \(discriminator \d+\)", "", line))
    return {"reason": meaning % hit.groups() if hit.groups() else meaning, "where": [short(line) for line in where[:12]]}


def from_stack(text, elf):
    """RISC-V chips print their stack instead of a backtrace. A script of ours finds the calls in it, with way_back()."""
    fd, name = tempfile.mkstemp(suffix=".txt")
    try:
        with os.fdopen(fd, "w", encoding="utf-8") as f:
            f.write(text)
        out = subprocess.run([sys.executable, str(SCRIPTS / "elf.py"), "stack", str(elf), name], stdout=subprocess.PIPE, text=True, errors="replace", timeout=60)
        return [] if out.returncode else [line.strip() for line in out.stdout.splitlines()[1:]]     # the first line explains the list
    finally:
        os.unlink(name)


def _elf_arch(elf):
    try:
        with open(elf, "rb") as f:
            head = f.read(20)
    except OSError:
        return None
    if len(head) < 20 or head[:4] != b"\x7fELF":
        return None
    return ELF_ARCH.get(int.from_bytes(head[18:20], "little"))


def unwind_table(elf):
    """How each function gets back to its caller, as readelf understands the debug information. calls.js in the page follows the calls behind an event with it, and says
    what the numbers mean. Empty for chips that need none, such as an Xtensa, and if the compiler hasn't written it down."""
    arch = _elf_arch(elf)
    stack, frame = POINTERS.get(arch, (None, None))
    tool = stack and probe.locate(*(name.replace("addr2line", "readelf") for name in ADDR2LINE[arch]))
    if not tool:
        return b""
    try:
        said = subprocess.run([tool, "-wF", str(elf)], stdin=subprocess.DEVNULL, stdout=subprocess.PIPE, stderr=subprocess.DEVNULL, text=True, errors="replace", timeout=60).stdout
    except (OSError, subprocess.TimeoutExpired):
        return b""
    number = lambda text: int(text, 16) & ~1        # on an Arm the lowest bit can say that it is Thumb code
    size, below = re.compile(r"(?:(%s)|%s)\+(\d+)" % (frame, stack)), re.compile(r"c-(\d+)|[us]")
    rows, heads, edges, width, into = {}, {}, set(), None, None
    for line in said.splitlines():
        words = line.split()
        kind = words[3] if len(words) > 3 else ""
        if kind == "CIE":
            into = heads["cie=" + words[0]] = {}    # its only row says what holds where the functions begin that name it
        elif kind == "FDE":
            start, end = map(number, words[5][3:].split(".."))
            into = rows if 0 < start < end else None        # else the linker has left this function out, or nothing is in it
            if into is not None:
                rows[start] = heads.get(words[4], {}).get(0, UNKNOWN)
                edges |= {start, end}
        elif words[:2] == ["LOC", "CFA"]:
            width, columns = len(words), [words.index(name) if name in words else None for name in ("ra", frame)]
        elif words[1:2] == ["ZERO"]:
            into = None                             # the end of a section, and where in the file that is
        elif into is not None and len(words) == width and re.fullmatch("[0-9a-f]{8}", words[0]):
            how, kept = size.fullmatch(words[1]), [below.fullmatch(words[i] if i else "u") for i in columns]
            into[number(words[0])] = (int(how[2]) * 4 + bool(how[1]), *(int(k[1] or 0) for k in kept)) if how and all(kept) else UNKNOWN
    for edge in edges:
        rows.setdefault(edge, UNKNOWN)              # behind a function, unless another one begins there
    table, last = [], None
    for at, how in sorted(rows.items()):
        if at in edges or how != last:
            table += at, how[0] | 2 * (at in edges), *how[1:]
        last = how
    return struct.pack("<%dI" % len(table), *table)


def way_back(table, text, is_call):
    """-> (the calls that led to a crash of a RISC-V chip, the innermost first; how many of them are certain), from the registers and the piece of stack that it prints.
    table: from unwind_table(). is_call: whether an address is right behind a call. Where the table says nothing, as about functions in the ROM, or where the way back was
    overwritten, the next such address on the stack counts. It can be a leftover of an earlier call, so from there on nothing is certain."""
    before, *dumps = re.split(r"^(?=MEPC)", text, flags=re.M)         # several, if it crashes again and again
    dump = dumps[0] if dumps else before
    pc, ra, sp, fp = (int(m[1], 16) if (m := re.search(r"(?:^|\s)%s\s*: 0x([0-9a-f]{8})" % name, dump)) else 0 for name in ("MEPC", "RA", "SP", "S0/FP"))
    stack = {int(at, 16) + 4 * i: int(w, 16) for at, words in re.findall(r"^([0-9a-f]{8}): (0x.*)", dump, re.M) for i, w in enumerate(re.findall(r"0x([0-9a-f]{8})", words))}
    rows = list(struct.iter_unpack("<4I", table))
    starts = [row[0] for row in rows]
    row = lambda address: bisect.bisect_right(starts, address) - 1
    begin = lambda address: next((i for i in range(row(address), -1, -1) if rows[i][1] & 2), None)          # of its function
    fresh = begin(ra) != begin(pc)                  # the function has called nothing yet, so its own way back is still in the register
    calls, sure = ([pc], 1) if dumps else ([], 0)
    while len(calls) < 250:
        i = row(calls[-1]) if calls else -1
        size, back, kept = rows[i][1:] if i >= 0 else UNKNOWN
        if size < UNKNOWN[0]:
            sp = (fp if size & 1 else sp) + (size >> 2)
            to, fp, certain = stack.get(sp - back) if back else ra, stack.get(sp - kept, 0) if kept else fp, True
            if to is None and fresh:
                to = ra                             # a big array is between
            if not to and back:
                break                               # here the task begins, or the piece of stack ends
        else:
            to, certain = ra, fresh
        if not is_call(to):
            sp, to = next(((at + 4, w) for at, w in sorted(stack.items()) if at >= sp and is_call(w)), (sp, 0))
            certain = False
            if not to:
                break
        sure += certain and sure == len(calls)
        calls.append(to - 1)
        ra = 0                                      # only the innermost one can still have its way back there
    return list(dict.fromkeys(calls)), len(set(calls[:sure]))           # a recursion says the same all the way


def _safe_file(raw_path, root):
    """Return (display_path, is it the user's own?). Never leak absolute or host paths."""
    cleaned = raw_path.strip()
    if not cleaned or cleaned in ("?", "??"):
        return "", False
    posix = cleaned.replace("\\", "/")
    if root is not None:
        try:
            cand = pathlib.Path(cleaned)
            if not cand.is_absolute():
                cand = root / cand
            resolved = cand.resolve(strict=False)
            if resolved.is_relative_to(root):
                rel = resolved.relative_to(root).as_posix()
                if rel and rel != "." and not rel.startswith(".."):
                    return rel, not FETCHED.search(rel)
        except (OSError, ValueError):
            pass
    base = posix.rsplit("/", 1)[-1]
    if not base or base in (".", "..") or ":" in base:
        return "", False
    return base, False


def _parse_frame(text, root):
    """-> (function at file:line, is it the user's own?), the function alone if its line isn't known, or None"""
    cleaned = re.sub(r" \(discriminator \d+\)", "", text.strip())
    if cleaned.startswith("(inlined by)"):
        cleaned = cleaned[len("(inlined by)"):].strip()
    func, sep, loc = cleaned.rpartition(" at ")
    func = func.strip()
    if not sep or not func or func == "??":
        return None
    raw_path, colon, line = loc.rpartition(":")
    if not colon or not line.isdigit() or int(line) <= 0:
        return func, False
    display, own = _safe_file(raw_path, root)
    return ("%s at %s:%s" % (func, display, line), own) if display else (func, False)


def _frames(addresses, elf, root):
    """-> {number: [(function at file:line, is it the user's own?), ...]}. Where the compiler has put functions into each other, one address is in several, the innermost first."""
    tool = addresses and probe.locate(*ADDR2LINE.get(_elf_arch(elf), []))
    if not tool:
        return {}
    try:
        ran = subprocess.run([tool, "-pfiaC", "-e", str(elf), *map(hex, addresses)], stdin=subprocess.DEVNULL, stdout=subprocess.PIPE, stderr=subprocess.DEVNULL, text=True, errors="replace", timeout=10)
    except (OSError, subprocess.TimeoutExpired):
        return {}
    found, frames = {}, []
    for line in ran.stdout.splitlines() if not ran.returncode else ():
        if m := ADDR_LINE.match(line.strip()):
            frames, line = found.setdefault(int(m[1], 16), []), m[2]
        if frame := _parse_frame(line, root):
            frames.append(frame)
    return found


def resolve_paths(paths, elf, root=None):
    """Where in the source each event of a capture comes from. paths: [[where the program was, the calls that led there, the innermost first], ...], as hex addresses.
    -> for each one what is certain of {where, caller, calls}. where: the line that touched the hardware. caller: the line of the user's own code that led there, if it is
    another one, or None if none of the calls is the user's. calls: all of them. The cause of an error is none of these, and nobody here guesses it."""
    wanted, numbers = {}, []
    for path in paths:
        path = [int(a, 16) for a in path if isinstance(a, str) and HEX_PC.fullmatch(a)]
        if len(wanted.keys() | path) > MAX_ADDRESSES:
            path = []
        wanted.update(dict.fromkeys(path))
        numbers.append(path)
    frames, found = _frames(list(wanted), elf, pathlib.Path(root).resolve() if root else None), []
    for path in numbers:
        one = {}
        if frames and path:
            at, calls = frames.get(path[0]) or [], [f for a in path[1:] for f in frames.get(a) or [("0x%08x" % a, False)]]
            own = next((text for text, own in at + calls if own), None)
            if at:
                one["where"] = at[0][0]
            if own and own != one.get("where") or not own and root and calls:
                one["caller"] = own
            one["calls"] = [text for text, _ in at[1:] + calls]
        found.append(one)
    return found


def annotate_logic(result, elf, root=None):
    """Say of each event and signal of a capture where in the source it comes from, if there is an ELF file. An answer with all calls of each one would be long, so they are
    only in first_error, and once for each way that no line of the user's own is on."""
    first, shown = result.get("first_error"), set()
    found = [e for e in (first, *result.get("events", ()), *result.get("signals", {}).values()) if e and "pc" in e]
    paths = [(e["pc"], *e.get("calls", ())) for e in found]
    for e in found:                                 # not above: first_error can be the same dict as one of the events
        e.pop("calls", None)
    for e, path, more in zip(found, paths, resolve_paths(paths, elf, root) if elf else ()):
        calls = more.pop("calls", None)
        e.update(more)
        if calls and (e is first or more.get("caller", "") is None and path not in shown):
            e["calls"] = calls
            shown.add(path)
    return result
