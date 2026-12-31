"""The text of a PDF, laid out in lines, without any other program. Most Macs and Windows PCs have no pdftotext.

It reads what browsers, Word, LibreOffice and shop systems write: compressed streams, object streams, fonts with a ToUnicode
table or a plain Latin encoding. It can't read scans, files with a password, or fonts that don't say what their glyphs mean.

Copyright (c) 2026 Keven Crick. SPDX-License-Identifier: MIT"""
from __future__ import annotations

import base64
import re
import zlib

LIMIT = 64 << 20        # unpacked bytes in all
PAGES = 60
TOKEN = re.compile(rb"(?:[\s\0]|%[^\r\n]*)*(<<|>>|[\[\](]|<[0-9A-Fa-f\s]*>|/[^\s\0<>\[\]()/%{}]*|\d+\s+\d+\s+R\b|[^\s\0<>\[\]()/%]+|.)", re.S)
ESCAPES = {b"n": b"\n", b"r": b"\r", b"t": b"\t", b"b": b"\b", b"f": b"\f"}


class Unreadable(Exception):
    """Has the reason, for the user."""


class Ref(int):
    """12 0 R"""


class Op(bytes):
    """A word that is not a value: Tj, stream, true"""


def value(data, at):
    """The value at this place -> (value, where it ends). Names are str with their slash, strings are bytes."""
    m = TOKEN.match(data, at)
    if not m:
        return None, len(data)
    word, at = m[1], m.end()
    if word == b"<<" or word == b"[":
        items = []
        while True:
            v, at = value(data, at)
            if v is None or isinstance(v, Op) and v in (b">>", b"]"):
                break
            items.append(v)
        return (items if word == b"[" else {k: v for k, v in zip(items[::2], items[1::2]) if isinstance(k, str)}), at
    if word == b"(":
        return string(data, at)
    if word[:1] == b"<" and word != b"<":
        digits = re.sub(rb"\s", b"", word[1:-1])
        return bytes.fromhex((digits + b"0" * (len(digits) % 2)).decode()), at
    if word[:1] == b"/":
        return word.decode("latin-1"), at
    if word[-1:] == b"R" and b" " in word.replace(b"\n", b" "):
        return Ref(word.split()[0]), at
    try:
        return float(word), at
    except ValueError:
        return Op(word), at


def string(data, at):
    out, depth = [], 1
    for m in re.compile(rb"([^()\\]+)|([()])|\\([0-7]{1,3}|\r\n|.)", re.S).finditer(data, at):
        if m[1]:
            out.append(m[1])
        elif m[2]:
            depth += 1 if m[2] == b"(" else -1
            if not depth:
                return b"".join(out), m.end()
            out.append(m[2])
        elif m[3][:1].isdigit():
            out.append(bytes([int(m[3], 8) & 255]))
        elif m[3] not in (b"\n", b"\r", b"\r\n"):          # a backslash at the end of a line only continues it
            out.append(ESCAPES.get(m[3], m[3]))
    return b"".join(out), len(data)


def times(a, b):
    """Two PDF matrices: first a, then b."""
    return (a[0] * b[0] + a[1] * b[2], a[0] * b[1] + a[1] * b[3], a[2] * b[0] + a[3] * b[2], a[2] * b[1] + a[3] * b[3],
            a[4] * b[0] + a[5] * b[2] + b[4], a[4] * b[1] + a[5] * b[3] + b[5])


class Font:
    def __init__(self, pdf, font):
        self.names, self.wide = {}, font.get("/Subtype") == "/Type0"
        inner = pdf.get((pdf.get(font.get("/DescendantFonts")) or [{}])[0]) if self.wide else font
        self.default = pdf.get(inner.get("/DW"), 1000.0) if self.wide else 500.0
        self.widths = {}
        if self.wide:
            w, i = [pdf.get(x) for x in pdf.get(inner.get("/W")) or []], 0
            while i + 1 < len(w):                           # 3 [500 600]  or  3 9 500
                if isinstance(w[i + 1], list):
                    self.widths.update((int(w[i]) + n, pdf.get(x)) for n, x in enumerate(w[i + 1]))
                    i += 2
                else:
                    self.widths.update((c, w[i + 2]) for c in pdf.letters(int(w[i]), int(w[i + 1])))
                    i += 3
        else:
            first = int(pdf.get(font.get("/FirstChar"), 0))
            self.widths = {first + n: pdf.get(x) for n, x in enumerate(pdf.get(font.get("/Widths")) or [])}
        if "/ToUnicode" in font:
            self.read_names(pdf, pdf.stream(font["/ToUnicode"]))

    def read_names(self, pdf, table):
        for kind, body in re.findall(rb"beginbf(char|range)(.*?)endbf", table, re.S):
            items, at = [], 0
            while at < len(body):
                v, at = value(body, at)
                if isinstance(v, (bytes, list)) and not isinstance(v, Op):
                    items.append(v)
            step = 2 if kind == b"char" else 3
            for entry in zip(*[iter(items)] * step):
                low, high, to = int.from_bytes(entry[0], "big"), int.from_bytes(entry[-2], "big"), entry[-1]
                for n in range(len(pdf.letters(low, high))):
                    if isinstance(to, list):
                        text = to[n] if n < len(to) else b""
                    else:
                        text = to[:-2] + (int.from_bytes(to[-2:], "big") + n & 65535).to_bytes(2, "big")
                    self.names[low + n] = text.decode("utf-16-be", "replace")

    def show(self, data):
        """-> [(text, width in 1/1000 of the size, is it a one-byte space)]"""
        codes = [int.from_bytes(data[i:i + 2], "big") for i in range(0, len(data) - 1, 2)] if self.wide else data
        for code in codes:
            text = self.names.get(code)
            if text is None:
                text = "" if self.wide else bytes([code]).decode("cp1252", "replace")
            yield text, self.widths.get(code, self.default) or 0, code == 32 and not self.wide


