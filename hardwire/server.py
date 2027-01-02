"""The server: who may come in, the routes, the WebSocket of the page and the tools of the agents. It listens on 127.0.0.1 only.

Copyright (c) 2026 Keven Crick. SPDX-License-Identifier: MIT"""
from __future__ import annotations

import base64
import concurrent.futures
import contextlib
import dataclasses
import hashlib
import hmac
import http.server
import json
import os
import pathlib
import queue
import re
import secrets
import socket
import struct
import sys
import threading
import traceback
import urllib.parse
import urllib.request

from . import __version__, adapters, bench, boards, chat, contract, crashes, probe, schema, skills, verbs, websocket, wiring
from .agents import Agents
from .contract import File, Refused, is_far
from .mcp_server import MCP_VERSIONS, WHO, about, failed
from .media import MAX_FILE, PICTURES, picture, write_private
from .probe import Devices
from .rea import Rea
from .sculta import Sculta
from .sim_runner import Sims
from .store import Store, now
from .tool_router import Jobs, unwrap
from .updates import Updates

STATIC = pathlib.Path(__file__).with_name("static")
TYPES = {**dict.fromkeys((".md", ".txt", ".LICENSE"), "text/plain; charset=utf-8"), ".html": "text/html; charset=utf-8", ".js": "text/javascript; charset=utf-8", ".css": "text/css; charset=utf-8", ".svg": "image/svg+xml", ".png": "image/png", ".webp": "image/webp",
         ".json": "application/json", ".woff2": "font/woff2", ".wasm": "application/wasm", ".hex": "application/octet-stream", ".uf2": "application/octet-stream", ".bin": "application/octet-stream"}
REGISTERS = {p.stem: p for p in STATIC.with_name("registers").glob("*.json")}
MAX_JSON = 8 << 20
USUAL_PORT = 8765
SETTINGS = {"baud": 115200, "voice_in": True, "voice_out": False, "look_up": True, "rea_enabled": True, "helpers": 4, "helper_depth": 3, "check_updates": True, "port": None, "bench": {}}
SKIP = {"node_modules", "__pycache__", "build", "venv"}        # folders without anything to mention
NO_KEY = "<!doctype html><meta charset=utf-8><title>Hardwire</title><p>Open the link that Hardwire printed in your terminal. It works once and lets this browser in."
BOOTROM = ("https://github.com/raspberrypi/pico-bootrom-rp2040/releases/download/b1/b1.elf", "53b2723b590207c678c5a52c095e9150d2afa60e7f66a1c26d188ff59d29c778")


class Page:
    """An open browser page. What it gets waits in a queue, so that a slow page holds up nobody."""

    def __init__(self, sock):
        self.sock, self.out, self.is_leaving = sock, queue.Queue(20000), False
        sock.setsockopt(socket.IPPROTO_TCP, socket.TCP_NODELAY, 1)
        self.writer = threading.Thread(target=self._write, daemon=True)
        self.writer.start()

    def send(self, message):
        self.put(websocket.TEXT, json.dumps(message, ensure_ascii=False).encode())

    def put(self, kind, data):
        if kind == websocket.CLOSE:                 # once: whoever says goodbye first gets the other one as the answer, and a browser takes a third as an error
            if self.is_leaving:
                return
            self.is_leaving = True
        try:
            self.out.put_nowait(websocket.frame(kind, data))
        except queue.Full:                          # it doesn't read any more; when it comes back it gets what it missed
            self.close()

    def _write(self):
        with contextlib.suppress(OSError):
            while (data := self.out.get()) is not None:
                self.sock.sendall(data)

    def finish(self):
        """Say goodbye, once everything before that is out."""
        self.put(websocket.CLOSE, (1000).to_bytes(2, "big"))
        with contextlib.suppress(queue.Full):
            self.out.put_nowait(None)
        self.writer.join(2)

    def close(self):
        with contextlib.suppress(OSError):
            self.sock.shutdown(socket.SHUT_RDWR)    # ends the thread that reads, and the one that writes if it is busy
        with contextlib.suppress(queue.Full):
            self.out.put_nowait(None)


@dataclasses.dataclass
class Request:
    app: App
    params: dict
    query: dict
    body: dict | None
    data: bytes
    then: object = None         # what to call when the answer is out


class Guest(chat.Chat):
    """The chat of an agent in another program, which comes in through `hardwire mcp`. Every project folder has one. The page shows what this agent does, its virtual board and its wiring, but
    nobody can write to it there. Hardwire hears only its calls, not when its turn begins or ends."""

    def __init__(self, app, row, kept=None):
        super().__init__(app, row, kept)
        self.kept["guest"] = True                   # after a restart it is one again
        self.turn, self.calls, self.opened = object(), 0, threading.Condition(self.lock)

    def call(self, params):
        """tools/call -> its result"""
        tool, given, id = str(params.get("name")), params.get("arguments"), secrets.token_hex(4)
        name, board = tool, None
        with contextlib.suppress(Refused, AttributeError):      # what is wrong with a call, the tool says
            name, fields = unwrap(given) if tool == "run" else (tool, given)
            board = target(self.app, fields.get("device"))         # the board that it works with is the one that the page shows, and the one for its next calls
        self.kept["picked"] = self.kept["picked"] or board is not None
        board = board or self.app.board_of(self)
        title = chat.short(str(name or tool), 120)
        with self.opened:
            self.calls += 1
            self.show(status="working", activity=title, target=board, turn_started_at=self.row["turn_started_at"] or now())       # a page opens every chat at work by itself, and runs its virtual board
            self.opened.wait_for(lambda: self.pages or not self.app.pages, 2)
            self.log("acp", {"sessionUpdate": "tool_call", "toolCallId": id, "title": title, "status": "in_progress", "rawInput": given})
        result = failed(Refused("bug", "It ended without an answer."))
        try:
            result = self.app.mcp(self, "tools/call", params)
            return result
        finally:
            with self.lock:
                self.log("acp", {"sessionUpdate": "tool_call_update", "toolCallId": id, "status": "failed" if result["isError"] else "completed", "content": [{"type": "content", "content": b} for b in result["content"]]})
                self.calls -= 1
                self.rest()

    def rest(self):
        if not self.calls:
            self.show(status="needs_you" if self.questions else "ready", turn_started_at=None)

    def open(self, page, after):
        super().open(page, after)
        with self.opened:
            self.opened.notify_all()

    def question(self, *what):
        if not self.app.pages:
            raise Refused("no_page", "The user has to agree to this on the page of Hardwire, and that isn't open. Ask them to start hardwire and to open its page. Then try again.", 409)
        super().question(*what)

    def answer(self, id, option):
        super().answer(id, option)
        with self.lock:
            self.rest()

    def cancel(self):
        """Stop what it has started, where that is safe"""
        for id in list(self.questions):
            with contextlib.suppress(Refused):      # answered at this very moment
                self.answer(id, None)
        self.app.jobs.stop(self.id)

    def depth(self):
        raise Refused("not_possible", "Only an agent in a chat of Hardwire can have a helper here. Do this part yourself, or give it to a helper of your own program.", 409)


