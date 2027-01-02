"""Finds the parts in a document: which column is the name, which is the quantity, and which rows are no parts.

It takes only what is plain to see: tables with a heading, and lines such as "2 x BME280". An agent reads the rest.

Copyright (c) 2026 Keven Crick. SPDX-License-Identifier: MIT"""
from __future__ import annotations

import base64
import contextlib
import faulthandler
import functools
import itertools
import json
import re
import sys

from . import documents, enricher, facts
from .contract import Refused
from .documents import LINKS, cell

LONGEST = 300           # characters; a longer line is no part

# What the heading of a column means. The whole heading has to fit; the first line that fits decides.
NUMBER = r"(?: ?(?:no|number|num|nr|#|pn|p/n|code|id))"
HEADINGS = [(role, re.compile(words, re.I)) for role, words in (
    ("need", r"(?:(?:qty|quantity|pcs|pieces|count) )?(?:needed|required)|(?:needed|required) (?:qty|quantity|pcs|pieces|count)|need"),
    ("qty", r"(?:(?:order(?:ed)?|shipped|your) )?(?:qty|quantity|pcs|pieces|count|menge|anzahl|stk|stück|aantal|hoeveelheid|cantidad|cant|quantité|qté|quantità|qtà|ilość|antal|数量|個数|кол-во|количество)"
            r"(?: (?:ordered|shipped|owned))?|in stock|on hand|(?:i )?have|units|how many(?: .{1,16})?|wie ?viele?|combien|cuántos|quanti"),
    ("datasheet", r"data ?sheet(?: (?:url|link))?|datenblatt"),
    ("url", r"(?:(?:product|shop|store|item|buy) ?)?(?:url|link|web ?page|web ?site|page)|buy(?: (?:at|from))?"),
    ("seller", r".*\b(?:digi-?key|mouser|lcsc|farnell|newark|element14|tme|reichelt|jlcpcb|adafruit|sparkfun|supplier|vendor|distributor)\b.*|sku|asin.*|"
               r"(?:item|product|catalog|stock|order)" + NUMBER + r"|art(?:ikel)?[.-]? ?(?:nr|nummer|no)|bestell-?(?:nr|nummer)"),
    ("number", r"mpn|(?:manufacturer|manufacture|mfr|mfg|maker)(?:'?s)?\.? ?(?:part|product)?" + NUMBER + r"|manufacturer part|model" + NUMBER + r"?|part" + NUMBER + r"|p/?n"),
    ("name", r"(?:(?:item|product|article|part|component|goods) ?)?(?:name|title|description|desc|details?)|products?|items?|articles?|parts?|components?|goods|contents?|stuff|things?|what(?:['’]?s| is)?(?: (?:it|this|inside|in (?:it|here|there|the \w+)))?|"
             r"artikel(?:bezeichnung)?|bezeichnung|inhalt|beschreibung|produkt(?:name)?|omschrijving|producto|descripción|artículo|produit|désignation|designation|libellé|"
             r"prodotto|descrizione|articolo|benämning|nazwa|品名|商品名|名称|наименование"),
    ("value", r"value|wert|valor|valeur"),
    ("where", r"ref(?:erence)?s?|designators?|ref ?des|bauteile?"),
    ("maker", r"manufacturer|mfr|mfg|brand|hersteller|maker|marke|marque"),
    ("package", r"package|footprint|case|gehäuse|package ?/ ?case"),
    ("category", r"category|kind|group|kategorie|type|typ"),
    ("price", r"(?:(?:unit|each|item|net|single) )?(?:price|cost|preis|prijs|precio|prix|prezzo|cena)(?: (?:each|per (?:unit|piece)|per stuk))?|einzelpreis|stückpreis|each"),
    ("status", r"status|state"), ("voltage", r"(?:supply |operating )?voltage|supply|vcc|spannung"), ("interfaces", r"interfaces?|bus|buses|protocol"),
    ("chip", r"mcu|microcontroller|chip|soc|mcu family"), ("specs", r"specs?|specifications?"), ("pinout", r"pin ?outs?|pins"),
    ("notes", r"notes?|remarks?|comments?|notizen|bemerkung(?:en)?|kommentar"),
    ("place", r"location|where|bin|box|shelf|storage|drawer|place|lagerort"),
)]

