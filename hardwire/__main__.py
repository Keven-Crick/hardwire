"""Start Hardwire: python3 -m hardwire

Copyright (c) 2026 Keven Crick. SPDX-License-Identifier: MIT"""
from __future__ import annotations

import argparse
import os
import pathlib
import signal
import sys
import webbrowser

from . import __version__, mcp_server
from .contract import Refused


def how_is(agent):
    if agent["kind"] == "cli" and not agent["installed"]:
        adapter = agent["install"]["adapter"]
        return ("needs its adapter, %s. " % adapter if adapter else "not installed. ") + (agent["install"]["command"] or agent["install"]["url"])
    if agent["kind"] == "local" and not agent["installed"]:
        return "does not answer at %s" % agent["base_url"] if agent["base_url"] else "no address yet"
    if agent["error"]:
        return agent["error"]
    if agent["kind"] == "api" and not agent["api_key"]["set"]:
        return "no API key yet"
    state = (agent["auth"] or {}).get("state", "unknown")
    return {"authenticated": "ready", "not_required": "ready", "unauthenticated": "signed out. %s" % agent["login_hint"]}.get(state, "installed. If it asks for a sign-in: %s" % agent["login_hint"])


def report(app):
    from . import boards
    for check in app.agents.checks:
        check.join()
    app.rea.check()
    app.devices.look()
    rea = app.rea.row
    apart = "%s %s" % (rea["version"], rea["path"]) if rea["version"] else rea["error"] or ("turned off in Settings" if rea["path"] else "not installed, and not needed for anything else. " + rea["get"])
    table = lambda title, rows: [title, *("  %-22s %s" % row for row in rows or [("none", "")]), ""]
    sims = {}                                       # what they need -> names of boards
    for b in boards.all().values():
        if b.get("sim"):
            sims.setdefault(app.sims.available(b)["get"], []).append(b["name"])
    return "\n".join([*table("Agents", [(a["name"], how_is(a)) for a in app.agents.list()]),
                      *table("Boards on USB", [(d["id"], app.called(d["id"])) for d in app.devices.list()]),
                      *table("Programs to build, flash and debug", [(t["name"], "%s %s" % (t["version"] or "found:", t["path"]) if t["path"] else "missing. " + t["get"]) for t in app.devices.tools()]),
                      *table("Taking firmware and programs apart", [("REA", apart), *([("its decompilers", ", ".join(rea["engines"]) or "none. It finds Ghidra if that is on the PATH")] if rea["version"] else [])]),
                      *table("Virtual boards", [("ready" if need is None else "not ready", ", ".join(names) + (". They need %s" % need if need else "")) for need, names in sims.items()])])


def update(folder):
    """hardwire update"""
    from . import updates
    from .store import lock
    version = updates.latest()
    if not updates.is_newer(version):
        return print("Hardwire %s is the latest version." % __version__)
    folder = pathlib.Path(folder).expanduser()
    if folder.is_dir():                             # refused while Hardwire is running, and nobody starts it before this is over: it would get the files of another version
        held = lock(folder / "lock")
        os.set_inheritable(held.fileno(), True)
    print("Getting Hardwire %s ..." % version, flush=True)
    updates.again(updates.try_out(version), None)
    print("It takes the place of this one now, in a window of its own.")       # only Windows gets here


def main():
    if sys.argv[1:2] == ["mcp"]:                    # it has options of its own, and the program that starts it wants to hear from it before all of this is loaded
        return mcp_server.main(sys.argv[2:])
    from . import updates
    from .server import USUAL_PORT, App
    a = argparse.ArgumentParser(prog="hardwire", description="An AI agent, your microcontroller boards and virtual boards in one local page. It listens on 127.0.0.1 only.")
    a.add_argument("command", nargs="?", choices=["update", "mcp"], metavar="update | mcp", help="update: install the latest version, then end. mcp: Hardwire's tools for an agent in another program, see hardwire mcp --help")
    a.add_argument("--port", type=int, help="default: the one from Settings or %d, or a free one if that is taken" % USUAL_PORT)
    a.add_argument("--data", metavar="FOLDER", default=os.environ.get("HARDWIRE_HOME") or "~/.hardwire", help="where chats, settings and images are kept (default: %(default)s)")
    a.add_argument("--no-open", action="store_true", help="only print the link")
    a.add_argument("--check", action="store_true", help="say which agents, boards and programs are here and how to get what is missing, then end")
    a.add_argument("--version", action="version", version=__version__)
    args = a.parse_args()
    try:
        if args.command == "mcp":
            a.error("mcp comes first: hardwire mcp --data FOLDER")
        if args.command:
            return update(args.data)
        mcp_server.make_room(args.data)
        app = App(args.data, args.port)
    except Refused as e:
        raise SystemExit("\n".join([str(e), *e.error.get("last_lines", [])]))
    app.start()
    if args.check:
        print(report(app))
        return app.close()
    print("\n  Hardwire %s\n  Open: %s\n  Stop: Ctrl+C\n" % (__version__, app.link()), flush=True)
    if not args.no_open and (sys.platform in ("darwin", "win32") or os.environ.get("DISPLAY") or os.environ.get("WAYLAND_DISPLAY")):
        webbrowser.open(app.link())
    signal.signal(signal.SIGTERM, lambda *_: app.leaving.set())
    try:
        while not app.leaving.wait(1):              # with a time limit, because on Windows Ctrl+C does not wake a wait without one
            pass
    except KeyboardInterrupt:
        pass
    print("  Starting again" if app.next else "  Stopping", flush=True)
    app.close()
    if app.next:
        if os.environ.get("HARDWIRE_TRAY"):         # the tray has started it and does the rest, see tray/README.md. On Windows nothing that starts here would outlive it
            raise SystemExit(101 if app.next["install"] else 100)
        updates.again(app.next["install"], updates.how_started("--data", str(app.folder), "--no-open"))


if __name__ == "__main__":
    main()