class App:
    def __init__(self, folder, port=0, headless=False):
        """port: this one and no other. 0: any that is free. None: the one from the settings or the usual one, and if that is taken, any
        headless: nobody gets the link to its page. It works for agents in other programs, see mcp_server.py"""
        self.store = Store(folder)                  # first, because it fails if Hardwire is running already, and because it knows the port
        self.headless, self.joining = headless, secrets.token_urlsafe(32)      # joining: lets `hardwire mcp` in
        before = not headless and self.store.get("again") or {}      # the Hardwire that has just started this one. Its open pages may stay
        if not headless:
            self.store.put("again", None)
        try:
            self.http = self.listen(port, before.get("wanted"))
        except Refused:
            self.store.close()
            raise
        self.contract, names = contract.load()
        self.parts = contract.code(names)
        self.folder, self.media = self.store.folder, self.store.media
        boards.extra[:], skills.extra[:] = [self.folder / "boards"], [self.folder / "registers"]
        boards.all.cache_clear()
        self._print_skill = lambda: bench.for_print(self.settings()["bench"], probe.slicers(), probe.cad())
        skills.here["print3d-enclosure"] = self._print_skill
        self.pages, self.chats, self.plans, self.ended, self.lock = set(), {}, {}, threading.Event(), threading.Lock()
        self.line = threading.Condition()           # helpers wait here until there is room for them
        self.devices, self.sims, self.rea = Devices(self), Sims(self), Rea(self)
        self.outside = {p.id: p for p in (self.rea, Sculta(self))}
        self.jobs = Jobs(self, self.contract, {name: do for table in (verbs.VERBS, *(getattr(p, "VERBS", {}) for p in self.parts)) for name, do in table.items()})
        self.routes = routes(self.contract, {name: do for table in (ROUTES, *(getattr(p, "ROUTES", {}) for p in self.parts)) for name, do in table.items()})
        self.sockets = {"/ws": follow, **{path: talk for p in self.parts for path, talk in getattr(p, "SOCKETS", {}).items()}}
        self.http.app, self.port = self, self.http.server_address[1]
        self.url, self.hosts = "http://127.0.0.1:%d" % self.port, ("127.0.0.1:%d" % self.port, "localhost:%d" % self.port)
        self.csp = self.contract["access"]["csp"].split(". ")[0].replace("<port>", str(self.port))
        self.cookie, self.token = before.get("cookie") or secrets.token_urlsafe(32), secrets.token_urlsafe(24)
        self.set_cookie = "hardwire_%d=%s; HttpOnly; SameSite=Strict; Path=/" % (self.port, self.cookie)
        self.cookies = [("hardwire_%d=%s" % (port, self.cookie)).encode() for port in {self.port, before.get("port", self.port)}]
        self.updates, self.leaving, self.next = Updates(self), threading.Event(), None      # leaving: main() shall end Hardwire. next: and then start it again
        self.agents = Agents(self)
        for row in self.store.sessions():
            self._bring_back(row, row.pop("kept"))
        for part in self.parts:
            getattr(part, "start", lambda app: None)(self)

    def start(self):
        self.store.let_in(self.url, self.joining)
        for work in (self.http.serve_forever, self.devices.watch, *(() if self.headless else (self._watch_plans, self.devices.tools, self.updates.watch))):      # only a page shows what these find out, and what the agents say
            threading.Thread(target=work, daemon=True).start()
        if self.headless:
            self.devices.look()                     # its agent asks at once which boards are there
        else:
            self.agents.refresh()

    def listen(self, port, wanted):
        if port is None:
            with contextlib.suppress(OSError):
                return Server(("127.0.0.1", wanted or self.settings()["port"] or USUAL_PORT), Handler)
        try:
            return Server(("127.0.0.1", port or 0), Handler)
        except (OSError, OverflowError) as e:
            raise Refused("busy", "Can't use port %s: %s" % (port, getattr(e, "strerror", None) or e), 409)

    def can_leave(self):
        """Refused while a verb is at work on a real board and can't be stopped safely, such as flash"""
        for job in self.jobs.running():
            if job["device"] and not job["device"].startswith("sim:") and not job["stoppable"]:
                raise Refused("busy", "%s is at work on %s and can't be stopped safely. Try again when it has finished." % (job["verb"], self.called(job["device"])), 409)

    def again(self, install=None):
        """When main() has ended Hardwire, it starts it once more. install: a command that comes in between -> the port that it will have then"""
        port = self.settings()["port"] or self.port
        if port != self.port:
            self.listen(port, None).server_close()      # refused if another program has it
        self.next = {"install": install}
        self.store.put("again", {"port": self.port, "cookie": self.cookie, "wanted": port})
        return port

    def close(self):
        self.ended.set()
        self.devices.stop.set()
        self.http.shutdown()
        self.http.server_close()
        with concurrent.futures.ThreadPoolExecutor(16) as pool:
            list(pool.map(lambda c: c.close(), [self.agents, *self.outside.values(), *self.chats.values()]))
        self.sims.off()
        for id in list(self.devices.debuggers):
            self.devices.let_go(id)
        for port in list(self.devices.ports.values()):
            port.close()
        for part in self.parts:
            getattr(part, "stop", lambda app: None)(self)
        for page in list(self.pages):
            page.close()
        if skills.here.get("print3d-enclosure") is self._print_skill:
            skills.here.pop("print3d-enclosure", None)
        self.store.close()

    def link(self):
        return "%s/?token=%s" % (self.url, self.token)

    # what every open page hears

    def send(self, message):
        data = json.dumps(message, ensure_ascii=False).encode()
        for page in list(self.pages):
            page.put(websocket.TEXT, data)

    def serial(self, device, session, data):
        self.send({"t": "serial", "device": device, "session": session, "data": base64.b64encode(data).decode()})

    def settings(self):
        return {**SETTINGS, **self.store.get("settings", {})}

    # chats

    def chat(self, id):
        if id not in self.chats:
            raise Refused("not_found", "That chat does not exist any more.", 404)
        return self.chats[id]

    def add_chat(self, cwd, agent, parent=None, title=None, target=None, config=None, can_prompt=True, kind=None, fallback=None):
        """target: the board that somebody has picked for it. fallback: the one that it begins with if nobody has and there is no plan for a virtual one, see board_of"""
        if kind is None:                            # a guest can be any program
            self.agents.get(agent)
        row = {"id": secrets.token_hex(8), "parent": parent and parent.id, "can_prompt": can_prompt, "title": title and chat.short(title, 80),
               "agent": agent, "cwd": cwd, "target": target or self.planned(cwd) or fallback, "status": "ready", "activity": "", "model": None, "effort": None, "queued": [], "updated_at": now(), "turn_started_at": None}
        new = self.chats[row["id"]] = (kind or chat.Chat)(self, row, {"config": dict(config or {}), "named": "user" if title else None, "picked": target is not None})
        new.show()
        return new

    def guest(self, who):
        """The chat of an agent that comes in through `hardwire mcp`. who: the _meta of its call, with the folder it works in and what its program says about itself"""
        who = who if isinstance(who, dict) else {}
        cwd, program = str(who.get("hardwire/cwd") or ""), who.get(WHO)
        if not pathlib.Path(cwd).is_absolute() or not pathlib.Path(cwd).is_dir():
            raise Refused("not_found", "There is no folder %s." % cwd, 404)
        cwd = str(pathlib.Path(cwd).resolve())
        name, title = (chat.short(str(program.get(k) or "") if isinstance(program, dict) else "", 60) for k in ("name", "title"))
        # one of our agents has its picture in the list, any other program just its name
        agent = next((a["id"] for a in self.agents.list() if a["kind"] == "cli" and a["id"] in ("%s %s" % (name, title)).lower()), name or "Another program")
        with self.lock:                             # its first two calls can come at once
            guest = next((c for c in list(self.chats.values()) if isinstance(c, Guest) and c.row["cwd"] == cwd), None)
            if guest is None:
                guest = self.add_chat(cwd, agent, title="%s (hardwire mcp)" % (pathlib.Path(cwd).name or cwd), can_prompt=False, kind=Guest)
        guest.row.update(agent=agent, model=title or name or "Another program")         # several programs can work in one folder
        return guest

    def give_way(self):
        """A Hardwire with a page wants the data folder -> {}, or None if this one has a page itself: then it stays"""
        if not self.headless:
            return None
        if at_work := self.jobs.running():
            raise Refused("busy", "An agent is using Hardwire through hardwire mcp right now (%s). Try again when that has finished." % ", ".join(job["verb"] for job in at_work), 409)
        self.leaving.set()
        return {}

    def room(self, helper):
        """Can this helper begin? Only so many work at the same time, and a real board is for one of them. Those above it don't stand in its way:
        they may be waiting for its answer. For the same reason one that has helpers itself doesn't count as one more."""
        above, board, ours = helper, helper.row["target"], set()
        while above:
            ours.add(above.id)
            above = self.chats.get(above.row["parent"])
        others = [c for c in list(self.chats.values()) if c.id not in ours and c.row["parent"] and c.row["can_prompt"] and c.row["status"] in ("working", "needs_you")]
        return sum(not c.helpers for c in others) < self.settings()["helpers"] and (board is None or board.startswith("sim:") or board not in [c.row["target"] for c in others])

    def next_helper(self):
        """There may be room for one more now."""
        with self.line:
            self.line.notify_all()

    def _bring_back(self, row, kept):
        """A chat from the last time. If Hardwire ended in the middle of a turn, close that turn."""
        if row["status"] in ("working", "waiting", "needs_you"):
            events = self.store.events(row["id"])
            answered = {e["data"]["id"] for e in events if e["kind"] == "permission_result"}
            for e in events:
                if e["kind"] == "permission" and e["data"]["id"] not in answered:
                    self.store.append(row["id"], "permission_result", {"id": e["data"]["id"], "outcome": {"outcome": "cancelled"}})
            self.store.append(row["id"], "stop", {"stopReason": "cancelled"})
            row.update(status="ready", queued=[], turn_started_at=None)
            self.store.save_session({**row, "kept": kept})          # otherwise the next start would close it again
        row.update(queued=[], turn_started_at=None)
        self.chats[row["id"]] = (Guest if kept.get("guest") else chat.Chat)(self, row, kept)

    def remove_chat(self, id):
        gone = self.chat(id)
        gone.close()                                # first, so that the end of its helpers doesn't wake it
        for child in [c for c in list(self.chats.values()) if c.row["parent"] == id]:
            with contextlib.suppress(Refused):      # it may be on its way out already
                self.remove_chat(child.id)
        self.chats.pop(id, None)
        self.next_helper()
        self.sims.off(gone)
        self.store.delete_session(id)
        self.send({"t": "session_removed", "id": id})

    def called(self, target):
        """A board in words, real or virtual."""
        if target.startswith("sim:"):
            return "a virtual " + boards.get(target[4:])["name"]
        row = self.devices.rows.get(target)
        if row is None:
            return "not plugged in"
        return (boards.get(row["board"])["name"] if row["board"] else row["product"] or "an unknown board") + (" on " + row["port"] if row["port"] else "")

    def situation(self, target):
        """One line for the agent about the boards."""
        others = ["%s, %s" % (d["id"], self.called(d["id"])) for d in self.devices.list() if d["id"] != target]
        mine = "%s, %s" % (target, self.called(target)) if target else "not chosen yet"
        return "(Hardwire: the board of this chat is %s.%s)" % (mine, " Also plugged in: %s." % "; ".join(others) if others else "")

    # the wiring plan: the file wiring.json in the folder of a chat

    def plan(self, session):
        """-> (plan or None, problems)"""
        return wiring.read(pathlib.Path(session.row["cwd"]) / "wiring.json")

    def tell_plan(self, session, pages):
        path = pathlib.Path(session.row["cwd"]) / "wiring.json"
        plan, problems = wiring.read(path)
        for page in pages:
            page.send({"t": "wiring", "session": session.id, "path": str(path), "wiring": plan, "problems": problems})
        self.board_of(session)

    def planned(self, folder):
        """The virtual board that the wiring plan in this folder is made for, as sim:<board>, or None"""
        plan = wiring.read(pathlib.Path(folder) / "wiring.json")[0]
        for part in plan["parts"] if plan else ():
            board = boards.all().get(part["type"])
            if board and board.get("sim") and self.sims.available(board)["available"]:
                return "sim:" + board["id"]

    def board_of(self, session):
        """The board that a chat works with. Until somebody picks one, it is the virtual one of its wiring plan, as soon as there is a plan"""
        if not session.kept["picked"]:
            board = self.planned(session.row["cwd"])
            with session.lock:
                if board not in (None, session.row["target"]) and not session.kept["picked"]:
                    session.log("target", {"target": board, "name": self.called(board)})
                    session.show(target=board, updated_at=session.row["updated_at"])
        return session.row["target"]

    def _watch_plans(self):
        while not self.ended.wait(0.5):
            for session in list(self.chats.values()):
                if session.pages:
                    mark = stamp(pathlib.Path(session.row["cwd"]) / "wiring.json")
                    if self.plans.setdefault(session.id, mark) != mark:
                        self.plans[session.id] = mark
                        self.tell_plan(session, list(session.pages))

    # what a page says; the messages are described in the contract under ws.from_page

    def hear(self, page, text):
        op = session = None
        try:
            m = json.loads(text)
            op, session = (m.get("op"), m.get("session")) if isinstance(m, dict) else (None, None)
            rule = self.contract["ws"]["from_page"].get(op)
            wrong = schema.problems(m, rule, self.contract) if rule else [{"field": "op", "message": "is not a known message", "accepted": list(self.contract["ws"]["from_page"])}]
            if wrong:
                raise Refused("invalid_arguments", "; ".join("%(field)s %(message)s" % p for p in wrong), problems=wrong)
            getattr(self, "on_" + op)(page, m)
        except Refused as e:
            page.send({"t": "error", "op": op, "session": session, "error": e.error})
        except Exception as e:
            traceback.print_exc()
            page.send({"t": "error", "op": op, "session": session, "error": bug(e)})

    def on_open(self, page, m):
        session = self.chat(m["session"])
        session.open(page, m["after_seq"])
        self.plans[session.id] = stamp(pathlib.Path(session.row["cwd"]) / "wiring.json")
        self.tell_plan(session, [page])
        for sim in self.sims.of(session):
            page.send(sim.state())

    def on_close(self, page, m):
        self.chat(m["session"]).leave(page)

    def on_prompt(self, page, m):
        self.chat(m["session"]).prompt(m["prompt"], m.get("now", False))

    def on_send_now(self, page, m):
        self.chat(m["session"]).send_now(m["id"])

    def on_cancel(self, page, m):
        self.chat(m["session"]).cancel()

    def on_permission(self, page, m):
        self.chat(m["session"]).answer(m["id"], m["optionId"])

    def on_config(self, page, m):
        self.chat(m["session"]).add("config", (m["configId"], m["value"]))

    def on_serial_open(self, page, m):
        self.devices.open(m["device"], m.get("baud"))

    def on_serial_close(self, page, m):
        self.devices.close(m["device"])

    def on_serial(self, page, m):
        try:
            data = base64.b64decode(m["data"], validate=True)
        except ValueError:
            raise Refused("invalid_arguments", "data is not base64.", problems=[{"field": "data", "message": "is not base64"}])
        if m["device"].startswith("sim:"):
            self.sims.get(self.chat(m.get("session")), boards.get(m["device"][4:])).write(data)
        else:
            self.devices.open(m["device"]).write(data)

    def on_sim_reply(self, page, m):
        self.sims.answer(m["id"], m)

    # what an agent says at /mcp

    def mcp(self, session, method, params):
        """-> the result, or None for a method that isn't there"""
        if method != "tools/call":
            return about(method, params, self.contract["mcp"]["tools"])
        try:
            args = params.get("arguments") or {}
            if not isinstance(args, dict):
                raise Refused("invalid_arguments", "arguments has to be an object.")
            return {"content": self.jobs.call(session, str(params.get("name")), args), "isError": False}
        except Refused as e:
            return failed(e)