OTHER_HEADINGS = re.compile(r"(?:sub-?|line |net |gross |order )?(?:total|totaal|amount|sum|bedrag|gesamt\w*|summe|betrag|montant|importe|importo)|tax(?:es)?|vat|btw|mwst|disc(?:ount)?\.?%?|pos\.?|no\.?|#|nr\.?|"
                            r"net|gross|rate|%|total price|extended price|ext\.? price", re.I)
AMOUNTS = re.compile("|".join(rule.pattern for role, rule in HEADINGS if role in ("need", "qty", "price")), re.I)
MONEY = r"(?:US|CA|AU)?[$€£¥]\s?\d[\d.,]*|\d[\d.,]*\s?(?:[$€£¥]|USD|EUR|GBP|CHF|PLN)"
NO_PART = re.compile(r"(?:(?:sub-?|grand |order |invoice )?totals?|(?:standard |express |free |priority )?(?:shipping|delivery|postage|handling|versand\w*|porto|verzend\w*|livraison|envío)|"
                     r"(?:sales )?tax(?:es)?|vat|mwst|btw|iva|tva|ust|discounts?|coupons?|vouchers?|promo\w*|rabatt|korting|gift ?cards?|refunds?|payments?|paid|balance due|amount due|summe|gesamt\w*|totaal|zwischensumme|"
                     r"exclusief|inclusief|fees?|surcharges?|insurance|thank you)(?![^\W_])"        # not Feedthrough, and not Summer, a buzzer in German
                     r"|(?:tip|balance)\W*(?:$|%s|\d+[.,]\d\d\W*$)" % MONEY, re.I)            # alone or with money: not TIP120, Tip Tinner, Tip 0.85 mm or Balance charger
PARTS_OF_A_BOARD = {"R": "resistor", "C": "capacitor", "L": "inductor", "D": "diode", "Q": "transistor", "Y": "crystal", "X": "crystal", "J": "connector", "SW": "switch", "F": "fuse", "LED": "LED"}
BEFORE = re.compile(r"(\d{1,5})\s*(?:[x×]\s|×|pcs\.?\s|pieces?\s|stk\.?\s|stück\s|of:\s)\s*(?!\d+(?:[.,]\d+)?\s*(?:[x×]\s*\d|mm\b|cm\b))", re.I)      # not 40 x 60 mm
AFTER = re.compile(r"(?:\s+[x×]\s?|\s*×\s?|\s+\(?(?:qty|quantity|menge|anzahl):?\s*)(\d{1,5})\)?$", re.I)
N_NAME = re.compile(r"(?P<n>\d{1,4})\s+(?!(?:[kmvwaxΩ\"]|ma|mah|mm|cm|inch|pin|way|ohms?|[µμunp]f|[µμum]h|[mg]hz|channel|digit|bit)\b)(?P<name>[^\W\d].*)", re.I)
BULLET = re.compile(r"^\s*(?:[-*•·–+]|\d{1,3}[.)])\s+(?:\[[ xX]\]\s+)?")
PRICED = re.compile(r"\s*(\d{1,4})\s*(?:@|x|×)\s*(?:%s|\d+[.,]\d\d)(?![\w.,])" % MONEY, re.I)          # on a till receipt, below the name: 2 @ 3.49
LABEL = re.compile(r"[^\W\d][\w .#/-]{0,24}:\s?\S")                                                     # SKU: 1140, Sold by: a shop
REFERENCES = re.compile(r"(?:(?:[RCLDQUJKYXFTMSP]|IC|SW|LED|BT|DS)\d{1,3}(?:[-, ]+|$))+")


