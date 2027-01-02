"""The printed case of a wiring plan for an agent: who makes it, its file, and what there is to say about it. Its shape comes
from static/enclosure.js.

Copyright (c) 2026 Keven Crick. SPDX-License-Identifier: MIT"""
from __future__ import annotations

import base64
import contextlib
import functools
import json
import pathlib
import queue
import re
import secrets
import subprocess
import sys
import tempfile

from . import adapters, bench, probe, programs
from .contract import Refused
from .files import LARGEST_MODEL, local_file, own_file
from .media import write_private
from .schema import problem

HERE = pathlib.Path(__file__).parent
CASE = HERE / "static" / "enclosure_cli.mjs"        # makes the printed case without a page
NODE = 22, 7                                        # the oldest Node.js that can. Before that it doesn't take our .js files for modules
PATIENCE = 120                                      # seconds that a page has for it. One takes a second or two of work, and on a busy computer much longer
ASKED = {}                                          # {id: the queue that waits for what a page makes}
PRINTING = HERE / "skills" / "print3d-enclosure"    # its scripts check it and draw it
SIGNED = b"Hardwire case, "                         # how an .stl file of it begins, see printFile() in enclosure.js


def case_file(folder, wanted):
    """Where a case goes that an agent saves. It replaces one that was saved from here. Anything else stays, such as a model of the user, or a case with the settings of a slicer in it."""
    path = local_file(folder, wanted)
    if path is None:
        raise Refused("invalid_arguments", "%s is outside the folder of this chat." % wanted, problems=[problem("enclosure_export", "must be a file in the project folder")])
    try:
        with path.open("rb") as file:
            ours = file.read(len(SIGNED)) == SIGNED or bench.ours(path)
    except FileNotFoundError:
        ours = True
    except OSError as e:                            # a folder of that name, or no right to read it
        raise Refused("not_possible", "Can't replace %s: %s" % (path, e.strerror), 409)
    if not ours:
        raise Refused("exists", "%s is there already, and it isn't a case that was saved from here. Choose another name." % path, 409, problems=[problem("enclosure_export", "exists already")])
    return path


def nodejs():
    """A Node.js that is new enough, or None"""
    path = probe.locate("node")
    with contextlib.suppress(OSError, subprocess.SubprocessError):
        said = path and subprocess.run([path, "--version"], stdin=subprocess.DEVNULL, capture_output=True, text=True, timeout=30, env=programs.environment()).stdout
        if said and tuple(map(int, re.findall(r"\d+", said)[:2])) >= NODE:
            return path
    return None


def case_maker(call):
    """Who makes the case for an agent: Node.js, or an open page where there is none. Both run the same code -> f(call, plan, files, made), which puts it into the file made -> what there is to say about it"""
    if node := nodejs():
        return functools.partial(case_in_node, node)
    pages = [*call.app.pages, *call.chat.pages]     # any will do. Best is the one that has opened this chat last, because the user looks at it
    if not pages:
        raise Refused("no_page", "The Hardwire page makes the case, and none is open. Ask the user to open it, then do this again. With Node.js %d.%d or newer on this computer it works without the page." % NODE, 409,
                      get="https://nodejs.org")
    return functools.partial(case_in_page, pages[-1])


def case_in_node(node, call, plan, files, made):
    job, report = made.with_name("job.json"), made.with_name("report.json")
    job.write_text(json.dumps({"plan": plan, "bench": call.app.settings()["bench"], "files": files, "out": str(made), "report": str(report)}, default=str), encoding="utf-8")
    adapters.run(call, [node, "--no-warnings", str(CASE), str(job)], "case_failed")
    return json.loads(report.read_text(encoding="utf-8"))


