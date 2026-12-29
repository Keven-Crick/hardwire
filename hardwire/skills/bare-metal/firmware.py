"""Reads a program of which there are only the bytes. It becomes an ELF file, which REA, Ghidra and elf.py can open.

    firmware.py elf CHIP DUMP OUT.elf [PART]   DUMP is a flash dump, an image, or an ELF file. PART is the name of a partition or an address
                                               in the dump; without it, the program that starts. For a Cortex-M, PART is the address
                                               where DUMP was read, if that is not the start of the flash. A .uf2 file knows it itself
    firmware.py names OUT.elf KNOWN.elf        look for the functions of KNOWN.elf in OUT.elf and give them their names. KNOWN.elf is any
                                               program that you have built with the same version of the SDK, or an older
                                               version of the unknown one
    firmware.py regs CHIP FILE.elf [WORD]      which registers the program uses. WORD shows the single ones: a block such as GPIO, an
                                               address, a part of the name of a function, or unknown for those that our register file
                                               doesn't have

OUT.elf also has the names of all registers. For an ESP32 it gets the functions of the boot ROM: their names, if the SDK is on this
computer, and their code too, if the file of the chip maker is in this folder, such as esp32c6_rev0_rom.elf. It comes from
https://github.com/espressif/esp-rom-elfs/releases
For a Cortex-M it has the functions and variables that the start code copies to RAM at their address in RAM.

Copyright (c) 2026 Keven Crick. SPDX-License-Identifier: MIT"""
import bisect
import collections
import glob
import itertools
import os
import pathlib
import re
import struct
import sys
import zlib

from elf import ALLOC, FUNCTION, NOBITS, VARIABLE, WRITE, Elf
from tools import ARDUINO, elf_path, file_path, usage

from hardwire import skills
from hardwire.contract import Refused

ARM, XTENSA, RISCV, RUN, ALL = 40, 94, 243, 4, 0xFFFFFFFF
ISA = "rv32i2p1_m2p0_%sc2p0_zicsr2p0_zifencei2p0_zmmul1p0%s"
IMC, IMAC = ISA % ("", ""), ISA % ("a2p1_", "_zaamo1p0_zalrsc1p0")
ESP = {0: ("esp32", None), 2: ("esp32s2", None), 5: ("esp32c3", IMC), 9: ("esp32s3", None), 12: ("esp32c2", IMC), 13: ("esp32c6", IMAC), 16: ("esp32h2", IMAC), 20: ("esp32c61", IMAC),
       23: ("esp32c5", IMAC)}                       # the number in an image: (chip, what its RISC-V processor can do)
FLASH = {"stm32wb0": 0x10040000, "stm32": 0x08000000, "rp2": 0x10000000, "nrf": 0}
CORE = {0xE0001000: "DWT", 0xE000E010: "SysTick", 0xE000E100: "NVIC", 0xE000ED00: "SCB"}      # registers that every Cortex-M has
# Where the SDK of an ESP32 can be: (its linker scripts, its headers)
SDK = [(ARDUINO + "/packages/esp32/tools/{0}-libs/*/ld", "../include/soc/{0}"), ("~/.platformio/packages/framework-arduinoespressif32-libs/{0}/ld", "../include/soc/{0}"),
       *((place + "/components/esp_rom/{0}/ld", "../../../soc/{0}") for place in ("$IDF_PATH", "~/esp/*", "~/.espressif/*/esp-idf", "~/.platformio/packages/framework-espidf"))]
ROM_CODE = (".", "$ESP_ROM_ELF_DIR", "~/.espressif/tools/esp-rom-elfs/*", "~/.platformio/packages/tool-esp-rom-elfs")
plain = lambda name: re.sub(r"[^a-z0-9]", "", name.lower())
signed = lambda number, bits: number - (1 << bits) if number >> bits - 1 & 1 else number
is_memory = lambda a: 0x08000000 <= a < 0x60000000  # flash and RAM of all these chips. Only such numbers may differ between two builds
find_files = lambda place, name: sorted(glob.glob(os.path.expandvars(os.path.expanduser(place)) + name, recursive=True))


# The processors. Each function reads one instruction. value is what the registers hold, as far as that is known, and pool are places that hold
# numbers and no code. -> (length, which bits stay the same when the program is linked to other addresses, the address it refers to,
# [(address it reads or writes, "r" or "w")], [where it can jump to], "call", "end" if the next instruction isn't reached from here, or "")

def riscv(d, at, here, word, value, pool):
    w, size, mask, target, uses, jumps, flow = d[at] | d[at + 1] << 8, 2, 0xFFFF, None, (), (), ""

    def put(r, number=None, half=False):            # half: only the upper part of an address is there yet
        if r not in (0, 3):
            value.pop(r, None)
            if number is not None:
                value[r] = number & ALL, half
    if w & 3 == 3:
        w |= d[at + 2] << 16 | d[at + 3] << 24
        size, mask, op, rd, rs = 4, ALL, w & 0x7F, w >> 7 & 31, w >> 15 & 31
        if op in (0x37, 0x17):                      # lui, auipc
            mask = 0xFFF
            put(rd, (w & 0xFFFFF000) + (here if op == 0x17 else 0), True)
        elif op == 0x6F:                            # jal, j
            mask, target, flow = 0xFFF, here + signed((w >> 31) << 20 | (w >> 21 & 0x3FF) << 1 | (w >> 20 & 1) << 11 | (w >> 12 & 0xFF) << 12, 21), "call" if rd else "end"
            jumps = () if rd else (target,)
        elif op == 0x63:                            # branches
            jumps = here + signed((w >> 31) << 12 | (w >> 7 & 1) << 11 | (w >> 25 & 63) << 5 | (w >> 8 & 15) << 1, 13),
        elif op in (0x03, 0x07, 0x23, 0x27, 0x67) or op == 0x13 and not w >> 12 & 7:         # loads, stores, jalr, addi
            store, (there, half) = op in (0x23, 0x27), value.get(rs, (None, False))
            if there is not None:
                there = there + signed(w >> 25 << 5 | rd if store else w >> 20, 12) & ALL
                if half:
                    mask, target = 0x01FFF07F if store else 0xFFFFF, there
            if op == 0x67:
                flow = "call" if rd else "end"
            elif op == 0x13:
                put(rd, there)
            else:
                uses = ((there, "w" if store else "r"),) if there is not None else ()
                if op == 0x03:
                    put(rd)
        elif w in (0x30200073, 0x10200073):         # mret, sret
            flow = "end"
        else:
            put(rd)
    else:                                           # the short ones. kind has the lowest two bits and the highest three
        kind, low, high, r, other = (w & 3) << 3 | w >> 13, (w >> 2 & 7) + 8, (w >> 7 & 7) + 8, w >> 7 & 31, w >> 2 & 31
        six, has = signed(w >> 7 & 32 | other, 6), lambda r: value.get(r, (None, False))
        if kind in (0o02, 0o06):                    # c.lw, c.sw
            if high in value:
                uses = (value[high][0] + ((w >> 10 & 7) << 3 | (w >> 6 & 1) << 2 | (w >> 5 & 1) << 6) & ALL, "rw"[kind == 0o06]),
            if kind == 0o02:
                put(low)
        elif kind == 0o00:
            put(low)
        elif kind == 0o10:                          # c.addi
            number, half = has(r)
            put(r, None if number is None else number + six)
            if half:
                mask, target = 0xEF83, number + six & ALL
        elif kind in (0o11, 0o15):                  # c.jal, c.j
            mask, target = 0xE003, here + signed((w >> 12 & 1) << 11 | (w >> 11 & 1) << 4 | (w >> 9 & 3) << 8 | (w >> 8 & 1) << 10 | (w >> 7 & 1) << 6 | (w >> 6 & 1) << 7 | (w >> 3 & 7) << 1 | (w >> 2 & 1) << 5, 12)
            flow, jumps = ("call", ()) if kind == 0o11 else ("end", (target,))
        elif kind == 0o12:                          # c.li
            put(r, six)
        elif kind == 0o13 and r != 2:               # c.lui
            mask = 0xEF83
            put(r, six << 12, True)
        elif kind == 0o14:
            put(high)
        elif kind in (0o16, 0o17):                  # c.beqz, c.bnez
            jumps = here + signed((w >> 12 & 1) << 8 | (w >> 10 & 3) << 3 | (w >> 5 & 3) << 6 | (w >> 3 & 3) << 1 | (w >> 2 & 1) << 5, 9),
        elif kind == 0o24 and not other:            # c.jr, c.jalr, c.ebreak
            flow = "" if not r else "call" if w >> 12 & 1 else "end"
        elif kind == 0o24 and not w >> 12 & 1:      # c.mv
            put(r, *has(other))
        elif kind in (0o20, 0o22, 0o24):
            put(r)
    return size, mask, target, uses, jumps, flow


