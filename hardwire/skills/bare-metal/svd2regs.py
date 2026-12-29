"""Make a register file for Hardwire from the SVD file of a chip maker, or from Microchip's ATDF file.

    python3 svd2regs.py CHIP.svd                       which blocks the file has
    python3 svd2regs.py CHIP.svd --chip stm32g0 --source https://... --licence Apache-2.0 --blocks 'RCC,GPIO*,USART*'
    python3 svd2regs.py CHIP.svd --chip stm32g0        again, from a newer SVD file

It writes registers/<chip>.json in the data folder of Hardwire, or --out FILE. After that find("reg:stm32g0 RCC.AHBENR") works.

The second run keeps from the old file which blocks it has, the "about" and "only" of each block, and "fixes". So improve those by hand.
only: ["RD_*", "!*_ERR"] takes just these registers of a block, without those after the "!". A fix corrects a mistake of the vendor's file: ["RNG.DATA", "offset", "0xb0", "why"].
The second part is base, like, offset, about, fields, remove, or bits for a field, which is written BLOCK.REGISTER/FIELD. * stands for any text.

Three things keep the files small. A block with "like": "UART0" has the registers of UART0. A register with "row": [0, 256, "0x4"] is
a row of 256 equal registers, 4 bytes apart; # stands for the number, so FUNC5_IN_SEL_CFG is in the row FUNC#_IN_SEL_CFG. Equal fields
are one field with n: MODERn at 2*n+1:2*n.

Copyright (c) 2026 Keven Crick. SPDX-License-Identifier: MIT"""
import argparse
import copy
import fnmatch
import itertools
import json
import os
import pathlib
import re
import sys
import xml.etree.ElementTree as ET

OURS = pathlib.Path(__file__).resolve().parents[2] / "registers"
YOURS = pathlib.Path(os.environ.get("HARDWIRE_HOME") or "~/.hardwire").expanduser() / "registers"
CLUTTER = [(r"\b\d+'b([01]+)\b", lambda m: str(int(m[1], 2))), (r"\b\d+'h([0-9a-f]+)\b", lambda m: "0x" + m[1] if len(m[1]) > 1 else str(int(m[1], 16))),
           (r"\b\d+'d(\d+)\b", r"\1"), (r"^Description (collection|cluster): ", ""), (r"^(This|The) (register|field|bit)s? (is|are) used to ", ""),
           (r"^(This is |This |The )?(the )?(raw interrupt|interrupt raw|raw|raw interrupt status|raw status|interrupt raw status) bit( for the interrupt| for \w+ interrupt)?(\.| turns to high level| is triggered| triggered)+ ", ""),
           (r"^(This|These) (register|field|bit)s? ", ""), (r"^(Set|Configure) this bit (high )?to (?=.*\b[01] ?[:=])", ""), (r"^(Set|Configure) this bit (high )?to ", "1: "), (r"^(Configures|Represents) whether or not to (?=.*\b[01] ?[:=])", ""),
           (r"^(Configures|Represents) whether or not to ", "1: "), (r"^needs?[ _](add|to add)? ?(des|desc|description)$|^\**(register )?description\**$|^(reserved|a|-|\.|null|n/a)$", ""), (r"[\s*]*\*{4,}[\s*]*", " "), ("%s", "n")]
EVENTS = (["generated", "notgenerated"], ["trigger"], ["clear"], ["set"])  # value names that say nothing


def number(text):
    text = text.strip().lower()
    return int(text[1:].replace("x", "0"), 2) if text.startswith("#") else int(text, 16 if text.startswith("0x") else 10)


def tidy(text, limit):
    text = re.sub(r"\s+", " ", re.sub(r"<[^<>]{1,20}>|\\n", " ", text or "")).strip().rstrip(".")
    for pattern, short in CLUTTER:
        text = re.sub(pattern, short, text, flags=re.I)
    if len(text) > limit:
        end = max(text.rfind(s, 0, limit) for s in (". ", "; "))
        text = text[:end] if end > limit / 2 else text[:text.rfind(" ", 0, limit - 4)] + " ..."
    return text.strip()


