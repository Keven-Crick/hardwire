"""Hearing and speaking: the live voices of the providers, speech to text, text to speech, and what of an answer can be said aloud.

It knows nothing of chats and pages; voice.py does. Everything that goes wrong is a Refused with a code of ws/voice, see contracts/voice-api.json.

Copyright (c) 2026 Keven Crick. SPDX-License-Identifier: MIT"""
from __future__ import annotations

import base64
import collections
import contextlib
import dataclasses
import http.client
import io
import json
import os
import queue
import re
import secrets
import socket
import ssl
import struct
import textwrap
import threading
import time
import traceback
import urllib.parse
import wave

from . import agents, websocket
from .contract import Refused

# As $defs/voice_speaker, and in realtime also the rate at which it wants to hear. key: whose key it needs. The local servers are asked, see look().
SPEAKERS = {
    "openai": {
        "name": "OpenAI",
        "realtime": {"model": "gpt-realtime-2.1", "voices": ["marin", "cedar", "alloy", "ash", "ballad", "coral", "echo", "sage", "shimmer", "verse"], "speed": [0.25, 1.5], "rate": 24000},
        "loop": {"hears": "gpt-transcribe", "speaks": "gpt-realtime-2.1-mini", "voices": ["marin", "cedar", "alloy", "ash", "ballad", "coral", "echo", "sage", "shimmer", "verse"], "speed": [0.25, 1.5]},
    },
    "xai": {
        "name": "xAI",
        "realtime": {"model": "grok-voice-latest", "voices": ["Eve", "Ara", "Rex", "Sal", "Leo"], "speed": [0.7, 1.5], "rate": 24000},
        "loop": {"hears": "grok-voice-transcribe-2.0", "speaks": "tts", "voices": ["Eve", "Ara", "Rex", "Sal", "Leo"], "speed": [0.7, 1.5]},
    },
    "google": {
        "name": "Google Gemini",
        "realtime": {"model": "gemini-live-1", "voices": ["Puck", "Charon", "Kore", "Fenrir", "Aoede"], "speed": None, "rate": 16000},
        "loop": {"hears": "gemini-transcribe-1", "speaks": "gemini-3.8-flash-tts", "voices": ["Puck", "Charon", "Kore", "Fenrir", "Aoede"], "speed": None},
    },
    "qwen": {
        "name": "Qwen",
        "realtime": {"model": "qwen3.5-omni-flash-realtime", "voices": ["Tina", "Ethan", "Serena", "Ryan", "Katerina", "Jennifer", "Aiden"], "speed": None, "rate": 16000},
        "loop": {"hears": "qwen3-asr-flash", "speaks": "qwen3-tts-flash", "voices": ["Cherry", "Ethan", "Serena", "Ryan", "Katerina", "Jennifer", "Aiden"], "speed": None},
    },
    "browser": {"name": "This browser", "realtime": None, "loop": {"hears": "browser", "speaks": "browser", "voices": [], "speed": [0.5, 2]}},
}
# The addresses of these are fixed. Qwen and the local servers are where the user says.
HOSTS = {"openai": "https://api.openai.com/v1", "xai": "https://api.grok.com/v1", "google": "https://generativelanguage.googleapis.com/v1beta"}
# How a live voice finds out that the user has finished. The others get server_vad, which goes by silence alone. OpenAI has semantic_vad too, but that waited 4 seconds after a whole sentence
TURNS = {"openai": {"type": "server_vad", "silence_duration_ms": 600}, "qwen": {"type": "semantic_vad", "threshold": 0.5, "silence_duration_ms": 800}}
# The languages that Gemini Live and xAI accept. Gemini ends the call if it gets another one, and speaks with an American accent if it gets none
GEMINI = """en-US en-GB en-AU en-IN en-NG en-SG pt-BR pt-PT zh-Hans zh-Hant af ak sq am ar hy as az eu be bn bs bg my ca ceb hr cs da nl en et fo fil fi fr gl ka de el gu ha
he hi hu is id ga it ja kn kk km rw ko ku ky lo lv lt mk ms ml mt mi mr mn ne no nb or om ps fa pl pa qu ro rm ru sr sd si sk sl so st es sw sv tg ta te th tn tr tk uk ur uz vi
cy fy wo yo zu""".split()
GROK = "en ar-EG ar-SA ar-AE bn zh fr de hi id it ja ko pt-BR pt-PT ru es-MX es-ES tr vi".split()
QWEN = "zh yue en ja de ko ru fr pt ar it es hi id th tr uk vi cs da fil fi is ms no pl sv".split()
CONNECT, PATIENCE = 15, 15                          # seconds until a provider has to have accepted a call; until an answer that was expected isn't any more
MUTE = 3                                            # the same with Gemini after the answer of a tool. If it has said everything before, it stays silent then, and nothing tells
ALIVE = 60                                          # seconds until Gemini gets a bit of silence. After 120 without anything from us it ends the call, and a ping doesn't count
SHORTEST = 0.4                                      # seconds of sound with hands: hold, 0.3 of them from before the press. Less is a slip, and OpenAI refuses less than 0.1
READ = "Read the supplied text aloud exactly as written."
NEWS = "(This comes from Hardwire, not from the user. Tell it to the user now, in your own words.)\n"


@dataclasses.dataclass
class Place:
    """Where a speaker is, and the key for it. base_url as in agents.py: the address for text. None: the usual one of the provider"""
    speaker: str
    key: str = dataclasses.field(default="", repr=False)
    base_url: str | None = None


@dataclasses.dataclass
class Wish:
    """How a live voice is to be. tools: [{name, description, parameters}], where parameters is a JSON Schema"""
    instructions: str
    tools: list
    voice: str | None = None                        # None: the usual one
    speed: float = 1.0
    hands: str = "free"                             # or hold: only what comes between speech(True) and speech(False) counts
    language: str = ""                              # BCP 47, or empty


# where they are, and what they say when they don't want to

def name_of(place):
    return SPEAKERS[place.speaker]["name"] if place.speaker in SPEAKERS else "The local server" if place.speaker == "local" else agents.LOCALS[place.speaker]["name"]


def address(place):
    if place.speaker in HOSTS:
        return HOSTS[place.speaker]
    is_api = place.speaker in agents.APIS
    url = place.base_url or (agents.APIS if is_api else agents.LOCALS)[place.speaker]["base_url"]
    if not url:
        raise Refused("unreachable", "Hardwire doesn't know the address of this server. Enter it in Settings.")
    return agents._valid_base_url(url, is_api)


def headers(place):
    """The key is nowhere else"""
    if place.speaker in agents.APIS and not place.key:
        raise Refused("no_key", "There is no API key for %s yet. Enter it in Settings." % name_of(place))
    if not (place.key.isascii() and place.key.isprintable()):       # else the error of the HTTP library would repeat it
        raise refusal(place, websocket.Ended(401))
    return {} if not place.key else {"x-goog-api-key": place.key} if place.speaker == "google" else {"Authorization": "Bearer " + place.key}