def stamp(path):
    """Changes when the file changes. None: there is no such file."""
    try:
        s = path.stat()
    except OSError:
        return None
    return s.st_mtime_ns, s.st_size, s.st_ino


def bug(e):
    return {"code": "bug", "message": "Hardwire has a bug here: %s: %s" % (type(e).__name__, e)}


def routes(rules, table):
    odd = set(rules["rest"]) ^ set(table)
    if odd:
        raise ValueError("in the contract or in the code, but not in both: %s" % ", ".join(sorted(odd)))
    return [(name.split()[0], re.compile(re.sub(r"\{(\w+)\}", r"(?P<\1>[^/]+)", name.split()[1])), rules["rest"][name], do) for name, do in table.items()]


class Server(http.server.ThreadingHTTPServer):
    daemon_threads, request_queue_size = True, 128
    allow_reuse_address = os.name == "posix"        # on Windows this would let another program take the same port

    def handle_error(self, request, client_address):
        if not isinstance(sys.exc_info()[1], ConnectionError):      # a browser drops connections that it needs no more
            super().handle_error(request, client_address)


class Handler(http.server.BaseHTTPRequestHandler):
    protocol_version, server_version, sys_version, timeout = "HTTP/1.1", "Hardwire", "", 120

    def log_message(self, *_):
        pass

    def do_GET(self):
        try:
            self.answer(self.server.app)
        except Refused as e:
            self.reply(e.status, {"error": e.error})
        except (ConnectionError, TimeoutError):
            self.close_connection = True
        except Exception as e:
            traceback.print_exc()
            self.reply(500, {"error": bug(e)})

    do_POST = do_PUT = do_PATCH = do_DELETE = do_GET

    def reply(self, status, body, type="application/json", **more):
        data = body if isinstance(body, bytes) else json.dumps(body, ensure_ascii=False).encode()
        head = {"Content-Type": type, "Content-Length": str(len(data)), "Content-Security-Policy": self.server.app.csp, "X-Content-Type-Options": "nosniff", "Referrer-Policy": "no-referrer",
                "Cross-Origin-Opener-Policy": "same-origin", "Cross-Origin-Resource-Policy": "same-origin", "Permissions-Policy": "microphone=(self), camera=(self), geolocation=()", "Cache-Control": "no-store",
                **{k.replace("_", "-"): v for k, v in more.items()}}
        if status >= 400:                           # the body of the request may not have been read
            head["Connection"], self.close_connection = "close", True
        self.send_response(status)
        for name, value in head.items():
            self.send_header(name, value)
        self.end_headers()
        self.wfile.write(data)

    def answer(self, app):
        hosts, origin = self.headers.get_all("Host") or [], self.headers.get("Origin")
        if len(hosts) != 1 or hosts[0].lower() not in app.hosts:
            raise Refused("wrong_host", "Hardwire answers only to %s." % " and ".join(app.hosts), 421)
        url = urllib.parse.urlsplit(self.path)
        path, query = url.path, dict(urllib.parse.parse_qsl(url.query, keep_blank_values=True))
        if path == "/mcp":
            return self.mcp(app, origin)
        if origin is not None and origin != "http://" + hosts[0].lower() or origin is None and (self.command != "GET" or path in app.sockets):
            raise Refused("other_origin", "Only the Hardwire page may do this.", 403)
        inside = any(hmac.compare_digest(c.strip().encode(), ours) for c in (self.headers.get("Cookie") or "").split(";") for ours in app.cookies)
        if path == "/" and "token" in query:
            return self.enter(app, query["token"], inside)
        if not inside:
            if path == "/":
                return self.reply(401, NO_KEY.encode(), TYPES[".html"])
            raise Refused("no_access", "Open the link that Hardwire printed in your terminal.", 401)
        if path in app.sockets:
            return self.websocket(app, app.sockets[path])
        if self.command == "GET" and path == "/":   # with the cookie again: its name has the port in it, and since the last start that may be another one
            return self.reply(200, (STATIC / "index.html").read_bytes(), TYPES[".html"], Set_Cookie=app.set_cookie)
        if self.command == "GET" and path.startswith("/static/"):
            return self.static(urllib.parse.unquote(path[len("/static/"):]))
        for method, pattern, rule, do in app.routes:
            found = pattern.fullmatch(path) if method == self.command else None
            if found:
                data = self.body(MAX_FILE if rule.get("raw_body") else MAX_JSON)
                params = {k: urllib.parse.unquote(v) for k, v in found.groupdict().items()}
                request = Request(app, params, query, self.json(data, rule["body"], app) if "body" in rule else None, data)
                result = do(request)
                try:
                    return self.file(result) if isinstance(result, File) else self.reply(200, {} if result is None else result)
                finally:
                    if request.then:
                        request.then()
        raise Refused("not_found", "There is no %s %s." % (self.command, path), 404)

    def body(self, most):
        length = self.headers.get("Content-Length") or "0"
        if self.headers.get("Transfer-Encoding") or not re.fullmatch(r"\d{1,12}", length):
            raise Refused("invalid_arguments", "The request needs a Content-Length.", 411)
        if int(length) > most:
            raise Refused("too_large", "That is too large. The most is %d MB." % (most >> 20), 413)
        return self.rfile.read(int(length))

    def json(self, data, rule, app):
        try:
            value = json.loads(data or b"{}")
        except ValueError as e:
            raise Refused("invalid_arguments", "The body is not JSON: %s" % e)
        wrong = schema.problems(value, rule, app.contract)
        if wrong:
            raise Refused("invalid_arguments", "; ".join("%(field)s %(message)s" % p for p in wrong), problems=wrong)
        return value

    def enter(self, app, token, inside):
        with app.lock:
            if hmac.compare_digest(token.encode(), app.token.encode()):
                app.token = secrets.token_urlsafe(24)
                print("  Another browser: %s" % app.link(), flush=True)
            elif not inside:                        # a browser that came in with this link before may use it again
                return self.reply(401, NO_KEY.encode(), TYPES[".html"])
        self.reply(303, b"", "text/plain", Location="/", Set_Cookie=app.set_cookie)

    def static(self, name):
        path = (STATIC / name.replace("\0", "").lstrip("/\\")).resolve()        # //host/share would be another computer
        if not path.is_relative_to(STATIC.resolve()) or not path.is_file() or path.suffix not in TYPES:
            raise Refused("not_found", "There is no file %s." % name, 404)
        is_json = path.name.endswith(".json.js")    # the .json file as a script. A page could import the file itself, but in Firefox and Safari a worker can't
        self.reply(200, b"export default " + path.with_suffix("").read_bytes() if is_json else path.read_bytes(), TYPES[path.suffix])

    def file(self, f):
        data = f.source if isinstance(f.source, bytes) else f.source.read_bytes()
        more = {"Content_Disposition": "attachment; filename*=UTF-8''" + urllib.parse.quote(f.name)} if f.name else {}
        if f.keep:
            more["Cache_Control"] = "private, max-age=31536000, immutable"
        self.reply(200, data, f.type, **more)

    def websocket(self, app, talk):
        key = self.headers.get("Sec-WebSocket-Key")
        if self.headers.get("Upgrade", "").lower() != "websocket" or not key:
            raise Refused("invalid_arguments", "This address is for a WebSocket.")
        self.send_response(101)
        for name, value in {"Upgrade": "websocket", "Connection": "Upgrade", "Sec-WebSocket-Accept": websocket.accept(key)}.items():
            self.send_header(name, value)
        self.end_headers()
        self.connection.settimeout(None)
        self.close_connection, page = True, Page(self.connection)
        try:
            talk(app, page, self.rfile.read)
        finally:
            page.close()

    def mcp(self, app, origin):
        """An agent program. The bearer token says which chat it belongs to. `hardwire mcp` has one of its own, and says with each call for which folder it speaks."""
        if origin is not None:
            raise Refused("other_origin", "This address is not for web pages.", 403)
        said = (self.headers.get("Authorization") or "").encode()
        session = next((c for c in list(app.chats.values()) if hmac.compare_digest(said, ("Bearer " + c.token).encode())), None)
        joins = hmac.compare_digest(said, ("Bearer " + app.joining).encode())
        if session is None and not joins:
            raise Refused("no_access", "Wrong token.", 401)
        if self.command != "POST":
            return self.reply(405, b"", Allow="POST")
        try:
            m = json.loads(self.body(MAX_JSON))
        except ValueError:
            m = None
        params = isinstance(m, dict) and (m.get("params") or {})
        if not isinstance(params, dict) or not isinstance(m.get("method"), str):
            return self.reply(400, {"jsonrpc": "2.0", "id": None, "error": {"code": -32600, "message": "Send one JSON-RPC request."}})
        if "id" not in m:
            if joins and m["method"] == "notifications/cancelled":
                app.guest(params.get("_meta")).cancel()
            return self.reply(202, b"")
        version = self.headers.get("MCP-Protocol-Version")
        if version not in (None, *MCP_VERSIONS):
            return self.reply(400, {"jsonrpc": "2.0", "id": m["id"], "error": {"code": -32022, "message": "Hardwire does not know this version of MCP.", "data": {"supported": MCP_VERSIONS, "requested": version}}})
        if joins and m["method"] in ("tools/call", "hardwire/leave"):
            result = app.give_way() if m["method"] == "hardwire/leave" else app.guest(params.get("_meta")).call(params)
        else:
            result = app.mcp(session, m["method"], params)
        if result is None:
            return self.reply(404, {"jsonrpc": "2.0", "id": m["id"], "error": {"code": -32601, "message": "There is no method %s." % m["method"]}})
        self.reply(200, {"jsonrpc": "2.0", "id": m["id"], "result": {"resultType": "complete", **result}})


