"""My Bench: what the user has on the desk, such as a 3D printer. The user enters it in the settings, and all of it is optional. Agents hear it at the start of a chat, the
printed case is made for that printer, and one button opens the case in the slicer of the user.

What can be chosen, and what it means for a case, is in static/bench.json. The page reads it too, in static/bench.js.

Copyright (c) 2026 Keven Crick. SPDX-License-Identifier: MIT"""
from __future__ import annotations

import json
import math
import pathlib
import re
import subprocess
import tempfile
import threading

from . import documents, probe, programs
from .contract import Refused
from .media import write_private

CHOICES = json.loads((pathlib.Path(__file__).parent / "static" / "bench.json").read_text(encoding="utf-8"))
CASE = {"[Content_Types].xml", "_rels/.rels", "3D/3dmodel.model"}        # what is in the .3mf file of a case, and nothing else
CORE = b' xmlns="http://schemas.microsoft.com/3dmanufacturing/core/2015/02"'
LARGEST = 24 << 20                                  # bytes. A large case has 3 MB
AT_ONCE = 1.5                                       # seconds in which a program that can't start says so


def number(n):
    return "%g" % round(n, 2)


# what an agent hears

def about_printer(bench):
    bed, nozzle = bench.get("bed_mm"), bench.get("nozzle_mm")
    known = filter(None, [bench.get("printer") if bench.get("printer") != "Custom" else None, bed and "prints up to %s mm" % " x ".join(map(number, bed)), nozzle and "%s mm nozzle" % number(nozzle), bench.get("filament")])
    return ", ".join(known)


def words(bench):
    """-> at most two lines, and nothing if the user has entered nothing"""
    printer, desk = about_printer(bench), []
    tools = [name[0].lower() + name[1:] for tool, name in CHOICES["tools"].items() if tool in bench.get("tools", ()) and not (tool == "printer" and printer)]
    if tools:
        desk.append("The user's tools: %s." % ", ".join(tools))
    if "region" in bench:
        desk.append("The user's region, for shops and mains voltage: %s." % bench["region"])
    return "\n".join(filter(None, [printer and "The user's 3D printer: %s." % printer, " ".join(desk)]))


def for_print(bench, slicers, cad):
    """What the skill print3d-enclosure leaves open -> {name: text}"""
    nozzle, filament = bench.get("nozzle_mm", 0.4), bench.get("filament", "PLA")
    more, air = dict(map(tuple, CHOICES["nozzles"]))[nozzle], CHOICES["filaments"][filament]
    walls = sorted({math.ceil(mm / nozzle - 1e-6) * nozzle for mm in (1.6, 2.4)})
    printer = about_printer(bench)
    return {
        "printer": "%s These numbers are for a %s mm nozzle and %s." % ("The user's printer: %s." % printer if printer else "The user hasn't entered a printer under My Bench in the settings.", number(nozzle), filament),
        "walls": "walls of %s mm, which are whole lines. %s mm of room on each side of a board, %s for a lid that slides, 0.1 for one that clamps." % (" or ".join(map(number, walls)), number(air["room"] + more), number(air["lid"] + more)),
        "slicer": " ".join("%s is on this computer. %s" % (s["name"], s["cli"]) for s in slicers) or "Hardwire finds none on this computer, so the user opens the file where theirs is.",
        "cad": " ".join(cad)}


# the case in the user's slicer

