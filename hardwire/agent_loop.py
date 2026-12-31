"""Hardwire's own agent, for API keys and local models. It is a program that speaks ACP on stdin and stdout, as the CLIs do.

    agent_loop.py PROVIDER        started by Hardwire; the key and the address come in the environment

The loop: send the conversation to the model, pass on the answer as it comes, run the tools the model asks for, send their
results. When the model asks for none, the turn is over. This agent has no shell. It reads and writes files only in the project
folder, and also reads what the user has attached.

It imports nothing else of Hardwire, so it runs in any folder.

Copyright (c) 2026 Keven Crick. SPDX-License-Identifier: MIT"""
from __future__ import annotations

import base64
import contextlib
import dataclasses
import http.client
import json
import os
import pathlib
import re
import secrets
import socket
import sys
import tempfile
import threading
import traceback
import urllib.parse
import urllib.request

VERSION = pathlib.Path(__file__).with_name("__init__.py").read_text(encoding="utf-8").rsplit('"', 2)[1]        # read, because a program of its own can't import it
PROVIDER = sys.argv[1]
KEY, URL = os.environ.pop("HARDWIRE_KEY", ""), os.environ.pop("HARDWIRE_URL", "")
HISTORY, MEDIA = pathlib.Path(os.environ["HARDWIRE_HISTORY"]), pathlib.Path(os.environ["HARDWIRE_MEDIA"]).resolve()
SYSTEM = """You write firmware for microcontroller boards. read_file, write_file and edit_file work on the project folder. There is no shell. \
Go on until the task is done, then say briefly what you did and what you saw. If something did not work, say so."""
SHORTEN = """This conversation is getting too long, so it will go on with only your summary of it. Write that summary now, for \
yourself: what the user wants, in the user's words; what is done, with paths, pins, ids and results; what is left; what did not \
work and why. Use no tools."""
GO_ON = "(Your answer was broken off. Go on exactly where it stopped, without repeating anything.)"
LONGEST_ANSWER, FULL = 32000, 0.8                   # tokens; the part of the model's window that may be used before the conversation is shortened
MOST_LINES, MOST_TEXT = 500, 24000                  # of a file in one go
FILES = [
    {"name": "read_file", "description": "Read a text file of the project, or list a folder. A long file comes in parts.",
     "inputSchema": {"type": "object", "required": ["path"], "properties": {"path": {"type": "string", "description": "relative to the project folder; . is the folder itself"}, "from_line": {"type": "integer", "description": "default 1"}}}},
    {"name": "write_file", "description": "Write a whole file in the project folder. Folders that are missing are made.",
     "inputSchema": {"type": "object", "required": ["path", "content"], "properties": {"path": {"type": "string"}, "content": {"type": "string"}}}},
    {"name": "edit_file", "description": "Replace a piece of a file. old has to be in the file exactly once.",
     "inputSchema": {"type": "object", "required": ["path", "old", "new"], "properties": {"path": {"type": "string"}, "old": {"type": "string"}, "new": {"type": "string"}}}},
]


class Stopped(Exception):
    pass


class Wrong(Exception):
    def __init__(self, message, code=-32603):
        super().__init__(message)
        self.code = code


@dataclasses.dataclass
class Model:
    id: str
    name: str
    size: int | None = None                         # tokens it can hold
    efforts: list = dataclasses.field(default_factory=list)
    sees: bool = False                              # pictures
    reads: bool = False                             # PDF files
    thinks: bool = False                            # Anthropic: accepts adaptive thinking
    most: int = LONGEST_ANSWER


@dataclasses.dataclass
class Answer:
    items: list                                     # for the history, in the provider's own format
    calls: list                                     # [{id, name, arguments: text}]
    reason: str                                     # end, length or refusal
    used: int | None


# HTTP that the user can stop at any moment

class Http:
    def __init__(self, note):
        self.note, self.sock, self.stopped = note, None, threading.Event()

    def stop(self):
        self.stopped.set()
        with contextlib.suppress(OSError, AttributeError):
            self.sock.shutdown(socket.SHUT_RDWR)
            if os.name == "nt":                     # there, a thread that waits for an answer wakes up only when the socket is gone
                socket.close(self.sock.detach())

    def open(self, method, url, headers, body=None):
        u = urllib.parse.urlsplit(url)
        make = http.client.HTTPSConnection if u.scheme == "https" else http.client.HTTPConnection
        here = u.hostname in ("127.0.0.1", "localhost", "::1") or urllib.request.proxy_bypass(u.hostname)
        proxy = None if here else urllib.request.getproxies().get(u.scheme)
        try:
            if proxy:
                p = urllib.parse.urlsplit(proxy)
                c = make(p.hostname, p.port, timeout=900)
                c.set_tunnel(u.hostname, u.port)
            else:
                c = make(u.hostname, u.port, timeout=900)       # a local model can read a long text for minutes before it says anything
            c.connect()
            self.sock = c.sock
            if self.stopped.is_set():
                raise Stopped
            c.request(method, u.path + ("?" + u.query if u.query else ""), None if body is None else json.dumps(body).encode(), {"Content-Type": "application/json", **headers})
            return c.getresponse()
        except (OSError, http.client.HTTPException) as e:
            if self.stopped.is_set():
                raise Stopped
            raise Wrong("Can't reach %s: %s" % (u.netloc, e))

    def get(self, method, url, headers, body=None):
        """-> the JSON of an answer that comes in one piece"""
        r = self.open(method, url, headers, body)
        try:
            data = r.read()
        except (OSError, http.client.HTTPException) as e:
            raise Stopped if self.stopped.is_set() else Wrong("The connection broke: %s" % e)
        if r.status >= 400:
            raise refusal(r.status, data)
        return json.loads(data)

    def events(self, url, headers, body):
        """Yield the JSON of each server-sent event. If the provider says when to come back, wait that long and ask again."""
        while True:
            r = self.open("POST", url, headers, body)
            later = r.getheader("retry-after") or ""
            if r.status not in (429, 503, 529) or not later.isdigit() or int(later) > 120:
                break
            self.note("The provider asks to wait %s seconds.\n" % later)
            if self.stopped.wait(int(later)):
                raise Stopped
        if r.status >= 400:
            raise refusal(r.status, r.read())
        data = []
        try:
            for line in (raw.decode("utf-8", "replace").rstrip("\r\n") for raw in r):
                if line.startswith("data:"):
                    data.append(line[5:].removeprefix(" "))
                elif not line and data:
                    text, data = "\n".join(data), []
                    if text == "[DONE]":
                        return
                    yield json.loads(text)
        except (OSError, http.client.HTTPException) as e:
            if not self.stopped.is_set():
                raise Wrong("The connection to the model broke: %s" % e)
        if self.stopped.is_set():
            raise Stopped


