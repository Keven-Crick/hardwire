"""Opens whatever file a user drops, and gives its tables and its text.

Nothing in a file is run or loaded from the web, and nothing is unpacked beyond LIMIT, because a small ZIP can hold terabytes. Files
can ask for too much in many other ways, so inventory.py lets this work in a process of its own, with a limit for its time and memory.

Copyright (c) 2026 Keven Crick. SPDX-License-Identifier: MIT"""
from __future__ import annotations

import csv
import dataclasses
import email
import email.policy
import html.parser
import io
import json
import os
import pathlib
import re
import shutil
import struct
import subprocess
import tempfile
import xml.etree.ElementTree
import xml.parsers.expat
import zipfile

from . import pdf_text
from .contract import Refused
from .media import picture

LIMIT = 32 << 20        # unpacked bytes of one file
COLUMNS = 200
PICTURES = 4            # pages of a scan
LINKS = re.compile(r"https?://[^\s<>\"]+")


class Cell(str):
    """One field of a table. url: the web address it links to. line: the first of its lines, if it has several. place: where it
    starts and ends on the page, if there is no real table and only the position tells which column this is."""
    url = line = place = None


def cell(text, url=None, place=None):
    c = Cell(" ".join(str(text).split()))
    c.url, c.place = url if url and LINKS.fullmatch(url) else None, place
    c.line = " ".join(next((line for line in str(text).splitlines() if line.strip()), "").split())
    return c


@dataclasses.dataclass
class Document:
    kind: str                       # csv, xlsx, ods, docx, pages, keynote, numbers, pdf, html, email, text, json, picture, unknown
    tables: list = dataclasses.field(default_factory=list)      # each a list of rows, each a list of Cell
    text: str = ""
    pictures: list = dataclasses.field(default_factory=list)    # what it looks like, for an agent that can see
    note: str = ""                  # what a person should know or do


def read(data, name="", depth=0):
    ending = name.lower().rpartition(".")[2]
    try:
        if picture(data):
            return Document("picture", pictures=[data])
        if data[:4] == b"PK\3\4":
            return packed(Zip(data))
        if data[:1024].lstrip().startswith(b"%PDF"):
            return pdf(data)
        if data[4:8] == b"ftyp":
            return Document("picture", note="A browser can't show this picture format. Export the photo as JPEG.")
        if data[:4] == b"\xd0\xcf\x11\xe0":
            return Document("unknown", note="This is an old Office file, or one with a password. Save it as .xlsx, .docx or .csv.")
        text = decoded(data)
        if "\0" in text[:4096]:
            return Document("unknown", note="Hardwire doesn't know this kind of file.")
        if ending in ("eml", "mht", "mhtml") or re.match(r"(?:[A-Z][A-Za-z-]+: .*\n(?:[ \t].*\n)*)*MIME-Version:", text.replace("\r", ""), re.I):
            return mail(data, depth)
        if text.startswith("{\\rtf"):
            return Document("text", text=rich_text(text))
        if ending in ("htm", "html", "xhtml") or re.match(r"\s*(<!doctype html|<html|<table|<body)", text, re.I):
            return web_page(text)
        if ending == "json" or text.lstrip()[:1] in ("[", "{"):
            found = records(text)
            if found:
                return found
        return plain(text, ending)
    except (Refused, MemoryError):
        raise
    except pdf_text.Unreadable as e:
        return Document("pdf", note="%s The agent may be able to open it." % e)
    except Exception as e:              # a damaged file can break a reader in any way
        raise Refused("unreadable", "This file is damaged, protected or not what its name says (%s: %s)." % (type(e).__name__, e))


# Containers

class Zip:
    def __init__(self, data, left=LIMIT):
        self.zip, self.left = zipfile.ZipFile(io.BytesIO(data)), left
        self.names = self.zip.namelist()

    def read(self, name):
        info = self.zip.getinfo(name)
        if info.flag_bits & 1 or info.compress_type not in (zipfile.ZIP_STORED, zipfile.ZIP_DEFLATED):
            raise Refused("unreadable", "This file is protected with a password, or packed in a way Hardwire can't read.")
        with self.zip.open(info) as f:
            data = f.read(self.left + 1)
        return self.count(data)

    def count(self, data):
        self.left -= len(data)
        if self.left < 0:
            raise Refused("too_large", "This file unpacks to more than %d MB, so Hardwire stopped." % (LIMIT >> 20), 413)
        return data