def refusal(place, e, has_begun=False):
    """-> Refused, for an OSError, an HTTPException or a websocket.Ended. Its own words often hold a part of the key, so they are passed on only
    where nothing else explains it, and without every word that shares four characters with the key"""
    who, code, text = name_of(place), getattr(e, "code", 0) if isinstance(e, websocket.Ended) else 0, getattr(e, "text", "")
    them, low = who.replace("The ", "the "), text.lower()
    if code == 429 or re.search(r"rate.?limit|quota|too many requests|resource.?exhausted|throttl|billing|arrear", low):
        return Refused("rate_limited", "%s takes no more requests at the moment. There were too many, or your credit there is used up." % who)
    if code in (401, 3000) or re.search(r"api.?key|credential|unauthenticated", low):
        return Refused("key_refused", "%s refused the API key. Check it in Settings." % who)
    if re.search(r"session_expired|maximum duration", low):
        return Refused("too_long", "%s ends a call that lasts so long. Call again: the chat is still there." % who)
    if code in (403, 404, 1008):
        return Refused("no_access", "%s doesn't offer this voice or model to you." % who)
    if code in range(400, 500) or code == 1007:
        with contextlib.suppress(ValueError, AttributeError):
            said = json.loads(text)
            said = said[0] if isinstance(said, list) and said else said
            error = said.get("error") or said
            text = error.get("message") or text if isinstance(error, dict) else str(error)
        parts = {place.key[i:i + 4] for i in range(len(place.key) - 3)}
        text = " ".join("(hidden)" if "**" in word or any(p in word for p in parts) else word for word in text.split())
        return Refused("not_supported", "%s doesn't accept this: %s" % (who, text[:300] or "it doesn't say why."))
    if code in range(300, 400):
        why = "%s sends Hardwire on to another address, and Hardwire doesn't follow." % who
    elif code == 1011 or code >= 500 and code < 1000:
        why = "%s has a problem at the moment. Try it again later." % who
    elif isinstance(e, ssl.SSLCertVerificationError):
        why = "The certificate of %s isn't valid, so Hardwire doesn't talk to it." % them
    elif isinstance(e, socket.gaierror):
        why = "Hardwire can't find %s. Is this computer online?" % them
    elif isinstance(e, TimeoutError):
        why = "%s doesn't answer any more." % who if has_begun else "%s doesn't answer." % who
    else:
        why = "The connection to %s broke." % them if has_begun else "Hardwire can't reach %s." % them
    return Refused("lost" if has_begun else "unreachable", why)


def tongue(language, known):
    """The code in known for what the user has chosen, or None. es-AR -> es, or es-MX if there is only that"""
    wish = language.lower()
    first = wish.split("-")[0]
    return next((k for test in (lambda k: k == wish, lambda k: k == first, lambda k: k.split("-")[0] == first) for k in known if first and test(k.lower())), None)


def pace(speed, limits):
    return min(max(speed, limits[0]), limits[1])


class Web:
    """HTTP to one provider: one request at a time, over one connection as long as it lasts. stop() ends it from another thread."""

    def __init__(self, place, seconds=60):
        self.place, self.seconds, self.stopped, self.connection, self.sock = place, seconds, False, None, None

    def _connect(self, u):
        way = websocket.proxy(u.hostname, u.scheme)
        more = {"context": ssl.create_default_context()} if u.scheme == "https" else {}
        make = http.client.HTTPSConnection if more else http.client.HTTPConnection
        c = make(*(way or (u.hostname, u.port)), timeout=min(self.seconds, 10), **more)
        if way:
            c.set_tunnel(u.hostname, u.port)
        c.connect()
        self.connection, self.sock = c, c.sock
        c.sock.settimeout(self.seconds)

    def send(self, url, body=None, kind="application/json", **more):
        """-> the answer, not read yet, whatever its status is"""
        u, keys = urllib.parse.urlsplit(url), headers(self.place)
        while True:
            is_new = self.connection is None
            try:
                if is_new:
                    self._connect(u)
                if self.stopped:
                    raise OSError("stopped")
                self.connection.request("GET" if body is None else "POST", u.path, body, {**keys, **({"Content-Type": kind} if body else {}), **more})
                return self.connection.getresponse()
            except (OSError, http.client.HTTPException) as e:
                self.drop()
                if is_new or self.stopped:          # else the provider had only hung up since the last time
                    raise refusal(self.place, e) from None

    def ask(self, *what, **more):
        """The same, but everything except a success is Refused"""
        r = self.send(*what, **more)
        if r.status >= 300:
            try:
                text = r.read(65536).decode("utf-8", "replace")
            except (OSError, http.client.HTTPException):
                text = ""
            raise refusal(self.place, websocket.Ended(r.status, text))
        return r

    def stop(self):
        self.stopped, sock = True, self.sock
        with contextlib.suppress(OSError):
            if sock:
                socket.socket.shutdown(sock, socket.SHUT_RDWR)      # not the one of the SSLSocket, which would make the other thread read on without TLS
            if sock and os.name == "nt":            # there, a thread that waits for an answer wakes up only when the socket is gone
                socket.close(sock.detach())

    def drop(self):
        if self.connection:
            self.connection.close()
        self.connection = self.sock = None


