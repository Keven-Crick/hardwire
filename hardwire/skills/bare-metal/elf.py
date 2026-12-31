"""What is in an ELF file, the program as the compiler made it, with names and addresses.

    elf.py size FILE               how much flash and RAM each section takes
    elf.py big FILE [WORD]         the largest functions and variables, or those with WORD in their name
    elf.py diff OLD NEW            what changed between two builds, also where the size is the same
    elf.py diff OLD NEW FUNCTION   how the machine code of one function changed
    elf.py at FILE ADDRESS...      which function or variable is there, and the line of the source
    elf.py stack FILE TEXTFILE     who called whom, from the output of a crash that has only "Stack memory" and no backtrace
    elf.py why MAP NAME            what pulled this function into the program. MAP is the linker's map file

FILE is an ELF file or the id of an artifact from build. Sizes are in bytes.

Copyright (c) 2026 Keven Crick. SPDX-License-Identifier: MIT"""
import bisect
import collections
import difflib
import re
import struct
import subprocess
import sys

from tools import elf_path, file_path, need, tool, usage
from hardwire.crashes import unwind_table, way_back

Section = collections.namedtuple("Section", "name kind flags address offset size link")
Symbol = collections.namedtuple("Symbol", "address size name kind section")
WRITE, ALLOC, NOBITS = 1, 2, 8
VARIABLE, FUNCTION = 1, 2
IN_FLASH = {"esp32": [(0x3F400000, 0x3F800000), (0x400C2000, 0x40C00000)], "esp32-s3": [(0x3C000000, 0x3E000000), (0x42000000, 0x44000000)],
            "esp32-c3": [(0x3C000000, 0x3E000000), (0x42000000, 0x44000000)], "arm": [(0, 0x20000000)], "riscv": [(0, 0x20000000)]}       # where the chip reads flash like memory
NUMBER = r"-?\b(?:0x[0-9a-fA-F]+|\d+)\b"


def short(name):
    """The compiler numbers the special versions that it makes of a function, and the numbers change with every build."""
    return re.sub(r"\.(constprop|isra|part|lto_priv|cold)(\.\d+)?", "", name)


