"""A build guide that somebody has saved as one .html file: what of the project can go into it, and how such a file becomes a plan again. The page makes it, see static/js/share.js.

Anybody can have made a file that comes in here. So nothing of it is opened or run: one block of JSON is taken out of its bytes, and everything else in it is ignored. The plan in that block is checked like one that an
agent sends, and what is wrong with the circuit Hardwire works out by itself. Programs and 3D models that come along go into a new folder, so they replace nothing. None of them is built or started.

Copyright (c) 2026 Keven Crick. SPDX-License-Identifier: MIT"""
from __future__ import annotations

import base64
import binascii
import json
import os
import pathlib
import re
import shutil
import threading
import unicodedata

from . import __version__, schematic, wiring
from .contract import Refused
from .discreet import VAULT, discreet
from .schema import problems as misfits

SCHEMA = json.loads((pathlib.Path(__file__).parent / "contracts" / "guide.schema.json").read_text(encoding="utf-8"))
OPENS, CLOSES = b'<script type="application/json" id="hardwire-guide">', b"</script>"          # as static/js/pack.js writes it
DEVICE = re.compile(r"(?:con|prn|aux|nul|com\d|lpt\d)(?:\.|$)", re.I)          # what Windows takes for one
FOREIGN = {"node_modules", "__pycache__", "build", "dist", "venv", "lib", "libs", "libraries", "managed_components", "third_party", "vendor", "test", "tests", "examples"}         # folders with what others wrote, or what isn't the program itself
MOST_FILES, MOST_TEXT, DEEPEST, MOST_SEEN = 40, 1 << 20, 4, 20000           # files and bytes of text that can go in; folders in folders and files that are looked at for that


def wrong(name, why, **more):
    return Refused("wrong_file", "%s can't be read as a build guide from Hardwire: %s." % (name, why), **more)


def writable(name):
    """Can every system write a file or a folder of this name, and does it hide nothing? static/js/paths.js has the same rule"""
    return name.isprintable() and not set(name) & set('<>:"/\\|?*') and name.strip(" ") == name != "" and name[0] != "." != name[-1] and not DEVICE.match(name)


# ---- Out of the file -----------------------------------------------------------------------

def once(pairs):
    row = dict(pairs)
    if len(row) < len(pairs):                       # another program could take the other one
        raise ValueError("a name is there twice")
    return row


def no_number(text):
    raise ValueError("%s is no number" % text)


def version(text):
    found = re.match(r"(\d{1,6})\.(\d{1,6})\.(\d{1,6})", text) if isinstance(text, str) else None
    return tuple(map(int, found.groups())) if found else (0, 0, 0)


def read(name, data):
    """The one block of JSON in these bytes, as contracts/guide.schema.json describes it"""
    if data.count(OPENS) != 1:
        raise wrong(name, "there is %s in it" % ("more than one" if OPENS in data else "none"))
    begin = data.index(OPENS) + len(OPENS)
    try:
        guide = json.loads(data[begin:data.index(CLOSES, begin)].decode("utf-8"), object_pairs_hook=once, parse_constant=no_number)
        json.dumps(guide, ensure_ascii=False).encode("utf-8")               # JSON can hold half of a character, and no file can
    except (ValueError, RecursionError):
        raise wrong(name, "it is damaged")
    found = misfits(guide, SCHEMA)
    if found:
        raise refused(name, guide, found)
    return guide


def refused(name, guide, found):
    made = guide.get("made_with") if isinstance(guide, dict) else None
    if version(made) > version(__version__):
        return wrong(name, "it was saved with Hardwire %s, and this is %s. Update Hardwire and try it again" % (made[:40], __version__), problems=found[:6])
    return wrong(name, "; ".join("%s %s" % (p["field"], p["message"]) for p in found[:3]), problems=found[:6])