def names(element):
    """-> [(name, extra offset)]: one, or all elements of an SVD array."""
    name, dim = element.findtext("name").strip(), element.findtext("dim")
    if not dim:
        return [(name, 0)]
    step, index = number(element.findtext("dimIncrement")), element.findtext("dimIndex") or "0-%d" % (number(dim) - 1)
    span = re.fullmatch(r"\s*(\d+)-(\d+)\s*", index)
    index = [str(i) for i in range(int(span[1]), int(span[2]) + 1)] if span else [i.strip() for i in index.split(",")]
    return [(name.replace("[%s]", i).replace("%s", i), step * k) for k, i in enumerate(index[:number(dim)])]


def derived(element, root, tag):
    """An element with derivedFrom gets everything it doesn't have itself from the other one. DMA.DATE is the DATE in DMA, not the first in the file."""
    if element.get("derivedFrom"):
        *outer, want = element.get("derivedFrom").split(".")
        place = root
        for name in outer:
            place = next(e for e in place.iter() if e.tag in ("peripheral", "cluster", "register") and e.findtext("name") == name)
        other = next(e for e in place.iter(tag) if e.findtext("name") == want)
        element = copy.deepcopy(element)
        have = {child.tag for child in element}
        element.extend(child for child in derived(other, root, tag) if child.tag not in have)
    return element


def field(f, access):
    if f.find("bitRange") is not None:
        high, low = map(int, re.findall(r"\d+", f.findtext("bitRange")))
    elif f.find("lsb") is not None:
        high, low = number(f.findtext("msb")), number(f.findtext("lsb"))
    else:
        low = number(f.findtext("bitOffset"))
        high = low + number(f.findtext("bitWidth") or "1") - 1
    values = {}
    for v in f.iter("enumeratedValue"):
        if v.findtext("value"):
            name, text = v.findtext("name") or "", tidy(v.findtext("description"), 60)
            values[number(v.findtext("value"))] = text if text and len(text) < 40 and not text.lower().startswith(name.lower()) or not name else name
    about = tidy(f.findtext("description"), 160)
    if values and sorted(v.lower() for v in values.values()) not in EVENTS:
        about += (". " if about else "") + ", ".join("%d %s" % item for item in values.items())
    if f.findtext("access") in ("read-only", "write-only") and f.findtext("access") != access:
        about += " (%s)" % f.findtext("access").replace("-", " ")
    return high, low, about.strip()


def registers(parent, root, prefix, offset, access, reset, found):
    for child in parent:
        if child.tag == "cluster":
            child = derived(child, root, "cluster")
            for name, extra in names(child):
                registers(child, root, prefix + name + ".", offset + number(child.findtext("addressOffset")) + extra, access, reset, found)
        elif child.tag == "register":
            child = derived(child, root, "register")
            fields = [f for f in (derived(f, root, "field") for f in child.iterfind("fields/field")) if not re.match("reserved", f.findtext("name"), re.I)]
            kinds = {f.findtext("access") for f in fields}
            own = child.findtext("access") or (kinds.pop() if len(kinds) == 1 else None) or access
            bits = {}
            for f in fields:
                high, low, about = field(f, own)
                for name, extra in names(f):
                    bits[name.upper()] = ["%d:%d" % (high + extra, low + extra) if high > low else str(low + extra), about]
            for name, extra in names(child):
                found[(prefix + name).upper()] = {"offset": offset + number(child.findtext("addressOffset")) + extra, "about": tidy(child.findtext("description"), 160),
                                                  "access": own, "reset": number(child.findtext("resetValue") or reset), "fields": dict(bits)}


def read_svd(root):
    """-> {block: {base, about, interrupts, like or registers}}"""
    blocks = {}
    for p in root.iter("peripheral"):
        for name, extra in names(p):
            block = blocks[name.upper()] = {"base": number(p.findtext("baseAddress")) + extra, "about": tidy(p.findtext("description"), 160),
                                            "interrupts": {i.findtext("name"): number(i.findtext("value")) for i in p.iterfind("interrupt")}}
            if p.get("derivedFrom") and p.find("registers") is None:
                block["like"] = p.get("derivedFrom").upper()
                block["about"] = block["about"] or blocks[block["like"]]["about"]
            else:
                p = derived(p, root, "peripheral")
                block["registers"] = {}
                registers(p.find("registers") if p.find("registers") is not None else (), root, "", 0, p.findtext("access") or root.findtext("access") or "read-write",
                          p.findtext("resetValue") or root.findtext("resetValue") or "0", block["registers"])
    return blocks