class Pdf:
    def __init__(self, data):
        self.data, self.left, self.seen, self.packed, self.fonts, self.named = data, LIMIT, {}, {}, {}, 0
        self.places = {int(m[1]): m.end() for m in re.finditer(rb"(?<!\d)(\d{1,8})\s+\d{1,5}\s+obj\b", data)}
        if re.search(rb"/Encrypt\s+\d+\s+\d+\s+R|/Encrypt\s*<<", data):
            raise Unreadable("This PDF is protected.")
        for n in [n for n, at in self.places.items() if b"/ObjStm" in re.split(b"stream|endobj", data[at:at + 400])[0]]:       # of a small object the next one is that near, too
            head = self.get(Ref(n))
            body, first = self.stream(Ref(n)), int(self.get(head["/First"]))
            numbers = [int(x) for x in body[:first].split()]
            for number, at in zip(numbers[::2], numbers[1::2]):
                self.packed[number] = (body, first + at)

    def get(self, v, default=None):
        """Follows a reference."""
        for _ in range(8):
            if not isinstance(v, Ref):
                return default if v is None else v
            if v not in self.seen:
                where = self.packed.get(v) or ((self.data, self.places[v]) if v in self.places else None)
                self.seen[v] = value(*where)[0] if where else None
            v = self.seen[v]
        return default

    def font(self, entry):
        """A font is the same on every page, so it is read once."""
        key, font = entry if isinstance(entry, Ref) else None, self.get(entry)
        if key is None or key not in self.fonts:
            self.fonts[key] = Font(self, font) if isinstance(font, dict) else None
        return self.fonts[key]

    def letters(self, low, high):
        """The letters from low to high. A few bytes can name millions of them, so all fonts together have a limit."""
        self.named += max(0, high - low)
        if self.named > 1 << 21:
            raise Unreadable("This PDF has a damaged font.")
        return range(low, high + 1)

    def stream(self, ref):
        head = self.get(ref)
        if not isinstance(head, dict) or ref not in self.places:
            return b""
        _, at = value(self.data, self.places[ref])
        m = re.compile(rb"\s*stream\r?\n?").match(self.data, at)
        if not m:
            return b""
        length = self.get(head.get("/Length"))
        end = m.end() + int(length) if isinstance(length, float) else -1
        if end < 0 or not re.compile(rb"\s*endstream").match(self.data, end):
            end = self.data.find(b"endstream", m.end())
        raw, filters = self.data[m.end():end], self.get(head.get("/Filter"))
        for f in filters if isinstance(filters, list) else [filters] if filters else []:
            if f in ("/FlateDecode", "/Fl"):
                raw = zlib.decompressobj().decompress(raw, self.left + 1)
                self.left -= len(raw)
                if self.left < 0:
                    raise Unreadable("This PDF unpacks to more than %d MB." % (LIMIT >> 20))
            elif f in ("/ASCII85Decode", "/A85"):
                raw = base64.a85decode(re.sub(rb"\s|~>.*", b"", raw, flags=re.S))
            else:
                return b""
        return raw

    def pages(self):
        """In reading order -> (page, its resources)"""
        numbers = [*self.places, *self.packed]
        root = next((o for o in map(self.get, map(Ref, numbers)) if isinstance(o, dict) and o.get("/Type") == "/Catalog"), {})
        todo, seen = [(root.get("/Pages"), {})], set()
        while todo:
            ref, resources = todo.pop()
            node = self.get(ref)
            if not isinstance(node, dict) or ref in seen:
                continue
            seen.add(ref)
            resources = self.get(node.get("/Resources")) or resources
            if "/Kids" in node:
                todo += [(kid, resources) for kid in reversed(self.get(node["/Kids"]) or [])]
            else:
                yield node, resources

    def chunks(self, program, resources, base=(1, 0, 0, 1, 0, 0), depth=0):
        """Runs the drawing program of a page -> [(y, x, x at its end, size, text)]"""
        matrix, saved, args, at = base, [], [], 0
        font, size, spacing, word, scale, leading = None, 1.0, 0.0, 0.0, 1.0, 0.0
        text = line = (1, 0, 0, 1, 0, 0)
        while at < len(program):
            v, at = value(program, at)
            if not isinstance(v, Op):
                args.append(v)
                continue
            n = [a for a in args if isinstance(a, float)]
            if v == b"q":
                saved.append((matrix, font, size, spacing, word, scale, leading))
            elif v == b"Q" and saved:
                matrix, font, size, spacing, word, scale, leading = saved.pop()
            elif v == b"cm" and len(n) == 6:
                matrix = times(n, matrix)
            elif v == b"BT":
                text = line = (1, 0, 0, 1, 0, 0)
            elif v == b"Tf" and len(args) == 2:
                name, size = args
                font = self.font((self.get(resources.get("/Font")) or {}).get(name))
            elif v == b"Tm" and len(n) == 6:
                text = line = tuple(n)
            elif v in (b"Td", b"TD") and len(n) == 2:
                text = line = times((1, 0, 0, 1, *n), line)
                leading = -n[1] if v == b"TD" else leading
            elif v == b"TL" and n:
                leading = n[0]
            elif v == b"Tc" and n:
                spacing = n[0]
            elif v == b"Tw" and n:
                word = n[0]
            elif v == b"Tz" and n:
                scale = n[0] / 100
            elif v == b"ID":                                # a picture between the commands
                end = re.compile(rb"\sEI\s").search(program, at)
                at = end.end() if end else len(program)
            elif v == b"Do" and args and depth < 4:
                ref = (self.get(resources.get("/XObject")) or {}).get(args[0])
                form = self.get(ref)
                if isinstance(form, dict) and form.get("/Subtype") == "/Form":
                    inner = times(self.get(form.get("/Matrix")) or (1, 0, 0, 1, 0, 0), matrix)
                    yield from self.chunks(self.stream(ref), self.get(form.get("/Resources")) or resources, inner, depth + 1)
            elif v in (b"T*", b"'", b'"'):
                text = line = times((1, 0, 0, 1, 0, -leading), line)
            if v in (b"Tj", b"TJ", b"'", b'"') and args and font:
                for piece in args[-1] if isinstance(args[-1], list) else [args[-1]]:
                    if isinstance(piece, float):
                        text = times((1, 0, 0, 1, -piece / 1000 * size * scale, 0), text)
                    elif isinstance(piece, bytes):
                        start, letters, moved = times(text, matrix), [], 0.0
                        for letter, width, space in font.show(piece):
                            letters.append(letter)
                            moved += (width / 1000 * size + spacing + (word if space else 0)) * scale
                        text = times((1, 0, 0, 1, moved, 0), text)
                        end = times(text, matrix)
                        height = abs(size) * (start[2] ** 2 + start[3] ** 2) ** 0.5
                        yield start[5], start[4], end[4], height or 1.0, "".join(letters)
            args = []