def check(data):
    """Is this the .3mf file of a case, as the page makes it? One that a slicer has saved can hold more, such as scripts that run when it slices, so only the three parts of a plain one are let through."""
    def wrong(why):
        raise Refused("wrong_file", "This is not a .3mf file of a case: %s." % why)
    if data[:4] != b"PK\3\4":
        wrong("it doesn't begin like one")
    try:
        z = documents.Zip(data)
        if sorted(z.names) != sorted(CASE):
            wrong("it has other parts than " + ", ".join(sorted(CASE)))
        parts = {name: z.read(name) for name in z.names}        # that also compares the checksums
        tree = {name: documents.xml_tree(part) for name, part in parts.items()}["3D/3dmodel.model"]
    except Refused:
        raise
    except Exception as e:                          # a damaged file can break a reader in any way
        wrong("%s: %s" % (type(e).__name__, e))
    if tree.tag != "model" or CORE not in parts["3D/3dmodel.model"][:1000] or tree.get("unit") != "millimeter":
        wrong("its model has another format or unit")
    bodies = tree.findall("resources/object")
    if not bodies or {b.get("id") for b in bodies} != {i.get("objectid") for i in tree.findall("build/item")}:
        wrong("it doesn't say what to print")
    for body in bodies:
        corners, faces = len(body.findall("mesh/vertices/vertex")), body.findall("mesh/triangles/triangle")
        if not faces or not all(re.fullmatch(r"[0-9]{1,9}", f.get(v, "")) and int(f.get(v)) < corners for f in faces for v in ("v1", "v2", "v3")):
            wrong("%s has faces without corners" % (body.get("name") or "a part"))


def ours(path):
    """Is this file a case that nobody has worked on since? What a slicer has saved has more in it."""
    try:
        return path.is_file() and path.stat().st_size <= LARGEST and check(path.read_bytes()) is None
    except (Refused, OSError):
        return False


def place(folder, name):
    """Where a case of this name goes in the folder of a chat. A project that the user has saved there from the slicer, under the same name, stays: then this one gets a number."""
    if not re.fullmatch(r"[A-Za-z0-9._-]{1,100}\.3mf", name):
        raise Refused("invalid_arguments", "The name of the file can have only letters, digits, dots and dashes, and ends in .3mf.", problems=[{"field": "name", "message": "does not have the right form"}])
    for n in range(1, 100):
        path = (folder / (name if n == 1 else "%s-%d.3mf" % (name[:-4], n))).resolve()         # follows links, so that none leads out of the folder
        if path.parent != folder:
            raise Refused("invalid_arguments", "%s is outside the folder of this chat, %s." % (name, folder), problems=[{"field": "name", "message": "leads out of the folder"}])
        if not path.exists() or ours(path):
            return path
    raise Refused("exists", "There are too many files called %s in %s." % (name, folder), 409)


def open_slicer(r):
    """Keep the case in the folder of the chat and open it in a slicer. Which program that is, only probe.slicers() says; the page can only choose one of those."""
    folder, wanted = pathlib.Path(r.app.chat(r.query.get("session")).row["cwd"]).resolve(), r.query.get("slicer", "")
    there = probe.slicers()
    slicer = next((s for s in there if s["id"] == wanted), None)
    if slicer is None:
        raise Refused("tool_missing", "That slicer is not on this computer.", 409, problems=[{"field": "slicer", "message": "was not found", "accepted": [s["id"] for s in there]}])
    if len(r.data) > LARGEST:
        raise Refused("too_large", "That is too large for a case. The most is %d MB." % (LARGEST >> 20), 413)
    path = place(folder, r.query.get("name", ""))
    check(r.data)
    try:
        write_private(path, r.data)
    except OSError as e:
        raise Refused("not_possible", "Can't write %s: %s" % (path, e.strerror), 409)
    launch(slicer, path)
    return {"slicer": slicer["name"], "path": str(path)}


def launch(slicer, path):
    """It stays open when Hardwire ends. What it says goes to a file, because nobody would empty a pipe."""
    with tempfile.TemporaryFile() as said:
        p = programs.start([a.replace("{}", str(path)) for a in slicer["start"]], cwd=path.parent, stdin=subprocess.DEVNULL, stdout=said, stderr=subprocess.STDOUT, env=programs.environment())
        try:
            failed = p.wait(AT_ONCE)
        except subprocess.TimeoutExpired:
            threading.Thread(target=p.wait, daemon=True).start()        # or it would stay in the list of programs after its end
            return
        if failed:
            said.seek(0)
            lines = said.read(1 << 20).decode(errors="replace").strip().splitlines()[-12:]
            raise Refused("cannot_start", "%s ended at once. The case is in %s.%s" % (slicer["name"], path, " It said: " + lines[-1][:300] if lines else ""), 409, last_lines=lines or None)