def unit_of(interrupt):
    """Which unit of an AVR an interrupt belongs to. The file says it only for newer chips, but the names do for the others."""
    name = interrupt.get("name").upper()
    for pattern, unit in ((r"TIMER(\d)_", r"TC\1"), (r"USART(\d)_", r"USART\1"), (r"USART_", "USART0"), (r"(PC)?INT\d", "EXINT"), (r"USB_", "USB_DEVICE"),
                          (r"EE_", "EEPROM"), (r"ANALOG_COMP", "AC"), (r"SPI_", "SPI")):
        if m := re.match(pattern, name):
            return m.expand(unit)
    return interrupt.get("module-instance") or name


def read_atdf(root):
    """AVR: the base is 0 and the offset is the address for lds and sts. The first 64 registers also have an I/O address for in, out, sbi."""
    blocks, modules = {}, {m.get("name"): m for m in root.iterfind("modules/module")}
    for instance in root.iterfind("devices/device/peripherals/module/instance"):
        for group in instance.iterfind("register-group"):
            module = next(m for m in modules.values() if m.find("register-group[@name='%s']" % group.get("name-in-module")) is not None)
            if group.get("address-space") != "data":
                continue
            block = blocks[group.get("name").upper()] = {"base": 0, "about": tidy(module.get("caption"), 160), "registers": {}}
            block["interrupts"] = {i.get("name"): number(i.get("index")) for i in root.iterfind("devices/device/interrupts/interrupt") if unit_of(i) == instance.get("name")}
            for r in module.find("register-group[@name='%s']" % group.get("name-in-module")).iterfind("register"):
                at, fields = number(r.get("offset")), {}
                for f in r.iterfind("bitfield"):
                    bits = [b for b in range(16) if number(f.get("mask")) >> b & 1]
                    values = module.find("value-group[@name='%s']" % f.get("values"))
                    text = tidy(f.get("caption"), 120) + (". " + ", ".join("%d %s" % (number(v.get("value")), v.get("caption")) for v in values) if values is not None else "")
                    whole = len(bits) > 1 and bits == list(range(bits[0], bits[-1] + 1))
                    fields[f.get("name").upper()] = ["%d:%d" % (bits[-1], bits[0]) if whole else ",".join(map(str, reversed(bits))), text]
                block["registers"][r.get("name").upper()] = {"offset": at, "about": tidy(r.get("caption"), 120) + (" (I/O address 0x%02x)" % (at - 0x20) if at < 0x60 else ""),
                                                             "access": {"R": "read-only", "W": "write-only"}.get(r.get("rw"), "read-write"), "reset": number(r.get("initval") or "0"), "fields": fields}
    return blocks


def correct(blocks, fixes):
    for what, part, value, _ in fixes:
        name, _, rest = what.partition(".")
        register, _, bits = rest.partition("/")
        if not register:
            blocks[name][part] = number(value) if part == "base" else value
            if part == "like":
                blocks[name].pop("registers", None)
            continue
        found = blocks[name]["registers"]
        hit = fnmatch.filter(found, register)
        if not hit:
            sys.exit("This fix fits nothing: " + what)
        for n in hit:
            if bits and part == "remove":
                found[n]["fields"] = {f: v for f, v in found[n]["fields"].items() if not fnmatch.fnmatchcase(f, bits)}
            elif bits:
                found[n]["fields"].setdefault(bits, ["", ""])[0 if part == "bits" else 1] = value
            elif part == "remove":
                del found[n]
            else:
                found[n][part] = number(value) if part == "offset" else value


def field_rows(fields):
    """Four or more fields that differ only in a number become one: MODER0 at 1:0, MODER1 at 3:2 ... are MODERn at 2*n+1:2*n."""
    groups, out = {}, {}
    for name, (bits, about) in fields.items():
        for n in re.finditer(r"\d+", name):
            if re.fullmatch(r"\d+(:\d+)?", bits):
                ends = [int(b) for b in bits.split(":")]
                groups.setdefault((name[:n.start()] + "n" + name[n.end():], ends[0] - ends[-1], re.sub(r"\d+", "#", about)), []).append((int(n[0]), ends[-1], name))
    row_of = {}
    for (key, width, _), members in sorted(groups.items(), key=lambda item: -len(item[1])):
        numbers, lows, these = (list(x) for x in zip(*sorted(members)))
        steps = {b - a for a, b in zip(lows, lows[1:])}
        about = common([fields[n][1] for n in these], numbers)
        if len(these) < 4 or len(steps) > 1 or min(steps) < 1 or numbers[-1] - numbers[0] != len(these) - 1 or about is None or key in {k for k, _ in row_of.values()} or set(these) & set(row_of):
            continue
        step = steps.pop()
        at = ["%sn%s" % ("%d*" % step if step > 1 else "", "%+d" % more if more else "") for more in (lows[0] - step * numbers[0] + width, lows[0] - step * numbers[0])]
        row_of.update(dict.fromkeys(these, (key, [":".join(at) if width else at[0], (about.replace("#", "n") + " (n = %d to %d)" % (numbers[0], numbers[-1])).strip()])))
    for name, value in fields.items():
        key, value = row_of.get(name, (name, value))
        out.setdefault(key, value)
    return out