def packed(z):
    names = set(z.names)
    if "xl/workbook.xml" in names:
        tables = excel(z)
        return Document("xlsx", tables, written_out(tables))
    if "word/document.xml" in names:
        return word(z)
    if "content.xml" in names:
        return open_document(z)
    if any(re.search(r"(^|/)(Index\.zip|Index/Document\.iwa|index\.(xml|apxl))$", n) for n in names):
        return iwork(z)
    return Document("unknown", note="This is an archive. Unpack it and drop the files in it.")


def xml_tree(data):
    """Elements without their namespace. A document type is refused: Office files have none, and entities can turn a small
    file into gigabytes."""
    tree, parser = xml.etree.ElementTree.TreeBuilder(), xml.parsers.expat.ParserCreate(namespace_separator="}")

    def doctype(*_):
        raise Refused("unreadable", "This file has a document type, which Office files never have. Hardwire doesn't open it.")
    parser.buffer_text, parser.StartDoctypeDeclHandler = True, doctype
    parser.StartElementHandler = lambda tag, a: tree.start(tag.rpartition("}")[2], {k.rpartition("}")[2]: v for k, v in a.items()})
    parser.EndElementHandler = lambda tag: tree.end(tag.rpartition("}")[2])
    parser.CharacterDataHandler = tree.data
    parser.Parse(data, True)
    return tree.close()


def written_out(tables):
    """Tables as text, for an agent"""
    return "\n".join("\t".join(row).rstrip() for table in tables for row in table if any(row))


# Spreadsheets

def number_text(text):
    """2.0 -> 2, 1.9950000000000001 -> 1.995"""
    try:
        v = float(text)
    except ValueError:
        return text
    return str(int(v)) if v.is_integer() and abs(v) < 1e15 else "%.10g" % v


def excel(z):
    def written(node):              # rPh is how to pronounce it, in Japanese files
        return "".join(t.text or "" for child in node if child.tag != "rPh" for t in child.iter("t"))
    shared = [written(si) for si in xml_tree(z.read("xl/sharedStrings.xml"))] if "xl/sharedStrings.xml" in z.names else []
    tables = []
    for name in sorted((n for n in z.names if re.fullmatch(r"xl/worksheets/sheet\d+\.xml", n)), key=lambda n: int(re.search(r"\d+", n)[0])):
        sheet, links, rows = xml_tree(z.read(name)), {}, []
        targets = name.replace("worksheets/", "worksheets/_rels/") + ".rels"
        if targets in z.names:
            targets = {r.get("Id"): r.get("Target") for r in xml_tree(z.read(targets))}
            links = {link.get("ref"): targets.get(link.get("id")) for link in sheet.iter("hyperlink")}
        for row in sheet.iter("row"):
            cells = []
            for c in row.iter("c"):
                place, at = c.get("r") or "", 0
                for letter in re.match(r"[A-Z]*", place)[0]:
                    at = at * 26 + ord(letter) - 64
                at = at - 1 if at else len(cells)
                if at >= COLUMNS:
                    break
                v, kind = c.findtext("v"), c.get("t", "n")
                if kind == "inlineStr":
                    text = written(c.find("is"))
                elif v is None:
                    text = ""
                else:
                    text = shared[int(v)] if kind == "s" else number_text(v) if kind == "n" else v
                cells += [cell("")] * (at - len(cells)) + [cell(text, links.get(place))]
            rows.append(cells)
        tables.append(rows)
    return tables


# Word and LibreOffice

def own(node, tag, table):
    """All elements with this tag in a node, except those of a table inside it. Templates put the items of an invoice into such a table, which is
    listed by itself, so they would count twice."""
    for child in node:
        if child.tag == tag:
            yield child
        elif child.tag != table:
            yield from own(child, tag, table)


def open_document(z):
    """LibreOffice Calc and Writer"""
    body, tables = xml_tree(z.read("content.xml")), []
    for table in body.iter("table"):
        rows = []
        for row in own(table, "table-row", "table"):
            cells = []
            for c in row:
                times = min(int(c.get("number-columns-repeated", 1)), COLUMNS - len(cells))
                cells += [cell(" ".join("".join(p.itertext()) for p in own(c, "p", "table")))] * times
            rows.append(cells)
        tables.append(rows)
    text = "\n".join("".join(p.itertext()) for p in body.iter() if p.tag in ("p", "h"))
    return Document("ods" if body.find(".//spreadsheet") is not None else "odt", tables, text)