class Elf:
    def __init__(self, path):
        d = self.data = path.read_bytes()
        if d[:5] != b"\x7fELF\x01":
            sys.exit("%s is not an ELF file for a 32-bit or 8-bit chip." % path)
        self.path, e = path, "<" if d[5] == 1 else ">"
        self.order = e
        _, machine, _, self.entry, _, at, _, _, _, _, step, count, names = struct.unpack_from(e + "HHIIIIIHHHHHH", d, 16)
        self.machine = machine
        rows = [struct.unpack_from(e + "10I", d, at + i * step) for i in range(count)]
        self.sections = [Section(self.text(rows[names][4] + r[0]), *r[1:7]) for r in rows]
        found = {}
        for table in (s for s in self.sections if s.kind == 2):
            for i in range(table.offset, table.offset + table.size, 16):
                name, value, size, info, _, section = struct.unpack_from(e + "IIIBBH", d, i)
                kind = info & 15
                if kind == FUNCTION and machine == 40:
                    value &= ~1                     # the lowest bit only says that it is Thumb code
                if size and kind < 3 and section < count and self.sections[section].flags & ALLOC:
                    s = Symbol(value, size, self.text(self.sections[table.link].offset + name), kind, self.sections[section])
                    found.setdefault((value, size), []).append(s)
        self.symbols = sorted(min(same, key=lambda s: (not s.kind, len(s.name), s.name)) for same in found.values())      # the shortest of several names: malloc, not pvalloc
        self.starts = [s.address for s in self.symbols]
        s3 = any(0x42000000 <= s.address < 0x44000000 or 0x40370000 <= s.address < 0x403E0000 for s in self.sections)
        self.chip = {83: "avr", 40: "arm", 243: "esp32-c3" if s3 or any(s.address >> 20 == 0x408 for s in self.sections) else "riscv"}.get(machine, "esp32-s3" if s3 else "esp32")

    def text(self, at):
        return self.data[at:self.data.index(0, at)].decode(errors="replace")

    def section_at(self, address):
        return next((s for s in self.sections if s.flags & ALLOC and s.address <= address < s.address + s.size), None)

    def symbol_at(self, address):
        end = bisect.bisect_right(self.starts, address)
        return next((s for s in reversed(self.symbols[max(0, end - 8):end]) if address < s.address + s.size), None)

    def read(self, address, size):
        s = self.section_at(address)
        if s is None or s.kind == NOBITS:
            return b""
        at = s.offset + address - s.address
        return self.data[at:min(at + size, s.offset + s.size)]

    def word(self, address):
        raw = self.read(address, 4)
        return struct.unpack(self.order + "I", raw)[0] if len(raw) == 4 else 0

    def places(self, s):
        """-> what a section uses: flash, RAM or both. Variables with a start value are in both. The boot ROM and the registers, which
        firmware.py puts into its files, use neither."""
        if not s.flags & ALLOC or not s.size or re.match(r"\.(rom|io)[\d.]", s.name):
            return ()
        if self.chip == "avr":
            ram = 0x800000 <= s.address < 0x810000
            flash = s.kind != NOBITS and s.address < 0x810000
            return ("flash",) * flash + ("RAM",) * ram
        in_flash = s.name.startswith(".flash") or not s.flags & WRITE and not re.match(r"\.(iram|dram|rtc|ram)", s.name) and any(a <= s.address < b for a, b in IN_FLASH[self.chip])
        return ("flash",) * (s.kind != NOBITS) + ("RAM",) * (not in_flash)

    def readable(self, names):
        """C++ names as they are in the source"""
        filter = any(n.startswith("_Z") for n in names) and tool(self.chip, "c++filt")
        return subprocess.run([filter], input="\n".join(names), stdout=subprocess.PIPE, text=True).stdout.splitlines() if filter else names

    # Names instead of addresses, so that two builds can be compared

    def meaning(self, number, sure=False):
        """What a number in the code stands for: a function, a variable, a text, or just itself. sure: it is an address."""
        if not sure and number <= 0xFFFF:
            return "%#x" % number if number > 9 else str(number)
        s = self.symbol_at(number & ~1 if self.chip == "arm" else number)
        if s:
            return "<%s%s>" % (short(s.name), "+%d" % (number - s.address) if number - s.address > 1 else "")
        section = self.section_at(number)
        if section is None:
            return next(("<end of %s>" % s.name for s in self.sections if s.flags & ALLOC and s.size and s.address + s.size == number), "%#x" % number)
        text = re.match(rb"[\x09\x0a\x0d\x1b\x20-\x7e]+(?=\0)", self.read(number, 60))
        return repr(text[0].decode()) if text else "<%s>" % section.name

    def functions(self):
        """-> {name: [instruction, ...]}"""
        starts = {s.address: s for s in reversed(self.symbols) if s.kind == FUNCTION}
        out, me, body, pages, arriving = {}, None, [], {}, {}
        both = lambda a, b: {r: p for r, p in a.items() if b.get(r) == p}
        for line in subprocess.run([need(self.chip, "objdump"), "-d", "--no-show-raw-insn", str(self.path)], stdout=subprocess.PIPE, text=True, errors="replace").stdout.splitlines():
            m = re.match(r"\s*([0-9a-f]+):\t(.+)", line)
            if m:
                at = int(m[1], 16)
                if at in starts:
                    me, body, pages, arriving = starts[at], [], {}, {}
                    out.setdefault(short(me.name), []).append(body)
                if me and at < me.address + me.size:            # what comes behind a function is constants and gaps
                    if at in arriving:                          # a jump leads here too: only what both ways agree on is sure
                        pages = arriving[at] if pages is None else both(pages, arriving[at])
                    pages = pages or {}
                    code = self.plain(m[2].replace("\t", " "), me, pages)
                    body.append((at, code))
                    for target in (int(t, 16) for t in re.findall(r"\{([0-9a-f]+)\}", code)):
                        arriving[target] = both(pages, arriving.get(target, pages))
                    if re.match(r"(j|jr|ret|mret)\b", code):
                        pages = None                            # nothing comes from above into the next line
        return {name: [line for body in bodies for line in labelled(body)] for name, bodies in out.items()}

    def plain(self, code, me, pages):
        def there(address):
            return "{%x}" % address if me.address <= address < me.address + me.size else self.meaning(address, True)
        code, note = re.match(r"(.*?)(?:\s*[;#@] \(?(.*?)\)?)?$", code).groups()
        code, address = re.sub(r"\s+", " ", code.strip()), re.match(r"(?:0x)?([0-9a-f]+) <", note or "")       # a note can also be a number in decimal
        address = address and int(address[1], 16)
        if self.chip == "arm" and re.match(r"ldr\S* \w+, \[pc", code) and address:                    # a constant from the table behind the code
            return re.sub(r"\[pc.*", "=", code) + self.meaning(self.word(address))
        literal = re.match(r"(l32r \w+, )([0-9a-f]+)", code)
        if literal:                                 # the same on Xtensa
            return literal[1] + "=" + self.meaning(self.word(int(literal[2], 16)))
        if self.chip in ("esp32-c3", "riscv"):
            code, address = self.whole_address(code, address, pages)
        if address:
            return re.sub(r"(\.?[+-])?(0x[0-9a-fA-F]+|\b\d+)(?=\(|$)", "", code).rstrip(" ,").replace("(ra)", "ra") + " " + there(address)
        code = re.sub(r"(?:0x)?\b([0-9a-f]+) <[^>]+>", lambda m: there(int(m[1], 16)), code)
        return re.sub(r"(?<=\.word )0x[0-9a-f]+", lambda m: self.meaning(int(m[0], 16)), code)

    def whole_address(self, code, address, pages):
        """RISC-V makes an address from two instructions: lui puts the upper part into a register, a later one adds the lower part.
        objdump sees this only if they follow each other. pages keeps the upper part for each register. -> (instruction, address or None)"""
        name, _, rest = re.sub(r"^mv (\w+),(\w+)$", r"addi \1,\2,0", code).partition(" ")
        first = rest.split(",")[0]
        if name == "auipc" or rest.startswith("gp,gp"):
            return name + " " + first, None
        if name == "lui":
            page = int(rest.split(",")[1], 16) << 12
            pages[first] = page
            return ("lui %s,page" % first if any(s.flags & ALLOC and s.address - 0x800 <= page <= s.address + s.size + 0x800 for s in self.sections) else code), None
        use = re.fullmatch(r"(\w+),(-?\d+)\((\w+)\)", rest) or name == "addi" and re.fullmatch(r"(\w+),(?P<b>\w+),(?P<n>-?\d+)", rest)
        if use and not address:
            base, more = (use["b"], use["n"]) if name == "addi" else (use[3], use[2])
            target = pages.get(base, 0) + int(more)
            if base in pages and (self.section_at(target) or self.meaning(target, True)[0] == "<"):
                code, address = "%s %s" % (name, rest), target
        if name in ("jal", "jalr"):                 # a function may use these registers for itself
            for r in [r for r in pages if r[0] in "at"]:
                del pages[r]
        elif not re.match(r"(f?s[bhwd]|b\w+|j|ret)$", name):
            pages.pop(first, None)
        return code, address

    def same_bytes(self, x, other, y):
        """Xtensa: is function x here the same as y in the other file? objdump can't tell, because it takes gaps between the instructions for
        code and then loses its place. So this looks at each byte that differs. It has to belong to an l32r, a call or a jump, which have the
        distance to their target in them, and both have to lead to the same thing."""
        def leads_to(elf, at, three):
            code = int.from_bytes(three, "little")
            if code & 15 == 1:
                return "l32r", code & 0xFF, elf.meaning(elf.word((at + 3 & ~3) + ((code >> 8) - 0x10000) * 4))
            if code & 15 == 5 or code & 63 == 6:
                far = (code >> 6) - ((code >> 23) << 18)
                return "call", code & 63, elf.meaning((at & ~3) + 4 + far * 4 if code & 15 == 5 else at + 4 + far, True)
        a, b, at = self.read(x.address, x.size), other.read(y.address, y.size), 0
        while at < len(a):
            if a[at] != b[at]:
                starts = [i for i in range(max(0, at - 2), at + 1) if (one := leads_to(self, x.address + i, a[i:i + 3])) and one == leads_to(other, y.address + i, b[i:i + 3])]
                if not starts:
                    return False
                at = starts[0] + 2
            at += 1
        return True

    def value(self, s):
        """The contents of a variable or constant"""
        raw = self.read(s.address, s.size)
        if self.chip == "avr":                      # an AVR counts the addresses of its functions in words of two bytes
            functions = {f.address: f.name for f in self.symbols if f.kind == FUNCTION}
            return [functions.get(w[0] * 2, w[0]) for w in struct.iter_unpack("<H", raw[:len(raw) & ~1])] + [raw[len(raw) & ~1:]]
        return [self.meaning(w[0]) for w in struct.iter_unpack(self.order + "I", raw[:len(raw) & ~3])] + [raw[len(raw) & ~3:]]

    def texts(self):
        return {t.decode() for s in self.sections if s.flags & ALLOC and s.kind != NOBITS for t in re.findall(rb"(?<=\0)[\x20-\x7e]{6,}(?=[\r\n]*\0)", self.data[s.offset:s.offset + s.size])}

    def by_name(self):
        groups = {}
        for s in self.symbols:
            groups.setdefault(short(s.name), []).append(s)
        return groups


