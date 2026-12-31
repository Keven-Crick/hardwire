"""JSON-RPC 2.0 with a program that we start: one message per line on its stdin and stdout. The agents (ACP) and REA (MCP) speak it.

Copyright (c) 2026 Keven Crick. SPDX-License-Identifier: MIT"""
from __future__ import annotations

import collections
import contextlib
import json
import queue
import subprocess
import threading
import types

from . import programs
from .contract import Refused


class RpcError(Exception):
    """The program answered with an error. Only the code has a fixed meaning. said: its last words on stderr"""

    def __init__(self, error, said=()):
        self.code, self.data = error.get("code"), error.get("data")
        words = [str(error.get("message") or error).rstrip(".")]
        if self.code == -32603:                     # "Internal error" alone helps nobody. The reason is beside it
            words += [self.data["details"]] if isinstance(self.data, dict) and isinstance(self.data.get("details"), str) else []
            words += list(said)[-1:]
        super().__init__(": ".join(words))


class Program:
    def __init__(self, name, argv, cwd, env, hear=lambda method, params: None, ask=None):
        """name is for messages to the user. hear(method, params) gets what the program tells. ask(method, params, answer) gets what it
        asks and returns whether it takes the question; answer(result) may be called later and from anywhere."""
        self.name, self.hear, self.ask = name, hear, ask
        self.waiting, self.count, self.ended = {}, 0, False
        self.turn, self.said = threading.Lock(), collections.deque(maxlen=8)
        self.ending, self.stopped = threading.Lock(), False
        self.errors, self.reader = threading.Thread(target=self._errors, daemon=True), threading.Thread(target=self._read, daemon=True)
        born = queue.SimpleQueue()
        threading.Thread(target=self._live, args=(born, argv, {"cwd": cwd, "env": env}), daemon=True).start()
        wrong = born.get()
        if wrong:
            raise wrong

    def call(self, method, params, seconds=None, asked=lambda id: None):
        """-> the result. asked(id) is called when the question is out, for a caller that may want to give_up(id) before the answer comes."""
        with self.turn:
            self.count += 1
            id, box = self.count, queue.SimpleQueue()
            self.waiting[id] = box
        try:
            self._send({"id": id, "method": method, "params": params})
            asked(id)
            answer = None if self.ended and box.empty() else box.get(timeout=seconds)
        except queue.Empty:
            raise Refused("no_answer", "%s did not answer %s within %d seconds." % (self.name, method, seconds), 409)
        finally:
            del self.waiting[id]
        if answer is None:
            raise self._gone()
        if "error" in answer:
            raise RpcError(answer["error"], self.said)
        return answer.get("result") or {}

    def later(self, method, params, done, asked):
        """As call, but nobody waits here. done(answer) is called between what the program tells before and after it; None: it has ended.
        asked(id) is called before the question goes out, and can still stop it by raising."""
        with self.turn:
            self.count += 1
            id = self.count
            self.waiting[id] = types.SimpleNamespace(put=lambda answer: self.waiting.pop(id, None) and done(answer))
        try:
            asked(id)
            self._send({"id": id, "method": method, "params": params})
        except BaseException:
            self.waiting.pop(id, None)
            raise

    def give_up(self, id):
        """Let call end now, with an RpcError."""
        box = self.waiting.get(id)
        if box:
            box.put({"error": {"message": "%s was not waited for." % self.name}})

    def tell(self, method, params):
        self._send({"method": method, "params": params})

    def stop(self, patience=3):
        """End it and what it has started. That happens once, because its number may be another program's afterwards. Who comes later waits until it's done."""
        with self.ending:
            if not self.stopped:
                programs.stop(self.p, patience)
                self.stopped = True

    def _gone(self):
        self.errors.join(1)
        return Refused("program_ended", " ".join([self.name + " ended.", *self.said]), 409)

    def _send(self, message):
        try:
            with self.turn:
                self.p.stdin.write(json.dumps({"jsonrpc": "2.0", **message}) + "\n")
                self.p.stdin.flush()
        except (OSError, ValueError):               # the pipe is broken or closed
            raise self._gone()

    def _errors(self):
        with self.p.stderr:
            for line in self.p.stderr:
                if line.strip():
                    self.said.append(line.strip()[:500])

    def _read(self):
        try:
            with self.p.stdout:
                for line in self.p.stdout:
                    try:
                        message = json.loads(line)
                    except ValueError:
                        message = None
                    if isinstance(message, dict):
                        self._take(message)
                    else:                           # words, or a number, which is JSON as well
                        self.said.append(line.strip()[:500])
            self.p.wait()
        finally:                                    # also after a bug in hear or ask, so that nobody waits forever
            self._over()

    def _live(self, born, argv, where):
        """One thread starts the program and stays until its end: on Linux a program can ask to end together with the thread that started it, and Grok Build does.
        What it has started ends with it. Something that has left its group may still hold its output, but nobody waits for that."""
        try:
            self.p = programs.start(argv, **where, stdin=subprocess.PIPE, stdout=subprocess.PIPE, stderr=subprocess.PIPE, text=True, encoding="utf-8", errors="replace")
        except Exception as e:
            return born.put(e)
        self.errors.start()
        self.reader.start()
        born.put(None)
        self.p.wait()
        self.stop()
        self.reader.join(1)                         # it still has the last words to read
        self._over()

    def _over(self):
        self.ended = True
        for box in list(self.waiting.values()):
            box.put(None)
        with self.turn, contextlib.suppress(OSError, ValueError):
            self.p.stdin.close()

    def _take(self, m):
        if "method" not in m:
            box = self.waiting.get(m.get("id"))
            if box:
                box.put(m)
        elif "id" not in m:
            self.hear(m["method"], m.get("params") or {})
        elif not (self.ask and self.ask(m["method"], m.get("params") or {}, lambda result: self._send({"id": m["id"], "result": result}))):
            self._send({"id": m["id"], "error": {"code": -32601, "message": "Hardwire does not offer %s" % m["method"]}})
