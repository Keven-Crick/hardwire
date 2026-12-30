"""Which agents there are, where their programs are, and whether they are signed in.

A CLI keeps its own sign-in. Hardwire only asks it, over ACP, and never reads its files.

Copyright (c) 2026 Keven Crick. SPDX-License-Identifier: MIT"""
from __future__ import annotations

import contextlib
import ipaddress
import os
import pathlib
import re
import socket
import sys
import threading
import urllib.parse

from . import acp, probe, programs
from .chat import choices
from .contract import Refused
from .rpc import RpcError

# own: which provider variables the program may see. sign_in: the one ACP method that Hardwire offers; without it the user gets hint.
# adapter: the program isn't the CLI itself, which speaks no ACP, but one that stands between the two. Somebody can have the CLI and still lack it.
CLIS = {
    "codex": {"name": "Codex", "programs": ["codex-acp"], "adapter": True, "argv": [], "own": ("CODEX", "OPENAI"), "sign_in": "chat-gpt", "hint": "codex login",
              "url": "https://github.com/agentclientprotocol/codex-acp", "command": "npm install -g @agentclientprotocol/codex-acp"},
    "antigravity": {"name": "Antigravity", "programs": ["agy", "antigravity"], "argv": ["acp"], "own": ("ANTIGRAVITY", "GEMINI", "GOOGLE"),
                    "sign_in": "oauth-personal", "hint": "agy login", "url": "https://antigravity.google/docs/ide/extensions", "command": None},
    "grok": {"name": "Grok Build", "programs": ["grok"], "argv": ["agent", "--no-leader", "stdio"], "own": ("GROK", "XAI"), "sign_in": None,
             "hint": "grok login", "url": "https://grok.com/product/build",
             "command": "irm https://grok.com/product/build/install.ps1 | iex" if os.name == "nt" else "curl -fsSL https://grok.com/product/build/install.sh | bash"},
    "claude": {"name": "Claude", "programs": ["claude-agent-acp"], "adapter": True, "argv": [], "own": ("ANTHROPIC", "CLAUDE_"), "sign_in": None, "hint": "claude auth login",
               "url": "https://github.com/agentclientprotocol/claude-agent-acp", "command": "npm install -g @agentclientprotocol/claude-agent-acp"},
}
# These run agent_loop.py. url: where to get a key, or the server program.
APIS = {
    "openai": {"name": "OpenAI", "url": "https://platform.openai.com/api-keys"},
    "anthropic": {"name": "Anthropic", "url": "https://platform.claude.com/keys/api-keys"},
    "google": {"name": "Google Gemini", "url": "https://aistudio.google.com/apikey"},
    "xai": {"name": "xAI", "url": "https://console.x.ai"},
    "openrouter": {"name": "OpenRouter", "url": "https://openrouter.ai/keys"},
    "deepseek": {"name": "DeepSeek", "url": "https://platform.deepseek.com/api_keys"},
    "qwen": {"name": "Qwen (Alibaba Cloud Bailian)", "url": "https://bailian.console.aliyun.com/",
             "base_url": "https://dashscope.aliyuncs.com/compatible-mode/v1"},
}
LOCALS = {
    "ollama": {"name": "Ollama", "url": "https://ollama.com/download", "base_url": "http://127.0.0.1:11434/v1"},
    "lmstudio": {"name": "LM Studio", "url": "https://lmstudio.ai/download", "base_url": "http://127.0.0.1:1234/v1"},
    "local": {"name": "Other local server", "url": "https://github.com/ggml-org/llama.cpp", "base_url": None},
}
LOOP = pathlib.Path(__file__).with_name("agent_loop.py")
HOME = str(pathlib.Path.home())
INTERNAL_HOSTS = (".localhost", ".local", ".localdomain", ".internal", ".home.arpa", ".lan", ".localnet", ".arpa")
PUBLIC_HOST = re.compile(r"[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?(?:\.[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?)+")