def shorter(found):
    """What is there twice is dropped: a single field that repeats its register, and the texts of INT_ST, INT_ENA, INT_CLR, which repeat INT_RAW."""
    for name, r in found.items():
        raw = re.sub(r"_(ST|ENA|CLR)(?=\d*$|_CH\d+$)", "_RAW", name) if "INT" in name else name
        if raw != name and raw in found:
            r["fields"] = {f: [bits, ""] for f, (bits, _) in r["fields"].items()}
            r["about"] += (". " if r["about"] else "") + "Bits as in " + raw
        elif len(r["fields"]) == 1:
            f, (bits, about) = next(iter(r["fields"].items()))
            twice = about.lower() in r["about"].lower() or f == name and r["about"]
            r["fields"] = {} if twice and bits == "31:0" else {f: [bits, "" if twice else about]}
        r["fields"] = field_rows(r["fields"])
        if not r["about"]:
            r["about"] = ", ".join(list(r["fields"])[:5]).lower() + (", ..." if len(r["fields"]) > 5 else "") or name.lower()
    return found


def common(texts, numbers):
    """-> the text they all have, with # where each has its own number, or None if they differ in another way."""
    out = []
    for column in zip(*(re.split(r"(\d+)", t) for t in texts), strict=True):
        if len(set(column)) > 1 and [int(c) if c.isdigit() else c for c in column] != numbers:
            return None
        out.append(column[0] if len(set(column)) == 1 else "#")
    return "".join(out)


def shared(texts):
    """-> the words with which they all begin, and those with which they all end, if there are more than one: Slope of ... piecewise linear function"""
    same = lambda texts: [column[0] for column in itertools.takewhile(lambda column: len(set(column)) == 1, zip(*texts))]
    first = same(t.split() for t in texts)
    last = same(t.split()[len(first):][::-1] for t in texts)[::-1]
    if len(last) > 1:
        return " ... ".join(" ".join(words) for words in (first, last) if words)
    return re.sub(r"( (of|for|to|the|in|from|and|a))+$", "", " ".join(first))


def rows(found):
    """Three or more registers that differ only in a number become one row."""
    groups, row_of, first = {}, {}, {}
    for name, r in found.items():
        for n in re.finditer(r"\d+", name):
            key = name[:n.start()] + "#" + name[n.end():]
            groups.setdefault((key, re.sub(r"\d+", "#", json.dumps([r["fields"], r["access"]]))), []).append((int(n[0]), name))
    for (key, _), members in sorted(groups.items(), key=lambda item: -len(item[1])):
        numbers, these = zip(*sorted(members))
        numbers, all_r = list(numbers), [found[n] for n in these]
        steps = {b["offset"] - a["offset"] for a, b in zip(all_r, all_r[1:])}
        fields = common([json.dumps(r["fields"]) for r in all_r], numbers)
        if len(these) < 3 or len(steps) > 1 or min(steps) < 1 or numbers[-1] - numbers[0] != len(these) - 1 or fields is None or key in row_of.values() or set(these) & set(row_of):
            continue
        about = common([r["about"] for r in all_r], numbers) if len({len(re.split(r"\d+", r["about"])) for r in all_r}) == 1 else None
        about = about or shared([r["about"] for r in all_r]) or all_r[0]["about"]
        all_r[0].update(fields=json.loads(fields), row=[numbers[0], len(these), "0x%x" % steps.pop()], reset=all_r[0]["reset"] if len({r["reset"] for r in all_r}) == 1 else 0)
        all_r[0]["about"] = about + " (# = %d to %d, every %s)" % (numbers[0], numbers[-1], all_r[0]["row"][2])
        row_of.update(dict.fromkeys(these, key))
        first[key] = all_r[0]
    out = {}
    for name, r in found.items():
        key = row_of.get(name, name)
        out.setdefault(key, first.get(key, r))
    return out


