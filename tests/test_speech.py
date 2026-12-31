"""How Hardwire hears and speaks, tried with fake_voices.py in the place of the providers.

    python3 tests/test_speech.py

Copyright (c) 2026 Keven Crick. SPDX-License-Identifier: MIT"""
from __future__ import annotations

import contextlib
import json
import os
import pathlib
import queue
import shutil
import socket
import ssl
import subprocess
import sys
import tempfile
import threading
import time
import traceback
import unittest
from unittest import mock

ROOT = pathlib.Path(__file__).resolve().parent.parent
sys.path[:0] = [str(ROOT), str(ROOT / "tests")]

from fake_voices import KEY, Fake, tone                     # noqa: E402
from hardwire import speech, websocket                      # noqa: E402
from hardwire.contract import Refused                       # noqa: E402
from hardwire.speech import Aloud, Live, Mouth, Place, Wish # noqa: E402

EVERYONE = ("openai", "xai", "qwen", "google", "local")
TOOL = {"name": "ask_agent", "description": "Give work to the agent.",
        "parameters": {"type": "object", "additionalProperties": False, "properties": {"task": {"type": "string", "minLength": 1}}, "required": ["task"]}}


class Ear:
    """Who listens to a live voice. next(kind) skips what doesn't matter and fails on what isn't expected."""

    def __init__(self):
        self.all, self.at, self.more = [], 0, threading.Condition()

    def __call__(self, kind, **what):
        with self.more:
            self.all.append((kind, what))
            self.more.notify_all()

    def next(self, *kinds, seconds=5):
        with self.more:
            found = lambda: next((i for i in range(self.at, len(self.all)) if self.all[i][0] in kinds or self.all[i][0] == "over"), None)
            if not self.more.wait_for(lambda: found() is not None, seconds) or self.all[found()][0] not in kinds:
                raise AssertionError("no %s, but %s" % (kinds, [(k, w if k != "sound" else "") for k, w in self.all[self.at:]]))
            self.at = found() + 1
            return self.all[self.at - 1][1]

    def of(self, kind, since=0):
        return [what for k, what in self.all[since:] if k == kind]