class Live:
    """A live voice: a model that hears and speaks by itself, over a WebSocket.

    hear(kind, **what) is called by the one thread that reads the connection, and must not block:

        begun()                         the user speaks, says the provider. What is playing has to stop. Not with hands: hold, where speech() says it
        ended()                         the user has finished, an answer is on its way. After speech(False) idle() can come instead: it was too short to be speech
        heard(text, final)              what the user has said so far, all of it each time
        sound(item, pcm)                a piece of the answer, 16-bit PCM at self.speaks_at. Nothing more comes of an item after begun() or cut()
        words(item, text)               the words of the item so far, all of them each time
        spoken(item)                    that was all of this item
        call(id, name, arguments)       the model wants a tool, arguments is a dict. Several can be open. Answer each with result()
        withdrawn(id)                   it doesn't want the answer any more
        idle()                          the model has finished: nothing is being made and no tool is open
        over(error)                     the connection is gone, and nothing comes after this. error: a Refused, or None after close()
    """
    hears_at = speaks_at = 24000                    # samples a second

    def __new__(cls, place, wish, hear):
        return super().__new__(cls if cls is not Live else Gemini if place.speaker == "google" else Realtime)

    def __init__(self, place, wish, hear):
        """Connects and waits until the provider has accepted the wish. Refused if it doesn't: key_refused, no_access, rate_limited, unreachable"""
        self.place, self.wish, self.hear = place, dataclasses.replace(wish), hear
        self.line, self.closed, self.jobs = None, False, collections.deque()      # jobs: what the other threads want, for the one that reads
        self.item, self.made, self.said, self.silent = None, {}, {}, set()      # the item that is being made; of all: bytes and words; those that nobody hears any more
        self.open, self.waits, self.news = {}, [], []       # calls without an answer: {id: name}; answers and texts that the model hasn't got yet
        self.is_quiet, self.talks, self.pressed, self.held = True, False, False, None       # held: the sound of a press that is still too short
        self.due, self.moves = 0, 0                 # until when an answer is expected; until when a new connection has to be there, see Gemini
        try:
            self._connect()
        except (OSError, websocket.Ended) as e:
            self.line.release()
            raise refusal(place, e) from None
        except BaseException:
            if self.line:
                self.line.release()
            raise
        threading.Thread(target=self._run, daemon=True).start()

    def listen(self, pcm):
        """What the microphone hears. With hands free all the time, silence too"""
        self._do(self._listen, pcm)

    def hands(self, hands):
        """free or hold, from now on. The conversation stays"""
        self._do(self._hands, hands)

    def speech(self, on):
        """With hands: hold. True: the user begins, and what was in the making is dropped. False: the user has finished, answer now"""
        if on and self.wish.hands == "hold":
            self._hush()
        self._do(self._speech, on)

    def cut(self, item, ms):
        """The user has heard only so much of this item. The model stops, if it is still making it, and knows only that much of it later"""
        was_silent = item in self.silent
        self.silent.add(item)
        self._do(self._cut, item, ms, was_silent)

    def result(self, id, value):
        """The answer of a tool, as JSON. The model goes on once every open call has its answer and it isn't heard any more, see quiet()"""
        self._do(self._result, id, value)

    def tell(self, text):
        """Something from Hardwire that the model has to pass on to the user in its own words, once nobody speaks. It stays in the conversation.
        Qwen takes no text, only new instructions. So there it becomes a part of them, and the model is asked for an answer without a word of the user"""
        self._do(self.news.append, text)

    def quiet(self, is_quiet):
        """Whether everything made so far was played, and the user doesn't speak. What waits in result() and tell() goes out only then, or two voices overlap"""
        self._do(setattr, self, "is_quiet", is_quiet)

    def close(self):
        """At once, from any thread, as often as you like"""
        self.closed = True
        self.line.close()

    # The one thread that reads does everything else, so nothing here needs a lock

    def _do(self, *job):
        self.jobs.append(job)
        self.line.wake()

    def _run(self):
        error = None
        try:
            while not self.closed:
                while self.jobs and not self.moves:
                    do, *args = self.jobs.popleft()
                    do(*args)
                self._go()
                if (message := self.line.next(1)) is not None:
                    self._event(json.loads(message))
        except Refused as e:
            error = e
        except (OSError, websocket.Ended) as e:
            error = refusal(self.place, e, True)
        except Exception as e:
            traceback.print_exc()
            error = Refused("bug", "Hardwire has a bug here: %s: %s" % (type(e).__name__, e))
        self.line.release()
        self.hear("over", error=None if self.closed else error)

    def _dial(self, url):
        """A new line. close() can come at any time"""
        self.line, until = websocket.Client(), time.monotonic() + CONNECT
        if self.closed:
            self.line.close()
        self.line.connect(url.replace("http", "ws", 1), headers(self.place), until)
        return until

    def _until(self, until, test):
        """Read until test(message) is true"""
        while time.monotonic() < until:
            message = self.line.next(until - time.monotonic())
            if message is not None and test(json.loads(message)):
                return
        raise TimeoutError

    def _is_making(self):
        return self.item is not None or time.monotonic() < self.due

    def _go(self):
        """What waits goes to the model as soon as its answer can't overlap with another one, or with the user"""
        if self.due and time.monotonic() >= self.due:       # it had nothing to say
            self.due = 0
            self._rest()
        if (self.waits or self.news) and self.is_quiet and not (self.open or self.talks or self.pressed or self._is_making()):
            self.due = time.monotonic() + PATIENCE
            self._pass_on()

    def _rest(self):
        if not (self.open or self.waits or self.news or self.talks or self.pressed or self._is_making()):
            self.hear("idle")

    # what the user does

    def _listen(self, pcm):
        if self.wish.hands == "hold":
            if not self.pressed:
                return
            if self.held is not None:
                self.held += pcm
                if len(self.held) < SHORTEST * 2 * self.hears_at:
                    return
                pcm, self.held = self.held, None
                self._open_turn()
        self._send_sound(pcm)

    def _speech(self, on):
        if self.wish.hands != "hold" or on == self.pressed:
            return
        self.pressed = on
        if on:
            self.held = b""
            self._drop()
        elif self.held is None:
            self._close_turn()
            self._ended()
        else:
            self._rest()

    def _begun(self):
        if not self.talks:
            self.talks, self.due = True, 0
            self._hush()
            self.hear("begun")
            self._drop()

    def _ended(self):
        self.talks, self.due = False, time.monotonic() + PATIENCE
        self.hear("ended")

    def _drop(self):
        """The model stops what it is making"""
        self._hush()

    def _hush(self):
        if (item := self.item) is not None:
            self.silent.add(item)

    # what the model does

    def _is_heard(self, item):
        """Something of this item has come -> whether the user should get it"""
        if item not in self.made:
            self._spoken()
            self.item, self.made[item], self.said[item] = item, 0, ""
            if self.talks or self.pressed:          # it was on its way when the user began
                self.silent.add(item)
        return item not in self.silent

    def _sound(self, item, data):
        pcm, is_heard = base64.b64decode(data), self._is_heard(item)
        self.made[item] += len(pcm)
        if pcm and is_heard:
            self.hear("sound", item=item, pcm=pcm)

    def _words(self, item, text):
        is_heard = self._is_heard(item)
        self.said[item] += text
        if text and is_heard:
            self.hear("words", item=item, text=self.said[item].strip())

    def _spoken(self):
        item, self.item = self.item, None
        if item is not None and item not in self.silent:
            self.hear("spoken", item=item)

    def _call(self, id, name, arguments):
        self.open[id] = name
        try:
            arguments = json.loads(arguments or "{}") if isinstance(arguments, str) else arguments
            if not isinstance(arguments, dict):
                raise ValueError
        except ValueError:
            return self._result(id, {"error": "The arguments are not a JSON object. Call it again."})
        self.hear("call", id=id, name=name, arguments=arguments)

    def _result(self, id, value):
        if id in self.open:
            self.waits.append((id, self.open.pop(id), value))


