"""REA (https://github.com/morluto/rea) takes firmware, libraries and programs apart. It has hundreds of tools, so asking it what it can do takes
some seconds. That happens once at the start, in the background, and the page shows what came of it.

Copyright (c) 2026 Keven Crick. SPDX-License-Identifier: MIT"""
from __future__ import annotations

import pathlib
import re
import threading

from . import outside, probe, programs, skills
from .contract import Refused
from .rpc import RpcError


class Rea(outside.Outside):
    id, name, get = "rea", "REA", "npm i -g rea-agents"
    names = ("rea-agents", "rea")                   # its npm package has both; the first can't be another program
    meant = re.compile(r"\b(rea|reverse|decompil\w*|disassembl\w*|binar(y|ies)|firmware|blobs?|xrefs?)\b", re.I)

    def __init__(self, app):
        super().__init__(app)
        self.row, self.checking = {"version": None, "path": probe.locate(*self.names), "engines": [], "get": self.get, "error": None}, None

    def on(self):
        return self.app.settings()["rea_enabled"]

    def command(self, path, chat):
        # Ghidra reads a whole program before its first answer. REA would stop it after 330 seconds, but a firmware with Wi-Fi takes longer.
        return [path, "mcp"], {"REA_GHIDRA_STARTUP_TIMEOUT_MS": str(outside.LONGEST * 1000), **programs.environment()}

    def whole(self, name, args, folder):
        rules = self.tools[name]["inputSchema"].get("properties") or {}
        return {k: str(pathlib.Path(folder, v)) if isinstance(v, str) and is_path(k, rules.get(k) or {}) else v for k, v in args.items()}

    def introduction(self, folder):
        return [
            "REA %s takes firmware, libraries and programs apart. It has %d tools here." % (self.version, len(self.tools)),
            "Decompilers it can use: %s." % (", ".join(self.row["engines"]) or "none, so it can't decompile. Everything else works. With Ghidra on the PATH it finds Ghidra; `rea doctor` says what is missing"),
            'find("rea: mmio") searches them, find("rea:inspect_artifact") explains one, run("rea:inspect_artifact", {"path": "dump.bin"}) uses it. That one says what a file is and what is in it.',
            "This chat has a REA of its own. What you open stays open for you alone, until close_binary or the end of the chat.",
            *(['How to go about it with firmware: find("skill:reverse-engineering")'] if "reverse-engineering" in skills.skills() else []),
            "", "What REA says about itself:", self.about]

    # what the page shows

    def look(self, ask=False):
        """Notice a new installation. With ask, find out everything again. That takes some seconds, so it happens in the background."""
        if self.checking and self.checking.is_alive():
            return
        if ask or probe.locate(*self.names) != self.row["path"]:
            self.checking = threading.Thread(target=self.check, daemon=True)
            self.checking.start()

    def check(self):
        """Ask REA what it is and what it can do here, and tell the page."""
        with self.turns[None]:
            path, new, self.tools, self.version = probe.locate(*self.names), {"engines": [], "error": None}, {}, None
            if path and self.on():
                try:
                    program = self.ask(path)
                    if "binary_session" in self.tools:
                        new["engines"] = engines(program.call("tools/call", {"name": "binary_session", "arguments": {}}, outside.START))
                except (Refused, RpcError) as e:
                    new["error"] = str(e).removeprefix("REA ended. ")
                finally:
                    self.stop(None)
            before, self.row = self.row, {**self.row, "path": path, "version": self.version, **new}
        if self.row != before:
            self.app.send({"t": "rea", "rea": self.row})

    def ready(self):
        if not self.on():
            raise Refused("turned_off", "The user has turned REA off in Settings.", 409)
        if self.checking:
            self.checking.join()
        if not self.tools:                          # not asked yet, or perhaps it was installed a moment ago
            self.check()
        if not self.tools:
            raise Refused("tool_missing", self.row["error"] or "REA is not installed on this computer.", 409, get=None if self.row["path"] else self.get)
        return self.tools

    def switch(self):
        """The user has turned it on or off."""
        if not self.on():
            for key in list(self.running):
                self.stop(key)
        self.look(ask=True)

    def close(self):
        super().close()
        if self.checking:
            self.checking.join()


def engines(answer):
    """The decompilers that REA can use here."""
    session = (answer.get("structuredContent") or {}).get("result") or {}
    return [(c.get("provider") or {}).get("name") or "unnamed" for c in session.get("analysis_provider_candidates") or [] if (c.get("availability") or {}).get("status") == "available"]


def is_path(name, rule):
    """Is this argument a file or folder on this computer? REA wants those in full and says so with a pattern. A few it only names so."""
    pattern = rule.get("pattern") or ""
    try:
        full = re.search(pattern, "/a") and re.search(pattern, "C:\\a") and not re.search(pattern, "a")
    except re.error:                                # JavaScript knows patterns that Python doesn't
        return False
    return bool(full) or "\\x00" in pattern and re.search(r"(^|_)(path|directory)$", name) is not None and name != "device_path"      # that one is on a phone