def xtensa(d, at, here, word, value, pool):
    op = d[at] & 15
    size = 3 if op < 8 else 2 if op < 14 else 4
    w, mask, target, uses, jumps, flow = int.from_bytes(d[at:at + size], "little"), (1 << 8 * size) - 1, None, (), (), ""
    t, s, r, number, branch = w >> 4 & 15, w >> 8 & 15, w >> 12 & 15, w >> 16, here + 4 + signed(w >> 16 & 255, 8)

    def put(r, number=None):
        value.pop(r, None)
        if number is not None:
            value[r] = number & ALL
    if op == 1:                                     # l32r: a constant from the table in front of the function
        mask, target = 0xFF, word((here + 3 & ~3) + ((w >> 8) - 0x10000 << 2))
        put(t, target)
    elif op == 5:                                   # call0 to call12
        mask, target, flow = 0x3F, (here & ~3) + (signed(w >> 6, 18) << 2) + 4, "call"
    elif op == 6 and not t & 3:                     # j
        mask, target, flow = 0x3F, here + 4 + signed(w >> 6, 18), "end"
        jumps = target,
    elif op == 6 and t & 3 == 1:                    # beqz and the like
        jumps = here + 4 + signed(w >> 12, 12),
    elif op == 6 and t != 3 and not (t == 7 and r > 1) or op == 7:       # other branches. t = 3 is entry, t = 7 also has the loops
        jumps = branch,
    elif op == 2 and r in (0, 1, 2, 4, 5, 6, 9, 11, 14, 15):             # loads and stores
        if s in value:
            uses = (value[s] + (number << {0: 0, 4: 0, 1: 1, 5: 1, 9: 1}.get(r, 2)) & ALL, "w" if r in (4, 5, 6, 14, 15) else "r"),
        if r not in (4, 5, 6, 15):
            put(t)
    elif op == 2 and r in (12, 13):                 # addi, addmi
        put(t, value[s] + (signed(number, 8) << (8 if r == 13 else 0)) if s in value else None)
    elif op in (8, 9):                              # l32i.n, s32i.n
        if s in value:
            uses = (value[s] + 4 * r & ALL, "rw"[op == 9]),
        if op == 8:
            put(t)
    elif op == 11:                                  # addi.n
        put(r, value[s] + (t or -1) if s in value else None)
    elif op == 12 and t & 8:                        # beqz.n, bnez.n
        jumps = here + 4 + ((t & 3) << 4 | r),
    elif w in (0xF00D, 0xF01D, 0x80, 0x90) or w & 0xFFF0FF == 0xA0:      # ret.n, retw.n, ret, retw, jx
        flow = "end"
    elif op == 13 and not r:                        # mov.n
        put(t, value.get(s))
    elif w >> 12 == 0x200 | r and op == 0 and s == t:                    # mov
        put(r, value.get(s))
    elif op == 2 and r == 10 or op == 0 and (number in (0x00, 0x03, 0x40, 0x61, 0x63)):          # movi; rsr and others that write into t
        flow = "call" if number == 0 and op == 0 and not r and t >> 2 == 3 else ""
        put(t)
    elif op == 12:
        put(s)
    elif op in (0, 10):
        put(r)
    if flow == "call":                              # the function that is called gets the registers from here on
        for q in [q for q in value if q >= 4 * (t & 3)]:
            put(q)
    return size, mask, target, uses, jumps, flow