def refusal(status, data):
    text = data.decode("utf-8", "replace")
    with contextlib.suppress(ValueError, AttributeError):
        said = json.loads(text)
        said = said[0] if isinstance(said, list) and said else said
        error = said.get("error", said)
        text = error.get("message") or text if isinstance(error, dict) else str(error)
    if KEY:                                         # some servers repeat the key that they refuse
        text = text.replace(KEY, "(hidden)")
    if status in (401, 403):
        return Wrong("The provider did not accept the API key: %s" % text[:600], -32000 if not KEY else -32603)
    return Wrong("The provider answered %d: %s" % (status, text[:1500]))


def parse(arguments):
    """-> (the arguments of a tool call as a dict or None, what is wrong with them)"""
    try:
        value = json.loads(arguments or "{}")
    except json.JSONDecodeError as e:
        return None, "The arguments are not valid JSON. %s, right after: %s" % (e.msg, arguments[max(0, e.pos - 60):e.pos])
    return (value, None) if isinstance(value, dict) else (None, "The arguments are not a JSON object.")


def join(history, message):
    """-> the history with this message of the user. After another one of role user, such as Anthropic's tool results or a picture from a tool, it becomes a part of that,
    because some models want user and assistant to take turns. The content is a list of parts, but in Chat Completions it can also be a text."""
    last = history[-1] if history else {}
    if last.get("role") != "user":
        return [*history, message]
    both = [last["content"], message["content"]]
    if all(isinstance(c, str) for c in both):
        content = "\n\n".join(both)
    else:
        content = [part for c in both for part in ([{"type": "text", "text": c}] if isinstance(c, str) else c)]
    return [*history[:-1], {**last, "content": content}]


# The three formats. Each has models(), user(blocks), results(done), said(text) and stream(). stream yields ("text" | "thought", piece),
# and ("call", "") once the model begins to call a tool, and returns an Answer. blocks are dicts: {text}, {picture, mime} or {pdf, name}, with the bytes in base64.

class Completions:
    """Chat Completions: local servers, Google, OpenRouter, DeepSeek and Qwen."""

    def __init__(self, http, url, headers):
        self.http, self.url, self.headers = http, url.rstrip("/"), headers

    def models(self):
        if PROVIDER == "google":
            return google_models(self.http)
        if PROVIDER == "openrouter":
            return openrouter_models(self.http, self.url, self.headers)
        if PROVIDER in ("deepseek", "qwen"):
            return compatible_models(self.http, self.url, self.headers)
        return local_models(self.http, self.url, self.headers)

    def user(self, blocks, model):
        parts = [{"type": "image_url", "image_url": {"url": "data:%s;base64,%s" % (b["mime"], b["picture"])}} if "picture" in b and model.sees else {"type": "text", "text": words(b)} for b in blocks]
        plain = all(p["type"] == "text" for p in parts)
        return {"role": "user", "content": "\n\n".join(p["text"] for p in parts) if plain else parts}

    def said(self, text):
        return {"role": "assistant", "content": text}

    def results(self, done, model):
        items = [{"role": "tool", "tool_call_id": call["id"], "content": text + ("\n(This model can't see the picture.)" if pictures and not model.sees else "")} for call, text, pictures, _ in done]
        shown = [p for _, _, pictures, _ in done for p in pictures]
        return items + ([self.user([{"text": "From the tool:"}, *shown], model)] if shown and model.sees else [])

    def stream(self, model, effort, tools, history, session):
        body = {"model": model.id, "messages": [{"role": "system", "content": SYSTEM}, *history], "stream": True, "stream_options": {"include_usage": True},
                "tools": [{"type": "function", "function": {"name": t["name"], "description": t["description"], "parameters": t["inputSchema"]}} for t in tools]}
        if effort:
            body["reasoning_effort"] = effort
        text, thought, field, details, calls, reason, used = "", "", None, [], [], None, None
        for e in self.http.events(self.url + "/chat/completions", self.headers, body):
            if e.get("error"):
                raise refusal(500, json.dumps(e).encode())
            if e.get("usage"):
                used = (e["usage"].get("prompt_tokens") or 0) + (e["usage"].get("completion_tokens") or 0)
            for choice in e.get("choices") or []:
                new, reason = choice.get("delta") or {}, choice.get("finish_reason") or reason
                for name in ("reasoning_content", "reasoning"):
                    if isinstance(new.get(name), str) and new[name]:
                        field, thought = name, thought + new[name]
                        yield "thought", new[name]
                        break
                for piece in new.get("reasoning_details") or []:
                    self._think(details, piece)
                if new.get("content"):
                    text += new["content"]
                    yield "text", new["content"]
                for piece in new.get("tool_calls") or []:
                    self._add(calls, piece)
                    yield "call", ""
        if reason is None:
            raise Wrong("The answer of the model broke off.")
        item = {"role": "assistant", "content": text or (None if calls else "")}
        if calls:
            item["tool_calls"] = [{k: v for k, v in c.items() if k != "index"} for c in calls]
        if details:                                 # models that think between tool calls want to see their thoughts again
            item["reasoning_details"] = details
        elif thought and PROVIDER != "google":
            item[field] = thought
        return Answer([item], [{"id": c["id"], "name": c["function"]["name"], "arguments": c["function"]["arguments"]} for c in calls], {"length": "length", "content_filter": "refusal"}.get(reason, "end"), used)

    @staticmethod
    def _think(details, piece):
        """OpenRouter's form for thoughts, also in pieces. Some models only take theirs back unchanged, with the signature that comes last."""
        last = details[-1] if details else {}
        if (last.get("type"), last.get("index")) != (piece.get("type"), piece.get("index")):
            details.append(dict(piece))
            return
        for name, value in piece.items():
            if name in ("text", "summary", "data"):
                last[name] = (last.get(name) or "") + (value or "")
            elif value is not None:
                last[name] = value

    @staticmethod
    def _add(calls, piece):
        """A call comes in pieces with the same index. Other fields, such as Google's signatures, are kept as they are."""
        call = next((c for c in calls if c["index"] == piece.get("index", 0) and piece.get("id") in (None, "", c["id"])), None)
        if call is None:
            call = {"index": piece.get("index", 0), "id": piece.get("id") or "call_" + secrets.token_hex(8), "type": "function", "function": {"name": "", "arguments": ""}}
            calls.append(call)
        for name, value in (piece.get("function") or {}).items():
            call["function"][name] = (call["function"].get(name) or "") + (value or "")
        call.update({k: v for k, v in piece.items() if k not in ("index", "id", "type", "function")})


