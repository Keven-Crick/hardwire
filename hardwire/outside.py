"""Programs of others that agents can use: REA takes binaries apart, Sculta makes 3D parts. Each is an MCP server of its own, and the user installs
it; Hardwire works without them.

The model never gets their lists of tools: find searches them, and run("rea:<tool>") passes a call on and the answer back. Such a program holds
what it has opened or made per process, so every chat gets a process of its own, with its first call.

Copyright (c) 2026 Keven Crick. SPDX-License-Identifier: MIT"""
from __future__ import annotations

import base64
import collections
import contextlib
import difflib
import json
import re
import threading

from . import __version__, probe, programs
from .contract import Refused
from .rpc import Program, RpcError
from .tool_router import rank

HELLO = {"protocolVersion": "2025-11-25", "capabilities": {}, "clientInfo": {"name": "hardwire", "title": "Hardwire", "version": __version__}}
START, LONGEST, PATIENCE = 60, 1800, 15             # seconds: for its start, for one call, and to close what it has opened


class Outside:
    # what each of them says about itself
    id = name = get = ""                            # id stands before the names of its tools. get: how to install it
    names, meant = (), re.compile("(?!)")           # of its program; words that say that a search is about it

    def __init__(self, app):
        self.app, self.tools, self.about, self.version, self.closed = app, {}, "", None, False
        self.running, self.turns = {}, collections.defaultdict(threading.Lock)        # by chat id; None is the one that only says what it can do

    def on(self):
        """Does the user want it?"""
        return True

    def command(self, path, chat):
        """-> (what to start, its environment). chat is None if it only has to say what it can do."""
        return [path], programs.environment()

    def whole(self, name, args, folder):
        """The arguments of a call as this program wants them"""
        return args

    def introduction(self, folder):
        """-> the lines that find gives for its name alone"""
        raise NotImplementedError

    # the program

    def ask(self, path):
        """Start it once, to hear what it is and what it can do -> the running program. The caller stops it."""
        program, hello = self._start(None, path, None)
        self.about, self.version, tools, cursor = hello.get("instructions") or "", (hello.get("serverInfo") or {}).get("version"), {}, {}
        while cursor is not None:
            page = program.call("tools/list", cursor, START)
            tools.update({t["name"]: t for t in page.get("tools") or []})
            cursor = {"cursor": page["nextCursor"]} if page.get("nextCursor") else None
        self.tools = tools
        return program

    def ready(self):
        """-> {name: tool}, or an error that says why there are none"""
        with self.turns[None]:
            path = None if self.tools else probe.locate(*self.names)
            if path:
                try:
                    self.ask(path)
                finally:
                    self.stop(None)
        if not self.tools:
            raise Refused("tool_missing", "%s is not installed on this computer." % self.name, 409, get=self.get)
        return self.tools

    def _start(self, key, path, chat):
        """-> (the running program, what it says about itself)"""
        argv, env = self.command(path, chat)        # not in the folder of the chat: a stranger's project must not bring settings along for it
        program = self.running[key] = Program(self.name, argv, self.app.folder, env, self._hear, lambda method, params, answer: method == "ping" and answer({}) is None)
        try:
            if self.closed:
                raise Refused("closed", "Hardwire is ending.", 409)
            hello = program.call("initialize", HELLO, START)
            program.tell("notifications/initialized", {})
            return program, hello
        except BaseException:
            self.stop(key)
            raise

    def _hear(self, method, params):
        job = self.app.jobs.rows.get(params.get("progressToken")) if method == "notifications/progress" else None
        if job:
            job.say(params.get("message") or "")

    def stop(self, key):
        """End the one of a chat, if it has one."""
        program = self.running.pop(key, None)
        if program:
            program.stop(PATIENCE)

    def close(self):
        self.closed = True
        for key in list(self.running):
            self.stop(key)

    # find

    def find(self, what, chat):
        """what: nothing, the name of a tool, or words -> text"""
        tools, folder = self.ready(), chat.row["cwd"] if chat else "the folder of the chat"
        if what in tools:
            t = tools[what]
            return "\n".join(["%s:%s  %s" % (self.id, what, t.get("title") or ""), t.get("description") or "", "Arguments, as a JSON Schema: " + json.dumps(t["inputSchema"], ensure_ascii=False, separators=(",", ":")),
                              "Paths may be relative to %s. Inside lists and objects write them in full." % folder])
        if what:
            rows = self.matching(what, 15)
            if not rows:
                raise Refused("not_found", "No tool of %s matches %r." % (self.name, what), 404,
                              problems=[{"field": "query", "message": "matches nothing", "accepted": '%s:<tool>, or other words. find("%s") says what it does' % (self.id, self.id)}])
            return "\n".join(["Open one of these with find:", *rows])
        return "\n".join(self.introduction(folder))

    def rows(self):
        """-> [(reference, first sentence, everything it says)] of its tools"""
        first = lambda text: re.split(r"(?<=\.)\s", text, maxsplit=1)[0]
        return [("%s:%s" % (self.id, n), first(t.get("description") or ""), t.get("description") or "") for n, t in self.tools.items()]

    def matching(self, words, most):
        """-> a line for each tool that fits the words, best first"""
        return ["%s  %s" % row for row in rank(words, self.rows(), most)]

    def beside(self, query):
        """The same for an ordinary search, if it is about what this program does. An error says why it can't help with it."""
        if not self.meant.search(query) or not self.on():
            return []
        self.ready()
        return self.matching(re.sub(r"(?i)\b%s\b" % self.id, " ", query), 6)

    # run

    def spec(self, name):
        """What Jobs needs to know about one of its tools. The program checks the arguments itself."""
        tools = self.ready()
        if name not in tools:
            raise Refused("invalid_arguments", "%s has no tool %r." % (self.name, name),
                          problems=[{"field": "name", "message": "is not a tool of " + self.name, "accepted": ["%s:%s" % (self.id, n) for n in difflib.get_close_matches(name, tools, 5, 0.5)]}])
        return {"arguments": {}, "stoppable": True}

    def run(self, call):
        if call.chat is None:
            raise Refused("invalid_arguments", "%s needs a chat, because every chat has its own." % self.name)
        name, program = call.row["verb"].partition(":")[2], self._of(call.chat)
        args = self.whole(name, call.args, call.folder)

        def asked(id):
            def stop():
                with contextlib.suppress(Refused):  # it has just ended by itself
                    program.tell("notifications/cancelled", {"requestId": id, "reason": "The user stopped it."})
                program.give_up(id)
            call.on_stop(stop)
        try:
            answer = program.call("tools/call", {"name": name, "arguments": args, "_meta": {"progressToken": call.row["id"]}}, LONGEST, asked)
        except RpcError as e:
            raise Refused(self.id + "_failed", "%s: %s" % (self.name, e), 409)
        except Refused as e:
            if e.error["code"] == "no_answer":      # it hangs; the next call starts another one
                self.stop(call.chat.id)
            raise
        blocks = answer.get("content") or []
        texts = [b.get("text") or "" for b in blocks if b.get("type") == "text"]
        if answer.get("isError"):
            raise self._failed(name, "\n".join(texts))
        if isinstance(answer.get("structuredContent"), dict):       # the first text is the same once more
            result = {**answer["structuredContent"], **({"more": texts[1:]} if texts[1:] else {})}
        else:
            result = {"text": "\n".join(texts)}
        pictures = [self.app.media.add(base64.b64decode(b["data"]))["id"] for b in blocks if b.get("type") == "image"]
        return {**result, "pictures": pictures} if pictures else result

    def _of(self, chat):
        """-> the running program of this chat"""
        with self.turns[chat.id]:                   # an agent may make its first two calls at once
            program = self.running.get(chat.id)
            if program is None or program.ended:
                program, _ = self._start(chat.id, probe.locate(*self.names) or self.names[0], chat)
                if chat.gone or not self.on():      # both can happen while it starts
                    self.stop(chat.id)
                    raise Refused("closed", "The chat was closed, or %s was turned off." % self.name, 409)
            return program

    def _failed(self, name, text):
        """An error of the program as one of ours. Everything it says goes along."""
        try:
            error = json.loads(text)["error"]
            code, message = error.pop("code"), error.pop("message")
        except (ValueError, KeyError, TypeError, AttributeError):
            return Refused(self.id + "_failed", "%s: %s" % (self.name, text[:4000] or "it failed and did not say why."), 409)
        return Refused(code, message + (' find("%s:%s") shows its arguments.' % (self.id, name) if error.get("category") == "invalid_input" else ""), 409, **{self.id: error})
