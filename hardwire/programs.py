"""Starting other programs: always with an argument list, never through a shell, and in a process group of their own, so that
stop() also ends what they started.

Copyright (c) 2026 Keven Crick. SPDX-License-Identifier: MIT"""
from __future__ import annotations

import contextlib
import os
import re
import signal
import subprocess
import time

from .contract import Refused

# Variables of AI providers, API keys among them. A program gets only those of its own provider.
PROVIDER = re.compile(r"^(ANTHROPIC|ANTIGRAVITY|CLAUDE|CODEX|GEMINI|GOOGLE_API|GOOGLE_GENAI|GROK|HARDWIRE|OPENAI|OPENROUTER|XAI)")


def environment(own=(), **more):
    return {**{k: v for k, v in os.environ.items() if not PROVIDER.match(k) or k.startswith(tuple(own))}, **more}


def look_around():
    """Windows tells a program only at its start where the others are. This adds what has been installed since then, as a terminal that is opened now would have it."""
    if os.name != "nt":
        return
    import winreg
    places = os.environ.get("PATH", "").split(";")
    for root, key in ((winreg.HKEY_LOCAL_MACHINE, r"SYSTEM\CurrentControlSet\Control\Session Manager\Environment"), (winreg.HKEY_CURRENT_USER, "Environment")):
        with contextlib.suppress(OSError), winreg.OpenKey(root, key) as k:
            places += winreg.ExpandEnvironmentStrings(winreg.QueryValueEx(k, "Path")[0]).split(";")
    os.environ["PATH"] = ";".join(dict.fromkeys(filter(None, places)))


def start(argv, **options):
    if os.name == "posix":
        options["start_new_session"] = True
    else:
        options["creationflags"] = subprocess.CREATE_NEW_PROCESS_GROUP
    try:
        return subprocess.Popen(argv, **options)
    except OSError as e:
        raise Refused("cannot_start", "%s did not start: %s" % (argv[0], e.strerror or e), 409)


def stop(p, patience=3):
    """End a program and everything it started. All of them get some seconds to tidy up."""
    if os.name != "posix":
        subprocess.run(["taskkill", "/T", "/F", "/PID", str(p.pid)], capture_output=True)
    else:
        with contextlib.suppress(ProcessLookupError, PermissionError):      # nobody is left in the group. macOS says the second as long as one that has ended is still listed
            os.killpg(p.pid, signal.SIGTERM)
            end = time.monotonic() + patience
            while time.monotonic() < end:
                p.poll()                            # until somebody has asked for its result, a program that has ended is still there
                os.killpg(p.pid, 0)
                time.sleep(0.02)
            os.killpg(p.pid, signal.SIGKILL)
    p.wait()