def labelled(body):
    """Jumps inside a function get labels, numbered from the top."""
    inside = {at for at, _ in body}
    targets = {t: "L%d" % (i + 1) for i, t in enumerate(sorted({int(t, 16) for _, code in body for t in re.findall(r"\{([0-9a-f]+)\}", code)} & inside))}
    return [(targets[at] + ": " if at in targets else "") + re.sub(r"\{([0-9a-f]+)\}", lambda m: targets.get(int(m[1], 16), "here"), code) for at, code in body]


def size(elf):
    total = collections.Counter()
    for s in elf.sections:
        places = elf.places(s)
        if places:
            print("%-28s 0x%08x %9d  %s" % (s.name, s.address, s.size, " and ".join(places)))
            total.update({p: s.size for p in places})
    print("Together: %d in flash, %d in RAM, without stack and heap" % (total["flash"], total["RAM"]))


def big(elf, word=""):
    names = elf.readable([s.name for s in elf.symbols])
    rows = sorted(((s.size, name, s) for s, name in zip(elf.symbols, names) if word.lower() in name.lower() and elf.places(s.section)), key=lambda r: -r[0])
    for n, name, s in rows[:30]:
        print("%8d  %-13s 0x%08x  %-16s %s" % (n, " and ".join(elf.places(s.section)), s.address, s.section.name, name[:120]))
    print("%d functions and variables%s, %d bytes together" % (len(rows), " with %r in the name" % word if word else "", sum(r[0] for r in rows)))
    if not word:
        named = collections.Counter()
        for s in elf.symbols:
            named[s.section] += s.size
        for s in elf.sections:
            if elf.places(s) and s.size - named[s] > 1000:
                print("%8d  bytes of %s have no name: texts and other constants, assembly code, gaps" % (s.size - named[s], s.name))


