"""Know-how that an agent loads when it needs it: skills/<name>.md in sections, and registers/<chip>.json.

The format of a skill is described in docs/ARCHITECTURE.md. A register file looks like this:

    {"chip": "esp32-s3", "source": "https://...", "blocks": {"GPIO": {"base": "0x60004000", "about": "...",
     "registers": {"OUT": {"offset": "0x4", "about": "output level of GPIO0 to 31", "fields": {"DATA": ["31:0", "..."]}}}}}}

A block with "like": "UART0" instead of registers has those of UART0, at its own base. A register with "row": [0, 256, "0x4"] stands for
256 equal ones, 4 bytes apart; its name has # in place of the number. skills/bare-metal/svd2regs.py makes these files.

Copyright (c) 2026 Keven Crick. SPDX-License-Identifier: MIT"""
from __future__ import annotations

import difflib
import functools
import json
import pathlib
import re

from .contract import Refused

HERE = pathlib.Path(__file__).parent
SECTION = re.compile(r"^## ([a-z0-9-]+): (.+)$", re.M)
extra = []                                          # folders with the user's own register files; set at start
here = {}                                           # name of a skill: a function that says what its text leaves open, because it depends on this computer -> {word: text}; set at start


@functools.cache
def skills():
    """-> {name: {title, when, always, sections: {id: {title, needs, text}}}}"""
    found = {}
    for path in sorted((HERE / "skills").glob("*.md")):
        head, *parts = SECTION.split(path.read_text(encoding="utf-8").replace("{dir}", str(path.with_suffix(""))))
        title, when, always = re.match(r"# (.+)\nWhen: (.+)\n([\s\S]*)", head).groups()
        sections = {}
        for id, name, text in zip(parts[::3], parts[1::3], parts[2::3]):
            needs = re.match(r"\s*Needs: (.+)\n", text)
            sections[id] = {"title": name, "needs": re.split(r"[,\s]+", needs[1].strip()) if needs else [], "text": text[needs.end() if needs else 0:].strip()}
        for page in sorted(path.with_suffix("").glob("*.md")):
            heading, text = page.read_text(encoding="utf-8").replace("\r", "").replace("{dir}", str(path.with_suffix(""))).partition("\n")[::2]
            sections[page.stem] = {"title": heading.removeprefix("# "), "needs": [], "text": text.strip()}
        found[path.stem] = {"title": title, "when": when, "always": always.strip(), "sections": sections}
    return found


def open_skill(name, section=""):
    """-> text: the list of sections, or one section with what it needs."""
    if name not in skills():
        raise Refused("not_found", "There is no skill %r." % name, 404, problems=[{"field": "query", "message": "is not a skill", "accepted": ["skill:" + s for s in skills()]}])
    skill = skills()[name]
    if name in here:
        skill = {**skill, "always": functools.reduce(lambda text, said: text.replace("{%s}" % said[0], said[1]), here[name]().items(), skill["always"])}
    if not section:
        rows = ["skill:%s/%s  %s (%d characters)" % (name, id, s["title"], len(s["text"])) for id, s in skill["sections"].items()]
        return "\n".join(["# " + skill["title"], skill["always"], *(["", "Open the one you need with find:", *rows] if rows else [])])
    if section not in skill["sections"]:
        raise Refused("not_found", "The skill %s has no section %r." % (name, section), 404,
                      problems=[{"field": "query", "message": "is not a section", "accepted": ["skill:%s/%s" % (name, s) for s in skill["sections"]]}])
    wanted = [*skill["sections"][section]["needs"], section]
    return "\n\n".join([skill["always"], *("## %s\n%s" % (skill["sections"][s]["title"], skill["sections"][s]["text"]) for s in wanted)])


def chip_registers(chip):
    """A file of the user replaces ours for the same chip."""
    plain = lambda s: re.sub(r"[^a-z0-9]", "", s.lower())       # esp32s3 is esp32-s3
    have = {plain(p.stem): p for folder in (HERE / "registers", *extra) for p in sorted(folder.glob("*.json"))}
    if plain(chip) not in have:
        raise Refused("not_found", "There is no register file for %r." % chip, 404, problems=[{"field": "query", "message": "is not a chip with a register file", "accepted": ["reg:%s <name>" % p.stem for p in have.values()]}])
    path = have[plain(chip)]
    return read_registers(path, path.stat().st_mtime_ns)


