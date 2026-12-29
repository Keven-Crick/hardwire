"""Works out what was said on a bus, from a recording of its lines.

    bus.py look FILE                              what each line does, and which bus this could be
    bus.py uart FILE LINE [BAUD] [8N1]            serial port. Without BAUD it is worked out
    bus.py i2c FILE SCL SDA
    bus.py spi FILE SCK MOSI [MISO] [CS]          write - for a line you don't have. mode=0 to 3 at the end, if the guess is wrong
    bus.py can FILE RX [BITRATE]                  the RX line between the CAN transceiver and the chip
    bus.py sdio FILE CLK CMD                      commands to an SD card or SDIO chip
    bus.py pulses FILE LINE                       the length of every pulse, for a protocol that is none of these

FILE is a recording of the sniffer sketch (project.py new sniffer FOLDER), or a .csv or .vcd file of a logic analyzer. A LINE is a GPIO
number or a name from the file. With from=SECONDS and to=SECONDS at the end you get only that part.

Copyright (c) 2026 Keven Crick. SPDX-License-Identifier: MIT"""
import bisect
import collections
import csv
import itertools
import re
import struct
import sys

from tools import file_path, usage

MOST = 150                                          # lines of output
BAUDS = (300, 600, 1200, 2400, 4800, 9600, 14400, 19200, 28800, 31250, 38400, 57600, 74880, 100000, 115200, 230400, 250000, 460800, 500000, 921600, 1000000, 1500000, 2000000, 3000000)
CAN_RATES = (1000000, 800000, 500000, 250000, 125000, 100000, 83333, 50000, 33333, 20000, 10000)


class Line:
    """One wire: its level at the start, and the times at which it changed, in seconds."""

    def __init__(self, name, first):
        self.name, self.first, self.times = name, first, []

    def level(self, t):
        return self.first ^ bisect.bisect_right(self.times, t) & 1

    def after(self, i):
        """The level from change number i on"""
        return self.first ^ (i + 1) & 1

    def edges(self, to):
        """The times at which it went to this level"""
        return self.times[0 if self.first != to else 1::2]

    def pulses(self):
        """-> [(start, length, level)]"""
        return [(a, b - a, self.after(i)) for i, (a, b) in enumerate(zip(self.times, self.times[1:]))]


# reading recordings -> ({name: Line}, seconds from the first to the last change, time between two looks or 0)

def read(path, start, end):
    data = path.read_bytes()
    if b"SNIFF first=" in data:
        rows, look = sniffer(data)
    elif b"$enddefinitions" in data:
        rows, look = vcd(data.decode(errors="replace")), 0
    else:
        rows, look = table(data.decode(errors="replace"))
    names = next(rows)
    lines = {}
    for t, levels in rows:
        if t > end:
            break
        for name, level in zip(names, levels):
            line = lines.get(name)
            if line is None or t < start:
                lines[name] = Line(name, level)
            elif line.first ^ len(line.times) & 1 != level:
                line.times.append(t)
    if not lines:
        sys.exit("There is nothing in this recording.")
    changes = [t for line in lines.values() for t in line.times]
    return lines, (min(changes), max(changes)) if changes else (0, 0), look