def parts(document):
    """-> [part_change], as inventory_upsert takes them"""
    found, lost = [], 0
    for table in document.tables:
        printed = next((c.place for row in table for c in row), None)
        some, nameless = of_page(table) if printed else (of_table(table), 0)
        found, lost = found + some, lost + nameless
    if lost:
        document.note = "%s no name that Hardwire could read. Compare the parts with the text." % (
            "1 line with a quantity and a price has" if lost == 1 else "%d lines with a quantity and a price have" % lost)
    if not found and document.kind in ("csv", "xlsx", "ods", "numbers"):
        found = [part for table in document.tables for part in of_table(table, unnamed(table))]
    return found or of_lines(document.text)


# Tables

@functools.lru_cache(20000)
def meaning(title):
    if len(title) > 40:
        return None
    words = " ".join(re.sub(r"\(.*?\)|[*:.?$€£_]", " ", title.lower()).split())
    return next((role for role, rule in HEADINGS if words and rule.fullmatch(words)), None)


def heading(row):
    """-> {column: what it means}, if this row is a heading"""
    roles = {i: meaning(c) for i, c in enumerate(row) if meaning(c)}
    if "qty" not in roles.values():         # the list of a project says how many it needs. If it also says how many there are, that counts
        roles = {i: "qty" if role == "need" else role for i, role in roles.items()}
    named = {"name", "number", "value"} & set(roles.values())
    return roles if named and (len(set(roles.values())) > 1 or len(row) == 1) and 2 * len(roles) >= sum(map(bool, row)) else None


def unnamed(rows):
    """The columns of a sheet without a heading: one of words, and perhaps one of whole numbers."""
    rows = rows[:100]               # they show what a column is
    columns = [[row[i] for row in rows if len(row) > i and row[i]] for i in range(max(map(len, rows), default=0))]
    words = [sum(facts.category(c) != "other" for c in column) / len(rows) for column in columns]
    counts = [i for i, column in enumerate(columns) if len(column) == len(rows) and all(re.fullmatch(r"\d{1,4}", c) for c in column)]
    return {**{i: "qty" for i in counts[:1]}, words.index(max(words)): "name"} if words and max(words) > 0.5 else None


def of_table(rows, roles=None):
    titles, found = [""] * 200, []
    for row in rows:
        new = heading(row)
        if new:
            roles, titles = new, row
        elif roles:
            fields = {}
            for i, c in enumerate(row):
                if c and i in roles:
                    fields.setdefault(roles[i], []).append((c, titles[i]))
            found.append(of_row(fields))
        else:
            for c in row:           # a shop's mail without a heading: "BME280 breakout × 2"
                named = counted(c.line or c)
                if named and not NO_PART.match(c):
                    found.append(part_of(*named, url=c.url))
    return [part for part in found if part]


def counted(text):
    """'2 x BME280' or 'BME280 × 2' -> ('BME280', 2), else None"""
    if len(text) > LONGEST:
        return None
    m = BEFORE.match(text)
    name = text[m.end():] if m else None
    if not m:
        m = AFTER.search(text)
        name = m and text[:m.start()]
    return (name, int(m[1])) if m and re.search(r"[^\W\d]", name) else None


