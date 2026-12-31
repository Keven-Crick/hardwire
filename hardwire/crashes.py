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
    (r"Stack canary watchpoint triggered \(([^)]*)\)", "the task %s needs a bigger stack"),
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
MAX_RESOLVE_PCS = 64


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
    if lost := re.search(r"\(InstrFetchProhibited\)[\s\S]*?\bA8\s*:\s*0x8([0-9a-f]{7})", text[hit.start():]):      # Xtensa went to an address without a program, such as NULL. Only A8 says from where
        addresses.insert(0, "0x%08x" % (0x40000000 + int(lost[1], 16) - 3))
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


def _elf_arch(elf):
    try:
        head = elf.read_bytes()[:20]
    except OSError:
        return None
    if len(head) < 20 or head[:4] != b"\x7fELF":
        return None
    return ELF_ARCH.get(int.from_bytes(head[18:20], "little"))


def _safe_file(raw_path, root):
    """Return (display_path, inside_project). Never leak absolute or host paths."""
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
                    return rel, True
        except (OSError, ValueError):
            pass
    base = posix.rsplit("/", 1)[-1]
    if not base or base in (".", "..") or ":" in base:
        return "", False
    return base, False


def _parse_frame(text, root):
    cleaned = re.sub(r" \(discriminator \d+\)", "", text.strip())
    if cleaned.startswith("(inlined by)"):
        cleaned = cleaned[len("(inlined by)"):].strip()
    func, sep, loc = cleaned.rpartition(" at ")
    func = func.strip()
    if not sep or not func or func == "??":
        return None
    raw_path, colon, line = loc.rpartition(":")
    if not colon or not line.isdigit() or int(line) <= 0:
        return None
    display, inside = _safe_file(raw_path, root)
    if not display:
        return None
    return "%s at %s:%s" % (func, display, line), inside


def resolve_pcs(pcs, arch, elf, root=None, limit=MAX_RESOLVE_PCS):
    """Resolve up to limit unique hex PCs against elf in one batched addr2line call -> {pc: 'func at file:line'}."""
    if not elf:
        return {}
    elf_path = pathlib.Path(elf)
    if not elf_path.is_file():
        return {}
    unique, by_val = [], {}
    for raw in pcs:
        if not isinstance(raw, str) or not HEX_PC.fullmatch(raw):
            continue
        val = int(raw, 16)
        if val not in by_val:
            if len(unique) >= limit:
                continue
            by_val[val] = [raw]
            unique.append(raw)
        elif raw not in by_val[val]:
            by_val[val].append(raw)
    if not unique:
        return {}
    arch = arch or _elf_arch(elf_path)
    tool = probe.locate(*ADDR2LINE.get(arch, []))
    if not tool:
        return {}
    try:
        ran = subprocess.run([tool, "-pfiaC", "-e", str(elf_path), *unique], stdin=subprocess.DEVNULL, stdout=subprocess.PIPE, stderr=subprocess.DEVNULL, text=True, errors="replace", timeout=5)
    except (OSError, subprocess.TimeoutExpired):
        return {}
    if ran.returncode:
        return {}
    root_path = pathlib.Path(root).resolve() if root else None
    groups, current = [], None
    for line in ran.stdout.splitlines():
        if m := ADDR_LINE.match(line.strip()):
            current = (int(m[1], 16), [m[2]])
            groups.append(current)
        elif current is not None and line.lstrip().startswith("(inlined by)"):
            current[1].append(line.strip())
    resolved = {}
    for addr_int, frames in groups:
        parsed = [p for f in frames if (p := _parse_frame(f, root_path))]
        if not parsed:
            continue
        chosen = parsed[0][0] if parsed[0][1] else next((w for w, inside in parsed if inside), parsed[0][0])
        for key in by_val.get(addr_int, ()):
            resolved[key] = chosen
    return resolved


def annotate_logic(result, arch, elf, root=None):
    """Attach concise source locations to Logic Analyzer events and signals when an ELF is available."""
    if not isinstance(result, dict) or not elf:
        return result
    pcs = []
    first_err = result.get("first_error")
    if isinstance(first_err, dict) and isinstance(first_err.get("pc"), str):
        pcs.append(first_err["pc"])
    events = result.get("events") if isinstance(result.get("events"), list) else []
    for ev in events:
        if isinstance(ev, dict) and isinstance(ev.get("pc"), str) and (ev.get("ack") == "NACK" or ev.get("type") == "FRAMING_ERROR"):
            pcs.append(ev["pc"])
    for ev in events:
        if isinstance(ev, dict) and isinstance(ev.get("pc"), str):
            pcs.append(ev["pc"])
    signals = result.get("signals") if isinstance(result.get("signals"), dict) else {}
    for sig in signals.values():
        if isinstance(sig, dict) and isinstance(sig.get("pc"), str):
            pcs.append(sig["pc"])
    resolved = resolve_pcs(pcs, arch, elf, root)
    if not resolved:
        return result
    if isinstance(first_err, dict) and first_err.get("pc") in resolved:
        first_err["where"] = resolved[first_err["pc"]]
    for ev in events:
        if isinstance(ev, dict) and ev.get("pc") in resolved:
            ev["where"] = resolved[ev["pc"]]
    for sig in signals.values():
        if isinstance(sig, dict) and sig.get("pc") in resolved:
            sig["where"] = resolved[sig["pc"]]
    return result
