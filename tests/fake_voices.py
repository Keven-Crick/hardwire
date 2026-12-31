"""Stands in for the providers that hear and speak: OpenAI, xAI, Qwen, Gemini and a local server. It complains about everything that the real ones wouldn't take.

    python3 tests/fake_voices.py PORT       a local server at http://127.0.0.1:PORT/v1, to try voice calls in a browser without any provider

It understands nothing. It only notices when somebody speaks, and says what the test has planned, as a tone.

Copyright (c) 2026 Keven Crick. SPDX-License-Identifier: MIT"""
from __future__ import annotations

import array
import base64
import collections
import http.server
import io
import json
import math
import pathlib
import socket
import struct
import sys
import threading
import time
import urllib.parse
import wave

sys.path.insert(0, str(pathlib.Path(__file__).resolve().parent.parent))

from hardwire import websocket          # noqa: E402

KEY = "sk-test-0123456789abcdefWXYZ"
MODELS = {"openai": "gpt-realtime-2.1", "xai": "grok-voice-latest", "qwen": "qwen3.5-omni-flash-realtime", "local": "fake-realtime"}
GEMINI = "/ws/google.ai.generativelanguage.v1beta.GenerativeService.BidiGenerateContent"
# What each takes in session.update, down to the last field
PCM = {"format": {"type", "rate"}}
SESSIONS = {
    "openai": {"type": 0, "instructions": 0, "tools": 0, "output_modalities": 0, "audio": {
        "input": {**PCM, "transcription": {"model", "languages"}, "turn_detection": {"type", "silence_duration_ms"}}, "output": {**PCM, "voice": 0, "speed": 0}}},
    "xai": {"instructions": 0, "tools": 0, "voice": 0, "turn_detection": {"type"}, "audio": {"input": {**PCM, "transcription": {"model", "language_hint"}}, "output": {**PCM, "speed": 0}}},
    "qwen": {"modalities": 0, "instructions": 0, "tools": 0, "voice": 0, "turn_detection": {"type", "threshold", "silence_duration_ms"}, "input_audio_transcription": {"model"},
             "audio": {"input": {"format": {"type", "sample_rate"}}, "output": {"format": {"type", "sample_rate"}}}},
}
SESSIONS["local"] = SESSIONS["openai"]
SETUP = {"model": 0, "generationConfig": {"responseModalities": 0, "speechConfig": {"voiceConfig": {"prebuiltVoiceConfig": {"voiceName"}}, "languageCode": 0}}, "systemInstruction": {"parts"},
         "tools": 0, "realtimeInputConfig": {"automaticActivityDetection": {"disabled"}}, "inputAudioTranscription": {}, "outputAudioTranscription": {},
         "contextWindowCompression": {"slidingWindow": {}}, "sessionResumption": {"handle"}}