def follow(app, page, read):
    """/ws: the page hears everything that goes on, and says what the user does."""
    page.send({"t": "hello", "epoch": app.store.epoch, "version": __version__})
    app.pages.add(page)
    try:
        for text in websocket.messages(read, page.put, app.contract["ws"]["max_message"]):
            app.hear(page, text)
    finally:
        app.pages.discard(page)
        for session in list(app.chats.values()):
            session.leave(page)


# the routes, f(request) -> dict or File

def state(r):
    app = r.app
    return {"version": __version__, "home": str(pathlib.Path.home()), "sessions": [c.row for c in sorted(app.chats.values(), key=lambda c: -c.row["updated_at"])],
            "agents": app.agents.list(), "devices": app.devices.list(), "boards": [boards.row(app, b) for b in boards.all().values()], "tools": app.devices.tools(), "slicers": [{k: s[k] for k in ("id", "name", "path")} for s in probe.slicers()], "rea": app.rea.row,
            "jobs": app.jobs.running(), "recent_folders": app.store.get("recent", []), "settings": app.settings(), "update": app.updates.row()}


def target(app, id):
    """Refuse a board that doesn't exist."""
    if id and id.startswith("sim:"):
        if not boards.get(id[4:]).get("sim"):
            raise Refused("invalid_arguments", "There is no virtual %s." % boards.get(id[4:])["name"], problems=[{"field": "target", "message": "has no virtual version"}])
    elif id:
        app.devices.get(id)
    return id