def of_page(rows):
    """-> (parts, how many lines have numbers but no name). A printed page has only words at certain places. A long name goes over several
    lines, and its numbers stand beside the first of them or in the middle."""
    roles, titles, lines, found, lost = None, None, [], [], 0
    for row in rows:
        new = printed_heading(row)
        if new:
            roles, titles = new
        fields, row = {}, row if roles and not new else ()
        for c in row:                           # the heading whose column is nearest, or of two that are as near the one under which nothing else stands
            i = min(range(len(titles)), key=lambda t: (max(0, titles[t].place[0] - c.place[1], c.place[0] - titles[t].place[1]), any(below(o, titles[t]) for o in row if o is not c), abs(sum(titles[t].place) - sum(c.place))))
            if i in roles:
                fields.setdefault(roles[i], []).append((c, titles[i]))
        whole = sum(map(len, fields.values())) == len(row)
        names = fields.get("name", [])          # what stands well before the name is of a column whose heading is in another line, such as half of a long number
        fields.update({"name": names[1:]} if len(names) > 1 and names[1][0].place[0] - names[0][0].place[1] > 3 and below(names[1][0], names[1][1]) and not below(*names[0]) else {})
        lines.append((fields, whole and len(fields.get("name", ())) == 1 and set(fields) <= {"name", "seller", "number"}
                      and not NO_PART.match(row[0]) and not LABEL.match(fields["name"][0][0]), "qty" in (roles or {}).values()))
    # much else stands below a heading, so a part is where a quantity is, or a price if no heading says quantity
    marks = [i for i, (fields, _, counted) in enumerate(lines) if "qty" in fields or "price" in fields and not counted]

    def only_names(i, step):
        """How many lines follow on this one, upwards or downwards, that have nothing but a piece of a name"""
        return next(n for n in itertools.count() if not 0 <= i + step * (n + 1) < len(lines) or not lines[i + step * (n + 1)][1])
    above = only_names(marks[0], -1) if marks else 0
    in_the_middle, longest = above > 0, 1
    for i, then in zip(marks, [*marks[1:], None]):
        fields, after = lines[i][0], only_names(i, 1)
        meets = after and i + after + 1 == then         # its last line stands right above the next numbers. Whose is it?
        if in_the_middle:                               # then a name has as many lines above its numbers as below them
            after, longest = min(after, above), max(longest, above)
        elif meets and "name" not in lines[then][0]:
            after -= 1
        elif not then:
            after = min(after, longest)                 # what comes after the last part is often something else
        longest = max(longest, after)
        own = fields.get("name", [])[:1]
        pieces = [lines[k][0]["name"][0] for k in range(i - above, i)] + own + [lines[k][0]["name"][0] for k in range(i + 1, i + after + 1)]
        main = next((c for c, title in own + pieces if below(c, title)), pieces and (own or pieces)[0][0])        # what stands beside that is no piece of it
        pieces = [c for c, _ in pieces if c is main or below(c, main)]
        whole = pieces and cell(" ".join(pieces), next((c.url for c in pieces if c.url), None))
        part = of_row({**fields, "name": [(whole, ""), *fields.get("name", [])[1:]]} if pieces else fields)
        if part:
            found.append(part)
        elif not pieces and {"qty", "price"} <= set(fields) and number(fields["qty"][0][0]):
            lost += 1
        above = then - i - 1 - after if meets else only_names(then, -1) if then else 0
    return found, lost


def below(a, b):
    """Do two texts of a page overlap, as seen from above?"""
    return a.place[0] < b.place[1] and b.place[0] < a.place[1]


def printed_heading(row):
    """-> ({column: what it means}, titles) or None. Short headings can stand close together: 'Qty Unit price Total' are three."""
    if len(row) > 14 or not any(AMOUNTS.search(c) for c in row):
        return None
    titles, strange = [], 0
    for c in row:
        words, i = [m.span() for m in re.finditer(r"\S+", c)], 0
        whole = meaning(c) or OTHER_HEADINGS.fullmatch(c)
        while i < len(words):
            to = len(words) if whole else next((j for j in range(min(len(words), i + 4), i, -1) if meaning(c[words[i][0]:words[j - 1][1]])), i + 1)
            a, b = words[i][0], words[to - 1][1]
            titles.append(cell(c[a:b], place=(c.place[0] + a, c.place[0] + b)))
            strange += not (meaning(titles[-1]) or OTHER_HEADINGS.fullmatch(titles[-1]))
            i = to
    roles = heading(titles)
    return (roles, titles) if roles and strange < 2 and {"qty", "price"} & set(roles.values()) else None