def _is_ip_literal(host):
    try:
        ipaddress.ip_address(host.partition("%")[0])
        return True
    except ValueError:
        pass
    try:
        socket.inet_aton(host)
        return True
    except OSError:
        return False


def _valid_base_url(url, is_api):
    if not isinstance(url, str) or re.search(r"[\x00-\x1f\x7f\s\\]", url):
        raise Refused("invalid_arguments", "That is not a valid address.")
    try:
        u = urllib.parse.urlsplit(url)
        port = u.port
    except ValueError:
        raise Refused("invalid_arguments", "That is not a valid address.")
    host = (u.hostname or "").lower()
    if u.username is not None or u.password is not None or "@" in u.netloc or not host or host.endswith(".") or u.query or u.fragment or ".." in u.path.split("/"):
        raise Refused("invalid_arguments", "The address must be a plain server URL without credentials, query or fragment.")
    if is_api:
        if u.scheme != "https" or port not in (None, 443):
            raise Refused("invalid_arguments", "API provider addresses must use plain https:// on the standard port.")
        if _is_ip_literal(host) or host == "localhost" or host.endswith(INTERNAL_HOSTS) or not PUBLIC_HOST.fullmatch(host):
            raise Refused("invalid_arguments", "%s is not a public server address." % host)
    elif u.scheme not in ("http", "https"):
        raise Refused("invalid_arguments", "The address must start with http:// or https://.")
    return url.rstrip("/")


def pick(option, wish):
    """The value of an option that somebody means, by its value, its name, or a part of them that only one has. Else None."""
    plain = lambda s: re.sub(r"[^a-z0-9]", "", s.lower())
    have, want = {value: (plain(value), plain(name)) for value, name in choices(option or {}).items()}, plain(wish)
    near = [value for value, words in have.items() if want and any(want in word for word in words)]
    return next((value for value, words in have.items() if want in words), near[0] if len(near) == 1 else None)