def start_session(r):
    app, wish = r.app, r.body
    cwd = pathlib.Path(wish["cwd"])
    if not cwd.is_absolute() or not cwd.is_dir():
        raise Refused("not_found", "There is no folder %s." % cwd, problems=[{"field": "cwd", "message": "is not an existing folder"}])
    cwd = str(cwd.resolve())
    parent = app.chat(wish["parent"]) if wish.get("parent") else None
    new = app.add_chat(cwd, wish["agent"], parent, wish.get("title"), target(app, wish.get("target")), wish.get("config"), fallback=target(app, wish.get("fallback")))
    app.store.put("recent", [cwd, *(p for p in app.store.get("recent", []) if p != cwd)][:12])
    if wish.get("prompt"):
        new.prompt(wish["prompt"])
    else:
        new.add("start")
    return new.row


def change_session(r):
    app, wish, session = r.app, r.body, r.app.chat(r.params["id"])
    look = {k: wish[k] for k in ("title", "archived") if k in wish}
    if "title" in look:
        session.kept["named"], look["title"] = "user", chat.short(look["title"], 200)
    if look:                                        # the chat itself has done nothing, so its time stays
        session.show(**look, updated_at=session.row["updated_at"])
    if "target" in wish:
        board = target(app, wish["target"])
        session.kept["picked"] = board is not None      # also if it's the same as before: from now on no plan changes it
        board = board or app.planned(session.row["cwd"])
        if board != session.row["target"]:
            session.log("target", {"target": board, "name": app.called(board) if board else "no board"})
            session.show(target=board)
        else:
            session.show(updated_at=session.row["updated_at"])
    if "agent" in wish and app.agents.get(wish["agent"])["id"] != session.row["agent"]:
        session.add("agent", wish["agent"])
    return session.row