def chosen_by(only, name):
    yes, no = [p for p in only if p[0] != "!"], [p[1:] for p in only if p[0] == "!"]
    return any(fnmatch.fnmatchcase(name, p) for p in yes or "*") and not any(fnmatch.fnmatchcase(name, p) for p in no)


def line(r):
    about = r["about"] + (" (%s)" % r["access"].replace("-", " ") if r["access"] in ("read-only", "write-only") else "") + (". After reset 0x%x" % r["reset"] if r["reset"] else "")
    return json.dumps({"offset": "0x%x" % r["offset"], **({"row": r["row"]} if "row" in r else {}), "about": about.strip(" ."), **({"fields": r["fields"]} if r["fields"] else {})}, ensure_ascii=False)


def write(path, head, blocks):
    text = [json.dumps(head, ensure_ascii=False, indent=1)[:-2] + ',\n "blocks": {']
    for i, (name, b) in enumerate(blocks.items()):
        said = b["about"] + (". Interrupt: " + ", ".join("%s %d" % item for item in b["interrupts"].items()) if b["interrupts"] else "")
        start = {"base": "0x%08x" % b["base"], "about": said, **{k: b[k] for k in ("only", "like") if b.get(k)}}
        text.append(("," if i else "") + "\n  %s: %s" % (json.dumps(name), json.dumps(start, ensure_ascii=False)[:-1]))
        text.append('}' if "like" in b else ', "registers": {\n   ' + ",\n   ".join("%s: %s" % (json.dumps(n), line(r)) for n, r in b["registers"].items()) + "}}")
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_text("".join(text) + "\n }\n}\n", encoding="utf-8")


def main():
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument("file")
    ap.add_argument("--chip")
    ap.add_argument("--source")
    ap.add_argument("--licence")
    ap.add_argument("--blocks", help="names with commas; * and ? work")
    ap.add_argument("--out", type=pathlib.Path)
    a = ap.parse_args()
    if a.chip and not re.fullmatch(r"[a-z0-9-]+", a.chip):          # it becomes the name of a file
        sys.exit("--chip %r: only small letters, digits and - are allowed, such as stm32g0." % a.chip)
    root = ET.parse(a.file).getroot()
    blocks = read_atdf(root) if root.tag == "avr-tools-device-file" else read_svd(root)
    if not a.chip:
        for name, b in blocks.items():
            print("%s at 0x%08x  %s  %s" % (name, b["base"], "like " + b["like"] if "like" in b else "%d registers" % len(b["registers"]), b["about"]))
        return
    out = a.out or YOURS / (a.chip + ".json")
    before = next((p for p in (out, OURS / out.name) if p.exists()), None)
    old = json.loads(before.read_text(encoding="utf-8")) if before else {}
    if not (a.source or old.get("source")):
        sys.exit("--source is missing: where does this file come from?")
    correct(blocks, old.get("fixes", []))
    wanted = [n for p in a.blocks.upper().split(",") for n in blocks if fnmatch.fnmatchcase(n, p)] if a.blocks else list(old.get("blocks", blocks))
    chosen = {name: blocks[name] for name in wanted}
    for name, b in chosen.items():
        before = old.get("blocks", {}).get(name, {})
        b["about"] = re.sub(r"(\. )?Interrupt: .*", "", before.get("about", b["about"]))
        b["only"] = before.get("only")
        if b.get("like") and b["like"] not in chosen:
            b["registers"] = copy.deepcopy(blocks[b.pop("like")]["registers"])
        if "registers" in b:
            b["registers"] = rows(shorter({n: r for n, r in b["registers"].items() if chosen_by(b["only"] or [], n)}))
    head = {"chip": a.chip, "source": a.source or old["source"], "version": old.get("version") or root.findtext("version"), "licence": a.licence or old.get("licence"), "fixes": old.get("fixes")}
    write(out, {k: v for k, v in head.items() if v}, chosen)
    print("%s: %d blocks, %d lines of registers, %d bytes" % (out, len(chosen), sum(len(b.get("registers", ())) for b in chosen.values()), out.stat().st_size))


if __name__ == "__main__":
    main()
