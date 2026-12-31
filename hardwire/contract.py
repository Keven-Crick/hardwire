"""Loads the contract: api-contract.json, plus <name>-api.json of each part that has its own routes, verbs, messages or WebSockets.

Those files have the same shape and are merged. The code for <name>-api.json is hardwire/<name>.py with these tables:

    ROUTES = {"GET /api/inventory": f}      f(request) -> dict or File
    VERBS = {"inventory_search": f}         f(call) -> dict
    SOCKETS = {"/ws/voice": f}              f(app, page, read), until the page or f itself is done with it

Copyright (c) 2026 Keven Crick. SPDX-License-Identifier: MIT"""
from __future__ import annotations

import dataclasses
import importlib
import json
import pathlib
import re

FOLDER = pathlib.Path(__file__).parent / "contracts"


class Refused(Exception):
    """Something went wrong in an expected way. message is for the user or the agent; more holds other fields of $defs/error,
    such as problems or fix."""

    def __init__(self, code, message, status=400, **more):
        super().__init__(message)
        self.status = status
        self.error = {"code": code, "message": message, **{k: v for k, v in more.items() if v is not None}}


@dataclasses.dataclass
class File:
    """A route returns this to send bytes. With a name the browser saves it instead of showing it. keep: it never changes."""
    source: pathlib.Path | bytes
    type: str = "application/octet-stream"
    name: str = ""
    keep: bool = False


def is_far(path, folder):
    """Does this path lead to another computer, as //host/share does on Windows, and not into this folder? Only looking there would tell that computer who the user is."""
    return re.match(r"[/\\]{2}", str(path)) is not None and not pathlib.Path(path).is_relative_to(folder)


def join(into, more, file):
    for name, value in more.items():
        if name in into:
            raise ValueError("%s: %r is already defined in another contract file" % (file, name))
        into[name] = value


def usage(name, verb):
    """A verb in short: build(path, board?, ...): compile a project. The model always sees this line, so it names only the first two optional
    fields, and not device, which nearly every verb has."""
    must = verb["arguments"].get("required", [])
    may = [f + "?" for f in verb["arguments"].get("properties", {}) if f != "device" and f not in must]
    return "%s(%s)%s" % (name, ", ".join([*must, *may[:2], *(["..."] if may[2:] else [])]), ": " + verb["hint"] if "hint" in verb else "")


def load():
    """-> (the whole contract, names of the parts)"""
    whole, parts = {"sockets": {}, **json.loads((FOLDER / "api-contract.json").read_text(encoding="utf-8"))}, []
    for path in sorted(FOLDER.glob("*-api.json")):
        part = json.loads(path.read_text(encoding="utf-8"))
        for section in ("rest", "sockets", "verbs", "$defs"):
            join(whole[section], part.get(section, {}), path.name)
        join(whole["ws"]["from_server"], part.get("ws", {}).get("from_server", {}), path.name)
        parts.append(path.name.removesuffix("-api.json"))
    run = next(t for t in whole["mcp"]["tools"] if t["name"] == "run")
    run["description"] = run["description"].replace("{verbs}", "; ".join(usage(n, v) for n, v in whole["verbs"].items() if not v.get("gated")))       # find has the gated ones. They cost a model nothing until it looks for them
    return whole, parts


def code(parts):
    return [importlib.import_module("hardwire." + name) for name in parts]
