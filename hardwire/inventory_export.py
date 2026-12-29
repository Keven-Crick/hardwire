"""The inventory or a parts list as a file: CSV for a spreadsheet, Markdown for a README, HTML to print, to send or to save as PDF.

The page prints the same HTML, so there is one layout: static/css/parts-sheet.css.

Copyright (c) 2026 Keven Crick. SPDX-License-Identifier: MIT"""
from __future__ import annotations

import base64
import csv
import html
import io
import itertools
import pathlib
import re
import time
import urllib.parse
import zipfile

HERE = pathlib.Path(__file__).parent
STYLE = HERE / "static" / "css" / "parts-sheet.css"
FORMATS = {"csv": "text/csv; charset=utf-8", "md": "text/markdown; charset=utf-8", "html": "text/html; charset=utf-8"}
MONTHS = "January February March April May June July August September October November December".split()
CATEGORIES = {"board": "Boards", "sensor": "Sensors", "display": "Displays", "light": "Lights", "input": "Buttons and knobs", "actuator": "Motors and relays", "audio": "Audio", "radio": "Radio",
              "power": "Power", "chip": "Chips", "passive": "Resistors and capacitors", "wiring": "Wiring", "tool": "Tools", "other": "Other"}
KINDS = {"project_bom": "Project parts", "shopping_list": "Shopping list", "kit": "Kit"}
STATUS = {"in_stock": "", "ordered": "ordered", "in_use": "in use", "broken": "broken"}


def day(at):
    """Unix milliseconds -> 28 December 2026"""
    t = time.localtime(at / 1000)
    return "%d %s %d" % (t.tm_mday, MONTHS[t.tm_mon - 1], t.tm_year)


def slug(text, most=60):
    return re.sub(r"[\W_]+", "-", text.casefold()).strip("-")[:most].rstrip("-") or "parts"


def many(count, word):
    return "%d %s%s" % (count, word, "" if count == 1 else "s")


def files(inventory, list_id, format, images):
    """-> {path: bytes}. The first is the file, the others are its pictures; HTML has them inside."""
    today = day(time.time() * 1000)
    if list_id is None:
        rows = sorted(inventory.search(limit=-1, full=True)["parts"], key=lambda p: list(CATEGORIES).index(p["category"]))
        title, stem, about = "My parts", "my-parts-" + time.strftime("%Y-%m-%d"), ""
        note = "%s, %s in all. %s" % (many(len(rows), "part"), many(sum(p["qty"] for p in rows), "piece"), today)
    else:
        sheet = inventory.lists(list_id)[0]
        rows, title, stem, about = sheet["items"], sheet["name"], slug(sheet["name"]) + "-parts", sheet["description"]
        note = "%s. %s, %d ready. %s" % (KINDS[sheet["kind"]], many(len(rows), "line"), sheet["ready"], today)
    pictures, extra = {}, {}
    for row in rows if images else ():
        kept = row.get("image") and inventory.media.find(row["image"]) or row.get("drawing") and {"mime": "image/webp", "path": HERE / row["drawing"].lstrip("/")}
        if kept and format == "html":
            pictures[row["id"]] = "data:%s;base64,%s" % (kept["mime"], base64.b64encode(kept["path"].read_bytes()).decode())
        elif kept:
            path = "%s-pictures/%s-%d%s" % (stem, slug(row["name"], 40), row["id"], kept["path"].suffix)
            pictures[row["id"]], extra[path] = path, kept["path"].read_bytes()
    write = {"csv": to_csv, "md": to_markdown, "html": to_html}[format]
    return {"%s.%s" % (stem, format): write(title, note, about, rows, pictures, list_id is not None).encode(), **extra}


def one_file(found):
    """-> (bytes, type, name). With pictures beside it, a file becomes a ZIP."""
    first = next(iter(found))
    if len(found) == 1:
        return found[first], FORMATS[first.rpartition(".")[2]], first
    packed = io.BytesIO()
    with zipfile.ZipFile(packed, "w") as z:
        for path, data in found.items():
            z.writestr(path, data, zipfile.ZIP_DEFLATED if path == first else zipfile.ZIP_STORED)
    return packed.getvalue(), "application/zip", first.rpartition(".")[0] + ".zip"


def pairs(values):
    return "; ".join("%s: %s" % (k, str(v).replace(";", ",")) for k, v in values.items())


def to_csv(title, note, about, rows, pictures, is_list):
    """With all fields. Hardwire can read it again, and Excel shows it right: it needs the mark at the start for Ω and °."""
    if is_list:
        table = [{"Name": i["name"], "Needed": i["qty_needed"], "Have": i["have"], "Ordered": i["ordered"], "Missing": i["missing"], "Done": "yes" if i["checked"] else "",
                  "My part": i.get("part_name"), "Link": i.get("url"), "Datasheet": i.get("datasheet_url"), "Notes": i.get("notes")} for i in rows]
    else:
        table = [{"Name": p["name"], "Quantity": p["qty"], "Category": p["category"], "Status": p["status"], "MCU": p["mcu_family"], "Voltage": p["voltage_v"] and p["voltage_v"] + " V",
                  "Interfaces": ", ".join(p["interfaces"]), "Specs": pairs(p["specs"]), "Pinout": pairs(p["pinout"]), "Link": p["url"], "Datasheet": p["datasheet_url"], "Notes": p["source_notes"]} for p in rows]
    if pictures:
        for row, line in zip(rows, table):
            line["Picture"] = pictures.get(row["id"])
    out = io.StringIO()
    writer = csv.writer(out)
    writer.writerow(table[0] if table else ["Name"])
    for line in table:              # a spreadsheet would run a name such as =HYPERLINK(...)
        writer.writerow(["'" + v if isinstance(v, str) and v[:1] in tuple("=+-@\t\r") else v for v in line.values()])
    return "\ufeff" + out.getvalue()


