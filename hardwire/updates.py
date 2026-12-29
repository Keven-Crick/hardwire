"""Is there a newer version of Hardwire, and how it ends, starts again and takes the place of the one that runs.

Once a day it asks GitHub for the number of the latest release, unless the user has turned that off. Only the user can start an update, in the page or with
`hardwire update`. GitHub's answer only gives the number; where the new version comes from is fixed here. uv builds it and starts it once while the old one still
runs. Only if that works does it take its place.

Copyright (c) 2026 Keven Crick. SPDX-License-Identifier: MIT"""
from __future__ import annotations

import contextlib
import json
import os
import pathlib
import re
import shutil
import subprocess
import sys
import threading

from . import __version__, enricher, programs
from .contract import Refused

REPOSITORY = "https://github.com/Keven-Crick/hardwire"
LATEST = "https://api.github.com/repos/Keven-Crick/hardwire/releases/latest"
DAY, PATIENCE = 24 * 3600, 600      # seconds

# Runs in the Python that Hardwire's own was made from, because uv replaces that one. On macOS and Linux it is the same process as before, so Hardwire stays in the
# terminal where it was started, and Ctrl+C still ends it. Windows can't do that and doesn't replace a program that runs: there it has a window of its own, and
# waits until nobody can write to it any more, which is when the old Hardwire has ended.
AGAIN = """
import json, os, subprocess, sys
install, start = json.loads(sys.argv[1])
try:
    if os.name == "nt":
        sys.stdin.read()
    failed = subprocess.run(install).returncode if install else 0
    if failed and not start and os.name == "nt":
        import msvcrt
        print("That didn't work. Press a key to close this window.", flush=True)
        msvcrt.getwch()
    if not start:
        sys.exit(failed)
    if os.name == "nt":
        sys.exit(subprocess.call(start))
    os.execv(start[0], start)
except KeyboardInterrupt:
    pass
"""


def number(version):
    """'v1.2.3' -> (1, 2, 3). None if it isn't the number of a release."""
    m = re.fullmatch(r"v?(\d{1,4})\.(\d{1,4})\.(\d{1,4})", version)
    return m and tuple(map(int, m.groups()))


def is_newer(version):
    """Than this one. A version that somebody is working on, such as 1.1.0.dev0, is newer than any release."""
    own = number(__version__)
    return own is not None and number(version) > own


def latest():
    """-> the latest release, such as 1.2.3"""
    try:
        data, _ = enricher.fetch(LATEST, 1 << 20)
        return "%d.%d.%d" % number(json.loads(data)["tag_name"])
    except enricher.Later as e:
        raise Refused("no_connection", str(e), 409)
    except (ValueError, KeyError, TypeError):       # a page of a hotel's network, or a name that isn't a number
        raise Refused("not_found", "GitHub's answer has no version number.", 404)


def uv():
    """-> the uv that has installed this Hardwire. None: it's a copy of the repository, or came in another way."""
    if not pathlib.Path(sys.prefix, "uv-receipt.toml").is_file():
        return None
    return shutil.which("uv") or shutil.which("uv", path=os.environ.get("XDG_BIN_HOME") or os.path.expanduser("~/.local/bin"))


def try_out(version):
    """Has uv build this version and start it once, beside the one that runs -> the command that puts it in its place"""
    tool = uv()
    if tool is None:
        raise Refused("not_possible", "This Hardwire wasn't installed with uv, so it can't replace itself. Get version %s with git pull, or from %s/releases" % (version, REPOSITORY), 409)
    source = "%s/archive/refs/tags/v%s.tar.gz" % (REPOSITORY, version)
    with programs.start([tool, "tool", "run", "--from", source, "hardwire", "--version"], stdin=subprocess.DEVNULL, stdout=subprocess.PIPE, stderr=subprocess.PIPE, text=True, encoding="utf-8", errors="replace",
                        env=programs.environment()) as p:
        try:
            said, wrong = p.communicate(timeout=PATIENCE)
        except subprocess.TimeoutExpired:
            programs.stop(p)
            raise Refused("not_possible", "uv took longer than %d minutes, so nothing was changed." % (PATIENCE // 60), 409)
    if p.returncode or said.strip() != version:
        raise Refused("not_possible", "Version %s doesn't start on this computer, so nothing was changed." % version, 409, last_lines=(wrong or said).strip().splitlines()[-12:])
    return [tool, "tool", "install", "--offline", "--force", source]        # offline: exactly what has just been tried


def again(install, start):
    """The last thing that Hardwire does. install: a command that puts another version in its place. start: how to start then, or None"""
    python = getattr(sys, "_base_executable", None) or sys.executable
    command = [python, "-I", "-c", AGAIN, json.dumps([install, start])]
    if os.name == "nt":
        subprocess.Popen(command, stdin=subprocess.PIPE, creationflags=subprocess.CREATE_NEW_CONSOLE)
    else:
        os.execv(python, command)


def how_started(*options):
    """-> the command that started this Hardwire, with these options in place of the old ones"""
    return [sys.executable, *sys.orig_argv[1:len(sys.orig_argv) - len(sys.argv) + 1], *options]


class Updates:
    def __init__(self, app):
        self.app, self.latest, self.turn = app, None, threading.Lock()

    def row(self):
        return {"latest": self.latest, "newer": self.latest is not None and is_newer(self.latest), "possible": uv() is not None}

    def look(self):
        self.latest = latest()
        self.app.send({"t": "update", "update": self.row()})
        return self.row()

    def watch(self):
        while not self.app.ended.is_set():
            if self.app.settings()["check_updates"]:
                with contextlib.suppress(Refused):  # without a connection there is nothing to say
                    self.look()
            self.app.ended.wait(DAY)

    def install(self):
        """Refused if the new version doesn't work here. Else it takes the place of this one when Hardwire ends, and starts -> its port"""
        if not self.turn.acquire(blocking=False):
            raise Refused("busy", "An update is running already.", 409)
        try:
            self.app.can_leave()
            if not self.look()["newer"]:
                raise Refused("not_possible", "Hardwire %s is the latest version." % __version__, 409)
            install = try_out(self.latest)
            self.app.can_leave()                    # that took a while
            return self.app.again(install)
        finally:
            self.turn.release()