def word(z):
    def written(node):
        return "".join(t.text or "" if t.tag == "t" else " " for t in node.iter() if t.tag in ("t", "tab", "br"))
    body = xml_tree(z.read("word/document.xml"))
    tables = [[[cell(" ".join(map(written, own(c, "p", "tbl")))) for c in own(row, "tc", "tbl")] for row in own(t, "tr", "tbl")] for t in body.iter("tbl")]
    return Document("docx", tables, "\n".join(map(written, body.iter("p"))))


# Apple Pages, Keynote and Numbers. Since 2013 a document is a set of numbered objects: Protocol Buffers, packed with Snappy.

def iwork(z):
    look = next((n for n in z.names if n.endswith(("preview.jpg", "QuickLook/Thumbnail.jpg"))), None)
    look = [z.read(look)] if look else []
    old = next((n for n in z.names if re.search(r"(^|/)index\.(xml|apxl)$", n)), None)
    if old:
        return iwork_09(z.read(old), look)
    inner = next((n for n in z.names if n.endswith("Index.zip")), None)
    if inner:                       # a document that is a folder, sent as a ZIP
        z = Zip(z.read(inner), z.left)
    objects, order = {}, lambda n: ("Document" not in n, [int(d) for d in re.findall(r"\d+", n)])
    for name in sorted((n for n in z.names if n.endswith(".iwa")), key=order):
        if not re.search(r"MasterSlide|TemplateSlide|Stylesheet|Metadata", name):       # those hold only "Title text" and the like
            for id, kind, message in archives(z, z.read(name)):
                objects.setdefault(id, (kind, message))
    kinds = [kind for kind, _ in objects.values()]
    tables, texts = apple_tables(objects), []
    for kind, message in objects.values():
        if kind in (2001, 2005):    # text: a body, a box, a cell
            texts += [t.decode("utf-8", "replace") for t in fields(message).get(3, [])]
    text = re.sub(r"[\ufffc\u2028\u2029\x00-\x08\x0b-\x1f]", "\n", "\n".join([*texts, written_out(tables)]))
    kind = "keynote" if "Slide" in "".join(z.names) else "numbers" if 1 in kinds and any(k in kinds for k in (2, 3)) else "pages"
    return Document(kind, tables, re.sub(r"\n\s*\n+", "\n", text).strip(), look)


def iwork_09(data, look):
    """Until 2013 a document was one XML file."""
    body, tables = xml_tree(data), []
    for grid in body.iter("datasource"):
        at, rows = 0, {}
        for c in grid:              # ct is the way from the cell before: 256 for each row and 1 for each column
            at += int(c.get("ct", 1))
            text = next((e.get("s") for e in c.iter("ct") if e.get("s")), "") or " ".join("".join(p.itertext()) for p in c.iter("p"))
            text = text or number_text(next((e.get("v") for e in c.iter() if e.get("v")), ""))
            if text and at >= 0:
                row = rows.setdefault(at >> 8, [])
                row += [cell("")] * ((at & 255) - len(row)) + [cell(text)]
        tables.append(list(rows.values()))
    kind = "keynote" if body.tag == "presentation" else "numbers" if body.find("workspace-array") is not None else "pages"
    slides = list(body.iter({"keynote": "slide", "numbers": "workspace", "pages": "text-body"}[kind]))
    text = [" ".join("".join(p.itertext()).split()) for s in slides for p in s.iter("p")]
    return Document(kind, tables, "\n".join([*filter(None, text), written_out(tables)]).strip(), look)


def varint(data, at):
    value = shift = 0
    while True:
        value |= (data[at] & 127) << shift
        at, shift = at + 1, shift + 7
        if data[at - 1] < 128:
            return value, at