class Agents:
    def __init__(self, app):
        self.app, self.rows, self.turns = app, {}, {}
        self.asked, self.checks, self.closed = set(), [], False       # programs that only answer questions about themselves; threads of refresh
        for kind, table in (("cli", CLIS), ("api", APIS), ("local", LOCALS)):
            for id, a in table.items():
                known = app.store.get("agent " + id, {})
                self.turns[id] = threading.Lock()
                self.rows[id] = {"id": id, "name": a["name"], "kind": kind, "installed": kind == "api", "version": known.get("version"), "path": None,
                                 "install": {"url": a["url"], "command": a.get("command"), "adapter": a["programs"][0] if a.get("adapter") else None}, "login_hint": a.get("hint"), "auth_methods": [], "auth": None,
                                 "can_logout": False, "api_key": {"supported": kind != "cli", "set": id in app.store.keys()}, "base_url": None,
                                 "config_options": known.get("config_options"), "error": None}
                self._place(id)

    def list(self):
        return list(self.rows.values())

    def get(self, id):
        if id not in self.rows:
            raise Refused("not_found", "There is no agent called %r." % id, 404, problems=[{"field": "agent", "message": "is not an agent", "accepted": list(self.rows)}])
        return self.rows[id]

    def _place(self, id):
        """Where the program or the server is, going by the settings."""
        row, mine = self.rows[id], self.app.store.get("place " + id)
        if row["kind"] == "cli":
            row["path"] = mine or probe.locate(*CLIS[id]["programs"])
            row["installed"] = row["path"] is not None
        elif row["kind"] == "local":
            row["base_url"] = mine or LOCALS[id]["base_url"]
        elif "base_url" in APIS[id]:
            row["base_url"] = mine or APIS[id]["base_url"]

    def start(self, id, cwd, hear=lambda method, params: None, ask=None):
        """-> a running agent program. The next step is its hello()."""
        row = self.get(id)
        if row["kind"] == "cli":
            if not row["path"]:
                raise Refused("not_installed", "%s is not installed, or not on the PATH." % (row["install"]["adapter"] or row["name"]), 409, get=row["install"]["command"] or row["install"]["url"])
            argv, env = [row["path"], *CLIS[id]["argv"]], programs.environment(CLIS[id]["own"])
        elif row["kind"] == "local" and not row["base_url"]:
            raise Refused("no_address", "Hardwire doesn't know the address of this server. Enter it in Settings.", 409)
        else:
            argv = [sys.executable, "-P", str(LOOP), id]       # -P: it must not find our other files instead of Python's own modules
            env = programs.environment(HARDWIRE_KEY=self.app.store.keys().get(id, ""), HARDWIRE_URL=row["base_url"] or "",
                                       HARDWIRE_HISTORY=str(self.app.folder / "history"), HARDWIRE_MEDIA=str(self.app.folder / "media"))
        return acp.Agent(row["name"], argv, cwd, env, hear, ask)

    def check(self, id):
        """Ask the program what it is, whether it is signed in and what it offers -> its row"""
        row = self.get(id)
        with self.turns[id]:
            self._place(id)
            new = {"error": None, "auth": None, "auth_methods": [], "can_logout": False}
            if row["kind"] == "api" and not row["api_key"]["set"]:
                new.update(auth={"state": "unauthenticated"}, config_options=None)
            elif row["kind"] == "cli" and not row["path"]:
                new.update(version=None)
            elif row["kind"] == "local" and not row["base_url"]:
                new.update(installed=False, config_options=None)
            else:
                try:
                    new.update(self._ask(id))
                except (Refused, RpcError) as e:
                    new.update(error=str(e), **({"installed": False} if row["kind"] == "local" else {}))
            row.update(new)
            self.app.store.put("agent " + id, {k: row[k] for k in ("version", "config_options")})
        self.app.send({"t": "agent", "agent": row})
        return row

    @contextlib.contextmanager
    def _asking(self, id):
        """with self._asking(id) as (agent, what it says about itself): for questions outside of a chat"""
        agent = self.start(id, HOME)
        self.asked.add(agent)
        try:
            if self.closed:
                raise Refused("closed", "Hardwire is ending.", 409)
            yield agent, agent.hello()
        finally:
            self.asked.discard(agent)
            agent.stop()

    def _ask(self, id):
        with self._asking(id) as (agent, hello):
            can = hello.get("agentCapabilities") or {}
            auth, offered = can.get("auth") or {}, CLIS.get(id, {}).get("sign_in")
            new = {"version": (hello.get("agentInfo") or {}).get("version") or (hello.get("_meta") or {}).get("agentVersion"),
                   "auth_methods": [m for m in hello.get("authMethods") or [] if m.get("id") == offered],
                   "can_logout": bool(offered) and auth.get("logout") is not None}
            if auth.get("status") is not None:
                new["auth"] = agent.call("auth/status", {}, 30)
            if (can.get("sessionCapabilities") or {}).get("options") is not None:
                new["config_options"] = agent.call("session/options", {"cwd": HOME}, 60).get("configOptions")
                if self.rows[id]["kind"] == "local":
                    new["installed"] = True
            return new

    def refresh(self):
        self.checks = [threading.Thread(target=self.check, args=(id,), daemon=True) for id in self.rows]
        for check in self.checks:
            check.start()

    def close(self):
        self.closed = True
        for agent in list(self.asked):
            agent.stop()
        for check in self.checks:
            check.join()

    def change(self, id, wish):
        row = self.get(id)
        if "path" in wish:
            if row["kind"] != "cli":
                raise Refused("invalid_arguments", "%s has no path." % row["name"])
            if wish["path"] and not (os.path.isfile(wish["path"]) and os.access(wish["path"], os.X_OK)):
                raise Refused("invalid_arguments", "%s is not a program that can be started." % wish["path"])
            self.app.store.put("place " + id, wish["path"] and wish["path"].rstrip("/"))
        if "base_url" in wish:
            is_api = row["kind"] == "api"
            if row["kind"] != "local" and not (is_api and "base_url" in APIS[id]):
                raise Refused("invalid_arguments", "%s has no base_url." % row["name"])
            self.app.store.put("place " + id, _valid_base_url(wish["base_url"], is_api) if wish["base_url"] else None)
        if "api_key" in wish:
            if not row["api_key"]["supported"]:
                raise Refused("invalid_arguments", "%s signs in by itself and takes no key from Hardwire." % row["name"])
            key = (wish["api_key"] or "").strip()
            self.app.store.set_key(id, key)
            row["api_key"]["set"] = bool(key)
        return self.check(id)

    def login(self, id, method):
        if method not in [m["id"] for m in self.get(id)["auth_methods"]]:
            raise Refused("invalid_arguments", "Hardwire can't start this sign-in. Run in a terminal: %s" % self.rows[id]["login_hint"])

        def work():
            self.app.send({"t": "login", "agent": id, "state": "waiting"})
            try:
                with self._asking(id) as (agent, _):
                    agent.call("authenticate", {"methodId": method}, 600)       # the program opens its own page in the browser
                self.app.send({"t": "login", "agent": id, "state": "done"})
            except (Refused, RpcError) as e:
                self.app.send({"t": "login", "agent": id, "state": "failed", "error": str(e)})
            self.check(id)
        threading.Thread(target=work, daemon=True).start()

    def logout(self, id):
        if not self.get(id)["can_logout"]:
            raise Refused("not_possible", "%s can only be signed out in its own program." % self.rows[id]["name"], 409)
        with self._asking(id) as (agent, _):
            agent.call("logout", {}, 60)
        return self.check(id)

    # for helpers

    def option(self, id, category):
        """The option of an agent for its model or for its effort (thought_level). Each program has its own id for it. None: it hasn't said yet."""
        return next((o for o in self.get(id)["config_options"] or [] if o.get("category") == category), None)

    def models(self):
        """What the agents offer that can start now"""
        ready = [id for id, row in self.rows.items() if row["installed"] and (row["auth"] or {}).get("state") != "unauthenticated"]
        return {id: {"model": list(choices(self.option(id, "model") or {})), "effort": list(choices(self.option(id, "thought_level") or {}))} for id in ready}

    def choose(self, chat, agent=None, model=None, effort=None):
        """For a helper of this chat -> (agent, its options). It gets what the chat has, except for what is asked for. A model says by itself
        which agent it is."""
        mine = chat.row["agent"]
        agent = agent or next((id for id in (mine, *self.models()) if model and pick(self.option(id, "model"), model)), mine)
        config = dict(chat.kept["config"]) if agent == mine else {}
        for field, category, wish in (("model", "model", model), ("effort", "thought_level", effort)):
            if wish:
                option = self.option(agent, category)
                value = pick(option, wish)
                if value is None:
                    raise Refused("invalid_arguments", "Hardwire knows no %s %r of %s." % (field, wish, self.get(agent)["name"]),
                                  problems=[{"field": field, "message": "is not one of them", "accepted": {id: has[field] for id, has in self.models().items()}}])
                config[option["id"]] = value
        return agent, config

    # what running chats hear

    def signed(self, id, auth):
        self.rows[id]["auth"] = {k: v for k, v in auth.items() if k != "_meta"}
        self.app.send({"t": "agent", "agent": self.rows[id]})

    def offers(self, id, options):
        """Some programs tell their models only once a chat has started. Remember them for the launch menu."""
        if self.rows[id]["config_options"] is None:
            self.rows[id]["config_options"] = options
            self.app.store.put("agent " + id, {k: self.rows[id][k] for k in ("version", "config_options")})
            self.app.send({"t": "agent", "agent": self.rows[id]})