class Speech(unittest.TestCase):
    def setUp(self):
        self.fake = Fake()
        self.addCleanup(self.fake.server_close)
        self.addCleanup(self.fake.shutdown)
        check = speech.agents._valid_base_url
        for patch in (mock.patch.dict(speech.HOSTS, {who: "%s/%s/v1%s" % (self.fake.url, who, "beta" if who == "google" else "") for who in speech.HOSTS}),
                      mock.patch.object(speech.agents, "_valid_base_url", lambda url, is_api: check(url, False)),       # Qwen may be here too
                      mock.patch.dict(os.environ, {"no_proxy": "*"})):
            patch.start()
            self.addCleanup(patch.stop)

    def place(self, who, key=KEY):
        return Place(who, "" if who == "local" else key, self.fake.url + {"qwen": "/compatible-mode/v1"}.get(who, "/v1") if who in ("qwen", "local") else None)

    @contextlib.contextmanager
    def call(self, who, **wish):
        """A call, which has to end without a complaint of the provider and without a thread that goes on"""
        before, ear = threading.active_count(), Ear()
        live = Live(self.place(who), Wish("Be brief.", [TOOL], **wish), ear)
        try:
            yield live, ear, self.fake.lines[-1]
            self.assertEqual(self.fake.wrong, [])
        finally:
            live.close()
            live.close()
            self.wait(lambda: ear.of("over"))
            self.assertEqual([e["error"] and e["error"].error for e in ear.of("over")], [None])
            self.assertEqual(ear.all[-1][0], "over")
            self.wait(lambda: threading.active_count() <= before)
            self.fake.got.clear()
            self.fake.wrong.clear()
            self.fake.plan.clear()

    def wait(self, test, seconds=5):
        end = time.monotonic() + seconds
        while not test():
            self.assertLess(time.monotonic(), end, "it doesn't happen")
            time.sleep(0.002)

    def say(self, live, ms=500, then=300):
        for _ in range(ms // 50):
            live.listen(tone(50, live.hears_at))
        for _ in range(then // 50):
            live.listen(bytes(live.hears_at // 10))

    def quiet_since(self, ear, at, seconds=0.15):
        time.sleep(seconds)
        return [k for k, _ in ear.all[at:]]

    def refused(self, code, do, *args, **more):
        """-> the sentence. No error holds the key, or a part of it"""
        with self.assertRaises(Refused) as caught:
            do(*args, **more)
        self.assertEqual(caught.exception.error["code"], code, caught.exception)
        self.clean(caught.exception)
        return str(caught.exception)

    def clean(self, e):
        shown = "".join(traceback.format_exception(e)) + json.dumps(e.error)
        for i in range(8, len(KEY) - 3):
            self.assertNotIn(KEY[i:i + 4], shown)

    def test_a_call(self):
        """Hello, an answer, a tool, news from Hardwire, goodbye"""
        for who in EVERYONE:
            with self.subTest(who), self.call(who, language="de-DE", speed=1.2) as (live, ear, line):
                self.fake.plan.extend([[("say", "Hello there. All is well.", 400)], [("say", "One moment.", 200), ("call", "ask_agent", {"task": "light"}), ("call", "ask_agent", {"task": "sound"})],
                                       [("say", "It is on.", 200)], [("say", "The build is done.", 200)], [("say", "Yes.", 100)]])
                self.say(live)
                ear.next("ended")
                sound = ear.next("sound")
                item = sound["item"]
                ear.next("spoken")
                ear.next("idle")
                self.assertEqual(b"".join(s["pcm"] for s in ear.of("sound")), tone(100) * 4)
                self.assertEqual(ear.of("words")[-1], {"item": item, "text": "Hello there. All is well."})
                heard = ear.of("heard")
                self.assertEqual((heard[-1], heard[0]["final"], len([h for h in heard if h["final"]])), ({"text": "Switch on the light.", "final": True}, False, 1))
                self.assertTrue(all(heard[-1]["text"].startswith(h["text"]) for h in heard))

                live.quiet(False)                   # the page still plays
                self.say(live)
                calls = [ear.next("call"), ear.next("call")]
                if who == "google":                 # a call doesn't end what it says
                    ear.next("spoken")
                self.assertEqual([(c["name"], c["arguments"]) for c in calls], [("ask_agent", {"task": "light"}), ("ask_agent", {"task": "sound"})])
                live.tell("The build is done.")
                live.result(calls[0]["id"], {"answer": "on"})
                live.quiet(True)
                at = len(ear.all)
                self.assertEqual(self.quiet_since(ear, at), [])         # one call has no answer yet
                live.quiet(False)
                live.result(calls[1]["id"], "loud")
                self.assertEqual(self.quiet_since(ear, at), [])         # and now it could overlap
                live.quiet(True)
                ear.next("spoken")
                if who == "google":                 # it takes answers and texts one after the other
                    ear.next("spoken")
                else:
                    self.fake.plan.popleft()
                ear.next("idle")
                self.assertIn("The build is done.", json.dumps(self.fake.got if who != "google" else line.talk["items"]))
                if who == "qwen":                   # its instructions keep the news, but not the order to tell them
                    self.wait(lambda: "The build is done." in line.session["instructions"] and "now" not in line.session["instructions"])
                    self.assertTrue(line.session["instructions"].startswith("Be brief."))
                live.tell("Nothing else.")
                ear.next("spoken")
                if who != "google":                 # what can't be read is answered here
                    self.fake.plan.extend([[("call", "ask_agent", '{"task": ')], [("say", "Once more.", 100)]])
                    live.tell("Try it.")
                    ear.next("spoken")
                    self.assertEqual(len(ear.of("call")), 2)
                self.assertEqual(self.fake.plan, speech.collections.deque())

    def test_talking_over_it(self):
        for who in EVERYONE:
            self.fake.pace = 0.01
            with self.subTest(who), self.call(who) as (live, ear, line):
                self.fake.plan.extend([[("say", "A long story", 20000)], [("say", "Another one", 20000)], [("say", "Yes?", 100)], [("say", "Sorry.", 100)]])
                self.say(live)
                ear.next("sound")
                item = ear.next("sound")["item"]    # two pieces of 100 ms are there, so 150 of them can have been heard
                self.say(live, then=0)
                ear.next("begun")
                live.cut(item, 150)
                at = len(ear.all)
                self.say(live, ms=0)
                ear.next("ended")
                second = ear.next("sound")["item"]
                self.assertNotEqual(item, second)
                self.assertEqual((len(ear.of("begun")), len(ear.of("ended"))), (2, 2))
                self.assertFalse([w for _, w in ear.all[at:] if w.get("item") == item])
                live.cut(second, 40)                # this time with the button, and nobody speaks
                at = len(ear.all)
                if who != "google":                 # that one goes on until there is something new, and nobody hears it
                    ear.next("idle")
                self.assertFalse(set(self.quiet_since(ear, at)) - {"idle", "heard"})
                self.assertEqual(bool(line.answer), who == "google")
                if who == "google":
                    self.assertIn("first 0.0 seconds", line.talk["items"][-1])
                    self.assertEqual(len(line.talk["items"]), 3)
                elif who == "qwen":
                    self.assertEqual(self.fake.kinds().count("response.cancel"), 2)
                else:
                    cuts = [m["audio_end_ms"] for m in self.fake.got if m["type"] == "conversation.item.truncate"]
                    self.assertEqual(cuts, [150, 40])
                live.tell("Go on.")
                ear.next("spoken")
                live.quiet(False)                   # the page still plays it, although the provider has made all of it long ago
                self.say(live)
                ear.next("begun")
                ear.next("ended")
                ear.next("spoken")

    def test_holding_a_key(self):
        for who in EVERYONE:
            self.fake.pace = 0.01
            with self.subTest(who), self.call(who, hands="hold") as (live, ear, line):
                self.fake.plan.extend([[("say", "A long story", 20000)], [("say", "Second", 100)], [("say", "Third", 100)]])
                turns = lambda: len([m for m in self.fake.got if m.get("type") == "input_audio_buffer.commit" or "activityEnd" in m.get("realtimeInput", {})])
                self.say(live)                      # nobody holds it
                live.speech(True)
                self.say(live, ms=300, then=0)
                live.speech(False)
                ear.next("idle")
                self.assertEqual((turns(), ear.of("ended")), (0, []))
                live.speech(True)
                self.say(live, then=1500)           # a pause
                self.say(live)
                live.speech(False)
                ear.next("ended")
                item = ear.next("sound")["item"]
                self.assertEqual(turns(), 1)
                live.speech(True)
                at = len(ear.all)
                self.say(live)
                live.speech(False)
                ear.next("ended")
                ear.next("spoken")
                self.assertLessEqual(len([w for k, w in ear.all[at:] if k == "sound" and w["item"] == item]), 1)      # one could be on its way
                ear.next("idle")
                self.assertEqual((turns(), ear.of("begun")), (2, []))
                live.hands("free")
                self.say(live)
                ear.next("ended")
                ear.next("spoken")
                self.assertEqual(turns(), 2)
                if who == "google":                 # on another connection, but in the same conversation
                    self.assertIsNot(self.fake.lines[-1], line)
                    self.assertEqual(self.fake.lines[-1].talk["items"], ["Switch on the light."] * 3)
                ear.next("idle")

    def test_gemini_and_its_tools(self):
        """It calls a tool in the middle of a sentence, which stays one sentence. Once the tool has answered, it may have nothing more to say, and what is new doesn't wait long for that"""
        with mock.patch.object(speech, "MUTE", 0.2), self.call("google") as (live, ear, line):
            self.fake.plan.extend([[("say", "I let the agent", 100), ("call", "ask_agent", {"task": "light"}), ("say", " know.", 100)], None, [("say", "It is on.", 100)]])
            self.say(live)
            live.result(ear.next("call")["id"], "begun")
            item = ear.next("spoken")["item"]
            self.assertEqual(ear.of("words")[-1], {"item": item, "text": "I let the agent know."})
            self.wait(lambda: any("toolResponse" in m for m in self.fake.got))
            live.tell("The light is on.")
            ear.next("spoken")
            self.assertEqual(ear.of("words")[-1]["text"], "It is on.")

    def test_gemini_changes_the_connection(self):
        with self.call("google") as (live, ear, line):
            self.fake.plan.extend([[("call", "ask_agent", {"task": "x"})], [("say", "It is done.", 100)]])
            self.say(live)
            id = ear.next("call")["id"]
            self.wait(lambda: line.server.talks)
            line.send(goAway={"timeLeft": "50s"})
            self.wait(lambda: self.fake.lines and self.fake.lines[-1] is not line and self.fake.lines[-1].is_ready)
            live.result(id, "ready")                # the new connection doesn't know this call
            ear.next("spoken")
            self.assertIn('ask_agent: "ready"', self.fake.lines[-1].talk["items"][-1])
            self.fake.plan.append([("call", "ask_agent", {"task": "y"})])
            self.say(live)
            id = ear.next("call")["id"]
            self.fake.lines[-1].send(toolCallCancellation={"ids": [id]})
            self.assertEqual(ear.next("withdrawn"), {"id": id})
            with mock.patch.object(speech, "ALIVE", 0.1):
                self.wait(lambda: self.fake.lines[-1].sound > 0)        # without a sign of life it would end the call after two minutes

    def test_how_they_say_no(self):
        wrong = KEY[:8] + "9999" + KEY[12:]
        for who in EVERYONE:
            place, wish, sound = self.place(who, wrong), Wish("", []), tone(500, 16000)
            place.key = wrong
            if who == "local":
                place.key = wrong
                self.assertEqual(speech.look(place), {"realtime": None, "loop": None})
            ways = [lambda: list(Mouth(place, model="fake-tts").say("Hi.")), lambda: speech.transcribe(place, sound, 16000, model="fake-whisper"), lambda: Live(place, wish, Ear())]
            for do in ways[:2 if who == "local" else 3]:
                with self.subTest(who):
                    self.assertIn("refused the API key. Check it in Settings.", self.refused("key_refused", do))
            place.key = KEY
            for (status, body), code in {(429, "slow down"): "rate_limited", (403, "not for you"): "no_access", (503, "busy"): "unreachable", (302, ""): "unreachable",
                                         (400, '{"error": {"message": "Bad voice. Key %s, %s***"}}' % (KEY[-7:], KEY[:12])): "not_supported"}.items():
                self.fake.refuse = status, body
                for do in ways[:2 if who == "local" else 3]:
                    with self.subTest(who, status=status):
                        self.refused(code, do)
            self.fake.refuse = None
        for code, reason, error in ((1007, "Requests rate limit exceeded, please try again later.", "rate_limited"), (1007, "Invalid language", "not_supported"), (1008, "", "no_access"),
                                    (1011, "RESOURCE_EXHAUSTED", "rate_limited"), (1011, "Internal error", "unreachable"), (3000, "", "key_refused")):
            self.fake.refuse = code, reason
            for who in ("openai", "google"):
                with self.subTest(who, close=code):
                    self.refused(error, Live, self.place(who), Wish("", []), Ear())
        self.fake.refuse = None
        self.assertIn("Invalid voice", self.refused("not_supported", Live, self.place("openai"), Wish("", [], voice="nobody"), Ear()))
        self.refused("no_key", Live, Place("openai"), Wish("", []), Ear())
        self.refused("key_refused", Live, Place("openai", KEY + "\nX: \u2026"), Wish("", []), Ear())
        self.refused("unreachable", Live, Place("local"), Wish("", []), Ear())
        with mock.patch.dict(speech.HOSTS, openai="https://nowhere.invalid/v1", xai="http://127.0.0.1:1/v1"):
            for do in (lambda p: Live(p, Wish("", []), Ear()), lambda p: speech.transcribe(p, sound, 16000)):
                self.assertIn("find", self.refused("unreachable", do, self.place("openai")))
                self.refused("unreachable", do, self.place("xai"))
        self.assertNotIn("an address from an answer was fetched", self.fake.wrong)

    def test_addresses(self):
        mock.patch.stopall()
        for url in ("http://dashscope.aliyuncs.com/v1", "https://127.0.0.1/v1", "https://a.internal/v1", "https://a.com:8443/v1", "https://user@a.com/v1", "https://a.com/v1?x=1"):
            with self.subTest(url), mock.patch.object(socket, "getaddrinfo", side_effect=AssertionError("it has connected")):
                for do in (lambda p: Live(p, Wish("", []), Ear()), lambda p: speech.transcribe(p, tone(500), 24000), lambda p: list(Mouth(p).say("Hi."))):
                    self.refused("invalid_arguments", do, Place("qwen", KEY, url))
        line = websocket.Client()
        self.addCleanup(line.release)
        for url in ("wss://a.com/v1", "ftp://a.com/v1", "//a.com/v1"):
            with self.subTest(url), mock.patch.object(socket, "getaddrinfo", side_effect=AssertionError("it has connected")), self.assertRaises(OSError):
                line.connect(url, {}, time.monotonic() + 1)

    def test_the_line_breaks(self):
        def ends(who, code, do, **patch):
            ear = Ear()
            with self.subTest(who, code=code), mock.patch.multiple(websocket, **{"QUIET": 15, **patch}):
                Live(self.place(who), Wish("", []), ear)
                do(self.fake.lines[-1])
                self.wait(lambda: ear.of("over"))
                time.sleep(0.02)
                self.assertEqual([k for k, _ in ear.all], ["over"])
                self.assertEqual(ear.all[0][1]["error"].error["code"], code)
                self.clean(ear.all[0][1]["error"])
        for who in ("openai", "google"):
            ends(who, "lost", lambda line: line.cut())
            ends(who, "lost", lambda line: line.close(1011, "Internal error"))
            ends(who, "rate_limited", lambda line: line.close(1011, "You exceeded your current quota"))
            ends(who, "key_refused", lambda line: line.close(1008, "API key expired: " + KEY[-8:]))
            ends(who, "lost", lambda line: setattr(line, "is_mute", True), QUIET=0.1, DEAD=0.3)
        ends("openai", "too_long", lambda line: line.error("session_expired", "Your session hit the maximum duration of 60 minutes.", False))
        ends("openai", "rate_limited", lambda line: line.fail(None, "insufficient_quota"))
        with mock.patch.multiple(websocket, QUIET=0.05, DEAD=0.3), self.call("xai") as (live, ear, line):
            line.error("whatever", "This is harmless.", False)
            self.assertEqual(self.quiet_since(ear, 0, 0.6), [])         # it answers the pings, so it is there

    def test_hearing(self):
        for who in EVERYONE:
            with self.subTest(who):
                hear = lambda pcm, language="": speech.transcribe(self.place(who), pcm, 16000, language, "fake-whisper" if who == "local" else None)
                self.assertEqual(hear(tone(500, 16000), "de-DE"), "Switch on the light.")
                self.assertEqual(hear(bytes(16000)), "")
                self.assertEqual(hear(tone(50, 16000)), "")
                self.assertEqual(len(self.fake.got), 2)
                if who != "google":
                    self.assertIn("de", self.fake.got[0].values())
                self.fake.got.clear()
        self.assertEqual(self.fake.wrong, [])

    def test_speaking(self):
        for who in EVERYONE:
            self.fake.pace, before = 0.01, threading.active_count()
            self.fake.plan.extend([[("say", "One", 400)], [("say", "Two", 400)], [("say", "Long", 20000)], [("say", "Three", 400)]] if who == "openai" else [])
            with self.subTest(who):
                mouth = Mouth(self.place(who), speed=1.1, model="fake-tts" if who == "local" else None)
                want = tone(400, 22050 if who == "local" else 24000)
                want = tone(100) * 4 if who == "openai" else want
                for text in ("The first sentence.", "The second one."):
                    pieces = list(mouth.say(text))
                    self.assertTrue(all(p and len(p) % 2 == 0 for p in pieces))
                    self.assertEqual(b"".join(pieces), want)
                self.assertEqual(mouth.speaks_at, 22050 if who == "local" else 24000)
                stream = mouth.say("A long one.")
                next(stream)
                threading.Timer(0.02, mouth.hush).start()
                self.assertLess(len(b"".join(stream)), 400000)
                self.assertEqual(b"".join(mouth.say("And on it goes.")), want)
                self.assertEqual(self.fake.spoken, ["The first sentence.", "The second one.", "A long one.", "And on it goes."])
                if who == "openai":
                    self.fake.lines[-1].cut()       # an hour is over
                    self.wait(lambda: not self.fake.lines)
                    self.fake.plan.append([("say", "Four", 400)])
                    self.assertEqual(b"".join(mouth.say("Again.")), want)
                if who == "qwen":
                    list(mouth.say("word " * 200))
                    self.assertEqual("".join(self.fake.spoken[4:]).count("word"), 200)
                mouth.close()
                self.assertEqual(list(mouth.say("Too late.")), [])
                self.wait(lambda: threading.active_count() <= before)
            self.fake.spoken.clear()
        self.assertEqual(self.fake.wrong, [])

    def test_what_a_local_server_can_do(self):
        can = speech.look(self.place("local"))
        self.assertEqual(can, {"realtime": {"model": "fake-realtime", "voices": ["tone", "deep"], "speed": None, "rate": 24000},
                               "loop": {"hears": "fake-whisper", "speaks": "fake-tts", "voices": ["tone", "deep"], "speed": [0.25, 4]}})
        self.fake.lacks = "/v1/audio/speech", "/v1/realtime"
        self.assertEqual(speech.look(self.place("local")), {"realtime": None, "loop": {"hears": "fake-whisper", "speaks": None, "voices": [], "speed": None}})
        nothing, began = {"realtime": None, "loop": None}, time.monotonic()
        with socket.create_server(("127.0.0.1", 0)) as deaf:            # it takes the connection and says nothing
            self.assertEqual(speech.look(Place("local", "", "http://127.0.0.1:%d/v1" % deaf.getsockname()[1]), 0.3), nothing)
        self.assertLess(time.monotonic() - began, 1)
        self.assertEqual([speech.look(Place(who, "", url)) for who, url in (("local", None), ("ollama", "http://127.0.0.1:1/v1"))], [nothing] * 2)

    def test_through_a_proxy(self):
        place = Place("local", "", "http://voice.test/v1")
        with mock.patch.dict(os.environ, {"no_proxy": "", "http_proxy": self.fake.url}):
            self.assertEqual(speech.transcribe(place, tone(500), 24000, model="fake-whisper"), "Switch on the light.")
            Live(place, Wish("", []), Ear()).close()
        self.assertLessEqual(3, self.fake.kinds().count("CONNECT voice.test:80"))

    @unittest.skipUnless(shutil.which("openssl"), "needs openssl for a certificate")
    def test_tls(self):
        """Sound goes out while more comes in, and a certificate that nobody has signed isn't taken"""
        with tempfile.TemporaryDirectory() as folder:
            pem = os.path.join(folder, "pem")
            subprocess.run(["openssl", "req", "-x509", "-newkey", "ec", "-pkeyopt", "ec_paramgen_curve:prime256v1", "-nodes", "-days", "2", "-subj", "/CN=localhost", "-addext", "subjectAltName=DNS:localhost",
                            "-keyout", pem + "k", "-out", pem], check=True, capture_output=True)
            context = ssl.SSLContext(ssl.PROTOCOL_TLS_SERVER)
            context.load_cert_chain(pem, pem + "k")
            with socket.create_server(("127.0.0.1", 0)) as door, mock.patch.dict(speech.HOSTS, openai="https://localhost:%d/openai/v1" % door.getsockname()[1]):
                threading.Thread(target=self.relay, args=(door, context), daemon=True).start()
                for do in (lambda: Live(self.place("openai"), Wish("", []), Ear()), lambda: speech.transcribe(self.place("openai"), tone(500), 24000)):
                    self.assertIn("certificate", self.refused("unreachable", do))
                with mock.patch.dict(os.environ, {"SSL_CERT_FILE": pem}):
                    self.assertEqual(speech.transcribe(self.place("openai"), tone(500), 24000), "Switch on the light.")
                    Live(Place("local", KEY, "HTTPS://localhost:%d/v1" % door.getsockname()[1]), Wish("", []), Ear()).close()      # nothing here answers without TLS
                    with self.call("openai", hands="hold") as (live, ear, line):
                        self.fake.plan.append([("say", "Long", 60000)])
                        live.speech(True)
                        self.say(live)
                        live.speech(False)
                        ear.next("sound")
                        live.speech(True)           # its answer is stopped, but what was made of it is still coming
                        for _ in range(300):
                            live.listen(tone(100))
                        self.wait(lambda: line.buffer >= 30, 20)

    def relay(self, door, context):
        """TLS outside, plain to the fake inside. One thread for each connection, as it has to be"""
        def carry(outer):
            with contextlib.suppress(OSError), context.wrap_socket(outer, server_side=True) as a, socket.create_connection(self.fake.server_address) as b:
                a.settimeout(0.001)
                b.settimeout(0.001)
                while True:
                    for one, other in ((a, b), (b, a)):
                        with contextlib.suppress(TimeoutError):
                            data = one.recv(65536)
                            if not data:
                                return
                            other.settimeout(10)
                            other.sendall(data)
                            other.settimeout(0.001)
        with contextlib.suppress(OSError):
            while True:
                threading.Thread(target=carry, args=(door.accept()[0],), daemon=True).start()

    def test_what_is_read_aloud(self):
        table = {
            "Hello there. How are you?": ["Hello there.", "How are you?"],
            "It runs at 3.3 V, e.g. on an ESP32. Done": ["It runs at 3.3 V, e.g. on an ESP32.", "Done."],
            "First:\n```cpp\nint a = 1. ;\nfoo();\n```\nThen flash it.": ["First.", "Then flash it."],
            "~~~\n```\nx. Y\n~~~\nEnd.": ["End."],
            "Read [the guide](https://x.y/a.b) now. [It](u) helps.": ["Read the guide now.", "It helps."],
            "![a picture](/x.png)\nSee https://docs.a.b/c?d=1. It helps.": ["See.", "It helps."],
            "Connect:\n\n- **VCC** to 3V3\n- GND to GND.\n  - `SDA` to `GPIO21`\n1. Press the button\n2) Wait":
                ["Connect.", "VCC to 3V3.", "GND to GND.", "SDA to GPIO21.", "Press the button.", "Wait."],
            "| a | b |\n|---|---|\n| 1. X | 2 |\n\nAfter.": ["After."],
            "Pin | Use\n--- | ---\n4 | LED\n\nAfter.": ["After."],
            "## The *plan*\nI changed `src/drivers/imu.cpp` and /home/me/x/main.py. I/O and 3/4 stay.": ["The plan.", "I changed imu.cpp and main.py.", "I/O and 3/4 stay."],
            '{"a": [1, 2],\n "b": "c. D"}\nOkay.': ["Okay."],
            "[1, 2, 3]\nThose were numbers.": ["Those were numbers."],
            'The answer {"a": 1} is short. Yes': ["The answer is short.", "Yes."],
            "One line\ngoes on here. Next": ["One line goes on here.", "Next."],
            "Use snake_case and 2 * 3. **Really!** Yes.": ["Use snake_case and 2 * 3.", "Really!", "Yes."],
            "Call `setup()` first, `for (int i = 0;;) {}` later. Good.": ["Call setup first, later.", "Good."],
            "\u4f60\u597d\u3002\u4e16\u754c\uff01": ["\u4f60\u597d\u3002", "\u4e16\u754c\uff01"],
            "> Note this.\n> And that.\n---\nEnd": ["Note this.", "And that.", "End."],
            "A ` lonely tick. And [a bracket. So": ["A lonely tick.", "And [a bracket.", "So."],
            "C:\\Users\\me\\sketch.ino is open. See www.a.b/c for it.": ["sketch.ino is open.", "See for it."],
            "Done! \U0001f389\n\n\u2705 It works": ["Done!", "It works."],
        }
        for text, want in table.items():
            for size in (1, 2, 3, 7, 1000):         # wherever it is cut, the same is said
                with self.subTest(text, size=size):
                    aloud = Aloud()
                    self.assertEqual([s for i in range(0, len(text), size) for s in aloud.feed(text[i:i + size])] + aloud.end(), want)
        aloud = Aloud(20)
        self.assertEqual(aloud.feed("One two three. F"), ["One two three."])                # as soon as it is certain
        self.assertEqual(aloud.feed("our five six. Seven. ") + aloud.end(), [])             # that would be too long
        self.assertEqual(aloud.feed("Again. ") + aloud.end(), ["Again."])


if __name__ == "__main__":
    unittest.main(verbosity=2)