def thumb(d, at, here, word, value, pool):
    if here in pool:
        return 4, 0, None, (), (), "data"
    w, size, mask, target, uses, jumps, flow = d[at] | d[at + 1] << 8, 2, 0xFFFF, None, (), (), ""
    pc, r, s = here + 4 & ~3, w & 7, w >> 3 & 7

    def put(r, number=None):
        value.pop(r, None)
        if number is not None:
            value[r] = number & ALL

    def constant(where):                            # ldr with a number from the table behind the code
        pool.add(where)
        return word(where)
    if w >> 11 > 28:
        w2 = d[at + 2] | d[at + 3] << 8
        size, mask, n, t = 4, ALL, w & 15, w2 >> 12
        q, wide, sign = w2 >> 8 & 15, (w >> 10 & 1) << 11 | (w2 >> 12 & 7) << 8 | w2 & 255, w >> 10 & 1
        if w >> 11 == 30 and w2 & 0x9000 == 0x9000:                      # bl, b.w
            target = here + 4 + signed(sign << 24 | (~(w2 >> 13 ^ sign) & 1) << 23 | (~(w2 >> 11 ^ sign) & 1) << 22 | (w & 0x3FF) << 12 | (w2 & 0x7FF) << 1, 25) & ALL
            mask, flow = 0xD000F800, "call" if w2 & 0x4000 else "end"
            jumps = () if w2 & 0x4000 else (target,)
        elif w >> 11 == 30 and w2 & 0xD000 == 0x8000 and w >> 6 & 15 < 14:                   # b.w with a condition
            jumps = here + 4 + signed(sign << 20 | (w2 >> 11 & 1) << 19 | (w2 >> 13 & 1) << 18 | (w & 63) << 12 | (w2 & 0x7FF) << 1, 21),
        elif w & 0xFBF0 in (0xF240, 0xF2C0):        # movw, movt
            number = n << 12 | wide
            put(q, value.get(q, 0) & 0xFFFF | number << 16 if w & 0x80 else number)
            mask, target = 0x8F00FBF0, value[q] if w & 0x80 else None
        elif w & 0xFFF0 == 0xE8D0 and w2 & 0xFFE0 == 0xF000:             # tbb, tbh: a jump with a table of distances behind it
            step, i, first = 1 + (w2 >> 4 & 1), 0, 1 << 20
            while n == 15 and i * step < first and at + 6 + i * step < len(d):
                far = 2 * int.from_bytes(d[at + 4 + i * step:at + 4 + (i + 1) * step], "little")
                jumps, first, i = (*jumps, here + 4 + far), min(first, far), i + 1
            size, mask, flow = 4 + (i * step + 1 & ~1), 0xFFFFFFFF, "end"
        elif w & 0xFE00 == 0xF800:                  # loads and stores with a number
            if n == 15:
                target = constant(pc + (w2 & 0xFFF if w & 0x80 else -(w2 & 0xFFF)))
                put(t, target)
            else:
                if n in value and (w & 0x80 or w2 & 0xF00 == 0xC00):
                    uses = (value[n] + (w2 & 0xFFF if w & 0x80 else -(w2 & 255)) & ALL, "rw"[not w & 0x10]),
                if w & 0x10:
                    put(t)
                    flow = "end" if t == 15 else ""
        elif w & 0xFF40 == 0xE940:                  # ldrd, strd
            if n in value:
                there, way = value[n] + (w2 & 255) * (4 if w & 0x80 else -4), "rw"[not w & 0x10]
                uses = (there & ALL, way), (there + 4 & ALL, way)
            if w & 0x10:
                put(t)
                put(q)
        elif w & 0xFBE0 in (0xF040, 0xF100) and (n == 15 or w & 0x100 and n in value):       # mov.w, add.w with a number
            number = (wide & 0x7F | 0x80) << 32 - (wide >> 7) if wide >> 10 else (wide & 255) * (1, 0x10001, 0x1000100, 0x1010101)[wide >> 8]
            put(q, number if n == 15 else value[n] + number)
        elif w & 0xFBF0 in (0xF200, 0xF2A0) and n in value:              # addw, subw
            put(q, value[n] + (-wide if w & 0xA0 else wide))
        elif w & 0xFE50 == 0xE810:                  # ldm: with pc it returns
            flow = "end" if w2 >> 15 else ""
            for q in (q for q in range(15) if w2 >> q & 1):
                put(q)
        elif w >> 9 & 0x7F not in (0x74, 0x7C):
            put(q)
    elif w >> 11 == 9:                              # ldr with a constant
        target = constant(pc + 4 * (w & 255))
        put(w >> 8 & 7, target)
    elif w >> 11 == 20:                             # adr
        put(w >> 8 & 7, pc + 4 * (w & 255))
    elif w >> 13 == 3 or w >> 12 == 8:              # ldr, str, ldrb, strb, ldrh, strh with a number
        if s in value:
            uses = (value[s] + ((w >> 6 & 31) << (1 if w >> 12 == 8 else 0 if w >> 12 & 1 else 2)) & ALL, "rw"[not w >> 11 & 1]),
        if w >> 11 & 1:
            put(r)
    elif w >> 12 == 13 and w >> 8 & 15 < 14:        # branches
        jumps = here + 4 + 2 * signed(w & 255, 8),
    elif w >> 11 == 28:
        jumps, flow = (here + 4 + 2 * signed(w & 0x7FF, 11),), "end"
    elif w & 0xF500 == 0xB100:                      # cbz, cbnz
        jumps = here + 4 + ((w >> 9 & 1) << 6 | (w >> 3 & 31) << 1),
    elif w & 0xFF87 in (0x4700, 0x4687) or w >> 8 == 0xBD:               # bx, mov pc, pop with pc
        flow = "end"
    elif w & 0xFF87 == 0x4780:                      # blx
        flow = "call"
    elif w >> 11 in (6, 7):                         # adds, subs with a number
        q = w >> 8 & 7
        put(q, value[q] + (-(w & 255) if w >> 11 & 1 else w & 255) if q in value else None)
    elif w >> 9 in (14, 15):
        put(r, value[s] + (-(w >> 6 & 7) if w >> 9 & 1 else w >> 6 & 7) if s in value else None)
    elif w >> 8 == 0x46:                            # mov
        put(w >> 4 & 8 | r, value.get(w >> 3 & 15))
    elif w >> 11 == 4:                              # movs with a number
        put(w >> 8 & 7, w & 255)
    elif w >> 11 < 4:                               # lsls and other shifts, adds, subs
        put(r, value[s] << (w >> 6 & 31) if w >> 11 == 0 and s in value else None)
    elif w >> 8 == 0x44:
        put(w >> 4 & 8 | r)
    elif w >> 11 == 21:
        put(w >> 8 & 7)
    elif w >> 11 in (24, 25):                       # stm, ldm
        for q in (q for q in range(8) if w >> q & 1 and w >> 11 & 1 or q == w >> 8 & 7):
            put(q)
    elif w >> 10 == 16 and w >> 6 & 15 not in (8, 10, 11) or w >> 12 == 5 and w >> 9 & 7 > 2 or w >> 8 in (0xB2, 0xBA):
        put(r)
    return size, mask, target, uses, jumps, flow


