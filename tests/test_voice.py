"""Voice calls, tried on a running copy of Hardwire.

    python3 tests/test_voice.py

The model, the page and what a provider hears and says are played by the test.

Copyright (c) 2026 Keven Crick. SPDX-License-Identifier: MIT"""
from __future__ import annotations

import contextlib
import json
import queue
import re
import socket
import sys
import threading
import time
import unittest
from unittest import mock

import test_core
from test_core import text

from hardwire import schema, speech, voice      # noqa: E402
from hardwire.contract import Refused           # noqa: E402

SECRET = "sk-voice-0123456789abcdef"
SECOND = bytes(48000)                               # of sound at 24000 samples


class Live:
    """In place of speech.Live. The test says with tell_us() what the provider does."""
    hears_at = speaks_at = 24000
    all, refuse, gate = [], None, None

    def __init__(self, place, wish, hear):
        self.place, self.wish, self.tell_us, self.did, self.closed = place, wish, hear, [], False
        Live.all.append(self)
        if Live.gate:
            Live.gate.wait(20)
        if Live.refuse:
            self.closed = True
            raise Live.refuse

    def __getattr__(self, name):
        if name not in ("listen", "hands", "speech", "cut", "result", "tell", "quiet"):
            raise AttributeError(name)
        return lambda *args: self.did.append((name, *args))

    def close(self):
        self.closed = True


class Mouth:
    """In place of speech.Mouth: half a second of sound for each sentence"""
    speaks_at = 24000
    all = []

    def __init__(self, place, voice=None, speed=1.0, model=None):
        self.place, self.voice, self.said, self.closed = place, voice, [], False
        Mouth.all.append(self)

    def say(self, text):
        self.said.append(text)
        yield SECOND[:24000]
        yield SECOND[:24000]

    def hush(self):
        pass

    def close(self):
        self.closed = True


class Aloud:
    """In place of speech.Aloud"""

    def __init__(self):
        self.rest = ""

    def feed(self, text):
        *done, self.rest = re.split(r"(?<=[.!?])\s+", self.rest + text)
        return done

    def end(self):
        rest, self.rest = self.rest.strip(), ""
        return [rest] if rest else []


class Caller(test_core.Page):
    """The page of a call: a WebSocket of its own. Everything that it gets has to be as in the contract."""

    def __init__(self, page):
        self.app, self.cookie, self.messages, self.at, self.more = page.app, page.cookie, [], 0, threading.Condition()
        self.odd, self.left = [], threading.Event()
        self.sock = socket.create_connection(("127.0.0.1", self.app.port))
        self.read = self.sock.makefile("rb")
        self.sock.sendall(("GET /ws/voice HTTP/1.1\r\nHost: 127.0.0.1:%d\r\nOrigin: %s\r\nCookie: %s\r\nUpgrade: websocket\r\nConnection: Upgrade\r\n"
                           "Sec-WebSocket-Version: 13\r\nSec-WebSocket-Key: dGhlIHNhbXBsZSBub25jZQ==\r\n\r\n" % (self.app.port, self.app.url, self.cookie)).encode())
        while self.read.readline() != b"\r\n":
            pass
        threading.Thread(target=self._listen, daemon=True).start()

    def _listen(self):
        rules = self.app.contract["sockets"]["/ws/voice"]["from_server"]
        with contextlib.suppress(OSError, ValueError):
            while head := self.read.read(2):
                size = head[1] if head[1] < 126 else int.from_bytes(self.read.read(2 if head[1] == 126 else 8), "big")
                data, kind = self.read.read(size), head[0] & 15
                if kind == 8:
                    self.sock.sendall(b"\x88\x80abcd")
                m = json.loads(data) if kind == 1 else {"t": "goodbye" if kind == 8 else "pcm", "size": size}
                if kind == 1:
                    self.odd += schema.problems(m, rules[m["t"]], self.app.contract)
                with self.more:
                    self.messages.append(m)
                    self.more.notify_all()
        self.left.set()

    def sound(self, pcm):
        self.sock.sendall(b"\x82\xfe" + len(pcm).to_bytes(2, "big") + bytes(4) + pcm)

    def get(self, t, **what):
        """-> the next message of this kind with these values"""
        return self.wait(lambda m: m["t"] == t and all(m.get(k) == v for k, v in what.items()), 15)

    def hang_up(self):
        self.sock.shutdown(socket.SHUT_RDWR)
        self.left.wait(5)

    def close(self):
        with contextlib.suppress(OSError):          # else the thread that reads would hold it open when a test fails
            self.sock.shutdown(socket.SHUT_RDWR)
        self.read.close()
        self.sock.close()