def number(text):
    """'2', '2.00', '2 pcs', '1,000' -> an integer, or None"""
    m = re.match(r"[x×]?\s*(\d{1,3}(?:,\d{3})+|\d+)(?:[.,]\d+)?(?![\d.,])", text.strip())
    return int(m[1].replace(",", "")) if m else None


def of_row(fields):
    def first(role):
        return fields.get(role, [("", "")])[0][0]
    names = [c for c, _ in fields.get("name", [])]
    names = [c for c in names if not REFERENCES.fullmatch(c)] or names
    name, value, where = " ".join(names[:1]), first("value"), first("where")
    numbers = sorted(fields.get("number", []), key=lambda n: not re.search(r"man|mf|mpn|maker", n[1], re.I))      # the maker's own before the shop's
    kind = PARTS_OF_A_BOARD.get(re.match(r"[A-Z]*", where)[0])
    if value and not name:          # a bill of materials: R1, R2 with the value 10k
        size = re.search(r"(?<!\d)(?:0201|0402|0603|0805|1206|1210|2512)(?!\d)", first("package"))
        name = " ".join(filter(None, [value, kind if kind and kind.lower() not in value.lower() else "", size and size[0]]))
    if numbers and numbers[0][0].lower() not in name.lower():
        name = (numbers[0][0] + " " + name).strip()
    if len(names) > 1 and len(name) < 40 and names[1].lower() not in name.lower():
        name += ", " + names[1]
    qty = number(first("qty")) if "qty" in fields else 1
    if not re.search(r"[^\W\d]", name) or NO_PART.match(name) or qty is None:
        return None
    notes = ["%s each" % first("price")] if re.search(r"[1-9]", first("price")) else []
    notes += ["%s: %s" % (title.strip(" :"), c) for c, title in [*numbers[1:], *(f for role in ("seller", "where", "place") for f in fields.get(role, []))]] + [c for c, _ in fields.get("notes", [])]
    pinout, specs = (dict(re.findall(r"([^:;]+): ([^;]+)(?:; |$)", first(role)[:4000])) for role in ("pinout", "specs"))
    specs.update({title.strip(" :"): c for role in ("maker", "package") for c, title in fields.get(role, [])})
    lcsc = next((c for c, title in fields.get("seller", []) if "lcsc" in title.lower() and re.fullmatch(r"C\d{3,}", c)), None)
    url = first("url") or next((c.url for role in ("name", "number") for c, _ in fields.get(role, []) if c.url), None) or (lcsc and "https://www.lcsc.com/product-detail/%s.html" % lcsc)
    known = {"specs": specs, "pinout": pinout, "datasheet_url": first("datasheet"), "voltage_v": "".join(first("voltage").lower().replace("v", "").split()), "mcu_family": first("chip"),
             "status": "_".join(first("status").lower().split()), "interfaces": [b for b, _ in facts.BUSES if b.lower() in re.split(r"[,;/ ]+", first("interfaces").lower())]}
    return part_of(name, qty, url, "; ".join(notes), first("category"), **known)


FITS = {"voltage_v": r"\d{1,3}(\.\d{1,3})?(-\d{1,3}(\.\d{1,3})?)?", "status": "in_stock|ordered|in_use|broken", "mcu_family": ".{1,40}", "url": LINKS, "datasheet_url": LINKS}