def fields(data):
    """A Protocol Buffers message -> {field number: [values]}, integers or bytes"""
    found, at = {}, 0
    while at < len(data):
        tag, at = varint(data, at)
        if tag & 7 == 0:
            v, at = varint(data, at)
        else:
            size, at = varint(data, at) if tag & 7 == 2 else ({1: 8, 5: 4}[tag & 7], at)
            v, at = data[at:at + size], at + size
        found.setdefault(tag >> 3, []).append(v)
    return found


def unsnap(data):
    """Undoes Snappy: runs of new bytes, and copies of earlier ones. A block begins with its length, and it may not get longer."""
    size, at = varint(data, 0)
    out = bytearray()
    if size > 1 << 20:
        raise ValueError("a block that is too long")
    while at < len(data):
        tag, at = data[at], at + 1
        n = (tag >> 2) + 1
        if tag & 3 == 0:
            if n > 60:
                n, at = int.from_bytes(data[at:at + n - 60], "little") + 1, at + n - 60
            out += data[at:at + n]
            at += n
        else:
            if tag & 3 == 1:
                n, back, at = (tag >> 2 & 7) + 4, (tag >> 5) << 8 | data[at], at + 1
            else:
                wide = 2 if tag & 3 == 2 else 4
                back, at = int.from_bytes(data[at:at + wide], "little"), at + wide
            if not 0 < back <= len(out):
                raise ValueError("a copy of something that isn't there")
            for _ in range(n):      # one by one, because a copy may overlap itself
                out.append(out[-back])
        if len(out) > size:
            raise ValueError("a block that is longer than it says")
    return bytes(out)


def archives(z, data):
    """One .iwa file -> (object id, message type, message)"""
    body, at = [], 0
    while at < len(data):
        size = int.from_bytes(data[at + 1:at + 4], "little")
        body.append(z.count(unsnap(data[at + 4:at + 4 + size])))
        at += 4 + size
    body, at = b"".join(body), 0
    while at < len(body):
        size, at = varint(body, at)
        info, at = fields(body[at:at + size]), at + size
        for message in map(fields, info.get(2, [])):
            size = message[3][0]
            yield info[1][0], message[1][0], body[at:at + size]
            at += size


def apple_tables(objects):
    def follow(reference):
        return fields(objects.get(fields(reference)[1][0], (0, b""))[1])

    def words(store, field):
        """The strings of a table by their number. Formatted ones are texts of their own."""
        found = {}
        for listed in [follow(r) for r in store.get(field, [])]:
            for entry in map(fields, [e for part in [listed, *map(follow, listed.get(4, []))] for e in part.get(3, [])]):
                if 3 in entry:
                    found[entry[1][0]] = entry[3][0].decode("utf-8", "replace")
                elif 9 in entry:
                    text = follow(entry[9][0]).get(1)
                    found[entry[1][0]] = b"".join(follow(text[0]).get(3, [])).decode("utf-8", "replace") if text else ""
        return found
    tables = []
    for kind, message in objects.values():
        if kind != 6001:
            continue
        store = fields(fields(message)[4][0])
        plain_words, rich, rows = words(store, 4), words(store, 17), []
        for tile in fields(store[3][0]).get(1, []):
            for row in map(fields, follow(fields(tile)[2][0]).get(5, [])):
                store, places = (row[6][0], row[7][0]) if 6 in row and 7 in row else (row[3][0], row[4][0])     # new, or before 2019
                scale, cells = 4 if row.get(8, [0])[0] else 1, []
                for (at,) in struct.iter_unpack("<h", places[:2 * COLUMNS]):
                    cells.append(cell("" if at < 0 else apple_cell(store[at * scale:], plain_words, rich)))
                while cells and not cells[-1]:
                    cells.pop()
                rows.append(cells)
        tables.append(rows)
    return tables


def apple_cell(data, plain_words, rich):
    """A cell says in its flags which fields it has. Dates are left out."""
    def number(at, size=4):
        return int.from_bytes(data[at:at + size], "little")
    if data[:1] == b"\5":
        flags, at, v = number(8), 12, ""
        if flags & 1:               # a decimal number of 128 bits
            d, at = number(at, 16), at + 16
            v = number_text((-1 if d >> 127 else 1) * (d & (1 << 113) - 1) * 10.0 ** ((d >> 113 & 0x3FFF) - 6176))
        at += 8 * (flags >> 1 & 1) + 8 * (flags >> 2 & 1)
        if flags & 8:
            v, at = plain_words.get(number(at), ""), at + 4
        return rich.get(number(at), "") if flags & 16 else v
    flags = number(4)               # before 2019
    at = 12 + 4 * (flags & 0x0D8E).bit_count()
    if flags & 0x200:
        return rich.get(number(at), "")
    at += 4 * (flags & 0x3000).bit_count()
    if flags & 0x10:
        return plain_words.get(number(at), "")
    return number_text(struct.unpack_from("<d", data, at)[0]) if flags & 0x20 else ""