def remove_session(r):
    r.app.remove_chat(r.params["id"])


def folder(app, path):
    path = pathlib.Path(path).expanduser()
    if not path.is_absolute() or not path.is_dir():
        raise Refused("not_found", "There is no folder %s." % path, 404)
    path, dirs = path.resolve(), []
    try:
        for entry in os.scandir(path):
            with contextlib.suppress(OSError):
                if entry.is_dir() and not entry.name.startswith("."):
                    dirs.append({"name": entry.name, "path": entry.path})
    except PermissionError:
        raise Refused("not_possible", "You may not look into %s." % path, 409)
    return {"path": str(path), "parent": str(path.parent) if path.parent != path else None, "dirs": sorted(dirs, key=lambda d: d["name"].lower()), "target": app.planned(path)}


def list_folder(r):
    return folder(r.app, r.query.get("path") or pathlib.Path.home())


def make_folder(r):
    new = pathlib.Path(folder(r.app, r.body["path"])["path"]) / r.body["name"].strip()
    try:
        new.mkdir()
    except OSError as e:
        raise Refused("not_possible", "Can't make the folder %s: %s" % (new, e.strerror), 409)
    return folder(r.app, new)


def find_files(r):
    top, want, found, seen = r.app.chat(r.query.get("session")).row["cwd"], r.query.get("q", "").lower(), [], 0
    for at, dirs, files in os.walk(top):
        dirs[:] = sorted(d for d in dirs if d not in SKIP and not d.startswith("."))
        for name in sorted(files):
            path = pathlib.Path(at, name)
            short = path.relative_to(top).as_posix()
            if want in short.lower() and not name.startswith("."):
                found.append({"uri": path.as_uri(), "name": short})
        seen += len(files)
        if len(found) >= 50 or seen > 50000:
            break
    return {"files": found[:50]}