def until(right, seconds=15):
    end = time.monotonic() + seconds
    while not (found := right()):
        if time.monotonic() > end:
            raise AssertionError("it didn't happen")
        time.sleep(0.01)
    return found


def voice_is_quiet(live):
    return [did[1] for did in live.did if did[0] == "quiet"][-1]


class Calls(unittest.TestCase):
    start, end, fetch, chat = (getattr(test_core.Hardwire, name) for name in ("start", "end", "fetch", "chat"))       # not its tests

    def setUp(self):
        test_core.Hardwire.setUp(self)
        Live.all, Live.refuse, Live.gate, Mouth.all = [], None, None, []
        self.heard, self.asked, self.can = queue.SimpleQueue(), [], {}

        def transcribe(place, pcm, rate, language="", model=None):
            self.asked.append((place, len(pcm), rate, language, model))
            return self.heard.get(timeout=15)
        nothing = {"realtime": None, "loop": None}
        for name, other in (("Live", Live), ("Mouth", Mouth), ("Aloud", Aloud), ("transcribe", transcribe), ("look", lambda place, seconds=2.0: self.can.get(place.speaker, nothing))):
            self.enterContext(mock.patch.object(speech, name, other))
        self.callers = []
        self.addCleanup(lambda: [self.assertEqual((c.odd, c.close()), ([], None)) for c in self.callers])

    def call(self, id=None, ready=True, **more):
        caller = Caller(self.page)
        self.callers.append(caller)
        if id:                                      # as the page does it: it says whom it has shown to the user
            way = more.pop("way", None) or self.page.do("GET", "/api/voice")["agents"]["local"]["way"]
            caller.send("start", session=id, way=way, **{"hands": "free", "can": {"hears": True, "speaks": True}, **more})
        if id and ready:
            caller.ready = caller.get("ready")
        return caller

    def choose(self, way, **more):
        self.app.store.set_key("openai", SECRET)
        return self.page.do("PUT", "/api/voice/local", {"way": way, **more})

    def said(self, id):
        return [(e["data"]["who"], e["data"]["text"]) for e in self.app.store.events(id) if e["kind"] == "voice"]

    def nothing_is_left(self, id=None):
        until(lambda: not self.app.calls)
        until(lambda: not [f for f in self.frames() if f == voice.__file__])
        self.assertTrue(all(thing.closed for thing in [*Live.all, *Mouth.all]))
        if id in self.app.chats:
            self.assertEqual((self.app.chat(id).ears, self.app.chat(id).after), ([], []))

    def frames(self):
        """The files in which any thread is right now"""
        for frame in sys._current_frames().values():
            while frame:
                yield frame.f_code.co_filename
                frame = frame.f_back

    def test_realtime(self):
        """From start to hang-up: a tool, an answer that is told, a question, talking over it, and what is in the chat afterwards"""
        go_on = threading.Event()
        self.addCleanup(go_on.set)
        self.model.say = lambda messages: go_on.wait(20) and "The LED blinks on pin 5.\n```c\nint secret_code;\n```"
        id = self.chat("sim:uno")
        self.app.chat(id).talked("user", "Something from before.")
        self.choose("realtime:openai", voice="cedar", speed=4)
        page = self.call(id, language="de-DE")
        live = Live.all[0]
        self.assertEqual({k: page.ready[k] for k in ("way", "speaker", "voice", "speed", "rate", "hears", "ends", "notice")},
                         {"way": "realtime:openai", "speaker": "OpenAI", "voice": "cedar", "speed": 1.5, "rate": 24000, "hears": "provider", "ends": "provider", "notice": None})
        self.assertEqual((live.place.key, live.wish.voice, live.wish.speed, live.wish.language, [t["name"] for t in live.wish.tools]), (SECRET, "cedar", 1.5, "de-DE", ["ask_agent", "chat_status", "stop_agent"]))
        for words in ("Other local server", "sim:uno", "Something from before."):
            self.assertIn(words, live.wish.instructions)
        page.get("state", state="listening")
        page.sound(b"\1\0" * 480)
        until(lambda: ("listen", b"\1\0" * 480) in live.did)

        live.tell_us("begun")                       # the answer is there before the words that it answers
        live.tell_us("ended")
        page.get("state", state="thinking")
        live.tell_us("words", item="a", text="I ask the agent.")
        live.tell_us("sound", item="a", pcm=SECOND)
        live.tell_us("spoken", item="a")
        page.get("sound", item="a", last=False)
        page.get("pcm", size=48000)
        page.get("sound", item="a", last=True)
        page.send("played", item="a")
        until(lambda: live.did[-1] == ("quiet", True))
        self.assertEqual(self.said(id)[1:], [])
        live.tell_us("heard", text="Blink the LED", final=True)
        page.get("heard", final=True)
        until(lambda: self.said(id)[1:] == [("user", "Blink the LED"), ("voice", "I ask the agent.")])

        live.tell_us("call", id="1", name="ask_agent", arguments={"request": "Blink the LED on pin 5"})
        until(lambda: ("result", "1", {"state": "begun"}) in live.did)
        page.get("state", state="working")
        self.assertEqual(self.page.event("prompt", id)["prompt"], [{"type": "text", "text": "Blink the LED on pin 5", "voice": "relayed"}])
        self.app.chat(id).row["steers"] = False     # as an agent that takes nothing in during a turn
        live.tell_us("call", id="2", name="ask_agent", arguments={"request": "And then?"})
        self.assertEqual(until(lambda: [d for d in live.did if d[:2] == ("result", "2")])[0][2]["state"], "waits")
        for name, arguments in (("ask_agent", {}), ("ask_agent", {"request": " "}), ("erase", {}), ("ask_agent", "x")):       # what a model gets wrong doesn't end the call
            live.tell_us("call", id="wrong", name=name, arguments=arguments)
        until(lambda: len([d for d in live.did if d[:2] == ("result", "wrong") and "error" in d[2]]) == 4)
        answers = []
        self.app.chat(id).question({"title": "Erase the board"}, [{"optionId": "yes", "name": "Yes"}], "agent", answers.append)
        page.get("state", state="needs_you", activity="Erase the board")
        live.tell_us("heard", text="Yes, do it", final=True)
        live.tell_us("call", id="3", name="chat_status", arguments={})
        status = until(lambda: [d for d in live.did if d[:2] == ("result", "3")])[0][2]
        self.assertEqual((status["question"], status["waiting"], answers), ("Erase the board", ["And then?"], []))
        self.app.chat(id).answer(next(iter(self.app.chat(id).questions)), "yes")
        page.get("state", state="working")
        go_on.set()
        told = until(lambda: (t := [d[1] for d in live.did if d[0] == "tell"]) and len(t) >= 3 and t)
        self.assertIn("Erase the board", told[0])
        self.assertIn("The LED blinks on pin 5.", told[1])
        self.assertNotIn("secret_code", told[1])

        live.tell_us("words", item="b", text="One two three four")          # the user talks over it after a half
        live.tell_us("sound", item="b", pcm=SECOND)
        live.tell_us("words", item="c", text="Nobody hears this")
        live.tell_us("sound", item="c", pcm=SECOND)
        live.tell_us("begun")
        page.get("hush")
        live.tell_us("sound", item="b", pcm=SECOND[:100])                     # was on its way
        page.send("cut", item="b", ms=500)
        until(lambda: ("cut", "b", 500) in live.did and ("cut", "c", 0) in live.did)
        self.assertEqual(live.did[-1][0], "cut")                                 # not quiet: the user still speaks
        live.tell_us("heard", text="No, stop it", final=True)
        live.tell_us("ended")
        until(lambda: live.did[-1] == ("quiet", True))
        until(lambda: self.said(id)[-2:] == [("voice", "One two"), ("user", "No, stop it")])
        self.assertNotIn({"t": "pcm", "size": 100}, page.messages)

        self.enterContext(mock.patch.object(voice, "LATE", 0.1))             # words that come too late
        live.tell_us("begun")
        live.tell_us("ended")
        live.tell_us("words", item="d", text="Yes.")
        live.tell_us("sound", item="d", pcm=SECOND)
        page.send("played", item="d")
        until(lambda: self.said(id)[-1] == ("voice", "Yes."))
        live.tell_us("heard", text="Is it on?", final=True)
        until(lambda: self.said(id)[-1] == ("user", "Is it on?"))

        live.tell_us("words", item="e", text="Again and again")              # the page hears the user talk over it before the provider does. Nothing new may begin then
        live.tell_us("sound", item="e", pcm=SECOND)
        page.get("sound", item="e")
        page.send("cut", item="e", ms=100)
        until(lambda: live.did[-1] == ("cut", "e", 100))
        self.assertFalse(voice_is_quiet(live))
        live.tell_us("begun")
        live.tell_us("heard", text="Wait", final=True)
        live.tell_us("ended")
        live.tell_us("idle")                        # it has nothing to say to that
        until(lambda: voice_is_quiet(live))

        go_on.clear()
        live.tell_us("call", id="4", name="ask_agent", arguments={"request": "Something long"})
        self.page.wait(lambda m: m["t"] == "event" and m["kind"] == "prompt" and "Something long" in json.dumps(m))
        tells = len([d for d in live.did if d[0] == "tell"])
        live.tell_us("call", id="5", name="stop_agent", arguments={})
        until(lambda: ("result", "5", {"state": "stopped"}) in live.did)
        self.assertEqual(self.page.event("stop", id), {"stopReason": "cancelled"})
        page.get("state", state="listening")
        self.assertEqual(len([d for d in live.did if d[0] == "tell"]), tells)     # it knows that already
        page.send("hands", hands="hold")
        page.send("speech", on=True)
        page.send("speech", on=False)
        until(lambda: [d for d in live.did if d[0] in ("hands", "speech")] == [("hands", "hold"), ("speech", True), ("speech", False)])
        page.hang_up()
        self.nothing_is_left(id)
        self.assertNotIn(SECRET, json.dumps([page.messages, self.page.messages]))

    def test_loop(self):
        """Speech to text, the agent, and its answer aloud. Then the user talks over it: a word for stop, something else, and something else while a tool is at work."""
        go_on, said = threading.Event(), []
        self.addCleanup(go_on.set)
        self.model.say = lambda messages: said.append(messages) or "One is here. Two is here. Three is here."
        id = self.chat()
        self.choose("loop:openai")
        page = self.call(id, language="en-US")
        self.assertEqual({k: page.ready[k] for k in ("way", "voice", "rate", "hears", "speaks", "ends")}, {"way": "loop:openai", "voice": "marin", "rate": 16000, "hears": "provider", "speaks": "provider", "ends": "page"})

        def speak(words):
            page.send("speech", on=True)
            page.sound(bytes(3200))
            page.send("speech", on=False)
            self.heard.put(words)
            page.get("heard", text=words, final=True)
        page.sound(bytes(3200))                     # nobody speaks, so this doesn't count
        speak("Count to three")
        self.assertEqual([(p.key, *rest) for p, *rest in self.asked], [(SECRET, 3200, 16000, "en-US", None)])
        self.assertEqual(self.page.event("prompt", id)["prompt"], [{"type": "text", "text": "Count to three", "voice": "aloud"}])
        first = page.get("words", text="One is here.")["item"]
        page.get("sound", item=first, last=False)
        page.get("sound", item=first, last=True)
        second = page.get("words", text="Two is here.")["item"]       # it is made while the first one plays, and the third isn't yet
        page.get("sound", item=second, last=True)
        self.page.event("stop", id)
        self.assertEqual(Mouth.all[0].said, ["One is here.", "Two is here."])
        page.send("played", item=first)
        third = page.get("words", text="Three is here.")["item"]
        page.get("sound", item=third, last=True)
        page.send("cut", item=second, ms=100)
        page.get("hush")

        def slow(messages):
            said.append(messages)
            go_on.wait(20)
            return "Done."
        self.model.say = slow                       # a word for stop
        speak("Do something")
        self.page.event("prompt", id)
        until(lambda: "Do something" in json.dumps(said[-1]))
        speak("Stopp!")
        self.assertEqual(self.page.event("stop", id), {"stopReason": "cancelled"})
        until(lambda: self.app.chat(id).row["status"] == "ready")
        self.assertEqual(self.app.chat(id).row["queued"], [])

        speak("Do something again")                 # something else, while no tool is open: our own agent takes it in, and its turn goes on
        self.page.event("prompt", id)
        until(lambda: "Do something again" in json.dumps(said[-1]))
        speak("No, count the pins")
        self.assertEqual(self.page.event("prompt", id)["prompt"][0]["text"], "No, count the pins")
        go_on.set()
        self.assertEqual(self.page.event("stop", id), {"stopReason": "end_turn"})
        page.send("played", item=page.get("words", text="Done.")["item"])
        go_on.clear()                               # the turn of a CLI is stopped. It hadn't answered yet, so it gets both parts of what the user said
        with mock.patch.dict(self.app.agents.rows["local"], kind="cli"):
            speak("Turn the LED on")
            self.page.event("prompt", id)
            until(lambda: "Turn the LED on" in json.dumps(said[-1]))
            speak("but only at night")
            self.assertEqual(self.page.event("stop", id), {"stopReason": "cancelled"})
            self.assertEqual(self.page.event("prompt", id)["prompt"][0]["text"], "Turn the LED on but only at night")
            go_on.set()
            self.assertEqual(self.page.event("stop", id), {"stopReason": "end_turn"})
        page.send("played", item=page.get("words", text="Done.")["item"])

        go_on.clear()                               # something else, while a tool is at work
        self.enterContext(mock.patch.object(self.app.jobs, "call", lambda *_: go_on.wait(20) and [{"type": "text", "text": "built"}]))
        self.model.say = lambda messages: "It is built." if messages[-1]["role"] == "tool" else [("run", {"name": "build"})] if "Build it" in json.dumps(messages[-1]) else "Pin 13."
        speak("Build it")
        self.page.event("prompt", id)
        page.get("state", state="working", activity="build")
        speak("Which pin is it?")
        self.page.wait(lambda m: m["t"] == "session" and [q["text"] for q in m["session"]["queued"]] == ["Which pin is it?"])
        self.assertTrue(self.app.chat(id).turn and not self.app.chat(id).stopping)
        go_on.set()                                 # it takes that in after its tool
        self.assertEqual(self.page.event("prompt", id)["prompt"][0]["text"], "Which pin is it?")
        page.get("words", text="Pin 13.")
        self.assertEqual(self.page.event("stop", id), {"stopReason": "end_turn"})
        self.assertEqual(self.said(id), [])         # everything is in the chat as a message already
        page.hang_up()
        self.nothing_is_left(id)

        self.choose("loop:browser")                 # and the same with what the browser can do
        page = self.call(id)
        self.assertEqual((page.ready["way"], page.ready["hears"], page.ready["speaks"]), ("loop:browser", "browser", "browser"))
        page.send("said", text="And the ground?")
        page.get("say", text="Pin 13.")
        page.hang_up()
        self.nothing_is_left(id)

    def why(self, page, code):
        """How this call has ended -> what the user reads"""
        error = page.get("error")["error"]
        self.assertEqual(error["code"], code, error)
        page.get("goodbye")
        self.assertTrue(page.left.wait(5))
        return error["message"]

    def test_who_hears_and_speaks(self):
        """What Hardwire chooses by itself for each of the 14 agents, and what the user can choose"""
        ways = lambda: {id: a["way"] for id, a in self.page.do("GET", "/api/voice")["agents"].items()}
        self.assertEqual(set(ways().values()), {"loop:browser"})
        self.assertEqual(len(ways()), 14)
        everywhere = [w["way"] for w in self.page.do("GET", "/api/voice")["agents"]["codex"]["ways"]]
        self.assertNotIn("loop:ollama", everywhere)
        self.app.store.set_key("xai", SECRET)       # one live voice is enough for all of them, but it gets nothing of a model on this computer by itself
        mine = dict.fromkeys(("ollama", "lmstudio", "local"), "loop:browser")
        self.assertEqual({id: way for id, way in ways().items() if way != "realtime:xai"}, mine)
        self.app.store.set_key("google", SECRET)
        self.assertEqual({id: way for id, way in ways().items() if way != "realtime:xai"}, {"antigravity": "realtime:google", "google": "realtime:google", **mine})
        for id in ("openai", "qwen", "anthropic", "openrouter", "deepseek"):
            self.app.store.set_key(id, SECRET)
        part = {"model": "m", "voices": [], "speed": None, "rate": 16000}
        self.can = {"ollama": {"realtime": part, "loop": {"hears": "w", "speaks": "k", "voices": ["af"], "speed": [0.5, 2]}}, "lmstudio": {"realtime": None, "loop": {"hears": "w", "speaks": None, "voices": [], "speed": None}}}
        self.page.do("PUT", "/api/voice/openai", {"voice": "Eve", "speed": 0.25})
        status, _, data = self.page.ask("GET", "/api/voice")
        self.assertNotIn(SECRET.encode(), data)
        got = json.loads(data)
        self.assertEqual(schema.problems(got, {"$ref": "#/$defs/voice"}, self.app.contract), [])
        self.assertEqual({id: a["way"] for id, a in got["agents"].items()}, {
            "codex": "realtime:openai", "antigravity": "realtime:google", "grok": "realtime:xai", "claude": "realtime:openai", "openai": "realtime:openai", "anthropic": "realtime:openai",
            "google": "realtime:google", "xai": "realtime:xai", "openrouter": "realtime:openai", "deepseek": "realtime:openai", "qwen": "realtime:qwen", "ollama": "realtime:ollama", "lmstudio": "loop:lmstudio", "local": "loop:browser"})
        keys = {id: self.app.store.keys()[id] for id in ("openai", "xai", "google", "qwen")}      # without a live voice, a loop with their own server
        for id in keys:
            self.app.store.set_key(id, "")
        self.assertEqual({id: way for id, way in ways().items() if way != "loop:browser"}, {"ollama": "realtime:ollama", "lmstudio": "loop:lmstudio"})
        for id, key in keys.items():
            self.app.store.set_key(id, key)
        offered = {w["way"]: w for w in got["agents"]["anthropic"]["ways"]}
        self.assertTrue({"realtime:openai", "loop:qwen", "realtime:ollama", "loop:lmstudio", "loop:browser"} <= set(offered))
        self.assertTrue(all(w["ready"] for w in offered.values()))
        self.assertEqual((got["agents"]["openai"]["voice"], got["agents"]["openai"]["speed"], got["agents"]["openai"]["chosen"]["voice"]), ("marin", 0.25, "Eve"))      # that voice is another provider's
        self.assertFalse(next(w for w in got["agents"]["local"]["ways"] if w["way"] == "loop:local")["ready"])
        self.app.store.set_key("openai", "")
        missing = next(w for w in self.page.do("GET", "/api/voice")["agents"]["codex"]["ways"] if w["way"] == "realtime:openai")
        self.assertEqual((missing["ready"], missing["why"]), (False, "Save an OpenAI API key in Settings."))
        chosen = self.page.do("PUT", "/api/voice/codex", {"way": "realtime:xai", "voice": "Rex", "speed": 0.3, "fallback": "browser"})["agents"]["codex"]
        self.assertEqual((chosen["way"], chosen["voice"], chosen["speed"], chosen["chosen"]["fallback"]), ("realtime:xai", "Rex", 0.7, "browser"))
        for id, body, status in (("codex", {"way": "realtime:evil"}, 400), ("codex", {"way": "loop:https://evil.example"}, 400), ("codex", {"base_url": "https://evil.example"}, 400), ("nobody", {}, 404)):
            self.assertEqual(self.page.ask("PUT", "/api/voice/" + id, body)[0], status)

        self.page.do("PUT", "/api/voice/all", {"way": "realtime:google", "voice": "Kore", "fallback": "browser"})       # one choice for all, except where there is another
        got = self.page.do("GET", "/api/voice")
        self.assertEqual({(a["way"], a["voice"]) for id, a in got["agents"].items() if id not in ("codex", "openai")}, {("realtime:google", "Kore")})      # so for the local ones too
        self.assertEqual((got["agents"]["codex"]["way"], got["agents"]["codex"]["voice"], got["agents"]["openai"]["voice"]), ("realtime:xai", "Rex", "Puck"))
        self.assertEqual((got["all"]["chosen"]["way"], got["agents"]["claude"]["chosen"]["way"], voice.wanted(self.app, "claude")["fallback"]), ("realtime:google", None, "browser"))
        self.page.do("PUT", "/api/voice/all", {"way": None, "fallback": None})
        self.assertEqual((ways()["grok"], voice.wanted(self.app, "claude")["fallback"]), ("realtime:xai", "stop"))

        id = self.chat()                            # a speaker that can only hear
        self.page.do("PUT", "/api/voice/local", {"way": "loop:lmstudio"})
        page = self.call(id)
        self.assertEqual((page.ready["hears"], page.ready["speaks"], page.ready["notice"]), ("provider", "browser", "LM Studio can't speak here, so this browser does that."))
        page.hang_up()
        page = self.call(id, ready=False, can={"hears": True, "speaks": False})
        self.assertIn("Chrome", self.why(page, "not_supported"))
        self.nothing_is_left(id)

    def test_who_may_come_in(self):
        upgrade = {"Upgrade": "websocket", "Sec_WebSocket_Key": "dGhlIHNhbXBsZSBub25jZQ=="}
        for status, head in ((421, {"Host": "evil.example"}), (403, {"Origin": None}), (403, {"Origin": "http://evil.example"}), (401, {"Cookie": None}), (401, {"Cookie": "hardwire_%d=x" % self.app.port})):
            self.assertEqual(self.page.ask("GET", "/ws/voice", **{**upgrade, "Origin": self.app.url, **head})[0], status)
        id = self.chat()
        self.app.store.set_key("openai", SECRET)
        for way, code in (("realtime:evil", "invalid_arguments"), ("realtime:browser", "invalid_arguments"), ("loop:ollama", "unreachable")):       # only what is offered
            self.why(self.call(id, ready=False, way=way), code)
        page = self.call()                          # nobody hears a user who hasn't been told who it is
        page.send("start", session=id, hands="free", can={"hears": True, "speaks": True})
        self.assertIn("way", self.why(page, "invalid_arguments"))
        self.why(self.call(id, ready=False, way="https://evil.example"), "invalid_arguments")
        self.why(self.call("nowhere", ready=False), "not_found")
        page = self.call()
        page.send("speech", on=True)
        self.why(page, "invalid_arguments")
        page = self.call(id)
        page.send("start", session=id, way="loop:browser", hands="free", can={"hears": True, "speaks": True})
        self.assertIn("once", self.why(page, "invalid_arguments"))
        Live.refuse = Refused("key_refused", "OpenAI refused the key %s." % SECRET)       # a provider that repeats the key
        page = self.call(id, ready=False, way="realtime:openai")
        self.assertEqual(self.why(page, "key_refused"), "OpenAI refused the key (hidden).")
        self.assertNotIn(SECRET, json.dumps([c.messages for c in self.callers]))
        self.nothing_is_left(id)

    def test_how_it_ends(self):
        id = self.chat()
        self.choose("realtime:openai")
        self.app.store.set_key("openai", "")
        self.why(self.call(id, ready=False), "no_key")
        self.choose("realtime:openai")
        Live.refuse = Refused("rate_limited", "OpenAI has had too many requests.")        # refused
        self.why(self.call(id, ready=False), "rate_limited")
        self.choose("realtime:openai", fallback="browser")
        page = self.call(id)
        self.assertEqual((page.ready["way"], page.ready["notice"]), ("loop:browser", "OpenAI has had too many requests. This browser hears and speaks instead."))
        page.hang_up()
        self.why(self.call(id, ready=False, can={"hears": False, "speaks": True}), "rate_limited")
        Live.refuse = None
        page = self.call(id)                        # it breaks before the provider has said anything, and after that
        Live.all[-1].tell_us("over", error=Refused("lost", "OpenAI is gone."))
        self.assertEqual(page.get("ready")["way"], "loop:browser")
        page.hang_up()
        page = self.call(id)
        Live.all[-1].tell_us("words", item="a", text="Hello there")
        Live.all[-1].tell_us("sound", item="a", pcm=SECOND)
        Live.all[-1].tell_us("over", error=Refused("lost", "OpenAI is gone."))
        self.why(page, "lost")
        self.nothing_is_left(id)

        first = self.call(id)                       # another window
        second = self.call(id)
        self.why(first, "elsewhere")
        self.model.say = lambda messages: "Hello."
        self.app.chat(id).prompt(text("Hello"))     # the new one goes on
        until(lambda: [d for d in Live.all[-1].did if d[0] == "tell"])
        second.hang_up()
        self.nothing_is_left(id)

        Live.gate = threading.Event()               # the page leaves while the provider is still being called
        self.addCleanup(Live.gate.set)
        before = len(Live.all)
        page = self.call(id, ready=False)
        until(lambda: len(Live.all) > before)
        page.hang_up()
        until(lambda: not self.app.calls)
        Live.gate.set()
        until(lambda: Live.all[-1].closed)
        self.nothing_is_left(id)

        with mock.patch.object(voice, "START", 0.1):
            self.why(self.call(), "invalid_arguments")
        with mock.patch.object(voice, "IDLE", 0.3):
            go_on = threading.Event()
            self.addCleanup(go_on.set)
            self.model.say = lambda messages: go_on.wait(20) and "Done."
            page = self.call(id)
            self.app.chat(id).prompt(text("Take your time"))
            page.get("state", state="working")
            self.assertFalse(page.left.wait(1))     # the agent is at work
            go_on.set()
            self.why(page, "idle")
        self.nothing_is_left(id)

        page, other = self.call(id), self.chat()
        self.page.do("DELETE", "/api/sessions/" + id)
        self.why(page, "not_found")
        page = self.call(other)
        self.app.close()
        self.why(page, "lost")
        self.nothing_is_left()
        self.end = self.page.sock.close             # the rest has ended already
        self.page.read.close()


class Words(unittest.TestCase):
    def test_every_word_for_stop(self):
        for words in ("Stop.", "Please stop!", "Stopp!", "Hör auf.", "¡Para!", "Arrête !", "Arre\u0302te", "Fermati", "Hou op", "Przestań!", "Pare.", "やめて。", "ストップ！", "그만!", "停！", "停下来。", "stop, stop"):
            self.assertTrue(voice.is_stop(words), words)
        for words in ("Stop the motor when it is hot", "Don't stop", "para qué sirve", "停止电机的代码在哪", ""):
            self.assertFalse(voice.is_stop(words), words)

    def test_the_part_that_was_heard(self):
        for said, share, heard in (("One two three four", 0.5, "One two"), ("One two", 1.2, "One two"), ("One", 0.5, ""), ("One two three", 0, ""), ("LEDが点滅しています。", 0.5, "LEDが点滅")):
            self.assertEqual(voice.heard_part(said, share).strip(), heard)


if __name__ == "__main__":
    unittest.main()