@functools.lru_cache(4)
def read_registers(path, changed):
    data = json.loads(path.read_text(encoding="utf-8"))
    for block in data["blocks"].values():
        if "like" in block:
            block["registers"] = data["blocks"][block["like"]]["registers"]
    return data


def find_register(registers, name):
    """-> (register, its offset), or None. A row of equal registers is written once: FUNC5_IN_SEL_CFG is number 5 of FUNC#_IN_SEL_CFG."""
    if name in registers:
        return registers[name], int(registers[name]["offset"], 16)
    for number in re.finditer(r"\d+", name):
        r = registers.get(name[:number.start()] + "#" + name[number.end():])
        if r and 0 <= int(number[0]) - r["row"][0] < r["row"][1]:
            return r, int(r["offset"], 16) + (int(number[0]) - r["row"][0]) * int(r["row"][2], 16)
    return None


def at_address(blocks, address):
    """-> [(block, name, register, offset)] of what lies at this address"""
    found = []
    for b, block in blocks.items():
        for n, r in block["registers"].items():
            first, count, step = r.get("row", [0, 1, "0x4"])
            number, rest = divmod(address - int(block["base"], 16) - int(r["offset"], 16), int(step, 16))
            if 0 <= number < count and rest < (4 if int(block["base"], 16) else 1):         # AVR has base 0 and registers of one byte
                found.append((b, n.replace("#", str(first + number)) if "row" in r else n, r, int(r["offset"], 16) + number * int(step, 16)))
    return found


def open_registers(chip, words):
    """-> text. words is GPIO.OUT or OUT for one register, GPIO for a block, 0x60004004 for what is there, anything else to search, nothing
    for the list of blocks."""
    data, words = chip_registers(chip), words.strip()
    blocks = data["blocks"]
    name, _, register = words.upper().partition(".")
    head = lambda b, n, r, offset: "%s.%s at 0x%08x" % (b, n, int(blocks[b]["base"], 16) + offset)
    if not words:
        return "\n".join(["Register blocks of %s. Source: %s" % (data["chip"], data["source"]), *("%s %s  %s" % (b["base"], n, b["about"]) for n, b in blocks.items())])
    if name in blocks and not register:
        block = blocks[name]
        return "\n".join(["%s at %s  %s" % (name, block["base"], block["about"]), *("%s %s  %s" % (r["offset"], n, r["about"]) for n, r in block["registers"].items())])
    if re.fullmatch(r"0x[0-9a-f]+", words, re.I):
        hits = at_address(blocks, int(words, 16))
    else:
        inside = [name] if name in blocks else blocks
        hits = [(b, register or name, *found) for b in inside if (found := find_register(blocks[b]["registers"], register or name))]
    for wide in (False, True):                          # first in the registers alone, then also in what is said about their block
        want = re.split(r"[\s.]+", words.lower())
        hits = hits or [(b, n, r, int(r["offset"], 16)) for b, block in blocks.items() if "like" not in block for n, r in block["registers"].items()
                        if all(w in " ".join([b, n, r["about"], *r.get("fields", {}), block["about"] if wide else ""]).lower() for w in want)]
    if not hits:
        near = difflib.get_close_matches(register, blocks[name]["registers"], 8, 0.5) if name in blocks else sorted(blocks)
        raise Refused("not_found", "No register of %s matches %r." % (data["chip"], words), 404, problems=[{"field": "query", "message": "matches nothing", "accepted": near}])
    b, n, r, offset = hits[0]
    if all(h[2].get("fields") == r.get("fields") and h[1] == n for h in hits):         # one register, perhaps in several equal blocks
        same = ["The same in " + ", ".join(head(*h) for h in hits[1:])] if hits[1:] else []
        return "\n".join(["%s (%s + 0x%x)  %s" % (head(*hits[0]), blocks[b]["base"], offset, r["about"]), *("  bits %s %s  %s" % (bits, f, about) for f, (bits, about) in r.get("fields", {}).items()), *same])
    family = ["%s has the registers of %s at %s" % (n, block["like"], block["base"]) for n, block in blocks.items() if block.get("like") in {h[0] for h in hits}]
    return "\n".join([*(head(*h) + "  " + h[2]["about"] for h in hits[:30]), *(["... and %d more. Add a word." % (len(hits) - 30)] if hits[30:] else []), *family])
