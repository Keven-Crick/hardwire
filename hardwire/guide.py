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
import unicodedata

from . import __version__, schematic, wiring
from .contract import Refused
from .schema import problems as misfits

SCHEMA = json.loads((pathlib.Path(__file__).parent / "contracts" / "guide.schema.json").read_text(encoding="utf-8"))
OPENS, CLOSES = b'<script type="application/json" id="hardwire-guide">', b"</script>"          # as static/js/pack.js writes it
DEVICE = re.compile(r"(?:con|prn|aux|nul|com\d|lpt\d)(?:\.|$)", re.I)          # what Windows takes for one
PROGRAM = {".ino", ".c", ".cc", ".cpp", ".cxx", ".h", ".hh", ".hpp", ".s", ".py"}
DRAWN = {".kicad_sch", ".asc", ".asy", ".cir", ".ckt", ".net", ".sp", ".spice"}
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
    except (binascii.Error, UnicodeEncodeError):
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
    return {"path": str(path), "wiring": plan, "summary": " ".join(summary), "review_items": review, "problems": problems}


# ---- Into the file -------------------------------------------------------------------------

SECRET = re.compile(r"(?<!com)(?<!by)pass(?:w(?:or)?[dt]|phrase|key)?(?![a-z])|pwd|psk|secret|token|credential|ssid|(?:api|(?:app|nwk)(?:_?s)?|auth|access|private|wifi|network|device|session|master|shared|aes|hmac|(?:en)?crypt(?:ion)?)[_ -]?key|(?<![a-z])[pl]mk(?![a-z])|(?:mqtt|aio|ota|http|ftp|login)[_ -]?user|user_?name", re.I)        # how people call what only they should know
JOINS = re.compile(r"\b(?:wi-?fi\w*|wlan|sta(?:tion|_if)?|blynk)\s*\.\s*(?:begin\w*|soft_?ap|add_?ap|connect)\s*\(\s*$", re.I)              # WiFi.begin("name", "password")
SHOWS = re.compile(r"\b(?:\w*print(?:ln|f)?|esp_log\w|log\w*|draw\w*|write)\s*\([^()]*$", re.I)                # what a program only writes somewhere
STRING = re.compile(r"""(["'])((?:\\.|(?!\1)[^\\\n])*)\1""")
REMARK = re.compile(r"(?://|/\*|(?<![\w\"'])#(?!\s*(?:define|include|if|el|en|un|pra|err))|^\s*\*(?!/)).*")
KEY = re.compile(r"AIza[\w-]{35}|\b(?:sk|pk|rk)[-_][\w-]{16,}|\bgh[pousr]_\w{30,}|\bgithub_pat_\w{30,}|\bxox[abp]-[\w-]{10,}|\bAKIA[0-9A-Z]{16}|\beyJ[\w-]{10,}\.[\w-]{10,}[\w.-]*|\b\d{8,10}:[\w-]{35}|\bhf_\w{30,}|(?<=://)[^/\s:@\"']+:[^/\s@\"']+(?=@)")         # their form gives these away: keys of well-known services, and name:password in an address
RANDOM = re.compile(r"(?=[^\d]*\d)(?=[^a-z]*[a-z])(?=[^A-Z]*[A-Z])[\w+/=-]{24,}")          # nobody writes that by hand
EMPTY = re.compile(r"[\W_]*|[xX]+|.*(?<![a-z])(?:your|example|change_?me|placeholder)(?![a-z]).*|%\w+|<[^<>]*>", re.I)          # there is nothing in it yet
ARRAY = re.compile(r"((?:%s)\w*\s*(?:\[[^][]*\]\s*)*=\s*\{)([^{}]*)" % SECRET.pattern, re.I)           # the same in bytes, such as the APPKEY of LoRaWAN
BYTE = re.compile(r"\b(?:0x[0-9a-f]{1,2}|\d{1,3})\b", re.I)
BLOCK = re.compile(r"(-----BEGIN [A-Z ]*PRIVATE KEY-----)(.*?)(-----END)", re.S)
GONE = "***"