class Realtime(Live):
    """OpenAI's way, which xAI, Qwen and local servers follow. Where they differ: _session(), _turns(), and whether they
    - stop by themselves when the user talks over them. Qwen's own example doesn't rely on it, and a local server may not
    - take texts, and hear how much of an item was heard. Qwen does neither"""
    model = None                                    # None: the one in SPEAKERS

    def _connect(self):
        place, self.response, self.is_stopped, self.told, self.heard = self.place, None, False, [], {}
        self.committed = set()                      # what the user has finished saying
        url = address(place)
        has = SPEAKERS.get(place.speaker) or look(place)
        if not has["realtime"]:
            raise Refused("not_supported", "%s has no live voice." % name_of(place))
        self.usual, self.hears_at, self.writer = has["realtime"], has["realtime"]["rate"], (has["loop"] or {}).get("hears")
        if place.speaker == "qwen":
            url = urllib.parse.urljoin(url, "/api-ws/v1")
        until = self._dial("%s/realtime?model=%s" % (url, urllib.parse.quote(self.model or self.usual["model"])))
        self._until(until, lambda e: self._is(e, "session.created"))
        self._send("session.update", session=self._session())
        self._until(until, lambda e: self._is(e, "session.updated"))

    def _is(self, e, kind):
        if e.get("type") == "error":
            raise refusal(self.place, websocket.Ended(400, json.dumps(e)))
        return e.get("type") == kind

    def _send(self, kind, **more):
        self.line.put(websocket.TEXT, json.dumps({"type": kind, **more}, ensure_ascii=False).encode())

    def _session(self):
        who, wish = self.place.speaker, self.wish
        voice = wish.voice or next(iter(self.usual["voices"]), None)
        if who == "qwen":
            pcm = lambda rate: {"format": {"type": "pcm", "sample_rate": rate}}
            return {"modalities": ["text", "audio"], "instructions": wish.instructions, "voice": voice, "audio": {"input": pcm(self.hears_at), "output": pcm(self.speaks_at)},
                    "input_audio_transcription": {"model": "qwen3-asr-flash-realtime"}, "tools": [{"type": "function", "function": t} for t in wish.tools], **self._turns()}
        pcm = {"format": {"type": "audio/pcm", "rate": 24000}}
        session = {"instructions": wish.instructions, "tools": [{"type": "function", **t} for t in wish.tools], "audio": {"input": dict(pcm), "output": dict(pcm)}}
        if self.usual["speed"]:
            session["audio"]["output"]["speed"] = pace(wish.speed, self.usual["speed"])
        if who == "xai":
            code = tongue(wish.language, GROK)
            session["audio"]["input"]["transcription"] = {"model": "grok-transcribe", **({"language_hint": code} if code else {})}
            return {**session, "voice": voice.lower(), **self._turns()}
        code = wish.language.split("-")[0].lower()
        if self.writer:                             # who writes down what the user says. The model itself doesn't
            session["audio"]["input"]["transcription"] = {"model": self.writer, **({"languages": [code]} if who == "openai" and len(code) == 2 else {})}
        if voice:
            session["audio"]["output"]["voice"] = voice
        session["audio"]["input"].update(self._turns()["audio"]["input"])
        return {"type": "realtime", "output_modalities": ["audio"], **session}

    def _turns(self):
        """The part of the session that says who finds out when the user has finished"""
        who = self.place.speaker
        turn = TURNS.get(who, {"type": "server_vad"}) if self.wish.hands == "free" else None
        if who == "xai":
            return {"turn_detection": turn or {"type": None}}
        turns = {"turn_detection": turn}
        return turns if who == "qwen" else {"type": "realtime", "audio": {"input": turns}}

    def _is_making(self):
        return self.response is not None or super()._is_making()

    def _event(self, e):
        kind = e.get("type", "").replace("response.output_audio", "response.audio")        # the older name, which Qwen and some local servers use
        if kind == "response.created":
            self.response, self.is_stopped, self.due = e["response"].get("id") or "?", False, 0
        elif kind == "response.audio.delta":
            self._sound(e["item_id"], e["delta"])
        elif kind == "response.audio_transcript.delta":
            self._words(e["item_id"], e["delta"])
        elif kind == "response.audio.done" and e["item_id"] == self.item:
            self._spoken()
        elif kind == "response.function_call_arguments.done":
            self._call(e["call_id"], e.get("name"), e.get("arguments"))
        elif kind == "response.done":
            self._done(e["response"])
        elif kind == "input_audio_buffer.speech_started":
            self._begun()
        elif kind == "input_audio_buffer.speech_stopped" and self.talks:
            self._ended()
        elif kind == "input_audio_buffer.committed":
            self.committed.add(e["item_id"])
        elif kind.startswith("conversation.item.input_audio_transcription."):
            self._heard(e["item_id"], kind.rsplit(".", 1)[1], e)
        elif kind == "error":                       # most are harmless, such as a cancel with nothing to cancel
            error = refusal(self.place, websocket.Ended(400, json.dumps(e)), True)
            if error.error["code"] != "not_supported":
                raise error

    def _heard(self, item, kind, e):
        """What the user has said comes as another piece, as all of it so far, or as what is certain and what isn't yet"""
        before = self.heard.pop(item, "")
        text = e["text"] + e["stash"] if "stash" in e else before + e.get("delta", "") if kind == "delta" else e.get("transcript", before)
        is_final = kind in ("completed", "failed") and (self.place.speaker != "xai" or item in self.committed)      # xAI also calls it completed while the user still speaks
        if not is_final:
            self.heard[item] = text
        if text or before:
            self.hear("heard", text=text.strip(), final=is_final)

    def _done(self, response):
        self._spoken()
        self.response = None
        if response.get("status") == "failed":
            raise refusal(self.place, websocket.Ended(500, json.dumps(response.get("status_details"))), True)
        if self.told and self.told[-1] is None:     # Qwen has passed on what was new
            self.told.pop()
            self._send("session.update", session={"instructions": self._instructions()})
        self._rest()

    def _begun(self):
        self.is_stopped = self.is_stopped or self.place.speaker in HOSTS        # they do it themselves
        super()._begun()

    def _drop(self):
        super()._drop()
        if self.response and not self.is_stopped:
            self.is_stopped = True
            self._send("response.cancel")

    def _cut(self, item, ms, was_silent):
        if item == self.item:
            self._drop()
        if item in self.made and self.place.speaker != "qwen":      # more than there is would be an error
            self._send("conversation.item.truncate", item_id=item, content_index=0, audio_end_ms=min(ms, self.made[item] * 500 // self.speaks_at))

    def _hands(self, hands):
        if hands != self.wish.hands:
            self.wish.hands, self.pressed, self.talks = hands, False, False
            self._send("session.update", session=self._turns())
            self._send("input_audio_buffer.clear")

    def _open_turn(self):
        self._send("input_audio_buffer.clear")

    def _send_sound(self, pcm):
        self._send("input_audio_buffer.append", audio=base64.b64encode(pcm).decode())

    def _close_turn(self):
        self._send("input_audio_buffer.commit")
        self._send("response.create")

    def _instructions(self):
        """Qwen's, with everything that tell() has brought. None in told: what comes before it is new"""
        old, new = [t for t in self.told if t], self.told and self.told[-1] is None
        return self.wish.instructions + ("\n\nWhat Hardwire has told you during this call, the latest last:\n%s" % "\n".join("- " + t for t in old[-20:]) if old else "") + (
            "\n\nThe user doesn't know the last of it yet. Tell it to the user now, in your own words." if new else "")

    def _pass_on(self):
        for id, _, value in self.waits:
            self._send("conversation.item.create", item={"type": "function_call_output", "call_id": id, "output": json.dumps(value, ensure_ascii=False)})
        if self.news and self.place.speaker == "qwen":
            self.told += ["\n".join(self.news), None]
            self._send("session.update", session={"instructions": self._instructions()})
        elif self.news:
            self._send("conversation.item.create", item={"type": "message", "role": "user", "content": [{"type": "input_text", "text": NEWS + "\n".join(self.news)}]})
        self._send("response.create")
        self.waits.clear()
        self.news.clear()


class Gemini(Live):
    """Gemini Live. Whether it listens all the time or only while a key is held is fixed for a connection, and a connection lasts about an hour.
    So it changes to a new one now and then, and resumes the conversation there."""

    def _connect(self):
        self.usual = SPEAKERS["google"]["realtime"]
        self.hears_at = self.usual["rate"]
        self.handle, self.can_resume, self.old = None, None, set()      # old: calls from an earlier connection, which this one doesn't know
        self.count, self.asked, self.in_turn = 0, "", False
        self._join()

    def _join(self):
        wish, code = self.wish, tongue(self.wish.language, GEMINI)
        speech = {"voiceConfig": {"prebuiltVoiceConfig": {"voiceName": wish.voice or self.usual["voices"][0]}}, **({"languageCode": code} if code else {})}
        until = self._dial(urllib.parse.urljoin(address(self.place), "/ws/google.ai.generativelanguage.v1beta.GenerativeService.BidiGenerateContent"))
        self._send("setup", {
            "model": "models/" + self.usual["model"], "generationConfig": {"responseModalities": ["AUDIO"], "speechConfig": speech},
            "systemInstruction": {"parts": [{"text": wish.instructions}]},
            **({"tools": [{"functionDeclarations": [{**t, "parameters": self._schema(t["parameters"]), "behavior": "NON_BLOCKING"} for t in wish.tools]}]} if wish.tools else {}),
            "realtimeInputConfig": {"automaticActivityDetection": {"disabled": wish.hands == "hold"}},
            "inputAudioTranscription": {}, "outputAudioTranscription": {}, "contextWindowCompression": {"slidingWindow": {}},      # without it, a call ends after 15 minutes
            "sessionResumption": {"handle": self.handle} if self.handle else {}})
        self._until(until, lambda m: "setupComplete" in m)

    def _schema(self, schema):
        """Gemini refuses a JSON Schema with words that it doesn't know"""
        kept = {k: v for k, v in schema.items() if k in ("type", "description", "enum", "required", "properties", "items")}
        if "properties" in kept:
            kept["properties"] = {k: self._schema(v) for k, v in kept["properties"].items()}
        if "items" in kept:
            kept["items"] = self._schema(kept["items"])
        return kept

    def _send(self, kind, value):
        self.sent = time.monotonic()
        self.line.put(websocket.TEXT, json.dumps({kind: value}, ensure_ascii=False).encode())

    def _is_making(self):
        """What nobody hears any more doesn't count: something new breaks it off"""
        return self.item not in self.silent and (self.in_turn or super()._is_making())

    def _go(self):
        if self.moves:                              # resuming loses what the model is just doing, so wait a little for its end. Everything in jobs waits too
            if time.monotonic() < self.moves and (self.can_resume is False or self._is_making()):
                return
            self._move()
        if time.monotonic() - self.sent > ALIVE:
            self._send_sound(bytes(self.hears_at // 5))
        super()._go()

    def _move(self):
        self._spoken()
        self._say_heard()
        self.line.put(websocket.CLOSE, (1000).to_bytes(2, "big"))
        until = time.monotonic() + 1                # a conversation can't be in two connections
        with contextlib.suppress(OSError, websocket.Ended):
            while time.monotonic() < until:
                if (message := self.line.next(until - time.monotonic())) is not None:
                    self._resumption(json.loads(message))
        self.line.release()
        if self.closed:
            raise websocket.Ended(1000)
        for _, tool, value in self.waits:
            self._result_as_text(tool, value)
        self.waits.clear()
        self.old |= set(self.open)
        self.moves = self.due = 0
        self.can_resume, self.talks, self.in_turn = None, False, False
        self._join()
        self.line.wake()

    def _resumption(self, m):
        if "sessionResumptionUpdate" in m:
            update = m["sessionResumptionUpdate"]
            self.can_resume = bool(update.get("resumable"))
            self.handle = self.can_resume and update.get("newHandle") or self.handle

    def _event(self, m):
        self._resumption(m)
        if "goAway" in m:
            self.moves = self.moves or time.monotonic() + 10
        activity = (m.get("voiceActivity") or {}).get("type")
        if activity == "ACTIVITY_START" and self.wish.hands == "free":
            self._begun()
        elif activity == "ACTIVITY_END" and self.talks:
            self._ended()
        self._content(m.get("serverContent") or {})
        for call in (m.get("toolCall") or {}).get("functionCalls") or []:
            self._answers()                         # it can be in the middle of a sentence, and goes on with that. Its turn ends without the answer of the tool
            self._call(call["id"], call["name"], call.get("args") or {})
        for id in (m.get("toolCallCancellation") or {}).get("ids") or []:
            self.waits = [w for w in self.waits if w[0] != id]
            if id in self.open:
                del self.open[id]
                self.hear("withdrawn", id=id)

    def _content(self, c):
        if c.get("interrupted"):                    # by the user, which voiceActivity has said already, or by something new from _pass_on()
            self._hush()
            self._spoken()
        if text := (c.get("inputTranscription") or {}).get("text"):
            self.asked += text
            self.hear("heard", text=self.asked.strip(), final=False)
        for part in (c.get("modelTurn") or {}).get("parts") or []:
            if "inlineData" in part:
                self._answers()
                self._sound(self._current(), part["inlineData"]["data"])
        if text := (c.get("outputTranscription") or {}).get("text"):
            self._answers()
            self._words(self._current(), text)
        if c.get("generationComplete") or c.get("turnComplete"):
            self._spoken()
            if not self.talks:                      # else this is the end of the turn that the user talks over
                self._say_heard()
        if c.get("turnComplete") or c.get("waitingForInput"):
            self.in_turn = False
            if c.get("interactionStatus") != "IN_PROGRESS":
                self.due = 0
                self._rest()

    def _answers(self):
        """The model has begun to answer, so the user has finished"""
        if self.item in self.silent or self.talks and not self.asked:        # no, this was on its way when the user began
            return
        if self.talks:                              # what they said is there, only not that this was all
            self._ended()
        self._say_heard()                           # in the chat it stands before the answer
        self.due, self.in_turn = 0, True

    def _current(self):
        if self.item is None:
            self.count += 1
        return "answer-%d" % self.count

    def _say_heard(self):
        text, self.asked = self.asked.strip(), ""
        if text:
            self.hear("heard", text=text, final=True)

    def _cut(self, item, ms, was_silent):
        """Gemini knows only what it has sent, so it is told. It goes on nevertheless, until the user speaks or something new comes. If the user talks over it, it has
        stopped already"""
        if item in self.made and not (was_silent or self.pressed):
            self._send("clientContent", {"turns": [{"role": "user", "parts": [{"text": "(The user has stopped you here, and heard only the first %.1f seconds of this.)" % (ms / 1000)}]}], "turnComplete": False})

    def _hands(self, hands):
        if hands != self.wish.hands:
            self.wish.hands, self.pressed = hands, False
            self.moves = time.monotonic() + 3

    def _open_turn(self):
        self._send("realtimeInput", {"activityStart": {}})

    def _send_sound(self, pcm):
        self._send("realtimeInput", {"audio": {"data": base64.b64encode(pcm).decode(), "mimeType": "audio/pcm;rate=%d" % self.hears_at}})

    def _close_turn(self):
        self._send("realtimeInput", {"activityEnd": {}})

    def _result(self, id, value):
        if id in self.open and id in self.old:
            self._result_as_text(self.open.pop(id), value)
        else:
            super()._result(id, value)

    def _result_as_text(self, tool, value):
        self.news.append("The answer of %s: %s" % (tool, json.dumps(value, ensure_ascii=False)))

    def _pass_on(self):
        if self.waits:                              # the texts come after the answer to these
            self._send("toolResponse", {"functionResponses": [{"id": id, "name": tool, "response": value if isinstance(value, dict) else {"result": value}} for id, tool, value in self.waits]})
            self.waits.clear()
            self.due = time.monotonic() + MUTE
        else:
            self._send("clientContent", {"turns": [{"role": "user", "parts": [{"text": NEWS + "\n".join(self.news)}]}], "turnComplete": True})
            self.news.clear()


def look(place, seconds=2.0):
    """What the server at place.base_url can do, for ollama, lmstudio and local -> {"realtime", "loop"} as in SPEAKERS, both None if it has no speech"""
    until, web = time.monotonic() + seconds, None

    def ask(path):
        """-> (status, JSON) of a GET"""
        web.seconds = max(0.05, until - time.monotonic())
        try:
            r = web.send(url + path)
            return r.status, json.loads(r.read()) if r.status == 200 else None
        except (Refused, ValueError, OSError, http.client.HTTPException):
            return 0, None
        finally:
            web.drop()

    nothing = {"realtime": None, "loop": None}
    try:
        url, web = address(place), Web(place)
        models = [m["id"] for m in ask("/models")[1]["data"]]
    except (Refused, KeyError, TypeError):
        return nothing
    find = lambda words, among: next((m for m in among if re.search(words, m, re.I)), None)
    hears = find(r"whisper|transcri|asr\b|stt|speech.to.text|parakeet|canary|moonshine|sensevoice", models)
    others = [m for m in models if m != hears]
    speaks = find(r"tts|kokoro|piper|orpheus|chatterbox|vibevoice|cosyvoice|text.to.speech|bark\b", others)
    hears = hears if hears and ask("/audio/transcriptions")[0] in (405, 422) else None
    speaks = speaks if speaks and ask("/audio/speech")[0] in (405, 422) else None
    voices = (ask("/audio/voices")[1] or {}) if speaks else {}
    voices = voices.get("voices") if isinstance(voices, dict) else voices
    voices = [v if isinstance(v, str) else v.get("id") or v.get("voice_id") or v.get("name") for v in voices or []]
    live = find(r"realtime|omni|live|moshi", others) or next((m for m in others if m != speaks), None)
    line = websocket.Client()
    try:
        line.connect("%s/realtime?model=%s" % (url.replace("http", "ws", 1), urllib.parse.quote(live or "")), headers(place), until)
        hello = {}
        while live and hello.get("type") != "session.created" and time.monotonic() < until:
            hello = json.loads(line.next(until - time.monotonic()) or "{}")
        session = hello.get("session")              # a server that only writes down what it hears has none, or says so
        live = live if isinstance(session, dict) and session.get("type", "realtime") == "realtime" else None
    except (OSError, websocket.Ended, ValueError):
        live = None
    finally:
        line.release()
    return {"realtime": {"model": live, "voices": voices, "speed": None, "rate": 24000} if live else None,
            "loop": {"hears": hears, "speaks": speaks, "voices": voices, "speed": [0.25, 4] if speaks else None} if hears or speaks else None}


def transcribe(place, pcm, rate, language="", model=None):
    """What was said -> text, empty if nothing. model: for a local server"""
    if len(pcm) < rate // 5:                        # a tenth of a second
        return ""
    who, url, web, first = place.speaker, address(place), Web(place), language.split("-")[0].lower()
    file = io.BytesIO()
    with wave.open(file, "wb") as w:
        w.setnchannels(1)
        w.setsampwidth(2)
        w.setframerate(rate)
        w.writeframes(pcm)
    model, sound = model or SPEAKERS[who]["loop"]["hears"], base64.b64encode(file.getvalue()).decode()
    try:
        if who == "google":                         # it finds out the language by itself, and knows them only with a country
            body = {"model": model, "store": False, "input": [{"type": "audio", "data": sound, "mime_type": "audio/wav"}]}
            said = json.loads(web.ask(url + "/interactions", json.dumps(body).encode()).read())
            return "".join(c.get("text", "") for step in said["steps"] if step["type"] == "model_output" for c in step["content"]).strip()
        if who == "qwen":
            body = {"model": model, "messages": [{"role": "user", "content": [{"type": "input_audio", "input_audio": {"data": "data:audio/wav;base64," + sound}}]}],
                    **({"asr_options": {"language": first}} if first in QWEN else {})}
            return (json.loads(web.ask(url + "/chat/completions", json.dumps(body).encode()).read())["choices"][0]["message"]["content"] or "").strip()
        mark = secrets.token_hex(16)
        fields = [("model", model), *([("languages[]" if who == "openai" else "language", first)] if len(first) == 2 else [])]
        head = "".join('--%s\r\nContent-Disposition: form-data; name="%s"\r\n\r\n%s\r\n' % (mark, *f) for f in fields)
        head += '--%s\r\nContent-Disposition: form-data; name="file"; filename="speech.wav"\r\nContent-Type: audio/wav\r\n\r\n' % mark     # xAI wants the file last
        body = head.encode() + file.getvalue() + b"\r\n--%s--\r\n" % mark.encode()
        path = "/stt" if who == "xai" else "/audio/transcriptions"
        return json.loads(web.ask(url + path, body, "multipart/form-data; boundary=" + mark).read())["text"].strip()
    except (OSError, http.client.HTTPException) as e:
        raise refusal(place, e, True) from None
    except (ValueError, KeyError, IndexError, TypeError, AttributeError):
        raise Refused("not_supported", "%s gave an answer that Hardwire doesn't understand." % name_of(place)) from None
    finally:
        web.drop()


class Reader(Realtime):
    """OpenAI reads aloud only with a live voice. It hears nothing, and forgets each sentence."""
    model = SPEAKERS["openai"]["loop"]["speaks"]

    def _session(self):
        has, pcm = SPEAKERS["openai"]["loop"], {"type": "audio/pcm", "rate": self.speaks_at}
        return {"type": "realtime", "output_modalities": ["audio"], "instructions": READ, "audio": {
            "input": {"turn_detection": None}, "output": {"format": pcm, "voice": self.wish.voice or has["voices"][0], "speed": pace(self.wish.speed, has["speed"])}}}

    def read(self, text):
        self._do(lambda: self._send("response.create", response={"conversation": "none", "output_modalities": ["audio"], "instructions": READ,
                                                                 "input": [{"type": "message", "role": "user", "content": [{"type": "input_text", "text": text}]}]}))

    def stop(self):
        self._do(self._drop)


class Mouth:
    """Text to speech for one call. One say() at a time."""
    speaks_at = 24000                               # samples a second, known with the first piece of say()

    def __init__(self, place, voice=None, speed=1.0, model=None):
        """Doesn't connect yet"""
        has = SPEAKERS.get(place.speaker, {"loop": {"speaks": model, "voices": [], "speed": [0.25, 4]}})["loop"]
        self.place, self.model, self.voice = place, model or has["speaks"], voice or next(iter(has["voices"]), None)
        self.speed = pace(speed, has["speed"]) if has["speed"] else 1.0
        self.web, self.reader, self.is_reading, self.is_saying, self.hushed, self.closed = Web(place), None, False, False, False, False

    def say(self, text):
        """Yield 16-bit PCM as it comes. Ends early after hush()"""
        self.hushed = self.web.stopped = self.closed
        return self._say(text)

    def _say(self, text):
        half, self.is_saying = b"", True            # a piece can end in the middle of a sample
        try:
            for piece in getattr(self, "_" + self.place.speaker, self._local)(text) if text.strip() and not self.hushed else ():
                if self.hushed:
                    return
                piece = half + piece
                size = len(piece) & ~1
                half = piece[size:]
                if size:
                    yield piece[:size]
        except (Refused, OSError, http.client.HTTPException, queue.Empty) as e:
            self.web.drop()
            if not self.hushed:
                raise e if isinstance(e, Refused) else refusal(self.place, TimeoutError() if isinstance(e, queue.Empty) else e, True) from None
        finally:
            self.is_saying = False
            if self.closed:
                self.web.drop()

    def hush(self):
        """End the say() that runs, from another thread"""
        self.hushed = True
        self.web.stop()
        if self.reader:
            self.reader.stop()
            self.heard.put(("hushed", {}))          # so that _openai() doesn't wait any longer

    def close(self):
        """hush(), and let go of the connection"""
        self.closed = True
        self.hush()
        if self.reader:
            self.reader.close()
        if not self.is_saying:                      # else it does that itself
            self.web.drop()

    # how each of them does it, in pieces of any size

    def _openai(self, text):
        while self.reader and (self.is_reading or not self.heard.empty()):          # the rest of a sentence that was cut short, or the connection has ended since
            kind = self.heard.get(timeout=PATIENCE)[0]
            self.is_reading = self.is_reading and kind != "idle"
            self.reader = None if kind == "over" else self.reader
        is_new, is_heard = not self.reader, False
        if is_new:
            self.heard = heard = queue.SimpleQueue()
            self.reader = Reader(self.place, Wish(READ, [], self.voice, self.speed, "hold"), lambda kind, **what: heard.put((kind, what)))
            if self.closed:                         # meanwhile
                self.reader.close()
        self.is_reading = True
        self.reader.read(text)
        while not self.hushed:
            kind, what = self.heard.get(timeout=PATIENCE)
            if kind == "sound":
                is_heard = True
                yield what["pcm"]
            elif kind == "over":
                self.reader, self.is_reading = None, False
                if not (is_new or is_heard or self.closed):         # it was over already, only nobody knew yet
                    yield from self._openai(text)
                    return
                raise what["error"] or OSError("closed")
            elif kind == "idle":
                self.is_reading = False
                return

    def _xai(self, text):
        body = {"text": text, "voice_id": self.voice.lower(), "language": "auto", "output_format": {"codec": "pcm", "sample_rate": self.speaks_at}, "speed": self.speed}
        return self._bytes(self._ask("/tts", body))

    def _google(self, text):
        body = {"model": self.model, "store": False, "stream": True, "input": [{"type": "user_input", "content": [{"type": "text", "text": text}]}],
                "response_format": {"type": "audio", "mime_type": "audio/l16", "sample_rate": self.speaks_at}, "generation_config": {"speech_config": [{"voice": self.voice}]}}
        for e in self._events(self._ask("/interactions", body)):
            if e.get("event_type") == "error":
                raise refusal(self.place, websocket.Ended(400, json.dumps(e)))
            if e.get("event_type") == "step.delta" and e["delta"].get("type") == "audio":
                yield base64.b64decode(e["delta"]["data"])

    def _qwen(self, text):
        for part in textwrap.wrap(text, 600):       # it takes no more at once
            body = {"model": self.model, "input": {"text": part, "voice": self.voice, "language_type": "Auto"}}
            for e in self._events(self._ask("/api/v1/services/aigc/multimodal-generation/generation", body, **{"X-DashScope-SSE": "enable"})):
                if e.get("code"):
                    raise refusal(self.place, websocket.Ended(400, json.dumps(e)))
                # the last one has the address of the whole in a file. Nothing that comes in an answer is ever fetched
                yield base64.b64decode(((e.get("output") or {}).get("audio") or {}).get("data") or "")

    def _local(self, text):
        r = self._ask("/audio/speech", {"model": self.model, "input": text, "response_format": "wav", "speed": self.speed, **({"voice": self.voice} if self.voice else {})})
        kind, channels, bits, name = 0, 1, 0, b""
        if r.read(12)[:4] == b"RIFF":
            while name != b"data" and len(head := r.read(8)) == 8:         # its size is nonsense if the sound is still being made
                name, size = struct.unpack("<4sI", head)
                if name == b"fmt ":
                    kind, channels, self.speaks_at, _, _, bits = struct.unpack_from("<HHIIHH", r.read(size))
                elif name != b"data":
                    r.read(size + size % 2)
        if name != b"data" or kind not in (1, 0xFFFE) or bits != 16 or channels != 1:
            raise Refused("not_supported", "%s speaks in a form that Hardwire can't play. It takes WAV with 16 bits and one channel." % name_of(self.place))
        yield from self._bytes(r)

    def _ask(self, path, body, **more):
        url = address(self.place)
        return self.web.ask(urllib.parse.urljoin(url, path) if path.startswith("/api/") else url + path, json.dumps(body).encode(), **more)

    def _bytes(self, r):
        while piece := r.read1(16384):
            yield piece

    def _events(self, r):
        for line in r:
            if line.startswith(b"data:") and b"{" in line:
                yield json.loads(line[5:])


# Markdown, as far as it matters for reading aloud
SPAN = re.compile(r"(`+)(?P<code>.+?)(?<!`)\1(?!`)|(?P<picture>!\[[^\]\n]*\]\([^)\n]*\))|\[(?P<link>[^\]\n]*)\](?:\([^)\n]*\)|\[[^\]\n]*\])|(?P<json>\{[^{}]*\})"
                  r"|(?P<url><?(?:https?://|www\.)[^\s<>)\]]*[^\s<>)\].,;:!?'\"*_]>?(?=[)\].,;:!?'\"*_]*\s))", re.S)
UNFINISHED = re.compile(r"`|\{|!?\[[^\]\n]*(?:\](?:\([^)\n]*)?)?$")
STOP = re.compile(r"[.!?\u2026]+[\"'\u201c\u201d\u2019\u00bb)\]*_]*(?=\n|\s+(?P<next>\S))|[\u3002\uff01\uff1f]+[\u201d\u2019\u300d\u300f\uff09]*")
SHORT = re.compile(r"(?:^|[\s(])(?:[^\W\d_]|\w\.\w|approx|resp|incl|etc|vs|nr|fig|dr|mr|mrs|ms|st|bzw|ca|ggf|usw)\.$", re.I)          # no sentence ends here
PATH = re.compile(r"(?<![\w/\\.~-])(?:[A-Za-z]:[\\/]|~?/|\.{1,2}/|(?=(?:[\w.-]+[/\\])+[\w-]*\.[A-Za-z]\w{0,5}\b)|(?=[a-z_]{2,}/[a-z_]{2,}/[a-z_]{2,}))(?:[\w.+-]+[/\\])*(?P<last>[\w+-][\w.+-]*)?[/\\]?")
LINE = re.compile(r"[ \t]*(?:>[ \t]?)*[ \t]*(?:(?P<entry>(?:[-*+\u2022]|\d{1,3}[.)])[ \t]+(?:\[[ xX]\][ \t]+)?|#{1,6}[ \t]+)|(?P<fence>`{3,}|~{3,})|(?P<rule>(?:[-*_=][ \t]*){3,}$)|(?P<eyes>\||[{]|\[(?:[\s\d\"{\[-]|$)))?")


class Aloud:
    """What can be read aloud of an answer in Markdown that comes in pieces. Code, tables, JSON and addresses are for the eyes and are left out;
    of a link its text stays, of a path its last part, and of a list its entries, each as a sentence."""

    def __init__(self, longest=900):
        """longest: characters until the rest is left out, at the end of a sentence. The whole answer is in the chat"""
        self.longest = longest
        self._reset()

    def _reset(self):
        self.line, self.text, self.given = "", "", 0          # the line that isn't clear yet; the paragraph that isn't said yet; characters given out
        self.fence, self.depth, self.is_inside, self.is_entry, self.is_full = None, 0, False, False, False       # depth: of brackets in JSON

    def feed(self, text):
        """-> the sentences that are complete now"""
        self.line += text
        said = []
        while self.line:
            line, end, rest = self.line.partition("\n")
            if not self.is_inside:
                start = self._start(line, bool(end), said)
                if start is None:                   # the next piece will tell
                    break
                if start < 0:                       # a line for the eyes
                    self.line = rest
                    continue
                line, self.is_inside = line[start:], True
            self.text += line + end
            self.line = rest
            if end:
                self.is_inside = False
            said += self._sentences(bool(end) and self.is_entry)
        return said

    def end(self):
        """The answer is complete, or a tool comes in between -> what is left. After this a new one begins"""
        said = self.feed("\n") + self._sentences(True)
        self._reset()
        return said

    def _start(self, line, is_whole, said):
        """What kind of line this is -> where its text begins, -1 if it has none, None if that isn't certain yet"""
        if self.fence:
            if is_whole and re.fullmatch(r"[ \t>]*%s{%d,}[ \t\r]*" % (self.fence[0], len(self.fence)), line):
                self.fence = None
            return -1 if is_whole else None
        if self.depth > 0:
            self.depth += len(re.findall(r"[{\[]", line)) - len(re.findall(r"[}\]]", line)) if is_whole else 0
            return -1 if is_whole else None
        if not is_whole and re.fullmatch(r"[\s>]*(?:[-*+_=\u2022`~#\s]+|\d{1,3}[.)]?\s*|\[.?.?\]?\s*|[-*+]\s+\[.?\]?\s*)?", line):
            return None
        m = LINE.match(line)
        if not is_whole and (m["fence"] or m["eyes"]):
            return None
        if any(m.groups()) or not line.strip() or self.is_entry:
            said += self._sentences(True)           # what came before has ended
        self.is_entry = bool(m["entry"])
        if m["fence"]:
            self.fence = m["fence"]
        elif m["eyes"] and m["eyes"] != "|":
            self.depth = len(re.findall(r"[{\[]", line)) - len(re.findall(r"[}\]]", line))
        elif m["entry"] or line.strip() and not m["rule"] and not m["eyes"]:
            return m.end()
        return -1

    def _sentences(self, is_end):
        """Take the sentences out of self.text that are complete, or with is_end all of it"""
        text = SPAN.sub(lambda m: self._code(m["code"]) if m["code"] else m["link"] or "", self.text)
        limit = UNFINISHED.search(text)
        whole = len(text) if is_end or not limit else limit.start()
        said, at = [], 0
        for m in STOP.finditer(text):
            if m.end() > whole:
                break
            if not SHORT.search(text[at:m.end()]) and not (m["next"] or "").islower():
                said.append(text[at:m.end()])
                at = m.end()
        self.text = text[at:]
        if is_end:
            said.append(self.text)
            self.text = ""
        return [s for s in map(self._plain, said) if s and self._fits(s)]

    def _fits(self, sentence):
        self.is_full = self.is_full or 0 < self.given and self.given + len(sentence) > self.longest
        self.given += len(sentence)
        return not self.is_full

    def _code(self, code):
        """A name or a value in a sentence can be said, a piece of a program can't"""
        code = code.strip()
        return re.sub(r"\(\)$", "", code) if len(code) <= 40 and re.fullmatch(r"[\w .:/\\~+%#\u00b0\u03a9\u00b5-]+(?:\(\))?", code) and "://" not in code else ""

    def _plain(self, text):
        if re.search(r"\S[ \t]+\|[ \t]+\S", text):          # a table without a line at its left side
            return ""
        text = PATH.sub(lambda m: m["last"] or m[0], re.sub(r"</?[A-Za-z][^>\n]*>|\[![A-Z]+\]|[\U0001F000-\U0001FAFF\u2600-\u27BF\uFE0F]", "", text))
        text = " ".join(re.sub(r"\*+(?=\S)|(?<=\S)\*+|~~|(?<!\w)_+(?=\S)|(?<=\S)_+(?!\w)|`", "", text).split())
        text = re.sub(r"\(\s*\)|\s+(?=[.,;:!?](?:\s|$))", "", text).rstrip(" :;,")
        return "" if not re.search(r"\w", text) else text if re.search(r"[.!?\u2026\u3002\uff01\uff1f][\"'\u201d\u2019\u00bb)]*$", text) else text + "."