# Markdown and HTML show the same, a little shorter than CSV

def facts_of(row, is_list):
    """-> the small print below a name"""
    if is_list:
        return list(filter(None, [row.get("part_name") and "my part: " + row["part_name"], row.get("notes")]))
    return list(filter(None, [STATUS[row["status"]], row["mcu_family"], row["voltage_v"] and row["voltage_v"].replace("-", "–") + " V", ", ".join(row["interfaces"]), pairs(row["specs"]),
                              row["pinout"] and "Pins: " + pairs(row["pinout"]), row["source_notes"]]))


def links_of(row):
    """-> [(text, address)]"""
    found = [(re.sub(r"^https?://(?:www\.)?([^/?#]+).*", r"\1", row["url"]), row["url"])] if row.get("url") else []
    return found + ([("Datasheet", row["datasheet_url"])] if row.get("datasheet_url") else [])


def numbers_of(row, is_list):
    return [row["qty_needed"], row["have"], row["missing"]] if is_list else [row["qty"]]


def to_markdown(title, note, about, rows, pictures, is_list):
    def text(s):
        return re.sub(r"([\\|\[`])", r"\\\1", " ".join(str(s).split())).replace("<", "&lt;")
    def paragraph(s):
        out = text(s)
        out = re.sub(r"^([#>\-+*])", r"\\\1", out)
        return re.sub(r"^(\d+)([.)])(?=\s|$)", r"\1\\\2", out)
    heads = ["Need", "Have", "Missing"] if is_list else ["Qty"]
    about = paragraph(about) if about else ""
    lines = ["# " + text(title), "", text(note), *(["", about] if about else []), ""]
    lines += ["| %sPart | %s | Details | Links |" % ("| " if pictures else "", " | ".join(heads)), "|%s---|%s---|---|" % ("---|" if pictures else "", "---:|" * len(heads))]
    for row in rows:
        picture = pictures.get(row["id"])
        cells = [picture and '<img src="%s" width="72" alt="">' % urllib.parse.quote(picture) or ""] if pictures else []
        cells += [("✓ " if row.get("checked") else "") + text(row["name"]), *map(str, numbers_of(row, is_list)), text("; ".join(facts_of(row, is_list)))]
        lines.append("| %s |" % " | ".join([*cells, " ".join("[%s](<%s>)" % (text(name), re.sub(r"[|<>\s]", lambda m: urllib.parse.quote(m[0]), url)) for name, url in links_of(row))]))
    return "\n".join(lines) + "\n"


def to_html(title, note, about, rows, pictures, is_list):
    text, out = html.escape, []
    heads = ["Need", "Have", "Missing"] if is_list else ["Qty"]
    width = 1 + len(heads) + bool(pictures) + is_list
    for group, members in itertools.groupby(rows, key=lambda r: None if is_list else r["category"]):
        out.append("<tbody>")
        if group:
            out.append('<tr class="group"><th colspan="%d">%s</th></tr>' % (width, CATEGORIES[group]))
        for row in members:
            picture, links = pictures.get(row["id"]), links_of(row)
            out.append("<tr>")
            if is_list:
                out.append('<td class="tick"><i%s></i></td>' % (' class="done"' if row["checked"] else ""))
            if pictures:
                out.append('<td class="picture">%s</td>' % ('<img src="%s" alt="">' % picture if picture else ""))
            out.append("<td><strong>%s</strong>" % text(row["name"]))
            out += ["<p>%s</p>" % text(fact) for fact in [" · ".join(facts_of(row, is_list))] if fact]
            out += ["<p>%s</p>" % " · ".join('<a href="%s">%s</a>' % (text(url), text(name)) for name, url in links)] if links else []
            out.append("</td>" + "".join('<td class="count">%d</td>' % n for n in numbers_of(row, is_list)) + "</tr>")
        out.append("</tbody>")
    columns = ('<th class="tick"></th>' if is_list else "") + ("<th></th>" if pictures else "") + "<th>Part</th>" + "".join('<th class="count">%s</th>' % h for h in heads)
    return """<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width">
<meta name="color-scheme" content="light dark">
<title>%s</title>
<style>
%s</style>
</head>
<body>
<main class="parts-sheet">
<header><h1>%s</h1><p>%s</p>%s</header>
<table><thead><tr>%s</tr></thead>
%s
</table>
</main>
</body>
</html>
""" % (text(title), STYLE.read_text(encoding="utf-8"), text(title), text(note), "<p>%s</p>" % text(about) if about else "", columns, "\n".join(out))