def tone(ms, rate=24000, pitch=440):
    return array.array("h", (int(9000 * math.sin(2 * math.pi * pitch * i / rate) * min(1, i / 200)) for i in range(rate * ms // 1000))).tobytes()


def is_loud(pcm):
    return max(map(abs, array.array("h", pcm)), default=0) > 1000


def unknown(value, known, path=""):
    """The first field of value that isn't in known"""
    for name, inner in value.items() if isinstance(value, dict) else ():
        if name not in known:
            return path + name
        if isinstance(known, dict) and known[name] != 0 and (found := unknown(inner, known[name], path + name + ".")):
            return found
    return None


class Fake(http.server.ThreadingHTTPServer):
    daemon_threads = True

    def __init__(self, port=0):
        super().__init__(("127.0.0.1", port), Answers)
        self.url = "http://127.0.0.1:%d" % self.server_address[1]
        self.plan = collections.deque()             # the next answers, each a list of ("say", words, ms) and ("call", tool, arguments)
        self.said = "Switch on the light."          # what everybody has said, as text
        self.pace = 0.0                             # seconds that it takes to make 100 ms of sound
        self.refuse = None                          # (status, body) for every request, or a close code and its reason after the first message
        self.lacks = ()                             # paths that aren't there
        self.wrong, self.got, self.lines, self.spoken = [], [], [], []       # complaints; every message but sound; open calls; texts to read aloud
        self.talks = {}                             # Gemini: handle -> what was said
        threading.Thread(target=self.serve_forever, daemon=True).start()

    def handle_error(self, request, client_address):
        if not isinstance(sys.exc_info()[1], OSError):
            super().handle_error(request, client_address)
            self.wrong.append("the fake has failed: %r" % sys.exc_info()[1])

    def kinds(self):
        """What has come, in short"""
        return [m.get("type") or next(iter(m)) for m in self.got]


class Line:
    """One call. What is the same for all of them: the user speaks, and an answer is made in a thread of its own, until it is stopped."""

    def __init__(self, server, who, sock, read, tools=()):
        self.server, self.who, self.sock, self.read, self.turn = server, who, sock, read, threading.RLock()
        self.is_ready, self.is_mute, self.speaks, self.silence, self.sound = False, False, False, 0, 0       # sound: bytes since the user began
        self.answer, self.maker, self.count, self.open, self.made, self.tools, self.turns = None, None, 0, {}, {}, tools, 0
        server.lines.append(self)

    def put(self, kind, data):
        with self.turn:
            if not self.is_mute:
                self.sock.sendall(websocket.frame(kind, data))

    def close(self, code, reason=""):
        self.put(websocket.CLOSE, code.to_bytes(2, "big") + reason.encode())

    def cut(self):
        self.sock.shutdown(socket.SHUT_RDWR)

    def complain(self, text):
        self.server.wrong.append("%s: %s" % (self.who, text))

    def run(self):
        try:
            for message in websocket.messages(self.read, self.put, websocket.LONGEST):
                if self.server.refuse:
                    return self.close(*self.server.refuse)
                with self.turn:
                    self.take(json.loads(message))
        except OSError:
            pass
        finally:
            self.stop()
            self.server.lines.remove(self)

    def id(self, kind):
        self.count += 1
        return "%s_%d" % (kind, self.count)

    def hears(self, pcm, rate, finds_out):
        """finds_out: it has to notice by itself when somebody speaks"""
        if not pcm or len(pcm) % 2:
            self.complain("half a sample of sound")
        self.sound += len(pcm)
        if not finds_out:
            return
        if is_loud(pcm):
            self.silence = 0
            if not self.speaks:
                self.speaks = True
                self.begins()
        elif self.speaks:
            self.silence += len(pcm) / rate / 2
            if self.silence >= 0.2:
                self.speaks = False
                self.ends()

    def respond(self):
        if self.answer and not self.answer.is_set():
            return self.complain("an answer is wanted while another one is being made")
        if self.open:
            return self.complain("an answer is wanted while %s waits for its own" % list(self.open))
        self.turns += 1
        plan = self.server.plan.popleft() if self.server.plan else self.usual()
        if plan is None:                            # it has nothing to say, and doesn't say that either
            return
        self.answer, before = threading.Event(), self.maker
        self.maker = threading.Thread(target=self.make, args=(plan, self.answer, before), daemon=True)
        self.maker.start()

    def usual(self):
        """Without a plan: every other time it uses the first tool that it has"""
        if self.turns % 2 == 0 and self.tools:
            wants = self.tools[0]["parameters"]
            return [("say", "I will look into it.", 900), ("call", self.tools[0]["name"], {name: self.server.said for name in wants.get("required") or []})]
        return [("say", "This is answer number %d. It is only a tone, but you can talk over it." % self.turns, 4000)]

    def make(self, plan, stop, before):
        if before:                                  # it was stopped, and is just ending
            before.join()
        try:
            self.first()
            for what, *more in plan:
                getattr(self, what)(stop, *more)
                if stop.is_set():
                    break
            with self.turn:
                self.answer = None if self.answer is stop else self.answer
                self.last(stop.is_set())
        except OSError:
            pass

    def pieces(self, stop, words, ms):
        """100 ms each, with the words that belong to it"""
        words, n = words.split(" "), max(1, ms // 100)
        for i in range(n):
            if stop.is_set():
                return
            yield " ".join(words[len(words) * i // n:len(words) * (i + 1) // n]), tone(100)
            time.sleep(self.server.pace)

    def stop(self):
        if self.answer:
            self.answer.set()


class Realtime(Line):
    """OpenAI's way, with what is different at xAI, Qwen and a local server"""

    def run(self):
        self.session, self.buffer, self.coming = {}, 0, None      # coming: the id of what the user is saying
        self.send("session.created", session={"type": "realtime", "id": "sess_1"})
        super().run()

    def send(self, kind, **more):
        if self.who in ("qwen", "local"):
            kind = kind.replace("output_audio", "audio")
        self.put(websocket.TEXT, json.dumps({"type": kind, "event_id": "event_1", **more}).encode())

    def error(self, code, message, is_ours=True):
        if is_ours:
            self.complain(message)
        self.send("error", error={"type": "invalid_request_error", "code": code, "message": message})

    def vad(self):
        return self.session.get("turn_detection") if self.who in ("xai", "qwen") else self.session.get("audio", {}).get("input", {}).get("turn_detection")

    def take(self, e):
        kind = e.get("type")
        if kind != "input_audio_buffer.append":
            self.server.got.append(e)
        if not self.is_ready and kind != "session.update":
            return self.error("invalid", "%s before session.update" % kind)
        f = getattr(self, "on_" + kind.replace(".", "_"), None)
        if f is None or self.who == "qwen" and kind == "conversation.item.truncate":
            return self.error("invalid_value", "There is no event %s" % kind)
        f(e)

    def on_session_update(self, e):
        new = e["session"]
        if field := unknown(new, SESSIONS[self.who]):
            return self.error("unknown_parameter", "Unknown parameter: 'session.%s'." % field)
        if self.who in ("openai", "local") and new.get("type") != "realtime":
            return self.error("missing", "Missing required parameter: 'session.type'.")
        if self.made and (new.get("voice") or new.get("audio", {}).get("output")):
            return self.error("cannot_update_voice", "The voice can't be changed any more")
        for t in new.get("tools", []):
            if set(t["function"] if self.who == "qwen" else t) - {"type"} != {"name", "description", "parameters"} or t["type"] != "function":
                return self.error("invalid_tool", "That is no tool: %s" % t)
        voice = new.get("voice") or new.get("audio", {}).get("output", {}).get("voice")
        writer = new.get("audio", {}).get("input", {}).get("transcription")
        if writer and writer["model"] != {"openai": "gpt-transcribe", "xai": "grok-transcribe", "local": "fake-whisper"}[self.who]:
            return self.error("invalid_value", "Invalid transcription model: %s" % writer)
        if voice == "nobody" or self.who == "xai" and voice and voice != voice.lower():
            return self.error("invalid_value", "Invalid voice: '%s'. The key was %s" % (voice, KEY[-6:]), voice != "nobody")

        def merge(into, more):
            for k, v in more.items():
                into[k] = merge(dict(into.get(k) or {}), v) if isinstance(v, dict) else v
            return into
        merge(self.session, new)
        self.tools = [t.get("function", t) for t in self.session.get("tools", [])]
        self.is_ready = True
        self.send("session.updated", session=self.session)

    def on_input_audio_buffer_append(self, e):
        pcm, rate = base64.b64decode(e["audio"], validate=True), 16000 if self.who == "qwen" else 24000
        self.buffer += len(pcm) / rate / 2
        vad = self.vad()
        self.hears(pcm, rate, bool(vad and vad["type"]))

    def on_input_audio_buffer_clear(self, _):
        self.buffer = 0

    def on_input_audio_buffer_commit(self, _):
        if self.vad() and self.vad()["type"]:
            return self.error("invalid", "commit, although the server finds out by itself")
        if self.buffer < 0.1:
            return self.error("input_audio_buffer_commit_empty", "Expected at least 100ms of audio")
        self.commit()

    def on_conversation_item_create(self, e):
        item = e["item"]
        if item["type"] == "function_call_output":
            if self.open.pop(item["call_id"], None) is None or not isinstance(item["output"], str):
                self.error("invalid", "Nobody has asked for this: %s" % item)
        elif self.who == "qwen" or item["type"] != "message" or item["role"] != "user" or item["content"][0]["type"] != "input_text":
            self.error("invalid", "Not an item: %s" % item)

    def on_conversation_item_truncate(self, e):
        if e["content_index"] != 0 or not 0 <= e["audio_end_ms"] <= self.made.get(e["item_id"], -1):
            self.error("invalid", "There is less of it: %s" % e)

    def on_response_create(self, e):
        wish = e.get("response")
        if wish:                                    # reading aloud, only with OpenAI
            if self.who != "openai" or wish.get("conversation") != "none" or unknown(wish, {"conversation", "output_modalities", "instructions", "input"}):
                return self.error("invalid", "Not for %s: %s" % (self.who, wish))
            self.server.spoken.append(wish["input"][0]["content"][0]["text"])
        self.respond()

    def on_response_cancel(self, _):
        if not self.answer:
            return self.error("response_cancel_not_active", "Cancellation failed: no active response found", False)
        self.stop()

    def begins(self):
        self.send("input_audio_buffer.speech_started", audio_start_ms=0, item_id="item_user")
        if self.who in ("openai", "xai"):           # whether the others do it isn't certain, so here they don't
            self.stop()

    def ends(self):
        if self.who == "xai":                       # as the real one does it: each partial text comes once more as completed, long before the user has finished
            self.coming, half = self.id("item"), self.server.said[:len(self.server.said) // 2]
            for kind in ("updated", "completed"):
                self.send("conversation.item.input_audio_transcription." + kind, item_id=self.coming, transcript=half)
        self.send("input_audio_buffer.speech_stopped", audio_end_ms=0, item_id="item_user")
        self.commit()
        self.respond()

    def commit(self):
        item, said, self.buffer, self.coming = self.coming or self.id("item"), self.server.said, 0, None
        self.send("input_audio_buffer.committed", item_id=item)
        name = "conversation.item.input_audio_transcription."
        for at in (len(said) // 2, len(said)):
            if self.who == "qwen":
                self.send(name + "delta", item_id=item, text=said[:at // 2], stash=said[at // 2:at])
            elif self.who == "xai":
                self.send(name + "updated", item_id=item, transcript=said[:at])
            else:
                self.send(name + "delta", item_id=item, delta=said[:at] if at < len(said) else said[len(said) // 2:])
        self.send(name + "completed", item_id=item, transcript=said)

    def first(self):
        self.send("response.created", response={"id": self.id("resp"), "status": "in_progress"})

    def say(self, stop, words, ms):
        item = self.id("item")
        for i, (piece, pcm) in enumerate(self.pieces(stop, words, ms)):
            self.made[item] = (i + 1) * 100
            if piece:
                self.send("response.output_audio_transcript.delta", item_id=item, content_index=0, delta=(" " if i else "") + piece)
            self.send("response.output_audio.delta", item_id=item, content_index=0, delta=base64.b64encode(pcm).decode())
        self.send("response.output_audio.done", item_id=item, content_index=0)
        self.send("response.output_audio_transcript.done", item_id=item, content_index=0, transcript=words)

    def call(self, stop, name, arguments):
        id = self.id("call")
        self.open[id] = name
        self.send("response.function_call_arguments.done", item_id=self.id("item"), call_id=id, name=name, arguments=arguments if isinstance(arguments, str) else json.dumps(arguments))

    def fail(self, stop, code):
        self.send("response.done", response={"status": "failed", "status_details": {"type": "failed", "error": {"type": code, "code": code}}})

    def last(self, was_stopped):
        self.send("response.done", response={"id": "resp", "status": "cancelled" if was_stopped else "completed", "output": []})


class Gemini(Line):
    def send(self, **message):
        self.put(websocket.BINARY, json.dumps(message).encode())        # as the real one: JSON in binary messages

    def refuse(self, text, code=1007):
        self.complain(text)
        self.close(code, text)

    def take(self, m):
        kind, value = next(iter(m.items()))
        if "audio" not in (value if kind == "realtimeInput" else ()):
            self.server.got.append(m)
        if len(m) != 1 or (kind == "setup") == self.is_ready:
            return self.refuse("%s at the wrong time" % list(m))
        getattr(self, "on_" + kind, lambda _: self.refuse("There is no %s" % kind))(value)

    def on_setup(self, s):
        if field := unknown(s, SETUP):
            return self.refuse('Unknown name "%s"' % field)
        self.tools = [t for group in s.get("tools", []) for t in group["functionDeclarations"]]
        if any(unknown(t["parameters"], {"type", "description", "properties", "required", "items", "enum"}) for t in self.tools):
            return self.refuse("Unknown name in the parameters of a function")
        if s["model"] != "models/gemini-live-1" or s["generationConfig"]["responseModalities"] != ["AUDIO"]:
            return self.refuse("No such model", 1008)
        self.is_held, handle = s["realtimeInputConfig"]["automaticActivityDetection"]["disabled"], s["sessionResumption"].get("handle")
        if handle and (handle not in self.server.talks or self.server.talks[handle]["line"] in self.server.lines):
            return self.refuse("There is no such session, or it is still open", 1008)
        self.talk = self.server.talks[handle] if handle else {"items": []}
        self.talk["line"], self.is_ready = self, True
        self.send(setupComplete={})

    def on_realtimeInput(self, v):
        kind, value = next(iter(v.items()))
        if kind == "audio":
            if value["mimeType"] != "audio/pcm;rate=16000":
                return self.refuse("What sound is that?")
            return self.hears(base64.b64decode(value["data"], validate=True), 16000, not self.is_held)
        if kind not in ("activityStart", "activityEnd") or not self.is_held or self.speaks == (kind == "activityStart"):
            return self.refuse("%s at the wrong time" % kind)
        self.speaks = kind == "activityStart"
        if self.speaks:
            self.sound = 0
            return self.begins()
        if self.sound < 3200:
            self.complain("a turn without sound")
        self.ends()

    def on_clientContent(self, v):
        if [t["role"] for t in v["turns"]] != ["user"]:
            return self.refuse("Only turns of the user are taken")
        self.talk["items"].append(v["turns"][0]["parts"][0]["text"])
        if not v["turnComplete"]:                   # then it only knows this from now on, and goes on with what it says
            self.is_unheard = bool(self.answer)
            return
        if self.answer and not self.is_unheard:
            self.complain("a text talks over the answer")
        self.stop()
        self.respond()

    def on_toolResponse(self, v):
        for r in v["functionResponses"]:
            if self.open.pop(r["id"], None) != r["name"] or not isinstance(r["response"], dict):
                return self.refuse("Nobody has asked for this: %s" % r)
        self.respond()

    def begins(self):
        if not self.is_held:
            self.send(voiceActivity={"type": "ACTIVITY_START", "audioOffset": "1s"})
        self.stop()

    def ends(self):
        for piece in (self.server.said[:9], self.server.said[9:]):
            self.send(serverContent={"inputTranscription": {"text": piece}})
        if not self.is_held:
            self.send(voiceActivity={"type": "ACTIVITY_END", "audioOffset": "2s"})
        self.talk["items"].append(self.server.said)
        self.respond()

    def first(self):
        self.is_unheard = False
        self.send(sessionResumptionUpdate={"resumable": False})

    def say(self, stop, words, ms):
        sound = lambda pcm: self.send(serverContent={"modelTurn": {"parts": [{"inlineData": {"mimeType": "audio/pcm;rate=24000", "data": base64.b64encode(pcm).decode()}}]}})
        for i, (piece, pcm) in enumerate(self.pieces(stop, words, ms)):
            sound(pcm)
            if piece:
                self.send(serverContent={"outputTranscription": {"text": (" " if i else "") + piece}})
        if stop.is_set():                           # as the real one: a bit more of it comes after it has said that the user speaks
            sound(tone(100))

    def call(self, stop, name, arguments):
        id = self.id("call")
        self.open[id] = name
        self.send(toolCall={"functionCalls": [{"id": id, "name": name, "args": arguments}]})

    def last(self, was_stopped):
        self.send(serverContent={"interrupted": True} if was_stopped else {"generationComplete": True})
        self.send(serverContent={"turnComplete": True, "interactionStatus": "IDLE"})
        handle = "handle-%d-%s" % (len(self.server.talks), self.id("h"))
        self.server.talks[handle] = self.talk
        self.send(sessionResumptionUpdate={"newHandle": handle, "resumable": True})


class Answers(http.server.BaseHTTPRequestHandler):
    protocol_version = "HTTP/1.1"

    def log_message(self, *_):
        pass

    def setup(self):
        super().setup()
        self.connection.setsockopt(socket.IPPROTO_TCP, socket.TCP_NODELAY, 1)

    def do_CONNECT(self):
        """It is also a proxy, on the way to nobody but itself"""
        self.server.got.append({"type": "CONNECT " + self.path})
        self.send_response(200)
        self.end_headers()
        self.close_connection = False               # older versions of Python ask with HTTP/1.0

    def reply(self, status, body, type="application/json", **headers):
        body = body if isinstance(body, bytes) else body.encode() if isinstance(body, str) else json.dumps(body).encode()
        self.send_response(status)
        for name, value in {"Content-Type": type, "Content-Length": str(len(body)), **headers}.items():
            self.send_header(name, value)
        self.end_headers()
        self.wfile.write(body)

    def stream(self, pieces, type):
        """In chunks, as it is made"""
        self.send_response(200)
        self.send_header("Content-Type", type)
        self.send_header("Transfer-Encoding", "chunked")
        self.end_headers()
        for piece in pieces:
            self.wfile.write(b"%x\r\n%s\r\n" % (len(piece), piece))
            time.sleep(self.server.pace)
        self.wfile.write(b"0\r\n\r\n")

    def who(self):
        path = urllib.parse.urlsplit(self.path).path
        first = path.split("/")[1]
        return first if first in ("openai", "xai", "google") else "google" if path == GEMINI else "qwen" if first in ("api-ws", "api", "compatible-mode") else "local"

    def is_refused(self, who):
        """The key, and what a test wants. The words are those of the real ones"""
        if KEY[:12] in self.path or "key=" in self.path:
            self.server.wrong.append("%s: the key is in the address" % who)
        key = self.headers.get("x-goog-api-key") if who == "google" else (self.headers.get("Authorization") or "").removeprefix("Bearer ")
        if self.server.refuse and self.server.refuse[0] < 1000:
            status, body = self.server.refuse
            self.reply(status, body, **({"Location": self.server.url + "/never"} if status == 302 else {}))
            return True
        if key == KEY or who == "local" and not key:
            return False
        if who == "openai":
            self.reply(401, {"error": {"message": "Incorrect API key provided: %s****%s." % (key[:8], key[-4:]), "code": "invalid_api_key"}})
        elif who == "xai":
            self.reply(400, {"code": "Client specified an invalid argument", "error": "Incorrect API key provided: %s***%s." % (key[:2], key[-4:])})
        elif who == "google":
            self.reply(400, [{"error": {"code": 400, "message": "API key not valid. Please pass a valid API key.", "status": "INVALID_ARGUMENT"}}])
        else:
            self.reply(401, {"code": "InvalidApiKey", "message": "Invalid API-key provided: %s" % key})
        return True

    def do_GET(self):
        who, u = self.who(), urllib.parse.urlsplit(self.path)
        if u.path.endswith("/never"):
            self.server.wrong.append("an address from an answer was fetched")
        if self.headers.get("Upgrade") == "websocket":
            return self.call(who, u)
        if self.is_refused(who):
            return
        if u.path == "/v1/models":
            return self.reply(200, {"object": "list", "data": [{"id": id, "object": "model"} for id in ("fake-chat", "fake-whisper", "fake-tts", "fake-realtime")]})
        if u.path == "/v1/audio/voices":
            return self.reply(200, {"voices": ["tone", {"id": "deep"}]})
        self.reply(405 if u.path not in self.server.lacks and u.path in ("/v1/audio/speech", "/v1/audio/transcriptions", "/v1/chat/completions") else 404, {"error": {"message": "Not here"}})

    def call(self, who, u):
        accept, key = websocket.accept(self.headers["Sec-WebSocket-Key"]), self.headers.get("x-goog-api-key" if who == "google" else "Authorization") or ""
        is_wrong = not key.endswith(KEY) and who in ("openai", "google")         # these say it only once the WebSocket is open
        if not is_wrong and self.is_refused(who):
            return
        if who != "google" and (not u.path.endswith("/v1/realtime") or u.path in self.server.lacks or urllib.parse.parse_qs(u.query) != {"model": [MODELS[who]]}) and "mini" not in u.query:
            return self.reply(404, {"error": "There is no %s" % self.path})
        self.send_response(101)
        for name, value in {"Upgrade": "websocket", "Connection": "Upgrade", "Sec-WebSocket-Accept": accept}.items():
            self.send_header(name, value)
        self.end_headers()
        self.close_connection = True
        line = (Gemini if who == "google" else Realtime)(self.server, who, self.connection, self.rfile.read)
        if is_wrong and who == "google":
            self.rfile.read(8)
            line.close(1007, "API key not valid. Please pass a valid API key.")
        elif is_wrong:
            line.is_ready, line.made = True, {}
            line.put(websocket.TEXT, json.dumps({"type": "error", "error": {"code": "invalid_api_key", "message": "Incorrect API key provided: %s***%s." % (key[7:15], key[-4:])}}).encode())
            line.close(3000, "invalid_request_error.invalid_api_key")
        if is_wrong:
            return self.server.lines.remove(line)
        line.run()

    def do_POST(self):
        who, path = self.who(), urllib.parse.urlsplit(self.path).path
        body, type = self.rfile.read(int(self.headers["Content-Length"])), self.headers["Content-Type"]
        if self.is_refused(who):
            return
        name = {"/openai/v1/audio/transcriptions": "form", "/v1/audio/transcriptions": "form", "/xai/v1/stt": "form", "/xai/v1/tts": "xai", "/google/v1beta/interactions": "google",
                "/compatible-mode/v1/chat/completions": "qwen_hears", "/api/v1/services/aigc/multimodal-generation/generation": "qwen_speaks",
                "/v1/audio/speech": "speech", "/v1/chat/completions": "chat"}.get(path)
        if not name:
            self.server.wrong.append("%s has no %s" % (who, path))
            return self.reply(404, {"error": {"message": "There is no %s" % path}})
        try:
            getattr(self, name)(self.form_fields(body, type) if name == "form" else json.loads(body))
        except (AssertionError, KeyError, ValueError) as e:
            self.server.wrong.append("%s %s: %r" % (who, path, e))
            self.reply(400, {"error": {"message": "This is wrong: %r" % e}})

    def text(self, sound):
        with wave.open(io.BytesIO(sound)) as w:
            assert (w.getnchannels(), w.getsampwidth()) == (1, 2) and w.getnframes() > 0, "no sound"
            return self.server.said if is_loud(w.readframes(w.getnframes())) else ""

    def form_fields(self, body, type):
        mark = b"--" + type.partition("boundary=")[2].encode()
        parts = [p.strip(b"\r\n").split(b"\r\n\r\n", 1) for p in (b"\r\n" + body).split(b"\r\n" + mark)[1:-1]]
        return [(head.decode().partition('name="')[2].partition('"')[0], data) for head, data in parts]

    def form(self, fields):
        self.server.got.append({"type": "form", **{name: value.decode() for name, value in fields if name != "file"}})
        assert fields[-1][0] == "file", "the file has to be the last field"
        assert {"/openai": "gpt-transcribe", "/xai/v1": "grok-voice-transcribe-2.0", "/v1/aud": "fake-whisper"}[self.path[:7]] == dict(fields)["model"].decode(), "model"
        self.reply(200, {"text": self.text(fields[-1][1])})

    def google(self, m):
        self.server.got.append({"type": "interaction"})
        assert m["store"] is False, "it would be stored"
        if m["model"] == "gemini-transcribe-1":
            text = self.text(base64.b64decode(m["input"][0]["data"]))
            return self.reply(200, {"status": "completed", "steps": [{"type": "thought"}, {"type": "model_output", "content": [{"type": "text", "text": text}]}]})
        assert m["model"] == "gemini-3.8-flash-tts" and m["stream"] and m["response_format"]["mime_type"] == "audio/l16" and m["generation_config"]["speech_config"][0]["voice"], m
        self.server.spoken.append(m["input"][0]["content"][0]["text"])
        self.stream([b'event: interaction.created\ndata: {"event_type": "interaction.created"}\n\n',
                     *(b"event: step.delta\ndata: %s\n\n" % json.dumps({"event_type": "step.delta", "delta": {"type": "audio", "data": base64.b64encode(p).decode()}}).encode() for p in self.uneven())], "text/event-stream")

    def uneven(self):
        """400 ms in pieces that don't care where a sample ends"""
        sound = tone(400)
        return [sound[i:i + 2401] for i in range(0, len(sound), 2401)]

    def xai(self, m):
        assert m["output_format"] == {"codec": "pcm", "sample_rate": 24000} and m["voice_id"] == m["voice_id"].lower() and m["language"] and 0.7 <= m["speed"] <= 1.5, m
        self.server.spoken.append(m["text"])
        self.stream(self.uneven(), "audio/pcm")

    def qwen_hears(self, m):
        head, _, data = m["messages"][0]["content"][0]["input_audio"]["data"].partition(",")
        assert m["model"] == "qwen3-asr-flash" and head == "data:audio/wav;base64", m
        self.server.got.append({"type": "asr", **m.get("asr_options", {})})
        self.reply(200, {"choices": [{"message": {"content": self.text(base64.b64decode(data))}}]})

    def qwen_speaks(self, m):
        assert m["model"] == "qwen3-tts-flash" and len(m["input"]["text"]) <= 600 and self.headers["X-DashScope-SSE"] == "enable", m
        self.server.spoken.append(m["input"]["text"])
        parts = [{"data": base64.b64encode(p).decode(), "url": ""} for p in self.uneven()] + [{"data": "", "url": self.server.url + "/never"}]
        self.stream((b"id:1\nevent:result\ndata:%s\n\n" % json.dumps({"code": "", "output": {"audio": p}}).encode() for p in parts), "text/event-stream")

    def speech(self, m):
        assert m["model"] == "fake-tts" and m["response_format"] == "wav" and 0.25 <= m["speed"] <= 4, m
        self.server.spoken.append(m["input"])
        rate, ms = 22050, 400 if self.server.pace else 60 * len(m["input"])
        sound = tone(ms, rate, 220 if m.get("voice") == "deep" else 440)
        head = b"RIFF\xff\xff\xff\xffWAVE" + b"LIST" + struct.pack("<I", 4) + b"INFO" + b"fmt " + struct.pack("<IHHIIHH", 16, 1, 1, rate, rate * 2, 2, 16) + b"data\xff\xff\xff\xff"      # it doesn't know its length yet
        self.stream([head, *(sound[i:i + 4410] for i in range(0, len(sound), 4410))], "audio/wav")

    def chat(self, m):
        content = next((c["content"] for c in reversed(m["messages"]) if c["role"] == "user"), "")
        said = content if isinstance(content, str) else " ".join(p.get("text", "") for p in content)
        text = "I have understood: %s. This is **only a test**, so nothing happens.\n\n```cpp\nint nobody = 0;  // reads this aloud\n```\n\n- The first point\n- The second one" % " ".join(said.split())[-200:].rstrip(".")
        pieces = [{"choices": [{"index": 0, "delta": {"content": word + " "}}]} for word in text.split(" ")] + [{"choices": [{"index": 0, "delta": {}, "finish_reason": "stop"}]}]
        self.stream((b"data: %s\n\n" % p for p in [*(json.dumps(p).encode() for p in pieces), b"[DONE]"]), "text/event-stream")


if __name__ == "__main__":
    fake = Fake(int(sys.argv[1]))
    fake.pace = 0.02
    print("%s/v1 is a local server that hears and speaks. Ctrl+C ends it." % fake.url, flush=True)
    try:
        while True:
            time.sleep(3600)
    except KeyboardInterrupt:
        print(*fake.wrong, sep="\n")