class Responses:
    """The Responses API: OpenAI and xAI. Nothing is stored there; the encrypted reasoning travels with the history."""

    def __init__(self, http, url, headers):
        self.http, self.url, self.headers = http, url, headers

    def models(self):
        rows = self.http.get("GET", self.url + "/models", self.headers)["data"]
        if PROVIDER == "xai":
            sees = {m["id"] for m in self.http.get("GET", self.url + "/language-models", self.headers)["models"] if "image" in m.get("input_modalities", [])}
            rows = [m for m in rows if not re.search("imagine|image|video|embed|voice|tts|stt", m["id"])]
            return [Model(m["id"], m["id"], m.get("context_length"), (m.get("capabilities") or {}).get("reasoning_effort") or [], m["id"] in sees) for m in rows]
        # The list has only names. These sizes and efforts are what OpenAI's pages say for all models from 5.5 on.
        fits = {m["id"]: re.fullmatch(r"gpt-(\d+(?:\.\d+)?)(-(?!audio|image|realtime|transcribe|tts|search|instruct)[a-z]+)?", m["id"]) for m in rows}
        rows = sorted((m for m in rows if fits[m["id"]] and float(fits[m["id"]][1]) >= 5.5), key=lambda m: -m.get("created", 0))
        return [Model(m["id"], m["id"].upper().replace("GPT-", "GPT ", 1).title().replace("Gpt", "GPT").replace("-", " "), 1050000, ["low", "medium", "high", "xhigh"], True, True) for m in rows]

    def user(self, blocks, model):
        def part(b):
            if "picture" in b and model.sees:
                return {"type": "input_image", "image_url": "data:%s;base64,%s" % (b["mime"], b["picture"])}
            if "pdf" in b and model.reads:
                return {"type": "input_file", "filename": b["name"], "file_data": "data:application/pdf;base64," + b["pdf"]}
            return {"type": "input_text", "text": words(b)}
        return {"type": "message", "role": "user", "content": [part(b) for b in blocks]}

    def said(self, text):
        return {"type": "message", "role": "assistant", "content": [{"type": "output_text", "text": text}]}

    def results(self, done, model):
        items = [{"type": "function_call_output", "call_id": call["id"], "output": text} for call, text, _, _ in done]
        shown = [p for _, _, pictures, _ in done for p in pictures]
        return items + ([self.user([{"text": "From the tool:"}, *shown], model)] if shown else [])

    def stream(self, model, effort, tools, history, session):
        body = {"model": model.id, "instructions": SYSTEM, "input": history, "stream": True, "store": False, "include": ["reasoning.encrypted_content"], "prompt_cache_key": session,
                "tools": [{"type": "function", "name": t["name"], "description": t["description"], "parameters": t["inputSchema"], "strict": False} for t in tools]}
        if effort:
            body["reasoning"] = {"effort": effort}
        items, end = [], None
        for e in self.http.events(self.url + "/responses", self.headers, body):
            kind = e.get("type")
            if kind == "response.output_text.delta":
                yield "text", e["delta"]
            elif kind in ("response.reasoning_summary_text.delta", "response.reasoning_text.delta"):
                yield "thought", e["delta"]
            elif kind == "response.output_item.added" and e["item"]["type"] == "function_call":
                yield "call", ""
            elif kind == "response.output_item.done":
                items.append(e["item"])
            elif kind in ("response.completed", "response.incomplete"):
                end = e["response"]
                break
            elif kind in ("response.failed", "error"):
                raise refusal(500, json.dumps(e.get("response") or e).encode())
        if end is None:
            raise Wrong("The answer of the model broke off.")
        why = (end.get("incomplete_details") or {}).get("reason")
        return Answer(items, [{"id": i["call_id"], "name": i["name"], "arguments": i["arguments"]} for i in items if i["type"] == "function_call"],
                      {None: "end", "content_filter": "refusal"}.get(why, "length"), (end.get("usage") or {}).get("total_tokens"))