READ = {ARM: (thumb, (0, 1, 2, 3, 12)), XTENSA: (xtensa, ()), RISCV: (riscv, (1, 5, 6, 7, *range(10, 18), *range(28, 32)))}      # and the registers that a call may change
both = lambda a, b: {r: v for r, v in a.items() if b.get(r) == v}
saves_registers = lambda machine, bits: bits & 0xFF83 in (0x1101, 0x7101) or bits & 0x800FFFFF == 0x80010113 if machine == RISCV else bits & 0xFF00 == 0xB500 or bits & 0x4000FFFF == 0x4000E92D
times_4 = lambda machine, bits: bits & 0xF07F == 0x000A or bits & 0xFFF0707F == 0x00201013 if machine == RISCV else bits & 0xFFFFFFC0 == 0x0080 or bits & 0x0FF0FFF0 == 0x0020F850
Step = collections.namedtuple("Step", "at size mask bits target uses jumps flow")


class Code:
    """The machine code of an ELF file"""

    def __init__(self, elf):
        if elf.machine not in READ:
            sys.exit("%s is for another kind of processor. This script knows ESP32 and Cortex-M." % elf.path)
        self.elf, self.first, self.pool, self.gp = elf, {}, set(), None
        self.parts = [s for s in elf.sections if s.flags & ALLOC and s.flags & RUN and s.kind != NOBITS and s.size]
        self.bytes = {s: elf.data[s.offset:s.offset + s.size] + bytes(8) for s in self.parts}
        self.names = {s.address: s for s in reversed(elf.symbols)}
        if elf.machine == RISCV:
            self.first = {0: (0, False)}            # x0 is always 0, and small variables are counted from gp, which the start code sets
            for s, d in self.bytes.items():
                for m in re.finditer(rb"\x97[\x01\x11\x21\x31\x41\x51\x61\x71\x81\x91\xa1\xb1\xc1\xd1\xe1\xf1]..\x93\x81[\x01\x11\x21\x31\x41\x51\x61\x71\x81\x91\xa1\xb1\xc1\xd1\xe1\xf1].", d, re.S):
                    a, b = struct.unpack("<II", m[0])
                    self.gp = self.gp or s.address + m.start() + (a & 0xFFFFF000) + signed(b >> 20, 12) & ALL
            if self.gp:
                self.first[3] = self.gp, True

    def part(self, address):
        return next((s for s in self.parts if s.address <= address < s.address + s.size), None)

    def walk(self, address, size):
        """Reads the code from there on. What is known about the registers goes along with every jump."""
        s = self.part(address)
        if s is None:
            return
        d, at, state, arriving, (read, lost) = self.bytes[s], address - s.address, dict(self.first), {}, READ[self.elf.machine]
        end = min(at + size, s.size)
        while at < end:
            if at in arriving:
                state = arriving.pop(at) if state is None else both(state, arriving.pop(at))
            elif state is None:
                state = dict(self.first)
            size, mask, target, uses, jumps, flow = read(d, at, s.address + at, self.elf.word, state, self.pool)
            yield Step(s.address + at, size, mask, int.from_bytes(d[at:at + min(size, 4)], "little") & mask, target, uses, jumps, flow)
            for there in (j - s.address for j in jumps):
                if at < there < end:
                    arriving[there] = both(arriving[there], state) if there in arriving else dict(state)
            if flow == "call":
                for r in lost:
                    state.pop(r, None)
            elif flow in ("end", "data"):
                state = None
            at += size

    def starts(self):
        """-> the addresses where functions begin"""
        if self.elf.machine == XTENSA:              # each function begins with entry a1, SIZE
            return {s.address + at for s, d in self.bytes.items() for at in range(-s.address % 4, s.size - 2, 4) if d[at] == 0x36 and d[at + 1] & 15 == 1 and d[at + 2] < 16}
        sure, behind, near, far = {self.elf.entry & ~1}, [], set(), collections.defaultdict(list)
        pointers = {a for s in self.elf.sections if s.flags & ALLOC and s.kind != NOBITS for a, in struct.iter_unpack("<I", self.elf.data[s.offset:s.offset + s.size // 4 * 4])}
        for s in self.parts:
            last = collections.deque([Step(0, 0, 0, 0, None, (), (), "end")], 8)
            for step in self.walk(s.address, s.size):
                before = last[-1]
                if step.flow == "data" or before.flow == "end" and step.bits in (0, 1, 0xBF00, 0x46C0):        # nop and 0 fill the space up to the next one
                    continue
                if step.target is not None and not step.jumps:
                    (sure if step.flow else pointers).add(step.target)                   # what is called is a function
                if before.flow == "end" and (not step.jumps or step.jumps != before.jumps) or before.flow == "call" and saves_registers(self.elf.machine, step.bits):
                    behind.append(step.at)          # behind a call only if that function never returns, such as abort()
                if step.flow == "end" and not step.jumps:
                    near.update(self.cases(step, last))
                for a in step.jumps:
                    far[a].append(step.at) if step.flow == "end" and len(step.jumps) == 1 else near.add(a)
                last.append(step)
        # Behind the end of a function comes the next one, unless something above jumps there. A jump over the start of a function leads to another one.
        # And something has to refer to it, or the linker would have left it out.
        order, odd = sorted(a for a in sure if self.part(a)), self.elf.machine == ARM
        over = lambda a, b: (i := bisect.bisect_right(order, max(a, b))) > 0 and order[i - 1] > min(a, b)
        for a in behind:
            if a not in near and (a in far or a + odd in pointers) and all(over(a, b) for b in far.get(a, ())):
                bisect.insort(order, a)
        return set(order)

    def cases(self, jump, last):
        """-> where a switch leads to, if this jump takes its address from a table. The code in front of it has the address of the table, and
        multiplies a number by 4. Without that it is only a pointer to a function."""
        for table in (s.target for s in reversed(last) if s.target is not None and any(times_4(self.elf.machine, s.bits) for s in last)):
            found = list(itertools.takewhile(lambda a: a and abs(a - jump.at) < 0x4000, (self.elf.word(table + i) & ~1 for i in itertools.count(0, 4))))
            if len(found) > 2:
                return found
        return ()


# The ELF file

def note(machine, isa):
    """-> [(section, kind, bytes)] that say how the code has to be read"""
    if machine == RISCV:
        rest = b"\x04\x10\x05" + isa.encode() + b"\0"
        rest = b"riscv\0\x01" + struct.pack("<I", 5 + len(rest)) + rest
        return [(".riscv.attributes", 0x70000003, b"A" + struct.pack("<I", 4 + len(rest)) + rest)]
    return [(".xtensa.info", 7, struct.pack("<III", 12, 32, 1) + b"Xtensa_Info\0USE_ABSOLUTE_LITERALS=0\nABI=0\n\0\0")] if machine == XTENSA else []


def write_elf(path, machine, entry, parts, notes, names, gp=None):
    """parts: [(section, flags, address, bytes)], names: {address: (name, size, kind)}. gp is the address from which a RISC-V program counts its
    small variables. Under this name Ghidra and objdump look for it, and then they show the variables instead of gp + -2000."""
    sections, groups = [(name, 1, flags, address, data, len(data)) for name, flags, address, data in parts], []
    inside = lambda a, b: any(a < address + len(data) and address < b for _, _, address, data in parts)
    for a in sorted(names):                         # a name outside of the program, such as a register, needs memory around it, or it gets lost
        end = a + names[a][1]
        if inside(a, a + 1):
            continue
        if groups and a - groups[-1][1] < 0x100000 and names[a][2] == groups[-1][2] and not inside(groups[-1][0], end):
            groups[-1][1] = max(groups[-1][1], end)
        elif not inside(a, end):
            groups.append([a, end, names[a][2]])
    sections += [(".rom%d" % i if kind == FUNCTION else ".io%d" % i, NOBITS, ALLOC | (RUN if kind == FUNCTION else WRITE), a, b"", end - a) for i, (a, end, kind) in enumerate(groups)]
    text, table = bytearray(b"\0"), bytearray(16)
    for a, (name, size, kind) in [*sorted(names.items()), *([(gp, ("__global_pointer$", 0, 0))] if gp else [])]:
        section = next((i for i, s in enumerate(sections, 1) if s[3] <= a < s[3] + s[5]), 0 if kind else 0xFFF1)       # 0xFFF1: in none of them
        if section:
            table += struct.pack("<IIIBBH", len(text), a | (machine == ARM and kind == FUNCTION), size, 16 | kind, 0, section)
            text += name.encode() + b"\0"
    rows = [*sections, *((name, kind, 0, 0, data, len(data)) for name, kind, data in notes)]
    links = {len(rows) + 1: (len(rows) + 2, 1, 4, 16)}
    rows += [(".symtab", 2, 0, 0, bytes(table), len(table)), (".strtab", 3, 0, 0, bytes(text), len(text))]
    every = b"\0" + b"".join(r[0].encode() + b"\0" for r in rows) + b".shstrtab\0"
    rows.append((".shstrtab", 3, 0, 0, every, len(every)))
    body, load, heads = bytearray(52 + 32 * len(sections)), b"", bytearray(40)
    for i, (name, kind, flags, address, data, size) in enumerate(rows, 1):
        body += bytes(-len(body) % 4)
        heads += struct.pack("<10I", every.index(b"\0" + name.encode() + b"\0") + 1, kind, flags, address, len(body), size, *links.get(i, (0, 0, 4, 0)))
        if i <= len(sections):
            load += struct.pack("<8I", 1, len(body), address, address, len(data), size, 4 | (flags & WRITE) << 1 | (flags & RUN) >> 2, 4)
        body += data
    body += bytes(-len(body) % 4)
    body[:52] = b"\x7fELF\1\1\1".ljust(16, b"\0") + struct.pack("<HHIIIIIHHHHHH", 2, machine, 1, entry, 52, len(body), {ARM: 0x05000200, XTENSA: 0x300, RISCV: 1}[machine], 52, 32, len(sections), 40, len(rows) + 1, len(rows))
    body[52:52 + len(load)] = load
    path.write_bytes(body + heads)


def program(d, at):
    """An image for an ESP32 -> (number of the chip, where it starts, [(address, bytes)])"""
    if d[at:at + 1] != b"\xe9":
        sys.exit("There is no program at 0x%x." % at)
    count, entry, chip = d[at + 1], *struct.unpack_from("<I4xH", d, at + 4)
    parts, at = [], at + 24
    for _ in range(count):
        address, size = struct.unpack_from("<II", d, at)
        if at + 8 + size > len(d):
            sys.exit("The image is cut off: it says that %d more bytes follow at 0x%x. Read the flash again, up to the end." % (size, at + 8))
        if address >= 0x10000000 and size:          # the others only fill up space
            parts.append((address, d[at + 8:at + 8 + size]))
        at += 8 + size
    return chip, entry, parts


def choose(d, table, wanted):
    """-> where the program is in a flash dump"""
    rows, at = [], table
    while d[at:at + 2] == b"\xaa\x50":
        kind, sub, start, size, label = struct.unpack_from("<2xBBII16s", d, at)
        rows.append((label.split(b"\0")[0].decode(errors="replace"), kind, sub, start, size))
        at += 32
    is_program = lambda kind, start: not kind and d[start:start + 1] == b"\xe9"
    print("Partitions:\n" + "\n".join("  %-16s 0x%06x %8d bytes%s" % (label, start, size, "  a program" if is_program(kind, start) else "  empty" if not d[start:start + size].strip(b"\xff") else "") for label, kind, sub, start, size in rows))
    if wanted:
        return next((start for label, _, _, start, _ in rows if label == wanted), None) or sys.exit("There is no partition %r." % wanted)
    programs, turn = {sub: start for _, kind, sub, start, _ in rows if is_program(kind, start)}, []
    for start in (start for _, kind, sub, start, _ in rows if (kind, sub) == (1, 0)):                # otadata: which of several programs starts
        for a in (start, start + 0x1000):
            number, state, check = struct.unpack_from("<I20xII", d.ljust(a + 32, b"\xff"), a)
            if number != ALL and state not in (3, 4) and check == zlib.crc32(struct.pack("<I", number), ALL):
                turn.append(number)
    slots = sum(not kind and sub >> 4 == 1 for _, kind, sub, _, _ in rows)
    first = 0x10 + (max(turn) - 1) % slots if turn and slots else 0
    return programs.get(first) or programs.get(0x10) or next(iter(programs.values()), None) or sys.exit("There is no program in this dump.")


def from_uf2(d):
    """-> (address, bytes). Each block of 512 bytes says where its part belongs"""
    heads = [(at, *struct.unpack_from("<3I8xI", d, at + 8)) for at in range(0, len(d) - 511, 512)]
    parts = {address: d[at + 32:at + 32 + size] for at, flags, address, size, family in heads if not flags & 1 and family != 0xE48BFF57}         # not for the flash, or only against a bug in the RP2350
    return min(parts), b"".join(parts.get(a, b"\xff" * 256) for a in range(min(parts), max(parts) + 1, 256))


def registers(chip):
    """-> {address: name}, from our register file"""
    try:
        blocks, out = skills.chip_registers(chip)["blocks"], {}
    except Refused as e:
        print("%s The registers stay without names." % e)
        return {}
    for b, block in blocks.items():
        for n, r in block["registers"].items():
            first, count, step = r.get("row", [0, 1, "0x4"])
            for i in range(count):
                out.setdefault(int(block["base"], 16) + int(r["offset"], 16) + i * int(step, 16), "%s.%s" % (b, n.replace("#", str(first + i)) if "row" in r else n))
    return out


def sdk_registers(chip):
    """-> ({address: name}, {address: block}) from the headers of the SDK. They name a few blocks that the chip maker's register file leaves out."""
    for scripts, headers in SDK:
        folder = next(iter(find_files(scripts.format(chip), "")), None)
        files = folder and find_files(os.path.join(folder, headers.format(chip)), "/**/*reg*.h")
        if files:
            text = "\n".join(pathlib.Path(f).read_text(errors="replace") for f in files)
            bases, found = {n: int(a, 16) for n, a in re.findall(r"#define\s+(\w+)\s+\(?(0x[0-9a-fA-F]+)\)?", text)}, {}
            for name, base, offset in re.findall(r"#define\s+(\w+)_REG\s+\((\w+)\s*\+\s*(0x[0-9a-fA-F]+)\)", text):
                block = re.sub(r"^DR_REG_|_BASE$", "", base)
                if base in bases:
                    found.setdefault(bases[base] + int(offset, 16), "%s.%s" % (block, name.removeprefix(block + "_")))
            return found, {a: n[7:-5] for n, a in reversed(bases.items()) if n.startswith("DR_REG_") and n.endswith("_BASE")}
    return {}, {}


def rom(chip):
    """-> (parts, names) of the boot ROM"""
    names, parts = {}, []
    for place in ROM_CODE:
        files = find_files(place, "/%s_rev*_rom.elf" % chip)
        if files:
            e = Elf(pathlib.Path(files[-1]))        # .eh_frame isn't in the chip. In some of these files it has an address where the program is
            parts = [(".rom" + s.name, s.flags & (ALLOC | RUN), s.address, e.data[s.offset:s.offset + s.size]) for s in e.sections
                     if s.flags & ALLOC and not s.flags & WRITE and s.kind != NOBITS and s.size and not s.name.startswith(".eh_frame")]
            names = {s.address: (s.name, s.size, s.kind or VARIABLE) for s in reversed(e.symbols) if any(a <= s.address < a + len(d) for _, _, a, d in parts)}
            print("The boot ROM, with %d names, from %s" % (len(names), files[-1]))
            break
    for scripts, _ in SDK:
        files = find_files(scripts.format(chip), "/%s.rom*.ld" % chip)
        if files:
            found, there = {}, {n for n, _, _ in names.values()}
            for f in files:
                for name, a in re.findall(r"(\w+)\s*=\s*(0x[0-9a-fA-F]+)\s*[;)]", re.sub(r"/\*.*?\*/", "", pathlib.Path(f).read_text(errors="replace"), flags=re.S)):
                    if name not in there and int(a, 16) not in names:
                        found.setdefault(int(a, 16), name)
            order = sorted(found)
            print("%d %snames for the boot ROM from %s" % (len(found), "more " if names else "", os.path.dirname(files[0])))
            return parts, {**names, **{a: (found[a], max(1, min(next_ - a, 4096)), FUNCTION if 0x40000000 <= a < 0x40070000 else VARIABLE) for a, next_ in zip(order, order[1:] + [order[-1:] and order[-1] + 4])}}
    if not names:
        print("Neither the SDK of the %s nor its boot ROM is on this computer, so functions in the ROM stay without names." % chip)
    return parts, names


def make(chip, source, target, part):
    if target.exists() and target.read_bytes()[:4] != b"\x7fELF":
        sys.exit("%s is there already and is no ELF file, so it stays as it is. Give another name for OUT.elf." % target)
    d, names, notes, machine = source.read_bytes(), {}, [], ARM
    if d[:4] == b"\x7fELF":
        e = Elf(source)
        machine, entry = e.machine, e.entry
        parts = [(s.name, s.flags & 7, s.address, d[s.offset:s.offset + s.size]) for s in e.sections if s.flags & ALLOC and s.kind != NOBITS and s.size]
        names = {s.address: (s.name, s.size, s.kind) for s in reversed(e.symbols) if s.kind}
        notes = [(s.name, s.kind, d[s.offset:s.offset + s.size]) for s in e.sections if s.name in (".riscv.attributes", ".xtensa.info")] or note(machine, IMAC)
    elif plain(chip).startswith("esp"):
        table = next((a for a in range(0x8000, min(len(d), 0x20000), 0x1000) if d[a:a + 2] == b"\xaa\x50"), None)
        if table is None and d[:1] != b"\xe9":
            sys.exit("There is no table of partitions in this file, and it is no image either. A flash dump has to begin at address 0. If it looks like noise, the flash is encrypted, and only the chip can read it.")
        number, entry, pieces = program(d, int(part, 16) if part[:2] == "0x" else 0 if table is None else choose(d, table, part))
        name, isa = ESP.get(number) or sys.exit("This is a program for a chip that this script doesn't know (number %d)." % number)
        if name != plain(chip):
            sys.exit("This is a program for the %s, not for the %s." % (name, chip))
        machine, parts = RISCV if isa else XTENSA, []
        for i, (address, data) in enumerate(pieces):
            about = data[:4] == b"\x32\x54\xcd\xab"
            if about:
                version, project, clock, day, sdk = (t.split(b"\0")[0].decode(errors="replace") for t in struct.unpack_from("<16x32s32s16s16s32s", data))
                print("Program: %s %s, built %s %s with ESP-IDF %s" % (project, version, day, clock, sdk))
            flash = address >> 24 in (0x42, 0x3C, 0x3F) and not 0x3FC00000 <= address < 0x40000000 or 0x400C2000 <= address < 0x40C00000 and not isa and name == "esp32"
            code = address >= 0x40000000 and not about
            parts.append((".%s%d" % ("flash.text" if flash and code else "flash.rodata" if flash else "ram", i), ALLOC | code * RUN | (not flash) * WRITE, address, data))
        (more, names), notes = rom(name), note(machine, isa)
        parts += more
    else:
        base = int(part, 16) if part else next((a for start, a in FLASH.items() if plain(chip).startswith(start)), None)
        if d[:4] == b"UF2\n":
            base, d = from_uf2(d)
        if base is None:
            sys.exit("Give the address where the dump was read, such as 0x08000000.")
        size, d = len(d), d.rstrip(b"\xff") + b"\xff" * 4
        begins = lambda a, n: len(d) > a + 16 and d[a + 3] in (0x10, 0x20) and all(p & 1 and base <= p < base + len(d) for p in struct.unpack_from("<%dI" % n, d, a + 4))
        # an Arduino sketch for a Pico begins at 0x3000, behind a small program that takes care of updates
        table = next((a for a, n in [(0x3000, 3)] * plain(chip).startswith("rp2") + [(0, 1), (0x100, 1), (0x200, 1)] if begins(a, n)), None)
        entry, parts, at, behind = base if table is None else struct.unpack_from("<I", d, table + 4)[0] & ~1, [], base, 0
        if table is None:
            print("No vector table at the start of this dump. Either it was read from another address, or it doesn't begin with a program.")
        first = entry - base & ~3
        for i in range(first, min(first + 0x200, len(d) - 11), 4):      # it copies variables and some functions to RAM. Behind it are three numbers for that: from, to, end, or to, end, from
            x, y, z = struct.unpack_from("<3I", d, i)
            for a, b, c in ((x, y, z), (z, x, y)):
                if i >= behind and max(at, base + i) <= a < base + len(d) and a + c - b <= base + size and 0x20000000 <= b < c < 0x20100000 and not (a | b) & 3:
                    print("The start code copies 0x%08x to RAM, 0x%08x to 0x%08x" % (a, b, c))
                    parts += [(".text%d" % len(parts), ALLOC | RUN, at, d[at - base:a - base]), (".ram%d" % len(parts), ALLOC | RUN | WRITE, b, d[a - base:a - base + c - b].ljust(c - b, b"\xff"))]
                    at, behind = a + c - b, i + 12
        parts = [p for p in [*parts, (".text", ALLOC | RUN, at, d[at - base:])] if p[3]]
    write_elf(target, machine, entry, [p for p in parts if not p[0].startswith(".rom.")], notes, {})
    code = Code(Elf(target))
    starts = sorted(code.starts() | {a for a, (_, _, kind) in names.items() if kind == FUNCTION} | {entry})
    for a, end in zip(starts, starts[1:] + [ALL]):  # functions without a name get one from their address, so that every tool finds them
        if a not in names:
            whole = next((address + len(data) for _, _, address, data in parts if address <= a < address + len(data)), a + 4)
            names[a] = "start" if a == entry else "fn_%08x" % a, max(2, min(end, whole) - a), FUNCTION
    found = sdk_registers(plain(chip))[0] if plain(chip).startswith("esp") else {}
    for a, name in {**found, **registers(chip)}.items():
        names.setdefault(a, (name, 4, VARIABLE))
    write_elf(target, machine, entry, parts, notes, names, code.gp)
    without = sum(n.startswith("fn_") for n, _, _ in names.values())
    print("wrote %s: %d functions, %d of them without a name%s" % (target, sum(kind == FUNCTION for _, _, kind in names.values()), without, ". firmware.py names can find many" if without else ""))


# Names from another program

def same(steps, others):
    """Is this the same code, linked to other addresses? -> [(address there, address here, flow)] of all that it refers to, or None"""
    pairs = []
    for k, o in zip(steps, others):
        if k[1:4] != o[1:4] or (k.target is None) != (o.target is None) or k.target != o.target and not (is_memory(k.target) and is_memory(o.target)):
            return None
        if k.target is not None:
            pairs.append((k.target, o.target, k.flow))
    return pairs


def clear(votes):
    """-> what has more votes than everything else, or None"""
    first, *more = votes.most_common(2) if votes else [(None, 0)]
    return first[0] if not more or first[1] > more[0][1] else None


def give_names(target, source):
    here, there = Elf(target), Elf(source)
    if any(s.name == ".debug_info" for s in here.sections):
        sys.exit("%s is a build and has its names already. Give the file that firmware.py elf has made." % target)
    if here.machine != there.machine:
        sys.exit("The two programs are for different processors.")
    found, known, votes, queue, done, whole, table = Code(here), Code(there), collections.defaultdict(collections.Counter), [], set(), {}, collections.defaultdict(list)
    mine = sorted(a for a in found.starts() if not found.part(a).name.startswith(".rom."))
    for a in mine:                                  # which functions begin with the same six instructions?
        table[tuple(s.bits for s in itertools.islice(found.walk(a, 64), 6))].append(a)
    code = {f: list(known.walk(f.address, f.size)) for f in there.symbols if f.kind == FUNCTION}
    for f, steps in code.items():
        if len(steps) > 5 and sum(bin(s.mask).count("1") for s in steps) >= 128:       # less isn't enough to be sure. Perhaps a function that calls it tells its name
            places = [a for a in table.get(tuple(s.bits for s in steps[:6]), ()) if same(steps, found.walk(a, f.size)) is not None]
            if len(places) == 1:
                queue.append((f, places[0], 3))
    theirs = [known.names[a] for a in sorted({f.address for f, steps in code.items() if steps}) if known.names[a] in code]
    place = {f: i for i, f in enumerate(theirs)}
    while queue:
        while queue:                                # what a function that we know refers to has the same names here as there
            f, b, weight = queue.pop()
            if (f, b) in done:
                continue
            done.add((f, b))
            pairs = same(code[f], found.walk(b, f.size))
            if pairs is None:
                continue
            votes[b][f] += weight
            whole[b] = max(f.size, whole.get(b, 0))
            for x, y, flow in pairs:
                if here.machine == ARM and x & y & 1 and x - 1 in known.names and known.names[x - 1].kind == FUNCTION:
                    x, y = x - 1, y - 1             # the pointer to a Thumb function is odd
                s = known.names.get(x)
                if s and s.kind and is_memory(y) and (flow or x != s.section.address):       # the start of a section can also stand for the section
                    votes[y][s] += 1
                    if s.kind == FUNCTION and len(votes[y]) == 1:
                        queue.append((s, y, 0))
        # Small functions look alike. But they stay in the same order, so between two known ones their place says which is which. Only NAME_veneer has no
        # fixed place: with these the linker of a Cortex-M reaches functions that are too far away for a call
        sure = [(i, place[f]) for i, a in enumerate(mine) for f in [clear(votes.get(a))] if f in place]
        for (i, j), (i2, j2) in zip(sure, sure[1:]):
            if i2 - i == j2 - j:
                queue += [(f, a, 2) for a, f in zip(mine[i + 1:i2], theirs[j + 1:j2]) if (f, a) not in done and not votes.get(a) and not f.name.endswith("_veneer")]
    for s in (s for s in there.symbols if s.kind == VARIABLE and s.size >= 32 and s.section.kind != NOBITS and not s.section.flags & RUN):      # tables, by what is in them
        data = there.read(s.address, s.size)
        places = [p.address + at for p in here.sections if p.flags & ALLOC and p.kind != NOBITS for at in [here.data.find(data, p.offset, p.offset + p.size) - p.offset] if at >= 0]
        if len(places) == 1 and len(set(data)) > 4:
            votes[places[0]][s] += 2
    names = {s.address: (s.name, s.size, s.kind) for s in reversed(here.symbols)}
    for a, count in votes.items():
        s = clear(count)
        if s and (a not in names or names[a][0].startswith("fn_") or names[a][0] == "start"):
            other = s.kind == FUNCTION and a in names and a not in whole         # such as setup(): the same name, but not the same code
            names[a] = s.name, names[a][1] if other else s.size, s.kind
    order = sorted(a for a, (_, _, kind) in names.items() if kind == FUNCTION)
    for a, size in whole.items():                   # no function begins inside of one that is known as a whole
        for inner in order[bisect.bisect_right(order, a):bisect.bisect_left(order, a + size)]:
            if names.get(inner, ("",))[0].startswith("fn_"):
                del names[inner]
    order = [a for a in order if a in names]
    for a, end in zip(order, order[1:]):            # the known file may have a longer version of a function
        names[a] = names[a][0], min(names[a][1], end - a), FUNCTION
    parts = [(s.name, s.flags, s.address, here.data[s.offset:s.offset + s.size]) for s in here.sections if s.flags & ALLOC and s.kind != NOBITS]
    write_elf(target, here.machine, here.entry, parts, [(s.name, s.kind, here.data[s.offset:s.offset + s.size]) for s in here.sections if s.name in (".riscv.attributes", ".xtensa.info")], names, found.gp)
    known_now = [names[a][2] for a in votes if a in names and clear(votes[a]) and clear(votes[a]).name == names[a][0]]
    left = sum(n == "fn_%08x" % a and not votes.get(a) for a, (n, _, _) in names.items())
    print("%d functions and %d variables of %s were found and have the same names now. %d functions are left." % (known_now.count(FUNCTION), known_now.count(VARIABLE), source.name, left))
    if known_now.count(FUNCTION) < left / 5:
        print("These are few, so it was probably built with another version of the SDK or for another chip.")


# Registers

def show_registers(chip, path, word):
    e, names, kind = Elf(path), registers(chip), plain(chip)
    code, uses = Code(e), collections.defaultdict(lambda: collections.defaultdict(set))
    more, blocks = sdk_registers(kind) if kind.startswith("esp") else ({}, CORE)
    if e.machine == ARM:
        is_register = lambda a: 0x40000000 <= a < 0x60000000 or a >> 20 in (0xD00, 0xE00)
    elif kind == "esp32":
        is_register = lambda a: 0x3FF00000 <= a < 0x3FF80000 or 0x60000000 <= a < 0x60040000
    else:
        is_register = lambda a: 0x60000000 <= a < 0x600FE000 or 0x20001000 <= a < 0x20002000
    for f in (s for s in e.symbols if s.kind == FUNCTION and s.section.flags & RUN and s.section.kind != NOBITS):
        name = f.name + " (ROM)" * f.section.name.startswith(".rom.")
        for step in code.walk(f.address, f.size):
            for a, way in step.uses:
                if is_register(a):
                    uses[a][way].add(name)
    if not uses:
        sys.exit("No function in %s uses a register at an address that can be seen in the code." % path)
    order = sorted(blocks)

    def called(a):
        """-> (block, what it is, whether our register file has it)"""
        for there, how in ((a, ""), (a & ~3, ""), *([(a & ~0x3003, ("", ", flips bits", ", sets bits", ", clears bits")[a >> 12 & 3])] if kind.startswith("rp2") else [])):
            if there in names:
                return names[there].partition(".")[0], names[there] + how, True
            if there in more:
                return more[there].partition(".")[0] + " *", more[there] + " *", False
        i = bisect.bisect_right(order, a) - 1
        if i >= 0 and a - order[i] < 0x1000:
            return blocks[order[i]] + " *", "%s + 0x%x *" % (blocks[order[i]], a - order[i]), False
        return "0x%05x... *" % (a >> 12), "unknown *", False
    info = {a: called(a) for a in uses}
    who = lambda a: sorted(uses[a]["r"] | uses[a]["w"], key=lambda name: (name.endswith(")"), name))
    some = lambda list_, n: ", ".join(list_[:n]) + (" and %d more" % (len(list_) - n) if len(list_) > n else "")
    remark = "* is not in our register file. A name with * comes from %s" % ("the manual of the processor" if e.machine == ARM else "the headers of the SDK")
    if not word:
        groups = collections.defaultdict(list)
        for a in uses:
            if not who(a)[0].endswith("(ROM)"):     # what only the boot ROM uses says nothing about this program
                groups[info[a][0]].append(a)
        for b, list_ in sorted(groups.items(), key=lambda x: (x[0].endswith("*"), min(x[1]))):
            print("%-18s %4d registers  %s" % (b, len(list_), some(sorted({f for a in list_ for f in who(a) if not f.endswith("(ROM)")}), 4)))
        return print(remark if any(b.endswith("*") for b in groups) else "All of them are in our register file.")
    low = word.lower().rstrip(" .*")               # as it is written in the list of blocks
    if re.fullmatch(r"0x[0-9a-f]{8}", low):
        rows = [a for a in uses if a & ~3 == int(low, 16) & ~3]
    elif low.startswith("0x"):
        rows = [a for a in uses if ("0x%08x" % a).startswith(low)]
    elif low == "unknown":
        rows = [a for a in uses if not info[a][2]]
    else:
        rows = [a for a in uses if low in (info[a][0].lower().removesuffix(" *"), info[a][1].lower().removesuffix(" *"))]
        rows = rows or [a for a in uses if any(low in f.lower() for f in who(a))]
    if not rows:
        sys.exit("Nothing in this program fits %r. Without a word you see all blocks." % word)
    chosen = lambda a: [f for f in who(a) if low in f.lower()] or who(a)
    for a in sorted(rows)[:120]:
        print("0x%08x %s%s %-36s %s" % (a, "r" if uses[a]["r"] else "-", "w" if uses[a]["w"] else "-", info[a][1], some(chosen(a), 5)))
    if len(rows) > 120:
        print("... and %d more. Give a narrower word." % (len(rows) - 120))
    if any(not info[a][2] for a in rows):
        print(remark)


def main(args):
    if not args:
        usage(__doc__)
    if args[0] == "elf" and len(args) in (4, 5):
        make(args[1], file_path(args[2]), pathlib.Path(args[3]), args[4] if args[4:] else "")
    elif args[0] == "names" and len(args) == 3:
        give_names(file_path(args[1]), elf_path(args[2]))
    elif args[0] == "regs" and len(args) in (3, 4):
        show_registers(args[1], elf_path(args[2]), args[3] if args[3:] else "")
    else:
        usage(__doc__, "This is not how it is called: firmware.py %s" % " ".join(args))


if __name__ == "__main__":
    main(sys.argv[1:])