def case_in_page(page, call, plan, files, made):
    id, box = secrets.token_hex(8), queue.SimpleQueue()
    ASKED[id] = box
    call.on_stop(lambda: box.put(({"error": "It was stopped."}, b"")))
    try:
        page.send({"t": "case", "id": id, "session": call.chat.id, "plan": plan, "bench": call.app.settings()["bench"], "files": {**{key: plan["enclosure"][key] for key in ("base", "lid") if key in files}, "more": {name: plan["enclosure"]["pieces"][name]["file"] for name in files.get("more", {})}}, "format": made.suffix[1:]})
        for _ in range(PATIENCE):
            with contextlib.suppress(queue.Empty):
                head, data = box.get(timeout=1)
                break
            if page not in call.app.pages:
                raise Refused("no_page", "The page was closed before the case was ready. Do this again once it is open.", 409)
        else:
            raise Refused("no_answer", "The page has not made the case within %d seconds. A browser slows down pages in the background: bring it to the front." % PATIENCE, 409)
    finally:
        call.on_stop(None)
        del ASKED[id]
    if "error" in head:
        raise Refused("case_failed", head["error"], 409)
    if made.suffix == ".3mf":
        bench.check(data)                           # what comes from a page is a plain case, or it isn't kept
    elif not data.startswith(SIGNED):
        raise Refused("wrong_file", "This is not an .stl file of a case.")
    made.write_bytes(data)
    return head["about"]


def case_made(request):
    """The answer of a page: one line of JSON, and after it the file"""
    box = ASKED.get(request.params["id"])
    if box is None:
        raise Refused("not_found", "Nobody waits for this case any more.", 404)
    head, _, data = request.data.partition(b"\n")
    box.put((json.loads(head), data))


def printed_case(call, plan, make):
    """make: see case_maker() -> {enclosure: what there is to say about the case, png: a picture, if an agent wants to look at it}, or None if the user has stopped it"""
    wanted, own, which = call.args.get("enclosure_export"), plan.get("enclosure", {}), ""
    files = {key: own_file(call.folder, own[key], (".stl",), LARGEST_MODEL, "3D model") for key in ("base", "lid") if key in own}
    if "base" in own:
        files["more"] = {name: own_file(call.folder, piece["file"], (".stl",), LARGEST_MODEL, "3D model") for name, piece in own.get("pieces", {}).items()}
    call.tell(stoppable=True)                       # until something gets written
    with tempfile.TemporaryDirectory() as lent:
        made, drawn = [pathlib.Path(lent) / name for name in ("case" + (pathlib.Path(wanted).suffix if wanted else ".3mf"), "case.png")]
        about = make(call, plan, files, made)
        told = adapters.run(call, [sys.executable, str(PRINTING / "stl.py"), str(made)], "case_failed")
        if call.args.get("enclosure_preview"):
            adapters.run(call, [sys.executable, str(PRINTING / "render.py"), str(made), "--out=%s" % drawn], "case_failed")
        data, picture = made.read_bytes(), drawn.read_bytes() if drawn.exists() else None
    about["checks"].update(closed="ok", overhang="ok")
    for line in told:
        if line.startswith(str(made)):              # here begins what it says about the next part
            which = line[len(str(made)):].strip(", :") or "the case"
        check, level = ("closed", "error") if re.match("[A-Z ]+: ", line) else ("overhang", "warning") if " hang out " in line else (None, "")
        if check:
            about["checks"][check] = level
            about["issues"].append({"check": check, **problem("enclosure", "%s: %s" % (which, line), level)})
    about["issues"].sort(key=lambda p: p["level"] == "warning")
    if not call.last_step():
        return None
    if wanted:
        path = case_file(call.folder, wanted)       # once more, because by now a link can be there that leads out of the folder
        try:
            path.parent.mkdir(parents=True, exist_ok=True)
            write_private(path, data)
        except OSError as e:
            raise Refused("not_possible", "Can't write %s: %s" % (path, e.strerror), 409)
        about = {"file": str(path), **about}
    return {"enclosure": about, **({"png": base64.b64encode(picture).decode()} if picture else {})}