class Messages:
    """Anthropic's Messages API. The conversation is cached there, so a long one costs a tenth when it is sent again."""

    def __init__(self, http, url, headers):
        self.http, self.url, self.headers = http, url, headers

    def models(self):
        found = []
        for m in self.http.get("GET", self.url + "/models?limit=100", self.headers)["data"]:
            can = m.get("capabilities") or {}
            yes = lambda *path: bool(dig(can, *path, "supported"))
            found.append(Model(m["id"], m.get("display_name") or m["id"], m.get("max_input_tokens"), [e for e in ("low", "medium", "high", "xhigh", "max") if yes("effort", e)],
                               yes("image_input"), yes("pdf_input"), yes("thinking", "types", "adaptive"), min(m.get("max_tokens") or LONGEST_ANSWER, LONGEST_ANSWER)))
        return found

    def user(self, blocks, model):
        def part(b):
            if "picture" in b and model.sees:
                return {"type": "image", "source": {"type": "base64", "media_type": b["mime"], "data": b["picture"]}}
            if "pdf" in b and model.reads:
                return {"type": "document", "title": b["name"], "source": {"type": "base64", "media_type": "application/pdf", "data": b["pdf"]}}
            return {"type": "text", "text": words(b)}
        return {"role": "user", "content": [part(b) for b in blocks]}

    def said(self, text):
        return {"role": "assistant", "content": [{"type": "text", "text": text}]}

    def results(self, done, model):
        return [{"role": "user", "content": [{"type": "tool_result", "tool_use_id": call["id"], "is_error": failed, "content": self.user([{"text": text}, *pictures], model)["content"]}
                                             for call, text, pictures, failed in done]}]

    def stream(self, model, effort, tools, history, session):
        body = {"model": model.id, "max_tokens": model.most, "system": SYSTEM, "messages": history, "stream": True, "cache_control": {"type": "ephemeral"},
                "tools": [{"name": t["name"], "description": t["description"], "input_schema": t["inputSchema"]} for t in tools]}
        if model.thinks:
            body["thinking"] = {"type": "adaptive", "display": "summarized"}
        if effort:
            body["output_config"] = {"effort": effort}
        blocks, inputs, reason, usage = {}, {}, None, {}
        for e in self.http.events(self.url + "/messages", self.headers, body):
            kind = e.get("type")
            if kind == "message_start":
                usage.update(e["message"].get("usage") or {})
            elif kind == "content_block_start":
                blocks[e["index"]] = dict(e["content_block"])
                if e["content_block"]["type"] == "tool_use":
                    yield "call", ""
            elif kind == "content_block_delta":
                block, new = blocks[e["index"]], e["delta"]
                if new["type"] == "text_delta":
                    block["text"] += new["text"]
                    yield "text", new["text"]
                elif new["type"] == "thinking_delta":
                    block["thinking"] += new["thinking"]
                    yield "thought", new["thinking"]
                elif new["type"] == "signature_delta":
                    block["signature"] = block.get("signature", "") + new["signature"]
                elif new["type"] == "input_json_delta":
                    inputs[e["index"]] = inputs.get(e["index"], "") + new["partial_json"]
            elif kind == "message_delta":
                reason = e["delta"].get("stop_reason") or reason
                usage.update(e.get("usage") or {})
            elif kind == "message_stop":
                break
            elif kind == "error":
                raise refusal(500, json.dumps(e).encode())
        if reason is None:
            raise Wrong("The answer of the model broke off.")
        calls = []
        for i, block in blocks.items():
            if block["type"] == "tool_use":
                calls.append({"id": block["id"], "name": block["name"], "arguments": inputs.get(i, "")})
                block["input"] = parse(inputs.get(i, ""))[0] or {}
        content = [b for b in blocks.values() if b["type"] != "text" or b["text"].strip()]      # empty text blocks are not accepted back
        used = sum(usage.get(k) or 0 for k in ("input_tokens", "cache_read_input_tokens", "cache_creation_input_tokens", "output_tokens"))
        return Answer([{"role": "assistant", "content": content}] if content else [], calls if reason == "tool_use" else [], {"end_turn": "end", "tool_use": "end", "stop_sequence": "end", "refusal": "refusal"}.get(reason, "length"), used)


def dig(value, *path):
    for name in path:
        value = value.get(name) if isinstance(value, dict) else None
    return value


def words(block):
    """A block for a model that takes only text."""
    return block.get("text") or "(%s, which this model can't open)" % ("A picture" if "picture" in block else "The PDF file " + block["name"])


def google_models(http):
    rows = http.get("GET", (URL or "https://generativelanguage.googleapis.com/v1beta/openai").removesuffix("/openai") + "/models?pageSize=1000", {"x-goog-api-key": KEY})["models"]
    odd = re.compile(r"embed|image|tts|audio|live|robotics|computer|video|-\d{3}$|\d-\d{2}(-\d{4})?$")
    rows = [m for m in rows if m["name"].startswith("models/gemini-") and "generateContent" in m.get("supportedGenerationMethods", []) and not odd.search(m["name"])]
    return [Model(m["name"].removeprefix("models/"), m.get("displayName") or m["name"], m.get("inputTokenLimit"), ["low", "medium", "high"] if m.get("thinking") else [], True) for m in rows]