def project_file(r):
    """A file in the folder of a chat that an answer names. A picture is shown, anything else can only be saved. Its path comes as an agent writes it:
    relative, whole, or as file://."""
    folder, wanted = pathlib.Path(r.app.chat(r.query.get("session")).row["cwd"]).resolve(), r.query.get("path", "")
    # in a link, %20 is a space. But a file may have that in its name, too
    names = [urllib.request.url2pathname(urllib.parse.urlsplit(wanted).path)] if wanted.lower().startswith("file:") else [wanted, urllib.parse.unquote(wanted)]
    for name in names:
        with contextlib.suppress(OSError, RuntimeError, ValueError):       # also links in a ring, a zero byte, no right to read it
            path = folder if is_far(name, folder) else (folder / name).resolve()        # follows links, so that none leads out of the folder
            if path.is_relative_to(folder) and path.is_file():
                size = path.stat().st_size
                with path.open("rb") as f:
                    ending = picture(f.read(16))
                break
    else:
        raise Refused("not_found", "There is no file %s in the folder of this chat that Hardwire can read." % names[-1], 404)
    if size > MAX_FILE:
        raise Refused("too_large", "%s is too large for the page. Open it in its folder." % path.name, 413)
    return File(path, PICTURES[ending]) if ending else File(path, name=path.name)


def file_name(r):
    """The ?name= of an upload, without folders and odd characters."""
    return re.sub(r"[\x00-\x1f/\\]", "", pathlib.PurePosixPath(r.query.get("name", "").replace("\\", "/")).name)[-150:] or "file"


def attach(r):
    if not r.data:
        raise Refused("invalid_arguments", "The file is empty.")
    kept = r.app.media.add(r.data, file_name(r))
    return {"type": "resource_link", "uri": "/api/attachments/" + kept["id"], "name": file_name(r), "mimeType": kept["mime"], "size": kept["size"]}