def listed(title, rows, most, elf=None):
    rows = sorted(rows)
    if elf:
        rows = sorted(elf.readable(rows))
    print("\n%s: %d" % (title, len(rows)) + "".join("\n  " + r[:150] for r in rows[:most]) + ("\n  ... and %d more" % (len(rows) - most) if len(rows) > most else ""))


def diff(old, new, function=None):
    if function:
        return diff_function(old, new, function)
    print("Sections      old       new    change")
    a, b = ({s.name: s.size for s in elf.sections if s.flags & ALLOC} for elf in (old, new))
    for name in dict.fromkeys([*a, *b]):
        if a.get(name, 0) != b.get(name, 0):
            print("%9d %9d %+9d  %s" % (a.get(name, 0), b.get(name, 0), b.get(name, 0) - a.get(name, 0), name))
    symbols = old.by_name(), new.by_name()
    a, b = ({n: sum(s.size for s in group) for n, group in by.items()} for by in symbols)
    rows = sorted(((b.get(n, 0) - a.get(n, 0), n) for n in {*a, *b} if a.get(n, 0) != b.get(n, 0)), key=lambda r: (-abs(r[0]), r[1]))
    print("\nFunctions and variables of another size: %d" % len(rows))
    for (change, name), nice in zip(rows[:40], new.readable([name for _, name in rows[:40]])):
        print("%+9d  %s%s" % (change, nice[:120], "  (new)" if name not in a else "  (gone)" if name not in b else ""))
    if len(rows) > 40:
        print("           ... and %d more" % (len(rows) - 40))
    if tool(new.chip, "objdump"):
        code = old.functions(), new.functions()
        other = {n for n in code[0] if n in code[1] and a.get(n) == b.get(n) and code[0][n] != code[1][n]}
        if new.chip in ("esp32", "esp32-s3"):
            other = {n for n in other if not all(x.size == y.size and old.same_bytes(x, new, y) for x, y in zip(symbols[0][n], symbols[1][n]))}
        numbers = {n for n in other if [re.sub(NUMBER, "N", line) for line in code[0][n]] == [re.sub(NUMBER, "N", line) for line in code[1][n]]}
        listed("Same size, other instructions", other - numbers, 40, new)
        listed("Same instructions, other numbers" + (" (on an AVR mostly addresses that have moved)" if new.chip == "avr" else ""), numbers, 40, new)
        if other:
            print("See one of them with: elf.py diff OLD NEW FUNCTION")
    one = lambda by, n: by[n][0] if len(by.get(n, ())) == 1 and by[n][0].kind == VARIABLE else None
    pairs = {n: (one(symbols[0], n), one(symbols[1], n)) for n in symbols[0]}
    listed("Variables and constants with another start value", {n for n, (x, y) in pairs.items() if x and y and x.size == y.size and old.value(x) != new.value(y)}, 20, new)
    a, b = old.texts(), new.texts()
    listed("Texts that are gone", a - b, 10)
    listed("New texts", b - a, 10)


