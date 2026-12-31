"""Board files: what each chip and board is, how to build for it and flash it, and which USB ids it has.

A file describes a chip. The chip itself can be used as a board (id esp32-s3: any board with that chip), and each entry under
boards is one more, with the values of the chip where it doesn't say otherwise.

Copyright (c) 2026 Keven Crick. SPDX-License-Identifier: MIT"""
from __future__ import annotations

import difflib
import functools
import json
import os
import pathlib

from . import schema
from .contract import FOLDER, Refused

HERE = pathlib.Path(__file__).parent / "boards"
extra = []                                          # folders with the user's own files; set at start


def prints_to_pins(b, chip):
    """Whether Serial of an Arduino sketch goes to pins, although the chip has a USB port of its own. The settings for an Espressif chip in general do that, unless CDCOnBoot
    turns it around. The settings for a certain board know better."""
    fqbn, general = (x["build"].get("arduino", {}).get("fqbn", "") for x in (b, chip))
    return "serial TX" in chip.get("pins", {}) and any(u["id"] == "303a:1001" for u in chip["usb"]) and general and fqbn.split(":")[:3] == general.split(":")[:3] and "CDCOnBoot=cdc" not in fqbn


def read(path):
    """-> [board, ...] of one file, the chip first"""
    rules = json.loads((FOLDER / "board-manifest.schema.json").read_text(encoding="utf-8"))
    try:
        file = json.loads(path.read_text(encoding="utf-8"))
    except ValueError as e:
        raise Refused("bad_board_file", "%s is not valid JSON: %s" % (path, e))
    wrong = schema.problems(file, rules)
    if wrong:
        raise Refused("bad_board_file", "%s: %s" % (path, "; ".join("%(field)s %(message)s" % p for p in wrong)), problems=wrong)
    more = file.pop("boards", [])
    chip = {**file, "chip": file["id"]}
    joined = lambda b, key: [*b.get(key, []), *chip[key]]       # what is true for the chip is true for the board too
    found = [chip, *({**chip, "aliases": [], **b, "facts": joined(b, "facts"), "traps": joined(b, "traps"), "sources": joined(b, "sources"),
                      "build": {**chip["build"], **b.get("build", {})}, "usb": b.get("usb", []), "pins": {**chip.get("pins", {}), **b.get("pins", {})}} for b in more)]
    for b in found:
        if prints_to_pins(b, chip):
            b["traps"] = [*b["traps"], "In an Arduino sketch, Serial prints to GPIO%(serial TX)s and %(serial RX)s. To print over the chip's own USB port, use HWCDCSerial instead of Serial." % chip["pins"]]
    return found


@functools.cache
def all():
    """-> {id: board}. A file of the user replaces ours with the same id."""
    found = {}
    for folder in (HERE, *extra):
        for path in sorted(folder.glob("*.json")):
            found.update({b["id"]: b for b in read(path)})
    return found


def get(id):
    if id not in all():
        near = difflib.get_close_matches(id.lower(), all(), 5, 0.4)
        only = " The accepted ones only have a similar name: a variant, such as Pro, Plus or Sense, is another board, and its pins can differ."
        raise Refused("not_found", "Hardwire doesn't know the board %r. Its pins are in the documents and source files of its maker, and lookup finds those." % id + only * bool(near), 404, problems=[{"field": "board", "message": "is not a known board", "accepted": near or sorted(all())}])
    return all()[id]


def find(name):
    """By id, name or alias, also with spaces and capitals, or sim:<id>."""
    plain = lambda s: "".join(c for c in s.lower() if c.isalnum())
    want = plain(name.removeprefix("sim:"))
    return next((b for b in all().values() if want in (plain(b["id"]), plain(b["name"]), *map(plain, b.get("aliases", [])))), None) or get(name)


def listing(app):
    """All of them by chip, for an agent that has to choose one"""
    def say(b):
        sim, screen = b.get("sim"), b.get("screen")
        more = [*(["virtual" if sim["runner"] == "browser" else "virtual, serial output only"] if sim and app.sims.available(b)["available"] else []),
                *(["display %dx%d%s" % (screen["w"], screen["h"], " with touch" if "touch" in screen else "")] if screen else [])]
        return b["id"] + (" (%s)" % ", ".join(more) if more else "")
    chips = [b for b in all().values() if b["id"] == b["chip"]]
    return "\n".join(["Every board, by chip. A virtual one runs in the page, with whatever is wired to it. Open one with board:<id>.",
                      *("- " + ": ".join(filter(None, [say(c), ", ".join(say(b) for b in all().values() if b["chip"] == c["id"] != b["id"])])) for c in chips)])