def attachment(r):
    kept = r.app.media.find(r.params["id"])
    if kept is None:
        raise Refused("not_found", "There is no such file.", 404)
    shown = kept["mime"] in PICTURES.values()
    return File(kept["path"], kept["mime"] if shown else "application/octet-stream", "" if shown else kept["path"].name, keep=True)


def run(r):
    job = r.app.jobs.run(r.app.chat(r.body["session"]) if r.body.get("session") else None, r.body["name"], r.body["arguments"], by="user")
    return {"job": job.row["id"], **{k: job.row[k] for k in ("state", "result", "error") if k in job.row}}


def take_image(r):
    return adapters.take(r.app, r.data, file_name(r), boards.find(r.query["board"]) if r.query.get("board") else None)


def image(r):
    row = r.app.store.artifact(r.params["id"])
    return File(r.app.store.image(row["id"]), name=row["name"])


def resolve_artifact(r):
    elf, chat = r.app.store.elf(r.app.store.artifact(r.params["id"])["id"]), r.app.chats.get(r.body.get("session"))
    return {"found": crashes.resolve_paths(r.body["paths"], elf, chat and chat.row["cwd"]) if elf else []}


def unwind_table(r):
    elf = r.app.store.elf(r.app.store.artifact(r.params["id"])["id"])
    table = crashes.unwind_table(elf) if elf else b""
    return File(table, keep=bool(table))            # the same image can get its ELF file later


def change_settings(r):
    with r.app.lock:                                # or two changes at the same time could undo each other
        before = r.app.settings()
        r.app.store.put("settings", {**before, **r.body})
    if r.app.rea.on() != before["rea_enabled"]:
        r.app.rea.switch()
    r.app.next_helper()                             # perhaps more of them may work now
    return r.app.settings()


# Hardwire ends when its answer is out, so that the page knows where to go on

def update(r):
    r.then = r.app.leaving.set
    return {"port": r.app.updates.install()}


def restart(r):
    r.app.can_leave()
    r.then = r.app.leaving.set
    return {"port": r.app.again()}


def stop(r):
    r.app.can_leave()
    r.then = r.app.leaving.set


def bootrom(r):
    """The boot ROM of the RP2040, which most programs for it call. Its licence allows the floating-point code only on a real RP2040 or under the
    GPLv2, so it isn't part of Hardwire. The user gets it from Raspberry Pi, the first time that a virtual Pico needs it."""
    path, (url, right) = r.app.folder / "rp2040-bootrom.bin", BOOTROM
    if path.exists():
        return File(path)
    try:
        with urllib.request.urlopen(url, timeout=8) as answer:      # an agent waits 10 seconds for a virtual board
            elf = answer.read(1 << 20)
    except OSError as e:
        raise Refused("download", "Can't fetch %s: %s" % (url, e), 409)
    if hashlib.sha256(elf).hexdigest() != right:
        raise Refused("download", "%s is not the file that Hardwire expects." % url, 409)
    rom, at, size, count = bytearray(16384), *struct.unpack_from("<I", elf, 28), *struct.unpack_from("<HH", elf, 42)
    for i in range(count):                          # the ELF file says which bytes go where
        kind, offset, _, address, length = struct.unpack_from("<5I", elf, at + i * size)
        if kind == 1 and address + length <= len(rom):
            rom[address:address + length] = elf[offset:offset + length]
    write_private(path, rom)
    return File(path)


def registers(r):
    """Our register file of a chip. The virtual boards in the page are built from it, so one of the user doesn't replace it here, as it does for find."""
    if r.params["chip"] not in REGISTERS:
        raise Refused("not_found", "There is no register file for %r." % r.params["chip"], 404)
    return File(REGISTERS[r.params["chip"]], "application/json")


ROUTES = {
    "GET /api/state": state,
    "POST /api/sessions": start_session,
    "PATCH /api/sessions/{id}": change_session,
    "DELETE /api/sessions/{id}": remove_session,
    "DELETE /api/sessions/{id}/queued/{message}": lambda r: {"prompt": r.app.chat(r.params["id"]).take_back(r.params["message"])},
    "GET /api/fs": list_folder,
    "POST /api/fs": make_folder,
    "GET /api/files": find_files,
    "GET /api/file": project_file,
    "POST /api/attachments": attach,
    "GET /api/attachments/{id}": attachment,
    "PUT /api/agents/{id}": lambda r: r.app.agents.change(r.params["id"], r.body),
    "POST /api/agents/{id}/check": lambda r: r.app.agents.check(r.params["id"]),
    "POST /api/agents/{id}/login": lambda r: r.app.agents.login(r.params["id"], r.body["method_id"]),
    "POST /api/agents/{id}/logout": lambda r: r.app.agents.logout(r.params["id"]),
    "POST /api/run": run,
    "POST /api/enclosure/open-slicer": bench.open_slicer,
    "PATCH /api/devices/{id}": lambda r: r.app.devices.remember(r.params["id"], r.body["board"]),
    "POST /api/jobs/{id}/cancel": lambda r: r.app.jobs.cancel(r.params["id"]),
    "GET /api/boards/{id}": lambda r: boards.get(r.params["id"]),
    "POST /api/artifacts": take_image,
    "GET /api/artifacts/{id}": image,
    "GET /api/artifacts/{id}/unwind": unwind_table,
    "POST /api/artifacts/{id}/resolve": resolve_artifact,
    "PUT /api/settings": change_settings,
    "GET /api/update": lambda r: r.app.updates.look(),
    "POST /api/update": update,
    "POST /api/restart": restart,
    "POST /api/stop": stop,
    "GET /api/bootrom/rp2040": bootrom,
    "GET /api/registers/{chip}": registers,
}