def openrouter_models(http, url, headers):
    """Its list is for everybody, so whether the key is right shows only in a look at the key itself. The models that cost nothing come first, then the newest."""
    http.get("GET", url + "/key", headers)
    rows = [m for m in http.get("GET", url + "/models", headers)["data"] if "tools" in (m.get("supported_parameters") or [])]
    rows.sort(key=lambda m: (not m["id"].endswith(":free"), -(m.get("created") or 0)))
    efforts = lambda m: [e for e in ("none", "minimal", "low", "medium", "high", "xhigh", "max") if e in (dig(m, "reasoning", "supported_efforts") or [])]
    return [Model(m["id"], m["name"], m.get("context_length"), efforts(m), "image" in (dig(m, "architecture", "input_modalities") or [])) for m in rows]


def compatible_models(http, url, headers):
    """OpenAI-compatible cloud APIs (DeepSeek, Qwen/Bailian): list models via /models and skip non-tool media or embedding entries."""
    odd = re.compile(r"embed|rerank|image|video|audio|voice|tts|stt|asr|ocr|wanx|wan2|flux|diffusion|paraformer|sambert|qwen-mt|imagine", re.I)
    found = []
    for m in http.get("GET", url + "/models", headers).get("data") or []:
        mid = m.get("id") or ""
        if not mid or m.get("type") == "embeddings" or odd.search(mid):
            continue
        if "supported_parameters" in m and "tools" not in (m.get("supported_parameters") or []):
            continue
        size = m.get("context_length") or m.get("max_context_length") or m.get("max_model_len") or (128000 if PROVIDER == "deepseek" else None)
        efforts = m.get("supported_reasoning_efforts") or m.get("reasoning_efforts") or []
        sees = "image" in (m.get("input_modalities") or []) or m.get("type") == "vlm" or bool(re.search(r"(?:^|-)vl(?:-|$)", mid, re.I))
        found.append(Model(mid, m.get("name") or mid, size, efforts, sees))
    return found


def local_models(http, url, headers):
    """Every server lists its models at /models, but each says how much they can hold in its own way."""
    root, found = url.removesuffix("/v1"), []
    more = {m["id"]: m for m in http.get("GET", root + "/api/v0/models", headers)["data"]} if PROVIDER == "lmstudio" else {}
    for m in http.get("GET", url + "/models", headers).get("data") or []:
        m = {**m, **more.get(m["id"], {})}
        size = m.get("loaded_context_length") or m.get("max_context_length") or m.get("context_length") or m.get("max_model_len") or dig(m, "meta", "n_ctx") or dig(m, "meta", "n_ctx_train")
        efforts, sees = m.get("supported_reasoning_efforts") or m.get("reasoning_efforts") or [], "image" in (m.get("input_modalities") or []) or m.get("type") == "vlm"
        if PROVIDER == "ollama":
            about = http.get("POST", root + "/api/show", headers, {"model": m["id"]})
            can, think = about.get("capabilities") or [], about.get("thinking")
            if "tools" not in can:
                continue
            efforts, sees = ["none", "low", "medium", "high"] if "thinking" in can else [], "vision" in can
            if think:                               # newer versions say what a model really has: levels with a name, or only on and off
                names = [v for v in think["values"] if isinstance(v, str)]
                efforts = ["none"] * (False in think["values"]) + (names or ["high"] * (think["default"] is False))
            size = about.get("serving_context_length") or next((v for k, v in (about.get("model_info") or {}).items() if k.endswith(".context_length")), None)
        if m.get("type") != "embeddings":
            found.append(Model(m["id"], m["id"], size, efforts, sees))
    return found


def provider(http):
    bearer = {"Authorization": "Bearer " + KEY} if KEY else {}
    if PROVIDER == "anthropic":
        return Messages(http, URL or "https://api.anthropic.com/v1", {"x-api-key": KEY, "anthropic-version": "2026-10-21"})
    if PROVIDER == "openai":
        return Responses(http, URL or "https://api.openai.com/v1", bearer)
    if PROVIDER == "xai":
        return Responses(http, URL or "https://api.grok.com/v1", bearer)
    if PROVIDER == "google":
        return Completions(http, URL or "https://generativelanguage.googleapis.com/v1beta/openai", bearer)
    if PROVIDER == "openrouter":                    # it asks which app is calling
        return Completions(http, URL or "https://openrouter.ai/api/v1", {**bearer, "HTTP-Referer": "https://github.com/Keven-Crick/hardwire", "X-OpenRouter-Title": "Hardwire"})
    if PROVIDER == "deepseek":
        return Completions(http, URL or "https://api.deepseek.com/v1", bearer)
    if PROVIDER == "qwen":
        return Completions(http, URL or "https://dashscope.aliyuncs.com/compatible-mode/v1", bearer)
    return Completions(http, URL, bearer)           # a server of the user, and never another one


# the conversation