def sniffer(data):
    head = re.search(rb"SNIFF first=(\d+) count=(\d+) hz=(\d+) look_ns=(\d+) events=(\d+) full=(\d)\r?\n", data)
    first, count, hz, look, events, full = map(int, head.groups())
    if not events:
        sys.exit("Nothing changed on GPIO%d to %d while the sniffer waited. Is the ground connected, and is there traffic?" % (first, first + count - 1))
    raw = data[head.end():head.end() + 4 * events + 4]
    if len(raw) < 4 * events + 4:
        sys.exit("The recording is cut off: %d of %d changes arrived. Give monitor more seconds, and until SNIFF-END." % (max(0, len(raw) // 4 - 1), events))
    if full:
        print("The memory of the sniffer was full, so the recording ends early. Record fewer lines or a shorter time.")

    def rows():
        yield [str(first + i) for i in range(count)]
        t = 0
        for word, in struct.iter_unpack("<I", raw):
            t += word >> 8
            yield t / hz, [word >> i & 1 for i in range(count)]
    return rows(), look / 1e9


def vcd(text):
    unit = re.search(r"\$timescale\s+(\d+)\s*([munpf]?s)", text)
    unit = int(unit[1]) * {"s": 1, "ms": 1e-3, "us": 1e-6, "ns": 1e-9, "ps": 1e-12, "fs": 1e-15}[unit[2]]
    names = dict(re.findall(r"\$var\s+\w+\s+1\s+(\S+)\s+(\S+)", text))
    yield list(names.values())
    levels, t = dict.fromkeys(names, 0), 0
    for word in text.split("$enddefinitions", 1)[1].split():
        if word[0] == "#":
            yield t * unit, list(levels.values())
            t = int(word[1:])
        elif word[0] in "01" and word[1:] in levels:
            levels[word[1:]] = int(word[0])
    yield t * unit, list(levels.values())


def table(text):
    """CSV of a logic analyzer: a column with the time in seconds, or a comment with the sample rate"""
    rate = re.search(r"samplerate:?\s*([\d.]+)\s*([kmg]?)hz", text, re.I)
    rate = float(rate[1]) * {"": 1, "k": 1e3, "m": 1e6, "g": 1e9}[rate[2].lower()] if rate else None
    rows = [r for r in csv.reader(x for x in text.splitlines() if x.strip() and x[0] not in ";#")]
    head = [c.strip() for c in rows[0]] if rows else []
    if not head or all(re.fullmatch(r"-?[\d.e+-]+", c) for c in head):
        sys.exit("The first line of a .csv file has to name its columns.")
    timed = "time" in head[0].lower()
    if not timed and not rate:
        sys.exit("This .csv file has neither a column with the time nor a comment with the sample rate.")

    def out():
        yield head[timed:]
        for i, r in enumerate(rows[1:]):
            yield (float(r[0]) if timed else i / rate), [int(float(c) > 0.5) for c in r[timed:]]
    return out(), 0 if timed else 1 / rate


# Decoders -> (lines of text, how many things were right, how many were wrong)

def baud_of(line):
    """The lowest usual speed at which all short pulses are whole numbers of bits, and the shortest is one bit, unless there are only a few"""
    short = sorted(n for _, n, _ in line.pulses())
    short = [n for n in short if n < 11.5 * short[0]][:2000] if short else []
    for baud in BAUDS:
        near = [abs(n * baud - round(n * baud)) < 0.2 and round(n * baud) > 0 for n in short if n * baud < 9.6]
        if near and len(near) > 0.6 * len(short) and sum(near) > 0.93 * len(near) and (len(short) < 16 or short[len(short) // 50] * baud < 1.5):
            return baud
    return round(1 / short[len(short) // 50]) if short else 0


def uart(line, baud=None, form="8N1"):
    normal = uart_bytes(line, baud, form)
    if normal[2] <= normal[1] / 10:
        return normal
    turned = Line(line.name, 1 - line.first)        # RS-232 without a level converter, and S.BUS, are low when idle
    turned.times = line.times
    other = uart_bytes(turned, baud, form)
    if other[2] > other[1] / 10:
        return normal
    other[0][0] += ". The line is inverted: low when idle"
    return other


def uart_bytes(line, baud, form):
    baud = int(baud or baud_of(line))
    if not baud:
        return [], 0, 1
    bits, parity, bit = int(form[0]), form[1].upper(), 1 / baud
    out, good, bad, free = [], 0, 0, -1
    group, last = [], -1
    for t in line.edges(0):
        if t < free:
            continue
        at = [line.level(t + (i + 0.5) * bit) for i in range(bits + 2 + (parity != "N"))]
        if at[0]:                                   # too short for a start bit
            continue
        value, free = sum(b << i for i, b in enumerate(at[1:1 + bits])), t + (len(at) - 0.5) * bit
        right = at[-1] == 1 and (parity == "N" or sum(at[1:-1]) & 1 == (parity == "O"))
        good, bad = good + right, bad + (not right)
        if group and (t - last > 20 * bit or len(group) == 32):
            out.append(texted(*group))
            group = []
        group.append((t, value, right))
        last = free
    if group:
        out.append(texted(*group))
    return ["%d baud, %s: %d bytes, %d with a wrong %s bit" % (baud, form.upper(), good + bad, bad, "stop" if parity == "N" else "stop or parity")] + out, good, bad


def texted(*group):
    data = bytes(v & 0xFF for _, v, _ in group)
    return "%11.6f  %s  %s" % (group[0][0], " ".join("%02x%s" % (v, "" if right else "!") for _, v, right in group), "".join(chr(b) if 32 <= b < 127 else "." for b in data))


def i2c(scl, sda):
    # at the same moment: data moves before the clock goes up, and after it went down
    events = sorted([(t, 1 if scl.after(i) else -1, "clock", scl.after(i)) for i, t in enumerate(scl.times)] + [(t, 0, "data", sda.after(i)) for i, t in enumerate(sda.times)])
    clock, data, bits, words, began = scl.first, sda.first, None, [], 0
    out, good, bad = [], 0, 0

    def finish(how):
        nonlocal good, bad
        if bits is None or not (words or len(bits) > 1):
            return
        good, bad = good + len(words), bad + (len(bits) > 1)
        head = "%11.6f  " % began
        if words:
            address, ack = words[0]
            rest = " ".join("%02x" % v for v, _ in words[1:])
            silent = "" if ack else "   no answer"
            refused = [i for i, (_, a) in enumerate(words[1:], 1) if not a]
            if refused and not address & 1:
                silent = "   byte %d was refused" % refused[0]
            out.append(head + "%s 0x%02x: %s%s%s" % ("read " if address & 1 else "write", address >> 1, rest, silent, how))
        else:
            out.append(head + "%d bits without a whole byte" % len(bits))
    for t, _, which, level in events:
        if which == "clock":
            clock = level
            if level and bits is not None:
                bits.append(data)
                if len(bits) == 9:
                    words.append((int("".join(map(str, bits[:8])), 2), not bits[8]))
                    bits = []
        else:
            data = level
            if clock:                               # data moves while the clock is high: start or stop
                finish("" if level else " ...")
                bits, words, began = (None if level else []), [], t
    finish("   the recording ends here")
    return out, good, bad


def spi_mode(sck, data, idle):
    """Data moves right after one kind of clock edge, and is read at the other one."""
    late = collections.Counter()
    for line in data:
        for t in line.times:
            i = bisect.bisect_right(sck.times, t) - 1
            if i >= 0:
                late[sck.after(i)] += 1
    moves_after_rise = late[1] > late[0]
    return 2 * idle + (moves_after_rise != bool(idle))


def idle_level(line, span):
    """The level that it has most of the time"""
    ends = [span[0], *line.times, span[1]]
    return int(sum(b - a for a, b in zip(ends[line.first ^ 1::2], ends[(line.first ^ 1) + 1::2])) > (span[1] - span[0]) / 2)


def spi(sck, mosi=None, miso=None, cs=None, mode=None):
    data = [d for d in (mosi, miso) if d]
    gaps = sorted(b - a for a, b in zip(sck.times, sck.times[1:]))
    if not data or not gaps:
        return [], 0, 1
    pause = 12 * gaps[len(gaps) // 2]
    longest = max(sck.pulses(), key=lambda p: p[1])
    idle = longest[2] if longest[1] > pause else sck.first      # the level of the clock in the longest pause
    mode = spi_mode(sck, data, idle) if mode is None else int(mode)
    reads = sck.edges(1 if mode in (0, 3) else 0)
    out, good, bad = [], 0, 0
    selected = [t for t in cs.times] if cs else []
    group, last = [], None
    for t in itertools.chain(reads, [None]):
        if t is None or group and (t - last > pause or bisect.bisect_right(selected, t) != bisect.bisect_right(selected, last)):
            if group:
                n, words = len(group) & ~7, []
                for d in data:
                    values = [d.level(x - 1e-9) for x in group]
                    words.append("%s %s" % ("MOSI" if d is mosi else "MISO", " ".join("%02x" % int("".join(map(str, values[i:i + 8])), 2) for i in range(0, n, 8))))
                out += ["%11.6f  %s%s%s" % (group[0] if not i else 0, w, "  and %d more bits" % (len(group) - n) if len(group) > n else "", "   CS is off" if cs and cs.level(group[0]) else "") for i, w in enumerate(words)]
                if len(words) > 1:
                    out[-1] = " " * 13 + out[-1][13:]
                good, bad = good + n // 8, bad + (len(group) > n)
            group = []
        if t is not None and not (cs and cs.level(t)):
            group.append(t)
            last = t
    return ["Mode %d (clock %s when idle, data read at the %s edge), about %s" % (mode, "high" if mode > 1 else "low", "rising" if mode in (0, 3) else "falling", frequency(1 / (2 * gaps[len(gaps) // 2])))] + out, good, bad


def can_frames(line, rate):
    """-> [(time, text, whether the check sum is right)]"""
    bit, frames, free = 1 / rate, [], -1
    for i, t in enumerate(line.times):
        if t < free or line.after(i) or i and t - line.times[i - 1] < 6.5 * bit:       # a frame starts with a 0 after at least 7 ones
            continue
        bits, k = [], i
        while k < len(line.times) and len(bits) < 160:
            end = line.times[k + 1] if k + 1 < len(line.times) else line.times[k] + 11 * bit
            n = round((end - line.times[k]) / bit)
            bits += [line.after(k)] * min(n, 11)
            k += 1
            if n > 6:                               # more than 5 equal bits: the end of the frame, or an error
                break
        free = t + (len(bits) - 4) * bit
        plain, run, before = [], 0, None
        for b in bits:
            if run < 5:
                run = run + 1 if b == before else 1
                plain.append(b)
            else:                                   # after 5 equal bits the sender puts in one of the other kind
                run = 1
                if b == before:
                    plain.append(None)
            before = b
        frames.append((t, *can_frame(plain)))
    return frames


def can_frame(b):
    number = lambda at, n: int("".join(map(str, b[at:at + n])), 2)
    if None in b[:19]:
        return "bits that don't fit CAN", False
    try:
        long = b[13]
        at = 32 if long else 12                     # where RTR is
        address = number(1, 11) << 18 | number(14, 18) if long else number(1, 11)
        remote, fd = b[at], b[at + 1 if long else at + 2]
        if fd:
            return "0x%0*x  CAN FD, which this script can't read" % (8 if long else 3, address), False
        n = min(number(at + 3, 4), 8)
        body = at + 7
        data = [] if remote else [number(body + 8 * i, 8) for i in range(n)]
        end, crc = body + 8 * len(data), 0
        for x in b[:end]:
            crc = (crc << 1 ^ (0x4599 if x ^ crc >> 14 & 1 else 0)) & 0x7FFF
        right = crc == number(end, 15)
    except (IndexError, TypeError, ValueError):
        return "a frame that was cut off", False
    return "0x%0*x  %s%s" % (8 if long else 3, address, "asks for %d bytes" % n if remote else "[%d] %s" % (n, " ".join("%02x" % v for v in data)), "" if right else "   wrong check sum"), right


def can(line, rate=None):
    best = max(([int(rate)] if rate else CAN_RATES), key=lambda r: sum(f[2] for f in can_frames(line, r)))
    frames = can_frames(line, best)
    good = sum(f[2] for f in frames)
    return ["%d bit/s: %d frames with the right check sum, %d without" % (best, good, len(frames) - good)] + ["%11.6f  %s" % f[:2] for f in frames], good, len(frames) - good


def sdio(clk, cmd):
    reads = clk.edges(1)
    bits, out, good, bad, i, asked = [cmd.level(t - 1e-9) for t in reads], [], 0, 0, 0, None
    while i + 48 <= len(bits):
        if bits[i]:
            i += 1
            continue
        size = 136 if asked in (2, 9, 10) and not bits[i + 1] else 48
        part = bits[i:i + size]
        value, crc = int("".join(map(str, part)), 2) if len(part) == size else 0, 0
        for b in part[:40] if size == 48 else part[8:128]:
            crc = (crc << 1 ^ (0x09 if b ^ crc >> 6 & 1 else 0)) & 0x7F
        number, argument = value >> size - 8 & 63, value >> 8 & 0xFFFFFFFF
        unchecked = number == 63 and not part[1]    # some answers have ones in place of the check sum
        if len(part) < size or not part[-1] or not (unchecked or crc == value >> 1 & 127):
            bad += 1
            i += 1
            continue
        good += 1
        if part[1]:
            asked = number
            out.append("%11.6f  CMD%d 0x%08x%s" % (reads[i], number, argument, sdio_meaning(number, argument)))
        else:
            out.append("%11.6f    answer %s" % (reads[i], "%030x" % (value >> 8 & (1 << 120) - 1) if size == 136 else "0x%08x" % argument))
        i += size
    return out, good, bad


def sdio_meaning(number, a):
    if number == 52:
        return "   %s function %d, register 0x%05x%s" % ("write" if a >> 31 else "read", a >> 28 & 7, a >> 9 & 0x1FFFF, " = 0x%02x" % (a & 255) if a >> 31 else "")
    if number == 53:
        return "   %s function %d, from 0x%05x%s, %d %s" % ("write" if a >> 31 else "read", a >> 28 & 7, a >> 9 & 0x1FFFF, "" if a >> 26 & 1 else ", always the same address", a & 511 or 512, "blocks" if a >> 27 & 1 else "bytes")
    return {0: "   reset", 2: "   send your id", 3: "   send your address", 5: "   SDIO: which voltages?", 7: "   select card", 8: "   voltage check", 9: "   send your data sheet (CSD)", 17: "   read a block", 18: "   read blocks",
            24: "   write a block", 25: "   write blocks", 41: "   start up (ACMD41)", 55: "   the next one is an ACMD"}.get(number, "")


def pulses(line):
    """One row for each train of pulses, and which lengths there are"""
    every, rows, row = line.pulses(), [], []
    usual = sorted(n for _, n, _ in every)[len(every) // 2] if every else 0
    for start, n, level in every:
        row = row or ["%11.6f " % start]
        if n > 20 * usual or len(row) > 24:
            rows.append(" ".join(row) + ("  then %s %s" % ("high" if level else "low", duration(n)) if n > 20 * usual else ""))
            row = []
        if n <= 20 * usual:
            row = row or ["%11.6f " % start]
            row.append("%s%s" % ("H" if level else "L", duration(n).replace(" ", "")))
    if row:
        rows.append(" ".join(row))
    kinds = []
    for level in (1, 0):
        group = []
        for n in [*sorted(n for _, n, l in every if l == level), float("inf")]:
            if group and n > 1.25 * group[0]:
                kinds.append("%s %s x %d" % ("high" if level else "low", duration(sum(group) / len(group)), len(group)))
                group = []
            group.append(n)
    return ["Lengths: " + ", ".join(kinds[:16]) + (", and %d more" % (len(kinds) - 16) if len(kinds) > 16 else ""), *rows], 1, 0


def frequency(hz):
    return "%.3g MHz" % (hz / 1e6) if hz >= 1e6 else "%.3g kHz" % (hz / 1e3) if hz >= 1e3 else "%.3g Hz" % hz


def look(lines, span, step):
    print("%.6f seconds between the first and the last change%s" % (span[1] - span[0], ". The sniffer looked every %.0f ns, so it misses pulses shorter than that" % (step * 1e9) if step else ""))
    busy = []
    for line in lines.values():
        pulses = line.pulses()
        if len(pulses) < 2:
            print("%-10s %s" % (line.name, "changes once or twice" if line.times else "is always %s" % ("high" if line.first else "low")))
            continue
        busy.append(line)
        lengths, periods = sorted(n for _, n, _ in pulses), sorted(b - a for a, b in zip(line.edges(1), line.edges(1)[1:]))
        text = "%6d changes, %s when idle, shortest pulse %s" % (len(line.times), "high" if idle_level(line, span) else "low", duration(lengths[0]))
        if len(periods) > 5 and periods[-1] - periods[0] < 0.1 * periods[0] + 2 * step:
            duty = sum(n for _, n, level in pulses if level) / sum(lengths)
            text += ". Regular: %s, high for %.0f %% of the time" % (frequency(1 / periods[len(periods) // 2]), 100 * duty)
        print("%-10s %s" % (line.name, text))
        if step and lengths[0] < 5 * step:
            print("%-10s The sniffer needs about %s for each change, so some may be missing. Slow the bus down if you can." % ("", duration(3 * step)))
    found = []
    name = lambda *of: " ".join(x.name for x in of)
    for a, b in itertools.permutations(busy, 2):
        for kind, decoded in (("i2c", i2c(a, b)), ("sdio", sdio(a, b))):
            found.append((kind, name(a, b), decoded))
    for a in busy:
        found.append(("can", a.name, can(a)))
        short = min(n for _, n, _ in a.pulses())
        if all(any(1.6 < n / short < 9.6 for _, n, level in a.pulses() if level == which) for which in (0, 1)):       # else it is a clock, or codes the bits in the pauses
            tries = [(form, uart(a, None, form)) for form in ("8N1", "8E1", "8O1")]
            form, best = max(tries, key=lambda t: t[1][1] - 9 * t[1][2])
            found.append(("uart", a.name if form == "8N1" else "%s %d %s" % (a.name, baud_of(a), form), best))
    sure = [(kind, which, good, bad) for kind, which, (_, good, bad) in found if good > 1 and bad <= 0.05 * good]
    taken = {n for kind, which, *_ in sure if kind != "uart" for n in which.split()}
    sure = [s for s in sure if s[0] != "uart" or s[1].split()[0] not in taken]
    taken |= {s[1].split()[0] for s in sure}
    for a in (a for a in busy if a.name not in taken and len(a.times) >= 16):
        rest = [b for b in lines.values() if b is not a and b.times and b.name not in taken and len(b.times) <= len(a.times)]
        select = next((b for b in rest if len(b.times) < len(a.times) / 8 and all(b.level(t) == 0 for t in a.times)), None)
        data = [b for b in rest if b is not select][:2]
        _, good, bad = spi(a, *(data + [None, None])[:2], select)
        if data and good and bad <= 0.05 * good:
            sure.append(("spi", " ".join(x.name if x else "-" for x in (a, *(data + [None])[:2], select)), good, bad))
    print()
    for kind, which, good, bad in sorted(sure, key=lambda s: -s[2])[:6]:
        print("This fits %s: %d %s read%s. See it with: bus.py %s FILE %s" % (kind.upper(), good, {"can": "frames", "sdio": "commands and answers"}.get(kind, "bytes"), ", %d wrong" % bad if bad else "", kind, which))
    if not sure:
        print("This fits none of the buses that this script knows. Check the wiring, record longer, or look at the pulses: bus.py pulses FILE LINE")
    if any(s[0] == "spi" for s in sure):
        print("For SPI only the number of clock edges was checked. Which data line is MOSI and which is MISO can't be seen, so try both.")


def duration(s):
    return "%.3g ms" % (s * 1e3) if s >= 1e-3 else "%.3g us" % (s * 1e6) if s >= 1e-6 else "%.0f ns" % (s * 1e9)


def main(args):
    options = {k: float(v) for k, v in (a.split("=") for a in args if re.fullmatch(r"(from|to|mode)=[\d.]+", a))}
    args = [a for a in args if not re.fullmatch(r"(from|to|mode)=[\d.]+", a)]
    # name: (function, number of lines at least and at most, how to call it)
    how = {"look": (look, 0, 0, ""), "uart": (uart, 1, 1, "LINE [BAUD] [8N1]"), "i2c": (i2c, 2, 2, "SCL SDA"), "spi": (spi, 2, 4, "SCK MOSI [MISO] [CS]"), "can": (can, 1, 1, "RX [BITRATE]"), "sdio": (sdio, 2, 2, "CLK CMD"),
           "pulses": (pulses, 1, 1, "LINE")}
    if not args or args[0] not in how:
        usage(__doc__, args and "There is no %r. There are: %s" % (args[0], ", ".join(how)))
    do, least, most, form = how[args[0]]
    if len(args) < 2 + least:
        usage(__doc__, "It is called like this: bus.py %s FILE %s" % (args[0], form))
    lines, span, step = read(file_path(args[1]), options.pop("from", float("-inf")), options.pop("to", float("inf")))
    if do is look:
        return look(lines, span, step)
    wrong = [a for a in args[2:2 + most] if a != "-" and a not in lines]
    if wrong:
        sys.exit("This recording has no line %s. It has: %s" % (", ".join(wrong), ", ".join(lines)))
    out, good, bad = do(*(None if a == "-" else lines[a] for a in args[2:2 + most]), *args[2 + most:], **options)
    print("\n".join(out[:MOST]) or "Nothing that fits.")
    if len(out) > MOST:
        print("... and %d more lines. Give from=SECONDS to see them." % (len(out) - MOST))
    if bad > good / 10:
        print("%d of %d things were wrong, so the lines, the speed or the kind of bus may be wrong too. Try: bus.py look %s" % (bad, good + bad, args[1]))


if __name__ == "__main__":
    main(sys.argv[1:])