def tidy(path):
    """a/./b/../c -> a/c, as in static/js/paths.js"""
    names = []
    for name in re.split(r"[/\\]", path):
        if name == "..":
            names = names[:-1]
        elif name not in ("", "."):
            names.append(name)
    return "/".join(names)


def brought(name, guide):
    """The files that come with a guide -> {name in their folder: bytes}"""
    files, seen = {}, set()
    try:
        some = [(path, base64.b64decode(data.partition(",")[2], validate=True)) for path, data in guide["assets"]["files"].items()]
        some += [(row["name"], row["text"].encode("utf-8")) for row in (*guide.get("firmware", ()), *guide.get("schematic", ()))]
    except binascii.Error:
        raise wrong(name, "a file in it is damaged")
    for path, data in some:
        same = unicodedata.normalize("NFC", path).casefold()               # on some systems these are one file
        if len(path.split("/")) > 8 or not all(map(writable, path.split("/"))) or same in seen:
            raise wrong(name, "no file of it can be called %r" % path[:80])
        seen.add(same)
        files[path] = data
    return files


def moved(plan, files, home):
    """The same plan with its 3D models in the folder home -> (plan, what it has lost)"""
    there, lost = lambda path: "%s/%s" % (home, tidy(path)) if tidy(path) in files else None, []
    parts = []
    for row in plan["parts"]:
        row = {k: v for k, v in row.items() if k not in ("item", "sim")}    # the number of a part that somebody else owns, and JavaScript
        if "model" in row and not there(row["model"]):
            lost.append("The 3D model of %s isn't in the file, so Hardwire shows its own drawing of it." % row["id"])
            del row["model"]
        parts.append({**row, **({"model": there(row["model"])} if "model" in row else {})})
    case = plan.get("enclosure", {})
    own = [case[key] for key in ("base", "lid") if key in case] + [piece["file"] for piece in case.get("pieces", {}).values()]
    if not all(map(there, own)):
        lost.append("Its printed case isn't in the file. Hardwire can make one around the parts.")
        case = {}
    elif own:
        case = {**case, **{key: there(case[key]) for key in ("base", "lid") if key in case}, **({"pieces": {id: {**piece, "file": there(piece["file"])} for id, piece in case["pieces"].items()}} if "pieces" in case else {})}
    return {**{k: v for k, v in plan.items() if k != "enclosure"}, **({"enclosure": case} if "enclosure" in plan else {}), "parts": parts}, lost


def new_folder(folder, title):
    """A folder for what comes along, under a name that nothing has yet"""
    plain = re.sub(r"[^a-z0-9]+", "-", unicodedata.normalize("NFKD", title or "").encode("ascii", "ignore").decode().lower()).strip("-")[:40].strip("-")
    for n in range(1, 100):
        path = folder / "-".join(filter(None, (plain or "shared", "guide", str(n) if n > 1 else "")))
        try:
            path.mkdir()
            return path
        except FileExistsError:
            pass
    raise FileExistsError(17, "There are too many guides in it")


def take(folder, name, data):
    """The plan in this file becomes the one of the folder -> {path, wiring, summary, review_items, problems}, as from a schematic"""
    guide, folder = read(name, data), pathlib.Path(folder)
    found = wiring.complete(guide["wiring"])[1]
    if found:
        raise refused(name, guide, found)
    files, home, path = brought(name, guide), None, folder / wiring.FILE
    try:
        home = new_folder(folder, guide["wiring"].get("title")) if files else None
        for file, text in files.items():
            (home / file).parent.mkdir(parents=True, exist_ok=True)
            with (home / file).open("xb") as f:
                f.write(text)
        plan, notes = moved(guide["wiring"], files, home and home.name)
        with wiring.LOCK:
            whole = wiring.save(path, {"plan": plan})
    except BaseException as e:                      # then nothing of it stays
        if home:
            shutil.rmtree(home, ignore_errors=True)
        if isinstance(e, OSError):
            raise Refused("not_possible", "Can't write into %s: %s" % (folder, e.strerror or e), 409)
        raise
    told = lambda key: schematic.listed([row["name"] for row in guide[key]], 6)
    if "firmware" in guide:
        notes.append("It comes with a program, %s. That is in the folder %s now. Somebody else wrote it, so read it before it goes onto a board." % (told("firmware"), home.name))
    if "schematic" in guide:
        notes.append("The schematic is in the folder %s: %s." % (home.name, told("schematic")))
    review = [{**row, "unresolved": True} for row in whole.get("unresolved", ())] + [{"message": note} for note in notes]
    problems = wiring.check({k: v for k, v in whole.items() if k != "unresolved"})
    parts = sum("columns" not in wiring.TYPES[row["type"]] for row in whole["parts"])
    summary = ["A build guide that was saved with Hardwire %s: %s and %s." % (guide["made_with"], schematic.count(parts, "part"), schematic.count(len(whole["wires"]), "wire")), *schematic.verdict(problems, review)]
    return {"path": str(path), "wiring": whole, "summary": " ".join(summary), "review_items": review, "problems": problems}