# PDF

def pdf(data):
    tool = shutil.which("pdftotext")    # it also reads files that only forbid printing, and old encodings
    done = tool and subprocess.run([tool, "-q", "-layout", "-l", str(pdf_text.PAGES), "-", "-"], input=data, capture_output=True)
    if done and done.returncode == 0:
        text = done.stdout.decode("utf-8", "replace").replace("\f", "\n").strip("\n")
    else:
        text = pdf_text.read(data)
    if not text.strip():
        return Document("pdf", pictures=pages(data), note="This PDF has no text, so it is probably a scan.")
    rows = [[cell(m[0], place=m.span()) for m in re.finditer(r"\S+(?: \S+)*", line)] for line in text.splitlines()]
    return Document("pdf", [rows], text)


def pages(data):
    """The first pages as JPEG. Without pdftoppm, the large JPEGs in the file: in a scan each page is one."""
    tool, found, at = shutil.which("pdftoppm"), [], 0
    if tool:
        with tempfile.TemporaryDirectory() as folder:
            subprocess.run([tool, "-jpeg", "-r", "110", "-l", str(PICTURES), "-", os.path.join(folder, "page")], input=data, capture_output=True)
            found = [path.read_bytes() for path in sorted(pathlib.Path(folder).iterdir())]
    while not tool and (at := data.find(b"\xff\xd8\xff", at)) >= 0 and (end := data.find(b"endstream", at)) >= 0:
        found.append(data[at:end].rstrip())
        at = end
    return [p for p in found if 4 * len(p) > max(map(len, found))][:PICTURES]


# Web pages and mail

class Page(html.parser.HTMLParser):
    HIDDEN = {"script", "style", "noscript", "template", "svg", "title"}
    BLOCKS = {"p", "div", "br", "li", "tr", "table", "h1", "h2", "h3", "h4", "h5", "h6", "ul", "ol", "dt", "dd", "section", "article", "header", "footer"}

    def __init__(self, text):
        super().__init__(convert_charrefs=True)
        self.words, self.links, self.tables, self.open, self.hidden = [], [], [], [], 0
        self.link = None
        self.feed(text)
        self.close()
        while self.open:
            self.handle_endtag("table")
        self.text = re.sub(r"\n\s*\n+", "\n", re.sub(r"[ \xa0]+", " ", "".join(self.words))).strip()

    def handle_starttag(self, tag, attributes):
        if tag in self.HIDDEN:
            self.hidden += 1
        elif tag in self.BLOCKS:
            self.words.append("\n")
        if tag == "table":
            self.open.append([])
        elif self.open and tag == "tr":
            self.open[-1].append([])
        elif self.open and tag in ("td", "th"):
            self.words.append("\t")
            if not self.open[-1]:
                self.open[-1].append([])
            self.open[-1][-1].append([[], None])
        elif tag == "a":
            self.link = [dict(attributes).get("href") or "", ""]
            self.links.append(self.link)
            if self.cell() and self.cell()[1] is None:
                self.cell()[1] = self.link[0]
        if self.cell() and tag in self.BLOCKS:
            self.cell()[0].append("\n")

    def handle_endtag(self, tag):
        if tag in self.HIDDEN:
            self.hidden = max(0, self.hidden - 1)
        elif tag == "a":
            self.link = None
        elif tag == "table" and self.open:
            self.tables.append([[cell("".join(text), url) for text, url in row] for row in self.open.pop()])

    def handle_data(self, data):
        if self.hidden:
            return
        self.words.append(re.sub(r"\s+", " ", data))
        if self.cell():
            self.cell()[0].append(self.words[-1])
        if self.link:
            self.link[1] += data

    def cell(self):
        return self.open[-1][-1][-1] if self.open and self.open[-1] and self.open[-1][-1] else None