def row(app, b):
    """The board as the page's lists show it."""
    sim = b.get("sim")
    return {**{k: b[k] for k in ("id", "name", "chip", "vendor", "arch", "cpu", "flash_kb", "ram_kb")},
            "sim": sim and {"runner": sim["runner"], **app.sims.available(b)}}


def match(vid, pid, port):
    """What a USB id says -> {mode, chip, board, confidence, candidates}. port: whether it has a serial port."""
    hits = [(b, u["is"]) for b in all().values() for u in b["usb"] if u["id"].lower() == "%s:%s" % (vid, pid)]
    found, kinds = list({b["id"]: b for b, _ in hits}.values()), {kind for _, kind in hits}
    chips = {b["chip"] for b in found}
    # Some chips have one id for both; then only the program has a serial port.
    mode = "probe" if "probe" in kinds else "bootloader" if "bootloader" in kinds and not ("app" in kinds and port) else "app"
    if len(chips) != 1 or "bridge" in kinds or mode == "probe":
        return {"mode": mode, "chip": None, "board": None, "confidence": "guess" if hits else "none", "candidates": [b["id"] for b in found]}
    chip, family = found[0]["chip"], [b["id"] for b in all().values() if b["chip"] in chips]
    if len(found) == 1 and (found[0]["id"] != chip or len(family) == 1):
        return {"mode": mode, "chip": chip, "board": found[0]["id"], "confidence": "exact", "candidates": [found[0]["id"]]}
    return {"mode": mode, "chip": chip, "board": chip, "confidence": "likely", "candidates": family}


def own_usb(row):
    """Whether the USB port of an Espressif chip comes from the program on it, as with a USB keyboard. Such a port goes away when the chip restarts, the control lines
    don't restart it, and the debug port of the chip is off."""
    if (row["vid"], row["pid"]) == ("303a", "1001"):            # the chip's own port. Many programs use its id, too, but another name, which Windows doesn't tell
        return os.name != "nt" and row["product"] != "" and "JTAG" not in row["product"]
    says = match(row["vid"], row["pid"], True)
    return says["mode"] == "app" and (row["vid"] == "303a" and row["pid"] != "1002" or (says["chip"] or "").startswith("esp32"))        # 1002 is a USB adapter


def papers(b):
    """The documents of its makers. At GitHub there is only the code"""
    return [url for url in b["sources"] if not url.startswith("https://github.com/")]


def card(app, b, chat=None):
    """One screen about a board, for an agent."""
    have = {t["name"]: t for t in app.devices.tools()}
    state = lambda tool: "installed" if have[tool]["path"] else "not installed: %s" % have[tool]["get"]
    size = "%d KB flash, %g KB RAM%s" % (b["flash_kb"], b["ram_kb"], ", %d KB PSRAM" % b["psram_kb"] if "psram_kb" in b else "")
    lines = ["%s (board:%s). %s, %s. %s" % (b["name"], b["id"], b["chip"], b["cpu"], size)]
    lines += ["- " + f for f in b["facts"]]
    if b.get("traps"):
        lines += ["Traps:", *("- " + t for t in b["traps"])]
    if b.get("pins"):
        lines += ["Pins: " + ", ".join("%s %s" % p for p in b["pins"].items())]
    if b.get("screen"):
        s = b["screen"]
        lines += ["Screen: %s, %dx%d, %s%s" % (s["driver"], s["w"], s["h"], s["bus"], ", touch " + s["touch"] if "touch" in s else "")]
    if papers(b):
        lines += ["Documents, for lookup: " + " ".join(papers(b))]
    lines += ["Build with:"]
    for name, how in b["build"].items():
        lines += ["- %s (%s) %s" % (name, ", ".join(how.values()), state({"arduino": "arduino-cli"}.get(name, name)))]
    lines += ["Flash with (the first that works is used):", *("- %s, %s" % (m["with"], "needs no program" if m["with"] == "uf2" else state(m["with"])) for m in b["flash"])]
    lines += ["Image: .%s%s. Serial speed %d." % (b["image"]["format"], " at " + b["image"]["offset"] if "offset" in b["image"] else "", b.get("baud", 115200))]
    if b.get("sim"):
        there = app.sims.available(b)
        lines += ["Virtual board: device sim:%s, %s. %s" % (b["id"], "ready" if there["available"] else "not ready: %s" % there["get"], app.sims.about(b))]
        parts = app.sims.parts(b, chat)
        if parts:
            lines += ["Wired to the virtual board%s:" % ("" if chat and app.plan(chat)[0] else " until this chat has a wiring plan"), *("- %s: %s" % p for p in parts.items())]
    return "\n".join(lines)