def part_of(name, qty, url=None, notes="", category="", **known):
    """A part with the fields that are there and have the right form"""
    adafruit = re.search(r"\s*\[ID:(\d{1,5})\]", name)             # as in the mails of that shop
    if adafruit:
        name, url = name.replace(adafruit[0], ""), url or "https://www.adafruit.com/product/" + adafruit[1]
    name = name.strip(" \t,;:-–|")[:200].rstrip()
    part = {"name": name, "add": min(qty, 1000000), **enricher.of_name(name)}
    if category.lower().removesuffix("s") in {c for c, _ in facts.CATEGORIES}:
        part["category"] = category.lower().removesuffix("s")
    elif category and part["category"] == "other":
        part["category"] = facts.category(category[:200])
    known.update(url=url, source_notes=notes[:2000])
    return part | {k: v for k, v in known.items() if v and (k not in FITS or re.fullmatch(FITS[k], v))}


# Lists in text

def of_lines(text):
    """'2 x BME280' counts anywhere. '- BME280' or just 'BME280' only counts if most of the text is a list."""
    lines, sure, listed, category, before = [line for line in text.splitlines() if line.strip()], [], [], "", None
    for line in lines:
        if len(line) > LONGEST:
            continue
        priced, name, before = PRICED.match(line), before, line.strip()
        if priced and name and re.search(r"[^\W\d]{2}", name) and not PRICED.match(name) and not NO_PART.match(name):
            if listed and listed[-1]["name"] == name[:200]:
                listed.pop()
            sure.append(part_of(name, int(priced[1]), category=category))
            continue
        title = re.fullmatch(r"\s*#+\s*(.*)|\s*([^\W\d][\w &/]*):\s*", line)
        if title:
            category = title[1] or title[2] or ""       # Sensors: what follows is probably one
            continue
        bullet = BULLET.match(line)
        item = re.sub(r"[*_`]{1,2}(?=\S)|(?<=\S)[*_`]{1,2}", "", re.sub(r"\[([^\]]*)\]\([^)]*\)", r"\1", BULLET.sub("", line, count=1)))
        item = re.sub(r"\s*(?:[=@–-]\s*)?(?:%s)(?: each)?\s*$" % MONEY, "", item).strip()
        link, item = LINKS.search(line), LINKS.sub("", item).strip()
        link = link and link[0].rstrip(").,")
        if NO_PART.match(item) or not re.search(r"[^\W\d]{2}", item):
            continue
        named = counted(item)
        if named:
            sure.append(part_of(*named, link, category=category))
        elif len(item) <= (160 if bullet else 80) and (bullet or facts.category(item) != "other"):
            m = N_NAME.fullmatch(item)
            listed.append(part_of(m["name"] if m else item, int(m["n"]) if m else 1, link, category=category))
    if 2 * (len(sure) + len(listed)) > len(lines):
        return sure + listed
    return sure if len(lines) < 200 or 10 * len(sure) > len(lines) else []      # a datasheet has lines like that too


def main():
    """The process that inventory.read_apart() starts: in come the name of a file and the file, out goes what is in it, as JSON.
    It keeps to its limits by itself, because Hardwire can be closed while a file is read that takes hours."""
    seconds, memory = map(int, sys.argv[1:])
    faulthandler.dump_traceback_later(seconds, exit=True, file=sys.stdout)
    with contextlib.suppress(ImportError, OSError, ValueError):     # Windows has no such limits, and macOS refuses the one for memory
        import resource
        resource.setrlimit(resource.RLIMIT_CPU, (seconds, seconds))         # for pdftotext, which gets the same limits
        resource.setrlimit(resource.RLIMIT_AS, (memory, memory))
    name, data = json.loads(sys.stdin.buffer.readline()), sys.stdin.buffer.read()
    try:
        d = documents.read(data, name)
        rows = parts(d)             # first, because it can have something to note
        found = {"kind": d.kind, "text": d.text, "note": d.note, "pictures": [base64.b64encode(p).decode() for p in d.pictures], "parts": rows}
    except Refused as e:
        found = {"refused": [e.error["code"], str(e), e.status]}
    said = json.dumps(found)
    if len(said) > memory // 10:        # the server has to take it in
        raise MemoryError("%d MB of text" % (len(said) >> 20))
    print(said)


if __name__ == "__main__":
    main()