def diff_function(old, new, function):
    a, b = old.functions(), new.functions()
    raw = sorted({*a, *b})
    nice = dict(zip(new.readable(raw), raw))
    name = function if function in raw else nice.get(function) or next((r for n, r in nice.items() if re.split(r"[(<]", n)[0] == function), None)
    if name is None:
        sys.exit("Neither file has a function %s. Close: %s" % (function, ", ".join(difflib.get_close_matches(function, nice, 5, 0.4))))
    lines = list(difflib.unified_diff(a.get(name, []), b.get(name, []), "old", "new", lineterm="", n=3))
    print("\n".join(lines[:190]) or "The code of %s is the same." % function)
    if lines and new.chip in ("esp32", "esp32-s3"):
        print("Ignore lines that make no sense: objdump takes gaps between the instructions for code.")


def at(elf, addresses):
    numbers = [int(a, 16) for a in addresses]
    finder = tool(elf.chip, "addr2line")
    for a in numbers:
        s, section = elf.symbol_at(a & ~1 if elf.chip == "arm" else a), elf.section_at(a)
        what = "%s + %d of %d bytes, in %s" % (elf.readable([s.name])[0], a - s.address, s.size, s.section.name) if s else "in %s, without a name" % section.name if section else "not part of this program: boot ROM, a peripheral, free memory or a wild pointer"
        print("0x%08x  %s" % (a, what))
        line = finder and subprocess.run([finder, "-pfiaC", "-e", str(elf.path), hex(a)], stdout=subprocess.PIPE, text=True, errors="replace").stdout.strip().split(": ", 1)[-1]
        if line and not line.startswith("??"):
            print("            " + line.replace("\n", "\n            "))


def after_call(elf, address):
    """Is this a return address? Then the instruction before it is a call."""
    thumb = elf.chip == "arm"
    if thumb and not address & 1 or not elf.section_at(address) or elf.section_at(address).flags & WRITE:
        return False
    raw = elf.read((address & ~1) - 4, 4)
    if len(raw) < 4:
        return False
    whole, first, second = int.from_bytes(raw, "little"), int.from_bytes(raw[:2], "little"), int.from_bytes(raw[2:], "little")
    if thumb:                                       # bl, blx register
        return first & 0xF800 == 0xF000 and second & 0xD000 == 0xD000 or second & 0xFF87 == 0x4780
    return whole & 0xFFF in (0x0EF, 0x0E7) or second & 0xE003 == 0x2001 or second & 0xF07F == 0x9002 and second & 0xF80 != 0      # jal, jalr, c.jal, c.jalr