def discreet(text):
    """The text of a program without what looks like a password, a key or the name of a Wi-Fi -> (the text, the numbers of the lines that have changed)"""
    whole, goes_on = text.split("\n"), False
    text = BLOCK.sub(lambda m: m[1] + re.sub(r"[\w+/=]{8,}", GONE, m[2]) + m[3], text)
    lines = ARRAY.sub(lambda m: m[1] + (BYTE.sub("0x00", m[2]) if len(BYTE.findall(m[2])) > 7 else m[2]), text).split("\n")          # fewer are no key, but pins
    for i, line in enumerate(lines):
        if re.match(r"\s*(?:#\s*include|import\b|from\b)", line):
            continue
        new, at, was = "", 0, False                 # was: has the string before it gone
        for m in STRING.finditer(line):
            before, at = line[at:m.start()], m.end()
            if re.match(r"\s*:", line[at:]):        # the name of what comes next, as in {"password": "..."}
                was, goes = bool(SECRET.search(m[2])), False
            else:
                named = bool(SECRET.search(before)) and not SHOWS.search(before) or bool(JOINS.search(before)) or goes_on and not new
                was = goes = not EMPTY.fullmatch(m[2]) and (named or was and not re.search(r"\w", before) or bool(RANDOM.fullmatch(m[2])))
            new += before + (m[1] + GONE + m[1] if goes else m[0])
        new = KEY.sub(GONE, new + line[at:])
        new = REMARK.sub(lambda m: re.sub(r"((?:%s)\w*\s*(?:[:=]|is)\s*)([^\s,;*]+)" % SECRET.pattern, lambda n: n[1] + (n[2] if EMPTY.fullmatch(n[2]) else GONE), m[0], flags=re.I), new)
        goes_on = bool(re.search(r"[=(]\s*$", line) and SECRET.search(line))            # its string is in the next line
        lines[i] = new
    return "\n".join(lines), [i for i, (old, new) in enumerate(zip(whole, lines), 1) if old != new]


def gathered(folder, kinds):
    """The files of these kinds that belong to the project in a folder -> [{name, text, hidden: lines in which something was taken out}, ...]"""
    found, seen, left, home = [], 0, MOST_TEXT, str(pathlib.Path.home())
    for at, dirs, names in os.walk(folder):
        depth, seen = len(pathlib.Path(at).relative_to(folder).parts), seen + len(names)
        dirs[:] = sorted(d for d in dirs if d.lower() not in FOREIGN and writable(d)) if depth < DEEPEST and seen < MOST_SEEN else []
        found += [(depth, pathlib.Path(at, name)) for name in names if pathlib.PurePath(name).suffix.lower() in kinds and writable(name)]
    rows = []
    for _, path in sorted(found)[:MOST_FILES]:
        try:
            if path.is_symlink() or path.stat().st_size > left:
                continue
            text = schematic.words(path.read_bytes())
        except OSError:
            continue
        left -= len(text)
        text, hidden = discreet(text) if kinds is PROGRAM else (text, [])
        rows.append({"name": path.relative_to(folder).as_posix(), "text": text.replace(home, "~") if len(home) > 3 else text, "hidden": hidden})
    return rows


# ---- The ways in ---------------------------------------------------------------------------

def sharable(request):
    folder = pathlib.Path(request.app.chat(request.query.get("session", "")).row["cwd"])
    return {"program": gathered(folder, PROGRAM), "schematic": gathered(folder, DRAWN)}


def imported(request):
    folder = request.app.chat(request.query.get("session", "")).row["cwd"]
    if not request.query.get("replace") and (pathlib.Path(folder) / wiring.FILE).exists():
        raise Refused("exists", "This chat has a wiring plan already. The shared guide would replace it.", 409)
    return take(folder, (request.query.get("name") or "This file")[-120:], request.data)


ROUTES = {"GET /api/wiring/guide": sharable, "POST /api/wiring/guide": imported}