class Session:
    def __init__(self, params, id=None):
        self.id, self.cwd, self.http, self.count, self.warned = id or secrets.token_hex(16), pathlib.Path(params["cwd"]).resolve(), Http(self.thought), 0, False
        self.lock, self.inbox, self.open, self.writing = threading.Lock(), {}, False, False        # inbox: number of the question -> message for this turn
        self.server = next((s for s in params.get("mcpServers") or [] if s.get("type") == "http"), None)
        self.wire = provider(self.http)
        self.models = self.wire.models()
        if not self.models:
            raise Wrong("%s has no model that can use tools." % PROVIDER)
        self.model, self.effort, self.history, self.used, self.tools = self.models[0], "default", [], None, FILES
        if self.server:
            self.tools = [*self.mcp("tools/list", {})["tools"], *FILES]

    def options(self):
        rows = [{"id": "model", "name": "Model", "category": "model", "type": "select", "currentValue": self.model.id, "options": [{"value": m.id, "name": m.name} for m in self.models]}]
        if self.model.efforts:
            rows.append({"id": "effort", "name": "Effort", "category": "thought_level", "type": "select", "currentValue": self.effort,
                         "options": [{"value": "default", "name": "Default"}, *({"value": e, "name": e.capitalize()} for e in self.model.efforts)]})
        return rows

    def choose(self, id, value):
        if id == "model" and value in [m.id for m in self.models]:
            self.model = next(m for m in self.models if m.id == value)
            self.effort = self.effort if self.effort in self.model.efforts else "default"
        elif id == "effort" and value in ["default", *self.model.efforts]:
            self.effort = value
        else:
            raise Wrong("There is no %s %r." % (id, value), -32602)

    def update(self, **what):
        send({"method": "session/update", "params": {"sessionId": self.id, "update": what}})

    def thought(self, text):
        self.update(sessionUpdate="agent_thought_chunk", content={"type": "text", "text": text})

    def mcp(self, method, params):
        headers = {h["name"]: h["value"] for h in self.server.get("headers") or []}
        answer = self.http.get("POST", self.server["url"], {**headers, "Accept": "application/json, text/event-stream"}, {"jsonrpc": "2.0", "id": 1, "method": method, "params": params})
        if "error" in answer:
            raise Wrong("Hardwire: %s" % answer["error"].get("message"))
        return answer["result"]

    # what the user says to a turn. The thread that reads stdin calls these, so they keep their order

    def begin(self, prompt):
        with self.lock:
            self.http.stopped.clear()
            self.inbox, self.open = {None: prompt}, True

    def steer(self, id, prompt):
        """A message for the turn that runs. It is answered when the conversation has it. Tools go on, but an answer that is only being written ends here."""
        with self.lock:
            if not self.open:
                return self.too_late(id)
            self.inbox[id] = prompt
            if self.writing:
                self.http.stop()

    def forget(self, id):
        with self.lock:
            if self.inbox.pop(id, None):
                send({"id": id, "error": {"code": -32800, "message": "The message was taken back."}})

    def cancel(self):
        self.close()
        self.http.stop()

    def close(self):
        """This turn takes nothing in any more."""
        with self.lock:
            for id in [id for id in self.inbox if id is not None]:      # that one began the turn, and belongs to the conversation also if it was stopped at once
                del self.inbox[id]
                self.too_late(id)
            self.open = False

    def too_late(self, id):
        send({"id": id, "result": {"outcome": "promptRequired", "reason": "noRunningTurn"}})

    # a turn

    def take_in(self):
        """What the user has written joins the conversation. -> whether there was anything"""
        with self.lock:
            new = [b for prompt in self.inbox.values() for block in prompt for b in self.read_block(block)]
            if new:
                self.history = join(self.history, self.wire.user(new, self.model))
            for id in self.inbox:
                if id is not None:
                    send({"id": id, "result": {"outcome": "injected"}})
            self.inbox = {}
            return bool(new)

    def prompt(self):
        try:
            while True:
                self.take_in()
                if self.used and self.model.size and self.used > FULL * self.model.size and len(self.history) > 2:
                    self.shorten()
                try:
                    answer = self.ask(self.history)
                except Stopped:
                    if not self.open:
                        raise
                    # Not the turn was stopped, only this answer, for a new message. If the user has taken that back, the model goes on with its answer
                    if not self.take_in() and self.history[-1].get("role") == "assistant":
                        self.history.append(self.wire.user([{"text": GO_ON}], self.model))
                    continue
                self.history += answer.items
                self.show_use(answer.used)
                if answer.reason != "end":
                    return {"length": "max_tokens"}.get(answer.reason, answer.reason)
                if not answer.calls:
                    if self.take_in():
                        continue
                    if not "".join(t for item in answer.items for t in texts(item)).strip():
                        self.update(sessionUpdate="notice", severity="warning", title="The model ended its turn without a word.",
                                    description="Some local servers lose a tool call that they can't read. If the work isn't done, write: go on")
                    return "end_turn"
                self.history += self.wire.results([self.do(c) for c in answer.calls], self.model)
                self.save()
        except Stopped:
            return "cancelled"
        finally:
            self.close()
            self.save()

    def ask(self, history, quiet=False):
        """One answer of the model, passed on while it comes."""
        stream, said = self.wire.stream(self.model, None if self.effort == "default" else self.effort, self.tools, history, self.id), ""
        with self.lock:
            self.writing = not quiet
            if self.writing and self.inbox:         # it came while the conversation was shortened
                self.http.stop()
        try:
            while True:
                kind, text = next(stream)
                if kind == "call":                  # from here on a new message waits until the tools have answered
                    with self.lock:
                        self.writing = False
                elif quiet:
                    continue
                elif kind == "thought":
                    self.thought(text)
                else:
                    said += text
                    self.update(sessionUpdate="agent_message_chunk", content={"type": "text", "text": text})
        except StopIteration as end:
            return end.value
        except Stopped:                             # keep what it had said, so that the conversation makes sense when it goes on
            if not quiet and (said.strip() or not self.open):
                self.history.append(self.wire.said(said.strip() or "(The user stopped this answer.)"))
            raise
        finally:
            with self.lock:
                self.writing = False
                if self.open:                       # what broke off this answer, or came just too late for that, is not meant for what comes next
                    self.http.stopped.clear()

    def shorten(self):
        id = secrets.token_hex(4)
        self.update(sessionUpdate="compaction_update", compactionId=id, status="in_progress")
        try:
            items = self.ask(join(self.history, self.wire.user([{"text": SHORTEN}], self.model)), quiet=True).items
        except (Stopped, Wrong) as e:
            self.update(sessionUpdate="compaction_update", compactionId=id, status="cancelled" if isinstance(e, Stopped) else "failed", error=str(e) or None)
            raise
        text = "\n".join(t for i in items for t in texts(i)).strip()
        self.history = [self.wire.user([{"text": "This is your summary of our conversation so far:\n\n%s\n\nGo on from there." % text}], self.model)]
        self.update(sessionUpdate="compaction_update", compactionId=id, status="completed", summary=[{"type": "text", "text": text}])

    def show_use(self, used):
        if PROVIDER == "ollama":                    # how much a loaded model really holds is known only while it is loaded
            loaded = self.http.get("GET", self.wire.url.removesuffix("/v1") + "/api/ps", {}).get("models") or []
            self.model.size = next((m["context_length"] for m in loaded if m.get("name") == self.model.id and m.get("context_length")), self.model.size)
        self.used = used
        if used and self.model.size:
            self.update(sessionUpdate="usage_update", used=used, size=self.model.size)
            if self.model.size < 16000 and not self.warned:
                self.warned = True
                self.update(sessionUpdate="notice", severity="warning", title="This model runs with a context of only %d tokens" % self.model.size,
                            description="It will forget things quickly. Set the context length in its server to 32000 or more.")

    def read_block(self, block):
        """An ACP content block -> our blocks"""
        if block["type"] == "text":
            return [{"text": block["text"]}]
        if block["type"] == "image":
            return [{"picture": block["data"], "mime": block["mimeType"]}]
        path = pathlib.Path(urllib.request.url2pathname(urllib.parse.urlsplit(block["uri"]).path))
        note = {"text": "(Attached file %s, path %s)" % (block.get("name") or path.name, path)}
        try:
            full = self.place(path, reading=True)
        except Wrong:
            return [note]
        if full.suffix.lower() == ".pdf" and full.is_file() and full.stat().st_size < 20 << 20:
            return [note, {"pdf": base64.b64encode(full.read_bytes()).decode(), "name": block.get("name") or path.name}]
        return [note]

    # tools

    def do(self, call):
        """Run one tool -> (call, text, pictures, whether it failed)"""
        if self.http.stopped.is_set():
            return call, "The user stopped this.", [], True
        args, wrong = parse(call["arguments"])
        self.count += 1
        id = "tool-%d" % self.count
        self.update(sessionUpdate="tool_call", toolCallId=id, name=call["name"], title=title(call["name"], args or {}), status="in_progress", rawInput=args,
                    kind={"read_file": "read", "write_file": "edit", "edit_file": "edit", "find": "search"}.get(call["name"], "execute"))
        pictures, shown = [], []
        try:
            if args is None:
                raise Wrong(wrong)
            if call["name"] in ("read_file", "write_file", "edit_file"):
                text, shown = getattr(self, call["name"])(**args)
                failed = False
            else:
                result = self.mcp("tools/call", {"name": call["name"], "arguments": args})
                failed = bool(result.get("isError"))
                content = result["content"]
                about = [c for c, after in zip(content, content[1:]) if self.model.sees and c["type"] == "text" and after["type"] == "image"]        # a line right above a picture says which one it is, and goes with it
                text = "\n".join(c["text"] for c in content if c["type"] == "text" and c not in about)
                pictures = [{"picture": c["data"], "mime": c["mimeType"]} if c["type"] == "image" else {"text": c["text"]} for c in content if c["type"] == "image" or c in about]
                shown = [{"type": "content", "content": c} for c in content]
        except (Wrong, OSError, TypeError, ValueError) as e:       # TypeError: a field too many or one that is missing. ValueError: not UTF-8
            text, failed = str(e).replace("Session.", ""), True
        except Stopped:
            text, failed = "The user stopped this.", True
        self.update(sessionUpdate="tool_call_update", toolCallId=id, status="failed" if failed else "completed", content=shown or [{"type": "content", "content": {"type": "text", "text": text}}])
        return call, text, pictures, failed

    def place(self, path, reading=False):
        own = [self.cwd, MEDIA] if reading else [self.cwd]
        # On Windows, two slashes at the beginning are another computer, and only looking there would tell it who the user is
        if not re.match(r"[/\\]{2}", str(path)) or any(pathlib.Path(path).is_relative_to(p) for p in own):
            full = (self.cwd / path).resolve()      # follows links, so that none leads out
            if any(full.is_relative_to(p) for p in own):
                return full
        raise Wrong("%s is outside the project folder %s." % (path, self.cwd))

    def read_file(self, path, from_line=1):
        full = self.place(path, reading=True)
        if full.is_dir():
            names = sorted(p.name + ("/" if p.is_dir() else "") for p in full.iterdir())
            return "\n".join(names[:MOST_LINES]) or "(The folder is empty.)", []
        data = full.read_bytes()
        if b"\0" in data[:8000]:
            raise Wrong("%s is not a text file. It has %d bytes." % (path, len(data)))
        lines = data.decode("utf-8", "replace").splitlines()
        part, size, start = [], 0, max(1, int(from_line))
        for line in lines[start - 1:start - 1 + MOST_LINES]:
            size += len(line) + 1
            if size > MOST_TEXT and part:
                break
            part.append(line)
        end = start + len(part) - 1
        more = "\n(Lines %d to %d of %d.)" % (start, end, len(lines)) if len(part) < len(lines) else ""
        return "\n".join(part) + more, []

    def write_file(self, path, content):
        full = self.place(path)
        old = full.read_bytes().decode("utf-8", "replace") if full.is_file() else None
        full.parent.mkdir(parents=True, exist_ok=True)
        full.write_bytes(content.encode())
        return "Written: %d lines." % len(content.splitlines()), [{"type": "diff", "path": str(full), "oldText": old, "newText": content}]

    def edit_file(self, path, old, new):
        full = self.place(path)
        text = full.read_bytes().decode("utf-8")
        if not old or text.count(old) != 1:
            raise Wrong("old is in %s %d times, but it has to be there exactly once.%s" % (path, text.count(old) if old else 0, " Read the file again." if old not in text else " Take more lines around it."))
        full.write_bytes(text.replace(old, new).encode())
        return "Changed.", [{"type": "diff", "path": str(full), "oldText": old, "newText": new}]

    # to go on after a restart of Hardwire

    def save(self):
        HISTORY.mkdir(mode=0o700, parents=True, exist_ok=True)
        fd, name = tempfile.mkstemp(dir=HISTORY)
        with os.fdopen(fd, "w", encoding="utf-8") as f:
            json.dump({"provider": PROVIDER, "model": self.model.id, "effort": self.effort, "used": self.used, "count": self.count, "history": self.history}, f)
        os.replace(name, HISTORY / (self.id + ".json"))

    @classmethod
    def load(cls, params):
        path = HISTORY / (params["sessionId"] + ".json")
        if not re.fullmatch(r"[0-9a-f]{32}", params["sessionId"]) or not path.exists():
            raise Wrong("There is no session %s." % params["sessionId"], -32002)
        kept, session = json.loads(path.read_text(encoding="utf-8")), cls(params, params["sessionId"])
        session.model = next((m for m in session.models if m.id == kept["model"]), session.model)
        session.effort = kept["effort"] if kept["effort"] in session.model.efforts else "default"
        session.history, session.used, session.count = kept["history"], kept["used"], kept["count"]
        return session