def stack(elf, path):
    """A crashed ESP32-C3 or C6 prints its registers and a piece of the stack. Each function that waits for another one has left the address
    there at which it goes on, and the compiler has written down where."""
    text = path.read_text(errors="replace")
    if elf.chip in ("esp32", "esp32-s3", "avr"):
        sys.exit("The %s has its return addresses in another form. An ESP32 or S3 prints a line Backtrace: give its addresses to elf.py at." % elf.chip)
    calls, sure = way_back(unwind_table(elf.path), text, lambda address: after_call(elf, address))
    if not calls:
        sys.exit("%s has no stack memory: lines such as 3fc978f0: 0x00000000 0x42002b84" % path)
    finder = need(elf.chip, "addr2line")
    rows = subprocess.run([finder, "-pfiaC", "-e", str(elf.path), *map(hex, calls[:25])], stdout=subprocess.PIPE, text=True, errors="replace").stdout.splitlines()
    print("The crash first, then who called it. possibly: a guess from what is in the registers and on the stack. It can be a leftover of an earlier call.")
    count = 0
    for r in rows:
        count += r.startswith("0x")                 # the others are (inlined by), and belong to the address above
        if "?? " not in r:
            print(("possibly " if count > sure else "") + re.sub(r"^0x[0-9a-f]+: ", "", r).lstrip())


def why(path, name):
    """The first part of a map file says for each library member who asked for it. Follow that back to your own code."""
    text = path.read_text(errors="replace")
    if "Archive member included" not in text:
        sys.exit("%s is not a map file of the GNU linker. Get one with the linker option -Wl,-Map=firmware.map" % path)
    part = text.split("Archive member included", 1)[1].split("\n\n", 2)[1]
    asked = {m[1]: (m[2], m[3]) for m in re.finditer(r"^(\S.*?)\s+(\S.*?) \((\S+)\)$", part, re.M)}
    member = next((m for m, (_, symbol) in asked.items() if symbol == name), None)
    kept = text.split("Linker script and memory map")[-1]           # before that come the parts that were thrown away
    for pattern in (r"%s(?:\.\w+)*", r"\S*%s\S*"):                   # the exact name, then as a part of a C++ name
        placed = re.search(r"^ \.\S*?\." + pattern % re.escape(name) + r"\s+0x[0-9a-f]+\s+0x[0-9a-f]+ (.+)$", kept, re.M)
        member = member or placed and placed[1].strip()
    member = member or next((m for m in asked if name in m), None)
    if member is None:
        sys.exit("The map file has no %s. Was it removed because nobody uses it?" % name)
    file = lambda p: re.sub(r".*[/\\]", "", p)
    print("%s is in %s" % (name, file(member)))
    while member in asked:
        by, symbol = asked.pop(member)
        print("  which is there because %s uses %s" % (file(by), symbol))
        member = by


def main(args):
    how = {"size": (2, 2, "FILE"), "big": (2, 3, "FILE [WORD]"), "diff": (3, 4, "OLD NEW [FUNCTION]"), "at": (3, 99, "FILE ADDRESS..."), "stack": (3, 3, "FILE TEXTFILE"), "why": (3, 3, "MAP NAME")}
    if not args or args[0] not in how:
        usage(__doc__, args and "There is no %r. There are: %s" % (args[0], ", ".join(how)))
    if not how[args[0]][0] <= len(args) <= how[args[0]][1]:
        usage(__doc__, "It is called like this: elf.py %s %s" % (args[0], how[args[0]][2]))
    if args[0] == "why":
        return why(file_path(args[1]), args[2])
    elf = Elf(elf_path(args[1]))
    if args[0] == "diff":
        return diff(elf, Elf(elf_path(args[2])), *args[3:])
    if args[0] == "at":
        return at(elf, args[2:])
    if args[0] == "stack":
        return stack(elf, file_path(args[2]))
    {"size": size, "big": big}[args[0]](elf, *args[2:])


if __name__ == "__main__":
    main(sys.argv[1:])