def lines(chunks):
    """Puts what stands at the same height into one line, left to right. Columns stand below each other, as on the page, with
    two or more spaces between them."""
    chunks, rows = sorted((c for c in chunks if c[4]), key=lambda c: -c[0]), []
    for y, x, end, size, text in chunks:
        if rows and abs(rows[-1][0] - y) < 0.4 * size:
            rows[-1][1].append((x, end, size, text))
        else:
            rows.append((y, [(x, end, size, text)]))
    widths = sorted((end - x) / len(text) for _, x, end, _, text in chunks if end > x)
    letter, left = widths[len(widths) // 2] if widths else 5, min((c[1] for c in chunks), default=0)
    for _, row in rows:
        out, last = "", None
        for x, end, size, text in sorted(row):
            gap = 9 if last is None else (x - last) / size
            if gap > 0.9:
                out = (out + "  " if out else "").ljust(min(int((x - left) / letter), 400))
            elif gap > 0.12 and not out.endswith(" ") and text[:1] != " ":
                out += " "
            out += text
            last = max(end, last or end)
        yield out.rstrip()


def read(data):
    """-> the text, one line per printed line, pages apart by an empty line"""
    pdf, pages = Pdf(data), []
    for page, resources in pdf.pages():
        contents = pdf.get(page.get("/Contents"))
        parts = contents if isinstance(contents, list) else [page.get("/Contents")]
        program = b"\n".join(pdf.stream(p) for p in parts if isinstance(p, Ref))
        pages.append("\n".join(lines(pdf.chunks(program, resources))))
        if len(pages) == PAGES:
            break
    return "\n\n".join(pages).strip("\n")