def texts(item):
    """The text parts of an answer, in any of the three formats."""
    content = item.get("content")
    return [content] if isinstance(content, str) else [p["text"] for p in content or [] if isinstance(p, dict) and p.get("type") in ("text", "output_text")]


def title(name, args):
    if name == "run":
        inner = args.get("arguments") if isinstance(args.get("arguments"), dict) else {}
        return ("%s %s" % (args.get("name", "run"), " ".join(str(v) for v in inner.values() if isinstance(v, (str, int, float)))))[:120].strip()
    return "%s %s" % ({"find": "Look up", "read_file": "Read", "write_file": "Write", "edit_file": "Edit"}.get(name, name), str(args.get("query") or args.get("path") or "")[:120])


# ACP

turn, session = threading.Lock(), None


def send(message):
    with turn:
        sys.stdout.write(json.dumps({"jsonrpc": "2.0", **message}) + "\n")
        sys.stdout.flush()


def answer(method, params):
    global session
    if method == "initialize":
        return {"protocolVersion": 1, "agentInfo": {"name": "hardwire-agent", "title": "Hardwire", "version": VERSION}, "authMethods": [],
                "agentCapabilities": {"loadSession": False, "promptCapabilities": {"image": True}, "mcpCapabilities": {"http": True}, "auth": {"status": {}}, "sessionCapabilities": {"resume": {}, "options": {}}},
                "_meta": {"steering": {"supported": True}}}
    if method == "auth/status":
        return {"state": "authenticated" if KEY else "unauthenticated" if PROVIDER in ("anthropic", "openai", "google", "xai", "openrouter", "deepseek", "qwen") else "not_required"}
    if method == "session/options":
        return {"configOptions": Session(params).options()}
    if method == "session/new":
        session = Session(params)
        return {"sessionId": session.id, "configOptions": session.options()}
    if method == "session/resume":
        session = Session.load(params)
        return {"configOptions": session.options()}
    if method == "session/set_config_option":
        session.choose(params["configId"], params["value"])
        return {"configOptions": session.options()}
    if method == "session/prompt":
        return {"stopReason": session.prompt()}
    raise Wrong("There is no method %s." % method, -32601)


def work(m):
    try:
        send({"id": m["id"], "result": answer(m["method"], m.get("params") or {})})
    except Wrong as e:
        send({"id": m["id"], "error": {"code": e.code, "message": str(e)}})
    except Exception as e:
        traceback.print_exc()
        send({"id": m["id"], "error": {"code": -32603, "message": "Hardwire's agent has a bug here: %s: %s" % (type(e).__name__, e)}})


def main():
    for line in sys.stdin:
        m = json.loads(line)
        method, params = m.get("method"), m.get("params") or {}
        if method == "session/cancel" and session:
            session.cancel()
        elif method == "$/cancel_request" and session:
            session.forget(params["requestId"])
        elif method == "_session/steering" and session:
            session.steer(m["id"], params["prompt"])
        elif "id" in m and method:
            if method == "session/prompt" and session:
                session.begin(params["prompt"])
            threading.Thread(target=work, args=(m,), daemon=True).start()


if __name__ == "__main__":
    main()