def web_page(text):
    page = Page(text)
    return Document("html", page.tables, page.text)


def mail(data, depth):
    message = email.message_from_bytes(data, policy=email.policy.default)
    found, body = Document("email"), message.get_body(("html", "plain"))
    if body is not None:
        inner = (web_page if body.get_content_type() == "text/html" else plain)(body.get_content())
        found.tables, found.text = inner.tables, "%s\n%s" % (message["subject"] or "", inner.text)
    for part in message.iter_attachments() if depth < 2 else ():
        inner = read(part.get_payload(decode=True) or b"", part.get_filename() or "", depth + 1)
        found.tables, found.text = found.tables + inner.tables, found.text + "\n\n" + inner.text
    return found


# Text

def decoded(data):
    if data[:2] in (b"\xff\xfe", b"\xfe\xff"):
        return data.decode("utf-16", "replace")
    try:
        return data.decode("utf-8-sig")
    except UnicodeDecodeError:
        return data.decode("cp1252", "replace")


def piece(text, start, most):
    """-> (a piece of a text, where the next one begins). It ends with a line, because half of a number is another number"""
    end = start + most
    if end >= len(text):
        return text[start:], None
    end = text.rfind("\n", start, end) + 1 or end
    return text[start:end], end


def rich_text(text):
    text = re.sub(r"\{\\(?:\*|fonttbl|colortbl|stylesheet|info)(?:[^{}]|\{[^{}]*\})*\}", "", text)
    text = re.sub(r"\\'([0-9a-fA-F]{2})", lambda m: bytes.fromhex(m[1]).decode("cp1252", "replace"), text)
    text = re.sub(r"\\u(-?\d+) ?\??", lambda m: chr(int(m[1]) % 65536), text)
    text = re.sub(r"\\(?:cell|tab)\b ?", "\t", re.sub(r"\\(?:par|line|row)\b ?|\\\r?\n", "\n", text))
    return re.sub(r"\\[a-z]+-?\d* ?|[{}]", "", text).strip()


def plain(text, ending=""):
    marked = [line.strip().strip("|").split("|") for line in text.splitlines() if re.match(r"\s*\|.*\|\s*$", line)]
    if len(marked) > 2:             # Markdown tables; the line of dashes is no row
        return Document("text", [[[cell(re.sub(r"\[([^\]]*)\]\(([^)\s]*)[^)]*\)", r"\1", c), next(iter(LINKS.findall(c.replace(")", " "))), None)) for c in row] for row in marked
                                   if not re.fullmatch(r"[\s:|-]*", "".join(row))]], text)
    best, table = (0, 0), []        # the share of rows that have the same number of columns with this mark, and that number. A mark that is only in the notes isn't in the heading
    for mark in "\t;,|":
        try:
            rows = [r for r in csv.reader(io.StringIO(text), delimiter=mark, skipinitialspace=True) if any(r)]
        except csv.Error:           # a field longer than 128 KB
            continue
        widths = [len(r) for r in rows[:100]]
        usual = max(set(widths), key=widths.count, default=1)
        same = widths.count(usual) / len(widths) if widths else 0
        if usual > 1 and (same, usual) > best and (ending in ("csv", "tsv", "tab") or len(rows) > 1 and same > 0.8):
            best, table = (same, usual), [[cell(re.sub(r"^'(?=[=+@-])", "", c)) for c in r[:COLUMNS]] for r in rows]      # our own export puts ' before a formula
    if ending == "csv" and not table:       # a single column
        table = [[cell(line)] for line in text.splitlines() if line.strip()]
    return Document("csv" if table else "text", [table] if table else [], text)


def records(text):
    """JSON with a list of objects in it, at the top or one level down"""
    try:
        data = json.loads(text)
    except ValueError:
        return None
    for rows in [data, *(data.values() if isinstance(data, dict) else ())]:
        rows = [r for r in rows if isinstance(r, dict)] if isinstance(rows, list) else []
        if rows:
            names = list(dict.fromkeys(k for r in rows for k in r))

            def written(v):
                return "" if v is None else ", ".join(map(str, v)) if isinstance(v, list) else str(v)
            return Document("json", [[[cell(n) for n in names], *([cell(written(r.get(n))) for n in names] for r in rows)]], text)
    return Document("json", text=text)