# ---- Into the file -------------------------------------------------------------------------

def gathered(folder, what):
    """The files of the project in a folder that can go in as what: firmware or schematic -> [{name, text, hidden: lines in which something was taken out}, ...]. The contract says which these are, so each of them also comes back"""
    found, seen, left, home, rule = [], 0, MOST_TEXT, str(pathlib.Path.home()), SCHEMA["properties"][what]["items"]["properties"]
    for at, dirs, names in os.walk(folder):
        here, seen = pathlib.Path(at).relative_to(folder), seen + len(names)
        depth = len(here.parts)
        dirs[:] = sorted(d for d in dirs if d.lower() not in FOREIGN and writable(d)) if depth < DEEPEST and seen < MOST_SEEN else []
        found += [(depth, name) for name in ((here / name).as_posix() for name in names if writable(name)) if not misfits(name, rule["name"])]
    rows = []
    for _, name in sorted(found)[:MOST_FILES]:
        path = pathlib.Path(folder, name)
        try:
            if path.is_symlink() or path.stat().st_size > left:
                continue
            text = schematic.words(path.read_bytes())
        except OSError:
            continue
        left -= len(text)
        text, hidden = discreet(text, bool(VAULT.fullmatch(path.name))) if what == "firmware" else (text, [])
        text = text.replace(home, "~") if len(home) > 3 else text
        rows += [{"name": name, "text": text, "hidden": hidden}] if not misfits(text, rule["text"]) else []
    return rows


# ---- The ways in ---------------------------------------------------------------------------

def sharable(request):
    folder = pathlib.Path(request.app.chat(request.query.get("session", "")).row["cwd"])
    return {"program": gathered(folder, "firmware"), "schematic": gathered(folder, "schematic")}


def drawn(request):
    """The wiring as a picture, for a page in a browser that has no WebGL. An agent gets the same one"""
    from . import headless_render                   # only few need it
    folder = request.app.chat(request.query.get("session", "")).row["cwd"]
    plan, found = wiring.complete(request.body["plan"], pathlib.Path(folder))
    if found:
        raise Refused("invalid_arguments", "The wiring plan has mistakes, so it can't be drawn.", problems=found)
    image, _ = headless_render.in_3d(folder, plan, threading.Event())
    return {**headless_render.shown(image or headless_render.diagram(plan, wiring.check(plan))[0]), "view": "3d" if image else "diagram"}


def imported(request):
    folder = request.app.chat(request.query.get("session", "")).row["cwd"]
    if not request.query.get("replace") and (pathlib.Path(folder) / wiring.FILE).exists():
        raise Refused("exists", "This chat has a wiring plan already. The shared guide would replace it.", 409)
    return take(folder, (request.query.get("name") or "This file")[-120:], request.data)


ROUTES = {"GET /api/wiring/guide": sharable, "POST /api/wiring/guide": imported, "POST /api/wiring/guide/picture": drawn}
